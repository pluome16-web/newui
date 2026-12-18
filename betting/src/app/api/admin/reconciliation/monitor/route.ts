import { adminScope } from '@/lib/adminScope';
import { prisma } from '@/lib/prisma';
import { fromMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { tenantById } from '@/lib/tenant';
import { custodyView, liveNetworks } from '@/lib/custody';
import { networkConfig, familyOf } from '@/lib/networks';
import { chainLagSeconds, classifyLag } from '@/lib/chainLagSpec';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import type { DepositNetwork } from '@prisma/client';
import { findStuckQueued, countStuckQueued, findStuckSent, countStuckSent, STUCK_LIST_TAKE } from '@/lib/payoutStuck';
import { longConfirmingWhere as buildLongConfirmingWhere } from '@/lib/depositStuck';
import { checkFuelLevels } from '@/lib/fuelMonitor';

// 「资金监控」页(T2,PRD 2026-09-22-reconciliation-system §5.1;战役「对账优化」T29)。
// 回答运营一个问题:**现在**有没有钱卡住?链、签名器、燃料够不够?
//
// 从旧的租户对账页(`api/admin/reconciliation/funds/route.ts`)搬来 —— 这里是搬家后的
// **唯一**判定口径:卡单三线继续调 `payoutStuck.ts` / `depositStuck.ts` 同一份 where
// (T27 已焊死「列表与笔数同一份条件」,这里不重写)。旧接口对应的字段已删除(见该文件),
// 不许两处各算一次。

const STUCK_QUEUED_MIN = 15; // approved+debited but not broadcast
const STUCK_SENT_MIN = 30;   // broadcast but not confirmed
const LONG_CONFIRMING_MIN = 30; // deposit seen but stuck confirming
const WATCH_STALE_MIN = 3;   // no watcher tick → likely down

// 签名器心跳(T29 §1 第 4 条):`custody.ts` 的 `observedAt` 只在**国库地址变化时**才写
// (`noteObservedTreasury` 文件头「值变了才写库」),**不是**每次领单都刷新 —— 核实过,
// 不能拿它当心跳,这里也没有新加写入点。真正每次轮询都写的是 `api/internal/payouts/route.ts`
// 的 `GET` 那句 `systemState.upsert({ key: 'signer:<tenantId>' })`(已存在,服务状况页的
// `heartbeat('signer:<tenantId>')` 用的就是它),本页复用同一个 key,不新增写入点。
// 门槛 = 签名器轮询间隔 × 3(`scripts/payout-signer.mjs:38` 默认 `PAYOUT_INTERVAL_MS=15000`)。
const SIGNER_POLL_MS = 15_000;
const SIGNER_STALE_MS = SIGNER_POLL_MS * 3;

export async function GET() {
  try {
    const { operator, tenantFilter } = await adminScope('recon.manage', { tenantOnly: true });
    const tid = operator.tenantId ?? '';
    const now = Date.now();
    const ago = (min: number) => new Date(now - min * 60_000);
    const nowDate = new Date(now);

    // 三条异常线的 where **各自只写一份**,列表与计数共用(与旧接口搬家前同一份纪律)。
    const stuckQueuedOlderThan = ago(STUCK_QUEUED_MIN);
    const stuckSentOlderThan = ago(STUCK_SENT_MIN);
    const longConfirmingWhere = buildLongConfirmingWhere(tenantFilter, ago(LONG_CONFIRMING_MIN));

    const tenant = await tenantById(tid);
    if (!tenant) return jsonError('租户不存在', 404);

    const [
      stuckQueued, stuckQueuedTotal, stuckSent, stuckSentTotal, longConfirming, longConfirmingTotal,
      cursors, scanStatus, heartbeat, signerHeartbeatRow, extAcc, sweepMismatchCount, fuelRows,
    ] = await Promise.all([
      findStuckQueued(tenantFilter, stuckQueuedOlderThan, nowDate),
      countStuckQueued(tenantFilter, stuckQueuedOlderThan, nowDate),
      findStuckSent(tenantFilter, stuckSentOlderThan),
      countStuckSent(tenantFilter, stuckSentOlderThan),
      prisma.depositOrder.findMany({ where: longConfirmingWhere, take: STUCK_LIST_TAKE, orderBy: { updatedAt: 'asc' }, select: { id: true, network: true, address: true, txHash: true, updatedAt: true } }),
      prisma.depositOrder.count({ where: longConfirmingWhere }),
      prisma.chainCursor.findMany({ where: { ...tenantFilter } }),
      prisma.chainScanStatus.findMany({ where: { ...tenantFilter } }),
      prisma.systemState.findUnique({ where: { key: 'watch:lastTick' } }),
      prisma.systemState.findUnique({ where: { key: `signer:${tid}` } }),
      // updatedAt = 快照时刻(system-balance-rollup 每 5 分钟重算)。
      prisma.account.findFirst({ where: { ...tenantFilter, type: 'EXTERNAL', currency: ACCOUNT_CURRENCY }, select: { balance: true, updatedAt: true } }),
      // 归集验真未处置计数(搬家前在旧页「需要关注」提醒里,一起搬过来 —— 它答的正是
      // 「现在有没有钱卡住」,不是「账对不对」)。
      prisma.sweepRecord.count({ where: { ...tenantFilter, status: 'MISMATCH', acknowledgedAt: null } }),
      checkFuelLevels(tenant),
    ]);

    const usd = (c: bigint | null | undefined) => fromMinorUnits(c ?? 0n, ACCOUNT_CURRENCY);
    const linkTx = (n: string | null, h: string | null) => (n && h ? (networkConfig(n as DepositNetwork).explorerTx + h) : null);
    const linkAddr = (n: string | null, a: string | null) => (n && a ? (networkConfig(n as DepositNetwork).explorerAddress + a) : null);

    const watchStale = heartbeat ? (now - heartbeat.updatedAt.getTime()) / 60_000 > WATCH_STALE_MIN : true;
    const hotAddresses = await prisma.depositAddress.count({ where: { ...tenantFilter, watchUntil: { gt: nowDate } } });

    const signerConfigured = custodyView(tenant).payoutSecretSet === true;
    // 三态:未启用(没配密钥,不是红)· 正常(轮询间隔 × 3 内有心跳)· 停了(超过阈值或压根没心跳过)。
    const signerHeartbeat: { state: 'unconfigured' | 'ok' | 'stale'; lastSeenAt: string | null } = !signerConfigured
      ? { state: 'unconfigured', lastSeenAt: null }
      : signerHeartbeatRow && now - signerHeartbeatRow.updatedAt.getTime() <= SIGNER_STALE_MS
        ? { state: 'ok', lastSeenAt: signerHeartbeatRow.updatedAt.toISOString() }
        : { state: 'stale', lastSeenAt: signerHeartbeatRow?.updatedAt.toISOString() ?? null };

    return jsonOk({
      externalBalance: usd(extAcc?.balance ?? 0n),
      externalAsOf: extAcc?.updatedAt ?? null,
      anomalies: {
        stuckQueuedTotal, stuckSentTotal, longConfirmingTotal,
        stuckQueued: stuckQueued.map((t) => {
          const anchor = t.payoutFirstClaimedAt ?? t.updatedAt;
          return {
            id: t.id, payoutStatus: t.payoutStatus, usd: usd(t.amount), network: t.network,
            addressUrl: linkAddr(t.network, t.toAddress), minutes: Math.round((now - anchor.getTime()) / 60_000),
            anchorSource: t.payoutFirstClaimedAt ? ('firstClaimed' as const) : ('updatedAt' as const),
          };
        }),
        stuckSent: stuckSent.map((t) => {
          const m = (t.metadata as Record<string, unknown> | null) ?? {};
          return { id: t.id, payoutStatus: t.payoutStatus, usd: usd(t.amount), network: t.network, txUrl: linkTx(t.network, t.txHash), minutes: Math.round((now - t.updatedAt.getTime()) / 60_000), note: typeof m.payoutCheckNote === 'string' ? m.payoutCheckNote : null };
        }),
        longConfirming: longConfirming.map((d) => ({ id: d.id, network: d.network, txUrl: linkTx(d.network, d.txHash), minutes: Math.round((now - d.updatedAt.getTime()) / 60_000) })),
      },
      sweep: { mismatchCount: sweepMismatchCount },
      health: {
        watcherLastTick: heartbeat?.updatedAt ?? null,
        watcherStale: watchStale,
        chains: liveNetworks(tenant).map((network) => {
          const c = cursors.find((x) => x.network === network);
          const st = scanStatus.find((x) => x.network === network);
          const lagSec = chainLagSeconds({
            family: familyOf(network), lagSeconds: st?.lagSeconds ?? null, lagMeasuredAt: st?.lagMeasuredAt ?? null,
            cursorUpdatedAt: c?.updatedAt ?? null, nowMs: now,
          });
          return {
            network,
            label: networkConfig(network).label,
            lastScannedBlock: c ? Number(c.lastScannedBlock) : null,
            advancedAt: c?.updatedAt ?? null,
            advancedStaleMin: c ? Math.round((now - c.updatedAt.getTime()) / 60_000) : null,
            attemptedAt: st?.attemptedAt ?? null,
            outcome: st?.outcome ?? null,
            detail: st?.detail ?? null,
            lagSec,
            lagStatus: lagSec !== null && hotAddresses > 0 ? classifyLag(lagSec) : null,
          };
        }),
        signerConfigured,
        signerHeartbeat,
        thresholds: { stuckQueuedMin: STUCK_QUEUED_MIN, stuckSentMin: STUCK_SENT_MIN, watchStaleMin: WATCH_STALE_MIN, signerStaleMs: SIGNER_STALE_MS },
      },
      fuel: fuelRows,
    });
  } catch (e) {
    if (e instanceof Error && e.message === 'FORBIDDEN') return jsonError('无权限', 403);
    return handleError(e);
  }
}
