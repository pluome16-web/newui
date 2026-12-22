# 流程分册 · 充值奖金触发(promoExecutor,L3 规则引擎)

> 本文是 `docs/flows.md` 的分册,原在其中「充值奖金触发(promoExecutor,L3 规则引擎)」一节,2026-09-25 因文档体积守卫(`test/docsEvidenceSize.test.ts`,单文件不超过 300 KiB)拆出。以下自第一个二级标题起是那一节的原文,逐字搬出、一字未改。

## 充值奖金触发(promoExecutor,L3 规则引擎)
```
入账后 deposit.credited 事件 → promo-executor(immediate,无租户开关 —— 唯一路径)
  取本租户 ACTIVE 的 EVENT 规则 → selectPromoRules 按 priority 逐条试
    · 不可叠的(默认):发出一笔就停 —— 与 2026-09-20 之前逐字相同
    · 可叠的(`limits.stackable`,2026-09-20 起):是**附加项**,不参与互斥,继续往下试
    ⚠️ **互斥不是靠循环出口,是靠事务内那道「本单已有谁发过」的探针**
      (`bonusGrant.findFirst({ tenantId, userId, sourceRef })`)。它此前**不带 ruleId** ——
      只放开循环出口会让第二条可叠规则撞上它、被判成「本单已发过」并计进 `deduped`,
      表现是勾了可叠加却就是不发而后台一切正常。收窄到逐规则之后:
        幂等 = 本规则对本单发过没有(锚仍是 `keys.promo(ruleId, grantRef)`)
        互斥 = 我不可叠 且 本单已有别人发过 → 让位
  金额公式(DSL):percentOf(充值×% 封顶) / tiered(满X送Y) / ladder(前N笔按笔比例) / fixed
  条件:event.usdCents / event.depositIndex / **event.depositIndexToday** / event.method / event.network / event.currency
       / player.*(vipLevel/country/… + **账户当前状态四项**)
       ⚠️ `event.currency` = **玩家实际充的那种币**(USDT / CNY…),不是记账币种;
          载荷 additive optional(不 bump 版本),存量事件缺它 → 判不满足(收紧)
       ⚠️ `event.depositIndexToday`(批 1,2026-09-18)= **当天第几笔**,按租户时区分天。
          与 `depositIndex`(终身第几笔)是两件事;「每日首存加赠」= 它 = 1。
          **在入账事务里、与终身名次同一把 advisory 锁内算定**(`deposits.depositIndexInTx`),
          不是求值时现算 —— 现算会同时踩两个坑:补漏重放一笔三天前的充值算成今天的名次
          (#171 同型),以及两笔并发入账双双算出「今天第 1 笔」(加赠发两笔)。
          载荷 additive optional,存量事件缺它 → 判不满足(收紧);补漏按入账时刻重建。
  限领:limits.perUser(计数走 priorGrantCounts 单一实现,含旧路径历史)
       **按谁算**(批 1):`scope: account`(省略即此)/ `identity`。
       identity = 关联账号合起来算一个人,「同一人」**复用风控的多账户关联检测**
       (`promoIdentity` → `risk.linkedAccountIdsFor`,营销侧不判关联)。
       认哪几条边:`withdrawAddress`(默认开,几乎不误伤)/ `ipDevice`(默认关,误伤面大)。
       **不读风控「多账户告警」那个开关** —— 跟着它走的话,关掉一个告警开关会让全站
       按身份限次静默退化成按账号(fail-open 的资金闸)。
       并发:锁内复检**把关联账号的 per-user 键按排序逐个锁上**,只锁自己那把的形态是
       两个关联账号同时充值各拿各的锁、双双通过(账目全对、零报错)。
       拦下时写一条 `promo.identity.blocked`(带认了哪几条边 / 关联几个号 / 已领几笔)——
       它是**正常的业务拒绝**,所以不进 `promo.exec.anomaly` 那个告警面。
  总量闸:limits.dailyCapCents / limits.total.{users,grants}(批 3)
         **事务第一行**、自带规则级 advisory 锁、按 RewardGrant 聚合,不建预算行
  审核闸:spec.review(人工审核 / 申请制,2026-09-18)—— **只在周期结算那条路**;
         配了就不发钱,改落 PromoApplication 待审(计 heldForReview,不计 granted)
  报名闸:spec.optIn(报名制,2026-09-13)—— 与「预算未配」**同位置**滤候选,不新开判定路径
         判据 `事件时刻 >= 报名时刻`(纯层 promoOptInSpec);查不到报名记录 = 没报名 = 不发
         滤掉计 ExecSummary.optInMissing(周期执行器有一个**同名**计数,两条路径各计各的)
  幂等:组级 advisory 锁(一笔充值一份奖金)+ RewardGrant 键 promo:{ruleId}:{orderId}(不含版本)
  预算:budgetRef 声明档(rule 档 fail-closed:未配置=停发)· riskBand=high 引擎级硬闸
```

