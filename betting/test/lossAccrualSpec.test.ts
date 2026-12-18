import test from 'node:test';
import assert from 'node:assert/strict';
import {
  lossAccrualVerdict, lossAccrualDueAt, isLossAccrualBacklog,
  LOSS_ACCRUAL_TOLERANCE_HOURS, type LossAccrualCandidate, type LossAccrualContext,
} from '../src/lib/lossAccrualSpec';

/**
 * T06 · 三方输局补计的判定层(战役「三方游戏修复」,PRD `2026-09-15-provider-loss-accrual.md` §3.3)。
 *
 * 六个条件逐条正反用例 —— 每条条件都要能被**单独**证伪(纪律 ②⁗:合并成一条断言的话,
 * 少一条判定照样绿)。
 */

const NOW = new Date('2026-09-15T12:00:00Z');
const HOUR = 3_600_000;

function baseCandidate(over: Partial<LossAccrualCandidate> = {}): LossAccrualCandidate {
  return {
    provider: 'cryptogame',
    vendorCode: null,
    netBetCents: 1000n,
    hasClosingRow: false,
    hasSettledEvent: false,
    isBetNSettle: false,
    isVoided: false,
    roundSettleTime: null,
    // 默认已到期(now − 25h,超过默认 pendingRoundHours=24)。
    firstBetAt: new Date(NOW.getTime() - 25 * HOUR),
    ...over,
  };
}

function baseCtx(over: Partial<LossAccrualContext> = {}): LossAccrualContext {
  return {
    now: NOW,
    pendingRoundHours: 24,
    since: new Date(NOW.getTime() - 365 * 24 * HOUR), // 水位很早,默认不挡任何局
    ...over,
  };
}

// ── ① settlementSignal 必须是 payoutOnly ───────────────────────────────

test('① payoutOnly 厂牌才补计:cryptogame(整家 payoutOnly)通过', () => {
  const v = lossAccrualVerdict(baseCandidate(), baseCtx());
  assert.equal(v.accrue, true);
  assert.equal(v.reason, null);
});

test('① 反例:explicit 厂牌(EliteHubz PRGM)不补计', () => {
  const v = lossAccrualVerdict(baseCandidate({ provider: 'elitehubz', vendorCode: 'PRGM' }), baseCtx());
  assert.equal(v.accrue, false);
  assert.equal(v.reason, 'not-payout-only');
});

test('① EliteHubz 已登记的 payoutOnly 厂牌(JILI/JDB)通过', () => {
  for (const vendor of ['JILI', 'JDB']) {
    const v = lossAccrualVerdict(baseCandidate({ provider: 'elitehubz', vendorCode: vendor }), baseCtx());
    assert.equal(v.accrue, true, `厂牌 ${vendor} 应该通过条件①`);
  }
});

// ── ② 净投注 > 0 ─────────────────────────────────────────────────────

test('② 净投注 > 0 才补计', () => {
  assert.equal(lossAccrualVerdict(baseCandidate({ netBetCents: 1n }), baseCtx()).accrue, true);
});

test('② 反例:撤光的局(净投注 = 0)不补计', () => {
  const v = lossAccrualVerdict(baseCandidate({ netBetCents: 0n }), baseCtx());
  assert.equal(v.accrue, false);
  assert.equal(v.reason, 'zero-net-bet');
});

// ── BetNSettle 局直接排除(D-261)─────────────────────────────────────

test('BetNSettle 局排除,不进待补计(排在「有没有下文」之前)', () => {
  const v = lossAccrualVerdict(baseCandidate({ isBetNSettle: true }), baseCtx());
  assert.equal(v.accrue, false);
  assert.equal(v.reason, 'bet-n-settle');
});

test('反例:非 BetNSettle 局正常通过这一步', () => {
  assert.equal(lossAccrualVerdict(baseCandidate({ isBetNSettle: false }), baseCtx()).accrue, true);
});

// ── ③ 没有下文,也没有已发出的事件 ────────────────────────────────────

test('③ 反例:局内已有派彩/完结回调(hasClosingRow)→ 不补计', () => {
  const v = lossAccrualVerdict(baseCandidate({ hasClosingRow: true }), baseCtx());
  assert.equal(v.accrue, false);
  assert.equal(v.reason, 'has-closing-signal');
});

test('③ 反例:局内已经发过整局结算事件(hasSettledEvent)→ 不补计(即使没有下文行)', () => {
  const v = lossAccrualVerdict(baseCandidate({ hasSettledEvent: true }), baseCtx());
  assert.equal(v.accrue, false);
  assert.equal(v.reason, 'has-closing-signal');
});

// ── ④ 没有被人工作废 ─────────────────────────────────────────────────

test('④ 反例:局被人工作废 → 不补计', () => {
  const v = lossAccrualVerdict(baseCandidate({ isVoided: true }), baseCtx());
  assert.equal(v.accrue, false);
  assert.equal(v.reason, 'voided');
});

// ── ⑤ 已到期 ─────────────────────────────────────────────────────────

test('⑤ cryptogame(有 roundSettleTime):未到预定结算时刻 → 不补计', () => {
  const v = lossAccrualVerdict(baseCandidate({
    roundSettleTime: new Date(NOW.getTime() + HOUR), // 还有 1 小时才到
    firstBetAt: new Date(NOW.getTime() - HOUR), // firstBetAt 本身很近,不该被按小时数判定
  }), baseCtx());
  assert.equal(v.accrue, false);
  assert.equal(v.reason, 'not-yet-due');
});

test('⑤ cryptogame:过了预定结算时刻 → 到期', () => {
  const v = lossAccrualVerdict(baseCandidate({
    roundSettleTime: new Date(NOW.getTime() - HOUR),
    firstBetAt: new Date(NOW.getTime() - 2 * HOUR),
  }), baseCtx());
  assert.equal(v.accrue, true);
});

