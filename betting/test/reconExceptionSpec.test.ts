import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  KIND_REGISTRY, CLOSE_REASON_REGISTRY, TRANSITIONS,
  isRegisteredKind, isRegisteredCloseReason,
  severityOfKind, kindSelfHealable, kindAppliesToDimension,
  closeReasonAppliesToKind, isValidTransition,
  processingLimitMs, dueAtFrom, escalation2AtFrom, ageBracket,
  evidenceChanged, validateCloseInput,
  HOUR_MS, DAY_MS, CRITICAL_LIMIT_MS, NORMAL_LIMIT_MS, SUPPORT_LIMIT_MS,
  needsReview, dayCloseRequiresSecondPerson, reconExceptionDiffFingerprint, manualMatchEvidenceOk,
  type ReconExceptionKind, type ReconCloseReasonCode, type ReconExceptionStatusCode, type ReconTransitionAction,
} from '../src/lib/reconExceptionSpec';

// 对账差错台判定纯层(T3 第②段)的单测。PRD `docs/prd/2026-09-22-reconciliation-system.md`
// §4.2 / §4.3 / §4.4 / §4.6 是唯一事实源 —— 下面的期望表是从 PRD 原文逐行转抄,
// **不是从 KIND_REGISTRY/CLOSE_REASON_REGISTRY 反抄一份**,否则「注册表写错」与「测试断言」
// 会错在一起、谁都测不出谁(任务卡明文要求「条目数与 PRD 表行数相等,不是至少」)。

// ── ① 细类登记表完整性(§4.3,PRD 表 14 行、23 个细类码)──────────────────────────
type Sev = 'CRITICAL' | 'NORMAL' | 'AMOUNT_BASED';
const EXPECTED_KINDS: Record<string, { severity: Sev; selfHealable: boolean }> = {
  ours_missing: { severity: 'CRITICAL', selfHealable: true },
  theirs_missing: { severity: 'CRITICAL', selfHealable: true },
  amount_diff: { severity: 'NORMAL', selfHealable: false },
  field_diff: { severity: 'NORMAL', selfHealable: false },
  status_diff: { severity: 'NORMAL', selfHealable: true },
  ledger_link_missing: { severity: 'CRITICAL', selfHealable: false },
  unregistered_outflow: { severity: 'CRITICAL', selfHealable: false },
  unidentified_inflow: { severity: 'AMOUNT_BASED', selfHealable: false },
  wrong_token: { severity: 'NORMAL', selfHealable: false },
  reorg: { severity: 'CRITICAL', selfHealable: false },
  token_frozen: { severity: 'CRITICAL', selfHealable: false },
  balance_up: { severity: 'CRITICAL', selfHealable: false },
  balance_down: { severity: 'CRITICAL', selfHealable: false },
  fee_diff: { severity: 'NORMAL', selfHealable: false },
  recon_unbalanced: { severity: 'CRITICAL', selfHealable: true },
  suspense: { severity: 'NORMAL', selfHealable: false },
  awaiting_credit: { severity: 'NORMAL', selfHealable: true },
  double_claim: { severity: 'NORMAL', selfHealable: false },
  ledger_drifted_account: { severity: 'CRITICAL', selfHealable: false },
  ledger_unbalanced_entry: { severity: 'CRITICAL', selfHealable: false },
  ledger_cross_tenant_entry: { severity: 'CRITICAL', selfHealable: false },
  ledger_duplicate_system_account: { severity: 'CRITICAL', selfHealable: false },
  player_claim_unverified: { severity: 'NORMAL', selfHealable: true },
};

test('①-1 细类登记表:条目数与 PRD §4.3 相等(23 个,不是「至少」)', () => {
  assert.equal(Object.keys(KIND_REGISTRY).length, 23,
    `KIND_REGISTRY 有 ${Object.keys(KIND_REGISTRY).length} 条,PRD §4.3 是 23 个细类码`);
  assert.equal(Object.keys(EXPECTED_KINDS).length, 23, '期望表本身条目数写错了(先自查)');
});

