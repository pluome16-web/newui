import 'server-only';
import { prisma } from './prisma';
import { GAMES, GAME_META, getGameDef } from '@/games/registry';
import { listProviderGames } from './providerGames';
import { loadCategoryMaps, resolveCategory, hasHiddenCategories } from './gameCategories';
import { playableByPlayer } from './gameStateSpec';
import { makeVersionedCache, registerCatalogFace, CATALOG_VERSION_KEY } from './catalogCache';
import { getProviderIntegration, providerEnabled } from './providerIntegration';
import { providerPlayerFacing, withProviderGate, type ProviderGate } from './providerIntegrationSpec';
import { LOTTERIES, LOTTERY_CODES } from './lotteryCodes';

// 彩票码本搬去了 `./lotteryCodes`(纯层,2026-09-07 T01)——**只搬不改**,
// 这里原样 re-export,对外签名一个字没变(`gameCategories.ts` 仍从 `./games` 引)。
// 搬的理由写在那个文件头:带 `server-only` 的模块在 `tsx --test` 下 import 即抛,
// 于是场馆归属纯层引不动它,而「六合彩各玩法归并成一行」必须与这里同一份判定。
export { LOTTERY_CODES, isLotteryMeteringCode } from './lotteryCodes';

// Unified game catalog = self-built games (in-code registry) + third-party
// provider games (ProviderGame table, e.g. EliteHubz). Both flow through
// the same per-tenant allow/publish gate (TenantGame), keyed by game code.

export interface CatalogGameMeta {
  code: string;
  name: string;
  emoji: string; // display glyph
  description: string;
  kind: 'inhouse' | 'provider';
  /**
   * **二级:真实厂商**(聚合商下取 `vendorCode`,直连取 `provider`)。
   * 玩家端的厂商厅按它分,所以它不能变 —— 一级请读下面的 `source`。
   */
  provider: string; // 'inhouse' | 'PRGM' | 'REDT' | 'cryptogame' …
  /**
   * **一级:游戏从哪条路进来的**(聚合商 / 直连集成 / 自研)。2026-08-27 加。
   *
   * 此前只有压平后的 `provider`,一级信息丢了 —— 而平台谈授权时第一层就是它:
   * 「EliteHubz 这条线给不给」是一次商务决定,「Red Tiger 给不给」是它下面的细分。
   * 实测:`elitehubz` 2341 款(下挂 12 个二级)· `cryptogame` 12 · 自研 5。
   *
   * ⚠️ 一级与二级**不是同一把尺子**:同一家厂商可能有多条一级路径(经聚合商 / 直连)。
   * 合并成一层会让「这些款从哪来」永远说不清 —— 我方直连 PP 电子退役前就是这个形态。
   */
  source: string; // 'inhouse' | 'elitehubz' | 'cryptogame'
  /**
   * 真实厂牌的**展示名**(目录同步自对方,如「JILI」「Pragmatic Play」),三方专用、自研没有。
   * 2026-09-05(task-03,盘点 #12):玩家游戏卡的副标题读它 —— 此前卡上写的是接入方式的内部术语。
   * 它是**给人看的名字**,不是 key;取不到时卡片回落 `providerLabel(provider)`,
   * 两层都不许把 key 露给玩家。
   */
  vendorName?: string | null;
  category?: string; // 三方目录同步来的原始分类 key(仅内置默认解析用,展示请用 categoryLabel)
  categoryId: string; // 解析后的分类(三层:租户覆盖 → 平台指派 → 内置默认)
  categoryLabel: string;
  categorySort: number;
  imageUrl?: string | null; // 卡片图(三层回退:租户覆盖 → 平台默认 → null=前端用渐变+emoji)
  /** 电脑端游戏厅专用，官方镜像优先于运营上传。 */
  pcImageUrl?: string | null;
  officialImageUrl?: string | null;
  uploadedImageUrl?: string | null;
  /** 首页主推(2026-09-20):**租户维度**,只有 `publishedGameMeta` / `listTenantGames` 会填。
   *  排在该厅首页楼层的厂商卡之前;顺序看 `homeFeaturedSort`(小的在前,空的排后面)。 */
  homeFeatured?: boolean;
  homeFeaturedSort?: number | null;
  /** 我方总闸。**自研游戏没有这个概念**,恒 true —— 判定层把 undefined 也当开,两边一致。 */
  enabled?: boolean;
  /** 对方现实(目录同步写)。自研恒 true。 */
  upstreamEnabled?: boolean;
  disabledReason?: string | null;
  disabledAt?: string | null;
  disabledBy?: string | null;
  /** 从对方清单消失的那一刻(ISO)。判「维护中 vs 疑似退市」用。 */
  missingSince?: string | null;
  /** 人工确认退市的时刻(ISO)。非空 = 已退市。 */
  delistedAt?: string | null;
}

