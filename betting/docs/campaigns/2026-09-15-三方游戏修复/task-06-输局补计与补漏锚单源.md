# T06 · 三方输局补计(返佣与每局活动)+ 补漏锚单源 + 缺口面板按厂牌(C 档)

> 战役「三方游戏修复」T00 已批 PRD 的实现单。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-15-三方游戏修复/plan.md`。**权威规格是 PRD** `docs/prd/2026-09-15-provider-loss-accrual.md`(D-268 已批,定稿日期 2026-09-15)——本派单不复述 PRD 全文,只做「可执行化」:把 PRD §3 的规则落到具体函数/行号,并把 §5「派单前重新取证」的结果写在下面 §3。**PRD 与本派单冲突时以 PRD 为准**,发现冲突写回报④退回指挥官裁。
> **前置单全部合入 master**:T01(`e0b310b0`)· T01b(`421d7048`)· T02(`99de994f`)· T03(`2df548ae`)· T04(`cba5646c`)· T07(`4ea191ec`)。T01 独立关卡验收 🟢 通过。**从 master 起分支**(`f0197bb0` 或更新),在自己的 worktree 里干活。
> **T05 可能同时在跑**(另一个 worktree,触碰面不相交——T05 只碰 `test/tenantScopeGuard.test.ts`/`betLimits.test.ts`/`providerInboundReject.test.ts`/`providerUnsupported.test.ts`/`scripts/e2e-*.ts`/`crossTenantSweeps.ts`(仅恢复一条登记,追加不改你的行)/共享文档;本单碰 `crossTenantSweeps.ts` 是**追加一条新登记**,与 T05 的恢复动作是同一文件的两处不同插入点,合并时按追加合并,冲突概率低但不为零——发现真冲突就在回报里点名,不要自己二选一丢内容)。

## 1. 背景

三方游戏(cryptogame 全部 + EliteHubz 的 JILI/JDB 两个厂牌)"只在派彩时给结算信号"——全输的局不产生任何"整局结算"事件。推广返佣与"每局触发"类活动都只订阅这个事件,于是**这几家的全输局,推广人一分佣金都拿不到,"输了才发"类活动永不触发**。另外,补漏任务把丢了供应商/局号的旧事件重放时用的锚,和实时路径、这次新增的补计路径三条锚不一致,会导致同一局按不同锚重复计佣/重复发活动奖(盘点 #1)。本单：①收口成唯一发事件出口(锚统一)②新增补计任务,把"输光了"这件事本身也变成一个会发的事件③把返佣冲回后重算的幂等键从"一次性"改成"代次",堵住"重算被自己的幂等挡住"这个今天已经在生产发生的静默归零(L-131,EliteHubz 重开局场景已实测复现,佣金恒为 0)④缺口面板按厂牌重画,不再把 JILI/JDB 的正常输局误报成"结构性异常"。

## 2. 范围 + 明确不做

### A · 统一发事件出口(PRD §3.1,修盘点 #1 的根)

新增唯一出口(建议文件 `src/lib/providerRoundSettled.ts`,payload 构造抽成纯层,便于单测喂数据):

```
入参:{ provider, tenantId, userId, gameCode, rawRoundRef, txRef, source, occurredAt? }
source ∈ { 'realtime', 'backfill', 'lossAccrual' }
聚合口径:provider + tenantId + userId + gameCode + rawRoundRef
金额:投注 = BET − REFUND,派彩 = WIN − WINBACK,统一走 src/lib/providerTxnNet.ts
     (playerNetLossCents / stakeForCommissionCents 等既有函数,不要另写一套聚合)
