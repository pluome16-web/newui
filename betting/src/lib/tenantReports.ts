import 'server-only';
import { REWARD_LABEL } from './playerRewardsSpec';
import { prisma } from './prisma';
import { reportTzOf } from './reportTz';
import { tzWindowStartUtc } from './reportWindow';
import {
  channelKeyOf, classifyAcquisition, isMature, suspectCaptureStopped, touchDataTrustworthy,
} from './acquisitionSpec';
import { CASH_PRIMITIVE } from './promoGrantSql';
import { LOCKED_GRANT_ROWS } from './promoGrantSql';
import { completionBps, costRateBps } from './promoStatsSpec';
import { ACCOUNT_CURRENCY } from './money';

// 租户经营分析报表(纯读聚合,无 schema 改动)。全部 tenant 作用域。
// 资金口径以**双分录账本 Posting**为单一真相(postings 恒和为 0,天然对账无误差)。
// 账本主流水为 USD(充值统一折 USD 入账、游戏/六合彩 USD);故限定 currency='USD',
// 边缘非 USD 账户(量极小)不计入,避免静态汇率折算引入的资损噪声。
const CUR = ACCOUNT_CURRENCY;

/**
 * 区间起点:**租户时区**的今天 00:00 往前推 (days-1) 个整天(含今天的 days 天窗)。
 *
 * 2026-08-12(ADR-42 批一)之前这里用 `setHours` —— 服务器进程时区的今天零点。
 * 而**归日**当时用的是不带位移的 `to_char`(= UTC)。也就是说窗口按一把尺子取、
 * 分桶按另一把尺子切:UTC+8 租户每天 00:00–08:00 的流水被记到**前一天**,
 * 而返水、概览、返现全都按租户时区归日 —— 同一笔钱在不同页面属于不同的一天,且零报错。
 * 现在两者都是租户时区。
 */
function sinceOf(days: number, tzOffsetMin: number): Date {
  return tzWindowStartUtc(new Date(), days, tzOffsetMin);
}

// 玩家实际到手才算营销成本(发放但未打够码/未领取不算);按账本 reason 归类。
// 平台侧毛利桥(platformReports)复用同一口径,故导出。
export const COST_REASONS: Record<string, string> = {
  bonus_convert: '奖金转真金',
  cashback: '亏损返现',
  checkin: '签到',
  rebate_claim: 'VIP 返水',
  referral_claim: '推广返佣',
  referral_milestone: '推广里程碑',
  vip_reward: 'VIP 礼金',
};

// ── 资金毛利桥 ──────────────────────────────────────────────────────────────
// 游戏净收入(GGR)+ 提现手续费 − 营销成本(玩家实际到手)= 运营毛利。
// GGR/手续费来自 HOUSE 账户净额;充提来自 EXTERNAL;营销成本来自 USER 侧到账的 reason。
export async function fundBridge(tenantId: string, days: number) {
  const tz = await reportTzOf(tenantId);
  const since = sinceOf(days, tz);

  // (账户类型 × 分录类型)净额矩阵 —— 一次扫描推导 GGR/充提/手续费。
  const matrix = await prisma.$queryRaw<Array<{ acct: string; jtype: string; total: bigint }>>`
    SELECT a.type::text AS acct, j.type::text AS jtype, COALESCE(SUM(p.amount), 0)::bigint AS total
    FROM "Posting" p
    JOIN "JournalEntry" j ON j.id = p."journalEntryId"
    JOIN "Account" a ON a.id = p."accountId"
    WHERE j."tenantId" = ${tenantId} AND j."createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND a.currency = ${CUR}
    GROUP BY a.type, j.type`;
  const m = (acct: string, jtype: string) => matrix.find((r) => r.acct === acct && r.jtype === jtype)?.total ?? 0n;

  // 游戏净收入(GGR):HOUSE 因 BET 收入 + 因 PAYOUT 支出(负)。六合彩派彩/退款/作废走 PAYOUT,冲正走 ADJUSTMENT。
  const ggrCents = m('HOUSE', 'BET') + m('HOUSE', 'PAYOUT');
  const houseAdjustCents = m('HOUSE', 'ADJUSTMENT'); // 六合彩结算后冲正回收派彩等
  const feeIncomeCents = m('HOUSE', 'WITHDRAWAL'); // 提现手续费入 HOUSE
  // 真实资金:EXTERNAL 在 DEPOSIT 为 −总充值,在 WITHDRAWAL 为 +净出金。
  const depositCents = -m('EXTERNAL', 'DEPOSIT');
  const withdrawalCents = m('EXTERNAL', 'WITHDRAWAL');
  const netDepositCents = depositCents - withdrawalCents;

  // 营销成本(玩家实际到手,按 reason)。
  const costRows = await prisma.$queryRaw<Array<{ reason: string | null; total: bigint }>>`
    SELECT j.metadata->>'reason' AS reason, COALESCE(SUM(p.amount), 0)::bigint AS total
    FROM "Posting" p
    JOIN "JournalEntry" j ON j.id = p."journalEntryId"
    JOIN "Account" a ON a.id = p."accountId"
    WHERE j."tenantId" = ${tenantId} AND j."createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC'
      AND a.type = 'USER' AND a.currency = ${CUR} AND p.amount > 0
      AND j.metadata->>'reason' = ANY(${Object.keys(COST_REASONS)})
    GROUP BY 1`;
  const costs = Object.keys(COST_REASONS).map((reason) => ({
    reason, label: COST_REASONS[reason],
    amountCents: costRows.find((r) => r.reason === reason)?.total ?? 0n,
  }));
  const marketingCostCents = costs.reduce((s, c) => s + c.amountCents, 0n);

  const grossMarginCents = ggrCents + houseAdjustCents + feeIncomeCents - marketingCostCents;

  // 每日趋势:净存款 + GGR,**按租户时区归日**(与窗口同一把尺子;见 sinceOf 的说明)。
  const daily = await prisma.$queryRaw<Array<{ day: string; ext_dep: bigint; ext_wd: bigint; ggr: bigint }>>`
    SELECT to_char(j."createdAt" + (${tz} * INTERVAL '1 minute'), 'YYYY-MM-DD') AS day,
      COALESCE(SUM(p.amount) FILTER (WHERE a.type = 'EXTERNAL' AND j.type = 'DEPOSIT'), 0)::bigint AS ext_dep,
      COALESCE(SUM(p.amount) FILTER (WHERE a.type = 'EXTERNAL' AND j.type = 'WITHDRAWAL'), 0)::bigint AS ext_wd,
      COALESCE(SUM(p.amount) FILTER (WHERE a.type = 'HOUSE' AND j.type IN ('BET', 'PAYOUT')), 0)::bigint AS ggr
    FROM "Posting" p
    JOIN "JournalEntry" j ON j.id = p."journalEntryId"
    JOIN "Account" a ON a.id = p."accountId"
    WHERE j."tenantId" = ${tenantId} AND j."createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND a.currency = ${CUR}
    GROUP BY 1 ORDER BY 1`;
  const trend = daily.map((d) => ({
    date: d.day,
    netDepositCents: -(d.ext_dep + d.ext_wd), // 充值 − 出金
    ggrCents: d.ggr,
  }));

  return {
    ggrCents, houseAdjustCents, feeIncomeCents, marketingCostCents, grossMarginCents,
    depositCents, withdrawalCents, netDepositCents,
    costs, trend,
  };
}

