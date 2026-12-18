import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { EVENT_TYPES, isVisitScoped, type EventType } from './eventTypes';
import type { LaunchFailureReason } from './launchFailureSpec';
import { listSubscribers } from './promoDispatch';
import { fanOutTargets } from './dispatchFanOutSpec';
import { ensurePromoSubscribers } from './promoSubscribers';

// 领域事件流 —— analytics / 用户画像 / AI 精准营销 / AI 建活动 的前向兼容地基。
//
// 为什么现在就埋:画像与 AI 吃的是**历史行为数据**,数据是攒出来的,不是需要时凭空有的。
// 今天不开始记,未来那些功能落地就是冷启动、零历史。所以先把「下注结算/充值入账/发奖」
// 三处最有价值的事实结构化地存下来。
//
// 设计要点(见 docs/decisions.md ADR-18):
// - **只追加**,绝不 update/delete;`AnalyticsEvent` 是不可变事件日志。
// - **带版本**:每个 `type` 的 payload 有 schema 版本,字段演进时递增,老数据不回改。
// - **金额一律最小单位整数字符串**(JSON 无法承载 BigInt;下游按需 BigInt 化)。
// - **不破坏资金路径**:emit 是「顺手」的,不能让它的失败回滚一笔真钱操作。
//   · bet/deposit:在各自站点**既有的 post-commit best-effort 缝**记录(挨着 evaluate*Risk),
//     调用方 `.catch(() => {})` 吞掉失败 —— 丢一条可从源表 GameRound/DepositOrder 回填。
//   · bonus:发奖无干净的 post-commit 缝、且发放路径多;在**发放事务内**的单一 chokepoint 记录,
//     保证全路径覆盖不漏。事务内 emit 是一条平凡的 JSON 插入(payload 由已校验的局部量预先构好),
//     实际不会独立抛错,风险与该事务里已有的 GameRound/Posting 插入同量级。

// 版本已 per-type 化(#162),挂在 eventTypes.ts 注册表;此处不再有全局常量。

// 接受事务客户端或基础 prisma:bonus 传 tx(事务内),bet/deposit 传 prisma(commit 后)。
type Client = Prisma.TransactionClient | typeof prisma;

const s = (v: bigint) => v.toString();

// type 收窄到注册表联合(拼错即编译失败);payload 过注册表 schema(.strict())——
// helper 加了字段却忘了改 schema 会在这里抛,而不是把新字段静默剥掉存库。
// **校验不改写**:落库的是原 payload,schema 只做守门(zod parse 会剥未知键,不能用其返回值)。
// **fan-out(P4/ADR-23)**:事件行落库后,同一 client(=同一事务,若调用方传 tx)为每个
// **该收这条事件的**订阅者写一行 EventDispatch(pending) —— 批 dispatch 零游标的地基。零订阅者=零行。
// 「该收」由 `dispatchFanOutSpec.fanOutTargets` 判(事件类型 + 载荷 + 订阅者声明)。
// 返回 eventId 供 immediate 模式 post-commit 直调(调用方可忽略)。
/** 注册表 schema 守门。**单条 / 补发 / 批量三个出口共用这一个**(批量出口不许另写一份校验)。 */
function assertPayload(type: EventType, payload: Prisma.InputJsonValue): void {
  EVENT_TYPES[type].payload.parse(payload);
}

/** 批量出口的一条事件(见 `insertMany`)。没有访问标识:批量出口只给后台作业用,事件不属于任何一次访问。 */
interface BatchEvent { tenantId: string; userId: string | null; type: EventType; payload: Prisma.InputJsonValue }

/**
 * **批量出口**(战役「六合彩结算吞吐」T04 · PRD 2026-09-17 §3.3):与 `insert()` 同一条路,只是一次写一批 ——
 *   ① 逐条过注册表校验(`assertPayload`,与单条出口**同一个函数**);
 *   ② 一次 `createManyAndReturn` 落事件并取回 id;
 *   ③ 扇出按**取回的行自己的**类型与载荷调 `fanOutTargets`(与单条出口**同一个判定**),一次 `createMany` 写投递行。
 * ③ 不按下标把「第 i 条输入」对到「第 i 条返回」:RETURNING 的顺序 SQL 不保证,对错了就是把
 * 投递行挂到别的事件上。用返回行自己的载荷判定,顺序无关。
 * 事务语义同 `insert()`:调用方传 tx 就与 tx 同生共死。返回写入的事件行数。
 */
