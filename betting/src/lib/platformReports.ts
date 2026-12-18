import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { TENANT_TZ_SHIFT_SQL, widestTenantTzOffsetMin } from './reportTz';
import { tzWindowStartUtc, tzDayStartUtc } from './reportWindow';
import { tenantDayKey } from './cashbackPeriods';
import { tzOffsetFromConfig, DEFAULT_TZ_OFFSET_MIN } from './tenant';
import { liveNetworks } from './custody';
import { COST_REASONS } from './tenantReports';
import { GAMES } from '../games/registry';
import type { Tenant } from '@prisma/client';
import { ACCOUNT_CURRENCY } from './money';
import { sqlSignedAmount } from './providerTxnNet';
import { reversalIssuesByTenant, voidAfterCloseIssuesByTenant } from './lotteryRiskSpec';

// 平台侧跨租户分析(纯读聚合,无 schema 改动)。仅平台操作员(tenants.manage)调用。
// 资金口径与租户侧 tenantReports 同源:双分录账本 Posting,限 USD 主流水。
// 双窗口环比:当前窗 [since, now) vs 严格等长的上一窗 [prevSince, since)。
const CUR = ACCOUNT_CURRENCY;
const WATCHER_STALE_MS = 10 * 60 * 1000; // 与 /admin/services 扫链停机阈值一致

/**
 * 区间起点:**最宽**的那个租户日界往前推 (days-1) 个整天(含今天的 days 天窗)。
 *
 * 2026-08-12(ADR-42 批一)之前这里是 UTC 日界,归日也是 UTC —— 那时两者自洽,
 * 但与租户自己看到的一天差 8 小时(返水、概览、返现全按租户时区)。
 * 现在归日改成**每个租户各按自己的时区**(SQL 里 join Tenant 就地取),
 * 于是窗口也不能再是单一的 UTC 日界:取最宽的那个,每个租户的 N 个整天才都被完整覆盖。
 * 理由与代价写在 `reportTz.widestTenantTzOffsetMin`。
 */
async function sinceOf(days: number): Promise<Date> {
  return tzWindowStartUtc(new Date(), days, await widestTenantTzOffsetMin());
}

// 环比(基点)。上窗为 0:本窗>0 → null(「新增」,无从比);都为 0 → 0。
function pctBps(cur: bigint | number, prev: bigint | number): number | null {
  const c = Number(cur), p = Number(prev);
  if (p === 0) return c === 0 ? 0 : null;
  return Math.round(((c - p) / Math.abs(p)) * 10000);
}

export type TenantHealthTier = 'healthy' | 'warning' | 'critical' | 'idle';