// ── 资金流转化(充值/提现)────────────────────────────────────────────────────
export async function fundFlow(tenantId: string, days: number) {
  const tz = await reportTzOf(tenantId);
  const since = sinceOf(days, tz);

  // 充值订单:按状态计数 + 已入账 USD;成功率 = CREDITED / 全部;平均到账时长(秒)。
  const depByStatus = await prisma.depositOrder.groupBy({
    by: ['status'], where: { tenantId, createdAt: { gte: since } }, _count: true, _sum: { creditedUsdCents: true },
  });
  const depByNetwork = await prisma.$queryRaw<Array<{ network: string | null; cnt: number; credited: bigint }>>`
    SELECT COALESCE(network::text, '法币') AS network, COUNT(*)::int AS cnt, COALESCE(SUM("creditedUsdCents"), 0)::bigint AS credited
    FROM "DepositOrder" WHERE "tenantId" = ${tenantId} AND "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND status = 'CREDITED'
    GROUP BY 1 ORDER BY 3 DESC`;
  const [creditTime] = await prisma.$queryRaw<Array<{ avg_sec: number | null; n: number }>>`
    SELECT AVG(EXTRACT(EPOCH FROM ("creditedAt" - "createdAt")))::float AS avg_sec, COUNT(*)::int AS n
    FROM "DepositOrder" WHERE "tenantId" = ${tenantId} AND "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND status = 'CREDITED' AND "creditedAt" IS NOT NULL`;

  const depTotal = depByStatus.reduce((s, r) => s + (r._count as number), 0);
  const depCredited = depByStatus.find((r) => r.status === 'CREDITED')?._count ?? 0;
  const depCreditedCents = depByStatus.find((r) => r.status === 'CREDITED')?._sum.creditedUsdCents ?? 0n;

  // 提现(Transaction WITHDRAWAL):按状态、payout 链上状态计数 + 金额。
  const wdByStatus = await prisma.transaction.groupBy({
    by: ['status'], where: { tenantId, type: 'WITHDRAWAL', createdAt: { gte: since } }, _count: true, _sum: { amount: true },
  });
  const wdByPayout = await prisma.transaction.groupBy({
    by: ['payoutStatus'], where: { tenantId, type: 'WITHDRAWAL', createdAt: { gte: since } }, _count: true,
  });
  const wdTotal = wdByStatus.reduce((s, r) => s + (r._count as number), 0);
  const wdCompleted = wdByStatus.find((r) => r.status === 'COMPLETED')?._count ?? 0;
  const wdCompletedCents = wdByStatus.find((r) => r.status === 'COMPLETED')?._sum.amount ?? 0n;
  const wdRejected = wdByStatus.filter((r) => r.status === 'FAILED' || r.status === 'CANCELLED').reduce((s, r) => s + (r._count as number), 0);

  return {
    deposit: {
      total: depTotal, credited: depCredited, creditedCents: depCreditedCents,
      successRateBps: depTotal > 0 ? Math.round((depCredited / depTotal) * 10000) : 0,
      avgCreditSec: creditTime?.avg_sec ?? null,
      byStatus: depByStatus.map((r) => ({ status: r.status, count: r._count as number })),
      byNetwork: depByNetwork.map((r) => ({ network: r.network, count: r.cnt, creditedCents: r.credited })),
    },
    withdrawal: {
      total: wdTotal, completed: wdCompleted, completedCents: wdCompletedCents, rejected: wdRejected,
      byStatus: wdByStatus.map((r) => ({ status: r.status, count: r._count as number, amountCents: r._sum.amount ?? 0n })),
      byPayout: wdByPayout.map((r) => ({ payoutStatus: r.payoutStatus, count: r._count as number })),
    },
  };
}

// ── 玩家价值分析(LTV / 价值分层 / 流失预警)────────────────────────────────
// 累计口径(不限区间):每玩家充值/提现/净存款/平台 GGR 贡献 + 最近下注 + 注册时长。
// 账本 USER 账户按 userId 聚合;活跃取三个下注源 createdAt 的 max。
//
// **分层口径已收编到画像 S/A/B/C**(PRD 2026-07-29):此前按净存款一刀切的
// 鲸鱼/海豚/小鱼三档退役 —— 两套叫法说同一件事且口径不同,运营两边看必然对不上。
// 现读 User.valueBand 物化档(综合分:净存款+GGR+活跃,口径与用户列表/画像抽屉同源,
// 「画像维度配置」页可调);流失预警同理改为「lifecycle ∈ {衰退,流失} × 价值档 ≥ B」,
// 退役旧的"净存款 ≥ $50 且 7 天未下注"魔法线。分层人数与旧口径不可比,页面已标注。

export interface LedgerUserRow { uid: string; dep: bigint; wd: bigint; bet: bigint; payout: bigint }

/**
 * 按玩家把账本 pivot 成一行(**终身累计**,不带时间窗)。
 *
 * **这是「玩家价值」与「渠道效果」两个视图共用的唯一实现**,不许各写一份。
 * 理由不是洁癖:`GGR 贡献 = −(投注 + 派彩)`、`净存款 = 充 − 提` 这两个口径写两遍的话,
 * 下次谁只改了其中一处(比如把冲正也算进去),两页会给出**两个都看起来合理**的数字,
 * 而没有任何测试会红。守卫钉住这段查询在全库只出现一次。
 *
 * ⚠️ 已知规模天花板:调用方普遍拿返回的 uid 去做 `id: { in: [...] }`,
 * 玩家上万时会撞 Postgres 参数上限。当前规模极小,**接受并登记**
 * (与 `.claude/rules/change-discipline.md` 的「规模 = 极小」同一条)。
 */
async function ledgerByUser(tenantId: string): Promise<LedgerUserRow[]> {
  return prisma.$queryRaw<LedgerUserRow[]>`
    SELECT a."userId" AS uid,
      COALESCE(SUM(p.amount) FILTER (WHERE j.type = 'DEPOSIT'), 0)::bigint AS dep,
      COALESCE(SUM(p.amount) FILTER (WHERE j.type = 'WITHDRAWAL'), 0)::bigint AS wd,
      COALESCE(SUM(p.amount) FILTER (WHERE j.type = 'BET'), 0)::bigint AS bet,
      COALESCE(SUM(p.amount) FILTER (WHERE j.type = 'PAYOUT'), 0)::bigint AS payout
    FROM "Posting" p
    JOIN "JournalEntry" j ON j.id = p."journalEntryId"
    JOIN "Account" a ON a.id = p."accountId"
    WHERE a.type = 'USER' AND a.currency = ${CUR} AND a."userId" IS NOT NULL AND j."tenantId" = ${tenantId}
      -- 营销小游戏的下注 / 派彩不进玩家价值(PRD 2026-09-19-minigames-wheel-chohan §3.9 ①)
      AND (j.metadata->>'minigame') IS DISTINCT FROM 'true'
    GROUP BY a."userId"`;
}

