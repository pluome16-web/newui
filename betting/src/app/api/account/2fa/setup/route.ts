import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { generateSecret, otpauthUrl } from '@/lib/totp';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { assertNotDemoAccount } from '@/lib/demoAccountGuard';

// Generate a fresh secret and store it (not yet enabled). Returns the otpauth
// URL so the client can render a QR / manual key. Enable confirms with a code.
export async function POST() {
  try {
    const user = await requireUser();
    // 演示账号是共享的:开着演示模式的站点上任何访客都能一键登录进来(PRD 2026-09-23-mobile-demo-panel §3.3)。
    await assertNotDemoAccount(user);
    if (user.twoFactorEnabled) return jsonError('两步验证已开启');
    const secret = generateSecret();
    await prisma.user.update({ where: { id: user.id }, data: { twoFactorSecret: secret } });
    return jsonOk({ secret, otpauthUrl: otpauthUrl(secret, user.username) });
  } catch (e) {
    return handleError(e);
  }
}
