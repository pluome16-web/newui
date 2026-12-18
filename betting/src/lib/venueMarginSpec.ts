// 场馆「利润空间」的判定口径(纯层:无 IO、无 `server-only`,所以能真跑单测)。
// PRD `docs/prd/2026-09-17-venue-margin.md`;ADR-52(推广返佣改造第 2 项)。
//
// ── 这个文件回答四件事 ──────────────────────────────────────────────────────
//   ① 这一行场馆的利润空间从哪来:自动(全是自研,取庄家优势)/ 运营填的 / 未填;
//   ② 这一行的返水最高档、这一行里最高的有效投注系数;
//   ③ 返水加推广比例(乘系数后)有没有超过利润空间;
//   ④ 页面顶部两条汇总怎么数、接口收到的利润空间哪些丢掉、哪些越界。
//
// ⚠️ **判定只在这里一份**:返水规则页、租户配置接口、以及第 3 项的推广佣金约束都调它。
//    各算一遍的形态是「页面说没超、佣金校验说超了」,两处代码单看都对。
//
// ⚠️ **利润空间按「原始注额」定义,返水按「有效投注」计**(返水计提乘系数,`rebateAccrual.ts`)。
//    所以比较时返水比例要先乘系数 —— 少乘一次,系数打了五折的场馆会被误报超额。
import { rebatePricingOf, isRebateExcluded, type RebateBlock } from './rebateVenueSpec';

export const MARGIN_BPS_MAX = 10_000;

/**
 * 每行场馆的**取数料**(服务端 `venueMarginFacts` 查出来,页面与接口共用)。
 * 类型放在纯层:客户端组件要用它,而从带 `server-only` 的文件引类型会让打包面守卫起疑。
 */
export interface VenueMarginFacts {
  /** 全是自研游戏时的自动值(万分比);否则 null。 */
  autoBps: number | null;
  /** 列得清的成员(单游戏行 / 指定游戏行 / 平台伪厂商行);列不清为 null。 */
  members: string[] | null;
  /** 该行行价(没配 = 10000)。 */
  rowCoefBps: number;
  /** 落在这一行的逐游戏系数例外。 */
  exceptions: { gameCode: string; bps: number }[];
}

/** 一行场馆的利润空间来源。`set` 的 0 是真值(这个场馆平台不赚钱),与 `unset` 不是一回事。 */
export type MarginSource =
  | { kind: 'auto'; bps: number }
  | { kind: 'set'; bps: number }
  | { kind: 'unset' };

/** 利润空间的合法值:0~10000 的整数。 */
export function isValidMarginBps(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MARGIN_BPS_MAX;
}

/**
 * 全是自研游戏的场馆行,自动取其中**最小**的庄家优势;否则 `null`(由运营填)。
 *
 * `members = null` 表示**成员说不清**(三方厂商行、自建分类行里可能混着三方游戏)——
 * 说不清就不自动,方向是「要运营填」,而不是拿自研的优势去代表三方。
 * 空成员同样不自动(PRD §3.2:空场馆按「其余」处理)。
 */
export function autoMarginBps(
  members: readonly string[] | null,
  edgeOf: (gameCode: string) => number | undefined,
): number | null {
  if (members === null || members.length === 0) return null;
  let min: number | null = null;
  for (const code of members) {
    const e = edgeOf(code);
    if (!isValidMarginBps(e)) return null;
    min = min === null ? e : Math.min(min, e);
  }
  return min;
}

/**
 * 这一行的利润空间。**自动值压过存值**:场馆构成从「可填」变成「全自研」时,
 * 配置里可能残留以前填的数,读取一律按当前构成判(PRD §3.2),残留键由接口下次保存时丢掉。
 * 存值乱码(绕过接口的写入)按「未填」处理 —— 未填只是不参与「返水 + 推广佣金是否超过利润空间」的判定(不标红),
 * **返水与推广佣金照常计**(PRD `2026-09-17-referral-turnover-commission` K-4:未填照常计佣;结算代码不读利润空间)。
 * 勘误(2026-09-17 关卡验收 N-4):此处原写「未填的场馆不产生推广佣金」,与已定口径相反。
 */
