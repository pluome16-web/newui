import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  snapshotDueDay, lookbackWindowDates, addChannelDays, dailySnapshots, sumOurs, balanceToleranceMinor,
  judgeBalanceWindow, resolveBalanceWindows, isFinalVerdict, d06DedupeKey, d06RunDimension, balanceSourceKey,
  D06_LOOKBACK_DAYS, type SnapshotPoint, type WindowOurs,
} from '../src/lib/fiatBalanceSpec';
import { SGPAY_FIAT_ADAPTER, sgpayBalanceOf } from '../src/lib/fiatAdapters/sgpay';
import { reconRuleOf } from '../src/lib/reconRuleRegistry';

// 法币余额粗核(D06)判定纯层的单测(T10c,战役「对账优化」)。行为在服务层 E2E
// `scripts/e2e-fiat-recon-d06.ts` 里对着真库再验一遍;这里钉纯函数的每个分支。

const OFF = 480; // 通道日切 UTC+8
const snap = (day: string, balance: bigint, hhmm = '00:31'): SnapshotPoint => ({
  snapshotDate: day, takenAt: new Date(`${day}T${hhmm}:00+08:00`), balanceMinor: balance,
});
const ours = (net: bigint, count: number, extra: Partial<WindowOurs> = {}): WindowOurs => ({
  count, netMinor: net, paidMinor: net, feeMinor: 0n, paidUnknownCount: 0, feeUnknownCount: 0, ...extra,
});

test('规则登记表 D06:30 分钟等待 · 每笔 1 分 · 不自愈 · 不接熔断 · 日切来自适配器', () => {
  const r = reconRuleOf('D06');
  assert.equal(r.candidateWindowMs, 30 * 60 * 1000);
  assert.equal(r.toleranceMinor, 1n);
  assert.equal(r.toleranceScale, 'per_item');
  assert.deepEqual([...r.selfHealableKinds], []);
  assert.equal(r.circuitBreaker, false);
  assert.equal(r.dayCutSource, 'adapter');
});

test('键的拼法', () => {
  assert.equal(d06RunDimension('x'), 'D06:x');
  assert.equal(d06DedupeKey('balance_up', 'x', '2026-07-01'), 'D06:balance_up:x:2026-07-01');
  assert.equal(balanceSourceKey('x'), 'x:balance');
});

test('快照时点:通道日界 + 30 分钟前不拍,之后拍当天;按通道日切,不按 UTC', () => {
  assert.equal(snapshotDueDay(new Date('2026-07-02T00:29:59+08:00'), OFF), null);
  assert.equal(snapshotDueDay(new Date('2026-07-02T00:30:00+08:00'), OFF), '2026-07-02');
  assert.equal(snapshotDueDay(new Date('2026-07-02T23:59:00+08:00'), OFF), '2026-07-02');
  // UTC 7/1 16:31 = UTC+8 7/2 00:31 —— 按 UTC 切会得到 7/1
  assert.equal(snapshotDueDay(new Date('2026-07-01T16:31:00Z'), OFF), '2026-07-02');
});

test('回看窗口:今天之前 8 天到昨天,升序', () => {
  const w = lookbackWindowDates(new Date('2026-07-10T01:00:00+08:00'), OFF);
  assert.equal(w.length, D06_LOOKBACK_DAYS);
  assert.equal(w[0], '2026-07-02');
  assert.equal(w[w.length - 1], '2026-07-09');
  assert.equal(addChannelDays('2026-07-31', 1, OFF), '2026-08-01');
});

test('同一天多张快照取最早的一张(确定性)', () => {
  const a = snap('2026-07-01', 100n, '00:31');
  const b = snap('2026-07-01', 999n, '01:31');
  assert.equal(dailySnapshots([b, a]).get('2026-07-01'), a);
});

test('我方合计:只合计两者都已知的单,未知单单独计数', () => {
  const s = sumOurs([
    { paidMinor: 10000n, feeMinor: 100n },
    { paidMinor: 5000n, feeMinor: null },
    { paidMinor: null, feeMinor: 5n },
  ]);
  assert.equal(s.count, 3);
  assert.equal(s.netMinor, 9900n);
  assert.equal(s.feeUnknownCount, 1);
  assert.equal(s.paidUnknownCount, 1);
});

test('测量工具:1 笔(实付 100.00 · 手续费 1.00)· 对方 +99.00 / +99.01 一致,+99.02 超 → balance_up', () => {
  const o = sumOurs([{ paidMinor: 10000n, feeMinor: 100n }]);
  assert.equal(balanceToleranceMinor(1), 1n);
  assert.equal(judgeBalanceWindow(snap('2026-07-01', 0n), snap('2026-07-02', 9900n), o).outcome, 'consistent');
  assert.equal(judgeBalanceWindow(snap('2026-07-01', 0n), snap('2026-07-02', 9901n), o).outcome, 'consistent');
  const j = judgeBalanceWindow(snap('2026-07-01', 0n), snap('2026-07-02', 9902n), o);
  assert.equal(j.outcome, 'over');
  assert.ok(j.outcome === 'over' && j.kind === 'balance_up' && j.diffMinor === -2n);
});