const CATEGORY_EMOJI: Record<string, string> = {
  // 键与 BUILTIN_CATEGORIES 同源(2026-08-28 重排)。取不到时回落 '🎮'。
  egame: '🎰', live: '♠️', boardcard: '🃏', fishing: '🎣', sports: '⚽', lottery: '🎯', cryptoindex: '📈',
};

// GameImage 每次上传新建一行、不复用 id,所以这个 URL 可安全长期强缓存(见 /api/games/image/[id])。
function imageUrlFor(imageId: string | null | undefined): string | null {
  return imageId ? `/api/games/image/${imageId}` : null;
}

// Route a game to the right place: provider games (slots/live) open in the
// launcher (/games/launch/[code]); self-built provably-fair games go to their
// own page (/games/[game]). Provider codes contain ':' so must be URL-encoded.
export function gameHref(g: { code: string; kind: 'inhouse' | 'provider' }): string {
  if (LOTTERY_CODES.has(g.code)) return `/lottery/${g.code}`; // 彩票走专属页,非即时游戏页(G1)
  return g.kind === 'provider'
    ? `/games/launch/${encodeURIComponent(g.code)}`
    : `/games/${g.code}`;
}

// The full catalog of game codes available to be allowed/published for a tenant.
// imageUrl/categoryId here reflect PLATFORM-level state only (no tenant context);
// listTenantGames/publishedGameMeta layer per-tenant overrides on top. Pass
// tenantId when available so tenant-private categories resolve for overrides.
export async function catalogMeta(
  tenantId?: string,
  // ⚠️ **只许后台读侧传 true**(2026-08-28)。见 `listProviderGames` 的说明:
  // 不传的话被停用/被对方下架的游戏会从后台游戏库里一起消失,运营再也点不回来。
  opts?: { includeHidden?: boolean },
): Promise<CatalogGameMeta[]> {
  const [defaults, provider, catMaps] = await Promise.all([
    prisma.gameCatalogImage.findMany({ select: { gameCode: true, imageId: true, source: true } }),
    listProviderGames({ includeHidden: opts?.includeHidden }),
    loadCategoryMaps(tenantId),
  ]);
  const defaultImage = new Map(defaults.map((d) => [d.gameCode, d]));
  const imageMeta = (gameCode: string) => {
    const image = defaultImage.get(gameCode);
    const url = imageUrlFor(image?.imageId);
    return {
      imageUrl: url,
      officialImageUrl: image?.source === 'UPSTREAM' ? url : null,
      uploadedImageUrl: image?.source === 'UPSTREAM' ? null : url,
    };
  };

  const inhouse: CatalogGameMeta[] = GAME_META.map((g) => {
    const cat = resolveCategory(catMaps, { gameCode: g.code, kind: 'inhouse' });
    return {
      code: g.code,
      name: g.name,
      emoji: g.emoji,
      description: g.description,
      kind: 'inhouse' as const,
      provider: 'inhouse',
      source: 'inhouse',
      categoryId: cat.id,
      categoryLabel: cat.label,
      categorySort: cat.sortOrder,
      ...imageMeta(g.code),
    };
  });
  const ext: CatalogGameMeta[] = provider.map((g) => {
    const cat = resolveCategory(catMaps, { gameCode: g.code, kind: 'provider', providerCategory: g.category });
    return {
      code: g.code,
      name: g.name,
      emoji: CATEGORY_EMOJI[g.category] ?? '🎮',
      description: g.vendorName ?? g.provider,
      vendorName: g.vendorName,
      kind: 'provider' as const,
      // 展示维度用真实厂商(聚合商下 provider 是网关名,13 家厂商会挤成一个厅);
      // 资金/幂等不读这里 —— 它们锚 ProviderTransaction.provider,不受影响。
      provider: g.vendorCode ?? g.provider,
      // 一级 = 网关/直连方本身(`ProviderGame.provider`),不受 vendorCode 影响。
      source: g.provider,
      category: g.category,
      categoryId: cat.id,
      categoryLabel: cat.label,
      categorySort: cat.sortOrder,
      ...imageMeta(g.code),
      enabled: g.enabled,
      upstreamEnabled: g.upstreamEnabled,
      disabledReason: g.disabledReason,
      // Date 不能跨 RSC 边界,统一转成 ISO 串(与 `toJsonSafe` 同一口径)。
      disabledAt: g.disabledAt ? g.disabledAt.toISOString() : null,
      disabledBy: g.disabledBy,
      missingSince: g.missingSince ? g.missingSince.toISOString() : null,
      delistedAt: g.delistedAt ? g.delistedAt.toISOString() : null,
    };
  });
  const lottery: CatalogGameMeta[] = LOTTERIES.map((l) => {
    const cat = resolveCategory(catMaps, { gameCode: l.code, kind: 'inhouse' }); // isLotteryGameCode → 彩票分类
    return {
      code: l.code, name: l.name, emoji: l.emoji, description: l.description,
      kind: 'inhouse' as const, provider: 'inhouse', source: 'inhouse',
      categoryId: cat.id, categoryLabel: cat.label, categorySort: cat.sortOrder,
      ...imageMeta(l.code),
    };
  });
  return [...inhouse, ...ext, ...lottery];
}

