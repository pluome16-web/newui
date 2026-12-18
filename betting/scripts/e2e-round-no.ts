// 注单号发放 E2E(betting_test 专用;战役「注单编号与状态」T03,裁决 D-102 / D-107 / D-109 / D-123 / D-124)。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-round-no.ts
//   (回归聚合器 `npm run test:rewards` 的服务层阶段会自动跑;不需要起实例 —— 两个钱包在这里是**直调领域函数**,
//    HTTP 那一层由 e2e-cryptogame / e2e-elitehubz 各自覆盖。)
//
// ── 为什么要真库 ────────────────────────────────────────────────────────────
// 12 个写入点的表态(发号 / 补号 / 不发)只有真库答得了:号真的落进登记表了没有、
// 同一局的派彩与退款沿不沿用、上线前的老局补不补(补的日期段是不是那注下的那一天)、
// 纯入账发不发、撞号撞满了会不会挡住下注 —— 以及挡的时候**账本有没有动**。
// 源码守卫(`test/roundNoWiring.test.ts`)只能证明某个符号出现在某个函数里(纪律 ②ˣ)。
//
// ── 夹具 ────────────────────────────────────────────────────────────────────
// 自建两个租户(第二个只用来验租户隔离),跑完删掉 —— 挂在「跑完」上,不挂在「跑绿」上。
// 两家供应商的 `ProviderIntegration` 是平台级单例:进门拍快照、`finally` 原样放回(同 e2e-cryptogame)。
// 孤儿退款那一段要一个假对手盘(`order/final-state`)与账本纪元,纪元两行同样拍快照、原样放回。

import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Prisma, RoundNoSource } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { playGame } from '../src/games/engine';
import { cgBet, cgWin, cgRollback, CgWalletError, CgError } from '../src/integrations/cryptogame/wallet';
import { ehDeduct, ehWin, ehComplete, ehRefund, ehWallet, EhWalletError, EhCode } from '../src/integrations/elitehubz/wallet';
import { saveLotteryConfig, createDraw, publishDraw, placeBets } from '../src/lib/lottery';
import { lotteryDayOf, demoYearMappings } from '../src/lib/lotteryConfig';
import { voidPendingRound, PENDING_LIMITS_PROVIDER } from '../src/lib/pendingRounds';
import { sweepOrphanBets, EPOCH_ALERT_KEY } from '../src/lib/cryptogameRecon';
import { providerLimitsFor } from '../src/lib/providerLimits';
import { ensureRoundNo, _setRoundNoDepsForTest, ROUND_NO_MAX_TRIES } from '../src/lib/roundNo';
import { isValidRoundNo } from '../src/lib/roundNoSpec';
import { newRoundNo } from '../src/lib/roundNoGen';
import { siteDate } from '../src/lib/siteTime';
import { reportTzOf } from '../src/lib/reportTz';
import { providerRoundKey } from '../src/lib/providerCapabilities';
import { isDomainError } from '../src/lib/domainError';
import { cgCode, ehCode, CRYPTOGAME_PROVIDER, ELITEHUBZ_PROVIDER } from '../src/lib/providerGames';
import type { OpsAlert } from '../src/lib/opsAlertSpec';
import { snapshotIntegrationRow, restoreIntegrationRow, configureIntegration } from './providerIntegrationFixture';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const TAG = `rn${Date.now().toString(36)}`;
const CG_EXT = 'e2ern_cg';
const EH_EXT = 'E2ERN_EH';
const CG_GAME = cgCode(CG_EXT);
const EH_GAME = ehCode(EH_EXT);
/** 孤儿退款读的账本纪元行。`EPOCH_ALERT_KEY` 是导出的,正本那一行没导出,这里只拿来拍快照 / 放回。 */
const EPOCH_KEY = 'cryptogame:ledgerEpoch';

let passed = 0;
const ok = (m: string) => { console.log('  ✓', m); passed++; };
const CENTS = (d: number) => BigInt(Math.round(d * 100));
const DAY = 86_400_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const created: string[] = [];

/** `YYYY-MM-DD` → 号的前 6 位。 */
const ymd = (siteDay: string) => `${siteDay.slice(2, 4)}${siteDay.slice(5, 7)}${siteDay.slice(8, 10)}`;
const prefixOf = (at: Date, tz: number) => ymd(siteDate(at, tz));

// ── 夹具 ────────────────────────────────────────────────────────────────────

async function fund(tenantId: string, userId: string, dollars: number) {
  await prisma.$transaction(async (tx) => {
    const u = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId });
    const ext = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, {
      repeatable: 'e2e-round-no 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
      tenantId, type: 'DEPOSIT', reference: `seed:${userId}:${Math.random()}`,
      postings: [{ account: ext, amount: -CENTS(dollars) }, { account: u, amount: CENTS(dollars) }],
    });
  });
}

async function balanceOf(tenantId: string, userId: string): Promise<bigint> {
  const a = await prisma.account.findFirst({ where: { tenantId, userId, type: 'USER', currency: 'USD' } });
  return a?.balance ?? 0n;
}

