# PRD · EliteHubz 聚合商接入(演示可玩批)

## 元信息

- 编号/日期:2026-08-17
- 提出人 / 负责人:用户 / Claude
- 定稿日期:**2026-08-17**(用户批准;PP 桩保留、独立分支开发。定稿即冻结 —— 交付状态只看 `product-architecture.md` / `CHANGELOG.md`)
- 关联模块:`gameAggregator` · `providerGames` · `providerCapabilities` · `launch` · `ledger` · 玩家大厅 · 后台游戏目录
- 相关文档:对外确认清单 `docs/prd/correspondence/2026-08-17-elitehubz-questions-zh.md` · 内部判断 `docs/prd/notes/2026-08-17-elitehubz-internal-notes.md`

---

## 0. 关联与复用(防"另起一套")

| 已有模块 / 规则 | 关系 | 说明 |
|---|---|---|
| `src/integrations/gameAggregator.ts`(`GameAggregator` 接口) | **复用** | 新适配器实现同一接口(`listGames` / `launchUrl`),不另定接口 |
| `src/integrations/launch.ts`(启动分发) | **扩展** | `switch (game.provider)` 加一个 case,不另建启动入口 |
| `src/lib/providerGames.ts`(平台目录) | **扩展** | 复用 `ProviderGame` 表与 `{prefix}:{externalCode}` 码制;新增 `syncEliteHubzCatalog()` |
| `src/lib/providerCapabilities.ts`(能力登记表) | **扩展** | 加 `elitehubz` 一档。**这张表存在的意义就是"加一家改一行表,不改判定代码"** |
| `src/lib/ledger.ts`(双分录) | **复用** | 余额变动只经 `postJournal`,不新增资金原语 |
| `src/lib/walletConflict.ts`(`findOwnTx` / 归属判定) | **复用** | P2002 撞约束时先查归属,禁止无条件当成功 |
| `src/lib/gameLimits.ts`(单笔下注上限) | **复用** | 这是第四条下注路径,必须接上同一道闸 |
| `src/lib/gameBrowseSpec.ts`(筛选口径) | **冲突,需改** | 厂商厅现在按 `provider` 判定;聚合商下 13 家厂商会挤成一家(见 §5) |
| `src/lib/gameCategories.ts`(分类) | **扩展** | 新增对方 `Type` → 我方 `slots/live/table/crash` 的映射 |
| 回调路由外壳(`api/integrations/{provider}/wallet/[action]`) | **复用形态** | 平台级端点、原文验签、入站留痕、IP 白名单四件照做 |
| 返佣 / 返水 / VIP XP | **自动生效** | 它们读 `ProviderTransaction`,不需改;但**能力表登记错会静默出错**(见 §7) |
| 打码(bonus wagering) | **不自动,必须显式接** | `recordWagering` / `reverseWagering` 是**每个钱包适配器在扣款/退款路径里显式调用的**(cg `wallet.ts:231`、pp `wallet.ts:195`),不是读 `ProviderTransaction` 自动算。新 `wallet.ts` 漏掉这两调 → **玩家打码永远不涨、提现被卡、返水为零,且零报错** |

> **判据自查**:本需求没有任何判定/流程与既有模块各写一套。唯一的冲突项(厂商厅判定)已在 §5 列为改动点。

---

## 1. 背景与问题

平台已接两家三方游戏供应商(PP、cryptogame),均为**直连单厂商**。EliteHubz 是**聚合商** ——
一次接入带来多家厂商(staging 实测:已开通 14 家、可见 31 家、2349 款游戏)。

**当前阶段的目标不是完整接入**,而是让演示站点**有游戏、能进去玩**(用户 2026-08-17 拍板)。
因此本 PRD 只覆盖最短可玩路径,其余能力明确推迟并留下信号(§2 非目标、§7 风险)。

---

## 2. 目标与非目标

### 目标(可衡量)

1. 玩家在演示站大厅**看得到 EliteHubz 的游戏**(有封面、有名称、按分类和厂商可浏览)
2. 玩家**点得开、进得去、玩得动**:启动成功 → 扣款 → 派彩 → 余额正确变化
3. 账本正确:每笔下注/派彩经 `postJournal`,借贷相抵,重复回调不重复扣发
4. 未实现的能力**收到即明确报错并告警**,不静默接受

