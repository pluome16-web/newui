import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  judgeTriggerOf, recheckDueAt, dueCryptoRecheckWindows, CRYPTO_RECHECK_BUFFER_MS, roundRequiresSeenFactKeys, reorgDetailLead,
  isCryptoReconRoundTrigger, isCryptoRecheckTrigger, recheckDiscoveryMark, circuitBreakTriggersFor,
  verdictForUnmatchedOrderInRound, verdictForUnmatchedWithdrawalInRound, verdictForDepositOutflowInRound,
  D03_SWEEP_RECORD_MISSING_DETAIL,
} from '../src/lib/cryptoReconSpec';
import { fiatForceRequery, isFiatReconRoundTrigger } from '../src/lib/fiatReconSpec';
import { RUN_TRIGGER_LABEL } from '../src/lib/reconRunsViewSpec';
import { FULLY_SYNCED_BUFFER_MS } from '../src/lib/chainEvidenceSpec';

// 历史回补轮(BACKFILL)判定纯层单测(T9c 第①段,战役「对账优化」,D-580 · D-581)。
// 期望值逐格写死(不从被测函数反推);「定时轮 / 复核轮行为不变」各有一条对照。

const NOT_FOUND = { found: false } as const;

// ── 回补轮「是否已到 T+7」与自动 T+7 复核同一个到期时刻(D-580 第 7 条 · T9c r2)──────────────────
test('到期时刻 = 窗口日界终点 + n 天 + 缓冲;缓冲取取数层「取全了」那一条(1 小时)', () => {
  assert.equal(CRYPTO_RECHECK_BUFFER_MS, FULLY_SYNCED_BUFFER_MS);
  assert.equal(CRYPTO_RECHECK_BUFFER_MS, 3_600_000);
  // tz=0:09-18 的日界终点 = 09-19T00:00Z;T+7 到期 = 09-26T01:00Z
  assert.equal(recheckDueAt('2026-09-18', 7, 0, CRYPTO_RECHECK_BUFFER_MS).toISOString(), '2026-09-26T01:00:00.000Z');
  // UTC+8:09-18 的日界终点 = 09-18T16:00Z;T+7 到期 = 09-25T17:00Z
  assert.equal(recheckDueAt('2026-09-18', 7, 480, CRYPTO_RECHECK_BUFFER_MS).toISOString(), '2026-09-25T17:00:00.000Z');
  assert.equal(recheckDueAt('2026-09-18', 1, 0, CRYPTO_RECHECK_BUFFER_MS).toISOString(), '2026-09-20T01:00:00.000Z');
});

test('回补轮边界:T+7 到期时刻前 1 毫秒 → 按定时轮判', () => {
  assert.equal(judgeTriggerOf('BACKFILL', '2026-09-18', new Date('2026-09-26T00:59:59.999Z'), 0), 'SCHEDULED');
  assert.equal(judgeTriggerOf('BACKFILL', '2026-09-18', new Date('2026-09-25T16:59:59.999Z'), 480), 'SCHEDULED');
});

test('回补轮边界:恰到 T+7 到期时刻 → 按 T+7 判', () => {
  assert.equal(judgeTriggerOf('BACKFILL', '2026-09-18', new Date('2026-09-26T01:00:00.000Z'), 0), 'RECHECK_T7');
  assert.equal(judgeTriggerOf('BACKFILL', '2026-09-18', new Date('2026-09-25T17:00:00.000Z'), 480), 'RECHECK_T7');
});

test('回补轮与自动 T+7 同一时刻翻转:自动复核把 (窗口, RECHECK_T7) 列为到期的那一毫秒,回补才按 T+7 判', () => {
  for (const tz of [0, 480, -300]) {
    const dueAt = recheckDueAt('2026-09-18', 7, tz, CRYPTO_RECHECK_BUFFER_MS).getTime();
    const listed = (ms: number) => dueCryptoRecheckWindows(new Date(ms), tz, CRYPTO_RECHECK_BUFFER_MS)
      .some((w) => w.windowDate === '2026-09-18' && w.trigger === 'RECHECK_T7');
    assert.equal(listed(dueAt - 1), false, `tz=${tz} 前 1 毫秒自动复核还没到期`);
    assert.equal(judgeTriggerOf('BACKFILL', '2026-09-18', new Date(dueAt - 1), tz), 'SCHEDULED', `tz=${tz}`);
    assert.equal(listed(dueAt), true, `tz=${tz} 到期那一刻自动复核列出`);
    assert.equal(judgeTriggerOf('BACKFILL', '2026-09-18', new Date(dueAt), tz), 'RECHECK_T7', `tz=${tz}`);
  }
});

