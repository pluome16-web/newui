import { RECON_RULE_REGISTRY } from './reconRuleRegistry';
import {
  isNewerRun, openCircuitKeys, resolveRunsRange, addDays,
  type ReconRunState, type RunsRange,
} from './reconRunsViewSpec';

/**
 * **对账总览 · 展示纯层**(T18 第①段,战役「对账优化」,PRD §5.1 T1 页)。无 IO、不带 `server-only`:
 * 读层 `reconOverview.ts`、接口、页面、单测与 E2E 读同一份。
 *
 * **总览只汇总、不判定、不处置**:每一格的四个数 / 平不平 / 金额不符都是各维度自己那一轮落好的(`ReconRun` /
 * `ReconBalanceSheet` / 法币日汇总读时聚合),这里只做四件事:
 * ① 一格取哪一行(按 (维度, 窗口) **跨轮次**取最新一行,含 T9c 回补的 `BACKFILL` 行 —— 与别的轮次一样按最新取,D-473);
 * ② 一天里几条链 / 几个通道汇成一格取**最差**(熔断 > 不一致 > 核不了 > 待判 > 一致);
 * ③ 维度卡片的**显示状态**(含降级黄:核不了占比 > 20% 或连续 2 轮核不了。只影响颜色与提示,不写库、不建单、不改判定);
 * ④ 没跑的日子**留空**(`null`),不画成一致;没有能力声明的对象显示「未接入对账」。
 *
 * ── 与各维度页是「两套并存」的一例(合入清单第 6 条)────────────────────────────────
 * - **共用的口径(只此一份)**:四个数 → 标签态 `reconRunState`、熔断「最新一条还开着」`openCircuitKeys`、
 *   「哪一行更新」`isNewerRun`(都在 `reconRunsViewSpec.ts`);调节表当前行 = 余额调节页 `loadClosePage` 的同一次读。
 * - **刻意不同的一半**:各维度页按 (窗口, 轮次) 一行、逐轮列出;总览按 (维度, 窗口) 一格、只取最新一轮 ——
 *   总览回答「这一天这个维度现在是什么结论」,不回答「每一轮是什么结论」。熔断按「这一天**任一轮次**有开着的熔断」算
 *   (比「最新那一轮的轮次」更严:T+1 熔断没放行、T+7 跑出一致时,总览仍是红的 —— 那张熔断还等着运营处理)。
 * - **收敛条件**:无。两种粒度各有读者;总览不许另算四个数 / 另判平不平。
 */

// ── 维度清单 ─────────────────────────────────────────────────────────────────────

/** 一个维度的结论从哪来:`run` = `ReconRun` · `sheet` = 调节表 · `daily` = 法币日汇总(读时聚合)· `batch` = 流水上传批次。 */
export type OverviewSource = 'run' | 'sheet' | 'daily' | 'batch';
export type OverviewFamily = 'crypto' | 'fiat';

export interface OverviewDimensionDef {
  dimension: string;
  label: string;
  source: OverviewSource;
  family: OverviewFamily;
  /** 出处页(卡片与日历行链过去的地方)。 */
  href: string;
  /** 进不进日历:按窗口日出结论的维度进;流水上传(D08)按批次、不按日,不进。 */
  inCalendar: boolean;
}

const R = RECON_RULE_REGISTRY;

/**
 * 总览列哪些维度、按什么顺序。**按对账规则登记表列**(`reconRuleRegistry.ts`,守卫钉:登记表每个维度都在这里各一次),
 * 另加 D07(法币日汇总:展示与信号,不做判定、不在登记表里,PRD §3.7)。顺序:加密逐笔 → 法币逐笔 → 调节表 → 上传批次。
 */
