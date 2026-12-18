// 历史明细归档 E2E(betting_test 专用)。§3.4③,2026-08-26 用户定窗口 90 天。
//
// ── 这条用例守的是什么 ────────────────────────────────────────────────────
// 归档的失败形态有三种,全是静默:
//   ① 删多了 —— 保留期内(尤其可验证窗口内)的局被删,玩家验证不了,承诺变谎话;
//   ② 删了不该删的 —— 超龄 PENDING 注单是卡单证据,删了连查的机会都没有;
//   ③ 改了统计 —— 在用消费方的数字因为归档变了(PRD 验收:归档前后统计口径一致)。
// 三种都要喂真数据跑出来看,源码 grep 一条都证明不了。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-detail-archive.ts

import { prisma } from '../src/lib/prisma';
import { JOBS } from '../src/lib/scheduler';
import { DETAIL_RETENTION_DAYS, VERIFY_WINDOW_DAYS } from '../src/lib/detailRetention';
import { DEGRADED_OF } from '../src/lib/cronDegraded';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failedCount = 0;
function check(label: string, cond: boolean, extra = '') {
  if (!cond) { failedCount++; console.error(`✗ ${label}${extra ? ` — ${extra}` : ''}`); process.exitCode = 1; }
  else console.log(`✓ ${label}${extra ? ` — ${extra}` : ''}`);
}

const DAY = 24 * 3_600_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY);

