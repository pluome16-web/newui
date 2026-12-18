import 'server-only';
import { prisma } from './prisma';
import type { Tenant } from '@prisma/client';
import { tenantTzOffsetMin, tenantBigWinMultiplier } from './tenant';
import { COST_REASONS } from './tenantReports';
import { netLossByUser } from './cashback';
import { listPromoRuleBudgets } from './rewardBudgetAdmin';
import { pendingCountFor } from './approvals';
import { tenantServiceHealth } from './serviceHealth';
import { withdrawalConfig } from './withdrawals';
import { riskTypeLabel } from './risk';
import { lotteryTodo } from './lotteryTodo';
import { LOTTERY_NO_LIVE_LABEL, lotteryDraftHint } from './lotteryTodoSpec';
import { validLotteryBetWhere } from './lotteryValidBet';
import {
  todayVsYesterday, tenantDayStart, pctDelta, countDelta, orderTodos,
  hhmmInTz, tzLabel, maskName,
  type TodoItem, type Window,
  type FeedItem, type TopRow, type HealthItem, type Chart, type TenantDashboard,
} from './dashboardSpec';
import { ACCOUNT_CURRENCY } from './money';

export type { TenantDashboard } from './dashboardSpec';

/**
 * 租户后台「概览」页的取数层(2026-08-11 重做,设计稿
 * `docs/prototypes/2026-08-11-tenant-dashboard.html` v5)。
 *
 * ── 两条硬约束 ────────────────────────────────────────────────────────────
 * ① **每个数字都调它所属功能的读侧,绝不在这里重算口径。**
 *    净输赢走 `netLossByUser`(三源口径的唯一权威)、活动停发走 `listPromoRuleBudgets`、
 *    待审批走 `pendingCountFor`、健康走 `tenantServiceHealth`(定时任务也从它返回的 `cron` 取,T10)。
 *    概览页重算一遍的形态是「概览说 3 条,点进去看到 5 条」——
 *    而运营会信哪个完全看运气,比没有这一格更糟。
 * ② **金额一律 BigInt 算完再出口。** 跨 RSC 边界的字段是**字符串分**(组件用
 *    `fmtUsd` 渲染);只有折线图的坐标是 `number`(单位:美元),
 *    那是画图坐标不是账,换算发生在所有加减之后、`toChart` 一处。
 *
 * ── 与报表页的一处口径差,写在这里而不是藏着 ────────────────────────────
 * 本页所有「今日 / 每日」都按**租户时区**切日(`tenantTzOffsetMin`,默认 UTC+8);
 * 报表页的资金桥 `fundBridge` 按 **UTC** 切日。UTC+8 的租户下,两页的**当日**数字
 * 会差最多 8 小时的量。**没有顺手把 fundBridge 一起改** —— 那会改动报表页现有数字,
 * 属于本次没被要求的范围。已在图表副标题里写明按哪个时区归日,不让它变成一个
 * 「两页对不上但没人知道为什么」的谜。
 */

/**
 * ⚠️ **本文件所有 `$queryRaw` 的时间边界都写成 `${d}::timestamptz AT TIME ZONE 'UTC'`,
 * 不许直接绑 JS `Date`。**
 *
 * 时间列是 `timestamp without time zone`,存的是 UTC 读数;而绑进来的 JS Date 会被当成
 * `timestamptz`,Postgres 比较前先把它渲染成**会话时区**的本地时间。生产库的会话时区是
 * `Asia/Kuala_Lumpur`(UTC+8),于是「>= 今天 00:00」实际筛的是「>= 今天 08:00」——
 * **整整少 8 小时,而且不报错**。
 *
 * 2026-08-11 拿生产数据实测:同一个边界,Prisma 类型化查询数出 2 行,裸绑 Date 的
 * `$queryRaw` 数出 0 行。表现是概览页「今日充值/提现/GGR」金额恒为 0,而旁边的笔数
 * (走 Prisma 类型化查询)是对的 —— 同一格里两个数打架,没有任何东西会响。
 *
 * ⚠️ **同一形状在 `tenantReports.ts` / `platformReports.ts` 等既有报表层也存在**(见交付说明),
 * 那些不在本次范围内,已单独提出。
 */