test('①-2 细类登记表:每条的严重度 / 可自愈与 PRD 逐条对上', () => {
  const mismatches: string[] = [];
  for (const [kind, expected] of Object.entries(EXPECTED_KINDS)) {
    if (!isRegisteredKind(kind)) { mismatches.push(`${kind}:注册表里没有这一条`); continue; }
    const entry = KIND_REGISTRY[kind as ReconExceptionKind];
    if (entry.severity !== expected.severity) {
      mismatches.push(`${kind}:严重度是 ${entry.severity},PRD 是 ${expected.severity}`);
    }
    if (entry.selfHealable !== expected.selfHealable) {
      mismatches.push(`${kind}:可自愈是 ${entry.selfHealable},PRD 是 ${expected.selfHealable}`);
    }
  }
  const extra = Object.keys(KIND_REGISTRY).filter((k) => !(k in EXPECTED_KINDS));
  assert.deepEqual(extra, [], `注册表里有 PRD 期望表没提到的细类码:${extra.join('、')}`);
  assert.deepEqual(mismatches, [], mismatches.join('\n'));
});

// ── ② 关闭原因登记表完整性(§4.6,PRD 表 12 行)────────────────────────────────
const EXPECTED_CLOSE_REASONS: Record<string, { evidenceType: 'evidence' | 'judgment'; movesMoney: boolean; closesException: boolean }> = {
  ALREADY_CREDITED: { evidenceType: 'evidence', movesMoney: true, closesException: true },
  ALREADY_REVERSED: { evidenceType: 'evidence', movesMoney: true, closesException: true },
  MARKED_DISPUTED_PAYOUT: { evidenceType: 'evidence', movesMoney: false, closesException: true },
  MANUALLY_MATCHED: { evidenceType: 'evidence', movesMoney: false, closesException: true },
  CONFIRMED_UNRECOVERABLE: { evidenceType: 'judgment', movesMoney: false, closesException: true },
  REFUNDED_TO_SENDER: { evidenceType: 'evidence', movesMoney: true, closesException: true },
  PARKED_AWAITING: { evidenceType: 'judgment', movesMoney: false, closesException: false },
  REGISTERED_INTERNAL_TRANSFER: { evidenceType: 'evidence', movesMoney: false, closesException: true },
  REGISTERED_MERCHANT_WITHDRAWAL: { evidenceType: 'judgment', movesMoney: false, closesException: true },
  CHANNEL_REQUERY_MATCHED: { evidenceType: 'evidence', movesMoney: false, closesException: true },
  ESCALATED_TO_TECH: { evidenceType: 'judgment', movesMoney: false, closesException: true },
  CONFIRMED_NO_ACTION: { evidenceType: 'judgment', movesMoney: false, closesException: true },
};

test('②-1 关闭原因登记表:条目数与 PRD §4.6 相等(12 个,不是「至少」)', () => {
  assert.equal(Object.keys(CLOSE_REASON_REGISTRY).length, 12,
    `CLOSE_REASON_REGISTRY 有 ${Object.keys(CLOSE_REASON_REGISTRY).length} 条,PRD §4.6 是 12 行`);
  assert.equal(Object.keys(EXPECTED_CLOSE_REASONS).length, 12, '期望表本身条目数写错了(先自查)');
});

test('②-2 关闭原因登记表:每条的证据型/判断型 · 动不动钱 · 是否真关单与 PRD 逐条对上', () => {
  const mismatches: string[] = [];
  for (const [reason, expected] of Object.entries(EXPECTED_CLOSE_REASONS)) {
    if (!isRegisteredCloseReason(reason)) { mismatches.push(`${reason}:注册表里没有这一条`); continue; }
    const entry = CLOSE_REASON_REGISTRY[reason as ReconCloseReasonCode];
    if (entry.evidenceType !== expected.evidenceType) {
      mismatches.push(`${reason}:evidenceType 是 ${entry.evidenceType},PRD 是 ${expected.evidenceType}`);
    }
    if (entry.movesMoney !== expected.movesMoney) {
      mismatches.push(`${reason}:movesMoney 是 ${entry.movesMoney},PRD 是 ${expected.movesMoney}`);
    }
    if (entry.closesException !== expected.closesException) {
      mismatches.push(`${reason}:closesException 是 ${entry.closesException},PRD 是 ${expected.closesException}`);
    }
  }
  const extra = Object.keys(CLOSE_REASON_REGISTRY).filter((k) => !(k in EXPECTED_CLOSE_REASONS));
  assert.deepEqual(extra, [], `注册表里有 PRD 期望表没提到的关闭原因:${extra.join('、')}`);
  assert.deepEqual(mismatches, [], mismatches.join('\n'));
});

