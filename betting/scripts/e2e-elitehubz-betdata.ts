// EliteHubz **注单拉取与冻结归档** E2E(betting_test 专用,自带 mock 对手盘)。
//
// 覆盖 T12(PRD `2026-09-05-elitehubz-production-readiness.md` §3.7 B1)的完成判据:
//  ① 两页数据 → 落库行数 = 局数,**第二页里的局也要落库**(翻页真的翻了)
//  ② 同一局第二次拉到**相同**金额 → 幂等、零新增、tamperCount=0
//  ③ 同一局第二次拉到**不同**金额 → **不覆盖**、tamperCount=1、当日 ProviderDailyStatement 记一笔
//  ④ 非终态(Ongoing)局落库但**不冻结**,后续结清时更新 —— 不算篡改(否则每天一条假警报)
//  ⑤ PlayerCode 认不出 → **不落行**且 unknownPlayer 计数(静默丢弃是最坏形态)
//  ⑥ 金额四位小数 → 分级 BigInt(P-10),尾差进 summary
//  ⑦ 基地址:未配 platformApiUrl 用 apiUrl;配了用配的;**失败消息里看得出用的是哪一个**
//  ⑧ 拉取失败 → runEhBetdataPull **抛**(调度器据此写 ok:false = 红灯),而保留期清理照跑
//
// **不打对方真实接口**:全程只跟本进程起的 `http.createServer` 说话(照
// `e2e-cryptogame-settlement.ts:39` 的形状)。本机凭据不拿去打第三方。
//
// 夹具纪律:租户自建、跑完删掉;供应商接入行是全库唯一一行,进门拍快照(内含占用标记)、
// `finally` 原样放回(见 providerIntegrationFixture)。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-elitehubz-betdata.ts
import assert from 'node:assert/strict';
import http from 'node:http';
import { prisma } from '../src/lib/prisma';
import { ELITEHUBZ_PROVIDER } from '../src/lib/providerGames';
import {
  ingestEhOrders, pruneEhOrders, runEhBetdataPull, mapEhRounds, ehSettleDay,
} from '../src/lib/elitehubzOrders';
import { betdataBase } from '../src/integrations/elitehubz/betdata';
import { snapshotIntegrationRow, restoreIntegrationRow, configureIntegration } from './providerIntegrationFixture';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let n = 0; const ok = (m: string) => { console.log('  ✓', m); n++; };

/** 一局的构造器 —— 只写与本条断言相关的字段,其余走默认,免得每条用例抄一大坨。 */
function round(o: {
  id: string; player: string; bet: string; win?: string; jackpot?: string; gift?: string;
  status?: string; game?: string; settleDate: string; txId?: string;
}) {
  return {
    GameRoundId: o.id,
    PlayerCode: o.player,
    GameCode: o.game ?? 'JILI_SuperAce',
    Status: o.status ?? 'Complete',
    Date: `${o.settleDate}T03:00:00Z`,
    SettleDate: `${o.settleDate}T03:05:00Z`,
    Bet: o.bet,
    Win: o.win ?? '0',
    JackpotWin: o.jackpot ?? '0',
    Gift: o.gift ?? '0',
    Complete: (o.status ?? 'Complete') === 'Complete',
    Transactions: [
      { TransactionId: o.txId ?? `tx-${o.id}-bet`, Type: 1, Amount: o.bet, Date: `${o.settleDate}T03:00:00Z` },
      { TransactionId: `tx-${o.id}-win`, Type: 2, Amount: o.win ?? '0', Date: `${o.settleDate}T03:05:00Z` },
    ],
  };
}

async function main() {
  const before = await snapshotIntegrationRow(ELITEHUBZ_PROVIDER);
  try {
    await scenarios();
  } finally {
    await restoreIntegrationRow(ELITEHUBZ_PROVIDER, before);
  }
  console.log(`\n✅ EliteHubz 注单拉取 E2E 全绿(${n} 条断言)`);
}