async function insertMany(client: Client, events: readonly BatchEvent[]): Promise<number> {
  if (events.length === 0) return 0;
  for (const e of events) assertPayload(e.type, e.payload);
  const rows = await client.analyticsEvent.createManyAndReturn({
    data: events.map((e) => ({
      tenantId: e.tenantId, userId: e.userId, type: e.type, version: EVENT_TYPES[e.type].version, payload: e.payload, visitId: null,
    })),
    select: { id: true, tenantId: true, type: true, payload: true },
  });
  ensurePromoSubscribers(); // fan-out 依赖注册表已就绪(见该函数注释)
  const subs = listSubscribers();
  const dispatch = rows.flatMap((r) => fanOutTargets(r.type, r.payload, subs)
    .map((sub) => ({ tenantId: r.tenantId, eventId: r.id, subscriber: sub.name })));
  if (dispatch.length > 0) {
    await client.eventDispatch.createMany({ data: dispatch, skipDuplicates: true });
  }
  return rows.length;
}

async function insert(
  client: Client, tenantId: string, userId: string | null, type: EventType,
  payload: Prisma.InputJsonValue, visitId?: string | null,
): Promise<{ id: string }> {
  assertPayload(type, payload);
  // **访问标识以注册表为准,不以调用方为准**(事件仓一期):没标 `visitScoped` 的型
  // 即使被传了值也落 null。判定收在这一处,是因为「这件事算不算发生在一次访问里」
  // 是**事件类型的属性**,不是调用点的自由 —— 放给调用点决定,迟早会有人给
  // 一个后台任务发出来的事件编一个访问 ID,而那条数据看起来完全正常。
  const visit = isVisitScoped(type) ? (visitId ?? null) : null;
  const ev = await client.analyticsEvent.create({
    data: { tenantId, userId, type, version: EVENT_TYPES[type].version, payload, visitId: visit },
    select: { id: true },
  });
  ensurePromoSubscribers(); // fan-out 依赖注册表已就绪(见该函数注释)
  // 按「事件类型 + 载荷 + 订阅者声明」扇出:彩票逐注事件只写给声明收的订阅者(PRD 2026-09-17 §3.2)。
  const subs = fanOutTargets(type, payload, listSubscribers());
  if (subs.length > 0) {
    await client.eventDispatch.createMany({
      data: subs.map((sub) => ({ tenantId, eventId: ev.id, subscriber: sub.name })),
      skipDuplicates: true,
    });
  }
  return ev;
}

/** #166 补漏专用:与 insert() 同一条路(注册表校验 + fan-out),仅两点不同:
 *  ①occurredAt 用**源行业务时间**(asOf,§3.3b⑤ —— 回填昨天的事件必须归昨天的窗口);
 *  ②payload 由补漏扫描器按源行构造(带 backfill:true 标记)。 */
export async function emitForBackfill(
  client: Client,
  p: { tenantId: string; userId: string | null; type: EventType; payload: Prisma.InputJsonValue; occurredAt: Date },
): Promise<{ id: string }> {
  assertPayload(p.type, p.payload);
  const ev = await client.analyticsEvent.create({
    data: { tenantId: p.tenantId, userId: p.userId, type: p.type, version: EVENT_TYPES[p.type].version, payload: p.payload, occurredAt: p.occurredAt },
    select: { id: true },
  });
  ensurePromoSubscribers();
  // 与 insert() 同一个判定。今天不补发彩票逐注事件,但声明与判定改了必须两处一起跟(守卫逐处钉着)。
  const subs = fanOutTargets(p.type, p.payload, listSubscribers());
  if (subs.length > 0) {
    await client.eventDispatch.createMany({
      data: subs.map((sub) => ({ tenantId: p.tenantId, eventId: ev.id, subscriber: sub.name })),
      skipDuplicates: true,
    });
  }
  return ev;
}