// Every code in the unified catalog (for tenant-game backfill).
async function catalogCodes(): Promise<string[]> {
  const provider = await listProviderGames();
  return [...GAMES.map((g) => g.code), ...provider.map((g) => g.code), ...LOTTERIES.map((l) => l.code)];
}

// Is this a code we know about (self-built or provider)?
export async function isKnownGameCode(code: string): Promise<boolean> {
  if (getGameDef(code)) return true;
  if (LOTTERY_CODES.has(code)) return true;
  return !!(await prisma.providerGame.findUnique({ where: { code } }));
}

// Ensure a TenantGame row exists for every catalog game (lazy backfill).
// New rows default to allowed=true (platform may restrict later) and
// published=false (tenant must opt-in to list — only published games show).
export async function ensureTenantGames(tenantId: string): Promise<void> {
  const existing = await prisma.tenantGame.findMany({
    where: { tenantId },
    select: { gameCode: true },
  });
  const have = new Set(existing.map((r) => r.gameCode));
  const codes = await catalogCodes();
  const missing = codes.filter((c) => !have.has(c));
  if (missing.length === 0) return;
  await prisma.tenantGame.createMany({
    // **默认未授权**(2026-08-27 用户拍板):新租户开出来时一款都不给,平台显式授权后才可用。
    //
    // 改之前是 `allowed: true` —— 于是「授权」这个动作从来没人做过(全平台 9464 条全是允许),
    // 那道闸形同虚设:平台以为自己在控制范围,实际是默认全开。
    //
    // ⚠️ 这条同样作用于**存量租户**:平台之后往目录里加新游戏时,各租户拿到的是未授权,
    // 要平台逐个租户决定。这与「新游戏由人工决定是否引入」的既有口径一致 ——
    // 引入是平台的决定,给谁用也是平台的决定,不该因为同步任务跑了一遍就自动铺开。
    data: missing.map((code) => ({ tenantId, gameCode: code, allowed: false, published: false })),
    skipDuplicates: true,
  });
}

// Admin view: every catalog game with this tenant's allowed/published flags
// + this tenant's cover-image/category overrides (fall back to platform state).
export async function listTenantGames(tenantId: string) {
  await ensureTenantGames(tenantId);
  const [rows, catMaps, catalog] = await Promise.all([
    prisma.tenantGame.findMany({ where: { tenantId } }),
    loadCategoryMaps(tenantId),
    catalogMeta(tenantId),
  ]);
  const byCode = new Map(rows.map((r) => [r.gameCode, r]));
  return catalog.map((g) => {
    const r = byCode.get(g.code);
    const cat = resolveCategory(catMaps, {
      gameCode: g.code, kind: g.kind, providerCategory: g.category, tenantOverrideId: r?.categoryId,
    });
    return {
      code: g.code,
      name: g.name,
      emoji: g.emoji,
      description: g.description,
      kind: g.kind,
      provider: g.provider,
      // 一级(来源)也要透出去 —— 后台游戏授权按两级筛。漏了它的话一级聚合全落在空 key 上,
      // 而接口不报错、列表也照常显示(2026-08-27 实机撞到)。
      source: g.source,
      categoryId: cat.id,
      categoryLabel: cat.label,
      categorySort: cat.sortOrder,
      allowed: r?.allowed ?? true,
      published: r?.published ?? false,
      imageUrl: imageUrlFor(r?.imageId) ?? g.imageUrl ?? null,
      hasOverride: !!r?.imageId,
      hasCategoryOverride: !!r?.categoryId,
      homeFeatured: r?.homeFeatured ?? false,
      homeFeaturedSort: r?.homeFeaturedSort ?? null,
      // ── 状态四字段**必须透传**(2026-08-29 修)────────────────────────────
      // 这里曾经重新映射时把它们全丢了,于是租户后台的「游戏状态」列对任何行都算出
      // 「正常」—— 玩家端的卡片已经蒙上「维护中」,租户后台却看不出任何异样,
      // 租户会以为自己站点坏了来找平台。列画了、口径层也对,死在中间这一层的丢字段。
      // (自研游戏没有这几条轴,undefined 被判定层视为开 —— 两边口径一致。)
      enabled: g.enabled,
      upstreamEnabled: g.upstreamEnabled,
      disabledReason: g.disabledReason,
      missingSince: g.missingSince,
      delistedAt: g.delistedAt,
    };
  });
}

