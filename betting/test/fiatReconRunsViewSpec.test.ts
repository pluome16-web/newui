import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  FIAT_RUN_DIMENSIONS, FIAT_RUN_TRIGGER_LABEL, FIAT_RUNS_MAX_SPAN_DAYS,
  isFiatRunDimension, resolveFiatRunsRange, latestRunPerWindowTrigger, fiatRunState, fiatRunCoverage, addDays,
} from '../src/lib/fiatReconRunsViewSpec';
import { RUN_TRIGGER_LABEL } from '../src/lib/reconRunsViewSpec';
import { UNCLOSED_RECON_EXCEPTION_STATUSES } from '../src/lib/reconExceptionSpec';

// ════════════════════════════════════════════════════════════════════════════
// 法币渠道对账页三个只读页签的读侧口径(T11b,战役「对账优化」,台账 D-550)。逐格断言。
// 取数与接口的端到端(读库逐一比对)在 `scripts/e2e-fiat-recon-tabs.ts`;这里钉纯层自己的每一格。
// ════════════════════════════════════════════════════════════════════════════

test('维度白名单:只收 D05 / D06 / D21 三个前缀,带通道的串与别的维度一律不收', () => {
  assert.deepEqual([...FIAT_RUN_DIMENSIONS], ['D05', 'D06', 'D21']);
  for (const ok of ['D05', 'D06', 'D21']) assert.equal(isFiatRunDimension(ok), true, ok);
  for (const bad of ['D01:TRON', 'D05:sgpay', 'D01', 'D20', '', 'd05', null, undefined, 5]) assert.equal(isFiatRunDimension(bad), false, String(bad));
});

test('起止:两个都不给 = 以今天为终点最近 30 天(含两端)', () => {
  assert.deepEqual(resolveFiatRunsRange({}, '2026-09-28'), { ok: true, from: '2026-08-30', to: '2026-09-28' });
  assert.deepEqual(resolveFiatRunsRange({ from: '', to: null }, '2026-03-01'), { ok: true, from: '2026-01-31', to: '2026-03-01' });
});

test('起止:只给一头 → 拒(不猜另一头)', () => {
  assert.equal(resolveFiatRunsRange({ from: '2026-08-01' }, '2026-09-28').ok, false);
  assert.equal(resolveFiatRunsRange({ to: '2026-08-01' }, '2026-09-28').ok, false);
});

test(`起止:恰好 ${FIAT_RUNS_MAX_SPAN_DAYS} 天放行,多一天拒`, () => {
  assert.deepEqual(resolveFiatRunsRange({ from: '2026-06-01', to: '2026-08-01' }, '2026-09-28'), { ok: true, from: '2026-06-01', to: '2026-08-01' });
  const r = resolveFiatRunsRange({ from: '2026-05-31', to: '2026-08-01' }, '2026-09-28');
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.error : '', /62 天.*63 天/);
  assert.deepEqual(resolveFiatRunsRange({ from: '2026-08-01', to: '2026-08-01' }, '2026-09-28'), { ok: true, from: '2026-08-01', to: '2026-08-01' });
});

test('起止:格式不对 / 不存在的日子 / 开始晚于结束 → 拒', () => {
  for (const [from, to] of [['2026-8-1', '2026-08-02'], ['2026-02-30', '2026-03-01'], ['x', 'y'], ['2026-08-02', '2026-08-01']]) {
    assert.equal(resolveFiatRunsRange({ from, to }, '2026-09-28').ok, false, `${from}~${to}`);
  }
});

test('addDays 按日历跨月跨年', () => {
  assert.equal(addDays('2026-01-01', -1), '2025-12-31');
  assert.equal(addDays('2026-02-28', 1), '2026-03-01');
  assert.throws(() => addDays('2026-13-01', 1));
});

const d = (iso: string) => new Date(iso);

test('同一 (窗口, 轮次) 多行只留最新一行(finishedAt 最晚),并数出跑过几轮 —— 输入顺序无关', () => {
  const rows = [
    { id: 'b', windowDate: '2026-08-01', trigger: 'RECHECK_T1', finishedAt: d('2026-08-02T01:00:00Z'), tag: 'second' },
    { id: 'a', windowDate: '2026-08-01', trigger: 'RECHECK_T1', finishedAt: d('2026-08-02T00:00:00Z'), tag: 'first' },
    { id: 'c', windowDate: '2026-08-01', trigger: 'RECHECK_T7', finishedAt: d('2026-08-08T00:00:00Z'), tag: 't7' },
  ];
  for (const input of [rows, [...rows].reverse()]) {
    const out = latestRunPerWindowTrigger(input);
    assert.equal(out.length, 2);
    assert.equal(out[0].latest.tag, 'second');
    assert.equal(out[0].runs, 2);
    assert.equal(out[1].latest.tag, 't7');
    assert.equal(out[1].runs, 1);
  }
});

