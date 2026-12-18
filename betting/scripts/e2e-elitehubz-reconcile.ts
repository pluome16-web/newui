// EliteHubz **逐笔勾对与孤儿单核对** E2E(betting_test 专用,自带 mock 对手盘)。
//
// 覆盖 T13(PRD `2026-09-05-elitehubz-production-readiness.md` §3.7 B2)的完成判据:
//  ① 两边全等 → `CLEAN`
//  ② 对方多一局 → `DIFF`,且 `raw` 里**点得出是哪一局**、对方那一局的金额构成也在
//  ③ 我方多一局 → `DIFF`
//  ④ 金额不等 → `DIFF`,**两边金额都在 raw 里**
//  ⑤ 交易号:我方 `txRef` 由**真钱包**写出来(拼过的超集),对方给的是原始交易号 ——
//     拼过之后连得上;直接等值比会「全部对不上」
//  ⑥ 归日:局落在 GMT+0 日界附近时,**两边归到对方说的那一天**(不许各算各的)
//  ⑦ 「从未拉到对方单」的那一天 → **不落 `CLEAN`**
//  ⑧ 降级两向:有 🔴 → 亮且说得出是哪一类;全对 → **不亮**
//
// **不打对方真实接口**:全程只跟本进程起的 `http.createServer` 说话。
// **我方那一份账由真钱包写**(`ehDeduct` / `ehWin`)—— 这是交易号拼法唯一的真凭据:
// 拼法一漂,勾对当场报 `txAnchorMismatch`,而源码 grep 证明不了这件事(纪律 ②ˣ / ②⁗)。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-elitehubz-reconcile.ts
import assert from 'node:assert/strict';
import http from 'node:http';
import { prisma } from '../src/lib/prisma';
import { ELITEHUBZ_PROVIDER, ehCode } from '../src/lib/providerGames';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { ehDeduct, ehWin } from '../src/integrations/elitehubz/wallet';
import { ingestEhOrders } from '../src/lib/elitehubzOrders';
import { reconcileEhDay, runEhReconcile } from '../src/lib/elitehubzReconcile';
import { ehExpectedBetTxRef } from '../src/lib/elitehubzReconcileSpec';
import { DEGRADED_OF } from '../src/lib/cronDegraded';
import { snapshotIntegrationRow, restoreIntegrationRow, configureIntegration } from './providerIntegrationFixture';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let n = 0; const ok = (m: string) => { console.log('  ✓', m); n++; };

// ── 日期锚:固定在过去的一天,**不随今天漂**(时钟维度的教训:从 Date.now() 派生出
// 多个互相有约束的日期,会在月末那几天悄悄失效)。取数窗口是 D±2 天,所以本脚本写进
// 我方流水的 createdAt 一律显式钉在 D 上 —— 不靠「现在」,也就不怕跑到 UTC 日界上。
const D = '2026-08-20';
const D_NEXT = '2026-08-21';
const D_QUIET = '2026-08-18'; // 从来没拉过对方单的那一天
const EXT = 'E2ERC_MAIN';
const GAME = ehCode(EXT); // 平台码 eh:E2ERC_MAIN
const VENDOR = 'E2ERC';   // 对方 GameCode 的厂商段(下划线之前那一截)

const cents = (n: number) => BigInt(Math.round(n * 100));

/** mock 对方 Bet Data 的一局。字段名照对方文档。 */
function theirRound(o: {
  id: string; player: string; bet: string; win?: string; settleDate: string; txId: string;
}) {
  return {
    GameRoundId: o.id, PlayerCode: o.player, GameCode: EXT, Status: 'Complete',
    Date: `${o.settleDate}T03:00:00Z`, SettleDate: `${o.settleDate}T03:05:00Z`,
    Bet: o.bet, Win: o.win ?? '0', JackpotWin: '0', Gift: '0', Complete: true,
    Transactions: [{ TransactionId: o.txId, Type: 1, Amount: o.bet, Date: `${o.settleDate}T03:00:00Z` }],
  };
}

async function main() {
  assert.ok(Date.parse(`${D}T00:00:00Z`) < Date.now(), '日期锚必须在过去 —— 锚到未来时对方永远没有数据');
  const before = await snapshotIntegrationRow(ELITEHUBZ_PROVIDER);
  try {
    await scenarios();
  } finally {
    await restoreIntegrationRow(ELITEHUBZ_PROVIDER, before);
  }
  console.log(`\n✅ EliteHubz 逐笔勾对 E2E 全绿(${n} 条断言)`);
}

