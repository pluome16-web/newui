// 存量费率**物化进场馆网格**的判定口径(纯层:无 IO、无 prisma、无 `server-only`,
// 所以能真跑单测)。PRD `docs/prd/2026-09-07-rebate-venue-split.md` §3.8;战役 T06。
//
// ── 这个文件回答四件事 ──────────────────────────────────────────────────────
//   ① 两份返水配置**是不是逐位相同**(规范签名);
//   ② 一行场馆该按哪一份价(它收着的游戏旧价不一致时,谁留下、谁被拆出去);
//   ③ 全站定价模式(矩阵 / 阶梯)该选哪个,少数派是谁;
//   ④ 一条逐游戏覆盖按 PRD §3.8 转换表该转成**系数**还是**`games` 场馆行**。
//
// ── 为什么长在 `scripts/` 而不是 `src/lib/` ────────────────────────────────
// 它只服务于那个一次性物化脚本,**没有任何运行时代码读它**。放进 `src/lib/` 的代价是
// 把一次性迁移工具永久挂进运行时清单(`docs/modules.md` 的 AUTO 块)与两条源码守卫的
// 扫描面(打包边界、租户作用域)—— 那两条扫的是"会被部署出去的东西"。
// 先例:`scripts/release-notes-env.mjs` / `scripts/staged-imports-resolve.mjs`,
// 同样是"脚本专用的纯判定 + `test/` 里的行为断言"。
//
// ⚠️ **费率算术不在这里** —— `rebateRateBps` / `computeRebate` 在 `src/lib/rebate.ts`,
//    系数乘法在 `src/lib/turnoverCoef.ts`。本文件**调用**它们,绝不照抄一份:
//    照抄的形态是"对照报告说逐位相同,而计提按另一套算" —— 报告是本单唯一的交付物,
//    它自己算错的话,那道切换硬闸就变成一句永远为真的话。
import { rebateRateBps, computeRebate } from '../src/lib/rebate';
import { effectiveTurnoverCents, COEF_FULL_BPS } from '../src/lib/turnoverCoef';

/** 一份返水配置。字段与 `gamePlane.RebateConfig` / `rebateVenueSpec.VenueRateConfig` 一致。 */
export interface RebateCfgLike {
  mode: 'realtime' | 'daily';
  pricing: 'matrix' | 'tiered';
  matrix?: Record<string, number>;
  tiers?: { minCents: number; bps: number }[];
}

/** 缺格补 0 —— `rebateRateBps` 对缺失的等级就是按 0 算,签名必须与它同口径。 */
export function normalizeMatrix(cfg: RebateCfgLike, levels: readonly number[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of levels) out[String(l)] = cfg.matrix?.[String(l)] ?? 0;
  return out;
}

/** 阶梯规范化:按门槛升序(`rebateRateBps` 自己也排序,签名要与它看到的顺序一致)。 */
export function normalizeTiers(cfg: RebateCfgLike): { minCents: number; bps: number }[] {
  return [...(cfg.tiers ?? [])].sort((a, b) => a.minCents - b.minCents || a.bps - b.bps);
}

/**
 * 规范签名:**两份配置行为逐位相同 ⇔ 签名相同**。
 *
 * 结算方式(`mode`)进签名 —— 实时改日结是玩家能感觉到的变化(下注即到账 → 次日),
 * 只比费率的话这一类会静默溜过对照报告。
 */
export function rebateSignature(cfg: RebateCfgLike | null, levels: readonly number[]): string {
  if (!cfg) return '(无返水)';
  if (cfg.pricing === 'tiered') {
    return `daily|tiered|${normalizeTiers(cfg).map((t) => `${t.minCents}:${t.bps}`).join(',')}`;
  }
  const m = normalizeMatrix(cfg, levels);
  return `${cfg.mode}|matrix|${levels.map((l) => m[String(l)]).join(',')}`;
}

// ── ② 一行场馆按哪一份价 ───────────────────────────────────────────────────

export interface VenueMember { gameCode: string; cfg: RebateCfgLike | null }

export interface VenuePricePick {
  /** 这一行采用的配置(null = 这一行不进价目表 → 不计提,**不是**费率兜底)。 */
  cfg: RebateCfgLike | null;
  sig: string;
  /** 采用这份价的游戏数。 */
  count: number;
  /** 旧价与多数派不同的成员 —— 它们必须被拆成自己的 `games` 行,否则对照报告会红。 */
  outliers: VenueMember[];
}

/**
 * 这一行收着的游戏旧价不一致时,谁留下。
 *
 * **按游戏数取多数派**,并列时取签名字典序最小的那一个 —— 这不是兜底,是**去随机性**:
 * 同一份输入每次算出同一个答案,否则重跑一次就会换一批被拆出去的游戏,
 * 而"这一行今天叫什么价"会随遍历顺序漂(与 `venueSpec.venueOf` 那条同一个理由)。
 */
