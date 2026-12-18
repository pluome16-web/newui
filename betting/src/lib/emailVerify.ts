import 'server-only';
import { prisma } from './prisma';
import { sendMail, isMailReady } from './mailer';
import { normalizeEmail, maskEmail } from './passwordResetSpec';
import {
  EMAIL_CODE_TTL_MS, EMAIL_CODE_MAX_ATTEMPTS, canResend, emailCodeVerdict,
  generateEmailCode, hashEmailCode, type EmailCodeKind,
} from './emailCodeSpec';
import { securityNotice } from './securityNotice';
import { writeAudit } from './audit';
import type { Tenant } from '@prisma/client';

// 邮箱绑定与验证(2026-08-05;2026-08-30 改为验证码 + 双向验证)。
//
// ── 为什么「验证」这一步不能省 ────────────────────────────────────────────
// 不验证归属的话,玩家填错一个字母、或恶意填**别人的**邮箱,重置码就发给了别人。
// 这不是体验问题,是直通余额的账户接管。所以:**找回时只认 `emailVerifiedAt != null`。**
//
// ── 唯一性为什么在这里判,而不是数据库约束 ────────────────────────────────
// 正确口径是「同一租户内**已验证**的邮箱唯一」,而 Prisma 表达不了部分唯一索引。
// 硬加 `@@unique([tenantId, email])` 会产生两个真缺陷(第五轮复审查出,ADR-43 记录):
//   ① **未验证的填写会占坑** —— 谁都能注册时随手填别人的邮箱且不去验证,
//      真正的主人就永远绑不上自己的邮箱;
//   ② 第二个人撞唯一约束时的报错**本身就是一个邮箱枚举器**。
// 所以约束下沉到「验证通过」那一刻,用 advisory 锁串行化 ——
// 与建账、提现日限额同一个既有并发模式,不发明第二套。
//
// ── 2026-08-30 的两处方向改动,改之前请先读完 ──────────────────────────────
//
// **(一)验证通过之前不动 `User.email`。**
// 原实现是一提交就写 `email` 并把 `emailVerifiedAt` 置空,注释理由是
// 「中间态宁可没有找回能力,也不能让一个已经不是我的邮箱还能收重置码」。
// **那条理由的前提是「换绑不需要再认证」** —— 当时任何人拿到会话就能换。
// 现在换绑第一步要先证明本人,前提不成立了:发起换绑的就是本人,
// 所以让旧邮箱**保持有效直到新地址验证通过**严格更好 —— 中途放弃不会让他失去退路。
// 待验证的地址存在 `EmailVerifyToken.email`,不进 `User`。
//
// **(二)换绑要「新旧都验」(用户 2026-08-30 拍板)。**
// 只验新邮箱是挡不住会话被盗者的 —— 他填自己的邮箱、收自己的码,照样换成功。
// 只验旧邮箱又挡不住玩家把新地址填错、绑到一个收不到信的邮箱上(等于自断退路)。
// 所以两段都要:`identity`(发旧邮箱,证明你是本人)→ `bind`(发新邮箱,确认能收信)。
// 第一步也可以用两步验证动态码或支付密码代替(见 `identityProof.ts`),
// 那时不产生 identity 行,直接进 bind 段。

export type SendResult =
  | { ok: true; sent: boolean; masked: string }
  | { ok: false; message: string };

/** 这一段当前那条有效的码行(用于节流与判定)。 */
async function latest(userId: string, kind: EmailCodeKind) {
  return prisma.emailVerifyToken.findFirst({
    where: { userId, kind, usedAt: null },
    orderBy: { createdAt: 'desc' },
  });
}

/**
 * 发一段验证码。
 *
 * @param kind `identity` 发给**旧**邮箱(证明本人),`bind` 发给**新**地址(确认可达)
 * @param toEmail 收件地址;`identity` 段由调用方传当前已验证邮箱
 */
