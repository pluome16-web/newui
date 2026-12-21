import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fiatRoundWithinTimeLimit, FIAT_RECON_ROUND_DEADLINE_MS } from '../src/lib/fiatReconSpec';

// D05 法币逐笔复核 · 一轮查单的时限只按真实耗时判(X7 · X5 分诊建议单 ⑥)。
// 原先截止按注入的业务时刻 `now` 起算、逐单却拿真实墙钟比:注入过去时刻的一轮一张单都不查、也不报错。
// 这里两半:① 纯函数两个方向 + 边界;② 源码守卫 —— IO 层只拿真实墙钟喂这个判定,不许把业务时刻接回来。

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 21, 8, 0, 0); // 任意一个真实起点;判定只看差值

test('真实耗时没到上限 → 继续查(用默认上限,上限被改小 / 改成 0 时这条红)', () => {
  assert.equal(fiatRoundWithinTimeLimit(T0, T0), true);
  assert.equal(fiatRoundWithinTimeLimit(T0, T0 + 1), true);
  assert.equal(fiatRoundWithinTimeLimit(T0, T0 + 39 * MIN), true);
  assert.equal(fiatRoundWithinTimeLimit(T0, T0 + 40 * MIN - 1), true);
});

test('真实耗时到了 / 超过上限 → 停(边界与原先 `Date.now() >= deadlineAt` 一致:恰好 40 分钟即停)', () => {
  assert.equal(fiatRoundWithinTimeLimit(T0, T0 + 40 * MIN), false);
  assert.equal(fiatRoundWithinTimeLimit(T0, T0 + 41 * MIN), false);
  assert.equal(fiatRoundWithinTimeLimit(T0, T0 + 24 * 60 * MIN), false);
});

test('上限可显式传入;上限就是 40 分钟这个常量(写死期望值,不从被测常量反推)', () => {
  assert.equal(FIAT_RECON_ROUND_DEADLINE_MS, 40 * MIN);
  assert.equal(fiatRoundWithinTimeLimit(T0, T0 + 5 * MIN, 10 * MIN), true);
  assert.equal(fiatRoundWithinTimeLimit(T0, T0 + 10 * MIN, 10 * MIN), false);
});

// ── 源码守卫:IO 层喂给判定的两个时刻都必须是真实墙钟 ───────────────────────────────
// 承重点:业务时刻 `now` / `startedAt` 可以是过去(E2E 写死 2026-10-02、回补),一旦被拿来起算截止,
// 上面的纯函数再对也没用 —— D05 E2E ⑧ 段会再次静默零查单。注释行不算。
const IO = readFileSync(join(process.cwd(), 'src/lib/fiatRecon.ts'), 'utf8');
const CODE = IO.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).join('\n');

test('fiatRecon.ts:逐单判超时恰好一处,且只拿「预算的真实起点」与 Date.now() 比', () => {
  // 取调用点之后到行尾的入参文本:入参必须恰为 `budget.realStartedAtMs, Date.now()`(后面紧跟收括号)。
  const calls = [...CODE.matchAll(/fiatRoundWithinTimeLimit\(([^\n]*)/g)].map((m) => m[1].replace(/\s+/g, ' '));
  assert.equal(calls.length, 1, `判超时的调用应恰好一处,实为 ${calls.length}`);
  assert.ok(calls[0].startsWith('budget.realStartedAtMs, Date.now())'), `判超时的入参应为真实时钟,实为 ${calls[0]}`);
});

test('fiatRecon.ts:预算的真实起点只取 Date.now();不留按注入时刻起算的截止字段', () => {
  const assigns = [...CODE.matchAll(/realStartedAtMs:\s*([^,}\n]+)/g)].map((m) => m[1].trim()).filter((v) => v !== 'number;' && v !== 'number');
  assert.deepEqual(assigns, ['Date.now()'], `realStartedAtMs 的取值应只有 Date.now(),实为 ${JSON.stringify(assigns)}`);
  assert.doesNotMatch(CODE, /deadlineAt/, '不许再出现按注入时刻起算的 deadlineAt');
  assert.match(CODE, /export function newFiatQueryBudget\(budget = FIAT_RECON_QUERY_BUDGET_PER_ROUND\)/, 'newFiatQueryBudget 不收业务时刻 now');
});
