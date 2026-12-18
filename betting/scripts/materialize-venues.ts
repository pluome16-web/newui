// 存量费率与打码贡献**一次性物化进场馆网格** + 对照报告(战役 T06 返水 / T11 打码)。
// PRD `docs/prd/2026-09-07-rebate-venue-split.md` §3.8 / §4 / §7。
//
// ── 为什么必须先跑这个再切换 ────────────────────────────────────────────────
// T04 已经把返水**读侧**改成读场馆表(`rebate.matrix[场馆key][等级]`),而存量租户的
// 场馆表里**还没有费率**,`vip.tiers[].dailyRebateCapCents` 也还没搬到 `rebate.dailyCapByLevel`。
// 不跑这个脚本就部署新读侧,形态是:配过返水的租户**一分不发**(没有价目 → 不计提),
// 日封顶回落到平台默认表 —— 两件事都不报错、后台每一页都正常。
//
// ── 这个脚本真正的产出是**报告**,不是「跑通了」──────────────────────────────
// PRD §7 定了一道硬闸:**返水与日封顶的差异必须为零**才允许部署新读侧;
// 打码差异只许出现在 D-12 点名的那几处(⚠️ 那几处已随目录变更失效,见战役勘误 E-7)。所以它默认是 **dry-run**:
// 先出报告给 PO 逐条看,确认后才 `--apply`。
//
//   npx tsx scripts/materialize-venues.ts                  # 只看,不写
//   npx tsx scripts/materialize-venues.ts --apply          # 写
//   npx tsx scripts/materialize-venues.ts --tenant test1   # 只看一个租户
//   npx tsx scripts/materialize-venues.ts --out <path.md>  # 报告落到哪
//   npx tsx scripts/materialize-venues.ts --csv <path.csv> # 逐款全量明细(默认不写)
//
// ── 三条实现口径 ──────────────────────────────────────────────────────────
// ① **新值不是「我算的」,是真读侧算的**:新费率经 `rebateVenueSpec.venueRateConfig`
//    +`rebate.rebateRateBps` 取出,与 `rebateAccrual` 同一批函数;日封顶经
//    `rebateVenueSpec.dailyCapCentsFor`。另写一份"报告用"的解析等于制造第二事实源,
//    而漂了之后报告会说"逐位相同"而计提按另一套算 —— 那道硬闸就成了一句永远为真的话。
// ② **覆盖目录里每一款游戏**,不是只比"配过费率的那些"(PRD 审查 #3):
//    漏掉的那批正是「从默认层定价变成不返水」的那一批,而它们在旧模型里一个字都没配过。
// ③ **可重跑**:已物化的不重复写,第二次是空操作(改动计数为 0)。
//
// ── 打码贡献这一列(T11 起是真写入,不再是预演)──────────────────────────────
// 各层的 `wagerBps` 解析后写进场馆行的 `wager.byVenue`;逐游戏覆盖按 PRD §3.8 第 3 条
// 分流:**0 → 打码排除名单**,**非 0 → 只进报告**(新模型没有「逐游戏的打码比例」这一维)。
// 🔴 **只写例外**:等于 100% 的行不落库(取值口径是「缺 key = 100%」)——
// 判定在 `venueMaterializeSpec.wagerByVenueFrom`,别在这里手写 `byVenue[k] = v`。
//
// ⚠️ **「打码差异 0」不等于「不用做」**:差异为 0 说的是「搬过去之后每款游戏的贡献不变」,
// 那正是切换要的;而**不搬**的后果是老配置里非满额的那几档全部跳回 100%
// (E2E 实测:一个五层配置的租户不写入 = 2231 款游戏的打码贡献当场变样)。
//
// ⚠️ **不写「显式 0」**(与 PRD D-11 c 字面有出入,已在报告里显眼交代,由 PO 拍板)。
//    D-11(c) 写着自动行「返水各等级显式 0」,而 §4 同时要求那 5 个没配过返水的租户
//    「与切换前逐位相同」。两者在这一点上打架:写了显式 0 之后 `venueRateConfig` 不再
//    返回 null,于是**每一笔注都会建一行返水 0 的计提行**(日结那条路 `grant=0` 照样
//    `rebateSettlement.create`),玩家的「今日已打」凭空出现、库里多一条热路径 ——
//    而今天这些租户一行都不建。零回归是硬闸,所以本脚本**只给旧模型真的定过价的场馆写价**,
//    没定过的保持"不在价目表里"(= 不计提,fail-closed,与今天逐位相同)。
import { prisma } from '../src/lib/prisma';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { catalogMeta } from '../src/lib/games';
import { gamePlaneKeys } from '../src/lib/gameCategories';
import { rebateSource, effectiveKnob, rebateKeysOf, type PlaneKeys, type RebateConfig } from '../src/lib/gamePlane';
import { ensureAutoVenues, listVenues, createVenue, VenueError, type VenueRecord } from '../src/lib/venues';
import { attributeGame, factsFromPlaneKeys } from '../src/lib/venueOverviewSpec';
import { planAutoVenues, autoVenueKey, autoVenueName } from '../src/lib/autoVenueSpec';
import { vendorKeyOf, type VenueRow } from '../src/lib/venueSpec';
import { rebateBlockOf, venueRateConfig, dailyCapCentsFor, type RebateBlock } from '../src/lib/rebateVenueSpec';
import { wagerBlockOf, wagerScopeV2Of, resolveWagerBpsV2, WAGER_FULL_BPS, type WagerBlock } from '../src/lib/wagerVenueSpec';
import { getVipTiers } from '../src/lib/vipConfig';
import { updateTenantConfig } from '../src/lib/tenant';
import { turnoverCoefOf, coefIsEmpty, COEF_FULL_BPS, type TurnoverCoefMap } from '../src/lib/turnoverCoef';
import {
  rebateSignature, pickVenuePrice, chooseGlobalPricing, classifyOverride, compareGame,
  venueWagerMajority, wagerByVenueFrom, wagerOverrideDestination,
  type RebateCfgLike, type GameDiff,
} from './venueMaterializeSpec';

const argOf = (name: string): string | undefined => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const ONLY_TENANT = argOf('--tenant');
const CSV_PATH = argOf('--csv');
const APPLY = process.argv.includes('--apply');

/** 参考注额:报告里「这一笔注返多少」用它。选 $100 是因为多数费率在它上面能显出分差。 */
const REF_BET = 10_000n;
/** 阶梯定价的探针打码额 —— 逐档各比一次,只比一个数会漏掉「档位边界挪了」。 */
const TIER_PROBES: bigint[] = [0n, 1_000n, 10_000n, 100_000n, 1_000_000n, 10_000_000n];

