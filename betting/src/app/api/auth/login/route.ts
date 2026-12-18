import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { verifyPasswordOrBurn, isLocked, recordLoginFailure, clearLoginFailures } from '@/lib/auth';
import { createSession } from '@/lib/session';
import { requireTenant } from '@/lib/tenant';
import { verifyTotpStep } from '@/lib/totp';
import { ipRateLimit } from '@/lib/rateLimit';
import { clientIp } from '@/lib/clientIp';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { lockedRetryMessage, LOCK_HEAD } from '@/lib/lockNotice';
import { recordLoginCountry } from '@/lib/geoip';
import { recordLogin } from '@/lib/loginAlert';
import { AnalyticsEvents } from '@/lib/analyticsEvents';
import { currentVisitId } from '@/lib/visit';
import { normalizeUsername } from '@/lib/identitySpec';
import { claimRecoveryCode, remainingRecoveryCodes } from '@/lib/recoveryCodes';
import { securityNotice } from '@/lib/securityNotice';

const schema = z.object({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(128),
  token: z.string().max(8).optional(), // 2FA TOTP code, when enabled
  // 备用恢复码(2026-08-30)。**与 token 分成两个字段** —— 见下方接收处的说明。
  recoveryCode: z.string().max(32).optional(),
});

export async function POST(req: Request) {
  try {
    const rl = await ipRateLimit(req, `login`, 10, 5 * 60 * 1000);
    if (!rl.ok) return jsonError('尝试过于频繁,请稍后再试', 429);

    const tenant = await requireTenant();
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('请输入账号和密码');
    const { password, token, recoveryCode } = parsed.data;
    // 登录键小写(2026-08-29):玩家用 `Alice` 注册、下次输 `alice`,以前会得到
    // 「账号或密码错误」—— 而那句话为防账号枚举不区分「密码错」和「没这个人」,
    // 于是他以为密码错了,反复试到**账号被锁**。
    const username = normalizeUsername(parsed.data.username);

    const user = await prisma.user.findUnique({
      where: { tenantId_username: { tenantId: tenant.id, username } },
    });
    // Per-account lockout (XFF-proof) — a locked account rejects even the correct password.
    if (user && isLocked(user.lockedUntil)) return jsonError(lockedRetryMessage(LOCK_HEAD.login, user.lockedUntil, new Date()), 429);
    // Always run bcrypt (even for a missing user) so timing doesn't leak existence.
    const passOk = await verifyPasswordOrBurn(password, user?.passwordHash);
    if (!user || !passOk) {
      if (user) await recordLoginFailure(user);
      return jsonError('账号或密码错误', 401);
    }
    if (user.status !== 'ACTIVE') return jsonError('账户已被停用', 403);

    let totpStep: number | null = null;
    let usedRecoveryCode = false;
    if (user.twoFactorEnabled && user.twoFactorSecret) {
      // **动态码与备用恢复码是两个字段**,不共用一个框靠形状分辨(2026-08-30)。
      // 6 位数字和 10 位字母数字确实分得开,但「靠形状推断」是本仓库反复栽跟头的形态。
      if (!token && !recoveryCode) return jsonError('需要两步验证动态码', 428);
      if (recoveryCode) {
        // 恢复码是丢了验证器的人唯一的自助出路。认领在服务层用 updateMany 判 count===1,
        // 两个并发登录不会把同一个码用两次。
        if (!(await claimRecoveryCode(user.id, recoveryCode))) {
          await recordLoginFailure(user);
          return jsonError('备用恢复码不正确或已被使用', 401);
        }
        usedRecoveryCode = true;
      } else {
        totpStep = verifyTotpStep(user.twoFactorSecret, token!);
        if (totpStep === null) { await recordLoginFailure(user); return jsonError('动态码错误', 401); }
        // Anti-replay: reject a code from a step already consumed.
        if (user.lastTotpStep != null && totpStep <= user.lastTotpStep) return jsonError('动态码已使用,请等待下一个', 401);
      }
    }

    await clearLoginFailures(user);
    if (totpStep != null) await prisma.user.update({ where: { id: user.id }, data: { lastTotpStep: totpStep } });
    // 用掉一个恢复码是**值得告诉玩家**的事:如果不是他本人,这条通知就是唯一的信号
    //(他的验证器还在自己手上,不会察觉有人已经绕过了 2FA)。
    if (usedRecoveryCode) {
      void securityNotice('recovery_code_used', {
        tenantId: user.tenantId, userId: user.id,
        vars: { remaining: String(await remainingRecoveryCodes(user.id)) },
      });
    }
    // 最近登录地:**国家没变就一次库都不写**(见 geoip.recordLoginCountry 的理由)。
    await recordLoginCountry(user.id, clientIp(req.headers));
    await createSession(user.id);
    // 异地 / 新设备提醒(2026-08-06)。**必须排在 createSession 之后** ——
    // 冷启动种子读的是「该玩家当前有效的 Session 行」,本次这一行要已经在库里;
    // 放到前面的话,老玩家上线后第一次登录会全被判成「新设备」,那就是提醒风暴。
    // `.catch` 吞:发信抖一下不能让玩家登不进来(与下面的埋点同处理)。
    recordLogin({
      tenant, userId: user.id,
      ip: clientIp(req.headers),
      userAgent: req.headers.get('user-agent'),
      host: req.headers.get('host'),
    }).catch((e) => console.error('[loginAlert] 登录判定失败', e));
    // 行为埋点(地基批 3):telemetry 档、post-commit、**.catch 吞** ——
    // 埋点绝不能挡住登录。放在路由而不是 createSession 里:后者只拿到 userId,
    // 没有 tenantId,而这里 user 整行在手(二审修正)。
    AnalyticsEvents.userLogin(prisma, { tenantId: user.tenantId, userId: user.id, twoFactor: totpStep != null, visitId: currentVisitId() }).catch(() => {});
    return jsonOk({ id: user.id, username: user.username, role: user.role });
  } catch (e) {
    return handleError(e);
  }
}
