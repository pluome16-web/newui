import type { Tenant } from '@prisma/client';
import { wagerScopeV2Of, type WagerScopeV2 } from './wagerVenueSpec';
// 成长值与返水、打码**共用同一个有效投注底数**(PRD D-3,战役 T12)。
import { effectiveTurnoverOf, type CoefScope } from './turnoverCoef';

// 旧「三旋钮 · 五层继承」定价面的**残余**。配置仍在 `tenant.config.gamePlane`:
//   { default?, groups?{一级key}, vendors?{厂商key}, subcats?{自建二级id}, games?{gameCode} }
// 解析顺序(细的赢):games[code] ?? subcats[subcat] ?? vendors[vendor] ?? groups[group] ?? default。
//
// ── 2026-09-08(战役 T13)起,这条链**不再给任何发放路径供值** ────────────────
// 三个旋钮已逐个搬到「场馆表」上:返水 T04(`rebateVenueSpec`)· 打码贡献 T09
// (`wagerVenueSpec`)· 成长值 T12(PRD D-3 取消独立比例,改用 `turnoverCoef`)。
// 按五层解析这三个旋钮的导出(`gameXpBps` / `gameWagerBps` / `resolveRebate`)以及
// 返水比例表的按层枚举(`REBATE_LAYERS` / `rebateRowKeys` / `planeKeysOfRow` /
// `gamesWithOwnRebate` / `gameOwnRebate`)**已在 T13 删除**。
//
// ⚠️ 删剩下的这些**不是遗漏**,各有一个真的读它的地方,别当孤儿清掉:
//
// ① ~~**v1 打码快照的解析**(`WagerScope` / `resolveWagerBpsFromScope`)~~ ——
//    **已于 2026-09-09(战役「打码实时读配置」T01)整支删除。** PO 拍板「不管老格式」
//    (PRD `2026-09-09-wagering-live-config` §3.3b″ / §10 第 9 条):打码推进侧改成读
//    **租户当前配置**,那笔奖金的冻结快照只剩一个用途 —— **是不是 `null`**
//    (`null` = 活动选了「全部游戏」,恒 100%)。于是 v1 那条五层解析路径**零消费方**。
//    判定现在在 `wagerVenueSpec.wagerContribOf`(纯层,三档各有行为断言)。
//    ⚠️ `PlaneKeys` **没跟着删**:它另有真读者(下面第 ② 条的物化取值源、
//    `gameCategories.gamePlaneKeys` 的返回形状、`venueOverviewSpec`)。
//
// ② **存量物化的取值源**(`rebateSource` / `effectiveKnob` / `rebateKeysOf` /
//    `readXpBps` / `readWagerBps` / `readRebate`)—— `scripts/materialize-venues.ts`
//    要拿「旧模型算出来的生效值」与新场馆表逐款对照(PRD §3.8 硬闸:差异为零才许切换)。
//    那个脚本是**可重跑**的:还没物化过的租户(以及将来新接进来的)仍然要走它。
//    所以「五层继承此刻没人读」只对**发放侧**成立,对**迁移工具**不成立。
//
// ③ **层的先后顺序仍然承重**:自建二级 > 厂商 > 一级。手工指派是有人明确做过的决定,
//    自动推导不是 —— 顺序反了的话,运营把 3 款放进「热门」配的高返水会被它们各自的
//    厂商档盖掉,而两处配置单看都对。物化脚本按这个顺序取旧值,取错 = 搬错价。
//    `test/gameVendorLevel.test.ts` ④⑧ 钉住(2026-09-08 起钉在 `effectiveKnob`
//    与 `rebateSource` 上 —— 原来钉的 `gameXpBps` 已随 T13 删除)。
//
// ⚠️ `config.gamePlane` 的**写入口已随 T13 关掉**(`api/admin/tenant` 的 PUT 不再收
//    `gamePlane`)。库里的存量值原样留着,只读 —— 见 `docs/flows.md`「五层继承的残余」。

