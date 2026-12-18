// 营销小游戏(幸运转盘 · 猜单双)E2E(betting_test 专用;2026-09-19,PRD `docs/prd/2026-09-19-minigames-wheel-chohan.md`)。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-minigames.ts
//   (回归聚合器 `npm run test:rewards` 的服务层阶段会自动跑;直调领域函数,不起实例。)
//
// ── 守的是什么 ──────────────────────────────────────────────────────────────
// ① 开关默认关:关着下注被拒、账本零分录;开了才收钱;
// ② 转盘三档 × 1/10/50 抽、猜单双押单 / 双:余额变化逐分 = 派彩 − 注额,派彩 = 结果算出来的数,
//    一次请求恰好一笔下注分录 + (有派彩时)一笔派彩分录,带注单号与 `metadata.minigame`;
// ③ **不计营销**(PO 定):局不进 `GameRound`、不发 `bet.settled`、不推进打码、不加 VIP 经验 ——
//    打码 / 返水 / 返佣 / 返现 / 活动提现门槛 / 营销补漏全都是扫那张表或那个事件的,这里各断一条;
// ④ 闸:单笔上限、账户冻结、租户停用、筹码不合法;
// ⑤ 可证明公平:轮换后揭示的种子对得上承诺,每一局按落库种子复算与记录逐项相同;
// ⑥ 后台读侧:按天汇总 = 账本小游戏分录之和,逐局列表按注单号查得到;经营报表计入小游戏;
//    跨租户看不到。
//
// ── 夹具 ────────────────────────────────────────────────────────────────────
// 自建两个租户(主 + 跨租户对照),`trackTenant` 登记,正常跑完与异常出口都由 `runE2E` 清。
// 不调任何全库扫描的函数(营销补漏、批投递)—— 共享库上会碰到别人的数据(L-141)。

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { hashServerSeed, floatStream } from '../src/lib/provablyFair';
import { updateTenantConfig } from '../src/lib/tenant';
import { invalidateGameLimits } from '../src/lib/gameLimits';
import { rotateSeed } from '../src/games/seed';
import { playMinigame, MinigameError } from '../src/games/minigames/engine';
import { drawWheel, wheelStakeCents, WHEEL_TIER_IDS, wheelParamsSchema } from '../src/games/minigames/luckywheel';
import { rollChohan, chohanParamsSchema } from '../src/games/minigames/chohan';
import { minigameStats, listMinigameRounds } from '../src/lib/minigameAdmin';
import { adminReports } from '../src/lib/adminReports';
import { runE2E, trackTenant, onCleanup } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

assertTestDb();

const TAG = `mg${Date.now().toString(36)}`;
const FUND = 1_000_000n; // $10,000

let passed = 0;
const ok = (m: string) => { console.log('  ✓', m); passed++; };

async function balanceOf(tenantId: string, userId: string): Promise<bigint> {
  const a = await prisma.account.findFirst({ where: { tenantId, userId, type: 'USER', currency: 'USD' } });
  return a?.balance ?? 0n;
}

async function makeTenant(label: string) {
  const t = await prisma.tenant.create({ data: { slug: `mg-e2e-${label}-${TAG}`, name: `小游戏 E2E ${label}`, config: {} } });
  trackTenant(t.id);
  return t;
}

async function makePlayer(tenantId: string, name: string) {
  const u = await prisma.user.create({ data: { tenantId, username: `${name}-${TAG}`, passwordHash: 'x'.repeat(60) } });
  onCleanup(`种子行 ${u.username}`, async () => { await prisma.seedState.deleteMany({ where: { userId: u.id } }); });
  await prisma.$transaction(async (tx) => {
    const acc = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId: u.id });
    const ext = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, {
      repeatable: 'e2e-minigames 测试夹具:每次跑都是新租户新玩家,入金只此一笔',
      tenantId, type: 'DEPOSIT', reference: `seed:${u.id}`,
      postings: [{ account: ext, amount: -FUND }, { account: acc, amount: FUND }],
    });
  });
  return u;
}

async function expectReject(p: Promise<unknown>, re: RegExp, label: string) {
  await assert.rejects(p, (e: unknown) => {
    assert.ok(e instanceof MinigameError, `${label}:应抛 MinigameError,实际 ${e instanceof Error ? e.constructor.name : typeof e}`);
    assert.match((e as Error).message, re, `${label}:拒绝原因不对`);
    return true;
  }, `${label}:应被拒绝却成功了`);
}

