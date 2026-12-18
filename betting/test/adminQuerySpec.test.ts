import test from 'node:test';
import assert from 'node:assert/strict';
import dayjs from 'dayjs';
import { queryDateRange, queryText, queryPick } from '../src/lib/adminQuerySpec';

test('queryDateRange:各种形状都归一成 YYYY-MM-DD,空的给 null', () => {
  assert.deepEqual(queryDateRange(undefined), [null, null], '没填');
  assert.deepEqual(queryDateRange(null), [null, null]);
  assert.deepEqual(queryDateRange([]), [null, null]);
  assert.deepEqual(queryDateRange(['', '']), [null, null], '空串不是日期');
  assert.deepEqual(queryDateRange(['2026-08-01', '2026-08-31']), ['2026-08-01', '2026-08-31'], '已经是日期串就原样');
  assert.deepEqual(queryDateRange([dayjs('2026-08-01'), dayjs('2026-08-31')]), ['2026-08-01', '2026-08-31'], 'dayjs 对象');
  assert.deepEqual(queryDateRange([null, '2026-08-31']), [null, '2026-08-31'], '只选一端(allowEmpty)');
  assert.deepEqual(queryDateRange(['2026-08-01', null]), ['2026-08-01', null]);
});

test('queryDateRange:ISO 串按**本地时区**还原,不许截前 10 个字符', () => {
  // 截字符串等于按 UTC 算 —— 东八区当天 00:00 的 ISO 是前一天的 16:00Z,
  // 截出来会少一天,而那正是「日期筛选差一天」这类缺陷的来源。
  const local = dayjs('2026-08-01').startOf('day');           // 本地 8/1 00:00
  const iso = local.toDate().toISOString();                    // 可能是 2026-07-31T16:00:00.000Z
  assert.deepEqual(queryDateRange([iso, iso]), ['2026-08-01', '2026-08-01'],
    `ISO 串没有按本地时区还原(${iso})—— 日期会整体偏一天`);
  assert.deepEqual(queryDateRange(['不是日期', '也不是']), [null, null], '解不出来给 null,不许抛');
});

test('queryText:去空白;非字符串一律空串', () => {
  assert.equal(queryText('  abc  '), 'abc');
  assert.equal(queryText(''), '');
  assert.equal(queryText(undefined), '');
  assert.equal(queryText(null), '');
  assert.equal(queryText(123), '', '非字符串不许原样透出去 —— 它会被拼进查询串');
});

test('queryPick:没选给 undefined —— 空串会被当成一个真实档位', () => {
  assert.equal(queryPick(undefined), undefined);
  assert.equal(queryPick(''), undefined, '空串必须归成 undefined,否则会 set 进查询串筛出 0 行');
  assert.equal(queryPick(null), undefined);
  assert.equal(queryPick('ACTIVE'), 'ACTIVE');
  assert.equal(queryPick(false), false, 'false 是一个真实取值,不许当成没选');
  assert.equal(queryPick(0), 0, '0 同理');
});