async function scenarios() {
  const stamp = Date.now();

  // ── 日期锚:钉在**过去且同一个自然月内**的一天(时钟维度的教训:从 Date.now() 派生出
  // 多个互相有约束的日期,会在月末那几天悄悄失效)。保留期是 180 天,所以主场景那天
  // 必须落在保留期**内**,否则第 ⑧ 步的清理会把它一起删掉,而断言看起来像「落库失败」。
  const D = new Date(Date.UTC(2026, 8, 5)); // 2026-09-05,固定,不随今天漂
  const DAY = D.toISOString().slice(0, 10);
  assert.ok(D.getTime() < Date.now(), '日期锚必须在过去 —— 否则拉的是「未来那天」,对方永远没有数据');
  // 主场景那天要在保留期内(180 天),不然第 ⑧ 步的清理会连它一起删
  assert.ok(Date.now() - D.getTime() < 180 * 86_400_000,
    '日期锚已超出 180 天保留期 —— 本脚本的锚该往后挪了(现在它会被自己的清理删掉,而断言会指向落库)');

  // ── 自建租户 + 玩家,跑完删掉 ────────────────────────────────────────────
  const tenant = await prisma.tenant.create({ data: { slug: `ehbd-${stamp}`, name: 'EH BetData E2E' } });
  const mkUser = (nm: string) => prisma.user.create({
    data: { tenantId: tenant.id, username: `${nm}-${stamp}`, passwordHash: 'x'.repeat(60) },
  });
  const alice = await mkUser('ehbd-a');
  const bob = await mkUser('ehbd-b');

  // ── mock 对方 Bet Data ──────────────────────────────────────────────────
  // `pages` 是「这一轮对方要返回哪几页」;`fail` 非空时整个接口报错(第 ⑧ 步用)。
  let pages: unknown[][] = [];
  let fail: number | null = null;
  let hits: { url: string; host: string }[] = [];
  const handler: http.RequestListener = (req, res) => {
    let raw = ''; req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      hits.push({ url: req.url ?? '', host: req.headers.host ?? '' });
      const b = JSON.parse(raw || '{}') as { PageNo?: number };
      res.setHeader('content-type', 'application/json');
      if (fail !== null) return res.end(JSON.stringify({ Code: fail, Message: 'mock 拒绝' }));
      const total = pages.reduce((s, p) => s + p.length, 0);
      const data = pages[(b.PageNo ?? 1) - 1] ?? [];
      res.end(JSON.stringify({ Code: 0, Message: '', Value: { Data: data, TotalCount: total } }));
    });
  };
  const srvA = http.createServer(handler);   // 「接口地址」那台
  const srvB = http.createServer(handler);   // 「报表接口地址」那台
  await new Promise<void>((r) => srvA.listen(0, r));
  await new Promise<void>((r) => srvB.listen(0, r));
  const urlA = `http://127.0.0.1:${(srvA.address() as { port: number }).port}`;
  const urlB = `http://127.0.0.1:${(srvB.address() as { port: number }).port}`;

  const configure = (platformApiUrl: string) => configureIntegration(ELITEHUBZ_PROVIDER, {
    values: { apiUrl: urlA, siteCode: 'e2esite', apiKey: 'k-e2e', currency: 'USD', platformApiUrl },
    enabled: true,
  }, 'e2e-elitehubz-betdata');

  try {
    await configure('');

    // ── ⓪ 纯映射层:喂对方文档里的响应形状,不喂我自己想的形状 ───────────────
    // (教训 L-07:守卫喂错形状会让判定恒空而全绿,所以这一条与落库分开验。)
    {
      const m = mapEhRounds([
        round({ id: 'x1', player: 'p', bet: '12.3456', win: '1.0000', jackpot: '0.5000', gift: '2.0000', settleDate: DAY }),
      ]);
      assert.equal(m.rounds.length, 1, '映射:一条 = 一局');
      // 12.3456 → 1234.56 分 → 四舍五入 1235,残差 −44 万分位(P-10)
      assert.equal(m.rounds[0].betAmount, 1235n, '映射:四位小数按 P-10 折成整分(12.3456 → 1235)');
      assert.equal(m.rounds[0].payout, 150n, '映射:payout = Win + JackpotWin(1.00 + 0.50)');
      assert.equal(m.rounds[0].giftCents, 200n, '映射:Gift 单列,**不并进 payout**');
      assert.notEqual(m.rounds[0].residualTenThousandths, 0, '映射:四位小数的尾差非零且被带出来了(P-10)');
      assert.equal(m.rounds[0].betTxnId, 'tx-x1-bet', '映射:betTxnId 取局内首笔 Bet(Type=1)的交易号');
      ok('映射层:局级金额 / Gift 不并入派彩 / 四位小数尾差 / 首笔 Bet 交易号');
    }

    // ── ① 两页 → 行数 = 局数,第二页里的局也落库 ──────────────────────────
    pages = [
      [round({ id: `r1-${stamp}`, player: alice.id, bet: '10.00', win: '4.00', settleDate: DAY }),
       round({ id: `r2-${stamp}`, player: bob.id, bet: '20.00', win: '0', settleDate: DAY })],
      [round({ id: `r3-${stamp}`, player: alice.id, bet: '30.00', win: '99.00', settleDate: DAY })],
    ];
    hits = [];
    let s = await ingestEhOrders(DAY, DAY);
    assert.equal(s.pages, 2, '分页:真的翻到了第二页');
    assert.equal(hits.length, 2, '分页:确实发了两次请求');
    assert.equal(s.fetched, 3, '拉到 3 局');
    assert.equal(s.stored, 3, '落库 3 局');
    const rows = await prisma.providerBetOrder.findMany({ where: { tenantId: tenant.id }, orderBy: { orderId: 'asc' } });
    assert.equal(rows.length, 3, '落库行数 = 局数');
    const r3 = rows.find((r) => r.orderId === `r3-${stamp}`);
    assert.ok(r3, '**第二页里的那一局也落库了**(只翻第一页的话这条会红)');
    assert.equal(r3!.betAmount, 3000n, '第二页那一局的金额对');
    assert.equal(r3!.settleDate.getTime(), ehSettleDay(new Date(`${DAY}T03:05:00Z`)).getTime(),
      '归日按对方 SettleDate 的 GMT+0 自然日(P-11)');
    assert.equal(rows.every((r) => r.provider === ELITEHUBZ_PROVIDER), true, 'provider 列写的是 elitehubz');
    assert.equal(rows.every((r) => r.tenantId === tenant.id), true, '租户由 PlayerCode 反查我方 user 行得出,不信对方');
    ok('①两页数据全部落库,第二页那一局在库里,归日按对方 SettleDate');

    // ── ② 幂等:同样的数据再拉一次 —— 零新增、零篡改 ───────────────────────
    s = await ingestEhOrders(DAY, DAY);
    assert.equal(s.stored, 0, '幂等:第二次拉到相同金额,零新增行');
    assert.equal(s.tamperCount, 0, '幂等:相同金额**不算篡改**');
    assert.equal(await prisma.providerBetOrder.count({ where: { tenantId: tenant.id } }), 3, '库里仍是 3 行');
    ok('②同一局第二次拉到相同金额 → 幂等,零新增,tamperCount=0');

    // ── ③ 冻结:同一局第二次拉到**不同**金额 → 不覆盖 + tamperCount ────────
    pages = [[round({ id: `r1-${stamp}`, player: alice.id, bet: '10.00', win: '4444.00', settleDate: DAY })]];
    s = await ingestEhOrders(DAY, DAY);
    assert.equal(s.tamperCount, 1, '③ tamperCount = 1');
    assert.equal(s.stored, 0, '③ 篡改的那一局没有被当成新行插进去');
    const r1 = await prisma.providerBetOrder.findFirst({ where: { tenantId: tenant.id, orderId: `r1-${stamp}` } });
    assert.equal(r1!.payout, 400n, '③ **库里仍是首次拉到的值** —— 没有被覆盖(这一条是「拉到即冻结」的全部内容)');
    const stmt = await prisma.providerDailyStatement.findUnique({
      where: { provider_settleDate: { provider: ELITEHUBZ_PROVIDER, settleDate: DAY } },
    });
    assert.equal(stmt?.tamperCount, 1, '③ 当日 ProviderDailyStatement.tamperCount 记了一笔(PRD §3.7 B1)');
    ok('③同一局第二次拉到不同金额 → 不覆盖 + tamperCount=1 + 当日对账单记一笔');

    // ── ④ 非终态局:落库但不冻结,结清时更新 —— 不算篡改 ───────────────────
    // 反面就是**每天一条假警报**:拉前一日时对方还没结的局是常态,把它也冻结的话,
    // 它一结束就被报成「对方改了历史」,而一页里有一行永远亮着的警报,整页就没人看了。
    const ongoing = `r4-${stamp}`;
    pages = [[round({ id: ongoing, player: bob.id, bet: '5.00', win: '0', status: 'Ongoing', settleDate: DAY })]];
    s = await ingestEhOrders(DAY, DAY);
    assert.equal(s.stored, 1, '④ 非终态局照样落库(不落的话它永远进不了第二份账)');
    assert.equal(s.nonTerminal, 1, '④ 非终态计数进了 summary');
    pages = [[round({ id: ongoing, player: bob.id, bet: '5.00', win: '77.00', status: 'Complete', settleDate: DAY })]];
    s = await ingestEhOrders(DAY, DAY);
    assert.equal(s.tamperCount, 0, '④ 非终态局后来结清 → **不是篡改**');
    assert.equal(s.updated, 1, '④ 它被更新了');
    const r4 = await prisma.providerBetOrder.findFirst({ where: { tenantId: tenant.id, orderId: ongoing } });
    assert.equal(r4!.payout, 7700n, '④ 结清后的派彩写进去了');
    assert.equal(r4!.result, 'Complete', '④ 状态原样透传');
    ok('④Ongoing 局落库不冻结,结清时更新且不计篡改(否则每天一条假警报)');

    // ── ⑤ 认不出玩家:不落行,但**必须计数**(静默丢弃是最坏形态)────────────
    const ghost = `r5-${stamp}`;
    pages = [[round({ id: ghost, player: 'nobody-does-not-exist', bet: '1.00', settleDate: DAY })]];
    s = await ingestEhOrders(DAY, DAY);
    assert.equal(s.unknownPlayer, 1, '⑤ unknownPlayer 计了 1 —— 它出现在 summary 里,不是被悄悄吞掉');
    assert.equal(s.stored, 0, '⑤ 认不出主人的局不落行');
    assert.equal(await prisma.providerBetOrder.count({ where: { orderId: ghost } }), 0, '⑤ 库里确实没有这一行');
    ok('⑤PlayerCode 认不出 → 不落行且 unknownPlayer≥1(不是静默丢弃)');

    // ── ⑥ 基地址:未配 platformApiUrl 用 apiUrl ────────────────────────────
    assert.equal(betdataBase().field, 'apiUrl', '⑥ 未配报表地址 → 回落「接口地址」');
    assert.equal(betdataBase().url, urlA, '⑥ 回落到的就是 apiUrl 那台');
    assert.equal(s.base.field, 'apiUrl', '⑥ 这一轮用的是哪个字段进了 summary(排「拉不到」的第一件事)');

    // 配上 platformApiUrl → 请求要真的落到**另一台**上
    await configure(urlB);
    assert.equal(betdataBase().field, 'platformApiUrl', '⑥ 配了报表地址 → 用配的');
    hits = [];
    pages = [[round({ id: `r6-${stamp}`, player: alice.id, bet: '2.00', settleDate: DAY })]];
    s = await ingestEhOrders(DAY, DAY);
    assert.equal(s.base.url, urlB, '⑥ summary 里记的是报表地址那台');
    assert.equal(hits.length, 1, '⑥ 请求确实发出去了');
    assert.equal(hits[0].host, urlB.replace('http://', ''), '⑥ **请求真的打到了报表地址那台**,不只是 summary 写着');
    assert.match(hits[0].url, /\/api\/rp\/reports\/e2esite\/betdata$/, '⑥ 路径带 siteCode,与对方文档一致');
    ok('⑥基地址:未配回落 apiUrl、配了用 platformApiUrl,且请求真的打到那一台');

    // ── ⑦ 失败消息说得出用的是哪个基地址、来自哪个字段 ──────────────────────
    fail = 907;
    let msg = '';
    await ingestEhOrders(DAY, DAY).catch((e: Error) => { msg = e.message; });
    assert.ok(msg, '⑦ 拉取失败要抛');
    assert.ok(msg.includes(urlB), `⑦ 失败消息里有本次用的基地址(实际:${msg})`);
    assert.ok(msg.includes('报表接口地址') && !msg.includes('已回落'),
      `⑦ 失败消息里说得出它来自哪一格,且没写成「回落」(实际:${msg})`);
    // 回落那一路的消息要说出「回落了」,否则运营会以为报表地址已经生效
    await configure('');
    msg = '';
    await ingestEhOrders(DAY, DAY).catch((e: Error) => { msg = e.message; });
    assert.ok(msg.includes(urlA) && msg.includes('未配报表接口地址'),
      `⑦ 回落时的失败消息要说明「用的是接口地址、因为报表地址没配」(实际:${msg})`);
    ok('⑦拉取失败的消息里带着这次用的基地址与它来自哪一格');

    // ── ⑧ 拉取失败 → 任务体**抛**(红灯),而保留期清理照跑 ────────────────
    // `cryptogame-order-pull` 当年就是两段各自 catch → 外层恒记 ok → 服务状况页恒绿。
    const expired = `r-old-${stamp}`;
    await prisma.providerBetOrder.create({
      data: {
        provider: ELITEHUBZ_PROVIDER, tenantId: tenant.id, userId: alice.id,
        orderId: expired, roundRef: expired, gameCode: 'JILI_X', betTxnId: 'tx-old',
        betAmount: 100n, payout: 0n,
        betTime: new Date('2020-01-01T00:00:00Z'), settleDate: new Date('2020-01-01T00:00:00Z'),
      },
    });
    let threw = '';
    await runEhBetdataPull(new Date()).catch((e: Error) => { threw = e.message; });
    assert.ok(threw, '⑧ **拉取失败必须抛穿任务体** —— 不抛的话调度器记 ok:true,服务状况页恒绿');
    assert.ok(threw.includes(urlA), '⑧ 抛出来的消息里同样带着基地址');
    assert.equal(await prisma.providerBetOrder.count({ where: { orderId: expired } }), 0,
      '⑧ 拉取挂了,**保留期清理照样跑完了**(一段挂了另一段照跑)');
    ok('⑧拉取失败 → 任务体抛(红灯),而保留期清理照跑');

    // 清理本身:保留期内的行一个都不许删
    fail = null;
    const kept = await pruneEhOrders(new Date());
    assert.equal(kept.deleted, 0, '⑨ 保留期内的注单一行都没被删');
    assert.ok(await prisma.providerBetOrder.count({ where: { tenantId: tenant.id } }) > 0, '⑨ 主场景那几行还在');
    ok('⑨保留期清理只删过期行,保留期内的一行不动');
  } finally {
    srvA.close(); srvB.close();
    await prisma.providerBetOrder.deleteMany({ where: { tenantId: tenant.id } });
    // 这一天的对账单行是本脚本造的(provider+settleDate 是主键,没有租户维度)——
    // 只删本脚本用的那一个日期键,不按 provider 整批删。
    await prisma.providerDailyStatement.deleteMany({ where: { provider: ELITEHUBZ_PROVIDER, settleDate: DAY } });
    await prisma.user.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.tenant.deleteMany({ where: { id: tenant.id } });
  }
}

main().then(() => prisma.$disconnect()).catch(async (e) => {
  console.error('\n❌', e);
  await prisma.$disconnect();
  process.exit(1);
});