async function main() {
  const t = await makeTenant('a');
  const other = await makeTenant('b');
  const u = await makePlayer(t.id, 'mga');
  const tenantNow = () => prisma.tenant.findUniqueOrThrow({ where: { id: t.id } });

  // ① 开关默认关
  const journalsBefore = await prisma.journalEntry.count({ where: { tenantId: t.id, type: { in: ['BET', 'PAYOUT'] } } });
  await expectReject(playMinigame({ tenant: await tenantNow(), userId: u.id, input: { game: 'luckywheel', params: { tier: 'silver', times: 1 } } }), /未开放/, '转盘默认关');
  await expectReject(playMinigame({ tenant: await tenantNow(), userId: u.id, input: { game: 'chohan', params: { side: 'even' }, stakeCents: 100n } }), /未开放/, '猜单双默认关');
  assert.equal(await prisma.journalEntry.count({ where: { tenantId: t.id, type: { in: ['BET', 'PAYOUT'] } } }), journalsBefore, '关着却记了账');
  assert.equal(await prisma.miniGameRound.count({ where: { tenantId: t.id } }), 0);
  ok('开关未配 = 关:两款都拒绝,账本零分录、零局');

  await updateTenantConfig(t.id, (cfg) => { cfg.minigames = { luckywheel: true, chohan: true }; });

  // ② 转盘:三档 × 1/10/50
  let plays = 0;
  let payouts = 0;
  for (const tier of WHEEL_TIER_IDS) {
    for (const times of [1, 10, 50] as const) {
      const before = await balanceOf(t.id, u.id);
      const r = await playMinigame({ tenant: await tenantNow(), userId: u.id, input: { game: 'luckywheel', params: { tier, times } } });
      plays++;
      if (r.payoutCents > 0n) payouts++;
      const after = await balanceOf(t.id, u.id);
      const stake = wheelStakeCents({ tier, times });
      assert.equal(r.stakeCents, stake, `${tier}×${times}:注额不对`);
      assert.equal(after - before, r.payoutCents - stake, `${tier}×${times}:余额变化 ≠ 派彩 − 注额`);
      assert.equal(r.balanceAfter, after);
      const draws = (r.result as { draws: Array<{ prizeCents: string }> }).draws;
      assert.equal(draws.length, times);
      assert.ok(draws.every((d) => BigInt(d.prizeCents) > 0n), '有一抽没奖');
      assert.equal(draws.reduce((a, d) => a + BigInt(d.prizeCents), 0n), r.payoutCents, '派彩 ≠ 各抽奖额之和');
      assert.match(r.roundNo, /^\d{16}$/);
    }
  }
  ok(`转盘三档 × 1/10/50 抽共 ${plays} 注:余额逐分正确、每抽有奖、派彩 = 各抽之和、都有注单号`);

  // ③ 猜单双:押双 / 押单,直到各见过一次中与不中
  const seen = { win: 0, lose: 0 };
  for (let i = 0; i < 60 && (seen.win < 2 || seen.lose < 2); i++) {
    const side = i % 2 === 0 ? 'even' : 'odd';
    const before = await balanceOf(t.id, u.id);
    const r = await playMinigame({ tenant: await tenantNow(), userId: u.id, input: { game: 'chohan', params: { side }, stakeCents: 1000n } });
    plays++;
    const res = r.result as { dice: [number, number]; sum: number; parity: string; win: boolean };
    assert.equal(res.sum, res.dice[0] + res.dice[1]);
    assert.equal(res.win, res.parity === side);
    assert.equal(r.payoutCents, res.win ? 1950n : 0n, '猜单双派彩不是 1.95 倍 / 输了却有派彩');
    if (r.payoutCents > 0n) payouts++;
    assert.equal(await balanceOf(t.id, u.id) - before, r.payoutCents - 1000n);
    if (res.win) seen.win++; else seen.lose++;
  }
  assert.ok(seen.win >= 1 && seen.lose >= 1, '60 局里没见到中与不中两种结果 —— 随机数有问题');
  await expectReject(playMinigame({ tenant: await tenantNow(), userId: u.id, input: { game: 'chohan', params: { side: 'odd' }, stakeCents: 200n } }), /筹码/, '猜单双 $2 筹码');
  ok(`猜单双:中 ${seen.win} 次 / 不中 ${seen.lose} 次,中 = 注额 × 1.95、不中 = 0,余额逐分正确;非五档筹码被拒`);

  // 账本:一次请求一笔下注 + 有派彩一笔派彩;带 minigame 标记与注单号;缓存余额 == 分录求和
  const bets = await prisma.journalEntry.findMany({ where: { tenantId: t.id, type: 'BET' } });
  const pays = await prisma.journalEntry.count({ where: { tenantId: t.id, type: 'PAYOUT' } });
  assert.equal(bets.length, plays, `下注分录 ${bets.length} ≠ 下注 ${plays} 次`);
  assert.equal(pays, payouts, `派彩分录 ${pays} ≠ 有派彩的 ${payouts} 次`);
  for (const j of bets) {
    const md = j.metadata as { minigame?: boolean; game?: string; nonce?: number };
    assert.equal(md.minigame, true, '小游戏分录没带 minigame 标记 —— 画像价值侧排除不了它');
    assert.ok(md.game === 'luckywheel' || md.game === 'chohan');
    assert.equal(typeof md.nonce, 'number');
    assert.match(j.reference ?? '', /^\d{16}$/, '分录 reference 不是注单号');
  }
  const acc = await prisma.account.findFirstOrThrow({ where: { tenantId: t.id, userId: u.id, type: 'USER', currency: 'USD' } });
  const sum = await prisma.posting.aggregate({ where: { accountId: acc.id }, _sum: { amount: true } });
  assert.equal(acc.balance, sum._sum.amount ?? 0n, '缓存余额 ≠ 分录求和');
  const nos = await prisma.roundNo.count({ where: { tenantId: t.id, source: 'MINIGAME' } });
  assert.equal(nos, plays, '注单号个数 ≠ 局数');
  ok(`账本:${plays} 笔下注、${payouts} 笔派彩,全部带 minigame 标记与注单号;缓存余额 == 分录求和;MINIGAME 注单号 ${nos} 个`);

  // ④ 不计营销:各断一条(每条对应一类读方)
  assert.equal(await prisma.gameRound.count({ where: { tenantId: t.id } }), 0, '小游戏写进了 GameRound —— 返水 / 返佣 / 返现 / 活动门槛 / 营销补漏都会把它算进去');
  ok('不计营销 · 局没有进 GameRound(返水日结 / 推广日结 / 亏损返现 / 活动提现门槛 / 营销补漏的数据源)');
  assert.equal(await prisma.analyticsEvent.count({ where: { tenantId: t.id, type: 'bet.settled' } }), 0, '发了 bet.settled —— 营销活动与实时返水会接住它');
  assert.equal(await prisma.eventDispatch.count({ where: { tenantId: t.id } }), 0, '有投递行 —— 营销订阅者会处理小游戏');
  ok('不计营销 · 没有 bet.settled 事件、没有投递行(营销活动 / 实时返水)');
  assert.equal(await prisma.wagerEntry.count({ where: { tenantId: t.id } }), 0, '推进了打码');
  ok('不计营销 · 没有打码流水(WagerEntry)');
  const uNow = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
  assert.equal(uNow.vipXp, 0n, 'VIP 经验涨了');
  assert.equal(uNow.wageredPoints, 0n, 'wageredPoints 涨了');
  ok('不计营销 · VIP 经验与累计流水都没动');

  // ⑤ 闸:单笔上限 · 冻结 · 租户停用
  await updateTenantConfig(t.id, (cfg) => { cfg.gameLimits = { maxBetCents: '3000', maxPayoutCents: '0' }; });
  invalidateGameLimits(t.id);
  await expectReject(playMinigame({ tenant: await tenantNow(), userId: u.id, input: { game: 'luckywheel', params: { tier: 'star', times: 1 } } }), /单笔投注不超过/, '星耀单抽 $40 > 上限 $30');
  await updateTenantConfig(t.id, (cfg) => { delete cfg.gameLimits; });
  invalidateGameLimits(t.id);
  ok('单笔上限:调到 $30 后星耀单抽($40)被拒,原因可读');

  await prisma.user.update({ where: { id: u.id }, data: { status: 'SUSPENDED' } });
  await expectReject(playMinigame({ tenant: await tenantNow(), userId: u.id, input: { game: 'chohan', params: { side: 'even' }, stakeCents: 100n } }), /./, '账户冻结');
  await prisma.user.update({ where: { id: u.id }, data: { status: 'ACTIVE' } });
  await prisma.tenant.update({ where: { id: t.id }, data: { status: 'SUSPENDED' } });
  await expectReject(playMinigame({ tenant: await tenantNow(), userId: u.id, input: { game: 'chohan', params: { side: 'even' }, stakeCents: 100n } }), /停止运营/, '租户停用');
  await prisma.tenant.update({ where: { id: t.id }, data: { status: 'ACTIVE' } });
  assert.equal(await prisma.miniGameRound.count({ where: { tenantId: t.id } }), plays, '被拒的下注留下了局');
  ok('账户冻结、租户停用都被拒,被拒的不留局');

  // ⑥ 可证明公平:轮换揭示 → 每一局按落库种子复算
  const rounds = await prisma.miniGameRound.findMany({ where: { tenantId: t.id, userId: u.id } });
  const seedHash = rounds[0].serverSeedHash;
  const rot = await rotateSeed(u.id);
  assert.equal(hashServerSeed(rot.revealed.serverSeed), seedHash, '揭示的种子对不上承诺');
  for (const r of rounds) {
    assert.equal(hashServerSeed(r.serverSeed), r.serverSeedHash);
    const params = r.params as Record<string, unknown>;
    if (r.game === 'luckywheel') {
      const p = wheelParamsSchema.parse({ tier: params.tier, times: params.times });
      const re = drawWheel(floatStream(r.serverSeed, r.clientSeed, r.nonce, p.times), p, Number(params.paytableVersion));
      assert.deepEqual(re.result, r.result, `局 ${r.id} 复算不一致`);
      assert.equal(re.payoutCents, r.payoutAmount);
    } else {
      const p = chohanParamsSchema.parse({ side: params.side });
      const re = rollChohan(floatStream(r.serverSeed, r.clientSeed, r.nonce, 2), p, r.betAmount, Number(params.paytableVersion));
      assert.deepEqual(re.result, r.result, `局 ${r.id} 复算不一致`);
      assert.equal(re.payoutCents, r.payoutAmount);
    }
  }
  const keys = new Set(rounds.map((r) => `${r.serverSeedHash}:${r.nonce}`));
  assert.equal(keys.size, rounds.length, '同一颗种子下 nonce 重复');
  // 轮换后回到玩过的游戏还能下注(幂等键带种子哈希)
  await playMinigame({ tenant: await tenantNow(), userId: u.id, input: { game: 'luckywheel', params: { tier: 'silver', times: 1 } } });
  plays++;
  ok(`可证明公平:${rounds.length} 局全部按落库种子复算一致;轮换后同一款游戏照常下注`);

  // ⑦ 后台读侧 + 经营报表 + 隔离
  const stats = await minigameStats({ tenantId: t.id, days: 7, tzOffsetMin: 480 });
  const statBet = stats.totals.reduce((a, r) => a + BigInt(r.bet), 0n);
  const statPay = stats.totals.reduce((a, r) => a + BigInt(r.payout), 0n);
  const ledgerBet = await prisma.posting.aggregate({ where: { accountId: acc.id, journalEntry: { type: 'BET' } }, _sum: { amount: true } });
  const ledgerPay = await prisma.posting.aggregate({ where: { accountId: acc.id, journalEntry: { type: 'PAYOUT' } }, _sum: { amount: true } });
  assert.equal(statBet, -(ledgerBet._sum.amount ?? 0n), '后台汇总的投注 ≠ 账本下注分录之和');
  assert.equal(statPay, ledgerPay._sum.amount ?? 0n, '后台汇总的派彩 ≠ 账本派彩分录之和');
  assert.equal(stats.totals.reduce((a, r) => a + r.rounds, 0), plays);
  const one = await prisma.roundNo.findFirstOrThrow({ where: { tenantId: t.id, source: 'MINIGAME' } });
  const found = await listMinigameRounds({ tenantId: t.id, page: 1, pageSize: 20, q: one.no });
  assert.equal(found.total, 1);
  assert.equal(found.items[0].id, one.anchorKey);
  const byUser = await listMinigameRounds({ tenantId: t.id, page: 1, pageSize: 20, q: u.username });
  assert.equal(byUser.total, plays);
  ok('后台:按天汇总的投注 / 派彩 = 账本分录之和;按注单号、按玩家账号都查得到');

  const rep = await adminReports({ tenantFilter: { tenantId: t.id }, rangeDays: 7 });
  assert.equal(rep.summary.bets, plays, '经营报表的注数没计入小游戏');
  assert.ok(rep.topGames.some((g) => g.game.includes('小游戏')), '经营报表游戏排行里没有小游戏');
  ok('经营报表:注数计入小游戏,游戏排行里有小游戏项');

  const otherStats = await minigameStats({ tenantId: other.id, days: 7, tzOffsetMin: 480 });
  const otherList = await listMinigameRounds({ tenantId: other.id, page: 1, pageSize: 20, q: one.no });
  assert.equal(otherStats.daily.length, 0, '跨租户看到了别家的小游戏数据');
  assert.equal(otherList.total, 0, '跨租户按注单号查到了别家的局');
  ok('隔离:对照租户的汇总为空,拿主租户的注单号也查不到');

  console.log(`✅ 营销小游戏 E2E 通过(${passed} 组断言)`);
}

runE2E(main, '营销小游戏 E2E');
