import 'server-only';
import { prisma } from './prisma';
import { ACCOUNT_CURRENCY } from './money';
import { getOrCreateAccount, postJournal } from './ledger';
import { vipXpDelta } from './vipXp';
import { tenantById, tenantTzOffsetMin, DEFAULT_TZ_OFFSET_MIN } from './tenant';
import { raiseBonusLeakFlag } from './risk';
import { rebateDateKey } from './rebate';
import { venueOfGame } from './venues';
import { providerRoundAnchor, eventRoundRef, gameExtOf, providerRoundKey } from './providerCapabilities';
import { reverseRoundEffects, noteReversalAnomaly, type ReversalOutcome } from './roundReversal';
import { providerLimitsFor } from './providerLimits';
import { DomainError } from './domainError';
import { ensureRoundNo } from './roundNo';
import { reportTzOf } from './reportTz';
// 作废的审计与退款**同事务**(T19):写不进去退款回滚。
import { writeAudit } from './audit';
import {
  foldPendingRounds, foldVoidedThenTouched, pendingCutoff, pendingWindowFrom, voidTxRef,
  pendingTableRounds, retiredProviderVoidRefusal,
  PENDING_LIST_CAP, PENDING_ROW_CAP, PENDING_WINDOW_DAYS,
  type PendingTxnLike,
} from './pendingRoundsSpec';

/**
 * **悬单**(玩家的钱被扣了、局却一直没有下文)的取数层 + 人工作废动作。
 *
 * PRD `docs/prd/2026-09-05-elitehubz-production-readiness.md` §3.4。判定全在
 * `pendingRoundsSpec.ts`(纯层,喂数据跑得出来);这里只负责取数、锁行、记账、留痕。
 *
 * ## 三条边界
 *
 * ① **只读那一半不动任何东西。** 报表是平台侧的商务视角(哪一家欠着玩家的钱),
 *    与租户后台无关 —— 接口层用 `isPlatform` 兜,菜单只挂平台侧。
 * ② **写那一半不另起一套记账。** 作废走的是 T06 已经建好的退款族形状:
 *    一张 `ADJUSTMENT` 凭证(HOUSE → USER)+ 每笔下注一行 `REFUND` +
 *    四样副作用经**唯一冲正入口** `reverseRoundEffects`。
 *    **不传 `allowNegative`** —— 退的是玩家自己押出去的本金,只会让余额上升。
 * ③ **不做超时自动作废**(PO 拍板 P-4)。这个文件里没有任何 sweep,也不该有:
 *    「对方那边到底成没成局」我方答不上来,自动退款会与对方的补推双付。
 *
 * ## 规模天花板(明写,别当它无限)
 *
 * 判定要按局折叠,而折叠键是 `providerRoundKey`(纯函数),SQL 里没有它 ——
 * 所以这条路子是「把窗口内的流水搬进内存再折叠」,窗口 `PENDING_WINDOW_DAYS` 天、
 * 单租户行数上限 `PENDING_ROW_CAP`。逐租户各查一次(每条带 `tenantId`,走
 * `@@index([tenantId, createdAt])`),平台视图把结果并起来。
 * **越上限时说「超出扫描上限、本次不出数」,不给半截数** —— 半截的悬单表会让运营
 * 以为剩下的都结清了。到那一天的处置是缩窗口或把折叠下推进 SQL(那时要先回答
 * 「局键在 SQL 里怎么保持单源」),现在不做。
 */

export interface PendingRoundView {
  key: string;
  provider: string;
  tenantId: string;
  tenantName: string;
  userId: string;
  username: string;
  gameCode: string | null;
  gameName: string | null;
  /** 对方局号(可能为 null)。界面回传它给作废接口 —— 与 `txRef` 分开,别混成一个串。 */
  roundRef: string | null;
  /** 这一局第一笔下注的单号。`roundRef` 为 null 时,行键就是按它拼的。 */
  txRef: string;
  roundId: string;
  /** 分,字符串(BigInt 安全序列化)。 */
  betCents: string;
  betCount: number;
  firstBetAt: string;
  pendingHours: number;
}