### 账户类触发:注册 / 当日首次登录 / 绑定收款地址(批 4,2026-09-19,PRD §3.3A)

**事件本来就有(登录、注册),缺的是「能不能靠它发钱」。** 升档做了三件事,顺序承重:

1. **emit 仍留在 post-commit + `.catch` 吞,一个字没改** —— 埋点绝不能挡住注册 / 登录 /
   绑定地址(那三处的注释写着同一句话)。这条不许改成「挪进业务事务」。
2. **加 anti-join 补漏**(`promoBackfill` 三个扫描器,照 `promo-emit-backfill` 既有形态):
   · `user.registered` ← `User`(逐行精确,anti-join 键 = `AnalyticsEvent.userId`;**只补 `role='PLAYER'`**);
   · `wallet.bound`    ← `WithdrawalAddress`(逐行精确,键 = `payload->>'addressId'`);
   · `user.login`      ← `LoginEvent`,**按天**而不是逐行 —— 那两张表之间没有关联键
     (实时 emit 拿不到 `LoginEvent` 那一行的 id,要绑起来就得让 emit 等 `recordLogin`,
     而那是个 best-effort 的提醒机制)。所以补的是「他这一天登录过而一条事件都没有」。
     唯一挂在这一型上的发钱语义是「当日首次登录」,按天足够。
   ⚠️ **注册基线那一行不算登录**:注册路由也写 `LoginEvent`(`baselineOnly`,为了让玩家的
   第二次登录有已知设备可比)。不排除它的话,每个新注册玩家都会被补出一条 `user.login`:
   ①「当日首次登录送」对刚注册的人也发,而实时路径不发(两条路给出不同结果);
   ② 行为分析里「注册后再登录」那一档变成 100%。为此给 `LoginEvent` 加了 `baseline` 列。
3. **补漏齐备之后**才把 `tier` 翻到 `trigger` 并去掉 `neverTrigger`。反过来的话,
   中间那段窗口就是「在可丢的地基上盖发钱逻辑」。

**发放锚**(`promoEventInput.accountAnchor`,单一构造点):

| 触发 | 锚 | 为什么 |
|---|---|---|
| 注册 | `reg:{userId}` | 一个人只注册一次;**补漏会重投同一件事**,锚不能是事件行 id |
| 绑定收款地址 | `wallet:{userId}` | 绑第二个地址不该再送;解绑再绑也不该 |
| 当日首次登录 | `login:{userId}:{租户本地日}` | **「当日首次」不是条件也不是限领次数,就是这把键**:当天第二次登录撞 `RewardGrant @@unique` 幂等短路,第二天换一个日期就能再领。给终身键的形态是**玩家第二天领不到且零报错** |

日期按**租户时区**切(`dayKeyInTz`,ADR-42,全仓同一份日界实现)。

