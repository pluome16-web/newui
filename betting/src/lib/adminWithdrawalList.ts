import 'server-only';
import { z } from 'zod';
import { prisma } from './prisma';
import { approveWithdrawal, rejectWithdrawal, markPayoutSent, failPayout, WithdrawalError } from './withdrawals';
import { fromMinorUnits, ACCOUNT_CURRENCY } from './money';
import { networkConfig } from './networks';
import { requireApproval, pendingTargets } from './approvals';
import { parseFundsPage, dateRangeToUtc } from './fundsListSpec';

/**
 * 「风控」列的三档(2026-09-18 T05,盘点 #26)。**口径只在这一处**,页面只按结果画标签:
 * · `review`  —— 被风控标记、还在待审:要人核实后才能放行(「需审核」);
 * · `flagged` —— 曾被标记、已经不在待审了:放行了(`clearedBy` 是谁放的),或者没放行就被拒 / 取消了
 *   (「曾标记」,悬停说是谁放行的,或者没放行);
 * · `none`    —— 从没被标记过(「—」)。
 *
 * 为什么要这一档:放行时 `approveWithdrawal` 把 `riskReview` 清成 false、另写 `riskClearedBy`
 * (`withdrawals.ts` 放行那一句),而列表原来**只在 `riskReview` 为真时**才显示标记 ——
 * 于是放行过的单子与从没被标记过的单子长得一模一样,「谁顶着风控放行的」只能去翻审计日志。
 * 被拒绝的标记单反过来:`riskReview` 留着 true,原来仍显示「需审核」,而它已经不需要谁审了。
 *
 * 「曾被标记」的证据有四样,任一即算:`riskReview` · `riskClearedBy` · `reviewReasons` 非空 · `riskType`
 * (`riskType` 与 `riskReview` 只由 `markWithdrawalForReview` 同时写入,存量单可能只有单值那一个)。
 */
export type WithdrawalRiskMark = 'review' | 'flagged' | 'none';
export function withdrawalRiskMark(meta: Record<string, unknown>, status: string): {
  mark: WithdrawalRiskMark;
  clearedBy: string | null;
  /** 这一档的一句话处置说明(列表悬停与详情抽屉共用):待审「请核实后再放行」、放行过的「由 X 放行」。 */
  note: string;
} {
  const clearedBy = typeof meta.riskClearedBy === 'string' && meta.riskClearedBy ? meta.riskClearedBy : null;
  if (meta.riskReview === true && status === 'PENDING') return { mark: 'review', clearedBy: null, note: '请核实后再放行' };
  const everFlagged = meta.riskReview === true
    || clearedBy !== null
    || (Array.isArray(meta.reviewReasons) && meta.reviewReasons.length > 0)
    || (typeof meta.riskType === 'string' && meta.riskType !== '');
  if (!everFlagged) return { mark: 'none', clearedBy: null, note: '' };
  // 没有放行人时分两种:没放行就结束了(被拒 / 撤销,状态是 CANCELLED),或者放行了却没留名
  // (早于 `riskClearedBy` 的存量单)。后者**不许**说成「未放行」—— 那是反话。
  const note = clearedBy ? `由 ${clearedBy} 放行` : status === 'CANCELLED' ? '未放行' : '放行人未记录';
  return { mark: 'flagged', clearedBy, note };
}

/**
 * 提现单列表的**读侧**。2026-08-27 从 `api/admin/withdrawals/route.ts` 的 GET 里原样搬出来
 * (页面要服务端直出首屏,而服务端组件不能 HTTP 调自己的接口)。**只有一份实现**。
 *
 * 日期与 BigInt **不在这里转** —— 由调用方页面统一过一遍 `toJsonSafe`
 * (与接口的 `jsonOk` 是同一个序列化器,由构造保证两条路同形)。
 */
