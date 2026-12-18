/**
 * 后台「游戏目录 / 游戏上架」列表的**筛选与分页口径**(纯函数,无 IO)。
 *
 * ── 为什么单独一层,而不是复用玩家端那份 ────────────────────────────────────
 * 玩家端只看得到「已授权且已上架」的游戏,后台看得到**全部**,还要按上架状态筛。
 * 关键字匹配这一条是共用的(`gameBrowseSpec.matchesQuery`)—— 各写一遍的形态是
 * 运营在后台搜得到、玩家在前台搜不到,而两边代码单看都对。
 *
 * ── 为什么必须服务端分页(2026-08-14 用户拍板) ─────────────────────────────
 * 千款游戏时这一页把 1025 行**一次全渲染**,布局耗时 186ms,而运营一屏只看得下十几行。
 * 后台其它列表页的既有做法是「服务端 take:100 + 前端分页」—— **那条先例不能照搬**:
 * 截断到 100 意味着另外 900 款运营根本够不着,那是能力消失,比慢更糟。
 */
import { matchesQuery } from './gameBrowseSpec';
import { PROMOTED_VENDORS, providerLabel } from '../app/games/providers';
import {
  matchesState, gameStateOf, type GameStateFilter, type GameStateKey, type GameStateRow,
} from './gameStateSpec';

/** 每页多少行。与后台列表页规范一致(`.claude/rules/admin-design.md`)。 */
export const ADMIN_PAGE_SIZE = 20;

/** 单页上限 —— 挡住 `?pageSize=99999` 把整份目录一次拉走(那就白改了)。 */
export const ADMIN_MAX_PAGE_SIZE = 100;

/** 厂商二级在筛选值里的前缀。与自建二级的 cuid 区分开 —— 见 `AdminGameQuery.sub`。 */
export const VENDOR_SUB_PREFIX = 'v:';

/**
 * 上架状态筛选。**只有租户侧有意义** —— 平台侧的目录没有「上架」这回事。
 * `blocked` = 平台未授权:运营最常问的是「为什么这款上不了架」,得能一眼筛出来。
 */
export type AdminGameStatus = 'all' | 'published' | 'unpublished' | 'blocked';

/**
 * **平台侧**的授权状态筛选(2026-08-27,租户详情的「游戏授权」Tab)。
 *
 * 与上面那个 `AdminGameStatus` **刻意分开**:上架是租户的动作,授权是平台的动作,
 * 两件事的状态词合并成一个枚举的话,总有一侧要显示对方的词
 * (「未上架」对平台没有意义,「未授权」对租户是只读事实)。
 *
 * 默认是 **`denied`(只看未授权)** —— 有信息量的是**例外**:
 * 平台运营打开这一页最常问的是「我拒了哪些」,而不是「让我看 2366 行」。
 */
export type AdminGrantStatus = 'all' | 'allowed' | 'denied';

