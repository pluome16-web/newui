// 种子轮换之后还能不能下注 E2E(betting_test 专用;2026-09-11,战役「注单编号与状态」T07 途中查出的存量缺陷)。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-seed-rotate.ts
//   (回归聚合器 `npm run test:rewards` 的服务层阶段会自动跑;直调领域函数,不起实例。)
//
// ── 守的是什么 ──────────────────────────────────────────────────────────────
// `rotateSeed` 把 nonce 清零,而自研下注的记账幂等键曾是 `bet:{游戏}:{玩家}:{nonce}` ——
// 轮换后在**同一款游戏**上的下一注,会撞上轮换前那一局留下的同名键(`JournalEntry`
// 的 `@@unique([tenantId, idempotencyKey])`),整个下注事务回滚,玩家看到 HTTP 500
// 「服务器错误,请稍后重试」,并且**之后每一个与轮换前历史重号的 nonce 都会失败**。
// 一分钱没动(事务整体回滚),所以账本全对、零告警 —— 只有玩家自己知道「轮换完就玩不了了」。
//
// 源码守卫看不见它:键的字符串、轮换的清零、唯一约束各自都写得对,错在三者叠在一起,
// 而且只在「轮换过 + 回到玩过的游戏」这个时序下才出现。所以必须真库 + 真时序。
//
// 断言刻意**不绑定键的格式与 nonce 的取值** —— 修法由 PO 在几个方案里选,选哪个这里都该绿:
//   · 轮换后同一款游戏连下两注都成功,且每一注的扣款 / 派彩与返回的结果逐分一致;
//   · 每一注恰好一条下注分录、赢的注恰好一条派彩分录(不多记、不漏记);
//   · 玩家账户缓存余额 == 该账户全部分录求和(账本自洽);
//   · 每一局都能按落库的 (serverSeed, clientSeed, nonce) 公开复算出同一结果,
//     且同一颗服务器种子下 nonce 不重复(可证明公平的前提);
//   · 轮换揭示的旧种子能对上轮换前那几局的承诺哈希。
//
// ── 夹具 ────────────────────────────────────────────────────────────────────
// 自建一个租户 + 一个玩家,跑完删掉 —— 收尾挂在「跑完」上,不挂在「跑绿」上。

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { hashServerSeed } from '../src/lib/provablyFair';
import { playGame } from '../src/games/engine';
import { rotateSeed } from '../src/games/seed';
import { getGameDef } from '../src/games/registry';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const TAG = `sr${Date.now().toString(36)}`;
const BET = 100n; // $1.00
const DICE = { target: 50, direction: 'over' } as const;

let passed = 0;
const ok = (m: string) => { console.log('  ✓', m); passed++; };

async function balanceOf(tenantId: string, userId: string): Promise<bigint> {
  const a = await prisma.account.findFirst({ where: { tenantId, userId, type: 'USER', currency: 'USD' } });
  return a?.balance ?? 0n;
}

