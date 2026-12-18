import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateRegistration, reregisterDecision, displayStatusOf, sumConfirmedInWindow, withdrawalExplainsDiff,
  ORPHAN_GRACE_MS, WITHDRAWN_AT_FUTURE_SKEW_MS, EXTERNAL_REF_MAX, type HolderState,
} from '../src/lib/merchantWithdrawalSpec';
import { judgeBalanceWindow, resolveBalanceWindows, sumOurs, type SnapshotPoint, type WindowOurs } from '../src/lib/fiatBalanceSpec';
import { needsReview } from '../src/lib/reconExceptionSpec';

// 商户出金登记(T10e 第②段,战役「对账优化」)口径纯层 + D06 扣除 + 晚登记一人关单判定的单测。
// 行为(真库 + 真路由 + 审批)在 `scripts/e2e-fiat-merchant-withdrawal.ts` 里再验一遍;这里钉每个分支与边界。

const NOW = new Date('2026-07-05T12:00:00+08:00');
const OFF = 480;
const snap = (day: string, balance: bigint, hhmm = '00:31'): SnapshotPoint => ({
  snapshotDate: day, takenAt: new Date(`${day}T${hhmm}:00+08:00`), balanceMinor: balance,
});
const ours = (net: bigint, count: number, extra: Partial<WindowOurs> = {}): WindowOurs => ({
  count, netMinor: net, paidMinor: net, feeMinor: 0n, paidUnknownCount: 0, feeUnknownCount: 0, ...extra,
});
const draft = (over: Partial<Parameters<typeof validateRegistration>[0]> = {}) => validateRegistration({
  amountMinor: 50_000n, currency: 'CNY', expectedCurrency: 'CNY', withdrawnAt: new Date('2026-07-05T10:00:00+08:00'),
  externalRef: '  WD-001  ', note: '  ', now: NOW, ...over,
});

// ── ① 提交校验 ────────────────────────────────────────────────────────────────

test('校验:合法 → 单号去首尾空白、空备注存 null', () => {
  const r = draft();
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.value.externalRef, 'WD-001');
    assert.equal(r.value.note, null);
    assert.equal(r.value.amountMinor, 50_000n);
  }
});

test('校验:金额 ≤ 0 拒绝,原因可读', () => {
  for (const amountMinor of [0n, -1n]) {
    const r = draft({ amountMinor });
    assert.deepEqual(r, { ok: false, error: '出金金额必须大于 0' });
  }
});

test('校验:币种与该通道余额币种不一致 → 拒绝并点名两个币种', () => {
  const r = draft({ currency: 'USD' });
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.error, /USD.*CNY/);
});

test('校验:缺单号 / 单号全空白 / 超长 → 拒绝', () => {
  for (const externalRef of ['', '   ']) {
    const r = draft({ externalRef });
    assert.deepEqual(r, { ok: false, error: '请填写通道侧的出金单号' });
  }
  const long = draft({ externalRef: 'x'.repeat(EXTERNAL_REF_MAX + 1) });
  assert.equal(long.ok, false);
  assert.equal(draft({ externalRef: 'x'.repeat(EXTERNAL_REF_MAX) }).ok, true, '恰好上限要放行');
});

test('校验:出金时刻晚于现在(超钟差)拒绝;钟差之内放行;非法时刻拒绝', () => {
  assert.equal(draft({ withdrawnAt: new Date(NOW.getTime() + WITHDRAWN_AT_FUTURE_SKEW_MS) }).ok, true);
  const r = draft({ withdrawnAt: new Date(NOW.getTime() + WITHDRAWN_AT_FUTURE_SKEW_MS + 1) });
  assert.deepEqual(r, { ok: false, error: '出金时刻不能晚于现在' });
  assert.deepEqual(draft({ withdrawnAt: new Date('not-a-date') }), { ok: false, error: '出金时刻格式不对' });
});

// ── ② 同单号重登 ──────────────────────────────────────────────────────────────

const holder = (over: Partial<HolderState>): HolderState => ({
  status: 'PENDING', approvalRequestId: 'ap1', approval: { status: 'PENDING' },
  createdAt: new Date(NOW.getTime() - 10 * 60_000), now: NOW, ...over,
});

test('重登:旧行已生效 → 409;旧行待批且审批单还活着(待批 / 执行中)→ 409', () => {
  assert.equal(reregisterDecision(holder({ status: 'CONFIRMED' })).action, 'conflict');
  assert.equal(reregisterDecision(holder({ approval: { status: 'PENDING' } })).action, 'conflict');
  assert.equal(reregisterDecision(holder({ approval: { status: 'EXECUTING' } })).action, 'conflict');
});