export interface AdminGameQuery {
  q?: string;
  /** 分类 id;`all` 或空 = 不筛。 */
  category?: string;
  status?: AdminGameStatus;
  /**
   * 厂商(`provider` 字段值,如 `elitehubz` / `cryptogame` / `inhouse`);`all` 或空 = 不筛。
   *
   * **这是平台授权的第一决策轴**。列表项的 `provider` 取的是 `vendorCode ?? provider`,
   * 也就是**聚合商带来的子厂牌**(实测 15 家:PRGM 759 · REDT 399 · JILI 258 · NTNT 258 …),
   * 而不是聚合商本身 —— 这正是授权时想谈的粒度。
   * 而平台的决定通常是「这个租户能不能用某个厂商的整个库」(合同 / 结算 / 牌照)。
   * 没有这一维时,那个决定只能靠点 2341 次开关来表达 —— 于是没人表达,
   * 全平台 9464 条授权全是「允许」。
   */
  provider?: string;
  /**
   * **一级:来源**(`elitehubz` / `cryptogame` / `inhouse`);`all` 或空 = 不筛。
   *
   * 与 `provider`(二级)是**包含关系**,不是并列的两个维度:
   * EliteHubz 一家下挂 12 个二级厂牌(PRGM 759 · REDT 399 · JILI 258 …),
   * 而 cryptogame / 自研没有二级。
   * 平台谈授权时第一层就是它:「EliteHubz 这条线给不给」是一次商务决定,
   * 「Red Tiger 给不给」是它下面的细分。
   */
  source?: string;
  /** 授权状态(平台侧)。与 `status` 并存:一个管上架、一个管授权,互不替代。 */
  grant?: AdminGrantStatus;
  /**
   * **二级分类**(2026-08-29 加)。取值是自建二级的 id,或 `VENDOR_SUB_PREFIX + 厂商key`。
   *
   * ── 为什么一个筛选框要吃两种值 ────────────────────────────────────────────
   * 「二级分类」这一列显示的就是两种来源合成的一个值(自建优先、没有则回落厂商,
   * 见 `SubCatCell`)。筛选必须与**列里看到的那个值**对齐 —— 拆成两个筛选框的话,
   * 运营看到一列、却要在两个框里猜该用哪个,而两个框都能筛出「部分」结果。
   *
   * ⚠️ 前缀不能省:自建二级的 id 是 cuid、厂商 key 是 `REDT` 这类短码,
   * 理论上不会撞,但**判据不能建立在「理论上不会撞」上** —— 玩家端的 hall 词汇
   * 为同一条理由加了 `sub:` 前缀(见 gameBrowseSpec)。这里同源同做法。
   *
   * ⚠️ 判定必须与 `SubCatCell` 的**回落顺序完全一致**:自建赢过厂商。
   * 不一致的形态是「列里显示 A、按 B 筛出来」,而两处代码单看都对。
   */
  sub?: string;
  /**
   * 游戏状态(2026-08-28)。**与上面三个都并存,不是同一件事**:
   * `state` 是「这款游戏本身能不能玩」(我方停用 / 对方维护),
   * `grant` 是「给不给这个租户用」,`status` 是「这个租户上没上架」。
   * 合并任意两个的形态是:某一侧显示的词对另一侧没有意义。
   */
  state?: GameStateFilter;
  /** 从 1 开始(与 antd 的 `current` 同口径,省得两边换算时差一页)。 */
  page?: number;
  pageSize?: number;
}

export interface AdminGamePage<T> {
  items: T[];
  /** 命中总数(不是本页行数)—— antd 分页器要靠它算总页数。 */
  total: number;
  page: number;
  pageSize: number;
}

type Row = GameStateRow & {
  name: string; code: string;
  categoryId?: string;
  published?: boolean;
  allowed?: boolean;
  /** 二级:真实厂商。'inhouse' | 'PRGM' | 'REDT' | 'cryptogame' … */
  provider?: string;
  /** 一级:来源。'inhouse' | 'elitehubz' | 'cryptogame' */
  source?: string;
  kind?: 'inhouse' | 'provider';
};

/**
 * 一行**实际归属的二级**,与「二级分类」列显示的是同一个值。
 *
 * 优先级与 `SubCatCell`、与费率五层**同序**(自建 > 厂商):
 * 不一致的形态是「列里显示 A、按 B 筛出来」,而两处代码单看都对。
 *
 * ⚠️ **但与计费不是同一个函数,也不该是**:已提升为一级的供应商(cryptogame → 加密指数)
 * 在这里和 `SubCatCell` 里都不算二级(那一列对它显示「—」,所以它也不该被二级筛选命中);
 * 而 `gamePlaneKeys` 仍然给它 `vendor: 'cryptogame'` —— 运营**可以**给这家配一档厂商费率,
 * 哪怕导航上它已经是一级。**「导航里出不出现」与「能不能配费率」是两个问题**,
 * 把它们合成一个判定,会让 cryptogame 那 12 款要么在左树里重复出现、要么配不了费率。
 *
 * @param subOf 游戏码 → 自建二级 id(调用方从 `subCatOfGames` 拿,按各自那一侧)
 */