test('对方少 → balance_down,差额 = 我方 − 对方(正)', () => {
  const j = judgeBalanceWindow(snap('2026-07-01', 0n), snap('2026-07-02', 9400n), sumOurs([{ paidMinor: 10000n, feeMinor: 100n }]));
  assert.ok(j.outcome === 'over' && j.kind === 'balance_down' && j.diffMinor === 500n);
});

test('零笔窗口容差为 0:差 1 分也超', () => {
  const j = judgeBalanceWindow(snap('2026-07-01', 0n), snap('2026-07-02', 1n), sumOurs([]));
  assert.equal(j.outcome, 'over');
});

test('手续费未知 / 实付未知 → 核不了,原因写明笔数(不按 0 算)', () => {
  const fee = judgeBalanceWindow(snap('2026-07-01', 0n), snap('2026-07-02', 10000n), sumOurs([{ paidMinor: 10000n, feeMinor: null }]));
  assert.ok(fee.outcome === 'unresolvable' && /1 笔入账单手续费未知/.test(fee.reason));
  const paid = judgeBalanceWindow(snap('2026-07-01', 0n), snap('2026-07-02', 0n), sumOurs([{ paidMinor: null, feeMinor: 1n }, { paidMinor: null, feeMinor: 1n }]));
  assert.ok(paid.outcome === 'unresolvable' && /2 笔入账单实付未知/.test(paid.reason));
});

// ── 窗口结论(含边界合并)────────────────────────────────────────────────────────

function resolve(p: { days: string[]; today: string; snaps: SnapshotPoint[]; ours: Record<string, WindowOurs>; first?: string | null }) {
  return resolveBalanceWindows({
    windowDates: p.days, today: p.today, firstSnapshotDate: p.first === undefined ? (p.snaps[0]?.snapshotDate ?? null) : p.first,
    snapshots: dailySnapshots(p.snaps), oursByWindow: new Map(Object.entries(p.ours)), dayCutOffsetMin: OFF,
  });
}

test('边界漂移:N 多算一单、N+1 对方多出同额 → 两窗都「边界合并一致」', () => {
  const v = resolve({
    days: ['2026-07-01', '2026-07-02'], today: '2026-07-04',
    snaps: [snap('2026-07-01', 0n), snap('2026-07-02', 0n), snap('2026-07-03', 9900n)],
    ours: { '2026-07-01': ours(9900n, 1), '2026-07-02': ours(0n, 0) },
  });
  const a = v.get('2026-07-01')!; const b = v.get('2026-07-02')!;
  assert.ok(a.status === 'boundary_consistent' && a.mergedWith === '2026-07-02');
  assert.ok(b.status === 'boundary_consistent' && b.mergedWith === '2026-07-01');
});

test('合并后仍超 → 只为 N 建单(差额取 N 自己的),N+1 按自己的数继续', () => {
  const v = resolve({
    days: ['2026-07-01', '2026-07-02'], today: '2026-07-03',
    snaps: [snap('2026-07-01', 0n), snap('2026-07-02', 0n), snap('2026-07-03', 9600n)],
    ours: { '2026-07-01': ours(9900n, 1), '2026-07-02': ours(0n, 0) },
  });
  const a = v.get('2026-07-01')!; const b = v.get('2026-07-02')!;
  assert.ok(a.status === 'mismatch' && a.own.diffMinor === 9900n && a.own.kind === 'balance_down' && a.merged?.diffMinor === 300n);
  // N+1 自己超(对方 +96、我方 0),它的下一窗口终点 07-04 = 今天之后 → 还没到时候 → 待下一窗口
  assert.ok(b.status === 'pending_next' && b.own.kind === 'balance_up');
});

test('N 超、N+1 的终点快照还没到时候 → 待下一窗口(不建单,不是终局)', () => {
  const v = resolve({
    days: ['2026-07-01'], today: '2026-07-02',
    snaps: [snap('2026-07-01', 0n), snap('2026-07-02', 0n)],
    ours: { '2026-07-01': ours(9900n, 1) },
  });
  const a = v.get('2026-07-01')!;
  assert.equal(a.status, 'pending_next');
  assert.equal(isFinalVerdict(a), false);
});