export interface VoidedTouchedView {
  key: string;
  provider: string;
  tenantId: string;
  tenantName: string;
  userId: string;
  username: string;
  roundId: string;
  voidedAt: string;
  laterTypes: string[];
}

export interface PendingRoundsView {
  /** 阈值(小时)。平台级,不给租户覆盖 —— 取值经 `providerLimits` 那套。 */
  pendingRoundHours: number;
  windowDays: number;
  /** 窗口起点 / 判定分界,ISO 串,给界面说清「算的是哪一段」。 */
  from: string;
  cutoff: string;
  rows: PendingRoundView[];
  /** 按供应商分的合计(界面顶部那几个数)。 */
  byProvider: Array<{ provider: string; rounds: number; betCents: string }>;
  /** 列表被截断时的真实条数;null = 没截断。 */
  truncatedTotal: number | null;
  /** 作废之后对方又动了这一局 —— 两边结论分叉,必须有人看见。 */
  voidedThenTouched: VoidedTouchedView[];
  /** 非 null = 超出扫描上限,**本次不出数**。 */
  overflow: string | null;
  /** 取数失败要说出来,不能显示成「零悬单」。 */
  error: string | null;
}

/** 阈值住在哪张供应商卡上。**平台级一个数**,与 `negativeBalanceThresholdFor` 同一条理由:
 *  悬单报表是跨供应商的一张表,按家各配一个阈值的话「近 24 小时」这句话在同一张表里
 *  会有三个含义,而运营只看得到一个数字。哪天真要按家分,那是产品决定,不是写页面的人顺手做的。 */
/**
 * 平台级 `pendingRoundHours` 存在**哪一家**的限额卡上。
 *
 * 导出是因为后台注单页的「待结算」超时标黄要读同一个阈值 —— 各写一个字面值的话,
 * 两处会在有人改配置时分叉,而「悬单表说该查了、注单页说还没到」没有任何东西会红。
 */
export const PENDING_LIMITS_PROVIDER = 'elitehubz';

/** 一个租户在窗口内的三方流水。**逐租户查**,每条都带租户条件(隔离铁律)。 */
async function txnsOf(tenantId: string, from: Date): Promise<PendingTxnLike[]> {
  const rows = await prisma.providerTransaction.findMany({
    where: { tenantId, createdAt: { gte: from } },
    select: {
      provider: true, tenantId: true, userId: true, gameCode: true,
      roundRef: true, txRef: true, type: true, amount: true, currency: true, createdAt: true,
      // 判「还在等 vs 已经输了」要用(D-105:cryptogame 的输局不产生任何行)。
      roundSettleTime: true,
    },
    take: PENDING_ROW_CAP + 1,
  });
  return rows;
}

/**
 * @param tenantIds **必须由调用方从会话推出**(平台传全部租户),不许从请求里取。
 */