export function pickVenuePrice(members: readonly VenueMember[], levels: readonly number[]): VenuePricePick {
  const groups = new Map<string, { cfg: RebateCfgLike | null; members: VenueMember[] }>();
  for (const m of members) {
    const sig = rebateSignature(m.cfg, levels);
    const g = groups.get(sig) ?? { cfg: m.cfg, members: [] };
    g.members.push(m);
    groups.set(sig, g);
  }
  let bestSig = '(无返水)';
  let best = { cfg: null as RebateCfgLike | null, members: [] as VenueMember[] };
  for (const [sig, g] of [...groups].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (g.members.length > best.members.length) { bestSig = sig; best = g; }
  }
  const outliers: VenueMember[] = [];
  for (const [sig, g] of groups) if (sig !== bestSig) outliers.push(...g.members);
  outliers.sort((a, b) => (a.gameCode < b.gameCode ? -1 : 1));
  return { cfg: best.cfg, sig: bestSig, count: best.members.length, outliers };
}

// ── ③ 全站定价模式 ────────────────────────────────────────────────────────

export interface GlobalPricingChoice {
  pricing: 'matrix' | 'tiered';
  /** 被这个选择甩下的游戏(它们的旧价是另一种定价模式)。**非空 = 切换闸不过。** */
  minority: string[];
}

/**
 * 全站二选一(PRD §3.3)。旧模型的定价模式是**逐层**的,新模型是**全站一个** ——
 * 所以一个租户同时存在矩阵与阶梯的存量配置时,**不可能逐位等价**。
 *
 * 这里按游戏数取多数派、把少数派原样交出去,**不静默丢弃**:
 * 少数派非空时对照报告必须显眼地红,由 PO 决定怎么处理(PRD §7「物化不等价 = 静默改价」)。
 * 并列时取 `matrix` —— 阶梯只支持日结(D-5),选它会把实时行一起改掉,方向更重。
 */
export function chooseGlobalPricing(entries: readonly VenueMember[]): GlobalPricingChoice {
  const byPricing = { matrix: [] as string[], tiered: [] as string[] };
  for (const e of entries) if (e.cfg) byPricing[e.cfg.pricing].push(e.gameCode);
  if (byPricing.tiered.length > byPricing.matrix.length) {
    return { pricing: 'tiered', minority: [...byPricing.matrix].sort() };
  }
  return { pricing: 'matrix', minority: [...byPricing.tiered].sort() };
}

// ── ④ PRD §3.8 转换表 ─────────────────────────────────────────────────────

export type ConversionKind = 'coef' | 'games_row';

export interface Conversion {
  kind: ConversionKind;
  /** `coef` 时的系数(万分比)。 */
  coefBps?: number;
  /** 为什么转成这个 —— 报告要说得出理由,不然 PO 只看到一个结论。 */
  why: string;
}

/**
 * 一条逐游戏覆盖该转成什么(PRD §3.8 转换表):
 *
 * | 逐游戏覆盖形态 | 转成 |
 * |---|---|
 * | 各等级**等比**降价 / 全 0 | 有效投注系数 |
 * | 非等比降价、任一等级加价、或无处可继承的自有费率 | `games` 场馆行 |
 *
 * **为什么只有等比降价能换成系数**:系数乘在流水上,对所有等级同比例;非等比的换成
 * 系数不可能逐位等价(PRD 原话)。
 *
 * ⚠️ 判定完还要**真算一遍**(`coefReproducesExactly`):系数与费率是**两次**向下取整
 * (`floor(bet×coef)` 再 `floor(×费率)`),而旧路径只有一次 —— 比例对得上不等于金额对得上。
 * 对不上就退回 `games` 行。这不是另立一条规则,是**执行 PRD 自己给的理由**
 * (「否则物化对照不可能差异为零」)。
 *
 * ⚠️⚠️ **实测结论(2026-09-07,T06):连最普通的「整表打五折」都常常对不上。**
 * 继承 30bps / 自有 15bps(正好 50%)在 **667 分**的注上旧得 1 分、新得 0 分;
 * 继承 90 / 自有 45 在 223 分上同样差 1 分。安不安全取决于费率与 10000 的整除关系,
 * 而那是**逐等级**的事 —— 十档里只要有一档不安全,整条覆盖就退回 `games` 行。
 * 所以这条「转成系数」的分支在真实费率表上**几乎总是不触发**。这不是缺陷:
 * `games` 场馆行对返水是逐位等价的,而系数**还会同时改掉打码与成长**(PRD §3.1 三方共读),
 * 退回去反而是更小的动作。PRD §3.8 那张表照写,只是它的第一行在现实里很少命中。
 */
