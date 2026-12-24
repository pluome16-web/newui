import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  aggregateRealtimeRebate, hasDetailOf, hasExpandableDetailOf, HISTORY_FILTERS, isWithdrawalInFlight, payoutNote, recordStatusOf, shortHex, withdrawalStatusOf,
  type WalletHistoryItem,
} from '../src/lib/walletHistoryView';
import { recentStatPoints, signedUsd, statIndexAt, statsChartGeometry, STATS_TABS } from '../src/lib/accountStatsView';

// 交易记录 / 我的数据的显示口径(从旧页搬出的两个纯模块):旧页与 /v2 共用一份。

const item = (p: Partial<WalletHistoryItem>): WalletHistoryItem => ({
  id: 'x', kind: '充值', type: 'DEPOSIT', game: '', direction: 'in', amount: '1.00', currency: 'USD', balanceAfter: '1.00', withdrawalStatus: null, createdAt: '2026-12-20T12:00:00.000Z', ...p,
});
const rt = (id: string, amount: string, createdAt: string) => item({ id, type: 'ADJUSTMENT', reason: 'rebate', mode: 'realtime', amount, createdAt });

test('状态:提现按表,认不出的给 null;其余一律已完成', () => {
  assert.deepEqual(['PENDING', 'PROCESSING', 'COMPLETED', 'CANCELLED'].map((s) => withdrawalStatusOf(s)?.label), ['审核中', '打款中', '已完成', '已退回']);
  assert.equal(recordStatusOf({ type: 'WITHDRAWAL', withdrawalStatus: 'WHAT' }), null);
  assert.deepEqual(recordStatusOf({ type: 'BET', withdrawalStatus: null }), { label: '已完成', tone: 'ok' });
  assert.deepEqual(['PENDING', 'PROCESSING', 'COMPLETED', null].map((s) => isWithdrawalInFlight({ withdrawalStatus: s })), [true, true, false, false]);
});

test('实时返水:同一天连着的并成一条、金额相加;分日按站点时区', () => {
  const rows = [rt('a', '0.11', '2026-12-20T18:00:00.000Z'), rt('b', '0.22', '2026-12-20T14:00:00.000Z')];
  const one = aggregateRealtimeRebate(rows, 0);
  assert.equal(one.length, 1);
  assert.deepEqual('agg' in one[0] && { count: one[0].count, amount: one[0].amount }, { count: 2, amount: '0.33' });
  assert.equal(aggregateRealtimeRebate(rows, 480).length, 2, 'UTC+8 时两笔分属两天,不该并');
  assert.deepEqual(aggregateRealtimeRebate([rows[0], item({ id: 'm' }), rows[1]], 0).map((r) => r.id), ['a', 'm', 'b'], '中间隔了别的记录不该并');
});

test('补充信息:原因算「有补充信息」,但不算「可展开」(原因直接露在外面)', () => {
  const h = item({ rejectNote: '地址不符' });
  assert.equal(hasDetailOf(h), true);
  assert.equal(hasExpandableDetailOf(h), false);
  assert.equal(hasExpandableDetailOf(item({ source: '在线充值' })), true);
  assert.equal(hasDetailOf(item({})), false);
  assert.equal(payoutNote('NOPE'), null);
  assert.equal(shortHex('a'.repeat(10) + 'b'.repeat(10)), 'aaaaaaaa…bbbbbb');
});

test('报表:盈亏符号、最近六期新的在上、指针不越界、几何不改数', () => {
  assert.deepEqual(['0.00', '-0.00', '12.50', '-3.20'].map(signedUsd), ['$0.00', '$0.00', '+$12.50', '−$3.20']);
  const pts = Array.from({ length: 8 }, (_, i) => ({ key: `${i}`, label: `${i}`, bet: `${i}`, net: `${i - 4}`, netPositive: i >= 4 }));
  assert.deepEqual(recentStatPoints(pts).map((p) => p.key), ['7', '6', '5', '4', '3', '2']);
  assert.deepEqual([statIndexAt(-1, 8), statIndexAt(0.5, 8), statIndexAt(2, 8)], [0, 4, 7]);
  const g = statsChartGeometry(pts);
  assert.deepEqual(g.bars.map((b) => b.positive), pts.map((p) => p.netPositive));
  assert.ok(g.bars.every((b) => (b.positive ? b.y + b.height === g.zero : b.y === g.zero)), '柱子没长在零轴上');
  assert.equal(statsChartGeometry([]).areaPath, '');
});

test('旧页与 /v2 用的是同一份,没有各写一遍', () => {
  const read = (p: string) => readFileSync(p, 'utf8');
  const pairs = [
    ['src/app/(member)/wallet/WalletClient.tsx', 'src/components/v2/pages/funds/FundsPage.tsx', '@/lib/walletHistoryView'],
    ['src/app/(member)/account/StatsCard.tsx', 'src/components/v2/pages/report/ReportPage.tsx', '@/lib/accountStatsView'],
  ];
  for (const [old, next, mod] of pairs) for (const f of [old, next]) assert.ok(read(f).includes(`from '${mod}'`), `${f} 没用 ${mod}`);
  for (const f of [pairs[0][0], pairs[0][1]]) assert.doesNotMatch(read(f), /'(?:审核中|打款中)'(?!,)|已通过审核/, `${f} 又写了一份状态词`);
  assert.deepEqual([...STATS_TABS.map((t) => t.key)], ['7d', '30d', 'all']);
  assert.equal(HISTORY_FILTERS.length, 6);
});
