import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { tenantDayStr } from './reconEvidenceSpec';
import { dayWindowBounds } from './chainEvidenceSpec';
import { UNCLOSED_RECON_EXCEPTION_STATUSES } from './reconExceptionSpec';
import { confirmedUnrecoverableTotal } from './reconBalanceSheet';
import { channelLabel, sheetAmountText } from './reconBalanceSheetViewSpec';
import {
  aggOfRow, aggOut, unresolvedOf, trendOf, handlingOf,
  type AmountAgg, type AmountAggRaw, type UnresolvedAmounts, type TrendDay, type HandlingTime, type UnrecoverableRow,
} from './reconOverviewMetricsSpec';

/**
 * **对账总览 · 差错统计读层**(T18 第②段,战役「对账优化」,PRD §5.1 T1 页 ② 金额指标)。`server-only`,**只读**。
 * 口径全在纯层 `reconOverviewMetricsSpec.ts` 的文件头;这里只取数。**每条查询都带 `tenantId`**(调用方只从会话取),
 * 按租户参数设计(平台对账总览 T23 将来逐租户复用)。
 *
 * 分日一律按**租户时区**:边界 = `dayWindowBounds`(与链上取数同一个日窗函数),归组 = 把时刻平移到租户墙钟再截日期
 * (`reportWindow.ts` 文件头那条口径;边界写 `::timestamptz AT TIME ZONE 'UTC'`,否则整整偏 8 小时且不报错)。
 *
 * 自动匹配率不在这里:它读对账日历的格子(`reconOverviewMetricsSpec.autoMatchRateOf`),不另查 `ReconRun`。
 */

/**
 * **金额聚合只有这一份**:张数 · 差额绝对值合计(金额未知的单不进合计)· 金额未知张数。未核平金额、今日新增 / 关闭、
 * 30 日趋势都用它 —— 「未知不当 0、正负不相抵」只在这一处写。
 */
const AMOUNT_AGG = Prisma.sql`COUNT(*)::int AS n,
  COALESCE(SUM(ABS(e."diffUsdCents")), 0)::bigint AS "absCents",
  (COUNT(*) FILTER (WHERE e."diffUsdCents" IS NULL))::int AS unknown`;

/** 离开未关闭集合的两种终态(今日关闭 / 趋势「关闭」);平均处理时长只算人工关闭 `CLOSED`。 */
const CLOSED_STATUSES = ['CLOSED', 'AUTO_CLEARED'] as const;

type AggRow = { n: number; absCents: bigint; unknown: number };

export interface ReconExceptionMetrics {
  unresolved: UnresolvedAmounts;
  today: { day: string; opened: AmountAgg; closed: AmountAgg };
  handling: HandlingTime[];
  trend: TrendDay[];
  unrecoverable: UnrecoverableRow[];
}

/** 本租户以「确认不追回」关闭的差错单总数 + 不追回美元带符号合计(负 = 平台损失)+ 没有美元金额的张数。 */
export interface UnrecoverableTotal { count: number; usdCents: string; usdUnknownCount: number }

/**
 * 确认不追回**总数**(T41 走查前修复第 4 条)。总览「确认不追回累计」那张表只列出过调节表的通道(已接受项 X04,
 * 本卡不改),于是有这类单、但所在通道没出过调节表时,表是空的 —— 原来空态写「还没有以『确认不追回』关闭的差错单」,
 * 与事实相反。页面拿这个数判空态:真的一张都没有才写那句;有单则写出实际张数与合计。
 * 口径:`status = CLOSED` 且 `closeReason = CONFIRMED_UNRECOVERABLE`(不看细类 / 通道,一张不漏);美元取单上
 * `unrecoveredUsdCents`(关单那一刻写的不追回金额),为空的只计张数、不当 0。
 */
export async function confirmedUnrecoverableTotalAll(tenantId: string): Promise<UnrecoverableTotal> {
  const where: Prisma.ReconExceptionWhereInput = { tenantId, status: 'CLOSED', closeReason: 'CONFIRMED_UNRECOVERABLE' };
  const [agg, unknown] = await Promise.all([
    prisma.reconException.aggregate({ where, _count: { _all: true }, _sum: { unrecoveredUsdCents: true } }),
    prisma.reconException.count({ where: { ...where, unrecoveredUsdCents: null } }),
  ]);
  return { count: agg._count._all, usdCents: (agg._sum.unrecoveredUsdCents ?? 0n).toString(), usdUnknownCount: unknown };
}

/**
 * 金额指标(确认不追回累计除外,见 {@link confirmedUnrecoverableByChannel})。`range` = 总览日历的区间(接口已校验),
 * `days` 与它逐项对齐;`now` 只给测试注入。
 */