### 非目标(明确不做)

| 不做 | 理由 |
|---|---|
| 退款的 Adjust / Unsettle / Reopen 三种子类型 | 演示不触发重结算;它们会改钱且牵动打码,要单独设计 |
| 预留额度流程(Reserve / ReserveBet / ReleaseReserve) | 只影响体育与多注类;演示用电子游戏(2000+ 款)足够 |
| `/wallet` · `PromoWin` 两条无锚资金通道 | 用途未明(对外清单第 14 条),不能为不知道用途的通道写记账逻辑 |
| 批量回调(2.13–2.17)5 个接口 | 跨玩家原子事务 + 锁序风险,且未知是否有厂商在用 |
| Bet Data 注单拉取 / 孤儿单核对 | 演示环境无真钱 |
| Widget · 免费旋转 · 转账钱包 · 大厅启动(2.2)· 试玩(`Demo` 恒 `false`) | 与目标无关 |
| 舍入差专用账户 | 简化为四舍五入到分 + 记录残差 |
| 体育类游戏(Type 3 SPORTSBOOK,共 3 款:SBOBET 2 + IBC 1) | 我方分类体系(slots/live/table/crash)没有体育档,需新增分类才能接(勘误:初稿写"体育与彩票(Type 5)",查对方附录后更正 —— Type 5 是 KENO 不是彩票,归入快开正常同步;彩票是 Type 10,目录中不存在) |

> **非目标不等于不重要。** 上表每一项在上生产前都必须补回,清单已登记在
> `docs/prd/notes/2026-08-17-elitehubz-internal-notes.md` §四之三,并将进 `CHANGELOG.md`。

---

## 3. 功能与规则

### 3.1 主要场景

**场景 A · 目录同步(定时)**
定时任务拉 `/api/sm/services/games`(分页 1000/页,共 3 页)→ upsert 进 `ProviderGame` →
运营在后台上架 → 玩家在大厅看到。

**场景 B · 玩家开一局**
玩家点游戏 → 我方调 `/api/sm/services/start` 取启动地址 → 跳转 →
对方回调我方 `/auth`(认证并返回玩家与余额)→ `/balance` → `/deduct`(扣款)→
`/win`(派彩)→ `/complete`(结算完成)。

### 3.2 业务规则

**码制与命名空间**
- 平台游戏码 = `eh:{对方 GameCode}`,例:`eh:PRGM_vswayspowzeus`
- **前缀 `eh` 登记后绝不许改** —— 它同时是返佣等幂等锚的命名空间
- 对方的 `GameCode` **恒以 `{ProviderCode}_` 开头**(2349 款实测 100% 成立),据此拆出厂商码

**幂等(最保守超集)**
- `ProviderTransaction.txRef` = `{厂商码}:{GameRoundId}:{TransactionId}:{Type}`
- 理由:对方交易号与局号的唯一性范围未答(对外清单第 10、11 条)。
  号若本就全局唯一,加维度不会错;若只在厂商内唯一,加了才对 —— **超集在两种答复下都正确**
- ⚠️ **这个决定不可逆**:落库后不会摘掉厂商维度(改幂等键要动存量账目)
- 撞唯一约束时**先查归属**:同一玩家的重复 → 返回首次结果;别人的交易号 → 拒绝

**重复回调的返回值**
- 对外清单第 7 条未答。**两种都实现,由配置开关切换**,默认返 `Code: 0` + 首次余额快照
- 联调确认后收敛成一支,删掉没用的那支(登记在内部记录 §五)

**金额**
- 对方为字符串、最多 4 位小数;我方账本为整数分
- **四舍五入到分**;残差非零时记录日志(不建专用账户,那是上生产前的事)
- 币种为**配置项**(`ELITEHUBZ_CURRENCY`),回调币种与配置不符即拒绝
- **新适配器内不许出现字面量 `'USD'`** —— staging 跑 MYR、生产跑 USD,写死会静默走错账户