export function subKeyOf(g: Row, subOf: Record<string, string>): string | null {
  const manual = subOf[g.code];
  if (manual) return manual;
  if (g.kind !== 'provider' || !g.provider || PROMOTED_VENDORS.has(g.provider)) return null;
  return VENDOR_SUB_PREFIX + g.provider;
}

/** 单行是否命中筛选条件。**搜索与分类/状态是「且」** —— 运营的预期是逐条收窄。 */
export function matchesAdminQuery(g: Row, f: AdminGameQuery, subOf?: Record<string, string>): boolean {
  const q = (f.q ?? '').trim();
  if (q && !matchesQuery(g, q)) return false;

  // 二级分类。**`subOf` 缺席时这一维不生效**,而不是把所有行都筛掉 ——
  // 调用方忘传的形态是「筛了二级,列表空了」,那还不如当作没筛(且守卫钉住三个接口都传)。
  const sub = f.sub ?? 'all';
  if (sub !== 'all' && sub !== '' && subOf && subKeyOf(g, subOf) !== sub) return false;

  const cat = f.category ?? 'all';
  if (cat !== 'all' && cat !== '' && (g.categoryId ?? '') !== cat) return false;

  const src = f.source ?? 'all';
  if (src !== 'all' && src !== '' && (g.source ?? '') !== src) return false;

  const prov = f.provider ?? 'all';
  if (prov !== 'all' && prov !== '' && (g.provider ?? '') !== prov) return false;

  // 游戏自身状态(我方停用 / 对方维护)。与下面两个同样是独立条件。
  if (!matchesState(g, f.state)) return false;

  // 授权状态与上架状态是**两个独立条件**,都要满足(运营的预期是逐条收窄)。
  switch (f.grant ?? 'all') {
    case 'allowed': if (g.allowed === false) return false; break;
    case 'denied': if (g.allowed !== false) return false; break;
    default: break;
  }

  switch (f.status ?? 'all') {
    case 'published': return g.published === true;
    // 「未上架」不含「未授权」:后者根本上不了架,混在一起运营会反复去点那个点不动的开关。
    case 'unpublished': return g.published !== true && g.allowed !== false;
    case 'blocked': return g.allowed === false;
    default: return true;
  }
}

/**
 * 状态各档多少款。**不含状态条件本身**(选了「平台停用」之后其它档的数还要看得见),
 * 与 `categoryCounts` / `providerCounts` 同一条口径。
 */
export function gameStateCounts<T extends Row>(
  games: T[], f: AdminGameQuery, subOf?: Record<string, string>,
): Record<GameStateKey, number> {
  const out: Record<GameStateKey, number> = { ok: 0, maintenance: 0, suspected: 0, delisted: 0, disabled: 0 };
  for (const g of games) {
    if (!matchesAdminQuery(g, { ...f, state: 'all' }, subOf)) continue;
    out[gameStateOf(g).key] += 1;
  }
  return out;
}

/**
 * 分类下拉每一项的计数。
 *
 * **必须按「关键字 + 状态筛完之后的全集」算,不能按当前这一页算** ——
 * 服务端分页之后,拿本页算出来的数会写成「老虎机(20)」而实际有 257 款。
 * 这与玩家端左树那条是同一个缺陷类(2026-08-14 两处一起修的)。
 *
 * 不含分类条件本身:选了「老虎机」之后,其它分类的数还要能看见(否则没法比较着换)。
 */
export function categoryCounts<T extends Row>(
  games: T[], f: AdminGameQuery, subOf?: Record<string, string>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const g of games) {
    if (!matchesAdminQuery(g, { ...f, category: 'all' }, subOf)) continue;
    const id = g.categoryId ?? '';
    out[id] = (out[id] ?? 0) + 1;
  }
  return out;
}

