/**
 * **跨租户全局任务登记表**(2026-09-01 盘点 #5)。
 *
 * ── 它解决什么 ────────────────────────────────────────────────────────────
 * 多租户隔离是本平台的铁律,而它此前**没有任何常驻守卫** —— 全仓几百处查询靠纪律维持。
 * 盘点当天逐条查过,一处串租户都没有;问题在于**第 N+1 处写漏时没有任何东西会响**,
 * 而它的表现是运营某天在自己后台看到别家租户的玩家和钱。
 *
 * 守卫(`test/tenantScopeGuard.test.ts`)要求:带 `tenantId` 的模型上的**集合型查询**
 * 必须带租户条件。但定时任务本来就该扫全平台 —— 它们需要一个出口,而出口有两种做法:
 *
 *   · 注释豁免(`// cross-tenant: ok`)—— 加一行注释就能过。**随手可加的白名单等于没有守卫**,
 *     它会慢慢长大到没人看;
 *   · **登记表**(本文件)—— 加一条跨租户查询必须主动登记 + 写清为什么。
 *
 * 2026-09-01 用户拍板用后者。照 `cronDegraded.ts` 的 `DEGRADED_OF` 同一模式:
 * 按 key 查表,守卫同时断言**表里每个条目指向的文件与符号真实存在** ——
 * 否则函数改名之后,这条豁免会静默地扩大成"整个文件随便查"。
 *
 * ── 一句一条(2026-09-18,PRD `2026-09-18-tenant-guard-id-in`,PO 选 A)──────────────
 * 原来按「文件 + 函数 + 模型」匹配,而守卫算出来的「函数」常常是上一行的**局部变量名**
 * (`retryIds` / `tzBy` / `pruned` …,当时 63 条里 10 条),一条登记于是静默盖住同段、同表的
 * 另外几句 —— 当时 12 条登记一共多盖了 18 句,其中孤儿扫描的重试查询(`cryptogameRecon.ts`)
 * 被一条写给另一句的登记盖着,理由根本不是在说它。
 * 现在每条登记用 **`anchor`(这句查询原文里的一段)** 钉到具体那一句:匹配 = 文件 + 模型 +
 * 所在函数 + 查询原文(剥注释、压空白)里含 anchor。守卫要求双向一一对应:每句跨租户查询恰好命中
 * 一条登记,每条登记恰好命中一句。`symbol` 现在由守卫按语法树算「包住这句的函数」,是准的;
 * 它参与匹配只为分开**原文逐字相同**的两句(`platformReports.ts` 两个函数里各有一句
 * 一模一样的 `groupBy`),单靠它仍钉不住同一函数里的兄弟查询,那一半靠 anchor。
 * 同一函数里几句兄弟查询理由相同,就共用一个理由常量(见 `ONE_TIME_OPS_REASON`),别逐条抄。
 *
 * ── 登记的判据(加条目前先自问)──────────────────────────────────────────
 * ① 它是不是**定时任务 / 维护清扫**?(按业务请求跑的一律不该在这儿)
 * ② 它的结果**会不会只给某一个租户看**?会的话不是全局任务,是隔离缺陷 ——
 *    「跨租户跑、单租户可见」是本项目已知的一类问题,别用登记表把它盖过去。
 * ③ 换个说法:**这一行读出来的东西,有没有可能出现在某个租户的页面上?**
 *
 * ── 裸 SQL 不在本表里,它有自己的一张(2026-09-09,战役 T05 · 裁决 D-66)──────
 * 本表 + `test/tenantScopeGuard.test.ts` 只管 **Prisma 的集合型查询**;
 * `$queryRaw` / `$executeRaw` 完全不在那道守卫的视野里,而两条路能读的数据一模一样。
 * 裸 SQL 那一半登记在 **`scripts/rawSqlTenantScopes.mjs`**,守卫是
 * `test/rawSqlTenantGuard.test.ts`。
 * 为什么不并成一张:本表按 (文件, 函数, Prisma 模型) 定位,而裸 SQL 没有「模型」这个东西,
 * 只能按语句正文定位;判据也不同(本表头一条自问是「是不是定时任务」,
 * 而那边最典型的两类 —— 机器上报、平台级表 —— 都不是)。
 * **没变的是判据 ②**:那边同样不许用登记表把「跨租户跑、单租户可见」盖过去。
 */

export interface CrossTenantSweep {
  /** 文件路径(仓库相对)。 */
  file: string;
  /** 这句查询所在的函数(守卫按语法树算「包住它的最内层有名字的函数」,登记必须与它一致)。 */
  symbol: string;
  /** 被查的 Prisma 模型(驼峰,与 `prisma.<model>` 一致)。 */
  model: string;
  /**
   * 这句查询原文里的一段(剥注释、压空白之后),用来钉住**具体那一句**。
   * 写得太短会同时命中好几句,守卫会红;那句查询的字改了,守卫也会红 —— 那正是要有人回来看的时候。
   */
  anchor: string;
  /** 为什么它可以跨租户。写不出来就不该登记。 */
  reason: string;
}

const ONE_TIME_OPS_REASON = '一次性运维动作探针(2026-09-14,PRD 2026-09-13-one-time-ops-watch):只数「还剩多少行没处理」,'
  + '回答「这个库还欠哪些回填 / 迁移」。结果只进服务状况页的运行期提醒(平台视图 + 自托管实例视图;'
  + '中心托管下租户后台看不到,闸在 serviceHealth.tenantServiceHealth 的 SELF_HOSTED)与平台告警通道,'
  + '提醒里至多列出涉及的租户 slug,不落到任何租户页面';