局号:只经 eventRoundRef(provider, gameExt, rawRoundRef) —— src/lib/providerCapabilities.ts:220
```

三处调用方改调这个出口,**不许再手拼 `round.settled` 的 payload**(守卫,见 §4):
- `src/integrations/elitehubz/wallet.ts` 的 `emitRoundSettled`(944 行起,四个调用点:641/743/794/920/1094——**取证发现比 PRD 估计的 4 处多一处**,1094 那处是 T01b 改动新增的重算重发场景,五处都要改调新出口,别漏)
- `src/integrations/cryptogame/wallet.ts` 的 `cgWin` 内联(439 行 `AnalyticsEvents.roundSettled(tx, {...})`)——手写 `` `${game.ext}:${roundId}` `` 与 `eventRoundRef` 算法相同(`compositeRoundRef: true`),**不换幂等域**,只是改成调新出口而不是直接调 `AnalyticsEvents.roundSettled`
- `src/lib/promoBackfill.ts` 的 `sweepRoundSettled`(133 行起)

⚠️ **实时路径的聚合口径会变**(PRD §3.1 末尾已提醒):原来是 BET/WIN 的原始和,改后扣掉 REFUND/WINBACK。唯一读 `betTotalCents`/`winTotalCents` 原始合计的消费方是活动执行器(`src/lib/promoEventInput.ts`)——**先取证这个字段有没有活动规则条件依赖原始合计**(grep `betTotalCents`/`winTotalCents` 在 `promoRules.ts`/规则条件判定里的用法),有依赖就在回报④写清楚、不要擅自改条件判定逻辑,交指挥官裁;没有依赖就正常按新口径实现。

### B · 事件类型与遗留档(PRD §3.2)

- `src/lib/eventTypes.ts:283` 起的 `'round.settled'` payload:`provider` 改必填;新增可选字段 `source`(三值)。**不 bump 版本**(该文件头部有 bump 准则,照做)。
- **消费侧 `provider` 缺失时**(遗留档,只可能来自改动上线前已入队的补漏事件):
  - 事件 `occurredAt` **早于** PP 退役日 → 两个消费方各自保持今天的回落,**锚逐字不变**:返佣订阅者走 `capsOf(undefined) = LEGACY_CAP`(`src/lib/providerCapabilities.ts:165` 起)→ `pp:{roundRef}`;活动执行器锚 `` `${provider ?? 'provider'}:${roundRef}` ``(`src/lib/promoEventInput.ts:158`,**未漂移,精确此行**)。**不许把活动执行器也改成 `pp:`**——换幂等域=同一局奖金可能再发一次。
  - 事件 `occurredAt` **晚于** PP 退役日 → 判畸形,让这次投递失败(走事件投递现有的失败出口,不新建计数;取证现有投递失败出口在哪个文件——搜 `promoSubscribers.ts`/事件分发器里对 handler 抛出异常的处理路径,失败会不会被现有的 `cronDegraded` 之类信号捕捉到,写进回报①)。
  - ⚠️ **取证发现**:**"PP 退役日"目前没有一个独立可比较的常量**——`src/lib/providerCapabilities.ts:157-167` 只有注释写着"已于 2026-09-04 整家退役",`LEGACY_CAP` 定义本身不含日期字段。**这是本单要新建的东西**,不是复用:建议在 `providerCapabilities.ts` 加一个 `export const PP_RETIRED_AT = new Date('2026-09-04T00:00:00Z')`(或按仓库既有的时间戳惯例定成 UTC 常量),供 §3.2 判据引用,并在同一处写清楚这个日期的依据(指向 D-249 或相关裁决记录该退役事实的地方——取证一下 `docs/decisions.md` 或 plan.md 历史台账里有没有明确写这个日期,写进注释)。

### C · 补计判定与任务(PRD §3.3)

新增纯层 `src/lib/lossAccrualSpec.ts`(无 IO、无 `server-only`,喂数据能跑),一局满足全部条件才补计:

1. `settlementSignalOf(provider, vendorCode) === 'payoutOnly'`——`src/lib/providerCapabilities.ts:134` 起,复用,**不要新写判定**。
2. 净投注 > 0(撤光的局不补)——走 `providerTxnNet.ts` 的既有净额函数。
3. 局内**没有收到过任何派彩/完结回调**(不论是否入账——对方 `CreditToWallet=false` 的派彩也算有下文;**取证这类回调今天是否留行**:看 `src/integrations/elitehubz/wallet.ts` 里 `CreditToWallet=false`/`CompleteRound=false` 分支——840 行附近注释"false/缺席=纯粹的『局已完结』信号:只发 round.settled,不动钱"表明**今天已经留了一条 `ProviderTransaction` 记录**(具体类型自己核实,可能是纯粹的 COMPLETE 类型行、不动金额);如果这类回调确实落行,判定 3 直接查有没有这类行即可,不需要另建"可查的痕迹"）且**没有已发出的整局结算事件**(按 `provider + roundRef` 判,不按 txRef);BetNSettle 的局直接排除(D-261,查 `src/integrations/elitehubz/wallet.ts` 里 BetNSettle 相关函数如何标记局、判定 3 要把这类局过滤掉)。
4. 局**没有被人工作废**(作废锚 `voidTxRef(providerRoundKey(...))` 不存在——`src/lib/pendingRoundsSpec.ts:206` `voidTxRef`、`src/lib/providerCapabilities.ts:268` `providerRoundKey`,均未漂移,直接复用)。
5. **已到期**:有 `roundSettleTime` 的(cryptogame)→ `!awaitingSettlement(...)`(`src/lib/pendingRoundsSpec.ts:276` 起,直接复用);没有的 → `now ≥ firstBetAt + pendingRoundHours(provider)`(`src/lib/providerLimitsSpec.ts` 的 `pendingRoundHours` 字段,平台级,默认 24——精确函数名与调用方式自己在 `providerLimitsFor` 周边核实)。
6. **到期时刻 ≥ 上线水位**:任务首跑时把当时时刻写进 `SystemState[provider-loss-accrual:since]`(`SystemState` 模型 `key/value/updatedAt` 三字段,`prisma/schema.prisma:1621`,只补到期时刻不早于它的局)。

事件:经 §2 A 出口发 `source: 'lossAccrual'`,`txRef` = 该局最后一笔 BET 的 txRef,`occurredAt` = 到期时刻。

新调度任务(建议键 `provider-loss-accrual`,10 分钟一轮,登进 `src/lib/scheduler.ts` 的 `JOBS` 数组——当前 51 条):
- 候选按到期时刻升序、带时间窗下界、每轮上限 500(与补漏同);扫描走 `ProviderTransaction (provider, createdAt)` / `(tenantId, createdAt)` 索引,事件侧走 `AnalyticsEvent (tenantId, type, occurredAt)` 索引(与缺口面板同一套已实测过的取数方式,`providerRoundGap.ts` 文件头注释里有索引依据可参考)。
- 跨租户 → 登进 `src/lib/crossTenantSweeps.ts`(格式:`{ file, symbol, model, reason }`,照抄该文件现有条目的写法,如 `sweepHolds`/`sweepBoosts` 那两条)。
- 返回值含 `accrued / skippedAwaiting / backlog / failed`;降级判据 `failed > 0 || backlog > 0` → 黄灯,登进 `src/lib/cronDegraded.ts` 的 `PREDICATES`(格式照抄该文件里 `profile-refresh`/`solvency-check` 那种 `(s) => string | null` 写法),处置方 = 平台(登进 `src/lib/jobAreas.ts` 的 `JOB_AREA` 表,域建议 `rewards`——当前该表 47 条登记,`test/jobAreas.test.ts` 双向校验会强制你登记,不登会红)。

### D · 迟到派彩与代次键(PRD §3.4,本单最容易出错的一节)

- **返佣重算**:返佣订阅者(`src/lib/promoSubscribers.ts`)处理 `source !== 'lossAccrual'` 的整局结算事件时,若同一 `provider + roundRef` 已有 `lossAccrual` 事件、且本局已有 `ReferralEarning` → 在同一个 advisory lock 事务内 `reverseReferralForRound`(`src/lib/referrals.ts:73` 起,直接复用,**不新增部分冲回接口**)→ 按事件当下的净额重新 `accrueReferralCommission`。(勘误 2026-09-17:逐局计佣入口已删除,推广佣金改按天结算,见 PRD 2026-09-17-referral-turnover-commission)
- **发放键改代次键**(否则重算被自己的幂等挡住,L-131 已实测复现):`src/lib/rewards.ts:40` `keys.referral = (roundId, level) => \`ref:${roundId}:${level}\``。**存量键逐字不变**(第一次仍是 `ref:{roundId}:{level}`);本局本级每被冲回一次,下一次重算用 `ref:{roundId}:{level}:{n}`,`n` = 锁内查到的本局本级已有发放行数(查 `RewardGrant` 表按 `tenantId + idempotencyKey` 前缀模糊匹配,或另设计一个可靠计数方式——**唯一约束是 `@@unique([tenantId, idempotencyKey])`**,`prisma/schema.prisma:3100`,精确匹配,想清楚"数已有发放行数"这一步本身要不要加锁防并发计错)。
- **分支先后**:同一 `provider + roundRef` 已有 `lossAccrual` 事件时,订阅者**先**在锁内 `reverseReferralForRound`、**再**调 `accrueReferralCommission`——计提入口开头那道"本局已有计提行就返回"的预检看到的已是撤回后的状态,不会挡住重算;那道预检只管**没有补计事件**的局的重复投递。(勘误 2026-09-17:逐局计佣入口已删除,推广佣金改按天结算,见 PRD 2026-09-17-referral-turnover-commission)
- **同一条迟到事件被重复投递** → 会再"撤回→重算"一次、代次加一、佣金金额不变(允许,PRD §10 已登记接受)。
- **现有缺陷一并修**:EliteHubz"取消整局→重开局→重新完结"依赖同一个"冲回后重算"机制,今天重开局之后佣金**静默为零**——**这句结论在 §2 A 的注释里已确认位置漂移到 `src/integrations/elitehubz/wallet.ts:229-232`**(不是 PRD 写的 `:204-207`,T01 插入了新函数 `ehAssertActive` 导致后移约 25 行)。代次键上线后这条路径应自然恢复,**验收单独列一条**(§4):改前代码上先跑出佣金 0 留证,改后同一场景佣金不为 0。改完顺手把这段注释里"正等着新的 `round.settled` 重算"那句话核实是否仍然准确(如果还准确就不用改措辞,只是这段注释描述的"等待"现在真的会被满足了,可以补一句"已由 T06 的代次键机制解决"之类,不强制)。
- **活动不改**:执行器锚与幂等键不变。