export const OVERVIEW_DIMENSIONS: readonly OverviewDimensionDef[] = [
  { dimension: 'D01', label: R.D01.label, source: 'run', family: 'crypto', href: '/admin/reconciliation/crypto?tab=deposit', inCalendar: true },
  { dimension: 'D02', label: R.D02.label, source: 'run', family: 'crypto', href: '/admin/reconciliation/crypto?tab=withdrawal', inCalendar: true },
  { dimension: 'D03', label: R.D03.label, source: 'run', family: 'crypto', href: '/admin/reconciliation/crypto?tab=sweep', inCalendar: true },
  { dimension: 'D04', label: R.D04.label, source: 'run', family: 'crypto', href: '/admin/reconciliation/crypto?tab=balance', inCalendar: true },
  { dimension: 'D05', label: R.D05.label, source: 'run', family: 'fiat', href: '/admin/reconciliation/fiat?tab=recheck', inCalendar: true },
  { dimension: 'D06', label: R.D06.label, source: 'run', family: 'fiat', href: '/admin/reconciliation/fiat?tab=balance', inCalendar: true },
  { dimension: 'D07', label: '法币日汇总与金额不符', source: 'daily', family: 'fiat', href: '/admin/reconciliation/fiat?tab=daily', inCalendar: true },
  { dimension: 'D21', label: R.D21.label, source: 'run', family: 'fiat', href: '/admin/reconciliation/fiat?tab=fee', inCalendar: true },
  { dimension: 'D22', label: R.D22.label, source: 'sheet', family: 'crypto', href: '/admin/reconciliation/close', inCalendar: true },
  { dimension: 'D23', label: R.D23.label, source: 'sheet', family: 'fiat', href: '/admin/reconciliation/close', inCalendar: true },
  { dimension: 'D08', label: R.D08.label, source: 'batch', family: 'fiat', href: '/admin/reconciliation/fiat?tab=statement', inCalendar: false },
];

/** `ReconRun.dimension` = `<维度>:<链 / 通道>`(与判定写入处同一拼法:`cryptoReconRunsViewSpec.cryptoRunDimension` 等)。 */
export function overviewRunDimension(dimension: string, object: string): string {
  return `${dimension}:${object}`;
}

/** `D05:sgpay` → `{ dimension: 'D05', object: 'sgpay' }`;认不出(没有冒号)= `null`。 */
export function splitRunDimension(runDimension: string): { dimension: string; object: string } | null {
  const i = runDimension.indexOf(':');
  if (i <= 0 || i === runDimension.length - 1) return null;
  return { dimension: runDimension.slice(0, i), object: runDimension.slice(i + 1) };
}

// ── 区间 ─────────────────────────────────────────────────────────────────────────

/** 一次最多看多少天:D07 复用法币日汇总的读法,它一次最多 31 天(`FIAT_DAILY_MAX_SPAN_DAYS`);调节页同为 31 天。 */
export const OVERVIEW_MAX_SPAN_DAYS = 31;
/** 横轴默认最近多少天(含今天;今天的窗口要等日界过后才核,所以今天那一列通常是空的)。 */
export const OVERVIEW_DEFAULT_SPAN_DAYS = 30;

/** 起止校验与各对账页同一个函数(`resolveRunsRange`),只换跨度上限与默认天数。`today` 按租户时区。 */
export function resolveOverviewRange(input: { from?: string | null; to?: string | null }, today: string): RunsRange {
  return resolveRunsRange(input, today, { maxSpanDays: OVERVIEW_MAX_SPAN_DAYS, defaultSpanDays: OVERVIEW_DEFAULT_SPAN_DAYS });
}

