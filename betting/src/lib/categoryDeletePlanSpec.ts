// 删一级分类 / 删自建二级时,**场馆行与配置怎么处理**的判定口径(纯层:无 IO、无 `server-only`)。
// PRD `docs/prd/2026-09-14-category-delete-venue-cleanup.md` §3.2–§3.6。
//
// ── 分工 ──────────────────────────────────────────────────────────────────
// 本文件只收**已经查好**的输入(场馆行 / 每款游戏删前删后的归属事实 / 租户配置 / 活动规则),
// 回答一件事:这次删除对这个租户意味着什么。查库、锁、写库、算指纹哈希归 `categoryDelete.ts`。
// 预演与执行**调的是同一个函数**:预演给运营看,执行在锁内重算一遍再比指纹 ——
// 两份判定的形态是「运营确认的清单」与「真正执行的动作」对不上,而两处代码单看都对。
//
// ── 判定(与 PRD §3.2 那张表逐行对应)──────────────────────────────────────
//   自动 `vendor` 行(一级 = 被删分类)        → 删
//   `subcat` 行(二级被删,或挂在被删一级下)   → 删(§3.6,推翻旧 PRD 审查 #8)
//   `game` 行(单游戏自动行)                  → 一级对齐到游戏回落后的一级
//   手工 `vendor` 行 · `games` 行(一级 = 被删分类)→ **拒绝**(手工行是运营的产品决定)
//   活动规则条件引用被删分类 / 将被删场馆       → **拒绝**(§3.5:`≠ X` 会对所有人成立)
//
// 游戏回落后若 (厂商, 一级) 还没有自动行,当场建(§3.2)—— 不建的形态是那批游戏
// 最长 24 小时未归属(不返水、打码 0%),零报错。
//
// ── 价格一律喂现役读侧那几个函数 ─────────────────────────────────────────────
// 返水 `rebateEffectiveFor`、打码 `wagerEffectiveFor`、系数 `coefBpsOf`,与生效值总览同源。
// 这里不自己算任何一格。

import { venueOf, venueGameKey, type VenueRow, type GameVenueFacts, type VenueRule } from './venueSpec';
import { planAutoVenues, autoVenueKey, autoVenueName } from './autoVenueSpec';
import {
  rebateEffectiveFor, wagerEffectiveFor, type RebateEffective, type WagerEffective,
} from './venueOverviewSpec';
import { rebateBlockOf } from './rebateVenueSpec';
import { wagerScopeV2Of } from './wagerVenueSpec';
import { turnoverCoefOf, coefBpsOf } from './turnoverCoef';
import { venueKeyedEntries } from './venueKeyedConfig';

/** 场馆行(库里读出来的全部行,含禁用的)。 */
export interface PlanVenueRow extends VenueRow {
  id: string;
  name: string;
  autoManaged: boolean;
  sortOrder: number;
}

/** 一款游戏删前 / 删后的归属事实(删后 = 按「这个分类或二级已经不在」重新解析)。 */
export interface PlanGame {
  code: string;
  name: string;
  kind: 'inhouse' | 'provider';
  before: GameVenueFacts;
  after: GameVenueFacts;
}

export interface PlanPromoRule {
  id: string;
  name: string;
  status: string;
  /** `PromoRule.spec.conditions` 原样(形状不可信,本文件自己防御)。 */
  conditions: unknown;
}

export type DeleteTarget =
  /** 删一级:`subCategoryIds` = 挂在它下面、会被级联删掉的二级。 */
  | { kind: 'category'; categoryKey: string; subCategoryIds: readonly string[] }
  | { kind: 'subcategory'; subCategoryIds: readonly string[] };

export interface TenantPlanInput {
  tenantId: string;
  tenantLabel: string;
  target: DeleteTarget;
  venues: readonly PlanVenueRow[];
  games: readonly PlanGame[];
  /** 租户配置(`Tenant.config`)原样。 */
  config: unknown;
  /** VIP 等级轴(`vipConfig.getVipTiers`),与返水规则页同源。 */
  levels: readonly number[];
  promoRules: readonly PlanPromoRule[];
  /** 厂商键 → 可读名。与目录同步建行同一来源(`ProviderGame.vendorName`),给回落行起名。 */
  vendorLabels: ReadonlyMap<string, string>;
  /** 一级 key → 可读名(**含被删的那个**)。清单里标明每行场馆属于哪个一级 —— 自动行只写厂商名(2026-09-11),
   *  同一厂商在两个一级下的行同名,不标的话运营看到的是「JILI → JILI」;回落行起名也用它。 */
  categoryLabels: ReadonlyMap<string, string>;
}

