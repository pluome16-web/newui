import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RUNS_MAX_SPAN_DAYS, RUNS_DEFAULT_SPAN_DAYS, RUN_TRIGGER_LABEL,
  resolveRunsRange, latestRunPerWindowTrigger, reconRunState, reconRunCoverage, openCircuitKeys, addDays, runTagCheckedCount,
} from '../src/lib/reconRunsViewSpec';
import { auditTriState } from '../src/lib/auditTriStateSpec';
import * as fiat from '../src/lib/fiatReconRunsViewSpec';

// ════════════════════════════════════════════════════════════════════════════
// 对账结论表的通用读取口径(T9a,战役「对账优化」,D-569 第 4 条):法币三个核对页签与加密四个页签读同一份。
// 法币层的原测试(`fiatReconRunsViewSpec.test.ts`)经重新导出仍原样跑;这里钉通用层自己的每一格,外加「法币名字就是通用层那个函数」。
// ════════════════════════════════════════════════════════════════════════════

const d = (iso: string) => new Date(iso);
const zero = { consistentCount: 0, mismatchCount: 0, unresolvableCount: 0, pendingCount: 0, error: null };

test('法币层是重新导出,不是另一份实现(同一个函数 / 同一个对象 / 同一个数)', () => {
  assert.equal(fiat.resolveFiatRunsRange, resolveRunsRange);
  assert.equal(fiat.fiatRunState, reconRunState);
  assert.equal(fiat.fiatRunCoverage, reconRunCoverage);
  assert.equal(fiat.latestRunPerWindowTrigger, latestRunPerWindowTrigger);
  assert.equal(fiat.addDays, addDays);
  assert.equal(fiat.FIAT_RUN_TRIGGER_LABEL, RUN_TRIGGER_LABEL);
  assert.equal(fiat.FIAT_RUNS_MAX_SPAN_DAYS, RUNS_MAX_SPAN_DAYS);
  assert.equal(fiat.FIAT_RUNS_DEFAULT_SPAN_DAYS, RUNS_DEFAULT_SPAN_DAYS);
});

test('取最新:同一 (窗口, 轮次) 留 finishedAt 最晚的一行(相同比 id),不同链不同轮次各自一格', () => {
  const rows = [
    { id: 'a', windowDate: '2026-09-01', trigger: 'SCHEDULED', finishedAt: d('2026-09-02T01:00:00Z'), tag: 'first' },
    { id: 'b', windowDate: '2026-09-01', trigger: 'SCHEDULED', finishedAt: d('2026-09-02T03:00:00Z'), tag: 'second' },
    { id: 'c', windowDate: '2026-09-01', trigger: 'RECHECK_T1', finishedAt: d('2026-09-03T01:00:00Z'), tag: 't1' },
  ];
  for (const input of [rows, [...rows].reverse()]) {
    const out = latestRunPerWindowTrigger(input);
    const sched = out.find((x) => x.latest.trigger === 'SCHEDULED')!;
    assert.equal(sched.latest.tag, 'second');
    assert.equal(sched.runs, 2);
    assert.equal(out.length, 2);
  }
});

test('状态优先级逐格:熔断中 > 整轮异常 > 不一致 > 核不了 > 待判 > 一致', () => {
  const all = { consistentCount: 3, mismatchCount: 1, unresolvableCount: 1, pendingCount: 1, error: null };
  assert.equal(reconRunState(all, true), 'circuit_open');
  assert.equal(reconRunState({ ...all, error: 'boom' }, false), 'unresolvable');
  assert.equal(reconRunState(all, false), 'mismatch');
  assert.equal(reconRunState({ ...all, mismatchCount: 0 }, false), 'unresolvable');
  assert.equal(reconRunState({ ...all, mismatchCount: 0, unresolvableCount: 0 }, false), 'pending');
  assert.equal(reconRunState({ ...zero, consistentCount: 3 }, false), 'consistent');
});

test('应核 0 不绿:四个数全 0 的标签态交给页面三态原语改「无对象」,覆盖率给 null 不给 100%', () => {
  // 这一格的「一致」在页面上由 AuditTag accountsChecked=expectedCount(0)改写成「无对象」;这里两件事都要成立:
  // 纯层不自己编一个新状态,且覆盖率不冒充 100%(冒充 = 页面上一排绿色的 100%)。
  assert.equal(reconRunState(zero, false), 'consistent');
  assert.equal(reconRunCoverage(0, 0), null);
  assert.equal(reconRunCoverage(0, 5), null);
});

test('覆盖率:取不到任一头 → null;其余向下取整', () => {
  assert.equal(reconRunCoverage(null, 1), null);
  assert.equal(reconRunCoverage(3, null), null);
  assert.equal(reconRunCoverage(3, 2), 66);
  assert.equal(reconRunCoverage(8, 8), 100);
});