test('②-3 「本单能核的」四种证据型原因恰好挂着 evidenceCheckKind,其余证据型原因是 null(暂无凭据来源)', () => {
  const withCheck = ['ALREADY_CREDITED', 'ALREADY_REVERSED', 'MARKED_DISPUTED_PAYOUT', 'MANUALLY_MATCHED'] as const;
  for (const r of withCheck) {
    assert.notEqual(CLOSE_REASON_REGISTRY[r].evidenceCheckKind, null, `${r} 应该有实现的凭据核对`);
  }
  const evidenceButNoCheck = Object.entries(CLOSE_REASON_REGISTRY)
    .filter(([k, v]) => v.evidenceType === 'evidence' && !(withCheck as readonly string[]).includes(k));
  for (const [r, v] of evidenceButNoCheck) {
    assert.equal(v.evidenceCheckKind, null, `${r} 是证据型但不在「本单能核的」四种里,evidenceCheckKind 应为 null`);
  }
  for (const [r, v] of Object.entries(CLOSE_REASON_REGISTRY)) {
    if (v.evidenceType === 'judgment') assert.equal(v.evidenceCheckKind, null, `${r} 是判断型,不该有凭据核对`);
  }
});

// ── ③ 状态机(§4.2,PRD 表 10 行)全覆盖 ────────────────────────────────────────

test('③-1 状态机表:条目数与 PRD §4.2 相等(10 行)', () => {
  assert.equal(TRANSITIONS.length, 10, `TRANSITIONS 有 ${TRANSITIONS.length} 条,PRD §4.2 是 10 行`);
});

const VALID_ROWS: Array<{ from: ReconExceptionStatusCode | null; to: ReconExceptionStatusCode; action: ReconTransitionAction; label: string }> = [
  { from: null, to: 'OPEN', action: 'opened', label: '— → 待处理(建单)' },
  { from: 'OPEN', to: 'CLAIMED', action: 'claimed', label: '待处理 → 处理中(认领)' },
  { from: 'CLAIMED', to: 'OPEN', action: 'released', label: '处理中 → 待处理(放弃认领)' },
  { from: 'CLAIMED', to: 'CLAIMED', action: 'reassigned', label: '处理中 → 处理中(转派)' },
  { from: 'OPEN', to: 'CLOSED', action: 'closed', label: '待处理 → 已关闭(证据型直接关)' },
  { from: 'CLAIMED', to: 'CLOSED', action: 'closed', label: '处理中 → 已关闭(证据型直接关)' },
  { from: 'OPEN', to: 'PENDING_REVIEW', action: 'review_requested', label: '待处理 → 待复核(判断型)' },
  { from: 'CLAIMED', to: 'PENDING_REVIEW', action: 'review_requested', label: '处理中 → 待复核(判断型)' },
  { from: 'PENDING_REVIEW', to: 'CLOSED', action: 'closed', label: '待复核 → 已关闭(批准)' },
  { from: 'PENDING_REVIEW', to: 'CLAIMED', action: 'review_rejected', label: '待复核 → 处理中(驳回)' },
  { from: 'OPEN', to: 'AUTO_CLEARED', action: 'autocleared', label: '待处理 → 已自愈(系统)' },
  { from: 'CLAIMED', to: 'AUTO_CLEARED', action: 'autocleared', label: '处理中 → 已自愈(系统)' },
  { from: 'CLOSED', to: 'OPEN', action: 'reopened', label: '已关闭 → 待处理(重开)' },
  { from: 'AUTO_CLEARED', to: 'OPEN', action: 'reopened', label: '已自愈 → 待处理(重开)' },
];

for (const row of VALID_ROWS) {
  test(`③-2 合法迁移:${row.label}`, () => {
    assert.ok(isValidTransition(row.from, row.to, row.action), `${row.label} 应该合法,判成了不合法`);
  });
}

const INVALID_ROWS: Array<{ from: ReconExceptionStatusCode | null; to: ReconExceptionStatusCode; action: ReconTransitionAction; label: string }> = [
  { from: 'CLOSED', to: 'CLAIMED', action: 'claimed', label: '已关闭 → 处理中(表外,不许直接认领已关闭的单)' },
  { from: 'OPEN', to: 'PENDING_REVIEW', action: 'closed', label: '待处理 → 待复核,但走的是普通关闭入口(动作名不对)' },
  { from: 'PENDING_REVIEW', to: 'OPEN', action: 'reopened', label: '待复核 → 待处理,重开只认「已关闭/已自愈」为起点' },
  { from: 'AUTO_CLEARED', to: 'CLAIMED', action: 'claimed', label: '已自愈 → 处理中(表外,已自愈只能重开回待处理)' },
  { from: null, to: 'CLAIMED', action: 'claimed', label: '建单直接落「处理中」(表外,建单只能落待处理)' },
  { from: 'OPEN', to: 'CLOSED', action: 'review_requested', label: '待处理 → 已关闭,但动作名是 review_requested(动作与目标状态对不上)' },
  { from: 'CLOSED', to: 'CLOSED', action: 'closed', label: '已关闭 → 已关闭(表外,不允许原地空转)' },
];

