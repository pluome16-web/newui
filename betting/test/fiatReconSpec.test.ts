import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  judgeFiatOrder, providerNoCollisions, dueRecheckWindows, monthEndCandidateWindows, pickQueryBatch,
  fiatWindowOf, fiatWindowBounds, coveragePercent, d05RecheckDedupeKey, D05_RECHECK_DEDUPE_PREFIX,
} from '../src/lib/fiatReconSpec';
import type { FiatChannelFact, TheirFactResult } from '../src/lib/fiatChannelAdapter';
import { SGPAY_FIAT_ADAPTER } from '../src/lib/fiatAdapters/sgpay';
import { SGPAY_AMOUNT_DIFF_DEDUPE_PREFIX, SGPAY_OURS_MISSING_DEDUPE_PREFIX } from '../src/lib/reconStockBackfillSpec';

// 法币逐笔复核(D05)判定纯层 + SGPay 适配器翻译的单测(T10a,战役「对账优化」)。逐格断言,
// 期望值写死(不从被测函数反推)。

const TZ = 480;
function fact(p: Partial<FiatChannelFact>): FiatChannelFact {
  return { channel: 'x', providerNo: 'P1', status: 'succeeded', paidMinor: 72000n, feeMinor: 450n, currency: 'CNY', dayCutTz: TZ, ...p };
}
const ok = (p: Partial<FiatChannelFact>): TheirFactResult => ({ ok: true, fact: fact(p) });

// ── 判定矩阵(PRD §3.5)────────────────────────────────────────────────────────
test('我方已入账 · 对方成功 · 实付手续费单号都等 → 一致', () => {
  assert.deepEqual(judgeFiatOrder(fact({}), ok({})), { outcome: 'consistent' });
});
test('我方已入账 · 对方失败 / 查无此单 / 仍处理中 → theirs_missing', () => {
  for (const status of ['failed', 'not_found', 'pending'] as const) {
    const v = judgeFiatOrder(fact({}), ok({ status, paidMinor: null, feeMinor: null }));
    assert.equal(v.outcome === 'mismatch' && v.kind, 'theirs_missing', status);
  }
});
test('我方过期 / 失败 · 对方成功 → ours_missing(差额 = −对方实付)', () => {
  const v = judgeFiatOrder(fact({ status: 'failed', paidMinor: null, feeMinor: null }), ok({}));
  assert.equal(v.outcome, 'mismatch');
  assert.equal(v.outcome === 'mismatch' && v.kind, 'ours_missing');
  assert.equal(v.outcome === 'mismatch' && v.diffMinor, -72000n);
});
test('我方失败 · 对方失败 / 查无此单 → 一致;对方仍处理中 → status_diff', () => {
  const ours = fact({ status: 'failed', paidMinor: null, feeMinor: null });
  assert.deepEqual(judgeFiatOrder(ours, ok({ status: 'failed' })), { outcome: 'consistent' });
  assert.deepEqual(judgeFiatOrder(ours, ok({ status: 'not_found', providerNo: null })), { outcome: 'consistent' });
  const v = judgeFiatOrder(ours, ok({ status: 'pending' }));
  assert.equal(v.outcome === 'mismatch' && v.kind, 'status_diff');
});
test('实付差 1 分 → amount_diff(field=paid,差额 = 我方 − 对方)', () => {
  const v = judgeFiatOrder(fact({}), ok({ paidMinor: 72001n }));
  assert.equal(v.outcome === 'mismatch' && v.kind, 'amount_diff');
  assert.equal(v.outcome === 'mismatch' && v.field, 'paid');
  assert.equal(v.outcome === 'mismatch' && v.diffMinor, -1n);
});
test('手续费差 1 分 → amount_diff(field=fee,快照指明是手续费)', () => {
  const v = judgeFiatOrder(fact({}), ok({ feeMinor: 451n }));
  assert.equal(v.outcome === 'mismatch' && v.kind, 'amount_diff');
  assert.equal(v.outcome === 'mismatch' && v.field, 'fee');
  assert.match(v.outcome === 'mismatch' ? v.detail : '', /手续费/);
});
test('我方没记手续费(确认到账那条路)→ 手续费不比,仍一致;对方没给实付 → 核不了', () => {
  assert.deepEqual(judgeFiatOrder(fact({ feeMinor: null }), ok({})), { outcome: 'consistent' });
  assert.equal(judgeFiatOrder(fact({}), ok({ paidMinor: null })).outcome, 'unresolvable');
  assert.equal(judgeFiatOrder(fact({ paidMinor: null }), ok({})).outcome, 'unresolvable');
});
test('单号不符 → field_diff;单号多命中 → field_diff(退化键多命中,注明二次到账已另行处理)', () => {
  const v1 = judgeFiatOrder(fact({ providerNo: 'A' }), ok({ providerNo: 'B' }));
  assert.equal(v1.outcome === 'mismatch' && v1.field, 'providerNo');
  const v2 = judgeFiatOrder(fact({}), ok({}), { providerNoCollision: true });
  assert.equal(v2.outcome === 'mismatch' && v2.kind, 'field_diff');
  assert.match(v2.outcome === 'mismatch' ? v2.detail : '', /二次到账告警/);
});
test('对方核不了(查询失败 / 状态认不出)→ 核不了,不建单', () => {
  assert.deepEqual(judgeFiatOrder(fact({}), { ok: false, reason: '查单请求失败(timeout)' }), { outcome: 'unresolvable', reason: '查单请求失败(timeout)' });
});