async function seedGames() {
  await prisma.providerGame.upsert({
    where: { provider_externalCode: { provider: CRYPTOGAME_PROVIDER, externalCode: CG_EXT } },
    update: { enabled: true, upstreamEnabled: true, disabledReason: null, disabledAt: null },
    create: { provider: CRYPTOGAME_PROVIDER, code: CG_GAME, externalCode: CG_EXT, name: 'E2E 注单号 cg', category: 'cryptoindex' },
  });
  await prisma.providerGame.upsert({
    where: { provider_externalCode: { provider: ELITEHUBZ_PROVIDER, externalCode: EH_EXT } },
    update: { enabled: true, upstreamEnabled: true, disabledReason: null, disabledAt: null, category: 'egame' },
    create: {
      provider: ELITEHUBZ_PROVIDER, code: EH_GAME, externalCode: EH_EXT, name: 'E2E 注单号 eh',
      category: 'egame', vendorCode: 'E2ERN', vendorName: 'E2E 假厂商',
    },
  });
}

async function mkTenant(tag: string) {
  const t = await prisma.tenant.create({ data: { slug: `rn-e2e-${tag}-${TAG}`, name: `注单号 E2E ${tag}` } });
  created.push(t.id);
  for (const gameCode of [CG_GAME, EH_GAME]) {
    await prisma.tenantGame.create({ data: { tenantId: t.id, gameCode, allowed: true, published: true } });
  }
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
  await prisma.rebateAccrualLog.deleteMany({ where: { tenantId } });
  await prisma.rebateSettlement.deleteMany({ where: { tenantId } });
  await prisma.referralEarning.deleteMany({ where: { tenantId } });
  await prisma.rewardGrant.deleteMany({ where: { tenantId } });
  await prisma.eventDispatch.deleteMany({ where: { tenantId } });
  await prisma.analyticsEvent.deleteMany({ where: { tenantId } });
  await prisma.providerTransaction.deleteMany({ where: { tenantId } });
  await prisma.providerGameToken.deleteMany({ where: { tenantId } });
  await prisma.tenantGame.deleteMany({ where: { tenantId } });
  await prisma.riskFlag.deleteMany({ where: { tenantId } });
  await prisma.notification.deleteMany({ where: { tenantId } });
  await prisma.auditLog.deleteMany({ where: { tenantId } });
  await prisma.posting.deleteMany({ where: { journalEntry: { tenantId } } });
  await prisma.journalEntry.deleteMany({ where: { tenantId } });
  await prisma.account.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

// ── 小工具 ──────────────────────────────────────────────────────────────────

function noOf(tenantId: string, source: RoundNoSource, anchorKey: string) {
  return prisma.roundNo.findUnique({ where: { tenantId_source_anchorKey: { tenantId, source, anchorKey } } });
}

async function mustNo(tenantId: string, source: RoundNoSource, anchorKey: string, what: string): Promise<string> {
  const row = await noOf(tenantId, source, anchorKey);
  assert.ok(row, `${what}:登记表里没有这一局的号 —— 这条链路上的注拿不到号,而下注本身完全正常`);
  assert.ok(isValidRoundNo(row.no), `${what}:号的形态不对 ${row.no}`);
  return row.no;
}

/** 把一局「变老」:删掉它的号(模拟上线前下的注),再把它的流水挪到 `ageMs` 之前。 */
async function makeLegacy(tenantId: string, anchorKey: string, where: Prisma.ProviderTransactionWhereInput, ageMs: number) {
  await prisma.roundNo.deleteMany({ where: { tenantId, source: 'PROVIDER', anchorKey } });
  const at = new Date(Date.now() - ageMs);
  await prisma.providerTransaction.updateMany({ where: { ...where, tenantId }, data: { createdAt: at } });
  return at;
}

const cgKey = (userId: string, roundRef: string, betTx: string) =>
  providerRoundKey({ provider: CRYPTOGAME_PROVIDER, userId, gameCode: CG_GAME, roundRef, txRef: betTx });
// EliteHubz 的局号恒在,局键里的 txRef 段用不上;传一个占位不影响结果(那正是 providerRoundKey 的口径)。
const ehKey = (userId: string, roundRef: string) =>
  providerRoundKey({ provider: ELITEHUBZ_PROVIDER, userId, gameCode: EH_GAME, roundRef, txRef: '-' });

const cgBody = (playerId: string, roundId: string, tx: string, amount = '5.00') =>
  ({ playerId, gameCode: CG_EXT, roundId, transactionId: tx, amount, currency: 'USD' });
const ehBase = (playerId: string) => ({ PlayerCode: playerId, GameCode: EH_EXT, Currency: 'USD' });

// ── 场景 ────────────────────────────────────────────────────────────────────

async function run() {
  await seedGames();
  const t = await mkTenant('a');
  const t2 = await mkTenant('b');
  const tz = await reportTzOf(t.id);
  const tenantRow = await prisma.tenant.findUniqueOrThrow({ where: { id: t.id } });

  // ── ① 自研一局一号(写入点:playGame)──────────────────────────────────────
  {
    const u = await mkUser(t.id, 'inh', 100);
    const { round } = await playGame({
      gameCode: 'dice', userId: u.id, tenantId: t.id, currency: 'USD',
      betAmount: CENTS(1), params: { target: 50, direction: 'over' }, tenant: tenantRow,
    });
    const no = await mustNo(t.id, 'INHOUSE', round.id, '① 自研');
    assert.equal(no.slice(0, 6), prefixOf(round.createdAt, tz), '① 号的前 6 位 = 租户时区的下注日');
    const second = await playGame({
      gameCode: 'dice', userId: u.id, tenantId: t.id, currency: 'USD',
      betAmount: CENTS(1), params: { target: 50, direction: 'over' }, tenant: tenantRow,
    });
    const no2 = await mustNo(t.id, 'INHOUSE', second.round.id, '① 自研第二局');
    assert.notEqual(no2, no, '① 自研一局一号:第二局不许沿用第一局的号');
    ok('① 自研:每局一个号,16 位,日期段 = 租户时区的下注日');
  }

  // ── ② 日期段按租户时区切(UTC 与租户时区跨日的时刻,真库)────────────────────
  {
    const at = new Date('2026-09-10T17:30:00.000Z');
    const [east8, utc] = await prisma.$transaction(async (tx) => [
      await ensureRoundNo(tx, { tenantId: t.id, source: 'INHOUSE', anchorKey: `tz8-${TAG}`, userId: 'x', at, tzOffsetMin: 480 }),
      await ensureRoundNo(tx, { tenantId: t.id, source: 'INHOUSE', anchorKey: `tz0-${TAG}`, userId: 'x', at, tzOffsetMin: 0 }),
    ]);
    assert.equal(east8.slice(0, 6), '260911', '② 东八区租户:UTC 10 号 17:30 已是当地 11 号');
    assert.equal(utc.slice(0, 6), '260910', '② UTC 租户:仍是 10 号');
    ok('② 跨日时刻:东八区落 11 号、UTC 落 10 号');
  }

  // ── ③ cryptogame:下注发号 · 重投不发第二个 · 派彩 / 回滚沿用(写入点:cgBet / cgWin / cgRollback)──
  {
    const u = await mkUser(t.id, 'cg', 100);
    const R = `R-${TAG}`; const B = `CGB-${TAG}`;
    await cgBet(cgBody(u.id, R, B));
    const key = cgKey(u.id, R, B);
    const no = await mustNo(t.id, 'PROVIDER', key, '③ cryptogame 下注');
    const betRow = await prisma.providerTransaction.findFirstOrThrow({ where: { provider: CRYPTOGAME_PROVIDER, tenantId: t.id, txRef: B } });
    assert.equal(no.slice(0, 6), prefixOf(betRow.createdAt, tz), '③ 号的前 6 位 = 租户时区的下注日');

    const bal = await balanceOf(t.id, u.id);
    await cgBet(cgBody(u.id, R, B)); // 同一笔重投
    assert.equal(await balanceOf(t.id, u.id), bal, '③ 重投不重复扣款(幂等短路)');
    assert.equal(await prisma.roundNo.count({ where: { tenantId: t.id, userId: u.id } }), 1, '③ 重投不发第二个号');

    await cgWin({ playerId: u.id, gameCode: CG_EXT, roundId: R, transactionId: `CGW-${TAG}`, referenceTransactionId: B, amount: '2.00' });
    await cgRollback({ playerId: u.id, transactionId: `CGR-${TAG}`, referenceTransactionId: B, amount: '1.00' });
    assert.equal(await prisma.roundNo.count({ where: { tenantId: t.id, userId: u.id } }), 1, '③ 同一局的派彩 / 回滚不许再发号');
    assert.equal((await noOf(t.id, 'PROVIDER', key))?.no, no, '③ 同一局 BET / WIN / REFUND 共用一个号');
    ok('③ cryptogame:下注发号、重投不发第二个、派彩与回滚沿用同一个号');
  }

  // ── ④ cryptogame 老局补号:派彩 / 回滚第一次碰到时补,日期段按那注下的那一天,只补一次 ──
  {
    const u = await mkUser(t.id, 'cgold', 100);
    const R = `RO-${TAG}`; const B = `CGBO-${TAG}`;
    await cgBet(cgBody(u.id, R, B));
    const key = cgKey(u.id, R, B);
    const betAt = await makeLegacy(t.id, key, { provider: CRYPTOGAME_PROVIDER, txRef: B }, 3 * DAY);
    await cgWin({ playerId: u.id, gameCode: CG_EXT, roundId: R, transactionId: `CGWO1-${TAG}`, referenceTransactionId: B, amount: '1.00' });
    const no = await mustNo(t.id, 'PROVIDER', key, '④ cryptogame 老局派彩补号');
    assert.equal(no.slice(0, 6), prefixOf(betAt, tz), '④ 补的号按**那注下的那一天**,不是今天');
    await cgWin({ playerId: u.id, gameCode: CG_EXT, roundId: R, transactionId: `CGWO2-${TAG}`, referenceTransactionId: B, amount: '1.00' });
    assert.equal((await noOf(t.id, 'PROVIDER', key))?.no, no, '④ 第二笔派彩沿用,只补一次');

    const R2 = `RO2-${TAG}`; const B2 = `CGBO2-${TAG}`;
    await cgBet(cgBody(u.id, R2, B2));
    const key2 = cgKey(u.id, R2, B2);
    const betAt2 = await makeLegacy(t.id, key2, { provider: CRYPTOGAME_PROVIDER, txRef: B2 }, 2 * DAY);
    await cgRollback({ playerId: u.id, transactionId: `CGRO2-${TAG}`, referenceTransactionId: B2, amount: '5.00' });
    const no2 = await mustNo(t.id, 'PROVIDER', key2, '④ cryptogame 老局回滚补号');
    assert.equal(no2.slice(0, 6), prefixOf(betAt2, tz), '④ 回滚补的号同样按下注那一天');
    ok('④ cryptogame 老局:派彩 / 回滚第一次碰到时补号,日期段按下注日,只补一次');
  }

  // ── ⑤ 同一局并发两笔派彩 → 这一局只有一个号 ─────────────────────────────────
  {
    const u = await mkUser(t.id, 'cgrace', 100);
    const R = `RR-${TAG}`; const B = `CGBR-${TAG}`;
    await cgBet(cgBody(u.id, R, B));
    const key = cgKey(u.id, R, B);
    await makeLegacy(t.id, key, { provider: CRYPTOGAME_PROVIDER, txRef: B }, DAY);
    await Promise.all([1, 2].map((i) => cgWin({
      playerId: u.id, gameCode: CG_EXT, roundId: R, transactionId: `CGWR${i}-${TAG}`, referenceTransactionId: B, amount: '1.00',
    })));
    assert.equal(await prisma.roundNo.count({ where: { tenantId: t.id, source: 'PROVIDER', anchorKey: key } }), 1, '⑤ 并发两笔派彩只补出一个号');

    // 再直接压一次分配层:两个互不共享锁的事务同时给同一个锚发号,先插的那个晚提交 ——
    // 后来的那个会在唯一索引上等它,等到之后 ON CONFLICT DO NOTHING,再按锚读回赢家的号。
    const anchor = `race-${TAG}`;
    const a = { tenantId: t.id, source: 'INHOUSE' as const, anchorKey: anchor, userId: u.id, at: new Date(), tzOffsetMin: tz };
    const [n1, n2] = await Promise.all([
      prisma.$transaction(async (tx) => { const n = await ensureRoundNo(tx, a); await tx.$queryRaw`SELECT 1 FROM pg_sleep(0.4)`; return n; }),
      (async () => { await sleep(100); return prisma.$transaction((tx) => ensureRoundNo(tx, a)); })(),
    ]);
    assert.equal(n2, n1, '⑤ 并发落败的一方要拿到赢家的号,而不是再发一个');
    assert.equal(await prisma.roundNo.count({ where: { tenantId: t.id, anchorKey: anchor } }), 1);
    ok('⑤ 同一局并发:两笔派彩只补出一个号;分配层并发落败方读回赢家的号');
  }

  // ── ⑥ EliteHubz:下注发号 · 同局第二注沿用 · 派彩 / 完结 / 退款沿用(写入点:ehDeduct / ehWin / ehComplete / ehApplyPlan)──
  {
    const u = await mkUser(t.id, 'eh', 100);
    const R = `ER-${TAG}`;
    const d1 = await ehDeduct({ ...ehBase(u.id), Type: 1, GameRoundId: R, TransactionId: `EB1-${TAG}`, Amount: '5.00' });
    assert.equal(d1.code, EhCode.OK);
    const key = ehKey(u.id, R);
    const no = await mustNo(t.id, 'PROVIDER', key, '⑥ EliteHubz 下注');
    const betRow = await prisma.providerTransaction.findFirstOrThrow({ where: { provider: ELITEHUBZ_PROVIDER, tenantId: t.id, userId: u.id, roundRef: R, type: 'BET' } });
    assert.equal(no.slice(0, 6), prefixOf(betRow.createdAt, tz), '⑥ 号的前 6 位 = 租户时区的下注日');

    const bal = await balanceOf(t.id, u.id);
    await ehDeduct({ ...ehBase(u.id), Type: 1, GameRoundId: R, TransactionId: `EB1-${TAG}`, Amount: '5.00' }); // 重投
    assert.equal(await balanceOf(t.id, u.id), bal, '⑥ 重投不重复扣款');
    await ehDeduct({ ...ehBase(u.id), Type: 1, GameRoundId: R, TransactionId: `EB2-${TAG}`, Amount: '2.00' }); // 同局第二注
    await ehWin({ ...ehBase(u.id), Type: 2, GameRoundId: R, TransactionId: `EW1-${TAG}`, Amount: '3.00' });
    await ehComplete({ ...ehBase(u.id), Type: 5, GameRoundId: R, TransactionId: `EC1-${TAG}` });
    assert.equal(await prisma.roundNo.count({ where: { tenantId: t.id, userId: u.id } }), 1, '⑥ 同局第二注 / 派彩 / 完结都不许再发号');
    assert.equal((await noOf(t.id, 'PROVIDER', key))?.no, no, '⑥ 一局一个号');

    const R2 = `ER2-${TAG}`;
    await ehDeduct({ ...ehBase(u.id), Type: 1, GameRoundId: R2, TransactionId: `EB3-${TAG}`, Amount: '4.00' });
    const noR2 = await mustNo(t.id, 'PROVIDER', ehKey(u.id, R2), '⑥ EliteHubz 第二局下注');
    const rf = await ehRefund({ ...ehBase(u.id), Type: 4, GameRoundId: R2, TransactionId: `ERF-${TAG}`, Amount: '0.00' });
    assert.equal(rf.code, EhCode.OK, '⑥ 取消整局受理');
    assert.equal((await noOf(t.id, 'PROVIDER', ehKey(u.id, R2)))?.no, noR2, '⑥ 退款沿用那一局下注时的号');
    ok('⑥ EliteHubz:下注发号、重投与同局第二注沿用、派彩 / 完结 / 退款都沿用');
  }

  // ── ⑦ EliteHubz 老局补号:派彩 / 完结 / 退款族各自第一次碰到时补 ─────────────
  {
    const u = await mkUser(t.id, 'ehold', 100);
    const cases: Array<{ label: string; r: string; act: (r: string) => Promise<unknown> }> = [
      { label: '派彩', r: `EOW-${TAG}`, act: (r) => ehWin({ ...ehBase(u.id), Type: 2, GameRoundId: r, TransactionId: `EOW-${TAG}`, Amount: '1.00' }) },
      { label: '结算完成', r: `EOC-${TAG}`, act: (r) => ehComplete({ ...ehBase(u.id), Type: 5, GameRoundId: r, TransactionId: `EOC-${TAG}` }) },
      { label: '退款族(取消整局)', r: `EOR-${TAG}`, act: (r) => ehRefund({ ...ehBase(u.id), Type: 4, GameRoundId: r, TransactionId: `EOR-${TAG}`, Amount: '0.00' }) },
    ];
    for (const c of cases) {
      await ehDeduct({ ...ehBase(u.id), Type: 1, GameRoundId: c.r, TransactionId: `EOB-${c.r}`, Amount: '2.00' });
      const key = ehKey(u.id, c.r);
      const betAt = await makeLegacy(t.id, key, { provider: ELITEHUBZ_PROVIDER, userId: u.id, roundRef: c.r }, 4 * DAY);
      const out = await c.act(c.r) as { code: number };
      assert.equal(out.code, EhCode.OK, `⑦ ${c.label}受理`);
      const no = await mustNo(t.id, 'PROVIDER', key, `⑦ EliteHubz 老局${c.label}补号`);
      assert.equal(no.slice(0, 6), prefixOf(betAt, tz), `⑦ ${c.label}补的号按下注那一天`);
    }
    ok('⑦ EliteHubz 老局:派彩 / 结算完成 / 退款族各自第一次碰到时补号,日期段按下注日');
  }

  // ── ⑧ 局内一笔下注都没有的入账 / 调整 → 不发号(D-124;写入点:ehUnanchoredCall / ehApplyPlan 的无注分支)──
  {
    const u = await mkUser(t.id, 'ehun', 100);
    const before = await prisma.roundNo.count({ where: { tenantId: t.id, userId: u.id } });
    const cr = await ehWallet({ ...ehBase(u.id), Type: 16, GameRoundId: `EUC-${TAG}`, TransactionId: `EUC-${TAG}`, Amount: '1.00' });
    assert.equal(cr.code, EhCode.OK, '⑧ 无锚入账照常入账');
    const adj = await ehRefund({ ...ehBase(u.id), Type: 8, GameRoundId: `EUA-${TAG}`, TransactionId: `EUA-${TAG}`, Amount: '1.00' });
    assert.equal(adj.code, EhCode.OK, '⑧ 无前置下注的调整照常入账');
    assert.equal(await prisma.roundNo.count({ where: { tenantId: t.id, userId: u.id } }), before,
      '⑧ 纯入账 / 调整拿到了注单号 —— D-124:客服按号查到的应该都是玩家押过钱的单');
    ok('⑧ 纯入账(/wallet Credit)与无注调整(/refund Type 8)都不发号');
  }

  // ── ⑨ 六合彩一次提交一个号,同组各注共享(写入点:placeBets)──────────────────
  {
    const u = await mkUser(t.id, 'lot', 100);
    await saveLotteryConfig(t.id, { enabled: true, yearMappings: demoYearMappings() });
    const d = await createDraw(t.id, { issue: `RN-${TAG}`, drawDate: lotteryDayOf(new Date(Date.now() + 10 * 60_000)), closeAt: new Date(Date.now() + 10 * 60_000) });
    await publishDraw(t.id, d.id, 'e2e-round-no');
    const g1 = await placeBets({
      tenantId: t.id, userId: u.id, drawId: d.id, play: 'tema',
      entries: [{ option: '07', amountCents: CENTS(1) }, { option: '08', amountCents: CENTS(1) }],
    });
    const no1 = await mustNo(t.id, 'LOTTERY', g1.groupId, '⑨ 六合彩');
    const bets = await prisma.lotteryBet.findMany({ where: { tenantId: t.id, groupId: g1.groupId } });
    assert.equal(bets.length, 2, '⑨ 一次提交两注');
    const ok6 = [prefixOf(new Date(bets[0].createdAt.getTime() - 5_000), tz), prefixOf(new Date(bets[0].createdAt.getTime() + 5_000), tz)];
    assert.ok(ok6.includes(no1.slice(0, 6)), `⑨ 号的前 6 位 ${no1.slice(0, 6)} 不是租户时区的下注日 ${ok6.join('/')}`);
    const g2 = await placeBets({ tenantId: t.id, userId: u.id, drawId: d.id, play: 'tema', entries: [{ option: '09', amountCents: CENTS(1) }] });
    const no2 = await mustNo(t.id, 'LOTTERY', g2.groupId, '⑨ 六合彩第二次提交');
    assert.notEqual(no2, no1, '⑨ 第二次提交是另一个号');
    assert.equal(await prisma.roundNo.count({ where: { tenantId: t.id, userId: u.id, source: 'LOTTERY' } }), 2, '⑨ 两次提交恰好两个号(同组两注不拆号)');
    ok('⑨ 六合彩:一次提交一个号(同组两注共享),第二次提交另一个号');
  }

  // ── ⑩ 人工作废:沿用 / 老局补号(写入点:voidPendingRound)───────────────────
  {
    const u = await mkUser(t.id, 'void', 100);
    const { pendingRoundHours } = await providerLimitsFor(null, PENDING_LIMITS_PROVIDER);
    const age = (pendingRoundHours + 2) * 3_600_000;
    const voidOf = (roundRef: string, txRef: string) => voidPendingRound({
      provider: ELITEHUBZ_PROVIDER, tenantId: t.id, userId: u.id, gameCode: EH_GAME,
      roundRef, txRef, reason: 'e2e-round-no', operatorLabel: 'e2e-round-no',
    });

    const RK = `EVK-${TAG}`;
    await ehDeduct({ ...ehBase(u.id), Type: 1, GameRoundId: RK, TransactionId: `EVKB-${TAG}`, Amount: '2.00' });
    const keep = await mustNo(t.id, 'PROVIDER', ehKey(u.id, RK), '⑩ 作废前那一局');
    await prisma.providerTransaction.updateMany({ where: { tenantId: t.id, userId: u.id, roundRef: RK }, data: { createdAt: new Date(Date.now() - age) } });
    const betK = await prisma.providerTransaction.findFirstOrThrow({ where: { tenantId: t.id, userId: u.id, roundRef: RK, type: 'BET' } });
    await voidOf(RK, betK.txRef);
    assert.equal((await noOf(t.id, 'PROVIDER', ehKey(u.id, RK)))?.no, keep, '⑩ 作废沿用那一局下注时的号');

    const RL = `EVL-${TAG}`;
    await ehDeduct({ ...ehBase(u.id), Type: 1, GameRoundId: RL, TransactionId: `EVLB-${TAG}`, Amount: '2.00' });
    const betAt = await makeLegacy(t.id, ehKey(u.id, RL), { provider: ELITEHUBZ_PROVIDER, userId: u.id, roundRef: RL }, age);
    const betL = await prisma.providerTransaction.findFirstOrThrow({ where: { tenantId: t.id, userId: u.id, roundRef: RL, type: 'BET' } });
    await voidOf(RL, betL.txRef);
    const no = await mustNo(t.id, 'PROVIDER', ehKey(u.id, RL), '⑩ 作废老局补号');
    assert.equal(no.slice(0, 6), prefixOf(betAt, tz), '⑩ 作废补的号按下注那一天');
    ok('⑩ 人工作废:有号沿用,老局补号(日期段按下注日)');
  }

  // ── ⑪ 孤儿注退款:老局补号(写入点:sweepOrphanBets)──────────────────────────
  await orphanScenario(t.id, tz);

  // ── ⑫ 发号连撞(D-109 / D-123):挡下注、账本零变动、告警恰好一条、各协议回各自的码 ──
  {
    const u = await mkUser(t.id, 'boom', 100);
    const taken = await prisma.$transaction((tx) => ensureRoundNo(tx, {
      tenantId: t.id, source: 'INHOUSE', anchorKey: `taken-${TAG}`, userId: u.id, at: new Date(), tzOffsetMin: tz,
    }));
    let alerts: OpsAlert[] = [];
    _setRoundNoDepsForTest({ gen: () => taken, alert: async (a) => { alerts.push(a); } });
    try {
      const snapshot = async () => ({
        bal: await balanceOf(t.id, u.id),
        entries: await prisma.journalEntry.count({ where: { tenantId: t.id } }),
        ptx: await prisma.providerTransaction.count({ where: { tenantId: t.id, userId: u.id } }),
        rounds: await prisma.gameRound.count({ where: { tenantId: t.id, userId: u.id } }),
        lot: await prisma.lotteryBet.count({ where: { tenantId: t.id, userId: u.id } }),
        nos: await prisma.roundNo.count({ where: { tenantId: t.id, userId: u.id } }),
      });
      const s0 = await snapshot();

      await assert.rejects(cgBet(cgBody(u.id, `RX-${TAG}`, `CGBX-${TAG}`)),
        (e: unknown) => e instanceof CgWalletError && e.code === CgError.BUSY,
        '⑫ cryptogame 发号连撞必须回 5000(我方内部错误档)');
      assert.equal(alerts.length, 1, `⑫ cryptogame:告警应恰好一条,实际 ${alerts.length}`);
      alerts = [];
      _setRoundNoDepsForTest({ gen: () => taken, alert: async (a) => { alerts.push(a); } });

      await assert.rejects(ehDeduct({ ...ehBase(u.id), Type: 1, GameRoundId: `EX-${TAG}`, TransactionId: `EXB-${TAG}`, Amount: '1.00' }),
        (e: unknown) => e instanceof EhWalletError && e.code === EhCode.ERROR,
        '⑫ EliteHubz 发号连撞必须回 -1');
      assert.equal(alerts.length, 1, `⑫ EliteHubz:告警应恰好一条,实际 ${alerts.length}`);
      alerts = [];
      _setRoundNoDepsForTest({ gen: () => taken, alert: async (a) => { alerts.push(a); } });

      await assert.rejects(playGame({
        gameCode: 'dice', userId: u.id, tenantId: t.id, currency: 'USD',
        betAmount: CENTS(1), params: { target: 50, direction: 'over' }, tenant: tenantRow,
      }), (e: unknown) => isDomainError(e) && e.status < 500 && /下注失败/.test(e.message),
      '⑫ 自研发号连撞必须是业务错误(玩家看得懂的一句话),不是 500');
      assert.equal(alerts.length, 1, `⑫ 自研:告警应恰好一条,实际 ${alerts.length}`);

      const s1 = await snapshot();
      assert.deepEqual(s1, s0, '⑫ 被挡的三笔:余额、凭证、流水、局、号一样都不许动 —— 没有半截流水、没有半截号');
      ok(`⑫ 连撞 ${ROUND_NO_MAX_TRIES} 次:cryptogame 回 5000、EliteHubz 回 -1、自研回业务错误;账本零变动、告警各恰好一条`);

      // 撞一次就换号成功:与上面同一个被占的号先撞一次,再给一个新号。
      const fresh = newRoundNo(siteDate(new Date(), tz));
      const q = [taken, fresh];
      alerts = [];
      _setRoundNoDepsForTest({ gen: () => q.shift() ?? newRoundNo(siteDate(new Date(), tz)), alert: async (a) => { alerts.push(a); } });
      await cgBet(cgBody(u.id, `RY-${TAG}`, `CGBY-${TAG}`));
      const got = await mustNo(t.id, 'PROVIDER', cgKey(u.id, `RY-${TAG}`, `CGBY-${TAG}`), '⑫ 撞一次之后');
      assert.equal(got, fresh, '⑫ 撞一次应换号重试并成功');
      assert.equal(alerts.length, 0, '⑫ 换号成功不许发告警');
      ok('⑫ 撞一次:换号重试后成功,不告警');
    } finally {
      _setRoundNoDepsForTest(null);
    }
  }

  // ── ⑬ 租户隔离:两个租户用同一个锚各自发号(唯一键含 tenantId)──────────────
  {
    const anchor = `same-anchor-${TAG}`;
    const a = { source: 'PROVIDER' as const, anchorKey: anchor, userId: 'x', at: new Date(), tzOffsetMin: tz };
    const n1 = await prisma.$transaction((tx) => ensureRoundNo(tx, { ...a, tenantId: t.id }));
    const n2 = await prisma.$transaction((tx) => ensureRoundNo(tx, { ...a, tenantId: t2.id }));
    assert.notEqual(n2, n1, '⑬ 另一个租户用同一个锚拿到了这个租户的号 —— 唯一键里没有租户');
    assert.equal(await prisma.roundNo.count({ where: { anchorKey: anchor } }), 2, '⑬ 两个租户各一行');
    ok('⑬ 租户隔离:同一个锚在两个租户下各自发号、互不影响');
  }
}

async function orphanScenario(tenantId: string, tz: number) {
  const u = await mkUser(tenantId, 'orph', 100);
  const R = `ROR-${TAG}`; const B = `CGBOR-${TAG}`;
  await cgBet(cgBody(u.id, R, B));
  const key = cgKey(u.id, R, B);
  // 20 分钟前落的注(过了 15 分钟宽限);号删掉 = 上线前下的注。
  const betAt = await makeLegacy(tenantId, key, { provider: CRYPTOGAME_PROVIDER, txRef: B }, 20 * 60_000);

  const epochRows = await prisma.systemState.findMany({ where: { key: { in: [EPOCH_KEY, EPOCH_ALERT_KEY] } } });
  const known = epochRows.find((r) => r.key === EPOCH_KEY)?.value ?? `epoch-${TAG}`;
  const mock = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}') as Record<string, unknown>;
      res.setHeader('content-type', 'application/json');
      if (req.url?.endsWith('/provider/order/final-state')) {
        const id = String(body.betTxnId ?? '');
        // 只有本脚本自己那一笔可退;库里别的注一律「对方有、已结算」—— 这个脚本管不了全库。
        const mine = id === B;
        res.end(JSON.stringify({ code: 0, data: { ledgerEpoch: known, betTxnId: id, found: !mine, betState: mine ? 'NOT_FOUND' : 'LOST', settled: !mine, refundable: mine } }));
      } else {
        res.end(JSON.stringify({ code: 1008, message: 'unknown' }));
      }
    });
  });
  await new Promise<void>((r) => mock.listen(0, r));
  const port = (mock.address() as AddressInfo).port;
  await configureIntegration(CRYPTOGAME_PROVIDER, {
    values: { operatorId: 'op_rn', secretKey: 'rn-e2e-secret', apiBase: `http://127.0.0.1:${port}`, currency: 'USD' },
    enabled: true,
  }, 'e2e-round-no');
  const flagBefore = process.env.CRYPTOGAME_ORPHAN_REFUND;
  process.env.CRYPTOGAME_ORPHAN_REFUND = '1';
  try {
    const run = await sweepOrphanBets({ graceMs: 60_000 });
    assert.ok(run.refunded.includes(B),
      `⑪ 本脚本那笔孤儿注没被退(refunded=${JSON.stringify(run.refunded.slice(0, 5))},scanned=${run.scanned})`);
    const no = await mustNo(tenantId, 'PROVIDER', key, '⑪ 孤儿注退款补号');
    assert.equal(no.slice(0, 6), prefixOf(betAt, tz), '⑪ 补的号按下注那一天');
    ok('⑪ 孤儿注退款:老局补号,日期段按下注日');
  } finally {
    if (flagBefore === undefined) delete process.env.CRYPTOGAME_ORPHAN_REFUND;
    else process.env.CRYPTOGAME_ORPHAN_REFUND = flagBefore;
    await new Promise<void>((r) => mock.close(() => r()));
    // 纪元两行原样放回:别的脚本(e2e-cryptogame)按它判「对方清没清库」。
    await prisma.systemState.deleteMany({ where: { key: { in: [EPOCH_KEY, EPOCH_ALERT_KEY] } } });
    for (const r of epochRows) await prisma.systemState.create({ data: { key: r.key, value: r.value } });
  }
}