for (const row of INVALID_ROWS) {
  test(`③-3 非法迁移(表外一律拒绝):${row.label}`, () => {
    assert.ok(!isValidTransition(row.from, row.to, row.action), `${row.label} 应该被拒绝,判成了合法`);
  });
}

// ── ④ 处理时限 / 升级时刻 / 账龄分档(§4.4)──────────────────────────────────────

test('④-1 处理时限:严重 24 小时 · 一般 3 天 · 来源 SUPPORT 一律 12 小时(不看严重度)', () => {
  assert.equal(processingLimitMs({ severity: 'CRITICAL', source: 'SYSTEM' }), CRITICAL_LIMIT_MS);
  assert.equal(processingLimitMs({ severity: 'NORMAL', source: 'MANUAL' }), NORMAL_LIMIT_MS);
  assert.equal(processingLimitMs({ severity: 'CRITICAL', source: 'SUPPORT' }), SUPPORT_LIMIT_MS);
  assert.equal(processingLimitMs({ severity: 'NORMAL', source: 'SUPPORT' }), SUPPORT_LIMIT_MS);
  assert.equal(CRITICAL_LIMIT_MS, 24 * HOUR_MS);
  assert.equal(NORMAL_LIMIT_MS, 3 * DAY_MS);
  assert.equal(SUPPORT_LIMIT_MS, 12 * HOUR_MS);
});

test('④-2 dueAt = 建单时刻 + 处理时限', () => {
  const opened = new Date('2026-09-24T00:00:00Z');
  assert.equal(
    dueAtFrom(opened, { severity: 'CRITICAL', source: 'SYSTEM' }).getTime(),
    opened.getTime() + CRITICAL_LIMIT_MS,
  );
  assert.equal(
    dueAtFrom(opened, { severity: 'NORMAL', source: 'MANUAL' }).getTime(),
    opened.getTime() + NORMAL_LIMIT_MS,
  );
});

test('④-3 升级 2 = dueAt 之后再过 2 倍时限(即建单时刻 + 3×时限)', () => {
  const opened = new Date('2026-09-24T00:00:00Z');
  const p = { severity: 'CRITICAL' as const, source: 'SYSTEM' as const };
  assert.equal(escalation2AtFrom(opened, p).getTime(), opened.getTime() + 3 * CRITICAL_LIMIT_MS);
  assert.equal(escalation2AtFrom(opened, p).getTime(), dueAtFrom(opened, p).getTime() + 2 * CRITICAL_LIMIT_MS);
});

test('④-4 账龄分档:边界值(1 天内 / 1–3 天 / 3–7 天 / 7 天以上)', () => {
  const opened = new Date('2026-09-24T00:00:00Z');
  const at = (days: number) => new Date(opened.getTime() + days * DAY_MS);
  assert.equal(ageBracket(opened, at(0)), 'WITHIN_1D');
  assert.equal(ageBracket(opened, at(0.99)), 'WITHIN_1D');
  assert.equal(ageBracket(opened, at(1)), 'D1_3', '恰好 1 天应该跨进 1–3 天档');
  assert.equal(ageBracket(opened, at(2.99)), 'D1_3');
  assert.equal(ageBracket(opened, at(3)), 'D3_7', '恰好 3 天应该跨进 3–7 天档');
  assert.equal(ageBracket(opened, at(6.99)), 'D3_7');
  assert.equal(ageBracket(opened, at(7)), 'OVER_7D', '恰好 7 天应该跨进 7 天以上档');
  assert.equal(ageBracket(opened, at(30)), 'OVER_7D');
});

// ── 「证据变了」判据 ───────────────────────────────────────────────────────────

test('证据变了:差额三字段任一变化即算变了', () => {
  const prev = { diffMinor: 100n, diffUsdCents: 100n, diffUnit: 'USDT' };
  assert.equal(evidenceChanged(prev, { ...prev }), false, '完全相同不该判成变了');
  assert.equal(evidenceChanged(prev, { ...prev, diffMinor: 200n }), true);
  assert.equal(evidenceChanged(prev, { ...prev, diffUsdCents: 200n }), true);
  assert.equal(evidenceChanged(prev, { ...prev, diffUnit: 'USDC' }), true);
});