const CUR = ACCOUNT_CURRENCY;
/** 「在线」判据:心跳窗口。会话 `lastSeenAt` 每 5 分钟才刷一次,窗口小于它会显示成 0。 */
const ONLINE_WINDOW_MS = 15 * 60_000;
/** 趋势图天数(原型固定 14 天 —— 想看更长去报表页)。 */
const TREND_DAYS = 14;

// 出口形状(StatCell / FeedItem / TopRow / HealthItem / Chart / TenantDashboard)
// **不在这个文件里**,在无 IO 的 `dashboardSpec.ts` —— 页面是客户端组件,
// 而本文件顶上有 `server-only`。理由与先例写在 dashboardSpec 那一段的注释里。

// ── 窗口聚合 ──────────────────────────────────────────────────────────────

interface WindowMoney {
  ggrCents: bigint; marketingCents: bigint; marginCents: bigint;
  depositCents: bigint; withdrawalCents: bigint;
}

/**
 * 一个时间窗内的资金面。**口径逐项对齐 `fundBridge`**(同一段 SQL 形状、同一张
 * `COST_REASONS` 表),差别只有窗口是任意区间而不是「最近 N 天」。
 */
async function windowMoney(tenantId: string, w: Window): Promise<WindowMoney> {
  const [matrix, costRows] = await Promise.all([
    prisma.$queryRaw<Array<{ acct: string; jtype: string; total: bigint }>>`
      SELECT a.type::text AS acct, j.type::text AS jtype, COALESCE(SUM(p.amount), 0)::bigint AS total
      FROM "Posting" p
      JOIN "JournalEntry" j ON j.id = p."journalEntryId"
      JOIN "Account" a ON a.id = p."accountId"
      WHERE j."tenantId" = ${tenantId} AND j."createdAt" >= ${w.from}::timestamptz AT TIME ZONE 'UTC'
        AND j."createdAt" < ${w.to}::timestamptz AT TIME ZONE 'UTC'
        AND a.currency = ${CUR}
      GROUP BY a.type, j.type`,
    prisma.$queryRaw<Array<{ total: bigint }>>`
      SELECT COALESCE(SUM(p.amount), 0)::bigint AS total
      FROM "Posting" p
      JOIN "JournalEntry" j ON j.id = p."journalEntryId"
      JOIN "Account" a ON a.id = p."accountId"
      WHERE j."tenantId" = ${tenantId} AND j."createdAt" >= ${w.from}::timestamptz AT TIME ZONE 'UTC'
        AND j."createdAt" < ${w.to}::timestamptz AT TIME ZONE 'UTC'
        AND a.type = 'USER' AND a.currency = ${CUR} AND p.amount > 0
        AND j.metadata->>'reason' = ANY(${Object.keys(COST_REASONS)})`,
  ]);
  const m = (acct: string, jtype: string) => matrix.find((r) => r.acct === acct && r.jtype === jtype)?.total ?? 0n;

  const ggrCents = m('HOUSE', 'BET') + m('HOUSE', 'PAYOUT');
  const marketingCents = costRows[0]?.total ?? 0n;
  return {
    ggrCents,
    marketingCents,
    marginCents: ggrCents + m('HOUSE', 'ADJUSTMENT') + m('HOUSE', 'WITHDRAWAL') - marketingCents,
    depositCents: -m('EXTERNAL', 'DEPOSIT'),
    withdrawalCents: m('EXTERNAL', 'WITHDRAWAL'),
  };
}

interface WindowCounts { depositN: number; withdrawalN: number; players: number; bets: number }

