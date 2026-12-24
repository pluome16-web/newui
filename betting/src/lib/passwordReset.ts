import 'server-only';
import crypto from 'node:crypto';
import { prisma } from './prisma';
import { hashPassword, verifyPasswordOrBurn, recordPaymentFailure, clearPaymentFailures, isLocked, PAYMENT_LOCK_THRESHOLD, PAYMENT_LOCK_MS } from './auth';
import { revokeAllSessions } from './session';
import { lockedRetryMessage, LOCK_HEAD } from './lockNotice';
import { verifyTotpStep } from './totp';
import { sendMail, absoluteUrl, isMailReady } from './mailer';
import { writeAudit } from './audit';
import { securityNotice } from './securityNotice';
import { AnalyticsEvents } from './analyticsEvents';
import {
  RESET_TOKEN_TTL_MS, UNIFORM_FORGOT_ANSWER, UNIFORM_CREDENTIAL_FAIL,
  normalizeEmail, tokenVerdict, maskEmail, resetCooldownNotice, type ResetVia,
} from './passwordResetSpec';
import { parseWithdrawalConfig } from './withdrawalConfigSpec';
import type { Prisma, Tenant } from '@prisma/client';
import { isDemoAccount } from './demoModeConfig';
import { playerUiV2Enabled } from './playerUiV2Config';

// 密码重置的服务层(2026-08-05)。
//
// ── 这个文件存在的唯一理由:`applyReset` 只写一遍 ─────────────────────────
// 四条恢复路径(邮箱 / 两步验证 / 支付密码 / 客服协助)成功之后要做**同样的四件事**:
// 写新密码 · 吊销全部会话 · 落重置时刻与路径 · 清空登录失败计数与锁定。
// 各写一遍必然有一条漏其中一步 —— 而漏掉「吊销会话」的那条路,表现是
// **玩家改了密码、接管者那台设备上的登录还活着**,改密码看起来生效了,实际什么都没挡住。
// 所以四条路都必须走到下面那一个 `applyReset`,守卫钉住。

