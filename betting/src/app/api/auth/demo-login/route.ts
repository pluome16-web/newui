import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { createSession } from '@/lib/session';
import { resolveTenant } from '@/lib/tenant';
import { ipRateLimit } from '@/lib/rateLimit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { writeAudit } from '@/lib/audit';
import { AnalyticsEvents } from '@/lib/analyticsEvents';
import { currentVisitId } from '@/lib/visit';
import { cookies } from 'next/headers';
import { cookieSecure } from '@/lib/cookieSecurity';
import { demoModeEnabled, demoSlotUserId, DEMO_HOME_COOKIE, DEMO_HOME_LOTTO } from '@/lib/demoModeConfig';

// 手机「演示」面板的一键登录(PRD `2026-09-23-mobile-demo-panel` §3.2)。
//
// ── 刻意**不**走的几步(写在这里,免得下一个人「补齐」)────────────────────
// · 密码 / 2FA / 账号锁定:这条入口的意义就是免密;锁定尤其不能走 —— 别人对演示账号名
//   乱输密码(`recordLoginFailure`)会把它锁死,而这里照样能进;
// · `recordLogin`(新设备 / 异地提醒):共享账号每次演示都是「新设备」,会刷出一串站内信;
// · `recordLoginCountry`:共享账号的「最近国家」没有意义,还会喂给风控的异地判定。
// 保留的:`createSession`、`status === ACTIVE`、IP 限流、行为埋点;另写一条审计(`demo.login`),
// 让运营看得见演示号什么时候被谁的 IP 登进来过。
//
// ⚠️ 埋点 `user.login` 的 payload 是 strict 的触发源(当日首次登录送),本 PRD 原写「带 method:'demo'」,
// 实现时**没加** —— 加字段要给触发源升版本;区分演示登录靠上面那条审计。

const schema = z.object({ slot: z.union([z.literal(1), z.literal(2)]) });

export async function POST(req: Request) {
  try {
    // 租户只信 Host。**关着的站点上这个接口等于不存在**(404,不说「演示模式未开」)。
    const tenant = await resolveTenant();
    if (!tenant || !demoModeEnabled(tenant.config)) return jsonError('Not Found', 404);

    const rl = await ipRateLimit(req, `demo-login`, 10, 5 * 60 * 1000);
    if (!rl.ok) return jsonError('尝试过于频繁,请稍后再试', 429);

    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return jsonError('参数错误');

    // 统一一句,不区分「没配 / 不是本租户 / 被停用」—— 不泄露是哪个账号、为什么不行。
    const unavailable = () => jsonError('这个演示账号暂不可用', 400);
    const userId = demoSlotUserId(tenant.config, parsed.data.slot);
    if (!userId) return unavailable();
    const user = await prisma.user.findFirst({
      where: { id: userId, tenantId: tenant.id, role: 'PLAYER', status: 'ACTIVE' },
      select: { id: true, tenantId: true },
    });
    if (!user) return unavailable();

    await createSession(user.id);
    // 修订一(PRD §11):两颗按钮登同一个账号,区别在首页版式 —— 演示 2 写上开奖版标记,演示 1 清掉。
    // 首页只在「开着演示模式 + 登的是演示号 + 标记是 lotto」三条同时成立时才换版(`demoHomeVariant`)。
    if (parsed.data.slot === 2) {
      cookies().set(DEMO_HOME_COOKIE, DEMO_HOME_LOTTO, { path: '/', sameSite: 'lax', maxAge: 30 * 24 * 3600, secure: cookieSecure() });
    } else {
      cookies().delete(DEMO_HOME_COOKIE);
    }
    await writeAudit({
      tenantId: tenant.id, action: 'demo.login', targetType: 'user', targetId: user.id,
      metadata: { slot: parsed.data.slot },
    }).catch(() => {});
    AnalyticsEvents.userLogin(prisma, { tenantId: user.tenantId, userId: user.id, twoFactor: false, visitId: currentVisitId() }).catch(() => {});
    return jsonOk({ slot: parsed.data.slot });
  } catch (e) {
    return handleError(e);
  }
}
