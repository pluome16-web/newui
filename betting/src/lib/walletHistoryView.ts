// 玩家「交易记录」怎么显示的**唯一口径**(纯模块,无 IO、无 server-only,单测在 `test/walletHistoryView.test.ts`)。
// 旧页 `(member)/wallet/WalletClient.tsx` 与新版 `/v2/funds` 共用:分类、状态词、出款说明、有没有补充信息、
// 实时返水按日合并都只在这里写一遍;两边各自只管外观。2026-12-24 从旧页原样搬来,行为不变。
// 「编号」那一格在 `walletRefCell.ts`;金额展示走 `money.ts`。

import { siteDate } from './siteTime';
import type { RefKind } from './walletRefCell';

/** `GET /api/wallet/history` 的一行。金额是美元小数串。 */
export interface WalletHistoryItem {
  id: string; kind: string; type: 'DEPOSIT' | 'WITHDRAWAL' | 'BET' | 'PAYOUT' | 'ADJUSTMENT'; game: string; direction: 'in' | 'out';
  amount: string; currency: string; balanceAfter: string;
  withdrawalStatus: string | null; createdAt: string;
  reason?: string | null; mode?: string | null;
  /** 提现被拒时运营写的原因。与 reason 不是一回事:那个是分录类型标识。 */
  rejectNote?: string | null;
  reverseNote?: string | null;
  /** 编号:哪一种 + 值(注单号是 16 位纯数字,展示加分隔符)。分录的原始 reference 接口不再下发。 */
  refKind?: RefKind; refValue?: string | null;
  source?: string | null;
  withdrawalId?: string | null; network?: string | null; networkLabel?: string | null;
  payoutStatus?: string | null; toAddress?: string | null; addressUrl?: string | null;
  txHash?: string | null; txUrl?: string | null;
}

/** 分类筛选。`v` 原样传给接口的 `type`(空串 = 全部)。 */
export const HISTORY_FILTERS = [
  { v: '', l: '全部' }, { v: 'deposit', l: '充值' }, { v: 'withdraw', l: '提现' },
  { v: 'game', l: '游戏' }, { v: 'vip', l: 'VIP/返水' }, { v: 'other', l: '奖励/其它' },
] as const;

/** 实时返水按日聚合行(防刷屏):把连续的同日「实时返水」逐笔并成一条。 */
export interface RebateAggRow { agg: true; id: string; count: number; amount: string; balanceAfter: string; createdAt: string }

// 显示层美元字符串 → 分整数(不引浮点):符号 + 整数部分×100 + 两位小数。
function usdToCents(s: string): number {
  const neg = s.trim().startsWith('-');
  const [i, f = ''] = s.replace('-', '').split('.');
  return (neg ? -1 : 1) * (Number(i || 0) * 100 + Number((f + '00').slice(0, 2)));
}
const centsToUsd = (c: number) => (c < 0 ? '-' : '') + Math.floor(Math.abs(c) / 100) + '.' + String(Math.abs(c) % 100).padStart(2, '0');
// 站点时区(ADR-42 批四):按**玩家浏览器**分日的话,同一笔流水在不同设备上会落到不同的一天。
const dayKey = (iso: string, tzOffsetMin: number) => siteDate(iso, tzOffsetMin);

// Collapse runs of consecutive same-day realtime-rebate items (they're contiguous in
// the VIP/奖励其它 views) into one row. Single-item runs pass through unchanged.
// 时区由调用方传进来:纯函数,能测,也不再有隐藏依赖(2026-08-31 盘点:它曾在 useMemo 里调 hook)。
export function aggregateRealtimeRebate(items: WalletHistoryItem[], tzOffsetMin: number): (WalletHistoryItem | RebateAggRow)[] {
  const out: (WalletHistoryItem | RebateAggRow)[] = [];
  let run: WalletHistoryItem[] = [];
  const flush = () => {
    if (run.length >= 2) {
      const cents = run.reduce((s, r) => s + usdToCents(r.amount), 0);
      out.push({ agg: true, id: 'agg-' + run[0].id, count: run.length, amount: centsToUsd(cents), balanceAfter: run[0].balanceAfter, createdAt: run[0].createdAt });
    } else out.push(...run);
    run = [];
  };
  for (const h of items) {
    const isRt = h.reason === 'rebate' && h.mode === 'realtime';
    if (isRt && (run.length === 0 || dayKey(run[0].createdAt, tzOffsetMin) === dayKey(h.createdAt, tzOffsetMin))) { run.push(h); continue; }
    flush();
    if (isRt) run.push(h); else out.push(h);
  }
  flush();
  return out;
}

