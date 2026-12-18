// **出款一律只认一个币,而"哪个币"读单据上钉住的那个**(2026-09-01 F7 + 2026-09-02 第二轮 #1)。
// 用户当天的口径是「充值多币种,提现只 USDT」——所以出款侧仍然只认一个币。
// ⚠️ 不许改成遍历 `tokens`:那会让「玩家提 USDT」被系统用别的币的合约发出去。
import type { Tenant, DepositNetwork } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { confirmPayout, failPayout, markPayoutDisputed } from '@/lib/withdrawals';
import { payoutBaseUnits, formatBaseUnits } from '@/lib/fundsMath';
import { networkConfig, isNetworkAllowed } from '@/lib/networks';
import { readPayoutTx, addrKey } from '@/lib/payoutChainCheck';
import { matchPayoutTransfers, explainPayoutMismatch, mismatchWhat } from '@/lib/payoutDisputeSpec';
import { reportCondition } from '@/lib/opsAlert';

// Crypto payout confirmation (self-custody; EVM + Tron). Polls SENT withdrawal
// payouts by txHash with the tenant's own RPC, VERIFIES the on-chain token Transfer
// content (to / token / amount≥net) before marking COMPLETED — a txHash alone is not
// trusted (M1 could mis-fill/forge). Reverted tx → safe refund. Never auto-refunds a
// still-pending SENT tx (double-pay guard).
//
// 读链统一走 `payoutChainCheck.readPayoutTx`(2026-09-11 PRD payout-disputed §0):
// 「核实已打款」「标记已付」要当场做同一套核对,只写一份。

/** 一轮最多确认多少笔出款。见 `confirmPayoutsOnce` 里那段说明。 */
const MAX_PER_PASS = 200;

export interface PayoutScanResult {
  checked: number;
  confirmed: number;
  failed: number;
  /** 本轮转为「打款存疑·待核实」的笔数(PRD payout-disputed §3.2)。 */
  disputed?: number;
  /** 本轮没轮到的 SENT 笔数(>0 = 拉满了上限,积压在长大)。 */
  backlog?: number;
  errors?: string[];
}

// 「链上内容与提现单不符」的诊断话**说出是哪一项**(收款方 / 出款代币 / 金额),与「核实已打款」「标记已付」
// 的拒绝用同一套判定(`explainPayoutMismatch`)—— 关卡验收 R-2 的同类,PO 2026-09-11 定一起改。
// 原来是一句「三者之一对不上」,运营在对账页卡单行与详情抽屉「确认诊断」里看到它,只能自己去链上逐项比。
// 同一笔交易每轮读出的内容相同 → 这句话每轮相同 → 下面「内容没变不写库」照样成立。**不许往里放时间、
// 确认数之类每轮会变的东西** —— 否则 updatedAt 每 15 秒刷新一次,这张单又会从对账页的卡单线上消失。
const NOTE_PREFIX = '链上内容与提现单不符:';

// 把「这笔为什么没确认成」写到单子上,让运营在对账页的卡单行里直接看见。
//
// ── 为什么需要它(2026-08-10 盘点 W-3)────────────────────────────────────
// 这些判定原来只进 `errors[]`,而 `errors[]` 随 tick 的 HTTP 响应一起被丢掉 ——
// **没有任何界面在读**。运营看到的只是「已广播未确认 45min」,看不出是「还没确认」
// 还是「打错币了」,而这两者的处理完全不同。
//
// 写 `metadata.payoutCheckNote` 而**不写 `payoutError` 列**:那一列的语义是「已失败」
// (`failPayout` 在用),而这里是**未终态的诊断** —— 混用会让状态机读出一个假终态。
//
// **内容没变就不写库**(2026-09-11 PRD payout-disputed §3.7):每 15 秒写一次会刷新 `updatedAt`,
// 而对账页「已广播超 30 分钟未确认」正是按 `updatedAt` 算的 —— 有诊断话的单子因此永远算不满时长,
// 从卡单线上消失。越是查出了问题的单子越看不见。
//
// 「一条链上转账被两笔提现争用」不再走这里:它一次性转为存疑(`markPayoutDisputed`),
// 告警也在那里只建一条 —— 原来每轮在这里建一条,九天攒了两万多条。
async function noteCheckIssue(row: { id: string; metadata: unknown }, note: string) {
  const meta = (row.metadata as Record<string, unknown>) ?? {};
  if (meta.payoutCheckNote === note) return;
  await prisma.transaction.update({
    where: { id: row.id },
    data: { metadata: { ...meta, payoutCheckNote: note, payoutCheckAt: new Date().toISOString() } as never },
  }).catch(() => {});
}