test('N 超、N+1 缺快照(已过当天)→ N 按自身建单,原因写明', () => {
  const v = resolve({
    days: ['2026-07-01', '2026-07-02', '2026-07-03'], today: '2026-07-04',
    snaps: [snap('2026-07-01', 0n), snap('2026-07-02', 0n), snap('2026-07-04', 0n)],
    ours: { '2026-07-01': ours(9900n, 1) },
  });
  const a = v.get('2026-07-01')!;
  assert.ok(a.status === 'mismatch' && a.merged === null && /2026-07-02 核不了\(缺 2026-07-03 的余额快照\)/.test(a.noMergeReason ?? ''));
  const b = v.get('2026-07-02')!; const c = v.get('2026-07-03')!;
  assert.ok(b.status === 'unresolvable' && /缺 2026-07-03/.test(b.reason));
  assert.ok(c.status === 'unresolvable' && /缺 2026-07-03/.test(c.reason));
});

test('N 超、N+1 手续费未知 → N 按自身建单(不能无限等)', () => {
  const v = resolve({
    days: ['2026-07-01', '2026-07-02'], today: '2026-07-04',
    snaps: [snap('2026-07-01', 0n), snap('2026-07-02', 0n), snap('2026-07-03', 0n)],
    ours: { '2026-07-01': ours(9900n, 1), '2026-07-02': ours(0n, 1, { feeUnknownCount: 1 }) },
  });
  assert.ok(v.get('2026-07-01')!.status === 'mismatch');
  assert.ok(v.get('2026-07-02')!.status === 'unresolvable');
});

test('缺一天快照:涉及它的两个窗口核不了,不跨缺口合并计算', () => {
  const v = resolve({
    days: ['2026-07-01', '2026-07-02', '2026-07-03'], today: '2026-07-05',
    snaps: [snap('2026-07-01', 0n), snap('2026-07-03', 123456n), snap('2026-07-04', 123456n)],
    ours: { '2026-07-03': ours(0n, 0) },
  });
  assert.equal(v.get('2026-07-01')!.status, 'unresolvable');
  assert.equal(v.get('2026-07-02')!.status, 'unresolvable');
  assert.equal(v.get('2026-07-03')!.status, 'consistent');
});

test('终点快照是今天、今天还没拍 → 还没到时候(不写结论)', () => {
  const v = resolve({ days: ['2026-07-01'], today: '2026-07-02', snaps: [snap('2026-07-01', 0n)], ours: {} });
  assert.equal(v.get('2026-07-01')!.status, 'not_due');
});

test('早于第一张快照的窗口 → 没开始(不算缺快照,不刷一排核不了)', () => {
  const v = resolve({ days: ['2026-06-29', '2026-06-30', '2026-07-01'], today: '2026-07-03', snaps: [snap('2026-07-01', 0n), snap('2026-07-02', 0n)], ours: { '2026-07-01': ours(0n, 0) } });
  assert.equal(v.get('2026-06-29')!.status, 'not_started');
  assert.equal(v.get('2026-06-30')!.status, 'not_started');
  assert.equal(v.get('2026-07-01')!.status, 'consistent');
  assert.equal(resolve({ days: ['2026-07-01'], today: '2026-07-03', snaps: [], ours: {}, first: null }).get('2026-07-01')!.status, 'not_started');
});

// ── 适配器:余额翻译(通道专有字段只在这里出现)──────────────────────────────────────

test('余额翻译:读 balance(总余额)不读 available_balance;元 → 分;签名剔掉', () => {
  const r = sgpayBalanceOf({ response: { code: 200, message: 'OK', data: { mid: 'm', balance: '1234.56', available_balance: '1.00', sign: 's' } } });
  assert.ok(!('transportError' in r));
  if ('transportError' in r) return;
  assert.equal(r.balanceMinor, 123456n);
  assert.equal(r.currency, 'CNY');
  assert.equal('sign' in ((r.raw.data ?? {}) as Record<string, unknown>), false);
  assert.equal(SGPAY_FIAT_ADAPTER.balanceOf, sgpayBalanceOf);
});

test('余额翻译失败的各种形态都给原因,不当成 0', () => {
  const cases: [Parameters<typeof sgpayBalanceOf>[0], RegExp][] = [
    [{ transportError: 'timeout' }, /请求失败\(timeout\)/],
    [{ response: { code: 10001, message: 'bad mid' } }, /被对方拒绝\(10001 bad mid\)/],
    [{ response: { code: 200, message: 'OK' } }, /没有返回数据/],
    [{ response: { code: 200, message: 'OK', data: { available_balance: '1.00' } } }, /没有可解析的 balance/],
    [{ response: { code: 200, message: 'OK', data: { balance: 'abc' } } }, /没有可解析的 balance/],
  ];
  for (const [raw, re] of cases) {
    const r = sgpayBalanceOf(raw);
    assert.ok('transportError' in r && re.test(r.transportError), JSON.stringify(r));
  }
});
