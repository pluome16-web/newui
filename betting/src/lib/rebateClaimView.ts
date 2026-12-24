import { formatUsdCents } from './money';

// 「领取返水」怎么显示(纯模块,无 IO)。旧站返水页 `(promo)/rebate/RebateCenter.tsx` 与新版 `/v2/vip` 共用。
// 能不能领由服务端判(`canClaim`,口径在 `rebateClaimSpec`),这里不另算。

/** `GET /api/vip/rebate/claim` 的形状(金额都是「分」的整数串)。 */
export interface RebateClaimData {
  enabled: boolean;
  // 返水开关关 = 不再产生新的返水,但已经挣到的照常显示与领取(2026-09-04 审计 #4;
  // 开关按 PRD D-1 是返水自己那个,不是 VIP 总开关)。
  accrualStopped: boolean;
  totalCents: string; claimedCents: string; claimableCents: string; minClaimCents: string;
  /** 昨日返水(2026-09-11,PO 定口径 A):昨天打的流水产生的返水,含今天凌晨结出的日结部分。 */
  yesterdayRebateCents: string;
  canClaim: boolean;
  claimRecords: { at: string; amountCents: string }[];
}

/** 领不了时按钮旁那句。门槛配成 0 时不能写「满 $0.00 可领取」—— 那句话解释不了按钮为什么灰着(审计 #11)。 */
export function rebateClaimHint(c: Pick<RebateClaimData, 'claimableCents' | 'minClaimCents'>): string {
  return BigInt(c.claimableCents) <= 0n ? '暂无可领取返水' : `满 ${formatUsdCents(c.minClaimCents)} 可领取`;
}

/** 从来没有产生过返水。 */
export const neverRebated = (c: Pick<RebateClaimData, 'totalCents'>): boolean => BigInt(c.totalCents) <= 0n;

export const rebateClaimedText = (cents: bigint | string): string => `已领取 ${formatUsdCents(cents)},已入可用余额`;
