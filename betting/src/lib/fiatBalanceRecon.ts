import 'server-only';
import { Prisma, type Tenant } from '@prisma/client';
import { prisma } from './prisma';
import {
  recordBalanceSnapshot, balanceSnapshotsFrom, firstBalanceSnapshotDate, recordRun, recordSourceAttempt,
} from './reconEvidence';
import { openOrRecur, ReconExceptionConflictError } from './reconExceptions';
import { reconExceptionKind } from './reconExceptionSpec';
import { failureNoter, failureSummary, type SweepFailures } from './sweepFailures';
import { FIAT_CHANNEL_ADAPTERS, type FiatChannelAdapter, type FiatChannelQuery } from './fiatChannelAdapter';
import { FIAT_CHANNEL_QUERIES, journalSourceAmounts } from './fiatRecon';
import { fiatBalanceReconReady } from './reconChannelCapability';
import { confirmedWithdrawalsInWindow } from './merchantWithdrawals';
import {
  snapshotDueDay, lookbackWindowDates, channelDayOf, addChannelDays, dailySnapshots, sumOurs, resolveBalanceWindows,
  isFinalVerdict, d06RunDimension, d06DedupeKey, balanceSourceKey,
  type BalanceWindowVerdict, type SnapshotPoint, type WindowOurs,
} from './fiatBalanceSpec';

/**
 * **法币通道商户余额日快照 + 粗核(D06)· IO 层**(T10c,战役「对账优化」)。`server-only`。
 *
 * 每小时一轮:每个 (租户, 已声明余额粗核的法币通道)
 * ① 通道日界(适配器给出,SGPay UTC+8)+ 30 分钟后,若今天还没有快照 → 查一次余额、写一张快照;
 *    查失败 → 不写快照、来源健康表 `<通道>:balance` 记失败,下一小时再试(试到当天结束为止);
 * ② 回看范围内相邻两天两张快照之间的窗口,按纯层 `fiatBalanceSpec.ts` 的结论落库(`ReconRun`),
 *    超容差建 `balance_up` / `balance_down` 差错单(经 `openOrRecur`,严重、不自愈、不接熔断)。
 *
 * ── 边界 ───────────────────────────────────────────────────────────────────
 * · **不入账、不改订单、不改余额**:只写 `ChannelBalanceSnapshot` · `ReconSourceHealth` / `ReconSourceDaily`
 *   · `ReconRun` · `ReconException`;`test/reconExceptionImportGuard.test.ts` 钉着本文件的 import 闭包
 *   不许到达记账执行层。
 * · **商户出金登记**(T10e):窗口内**已生效**的登记合计从我方变化量里扣掉 —— 直接读登记表
 *   (`merchantWithdrawals.confirmedWithdrawalsInWindow`),**不 import 审批内核**;「已生效」以判定那一刻为准。
 * · **限频**:查余额与查单共用请求层按商户号的间隔闸(≥ 2 秒),低优先级,到账兜底轮询先走。
 * · **幂等**:① 快照 —— 表没有唯一约束(只追加),应用层「这个 (租户, 通道, snapshotDate) 已有就不再查」;
 *   同任务并发靠调度租约,租约之外的并发(手动触发撞上定时任务)在写入那一步再用按
 *   (租户, 通道, 日) 的事务级 advisory lock 复核一次,**同一天只会落一张**(另一方查到的余额丢弃);
 *   ② 窗口 —— 已有终局结论行的窗口不再重判;③ 差错单 —— (租户, dedupeKey) 唯一,每个窗口最多一张。
 */

export interface D06WindowEntry {
  windowDate: string;
  status: BalanceWindowVerdict['status'] | 'skipped_final';
}

export type D06SnapshotStatus = 'not_due' | 'exists' | 'taken' | 'failed';

export interface D06SweepEntry {
  tenantId: string;
  channel: string;
  snapshot: D06SnapshotStatus;
  windows: D06WindowEntry[];
  builtExceptions: number;
}