export interface GameRow {
  code: string; name: string; kind: string; published: boolean;
  keys: PlaneKeys | undefined;
  oldCfg: RebateConfig | null;
  /** 这一款该按哪份价参与「这一行场馆叫什么价」的表决。
   *  **转成系数的那些要用它继承到的那份**,不是它自己的 —— 用自己的会把它的降价
   *  顶成整行的价,而降价已经由系数表达了(表现是同一行里的别人被静默降价)。 */
  priceCfg: RebateConfig | null;
  oldBucket: string;
  oldWagerBps: number;
  /** 旧模型里这个打码值是**哪一层**定的。`'game'` = 逐游戏覆盖(PRD §3.8 单独处理)。 */
  oldWagerFrom: 'game' | 'subcat' | 'vendor' | 'group' | 'default' | 'fallback';
  /** 这一款该拿哪个值去为**整行场馆**的打码价表决 —— 见 `venueWagerMajority` 的注释:
   *  有逐游戏覆盖的,投的是**去掉自己那一格之后继承到的值**,不是自己那一格。 */
  wagerVoteBps: number;
  venueKey: string | null;
  venueName: string | null;
  unassignedReason: string | null;
  newCfg: RebateCfgLike | null;
  newCoefBps: number;
  newWagerBps: number;
  diff: GameDiff | null;
}

interface SplitRow { oldBucket: string; pricing: string; venues: { key: string; name: string; n: number }[]; games: number }

export interface TenantReport {
  slug: string;
  games: number;
  published: number;
  levels: number[];
  pricing: 'matrix' | 'tiered';
  pricingMinority: string[];
  autoVenuesMissing: number;
  createdRows: { key: string; why: string }[];
  rebateSame: number;
  rebateDiff: GameRow[];
  wagerSame: number;
  wagerDiff: GameRow[];
  /** 逐行场馆的打码价(**全部行都列**,报告要能看出哪些是例外、哪些留空 = 100%)。 */
  wagerPriced: { key: string; name: string; members: number; bps: number; unanimous: boolean }[];
  /** 真正落库的 `wager.byVenue` —— 🔴 只含 ≠100% 的键。 */
  wagerWritten: Record<string, number>;
  /** 逐游戏覆盖 = 0 → 本轮新进打码排除名单的游戏码。 */
  wagerExcludedAdds: string[];
  /** 逐游戏覆盖 ≠ 0 → **没有等价落点**,只进报告给 PO 逐条定。 */
  wagerOverridesToDecide: { code: string; name: string; ownBps: number; venueKey: string | null; venueName: string | null; venueBps: number }[];
  unassigned: GameRow[];
  capRows: { level: number; oldCents: bigint; newCents: bigint; same: boolean }[];
  venuePriced: { key: string; name: string; members: number; sig: string; outliers: string[] }[];
  /** 逐款明细(只给 CSV 用,markdown 报告不铺开)。 */
  rows: GameRow[];
  splits: SplitRow[];
  coefWrites: { code: string; bps: number; why: string }[];
  configChanged: boolean;
  errors: string[];
}

/** 旧模型里**去掉这款游戏自己那一格**之后它会继承到什么(转换表要拿它当基准)。 */
function inheritedCfg(tenant: { config: unknown }, code: string, keys: PlaneKeys | undefined): RebateConfig | null {
  const cfg = JSON.parse(JSON.stringify(tenant.config ?? {})) as Record<string, any>;
  if (cfg.gamePlane?.games?.[code]) delete cfg.gamePlane.games[code];
  return rebateSource({ config: cfg } as never, code, keys).cfg;
}

/**
 * 去掉这款游戏**自己那一格 `wagerBps`** 之后,它继承到的打码贡献 —— 场馆行的价由它表决。
 *
 * 与 `inheritedCfg` 同一个手法(克隆一份删掉那一格,再走**真读侧**解析),理由也同一条:
 * 逐游戏覆盖在新模型里没有等价落点,拿它去顶整行的价 = 同一行里别人被静默改价。
 * **只对真有逐游戏覆盖的那几款调**(要克隆整份 config,3352 款全调会很慢)。
 */
function inheritedWagerBps(tenant: { config: unknown }, code: string, keys: PlaneKeys | undefined): number {
  const cfg = JSON.parse(JSON.stringify(tenant.config ?? {})) as Record<string, any>;
  if (cfg.gamePlane?.games?.[code]) delete cfg.gamePlane.games[code].wagerBps;
  return effectiveKnob({ config: cfg } as never, 'wager', code, keys).bps;
}

/** 阶梯要在多个打码额上各比一次;矩阵只比一次(它不看打码额)。 */
function compareAll(oldCfg: RebateConfig | null, newCfg: RebateCfgLike | null, coefBps: number, levels: number[]): GameDiff {
  const tiered = oldCfg?.pricing === 'tiered' || newCfg?.pricing === 'tiered';
  const probes = tiered ? TIER_PROBES : [0n];
  let worst: GameDiff | null = null;
  for (const t of probes) {
    const d = compareGame({ oldCfg, newCfg, newCoefBps: coefBps, levels, betCents: REF_BET, dailyTurnoverCents: t });
    if (!d.same) return d;
    worst = worst ?? d;
  }
  return worst!;
}

/**
 * 目录里这个租户的每一款游戏 —— **只读**。
 *
 * ⚠️ 这里曾经调 `listTenantGames`,而它第一件事就是 `ensureTenantGames`(给目录里每一款
 * 补一行 `TenantGame`)。于是 dry-run **会真的写库**:关卡验收实测一个全新租户跑完
 * 多出 2375 行,而报告第一行印着「一个字节都没写」;生产闸又只拦 `--apply`,
 * dry-run 对生产完全不设防 —— 恰恰是上线手册让运维在生产上先跑的那一档。
 * 写进去的行是 `allowed=false / published=false`(不让任何游戏对玩家可见、不动钱),
 * 所以不是资损;代价是**PO 用来做切换决策的报告里带着一句假话**。(战役 T20 / 裁决 D-29)
 *
 * **集合与口径一个字不差**:
 * - 款数来自 `catalogMeta(tenantId)` —— 与 `listTenantGames` 用的是**同一个**目录函数
 *   (它也是 `catalog.map(...)`,`TenantGame` 行只提供标记,从不决定有哪几款);
 * - `published` 取不到时回落 `false` —— 与 `ensureTenantGames` 建行时写的 `published: false`
 *   同值,所以「补没补那些行」对报告没有任何影响。
 *
 * 本函数只取脚本真正用到的四个字段(code / name / kind / published)。
 * `--apply` 也走它:两档读同一份输入,dry-run 的报告才预告得了 apply 的结果
 * ——`ensureTenantGames` 那个补齐动作本来就不属于「物化场馆价目」,
 * 运营打开后台游戏授权页时它自己会补。
 */
async function readOnlyTenantGames(tenantId: string) {
  const [catalog, rows] = await Promise.all([
    catalogMeta(tenantId),
    prisma.tenantGame.findMany({ where: { tenantId }, select: { gameCode: true, published: true } }),
  ]);
  const published = new Map(rows.map((r) => [r.gameCode, r.published]));
  return catalog.map((g) => ({
    code: g.code, name: g.name, kind: g.kind, published: published.get(g.code) ?? false,
  }));
}

/**
 * 一个租户的物化 + 对照。**导出**给 `scripts/e2e-venue-materialize.ts` 调 ——
 * E2E 必须跑**同一份**代码,另写一份"测试用的物化"等于验了个别的东西。
 */
