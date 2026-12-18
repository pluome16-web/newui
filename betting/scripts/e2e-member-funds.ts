// 会员资金视图 E2E(betting_test 专用;PRD 2026-10-03-member-funds-and-ledger §8)。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-member-funds.ts
//   (回归聚合器 `npm run test:rewards` 的服务层阶段会自动跑;不起实例 —— 直调读侧函数。页面在实机里看。)
//
// 钉的是三件事:
//   ① 资金汇总八格的口径(充值 / 已完成提现 / 返水已到账与待领取 / 总投注 / VIP 礼金 / 平台输赢);
//   ② 三处同一份数:平台输赢 = − 玩家端「我的数据」净输赢、提款与总投注 = 风险画像那两个数;
//   ③ 会员账变:每行「变动前 + 变动金额 = 变动后」、按类型筛之后余额与不筛时同一行一致、跨租户拿不到;
//   ④ 用户列表的资金列(PRD 2026-10-04-user-list-funds):一批人一次取 = 各自的详情资金汇总,人与人不串,
//      没有流水的人是全 0,别的租户的人在本租户算不出他的钱。
//
// ── 夹具 ────────────────────────────────────────────────────────────────────
// 自建两个租户(第二个只用来验租户隔离),跑完删掉 —— 挂在「跑完」上,不挂在「跑绿」上。
// 三方流水、VIP 礼金、返水计提直接写行(读侧只看这些行;发放链路各有自己的 E2E);
// 提现走真申请,再把其中一笔直接置成已完成(出款链路有自己的 E2E,这里只要「已完成 / 审核中」各一笔)。

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { playGame } from '../src/games/engine';
import { createDepositOrder, creditFiatDeposit } from '../src/lib/deposits';
import { requestWithdrawal } from '../src/lib/withdrawals';
import { claimRebate } from '../src/lib/rebateClaim';
import { memberFundsSummary, memberFundsByUser } from '../src/lib/adminMemberFunds';
import { playerStats } from '../src/lib/playerStats';
import { getRiskProfile } from '../src/lib/riskProfile';
import { listMemberLedger, exportMemberLedger, memberOfTenant, MemberNotFoundError } from '../src/lib/adminMemberLedger';
import { tenantDayKey } from '../src/lib/cashbackPeriods';
import { tenantTzOffsetMin } from '../src/lib/tenant';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const TAG = `mf${Date.now().toString(36)}`;
const CENTS = (d: number) => BigInt(Math.round(d * 100));
const created: string[] = [];
let passed = 0;
const ok = (m: string) => { console.log('  ✓', m); passed++; };

async function fund(tenantId: string, userId: string, dollars: number) {
  await prisma.$transaction(async (tx) => {
    const u = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId });
    const ext = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, {
      repeatable: 'e2e-member-funds 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
      tenantId, type: 'ADJUSTMENT', reference: `seed:${TAG}`,
      metadata: { reason: 'admin_adjust', opReason: 'E2E 起始资金' },
      postings: [{ account: ext, amount: -CENTS(dollars) }, { account: u, amount: CENTS(dollars) }],
    });
  });
}

async function mkTenant(tag: string) {
  const t = await prisma.tenant.create({ data: { slug: `mf-e2e-${tag}-${TAG}`, name: `会员资金视图 E2E ${tag}` } });
  created.push(t.id);
  return t;
}

