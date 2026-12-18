import 'server-only';

// Third-party casino game aggregator abstraction (e.g. EliteHubz, cryptogame).
// Self-built games (Dice) do not use this; slots/live-dealer will plug in here.

export interface GameSummary {
  code: string;
  name: string;
  // 与内置分类键同源(2026-08-28 重排:slots→egame、table→boardcard、crash 删除)。
  category: 'egame' | 'live' | 'boardcard' | 'fishing' | 'lottery' | 'sports' | 'cryptoindex';
  provider: string;
  thumbnailUrl?: string;
}

export interface LaunchArgs {
  tenantId: string;
  userId: string;
  gameCode: string;
  currency: string;
  language: string;
  /** 玩家端类型,透传给供应商决定渲染。缺省按桌面。 */
  platform?: LaunchPlatform;
  /**
   * 玩家这一刻的来源 IP。**只在启动这一刻取得到** —— 之后供应商的钱包回调来自对方服务器。
   * 与 `platform` 一起存进启动票,注单页的「下注 IP / 设备」由它流出去
   * (PRD `2026-09-13-rounds-richer-fields.md` §3.2)。不传 = 那两列留空,不报错。
   */
  clientIp?: string | null;
  /**
   * 玩家设备的**一行人话**(`loginDeviceSpec.deviceModelLabel` 的产出),
   * 如 `三星 Galaxy S23 · Android 13 · Chrome` / `iPhone · iOS 17 · Safari` / `电脑 · Windows 10/11 · Chrome`。
   *
   * ⚠️ **与 `platform` 是两回事,别合并**:`platform` 只有 web/mobile 两档、**要透传给供应商**
   * 决定画面怎么渲染;这一格只进我方注单页给人看。合成一个的话,改展示措辞会改掉发给对方的值。
   */
  deviceLabel?: string | null;
  /**
   * 本次请求的**对外来源原值**(Host 头 + `x-forwarded-proto`,2026-09-15 T03,裁决 D-251)。
   * 目前只有 EliteHubz 用它拼「返回地址」;cryptogame 不用。
   *
   * ⚠️ **两个值都是玩家可控的,未核归属**。不许直接拼进任何对外地址 ——
   * 一律交 `lib/launchBackUrlSpec.providerBackUrl`(查 `TenantDomain` 归属 + 收口端口与协议)。
   */
  requestOrigin?: { host: string | null; proto: string | null };
}

export type LaunchPlatform = 'web' | 'mobile';

/** 从 User-Agent 判端类型。
 *
 *  为什么要有:游戏方 2026-07-27 明确「platform **不校验、原样透传游戏前端**,由前端按值渲染」。
 *  我方此前**写死传 `web`** —— 手机玩家会拿到桌面版布局,而且不报错、没有任何信号。
 *  平板归 `web`:它更接近桌面布局,且这一版不值得再引一档。 */
export function uaPlatform(userAgent: string | null | undefined): LaunchPlatform {
  const ua = String(userAgent ?? '');
  if (/iPad|Tablet/i.test(ua)) return 'web';
  return /Mobi|Android|iPhone|iPod/i.test(ua) ? 'mobile' : 'web';
}

export interface GameAggregator {
  name: string;
  listGames(): Promise<GameSummary[]>;
  launchUrl(args: LaunchArgs): Promise<string>;
}

// ⚠️ 2026-08-01 删除 `StubAggregator` 与 `getGameAggregator()`(以及 `GAME_AGGREGATOR` env)。
//
// **它们是死代码**:`getGameAggregator()` 全仓零调用点,而那个 env 却被登记进部署清单,
// impact 写着「不配则大厅只有自研游戏」—— **假的**。大厅目录走 DB(`providerGames.ts`),
// 三方启动按 `game.provider` 查 `providerRegistry.ts` 的登记表派发(2026-09-04 前是 `launch.ts` 里的 switch),配不配这个 env 行为完全一样。
// 运维照着配等于白配,而清单里那行看起来像真的。
//
// **本文件其余部分是活的、承重的**:`GameSummary` / `LaunchArgs` / `LaunchPlatform` /
// `uaPlatform` / `GameAggregator` 接口被 launch、PP、cryptogame、启动页与合约测试共 5 处引用。
// 接下一家供应商:实现本文件的 `GameAggregator` 接口,然后登记进 `providerRegistry.ts` 的 `PROVIDER_ADAPTERS`(`launch.ts` 不用改;漏登记守卫会叫)。