export async function tenantHealth(days: number) {
  const now = new Date();
  const d = Math.max(1, Math.min(90, Math.floor(days)));
  // ⚠️ 这里原来**自己又写了一份日界**(`setHours` = 服务器进程时区),没走 `sinceOf` ——
  // 2026-08-12 迁移时是靠结构守卫扫出来的,不在按 `sinceOf` grep 出的清单上。
  // 这是本轮第三次撞到同一形态(前两次:租户报表的留存 cohort、报表接口的第二套分桶):
  // **同一个文件里出现第二份日界代码时,它一定不在你的清单上** —— 清单是按第一份的名字找的。
  const since = await sinceOf(d);
  // 上一窗与本窗**严格等长**(本窗含今日不完整段,按实际时长镜像),否则环比系统性偏低。
  const prevSince = new Date(since.getTime() - (now.getTime() - since.getTime()));

  const [tenants, ledger, activity, userWindows, userTotals, cursors, openFlags] = await Promise.all([
    prisma.tenant.findMany(), // 全字段:liveNetworks 需读 config.custody 判定启用链
    // 账本矩阵:每租户 GGR(HOUSE BET+PAYOUT)与充提(EXTERNAL),FILTER 分双窗,一次扫描。
    prisma.$queryRaw<Array<{ tid: string; ggr_c: bigint; ggr_p: bigint; dep_c: bigint; dep_p: bigint; wd_c: bigint; wd_p: bigint }>>`
      SELECT j."tenantId" AS tid,
        COALESCE(SUM(p.amount) FILTER (WHERE a.type = 'HOUSE' AND j.type IN ('BET','PAYOUT') AND j."createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC'), 0)::bigint AS ggr_c,
        COALESCE(SUM(p.amount) FILTER (WHERE a.type = 'HOUSE' AND j.type IN ('BET','PAYOUT') AND j."createdAt" < ${since}::timestamptz AT TIME ZONE 'UTC'), 0)::bigint AS ggr_p,
        COALESCE(SUM(-p.amount) FILTER (WHERE a.type = 'EXTERNAL' AND j.type = 'DEPOSIT' AND j."createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC'), 0)::bigint AS dep_c,
        COALESCE(SUM(-p.amount) FILTER (WHERE a.type = 'EXTERNAL' AND j.type = 'DEPOSIT' AND j."createdAt" < ${since}::timestamptz AT TIME ZONE 'UTC'), 0)::bigint AS dep_p,
        COALESCE(SUM(p.amount) FILTER (WHERE a.type = 'EXTERNAL' AND j.type = 'WITHDRAWAL' AND j."createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC'), 0)::bigint AS wd_c,
        COALESCE(SUM(p.amount) FILTER (WHERE a.type = 'EXTERNAL' AND j.type = 'WITHDRAWAL' AND j."createdAt" < ${since}::timestamptz AT TIME ZONE 'UTC'), 0)::bigint AS wd_p
      FROM "Posting" p
      JOIN "JournalEntry" j ON j.id = p."journalEntryId"
      JOIN "Account" a ON a.id = p."accountId"
      WHERE j."createdAt" >= ${prevSince}::timestamptz AT TIME ZONE 'UTC' AND a.currency = ${CUR}
        AND ((a.type = 'HOUSE' AND j.type IN ('BET','PAYOUT')) OR (a.type = 'EXTERNAL' AND j.type IN ('DEPOSIT','WITHDRAWAL')))
      GROUP BY 1`,
    // 活跃玩家 + 注数:三下注源 union,FILTER 分双窗。
    prisma.$queryRaw<Array<{ tid: string; act_c: number; act_p: number; bets_c: number; bets_p: number }>>`
      SELECT "tenantId" AS tid,
        COUNT(DISTINCT "userId") FILTER (WHERE t >= ${since}::timestamptz AT TIME ZONE 'UTC')::int AS act_c,
        COUNT(DISTINCT "userId") FILTER (WHERE t < ${since}::timestamptz AT TIME ZONE 'UTC')::int AS act_p,
        COUNT(*) FILTER (WHERE t >= ${since}::timestamptz AT TIME ZONE 'UTC')::int AS bets_c,
        COUNT(*) FILTER (WHERE t < ${since}::timestamptz AT TIME ZONE 'UTC')::int AS bets_p
      FROM (
        SELECT "tenantId", "userId", "createdAt" AS t FROM "GameRound" WHERE "createdAt" >= ${prevSince}::timestamptz AT TIME ZONE 'UTC'
        UNION ALL SELECT "tenantId", "userId", "createdAt" FROM "LotteryBet" WHERE "createdAt" >= ${prevSince}::timestamptz AT TIME ZONE 'UTC'
        UNION ALL SELECT "tenantId", "userId", "createdAt" FROM "ProviderTransaction" WHERE "createdAt" >= ${prevSince}::timestamptz AT TIME ZONE 'UTC' AND type = 'BET'
      ) s GROUP BY 1`,
    prisma.$queryRaw<Array<{ tid: string; new_c: number; new_p: number }>>`
      SELECT "tenantId" AS tid,
        COUNT(*) FILTER (WHERE "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC')::int AS new_c,
        COUNT(*) FILTER (WHERE "createdAt" < ${since}::timestamptz AT TIME ZONE 'UTC')::int AS new_p
      FROM "User" WHERE "createdAt" >= ${prevSince}::timestamptz AT TIME ZONE 'UTC' GROUP BY 1`,
    prisma.user.groupBy({ by: ['tenantId'], _count: { _all: true } }),
    // 扫链游标全量(行数 = 租户×链,很小);健康判定在 JS 侧按各租户**启用中的链**过滤,
    // 取**最旧**游标(与 serviceHealth.depositScanHealth 同口径)——单链停扫必须暴露,
    // 已停用链的遗留游标不得把租户拖成假停机。
    prisma.chainCursor.findMany({ select: { tenantId: true, network: true, updatedAt: true } }),
    prisma.riskFlag.groupBy({ by: ['tenantId'], where: { status: 'OPEN' }, _count: { _all: true } }),
  ]);

  const ledBy = new Map(ledger.map((r) => [r.tid, r]));
  const actBy = new Map(activity.map((r) => [r.tid, r]));
  const usrBy = new Map(userWindows.map((r) => [r.tid, r]));
  const totBy = new Map(userTotals.map((r) => [r.tenantId, r._count._all]));
  const flagBy = new Map(openFlags.map((r) => [r.tenantId, r._count._all]));
  const cursorsBy = new Map<string, { network: string; updatedAt: Date }[]>();
  for (const c of cursors) {
    const list = cursorsBy.get(c.tenantId) ?? [];
    list.push({ network: c.network, updatedAt: c.updatedAt });
    cursorsBy.set(c.tenantId, list);
  }

  const rows = tenants.map((t) => {
    const led = ledBy.get(t.id);
    const act = actBy.get(t.id);
    const usr = usrBy.get(t.id);
    const ggrCents = led?.ggr_c ?? 0n, ggrPrevCents = led?.ggr_p ?? 0n;
    const netDepositCents = (led?.dep_c ?? 0n) - (led?.wd_c ?? 0n);
    const netDepositPrevCents = (led?.dep_p ?? 0n) - (led?.wd_p ?? 0n);
    const active = act?.act_c ?? 0, activePrev = act?.act_p ?? 0;
    const bets = act?.bets_c ?? 0, betsPrev = act?.bets_p ?? 0;
    const flags = flagBy.get(t.id) ?? 0;

    // 扫链健康:限本租户**启用中的链**;启用但从未扫 = 停机;有游标取**最旧**判新鲜
    // (与 serviceHealth.depositScanHealth 同口径 —— 单链停扫必须暴露,遗留游标不误报)。
    const live = liveNetworks(t as Tenant).map(String);
    const tCursors = (cursorsBy.get(t.id) ?? []).filter((c) => live.includes(c.network));
    let watcher: 'ok' | 'stale' | 'none';
    if (live.length === 0) watcher = 'none';
    else if (tCursors.length === 0) watcher = 'stale'; // 已启用却从未扫过 = 停机
    else {
      const oldest = tCursors.reduce((a, c) => (a.updatedAt < c.updatedAt ? a : c)).updatedAt;
      watcher = now.getTime() - oldest.getTime() > WATCHER_STALE_MS ? 'stale' : 'ok';
    }
    const watcherStale = watcher === 'stale';

    // 健康档(可解释规则,信号透明;SUSPENDED 是人工动作,单列不判)。
    // 「沉睡」不短路资金/风控信号:两窗零投注但持续出金(过账/跑路形态)或告警积压,照常升档。
    const reasons: string[] = [];
    const zeroActivity = ggrCents === 0n && ggrPrevCents === 0n && active === 0 && activePrev === 0;
    if (watcherStale) reasons.push('充值扫链停机(>10 分钟无心跳)');
    if (ggrPrevCents > 0n && ggrCents <= 0n) reasons.push('GGR 归零/转负(上窗为正)');
    if (!zeroActivity) {
      const gTrend = pctBps(ggrCents, ggrPrevCents);
      const aTrend = pctBps(active, activePrev);
      const pctText = (bps: number) => (bps <= -99900 ? '<-999%' : `${(bps / 100).toFixed(0)}%`);
      if (gTrend != null && gTrend <= -3000) reasons.push(`GGR 环比 ${pctText(gTrend)}`);
      if (aTrend != null && aTrend <= -3000) reasons.push(`活跃玩家环比 ${pctText(aTrend)}`);
    }
    if (netDepositCents < 0n) reasons.push(zeroActivity ? '无投注但持续出金(过账/跑路形态)' : '本窗净存款为负(出金>入金)');
    if (flags >= 5) reasons.push(`${flags} 条未处置风控告警`);

    let tier: TenantHealthTier;
    if (watcherStale || (ggrPrevCents > 0n && ggrCents <= 0n) || (zeroActivity && netDepositCents < 0n)) tier = 'critical';
    else if (reasons.length > 0) tier = 'warning';
    else if (zeroActivity) { tier = 'idle'; reasons.push('两个窗口内无任何投注/收入'); }
    else tier = 'healthy';

    return {
      tenantId: t.id, name: t.name, slug: t.slug, status: t.status,
      tier, reasons,
      ggrCents, ggrTrendBps: pctBps(ggrCents, ggrPrevCents),
      netDepositCents, netDepositTrendBps: pctBps(netDepositCents, netDepositPrevCents),
      activePlayers: active, activeTrendBps: pctBps(active, activePrev),
      bets, betsTrendBps: pctBps(bets, betsPrev),
      newUsers: usr?.new_c ?? 0, newUsersPrev: usr?.new_p ?? 0,
      totalUsers: totBy.get(t.id) ?? 0,
      openRiskFlags: flags,
      watcher,
    };
  }).sort((a, b) => (a.ggrCents < b.ggrCents ? 1 : a.ggrCents > b.ggrCents ? -1 : 0));

  // 汇总 + 收入集中度(正 GGR 部分的 Top1/Top3 占比 —— 单一租户依赖风险)。
  const sum = (k: 'ggrCents' | 'netDepositCents') => rows.reduce((s, r) => s + r[k], 0n);
  const prevGgrTotal = rows.reduce((s, r) => s + (ledBy.get(r.tenantId)?.ggr_p ?? 0n), 0n);
  const positive = rows.filter((r) => r.ggrCents > 0n);
  const posTotal = positive.reduce((s, r) => s + r.ggrCents, 0n);
  const shareBps = (part: bigint) => posTotal > 0n ? Math.round((Number(part) / Number(posTotal)) * 10000) : null;
  const totals = {
    tenants: rows.length,
    ggrCents: sum('ggrCents'), ggrTrendBps: pctBps(sum('ggrCents'), prevGgrTotal),
    netDepositCents: sum('netDepositCents'),
    activePlayers: rows.reduce((s, r) => s + r.activePlayers, 0),
    attention: rows.filter((r) => r.tier === 'warning' || r.tier === 'critical').length,
  };
  const concentration = {
    top1Bps: shareBps(positive[0]?.ggrCents ?? 0n),
    top1Name: positive[0]?.name ?? null,
    top3Bps: shareBps(positive.slice(0, 3).reduce((s, r) => s + r.ggrCents, 0n)),
  };

  return { rangeDays: d, rows, totals, concentration };
}

