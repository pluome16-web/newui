import { fromMinorUnits, ACCOUNT_CURRENCY } from './money';

/**
 * **对账总览 · 金额指标 · 纯层**(T18 第②段,战役「对账优化」,PRD §5.1 T1 页 ②)。无 IO、不带 `server-only`:
 * 读层 `reconOverviewMetrics.ts`、接口、页面、单测与 E2E 读同一份。口径(PO 定的标「PO 定」,D-614):
 *
 * - **未核平金额**(PO 定 A):未关闭差错单(`UNCLOSED_RECON_EXCEPTION_STATUSES`)按严重度分组,差额 `diffUsdCents` 取
 *   **绝对值合计**;差额为空的单**单列「N 张金额未知」,不当 0 计**(同 T11c「未知不当 0」先例)。不按带符号净额 ——
 *   `diffUsdCents` 的正负号各维度不统一,净额会让一张 +$500 与一张 −$500 的单互相抵成 0。
 *   今日新增 / 今日关闭 / 30 日趋势里的「金额」是**同一个聚合**(SQL 片段只有一份,`reconOverviewMetrics.AMOUNT_AGG`)。
 * - **自动匹配率**(PO 定 A):**按笔数**(系统自动匹配不记金额,`ReconMatch` 只记人工配对与导入;PRD「指标一律带金额」
 *   在这一项接受例外)。= 区间内逐笔勾对维度(D01 · D02 · D03 · D05)每格最新一行的「一致」笔数 ÷ 四个数之和,
 *   **与对账日历读同一份格子**(不另查 `ReconRun`)。返回体带 `basis: 'count'`,页面标明「按笔数」。
 *   不含 D04 / D06(余额类,数的是地址 / 快照不是笔)、D21(费率核对与 D05 同一批单,再算一次会重复计)。
 * - **今日新增 / 今日关闭**:按**租户时区**的今天(`reportTzOf`);「关闭」= 离开未关闭集合(人工关闭 + 自愈)。
 * - **平均处理时长**:区间内**人工关闭**(`CLOSED`)的单 `closedAt − createdAt` 按严重度取平均;自愈(`AUTO_CLEARED`)不算
 *   「处理」,不进平均。
 * - **30 日趋势**:与日历同一个区间(默认 30 天),每日新增 / 关闭张数与金额,按租户时区分日。没有单的日子是真的 0
 *   (与日历「没跑留空」不同:这里数的是差错单,没有就是 0 张)。
 * - **确认不追回累计**:调 `reconBalanceSheet.confirmedUnrecoverableTotal`,按通道 × 代币单位列,**不自造美元合计**。
 */

export type Severity = 'CRITICAL' | 'NORMAL';
export const SEVERITY_ORDER: readonly Severity[] = ['CRITICAL', 'NORMAL'];

/** 一组差错单的金额聚合(读层 SQL 一行 → 这个形状;`absUsdCents` 不含金额未知的单)。 */
export interface AmountAggRaw { count: number; absUsdCents: bigint; unknownCount: number }
/** 下发形状:金额换成字符串(`money.ts`),与充提三栏同一写法。 */
export interface AmountAgg { count: number; absUsd: string; unknownCount: number }

export const EMPTY_AGG: AmountAggRaw = { count: 0, absUsdCents: 0n, unknownCount: 0 };

export function addAgg(a: AmountAggRaw, b: AmountAggRaw): AmountAggRaw {
  return { count: a.count + b.count, absUsdCents: a.absUsdCents + b.absUsdCents, unknownCount: a.unknownCount + b.unknownCount };
}

export function aggOut(a: AmountAggRaw): AmountAgg {
  return { count: a.count, absUsd: fromMinorUnits(a.absUsdCents, ACCOUNT_CURRENCY), unknownCount: a.unknownCount };
}

/** SQL 行(`n` / `absCents` / `unknown`,驱动可能把 bigint 给成 string)→ 聚合。 */
export function aggOfRow(r: { n: number | bigint; absCents: bigint | string | number | null; unknown: number | bigint } | undefined): AmountAggRaw {
  if (!r) return EMPTY_AGG;
  return { count: Number(r.n), absUsdCents: BigInt(r.absCents ?? 0), unknownCount: Number(r.unknown) };
}

// ── 未核平金额(按严重度)──────────────────────────────────────────────────────

export interface UnresolvedAmounts {
  total: AmountAgg;
  bySeverity: { severity: Severity; agg: AmountAgg }[];
}

