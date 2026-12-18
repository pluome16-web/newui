import { adminScope } from '@/lib/adminScope';
import { prisma } from '@/lib/prisma';
import { fromMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { networkConfig, ALL_NETWORKS } from '@/lib/networks';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import type { DepositNetwork, Prisma } from '@prisma/client';

/**
 * 归集记录(PRD sweep-ops-page 块 3;2026-09-03 用户拍板改**批次视图**):
 * 主列表按 (批次 runId, 链) 汇总 —— 一趟归集一条,展开(`?detail=1`)看该批明细。
 * 批次是**真事实**(签名器每次启动生成、随回报上传),不是按时间猜的;
 * 没有批次号的行(链上补录捕回、加批次号之前的早期回报)归「未分批次」一组。
 *
 * 分页在 DB 层(groupBy + orderBy 聚合 + skip/take)—— 批次数随归集次数无界增长,
 * 全量拉再内存分页是 C-22 那个形态。
 */

export async function GET(req: Request) {
  try {
    const { tenantFilter } = await adminScope('recon.manage', { tenantOnly: true });
    const url = new URL(req.url);
    const network = url.searchParams.get('network');
    const netWhere = network && ALL_NETWORKS.includes(network as DepositNetwork)
      ? { network: network as DepositNetwork } : {};
    const usd = (c: bigint | null | undefined) => fromMinorUnits(c ?? 0n, ACCOUNT_CURRENCY);

    // ── 明细模式:一个批次里的每一笔(弹窗视图,2026-09-03 用户拍板)────────────
    // 服务端分页 + 按 txHash / 地址查询 —— 「未分批次」组会随补录无界增长,
    // take:500 那版防呆上限就是截断(C-22:截断 = 运营够不着 = 能力消失)。
    if (url.searchParams.get('detail') === '1') {
      const runIdParam = url.searchParams.get('runId'); // '__none__' = 未分批次组
      if (!netWhere.network) return jsonError('明细要指定链');
      const page = Math.max(1, Number(url.searchParams.get('page') ?? '1') || 1);
      const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize') ?? '20') || 20));
      const q = (url.searchParams.get('q') ?? '').trim();
      const where: Prisma.SweepRecordWhereInput = {
        ...tenantFilter, ...netWhere,
        runId: runIdParam === '__none__' ? null : (runIdParam ?? undefined),
        // 查询按「哪一段都行」的子串匹配,大小写不敏感(库里地址是 checksum 形态,
        // 运营常从浏览器复制小写 —— 精确匹配会把合法查询查成 0 条,R5 同一形态)。
        ...(q ? {
          OR: [
            { txHash: { contains: q, mode: 'insensitive' } },
            { fromAddress: { contains: q, mode: 'insensitive' } },
            { toAddress: { contains: q, mode: 'insensitive' } },
          ],
        } : {}),
      };
      const [total, rows] = await Promise.all([
        prisma.sweepRecord.count({ where }),
        prisma.sweepRecord.findMany({
          where, orderBy: { createdAt: 'desc' },
          skip: (page - 1) * pageSize, take: pageSize,
        }),
      ]);
      const cfg = networkConfig(netWhere.network);
      // T35:MISMATCH 行关联的 D03 差错单(有就带 id,给「查看明细」表也能点到差错台)。
      const mismatchIds = rows.filter((r) => r.status === 'MISMATCH').map((r) => r.id);
      const excBySweepId = mismatchIds.length === 0 ? new Map<string, string>() : new Map(
        (await prisma.reconException.findMany({
          where: { ...tenantFilter, dimension: 'D03', sweepId: { in: mismatchIds } },
          select: { id: true, sweepId: true },
        })).map((e) => [e.sweepId as string, e.id]),
      );
      return jsonOk({
        total, page, pageSize,
        rows: rows.map((r) => {
          const tk = cfg.tokens.find((t) => t.contract.toLowerCase() === r.tokenContract.toLowerCase());
          return {
            id: r.id,
            tokenSymbol: tk?.symbol ?? (r.tokenContract ? r.tokenContract.slice(0, 10) + '…' : '—'),
            usd: usd(r.usdCents),
            fromAddress: r.fromAddress, toAddress: r.toAddress,
            txHash: r.txHash, txUrl: cfg.explorerTx + r.txHash,
            status: r.status, source: r.source,
            verifyNote: r.verifyNote, acknowledgedAt: r.acknowledgedAt, at: r.createdAt,
            exceptionId: excBySweepId.get(r.id) ?? null,
          };
        }),
      });
    }

    // ── 批次模式(默认)────────────────────────────────────────────────────
    const page = Math.max(1, Number(url.searchParams.get('page') ?? '1') || 1);
    const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize') ?? '20') || 20));
    const where: Prisma.SweepRecordWhereInput = { ...tenantFilter, ...netWhere };

    const [groups, totalGroups] = await Promise.all([
      prisma.sweepRecord.groupBy({
        by: ['runId', 'network'],
        where,
        _sum: { usdCents: true }, _count: { _all: true },
        _min: { createdAt: true }, _max: { createdAt: true },
        orderBy: { _max: { createdAt: 'desc' } },
        skip: (page - 1) * pageSize, take: pageSize,
      }),
      prisma.sweepRecord.groupBy({ by: ['runId', 'network'], where }).then((g) => g.length),
    ]);

    // 页内各批次的验真状态与来源分桶(一页最多 100 组,一条 groupBy 就够,不逐组查)。
    const keys = groups.map((g) => ({ runId: g.runId, network: g.network }));
    const statusRows = keys.length === 0 ? [] : await prisma.sweepRecord.groupBy({
      by: ['runId', 'network', 'status', 'source'],
      where: { ...where, OR: keys.map((k) => ({ runId: k.runId, network: k.network })) },
      _count: { _all: true },
    });
    const bucket = (runId: string | null, network: DepositNetwork) =>
      statusRows.filter((s) => s.runId === runId && s.network === network);

    return jsonOk({
      total: totalGroups, page, pageSize,
      batches: groups.map((g) => {
        const b = bucket(g.runId, g.network);
        const n = (f: (s: (typeof b)[number]) => boolean) => b.filter(f).reduce((a, s) => a + s._count._all, 0);
        return {
          // '__none__' 是明细查询用的哨兵值 —— null 进不了 query string
          runId: g.runId ?? '__none__',
          isBatch: g.runId !== null,
          network: g.network, label: networkConfig(g.network).label,
          count: g._count._all,
          usd: usd(g._sum.usdCents),
          firstAt: g._min.createdAt, lastAt: g._max.createdAt,
          pending: n((s) => s.status === 'PENDING'),
          mismatch: n((s) => s.status === 'MISMATCH'),
          verified: n((s) => s.status === 'VERIFIED'),
          chainSourced: n((s) => s.source === 'chain'),
        };
      }),
    });
  } catch (e) {
    if (e instanceof Error && e.message === 'FORBIDDEN') return jsonError('无权限', 403);
    return handleError(e);
  }
}
