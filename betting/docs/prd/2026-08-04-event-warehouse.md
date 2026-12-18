# PRD · 事件仓(一期):访问维度 + 行为进特征体系

## 元信息
- 编号/日期:2026-08-04
- 提出人 / 负责人:用户提出 / AI 实现
- 定稿日期:**v2 待用户批**(定稿即冻结 —— 交付状态只看 `product-architecture.md` / `CHANGELOG.md`,不回改本文)
- 关联模块:`analyticsSpec` · `analyticsQuery` · `analyticsArchive` · `profileMetricDefs` · `profileMetrics` · `profileSnapshot` · `featuresExport` · `analyticsEvents` · `/api/track`

**修订记录 v2(2026-08-04,两轮审查后)**
1. 🔴 事件名勘误:v1 写的「登录次数 = `user.loggedIn` 事件数」,注册表里**没有这个类型**,真实名是 `user.login`。按 v1 实现,该特征恒 0 且零报错。本版所有事件名已逐个对注册表核过。
2. 🔴 访问定义与实现矛盾:v1 说「一个标签页 = 一次访问」又说「cookie 供服务端读」——cookie 是浏览器级的,两者做不到同时成立。本版改为**浏览器级访问**。
3. 🔴 新增「数据边界 → noData」规则:v1 把所有行为特征标成可回算,但**telemetry 事件行超过保留期会被归档删除**(实测四个相关类型全是 telemetry 档)——对删掉的窗口做 COUNT 会得 0,与「没登录过」不可分辨。本版定死:窗口越出数据边界一律 noData,绝不是 0。
4. 🟡 命名避撞:库里已有 `Session` 模型(玩家登录会话)。本版一律叫**「访问」**,字段 `visitId`,「会话」这个词留给登录会话。
5. 🟡 砍掉「页面浏览数」特征(依赖运营看不到的路径白名单,且不指向任何运营动作)。
6. 🟡 批 C(自助查询)**挂起**,等运营提出真实问题再排期(见附录)。

---

## 0. 关联与复用(防「另起一套」)

> 起草 v1 时差点提「建特征库」——查代码后发现特征注册表、每日快照、时点回算、
> 防泄漏导出**全部已存在**。本 PRD 只做两块真正不存在的东西:访问维度、事件取数分支。
> 以下每行都对着真实代码核过(不凭记忆;v1 的事件名错误正是凭记忆的代价)。

| 已有模块 / 规则 | 关系 | 说明 |
|---|---|---|
| `profileMetricDefs.METRIC_META`(13 指标,带血缘 `source` 与 `pointInTimeRecomputable`) | **扩展** | 就是特征注册表,不新建。加 `source: 'events'` 一档 + 3 个行为特征 |
| `profileMetrics.loadMetricValues`(唯一取数漏斗,调用方 = 画像刷新 / 360 抽屉) | **扩展** | 加一条走事件流的取数分支;**调用方一行不改**(已核:仅 profileRefresh / profile360 两个调用方) |
| `profileSnapshot.snapshotMetricKeys`(快照键 = 注册表 × 窗口自动展开) | **复用** | 新特征**自动**进每日快照,零改动(已核实现) |
| `featuresExport`(`leakageCheck` / `approximatedFeatures`) | **复用** | 行为特征快照后即精确值;历史缺失走 noData(不是近似),见 §3-B |
| `analyticsArchive`(telemetry 行超保留期删除,`ANALYTICS_RETENTION_DAYS` 可配,默认 90) | **⚠️ 约束来源** | 行为特征的取数窗口**必须**受它约束(§3-B 数据边界规则)——它是本 PRD 最重要的一条对接 |
| `analyticsEvents` + `eventTypes`(22 型,写入前 strict 校验) | **扩展** | 事件表加 `visitId` 可空列;**不新增事件类型** |
| `/api/track` + `TrackBeacon.tsx` + `trackPaths.ts` | **扩展** | beacon 维护访问 cookie;路由 schema 加一个字段。路径白名单机制不动 |
| `prisma` 既有 `Session` 模型(玩家登录会话) | **避撞** | 新概念一律叫「访问 / visitId」,不复用「会话」一词 |
| `reporting.ts` 全表捕获 | **已核,无动作** | `AnalyticsEvent` 属被捕获模型,`visitId` 会随行上报中心 —— 随机串、无身份信息,无脱敏需求 |
| `adminScope.tenantFilter` / `permissions.analytics.view` | **复用** | 本期无新接口面(批 C 挂起),仅登记备查 |
| `docFacts.ts`(文档事实守卫) | **连带** | 本批交付后进已交付登记表 |