// Rebate knob (打码返水). mode/pricing per group; matrix = 等级×比例, tiered = 当日
// 打码档全额(仅 daily 可用)。See PRD §3.3.
export interface RebateConfig {
  mode: 'realtime' | 'daily';
  pricing: 'matrix' | 'tiered';
  matrix?: Record<string, number>; // level(string) → bps
  tiers?: { minCents: number; bps: number }[]; // tiered: 达到档全额计
}

/**
 * 一次解析要用到的两把 key。**刻意合成一个对象而不是两个可选参数** ——
 * 分开传的失败形态是「调用方只传了 group,厂商层静默失效」,而这个仓库
 * 在 `groupKey` 上已经栽过一次(2026-07-25:注释写着 P2 再接,实际一年没人传)。
 * 合成一个对象之后,漏传厂商 = 连一级也漏传,那是看得见的。
 */
export interface PlaneKeys {
  /** 一级分类 key(`egame` / `live` …) */
  group?: string;
  /** 二级 · 厂商 key(`REDT` / `pragmatic` …)—— 算出来的 */
  vendor?: string;
  /** 二级 · 自建子分类 id —— 手工指派的,优先级高于厂商 */
  subcat?: string;
}

interface Knobs {
  xpBps?: number; // 0–10000; XP = 有效打码 × xpBps/10000
  rebate?: unknown; // RebateConfig(取值时由 readRebate 校验)
  wagerBps?: number; // 0–10000; 打码贡献比例:该游戏一笔下注对奖金打码进度的贡献率
}

type PlaneCfg = { default?: Knobs; groups?: Record<string, Knobs>; vendors?: Record<string, Knobs>; subcats?: Record<string, Knobs>; games?: Record<string, Knobs> };

function planeCfg(tenant?: Tenant | null): PlaneCfg {
  const cfg = (tenant?.config as Record<string, unknown> | null) ?? {};
  return (cfg.gamePlane as PlaneCfg | undefined) ?? {};
}

// Read one layer's xpBps: clamped [0,10000] number if VALIDLY configured, else null.
// Coerces string-typed numbers (JSON may carry "0"); a malformed value (null/NaN/
// garbage) returns null so resolution FALLS THROUGH to the next layer rather than
// fail-open to 100% — otherwise a botched 捕鱼=0 knob would silently accrue full XP.
function readXpBps(k?: Knobs): number | null {
  const raw: unknown = k?.xpBps;
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(10000, n));
}

