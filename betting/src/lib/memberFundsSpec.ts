/** 一个会员在一个时间窗里的「钱」合计(取数在 `memberMoneyTotals.ts`;类型放这里,客户端也能引)。 */
export interface MemberMoneyTotals {
  /** 原始注额:自研 + 三方押注侧(下注 − 退款)+ 六合彩有效注。与 `payoutCents` 同一集合 */
  stakeCents: bigint;
  /** 派彩:自研 + 三方派彩侧(派彩 − 收回 + 对方加钱 − 对方扣钱)+ 六合彩 */
  payoutCents: bigint;
  /** 玩家视角净输赢 = 派彩 − 投注,正数 = 玩家赢。**平台输赢 = −netCents** */
  netCents: bigint;
  /** 已入账充值,按到账时间落窗 */
  depositCents: bigint;
  /** 已完成提现(含手续费 = 从会员余额扣走的数),按**申请时间**落窗 —— 提现单没有完成时间 */
  completedWithdrawalCents: bigint;
}

// 资金汇总一列(「历史累计」或「今日」)由哪几个数拼成(纯模块:无 IO,可直接单测)。
// PRD 2026-10-03-member-funds-and-ledger §3.1。

export interface FundsColumn {
  depositCents: bigint;
  /** 已完成提现,含手续费,按申请时间归日 */
  withdrawalCents: bigint;
  /** 返水已到账(只算真正进了余额的,见 `ledgerCategorySpec.REBATE_CREDIT_REASONS`) */
  rebateCreditedCents: bigint;
  /** 总投注:原始注额 */
  totalBetCents: bigint;
  /** 有效投注:返水口径 */
  effectiveBetCents: bigint;
  vipRewardCents: bigint;
  /** 平台输赢 = 总投注 − 总派彩,正数 = 平台赢;恒等于玩家端净输赢的相反数 */
  platformWinLossCents: bigint;
}

export function fundsColumn(args: {
  money: MemberMoneyTotals;
  effectiveBetCents: bigint;
  rebateCreditedCents: bigint;
  vipRewardCents: bigint;
}): FundsColumn {
  const { money } = args;
  return {
    depositCents: money.depositCents,
    withdrawalCents: money.completedWithdrawalCents,
    rebateCreditedCents: args.rebateCreditedCents,
    totalBetCents: money.stakeCents,
    effectiveBetCents: args.effectiveBetCents,
    vipRewardCents: args.vipRewardCents,
    platformWinLossCents: money.stakeCents - money.payoutCents,
  };
}

/** 资金汇总的行序与名字 —— 页面从这里渲染,不在组件里另写一份。 */
export const FUNDS_ROWS: readonly { key: keyof FundsColumn; label: string }[] = [
  { key: 'depositCents', label: '充值' },
  { key: 'withdrawalCents', label: '提款' },
  { key: 'rebateCreditedCents', label: '返水' },
  { key: 'totalBetCents', label: '总投注' },
  { key: 'effectiveBetCents', label: '有效投注' },
  { key: 'vipRewardCents', label: 'VIP 礼金' },
  { key: 'platformWinLossCents', label: '平台输赢' },
];

/** 用户列表一次最多取多少人的资金 —— 与列表每页上限同一个数(`fundsListSpec.FUNDS_PAGE_MAX`)。 */
export const MEMBER_FUNDS_BATCH_MAX = 100;

/**
 * 解析 `?ids=a,b,c`(PRD 2026-10-04-user-list-funds §3.2)。去空、去重;一个都没有或超过上限都拒绝,
 * 并说清原因 —— 运营不会直接调这个接口,但页面传错时报错要能指到点上。
 */
export function parseMemberIds(raw: string | null | undefined): { ok: true; ids: string[] } | { ok: false; error: string } {
  const ids = [...new Set((raw ?? '').split(',').map((s) => s.trim()).filter(Boolean))];
  if (ids.length === 0) return { ok: false, error: '没有指定会员' };
  if (ids.length > MEMBER_FUNDS_BATCH_MAX) return { ok: false, error: `一次最多 ${MEMBER_FUNDS_BATCH_MAX} 个会员` };
  return { ok: true, ids };
}