async function main() {
  const job = JOBS.find((j) => j.key === 'detail-archive');
  if (!job) throw new Error('detail-archive 任务不存在');

  const slug = `e2e-arch-${Date.now()}`;
  const tenant = await prisma.tenant.create({ data: { slug, name: '归档验收', config: {} } });
  const user = await prisma.user.create({ data: { tenantId: tenant.id, username: `${slug}-u`, passwordHash: 'x'.repeat(60) } });

  try {
    const mkRound = (at: Date, bet: bigint) => prisma.gameRound.create({ data: {
      tenantId: tenant.id, userId: user.id, game: 'dice', currency: 'USD', betAmount: bet, payoutAmount: 0n,
      status: 'SETTLED', serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 1, params: {}, result: {}, createdAt: at,
    } });
    const draw = await prisma.lotteryDraw.create({ data: { tenantId: tenant.id, issue: '2099-8', closeAt: daysAgo(1), status: 'SETTLED' } });
    const mkBet = (at: Date, status: 'LOST' | 'PENDING', amt: bigint) => prisma.lotteryBet.create({ data: {
      tenantId: tenant.id, userId: user.id, drawId: draw.id, play: 'tema', option: '01', oddsMilli: 40_000,
      amountCents: amt, payoutCents: 0n, status, createdAt: at, ...(status === 'LOST' ? { settledAt: at } : {}),
    } });

    // 夹具:三个年龄段 × 两张表 + 一笔超龄卡单。
    // **边界口径**:窗口(90d)< 保留(180d)—— 「过了窗口但没过保留期」的行必须还在,
    // 这是"承诺的是下限"那半句真正的形状,只测 200d/5d 两端根本走不到这一行。
    const oldRound = await mkRound(daysAgo(DETAIL_RETENTION_DAYS + 20), 1_000n); // 200d:该删
    const midRound = await mkRound(daysAgo(VERIFY_WINDOW_DAYS + 10), 2_000n);    // 100d:过窗未过保留,必须留
    const newRound = await mkRound(daysAgo(5), 3_000n);                          // 5d:必须留
    await mkBet(daysAgo(DETAIL_RETENTION_DAYS + 20), 'LOST', 500n);              // 200d 终态:该删
    const midBet = await mkBet(daysAgo(VERIFY_WINDOW_DAYS + 10), 'LOST', 600n);  // 100d:留
    const newBet = await mkBet(daysAgo(5), 'LOST', 700n);                        // 5d:留
    const stuckBet = await mkBet(daysAgo(DETAIL_RETENTION_DAYS + 30), 'PENDING', 800n); // 超龄卡单:**不许删**

    // 「归档前后统计口径一致」:拿一个真实消费方的口径(30 天窗口聚合,profile360 同形)
    const statsSnapshot = async () => {
      const [r, l] = await Promise.all([
        prisma.gameRound.aggregate({ _sum: { betAmount: true }, where: { tenantId: tenant.id, createdAt: { gte: daysAgo(30) } } }),
        prisma.lotteryBet.aggregate({ _sum: { amountCents: true }, where: { tenantId: tenant.id, createdAt: { gte: daysAgo(30) } } }),
      ]);
      return `${r._sum.betAmount}|${l._sum.amountCents}`;
    };
    const before = await statsSnapshot();

    const summary = await job.run(new Date()) as { gameRounds: number; lotteryBets: number; stuckPending: number };

    check('①超保留期的终态局被删', (await prisma.gameRound.findUnique({ where: { id: oldRound.id } })) === null);
    check('①过窗口但未过保留期的局**还在**(承诺的是下限,不是到点必删)',
      (await prisma.gameRound.findUnique({ where: { id: midRound.id } })) !== null);
    check('①窗口内的局还在', (await prisma.gameRound.findUnique({ where: { id: newRound.id } })) !== null);
    check('①彩票注单同口径(中段/近期都在)',
      (await prisma.lotteryBet.findUnique({ where: { id: midBet.id } })) !== null
      && (await prisma.lotteryBet.findUnique({ where: { id: newBet.id } })) !== null);
    check('②超龄 PENDING 注单没被删(卡单证据),且被计数上报',
      (await prisma.lotteryBet.findUnique({ where: { id: stuckBet.id } })) !== null && summary.stuckPending >= 1,
      `stuckPending=${summary.stuckPending}`);
    check('②卡单让任务黄灯(降级判据接上了)',
      (DEGRADED_OF['detail-archive']?.(summary) ?? null) !== null,
      String(DEGRADED_OF['detail-archive']?.(summary)));
    check('②零卡单时不黄(正常的不许黄)',
      DEGRADED_OF['detail-archive']?.({ ...summary, stuckPending: 0 }) === null);

    const after = await statsSnapshot();
    check('③归档前后统计口径一致(30 天窗口聚合逐分相同)', before === after, `${before} vs ${after}`);
    check('③删除计数如实(两表各删 1 行)', summary.gameRounds >= 1 && summary.lotteryBets >= 1,
      `rounds=${summary.gameRounds} bets=${summary.lotteryBets}`);

    // ④ 幂等:再跑一轮,什么都不该再删
    const again = await job.run(new Date()) as { gameRounds: number; lotteryBets: number };
    const remainRounds = await prisma.gameRound.count({ where: { tenantId: tenant.id } });
    const remainBets = await prisma.lotteryBet.count({ where: { tenantId: tenant.id } });
    check('④重跑零删除、行数不变(幂等)',
      remainRounds === 2 && remainBets === 3,
      `rounds=${remainRounds} bets=${remainBets} again=${JSON.stringify(again)}`);
  } finally {
    await prisma.lotteryBet.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.lotteryDraw.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.gameRound.deleteMany({ where: { tenantId: tenant.id } });
    const evIds = (await prisma.analyticsEvent.findMany({ where: { tenantId: tenant.id }, select: { id: true } })).map((e) => e.id);
    await prisma.eventDispatch.deleteMany({ where: { eventId: { in: evIds } } });
    await prisma.analyticsEvent.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.user.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.tenant.delete({ where: { id: tenant.id } });
  }
  console.log(failedCount ? `\n历史明细归档 E2E:${failedCount} 条失败\n` : '\n历史明细归档 E2E:全部通过\n');
}

main().then(() => process.exit(process.exitCode ?? 0)).catch((e) => { console.error(e); process.exit(1); });