test('finishedAt 相同时按 id 取大的那一行(与 reconEvidence.latestRun 同一排序)', () => {
  const t = d('2026-08-02T00:00:00Z');
  const out = latestRunPerWindowTrigger([
    { id: 'x2', windowDate: '2026-08-01', trigger: 'RECHECK_T1', finishedAt: t },
    { id: 'x9', windowDate: '2026-08-01', trigger: 'RECHECK_T1', finishedAt: t },
    { id: 'x5', windowDate: '2026-08-01', trigger: 'RECHECK_T1', finishedAt: t },
  ]);
  assert.equal(out[0].latest.id, 'x9');
});

test('输出顺序:窗口日降序,同一天 T+1 → T+7 → 月末', () => {
  const t = d('2026-08-10T00:00:00Z');
  const out = latestRunPerWindowTrigger([
    { id: '1', windowDate: '2026-08-01', trigger: 'MONTH_END', finishedAt: t },
    { id: '2', windowDate: '2026-08-01', trigger: 'RECHECK_T1', finishedAt: t },
    { id: '3', windowDate: '2026-08-03', trigger: 'RECHECK_T7', finishedAt: t },
    { id: '4', windowDate: '2026-08-01', trigger: 'RECHECK_T7', finishedAt: t },
  ]);
  assert.deepEqual(out.map((x) => `${x.latest.windowDate}/${x.latest.trigger}`), [
    '2026-08-03/RECHECK_T7', '2026-08-01/RECHECK_T1', '2026-08-01/RECHECK_T7', '2026-08-01/MONTH_END',
  ]);
});

const zero = { consistentCount: 0, mismatchCount: 0, unresolvableCount: 0, pendingCount: 0, error: null };

test('标签态:四个数只要有一格非一致就不是「一致」(PRD §3.9 非一致不许绿)—— 逐格', () => {
  assert.equal(fiatRunState({ ...zero, consistentCount: 5 }, false), 'consistent');
  assert.equal(fiatRunState({ ...zero, consistentCount: 5, mismatchCount: 1 }, false), 'mismatch');
  assert.equal(fiatRunState({ ...zero, consistentCount: 5, unresolvableCount: 1 }, false), 'unresolvable');
  assert.equal(fiatRunState({ ...zero, consistentCount: 5, pendingCount: 1 }, false), 'pending');
  assert.equal(fiatRunState({ ...zero, mismatchCount: 1, unresolvableCount: 1, pendingCount: 1 }, false), 'mismatch', '不一致压过核不了 / 待判');
  assert.equal(fiatRunState({ ...zero, unresolvableCount: 1, pendingCount: 1 }, false), 'unresolvable', '核不了压过待判');
});

test('标签态:熔断中压过一切;整轮异常(error)算核不了,即使四个数全是一致', () => {
  assert.equal(fiatRunState({ ...zero, consistentCount: 9 }, true), 'circuit_open');
  assert.equal(fiatRunState({ ...zero, unresolvableCount: 101 }, true), 'circuit_open');
  assert.equal(fiatRunState({ ...zero, consistentCount: 9, error: 'boom' }, false), 'unresolvable');
});

test('标签态:四个数全 0 仍给「一致」—— 应核为 0 的「无对象」由页面三态原语(AuditTag accountsChecked)改写,不在这里判', () => {
  assert.equal(fiatRunState(zero, false), 'consistent');
});

test('覆盖率:应核 / 实核任一取不到或应核为 0 → null(页面显示「—」,不写 100%);其余走 coveragePercent 向下取整', () => {
  assert.equal(fiatRunCoverage(null, 3), null);
  assert.equal(fiatRunCoverage(4, null), null);
  assert.equal(fiatRunCoverage(0, 0), null);
  assert.equal(fiatRunCoverage(4, 3), 75);
  assert.equal(fiatRunCoverage(3, 2), 66);
  assert.equal(fiatRunCoverage(4, 4), 100);
});

