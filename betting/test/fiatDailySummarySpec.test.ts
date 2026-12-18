import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FIAT_DAILY_MAX_SPAN_DAYS, FIAT_DAILY_DEFAULT_SPAN_DAYS, FIAT_DAILY_ORDER_ID_CAP,
  resolveFiatDailyRange, fiatDailyDays, summarizeFiatDailyBatch, mergeFiatDailyAcc, emptyFiatDailyAcc, fiatDailyRowOf,
  type FiatDailyItem,
} from '../src/lib/fiatDailySummarySpec';
import { sumOurs } from '../src/lib/fiatBalanceSpec';
import { fiatWindowBounds, fiatWindowOf } from '../src/lib/fiatReconSpec';
import { resolveFiatRunsRange, FIAT_RUNS_MAX_SPAN_DAYS } from '../src/lib/fiatReconRunsViewSpec';

/**
 * 法币日汇总(D07「每日」那一半,T11c)· 聚合纯层。口径见 `src/lib/fiatDailySummarySpec.ts` 文件头(D-560)。
 * 取数层的真实入账 / 冲正 / 确认到账路径由 E2E `scripts/e2e-fiat-recon-daily.ts` 钉。
 */

const item = (p: Partial<FiatDailyItem> & { orderId: string }): FiatDailyItem => ({
  paidMinor: 10000n, feeMinor: 100n, creditedUsdCents: 1389n, mismatch: false, reversed: false, ...p,
});
const UTC8 = 480;

test('冲正单:计入入账当天的笔数 / 实付 / 美元,同时进「其中已冲正」(不是另加一笔)', () => {
  const acc = summarizeFiatDailyBatch([
    item({ orderId: 'a' }),
    item({ orderId: 'b', paidMinor: 20000n, feeMinor: 200n, creditedUsdCents: 2778n, reversed: true }),
  ]);
  const row = fiatDailyRowOf('2026-08-10', acc);
  assert.equal(row.count, 2);
  assert.equal(row.paidMinor, 30000n);
  assert.equal(row.feeMinor, 300n);
  assert.equal(row.creditedUsdCents, 4167n);
  assert.equal(row.reversedCount, 1);
  assert.equal(row.reversedPaidMinor, 20000n);
  assert.deepEqual(row.reversedOrderIds, ['b']);
  assert.equal(row.reversedOrderIdsTruncated, false);
});

test('手续费未知不当 0:不进手续费合计、单列计数;它的实付照样进实付合计', () => {
  const row = fiatDailyRowOf('2026-08-10', summarizeFiatDailyBatch([
    item({ orderId: 'a', paidMinor: 10000n, feeMinor: 100n }),
    item({ orderId: 'b', paidMinor: 5000n, feeMinor: null }),
  ]));
  assert.equal(row.feeMinor, 100n, '未知手续费被当成了某个数加进合计');
  assert.equal(row.feeUnknownCount, 1);
  assert.equal(row.paidMinor, 15000n, '实付已知的单因为手续费未知被整张扔掉了');
  assert.equal(row.paidUnknownCount, 0);
  assert.equal(row.count, 2);
});

test('实付未知不当 0:不进实付合计、单列计数;冲正单的实付未知也单列', () => {
  const row = fiatDailyRowOf('2026-08-10', summarizeFiatDailyBatch([
    item({ orderId: 'a', paidMinor: null, feeMinor: 5n, reversed: true }),
    item({ orderId: 'b' }),
  ]));
  assert.equal(row.paidMinor, 10000n);
  assert.equal(row.paidUnknownCount, 1);
  assert.equal(row.feeMinor, 105n);
  assert.equal(row.reversedCount, 1);
  assert.equal(row.reversedPaidMinor, 0n);
  assert.equal(row.reversedPaidUnknownCount, 1);
});

