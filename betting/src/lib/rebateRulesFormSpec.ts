// 「返水规则」页上 **config ↔ 表单** 的换算(纯层:无 IO、无 `server-only`)。
// PRD `2026-09-07-rebate-venue-split` §3.3;战役 T04。与 `gamePlaneKnobSpec` 同一个理由:
// 留在 `'use client'` + antd 的页面文件里等于**零覆盖**,而这里的每一条都直接决定钱。
//
// ── 这个文件承重的四条 ──────────────────────────────────────────────────────
// ① **每格都写出来**:`matrixFormToConfig` 会把表里**每一个** (场馆 × 等级) 都写进
//    配置,包括值是 0 的格子。PRD §3.3 要求「每格必填、每格真值」,而 0 是真值 ——
//    省掉 0 的格子会让「这一行没定价」和「这一行定价为 0」在存储上长得一模一样,
//    而这两件事在计提侧的结果不同(前者不计提、后者计提一行返水 0,见 `rebateVenueSpec`)。
// ② **日封顶的初值必须是「真正生效的那个数」**,不是 config 里那一格。没配过的档位
//    生效的是平台默认表(`dailyCapCentsFor` 的回退),页面显示 0 或空的话,运营会以为
//    「本站不限」,而实际截断在 $50 —— 页面与引擎两个数,两处代码单看都对。
// ③ **比例以 % 编辑、存 bps;金额以 $ 编辑、存分。** 换算一律 `Math.round`,并夹进合法区间。
//    夹是有意的:越界值是有人手填的意图,夹住保留方向;而写进配置的必须是取值层认得的数。
// ④ **不许在这里判「能不能切模式」**。那条判据在 `rebateVenueSpec.realtimeVenuesBlockingTiered`,
//    页面与(将来的)接口共用一份 —— 各写一遍的形态是页面放行、保存被拒,或者反过来。
//
// ⑤ 2026-09-09(T07)起这里还装**这一页的呈现判定**:「当前生效的定价模式」(`pricingStatus`)。
//    它不是换算,但同样是**只有跑一遍才验得了**的口径 —— 留在页面文件里就是零覆盖,
//    而把生效模式读成表单值这种失败不会报错、页面看起来完全正常。
//    ⚠️ **勘误(T09,2026-09-09)**:本条原来还列着场馆树的装配 `rebateVenueTree`。
//    它已**搬去 `venueGroupSpec` 并改名 `buildVenueTree`**(那里本来就住着分组口径),
//    这里**不留转调**:留一个同义的第二入口,下一个人 grep 到的是壳、改的也可能是壳,
//    而收成一份要防的正是「同一件事有两个名字」。装配的行为断言跟着搬到
//    `test/venueGroupSpec.test.ts`,这一页的接线断言仍在 `test/rebateVenueSpec.test.ts`。
import {
  dailyCapCentsFor, rebatePricingOf,
  type RebateBlock, type RebatePricing, type RebateTier,
} from './rebateVenueSpec';

export const BPS_MAX = 10_000;

/** % → bps(万分比)。夹进 [0, 10000];非数字当 0。 */
export function pctToBps(pct: unknown): number {
  const n = Number(pct);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(BPS_MAX, Math.round(n * 100)));
}

/** bps → %(用于回显)。 */
export function bpsToPct(bps: unknown): number {
  const n = Number(bps);
  return Number.isFinite(n) ? n / 100 : 0;
}

/** $ → 分。夹到非负;非数字当 0。 */
export function usdToCents(usd: unknown): number {
  const n = Number(usd);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.round(n * 100));
}

/** 分 → $。 */
export function centsToUsd(cents: unknown): number {
  const n = Number(cents);
  return Number.isFinite(n) ? n / 100 : 0;
}

/** 表单里的矩阵:`[场馆key][等级字符串] = 百分比`。 */
export type MatrixForm = Record<string, Record<string, number>>;
/** 表单里的阶梯:`[场馆key] = [{ 门槛美元, 费率百分比 }]`。 */
export type TierForm = Record<string, { fromUsd: number; pct: number }[]>;

/**
 * 矩阵回显。**没配过的格子回显 0**,不是空 —— 空格子在保存时会变成 0,
 * 中间那一步「运营以为留空 = 继承上层」正是旧五层继承留下的直觉,新模型没有上层。
 */