test('重登:旧行审批单已驳回 / 撤回 / 过期 / 执行失败 → 旧行作废让位', () => {
  for (const status of ['REJECTED', 'CANCELLED', 'EXPIRED', 'FAILED']) {
    assert.equal(reregisterDecision(holder({ approval: { status } })).action, 'void_and_insert', status);
  }
});

test('重登:没挂上审批单的孤行 —— 宽限期内 409「正在提交」,过了宽限期作废让位(提交审批中途失败不永远占号)', () => {
  const young = holder({ approvalRequestId: null, approval: null, createdAt: new Date(NOW.getTime() - ORPHAN_GRACE_MS + 1) });
  const r1 = reregisterDecision(young);
  assert.equal(r1.action, 'conflict');
  if (r1.action === 'conflict') assert.match(r1.error, /正在提交/);
  const old = holder({ approvalRequestId: null, approval: null, createdAt: new Date(NOW.getTime() - ORPHAN_GRACE_MS) });
  assert.equal(reregisterDecision(old).action, 'void_and_insert');
  // 挂了 id 但那张审批单查不到(approval = null)同样按孤行处理
  const dangling = holder({ approvalRequestId: 'gone', approval: null, createdAt: new Date(NOW.getTime() - ORPHAN_GRACE_MS) });
  assert.equal(reregisterDecision(dangling).action, 'void_and_insert');
});

test('重登:审批单已通过而行仍待批(不应出现)→ 409,不猜', () => {
  assert.equal(reregisterDecision(holder({ approval: { status: 'APPROVED' } })).action, 'conflict');
});

// ── ③ 展示状态 ────────────────────────────────────────────────────────────────

test('展示状态:已驳回 / 已过期 / 已撤回 / 执行失败只由审批单推导,不落库', () => {
  assert.equal(displayStatusOf('CONFIRMED', 'APPROVED'), 'CONFIRMED');
  assert.equal(displayStatusOf('VOID', 'REJECTED'), 'VOID');
  assert.equal(displayStatusOf('PENDING', 'PENDING'), 'PENDING');
  assert.equal(displayStatusOf('PENDING', null), 'PENDING');
  assert.equal(displayStatusOf('PENDING', 'REJECTED'), 'REJECTED');
  assert.equal(displayStatusOf('PENDING', 'EXPIRED'), 'EXPIRED');
  assert.equal(displayStatusOf('PENDING', 'CANCELLED'), 'CANCELLED');
  assert.equal(displayStatusOf('PENDING', 'FAILED'), 'FAILED');
});

// ── ④ 窗口合计:已生效才算 · 左开右闭 · 币种 ─────────────────────────────────────

test('窗口合计:只算 CONFIRMED(待批 / 作废不算),左开右闭,币种不符不算', () => {
  const from = new Date('2026-07-01T00:31:00+08:00');
  const to = new Date('2026-07-02T00:31:00+08:00');
  const row = (status: string, at: Date, amountMinor: bigint, currency = 'CNY') => ({ status, currency, withdrawnAt: at, amountMinor });
  const rows = [
    row('CONFIRMED', from, 1n), // 左端点:不算(属于上一个窗口)
    row('CONFIRMED', new Date(from.getTime() + 1), 10n),
    row('CONFIRMED', to, 100n), // 右端点:算
    row('CONFIRMED', new Date(to.getTime() + 1), 1_000n),
    row('PENDING', new Date(from.getTime() + 5), 10_000n),
    row('VOID', new Date(from.getTime() + 5), 100_000n),
    row('CONFIRMED', new Date(from.getTime() + 5), 1_000_000n, 'USD'),
  ];
  assert.equal(sumConfirmedInWindow(rows, { currency: 'CNY', from, to }), 110n);
});

// ── ⑤ D06 扣除(纯层)────────────────────────────────────────────────────────

test('D06:有已生效出金 → 差额扣掉出金后一致;漏登 → balance_down 差额恰好 = 出金额', () => {
  const prev = snap('2026-07-01', 1_000_00n);
  const next = snap('2026-07-02', 1_000_00n + 198_00n - 500_00n); // 两笔入账净额 198.00,提走 500.00
  const logged = judgeBalanceWindow(prev, next, ours(198_00n, 2, { merchantWithdrawnMinor: 500_00n }));
  assert.equal(logged.outcome, 'consistent');
  if (logged.outcome === 'consistent') {
    assert.equal(logged.diffMinor, 0n);
    assert.equal(logged.merchantWithdrawnMinor, 500_00n);
    assert.equal(logged.toleranceMinor, 2n, '容差不因出金变化,仍按入账笔数');
  }
  const missing = judgeBalanceWindow(prev, next, ours(198_00n, 2));
  assert.equal(missing.outcome, 'over');
  if (missing.outcome === 'over') {
    assert.equal(missing.kind, 'balance_down');
    assert.equal(missing.diffMinor, 500_00n);
    assert.equal(missing.merchantWithdrawnMinor, 0n);
  }
});