test('金额不符:按 reconStatus 标记计数,带回单号', () => {
  const row = fiatDailyRowOf('2026-08-10', summarizeFiatDailyBatch([
    item({ orderId: 'a', mismatch: true }), item({ orderId: 'b' }), item({ orderId: 'c', mismatch: true, reversed: true }),
  ]));
  assert.equal(row.mismatchCount, 2);
  assert.deepEqual(row.mismatchOrderIds, ['a', 'c']);
  assert.equal(row.reversedCount, 1);
});

test('空日:一行全 0,不是缺行', () => {
  const row = fiatDailyRowOf('2026-08-10', emptyFiatDailyAcc());
  assert.deepEqual(
    [row.count, row.paidMinor, row.creditedUsdCents, row.feeMinor, row.paidUnknownCount, row.feeUnknownCount, row.mismatchCount, row.reversedCount, row.reversedPaidMinor],
    [0, 0n, 0n, 0n, 0, 0, 0, 0, 0n],
  );
  assert.deepEqual(fiatDailyRowOf('2026-08-10', summarizeFiatDailyBatch([])), row);
});

test('跨日切边界(UTC+8):00:00 前后各一笔分属两天;取数用的日界与归日函数同一口径', () => {
  const before = new Date('2026-08-10T23:59:00+08:00');
  const after = new Date('2026-08-11T00:01:00+08:00');
  assert.equal(fiatWindowOf(before, UTC8), '2026-08-10');
  assert.equal(fiatWindowOf(after, UTC8), '2026-08-11');
  const d10 = fiatWindowBounds('2026-08-10', UTC8);
  const d11 = fiatWindowBounds('2026-08-11', UTC8);
  // 取数层按 [start, end) 取:23:59 那笔在 8-10 里、不在 8-11 里;00:01 相反。
  const inDay = (at: Date, w: { start: Date; end: Date }) => at >= w.start && at < w.end;
  assert.ok(inDay(before, d10) && !inDay(before, d11));
  assert.ok(inDay(after, d11) && !inDay(after, d10));
  assert.equal(d10.end.getTime(), d11.start.getTime(), '相邻两天首尾不接 —— 日界上的单会漏或重复');
  // 日界恰好那一刻属于新的一天(不按 UTC 切:UTC 的 8-10 00:00 在 UTC+8 仍是 8-10 08:00)。
  assert.equal(d11.start.toISOString(), '2026-08-10T16:00:00.000Z');
  assert.ok(inDay(new Date('2026-08-10T16:00:00.000Z'), d11));
});

test('分批累加与一批取完结果相同(取数层按游标分批)', () => {
  const items = Array.from({ length: 7 }, (_, i) => item({
    orderId: `o${i}`, paidMinor: i === 3 ? null : BigInt(1000 * (i + 1)), feeMinor: i === 5 ? null : BigInt(i),
    creditedUsdCents: BigInt(100 + i), mismatch: i % 3 === 0, reversed: i % 2 === 0,
  }));
  const once = fiatDailyRowOf('2026-08-10', summarizeFiatDailyBatch(items));
  for (const cut of [1, 2, 3, 6]) {
    const merged = mergeFiatDailyAcc(
      mergeFiatDailyAcc(emptyFiatDailyAcc(), summarizeFiatDailyBatch(items.slice(0, cut))),
      summarizeFiatDailyBatch(items.slice(cut)),
    );
    assert.deepEqual(fiatDailyRowOf('2026-08-10', merged), once, `在第 ${cut} 张处分批,结果变了`);
  }
});

