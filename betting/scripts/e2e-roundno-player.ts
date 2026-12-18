// 玩家端露出注单号 E2E(betting_test 专用;战役「注单编号与状态」T07,PRD §3.5 · D-131 / D-134 / D-135)。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-roundno-player.ts
//   (回归聚合器 `npm run test:rewards` 的服务层阶段会自动跑;不起实例 —— 直调领域函数 +
//    钱包流水接口用的那两步 `getUserLedgerHistory` → `resolveWalletRefs`。HTTP 那一层与页面在实机里看。)
//
// ── 为什么新建一个而不是扩 e2e-round-no ─────────────────────────────────────
// 那一份钉的是**发号**(12 个写入点各自表态);这一份钉的是**露出**:号从引擎带到下注接口、
// 自研记账的 reference 就是号、钱包流水每一种行各自解析出正确的号。两者的夹具形状完全不同
// (这里要充值单、提现单、开奖结算、作废整期),并在一个文件里会让任何一边的红都指错方向。
//
// ── 夹具 ────────────────────────────────────────────────────────────────────
// 自建两个租户(第二个只用来验租户隔离),跑完删掉 —— 挂在「跑完」上,不挂在「跑绿」上。
// cryptogame 的 `ProviderIntegration` 是平台级单例:进门拍快照、`finally` 原样放回(同 e2e-round-no)。

import assert from 'node:assert/strict';
import type { Prisma } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal, getUserLedgerHistory } from '../src/lib/ledger';
import { playGame, GameError } from '../src/games/engine';
import { cgBet, cgWin } from '../src/integrations/cryptogame/wallet';
import {
  saveLotteryConfig, createDraw, publishDraw, placeBets, cancelBet, closeDrawNow, enterDraw, reviewDraw, voidDraw, runLotteryTick,
} from '../src/lib/lottery';
import { lotteryDayOf, demoYearMappings } from '../src/lib/lotteryConfig';
import { createDepositOrder, creditFiatDeposit } from '../src/lib/deposits';
import { requestWithdrawal } from '../src/lib/withdrawals';
import { _setRoundNoDepsForTest } from '../src/lib/roundNo';
import { isValidRoundNo, formatRoundNo } from '../src/lib/roundNoSpec';
import { newRoundNo } from '../src/lib/roundNoGen';
import { siteDate } from '../src/lib/siteTime';
import { providerRoundKey } from '../src/lib/providerCapabilities';
import { resolveWalletRefs, type WalletRef, type WalletRefDb } from '../src/lib/walletRoundNo';
import { cgCode, CRYPTOGAME_PROVIDER } from '../src/lib/providerGames';
import { snapshotIntegrationRow, restoreIntegrationRow, configureIntegration } from './providerIntegrationFixture';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const TAG = `rp${Date.now().toString(36)}`;
const CG_EXT = 'e2erp_cg';
const CG_GAME = cgCode(CG_EXT);

let passed = 0;
const ok = (m: string) => { console.log('  ✓', m); passed++; };
const CENTS = (d: number) => BigInt(Math.round(d * 100));
const created: string[] = [];

// ── 夹具 ────────────────────────────────────────────────────────────────────

async function fund(tenantId: string, userId: string, dollars: number) {
  await prisma.$transaction(async (tx) => {
    const u = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId });
    const ext = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, {
      repeatable: 'e2e-roundno-player 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
      tenantId, type: 'ADJUSTMENT', reference: `seed:${TAG}`,
      metadata: { reason: 'admin_adjust' },
      postings: [{ account: ext, amount: -CENTS(dollars) }, { account: u, amount: CENTS(dollars) }],
    });
  });
}

async function balanceOf(tenantId: string, userId: string): Promise<bigint> {
  const a = await prisma.account.findFirst({ where: { tenantId, userId, type: 'USER', currency: 'USD' } });
  return a?.balance ?? 0n;
}

async function mkTenant(tag: string) {
  const t = await prisma.tenant.create({ data: { slug: `rp-e2e-${tag}-${TAG}`, name: `注单号露出 E2E ${tag}` } });
  created.push(t.id);
  await prisma.tenantGame.create({ data: { tenantId: t.id, gameCode: CG_GAME, allowed: true, published: true } });
  return t;
}

