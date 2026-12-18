import { pageGuard } from '@/lib/adminSession';
import { adminTenantConfigView } from '@/lib/adminTenantConfig';
import { minigameStats, listMinigameRounds } from '@/lib/minigameAdmin';
import { tenantById, tenantTzOffsetMin } from '@/lib/tenant';
import { minigameEnabled, MINIGAMES } from '@/lib/minigameConfig';
import { toJsonSafe } from '@/lib/api';
import { MinigamesClient } from './MinigamesClient';

// 后台「营销 → 小游戏」(PRD `docs/prd/2026-09-19-minigames-wheel-chohan.md` §3.6):
// 开关与数据同页 —— 配置入口长在它所属的对象上。首屏三块(开关、近 7 天数据、逐局第一页)全部服务端直出。
export default async function Page() {
  const op = await pageGuard('settings.manage', { tenantOnly: true });
  const tenantId = op.tenantId ?? '';
  const [{ config }, tenant, rounds] = await Promise.all([
    adminTenantConfigView(tenantId),
    tenantById(tenantId),
    listMinigameRounds({ tenantId, page: 1, pageSize: 20 }),
  ]);
  const switches = Object.fromEntries(MINIGAMES.map((m) => [m.code, minigameEnabled(config, m.code)]));
  const stats = tenant ? toJsonSafe(await minigameStats({ tenantId, days: 7, tzOffsetMin: tenantTzOffsetMin(tenant) })) : null;
  return (
    <MinigamesClient
      initialSwitches={switches}
      initialStats={stats}
      initialRounds={toJsonSafe(rounds)}
      games={MINIGAMES.map((m) => ({ code: m.code, name: m.name }))}
    />
  );
}