> **冲突检查**:`CONDITION_FIELDS`(营销圈人)与 `METRIC_META`(画像因子)是两套,本次不合并、不互通(见 §2 非目标)。

---

## 1. 背景与问题

1. **事件流里的行为,一个都不能当特征用。** 13 个既有指标全查账本/注单底表(实测 `profileMetrics.ts` 里 `analyticsEvent` 出现 0 次)。「最近 30 天登录几次」这类只存在于事件流的行为,画像算不进、训练集导不出。
2. **没有访问维度,且不可回填。** 事件表无任何访问标识——今天不加,今天的事件永远拼不出「一次访问」。这是全清单里唯一「越晚做越亏」的项。

---

## 2. 目标与非目标

**目标**
- 事件带访问维度,从交付日起累积(批 A)。
- 行为成为正式特征:与既有 13 指标同一套注册表、快照、导出(批 B)。

**非目标(明确不做)**
- ❌ **批 C 自助查询挂起**(附录留骨架)。重启条件:运营提出**具体的**「我想问 X」——那时既知道要哪些维度,也有真实使用理由。避免建完没人用。
- ❌ 行为特征**不进**营销圈人条件(`CONDITION_FIELDS`)。圈人在发钱路径上,现有条件全是带索引的物化列;真有「按登录频次发活动」的需求时,照流失分先例单独物化一列再排期。
- ❌ 不做页面之下的埋点(点击/曝光/停留)。
- ❌ 不改既有 4 个固定分析视图。
- ❌ 不做事件表分区/物化汇总(研发期数据量小;上线放量前重估,已挂 backlog)。

---

## 3. 功能与规则

### 批 A · 访问维度(前置,不可回填,先做)

**定义:一次访问 = 一个浏览器会话**(从打开站点到关闭浏览器)。跨标签页算同一次访问。

- beacon 首次运行时若无访问 cookie,生成随机 22 字符 `visitId` 写入**会话 cookie**
  (无 Max-Age,关浏览器即失效;`SameSite=Lax`;**非 httpOnly**,前端要读;不含任何身份信息)。
- 哪些事件带 `visitId` —— 口径写死:

  | 事件类别 | 带? | 依据 |
  |---|---|---|
  | 页面浏览 / 心跳(`page.viewed` / `session.heartbeat`) | ✅ | body 携带,路由校验后落库 |
  | 玩家主动动作(`user.registered` / `user.login` / `user.logout` / `deposit.initiated` / `withdraw.requested`) | ✅ | 服务端从请求 cookie 读取 |
  | 异步/系统事件(`deposit.credited` / 三方结算 / 奖金发放等) | ❌ **有意为空** | 到账由链上确认触发,不属于任何一次访问;硬塞是编造 |

- **两条已知边界,接受并写明**(不修,修的成本远超收益):
  - 浏览器「恢复上次会话」功能会让会话 cookie 跨重启存活 → 个别访问会横跨数天。界面文案说「访问 ≈ 一次打开浏览器的使用」,不承诺精确。
  - 不经页面直接打 API(爬虫/脚本)无 cookie → `visitId` 为 null。这类流量本来也不该算访问。
- 存量事件行 `visitId` 一律 null,**不回填**(回填 = 编造)。

### 批 B · 行为进特征体系