export async function playerValue(tenantId: string) {
  // 账本按玩家 pivot(充值/提现/投注/派彩)。
  const led = await ledgerByUser(tenantId);
  if (led.length === 0) return { summary: { totalPlayers: 0, payingPlayers: 0, netDepositCents: 0n, ggrContribCents: 0n }, tiers: [], topValue: [], churn: [] };

  // 每玩家最近下注(三源 union max)。
  const act = await prisma.$queryRaw<Array<{ uid: string; last_bet: Date | null }>>`
    SELECT uid, MAX(t) AS last_bet FROM (
      SELECT "userId" AS uid, MAX("createdAt") AS t FROM "GameRound" WHERE "tenantId" = ${tenantId} GROUP BY 1
      UNION ALL SELECT "userId", MAX("createdAt") FROM "LotteryBet" WHERE "tenantId" = ${tenantId} GROUP BY 1
      UNION ALL SELECT "userId", MAX("createdAt") FROM "ProviderTransaction" WHERE "tenantId" = ${tenantId} AND type = 'BET' GROUP BY 1
      -- 营销小游戏计入「最近下注」(不计价值,§3.9 ①)
      UNION ALL SELECT "userId", MAX("createdAt") FROM "MiniGameRound" WHERE "tenantId" = ${tenantId} GROUP BY 1
    ) s GROUP BY uid`;
  const lastBetBy = new Map(act.map((r) => [r.uid, r.last_bet]));

  const users = await prisma.user.findMany({
    where: { tenantId, id: { in: led.map((r) => r.uid) } },
    select: { id: true, username: true, vipLevel: true, status: true, createdAt: true, valueBand: true, lifecycle: true },
  });
  const userBy = new Map(users.map((u) => [u.id, u]));

  const now = Date.now();
  const rows = led.map((r) => {
    const u = userBy.get(r.uid);
    const depositCents = r.dep;
    const withdrawalCents = -r.wd; // wd 为负,取正
    const netDepositCents = r.dep + r.wd; // 充 − 提
    const ggrContribCents = -(r.bet + r.payout); // 平台从该玩家赚 = 投注 − 派彩
    const lastBet = lastBetBy.get(r.uid) ?? null;
    return {
      userId: r.uid, username: u?.username ?? r.uid, vipLevel: u?.vipLevel ?? 0, status: u?.status ?? 'ACTIVE',
      createdAt: u?.createdAt ?? null,
      valueBand: u?.valueBand ?? 'none', lifecycle: u?.lifecycle ?? 'new',
      depositCents, withdrawalCents, netDepositCents, ggrContribCents,
      lastBetAt: lastBet,
      daysSinceBet: lastBet ? Math.floor((now - lastBet.getTime()) / 86_400_000) : null,
    };
  });

  // 分层:读画像物化档(单一口径;标签文案由前端从维度字典渲染)。
  const BAND_ORDER = ['S', 'A', 'B', 'C', 'none'] as const;
  const tierAgg = new Map<string, { count: number; netDepositCents: bigint }>();
  for (const r of rows) {
    const g = tierAgg.get(r.valueBand) ?? { count: 0, netDepositCents: 0n };
    g.count += 1; g.netDepositCents += r.netDepositCents; tierAgg.set(r.valueBand, g);
  }
  const tiers = BAND_ORDER.map((t) => ({ key: t, count: tierAgg.get(t)?.count ?? 0, netDepositCents: tierAgg.get(t)?.netDepositCents ?? 0n }));

  const byNet = [...rows].sort((a, b) => (a.netDepositCents < b.netDepositCents ? 1 : a.netDepositCents > b.netDepositCents ? -1 : 0));
  const topValue = byNet.slice(0, 30);
  // 流失预警:生命周期 ∈ {衰退, 流失} × 价值档 ≥ B —— 与画像同源推导,不再单独维护魔法线。
  const churn = byNet.filter((r) => ['declining', 'churned'].includes(r.lifecycle) && ['S', 'A', 'B'].includes(r.valueBand)).slice(0, 30);

  const payingPlayers = rows.filter((r) => r.netDepositCents > 0n).length;
  const summary = {
    totalPlayers: rows.length, payingPlayers,
    netDepositCents: rows.reduce((s, r) => s + r.netDepositCents, 0n),
    ggrContribCents: rows.reduce((s, r) => s + r.ggrContribCents, 0n),
  };
  return { summary, tiers, topValue, churn };
}

// ── 活动 ROI(奖金投放效益)───────────────────────────────────────────────────
// 口径全部来自 BonusGrant + Campaign,按 grant.createdAt 落区间,不做脆弱的 GGR 归因:
//   发放 granted    = Σ amountCents(名义投入)
//   实际成本 converted = Σ convertedCents(真金到手 —— 唯一真实现金支出,与资金桥 bonus_convert 同源)
//   未兑付节省 forfeited = 终态(EXPIRED/CANCELLED)未转真金部分(发放但没花出去)
//   驱动打码 wagering = Σ wageringProgressCents(奖金撬动的有效流水)
//   成本率 = converted/granted;完成率 = COMPLETED/grants;杠杆 = wagering/converted(前端算,展示比率)
// campaignId 为 null 的发放(推广里程碑/VIP 等非活动奖金)归入「非活动发放」一行。
// 周期结算现金档的**占位** BonusGrant(sourceType='cashback')不进上面任何一项:那笔是现金,
// 只在现金列记一次(`LOCKED_GRANT_ROWS`,2026-12-20 X2;此前它在名义发放 / 实际成本里又出现一次,花费显示成 2 倍)。
const TRIGGER_LABEL: Record<string, string> = { MANUAL: '手动发放', DEPOSIT: '充值赠送', CASHBACK: '亏损返现' };
/** L3 规则的触发档 → 运营语言。与旧 `Campaign.trigger` 分开:两者枚举名不同、
 *  含义一一对应,合成一张表会在加档时悄悄错位。 */
const RULE_TRIGGER_LABEL: Record<string, string> = { EVENT: '充值赠送', SWEEP: '亏损返现', INVOCATION: '手动发放' };