**签名(已实测验证)**
```
Base64( HMAC-SHA256( 密钥, 排序查询串 + "|" + 毫秒时间戳 ) )
```
- 排序:完整键名序数升序 · URL 编码十六进制**小写** · `false` 与 `0` 参与 · 空串与 null 剔除
- 时间戳窗口 **±120 秒**(实测)
- **验签必须在 zod 解析之前**,且摊平**原始 parse 结果**:`z.object()` 会剥掉未声明的键
  (如 `IsTest`),先 zod 再验签必然失败
- **出站请求必须带 `User-Agent`** —— 不带会被对方 Cloudflare 以 `403 / error code 1010` 拦下,
  请求根本到不了对方应用

**未实现能力的处理**
`/refund` 的 Adjust/Unsettle/Reopen、`/wallet`、`/promowin`、`/reopenround`、`/batch/*`、
Reserve 类型 —— **一律返回明确错误码 + 写告警**,不静默接受、不返回成功。

### 3.3 角色视角

- **玩家**:大厅浏览、按分类/厂商筛选、开局游玩、余额实时变化
- **租户运营**:后台游戏目录上下架(复用现有页面,服务端分页已就绪)
- **平台**:目录同步任务状态、回调告警、能力表登记

### 3.4 交互要点

无新页面。玩家端复用现有大厅与游戏卡;后台复用现有游戏目录页。
视觉遵从 `.claude/rules/frontend-aurora.md`。

---

## 4. 验收标准

- [ ] **正常路径**:大厅可见 EliteHubz 游戏(带封面)→ 点开 → 启动成功 → 下注扣款 → 派彩入账 → 余额正确
- [ ] **目录**:同步后 `ProviderGame` 中 EliteHubz 记录数与对方 `Total` 一致(体育/彩票除外)
- [ ] **厂商厅**:13 家厂商各自成厅,不挤在同一个 "elitehubz" 厅里
- [ ] **幂等**:同一笔 `deduct` 重投 → 返回首次结果,余额只变一次
- [ ] **归属**:同一交易号换个玩家发来 → 拒绝,且**未记账**
- [ ] **隔离**:回调按 `PlayerCode` 反查租户,资金操作恒带 `(tenantId, userId)` 双作用域
- [ ] **资金**:每笔账本借贷相抵;下注走 `gameLimits` 单笔上限(判定在幂等短路**之后**)
- [ ] **打码**:下注后玩家打码进度增加(`recordWagering` 生效);退款后按比例回退
- [ ] **分类**:同步后抽查三款 —— KENO 落 crash、FISHING 落 slots、LIVE CASINO 落 live;
      体育 3 款未入库;不存在"未知 Type 被兜底成 slots"的行
- [ ] **未实现能力**:发一笔 `/promowin` → 返回明确错误 + 告警可见,**不记账**
- [ ] **签名**:错签名 / 超窗时间戳 → 拒绝;`IsTest` 等未声明字段存在时验签仍通过
- [ ] **币种**:回调币种与配置不符 → 拒绝
- [ ] **无字面量 USD**:守卫扫新适配器目录,零命中

---

## 5. 影响模块 / 改动点(逐层)

### 5.1 数据模型 `prisma/schema.prisma`

| 改动 | 内容 | 连带 |
|---|---|---|
| `ProviderGame` **新增两列** | `vendorCode String?` · `vendorName String?` | **纯加列**,存量行为 null,对 PP / cryptogame 零影响 |

**为什么必须加**:`ProviderGame.provider` 现在既表示"哪家供应商"又用于**厂商厅判定**
(`gameBrowseSpec.inHall` 读 `g.provider`)。聚合商下 `provider = 'elitehubz'`,
**13 家厂商会挤成一个厅** —— 玩家找不到"Evolution 厅""JILI 厅"。

> 收尾:`npx prisma generate` + **betting 与 betting_test 两库都 `db push`** + 同步 `data-model.md`。
> 本批为纯加列,`db push` 不带 `--accept-data-loss` 可自动放行。

### 5.2 服务层 `src/lib/`

