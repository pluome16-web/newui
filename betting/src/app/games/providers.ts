import type { LobbyGame } from '@/components/lobby/LobbySections';

// 游戏厂商(供应商)展示维度 —— 与 `categories.ts` 平行的第二把尺子。
//
// ## 为什么厂商是「展示维度」而不是分类
//
// 玩法分类(电子/真人/棋牌…)决定**资金口径**:返水分组、打码范围、VIP 计分都读它。
// 厂商只决定**怎么逛**。两者必须分开:一旦返水分组跟着厂商走,费率立刻全错。
// 所以这里只有读侧的聚合与显示名,**不碰** `lib/gameCategories.ts` 的三层解析。
//
// ## 为什么放在这里(客户端安全)而不是 `lib/providerGames.ts`
//
// 那个模块是 `server-only`(要读 prisma),而厅组件 `HallBrowser` 是客户端组件、
// 要渲染厂商名。所以显示名注册表必须落在客户端可达的模块里,与 `categories.ts` 同址同形态。
//
// ## 唯一的厂商字面量落点
//
// **组件与页面里不许出现任何厂商 key/名字**(`test/gameHall.test.ts` 扫描钉住,
// 与「品类条不许硬编码分类名」同一条规则)。要改名、加新签的游戏方,只动本文件。

/** 厂商厅在左树里的 active id 前缀。**分类 id 与厂商 key 同处一个 `active` 参数**,
 *  靠前缀区分 —— 不加前缀的话,某天有人建了个 id 与某个厂商 key 同名的分类,两个厅会互相点亮。
 *
 *  ⚠️ **这两个必须放在本模块(普通模块),不能放 `HallBrowser`(`'use client'`)**:
 *  服务端页面要调 `provHall()`,而 Next.js 会把客户端模块换成引用代理 ——
 *  从服务端调它的函数导出会炸 `TypeError: ... is not a function`(2026-07-28 实机撞到,
 *  表现是厂商厅整页 500)。好在是响的,不是静默的。 */
export const PROV_PREFIX = 'prov:';
export const provHall = (key: string) => `${PROV_PREFIX}${key}`;

/** 已提升为**一级分类**的供应商 —— 厂商维度(厂商厅 + 厅内厂商胶囊)要把它摘掉,
 *  否则左树会出现两个「加密指数」(分类一个、厂商厅一个),同一入口一屏两处。
 *  2026-08-17 用户拍板:cryptogame 12 款自成分类 `cryptoindex`(展示与返水分组一并迁)。
 *  单源在此:buildProviderList 与 subChipCounts 都读它,别各自维护名单。 */
export const PROMOTED_VENDORS = new Set(['cryptogame']);

