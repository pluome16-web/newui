import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { ELITEHUBZ_PROVIDER } from './providerGames';
import { ehDateKeyUtc } from '@/integrations/elitehubz/betdata';
import {
  ehExpectedBetTxRefCandidates, ehPickExpectedBetTxRef, ehOurRoundKey, ehTheirRoundKey,
} from './elitehubzReconcileSpec';
import {
  reconcileDay, redCount,
  type OurRound, type TheirRound, type ReconcileResult, type ReconcileEntry,
} from './providerReconcile';

// EliteHubz 逐笔勾对的 **IO 层**(T13,PRD §3.7 B2)。判定在 `providerReconcile.ts`(纯层)。
//
// 本文件只做三件事:**取两份账 → 喂判定层 → 把结论写回当日 `ProviderDailyStatement`**。
// 它是这一家的接线处,所以「怎么拼键、怎么还原交易号、用哪把尺子归日」这三条口径写在这里。
//
// ── ① 交易号:必须**拼**出来再比,不能等值比 ──────────────────────────────
// 第二份账里 `ProviderBetOrder.betTxnId` 存的是对方的**原始**交易号(如 `tx-abc`),
// 而我方 `ProviderTransaction.txRef` 是**拼过的超集**:`{厂商码}:{局号}:{交易号}:{Type}`
// (`elitehubz/wallet.ts` 的 `ehTxRef`,幂等锚口径,不可逆)。
// 直接 `betTxnId === txRef` 会得到**全部对不上**,而它不会报错 —— 表现是「勾对说两张表连不起来」。
// 2026-09-15(T07 · 契约对照 K-02):BetNSettle(Type 19)的下注行锚末段是 19 不是 1,而第二份账不存交易类型 ——
// 所以推算给**两个候选**,按我方这一局真落了哪一个挑(`ehPickExpectedBetTxRef`);都没落回普通下注那一种,
// 普通下注局的推算与改动前逐字一致。候选口径在纯层,这里只把我方这一局的下注锚递过去。
//
// ── ② 局键:经 `providerCapabilities` 算,不手拼 ───────────────────────────
// EliteHubz 的局号唯一性范围对方未答,按**会撞号**处理(`compositeRoundRef: true`),
// 所以局键是 `{游戏码}:{局号}`。两边的游戏码形态不同:我方存平台码 `eh:JILI_X`,
// 对方给的是裸码 `JILI_X` —— 用 `gameExtOf` 削掉前缀,**别在这里写死 `slice(3)`**。
//
// ── ③ 归日:与拉取落库**同一把尺子**(`ehDateKeyUtc`,GMT+0 自然日,P-11)────
// 我方 `ProviderTransaction` 上**没有**对方的结算时刻(`roundSettleTime` 只有 cryptogame 下发),
// 我方手上只有落库时刻。所以归日一律以**对方那一局的 SettleDate** 为准,
// 只有对方那边根本没有这一局时才退回用我方落库时刻(判定在纯层的 `resolveDay`)。
// 绝不能两边各算一次日界:差 8 小时会让每天首尾两批注单永远对不上,而金额侧完全正常、
// 没有任何报错(2026-08-07 撞过同形)。**这里绝不许用 `cryptogameSettlement.settleDateOf`** ——
// 那把尺子是 UTC+8,是 cryptogame 的口径。
//
// ── ④ 为什么要回看几天,而不是只对昨天 ─────────────────────────────────────
// 拉取只拉前一日,而**在途局是常态**(拉的时候对方还没结的局,见 `elitehubzOrders.ts` 文件头)。
// 那种局在昨天的勾对里会落成「我方有对方没有」;等它真结清、进了后天那一轮的拉取之后,
// 它的归日会跟着对方挪到结清那天 —— 但**只有再对一次昨天才会自愈**。
// 不回看的话,每一天都会永久停在 `DIFF` 上,而一页里有一行永远红的,整页就没人看了。

/** 回看天数。3 = 「昨天在途 → 后天拉到 → 再对一次昨天」这条自愈链的最短长度。 */
export const EH_RECONCILE_LOOKBACK_DAYS = 3;

/** 每天写进 `raw` 的差异条数上限。超出只留计数(**不静默丢弃**:`truncated` 说得出丢了几条)。 */
export const EH_RECONCILE_EVIDENCE_CAP = 200;