test('⑤ 没有 roundSettleTime(EliteHubz):未满 pendingRoundHours → 不补计', () => {
  const v = lossAccrualVerdict(baseCandidate({
    provider: 'elitehubz', vendorCode: 'JILI', roundSettleTime: null,
    firstBetAt: new Date(NOW.getTime() - 23 * HOUR), // 未满 24h
  }), baseCtx({ pendingRoundHours: 24 }));
  assert.equal(v.accrue, false);
  assert.equal(v.reason, 'not-yet-due');
});

test('⑤ 边界:恰好满 pendingRoundHours 那一刻算到期', () => {
  const v = lossAccrualVerdict(baseCandidate({
    provider: 'elitehubz', vendorCode: 'JILI', roundSettleTime: null,
    firstBetAt: new Date(NOW.getTime() - 24 * HOUR),
  }), baseCtx({ pendingRoundHours: 24 }));
  assert.equal(v.accrue, true);
});

test('⑤ 反例(明确超过):没有 roundSettleTime、超过 pendingRoundHours → 到期', () => {
  const v = lossAccrualVerdict(baseCandidate({
    provider: 'elitehubz', vendorCode: 'JILI', roundSettleTime: null,
    firstBetAt: new Date(NOW.getTime() - 25 * HOUR),
  }), baseCtx({ pendingRoundHours: 24 }));
  assert.equal(v.accrue, true);
});

test('⑤ 平台「悬单小时数」改小 → 更快到期(宽限期与补计同源)', () => {
  const v = lossAccrualVerdict(baseCandidate({
    provider: 'elitehubz', vendorCode: 'JILI', roundSettleTime: null,
    firstBetAt: new Date(NOW.getTime() - 3 * HOUR),
  }), baseCtx({ pendingRoundHours: 2 })); // 改成 2 小时
  assert.equal(v.accrue, true);
});

// ── ⑥ 到期时刻不早于上线水位 ─────────────────────────────────────────

test('⑥ 反例:到期时刻早于上线水位 → 不回补(PO ④)', () => {
  const dueAt = new Date(NOW.getTime() - 25 * HOUR);
  const v = lossAccrualVerdict(baseCandidate({ firstBetAt: dueAt }), baseCtx({ since: NOW }));
  assert.equal(v.accrue, false);
  assert.equal(v.reason, 'before-water-mark');
});

test('⑥ 到期时刻恰好等于水位 → 允许(不早于)', () => {
  const dueAt = new Date(NOW.getTime() - 25 * HOUR);
  const v = lossAccrualVerdict(baseCandidate({ firstBetAt: dueAt }), baseCtx({ since: dueAt }));
  assert.equal(v.accrue, true);
});

test('⑥ 到期时刻晚于水位 → 允许', () => {
  const since = new Date(NOW.getTime() - 100 * HOUR);
  const v = lossAccrualVerdict(baseCandidate({ firstBetAt: new Date(NOW.getTime() - 25 * HOUR) }), baseCtx({ since }));
  assert.equal(v.accrue, true);
});

// ── 未登记厂牌:走整家回落档(与 capsOf 的回落档一致,默认 explicit)────────

test('未登记厂牌(空字符串以外的任意 vendorCode)在 cryptogame 上不影响①(cryptogame 无厂牌层)', () => {
  const v = lossAccrualVerdict(baseCandidate({ vendorCode: 'anything' }), baseCtx());
  assert.equal(v.accrue, true, 'cryptogame 是整家 payoutOnly,不受 vendorCode 干扰');
});

test('EliteHubz 未登记厂牌回落 explicit → 不补计', () => {
  const v = lossAccrualVerdict(baseCandidate({ provider: 'elitehubz', vendorCode: 'UNKNOWN_VENDOR' }), baseCtx());
  assert.equal(v.accrue, false);
  assert.equal(v.reason, 'not-payout-only');
});

// ── dueAt / 积压判据 ─────────────────────────────────────────────────

test('lossAccrualDueAt:有 roundSettleTime 用它,没有就是 firstBetAt + pendingRoundHours', () => {
  const rst = new Date('2026-09-15T00:00:00Z');
  assert.equal(lossAccrualDueAt({ roundSettleTime: rst, firstBetAt: NOW }, 24).getTime(), rst.getTime());
  const firstBetAt = new Date('2026-09-15T00:00:00Z');
  assert.equal(
    lossAccrualDueAt({ roundSettleTime: null, firstBetAt }, 24).getTime(),
    firstBetAt.getTime() + 24 * HOUR,
  );
});

test('积压判据:到期超过容忍时长才算积压,未超过不算', () => {
  const dueAt = new Date(NOW.getTime() - (LOSS_ACCRUAL_TOLERANCE_HOURS * HOUR + 1));
  assert.equal(isLossAccrualBacklog(dueAt, NOW), true);
  const dueAt2 = new Date(NOW.getTime() - (LOSS_ACCRUAL_TOLERANCE_HOURS * HOUR - 1000));
  assert.equal(isLossAccrualBacklog(dueAt2, NOW), false);
});

// ── 初始状态显出差异(纪律 ②⁶):同一份候选,改一个字段就该翻结论 ────────────

test('②⁶ 初始状态差异:只改 hasClosingRow 一个字段,结论必须从 accrue 翻成不 accrue', () => {
  const closed = { ...baseCandidate(), hasClosingRow: false };
  assert.equal(lossAccrualVerdict(closed, baseCtx()).accrue, true);
  const withClosing = { ...closed, hasClosingRow: true };
  assert.equal(lossAccrualVerdict(withClosing, baseCtx()).accrue, false);
});
