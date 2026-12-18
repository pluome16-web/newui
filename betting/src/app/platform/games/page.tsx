// 由 2026-08-13「平台/租户后台地址分离」拆出(PRD `2026-08-12-admin-url-split` 批 C)。
// **拆的是「这一页给谁看、怎么组装」,不是「这个数怎么算、长什么样」** ——
// 展示组件与查询层两侧共用、只搬不抄:抄成两份必然漂,而漂掉的形态是
// 同一笔钱在两个后台长得不一样。
import { pageGuard } from '@/lib/adminSession';
import { providerStatesMap } from '@/lib/providerConsole';
import { GamesClient } from '@/app/admin/games/GamesClient';

// 平台侧「游戏目录」:管全平台有哪些游戏(自研 + 三方)。租户侧管的是自己上架哪几款。
export default async function PlatformGamesPage() {
  await pageGuard('tenants.manage', { side: 'platform' });
  // 供应商连接四态:未启用的那家,游戏仍然列出、整批标「供应商未启用」(理由见 GamesClient 的 providerStates)。
  const providerStates = await providerStatesMap();
  return <GamesClient isPlatform section="library" providerStates={providerStates} />;
}
