import 'server-only';
import { prisma } from './prisma';
import { parseFundsPage, dateRangeToUtc, mergeFetchSize } from './fundsListSpec';
import { fromMinorUnits, ACCOUNT_CURRENCY } from './money';
import { networkConfig } from './networks';
import type { DepositNetwork, DepositOrder, Transaction } from '@prisma/client';

/**
 * 交易记录(充值 + 提现合并流水)的**读侧**。2026-08-27 从
 * `api/admin/transactions/route.ts` 的 GET 里原样搬出来。
 *
 * 搬它的理由与 `adminUserList` / `adminRiskList` 相同:页面(服务端组件)要直出首屏,
 * 就得能直接调这段逻辑,而服务端组件不能反过来 HTTP 调自己的接口。
 * **只有一份实现**,接口与页面都调这里。
 *
 * ⚠️ **排序必须在转 ISO 字符串之前做**:合并两个来源之后靠 `createdAt.getTime()` 排,
 * 先转字符串的话这一行会当场坏掉(字符串没有 getTime),而 ISO 串按字典序排
 * 「碰巧」也是对的 —— 那种「改坏了但结果还对」的写法最危险,下一次换个时区格式就翻车。
 * 所以:先用 Date 排完、截断,最后一步才转字符串(前端类型是 `string`)。
 */
export async function listAdminTransactions(args: {
  tenantFilter: { tenantId?: string };
  /** 'DEPOSIT' | 'WITHDRAWAL' | null(不筛) */
  type?: string | null;
  /** 用户名模糊匹配 */
  user?: string | null;
  /** 单号前缀 / txHash 包含 */
  q?: string | null;
  /** 分页与日期区间(2026-08-30,口径见 `fundsListSpec`)。 */
  page?: string | null;
  pageSize?: string | null;
  from?: string | null;
  to?: string | null;
  tzOffsetMin?: number;
}) {
  const { tenantFilter } = args;
  const { skip, take, page, pageSize } = parseFundsPage(args.page, args.pageSize);
  const created = dateRangeToUtc(args.from, args.to, args.tzOffsetMin ?? 480);
  // 每源取多少 —— 见 `mergeFetchSize` 的说明(不是 take,也不是固定 100)。
  const fetchSize = mergeFetchSize(skip, take);
  const type = args.type ?? null;
  const userQuery = (args.user || '').trim();
  const q = (args.q || '').trim();

  // Resolve username → userIds (tenant-scoped) when filtering by user.
  let userIds: string[] | null = null;
  if (userQuery) {
    const us = await prisma.user.findMany({
      where: { ...tenantFilter, username: { contains: userQuery, mode: 'insensitive' } },
      select: { id: true },
    });
    userIds = us.map((u) => u.id);
    // 查无此人 ≠ 不筛。少了这一条会退化成「列出全部」,而运营以为自己在看某个人的流水。
    if (userIds.length === 0) return { transactions: [], total: 0, page, pageSize };
  }

  const wantDep = !type || type === 'DEPOSIT';
  const wantWd = !type || type === 'WITHDRAWAL';

  // **筛选面只写一次**,列表与计数共用 —— 各写一遍会出现「页脚说 328 笔,翻到底只有 300」。
  const depWhere = {
    ...tenantFilter,
    ...(userIds ? { userId: { in: userIds } } : {}),
    ...(q ? { OR: [{ id: { startsWith: q } }, { txHash: { contains: q } }] } : {}),
    ...(created.gte || created.lt ? { createdAt: created } : {}),
  };
  const wdWhere = { ...depWhere, type: 'WITHDRAWAL' as const };

  const [deposits, withdrawals, depTotal, wdTotal] = await Promise.all([
    wantDep
      ? prisma.depositOrder.findMany({ where: depWhere, orderBy: { createdAt: 'desc' }, take: fetchSize })
      : Promise.resolve([] as DepositOrder[]),
    wantWd
      ? prisma.transaction.findMany({ where: wdWhere, orderBy: { createdAt: 'desc' }, take: fetchSize })
      : Promise.resolve([] as Transaction[]),
    wantDep ? prisma.depositOrder.count({ where: depWhere }) : Promise.resolve(0),
    wantWd ? prisma.transaction.count({ where: wdWhere }) : Promise.resolve(0),
  ]);

  // Usernames for both sets in one lookup.
  const uids = [...new Set([...deposits.map((d) => d.userId), ...withdrawals.map((w) => w.userId)])];
  const users = uids.length
    ? await prisma.user.findMany({ where: { id: { in: uids }, ...tenantFilter }, select: { id: true, username: true } })
    : [];
  const nameById = new Map(users.map((u) => [u.id, u.username]));

  const netLabel = (n: string | null) => (n ? networkConfig(n as DepositNetwork).label : null);
  const txUrl = (n: string | null, h: string | null) => (n && h ? networkConfig(n as DepositNetwork).explorerTx + h : null);

  const depRows = deposits.map((d) => ({
    id: d.id,
    kind: 'DEPOSIT' as const,
    username: nameById.get(d.userId) ?? d.userId,
    channel: d.method === 'CRYPTO' ? (netLabel(d.network) ?? '加密') : (d.channel || '法币'),
    status: d.status as string,
    // 已入账显示 USD;未入账显示申请金额+币种
    amount: d.creditedUsdCents != null ? fromMinorUnits(d.creditedUsdCents, ACCOUNT_CURRENCY) : d.requestedAmount,
    currency: d.creditedUsdCents != null ? ACCOUNT_CURRENCY : d.requestedCurrency,
    network: d.network,
    networkLabel: netLabel(d.network),
    txHash: d.txHash,
    txUrl: txUrl(d.network, d.txHash),
    createdAt: d.createdAt,
  }));

  const wdRows = withdrawals.map((w) => ({
    id: w.id,
    kind: 'WITHDRAWAL' as const,
    username: nameById.get(w.userId) ?? w.userId,
    channel: w.network ? (netLabel(w.network) ?? '加密') : (w.provider || '—'),
    status: w.status as string,
    amount: fromMinorUnits(w.amount, w.currency),
    currency: w.currency,
    network: w.network,
    networkLabel: netLabel(w.network),
    txHash: w.txHash,
    txUrl: txUrl(w.network, w.txHash),
    createdAt: w.createdAt,
  }));

  // **合并后再切这一页**。每源取 `skip + take` 条:合并序里第 `[skip, skip+take)` 段的行,
  // 在任一源内部的排名都不可能超过 `skip+take` —— 取这么多既够也不漏。
  // ⚠️ 各取 `take` 条是**错的**(某一源在这页占了 18 条时另一源会漏行);
  // 各取固定 100 条是改造前那种(整个列表封顶 100,而且没有任何提示)。
  const merged = [...depRows, ...wdRows]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(skip, skip + take);

  // 最后一步才转字符串(理由见文件头注释)。
  return {
    transactions: merged.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
    // 总数 = 两源之和,**按全集算**。
    total: depTotal + wdTotal, page, pageSize,
  };
}
