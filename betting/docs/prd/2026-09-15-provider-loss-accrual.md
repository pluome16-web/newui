# PRD · 三方输局补计(返佣与每局活动)+ 补漏锚单源 + 缺口面板按厂牌

## 元信息
- 编号/日期:2026-09-15 · 战役「三方游戏修复」T00(派单 T06 的前置)
- 提出人 / 负责人:PO(2026-09-15 盘点收尾翻案 Q3)/ 指挥官会话起草
- 定稿日期:2026-09-15(PO 批准;D-268)
- **推翻**:`docs/prd/2026-09-04-growth-audit-fixes.md` 两处 —— §2 非目标「#6 只做度量」(`:50`)与 §3.4「只度量,不改判据 … **不做**:不据此自动补计提」(`:124`、`:132`)。定稿时**同批**去那份 PRD 两处各加一行指针指回本文件。引用旧结论、要随 T06 一起改的第三方位置(2026-09-15 逐个核过)见 §5「连带项」。
- 关联模块(见 `modules.md`):`promoBackfill` · `promoSubscribers` · `promoEventInput` · `referrals` · `providerCapabilities` · `providerRoundGap` / `providerRoundGapSpec` · `eventTypes` / `analyticsEvents` · `providerLimits` · `scheduler` / `cronDegraded` · 两家无缝钱包的发事件处

## -1. 开工前六问(已问 PO,2026-09-15)

| # | 问什么 | PO 的答复 |
|---|---|---|
| 1 | **范围**:哪些局补计 | **A**:按能力表 `settlementSignalOf` 判 —— cryptogame 全部 + EliteHubz 已登记 `payoutOnly` 的厂牌(今天是 JILI、JDB);以后实测登记的厂牌自动纳入,未登记厂牌不补 |
| 2 | **口径**:多久没有派彩算「输光了」 | **A**(plan D-254):**我方账本自己判** —— cryptogame 过了对方下发的预定结算时刻即算;其余 `payoutOnly` 厂牌首笔下注后超过平台接入面「悬单小时数」(默认 24 小时)仍无派彩即算。EliteHubz 注单查询接口的局状态(`Ongoing / Complete / Cancel`)**只做事后核对、不进发放判定** |
| 3 | **真金**:补计之后派彩又迟到了 | **A**:返佣按新的净输赢重算(撤回后重算,走现成冲正函数);活动奖金不追回、留信号;「撤注时活动奖金不撤」这个通用缺口(C-28)进 roadmap |
| 4 | **存量**:上线前已经过期的输局补不补 | **A**:只补上线之后到期的局 |
| 5 | **真金**:要不要开关 | **A**:不加开关,全租户直接生效 |
| 6 | **与既有冲突 / 归属**:缺口面板怎么显示 | **A**:按厂牌分行;补计过的局算「已覆盖」并另显示补计局数;对方该发没发的仍标黄 |

## 0. 关联与复用