const dayStart = (day: string) => new Date(`${day}T00:00:00.000Z`);
const shiftDay = (day: string, delta: number) => ehDateKeyUtc(new Date(dayStart(day).getTime() + delta * 86_400_000));

/**
 * 我方当日(± 边界)的三方流水 → 按局聚合。
 *
 * **按供应商侧的键取数,不带租户条件**:一天的流水里混着全部租户的局,先按租户切就
 * 对不成账(对账的对象是「这一家供应商这一天的全部账」)。已登记 `crossTenantSweeps.ts`。
 * 租户与玩家从**我方自己的行**上带出来(不信对方传来的任何标识)。
 */
async function ourRoundsInWindow(fromDay: string, toDayExclusive: string): Promise<OurRound[]> {
  const rows = await prisma.providerTransaction.findMany({
    where: {
      provider: ELITEHUBZ_PROVIDER,
      createdAt: { gte: dayStart(fromDay), lt: dayStart(toDayExclusive) },
    },
    select: {
      txRef: true, roundRef: true, gameCode: true, type: true,
      amount: true, tenantId: true, userId: true, createdAt: true,
    },
  });

  const byKey = new Map<string, OurRound>();
  for (const r of rows) {
    // 局号缺席时退回用 `txRef` 当局号 —— 这样这一行仍然进得了勾对(会落成 `oursOnly`),
    // 而不是被悄悄丢掉。静默丢弃是最坏形态:那笔钱在我方账上,却谁也不知道它没被核过。
    const raw = r.roundRef ?? r.txRef;
    const key = ehOurRoundKey(r.gameCode, raw);
    let round = byKey.get(key);
    if (!round) {
      round = {
        key, looseKey: raw, roundRef: raw, gameCode: r.gameCode,
        tenantId: r.tenantId, userId: r.userId,
        betCents: 0n, payoutCents: 0n, betTxRefs: [], otherLegs: [],
        firstSeenAt: r.createdAt,
      };
      byKey.set(key, round);
    }
    if (r.createdAt < round.firstSeenAt) round.firstSeenAt = r.createdAt;
    if (r.type === 'BET') {
      round.betCents += r.amount;
      round.betTxRefs.push(r.txRef);
    } else if (r.type === 'WIN') {
      round.payoutCents += r.amount;
    } else {
      // 退款族(REFUND / CREDIT,T06 在做)与将来任何新类型。
      // **绝不猜方向**:退本金与收回派彩是相反的两件事,猜错的后果是把一局
      // 错判成 `matched` —— 绿灯骗人,没有任何信号让人去查。带这类腿的局照样参与勾对,
      // 但会被标出来,勾对结果对它不作数(降级判据会说这件事)。
      round.otherLegs.push({ txRef: r.txRef, type: r.type, amountCents: r.amount });
    }
  }
  return [...byKey.values()];
}

/**
 * 对方那几天的注单(第二份账)。**同样按供应商侧的键取数,不带租户条件** —— 理由同上,
 * 已登记 `crossTenantSweeps.ts`。
 */
async function theirRoundsInWindow(
  fromDay: string, toDayInclusive: string,
  /** 我方各局(按局键)实际落的下注锚 —— 推算候选里挑哪一个靠它。 */
  ourBetTxRefsByKey: ReadonlyMap<string, readonly string[]>,
): Promise<TheirRound[]> {
  const rows = await prisma.providerBetOrder.findMany({
    where: {
      provider: ELITEHUBZ_PROVIDER,
      settleDate: { gte: dayStart(fromDay), lte: dayStart(toDayInclusive) },
    },
    select: {
      orderId: true, gameCode: true, betTxnId: true, betAmount: true,
      payout: true, settleDate: true, result: true,
    },
  });
  return rows.map((r) => {
    const key = ehTheirRoundKey(r.gameCode, r.orderId);
    return {
      key,
      looseKey: r.orderId,
      orderId: r.orderId,
      gameCode: r.gameCode,
      betCents: r.betAmount,
      payoutCents: r.payout,
      expectedBetTxRef: ehPickExpectedBetTxRef(
        ehExpectedBetTxRefCandidates(r.gameCode, r.orderId, r.betTxnId),
        ourBetTxRefsByKey.get(key) ?? [],
      ),
      settleDate: r.settleDate,
      result: r.result,
    };
  });
}