export async function materializeTenant(
  t: { id: string; slug: string; config: unknown },
  opts: { apply: boolean } = { apply: false },
): Promise<TenantReport> {
  const APPLY = opts.apply;
  const rep: TenantReport = {
    slug: t.slug, games: 0, published: 0, levels: [], pricing: 'matrix', pricingMinority: [],
    autoVenuesMissing: 0, createdRows: [], rebateSame: 0, rebateDiff: [], wagerSame: 0, wagerDiff: [],
    wagerPriced: [], wagerWritten: {}, wagerExcludedAdds: [], wagerOverridesToDecide: [],
    unassigned: [], capRows: [], venuePriced: [], rows: [], splits: [], coefWrites: [], configChanged: false, errors: [],
  };
  const tiers = getVipTiers(t as never);
  const levels = tiers.map((_, i) => i);
  rep.levels = levels;

  // ── 1. 目录里每一款游戏的旧生效值 ────────────────────────────────────────
  const games = await readOnlyTenantGames(t.id);
  rep.games = games.length;
  rep.published = games.filter((g) => g.published).length;

  const rows: GameRow[] = [];
  for (const g of games) {
    const kind = g.kind === 'inhouse' ? 'inhouse' : 'provider';
    // 分组解析失败按"无分组"处理 —— 与发放侧、与生效值总览同一条 best-effort 口径。
    const keys = await gamePlaneKeys(t.id, g.code, kind).catch(() => undefined);
    const src = rebateSource(t as never, g.code, keys);
    const w = effectiveKnob(t as never, 'wager', g.code, keys);
    rows.push({
      code: g.code, name: g.name, kind, published: g.published, keys,
      oldCfg: src.cfg, priceCfg: src.cfg, oldBucket: src.cfg ? src.bucket : '(无返水)',
      oldWagerBps: w.bps, oldWagerFrom: w.from, wagerVoteBps: w.bps,
      venueKey: null, venueName: null, unassignedReason: null,
      newCfg: null, newCoefBps: COEF_FULL_BPS, newWagerBps: 0, diff: null,
    });
  }

  // ── 2. 全站定价模式(旧模型是逐层的,新模型全站一个)────────────────────
  const choice = chooseGlobalPricing(rows.map((r) => ({ gameCode: r.code, cfg: r.oldCfg as RebateCfgLike | null })));
  rep.pricing = choice.pricing;
  rep.pricingMinority = choice.minority;

  // ── 3. 逐游戏覆盖按 PRD §3.8 转换表分流 ──────────────────────────────────
  const coefByCode = new Map<string, number>();
  /** 这一轮**该有**的 `games` 行(不管库里已经有没有)—— dry-run 的虚拟行集合要用全量。 */
  const gamesRowFor: GameRow[] = [];
  const gamesRowWhy = new Map<string, string>();
  for (const r of rows) {
    if (!r.oldCfg || r.oldBucket !== r.code) continue; // 不是逐游戏覆盖
    const inherited = inheritedCfg(t, r.code, r.keys);
    const conv = classifyOverride(r.oldCfg as RebateCfgLike, inherited as RebateCfgLike | null, levels);
    if (conv.kind === 'coef') {
      r.priceCfg = inherited;
      coefByCode.set(r.code, conv.coefBps!);
      rep.coefWrites.push({ code: r.code, bps: conv.coefBps!, why: conv.why });
    } else {
      gamesRowFor.push(r);
      gamesRowWhy.set(r.code, conv.why);
    }
  }

  // ── 3b. 逐游戏的**打码**覆盖(PRD §3.8 第 3 条)──────────────────────────
  // 新模型里没有「逐游戏的打码比例」这一维,所以这一批不能像返水那样升成一行场馆:
  //   · `0`  → 打码排除名单(语义一致:算流水、返水照返,打码不推);
  //   · 非 0 → **没有等价落点**,只进报告给 PO 逐条定。
  // 两种都要把这一款的**表决票**换成「去掉自己那一格之后继承到的值」,
  // 否则它会把整行场馆的价顶成自己的,同一行里别人的打码被静默改掉。
  const wagerOverrides = rows.filter((r) => r.oldWagerFrom === 'game');
  for (const r of wagerOverrides) {
    r.wagerVoteBps = inheritedWagerBps(t, r.code, r.keys);
    if (wagerOverrideDestination(r.oldWagerBps) === 'excluded') rep.wagerExcludedAdds.push(r.code);
  }

  // ── 4. 场馆行:自动行(T02)+ 配过费率的自建二级 + 上面那批 `games` 行 ─────
  const existing = await listVenues(t.id);
  const facts = rows.map((r) => ({
    gameCode: r.code,
    categoryKey: r.keys?.group,
    vendorKey: vendorKeyOf(r.kind === 'inhouse' ? 'inhouse' : 'provider', r.keys?.vendor),
  }));
  const autoPlan = planAutoVenues(facts, existing);
  rep.autoVenuesMissing = autoPlan.missing.length;

  const subcatKeys = rebateKeysOf(t as never, 'subcat');
  // **只建缺的那些** —— 全量建的话第二次跑会撞唯一约束、被记成"执行错误",
  // 而 PRD 要求可重跑且第二次是空操作(判据:重跑一次 createdRows 必须为 0)。
  const subcatRows = subcatKeys.filter((id) => !existing.some((v) => v.rule === 'subcat' && v.subCategoryId === id));
  const gamesRowToCreate = gamesRowFor.filter((r) => !existing.some((v) => v.key === gameRowKey(r.code)));
  for (const id of subcatRows) rep.createdRows.push({ key: subRowKey(id), why: '自建二级配了费率 → 成一行 subcat 场馆' });
  for (const r of gamesRowToCreate) rep.createdRows.push({ key: gameRowKey(r.code), why: `逐游戏覆盖 → ${gamesRowWhy.get(r.code)}` });

  if (APPLY) {
    const auto = await ensureAutoVenues(t.id);
    if (auto.failed > 0) rep.errors.push(`自动建行失败 ${auto.failed} 行:${auto.firstError ?? '?'}`);
    for (const id of subcatRows) {
      const name = (await prisma.gameSubCategory.findUnique({ where: { id }, select: { label: true } }))?.label ?? id;
      try { await createVenue(t.id, { key: subRowKey(id), name, rule: 'subcat', subCategoryId: id }); }
      catch (e) { rep.errors.push(`建 subcat 行 ${id} 失败:${e instanceof VenueError ? e.message : String(e)}`); }
    }
    for (const r of gamesRowToCreate) {
      try { await createVenue(t.id, { key: gameRowKey(r.code), name: r.name, rule: 'games', gameCodes: [r.code] }); }
      catch (e) { rep.errors.push(`建 games 行 ${r.code} 失败:${e instanceof VenueError ? e.message : String(e)}`); }
    }
  }

  // 报告用的行集合:apply 之后从库里重读(那才是真的);dry-run 用虚拟行,
  // 两条路算出来的**归属**必须一样 —— 否则 dry-run 的报告就不能预告 apply 的结果。
  const venueRows: VenueRow[] = APPLY
    ? await listVenues(t.id)
    : [
      ...existing,
      ...autoPlan.missing.map((p) => ({
        key: autoVenueKey(p.vendorKey, p.categoryKey), categoryKey: p.categoryKey,
        rule: 'vendor' as const, vendorKey: p.vendorKey, enabled: true,
      })),
      ...subcatRows.map((id) => ({
        key: subRowKey(id), categoryKey: subcatParent(rows, id) ?? '', rule: 'subcat' as const,
        subCategoryId: id, enabled: true,
      })),
      ...gamesRowToCreate.map((r) => ({
        key: gameRowKey(r.code), categoryKey: r.keys?.group ?? '', rule: 'games' as const,
        gameCodes: [r.code], enabled: true,
      })),
    ];
  const nameOfVenue = new Map(venueRows.map((v) => [v.key, (v as VenueRecord).name ?? v.key]));
  for (const p of autoPlan.missing) {
    const k = autoVenueKey(p.vendorKey, p.categoryKey);
    if (!nameOfVenue.has(k) || nameOfVenue.get(k) === k) nameOfVenue.set(k, autoVenueName({ vendorLabel: p.vendorKey, categoryLabel: p.categoryKey }));
  }

  // ── 5. 归属 + 逐行定价 ───────────────────────────────────────────────────
  const byVenue = new Map<string, GameRow[]>();
  for (const r of rows) {
    const at = attributeGame(venueRows, factsFromPlaneKeys(r.code, r.kind === 'inhouse' ? 'inhouse' : 'provider', r.keys));
    r.venueKey = at.venue?.key ?? null;
    r.venueName = r.venueKey ? nameOfVenue.get(r.venueKey) ?? r.venueKey : null;
    r.unassignedReason = at.unassignedReason;
    if (!r.venueKey) { rep.unassigned.push(r); continue; }
    const arr = byVenue.get(r.venueKey) ?? [];
    arr.push(r);
    byVenue.set(r.venueKey, arr);
  }

  const block: RebateBlock = { ...rebateBlockOf(t.config) };
  block.mode = choice.pricing;
  const matrix: Record<string, Record<string, number>> = { ...(block.matrix ?? {}) };
  const tiersMap: Record<string, { minCents: number; bps: number }[]> = { ...(block.tiers ?? {}) };
  const settle: Record<string, 'realtime' | 'daily'> = { ...(block.settleMode ?? {}) };

  const wagerPrices: { key: string; bps: number }[] = [];
  for (const [key, members] of [...byVenue].sort()) {
    // 打码:这一行的价 = 成员**继承票**的多数派(见 `venueWagerMajority`)。
    const votes = members.map((m) => m.wagerVoteBps);
    const wBps = venueWagerMajority(votes);
    wagerPrices.push({ key, bps: wBps });
    rep.wagerPriced.push({
      key, name: nameOfVenue.get(key) ?? key, members: members.length, bps: wBps,
      unanimous: votes.every((v) => v === wBps),
    });

    const pick = pickVenuePrice(members.map((m) => ({ gameCode: m.code, cfg: m.priceCfg as RebateCfgLike | null })), levels);
    rep.venuePriced.push({
      key, name: nameOfVenue.get(key) ?? key, members: members.length, sig: pick.sig,
      outliers: pick.outliers.map((o) => o.gameCode),
    });
    if (!pick.cfg) continue;                               // 这一行旧模型就没定过价 → 不进价目表
    if (pick.cfg.pricing !== choice.pricing) continue;     // 少数派:全站模式容不下它(已进 pricingMinority)
    if (choice.pricing === 'tiered') tiersMap[key] = [...(pick.cfg.tiers ?? [])];
    else matrix[key] = Object.fromEntries(levels.map((l) => [String(l), pick.cfg!.matrix?.[String(l)] ?? 0]));
    settle[key] = pick.cfg.mode;
  }
  if (Object.keys(matrix).length) block.matrix = matrix;
  if (Object.keys(tiersMap).length) block.tiers = tiersMap;
  if (Object.keys(settle).length) block.settleMode = settle;
  // ── 日封顶(PRD D-10):值从 `vip.tiers[].dailyRebateCapCents` 复制过来,逐等级逐位相同。
  // 取 `getVipTiers` 而不是裸读 `config.vip.tiers` —— 没配过 tiers 的租户今天走的就是
  // 平台默认表,那才是"它今天的行为"。
  block.dailyCapByLevel = tiers.map((x) => Number(x.dailyRebateCapCents));

  // 🔴 **写进 `byGame`(逐游戏例外),不是顶层平表。** 改形状之前这里是
  // `{ ...turnoverCoefOf(cfg) }` 然后按游戏码塞 —— 新形状下那会产出
  // `{ byVenue: {...}, byGame: {...}, dice: 5000 }` 这种**混合体**,而多出来的顶层键
  // 会被新解析器**忽略**:不报错,表现是「物化跑完了、系数没生效」(PRD §7 风险⑥)。
  //
  // **也不许写 `byVenue`**(第三轮审查已核):`coefReproducesExactly` 算出来的是
  // **逐游戏**的等价换算值(它保证「旧费率」与「新费率 × 系数」两次向下取整后逐位相同),
  // 把它当成整行的行价是**语义不同**的另一件事。
  const curCoef = turnoverCoefOf(t.config);
  const nextCoef: TurnoverCoefMap = { byVenue: { ...curCoef.byVenue }, byGame: { ...curCoef.byGame } };
  for (const [code, bps] of coefByCode) nextCoef.byGame[code] = bps;

  // ── 5b. 打码价目表(战役 T11)────────────────────────────────────────────
  // 🔴 **只存例外**:`wagerByVenueFrom` 把等于 100% 的行删掉 —— 新模型的取值是
  // 「缺 key = 100%」,写满的后果是后台那句「共 N 行 · 已定价 M 行」把运营从没设过的
  // 行也算成定过价(D-26 的镜像错误)。别在这里手写 `byVenue[key] = bps`。
  const oldWager = wagerBlockOf(t.config);
  const nextWager: WagerBlock = { ...oldWager };
  const byVenueWager = wagerByVenueFrom(wagerPrices);
  rep.wagerWritten = byVenueWager;
  // 已有的键**整份替换**而不是合并:合并会让上一轮物化留下的行在场馆改名/删行之后
  // 永远留在表里(而它已经没有任何游戏在读),表现是「已定价 M 行」只增不减。
  if (Object.keys(byVenueWager).length) nextWager.byVenue = byVenueWager;
  else delete nextWager.byVenue;
  const oldExcluded = Array.isArray(oldWager.excluded) ? oldWager.excluded.filter((c) => typeof c === 'string') : [];
  // 报告里只报**本轮真的新增的**那几款(已经在名单里的不算搬运成果);
  // **追加而不是重排**,否则第一次 apply 会因为顺序变了被记成"有改动"(可重跑判据看的是空操作)。
  rep.wagerExcludedAdds = [...new Set(rep.wagerExcludedAdds.filter((c) => !oldExcluded.includes(c)))].sort();
  const excluded = [...oldExcluded, ...rep.wagerExcludedAdds];
  if (excluded.length) nextWager.excluded = excluded;

  // ⚠️ **比对必须与键序无关**:`Tenant.config` 是 **jsonb**,而 jsonb **不保留键序**
  // (实测:插入 `v:MATZA:egame, v:DG:live, …` 读回来是按「先长度后字节」排过的)。
  // 拿 `JSON.stringify` 直接比的话,任何**整份重建**的子对象都会被键序判成"有改动" ——
  // 表现是**每次重跑都说配置变了**(而库里一个字节没变),可重跑这条判据当场失守。
  // 既有的 `matrix` 那几块躲过这一劫纯属侥幸:它们是 `{...旧对象}` 之后逐键赋值,
  // 顺序跟着旧对象走;`byVenue` 是整份替换,所以一装上就撞到了(E2E ⑦-6 抓到)。
  const before = stableJson([rebateBlockOf(t.config), turnoverCoefOf(t.config), oldWager]);
  const after = stableJson([block, nextCoef, nextWager]);
  rep.configChanged = before !== after;
  if (APPLY && rep.configChanged) {
    await updateTenantConfig(t.id, (cfg) => {
      cfg.rebate = block;
      // `coefIsEmpty` 而不是 `Object.keys(...).length` —— 新形状下顶层恒有两个键,
      // 照旧写法会把一份空配置也写进生产 `Tenant.config`。
      if (!coefIsEmpty(nextCoef)) cfg.turnoverCoef = nextCoef;
      if (Object.keys(nextWager).length) cfg.wager = nextWager;
    });
  }

  // ── 6. 对照:旧生效值 vs 新生效值,逐款逐等级 ────────────────────────────
  // 新值走**真读侧那两个函数**(`venueRateConfig` + `rebateRateBps`),不是本脚本另算一份。
  const liveCfg = APPLY
    ? (await prisma.tenant.findUniqueOrThrow({ where: { id: t.id }, select: { config: true } })).config
    : null;
  const effBlock: RebateBlock = liveCfg ? rebateBlockOf(liveCfg) : block;
  // 打码新值也走**真读侧**(`wagerScopeV2Of` + `resolveWagerBpsV2`,`gamePlane.resolveWagerContrib`
  // 对 v2 快照调的就是它)。另算一份的形态是「报告说逐位相同,而奖金按另一套推进」——
  // 与返水那条 ① 同一条口径,只是这一列此前是**预演**、没有真值可读。
  const wagerScope = wagerScopeV2Of(liveCfg ?? { wager: nextWager, turnoverCoef: nextCoef });
  for (const r of rows) {
    r.newCfg = r.venueKey ? venueRateConfig(effBlock, r.venueKey) : null;
    r.newCoefBps = coefByCode.get(r.code) ?? COEF_FULL_BPS;
    r.diff = compareAll(r.oldCfg, r.newCfg, r.newCoefBps, levels);
    if (r.diff.same) rep.rebateSame++; else rep.rebateDiff.push(r);

    // 打码新值 = 物化后**这款游戏真的会拿到**的贡献率(系数 → 排除名单 → 场馆,
    // 未归属 0% 是 D-11 c 的 fail-closed)。系数折在里面是有意的 ——
    // 转成系数会同时改掉打码,那正是 D-12 说的「三条比例不可能同时逐位等价」。
    r.newWagerBps = resolveWagerBpsV2(wagerScope, r.code, r.venueKey);
    if (r.newWagerBps === r.oldWagerBps) rep.wagerSame++; else rep.wagerDiff.push(r);
    // 逐游戏覆盖里**非 0** 的那批:新模型没有等价落点,逐条列给 PO 定(PRD §3.8)。
    if (r.oldWagerFrom === 'game' && wagerOverrideDestination(r.oldWagerBps) === 'report') {
      rep.wagerOverridesToDecide.push({
        code: r.code, name: r.name, ownBps: r.oldWagerBps,
        venueKey: r.venueKey, venueName: r.venueName, venueBps: r.newWagerBps,
      });
    }
  }

  // ── 7. 日封顶对照 ────────────────────────────────────────────────────────
  for (const l of levels) {
    const oldCents = tiers[l].dailyRebateCapCents;
    const newCents = dailyCapCentsFor(effBlock, l);
    rep.capRows.push({ level: l, oldCents, newCents, same: oldCents === newCents });
  }

  // ── 8. 阶梯口径变化:一个旧分组拆成了几个场馆 ────────────────────────────
  const byBucket = new Map<string, GameRow[]>();
  for (const r of rows) {
    if (!r.oldCfg) continue;
    const arr = byBucket.get(r.oldBucket) ?? [];
    arr.push(r); byBucket.set(r.oldBucket, arr);
  }
  for (const [bucket, members] of [...byBucket].sort()) {
    const vs = new Map<string, number>();
    for (const m of members) vs.set(m.venueKey ?? '(未归属)', (vs.get(m.venueKey ?? '(未归属)') ?? 0) + 1);
    rep.splits.push({
      oldBucket: bucket,
      pricing: members[0].oldCfg!.pricing,
      games: members.length,
      venues: [...vs].sort((a, b) => b[1] - a[1]).map(([key, n]) => ({ key, name: nameOfVenue.get(key) ?? key, n })),
    });
  }
  rep.rows = rows;
  return rep;
}

