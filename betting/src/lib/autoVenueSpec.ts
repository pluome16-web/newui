// 「自动建 `vendor` 场馆行」的**口径**(纯层:无 IO、无 `server-only`,所以能真跑单测)。
// PRD `2026-09-07-rebate-venue-split` §3.2 D-11(c) · 战役 T02。
//
// ── 分工 ──────────────────────────────────────────────────────────────────
// 本文件回答两件事:① 这一轮**该建哪几行**(给定「目录里每款游戏解析出的一级+厂商」
// 与「库里已有哪些行」);② 那一行叫什么 key、什么名字。查库与写库归 `venues.ts`。
//
// ── 两条不许动的判据 ──────────────────────────────────────────────────────
// ① **禁用的行照样占位**。运营禁用一行的意思是「这批游戏暂时摘出经济规则」,
//    不是把位子让出来 —— 下一轮同步若因为「它不启用」而重建一行,禁用这个动作
//    就等于什么也没做完,而且是静默的(页面上那一行会自己变回启用)。
//    所以 `existing` 里**不过滤 enabled**,与 `venueSpec.venueOverlap` 同一条口径。
// ② **手工建的 `vendor` 行也占位**。同一个 (厂商, 一级) 只能有一行是数据库唯一约束
//    (`@@unique([tenantId, vendorKey, categoryKey])`),这里先跳过,免得每轮都撞一次约束
//    再把它记成「建行失败」—— 那会让服务状况页永远黄着。
//
// 这个文件不许 import prisma / gameCategories / games:它收的是已经查好的输入。
// (`venueSpec` 是例外且安全:同为纯层、无 IO,而且方向是单向的 —— venueSpec 不反过来引本文件。
//  引它是为了**共用 `venueGameKey` 那一份归并口径**,自己再写一个 `indexOf(':')` 必漂。)
import { venueGameKey } from './venueSpec';

/** 一款游戏**已经解析好**的建行事实(谁来解析见 `venues.ts`)。 */
export interface AutoVenueFact {
  gameCode: string;
  /** 一级类别的稳定 key;解析不出来 = 这款游戏建不出行(fail-closed)。 */
  categoryKey?: string;
  /** 厂商键(`vendorCode ?? provider`;自研与六合彩是伪厂商 `inhouse`)。 */
  vendorKey?: string;
}

/** 库里已有的一行(只要判定用得上的那几格)。 */
export interface ExistingVenueRow {
  rule: string;
  vendorKey?: string | null;
  categoryKey: string;
  /** `game` 行专用 —— 判「这一款是不是已经有单游戏行了」。 */
  gameCode?: string | null;
}

/** 要建的一行。 */
export interface AutoVenuePair {
  vendorKey: string;
  categoryKey: string;
  /** 落在这个格子里的游戏码(建行时用不上,给排错与摘要用)。 */
  sampleGameCode: string;
}

export interface AutoVenuePlan {
  /** 这一轮该建的行,**按 key 字典序**(同一份输入每次算出同一个顺序,便于对照)。 */
  missing: AutoVenuePair[];
  /** 解析不出 (厂商, 一级) 的游戏码 —— 它们在新模型里是「未归属」,fail-closed。 */
  unassigned: string[];
}

/**
 * 自动行的稳定标识。
 *
 * **前缀 `v:` 与分隔符 `:` 是刻意选的**:后台建手工行的 zod 只放行
 * `^[a-z0-9][a-z0-9_-]{1,39}$`(见 `api/admin/venues/route.ts`),里面没有冒号 ——
 * 所以自动行的 key **不可能**与运营手工起的 key 撞车,`key_taken` 这条冲突在
 * 自动行与手工行之间结构上不会发生。
 *
 * 也不会自己撞自己:`categoryKey` 要么是内置键(纯字母)、要么是 `t_<cuid>`,
 * 两种都不含冒号,所以「vendor 里含冒号」也切不出第二种解释。
 */
export function autoVenueKey(vendorKey: string, categoryKey: string): string {
  return `v:${vendorKey}:${categoryKey}`;
}

/** 这一行是不是自动行的 key 形态(**不能替代 `autoManaged` 列** —— 那才是权威)。 */
export function isAutoVenueKey(key: string): boolean {
  return key.startsWith('v:') || key.startsWith(AUTO_GAME_PREFIX);
}

/** 单游戏自动行的 key 前缀(2026-09-08)。 */
const AUTO_GAME_PREFIX = 'g:';