| 文件 | 改动 |
|---|---|
| `providerCapabilities.ts` | **加一档 `elitehubz`**:`codePrefix: 'eh'` · `multiWinPerRound: true`(安全侧)· `compositeRoundRef: true`(局号唯一性未答,按复合键) |
| `providerGames.ts` | 新增 `ELITEHUBZ_PROVIDER` 常量 · `ehCode()` · **`syncEliteHubzCatalog()`**(真拉接口,不是硬编码数组 —— 与现有两家的 `DEFAULT_*_GAMES` 做法不同) |
| `gameBrowseSpec.ts` 等 **5 处**(厂商厅链路) | **初稿写"只改 inHall 一处即可"是错的** —— `vendorCode` 要一路穿透,实核共 5 个落点:① `providerGames.ts` 的 `CatalogEntry` 加 `vendorCode`(现无此字段,`listProviderGames` 的 select 同步加);② `gameBrowse.ts` 构造 `LobbyGame` 时带上;③ `gameBrowseSpec.inHall` 判定改 `vendorCode ?? provider`;④ `app/games/providers.ts` 的 `buildProviderList` 改用同一判据生成厅清单;⑤ 同文件的**厂商显示名注册表**加 13 家(label / short / sortOrder)—— 该文件明文规定"组件里不许出现厂商字面量,加新游戏方只动本文件",`test/gameHall.test.ts` 扫描钉着 |
| `gameCategories.ts` | 新增 `Type` 映射(**已对照对方 Game Types 附录核准** —— 初稿的映射是按猜的,4/5/6 全错):`1 SLOT→slots` · `2 LIVE CASINO→live` · `4 INSTANT WIN→crash` · `5 KENO→crash` · `6 FISHING→slots`(捕鱼默认归电子,租户可逐款改分类);`3 SPORTSBOOK` **跳过**;其余(7 斗鸡 / 8 弹珠 / 9 虚拟 / 10 彩票 / 99 其他,目录中未出现)**出现即跳过 + 日志**,不许静默兜底成 slots —— 分类决定返水分组与打码范围,错分类 = 资金口径错 |
| `fundsMath.ts`(或新建纯模块) | 4 位小数 → 分的换算 + 残差,**无 IO、可单测** |

### 5.3 新增 `src/integrations/elitehubz/`

| 文件 | 职责 |
|---|---|
| `signing.ts` | 摊平 + 排序 + HMAC + 时间戳窗口 + 入站验签(**原文优先、zod 之前**) |
| `client.ts` | 出站:`listGames` / `launchUrl`,实现 `GameAggregator`;**必带 User-Agent** |
| `wallet.ts` | 五个回调的领域逻辑:`auth` / `balance` / `deduct` / `win` / `complete`。**三条硬约束**:① `deduct` 成功路径**必须**调 `recordWagering`(refKey `eh:{txRef}`)、退款路径调 `reverseWagering` —— 打码不是自动的(§0);② 单笔上限 `overBetLimit` 判定**必须在幂等短路之后**(先短路后判限,重投才能拿到首次结果 —— `test/betLimits.test.ts` 的既有口径);③ 余额变动只经 `postJournal` |

### 5.4 接口 `src/app/api/`

| 路由 | 说明 |
|---|---|
| `api/integrations/elitehubz/wallet/[action]/route.ts` | **平台级**端点(不走租户 Host 路由)。对方配置的 Callback URL = `https://<host>/api/integrations/elitehubz/wallet`,其 `/auth`、`/deduct` 等自然落进 `[action]` |

照抄现有外壳的四件事:原文验签 · 入站留痕日志 · IP 白名单(staging 已知 `188.166.177.123`)· `providerGamesAvailable()` 闸。

### 5.5 启动分发 `src/integrations/launch.ts`

`switch (game.provider)` 加 `case ELITEHUBZ_PROVIDER`。

### 5.6 定时任务

新增**目录同步**任务(建议每日一次)。落点已核实:任务注册进 `src/lib/scheduler.ts` /
`src/lib/cronSpec.ts`,降级判据登记进 `src/lib/cronDegraded.ts` 的 `DEGRADED_OF`
(守卫断言"表里每个 key 都是真任务") —— 拉取失败时要黄灯,不能恒绿。

