// 场馆**归属判定**的口径(纯层:无 IO、无 `server-only`,所以能真跑单测)。
// PRD `2026-09-07-rebate-venue-split` §3.2 / §4;战役 T01。
//
// ── 这个文件回答一件事:一款游戏落哪一行场馆 ────────────────────────────────
// 返水/打码/成长三个旋钮此前共用一条五层运行时继承链(逐游戏 → 自建二级 → 厂商 →
// 一级 → 默认),留空往上找。新做法是先把游戏归到**恰好一行**场馆,再由各旋钮
// 按场馆定价。**没有默认行**:归不上就是"未归属",语义 fail-closed(不返水、打码 0%)。
//
// ⚠️ **不许在这里加任何兜底/默认分支。** 这条不是风格偏好:旧模型的默认层
//    「留空 = 100%」在 2026-07-25 误配过一次,而它的失败形态是**看起来一切正常、
//    钱按错的档发出去**。零行是一个**可见**的状态(生效值总览标红),默认行不是。
//    守卫钉着两件事:返回的行必须是入参数组里的那一个对象(引用相等,伪造的默认行
//    过不了),以及不匹配时必须返回 null。
//
// ⚠️ **这个文件不许 import `gameCategories.ts` / `games.ts` / `prisma`。**
//    它收的是**已经查好的输入**,查库归 `venues.ts`。理由有两条,分清楚:
//    ① **今天在承重的那条**:那几个模块的引用链上有 `prisma`,拉进来这一层就不再是纯的 ——
//       断言要连着数据库跑,慢、不确定、还要造夹具,而纯层的全部价值就是"喂数据形状跑一遍"。
//    ② **今天不成立、但别让它回来的那条**:npm 上真的 `server-only` 包 main 会无条件抛错,
//       import 链上有它的测试文件**整个在 import 阶段中止**、一条断言都不跑(2026-08-05 实撞 14 个)。
//       本仓库现在把它 vendor 成了空实现(`package.json` 的 `file:vendor/server-only`,已跟踪进仓库,
//       所以干净检出也是空实现)—— **这条危险目前是消掉的,不是还在**。
//       换回真包的那天它会整批复活,所以下面那条闭包守卫仍然留着。
import { isLotteryMeteringCode } from './lotteryCodes';

/** 成员规则。**这是 `RebateVenue.rule` 的取值集合的唯一事实源**(schema 里是 String 列)。 */
export const VENUE_RULES = ['games', 'subcat', 'game', 'vendor'] as const;
export type VenueRule = (typeof VENUE_RULES)[number];

/**
 * **运营可以手工建的规则**(2026-09-08 PRD D-9)。`game` 与 `vendor` 是系统自动维护的 ——
 * 接口层的 zod 必须用这一份,不能直接用 `VENUE_RULES`,否则加一档自动规则就等于
 * 顺手给运营开了「手工建自动行」的口子(而那种行下一轮同步会与自动行撞车)。
 */
export const MANUAL_VENUE_RULES = ['games', 'subcat', 'vendor'] as const;
export type ManualVenueRule = (typeof MANUAL_VENUE_RULES)[number];

/**
 * **优先级**:`games` > `subcat` > **`game`** > `vendor`(2026-09-08 PRD D-2)。
 * 写成一个数组而不是四个 if,是为了让「优先级」这件事只有一处可改 ——
 * 各写一遍的形态是解析按一套、后台"归属原因"显示按另一套,两处代码单看都对。
 *
 * ⚠️ **它不再等于 `VENUE_RULES` 的声明顺序**(2026-09-08 之前两者是同一个数组)。
 * `game`(单游戏自动行)夹在中间是两条约束同时压出来的:
 *  · **低于 `games`/`subcat`** —— PRD 3b:运营手工建的行仍要能盖过它;
 *  · **高于 `vendor`** —— 否则第三方那档会先命中,单游戏行永远收不到游戏。
 * 两条都写在这里,是因为把它挪到任一端都**不会报错**,只会静默改变谁收谁。
 */
export const VENUE_RULE_PRIORITY: readonly VenueRule[] = ['games', 'subcat', 'game', 'vendor'];

/** 自研与六合彩没有厂商,用伪厂商键占位(PRD §3.2)。 */
export const INHOUSE_VENDOR = 'inhouse';

export function isVenueRule(v: string): v is VenueRule {
  return (VENUE_RULES as readonly string[]).includes(v);
}

/** 场馆行(服务层从库里读出来喂进来的形状;`gameCodes` 只有 `games` 行才有)。 */
export interface VenueRow {
  key: string;
  categoryKey: string;
  rule: VenueRule;
  vendorKey?: string | null;
  subCategoryId?: string | null;
  gameCodes?: readonly string[];
  /** `game` 规则专用:那一款游戏的目录码(六合彩存归并后的彩种码)。 */
  gameCode?: string | null;
  enabled: boolean;
}