/**
 * 键序无关的 JSON —— 对象按键名排序,**数组保持原序**(`dailyCapByLevel` 是按等级下标的,
 * 排序会把它毁掉)。只用来回答「这份配置和库里那份一样吗」,不落库。
 */
function stableJson(v: unknown): string {
  const norm = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(norm);
    if (x && typeof x === 'object') {
      const o = x as Record<string, unknown>;
      return Object.fromEntries(Object.keys(o).sort().map((k) => [k, norm(o[k])]));
    }
    return x;
  };
  return JSON.stringify(norm(v));
}

function gameRowKey(code: string): string { return `m:game:${code}`; }
function subRowKey(id: string): string { return `m:sub:${id}`; }
function subcatParent(rows: GameRow[], id: string): string | undefined {
  return rows.find((r) => r.keys?.subcat === id)?.keys?.group;
}

// ── 报告 ────────────────────────────────────────────────────────────────────

const usd = (c: bigint) => `$${(Number(c) / 100).toFixed(2)}`;
const pct = (bps: number) => `${(bps / 100).toFixed(2)}%`;

function render(db: string, reps: TenantReport[]): string {
  const L: string[] = [];
  const rebateDiffTotal = reps.reduce((n, r) => n + r.rebateDiff.length, 0);
  const capDiffTotal = reps.reduce((n, r) => n + r.capRows.filter((c) => !c.same).length, 0);
  const wagerDiffTotal = reps.reduce((n, r) => n + r.wagerDiff.length, 0);
  const wagerWritten = reps.reduce((n, r) => n + Object.keys(r.wagerWritten).length, 0);
  const wagerExcl = reps.reduce((n, r) => n + r.wagerExcludedAdds.length, 0);
  const wagerDecide = reps.reduce((n, r) => n + r.wagerOverridesToDecide.length, 0);
  const gate = rebateDiffTotal === 0 && capDiffTotal === 0;

  L.push(`# 存量物化对照报告 · 库 \`${db}\` · ${new Date().toISOString().slice(0, 10)}`);
  L.push('');
  L.push(`> 生成:\`npx tsx scripts/materialize-venues.ts${APPLY ? ' --apply' : ''}\`(${APPLY ? '**写入模式**' : 'dry-run,一个字节都没写'})`);
  L.push(`> **连接的库:\`${db}\`**(由 DATABASE_URL 推出 —— Prisma 读的是主仓那份 .env,换库请在命令行前置 \`DATABASE_URL=…\`)。`);
  L.push('> 判据:PRD `2026-09-07-rebate-venue-split` §7 —— **返水与日封顶差异必须为零**才允许部署新读侧;');
  L.push('> 打码差异只许出现在 D-12 点名的那几处(那几处已失效,见下方 E-7)。');
  L.push('');
  L.push(`## 0. 切换闸:${gate ? '✅ **通过**' : '❌ **不通过**'}`);
  L.push('');
  L.push('| 维度 | 差异条数 | 判据 |');
  L.push('|---|---|---|');
  L.push(`| 返水生效值 | **${rebateDiffTotal}** | 必须为 0 |`);
  L.push(`| 日封顶 | **${capDiffTotal}** | 必须为 0 |`);
  L.push(`| 打码贡献 | ${wagerDiffTotal} | 只许 D-12 点名的那几处 |`);
  L.push('');
  L.push(`打码价目**本轮写入** \`wager.byVenue\`(战役 T11):共 **${wagerWritten}** 行定了价、`);
  L.push(`**${wagerExcl}** 款新进打码排除名单、**${wagerDecide}** 条逐游戏覆盖等 PO 定。`);
  L.push('');
  L.push('🔴 **只写「例外」** —— 等于 100% 的行不落库(新模型的取值口径是「缺 key = 100%」,');
  L.push('所以留空与写满 100% 的**行为完全相同**)。留空的理由是**分得开两件事**:');
  L.push('「运营还没设过这一行」与「运营决定这一行就是 100%」—— 与块 A 裁决 D-26 同一条。');
  L.push('附带的好处是每一笔新发奖金冻结的打码快照里不再携带一堆等于默认值的行。');
  L.push('');
  L.push('⚠️ **「打码差异 0」要这么读**(战役勘误 E-7):PRD D-12 点名的那几处存量差异');
  L.push('(两款 `pp:*` 游戏、一个 `crash` 一级分组)**在定稿之后就已经失效** —— 那两款不在游戏目录里、');
  L.push('那个一级分类不存在。**所以这个 0 有一半不是物化做出来的,是那几处早就没了。**');
  L.push('真正由本轮搬过去的,是下面每个租户「打码价目」那张表里的行。');
  L.push('');

  for (const r of reps) {
    L.push(`## 租户 \`${r.slug}\``);
    L.push('');
    L.push(`- 目录 **${r.games}** 款(上架 ${r.published});**报告覆盖全部 ${r.games} 款**,不是只比配过费率的那些。`);
    L.push(`- VIP 等级 ${r.levels.length} 档;全站定价模式 → **${r.pricing === 'matrix' ? '按等级矩阵' : '按打码阶梯'}**。`);
    L.push(`- 场馆行:自动行还缺 ${r.autoVenuesMissing} 行${APPLY ? '(已建)' : '(--apply 时建)'};本次另建 ${r.createdRows.length} 行。`);
    L.push(`- 本轮配置${r.configChanged ? '**有改动**' : '无改动(空操作)'}。`);
    L.push('');
    if (r.pricingMinority.length) {
      L.push(`### ❌ 定价模式少数派 ${r.pricingMinority.length} 款 —— 全站只能二选一,这些游戏的旧定价模式被甩下`);
      L.push('');
      for (const c of r.pricingMinority.slice(0, 50)) L.push(`- \`${c}\``);
      L.push('');
    }
    L.push(`### 返水:差异为零 **${r.rebateSame}** 款 · 有差异 **${r.rebateDiff.length}** 款`);
    L.push('');
    if (r.rebateDiff.length === 0) {
      L.push('✅ 每一款游戏、每一个 VIP 等级,物化前后返水金额**逐位相同**。');
    } else {
      L.push('| 游戏 | 归属场馆 | 旧生效 | 新生效 | 逐等级(旧→新,$100 注) |');
      L.push('|---|---|---|---|---|');
      for (const g of r.rebateDiff.slice(0, 200)) {
        const cells = g.diff!.levels.filter((x) => x.oldCents !== x.newCents)
          .map((x) => `L${x.level} ${usd(x.oldCents)}→${usd(x.newCents)}`).join(' · ') || '(费率同额,配置形状不同)';
        L.push(`| \`${g.code}\` ${g.name} | ${g.venueName ?? '**未归属**'} | ${g.diff!.oldSig} | ${g.diff!.newSig} | ${cells} |`);
      }
      if (r.rebateDiff.length > 200) L.push(`| … | 另有 ${r.rebateDiff.length - 200} 款,见 CSV | | | |`);
    }
    L.push('');
    L.push('### 日封顶(`vip.tiers[].dailyRebateCapCents` → `rebate.dailyCapByLevel`)');
    L.push('');
    L.push('| 等级 | 旧 | 新 | |');
    L.push('|---|---|---|---|');
    for (const c of r.capRows) L.push(`| L${c.level} | ${usd(c.oldCents)} | ${usd(c.newCents)} | ${c.same ? '✅' : '❌'} |`);
    L.push('');
    L.push(`### 打码贡献:相同 **${r.wagerSame}** 款 · 有差异 **${r.wagerDiff.length}** 款`);
    L.push('');
    if (r.wagerDiff.length === 0) L.push('✅ 每一款游戏物化前后的打码贡献**逐位相同**(按 E-7 读这个 0,见报告开头)。');
    else {
      L.push('| 游戏 | 归属场馆 | 旧打码 | 新打码 | 系数 | 旧值哪一层定的 |');
      L.push('|---|---|---|---|---|---|');
      for (const g of r.wagerDiff.slice(0, 200)) {
        L.push(`| \`${g.code}\` | ${g.venueName ?? '**未归属**'} | ${pct(g.oldWagerBps)} | ${pct(g.newWagerBps)} | ${pct(g.newCoefBps)} | ${g.oldWagerFrom} |`);
      }
      if (r.wagerDiff.length > 200) L.push(`| … | 另有 ${r.wagerDiff.length - 200} 款 | | | | |`);
    }
    L.push('');

    // ── 搬了哪些:落库的 `wager.byVenue`(🔴 只有例外行)──────────────────
    const wKeys = Object.keys(r.wagerWritten);
    L.push(`### 打码价目 \`wager.byVenue\`:${r.wagerPriced.length} 行场馆里 **${wKeys.length}** 行定了价`);
    L.push('');
    if (wKeys.length === 0) {
      L.push('✅ 这个租户旧模型里**每一层打码都是 100%**,所以一行都不用写 —— 新模型「缺 key = 100%」,');
      L.push('留空与写满 100% 行为完全相同,而留空才分得开「运营还没设」与「运营决定就是 100%」(D-26)。');
      L.push('**这不是「没做」,是「没有例外可搬」** —— 有非满额配置的租户会在这里列出行来。');
    } else {
      L.push('**只列例外**;没列出来的行 = 100%(不落库)。');
      L.push('');
      L.push('| 场馆 | 打码贡献 | 收着几款 | 行内旧值一致? |');
      L.push('|---|---|---|---|');
      for (const v of r.wagerPriced.filter((x) => wKeys.includes(x.key)).sort((a, b) => a.key < b.key ? -1 : 1)) {
        L.push(`| \`${v.key}\` ${v.name} | **${pct(v.bps)}** | ${v.members} | ${v.unanimous ? '是' : '**否 —— 取的多数派**'} |`);
      }
    }
    L.push('');
    const notUnanimous = r.wagerPriced.filter((v) => !v.unanimous);
    if (notUnanimous.length) {
      L.push(`⚠️ 有 **${notUnanimous.length}** 行场馆里成员的旧打码值**不一致**,取的是多数派 —— 少数派那几款的打码会变(已进上面的差异表)。`);
      L.push('');
    }

    // ── 逐游戏覆盖的去向(PRD §3.8 第 3 条)────────────────────────────────
    if (r.wagerExcludedAdds.length) {
      L.push(`### 逐游戏打码覆盖 = 0 → 进打码排除名单(**${r.wagerExcludedAdds.length}** 款)`);
      L.push('');
      L.push('语义一致:算流水、返水照返,但打码进度不推。');
      L.push('');
      for (const c of r.wagerExcludedAdds.slice(0, 100)) L.push(`- \`${c}\``);
      L.push('');
    }
    if (r.wagerOverridesToDecide.length) {
      L.push(`### ❗ 逐游戏打码覆盖 ≠ 0 → **没有等价落点,等 PO 逐条定**(${r.wagerOverridesToDecide.length} 条)`);
      L.push('');
      L.push('新模型里打码**只按场馆定价**,「按游戏的百分比」这一维被 PRD §3.4 整个取消了。');
      L.push('所以这几条不自动搬:编一个最像的落点(比如把整行场馆改成这个值)会改到同一行里其它游戏的钱。');
      L.push('');
      L.push('| 游戏 | 它自己的旧打码 | 归属场馆 | 搬过去后它会拿到 | 差多少 |');
      L.push('|---|---|---|---|---|');
      for (const o of r.wagerOverridesToDecide.slice(0, 100)) {
        L.push(`| \`${o.code}\` ${o.name} | **${pct(o.ownBps)}** | ${o.venueName ?? '**未归属**'} | ${pct(o.venueBps)} |`
          + ` ${o.venueBps === o.ownBps ? '不变' : `**${o.venueBps > o.ownBps ? '+' : ''}${pct(o.venueBps - o.ownBps)}**`} |`);
      }
      L.push('');
      L.push('三个可选落点(PO 挑):① 就按场馆价走(接受上表的差)· ② 值为 0 的那种改进排除名单 ·');
      L.push('③ 给它单开一行 `games` 场馆(与返水那批逐游戏覆盖同一个办法),代价是场馆表多一行。');
      L.push('');
    }
    if (r.unassigned.length) {
      L.push(`### 未归属 ${r.unassigned.length} 款(fail-closed:不返水、打码 0%)`);
      L.push('');
      L.push('| 游戏 | 是哪一步没做 | 旧有返水吗 |');
      L.push('|---|---|---|');
      for (const g of r.unassigned.slice(0, 100)) {
        L.push(`| \`${g.code}\` ${g.name} | ${g.unassignedReason} | ${g.oldCfg ? '**有 —— 这是差异**' : '无'} |`);
      }
      L.push('');
    }
    if (r.coefWrites.length) {
      L.push('### 转成有效投注系数的逐游戏覆盖(PRD §3.8 转换表)');
      L.push('');
      L.push('| 游戏 | 系数 | 理由 |');
      L.push('|---|---|---|');
      for (const c of r.coefWrites) L.push(`| \`${c.code}\` | ${pct(c.bps)} | ${c.why} |`);
      L.push('');
      L.push('⚠️ 系数是**返水/打码/成长三方共读**的(PRD §3.1)—— 转成系数会同时改掉这款游戏的打码与成长,');
      L.push('那正是 D-12 说的"三条比例不可能同时逐位等价"。上面的打码列**是真读侧算的**(系数已折进去)。');
      L.push('');
    }
    if (r.createdRows.length) {
      L.push('### 本次新建的场馆行');
      L.push('');
      for (const c of r.createdRows) L.push(`- \`${c.key}\` — ${c.why}`);
      L.push('');
    }
    const outlierRows = r.venuePriced.filter((v) => v.outliers.length);
    if (outlierRows.length) {
      L.push('### ⚠️ 同一行场馆里旧价不一致(少数派已被上面的差异表覆盖)');
      L.push('');
      for (const v of outlierRows) L.push(`- \`${v.key}\` ${v.name}:${v.members} 款,少数派 ${v.outliers.length} 款(${v.outliers.slice(0, 10).join(', ')})`);
      L.push('');
    }
    if (r.errors.length) {
      L.push('### ❌ 执行错误');
      L.push('');
      for (const e of r.errors) L.push(`- ${e}`);
      L.push('');
    }
  }

  // ── 阶梯口径变化清单(PRD §7,PO 要逐租户确认)──────────────────────────
  L.push('## 阶梯口径变化清单:一个旧分组拆成了几个场馆');
  L.push('');
  L.push('阶梯门槛的底数从「按**旧分组**当日打码」变成「按**场馆**当日有效投注」。');
  L.push('一个旧分组被拆成多个场馆时,同样的打码额会被分到几个桶里各自定档 —— **玩家可感**,');
  L.push('请逐条确认(PRD §7 风险表第三行)。矩阵定价的行不受门槛影响,但分桶粒度变了会改变');
  L.push('玩家返水明细的行数与 `RebateSettlement.groupKey`,一并列出。');
  L.push('');
  const anySplit = reps.some((r) => r.splits.length);
  if (!anySplit) L.push('本库里没有任何旧分组配着返水 —— 无口径变化。');
  for (const r of reps) {
    if (!r.splits.length) continue;
    L.push(`### 租户 \`${r.slug}\``);
    L.push('');
    L.push('| 旧分组(定价来源) | 定价模式 | 覆盖游戏 | 拆成几个场馆 | 明细 |');
    L.push('|---|---|---|---|---|');
    for (const s of r.splits) {
      const flag = s.venues.length > 1 ? (s.pricing === 'tiered' ? '**❗阶梯 · 玩家可感**' : `**${s.venues.length} 个**`) : '1 个(不变)';
      L.push(`| \`${s.oldBucket}\` | ${s.pricing === 'tiered' ? '阶梯' : '矩阵'} | ${s.games} 款 | ${flag} | ${s.venues.slice(0, 8).map((v) => `${v.name}(${v.n})`).join(' · ')} |`);
    }
    L.push('');
  }
  return L.join('\n');
}

