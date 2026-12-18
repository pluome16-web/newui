import { z } from 'zod';
import { LAUNCH_FAILURE_REASONS } from './launchFailureSpec';

// 事件类型注册表 —— AnalyticsEvent.type 的**单一事实源**(阶段 1 前置 P2a / PRD §3.3b⑥)。
//
// 为什么要这张表:type 此前是裸字符串,拼错不报错 —— emit 侧拼错=事件流里多一个孤儿
// 类型,订阅侧拼错=零匹配、**静默丢发放**,与 scopeKey 幽灵预算同形状(rewardScopes.ts
// 白名单堵法的姊妹篇)。本表让 emit 与订阅同源:类型上拼错即编译失败,payload 走形
// 即运行时抛错(schema 全部 .strict() —— helper 加了字段却忘了改 schema 会立刻红,
// 而不是把新字段静默剥掉存进库)。
//
// **三档投递等级(tier)—— 描述的是"今天的真实保证",不是愿望**:
//   telemetry  埋点,可丢。emit 失败被调用方 .catch 吞掉或独立提交,无回填承诺。
//   trigger    触发源,至少一次。emit 在业务事务内(与副作用原子)+ dispatch + backfill。
//   critical   承重必达 = trigger + 补漏 job + 差异告警(PRD「被 L3 消费的 type 必须升格」)。
// 升档路径:#163 把 emit 挪进业务事务(发射可靠,emittedInTx=true),但 tier 当时仍是
// telemetry —— trigger 说的是**对订阅者的投递保证**,要等 dispatch(P4)+ backfill(P5)
// 存在才成立。**#167 三者齐备,五个触发底座已翻到 trigger**(bet.settled /
// deposit.credited / bet.placed / round.settled / lottery.settled)。
// 距 critical 还差「差异告警接入真正的告警通道」—— 现在只进 job summary → 服务状况页。
// **任何订阅注册都必须校验 tier ≥ trigger**(assertSubscribable)—— 对着 telemetry
// 事件挂订阅者 = 在"可丢"的地基上盖发钱逻辑。
//
// 显式决定(#161,2026-07-22):
//  · `login.daily` **从 §3.3 触发源清单移除** —— 零实现、暂无规则消费需求;将来要用 =
//    在此登记 + checkin.ts 补 emit,天然被本表约束,不留"清单里有、代码里没有"的悬空项。
//  · `lottery.settled`(round 级)**随 #164 三源粒度契约一并登记**,此处不占坑。
//
// **per-type 版本(#162)**:每型独立 `version`,emit 时由 insert() 读本表落库 ——
// 替代原 ANALYTICS_EVENT_VERSION 单常量(单常量的毛病:任何一型 payload 演进都把
// 全部 9 型的版本一起顶上去,下游按 version 判形状时全体误判)。
// **bump 准则**:仅在**不兼容变更**时递增(删字段/改名/改语义);新增可选字段不 bump
// (先例:rebate.settled 的 groupName/dateKey 追加,老事件缺失由展示层回退)。
// 老数据不回改(ADR-18 只追加);L3 规则的 minEventVersion(§3.3b⑤)将以此为基准。
// 版本变更 = 显式决定:单测锁了精确版本表,bump 时须同步改测试(强制留痕)。

export type EventTier = 'telemetry' | 'trigger' | 'critical';

/** 金额:BigInt 最小单位的十进制字符串(JSON 无法承载 BigInt,ADR-18)。 */
const cents = z.string().regex(/^-?\d+$/, '金额必须是最小单位整数字符串');

interface EventTypeSpec {
  tier: EventTier;
  /** payload schema 版本,emit 时落 AnalyticsEvent.version。bump 准则见文件头。 */
  version: number;
  /** 今天是否在业务事务内 emit(= 发射可靠;false = post-commit best-effort 可丢)。 */
  emittedInTx: boolean;
  /** 玩家端页面直接读它(归档/留存策略必须给这类 type 设最短保留期,审计 A7)。 */
  playerVisible?: true;
  /** **永不升为触发源**。fire-and-forget 写入、按设计可丢的类型必须锁死,
   *  防止将来有人把发钱逻辑挂在一个允许丢失的事件上。 */
  neverTrigger?: true;
  /**
   * **升档之后仍按行为轨迹归档**(2026-09-19,积木台批 4)。
   *
   * 归档判据原来是 `tier === 'telemetry'`(`analyticsArchive.archivableTypes`)——
   * 那是拿投递等级当保留策略的代理,而两件事一分叉它就失效:`user.login` 翻到
   * `trigger` 的那一刻,登录事件**再也不会被归档**,于是 ① 事件表按登录量无限长,
   * ② `UserDayStat.logins` 从此不再增加(行为数据页上「超过保留期」的那一半直接停更)。
   * 两件事都零报错。
   *
   * 标它的判据没变,仍然是归档那一节写的两问:**这一型的事实另有其表吗**、
   * **玩家端直接读它吗**。`user.login` → `LoginEvent`、`user.registered` → `User.createdAt`、
   * `wallet.bound` → `WithdrawalAddress`,三者都有,且都不是玩家页的数据源。
   *
   * ⚠️ 归档只删**超过保留期**(默认 90 天)的行,而补漏窗口是「游标 − 1h」——
   * 两者不可能相交,所以归档不会把补漏要比对的事件删掉。
   */
  archivableDespiteTier?: true;
  /**
   * **本次访问标识可以落在这一型上**(事件仓一期,2026-08-04)。
   *
   * 判据只有一条:**这件事是不是发生在玩家的一次访问里**。
   *   · 页面浏览 / 心跳 / 玩家自己点的动作 → 是
   *   · 到账、三方结算、发奖、定时任务 → **否**,它们由后台进程触发,
   *     不属于任何一次访问;给它们编一个访问 ID 是**编造**。
   *
   * 为什么做成注册表字段而不是散在各 helper 签名里:加新事件型的人会在这里
   * 看到这个字段并被迫回答「它算不算访问内」,而签名散着的话,只会照抄一个像的。
   *
   * ⚠️ 自研游戏的 `bet.settled` **有意不标**:它确实发生在玩家请求里,但三方游戏的
   * 同名事件来自供应商回调、天然没有访问 —— 标了会造出「自研的注有访问、三方的注没有」
   * 这种一半一半的数据,比统一没有更容易误导。要加就等三方也能带,一起加。
   */
  visitScoped?: true;
  payload: z.ZodType;
  description: string;
}