`MetricMeta.source` 加 `'events'` 档;注册 **3 个**行为特征(事件名逐个对过注册表):

| 特征 | 事件 | 窗口 | 备注 |
|---|---|---|---|
| 登录次数 | `user.login` | d30 / d90 | |
| 访问次数 | 按 `visitId` 去重 | d30 | **另受可用起始日约束**(见下) |
| 游戏启动次数 | `game.launched` | d30 | |

**数据边界规则(本 PRD 的核心约束,三条合成一个判定,抽纯函数):**

> **窗口内的原始数据不完整 → 返回 `{noData:true}`,绝不返回 0。**

1. **保留期边界**:telemetry 行超过 `retentionDays()`(env 可配,默认 90)会被归档删除。
   对删掉的区间做 COUNT 天然得 0——与「30 天没登录」**不可分辨**,这与流失分批次的
   `Number(null)===0` 是同一类缺陷(把「不知道」当成「没有」)。判定:
   `窗口天数 > retentionDays()` → noData。**必须运行时判**——保留期是环境变量,
   有人把它调成 30,d90 特征要自动变 noData 而不是静默少算 2/3。
2. **可用起始日**:`visitId` 只从交付日起存在。访问次数的窗口**下界早于起始日** → noData。
   注册表加可选字段 `availableFrom`(写死交付日常量),目前只有访问次数用。
3. **回算同规**:历史时点回算(asOf)套同一判定——asOf 的窗口越出当时的保留数据即 noData。
   `pointInTimeRecomputable` 保持 `true`(快照值精确、边界内回算精确),
   语义靠 noData 收口,不进 `approximatedFeatures` 近似名单(缺失 ≠ 近似,近似是 geoTier 那种"拿现值冒充历史")。

**接进注册表后白拿的三件事**(调用方都从注册表读,已逐个核实):
画像因子配置页出现这 3 个可选因子 · 360 抽屉因子明细可显示 · 每日快照自动包含(`snapshotMetricKeys` 按注册表展开)→ 训练集从快照取,精确值。

### 角色视角
- **玩家**:无感知(多一个随机 cookie)。
- **租户运营**:画像因子配置页多 3 个行为因子;360 抽屉能看到行为因子明细。
- **平台**:同租户,可跨租户(走既有 scope)。

---

## 4. 验收标准

- [ ] 访问:同浏览器多标签页的浏览归同一 `visitId`;关浏览器再开 = 新 visitId
- [ ] 访问:`deposit.credited` 等异步事件 `visitId` 为空(有意)
- [ ] 特征:3 个行为因子出现在画像配置页,启用后影响分值
- [ ] 特征:**窗口越出保留期 → noData**;把 `ANALYTICS_RETENTION_DAYS` 调成 7 后,d30/d90 全部变 noData 而不是变小(**证伪点**)
- [ ] 特征:访问次数在 `availableFrom` 之前的窗口 → noData 而不是 0(**证伪点**)
- [ ] 特征:时点回算与当日快照一致;越界回算 noData
- [ ] 导出:行为特征不在近似名单;缺失行是空值不是 0
- [ ] 隔离:取数分支带 tenantId(与既有指标同一批查询作用域)
- [ ] 埋点:track 路由收非法 visitId(超长/非法字符)时拒收该字段但不拒事件

---

## 5. 影响模块 / 改动点(逐层对着真实代码核过)

- [ ] **数据模型**:`AnalyticsEvent` 加 `visitId String?` + 索引 `[tenantId, visitId]`
      → generate + **两库 db push**;存量 null 不回填
- [ ] **服务**
      - `analyticsEvents.ts`:emit helper 加可选 `visitId`(仅上表 ✅ 的类型)
      - `profileMetricDefs.ts`:`source` 加 `'events'`;`MetricMeta` 加可选 `availableFrom`;注册 3 特征
      - **新增** `eventFeatureSpec.ts`(纯判定,无 IO):数据边界三条规则 → 「取数 or noData」
      - `profileMetrics.ts`:events 取数分支(按 userId 分组批量 groupBy,一次查询,不逐人)
