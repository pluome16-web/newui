// 六合彩年界存量折算:两类变更的判定 + 警告只在该出现时出现(2026-09-13)。
//
// 缺陷形状:线上 dry-run 唯一一条是 `2026-02-16T16:00:00.400Z`(香港墙钟 00:00,只多 400 毫秒),
// 脚本却无条件打印「每条墙钟都不是 00:00 / 在别的时区配的」,而墙钟只显示到分钟 ——
// 运营被引导去怀疑并改动一个正确的年界(整期生肖、家野肖、本命肖赔率挂在这一天上)。
//
// 判定与报告文本都是纯函数,这里喂真实数据形状跑,不 grep 源码(纪律 ②ˣ);
// 只用一条源码断言钉「迁移循环真的调用了判定函数」(纪律 ②⁗)。
// ⚠️ 本文件名刻意不含连字符形式的脚本名:脚本靠 `argv[1].includes('lottery-yearboundary-migrate')`
// 判断是否直跑,测试文件名撞上它就会在 import 时连库执行 main()。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import { yearBoundaryStartAt } from '../src/lib/lotteryConfig';
import {
  classifyYearBoundary, renderYearBoundaryReport, type BoundaryChange,
} from '../scripts/lottery-yearboundary-migrate';

test('毫秒差(线上实撞那一条)→ precision,年界那一天不变', () => {
  const c = classifyYearBoundary('2026-02-16T16:00:00.400Z');
  assert.ok(c);
  assert.equal(c.kind, 'precision');
  assert.equal(c.day, '2026-02-17');
  assert.equal(c.after, '2026-02-16T16:00:00.000Z');
  assert.equal(c.beforeHkClock, '2026-02-17 00:00:00.400', '墙钟要显示到毫秒,否则那 400ms 看不见');
});

test('秒级差 → 仍是 precision;差到分钟 → offClock', () => {
  assert.equal(classifyYearBoundary('2026-02-16T16:00:59.999Z')?.kind, 'precision');
  assert.equal(classifyYearBoundary('2026-02-16T16:01:00.000Z')?.kind, 'offClock');
});

test('UTC+9 机器配出的 2027-02-06T15:00Z → offClock,年界按 02-06 算', () => {
  const c = classifyYearBoundary('2027-02-06T15:00:00.000Z');
  assert.ok(c);
  assert.equal(c.kind, 'offClock');
  assert.equal(c.day, '2027-02-06');
  assert.equal(c.after, yearBoundaryStartAt('2027-02-06'));
  assert.equal(c.beforeHkClock, '2027-02-06 23:00:00.000');
});

test('已是香港零点 → 不进变更', () => {
  assert.equal(classifyYearBoundary(yearBoundaryStartAt('2026-02-17')), null);
  assert.equal(classifyYearBoundary('2027-02-06T16:00:00.000Z'), null);
});

function change(tenantId: string, before: string, zodiacYear = 'HORSE'): BoundaryChange {
  const c = classifyYearBoundary(before);
  assert.ok(c, `夹具 ${before} 应当要规整`);
  return { tenantId, lotteryCode: 'hk6', zodiacYear, before, ...c };
}

test('报告:只有 precision 时不打印「别的时区」警告,并说明仅去掉秒以下精度', () => {
  const text = renderYearBoundaryReport([change('t-prec', '2026-02-16T16:00:00.400Z')], 1, false).join('\n');
  assert.doesNotMatch(text, /别的时区/);
  assert.doesNotMatch(text, /不是 00:00/);
  assert.match(text, /仅去掉秒以下精度,不涉及日期判断/);
  assert.match(text, /其中 0 条需要确认日期 · 1 条只是去掉秒以下精度/);
});

test('报告:混合时警告出现,且只列 offClock 那一条', () => {
  const lines = renderYearBoundaryReport([
    change('t-prec', '2026-02-16T16:00:00.400Z', 'HORSE'),
    change('t-off', '2027-02-06T15:00:00.000Z', 'GOAT'),
  ], 2, false);
  const text = lines.join('\n');
  const warn = regionFrom(text, '⚠️ 下面', '脚本只把时刻', '年界报告的警告段');
  assert.match(warn, /下面 1 条/);
  assert.match(warn, /t-off hk6 GOAT/);
  assert.doesNotMatch(warn, /t-prec/, '警告段不许列出只差精度的条目');
});

test('报告:没有变更时既无警告也无分类计数', () => {
  const text = renderYearBoundaryReport([], 0, true).join('\n');
  assert.match(text, /没有要改的/);
  assert.doesNotMatch(text, /别的时区|其中/);
});

test('接线:迁移循环用 classifyYearBoundary 判定,不再自己比字符串', () => {
  const src = readFileSync(join(__dirname, '..', 'scripts', 'lottery-yearboundary-migrate.ts'), 'utf8');
  const body = regionFrom(src, 'export async function migrateYearBoundaries', 'export function renderYearBoundaryReport', '迁移循环');
  assert.match(body, /classifyYearBoundary\(m\.startAt\)/);
  assert.doesNotMatch(body, /!==\s*m\.startAt/);
  const main = regionFrom(src, 'async function main()', 'if (process.argv[1]', 'main');
  assert.match(main, /renderYearBoundaryReport\(/);
  assert.doesNotMatch(main, /别的时区/, 'main 不许再自己打印警告');
});