export interface D06SweepSummary extends SweepFailures {
  ranAt: string;
  entries: D06SweepEntry[];
  snapshotsTaken: number;
  snapshotFailures: number;
  builtExceptions: number;
}

function queryOf(channel: string): FiatChannelQuery | null {
  return FIAT_CHANNEL_QUERIES.find((q) => q.channel === channel) ?? null;
}

// ── ① 快照 ─────────────────────────────────────────────────────────────────────

/**
 * 到点且今天还没有快照 → 查一次余额并写一张。`observedAt` 给出「余额取到的那一刻」(写进 `takenAt`,
 * 窗口按它切);生产 = 真实时刻,E2E 注入模拟时刻。
 */
export async function takeBalanceSnapshotIfDue(
  tenant: Tenant, adapter: FiatChannelAdapter, query: FiatChannelQuery, now: Date, observedAt: () => Date = () => new Date(),
): Promise<D06SnapshotStatus> {
  const day = snapshotDueDay(now, adapter.dayCutOffsetMin);
  if (!day) return 'not_due';
  if (await prisma.channelBalanceSnapshot.findFirst({ where: { tenantId: tenant.id, channel: adapter.channel, snapshotDate: day }, select: { id: true } })) {
    return 'exists';
  }
  if (!query.queryBalance) return 'failed';

  const r = await query.queryBalance(tenant);
  const at = observedAt();
  const sourceKey = balanceSourceKey(adapter.channel);
  const failReason = 'transportError' in r
    ? r.transportError
    : r.currency !== adapter.currency ? `对方余额币种 ${r.currency} 与通道币种 ${adapter.currency} 不符` : null;
  if ('transportError' in r || failReason !== null) {
    await recordSourceAttempt({ tenantId: tenant.id, sourceKey, outcome: 'error', now: at, detail: `${day} 余额快照没拍成:${failReason},下一小时重试` });
    console.log(`fiat-recon-d06:${tenant.id}:${adapter.channel}:${day} 余额快照失败`); // 只记定位信息,不打响应与请求头
    return 'failed';
  }
  const lockKey = `fiat-recon-d06:snapshot:${tenant.id}:${adapter.channel}:${day}`;
  const wrote = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
    if (await tx.channelBalanceSnapshot.findFirst({ where: { tenantId: tenant.id, channel: adapter.channel, snapshotDate: day }, select: { id: true } })) return false;
    await recordBalanceSnapshot({
      tenantId: tenant.id, channel: adapter.channel, snapshotDate: day,
      balanceMinor: r.balanceMinor, currency: r.currency, raw: r.raw, takenAt: at, tx,
    });
    return true;
  });
  await recordSourceAttempt({
    tenantId: tenant.id, sourceKey, outcome: 'ok', now: at,
    detail: wrote ? null : `${day} 的快照已被同时在跑的另一轮先写入,本次查到的余额丢弃`,
  });
  return wrote ? 'taken' : 'exists';
}

// ── ② 窗口 ─────────────────────────────────────────────────────────────────────

interface WindowOursRow extends WindowOurs {
  orderIds: string[];
  /** 窗口内已生效商户出金登记的合计(与 `WindowOurs.merchantWithdrawnMinor` 同值,这里必填)与单号(T10e)。 */
  merchantWithdrawnMinor: bigint;
  merchantWithdrawalRefs: string[];
}

/**
 * (from, to] 里入账的本通道法币单 → 我方合计。时刻锚 `creditedAt`;**含事后被冲正的单**
 * (`REVERSED` 保留 `creditedAt`):钱在付款那一刻进了通道余额,事后冲正不改变那一刻的进账
 * (冲正若导致通道余额减少,会在那一天的窗口里表现为余额下降)。实付 / 手续费由适配器按「入账那一刻」
 * 翻译,所以冲正单也按已入账翻;通道侧没留实付记录的单(运营「确认到账」)实付回落到入账凭证的来源金额
 * (与 D05 同一个函数),手续费没有来源 → 未知 → 这个窗口核不了。
 *
 * 导出只为法币渠道对账页「余额粗核」页签显示「期间我方应得」(T11b,`fiatReconRunsView.ts`)与这里判定用的是同一个数,
 * 不在页面侧另写一份取数条件。
 */
