// 游戏报表 E2E(betting_test 专用;PRD 2026-10-05-game-report §4 / §8)。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-game-report.ts
//   (回归聚合器 `npm run test:rewards` 的服务层阶段会自动跑;不起实例 —— 直调读侧函数。页面在实机里看。)
//
// 钉的是:
//   ① 四个来源都进表、按下注日归日 —— 三方一局下注在昨天 23:30、派彩在今天 00:30,派彩算在昨天;
//   ② 六合彩撤单不算、未开奖的派彩为 0;营销小游戏单独一组、没有场馆费 / 返水 / 佣金;
//   ③ 场馆费 = 费率 × 平台输赢;返水、佣金摊到子游戏;停用 / 删除 / 旧口径的成本都有落点,合计一分不丢;
//   ④ 场馆一行 = 各行之和、全站合计 = 各组之和;别的租户的注一笔都进不来。
//
// ── 夹具 ────────────────────────────────────────────────────────────────────
// 自建两个租户(第二个只用来验隔离),跑完删掉 —— 挂在「跑完」上,不挂在「跑绿」上。
// 自研走真下注;三方 / 六合彩 / 小游戏 / 返水计提 / 推广日结直接写行(读侧只看这些行;发放链路各有自己的 E2E)。

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { playGame } from '../src/games/engine';
import { gameReport } from '../src/lib/gameReport';
import { updateVenue, _clearVenueCacheForTest } from '../src/lib/venues';
import { tenantDayKey } from '../src/lib/cashbackPeriods';
import { tenantTzOffsetMin } from '../src/lib/tenant';
import { venueFeeCents, UNALLOCATED_SUFFIX, type GameReportLine } from '../src/lib/gameReportSpec';
import { seedRebateVenue } from './e2eFixture';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const TAG = `gr${Date.now().toString(36)}`;
const C = (d: number) => BigInt(Math.round(d * 100));
const created: string[] = [];
let passed = 0;
const ok = (m: string) => { console.log('  ✓', m); passed++; };

async function fund(tenantId: string, userId: string, dollars: number) {
  await prisma.$transaction(async (tx) => {
    const u = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId });
    const ext = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, {
      repeatable: 'e2e-game-report 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
      tenantId, type: 'ADJUSTMENT', reference: `seed:${TAG}`,
      metadata: { reason: 'admin_adjust', opReason: 'E2E 起始资金' },
      postings: [{ account: ext, amount: -C(dollars) }, { account: u, amount: C(dollars) }],
    });
  });
}

async function mkTenant(tag: string) {
  const t = await prisma.tenant.create({ data: { slug: `gr-e2e-${tag}-${TAG}`, name: `游戏报表 E2E ${tag}` } });
  created.push(t.id);
  return t;
}