// ── 平台毛利桥·按租户下钻 ─────────────────────────────────────────────────────
// 租户侧 fundBridge 的平台版:一次 (tenantId × Account.type × JournalType) 矩阵 SQL
// + 一次营销成本(USER 侧到账 reason)聚合,推导每租户毛利。口径与 tenantReports.fundBridge
// 完全一致(账本单一真相),消灭旧 compare/reports 的 unitValue 浮点近似。
export async function platformBridge(days: number) {
  const d = Math.max(1, Math.min(365, Math.floor(days)));
  const since = await sinceOf(d);

  const [tenants, matrix, costs] = await Promise.all([
    prisma.tenant.findMany({ select: { id: true, name: true, slug: true, status: true } }),
    prisma.$queryRaw<Array<{ tid: string; acct: string; jtype: string; total: bigint }>>`
      SELECT j."tenantId" AS tid, a.type::text AS acct, j.type::text AS jtype, COALESCE(SUM(p.amount), 0)::bigint AS total
      FROM "Posting" p
      JOIN "JournalEntry" j ON j.id = p."journalEntryId"
      JOIN "Account" a ON a.id = p."accountId"
      WHERE j."createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND a.currency = ${CUR}
      GROUP BY j."tenantId", a.type, j.type`,
    prisma.$queryRaw<Array<{ tid: string; total: bigint }>>`
      SELECT j."tenantId" AS tid, COALESCE(SUM(p.amount), 0)::bigint AS total
      FROM "Posting" p
      JOIN "JournalEntry" j ON j.id = p."journalEntryId"
      JOIN "Account" a ON a.id = p."accountId"
      WHERE j."createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND a.type = 'USER' AND a.currency = ${CUR} AND p.amount > 0
        AND j.metadata->>'reason' = ANY(${Object.keys(COST_REASONS)})
      GROUP BY j."tenantId"`,
  ]);

  // m(tid, acct, jtype) → 该租户该(账户类型×分录类型)净额。
  const cell = new Map<string, bigint>();
  for (const r of matrix) cell.set(`${r.tid}|${r.acct}|${r.jtype}`, r.total);
  const m = (tid: string, acct: string, jtype: string) => cell.get(`${tid}|${acct}|${jtype}`) ?? 0n;
  const costBy = new Map(costs.map((r) => [r.tid, r.total]));

  const rows = tenants.map((t) => {
    const handleCents = m(t.id, 'HOUSE', 'BET'); // 投注额(账本 HOUSE 收注净额)
    const ggrCents = m(t.id, 'HOUSE', 'BET') + m(t.id, 'HOUSE', 'PAYOUT');
    const houseAdjustCents = m(t.id, 'HOUSE', 'ADJUSTMENT'); // 结算冲正回收
    const feeIncomeCents = m(t.id, 'HOUSE', 'WITHDRAWAL'); // 提现手续费入 HOUSE
    const depositCents = -m(t.id, 'EXTERNAL', 'DEPOSIT');
    const withdrawalCents = m(t.id, 'EXTERNAL', 'WITHDRAWAL');
    const marketingCostCents = costBy.get(t.id) ?? 0n;
    const grossMarginCents = ggrCents + houseAdjustCents + feeIncomeCents - marketingCostCents;
    return {
      tenantId: t.id, name: t.name, slug: t.slug, status: t.status,
      handleCents, ggrCents, houseAdjustCents, feeIncomeCents, marketingCostCents, grossMarginCents,
      depositCents, withdrawalCents, netDepositCents: depositCents - withdrawalCents,
      // 毛利率 = 毛利/GGR(营销拖累后留存);营销率 = 营销/GGR;hold = GGR/投注额。GGR≤0/无投注 → null。
      marginRateBps: ggrCents > 0n ? Math.round((Number(grossMarginCents) / Number(ggrCents)) * 10000) : null,
      marketingRateBps: ggrCents > 0n ? Math.round((Number(marketingCostCents) / Number(ggrCents)) * 10000) : null,
      holdRateBps: handleCents > 0n ? Math.round((Number(ggrCents) / Number(handleCents)) * 10000) : null,
    };
  }).sort((a, b) => (a.grossMarginCents < b.grossMarginCents ? 1 : a.grossMarginCents > b.grossMarginCents ? -1 : 0));

  const sum = (k: 'handleCents' | 'ggrCents' | 'houseAdjustCents' | 'feeIncomeCents' | 'marketingCostCents' | 'grossMarginCents' | 'netDepositCents') =>
    rows.reduce((s, r) => s + r[k], 0n);
  const gGgr = sum('ggrCents');
  const gHandle = sum('handleCents');
  const totals = {
    ggrCents: gGgr, houseAdjustCents: sum('houseAdjustCents'), feeIncomeCents: sum('feeIncomeCents'),
    marketingCostCents: sum('marketingCostCents'), grossMarginCents: sum('grossMarginCents'),
    handleCents: gHandle, netDepositCents: sum('netDepositCents'),
    marginRateBps: gGgr > 0n ? Math.round((Number(sum('grossMarginCents')) / Number(gGgr)) * 10000) : null,
    holdRateBps: gHandle > 0n ? Math.round((Number(gGgr) / Number(gHandle)) * 10000) : null,
  };
  return { rangeDays: d, rows, totals };
}

// ── 月度可结算 GGR(计费地基)─────────────────────────────────────────────────
// 可结算 GGR = HOUSE(BET+PAYOUT+ADJUSTMENT),按账本事件时间(createdAt)归自然月。
// 含 ADJUSTMENT 关键:六合彩跨月冲正自动落在冲正月账单,与裸 GGR 相比无口径争议。
// 返回 tenant × month 透视源(前端做透视表 + 每租户合计),另给净存款供参考。
export async function monthlySettlement(months: number) {
  const n = Math.max(1, Math.min(24, Math.floor(months)));
  // 勘误(2026-08-12,ADR-42 批一):原写「**全程 UTC**……故区间起点与月份轴也必须用 UTC 月首对齐」——
  // 归月已改成**按每个租户自己的时区**(SQL 里 join Tenant 就地取),所以那句不再成立。
  //
  // 月份轴仍按 UTC 月首生成(轴只是一串 `YYYY-MM` 标签,与谁的时区无关);
  // 但**查询下界要往前放宽一天** —— 偏东租户的「本月 1 号 00:00」比 UTC 月首早最多 14 小时,
  // 不放宽的话那段流水查不出来,首月对这些租户偏小。多捞进来的行由下面的
  // 「只累加落在月份轴上的行」过滤掉,所以合计仍然恒等于各月之和。
  const now = new Date();
  const axisStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (n - 1), 1));
  const since = new Date(axisStart.getTime() - 86_400_000); // 查询下界:放宽一天覆盖各租户的月首


  const rows = await prisma.$queryRaw<Array<{ tid: string; month: string; ggr: bigint; net: bigint }>>`
    SELECT j."tenantId" AS tid, to_char(j."createdAt" + ${Prisma.raw(TENANT_TZ_SHIFT_SQL)}, 'YYYY-MM') AS month,
      COALESCE(SUM(p.amount) FILTER (WHERE a.type = 'HOUSE' AND j.type IN ('BET','PAYOUT','ADJUSTMENT')), 0)::bigint AS ggr,
      COALESCE(SUM(-p.amount) FILTER (WHERE a.type = 'EXTERNAL' AND j.type IN ('DEPOSIT','WITHDRAWAL')), 0)::bigint AS net
    FROM "Posting" p
    JOIN "JournalEntry" j ON j.id = p."journalEntryId"
    JOIN "Account" a ON a.id = p."accountId"
    JOIN "Tenant" t ON t.id = j."tenantId"
    WHERE j."createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND a.currency = ${CUR}
      AND ((a.type = 'HOUSE' AND j.type IN ('BET','PAYOUT','ADJUSTMENT')) OR (a.type = 'EXTERNAL' AND j.type IN ('DEPOSIT','WITHDRAWAL')))
    GROUP BY 1, 2`;

  const tenants = await prisma.tenant.findMany({ select: { id: true, name: true, slug: true } });
  const nameBy = new Map(tenants.map((t) => [t.id, t]));

  // 月份轴(连续 n 个 YYYY-MM,UTC,即使某月无数据也出列)。
  const monthsAxis: string[] = [];
  for (let i = 0; i < n; i++) {
    const d = new Date(Date.UTC(axisStart.getUTCFullYear(), axisStart.getUTCMonth() + i, 1));
    monthsAxis.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }

  // 按租户聚合(仅含出现在账本里的租户)。
  //
  // **只累加落在月份轴上的行**(2026-08-12,ADR-42 批一):归月改成按各租户自己的时区之后,
  // 窗口下界取的是**最宽**的那个日界(见 `sinceOf`),于是偏西租户会多捞进来一点属于
  // 轴外那个月的行。不过滤的话,「总计」里含着表格上看不见的钱 ——
  // 表现是**合计 ≠ 各月之和**,而这张表是平台↔租户的计费依据,自相矛盾比数字小一点更糟。
  const axis = new Set(monthsAxis);
  const byTenant = new Map<string, { settleableGgrCents: bigint; netDepositCents: bigint }>();
  const cellGgr = new Map<string, bigint>(); // `${tid}|${month}` → GGR
  for (const r of rows) {
    if (!axis.has(r.month)) continue;
    cellGgr.set(`${r.tid}|${r.month}`, r.ggr);
    const g = byTenant.get(r.tid) ?? { settleableGgrCents: 0n, netDepositCents: 0n };
    g.settleableGgrCents += r.ggr; g.netDepositCents += r.net; byTenant.set(r.tid, g);
  }

  const tenantRows = [...byTenant.entries()].map(([tid, agg]) => ({
    tenantId: tid, name: nameBy.get(tid)?.name ?? tid, slug: nameBy.get(tid)?.slug ?? tid,
    byMonth: monthsAxis.map((mo) => ({ month: mo, settleableGgrCents: cellGgr.get(`${tid}|${mo}`) ?? 0n })),
    totalSettleableGgrCents: agg.settleableGgrCents,
    netDepositCents: agg.netDepositCents,
  })).sort((a, b) => (a.totalSettleableGgrCents < b.totalSettleableGgrCents ? 1 : a.totalSettleableGgrCents > b.totalSettleableGgrCents ? -1 : 0));

  const monthTotals = monthsAxis.map((mo) => ({
    month: mo,
    settleableGgrCents: tenantRows.reduce((s, t) => s + (cellGgr.get(`${t.tenantId}|${mo}`) ?? 0n), 0n),
  }));

  return { months: monthsAxis, tenants: tenantRows, monthTotals };
}