// Player-visible game codes for a tenant: allowed AND published.

// ── 彩种展示闸(2026-07-31)──────────────────────────────────────────────
// 「六合彩配置」页的「启用彩种」原本**只管下注**:关掉之后玩家在大厅照样看得到卡片、
// 点得进去,只有下注才被拒 —— 卡片成了死链,而后台文案写的是「开启后玩家端才可见」。
// 现在它与「游戏上架」形成两道闸(与三方游戏的「平台授权 + 租户上架」同一个套路):
// **两道都开才对玩家可见**。
//
// 判定收在这一个函数里,下面三个出口(codes / meta / available)共用 ——
// 各写一次的话,必然出现「卡片藏了但地址还能进」或反过来。
async function disabledLotteryCodes(tenantId: string): Promise<Set<string>> {
  const rows = await prisma.lotteryConfig.findMany({
    where: { tenantId }, select: { lotteryCode: true, enabled: true },
  });
  const on = new Map(rows.map((r) => [r.lotteryCode, r.enabled]));
  // **没有配置行 = 从未配过 = 关**,与 `normalizeConfig` 的默认(enabled:false)一致。
  // 反过来默认开的话,平台一上架彩票,所有没配过的租户会突然多一个厅。
  return new Set([...LOTTERY_CODES].filter((c) => on.get(c) !== true));
}

export async function publishedGameCodes(tenantId: string): Promise<Set<string>> {
  const [rows, offLottery] = await Promise.all([
    prisma.tenantGame.findMany({
      where: { tenantId, allowed: true, published: true },
      select: { gameCode: true },
    }),
    disabledLotteryCodes(tenantId),
  ]);
  return new Set(rows.map((r) => r.gameCode).filter((c) => !offLottery.has(c)));
}

// Is a specific game available to a tenant's players (allowed && published)?
// 租户在本站隐藏了该游戏所属的平台分类?
//
// **廉价短路**:这个判定挂在 `isGameAvailable` 上,而后者在**每一笔三方下注**上都会跑。
// 绝大多数租户一个隐藏都没有 —— 先用一条带索引的存在性查询问一句,没有就原路返回,
// 不去解析分类。只有真的隐藏过的租户才走下面的完整解析。
async function inHiddenCategory(
  tenantId: string, gameCode: string, tenantOverrideId: string | null,
): Promise<boolean> {
  if (!(await hasHiddenCategories(tenantId))) return false;

  const maps = await loadCategoryMaps(tenantId);
  if (maps.hiddenIds.size === 0) return false;
  // 三方游戏要回目录取真实分类,否则内置默认恒兜底 'egame' —— 隐藏「电子」会误伤
  // 一批本该属于快开/真人的三方游戏(同 gameGroupKey 那处踩过的坑)。
  const pg = await prisma.providerGame.findUnique({
    where: { code: gameCode }, select: { category: true },
  });
  const cat = resolveCategory(maps, {
    gameCode,
    kind: pg ? 'provider' : 'inhouse',
    providerCategory: pg?.category ?? undefined,
    tenantOverrideId,
  });
  return maps.hiddenIds.has(cat.id);
}

