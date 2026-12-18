// 后台「会员账变」的「备注」一格取什么(纯模块,可直接单测)。PRD 2026-10-03-member-funds-and-ledger §3.2。
//
// 只取「给人看的那句话」:运营调额时填的原因、提现被拒的原因、充值冲正的原因、VIP 礼金的类型与周期。
// 分录上的 `reason` 是**类型标识**(决定「类型」那一列),不是备注,不许混进来。
// 认不出来 → 返回 null(页面显示「—」),不猜。

const VIP_REWARD_TYPE: Record<string, string> = {
  LEVEL_UP: '升级礼金',
  WEEKLY: '周礼金',
  MONTHLY: '月礼金',
  BIRTHDAY: '生日礼金',
};

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

export function ledgerNoteOf(metadata: Record<string, unknown> | null | undefined): string | null {
  const md = metadata ?? {};
  const reason = str(md.reason);
  if (reason === 'admin_adjust') return str(md.opReason);
  if (reason === 'withdrawal_rejected') return str(md.rejectNote);
  if (reason === 'deposit_reversed') return str(md.reverseNote);
  if (reason === 'vip_reward') {
    const kind = VIP_REWARD_TYPE[str(md.rewardType) ?? ''] ?? null;
    const period = str(md.periodKey);
    if (kind && period) return `${kind} · ${period}`;
    return kind ?? period;
  }
  return null;
}