function hashToken(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

/** 生成一个重置令牌的明文。**明文只在返回值里出现一次**,之后库里只有 sha256。 */
function newToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

// ── 四条路共用的落地动作 ───────────────────────────────────────────────────

/**
 * **四条恢复路径唯一的落地出口。** 改密码 + 吊销全部会话 + 落时间戳与路径 + 清失败计数。
 *
 * 全部在**同一个事务**里 —— 这四件事必须同生同死:
 * · 只改密码不踢会话 = 接管者还在线,等于没改;
 * · 只踢会话不改密码 = 玩家被踢下线,却仍能用旧密码登回来;
 * · 不落 `passwordResetAt` = **提现冷静期整条失效**,而且零报错
 *   (那是这批唯一直接护住钱的东西)。
 */
export async function applyReset(args: {
  tx: Prisma.TransactionClient;
  tenantId: string;
  userId: string;
  newPassword: string;
  via: ResetVia;
  now: Date;
}): Promise<void> {
  const passwordHash = await hashPassword(args.newPassword);
  await args.tx.user.update({
    where: { id: args.userId },
    data: {
      passwordHash,
      passwordResetAt: args.now,
      passwordResetVia: args.via,
      // 清空登录失败计数与锁定:刚证明过身份的人不该还被上一轮的失败挡在门外。
      failedLoginCount: 0,
      lockedUntil: null,
    },
  });
  await revokeAllSessions(args.userId, args.tx as unknown as Parameters<typeof revokeAllSessions>[1]);
  // **不解除两步验证**:开了 2FA 的人重置密码后登录仍要过 2FA。
  // 解除的话,重置就成了一条绕过 2FA 的路 —— 那正好把最强的那道锁拆掉。
}

// ── 路径一:邮箱 ───────────────────────────────────────────────────────────

/**
 * 邮件里的链接指哪一页:**只有这两档**。`from` 来自请求体,谁都能填 —— 它只用来在两档之间选,
 * **绝不拼进地址**(拼进去就等于替攻击者往玩家信箱里发一条钓鱼链接)。
 * 只有恰为 `'v2'` **且**本租户开着新版,才指新版;乱值、外部地址、开关关着一律旧站。
 */
export function resetPagePath(from: unknown, tenantConfig: unknown): '/v2/reset-password' | '/reset-password' {
  return from === 'v2' && playerUiV2Enabled(tenantConfig) ? '/v2/reset-password' : '/reset-password';
}

/**
 * 申请邮箱重置。**回答永远一样**,不论邮箱存不存在、验没验证。
 *
 * ── 耗时也要不可区分 ──────────────────────────────────────────────────────
 * 回答一致但耗时不一致,接口照样是枚举器(发信要几百毫秒,不发信几毫秒)。
 * 所以**发信不等待** —— 建完令牌就返回,信在后台发。两条分支都只做
 * 「一次带索引的用户查询」,差别落在命中后多等的三次写库(令牌、审计、埋点)。
 *
 * **登记接受的残余风险**:这点耗时差测得出来(2026-12-24 开发环境各 30 次,中位 193 对 176 毫秒,两组大部分重叠)。
 * 挡批量探测靠的是同 IP 限流与图形验证码,不是靠耗时相等。
 * 真要抹平得给未命中分支也写一行垃圾数据 —— 代价(污染库 + 给攻击者一个写放大入口)
 * 大于收益。写在这里,是为了让下一个读到的人知道它没被解决,而不是没想到。
 */
export async function requestEmailReset(args: {
  tenant: Tenant;
  rawEmail: string;
  host: string | null;
  /** 从哪一版页面发起(请求体原样传进来,不可信);怎么用见 `resetPagePath`。 */
  from?: unknown;
}): Promise<{ answer: string }> {
  const email = normalizeEmail(args.rawEmail);
  // 格式不对也返回同一句 —— 「格式不对」和「没这个邮箱」分开说,同样是信息泄漏。
  if (!email) return { answer: UNIFORM_FORGOT_ANSWER };

  const user = await prisma.user.findFirst({
    // **只认已验证的邮箱**。填了没验证的等于没填 —— 这正是 §3.1 那条
    // 「注册时填了邮箱 ≠ 能找回密码」在代码里的落点。
    where: { tenantId: args.tenant.id, email, emailVerifiedAt: { not: null }, status: 'ACTIVE' },
    select: { id: true },
  });
  if (!user) return { answer: UNIFORM_FORGOT_ANSWER };
  // 演示账号(PRD 2026-09-23-mobile-demo-panel §3.3):按「查无此人」回同一句,**不说这是演示号**。
  // 共享账号若能被任何访客走找回改掉密码,演示就被一个人锁死了。
  if (isDemoAccount(args.tenant.config, user.id)) return { answer: UNIFORM_FORGOT_ANSWER };

  // 租户没配邮件:令牌不必建(建了也送不出去,只会在库里堆过期行)。
  if (!isMailReady(args.tenant)) return { answer: UNIFORM_FORGOT_ANSWER };

  const raw = await issueToken({ tenantId: args.tenant.id, userId: user.id, via: 'email' });
  const link = absoluteUrl(args.host, `${resetPagePath(args.from, args.tenant.config)}?token=${raw}`);
  // 冷静期时长取租户设置(2026-10-07:原写死 24 小时);关闭时不写这一行。
  const cooldown = resetCooldownNotice(parseWithdrawalConfig(args.tenant.config).resetCooldownHours);

  void sendMail(args.tenant, {
    to: email,
    subject: `${args.tenant.name} · 重置你的登录密码`,
    text: [
      `你好,`,
      ``,
      `我们收到了重置你账号登录密码的请求。点击下面的链接设置新密码:`,
      link,
      ``,
      `链接 30 分钟内有效,只能用一次。`,
      ...(cooldown ? [cooldown] : []),
      ``,
      `如果这不是你本人的操作,请忽略这封邮件 —— 你的密码不会有任何变化。`,
      `但如果你反复收到这类邮件,建议联系客服。`,
    ].join('\n'),
  }).catch(() => {});

  await writeAudit({
    tenantId: args.tenant.id, action: 'password.reset.requested', targetType: 'user', targetId: user.id,
    metadata: { via: 'email', masked: maskEmail(email) },
  }).catch(() => {});
  await AnalyticsEvents.passwordResetRequested(prisma, {
    tenantId: args.tenant.id, userId: user.id, via: 'email',
  }).catch(() => {});

  return { answer: UNIFORM_FORGOT_ANSWER };
}

// ── 路径二三:两步验证 / 支付密码 ─────────────────────────────────────────

export type CredentialKind = 'totp' | 'paymentPin';

export type CredentialResult =
  | { ok: true; token: string }
  // **失败一律同一句**:不区分「没这个用户名」「没开两步验证」「码错了」。
  | { ok: false; message: string };

/**
 * 凭现成的第二凭证换一个重置令牌。
 *
 * 两条路的判据不同,但**失败的表现必须一样** —— 否则「这个账号开了两步验证吗」
 * 就成了可探测的信息,攻击者据此挑没开的账号下手(第五轮复审据此砍掉了
 * 「找回页只显示可用路径」那条设计,这里是同一条口径在代码里的落点)。
 */
export async function recoverByCredential(args: {
  tenant: Tenant;
  username: string;
  kind: CredentialKind;
  code: string;
  now?: Date;
}): Promise<CredentialResult> {
  const now = args.now ?? new Date();
  const fail: CredentialResult = { ok: false, message: UNIFORM_CREDENTIAL_FAIL };
  const username = (args.username ?? '').trim();
  if (!username || !args.code) return fail;

  const found = await prisma.user.findFirst({
    where: { tenantId: args.tenant.id, username },
    select: {
      id: true, status: true, twoFactorEnabled: true, twoFactorSecret: true, lastTotpStep: true,
      paymentPasswordHash: true, paymentFailCount: true, paymentLockedUntil: true,
    },
  });
  // 演示账号当作查无此人(PRD 2026-09-23-mobile-demo-panel §3.3):下面各分支照旧跑(含那次「烧 bcrypt」),
  // 所以回话与耗时都与陌生用户名一样 —— 也不会累计演示号的支付密码失败次数。
  const user = found && isDemoAccount(args.tenant.config, found.id) ? null : found;

  if (args.kind === 'paymentPin') {
    // **不管用户存不存在都跑一次 bcrypt**(`verifyPasswordOrBurn` 的既有用途):
    // 少跑一次的话,「查无此人」会明显更快,用户名就被枚举出来了。
    const okPin = await verifyPasswordOrBurn(args.code, user?.paymentPasswordHash);
    if (!user || user.status !== 'ACTIVE' || !user.paymentPasswordHash) return fail;
    // 锁定优先于校验结果:锁着的时候连"对不对"都不告诉他。
    // **这一句要说真话** —— 锁定是玩家自己能感知的状态(提现也会被锁),
    // 藏着不说只会让他反复试、把锁续上。
    if (isLocked(user.paymentLockedUntil)) {
      return { ok: false, message: lockedRetryMessage(LOCK_HEAD.payment, user.paymentLockedUntil, now) };
    }
    if (!okPin) {
      const locked = await recordPaymentFailure(user);
      return {
        ok: false,
        // 锁定时长引常量动态算,别再写死分钟数(2026-09-22 PAYMENT_LOCK_MS 15→5 分钟时曾漏改此处的字面量)。
        message: locked
          ? `支付密码连续错误 ${PAYMENT_LOCK_THRESHOLD} 次,已临时锁定 ${PAYMENT_LOCK_MS / 60_000} 分钟。`
          : UNIFORM_CREDENTIAL_FAIL,
      };
    }
    await clearPaymentFailures({ id: user.id, paymentFailCount: user.paymentFailCount, paymentLockedUntil: user.paymentLockedUntil });
    const token = await issueToken({ tenantId: args.tenant.id, userId: user.id, via: 'paymentPin' });
    await afterCredentialSuccess(args.tenant.id, user.id, 'paymentPin');
    return { ok: true, token };
  }

  // ── TOTP ────────────────────────────────────────────────────────────────
  if (!user || user.status !== 'ACTIVE' || !user.twoFactorEnabled || !user.twoFactorSecret) return fail;
  const step = verifyTotpStep(user.twoFactorSecret, args.code, now.getTime());
  if (step == null) return fail;
  // **防重放必须与登录同源**(第五轮复审补):登录侧已经在消费 `lastTotpStep`
  // (同一个 30 秒动态码用过即废)。恢复这条路不消费的话,偷看到一个码的人
  // 可以拿**同一个码**先重置密码、再登录 —— 防重放只防了一半,等于没防。
  if (user.lastTotpStep != null && step <= user.lastTotpStep) {
    return { ok: false, message: '这个动态码已经用过了,请等待下一个(约 30 秒)。' };
  }
  await prisma.user.update({ where: { id: user.id }, data: { lastTotpStep: step } });
  const token = await issueToken({ tenantId: args.tenant.id, userId: user.id, via: 'totp' });
  await afterCredentialSuccess(args.tenant.id, user.id, 'totp');
  return { ok: true, token };
}

async function afterCredentialSuccess(tenantId: string, userId: string, via: ResetVia): Promise<void> {
  await writeAudit({
    tenantId, action: 'password.reset.requested', targetType: 'user', targetId: userId, metadata: { via },
  }).catch(() => {});
  await AnalyticsEvents.passwordResetRequested(prisma, { tenantId, userId, via }).catch(() => {});
}

// ── 建令牌(四条路共用)───────────────────────────────────────────────────

/**
 * 建一个重置令牌,返回**明文**(之后再也拿不到)。
 *
 * 同一账号只保留最新一个有效令牌:再次申请让旧的立即失效。
 * 这条不是洁癖 —— 玩家连点两次「发送邮件」时,他手里会有两封信,
 * 而他多半会点**先到的那封**;不作废旧的,两个令牌都能用,窗口白白变宽。
 */
async function issueToken(args: {
  tenantId: string; userId: string; via: ResetVia;
  issuedByOperatorId?: string; codeCipher?: string; rawOverride?: string;
}): Promise<string> {
  const raw = args.rawOverride ?? newToken();
  await prisma.$transaction(async (tx) => {
    await tx.passwordResetToken.updateMany({
      where: { tenantId: args.tenantId, userId: args.userId, usedAt: null },
      data: { usedAt: new Date() },
    });
    await tx.passwordResetToken.create({
      data: {
        tenantId: args.tenantId, userId: args.userId, via: args.via,
        tokenHash: hashToken(raw),
        expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS),
        issuedByOperatorId: args.issuedByOperatorId ?? null,
        codeCipher: args.codeCipher ?? null,
      },
    });
  });
  return raw;
}