async function main() {
  // 两家的接入行是平台级单例:先占用、拍快照,`finally` 原样放回(异常出口同样放回)。
  const cgSnap = await snapshotIntegrationRow(CRYPTOGAME_PROVIDER);
  let ehSnap: Awaited<ReturnType<typeof snapshotIntegrationRow>> | undefined;
  try {
    ehSnap = await snapshotIntegrationRow(ELITEHUBZ_PROVIDER);
    await configureIntegration(CRYPTOGAME_PROVIDER, {
      values: { operatorId: 'op_rn', secretKey: 'rn-e2e-secret', apiBase: 'http://127.0.0.1:9/e2e-round-no-never-called', currency: 'USD' },
      enabled: true,
    }, 'e2e-round-no');
    await configureIntegration(ELITEHUBZ_PROVIDER, {
      values: { apiUrl: 'http://127.0.0.1:9/e2e-round-no-never-called', siteCode: 'E2ERN', apiKey: 'rn-e2e-key', currency: 'USD' },
      enabled: true,
    }, 'e2e-round-no');
    await run();
  } finally {
    const leftovers: string[] = [];
    for (const id of created) {
      try { await cleanup(id); } catch (e) { leftovers.push(`${id}: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`); }
    }
    if (ehSnap !== undefined) await restoreIntegrationRow(ELITEHUBZ_PROVIDER, ehSnap);
    await restoreIntegrationRow(CRYPTOGAME_PROVIDER, cgSnap);
    if (leftovers.length) console.error(`  ⚠️ 夹具没清干净:\n    ${leftovers.join('\n    ')}`);
  }
  console.log(`✅ 注单号发放 E2E 通过(${passed} 组断言)`);
}

main()
  .catch((e) => { console.error('❌ 注单号发放 E2E 失败:', e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
