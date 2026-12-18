import type { FundsHoldReason } from './fundsHoldSpec';

/**
 * 玩家账户页「资金保护」横幅的**下一步**那半句(2026-09-15 战役「三方游戏修复」T03,盘点 #17)。
 * 纯层:无 IO、无 server-only。
 *
 * ── 为什么要分档 ──────────────────────────────────────────────────────────
 * 两个原因的解除方式不同(判定层 `fundsHoldSpec.evaluateFundsHold` 第 3、4 条):
 *  · 欠款(负余额)—— **充值补平后自动解除**,玩家自己就能解决;
 *  · 无锚入账 —— 永不自动解除,只能人工核实。
 * 横幅原来对两档都说「请联系在线客服」,于是能自助的玩家被引去排队,
 * 客服那边也只能再告诉他一遍「去充值」。
 *
 * ── 只管后半句 ────────────────────────────────────────────────────────────
 * 标题「账户处于资金保护中」与前半句「提现与下注暂不可用,充值与查看记录不受影响」
 * 仍然写在页面里、两档共用(`test/fundsHold.test.ts` 钉着页面原文)。
 *
 * 键的类型取自判定层的 `FundsHoldReason`:那边加一个原因、这里不补,typecheck 就红。
 */
const NEXT_STEP: Readonly<Record<FundsHoldReason, string>> = {
  negative_balance: '账户余额为负,充值补平后自动解除,无需联系客服。',
  unanchored_credit: '请联系在线客服协助处理。',
};

/** 库里是 `String?`:认不出的原因按「需要人工」处理 —— 让玩家去充值却解不开,比多排一次队更糟。 */
export function fundsHoldNextStep(reason: string): string {
  return (NEXT_STEP as Record<string, string | undefined>)[reason] ?? NEXT_STEP.unanchored_credit;
}