### E · 缺口面板按厂牌(PRD §3.5,修盘点 #10)

- 删 `src/lib/providerRoundGapSpec.ts` 里的 `PROVIDER_GAP_STRUCTURAL` 手写表(`test/providerRoundGap.test.ts` 会有相关断言,同步改)。
- 折叠键加厂牌:`vendorOf(gameCode)` 这个函数名是 **PRD 里的占位名,实际不存在**——**取证发现真实的厂牌码来源是两条路**:① 数据库列 `ProviderGame.vendorCode`(`prisma/schema.prisma:738`,由目录同步写入,聚合商场景下才有值,直连供应商恒 NULL);② 从游戏码前缀现算,`src/lib/elitehubzReconcileSpec.ts:29` 的 `ehVendorSegment(gameCode)` 函数(已在 `pendingRoundsSpec.ts:388` 被使用,同一个函数,注释写明"三个消费方一次到位、切法单源")。**本单折叠缺口面板时用 `ehVendorSegment`,与 `pendingRoundsSpec.ts` 那处保持同一个函数、同一种切法**,不要另外读数据库列或自己写第二套厂牌码推导——那会制造"两处厂牌码算法不同源"的缺陷类(纪律 ②ᵃ 同类)。
- 每行八列(PRD §3.5 逐条抄):① 总局数 · ② 实时有结算 · ③ 我方补计 · ④ 待补 · ⑤ 上线前到期(不补计)· ⑥ 仍缺口 · ⑦ 补计后迟到派彩 · ⑧ 补计后对方仍"进行中/已取消"(只读展示,读 `ProviderBetOrder.result`,列头注明"截至拉取时刻")。`explicit` 行 ③④⑤⑦⑧ 恒为 0。
- **`payoutOnly` 行按到期时刻分三档,只有第三档算缺口**:① 早于上线水位→"上线前到期(不补计)",灰、非黄,7 天窗口滑过后自然消失;② 到期不满**补计容忍时长**(建议常量放 `lossAccrualSpec.ts`,建议值 1 小时)→"待补",不黄;③ 超过容忍时长仍无任何结算事件→"仍缺口",黄。补计任务的 `backlog` 判据(§2 C)与本条共用同一个容忍时长常量。
- `explicit` 行缺口 > 0 → 黄,处置"找供应商核对";全 0 → 绿。"结构性·已知/本面板只度量"那档删除(即删掉 `src/app/admin/services/ServicesClient.tsx` 里"要不要补计提由你定,本面板不会自动补"那句文案——**取证位置:注释块约在 342-350 行、文案原句约在 357 行**,PRD 写的 `:348`/`:355` 有约 2-9 行的漂移,改之前先精确重新 `grep -n` 一次确认当前行号,因为你的分支会先合并 master 到最新)。
- 宽限期改读 `providerLimitsFor(null, provider).pendingRoundHours`,删 `GAP_GRACE_HOURS` 常量(`providerRoundGapSpec.ts` 里,取证时它在 24 行附近的" 只度量,不动判据"那段说明之后)。

