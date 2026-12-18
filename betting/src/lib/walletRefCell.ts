import { formatRoundNo } from './roundNoSpec';

// 账变「编号」那一格显示什么(纯模块)。**判定只有这一份** —— 玩家端「交易记录」(桌面表格与移动小卡)
// 与后台「会员账变」共用。2026-10-03 从 `(member)/wallet/WalletClient.tsx` 原样搬来,那边改为再导出。

/** 「编号」那一格是哪一种号(接口 `refKind`,口径在 `lib/walletRoundNo`)。 */
export type RefKind = 'withdrawal' | 'deposit' | 'round' | 'issue' | 'unassigned' | 'other';

const UNASSIGNED_CELL = { label: null, text: '编号未分配', copy: null } as const;

/** 「编号」那一格显示什么。一列里混着注单号、提现单号、充值单号与期号,所以**每一格自带名字**:玩家要拿着号去问客服,
 *  必须分得清手里的是哪一种。注单号一律 `formatRoundNo`(带分隔符),复制的也是带分隔符的那一串 ——
 *  客服那边两种形态都认(`parseRoundNo`)。没有号的游戏行只写「编号未分配」,不给复制,
 *  **绝不回退显示别的 id**(接口也已不再下发分录原始的 reference)。 */
export function refCellOf(h: { refKind?: RefKind | null; refValue?: string | null }): { label: string | null; text: string; copy: string | null } | null {
  const v = h.refValue ?? null;
  switch (h.refKind) {
    case 'round': return v ? { label: '注单号', text: formatRoundNo(v), copy: formatRoundNo(v) } : UNASSIGNED_CELL;
    case 'withdrawal': return v ? { label: '提现单号', text: v, copy: v } : null;
    case 'deposit': return v ? { label: '充值单号', text: v, copy: v } : null;
    // 六合彩按「期 × 玩家」汇总的派彩行(中奖 / 和局 / 作废退款 / 冲正)对不到单个注单,显示期号(D-135)。
    case 'issue': return v ? { label: null, text: `第 ${v} 期`, copy: null } : UNASSIGNED_CELL;
    case 'unassigned': return UNASSIGNED_CELL;
    default: return v ? { label: '单号', text: v, copy: v } : null;
  }
}
