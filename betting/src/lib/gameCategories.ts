import 'server-only';
import { prisma } from './prisma';
import { LOTTERY_CODES, isLotteryMeteringCode } from './games';
import { applyCategoryOverrides } from './categoryOverrides';
import type { PlaneKeys } from './gamePlane';
import { makeVersionedCache, registerCatalogFace, CATALOG_VERSION_KEY, bumpCatalogCache } from './catalogCache';

// 游戏分类:平台分类(tenantId null,全租户可用)+ 租户私有分类。
// 游戏归属三层解析:租户覆盖(TenantGame.categoryId)→ 平台指派(GameCatalogCategory)
// → 内置默认(自研 → inhouse;三方 → ProviderGame.category 对应的内置 key)。

export interface BuiltinCategory {
  key: string;
  label: string;
  sortOrder: number;
  /**
   * **曾用名**(2026-09-08:八个内置分类去掉名字里的 emoji)。只有一个用途:
   * 认出「这一行的名字没被平台改过」—— 库里那八行是 `upsert` 的 `update: {}` 种下的,
   * 改代码里的 label 对存量**零影响**,所以要有一段收敛式改名把它们对回来。
   * 而判据只能是「当前名字 === 它当年种下的那个名字」,对不上就是平台自己改过,一个字节都不许动。
   *
   * 它同时喂给场馆名的改名判据(`autoVenueNameHistory` 的 `categoryAliases`)——
   * 场馆名里嵌着类别名(`♠ 真人 × Dream Gaming`),类别改名后那 126 行也要跟着对回来。
   */
  labelAliases?: readonly string[];
}

// 内置分类(带稳定 key;首次使用时惰性 upsert 成 GameCategory 行,平台/租户后台都可改名/排序)。
// 2026-08-28 用户重排全部八个分类。顺序即用户给的顺序,平台可在「分类管理」里再调。
//
// ── 这一版相对上一版动了什么 ────────────────────────────────────────────────
//  · `slots` → `egame`「电子」:它早就不只是老虎机 —— 刮刮乐 188、Aviator 那类 63、
//    街机 24 全在里面。键跟着改而不是只改标签,是因为 `slots` 这个名字会让下一个人
//    按「老虎机」去理解这一组的返水口径。
//  · `table` → `boardcard`「棋牌」:同上,收的是对方的 Video Table Games。
//  · **`crash`「快开」整类删除**:它 90% 是刮刮乐与即时类,名不副实;
//    这两类归电子之后这一档没有内容了(用户 2026-08-28 拍板)。
//  · 新增 `sports`「体育」:目前**只有 1 款虚拟体育**(SBOBET_101)。
//    真体育盘要接体育盘商、且要放开对方 `Type=3 SPORTSBOOK` 的同步 ——
//    那是接入项目不是分类动作,**本次没做**。
export const BUILTIN_CATEGORIES: BuiltinCategory[] = [
  { key: 'live', label: '真人', labelAliases: ['♠ 真人'], sortOrder: 0 },
  // 电子:老虎机 + 刮刮乐 + 即时/崩盘 + 街机。全目录 2102 款里最大的一档。
  { key: 'egame', label: '电子', labelAliases: ['🎰 电子'], sortOrder: 10 },
  // 棋牌:对方的 Video Table Games(百家乐/龙虎/骰宝/21点/轮盘的视频版)。
  { key: 'boardcard', label: '棋牌', labelAliases: ['🃏 棋牌'], sortOrder: 20 },
  // 捕鱼(2026-08-17,EliteHubz 拆大类):亚洲市场一等品类,埋进电子等于没有。
  // 返水/打码按三层回落(游戏→组→默认),本组未单独配率时走租户默认档,不会静默归零。
  { key: 'fishing', label: '捕鱼', labelAliases: ['🎣 捕鱼'], sortOrder: 30 },
  // ⚠️ 体育(2026-08-28 用户拍板要建):**当前只有 1 款虚拟体育**,不是真体育盘。
  // 玩家顶栏会出现一个只有一款游戏的厅 —— 这是已知且被接受的状态,不是缺陷。
  { key: 'sports', label: '体育', labelAliases: ['⚽ 体育'], sortOrder: 40 },
  // 彩票:自研玩法计量码(`hk6:tema` 之流,不入目录)+ 对方的 Keno / Lottery 共 4 款。
  { key: 'lottery', label: '彩票', labelAliases: ['🎯 彩票'], sortOrder: 50 },
  // 加密指数(2026-08-17 用户拍板):cryptogame 从「厂商厅」提升为一级分类 ——
  // 它的 12 款玩法自成一类(指数行情对赌),塞在别的档里都不贴切。
  { key: 'cryptoindex', label: '加密指数', labelAliases: ['📈 加密指数'], sortOrder: 60 },
  { key: 'inhouse', label: '原创', labelAliases: ['⚡ 原创'], sortOrder: 70 },
];