**三条准入(zod + 积木面板两处同判据,面板直接不给放而不是填完才弹回来)**:
· 打码基数只能 `BONUS`(判据单源 `promoRules.wageringBasisMustBeBonus` —— 没有充值上下文,
  别的基数算出 0 打码 = 发了一份写着「N 倍打码」的免打码现金);
· **必须设开始时间**(深回填会把存量历史事件全判进窗口 = 给全站老玩家各补发一笔);
· 金额公式只有「固定金额」一档(账户类事件没有金额基数,别的公式的基数字段不属于这三型)。

> ⚠️ **勘误(2026-09-20)**:本处原有**第四条**「`creditCash`(免打码现金)照旧禁绑事件触发」,
> 那条已于 2026-09-19 随红线①′ 撤销(ADR-24 一并撤销,PRD `prd/2026-09-19-uncapped-cash-on-event.md`)。
> **注册 / 登录 / 绑定这三型现在也可以发免打码现金。** 上面三条一条都没变 ——
> 尤其第一条**不是**被撤销那条的替代品:它管的是「锁定奖金按什么基数算打码」,与发不发现金无关。

**归档**:这三型虽然升到了 `trigger`,仍然按行为轨迹归档(注册表上的 `archivableDespiteTier`)。
归档判据原来是「`tier === 'telemetry'`」—— 那是拿投递等级当保留策略的代理,升档那一刻它就失效:
登录事件从此不再被归档(事件表按登录量无限长,`UserDayStat.logins` 停更),两件事都零报错。

⚠️ **「绑定手机」没有一起做**:全库没有手机号字段、没有绑定动作,也就没有 emit 源。
造一个零 emit 源的触发型 = 运营配得出一条永不触发、零信号的活动。要做先做手机号与绑定流程。

### 出款条件第四档:提款前须先完成一笔充值(批 4,PRD §3.2 P0-4)

`spec.withdrawal.depositFirst`(空对象,没有参数)。**注册送体验金的主防线**(PO 2026-09-18 选 A):
按身份限次对注册类几乎无效(小号没提过款、没有提现地址,只剩 IP 那一维而它默认关着),
而「没充过值就带不走」是结构性的。

· 判定在纯层 `promoWithdrawalSpec.holdVerdict`,事实 `hasDeposited` 由服务层查好传进来;
  **`undefined`(没查)不挡人** —— 把「忘了接线」翻译成「拦住提现」比漏挡一笔更糟;
· 「他充过值没有」的口径**单源** `promoPlayerContext.hasDepositedEver`,与条件字段
  `player.depositedEver` 是同一个函数(各写一份的形态是活动页说「你已经满足」而提现还被挡着);
· **不能配在充值到账的活动上**(zod 拒):那一刻他必然刚充过值,义务建出来当场就满足;
· 清理走 `sweepHolds` 里新的那一支(游标分批,登记在 `crossTenantSweeps.ts`);
  判定按现值现算,所以任务停摆不会让谁多背一天。

### 账户当前状态四项(批 1,2026-09-18,PRD `2026-09-18-promo-p0-coverage` §3.3B)

`player.balanceCents`(当前可用现金,不含锁定奖金)· `player.hasWithdrawnInWindow`(本期提过款)·
`player.hasOpenWagering`(有进行中的打码)· `player.depositedEver`(以前充过值)。救援金的三个
前置条件与注册类活动的「没充过值」都靠它们。

四条口径:
1. **求值那一刻现算**,不是快照;取值面是 `accountState`(与 `player` 分开),
   取数在 `promoPlayerContext.accountStateFor` / `accountStatesFor`。
2. **只在真有规则用到时才查**(判据单源 `promoRules.needsAccountState`)——
   它们各自要查账户 / 提现 / 奖金 / 充值单,而投注是最热的链路。