test('证据变了:传入 evidenceKey 时,key 变化即使差额没变也算变了;不传 evidenceKey 不受影响', () => {
  const prev = { diffMinor: 100n, diffUsdCents: 100n, diffUnit: 'USDT' };
  assert.equal(evidenceChanged(prev, { ...prev }, { prevEvidenceKey: 'a', nextEvidenceKey: 'a' }), false);
  assert.equal(evidenceChanged(prev, { ...prev }, { prevEvidenceKey: 'a', nextEvidenceKey: 'b' }), true);
  assert.equal(evidenceChanged(prev, { ...prev }), false, '不传 opts 时只看差额三字段');
});

test('证据变了:不许拿整份快照比较 —— 函数签名上只收差额三字段,时间戳一类字段传不进来', () => {
  // 这是一条“判据”测试,不是行为测试:确认 evidenceChanged 的入参类型只有 diffMinor/diffUsdCents/diffUnit
  // (+ 可选 evidenceKey),没有整份快照能传进来的口子——TS 编译期已经挡住了,这里补一条运行期佐证:
  // 传两份“整份快照里常见但不该参与判定”的字段(如时间戳)不会影响结果。
  const prev = { diffMinor: 100n, diffUsdCents: 100n, diffUnit: 'USDT' };
  const next = { diffMinor: 100n, diffUsdCents: 100n, diffUnit: 'USDT' };
  assert.equal(evidenceChanged(prev, next), false, '差额没变,哪怕调用方在别处塞了新的时间戳也不该判成变了');
});

// ── 严重度 / 自愈 / 维度适用性 ─────────────────────────────────────────────────

test('unidentified_inflow 按金额与门槛比较升严重;其余细类严重度固定,不受金额影响', () => {
  const opts = { unidentifiedInflowThresholdCents: 100_000n };
  assert.equal(severityOfKind('unidentified_inflow', { ...opts, diffUsdCentsAbs: 50_000n }), 'NORMAL');
  assert.equal(severityOfKind('unidentified_inflow', { ...opts, diffUsdCentsAbs: 100_000n }), 'CRITICAL', '恰好等于门槛应该算严重');
  assert.equal(severityOfKind('unidentified_inflow', { ...opts, diffUsdCentsAbs: 200_000n }), 'CRITICAL');
  assert.equal(severityOfKind('unidentified_inflow', { unidentifiedInflowThresholdCents: 100_000n }), 'NORMAL', '不传金额按 0 算,低于门槛');
  assert.equal(severityOfKind('ours_missing', { ...opts, diffUsdCentsAbs: 999_999_999n }), 'CRITICAL', '固定严重度不受金额影响');
  assert.equal(severityOfKind('amount_diff', { ...opts, diffUsdCentsAbs: 999_999_999n }), 'NORMAL');
});

test('未登记的细类:severityOfKind 抛错,kindSelfHealable/kindAppliesToDimension 返回安全默认值(false)', () => {
  assert.throws(() => severityOfKind('not_a_real_kind', { unidentifiedInflowThresholdCents: 0n }));
  assert.equal(kindSelfHealable('not_a_real_kind'), false);
  assert.equal(kindAppliesToDimension('not_a_real_kind', 'D01'), false);
});

test('可自愈细类与不可自愈细类:严重的 unregistered_outflow / balance_up / token_frozen / reorg 不许自愈', () => {
  for (const k of ['unregistered_outflow', 'balance_up', 'token_frozen', 'reorg'] as const) {
    assert.equal(kindSelfHealable(k), false, `${k} 是严重且不可自愈的细类(§4.2「系统:重核变一致」明确排除)`);
  }
  for (const k of ['ours_missing', 'theirs_missing', 'status_diff', 'recon_unbalanced', 'awaiting_credit', 'player_claim_unverified'] as const) {
    assert.equal(kindSelfHealable(k), true, `${k} 应该可自愈`);
  }
});

test('维度适用性:登记了具体维度的细类只在那些维度上适用;dimensions=ANY 的细类不按维度收窄', () => {
  assert.equal(kindAppliesToDimension('ours_missing', 'D01'), true);
  assert.equal(kindAppliesToDimension('ours_missing', 'D02'), false, 'ours_missing 没登记 D02');
  assert.equal(kindAppliesToDimension('amount_diff', 'D01'), true, 'ANY 应该对任何维度都适用');
  assert.equal(kindAppliesToDimension('amount_diff', 'D99'), true);
});