// ── 提交新密码(四条路共用的终点)─────────────────────────────────────────

/**
 * 只看令牌有没有效,**不动任何东西**。给「玩家手输客服码」那一步做即时校验用。
 *
 * 与 `completeReset` 共用 `tokenVerdict` —— 两处各写一套判定的话,
 * 会出现「探测说有效、提交说无效」这种自相矛盾的表现,而玩家无从理解。
 */
export async function peekResetToken(
  tenantId: string, rawToken: string, now = new Date(),
): Promise<{ ok: true; via: ResetVia } | { ok: false; message: string }> {
  const row = await prisma.passwordResetToken.findUnique({ where: { tokenHash: hashToken(rawToken) } });
  if (!row || row.tenantId !== tenantId) return { ok: false, message: tokenVerdict(null, null, now).message };
  const user = await prisma.user.findFirst({ where: { id: row.userId, tenantId }, select: { status: true } });
  const v = tokenVerdict(row, user?.status, now);
  if (!v.ok) return { ok: false, message: v.message };
  return { ok: true, via: row.via as ResetVia };
}

export type CompleteResult =
  | { ok: true; via: ResetVia; userId: string }
  | { ok: false; message: string };

/**
 * 拿令牌换新密码。四条路的**唯一终点**。
 *
 * 认领用 `updateMany(where usedAt:null)` 而不是「先查后写」——
 * 并发提交两次时只有一次 `count === 1`,另一次拿到 0 就是输了。
 * 先查后写的话两条都会看到 `usedAt === null`,然后各改一次密码
 * (后写的那次赢),而两次都会回「成功」。
 */
