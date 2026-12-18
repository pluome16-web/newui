import 'server-only';
import { DepositNetwork, type Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { networkConfig } from './networks';
import { dimensionOf } from './chainEvidenceSpec';
import { tenantDayStr } from './reconEvidenceSpec';
import { latestRun } from './reconEvidence';
import { reportTzOf } from './reportTz';
import { txHashVariants } from './manualDepositSpec';
import {
  parseTraceQuery, sortTraceNodes, truncationNotices, emptyTraceText, inferSweepFor,
  depositOrderNode, observationNode, missingObservationNode, journalNode, sweepNode, withdrawalNodes, exceptionNode, auditNode,
  TRACE_LIMITS, type TraceNode, type TraceQueryType, type TraceJournalRole, type TraceChainRunInfo, type TraceWithdrawalRow,
} from './fundsTraceSpec';

/**
 * **资金追踪 · 读层**(战役「对账优化」T19a,PRD §5.1 T9)。**只读、不动钱**;每条查询都带本租户作用域,
 * 租户只来自会话(接口层传入 `operator.tenantId`)。判定、字段裁剪、归集推断、链接全在纯层 `fundsTraceSpec`。
 *
 * 取数分两步:
 * ① **种子** —— 按查法找到直接命中的单据(充值单 / 提现单 / 归集记录 / 玩家);
 * ② **展开** —— 由种子带出:它们的哈希 → 链上观测(`ReconObservation`,事实键 `<哈希>:<序号>`)· 凭证 ·
 *    同一充值地址上入账之后的归集(推断)· 差错单(按哈希 `chainRef` / 订单 / 提现 / 归集 / 玩家)·
 *    审计(按关联单据 id 在时间窗内取,不加 `AuditLog` 索引,D-597)。
 *
 * **不许**用跨租户的 `findTxHashUse`(那是人工入账判重的全平台查询),也不复用玩家端自助回扫(它会入账)。
 */

export interface TracePlayer { id: string; username: string }

export type TraceResult =
  | { ok: true; query: { type: TraceQueryType; q: string }; nodes: TraceNode[]; players: TracePlayer[]; notices: string[]; emptyText: string | null }
  | { ok: false; reason: string };

const CHAIN_DIMENSIONS: string[] = Object.values(DepositNetwork).map((n) => dimensionOf(n));

type DepositRow = Prisma.DepositOrderGetPayload<object>;
type WithdrawalRow = Prisma.TransactionGetPayload<object>;
type SweepRow = Prisma.SweepRecordGetPayload<object>;
type ExceptionRow = Prisma.ReconExceptionGetPayload<object>;

/** 地址条件:`0x` 开头不区分大小写(EVM),其余原样(TRON base58)。 */
function addressWhere(address: string, caseInsensitive: boolean): Prisma.StringNullableFilter {
  return caseInsensitive ? { equals: address, mode: 'insensitive' } : { equals: address };
}

function tokenDecimalsOf(dimension: string, raw: unknown): number | null {
  const net = dimension.startsWith('CHAIN:') ? dimension.slice('CHAIN:'.length) : null;
  if (!net || !(Object.values(DepositNetwork) as string[]).includes(net)) return null;
  const sym = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).token : null;
  if (typeof sym !== 'string') return null;
  return networkConfig(net as DepositNetwork).tokens.find((t) => t.symbol === sym)?.decimals ?? null;
}