/** 一个时间窗内的笔数与活跃人数。活跃 = **三个下注来源**任一有注(漏一源就少一批人)。 */
async function windowCounts(tenantId: string, w: Window): Promise<WindowCounts> {
  const range = { gte: w.from, lt: w.to };
  const [depositN, withdrawalN, rounds, provider, lottery] = await Promise.all([
    prisma.transaction.count({ where: { tenantId, type: 'DEPOSIT', status: 'COMPLETED', createdAt: range } }),
    // **笔数与金额必须数同一批交易。** 金额来自账本 EXTERNAL/WITHDRAWAL 分录,
    // 那是**出金完成**才落的;笔数若数「所有提现申请」,就会出现「$0 · 1 笔」——
    // 同一格里两个数说的不是同一件事,而且没有任何东西会报错(实测生产 test1 就是这样)。
    // 待审那笔归「待你处理」和「资金敞口」,不归这一格。
    prisma.transaction.count({ where: { tenantId, type: 'WITHDRAWAL', status: 'COMPLETED', createdAt: range } }),
    prisma.gameRound.groupBy({ by: ['userId'], where: { tenantId, createdAt: range }, _count: { _all: true } }),
    prisma.providerTransaction.groupBy({ by: ['userId'], where: { tenantId, type: 'BET', createdAt: range }, _count: { _all: true } }),
    prisma.lotteryBet.groupBy({ by: ['userId'], where: { tenantId, createdAt: range }, _count: { _all: true } }),
  ]);
  const players = new Set<string>();
  let bets = 0;
  for (const g of [...rounds, ...provider, ...lottery]) {
    players.add(g.userId);
    bets += g._count._all;
  }
  return { depositN, withdrawalN, players: players.size, bets };
}

// ── 待办 ──────────────────────────────────────────────────────────────────

/** 「已等了多久」——一个数字说明不了紧急度,等待时长才是。 */
function waitedText(oldest: Date | null | undefined, now: Date): string {
  if (!oldest) return '';
  const mins = Math.floor((now.getTime() - oldest.getTime()) / 60_000);
  if (mins < 60) return `最早一笔已等待 ${Math.max(1, mins)} 分钟`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `最早一笔已等待 ${hours} 小时`;
  return `最早一笔已等待 ${Math.floor(hours / 24)} 天`;
}