function csv(reps: TenantReport[]): string {
  const lines = ['租户,游戏码,游戏名,上架,归属场馆,未归属原因,旧返水签名,新返水签名,系数bps,旧打码bps,旧打码定价层,新打码bps,返水逐位相同'];
  for (const r of reps) {
    for (const g of r.rows) {
      lines.push([
        r.slug, g.code, JSON.stringify(g.name), g.published ? '是' : '否',
        g.venueKey ?? '', g.unassignedReason ?? '',
        JSON.stringify(g.diff?.oldSig ?? ''), JSON.stringify(g.diff?.newSig ?? ''),
        g.newCoefBps, g.oldWagerBps, g.oldWagerFrom, g.newWagerBps, g.diff?.same ? '是' : '否',
      ].join(','));
    }
  }
  return lines.join('\n');
}

/**
 * 连的是哪个库。**只印 host:port/库名,绝不印账号密码。**
 *
 * ⚠️ 这条信息必须显眼,理由是一件实撞过的事:**Prisma 会自己去加载主仓那份 `.env`** ——
 * 临时 worktree 里改 `.env` 没用(`node_modules` 是软链回主仓的),连接串会被塞回生产。
 * 关卡验收就是这么不小心连到 `betting` 的。要换库,请在命令行前置 `DATABASE_URL=…`。
 */