- [ ] **接口**
      - `api/track/route.ts`:schema 加 `visitId`(zod:定长字符集,非法丢弃字段)
      - 五个玩家动作路由从请求 cookie 读 visitId 传入 emit(register / login / logout / wallet/deposit / wallet/withdraw)
- [ ] **玩家 UI**:`TrackBeacon.tsx` 维护访问 cookie(sessionStorage 方案废弃——那是标签页级)
- [ ] **后台 UI**:无独立新页;因子配置页与 360 抽屉自动出现(复用注册表渲染,须实机确认)
- [ ] **权限 / 导航**:不动
- [ ] **连带项**
      - `docFacts.ts` 已交付登记表加「行为特征」
      - `reporting.ts`:已核无动作(visitId 随捕获上报,随机串无脱敏需求)
      - `handover-deployment.md`:新增 env 语义(保留期调小会让行为特征 noData)要写进配置说明
- [ ] **文档**:`product-architecture.md` · `data-model.md` · `modules.md`(AUTO 重生成)· `CHANGELOG.md`

---

## 6. 数据 / 隐私 / 合规

- `visitId` 为随机串,不含身份信息;不进 LLM 出口白名单;随全表捕获上报中心无脱敏需求(已核)。
- 行为特征与既有指标同等待遇:**不**因带「行为」二字进营销圈人(红线口径不变)。

## 7. 风险与回滚

- **风险一(本 PRD 核心):删掉的数据被数成 0。** 已在设计层封死(§3-B 三条规则 + 两个证伪点)。
  残余:保留期边界日(d90 恰好 = 90 天保留)与归档 job 存在同日时序缝,最坏少算边界一天——接受,量级可忽略。
- **风险二:events 取数分支拖慢画像刷新**(它在同一批量路径上)。缓解:单次 groupBy 聚合;
  交付时实测刷新耗时并与现基线对比记录。
- **回滚**:schema 纯追加可空列;下线 = 注册表移除 3 特征 + beacon 停发 cookie,不删列不删数。

## 8. 测试要点

- `eventFeatureSpec` 纯函数单测:三条边界规则逐条喂真实参数(含「保留期被 env 调小」)
- **证伪**:①把保留期判定拆掉,d90 在 7 天保留下必须从 noData 变成错误的小数字——守卫要红
  ②把 availableFrom 判定拆掉,访问次数在起始日前变 0——守卫要红
- 接线断言:`loadMetricValues` 的 events 分支真的被 3 个特征走到(纯函数守卫不覆盖接线)
- E2E:emit 带 visitId 落库;异步事件不带;画像刷新后 360 抽屉能读到行为因子

## 9. 定稿前自查(4 面)

- [x] **正确性/资损**:不碰发钱路径;唯一新写入是可空列。最大正确性风险(0 vs noData)已成为设计核心。
- [x] **重叠/冲突**:§0 逐行核过;快照/导出/取数漏斗全复用;新增仅访问维度 + 取数分支 + 边界判定。
- [x] **连带完整**:事件名逐个对注册表;快照键自动展开已核;捕获清单已核;env 语义进交接文档。
- [x] **边界/失败/权限/隔离**:三条 noData 规则;非法 visitId 丢字段不丢事件;取数带租户作用域。

---

## 附录 · 批 C(自助查询,挂起)

留骨架防止重启时从零想:分析页第五页签;度量(事件数/去重人数/去重访问数)× 维度(类型/日期/路径/渠道)组合面由注册表白名单驱动;**答不了的组合显式拒绝并给理由**(如「充值到账没有访问维度」),绝不返回看起来合理的数;窗口 ≤ 保留期(同 §3-B 规则一,这也是 90 天上限的真实原因——**不是**风格偏好,越出保留期的查询会静默不完整)。重启条件见 §2。
