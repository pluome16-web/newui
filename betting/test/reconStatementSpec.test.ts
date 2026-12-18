import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  matchStatementLines, statementExceptionKindOf, statementExceptionDedupeKey,
  type StatementLineInput, type StatementOrderInput,
} from '../src/lib/reconStatementSpec';

// ════════════════════════════════════════════════════════════════════════════
// 结算导入(流水文件核对)判定纯层的逐格断言(T5 第②段,战役「对账优化」)。
//
// **逐格,不合成「至少一项」**(任务卡第 4 节「先证明测量工具是对的」)——五种结果各一格、
// 多对一两格、跨批次重复认领与同批多行各一格、FAILED/REVERSED 各一格、币种不同一格、
// 候选建议四格。判定口径本身见 `src/lib/reconStatementSpec.ts` 文件头。
// ════════════════════════════════════════════════════════════════════════════

const CHANNEL = 'mock-fiat-bank';

/** 订单基线:CNY 100,静态汇率 0.14 ⇒ 已入账美元分 1400(见 rates.ts DEFAULT_RATES.CNY)。 */
function order(over: Partial<StatementOrderInput> & { id: string }): StatementOrderInput {
  return {
    payerRef: null, status: 'CREDITED', requestedAmount: '100', requestedCurrency: 'CNY',
    metadata: null, channel: CHANNEL, createdAt: new Date('2026-09-25T10:00:00Z'), creditedUsdCents: 1400n,
    ...over,
  };
}

function line(over: Partial<StatementLineInput> & { id: string; reference: string }): StatementLineInput {
  return { amount: '100', currency: 'CNY', occurredAt: null, ...over };
}

function run(lines: StatementLineInput[], orders: StatementOrderInput[], claimedOrderIds: ReadonlySet<string> = new Set()) {
  return matchStatementLines({ lines, channel: CHANNEL, orders, claimedOrderIds });
}

function byId(results: ReturnType<typeof run>, id: string) {
  const r = results.find((x) => x.lineId === id);
  assert.ok(r, `结果里没有 lineId=${id}`);
  return r!;
}

// ── statementExceptionKindOf:结果 → 差错细类 ──────────────────────────────────
test('statementExceptionKindOf:四种非 MATCHED 结果各映射到对应细类', () => {
  assert.equal(statementExceptionKindOf('AMOUNT_MISMATCH'), 'amount_diff');
  assert.equal(statementExceptionKindOf('AWAITING_CREDIT'), 'awaiting_credit');
  assert.equal(statementExceptionKindOf('SUSPENSE'), 'suspense');
  assert.equal(statementExceptionKindOf('DOUBLE_CLAIM'), 'double_claim');
});

// ── 五种结果各一格 ────────────────────────────────────────────────────────────

test('MATCHED:单行金额换算后的美元分与订单已入账美元分相等', () => {
  const o = order({ id: 'ord-matched' });
  const l = line({ id: 'L1', reference: 'ord-matched', amount: '100', currency: 'CNY' });
  const r = byId(run([l], [o]), 'L1');
  assert.equal(r.outcome, 'MATCHED');
  assert.equal(r.matchedOrderId, 'ord-matched');
  assert.equal(r.diffUsdCents, 0n);
  assert.equal(r.reason, null);
});

test('AMOUNT_MISMATCH(单行):换算后的美元分与订单已入账美元分不等,diffUsdCents = 我方 − 对方', () => {
  const o = order({ id: 'ord-mismatch' }); // 已入账 1400 分(对应 CNY 100)
  const l = line({ id: 'L1', reference: 'ord-mismatch', amount: '50', currency: 'CNY' }); // 流水只有 CNY 50 ⇒ 700 分
  const r = byId(run([l], [o]), 'L1');
  assert.equal(r.outcome, 'AMOUNT_MISMATCH');
  assert.equal(r.matchedOrderId, 'ord-mismatch');
  assert.equal(r.diffUsdCents, 700n); // 1400 − 700
  assert.match(r.reason ?? '', /已入账.*流水核算/);
});

