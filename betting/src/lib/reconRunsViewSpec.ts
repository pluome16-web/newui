import type { ReconRunTrigger } from '@prisma/client';
import { coveragePercent } from './fiatReconSpec';

/**
 * **对账结论表的通用读取口径 · 纯层**(T9a,战役「对账优化」,台账 D-569 第 4 条)。无 IO、不带 `server-only`。
 *
 * 「每 (窗口, 轮次) 一行、只显示最新一轮」的结论表有两处:法币渠道对账页三个核对页签(T11b,D05 / D06 / D21)
 * 与加密渠道对账页四个页签(T9a,D01–D04)。两边**与通道无关的一半**只在这里写一份 ——
 * 取最新一行 · 四个数怎么变成一个标签 · 覆盖率 · 起止窗口日校验 · 日期加减 · 轮次中文。
 * 法币层 `fiatReconRunsViewSpec.ts` 原样重新导出(旧名字不变,调用方一行不改);加密层 `cryptoReconRunsViewSpec.ts`
 * 只加自己的维度 / 网络白名单。
 *
 * ── 这里**不做判定** ────────────────────────────────────────────────────────────────
 * 一致 / 不一致 / 核不了 / 待判四个数是各维度那一轮自己落进 `ReconRun` 的,这里只**取**。
 */

/** 一次最多查多少个窗口日(含两端)。 */
export const RUNS_MAX_SPAN_DAYS = 62;
/** 不给日期时默认最近多少个窗口日(含今天)。 */
export const RUNS_DEFAULT_SPAN_DAYS = 30;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

function dayMs(day: string): number | null {
  if (!DAY_RE.test(day)) return null;
  const t = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(t)) return null;
  // 2026-02-30 这类:Date.parse 会滚到下个月,回写一遍对不上就是不存在的日子。
  return new Date(t).toISOString().slice(0, 10) === day ? t : null;
}

/** `YYYY-MM-DD` 加减 n 天(纯日历运算,与时区无关)。 */
export function addDays(day: string, n: number): string {
  const t = dayMs(day);
  if (t === null) throw new RangeError(`addDays: 不是合法日期 ${day}`);
  return new Date(t + n * DAY_MS).toISOString().slice(0, 10);
}

export type RunsRange = { ok: true; from: string; to: string } | { ok: false; error: string };

/**
 * 起止窗口日。两个都不给 = 以 `today`(调用方按自己的日界算的「今天」:法币按通道日切,加密按租户时区)为终点的
 * 最近 {@link RUNS_DEFAULT_SPAN_DAYS} 天;只给一个 = 拒(不猜另一头);跨度超过 {@link RUNS_MAX_SPAN_DAYS} 天 = 拒。
 * `limits`:法币日汇总页签(T11c)换一组跨度上限 / 默认天数,校验本身仍是这一份。
 */
export function resolveRunsRange(
  input: { from?: string | null; to?: string | null }, today: string,
  limits: { maxSpanDays: number; defaultSpanDays: number } = { maxSpanDays: RUNS_MAX_SPAN_DAYS, defaultSpanDays: RUNS_DEFAULT_SPAN_DAYS },
): RunsRange {
  const from = input.from || null;
  const to = input.to || null;
  if (!from && !to) return { ok: true, from: addDays(today, -(limits.defaultSpanDays - 1)), to: today };
  if (!from || !to) return { ok: false, error: `起止日期要一起给(或都不给,默认最近 ${limits.defaultSpanDays} 天)` };
  const a = dayMs(from);
  const b = dayMs(to);
  if (a === null || b === null) return { ok: false, error: '日期格式应为 YYYY-MM-DD' };
  if (a > b) return { ok: false, error: '开始日期不能晚于结束日期' };
  const span = Math.round((b - a) / DAY_MS) + 1;
  if (span > limits.maxSpanDays) return { ok: false, error: `一次最多查 ${limits.maxSpanDays} 天(当前 ${span} 天)` };
  return { ok: true, from, to };
}

/**
 * 轮次 → 中文。**全仓只此一份**:页面的「轮次」列与法币判定写进差错单快照的「T+7 复核发现」
 * (`fiatRecon.ts`,原来是它自己一份没导出的 `TRIGGER_LABEL`,页面只能手抄 —— D-561 收掉)都读这里。
 */
// `satisfies` 钉住「每个轮次枚举值都有中文」(枚举加一项这里当场编译红);导出类型放宽成按字符串取,
// 页面拿接口回来的字符串直接查(查不到回落原样)。
const TRIGGER_LABELS = {
  RECHECK_T1: 'T+1 复核', RECHECK_T7: 'T+7 复核', MONTH_END: '月末复核',
  SCHEDULED: '每日定时', MANUAL: '手动', BACKFILL: '历史回补', UPLOAD: '流水上传',
} as const satisfies Record<ReconRunTrigger, string>;
export const RUN_TRIGGER_LABEL: Readonly<Record<string, string>> = TRIGGER_LABELS;

/** 页面里同一天几个轮次的先后:T+1 → T+7 → 月末 → 定时 → 手动 → 回补。 */
const TRIGGER_ORDER: Record<string, number> = { RECHECK_T1: 0, RECHECK_T7: 1, MONTH_END: 2, SCHEDULED: 3, MANUAL: 4, BACKFILL: 5, UPLOAD: 6 };

