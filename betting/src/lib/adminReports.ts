import 'server-only';
import { prisma } from './prisma';
import { unitValue } from './risk';
import { getGameDef } from '@/games/registry';
import { reportTzOf, widestTenantTzOffsetMin } from './reportTz';
import { tzWindowStartUtc } from './reportWindow';
import { tenantDayKey } from './cashbackPeriods';
import { minigameMeta } from './minigameConfig';

/**
 * 经营/财务报表的**读侧**。2026-08-27 从 `api/admin/reports/route.ts` 的 GET 里原样搬出来
 * (两侧页面要服务端直出首屏,而服务端组件不能 HTTP 调自己的接口)。**只有一份实现**。
 *
 * 日期与 BigInt 不在这里转 —— 调用方页面统一过 `toJsonSafe`。
 */
export async function adminReports(args: { tenantFilter: { tenantId?: string }; rangeDays: number }) {
  const { tenantFilter } = args;

    const rangeDays = Math.min(90, Math.max(1, args.rangeDays || 30));
    const tzOffsetMin = tenantFilter.tenantId
      ? await reportTzOf(tenantFilter.tenantId)
      : await widestTenantTzOffsetMin();
    const dayKey = (d: Date) => tenantDayKey(d, tzOffsetMin);
    const since = tzWindowStartUtc(new Date(), rangeDays, tzOffsetMin);

    const [rounds, txns, newUsers, lotteryBets, miniRounds] = await Promise.all([
      prisma.gameRound.findMany({
        where: { ...tenantFilter, createdAt: { gte: since } },
        select: { betAmount: true, payoutAmount: true, currency: true, game: true, createdAt: true },
      }),
      prisma.transaction.findMany({
        where: { ...tenantFilter, status: 'COMPLETED', createdAt: { gte: since } },
        select: { type: true, amount: true, currency: true, createdAt: true },
      }),
      prisma.user.findMany({ where: { ...tenantFilter, createdAt: { gte: since } }, select: { createdAt: true } }),
      // 六合彩计入 GGR/注数(WON/LOST,按 settledAt 归日;和局/撤单不计)。currency 恒 USD。
      prisma.lotteryBet.findMany({
        where: { ...tenantFilter, status: { in: ['WON', 'LOST'] }, settledAt: { gte: since } },
        select: { amountCents: true, payoutCents: true, currency: true, settledAt: true },
      }),
      // 营销小游戏计入 GGR / 注数与游戏排行(PRD 2026-09-19-minigames-wheel-chohan §3.7)。
      // 它住在独立的 `MiniGameRound` 表,不在上面那张 —— 这张报表不补这一源,小游戏在这里就隐形。
      prisma.miniGameRound.findMany({
        where: { ...tenantFilter, createdAt: { gte: since } },
        select: { betAmount: true, payoutAmount: true, currency: true, game: true, createdAt: true },
      }),
    ]);

    // Seed the day buckets so the chart has a continuous axis.
    const days = new Map<string, { date: string; ggr: number; bets: number; deposits: number; withdrawals: number; newUsers: number }>();
    for (let i = 0; i < rangeDays; i++) {
      const d = new Date(since.getTime() + i * 86_400_000);
      const k = dayKey(d);
      days.set(k, { date: k, ggr: 0, bets: 0, deposits: 0, withdrawals: 0, newUsers: 0 });
    }

    for (const r of rounds) {
      const b = days.get(dayKey(r.createdAt));
      if (!b) continue;
      b.bets += 1;
      b.ggr += unitValue(r.betAmount - r.payoutAmount, r.currency);
    }
    for (const r of miniRounds) {
      const b = days.get(dayKey(r.createdAt));
      if (!b) continue;
      b.bets += 1;
      b.ggr += unitValue(r.betAmount - r.payoutAmount, r.currency);
    }
    for (const l of lotteryBets) {
      const b = l.settledAt && days.get(dayKey(l.settledAt));
      if (!b) continue;
      b.bets += 1;
      b.ggr += unitValue(l.amountCents - l.payoutCents, l.currency);
    }
    for (const t of txns) {
      const b = days.get(dayKey(t.createdAt));
      if (!b) continue;
      const v = unitValue(t.amount, t.currency);
      if (t.type === 'DEPOSIT') b.deposits += v;
      else b.withdrawals += v;
    }
    for (const u of newUsers) {
      const b = days.get(dayKey(u.createdAt));
      if (b) b.newUsers += 1;
    }

    const series = Array.from(days.values()).map((d) => ({
      ...d,
      ggr: Math.round(d.ggr * 100) / 100,
      deposits: Math.round(d.deposits * 100) / 100,
      withdrawals: Math.round(d.withdrawals * 100) / 100,
    }));

    // Top games by GGR + volume.
    const byGame = new Map<string, { game: string; bets: number; ggr: number }>();
    for (const r of rounds) {
      const name = getGameDef(r.game)?.name ?? r.game;
      const g = byGame.get(r.game) ?? { game: name, bets: 0, ggr: 0 };
      g.bets += 1;
      g.ggr += unitValue(r.betAmount - r.payoutAmount, r.currency);
      byGame.set(r.game, g);
    }
    // 六合彩折进「按游戏 GGR」排行(与日 GGR 同集合:已结算注单 amount−payout,和局净 0)。
    for (const l of lotteryBets) {
      if (!l.settledAt) continue;
      const g = byGame.get('hk6') ?? { game: '六合彩', bets: 0, ggr: 0 };
      g.bets += 1;
      g.ggr += unitValue(l.amountCents - l.payoutCents, l.currency);
      byGame.set('hk6', g);
    }
    for (const r of miniRounds) {
      const key = `minigame:${r.game}`;
      const g = byGame.get(key) ?? { game: `${minigameMeta(r.game)?.name ?? r.game}(小游戏)`, bets: 0, ggr: 0 };
      g.bets += 1;
      g.ggr += unitValue(r.betAmount - r.payoutAmount, r.currency);
      byGame.set(key, g);
    }
    const topGames = Array.from(byGame.values())
      .map((g) => ({ ...g, ggr: Math.round(g.ggr * 100) / 100 }))
      .sort((a, b) => b.bets - a.bets);

    const summary = series.reduce(
      (acc, d) => ({
        ggr: Math.round((acc.ggr + d.ggr) * 100) / 100,
        bets: acc.bets + d.bets,
        deposits: Math.round((acc.deposits + d.deposits) * 100) / 100,
        withdrawals: Math.round((acc.withdrawals + d.withdrawals) * 100) / 100,
        newUsers: acc.newUsers + d.newUsers,
      }),
      { ggr: 0, bets: 0, deposits: 0, withdrawals: 0, newUsers: 0 },
    );

    return { rangeDays, series, topGames, summary };
}