export async function isGameAvailable(tenantId: string, gameCode: string): Promise<boolean> {
  const row = await prisma.tenantGame.findUnique({
    where: { tenantId_gameCode: { tenantId, gameCode } },
  });
  if (!row || !row.allowed || !row.published) return false;
  // ── 平台维度的两条轴(2026-08-28 补)────────────────────────────────────
  // 此前这道闸**只判租户维度**(授权/上架/彩种/分类隐藏),平台那两条从没进来过 ——
  // 在没有停用能力之前不算问题(`enabled` 恒 true、下架的被目录过滤兜住),
  // 加了「停用」和「维护中留在大厅」之后它就是洞:
  //   · 启动页靠这道闸走温和分支,判不出来就把底层异常原文印给玩家(红字「启动失败」);
  //   · 埋点在这道闸之后触发,判不出来会给维护中的游戏记一堆「游戏启动」;
  //   · **钱包回调也走这道闸** —— 否则某款游戏被停用后,已开局的玩家还能继续下注
  //     (曾经三家里只有直连 PP 没有另判 `enabled`,行为不一致;那家已退役)。
  // 收在这一处,8 个调用点一起受益(勘误:原写「六个」,接 EliteHubz 时多了 2 处没回改;直连 PP 退役又减了 2 处;2026-09-15 T07 接 BetNSettle 又多 1 处);逐处补的话漏掉一处的形态就是「点得进去、下注才断」。
  const pg = await prisma.providerGame.findUnique({
    where: { code: gameCode },
    select: { provider: true, enabled: true, upstreamEnabled: true, missingSince: true, delistedAt: true },
  });
  // 自研游戏不在这张表里(pg 为 null)—— 它们没有这两条轴,原样放行。
  if (pg && !playableByPlayer(pg)) return false;
  // ── 供应商级开关(2026-09-04,task-04;PRD §3.4)──────────────────────────
  // 「这家关了」= 不能开新局。它落在这一个函数里就天然得到「拒新局、放行结清」的语义:
  // 8 个调用点(自研详情页 / 自研下注接口 / 三方启动页 / 两家钱包各自的认证与下注 / EliteHubz 的 BetNSettle)
  // **没有一个是派彩路径** —— 派彩 / 结算完成 / 冲正 / 退款不走这里,关闭时照常入账。
  // ⚠️ 别把这道闸搬进任何钱包的派彩分支:拒派彩 = 玩家赢的钱卡在对方那边,而我方账目看起来完全正常。
  // `providerEnabled` 是 fail-closed 的:库不可达 / 未配置 / 总闸命中一律 false。
  if (pg && !(await providerEnabled(pg.provider))) return false;
  // 彩票还要过彩种开关这道闸(见 disabledLotteryCodes)。
  if (LOTTERY_CODES.has(gameCode) && (await disabledLotteryCodes(tenantId)).has(gameCode)) return false;
  // 分类被本站隐藏 → 既看不见也玩不了(与「下架」同语义,由同一个闸执行)。
  // 这道闸的 8 个调用点:自研详情页 / 自研下注接口 / 三方启动页 / cryptogame 钱包 ×2 / EliteHubz 钱包 ×3(auth / deduct / betnsettle)
  //(`test/providerGate.test.ts` 数着真实调用点,数变了这条注释必须跟着改)。
  return !(await inHiddenCategory(tenantId, gameCode, row.categoryId));
}

// ── 供应商级开关在玩家读面怎么落(2026-09-04,task-04;PRD §3.4 R6/R7)────────
// 「这家关了」按关闭原因分流:「上游维护」→ 该供应商全部游戏**遮罩卡**;其余 → **整批消失**。
// 落点是**这里**(玩家可见目录的唯一出口)与 `isGameAvailable`(可玩的唯一出口),
// **不是** `listProviderGames` 的玩家口径 SQL —— 那一支不只玩家在用:`listTenantGames`(租户后台
// 游戏库)、`catalogCodes`(上架行回填)、平台侧的厂商/二级接口都走它。闸放在那里,租户后台会
// 整家消失,而 PRD §3.5 要的恰恰相反:**后台仍看得见、整批标「供应商未启用」**(运营要在开启之前
// 先把上架清单配好;隐藏会让人以为数据丢了)。下一个人别为了「统一」把闸挪进 SQL。
// 合成不写库:三根轴(供应商开关 / 单款停用 / 对方下架)各自独立,只在读侧叠加。
async function providerGatesOf(sources: Iterable<string>): Promise<Map<string, ProviderGate>> {
  const out = new Map<string, ProviderGate>();
  await Promise.all([...new Set(sources)].filter((s) => s !== 'inhouse').map(async (s) => {
    const r = await getProviderIntegration(s);
    out.set(s, { state: r.state, disabledReason: r.disabledReason });
  }));
  return out;
}