export type PlanRefusal =
  | { kind: 'manual_row'; venueKey: string; venueName: string; rule: VenueRule }
  | {
      kind: 'promo_rule'; ruleId: string; ruleName: string; status: string;
      field: 'event.category' | 'event.venue'; matched: string;
    };

export interface PlanPrice {
  rebate: RebateEffective;
  wager: WagerEffective;
  /** 有效投注系数(万分比)。 */
  coefBps: number;
}

export interface PlanMove {
  gameCode: string;
  gameName: string;
  from: { key: string; name: string; categoryLabel: string } | null;
  /** `created` = 这一行是本次删除当场建的回落行(没有任何费率配置)。 */
  to: { key: string; name: string; categoryLabel: string; created: boolean } | null;
  before: PlanPrice;
  after: PlanPrice;
  priceChanged: boolean;
}

export interface TenantPlan {
  tenantId: string;
  tenantLabel: string;
  deleteRows: Array<{ id: string; key: string; name: string; rule: VenueRule; categoryLabel: string }>;
  realignRows: Array<{ id: string; key: string; name: string; from: string; to: string }>;
  createRows: Array<{ key: string; name: string; vendorKey: string; categoryKey: string; categoryLabel: string; sortOrder: number }>;
  configKeys: Array<{ path: string; venueKey: string }>;
  /** 只列**场馆换了**的游戏;场馆没换的不在这里。 */
  moves: PlanMove[];
  refusals: PlanRefusal[];
}

const factsDiffer = (a: GameVenueFacts, b: GameVenueFacts) =>
  a.categoryKey !== b.categoryKey || a.subCategoryId !== b.subCategoryId
  || a.subCategoryParentKey !== b.subCategoryParentKey || a.vendorKey !== b.vendorKey;

const byKey = <T extends { key: string }>(a: T, b: T) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/** 条件取值里的字符串(单值或数组)。形状不认识的一律视为没有。 */
function conditionStrings(value: unknown): string[] {
  const vs = Array.isArray(value) ? value : [value];
  return vs.filter((v): v is string => typeof v === 'string');
}

/**
 * 活动规则里**哪些条件**引用了被删分类 / 将被删的场馆。
 *
 * 只看条件的**字段取值**(`event.category` / `event.venue`),不按规则 JSON 全文匹配 ——
 * 活动名、描述里恰好出现同样的字样不算引用(PRD §3.5)。比较符不分 `eq` / `in` / `ne`:
 * 前两者删后永远不满足(活动静默不发),`ne` 删后对能归到场馆的游戏恒成立(活动发给原本排除的人),
 * 三种都是「删了就变义」。
 */
export function promoRuleRefusals(
  rules: readonly PlanPromoRule[],
  categoryKey: string | null,
  goneVenueKeys: ReadonlySet<string>,
): PlanRefusal[] {
  const out: PlanRefusal[] = [];
  for (const r of rules) {
    // **已结束的规则不挡**(2026-09-14 实机收口时查出,PRD §3.5 勘误):ENDED 是终态,改不了
    // (`promoRuleAdmin.ts` 「ENDED 是终态」· 修改被拒)—— 让它挡的话「请先改活动」这条路走不通,
    // 那个分类就永远删不掉;而已结束的规则不再匹配任何事件,放行删除没有发错钱的风险。
    if (r.status === 'ENDED') continue;
    const conds = Array.isArray(r.conditions) ? r.conditions : [];
    for (const c of conds) {
      if (!c || typeof c !== 'object') continue;
      const { field, value } = c as { field?: unknown; value?: unknown };
      for (const s of conditionStrings(value)) {
        if (field === 'event.category' && categoryKey !== null && s === categoryKey) {
          out.push({ kind: 'promo_rule', ruleId: r.id, ruleName: r.name, status: r.status, field, matched: s });
        } else if (field === 'event.venue' && goneVenueKeys.has(s)) {
          out.push({ kind: 'promo_rule', ruleId: r.id, ruleName: r.name, status: r.status, field, matched: s });
        }
      }
    }
  }
  return out;
}