/**
 * 一笔注涨多少 VIP 经验 = **有效投注**(PRD `2026-09-07-rebate-venue-split` D-3,战役 T12)。
 *
 * ── 2026-09-08 起不再读「经验比例」那个独立旋钮 ─────────────────────────────
 * 成长值此前有自己的一套比例(`xpBps`,沿五层继承链取),而返水与打码各有各的一套 ——
 * 同一笔注在三个地方算出三个不同的「流水」。PO 裁定(PRD D-3)取消独立比例:
 * 三者**共用同一个底数** `effectiveTurnoverOf`(有效投注 = 注额 × 该游戏的有效投注系数)。
 * 系数 0 = 这款游戏整个不算流水,于是也**不涨经验**(玩家页显示「本游戏不计成长」)。
 *
 * ⚠️ **这是全站唯一一处决定「玩家升级有多快」的换算** —— 等级又决定返水费率(矩阵档)
 * 与四档礼金金额,所以改它等于间接改玩家将来能拿多少钱。三条口径不许动:
 *
 * ① **不回溯**:这里只管「下一笔注涨多少」。已经攒下的 `User.vipXp` 一分不重算,
 *    没有任何回填脚本读它 —— 换口径的那一刻,所有人的等级原地不动。
 * ② **入账与冲正必须同源**:退款/回滚退经验时走的是**同一个函数**
 *    (`vipXp.vipXpDelta` → 这里),退的就是同一个公式在同一笔金额上的值。
 *    ⚠️ 冲正侧是**按退款额重算**、不是读一个入账时存下来的数(五个落点全是这个形状:
 *    `cryptogame/wallet` · `elitehubz/wallet` · `cryptogameRecon` · `pendingRounds`,
 *    六合彩整期冲正另有一条自己的 SQL)。所以「同源」的载体是**这一个函数**:
 *    只要两侧都经它,退多退少就写不出来;哪天有人在冲正侧另写一个公式,那一刻就破了。
 *    `test/vipXpCoef.test.ts` 两个方向都钉着。
 * ③ **不收 `keys`**(2026-09-08 战役 T13 删)。它是五层继承链的两把定价 key,而经验
 *    已经不按层取值了 —— 留一个没人读的参数在签名上,下一个人会以为「分组还能配经验」,
 *    照着传一份 key 进来、以为配置生效了。四个调用点与 `vipXp.vipXpDelta` 同批删掉。
 *
 * ── 2026-09-09(战役「系数按场馆定价」T02)起收第四个参数 `scope` ──────────────
 * 系数改成「场馆行价 + 逐游戏例外」两层之后,取值必须先知道这款游戏归哪一行。
 * 归属解析要查库,而这个函数是同步的 —— 所以**解析由调用方做,结果当参数传进来**
 * (PRD `2026-09-08-turnover-coef-by-venue` §3.8 D-7 ①)。
 *
 * ⚠️ **用必填属性 `{ venueKey }` 而不是可选参数**:漏传的形态是那一处静默按
 * 「没有场馆」算(恒 100%)、不报错,而这里决定发多少钱。写成必填属性,漏了编译不过。
 *
 * ⚠️ **`venueKey` 是三态,合并任意两档都会出事**(判定在 `turnoverCoef.coefBpsOf`):
 * `string` 正常解析 · `null`(**已解析,归不到任何场馆**)→ 0,经验也不涨 ·
 * `undefined`(**没解析出来 / 查库失败**)→ 100%。第三档绝不能跟着第二档写成 0 ——
 * 那是一次临时故障,不是一个配置状态,按 0 算会让抖动那段时间的经验**永久不涨**
 * (流水已过、退不回来),而后台一个信号都不留。
 *
 * ⚠️ **同一笔注在同一段流程内不许解析两次**:能与打码那次 `venueOfGame` 共用的
 * (自研引擎 · 两个钱包的下注路 · 六合彩结算)一律共用;共用不了的各自解析一次。
 * 逐用户循环里的两处(`lottery.ts` 结算入账 / 整期冲正)**在循环外按游戏码解析一次**
 * —— 归属只由(租户, 游戏码, kind)决定、与用户无关,逐笔查库会把整期结算拖垮。
 */
export function xpForBet(
  tenant: Tenant | null | undefined, gameCode: string, betCents: bigint, scope: CoefScope,
): bigint {
  if (betCents <= 0n) return 0n;
  return effectiveTurnoverOf(tenant?.config, gameCode, betCents, scope);
}

// Parse one layer's rebate knob into a valid RebateConfig, or null if absent/invalid.
// Guards: tiered requires daily mode + a non-empty tiers array; matrix requires a
// matrix object. Falls through (null) on anything malformed so lower layers apply.
function readRebate(k?: Knobs): RebateConfig | null {
  const r = k?.rebate as Record<string, unknown> | undefined;
  if (!r || typeof r !== 'object') return null;
  const mode = r.mode === 'realtime' ? 'realtime' : r.mode === 'daily' ? 'daily' : null;
  if (!mode) return null;
  const pricing = r.pricing === 'tiered' ? 'tiered' : r.pricing === 'matrix' ? 'matrix' : 'matrix';
  if (pricing === 'tiered') {
    if (mode !== 'daily') return null; // 阶梯仅日结(实时+阶梯需日终补差,禁用)
    const tiers = Array.isArray(r.tiers)
      ? (r.tiers as unknown[]).map((t) => t as Record<string, unknown>)
          .filter((t) => Number.isFinite(Number(t.minCents)) && Number.isFinite(Number(t.bps)))
          .map((t) => ({ minCents: Math.max(0, Math.floor(Number(t.minCents))), bps: Math.max(0, Math.min(10000, Math.floor(Number(t.bps)))) }))
      : [];
    if (tiers.length === 0) return null;
    return { mode, pricing, tiers };
  }
  if (!r.matrix || typeof r.matrix !== 'object') return null;
  const matrix: Record<string, number> = {};
  for (const [lvl, v] of Object.entries(r.matrix as Record<string, unknown>)) {
    const n = Math.floor(Number(v));
    if (Number.isFinite(n)) matrix[lvl] = Math.max(0, Math.min(10000, n));
  }
  if (Object.keys(matrix).length === 0) return null;
  return { mode, pricing: 'matrix', matrix };
}