/** `from`..`to` 每一天,**升序**(日历从左到右)。调用方先经 {@link resolveOverviewRange}。 */
export function overviewDays(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

// ── 一格的状态 ───────────────────────────────────────────────────────────────────

/**
 * 一格的状态:逐笔 / 余额类维度沿用 `reconRunState` 的五态;`info` = D07 日汇总「这一天没有金额不符」——
 * D07 不做判定(D-560),所以**不说一致**,只说没有金额不符的信号。
 */
export type OverviewCellState = ReconRunState | 'info';

/** 最差在前:熔断 > 不一致 > 核不了 > 待判 > (D07 无信号)> 一致。 */
export const CELL_STATE_ORDER: readonly OverviewCellState[] = ['circuit_open', 'mismatch', 'unresolvable', 'pending', 'info', 'consistent'];

/** 一组格子里最差的那个;一格都没有 = `null`(留空)。 */
export function worstCellState(states: readonly (OverviewCellState | null)[]): OverviewCellState | null {
  let best: number | null = null;
  for (const s of states) {
    if (s === null) continue;
    const i = CELL_STATE_ORDER.indexOf(s);
    if (best === null || i < best) best = i;
  }
  return best === null ? null : CELL_STATE_ORDER[best];
}

/** 调节表结论 → 格子状态:平 = 一致 · 不平 = 不一致 · 核不了 = 核不了(与调节页 `RECON_SHEET_*` 三态一一对应)。 */
export function sheetOutcomeState(outcome: string): OverviewCellState {
  if (outcome === 'BALANCED') return 'consistent';
  if (outcome === 'UNBALANCED') return 'mismatch';
  return 'unresolvable';
}

/** D07 一天:有金额不符 = 不一致(那几笔入账当场已建差错单);没有 = `info`(不说一致)。 */
export function dailySignalState(mismatchCount: number): OverviewCellState {
  return mismatchCount > 0 ? 'mismatch' : 'info';
}

// ── 按 (维度, 窗口) 跨轮次取最新一行 ─────────────────────────────────────────────

export interface OverviewRunRow {
  id: string;
  dimension: string;
  windowDate: string;
  trigger: string;
  finishedAt: Date;
  consistentCount: number;
  mismatchCount: number;
  unresolvableCount: number;
  pendingCount: number;
  error: string | null;
}

/** 格子键:`<ReconRun.dimension>|<窗口日>`。 */
export function overviewCellKey(runDimension: string, windowDate: string): string {
  return `${runDimension}|${windowDate}`;
}

/**
 * **同一 (维度, 窗口) 不管哪个轮次,只留最新一行**(`isNewerRun`,与 `reconEvidence.latestRun` 同一排序),
 * 并带上这一格一共落过几行。回补(`BACKFILL`)行与别的轮次一视同仁按最新取。
 */
export function latestRunPerCell<T extends OverviewRunRow>(rows: readonly T[]): Map<string, { latest: T; runs: number }> {
  const out = new Map<string, { latest: T; runs: number }>();
  for (const r of rows) {
    const k = overviewCellKey(r.dimension, r.windowDate);
    const cur = out.get(k);
    if (!cur) { out.set(k, { latest: r, runs: 1 }); continue; }
    cur.runs++;
    if (isNewerRun(r, cur.latest)) cur.latest = r;
  }
  return out;
}

/**
 * 熔断中的格子:按 `ReconRun.dimension` 分组交给 `openCircuitKeys`(每个 (窗口, 轮次) 只看最新一条熔断记录),
 * 这一天**任一轮次**还开着就算这一格熔断中。返回 {@link overviewCellKey} 的集合。
 */
export function openCircuitCells(rows: readonly { id: string; dimension: string; windowDate: string; trigger: string; status: string; createdAt: Date }[]): Set<string> {
  const byDim = new Map<string, typeof rows[number][]>();
  for (const r of rows) byDim.set(r.dimension, [...(byDim.get(r.dimension) ?? []), r]);
  const out = new Set<string>();
  for (const [dim, list] of byDim) {
    for (const k of openCircuitKeys(list)) out.add(overviewCellKey(dim, k.slice(0, k.indexOf('|'))));
  }
  return out;
}

/** 降级门槛(PRD §3.9 第 483 行:核不了占比 > 20% 或连续 2 轮核不了 → 黄)。**只用于卡片显示**,不进任何判定。 */
export const DEGRADED_UNRESOLVABLE_PCT = 20;
export const DEGRADED_CONSECUTIVE_ROUNDS = 2;

/** 核不了占比是否超门槛:整轮异常(`error`)= 全部核不了;四个数全 0 = 不超(那是无对象,不是核不了)。 */
export function unresolvableShareOver(r: { consistentCount: number; mismatchCount: number; unresolvableCount: number; pendingCount: number; error: string | null }): boolean {
  if (r.error) return true;
  const total = r.consistentCount + r.mismatchCount + r.unresolvableCount + r.pendingCount;
  if (total <= 0) return false;
  return r.unresolvableCount * 100 > DEGRADED_UNRESOLVABLE_PCT * total;
}

// ── 一天汇总(日历纵轴一行 = 一个维度)──────────────────────────────────────────

export interface DaySummary {
  /** 这一天各对象里最差的;一个都没跑 = `null`(留空)。 */
  state: OverviewCellState | null;
  /** 已接入对账、却没有这一天结论的对象数(未接入的不算 —— 它们本来就不会跑)。 */
  missing: number;
  /** 有这一天结论的对象数。 */
  present: number;
}

export function summarizeDay(cells: readonly { connected: boolean; state: OverviewCellState | null }[]): DaySummary {
  const present = cells.filter((c) => c.state !== null).length;
  const missing = cells.filter((c) => c.connected && c.state === null).length;
  return { state: worstCellState(cells.map((c) => c.state)), missing, present };
}

/**
 * 日历汇总格怎么显示:没有任何对象跑过 = 留空;最差是「一致」但有已接入的对象没跑 = 「部分没跑」(灰,**不许绿**);
 * 其余照最差状态。
 */
export type DayCellDisplay = OverviewCellState | 'partial' | 'blank';

export function dayCellDisplay(s: DaySummary): DayCellDisplay {
  if (s.state === null) return 'blank';
  if (s.state === 'consistent' && s.missing > 0) return 'partial';
  return s.state;
}

// ── 维度卡片 ─────────────────────────────────────────────────────────────────────

/**
 * 卡片(与卡片里每个对象)的显示状态。`degraded` = 降级黄;`no_run` = 区间内没跑过;`not_connected` = 没有能力声明
 * (未接入对账);`batch` = 按上传批次核对、没有日度结论(D08);`no_object` = 这个维度在本租户一个对象都没有。
 */
export type CardDisplay =
  | 'circuit_open' | 'mismatch' | 'degraded' | 'unresolvable' | 'pending'
  | 'no_run' | 'not_connected' | 'info' | 'batch' | 'consistent' | 'no_object';

/** 最差在前。「一致」排最后:卡片里只要有一个对象不是一致(含没跑、未接入),整张卡就不是绿的。 */
export const CARD_DISPLAY_ORDER: readonly CardDisplay[] = [
  'circuit_open', 'mismatch', 'degraded', 'unresolvable', 'pending', 'no_run', 'not_connected', 'info', 'batch', 'consistent', 'no_object',
];

export interface ObjectCellForCard { windowDate: string; state: OverviewCellState; unresolvableOver: boolean }

export interface ObjectCardVerdict {
  display: CardDisplay;
  /** 降级黄的原因(给页面提示);不降级 = `null`。 */
  degradedReason: string | null;
  /** 当前结论取自哪一天(最近一个有结论的窗口日);没跑过 = `null`。 */
  latestWindowDate: string | null;
}

/**
 * 一个对象的卡片状态。`cellsDesc` = 这个对象区间内有结论的格子,**窗口日降序**(第一格 = 当前结论)。
 * 熔断 / 不一致照原样(比降级黄更重);核不了且占比超门槛、或最近两个窗口都是核不了 → 降级黄。
 */
export function objectCardVerdict(connected: boolean, cellsDesc: readonly ObjectCellForCard[]): ObjectCardVerdict {
  if (!connected) return { display: 'not_connected', degradedReason: null, latestWindowDate: null };
  const latest = cellsDesc[0];
  if (!latest) return { display: 'no_run', degradedReason: null, latestWindowDate: null };
  const base = { latestWindowDate: latest.windowDate };
  if (latest.state === 'circuit_open' || latest.state === 'mismatch') return { display: latest.state, degradedReason: null, ...base };
  const consecutive = cellsDesc.length >= DEGRADED_CONSECUTIVE_ROUNDS
    && cellsDesc.slice(0, DEGRADED_CONSECUTIVE_ROUNDS).every((c) => c.state === 'unresolvable');
  if (consecutive) return { display: 'degraded', degradedReason: `连续 ${DEGRADED_CONSECUTIVE_ROUNDS} 轮核不了`, ...base };
  if (latest.state === 'unresolvable' && latest.unresolvableOver) {
    return { display: 'degraded', degradedReason: `核不了占比超过 ${DEGRADED_UNRESOLVABLE_PCT}%`, ...base };
  }
  return { display: latest.state, degradedReason: null, ...base };
}

/** 整张卡 = 各对象里最差的;一个对象都没有 = `no_object`。 */
export function cardDisplayOf(objects: readonly { display: CardDisplay }[]): CardDisplay {
  let best: number | null = null;
  for (const o of objects) {
    const i = CARD_DISPLAY_ORDER.indexOf(o.display);
    if (best === null || i < best) best = i;
  }
  return best === null ? 'no_object' : CARD_DISPLAY_ORDER[best];
}

// ── 标签词:状态 → 全后台状态词登记表(`STATUS_TAGS`)的键 ─────────────────────────────

/**
 * 卡片 / 日历格子的状态 → `STATUS_TAGS` 的键。**词与颜色只取登记表**,这里只做「这一格用哪个键」:
 * 通用五态沿用各对账页的键(一致 `RECON_MATCHED` · 不一致 `RECON_MISMATCH` · 核不了 `FUEL_UNKNOWN` · 待判 · 熔断);
 * 同一个结论在某个维度页里另有说法的照那一页(D04 有冻结 / 覆盖存疑 · D06 超容差 / 合并待重判 · D22 / D23 平 / 不平 /
 * 核不了 · D07 有金额不符);总览自己的几档在 `RECON_OVERVIEW_*`。`blank` = 留空,没有键。
 * 守卫(`test/reconOverviewSpec.test.ts`):每个键都在登记表里,且**只有「一致」映射到绿色**。
 */
const BASE_TAG: Record<OverviewCellState, string> = {
  circuit_open: 'RECON_RUN_CIRCUIT_OPEN', mismatch: 'RECON_MISMATCH', unresolvable: 'FUEL_UNKNOWN',
  pending: 'RECON_RUN_PENDING', info: 'RECON_OVERVIEW_NO_SIGNAL', consistent: 'RECON_MATCHED',
};
const DIM_TAG: Record<string, Partial<Record<OverviewCellState, string>>> = {
  D04: { mismatch: 'RECON_RUN_FROZEN', pending: 'RECON_RUN_COVERAGE_DOUBT' },
  D06: { mismatch: 'RECON_RUN_BALANCE_OVER', pending: 'RECON_RUN_BALANCE_MERGE_PENDING' },
  D07: { mismatch: 'RECON_OVERVIEW_AMOUNT_MISMATCH' },
  D22: { consistent: 'RECON_SHEET_BALANCED', mismatch: 'RECON_SHEET_UNBALANCED', unresolvable: 'RECON_SHEET_UNRESOLVABLE' },
  D23: { consistent: 'RECON_SHEET_BALANCED', mismatch: 'RECON_SHEET_UNBALANCED', unresolvable: 'RECON_SHEET_UNRESOLVABLE' },
};
const EXTRA_TAG: Record<Exclude<CardDisplay | DayCellDisplay, OverviewCellState | 'blank'>, string> = {
  degraded: 'RECON_OVERVIEW_DEGRADED', no_run: 'RECON_OVERVIEW_NO_RUN', not_connected: 'RECON_OVERVIEW_NOT_CONNECTED',
  batch: 'RECON_OVERVIEW_BATCH', no_object: 'RECON_OVERVIEW_NO_OBJECT', partial: 'RECON_OVERVIEW_PARTIAL',
};

export function overviewTagKey(dimension: string, display: CardDisplay | DayCellDisplay): string | null {
  if (display === 'blank') return null;
  if (display in EXTRA_TAG) return EXTRA_TAG[display as keyof typeof EXTRA_TAG];
  const s = display as OverviewCellState;
  return DIM_TAG[dimension]?.[s] ?? BASE_TAG[s];
}
