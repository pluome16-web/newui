import { pageGuard } from '@/lib/adminSession';
import { providerStatesMap } from '@/lib/providerConsole';
import { currencyGates } from '@/lib/providerVendors';
import { GamesClient } from './GamesClient';

// 租户侧「游戏上架」:从平台目录里挑自己要上的。平台侧的目录管理在 /platform/games。
// 分类管理 2026-08-28 拆去了 /admin/game-categories(理由见那个文件)。
export default async function TenantGamesPage() {
  await pageGuard('games.manage', { side: 'tenant' });
  // 供应商连接四态:未启用的那家,游戏仍然列出、整批标「供应商未启用」、新上架的开关点不动
  //(服务端 PUT / bulk 同样拦)。理由见 GamesClient 的 providerStates。
  const providerStates = await providerStatesMap();
  // 厂牌币种闸(T15):不支持本站结算币种的厂牌,游戏仍然列出、整批标出来、开关点不动
  //(服务端 PUT / bulk 同样拦)。**存量已上架的标黄不动** —— 下架是产品动作,不由这道闸顺手做。
  const gates = await currencyGates();
  return <GamesClient isPlatform={false} section="library" providerStates={providerStates} currencyGates={gates} />;
}