export async function campaignRoi(tenantId: string, days: number) {
  const tz = await reportTzOf(tenantId);
  const since = sinceOf(days, tz);
  const rows = await prisma.$queryRaw<Array<{
    cid: string | null; rid: string | null; name: string | null; rule_name: string | null;
    trigger: string | null; status: string | null; rule_status: string | null; rule_trigger: string | null;
    grants: number; players: number; granted: bigint; converted: bigint; wagering: bigint;
    completed: number; active: number; forfeited_cnt: number; forfeited: bigint;
    has_promo: boolean;
  }>>`
    SELECT g."campaignId" AS cid, g."ruleId" AS rid,
      c.name AS name, c.trigger::text AS trigger, c.status::text AS status,
      r."displayName" AS rule_name, r.status::text AS rule_status, r."triggerKind"::text AS rule_trigger,
      BOOL_OR(g."sourceType" = 'promo') AS has_promo,
      COUNT(*)::int AS grants,
      COUNT(DISTINCT g."userId")::int AS players,
      COALESCE(SUM(g."amountCents"), 0)::bigint AS granted,
      COALESCE(SUM(g."convertedCents"), 0)::bigint AS converted,
      COALESCE(SUM(g."wageringProgressCents"), 0)::bigint AS wagering,
      COUNT(*) FILTER (WHERE g.status = 'COMPLETED')::int AS completed,
      COUNT(*) FILTER (WHERE g.status = 'ACTIVE')::int AS active,
      COUNT(*) FILTER (WHERE g.status IN ('EXPIRED', 'CANCELLED'))::int AS forfeited_cnt,
      COALESCE(SUM(g."amountCents" - g."convertedCents") FILTER (WHERE g.status IN ('EXPIRED', 'CANCELLED')), 0)::bigint AS forfeited
    FROM "BonusGrant" g
    LEFT JOIN "Campaign" c ON c.id = g."campaignId" AND c."tenantId" = ${tenantId}
    LEFT JOIN "PromoRule" r ON r.id = g."ruleId" AND r."tenantId" = ${tenantId}
    WHERE g."tenantId" = ${tenantId} AND g."createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND g.currency = ${CUR}
      -- 周期结算现金档的占位行不是锁定奖金:那笔钱由下面的现金查询记一次(X2,见 promoGrantSql 的 LOCKED_GRANT_ROWS)
      AND ${LOCKED_GRANT_ROWS}
    -- ── 分组维度(2026-07-25 加 ruleId)────────────────────────────────────────
    -- ruleId 排在第一位:双轨退役后原生规则的 grant campaignId 全是 null,此前它们
    -- 塌成一行「规则发放(未关联活动)」—— 运营配了 5 条活动,报表只能告诉他这 5 条
    -- 加起来花了多少,说不出哪条 ROI 高、哪条该关。营销闭环缺的正是这一环。
    -- 迁移产物同时有 campaignId 与 ruleId,按 (campaignId, ruleId) 分组仍是一行(一一对应)。
    -- 最后那个 CASE 只在两者皆 null 时生效:把 promo(理论上不该出现)与 VIP/推广礼金分开。
    -- 注意:这段是 SQL 模板字面量里的注释,**不能出现反引号** —— 它会把模板串截断,
    -- 报出来的却是十几行开外的语法错(踩过一次)。
    GROUP BY g."ruleId", g."campaignId", c.name, c.trigger, c.status, r."displayName", r.status, r."triggerKind",
      CASE WHEN g."campaignId" IS NULL AND g."ruleId" IS NULL THEN (g."sourceType" = 'promo') ELSE NULL END
    ORDER BY converted DESC, granted DESC`;

  // ── 现金发放(2026-08-08 补,PRD §3.3 发现①)────────────────────────────────
  // 上面那条 SQL 只扫 `BonusGrant` —— 而**即时现金发放不产生 BonusGrant**
  // (亏损返现选现金档、手动发现金,走 `creditCash` 原语只写 `RewardGrant` + 账本)。
  // 于是一条纯现金活动在这张表里**一行都没有**:钱花出去了,报表上完全看不见,
  // 而运营看到的是"这条活动没花钱",不是"这条活动没数据"。
  //
  // 两种钱**不相加**:锁定奖金的「名义发放」要打够码转真金才成为实际成本,
  // 现金则是发出去就是真金。合成一列会得到一个对应不上账本任何一笔的数。
  const cashRows = await prisma.$queryRaw<Array<{ rid: string; cash: bigint; n: number; players: number }>>`
    SELECT r."ruleId" AS rid, COALESCE(SUM(r."amountCents"), 0)::bigint AS cash,
           COUNT(*)::int AS n, COUNT(DISTINCT r."userId")::int AS players
    FROM "RewardGrant" r
    WHERE r."tenantId" = ${tenantId} AND r."createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND r.currency = ${CUR}
      AND r.primitive = ${CASH_PRIMITIVE} AND r."ruleId" IS NOT NULL
    GROUP BY r."ruleId"`;
  const cashByRule = new Map(cashRows.map((r) => [r.rid, r]));

  const campaigns = rows.map((r) => ({
    campaignId: r.cid,
    ruleId: r.rid,
    // 命名优先级:规则名 > 活动名 > 兜底桶。**规则名优先**是因为迁移产物的活动名往往
    // 是历史叫法,而运营现在在规则页维护的是规则名 —— 报表里出现他改不到的名字会很困惑。
    name: r.rule_name ?? (r.cid ? (r.name ?? '(已删除活动)') : r.rid ? '(已删除规则)' : r.has_promo ? '规则发放(规则已不存在)' : '非活动发放(推广/VIP 礼金等)'),
    // 触发类型同理:规则的 triggerKind 更准(活动的 trigger 是迁移前的口径)。
    trigger: r.rule_trigger ?? r.trigger,
    triggerLabel: r.rule_trigger
      ? (RULE_TRIGGER_LABEL[r.rule_trigger] ?? r.rule_trigger)
      : r.trigger ? (TRIGGER_LABEL[r.trigger] ?? r.trigger) : '—',
    status: r.rule_status ?? r.status,
    grants: r.grants, players: r.players,
    grantedCents: r.granted, convertedCents: r.converted, forfeitedCents: r.forfeited, wageringCents: r.wagering,
    completed: r.completed, active: r.active, forfeitedCount: r.forfeited_cnt,
    cashCents: r.rid ? (cashByRule.get(r.rid)?.cash ?? 0n) : 0n,
    cashGrants: r.rid ? (cashByRule.get(r.rid)?.n ?? 0) : 0,
    costRateBps: costRateBps(r.granted, r.converted),
    completionBps: completionBps(r.completed, r.grants),
  }));

  // **只发过现金的规则在上面一行都没有** —— 必须补出来,否则它们永远不出现在报表里。
  const seenRuleIds = new Set(campaigns.map((c) => c.ruleId).filter((x): x is string => !!x));
  const cashOnlyIds = cashRows.map((r) => r.rid).filter((id) => !seenRuleIds.has(id));
  if (cashOnlyIds.length) {
    const cashRules = await prisma.promoRule.findMany({
      where: { tenantId, id: { in: cashOnlyIds } },
      select: { id: true, displayName: true, status: true, triggerKind: true },
    });
    const byId = new Map(cashRules.map((r) => [r.id, r]));
    for (const id of cashOnlyIds) {
      const c = cashByRule.get(id)!;
      const meta = byId.get(id);
      campaigns.push({
        campaignId: null, ruleId: id,
        name: meta?.displayName ?? '(已删除规则)',
        trigger: meta?.triggerKind ?? null,
        triggerLabel: meta ? (RULE_TRIGGER_LABEL[meta.triggerKind] ?? meta.triggerKind) : '—',
        status: meta?.status ?? null,
        grants: 0, players: c.players,
        grantedCents: 0n, convertedCents: 0n, forfeitedCents: 0n, wageringCents: 0n,
        completed: 0, active: 0, forfeitedCount: 0,
        cashCents: c.cash, cashGrants: c.n,
        costRateBps: 0, completionBps: 0,
      });
    }
    // 现金活动按发放额插到合适位置(原查询按 converted / granted 排序,补出来的这些
    // 两者都是 0,直接 push 会全部沉到表底 —— 一条花了最多钱的现金活动排在最后)。
    //
    // ⚠️ 这里 `converted + cash` 相加**不违反「两种钱不相加」**:那条规矩说的是
    // 「名义发放(granted)」不能与现金相加。而 converted 与 cash 都是**真金已经出门**
    // 的钱,同一维度,排序按它才是「谁最花钱谁在前」。展示层仍分两列,不给合计。
    campaigns.sort((a, b) => {
      const av = a.convertedCents + a.cashCents;
      const bv = b.convertedCents + b.cashCents;
      return av === bv ? 0 : (av < bv ? 1 : -1);
    });
  }

  // 概览(计数/金额可加;去重玩家单独查,避免跨活动重复计数)。
  // 去重人数**刻意不带** `LOCKED_GRANT_ROWS`:它数的是人不是钱,占位行的玩家只数一次、不会重复计;
  // 带上反而把「只领过周期结算现金」的玩家从「覆盖玩家」里漏掉(X2 数同类表 `verify/X2/readers.md`)。
  const [uniq] = await prisma.$queryRaw<Array<{ n: number }>>`
    SELECT COUNT(DISTINCT "userId")::int AS n FROM "BonusGrant"
    WHERE "tenantId" = ${tenantId} AND "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND currency = ${CUR}`;
  const sum = (k: 'grantedCents' | 'convertedCents' | 'forfeitedCents' | 'wageringCents' | 'cashCents') =>
    campaigns.reduce((s, c) => s + c[k], 0n);
  const summary = {
    // **数「有归属的行」而不是「有 campaignId 的行」**:双轨退役后原生规则的 grant
    // campaignId 恒 null,只按它数会让概览显示「活动数 0」而下面的表格明明有 5 行 ——
    // 与 #227「玩家活动页永久为空」同一形态(读侧口径还锚在已退役的 Campaign 上)。
    campaigns: campaigns.filter((c) => c.campaignId || c.ruleId).length,
    grants: campaigns.reduce((s, c) => s + c.grants, 0),
    uniquePlayers: uniq?.n ?? 0,
    grantedCents: sum('grantedCents'), convertedCents: sum('convertedCents'),
    forfeitedCents: sum('forfeitedCents'), wageringCents: sum('wageringCents'),
    /** 即时现金发放合计。**单独一格,不并进 grantedCents** —— 见上方现金查询处的说明。 */
    cashCents: sum('cashCents'),
    completed: campaigns.reduce((s, c) => s + c.completed, 0),
  };

  // 按触发类型汇总(金额/计数可加;玩家去重跨活动会重复,故不给去重人数)。
  // `cashCents` 一并汇总:这张表与上面的明细表看的是同一批活动,少一列会让两表
  // 的"总共花了多少"对不上,而运营会以为是某一处算错了。
  const trigAgg = new Map<string, { grants: number; grantedCents: bigint; convertedCents: bigint; wageringCents: bigint; cashCents: bigint }>();
  for (const c of campaigns) {
    const key = c.trigger ?? 'NONE';
    const g = trigAgg.get(key) ?? { grants: 0, grantedCents: 0n, convertedCents: 0n, wageringCents: 0n, cashCents: 0n };
    g.grants += c.grants; g.grantedCents += c.grantedCents; g.convertedCents += c.convertedCents;
    g.wageringCents += c.wageringCents; g.cashCents += c.cashCents;
    trigAgg.set(key, g);
  }
  const byTrigger = [...trigAgg.entries()].map(([k, v]) => ({
    trigger: k, label: k === 'NONE' ? '非活动发放' : (TRIGGER_LABEL[k] ?? k), ...v,
  })).sort((a, b) => (a.convertedCents + a.cashCents < b.convertedCents + b.cashCents ? 1 : -1));

  // 按发放日趋势:名义奖金发放额(投放节奏,精确按发放日 —— 兑付发生在完成日,不在此归集)。
  // 与上方明细同一个行判定(`LOCKED_GRANT_ROWS`):趋势合计必须等于概览的「名义发放」,
  // 少带它的话现金返现会以名义发放的身份出现在这条线上(X2)。
  const daily = await prisma.$queryRaw<Array<{ day: string; granted: bigint }>>`
    SELECT to_char(g."createdAt" + (${tz} * INTERVAL '1 minute'), 'YYYY-MM-DD') AS day, COALESCE(SUM(g."amountCents"), 0)::bigint AS granted
    FROM "BonusGrant" g
    WHERE g."tenantId" = ${tenantId} AND g."createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND g.currency = ${CUR}
      AND ${LOCKED_GRANT_ROWS}
    GROUP BY 1 ORDER BY 1`;
  const trend = daily.map((d) => ({ date: d.day, grantedCents: d.granted }));

  return { summary, campaigns, byTrigger, trend };
}

