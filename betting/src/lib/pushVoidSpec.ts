/**
 * 三方真人局「和局退本」的判定口径(纯函数、无 IO、无 `server-only`,单测直接喂数据跑)。
 * PRD `docs/prd/2026-10-11-live-push-void.md`。
 *
 * PO 2026-10-11:游戏商不给和局标记,但**开到和局,押庄 / 押闲的本金是原样退回的** ——
 * 所以一局里派彩总额正好等于下注总额,就是和局退本,这一局不算有效投注(打码 / 返水 / VIP 经验 / 推广佣金)。
 * 押「和」本身中了的局,派彩不等于下注,照算。
 *
 * **只对游戏商类型为「真人」的三方游戏**(`ProviderGame.category === 'live'`)。
 * 电子游戏常常赢 1 倍,派彩也正好等于下注 —— 那是真赢,绝不能认成退本(9-10 定「不许猜」的原因就是它)。
 * 类别读游戏商的类型(目录同步时定),**不读租户改过的分类**:租户可以把游戏挪进别的分类,
 * 挪错一款老虎机进「真人」,它正常的赢 1 倍就会被扣掉。
 */

/** 生效的游戏类别(EliteHubz Type 2 LIVE CASINO 映射成它,见 `integrations/elitehubz/spec.ts` 的 `EH_TYPE_CATEGORY`)。 */
export const PUSH_VOID_CATEGORY = 'live';

export interface PushVoidInput {
  /** 这一局的下注总额(BET − REFUND),USD 分。直接用整局结算出口算好的那个数。 */
  betTotalCents: bigint;
  /** 这一局的派彩总额(WIN − 收回 + 加款 − 调账),USD 分。 */
  winTotalCents: bigint;
  /** 这款游戏在目录里的类别;读不到传 null。 */
  gameCategory: string | null | undefined;
}

/** 这一局是不是「真人类的和局退本」。其余一律不是(含派彩 0、派彩多于或少于下注、不是真人类、类别读不到)。 */
export function isPushVoid(i: PushVoidInput): boolean {
  return i.gameCategory === PUSH_VOID_CATEGORY && i.betTotalCents > 0n && i.winTotalCents === i.betTotalCents;
}

/**
 * 只看金额的那一半 —— 调用方据此**先**挡掉绝大多数局,再去查游戏类别(省一次查询)。
 * 与 `isPushVoid` 的金额条件逐字同源:不另写一份。
 */
export function amountsLookLikePush(betTotalCents: bigint, winTotalCents: bigint): boolean {
  return isPushVoid({ betTotalCents, winTotalCents, gameCategory: PUSH_VOID_CATEGORY });
}

/**
 * 认定之后这一局又被取消(取消整局 / 取消某笔):取消会写 REFUND 行,而日结那几处本来就按原注那天减 REFUND ——
 * 所以认定记录里「还要额外扣的金额」同步减去这次退回的本金,不低于 0,**合计只扣一次**。
 */
export function deductAfterRefund(deductCents: bigint, refundedStakeCents: bigint): bigint {
  const left = deductCents - (refundedStakeCents > 0n ? refundedStakeCents : 0n);
  return left > 0n ? left : 0n;
}