test('自动复核到期枚举行为不变:每一项的 dueAt 都等于共享到期时刻', () => {
  const now = new Date('2026-09-27T12:00:00Z');
  const due = dueCryptoRecheckWindows(now, 0, FULLY_SYNCED_BUFFER_MS);
  assert.ok(due.length > 0);
  for (const w of due) {
    const days = w.trigger === 'RECHECK_T1' ? 1 : 7;
    assert.equal(w.dueAt.toISOString(), recheckDueAt(w.windowDate, days, 0, FULLY_SYNCED_BUFFER_MS).toISOString(), `${w.windowDate}/${w.trigger}`);
  }
  // 与 T8c 单测同一组写死的期望(改前改后一致):T+1 列出 09-18…09-25,T+7 列出 09-12…09-19
  const t1 = due.filter((w) => w.trigger === 'RECHECK_T1').map((w) => w.windowDate).sort();
  const t7 = due.filter((w) => w.trigger === 'RECHECK_T7').map((w) => w.windowDate).sort();
  assert.deepEqual(t1, ['2026-09-18', '2026-09-19', '2026-09-20', '2026-09-21', '2026-09-22', '2026-09-23', '2026-09-24', '2026-09-25']);
  assert.deepEqual(t7, ['2026-09-12', '2026-09-13', '2026-09-14', '2026-09-15', '2026-09-16', '2026-09-17', '2026-09-18', '2026-09-19']);
});

test('非回补轮原样返回:定时轮 / 人工 / 复核轮的判法与窗口多老无关(行为不变)', () => {
  const now = new Date('2026-09-28T10:00:00Z');
  for (const t of ['SCHEDULED', 'MANUAL', 'RECHECK_T1', 'RECHECK_T7', 'MONTH_END', 'UPLOAD']) {
    for (const wd of ['2026-09-27', '2026-09-21', '2026-08-01']) {
      assert.equal(judgeTriggerOf(t, wd, now, 0), t, `${t} @ ${wd}`);
    }
  }
});

test('回补轮判法接进三个按轮次分派的判定:老窗口判重组 / 字段不符,新窗口按定时轮', () => {
  const now = new Date('2026-09-28T10:00:00Z');
  const old = judgeTriggerOf('BACKFILL', '2026-09-18', now, 0);
  const young = judgeTriggerOf('BACKFILL', '2026-09-25', now, 0);
  // D01 已入账充值在链上不见
  assert.deepEqual(verdictForUnmatchedOrderInRound('CREDITED', NOT_FOUND, old), { outcome: 'exception', kind: 'reorg' });
  assert.deepEqual(verdictForUnmatchedOrderInRound('CREDITED', NOT_FOUND, young), { outcome: 'exception', kind: 'theirs_missing' });
  // D02 已确认提现在链上不见
  assert.deepEqual(verdictForUnmatchedWithdrawalInRound('CONFIRMED', NOT_FOUND, old), { outcome: 'exception', kind: 'reorg' });
  assert.deepEqual(verdictForUnmatchedWithdrawalInRound('CONFIRMED', NOT_FOUND, young), { outcome: 'exception', kind: 'theirs_missing' });
  // D03 充值地址 → 国库,没有归集记录
  assert.deepEqual(verdictForDepositOutflowInRound(true, false, old), { outcome: 'exception', kind: 'field_diff', detail: D03_SWEEP_RECORD_MISSING_DETAIL });
  assert.deepEqual(verdictForDepositOutflowInRound(true, false, young), { outcome: 'pending' });
  // 直接把 BACKFILL 喂给判定函数(不经映射)= 老判法认不出,按定时轮 —— 所以 IO 层必须先映射
  assert.deepEqual(verdictForUnmatchedOrderInRound('CREDITED', NOT_FOUND, 'BACKFILL'), { outcome: 'exception', kind: 'theirs_missing' });
});

// ── 只认本轮事实 · 轮次归属 ────────────────────────────────────────────────────────
test('回补轮必须带本轮事实键;定时轮 / 人工 / 复核轮不收紧(行为不变)', () => {
  assert.equal(roundRequiresSeenFactKeys('BACKFILL'), true);
  for (const t of ['SCHEDULED', 'MANUAL', 'RECHECK_T1', 'RECHECK_T7']) assert.equal(roundRequiresSeenFactKeys(t), false, t);
});

test('取数与勾对同一次调用的轮次:复核两轮 + 回补;isCryptoRecheckTrigger 不变', () => {
  assert.equal(isCryptoReconRoundTrigger('BACKFILL'), true);
  assert.equal(isCryptoReconRoundTrigger('RECHECK_T1'), true);
  assert.equal(isCryptoReconRoundTrigger('RECHECK_T7'), true);
  assert.equal(isCryptoReconRoundTrigger('SCHEDULED'), false);
  assert.equal(isCryptoReconRoundTrigger('MANUAL'), false);
  assert.equal(isCryptoReconRoundTrigger(null), false);
  assert.equal(isCryptoRecheckTrigger('BACKFILL'), false); // 到期复核枚举不含回补
});