// 惰性保证内置分类行存在(进程内只跑一次;并发安全靠 key 唯一约束 + upsert)。
let ensured: Promise<void> | null = null;
export function ensureBuiltinCategories(): Promise<void> {
  if (!ensured) {
    ensured = (async () => {
      let renamed = 0;
      for (const c of BUILTIN_CATEGORIES) {
        await prisma.gameCategory.upsert({
          where: { key: c.key },
          create: { key: c.key, label: c.label, sortOrder: c.sortOrder, tenantId: null },
          update: {}, // 已存在则不动(平台可能已改名/排序)
        });
        // ── 曾用名收敛(2026-09-08 去 emoji)────────────────────────────────
        // `update: {}` 让改代码里的 label 对存量**零影响** —— 那条保护是对的
        // (平台在分类管理页改过的名字不能被代码盖掉),但也意味着改名这件事
        // 必须自己补一段。**判据只有一条:当前名字 === 它当年种下的那个名字**,
        // 对不上就是平台自己改过,一个字节都不许动。
        // 收敛:换过一次就不再匹配曾用名,稳态零写入。
        if (c.labelAliases?.length) {
          const r = await prisma.gameCategory.updateMany({
            where: { key: c.key, tenantId: null, label: { in: [...c.labelAliases] } },
            data: { label: c.label },
          });
          // **真改了才 bump**:分类名走目录缓存,不失效的话别的实例会端着旧名字
          // 直到 TTL 到期 —— 表现是"改完了但页面还是老样子",而且只在多实例下偶发。
          // 放在 if 里是因为稳态每轮都不改,无条件 bump 会让整份目录缓存每次都被清掉。
          if (r.count > 0) renamed += r.count;
        }
      }
      if (renamed > 0) await bumpCatalogCache();
    })().catch((e) => { ensured = null; throw e; });
  }
  return ensured;
}

export interface ResolvedCategory { id: string; label: string; sortOrder: number }

// 该租户有没有隐藏过任何分类?—— 给下注热路径用的**廉价探测**。
//
// `isGameAvailable` 每笔三方下注都会跑,而绝大多数租户一个隐藏都没有。先用这条带索引的
// 存在性查询问一句,没有就原路返回,不去 loadCategoryMaps + 解析分类。
// 放在本文件是为了让覆盖表的读取**只有这一个模块**(守卫钉住),而不是散在各处。
export async function hasHiddenCategories(tenantId: string): Promise<boolean> {
  const row = await prisma.tenantCategoryOverride.findFirst({
    where: { tenantId, hidden: true },
    select: { categoryId: true },
  });
  return !!row;
}

// 一次性取出解析所需的全部映射(行数很小:分类几行 + 指派几十行)。
//
// **租户覆盖在这里合并,且只在这里** —— 名称/排序/隐藏三项。下游(玩家端品类条、首页楼层、
// 游戏厅、启动页、VIP 返水视图)拿到的都是合并后的结果,各自不再套一次;各套一次必然漏
// (玩家端光显示位就有 7 个)。合并口径是纯函数 `applyCategoryOverrides`,有单测。
// §3.3 缓存面「分类映射」:三条原始查询按租户缓存(进程内 + 版本号,兜底 10s TTL)。
// **缓存的是查询结果(不可变数组),Map/Set 每次现建** —— 返回共享的 Map 给几十个
// 消费方,谁改一下所有人跟着变;现建的成本是几十行的遍历,可忽略。
const categoryRowsCache = makeVersionedCache<{
  rawCategories: Awaited<ReturnType<typeof prisma.gameCategory.findMany>>;
  assignments: Awaited<ReturnType<typeof prisma.gameCatalogCategory.findMany>>;
  overrides: Array<{ categoryId: string; label: string | null; sortOrder: number | null; hidden: boolean; homeHidden: boolean }>;
}>({
  name: 'categoryMaps',
  versionKey: CATALOG_VERSION_KEY,
  async load(key: string) {
    const tenantId = key === '_platform' ? undefined : key;
    await ensureBuiltinCategories();
    const [rawCategories, assignments, overrides] = await Promise.all([
      prisma.gameCategory.findMany({
        where: tenantId ? { OR: [{ tenantId: null }, { tenantId }] } : { tenantId: null },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      }),
      prisma.gameCatalogCategory.findMany(),
      tenantId
        ? prisma.tenantCategoryOverride.findMany({
            where: { tenantId },
            select: { categoryId: true, label: true, sortOrder: true, hidden: true, homeHidden: true },
          })
        : Promise.resolve([]),
    ]);
    return { rawCategories, assignments, overrides };
  },
});
registerCatalogFace(categoryRowsCache as never);