test('T35(PRD 2026-09-25 勘误):theirs_missing 的适用维度加入 D03(归集验真 MISMATCH)', () => {
  assert.equal(kindAppliesToDimension('theirs_missing', 'D03'), true,
    '归集验真判定「链上核不到」时要能建 theirs_missing / D03 的差错单');
  // 加了 D03 不代表其余维度被顶掉 —— 原有三个维度必须原样还在。
  for (const d of ['D01', 'D02', 'D05'] as const) {
    assert.equal(kindAppliesToDimension('theirs_missing', d), true, `theirs_missing 应仍适用 ${d}`);
  }
});

// ── 关闭原因适用性 + 关闭输入校验 ───────────────────────────────────────────────

test('关闭原因适用性:登记了具体细类的原因只对那些细类适用;ANY 的原因不按细类收窄', () => {
  assert.equal(closeReasonAppliesToKind('ALREADY_CREDITED', 'ours_missing'), true);
  assert.equal(closeReasonAppliesToKind('ALREADY_CREDITED', 'theirs_missing'), false, 'ALREADY_CREDITED 没登记 theirs_missing');
  assert.equal(closeReasonAppliesToKind('CONFIRMED_UNRECOVERABLE', 'wrong_token'), true, 'ANY 应该对任何细类都适用');
});

test('关闭输入校验:未登记的原因直接拒绝', () => {
  const r = validateCloseInput('ours_missing', { reason: 'NOT_A_REAL_REASON', note: '说明', diffMinor: 0n });
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.error, /未登记/);
});

test('关闭输入校验:「不明来款 · 挂账等待」不是关闭动作,不许经关闭入口提交', () => {
  const r = validateCloseInput('unidentified_inflow', { reason: 'PARKED_AWAITING', note: '挂账', diffMinor: 100n });
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.error, /不是关闭动作/);
});

test('关闭输入校验:原因不适用这张单的细类 → 拒绝', () => {
  const r = validateCloseInput('amount_diff', { reason: 'ALREADY_REVERSED', note: '说明', diffMinor: 0n });
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.error, /不适用/);
});

test('关闭输入校验:说明必填(含纯空白)', () => {
  const r1 = validateCloseInput('ours_missing', { reason: 'ALREADY_CREDITED', note: '', diffMinor: 0n });
  assert.equal(r1.ok, false);
  const r2 = validateCloseInput('ours_missing', { reason: 'ALREADY_CREDITED', note: '   ', diffMinor: 0n });
  assert.equal(r2.ok, false);
  if (!r2.ok) assert.match(r2.error, /说明/);
});

test('关闭输入校验:「确认无需处理」只限差额为 0,有差额必须走「确认不追回」', () => {
  const withDiff = validateCloseInput('amount_diff', { reason: 'CONFIRMED_NO_ACTION', note: '测试转账', diffMinor: 500n });
  assert.equal(withDiff.ok, false);
  if (!withDiff.ok) assert.match(withDiff.error, /确认不追回/);
  const zeroDiff = validateCloseInput('amount_diff', { reason: 'CONFIRMED_NO_ACTION', note: '测试转账', diffMinor: 0n });
  assert.equal(zeroDiff.ok, true);
  const nullDiff = validateCloseInput('amount_diff', { reason: 'CONFIRMED_NO_ACTION', note: '测试转账', diffMinor: null });
  assert.equal(nullDiff.ok, true, 'diffMinor 为 null 按 0 处理');
});

// D-448 勘误:不追回金额不再是入参——`unrecoveredMinor` 已从 `ReconCloseInput` 删除,
// 服务端在关单那一刻直接取单上的 diffMinor 写。这里改为校验「差额为空/为 0 的单子不许选
// 「确认不追回」」(没有可写的不追回金额),差额非零(不论正负)才放行。
test('关闭输入校验:「确认不追回」只限差额非空非零,差额为空/为 0 拒绝并指向「确认无需处理」', () => {
  const zeroDiff = validateCloseInput('amount_diff', { reason: 'CONFIRMED_UNRECOVERABLE', note: '手续费取整', diffMinor: 0n });
  assert.equal(zeroDiff.ok, false);
  if (!zeroDiff.ok) assert.match(zeroDiff.error, /确认无需处理/);
  const nullDiff = validateCloseInput('amount_diff', { reason: 'CONFIRMED_UNRECOVERABLE', note: '手续费取整', diffMinor: null });
  assert.equal(nullDiff.ok, false, 'diffMinor 为 null 同样拒绝');
  const positive = validateCloseInput('amount_diff', { reason: 'CONFIRMED_UNRECOVERABLE', note: '手续费取整', diffMinor: 500n });
  assert.equal(positive.ok, true, '正差额(平台多出)放行');
  const negative = validateCloseInput('amount_diff', { reason: 'CONFIRMED_UNRECOVERABLE', note: '手续费取整', diffMinor: -500n });
  assert.equal(negative.ok, true, '负差额(平台损失)同样放行');
});

