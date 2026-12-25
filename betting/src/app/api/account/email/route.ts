import { z } from 'zod';
import { requireUser, requireUserEvenIfSiteSuspended } from '@/lib/auth';
import { tenantById } from '@/lib/tenant';
import { persistentRateLimit, ipRateLimit } from '@/lib/rateLimit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { sendIdentityCode, sendBindCode, confirmBind } from '@/lib/emailVerify';
import { verifyIdentity, type IdentityProofKind } from '@/lib/identityProof';
import { isMailReady } from '@/lib/mailer';
import { maskEmail } from '@/lib/passwordResetSpec';
import { prisma } from '@/lib/prisma';
import { assertNotDemoAccount } from '@/lib/demoAccountGuard';

// 安全中心的邮箱区。**两段式**(2026-08-30 用户拍板):
//   首绑:sendBindCode → confirmBind
//   换绑:proveIdentity(旧邮箱码 / 动态码 / 支付密码)→ sendBindCode → confirmBind
//
// 玩家**已登录**才能到这里,所以不需要枚举防护那一套 —— 他问的是自己的账号。
// 但仍要限流:发码会发信,不限流就是一个借我方服务器发垃圾邮件的入口。

export async function GET() {
  try {
    const user = await requireUserEvenIfSiteSuspended();
    const tenant = await tenantById(user.tenantId);
    const mailReady = tenant ? isMailReady(tenant) : false;
    // 待验证的地址存在令牌行里,**不在 `User.email`**(2026-08-30 起验证通过才写 User)。
    // 页面要能显示「正在验证 xx@yy」,否则玩家刷新一下就不知道自己走到哪了。
    const pending = await prisma.emailVerifyToken.findFirst({
      where: { userId: user.id, kind: 'bind', usedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' }, select: { email: true },
    });
    return jsonOk({
      // **只回脱敏值**。玩家自己知道自己的邮箱,而完整值一旦进了响应,
      // 就多了一个会被日志/前端缓存/截图带走的落点。
      email: maskEmail(user.email),
      verified: !!user.emailVerifiedAt,
      verifiedAt: user.emailVerifiedAt,
      pendingEmail: maskEmail(pending?.email ?? null),
      // 「本站开没开通邮件」决定这一区**能不能用** —— 2026-08-30 起没开通就整条关掉,
      // 不再留「能保存但永远验证不了」那个会让玩家误判自己安全的中间态。
      mailReady,
      // 另外两条自助路的状态 —— 提示与安全中心共用这份判断,**不在前端重算**。
      totpEnabled: user.twoFactorEnabled,
      paymentPinSet: !!user.paymentPasswordHash,
    });
  } catch (e) {
    return handleError(e);
  }
}

// 三个动作用**显式判别联合**,不靠「哪个字段传了」推断。
const schema = z.discriminatedUnion('action', [
  // 换绑第一步:给旧邮箱发一段「证明本人」的码
  z.object({ action: z.literal('sendIdentityCode') }),
  // 换绑第一步:提交证明(旧邮箱码 / 动态码 / 支付密码),通过后直接进入第二步发码
  z.object({
    action: z.literal('proveIdentity'),
    kind: z.enum(['emailCode', 'totp', 'paymentPin']),
    code: z.string().min(1).max(64),
    email: z.string().max(254),
  }),
  // 首绑:直接发新邮箱的码
  z.object({ action: z.literal('sendBindCode'), email: z.string().max(254) }),
  // 两种场景共用的终点
  z.object({ action: z.literal('confirm'), code: z.string().min(1).max(16) }),
]);

export async function POST(req: Request) {
  try {
    const user = await requireUser();
    // 演示账号是共享的:开着演示模式的站点上任何访客都能一键登录进来(PRD 2026-09-23-mobile-demo-panel §3.3)。
    await assertNotDemoAccount(user);
    const rl = await persistentRateLimit(`bind-email:${user.id}`, 8, 10 * 60_000);
    if (!rl.ok) return jsonError('操作过于频繁,请稍后再试', 429);
    // IP 维度也限一道:同一个人换着账号刷,按 userId 限不住。
    const ipRl = await ipRateLimit(req, 'bind-email-ip', 20, 10 * 60_000);
    if (!ipRl.ok) return jsonError('操作过于频繁,请稍后再试', 429);

    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const body = parsed.data;

    const tenant = await tenantById(user.tenantId);
    if (!tenant) return jsonError('租户不存在', 400);

    if (body.action === 'sendIdentityCode') {
      const r = await sendIdentityCode(tenant, user.id);
      return r.ok ? jsonOk({ sent: r.sent, masked: r.masked }) : jsonError(r.message, 400);
    }

    if (body.action === 'proveIdentity') {
      // **换绑才走这条**。首绑没有"旧的"可证,直接 sendBindCode。
      if (!user.emailVerifiedAt) return jsonError('当前账号还没有已验证的邮箱,请直接绑定', 400);
      const proof = await verifyIdentity({
        tenantId: user.tenantId, userId: user.id,
        kind: body.kind as IdentityProofKind, code: body.code,
      });
      if (!proof.ok) return jsonError(proof.message, 401);
      // 通过之后**立刻**发第二步的码 —— `bind` 行的存在就是"第一步已过"的凭据,
      // 不另设中间状态列(见 emailVerify 文件头)。
      const r = await sendBindCode({ tenant, userId: user.id, rawEmail: body.email });
      return r.ok ? jsonOk({ step: 'bind', sent: r.sent, masked: r.masked }) : jsonError(r.message, 400);
    }

    if (body.action === 'sendBindCode') {
      // 首绑专用。已有已验证邮箱的人必须先证明本人,不能绕过第一步。
      if (user.emailVerifiedAt) return jsonError('更换邮箱需要先验证身份', 400);
      const r = await sendBindCode({ tenant, userId: user.id, rawEmail: body.email });
      return r.ok ? jsonOk({ step: 'bind', sent: r.sent, masked: r.masked }) : jsonError(r.message, 400);
    }

    const r = await confirmBind({ tenantId: user.tenantId, userId: user.id, code: body.code });
    return r.ok ? jsonOk({ email: maskEmail(r.email), verified: true }) : jsonError(r.message, 400);
  } catch (e) {
    return handleError(e);
  }
}