// ── 跨租户游戏 RTP 异常(含监管价值)──────────────────────────────────────────
// 分三档理论基线:自研=1−edgeBps/10000(注册表);六合彩特码=赔率×(1/49)(概率精确);
// 三方=无理论(供应商定 RTP),仅看实际偏离 100%。样本门槛(有效流水)防小样本一个大奖打成假警报。
const RTP_MIN_HANDLE = 100_000n; // 样本门槛:窗口内有效投注额 ≥ $1000 才判异常
const RTP_DEV_BPS = 500; // 实际 vs 理论偏离 ≥ 5% 记异常(自研/特码)
const TEMA_WIN_PROB = 1 / 49; // 特码单号中奖概率(直接用分数,避免取整引入 ~2% 偏差污染阈值)

export async function gameRtpAnomaly(days: number) {
  const since = await sinceOf(days);
  const [tenants, selfRows, temaRows, provRows] = await Promise.all([
    prisma.tenant.findMany({ select: { id: true, name: true, slug: true } }),
    // 自研:按 (租户,游戏) 汇总投注/派彩。
    prisma.$queryRaw<Array<{ tid: string; game: string; n: number; handle: bigint; payout: bigint }>>`
      SELECT "tenantId" AS tid, game, COUNT(*)::int AS n,
        COALESCE(SUM("betAmount"), 0)::bigint AS handle, COALESCE(SUM("payoutAmount"), 0)::bigint AS payout
      FROM "GameRound" WHERE "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND currency = ${CUR} AND status = 'SETTLED'
      GROUP BY 1, 2`,
    // 六合彩特码:注额/派彩 + 注额加权平均赔率(用于理论 RTP = 赔率×P)。
    prisma.$queryRaw<Array<{ tid: string; n: number; handle: bigint; payout: bigint; wodds: bigint }>>`
      SELECT "tenantId" AS tid, COUNT(*)::int AS n,
        COALESCE(SUM("amountCents"), 0)::bigint AS handle, COALESCE(SUM("payoutCents"), 0)::bigint AS payout,
        COALESCE(SUM("amountCents" * "oddsMilli"), 0)::bigint AS wodds
      FROM "LotteryBet" WHERE "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND currency = ${CUR} AND play = 'tema' AND status IN ('WON', 'LOST')
      GROUP BY 1`,
    // 三方:handle = 押注侧净额(Σ BET − Σ REFUND);payout = 派彩侧净额(Σ WIN − Σ WINBACK)。
    // 两个口径都来自 `providerTxnNet`,**别在这里手抄一份字面值** —— 派彩侧漏掉收回派彩
    // (WINBACK)会把实测 RTP 算高,异常检测跟着偏(2026-09-06 D-34)。
    prisma.$queryRaw<Array<{ tid: string; handle: bigint; payout: bigint; n: number }>>`
      SELECT "tenantId" AS tid,
        COALESCE(SUM(${Prisma.raw(sqlSignedAmount('t', 'stake'))}), 0)::bigint AS handle,
        COALESCE(SUM(${Prisma.raw(sqlSignedAmount('t', 'payout'))}), 0)::bigint AS payout,
        COUNT(*) FILTER (WHERE t."type" = 'BET')::int AS n
      FROM "ProviderTransaction" t WHERE t."createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND t.currency = ${CUR}
      GROUP BY 1`,
  ]);

  const nameBy = new Map(tenants.map((t) => [t.id, t]));
  const edgeByCode = new Map(GAMES.map((g) => [g.code, g.edgeBps]));
  const rtpBps = (payout: bigint, handle: bigint) => handle > 0n ? Math.round((Number(payout) / Number(handle)) * 10000) : null;

  type Row = {
    tenantId: string; name: string; slug: string; category: 'self' | 'lottery' | 'provider'; game: string;
    betCount: number; handleCents: bigint; payoutCents: bigint;
    actualRtpBps: number | null; theoreticalRtpBps: number | null; deviationBps: number | null;
    sampleSufficient: boolean; anomaly: boolean;
  };
  const rows: Row[] = [];
  const mk = (tid: string, category: Row['category'], game: string, n: number, handle: bigint, payout: bigint, theo: number | null): Row => {
    const t = nameBy.get(tid);
    const actual = rtpBps(payout, handle);
    const dev = theo != null && actual != null ? actual - theo : null;
    const sampleSufficient = handle >= RTP_MIN_HANDLE;
    // 异常:样本足 + (有理论:偏离≥阈值;无理论:实际 RTP>100% 即庄家净亏)。
    const anomaly = sampleSufficient && actual != null && (dev != null ? Math.abs(dev) >= RTP_DEV_BPS : actual > 10000);
    return { tenantId: tid, name: t?.name ?? tid, slug: t?.slug ?? tid, category, game, betCount: n, handleCents: handle, payoutCents: payout, actualRtpBps: actual, theoreticalRtpBps: theo, deviationBps: dev, sampleSufficient, anomaly };
  };

  for (const r of selfRows) {
    const edge = edgeByCode.get(r.game);
    const theo = edge != null ? 10000 - edge : null; // 理论 RTP bps
    rows.push(mk(r.tid, 'self', r.game, r.n, r.handle, r.payout, theo));
  }
  for (const r of temaRows) {
    if (r.n === 0) continue;
    const avgOddsMilli = r.handle > 0n ? Number(r.wodds) / Number(r.handle) : 0; // 注额加权平均赔率(毫值,含本金)
    const theo = Math.round((avgOddsMilli / 1000) * TEMA_WIN_PROB * 10000); // 理论 RTP bps = 赔率 × P(1/49)
    rows.push(mk(r.tid, 'lottery', '六合彩·特码', r.n, r.handle, r.payout, theo));
  }
  for (const r of provRows) {
    // handle≤0 无有效 RTP 基数(窗前投注被窗内退款反转的边界产物)→ 不列,避免负投注额展示。
    if (r.handle <= 0n) continue;
    rows.push(mk(r.tid, 'provider', '三方游戏', r.n, r.handle, r.payout, null));
  }

  rows.sort((a, b) => {
    if (a.anomaly !== b.anomaly) return a.anomaly ? -1 : 1; // 异常置顶
    return a.handleCents < b.handleCents ? 1 : a.handleCents > b.handleCents ? -1 : 0;
  });
  const anomalyCount = rows.filter((r) => r.anomaly).length;
  return { rangeDays: Math.max(1, Math.min(365, Math.floor(days))), rows, anomalyCount };
}