/**
 * 旧模型下这款游戏的返水配置 **+ 是哪一层定的价**(2026-08-28 随厂商层加入)。
 *
 * ⚠️ **2026-09-08(T13)起唯一的消费方是 `scripts/materialize-venues.ts`。**
 * 返水计提早已改按场馆分桶(T04),不再经这里 —— 物化脚本要的是「切换前这款游戏
 * 按旧链算出来是什么价、由哪一层定的」,拿它与新场馆表逐款对照(PRD §3.8)。
 *
 * 所以**层的先后顺序在这里仍然承重**:取错层 = 报告说「逐位相同」而实际搬错了价,
 * 而 §3.8 那道「差异为零才许切换」的硬闸正是靠这份对照撑着。
 *
 * bucket 取值:游戏码 / 自建二级 id / 厂商 key / 一级分类 key / `'default'`。
 */
export function rebateSource(
  tenant: Tenant | null | undefined, gameCode: string, keys?: PlaneKeys,
): { cfg: RebateConfig | null; bucket: string } {
  const p = planeCfg(tenant);
  const own = readRebate(p.games?.[gameCode]);
  if (own) return { cfg: own, bucket: gameCode };
  const sc = keys?.subcat ? readRebate(p.subcats?.[keys.subcat]) : null;
  if (sc) return { cfg: sc, bucket: keys!.subcat! };
  const ve = keys?.vendor ? readRebate(p.vendors?.[keys.vendor]) : null;
  if (ve) return { cfg: ve, bucket: keys!.vendor! };
  const gr = keys?.group ? readRebate(p.groups?.[keys.group]) : null;
  if (gr) return { cfg: gr, bucket: keys!.group! };
  const d = readRebate(p.default);
  if (d) return { cfg: d, bucket: 'default' };
  return { cfg: null, bucket: 'default' };
}

// ── 层的枚举:**层是数据,不是几段写死的分支**(2026-09-05 收口)────────────────
//
// ⚠️ **勘误(2026-09-08,T13)**:本节原来还有 `REBATE_LAYERS` / `RebateRowKey` /
// `rebateRowKeys` / `planeKeysOfRow`,用来算「玩家返水比例表要列哪些行」。返水改按
// 场馆定价(T04)之后玩家那张表的行来自 `RebateVenue`,那几个导出**零消费方**,已删。
// 留下的 `rebateKeysOf` 是**物化脚本**在用:它要知道旧配置里自建二级那一层显式配过
// 哪些 key,好把它们搬成场馆行(`materialize-venues.ts`)。
//
// 那个缺陷类(运营配了费率、计提照用,而玩家表里没有这一行)没有消失、只是换了载体 ——
// 继任守卫是 `test/rebatePlayerView.test.ts` ①,那边**喂数据真跑**:启用的场馆行逐一
// 出现在玩家比例表里,多一行少一行都看得出来。

/** 一个定价层。**与 `PlaneKeys` 同一套 key** —— 加一层只会加在那里,不会只加在这里。 */
export type RebateLayer = keyof PlaneKeys;

// 层 → 它在配置里那张表。**只有这一处知道层与字段名的对应关系。**
const LAYER_KNOBS: Record<RebateLayer, (p: PlaneCfg) => Record<string, Knobs> | undefined> = {
  group: (p) => p.groups,
  vendor: (p) => p.vendors,
  subcat: (p) => p.subcats,
};

/** 某一层里**显式配了返水费率**的 key(配了但解析不出合法档的不算 —— 那一层会被跳过)。 */
export function rebateKeysOf(tenant: Tenant | null | undefined, layer: RebateLayer): string[] {
  return Object.entries(LAYER_KNOBS[layer](planeCfg(tenant)) ?? {})
    .filter(([, v]) => readRebate(v))
    .map(([k]) => k);
}