test('AWAITING_CREDIT:订单状态 CREATED / CONFIRMING / EXPIRED 各一格,不比金额直接归为待到账', () => {
  for (const status of ['CREATED', 'CONFIRMING', 'EXPIRED']) {
    const o = order({ id: `ord-await-${status}`, status });
    const l = line({ id: 'L1', reference: `ord-await-${status}`, amount: '999999', currency: 'CNY' }); // 金额故意离谱,证明不比金额
    const r = byId(run([l], [o]), 'L1');
    assert.equal(r.outcome, 'AWAITING_CREDIT', `状态 ${status} 应归待到账`);
    assert.equal(r.diffUsdCents, null);
    assert.match(r.reason ?? '', /确认到账/);
  }
});

test('SUSPENSE(订单状态 FAILED):挂账,快照带订单状态', () => {
  const o = order({ id: 'ord-failed', status: 'FAILED' });
  const l = line({ id: 'L1', reference: 'ord-failed' });
  const r = byId(run([l], [o]), 'L1');
  assert.equal(r.outcome, 'SUSPENSE');
  assert.equal(r.orderStatus, 'FAILED');
  assert.match(r.reason ?? '', /FAILED/);
});

test('SUSPENSE(订单状态 REVERSED):挂账,快照带订单状态', () => {
  const o = order({ id: 'ord-reversed', status: 'REVERSED' });
  const l = line({ id: 'L1', reference: 'ord-reversed' });
  const r = byId(run([l], [o]), 'L1');
  assert.equal(r.outcome, 'SUSPENSE');
  assert.equal(r.orderStatus, 'REVERSED');
  assert.match(r.reason ?? '', /REVERSED/);
});

test('SUSPENSE(找不到订单):挂账,matchedOrderId 为 null,附带候选建议', () => {
  const l = line({ id: 'L1', reference: 'no-such-order' });
  const r = byId(run([l], [order({ id: 'unrelated' })]), 'L1');
  assert.equal(r.outcome, 'SUSPENSE');
  assert.equal(r.matchedOrderId, null);
  assert.equal(r.reason, '未找到匹配订单');
  assert.ok(r.candidates, '找不到订单应附候选建议(哪怕是零候选)');
});

test('DOUBLE_CLAIM:订单已被更早批次的行认领', () => {
  const o = order({ id: 'ord-claimed' });
  const l = line({ id: 'L1', reference: 'ord-claimed' });
  const r = byId(run([l], [o], new Set(['ord-claimed'])), 'L1');
  assert.equal(r.outcome, 'DOUBLE_CLAIM');
  assert.equal(r.matchedOrderId, 'ord-claimed');
  assert.match(r.reason ?? '', /更早批次/);
});

// ── 多对一两格 ────────────────────────────────────────────────────────────────

test('多对一 · 合计 = 订单应核金额 → 两行都是 MATCHED,互相出现在对方的 groupLineIds', () => {
  const o = order({ id: 'ord-sum-ok' }); // 已入账 1400 分(CNY 100)
  const l1 = line({ id: 'L1', reference: 'ord-sum-ok', amount: '60', currency: 'CNY' });
  const l2 = line({ id: 'L2', reference: 'ord-sum-ok', amount: '40', currency: 'CNY' }); // 60+40=100 ⇒ 1400 分
  const results = run([l1, l2], [o]);
  const r1 = byId(results, 'L1');
  const r2 = byId(results, 'L2');
  assert.equal(r1.outcome, 'MATCHED');
  assert.equal(r2.outcome, 'MATCHED');
  assert.deepEqual(r1.groupLineIds, ['L2']);
  assert.deepEqual(r2.groupLineIds, ['L1']);
});

test('多对一 · 合计 ≠ 订单应核金额 → 两行都是 AMOUNT_MISMATCH', () => {
  const o = order({ id: 'ord-sum-bad' }); // 已入账 1400 分(CNY 100)
  const l1 = line({ id: 'L1', reference: 'ord-sum-bad', amount: '60', currency: 'CNY' });
  const l2 = line({ id: 'L2', reference: 'ord-sum-bad', amount: '30', currency: 'CNY' }); // 60+30=90 ⇒ 1260 分 ≠ 1400
  const results = run([l1, l2], [o]);
  const r1 = byId(results, 'L1');
  const r2 = byId(results, 'L2');
  assert.equal(r1.outcome, 'AMOUNT_MISMATCH');
  assert.equal(r2.outcome, 'AMOUNT_MISMATCH');
  assert.equal(r1.diffUsdCents, 140n); // 1400 − 1260
  assert.equal(r2.diffUsdCents, 140n);
});