// ── 跨租户运营质量对比(质量比率,非绝对量)──────────────────────────────────────
// 付费率/ARPPU/D7 留存/营销成本率/返水实际率/大户依赖 —— 看运营能力,不看盘子大小。
export async function qualityCompare(days: number) {
  const since = await sinceOf(days);
  const now = new Date();
  const maturedCut = new Date(now.getTime() - 7 * 86_400_000); // D7 队列成熟线:注册满 7 天

  const [tenants, activity, paying, bridge, marketing, rebate, whales, d7] = await Promise.all([
    prisma.tenant.findMany({ select: { id: true, name: true, slug: true } }),
    // 活跃玩家(三下注源去重)。
    prisma.$queryRaw<Array<{ tid: string; active: number }>>`
      SELECT "tenantId" AS tid, COUNT(DISTINCT "userId")::int AS active FROM (
        SELECT "tenantId", "userId" FROM "GameRound" WHERE "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC'
        UNION ALL SELECT "tenantId", "userId" FROM "LotteryBet" WHERE "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC'
        UNION ALL SELECT "tenantId", "userId" FROM "ProviderTransaction" WHERE "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND type = 'BET'
      ) s GROUP BY 1`,
    // 付费玩家(窗口内有充值入账)+ 参与玩家(下注∪充值去重)——付费率分母用参与,避免 >100%。
    prisma.$queryRaw<Array<{ tid: string; paying: number; engaged: number }>>`
      WITH ev AS (
        SELECT "tenantId" AS tid, "userId" AS uid, false AS paid FROM "GameRound" WHERE "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC'
        UNION ALL SELECT "tenantId", "userId", false FROM "LotteryBet" WHERE "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC'
        UNION ALL SELECT "tenantId", "userId", false FROM "ProviderTransaction" WHERE "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND type = 'BET'
        UNION ALL SELECT j."tenantId", a."userId", true
          FROM "Posting" p JOIN "JournalEntry" j ON j.id = p."journalEntryId" JOIN "Account" a ON a.id = p."accountId"
          WHERE j."createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND j.type = 'DEPOSIT' AND a.type = 'USER' AND a.currency = ${CUR} AND p.amount > 0
      )
      SELECT tid, COUNT(DISTINCT uid) FILTER (WHERE paid)::int AS paying, COUNT(DISTINCT uid)::int AS engaged
      FROM ev WHERE uid IS NOT NULL GROUP BY 1`,
    // 净存款 + GGR(账本)。
    prisma.$queryRaw<Array<{ tid: string; ggr: bigint; net: bigint }>>`
      SELECT j."tenantId" AS tid,
        COALESCE(SUM(p.amount) FILTER (WHERE a.type = 'HOUSE' AND j.type IN ('BET','PAYOUT')), 0)::bigint AS ggr,
        COALESCE(SUM(-p.amount) FILTER (WHERE a.type = 'EXTERNAL' AND j.type IN ('DEPOSIT','WITHDRAWAL')), 0)::bigint AS net
      FROM "Posting" p JOIN "JournalEntry" j ON j.id = p."journalEntryId" JOIN "Account" a ON a.id = p."accountId"
      WHERE j."createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND a.currency = ${CUR}
        AND ((a.type = 'HOUSE' AND j.type IN ('BET','PAYOUT')) OR (a.type = 'EXTERNAL' AND j.type IN ('DEPOSIT','WITHDRAWAL')))
      GROUP BY 1`,
    // 营销成本(USER 侧到账 reason)。
    prisma.$queryRaw<Array<{ tid: string; mkt: bigint }>>`
      SELECT j."tenantId" AS tid, COALESCE(SUM(p.amount), 0)::bigint AS mkt
      FROM "Posting" p JOIN "JournalEntry" j ON j.id = p."journalEntryId" JOIN "Account" a ON a.id = p."accountId"
      WHERE j."createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND a.type = 'USER' AND a.currency = ${CUR} AND p.amount > 0
        AND j.metadata->>'reason' = ANY(${Object.keys(COST_REASONS)})
      GROUP BY 1`,
    // 返水实际率(RebateSettlement)。
    prisma.$queryRaw<Array<{ tid: string; turnover: bigint; rebate: bigint }>>`
      SELECT "tenantId" AS tid, COALESCE(SUM("turnoverCents"), 0)::bigint AS turnover, COALESCE(SUM("rebateCents"), 0)::bigint AS rebate
      FROM "RebateSettlement" WHERE "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' GROUP BY 1`,
    // 大户依赖:Top5 正贡献玩家占全部正贡献比。(原名「鲸鱼依赖」,2026-07-29 随分层退役更名 —— 它是集中度指标,与被收编的鲸鱼分层无关)
    prisma.$queryRaw<Array<{ tid: string; pos_total: bigint; top5: bigint }>>`
      WITH u AS (
        SELECT j."tenantId" AS tid, a."userId" AS uid,
          COALESCE(SUM(-p.amount) FILTER (WHERE j.type IN ('BET','PAYOUT')), 0)::bigint AS contrib
        FROM "Posting" p JOIN "JournalEntry" j ON j.id = p."journalEntryId" JOIN "Account" a ON a.id = p."accountId"
        WHERE j."createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND a.type = 'USER' AND a.currency = ${CUR} AND a."userId" IS NOT NULL
        GROUP BY 1, 2
      ), ranked AS (
        SELECT tid, contrib, ROW_NUMBER() OVER (PARTITION BY tid ORDER BY contrib DESC) AS rn FROM u WHERE contrib > 0
      )
      SELECT tid, COALESCE(SUM(contrib), 0)::bigint AS pos_total, COALESCE(SUM(contrib) FILTER (WHERE rn <= 5), 0)::bigint AS top5
      FROM ranked GROUP BY tid`,
    // D7 留存:窗口内已成熟(注册满 7 天)队列,注册后 7 天内有下注比例。
    prisma.$queryRaw<Array<{ tid: string; size: number; d7: number }>>`
      WITH cohort AS (
        SELECT id, "tenantId" AS tid, "createdAt" AS reg FROM "User"
        WHERE "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND "createdAt" <= ${maturedCut}::timestamptz AT TIME ZONE 'UTC'
      ), bets AS (
        SELECT "userId" AS uid, "createdAt" AS t FROM "GameRound" WHERE "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC'
        UNION ALL SELECT "userId", "createdAt" FROM "LotteryBet" WHERE "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC'
        UNION ALL SELECT "userId", "createdAt" FROM "ProviderTransaction" WHERE "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND type = 'BET'
      )
      SELECT c.tid, COUNT(*)::int AS size,
        COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM bets b WHERE b.uid = c.id AND b.t > c.reg AND b.t <= c.reg + interval '7 day'))::int AS d7
      FROM cohort c GROUP BY c.tid`,
  ]);

  const totalUsers = await prisma.user.groupBy({ by: ['tenantId'], _count: { _all: true } });

  const actBy = new Map(activity.map((r) => [r.tid, r.active]));
  const payBy = new Map(paying.map((r) => [r.tid, r]));
  const brBy = new Map(bridge.map((r) => [r.tid, r]));
  const mktBy = new Map(marketing.map((r) => [r.tid, r.mkt]));
  const rbBy = new Map(rebate.map((r) => [r.tid, r]));
  const whBy = new Map(whales.map((r) => [r.tid, r]));
  const d7By = new Map(d7.map((r) => [r.tid, r]));
  const totBy = new Map(totalUsers.map((r) => [r.tenantId, r._count._all]));

  const rows = tenants.map((t) => {
    const active = actBy.get(t.id) ?? 0;
    const pay = payBy.get(t.id);
    const payingN = pay?.paying ?? 0;
    const engaged = pay?.engaged ?? 0;
    const br = brBy.get(t.id);
    const ggr = br?.ggr ?? 0n;
    const net = br?.net ?? 0n;
    const mkt = mktBy.get(t.id) ?? 0n;
    const rb = rbBy.get(t.id);
    const wh = whBy.get(t.id);
    const dc = d7By.get(t.id);
    return {
      tenantId: t.id, name: t.name, slug: t.slug,
      activePlayers: active, payingPlayers: payingN, engagedPlayers: engaged, totalUsers: totBy.get(t.id) ?? 0,
      // 付费率分母用「参与用户(下注∪充值)」而非活跃,避免充值未下注致 >100%。
      payRateBps: engaged > 0 ? Math.round((payingN / engaged) * 10000) : null,
      arppuCents: payingN > 0 ? net / BigInt(payingN) : null, // 净存款/付费玩家
      marketingRateBps: ggr > 0n ? Math.round((Number(mkt) / Number(ggr)) * 10000) : null,
      rebateRateBps: rb && rb.turnover > 0n ? Math.round((Number(rb.rebate) / Number(rb.turnover)) * 10000) : null,
      whaleTop5ShareBps: wh && wh.pos_total > 0n ? Math.round((Number(wh.top5) / Number(wh.pos_total)) * 10000) : null,
      d7Bps: dc && dc.size > 0 ? Math.round((dc.d7 / dc.size) * 10000) : null,
      d7Cohort: dc?.size ?? 0,
    };
  }).sort((a, b) => b.activePlayers - a.activePlayers);

  return { rangeDays: Math.max(1, Math.min(365, Math.floor(days))), rows };
}