/** 桌面首页合作厂商区的原型内容。卡片文案和顺序固定；游戏封面仍从已上架目录读取。 */
export const HOME_PROVIDER_SECTIONS = [
  { title: '真人视讯', items: [
    { glyph: '🃏', name: 'Evolution', tags: ['百家乐', '轮盘'], note: '62 款 · 中文荷官', hot: true, provider: 'EVOG' },
    { glyph: '🎴', name: 'AG 真人', tags: ['百家乐', '龙虎'], note: '48 款', hot: true, provider: 'AG' },
    { glyph: '🎲', name: 'DG 真人', tags: ['骰宝', '牛牛'], note: '31 款', provider: 'DG' },
    { glyph: '🀄', name: 'WM 真人', tags: ['百家乐', '三公'], note: '26 款', provider: 'WM' },
    { glyph: '🎰', name: 'SA Gaming', tags: ['百家乐', '轮盘'], note: '19 款', provider: 'SA' },
  ] },
  { title: '电子游艺', items: [
    { glyph: '🐯', name: 'PG Soft', tags: ['老虎机', '麻将胡了'], note: '312 款', hot: true, provider: 'PGSOFT' },
    { glyph: '🍬', name: 'Pragmatic Play', tags: ['老虎机', 'Gates'], note: '244 款', hot: true, provider: 'PRGM' },
    { glyph: '🐲', name: 'JILI', tags: ['老虎机', '捕鱼'], note: '218 款', provider: 'JILI' },
    { glyph: '🎯', name: 'JDB', tags: ['老虎机', '捕鱼'], note: '228 款', provider: 'JDB' },
    { glyph: '🏮', name: 'CQ9', tags: ['老虎机', '捕鱼'], note: '166 款', provider: 'CQ9' },
    { glyph: '🐅', name: 'Red Tiger', tags: ['老虎机'], note: '140 款', provider: 'REDT' },
  ] },
  { title: '彩票', items: [
    { glyph: '🎯', name: '香港六合彩', tags: ['自营', '每日开奖'], note: '12 种玩法', hot: true, href: '/lottery' },
    { glyph: '🎱', name: 'VR 彩票', tags: ['时时彩', '快三'], note: '3 款', href: '/games' },
    { glyph: '🏁', name: '极速系列', tags: ['PK10', '飞艇'], note: '4 款', fresh: true, href: '/games' },
  ] },
  { title: '棋牌', items: [
    { glyph: '👑', name: 'KingMaker', tags: ['Teen Patti', '德州'], note: '44 款', hot: true, provider: 'KINGMAKER' },
    { glyph: '🀄', name: '开元棋牌', tags: ['牛牛', '炸金花'], note: '52 款', hot: true, provider: 'KY' },
    { glyph: '🃏', name: '乐游棋牌', tags: ['斗地主', '十三水'], note: '32 款', provider: 'LEYOU' },
  ] },
  { title: '体育', items: [
    { glyph: '⚽', name: '沙巴体育', tags: ['足球', '篮球', '电竞'], note: '赛前 · 滚球', hot: true, href: '/games' },
  ] },
  { title: '捕鱼', items: [
    { glyph: '🐟', name: 'JILI 捕鱼', tags: ['千炮', '×1000'], note: '9 款', hot: true, provider: 'JILI' },
    { glyph: '🐠', name: 'JDB 捕鱼', tags: ['龙王', '连环炮'], note: '7 款', provider: 'JDB' },
    { glyph: '🦑', name: 'CQ9 捕鱼', tags: ['经典', '多人'], note: '6 款', provider: 'CQ9' },
    { glyph: '🐡', name: 'KA 捕鱼', tags: ['3D', '技能'], note: '5 款', provider: 'KA' },
  ] },
] as const;

/**
 * 厂商**内置封面**(2026-09-20 PO 反馈「厂商入口要内置设计好的图,不跟主题色走,像游戏封面一样」)。
 * 一家厂商一套固定配色 + 一个图形(emoji):首页楼层的厂商卡在**没有运营图**时画它 ——
 * 解析链现在是 租户自传 → 平台默认 → **内置封面**(不再是「主题色渐变」)。
 * 它是**内容不是主题**:换配色 / 明暗 / 气质都不变,与游戏封面渐变(`GameTile` 的 GRADS)同一个性质。
 * 颜色字面量只许出现在这个注册表里(厂商字面量的唯一落点);没登记的厂商按 key 散列取一套,不留白。
 */
export interface VendorArt { from: string; to: string; glyph: string }

export interface ProvDef {
  /** provider key,与 ProviderGame.provider / ProviderTransaction.provider 同值 */
  id: string;
  /** 玩家可见的厅名,如「加密指数」 */
  label: string;
  /** 游戏卡角标用的短名,如「CG」——角标只有两三个字的位置 */
  short: string;
  sortOrder: number;
  /**
   * 厂商横幅图(首页楼层的厂商卡用,2026-09-20)。**只有租户自传这一档**(`mergeVendorDefs` 的第三个参数填进来;
   * PO 同日定平台后台不支持上传),`null` = 租户没传 → 画 `art`(内置封面)。**只有首页读它**:厅内胶囊与游戏厅不画图。
   */
  heroImageId?: string | null;
  /** 内置封面(见 `VendorArt`)。永远有值:已登记的用登记的,没登记的按 key 散列。 */
  art: VendorArt;
}