/** `bet.settled` 的入参。单条 `AnalyticsEvents.betSettled` 与批量 `betSettledMany` 共用。 */
export interface BetSettledInput {
  tenantId: string;
  userId: string;
  game: string; // 游戏 code
  kind: 'inhouse' | 'provider';
  currency: string;
  betCents: bigint;
  payoutCents: bigint;
  win: boolean;
  multiplier: number;
  result?: unknown; // 每游戏专属结构化结果(未来规则引擎/AI 按此匹配,如百家乐闲点/庄点)
  roundId?: string; // 源行 id(inhouse=GameRound.id;lottery 逐注=LotteryBet.id)—— #166 补漏谓词
}

/**
 * `bet.settled` 载荷的**唯一**构造处。单条与批量两个出口都调它 —— 各写一份字面量的形态是
 * 「引擎的事件带了新字段、彩票的没带」,两边单看都对(T04)。
 * 键与注册表 schema 的逐键核对在 `test/lotterySettleBatchWrite.test.ts`(原先由 `eventTypes.test.ts`
 * 解析 `insert(…, 'bet.settled', {字面量})` 覆盖;字面量搬到这里之后由那份测试接手,同一原理)。
 */
function betSettledPayload(p: BetSettledInput): Prisma.InputJsonValue {
  return {
    game: p.game,
    kind: p.kind,
    currency: p.currency,
    betCents: s(p.betCents),
    payoutCents: s(p.payoutCents),
    win: p.win,
    multiplier: p.multiplier,
    result: (p.result ?? null) as Prisma.InputJsonValue,
    ...(p.roundId ? { roundId: p.roundId } : {}),
  };
}