// ── 留存 cohort(按注册周;D1/D7/D30 回访留存)────────────────────────────────
// 留存 = 注册后第 1..N 天(不含注册当天)内有过下注。近 weeks 周注册的 cohort。
export async function retentionCohorts(tenantId: string, weeks = 12) {
  // ⚠️ **这个函数有自己的一份日界代码**,不走上面的 `sinceOf`(2026-08-12 复审才发现)。
  // 「只改 sinceOf」的话它会被整个漏掉 —— 而它还额外用 `date_trunc('week', …)`
  // 按 **UTC 周**归组,于是 UTC+8 租户周一早上 8 点前注册的人会被算进**上一周**的队列,
  // 留存率的分母就错了。两处一起改:窗口按租户钟取,归周前先把时刻平移到租户墙钟。
  //
  // 判据推广:**同一个文件里出现第二份日界代码时,它一定不在你的清单上** ——
  // 因为清单是按第一份的名字 grep 出来的。
  const tz = await reportTzOf(tenantId);
  const since = tzWindowStartUtc(new Date(), Math.max(1, Math.min(52, weeks)) * 7 + 1, tz);
  const rows = await prisma.$queryRaw<Array<{ week: string; size: number; d1: number; d7: number; d30: number }>>`
    WITH cohort AS (
      SELECT id, "createdAt" AS reg,
             date_trunc('week', "createdAt" + (${tz} * INTERVAL '1 minute')) AS wk
      FROM "User" WHERE "tenantId" = ${tenantId} AND "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC'
    ), bets AS (
      SELECT "userId" AS uid, "createdAt" AS t FROM "GameRound" WHERE "tenantId" = ${tenantId}
      UNION ALL SELECT "userId", "createdAt" FROM "LotteryBet" WHERE "tenantId" = ${tenantId}
      UNION ALL SELECT "userId", "createdAt" FROM "ProviderTransaction" WHERE "tenantId" = ${tenantId} AND type = 'BET'
    )
    SELECT to_char(c.wk, 'YYYY-MM-DD') AS week, COUNT(DISTINCT c.id)::int AS size,
      COUNT(DISTINCT c.id) FILTER (WHERE EXISTS (SELECT 1 FROM bets b WHERE b.uid = c.id AND b.t > c.reg AND b.t <= c.reg + interval '1 day'))::int AS d1,
      COUNT(DISTINCT c.id) FILTER (WHERE EXISTS (SELECT 1 FROM bets b WHERE b.uid = c.id AND b.t > c.reg AND b.t <= c.reg + interval '7 day'))::int AS d7,
      COUNT(DISTINCT c.id) FILTER (WHERE EXISTS (SELECT 1 FROM bets b WHERE b.uid = c.id AND b.t > c.reg AND b.t <= c.reg + interval '30 day'))::int AS d30
    FROM cohort c GROUP BY c.wk ORDER BY c.wk`;
  return {
    cohorts: rows.map((r) => ({
      week: r.week, size: r.size,
      d1Bps: r.size > 0 ? Math.round((r.d1 / r.size) * 10000) : 0,
      d7Bps: r.size > 0 ? Math.round((r.d7 / r.size) * 10000) : 0,
      d30Bps: r.size > 0 ? Math.round((r.d30 / r.size) * 10000) : 0,
    })),
  };
}