export async function pendingRoundsView(tenantIds: string[], now = new Date()): Promise<PendingRoundsView> {
  // 阈值是平台级的:取平台卡上的值,租户覆盖这一项本来就不生效(`effectiveProviderLimits`
  // 里 `pendingRoundHours` 不读租户档)。传 null 租户就是「只看平台默认」,不是漏了参数。
  const { pendingRoundHours } = await providerLimitsFor(null, PENDING_LIMITS_PROVIDER);
  const from = pendingWindowFrom(now);
  const cutoff = pendingCutoff(now, pendingRoundHours);
  const base = {
    pendingRoundHours, windowDays: PENDING_WINDOW_DAYS,
    from: from.toISOString(), cutoff: cutoff.toISOString(),
  };

  try {
    const all: PendingTxnLike[] = [];
    let overflow: string | null = null;
    for (const tenantId of tenantIds) {
      const rows = await txnsOf(tenantId, from);
      if (rows.length > PENDING_ROW_CAP) {
        overflow ??= `单个租户在近 ${PENDING_WINDOW_DAYS} 天内的三方流水超过 ${PENDING_ROW_CAP.toLocaleString()} 行`;
      }
      all.push(...rows);
    }
    if (overflow) {
      return { ...base, rows: [], byProvider: [], truncatedTotal: null, voidedThenTouched: [], overflow, error: null };
    }

    // 先不截断地折一遍 —— 「一共有多少条」要按全量说,截断只影响列出来的那几行。
    // 走 `pendingTableRounds`:已退役供应商的局不进这张表(盘点 #33,那批局早已结清,挂着作废按钮就是二次退款)。
    const folded = pendingTableRounds(all, { cutoff, now, limit: Number.MAX_SAFE_INTEGER });
    const shown = folded.slice(0, PENDING_LIST_CAP);
    const touched = foldVoidedThenTouched(all);

    const names = await labelsFor(
      [...new Set([...shown.map((r) => r.tenantId), ...touched.map((r) => r.tenantId)])],
      [...new Set([...shown.map((r) => r.userId), ...touched.map((r) => r.userId)])],
      [...new Set(shown.map((r) => r.gameCode).filter((c): c is string => !!c))],
    );

    const byProvider = new Map<string, { rounds: number; betCents: bigint }>();
    for (const r of folded) {
      const acc = byProvider.get(r.provider) ?? { rounds: 0, betCents: 0n };
      acc.rounds += 1; acc.betCents += r.betCents;
      byProvider.set(r.provider, acc);
    }

    return {
      ...base,
      rows: shown.map((r) => ({
        key: r.key, provider: r.provider, tenantId: r.tenantId,
        tenantName: names.tenants.get(r.tenantId) ?? r.tenantId,
        userId: r.userId, username: names.users.get(r.userId) ?? r.userId,
        gameCode: r.gameCode, gameName: r.gameCode ? names.games.get(r.gameCode) ?? null : null,
        roundRef: r.roundRef, txRef: r.betTxRefs[0], roundId: r.roundId,
        betCents: r.betCents.toString(), betCount: r.betCount,
        firstBetAt: r.firstBetAt.toISOString(), pendingHours: r.pendingHours,
      })),
      byProvider: [...byProvider.entries()]
        .map(([provider, v]) => ({ provider, rounds: v.rounds, betCents: v.betCents.toString() }))
        .sort((a, b) => a.provider.localeCompare(b.provider)),
      truncatedTotal: folded.length > shown.length ? folded.length : null,
      voidedThenTouched: touched.map((t) => ({
        key: t.key, provider: t.provider, tenantId: t.tenantId,
        tenantName: names.tenants.get(t.tenantId) ?? t.tenantId,
        userId: t.userId, username: names.users.get(t.userId) ?? t.userId,
        roundId: t.roundId, voidedAt: t.voidedAt.toISOString(), laterTypes: t.laterTypes,
      })),
      overflow: null, error: null,
    };
  } catch (e) {
    // 失败要说出来:catch 之后返回空数组的话,页面会把「查不到」画成「零悬单」——
    // 而那正是本单要消灭的那种静默(纪律:静默失败是最坏形态)。
    return {
      ...base, rows: [], byProvider: [], truncatedTotal: null, voidedThenTouched: [],
      overflow: null, error: e instanceof Error ? e.message : String(e),
    };
  }
}

async function labelsFor(tenantIds: string[], userIds: string[], gameCodes: string[]) {
  const [tenants, users, games] = await Promise.all([
    tenantIds.length ? prisma.tenant.findMany({ where: { id: { in: tenantIds } }, select: { id: true, name: true } }) : [],
    userIds.length ? prisma.user.findMany({ where: { tenantId: { in: tenantIds }, id: { in: userIds } }, select: { id: true, username: true } }) : [],
    gameCodes.length ? prisma.providerGame.findMany({ where: { code: { in: gameCodes } }, select: { code: true, name: true } }) : [],
  ]);
  return {
    tenants: new Map(tenants.map((t) => [t.id, t.name])),
    users: new Map(users.map((u) => [u.id, u.username])),
    games: new Map(games.map((g) => [g.code, g.name])),
  };
}