export async function windowOurs(tenantId: string, adapter: FiatChannelAdapter, from: Date, to: Date): Promise<WindowOursRow> {
  const rows = await prisma.depositOrder.findMany({
    where: {
      tenantId, method: 'FIAT', channel: adapter.channel,
      status: { in: ['CREDITED', 'REVERSED'] }, creditedAt: { gt: from, lte: to },
    },
    orderBy: { id: 'asc' },
    select: { id: true, channel: true, status: true, externalId: true, requestedAmount: true, requestedCurrency: true, metadata: true },
  });
  const fallback = await journalSourceAmounts(tenantId, rows.map((o) => o.id));
  const facts = rows.map((o) => adapter.ourFact({ ...o, status: 'CREDITED' }, { fallbackPaid: fallback.get(o.id) ?? null }));
  // T10e:窗口内已生效(审批通过)的商户出金登记,与入账单同一对 (from, to] 边界。
  const withdrawn = await confirmedWithdrawalsInWindow(prisma, { tenantId, channel: adapter.channel, currency: adapter.currency, from, to });
  return { ...sumOurs(facts), orderIds: rows.map((o) => o.id), merchantWithdrawnMinor: withdrawn.sumMinor, merchantWithdrawalRefs: withdrawn.refs };
}

function snapView(s: SnapshotPoint) {
  return { snapshotDate: s.snapshotDate, takenAt: s.takenAt.toISOString(), balanceMinor: s.balanceMinor.toString() };
}

const ORDER_ID_CAP = 200;

/** 一条结论行的计数与说明(`ReconRun.unresolvableReason` 是结论行上唯一的文字列,边界合并也写在这里)。 */
function runFacts(v: BalanceWindowVerdict): { consistent: number; mismatch: number; unresolvable: number; pending: number; scanned: number; reason: string | null } {
  const base = { consistent: 0, mismatch: 0, unresolvable: 0, pending: 0, scanned: 1, reason: null as string | null };
  switch (v.status) {
    case 'consistent':
      return {
        ...base, consistent: 1,
        reason: v.judge.merchantWithdrawnMinor > 0n ? `一致(已扣除窗口内已生效的商户出金登记 ${v.judge.merchantWithdrawnMinor},最小单位)` : null,
      };
    case 'boundary_consistent':
      return {
        ...base, consistent: 1,
        reason: `边界合并一致:与 ${v.mergedWith} 窗口合并后差额 ${v.merged.diffMinor} ≤ 容差 ${v.merged.toleranceMinor}(最小单位;本窗口自身差额 ${v.own.diffMinor})`,
      };
    case 'mismatch':
      return {
        ...base, mismatch: 1,
        reason: v.merged
          ? `超容差建单:差额 ${v.own.diffMinor} > 容差 ${v.own.toleranceMinor};与下一窗口合并后仍差 ${v.merged.diffMinor}(容差 ${v.merged.toleranceMinor}),不是边界漂移`
          : `超容差建单:差额 ${v.own.diffMinor} > 容差 ${v.own.toleranceMinor};${v.noMergeReason ?? ''}`,
      };
    case 'unresolvable':
      return { ...base, unresolvable: 1, scanned: 0, reason: `核不了:${v.reason}` };
    case 'pending_next':
      return {
        ...base, pending: 1,
        reason: `超容差(差额 ${v.own.diffMinor} > 容差 ${v.own.toleranceMinor}),待下一窗口快照出来合并重判(边界漂移推迟一天)`,
      };
    default:
      return base;
  }
}