async function issueCode(args: {
  tenant: Tenant; userId: string; kind: EmailCodeKind; toEmail: string; now: Date;
}): Promise<SendResult> {
  const prev = await latest(args.userId, args.kind);
  const gate = canResend(prev?.createdAt ?? null, args.now);
  if (!gate.ok) {
    return { ok: false, message: `请稍等 ${Math.ceil(gate.waitMs / 1000)} 秒再重新获取验证码` };
  }

  const code = generateEmailCode();
  await prisma.$transaction(async (tx) => {
    // ⚠️ 作废旧行**必须带 kind**。不带的话,「发新邮箱的码」会把「刚验过旧邮箱那条」
    // 一起作废 —— 而后者的存在正是"第一步已通过"的凭据,整条换绑会莫名回到起点。
    await tx.emailVerifyToken.updateMany({
      where: { tenantId: args.tenant.id, userId: args.userId, kind: args.kind, usedAt: null },
      data: { usedAt: args.now },
    });
    await tx.emailVerifyToken.create({
      data: {
        tenantId: args.tenant.id, userId: args.userId, email: args.toEmail, kind: args.kind,
        tokenHash: hashEmailCode(args.userId, args.kind, code),
        expiresAt: new Date(args.now.getTime() + EMAIL_CODE_TTL_MS),
      },
    });
  });

  const ready = isMailReady(args.tenant);
  if (ready) {
    void sendMail(args.tenant, {
      to: args.toEmail,
      subject: `${args.tenant.name} · 邮箱验证码 ${code}`,
      text: [
        `你好,`,
        ``,
        `你的验证码是:${code}`,
        ``,
        `${Math.round(EMAIL_CODE_TTL_MS / 60_000)} 分钟内有效,最多可以试 ${EMAIL_CODE_MAX_ATTEMPTS} 次。`,
        args.kind === 'identity'
          ? `它用于确认「更换绑定邮箱」这个操作确实是你本人发起的。`
          : `它用于确认这个邮箱地址属于你。`,
        ``,
        `如果这不是你本人的操作,请忽略这封邮件,并检查你的账号是否安全。`,
      ].join('\n'),
    }).catch(() => {});
  }
  return { ok: true, sent: ready, masked: maskEmail(args.toEmail) ?? args.toEmail };
}

/**
 * 校验一段验证码。成功时把那一行认领掉(`usedAt`),失败时把 `attempts` 加一。
 *
 * **失败也要写库** —— 不写的话那 5 次上限等于不存在,6 位码就成了可以硬试的东西。
 */
async function checkCode(args: {
  tenantId: string; userId: string; kind: EmailCodeKind; code: string; now: Date;
}): Promise<{ ok: true; email: string } | { ok: false; message: string }> {
  const row = await latest(args.userId, args.kind);
  const v = emailCodeVerdict(row, args.now);
  if (!v.ok) return { ok: false, message: v.message };
  if (!row || row.tenantId !== args.tenantId) return { ok: false, message: '请先获取验证码' };

  if (row.tokenHash !== hashEmailCode(args.userId, args.kind, args.code)) {
    await prisma.emailVerifyToken.update({ where: { id: row.id }, data: { attempts: { increment: 1 } } });
    const left = EMAIL_CODE_MAX_ATTEMPTS - (row.attempts + 1);
    return {
      ok: false,
      message: left > 0 ? `验证码不正确,还可以试 ${left} 次` : '验证码已连续错误多次,请重新获取',
    };
  }
  // 认领:并发提交两次只有一次拿到 count===1。
  const claim = await prisma.emailVerifyToken.updateMany({
    where: { id: row.id, usedAt: null }, data: { usedAt: args.now },
  });
  if (claim.count !== 1) return { ok: false, message: '这个验证码刚刚已经用过了' };
  return { ok: true, email: row.email };
}

/** 第一步:给**旧**邮箱发码(仅当账号已有已验证邮箱)。 */
export async function sendIdentityCode(tenant: Tenant, userId: string, now = new Date()): Promise<SendResult> {
  const user = await prisma.user.findFirst({
    where: { id: userId, tenantId: tenant.id },
    select: { email: true, emailVerifiedAt: true },
  });
  if (!user?.email || !user.emailVerifiedAt) return { ok: false, message: '当前账号没有已验证的邮箱' };
  if (!isMailReady(tenant)) return { ok: false, message: '本站尚未开通邮件服务,请改用两步验证或支付密码来验证身份' };
  return issueCode({ tenant, userId, kind: 'identity', toEmail: user.email, now });
}

/** 第一步(旧邮箱这条路)的校验。通过 = 允许进入第二步。 */
export async function checkIdentityCode(tenantId: string, userId: string, code: string, now = new Date()) {
  return checkCode({ tenantId, userId, kind: 'identity', code, now });
}

