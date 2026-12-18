import test from 'node:test';
import assert from 'node:assert/strict';
import { JOBS } from '../src/lib/scheduler';
import { LEDGER_AUDIT_PERIOD_MS, SOLVENCY_CHECK_PERIOD_MS, SYSTEM_BALANCE_ROLLUP_PERIOD_MS, RECON_WINDOW_PERIOD_MS } from '../src/lib/reconciliationPeriods';

// T17 指挥官核验返修:`reconciliationPeriods.ts` 手抄了 `scheduler.ts` 任务表里三个任务的
// `intervalMs`(客户端组件不能 import 带 prisma 的 `scheduler.ts`,所以只能抄一份 —— 理由
// 见 `reconciliationPeriods.ts` 文件头)。手抄的代价是**调度间隔改了,这份常量不会跟着改,
// 页面的「已过期」判据会悄悄用上过期的周期数**,而这份守卫要拦的正是这件事。
//
// **取值一律从 `JOBS`(真实任务表)按 `key` 找,不在测试里另抄一次数字** —— 抄一遍数字的话,
// 这条守卫本身就变成了第二份手抄,`scheduler.ts` 改了它也不会红。

const CHECKS: { key: string; constName: string; got: number }[] = [
  { key: 'ledger-audit', constName: 'LEDGER_AUDIT_PERIOD_MS', got: LEDGER_AUDIT_PERIOD_MS },
  { key: 'system-balance-rollup', constName: 'SYSTEM_BALANCE_ROLLUP_PERIOD_MS', got: SYSTEM_BALANCE_ROLLUP_PERIOD_MS },
  { key: 'solvency-check', constName: 'SOLVENCY_CHECK_PERIOD_MS', got: SOLVENCY_CHECK_PERIOD_MS },
];

for (const c of CHECKS) {
  test(`reconciliationPeriods.${c.constName} 与 scheduler.ts 任务表 '${c.key}' 的 intervalMs 一致`, () => {
    const job = JOBS.find((j) => j.key === c.key);
    assert.ok(job, `scheduler.ts 的 JOBS 里找不到任务键 '${c.key}' —— 任务改名/删掉了?reconciliationPeriods.ts 的 ${c.constName} 跟着要改`);
    assert.equal(
      c.got, job!.intervalMs,
      `reconciliationPeriods.${c.constName}(${c.got}ms)与 scheduler.ts JOBS['${c.key}'].intervalMs(${job!.intervalMs}ms)不一致 —— ` +
      `调度间隔改了,reconciliationPeriods.ts 的手抄常量没跟着改,页面「已过期」判据会用上过期的周期数`,
    );
  });
}

test('前置断言:三个任务键都在 JOBS 里各恰好命中一次(扫描面没塌、也没有重复键)', () => {
  for (const c of CHECKS) {
    const hits = JOBS.filter((j) => j.key === c.key);
    assert.equal(hits.length, 1, `任务键 '${c.key}' 在 JOBS 里命中 ${hits.length} 次,应该恰好 1 次`);
  }
});

// T18(对账总览):维度卡片「最近一轮」按「一个窗口日一轮」判新鲜度。它不是某个任务的 intervalMs(对账任务每小时唤醒、
// 每个窗口日只落一行),所以不能照上面那样逐项相等 —— 钉的是它成立的前提:这几个任务都还在,且唤醒间隔能整除这个周期。
const RECON_WINDOW_JOBS = ['chain-evidence-tron', 'crypto-recon-d01', 'crypto-recon-d04', 'fiat-recon-d05', 'fiat-recon-d06', 'recon-balance-sheet'];

test('reconciliationPeriods.RECON_WINDOW_PERIOD_MS:对账任务都在任务表里,且唤醒间隔整除一个窗口日', () => {
  assert.equal(RECON_WINDOW_PERIOD_MS, 24 * 3_600_000, '对账结论按窗口日一天一轮;改这个数先改判定的窗口口径');
  for (const key of RECON_WINDOW_JOBS) {
    const hits = JOBS.filter((j) => j.key === key);
    assert.equal(hits.length, 1, `任务键 '${key}' 在 JOBS 里命中 ${hits.length} 次,应该恰好 1 次 —— 改名 / 删掉了?`);
    const every = hits[0].intervalMs;
    assert.ok(every > 0 && every <= RECON_WINDOW_PERIOD_MS && RECON_WINDOW_PERIOD_MS % every === 0,
      `'${key}' 唤醒间隔 ${every}ms 不能整除一个窗口日 —— 「一天一轮」这个周期不再成立,总览卡片的「已过期」会误报或漏报`);
  }
});