// ── 忠诚度/留存激励成本(返水/返佣实际率)──────────────────────────────────────
// 每个忠诚度杠杆:计提(承诺)vs 已到手(真金 claim)vs 待领取(负债)+ 实际率。
//   计提来自各累计表:返水 RebateSettlement · 返佣 ReferralEarning(旧逐局)+ ReferralDailyEarning(新按天) · 里程碑 · VIP 礼金。
//   已到手来自账本 USER 侧到账 reason(claim 后才真正花出去);待领取 = 计提 − 已到手(下限 0)。
//   收购型 bonus_convert(充值赠送)不在此表 —— 归「活动 ROI」,避免与获客成本重复计。
// 实际率:返水 = 计提 ÷ 有效打码(揭示日封顶侵蚀);返佣 = 新规则按天佣金 ÷ 一级有效投注。
// 礼金类型中文名只有一份(`playerRewardsSpec.REWARD_LABEL`)—— 此前这里与 `vipRewards.ts` 各存一份,
// 2026-09-05 改名时收成一处,别再在这里抄回来。
const VIP_REWARD_LABEL = REWARD_LABEL;

export async function loyaltyCost(tenantId: string, days: number) {
  const tz = await reportTzOf(tenantId);
  const since = sinceOf(days, tz);

  // 已到手(账本 USER 侧到账,按忠诚度 reason)。
  const realizedRows = await prisma.$queryRaw<Array<{ reason: string | null; total: bigint }>>`
    SELECT j.metadata->>'reason' AS reason, COALESCE(SUM(p.amount), 0)::bigint AS total
    FROM "Posting" p JOIN "JournalEntry" j ON j.id = p."journalEntryId" JOIN "Account" a ON a.id = p."accountId"
    WHERE j."tenantId" = ${tenantId} AND j."createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC'
      AND a.type = 'USER' AND a.currency = ${CUR} AND p.amount > 0
      AND j.metadata->>'reason' = ANY(${['rebate_claim', 'referral_claim', 'referral_milestone', 'vip_reward', 'checkin', 'cashback', 'promo_cash']})
    GROUP BY 1`;
  const realizedBy = new Map(realizedRows.map((r) => [r.reason, r.total]));
  const realized = (reason: string) => realizedBy.get(reason) ?? 0n;

  // 返水计提:有效打码 / 计提(post-cap)。
  const [rb] = await prisma.$queryRaw<Array<{ turnover: bigint; rebate: bigint }>>`
    SELECT COALESCE(SUM("turnoverCents"), 0)::bigint AS turnover, COALESCE(SUM("rebateCents"), 0)::bigint AS rebate
    FROM "RebateSettlement" WHERE "tenantId" = ${tenantId} AND "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC'`;

  // 返佣计提:金额 + 金额加权 basisBps + 分层(ReferralEarning)。
  const refLevels = await prisma.$queryRaw<Array<{ level: number; amount: bigint; wbasis: bigint; n: number }>>`
    SELECT level, COALESCE(SUM(amount), 0)::bigint AS amount,
      COALESCE(SUM(amount * "basisBps"), 0)::bigint AS wbasis, COUNT(*)::int AS n
    FROM "ReferralEarning" WHERE "tenantId" = ${tenantId} AND "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND currency = ${CUR}
    GROUP BY level ORDER BY level`;
  // 新规则按天佣金(PRD 2026-09-17-referral-turnover-commission §3.7):计提 = 旧逐局 + 新按天;
  // 「实际率」只按新规则算(佣金 ÷ 有效投注)—— 旧的是净亏口径的加权比例,两种比例不能加权混在一起。
  const refDailyLevels = await prisma.$queryRaw<Array<{ level: number; amount: bigint; turnover: bigint; n: number }>>`
    SELECT level, COALESCE(SUM("amountCents"), 0)::bigint AS amount, COALESCE(SUM("turnoverCents"), 0)::bigint AS turnover,
      COUNT(*) FILTER (WHERE "amountCents" > 0)::int AS n
    FROM "ReferralDailyEarning" WHERE "tenantId" = ${tenantId} AND "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND currency = ${CUR}
    GROUP BY level ORDER BY level`;
  const refDailyAmount = refDailyLevels.reduce((s, r) => s + r.amount, 0n);
  // 有效投注只数一级行:同一笔投注在二、三级各记一行,全加会把分母算成 N 倍。
  const refDailyTurnover = refDailyLevels.find((r) => r.level === 1)?.turnover ?? 0n;
  const refAmount = refLevels.reduce((s, r) => s + r.amount, 0n) + refDailyAmount;

  // 里程碑 + VIP 礼金计提。
  const [ms] = await prisma.$queryRaw<Array<{ amount: bigint }>>`
    SELECT COALESCE(SUM("amountCents"), 0)::bigint AS amount FROM "ReferralMilestoneAward"
    WHERE "tenantId" = ${tenantId} AND "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC'`;
  const vipTypes = await prisma.$queryRaw<Array<{ type: string; amount: bigint; n: number }>>`
    SELECT type::text AS type, COALESCE(SUM("amountCents"), 0)::bigint AS amount, COUNT(*)::int AS n
    FROM "VipReward" WHERE "tenantId" = ${tenantId} AND "createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC'
    GROUP BY type ORDER BY amount DESC`;
  const vipAmount = vipTypes.reduce((s, r) => s + r.amount, 0n);

  // GGR(账本 HOUSE BET+PAYOUT)—— 忠诚度成本占比分母。
  const [ggrRow] = await prisma.$queryRaw<Array<{ ggr: bigint }>>`
    SELECT COALESCE(SUM(p.amount), 0)::bigint AS ggr
    FROM "Posting" p JOIN "JournalEntry" j ON j.id = p."journalEntryId" JOIN "Account" a ON a.id = p."accountId"
    WHERE j."tenantId" = ${tenantId} AND j."createdAt" >= ${since}::timestamptz AT TIME ZONE 'UTC' AND a.currency = ${CUR}
      AND a.type = 'HOUSE' AND j.type IN ('BET', 'PAYOUT')`;
  const ggrCents = ggrRow?.ggr ?? 0n;

  // 杠杆行。checkin/cashback 无独立累计表 → 计提=已到手(即时到账)。
  const raw = [
    { key: 'rebate', label: 'VIP 返水', accruedCents: rb?.rebate ?? 0n, realizedCents: realized('rebate_claim'), baseLabel: '有效打码', baseCents: rb?.turnover ?? 0n, effectiveRateBps: (rb?.turnover ?? 0n) > 0n ? Math.round((Number(rb.rebate) / Number(rb.turnover)) * 10000) : null },
    { key: 'referral', label: '推广返佣', accruedCents: refAmount, realizedCents: realized('referral_claim'), baseLabel: '有效投注(新规则)', baseCents: refDailyTurnover, effectiveRateBps: refDailyTurnover > 0n ? Math.round((Number(refDailyAmount) / Number(refDailyTurnover)) * 10000) : null },
    { key: 'milestone', label: '推广里程碑', accruedCents: ms?.amount ?? 0n, realizedCents: realized('referral_milestone'), baseLabel: null, baseCents: null, effectiveRateBps: null },
    { key: 'vip_reward', label: 'VIP 礼金', accruedCents: vipAmount, realizedCents: realized('vip_reward'), baseLabel: null, baseCents: null, effectiveRateBps: null },
    { key: 'checkin', label: '每日签到', accruedCents: realized('checkin'), realizedCents: realized('checkin'), baseLabel: null, baseCents: null, effectiveRateBps: null },
    { key: 'cashback', label: '亏损返现', accruedCents: realized('cashback'), realizedCents: realized('cashback'), baseLabel: null, baseCents: null, effectiveRateBps: null },
    // 事件触发的免打码现金(2026-09-19,红线①′ 撤销后新增)。**单列一档,不并进亏损返现** ——
    // 并进去的话充值成本会被算成返现成本,而那两件事的口径与运营判断完全不同。
    { key: 'promo_cash', label: '活动现金奖励', accruedCents: realized('promo_cash'), realizedCents: realized('promo_cash'), baseLabel: null, baseCents: null, effectiveRateBps: null },
  ];
  const levers = raw.map((l) => ({
    ...l,
    pendingCents: l.accruedCents > l.realizedCents ? l.accruedCents - l.realizedCents : 0n,
    // 领取率 = 已到手 ÷ 计提;可 >100%(本期 claim 含往期计提),下同口径需读者知悉。
    claimRateBps: l.accruedCents > 0n ? Math.round((Number(l.realizedCents) / Number(l.accruedCents)) * 10000) : 0,
  }));

  const accruedTotal = levers.reduce((s, l) => s + l.accruedCents, 0n);
  const realizedTotal = levers.reduce((s, l) => s + l.realizedCents, 0n);
  const pendingTotal = levers.reduce((s, l) => s + l.pendingCents, 0n);
  const summary = {
    accruedCents: accruedTotal, realizedCents: realizedTotal, pendingCents: pendingTotal,
    ggrCents, costToGgrBps: ggrCents > 0n ? Math.round((Number(realizedTotal) / Number(ggrCents)) * 10000) : null,
    rebateEffectiveBps: levers[0].effectiveRateBps, referralAvgBps: levers[1].effectiveRateBps,
  };
  return {
    summary, levers,
    // 分层:旧逐局 + 新按天按层相加;`avgBps` 只保留旧行的加权比例口径(新行的比例是按有效投注,不可混算)。
    referralByLevel: [...new Set([...refLevels.map((r) => r.level), ...refDailyLevels.map((r) => r.level)])].sort((a, b) => a - b).map((level) => {
      const o = refLevels.find((r) => r.level === level);
      const d = refDailyLevels.find((r) => r.level === level);
      return {
        level,
        amountCents: (o?.amount ?? 0n) + (d?.amount ?? 0n),
        count: (o?.n ?? 0) + (d?.n ?? 0),
        avgBps: o && o.amount > 0n ? Math.round(Number(o.wbasis) / Number(o.amount)) : 0,
      };
    }),
    vipByType: vipTypes.map((v) => ({ type: v.type, label: VIP_REWARD_LABEL[v.type] ?? v.type, amountCents: v.amount, count: v.n })),
  };
}

