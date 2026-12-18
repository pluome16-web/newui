import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ordersFromTransactions, decimalToCents, type TheirTxn } from '../src/lib/cryptogameOrders';
import { DEGRADED_OF } from '../src/lib/cronDegraded';
import { fnBody } from './sliceAt';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

// cryptogame 注单明细:每日常态从 `recon/orders` 换到 `recon/transactions`(2026-09-05,T01)。
//
// 红灯的根因在我方:`recon/orders` 只支持按局号查、无日期区间、无分页(对方第十五轮答复,
// r16 第 6 条),而 `pullTheirOrders` 一直在拿 from/to 打它、还不带 gameCode →
// 对方回「未知游戏码: null」。本文件钉三件事:
//   ① 映射喂的是**对方 r16 里说的真实响应形状**(与 `cryptogameRecon.TheirTx` 同源的交易流水,
//      逐笔挂订单级 betType/betValue/odds/payout/result),不是自己想的形状(L-07);
//   ② 押注字段缺席**不算失败、也不许静默**:落 null + 计数 + 黄灯;三向证伪(错→红 · 缺→黄 · 正常→不黄);
//   ③ 接线:拉取真的打 transactions、ingest 真的把计数接进 summary(纪律 ②⁗:纯函数对了,接错地方故障形态一样)。

/**
 * r16 第 6 条描述的 `recon/transactions` 响应(`cgReconPost` 已剥掉 `{code,data}` 外壳):
 * `{ items, nextCursor, hasMore }`;items 逐笔 = `TheirTx` 基础字段 + 订单级字段;
 * WIN 以 `referenceTransactionId` 回指原 BET(r7 §③),金额是 ≤2 位小数的十进制串(Q21)。
 */
const R16_PAGE: { items: TheirTxn[]; nextCursor: string | null; hasMore: boolean } = {
  items: [
    // 一注齐全的(押注字段都在)
    {
      transactionId: 'PLB-1001', type: 'BET', amount: '11.00', status: 'CONFIRMED',
      playerId: 'u_alice', gameCode: 'cryptobaccarat', roundId: '280712', settleDate: '2026-09-04',
      txTime: '2026-09-04T12:00:00.000Z',
      orderId: 'ORD-1001', betType: 'BANKER', betValue: 'B', odds: '1.95', payout: '21.45', result: 'WIN',
      betTime: '2026-09-04T12:00:00.000Z', settleTime: '2026-09-04T12:00:30.000Z',
    },
    { transactionId: 'PLW-1001', type: 'WIN', amount: '21.45', status: 'CONFIRMED',
      playerId: 'u_alice', gameCode: 'cryptobaccarat', roundId: '280712', referenceTransactionId: 'PLB-1001',
      txTime: '2026-09-04T12:00:31.000Z' },
    // 押注字段缺席的那一类(r1 Q12 的四款之一);没给 orderId / betTime / settleTime
    {
      transactionId: 'PLB-2002', type: 'BET', amount: '3.5', status: 'CONFIRMED',
      playerId: 'u_bob', gameCode: 'pachinko', roundId: '280713', settleDate: '2026-09-04',
      txTime: '2026-09-04T13:00:00.000Z', payout: '0.00', result: 'LOSE',
    },
    { transactionId: 'PLW-2002', type: 'WIN', amount: '0.00', status: 'CONFIRMED',
      playerId: 'u_bob', gameCode: 'pachinko', roundId: '280713', referenceTransactionId: 'PLB-2002',
      txTime: '2026-09-04T13:00:45.000Z' },
    // 回滚不是注
    { transactionId: 'PLR-3003', type: 'ROLLBACK', amount: '5.00', status: 'CONFIRMED',
      playerId: 'u_bob', gameCode: 'pachinko', roundId: '280714', referenceTransactionId: 'PLB-3003',
      txTime: '2026-09-04T14:00:00.000Z' },
    // 未成局的注不映射
    { transactionId: 'PLB-4004', type: 'BET', amount: '9.00', status: 'PENDING',
      playerId: 'u_bob', gameCode: 'pachinko', roundId: '280715', txTime: '2026-09-04T15:00:00.000Z' },
  ],
  nextCursor: null,
  hasMore: false,
};