// ── 人工作废 ─────────────────────────────────────────────────────────────────

/** 业务拒绝(消息写给运营看)。裸 `Error` 会被接口层当未预期异常 → 500 + 一句无关的文案。 */
export class PendingVoidError extends DomainError {}

export interface VoidPendingRoundInput {
  /**
   * 定位这一局的四段 + 兜底单号。
   *
   * ⚠️ `tenantId` **来自请求体**,这是有意的:作废是**平台↔游戏方**的商务动作,平台操作员
   * 本来就跨租户操作(与 `/platform/tenants` 同一形态)。授权由调用方的
   * `isPlatform` + `providers.void` 承担;下面每条查询仍然带 `tenantId` 条件,
   * 所以它是**定位参数**,不是**授权参数** —— 两者别混。
   */
  provider: string;
  tenantId: string;
  userId: string;
  gameCode: string | null;
  roundRef: string | null;
  txRef: string;
  /** 必填,已由调用方 `.trim()` 过并判非空。 */
  reason: string;
  operatorLabel: string;
}

/**
 * `provider.pending.void` 的审计**在退款事务里写**(T19)。原来写在路由里、事务之外:
 * 退款已提交而审计落不下时,这一笔退到玩家账上的钱没有任何痕迹。
 *
 * **`tenantId` 记 null**:作废是**平台域**动作,平台侧的审计流水按 `tenantId = null` 取,
 * 记成被作废的那个租户就在平台审计里找不到了;被作废的租户写进 metadata(口径不变)。
 */

export interface VoidPendingRoundResult {
  key: string;
  entryId: string;
  refundedCents: string;
  betCount: number;
  /** 四样副作用的返回值 —— 「撤了没有」要由它说,不由「没抛异常」说。 */
  reversal: {
    wageringLeakCents: string;
    referralReversedCents: string;
    rebateReversedCents: string;
    rebateHit: number;
    failed: string[];
  };
}

/**
 * 人工作废一局悬单:本金原路退回 + 四样副作用回退。
 *
 * 幂等锚有两层,与退款族同形:
 * ① `ProviderTransaction` 的 `@@unique([provider, txRef])` —— 锚是 `manual:{局锚}:VOID`,
 *    局锚含 provider/玩家/游戏/局号,所以同一局只可能作废一次(重复点击 → P2002);
 * ② 凭证的 `idempotencyKey` —— 同一把锁。
 * 两层都在事务里,并发两次只有一次能落。
 *
 * **锁内复检**:锁住这一局全部下注行之后**重新折叠一次**判定 —— 从运营看到列表到
 * 他点下确认,中间可能已经派彩了。不复检的形态是「对方刚派完彩,我方又把本金退了一遍」。
 */