async function scenarios() {
  const stamp = Date.now();
  const tenant = await prisma.tenant.create({ data: { slug: `ehrc-${stamp}`, name: 'EH Reconcile E2E' } });
  const alice = await prisma.user.create({
    data: { tenantId: tenant.id, username: `ehrc-a-${stamp}`, passwordHash: 'x'.repeat(60) },
  });

  // ── mock 对方 Bet Data ──────────────────────────────────────────────────
  let pages: unknown[][] = [];
  const srv = http.createServer((req, res) => {
    let raw = ''; req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const b = JSON.parse(raw || '{}') as { PageNo?: number };
      res.setHeader('content-type', 'application/json');
      const total = pages.reduce((s, p) => s + p.length, 0);
      res.end(JSON.stringify({ Code: 0, Message: '', Value: { Data: pages[(b.PageNo ?? 1) - 1] ?? [], TotalCount: total } }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, r));
  const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;

  try {
    const cfg = await configureIntegration(ELITEHUBZ_PROVIDER, {
      values: { apiUrl: url, siteCode: 'e2erc', apiKey: 'k-e2e', currency: 'USD', platformApiUrl: '' },
      enabled: true,
    }, 'e2e-elitehubz-reconcile');
    assert.equal(cfg.configured, true, `前置:凭据没写成功(missing=${cfg.missing.join(',')})`);

    // 目录 + 上架 + 余额 —— 真钱包才收得下这几笔
    await prisma.providerGame.upsert({
      where: { provider_externalCode: { provider: ELITEHUBZ_PROVIDER, externalCode: EXT } },
      update: { enabled: true, upstreamEnabled: true, disabledReason: null },
      create: {
        provider: ELITEHUBZ_PROVIDER, code: GAME, externalCode: EXT, name: 'E2E 勾对用',
        category: 'egame', vendorCode: VENDOR, vendorName: 'E2E 假厂商',
      },
    });
    await prisma.tenantGame.upsert({
      where: { tenantId_gameCode: { tenantId: tenant.id, gameCode: GAME } },
      update: { allowed: true, published: true },
      create: { tenantId: tenant.id, gameCode: GAME, allowed: true, published: true },
    });
    await prisma.$transaction(async (tx) => {
      const u = await getOrCreateAccount(tx, { tenantId: tenant.id, type: 'USER', currency: 'USD', userId: alice.id });
      const ext = await getOrCreateAccount(tx, { tenantId: tenant.id, type: 'EXTERNAL', currency: 'USD' });
      await postJournal(tx, {
        repeatable: 'e2e 夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
        tenantId: tenant.id, type: 'DEPOSIT', reference: `seed:${alice.id}:${stamp}`,
        postings: [{ account: ext, amount: -cents(1000) }, { account: u, amount: cents(1000) }],
      });
    });

    /** 走**真钱包**下一注(可选再派一次彩),并把这几行的归属时刻钉到指定的 GMT+0 日子上。 */
    async function playRound(roundId: string, betTxId: string, bet: number, win?: { txId: string; amount: number }, day = D) {
      const base = { Currency: 'USD', PlayerCode: alice.id, GameCode: EXT, GameRoundId: roundId };
      const r = await ehDeduct({ ...base, Type: 1, TransactionId: betTxId, Amount: bet.toFixed(2) });
      assert.equal(r.code, 0, `前置:真钱包没收下这一注(${roundId})`);
      if (win) {
        const w = await ehWin({ ...base, Type: 2, TransactionId: win.txId, Amount: win.amount.toFixed(2) });
        assert.equal(w.code, 0, `前置:真钱包没收下这一笔派彩(${roundId})`);
      }
      // 我方流水的归窗时刻由 `createdAt` 决定,而钱包写的是「此刻」——
      // 钉死它,本脚本就与「现在几点、跨不跨 UTC 日界」完全无关。
      await prisma.providerTransaction.updateMany({
        where: { provider: ELITEHUBZ_PROVIDER, tenantId: tenant.id, roundRef: roundId },
        data: { createdAt: new Date(`${day}T12:00:00Z`) },
      });
    }

    const R_OK = `rc-ok-${stamp}`;       // 两边全等
    const R_DIFF = `rc-diff-${stamp}`;   // 金额不等
    const R_OURS = `rc-ours-${stamp}`;   // 我方有对方没有
    const R_THEIRS = `rc-theirs-${stamp}`; // 对方有我方没有(孤儿单)
    const R_EDGE = `rc-edge-${stamp}`;   // 日界那一局

    // ── ① 两边全等 → CLEAN ────────────────────────────────────────────────
    await playRound(R_OK, `t-${R_OK}`, 10, { txId: `w-${R_OK}`, amount: 4 });
    pages = [[theirRound({ id: R_OK, player: alice.id, bet: '10.00', win: '4.00', settleDate: D, txId: `t-${R_OK}` })]];
    await ingestEhOrders(D, D);
    let day = await reconcileEhDay(D, { pulledDay: D });
    assert.equal(day.counts.matched, 1, '① 两边全等 → matched');
    assert.equal(day.diffFlag, 'CLEAN', '① 当日落 CLEAN');
    assert.equal(day.red, 0, '① 没有 🔴');
    ok('①两边全等 → matched,当日 CLEAN');

    // ── ⑤ 交易号:我方 txRef 是拼过的超集,直接等值比会全部对不上 ────────────
    {
      const row = await prisma.providerTransaction.findFirst({
        where: { provider: ELITEHUBZ_PROVIDER, tenantId: tenant.id, roundRef: R_OK, type: 'BET' },
      });
      const order = await prisma.providerBetOrder.findFirst({
        where: { provider: ELITEHUBZ_PROVIDER, orderId: R_OK },
      });
      assert.ok(row && order, '⑤ 前置:两边各有一行');
      assert.equal(order!.betTxnId, `t-${R_OK}`, '⑤ 第二份账里存的是对方的**原始**交易号');
      assert.notEqual(order!.betTxnId, row!.txRef,
        '⑤ 前置:原始交易号与我方 txRef 本来就不相等 —— 直接等值比必然「全部对不上」');
      assert.equal(ehExpectedBetTxRef(EXT, order!.orderId, order!.betTxnId), row!.txRef,
        `⑤ **拼出来的要等于真钱包写的那个 txRef**(实际 ours=${row!.txRef})`);
      assert.equal(day.counts.txAnchorMismatch, 0, '⑤ 勾对里锚点连得上,不是靠局号蒙的');
    }
    ok('⑤对方原始交易号拼成我方 txRef 后对得上(拼法由真钱包写出来的行反证)');

    // ── ④ 金额不等 → DIFF,两边金额都在 raw 里 ─────────────────────────────
    await playRound(R_DIFF, `t-${R_DIFF}`, 20, { txId: `w-${R_DIFF}`, amount: 5 });
    pages = [[
      theirRound({ id: R_OK, player: alice.id, bet: '10.00', win: '4.00', settleDate: D, txId: `t-${R_OK}` }),
      theirRound({ id: R_DIFF, player: alice.id, bet: '20.00', win: '77.00', settleDate: D, txId: `t-${R_DIFF}` }),
    ]];
    await ingestEhOrders(D, D);
    day = await reconcileEhDay(D, { pulledDay: D });
    assert.equal(day.counts.amountDiff, 1, '④ 金额不等算一局');
    assert.equal(day.diffFlag, 'DIFF', '④ 当日落 DIFF');
    {
      const raw = await rawOf(D);
      const e = raw.entries.find((x) => x.orderId === R_DIFF);
      assert.ok(e, '④ **raw 里点得出是哪一局**');
      assert.equal(e!.cls, 'amountDiff');
      assert.equal(e!.ours!.payout, '500', '④ 我方派彩在 raw 里');
      assert.equal(e!.theirs!.payout, '7700', '④ 对方派彩也在 raw 里(两边都要看得到)');
    }
    ok('④金额不等 → DIFF,且 raw 里两边金额都在、点得出是哪一局');

    // ── ③ 我方有对方没有 → DIFF,但**不是 🔴** ─────────────────────────────
    await playRound(R_OURS, `t-${R_OURS}`, 30);
    day = await reconcileEhDay(D, { pulledDay: D });
    assert.equal(day.counts.oursOnly, 1, '③ 我方多一局');
    assert.equal(day.diffFlag, 'DIFF');
    assert.equal(day.red, 1, '③ 🟡 不进 🔴 计数(🔴 只有上一步那条 amountDiff)');
    {
      const raw = await rawOf(D);
      const e = raw.entries.find((x) => x.roundRef === R_OURS);
      assert.ok(e && e.cls === 'oursOnly' && e.theirs === null, '③ raw 里点得出是哪一局,且对方那格是空的');
    }
    ok('③我方有对方没有 → DIFF 且点得出是哪一局,但不计入 🔴');

    // ── ② 对方有我方没有(孤儿单)→ DIFF + 🔴 ──────────────────────────────
    pages = [[
      theirRound({ id: R_OK, player: alice.id, bet: '10.00', win: '4.00', settleDate: D, txId: `t-${R_OK}` }),
      theirRound({ id: R_DIFF, player: alice.id, bet: '20.00', win: '77.00', settleDate: D, txId: `t-${R_DIFF}` }),
      theirRound({ id: R_THEIRS, player: alice.id, bet: '9.00', win: '3.00', settleDate: D, txId: `t-${R_THEIRS}` }),
    ]];
    await ingestEhOrders(D, D);
    day = await reconcileEhDay(D, { pulledDay: D });
    assert.equal(day.counts.theirsOnly, 1, '② 对方多一局');
    assert.equal(day.red, 2, '② 🔴 = 孤儿单 + 金额不等');
    {
      const raw = await rawOf(D);
      const e = raw.entries.find((x) => x.orderId === R_THEIRS);
      assert.ok(e, '② raw 里点得出是哪一局');
      assert.equal(e!.cls, 'theirsOnly');
      assert.equal(e!.ours, null, '② 我方那格是空的 —— 这一笔我方一分没记');
      assert.deepEqual({ b: e!.theirs!.bet, p: e!.theirs!.payout }, { b: '900', p: '300' },
        '② 对方这一局的金额构成留在 raw 里(孤儿单要看的就是这一格)');
    }
    ok('②对方有我方没有 → DIFF + 🔴,raw 里带着对方那一局的金额构成');

    // ── ⑥ 归日:日界那一局两边归到**对方说的那一天** ────────────────────────
    // 我方 D 那天落库,对方把它结算在 D+1。各算各的话:D 多一条「我方有对方没有」、
    // D+1 多一条「对方有我方没有」—— 而金额侧完全正常,没有任何报错。
    await playRound(R_EDGE, `t-${R_EDGE}`, 8, { txId: `w-${R_EDGE}`, amount: 2 }, D);
    await prisma.providerTransaction.updateMany({
      where: { provider: ELITEHUBZ_PROVIDER, tenantId: tenant.id, roundRef: R_EDGE },
      data: { createdAt: new Date(`${D}T23:50:00Z`) },
    });
    pages = [[theirRound({ id: R_EDGE, player: alice.id, bet: '8.00', win: '2.00', settleDate: D_NEXT, txId: `t-${R_EDGE}` })]];
    await ingestEhOrders(D_NEXT, D_NEXT);

    const dayEdge = await reconcileEhDay(D_NEXT, { pulledDay: D_NEXT });
    assert.equal(dayEdge.counts.matched, 1, '⑥ 在**对方说的那一天**对上了');
    assert.equal(dayEdge.counts.oursOnly, 0, '⑥ D+1 没有多出「我方有对方没有」');
    assert.equal(dayEdge.diffFlag, 'CLEAN', '⑥ D+1 干净');

    day = await reconcileEhDay(D, { pulledDay: D });
    assert.equal(
      (await rawOf(D)).entries.filter((x) => x.roundRef === R_EDGE || x.orderId === R_EDGE).length, 0,
      '⑥ 日界那一局**不出现在 D 的差异清单里** —— 归日跟着对方走,不是我方各算一次',
    );
    ok('⑥日界那一局:两边归到对方说的那一天,D 与 D+1 都没有假差异');

    // ── ⑦ 从未拉到对方单的那一天 → 不落 CLEAN ──────────────────────────────
    const quiet = await reconcileEhDay(D_QUIET, { pulledDay: null });
    assert.equal(quiet.theirPulled, false, '⑦ 前置:这一天确实没拉到过对方单');
    assert.equal(quiet.diffFlag, 'UNCHECKED', '⑦ **不许落 CLEAN** —— 绿灯骗人比红灯误报糟得多');
    const quietRow = await prisma.providerDailyStatement.findUnique({
      where: { provider_settleDate: { provider: ELITEHUBZ_PROVIDER, settleDate: D_QUIET } },
    });
    assert.equal(quietRow?.diffFlag, 'UNCHECKED', '⑦ 库里那一行也是 UNCHECKED,不是默认的 CLEAN');
    assert.equal(quietRow?.pulledAt, null, '⑦ 没拉到就不许写 pulledAt(下一轮还要按「没核过」处理)');
    ok('⑦「从未拉到对方单」的那一天落 UNCHECKED,不是 CLEAN');

    // ── ⑧ 降级两向 ────────────────────────────────────────────────────────
    const judge = DEGRADED_OF['elitehubz-betdata-pull'];
    const shell = (reconcile: unknown) => ({
      ingest: {
        fetched: 1, pages: 1, stored: 1, updated: 0, unknownPlayer: 0, malformed: 0, missingBetTxn: 0,
        tamperCount: 0, nonTerminal: 0, dayFallback: 0, residualTenThousandths: 0, giftCents: '0',
        base: { url, field: 'apiUrl' }, window: { from: D, to: D },
      },
      pruned: { deleted: 0, cutoff: `${D}T00:00:00.000Z` },
      reconcile,
    });
    // 真跑一轮 runEhReconcile —— 这一轮回看的三天里没有我方这批数据(锚在 8 月),
    // 所以它是「什么问题都没有」的形状,正好验「正常的不许黄」。
    const quietSummary = await runEhReconcile(new Date(), { pulledDay: null });
    assert.equal(quietSummary.red, 0, '⑧ 前置:回看那几天没有 🔴');
    assert.equal(judge(shell(quietSummary)), null, '⑧ **全对 → 不亮**(否则这一行会永远黄着)');

    const redSummary = { ...quietSummary, red: 2, theirsOnly: 1, amountDiff: 1 };
    const msg = judge(shell(redSummary));
    assert.ok(msg, '⑧ 有 🔴 必须亮');
    assert.match(msg!, /对方账上有、我方一分没记/, '⑧ 文案说得出是哪一类');
    assert.match(msg!, /两边金额不等/, '⑧ 两类分得开');
    assert.equal(judge(shell({ ...quietSummary, oursOnly: 9 })), null,
      '⑧ 只有 🟡(在途局是常态)**不许亮** —— 亮了这一行每天都黄,整页就没人看了');
    ok('⑧降级两向:有 🔴 亮且说得出是哪一类,全对 / 只有 🟡 都不亮');
  } finally {
    srv.close();
    await prisma.providerBetOrder.deleteMany({ where: { provider: ELITEHUBZ_PROVIDER, tenantId: tenant.id } });
    await prisma.providerDailyStatement.deleteMany({
      where: { provider: ELITEHUBZ_PROVIDER, settleDate: { in: [D_QUIET, '2026-08-19', D, D_NEXT] } },
    });
    await prisma.providerTransaction.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.tenantGame.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.providerGame.deleteMany({ where: { provider: ELITEHUBZ_PROVIDER, externalCode: EXT } });
    await prisma.posting.deleteMany({ where: { journalEntry: { tenantId: tenant.id } } });
    await prisma.journalEntry.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.account.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.user.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.tenant.deleteMany({ where: { id: tenant.id } });
  }
}

interface RawEntry {
  cls: string; orderId: string | null; roundRef: string | null;
  ours: { bet: string; payout: string } | null;
  theirs: { bet: string; payout: string; result: string | null } | null;
}

/** 当日 `ProviderDailyStatement.raw.reconcile` —— 证据链就在这里,页面与人都读它。 */
async function rawOf(settleDate: string): Promise<{ entries: RawEntry[]; counts: Record<string, number> }> {
  const row = await prisma.providerDailyStatement.findUnique({
    where: { provider_settleDate: { provider: ELITEHUBZ_PROVIDER, settleDate } },
    select: { raw: true },
  });
  const rec = (row?.raw as { reconcile?: { entries?: RawEntry[]; counts?: Record<string, number> } } | null)?.reconcile;
  assert.ok(rec, `当日 ${settleDate} 的 raw.reconcile 没写进去 —— 证据链断了,页面上只剩一个红字没有明细`);
  return { entries: rec!.entries ?? [], counts: rec!.counts ?? {} };
}

main().then(() => prisma.$disconnect()).catch(async (e) => {
  console.error('\n❌', e);
  await prisma.$disconnect();
  process.exit(1);
});