/** 写进 `raw.reconcile` 的证据链。金额一律字符串(BigInt 不能进 JSON)。 */
interface EvidenceEntry {
  cls: string; key: string; gameCode: string | null; roundRef: string | null; orderId: string | null;
  tenantId: string | null; userId: string | null;
  ours: { bet: string; payout: string } | null;
  theirs: { bet: string; payout: string; result: string | null } | null;
  txAnchor: string; keyRelaxed: boolean; hasOtherLegs: boolean; theirsZeroAmount: boolean;
}

const evidenceOf = (e: ReconcileEntry): EvidenceEntry => ({
  cls: e.cls, key: e.key, gameCode: e.gameCode, roundRef: e.roundRef, orderId: e.orderId,
  tenantId: e.tenantId, userId: e.userId,
  ours: e.ours ? { bet: e.ours.betCents.toString(), payout: e.ours.payoutCents.toString() } : null,
  theirs: e.theirs
    ? { bet: e.theirs.betCents.toString(), payout: e.theirs.payoutCents.toString(), result: e.theirs.result }
    : null,
  txAnchor: e.txAnchor, keyRelaxed: e.keyRelaxed, hasOtherLegs: e.hasOtherLegs,
  theirsZeroAmount: e.theirsZeroAmount,
});

export interface EhDayReconcile {
  day: string;
  diffFlag: ReconcileResult['diffFlag'];
  counts: ReconcileResult['counts'];
  /** 🔴 条数(`theirsOnly + amountDiff`)—— 服务状况页只看它 */
  red: number;
  /** 这一天到底拉到对方单没有 */
  theirPulled: boolean;
}

/**
 * 对一天。**取数窗口比这一天宽两天**:一局的归日由对方那一局的 SettleDate 决定,
 * 所以哪怕它落在日界另一侧、或者对方把它归到了别的天,也得先能查到它 ——
 * 只取本日窗口的话,那种局会被算进本日,变成一条假的「我方有对方没有」。
 */
export async function reconcileEhDay(day: string, opts: { pulledDay?: string | null } = {}): Promise<EhDayReconcile> {
  // 先取我方:对方那一侧的下注锚推算要看我方这一局实际落的是哪一种锚(BetNSettle 与普通下注 Type 段不同)。
  const ours = await ourRoundsInWindow(shiftDay(day, -2), shiftDay(day, +2));
  const theirs = await theirRoundsInWindow(
    shiftDay(day, -2), shiftDay(day, +2), new Map(ours.map((o) => [o.key, o.betTxRefs])),
  );

  // 「这一天到底拉到对方单没有」。
  // · 这一轮刚成功拉过它 → 拉到了(哪怕对方那天一局都没有 —— 那是真的没有,不是没核过);
  // · 库里有它那天的注单 → 以前拉到过。
  // 两者都不成立 → `UNCHECKED`,**绝不 CLEAN**:两边都是 0 时,「对方那天没有交易」与
  // 「我方根本没去拉」在数据上长得一模一样,而后者落绿灯是骗人的(schema 注释明写)。
  const theirsThisDay = theirs.filter((t) => ehDateKeyUtc(t.settleDate) === day);
  const stmt = await prisma.providerDailyStatement.findUnique({
    where: { provider_settleDate: { provider: ELITEHUBZ_PROVIDER, settleDate: day } },
    select: { pulledAt: true, raw: true },
  });
  const justPulled = opts.pulledDay === day;
  const theirPulled = justPulled || stmt?.pulledAt != null || theirsThisDay.length > 0;

  const result = reconcileDay({
    provider: ELITEHUBZ_PROVIDER, day,
    ourRounds: ours, theirRounds: theirs, theirPulled,
    dayKeyOf: ehDateKeyUtc,
  });

  const shown = result.entries.slice(0, EH_RECONCILE_EVIDENCE_CAP);
  const evidence = {
    at: new Date().toISOString(),
    diffFlag: result.diffFlag,
    counts: result.counts,
    oursTotals: {
      bet: result.oursTotals.betCents.toString(), payout: result.oursTotals.payoutCents.toString(),
    },
    theirsTotals: {
      bet: result.theirsTotals.betCents.toString(), payout: result.theirsTotals.payoutCents.toString(),
    },
    entries: shown.map(evidenceOf),
    truncated: result.entries.length - shown.length,
  };

  // `raw` 是整包 jsonb,而 T14 会往同一行写对方单存档 —— 读改写要在锁内,
  // 否则同一顶层键内部互相覆盖(与 `Tenant.config` 同一条教训)。
  await prisma.$transaction(async (tx) => {
    await tx.providerDailyStatement.upsert({
      where: { provider_settleDate: { provider: ELITEHUBZ_PROVIDER, settleDate: day } },
      create: { provider: ELITEHUBZ_PROVIDER, settleDate: day },
      update: {},
    });
    const locked = await tx.$queryRaw<{ raw: unknown }[]>`
      SELECT raw FROM "ProviderDailyStatement"
      WHERE provider = ${ELITEHUBZ_PROVIDER} AND "settleDate" = ${day} FOR UPDATE`;
    const prev = (locked[0]?.raw ?? {}) as Prisma.JsonObject;
    await tx.providerDailyStatement.update({
      where: { provider_settleDate: { provider: ELITEHUBZ_PROVIDER, settleDate: day } },
      data: {
        diffFlag: result.diffFlag,
        // 金额已全部转成字符串(BigInt 不能进 JSON),这里只是把具名类型喂给 Prisma 的 Json 入参
        raw: { ...prev, reconcile: evidence } as unknown as Prisma.InputJsonValue,
        ...(justPulled ? { pulledAt: new Date() } : {}),
      },
    });
  });

  return { day, diffFlag: result.diffFlag, counts: result.counts, red: redCount(result.counts), theirPulled };
}