export function matrixFormFromBlock(block: RebateBlock, venueKeys: readonly string[], levels: readonly number[]): MatrixForm {
  const out: MatrixForm = {};
  for (const v of venueKeys) {
    const row: Record<string, number> = {};
    for (const l of levels) row[String(l)] = bpsToPct(block.matrix?.[v]?.[String(l)] ?? 0);
    out[v] = row;
  }
  return out;
}

/** 矩阵落库。**每格都写**(含 0),见文件头 ①。 */
export function matrixFormToConfig(form: MatrixForm): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const [venue, row] of Object.entries(form)) {
    const cells: Record<string, number> = {};
    for (const [lvl, pct] of Object.entries(row)) cells[lvl] = pctToBps(pct);
    out[venue] = cells;
  }
  return out;
}

/**
 * 阶梯回显。**只回显真配过档位的场馆** —— 阶梯与矩阵不同,没有「每格」这回事:
 * 一个场馆可以一档都不配,那就是这一行在阶梯模式下不定价(不计提)。
 * 给每个场馆预填一个空档会把「没配」变成「配了一档 0 起 0%」,那是两回事。
 */
export function tierFormFromBlock(block: RebateBlock, venueKeys: readonly string[]): TierForm {
  const out: TierForm = {};
  for (const v of venueKeys) {
    const rows = block.tiers?.[v];
    if (!Array.isArray(rows) || rows.length === 0) continue;
    out[v] = rows.map((t) => ({ fromUsd: centsToUsd(t.minCents), pct: bpsToPct(t.bps) }));
  }
  return out;
}

/**
 * 阶梯落库。**按门槛升序排好再存**,并丢掉空行。
 * 排序不是洁癖:`rebate.rebateRateBps` 自己会排一遍,但页面上乱序显示会让运营
 * 读不出「达到的最高档全额适用」这条规则,改错的概率高得多。
 */
export function tierFormToConfig(form: TierForm): Record<string, RebateTier[]> {
  const out: Record<string, RebateTier[]> = {};
  for (const [venue, rows] of Object.entries(form)) {
    if (!rows || rows.length === 0) continue;
    out[venue] = rows
      .map((r) => ({ minCents: usdToCents(r.fromUsd), bps: pctToBps(r.pct) }))
      .sort((a, b) => a.minCents - b.minCents);
  }
  return out;
}

/**
 * 日封顶回显 —— **取「真正生效的那个数」**,见文件头 ②。
 * 每一档都给一个数,页面上没有空格子;保存后它们成为本站的显式配置。
 */
export function capFormFromBlock(block: RebateBlock, levels: readonly number[]): number[] {
  return levels.map((l) => centsToUsd(dailyCapCentsFor(block, l)));
}

/** 日封顶落库(下标 = 等级,单位分)。 */
export function capFormToConfig(usd: readonly number[]): number[] {
  return usd.map(usdToCents);
}

// ── T07(2026-09-09):返水规则页的呈现判定(树的装配已于 T09 搬去 venueGroupSpec)──

/** 定价模式给运营看的名字。**只有这一份** —— Segmented 与「当前生效」都读它,各写一遍会分叉。 */
export const PRICING_LABEL: Record<RebatePricing, string> = {
  matrix: '按等级矩阵',
  tiered: '按打码阶梯',
};

export interface PricingStatus {
  /** **此刻真正在计提的那一种** —— 取自已存配置,不是页面上选着的那个。 */
  effective: RebatePricing;
  /** 表单选的与已生效的不是同一种(= 改了还没保存)。 */
  dirty: boolean;
}

/**
 * 「当前生效的定价模式」(T07,PO 2026-09-09 实机提)。
 *
 * ⚠️ **第一个参数收的是已存的配置块,不是页面上那个 `mode`** —— 这一页有一条既有设计:
 * 切模式时**两套数据都提交、只有一套生效**(PRD §3.3「方便来回试」),所以页面上的
 * `Segmented` 显示的是**表单**状态。拿它当「当前生效」的形态是:运营切了模式没保存,
 * 页面却写着「当前生效:按打码阶梯」,而计提侧还在按矩阵算 —— 页面与引擎两个答案,
 * 两处代码单看都对。收配置块而不是收一个模式字符串,是为了让这个错**在类型上就写不出来**。
 */
export function pricingStatus(saved: RebateBlock, form: RebatePricing): PricingStatus {
  const effective = rebatePricingOf(saved);
  return { effective, dirty: form !== effective };
}