// ── 收入集中度趋势(逐周 Top1/Top3 GGR 占比)────────────────────────────────────
// 平台对单一租户的依赖是在加深还是分散。每周正 GGR 部分的 Top1/Top3 份额。
export async function concentrationTrend(weeks: number) {
  const n = Math.max(2, Math.min(52, Math.floor(weeks)));
  // 这里原来也**自己写了一份 UTC 日界**(数同类:本文件第二处)。改走统一的 `sinceOf`。
  const since = await sinceOf(n * 7 + 1);

  const rows = await prisma.$queryRaw<Array<{ wk: string; tid: string; ggr: bigint }>>`
    SELECT to_char(date_trunc('week', j."createdAt" + ${Prisma.raw(TENANT_TZ_SHIFT_SQL)}), 'YYYY-MM-DD') AS wk, j."tenantId" AS tid,
      COALESCE(SUM(p.amount), 0)::bigint AS ggr
    FROM "Posting" p JOIN "JournalEntry" j ON j.id = p."journalEntryId" JOIN "Account" a ON a.id = p."accountId"
      JOIN "Tenant" t ON t.id = j."tenantId"
    WHERE j."createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND a.currency = ${CUR} AND a.type = 'HOUSE' AND j.type IN ('BET','PAYOUT')
    GROUP BY 1, 2`;
  const names = new Map((await prisma.tenant.findMany({ select: { id: true, name: true } })).map((t) => [t.id, t.name]));

  const byWeek = new Map<string, { tid: string; ggr: bigint }[]>();
  for (const r of rows) {
    const list = byWeek.get(r.wk) ?? [];
    list.push({ tid: r.tid, ggr: r.ggr });
    byWeek.set(r.wk, list);
  }
  const trend = [...byWeek.entries()].sort((a, b) => a[0] < b[0] ? -1 : 1).map(([week, list]) => {
    const pos = list.filter((x) => x.ggr > 0n).sort((a, b) => (a.ggr < b.ggr ? 1 : -1));
    const posTotal = pos.reduce((s, x) => s + x.ggr, 0n);
    const share = (part: bigint) => posTotal > 0n ? Math.round((Number(part) / Number(posTotal)) * 10000) : null;
    return {
      week,
      top1Bps: share(pos[0]?.ggr ?? 0n), top1Name: pos[0] ? (names.get(pos[0].tid) ?? pos[0].tid) : null,
      top3Bps: share(pos.slice(0, 3).reduce((s, x) => s + x.ggr, 0n)),
      activeTenants: pos.length,
    };
  });
  return { weeks: n, trend };
}

// ── 充提基础设施质量对比(各租户成功率/到账时长)────────────────────────────────
// 租户侧 fundFlow 的平台版:谁的托管/RPC 在损害玩家体验(充值慢=流失)。
export async function fundFlowCompare(days: number) {
  const since = await sinceOf(days);
  const [tenants, dep, credit, wd] = await Promise.all([
    prisma.tenant.findMany({ select: { id: true, name: true, slug: true } }),
    prisma.$queryRaw<Array<{ tid: string; total: number; credited: number; credited_cents: bigint }>>`
      SELECT "tenantId" AS tid, COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status = 'CREDITED')::int AS credited,
        COALESCE(SUM("creditedUsdCents") FILTER (WHERE status = 'CREDITED'), 0)::bigint AS credited_cents
      FROM "DepositOrder" WHERE "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' GROUP BY 1`,
    prisma.$queryRaw<Array<{ tid: string; avg_sec: number | null }>>`
      SELECT "tenantId" AS tid, AVG(EXTRACT(EPOCH FROM ("creditedAt" - "createdAt")))::float AS avg_sec
      FROM "DepositOrder" WHERE "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND status = 'CREDITED' AND "creditedAt" IS NOT NULL GROUP BY 1`,
    prisma.$queryRaw<Array<{ tid: string; total: number; completed: number; rejected: number; avg_sec: number | null }>>`
      SELECT "tenantId" AS tid, COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status = 'COMPLETED')::int AS completed,
        COUNT(*) FILTER (WHERE status IN ('FAILED','CANCELLED'))::int AS rejected,
        AVG(EXTRACT(EPOCH FROM ("updatedAt" - "createdAt"))) FILTER (WHERE status = 'COMPLETED')::float AS avg_sec
      FROM "Transaction" WHERE "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND type = 'WITHDRAWAL' GROUP BY 1`,
  ]);
  const depBy = new Map(dep.map((r) => [r.tid, r]));
  const crBy = new Map(credit.map((r) => [r.tid, r.avg_sec]));
  const wdBy = new Map(wd.map((r) => [r.tid, r]));
  const rows = tenants.map((t) => {
    const d = depBy.get(t.id);
    const w = wdBy.get(t.id);
    return {
      tenantId: t.id, name: t.name, slug: t.slug,
      depositTotal: d?.total ?? 0, depositCredited: d?.credited ?? 0, depositCreditedCents: d?.credited_cents ?? 0n,
      depositSuccessBps: d && d.total > 0 ? Math.round((d.credited / d.total) * 10000) : null,
      avgCreditSec: crBy.get(t.id) ?? null,
      withdrawalTotal: w?.total ?? 0, withdrawalCompleted: w?.completed ?? 0, withdrawalRejected: w?.rejected ?? 0,
      withdrawalCompleteBps: w && w.total > 0 ? Math.round((w.completed / w.total) * 10000) : null,
      avgPayoutSec: w?.avg_sec ?? null,
    };
  }).sort((a, b) => b.depositTotal - a.depositTotal);
  return { rangeDays: Math.max(1, Math.min(365, Math.floor(days))), rows };
}

