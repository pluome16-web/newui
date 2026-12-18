import { requireUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { tenantById } from '@/lib/tenant';
import { vipCenterView } from '@/lib/vipView';
import { jsonOk, handleError } from '@/lib/api';

// Player VIP center read model (new config.vip model): level/XP, tier table, reward
// config, per-group rebate rates. {enabled:false} when VIP is off (client hides entry).
// `?live=1`:要次日场馆「今日已打」的实时数(返水页带)。VIP 页不带 —— 它不显示比例表,
// 默认算的话每次打开都白付一次汇总(返水第二期 PRD §3.6)。
export async function GET(req: Request) {
  try {
    const wantLive = new URL(req.url).searchParams.get('live') === '1';
    const user = await requireUser();
    const dbUser = await prisma.user.findUnique({ where: { id: user.id }, select: { id: true, vipLevel: true, vipXp: true } });
    if (!dbUser) throw new Error('用户不存在');
    const tenant = await tenantById(user.tenantId);
    if (!tenant) throw new Error('租户不存在');
    return jsonOk(await vipCenterView(tenant, dbUser, { liveTurnover: wantLive }));
  } catch (e) {
    return handleError(e);
  }
}