### 5.6b 一个待拍板项:PRGM 与既有 PP 直连撞车

EliteHubz 的厂商里有 **Pragmatic Play(PRGM,764 款)**,而我方已有一条 **PP 直连**
(`provider = 'pragmatic'`,`DEFAULT_PP_GAMES` 硬编码数款 + `MockPPGame` 演示桩)。
两边都上架的话:玩家会看到**两个 PP 厅**,同一款游戏可能两个码各出现一次。

**已拍板(2026-08-17 用户定):PP 直连桩留着,两厅并存。** 玩家会看到 PP 直连桩厅
与 EliteHubz 的 PRGM 厅同时存在,已知取舍不是缺陷。cryptogame 不冲突,不动。
开发在独立分支 `claude/game-provider-doc-import-299d6c` 上进行,不动 master。

### 5.7 配置 `.env`

```
ELITEHUBZ_API_URL / ELITEHUBZ_SITE_CODE / ELITEHUBZ_API_KEY / ELITEHUBZ_CURRENCY
ELITEHUBZ_ALLOWED_IPS          # 回调来源白名单
ELITEHUBZ_DUP_RETURNS_502      # 重复回调返回形态开关,联调后收敛
```

**连带:`docs/handover-deployment.md` 必须同步** —— 新增了 env 项与常驻任务,
判据是"任何加了『人必须记得做的一步』的功能都要更新它"。

### 5.8 后台 UI

**无新页面。** 但要确认两处(实现时 grep 核对,不靠记忆):
- 游戏目录页的**供应商筛选下拉**是否为硬编码枚举 —— 是则加一项
- 服务状况页会自动显示新登记的定时任务

### 5.9 玩家端 UI

**无新组件。** 影响是**数据量**:目录从现有规模增加约 2300 款。
服务端分页(`hallPage` / `/api/games/browse`)已就绪,不需改;
但首页楼层与分类计数会变化,**上架后要打开浏览器实机看一遍**。

### 5.10 文档回写

`product-architecture.md`(状态唯一来源)· `data-model.md`(加列)· `modules.md`(新目录)·
`flows.md`(新增运行链路)· `integrations.md`(桩→真实)· `features.gen.py` 的 `ROWS` ·
`handover-deployment.md` · `CHANGELOG.md`(含 §2 非目标清单与接受的风险)

---

## 6. 影响面(改动之外,谁会被动跟着变)

| 被影响的 | 怎么变 | 需要动手吗 |
|---|---|---|
| PP / cryptogame 两家现有供应商 | **零影响** —— 全部改动为新增或加列 | 否 |
| 返佣 / 返水 / VIP / 打码 | 读 `ProviderTransaction`,**自动覆盖新供应商** | 否,但能力表登记错会静默出错(§7) |
| 玩家大厅性能 | 目录 +2300 款 | 否(服务端分页已就绪),但要实机验证 |
| 首页楼层与分类计数 | 各厅数量大幅变化 | 否,但要实机看一眼 |
| 后台游戏目录页 | 列表多 2300 行 | 否(2026-08-14 已改服务端分页) |
| 报表 / 成本分摊 | 按 `provider` 聚合,新增 `elitehubz` 一行 | 否 |
| `ProviderTransaction.currency` | 演示期写入 `MYR`(存量全是 `USD`) | **已核**(2026-08-17 审查时 grep 全部读 `providerTransaction` 的 10 个文件):没有任何聚合/断言按此列算钱 —— 结算对账用的是**对方账单里的币种**,我方金额列恒为 USD 分。写 `MYR` 安全 |
| 账本 | 仍记 USD 分(MYR 按 1:1) | 否 |

---

## 7. 风险与回滚