async function mkUser(tenantId: string, name: string, dollars: number) {
  const u = await prisma.user.create({ data: { tenantId, username: `${name}-${TAG}`, passwordHash: 'x'.repeat(60) } });
  await fund(tenantId, u.id, dollars);
  return u;
}

async function cleanup(tenantId: string) {
  const users = (await prisma.user.findMany({ where: { tenantId }, select: { id: true } })).map((u) => u.id);
  await prisma.roundNo.deleteMany({ where: { tenantId } });
  await prisma.lotteryBet.deleteMany({ where: { tenantId } });
  await prisma.lotteryDraw.deleteMany({ where: { tenantId } });
  await prisma.lotteryConfig.deleteMany({ where: { tenantId } });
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
  await prisma.providerGameToken.deleteMany({ where: { tenantId } });
  await prisma.tenantGame.deleteMany({ where: { tenantId } });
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

async function seedGame() {
  await prisma.providerGame.upsert({
    where: { provider_externalCode: { provider: CRYPTOGAME_PROVIDER, externalCode: CG_EXT } },
    update: { enabled: true, upstreamEnabled: true, disabledReason: null, disabledAt: null },
    create: { provider: CRYPTOGAME_PROVIDER, code: CG_GAME, externalCode: CG_EXT, name: 'E2E 注单号露出 cg', category: 'cryptoindex' },
  });
}

// ── 小工具 ──────────────────────────────────────────────────────────────────

/** 与钱包流水接口同一个组合:取一页 → 整页解析编号(`src/app/api/wallet/history/route.ts`)。 */
async function pageRefs(tenantId: string, userId: string, db: WalletRefDb = prisma, limit = 100) {
  const { items } = await getUserLedgerHistory(userId, tenantId, 'USD', { limit });
  const refs = await resolveWalletRefs(db, { tenantId, userId }, items);
  return { items, refs };
}

function refOfEntry(page: Awaited<ReturnType<typeof pageRefs>>, journalEntryId: string, what: string): WalletRef {
  const it = page.items.find((i) => i.journalEntryId === journalEntryId);
  assert.ok(it, `${what}:这一笔不在玩家的流水里(分录 ${journalEntryId})—— 夹具没造出来`);
  const r = page.refs.get(it.id);
  assert.ok(r, `${what}:流水行没有解析结果 —— 每一行都应该有一格`);
  return r;
}

async function mustNo(tenantId: string, source: 'INHOUSE' | 'PROVIDER' | 'LOTTERY', anchorKey: string, what: string) {
  const row = await prisma.roundNo.findUnique({ where: { tenantId_source_anchorKey: { tenantId, source, anchorKey } } });
  assert.ok(row && isValidRoundNo(row.no), `${what}:登记表里没有这一局的号`);
  return row.no;
}

const entryByKey = (tenantId: string, idempotencyKey: string) =>
  prisma.journalEntry.findUniqueOrThrow({ where: { tenantId_idempotencyKey: { tenantId, idempotencyKey } } });

/** 数一数一次解析对真库发了几次查询(规模 B4 的真库版)。 */
function countingDb() {
  let n = 0;
  const wrap = <K extends keyof WalletRefDb>(k: K) => ({
    findMany: (args: unknown) => { n++; return (prisma[k] as unknown as { findMany: (a: unknown) => unknown }).findMany(args); },
  });
  const db = {
    gameRound: wrap('gameRound'), providerTransaction: wrap('providerTransaction'),
    lotteryBet: wrap('lotteryBet'), lotteryDraw: wrap('lotteryDraw'), roundNo: wrap('roundNo'),
  } as unknown as WalletRefDb;
  return { db, count: () => n };
}

// ── 场景 ────────────────────────────────────────────────────────────────────

async function run() {
  await seedGame();
  const t = await mkTenant('a');
  const t2 = await mkTenant('b');
  const tenantRow = await prisma.tenant.findUniqueOrThrow({ where: { id: t.id } });
  const u = await mkUser(t.id, 'me', 1000);
  const other = await mkUser(t.id, 'other', 100);

  // ── B1 结算面板:下注接口带出的号 = 登记表里这一局的号 ───────────────────────
  // ── B2 新行 reference = 注单号;幂等键逐字不变 ─────────────────────────────
  // 用 limbo 目标 1.01(胜率约 98%)下到赢为止:要同时看到下注与派彩两行。
  let won: Awaited<ReturnType<typeof playGame>> | null = null;
  for (let i = 0; i < 20 && !won; i++) {
    const r = await playGame({
      gameCode: 'limbo', userId: u.id, tenantId: t.id, currency: 'USD',
      betAmount: CENTS(1), params: { target: 1.01 }, tenant: tenantRow,
    });
    if (r.outcome.win) won = r;
  }
  assert.ok(won, '前置断言:20 注 limbo ×1.01 一注都没赢,拿不到派彩行');
  {
    const { round, roundNo } = won;
    assert.ok(isValidRoundNo(roundNo), `B1 下注带出的不是合法的 16 位注单号:${roundNo}`);
    // 日期段按租户时区切那一条归 e2e-round-no ①,这里只钉「带出来的就是登记表里那一个」。
    assert.equal(roundNo, await mustNo(t.id, 'INHOUSE', round.id, 'B1'), 'B1 带出的号与登记表里这一局的号不一致');
    assert.match(formatRoundNo(roundNo), /^\d{6}-\d{10}$/, 'B1 展示形态带分隔符');
    ok('B1 下注带出注单号(16 位,等于登记表里这一局的号;展示带分隔符)');

    // 键形状 2026-09-11 改为「游戏 + 种子承诺 + nonce」(轮换种子后按玩家编的键会撞,见 e2e-seed-rotate)。
    const bet = await entryByKey(t.id, `bet:limbo:${round.serverSeedHash}:${round.nonce}`);
    const pay = await entryByKey(t.id, `payout:limbo:${round.serverSeedHash}:${round.nonce}`);
    assert.equal(bet.reference, roundNo, 'B2 下注分录的 reference 不是注单号');
    assert.equal(pay.reference, roundNo, 'B2 派彩分录的 reference 不是注单号');
    ok('B2 幂等键是 bet:/payout:{游戏}:{种子承诺}:{nonce},两行 reference 都是这一局的注单号');
  }

  // ── B2 发号失败 → 整局回滚、账本零变动、玩家看到「下注失败,请重试」─────────
  {
    const taken = won.roundNo; // 已被占用的号:每次都生成它 = 每次都撞
    const before = {
      bal: await balanceOf(t.id, u.id),
      entries: await prisma.journalEntry.count({ where: { tenantId: t.id } }),
      rounds: await prisma.gameRound.count({ where: { tenantId: t.id } }),
      nos: await prisma.roundNo.count({ where: { tenantId: t.id } }),
      nonce: (await prisma.seedState.findUniqueOrThrow({ where: { userId: u.id } })).nonce,
    };
    let alerts = 0;
    _setRoundNoDepsForTest({ gen: () => taken, alert: async () => { alerts++; } });
    try {
      await assert.rejects(
        playGame({ gameCode: 'dice', userId: u.id, tenantId: t.id, currency: 'USD', betAmount: CENTS(1), params: { target: 50, direction: 'over' }, tenant: tenantRow }),
        (e: unknown) => e instanceof GameError && e.message === '下注失败,请重试',
        'B2 发号失败没有翻译成玩家看得懂的「下注失败,请重试」',
      );
    } finally {
      _setRoundNoDepsForTest(null);
    }
    assert.equal(await balanceOf(t.id, u.id), before.bal, 'B2 发号失败后余额变了 —— 下注没有跟着回滚');
    assert.equal(await prisma.journalEntry.count({ where: { tenantId: t.id } }), before.entries, 'B2 发号失败后多了分录');
    assert.equal(await prisma.gameRound.count({ where: { tenantId: t.id } }), before.rounds, 'B2 发号失败后多了一局');
    assert.equal(await prisma.roundNo.count({ where: { tenantId: t.id } }), before.nos, 'B2 发号失败后多了号');
    assert.equal((await prisma.seedState.findUniqueOrThrow({ where: { userId: u.id } })).nonce, before.nonce, 'B2 发号失败后 nonce 前进了');
    assert.equal(alerts, 1, 'B2 连撞满没有发运营告警');
    ok('B2 发号连撞 → 整局回滚(余额 / 分录 / 局 / 号 / nonce 零变动)+ 「下注失败,请重试」+ 一条告警');
  }

  // ── 造 B3 需要的每一种行 ────────────────────────────────────────────────
  // 自研老行:下一注,再把两行 reference 改回 T07 之前的旧串(`{游戏}:{内部用户 id}:{nonce}`)。
  const legacy = await playGame({
    gameCode: 'dice', userId: u.id, tenantId: t.id, currency: 'USD',
    betAmount: CENTS(1), params: { target: 50, direction: 'over' }, tenant: tenantRow,
  });
  const legacyRef = `dice:${u.id}:${legacy.round.nonce}`;
  await prisma.journalEntry.updateMany({
    where: { tenantId: t.id, idempotencyKey: { in: [`bet:dice:${legacy.round.serverSeedHash}:${legacy.round.nonce}`, `payout:dice:${legacy.round.serverSeedHash}:${legacy.round.nonce}`] } },
    data: { reference: legacyRef },
  });
  const legacyBet = await entryByKey(t.id, `bet:dice:${legacy.round.serverSeedHash}:${legacy.round.nonce}`);
  assert.equal(legacyBet.reference, legacyRef, '前置断言:老行的 reference 没改回旧串');

  // 三方:下注 · 派彩(有局号)· 派彩(无局号,只回指原注)· 一局没有号的老注(模拟上线前、未回填)
  const R1 = `R1-${TAG}`; const B1 = `CGB1-${TAG}`;
  await cgBet({ playerId: u.id, gameCode: CG_EXT, roundId: R1, transactionId: B1, amount: '5.00', currency: 'USD' });
  await cgWin({ playerId: u.id, gameCode: CG_EXT, roundId: R1, transactionId: `CGW1-${TAG}`, referenceTransactionId: B1, amount: '2.00', currency: 'USD' });
  await cgWin({ playerId: u.id, gameCode: CG_EXT, transactionId: `CGW2-${TAG}`, referenceTransactionId: B1, amount: '1.00', currency: 'USD' });
  const R3 = `R3-${TAG}`; const B3 = `CGB3-${TAG}`;
  await cgBet({ playerId: u.id, gameCode: CG_EXT, roundId: R3, transactionId: B3, amount: '1.00', currency: 'USD' });
  const ptOf = (txRef: string) => prisma.providerTransaction.findFirstOrThrow({ where: { provider: CRYPTOGAME_PROVIDER, txRef } });
  const [pBet1, pWin1, pWin2, pBet3] = await Promise.all([B1, `CGW1-${TAG}`, `CGW2-${TAG}`, B3].map(ptOf));
  assert.equal(pWin2.roundRef, '', '前置断言:无局号派彩落库的局号应为空串(对方没带 roundId)');
  const key1 = providerRoundKey(pBet1);
  const key3 = providerRoundKey(pBet3);
  await prisma.roundNo.deleteMany({ where: { tenantId: t.id, source: 'PROVIDER', anchorKey: key3 } });

  // 六合彩:下注(组 1)· 撤单(组 2)· 开奖中奖(期 1)· 作废退款(期 2)
  await saveLotteryConfig(t.id, { enabled: true, yearMappings: demoYearMappings() });
  const d1 = await createDraw(t.id, { issue: `RP1-${TAG}`, drawDate: lotteryDayOf(new Date(Date.now() + 10 * 60_000)), closeAt: new Date(Date.now() + 10 * 60_000) });
  await publishDraw(t.id, d1.id, 'e2e-roundno-player');
  const g1 = await placeBets({ tenantId: t.id, userId: u.id, drawId: d1.id, play: 'tema', entries: [{ option: '07', amountCents: CENTS(1) }] });
  const g2 = await placeBets({ tenantId: t.id, userId: u.id, drawId: d1.id, play: 'tema', entries: [{ option: '09', amountCents: CENTS(1) }] });
  const cancelRow = await prisma.lotteryBet.findFirstOrThrow({ where: { tenantId: t.id, groupId: g2.groupId } });
  await cancelBet(t.id, u.id, cancelRow.id);
  await closeDrawNow(t.id, d1.id);
  await enterDraw(t.id, 'admin-A', d1.id, { normals: [1, 2, 3, 4, 5, 6], special: 7 });
  await reviewDraw(t.id, 'admin-B', d1.id);
  // T03(2026-09-11):审核通过**只把期次置「结算中」**,派彩交 `lottery-tick` 续跑 ——
  // 不跑一次 tick 的话下面那条 `lottery-win:` 分录根本不存在(本用例断的是它的注单号归属)。
  await runLotteryTick(new Date());
  assert.equal((await prisma.lotteryDraw.findUniqueOrThrow({ where: { id: d1.id } })).status, 'SETTLED',
    '前置断言:tick 没把这一期结完,下面的中奖分录断言会红在与本用例无关的地方');
  const d2 = await createDraw(t.id, { issue: `RP2-${TAG}`, drawDate: lotteryDayOf(new Date(Date.now() + 10 * 60_000)), closeAt: new Date(Date.now() + 10 * 60_000) });
  await publishDraw(t.id, d2.id, 'e2e-roundno-player');
  await placeBets({ tenantId: t.id, userId: u.id, drawId: d2.id, play: 'tema', entries: [{ option: '11', amountCents: CENTS(1) }] });
  await voidDraw(t.id, d2.id, { reason: 'E2E:作废退款用例' });
  const jeByRef = (reference: string) => prisma.journalEntry.findFirstOrThrow({ where: { tenantId: t.id, reference } });

  // 充值 / 提现
  const { order } = await createDepositOrder({ tenantId: t.id, userId: u.id, currency: 'CNY', amount: '100' });
  await creditFiatDeposit({ orderId: order.id, tenantId: t.id });
  const credited = await prisma.depositOrder.findUniqueOrThrow({ where: { id: order.id } });
  assert.ok(credited.creditJournalId, '前置断言:充值没入账');
  const wd = await requestWithdrawal({ tenantId: t.id, userId: u.id, usdAmount: CENTS(3), payoutCurrency: 'USDT', payoutAmount: '3', rate: 1 });
  const wdRow = await prisma.transaction.findFirstOrThrow({ where: { tenantId: t.id, userId: u.id, type: 'WITHDRAWAL' }, orderBy: { createdAt: 'desc' } });
  assert.ok(wd && wdRow.journalEntryId, '前置断言:提现没冻结');

  // ── B5 的两个诱饵(先放进库,再解析)────────────────────────────────────
  // ① 别的租户里恰好有同一个锚(老局的 id)的一个号 —— 必须查不到;
  // ② 同租户另一个玩家恰好有同一个 (游戏, nonce) 的一局,时刻与老行完全相同(比他自己那局还近)。
  const decoyT2 = newRoundNo(siteDate(new Date(), 480));
  await prisma.roundNo.create({ data: { no: decoyT2, tenantId: t2.id, source: 'INHOUSE', anchorKey: legacy.round.id, userId: 'decoy' } });
  const otherRound = await prisma.gameRound.create({
    data: {
      tenantId: t.id, userId: other.id, game: 'dice', currency: 'USD', betAmount: CENTS(1), payoutAmount: 0n, status: 'SETTLED',
      serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: legacy.round.nonce,
      params: { target: 50, direction: 'over' } as Prisma.InputJsonValue, result: {} as Prisma.InputJsonValue,
      createdAt: legacyBet.createdAt,
    },
  });
  const decoyOther = newRoundNo(siteDate(new Date(), 480));
  await prisma.roundNo.create({ data: { no: decoyOther, tenantId: t.id, source: 'INHOUSE', anchorKey: otherRound.id, userId: other.id } });

  // ── B3 逐来源各一条(纪律 ②⁷)──────────────────────────────────────────────
  const page = await pageRefs(t.id, u.id);
  const wonBetJe = await entryByKey(t.id, `bet:limbo:${won.round.serverSeedHash}:${won.round.nonce}`);
  const wonPayJe = await entryByKey(t.id, `payout:limbo:${won.round.serverSeedHash}:${won.round.nonce}`);
  assert.deepEqual(refOfEntry(page, wonBetJe.id, 'B3 自研新行 · 下注'), { kind: 'round', value: won.roundNo });
  assert.deepEqual(refOfEntry(page, wonPayJe.id, 'B3 自研新行 · 派彩'), { kind: 'round', value: won.roundNo });
  ok('B3 自研新行(下注 / 派彩):注单号');

  const legacyNo = await mustNo(t.id, 'INHOUSE', legacy.round.id, 'B3 自研老行');
  assert.deepEqual(refOfEntry(page, legacyBet.id, 'B3 自研老行'), { kind: 'round', value: legacyNo },
    'B3 自研老行解析错了 —— 挑了别的玩家那一局(少了玩家条件),或者用了别的租户同锚的号');
  ok('B3 自研老行(reference 仍是旧串):按 (游戏, nonce) + 当前玩家解析出这一局的号');

  const no1 = await mustNo(t.id, 'PROVIDER', key1, 'B3 三方');
  assert.deepEqual(refOfEntry(page, pBet1.journalEntryId!, 'B3 三方下注'), { kind: 'round', value: no1 });
  ok('B3 三方下注:注单号');
  assert.deepEqual(refOfEntry(page, pWin1.journalEntryId!, 'B3 三方派彩(有局号)'), { kind: 'round', value: no1 });
  ok('B3 三方派彩(有局号):与下注同号');
  assert.deepEqual(refOfEntry(page, pWin2.journalEntryId!, 'B3 三方派彩(无局号)'), { kind: 'round', value: no1 },
    'B3 无局号派彩没解析出号 —— 局键应当顺 referenceTxRef 从原注那一行算(D-134 ①),不能从流水 metadata 拼');
  ok('B3 三方派彩(无局号):顺 referenceTxRef 找回原注,与下注同号');
  assert.deepEqual(refOfEntry(page, pBet3.journalEntryId!, 'B3 三方老注(无号)'), { kind: 'unassigned', value: null });
  ok('B3 这一局没有号(上线前的老注、未回填):编号未分配,不回退显示交易号');

  const lotNo1 = await mustNo(t.id, 'LOTTERY', g1.groupId, 'B3 六合彩');
  const lotNo2 = await mustNo(t.id, 'LOTTERY', g2.groupId, 'B3 六合彩撤单那一组');
  assert.deepEqual(refOfEntry(page, (await jeByRef(`lottery:${d1.id}:${g1.groupId}`)).id, 'B3 六合彩下注'), { kind: 'round', value: lotNo1 });
  ok('B3 六合彩下注:这一组的注单号');
  assert.deepEqual(refOfEntry(page, (await jeByRef(`lottery-cancel:${cancelRow.id}`)).id, 'B3 六合彩撤单'), { kind: 'round', value: lotNo2 });
  ok('B3 六合彩撤单:那一注所在组的注单号');
  // reference 第三段是「这一批里该玩家最早一条」注单 id 当锚(2026-09-15 修:同一用户
  // 一次下注跨 SETTLE_BATCH 时,原来两批算出同一个 `lottery-win:{drawId}:{userId}`,
  // 第二批必撞唯一约束、期次永久卡在结算中)。g2 已撤单不参与结算,g1 是这个用户在
  // 本期唯一被结算的中奖注单,所以锚就是它自己的 id。
  const g1Bet = await prisma.lotteryBet.findFirstOrThrow({ where: { tenantId: t.id, groupId: g1.groupId } });
  assert.deepEqual(refOfEntry(page, (await jeByRef(`lottery-win:${d1.id}:${u.id}:${g1Bet.id}`)).id, 'B3 六合彩中奖'), { kind: 'issue', value: `RP1-${TAG}` });
  ok('B3 六合彩中奖(按期 × 玩家汇总):期号(D-135)');
  // reference 第三段是这一批里该玩家最早一条注单 id 当锚(2026-09-16 修,与上面
  // 六合彩中奖那处同一条理由)。这个用户在 d2 期只下了一注,就是它自己的 id。
  const d2Bet = await prisma.lotteryBet.findFirstOrThrow({ where: { tenantId: t.id, drawId: d2.id, userId: u.id } });
  assert.deepEqual(refOfEntry(page, (await jeByRef(`lottery-void:${d2.id}:${u.id}:${d2Bet.id}`)).id, 'B3 六合彩作废退款'), { kind: 'issue', value: `RP2-${TAG}` });
  ok('B3 六合彩作废退款(按期 × 玩家汇总):期号');

  assert.deepEqual(refOfEntry(page, credited.creditJournalId!, 'B3 充值'), { kind: 'deposit', value: order.id });
  assert.deepEqual(refOfEntry(page, wdRow.journalEntryId!, 'B3 提现'), { kind: 'withdrawal', value: wdRow.id });
  ok('B3 充值 / 提现:照旧是充值订单号 / 提现单号(不叫注单号)');

  // ── B4 规模:真库上一页的查询次数固定,不随行数增长 ─────────────────────────
  // 同一个玩家、同一种行的组合,先量一次;再多下 10 注(行数涨一截、种类不变)再量一次 ——
  // 两次必须一样多。只比「5 行 vs 100 行」的话,小页可能压根不含某条线,次数差异说明不了逐行查。
  {
    const before = countingDb();
    const p1 = await pageRefs(t.id, u.id, before.db);
    for (let i = 0; i < 10; i++) {
      await playGame({ gameCode: 'dice', userId: u.id, tenantId: t.id, currency: 'USD', betAmount: CENTS(1), params: { target: 50, direction: 'over' }, tenant: tenantRow });
    }
    const after = countingDb();
    const p2 = await pageRefs(t.id, u.id, after.db);
    assert.ok(p2.items.length >= p1.items.length + 10, `前置断言:多下 10 注后这一页只从 ${p1.items.length} 行涨到 ${p2.items.length} 行`);
    assert.equal(after.count(), before.count(),
      `一页 ${p1.items.length} 行查了 ${before.count()} 次,${p2.items.length} 行查了 ${after.count()} 次 —— 查号变成了逐行查`);
    assert.ok(after.count() <= 8, `一页查了 ${after.count()} 次 —— 超过「每条线各一次」的上限 8`);
    ok(`B4 一页 ${p1.items.length} 行 → ${p2.items.length} 行,查询次数都是 ${after.count()}(≤ 8)`);
  }

  // ── B5 隔离 ─────────────────────────────────────────────────────────────
  {
    const values = [...page.refs.values()].map((r) => r.value);
    assert.ok(!values.includes(decoyT2), 'B5 出现了别的租户同锚的号');
    assert.ok(!values.includes(decoyOther), 'B5 出现了同租户别的玩家那一局的号');
    const otherPage = await pageRefs(t.id, other.id);
    const mine = new Set([won.roundNo, legacyNo, no1, lotNo1, lotNo2]);
    for (const r of otherPage.refs.values()) assert.ok(!(r.value && mine.has(r.value)), `B5 别的玩家的流水里出现了我的号 ${r.value}`);
    ok('B5 租户 + 玩家双作用域:别的租户同锚 / 别的玩家同 (游戏, nonce) 的号都不出现;别人的流水里也没有我的号');
  }

  // ── B6 不露内部 id ─────────────────────────────────────────────────────
  {
    const blob = JSON.stringify([...page.refs.values()]);
    assert.ok(!blob.includes(u.id), 'B6 解析结果里带出了内部用户 id');
    assert.ok(!blob.includes(legacyRef), 'B6 自研老行的旧串被原样带了出来');
    ok('B6 这一页的编号里没有内部用户 id,也没有 {游戏}:{用户}:{nonce} 原串');
  }
}

async function main() {
  // 充值那段用 `createDepositOrder` 造法币单;模拟法币通道默认关(T18),显式打开。
  process.env.ENABLE_MOCK_FIAT = '1';
  const cgSnap = await snapshotIntegrationRow(CRYPTOGAME_PROVIDER);
  try {
    await configureIntegration(CRYPTOGAME_PROVIDER, {
      values: { operatorId: 'op_rp', secretKey: 'rp-e2e-secret', apiBase: 'http://127.0.0.1:9/e2e-roundno-player-never-called', currency: 'USD' },
      enabled: true,
    }, 'e2e-roundno-player');
    await run();
  } finally {
    _setRoundNoDepsForTest(null);
    const leftovers: string[] = [];
    for (const id of created) {
      try { await cleanup(id); } catch (e) { leftovers.push(`${id}: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`); }
    }
    await restoreIntegrationRow(CRYPTOGAME_PROVIDER, cgSnap);
    if (leftovers.length) console.error(`  ⚠️ 夹具没清干净:\n    ${leftovers.join('\n    ')}`);
  }
  console.log(`✅ 玩家端露出注单号 E2E 通过(${passed} 组断言)`);
}

main()
  .catch((e) => { console.error('❌ 玩家端露出注单号 E2E 失败:', e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
