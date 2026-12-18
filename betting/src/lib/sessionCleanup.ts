import 'server-only';
import { prisma } from './prisma';
import { riskRules } from './risk';

/**
 * 会话与一次性令牌的**保留期清理**(2026-08-29,用户/登录模块盘点)。
 *
 * ── 为什么在此之前没有 ────────────────────────────────────────────────────
 * `Session` / `EmailVerifyToken` / `PasswordResetToken` 三张表**只增不减**:
 * 上线后每个玩家每次登录一行、每次找回一行,没有任何东西清理它们。
 * `docs/data-model.md` §3.4 的保留策略覆盖的是注单/交易/事件那几张重表,这三张不在内。
 *
 * ── ⚠️ 过期的会话行**不是垃圾**,删早了会静默削弱两件事 ────────────────────
 * 这是本模块最要紧的一条,按「删之前先列消费方」查出来的:
 *
 *  ① **多账号风控**(`risk.ts` 的 `linkedAccounts`)按 `lastSeenAt >= 今天-windowDays`
 *     查会话的 IP/UA 找关联账户 —— 它**不筛 `expiresAt`**,过期行照样是证据。
 *     而 `windowDays` 是**租户可配、且没有上限**的(默认 7)。按「过期即删」写的话,
 *     配了长窗口的租户,风控证据面会被悄悄削掉,而**没有任何地方会报错**。
 *
 * 所以保留期**不能拍一个固定数**,要按「谁还在用这些行」算 —— 见 `keepDaysFor`。
 *
 * ── 已接受的取舍(写明,不是没想到)────────────────────────────────────────
 * 超过保留期仍未登录的玩家,他的会话行会被清光,于是客服那边「最后登录时间」显示为空。
 * 接受:那已是 90 天以上不活跃的账号,这个字段本来也帮不上核身;
 * 而「每人保底留最近一条」要 window function,Prisma 写起来的复杂度不值这点收益。
 */

/**
 * 会话的**基础保留期**(天)。过期之后再留这么久才删。
 *
 * 90 天:比多账号风控的默认窗口(7 天)宽一个数量级,也够客服回看一个季度的登录史。
 * 它是**下限**不是上限 —— 真正的保留期由 `keepDaysFor` 取它与实际风控窗口的较大值。
 */
export const SESSION_RETENTION_DAYS = 90;

/** 一次性令牌的保留期(天)。它们的 TTL 以小时计,留 30 天足够任何事后追查。 */
export const TOKEN_RETENTION_DAYS = 30;

/**
 * 实际保留期 = `max(基础保留期, 各租户配的最大风控窗口 + 1)`。
 *
 * **动态取而不是硬编码**:`multiAccount.windowDays` 租户可配且无上限,
 * 某个租户配到 120 天时,固定 90 天的清理会把它最近一个月的风控证据删掉 ——
 * 而这件事不报错、不可见,只会表现为「多账号告警变少了」。
 * `+1` 是缓冲:清理与风控查询之间隔着一天的调度间隔。
 */
export async function keepDaysFor(): Promise<number> {
  const tenants = await prisma.tenant.findMany({ select: { id: true, config: true, slug: true, name: true, status: true } });
  let maxWindow = 0;
  for (const t of tenants) {
    // `riskRules` 收的是完整 Tenant 行;这里只取到判定需要的字段,类型上补齐即可。
    const w = riskRules(t as never).multiAccount.windowDays;
    if (w > maxWindow) maxWindow = w;
  }
  return Math.max(SESSION_RETENTION_DAYS, maxWindow + 1);
}

export interface SessionCleanupResult {
  /** 实际用的保留期(天)。进 summary —— 它是动态的,不写出来没人知道当轮按几天删的。 */
  keepDays: number;
  sessionsDeleted: number;
  emailTokensDeleted: number;
  resetTokensDeleted: number;
  /** 清理后仍在表里的会话行数。0 是可疑的(见 cronDegraded 的判据)。 */
  sessionsRemaining: number;
}

/**
 * 删掉**已过期且超过保留期**的行。
 *
 * 判据是两条**同时**成立:`expiresAt < now`(已失效)且 `expiresAt < now - keepDays`
 * (失效够久了)。只判后者的话,一个 TTL 很长的有效会话会被误删 —— 玩家当场掉线。
 */
export async function cleanupSessions(now: Date = new Date()): Promise<SessionCleanupResult> {
  const keepDays = await keepDaysFor();
  const cutoff = new Date(now.getTime() - keepDays * 86_400_000);
  const tokenCutoff = new Date(now.getTime() - TOKEN_RETENTION_DAYS * 86_400_000);

  const [sessions, emailTokens, resetTokens] = await Promise.all([
    prisma.session.deleteMany({ where: { expiresAt: { lt: cutoff } } }),
    prisma.emailVerifyToken.deleteMany({ where: { expiresAt: { lt: tokenCutoff } } }),
    prisma.passwordResetToken.deleteMany({ where: { expiresAt: { lt: tokenCutoff } } }),
  ]);

  return {
    keepDays,
    sessionsDeleted: sessions.count,
    emailTokensDeleted: emailTokens.count,
    resetTokensDeleted: resetTokens.count,
    sessionsRemaining: await prisma.session.count(),
  };
}