test('多命中:同一对方单号出现在两张单上 → 两张都命中;同一张单两边同号不算', () => {
  const hit = providerNoCollisions([
    { orderId: 'o1', providerNos: ['N1', 'N1'] },
    { orderId: 'o2', providerNos: ['N2', 'N1'] },
    { orderId: 'o3', providerNos: ['N3', null] },
  ]);
  assert.deepEqual([...hit].sort(), ['o1', 'o2']);
});

// ── dedupeKey 与存量补建刻意不同前缀 ──────────────────────────────────────────
test('复核单 dedupeKey 前缀与存量补建(T36)的两个前缀都不重叠', () => {
  const k = d05RecheckDedupeKey('ours_missing', 'abc');
  assert.equal(k, 'D05:recheck:ours_missing:order:abc');
  assert.ok(k.startsWith(D05_RECHECK_DEDUPE_PREFIX));
  assert.ok(!k.startsWith(SGPAY_OURS_MISSING_DEDUPE_PREFIX) && !k.startsWith(SGPAY_AMOUNT_DIFF_DEDUPE_PREFIX));
  assert.ok(!(SGPAY_OURS_MISSING_DEDUPE_PREFIX).startsWith(D05_RECHECK_DEDUPE_PREFIX));
});

// ── 窗口与到期(UTC+8 日切,规则登记表读时点)─────────────────────────────────
test('窗口按通道日切:UTC 2026-09-20T17:00 在 UTC+8 已是 09-21', () => {
  assert.equal(fiatWindowOf(new Date('2026-09-20T17:00:00Z'), TZ), '2026-09-21');
  assert.equal(fiatWindowOf(new Date('2026-09-20T15:59:59Z'), TZ), '2026-09-20');
  const b = fiatWindowBounds('2026-09-21', TZ);
  assert.equal(b.start.toISOString(), '2026-09-20T16:00:00.000Z');
  assert.equal(b.end.toISOString(), '2026-09-21T16:00:00.000Z');
});
test('到期:T+1 在窗口次日日界 + 1 小时后到期;不到点不出现', () => {
  // UTC+8 的 09-22 00:30 = UTC 09-21 16:30:09-21 的 T+1 还没到(要 01:00)
  const early = dueRecheckWindows(new Date('2026-09-21T16:30:00Z'), TZ);
  assert.ok(!early.some((w) => w.trigger === 'RECHECK_T1' && w.windowDate === '2026-09-21'));
  const late = dueRecheckWindows(new Date('2026-09-21T17:30:00Z'), TZ);
  assert.ok(late.some((w) => w.trigger === 'RECHECK_T1' && w.windowDate === '2026-09-21'));
});
test('补扫:调度停了几天,回看 8 天内到期的 T+1 / T+7 窗口全都在;超过 8 天的不补', () => {
  const now = new Date('2026-09-27T04:00:00Z'); // UTC+8 09-27 12:00
  const due = dueRecheckWindows(now, TZ);
  const t1 = due.filter((w) => w.trigger === 'RECHECK_T1').map((w) => w.windowDate).sort();
  // 到期时刻在最近 8 天内(09-19 12:00 之后)的:到期日 09-20 … 09-27 → 窗口 09-19 … 09-26;
  // 09-18 的 T+1 在 09-19 01:00 到期,已超过 8 天,不补。
  assert.deepEqual(t1, ['2026-09-19', '2026-09-20', '2026-09-21', '2026-09-22', '2026-09-23', '2026-09-24', '2026-09-25', '2026-09-26']);
  const t7 = due.filter((w) => w.trigger === 'RECHECK_T7').map((w) => w.windowDate).sort();
  assert.deepEqual(t7, ['2026-09-13', '2026-09-14', '2026-09-15', '2026-09-16', '2026-09-17', '2026-09-18', '2026-09-19', '2026-09-20']);
  // 按到期时刻升序(积压先进先出)
  for (let i = 1; i < due.length; i++) assert.ok(due[i - 1].dueAt.getTime() <= due[i].dueAt.getTime());
});
test('月末:次月 1 日起补跑,候选只是上月最后 7 天,不是整月', () => {
  const now = new Date('2026-10-01T02:00:00Z'); // UTC+8 10-01 10:00
  const m = monthEndCandidateWindows(now, TZ).map((w) => w.windowDate).sort();
  assert.deepEqual(m, ['2026-09-24', '2026-09-25', '2026-09-26', '2026-09-27', '2026-09-28', '2026-09-29', '2026-09-30']);
  assert.ok(!m.includes('2026-09-23'));
  assert.equal(monthEndCandidateWindows(new Date('2026-09-27T04:00:00Z'), TZ).length, 0, '月中不出月末候选');
  assert.equal(monthEndCandidateWindows(new Date('2026-10-12T04:00:00Z'), TZ).length, 0, '超过回看天数不再补');
});