// ── 平台风险敞口汇总 ──────────────────────────────────────────────────────────
// 平台层面资金/声誉风险集中在哪(尤其自托管模式的合规风险)。
const ADDR_LIMIT = 50; // 共享地址明细上限;精确跨租户总数另算,截断时前端提示
export async function riskExposure(days: number) {
  const since = await sinceOf(days);
  const [tenants, pending, lottery, reversal, lotteryVoid, daily, shared, crossCount] = await Promise.all([
    // config 要一起取:下面数「连续 GGR 为负的天数」时,游标必须按**这个租户自己的**日历日
    // 往回走 —— 归日已经改成按租户时区了,游标还按 UTC 走的话两边键对不上,
    // 表现是这个风险信号恒为 0(而它是"该不该盯这个租户"的判据)。
    prisma.tenant.findMany({ select: { id: true, name: true, slug: true, config: true } }),
    // 未决提现(申请中/处理中,资金已冻结待放行)。
    prisma.$queryRaw<Array<{ tid: string; n: number; cents: bigint }>>`
      SELECT "tenantId" AS tid, COUNT(*)::int AS n, COALESCE(SUM(amount), 0)::bigint AS cents
      FROM "Transaction" WHERE type = 'WITHDRAWAL' AND status IN ('PENDING','PROCESSING') GROUP BY 1`,
    // 六合彩未结算敞口(PENDING 注单潜在派彩 = 注额×赔率/1000)。
    prisma.$queryRaw<Array<{ tid: string; exposure: bigint; n: number }>>`
      SELECT "tenantId" AS tid, COALESCE(SUM("amountCents" * "oddsMilli" / 1000), 0)::bigint AS exposure, COUNT(*)::int AS n
      FROM "LotteryBet" WHERE status = 'PENDING' GROUP BY 1`,
    // 整期冲正:窗口内 lottery_reverse 分录,**按 (租户, 期次) 折成一行**。
    // 折叠是必须的:冲正是每个参与玩家各一条分录,直接 COUNT(*) 会把「一期 50 人」
    // 报成 50 次(审核件 R-4)。行数因此是**期数**级别,不是人次级别。
    // 折成期数那一步在 `lotteryRiskSpec.reversalIssuesByTenant`(纪律 ②ᶜ:本文件带 server-only)。
    prisma.$queryRaw<Array<{ tid: string; draw_id: string | null; n: number }>>`
      SELECT "tenantId" AS tid, metadata->>'drawId' AS draw_id, COUNT(*)::int AS n
      FROM "JournalEntry" WHERE type = 'ADJUSTMENT' AND "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND metadata->>'reason' = 'lottery_reverse' GROUP BY 1, 2`,
    // 作废退款:窗口内 lottery_void 分录(**注意是 PAYOUT 不是 ADJUSTMENT**),
    // 同样按 (租户, 期次) 折叠,并把 `afterClose` 标记原样带出来。
    // **不在 WHERE 里过滤 afterClose** —— 「投注中作废不计入」是一条口径,
    // 藏进 SQL 就再也喂不进数据跑一遍;它和折期数一起判在 `lotteryRiskSpec` 里。
    // 与上面那条**刻意分开两条语句**:将来改一个,另一个要看得出来(T20 派单 §2)。
    prisma.$queryRaw<Array<{ tid: string; draw_id: string | null; after_close: boolean; n: number }>>`
      SELECT "tenantId" AS tid, metadata->>'drawId' AS draw_id,
        COALESCE((metadata->>'afterClose') = 'true', false) AS after_close, COUNT(*)::int AS n
      FROM "JournalEntry" WHERE type = 'PAYOUT' AND "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND metadata->>'reason' = 'lottery_void' GROUP BY 1, 2, 3`,
    // 每日 GGR(HOUSE BET+PAYOUT+ADJUSTMENT)→ 计算尾部连续负天数。
    prisma.$queryRaw<Array<{ tid: string; day: string; ggr: bigint }>>`
      SELECT j."tenantId" AS tid, to_char(j."createdAt" + ${Prisma.raw(TENANT_TZ_SHIFT_SQL)}, 'YYYY-MM-DD') AS day,
        COALESCE(SUM(p.amount), 0)::bigint AS ggr
      FROM "Posting" p JOIN "JournalEntry" j ON j.id = p."journalEntryId" JOIN "Account" a ON a.id = p."accountId"
        JOIN "Tenant" t ON t.id = j."tenantId"
      WHERE j."createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND a.currency = ${CUR} AND a.type = 'HOUSE' AND j.type IN ('BET','PAYOUT','ADJUSTMENT')
      GROUP BY 1, 2`,
    // 跨租户共享提现地址(同一地址被 ≥2 租户或 ≥3 玩家使用 = 团伙/资金归集信号)。
    // 归一:EVM(0x 前缀)十六进制大小写不敏感(EIP-55 校验和),故 lower;Tron base58 大小写敏感,
    // 保持原样;两者都 trim 去空白 —— 否则同址被拆成多组会漏报团伙信号。ADDR_LIMIT 条明细 + 精确总数另算。
    prisma.$queryRaw<Array<{ addr: string; tenants: number; users: number; total: bigint }>>`
      SELECT CASE WHEN trim("toAddress") ILIKE '0x%' THEN lower(trim("toAddress")) ELSE trim("toAddress") END AS addr,
        COUNT(DISTINCT "tenantId")::int AS tenants, COUNT(DISTINCT "userId")::int AS users,
        COALESCE(SUM(amount), 0)::bigint AS total
      FROM "Transaction" WHERE type = 'WITHDRAWAL' AND "toAddress" IS NOT NULL AND trim("toAddress") <> ''
      GROUP BY 1 HAVING COUNT(DISTINCT "tenantId") >= 2 OR COUNT(DISTINCT "userId") >= 3
      ORDER BY COUNT(DISTINCT "tenantId") DESC, COUNT(DISTINCT "userId") DESC LIMIT ${ADDR_LIMIT}`,
    // 精确跨租户地址总数(≥2 租户),不受明细 LIMIT 截断影响。
    prisma.$queryRaw<Array<{ n: number }>>`
      SELECT COUNT(*)::int AS n FROM (
        SELECT 1 FROM "Transaction" WHERE type = 'WITHDRAWAL' AND "toAddress" IS NOT NULL AND trim("toAddress") <> ''
        GROUP BY CASE WHEN trim("toAddress") ILIKE '0x%' THEN lower(trim("toAddress")) ELSE trim("toAddress") END
        HAVING COUNT(DISTINCT "tenantId") >= 2
      ) s`,
  ]);

  const pendBy = new Map(pending.map((r) => [r.tid, r]));
  const lotBy = new Map(lottery.map((r) => [r.tid, r]));
  // 两列都按**期数**,不按人次(口径与证伪在 `lotteryRiskSpec`)。
  const revIssuesBy = reversalIssuesByTenant(reversal.map((r) => ({ tid: r.tid, drawId: r.draw_id, n: r.n })));
  const voidIssuesBy = voidAfterCloseIssuesByTenant(lotteryVoid.map((r) => ({ tid: r.tid, drawId: r.draw_id, afterClose: r.after_close, n: r.n })));
  const dailyBy = new Map<string, { day: string; ggr: bigint }[]>();
  for (const r of daily) {
    const list = dailyBy.get(r.tid) ?? [];
    list.push({ day: r.day, ggr: r.ggr });
    dailyBy.set(r.tid, list);
  }

  const rows = tenants.map((t) => {
    const p = pendBy.get(t.id);
    const l = lotBy.get(t.id);
    // 尾部连续 GGR 为负天数:按**日历日**从今日 UTC 逐日回溯——无活动日(GGR=0)中断连续,
    // 不能只在有活动的日里数(否则被零活动日隔开的两段会被误连成一段,高估风险信号)。
    const ggrByDay = new Map((dailyBy.get(t.id) ?? []).map((d) => [d.day, d.ggr]));
    let consecutiveNegDays = 0;
    // **按这个租户自己的日历日往回走**(2026-08-12):上面的 SQL 已按租户时区归日,
    // 游标要用同一把尺子生成 key,否则两边永远对不上、这个信号恒为 0。
    const tz = tzOffsetFromConfig(t.config);
    let cursorMs = tzDayStartUtc(new Date(), tz).getTime();
    for (let i = 0; i < 366; i++) {
      const key = tenantDayKey(new Date(cursorMs), tz);
      if ((ggrByDay.get(key) ?? 0n) < 0n) { consecutiveNegDays++; cursorMs -= 86_400_000; }
      else break;
    }
    return {
      tenantId: t.id, name: t.name, slug: t.slug,
      pendingWithdrawalCount: p?.n ?? 0, pendingWithdrawalCents: p?.cents ?? 0n,
      lotteryExposureCount: l?.n ?? 0, lotteryExposureCents: l?.exposure ?? 0n,
      // 字段名带 Issue = 单位是**期**。旧名 `reversalCount` 已废,改名是有意的:
      // 单位从人次改成期数时不换名字,消费方会照旧当「次数」读(纪律 ③ 画血缘)。
      reversalIssueCount: revIssuesBy.get(t.id) ?? 0,
      voidAfterCloseIssueCount: voidIssuesBy.get(t.id) ?? 0,
      consecutiveNegDays,
    };
  }).sort((a, b) => {
    const av = a.pendingWithdrawalCents + a.lotteryExposureCents;
    const bv = b.pendingWithdrawalCents + b.lotteryExposureCents;
    return av < bv ? 1 : av > bv ? -1 : 0;
  });

  const sharedAddresses = shared.map((r) => ({ address: r.addr, tenants: r.tenants, users: r.users, totalCents: r.total }));
  return {
    rangeDays: Math.max(1, Math.min(365, Math.floor(days))),
    rows, sharedAddresses,
    sharedTruncated: sharedAddresses.length >= ADDR_LIMIT, // 明细达上限 → 提示可能还有更多
    totals: {
      pendingWithdrawalCents: rows.reduce((s, r) => s + r.pendingWithdrawalCents, 0n),
      lotteryExposureCents: rows.reduce((s, r) => s + r.lotteryExposureCents, 0n),
      crossTenantAddresses: crossCount[0]?.n ?? 0, // 精确总数,不受明细 LIMIT 影响
    },
  };
}

