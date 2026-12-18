# PRD · AI 与数据地基(批 1–5)

## 元信息
- 编号/日期:2026-08-01-ai-data-foundation
- 提出人 / 负责人:用户 / AI
- 定稿日期:(待用户确认)
- 关联模块:营销规则引擎(promoRules/promoDispatch/promoTemplates)、事件流(eventTypes/analyticsEvents/scheduler)、画像(profileEngine/profileRefresh/profile360)、自研游戏(src/games)、报表(admin)

> 来源:2026-08-01 盘点第 ① 类「AI 能力与数据地基」26 项 0 完成。本 PRD 覆盖其中
> **纯内部可做的地基部分**,拆 5 批。用户已拍板:批 6 审批闸维持顺延(#192);埋点 5 型全做;
> 批 4 按方案本身评估(见 §3.4 方案评估)。

## 0. 关联与复用

| 已有模块 / 规则 | 关系 | 说明 |
|---|---|---|
| `eventTypes.ts` 事件注册表(三档 tier + per-type zod) | 扩展 | 批 3 新增 5 型 telemetry;批 2 给 `bet.settled.result` 接每游戏契约。**不另起注册表** |
| `analyticsEvents.ts` emit / emitForBackfill | 复用 | 新事件全走既有 emit;telemetry 档 `emittedInTx:false` 即可 |
| `promoDispatch.ts` 订阅注册表(immediate/batch) | 复用 | 批 1 的投注触发走既有 immediate 订阅,**不新建投递机制** |
| `promoRules.ts` DSL(TRIGGER_EVENTS_2A:22 / CONDITION_FIELDS:40 / 金额公式) | 扩展 | 批 1 准入 `bet.settled` + 新条件字段 + `percentOf` 扩 of 值集 |
| 充值执行器(EVENT 规则执行体) | 扩展 | 加 `bet.settled` 分支;**修过的每一课逐条对照**(#210 backfill 重放 / #219 周期键 / #220 打码基数 / #221 求值面 / 幂等锚) |
| `promoTemplates.ts` 分类树 + 向导 | 扩展 | 新增「投注类」模板分类;向导触发步暴露事件选择 |
| 「充值奖励必须打码」红线(#246) | 复用 | 投注触发的奖励**同样只能发打码 BONUS**;`creditCash` 禁绑 event 触发的既有铁律(#202)原样覆盖新事件 |
| **返水/rakeback(常态按流水返)** | **冲突需口径**(三审补——漏了这行正是 §0 要防的「同一件事各有一套」) | 投注触发促销定位写死为**时间窗内加成**,模板命名「限时投注加奖」,**不叫「返利」**——防运营用促销重建返水。同一注可叠返水+返佣+促销是**有意设计**,成本靠预演与 ROI 报表可见 |
| `src/games/defs/{coinflip,dice,limbo,plinko}.ts` + `registry.ts` | 扩展 | 批 2 每游戏 def 增加 `resultSchema`,registry 聚合出口 |
| `src/games/engine.ts`(result 写入点 :136/:163) | 扩展 | 落库/emit 前强制 parse |
| 六合彩(LotteryDraw 结构化结果已存在) | 复用 | 批 2 只补 `bet.settled` 逐注 result 的 zod 形状,不重造开奖结构 |
| `session.ts createSession:16` | 扩展 | 批 3 `user.login` emit 点 |
| `api/wallet/withdraw/route.ts` | 扩展 | 批 3 `withdraw.requested` emit 点 |
| cryptogame launch 客户端 + `api/mock-pp/game/start` | 扩展 | 批 3 三方 `game.launched` 服务端 emit 点 |
| `scheduler.ts` job 注册表(claim 幂等) | 扩展 | 批 3 归档 job 注册进它,**不新起 cron 载体** |
| `rates.ts` 静态汇率(ADR-29) | 复用 | 投注金额条件/公式折 USD 口径 |
| `profileRefresh.ts`(6h 物化,只写变化行) | 扩展 | 批 4 快照写入点挂在刷新末尾 |
| `profile360.ts` + 用户 360 抽屉 | 扩展 | 批 4 档位历史展示落点 |
| admin 报表组 + `admin-design.md` 规范 | 复用 | 批 4 迁移报表用既有列表/卡片基元 |
| 画像配置页「预演不落库」范式 | 复用 | 批 5 dry-run 直接抄该范式(只读、零副作用) |
| `deploymentConfig.ts` + `docs/handover-deployment.md` | 扩展 | 新 env/一次性/周期性动作同批登记(2026-08-01 用户纪律) |
| `clientIp.ts` / `geoIpKey.ts` | 复用 | 埋点**不存原始 IP**;归属地已有单独链路,不在事件里重复 |

## 1. 背景与问题

AI 本体(NL→DSL 建活动、流失预测、画像摘要、AI 客服)全部依赖外部 LLM,当前零 SDK 零 key,动不了。
但它们脚下的地基是纯内部活,且**每一块独立就有收益**:投注事件进触发面直接解锁营销玩法一大半
(任务/连胜/免费券/返水加成的共同前置);结果字典兑现 ADR-18「不许裸 JSON」的欠账;埋点晚一天
= 那天的行为数据永久空白;画像快照让档位历史/迁移报表立刻可做,并为将来模型训练留下可复现的时点数据。

## 2. 目标与非目标

**目标(每批独立验收):**
1. 批 1:运营能建「投注结算触发」的营销活动(条件含游戏/输赢/金额/赔率),与充值活动同一套引擎、预算、幂等、审计
2. 批 2:四个自研游戏 + 六合彩逐注的 `result` 有 zod 契约,写入点强制校验,裸 JSON 清零
3. 批 3:5 型行为事件(登录/游戏启动/提现申请/页面浏览/会话心跳)开始入库,**同批**带日粒度聚合 + 原始行归档
4. 批 4:画像每日快照落库;用户 360 可看档位历史;后台有档位迁移报表
5. 批 5:任何营销规则可对历史窗口预演「命中多少人/预估发多少钱」,零副作用

**非目标(明确不做,去向):**
- 一切 LLM 接入(NL→DSL / 画像摘要 / 流失模型 / AI 客服)→ 等 key,届时单独 PRD;AI 客服届时**接 ai-support**(其阶段 2 本就规划对接),不在本仓库另造
- 审批闸 / maker-checker → 维持 #192 顺延。**硬前置记录在案:AI 建活动上线前必须先有审批闸**
- 滚动聚合触发条件(连胜 N 把、累计 N 注)→ 需要计数器设施,批 1 只做单事件条件;Later
- 三方游戏结构化 result → 依赖游戏方;可并入待发的 cryptogame 问题清单
- 画像指标取数重构(直查底表 → 事件聚合)→ 见 §3.4 方案评估,记触发条件后押后
- **trigger 档事件的归档**(二审补记,防过度承诺):批 3 只归档 telemetry 档。`bet.settled` 是事件表最大的增量源,但它是返水明细读侧与 backfill anti-join 的数据源,**不能删只能冷归档**——单独立项,触发条件:AnalyticsEvent 表 > 5000 万行或 20GB。盘点「表只增不删」这条本 PRD 只关**一半**。
- 群发效果归因、A/B holdout → 维持盘点结论(后者产品未拍板)

## 3. 功能与规则

### 3.1 批 1:投注事件进营销触发面

- **准入**:`TRIGGER_EVENTS_2A` 增加 `'bet.settled'`(tier=trigger)。`round.settled` 等不进——数同类时别顺手扩面。
- **覆盖面限制(三审发现 cryptogame,四审数同类实证 PP 同样缺——全仓 emit 点只有 4 个)**:`bet.settled` 只有**自研(engine.ts:160)与彩票逐注(lottery.ts:491)**两个源;PP 与 cryptogame 都只 emit `roundSettled`(pp/wallet.ts:279、cryptogame/wallet.ts:307)。**全部三方(kind=provider)游戏的注不会触发**。向导游戏选择器只列自研 + 彩票,三方游戏标「暂不支持」——「能配但永不生效」比不支持更糟。三方 bet 粒度 emit 单独评估,不塞本批。**连带:修正 eventTypes.ts 里 bet.settled 的过期注释**(写着「PP=缺失 #164 补」,而 #164 实际落地是 round 级契约——注释停在计划态,正是这次误判的来源)。
- **经济护栏(三审发现:投注触发把触发权交到玩家手里,与充值触发本质不同)**:玩家可零成本反复制造触发——dice 庄家优势 ≈1%,配「中奖发投注额 5%」则每注期望奖金 2.5% > 期望损耗,**刷注稳赚**。硬闸:投注类规则 **`perUser` 必填**(zod;现状「省略=不限次」对玩家可控的触发不可接受);模板默认日周期限领;向导展示「每注期望成本」提示;预演金额突出。
- **新条件字段**(`CONDITION_FIELDS`):`event.game`(游戏 code,eq/in)、`event.win`(bool)、`event.betUsdCents`、`event.multiplier`。金额一律折 USD(`rates.ts`),**求值时折算**,与 `event.usdCents`(充值语义)分开命名——复用同名会让「充值满 100」的旧规则语义漂移。
- **金额公式**:`fixed` 与 `percentOf` 可用;`percentOf.of` 值集扩 `'event.betUsdCents'`,**capCents 必填铁律不变**。
- **经济红线**:投注触发只能发打码 BONUS(继承 #202/#246:creditCash 禁绑 event)。
- **条件 schema 缺口**:`ConditionSchema.value` union(int/string/array)**不支持 boolean**——`event.win` 写不进去。扩 union 加 `z.boolean()`,`looseEq` 对 bool×bool 直判(二审发现)。
- **幂等锚与重放防线**(二审修正——初稿「跳过 backfill 标记事件」是**错的**:emit-backfill 合成事件正该被处理,补漏是至少一次投递的一部分,跳过=静默漏发;真正的危险是 `backfillSubscriberFrom` 深回填给**无标记的存量事件**补投递行):
  ① 锚到事件 id,重复投递零双发;
  ② 时间窗以 `ev.occurredAt` 求值**已存在**(promoExecutor:147 → promoRuleEval:156-159,`not-started` skip),继承即可;
  ③ **投注类规则 zod 强制 `startsAt` 非空**——堵死「无起点规则 × 深回填」组合,这是本批唯一要新加的闸;
  ④ 深回填 runbook 起点 ≥ 规则可用时刻(operations.md 既有条目扩一句)。
- **eventInput 映射**:执行器现有 `eventInput` 是 deposit 专属形状(usdCents/depositIndex)。bet 分支加按事件型的输入映射(betUsdCents=toUsdCents(currency,betCents)、game、win、multiplier),**同样入 sourceMeta 快照**(#191 口径:输入不留痕,重算就是唯一手段)。
- **量级防线**:bet.settled 频率远高于充值。执行器入口先查「本租户有无 ACTIVE 的投注类规则」,没有直接短路(零查询开销);条件求值先判 event.* 字段,player.* 快照查询放最后。
- **向导**:promoTemplates 新增「投注奖励」分类(模板:单笔中奖加奖 / 投注返利 / 高倍击中赠奖);向导第一步触发类型出现「投注结算」。**配置入口与执行体同批交付**。

### 3.2 批 2:每游戏结果字段字典

- 每个自研游戏 def 导出 `resultSchema`(zod):coinflip(面/猜测)、dice(点数/目标/方向)、limbo(目标倍数/实际倍数)、plinko(路径/落槽/行数);六合彩逐注 result(玩法/选号/开奖引用)。registry 聚合 `resultSchemaFor(game)`。
- **写入点强制**:`engine.ts` 落库与 emit 前 parse,不过就 throw——研发期直接暴露,不静默放行(schema 错 = 代码错,不是数据错)。
- `eventTypes.ts` 的 `result: z.unknown()` 保持 wire 宽松(additive 不 bump,#162 准则),但导出 resultSchemas 供消费方显式 parse;三方 `result=null` 契约(#164)不动。
- 存量 GameRound 的旧 result **不回填不迁移**——字典从生效日起保证,历史行原样。

### 3.3 批 3:行为埋点 5 型 + 归档(同批硬绑定)

| 事件 | tier | emit 点 | payload 要点 |
|---|---|---|---|
| `user.login` | telemetry | `api/auth/login` 路由(二审修正:createSession(userId) 无 tenantId,emit 不了;路由里 user 整行在手)。**只埋玩家登录**,后台登录已有审计 | 无 IP 原文;country 走既有 geo 链路已单独落 User,不重复 |
| `game.launched` | telemetry | 三方:launch 路由服务端;自研:游戏页服务端 | game, kind(inhouse/provider) |
| `withdraw.requested` | telemetry | `wallet/withdraw` 路由成功后 | usdCents, network |
| `page.viewed` | telemetry | 玩家端 beacon → `/api/track` | **路径白名单化、不带 query**(防 PII 入 URL 教训) |
| `session.heartbeat` | telemetry | 玩家端 beacon,5 分钟一跳 | 无 payload;会话时长由跳数推导 |

- `/api/track`:**仅登录玩家**(匿名不埋——身份锚定 + 不开无鉴权写入面),zod 白名单只收上表两型,挂既有限流,tenantId 只来自会话。
- **归档 job(同批,不做完不算交付)**:`scheduler.ts` 注册 `analytics-archive`——telemetry 档超保留期(默认 90 天)的行,先聚合进新表 `UserDayStat`(tenantId, userId, day, logins, pageViews, onlineMinutes, gamesLaunched, byGame Json),再删原始行;按天窗口分批,聚合与删除同事务。**trigger/critical 档(资金类)永不删**——判据写死在 job 里按 tier 过滤,不是按 type 枚举。
- 保留期入 `deploymentConfig.ts` 登记;job 入 `handover-deployment.md` §3(漏跑的静默形态:表无限涨)。

### 3.4 批 4:特征库(注册表 + 快照 + 回算 + 训练出口)

**方案评估(为什么不是把 12 个指标改走事件流):**
1. 账本/注单/订单等底表是资金事实的**权威源**,事件是它们的派生物。指标直查底表在正确性上没有劣势;「事件流才正统」是教条。
2. 特征库真正缺的是**时点**,不是取数管道。且资金类特征的时点**可回算**(见下④),真正「晚一天少一天」的只有行为类事件——那是批 3 的紧迫性,不是本批的。
3. 取数重构的唯一真实收益是性能(增量聚合 vs 全表扫描),那是**规模触发**的问题。触发条件记录在案:profile-refresh 单租户单轮耗时 > 60s、或单租户用户 > 10 万,到点单独立项(届时要新旧并跑证等价,是本项目唯一允许双轨的场景)。现在做是预优化。

**五层设计(不引外部系统,全落单 Postgres + 既有载体):**

① **特征注册表 = `profileMetricDefs.ts` 升格**(已有 14 特征的 key/valueKind/windows/口径)。`MetricMeta` 加两个字段:
   - `source: 'ledger' | 'orders' | 'bets' | 'events' | 'derived'` —— 血缘声明,「改动前画血缘」机械化;
   - `pointInTimeRecomputable: boolean` —— 资金类(底表 append-only,查询加时间上界即可)= true;`geoTier`(无历史国别)与将来的行为类 = false。
   守卫:META 每个 key 在 `loadMetricValues` 有实现、实现里没有注册表外的 key(两边互钉)。

② **离线层:`ProfileSnapshot` 存原始指标值,不只存最终分**。
   schema:tenantId, userId, day(UTC 日), valueScore, valueBand, lifecycle, axes Json, **metrics Json(全部 (metric, window) 组合——turnover 双窗口,共 15 键;noData 显式 null 绝不写 0** —— 0 与无数据是两回事,混了训练即垃圾), **metricsVersion**(任何指标口径变更必须 bump,与 promptVersion 同一条纪律),`@@unique([tenantId, userId, day])` + `@@index([tenantId, day])`。
   写入点:`profileRefresh` 每轮末尾对有指标数据的用户 upsert 当日行(全指标 noData 的不写;首次有数据当天出现首行,none→C 进档可见)。**当日已有行且值未变则跳过**——每 6h 一轮 × 全量用户的无差别 upsert 是写放大,与物化列「只写变化行」同一条纪律(二审补)。
   为什么存原始值:只存轴分的话训练素材只剩 5 个衍生特征,信息在聚合时已损失,且权重一改历史轴分不可比;轴分只是当前产品的一种消费方式。

③ **在线层:不新建**。User 物化列(valueScore/valueBand/lifecycle)即在线特征,营销/风控已在读,6h 延迟是已接受口径;将来模型推理产出(如流失风险)走同一模式加列。

④ **历史回算能力:`loadMetricValues` 全部查询参数化 asOf 上界(默认 now,同一套实现不是第二套)**,`profile-backfill` 支持 `--asof`。
   等价守卫:asOf=now 的结果与现行路径逐字段相等(防两套口径静默分叉)。
   **开发期不执行任何存量回算**(2026-08-01 用户拍板:研发期数据可清空,回算存量毫无意义)——asOf 是**常设能力**不是兼容设施,真实用途在上线后:新增特征要补历史时用它,而不是从新特征上线日才开始攒。
   已知近似(文档写明):balanceRatio 的 asOf 余额走 Posting 求和到 T;geoTier 回算用现值并标注。

⑤ **训练数据出口 = `scripts/features-export.mjs`**(不做 BI 界面;消费方是将来建模,不是运营):参数 = 租户/日期区间/标签定义(如「D 后 30 天无下注 = 流失」),特征取 D 日快照、标签取 D 后窗口,出 CSV。**时点正确性判据写死在脚本里:特征日必须严格早于标签窗口起点,违反直接拒绝** —— 数据泄漏是训练侧最静默的失败形态,装约束不靠记得。

- **展示**:用户 360 画像区加「档位历史」时间线(近 90 天 band 变点);后台报表加「档位迁移」:选两个日期,期初 band → 期末 band 矩阵 + 各档净流入/流出,antd 规范照 `admin-design.md`。
- **量级**:1 万活跃用户 × 日粒度 × 一年 ≈ 365 万行(每行 ≈ 500B),单 Postgres 可承受;10 万用户与上方性能触发条件同点重估。快照暂不删;归档并入批 3 job 框架的 Later 扩展位。
- **与批 3 接口**:UserDayStat 将来以 `source:'events'` 新特征行接入注册表,行为特征历史从批 3 落地日起。

### 3.5 批 5:规则 dry-run 预演

- **入口**:规则向导确认步 +「预演」按钮;规则详情页同款(DRAFT/PAUSED/ACTIVE 均可用)。
- **口径**:选窗口(昨天 / 近 7 天)。EVENT 规则:取窗口内该 type 的真实 AnalyticsEvent(含 backfill 标记行——它们是真实业务),逐条跑条件求值 + 金额公式;SWEEP 规则:对 population provider 当前人群跑。输出:命中人次 / 去重人数 / 预估发放总额 / 样例 20 条。
- **明确标注「上界估算」**:不模拟预算扣减、perUser 上限、互斥;**`player.*` 条件用玩家当前状态近似**(历史事件 × 今天的档位/标签,二审补)——文案写明,防运营当精确承诺。
- **零副作用**:只读,不写任何表、不占幂等锚(复用画像配置页预演范式)。
- **性能闸**:窗口 ≤ 7 天,事件行数上限 5 万,超出提示缩窗;请求内同步算(后台单人操作)。

### 顺手清理(不占批次,但涉及生产库删表/删列,见 §7)
- `PromoShadowHit` 表(schema:1605):零写零读死表,删。
- `PromoRule.bannerKey`(schema:1584):零消费假配置面,删。

## 4. 验收标准

**批 1**
- [ ] 建「dice 中奖且投注 ≥ $10 → 发 5% 打码奖金(cap $20)」规则并激活;实机下注命中,BONUS 到账、打码基数正确、审计与发放记录带 ruleId;sourceMeta 含 bet 事件输入快照
- [ ] 同一注重复投递(同事件 id)不双发(锚);`backfillSubscriberFrom` 深回填**早于规则 startsAt** 的存量注单 → 全部 `not-started` skip,零发放(二审改:防线是时间窗不是 backfill 标记;emit-backfill 合成的**窗口内**事件应正常发放,补漏即投递保证)
- [ ] 投注类规则 `startsAt` 缺省被 zod 拒绝;`perUser` 缺省被 zod 拒绝;`event.win` 条件(boolean)可建可求值
- [ ] 向导游戏选择器不出现任何三方游戏(PP/cryptogame 标「暂不支持」且不可选,只列自研+彩票);「限时投注加奖」命名无「返利」字样;eventTypes.ts 过期注释已修正
- [ ] 无 ACTIVE 投注规则的租户,executor handler 对 bet.settled **零业务查询**(三审改口径:每注一行 EventDispatch 写入省不掉,与 rebate-accrual 同量级,接受)
- [ ] 充值旧规则回归:`event.usdCents` 语义无漂移(既有 E2E 全绿)
- [ ] creditCash 绑 `bet.settled` 被 zod 拒绝

**批 2**
- [ ] 四游戏 + 六合彩逐注各有一条真实结算,result 过各自 schema;registry 对未知 game 报错
- [ ] 证伪:任一游戏往 result 塞未声明字段,engine 落库前 throw

**批 3**
- [ ] 登录/启动游戏/提现申请/页面浏览/心跳各产生对应事件行,tenantId/userId 正确
- [ ] 匿名请求 `/api/track` 被拒;白名单外 type 被拒;path 带 query 被剥离
- [ ] 归档 job:造 91 天前 telemetry 行,跑 job → UserDayStat 聚合行出现、原始行删除;资金类(trigger 档)同龄行**原样保留**
- [ ] 证伪:把 job 的 tier 过滤拆掉,资金类被删的断言变红

**批 4**
- [ ] 刷新两轮,快照每用户每日一行(同日覆盖不重复);全指标 noData 用户无行;metrics Json 里 noData 是 null 不是 0
- [ ] asOf 等价:`loadMetricValues(asOf=now)` 与现行路径逐字段相等;`profile-backfill --asof <过去日期>` 产出的历史快照与手工 SQL 对数一致
- [ ] features-export:特征日 ≥ 标签窗口起点时直接拒绝(证伪:把判据拆掉,泄漏用例必须变红)
- [ ] 360 抽屉档位历史可见;迁移报表矩阵与手工 SQL 对数一致
- [ ] 注册表守卫:META 增一个无实现的 key、或实现里造一个注册表外的 key,均变红
- [ ] 玩家端任何 API 响应不含快照数据(继承画像零暴露守卫口径)

**批 5**
- [ ] 对历史窗口预演,命中数/金额与手工回算一致;预演前后全库行数零变化(零副作用)
- [ ] ACTIVE 规则预演不影响其正常发放

**通用**
- [ ] 隔离:新表全带 tenantId,双租户互查断言;`/api/track` 不信任 body 里的租户
- [ ] 回归 `npm test` 全绿;`docs:check` 绿;实机验收(从菜单入口进)

## 5. 影响模块 / 改动点

- [ ] **schema**:`ProfileSnapshot` 新表、`UserDayStat` 新表;删 `PromoShadowHit` 表与 `PromoRule.bannerKey` 列(见 §7)→ generate + **双库 db push**
- [ ] **lib**:`promoRules.ts`(准入/条件字段含 boolean value/公式 of 值集/投注类强制 startsAt)、`promoSubscribers.ts:152`(promo-executor events 数组 + `bet.settled`,同文件 referral-commission 有先例)、`promoExecutor.ts` + `promoRuleEval.ts`(bet 事件输入映射 + sourceMeta)、`promoTemplates.ts` 投注类、`eventTypes.ts` +5 型、`src/games/defs/*` + `registry.ts` resultSchema、`engine.ts` parse、`api/auth/login` 路由 login emit(不是 session.ts,见 §3.3)、`profileMetricDefs.ts`(source + pointInTimeRecomputable)、`profileMetrics.ts`(loadMetricValues 参数化 asOf)、`profileRefresh.ts` 快照写入、新 `profileSnapshots.ts`(读侧)、`scheduler.ts` 归档 job、新 dry-run 求值入口(挂 promoRules 旁,复用求值器)
- [ ] **scripts**:`profile-backfill` 加 `--asof` 回算模式;新 `features-export.mjs`(时点正确 join + 泄漏拒绝)
- [ ] **API**:`/api/track` 新路由;`admin/promo-rules/[id]/dry-run`;360 画像历史与迁移报表读接口;withdraw 路由 emit
- [ ] **后台 UI**:向导触发步 + 投注模板;规则详情预演;360 档位历史;报表「档位迁移」
- [ ] **玩家 UI**:beacon 挂载(layout 级,page.viewed + heartbeat);无可见变化
- [ ] **权限**:dry-run 沿用 promo 权限;报表沿用 reports;`/api/track` 玩家会话
- [ ] **连带**:`deploymentConfig.ts` 保留期;`handover-deployment.md` §3/§4;`features.gen.py` ROWS 如涉及
- [ ] **文档**:product-architecture / data-model / flows(F?埋点链路)/ modules / CHANGELOG;盘点快照销账

## 6. 数据 / 隐私 / 合规
- 事件不存原始 IP;page.viewed 不带 query/fragment;快照与事件均为内部运营数据,玩家端零暴露(继承画像守卫口径)。
- telemetry 保留 90 天即删(聚合行留);资金类事件按既有口径永久保留。
- `/api/track` 限流维度 = user×tenant(不是裸 IP——既有 IP 限流的键语义教训);payload 长度上限。
- UserDayStat / ProfileSnapshot 日界用 UTC,与 checkin 时区债**同类且一致**,显式接受(修时区时一起修)。
- 归档 job 失败信号:job summary → SystemState → 服务状况页(既有机制,不新造)。

## 7. 风险与回滚
- **生产库删表/删列**:`PromoShadowHit` drop 与 `bannerKey` 删列会在 db push 时出破坏性提示。两者零读零写,**用户 2026-08-01 已表态开发期数据可清空——开工即删,不再单独等点头**(字节级备份仍做);与「User 画像列删除提示一律停手」区分开——那五列是活的,这两个是死的。
- 高量埋点表膨胀 → 归档与埋点同批,交付判据绑定。
- bet.settled 执行器开销 → 短路 + 求值顺序;上线后看 job/请求耗时,超预算再谈缓存。
- 回滚:新表可直接弃用;`TRIGGER_EVENTS_2A` 收回成员即停投注触发(已建规则会被 zod 拒载,需先停用规则再收回——按「先停规则后收枚举」顺序执行)。

## 8. 测试要点
- 纯模块:条件求值(新字段边界)、resultSchema 逐游戏样例、归档窗口判定、迁移矩阵聚合——全走 `npm test`。
- E2E(betting_test):批 1 全链路(下注→事件→投递→执行器→BONUS)、backfill 不发奖、track 路由鉴权、归档 job 幂等重跑、快照 upsert、dry-run 零副作用(前后 count 对比)。
- 证伪清单:§4 各批已列;守卫钉行为不钉 grep(②ˣ),接线各补一条调用点断言(②⁗)。

## 9. 定稿前自查(4 面)
- [x] 正确性/资损:投注触发继承充值执行器全部修课(§3.1 逐条对照清单);backfill 重放是本 PRD 最大资损面,验收有专条
- [x] 重叠/冲突:§0 逐模块标注;无平行第二套(投递/求值/预演/归档全挂既有载体)
- [x] 连带完整:§5 对真实文件核对;枚举→zod→UI→文档链已列
- [x] 边界/失败/权限/隔离:track 匿名拒、白名单、双租户断言、玩家零暴露