// ── 预算与轮转 ──────────────────────────────────────────────────────────────────
test('预算:只挑 budget 张;轮转偏移改变起点;预算 0 全部顺延', () => {
  const items = ['a', 'b', 'c', 'd', 'e'];
  assert.deepEqual(pickQueryBatch(items, 2, 0), { picked: ['a', 'b'], deferred: ['c', 'd', 'e'] });
  assert.deepEqual(pickQueryBatch(items, 2, 3).picked, ['d', 'e']);
  assert.deepEqual(pickQueryBatch(items, 0, 3), { picked: [], deferred: items });
});
test('覆盖率:整数向下取整;应核 0 张记 100', () => {
  assert.equal(coveragePercent(2, 3), 66);
  assert.equal(coveragePercent(0, 0), 100);
});

// ── SGPay 适配器翻译(承重的那一格:状态逐个映射,认不出的不许当成功或失败)──────────
const Q = (data: Record<string, unknown>, code = 200) => ({ response: { code, message: 'OK', data } });
test('SGPay 对方状态逐个映射:succeeded / failed / inprogress', () => {
  const s = SGPAY_FIAT_ADAPTER.theirFact(Q({ order_no: 'o1', no: 'N1', status: 'succeeded', actual_amount: '720.00', fee: '4.50' }), 'o1');
  assert.deepEqual(s, { ok: true, fact: { channel: 'sgpay', providerNo: 'N1', status: 'succeeded', paidMinor: 72000n, feeMinor: 450n, currency: 'CNY', dayCutTz: 480 } });
  const f = SGPAY_FIAT_ADAPTER.theirFact(Q({ order_no: 'o1', status: 'failed' }), 'o1');
  assert.equal(f.ok && f.fact.status, 'failed');
  const p = SGPAY_FIAT_ADAPTER.theirFact(Q({ order_no: 'o1', status: 'inprogress' }), 'o1');
  assert.equal(p.ok && p.fact.status, 'pending');
});
test('SGPay 认不出的状态 → 核不了并记下原文(不许默认当成功或失败)', () => {
  const r = SGPAY_FIAT_ADAPTER.theirFact(Q({ order_no: 'o1', status: 'refunded' }), 'o1');
  assert.deepEqual(r, { ok: false, reason: '对方返回了认不出的订单状态「refunded」', rawStatus: 'refunded' });
  const r2 = SGPAY_FIAT_ADAPTER.theirFact(Q({ order_no: 'o1', status: 'SUCCEEDED' }), 'o1');
  assert.equal(r2.ok, false, '大小写不同也算认不出');
});
test('SGPay 10117 → 查无此单;其它错误码 / 请求失败 / 单号对不上 → 核不了', () => {
  const nf = SGPAY_FIAT_ADAPTER.theirFact({ response: { code: 10117, message: 'not found' } }, 'o1');
  assert.equal(nf.ok && nf.fact.status, 'not_found');
  assert.equal(SGPAY_FIAT_ADAPTER.theirFact({ response: { code: 10118, message: 'x' } }, 'o1').ok, false);
  assert.equal(SGPAY_FIAT_ADAPTER.theirFact({ transportError: 'timeout' }, 'o1').ok, false);
  assert.equal(SGPAY_FIAT_ADAPTER.theirFact(Q({ order_no: 'o2', status: 'succeeded' }), 'o1').ok, false);
});
test('SGPay 我方单翻译:单号取 externalId 去掉商户号;实付回落到凭证来源金额;手续费 0 元是 0 分不是缺', () => {
  const base = { id: 'o1', channel: 'sgpay', externalId: 'mid9:N1', requestedAmount: '720.00', requestedCurrency: 'CNY' };
  const credited = SGPAY_FIAT_ADAPTER.ourFact({ ...base, status: 'CREDITED', metadata: { sgpayCredit: { receivedAmount: '720.00', fee: '0', providerNo: 'N1' } } });
  assert.deepEqual(credited, { channel: 'sgpay', providerNo: 'N1', status: 'succeeded', paidMinor: 72000n, feeMinor: 0n, currency: 'CNY', dayCutTz: 480, subChannel: null, contractFee: null });
  const manual = SGPAY_FIAT_ADAPTER.ourFact({ ...base, externalId: null, status: 'CREDITED', metadata: {} }, { fallbackPaid: '700.00' });
  assert.equal(manual.paidMinor, 70000n);
  assert.equal(manual.feeMinor, null);
  const expired = SGPAY_FIAT_ADAPTER.ourFact({ ...base, status: 'EXPIRED', metadata: {} });
  assert.equal(expired.status, 'failed');
  assert.equal(expired.paidMinor, null);
});
test('SGPay 存证形状:去掉签名,其余原样', () => {
  const ev = SGPAY_FIAT_ADAPTER.evidenceOf({ code: 200, message: 'OK', data: { no: 'N1', sign: 'abc', status: 'succeeded' } });
  assert.deepEqual(ev, { code: 200, message: 'OK', data: { no: 'N1', status: 'succeeded' } });
});