async function cleanup(tenantId: string) {
  const users = (await prisma.user.findMany({ where: { tenantId }, select: { id: true } })).map((u) => u.id);
  await prisma.roundNo.deleteMany({ where: { tenantId } });
  await prisma.gameRound.deleteMany({ where: { tenantId } });
  await prisma.seedState.deleteMany({ where: { userId: { in: users } } });
  await prisma.wagerEntry.deleteMany({ where: { tenantId } });
  await prisma.bonusGrant.deleteMany({ where: { tenantId } });
  await prisma.vipReward.deleteMany({ where: { tenantId } });
  await prisma.rebateAccrualLog.deleteMany({ where: { tenantId } });
  await prisma.rebateSettlement.deleteMany({ where: { tenantId } });
  await prisma.referralEarning.deleteMany({ where: { tenantId } });
  await prisma.rewardGrant.deleteMany({ where: { tenantId } });
  await prisma.eventDispatch.deleteMany({ where: { tenantId } });
  await prisma.analyticsEvent.deleteMany({ where: { tenantId } });
  await prisma.providerTransaction.deleteMany({ where: { tenantId } });
  await prisma.transaction.deleteMany({ where: { tenantId } });
  await prisma.depositOrder.deleteMany({ where: { tenantId } });
  await prisma.riskFlag.deleteMany({ where: { tenantId } });
  await prisma.notification.deleteMany({ where: { tenantId } });
  await prisma.auditLog.deleteMany({ where: { tenantId } });
  await prisma.posting.deleteMany({ where: { journalEntry: { tenantId } } });
  await prisma.journalEntry.deleteMany({ where: { tenantId } });
  await prisma.account.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

async function run() {
  const t = await mkTenant('a');
  const t2 = await mkTenant('b');
  const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: t.id } });
  const u = await prisma.user.create({ data: { tenantId: t.id, username: `mf-${TAG}`, passwordHash: 'x'.repeat(60) } });
  await fund(t.id, u.id, 100);

  // 充值(法币模拟通道)
  const { order } = await createDepositOrder({ tenantId: t.id, userId: u.id, currency: 'CNY', amount: '100' });
  await creditFiatDeposit({ orderId: order.id, tenantId: t.id });
  const dep = await prisma.depositOrder.findUniqueOrThrow({ where: { id: order.id } });
  assert.ok(dep.creditedUsdCents && dep.creditedUsdCents > 0n, '前置断言:充值没入账');

  // 自研三局
  for (let i = 0; i < 3; i++) {
    await playGame({ gameCode: 'dice', userId: u.id, tenantId: t.id, currency: 'USD', betAmount: CENTS(1), params: { target: 50, direction: 'over' }, tenant });
  }
  const rounds = await prisma.gameRound.aggregate({ _sum: { betAmount: true, payoutAmount: true }, where: { tenantId: t.id, userId: u.id } });

  // 三方:下注 5、退 1、派 3(读侧只看这些行)
  const pt = { provider: 'cryptogame', tenantId: t.id, userId: u.id, currency: 'USD', gameCode: 'cg:e2emf' };
  await prisma.providerTransaction.create({ data: { ...pt, type: 'BET', txRef: `b1-${TAG}`, amount: CENTS(5) } });
  await prisma.providerTransaction.create({ data: { ...pt, type: 'REFUND', txRef: `r1-${TAG}`, amount: CENTS(1) } });
  await prisma.providerTransaction.create({ data: { ...pt, type: 'WIN', txRef: `w1-${TAG}`, amount: CENTS(3) } });

  // 提现两笔:一笔置为已完成,一笔留在审核中
  await requestWithdrawal({ tenantId: t.id, userId: u.id, usdAmount: CENTS(3), payoutCurrency: 'USDT', payoutAmount: '3', rate: 1 });
  await requestWithdrawal({ tenantId: t.id, userId: u.id, usdAmount: CENTS(2), payoutCurrency: 'USDT', payoutAmount: '2', rate: 1 });
  const wds = await prisma.transaction.findMany({ where: { tenantId: t.id, userId: u.id, type: 'WITHDRAWAL' }, orderBy: { createdAt: 'asc' } });
  assert.equal(wds.length, 2, '前置断言:两笔提现没建出来');
  await prisma.transaction.update({ where: { id: wds[0].id }, data: { status: 'COMPLETED' } });

  // 返水:计提 25 → 领取(到账 25);再计提 7(待领取)
  const today = tenantDayKey(new Date(), tenantTzOffsetMin(tenant));
  const rs = { tenantId: t.id, userId: u.id, dateKey: today, groupName: 'E2E', mode: 'daily' };
  await prisma.rebateSettlement.create({ data: { ...rs, groupKey: 'e2e-a', rebateCents: CENTS(25) } });
  const claimed = await claimRebate(tenant, u.id);
  assert.equal(claimed.amountCents, CENTS(25), '前置断言:返水没领出来');
  await prisma.rebateSettlement.create({ data: { ...rs, groupKey: 'e2e-b', rebateCents: CENTS(7) } });

  // VIP 礼金 4
  await prisma.vipReward.create({ data: { tenantId: t.id, userId: u.id, type: 'WEEKLY', periodKey: `e2e-${TAG}`, tierLevel: 1, amountCents: CENTS(4) } });

  // ── ① 资金汇总 ──────────────────────────────────────────────────────────
  const s = await memberFundsSummary(tenant, u.id);
  const stake = (rounds._sum.betAmount ?? 0n) + CENTS(5) - CENTS(1);
  const payout = (rounds._sum.payoutAmount ?? 0n) + CENTS(3);
  assert.equal(s.lifetime.depositCents, dep.creditedUsdCents, '充值不等于入账金额');
  assert.equal(s.lifetime.withdrawalCents, CENTS(3), '提款不是只算已完成那一笔');
  assert.equal(s.lifetime.rebateCreditedCents, CENTS(25), '返水已到账不等于领取额');
  assert.equal(s.rebatePendingCents, CENTS(7), '待领取不等于计提 − 领取');
  assert.equal(s.lifetime.vipRewardCents, CENTS(4), 'VIP 礼金合计不对');
  assert.equal(s.lifetime.totalBetCents, stake, '总投注不是 自研 + 三方(下注 − 退款)');
  assert.equal(s.lifetime.platformWinLossCents, stake - payout, '平台输赢不是 总投注 − 派彩');
  ok('① 资金汇总:充值 / 提款(只算已完成)/ 返水已到账与待领取 / VIP 礼金 / 总投注 / 平台输赢');
  for (const k of ['depositCents', 'withdrawalCents', 'rebateCreditedCents', 'vipRewardCents', 'totalBetCents', 'platformWinLossCents'] as const) {
    assert.equal(s.today[k], s.lifetime[k], `「今日」的 ${k} 与历史累计不一致 —— 全部都是今天造的`);
  }
  ok('① 今日:今天造的数据,今日一列与历史累计相同');

  // ── ② 三处同一份数 ──────────────────────────────────────────────────────
  const ps = await playerStats(tenant, u.id, 'all');
  assert.equal(s.lifetime.platformWinLossCents, -ps.netCents, '平台输赢与玩家端「我的数据」净输赢不是相反数');
  assert.equal(s.lifetime.effectiveBetCents, ps.betCents, '有效投注与玩家端「我的数据」不一致');
  const risk = await getRiskProfile(tenant, u.id);
  assert.ok(risk, '前置断言:风险画像取不到');
  assert.equal(CENTS(risk.stats.withdrawnUsd), s.lifetime.withdrawalCents, '风险画像的累计提现与资金汇总不一致');
  assert.equal(CENTS(risk.stats.wageredUsd), s.lifetime.totalBetCents, '风险画像的总投注与资金汇总不一致');
  ok('② 平台输赢 = − 玩家端净输赢;有效投注、提款、总投注三处一致');

  // ── ④ 用户列表资金列:一批人一次取 ───────────────────────────────────────
  // 第二个人只有一局自研 + VIP 礼金 2(与第一个人的 4 不同,串了就看得出来);第三个人什么都没有;
  // 第四个人在另一个租户,有 VIP 礼金 9 —— 拿本租户去算他,一分都不该算到。
  const u2 = await prisma.user.create({ data: { tenantId: t.id, username: `mf2-${TAG}`, passwordHash: 'x'.repeat(60) } });
  await fund(t.id, u2.id, 20);
  await playGame({ gameCode: 'dice', userId: u2.id, tenantId: t.id, currency: 'USD', betAmount: CENTS(2), params: { target: 50, direction: 'over' }, tenant });
  await prisma.vipReward.create({ data: { tenantId: t.id, userId: u2.id, type: 'WEEKLY', periodKey: `e2e2-${TAG}`, tierLevel: 1, amountCents: CENTS(2) } });
  const u3 = await prisma.user.create({ data: { tenantId: t.id, username: `mf3-${TAG}`, passwordHash: 'x'.repeat(60) } });
  const other = await prisma.user.create({ data: { tenantId: t2.id, username: `mfx-${TAG}`, passwordHash: 'x'.repeat(60) } });
  await prisma.vipReward.create({ data: { tenantId: t2.id, userId: other.id, type: 'WEEKLY', periodKey: `e2ex-${TAG}`, tierLevel: 1, amountCents: CENTS(9) } });

  const page = await memberFundsByUser(tenant, [u.id, u2.id, u3.id]);
  const s1 = await memberFundsSummary(tenant, u.id);
  const s2 = await memberFundsSummary(tenant, u2.id);
  assert.deepEqual(page.byUser[u.id], { lifetime: s1.lifetime, today: s1.today }, '列表里第一个人的资金与他的详情资金汇总不一致');
  assert.deepEqual(page.byUser[u2.id], { lifetime: s2.lifetime, today: s2.today }, '列表里第二个人的资金与他的详情资金汇总不一致');
  assert.equal(page.byUser[u2.id].lifetime.vipRewardCents, CENTS(2), '前置断言:第二个人的礼金不是 2 —— 夹具没造出区分度');
  assert.notEqual(page.byUser[u.id].lifetime.vipRewardCents, page.byUser[u2.id].lifetime.vipRewardCents, '两个人的礼金一样 —— 串了');
  for (const [k, v] of Object.entries(page.byUser[u3.id].lifetime)) {
    assert.equal(v, 0n, `没有流水的人 ${k} 不是 0`);
  }
  const cross = await memberFundsByUser(tenant, [other.id]);
  assert.equal(cross.byUser[other.id].lifetime.vipRewardCents, 0n, '拿本租户算出了别的租户的会员的钱');
  ok('④ 列表一批人一次取 = 各自的详情资金汇总;人与人不串;无流水全 0;别的租户算不到');

  // ── ③ 会员账变 ──────────────────────────────────────────────────────────
  const all = await listMemberLedger({ tenantId: t.id, tzOffsetMin: tenantTzOffsetMin(tenant), userId: u.id, pageSize: '100' });
  assert.ok(all.rows.length >= 8, `前置断言:账变行太少(${all.rows.length}),夹具没造出来`);
  for (const r of all.rows) {
    assert.equal(r.balanceBeforeCents + r.amountCents, r.balanceAfterCents, `账变 ${r.id}:变动前 + 变动金额 ≠ 变动后`);
  }
  const acc = await prisma.account.findFirstOrThrow({ where: { tenantId: t.id, userId: u.id, type: 'USER', currency: 'USD' } });
  assert.equal(all.rows[0].balanceAfterCents, acc.balance, '最新一行的变动后余额不等于当前余额');
  ok('③ 每行 变动前 + 变动金额 = 变动后;最新一行 = 当前余额');

  const wdOnly = await listMemberLedger({ tenantId: t.id, tzOffsetMin: tenantTzOffsetMin(tenant), userId: u.id, category: 'withdraw', pageSize: '100' });
  assert.equal(wdOnly.rows.length, 2, '按「提现」筛选没筛出那两笔');
  for (const r of wdOnly.rows) {
    const same = all.rows.find((x) => x.id === r.id);
    assert.ok(same, '筛出来的行不在全量里');
    assert.equal(r.balanceAfterCents, same.balanceAfterCents, '筛选之后变动后余额变了 —— 窗口函数被筛选截断');
  }
  assert.deepEqual(wdOnly.rows.map((r) => r.status).sort(), ['COMPLETED', 'PENDING'], '提现行的状态不是提现单状态');
  const rebateRow = all.rows.find((r) => r.kind === '返水领取');
  assert.ok(rebateRow && rebateRow.amountCents === CENTS(25), '返水领取那一行没有出现在账变里');
  const seed = all.rows.find((r) => r.note === 'E2E 起始资金');
  assert.ok(seed, '人工调整的原因没进「备注」');
  ok('③ 按类型筛之后余额不变;提现状态、返水领取、调整原因都在');

  const exp = await exportMemberLedger({ tenantId: t.id, tzOffsetMin: tenantTzOffsetMin(tenant), userId: u.id });
  assert.equal(exp.rows.length, all.total, '导出行数不等于筛选总数');
  ok('③ 导出 = 当前筛选的全部行');

  // ── 隔离 ────────────────────────────────────────────────────────────────
  assert.equal(await memberOfTenant(t2.id, u.id), null, '换个租户也查到了这个会员');
  await assert.rejects(
    () => listMemberLedger({ tenantId: t2.id, tzOffsetMin: 480, userId: u.id }),
    (e: unknown) => e instanceof MemberNotFoundError,
    '别的租户拿到了这个会员的账变',
  );
  ok('隔离:别的租户查不到这个会员,也拿不到他的账变');
}

async function main() {
  // 充值那段用 `createDepositOrder` 造法币单;模拟法币通道默认关,显式打开。
  process.env.ENABLE_MOCK_FIAT = '1';
  try {
    await run();
  } finally {
    const leftovers: string[] = [];
    for (const id of created) {
      try { await cleanup(id); } catch (e) { leftovers.push(`${id}: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`); }
    }
    if (leftovers.length) console.error(`  ⚠️ 夹具没清干净:\n    ${leftovers.join('\n    ')}`);
  }
  console.log(`✅ 会员资金视图 E2E 通过(${passed} 组断言)`);
}

main()
  .catch((e) => { console.error('❌ 会员资金视图 E2E 失败:', e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
