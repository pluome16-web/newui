import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { snapshotValueView, SNAPSHOT_EMPTY_TEXT } from '../src/lib/reconSnapshotDisplay';

// 差错单详情抽屉「两边证据」字段值的展示形态(T36 实机发现 `[object Object]` 后补)。

test('标量:与改前 String(v ?? "—") 逐字一致,不套引号/括号', () => {
  for (const v of ['0xabc', '', '12.50', 0, 42, -1.5, true, false]) {
    assert.deepEqual(snapshotValueView(v), { kind: 'text', text: String(v) }, `值 ${JSON.stringify(v)}`);
  }
});

test('null / undefined → —', () => {
  assert.deepEqual(snapshotValueView(null), { kind: 'text', text: '—' });
  assert.deepEqual(snapshotValueView(undefined), { kind: 'text', text: '—' });
});

test('空数组 / 空对象 → (空),不再是空白格', () => {
  assert.deepEqual(snapshotValueView([]), { kind: 'text', text: SNAPSHOT_EMPTY_TEXT });
  assert.deepEqual(snapshotValueView({}), { kind: 'text', text: SNAPSHOT_EMPTY_TEXT });
});

test('对象数组 → 表格:D08 lines(T5 对账单导入的形状)', () => {
  const lines = [{ reference: 'REF-1', lineId: 'sl_a' }, { reference: 'REF-2', lineId: 'sl_b' }];
  assert.deepEqual(snapshotValueView(lines), {
    kind: 'table', columns: ['reference', 'lineId'],
    rows: [['REF-1', 'sl_a'], ['REF-2', 'sl_b']],
  });
});

test('对象数组 → 表格:D05 sgpayDuplicates(fiatAlerts 写的 {at, diff, via})', () => {
  const dups = [{ at: '2026-09-26T01:00:00.000Z', diff: '实付金额 100 → 120', via: 'callback' }];
  const view = snapshotValueView(dups);
  assert.equal(view.kind, 'table');
  if (view.kind !== 'table') return;
  assert.deepEqual(view.columns, ['at', 'diff', 'via']);
  assert.deepEqual(view.rows, [['2026-09-26T01:00:00.000Z', '实付金额 100 → 120', 'callback']]);
});

test('对象数组:列取各行键的并集(按首次出现),缺的格给 —,null 格给 —,嵌套值压成一行 JSON', () => {
  const view = snapshotValueView([
    { reference: 'R1', lineId: 'a' },
    { lineId: 'b', amount: '10', extra: { x: 1 }, note: null },
  ]);
  assert.deepEqual(view, {
    kind: 'table', columns: ['reference', 'lineId', 'amount', 'extra', 'note'],
    rows: [['R1', 'a', '—', '—', '—'], ['—', 'b', '10', '{"x":1}', '—']],
  });
});

test('标量数组 → 一项一行(D15 accountIds / 配对差额单 externalRefs)', () => {
  assert.deepEqual(snapshotValueView(['acc_1', 'acc_2']), { kind: 'list', items: ['acc_1', 'acc_2'] });
  assert.deepEqual(snapshotValueView([1, null]), { kind: 'list', items: ['1', '—'] });
});

test('嵌套对象 → 键值对:D08 _candidates({orderIds, unique, reason})', () => {
  assert.deepEqual(snapshotValueView({ orderIds: ['o1', 'o2'], unique: false, reason: undefined }), {
    kind: 'fields', entries: [['orderIds', '["o1","o2"]'], ['unique', 'false'], ['reason', '—']],
  });
  // 零候选(实机形状):里层空数组与顶层同口径给 (空),不给 []
  assert.deepEqual(snapshotValueView({ reason: '流水行未带时间', unique: false, orderIds: [] }), {
    kind: 'fields', entries: [['reason', '流水行未带时间'], ['unique', 'false'], ['orderIds', SNAPSHOT_EMPTY_TEXT]],
  });
});

test('对象与标量混在一个数组 → 整体多行 JSON', () => {
  const v = [{ a: 1 }, 'x'];
  assert.deepEqual(snapshotValueView(v), { kind: 'json', text: JSON.stringify(v, null, 2) });
});

test('任何形态都不产出字面量 [object Object]', () => {
  const samples: unknown[] = [[{ a: 1 }], { a: { b: 1 } }, [{ a: [{ b: 1 }] }], [{ a: 1 }, [2]]];
  for (const s of samples) assert.doesNotMatch(JSON.stringify(snapshotValueView(s)), /\[object Object\]/);
});

test('抽屉的证据块走 snapshotValueView,不许退回 String(v ?? …)', () => {
  const src = readFileSync('src/app/admin/reconciliation/exceptions/ExceptionDetailDrawer.tsx', 'utf8');
  const block = src.slice(src.indexOf('function snapshotBlock'), src.indexOf('async function fetchJson'));
  assert.ok(block.length > 0, '找不到 snapshotBlock');
  assert.match(block, /<SnapshotValue value=\{v\} \/>/);
  assert.doesNotMatch(block, /String\(v \?\?/);
  assert.match(src, /snapshotValueView\(value(, opts)?\)/); // T41:给运营看的那一层多传人话选项,仍是同一个函数
});