// ── 渠道效果(获客采集的读侧;PRD 2026-08-03-channel-report)────────────────────
//
// **口径 A:按注册时间切,金额是这批人至今累计。** 一行的意思是
// 「窗口内注册的人,按来源分组,他们至今值多少钱」—— 那才是决定预算往哪投的依据。
// 与本页其它视图(都按交易时间)**刻意不同**,界面上两处写明。
//
// 两条容易写错、且错了不报错的地方,都在 `acquisitionSpec` 里做成了纯函数并单测:
//   · 渠道键要三级回退,否则「从外站点进来的人」整类消失(channelKeyOf)
//   · 行集要取「有访问的渠道 ∪ 有注册的渠道」,否则花了钱零转化的渠道根本不出现

export interface ChannelRow {
  key: string;
  /** 窗口内该渠道的 touch 行数(**次数,不是人数**) */
  visits: number;
  /** 窗口内注册且归属本渠道的人数(全量,不设成熟期) */
  registrations: number;
  /** 其中注册未满成熟期、暂不计入比率类指标的人数 */
  immature: number;
  /** 至今累计(全量人群 —— **钱不能不见**) */
  depositCents: bigint;
  netDepositCents: bigint;
  ggrCents: bigint;
  /** 成熟人群的净存款,**只用于算人均**(与上面的全量口径分开,别混) */
  matureNetDepositCents: bigint;
  /** 成熟人群里至今充过值的人数 */
  firstDepositors: number;
  campaigns: Array<{ key: string; registrations: number; netDepositCents: bigint; ggrCents: bigint }>;
}

export interface ChannelReport {
  rangeDays: number;
  /** 本租户最早一条采集时间。null = 从未采集过 */
  capturedSince: string | null;
  /** 窗口内的访问数可不可信(超保留期就不可信,前端显示「—」) */
  visitsTrustworthy: boolean;
  rows: ChannelRow[];
  /** 有来源的渠道之外的两桶 —— **必须分开**:一个是结论,一个是数据缺失 */
  direct: { registrations: number; immature: number; depositCents: bigint; netDepositCents: bigint; ggrCents: bigint; matureNetDepositCents: bigint; firstDepositors: number };
  unknown: { registrations: number; depositCents: bigint; netDepositCents: bigint; ggrCents: bigint };
  totals: {
    visits: number; registrations: number; firstDepositors: number;
    depositCents: bigint; netDepositCents: bigint; ggrCents: bigint;
  };
  /** 疑似采集已停(窗口内新注册里没来源的占比过高)—— 与「存量未采集」是两件事 */
  suspectCaptureStopped: boolean;
  /** 窗口内注册里没有来源的人数(direct + unknown),给上面那条判据与文案用 */
  noSourceRegistrations: number;
}