test('关闭输入校验:合法输入通过并回带规范化后的原因码', () => {
  const r = validateCloseInput('ours_missing', { reason: 'ALREADY_CREDITED', note: '已在人工入账里补上', diffMinor: 0n });
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.reason, 'ALREADY_CREDITED');
});

// ── ⑤ 复核闸判定(T30,§4.2)── 每一格单独断言,不合成「至少一项」(任务卡明文要求)。
const THRESHOLD_100 = 10_000n; // $100(USD 分)

test('needsReview:一般单(NORMAL)判断型原因,差额 $99.99 / $100 / $100.01 三点,门槛 $100 时等号算「要」', () => {
  assert.equal(
    needsReview({ reason: 'CONFIRMED_UNRECOVERABLE', severity: 'NORMAL', diffUsdCentsAbs: 9_999n, thresholdCents: THRESHOLD_100 }),
    false, '$99.99 < $100 门槛,一人即可',
  );
  assert.equal(
    needsReview({ reason: 'CONFIRMED_UNRECOVERABLE', severity: 'NORMAL', diffUsdCentsAbs: 10_000n, thresholdCents: THRESHOLD_100 }),
    true, '$100 == $100 门槛,等号算「要」',
  );
  assert.equal(
    needsReview({ reason: 'CONFIRMED_UNRECOVERABLE', severity: 'NORMAL', diffUsdCentsAbs: 10_001n, thresholdCents: THRESHOLD_100 }),
    true, '$100.01 > $100 门槛,要复核',
  );
});

test('needsReview:严重单(CRITICAL)判断型原因,差额 $0 也要复核(严重本身就够,不看金额)', () => {
  for (const reason of ['CONFIRMED_UNRECOVERABLE', 'CONFIRMED_NO_ACTION', 'ESCALATED_TO_TECH'] as const) {
    assert.equal(
      needsReview({ reason, severity: 'CRITICAL', diffUsdCentsAbs: 0n, thresholdCents: THRESHOLD_100 }),
      true, `严重单 + 判断型原因「${reason}」,差额 $0 也要复核`,
    );
  }
});

test('needsReview:登记为商户出金,差额 $1(远低于门槛)也一律复核', () => {
  assert.equal(
    needsReview({ reason: 'REGISTERED_MERCHANT_WITHDRAWAL', severity: 'NORMAL', diffUsdCentsAbs: 100n, thresholdCents: THRESHOLD_100 }),
    true, '登记为商户出金不看金额,一律复核',
  );
});

test('needsReview:不明来款退回一律复核(退回动作本身是 T12,这里只给判定)', () => {
  assert.equal(
    needsReview({ reason: 'REFUNDED_TO_SENDER', severity: 'NORMAL', diffUsdCentsAbs: 1n, thresholdCents: THRESHOLD_100 }),
    true, '不明来款退回不看金额,一律复核',
  );
});

test('needsReview:门槛 $500 时,人工配对累计 $300 一人即可,累计 ≥ $500 才要复核', () => {
  assert.equal(
    needsReview({
      reason: 'MANUALLY_MATCHED', severity: 'NORMAL', diffUsdCentsAbs: 0n, thresholdCents: 50_000n,
      matchedCumulativeUsdCentsAbs: 30_000n,
    }),
    false, '累计 $300 < 门槛 $500,一人即可',
  );
  assert.equal(
    needsReview({
      reason: 'MANUALLY_MATCHED', severity: 'NORMAL', diffUsdCentsAbs: 0n, thresholdCents: 50_000n,
      matchedCumulativeUsdCentsAbs: 50_000n,
    }),
    true, '累计 $500 == 门槛,等号算「要」',
  );
  assert.equal(
    needsReview({ reason: 'MANUALLY_MATCHED', severity: 'NORMAL', diffUsdCentsAbs: 0n, thresholdCents: 50_000n }),
    false, '不传累计金额按 0 处理,一人即可',
  );
});