export const EVENT_TYPES = {
  'bet.settled': {
    tier: 'trigger', // #167 升档:返佣/返水的触发底座(emit 入事务 + dispatch + backfill 齐备)
    version: 1,
    // ⚠️ 2026-08-01 勘误 —— 原注释写「PP=**缺失**(#164 补)」,那是**计划态**,
    // 已过期并直接误导过一次判断(据它以为「三源已齐」)。
    // **实况(全仓 emit 点共 4 个,逐个查过)**:
    //   `bet.settled`  ← `games/engine.ts:160`(自研,下注事务内)· `lottery.ts:491`(彩票逐注)
    //   `round.settled` ← `pp/wallet.ts:279` · `cryptogame/wallet.ts:307`
    // 即 **PP 与 cryptogame 都不发 bet.settled**,#164 的落地形态是 round 级契约。
    // 后果:任何订阅 `bet.settled` 的东西(返水、投注类营销活动)**都不覆盖三方游戏的注**。
    emittedInTx: true,
    payload: z.object({
      game: z.string(),
      kind: z.enum(['inhouse', 'provider']),
      currency: z.string(),
      betCents: cents,
      payoutCents: cents,
      win: z.boolean(),
      multiplier: z.number(),
      result: z.unknown(), // 每游戏专属结构;provider 版为 null(#164 契约)
      // 关联键(#166 emit-backfill 的 anti-join 谓词):inhouse=GameRound.id,lottery 逐注=LotteryBet.id。
      // additive 可选不 bump(#162 准则);老事件缺失 → 在回填水位线(horizon)之前,不参与补漏。
      roundId: z.string().optional(),
      backfill: z.literal(true).optional(), // 补漏产生的事件带标记(诊断用,占比即差异率)
    }).strict(),
    description: '一局下注结算(现仅自研;PP/lottery 形态由 #164 定契约)',
  },
  'deposit.credited': {
    tier: 'trigger', // #167 升档:充值奖励/里程碑的触发底座(emit 入事务 + dispatch + backfill 齐备)
    // v2(阶段 2a A2):`orderId` 与 `depositIndex` 由可选转**必填**。这是不兼容变更 ——
    // 库里的 v1 事件不带 depositIndex,消费方必须按版本分流,不得当作"字段恰好缺失"。
    version: 2,
    emittedInTx: true, // #163:三处入账事务内 emit(crypto 确认/链上转账/法币),无事件则入账回滚
    payload: z.object({
      usdCents: cents,
      method: z.enum(['crypto', 'fiat']),
      network: z.string().nullable(),
      // orderId:#166 补入(emit-backfill 的 anti-join 谓词),v2 转必填。
      orderId: z.string().min(1),
      // depositIndex:**该玩家第几笔已入账充值**(1-based,含本笔),在入账事务内算定。
      // 为什么必须随事件走(#171 / plan §10 P0-3):资格判定的另一半 —— 首充与 FIRST_N 的
      // 档位 —— 过去在订阅者里用 `count(CREDITED)` 现算,补漏一条 3 天前的充值时算出的是
      // **今天**的名次,那时明明是首充,现在判成不是 → 首充活动静默不发。
      // v2 转必填:补漏扫描器用 `creditedAt <` 的相关子查询重建同一口径(promoBackfill.ts)。
      depositIndex: z.number().int().positive(),
      // depositIndexToday:**当天**第几笔已入账充值(1-based,含本笔,按**租户时区**分天),
      // 批 1(2026-09-18)补入,承载「每日首存加赠」。与 `depositIndex` 同一处算定
      // (`deposits.depositIndexInTx`,同一把 advisory 锁内)—— 求值时现算会同时踩
      // 两个坑:补漏重放算成今天的名次(#171),以及并发入账双双算出「今天第 1 笔」。
      // **additive optional,按 #162 准则不 bump 版本**:库里存量事件没有这个键,
      // parse 照常过;条件按「取不到值 = 判不满足」处理,方向是收紧,不会误发。
      // 类型上在 `AnalyticsEvents.depositCredited` 里是**必填**,所以三个入账点漏传会在
      // tsc 当场红 —— 与 `orderId` / `depositIndex` / `currency` 同一条处理。
      depositIndexToday: z.number().int().positive().optional(),
      // `currency`:**玩家实际充的是什么币**(USDT / CNY / …),不是记账币种 ——
      // `usdCents` 早就折成 USD 了,这一项回答的是「他从哪种资产进来的」。
      // **additive optional,按 #162 准则不 bump 版本**:库里的存量事件没有这个键,
      // parse 照常过;条件按「取不到值 = 判不满足」处理,方向是收紧,不会误发。
      // 类型上在 `AnalyticsEvents.depositCredited` 里是**必填**,所以三个入账点漏传会在
      // tsc 当场红 —— 与 `orderId` / `depositIndex` 同一条处理。
      currency: z.string().min(1).optional(),
      backfill: z.literal(true).optional(),
    }).strict(),
    description: '充值入账(已折 USD)',
  },
  'vip.levelup': {
    tier: 'telemetry', // 计划升 trigger(即时 dispatch 触发源,PRD §3.3b①)
    version: 1,
    emittedInTx: false, // vipXp.ts post-commit,.catch 吞;错过的等级礼金由 VipReward 唯一键兜底
    payload: z.object({ level: z.number().int(), xpCents: cents }).strict(),
    description: 'VIP 升级(经验跨门槛)',
  },
  'bonus.granted': {
    tier: 'telemetry',
    version: 1,
    emittedInTx: true, // 发放事务内(bonus.ts / rewards.ts chokepoint)
    payload: z.object({
      currency: z.string(),
      amountCents: cents,
      campaignId: z.string().nullable(),
      sourceType: z.string(),
    }).strict(),
    description: '发放锁定奖金(领域事件,带活动字段)',
  },
  'bonus.resolved': {
    tier: 'telemetry', // L2 起是活动 ROI 的兑付信号源,升档随消费方出现
    version: 1,
    emittedInTx: true,
    payload: z.object({
      grantId: z.string(),
      status: z.enum(['COMPLETED', 'EXPIRED', 'CANCELLED']),
      currency: z.string(),
      amountCents: cents,
      convertedCents: cents,
      forfeitedCents: cents,
      campaignId: z.string().nullable(),
      sourceType: z.string().nullable(),
    }).strict(),
    description: '奖金生命周期后半段(转真金/过期/撤销)',
  },
  'rebate.settled': {
    tier: 'telemetry',
    version: 1,
    emittedInTx: true, // 与计提同事务(R1b)
    playerVisible: true, // api/vip/rewards 玩家返水明细的唯一数据源 —— 归档须设最短保留期
    payload: z.object({
      groupKey: z.string(),
      groupName: z.string(),
      mode: z.string(),
      turnoverCents: cents,
      rebateCents: cents,
      rateBps: z.number(),
      dateKey: z.string().optional(), // 向后兼容新增,老事件缺失
      // 同一档向后兼容新增(2026-09-11):实时行的游戏码,返水明细实时行写游戏名。老事件与日结行没有。
      gameCode: z.string().optional(),
    }).strict(),
    description: '打码返水计提(实时逐笔/日结逐日)',
  },
  'reward.granted': {
    tier: 'telemetry',
    version: 1,
    emittedInTx: true, // L1 原语内,发钱必留痕的结构性保证
    payload: z.object({
      primitive: z.string(),
      sourceType: z.string(),
      amountCents: cents,
      currency: z.string(),
      grantId: z.string(),
      budgetKind: z.string(),
      ruleId: z.string().nullable(),
    }).strict(),
    description: 'L1 统一发放口径(跨原语审计)',
  },
  'vip.reward.granted': {
    tier: 'telemetry',
    version: 1,
    emittedInTx: true,
    payload: z.object({
      rewardType: z.string(),
      periodKey: z.string(),
      tierLevel: z.number().int(),
      amountCents: cents,
      wagered: z.boolean(),
    }).strict(),
    description: 'VIP 四件套礼金发放(领域事件)',
  },
  'reward.budget.blocked': {
    tier: 'telemetry',
    version: 1,
    emittedInTx: false, // **有意的**:base client 旁路写入,专为熬过发放事务回滚
    neverTrigger: true, // fire-and-forget、按设计可丢 —— 挂订阅者=在可丢地基上发钱,锁死
    payload: z.object({
      budgetKind: z.string(),
      budgetKey: z.string(),
      amountCents: cents,
      currency: z.string(),
    }).strict(),
    description: '预算拦截告警(可观测信号,永不作触发源)',
  },
  // **按身份限领拦截**(批 1,2026-09-18,PRD `2026-09-18-promo-p0-coverage` §3.3D)。
  //
  // ── 为什么是一个**独立**的事件型,不并进 `promo.exec.anomaly` ────────────────
  // 被按身份拦下**不是异常,是这道闸在正常工作**(他另一个账号领过了)。并进异常面的话
  // 那条告警会在每次有人用小号来薅时亮一次 —— 而「一页里只要有一行常亮的,整页就没人看了,
  // 真信号被埋在里面」是本仓库明写过的判据(定时任务那条「正常的不许黄」)。
  // 形状照 `reward.budget.blocked`:那一条也是「正常的业务拒绝,但必须有人看得见」,
  // 而它同样是独立事件型 + 配置面显示 24h 拦截数。
  //
  // ── 为什么必须有它 ─────────────────────────────────────────────────────────
  // PRD 四格「失败信号」:按身份被拦要有**运营看得见的原因**、逐类分开计数。
  // 没有它的话,玩家说「我这个号一次都没领过」,而运营在任何页面上都看不到
  // 「他有 3 个关联账号,其中一个领过」——只能猜是不是活动坏了。
  'promo.identity.blocked': {
    tier: 'telemetry',
    version: 1,
    emittedInTx: false, // base client 旁路写入(同 reward.budget.blocked):留痕要熬得过发放事务回滚
    neverTrigger: true, // fire-and-forget、可丢 —— 挂订阅者 = 在可丢地基上发钱,锁死
    payload: z.object({
      ruleId: z.string().min(1),
      /** 认了哪几条关联边(`withdrawAddress` / `ipDevice`)—— 运营要看得出「按什么判的」。 */
      signals: z.array(z.string()).min(1),
      /** 关联到的账号数(含他自己)。2 = 还有一个号。 */
      linkedCount: z.number().int().positive(),
      /** 这一串账号在本周期已领的笔数,与上限。运营照这两个数就能回答玩家。 */
      priorGrants: z.number().int().nonnegative(),
      perUserMax: z.number().int().positive(),
    }).strict(),
    description: '按身份限领拦截(正常的业务拒绝,但必须有人看得见;永不作触发源)',
  },
  // ⚠️ **不叫 `round.reversal.anomaly`**:`bet.` / `round.` 两个前缀在本仓库是「下注来源」的
  // 判据(`analyticsSpec` 的漏斗守卫按前缀枚举候选),取那个名字会让「有过一次冲正」
  // 的玩家被算进「下过注」那一步 —— 加类型时当场被那条守卫拦下来的。
  'reversal.anomaly': {
    tier: 'telemetry',
    // v2(2026-09-17):加 `referralLateAfterDailySettle`(推广佣金按天结算后才到的退款,PO 5A 不追)。
    version: 2,
    emittedInTx: false, // base client 旁路写入(同 reward.budget.blocked):留痕要熬得过调用方事务回滚
    neverTrigger: true, // fire-and-forget、可丢 —— 挂订阅者=在可丢地基上发钱,锁死
    payload: z.object({
      // 哪条路径冲的正(cg_rollback / cg_orphan_refund / lottery_reverse)
      source: z.string(),
      // 四样副作用里有几样没撤成(存点回滚,其余照撤)。>0 = 有人少撤了一样,必须有人看。
      effectFailures: z.number(),
      firstError: z.string().nullable(),
      // 存量计提行(没有 grantedCents)→ 减多少无从谈起,跳过并计数
      rebateLegacySkipped: z.number(),
      // **PRD D-5 接受项**:日结跑完之后才到达的回滚,那部分返水不追。
      // 接受的是「不追」,不是「看不见」—— 这个数就是「看得见」的那一半。
      rebateLateAfterDailySettle: z.number(),
      // 推广佣金:这位玩家那一天作为下线已结过佣金,这笔退款不追回(PRD 2026-09-17 §3.3)。
      referralLateAfterDailySettle: z.number(),
    }).strict(),
    description: '冲正副作用异常/追不回计数(可观测信号,永不作触发源)',
  },
  'promo.exec.anomaly': {
    tier: 'telemetry',
    version: 1,
    emittedInTx: false, // base client 旁路写入(与 reward.budget.blocked 同,可熬过发放事务回滚)
    neverTrigger: true, // fire-and-forget、可丢 —— 挂订阅者=在可丢地基上发钱,锁死
    payload: z.object({
      // L3 执行器每事件的异常计数:>0 都是"该发没发/配置被绕过"的静默信号。
      budgetUnconfigured: z.number(), // 规则声明自有预算却没配额度 → fail-closed 停发
      triggerMismatch: z.number(),    // spec.trigger 与 triggerKind 列漂移 → 配置面被绕过
      rejected: z.number(),           // 预算不足等发放侧拒绝
      invalidRules: z.number(),       // spec 解析失败
      riskBlocked: z.number(),        // 风控硬闸拦下
      // additive optional,按 #162 准则**不 bump version**:存量事件没这个键,parse 照常过。
      nonUsdSkipped: z.number().optional(), // 非 USD 投注事件被 fail-closed 跳过(地基批 1)
      optInMissing: z.number().optional(),  // 要报名的活动,玩家没报名/事件早于报名而被滤掉(2026-09-13 报名制)
    }).strict(),
    description: 'L3 发放执行器单事件异常计数(可观测信号,永不作触发源)',
  },
  // ── #164 三源粒度契约:PP 两段协议 + lottery round 级(§3.3b③)────────────
  'bet.placed': {
    tier: 'trigger', // #167 升档:返水(bet 侧)的触发底座(emit 入事务 + dispatch + backfill 齐备)
    version: 1,
    emittedInTx: true, // pp/wallet.ts walletBet 事务内,与扣款/打码/XP 原子
    payload: z.object({
      kind: z.literal('provider'),
      // 供应商标识(2026-07-25 加第二家)。**缺省 = pragmatic**:存量事件不带此字段,
      // 订阅者按 provider 选锚前缀(pp:/cg:),缺省沿用 pp: —— 存量幂等锚一个都不变。
      provider: z.string().optional(),
      game: z.string(),
      txRef: z.string(), // **返水锚推导字段(#160):anchor = {前缀}:{txRef}**,不可缺
      roundRef: z.string().nullable(), // 展示/关联用;**不作幂等锚**(同 roundRef 合法多笔)
      betCents: cents,
      currency: z.string(),
      backfill: z.literal(true).optional(),
    }).strict(),
    description: 'PP 下注回调(契约:每个 BET 回调恰好 1 条;订阅者按事件消费,锚=txRef)',
  },
  'round.settled': {
    tier: 'trigger', // #167 升档:返佣(win 侧整局汇总)的触发底座(emit 入事务 + dispatch + backfill 齐备)
    version: 1,
    emittedInTx: true, // pp/wallet.ts walletWin 事务内;聚合在事务内算(能看见本 win 行)
    payload: z.object({
      kind: z.literal('provider'),
      // **2026-09-15,T06:改必填**(此前 `.optional()`,缺省 = pragmatic)。三条发射路径
      // (实时 / 补漏 / 补计)现在统一经 `providerRoundSettled.emitProviderRoundSettled`
      // 出口,那个函数的入参本就要求 provider,不会再产出缺字段的事件。
      // **只在消费侧**(退役日判定,`providerCapabilities.PP_RETIRED_AT`)保留对老存量
      // 事件缺这个字段的回落 —— 那批事件早在这次改动之前就已经入队/落库,schema 收紧
      // 只挡「以后再产出」的一侧,不影响「以前已经产出」的一侧(校验只在 emit 时跑)。
      provider: z.string(),
      game: z.string(),
      roundRef: z.string(), // 返佣的整轮判据键:roundId = {前缀}:{roundRef};cg 侧 roundRef 已是 {game}:{场次} 复合键
      txRef: z.string(), // 本次 win 回调自身的 txRef(诊断/去重辅助)
      betTotalCents: cents, // 该 round 截至本回调的 BET 总和(REF-L1:必须整局口径)
      winTotalCents: cents,
      currency: z.string(),
      backfill: z.literal(true).optional(),
      // **新增可选字段,不 bump 版本**(见文件头 bump 准则)。三值:实时 emit(承接旧行为)/
      // 补漏(`promoBackfill.sweepRoundSettled`)/ 补计(`lossAccrual`,输光了但对方从不发信号)。
      // 消费侧(返佣订阅者 §3.4、缺口面板)按它分辨「实时有结算」与「我方补计」——
      // 老事件没有这个字段,消费侧按 undefined 处理(视同 realtime,见各消费方注释)。
      source: z.enum(['realtime', 'backfill', 'lossAccrual']).optional(),
    }).strict(),
    description: '三方整局结算(契约:每个带 roundRef 的 WIN 回调 1 条 → 每 round ≥1 条(bonus/free-spin 多 win 合法),订阅者按 roundId 去重消费;全输局由补计任务补发,source=lossAccrual)',
  },
  'lottery.settled': {
    tier: 'trigger', // #167 升档:彩票返水/返佣的 round 级触发底座(emit 入事务 + dispatch + backfill 齐备)
    version: 1,
    emittedInTx: true, // finalizeDraw 的 SETTLING→SETTLED 抢占事务内 —— 单赢家翻转 ⇒ **每期恰好 1 条**
    payload: z.object({
      lotteryCode: z.string(),
      drawId: z.string(), // 订阅者按 drawId 查 LotteryBet 还原 (userId, play) 聚合 → 锚 lottery:{drawId}:{userId}:{play}
      betCount: z.number().int(),
      betCents: cents,
      payoutCents: cents,
      backfill: z.literal(true).optional(),
    }).strict(),
    description: '六合彩整期结算(契约:每期恰好 1 条,与状态翻转原子;逐注 bet.settled 仅埋点不作触发)',
  },

  // ── 行为埋点 5 型(地基批 3)────────────────────────────────────────────────
  // 全部 telemetry + **neverTrigger 锁死**:这些是 fire-and-forget 的行为轨迹
  // (前两型甚至来自浏览器 beacon,页面一关就可能发不出去),按设计允许丢。
  // 锁死是为了防止将来有人把发钱逻辑挂上去 —— 「登录送」「浏览送」在一个可丢的
  // 事件上做,表现就是一部分玩家拿不到而没人知道为什么。要做就先补投递保证再升档。
  //
  // 它们存在的理由只有一个:**画像与 AI 吃的是历史行为,今天不记,将来就是冷启动**。
  // 资金类事实(下注/充值/发奖)已经有了,缺的正是「人来没来、看了什么、待了多久」。
  // ⚠️ **`user.login` 已于 2026-09-19(积木台批 4)升到 trigger**,它不再属于下面
  // 那一节「全部 telemetry + neverTrigger」的描述 —— 升档的三条口径写在它自己身上。
  'user.login': {
    visitScoped: true,
    // 升档(批 4,PRD `2026-09-18-promo-p0-coverage` §3.3A)。承载「当日首次登录送」。
    // **三条一起才叫升档,少一条就退回「可丢」**:
    //   ① emit 仍在 post-commit + `.catch` 吞 —— **埋点绝不能挡住登录**,这条不许改;
    //   ② anti-join 补漏(`promoBackfill.sweepUserLogin`,源表 `LoginEvent`);
    //   ③ 齐了才翻 tier 并去掉 neverTrigger(顺序不能反 —— 先翻档就是在可丢的地基上发钱)。
    // ⚠️ 补漏的保证是**按天**的:`LoginEvent` 行与本型事件之间没有关联键
    //    (实时 emit 拿不到那一行的 id),所以补的是「他这一天登录过而一条事件都没有」,
    //    不是「每一次登录都补一条」。唯一挂在本型上的发钱语义是当日首次登录,按天足够;
    //    要逐次保证就得先给这两者建关联键,那是另一件事。
    tier: 'trigger',
    version: 1,
    emittedInTx: false, // 登录路由 post-commit,.catch 吞 —— 埋点绝不能挡住登录
    archivableDespiteTier: true, // 事实源是 LoginEvent,见该字段说明
    // **不存 IP 原文**(PII 最小化);登录地已由 geoip.recordLoginCountry 单独落 User,不重复。
    payload: z.object({
      twoFactor: z.boolean(),
      backfill: z.literal(true).optional(), // 补漏产生的事件带标记(诊断用,占比即差异率)
    }).strict(),
    description: '玩家登录成功(后台登录已有操作审计,不在此列)',
  },
  'game.launched': {
    tier: 'telemetry',
    version: 1,
    emittedInTx: false,
    neverTrigger: true,
    payload: z.object({ game: z.string(), kind: z.enum(['inhouse', 'provider']) }).strict(),
    // 2026-09-05(task-03,盘点 #13):三方这一条**只在拿到对方 gameURL 之后**才发 ——
    // 此前发在启动之前,启动失败也算一次「打开」,而失败本身没有事件。
    description: '打开游戏(自研=游戏页服务端,三方=launch 路由,且只在真的拿到启动地址后)',
  },
  'game.launch_failed': {
    tier: 'telemetry',
    version: 1,
    emittedInTx: false,
    neverTrigger: true,
    // `reason` 是**类别**不是原文(`launchFailureSpec`):原文可能带对方接口地址与整段返回,
    // 那是排障日志该记的,不进按玩家聚合的行为表。与 `game.launched` 分成两个 type 而不是
    // 一个 type 带 ok 字段:漏斗「打开过游戏」只数成功那一型,消费侧不用记得筛。
    payload: z.object({ game: z.string(), kind: z.enum(['inhouse', 'provider']), reason: z.enum(LAUNCH_FAILURE_REASONS) }).strict(),
    description: '打开游戏失败(三方 launch 路由拿不到启动地址;reason 只记类别)',
  },
  'withdraw.requested': {
    visitScoped: true,
    tier: 'telemetry',
    version: 1,
    emittedInTx: false,
    neverTrigger: true,
    // 提现**事实**的权威源是 Transaction 表;这里只为行为序列留一条时点。
    payload: z.object({ usdCents: cents, network: z.string().nullable() }).strict(),
    description: '玩家提交提现申请(资金事实以 Transaction 为准)',
  },
  'deposit.initiated': {
    visitScoped: true,
    tier: 'telemetry',
    version: 1,
    emittedInTx: false,
    neverTrigger: true,
    // **充值转化率的分母**(2026-08-03 盘点补)。
    //
    // 此前只有 `deposit.credited`(到账),没有「发起」—— 于是「充值转化率」这个指标
    // 算得出分子、算不出分母,`analyticsSpec` 里那句「用『到账』不用『发起』:发起没有埋点」
    // 就是这件事的留痕。补上之后「打开钱包 → 真的发起 → 到账」这三步才连得起来。
    //
    // 两个发起点各自的含义不同,用 `method` 区分:
    //  · FIAT   —— 玩家提交了法币充值单(填了金额,是一次明确的意图)
    //  · CRYPTO —— 玩家选定了链并取走了收款地址(加密充值是地址驱动的,没有"提单"这一步)
    // 加密这一路会因为反复打开充值页而重复发 —— 这是有意的:它记的是**意图**,
    // 不是订单。要「有多少笔真发起」看 DepositOrder,别拿这个事件当资金事实。
    payload: z.object({
      method: z.enum(['FIAT', 'CRYPTO']),
      network: z.string().nullable(),
      currency: z.string().nullable(),
    }).strict(),
    description: '玩家发起充值(提交法币单 / 取走加密收款地址)',
  },
  'page.viewed': {
    visitScoped: true,
    tier: 'telemetry',
    version: 1,
    emittedInTx: false,
    neverTrigger: true,
    // path **必须是白名单化后的模板**(`/games/:game`),不是原始 URL ——
    // 原始 URL 会把用户名/单号/邀请码之类顺着 query 带进事件表(PII 入 URL 的老教训)。
    payload: z.object({ path: z.string() }).strict(),
    description: '玩家端页面浏览(路径已白名单模板化、无 query)',
  },
  'session.heartbeat': {
    visitScoped: true,
    tier: 'telemetry',
    version: 1,
    emittedInTx: false,
    neverTrigger: true,
    // 无 payload:在线时长由**跳数 × 间隔**推导,不信客户端自报的时长
    // (自报时长 = 让浏览器决定一个会进画像的数字)。
    payload: z.object({}).strict(),
    description: '玩家在线心跳(5 分钟一跳,在线时长由跳数推导)',
  },

  // ── 行为埋点补漏 3 型(2026-08-02 小补)──────────────────────────────────
  // 同上一节:telemetry + neverTrigger 锁死。补的是**漏斗的两头**:
  //   · 起点 —— 注册。此前注册路由既无埋点也无审计,于是「注册转化率」「新手 N 日留存」
  //     这类问题连分母都没有。User.createdAt 能数出总量,但数不出**一条行为序列的开头**。
  //   · 终点 —— 资金流出的结局。此前只埋了「提交提现申请」,通过/拒绝/到账/失败一概没有,
  //     做充提转化分析时缺的正是分子。
  // ⚠️ **`user.registered` 已于 2026-09-19(积木台批 4)升到 trigger**,承载「注册送体验金」。
  // 升档三条与 `user.login` 同一套(见那一型的说明);它的补漏源表是 `User`,
  // anti-join 逐行精确(按 `AnalyticsEvent.userId` 比对),不是按天。
  'user.registered': {
    visitScoped: true,
    tier: 'trigger',
    version: 1,
    emittedInTx: false, // 注册路由 post-commit,.catch 吞 —— 埋点绝不能挡住注册
    archivableDespiteTier: true, // 事实源是 User.createdAt,见该字段说明
    // **只存布尔,不存邀请码原文**:邀请码指向另一个玩家,存原文等于在事件表里
    // 建了一张社交关系图,而推荐关系的权威源已经是 User.referredById。
    // 注册渠道/来源不在本型里 —— 那需要匿名会话与 UTM,是「大补」的范围,现在没有。
    // `referredVia` 追加于 2026-08-05(代理归属回落)。**可选字段,按本文件头的
    // bump 准则不递增版本** —— 老事件缺这个键由消费方回退成「code」理解即可
    // (回落上线之前,归属只可能来自显式推广码)。
    //
    // 它是「归属回落有没有在跑」的**唯一**信号:回落成功与玩家自己带码注册,
    // 在 User 表里长得完全一样(都只是一个 referredById),事后无从分辨。
    //   · `code`     显式 `?ref=` / 注册表单带的推广码
    //   · `lastTouch` 注册请求没带码,由 30 天内最后一次推广来源回落
    // **无归属时该键缺席**,不写 null —— 「没有上级」不是一种归属方式。
    payload: z.object({
      referred: z.boolean(),
      referredVia: z.enum(['code', 'lastTouch']).optional(),
      backfill: z.literal(true).optional(), // 补漏产生的事件带标记(诊断用,占比即差异率)
    }).strict(),
    description: '玩家注册成功(referred=有无上级代理;referredVia=归属来自推广码还是来源回落)',
  },
  /**
   * **绑定收款地址**(2026-09-19,积木台批 4)。承载「绑定钱包送」。
   *
   * 与注册同一套升档口径:emit 留在路由的 post-commit + `.catch` 吞(**绑定地址是资金
   * 动作,埋点绝不能把它带崩**),补漏走 anti-join(源表 `WithdrawalAddress`,
   * 关联键 `addressId` —— 这一型的 anti-join 是逐行精确的,与登录那型按天不同)。
   *
   * ⚠️ **「绑定手机」没有一起做,这是事实不是遗漏**:全库没有手机号字段、没有绑定动作,
   * 也就没有任何 emit 源。造一个零 emit 源的触发型 = 运营配得出「绑定手机送」而它
   * 永不触发且零信号 —— 与 `BET_TRIGGER_SCOPE_NOTE` 那次记下来的事故同型。
   * 要做先做手机号字段与绑定流程,再回来加这一型。
   */
  'wallet.bound': {
    visitScoped: true,
    tier: 'trigger',
    version: 1,
    emittedInTx: false, // 地址簿路由 post-commit,.catch 吞
    archivableDespiteTier: true, // 事实源是 WithdrawalAddress,见该字段说明
    // **不存地址原文** —— 收款地址是身份线索,事件表只追加,写进去就收不回来
    // (与 `withdraw.requested` 明确不存收款地址同一条口径)。只存行 id 与家族:
    // 前者是补漏的 anti-join 键,后者是运营能拿来配条件的那一维(「绑 TRON 地址送」)。
    payload: z.object({
      addressId: z.string().min(1),
      family: z.enum(['EVM', 'TRON']),
      backfill: z.literal(true).optional(),
    }).strict(),
    description: '玩家在地址簿绑定了一个收款地址(不存地址原文)',
  },
  // ── 密码找回 2 型(2026-08-05)────────────────────────────────────────────
  // 它们回答的是**这套机制是死是活**:四条恢复路径里哪条真有人走、走到一半掉在哪。
  // 没有这两型的话,「玩家找不回密码」只会以客服工单的形式出现,而那时已经晚了。
  //
  // **不存邮箱、不存用户名、不存令牌** —— 只存走的哪条路。
  // 存标识的话,事件表就成了一份「谁在什么时候丢过账号」的名单,
  // 而这批的全部意义正是不让这类信息多一个落点。
  'password.reset.requested': {
    tier: 'telemetry',
    version: 1,
    emittedInTx: false, // 一律 post-commit + .catch —— 埋点绝不能挡住玩家找回账号
    neverTrigger: true,
    payload: z.object({ via: z.enum(['email', 'totp', 'paymentPin', 'agent']) }).strict(),
    description: '玩家发起密码找回(via=走的哪条路:邮箱/两步验证/支付密码/客服协助)',
  },
  'password.reset.completed': {
    tier: 'telemetry',
    version: 1,
    emittedInTx: false,
    neverTrigger: true,
    // 与 requested 同形状,**故意的**:两型相减就是每条路径的流失率。
    // 合成一型加个 stage 字段的话,漏斗查询要在 payload 里过滤,索引用不上。
    payload: z.object({ via: z.enum(['email', 'totp', 'paymentPin', 'agent']) }).strict(),
    description: '玩家完成密码重置(与 requested 相减 = 每条找回路径的流失率)',
  },
  'user.logout': {
    visitScoped: true,
    tier: 'telemetry',
    version: 1,
    emittedInTx: false,
    neverTrigger: true,
    // 无 payload:会话时长由「登录/登出」两条时点相减得到,不让客户端自报
    // (与心跳同一口径:能被本人决定的数字不进画像)。
    payload: z.object({}).strict(),
    description: '玩家主动登出(会话时长由登录/登出时点相减)',
  },
  'withdraw.resolved': {
    tier: 'telemetry',
    version: 1,
    emittedInTx: false, // 四个收口点均 post-commit + .catch —— 埋点绝不能回滚一笔真钱操作
    neverTrigger: true,
    // 资金**事实**的权威源仍是 Transaction 表(状态、金额、链上单号都在那儿);
    // 这里只为行为序列留一条时点,所以 payload 与 withdraw.requested 保持同形。
    // **不存收款地址、不存链上交易号** —— 事件表只追加,身份线索写进去就收不回来。
    payload: z.object({
      // APPROVED=审核放行(加密单此时进出款队列,尚未到账)· REJECTED=驳回并退款
      // PAID=链上确认到账(终态)· FAILED=出款失败并退款(终态)
      outcome: z.enum(['APPROVED', 'REJECTED', 'PAID', 'FAILED']),
      usdCents: cents,
      network: z.string().nullable(),
    }).strict(),
    description: '提现单的后续结局(申请时点见 withdraw.requested)',
  },
} as const satisfies Record<string, EventTypeSpec>;

