// 行为埋点归档 · 服务层 E2E(betting_test 专用)。
//
// 这个 job **会删数据**,所以断言的重心不是"聚合数字对不对",而是
// **它绝不能删到不该删的行**:资金类事件同龄同租户必须原样保留。
// 幂等清理:自己造的行按标记删,可反复跑。
import { prisma } from '../src/lib/prisma';
import { archiveAnalytics, archivableTypes, HEARTBEAT_MINUTES } from '../src/lib/analyticsArchive';
import { fixtureTenant, fixtureUser } from './e2eFixture';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

const DAY = 86_400_000;

async function main() {
  // 夹具改为**显式共享租户**(2026-08-13):此前锚的是「含 alice 的最新租户」,
  // 而 alice 从来不是种子数据 —— 它是六合彩 E2E 的临时用户,库里之所以有,
  // 是因为那条脚本中断过。清一次测试库这里就红,详见 `scripts/e2eFixture.ts`。
  const tenant = await fixtureTenant();
  const alice = await fixtureUser('alice');

  // 造一个**远超保留期**的日子:180 天前的正午(避开时区边界)
  const old = new Date(Date.now() - 180 * DAY);
  const day = new Date(Date.UTC(old.getUTCFullYear(), old.getUTCMonth(), old.getUTCDate()));
  const at = new Date(day.getTime() + 12 * 3600_000);

  // 清上一轮
  const staleIds = (await prisma.analyticsEvent.findMany({ where: { tenantId: tenant.id, occurredAt: { gte: day, lt: new Date(day.getTime() + DAY) } }, select: { id: true } })).map((e) => e.id);
  await prisma.eventDispatch.deleteMany({ where: { eventId: { in: staleIds } } });
  await prisma.analyticsEvent.deleteMany({ where: { tenantId: tenant.id, occurredAt: { gte: day, lt: new Date(day.getTime() + DAY) } } });
  await prisma.userDayStat.deleteMany({ where: { tenantId: tenant.id, day } });

  const mk = (type: string, payload: object) =>
    prisma.analyticsEvent.create({ data: { tenantId: tenant.id, userId: alice.id, type, version: 1, payload, occurredAt: at } });

  try {
    // 行为埋点(应被归档):2 次登录、3 次浏览、4 次心跳、2 次启动游戏(dice ×1 / limbo ×1)
    for (let i = 0; i < 2; i++) await mk('user.login', { twoFactor: false });
    for (let i = 0; i < 3; i++) await mk('page.viewed', { path: '/games' });
    for (let i = 0; i < 4; i++) await mk('session.heartbeat', {});
    await mk('game.launched', { game: 'dice', kind: 'inhouse' });
    await mk('game.launched', { game: 'limbo', kind: 'inhouse' });
    // 资金类(**同一天、同一租户、同一玩家**):必须原样保留
    await mk('bet.settled', { game: 'dice', kind: 'inhouse', currency: 'USD', betCents: '100', payoutCents: '0', win: false, multiplier: 0, result: {} });
    await mk('deposit.credited', { usdCents: '10000', method: 'crypto', network: 'trc20', orderId: 'e2e-arch', depositIndex: 1 });

    check('归档口径派生自注册表 tier,资金类不在其中', (() => {
      const t = archivableTypes() as string[];
      return t.includes('page.viewed') && !t.includes('bet.settled') && !t.includes('deposit.credited');
    })(), archivableTypes().join(','));

    const sum = await archiveAnalytics(new Date(), 10);
    check('归档跑过且删了行', sum.deleted > 0, `days=${sum.days} deleted=${sum.deleted} aggregated=${sum.aggregated}`);

    const stat = await prisma.userDayStat.findUnique({ where: { tenantId_userId_day: { tenantId: tenant.id, userId: alice.id, day } } });
    check('日聚合行出现且数字正确',
      !!stat && stat.logins === 2 && stat.pageViews === 3 && stat.gamesLaunched === 2 && stat.onlineMinutes === 4 * HEARTBEAT_MINUTES,
      stat ? `logins=${stat.logins} pv=${stat.pageViews} online=${stat.onlineMinutes} launches=${stat.gamesLaunched}` : 'no row');
    check('按游戏拆分保留', !!stat && (stat.byGame as Record<string, number>).dice === 1 && (stat.byGame as Record<string, number>).limbo === 1,
      JSON.stringify(stat?.byGame));

    const leftTelemetry = await prisma.analyticsEvent.count({
      where: { tenantId: tenant.id, occurredAt: { gte: day, lt: new Date(day.getTime() + DAY) }, type: { in: ['user.login', 'page.viewed', 'session.heartbeat', 'game.launched'] } },
    });
    check('原始行为行已删干净', leftTelemetry === 0, `剩 ${leftTelemetry}`);

    // **本脚本最重要的一条**:资金类同龄行原样保留
    const money = await prisma.analyticsEvent.count({
      where: { tenantId: tenant.id, occurredAt: { gte: day, lt: new Date(day.getTime() + DAY) }, type: { in: ['bet.settled', 'deposit.credited'] } },
    });
    check('资金类事件同龄同租户**原样保留**(这条红了就是在删钱的账)', money === 2, `剩 ${money}`);

    // 重跑幂等:同一天再归档一次,聚合行不翻倍也不新增
    await archiveAnalytics(new Date(), 10);
    const stat2 = await prisma.userDayStat.findUnique({ where: { tenantId_userId_day: { tenantId: tenant.id, userId: alice.id, day } } });
    const rows = await prisma.userDayStat.count({ where: { tenantId: tenant.id, day } });
    check('重跑幂等:聚合行不翻倍、不长第二行', stat2?.pageViews === 3 && rows === 1, `pv=${stat2?.pageViews} rows=${rows}`);
  } finally {
    await prisma.analyticsEvent.deleteMany({ where: { tenantId: tenant.id, occurredAt: { gte: day, lt: new Date(day.getTime() + DAY) } } });
    await prisma.userDayStat.deleteMany({ where: { tenantId: tenant.id, day } });
  }
  process.exitCode = failed;
}

main().finally(() => prisma.$disconnect());