export function marginOf(block: RebateBlock, venueKey: string, autoBps: number | null): MarginSource {
  if (autoBps !== null) return { kind: 'auto', bps: autoBps };
  const v = block.venueMarginBps?.[venueKey];
  return isValidMarginBps(v) ? { kind: 'set', bps: v } : { kind: 'unset' };
}

/**
 * 这一行的返水最高档(万分比)。
 * 矩阵:**只看当前 VIP 等级表里存在的等级** —— 已删等级留在矩阵里的旧值不算(否则误报)。
 * 阶梯:所有档里的最大值。没定价 = 0。
 */
export function maxRebateBps(
  row: { pricing: 'matrix' | 'tiered'; matrixRow?: Record<string, number>; tierRow?: readonly { bps: number }[] },
  levels: readonly number[],
): number {
  let max = 0;
  if (row.pricing === 'tiered') {
    for (const t of row.tierRow ?? []) if (Number.isFinite(t.bps) && t.bps > max) max = t.bps;
    return max;
  }
  for (const lv of levels) {
    const v = row.matrixRow?.[String(lv)];
    if (typeof v === 'number' && Number.isFinite(v) && v > max) max = v;
  }
  return max;
}

/**
 * 这一行里**最高**的有效投注系数:行价与行内**没被返水排除**的游戏的逐游戏例外取最大。
 * 取最大是有意偏严(PRD §3.3):只提示不拦,多提示一次好过漏掉一个超额。
 */
export function effectiveCoefBps(
  rowCoefBps: number,
  exceptions: readonly { gameCode: string; bps: number }[],
  isExcluded: (gameCode: string) => boolean,
): number {
  let max = rowCoefBps;
  for (const e of exceptions) {
    if (isExcluded(e.gameCode)) continue;
    if (e.bps > max) max = e.bps;
  }
  return max;
}

/** 成员列得清、且**全部**在返水排除名单里 → 这一行不返水,不判超额。成员列不清时判(偏严)。 */
export function allMembersExcluded(members: readonly string[] | null, isExcluded: (gameCode: string) => boolean): boolean {
  return members !== null && members.length > 0 && members.every(isExcluded);
}

export interface MarginVerdict {
  /** 每 $1 原始注额的返水(万分比,展示用,已向下取整)。 */
  perStakeBps: number;
  /** 每 $1 原始注额的推广各级佣金合计(万分比,展示用,已向下取整;没配推广比例为 0)。 */
  referralPerStakeBps: number;
  /** 这一行的利润空间(万分比)。 */
  marginBps: number;
  over: boolean;
}

/**
 * 超额判定。未填利润空间 → `null`(不判)。
 * **比较用整数乘积,不用取整后的值**:`(返水 + 推广合计) × 系数 > 利润空间`。
 * 先各自向下取整再比,会把 100.5 ‱ 与利润空间 100 ‱ 判成「没超」。
 *
 * 勘误(2026-09-17,PO 实机核对后定「甲」):原来比的是「利润空间 × 安全比例(默认 70%)」,
 * 标签写「超过上限 0.70%」。PO 定删掉安全比例、直接和利润空间比,标签写「超过利润空间」——
 * 按安全比例判而标签说「超过利润空间」的话,70%~100% 那一段会说错。
 *
 * 推广比例单位是「每 $10,000 返多少分」= 万分之一基点(PRD 2026-09-17-referral-turnover-commission),
 * 所以返水侧 × 100 对齐后再相加。**返水规则页与推广设置页调的是这同一个函数**(PRD §3.6):
 * 两页各算一遍的形态是同一个场馆一页说超了、另一页说没超。活动加成不计入(接受的风险)。
 */