export async function reconExceptionMetrics(
  tenantId: string, range: { from: string; to: string; days: readonly string[] }, tzOffsetMin: number, now: Date = new Date(),
): Promise<Omit<ReconExceptionMetrics, 'unrecoverable'>> {
  const today = tenantDayStr(now, tzOffsetMin);
  const t = dayWindowBounds(today, tzOffsetMin);
  const r0 = dayWindowBounds(range.from, tzOffsetMin).start;
  const r1 = dayWindowBounds(range.to, tzOffsetMin).end;
  const shift = Math.floor(tzOffsetMin);
  const unclosed = [...UNCLOSED_RECON_EXCEPTION_STATUSES] as string[];
  const closed = [...CLOSED_STATUSES] as string[];

  const [unresolvedRows, openedToday, closedToday, openedByDay, closedByDay, handlingRows] = await Promise.all([
    prisma.$queryRaw<Array<AggRow & { severity: string }>>`
      SELECT e.severity::text AS severity, ${AMOUNT_AGG}
      FROM "ReconException" e
      WHERE e."tenantId" = ${tenantId} AND e.status::text = ANY(${unclosed})
      GROUP BY 1`,
    prisma.$queryRaw<AggRow[]>`
      SELECT ${AMOUNT_AGG}
      FROM "ReconException" e
      WHERE e."tenantId" = ${tenantId}
        AND e."createdAt" >= ${t.start}::timestamptz AT TIME ZONE 'UTC' AND e."createdAt" < ${t.end}::timestamptz AT TIME ZONE 'UTC'`,
    prisma.$queryRaw<AggRow[]>`
      SELECT ${AMOUNT_AGG}
      FROM "ReconException" e
      WHERE e."tenantId" = ${tenantId} AND e.status::text = ANY(${closed})
        AND e."closedAt" >= ${t.start}::timestamptz AT TIME ZONE 'UTC' AND e."closedAt" < ${t.end}::timestamptz AT TIME ZONE 'UTC'`,
    prisma.$queryRaw<Array<AggRow & { day: string }>>`
      SELECT to_char(e."createdAt" + make_interval(mins => ${shift}::int), 'YYYY-MM-DD') AS day, ${AMOUNT_AGG}
      FROM "ReconException" e
      WHERE e."tenantId" = ${tenantId}
        AND e."createdAt" >= ${r0}::timestamptz AT TIME ZONE 'UTC' AND e."createdAt" < ${r1}::timestamptz AT TIME ZONE 'UTC'
      GROUP BY 1`,
    prisma.$queryRaw<Array<AggRow & { day: string }>>`
      SELECT to_char(e."closedAt" + make_interval(mins => ${shift}::int), 'YYYY-MM-DD') AS day, ${AMOUNT_AGG}
      FROM "ReconException" e
      WHERE e."tenantId" = ${tenantId} AND e.status::text = ANY(${closed})
        AND e."closedAt" >= ${r0}::timestamptz AT TIME ZONE 'UTC' AND e."closedAt" < ${r1}::timestamptz AT TIME ZONE 'UTC'
      GROUP BY 1`,
    prisma.$queryRaw<Array<{ severity: string; n: number; avgSec: number | null }>>`
      SELECT e.severity::text AS severity, COUNT(*)::int AS n,
        AVG(EXTRACT(EPOCH FROM (e."closedAt" - e."createdAt")))::float8 AS "avgSec"
      FROM "ReconException" e
      WHERE e."tenantId" = ${tenantId} AND e.status::text = 'CLOSED'
        AND e."closedAt" >= ${r0}::timestamptz AT TIME ZONE 'UTC' AND e."closedAt" < ${r1}::timestamptz AT TIME ZONE 'UTC'
      GROUP BY 1`,
  ]);

  const byDay = (rows: Array<AggRow & { day: string }>) => new Map<string, AmountAggRaw>(rows.map((r) => [r.day, aggOfRow(r)]));
  return {
    unresolved: unresolvedOf(unresolvedRows.map((r) => ({ severity: r.severity, agg: aggOfRow(r) }))),
    today: { day: today, opened: aggOut(aggOfRow(openedToday[0])), closed: aggOut(aggOfRow(closedToday[0])) },
    handling: handlingOf(handlingRows),
    trend: trendOf(range.days, byDay(openedByDay), byDay(closedByDay)),
  };
}

/**
 * 确认不追回累计,**按通道 × 代币单位**列(不自造美元合计)。通道与单位取本租户调节表出过的 (通道键, 单位);
 * 每个通道调 `reconBalanceSheet.confirmedUnrecoverableTotal`(调节表页同一个累计函数,不另算)。
 * 只列有单的通道(计入或折不进至少一张);一张都没有 = 空数组(页面写空态)。
 */
export async function confirmedUnrecoverableByChannel(tenantId: string): Promise<UnrecoverableRow[]> {
  const groups = await prisma.reconBalanceSheet.groupBy({
    by: ['channelKey', 'unit'], where: { tenantId }, _max: { decimals: true },
  });
  const out: UnrecoverableRow[] = [];
  for (const g of groups) {
    const r = await confirmedUnrecoverableTotal(tenantId, g.channelKey, g.unit);
    if (r.rows.length === 0 && r.excluded.length === 0) continue;
    out.push({
      channelKey: g.channelKey, label: channelLabel(g.channelKey, g.unit), unit: g.unit,
      totalMinor: r.totalMinor.toString(), decimals: g._max.decimals ?? null,
      totalText: sheetAmountText(r.totalMinor, g.unit, g._max.decimals ?? null) ?? r.totalMinor.toString(),
      count: r.rows.length, excludedCount: r.excluded.length,
    });
  }
  return out.sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
}