// ── 跨批次重复认领 vs 同批多行 ─────────────────────────────────────────────────

test('跨批次重复认领:claimedOrderIds 命中 → 单行也判 DOUBLE_CLAIM(与「多对一」正交,不需要多行)', () => {
  const o = order({ id: 'ord-cross-claim' });
  const l = line({ id: 'L1', reference: 'ord-cross-claim' });
  const r = byId(run([l], [o], new Set(['ord-cross-claim'])), 'L1');
  assert.equal(r.outcome, 'DOUBLE_CLAIM');
});

test('同批多行不算重复认领:claimedOrderIds 不含该订单 → 走多对一合并逻辑,不是 DOUBLE_CLAIM', () => {
  const o = order({ id: 'ord-same-batch' });
  const l1 = line({ id: 'L1', reference: 'ord-same-batch', amount: '60', currency: 'CNY' });
  const l2 = line({ id: 'L2', reference: 'ord-same-batch', amount: '40', currency: 'CNY' });
  const results = run([l1, l2], [o], new Set()); // 空集合:这批之前没有任何批次认领过它
  for (const r of results) assert.notEqual(r.outcome, 'DOUBLE_CLAIM', '同批多行不该被判重复认领');
});

// ── 币种不同一格 ──────────────────────────────────────────────────────────────

test('币种不符:流水币种与订单币种不一致 → AMOUNT_MISMATCH,不进金额比较', () => {
  const o = order({ id: 'ord-currency', requestedCurrency: 'CNY' });
  const l = line({ id: 'L1', reference: 'ord-currency', amount: '100', currency: 'USD' });
  const r = byId(run([l], [o]), 'L1');
  assert.equal(r.outcome, 'AMOUNT_MISMATCH');
  assert.match(r.reason ?? '', /币种不符/);
});

// ── 挂账候选建议四格 ──────────────────────────────────────────────────────────

test('候选建议 · 唯一候选:金额相等 + 时间窗内 + 同通道,恰好一张 → unique = true', () => {
  const t = new Date('2026-09-25T10:00:00Z');
  const cand = order({ id: 'cand-1', createdAt: t, requestedAmount: '88', requestedCurrency: 'CNY' });
  const l = line({ id: 'L1', reference: 'no-match', amount: '88', currency: 'CNY', occurredAt: new Date('2026-09-25T10:10:00Z') });
  const r = byId(run([l], [cand]), 'L1');
  assert.equal(r.outcome, 'SUSPENSE');
  assert.ok(r.candidates);
  assert.equal(r.candidates!.unique, true);
  assert.deepEqual(r.candidates!.orderIds, ['cand-1']);
});

test('候选建议 · 多个候选:两张订单都满足条件 → unique = false,两个 id 都在列表里', () => {
  const t = new Date('2026-09-25T10:00:00Z');
  const cand1 = order({ id: 'cand-a', createdAt: t, requestedAmount: '88', requestedCurrency: 'CNY' });
  const cand2 = order({ id: 'cand-b', createdAt: new Date('2026-09-25T10:05:00Z'), requestedAmount: '88', requestedCurrency: 'CNY' });
  const l = line({ id: 'L1', reference: 'no-match', amount: '88', currency: 'CNY', occurredAt: new Date('2026-09-25T10:10:00Z') });
  const r = byId(run([l], [cand1, cand2]), 'L1');
  assert.equal(r.candidates!.unique, false);
  assert.deepEqual([...r.candidates!.orderIds].sort(), ['cand-a', 'cand-b']);
});

test('候选建议 · 零候选:有时间但没有任何订单满足条件 → orderIds 为空,给出原因', () => {
  const cand = order({ id: 'cand-far', createdAt: new Date('2026-01-01T00:00:00Z'), requestedAmount: '88', requestedCurrency: 'CNY' });
  const l = line({ id: 'L1', reference: 'no-match', amount: '88', currency: 'CNY', occurredAt: new Date('2026-09-25T10:10:00Z') });
  const r = byId(run([l], [cand]), 'L1');
  assert.equal(r.candidates!.unique, false);
  assert.deepEqual(r.candidates!.orderIds, []);
  assert.match(r.candidates!.reason ?? '', /没找到候选订单/);
});

