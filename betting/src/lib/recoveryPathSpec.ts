/**
 * 「这个账号有几条可用的**自助**找回方式」的口径(纯函数,无 IO)。
 *
 * ── 为什么要把「事实」和「催不催」拆成两个函数(2026-08-30)────────────────
 * 这一处曾经把两件事混在一个布尔值里,结果是两边各错一半:
 *
 * · 原实现 `needsRecovery = !emailVerifiedAt && !twoFactorEnabled` —— **刻意**不数支付密码,
 *   理由写在账户总览的注释里:支付密码的本意是授权提现,而且信任链倒挂
 *   (设它的时候要先输登录密码),不该拿它当"你已经有退路了"来劝退提示。
 *   **这个产品判断是对的,本文件保留它。**
 * · 但提示条的文案写的是「现在你的账号还没有可用的找回方式」——
 *   而支付密码**确实是一条能走通的路**(ADR-36 明列四条:已验证邮箱 · TOTP · 支付密码 · 客服协助,
 *   代码在 `recoverByCredential` 的 `paymentPin` 分支)。于是这句话对设过支付密码的人是**假的**。
 * · 2026-08-30 盘点时我一度把支付密码并进判据来"修"这个假话 —— 那是**改错了地方**:
 *   假话在文案里,不在判据里,而那样改会连带把 2026-08-05 定下的"继续催"整条取消。
 *
 * 所以拆成两层:`recoveryPathCount` 回答**事实**(有几条路),
 * `recoveryNudge` 回答**产品**(要不要催、催的时候说什么)。
 *
 * ⚠️ **邮箱那条要看本站开没开通邮件**。`requestEmailReset` 在租户没配邮件时直接返回统一话术、
 * 连令牌都不建 —— 一个"已验证"的邮箱在这种租户里**完全不能找回**。
 * 只看 `emailVerifiedAt` 会把这些人算成"有退路",而他们没有。
 */

export interface RecoveryInputs {
  /** 邮箱验证通过的时刻;null = 没验证过(填了没验 = 没有) */
  emailVerifiedAt: Date | null;
  twoFactorEnabled: boolean;
  /** 设过支付密码没有(只需要知道有没有,不要把 hash 传进来) */
  hasPaymentPassword: boolean;
  /** 本站开没开通邮件服务(`isMailReady(tenant)`)。false 时邮箱那条整条不算 */
  mailReady: boolean;
}

/** **事实**:这个账号现在有几条能走通的自助找回路径(0~3)。客服协助不算 —— 那不是自助。 */
export function recoveryPathCount(u: RecoveryInputs): number {
  return (u.emailVerifiedAt && u.mailReady ? 1 : 0)
    + (u.twoFactorEnabled ? 1 : 0)
    + (u.hasPaymentPassword ? 1 : 0);
}

/**
 * **产品**:要不要提示,以及提示的分量。
 *
 * · `none` —— 一条都没有。忘记密码只能找客服,这是真问题,要醒目。
 * · `weak` —— 只有支付密码。它能走通,但信任链倒挂(设它要先输登录密码),
 *   所以仍然要催他再加一条更独立的 —— 这就是 2026-08-05 那条决定的原意,
 *   只是当年把它实现成了「当作一条路都没有」,于是文案说了假话。
 * · `ok` —— 有邮箱或两步验证中的任意一条。不再打扰。
 */
export type RecoveryNudge = 'none' | 'weak' | 'ok';

export function recoveryNudge(u: RecoveryInputs): RecoveryNudge {
  const strong = (u.emailVerifiedAt && u.mailReady ? 1 : 0) + (u.twoFactorEnabled ? 1 : 0);
  if (strong > 0) return 'ok';
  return u.hasPaymentPassword ? 'weak' : 'none';
}

/**
 * 提示条的正文。**必须是真话** —— 这是本次改动的全部理由。
 *
 * `mailReady` 为 false 时不提邮箱:那个租户里绑了也验证不了,催他去绑是把人往死路上引
 * (与 2026-08-30 定的「没配邮件就把邮箱整条路关掉」同一条口径)。
 */
export function recoveryNudgeText(nudge: RecoveryNudge, mailReady: boolean): { lead: string; rest: string } | null {
  if (nudge === 'ok') return null;
  const lead = mailReady ? '绑定邮箱或开启两步验证' : '开启两步验证';
  return {
    lead,
    rest: nudge === 'none'
      ? ',忘记密码时才能自助找回。现在你的账号还没有可用的找回方式。'
      // 「只有支付密码」要说清它能用、但建议再加一条 —— 说成「没有找回方式」就是假话。
      : ',多一条更稳妥。你现在只能用支付密码找回,而它和登录密码是绑在一起设置的。',
  };
}