export interface RunRowKey { id: string; windowDate: string; trigger: string; finishedAt: Date }

/**
 * 「哪一行更新」的**唯一一份**比较:`finishedAt` 更晚,相同再比 `id`(与 `reconEvidence.latestRun` 的
 * `orderBy [finishedAt desc, id desc]` 同一排序)。按 (窗口, 轮次) 取最新({@link latestRunPerWindowTrigger})与
 * 对账总览按 (维度, 窗口) 跨轮次取最新(`reconOverviewSpec.latestRunPerCell`,T18)都调它。
 */
export function isNewerRun(a: { id: string; finishedAt: Date }, b: { id: string; finishedAt: Date }): boolean {
  const t = a.finishedAt.getTime();
  const c = b.finishedAt.getTime();
  return t > c || (t === c && a.id > b.id);
}

/**
 * 同一 (窗口, 轮次) 的多行结论只留**最新**那一行(`finishedAt` 最晚,相同再比 `id`,与 `reconEvidence.latestRun`
 * 同一排序),并带上这个格子一共跑过几轮。输出按窗口日降序、同一天按 {@link TRIGGER_ORDER}。
 */
export function latestRunPerWindowTrigger<T extends RunRowKey>(rows: readonly T[]): { latest: T; runs: number }[] {
  const byKey = new Map<string, { latest: T; runs: number }>();
  for (const r of rows) {
    const key = `${r.windowDate}|${r.trigger}`;
    const cur = byKey.get(key);
    if (!cur) { byKey.set(key, { latest: r, runs: 1 }); continue; }
    cur.runs++;
    if (isNewerRun(r, cur.latest)) cur.latest = r;
  }
  return [...byKey.values()].sort((x, y) => {
    if (x.latest.windowDate !== y.latest.windowDate) return x.latest.windowDate < y.latest.windowDate ? 1 : -1;
    return (TRIGGER_ORDER[x.latest.trigger] ?? 99) - (TRIGGER_ORDER[y.latest.trigger] ?? 99);
  });
}

/**
 * 一行结论的标签态。**只读四个数,不重判**;先后:熔断中 → 整轮异常 → 有不一致 → 有核不了 → 有待判 → 一致。
 * 「一致」只在其余三格全为 0 时出现(PRD §3.9 非「一致」不许绿);应核为 0 的「一致」由页面的三态原语
 * (`AuditTag accountsChecked`)改成「无对象」—— 交给原语的对象数统一走 {@link runTagCheckedCount}。
 */
export type ReconRunState = 'circuit_open' | 'mismatch' | 'unresolvable' | 'pending' | 'consistent';

export function reconRunState(
  r: { consistentCount: number; mismatchCount: number; unresolvableCount: number; pendingCount: number; error: string | null },
  circuitOpen: boolean,
): ReconRunState {
  if (circuitOpen) return 'circuit_open';
  if (r.error) return 'unresolvable';
  if (r.mismatchCount > 0) return 'mismatch';
  if (r.unresolvableCount > 0) return 'unresolvable';
  if (r.pendingCount > 0) return 'pending';
  return 'consistent';
}

/**
 * 结论列交给三态原语(`AuditTag accountsChecked`)的「对象数」(T9b,D-573;法币 / 加密两个对账页同一份)。
 * **只有「一致」才传应核数**(应核 0 → 原语改写成灰色「无对象」);其余状态一律传 `null`,标签照原状态显示。
 * 原因:三态原语见对象数 0 就**无条件**改写,而「应核 0 · 核不了 1」(取数层没结论、整轮异常)这类轮次
 * 正是应核 0 —— 直接传应核数会把「核不了」藏成「无对象」(T9a 实机撞到,法币页同一缺陷)。
 */
export function runTagCheckedCount(r: { state: ReconRunState; expectedCount: number | null }): number | null {
  return r.state === 'consistent' ? r.expectedCount : null;
}

/**
 * 覆盖率(%)= 实核 / 应核,向下取整(与 D05 写进核不了原因里的那个百分比同一个函数)。
 * 应核 / 实核任一取不到,或应核为 0(无对象)→ `null`,页面显示「—」,不写 100%。
 */
export function reconRunCoverage(expected: number | null, scanned: number | null): number | null {
  if (expected === null || scanned === null || expected <= 0) return null;
  return coveragePercent(scanned, expected);
}

/**
 * 熔断中的格子:每个 (窗口, 轮次) 只看**最新一条**熔断记录(`createdAt` 降序、再按 `id` 降序),它还是 `OPEN`
 * (等运营放行 / 重跑)才算熔断中;放行过又重新熔断,以最新那条为准。返回 `窗口|轮次` 键的集合。
 * 输入顺序无关(这里自己排)。
 */
export function openCircuitKeys(rows: readonly { id: string; windowDate: string; trigger: string; status: string; createdAt: Date }[]): Set<string> {
  const sorted = [...rows].sort((a, b) => (b.createdAt.getTime() - a.createdAt.getTime()) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  const seen = new Set<string>();
  const open = new Set<string>();
  for (const r of sorted) {
    const k = `${r.windowDate}|${r.trigger}`;
    if (seen.has(k)) continue;
    seen.add(k);
    if (r.status === 'OPEN') open.add(k);
  }
  return open;
}