export async function voidPendingRound(input: VoidPendingRoundInput): Promise<VoidPendingRoundResult> {
  const { provider, tenantId, userId, gameCode, roundRef, txRef } = input;
  // 已退役供应商的局不走作废(盘点 #33)。**排在任何取数与记账之前** —— 拒绝一分钱不动账本。
  // 悬单表已经不列它们;这一道守的是直接打接口的那条路。
  const retired = retiredProviderVoidRefusal(provider);
  if (retired) throw new PendingVoidError(retired);
  const reason = input.reason.trim();
  // 服务端再判一次非空:前端那个禁用按钮直接打接口就绕过去了,而原因是事后追责唯一能问的。
  if (!reason) throw new PendingVoidError('作废原因必填');

  const key = providerRoundKey({ provider, userId, gameCode, roundRef, txRef });
  const { pendingRoundHours } = await providerLimitsFor(null, PENDING_LIMITS_PROVIDER);
  const now = new Date();
  const cutoff = pendingCutoff(now, pendingRoundHours);

  // 反转打码/经验的准备**在事务外**(与钱包路径同口径):查目录/租户的失败不该打断退款。
  const tenant = await tenantById(tenantId);
  // ⚠️ 不再查 `gamePlaneKeys`(2026-09-08 T13):它只喂 `vipXpDelta` 的第四个参数,
  // 而经验已改按有效投注系数算,那个参数没人读了。这条路不记打码,所以也不需要定价键。
  // 场馆归属(T02):系数按场馆行取价,所以这条路要自己解析一次。**事务外 + best-effort**。
  // 三态:命中 `key` / 已解析归不到 `null` / 查库失败 `undefined`(→ 100%,是故障不是配置)。
  // 空码整个跳过解析、停在 `undefined` —— 那是「没解析出来」,不是「归不到场馆」。
  let venueKey: string | null | undefined;
  if (gameCode) {
    try { venueKey = (await venueOfGame(tenantId, gameCode, 'provider'))?.key ?? null; } catch { venueKey = undefined; }
  }
  // 注单号的日期段按租户时区切(补号时用)。事务外取,带缓存。
  const tzOffsetMin = await reportTzOf(tenantId);

  let leaked = 0n;
  let anomaly: ReversalOutcome | null = null;
  let out: VoidPendingRoundResult | null = null;

  await prisma.$transaction(async (tx) => {
    // 这一局的全部流水(**同一个租户 + 同一个玩家**,双重作用域)。
    const rows = await tx.providerTransaction.findMany({
      where: {
        tenantId, userId, provider,
        ...(roundRef === null ? { txRef } : { roundRef }),
      },
      select: {
        id: true, provider: true, tenantId: true, userId: true, gameCode: true,
        roundRef: true, txRef: true, type: true, amount: true, currency: true, createdAt: true,
        roundSettleTime: true,
      },
    });
    // `roundRef` 会跨游戏/跨玩家撞号,所以上面那条 where 只是**缩小范围**;
    // 真正的「同局」判定仍然只有一处 —— `providerRoundKey`(经 `foldPendingRounds`)。
    const still = foldPendingRounds(rows, { cutoff, now });
    const target = still.find((r) => r.key === key);
    if (!target) {
      throw new PendingVoidError('这一局已经不是悬单了(可能刚刚派彩 / 退款 / 完结,或已被作废)。请刷新列表再看。');
    }

    // 锁住这一局的下注行 —— 与孤儿自愈同形(并发两个作废只有一个能过复检)。
    const betIds = rows.filter((r) => target.betTxRefs.includes(r.txRef)).map((r) => r.id);
    for (const id of betIds) {
      await tx.$queryRaw`SELECT id FROM "ProviderTransaction" WHERE id = ${id} FOR UPDATE`;
    }

    const total = target.betCents;
    const userAcc = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: ACCOUNT_CURRENCY, userId });
    const houseAcc = await getOrCreateAccount(tx, { tenantId, type: 'HOUSE', currency: ACCOUNT_CURRENCY });
    const entry = await postJournal(tx, {
      tenantId, type: 'ADJUSTMENT', reference: voidTxRef(key),
      idempotencyKey: `provider-void:${provider}:${key}`,
      // **不传 `allowNegative`**:退的是玩家自己押出去的本金,余额只会上升 ——
      // 开它就多一处将来被照抄到非退款路径上的先例(PRD P-6:只在退款族放开)。
      metadata: {
        provider, kind: 'manual_void', game: gameCode, roundRef,
        reason, operator: input.operatorLabel,
        betTxRefs: target.betTxRefs, betCount: target.betCount,
        pendingHours: target.pendingHours,
      },
      postings: [
        { account: houseAcc, amount: -total },
        { account: userAcc, amount: total },
      ],
    });

    // 每笔下注一行 REFUND(逐条落行,与 `ehApplyPlan` 同形:合成一行就再也分不出各冲了谁)。
    // `referenceTxRef` 指回原注 —— 对方之后再发退款时,退款族判定按它算出「已冲干净」并拒。
    const byRef = new Map(rows.map((r) => [r.txRef, r]));
    await tx.providerTransaction.createMany({
      data: target.betTxRefs.map((ref, i) => ({
        provider, tenantId, userId, type: 'REFUND',
        gameCode, roundRef,
        txRef: voidTxRef(key, i),
        amount: byRef.get(ref)!.amount,
        currency: byRef.get(ref)!.currency,
        journalEntryId: entry.id,
        referenceTxRef: ref,
        // `refundsTxRef` 恒 NULL:那一列的唯一约束是 PP 语义(每 BET 至多一笔 REFUND),
        // 而本路径的安全由上面的锁内复检 + `(provider, txRef)` 唯一约束保证(与 T06 同理由)。
      })),
    });
    // 注单号(D-124):作废沿用这一局下注时的号;上线前下的老局还没号就补一个 ——
    // 日期段按这一局第一笔下注的时刻取。能进悬单表就一定有下注,所以不必再判「局内有没有注」。
    await ensureRoundNo(tx, {
      tenantId, source: 'PROVIDER', anchorKey: key, userId, at: target.firstBetAt, tzOffsetMin,
    });

    // 四样副作用只经**唯一冲正入口**,逐样表态。整局全额撤销 → 比例恒 1(不传 ratio)。
    const dateKey = rebateDateKey(target.firstBetAt, tenant ? tenantTzOffsetMin(tenant) : DEFAULT_TZ_OFFSET_MIN);
    // 打码 / 返水的锚与下注时逐字同源:`{供应商前缀}:{下注 txRef}`。前缀只有一处
    // (`providerCapabilities.codePrefix`),这里经 `providerRoundAnchor` 取 —— 手拼一份必然漂,
    // 而漂开的表现是「冲正找不到计提行」,完全静默。
    const anchors = target.betTxRefs.map((ref) => providerRoundAnchor(provider, ref));
    const rev = await reverseRoundEffects(tx, {
      tenantId, userId, reason: 'manual_pending_void',
      wagering: { refKeys: anchors },
      vipXp: { deltaCents: vipXpDelta(tenant, gameCode ?? '', total, { venueKey }) },
      // 旧逐局佣金按局冲(没有局号就没有旧行可冲);新按天佣金按原注那一天判是否已结。
      referral: {
        roundAnchors: roundRef
          ? [providerRoundAnchor(provider, eventRoundRef(provider, gameExtOf(provider, gameCode ?? ''), roundRef))]
          : [],
        dateKey,
      },
      rebate: { anchors, dateKey },
    });
    leaked = rev.wageringLeakCents;
    anomaly = rev;

    // 「四样副作用撤了没有」只算一份:返回值与审计 metadata 共用它。各写一遍的形态是
    // 「接口说撤了 3 笔、审计里写着 2 笔」,而两处代码单看都对。
    const reversal = {
      wageringLeakCents: rev.wageringLeakCents.toString(),
      referralReversedCents: rev.referralReversedCents.toString(),
      rebateReversedCents: rev.rebate.reversedCents.toString(),
      rebateHit: rev.rebate.hit,
      failed: rev.failed.map((f) => f.message),
    };

    // 审计与退款同一事务。锁内复检(`target` 找不到就抛)排在它前面,所以重复作废走不到这里。
    await writeAudit({
      tenantId: null, actorLabel: input.operatorLabel, action: 'provider.pending.void',
      targetType: 'ProviderTransaction', targetId: key,
      metadata: {
        provider, tenantId, userId, gameCode, roundRef,
        reason, refundedCents: total.toString(), betCount: target.betCount,
        journalEntryId: entry.id, reversal,
      },
      tx,
    });

    out = {
      key, entryId: entry.id, refundedCents: total.toString(), betCount: target.betCount,
      reversal,
    };
  });

  if (leaked > 0n) {
    await raiseBonusLeakFlag({
      tenantId, userId, cents: leaked, source: 'manual_pending_void', refKey: key,
    }).catch(() => {});
  }
  // 没撤成 / 追不回的部分留痕(事务外 + base client)。
  if (anomaly) await noteReversalAnomaly(tenantId, 'manual_pending_void', anomaly);

  return out!;
}