// 每个 type 的 payload 契约集中在这里,便于下游(画像/AI)对照,也便于将来做 schema 校验。
export const AnalyticsEvents = {
  // 一局下注结算(自研游戏)。三方(PP)游戏结构化事件待「游戏接入 SDK」定契约后补,
  // 因为 PP 不向我们交出游戏语义(闲点/庄点等)—— 见 docs/decisions.md 护栏 P1/P2。
  betSettled(client: Client, p: BetSettledInput) {
    return insert(client, p.tenantId, p.userId, 'bet.settled', betSettledPayload(p));
  },

  // 充值入账(加密确认到账 / 法币到账),金额已折 USD。
  depositCredited(
    client: Client,
    // orderId / depositIndex 自 v2 起**必填**(阶段 2a A2)—— 类型必填即调用点必须给,
    // 忘了给会在 tsc 就红,而不是运行时静默少一个字段。
    // `currency` 同理**必填**(批 3):它是玩家实际充进来的那种币(`DepositOrder.requestedCurrency`),
    // 三个入账点都拿得到。载荷 schema 里是 optional(存量事件没有),**类型这一侧必填**
    // 才能让漏传在 tsc 就红,而不是运行时静默少一个字段。
    // `depositIndexToday` 同理**必填**(批 1):它是「当天第几笔」,与 `depositIndex` 在
    // 同一处、同一把 advisory 锁内算定。载荷 schema 里是 optional(存量事件没有),
    // **类型这一侧必填**才能让三个入账点漏传在 tsc 就红 —— 漏了的形态是
    // 「每日首存加赠」对那条入账路径永远不发,而另外两条正常,零报错。
    p: { tenantId: string; userId: string; usdCents: bigint; method: 'crypto' | 'fiat'; network?: string | null; orderId: string; depositIndex: number; depositIndexToday: number; currency: string },
  ) {
    return insert(client, p.tenantId, p.userId, 'deposit.credited', {
      usdCents: s(p.usdCents),
      method: p.method,
      network: p.network ?? null,
      orderId: p.orderId,
      depositIndex: p.depositIndex,
      depositIndexToday: p.depositIndexToday,
      currency: p.currency,
    });
  },

  // 发放锁定奖金(充值奖励 / 手动 / 返现 / 里程碑)。
  bonusGranted(
    client: Client,
    p: { tenantId: string; userId: string; currency: string; amountCents: bigint; campaignId: string | null; sourceType: string },
  ) {
    return insert(client, p.tenantId, p.userId, 'bonus.granted', {
      currency: p.currency,
      amountCents: s(p.amountCents),
      campaignId: p.campaignId,
      sourceType: p.sourceType,
    });
  },

  // VIP 升级(经验值跨门槛)。喂画像/精准营销:等级跃迁是高价值行为信号。
  vipLevelUp(client: Client, p: { tenantId: string; userId: string; level: number; xpCents: bigint }) {
    return insert(client, p.tenantId, p.userId, 'vip.levelup', {
      level: p.level,
      xpCents: s(p.xpCents),
    });
  },

  // 打码返水计提(实时逐笔 / 日结逐日)。喂画像:返水规模是价值与活跃的直接信号。
  // 领取制(PRD 2026-07-13)后本事件是玩家返水明细的唯一数据源:必须在计提事务内 emit
  // (传 tx client)保证明细与可领取原子一致。groupName/dateKey 为向后兼容新增字段
  // (老事件缺失 → 展示层 labelOf / occurredAt 回退),不 bump 版本。
  rebateSettled(client: Client, p: { tenantId: string; userId: string; groupKey: string; groupName: string; mode: string; turnoverCents: bigint; rebateCents: bigint; rateBps: number; dateKey?: string; gameCode?: string }) {
    return insert(client, p.tenantId, p.userId, 'rebate.settled', {
      groupKey: p.groupKey,
      groupName: p.groupName,
      mode: p.mode,
      turnoverCents: s(p.turnoverCents),
      rebateCents: s(p.rebateCents),
      rateBps: p.rateBps,
      ...(p.dateKey ? { dateKey: p.dateKey } : {}),
      // 实时那一路记下游戏编码(2026-09-11):返水明细实时行写游戏名。日结一行是整天合计,不记。
      ...(p.gameCode ? { gameCode: p.gameCode } : {}),
    });
  },

  // VIP 礼金发放(升级/周/月/生日)。喂画像:礼金领取与打码转化是留存与价值信号。
  // 统一发放事件(L1 原语内 emit,与发放同事务)。PRD 2026-07-19-promo-engine §1 症状 5:
  // 此前「是否留痕」取决于走哪条代码路径(BONUS 路径有、CASH 路径没有、签到/返佣全程没有),
  // 报表/风控/LTV 归因因此出现按内部实现分支切开的黑洞。改由原语统一发,使「发钱必留痕」
  // 成为结构性保证而非各子系统的自觉。既有的 bonusGranted/vipRewardGranted 保留不动
  // (它们带各自领域字段),本事件是跨原语的统一口径。
  rewardGranted(client: Client, p: {
    tenantId: string; userId: string; primitive: string; sourceType: string;
    amountCents: bigint; currency: string; grantId: string;
    budgetKind: string; ruleId?: string | null;
  }) {
    return insert(client, p.tenantId, p.userId, 'reward.granted', {
      primitive: p.primitive, sourceType: p.sourceType, amountCents: s(p.amountCents),
      currency: p.currency, grantId: p.grantId, budgetKind: p.budgetKind, ruleId: p.ruleId ?? null,
    });
  },

  /** 奖金生命周期**后半段**(PRD §3.3a:L1 只管发放入口,后半段留在 bonus.ts,但事件要发全)。
   *  没有这三条,事件流只有"发了多少"、没有"最终兑付了多少" —— 活动 ROI 只能靠扫
   *  BonusGrant 表反推,而阶段 1 的 L2 订阅者拿不到兑付信号。
   *  `convertedCents` 是真金到手额,`forfeitedCents` 是没收额(超 maxConvert 的部分 + 过期/撤销全额)。 */
  bonusResolved(client: Client, p: {
    tenantId: string; userId: string; currency: string; grantId: string;
    status: 'COMPLETED' | 'EXPIRED' | 'CANCELLED';
    amountCents: bigint; convertedCents: bigint; forfeitedCents: bigint;
    campaignId: string | null; sourceType: string | null;
  }) {
    return insert(client, p.tenantId, p.userId, 'bonus.resolved', {
      grantId: p.grantId, status: p.status, currency: p.currency,
      amountCents: s(p.amountCents), convertedCents: s(p.convertedCents), forfeitedCents: s(p.forfeitedCents),
      campaignId: p.campaignId, sourceType: p.sourceType,
    });
  },

  vipRewardGranted(client: Client, p: { tenantId: string; userId: string; type: string; periodKey: string; tierLevel: number; amountCents: bigint; wagered: boolean }) {
    return insert(client, p.tenantId, p.userId, 'vip.reward.granted', {
      rewardType: p.type,
      periodKey: p.periodKey,
      tierLevel: p.tierLevel,
      amountCents: s(p.amountCents),
      wagered: p.wagered,
    });
  },

  /** 三方下注回调(#164 契约:每 BET 回调恰好 1 条,钱包 bet 事务内)。txRef 是返水锚推导字段。
   *  `provider` 可选(2026-07-25 加第二家):缺省 = pragmatic(存量事件不重写),订阅者据此选锚前缀。 */
  betPlaced(client: Client, p: { tenantId: string; userId: string; game: string; txRef: string; roundRef: string | null; betCents: bigint; currency: string; provider?: string }) {
    return insert(client, p.tenantId, p.userId, 'bet.placed', {
      kind: 'provider', game: p.game, txRef: p.txRef, roundRef: p.roundRef, betCents: s(p.betCents), currency: p.currency,
      ...(p.provider ? { provider: p.provider } : {}),
    });
  },

  /** 三方整局结算(#164 契约:每带 roundRef 的 WIN 回调 1 条,每 round ≥1 条,订阅者按 roundId 去重)。
   *  cryptogame 的 roundRef 是复合键 `{gameCode}:{roundId}`(对方场次号跨游戏可撞,见 PRD §3.5)。
   *  **2026-09-15,T06:`provider` 改必填**——三条发射路径(实时/补漏/补计)统一经
   *  `providerRoundSettled.emitProviderRoundSettled` 出口调用本函数,不会再缺这个字段;
   *  这里不再是本类型事件的直接调用点(该出口内部改走 `emitForBackfill` 以支持历史 `occurredAt`),
   *  签名保留是为了向后兼容任何仍在用它的调用方(目前无)。 */
  roundSettled(client: Client, p: { tenantId: string; userId: string; game: string; roundRef: string; txRef: string; betTotalCents: bigint; winTotalCents: bigint; currency: string; provider: string; source?: 'realtime' | 'backfill' | 'lossAccrual' }) {
    return insert(client, p.tenantId, p.userId, 'round.settled', {
      kind: 'provider', game: p.game, roundRef: p.roundRef, txRef: p.txRef,
      betTotalCents: s(p.betTotalCents), winTotalCents: s(p.winTotalCents), currency: p.currency,
      provider: p.provider,
      ...(p.source ? { source: p.source } : {}),
    });
  },

  /** 六合彩整期结算(#164 契约:每期恰好 1 条 —— 挂在 SETTLING→SETTLED 单赢家抢占事务内)。租户级,无 userId。 */
  lotterySettled(client: Client, p: { tenantId: string; lotteryCode: string; drawId: string; betCount: number; betCents: bigint; payoutCents: bigint }) {
    return insert(client, p.tenantId, null, 'lottery.settled', {
      lotteryCode: p.lotteryCode, drawId: p.drawId, betCount: p.betCount, betCents: s(p.betCents), payoutCents: s(p.payoutCents),
    });
  },

  /** 预算拦截告警。**userId 为 null**(租户级信号)。调用方(rewardBudget.reportBlocked)
   *  必须用 base client + 不 await + .catch —— 专为熬过发放事务回滚的旁路写入;
   *  注册表里 neverTrigger 锁死,永不作触发源。此前是裸 prisma.analyticsEvent.create,
   *  绕开注册表 —— 收编进来后 type/payload 同样受校验。 */
  // ── 行为埋点 5 型(地基批 3)。全部 telemetry + neverTrigger,调用方一律 .catch 吞 ──
  userLogin(client: Client, p: { tenantId: string; userId: string; twoFactor: boolean; visitId?: string | null }) {
    return insert(client, p.tenantId, p.userId, 'user.login', { twoFactor: p.twoFactor }, p.visitId);
  },
  gameLaunched(client: Client, p: { tenantId: string; userId: string; game: string; kind: 'inhouse' | 'provider' }) {
    return insert(client, p.tenantId, p.userId, 'game.launched', { game: p.game, kind: p.kind });
  },
  /** 打开游戏失败(2026-09-05 task-03)。`reason` 必须是 `launchFailureReason(e)` 算出的类别,
   *  调用方不许把 `e.message` 塞进来 —— 原文可能带对方地址。 */
  gameLaunchFailed(client: Client, p: { tenantId: string; userId: string; game: string; kind: 'inhouse' | 'provider'; reason: LaunchFailureReason }) {
    return insert(client, p.tenantId, p.userId, 'game.launch_failed', { game: p.game, kind: p.kind, reason: p.reason });
  },
  /** 充值发起。**不是**资金事实(资金事实看 DepositOrder / Transaction),只记意图时点。 */
  depositInitiated(client: Client, p: { tenantId: string; userId: string; method: 'FIAT' | 'CRYPTO'; network: string | null; currency: string | null; visitId?: string | null }) {
    return insert(client, p.tenantId, p.userId, 'deposit.initiated', { method: p.method, network: p.network, currency: p.currency }, p.visitId);
  },

  withdrawRequested(client: Client, p: { tenantId: string; userId: string; usdCents: bigint; network: string | null; visitId?: string | null }) {
    return insert(client, p.tenantId, p.userId, 'withdraw.requested', { usdCents: s(p.usdCents), network: p.network }, p.visitId);
  },
  pageViewed(client: Client, p: { tenantId: string; userId: string; path: string; visitId?: string | null }) {
    return insert(client, p.tenantId, p.userId, 'page.viewed', { path: p.path }, p.visitId);
  },
  sessionHeartbeat(client: Client, p: { tenantId: string; userId: string; visitId?: string | null }) {
    return insert(client, p.tenantId, p.userId, 'session.heartbeat', {}, p.visitId);
  },

  // ── 补漏 3 型(2026-08-02 小补)。同为 telemetry + neverTrigger,调用方一律 .catch 吞 ──
  userRegistered(client: Client, p: {
    tenantId: string; userId: string; referred: boolean;
    referredVia?: 'code' | 'lastTouch'; visitId?: string | null;
  }) {
    return insert(client, p.tenantId, p.userId, 'user.registered',
      { referred: p.referred, ...(p.referredVia ? { referredVia: p.referredVia } : {}) }, p.visitId);
  },
  userLogout(client: Client, p: { tenantId: string; userId: string; visitId?: string | null }) {
    return insert(client, p.tenantId, p.userId, 'user.logout', {}, p.visitId);
  },
  /** 绑定收款地址(2026-09-19,积木台批 4)。**调用方一律 post-commit + `.catch` 吞** ——
   *  绑定地址是资金动作,埋点写失败不能把它带崩(与 `withdrawResolved` 同一条口径)。
   *  **只带行 id 与家族,不带地址原文**(见 `eventTypes` 那一型的说明)。 */
  walletBound(client: Client, p: {
    tenantId: string; userId: string; addressId: string; family: 'EVM' | 'TRON'; visitId?: string | null;
  }) {
    return insert(client, p.tenantId, p.userId, 'wallet.bound', { addressId: p.addressId, family: p.family }, p.visitId);
  },
  // ── 密码找回 2 型(2026-08-05)。同为 telemetry + neverTrigger,调用方一律 .catch 吞 ──
  // **只带 via,不带邮箱/用户名** —— 见 eventTypes 那两型的说明。
  passwordResetRequested(client: Client, p: {
    tenantId: string; userId: string; via: 'email' | 'totp' | 'paymentPin' | 'agent';
  }) {
    return insert(client, p.tenantId, p.userId, 'password.reset.requested', { via: p.via });
  },
  passwordResetCompleted(client: Client, p: {
    tenantId: string; userId: string; via: 'email' | 'totp' | 'paymentPin' | 'agent';
  }) {
    return insert(client, p.tenantId, p.userId, 'password.reset.completed', { via: p.via });
  },
  /** 提现单的后续结局。**四个收口点各调一次**(放行/驳回/到账/失败),
   *  一律在事务外调用 —— 埋点写失败不能把一笔真钱操作带崩。 */
  withdrawResolved(client: Client, p: {
    tenantId: string; userId: string;
    outcome: 'APPROVED' | 'REJECTED' | 'PAID' | 'FAILED';
    usdCents: bigint; network: string | null;
  }) {
    return insert(client, p.tenantId, p.userId, 'withdraw.resolved', {
      outcome: p.outcome, usdCents: s(p.usdCents), network: p.network,
    });
  },

  rewardBudgetBlocked(client: Client, p: { tenantId: string; budgetKind: string; budgetKey: string; amountCents: bigint; currency: string }) {
    return insert(client, p.tenantId, null, 'reward.budget.blocked', {
      budgetKind: p.budgetKind, budgetKey: p.budgetKey, amountCents: s(p.amountCents), currency: p.currency,
    });
  },

  /**
   * 按身份限领拦下了一次发放(批 1,2026-09-18)。
   *
   * **事务外 + base client**(同 `reward.budget.blocked`):留痕必须熬得过发放事务的回滚 ——
   * 锁内复检判出「已达上限」时那个事务会 return null,而这条痕迹正是要留下来的那一半。
   * **userId 给值**(与 budget.blocked 不同):运营要能按玩家查「他为什么领不到」。
   */
  promoIdentityBlocked(client: Client, p: {
    tenantId: string; userId: string; ruleId: string;
    signals: readonly string[]; linkedCount: number; priorGrants: number; perUserMax: number;
  }) {
    return insert(client, p.tenantId, p.userId, 'promo.identity.blocked', {
      ruleId: p.ruleId, signals: [...p.signals], linkedCount: p.linkedCount,
      priorGrants: p.priorGrants, perUserMax: p.perUserMax,
    });
  },

  /** 一次「这一注不算数了」的冲正里,没撤成 / 追不回的部分(2026-09-04 盘点 #1)。
   *  **事务外 + base client**(同 `reward.budget.blocked`):留痕必须熬得过调用方事务的回滚 ——
   *  回滚掉的那一次冲正恰恰是最需要有人看见的一次。 */
  roundReversalAnomaly(client: Client, p: {
    tenantId: string; source: string; effectFailures: number; firstError: string | null;
    rebateLegacySkipped: number; rebateLateAfterDailySettle: number; referralLateAfterDailySettle: number;
  }) {
    return insert(client, p.tenantId, null, 'reversal.anomaly', {
      source: p.source, effectFailures: p.effectFailures, firstError: p.firstError,
      rebateLegacySkipped: p.rebateLegacySkipped, rebateLateAfterDailySettle: p.rebateLateAfterDailySettle,
      referralLateAfterDailySettle: p.referralLateAfterDailySettle,
    });
  },

  /** L3 执行器单事件异常计数(审查 P1-9)。**userId 为 null**(租户级信号)。
   *  由 promo-executor handler 用 base client + 不 await + .catch 发 —— summary 此前
   *  是 handler 里的局部对象、用完即弃,于是 budgetUnconfigured(=静默停发)这类信号
   *  在线上完全看不见。收编进注册表后 type/payload 受校验,neverTrigger 锁死不作触发源。 */
  promoExecAnomaly(client: Client, p: { tenantId: string; budgetUnconfigured: number; triggerMismatch: number; rejected: number; invalidRules: number; riskBlocked: number; nonUsdSkipped?: number; optInMissing?: number }) {
    return insert(client, p.tenantId, null, 'promo.exec.anomaly', {
      budgetUnconfigured: p.budgetUnconfigured, triggerMismatch: p.triggerMismatch,
      rejected: p.rejected, invalidRules: p.invalidRules, riskBlocked: p.riskBlocked,
      ...(p.nonUsdSkipped ? { nonUsdSkipped: p.nonUsdSkipped } : {}),
      ...(p.optInMissing ? { optInMissing: p.optInMissing } : {}),
    });
  },
};

/**
 * `bet.settled` 的**批量**出口(六合彩结算批用,T04)。与 `AnalyticsEvents.betSettled` 同一个载荷构造、
 * 同一个注册表校验、同一个扇出判定;只是整批一次写入。**必须传事务客户端**:`bet.settled` 声明
 * `emittedInTx`(与结算同生共死),`test/lotterySettleBatchWrite.test.ts` 钉着调用点传的是 `tx`。
 * 不挂在 `AnalyticsEvents` 对象上:那张表是「helper → 单条 insert」的注册映射(`eventTypes.test.ts` 接线锁按它解析)。
 */
export function betSettledMany(client: Prisma.TransactionClient, list: readonly BetSettledInput[]): Promise<number> {
  return insertMany(client, list.map((p) => ({ tenantId: p.tenantId, userId: p.userId, type: 'bet.settled' as const, payload: betSettledPayload(p) })));
}