async function cleanup(tenantId: string) {
  const users = (await prisma.user.findMany({ where: { tenantId }, select: { id: true } })).map((u) => u.id);
  await prisma.roundNo.deleteMany({ where: { tenantId } });
  await prisma.gameRound.deleteMany({ where: { tenantId } });
  await prisma.miniGameRound.deleteMany({ where: { tenantId } });
  await prisma.lotteryBet.deleteMany({ where: { tenantId } });
  await prisma.seedState.deleteMany({ where: { userId: { in: users } } });
  await prisma.wagerEntry.deleteMany({ where: { tenantId } });
  await prisma.rebateAccrualLog.deleteMany({ where: { tenantId } });
  await prisma.rebateSettlement.deleteMany({ where: { tenantId } });
  await prisma.referralDailyEarning.deleteMany({ where: { tenantId } });
  await prisma.referralEarning.deleteMany({ where: { tenantId } });
  await prisma.rewardGrant.deleteMany({ where: { tenantId } });
  await prisma.eventDispatch.deleteMany({ where: { tenantId } });
  await prisma.analyticsEvent.deleteMany({ where: { tenantId } });
  await prisma.providerTransaction.deleteMany({ where: { tenantId } });
  await prisma.riskFlag.deleteMany({ where: { tenantId } });
  await prisma.notification.deleteMany({ where: { tenantId } });
  await prisma.auditLog.deleteMany({ where: { tenantId } });
  await prisma.rebateVenueGame.deleteMany({ where: { tenantId } });
  await prisma.rebateVenue.deleteMany({ where: { tenantId } });
  await prisma.posting.deleteMany({ where: { journalEntry: { tenantId } } });
  await prisma.journalEntry.deleteMany({ where: { tenantId } });
  await prisma.account.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

const mini = (tenantId: string, userId: string, bet: number, payout: number, i: number) => prisma.miniGameRound.create({
  data: {
    tenantId, userId, game: 'chohan', currency: 'USD', betAmount: C(bet), payoutAmount: C(payout),
    serverSeed: `s-${TAG}-${i}`, serverSeedHash: `h-${TAG}-${i}`, clientSeed: 'c', nonce: i,
  },
});

async function run() {
  const t = await mkTenant('a');
  const t2 = await mkTenant('b');
  const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: t.id } });
  const tz = tenantTzOffsetMin(tenant);
  const today = tenantDayKey(new Date(), tz);
  const yesterday = tenantDayKey(new Date(Date.now() - 86_400_000), tz);
  // 「昨天 23:30」与「今天 00:30」(站点时区)对应的 UTC 时刻 —— 一局跨过午夜
  const localMidnightToday = new Date(`${today}T00:00:00.000Z`).getTime() - tz * 60_000;
  const lateYesterday = new Date(localMidnightToday - 30 * 60_000);
  const earlyToday = new Date(localMidnightToday + 30 * 60_000);
  assert.equal(tenantDayKey(lateYesterday, tz), yesterday, '前置断言:「昨天 23:30」不在昨天');
  assert.equal(tenantDayKey(earlyToday, tz), today, '前置断言:「今天 00:30」不在今天');

  // ── 场馆:平台(15% 费率)· 彩票(建好后停用 —— 它的注落进「未归属」、它名下的返水挂「已停用」)──
  const inhouseKey = await seedRebateVenue(t.id, { categoryKey: 'inhouse', vendorKey: 'inhouse', name: 'E2E 平台' });
  const lotteryKey = await seedRebateVenue(t.id, { categoryKey: 'lottery', vendorKey: 'inhouse', name: 'E2E 彩票' });
  await updateVenue(t.id, inhouseKey, { feeRateBps: 1500 });
  await updateVenue(t.id, lotteryKey, { enabled: false });
  _clearVenueCacheForTest();

  const u1 = await prisma.user.create({ data: { tenantId: t.id, username: `gr1-${TAG}`, passwordHash: 'x'.repeat(60) } });
  const u2 = await prisma.user.create({ data: { tenantId: t.id, username: `gr2-${TAG}`, passwordHash: 'x'.repeat(60) } });
  await fund(t.id, u1.id, 100);
  await fund(t.id, u2.id, 100);

  // 自研:u1 三局、u2 一局(今天)
  for (let i = 0; i < 3; i++) await playGame({ gameCode: 'dice', userId: u1.id, tenantId: t.id, currency: 'USD', betAmount: C(1), params: { target: 50, direction: 'over' }, tenant });
  await playGame({ gameCode: 'dice', userId: u2.id, tenantId: t.id, currency: 'USD', betAmount: C(2), params: { target: 50, direction: 'over' }, tenant });
  const dice = await prisma.gameRound.aggregate({ _sum: { betAmount: true, payoutAmount: true }, _count: true, where: { tenantId: t.id, game: 'dice' } });

  // 三方(不在目录里的码 → 未归属):R1 昨天 23:30 下注 10、今天 00:30 派彩 15;R2 今天下注 5、退 2
  const pt = { provider: 'cryptogame', tenantId: t.id, userId: u1.id, currency: 'USD', gameCode: `cg:e2egr-${TAG}` };
  await prisma.providerTransaction.create({ data: { ...pt, type: 'BET', txRef: `b1-${TAG}`, roundRef: `r1-${TAG}`, amount: C(10), createdAt: lateYesterday } });
  await prisma.providerTransaction.create({ data: { ...pt, type: 'WIN', txRef: `w1-${TAG}`, roundRef: `r1-${TAG}`, amount: C(15), createdAt: earlyToday } });
  await prisma.providerTransaction.create({ data: { ...pt, type: 'BET', txRef: `b2-${TAG}`, roundRef: `r2-${TAG}`, amount: C(5) } });
  await prisma.providerTransaction.create({ data: { ...pt, type: 'REFUND', txRef: `f2-${TAG}`, roundRef: `r2-${TAG}`, amount: C(2) } });

  // 六合彩(彩票场馆已停用 → 未归属):中一注 10 派 47、未开奖一注 5、撤单一注 7(不算)
  const lb = { tenantId: t.id, userId: u2.id, drawId: `d-${TAG}`, lotteryCode: 'hk6', play: 'tema', option: '01', oddsMilli: 47000, currency: 'USD' };
  await prisma.lotteryBet.create({ data: { ...lb, amountCents: C(10), payoutCents: C(47), status: 'WON', settledAt: new Date() } });
  await prisma.lotteryBet.create({ data: { ...lb, amountCents: C(5), status: 'PENDING' } });
  await prisma.lotteryBet.create({ data: { ...lb, amountCents: C(7), status: 'CANCELED' } });

  // 营销小游戏:两注
  await mini(t.id, u2.id, 3, 0, 1);
  await mini(t.id, u2.id, 2, 3.9, 2);

  // 成本:平台场馆今天返水 30 + 佣金 12;已停用的彩票场馆 4;已删除的场馆 9;旧口径佣金 11
  const rs = { tenantId: t.id, userId: u1.id, dateKey: today, mode: 'daily' };
  await prisma.rebateSettlement.create({ data: { ...rs, groupKey: `dy:${inhouseKey}`, groupName: 'E2E 平台', rebateCents: C(0.3) } });
  await prisma.rebateSettlement.create({ data: { ...rs, groupKey: `dy:${lotteryKey}`, groupName: 'E2E 彩票', rebateCents: C(0.04) } });
  await prisma.rebateSettlement.create({ data: { ...rs, groupKey: `dy:gone-${TAG}`, groupName: '旧馆', rebateCents: C(0.09) } });
  await prisma.referralDailyEarning.create({
    data: {
      tenantId: t.id, referrerId: u2.id, refereeId: u1.id, dateKey: today, venueKey: inhouseKey, venueName: 'E2E 平台',
      categoryKey: 'inhouse', level: 1, currency: 'USD', turnoverCents: C(3), ratePerWanCents: 40, baseCents: C(3), amountCents: C(0.12),
    },
  });
  await prisma.referralEarning.create({ data: { tenantId: t.id, referrerId: u2.id, refereeId: u1.id, level: 1, currency: 'USD', amount: C(0.11), basisBps: 100 } });

  // 别的租户:一局自研 —— 不许进来
  const tenant2 = await prisma.tenant.findUniqueOrThrow({ where: { id: t2.id } });
  const x = await prisma.user.create({ data: { tenantId: t2.id, username: `grx-${TAG}`, passwordHash: 'x'.repeat(60) } });
  await fund(t2.id, x.id, 50);
  await playGame({ gameCode: 'dice', userId: x.id, tenantId: t2.id, currency: 'USD', betAmount: C(9), params: { target: 50, direction: 'over' }, tenant: tenant2 });

  // ── 全区间:昨天 → 今天 ─────────────────────────────────────────────────
  const r = await gameReport(tenant, { from: yesterday, to: today });
  const group = (id: string) => { const g = r.groups.find((x) => x.id === id); assert.ok(g, `前置断言:报表里没有 ${id} 这一组`); return g; };
  const child = (gId: string, key: string) => { const c = group(gId).children.find((x) => x.id === key); assert.ok(c, `前置断言:${gId} 下面没有 ${key}`); return c; };

  const inh = group(`v:${inhouseKey}`);
  const d = child(`v:${inhouseKey}`, 'g:dice');
  assert.equal(d.stakeCents, dice._sum.betAmount, '自研投注额不对');
  assert.equal(d.payoutCents, dice._sum.payoutAmount, '自研派彩不对');
  assert.equal(d.bets, dice._count, '自研笔数不对');
  assert.equal(d.users, 2, '自研人数不是去重的 2 人');
  assert.equal(d.feeCents, venueFeeCents(d.stakeCents - d.payoutCents, 1500), '场馆费不是 15% × 平台输赢');
  assert.equal(d.rebateCents, C(0.3), '平台场馆的返水没整笔摊到它唯一的子游戏');
  assert.equal(d.commissionCents, C(0.12), '平台场馆的佣金没摊到子游戏');
  ok('① 自研:投注 / 派彩 / 笔数 / 去重人数;② 场馆费 = 15% × 平台输赢;③ 返水与佣金摊到子游戏');

  const un = group('unassigned');
  const p = child('unassigned', `p:${pt.gameCode}`);
  assert.equal(p.stakeCents, C(10) + C(5) - C(2), '三方投注额不是 下注 − 退款');
  assert.equal(p.payoutCents, C(15), '三方派彩不对');
  assert.equal(p.bets, 2, '三方笔数不是局数');
  const l = child('unassigned', 'l:hk6:tema');
  assert.equal(l.stakeCents, C(10) + C(5), '六合彩把撤单也算进来了(或漏了未开奖那注)');
  assert.equal(l.payoutCents, C(47), '六合彩派彩不对(未开奖应为 0)');
  assert.equal(l.bets, 2);
  assert.equal(un.feeCents, 0n, '未归属的场馆费应是 0');
  ok('① 三方按局、扣退款;② 六合彩撤单不算、未开奖派彩为 0;停用场馆的注落进「未归属」');

  const m = group('minigame');
  assert.equal(m.stakeCents, C(5));
  assert.equal(m.payoutCents, C(3.9));
  assert.equal(m.feeCents! + m.rebateCents + m.commissionCents, 0n, '小游戏不该有场馆费 / 返水 / 佣金');
  ok('② 营销小游戏单独一组,没有场馆费 / 返水 / 佣金');

  const off = group(`v:${lotteryKey}`);
  assert.equal(off.kind, 'disabledVenue');
  assert.equal(off.rebateCents, C(0.04), '已停用场馆名下的返水丢了');
  assert.ok(off.children.every((c) => c.id.endsWith(UNALLOCATED_SUFFIX)), '已停用场馆下面不该还有子游戏');
  const gone = group(`d:gone-${TAG}`);
  assert.equal(gone.kind, 'deletedVenue');
  assert.match(gone.name, /旧馆.*已删除/);
  assert.equal(gone.rebateCents, C(0.09), '已删除场馆名下的返水丢了');
  const legacy = group('legacy');
  assert.equal(legacy.commissionCents, C(0.11), '旧口径佣金丢了');
  assert.equal(r.total.rebateCents, C(0.3) + C(0.04) + C(0.09), '全站返水不等于所有计提之和');
  assert.equal(r.total.commissionCents, C(0.12) + C(0.11), '全站佣金不等于所有日结之和');
  ok('③ 停用 / 删除 / 旧口径的成本都有落点,全站返水与佣金一分不丢');

  const sum = (ls: readonly GameReportLine[], k: 'stakeCents' | 'payoutCents' | 'netCents') => ls.reduce((a, b) => a + b[k], 0n);
  for (const g of r.groups) for (const k of ['stakeCents', 'payoutCents', 'netCents'] as const) assert.equal(g[k], sum(g.children, k), `${g.name} 的 ${k} 不等于各行之和`);
  for (const k of ['stakeCents', 'payoutCents', 'netCents'] as const) assert.equal(r.total[k], sum(r.groups, k), `全站 ${k} 不等于各组之和`);
  assert.equal(r.total.stakeCents, dice._sum.betAmount! + C(13) + C(15) + C(5), '全站投注额里混进了别的租户的注(或漏了某个来源)');
  assert.equal(r.total.users, 2, '全站人数不是去重的 2 人');
  assert.equal(inh.users, 2);
  ok('④ 场馆 = 各行之和、全站 = 各组之和;别的租户一笔都没进来');

  // ── 只看昨天:跨午夜那局的派彩算在下注那天 ──────────────────────────────────
  const y = await gameReport(tenant, { from: yesterday, to: yesterday });
  const py = y.groups.find((g) => g.id === 'unassigned')?.children.find((c) => c.id === `p:${pt.gameCode}`);
  assert.ok(py, '只看昨天时三方那局不见了');
  assert.equal(py.stakeCents, C(10));
  assert.equal(py.payoutCents, C(15), '跨午夜那局的派彩没算在下注那天');
  const t1 = await gameReport(tenant, { from: today, to: today });
  const pt1 = t1.groups.find((g) => g.id === 'unassigned')?.children.find((c) => c.id === `p:${pt.gameCode}`);
  assert.equal(pt1?.payoutCents ?? 0n, 0n, '只看今天时,昨天下注那局的派彩被算进了今天');
  ok('① 按下注日归日:跨午夜那局的派彩算在昨天,不算在今天');
}

async function main() {
  try {
    await run();
  } finally {
    const leftovers: string[] = [];
    for (const id of created) {
      try { await cleanup(id); } catch (e) { leftovers.push(`${id}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    if (leftovers.length) console.error('⚠️ 清理不干净:', leftovers.join('; '));
    await prisma.$disconnect();
  }
  console.log(`✅ 游戏报表 E2E 通过(${passed} 组断言)`);
}

main().catch((e) => {
  console.error('❌ 游戏报表 E2E 失败:', e);
  process.exit(1);
});