| 已有模块 / 规则 | 关系 | 说明(怎么接、动了什么) |
|---|---|---|
| 推广返佣计提 `referrals.accrueReferralCommission` | 复用 | 只按净输赢计(`netLoss = bet − payout`,≤ 0 不计);去重 = `ReferralEarning.roundId` + 事务内 advisory lock。补计与迟到重算都走它,不造第二套口径 |
| 返佣整局冲回 `referrals.reverseReferralForRound(tx, tenantId, roundId)` · 发放键 `rewards.keys.referral` | **修正**(§3.4)| 冲回会删掉计提行,但**不删**发放表 `RewardGrant` 里键为 `ref:{roundId}:{level}` 的那一行(`src/lib/rewards.ts:40`);重算时 `accrueClaimable` 先查这把键、命中即返回「没发」(`src/lib/rewards.ts:90-93`),`referrals.ts:282` 据此不写计提行 → **「撤回后重算」今天算不出来、佣金静默归零**。本 PRD 改为代次键,不新增部分冲回接口 |
| 返佣订阅者 `promoSubscribers` referral-commission | 扩展 | 锚 `${providerPrefix(p)}:${roundRef}`;新增「补计过的局来了真实派彩 → 撤回后重算」分支(§3.4)|
| 活动执行器 `promoEventInput` round.settled 分支 | 扩展(只加遗留档判定)| 锚 `${provider ?? 'provider'}:${roundRef}`(`src/lib/promoEventInput.ts:158`)、`RewardGrant.idempotencyKey` 挡重发 —— **锚的构造不改**;只加 §3.2 的「退役日后缺供应商不处理」 |
| 补漏 `promoBackfill.sweepRoundSettled` | **改造** | 改为调统一发事件出口(§3.1),修盘点 #1 |
| 实时发事件:EliteHubz `emitRoundSettled`(4 个调用点)/ cryptogame `cgWin` 内联 | **收口** | 两处都改调统一出口。cryptogame 手写 `` `${game.ext}:${roundId}` `` 与 `eventRoundRef` 算法相同(`compositeRoundRef: true`),**不换幂等域** |
| 能力表 `settlementSignalOf(provider, vendor)` · `LEGACY_CAP` | 复用 | 判「只在派彩时给信号」的唯一口径;`LEGACY_CAP`(`pp` 前缀)只对退役日前的事件生效(§3.2)|
| 事件校验 `analyticsEvents.insert` / `emitForBackfill` | 复用 | payload 只在**发射时**过 schema,消费不重校 → 把 `provider` 改必填不会卡住队列里的存量事件 |
| 悬单小时数 `providerLimitsFor(tenant, provider).pendingRoundHours`(默认 24,平台级)| 复用 | 补计宽限期与缺口面板宽限期**同读这一个**;缺口面板原来的 `GAP_GRACE_HOURS = 24` 常量删除 |
| 预定结算时刻 `ProviderTransaction.roundSettleTime` · `pendingRoundsSpec.awaitingSettlement` | 复用 | cryptogame 的「还在等」判定已有,补计判定调它,不另写 |
| 缺口面板 `providerRoundGap` / `providerRoundGapSpec` | **改造** | 删手写表 `PROVIDER_GAP_STRUCTURAL`,按厂牌分行(盘点 #10)|
| 对方注单表 `ProviderBetOrder`(EliteHubz 第二份账)| 复用(只读展示)| 红线「不进任何发放判定」保留(D-254);只在缺口面板做事后核对计数 |
| 冲正副作用登记 `roundReversalSpec.REVERSAL_EFFECTS` | 不动 | 不含活动奖金(C-28),本 PRD 不补(§2 非目标)|
| 调度 `scheduler.JOBS` · 降级判据 `cronDegraded` · 处置方 `cronDegradedOwner` | 扩展 | 新增一条补计任务,同批登记降级判据与处置方 |

## 1. 背景与问题

- cryptogame(整家)与 EliteHubz 下的 JILI、JDB(2026-09-14 实测:8699 局 / 303 局收到完结回调 0 局)**只在派彩时给结算信号** —— 全输的局不产生任何「整局结算」事件。EliteHubz 对接文档 v1.19.4 印证:§2.6 `CompleteRound` 为可选字段,§2.8 注明「(Dependent on game)」,全文没有任何「一局最长多久」的时限约定。
- 推广返佣与「每局触发」活动**只订阅整局结算事件**,而返佣只按净输赢计 —— **没有事件的恰恰是返佣唯一会发生的那部分局**:这几家的全输局,推广人一分都拿不到;「输了才发」类活动永不触发。
- 补漏任务(每 10 分钟、每轮 ≤ 500 条)补发整局结算时丢了供应商、局号不带游戏,返佣锚与活动锚都与实时路径不同值 → 同一局会按另一把锚**再算一次**(盘点 #1)。
- 缺口面板把 EliteHubz 整家定为「正常应为 0」,真钱开通后 JILI / JDB 的输局会让这一行永久黄、处置写错(盘点 #10)。

## 2. 目标与非目标

**目标(可衡量)**:
1. `payoutOnly` 厂牌 / 供应商的输局,到期仍无派彩 → 我方补发一条整局结算事件;推广人照常计返佣,「整局触发」的活动照常判定。
2. 补漏、补计、实时三条路径发出的整局结算事件,**锚与局号逐字相同**;同一局无论经几条路径,返佣只一笔、同一条活动规则只发一次。
3. 补计之后真实派彩迟到:返佣按新的净输赢重算(赢了就撤回);活动奖金不追回,缺口面板显示「补计后迟到派彩 N 局」。
4. 缺口面板按「供应商 · 厂牌」分行,每行按 **§3.5 的八列清单**显示(目标 3 的「补计后迟到派彩」与目标 5 的对方核对都是其中的列);`payoutOnly` 行在补计任务正常时「仍缺口」为 0;宽限期与补计同源。
5. 补计过的局,对方注单查询仍显示「进行中 / 已取消」的,缺口面板出核对计数(只读)。

**非目标(明确不做)**:
- 不回补上线前已到期的局(PO ④)。
- 不加开关(PO ⑤)。
- 不读 `ProviderBetOrder` 做任何发放判定(D-254)。
- 不修「撤注时活动奖金不撤」这个通用缺口(C-28)—— 进 roadmap(T05 登记)。
- 不把 EliteHubz `/wallet` 扣款当下注计(文档 §2.11:纯钱包动作;我方记 `ADJUST`,不产生下注事件),见 §10。⚠️ 勘误(2026-09-15,D-261):初稿写成 §2.9,文档修订表的旧章节号与正文不符,§2.9 实为 Refresh Token。
- **BetNSettle(文档 §2.18,Type 19)的局永不进待补计**:它一次回调就是明确结算(D-261;实现归 T07)。
- 不改返水、打码、VIP 经验的触发(它们与本缺口的关系在派 T06 前取证写进派单)。
- 不做「进度类」活动任务(连赢 / 连输 / 活跃天)对补计事件的跟随 —— 执行器本来就不让它们订阅整局结算(`promoSubscribers` 注释原话)。

## 3. 功能与规则

### 3.1 统一发事件出口(修 #1 的根)
- 新增**唯一**的「三方整局结算事件」出口(建议 `src/lib/providerRoundSettled.ts`,payload 构造抽纯层):入参 `{ provider, tenantId, userId, gameCode, rawRoundRef, txRef, source, occurredAt? }`。
  - **聚合**按 `provider + tenantId + userId + gameCode + rawRoundRef`,金额口径统一走 `providerTxnNet`(投注 = BET − REFUND,派彩 = WIN − WINBACK;与返佣订阅者重算、补漏现有口径同一处)。
  - **局号**只经 `eventRoundRef(provider, gameExtOf(provider, gameCode), rawRoundRef)`。
  - `source ∈ { 'realtime', 'backfill', 'lossAccrual' }`。
- 调用方:EliteHubz 四处 `emitRoundSettled` · cryptogame `cgWin` · 补漏 `sweepRoundSettled` · 补计任务(§3.3)。**任何地方不许再手拼 `round.settled` 的 payload**(守卫)。
- ⚠️ 实时路径的聚合口径随之变化:原来 EliteHubz / cryptogame 实时事件是 BET 与 WIN 的**原始和**,改后扣掉 REFUND / WINBACK。影响面只有活动执行器读的 `betTotalCents / winTotalCents`(返佣订阅者本来就自己重算净额)。这是修正方向(撤掉的注不该算投注),在 §10 登记。

### 3.2 事件类型与遗留档
- `eventTypes['round.settled'].payload`:`provider` **改必填**;新增可选字段 `source`(三值,同上;`backfill: true` 保留兼容)。**不 bump 版本**(新增可选字段 + 发射侧收紧,消费侧形状不变;bump 准则见该文件头)。
- 消费侧 `provider` 缺失时(PO #1「遗留档只对退役日前事件生效」):事件 `occurredAt` **早于** 已退役 PP 的退役日(2026-09-04,常量单源,T06 取证现有位置)→ **两个消费方各自保持今天的回落,锚逐字不变**:返佣订阅者 `capsOf(undefined) = LEGACY_CAP` → `pp:{roundRef}`;活动执行器 `provider:{roundRef}`(`src/lib/promoEventInput.ts:158`)。**不许把活动执行器也改成 `pp:`** —— 换幂等域 = 同一局奖金可能再发一次。**晚于**退役日 → 判畸形不处理,并**让这次投递失败**(走事件投递现有的失败出口与服务状况页信号,T06 取证落点,不新建计数)。发射侧改为必填后,正常路径产生不出这类事件;它只会来自改动上线前已入队的补漏事件(正是 #1 的双发源)。
- 补漏扫描只扫 `PROVIDER_CAPS` 里在册的供应商;已退役供应商的历史 WIN 行不再补发。

### 3.3 补计判定与任务
**纯层判定**(建议 `src/lib/lossAccrualSpec.ts`,无 IO,喂数据可跑)。一局满足全部条件才补计:
1. `settlementSignalOf(provider, vendorOf(gameCode)) === 'payoutOnly'`(PO ①);
2. 净投注 > 0(撤光的局不补);
3. 局内**没有收到过任何派彩 / 完结回调**(不论是否入账 —— 对方文档 §2.6 / §2.8 的 `CreditToWallet=false` 派彩也算有下文;T06 取证这类回调是否留行,不留行就要先补一个可查的痕迹)且**没有已发出的整局结算事件**(按 `provider + roundRef` 判,不按 txRef);BetNSettle 的局直接排除(D-261)。
4. 局**没有被人工作废**(作废锚 `voidTxRef(providerRoundKey(...))` 不存在);
5. **已到期**:有 `roundSettleTime` 的(cryptogame)→ `!awaitingSettlement(...)`;没有的 → `now ≥ firstBetAt + pendingRoundHours(provider)`(PO ② / D-254);
6. **到期时刻 ≥ 上线水位**(PO ④):任务首跑时把当时时刻写进 `SystemState[provider-loss-accrual:since]`,只补到期时刻不早于它的局。

**事件**:经 §3.1 出口发 `source: 'lossAccrual'`,`txRef` = 该局**最后一笔 BET 的 txRef**(真实存在于本局,便于对账追溯),`occurredAt` = 到期时刻。

**任务**:新调度项(建议键 `provider-loss-accrual`,10 分钟一轮):
- 候选按到期时刻升序、带时间窗下界(到期时刻 ∈ [水位, now])、每轮上限与补漏同为 500;扫描走 `ProviderTransaction (provider, createdAt)` / `(tenantId, createdAt)` 索引,事件侧走 `AnalyticsEvent (tenantId, type, occurredAt)` 索引(与缺口面板同一套已实测过的取数方式)。
- 跨租户任务 → 登记 `crossTenantSweeps.ts`(写理由)。
- 返回值含 `accrued / skippedAwaiting / backlog(到期超过**补计容忍时长**仍未补,与 §3.5 同一个常量)/ failed`;降级判据:`failed > 0` 或 `backlog > 0` → 黄灯;处置方登记 = 平台。**正常的不许黄**(0 待补是常态)。

### 3.4 迟到派彩(PO ③)
- **返佣**:返佣订阅者处理 `source !== 'lossAccrual'` 的整局结算事件时,若同一 `provider + roundRef` 已有 `lossAccrual` 事件、且本局已有 `ReferralEarning` → 在同一个 advisory lock 事务内 `reverseReferralForRound` → 按事件当下的净额重新 `accrueReferralCommission`(赢了则净输赢 ≤ 0,自然不计)。
- **发放键改为代次键(否则上一条重算必被挡住,见 §0)**:`keys.referral` 第一次仍是 `ref:{roundId}:{level}`(**存量键逐字不变**);本局本级每被冲回一次,下一次重算用 `ref:{roundId}:{level}:{n}`,`n` = 锁内查到的本局本级已有发放行数。**分支先后**:同一 `provider + roundRef` 已有 `lossAccrual` 事件时,订阅者**先**在锁内 `reverseReferralForRound`、**再**调 `accrueReferralCommission` —— 计提入口开头那道「本局已有计提行就返回」的预检看到的已是撤回后的状态,所以不会挡住重算;那道预检只管**没有补计事件**的局的重复投递。同一条迟到事件被重复投递,会再「撤回 → 重算」一次、代次加一、佣金金额不变 —— 这是允许的(§10)。
- **同一缺陷的现有落点一并修(需 PO 批 PRD 时确认范围)**:EliteHubz「取消整局 → 重开局 → 重新完结」依赖同一个「冲回后重算」(`src/integrations/elitehubz/wallet.ts:204-207` 注释),今天重开局之后的佣金**静默为零**。代次键上线后这条路径自然恢复;验收单列一条(§4)。
- **活动**:执行器**不改**。补计时按「输」发过的奖不追回;真实派彩到来时,「赢」类规则的幂等键从未用过,会按事实正常发放(玩家确实赢了)。
- **信号**:缺口面板计「补计后迟到派彩 N 局」(事实判定:有 `lossAccrual` 事件且现在局内有派彩行),不新增事件类型。

### 3.5 缺口面板(修 #10)
- 删 `PROVIDER_GAP_STRUCTURAL`;折叠键加厂牌(`vendorOf(gameCode)`,T06 取证现有厂牌推导函数),每行一个 `(provider, vendor)`。
- **每行八列(唯一清单,§2 目标 4 与 §4 验收都指这一份)**:① 总局数 · ② 实时有结算 · ③ 我方补计 · ④ 待补 · ⑤ 上线前到期(不补计)· ⑥ 仍缺口 · ⑦ 补计后迟到派彩 · ⑧ 补计后对方仍「进行中 / 已取消」(读 `ProviderBetOrder.result`,**只展示**;列头注明「截至拉取时刻」—— 对方注单按交易时间过滤、每天只拉一次,进行中的局不会被重拉(D-261 / 契约对照 K-08),要不要滚动重拉与 T02 一起定,本 PRD 不预设)。`explicit` 行 ③④⑤⑦⑧ 恒为 0。④⑤⑥ 三列的划分见下一条。
- **`payoutOnly` 行按到期时刻分三档,只有第三档算缺口**:① 到期时刻早于上线水位 →「上线前到期(不补计)」,语气 `accepted`(灰,不黄),7 天窗口滑过后自然消失;② 到期不满**补计容忍时长** →「待补」,不黄;③ 到期超过容忍时长仍无任何结算事件 →「仍缺口」,黄,处置「补计任务落后或未运行,看服务状况里补计任务那一行」。**容忍时长只有一个常量**(建议 1 小时,放 `lossAccrualSpec`),补计任务的 `backlog` 判据(§3.3)与本条共用。
- `explicit` 行缺口 > 0 → 黄,处置「找供应商核对这些局为什么没有整局结算」;全 0 → 绿。「结构性 · 已知 / 本面板只度量」那档删除。
- 宽限期改读 `providerLimitsFor(null, provider).pendingRoundHours`,删 `GAP_GRACE_HOURS`;窗口 7 天、5 万局上限不变。

### 3.6 角色视角
- 推广人:在推广页看到输局也产生佣金;迟到派彩导致佣金减少时,流水里是一条冲回(与现有退款冲回同形)。
- 租户运营:无新入口;缺口面板(现有位置)看到按厂牌的覆盖情况。
- 平台运营:平台接入面「悬单小时数」同时决定补计宽限(字段说明文案补一句);服务状况页多一条补计任务。

### 必填四格
- **幂等**:补计**第二次跑是错误的**。锚:① 事件级 —— 判定条件 3「没有已发出的整局结算事件」+ 任务单实例串行(调度租约);② 返佣 —— `roundId` + advisory lock;③ 活动 —— `RewardGrant.idempotencyKey`(`promo:{ruleId}:bet:{anchor}`)。迟到重算**重复跑是合法的**(同一局可以多次「冲回 → 重算」),所以重算用**代次键**而不是那把稳定键(§3.4)—— 稳定键正是今天把重算静默挡掉的原因;流水冗余在 §10 登记。
- **运营入口**:不加开关(PO ⑤);宽限期入口 = 平台接入面现有「悬单小时数」;观测入口 = 缺口面板 + 服务状况页补计任务行。
- **失败信号**:补计任务 `failed / backlog` 黄灯;`payoutOnly` 行「仍缺口」黄灯;退役日后缺供应商的事件让投递失败(现有投递失败信号)。**已知的「看起来正常但不发钱」路径是重算被稳定键挡住**(§0 / §3.4),本 PRD 以代次键修掉并有验收;修后不发的每一局都会以缺口或「待补」出现在面板上。
- **消费方**:`pendingRoundHours` 读方 = 悬单表 · 注单页 · **补计判定(新)· 缺口面板(新)**;`source` 字段读方 = 返佣订阅者(§3.4)· 缺口面板(§3.5);水位 `SystemState` 键读方 = 补计任务自身。

## 4. 验收标准
- [ ] 正常:cryptogame 一局只下注、过预定结算时刻无派彩 → 下一轮补计 → 推广人得一笔佣金(= 净输 × 费率);一条「输了才发」活动规则发一笔奖金。
- [ ] 正常:EliteHubz JILI 一局只下注、24 小时无派彩 → 同上;把平台「悬单小时数」改成 2 → 2 小时后补计。
- [ ] 边界:PRGM(`explicit`)与未登记厂牌的同形局 → **不补计**,缺口面板对应行标黄「找供应商核对」。
- [ ] 边界:局被人工作废 / 下注被全额退回 → 不补计。
- [ ] 边界:上线水位之前到期的局 → 不补计。
- [ ] 幂等:补计任务连跑三轮 → 事件一条、佣金一笔、奖金一笔;补漏任务同时跑 → 不重复。
- [ ] 补漏锚(#1):EliteHubz「派彩不带完结 → 完结 → 跑一轮补漏」→ 返佣只有一笔、活动只发一次;删掉统一出口里的 `provider` 或局号构造 → 该用例红(证伪)。
- [ ] 迟到派彩:补计后来一笔派彩使净输赢 ≤ 0 → 佣金被冲回、`ReferralEarning` 无残留;派彩小于投注 → **重算后佣金 = 新净输 × 费率且不为 0**(发放表多一行代次键 `ref:{roundId}:{level}:1`);同一局第二次迟到派彩 → 代次 `:2`,结果仍正确;**同一条迟到事件重复投递 → 代次再加一、佣金金额不变**;活动奖金不变;缺口面板「补计后迟到派彩」+1。
- [ ] 现有缺陷:EliteHubz「下注 → 派彩带完结(计佣)→ 取消整局 → 重开局 → 重新完结」→ 佣金按重开后的净输重算且**不为 0**(改前同一用例佣金为 0,先在改前代码上跑一次留证)。
- [ ] 遗留档:退役日前、无 `provider` 的事件重放 → 返佣锚仍是 `pp:{roundRef}`、**活动锚仍是 `provider:{roundRef}`**(两个都用改前代码算出的锚串做 fixture);退役日后无 `provider` 的事件 → 两个消费方都不处理、这次投递落失败、服务状况页可见。
- [ ] 缺口面板:按厂牌分行;补计任务正常时 `payoutOnly` 行「仍缺口」= 0、不黄;上线水位前到期的局只进「上线前到期」列(灰);刚到期不满容忍时长的局只进「待补」列;补计过而对方注单仍 `Ongoing` 的局计入核对列;宽限期随「悬单小时数」变;页面上不再出现「只量出来 / 不会自动补」的文案。
- [ ] 失败信号:补计任务抛错 / 积压 → 服务状况页黄灯;无待补时不黄。
- [ ] 隔离:补计按局所属租户计返佣与活动;缺口面板租户视图只看本租户。
- [ ] 资金:所有佣金 / 冲回凭证借贷相抵;账本自洽核对全绿。
- [ ] 权限:无新增权限;缺口面板维持现有可见范围。

## 4.5 新增机制清单

| 机制 | 服务产品还是开发过程 | 目标产品里谁用 | 不做会怎样 |
|---|---|---|---|
| 统一整局结算发事件出口 | 产品 | 平台(返佣 / 活动的正确性底座) | 补漏与实时锚继续分叉,返佣与活动双发(#1)|
| 补计任务 `provider-loss-accrual` | 产品 | 推广人(输局佣金)· 玩家(输局活动) | 头部厂牌输局永不计佣、不触发活动(Q3)|
| 事件 `source` 字段 | 产品 | 平台运营(缺口面板分辨实时 / 补计)· 返佣订阅者(迟到重算判据)| 迟到派彩无法识别、面板分不出覆盖来源 |
| 返佣发放**代次键** `ref:{roundId}:{level}:{n}` | 产品(防御)| 推广人(冲回后重算的佣金)| 迟到派彩与 EliteHubz 重开局两条路径佣金静默归零(§0 已证实)|
| 退役日判定(缺供应商的事件)| 产品(防御,PO 2026-09-15 #1 已定)| 平台(保住已落库锚、挡住上线前入队的错锚补漏事件)| 退役日后错锚事件落进 `pp` / `provider` 幂等域重复计佣与发奖 |
| 补计容忍时长常量(补计积压与缺口面板共用)| 产品 | 平台运营(黄灯不误报)| 缺口面板每 10 分钟反复变黄,整页没人看 |
| 上线水位 `SystemState[provider-loss-accrual:since]` | 开发过程(存量边界)| 三问:存量行 —— 本机 EliteHubz 流水 0、cryptogame 本机 389 笔下注;线上数量未知 · 谁开 —— 任务首跑自动写 · 什么时候 —— 上线后第一轮 | 首跑会把全部历史到期局一次补发(与 PO ④ 相反)|

## 5. 影响模块 / 改动点(派 T06 前按协议 §3 逐条重新取证;T01 / T04 会先改到发事件函数附近与悬单)
- [ ] 数据模型 `prisma/schema.prisma`:**不改,不新增模型**(水位进 `SystemState`)。
- [ ] 服务:新 `providerRoundSettled`(出口)· 新 `lossAccrualSpec`(纯层,含容忍时长常量)+ 补计执行件 · `src/lib/rewards.ts` `keys.referral` 代次键 + `src/lib/referrals.ts` 计提处取代次 · `promoBackfill.sweepRoundSettled` 改调出口 · `promoSubscribers` 返佣分支(迟到重算、遗留档判定)· `promoEventInput`(遗留档判定)· `providerRoundGap` / `providerRoundGapSpec`(按厂牌、删手写表与宽限常量)· `scheduler.JOBS` 新任务 · `cronDegraded` / `cronDegradedOwner` 登记 · `crossTenantSweeps` 登记。
- [ ] 钱包:`src/integrations/elitehubz/wallet.ts` `emitRoundSettled` 改调出口 · `src/integrations/cryptogame/wallet.ts` `cgWin` 内联改调出口。
- [ ] 事件:`src/lib/eventTypes.ts` `round.settled` payload。
- [ ] 接口 / 后台 UI:缺口面板现有渲染处按厂牌分行与新列(T06 取证落点);平台接入面「悬单小时数」字段说明补一句。
- [ ] 玩家 UI:无。
- [ ] 权限 / 导航:无。
- [ ] 连带项:`docFacts` 的定时任务计数(`JOBS` 真值)· `jobAreas` 归区 · 服务状况页任务说明文案 · **引用旧结论「只度量 / 不补计提」的位置(2026-09-15 逐个核过)**:`src/app/admin/services/ServicesClient.tsx:348`(注释)与 `:355`(页面文案「要不要补计提由你定,本面板不会自动补」)· `src/lib/providerRoundGapSpec.ts:24-26`(「只度量,不动判据」)与 `:134`(cryptogame 备注「缺口数基本等于全输局数,不是故障」)· `src/lib/providerRoundGap.ts` 文件头 · `test/providerRoundGap.test.ts:21`(文件头)与 `:305`(用例「非目标:这个面板只读 —— 不补计提」)· `src/integrations/elitehubz/wallet.ts:204-207` 注释(重算今天算不出来,修后注释要与事实一致)。
- [ ] 文档:`docs/flows.md`(补计链路与迟到重算)· `docs/product-architecture.md` 与 `docs/features.gen.py:252`「返佣覆盖缺口度量」+ 重生成 `docs/features.xlsx` —— **按 plan §2 共享文档规则归 T05**;若 T06 晚于 T05 合入,由 T06 回写并在派单写明 · `docs/knowledge-base-player.md` 推广返佣口径若写了「输局不计」要改 · `docs/prd/2026-09-04-growth-audit-fixes.md` 加推翻指针 · `CHANGELOG`(指挥官)。

## 6. 数据 / 隐私 / 合规
- 不新增个人数据;不涉及地理封锁、KYC、密钥。
- 「禁止按风险画像定向发营销」红线不受影响:补计只让既有活动规则按真实输赢触发,不引入按人群的新判定。

## 7. 风险与回滚
- **误判为输**(对方超宽限期后才派彩):返佣由 §3.4 重算纠正;活动奖金不追回(PO ③,§10)。宽限期可在平台接入面调大。
- **cryptogame `roundSettleTime` 缺失的存量行**:按条件 5 走「悬单小时数」分支,不会永远不补也不会立刻补。
- **规模**:任务每轮有上限、候选带时间窗;缺口面板维持 5 万局上限与「超出扫描上限不出数」。10 万日活下的曲线按「先量再定」,不预先优化。
- **回滚**:从 `JOBS` 摘掉补计任务即停补计;已计佣金是正常佣金(对应真实净输),不需要撤。统一出口与事件字段改动向后兼容(消费侧不重校、`backfill` 字段保留)。

## 8. 测试要点
- 纯层单测:`lossAccrualSpec` 六个条件逐条正反用例(含 `payoutOnly` / `explicit` / 未登记厂牌、作废、全额退回、水位边界、`roundSettleTime` 有无);出口 payload 构造对两家逐字等于改前实时锚(**用改前代码算出的锚串做 fixture**,别用新函数自证)。
- E2E(`betting_test`,直接调钱包导出函数与任务函数,自建夹具租户、跑完删):§4 各条;EliteHubz #1 场景证伪;迟到派彩三档**断言重算后的佣金金额**(不只断「有冲回」),另加「同一条迟到事件投递两次 → 金额不变」;EliteHubz 重开局重算(改前代码上先跑出佣金 0 留证);遗留档两档(返佣锚与活动锚各一条);补计与补漏并发跑一次。
- 守卫:全仓除出口外不许出现 `AnalyticsEvents.roundSettled(` / `type: 'round.settled'` 手拼(两个方向证伪);`PROVIDER_GAP_STRUCTURAL`、`GAP_GRACE_HOURS` 不许回来。

## 9. 定稿前自查
- [x] **正确性/资损**:重复跑(§3.3 幂等三层)· 迟到派彩(§3.4)· 并发(补计 × 补漏 × 实时派彩:返佣 advisory lock 串行、活动幂等键)· 误判(§7)逐个走过。
- [x] **与既有模块重叠/冲突**:返佣计提与冲回、悬单小时数、`awaitingSettlement`、作废锚、`providerTxnNet` 全部复用;两份宽限期收成一份;红线 D-254 保留。
- [ ] **改动点连带完整**:§5 已对着真实代码列出;**派单前重新取证**(T01 / T04 合入后落点会移)。
- [x] **边界/失败/权限/隔离**:空局 / 撤光 / 作废 / 水位前 / 未登记厂牌;失败黄灯;无新权限;按局所属租户计。

## 10. 接受的风险

| 提出的问题 | 为什么不解决 | 什么条件下回来处理 |
|---|---|---|
| 补计按「输」发过的活动奖金,真实派彩迟到后不追回 | PO ③ 选 A;冲正件不含活动奖金是通用缺口(C-28),单为这一条补会扩到所有撤注路径 | C-28 在 roadmap 排期时一并处理 |
| 迟到派彩重算每来一条真实结算事件(含同一条事件的重复投递)就撤回重算一次(多次派彩的局流水里多几条冲回 / 重计,发放表多几行代次键) | 结果正确、账平;稳定键会把合法的重算静默挡掉(§0 已证实)| 流水条数成为客诉或报表噪声时 |
| 冲回不退还返佣预算占用,重算会再占一次预算 | 冲回件今天就不退预算;补上要改预算口径,超出本 PRD | 返佣预算因重算被提前耗尽时 |
| 实时事件的投注 / 派彩合计改为扣除退款 / 收回(§3.1) | 修正方向:撤掉的注不该算投注;返佣本来就按净额重算 | 若某条活动规则依赖原始合计(派单前取证:活动条件字段有无依赖)|
| EliteHubz `/wallet` 扣款不当下注计 | 文档 §2.11 定义为独立钱包动作,不是游戏局;我方一贯记 `ADJUST`(去函确认 wallet / promowin 语义,见契约对照 §5)| 对方或实测证明某厂牌用 `/wallet` 承载真实下注时 |
| 对方注单「进行中 / 已取消」只做核对、不阻止补计 | D-254:保留「对方拉回的账不进发放判定」红线;对方真取消会发 `/refund` Type 4,冲正件会撤佣金 | 核对列长期非 0 时 |
| 完结回调的 `TotalPayout` 字面是「本局合计」,我方按追加额全额入账(契约对照 K-13)| 口径要对方答复,已进去函;它影响的是入账金额而非「有没有下文」,补计判定按条件 3 不受影响 | 对方答复后;若是合计口径要改完结入账并复核返佣净额 |
| 宽限期按供应商一档,不按厂牌细分 | 平台接入面字段只有供应商级;没有厂牌级实测数据支撑细分 | 线上实测某厂牌尾部明显超过 24 小时时 |