export async function acquisitionChannels(tenantId: string, days: number): Promise<ChannelReport> {
  const rangeDays = Math.max(1, Math.min(365, Math.floor(days)));
  const tz = await reportTzOf(tenantId);
  const since = sinceOf(rangeDays, tz);
  const now = new Date();

  const [earliest, users, touches, led] = await Promise.all([
    // 采集起始时刻:**取库里最早的一条,不写死常量** —— 写死会让晚部署的自托管实例
    // 把它的全部存量玩家误标成「直接访问」,而那是个看起来完全正常的错误结论。
    prisma.user.findFirst({
      where: { tenantId, acqAt: { not: null } }, orderBy: { acqAt: 'asc' }, select: { acqAt: true },
    }),
    // **不过滤 role** —— 与「经营大盘」的新增用户同源。过滤了反而与旁边那页对不上,
    // 而「和旁边对得上」比「理论上更纯」重要(全站三个『注册人数』已经够多了)。
    prisma.user.findMany({
      where: { tenantId, createdAt: { gte: since } },
      select: { id: true, createdAt: true, acqSource: true, acqReferrerHost: true, acqCampaign: true, acqAt: true },
    }),
    prisma.acquisitionTouch.findMany({
      where: { tenantId, createdAt: { gte: since } },
      select: { utmSource: true, referrerHost: true },
    }),
    ledgerByUser(tenantId),
  ]);

  const capturedSince = earliest?.acqAt ?? null;
  const money = new Map(led.map((r) => [r.uid, r]));

  const blank = () => ({
    visits: 0, registrations: 0, immature: 0,
    depositCents: 0n, netDepositCents: 0n, ggrCents: 0n,
    matureNetDepositCents: 0n, firstDepositors: 0,
    campaigns: new Map<string, { registrations: number; netDepositCents: bigint; ggrCents: bigint }>(),
  });
  const byChannel = new Map<string, ReturnType<typeof blank>>();
  const pick = (k: string) => { let v = byChannel.get(k); if (!v) { v = blank(); byChannel.set(k, v); } return v; };

  // ① 先铺访问 —— **行集必须包含只有访问、零注册的渠道**,那正是最该被看见的一行
  //    (链接发出去了、人来了、一个都没留下)。只从注册用户出发的话它根本不存在。
  //    touch 表与 User 表字段名不同,但**必须过同一个 channelKeyOf**,否则两边键会错位。
  for (const t of touches) {
    const k = channelKeyOf({ acqSource: t.utmSource, acqReferrerHost: t.referrerHost, acqAt: now });
    if (k) pick(k).visits += 1;
  }

  const direct = { registrations: 0, immature: 0, depositCents: 0n, netDepositCents: 0n, ggrCents: 0n, matureNetDepositCents: 0n, firstDepositors: 0 };
  const unknown = { registrations: 0, depositCents: 0n, netDepositCents: 0n, ggrCents: 0n };

  for (const u of users) {
    const m = money.get(u.id);
    const dep = m?.dep ?? 0n;
    const net = (m?.dep ?? 0n) + (m?.wd ?? 0n);         // wd 为负 → 充 − 提
    const ggr = -((m?.bet ?? 0n) + (m?.payout ?? 0n));  // 平台从他赚 = 投注 − 派彩
    const mature = isMature(u.createdAt, now);
    const cls = classifyAcquisition(u, capturedSince);

    if (cls === 'unknown') {
      unknown.registrations += 1;
      unknown.depositCents += dep; unknown.netDepositCents += net; unknown.ggrCents += ggr;
      continue;
    }
    const k = channelKeyOf(u);
    if (!k) { // 有 acqAt 却取不到渠道键不可能(channelKeyOf 会兜底),这里只剩 direct
      direct.registrations += 1;
      if (!mature) direct.immature += 1; else { direct.matureNetDepositCents += net; if (dep > 0n) direct.firstDepositors += 1; }
      direct.depositCents += dep; direct.netDepositCents += net; direct.ggrCents += ggr;
      continue;
    }
    const row = pick(k);
    row.registrations += 1;
    row.depositCents += dep; row.netDepositCents += net; row.ggrCents += ggr;
    // **比率类指标只算成熟人群**:注册 3 天的人还没来得及充值,把他算进首充率
    // 就是在惩罚新渠道 —— 而金额总额仍然全量,钱不能不见。
    if (!mature) row.immature += 1;
    else { row.matureNetDepositCents += net; if (dep > 0n) row.firstDepositors += 1; }

    const ck = u.acqCampaign ?? '(未标活动)';
    const c = row.campaigns.get(ck) ?? { registrations: 0, netDepositCents: 0n, ggrCents: 0n };
    c.registrations += 1; c.netDepositCents += net; c.ggrCents += ggr;
    row.campaigns.set(ck, c);
  }

  const rows: ChannelRow[] = [...byChannel].map(([key, v]) => ({
    key, visits: v.visits, registrations: v.registrations, immature: v.immature,
    depositCents: v.depositCents, netDepositCents: v.netDepositCents, ggrCents: v.ggrCents,
    matureNetDepositCents: v.matureNetDepositCents, firstDepositors: v.firstDepositors,
    campaigns: [...v.campaigns].map(([k, c]) => ({ key: k, ...c }))
      .sort((a, b) => b.registrations - a.registrations),
  }))
    // **默认按注册人数降序,不按人均** —— 2 个人的人均 $500 会稳居榜首,那是噪声。
    // 让「量」先说话,「质」由人自己看(小样本行前端还会标注)。
    .sort((a, b) => b.registrations - a.registrations || b.visits - a.visits);

  const noSourceRegistrations = direct.registrations + unknown.registrations;
  const totalRegistrations = rows.reduce((s, r) => s + r.registrations, 0) + noSourceRegistrations;

  return {
    rangeDays,
    capturedSince: capturedSince?.toISOString() ?? null,
    visitsTrustworthy: touchDataTrustworthy(rangeDays),
    rows, direct, unknown,
    totals: {
      visits: touches.length,
      registrations: totalRegistrations,
      firstDepositors: rows.reduce((s, r) => s + r.firstDepositors, 0) + direct.firstDepositors,
      depositCents: rows.reduce((s, r) => s + r.depositCents, 0n) + direct.depositCents + unknown.depositCents,
      netDepositCents: rows.reduce((s, r) => s + r.netDepositCents, 0n) + direct.netDepositCents + unknown.netDepositCents,
      ggrCents: rows.reduce((s, r) => s + r.ggrCents, 0n) + direct.ggrCents + unknown.ggrCents,
    },
    // 判据只看**采集期之后注册、却没有来源的人**,分母也排除历史存量。
    //
    // 曾经把它改成「数所有没来源的人 ÷ 总注册」,想顺手覆盖「采集从未工作过」那个盲区 ——
    // **那个改法是错的,当场撤回**:上线初期存量玩家占绝大多数,他们全是「未采集」,
    // 于是采集明明在正常工作,这条也会天天报警。**开箱即误报的警报,三天后就没人看了。**
    //
    // 保留的已知盲区:一条 `acqAt` 都没有时(采集从未工作过 / 新部署还没人带来源进站)
    // 本判据恒为 false。**这是有意的** —— 新部署没人带 UTM 来是完全正常的,
    // 分不出「正常的冷启动」与「一开始就坏了」;那一侧由部署指南页的健康出口
    // (「最近 7 天 N 条」)负责,两条信号各管一段。
    suspectCaptureStopped: suspectCaptureStopped(direct.registrations, totalRegistrations - unknown.registrations),
    noSourceRegistrations,
  };
}