/**
 * 单游戏自动行的稳定标识 —— `g:<归并后的游戏码>`。
 *
 * **归并要在这里做**:六合彩传进来的可能是玩法码(`hk6:tema`),不归并的话
 * 特码、正码会各建出一行,而它们是同一门生意(PRD D-7 明写一个彩种一行)。
 * 归并口径单源 `venueGameKey`,**不许在这里另写一个 `indexOf(':')`**。
 *
 * 与另外三种 key 结构上撞不上:手工行的 zod 不放行冒号,`v:` 是厂商自动行,
 * `m:` 是物化脚本建的手工行。
 */
export function autoGameVenueKey(gameCode: string): string {
  return `${AUTO_GAME_PREFIX}${venueGameKey(gameCode)}`;
}

/**
 * 自动行的展示名 —— **只写厂商名**(`Dream Gaming`)。
 *
 * 2026-09-11 PO 定(PRD `2026-09-11-venue-name-vendor-only`):场馆在各个显示面上都已经按一级类别分好组
 * (返水比例卡片、后台三页、360 抽屉每行带类别标签),名字里再写一遍类别是冗余。
 * 历史格式:2026-09-08 之前 `厂商 · 一级`,2026-09-08 ~ 09-11 `一级 × 厂商` —— 两版都在下面那个集合里,
 * 存量行靠它认出来、改成这一版(`venues.ensureAutoVenues` 的改名段)。
 *
 * ⚠️ **同一个厂商挂在几个一级下,就有几行同名场馆**。按类别分组的地方分得清;跨类别混排的
 * 返水明细筛选按钮由 `rebateLabelSpec.rebateDetailNames` 在撞名时补类别(PRD D-1)。
 *
 * ⚠️ **仍然收对象、仍然要 `categoryLabel`**:历史格式要用它(见 `autoVenueNameHistory`),
 * 调用方都按对象传两个字段;这一版只是不再把类别拼进名字。
 *
 * **建行那一刻的快照,后续同步不覆盖** —— 覆盖的话运营给这一行改的名字每天会被
 * 同步任务抹掉一次,而且不报错。改格式/改厂商名时的存量行由 `venues.ensureAutoVenues` 的改名段收敛处理(判据是下面那个函数)。
 */
export function autoVenueName({ vendorLabel }: { vendorLabel: string; categoryLabel: string }): string {
  return vendorLabel;
}

/**
 * **这一行历史上曾经被自动生成过的所有名字**(含当前这一版)。
 *
 * 只有一个用途:认出「这一行的名字没被运营改过」。存量改名唯一安全的判据是
 * 「当前名字 ∈ 自动生成过的名字」—— 不在这个集合里就说明有人改过,那一行不许动。
 *
 * ⚠️ **返回集合而不是单个字符串,是被实撞逼出来的**(2026-09-08 同一天两次改名):
 * 上午改的是**格式**(`厂商 · 类别` → `类别 × 厂商`),下午改的是**厂商的显示名**
 * (伪厂商 `inhouse` 从「自研」改叫「平台」)。第二次改的时候,库里那一行已经是
 * 上午那一版的名字了 —— 判据若只认「上一版格式 + 当前厂商名」这一个字符串,
 * 就会认不出它,那一行**永远停在旧名字**,而且零报错(改名段只是默默跳过它)。
 * 以后再改格式或改厂商名,**往这个集合里加一项**,别去改判据的形状。
 *
 * @param vendorAliases 该厂商的**曾用显示名**(如伪厂商 `inhouse` 的「自研」)。
 * @param categoryAliases 该一级类别的**曾用显示名**(如去 emoji 之前的「♠ 真人」)。
 *   两个维度都要,因为名字是两段拼出来的 —— **只认一边的曾用名,另一边改过的行就认不出来**
 *   (2026-09-08 当天先改厂商名、再改类别名,两次都撞上同一个形态)。
 */
export function autoVenueNameHistory(
  { vendorLabel, categoryLabel, vendorAliases = [], categoryAliases = [] }:
  {
    vendorLabel: string; categoryLabel: string;
    vendorAliases?: readonly string[]; categoryAliases?: readonly string[];
  },
): string[] {
  const out: string[] = [];
  // 两个维度的曾用名要**交叉**:一行可能同时经历过「厂商改名」和「类别改名」,
  // 只按对角线取(旧厂商+新类别、新厂商+旧类别)会漏掉「旧厂商+旧类别」那一格,
  // 而那正是改过两次名的行所处的位置。
  for (const v of [vendorLabel, ...vendorAliases]) {
    for (const c of [categoryLabel, ...categoryAliases]) {
      out.push(`${v} · ${c}`);          // 2026-09-08 之前的格式
      out.push(`${c} × ${v}`);          // 2026-09-08 ~ 2026-09-11 的格式
    }
    out.push(v);                        // 2026-09-11 起的格式:只写厂商名
  }
  return [...new Set(out)];
}

