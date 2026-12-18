import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  dueCryptoRecheckWindows, observationsSeenThisRound, reorgJudgedOn,
  verdictForUnmatchedOrderInRound, verdictForUnmatchedWithdrawalInRound, verdictForDepositOutflowInRound,
  recheckDiscoveryMark, circuitBreakTriggersFor, isCryptoRecheckTrigger,
  CRYPTO_RECHECK_LOOKBACK_DAYS, D03_SWEEP_RECORD_MISSING_DETAIL,
} from '../src/lib/cryptoReconSpec';
import { FULLY_SYNCED_BUFFER_MS } from '../src/lib/chainEvidenceSpec';

// 加密勾对 T+1 / T+7 复核 · 链重组 · 「复核发现」判定纯层单测(T8c,战役「对账优化」,D-514)。
// 期望值逐格写死(不从被测函数反推)。

// ── 到期窗口枚举(D-514 ①)─────────────────────────────────────────────────────
test('到期窗口:回看 8 天内已到期的 T+1 / T+7 都列出来,超出 8 天的不补;按到期升序', () => {
  const now = new Date('2026-09-27T12:00:00Z'); // tz=0
  const due = dueCryptoRecheckWindows(now, 0, FULLY_SYNCED_BUFFER_MS);
  const t1 = due.filter((w) => w.trigger === 'RECHECK_T1').map((w) => w.windowDate).sort();
  // T+1 到期 = 窗口终点 + 1 天 + 1 小时 = 窗口起点 + 2 天 1 小时:09-25 在 09-27 01:00 到期(已到),
  // 09-26 在 09-28 01:00(未到);09-18 在 09-20 01:00 到期,距今 7 天 11 小时(在 8 天内),09-17 已超 8 天。
  assert.deepEqual(t1, ['2026-09-18', '2026-09-19', '2026-09-20', '2026-09-21', '2026-09-22', '2026-09-23', '2026-09-24', '2026-09-25']);
  const t7 = due.filter((w) => w.trigger === 'RECHECK_T7').map((w) => w.windowDate).sort();
  assert.deepEqual(t7, ['2026-09-12', '2026-09-13', '2026-09-14', '2026-09-15', '2026-09-16', '2026-09-17', '2026-09-18', '2026-09-19']);
  for (let i = 1; i < due.length; i++) assert.ok(due[i - 1].dueAt.getTime() <= due[i].dueAt.getTime());
  assert.equal(CRYPTO_RECHECK_LOOKBACK_DAYS, 8);
});

test('到期边界:恰好到期那一毫秒算到期,早 1 毫秒不算(租户时区 UTC+8)', () => {
  // 窗口 2026-09-21(UTC+8)= [09-20T16:00Z, 09-21T16:00Z);T+1 到期 = 09-22T16:00Z + 1h = 09-22T17:00Z。
  const at = new Date('2026-09-22T17:00:00Z').getTime();
  const has = (ms: number) => dueCryptoRecheckWindows(new Date(ms), 480, FULLY_SYNCED_BUFFER_MS)
    .some((w) => w.trigger === 'RECHECK_T1' && w.windowDate === '2026-09-21');
  assert.equal(has(at - 1), false);
  assert.equal(has(at), true);
  // T+7:09-28T17:00Z
  const t7At = new Date('2026-09-28T17:00:00Z').getTime();
  const hasT7 = (ms: number) => dueCryptoRecheckWindows(new Date(ms), 480, FULLY_SYNCED_BUFFER_MS)
    .some((w) => w.trigger === 'RECHECK_T7' && w.windowDate === '2026-09-21');
  assert.equal(hasT7(t7At - 1), false);
  assert.equal(hasT7(t7At), true);
});

test('漏跑补扫:定时任务停了两天,恢复那一刻两个窗口的 T+1 都在列表里(不是只看前 1 天)', () => {
  // 正常应在 09-22 01:00 复核 09-20、09-23 01:00 复核 09-21;任务停到 09-24 02:00 才恢复。
  const due = dueCryptoRecheckWindows(new Date('2026-09-24T02:00:00Z'), 0, FULLY_SYNCED_BUFFER_MS);
  const t1 = due.filter((w) => w.trigger === 'RECHECK_T1').map((w) => w.windowDate);
  assert.ok(t1.includes('2026-09-20') && t1.includes('2026-09-21') && t1.includes('2026-09-22'), JSON.stringify(t1));
  assert.ok(!t1.includes('2026-09-23'), '09-23 的 T+1 要到 09-25 01:00 才到期');
});

// ── 只认本轮取到的事实(D-514 ②)───────────────────────────────────────────────
test('观测过滤:不传集合 = 全部(定时轮不变);传了只留集合里的;空集合 = 一条不留', () => {
  const obs = [{ factKey: 'a:0', v: 1 }, { factKey: 'b:0', v: 2 }, { factKey: 'a:0', v: 3 }];
  assert.deepEqual(observationsSeenThisRound(obs, undefined), obs);
  assert.deepEqual(observationsSeenThisRound(obs, ['a:0']).map((o) => o.v), [1, 3]);
  assert.deepEqual(observationsSeenThisRound(obs, []), []);
  assert.deepEqual(observationsSeenThisRound(obs, ['zzz']), []);
});