export function classifyOverride(
  own: RebateCfgLike,
  inherited: RebateCfgLike | null,
  levels: readonly number[],
): Conversion {
  if (!inherited) return { kind: 'games_row', why: '无处可继承的自有费率' };
  if (own.pricing !== 'matrix' || inherited.pricing !== 'matrix') {
    return { kind: 'games_row', why: '阶梯定价没有「逐等级等比」这个概念' };
  }
  if (own.mode !== inherited.mode) return { kind: 'games_row', why: `结算方式不同(${own.mode} vs ${inherited.mode})` };

  const o = normalizeMatrix(own, levels);
  const i = normalizeMatrix(inherited, levels);
  const ov = levels.map((l) => o[String(l)]);
  const iv = levels.map((l) => i[String(l)]);

  for (const [k, v] of ov.entries()) {
    if (v > iv[k]) return { kind: 'games_row', why: `等级 ${levels[k]} 是加价(${v} > ${iv[k]})` };
    if (iv[k] === 0 && v !== 0) return { kind: 'games_row', why: `等级 ${levels[k]} 的继承值是 0,降不出这个数` };
  }
  if (ov.every((v) => v === 0)) {
    const conv: Conversion = { kind: 'coef', coefBps: 0, why: '各等级全 0' };
    return coefReproducesExactly(own, inherited, 0, levels) ? conv : { kind: 'games_row', why: '全 0 但金额对不上(取整)' };
  }

  const base = iv.findIndex((v, k) => v > 0 && ov[k] >= 0);
  if (base < 0) return { kind: 'games_row', why: '继承值全 0,算不出比例' };
  for (const [k, v] of ov.entries()) {
    // 交叉相乘判等比,**不做除法** —— 除法会引入浮点,而金额铁律禁止它参与判定。
    if (v * iv[base] !== ov[base] * iv[k]) {
      return { kind: 'games_row', why: `非等比降价(等级 ${levels[k]} 与等级 ${levels[base]} 的比例对不上)` };
    }
  }
  const num = ov[base] * COEF_FULL_BPS;
  if (num % iv[base] !== 0) return { kind: 'games_row', why: '等比,但比例不是整数万分比' };
  const coefBps = num / iv[base];
  if (!coefReproducesExactly(own, inherited, coefBps, levels)) {
    return { kind: 'games_row', why: `等比 ${coefBps / 100}%,但两次向下取整让金额对不上` };
  }
  return { kind: 'coef', coefBps, why: `各等级等比降到 ${coefBps / 100}%` };
}

/**
 * 系数路径与旧路径**在每一个注额上**都逐位同额吗。
 *
 * 旧:`floor(bet × 自有费率 / 10000)`;
 * 新:`floor(floor(bet × 系数 / 10000) × 继承费率 / 10000)` —— **两次向下取整**。
 * 比例判等只保证费率关系对,**保证不了金额**:实测反例 继承 32bps / 自有 2bps
 * (等比 6.25%)在 5000 分的注上旧得 1 分、新得 0 分。所以判完比例还要真算一遍。
 *
 * ⚠️ **扫 1..10000 就是穷尽,不是抽样。** `bet` 每加 10000,`bet×费率/10000` 恰好
 * 增加一个整数(费率是整数万分比),两边的小数部分**周期为 10000** —— 而两次取整的
 * 差异只由小数部分决定。所以第 10001 分的行为与第 1 分完全相同。
 * 早先这里写的是 7 个"大小不一的参考注额",而上面那个反例(5000)**不在里面** ——
 * 抽样式的探针在这一类判据上就是假守卫。
 */
export const COEF_CHECK_PERIOD = 10_000n;

export function coefReproducesExactly(
  own: RebateCfgLike,
  inherited: RebateCfgLike,
  coefBps: number,
  levels: readonly number[],
): boolean {
  for (const level of levels) {
    const ownBps = rebateRateBps(own as never, level, 0n);
    const inhBps = rebateRateBps(inherited as never, level, 0n);
    for (let bet = 1n; bet <= COEF_CHECK_PERIOD; bet++) {
      if (computeRebate(bet, ownBps) !== computeRebate(effectiveTurnoverCents(bet, coefBps), inhBps)) return false;
    }
  }
  return true;
}

// ── 对照 ──────────────────────────────────────────────────────────────────

export interface LevelDiff {
  level: number;
  oldBps: number;
  newBps: number;
  /** 参考注额下的返水额(分)。**系数折在新值里** —— 这是「逐位相同」的真正度量。 */
  oldCents: bigint;
  newCents: bigint;
}

export interface GameDiff {
  same: boolean;
  oldSig: string;
  newSig: string;
  levels: LevelDiff[];
}

/**
 * 一款游戏的旧生效值 vs 新生效值。
 *
 * `dailyTurnover` 只对阶梯定价有意义(矩阵不看它);报告对阶梯会用多个探针额各比一次。
 */