export async function loadCategoryMaps(tenantId?: string) {
  return buildCategoryMaps(await categoryRowsCache.get(tenantId ?? '_platform'));
}

/**
 * 由三份原始行组装解析映射。`loadCategoryMaps` 调它(读缓存的那三份);
 * 删分类预演也调它 —— 喂进去的是**去掉被删分类之后**的三份,得到「删完之后」的映射
 * (PRD `2026-09-14-category-delete-venue-cleanup` §3.4)。组装口径因此只有这一份。
 */
export function buildCategoryMaps({ rawCategories, assignments, overrides }: {
  rawCategories: Parameters<typeof applyCategoryOverrides>[0];
  assignments: ReadonlyArray<{ gameCode: string; categoryId: string }>;
  overrides: Parameters<typeof applyCategoryOverrides>[1];
}) {
  const { categories, hiddenIds, homeHiddenIds } = applyCategoryOverrides(rawCategories, overrides);
  const byId = new Map(categories.map((c) => [c.id, c]));
  const byKey = new Map(categories.filter((c) => c.key).map((c) => [c.key as string, c]));
  const catalogAssign = new Map(assignments.map((a) => [a.gameCode, a.categoryId]));
  return { categories, byId, byKey, catalogAssign, hiddenIds, homeHiddenIds };
}

/** 分类 id → 该分类的稳定 key(竖条图标用;运营自建分类没有 key → null)。首页楼层竖条与游戏厅左竖条共用这一份。 */
export function categoryKeysById(maps: Pick<ReturnType<typeof buildCategoryMaps>, 'byId'>): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const [id, c] of maps.byId) out[id] = c.key ?? null;
  return out;
}

// 返水分组键 → 玩家可读显示名(返水比例表与返水明细共用,防两处同页命名分叉)。
//   'default' → 「其他」;否则 租户/内置分类 label,回退 snapshot(计提时的名称快照)→ 裸键。
export function categoryLabel(
  maps: Awaited<ReturnType<typeof loadCategoryMaps>> | null,
  key: string,
  snapshot?: string | null,
): string {
  if (key === 'default') return '其他';
  return maps?.byKey.get(key)?.label ?? BUILTIN_CATEGORIES.find((c) => c.key === key)?.label ?? snapshot ?? key;
}

// 解析单个游戏的分类(kind/providerCategory 是内置默认的依据)。
export function resolveCategory(
  maps: Awaited<ReturnType<typeof loadCategoryMaps>>,
  args: { gameCode: string; kind: 'inhouse' | 'provider'; providerCategory?: string; tenantOverrideId?: string | null },
): ResolvedCategory {
  const { byId, byKey, catalogAssign } = maps;
  // 1. 租户覆盖
  if (args.tenantOverrideId) {
    const c = byId.get(args.tenantOverrideId);
    if (c) return { id: c.id, label: c.label, sortOrder: c.sortOrder };
  }
  // 2. 平台指派
  const assigned = catalogAssign.get(args.gameCode);
  if (assigned) {
    const c = byId.get(assigned);
    if (c) return { id: c.id, label: c.label, sortOrder: c.sortOrder };
  }
  // 3. 内置默认(找不到对应 key 行时兜底到 inhouse 行;ensureBuiltinCategories 保证它存在)
  //
  // **彩票玩法计量码走前缀识别**(2026-07-29 重建):`hk6:tema` 这类码不入目录,前两步都命中不了,
  // 落到这里若按 kind='inhouse' 兜底就会进「原创」组 —— 后果是后台「游戏返水规则」里运营配的
  // **彩票组**返水/经验/打码一分不生效、零报错(假配置面),而原创组的费率被彩票流水稀释。
  // 历史:此判定与三方目录回查是同一次修复(2026-07-25)的两半,07-28 被证伪恢复时的
  // `git checkout` 一并抹掉;07-28 只重建了三方那半,彩票这半漏了 —— 由六合彩 E2E 的
  // 「实时返水应已计提」在本次回归中变红暴露。**数同类没数干净的代价**。
  // **目录码本身也算彩票**(2026-07-31 修):`isLotteryMeteringCode` 只认 `hk6:tema` 这种
  // 玩法计量码,认不出目录码 `hk6` —— 于是六合彩兜底进了「⚡原创」厅(那个厅的标语是
  // 「原创游戏,每一局都可验证」,而六合彩不是自研可证明公平游戏),品类条里也没有彩票项。
  // **这是同一处修复的第三个遗漏点**:2026-07-25 修三方那半、07-29 补计量码这半、
  // 目录码这半一直没人管。判据:凡是「按码判类型」的地方,目录码与计量码都要各判一次。
  const isLottery = args.kind === 'inhouse'
    && (LOTTERY_CODES.has(args.gameCode) || isLotteryMeteringCode(args.gameCode));
  const lotteryDefault = isLottery ? 'lottery' : undefined;
  const defaultKey = lotteryDefault ?? (args.kind === 'inhouse' ? 'inhouse' : (args.providerCategory ?? 'egame'));
  const c = byKey.get(defaultKey) ?? byKey.get(args.kind === 'inhouse' ? 'inhouse' : 'egame') ?? byKey.get('inhouse')!;
  return { id: c.id, label: c.label, sortOrder: c.sortOrder };
}