// ── 租户成长曲线(按开通日对齐逐周)──────────────────────────────────────────────
// 哪个租户开通数周还没起量(需扶持)。逐租户 GGR/活跃爬坡(样本少,不求统计平均)。
export async function growthCurve(maxWeeks: number) {
  const wk = Math.max(4, Math.min(52, Math.floor(maxWeeks)));
  const tenants = await prisma.tenant.findMany({ select: { id: true, name: true, slug: true, createdAt: true, config: true } });
  // 每租户自己的时区:下面把注册日归到租户本地日,与查询里的 `day` 同源。
  const tzOf = new Map(tenants.map((t) => [t.id, tzOffsetFromConfig(t.config)]));
  const ggr = await prisma.$queryRaw<Array<{ tid: string; day: string; ggr: bigint }>>`
    SELECT j."tenantId" AS tid, to_char(j."createdAt" + ${Prisma.raw(TENANT_TZ_SHIFT_SQL)}, 'YYYY-MM-DD') AS day, COALESCE(SUM(p.amount), 0)::bigint AS ggr
    FROM "Posting" p JOIN "JournalEntry" j ON j.id = p."journalEntryId" JOIN "Account" a ON a.id = p."accountId"
      JOIN "Tenant" t ON t.id = j."tenantId"
    WHERE a.currency = ${CUR} AND a.type = 'HOUSE' AND j.type IN ('BET','PAYOUT') GROUP BY 1, 2`;
  const act = await prisma.$queryRaw<Array<{ tid: string; day: string; n: number }>>`
    SELECT "tenantId" AS tid, day, COUNT(DISTINCT "userId")::int AS n FROM (
      SELECT g."tenantId", g."userId", to_char(g."createdAt" + ${Prisma.raw(TENANT_TZ_SHIFT_SQL)}, 'YYYY-MM-DD') AS day
        FROM "GameRound" g JOIN "Tenant" t ON t.id = g."tenantId"
      UNION ALL SELECT l."tenantId", l."userId", to_char(l."createdAt" + ${Prisma.raw(TENANT_TZ_SHIFT_SQL)}, 'YYYY-MM-DD')
        FROM "LotteryBet" l JOIN "Tenant" t ON t.id = l."tenantId"
      UNION ALL SELECT pt."tenantId", pt."userId", to_char(pt."createdAt" + ${Prisma.raw(TENANT_TZ_SHIFT_SQL)}, 'YYYY-MM-DD')
        FROM "ProviderTransaction" pt JOIN "Tenant" t ON t.id = pt."tenantId" WHERE pt.type = 'BET'
    ) s GROUP BY 1, 2`;

  const dayMs = 86_400_000;
  const weekOf = (tid: string, day: string, regMs: number) => Math.floor((Date.parse(day + 'T00:00:00Z') - regMs) / (7 * dayMs));
  const series = tenants.map((t) => {
    // **注册日与活跃日必须同一把钟**(2026-08-12 复审补)。上面那两条查询的 `day` 已经
    // 按各租户自己的时区归日(批一),而这里的注册日原来还是 `toISOString()` = UTC 日 ——
    // 减法两边用两个钟,一个 UTC 20:00 建的 UTC+8 租户,它的「第 0 周」会早一天开始,
    // 整条成长曲线整体错位一格。零报错,只是曲线看着不太对。
    const regMs = Date.parse(tenantDayKey(t.createdAt, tzOf.get(t.id) ?? DEFAULT_TZ_OFFSET_MIN) + 'T00:00:00Z');
    const buckets = new Map<number, { ggrCents: bigint; activeDays: number; act: number }>();
    for (const r of ggr) if (r.tid === t.id) {
      const w = weekOf(t.id, r.day, regMs);
      if (w < 0 || w >= wk) continue;
      const b = buckets.get(w) ?? { ggrCents: 0n, activeDays: 0, act: 0 };
      b.ggrCents += r.ggr; buckets.set(w, b);
    }
    for (const r of act) if (r.tid === t.id) {
      const w = weekOf(t.id, r.day, regMs);
      if (w < 0 || w >= wk) continue;
      const b = buckets.get(w) ?? { ggrCents: 0n, activeDays: 0, act: 0 };
      b.act += r.n; buckets.set(w, b); // 周活跃 = 该周各日活跃去重人数之和的近似(日粒度)
    }
    const points = [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([weekOffset, b]) => ({ weekOffset, ggrCents: b.ggrCents, activeDayUsers: b.act }));
    return { tenantId: t.id, name: t.name, slug: t.slug, weeksSinceSignup: Math.max(0, Math.floor((Date.now() - regMs) / (7 * dayMs))), points };
  }).filter((s) => s.points.length > 0);
  return { maxWeeks: wk, series };
}

/** 跨租户市场分布的一行:某租户 × 某国家的玩家数。 */
export interface MarketRow { tenantId: string; name: string; country: string | null; players: number }

/**
 * 跨租户市场分布(平台侧,2026-08-01)。`basis` 决定看**注册地**还是**最近登录地**。
 *
 * **「未识别」必须作为一格显式返回**(country=null)—— 只画已识别的那部分,分布图会假装
 * 所有玩家都认出了国家。数据集没导入时图上什么都不缺,只是全都落进未识别里,
 * 而不显示这一格的话,运营会得出「我们没有海外玩家」这个正好相反的结论。
 */
export async function marketDistribution(basis: 'signup' | 'last'): Promise<MarketRow[]> {
  const tenants = await prisma.tenant.findMany({ select: { id: true, name: true } });
  const nameOf = new Map(tenants.map((t) => [t.id, t.name]));
  const flat: MarketRow[] = [];
  if (basis === 'last') {
    const rows = await prisma.user.groupBy({ by: ['tenantId', 'lastCountry'], _count: { _all: true } });
    for (const r of rows) flat.push({ tenantId: r.tenantId, name: nameOf.get(r.tenantId) ?? r.tenantId, country: r.lastCountry ?? null, players: r._count._all });
  } else {
    const rows = await prisma.user.groupBy({ by: ['tenantId', 'country'], _count: { _all: true } });
    for (const r of rows) flat.push({ tenantId: r.tenantId, name: nameOf.get(r.tenantId) ?? r.tenantId, country: r.country ?? null, players: r._count._all });
  }
  return flat.sort((a, b) => b.players - a.players);
}