| 风险 | 后果 | 处置 |
|---|---|---|
| **能力表登记错** | `multiWinPerRound` / `compositeRoundRef` 填错 → 返佣按错快照计提或查不到行 → **超发或静默归零,且账目对得上** | 按安全侧填(都取保守值);守卫钉住"每个在库 provider 必须登记" |
| **厂商厅判定漏改** | 13 家挤成一个厅,玩家找不到具体厂商 | 已列为 §5.2 改动点;验收标准有一条 |
| **未实现能力静默接受** | 收到 `Adjust` 却当普通退款处理 → 算错钱且无信号 | 一律明确报错 + 告警;验收标准有一条 |
| **写死 `'USD'`** | staging 跑 MYR 时找错账户,**可能不报错只是行为不对** | 加守卫扫新目录 |
| **先 zod 后验签** | 未声明字段(如 `IsTest`)被剥掉 → 签名必然对不上 | 验签用原始 parse 结果;项目已因 zod 剥键栽过一次 |
| **出站不带 UA** | 被 Cloudflare 403 拦下,**对方日志里什么都没有** | 客户端固定带 UA,加断言 |
| **演示范围变成永久范围** | §2 非目标那些真金路径永不补回 | 整表进 CHANGELOG,写明接受的风险与补回时机 |

**回滚**:schema 为纯加列,可逆(留空即可)。代码层可通过下架 EliteHubz 全部游戏
(`ProviderGame.enabled = false`)一键让玩家不可见,不需回滚部署。

---

## 8. 测试要点

**单测(`npm test`,纯逻辑)**
- 签名摊平:对方文档样例 → 期望排序串 → 期望签名(**已验证通过**,固化为回归用例)
- 时间戳窗口边界:±120 秒内外
- 4 位小数 → 分的换算与残差
- `Type` → 分类映射:**对方附录 11 个值逐个断言**(1/2/4/5/6 各落对应档 · 3 跳过 ·
  7/8/9/10/99 跳过且非静默)—— 不写成"抽查两个",漏档就是错分类
- 游戏码拆厂商:`PRGM_xxx` → `PRGM`
- 能力表:`elitehubz` 已登记

**结构守卫**
- 新适配器目录零字面量 `'USD'`
- 验签调用在 zod 解析之前
- 出站请求带 `User-Agent`
- 未实现的回调动词逐个有拒绝分支(**按动词各钉一条,不合并成 `some`**)
- `wallet.ts` 的 deduct 路径存在 `recordWagering` 调用、refund 路径存在 `reverseWagering`
  (钉调用点 —— 纯函数守卫不覆盖接线)

**E2E(`betting_test`)**
- 下注 → 派彩 → 余额正确
- 同笔重投 → 返回首次结果、余额只变一次
- 换玩家用同一交易号 → 拒绝且未记账
- 超上限下注 → 拒绝

**实机**
- 玩家端:大厅可见 → 厂商厅正确分开 → 开局可玩 → 余额变化
- 后台:游戏目录能筛出 EliteHubz、能上下架

---

## 9. 定稿前自查

- [x] **正确性/资损**:幂等按超集、归属先查、上限接上、未实现能力拒绝而非静默
- [x] **与既有模块重叠/冲突**:§0 表逐项标注;唯一冲突(厂商厅判定)已列改动点
- [x] **改动点连带完整**:每层对着真实代码核过(`ProviderGame` 字段、`inHall` 判定、
      `PROVIDER_CAPS` 结构、`launch.ts` switch、回调路由外壳均已 grep 确认)
- [x] **2026-08-17 二审补核**(初稿三处断言被证伪,已改):① Type 映射对照对方附录逐值核准
      (初稿 4/5/6 三档全凭想象);② 打码确认为显式调用而非自动(cg/pp 两适配器的调用行号在案);
      ③ 厂商厅穿透实核为 **5 个落点**而非 1 处(`CatalogEntry` → `LobbyGame` → `inHall` →
      `buildProviderList` → 显示名注册表);④ `currency` 消费方 grep 完毕,写 MYR 安全
- [x] **边界/失败/权限/隔离**:租户由 `PlayerCode` 反查、资金双作用域、密钥只入 `.env`

---

## 10. 前置依赖(不解决则本 PRD 的目标②无法达成)

| 依赖 | 状态 |
|---|---|
| 对方修复 `/start` 返回 HTTP 500 | **阻塞中**,已排除参数因素(5 种组合),见对外清单第 9 条 |
| 对方登记我方回调地址 | 未知是否与 500 相关 |

> **目标①(大厅有游戏)不受此阻塞**,可先行开发与验收。
