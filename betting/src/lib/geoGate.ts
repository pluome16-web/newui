/**
 * 地理封锁的**唯一判定**(纯函数,无 IO,edge 安全)。
 *
 * ── 为什么要抽出来 ────────────────────────────────────────────────────────
 * 2026-08-07 盘点查出这道闸有三个洞,而三个都不报错:
 *   ① 生产的 `BLOCKED_COUNTRIES` 是空的 —— 闸在,但从来没启用过;
 *   ② middleware 的 matcher **显式排除了 `/api`**,接口面完全不过闸 ——
 *      玩家在受限辖区打不开页面,却能直接调接口下注、提现;
 *   ③ 拿不到 CDN 国家头时零兜底,静默放行。
 * 判定留在 middleware 里就只能靠 grep 源码来验(纪律 ②ˣ:grep 证明不了它此刻指什么),
 * 所以抽成纯函数,让守卫**喂真实数据跑一遍**,两个方向都钉:该拦的拦 · 不该拦的不许拦。
 *
 * ── 豁免面为什么必须存在 ──────────────────────────────────────────────────
 * 这道闸拦的是**玩家**。而下面这些路径的请求方根本不是玩家:
 * 游戏方的回调服务器、租户自己主机上的出款签名器、自托管实例的上报进程。
 * 它们的出口 IP 落在哪个国家与合规无关 —— 拦了就是把正常的资金链路掐断,
 * 表现为「玩家下注失败 / 出款卡住 / 上报断流」,而且现场看不出与地理封锁有关。
 */

/** 不过地理闸的路径前缀。请求方不是玩家 —— 拦它们只会掐断资金链路。 */
export const GEO_EXEMPT_PREFIXES = [
  '/api/integrations/', // 游戏方 → 我方的无缝钱包回调
  '/api/internal/',     // 租户自己主机上的出款签名器
  '/api/central/',      // 自托管实例 → 中心的上报与授权
  '/api/health',        // 存活探测
] as const;

export type GeoVerdict =
  | { action: 'allow' }
  /** 命中封锁名单。 */
  | { action: 'block'; reason: 'blocked-country'; country: string }
  /** 闸开着但解析不出国家,且运维要求严格模式。 */
  | { action: 'block'; reason: 'unknown-country' };

export interface GeoGateInput {
  pathname: string;
  /** CDN 解出的两位国家码;拿不到就传空串。 */
  country: string;
  /** 封锁名单(已大写去空)。**空 = 整条闸不启用**。 */
  blocked: readonly string[];
  /**
   * 严格模式:闸启用了但解析不出国家时是否拒绝。
   *
   * **默认关**,而且这是有意的:没有 CDN 的部署(本机、自建实例、任何直连源站的形态)
   * 永远拿不到国家头 —— 默认开会把整站打死,而那种「全站 451」现场极难与配置错区分。
   * 合规上真要卡死,由运维显式设 `GEO_BLOCK_STRICT=1`,并且**先确认 CDN 头真的到得了源站**。
   */
  strict: boolean;
}

export function geoVerdict(input: GeoGateInput): GeoVerdict {
  // 名单为空 = 闸没启用。这一档要排在最前:没启用时连豁免都不必判。
  if (input.blocked.length === 0) return { action: 'allow' };
  if (GEO_EXEMPT_PREFIXES.some((p) => input.pathname.startsWith(p))) return { action: 'allow' };

  const country = input.country.trim().toUpperCase();
  if (!country) return input.strict ? { action: 'block', reason: 'unknown-country' } : { action: 'allow' };
  return input.blocked.includes(country)
    ? { action: 'block', reason: 'blocked-country', country }
    : { action: 'allow' };
}

/** 环境变量 → 名单。大写、去空、去重。 */
export function parseBlockedCountries(raw: string | undefined): string[] {
  return [...new Set((raw || '').split(',').map((c) => c.trim().toUpperCase()).filter(Boolean))];
}

/**
 * 接口请求不该跑获客采集那一套(种匿名标识 / 记来源)。
 * 那套东西是为**页面浏览**设计的:一次访问 = 一次浏览器会话。
 * 每个接口请求都种一次 cookie 会把「一次访问」稀释成「一次请求」,归因口径直接失真。
 */
export function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/');
}
