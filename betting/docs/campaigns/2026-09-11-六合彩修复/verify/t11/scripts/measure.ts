// T11 测量脚本(betting_test 专用,不进回归聚合器)。
// 运行:DATABASE_URL=<betting_test> npx tsx docs/campaigns/2026-09-11-六合彩修复/verify/t11/scripts/measure.ts <标签>
//
// 在一个临时租户里给玩家 p 造六种注单(注单状态与 src/lib/lottery.ts 各写入点落的值一致):
//   正常未中 LOST $10(已结算)· 待开奖 PENDING $10 · 和局 DRAWN $10(派彩=本金)
//   撤单 CANCELED $100 · 作废 VOIDED $100(派彩 0)· 冲正 VOIDED $100(原中奖,派彩 $485 保留在行上)
// 另加一笔三方 BET $50,让输赢榜「主玩品类」有得比。然后读三处统计并打印。
//
// 附带风控对照(数同类查到的资金类问题,本单只报不修):玩家 r 充 $100、六合彩下 $100 后撤单;
// 对照玩家 c 充 $100、不下注。两人都发起提现评估,看谁被标「过账套现」。
//
// 临时租户建完立刻登记清理,成功与失败两条出口都删(scripts/e2eCleanup.runE2E)。
import { prisma } from '../../../../../../src/lib/prisma';
import { playerStats } from '../../../../../../src/lib/playerStats';
import { tenantDashboard } from '../../../../../../src/lib/tenantDashboard';
import { getProfile360 } from '../../../../../../src/lib/profile360';
import { evaluateWithdrawalRisk } from '../../../../../../src/lib/risk';import { runE2E, trackTenant } from '../../../../../../scripts/e2eCleanup';
import { assertTestDb } from '../../../../../../scripts/assertTestDb';

assertTestDb();

const label = process.argv[2] ?? 'run';
const usd = (c: bigint | string) => `$${(Number(BigInt(c)) / 100).toFixed(2)}`;

async function main() {
  const now = new Date();
  const tenant = await prisma.tenant.create({ data: { slug: `t11-measure-${Date.now()}`, name: 'T11 measure' } });
  trackTenant(tenant.id);
  const tid = tenant.id;
  const mk = (username: string) => prisma.user.create({ data: { tenantId: tid, username, passwordHash: 'x'.repeat(60) } });
  const [p, r, c] = await Promise.all([mk('t11p'), mk('t11r'), mk('t11c')]);
  const draw = await prisma.lotteryDraw.create({
    data: { tenantId: tid, issue: 'T11-001', closeAt: new Date(now.getTime() + 3_600_000), status: 'OPEN' },
  });
  const bet = (userId: string, status: 'PENDING' | 'WON' | 'LOST' | 'DRAWN' | 'CANCELED' | 'VOIDED', dollars: number, payoutDollars: number) =>
    prisma.lotteryBet.create({
      data: {
        tenantId: tid, userId, drawId: draw.id, play: 'tema', option: '01', oddsMilli: 4_850,
        amountCents: BigInt(dollars * 100), payoutCents: BigInt(payoutDollars * 100), status,
        settledAt: status === 'PENDING' ? null : now,
      },
    });
  await bet(p.id, 'LOST', 10, 0);
  await bet(p.id, 'PENDING', 10, 0);
  await bet(p.id, 'DRAWN', 10, 10);
  await bet(p.id, 'CANCELED', 100, 0);
  await bet(p.id, 'VOIDED', 100, 0);
  await bet(p.id, 'VOIDED', 100, 485);
  await prisma.providerTransaction.create({
    data: { provider: 'mock', tenantId: tid, userId: p.id, type: 'BET', txRef: `t11-${Date.now()}`, amount: 5_000n, currency: 'USD', gameCode: 'slot1' },
  });

  // 读数时刻必须晚于上面的写入:输赢榜的窗口右端是「此刻」,拿造数据之前的时刻去读会把刚造的注全切在窗口外。
  const readAt = new Date(Date.now() + 1_000);
  const stats = await playerStats(tenant, p.id, '7d', readAt);
  const dash = await tenantDashboard(tenant, 'no-operator', readAt);
  const top = dash.top.find((row) => row.userId === p.id);
  const prof = await getProfile360(tenant, p.id, readAt);

  // ── 风控对照 ──
  for (const u of [r, c]) {
    await prisma.depositOrder.create({
      data: { tenantId: tid, userId: u.id, method: 'CRYPTO', channel: 'mock-crypto', status: 'CREDITED', requestedCurrency: 'USDT', requestedAmount: '100', creditedUsdCents: 10_000n, creditedAt: now },
    });
  }
  await bet(r.id, 'CANCELED', 100, 0);
  for (const u of [r, c]) await evaluateWithdrawalRisk({ tenant, userId: u.id, currency: 'USD', amount: 9_000n });
  const flags = await prisma.riskFlag.groupBy({ by: ['userId'], where: { tenantId: tid, type: 'pass_through' }, _count: { _all: true } });
  const flagged = (uid: string) => (flags.find((f) => f.userId === uid)?._count._all ?? 0) > 0;

  const out = {
    label,
    playerStats: { netCents: stats.netCents.toString(), net: usd(stats.netCents) },
    dashboardTop: top ? { note: top.note, netCents: top.netCents } : null,
    profilePreference: prof?.cards.preference.map((x) => ({ label: x.label, turnover: usd(x.turnoverCents) })) ?? null,
    riskPassThrough: { cancelOnlyPlayerFlagged: flagged(r.id), noBetControlFlagged: flagged(c.id) },
  };
  console.log(JSON.stringify(out, null, 2));
}

runE2E(main, `T11 测量(${label})`);