/** 一款游戏**已经解析好**的归属事实(谁来解析见 `venues.ts`)。 */
export interface GameVenueFacts {
  gameCode: string;
  /** 一级类别的稳定 key。**租户私有分类没有 key** → undefined → 落不到任何行。 */
  categoryKey?: string;
  /** `ProviderGame.vendorCode ?? provider`;自研/六合彩 = `inhouse`。 */
  vendorKey?: string;
  /** 该游戏所属自建二级的 id(**原始成员关系,未过滤**)。 */
  subCategoryId?: string;
  /** 上面那个自建二级**此刻**挂在哪个一级下(key)。见 `subcatUsable` 的注释。 */
  subCategoryParentKey?: string;
}

/**
 * 六合彩各玩法归并成彩种码:`hk6:tema` / `hk6:zhengma` → `hk6`(PRD §3.2 审查 #9)。
 * 场馆行上只出现「六合彩」,不逐玩法列 —— 逐玩法列的话运营要为特码、正码各配一次费率,
 * 而它们是同一门生意。
 *
 * 归并判定复用 `lotteryCodes.isLotteryMeteringCode`(与分类解析同一份)。
 * **不许在这里另写一个 `indexOf(':')`** —— 两份判定必漂,漂了之后
 * 「玩家在返水页看到的行」与「计提真正落的桶」会对不上,两处代码单看都对。
 */
export function venueGameKey(gameCode: string): string {
  return isLotteryMeteringCode(gameCode) ? gameCode.slice(0, gameCode.indexOf(':')) : gameCode;
}

/** 厂商键:三方取对方的厂牌,自研/六合彩用伪厂商。与展示维度同源(`vendorCode ?? provider`)。 */
export function vendorKeyOf(kind: 'inhouse' | 'provider', providerVendor?: string | null): string | undefined {
  if (kind === 'inhouse') return INHOUSE_VENDOR;
  return providerVendor ?? undefined;
}

/**
 * **二级只在它挂着的那个一级下才生效**(2026-08-29 修,原判据在 `gameCategories.gamePlaneKeys`)。
 *
 * 成员关系是存下来的,而一级可以事后改:骰子从「彩票 · 测试彩票」被移到「原创」之后,
 * 那条成员行还在,于是它人在原创厅、返水却按测试彩票那档算 —— 错价、且零报错。
 * 判定必须和显示侧是同一条,否则后台预览的费率就不是玩家真拿到的。
 */
function subcatUsable(f: GameVenueFacts): boolean {
  return !!f.subCategoryId && !!f.subCategoryParentKey && f.subCategoryParentKey === f.categoryKey;
}

/** 一行场馆匹不匹配这款游戏(**不含**优先级与启用判定,那两件事在 `venueOf` 里)。 */
function rowMatches(row: VenueRow, f: GameVenueFacts, mergedCode: string): boolean {
  // 一行只属于一个一级:游戏的一级对不上,这一行就与它无关(规则三种都要过这一关)。
  if (row.categoryKey !== f.categoryKey) return false;
  switch (row.rule) {
    case 'games':
      return (row.gameCodes ?? []).some((c) => venueGameKey(c) === mergedCode);
    case 'subcat':
      return subcatUsable(f) && row.subCategoryId === f.subCategoryId;
    case 'game':
      // 六合彩各玩法(`hk6:tema`)归并后比 —— 归并口径单源 `venueGameKey`,
      // **不许在这里另写一个 `indexOf(':')`**(两份判定必漂,漂了之后玩家在返水页
      // 看到的行与计提真正落的桶会对不上,而两处代码单看都对)。
      return !!row.gameCode && venueGameKey(row.gameCode) === mergedCode;
    case 'vendor':
      return !!f.vendorKey && row.vendorKey === f.vendorKey;
  }
}

/**
 * 这款游戏落哪一行场馆 —— **恰好一行,或零行**。零行 = 未归属(fail-closed)。
 *
 * 禁用的行按未归属处理(PRD §3.2「禁用」):行上的费率与历史计提保留,但不再收新游戏。
 *
 * 同一规则内不会有两行同时命中 —— 那是数据库唯一约束的事
 * (`(tenantId, vendorKey, categoryKey)` / `(tenantId, subCategoryId)` / `(tenantId, gameCode)`)。
 * 万一库里真出现了两行(裸 SQL、修数据脚本),这里**按 key 取字典序最小的那一行**,
 * 为的是同一份数据每次算出同一个答案 —— 这不是兜底,是**去随机性**:
 * 「取到哪个看运气」正是自建二级当年那条冗余唯一约束要消灭的形态。
 */