### F · 数同类:返水 / 打码 / VIP 经验(PRD §2 非目标,已取证确认不改)

**指挥官已代为取证,结论:这三者都不依赖 `round.settled` 事件,不会像返佣一样漏算全输局,本单不改动它们**:
- **返水(实时,`rebate-accrual`)**:订阅 `bet.placed`(`src/lib/promoSubscribers.ts:261-263`,注释原话"PP 挂 bet.placed 而非 round.settled:返水按下注计提")——下注当笔即计提,与派彩结果无关。
- **周期性亏损返现(cashback,`promo-sweep-settle`)**:`src/lib/cashback.ts` 的 `netLossByUser` 直接对 `ProviderTransaction` 做 `groupBy` 聚合,不经任何事件。
- **打码贡献**:`recordWagering`(`src/lib/bonus.ts:232`)在下注事务内同步调用(`cryptogame/wallet.ts:328`、`elitehubz/wallet.ts:442,615`、`lottery.ts:732`、`games/engine.ts:205`),`promoSubscribers.ts:33` 注释明写"打码推进是事务内同步副作用,挪到 post-commit 会复活双花"——与结算事件无关。
- **VIP 经验**:实时逐笔用 `addVipXpInTx`(下注同事务同步写,`cryptogame/wallet.ts:327`),周期重放用 `periodXpByUser`(`src/lib/vipRewards.ts:187/220/222`,直接聚合 `GameRound`/`ProviderTransaction`/`LotteryBet` 三源),同样不依赖事件。