const mapped = () => ordersFromTransactions(R16_PAGE.items);
const full = () => {
  const o = mapped().orders.find((x) => x.betTxnId === 'PLB-1001');
  assert.ok(o, '齐全的那一注没被映射出来');
  return o;
};
const bare = () => {
  const o = mapped().orders.find((x) => x.betTxnId === 'PLB-2002');
  assert.ok(o, '押注字段缺席的那一注没被映射出来 —— 缺字段不许当失败丢掉');
  return o;
};

// ── ① 逐字段(纪律 ②⁷:一个字段一条,合并成 deepEqual 的话看不出是哪个漂了)────────

test('映射 · orderId 取对方的 orderId', () => assert.equal(full().orderId, 'ORD-1001'));
test('映射 · roundRef 取 roundId', () => assert.equal(full().roundId, '280712'));
test('映射 · gameCode 原样', () => assert.equal(full().gameCode, 'cryptobaccarat'));
test('映射 · betAmount 是 BET 金额换成的分(不截断小数)', () => assert.equal(full().betAmount, 1100n));
test('映射 · payout 取订单级 payout 换成分', () => assert.equal(full().payout, 2145n));
test('映射 · betTime 取 betTime', () => assert.equal(full().betTime?.toISOString(), '2026-09-04T12:00:00.000Z'));
test('映射 · settleTime 取 settleTime', () => assert.equal(full().settleTime?.toISOString(), '2026-09-04T12:00:30.000Z'));
test('映射 · betTxnId = BET 交易号(回指我方 ProviderTransaction.txRef)', () => assert.equal(full().betTxnId, 'PLB-1001'));
test('映射 · winTxnId = 回指这笔 BET 的 WIN 交易号', () => assert.equal(full().winTxnId, 'PLW-1001'));
test('映射 · betType / betValue / result / odds 原样透传', () => {
  const o = full();
  assert.equal(o.betType, 'BANKER');
  assert.equal(o.betValue, 'B');
  assert.equal(o.result, 'WIN');
  assert.equal(o.odds, '1.95');
});

// ── ② 押注字段缺席:落 null 与计数**分开断**(两条各自会红)──────────────────────

test('押注字段缺席 → betType 落 null(不编造、不丢弃)', () => {
  assert.equal(bare().betType, null);
  assert.equal(bare().betValue, null);
});
test('押注字段缺席 → missingBetFields 计数 +1(齐全的那注不算)', () => {
  assert.equal(mapped().missingBetFields, 1);
});
test('没给 orderId 时用 BET 交易号当单号(幂等锚的键)', () => assert.equal(bare().orderId, 'PLB-2002'));
test('没给 betTime 时退回 txTime;没给 settleTime 时退回回指 WIN 的 txTime', () => {
  assert.equal(bare().betTime?.toISOString(), '2026-09-04T13:00:00.000Z');
  assert.equal(bare().settleTime?.toISOString(), '2026-09-04T13:00:45.000Z');
});
test('只有 BET 是注:WIN / ROLLBACK 不映射成行,PENDING 的 BET 也不', () => {
  const m = mapped();
  assert.deepEqual(m.orders.map((o) => o.betTxnId).sort(), ['PLB-1001', 'PLB-2002']);
  assert.equal(m.nonBet, 3);
});
test('缺 orderId 且缺 betTime 的注不许被当成失败整批丢掉 —— 逐注计数的口径要保留', () => {
  // 一注连交易号都没有:留壳、由 ingest 按 malformed 计数(不是抛错让整轮中断)
  const m = ordersFromTransactions([{ type: 'BET', amount: '1.00', status: 'CONFIRMED' }]);
  assert.equal(m.orders.length, 1);
  assert.equal(m.orders[0].betTxnId, '');
});