/** 回看范围内每个窗口:没下终局结论的,按纯层结论落库 / 建单。 */
export async function judgeBalanceWindowsFor(
  tenant: Tenant, adapter: FiatChannelAdapter, now: Date,
): Promise<{ windows: D06WindowEntry[]; builtExceptions: number }> {
  const off = adapter.dayCutOffsetMin;
  const channel = adapter.channel;
  const dimension = d06RunDimension(channel);
  const today = channelDayOf(now, off);
  const windowDates = lookbackWindowDates(now, off);
  const startedAt = now;

  const snaps = dailySnapshots((await balanceSnapshotsFrom(tenant.id, channel, windowDates[0]))
    .map((r) => ({ snapshotDate: r.snapshotDate, takenAt: r.takenAt, balanceMinor: r.balanceMinor })));
  const firstSnapshotDate = await firstBalanceSnapshotDate(tenant.id, channel);

  const oursByWindow = new Map<string, WindowOursRow>();
  for (const d of windowDates) {
    const a = snaps.get(d);
    const b = snaps.get(addChannelDays(d, 1, off));
    if (a && b) oursByWindow.set(d, await windowOurs(tenant.id, adapter, a.takenAt, b.takenAt));
  }
  const verdicts = resolveBalanceWindows({ windowDates, today, firstSnapshotDate, snapshots: snaps, oursByWindow, dayCutOffsetMin: off });

  const runs = await prisma.reconRun.findMany({
    where: { tenantId: tenant.id, dimension, windowDate: { in: windowDates } },
    select: { windowDate: true, pendingCount: true },
  });
  const finalDone = new Set(runs.filter((r) => r.pendingCount === 0).map((r) => r.windowDate));
  const anyRun = new Set(runs.map((r) => r.windowDate));

  const windows: D06WindowEntry[] = [];
  let built = 0;
  for (const d of windowDates) {
    const v = verdicts.get(d) ?? { status: 'not_started' as const };
    if (v.status === 'not_due' || v.status === 'not_started') { windows.push({ windowDate: d, status: v.status }); continue; }
    if (finalDone.has(d)) { windows.push({ windowDate: d, status: 'skipped_final' }); continue; }
    if (v.status === 'pending_next' && anyRun.has(d)) { windows.push({ windowDate: d, status: v.status }); continue; } // 已记过「待下一窗口」,不重复追加

    if (v.status === 'mismatch') {
      const prev = snaps.get(d)!;
      const next = snaps.get(addChannelDays(d, 1, off))!;
      const ours = oursByWindow.get(d)!;
      const kind = v.own.kind;
      try {
        const res = await openOrRecur({
          tenantId: tenant.id, source: 'SYSTEM', dimension: 'D06', kind: reconExceptionKind(kind),
          dedupeKey: d06DedupeKey(kind, channel, d),
          oursSnapshot: {
            window: d, creditedFrom: prev.takenAt.toISOString(), creditedTo: next.takenAt.toISOString(),
            orderCount: ours.count, paidMinor: ours.paidMinor.toString(), feeMinor: ours.feeMinor.toString(),
            netCreditedMinor: ours.netMinor.toString(),
            orderIds: ours.orderIds.slice(0, ORDER_ID_CAP), orderIdsTruncated: ours.orderIds.length > ORDER_ID_CAP,
            // T10e:判定那一刻已生效、已从差额里扣掉的商户出金登记。
            merchantWithdrawnMinor: ours.merchantWithdrawnMinor.toString(), merchantWithdrawalRefs: ours.merchantWithdrawalRefs,
          },
          theirsSnapshot: {
            channel, currency: adapter.currency,
            prevSnapshot: snapView(prev), nextSnapshot: snapView(next),
            balanceDeltaMinor: v.own.theirsDeltaMinor.toString(), toleranceMinor: v.own.toleranceMinor.toString(),
            boundaryMerge: {
              mergedWith: v.merged ? addChannelDays(d, 1, off) : null,
              mergedDiffMinor: v.merged?.diffMinor.toString() ?? null,
              mergedToleranceMinor: v.merged?.toleranceMinor.toString() ?? null,
              noMergeReason: v.noMergeReason,
            },
            ...(kind === 'balance_down' ? {
              hint: '如为商户出金:到「法币渠道对账 → 余额粗核」登记这笔出金并经第二人批准;批准后在差错台以「登记为商户出金」关闭 —— '
                + '该窗口已生效登记合计与差额在容差内时一人即可关,否则仍需复核',
            } : {}),
            detectedBy: 'SCHEDULED', detectedByLabel: 'D06 法币余额粗核',
          },
          diffMinor: v.own.diffMinor, diffUnit: adapter.currency, windowDay: d,
          actor: null, actorLabel: '系统(D06 法币余额粗核)',
        });
        if (res.created) built++;
      } catch (err) {
        // 乐观锁冲突 = 另一轮正同时复现同一张单,那一方已经记上了(与 D05 同一口径)。
        // 唯一约束冲突 = 另一轮同时**首次**建同一张单、先提交了:先按 (租户, 去重键) 查到那一张再跳过,
        // 查不到就原样抛(不是「撞了就当成功」)。其余错误原样抛。
        const raced = err instanceof ReconExceptionConflictError
          || (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
            && !!(await prisma.reconException.findUnique({
              where: { tenantId_dedupeKey: { tenantId: tenant.id, dedupeKey: d06DedupeKey(kind, channel, d) } }, select: { id: true },
            })));
        if (!raced) throw err;
      }
    }

    const f = runFacts(v);
    await recordRun({
      tenantId: tenant.id, dimension, windowDate: d, trigger: 'SCHEDULED', sourceKind: 'THIRD_PARTY',
      consistentCount: f.consistent, mismatchCount: f.mismatch, unresolvableCount: f.unresolvable, pendingCount: f.pending,
      expectedCount: 1, scannedCount: f.scanned, unresolvableReason: f.reason, startedAt, finishedAt: new Date(),
    });
    if (isFinalVerdict(v)) finalDone.add(d);
    anyRun.add(d);
    windows.push({ windowDate: d, status: v.status });
  }
  return { windows, builtExceptions: built };
}