// Player-visible game metadata (filtered) for lobby/nav, with kind so the UI
// can route in-house games to /games/[code] and provider games to the launcher.
// imageUrl/category carry the tenant's overrides on top of the platform state.
// ⚠️ 别用 React 的 cache() 包这个函数做「同请求去重」——试过,炸的。
// 这个模块被 scripts/ 下的 E2E 用普通 Node 直接 import,而 cache 只在 RSC 运行时存在,
// 一包就是 `import_react.cache is not a function`,整套服务层 E2E 起不来。
// typecheck 与单测都看不见这件事,只有全量回归会红(2026-07-25 实测)。
// 勘误(§3.3,2026-08-25):原文末句写「真要优化得换个不进 scripts 的载体」——
// 载体就是下面的 versionedCache(进程内 Map,RSC 与 tsx/CJS 下都活着),已接上。
// §3.3 缓存面「游戏目录」:合成结果按租户缓存(进程内 + 版本号,兜底 10s TTL)。
// 返回**逐项浅拷贝** —— 直接返回共享数组的话,任何一个消费方排序/改字段,
// 所有后续请求跟着变,而两边代码单看都对。
const publishedMetaCache = makeVersionedCache<CatalogGameMeta[]>({
  name: 'gameCatalog',
  versionKey: CATALOG_VERSION_KEY,
  load: (tenantId: string) => publishedGameMetaUncached(tenantId),
});
registerCatalogFace(publishedMetaCache as never);

export async function publishedGameMeta(tenantId: string): Promise<CatalogGameMeta[]> {
  const list = await publishedMetaCache.get(tenantId);
  return list.map((g) => ({ ...g }));
}

async function publishedGameMetaUncached(tenantId: string): Promise<CatalogGameMeta[]> {
  const [rows, catMaps, catalog, offLottery] = await Promise.all([
    prisma.tenantGame.findMany({
      where: { tenantId, allowed: true, published: true },
      select: { gameCode: true, imageId: true, categoryId: true, homeFeatured: true, homeFeaturedSort: true },
    }),
    loadCategoryMaps(tenantId),
    catalogMeta(tenantId),
    disabledLotteryCodes(tenantId),
  ]);
  const byCode = new Map(rows.filter((r) => !offLottery.has(r.gameCode)).map((r) => [r.gameCode, r]));
  const gates = await providerGatesOf(catalog.map((g) => g.source));
  // 自研(`inhouse`)没有供应商闸;三方游戏查不到闸(未登记的供应商)= fail-closed,整批消失。
  const gateOf = (g: CatalogGameMeta): ProviderGate | null =>
    g.kind === 'provider' ? (gates.get(g.source) ?? { state: 'unconfigured', disabledReason: null }) : null;
  return catalog
    .filter((g) => byCode.has(g.code))
    // 供应商整家关了(非维护原因 / 未配置 / 总闸):该供应商的游戏整批从玩家目录消失。
    .filter((g) => { const gate = gateOf(g); return !gate || providerPlayerFacing(gate) !== 'hide'; })
    // 供应商关了且原因是「上游维护」:把 enabled:false + 原因合成进行,下游 `maskLabelOf` 渲成遮罩卡。
    .map((g) => { const gate = gateOf(g); return gate ? withProviderGate(g, gate) : g; })
    .map((g) => {
      const r = byCode.get(g.code)!;
      const cat = resolveCategory(catMaps, {
        gameCode: g.code, kind: g.kind, providerCategory: g.category, tenantOverrideId: r.categoryId,
      });
      return {
        ...g,
        categoryId: cat.id,
        categoryLabel: cat.label,
        categorySort: cat.sortOrder,
        imageUrl: imageUrlFor(r.imageId) ?? g.imageUrl ?? null,
        pcImageUrl: g.officialImageUrl ?? imageUrlFor(r.imageId) ?? g.uploadedImageUrl ?? null,
        homeFeatured: r.homeFeatured,
        homeFeaturedSort: r.homeFeaturedSort,
      };
    })
    // 租户在本站隐藏了某个平台分类 → 该分类下的游戏一并从**浏览面**消失。
    // 这一处过滤覆盖:顶栏品类条、首页楼层与分类入口卡、游戏厅左树/网格/计数、全站搜索、
    // 「最近玩过」(它只保留本函数还在返回的游戏)。**访问与下注面在 isGameAvailable 另有一道**
    // —— 只挡浏览的话,玩家用书签照样能下注,而运营以为这个厅已经撤了(敞口没关)。
    .filter((g) => !catMaps.hiddenIds.has(g.categoryId));
}
