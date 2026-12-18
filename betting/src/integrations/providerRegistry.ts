import 'server-only';
import type { GameAggregator } from './gameAggregator';
import {
  CRYPTOGAME_PROVIDER, ELITEHUBZ_PROVIDER,
  syncCryptoGameCatalog,
} from '@/lib/providerGames';
import { CryptoGameAggregator } from './cryptogame/client';
import { EliteHubzAggregator } from './elitehubz/client';
import { syncEliteHubzCatalog } from './elitehubz/catalog';

/**
 * **供应商 → 服务端适配器的登记表**(2026-09-04,task-13 · PRD §3.7 读法②)。
 *
 * 这里登记的是**带 `server-only` 的东西**(聚合器类 / 目录同步函数),所以它不能并进
 * `src/lib/providerCapabilities.ts` 那张纯表 —— 纯表被单测与订阅者直接 import,
 * 引进 prisma 链会让它不再是纯模块。两张表**键集必须相等**,`test/providerRegistry.test.ts` 钉住;
 * 纯表里的 `catalogSync` 记的是这里 `syncCatalog` 函数的**名字**,守卫逐字比对 ——
 * 名字对不上 = 登记的和接线的不是同一个函数。
 *
 * ── 接下一家要动的地方(漏任何一处守卫会叫)──────────────────────────────────
 * ① `providerGames.ts` 加 `export const XXX_PROVIDER = '…'`(守卫从这里动态枚举);
 * ② `providerCapabilities.ts` 登记前缀 / 派彩形态 / 目录同步函数名;
 * ③ 本表登记 `aggregator` 与 `syncCatalog`;
 * ④ `providerIntegrationSpec.ts` 登记字段清单与出站分类(那是本战役另一张表,守卫同形)。
 * `launch.ts` **不用改** —— 它按本表分发,没有任何按厂商的分支。
 */
export interface ProviderAdapter {
  /** 启动分发用。**每次调用新建实例**,与原 `switch` 里逐次 `new XxxAggregator()` 的行为一致。 */
  aggregator: () => GameAggregator;
  /** 目录同步;null = 这家没有目录同步。调度节奏各家不同(见 `scheduler.ts`),这里只登记函数本体。 */
  syncCatalog: (() => Promise<unknown>) | null;
}

export const PROVIDER_ADAPTERS: Record<string, ProviderAdapter> = {
  [CRYPTOGAME_PROVIDER]: { aggregator: () => new CryptoGameAggregator(), syncCatalog: syncCryptoGameCatalog },
  [ELITEHUBZ_PROVIDER]: { aggregator: () => new EliteHubzAggregator(), syncCatalog: syncEliteHubzCatalog },
};

/** 未登记返回 undefined,由调用方决定怎么报 —— 启动侧的文案是「暂不支持的游戏供应商」。 */
export function adapterOf(provider: string): ProviderAdapter | undefined {
  return Object.prototype.hasOwnProperty.call(PROVIDER_ADAPTERS, provider) ? PROVIDER_ADAPTERS[provider] : undefined;
}