/** 一个租户的删除计划。预演与执行都调它。 */
export function planVenueCleanup(input: TenantPlanInput): TenantPlan {
  const { target } = input;
  const catKey = target.kind === 'category' ? target.categoryKey : null;
  const subIds = new Set(target.subCategoryIds);
  const labelOf = (categoryKey: string) => input.categoryLabels.get(categoryKey) ?? categoryKey;

  // ① 名下的行:删 / 拒绝
  const deleteRows: TenantPlan['deleteRows'] = [];
  const refusals: PlanRefusal[] = [];
  for (const r of input.venues) {
    const underCat = catKey !== null && r.categoryKey === catKey;
    if (r.rule === 'subcat' && ((r.subCategoryId && subIds.has(r.subCategoryId)) || underCat)) {
      deleteRows.push({ id: r.id, key: r.key, name: r.name, rule: r.rule, categoryLabel: labelOf(r.categoryKey) });
      continue;
    }
    if (!underCat) continue;
    if (r.rule === 'vendor' && r.autoManaged) {
      deleteRows.push({ id: r.id, key: r.key, name: r.name, rule: r.rule, categoryLabel: labelOf(r.categoryKey) });
    } else if (r.rule === 'vendor' || r.rule === 'games') {
      refusals.push({ kind: 'manual_row', venueKey: r.key, venueName: r.name, rule: r.rule });
    }
    // `game` 行不在这里处理 —— 它属于那一款游戏,下面对齐。
  }
  deleteRows.sort(byKey);
  const deletedIds = new Set(deleteRows.map((r) => r.id));
  const goneKeys = new Set(deleteRows.map((r) => r.key));

  // ② 单游戏行:一级对齐到游戏回落后的一级
  const beforeOf = new Map(input.games.map((g) => [venueGameKey(g.code), g.before]));
  const afterOf = new Map(input.games.map((g) => [venueGameKey(g.code), g.after]));
  const realignRows: TenantPlan['realignRows'] = [];
  for (const r of input.venues) {
    if (r.rule !== 'game' || !r.gameCode || deletedIds.has(r.id)) continue;
    const k = venueGameKey(r.gameCode);
    const want = afterOf.get(k)?.categoryKey;
    const prev = beforeOf.get(k)?.categoryKey;
    // 只对齐**因这次删除而变**的(或一级正是被删分类的);别的过期行归目录同步与改分类那两条路。
    if (want && want !== r.categoryKey && (r.categoryKey === catKey || prev !== want)) {
      realignRows.push({ id: r.id, key: r.key, name: r.name, from: r.categoryKey, to: want });
    }
  }
  realignRows.sort(byKey);
  const realignTo = new Map(realignRows.map((x) => [x.id, x.to]));
  const kept: PlanVenueRow[] = input.venues
    .filter((r) => !deletedIds.has(r.id))
    .map((r) => (realignTo.has(r.id) ? { ...r, categoryKey: realignTo.get(r.id)! } : r));

  // ③ 回落需要的自动厂商行(与目录同步同一个 `planAutoVenues`)。
  // **只给「因这次删除而失去归属」的三方游戏建**:一级变了的,或原来就落在被删那一行上的。
  // 只看「归属事实变没变」是不够的 —— 平台删平台级二级时,**每个租户**里那批游戏的二级成员事实都变了,
  // 于是一个压根没给那个二级建过场馆行、也还没同步出厂商行的租户,会被顺手补上厂商行。
  // 那是目录同步的事,不是这次删除造成的,不该出现在运营确认的清单里。
  const changed = input.games.filter((g) => {
    if (g.kind !== 'provider' || !factsDiffer(g.before, g.after)) return false;
    if (g.before.categoryKey !== g.after.categoryKey) return true;
    const b = venueOf(input.venues, g.before);
    return !!b && goneKeys.has(b.key);
  });
  const missing = planAutoVenues(
    changed.map((g) => ({ gameCode: g.code, categoryKey: g.after.categoryKey, vendorKey: g.after.vendorKey })),
    kept,
  ).missing;
  let sortOrder = input.venues.reduce((m, r) => Math.max(m, r.sortOrder), 0);
  const createRows: TenantPlan['createRows'] = missing.map((p) => ({
    key: autoVenueKey(p.vendorKey, p.categoryKey),
    name: autoVenueName({
      vendorLabel: input.vendorLabels.get(p.vendorKey) ?? p.vendorKey,
      categoryLabel: input.categoryLabels.get(p.categoryKey) ?? p.categoryKey,
    }),
    vendorKey: p.vendorKey,
    categoryKey: p.categoryKey,
    categoryLabel: labelOf(p.categoryKey),
    sortOrder: (sortOrder += 10),
  }));
  const createdKeys = new Set(createRows.map((r) => r.key));
  const afterRows: PlanVenueRow[] = [
    ...kept,
    ...createRows.map((c) => ({
      id: '', key: c.key, name: c.name, categoryKey: c.categoryKey, rule: 'vendor' as const,
      vendorKey: c.vendorKey, subCategoryId: null, gameCodes: [], gameCode: null,
      enabled: true, autoManaged: true, sortOrder: c.sortOrder,
    })),
  ];

  // ④ 每款游戏换没换场馆、价怎么变(价格读侧与生效值总览同源)
  const block = rebateBlockOf(input.config);
  const scope = wagerScopeV2Of(input.config);
  const coef = turnoverCoefOf(input.config);
  const priceOf = (gameCode: string, venueKey: string | null): PlanPrice => ({
    rebate: rebateEffectiveFor({ block, gameCode, venueKey, levels: input.levels }),
    wager: wagerEffectiveFor({ scope, gameCode, venueKey }),
    coefBps: coefBpsOf(coef, gameCode, { venueKey }),
  });
  const nameOf = new Map<string, string>([...input.venues, ...afterRows].map((r) => [r.key, r.name]));
  const moves: PlanMove[] = [];
  for (const g of input.games) {
    const b = venueOf(input.venues, g.before);
    const a = venueOf(afterRows, g.after);
    const bKey = b?.key ?? null;
    const aKey = a?.key ?? null;
    if (bKey === aKey) continue;
    const before = priceOf(g.code, bKey);
    const after = priceOf(g.code, aKey);
    moves.push({
      gameCode: g.code,
      gameName: g.name,
      from: b ? { key: b.key, name: nameOf.get(b.key) ?? b.key, categoryLabel: labelOf(b.categoryKey) } : null,
      to: a ? { key: a.key, name: nameOf.get(a.key) ?? a.key, categoryLabel: labelOf(a.categoryKey), created: createdKeys.has(a.key) } : null,
      before,
      after,
      priceChanged: JSON.stringify(before) !== JSON.stringify(after),
    });
  }
  moves.sort((x, y) => (x.gameCode < y.gameCode ? -1 : x.gameCode > y.gameCode ? 1 : 0));

  // ⑤ 配置键 ⑥ 活动引用
  const configKeys = venueKeyedEntries(input.config)
    .filter((e) => goneKeys.has(e.venueKey))
    // 推广比例按**大类**记的那一行(PRD 2026-09-17-referral-turnover-commission §3.1):删一级分类时一起清。
    // `venueKey` 这一格填的是大类 key —— 执行方按 `path` 前缀认它,不拿它去匹配场馆。
    .concat(catKey !== null && referralCategoryRateKeys(input.config).includes(catKey)
      ? [{ path: `${REFERRAL_CATEGORY_RATE_PATH}.${catKey}`, venueKey: catKey }]
      : [])
    .sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
  refusals.push(...promoRuleRefusals(input.promoRules, catKey, goneKeys));

  return {
    tenantId: input.tenantId, tenantLabel: input.tenantLabel,
    deleteRows, realignRows, createRows, configKeys, moves, refusals,
  };
}