/**
 * 厂商聚合:每个厂商下「共几款 / 其中未授权几款」。
 *
 * 平台运营真正要回答的问题是「**这个租户被授权了什么**」,而不是逐款是什么状态 ——
 * 按厂商聚成 3~4 行比 2366 行更接近那个答案,而且天然暴露异常:
 * 某家显示「2341 中未授权 141」时,那 141 个才是要看的。
 *
 * **不含 `provider` 与 `grant` 两个条件本身**:选了某个厂商之后其它厂商的数还要看得见
 * (否则没法比较着换);而 `grant` 若参与筛选,「未授权数」会恒等于总数,那一列就废了。
 * 这与 `categoryCounts` 是同一条口径。
 */
export function providerCounts<T extends Row>(
  games: T[], f: AdminGameQuery, subOf?: Record<string, string>,
): Record<string, { total: number; denied: number }> {
  const out: Record<string, { total: number; denied: number }> = {};
  for (const g of games) {
    // 二级聚合**保留一级条件**:选了 EliteHubz 之后,下拉里就该只剩它旗下那 12 家,
    // 而不是把 cryptogame / 自研也列出来(选了也是空)。这与「不含自己那一维」不冲突 ——
    // 一级是二级的**父**,不是并列的另一维。
    //
    // ⚠️ **`sub` 也要一起忽略**(2026-09-07 合并轴):厂商与二级现在是**同一个下拉**的
    // 两组选项(`vendorAxisOptions`),所以「自己那一维」= 两者之和。只忽略 provider 的话,
    // 选中一个自建二级之后,厂商那一组的数会被它收窄成「该分组里的」,
    // 而运营正要靠这些数比较着换 —— 表现是「选了『我的推荐位』之后 JILI 从 276 变成 3」。
    if (!matchesAdminQuery(g, { ...f, provider: 'all', sub: 'all', grant: 'all' }, subOf)) continue;
    const p = g.provider ?? '';
    const cur = out[p] ?? { total: 0, denied: 0 };
    cur.total += 1;
    if (g.allowed === false) cur.denied += 1;
    out[p] = cur;
  }
  return out;
}

/**
 * 一级(来源)聚合。**不含 `source` 与它下面那根合并轴(`provider` + `sub`)**:
 * 选了某个来源之后其它来源的数还要看得见(否则没法比较着换);
 * 而二级条件若参与,选了 REDT 会让「EliteHubz」这一格只剩 399,读起来像整条线只有这些。
 *
 * ⚠️ **`sub` 是 2026-09-07 实机补的,而它比上面那句更严重**:来源下拉的渲染条件是
 * 「选项 ≥ 2 项」,所以选中一个自建二级(那几款往往同属一家聚合商)之后,
 * 来源这一格**整个消失** —— 运营看到的不是「数不对」,是这一维凭空没了,
 * 而且要先取消二级才能把它找回来。HTTP 断言看的是 `providerCounts` / `subCounts`,
 * 一个都不会红;只有真在浏览器里点一次才看得见(纪律:渲染 = 不看也知道)。
 */
export function sourceCounts<T extends Row>(
  games: T[], f: AdminGameQuery, subOf?: Record<string, string>,
): Record<string, { total: number; denied: number }> {
  const out: Record<string, { total: number; denied: number }> = {};
  for (const g of games) {
    if (!matchesAdminQuery(g, { ...f, source: 'all', provider: 'all', sub: 'all', grant: 'all' }, subOf)) continue;
    const k = g.source ?? '';
    const cur = out[k] ?? { total: 0, denied: 0 };
    cur.total += 1;
    if (g.allowed === false) cur.denied += 1;
    out[k] = cur;
  }
  return out;
}