test('候选建议 · 行无时间:occurredAt 为 null → 根本不找候选,原因说明「未带时间」', () => {
  const cand = order({ id: 'cand-any', requestedAmount: '88', requestedCurrency: 'CNY' });
  const l = line({ id: 'L1', reference: 'no-match', amount: '88', currency: 'CNY', occurredAt: null });
  const r = byId(run([l], [cand]), 'L1');
  assert.equal(r.candidates!.unique, false);
  assert.deepEqual(r.candidates!.orderIds, []);
  assert.match(r.candidates!.reason ?? '', /未带时间/);
});

// ── 付款参考(payerRef)匹配 ────────────────────────────────────────────────────

test('按 payerRef 匹配(不只按订单 id):SGPay 单常见形态,单号是 payerRef 不是订单 id', () => {
  const o = order({ id: 'ord-by-ref', payerRef: 'pay-abc' });
  const l = line({ id: 'L1', reference: 'pay-abc' });
  const r = byId(run([l], [o]), 'L1');
  assert.equal(r.matchedOrderId, 'ord-by-ref');
  assert.equal(r.outcome, 'MATCHED');
});

test('付款参考撞了多张订单:判不了,不当唯一匹配用(与「找不到」同归 SUSPENSE,原因不同)', () => {
  const o1 = order({ id: 'ord-dup-1', payerRef: 'shared-ref' });
  const o2 = order({ id: 'ord-dup-2', payerRef: 'shared-ref' });
  const l = line({ id: 'L1', reference: 'shared-ref' });
  const r = byId(run([l], [o1, o2]), 'L1');
  assert.equal(r.outcome, 'SUSPENSE');
  assert.equal(r.matchedOrderId, null);
  assert.match(r.reason ?? '', /命中多张订单/);
});

// ── 事实键(T11a):导入建单与「法币渠道对账」页历史明细反查共用这一个函数,格式逐字钉住 ──────────
// 格式一变,存量差错单全部对不上(新批次会另开新单,历史明细的「关联差错单」会变空)——
// 所以这里断的是**原样字符串**,不是「两次调用结果相等」。
test('事实键:有关联订单 → D08:<细类>:<订单 id>,四种对不上的结果各一格', () => {
  const base = { matchedOrderId: 'ord1', channel: 'mock-fiat-bank', reference: 'ord1', currency: 'CNY', amount: '100' };
  assert.equal(statementExceptionDedupeKey({ ...base, outcome: 'AMOUNT_MISMATCH' }), 'D08:amount_diff:ord1');
  assert.equal(statementExceptionDedupeKey({ ...base, outcome: 'AWAITING_CREDIT' }), 'D08:awaiting_credit:ord1');
  assert.equal(statementExceptionDedupeKey({ ...base, outcome: 'SUSPENSE' }), 'D08:suspense:ord1');
  assert.equal(statementExceptionDedupeKey({ ...base, outcome: 'DOUBLE_CLAIM' }), 'D08:double_claim:ord1');
});

test('事实键:找不到订单 → 按通道 + 引用 + 币种 + 金额;引用为空记 none', () => {
  const base = { outcome: 'SUSPENSE' as const, matchedOrderId: null, channel: 'mock-fiat-bank', currency: 'CNY', amount: '100' };
  assert.equal(statementExceptionDedupeKey({ ...base, reference: 'BANK-1' }), 'D08:suspense:mock-fiat-bank:BANK-1:CNY:100');
  assert.equal(statementExceptionDedupeKey({ ...base, reference: '' }), 'D08:suspense:mock-fiat-bank:none:CNY:100');
  // 通道不同 = 不同的事(两家通道各自的同号流水不许并成一张单)
  assert.notEqual(statementExceptionDedupeKey({ ...base, reference: 'BANK-1', channel: 'other' }),
    statementExceptionDedupeKey({ ...base, reference: 'BANK-1' }));
});