**不需要证伪这条结论,但如果你在实现过程中发现上述任一函数其实间接读了 `AnalyticsEvent` 的 `round.settled` 行(比如某个我没扫到的分支),必须停下来写回报③,不要自己顺手把它也接上补计出口**——那超出本单范围,按纪律"中途发现要动第二层就当场升档"处理。

### 明确不做

- 不回补上线前已到期的局(PO ④)。
- 不加开关,全租户直接生效(PO ⑤)。
- 不读 `ProviderBetOrder` 做任何发放判定(D-254 红线)。
- 不修"撤注时活动奖金不撤"(C-28,进 roadmap)。
- 不把 EliteHubz `/wallet` 扣款当下注计。
- BetNSettle 的局永不进待补计(D-261,已在 §2 C 判定 3 写明)。
- 不改返水、打码、VIP 经验的触发(§2 F,已取证确认)。
- 不改 `prisma/schema.prisma`(水位进 `SystemState`,不新增模型)。
- 不做"进度类"活动任务(连赢/连输/活跃天)对补计事件的跟随。
- 四份共享文档(`product-architecture.md`/`integrations.md`/`roadmap.md`/`features.gen.py`+xlsx)按 plan §2 共享文档规则归 T05;**如果 T06 晚于 T05 合入,由你回写并在回报⑤写明**(先看 plan.md 里 T05 当前状态判断)。`docs/flows.md`(补计链路与迟到重算)、`docs/knowledge-base-player.md`(若写了"输局不计"要改,先 grep 一下有没有这句)、`docs/prd/2026-09-04-growth-audit-fixes.md`(加两处推翻指针,原文见该 PRD `:50` 与 `:124`/`:132`)由你自己回写,不等 T05。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `src/lib/providerRoundSettled.ts`(新,统一发事件出口)|
| 2 | `src/lib/lossAccrualSpec.ts`(新,纯层判定六条件 + 容忍时长常量)|
| 3 | 补计执行件(建议 `src/lib/lossAccrual.ts`,带 `server-only`,调 spec + 出口 + 写 `SystemState` 水位)|
| 4 | `src/lib/rewards.ts`(代次键)· `src/lib/referrals.ts`(计提处取代次)|
| 5 | `src/lib/promoBackfill.ts`(`sweepRoundSettled` 改调出口)· `src/lib/promoSubscribers.ts`(返佣迟到重算分支 + 遗留档判定)· `src/lib/promoEventInput.ts`(遗留档判定)|
| 6 | `src/integrations/elitehubz/wallet.ts`(五个 `emitRoundSettled` 调用点改调出口)· `src/integrations/cryptogame/wallet.ts`(`cgWin` 改调出口)|
| 7 | `src/lib/eventTypes.ts`(`round.settled` payload `provider` 必填 + `source` 字段)|
| 8 | `src/lib/providerCapabilities.ts`(新增 `PP_RETIRED_AT` 常量)|
| 9 | `src/lib/providerRoundGap.ts` / `providerRoundGapSpec.ts`(删手写表、按厂牌折叠、八列、删 `GAP_GRACE_HOURS`)|
| 10 | `src/app/admin/services/ServicesClient.tsx`(缺口面板渲染改厂牌分行、删过期文案;补计任务状态行)|
| 11 | `src/lib/scheduler.ts`(新任务)· `src/lib/cronDegraded.ts`(降级判据)· `src/lib/jobAreas.ts`(处置方登记)· `src/lib/crossTenantSweeps.ts`(跨租户登记)|
| 12 | 平台接入面"悬单小时数"字段说明补一句(找 `src/app/admin/`/`src/app/platform/` 下对应表单,取证具体文件)|
| 13 | `docs/flows.md` / `docs/knowledge-base-player.md`(条件)/ `docs/prd/2026-09-04-growth-audit-fixes.md`(两处推翻指针)|
| 14 | 证伪留档 `docs/campaigns/2026-09-15-三方游戏修复/verify/t06/*.log` + `证伪摘要.md`(进 git)|

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 本单不改 schema、不新增模型 |
| 新增 / 改业务流程或账本副作用 | ✅ | `docs/flows.md` 补计链路 + 迟到重算链路(补一节)|
| 新增模块 / 新文件落点 | ✅ | 新增 `providerRoundSettled.ts` / `lossAccrualSpec.ts` / 执行件,跑 `npm run docs:sync` |
| 新增功能 / 阶段推进 | ❌(条件)| 若 T06 早于 T05 合入,`product-architecture.md`/`integrations.md`/`roadmap.md` 归 T05;若晚于 T05,你要回写,回报⑤写明取哪个分支 |
| 已实现功能 → 功能清单 | ❌(条件)| 同上,视合入顺序 |
| 「加功能要动哪几层」 | ❌ | 约定没变 |
| 充值 / 提现 / 账本 / 隔离逻辑 | ✅(条件)| 新任务跨租户 → `crossTenantSweeps.ts` 登记(§2 C);冲回重算涉及账本冲正,不改 `.claude/rules/money-and-ledger.md` 本身 |
| 玩家侧规则 / 状态词 → 知识库 | ✅(条件)| `knowledge-base-player.md` 若写了「三方输局不计返佣」类说法要改,先 grep 确认有没有 |
| 新增 / 改后台页面 | ✅ | 服务状况页缺口面板改厂牌分行、补计任务行,§4 实机证据 |
| 新 npm 脚本 / 运维动作 / env | ✅(条件)| 新增定时任务本身不算运维动作(常驻进程已在跑,只是多一个 JOBS 条目),**不需要**改 `docs/handover-deployment.md`;若发现需要额外运维动作(如首次上线要人工确认水位),回报④写明并按该文档判据补 |
| 每次迭代发布 CHANGELOG | ❌(不归你)| 指挥官统一写 |