export interface EhReconcileSummary {
  days: EhDayReconcile[];
  /** 🔴 合计(对方有我方没有 + 金额不等)。**降级判据只看这个** */
  red: number;
  theirsOnly: number;
  amountDiff: number;
  /** 🟡:我方有对方没有。**不上告警面** —— 在途局是常态,报了这一行会永远黄着 */
  oursOnly: number;
  /** 两边都有、但交易号锚点连不上的局(这一局是靠局号对上的) */
  txAnchorMismatch: number;
  /** 带退款族腿、勾对结果不作数的局 */
  otherLegs: number;
  /** 对方账上金额全 0 的孤儿局(今天 = 促销赠额,见 `ReconcileEntry.theirsZeroAmount`) */
  theirsZeroAmount: number;
  diffDays: number;
  uncheckedDays: number;
  lookbackDays: number;
}

/**
 * 调度里的那一步:把**最近 `EH_RECONCILE_LOOKBACK_DAYS` 天**逐日对一遍。
 * `pulledDay` = 这一轮刚成功拉过的那一天(拉挂了就传 null —— 那天于是落 `UNCHECKED`,不是绿灯)。
 */
export async function runEhReconcile(
  now = new Date(), opts: { pulledDay?: string | null } = {},
): Promise<EhReconcileSummary> {
  const yesterday = ehDateKeyUtc(new Date(now.getTime() - 86_400_000));
  const days: EhDayReconcile[] = [];
  for (let i = EH_RECONCILE_LOOKBACK_DAYS - 1; i >= 0; i--) {
    days.push(await reconcileEhDay(shiftDay(yesterday, -i), { pulledDay: opts.pulledDay ?? null }));
  }
  const sum = (pick: (d: EhDayReconcile) => number) => days.reduce((s, d) => s + pick(d), 0);
  return {
    days,
    red: sum((d) => d.red),
    theirsOnly: sum((d) => d.counts.theirsOnly),
    amountDiff: sum((d) => d.counts.amountDiff),
    oursOnly: sum((d) => d.counts.oursOnly),
    txAnchorMismatch: sum((d) => d.counts.txAnchorMismatch),
    otherLegs: sum((d) => d.counts.otherLegs),
    theirsZeroAmount: sum((d) => d.counts.theirsZeroAmount),
    diffDays: days.filter((d) => d.diffFlag === 'DIFF').length,
    uncheckedDays: days.filter((d) => d.diffFlag === 'UNCHECKED').length,
    lookbackDays: EH_RECONCILE_LOOKBACK_DAYS,
  };
}