// ── 回补发现 · 熔断分组(D-580 第 6 / 8 条)────────────────────────────────────────────
test('回补发现标记:键值与操作人;复核两轮原样;定时轮与人工重跑不打标', () => {
  assert.deepEqual(recheckDiscoveryMark('BACKFILL'), { detectedBy: 'BACKFILL', detectedByLabel: '历史回补发现', actorLabel: '系统(历史回补发现)' });
  assert.deepEqual(recheckDiscoveryMark('RECHECK_T1'), { detectedBy: 'RECHECK_T1', detectedByLabel: 'T+1 复核发现', actorLabel: '系统(T+1 复核发现)' });
  assert.deepEqual(recheckDiscoveryMark('RECHECK_T7'), { detectedBy: 'RECHECK_T7', detectedByLabel: 'T+7 复核发现', actorLabel: '系统(T+7 复核发现)' });
  assert.equal(recheckDiscoveryMark('SCHEDULED'), null);
  assert.equal(recheckDiscoveryMark('MANUAL'), null);
  assert.equal(recheckDiscoveryMark('UPLOAD'), null);
});

test('加密「历史回补发现」与法币 D05 的「历史回补」同源于轮次中文', () => {
  assert.equal(RUN_TRIGGER_LABEL.BACKFILL, '历史回补');
  assert.equal(recheckDiscoveryMark('BACKFILL')?.detectedByLabel, `${RUN_TRIGGER_LABEL.BACKFILL}发现`);
  // 法币 D05 的操作人文案(fiatRecon.ts)= `系统(D05 法币逐笔复核 · ${RUN_TRIGGER_LABEL[trigger]}发现)`
  const fiatSrc = readFileSync('src/lib/fiatRecon.ts', 'utf8');
  assert.match(fiatSrc, /actorLabel: dim === 'D20' \? '系统\(D20 账本闭合核对 · 法币\)' : `系统\(D05 法币逐笔复核 · \$\{RUN_TRIGGER_LABEL\[trigger\]\}发现\)`/);
  assert.match(fiatSrc, /detectedBy: trigger, detectedByLabel: RUN_TRIGGER_LABEL\[trigger\]/);
});

test('熔断分组:回补轮自成一组;复核两轮各自一组;定时轮与人工重跑共用一组(D04 走的就是这一支,不变)', () => {
  assert.deepEqual(circuitBreakTriggersFor('BACKFILL'), ['BACKFILL']);
  assert.deepEqual(circuitBreakTriggersFor('RECHECK_T1'), ['RECHECK_T1']);
  assert.deepEqual(circuitBreakTriggersFor('RECHECK_T7'), ['RECHECK_T7']);
  assert.deepEqual(circuitBreakTriggersFor('SCHEDULED'), ['SCHEDULED', 'MANUAL']);
  assert.deepEqual(circuitBreakTriggersFor('MANUAL'), ['SCHEDULED', 'MANUAL']);
});

test('重组快照说明:T+7 复核原文不变;回补写明已过 T+7 复核时点', () => {
  assert.equal(reorgDetailLead('RECHECK_T7'), 'T+7 复核');
  assert.equal(reorgDetailLead('BACKFILL'), '历史回补(已过 T+7 复核时点)');
});

test('熔断放行 / 重跑的分派:六个加密维度函数都按 isCryptoReconRoundTrigger 走原轮次(含回补),不再只认复核两轮', () => {
  const src = readFileSync('src/lib/reconCircuitBreakActions.ts', 'utf8');
  assert.equal((src.match(/if \(isCryptoReconRoundTrigger\(trigger\)\) return judgeRecheckWindow\('D0[123]'/g) ?? []).length, 6);
  assert.doesNotMatch(src, /isCryptoRecheckTrigger\(/, '放行 / 重跑又回到只认复核两轮 —— 回补轮熔断会被重跑成人工轮');
  assert.match(src, /if \(!isFiatReconRoundTrigger\(t\)\)/, 'D05 / D21 放行认轮次应走同一个判据(含 BACKFILL)');
});

// ── 法币 D05(D-580 第 6 条)──────────────────────────────────────────────────────────
test('法币回补一律重新查单;复核轮不显式要求时照旧复用存证(行为不变)', () => {
  assert.equal(fiatForceRequery('BACKFILL', undefined), true);
  assert.equal(fiatForceRequery('BACKFILL', false), true);
  assert.equal(fiatForceRequery('RECHECK_T1', undefined), false);
  assert.equal(fiatForceRequery('RECHECK_T7', false), false);
  assert.equal(fiatForceRequery('MONTH_END', undefined), false);
  assert.equal(fiatForceRequery('RECHECK_T1', true), true); // 熔断「重跑」显式要求
});

test('法币 D05 一轮可以是哪几种轮次:三个复核时点 + 回补', () => {
  for (const t of ['RECHECK_T1', 'RECHECK_T7', 'MONTH_END', 'BACKFILL']) assert.equal(isFiatReconRoundTrigger(t), true, t);
  for (const t of ['SCHEDULED', 'MANUAL', 'UPLOAD', '', null, undefined]) assert.equal(isFiatReconRoundTrigger(t), false, String(t));
});

