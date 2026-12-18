import 'server-only';
import { getProviderGame } from '@/lib/providerGames';
import { adapterOf } from './providerRegistry';
import type { LaunchArgs } from './gameAggregator';
import { providerGamesAvailable } from '@/lib/deploymentMode';

// Resolve the right aggregator for a provider game code and return its gameURL.
// Picks by the game's provider via the registry (`providerRegistry.ts`), not by any
// env switch — launching always uses the adapter registered for that provider.
// 2026-09-04(task-13):原来这里是 `switch (game.provider)` 三个 case,那是全仓唯一的真分发点;
// 接第四家要来这里加一个 case,而漏加的形态是启动报「暂不支持」、目录里却看得见。
// 现在按登记表分发,本文件**不再有任何按厂商的分支**(守卫钉住)。
export async function launchProviderGame(args: LaunchArgs): Promise<string> {
  // 自建模式:目录已返空,这里再兜一道 —— 旧书签/外部链接会绕过大厅直接打启动地址。
  if (!providerGamesAvailable()) throw new Error('本部署不提供第三方游戏');
  const game = await getProviderGame(args.gameCode);
  if (!game || !game.enabled) throw new Error('游戏不存在或已下架');
  // 对方侧下架(upstreamEnabled 由轮询兜底同步):目录里可能还有缓存入口,启动是最后一道闸
  if (!game.upstreamEnabled) throw new Error('游戏暂时不可用(供应商维护中)');
  const adapter = adapterOf(game.provider);
  if (!adapter) throw new Error(`暂不支持的游戏供应商: ${game.provider}`);
  return adapter.aggregator().launchUrl(args);
}

export function isProviderGameCode(code: string): boolean {
  return code.includes(':');
}
