import { pageGuard } from '@/lib/adminSession';
import { prisma } from '@/lib/prisma';
import { demoModeCfg } from '@/lib/demoModeConfig';
import { DemoModeClient } from './DemoModeClient';

// 后台「基础配置 → 演示模式」(PRD `docs/prd/2026-09-23-mobile-demo-panel.md` §3.4):
// 一个开关 + 一个演示账号(修订一)。首屏服务端直出(存的是 userId,这里换回用户名给运营看)。
export default async function Page() {
  const op = await pageGuard('settings.manage', { tenantOnly: true });
  const tenantId = op.tenantId ?? '';
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { config: true } });
  const c = demoModeCfg(tenant?.config);
  // 修订一(PRD §11):只有一个演示账号 —— 「演示 1 / 演示 2」登的都是它,区别在首页版式。
  const u = c.slot1UserId
    ? await prisma.user.findFirst({ where: { tenantId, id: c.slot1UserId }, select: { username: true } })
    : null;
  return <DemoModeClient initial={{ enabled: c.enabled, slot1: u?.username ?? '' }} />;
}