export function venueOf(rows: readonly VenueRow[], facts: GameVenueFacts): VenueRow | null {
  if (!facts.categoryKey) return null; // 解析不出一级 = 未归属(租户私有分类没有稳定 key)
  const merged = venueGameKey(facts.gameCode);
  for (const rule of VENUE_RULE_PRIORITY) {
    let hit: VenueRow | null = null;
    for (const row of rows) {
      if (!row.enabled || row.rule !== rule) continue;
      if (!rowMatches(row, facts, merged)) continue;
      if (!hit || row.key < hit.key) hit = row;
    }
    if (hit) return hit;
  }
  return null;
}

// ── 建行/改行时的校验 ───────────────────────────────────────────────────────

export type VenueConflictReason = 'vendor_taken' | 'subcat_taken' | 'game_taken' | 'key_taken' | 'gamerow_taken';

export interface VenueConflict {
  reason: VenueConflictReason;
  /** 已经占着这个位置的那一行的 key —— 拒绝文案要说得出「被谁占了」,否则运营无从下手。 */
  conflictKey: string;
  /** `game_taken` 时是被占的那个游戏码。 */
  gameCode?: string;
}

/** 建行/改行的草稿(`id` 为空 = 新建;非空 = 改这一行,比较时跳过它自己)。 */
export interface VenueDraft {
  key: string;
  categoryKey: string;
  rule: VenueRule;
  vendorKey?: string | null;
  subCategoryId?: string | null;
  gameCodes?: readonly string[];
  gameCode?: string | null;
}

/**
 * 三条重叠拒绝(PRD §3.2)。**应用层与数据库各一道**:
 * 这里负责说人话(「PP 在电子下已经有一行了」),唯一约束负责在绕过这里时仍然挡住。
 *
 * ⚠️ **`enabled=false` 的行照样占位**:禁用是「这批游戏暂时摘出经济规则」,不是把位子让出来。
 * 让位的话,禁用一行再建一行同厂商的,重新启用第一行时两行同时命中 —— 而唯一约束会先炸。
 */
export function venueOverlap(rows: readonly VenueRow[], draft: VenueDraft, selfKey?: string): VenueConflict | null {
  const others = rows.filter((r) => r.key !== selfKey);
  if (others.some((r) => r.key === draft.key)) return { reason: 'key_taken', conflictKey: draft.key };

  if (draft.rule === 'vendor') {
    const dup = others.find(
      (r) => r.rule === 'vendor' && r.vendorKey === draft.vendorKey && r.categoryKey === draft.categoryKey,
    );
    if (dup) return { reason: 'vendor_taken', conflictKey: dup.key };
  }
  if (draft.rule === 'subcat') {
    const dup = others.find((r) => r.rule === 'subcat' && r.subCategoryId === draft.subCategoryId);
    if (dup) return { reason: 'subcat_taken', conflictKey: dup.key };
  }
  if (draft.rule === 'game') {
    // 同一款游戏只能有一行 `game`(数据库 `@@unique([tenantId, gameCode])` 兜底,
    // 这里负责说人话)。**与手工 `games` 行不冲突** —— 那是 PRD 3b 要的并存。
    const want = draft.gameCode ? venueGameKey(draft.gameCode) : null;
    const dup = want && others.find((r) => r.rule === 'game' && r.gameCode && venueGameKey(r.gameCode) === want);
    if (dup) return { reason: 'gamerow_taken', conflictKey: dup.key, gameCode: want };
  }
  if (draft.rule === 'games') {
    const wanted = new Set((draft.gameCodes ?? []).map(venueGameKey));
    for (const r of others) {
      if (r.rule !== 'games') continue;
      for (const c of r.gameCodes ?? []) {
        const k = venueGameKey(c);
        if (wanted.has(k)) return { reason: 'game_taken', conflictKey: r.key, gameCode: k };
      }
    }
  }
  return null;
}

/**
 * `games` 行所列游戏必须同属一个一级(PRD §4「一行一个一级」),否则拒绝保存。
 * 返回**跨到了哪几个一级**(长度 ≤1 就是合法);同时把「解析不出一级」的游戏算作一个跨项,
 * 因为一行的 `categoryKey` 是必填的 —— 收一个归不出一级的游戏进来,这一行就说不清自己属于哪。
 *
 * @param categoryKeys 与所列游戏一一对应的一级 key(解析不出的传 undefined)。
 */
export function gamesRowCategories(categoryKeys: readonly (string | undefined)[]): (string | undefined)[] {
  const seen: (string | undefined)[] = [];
  for (const k of categoryKeys) if (!seen.includes(k)) seen.push(k);
  return seen;
}