export async function confirmPayoutsOnce(): Promise<PayoutScanResult> {
  // ── 一轮查多少笔:必须有上限(2026-08-31 盘点 #15)──────────────────────────
  //
  // 改之前是**无条件拉全部 SENT**。而 SENT 是个会卡住的状态:内容对不上
  // (打错币 / 金额少于净额)的单子会永远停在这里 —— 它每 15 秒被查一次链,永远。
  // 这类单子只增不减,而本函数与**充值扫链在同一个请求里**(`/api/internal/watch`),
  // 拖慢它就是拖慢入账。
  //
  // 两条口径:
  //  · **最老的先查**(`updatedAt asc`)—— 卡住的那些也还会被轮到,只是不再霸占整轮;
  //  · **超过 `checked` 上限时把剩余数报出来** —— 静默截断会让「查过了都没问题」
  //    和「压根没轮到」长得一模一样,而这正是本仓库反复吃过的那类。
  const rows = await prisma.transaction.findMany({
    where: { type: 'WITHDRAWAL', payoutStatus: 'SENT' },
    orderBy: { updatedAt: 'asc' },
    take: MAX_PER_PASS,
    select: { id: true, tenantId: true, userId: true, network: true, toAddress: true, txHash: true, amount: true, metadata: true,
      payoutTokenContract: true, payoutTokenDecimals: true },
  });
  // 还剩多少没轮到 —— 只有在拉满时才多查一次 count(平时零额外开销)。
  const backlog = rows.length === MAX_PER_PASS
    ? Math.max(0, await prisma.transaction.count({ where: { type: 'WITHDRAWAL', payoutStatus: 'SENT' } }) - MAX_PER_PASS)
    : 0;
  let confirmed = 0;
  let failed = 0;
  let disputed = 0;
  const errors: string[] = [];
  const tenantCache = new Map<string, Tenant | null>();

  for (const r of rows) {
    if (!r.network || !r.toAddress || !r.txHash) continue;
    if (!isNetworkAllowed(r.network)) continue;
    if (!tenantCache.has(r.tenantId)) tenantCache.set(r.tenantId, await prisma.tenant.findUnique({ where: { id: r.tenantId } }));
    const tenant = tenantCache.get(r.tenantId) ?? null;

    // **拿单据上钉住的币去对链上那笔转账**(第二轮盘点 #1)。
    // 原来这里读 `cfg.payoutToken` —— 平台后台把这条链的出款币一换,
    // 已经打出去的单子就永远对不上:链上日志来自旧币的合约,而这里拿新币去比,
    // 于是每轮都判「链上内容与提现单不符」,单子停在「打款中」,而钱早已离开金库。
    // 小数位同理:USDT 6 位换成 DAI 18 位,`needBase` 会差 10^12 倍。
    const pinnedContract = r.payoutTokenContract;
    const pinnedDecimals = r.payoutTokenDecimals;
    if (!pinnedContract || pinnedDecimals == null) {
      // 历史行(这次改动之前建的)。**不猜**:拿全局配置去对,对上了是运气,
      // 对不上会写一条「多半是打错币」的误导性留痕。报出来让人去看。
      errors.push(`${r.id}: 单据上没有出款代币(2026-09-02 之前建的历史单)—— 无法自动确认,请人工核对链上`);
      continue;
    }
    const meta = (r.metadata as Record<string, unknown>) ?? {};
    const netCents = meta.netCents ? BigInt(meta.netCents as string) : r.amount;
    const needBase = payoutBaseUnits(netCents, pinnedDecimals);

    try {
      const res = await checkOnePayout(
        { id: r.id, tenantId: r.tenantId, network: r.network, toAddress: r.toAddress, txHash: r.txHash, metadata: r.metadata, tokenContract: pinnedContract, tokenDecimals: pinnedDecimals },
        needBase, tenant,
      );
      if (res.kind === 'confirmed') confirmed++;
      else if (res.kind === 'failed') failed++;
      else if (res.kind === 'disputed') { disputed++; errors.push(`${r.id}: 转为打款存疑 —— 这条链上转账已确认过另一笔提现`); }
      else if (res.kind === 'issue' || res.kind === 'error') errors.push(`${r.id}: ${res.message}`);
    } catch (e) {
      errors.push(`${r.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  await reportStalledPayouts().catch(() => { /* 告警面失败不拖垮确认轮 */ });
  return {
    checked: rows.length, confirmed, failed,
    ...(disputed > 0 ? { disputed } : {}),
    ...(backlog > 0 ? { backlog } : {}),
    errors: errors.length ? errors : undefined,
  };
}

export type PayoutCheck =
  | { kind: 'confirmed' | 'failed' | 'disputed' | 'waiting' | 'noop' }
  | { kind: 'issue' | 'error'; message: string };

/**
 * 核对**一笔**「已广播」单并推进它(导出给 E2E:确认轮是跨租户的,整轮跑会碰到别的夹具)。
 * 结局:到账 / 链上 revert 退款 / 转存疑 / 还在等 / 内容不符留痕 / 查不了。
 */
export async function checkOnePayout(
  // `tokenDecimals`:把金额写进诊断话时换算用;不传(E2E 直调)就按最小单位写。
  r: { id: string; tenantId: string; network: DepositNetwork; toAddress: string; txHash: string; metadata: unknown; tokenContract: string; tokenDecimals?: number | null },
  needBase: bigint, tenant: Tenant | null,
): Promise<PayoutCheck> {
  const cfg = networkConfig(r.network);
  const read = await readPayoutTx(tenant, r.network, r.txHash);
  if (read.kind === 'unknown') return { kind: 'error', message: read.why };
  if (read.kind === 'not_mined') return { kind: 'waiting' };
  if (read.kind === 'reverted') {
    // Reverted on-chain → tokens NOT transferred → safe to refund.
    const ok = await failPayout({ transactionId: r.id, tenantId: r.tenantId, isPlatform: true, reason: '链上执行失败(reverted)', allowSent: true, actorLabel: '出款监听' });
    return { kind: ok ? 'failed' : 'noop' };
  }
  if (read.confirmations < cfg.confirmations) return { kind: 'waiting' };

  // 对得上的转账:收款方 / 单据钉住的币 / 金额 ≥ 净额。一笔交易里可以有多条,
  // 逐条尝试绑定(payoutLogRef 唯一)—— 一条链上转账至多确认一笔提现(WD-2)。
  const to = addrKey(r.network, r.toAddress);
  const token = addrKey(r.network, r.tokenContract);
  if (!to || !token) {
    const note = `${NOTE_PREFIX}单据上的收款地址或出款代币认不出来,无法核对 —— 请找技术`;
    await noteCheckIssue(r, note);
    return { kind: 'issue', message: note };
  }
  const want = { token, to, minBaseUnits: needBase };
  const off = explainPayoutMismatch(read.transfers, want);
  if (off) {
    const sym = String(((r.metadata as Record<string, unknown>) ?? {}).payoutCurrency ?? '');
    const fmt = (b: bigint) => (r.tokenDecimals == null ? `${b}(最小单位)` : `${formatBaseUnits(b, r.tokenDecimals)}${sym ? ` ${sym}` : ''}`);
    const note = NOTE_PREFIX + mismatchWhat(off, fmt, needBase);
    await noteCheckIssue(r, note);
    return { kind: 'issue', message: note };
  }
  const matches = matchPayoutTransfers(read.transfers, want);
  let firstTaken: { logRef: string; baseUnits: bigint } | null = null;
  for (const m of matches) {
    const logRef = `${r.network}:${r.txHash}:${m.logIndex}`;
    const res = await confirmPayout(r.id, logRef);
    if (res === 'ok') return { kind: 'confirmed' };
    if (res === 'noop') return { kind: 'noop' }; // already confirmed / not SENT
    firstTaken ??= { logRef, baseUnits: m.baseUnits }; // 'taken' → 这条已确认过别的单,试下一条
  }
  // 每一条对得上的转账都已确认过别的提现 —— 不是还没好,是永远好不了:
  // 一次性转为存疑,之后不再进这个循环(PRD §3.2)。原来这里每 15 秒重试一次、写一条诊断、
  // 建一条高危告警,本机 9 天攒了 23,604 条,而对账页因为诊断刷新 updatedAt 一条都看不见。
  const moved = await markPayoutDisputed(r.id, { txHash: r.txHash, logRef: firstTaken!.logRef, transferBaseUnits: firstTaken!.baseUnits });
  return { kind: moved ? 'disputed' : 'noop' };
}

/**
 * 两条「要人处理」的持续告警(挂**持续条件**,不挂"本轮新增" —— S3:挂新增的话响一次
 * 没人看就永远安静;运营处理后条件消失,自动清):
 *  · 「打款失败·待处理」(PRD payout-reliability §3.5)。detail 带**最近一条失败原因**原文(S13)——
 *    「配置缺失」与「余额不足」处置完全不同,只说「有 N 单」运营分不出来。
 *  · 「打款存疑·待核实」(PRD payout-disputed §3.3):玩家的钱可能根本没打出去。
 */
async function reportStalledPayouts(): Promise<void> {
  // 两档一次查完(按租户 × 状态分组)—— 与 STALLED 同在一个已登记的跨租户函数里。
  const groups = await prisma.transaction.groupBy({
    by: ['tenantId', 'payoutStatus'], where: { type: 'WITHDRAWAL', payoutStatus: { in: ['STALLED', 'DISPUTED'] } }, _count: { _all: true },
  });
  const counts = new Map<string, number>();
  const dCounts = new Map<string, number>();
  for (const g of groups) (g.payoutStatus === 'STALLED' ? counts : dCounts).set(g.tenantId, g._count._all);
  // 恢复也要覆盖:遍历 ACTIVE 租户(小表),没有的调 firing=false 自动清。
  const tenants = await prisma.tenant.findMany({ where: { status: 'ACTIVE' }, select: { id: true, slug: true } });
  for (const t of tenants) {
    const n = counts.get(t.id) ?? 0;
    let lastNote = '';
    if (n > 0) {
      const latest = await prisma.transaction.findFirst({
        where: { tenantId: t.id, type: 'WITHDRAWAL', payoutStatus: 'STALLED' },
        orderBy: { updatedAt: 'desc' }, select: { metadata: true },
      });
      lastNote = String(((latest?.metadata as Record<string, unknown>) ?? {}).payoutFailNote ?? '') || '(单据上没有失败原因)';
    }
    await reportCondition(
      {
        key: `payout-stalled:${t.slug}`, severity: 'warn',
        title: `租户 ${t.slug} 有出款重试耗尽待处理`,
        detail: `${n} 笔出款广播前失败重试耗尽(钱未动、未退款)—— 去「提现审核」页处理:补足金库后「重新打款」,或直接退回。最近一条失败原因:${lastNote}`,
      },
      n > 0,
    ).catch(() => {});

    const d = dCounts.get(t.id) ?? 0;
    let lastDisputed = '';
    if (d > 0) {
      const latest = await prisma.transaction.findFirst({
        where: { tenantId: t.id, type: 'WITHDRAWAL', payoutStatus: 'DISPUTED' },
        orderBy: { updatedAt: 'desc' }, select: { id: true },
      });
      lastDisputed = latest?.id ?? '';
    }
    await reportCondition(
      {
        key: `payout-disputed:${t.slug}`, severity: 'warn',
        title: `租户 ${t.slug} 有出款打款记录存疑`,
        detail: `${d} 笔提现挂着一条已确认了别的提现的链上转账,玩家的钱可能根本没打出去 —— 去「提现审核」页逐笔「核实处理」。最近一笔:${lastDisputed}`,
      },
      d > 0,
    ).catch(() => {});
  }
}