export function compareGame(args: {
  oldCfg: RebateCfgLike | null;
  newCfg: RebateCfgLike | null;
  newCoefBps: number;
  levels: readonly number[];
  betCents: bigint;
  dailyTurnoverCents: bigint;
}): GameDiff {
  const { oldCfg, newCfg, newCoefBps, levels, betCents, dailyTurnoverCents } = args;
  const out: LevelDiff[] = [];
  let same = true;
  for (const level of levels) {
    const oldBps = oldCfg ? rebateRateBps(oldCfg as never, level, dailyTurnoverCents) : 0;
    const newBps = newCfg ? rebateRateBps(newCfg as never, level, dailyTurnoverCents) : 0;
    const oldCents = oldCfg ? computeRebate(betCents, oldBps) : 0n;
    const newCents = newCfg ? computeRebate(effectiveTurnoverCents(betCents, newCoefBps), newBps) : 0n;
    if (oldCents !== newCents) same = false;
    out.push({ level, oldBps, newBps, oldCents, newCents });
  }
  const oldSig = rebateSignature(oldCfg, levels);
  const newSig = rebateSignature(newCfg, levels);
  // 签名不同但金额相同的情况**也算差异**:结算方式变了(实时→日结)玩家看得见,
  // 而按金额比是比不出来的。系数不为 100% 时签名天然不同,那一档由金额说了算。
  if (newCoefBps >= COEF_FULL_BPS && oldSig !== newSig) same = false;
  return { same, oldSig, newSig, levels: out };
}

// ── ⑤ 打码贡献:场馆价目与逐游戏覆盖的去向(战役 T11)────────────────────────

/** 100% = 一分不打折。与 `src/lib/wagerVenueSpec.WAGER_FULL_BPS` 同值 —— 那边是运行时的家。 */
const WAGER_FULL = 10_000;

/**
 * 一行场馆的打码贡献 —— **成员里的多数派**(并列取小的那个,去随机性,与
 * `pickVenuePrice` 同一条口径)。
 *
 * ⚠️ **投票用的不是游戏自己那一格,是它「去掉自己那一格之后继承到的值」**
 * (调用方传进来的就该是后者)。理由与返水的 `priceCfg` 同一条:逐游戏覆盖在新模型里
 * **没有等价落点**(PRD §3.8 把「按游戏的百分比」这一维整个消灭了),拿它顶成整行的价
 * = 同一行里的**别人**被静默改价,而两边代码单看都对。
 */
export function venueWagerMajority(votes: readonly number[]): number {
  const c = new Map<number, number>();
  for (const v of votes) c.set(v, (c.get(v) ?? 0) + 1);
  let best = WAGER_FULL, bestN = -1;
  for (const [v, n] of [...c].sort((a, b) => a[0] - b[0])) if (n > bestN) { best = v; bestN = n; }
  return best;
}

/**
 * 场馆价目表 → 落库的 `wager.byVenue`。🔴 **只存例外:等于 100% 的行一律不写。**
 *
 * 新模型的取值是「**缺 key = 100%**」(`wagerVenueSpec.venueWagerBps`),所以把 100%
 * 显式写满**是错的**,两个后果:
 * ① 它是块 A 裁决 **D-26 的镜像错误** —— 那次定的是「自动建出来的行不写显式值」,
 *    理由同样成立:留空才分得开「运营还没设」与「运营决定就是 100%」;
 * ② **页面会说假话** —— `pricedVenueCount` 数的是「定过价的行」(≠100% 的行),
 *    写满之后后台会显示「26 行里 26 行定过价」,而运营一行都没设过。
 *
 * 与表单侧的 `wagerVenueSpec.bpsFormToConfig` 是**同一条规则的两个入口**(那边是运营改价,
 * 这边是一次性物化)—— 改其中一个务必回头看另一个。
 */
export function wagerByVenueFrom(prices: readonly { key: string; bps: number }[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of prices) {
    const bps = Math.max(0, Math.min(WAGER_FULL, Math.floor(p.bps)));
    if (bps !== WAGER_FULL) out[p.key] = bps;
  }
  return out;
}

/**
 * 一条**逐游戏**打码覆盖该去哪(PRD §3.8 第 3 条)。
 *
 * · `0`   → **打码排除名单**(算流水、返水照返,但打码进度不推 —— 语义与「贡献 0%」一致);
 * · 非 0  → **只进报告,不自动搬**。新模型里没有「逐游戏的打码比例」这一维,
 *           它没有等价落点;编一个最像的落点(比如把整行场馆改成这个值)会改到
 *           同一行里其它游戏的钱。由 PO 逐条定。
 */
export function wagerOverrideDestination(bps: number): 'excluded' | 'report' {
  return bps === 0 ? 'excluded' : 'report';
}