// Resolve a game's category KEY (stable semantic key: slots/live/table/crash/inhouse)
// for VIP-返水 group config. null for custom categories without a key (→ default rebate).
// Reads the tenant override + platform assignment + built-in default. Used post-commit
// (best-effort) by rebate accrual — a few small queries, tolerable off the hot path.
/**
 * 一笔下注该按哪两把 key 定价:**一级分类** + **二级厂商**(2026-08-28 加二级)。
 *
 * 返回一个对象而不是两个值:分开取的失败形态是「调用方只取了一级,厂商层静默失效」,
 * 而本仓库在一级上已经栽过一次(2026-07-25 修过、07-28 被 `git checkout` 误抹,
 * 两周后才被 `e2e-cryptogame.ts` 的分组断言抓出来)。
 *
 * **三方游戏没带分类时,必须回目录查真实分类** —— 不查的话内置默认恒兜底 'egame',
 * 所有三方游戏的返水/VIP 分组全按电子算(费率错、后台预览也错),且零报错。
 * 11 个调用点里只有 cryptogame 钱包传了 category,其余都靠这里兜底。
 *
 * 自建二级(`subcat`)是**手工指派**的,优先级高于厂商 —— 理由见 `gamePlane` 头注释。
 *
 * 厂商 key 与**展示维度同源**(`vendorCode ?? provider`):聚合商下取子厂牌,
 * 直连取 provider 本身。自研游戏没有厂商,返回 `vendor: undefined` —— 那一层直接跳过。
 */
export async function gamePlaneKeys(
  tenantId: string, gameCode: string, kind: 'inhouse' | 'provider', providerCategory?: string,
): Promise<PlaneKeys> {
  const maps = await loadCategoryMaps(tenantId);
  const override = await prisma.tenantGame.findFirst({ where: { tenantId, gameCode }, select: { categoryId: true } });

  // 自建二级的归属:**租户自己的赢,没有才看平台的**(与一级分类同规则)。
  // 一次查两侧、取租户那条 —— 分两次查的形态是「有人只加了平台那半」。
  const memberRows = await prisma.gameSubCategoryMember.findMany({
    where: { gameCode, OR: [{ tenantId }, { tenantId: null }] },
    select: { subCategoryId: true, tenantId: true, subCategory: { select: { parentCategoryId: true } } },
  });
  const member = memberRows.find((m) => m.tenantId === tenantId) ?? memberRows.find((m) => m.tenantId === null);

  let effCategory = providerCategory;
  let vendor: string | undefined;
  if (kind === 'provider') {
    // 一次查询同时取分类与厂商 —— 分成两次查的形态是「有人只加了分类那半」。
    const row = await prisma.providerGame.findUnique({
      where: { code: gameCode }, select: { category: true, provider: true, vendorCode: true },
    });
    effCategory = effCategory ?? row?.category ?? undefined;
    vendor = row ? (row.vendorCode ?? row.provider) : undefined;
  }
  const cat = resolveCategory(maps, { gameCode, kind, providerCategory: effCategory, tenantOverrideId: override?.categoryId });
  // ⚠️ **二级只在它挂着的那个一级下才计费**(2026-08-29 修)。成员关系是存下来的,
  // 而一级可以事后改:骰子从「彩票 · 测试彩票」被移到「原创」之后,那条成员行还在,
  // 于是它人在原创厅、返水却按测试彩票那档算 —— 错价、且零报错(用户实机撞到显示面,
  // 计费这半藏得更深)。判据与 `subCatOfGames` 的读侧过滤**必须一致**:
  // 显示按一套、计费按另一套的话,后台预览的费率就不是玩家真拿到的。
  const subcat = member && member.subCategory.parentCategoryId === cat.id ? member.subCategoryId : undefined;
  return { group: maps.byId.get(cat.id)?.key ?? undefined, vendor, subcat };
}

