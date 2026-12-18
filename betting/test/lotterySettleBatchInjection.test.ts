import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { repoFiles } from './scanFiles';

// 结算批大小的测试注入口 `_setSettleBatchForTest`(PRD 2026-09-17-lottery-settle-throughput §3.1)。
// 两件事各钉一条:
//   ① 生产代码不许调它 —— 调了就是把线上结算的批大小悄悄改了;
//   ② 结算与作废两条分批循环都真的读它 —— 只接一条的话,另一条的跨批用例在修复前后都绿。

const codeLines = (src: string) => src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));

test('① `_setSettleBatchForTest` 只许在 E2E 脚本里调用', () => {
  const files = repoFiles(/^(src|scripts)\/.*\.tsx?$/);
  assert.ok(files.length > 200, `前置:扫描面塌了,只扫到 ${files.length} 个文件`);
  const callers = files.filter((f) => codeLines(readFileSync(f, 'utf8')).some((l) => /_setSettleBatchForTest\(/.test(l) && !/export function _setSettleBatchForTest/.test(l)));
  assert.ok(callers.includes('scripts/e2e-lottery.ts'), '前置:跨批回归用例(scripts/e2e-lottery.ts)没有调注入口 —— 回归守卫被删了?');
  const outside = callers.filter((f) => !/^scripts\/e2e-[^/]+\.ts$/.test(f));
  assert.deepEqual(outside, [], `这些非 E2E 文件调了结算批大小注入口:${outside.join(', ')}`);
});

// ② 的写法是「照旧 take: SETTLE_BATCH,取回来紧跟一行 batch.splice(settleBatch)」。
// 不许改成 take: settleBatch —— 规模守卫(scan-scale.mjs ruleA1)只认 `take: 大写常量`,
// 写成变量会把这两处登记过的硬截断移出它的视野(test/scaleGuard.test.ts 当场红过)。
test('② 结算与作废两条分批循环都按注入后的批大小截短,且截断仍对规模守卫可见', () => {
  const lines = codeLines(readFileSync('src/lib/lottery.ts', 'utf8'));
  const takeIdx = lines.flatMap((l, i) => (/status: 'PENDING'/.test(l) && /\btake:/.test(l) ? [i] : []));
  assert.equal(takeIdx.length, 2, `应恰有两处分批取待结注单(settleDraw / voidDraw),实 ${takeIdx.length}`);
  for (const i of takeIdx) {
    assert.match(lines[i], /take: SETTLE_BATCH\b/, `这一处分批不再是 take: SETTLE_BATCH,规模守卫会看不见它:${lines[i].trim()}`);
    const next = lines.slice(i + 1, i + 3).join('\n');
    assert.match(next, /batch\.splice\(settleBatch\)/, `这一处分批取回来之后没按注入后的批大小截短:${lines[i].trim()}`);
  }
});

// ③ 结算批事务中途的观察点 `_setSettleBatchProbeForTest`(T04 · PRD 2026-09-17 §4「入账锚」)。
// 它能在结算事务里抛错(整批回滚)、能在抢占前改别人的注单 —— 生产代码调了就是往线上结算里插桩。
// 与 ① 同形:只许 `scripts/e2e-*` 调,且回归用例(scripts/e2e-lottery.ts)必须真的在用它。
test('③ `_setSettleBatchProbeForTest` 只许在 E2E 脚本里调用', () => {
  const files = repoFiles(/^(src|scripts)\/.*\.tsx?$/);
  assert.ok(files.length > 200, `前置:扫描面塌了,只扫到 ${files.length} 个文件`);
  const callers = files.filter((f) => codeLines(readFileSync(f, 'utf8')).some((l) => /_setSettleBatchProbeForTest\(/.test(l) && !/export function _setSettleBatchProbeForTest/.test(l)));
  assert.ok(callers.includes('scripts/e2e-lottery.ts'), '前置:入账锚重跑用例(scripts/e2e-lottery.ts)没有调观察点 —— 回归用例被删了?');
  const outside = callers.filter((f) => !/^scripts\/e2e-[^/]+\.ts$/.test(f));
  assert.deepEqual(outside, [], `这些非 E2E 文件调了结算批观察点:${outside.join(', ')}`);
});

// ④ 本轮结算预算与计时时钟的注入口 `_setSettleBudgetForTest`(T05 · PRD 2026-09-17 §3.4 / §3.0b)。
// 它能把线上每轮结算的预算改成 1 毫秒、把计时换成一个假时钟 —— 生产代码调了,结算就会每轮只结一批,
// 大期次拖成几个小时,而页面上只是「结得慢」。与 ① 同形:只许 `scripts/e2e-*` 调,且回归用例必须真的在用它。
test('④ `_setSettleBudgetForTest` 只许在 E2E 脚本里调用', () => {
  const files = repoFiles(/^(src|scripts)\/.*\.tsx?$/);
  assert.ok(files.length > 200, `前置:扫描面塌了,只扫到 ${files.length} 个文件`);
  const callers = files.filter((f) => codeLines(readFileSync(f, 'utf8')).some((l) => /_setSettleBudgetForTest\(/.test(l) && !/export function _setSettleBudgetForTest/.test(l)));
  assert.ok(callers.includes('scripts/e2e-lottery.ts'), '前置:分轮续跑用例(scripts/e2e-lottery.ts)没有调预算注入口 —— 分轮用例被删了?');
  const outside = callers.filter((f) => !/^scripts\/e2e-[^/]+\.ts$/.test(f));
  assert.deepEqual(outside, [], `这些非 E2E 文件调了结算预算注入口:${outside.join(', ')}`);
});

// ⑤ 结算后效果的三个测试注入口(T06b · PRD 2026-09-17 §3.5):
//   `_setPostSettleImmediateForTest` 关掉结算收尾的即时投递(生产调了 = 中奖信全部改等批量投递,大期次迟到一小时);
//   `_setPostSettleGroupForTest` 改每组人数;`_setPostSettleProbeForTest` 在组事务中途插桩(能整组回滚、能在组间冲正)。
// 与 ①③④ 同形,**逐个口子各钉一条**(合成一条的话生产调了其中一个照样绿):只许 `scripts/e2e-*` 调,且回归用例必须真的在用。
for (const fn of ['_setPostSettleImmediateForTest', '_setPostSettleGroupForTest', '_setPostSettleProbeForTest']) {
  test(`⑤ \`${fn}\` 只许在 E2E 脚本里调用`, () => {
    const files = repoFiles(/^(src|scripts)\/.*\.tsx?$/);
    assert.ok(files.length > 200, `前置:扫描面塌了,只扫到 ${files.length} 个文件`);
    const call = new RegExp(`\\b${fn}\\(`);
    const decl = new RegExp(`export function ${fn}\\b`);
    const callers = files.filter((f) => codeLines(readFileSync(f, 'utf8')).some((l) => call.test(l) && !decl.test(l)));
    assert.ok(callers.includes('scripts/e2e-lottery.ts'), `前置:结算后效果用例(scripts/e2e-lottery.ts)没有调 ${fn} —— 回归用例被删了?`);
    const outside = callers.filter((f) => !/^scripts\/e2e-[^/]+\.ts$/.test(f));
    assert.deepEqual(outside, [], `这些非 E2E 文件调了结算后效果注入口 ${fn}:${outside.join(', ')}`);
  });
}