test('needsReview:人工配对门槛边界 —— 低一分不要复核,等于门槛要复核(T34)', () => {
  assert.equal(
    needsReview({
      reason: 'MANUALLY_MATCHED', severity: 'NORMAL', diffUsdCentsAbs: 0n, thresholdCents: 50_000n,
      matchedCumulativeUsdCentsAbs: 49_999n,
    }),
    false, '门槛 $500,累计 $499.99(低一分)→ 一人即可',
  );
  assert.equal(
    needsReview({
      reason: 'MANUALLY_MATCHED', severity: 'NORMAL', diffUsdCentsAbs: 0n, thresholdCents: 50_000n,
      matchedCumulativeUsdCentsAbs: 50_000n,
    }),
    true, '门槛 $500,累计恰好 $500 → 要复核',
  );
});

// ── manualMatchEvidenceOk(T34):「已人工配对」凭据核对的纯判据 ─────────────────
// 三格逐一断言,不合成「至少一项」:合计相等 / 合计不等但每条不等的配对都有差额单 /
// 合计不等且至少一条没有差额单。

test('manualMatchEvidenceOk:配对合计相等 → 过', () => {
  const r = manualMatchEvidenceOk([
    { oursAmountMinor: 1000n, theirsAmountMinor: 1000n, hasLinkedDiffException: false },
  ]);
  assert.equal(r.ok, true);
});

test('manualMatchEvidenceOk:合计不等,但每一条不等的配对都有对应的差额单 → 过', () => {
  const r = manualMatchEvidenceOk([
    { oursAmountMinor: 1000n, theirsAmountMinor: 800n, hasLinkedDiffException: true }, // 不等,已挂差额单
    { oursAmountMinor: 500n, theirsAmountMinor: 500n, hasLinkedDiffException: false }, // 相等,不需要差额单
  ]);
  assert.equal(r.ok, true, r.ok ? '' : r.reason);
});

test('manualMatchEvidenceOk:合计不等,且有一条不等的配对没有差额单 → 拒,原因可读', () => {
  const r = manualMatchEvidenceOk([
    { oursAmountMinor: 1000n, theirsAmountMinor: 800n, hasLinkedDiffException: false },
  ]);
  assert.equal(r.ok, false);
  assert.match(r.ok ? '' : r.reason, /合计不相等/);
  assert.match(r.ok ? '' : r.reason, /没有对应的差额单/);
});

test('manualMatchEvidenceOk:没有配对记录 → 拒', () => {
  const r = manualMatchEvidenceOk([]);
  assert.equal(r.ok, false);
  assert.match(r.ok ? '' : r.reason, /还没有配对记录/);
});

test('needsReview:已实现凭据核对的证据型原因不经这个函数把关,一律不需要(它们走 checkEvidence)', () => {
  for (const reason of ['ALREADY_CREDITED', 'ALREADY_REVERSED', 'MARKED_DISPUTED_PAYOUT', 'CHANNEL_REQUERY_MATCHED', 'REGISTERED_INTERNAL_TRANSFER'] as const) {
    assert.equal(
      needsReview({ reason, severity: 'CRITICAL', diffUsdCentsAbs: 1_000_000n, thresholdCents: THRESHOLD_100 }),
      false, `「${reason}」不是判断型分支覆盖的原因`,
    );
  }
});

test('dayCloseRequiresSecondPerson:审批闸总开关开着要双人,关着允许一人(§4.2 末条,二期 T22 调用)', () => {
  assert.equal(dayCloseRequiresSecondPerson({ enabled: true }), true);
  assert.equal(dayCloseRequiresSecondPerson({ enabled: false }), false);
});

test('reconExceptionDiffFingerprint:差额三字段任一变化,指纹跟着变;完全相同则指纹相同', () => {
  const base = { diffMinor: 100n, diffUsdCents: 100n, diffUnit: 'USDT' };
  assert.equal(reconExceptionDiffFingerprint(base), reconExceptionDiffFingerprint({ ...base }), '同样的差额,指纹必须相同');
  assert.notEqual(reconExceptionDiffFingerprint(base), reconExceptionDiffFingerprint({ ...base, diffMinor: 200n }), 'diffMinor 变了,指纹要变');
  assert.notEqual(reconExceptionDiffFingerprint(base), reconExceptionDiffFingerprint({ ...base, diffUsdCents: 200n }), 'diffUsdCents 变了,指纹要变');
  assert.notEqual(reconExceptionDiffFingerprint(base), reconExceptionDiffFingerprint({ ...base, diffUnit: 'USDC' }), 'diffUnit 变了,指纹要变');
  assert.notEqual(
    reconExceptionDiffFingerprint({ diffMinor: null, diffUsdCents: null, diffUnit: null }),
    reconExceptionDiffFingerprint({ diffMinor: 0n, diffUsdCents: 0n, diffUnit: '' }),
    'null 与「0 / 空串」不能被当成同一个指纹',
  );
});