/**
 * 品类聚合:与 `providerCounts` 同一条口径,只是换一根轴。
 *
 * ⚠️ **必须把 `label` 一起算出来**。第一版只回了 id,前端拿当前页的行去查名字 ——
 * 而默认筛选是「只看未授权」,全部授权时页面**一行都没有**,于是概况条和下拉里
 * 显示的是 `cmrdmw66y0003g76l…` 这样的 cuid(2026-08-27 实机撞到)。
 * 这与「计数必须按全集算、不能按当前页算」是同一类错误:**聚合要自带展示所需的一切**,
 * 不能指望调用方从别处凑。
 */
export function categoryGrantCounts<T extends Row & { categoryLabel?: string }>(
  games: T[], f: AdminGameQuery, subOf?: Record<string, string>,
): Record<string, { total: number; denied: number; label: string }> {
  const out: Record<string, { total: number; denied: number; label: string }> = {};
  for (const g of games) {
    if (!matchesAdminQuery(g, { ...f, category: 'all', grant: 'all' }, subOf)) continue;
    const c = g.categoryId ?? '';
    const cur = out[c] ?? { total: 0, denied: 0, label: g.categoryLabel || '未分类' };
    cur.total += 1;
    if (g.allowed === false) cur.denied += 1;
    out[c] = cur;
  }
  return out;
}

/**
 * 二级分类聚合(2026-08-29):每个二级下几款、其中未授权几款。
 *
 * **不含 `sub` 与 `grant` 两个条件本身**(与别的聚合同一条口径):
 * 选了某个二级之后其它二级的数还要看得见,否则没法比较着换。
 *
 * 返回的 key 就是筛选值本身(自建二级的 id 或 `v:厂商key`),
 * **调用方不需要再拼一次前缀** —— 拼两遍必然有一处漏,而漏了的表现是
 * 「下拉里有这一项、选了却筛不出东西」。
 */
export function subCounts<T extends Row>(
  games: T[], f: AdminGameQuery, subOf: Record<string, string>,
): Record<string, { total: number; denied: number }> {
  const out: Record<string, { total: number; denied: number }> = {};
  for (const g of games) {
    // `provider` 一起忽略 —— 与 `providerCounts` 对称,理由见那边(合并轴的「自己那一维」
    // 是厂商 + 二级两组之和)。少了它的形态是「选了 JILI 之后自建二级那一组全变成 0」。
    if (!matchesAdminQuery(g, { ...f, sub: 'all', provider: 'all', grant: 'all' }, subOf)) continue;
    const k = subKeyOf(g, subOf);
    // 没有二级的行(自研、已提升为一级的供应商)**不进聚合** ——
    // 给它们一个「无」选项的话,那一项会包含语义完全不同的两拨游戏。
    if (!k) continue;
    const cur = out[k] ?? { total: 0, denied: 0 };
    cur.total += 1;
    if (g.allowed === false) cur.denied += 1;
    out[k] = cur;
  }
  return out;
}

/**
 * 二级筛选值 → 人话(下拉选项的文案)。**三个页面共用这一个** ——
 * 各写一份的形态是「平台侧显示『Red Tiger』、租户侧显示裸 key `v:REDT`」。
 *
 * 与 `SubCatCell` 的显示保持一致:自建二级用它自己的名字,厂商用注册表里的显示名。
 * 查不到的自建二级(刚被删)回落成一句话而不是裸 cuid —— 下拉里出现一个 cuid,
 * 运营既不知道它是什么、也不敢点。
 */
export function subLabelOf(key: string, subCats: Array<{ id: string; label: string }>): string {
  if (key.startsWith(VENDOR_SUB_PREFIX)) return providerLabel(key.slice(VENDOR_SUB_PREFIX.length));
  return subCats.find((x) => x.id === key)?.label ?? '已删除的二级';
}