// Read one layer's wagerBps (coerce string; clamp [0,10000]); null if absent/invalid
// so resolution falls through — same discipline as readXpBps.
function readWagerBps(k?: Knobs): number | null {
  const raw: unknown = k?.wagerBps;
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(10000, n));
}

/** 某个旋钮对某款游戏**最终生效的值**,以及它来自哪一层。
 *
 *  存在的理由是一次真实的误配(2026-07-25):运营只给两款游戏配了经验/打码,
 *  以为"没配的游戏就没有贡献",实际未配 = 100%(三层都没值时的兜底)。三层继承在
 *  脑子里跑一遍很容易跑错,而配错的后果是钱 —— 所以后台必须**直接把生效值列出来**,
 *  不能只给三个各自独立的输入框让人自己推导。
 *
 *  与 gameXpBps / gameWagerBps 共用 read* 解析器,**不是第二份实现** —— 展示值与
 *  发放值一旦是两套代码,就一定会漂移,而漂移后后台显示的正是"看起来对的错值"。 */
export function effectiveKnob(
  tenant: Tenant | null | undefined,
  knob: 'xp' | 'wager',
  gameCode: string,
  keys?: PlaneKeys,
): { bps: number; from: 'game' | 'subcat' | 'vendor' | 'group' | 'default' | 'fallback' } {
  const p = planeCfg(tenant);
  const read = knob === 'xp' ? readXpBps : readWagerBps;
  const g = read(p.games?.[gameCode]);
  if (g !== null) return { bps: g, from: 'game' };
  // **厂商层必须排在分组之前**,且它的 `from` 要能与分组区分开 ——
  // 这个返回值就是后台「生效值」那一列的来源标签,把厂商层的值标成「分组」的话,
  // 运营会去改分组费率、改完发现没变,而两处都不报错。
  const sc = keys?.subcat ? read(p.subcats?.[keys.subcat]) : null;
  if (sc !== null) return { bps: sc, from: 'subcat' };
  const ve = keys?.vendor ? read(p.vendors?.[keys.vendor]) : null;
  if (ve !== null) return { bps: ve, from: 'vendor' };
  const gr = keys?.group ? read(p.groups?.[keys.group]) : null;
  if (gr !== null) return { bps: gr, from: 'group' };
  const d = read(p.default);
  if (d !== null) return { bps: d, from: 'default' };
  return { bps: 10000, from: 'fallback' }; // 五层都没配 = 100%
}

/**
 * 一笔奖金发放时要冻结的打码范围 —— **2026-09-07 战役 T09 起产 v2**(PRD §3.4)。
 *
 * 旧形状是这一层五层继承链的快照(`{default, groups, vendors, subcats, games}`);
 * 新形状是 `{ v: 2, venues, excluded, coef }`,行是**场馆**,与返水同一张表。
 *
 * ⚠️ **恒返回对象,不再返回 null。** 旧实现「一层都没配就返回 null」是对的 ——
 * 那时 null 的含义正好是「全游戏 100%」,与不配等价。v2 下这两件事**不再等价**:
 * 空快照仍然要按场馆算(归不到场馆的游戏 0%),而没有快照是全游戏 100%。
 * 沿用旧写法的形态是:没配过 `wager` 的租户永远拿不到新规则,而后台看着一切正常。
 */
export function wagerScopeSnapshot(tenant: Tenant | null | undefined): WagerScopeV2 {
  return wagerScopeV2Of(tenant?.config);
}

