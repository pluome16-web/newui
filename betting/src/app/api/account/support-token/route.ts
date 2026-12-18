import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { tenantById } from '@/lib/tenant';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { persistentRateLimit } from '@/lib/rateLimit';
import { issueSupportToken } from '@/lib/supportIntegration';

// 玩家进 AI 客服时的「换凭条」接口(PRD 2026-08-10 §3.3)。
//
// **必须是 POST,不能是 GET。** 凭条是一次性的(对面消费 `jti` 防重放),
// 而 GET 会被浏览器与中间代理**预取** —— 预取一次就把凭条烧掉了,
// 表现是玩家真正点开客服时被判身份无效,且除了控制台之外零信号。
//
// 未登录返回 401 而不是报错页:前端据此走匿名分支(客服本来就支持匿名访客),
// 找回密码这类未登录页才用得上客服。

export async function POST() {
  try {
    const user = await requireUser();

    // 这个接口每次进页都会被调,不限流等于给自己开了一台签名机。
    // 按 userId 分桶 —— 凭条是绑定到人的,IP 维度在这里没有意义。
    const rl = await persistentRateLimit(`support-token:${user.id}`, 30, 60_000);
    if (!rl.ok) return jsonError('请求过于频繁,请稍后再试', 429);

    const [tenant, dbUser] = await Promise.all([
      tenantById(user.tenantId),
      prisma.user.findUnique({
        where: { id: user.id },
        select: { id: true, tenantId: true, username: true, displayName: true, vipLevel: true, createdAt: true },
      }),
    ]);
    if (!dbUser) throw new Error('用户不存在');

    const issued = await issueSupportToken(tenant, dbUser);
    // 租户没开通客服 → 404。**不是 500、也不是空 200**:
    // 500 会让前端以为是故障去重试,空 200 会让前端拿一个 undefined 去 identify。
    if (!issued) return jsonError('本站未开通在线客服', 404);

    return jsonOk(issued);
  } catch (e) {
    if (e instanceof Error && e.message === 'UNAUTHENTICATED') {
      return jsonError('未登录', 401);
    }
    return handleError(e);
  }
}