test('D06:纯层 sumOurs 不填出金(缺省 = 0),判定结果与改前逐位相同', () => {
  const o = sumOurs([{ paidMinor: 100_00n, feeMinor: 1_00n }]);
  assert.equal(o.merchantWithdrawnMinor, undefined);
  const j = judgeBalanceWindow(snap('2026-07-01', 0n), snap('2026-07-02', 99_00n), o);
  assert.equal(j.outcome, 'consistent');
  if (j.outcome === 'consistent') assert.equal(j.merchantWithdrawnMinor, 0n);
});

test('D06:边界合并带上出金 —— 出金登在 N+1、余额在 N 就少了 → 两窗合并后一致', () => {
  const s1 = snap('2026-07-01', 1_000_00n);
  const s2 = snap('2026-07-02', 500_00n); // N:对方少 500.00(出金发生在 N 的快照之前一刻)
  const s3 = snap('2026-07-03', 500_00n);
  const verdicts = resolveBalanceWindows({
    windowDates: ['2026-07-01', '2026-07-02'], today: '2026-07-04', firstSnapshotDate: '2026-07-01',
    snapshots: new Map([[s1.snapshotDate, s1], [s2.snapshotDate, s2], [s3.snapshotDate, s3]]),
    oursByWindow: new Map([
      ['2026-07-01', ours(0n, 0)],
      // 运营把出金时刻填晚了,落进了 N+1(漂移)—— 合并后照样对上。
      ['2026-07-02', ours(0n, 0, { merchantWithdrawnMinor: 500_00n })],
    ]),
    dayCutOffsetMin: OFF,
  });
  const v = verdicts.get('2026-07-01');
  assert.equal(v?.status, 'boundary_consistent');
  if (v?.status === 'boundary_consistent') {
    assert.equal(v.merged.merchantWithdrawnMinor, 500_00n, '合并后的出金 = 两段之和');
    assert.equal(v.merged.diffMinor, 0n);
  }
  assert.equal(verdicts.get('2026-07-02')?.status, 'boundary_consistent');
});

// ── ⑥ 晚登记一人关单(PO 定 A,D-563)────────────────────────────────────────────

test('晚登记:登记合计与单上差额之差 ≤ 容差 → 一人即可;超 1 分 / 没有登记 / 取不到窗口 → 照旧复核', () => {
  assert.equal(withdrawalExplainsDiff({ confirmedSumMinor: 500_00n, diffMinor: 500_02n, toleranceMinor: 2n }), true);
  assert.equal(withdrawalExplainsDiff({ confirmedSumMinor: 500_00n, diffMinor: 500_03n, toleranceMinor: 2n }), false);
  assert.equal(withdrawalExplainsDiff({ confirmedSumMinor: 0n, diffMinor: 1n, toleranceMinor: 2n }), false, '没有登记不许凭容差放过');
  assert.equal(withdrawalExplainsDiff({ confirmedSumMinor: 500_00n, diffMinor: null, toleranceMinor: 2n }), false);
  assert.equal(withdrawalExplainsDiff({ confirmedSumMinor: 500_00n, diffMinor: 500_00n, toleranceMinor: null }), false);

  const base = { reason: 'REGISTERED_MERCHANT_WITHDRAWAL' as const, severity: 'CRITICAL' as const, diffUsdCentsAbs: 0n, thresholdCents: 10_000n };
  assert.equal(needsReview(base), true, '不传登记合计 = 照旧一律复核');
  assert.equal(needsReview({ ...base, merchantWithdrawal: { confirmedSumMinor: 500_00n, diffMinor: 500_00n, toleranceMinor: 2n } }), false,
    '已生效登记能解释差额 → 严重单也一人即可(登记本身已经过第二人批准)');
  assert.equal(needsReview({ ...base, merchantWithdrawal: { confirmedSumMinor: 400_00n, diffMinor: 500_00n, toleranceMinor: 2n } }), true);
  // 别的原因不受这个入参影响
  assert.equal(needsReview({ ...base, reason: 'CONFIRMED_UNRECOVERABLE', merchantWithdrawal: { confirmedSumMinor: 500_00n, diffMinor: 500_00n, toleranceMinor: 2n } }), true);
});
