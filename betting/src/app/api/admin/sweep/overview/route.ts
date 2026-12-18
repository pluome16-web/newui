import { adminScope } from '@/lib/adminScope';
import { prisma } from '@/lib/prisma';
import { fromMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { networkConfig } from '@/lib/networks';
import { liveNetworks } from '@/lib/custody';
import { tenantById } from '@/lib/tenant';
import { fundedDepositTargets } from '@/lib/fundedAddresses';
import { readChainSnapshot, rescanState } from '@/lib/sweepByChain';
import { snapshotTotalCents, chainsWithSkeletons } from '@/lib/sweepByChainSpec';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import type { DepositNetwork } from '@prisma/client';

// 「资金归集」页的读侧(PRD 2026-09-02-sweep-ops-page):按链待归集 + 归集状态。
// 按链的数**只读 `sweep-bychain` 快照**(S1 单源)—— 不读 `solvency:` 里的 unswept,
// 不现场扫链(重查走 /rescan 异步触发)。

export async function GET() {
  try {
    const { operator, tenantFilter } = await adminScope('recon.manage', { tenantOnly: true });
    const tid = operator.tenantId ?? '';
    const usd = (c: bigint | null | undefined) => fromMinorUnits(c ?? 0n, ACCOUNT_CURRENCY);

    const [snap, sweptAgg, lastSweep, pendingCount, mismatches] = await Promise.all([
      readChainSnapshot(tid),
      // 「累计已归集」排除验真失败(R7):验过是假的还计入 = 假数字继续抬累计。
      prisma.sweepRecord.aggregate({ where: { ...tenantFilter, status: { not: 'MISMATCH' } }, _sum: { usdCents: true }, _count: { _all: true } }),
      prisma.sweepRecord.findFirst({ where: { ...tenantFilter }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
      prisma.sweepRecord.count({ where: { ...tenantFilter, status: 'PENDING' } }),
      prisma.sweepRecord.findMany({
        where: { ...tenantFilter, status: 'MISMATCH', acknowledgedAt: null },
        orderBy: { createdAt: 'desc' }, take: 20,
        select: { id: true, network: true, fromAddress: true, txHash: true, usdCents: true, verifyNote: true, createdAt: true },
      }),
    ]);
    // T35:MISMATCH 行关联的 D03 差错单(有就带 id/状态,给页面显示单号 + 「已提交复核」;
    // 存量行(建单这套逻辑上线之前验真出来的)还没有单,前端按 sweep-ack 找到或建出单处理)。
    const excBySweepId = mismatches.length === 0 ? new Map<string, { id: string; status: string }>() : new Map(
      (await prisma.reconException.findMany({
        where: { ...tenantFilter, dimension: 'D03', sweepId: { in: mismatches.map((m) => m.id) } },
        select: { id: true, status: true, sweepId: true },
      })).map((e) => [e.sweepId as string, { id: e.id, status: e.status }]),
    );

    // 候选链补骨架(2026-09-03 实撞):部署首日快照还不存在,而重查按钮长在链行上 ——
    // 没快照就没行、没行就没按钮,第一次永远只能等每日轮。骨架行 = 「还没查过」,
    // 金额不显示 0(0 和没查过是两回事),重查照常可点。
    const tenant = await tenantById(tid);
    const funded = tenant ? await fundedDepositTargets(tid) : [];
    const live = tenant ? liveNetworks(tenant) : [];
    const candidates = [...new Set<DepositNetwork>([...live, ...funded.map((f) => f.network)])]
      .map((n) => ({ network: n, disabled: !live.includes(n) }));

    // 每链的重查节流状态(页面要显示「N 秒后可再查」)。
    const chains = await Promise.all(chainsWithSkeletons(snap, candidates).map(async (c) => {
      const cfg = networkConfig(c.network);
      const rs = await rescanState(tid, c.network);
      const shared = { label: cfg.label, rescanAllowed: rs.allowed, rescanRemainSec: rs.remainSec };
      if (c.at === null) {
        // 骨架行:还没查过。字段形状与真行对齐,金额类给 null 让前端显示「还没查过」。
        return {
          network: c.network, disabled: c.disabled, failed: false, failReason: null, at: null,
          unsweptUsd: null, addressCount: null, top: [], dustCount: 0, dustUsd: null, ...shared,
        };
      }
      return {
        ...c,
        ...shared,
        unsweptUsd: usd(BigInt(c.unsweptCents)),
        dustUsd: usd(BigInt(c.dustCents)),
        top: c.top.map((a) => ({
          ...a,
          usd: usd(BigInt(a.cents)),
          tokens: a.tokens.map((t) => ({ symbol: t.symbol, usd: usd(BigInt(t.cents)) })),
          explorerUrl: cfg.explorerAddress + a.address,
        })),
      };
    }));

    const linkTx = (n: DepositNetwork | null, h: string | null) => (n && h ? networkConfig(n).explorerTx + h : null);
    return jsonOk({
      // snapshot 为 null = 还没核对过(S5 空态:「还没核对过」,不是 0)
      hasSnapshot: snap !== null,
      totalUnsweptUsd: usd(snapshotTotalCents(snap)),
      chains,
      swept: {
        sweptUsd: usd(sweptAgg._sum.usdCents ?? 0n),
        sweptCount: sweptAgg._count._all,
        lastSweptAt: lastSweep?.createdAt ?? null,
        pendingCount,
        mismatches: mismatches.map((m) => {
          const exc = excBySweepId.get(m.id) ?? null;
          return {
            id: m.id, network: m.network, fromAddress: m.fromAddress,
            txUrl: linkTx(m.network, m.txHash), txHash: m.txHash,
            usd: usd(m.usdCents), note: m.verifyNote, at: m.createdAt,
            exceptionId: exc?.id ?? null, exceptionPendingReview: exc?.status === 'PENDING_REVIEW',
          };
        }),
      },
    });
  } catch (e) {
    if (e instanceof Error && e.message === 'FORBIDDEN') return jsonError('无权限', 403);
    return handleError(e);
  }
}