test(`单号封顶 ${FIAT_DAILY_ORDER_ID_CAP} 张并标「还有」;跨批合并也封顶`, () => {
  const many = Array.from({ length: FIAT_DAILY_ORDER_ID_CAP + 5 }, (_, i) => item({ orderId: `m${i}`, mismatch: true }));
  const row = fiatDailyRowOf('2026-08-10', mergeFiatDailyAcc(summarizeFiatDailyBatch(many.slice(0, 30)), summarizeFiatDailyBatch(many.slice(30))));
  assert.equal(row.mismatchCount, FIAT_DAILY_ORDER_ID_CAP + 5);
  assert.equal(row.mismatchOrderIds.length, FIAT_DAILY_ORDER_ID_CAP);
  assert.equal(row.mismatchOrderIds[0], 'm0');
  assert.equal(row.mismatchOrderIdsTruncated, true);
});

test('逐单求和就是 sumOurs 那一份:日汇总的实付 / 手续费合计 = sumOurs 的「各自已知」两格;D06 的净额格不变', () => {
  const xs = [{ paidMinor: 10000n, feeMinor: 100n }, { paidMinor: 5000n, feeMinor: null }, { paidMinor: null, feeMinor: 5n }];
  const s = sumOurs(xs);
  assert.equal(s.paidKnownMinor, 15000n);
  assert.equal(s.feeKnownMinor, 105n);
  // D06 口径原样:净额 / 实付 / 手续费只算两项都已知的单。
  assert.equal(s.netMinor, 9900n);
  assert.equal(s.paidMinor, 10000n);
  assert.equal(s.feeMinor, 100n);
  const row = fiatDailyRowOf('d', summarizeFiatDailyBatch(xs.map((x, i) => item({ orderId: `x${i}`, ...x }))));
  assert.equal(row.paidMinor, s.paidKnownMinor);
  assert.equal(row.feeMinor, s.feeKnownMinor);
});

test(`起止:不给 = 最近 ${FIAT_DAILY_DEFAULT_SPAN_DAYS} 天;恰好 ${FIAT_DAILY_MAX_SPAN_DAYS} 天放行、多一天拒;只给一头拒`, () => {
  assert.deepEqual(resolveFiatDailyRange({}, '2026-09-28'), { ok: true, from: '2026-09-15', to: '2026-09-28' });
  assert.deepEqual(resolveFiatDailyRange({ from: '2026-08-01', to: '2026-08-31' }, '2026-09-28'), { ok: true, from: '2026-08-01', to: '2026-08-31' });
  const over = resolveFiatDailyRange({ from: '2026-07-31', to: '2026-08-31' }, '2026-09-28');
  assert.equal(over.ok, false);
  assert.match(!over.ok ? over.error : '', /31 天.*32 天/);
  const one = resolveFiatDailyRange({ from: '2026-08-01' }, '2026-09-28');
  assert.equal(one.ok, false);
  assert.match(!one.ok ? one.error : '', /默认最近 14 天/);
  assert.equal(resolveFiatDailyRange({ from: '2026-08-02', to: '2026-08-01' }, '2026-09-28').ok, false);
  assert.equal(resolveFiatDailyRange({ from: '2026-02-30', to: '2026-03-01' }, '2026-09-28').ok, false);
});

test('起止校验是同一个函数:不带参数时三个结论页签的上限与默认原样(62 / 30)', () => {
  assert.equal(FIAT_RUNS_MAX_SPAN_DAYS, 62);
  assert.deepEqual(resolveFiatRunsRange({}, '2026-09-28'), { ok: true, from: '2026-08-30', to: '2026-09-28' });
  const r = resolveFiatRunsRange({ from: '2026-08-01' }, '2026-09-28');
  assert.match(!r.ok ? r.error : '', /默认最近 30 天/);
});

test('区间内每一天一行,降序;跨月', () => {
  assert.deepEqual(fiatDailyDays('2026-08-30', '2026-09-02'), ['2026-09-02', '2026-09-01', '2026-08-31', '2026-08-30']);
  assert.deepEqual(fiatDailyDays('2026-08-10', '2026-08-10'), ['2026-08-10']);
  assert.equal(fiatDailyDays('2026-08-01', '2026-08-31').length, FIAT_DAILY_MAX_SPAN_DAYS);
});