const RECON_ESCALATE_REASON = '对账差错台升级与告警(T3,战役「对账优化」,每 10 分钟一轮;T30 补第 6 句):6 句查询都是同一个判据 —— '
  + '升级/告警是"到点该不该催"的全局时间判定(挂账满 90 天 / 新严重单 / 每日汇总 / 超时升级 1 / 超时升级 2 / 待复核单的审批结局同步),'
  + '天生要一次扫全平台再按 (租户, 维度) 或按租户分组,逐租户跑 N 次反而是 N 倍查询。'
  + '结果不跨租户展示:每一句查出来的行都带着自己的 tenantId,后续发通知一律用该行自己的 tenantId 去查'
  + '(listPermissionHolders(tenantId, …) / listTenantSupers(tenantId)),不会把 A 租户的差错单发给 B 租户的运营;'
  + '写回也只改该行自己(status / severity / escalationLevel / notifiedAt),不跨行改别的租户';

export const CROSS_TENANT_SWEEPS: CrossTenantSweep[] = [
  { file: 'src/lib/oneTimeOps.ts', symbol: 'probeEventCreditCashRules', model: 'promoRule', anchor: "where: { status: { in: ['ACTIVE', 'PAUSED'] } }", reason: ONE_TIME_OPS_REASON },
  { file: 'src/lib/oneTimeOps.ts', symbol: 'probeMultiActionRules', model: 'promoRule', anchor: "where: { status: { in: ['ACTIVE', 'PAUSED'] } }", reason: ONE_TIME_OPS_REASON },
  { file: 'src/lib/oneTimeOps.ts', symbol: 'probeLotteryDrawDate', model: 'lotteryDraw', anchor: 'where: { drawDate: null }', reason: ONE_TIME_OPS_REASON },
  { file: 'src/lib/oneTimeOps.ts', symbol: 'probeLotteryYearBoundary', model: 'lotteryConfig', anchor: 'findMany({ select: { tenantId:', reason: ONE_TIME_OPS_REASON },
  { file: 'src/lib/oneTimeOps.ts', symbol: 'probePlayerNo', model: 'user', anchor: 'where: { playerNo: null }', reason: ONE_TIME_OPS_REASON },
  { file: 'src/lib/oneTimeOps.ts', symbol: 'probeReferralCode', model: 'user', anchor: 'findMany({ select: { id: true,', reason: ONE_TIME_OPS_REASON },
  { file: 'src/lib/oneTimeOps.ts', symbol: 'probeRetiredReferralDispatch', model: 'eventDispatch', anchor: 'where: { subscriber: RETIRED_REFERRAL_SUBSCRIBER, status: { in: [...RETIRED_REFERRAL_DISPATCH_STATUSES] } }', reason: ONE_TIME_OPS_REASON },
  { file: 'src/lib/oneTimeOps.ts', symbol: 'probePayoutToken', model: 'transaction', anchor: "where: { type: 'WITHDRAWAL', network: { not: null }, payoutTokenContract: null, payoutStatus: { in: ['QUEUED', 'SENT'] } }", reason: ONE_TIME_OPS_REASON },
  { file: 'src/lib/oneTimeOps.ts', symbol: 'probeSweepToken', model: 'sweepRecord', anchor: 'where: { network: { in: tronNetworks() } }', reason: ONE_TIME_OPS_REASON },
  { file: 'src/lib/oneTimeOps.ts', symbol: 'ppShelvedRows', model: 'tenantGame', anchor: 'where: { gameCode: { in: await ppRetiredCodes() } }', reason: ONE_TIME_OPS_REASON },
  { file: 'src/lib/oneTimeOps.ts', symbol: 'ppTokenCount', model: 'providerGameToken', anchor: 'where: { provider: RETIRED_PROVIDER_KEY }', reason: ONE_TIME_OPS_REASON },
  { file: 'src/lib/oneTimeOps.ts', symbol: 'probeMergeLegacy', model: 'rebateVenue', anchor: 'where: { categoryKey: { in: [...LEGACY_CATEGORY_KEYS] } }', reason: ONE_TIME_OPS_REASON },
  {
    file: 'src/lib/promoWithdrawalHolds.ts', symbol: 'sweepHolds', model: 'promoWithdrawalHold', anchor: "where: { status: 'OPEN', kind: 'timeLock', opensAt: { lte: now } }",
    reason: '出款条件义务的清理任务(2026-09-11,积木台批 2):时间锁到点、稽核义务到期、打码已打够,批量落成终态。定时任务本来就该扫全平台。结果不进任何界面 —— 它只把已经满足的义务标成终态;放不放行由提现路径按现值现算(evaluateHolds),所以这个任务停摆也不会让任何玩家多背一天义务,更不会让谁被错误放行。逐条更新时带回 id + status=OPEN 做抢占,并发不会重复清',
  },
  {
    file: 'src/lib/promoWithdrawalHolds.ts', symbol: 'sweepHolds', model: 'promoWithdrawalHold', anchor: "where: { status: 'OPEN', kind: 'review', expiresAt: { lte: now } }",
    reason: '出款条件义务清理任务(sweepHolds)的「稽核义务到期」那一档:全平台批量把已过期的稽核义务落成终态。与时间锁那一档同一个任务、同一条判据:结果不进任何界面,放不放行由提现路径按现值现算',
  },
  {
    file: 'src/lib/promoWithdrawalHolds.ts', symbol: 'sweepHolds', model: 'promoWithdrawalHold', anchor: "where: { status: 'OPEN', kind: 'wagering' }",
    reason: '出款条件义务清理任务(sweepHolds)的「打码义务」那一档:全平台取未结的打码义务,逐条核是否已打够再落终态。结果不进任何界面,放不放行由提现路径按现值现算(evaluateHolds)',
  },
  {
    file: 'src/lib/promoWithdrawalHolds.ts', symbol: 'sweepDepositFirst', model: 'promoWithdrawalHold', anchor: "where: { status: 'OPEN', kind: 'depositFirst' }",
    reason: '出款条件义务清理任务的「先充一笔」那一档(2026-09-19,积木台批 4):全平台取未结的这类义务,按 (租户, 玩家) 去重后一次查回谁已经充过值,再逐条落终态。与另外三档同一个任务(sweepHolds 调它)、同一条判据:结果不进任何界面,放不放行由提现路径按现值现算(evaluateHolds 每次重新查「他充过没有」),所以任务停摆不会让任何玩家多背一天义务。抽成具名函数是因为隔离守卫按「最近的声明」归属查询 —— 写在 sweepHolds 里会被归到一个局部 const 上,登记表就对不上了',
  },
  {
    file: 'src/lib/promoBoost.ts', symbol: 'sweepBoosts', model: 'promoRateBoost', anchor: "where: { status: 'OPEN', expiresAt: { lte: now } }",
    reason: '返水/返佣加成额度的清理任务(2026-09-12,积木台批 4b):兜底止期到了、额度还没用完的行批量落成 EXPIRED。定时任务本来就该扫全平台。结果不进任何判定 —— 谁此刻有加成由 activeBoostOf 按现值现算(状态、止期、剩余额度三样都在纯层判),所以这个任务停一天不会让任何玩家多拿一天加成;它管的只是界面与对账看到的状态干不干净,与出款条件那条清理任务同一条家法。只按 status=OPEN AND expiresAt<=now 批量改状态,不读也不写任何租户可见的金额',
  },
  {
    file: 'src/lib/sgpayPoll.ts', symbol: 'pollSgpayOrders', model: 'depositOrder', anchor: 'count({ where })',
    reason: 'SGPay 兜底轮询是全平台定时任务:按 channel+status 扫所有租户的在途法币单,逐单用该单所属租户自己的凭据反查。结果只写回订单行本身与该租户的告警,不会把 A 租户的单展示给 B 租户 —— 每单的 tenantId 来自订单行,入账走 creditFiatDeposit(其内已双重作用域)。',
  },
  {
    file: 'src/lib/sgpayPoll.ts', symbol: 'pollSgpayOrders', model: 'depositOrder', anchor: 'findMany({ where, orderBy: { c',
    reason: 'SGPay 兜底轮询取在途法币单本体(上一句只数总数):全平台定时任务,逐单用该单所属租户自己的凭据反查,每单的 tenantId 来自订单行,入账走 creditFiatDeposit(双重作用域)',
  },
  {
    file: 'src/lib/serviceHealth.ts', symbol: 'ehChannelService', model: 'providerGameToken', anchor: 'where: { provider: ELITEHUBZ_PROVIDER, createdAt: { gte: since } }',
    reason: '平台后台服务状况页「EliteHubz 游戏启动通道」那一行的全平台读数(近 24h 铸出的启动令牌数)。接口层只在 isPlatform 时返回平台视图;租户视图经 tenantServiceHealth 过滤掉 scope=platform 的行 —— 这个数不会出现在任何租户页面上(2026-09-04 task-07)',
  },
  {
    file: 'src/lib/serviceHealth.ts', symbol: 'ehChannelService', model: 'providerTransaction', anchor: 'where: { provider: ELITEHUBZ_PROVIDER, createdAt: { gte: since } }',
    reason: '同一行的第二个读数(近 24h EliteHubz 无缝钱包落库的交易笔数),与上一条同一张平台级卡片、同一条可见面:只有 isPlatform 的服务状况页会拿到它,租户视图不含 scope=platform 的行(2026-09-04 task-07)',
  },
  {
    file: 'src/integrations/chainWatcher.ts', symbol: 'watcherHealth', model: 'depositAddress', anchor: "where: { family: 'EVM', watchUntil: { gt: now } }",
    reason: '扫链进程的健康计数(还在监听的地址有多少)。是进程自身的运行指标,不落到任何租户页面上',
  },
  {
    file: 'src/integrations/chainWatcher.ts', symbol: 'watcherHealth', model: 'depositAddress', anchor: "where: { family: 'TRON', watchUntil: { gt: now } }",
    reason: '扫链进程健康计数:TRON 还在监听的地址数。进程自身的运行指标,不落到任何租户页面上',
  },
  {
    file: 'src/integrations/chainWatcher.ts', symbol: 'watcherHealth', model: 'depositAddress', anchor: "where: { family: 'EVM' }",
    reason: '扫链进程健康计数:EVM 地址总数。进程自身的运行指标,不落到任何租户页面上',
  },
  {
    file: 'src/integrations/chainWatcher.ts', symbol: 'watcherHealth', model: 'depositAddress', anchor: "where: { family: 'TRON' }",
    reason: '扫链进程健康计数:TRON 地址总数。进程自身的运行指标,不落到任何租户页面上',
  },
  {
    file: 'src/lib/analyticsArchive.ts', symbol: 'archiveAnalytics', model: 'analyticsEvent', anchor: 'findFirst({ where: { type: { i',
    reason: '事件表归档:找全平台最老的一条来判断该不该归档。定时任务,结果只进任务摘要',
  },
  {
    file: 'src/lib/analyticsArchive.ts', symbol: 'archiveAnalytics', model: 'analyticsEvent', anchor: 'where: { type: { in: types }, occurredAt: { gte: from, lt: to } }',
    reason: '事件表归档:按上一句定出的窗口取本批待归档行(全平台)。聚合按每行自己的 tenantId 落到 (租户, 用户, 日) 那一行,结果只进任务摘要',
  },
  {
    file: 'src/lib/analyticsArchive.ts', symbol: 'countArchiveBacklog', model: 'analyticsEvent', anchor: 'count({ where: { type: { in: t',
    reason: '归档跑完后数全平台还剩多少行超期未归档。这个数只喂降级判据(有积压且这一轮一行没删 = 归档停了),不落到任何租户页面上',
  },
  {
    file: 'src/lib/cryptogameOrders.ts', symbol: 'pruneOrders', model: 'providerBetOrder', anchor: 'where: { provider: CRYPTOGAME_PROVIDER, settleDate: { lt: cutoff } }',
    reason: '按保留期清理三方注单。清理是全平台一起做的,按租户逐个清没有意义',
  },
  {
    file: 'src/lib/elitehubzOrders.ts', symbol: 'existingEhOrders', model: 'providerBetOrder', anchor: 'where: { provider: ELITEHUBZ_PROVIDER, orderId: { in: orderIds } }',
    reason: '拉对方 Bet Data 落第二份账时,先按对方注单号(GameRoundId)整批查「这些局我方已经落过没有」——冻结判定需要知道库里那行是什么。注单号是供应商侧的全局键,对方一次返回的一天里混着全部租户的局,按租户切就查不到该查的行;租户由每一局的 PlayerCode 反查我方 user 行得出(不信对方传来的任何租户标识),落库时写的是那个租户。这一步的结果只进任务摘要与库里的行,不进任何租户页面',
  },
  {
    file: 'src/lib/elitehubzOrders.ts', symbol: 'pruneEhOrders', model: 'providerBetOrder', anchor: 'where: { provider: ELITEHUBZ_PROVIDER, settleDate: { lt: cutoff } }',
    reason: '按保留期清理 EliteHubz 注单。清理是全平台一起做的,按租户逐个清没有意义(与 cryptogameOrders.pruneOrders 同一条判据、同一个保留天数配置)',
  },
  {
    file: 'src/lib/elitehubzReconcile.ts', symbol: 'ourRoundsInWindow', model: 'providerTransaction', anchor: 'where: { provider: ELITEHUBZ_PROVIDER, createdAt: { gte: dayStart(fromDay), lt: dayStart(toDayExclusive) }, }',
    reason: '逐笔勾对(T13)取我方那几天的 EliteHubz 三方流水按局聚合。对账的对象是「这一家供应商这一天的整本账」—— 对方一天的注单里混着全部租户的局,先按租户切就永远对不上(对方那边根本没有租户这个维度)。每一行的 tenantId/userId 从我方自己的行上带出来,不信对方传来的任何标识;结果只写进当日 ProviderDailyStatement(平台级、无租户维度)与任务摘要,不进任何租户页面',
  },
  {
    file: 'src/lib/elitehubzReconcile.ts', symbol: 'theirRoundsInWindow', model: 'providerBetOrder', anchor: 'where: { provider: ELITEHUBZ_PROVIDER, settleDate: { gte: dayStart(fromDay), lte: dayStart(toDayInclusive) }, }',
    reason: '同一次勾对的另一半:按对方注单号(供应商侧全局键)取第二份账。与上一条同一条判据、同一个可见面 —— 两边都按租户切的话,「对方有我方没有」这一类根本算不出来(它的定义就是我方那边没有对应的租户行)',
  },
  {
    file: 'src/lib/cryptogameRecon.ts', symbol: 'reconcileTransactions', model: 'providerTransaction', anchor: 'where: { provider: CRYPTOGAME_PROVIDER, txRef: { in: refs.slice(i, i + 500) } }',
    reason: '与游戏方对账:交易号是供应商侧的全局键,对账必须按它取,不能先按租户切',
  },
  {
    file: 'src/lib/cryptogameRecon.ts', symbol: 'reconcileTransactions', model: 'providerTransaction', anchor: 'where: { provider: CRYPTOGAME_PROVIDER, createdAt: { gte: new Date(fromMs - 1_800_000), lt: new Date(toMs + 1_800_000) }, }',
    reason: '与游戏方对账的反向枚举:取对账窗口内我方全部 cryptogame 流水作候选(平台与游戏方之间的账,不能先按租户切),逐笔核实后只进对账报告',
  },
  {
    file: 'src/lib/cryptogameRecon.ts', symbol: 'sweepOrphanBets', model: 'providerTransaction', anchor: "findMany({ where: { provider: CRYPTOGAME_PROVIDER, type: 'BET', create",
    reason: '孤儿注扫描(sweepOrphanBets)的 freshBets 查询:按处理水位/时间窗从全平台取待判定的 cryptogame 注,'
      + '天生要看全部租户,逐租户跑一遍反而是 N 倍查询;逐笔归属由该笔 providerTransaction 自己的 tenantId/userId 带出,'
      + '结果只写回这笔行自己与任务摘要,不进任何租户页面(2026-09-15,战役「三方游戏修复」D-263 收紧判据时数出来的'
      + '"孤儿扫描"跨租户查询 —— 收紧前它被旧的 ROW_SCOPED 正则误判为按行收敛而放行)',
  },
  {
    file: 'src/lib/cryptogameRecon.ts', symbol: 'sweepOrphanBets', model: 'providerTransaction', anchor: "where: { provider: CRYPTOGAME_PROVIDER, type: 'BET', id: { in: [...retryIds] } }",
    reason: '孤儿注扫描(sweepOrphanBets)的重试名单查询:名单只由本任务自己写(writeOrphanProgress),按 id 取回上一轮待重查的 cryptogame 注;后续退款全部用该行自己的 tenantId / userId,结果不进任何租户页面(2026-09-18 拆出:此前被写给 freshBets 那句的登记顺带盖住)',
  },
  {
    file: 'src/lib/lottery.ts', symbol: 'runLotteryTick', model: 'lotteryDraw', anchor: "where: { status: 'OPEN', closeAt: { lte: now } }",
    reason: '到点封盘:开奖时间是全平台统一的,一次把所有到点的期封掉;同一个函数里还有两件同性质的全平台动作 —— '
      + '捡全部「结算中」期次按批轮询续跑结算(结算的唯一入口,每期由它自己的 tenantId 喂进 settleDraw;'
      + '按期聚合注单那句查询带逐期的 (tenantId, drawId) 条件,不在本登记里),以及数「封盘 / 待审核」超期期数'
      + '(只进任务摘要与平台服务状况页,不落到任何租户页面)',
  },
  {
    file: 'src/lib/profileRefresh.ts', symbol: 'refreshProfilesAll', model: 'user', anchor: 'where: { valueBandAt: { not: null } }',
    reason: '画像刷新任务的摘要指标(最老的一次档位变更有多久)。只进任务返回值,不进任何租户页面',
  },
  {
    file: 'src/lib/promoDispatch.ts', symbol: 'dispatchPendingBatch', model: 'eventDispatch', anchor: "where: { status: 'pending' }",
    reason: '事件投递队列:队列是全平台一条,投递器逐条取出后按事件自身的 tenantId 派发',
  },
  {
    file: 'src/lib/promoDispatch.ts', symbol: 'dispatchPendingBatch', model: 'eventDispatch', anchor: "where: { status: 'failed' }",
    reason: '事件投递队列的失败存量计数(全平台一条队列):只进任务摘要与服务状况页',
  },
  {
    file: 'src/lib/promoDispatch.ts', symbol: 'dispatchImmediate', model: 'eventDispatch', anchor: "where: { eventId, status: 'pending' }",
    reason: '同上,即时投递路径:队列全平台一条,取出后按事件自身的 tenantId 派发',
  },
  {
    file: 'src/lib/promoDispatch.ts', symbol: 'cleanupDispatchRows', model: 'eventDispatch', anchor: "where: { status: 'done', createdAt: { lt: doneCut } }",
    reason: '按保留期清理投递记录,全平台一起做',
  },
  {
    file: 'src/lib/promoDispatch.ts', symbol: 'cleanupDispatchRows', model: 'eventDispatch', anchor: "where: { status: 'failed', createdAt: { lt: failedCut } }",
    reason: '按保留期清理投递记录(失败行那一档),全平台一起做',
  },
  {
    file: 'src/lib/promoDispatch.ts', symbol: 'cleanupDispatchRows', model: 'eventDispatch', anchor: "where: { OR: [ { status: 'done', createdAt: { lt: doneCut } }, { status: 'failed', createdAt: { lt: failedCut } }, ] }",
    reason: '按保留期清理投递记录后数剩余可清的行数,全平台一起做,只进任务摘要',
  },
  {
    file: 'src/lib/scheduler.ts', symbol: 'run', model: 'depositOrder', anchor: "where: { method: 'FIAT', status: 'CREATED', expiresAt: { lt: now } }",
    reason: '法币充值单到期作废:到期时间是订单自己的属性,与租户无关',
  },
  {
    file: 'src/lib/scheduler.ts', symbol: 'run', model: 'lotteryBet', anchor: "where: { createdAt: { lt: cutoff }, status: 'PENDING' }",
    reason: '积压注单的健康计数,进服务状况页的平台侧视图',
  },
  {
    file: 'src/lib/categoryKeys.ts', symbol: 'backfillCategoryKeys', model: 'gameCategory', anchor: 'findMany({ where: { key: null',
    reason: '给自建一级分类补稳定标识(战役 T02 根因修 · 裁决 D-21):按 key IS NULL 取行,平台自建的分类 tenantId 也是 null,按租户切就永远漏掉它们。只写这些行自己的 key 列(值由该行的 id 算出),不读任何租户的业务数据,结果只进任务摘要 —— 不存在跨租户可见面',
  },
  {
    file: 'src/lib/categoryKeys.ts', symbol: 'backfillCategoryKeys', model: 'gameCategory', anchor: 'count({ where: { key: null } }',
    reason: '给自建一级分类补稳定标识后数还剩几行没补(key IS NULL,含平台自建的 tenantId=null 行),只进任务摘要',
  },
  {
    file: 'src/lib/sessionCleanup.ts', symbol: 'cleanupSessions', model: 'emailVerifyToken', anchor: 'where: { expiresAt: { lt: tokenCutoff } }',
    reason: '过期令牌清理,全平台一起做',
  },
  {
    file: 'src/lib/sessionCleanup.ts', symbol: 'cleanupSessions', model: 'passwordResetToken', anchor: 'where: { expiresAt: { lt: tokenCutoff } }',
    reason: '过期的密码重置令牌清理,与邮箱验证令牌同一轮任务,全平台一起做',
  },
  {
    file: 'src/lib/reconExceptionEscalate.ts', symbol: 'promoteStaleParkedExceptions', model: 'reconException',
    anchor: "where: { parkedSince: { lte: parkedCutoff }, severity: 'NORMAL', status: { in: ['OPEN', 'CLAIMED'] } }",
    reason: RECON_ESCALATE_REASON,
  },
  {
    file: 'src/lib/reconExceptionEscalate.ts', symbol: 'runReconExceptionEscalationSweep', model: 'reconException',
    anchor: "where: { severity: 'CRITICAL', status: { in: ['OPEN', 'CLAIMED'] }, notifiedAt: null }",
    reason: RECON_ESCALATE_REASON,
  },
  {
    file: 'src/lib/reconExceptionEscalate.ts', symbol: 'runReconExceptionEscalationSweep', model: 'reconException',
    anchor: "OR: [{ notifiedAt: null }, { notifiedAt: { lt: dailyCutoff } }]",
    reason: RECON_ESCALATE_REASON,
  },
  {
    file: 'src/lib/reconExceptionEscalate.ts', symbol: 'runReconExceptionEscalationSweep', model: 'reconException',
    anchor: "where: { status: { in: ['OPEN', 'CLAIMED'] }, dueAt: { lte: now }, escalationLevel: 0 }",
    reason: RECON_ESCALATE_REASON,
  },
  {
    file: 'src/lib/reconExceptionEscalate.ts', symbol: 'runReconExceptionEscalationSweep', model: 'reconException',
    anchor: "where: { status: { in: ['OPEN', 'CLAIMED'] }, escalationLevel: 1 }",
    reason: RECON_ESCALATE_REASON,
  },
  {
    file: 'src/lib/reconExceptionEscalate.ts', symbol: 'runReconExceptionEscalationSweep', model: 'reconException',
    anchor: "where: { status: 'PENDING_REVIEW', reviewApprovalId: { not: null } }",
    reason: RECON_ESCALATE_REASON,
  },

// ── 已读过代码、能写出理由的(平台级视图 / 归档清扫)────────────────────────
  {
    file: 'src/lib/platformReports.ts', symbol: 'tenantHealth', model: 'user', anchor: "groupBy({ by: ['tenantId'], _count: { _all: true } })",
    reason: '平台经营大盘:groupBy({ by: ["tenantId"] }) —— 它的输出就是按租户分行的对比表,不带租户条件正是它的语义',
  },
  {
    file: 'src/lib/platformReports.ts', symbol: 'tenantHealth', model: 'chainCursor', anchor: 'findMany({ select: { tenantId:',
    reason: '扫链游标全量(行数 = 租户×链,很小),用来判断哪个租户的链停扫了。只出现在平台侧健康视图',
  },
  {
    file: 'src/lib/platformReports.ts', symbol: 'tenantHealth', model: 'riskFlag', anchor: "where: { status: 'OPEN' }",
    reason: '同上,按 tenantId 分组统计各租户未处理告警数,是平台监管视图',
  },
  {
    file: 'src/lib/riskHealth.ts', symbol: 'riskHealthOverview', model: 'riskFlag', anchor: "by: ['tenantId', 'severity', 'status']",
    reason: '平台「服务状况」页的「风控健康度」块(T43,决定 8:平台看不看租户风控 → 只看健康度):按租户 × 严重度数未结案件,'
      + '输出就是按租户分行的计数表,不带租户条件正是它的语义。只读计数、不读案件内容(不出玩家 / 类型 / 详情),'
      + '只有 isPlatform 的服务状况接口才调,租户视图不含这一块、租户页面读不到它',
  },
  {
    file: 'src/lib/riskHealth.ts', symbol: 'riskHealthOverview', model: 'riskFlag', anchor: 'createdAt: { lt: cutoff }',
    reason: '同一块的第二个读数:按租户数「等待超过阈值的未结案件」(超时数)。与上一条同一张平台级计数表、同一条可见面,'
      + '只进平台健康度,不催办、不通知、不落到任何租户页面',
  },
  {
    file: 'src/lib/platformReports.ts', symbol: 'qualityCompare', model: 'user', anchor: "groupBy({ by: ['tenantId'], _count: { _all: true } })",
    reason: '租户质量对比:按 tenantId 分组,平台侧专用',
  },
  {
    file: 'src/lib/platformReports.ts', symbol: 'marketDistribution', model: 'user', anchor: "groupBy({ by: ['tenantId', 'la",
    reason: '同上,按 tenantId 分组取名称/计数,平台侧专用',
  },
  {
    file: 'src/lib/platformReports.ts', symbol: 'marketDistribution', model: 'user', anchor: "groupBy({ by: ['tenantId', 'co",
    reason: '平台市场分布:按 tenantId 分组的第二个维度,平台侧专用视图',
  },
  {
    file: 'src/lib/deposits.ts', symbol: 'creditCryptoTransfer', model: 'depositOrder', anchor: "where: { channel, txHash: args.txHash, address: args.toAddress, receivedBaseUnits: args.baseUnits, status: 'CREDITED' }",
    reason: '同一笔链上资金的重复入账检查(txHash + 地址 + 金额)。刻意跨租户 —— '
      + '同一笔钱不该因为换个租户就能再入一次;跨租户是 fail-closed 的那个方向。'
      + '地址本身有全局 (family, address) 唯一约束,正常情况下不会撞到别的租户。'
      + 'T8i(2026-09-29)起只有不带回执的入账(EVM 扫链 / 重扫、人工补记)走这道闸;TRON 按回执入账改由下一条的按件数抵扣接管',
  },
  {
    // T8i(战役「对账优化」,2026-09-29):TRON 按回执逐笔入账的判定输入。判据 ② 逐条过:结果只喂给纯判定
    // `tronDepositSpec.allocateTronTx`(入账 / 按件数抵掉 / 整笔拦下),不出现在任何租户的页面上;拦下时的运维告警发给平台运维,
    // 只带交易号与订单号。
    file: 'src/lib/deposits.ts', symbol: 'tronTxOrderFacts', model: 'depositOrder',
    anchor: 'where: { channel, txHash: { in: txHashVariants(txHash) } }',
    reason: '同一笔 TRON 交易下全平台的充值单(含别的租户的):按件数抵扣旧键下已入过账的同形转账、识别被串过的旧单'
      + '(订单挂 A 租户、分录记 B 租户正是旧键时代的串单形态,只看本租户就看不见要拦的那张)。'
      + '刻意跨租户 —— 同一笔钱不该因为换个租户就能再入一次;结果只用于入账判定,不给任何租户展示',
  },
  {
    // 人工入账的链上哈希判重(T11,PRD `2026-09-18-funds-entry-and-internal-control` §3.1)。判据 ② 逐条过:
    // 这句查询**只返回「用过 / 没用过」**给入账入口做拒绝判定,读出来的东西不会出现在任何租户的页面上 ——
    // 拒绝文案对别家租户的命中一个字不透(不说是谁、哪笔单),只有本租户内命中才说是哪一笔(`txHashUsedMessage`)。
    file: 'src/lib/manualDepositRun.ts', symbol: 'findTxHashUse', model: 'depositOrder',
    anchor: "where: { txHash: { in: txHashVariants(hash) }, status: { in: ['CREDITED', 'REVERSED'] } }",
    reason: '同一笔链上资金不许在两个租户各入一次:按单个哈希查全平台是否已入过账(含已冲正)。'
      + '刻意跨租户 —— 换个租户不该让同一个哈希再入一次;结果只用于拒绝判定,不给任何租户展示别家的订单或租户信息。'
      + '提交时查一次,批准后执行时在入账事务的哈希 advisory 锁内再查一次',
  },
  {
    file: 'src/lib/llm/archive.ts', symbol: 'archiveLlmUsage', model: 'llmUsage', anchor: 'where: { createdAt: { lt: cutoff } }',
    reason: '按保留期归档大模型用量,全平台一起做',
  },
  {
    file: 'src/lib/llm/trace.ts', symbol: 'archiveLlmTraces', model: 'llmTrace', anchor: 'where: { createdAt: { lt: cutoff } }',
    reason: '按保留期归档大模型调用轨迹,全平台一起做',
  },
  {
    file: 'src/lib/acquisition.ts', symbol: 'pruneAcquisitionTouches', model: 'acquisitionTouch', anchor: 'where: { createdAt: { lt: cutoff } }',
    reason: '按保留期清理获客触点,全平台一起做',
  },
  {
    file: 'src/lib/bonus.ts', symbol: 'expireDueBonuses', model: 'bonusGrant', anchor: "where: { status: 'ACTIVE', expiresAt: { lte: now } }",
    reason: '到期奖金过期任务:到期时间是奖金自己的属性,与租户无关,全平台一轮扫完',
  },
  {
    file: 'src/lib/promoDispatch.ts', symbol: 'reclaimStaleProcessing', model: 'eventDispatch', anchor: "where: { status: 'processing', updatedAt: { lt: stale } }",
    reason: '回收卡在 processing 的投递行(上一轮进程挂了)。队列是全平台一条,与其它投递函数同源',
  },
  {
    file: 'src/lib/riskProfile.ts', symbol: 'refreshRiskBandsAll', model: 'user', anchor: 'where: { riskBandAt: { not: null } }',
    reason: '风险档刷新任务的摘要指标(最老的一次档位变更有多久)。只进任务返回值,'
      + '与 profileRefresh 里那处同形状,不落到任何租户页面',
  },
  {
    file: 'src/integrations/payoutWatcher.ts', symbol: 'confirmPayoutsOnce', model: 'transaction', anchor: "findMany({ where: { type: 'WIT",
    reason: '出款确认巡检:按链上交易状态推进,所有租户的待确认出款在同一轮里处理',
  },
  {
    file: 'src/integrations/payoutWatcher.ts', symbol: 'confirmPayoutsOnce', model: 'transaction', anchor: "count({ where: { type: 'WITHDR",
    reason: '出款确认巡检的待确认总数:所有租户的待确认出款在同一轮里处理,计数只进任务摘要',
  },
  {
    file: 'src/integrations/payoutWatcher.ts', symbol: 'reportStalledPayouts', model: 'transaction', anchor: "where: { type: 'WITHDRAWAL', payoutStatus: { in: ['STALLED', 'DISPUTED'] } }",
    reason: '出款判死告警轮(PRD 2026-09-03 payout-reliability):按租户 groupBy 全平台 STALLED 单与 DISPUTED 单(2026-09-11 payout-disputed 加存疑档告警)再逐租户报/清持续告警 —— 天生要看全部租户,单租户跑 N 次反而是 N 倍查询;结果按租户 slug 分键,不存在跨租户可见面',
  },
  {
    // 2026-09-19 T13c:这句查询随「放松管控」改造从 `setTreasuryAddresses` 搬进了 `treasuryMutation`
    // (校验留在锁外产出一个改动回调,写入挪进放松管控那把租户配置行锁内)。**只改了 symbol 这个锚,
    // 理由与判据一个字没动** —— 守卫红在这一行时它正是在工作:登记必须钉到查询此刻所在的那个函数。
    file: 'src/lib/custody.ts', symbol: 'treasuryMutation', model: 'depositAddress', anchor: "where: { family, address: family === 'EVM' ? { equals: a, mode: 'insensitive' } : a }",
    reason: '国库登记的 G4 闸(2026-09-03):故意不带租户条件 —— 把任何租户的充值地址登记成国库,归集都会变成给那个租户的玩家充值;库上 (family,address) 本就是全局唯一,按全局查才是对的。查询只回答存在性,不返回他租数据',
  },
  {
    file: 'src/integrations/chainWatcher.ts', symbol: 'tenantsWithAddresses', model: 'depositAddress', anchor: 'where: { family: { not: null }, watchUntil: { gt: new Date() } }',
    reason: '扫链进程要先知道"哪些租户有地址要看" —— 它的职责就是列出全部租户,'
      + '再逐租户扫。这一步不列全就等于漏扫某些租户的充值',
  },
  {
    file: 'src/integrations/chainWatcher.ts', symbol: 'tenantsToScan', model: 'chainCursor', anchor: 'where: { network: { in: EVM_NETWORKS } }',
    reason: '扫链进程还要列出「没有热地址、但有 EVM 链游标行」的空闲租户,好让它们的游标跟上链头'
      + '(PRD 2026-09-13 deposit-scan-idle-cursor-and-lag §3.1)—— 天生要看全部租户;'
      + '只取 distinct tenantId,之后逐租户用各自的 RPC 扫,不存在跨租户可见面',
  },

// ── ⚠️ 未逐条读过代码,按形态归入(**只许减少,不许增加**)──────────────────
// 下面这些从函数名与 where 形态看都是"平台级视图 / 供应商级对账 / 全局清扫",
// 但我**没有逐个读完实现**。按项目纪律,没验证过的话不该写成确定的理由 ——
// 「把一句没验证过的话钉住,等于给它上了锁」。
// 所以它们登记在这里,理由如实写成"未逐条核实"。**下一轮盘点该逐条判掉。**
  {
    file: 'src/app/api/admin/deployment-guide/route.ts', symbol: 'GET', model: 'tenantGame', anchor: 'where: { allowed: true, published: true }',
    reason: '未逐条核实:形态像"平台部署指南判某款游戏有没有被任何租户上架",按平台级视图归入',
  },
  {
    file: 'src/lib/adminTenantList.ts', symbol: 'listPlatformTenants', model: 'tenantGame', anchor: 'where: { published: true }',
    reason: '未逐条核实:平台租户列表的上架数聚合,按平台级视图归入',
  },
  {
    file: 'src/lib/adminTenantList.ts', symbol: 'listPlatformTenants', model: 'tenantGame', anchor: 'where: { allowed: true }',
    reason: '未逐条核实:平台租户列表的可上架数聚合(按 tenantId 分组),按平台级视图归入',
  },
  {
    file: 'src/lib/adminTenantList.ts', symbol: 'listPlatformTenants', model: 'auditLog', anchor: "where: { action: 'tenant.create', targetType: 'tenant' }",
    reason: '未逐条核实:平台租户列表里的最近动作,按平台级视图归入',
  },
  {
    file: 'src/lib/catalogAudit.ts', symbol: 'runCatalogAudit', model: 'gameSubCategoryMember', anchor: 'findMany({ select: { gameCode:',
    reason: '未逐条核实:平台游戏目录自检,按平台级视图归入',
  },
  {
    file: 'src/lib/catalogAudit.ts', symbol: 'runCatalogAudit', model: 'tenantGame', anchor: 'where: { categoryId: { not: null } }',
    reason: '未逐条核实:平台游戏目录自检的分类映射,按平台级视图归入',
  },
  {
    file: 'src/lib/catalogAudit.ts', symbol: 'runCatalogAudit', model: 'gameCategory', anchor: 'findMany({ select: { id: true,',
    reason: '未逐条核实:平台游戏目录自检里取分类清单,与上一条同一函数,按平台级视图归入',
  },
  {
    file: 'src/lib/cryptogameOrders.ts', symbol: 'ingestOrders', model: 'providerTransaction', anchor: 'where: { provider: CRYPTOGAME_PROVIDER, txRef: { in: betTxnIds } }',
    reason: '未逐条核实:按供应商交易号取注单,交易号是供应商侧全局键,按供应商级对账归入',
  },
  {
    // 2026-09-06(T14):这条查询随日汇总通用层从 `cryptogameSettlement.aggregateDay`
    // 搬到了 `providerSettlementCore.aggregateProviderDay`,登记跟着搬 ——
    // 留在原处的话白名单会指向一个不存在的函数,而守卫的「死条目」那一半正是防这个。
    file: 'src/lib/providerSettlementCore.ts', symbol: 'aggregateProviderDay', model: 'providerTransaction', anchor: 'where: { provider, OR: [ { roundSettleTime: { gte: start, lt: end } }, { createdAt: { gte: start, lt: end } }, ], }',
    reason: '游戏方日结汇总:对账的对象是「这一家供应商这一天的全部账」,先按租户切就对不成账'
      + '(平台↔游戏方的商务数据,租户维度由 byTenant 在同一次遍历里拆出来)',
  },
  {
    file: 'src/lib/cryptogameSettlement.ts', symbol: 'lateRollbacksForPeriod', model: 'providerTransaction', anchor: 'findMany({ where: { provider:',
    reason: '未逐条核实:超窗回滚归期,按供应商级对账归入',
  },
  {
    file: 'src/lib/lottery.ts', symbol: 'runLotteryTick', model: 'lotteryDraw', anchor: "where: { status: 'CLOSED', closeAt: { lte: new Date(now.getTime() - STALE_CLOSED_MS) } }",
    reason: '未逐条核实:六合彩期次的健康计数,按平台级监控归入',
  },
  {
    file: 'src/lib/lottery.ts', symbol: 'runLotteryTick', model: 'lotteryDraw', anchor: "where: { status: { in: ['OPEN', 'SCHEDULED'] } }",
    reason: '六合彩定时任务(runLotteryTick)的开盘阶段:按 (tenantId, lotteryCode) 分组列出全平台在售 / 排队的彩种线,逐条按它自己的 tenantId 收敛在售期、开下一期',
  },
  {
    file: 'src/lib/lottery.ts', symbol: 'runLotteryTick', model: 'lotteryDraw', anchor: "where: { status: 'SETTLING' }",
    reason: '六合彩定时任务(runLotteryTick)的结算阶段:捡出全平台全部「结算中」的期次交给结算轮询,每期按它自己的 tenantId 结算;数量由「每租户每彩种同时只卖一期」天然限住',
  },
  {
    file: 'src/lib/lottery.ts', symbol: 'runLotteryTick', model: 'lotteryDraw', anchor: "where: { status: 'ENTERED', enteredAt: { lte: new Date(now.getTime() - STALE_ENTERED_MS) } }",
    reason: '六合彩定时任务的录号等审核超期计数(全平台),只进任务摘要与服务状况页',
  },
  {
    file: 'src/lib/analyticsArchive.ts', symbol: 'archiveAnalytics', model: 'analyticsEvent', anchor: 'where: { id: { in: rows.map((r) => r.id) } }',
    reason: '事件表归档:按 id 删掉本批已读出且已聚合的行(全平台;按窗口条件删会连本轮没读到的行一起删)。与聚合同一个事务',
  },
  {
    file: 'src/lib/cryptogameOrders.ts', symbol: 'ingestOrders', model: 'user', anchor: 'where: { id: { in: playerIds } }',
    reason: '三方注单拉取(全平台定时任务):拿我方玩家行反查每笔注单属于哪个租户(select 取的就是 tenantId),不信对方传的租户;只产出 id → tenantId 映射,不外泄',
  },
  {
    file: 'src/lib/elitehubzOrders.ts', symbol: 'ingestEhOrders', model: 'user', anchor: 'where: { id: { in: playerCodes } }',
    reason: 'EliteHubz 注单拉取(全平台定时任务):拿我方玩家行反查每局注单属于哪个租户(select 取 tenantId),不信对方传来的任何租户标识;只产出 id → tenantId 映射',
  },
  {
    file: 'src/lib/llm/archive.ts', symbol: 'archiveLlmUsage', model: 'llmUsage', anchor: 'where: { id: { in: rows.map((r) => r.id) } }',
    reason: 'LLM 用量归档:按 id 删掉本批已读出且已聚合进月表的超期明细(全平台),与聚合同一个事务',
  },
  {
    file: 'src/lib/llm/trace.ts', symbol: 'archiveLlmTraces', model: 'llmTrace', anchor: 'where: { id: { in: rows.map((r) => r.id) } }',
    reason: 'LLM 留痕清理:按 id 删掉本批已读出的超期留痕(全平台;按窗口条件删会连本轮没读到的行一起删)',
  },
];

/**
 * 这句查询命中了哪几条登记。`callText` 是守卫给的规范形(剥注释、连续空白压成一个空格);
 * anchor 同样压空白再比。守卫要求结果恰好一条 —— 0 条是未登记,多条是登记写得不够具体。
 */
export function matchingSweeps(file: string, model: string, symbol: string, callText: string): CrossTenantSweep[] {
  return CROSS_TENANT_SWEEPS.filter((s) => s.file === file && s.model === model && s.symbol === symbol
    && callText.includes(s.anchor.replace(/\s+/g, ' ').trim()));
}