export function rebateOverMargin(a: {
  maxRebateBps: number; coefBps: number; margin: MarginSource;
  /** 推广各级比例合计(每 $10,000 返多少分)。不传 = 0。 */
  referralPerWan?: number;
}): MarginVerdict | null {
  if (a.margin.kind === 'unset') return null;
  const ref = a.referralPerWan ?? 0;
  const lhs = (a.maxRebateBps * 100 + ref) * a.coefBps;
  const rhs = a.margin.bps * MARGIN_BPS_MAX * 100;
  return {
    perStakeBps: Math.floor((a.maxRebateBps * a.coefBps) / MARGIN_BPS_MAX),
    referralPerStakeBps: Math.floor((ref * a.coefBps) / (MARGIN_BPS_MAX * 100)),
    marginBps: a.margin.bps,
    over: lhs > rhs,
  };
}

/** 超额红标的文案 —— 两页共用一句,不各写各的。 */
export function marginOverText(v: MarginVerdict): string {
  return v.referralPerStakeBps > 0
    ? `返水最高 ${marginPctText(v.perStakeBps)} + 推广合计 ${marginPctText(v.referralPerStakeBps)} 超过利润空间`
    : `返水最高 ${marginPctText(v.perStakeBps)} 超过利润空间`;
}

/**
 * 按**已保存**的返水配置算出每个场馆判超额要的料(推广设置页用:那一页不编辑返水,
 * 返水那一半取库里的真值;返水规则页编辑中的表单自己算,调的是同一组纯函数)。
 */
export interface SavedVenueMarginInput { source: MarginSource; maxRebateBps: number; coefBps: number; allExcluded: boolean }
export function savedVenueMarginInput(
  block: RebateBlock, venueKey: string, facts: VenueMarginFacts | undefined, levels: readonly number[],
): SavedVenueMarginInput {
  const isExcl = (code: string) => isRebateExcluded(block, code);
  const pricing = rebatePricingOf(block);
  const maxBps = pricing === 'matrix'
    ? maxRebateBps({ pricing: 'matrix', matrixRow: block.matrix?.[venueKey] ?? {} }, levels)
    : maxRebateBps({ pricing: 'tiered', tierRow: block.tiers?.[venueKey] ?? [] }, levels);
  return {
    source: marginOf(block, venueKey, facts?.autoBps ?? null),
    maxRebateBps: maxBps,
    coefBps: effectiveCoefBps(facts?.rowCoefBps ?? 10_000, facts?.exceptions ?? [], isExcl),
    allExcluded: allMembersExcluded(facts?.members ?? null, isExcl),
  };
}

/**
 * 顶部两条汇总(PRD §3.4)。
 * 未填:启用中、非自动、未填 —— 与表格里显示「未填」的行一一对应。
 * 超额:启用中、带红标 —— **含自动行**(自研场馆返水超过庄家优势正是最该暴露的超额)。
 */
export function marginSummary(rows: readonly { enabled: boolean; source: MarginSource; over: boolean }[]): {
  unset: number; over: number;
} {
  let unset = 0;
  let over = 0;
  for (const r of rows) {
    if (!r.enabled) continue;
    if (r.source.kind === 'unset') unset++;
    if (r.over) over++;
  }
  return { unset, over };
}

/**
 * 接口收到的 `venueMarginBps` 怎么落:
 * · 自动行的键 **丢掉、不拒绝**(残留键在页面上是只读格,运营清不掉;整笔拒绝会让整页返水规则从此存不了);
 * · 非自动行的值不是 0~10000 的整数 → 列进 `invalid`,由接口拒绝并说出行名。
 */
export function sanitizeVenueMargins(
  input: Record<string, unknown>,
  autoKeys: ReadonlySet<string>,
): { kept: Record<string, number>; dropped: { venueKey: string; value: unknown }[]; invalid: string[] } {
  const kept: Record<string, number> = {};
  const dropped: { venueKey: string; value: unknown }[] = [];
  const invalid: string[] = [];
  for (const [k, v] of Object.entries(input)) {
    if (autoKeys.has(k)) { dropped.push({ venueKey: k, value: v }); continue; }
    if (!isValidMarginBps(v)) { invalid.push(k); continue; }
    kept[k] = v;
  }
  return { kept, dropped, invalid };
}

/** 万分比 → 「1.20%」(只用于展示)。 */
export function marginPctText(bps: number): string {
  return `${(bps / 100).toFixed(2)}%`;
}