export type EventType = keyof typeof EVENT_TYPES;

/** 这一型的事件能不能带**本次访问**标识。判据见 `EventTypeSpec.visitScoped` 的注释。
 *  写成函数是因为 `as const satisfies` 让每条目成了字面量类型,可选字段不在其上;
 *  同时这也给了守卫一个能直接喂真实类型名跑的出口(不是 grep 源码)。 */
export function isVisitScoped(type: EventType): boolean {
  return 'visitScoped' in EVENT_TYPES[type];
}

/**
 * 玩家端页面**直接读**这一型的事件行吗。判据见 `EventTypeSpec.playerVisible` 的注释。
 *
 * 唯一的消费方是归档:标了它的型**永不删除**(2026-09-02 盘点)。
 * 在此之前这个字段零消费方 —— 它的注释写着「归档/留存策略必须给这类 type 设最短保留期」,
 * 而归档只看 `tier`,于是 `rebate.settled`(返水明细的唯一数据源)排在 90 天后被删。
 * **字段一直在,缺的是有人读它** —— 与同一轮查出的 `emittedInTx` 是同一个形状:
 * 注册表里写了一条要求,而没有任何东西执行它。
 */
export function isPlayerVisible(type: EventType): boolean {
  return 'playerVisible' in EVENT_TYPES[type];
}

/** 这一型**升档之后仍按行为轨迹归档**吗。判据见 `EventTypeSpec.archivableDespiteTier`。
 *  唯一消费方是 `analyticsArchive.archivableTypes` —— 写成函数的理由与上面两个一样:
 *  `as const satisfies` 让每条目成了字面量类型,可选字段不在其上。 */
export function isArchivableDespiteTier(type: EventType): boolean {
  return 'archivableDespiteTier' in EVENT_TYPES[type];
}

/** 某 type 的 payload(emit 侧编译期类型)。 */
export type EventPayload<T extends EventType> = z.input<(typeof EVENT_TYPES)[T]['payload']>;

/** 订阅注册前必须过这道闸(阶段 1 dispatch 用):telemetry 不许挂订阅者。 */
export function assertSubscribable(type: EventType): void {
  const spec = EVENT_TYPES[type] as EventTypeSpec;
  if (spec.tier === 'telemetry' || spec.neverTrigger) {
    throw new Error(`事件 ${type} 是埋点档(可丢),不得注册订阅者;先按 #163/#164 升档`);
  }
}