// ── 合并轴:「厂商 / 二级」一个下拉(2026-09-07 用户拍板方案 C)─────────────────
//
// 改之前是**两个并排的下拉**,而它们高度重复:三方游戏没被手工指派二级时,
// 它的二级就等于它的厂商,两个框筛出来的结果一模一样(实机:全部厂商 3352 / 全部二级 3335,
// 差的 17 款正是自研 5 + 加密指数 12 —— 那两拨没有二级)。
// 运营真正需要的只有两件事,现在各由一组选项承担:
//   **厂商**组   圈全某一家的货(**含**自研与加密指数,所以这一组覆盖全部 3352 款);
//   **自建二级**组 圈某个手工分组。
// 丢掉的那种筛法是「显示为某厂商、且没被重分组的」—— 用户 2026-09-07 明确接受。
//
// ⚠️ **两组的值必须能分辨**:厂商用 `p:` 前缀,自建二级用它自己的 cuid(不含冒号)。
// 不加前缀而靠「像不像 cuid」去猜的话,某天有个厂商 key 撞上 cuid 形状就会静默筛错。

/** 合并轴里**厂商**那一组的取值前缀。自建二级那组直接用它自己的 id。 */
export const VENDOR_AXIS_PROV_PREFIX = 'p:';

export interface VendorAxisOption { value: string; label: string; count: number }

/**
 * 合并轴的选项。**三个落点共用这一个**(平台游戏库 / 租户游戏上架 / 租户详情游戏授权)——
 * 各拼一份的形态是同一个筛选条在三页里列得不一样(某一页少一组、或计数口径不同),
 * 而三处代码单看都对。
 *
 * `total` 取**厂商组之和**,不是两组相加:自建二级与厂商是同一批游戏的两种分法,
 * 加起来会把被手工分组的那些数两遍(「全部(3355)」而目录只有 3352,读起来像凭空多出三款)。
 */
export function vendorAxisOptions(
  provCounts: Record<string, { total: number }>,
  subCnts: Record<string, { total: number }>,
  subCats: Array<{ id: string; label: string }>,
): { total: number; vendors: VendorAxisOption[]; subs: VendorAxisOption[] } {
  const vendors = Object.entries(provCounts)
    .map(([k, c]) => ({ value: VENDOR_AXIS_PROV_PREFIX + k, label: providerLabel(k), count: c.total }))
    .sort((a, b) => b.count - a.count);
  const subs = Object.entries(subCnts)
    // 厂商派生的二级**不进这个下拉** —— 它与上面那组是同一件事,列两遍就是重复入口。
    .filter(([k]) => !k.startsWith(VENDOR_SUB_PREFIX))
    .map(([k, c]) => ({ value: k, label: subLabelOf(k, subCats), count: c.total }))
    .sort((a, b) => b.count - a.count);
  return { total: vendors.reduce((a, o) => a + o.count, 0), vendors, subs };
}

/** 当前筛选 → 合并轴控件的值。两者只会有一个非 all(见 `vendorAxisApply`)。 */
export function vendorAxisValue(f: { provider?: string; sub?: string }): string {
  const p = f.provider ?? 'all';
  if (p !== 'all' && p !== '') return VENDOR_AXIS_PROV_PREFIX + p;
  const s = f.sub ?? 'all';
  if (s !== 'all' && s !== '') return s;
  return 'all';
}

/**
 * 合并轴控件的值 → 两个后端条件。**永远把另一维显式置回 all** ——
 * 这是单选控件,选了厂商就不该还残留着上一次选的二级(残留的形态是命中恒为 0,
 * 而控件上只显示一个值,运营看不出自己还筛着别的东西)。
 */
export function vendorAxisApply(value: string): { provider: string; sub: string } {
  if (value.startsWith(VENDOR_AXIS_PROV_PREFIX)) {
    return { provider: value.slice(VENDOR_AXIS_PROV_PREFIX.length), sub: 'all' };
  }
  if (value && value !== 'all') return { provider: 'all', sub: value };
  return { provider: 'all', sub: 'all' };
}