// T9a(D-569 第 4 条 / D-561 小尾巴):原来这里按源码逐项比对 `fiatRecon.ts` 那份没导出的 `TRIGGER_LABEL` 与页面手抄的
// `FIAT_RUN_TRIGGER_LABEL`(防两份漂开)。两份已合成通用层 `RUN_TRIGGER_LABEL` 一份,它断的那两份手抄已不存在
// (守卫退休条款判据①)—— 换成断「只剩一份、两处都读它」。
test('轮次中文只有一份:页面与 fiatRecon.ts 差错单快照都读通用层 RUN_TRIGGER_LABEL,不许再手写一份', () => {
  assert.equal(FIAT_RUN_TRIGGER_LABEL, RUN_TRIGGER_LABEL, '法币层应原样重新导出通用层那个对象');
  for (const [k, v] of [['RECHECK_T1', 'T+1 复核'], ['RECHECK_T7', 'T+7 复核'], ['MONTH_END', '月末复核']] as const) {
    assert.equal(RUN_TRIGGER_LABEL[k], v, `${k} 的中文变了:差错单快照里「${v}发现」那一句会跟着变`);
  }
  const src = readFileSync('src/lib/fiatRecon.ts', 'utf8');
  assert.match(src, /import \{ RUN_TRIGGER_LABEL \} from '\.\/reconRunsViewSpec'/, 'fiatRecon.ts 应从通用层取轮次中文');
  assert.ok(!/RECHECK_T1:\s*'T\+1 复核'/.test(src), 'fiatRecon.ts 里又手写了一份轮次中文');
  assert.equal((src.match(/RUN_TRIGGER_LABEL\[trigger\]/g) ?? []).length, 4, '差错单快照 / 操作人文案四处都应读通用层');
});

test('「未关闭」只有 OPEN / CLAIMED / PENDING_REVIEW 三态,差错台两个视图与法币页读同一份', () => {
  assert.deepEqual([...UNCLOSED_RECON_EXCEPTION_STATUSES], ['OPEN', 'CLAIMED', 'PENDING_REVIEW']);
  const list = readFileSync('src/lib/reconExceptionList.ts', 'utf8');
  assert.equal((list.match(/UNCLOSED_RECON_EXCEPTION_STATUSES/g) ?? []).length, 3, 'reconExceptionList.ts:一处 import + 两个视图');
  assert.ok(!/'OPEN', 'CLAIMED', 'PENDING_REVIEW'/.test(list), 'reconExceptionList.ts 里又手写了一遍三态数组');
  assert.match(readFileSync('src/lib/fiatReconRunsView.ts', 'utf8'), /status: \{ in: \[\.\.\.UNCLOSED_RECON_EXCEPTION_STATUSES\] \}/);
});

test('页面三个核对页签都真的被渲染(组件在、入口在,防「能力消失」)', () => {
  const client = readFileSync('src/app/admin/reconciliation/fiat/FiatReconClient.tsx', 'utf8');
  for (const tag of ['<PerTxRecheckTab', '<BalanceCoarseTab', '<FeeReconTab', '<StatementFileTab', '<ChannelCapabilityTab']) {
    assert.ok(client.includes(tag), `FiatReconClient.tsx 没渲染 ${tag}`);
  }
  for (const [file, dim] of [['PerTxRecheckTab', 'D05'], ['BalanceCoarseTab', 'D06'], ['FeeReconTab', 'D21']] as const) {
    assert.match(readFileSync(`src/app/admin/reconciliation/fiat/${file}.tsx`, 'utf8'), new RegExp(`useFiatRuns\\('${dim}'`), `${file} 应读 ${dim}`);
  }
});

test('结论标签经三态原语 AuditTag(应核为 0 且一致才「无对象」,核不了照原样),三张表都是、对象数与加密页同一份', () => {
  const shared = readFileSync('src/app/admin/reconciliation/fiat/fiatRunsShared.tsx', 'utf8');
  const balance = readFileSync('src/app/admin/reconciliation/fiat/BalanceCoarseTab.tsx', 'utf8');
  // T9b(D-573):原来直接传应核数,「应核 0 · 核不了 1」被三态原语藏成「无对象」;改走通用层 runTagCheckedCount。
  assert.match(shared, /<AuditTag level=\{r\.state\} accountsChecked=\{runTagCheckedCount\(r\)\} mapping=\{RUN_TAG\} \/>/);
  assert.match(balance, /<AuditTag level=\{r\.state\} accountsChecked=\{runTagCheckedCount\(r\)\} mapping=\{BALANCE_RUN_TAG\} \/>/);
  for (const src of [shared, balance]) {
    assert.match(src, /import \{ runTagCheckedCount \} from '@\/lib\/reconRunsViewSpec';/, '对象数只许从通用层取,不许各写一份三元表达式');
    assert.ok(!/accountsChecked=\{r\.expectedCount\}/.test(src), '不许退回直接传应核数');
  }
});