// ── 金额:十进制串 → 分,认不出返回 null 而不是 0 ────────────────────────────────

test('decimalToCents:对方的 ≤2 位小数十进制串', () => {
  assert.equal(decimalToCents('11.00'), 1100n);
  assert.equal(decimalToCents('3.5'), 350n);
  assert.equal(decimalToCents('7'), 700n);
  assert.equal(decimalToCents(7), 700n);
  assert.equal(decimalToCents('0.00'), 0n);
  assert.equal(decimalToCents('1.239'), 123n, '超两位向下取整,与 toUsdCents 同口径');
});
test('decimalToCents:认不出的返回 null,不返回 0(0 是合法金额)', () => {
  assert.equal(decimalToCents('abc'), null);
  assert.equal(decimalToCents(null), null);
  assert.equal(decimalToCents(undefined), null);
  assert.equal(decimalToCents(''), null);
});

// ── ③ 判据三向:错→红 · 缺字段→黄 · 正常→不黄 ─────────────────────────────────

const pred = DEGRADED_OF['cryptogame-order-pull'];

test('判据 · 拉取报错 → 亮(维持原判)', () => {
  const r = pred({ ingest: { error: 'x' }, pruned: { deleted: 0 } });
  assert.ok(r, '拉取报错却返回 null —— 页面会继续绿');
  assert.match(r, /注单拉取失败/);
  assert.match(r, /x/);
});
test('判据 · 押注字段缺席 → 黄,文案含「押注字段」与条数', () => {
  const r = pred({ ingest: { fetched: 10, stored: 10, missingBetFields: 3 }, pruned: { deleted: 0 } });
  assert.ok(r, '缺押注字段却返回 null —— 表现与改造前一模一样:页面空白、零报错');
  assert.match(r, /押注字段/);
  assert.match(r, /3 条/);
  assert.doesNotMatch(r, /注单拉取失败/, '缺字段不是失败,不许说成失败');
});
test('判据 · 正常一轮(缺席 0)→ **不黄**(正常的不许黄与该黄的要黄一样重要)', () => {
  assert.equal(pred({ ingest: { fetched: 10, stored: 10, missingBetFields: 0 }, pruned: { deleted: 0 } }), null);
});
test('判据 · 报错与缺字段同时出现 → 两句都在', () => {
  const r = pred({ ingest: { error: 'ETIMEDOUT', missingBetFields: 2 }, pruned: {} });
  assert.match(r ?? '', /注单拉取失败/);
  assert.match(r ?? '', /押注字段/);
});

// ── 接线 ─────────────────────────────────────────────────────────────────────

test('接线 · pullTheirOrders 打的是 recon/transactions,不再打 recon/orders', () => {
  const body = fnBody(read('src/lib/cryptogameOrders.ts'), 'pullTheirOrders', 'T01 拉取接口');
  const code = body.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n');
  assert.match(code, /'\/provider\/recon\/transactions'/, '没打 transactions');
  assert.doesNotMatch(code, /recon\/orders/, '代码行里还在打 recon/orders —— 那个接口只支持按局号查,红灯会回来');
  assert.match(code, /status:\s*'CONFIRMED'/, '没显式传 status —— 口径不该依赖对方缺省值');
});
test('接线 · ingestOrders 用的是纯映射函数,且把 missingBetFields 接进 summary', () => {
  const body = fnBody(read('src/lib/cryptogameOrders.ts'), 'ingestOrders', 'T01 ingest 接线');
  assert.match(body, /ordersFromTransactions\(/, 'ingest 没走映射函数 —— 单测测的东西没被调用');
  assert.match(body, /summary\.missingBetFields\s*=\s*mapped\.missingBetFields/, '计数没接进 summary —— 判据永远读到 0,黄灯永远不亮');
});
test('接线 · 调度器的 ingest 段仍是 catch 成 {error}(红灯那一半没被本次改动碰掉)', () => {
  assert.match(read('src/lib/scheduler.ts'), /ingestYesterday\(now\)\.catch\(\(e\) => \(\{ error:/);
});
