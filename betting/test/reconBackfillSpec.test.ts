import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BACKFILL_MAX_DAYS, BACKFILL_STATUS_LABEL, BACKFILL_UNSUPPORTED, isBackfillActive,
  parseBackfillDimension, backfillDimensionOf, backfillCellDimensions, backfillDays, validateBackfillStart,
  nextBackfillDay, backfillFailedDay, backfillCompletedDays, backfillProgressLabel, backfillFailureMessage,
  backfillCellDiff, type BackfillRunRow,
} from '../src/lib/reconBackfillSpec';

// 对账历史回补 · 纯层(T9c 第②段)。服务层 / 执行器 / 接口在 E2E `scripts/e2e-recon-backfill.ts`。

test('维度:CRYPTO:<网络> / FIAT:<通道> 往返;别的形状一律认不出(不猜)', () => {
  assert.deepEqual(parseBackfillDimension('CRYPTO:NILE'), { kind: 'CRYPTO', network: 'NILE' });
  assert.deepEqual(parseBackfillDimension('FIAT:sgpay'), { kind: 'FIAT', channel: 'sgpay' });
  assert.equal(backfillDimensionOf({ kind: 'CRYPTO', network: 'TRON' }), 'CRYPTO:TRON');
  assert.equal(backfillDimensionOf({ kind: 'FIAT', channel: 'sgpay' }), 'FIAT:sgpay');
  for (const bad of ['', 'D01', 'D01:TRON', 'CRYPTO:', 'FIAT:', 'CRYPTO:TR ON', 'FIAT:sg/pay', 'crypto:TRON', null, undefined]) {
    assert.equal(parseBackfillDimension(bad), null, String(bad));
  }
});

test('结论格的维度:加密 D01–D03(不含取数行),法币 D05 + 费率核对已实现时 D21', () => {
  assert.deepEqual(backfillCellDimensions({ kind: 'CRYPTO', network: 'NILE' }, { fiatFeeReconReady: true }), ['D01:NILE', 'D02:NILE', 'D03:NILE']);
  assert.deepEqual(backfillCellDimensions({ kind: 'FIAT', channel: 'sgpay' }, { fiatFeeReconReady: true }), ['D05:sgpay', 'D21:sgpay']);
  assert.deepEqual(backfillCellDimensions({ kind: 'FIAT', channel: 'sgpay' }, { fiatFeeReconReady: false }), ['D05:sgpay']);
});

test('日期段:含首尾、跨月', () => {
  assert.deepEqual(backfillDays('2026-08-30', '2026-09-02'), ['2026-08-30', '2026-08-31', '2026-09-01', '2026-09-02']);
  assert.deepEqual(backfillDays('2026-09-01', '2026-09-01'), ['2026-09-01']);
});

const OK_CTX = { targetOpen: true, today: '2026-09-28', hasActiveJob: false };
const start = (dimension: string, fromDate: string, toDate: string, ctx: Partial<typeof OK_CTX> = {}) =>
  validateBackfillStart({ dimension, fromDate, toDate }, { ...OK_CTX, ...ctx });

test('发起校验:合法 → 给出目标与逐日清单', () => {
  const v = start('CRYPTO:NILE', '2026-09-25', '2026-09-27');
  assert.ok(v.ok);
  assert.deepEqual(v.ok && v.days, ['2026-09-25', '2026-09-26', '2026-09-27']);
  assert.deepEqual(v.ok && v.target, { kind: 'CRYPTO', network: 'NILE' });
});

test('发起校验:恰好 31 天放行、32 天拒', () => {
  assert.ok(start('FIAT:sgpay', '2026-08-28', '2026-09-27').ok);
  const v = start('FIAT:sgpay', '2026-08-27', '2026-09-27');
  assert.ok(!v.ok && v.reason.includes(`最多回补 ${BACKFILL_MAX_DAYS} 天`) && v.reason.includes('32'), JSON.stringify(v));
});

test('发起校验:结束日 = 昨天放行;= 今天 / 未来拒(日界由调用方按链 / 通道给)', () => {
  assert.ok(start('CRYPTO:NILE', '2026-09-27', '2026-09-27').ok);
  for (const to of ['2026-09-28', '2026-09-29']) {
    const v = start('CRYPTO:NILE', '2026-09-20', to);
    assert.ok(!v.ok && v.reason.includes('只能回补已经过去的日子') && v.reason.includes('2026-09-27'), `${to} ${JSON.stringify(v)}`);
  }
});

test('发起校验:未开通 / 认不出 / 日期坏 / 先后反 / 已有未结束任务 —— 各有可读原因', () => {
  const cases: [ReturnType<typeof start>, string][] = [
    [start('CRYPTO:NILE', '2026-09-20', '2026-09-21', { targetOpen: false }), '没有开通'],
    [start('FIAT:sgpay', '2026-09-20', '2026-09-21', { targetOpen: false }), '没有接入对账'],
    [start('D01:NILE', '2026-09-20', '2026-09-21'), '认不出'],
    [start('CRYPTO:NILE', '2026-9-20', '2026-09-21'), 'YYYY-MM-DD'],
    [start('CRYPTO:NILE', '2026-02-30', '2026-03-01'), 'YYYY-MM-DD'],
    [start('CRYPTO:NILE', '2026-09-22', '2026-09-21'), '不能晚于'],
    [start('CRYPTO:NILE', '2026-09-20', '2026-09-21', { hasActiveJob: true }), '还没结束的回补任务'],
  ];
  for (const [v, want] of cases) assert.ok(!v.ok && v.reason.includes(want), `${want}: ${JSON.stringify(v)}`);
});

