import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * T36「三类存量差错自动补建」· **接线守卫**(战役「对账优化」)。
 *
 * 任务卡第 4 节行为 5 明文:「巡检接线不在 E2E 里跑全库入口(共享库 `betting_test` 里有
 * 别的租户的 SGPay MISMATCH 单,跑全库会给别人的数据补建单)。改为单测钉住:
 * `runReconExceptionEscalationSweep` 第一步调用补建、且排在『新严重单通知』那一步之前,
 * 补建结果并进 `summary`。」
 *
 * 判定层(`reconStockBackfillSpec.test.ts`)证明口径是对的(SGPay 五格 / dedupeKey 前缀);
 * 这一份证明它**接在了该接的地方**——两者缺一不可(change-discipline ②⁗:函数写对、
 * 接错地方,故障形态一模一样)。不跑真库,只做源码结构断言。
 */

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** 剥注释,负向/顺序断言若命中注释文案就是空转(本项目踩过很多次)。 */
const code = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');

const ESCALATE_PATH = 'src/lib/reconExceptionEscalate.ts';

test('前置断言:能读到 reconExceptionEscalate.ts 且扫描面非空', () => {
  const raw = read(ESCALATE_PATH);
  assert.ok(raw.length > 1000, '文件读空了,下面的断言没有意义');
});

test('reconExceptionEscalate.ts 从 reconStockBackfill.ts 导入 backfillStockExceptions', () => {
  const c = code(read(ESCALATE_PATH));
  assert.match(c, /import\s*\{[^}]*backfillStockExceptions[^}]*\}\s*from\s*'\.\/reconStockBackfill'/,
    '没有从 ./reconStockBackfill 导入 backfillStockExceptions —— 接线没接上');
});

test('runReconExceptionEscalationSweep 函数体内真的调用了 backfillStockExceptions', () => {
  const c = code(read(ESCALATE_PATH));
  const fnStart = c.indexOf('export async function runReconExceptionEscalationSweep');
  assert.ok(fnStart >= 0, '找不到 runReconExceptionEscalationSweep —— 函数改名或挪走了,这条守卫失去目标');
  const body = c.slice(fnStart);
  assert.match(body, /await\s+backfillStockExceptions\(/, '函数体内没有调用 backfillStockExceptions');
});

test('补建排在系统自愈(T37)与「新严重单通知」(1 步)之前——同一轮里新补出的严重单要走这一轮的通知', () => {
  const c = code(read(ESCALATE_PATH));
  const fnStart = c.indexOf('export async function runReconExceptionEscalationSweep');
  assert.ok(fnStart >= 0, '找不到 runReconExceptionEscalationSweep');
  const body = c.slice(fnStart);

  const backfillAt = body.indexOf('await backfillStockExceptions(');
  const selfHealAt = body.indexOf('await selfHealOpenExceptions(');
  const newSevereAt = body.indexOf("severity: 'CRITICAL', status: { in: ['OPEN', 'CLAIMED'] }, notifiedAt: null");

  assert.ok(backfillAt >= 0, '函数体内没找到 backfillStockExceptions 调用');
  assert.ok(selfHealAt >= 0, '函数体内没找到 selfHealOpenExceptions 调用 —— 前置断言失去目标(T37 那一步应当还在)');
  assert.ok(newSevereAt >= 0, '函数体内没找到「新严重单」查询 —— 前置断言失去目标(1 步「新严重单按租户×维度合并」应当还在)');

  assert.ok(backfillAt < selfHealAt, '补建没有排在系统自愈之前 —— 新补出的单可能被本轮的自愈判定漏看');
  assert.ok(backfillAt < newSevereAt, '补建没有排在「新严重单通知」之前 —— 本轮新补出的严重单(如 SGPay 二次到账)不会走这一轮的即时通知,要等下一轮');
});

test('补建结果写进 summary.stockBackfill(不是算了不接)', () => {
  const c = code(read(ESCALATE_PATH));
  const fnStart = c.indexOf('export async function runReconExceptionEscalationSweep');
  const body = c.slice(fnStart);
  assert.match(body, /summary\.stockBackfill\s*=\s*await\s+backfillStockExceptions\(/,
    '补建的返回值没有赋给 summary.stockBackfill —— 调用了但结果被丢在地上');
});

test('ReconEscalationSummary 类型上声明了 stockBackfill 字段,类型为 StockBackfillSummary', () => {
  const c = code(read(ESCALATE_PATH));
  assert.match(c, /import\s*\{[^}]*type\s+StockBackfillSummary[^}]*\}\s*from\s*'\.\/reconStockBackfill'/,
    '没有引入 StockBackfillSummary 类型');
  assert.match(c, /stockBackfill:\s*StockBackfillSummary/, 'ReconEscalationSummary 接口里没有 stockBackfill 字段');
});