// ── 重组只在 T+7 判(D-514 ③)─────────────────────────────────────────────────
test('充值单:T+7 且已入账 → 点查不存在判重组;存在且相等一致;查不了核不了;存在但不等仍是 theirs_missing', () => {
  assert.deepEqual(verdictForUnmatchedOrderInRound('CREDITED', { found: false }, 'RECHECK_T7'), { outcome: 'exception', kind: 'reorg' });
  assert.deepEqual(verdictForUnmatchedOrderInRound('CREDITED', { found: true, equalAmount: true }, 'RECHECK_T7'), { outcome: 'consistent' });
  assert.deepEqual(verdictForUnmatchedOrderInRound('CREDITED', { lookupFailed: true }, 'RECHECK_T7'), { outcome: 'unresolvable' });
  assert.deepEqual(verdictForUnmatchedOrderInRound('CREDITED', { found: true, equalAmount: false }, 'RECHECK_T7'), { outcome: 'exception', kind: 'theirs_missing' });
});

test('充值单:T+1 / 定时轮 / 人工重跑遇到同样「消失」仍判 theirs_missing,不判重组;非已入账状态不走重组', () => {
  for (const t of ['RECHECK_T1', 'SCHEDULED', 'MANUAL']) {
    assert.deepEqual(verdictForUnmatchedOrderInRound('CREDITED', { found: false }, t), { outcome: 'exception', kind: 'theirs_missing' }, t);
  }
  assert.deepEqual(verdictForUnmatchedOrderInRound('CONFIRMING', { found: false }, 'RECHECK_T7'), { outcome: 'pending' });
  assert.deepEqual(verdictForUnmatchedOrderInRound('CREATED', { found: false }, 'RECHECK_T7'), { outcome: 'exception', kind: 'theirs_missing' });
  assert.equal(reorgJudgedOn('RECHECK_T7'), true);
  assert.equal(reorgJudgedOn('RECHECK_T1'), false);
});

test('提现:T+7 且已确认 → 点查不存在判重组;SENT 或 T+1 仍是 theirs_missing', () => {
  assert.deepEqual(verdictForUnmatchedWithdrawalInRound('CONFIRMED', { found: false }, 'RECHECK_T7'), { outcome: 'exception', kind: 'reorg' });
  assert.deepEqual(verdictForUnmatchedWithdrawalInRound('CONFIRMED', { found: true, equalAmount: true }, 'RECHECK_T7'), { outcome: 'consistent' });
  assert.deepEqual(verdictForUnmatchedWithdrawalInRound('CONFIRMED', { lookupFailed: true }, 'RECHECK_T7'), { outcome: 'unresolvable' });
  assert.deepEqual(verdictForUnmatchedWithdrawalInRound('SENT', { found: false }, 'RECHECK_T7'), { outcome: 'exception', kind: 'theirs_missing' });
  assert.deepEqual(verdictForUnmatchedWithdrawalInRound('CONFIRMED', { found: false }, 'RECHECK_T1'), { outcome: 'exception', kind: 'theirs_missing' });
  assert.deepEqual(verdictForUnmatchedWithdrawalInRound('CONFIRMED', { found: false }, 'SCHEDULED'), { outcome: 'exception', kind: 'theirs_missing' });
});

// ── D03 等补录(D-514 ⑥)────────────────────────────────────────────────────────
test('归集:到国库无记录 —— T+7 判字段不符(带说明),T+1 与定时轮仍待判;其余分支不受轮次影响', () => {
  assert.deepEqual(verdictForDepositOutflowInRound(true, false, 'RECHECK_T7'), { outcome: 'exception', kind: 'field_diff', detail: D03_SWEEP_RECORD_MISSING_DETAIL });
  assert.equal(D03_SWEEP_RECORD_MISSING_DETAIL, '归集记录缺失,补录未捕回');
  assert.deepEqual(verdictForDepositOutflowInRound(true, false, 'RECHECK_T1'), { outcome: 'pending' });
  assert.deepEqual(verdictForDepositOutflowInRound(true, false, 'SCHEDULED'), { outcome: 'pending' });
  assert.deepEqual(verdictForDepositOutflowInRound(true, true, 'RECHECK_T7'), { outcome: 'consistent' });
  assert.deepEqual(verdictForDepositOutflowInRound(false, false, 'RECHECK_T7'), { outcome: 'exception', kind: 'unregistered_outflow' });
});

// ── 复核发现 · 熔断分组(D-514 ④⑧)──────────────────────────────────────────────
test('复核发现标记:T+1 / T+7 各自的键值与操作人;定时轮与人工重跑不打标', () => {
  assert.deepEqual(recheckDiscoveryMark('RECHECK_T1'), { detectedBy: 'RECHECK_T1', detectedByLabel: 'T+1 复核发现', actorLabel: '系统(T+1 复核发现)' });
  assert.deepEqual(recheckDiscoveryMark('RECHECK_T7'), { detectedBy: 'RECHECK_T7', detectedByLabel: 'T+7 复核发现', actorLabel: '系统(T+7 复核发现)' });
  assert.equal(recheckDiscoveryMark('SCHEDULED'), null);
  assert.equal(recheckDiscoveryMark('MANUAL'), null);
});

test('熔断记录分组:复核轮只看本轮次;定时轮与人工重跑共用一组(与 T8a 原行为一致)', () => {
  assert.deepEqual(circuitBreakTriggersFor('RECHECK_T1'), ['RECHECK_T1']);
  assert.deepEqual(circuitBreakTriggersFor('RECHECK_T7'), ['RECHECK_T7']);
  assert.deepEqual(circuitBreakTriggersFor('SCHEDULED'), ['SCHEDULED', 'MANUAL']);
  assert.deepEqual(circuitBreakTriggersFor('MANUAL'), ['SCHEDULED', 'MANUAL']);
  assert.equal(isCryptoRecheckTrigger('RECHECK_T7'), true);
  assert.equal(isCryptoRecheckTrigger('MONTH_END'), false);
  assert.equal(isCryptoRecheckTrigger(null), false);
});