/**
 * **读侧**:四个下注调用点在打开下注事务**之前**解析好、传给 `bonus.recordWagering` 的
 * 那份「租户当前打码配置」(战役「打码实时读配置」T02,PRD `2026-09-09-wagering-live-config`
 * §3.1 / §3.3d / §3.3e)。
 *
 * 🔴 **它与上面那个 `wagerScopeSnapshot` 只差一个 `null` 分支,而那个分支决定钱的方向** ——
 * 抽成一个函数不是为了省一行:四处各写一遍的话,只要有一处写成
 * `wagerScopeV2Of(tenant?.config)`,拿不到租户行时它就会产出一份**空快照**,而空快照的
 * 含义是「按场馆算」→ 归不到场馆的游戏 **0%**(fail-closed)。那与本函数要的
 * `undefined`(= 「配置取不到」那一档,**100% + 一条 warn**)方向正好相反,
 * 且**返回值上完全看不出来**:两者都是"有一份配置",只是一份是空的。
 * 表现是「某条通道的玩家在故障期间打码永久不推进」,而流水已写、退不回来。
 *
 * · `tenant` 有值      —— 按它当前的配置算(**实时**,不再读那笔奖金发放时冻结的快照);
 * · `tenant` 为 null/undefined —— **`undefined`**:一次临时故障,不是一个配置状态。
 *
 * 写侧(发放时冻结)仍然是 `wagerScopeSnapshot`,**两者不许互相替代**:
 * 停写会把「活动选了全部游戏」(`null`)与「跟随配置」两档合并掉(PRD §3.5)。
 */
export function liveWagerConfig(tenant: Tenant | null | undefined): WagerScopeV2 | undefined {
  return tenant ? wagerScopeV2Of(tenant.config) : undefined;
}

/** L3 规则的 `params.wageringScope` → 发放时要落到 BonusGrant 的快照。
 *
 *  **三个执行器共用这一份实现**(promoExecutor / promoSweepExecutor / promoInvocationExecutor)。
 *  抽出来不是为了省两行:此前这一整条链**根本没接**——DSL 有字段、注释当真配置解释,
 *  而三个执行器一次都没把它传给 `grantLockedBonus`。三处各写一遍的话,
 *  下一次"只改了两处"会以完全一样的形态复发,而且照旧是静默的(钱照发,只是打码口径不同)。
 *
 *  · `ALL_GAMES`  → undefined(bonus.ts 视作全游戏 100%,与旧行为逐字一致)。
 *                   **这一档 T09 一个字没改**:它是运营在活动里显式选的「全游戏」,
 *                   把它改成按场馆算等于替运营改了活动条款。
 *  · `GAME_PLANE` → 租户当前的打码贡献配置快照(T09 起是 v2 · 按场馆)。 */
export function promoWagerScope(
  scope: 'ALL_GAMES' | 'GAME_PLANE',
  tenant: Tenant | null | undefined,
): WagerScopeV2 | undefined {
  if (scope !== 'GAME_PLANE') return undefined;
  return wagerScopeSnapshot(tenant);
}

// ⚠️ **`AnyWagerScope`(v1∪v2)· `resolveWagerContrib`(按 `v` 分流)· `resolveWagerBpsFromScope`
// (五层旧解析器)三个已于 2026-09-09 战役「打码实时读配置」T01 删除**,理由见文件头第 ① 条。
// 取值现在只有一条:`wagerVenueSpec.wagerContribOf`(三档)→ `resolveWagerBpsV2`。
// 快照的**类型**因此收敛成 `WagerScopeV2` 一种(库里存量行仍可能是别的形状,但没人再解析它)。

// One bonus grant's FIFO wagering step for a bet (PRD §3.5, pure/testable). Given the
// bet's still-unconsumed raw turnover `remaining`, the grant's outstanding `need`, and
// the game's contribution `contribBps`:
//   有效推进 = min(remaining × contribBps/10000, need)
//   消费原值 = 有效推进 ÷ (contribBps/10000)      (both BigInt floor)
// contribBps 0 → 该礼金对此游戏不计,progress/consume 都为 0(跳过顺延)。100% → 与旧行为
// 一致(progress = consume = min(remaining, need))。向下取整保证折算消费不放大。
export function scopedWagerStep(remaining: bigint, need: bigint, contribBps: number): { progress: bigint; consume: bigint } {
  if (remaining <= 0n || need <= 0n || contribBps <= 0) return { progress: 0n, consume: 0n };
  const bps = BigInt(Math.min(10000, contribBps));
  const capacity = (remaining * bps) / 10000n; // 本笔剩余原值最多能推进多少
  const progress = capacity < need ? capacity : need;
  if (progress <= 0n) return { progress: 0n, consume: 0n };
  const consume = (progress * 10000n) / bps; // 折回消费的原值(≤ remaining)
  return { progress, consume: consume < remaining ? consume : remaining };
}