/** 显示名注册表:key → 厅名/角标/排序。**改名只动这里一处**。 */
const PROVIDER_LABELS: Record<string, { label: string; short: string; sortOrder: number; art?: VendorArt }> = {
  cryptogame: { label: '加密指数', short: 'CG', sortOrder: 20, art: { from: '#064E3B', to: '#10B981', glyph: '📈' } },
  // ── 一级(来源)的显示名(2026-08-27)────────────────────────────────────
  // 后台的游戏授权按**两级**筛:一级是「从哪条路进来的」(聚合商 / 直连 / 自研),
  // 二级才是真实厂商。`elitehubz` 与 `inhouse` 只在**后台一级**出现,
  // 玩家端的厂商厅按二级分(`buildProviderList` 读的是 `provider`,永远取不到这两个 key),
  // 所以登记它们不会凭空多出两个玩家厅。
  // 登记在这里而不是后台自己写一份:改名只动一处,否则后台与玩家端迟早说两个名字。
  elitehubz: { label: 'EliteHubz(聚合)', short: 'EH', sortOrder: 5 },
  // 2026-09-08 用户拍板:这一档叫**平台**,不叫「自研」。改的是**来源维度的取值名**
  // (运营在游戏库「来源」下拉里看到的那个词),不是「这些游戏是谁做的」这件事 ——
  // 说明性句子里的「自研游戏含可证明公平 nonce」那类描述照旧。
  inhouse: { label: '平台', short: '平台', sortOrder: 1 },
  // ── EliteHubz 聚合(2026-08-17)──────────────────────────────────────────
  // key = 对方厂商码(ProviderGame.vendorCode),与上面直连的 provider key 同一命名空间。
  // ⚠️ 2026-08-17~2026-09-04 期间这里同时有 PRGM 与我方直连的那家 Pragmatic(两个厅并存,
  // 用户当时拍板保留),所以两个 label 是刻意区分开的。直连那家已退役,现在只剩 PRGM 一个厅 ——
  // **别顺手把 label 改回大众叫法**,它仍然是「经 EliteHubz 聚合商进来的 Pragmatic Play」。
  PRGM: { label: 'Pragmatic Play', short: 'PRGM', sortOrder: 30, art: { from: '#B91C1C', to: '#F97316', glyph: '💎' } },
  REDT: { label: 'Red Tiger', short: 'RT', sortOrder: 31, art: { from: '#7F1D1D', to: '#EF4444', glyph: '🐅' } },
  JILI: { label: 'JILI', short: 'JILI', sortOrder: 32, art: { from: '#0F766E', to: '#2DD4BF', glyph: '🐯' } },
  NTNT: { label: 'NetEnt', short: 'NE', sortOrder: 33, art: { from: '#1E3A8A', to: '#38BDF8', glyph: '⭐' } },
  HSW: { label: 'Hacksaw', short: 'HSW', sortOrder: 34, art: { from: '#4C1D95', to: '#C026D3', glyph: '🪓' } },
  NLC: { label: 'No Limit City', short: 'NLC', sortOrder: 35, art: { from: '#111827', to: '#F59E0B', glyph: '🌆' } },
  JDB: { label: 'JDB', short: 'JDB', sortOrder: 36, art: { from: '#1E3A8A', to: '#3B82F6', glyph: '⚡' } },
  EVOG: { label: 'Evolution', short: 'EVO', sortOrder: 37, art: { from: '#1E1B4B', to: '#7C3AED', glyph: '🎴' } },
  IOUT: { label: 'In Out', short: 'IO', sortOrder: 38, art: { from: '#065F46', to: '#34D399', glyph: '🚀' } },
  SPRIBE: { label: 'Spribe', short: 'SPR', sortOrder: 39, art: { from: '#0C4A6E', to: '#22D3EE', glyph: '✈️' } },
  DG: { label: 'Dream Gaming', short: 'DG', sortOrder: 40, art: { from: '#3F0D17', to: '#DC2626', glyph: '🎡' } },
  PT: { label: 'Playtech', short: 'PT', sortOrder: 41, art: { from: '#312E81', to: '#818CF8', glyph: '🃏' } }, // 目录暂 0 款(清单 23b 在问),先登记
};

// 未登记的厂商**照常上墙**,用 key 兜底当名字。
// 这个 fail 方向是刻意的:新签一家游戏方、目录已同步但还没来得及登记显示名时,
// 玩家该看见它(名字丑但能玩),而不是「游戏在库里、厅里却没有」——后者是静默丢失。
function defOf(key: string): ProvDef {
  const m = PROVIDER_LABELS[key];
  return { id: key, label: m?.label ?? key, short: m?.short ?? key.slice(0, 2).toUpperCase(), sortOrder: m?.sortOrder ?? 999, art: m?.art ?? fallbackArt(key) };
}