/**
 * 这一轮该建哪几行。
 *
 * @param facts 目录里每款游戏解析出的 (一级, 厂商)。同一格子里有多款是常态。
 * @param existing 该租户库里**全部**场馆行(含禁用的、含手工的 —— 见文件头两条判据)。
 */
export function planAutoVenues(
  facts: readonly AutoVenueFact[],
  existing: readonly ExistingVenueRow[],
): AutoVenuePlan {
  const taken = new Set(
    existing
      .filter((r) => r.rule === 'vendor' && r.vendorKey)
      .map((r) => `${r.vendorKey}\u0000${r.categoryKey}`),
  );
  const wanted = new Map<string, AutoVenuePair>();
  const unassigned: string[] = [];

  for (const f of facts) {
    if (!f.categoryKey || !f.vendorKey) {
      unassigned.push(f.gameCode);
      continue;
    }
    const id = `${f.vendorKey}\u0000${f.categoryKey}`;
    if (taken.has(id) || wanted.has(id)) continue;
    wanted.set(id, { vendorKey: f.vendorKey, categoryKey: f.categoryKey, sampleGameCode: f.gameCode });
  }

  const missing = [...wanted.values()].sort((a, b) =>
    autoVenueKey(a.vendorKey, a.categoryKey) < autoVenueKey(b.vendorKey, b.categoryKey) ? -1 : 1,
  );
  return { missing, unassigned };
}


// ── 单游戏自动行(2026-09-08 PRD:平台自研游戏每款一行)────────────────────────

/** 一款平台游戏的建行事实。 */
export interface AutoGameFact {
  /** 目录码;六合彩可以是彩种码也可以是玩法码,本层负责归并。 */
  gameCode: string;
  /** 一级类别的稳定 key;解析不出来 = 建不出行(fail-closed,与厂商行同一条)。 */
  categoryKey?: string;
  /** 展示名(游戏名 / 彩种名)。建行那一刻的快照,后续同步不覆盖(PRD D-11)。 */
  name: string;
}

export interface AutoGameVenuePair {
  /** **归并后**的游戏码 —— 落库到 `RebateVenue.gameCode` 的就是它。 */
  gameCode: string;
  categoryKey: string;
  name: string;
}

export interface AutoGameVenuePlan {
  /** 该建的行,按 key 字典序(同一份输入每次算出同一个顺序)。 */
  missing: AutoGameVenuePair[];
  /** 解析不出一级类别的游戏码 —— 建不出行,在新模型里是「未归属」。 */
  unassigned: string[];
}

/**
 * 这一轮该建哪几行单游戏场馆。
 *
 * 两条占位判据**与厂商行完全一致**(见文件头),这里不重写:
 *  ① 已有的行占位,**不过滤 `enabled`** —— 禁用是「这批游戏暂时摘出经济规则」,不是让位;
 *  ② 手工建的同类行也占位 —— 那是数据库唯一约束,先跳过免得每轮撞一次再记成失败。
 *
 * ⚠️ **运营手工建的 `games` 行不算占位**(PRD D-8/3b):那种行与单游戏行是**并存**关系,
 * 由优先级决定谁收下游戏。把它当占位会让"运营删掉手工行之后自动行接管"这件事永远不发生。
 */
export function planAutoGameVenues(
  facts: readonly AutoGameFact[],
  existing: readonly ExistingVenueRow[],
): AutoGameVenuePlan {
  const taken = new Set(
    existing
      .filter((r) => r.rule === 'game' && r.gameCode)
      .map((r) => venueGameKey(r.gameCode!)),
  );
  const wanted = new Map<string, AutoGameVenuePair>();
  const unassigned: string[] = [];

  for (const f of facts) {
    const code = venueGameKey(f.gameCode);
    if (!f.categoryKey) {
      unassigned.push(f.gameCode);
      continue;
    }
    if (taken.has(code) || wanted.has(code)) continue;
    wanted.set(code, { gameCode: code, categoryKey: f.categoryKey, name: f.name });
  }

  const missing = [...wanted.values()].sort((a, b) =>
    autoGameVenueKey(a.gameCode) < autoGameVenueKey(b.gameCode) ? -1 : 1);
  return { missing, unassigned };
}