/** 推广比例里按大类记的那一块(删一级分类时要清的配置路径)。 */
export const REFERRAL_CATEGORY_RATE_PATH = 'loyalty.referralRateByCategory';
export function referralCategoryRateKeys(config: unknown): string[] {
  const loyalty = (config as { loyalty?: { referralRateByCategory?: unknown } } | null)?.loyalty;
  const m = loyalty?.referralRateByCategory;
  return m && typeof m === 'object' && !Array.isArray(m) ? Object.keys(m) : [];
}

/**
 * 计划指纹的**原文**(哈希由服务层算 —— 本文件不引 `node:crypto`)。
 *
 * 收进来的是「运营确认的那份清单」里每一项会影响结果的东西:删 / 对齐的行、配置键、
 * 每款游戏的去向与前后价、拒绝项。同一份输入恒得同一串;任何一项变了串就变。
 * 名字(场馆名、游戏名、租户名)**不进指纹** —— 改个名不该让运营的确认失效。
 *
 * **「要新建哪几行」不进指纹**(PRD §4「回落行被并发的目录同步抢先建出:删除照常成功」)。
 * 抢先建出的那一行若同样没定价,游戏去向与前后价逐位相同,运营确认的东西一点没变,拒绝他没有道理;
 * 若那一行已经被人定了价,`m`(每款游戏的前后价)会变,指纹照样拦住。
 */
export function planDigestSource(plans: readonly TenantPlan[]): string {
  const sortStr = (xs: string[]) => [...xs].sort();
  return JSON.stringify(
    [...plans]
      .sort((a, b) => (a.tenantId < b.tenantId ? -1 : a.tenantId > b.tenantId ? 1 : 0))
      .map((p) => ({
        t: p.tenantId,
        d: sortStr(p.deleteRows.map((r) => r.key)),
        r: sortStr(p.realignRows.map((x) => `${x.key}>${x.to}`)),
        k: sortStr(p.configKeys.map((x) => x.path)),
        m: sortStr(p.moves.map((m) => JSON.stringify([m.gameCode, m.from?.key ?? null, m.to?.key ?? null, m.before, m.after]))),
        x: sortStr(p.refusals.map((x) => JSON.stringify(
          x.kind === 'manual_row' ? [x.kind, x.venueKey] : [x.kind, x.ruleId, x.field, x.matched],
        ))),
      })),
  );
}