// ── 调度本体 ─────────────────────────────────────────────────────────────────────

/**
 * 每小时一轮:逐租户、逐「余额查询 ✅ 且余额粗核已实现」的法币通道,先拍快照(到点才拍)再判窗口。
 * `onlyTenantIds`:**只 E2E 用**(共享测试库上不扫别的会话的租户,L-189)。
 */
export async function runFiatBalanceReconSweep(
  now = new Date(), opts: { onlyTenantIds?: string[] } = {},
): Promise<D06SweepSummary> {
  const realStart = Date.now();
  const observedAt = () => new Date(now.getTime() + (Date.now() - realStart));
  const entries: D06SweepEntry[] = [];
  const fail = failureNoter();
  const tenants = await prisma.tenant.findMany({
    where: { status: 'ACTIVE', ...(opts.onlyTenantIds ? { id: { in: opts.onlyTenantIds } } : {}) },
    orderBy: { id: 'asc' },
  });
  for (const tenant of tenants) {
    try {
      for (const adapter of FIAT_CHANNEL_ADAPTERS) {
        if (!fiatBalanceReconReady(adapter.channel)) continue; // 没声明余额粗核的通道不跑(§2.7 约束 2)
        const query = queryOf(adapter.channel);
        if (!query?.queryBalance) continue;
        const has = await prisma.depositOrder.findFirst({ where: { tenantId: tenant.id, method: 'FIAT', channel: adapter.channel }, select: { id: true } });
        if (!has) continue; // 这个租户从没用过这个通道(与 D05 同一口径)
        try {
          const snapshot = await takeBalanceSnapshotIfDue(tenant, adapter, query, now, observedAt);
          const { windows, builtExceptions } = await judgeBalanceWindowsFor(tenant, adapter, now);
          entries.push({ tenantId: tenant.id, channel: adapter.channel, snapshot, windows, builtExceptions });
        } catch (e) {
          fail.noteItem(e);
        }
      }
    } catch (e) {
      fail.note(e);
    }
  }
  return {
    ranAt: now.toISOString(), entries,
    snapshotsTaken: entries.filter((e) => e.snapshot === 'taken').length,
    snapshotFailures: entries.filter((e) => e.snapshot === 'failed').length,
    builtExceptions: entries.reduce((n, e) => n + e.builtExceptions, 0),
    ...failureSummary(fail),
  };
}