test('范围校验:默认 30 天 · 恰好 62 天放行 · 63 天拒 · 只给一头拒 · 格式错拒', () => {
  assert.deepEqual(resolveRunsRange({}, '2026-09-28'), { ok: true, from: '2026-08-30', to: '2026-09-28' });
  assert.equal(resolveRunsRange({ from: '2026-06-01', to: '2026-08-01' }, '2026-09-28').ok, true);
  assert.equal(resolveRunsRange({ from: '2026-05-31', to: '2026-08-01' }, '2026-09-28').ok, false);
  assert.equal(resolveRunsRange({ from: '2026-08-01' }, '2026-09-28').ok, false);
  assert.equal(resolveRunsRange({ from: '2026-02-30', to: '2026-03-01' }, '2026-09-28').ok, false);
});

test('轮次中文:每个轮次枚举值都有中文(加密的定时 / 手动也在),复核三项与差错单快照文案一致', () => {
  for (const k of ['SCHEDULED', 'RECHECK_T1', 'RECHECK_T7', 'MONTH_END', 'BACKFILL', 'MANUAL', 'UPLOAD']) {
    assert.ok(RUN_TRIGGER_LABEL[k], `${k} 没有中文`);
  }
  assert.equal(RUN_TRIGGER_LABEL.RECHECK_T7, 'T+7 复核');
});

test('熔断中:每格只看最新一条熔断记录(输入顺序无关);放行后再熔断以最新为准', () => {
  const t = (h: number) => d(`2026-09-02T0${h}:00:00Z`);
  const rows = [
    { id: '1', windowDate: '2026-09-01', trigger: 'SCHEDULED', status: 'OPEN', createdAt: t(1) },
    { id: '2', windowDate: '2026-09-01', trigger: 'SCHEDULED', status: 'RELEASED', createdAt: t(2) },
    { id: '3', windowDate: '2026-09-01', trigger: 'RECHECK_T1', status: 'RELEASED', createdAt: t(1) },
    { id: '4', windowDate: '2026-09-01', trigger: 'RECHECK_T1', status: 'OPEN', createdAt: t(3) },
  ];
  for (const input of [rows, [...rows].reverse()]) {
    assert.deepEqual([...openCircuitKeys(input)], ['2026-09-01|RECHECK_T1']);
  }
  // 同一时刻两条:按 id 取大的
  assert.deepEqual([...openCircuitKeys([
    { id: 'a', windowDate: 'w', trigger: 'SCHEDULED', status: 'OPEN', createdAt: t(1) },
    { id: 'b', windowDate: 'w', trigger: 'SCHEDULED', status: 'RELEASED', createdAt: t(1) },
  ])], []);
});

test('结论列交给三态原语的对象数(T9b / D-573):只有「一致」传应核数,「应核 0 · 核不了 1」照「核不了」显示、不许藏成「无对象」', () => {
  const MAP = { consistent: { color: 'green', text: '一致' }, unresolvable: { color: 'default', text: '核不了' }, mismatch: { color: 'red', text: '不一致' } };
  // 一致 + 应核 0 → 「无对象」(不绿)
  assert.equal(runTagCheckedCount({ state: 'consistent', expectedCount: 0 }), 0);
  assert.deepEqual(auditTriState('consistent', runTagCheckedCount({ state: 'consistent', expectedCount: 0 }), MAP), { color: 'default', text: '无对象' });
  // 一致 + 应核 > 0 → 一致
  assert.deepEqual(auditTriState('consistent', runTagCheckedCount({ state: 'consistent', expectedCount: 5 }), MAP), { color: 'green', text: '一致' });
  // 核不了 + 应核 0(取数层没结论 / 整轮异常)→ 「核不了」,不是「无对象」—— 这是法币页此前藏掉的那一格
  const unres = { ...zero, unresolvableCount: 1 };
  assert.equal(reconRunState(unres, false), 'unresolvable');
  assert.equal(runTagCheckedCount({ state: reconRunState(unres, false), expectedCount: 0 }), null);
  assert.deepEqual(auditTriState('unresolvable', runTagCheckedCount({ state: 'unresolvable', expectedCount: 0 }), MAP), { color: 'default', text: '核不了' });
  // 不一致 + 应核 0 同理照原状态
  assert.deepEqual(auditTriState('mismatch', runTagCheckedCount({ state: 'mismatch', expectedCount: 0 }), MAP), { color: 'red', text: '不一致' });
  // 对照:直接传应核数(改前写法)就会把核不了藏成「无对象」—— 这条钉住改前为什么是缺陷
  assert.deepEqual(auditTriState('unresolvable', 0, MAP), { color: 'default', text: '无对象' });
});