3. **取不到值 = 判不满足**(fail-closed);口径一律复用各功能自己的读侧:
   余额走 `getUserBalance`(玩家在钱包页看到的那个数)、进行中打码 = `BonusGrant.status='ACTIVE'`
   (与「我的奖金」里的「进行中」同一笔账)、充过值 = 有一张 `DepositOrder.status='CREDITED'`。
   「本期提过款」写成**不算退回的**(`notIn: CANCELLED/FAILED`),不是正向列举 ——
   将来新增一个提现状态时默认算成「提过款」,对救援金是收紧方向。
   ⚠️ 它**不是** `FROZEN_WITHDRAWAL_STATUSES`:那一份回答「现在有多少钱冻着」(排除 COMPLETED),
   这里问「他这期间有没有把钱拿走」,已付出去的那笔正是主要的一种。
4. **四个字段与触发方式绑死**(zod 拒 + 积木面板不给放;第三、四个是 X24 加的):
   · `hasWithdrawnInWindow` 只能配在**周期结算**上 —— 窗口 = 本期,与人群窗口同一个
     (周期结算把 `batch.start/end` 传进去,**绝不按「此刻」重算**,那是 #219 的形态);
   · `depositedEver` **不能**配在充值到账上 —— 那一刻这笔已入账、它恒为真;要表达首充用
     `event.depositIndex = 1`;
   · `daysSinceLastDeposit` / `daysSinceLastLogin`(距上次充值 / 登录天数,2026-09-20 加,取不到值同样判不满足)
     按下表,**只有一张表** `promoSinceLastSpec`,保存校验与积木面板都问它(X24 · D-754):

     | 触发 | 距上次充值 | 距上次登录 | 拒绝的原因 |
     |---|---|---|---|
     | 充值到账 | 拒 | 可配 | 判定时这笔已入账,取到的就是它自己(0 天):「≥ 15 天」不发、「≤ 3 天」多发 |
     | 当日首次登录 | 可配 | 拒 | 这次登录已经记下,同上 |
     | 注册 | 拒 | 拒 | 还没有上一次,永远取不到 |
     | 周期结算(含申请制) | 拒 | 拒 | 批量取数 `accountStatesFor` 不给这两个值,谁都不发 |
     | 每注 / 每局 / 绑定地址 / 手动 | 可配 | 可配 | — |

     **取数没有修**:旧引擎整体由新引擎替换,口径在那边定(取值层排除本次,登记表 P21 / P22)。所以「很久没充、
     回来充值就送」在旧引擎里配不出来。已在库里的这种活动不会再发钱:执行器判 `spec-invalid`,计 `invalidRules`。

四个消费方各接一次(事件执行器 / 周期结算 / 手动发放 / 试算),**逐个各钉一条守卫**
(`test/promoAccountState.test.ts`)—— 漏一个的形态是「同一条条件,一条路判得出来、另一条永远判不满足」。

### 发放前人工审核 / 申请制(2026-09-18,PRD `2026-09-18-promo-p0-coverage.md` §3.3C)

**「一笔钱算出来了,但要人点过才发」。** 配置落 `spec.review`(有这个块就是要审核;
`selfApply: true` = 申请制,由玩家发起)。**默认不写这个键**,与 `optIn` 同一条口径 ——
默认开的形态是线上在跑的活动当场全部停止自动发放,钱全积到人工队列里。

**本批只覆盖周期结算类活动**(救援金 / 亏损返现),`promoRules` 的 zod 直接拒别的触发。
理由不是产品偏好:发钱那段代码目前在三个执行器里各有一份(充值路还是两份),
本批只把周期结算那一条抽成 `promoGrantCore.grantSweepAward`。给别的触发放行的形态是
**运营勾了审核、界面显示得好好的、而那条路根本不读这个键 —— 钱照发、审核形同虚设**。

两层各管各的,**玩家不进审批闸**(`ApprovalRequest.requestedBy` 是 `Operator.id`,塞不进玩家):

| 层 | 落在哪 | 谁发起 | 做什么 |
|---|---|---|---|
| ① 申请单 | `PromoApplication` | 玩家点「申请领取」/ 定时结算算出名单 | 只记录「该发多少」,**一分钱不动** |
| ② 审批闸 | `ApprovalRequest`(既有那一套) | 运营点「批准发放」 | 另一个人批准后**才真的发钱** |

```
周期结算(promo-sweep-exec,每小时)
  候选人判定(纯层 sweepCandidateVerdict:风控 → 报名 → 人群门槛 → 条件 → 金额)
  ├─ 活动没配 review → 照旧 grantSweepAward(...) 直接发
  └─ 活动配了 review → ensureApplication(origin=SYSTEM, 金额快照)
        计 SweepExecSummary.heldForReview / reviewPending,**不计 granted**(钱还没出去)

玩家申请(POST /api/promotions/apply)
  selfApplyQuote:previousPeriodTz 取**上一个已结束的周期**(与定时结算同一个 periodKey)
   → netLossByUser({userId}) → 同一个 sweepCandidateVerdict → 金额
  ensureApplication(origin=PLAYER, 同一个金额口径)

运营「批准发放」(POST /api/admin/promo-applications)
  requireApproval({ actionKey: 'promo.applicationApprove', targetId: 申请单 id,
                    targetFingerprint: 规则内容指纹, payload: { 金额快照 } })
  → 申请单转 SUBMITTED

审批闸另一个人批准(既有 /admin/approvals)
  → approvalActions 执行器 → executeApprovedApplication
     ① 比对「批的钱 = 单上的钱」(不等就停:那正是「审的是 A、发的是 B」)
     ② 复查活动仍 ACTIVE + 内容指纹未变 + 风控档不是 high
     ③ grantSweepAward(...) —— **与定时结算同一个函数、同一个幂等锚**
        锚:keys.promo(ruleId, `{periodKey}:{userId}`)。本批不新建发钱锚,
        所以同一期即使落了两张单、都被批准,也只发一笔
     ④ 失败 → 申请单转 FAILED 并写回原因(不写回的话玩家永远看到「审核中」)
```

**三条与既有机制刻意不同的地方:**

1. **不受租户审批总开关影响**(推翻 2026-08-02 的「总开关关着 ⇒ required=0 ⇒ 直接执行」)。
   `promo.applicationApprove` 在 `approvalSpec.ALWAYS_REQUIRED_ACTIONS` 里,人数下限 1、调不到 0。
   原语义下的形态是运营勾了审核而租户没开总开关 → **钱直接发出去,零报错**。
2. **关闸时它的在途请求不取消**。既有语义是关总开关把在途 PENDING 一并 `CANCELLED`,
   判据是「这类动作从要审变成了不要审」—— 而这一类永远不会变成不要审。
   撤了的形态是管理员关一次总开关,所有等着审的活动奖励一起作废。
3. **防锁死阈值是 2 不是 0**:闸①禁自批,只有 1 名审核人的租户同样批不动。
   校验在**保存 / 新建 / 启用**三处(`promoRuleAdmin.assertReviewConfigurable`),
   不是等到发放时静默跳过 —— 后者没有任何信号回到人(2026-07-25 营销预算的原教训)。

**超时:7 天惰性判定作废**(沿用审批闸那一份常量,**不加 cron**)。
作废 = 不发、**不顺延到下一期**(顺延会让「这一期的钱」出现在另一期的名单里,对账说不清)、
**不自动放行**(那等于审核形同虚设)。作废笔数在「活动审核」页与活动统计里**单独数得出来** ——
不单独数的话就是这一节自己要防的「静默挂到过期」。

玩家侧两档新状态:`applicable`(可申请)与 `reviewing`(审核中,给撤回按钮,
运营已提交审批后不给)。条款里必须出现「审核通过前不会到账」那一句。

### 活动报名制(2026-09-13,PRD `2026-09-13-promo-opt-in.md`)

一条活动可以要求**玩家自己在活动页点「参与活动」**才对他生效。配置落 `spec.optIn`
(**有这个块就是要报名**,块是空的);**默认不写这个键** —— 写了默认值会让存量活动
parse 后形状变化、内容指纹跟着漂,而默认开更糟:线上所有在跑的活动对所有人当场停发。

报名本身**不发钱、不进账本、不占预算**,只落一行 `PromoEnrollment(租户, 玩家, 规则, 报名时刻)`,
`@@unique(tenantId, ruleId, userId)` 让重复点是幂等的。也正因为它不写 `RewardGrant`,
`limits.total.users`(按 distinct userId 数)的口径不变 —— **报名不占名额**。

**报名接口的核对**(`POST /api/promotions/enroll` → `enrollSelf` → 纯层 `enrollSelfRefusal`,按顺序):
规则属于本租户 · `status === 'ACTIVE'` · 这条活动要求报名 · **报名窗口没结束**(2026-12-21 X14 补)。
「结束」= 停止报名(PO D-673 ⑤),判定**复用玩家页下线卡片的那一份** `promoRules.windowEnded`(原在 `promoPlayer.ts`,X14 原样搬出以免成环)
(`endsAt < 此刻` 才算结束,绝对时刻比较、与时区无关;截止那一毫秒仍能报,与发放侧 `endsAt < occurredAt`
才跳过同一口径)。补它的原因:没有任何进程会把过期活动自动改成 ENDED,而第二道只看状态 ——
玩家页早已下线的活动,直接打接口仍能报上名。拒绝文案「活动已结束,不能再参与」;
截止后**已报过名的人再点也拒**(不走幂等返回 200,与运营点「结束」后再点同一处理),已有报名行不动。

**四条发放路径各判一次**(判据单源纯层 `promoOptInSpec`,方向一律收紧):

| 路径 | 判据 | 为什么是这个判据 |
|---|---|---|
| 事件(充值 / 投注) | `事件时刻 >= 报名时刻` | 否则「先充值、事后报名」也能拿,这道闸就没有意义 |
| 进度(游戏挑战) | 同上,**推进进度时就判** | 进度是累计的;只在发放时判的话,报名前打的注已经被算进达标了 |
| 周期(亏损返现) | `报名时刻 <= 本期周期起点` | 期中报名本期不算、下一期才算(PO 拍板)。周期起点取 provider 给的 `batch.start`,**不重算**(#219) |
| 运营手动 | **zod 直接拒** | 玩家在活动页看不到这类活动,没有可点「参与」的地方 —— 配了就是一条永远发不出的活动 |

**补漏事件天然正确**:补漏回来的历史充值带的是**当时**的 `occurredAt`,自然早于报名时刻。

**玩家侧**多一档状态 `enrollable`(要报名、还没报),排在 `outside` / `full` **之后**判 ——
不在时段或名额已满时不该引导他去报名。这一档卡片**只给「参与活动」一颗按钮**,
不给「去充值 / 去玩游戏」:两颗一起给的话玩家会先点后者,充完却因为没报名一分拿不到。

**运营侧**:积木台底栏一个开关(手动发放触发下禁用);给一条**已经存在**的活动加报名时,
提交前的资金要点卡出红字(判据是「这条活动以前就有」而不是「此刻生效中」——
服务层不许直接改生效中的规则,勾上那一刻状态必然是草稿);活动列表健康行显示
**「N 人已报名」**,`0 人` 单独点名 —— 「没人报名」与「没人符合条件」处置动作相反。

### 返佣的活动加成(积木台批 4b;2026-09-17 随按天结算改写)

返水那一套的镜像,两处**刻意不同**:

- **加成按「推广人」取,不按级取**(PO 2026-09-12 拍板:给拿佣金的那个)——
  链上每一级是不同的人,各自可能有各自的加成。按天结算时一次批量取(`activeBoostsForUsers`),
  不一级一条查询。
- **比例只有一处算法** `referralDailySpec.boostedPerWan`(与返水、旧返佣同一个放大公式):结算排布与**玩家推广页**都走它。
  各算一遍的形态是「页面写返 $50、到账按 $62.5 记」;反过来更糟,那是直接的分佣纠纷。
- 一个推广人一天的**原价合计与加成价合计各过同一道单人封顶**,差额才是想从活动额度里多拿的;
  实扣到的额外按固定顺序分回各行(`allocateDay`,各行之和恒等于入账额)。按毛额差扣额度的形态是
  「被封顶截掉的那部分没发给推广人,却把运营的加成额度用掉了」。
- 核销与入账**同一个事务**;扣不到就按原价发(`consumeBoostInTx` 拿不到额度时返 0 且不抛)。

**运营在用户 360 抽屉看得到**这个玩家的加成(比例 / 额度 / 已用 / 剩余 / 止期),
并可**带原因撤销**(`users.manage`,进审计)。撤销**不追回已经多给出去的钱** ——
那些已经进了玩家的可领取余额。玩家在返水中心看得到「加成中,还剩 $X」。

### 投注条件的分类 / 场馆(积木台批 3)

`event.category` / `event.venue` **不在事件载荷里**,要按 `event.game` 去查目录 + 场馆行。
四条口径:

- **归属口径复用返水 / 打码那一份**(`venues.gameScopeOf` → `venueSpec.venueOf`),
  营销这边一个字都不判 —— 各写一份的形态是「返水按 A 厅算、活动按 B 厅算」,
  而运营在两个页面上看到的是同一个厅名。
- **只在真有规则用到时才解析**(`promoRules.needsGameScope`)。投注是本项目最热的链路,
  无条件解析 = 全站没有一条规则用到分类,而每一注都多付几次查询。
- **三条求值入口都要喂**(普通发放 / 六合彩按期 / 逐注进度)。漏一处的形态是
  「同一条分类条件,逐注活动判得出来、按期活动永远判不满足」,而两边代码单看都对。
- **归不上 = 判不满足**(fail-closed)。租户私有的一级分类没有稳定 key、没有场馆行收的
  游戏,配了这两个条件的活动对它不发,方向是收紧。

试算走同一条解析(按游戏码缓存),**并且同批补上了「发放时段 / 星期」的判定** ——
不判的话,一条「只在周末夜里发」的活动会预演出十几倍的命中数,而运营正是照着这个数定预算的。

### 总量闸(每日发放上限 / 总人数 / 总笔数,积木台批 3)

四条发放路径(事件 · 进度 · 周期结算 · 运营手动)**共用同一道闸**
`promoCaps.assertCapsInTx`,判定口径在纯层 `promoCapSpec.capBlock`。四条口径:

- **锁序**:它自带一把规则级 advisory 锁,且**必须是事务体的第一行** ——
  四条路径各有别的锁(per-user / per-order / 进度行),顺序不一致就是 ABBA 死锁的构成条件。
- **只在声明了闸时才加锁、才查库**:没配的规则零开销(充值与投注是最高频的两条链路)。
- **计数只认 `RewardGrant`**:`BonusGrant` 只有锁定奖金档是真的(现金档在周期结算里写的
  是假行、事件路径压根不写),拿它数会让**纯现金活动的上限永远撞不到**。
  已知代价:迁移产物(有 `sourceCampaignId`)的旧路径历史发放不计入,语义是「从现在起最多 N」。
- **总人数只挡新人**:已参与过的玩家不受它约束(否则「限 100 人、每人 3 次」的活动
  在第 100 个人领完第一次之后对所有人停发,而三个数看起来都没满)。

撞闸抛 `PromoCapError`(**继承 `RewardBudgetError`**),四条路径既有的「只有预算拒绝才
fall-through / 才计 rejected」那段 catch 一个字都不用改。后台列表显示「已满 · 停发中」,
玩家活动页显示 `full` 态并说明原因(不给「去充值」按钮)。