export type RecordTone = 'ok' | 'wait' | 'run' | 'bad';
export interface RecordStatus { label: string; tone: RecordTone }

/** 提现状态词。认不出的状态 → null(不猜)。 */
export function withdrawalStatusOf(s: string | null): RecordStatus | null {
  switch (s) {
    case 'PENDING': return { label: '审核中', tone: 'wait' };
    case 'PROCESSING': return { label: '打款中', tone: 'run' };
    case 'COMPLETED': return { label: '已完成', tone: 'ok' };
    case 'CANCELLED': return { label: '已退回', tone: 'bad' };
    default: return null;
  }
}

/**
 * 一笔记录的状态。**只转写已有的状态,不新造口径**:提现按上面那张表,认不出的提现状态给 null(显示「—」)。
 * 其余类型是已经记进账本的一笔 —— PRD 2026-09-23 §-1 第 7 条的口径:「只有提现流水有会变的状态,
 * 充值到账才记账、游戏 / 其它没有状态」—— 所以它们一律「已完成」。
 */
export function recordStatusOf(h: Pick<WalletHistoryItem, 'type' | 'withdrawalStatus'>): RecordStatus | null {
  return h.type === 'WITHDRAWAL' ? withdrawalStatusOf(h.withdrawalStatus) : { label: '已完成', tone: 'ok' };
}

/** 还会变的提现(待审 / 打款中):列表里有它就要轮询。 */
export function isWithdrawalInFlight(h: Pick<WalletHistoryItem, 'withdrawalStatus'>): boolean {
  return h.withdrawalStatus === 'PENDING' || h.withdrawalStatus === 'PROCESSING';
}
/** 有在途提现时多久刷新一次。 */
export const HISTORY_POLL_MS = 8000;

/** 这一笔有没有可展开的补充信息。**判定只有这一份** ——
 *  原来桌面表格与移动小卡各写了一遍同样的表达式,往里加字段时只会想起改一处,
 *  表现是「一种屏宽看得到、另一种永远看不到」,而两边单看都对(本项目已栽过同型)。 */
export function hasDetailOf(h: WalletHistoryItem): boolean {
  return !!(h.source || h.network || h.txHash || h.toAddress || h.rejectNote || h.reverseNote || payoutNote(h.payoutStatus));
}

/** 手机小卡用:退回 / 冲正原因直接露在卡上,不算「可展开」。 */
export function hasExpandableDetailOf(h: WalletHistoryItem): boolean {
  return [h.source, h.network, h.txHash, h.toAddress, payoutNote(h.payoutStatus)].some(Boolean);
}

/** 出款进度的一句话说明。 */
export function payoutNote(status?: string | null): string | null {
  switch (status) {
    case 'QUEUED': return '已通过审核，排队等待链上打款。';
    case 'SENT': return '已在链上广播，等待网络确认。';
    case 'CONFIRMED': return '链上已确认（收款地址、币种、金额都已核对）。';
    case 'FAILED': return '打款失败，这笔钱已经退回你的余额。';
    case 'STALLED': return '打款卡住了——钱还没出去，也还没退回你的余额，运营正在处理。';
    case 'DISPUTED': return '这一单待人工核实，暂时不会自动推进。等得久了可以找客服报这个提现单号。';
    default: return null;
  }
}

/** 地址 / 交易哈希的短写。 */
export const shortHex = (s?: string | null) => (s ? (s.length > 16 ? `${s.slice(0, 8)}…${s.slice(-6)}` : s) : '—');