## 4. 完成判据

### 行为(逐条对应 PRD §4 验收标准,不要精简,证据要点名)
- [ ] 正常:cryptogame 一局只下注、过预定结算时刻无派彩 → 补计任务下一轮 → 推广人得一笔佣金(= 净输 × 费率);一条「输了才发」活动规则发一笔奖金。
- [ ] 正常:EliteHubz JILI 一局只下注、24 小时无派彩 → 同上;把平台「悬单小时数」改成 2 → 2 小时后补计。
- [ ] 边界:PRGM(`explicit`)与未登记厂牌的同形局 → 不补计,缺口面板对应行标黄。
- [ ] 边界:局被人工作废 / 下注被全额退回 → 不补计。
- [ ] 边界:上线水位之前到期的局 → 不补计。
- [ ] 幂等:补计任务连跑三轮 → 事件一条、佣金一笔、奖金一笔;补漏任务同时跑 → 不重复。
- [ ] 补漏锚(#1):EliteHubz「派彩不带完结→完结→跑一轮补漏」→ 返佣只有一笔、活动只发一次;删掉统一出口里的 `provider` 或局号构造 → 该用例红(证伪)。
- [ ] 迟到派彩:补计后来一笔派彩使净输赢 ≤ 0 → 佣金被冲回、`ReferralEarning` 无残留;派彩小于投注 → 重算后佣金 = 新净输 × 费率且不为 0(发放表多一行代次键 `ref:{roundId}:{level}:1`);同一局第二次迟到派彩 → 代次 `:2`,结果仍正确;同一条迟到事件重复投递 → 代次再加一、佣金金额不变;活动奖金不变;缺口面板「补计后迟到派彩」+1。
- [ ] **现有缺陷(L-131)**:EliteHubz「下注→派彩带完结(计佣)→取消整局→重开局→重新完结」→ 佣金按重开后的净输重算且**不为 0**(**改前同一用例佣金为 0,先在改前代码上跑一次留证**,这是本单最关键的一条回归证据,不许省略)。
- [ ] 遗留档:退役日前、无 `provider` 的事件重放 → 返佣锚仍是 `pp:{roundRef}`、活动锚仍是 `provider:{roundRef}`(两个都用改前代码算出的锚串做 fixture,**不要用新函数自证**);退役日后无 `provider` 的事件 → 两个消费方都不处理、这次投递落失败、服务状况页可见。
- [ ] 缺口面板:按厂牌分行;补计任务正常时 `payoutOnly` 行「仍缺口」= 0、不黄;上线水位前到期的局只进「上线前到期」列(灰);刚到期不满容忍时长的局只进「待补」列;补计过而对方注单仍 `Ongoing` 的局计入核对列;宽限期随「悬单小时数」变;页面上不再出现「只量出来/不会自动补」的文案。
- [ ] 失败信号:补计任务抛错/积压 → 服务状况页黄灯;无待补时不黄。
- [ ] 隔离:补计按局所属租户计返佣与活动;缺口面板租户视图只看本租户。
- [ ] 资金:所有佣金/冲回凭证借贷相抵;账本自洽核对全绿。
- [ ] 权限:无新增权限;缺口面板维持现有可见范围。

### 守卫与证伪
- [ ] 全仓除新出口外不许出现 `AnalyticsEvents.roundSettled(` 或 `type: 'round.settled'` 手拼(两个方向证伪:改回手拼 → 守卫红;走新出口 → 绿)。
- [ ] `PROVIDER_GAP_STRUCTURAL`、`GAP_GRACE_HOURS` 不许回来(源码守卫)。
- [ ] `lossAccrualSpec.ts` 六条件逐条正反用例(含 `payoutOnly`/`explicit`/未登记厂牌、作废、全额退回、水位边界、`roundSettleTime` 有无)。
- [ ] 出口 payload 构造对两家逐字等于改前实时锚(**用改前代码算出的锚串做 fixture**)。
- [ ] 代次键机制:拆掉「先查已有行数再拼代次」的那段逻辑 → 第二次重算应该报唯一约束冲突或产生错误代次,证伪必须点名代次计算被拆掉这件事。

### 收尾(判绿只认退出码;在合并提交上跑)
- [ ] `npm run typecheck` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减;`npm run docs:check` → `EXIT=0`。
- [ ] E2E(`betting_test`,直接调钱包导出函数与任务函数,自建夹具租户跑完删):§4 各条场景、EliteHubz #1 场景证伪、迟到派彩三档、EliteHubz 重开局重算(改前代码上先跑出佣金 0 留证)、遗留档两档、补计与补漏并发跑一次。

### 实机(后台服务状况页缺口面板,1350 / 1920 两档)
- [ ] 缺口面板按厂牌分行、八列都有值;补计任务正常时不黄;过期文案已删;补计任务在服务状况页任务列表里能看到。
- [ ] 按 `.claude/rules/admin-design.md` 列表页标准逐项核:每一列写了 `width`(列宽,取自 `src/lib/adminColumnWidths.ts` 档位常量,八列都要量,不许留一列没写)、`scroll.x` 恰好等于八列列宽之和(横滚 scroll.x 不多不少)、行高在两档屏宽下不因内容多少跳动;1350 / 1920 两档各截一次图核对列宽、横滚、行高三项。

## 5. 文件触碰面

```
src/lib/providerRoundSettled.ts(新)· src/lib/lossAccrualSpec.ts(新)· src/lib/lossAccrual.ts(新,建议名)
src/lib/rewards.ts · src/lib/referrals.ts
src/lib/promoBackfill.ts · src/lib/promoSubscribers.ts · src/lib/promoEventInput.ts
src/integrations/elitehubz/wallet.ts · src/integrations/cryptogame/wallet.ts
src/lib/eventTypes.ts · src/lib/providerCapabilities.ts
src/lib/providerRoundGap.ts · src/lib/providerRoundGapSpec.ts
src/app/admin/services/ServicesClient.tsx
src/lib/scheduler.ts · src/lib/cronDegraded.ts · src/lib/jobAreas.ts · src/lib/crossTenantSweeps.ts
平台接入面「悬单小时数」字段说明所在文件(取证具体路径)
docs/flows.md · docs/knowledge-base-player.md(条件)· docs/prd/2026-09-04-growth-audit-fixes.md
docs/campaigns/2026-09-15-三方游戏修复/verify/t06/
```
**不碰**:`prisma/schema.prisma`、返水/打码/VIP 经验相关文件(§2 F)、T05 的触碰面(§2 头部已列)、`docs/product-architecture.md`/`docs/integrations.md`/`docs/roadmap.md`/`docs/features.gen.py`+xlsx(除非你先确认 T05 已合入且轮到你回写)。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- <§5 每个路径>`,主树/其它 worktree 有人在途就在回报里写明。**先合并最新 master 到自己的分支**(战役进行中 T05 可能已合入,共享文档与 `crossTenantSweeps.ts` 有交集,合并冲突自己解,解不了写回报③退回)。
- **只 `git add` 自己动过的路径,禁 `git add -A`/`git add .`**;`git commit` 前先 `git diff --cached --stat`。
- **证伪纪律**:每次证伪前 `cp` 出字节级新鲜备份(与本次改动写在同一条命令里),恢复只用 `cp`,不出现 `git checkout/restore/stash`;每次证伪的错误文案必须点名被拆掉的那一项。
- **本单是 C 档**(资金语义 + 跨层 + 新增调度任务):动手前过一遍 `.claude/rules/change-discipline.md`,列一遍"这次验证把什么恒定住了"。**尤其注意并发**:补计任务 × 补漏任务 × 实时派彩三条路径可能同时处理同一局,返佣侧靠 advisory lock 串行、活动侧靠幂等键,代次键的"查已有行数"那一步本身有没有并发竞态(两个并发请求都查到 n=0、都想写代次 `:1`)要想清楚,写进回报①的设计说明。
- **worktree 环境**:没有 `.env` 与 `node_modules/.bin`——起 E2E 用 runner 脚本在进程内读取主树 `.env` 换库名 `betting_test`;测试一律经 `npm run`/`npm test`,裸调 `tsx --test` 报 127 是"命令没运行"不是红(L-132)。
- **规模**:任务每轮有候选上限(500)、时间窗下界;缺口面板维持既有扫描上限,不新增无界查询。
- 守卫红了怎么办:先判红得对不对,不许改判定/加豁免/改被扫内容措辞让它绿。
- 不合并、不推、不动 master;不跑 `prisma generate`/`db push`/`npm run build`。

### 提交
```
T06 三方输局补计:统一发事件出口 · 补计任务 · 返佣代次键(修 L-131 静默归零)· 缺口面板按厂牌
```

## 7. 验收方式

- **指挥官按协议 §8.3 八条核**:合并验证目录里对合并提交跑 typecheck/单测/docs:check;E2E 全部场景;证伪逐份 `EXIT=1` 且点名;实机服务状况页缺口面板两档;第 4 节逐条对到实现上。
- **T06 独立关卡**:合入即 spawn 验收子代理(协议 §8.5);考纲 = plan §4 第 1、10 条 + §0 判据 1(#1)、2 + 本 PRD 的 §4 验收节 + 盘点原件 §2 #1 #10 证据列。**L-131 那条回归证据(改前佣金 0、改后不为 0)是验收重点,验收子代理会要求重新独立复现**。
- **回报固定五段、中文**:① 做了什么(文件级;新出口/新纯层的设计思路;代次键并发处理方式)② 物证(`EXIT=` · 证伪摘要 · L-131 回归证据的改前/改后对比数字)③ 停下来的问题(没有写「无」)④ 未做的与原因(含 §2 A "原始合计有无活动规则依赖"的取证结论、共享文档回写归属判断)⑤ 自曝(没有写「这轮没有」)。回报第一句声明档位(C)与理由。