export async function traceFunds(args: {
  tenantId: string;
  type: unknown;
  q: unknown;
  /** 查看者持有的权限键(只用来决定节点给不给链接)。 */
  granted: ReadonlySet<string>;
}): Promise<TraceResult> {
  const { tenantId, granted } = args;
  const parsed = parseTraceQuery(args.type, args.q);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };

  let orders: DepositRow[] = [];
  let withdrawals: WithdrawalRow[] = [];
  let exactSweeps: SweepRow[] = [];
  let playerIds: string[] = [];

  // ── ① 种子 ──────────────────────────────────────────────────────────────
  if (parsed.type === 'hash') {
    const hashes = parsed.hashes;
    [orders, withdrawals, exactSweeps] = await Promise.all([
      prisma.depositOrder.findMany({ where: { tenantId, txHash: { in: hashes } }, orderBy: { createdAt: 'desc' }, take: TRACE_LIMITS.orders }),
      prisma.transaction.findMany({ where: { tenantId, type: 'WITHDRAWAL', txHash: { in: hashes } }, orderBy: { createdAt: 'desc' }, take: TRACE_LIMITS.withdrawals }),
      prisma.sweepRecord.findMany({ where: { tenantId, txHash: { in: hashes } }, orderBy: { createdAt: 'asc' }, take: TRACE_LIMITS.sweeps }),
    ]);
  } else if (parsed.type === 'order') {
    const q = parsed.q;
    [orders, withdrawals] = await Promise.all([
      // 我方单号 · SGPay 单号(回调写进 `payerRef`)· 通道外部单号(`externalId`)
      prisma.depositOrder.findMany({ where: { tenantId, OR: [{ id: q }, { payerRef: q }, { externalId: q }] }, orderBy: { createdAt: 'desc' }, take: TRACE_LIMITS.orders }),
      prisma.transaction.findMany({ where: { tenantId, type: 'WITHDRAWAL', id: q }, take: TRACE_LIMITS.withdrawals }),
    ]);
  } else if (parsed.type === 'player') {
    const users = await prisma.user.findMany({
      where: { tenantId, OR: [{ id: parsed.q }, { username: { equals: parsed.q, mode: 'insensitive' } }] },
      select: { id: true }, take: 5,
    });
    playerIds = users.map((u) => u.id);
    if (playerIds.length > 0) {
      [orders, withdrawals] = await Promise.all([
        prisma.depositOrder.findMany({ where: { tenantId, userId: { in: playerIds } }, orderBy: { createdAt: 'desc' }, take: TRACE_LIMITS.orders }),
        prisma.transaction.findMany({ where: { tenantId, type: 'WITHDRAWAL', userId: { in: playerIds } }, orderBy: { createdAt: 'desc' }, take: TRACE_LIMITS.withdrawals }),
      ]);
    }
  } else {
    const aw = addressWhere(parsed.q, parsed.caseInsensitive);
    [orders, withdrawals, exactSweeps] = await Promise.all([
      prisma.depositOrder.findMany({ where: { tenantId, address: aw }, orderBy: { createdAt: 'desc' }, take: TRACE_LIMITS.orders }),
      prisma.transaction.findMany({ where: { tenantId, type: 'WITHDRAWAL', toAddress: aw }, orderBy: { createdAt: 'desc' }, take: TRACE_LIMITS.withdrawals }),
      prisma.sweepRecord.findMany({
        where: { tenantId, fromAddress: parsed.caseInsensitive ? { equals: parsed.q, mode: 'insensitive' } : parsed.q },
        orderBy: { createdAt: 'asc' }, take: TRACE_LIMITS.sweeps,
      }),
    ]);
    // 地址还没有任何单据时,也要说得出它是哪个玩家的充值地址。
    const owner = await prisma.depositAddress.findFirst({ where: { tenantId, address: parsed.caseInsensitive ? { equals: parsed.q, mode: 'insensitive' } : parsed.q }, select: { userId: true } });
    if (owner) playerIds = [owner.userId];
  }

  // ── ② 展开 ──────────────────────────────────────────────────────────────
  const hashSet = new Set<string>(parsed.type === 'hash' ? parsed.hashes : []);
  for (const h of [...orders.map((o) => o.txHash), ...withdrawals.map((w) => w.txHash), ...exactSweeps.map((s) => s.txHash)]) {
    if (h) for (const v of txHashVariants(h)) hashSet.add(v);
  }
  const hashes = [...hashSet];

  const cryptoOrders = orders.filter((o) => o.method === 'CRYPTO' && o.network && o.address);
  const orderAddresses = [...new Map(cryptoOrders.map((o) => [`${o.network}:${o.address}`, o])).values()];
  const earliestOrderAt = cryptoOrders.length ? new Date(Math.min(...cryptoOrders.map((o) => (o.creditedAt ?? o.createdAt).getTime()))) : null;

  const [observations, candidateSweeps] = await Promise.all([
    hashes.length
      ? prisma.reconObservation.findMany({
        where: { tenantId, dimension: { in: CHAIN_DIMENSIONS }, OR: hashes.map((h) => ({ factKey: { startsWith: `${h}:` } })) },
        orderBy: { observedAt: 'asc' }, take: TRACE_LIMITS.observations,
      })
      : Promise.resolve([]),
    orderAddresses.length && earliestOrderAt
      ? prisma.sweepRecord.findMany({
        where: {
          tenantId, createdAt: { gte: earliestOrderAt },
          OR: orderAddresses.map((o) => ({ network: o.network!, fromAddress: /^0x/i.test(o.address!) ? { equals: o.address!, mode: 'insensitive' as const } : o.address! })),
        },
        orderBy: { createdAt: 'asc' }, take: TRACE_LIMITS.sweeps,
      })
      : Promise.resolve([] as SweepRow[]),
  ]);

  // 归集推断:每张加密入账单 → 同一地址、入账之后最近的那次归集
  const inferredSweepIds = new Set<string>();
  for (const o of cryptoOrders) {
    if (o.status !== 'CREDITED' && o.status !== 'REVERSED') continue;
    const id = inferSweepFor({ network: o.network, address: o.address, at: o.creditedAt ?? o.createdAt }, candidateSweeps);
    if (id) inferredSweepIds.add(id);
  }
  const exactSweepIds = new Set(exactSweeps.map((s) => s.id));
  const sweepRows = [...exactSweeps, ...candidateSweeps.filter((s) => inferredSweepIds.has(s.id) && !exactSweepIds.has(s.id))];
  // 「推断」标的是**这笔归集与充值单之间的关联**是推出来的:按哈希直接查到的那笔归集不是推断;
  // 按地址查到的归集,只有被推断为某张充值单的去向时才标(地址本身是直接命中的,与订单的关系才是推断)。
  const hashMatchedSweepIds = parsed.type === 'hash' ? exactSweepIds : new Set<string>();

  const orderIds = orders.map((o) => o.id);
  const withdrawalIds = withdrawals.map((w) => w.id);
  const sweepIds = sweepRows.map((s) => s.id);
  const excOr: Prisma.ReconExceptionWhereInput[] = [
    ...(hashes.length ? [{ chainRef: { in: hashes } }] : []),
    ...(orderIds.length ? [{ orderId: { in: orderIds } }] : []),
    ...(withdrawalIds.length ? [{ withdrawalId: { in: withdrawalIds } }] : []),
    ...(sweepIds.length ? [{ sweepId: { in: sweepIds } }] : []),
    ...(parsed.type === 'player' && playerIds.length ? [{ playerId: { in: playerIds } }] : []),
  ];
  const journalRefs: { id: string; role: TraceJournalRole; owner: string }[] = [
    ...orders.flatMap((o) => [
      ...(o.creditJournalId ? [{ id: o.creditJournalId, role: 'credit' as const, owner: o.id }] : []),
      ...(o.settleJournalId ? [{ id: o.settleJournalId, role: 'settle' as const, owner: o.id }] : []),
      ...(o.reversalJournalId ? [{ id: o.reversalJournalId, role: 'reversal' as const, owner: o.id }] : []),
    ]),
    ...withdrawals.flatMap((w) => (w.journalEntryId ? [{ id: w.journalEntryId, role: 'withdrawal' as const, owner: w.id }] : [])),
  ];

  const [exceptions, journals] = await Promise.all([
    excOr.length
      ? prisma.reconException.findMany({ where: { tenantId, OR: excOr }, orderBy: { firstSeenAt: 'asc' }, take: TRACE_LIMITS.exceptions })
      : Promise.resolve([] as ExceptionRow[]),
    journalRefs.length
      ? prisma.journalEntry.findMany({ where: { tenantId, id: { in: journalRefs.map((j) => j.id) } }, include: { postings: { select: { amount: true } } } })
      : Promise.resolve([]),
  ]);

  // 审计:只按关联单据 id,在「最早节点前 1 小时 ~ 最晚节点后 30 天」的窗内取(走 [tenantId, createdAt] 索引)。
  const targetIds = [...orderIds, ...withdrawalIds, ...exceptions.map((e) => e.id), ...sweepIds];
  const times = [
    ...orders.map((o) => o.createdAt.getTime()), ...withdrawals.map((w) => w.createdAt.getTime()),
    ...exceptions.map((e) => e.firstSeenAt.getTime()), ...sweepRows.map((s) => s.createdAt.getTime()),
  ];
  const audits = targetIds.length && times.length
    ? await prisma.auditLog.findMany({
      where: {
        tenantId, targetId: { in: targetIds },
        createdAt: { gte: new Date(Math.min(...times) - 3_600_000), lte: new Date(Math.max(...times) + 30 * 86_400_000) },
      },
      orderBy: { createdAt: 'asc' }, take: TRACE_LIMITS.audits,
    })
    : [];

  // 没有链上观测的加密单:按订单时刻所在的租户窗口日,取那条链当天最新一轮取数,说清为什么没有。
  const observedHashes = new Set(observations.map((o) => o.factKey.split(':')[0].toLowerCase()));
  const tz = cryptoOrders.length ? await reportTzOf(tenantId) : 0;
  const missing: TraceNode[] = [];
  const runCache = new Map<string, TraceChainRunInfo | null>();
  for (const o of cryptoOrders) {
    if (!o.txHash || observedHashes.has(o.txHash.toLowerCase())) continue;
    const windowDate = tenantDayStr(o.creditedAt ?? o.createdAt, tz);
    const dim = dimensionOf(o.network!);
    const cacheKey = `${dim}|${windowDate}`;
    if (!runCache.has(cacheKey)) {
      const run = await latestRun(tenantId, dim, windowDate);
      runCache.set(cacheKey, run ? { windowDate, scanPlan: (run.scanPlan ?? null) as TraceChainRunInfo['scanPlan'] } : null);
    }
    missing.push(missingObservationNode(o, windowDate, runCache.get(cacheKey) ?? null, granted));
  }

  // 玩家名(与充值订单页同范围)
  const userIds = [...new Set([...playerIds, ...orders.map((o) => o.userId), ...withdrawals.map((w) => w.userId)])];
  const users = userIds.length
    ? await prisma.user.findMany({ where: { tenantId, id: { in: userIds } }, select: { id: true, username: true } })
    : [];
  const nameOf = new Map(users.map((u) => [u.id, u.username]));

  const journalById = new Map(journals.map((j) => [j.id, j]));
  const nodes: TraceNode[] = [
    ...orders.map((o) => depositOrderNode(o, nameOf.get(o.userId) ?? null, granted)),
    ...observations.map((ob) => observationNode(ob, tokenDecimalsOf(ob.dimension, ob.raw), granted)),
    ...missing,
    ...journalRefs.flatMap((r) => {
      const j = journalById.get(r.id);
      if (!j) return [];
      const { postings, ...rest } = j;
      return [journalNode({ ...rest, postingAmounts: postings.map((p) => p.amount) }, r.role, r.owner, granted)];
    }),
    ...sweepRows.map((s) => sweepNode(s, inferredSweepIds.has(s.id) && !hashMatchedSweepIds.has(s.id), granted)),
    ...withdrawals.flatMap((w) => withdrawalNodes(w as TraceWithdrawalRow, nameOf.get(w.userId) ?? null, granted)),
    ...exceptions.map((e) => exceptionNode(e, granted)),
    ...audits.map((a) => auditNode(a, granted)),
  ];

  const sorted = sortTraceNodes(nodes);
  const notices = truncationNotices({
    orders: orders.length, withdrawals: withdrawals.length, sweeps: candidateSweeps.length + exactSweeps.length,
    observations: observations.length, exceptions: exceptions.length, audits: audits.length,
  });
  const players = users;
  return {
    ok: true,
    query: { type: parsed.type, q: parsed.q },
    nodes: sorted,
    players: players.map((u) => ({ id: u.id, username: u.username })),
    notices,
    emptyText: sorted.length === 0 && players.length === 0 ? emptyTraceText(parsed.type) : null,
  };
}