/**
 * 第二步:给**新地址**发码。
 *
 * **调用方必须先确认第一步已通过**(换绑场景)或账号本来就没有已验证邮箱(首绑场景)——
 * 这个函数不自己判,因为第一步有三条等价的路(旧邮箱码 / TOTP / 支付密码),
 * 判定归 `identityProof`,这里只负责发码。
 */
export async function sendBindCode(args: {
  tenant: Tenant; userId: string; rawEmail: string; now?: Date;
}): Promise<SendResult> {
  const now = args.now ?? new Date();
  const email = normalizeEmail(args.rawEmail);
  if (!email) return { ok: false, message: '邮箱格式不对,请检查后重填' };

  const user = await prisma.user.findFirst({
    where: { id: args.userId, tenantId: args.tenant.id },
    select: { email: true, emailVerifiedAt: true },
  });
  if (!user) return { ok: false, message: '账号不存在' };
  if (user.email === email && user.emailVerifiedAt) {
    return { ok: false, message: '这个邮箱已经验证过了,不用再验一次' };
  }

  // **早失败**:先看一眼有没有别人已验证同一个邮箱。它**不是**权威判定
  // (权威判定在 `confirmBind` 的锁内),只是让玩家在填写的当下就知道,
  // 而不是收了码、输完才被拒。
  const taken = await prisma.user.findFirst({
    where: { tenantId: args.tenant.id, email, emailVerifiedAt: { not: null }, id: { not: args.userId } },
    select: { id: true },
  });
  if (taken) return { ok: false, message: '这个邮箱已经被本站另一个账号验证绑定了' };

  if (!isMailReady(args.tenant)) {
    // 本站没开通邮件 = 这条路整个不可用(2026-08-30 用户拍板)。
    // 改之前是「邮箱能存下来,只是验证不了」—— 而那个中间态会让玩家以为自己有退路了。
    return { ok: false, message: '本站尚未开通邮箱找回,请改用两步验证或支付密码' };
  }
  return issueCode({ tenant: args.tenant, userId: args.userId, kind: 'bind', toEmail: email, now });
}

export type ConfirmResult = { ok: true; email: string } | { ok: false; message: string };

/**
 * 第二步的校验 —— 也是**唯一性的权威判定点**(advisory 锁内)。
 *
 * 锁的粒度是 `(租户, 邮箱)`:两个人同时验证同一个邮箱时,一个赢一个被拒;
 * 锁在**别的**邮箱上的验证互不影响。
 */
export async function confirmBind(args: {
  tenantId: string; userId: string; code: string; now?: Date;
}): Promise<ConfirmResult> {
  const now = args.now ?? new Date();
  const checked = await checkCode({ tenantId: args.tenantId, userId: args.userId, kind: 'bind', code: args.code, now });
  if (!checked.ok) return checked;
  const email = checked.email;

  const before = await prisma.user.findUnique({ where: { id: args.userId }, select: { emailVerifiedAt: true } });
  const wasBound = !!before?.emailVerifiedAt;

  try {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`email-verify:${args.tenantId}:${email}`}, 0))`;
      // 锁内复检:抢在前面的那个人已经把这个邮箱验证了吗?
      const taken = await tx.user.findFirst({
        where: { tenantId: args.tenantId, email, emailVerifiedAt: { not: null }, id: { not: args.userId } },
        select: { id: true },
      });
      if (taken) throw new Error('TAKEN');
      // **到这一刻才写 `User.email`** —— 见文件头 (一)。
      await tx.user.update({ where: { id: args.userId }, data: { email, emailVerifiedAt: now } });
    });
  } catch (e) {
    if (e instanceof Error && e.message === 'TAKEN') {
      return { ok: false, message: '这个邮箱刚刚被本站另一个账号验证绑定了。请换一个邮箱。' };
    }
    throw e;
  }

  await writeAudit({
    tenantId: args.tenantId, action: wasBound ? 'email.changed' : 'email.verified',
    targetType: 'user', targetId: args.userId, metadata: { masked: maskEmail(email) },
  }).catch(() => {});
  void securityNotice(wasBound ? 'email_changed' : 'email_bound', {
    tenantId: args.tenantId, userId: args.userId, vars: { email: maskEmail(email) ?? '' },
  });
  return { ok: true, email };
}