function dbTarget(): { db: string; at: string } {
  const raw = process.env.DATABASE_URL ?? '';
  const db = raw.split('/').pop()?.split('?')[0] ?? '?';
  let at = '(DATABASE_URL 解析不出主机)';
  try { const u = new URL(raw); at = `${u.hostname}:${u.port || '5432'}`; } catch { /* 印不出来就算了,库名那半已经够判 */ }
  return { db, at };
}

/**
 * 写入闸:不是测试库、又要写 → 必须显式 `--yes-production`。
 *
 * 原来判的是「库名 === 'betting'」。线上 Neon 库名是 `neondb`,那道闸拦不住,加 `--apply` 就直接写
 * (盘点 `audit-2026-09-13-远端分类与一次性脚本.md` #15;PRD one-time-ops-watch §3.9)。
 * 方向照 `pp-retire-cleanup.ts`:**只有测试库放行**,其余一律要显式确认 —— 按「生产库叫什么」判,
 * 换一个部署形态就漏;按「测试库叫什么」判,漏的方向是多拦一次。
 */
export function productionWriteNeedsFlag(db: string, apply: boolean): boolean {
  return apply && !/betting_test/.test(db);
}

async function main() {
  const { db, at } = dbTarget();
  console.log(`━━━━ 连接的库:**${db}**  @ ${at} ━━━━`);
  console.log('     (由 DATABASE_URL 推出。⚠️ Prisma 加载的是**主仓**那份 .env —— worktree 里改它不生效;');
  console.log('      要换库请在命令行前置 DATABASE_URL=… 。)');
  if (productionWriteNeedsFlag(db, APPLY)) {
    console.log(`⚠️  即将对 ${db} 库写入。它不是测试库 —— 只有运维按发布说明执行时才该走到这里。`);
    if (!process.argv.includes('--yes-production')) {
      console.error('拒绝执行:对非测试库写入必须显式加 --yes-production(战役红线:开发会话只在 betting_test 上写)');
      process.exitCode = 1;
      return;
    }
  }
  const tenants = await prisma.tenant.findMany({
    where: ONLY_TENANT ? { slug: ONLY_TENANT } : {},
    select: { id: true, slug: true, config: true },
    orderBy: { slug: 'asc' },
  });
  console.log(`库 ${db} · 租户 ${tenants.length} 个 · ${APPLY ? '**写入模式**' : 'dry-run(加 --apply 才写)'}\n`);

  const reps: TenantReport[] = [];
  for (const t of tenants) {
    const started = Date.now();
    const rep = await materializeTenant(t, { apply: APPLY });
    reps.push(rep);
    console.log(`  ${t.slug}: 目录 ${rep.games} 款 · 返水差异 ${rep.rebateDiff.length} · 日封顶差异 ${rep.capRows.filter((c) => !c.same).length}`
      + ` · 打码差异 ${rep.wagerDiff.length}(定价 ${Object.keys(rep.wagerWritten).length} 行 · 排除 +${rep.wagerExcludedAdds.length} · 待定 ${rep.wagerOverridesToDecide.length})`
      + ` · 未归属 ${rep.unassigned.length} · 配置${rep.configChanged ? '有改动' : '无改动'}`
      + ` · ${((Date.now() - started) / 1000).toFixed(1)}s`);
    for (const e of rep.errors) console.log(`    ✗ ${e}`);
  }

  const outPath = argOf('--out') ?? `docs/campaigns/2026-09-07-返水按场馆定价/物化对照-${db}.md`;
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, render(db, reps) + '\n', 'utf8');
  console.log(`\n对照报告:${outPath}`);
  if (CSV_PATH) {
    // 逐款全量明细。**默认不写** —— 6 个租户 × 3352 款 = 两万行,进不了给人读的报告;
    // 但「覆盖全量」这条判据要能核对,所以留一条显式出口:报告里的款数与这份 CSV 的行数同源。
    mkdirSync(dirname(CSV_PATH), { recursive: true });
    writeFileSync(CSV_PATH, csv(reps), 'utf8');
    console.log(`逐款明细:${CSV_PATH}`);
  }

  const rebateDiff = reps.reduce((n, r) => n + r.rebateDiff.length, 0);
  const capDiff = reps.reduce((n, r) => n + r.capRows.filter((c) => !c.same).length, 0);
  const errs = reps.reduce((n, r) => n + r.errors.length, 0);
  console.log(`\n切换闸:返水差异 ${rebateDiff} · 日封顶差异 ${capDiff} · 执行错误 ${errs}`);
  if (rebateDiff || capDiff || errs) {
    console.log('❌ 闸不过 —— 不许部署新读侧。逐条见报告。');
    process.exitCode = 1;
  } else {
    console.log('✅ 闸通过 —— 返水与日封顶逐位相同。');
    if (!APPLY) console.log('\n确认报告无误后加 --apply 重跑(betting_test 先跑;生产由运维按发布说明执行)。');
  }
}

// **只在被直接执行时跑** —— E2E `import` 本模块拿 `materializeTenant`,
// 不加这道闸的话 import 会顺带把整轮物化跑一遍(而且是对 E2E 自己的库)。
if (/materialize-venues\.ts$/.test(process.argv[1] ?? '')) {
  main().finally(() => prisma.$disconnect());
}