test('状态:只有排队中 / 进行中算未结束;每个状态都有中文', () => {
  assert.deepEqual(['QUEUED', 'RUNNING', 'DONE', 'FAILED', 'CANCELLED'].map(isBackfillActive), [true, true, false, false, false]);
  assert.equal(BACKFILL_STATUS_LABEL.FAILED, '失败');
  assert.deepEqual(BACKFILL_UNSUPPORTED.map((u) => u.code), ['D04', 'D06', 'D16']);
});

test('进度:下一天 = 起始日 + 已完成天数;失败那天同一式子;跑完 → null', () => {
  const job = { fromDate: '2026-09-01', toDate: '2026-09-03', status: 'RUNNING', progressDone: 1, progressTotal: 3 };
  assert.equal(nextBackfillDay(job), '2026-09-02');
  assert.equal(backfillFailedDay(job), null);
  assert.equal(backfillFailedDay({ ...job, status: 'FAILED' }), '2026-09-02');
  assert.deepEqual(backfillCompletedDays(job), ['2026-09-01']);
  assert.equal(nextBackfillDay({ ...job, progressDone: 3 }), null);
  assert.equal(backfillProgressLabel(job), '已完成 1 / 共 3 天');
});

test('失败原因:业务语言写明哪天、哪一步、已完成的保留,附原文(截断)', () => {
  const m = backfillFailureMessage('2026-09-02', '链上取数', new Error('x'.repeat(500)));
  assert.ok(m.startsWith('2026-09-02 这一天链上取数出错'), m);
  assert.ok(m.includes('结论保留') && m.includes('重新发起'), m);
  assert.ok(m.length < 400, String(m.length));
});

// ── 与上一轮结论不同的格数 ────────────────────────────────────────────────────────
const T0 = Date.parse('2026-09-28T10:00:00Z');
let seq = 0;
const row = (dimension: string, windowDate: string, trigger: string, atMin: number, counts: Partial<BackfillRunRow> = {}): BackfillRunRow => ({
  id: `r${String(++seq).padStart(3, '0')}`, dimension, windowDate, trigger, finishedAt: new Date(T0 + atMin * 60_000),
  consistentCount: 1, mismatchCount: 0, unresolvableCount: 0, pendingCount: 0, error: null, ...counts,
});

test('格差:变了 / 没变 / 第一轮 / 本任务没写行 各自计数;只认任务时间段内第一行 BACKFILL', () => {
  const rows: BackfillRunRow[] = [
    // D01 · 09-01:定时轮一致 → 回补不一致 = 变了
    row('D01:NILE', '2026-09-01', 'SCHEDULED', -600),
    row('D01:NILE', '2026-09-01', 'BACKFILL', 5, { mismatchCount: 1 }),
    // D01 · 09-01 之后熔断放行又写了一行 BACKFILL(一致)—— 不是执行器那一轮,不认
    row('D01:NILE', '2026-09-01', 'BACKFILL', 30),
    // D02 · 09-01:定时轮一致 → 回补一致 = 没变
    row('D02:NILE', '2026-09-01', 'SCHEDULED', -600),
    row('D02:NILE', '2026-09-01', 'BACKFILL', 6),
    // D03 · 09-01:之前没有任何结论 = 第一轮
    row('D03:NILE', '2026-09-01', 'BACKFILL', 7, { pendingCount: 1 }),
    // D01 · 09-02:任务开始前的一行旧回补(上一个任务)不算本任务的;本任务那一轮核不了 → 与上一轮(旧回补一致)比 = 变了
    row('D01:NILE', '2026-09-02', 'BACKFILL', -120),
    row('D01:NILE', '2026-09-02', 'BACKFILL', 8, { unresolvableCount: 1 }),
    // D02 · 09-03:还没跑到的日子(不在 completedDays)不计
    row('D02:NILE', '2026-09-03', 'BACKFILL', 9, { mismatchCount: 3 }),
  ];
  const d = backfillCellDiff([...rows].reverse(), {
    startedAt: new Date(T0), finishedAt: new Date(T0 + 20 * 60_000),
    cellDimensions: ['D01:NILE', 'D02:NILE', 'D03:NILE'], completedDays: ['2026-09-01', '2026-09-02'],
  });
  assert.equal(d.changed, 2, JSON.stringify(d));
  assert.equal(d.compared, 3, JSON.stringify(d));
  assert.equal(d.first, 1, JSON.stringify(d));
  assert.deepEqual(d.changes, [
    { windowDate: '2026-09-01', dimension: 'D01:NILE', before: 'consistent', after: 'mismatch' },
    { windowDate: '2026-09-02', dimension: 'D01:NILE', before: 'consistent', after: 'unresolvable' },
  ]);
});

test('格差:任务还没开始(startedAt 空)→ 全 0;进行中(finishedAt 空)→ 时间段右端开放', () => {
  const rows = [row('D05:sgpay', '2026-09-01', 'SCHEDULED', -60), row('D05:sgpay', '2026-09-01', 'BACKFILL', 99_999, { mismatchCount: 1 })];
  const base = { cellDimensions: ['D05:sgpay'], completedDays: ['2026-09-01'] };
  assert.deepEqual(backfillCellDiff(rows, { ...base, startedAt: null, finishedAt: null }), { changed: 0, compared: 0, first: 0, changes: [] });
  assert.equal(backfillCellDiff(rows, { ...base, startedAt: new Date(T0), finishedAt: null }).changed, 1);
  assert.equal(backfillCellDiff(rows, { ...base, startedAt: new Date(T0), finishedAt: new Date(T0 + 60_000) }).changed, 0, '结束之后写的行不算本任务');
});