function usd(cents: bigint): string {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  return `${neg ? '-' : ''}$${(abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
}

async function buildTodos(tenant: Tenant, operatorId: string, now: Date): Promise<TodoItem[]> {
  const t = tenant.id;
  const [pendingWd, queuedPayout, budgets, lottery, risks, approvals] = await Promise.all([
    prisma.transaction.findMany({
      where: { tenantId: t, type: 'WITHDRAWAL', status: 'PENDING' },
      select: { amount: true, createdAt: true }, orderBy: { createdAt: 'asc' },
    }),
    prisma.transaction.findMany({
      where: { tenantId: t, type: 'WITHDRAWAL', payoutStatus: 'QUEUED' },
      select: { amount: true },
    }),
    listPromoRuleBudgets(t),
    // 六合彩两项**不在这里查** —— 口径与顶栏待办条共用 `lotteryTodo`(D-153)。
    // 两处各写一遍 where 的形态是「顶栏说 2 期、首页说 3 期」,而运营会信哪个全看运气。
    lotteryTodo(t),
    prisma.riskFlag.groupBy({
      by: ['type'], where: { tenantId: t, status: 'OPEN' }, _count: { _all: true }, _min: { createdAt: true },
    }),
    pendingCountFor(t, operatorId),
  ]);

  // 停发中 = **ACTIVE 且(未配额度 或 已耗尽)**。只有 ACTIVE 的才算 ——
  // 草稿本来就不发钱,把它算进来会让这一行常年亮着,而常年亮着的待办没人点。
  const blocked = budgets.filter((b) => b.ruleStatus === 'ACTIVE' && (!b.configured || b.exhausted));
  const manual = withdrawalConfig(tenant).payoutMode === 'MANUAL';
  const riskTotal = risks.reduce((s, r) => s + r._count._all, 0);
  const riskOldest = risks.reduce<Date | null>((a, r) => {
    const c = r._min.createdAt;
    return c && (!a || c < a) ? c : a;
  }, null);

  const items: TodoItem[] = [
    {
      key: 'withdrawals', label: '待审提现', href: '/admin/withdrawals', tone: 'hot',
      count: pendingWd.length,
      hint: [waitedText(pendingWd[0]?.createdAt, now), `合计 ${usd(pendingWd.reduce((s, r) => s + r.amount, 0n))}`]
        .filter(Boolean).join(' · '),
    },
    {
      key: 'payouts', label: '待打款', href: '/admin/withdrawals', tone: 'hot',
      count: queuedPayout.length,
      hint: `合计 ${usd(queuedPayout.reduce((s, r) => s + r.amount, 0n))} · ${
        manual ? '人工模式:需你用金库钱包打币并回填哈希' : '签名器会自动打款,长期不减说明它没在跑'}`,
    },
    {
      key: 'promo', label: '活动停发中', href: '/admin/promo-rules', tone: 'hot',
      count: blocked.length,
      hint: '额度未配或已耗尽 —— 玩家看得到但一分不发',
    },
    {
      key: 'lottery', label: '六合彩待处理', href: '/admin/lottery', tone: 'hot',
      count: lottery.pendingCount,
      hint: lottery.oldest
        ? `${lottery.oldest.issue} 期${lottery.oldest.status === 'CLOSED' ? '已封盘待录开奖' : '已录号待审核'} · ${
            waitedText(lottery.oldest.closeAt, now) || '刚封盘'} · 投注款冻结中`
        : '',
    },
    {
      // 彩票实际停售(运营忘了建下一期)。原来任何地方都没有这个信号 —— 只有玩家发现买不到。
      // 落点是**期次管理**(建期在那一页,D-168),不是开奖管理。
      key: 'lottery-no-live', label: LOTTERY_NO_LIVE_LABEL, href: '/admin/lottery-draws', tone: 'hot',
      count: lottery.noLiveDraw ? 1 : 0,
      hint: [lotteryDraftHint(lottery.draftCount), '彩种开着,但没有投注中也没有排队待开的期次 —— 玩家现在买不到']
        .filter(Boolean).join(' · '),
    },
    {
      key: 'risk', label: '未处置风控告警', href: '/admin/risk', tone: 'warm',
      count: riskTotal,
      // 用中文名而不是 `large_bet` 这种原始 type —— 运营看不懂枚举值
      hint: [risks.map((r) => `${riskTypeLabel(r.type)} ×${r._count._all}`).join(' · '), waitedText(riskOldest, now)]
        .filter(Boolean).join(' · '),
    },
    {
      key: 'approvals', label: '待我审批', href: '/admin/approvals', tone: 'cool',
      count: approvals,
      hint: '别人提交、按规则需要你这一票的动作',
    },
  ];
  return orderTodos(items);
}

// ── 今日动态 ──────────────────────────────────────────────────────────────

async function buildFeed(tenant: Tenant, w: Window, tz: number): Promise<FeedItem[]> {
  const t = tenant.id;
  const mult = tenantBigWinMultiplier(tenant);
  const range = { gte: w.from, lt: w.to };

  const [rounds, lotteryWins, deposits, regs, referred] = await Promise.all([
    // 自研:派彩 ≥ 注额 × 倍率。用 raw 是因为 Prisma 的 where 不能拿两个列互相比较。
    prisma.$queryRaw<Array<{ game: string; bet: bigint; payout: bigint; at: Date; username: string }>>`
      SELECT r.game, r."betAmount" AS bet, r."payoutAmount" AS payout, r."createdAt" AS at, u.username
      FROM "GameRound" r JOIN "User" u ON u.id = r."userId"
      WHERE r."tenantId" = ${t} AND r."createdAt" >= ${w.from}::timestamptz AT TIME ZONE 'UTC'
        AND r."createdAt" < ${w.to}::timestamptz AT TIME ZONE 'UTC'
        AND r."payoutAmount" >= r."betAmount" * ${mult}::bigint AND r."payoutAmount" > 0
      ORDER BY r."payoutAmount" DESC LIMIT 4`,
    prisma.$queryRaw<Array<{ payout: bigint; at: Date; username: string; play: string }>>`
      SELECT b."payoutCents" AS payout, b."settledAt" AS at, u.username, b.play
      FROM "LotteryBet" b JOIN "User" u ON u.id = b."userId"
      WHERE b."tenantId" = ${t} AND b.status = 'WON'
        AND b."settledAt" >= ${w.from}::timestamptz AT TIME ZONE 'UTC'
        AND b."settledAt" < ${w.to}::timestamptz AT TIME ZONE 'UTC'
        AND b."payoutCents" >= b."amountCents" * ${mult}::bigint
      ORDER BY b."payoutCents" DESC LIMIT 3`,
    prisma.transaction.findMany({
      where: { tenantId: t, type: 'DEPOSIT', status: 'COMPLETED', createdAt: range },
      select: { userId: true, amount: true, provider: true, network: true, createdAt: true, user: { select: { username: true } } },
      orderBy: { amount: 'desc' }, take: 5,
    }),
    prisma.user.count({ where: { tenantId: t, role: 'PLAYER', createdAt: range } }),
    prisma.user.count({ where: { tenantId: t, role: 'PLAYER', createdAt: range, referredById: { not: null } } }),
  ]);

  // 首充判定:这几笔充值的主人,在**本窗口之前**有没有成功充过。
  // 少了这一步就只能标"充值",而首充是运营当天最该看见的一类 —— 新玩家真的付钱了。
  const priorByUser = new Map<string, number>();
  if (deposits.length) {
    const prior = await prisma.transaction.groupBy({
      by: ['userId'],
      where: { tenantId: t, type: 'DEPOSIT', status: 'COMPLETED', userId: { in: deposits.map((d) => d.userId) }, createdAt: { lt: w.from } },
      _count: { _all: true },
    });
    for (const p of prior) priorByUser.set(p.userId, p._count._all);
  }

  const items: FeedItem[] = [];
  for (const r of rounds) {
    const x = r.bet > 0n ? Number(r.payout / r.bet) : 0;
    items.push({
      kind: 'win', who: maskName(r.username), cents: r.payout.toString(),
      text: x > 1 ? `在 ${r.game} 赢(×${x})` : `在 ${r.game} 赢`,
      at: hhmmInTz(r.at, tz),
    });
  }
  for (const b of lotteryWins) {
    items.push({ kind: 'win', who: maskName(b.username), cents: b.payout.toString(), text: `六合彩 ${b.play} 中`, at: hhmmInTz(b.at, tz) });
  }
  for (const d of deposits) {
    const first = (priorByUser.get(d.userId) ?? 0) === 0;
    const via = d.network ?? d.provider;
    items.push({
      kind: first ? 'first' : 'dep', who: maskName(d.user.username), cents: d.amount.toString(),
      text: `${first ? '首充' : '充值'}${via ? `(${via})` : ''}`, at: hhmmInTz(d.createdAt, tz),
    });
  }
  // 注册做成**汇总行**而不是逐条:一天几十个注册会把大奖和充值整个挤出这一栏。
  if (regs > 0) {
    items.push({
      kind: 'reg', who: null, cents: null, at: '汇总',
      text: `今日新增 ${regs} 人${referred > 0 ? ` · ${referred} 人来自推广链接` : ''}`,
    });
  }
  return items.slice(0, 8);
}

// ── 今日输赢榜 ────────────────────────────────────────────────────────────

async function buildTop(tenantId: string, w: Window): Promise<TopRow[]> {
  // 金额走 netLossByUser —— 三源口径的唯一权威。**这里绝不自己再聚合一遍**:
  // 概览与返水/返现算出不同的"净输赢",运营无从判断哪个对。
  const losses = await netLossByUser(tenantId, w.from, w.to);
  const ranked = [...losses.entries()]
    .filter(([, v]) => v !== 0n)
    .sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)) // 玩家赢得最多的(净亏最负)在前
    .slice(0, 5);
  if (ranked.length === 0) return [];

  const ids = ranked.map(([id]) => id);
  const [users, rounds, lottery, provider] = await Promise.all([
    prisma.user.findMany({ where: { tenantId, id: { in: ids } }, select: { id: true, username: true, valueBand: true } }),
    prisma.gameRound.groupBy({ by: ['userId', 'game'], where: { tenantId, userId: { in: ids }, createdAt: { gte: w.from, lt: w.to } }, _sum: { betAmount: true } }),
    // 六合彩只算有效注(D-158):撤单与作废(含冲正)的注额不许把主玩品类顶成「六合彩」。
    prisma.lotteryBet.groupBy({ by: ['userId'], where: { tenantId, ...validLotteryBetWhere(), userId: { in: ids }, createdAt: { gte: w.from, lt: w.to } }, _sum: { amountCents: true } }),
    prisma.providerTransaction.groupBy({ by: ['userId'], where: { tenantId, userId: { in: ids }, type: 'BET', createdAt: { gte: w.from, lt: w.to } }, _sum: { amount: true } }),
  ]);

  // 主玩品类 = 本窗口投注额最大的那一处(自研按具体游戏,三方与彩票各算一类)。
  const best = new Map<string, { name: string; vol: bigint }>();
  const bump = (uid: string, name: string, vol: bigint) => {
    const cur = best.get(uid);
    if (!cur || vol > cur.vol) best.set(uid, { name, vol });
  };
  for (const r of rounds) bump(r.userId, r.game, r._sum.betAmount ?? 0n);
  for (const l of lottery) bump(l.userId, '六合彩', l._sum.amountCents ?? 0n);
  for (const p of provider) bump(p.userId, '三方厅', p._sum.amount ?? 0n);

  const byId = new Map(users.map((u) => [u.id, u]));
  return ranked.map(([userId, loss]) => {
    const u = byId.get(userId);
    const band = u?.valueBand && u.valueBand !== 'none' ? `${u.valueBand} 档` : '未分档';
    return {
      userId,
      who: maskName(u?.username ?? ''),
      note: `${best.get(userId)?.name ?? '—'} · ${band}`,
      // 展示口径与 `netLossByUser` 相反:那个是「玩家净亏」,榜上要的是「玩家净赢」。
      netCents: (-loss).toString(),
      playerWon: loss < 0n,
    };
  });
}

// ── 系统健康 ──────────────────────────────────────────────────────────────

async function buildHealth(tenant: Tenant): Promise<HealthItem[]> {
  // 定时任务读 `tenantServiceHealth` 返回的 `cron`,与服务状况页同一个取数源(T10,D-307)。
  // 原来这里单独调全局 `cronHealth()`:中心托管下**别的租户的期次卡住,本租户概览也亮黄**,
  // 而点「服务状况 →」过去那一页没有定时任务 —— 死胡同。现在实例看全部、中心托管只看本租户那一行六合彩。
  const { services, cron } = await tenantServiceHealth(tenant);
  const items: HealthItem[] = services.map((s) => ({
    tone: s.status === 'up' ? 'ok' : s.status === 'na' ? 'na' : 'warn',
    name: s.name,
    text: s.lastSeenMs !== null && s.status === 'up'
      ? `${Math.max(1, Math.round(s.lastSeenMs / 60_000))} 分钟前有心跳`
      : s.detail,
  }));

  // 定时任务收成**一格**:21+ 条任务各占一格会把这条横条撑成第二个服务状况页,
  // 而运营在概览要的只是「有没有需要我去看的」。
  const degraded = cron.filter((c) => c.degraded);
  const stale = cron.filter((c) => !c.degraded && (c.status === 'warn' || c.status === 'down'));
  items.push({
    tone: degraded.length ? 'warn' : stale.length ? 'warn' : 'ok',
    name: '定时任务',
    text: degraded.length
      // 「跑完了但没干成」和「跑晚了」是两件事,合成一句会让人以为都会自愈。
      // **只给任务名,不带整段降级原因** —— 原因动辄几十个字(实测有一条把超时堆栈都带进来了),
      // 塞进一根横条会把它撑成三行。要看原因点「服务状况 →」。
      ? `${degraded.length} 条降级:${degraded.slice(0, 3).map((c) => c.name).join(' · ')}${degraded.length > 3 ? ' 等' : ''}`
      : stale.length ? `${stale.length} 条未按时运行` : `${cron.length} 条全部正常`,
  });
  return items;
}

// ── 趋势图 ────────────────────────────────────────────────────────────────

/** 分 → 美元。**只在这里换算**:所有加减都已在 BigInt 里做完,这一步纯粹是画图坐标。 */
function toChart(cents: bigint): number {
  return Number(cents) / 100;
}

async function buildCharts(tenantId: string, now: Date, tz: number): Promise<{ ggrChart: Chart; fundChart: Chart }> {
  const from = new Date(tenantDayStart(now, tz).getTime() - (TREND_DAYS - 1) * 86_400_000);
  // 归日按**租户时区**:把时刻平移到租户本地再取日期。用 UTC 归日的话,
  // UTC+8 租户每天早上 8 点前的流水会被算到前一天,而首格「今日 GGR」是按租户时区算的
  // —— 同一页两个数字对不上,且不会报错。
  const rows = await prisma.$queryRaw<Array<{ day: string; dep: bigint; wd: bigint; ggr: bigint }>>`
    SELECT to_char(j."createdAt" + (${tz} * INTERVAL '1 minute'), 'YYYY-MM-DD') AS day,
      COALESCE(SUM(p.amount) FILTER (WHERE a.type = 'EXTERNAL' AND j.type = 'DEPOSIT'), 0)::bigint AS dep,
      COALESCE(SUM(p.amount) FILTER (WHERE a.type = 'EXTERNAL' AND j.type = 'WITHDRAWAL'), 0)::bigint AS wd,
      COALESCE(SUM(p.amount) FILTER (WHERE a.type = 'HOUSE' AND j.type IN ('BET', 'PAYOUT')), 0)::bigint AS ggr
    FROM "Posting" p
    JOIN "JournalEntry" j ON j.id = p."journalEntryId"
    JOIN "Account" a ON a.id = p."accountId"
    WHERE j."tenantId" = ${tenantId} AND j."createdAt" >= ${from}::timestamptz AT TIME ZONE 'UTC' AND a.currency = ${CUR}
    GROUP BY 1 ORDER BY 1`;
  const byDay = new Map(rows.map((r) => [r.day, r]));

  // **缺数据的那天补 0,不是跳过** —— 跳过会让折线把两天连成一段,看着像那天没发生断崖。
  const keys: string[] = [];
  for (let i = TREND_DAYS - 1; i >= 0; i--) {
    keys.push(new Date(now.getTime() + tz * 60_000 - i * 86_400_000).toISOString().slice(0, 10));
  }
  const labels = keys.map((k) => k.slice(5));
  const ggr = keys.map((k) => toChart(byDay.get(k)?.ggr ?? 0n));
  const dep = keys.map((k) => toChart(-(byDay.get(k)?.dep ?? 0n)));
  const wd = keys.map((k) => toChart(byDay.get(k)?.wd ?? 0n));

  return {
    ggrChart: { days: labels, series: [{ name: '盈亏', color: '#6d5df6', data: ggr, fill: true }] },
    fundChart: { days: labels, series: [
      { name: '充值', color: '#16a34a', data: dep },
      { name: '提现', color: '#dc2626', data: wd },
    ] },
  };
}

// ── 入口 ──────────────────────────────────────────────────────────────────

export async function tenantDashboard(tenant: Tenant, operatorId: string, now = new Date()): Promise<TenantDashboard> {
  const tz = tenantTzOffsetMin(tenant);
  const { today, yesterday } = todayVsYesterday(now, tz);
  const t = tenant.id;

  const [
    moneyToday, moneyYest, countsToday, countsYest,
    online, pendingPayout, lotteryOpen,
    todos, feed, top, health, charts,
  ] = await Promise.all([
    windowMoney(t, today), windowMoney(t, yesterday),
    windowCounts(t, today), windowCounts(t, yesterday),
    prisma.session.count({ where: { user: { tenantId: t, role: 'PLAYER' }, lastSeenAt: { gte: new Date(now.getTime() - ONLINE_WINDOW_MS) } } }),
    // 敞口 = **已经欠出去、还没出去的钱**:待审(已冻结)+ 已批待打款(已扣待发链上)。
    prisma.transaction.aggregate({ where: { tenantId: t, type: 'WITHDRAWAL', status: { in: ['PENDING', 'PROCESSING'] } }, _sum: { amount: true } }),
    // 彩票在售 = 已投注未结算的注额:开奖那一刻这笔钱要么留下要么按赔率付出去。
    prisma.lotteryBet.aggregate({ where: { tenantId: t, status: 'PENDING' }, _sum: { amountCents: true } }),
    buildTodos(tenant, operatorId, now),
    buildFeed(tenant, today, tz),
    buildTop(t, today),
    buildHealth(tenant),
    buildCharts(t, now, tz),
  ]);

  const netToday = moneyToday.depositCents - moneyToday.withdrawalCents;
  const netYest = moneyYest.depositCents - moneyYest.withdrawalCents;

  return {
    tzText: tzLabel(tz),
    asOf: hhmmInTz(now, tz),
    onlineCount: online,
    ggr: {
      cents: moneyToday.ggrCents.toString(),
      delta: pctDelta(Number(moneyToday.ggrCents), Number(moneyYest.ggrCents)),
      marketingCents: moneyToday.marketingCents.toString(),
      marginCents: moneyToday.marginCents.toString(),
    },
    deposit: {
      cents: moneyToday.depositCents.toString(), count: countsToday.depositN,
      delta: pctDelta(Number(moneyToday.depositCents), Number(moneyYest.depositCents)),
    },
    withdrawal: {
      cents: moneyToday.withdrawalCents.toString(), count: countsToday.withdrawalN,
      // **恒中性**:提现变多不是坏事(玩家取得出钱是信任),标红会让运营去"管住"它。
      delta: countDelta(countsToday.withdrawalN, countsYest.withdrawalN, '笔', { neutral: true }),
    },
    netDeposit: { cents: netToday.toString(), delta: pctDelta(Number(netToday), Number(netYest)) },
    active: {
      players: countsToday.players, bets: countsToday.bets,
      delta: pctDelta(countsToday.players, countsYest.players),
    },
    exposure: {
      pendingPayoutCents: (pendingPayout._sum.amount ?? 0n).toString(),
      lotteryOpenCents: (lotteryOpen._sum.amountCents ?? 0n).toString(),
    },
    todos, feed, top, health,
    ggrChart: charts.ggrChart, fundChart: charts.fundChart,
  };
}