export async function completeReset(args: {
  tenantId: string;
  rawToken: string;
  newPassword: string;
  now?: Date;
}): Promise<CompleteResult> {
  const now = args.now ?? new Date();
  const row = await prisma.passwordResetToken.findUnique({ where: { tokenHash: hashToken(args.rawToken) } });
  // 跨租户:令牌属于哪个租户就只能在哪个租户用。
  // A 租户的链接在 B 租户域名下点开必须无效,否则同名账号会被串改。
  if (!row || row.tenantId !== args.tenantId) {
    return { ok: false, message: tokenVerdict(null, null, now).message };
  }
  const user = await prisma.user.findFirst({
    where: { id: row.userId, tenantId: args.tenantId },
    select: { id: true, status: true, username: true },
  });
  const v = tokenVerdict(row, user?.status, now);
  if (!v.ok || !user) return { ok: false, message: v.message };
  // 演示账号(PRD 2026-09-23-mobile-demo-panel §3.3):令牌可能是开演示模式之前签的,这里再拦一次,按「链接无效」回。
  const demoTenant = await prisma.tenant.findUnique({ where: { id: args.tenantId }, select: { config: true } });
  if (isDemoAccount(demoTenant?.config, user.id)) return { ok: false, message: tokenVerdict(null, null, now).message };

  const via = (row.via as ResetVia);
  try {
    await prisma.$transaction(async (tx) => {
      const claim = await tx.passwordResetToken.updateMany({
        where: { id: row.id, usedAt: null }, data: { usedAt: now },
      });
      if (claim.count !== 1) throw new Error('RACE');
      await applyReset({ tx, tenantId: args.tenantId, userId: user.id, newPassword: args.newPassword, via, now });
    });
  } catch (e) {
    if (e instanceof Error && e.message === 'RACE') {
      return { ok: false, message: '这个重置链接刚刚已经被用过了。请用新密码登录,或重新申请一次。' };
    }
    throw e;
  }

  await writeAudit({
    tenantId: args.tenantId, action: 'password.reset.completed', targetType: 'user', targetId: user.id,
    metadata: { via },
  }).catch(() => {});
  // **四条路径都通知**(2026-08-30)。改之前只有「客服协助」那一条发站内信,
  // 而邮箱 / 两步验证 / 支付密码那三条一声不响 —— 一个被别人重置掉密码的玩家
  // 完全收不到任何信号,直到他自己登不进来。
  void securityNotice('password_reset_completed', { tenantId: args.tenantId, userId: user.id });
  await AnalyticsEvents.passwordResetCompleted(prisma, {
    tenantId: args.tenantId, userId: user.id, via,
  }).catch(() => {});

  return { ok: true, via, userId: user.id };
}