/**
 * 分类管理卡上那枚「玩家看不看得到」的标签(2026-08-16)。
 *
 * ── 为什么要有它 ────────────────────────────────────────────────────────
 * 顶栏品类条是**由租户实际上架的游戏解析出来**的:一个分类下没有任何玩家能看到的游戏,
 * 它就不出现在导航里(不然玩家点进去是个空厅)。这是设计如此,但后台原来完全没有这个信号 ——
 * 运营新建完分类,看着卡片上好端端一个名字,以为做完了,而玩家端什么都没变。
 *
 * ── 两个数是不同的东西,别混 ────────────────────────────────────────────
 *   `total`   目录里指到这个分类的游戏(含未上架、平台未授权)—— 后台自己的口径
 *   `visible` 玩家真能看到的(已授权 + 已上架 + 彩种没关 + 分类没被本站隐藏)—— 顶栏的口径
 * 显示 `total` 会写出「3 款」而顶栏空着 —— 那比不显示更糟(看着像做完了)。
 * `visible` 由接口喂 `publishedGameMeta`(顶栏用的同一个函数)算出,不在别处照谓词重写。
 *
 * ── 为什么返回值里永远有 text ──────────────────────────────────────────
 * 标签**恒定渲染**,只换文案和颜色,不按数据有无出现/消失 ——
 * 后台规范那条「一格里元素的数量不许随数据变」,变了整块卡片的行高会逐行跳。
 */
export interface CategoryReach { color?: 'red' | 'green'; text: string; tip: string }

export function categoryReach(
  args: { isPlatform: boolean; hidden: boolean; total: number; visible: number },
): CategoryReach {
  if (args.isPlatform) {
    // 平台目录没有「上架」这回事,它只回答「有没有游戏指到这个分类」。
    return args.total > 0
      ? { text: `${args.total} 款`, tip: '全平台目录里指到这个分类的游戏数。租户还要各自上架,玩家才看得到。' }
      : { color: 'red', text: '无游戏 · 各租户顶栏都不会出现', tip: '还没有任何游戏指到这个分类。在下方列表把游戏的「分类」改成它即可。' };
  }
  // 隐藏要**排在有没有游戏之前**判:被隐藏的分类下面可以有一堆已上架的游戏,
  // 说成「都没上架」是错的,运营会跑去翻上架开关而那不是原因。
  if (args.hidden) {
    return { color: 'red', text: '玩家看不到 · 已在本站隐藏', tip: '这个分类被本站隐藏了,它连同下面的游戏都不会出现在玩家端。点上面的眼睛图标可恢复。' };
  }
  if (args.visible > 0) {
    return { color: 'green', text: `玩家可见 ${args.visible} 款`, tip: '玩家端顶栏与大厅会出现这个分类。' };
  }
  if (args.total > 0) {
    return { color: 'red', text: `玩家看不到 · ${args.total} 款都没上架`, tip: '这个分类下有游戏,但一款都没上架(或平台未授权)。到下方列表把「上架」开关打开。' };
  }
  return { color: 'red', text: '玩家看不到 · 还没指派游戏', tip: '还没有任何游戏归到这个分类。到下方列表把游戏的「分类」改成它。' };
}

/**
 * 筛 + 切一页。
 *
 * 页码越界返回空页而不是报错:运营停在第 5 页时改了搜索词,命中变少,
 * 报错会在界面上变成一条没头没尾的红字,而正确的表现是「这一页没有了」。
 */
export function adminGamePage<T extends Row>(
  games: T[], f: AdminGameQuery, subOf?: Record<string, string>,
): AdminGamePage<T> {
  const pageSize = Math.min(ADMIN_MAX_PAGE_SIZE, Math.max(1, Math.trunc(f.pageSize ?? ADMIN_PAGE_SIZE)));
  const page = Math.max(1, Math.trunc(f.page ?? 1));
  const hits = games.filter((g) => matchesAdminQuery(g, f, subOf));
  const start = (page - 1) * pageSize;
  return { items: hits.slice(start, start + pageSize), total: hits.length, page, pageSize };
}