async function cleanup(tenantId: string) {
  const users = (await prisma.user.findMany({ where: { tenantId }, select: { id: true } })).map((u) => u.id);
  await prisma.roundNo.deleteMany({ where: { tenantId } });
  await prisma.gameRound.deleteMany({ where: { tenantId } });
  await prisma.seedState.deleteMany({ where: { userId: { in: users } } });
  await prisma.rebateAccrualLog.deleteMany({ where: { tenantId } });
  await prisma.rebateSettlement.deleteMany({ where: { tenantId } });
  await prisma.referralEarning.deleteMany({ where: { tenantId } });
  await prisma.rewardGrant.deleteMany({ where: { tenantId } });
  await prisma.eventDispatch.deleteMany({ where: { tenantId } });
  await prisma.analyticsEvent.deleteMany({ where: { tenantId } });
  await prisma.riskFlag.deleteMany({ where: { tenantId } });
  await prisma.notification.deleteMany({ where: { tenantId } });
  await prisma.auditLog.deleteMany({ where: { tenantId } });
  await prisma.posting.deleteMany({ where: { journalEntry: { tenantId } } });
  await prisma.journalEntry.deleteMany({ where: { tenantId } });
  await prisma.account.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

async function run(tenantId: string) {
  const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
  const u = await prisma.user.create({ data: { tenantId, username: `rot-${TAG}`, passwordHash: 'x'.repeat(60) } });
  await prisma.$transaction(async (tx) => {
    const acc = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId: u.id });
    const ext = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, {
      repeatable: 'e2e-seed-rotate 测试夹具:每次跑都是新租户新玩家,入金只此一笔',
      tenantId, type: 'DEPOSIT', reference: `seed:${u.id}`,
      postings: [{ account: ext, amount: -10_000n }, { account: acc, amount: 10_000n }],
    });
  });

  let plays = 0;
  let wins = 0;
  /** 下一注,并逐分核对:余额变化 == −注额 + 派彩,且派彩 == 本局结果算出来的那个数。 */
  async function play(gameCode: string, params: Record<string, unknown>, label: string) {
    const before = await balanceOf(tenantId, u.id);
    let r: Awaited<ReturnType<typeof playGame>>;
    try {
      r = await playGame({ gameCode, userId: u.id, tenantId, currency: 'USD', betAmount: BET, params, tenant });
    } catch (e) {
      const code = (e as { code?: string }).code;
      const target = JSON.stringify((e as { meta?: { target?: unknown } }).meta?.target ?? null);
      assert.fail(`${label}:下注失败(${code ?? (e instanceof Error ? e.constructor.name : typeof e)}`
        + `${code === 'P2002' ? ` · 唯一约束 ${target} —— 轮换后的 nonce 撞上了轮换前同一款游戏的记账幂等键` : ''})`
        + ` —— ${e instanceof Error ? e.message.split('\n').slice(-1)[0] : String(e)}`);
    }
    plays++;
    if (r.payout > 0n) wins++;
    const after = await balanceOf(tenantId, u.id);
    assert.equal(after - before, r.payout - BET, `${label}:余额变化 ${after - before} ≠ 派彩 ${r.payout} − 注额 ${BET}`);
    assert.equal(r.balanceAfter, after, `${label}:返回的余额与账户余额不一致`);
    const scaled = BigInt(Math.round(r.outcome.multiplier * 10000));
    assert.equal(r.payout, r.outcome.win ? (BET * scaled) / 10000n : 0n, `${label}:派彩与本局结果算出来的不一致`);
    return r;
  }

  // ① 轮换前:dice 连下两注(nonce 1、2)
  const pre1 = await play('dice', DICE, '轮换前第 1 注');
  const pre2 = await play('dice', DICE, '轮换前第 2 注');
  assert.equal(pre1.round.serverSeedHash, pre2.round.serverSeedHash, '夹具前提:轮换前两注应在同一颗种子下');
  ok('轮换前:dice 两注正常结算');

  // ② 轮换:揭示的旧种子必须对上轮换前两局的承诺
  const rot1 = await rotateSeed(u.id);
  assert.equal(hashServerSeed(rot1.revealed.serverSeed), pre1.round.serverSeedHash, '揭示的旧种子对不上轮换前的承诺哈希');
  assert.notEqual(rot1.next.serverSeedHash, pre1.round.serverSeedHash, '轮换后承诺哈希没变');
  ok('轮换:揭示的旧种子能对上轮换前两局的承诺,新承诺已换');

  // ③ 轮换后:回到**同一款游戏** dice 连下两注 —— 这就是缺陷现场
  const post1 = await play('dice', DICE, '轮换后 dice 第 1 注');
  const post2 = await play('dice', DICE, '轮换后 dice 第 2 注');
  assert.equal(post1.round.serverSeedHash, rot1.next.serverSeedHash, '轮换后第 1 注没有用新承诺的种子');
  assert.equal(post2.round.serverSeedHash, rot1.next.serverSeedHash, '轮换后第 2 注没有用新承诺的种子');
  ok('轮换后:同一款游戏 dice 连下两注都成功,扣款 / 派彩逐分正确,且用的是新种子');

  // ④ 再轮换一次、再回到 dice —— 第二次轮换不许重新引入同一个问题
  const rot2 = await rotateSeed(u.id, `client-${TAG}`);
  const post3 = await play('dice', DICE, '第二次轮换后 dice 第 1 注');
  assert.equal(post3.round.serverSeedHash, rot2.next.serverSeedHash);
  assert.equal(post3.round.clientSeed, `client-${TAG}`, '玩家换的客户端种子没有生效');
  ok('第二次轮换(换了客户端种子)后,dice 仍能正常下注');

  // ⑤ 账本:每注恰好一条下注分录、赢的注恰好一条派彩分录;缓存余额 == 分录求和
  const betEntries = await prisma.journalEntry.count({ where: { tenantId, type: 'BET' } });
  const payoutEntries = await prisma.journalEntry.count({ where: { tenantId, type: 'PAYOUT' } });
  assert.equal(betEntries, plays, `下注分录 ${betEntries} 条 ≠ 下注 ${plays} 注`);
  assert.equal(payoutEntries, wins, `派彩分录 ${payoutEntries} 条 ≠ 赢了 ${wins} 注`);
  const acc = await prisma.account.findFirstOrThrow({ where: { tenantId, userId: u.id, type: 'USER', currency: 'USD' } });
  const sum = await prisma.posting.aggregate({ where: { accountId: acc.id }, _sum: { amount: true } });
  assert.equal(acc.balance, sum._sum.amount ?? 0n, '玩家账户缓存余额 ≠ 分录求和');
  assert.equal(acc.balance, 10_000n - BET * BigInt(plays) + (await prisma.gameRound.aggregate({
    where: { tenantId, userId: u.id }, _sum: { payoutAmount: true },
  }))._sum.payoutAmount!, '余额 ≠ 入金 − 全部注额 + 全部派彩');
  ok(`账本:${plays} 注 ${plays} 条下注分录、${wins} 条派彩分录,缓存余额 == 分录求和 == 入金 − 注额 + 派彩`);

  // ⑥ 可证明公平:每一局都能按落库的种子与 nonce 公开复算;同一颗服务器种子下 nonce 不重复
  const rounds = await prisma.gameRound.findMany({ where: { tenantId, userId: u.id }, orderBy: { createdAt: 'asc' } });
  assert.equal(rounds.length, plays);
  const seen = new Set<string>();
  for (const g of rounds) {
    const def = getGameDef(g.game)!;
    assert.equal(hashServerSeed(g.serverSeed), g.serverSeedHash, `局 ${g.id}:服务器种子对不上承诺哈希`);
    const replay = def.play({ serverSeed: g.serverSeed, clientSeed: g.clientSeed, nonce: g.nonce, params: g.params as Record<string, unknown>, houseEdgeBps: def.edgeBps });
    const stored = g.result as { win: boolean; multiplier: number };
    assert.equal(replay.win, stored.win, `局 ${g.id}:按落库种子复算的输赢与落库结果不一致`);
    assert.equal(replay.multiplier, stored.multiplier, `局 ${g.id}:复算倍数不一致`);
    const k = `${g.serverSeedHash}:${g.nonce}`;
    assert.ok(!seen.has(k), `同一颗服务器种子下 nonce ${g.nonce} 出现两次 —— 两局会是同一个随机数`);
    seen.add(k);
  }
  ok(`可证明公平:${rounds.length} 局全部可按落库种子复算,同一颗种子下 nonce 不重复`);
}

async function main() {
  const t = await prisma.tenant.create({ data: { slug: `seed-rotate-e2e-${TAG}`, name: '种子轮换 E2E', config: {} } });
  try {
    await run(t.id);
  } finally {
    try { await cleanup(t.id); } catch (e) { console.error(`  ⚠️ 夹具没清干净:${t.id}: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`); }
  }
  console.log(`✅ 种子轮换后下注 E2E 通过(${passed} 组断言)`);
}

main()
  .catch((e) => { console.error('❌ 种子轮换后下注 E2E 失败:', e instanceof Error ? e.message : e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