export async function listAdminWithdrawals(args: {
  tenantFilter: { tenantId?: string };
  status?: string | null;
  payout?: string | null;
  user?: string | null;
  id?: string | null;
  /** 分页(2026-08-30)。不传 = 第一页 —— 服务端直出首屏时就是这么用的。 */
  page?: string | null;
  pageSize?: string | null;
  /** 日期区间(`YYYY-MM-DD`,按**租户时区**解释,见 `fundsListSpec.dateRangeToUtc`)。 */
  from?: string | null;
  to?: string | null;
  tzOffsetMin?: number;
}) {
  const { tenantFilter } = args;
  const { skip, take, page, pageSize } = parseFundsPage(args.page, args.pageSize);
  const created = dateRangeToUtc(args.from, args.to, args.tzOffsetMin ?? 480);

    const status = args.status || 'PENDING';
    const payout = args.payout; // e.g. QUEUED/SENT for the on-chain payout queue
    const userQuery = (args.user || '').trim();
    const idQuery = (args.id || '').trim();
    // **筛选面只写一次**,列表与总数共用 —— 各写一遍的形态是
    // 「页脚说 328 笔,翻到底只有 300 笔」。
    const where = {
      ...tenantFilter, type: 'WITHDRAWAL' as const,
      ...(payout ? { payoutStatus: payout as never } : status !== 'ALL' ? { status: status as never } : {}),
      ...(userQuery ? { user: { username: { contains: userQuery, mode: 'insensitive' as const } } } : {}),
      ...(idQuery ? { OR: [{ id: { startsWith: idQuery } }, { txHash: { contains: idQuery } }] } : {}),
      ...(created.gte || created.lt ? { createdAt: created } : {}),
    };
    // **总数按全集算**,不是按当前页 —— 前端要靠它才知道还有多少页可翻。
    const [rows, total] = await Promise.all([
      prisma.transaction.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip, take,
        include: { user: { select: { username: true, displayName: true, valueBand: true } } },
      }),
      prisma.transaction.count({ where }),
    ]);
    // 「哪些正在审批中」—— 去重的**界面一半**。甲提交放行申请后这笔仍是 PENDING,
    // 乙看不出有人已经在办,会再点一次(数据层唯一约束会挡住,但那时乙已经白点了,
    // 而且报错看起来像系统故障)。
    const inApproval = tenantFilter.tenantId
      ? await pendingTargets(tenantFilter.tenantId, 'withdrawal.approve', rows.map((t) => t.id))
      : new Set<string>();

    return {
      withdrawals: rows.map((t) => {
        const meta = (t.metadata as Record<string, unknown> | null) ?? {};
        const cfg = t.network ? networkConfig(t.network) : null;
        // 存疑单(PRD 2026-09-11 payout-disputed):结案后记录的旧哈希挪到 disputedTxHash,
        // txHash 换成真实付款(或清空)—— 旧哈希不回显的话,「这张单曾经挂错过哪条转账」就只剩审计日志。
        const disputedTxHash = typeof meta.disputedTxHash === 'string' && meta.disputedTxHash ? (meta.disputedTxHash as string) : null;
        const risk = withdrawalRiskMark(meta, t.status);
        return {
          id: t.id,
          email: t.user.username,
          // 价值档:**纯参考展示**,不参与任何审核判定 —— 强审联动是风险档的职责(PRD §3.5)。
          valueBand: t.user.valueBand,
          currency: t.currency,
          amount: fromMinorUnits(t.amount, t.currency),
          status: t.status,
          riskReview: meta.riskReview === true,
          // 「风控」列画哪一档 + 谁放行的(见文件头 `withdrawalRiskMark`)。`riskReview` 仍原样给出 ——
          // 「通过」那颗按钮要不要二次确认看的是它(待审单才有这颗按钮),与这一列是两件事。
          riskMark: risk.mark,
          riskClearedBy: risk.clearedBy,
          riskNote: risk.note,
          riskType: typeof meta.riskType === 'string' ? (meta.riskType as string) : null,
          riskSeverity: typeof meta.riskSeverity === 'string' ? (meta.riskSeverity as string) : null,
          // **全部原因**(2026-09-11):`riskType` 是单值,后写的会盖掉先写的 ——
          // 一笔同时命中「大额提现」与「活动稽核」的提现,只显示后写的那一个,
          // 而审核的人据此判断放不放行。这一列把累积的那份带出去。
          reviewReasons: Array.isArray(meta.reviewReasons)
            ? (meta.reviewReasons as Array<Record<string, unknown>>).map((r) => ({
              type: String(r.type ?? ''),
              severity: String(r.severity ?? ''),
              ruleName: typeof r.ruleName === 'string' ? r.ruleName : null,
              note: typeof r.note === 'string' ? r.note : null,
            }))
            : [],
          // On-chain payout detail
          network: t.network,
          networkLabel: cfg?.label ?? null,
          // 链族给到前端:回填哈希的表单要按它显示「该填什么形状」并做前置校验。
          // Tron 的哈希不带 0x —— 不给的话前端只能按 EVM 卡,运营根本填不进去(2026-08-12 盘点查出)。
          networkFamily: cfg?.family ?? null,
          token: typeof meta.payoutCurrency === 'string' ? (meta.payoutCurrency as string) : null,
          netUsd: meta.netCents ? fromMinorUnits(BigInt(meta.netCents as string), ACCOUNT_CURRENCY) : null,
          toAddress: t.toAddress,
          addressUrl: cfg?.explorerAddress && t.toAddress ? cfg.explorerAddress + t.toAddress : null,
          txHash: t.txHash,
          txUrl: cfg?.explorerTx && t.txHash ? cfg.explorerTx + t.txHash : null,
          payoutStatus: t.payoutStatus,
          inApproval: inApproval.has(t.id),
          payoutError: t.payoutError,
          // 广播前失败链路(PRD payout-reliability §3.6):原因 + 次数 + 下次重试时刻。
          // 没有「下次重试时刻」,退避期在页面上看起来就是卡死(S2,本次实撞的观感根源)。
          payoutFailNote: typeof meta.payoutFailNote === 'string' && meta.payoutFailNote ? (meta.payoutFailNote as string) : null,
          payoutAttempts: t.payoutAttempts,
          payoutRetryAt: t.payoutRetryAt,
          // SENT 单的诊断留痕(出款监听写的):停在「确认中」时这句就是原因。
          payoutCheckNote: typeof meta.payoutCheckNote === 'string' && meta.payoutCheckNote ? (meta.payoutCheckNote as string) : null,
          // 拒绝原因:此前只写不读(盘点 2026-08-03)。运营在队列里就要看得见,
          // 否则「这笔为什么退回」只能去翻数据库。
          rejectReason: typeof meta.rejectReason === 'string' && meta.rejectReason ? (meta.rejectReason as string) : null,
          // 占用着同一条转账的那一笔提现(存疑时写入;可能为 null —— 占用方找不到时也会判存疑)。
          disputedWith: typeof meta.disputedWith === 'string' && meta.disputedWith ? (meta.disputedWith as string) : null,
          disputedTxHash,
          disputedTxUrl: cfg?.explorerTx && disputedTxHash ? cfg.explorerTx + disputedTxHash : null,
          // 「标记已付」的付款证明,**原样**给到页面:它是这张单常驻显示「人工标记已付」的唯一依据,
          // 字段口径由写入方 `markDisputedPaid` 定,这里不转写,免得两处各有一份形状。
          manualPayout: meta.manualPayout && typeof meta.manualPayout === 'object' && !Array.isArray(meta.manualPayout)
            ? (meta.manualPayout as Record<string, unknown>)
            : null,
          createdAt: t.createdAt,
        };
      }),
      // 分页元信息(2026-08-30)。**总数按全集算** —— 前端靠它才知道还有多少页,
      // 而这正是改造前缺的那一半:100 条硬截断,翻到底看起来就是「全部就这些」。
      total, page, pageSize,
    };
}