/** 两档严重度恒定都出(没有单 = 0 张,页面格子数不随数据变);合计 = 两档之和(绝对值相加,不相抵)。 */
export function unresolvedOf(rows: readonly { severity: string; agg: AmountAggRaw }[]): UnresolvedAmounts {
  const by = new Map(rows.map((r) => [r.severity, r.agg]));
  const bySeverity = SEVERITY_ORDER.map((s) => ({ severity: s, raw: by.get(s) ?? EMPTY_AGG }));
  const total = bySeverity.reduce((m, x) => addAgg(m, x.raw), EMPTY_AGG);
  return { total: aggOut(total), bySeverity: bySeverity.map((x) => ({ severity: x.severity, agg: aggOut(x.raw) })) };
}

// ── 30 日趋势 ─────────────────────────────────────────────────────────────────

export interface TrendDay { day: string; opened: AmountAgg; closed: AmountAgg }

/** 与 `days`(升序)逐项对齐;没有行的日子补 0 张(见文件头「没有单的日子是真的 0」)。 */
export function trendOf(days: readonly string[], opened: ReadonlyMap<string, AmountAggRaw>, closed: ReadonlyMap<string, AmountAggRaw>): TrendDay[] {
  return days.map((day) => ({ day, opened: aggOut(opened.get(day) ?? EMPTY_AGG), closed: aggOut(closed.get(day) ?? EMPTY_AGG) }));
}

// ── 平均处理时长 ─────────────────────────────────────────────────────────────

export interface HandlingTime { severity: Severity; closedCount: number; avgSeconds: number | null }

export function handlingOf(rows: readonly { severity: string; n: number | bigint; avgSec: number | string | null }[]): HandlingTime[] {
  const by = new Map(rows.map((r) => [r.severity, r]));
  return SEVERITY_ORDER.map((s) => {
    const r = by.get(s);
    const n = r ? Number(r.n) : 0;
    const avg = r && r.avgSec !== null ? Number(r.avgSec) : null;
    return { severity: s, closedCount: n, avgSeconds: n > 0 && avg !== null && Number.isFinite(avg) ? Math.round(avg) : null };
  });
}

/** 时长的写法:不到 1 小时写分钟,不到 2 天写小时(一位小数),再长写天(一位小数)。没有 = 「—」。 */
export function durationText(seconds: number | null): string {
  if (seconds === null) return '—';
  if (seconds < 3600) return `${Math.max(0, Math.round(seconds / 60))} 分钟`;
  if (seconds < 2 * 86400) return `${(Math.round(seconds / 360) / 10).toFixed(1)} 小时`;
  return `${(Math.round(seconds / 8640) / 10).toFixed(1)} 天`;
}

// ── 自动匹配率(按笔数)──────────────────────────────────────────────────────

/** 进自动匹配率的维度:逐笔勾对类(见文件头)。 */
export const AUTO_MATCH_DIMENSIONS: readonly string[] = ['D01', 'D02', 'D03', 'D05'];

export interface AutoMatchRate {
  /** 口径标记:恒为按笔数(PO 定 A,D-614)。 */
  basis: 'count';
  matched: number;
  total: number;
  /** 一位小数、向下取整;区间内一笔都没核过 = `null`(显示「—」,不是 0% 也不是 100%)。 */
  ratePct: number | null;
  dimensions: readonly string[];
}

type CellCounts = { consistent: number; mismatch: number; unresolvable: number; pending: number };

/** 从对账日历的格子(每格 = 那一天最新一行)算:一致笔数 ÷ 四个数之和。 */
export function autoMatchRateOf(dims: readonly { dimension: string; objects: readonly { cells: readonly ({ counts: CellCounts | null } | null)[] }[] }[]): AutoMatchRate {
  let matched = 0;
  let total = 0;
  for (const d of dims) {
    if (!AUTO_MATCH_DIMENSIONS.includes(d.dimension)) continue;
    for (const o of d.objects) {
      for (const c of o.cells) {
        if (!c?.counts) continue;
        matched += c.counts.consistent;
        total += c.counts.consistent + c.counts.mismatch + c.counts.unresolvable + c.counts.pending;
      }
    }
  }
  return { basis: 'count', matched, total, ratePct: total > 0 ? Math.floor((matched * 1000) / total) / 10 : null, dimensions: AUTO_MATCH_DIMENSIONS };
}

// ── 确认不追回累计(按通道 × 代币单位)──────────────────────────────────────────

export interface UnrecoverableRow {
  channelKey: string;
  label: string;
  unit: string;
  /** 带符号合计(正 = 平台多出,负 = 平台损失),最小单位字符串。 */
  totalMinor: string;
  decimals: number | null;
  /** 页面写法(`reconBalanceSheetViewSpec.sheetAmountText`,与余额调节页同一个换算;带单位)。 */
  totalText: string;
  /** 计入合计的单数。 */
  count: number;
  /** 折不进合计的单数(附注细类 / 金额取自快照 / 单位对不上)—— 不进合计,单列。 */
  excludedCount: number;
}