// 没登记内置封面的厂商(新签、还没来得及设计)按 key 稳定散列取一套 —— 与游戏封面 GRADS 同一个做法,
// 同一家永远同一个样子,不同家大概率不同;绝不留白。
const FALLBACK_ARTS: readonly VendorArt[] = [
  { from: '#7C3AED', to: '#22D3EE', glyph: '🎰' }, { from: '#0EA5E9', to: '#1E3A8A', glyph: '🎲' },
  { from: '#E0399B', to: '#7C2D12', glyph: '🎯' }, { from: '#10B981', to: '#064E3B', glyph: '🍀' },
  { from: '#F59E0B', to: '#7C2D12', glyph: '👑' }, { from: '#5B8CFF', to: '#101B4D', glyph: '🎮' },
  { from: '#9A7BFF', to: '#2D1A63', glyph: '🔮' }, { from: '#2DD4BF', to: '#0A3D38', glyph: '🐠' },
];
function fallbackArt(key: string): VendorArt {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return FALLBACK_ARTS[h % FALLBACK_ARTS.length];
}

/** 平台对某个厂商的覆盖(2026-08-28 二级分类)。`null` = 不覆盖该项,回落代码默认。 */
export interface VendorOverride {
  vendorKey: string;
  label: string | null;
  sortOrder: number | null;
  hidden: boolean;
  /** 预登记(目录里还没有它的游戏)。**不参与合并** —— 合并只处理已经在树里的厂商。 */
  registered?: boolean;
}

/**
 * 合并「代码默认」与「平台覆盖」。**纯函数,服务端与客户端共用**。
 *
 * 与内置分类同一形态:代码里的 `PROVIDER_LABELS` 是种子,DB 里的覆盖赢。
 * 各写一遍的形态是后台改完名、玩家端还是旧名,而两处都不报错。
 *
 * ⚠️ `hidden` **只管二级导航里出不出现**,不影响游戏可玩、也不影响任何费率 ——
 * 藏一家厂商之后它的游戏仍在一级厅里,返水仍按原样算。这一条要在后台文案里说出来,
 * 否则运营会以为「藏了 = 下架了」。
 */
export function mergeVendorDefs(
  keys: string[],
  overrides: VendorOverride[],
  /** 本租户在**这一个分类下**自传的厂商横幅图(vendorKey → imageId;调用方按分类取好再传,不同分类互不相干)。不传 = 没有自传图,全部画内置封面。
   *  **图的解析链只在这里算一次**:首页楼层与将来任何要画厂商图的地方都读 `heroImageId`,
   *  各算一遍的形态是两处用的不是同一张图,而两处代码单看都对。 */
  tenantImages: Readonly<Record<string, string>> = {},
): ProvDef[] {
  const ov = new Map(overrides.map((o) => [o.vendorKey, o]));
  return keys
    .filter((k) => !ov.get(k)?.hidden)
    .map((k) => {
      const base = defOf(k);
      const o = ov.get(k);
      return {
        ...base,
        label: o?.label ?? base.label,
        sortOrder: o?.sortOrder ?? base.sortOrder,
        // 只有租户自传这一档;没传 = null,玩家端画内置封面。
        heroImageId: tenantImages[k] ?? null,
      };
    })
    .sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label));
}

/** 厅名(未登记则回落 key)。 */
export function providerLabel(key: string): string {
  return defOf(key).label;
}

/** 登记过的厅名;**没登记返回 null**。
 *
 *  与 `providerLabel` 的区别只有一处,但那一处很要紧:它回落成 key 本身,
 *  拿它去填「厂商名册」的话,任何一个不是厂商的 key(分类 key、自建二级的 cuid)
 *  都会被填成自己 —— 于是返水明细的兜底链**永远走不到快照那一档**,
 *  分类被删之后玩家看到的还是裸键。要「认不出就让它继续往下查」,就得能说出「不认识」。 */
export function knownProviderLabel(key: string): string | null {
  return PROVIDER_LABELS[key]?.label ?? null;
}

/** 从已上架游戏聚出厂商清单(只含三方;自研不属于任何厂商厅)。空厂商不会出现。 */
export function buildProviderList(
  games: Pick<LobbyGame, 'kind' | 'provider'>[],
): ProvDef[] {
  const seen = new Set<string>();
  for (const g of games) {
    if (g.kind === 'provider' && g.provider && !PROMOTED_VENDORS.has(g.provider)) seen.add(g.provider);
  }
  return [...seen]
    .map(defOf)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label));
}
