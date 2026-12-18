import test from 'node:test';
import assert from 'node:assert/strict';
import {
  inflowClaimFactsOf, inflowClaimSnapshotChanged, networkFromInflowDedupeKey, summarizeUnidentifiedInflows,
} from '../src/lib/reconExceptionInflowSpec';
import {
  validateCloseInput, closeReasonAppliesToKind, closeReasonExcludesKind, parkRefusal, PARKED_ESCALATE_DAYS, CLOSE_REASON_REGISTRY,
} from '../src/lib/reconExceptionSpec';
import { unidentifiedInflowDiff, keepClosedStockInflowClosed, usdCentsOfTransfer } from '../src/lib/cryptoReconSpec';
import { forcedRequiredFor, requiredFor, parseApprovalConfig, isAlwaysOnAction } from '../src/lib/approvalSpec';
import { inflowClaimSummary, inflowClaimPayloadSchema, MANUAL_DEPOSIT_SOURCES } from '../src/lib/manualDepositSpec';

// T12a(战役「对账优化」,D-583 / D-586 / D-588):不明来款补金额 · 「确认无需处理」按细类禁用 · 挂账 · 认领的纯层口径。
// 喂的都是真实数据形状:差错单快照 = D01 建单时写下的 `{ ...归一化的链上事实, network }`(见 `cryptoRecon.ts` 不明来款那一支)。

const TX = '0x' + 'ab'.repeat(32);
const snap = (over: Record<string, unknown> = {}) => ({
  network: 'ETHEREUM', factKey: `${TX}:3`, txHash: TX, logIndex: 3, from: '0xsender', to: '0xtreasury',
  valueBaseUnits: '5000000000', tokenSymbol: 'USDC', tokenContract: '0xa0b8', decimals: 6, ...over,
});
const row = (over: Record<string, unknown> = {}) => ({
  kind: 'unidentified_inflow', dimension: 'D01', dedupeKey: `D01:unidentified_inflow:ETHEREUM:${TX}:3`, theirsSnapshot: snap(), ...over,
});

// ── ① 补金额(建单那一刻的口径)────────────────────────────────────────────────
test('① 不明来款金额:diffMinor = 链上最小单位(正 = 平台多出)· diffUnit = 这笔的代币 · 美元分与 D01 同一个换算函数', () => {
  const d = unidentifiedInflowDiff({ valueBaseUnits: 5_000_000_000n, decimals: 6, tokenSymbol: 'USDC' });
  assert.equal(d.diffMinor, 5_000_000_000n);
  assert.equal(d.diffUnit, 'USDC');
  assert.equal(d.diffUsdCents, usdCentsOfTransfer(5_000_000_000n, 6));
  assert.equal(d.diffUsdCents, 500_000n, '5000 USDC = $5,000 = 500000 分');
  assert.equal(d.usdUnavailableReason, null);
});

test('① 代币精度取不到:美元分留空并写原因,**绝不写 0**', () => {
  const d = unidentifiedInflowDiff({ valueBaseUnits: 123n, decimals: null, tokenSymbol: null });
  assert.equal(d.diffUsdCents, null);
  assert.notEqual(d.diffUsdCents, 0n);
  assert.match(d.usdUnavailableReason ?? '', /换算不了/);
  assert.equal(d.diffMinor, 123n, '最小单位照写(它是链上事实)');
});

test('① 存量已关闭、没金额的单:补金额不重开;有金额的已关闭单 / 未关闭单不受这条影响', () => {
  assert.equal(keepClosedStockInflowClosed({ status: 'CLOSED', diffMinor: null }), true);
  assert.equal(keepClosedStockInflowClosed({ status: 'AUTO_CLEARED', diffMinor: null }), true);
  assert.equal(keepClosedStockInflowClosed({ status: 'CLOSED', diffMinor: 5n }), false, '有金额的已关闭单照旧走「证据变了才重开」');
  assert.equal(keepClosedStockInflowClosed({ status: 'OPEN', diffMinor: null }), false, '未关闭的存量单要补上金额');
  assert.equal(keepClosedStockInflowClosed(null), false, '新单照常建');
});

// ── ② 堵漏:「确认无需处理」按细类禁用(不看差额)─────────────────────────────────
test('② 「确认无需处理」对不明来款 / 错币一律拒绝 —— 差额为 0、为空也拒(存量没金额的单同样堵住)', () => {
  for (const kind of ['unidentified_inflow', 'wrong_token']) {
    for (const diffMinor of [null, 0n, 5_000_000n]) {
      const r = validateCloseInput(kind, { reason: 'CONFIRMED_NO_ACTION', note: '看过了', diffMinor });
      assert.equal(r.ok, false, `${kind} · 差额 ${String(diffMinor)} 不该放行`);
      if (!r.ok) assert.match(r.error, /真实到账的钱/);
    }
    assert.equal(closeReasonAppliesToKind('CONFIRMED_NO_ACTION', kind), false, '页面下拉也不该列出它');
    assert.equal(closeReasonExcludesKind('CONFIRMED_NO_ACTION', kind), true);
  }
});

test('② 按细类禁用只挡那两类:别的细类差额为 0 仍可「确认无需处理」;不明来款仍可「确认不追回」', () => {
  assert.equal(validateCloseInput('amount_diff', { reason: 'CONFIRMED_NO_ACTION', note: 'x', diffMinor: 0n }).ok, true);
  assert.equal(validateCloseInput('field_diff', { reason: 'CONFIRMED_NO_ACTION', note: 'x', diffMinor: null }).ok, true);
  assert.equal(validateCloseInput('unidentified_inflow', { reason: 'CONFIRMED_UNRECOVERABLE', note: 'x', diffMinor: 5_000_000n }).ok, true);
  assert.equal(closeReasonAppliesToKind('CONFIRMED_UNRECOVERABLE', 'unidentified_inflow'), true);
});

test('② 一期不做原路退回(D-588):「已原路退回」对不明来款 / 错币下拉不列、服务端拒绝并指路;登记项本身保留', () => {
  for (const kind of ['unidentified_inflow', 'wrong_token']) {
    assert.equal(closeReasonAppliesToKind('REFUNDED_TO_SENDER', kind), false, `${kind}:页面下拉(同一个函数过滤)不该列出`);
    assert.equal(closeReasonExcludesKind('REFUNDED_TO_SENDER', kind), true);
    for (const diffMinor of [null, 0n, 5_000_000n]) {
      const r = validateCloseInput(kind, { reason: 'REFUNDED_TO_SENDER', note: '已退回', diffMinor });
      assert.equal(r.ok, false, `${kind} · 差额 ${String(diffMinor)} 不该放行`);
      if (!r.ok) {
        assert.match(r.error, /一期不做原路退回/);
        assert.doesNotMatch(r.error, /真实到账的钱/, '文案是「一期不做」,不是「确认无需处理」那一句');
      }
    }
  }
  const inflow = validateCloseInput('unidentified_inflow', { reason: 'REFUNDED_TO_SENDER', note: 'x', diffMinor: 1n });
  if (!inflow.ok) assert.match(inflow.error, /认领给玩家 \/ 挂账 \/ 确认不追回/);
  assert.equal(CLOSE_REASON_REGISTRY.REFUNDED_TO_SENDER.label, '不明来款 · 已原路退回', '登记项保留(二期退回要用)');
});

test('② 没金额的老不明来款单「确认不追回」被拒时,不再指去已禁用的「确认无需处理」(别的细类照旧)', () => {
  const r = validateCloseInput('unidentified_inflow', { reason: 'CONFIRMED_UNRECOVERABLE', note: 'x', diffMinor: null });
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.doesNotMatch(r.error, /确认无需处理/, '指去一个已禁用的原因 = 死路');
    assert.match(r.error, /认领给玩家/);
    assert.match(r.error, /挂账/);
  }
  const other = validateCloseInput('amount_diff', { reason: 'CONFIRMED_UNRECOVERABLE', note: 'x', diffMinor: 0n });
  assert.equal(other.ok, false);
  if (!other.ok) assert.match(other.error, /请改用「确认无需处理」/, '别的细类的原文案不变');
});

// ── ③ 挂账 ──────────────────────────────────────────────────────────────────
test('③ 挂账判定:只许不明来款 · 只许待处理 / 处理中 · 不许重复挂 / 取消没挂的', () => {
  const base = { kind: 'unidentified_inflow', status: 'OPEN', parkedSince: null as Date | null };
  assert.equal(parkRefusal(base, 'park'), null);
  assert.equal(parkRefusal({ ...base, status: 'CLAIMED' }, 'park'), null);
  assert.match(parkRefusal({ ...base, kind: 'amount_diff' }, 'park') ?? '', /只有「不明来款」/);
  assert.match(parkRefusal({ ...base, status: 'PENDING_REVIEW' }, 'park') ?? '', /复核/);
  assert.match(parkRefusal({ ...base, status: 'CLOSED' }, 'park') ?? '', /已经结束/);
  assert.match(parkRefusal({ ...base, parkedSince: new Date() }, 'park') ?? '', /已经在挂账/);
  assert.equal(parkRefusal({ ...base, parkedSince: new Date() }, 'unpark'), null);
  assert.match(parkRefusal(base, 'unpark') ?? '', /没有挂账/);
  assert.equal(PARKED_ESCALATE_DAYS, 90);
});

// ── ⑤⑦ 认领:事实全部取自快照 ─────────────────────────────────────────────────
test('⑤ 认领事实取自快照:代币按快照(USDC),不是这条链的出款币;哈希规整成小写', () => {
  const r = inflowClaimFactsOf(row({ theirsSnapshot: snap({ txHash: TX.toUpperCase().replace('0X', '0x') }) }));
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.facts.tokenSymbol, 'USDC');
  assert.equal(r.facts.valueBaseUnits, 5_000_000_000n);
  assert.equal(r.facts.txHash, TX);
  assert.equal(r.facts.logIndex, 3);
  assert.equal(r.facts.network, 'ETHEREUM');
});

test('⑤ 旧单快照里没有 network:从事实键回推;事实键也不是那个格式 → 拒绝,不猜', () => {
  const noNet = snap(); delete (noNet as Record<string, unknown>).network;
  const r = inflowClaimFactsOf(row({ theirsSnapshot: noNet }));
  assert.equal(r.ok && r.facts.network, 'ETHEREUM');
  assert.equal(networkFromInflowDedupeKey('D01:unidentified_inflow:TRON:abc:0'), 'TRON');
  assert.equal(networkFromInflowDedupeKey('D05:amount_diff:x'), null);
  const r2 = inflowClaimFactsOf(row({ theirsSnapshot: noNet, dedupeKey: 'weird' }));
  assert.equal(r2.ok, false);
});

test('⑤ 缺承重字段一律拒绝并说清缺什么(法币单 / 缺日志位 / 清单外代币 / 金额 0 / 细类不对)', () => {
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ dimension: 'D08' }, /法币/],
    [{ kind: 'amount_diff' }, /只有「不明来款」/],
    [{ theirsSnapshot: snap({ logIndex: null }) }, /日志位/],
    [{ theirsSnapshot: snap({ tokenSymbol: null }) }, /代币/],
    [{ theirsSnapshot: snap({ decimals: null }) }, /精度/],
    [{ theirsSnapshot: snap({ valueBaseUnits: '0' }) }, /为 0/],
    [{ theirsSnapshot: snap({ valueBaseUnits: '1.5' }) }, /格式/],
    [{ theirsSnapshot: snap({ txHash: '' }) }, /哈希/],
  ];
  for (const [over, re] of cases) {
    const r = inflowClaimFactsOf(row(over));
    assert.equal(r.ok, false, JSON.stringify(over));
    if (!r.ok) assert.match(r.reason, re, JSON.stringify(over));
  }
});

test('⑤ 「批的是内容」:提交时的金额 / 代币 / 哈希与执行时快照不同 → 判为变了;没带快照字段(直接执行)→ 不判', () => {
  const r = inflowClaimFactsOf(row());
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(inflowClaimSnapshotChanged({}, r.facts), false);
  assert.equal(inflowClaimSnapshotChanged({ baseUnits: '5000000000', tokenSymbol: 'USDC', txHash: TX.toUpperCase() }, r.facts), false);
  assert.equal(inflowClaimSnapshotChanged({ baseUnits: '4000000000' }, r.facts), true);
  assert.equal(inflowClaimSnapshotChanged({ tokenSymbol: 'USDT' }, r.facts), true);
  assert.equal(inflowClaimSnapshotChanged({ txHash: '0xother' }, r.facts), true);
});

// ── ⑧ 闸:强制审批的人数 ────────────────────────────────────────────────────────
test('⑧ 强制审批人数:不读总开关,下限 1;配了 2 就是 2 —— 与「跟总开关走」的人数分开', () => {
  const off = parseApprovalConfig({ enabled: false, required: { 'recon.inflowClaim': 2 } });
  assert.equal(requiredFor(off, 'recon.inflowClaim'), 0, '总开关关着:≤ 上限的认领直接执行');
  assert.equal(forcedRequiredFor(off, 'recon.inflowClaim'), 2, '超上限:总开关关着也要审,人数按配置');
  const zero = parseApprovalConfig({ enabled: true, required: { 'recon.inflowClaim': 0 } });
  assert.equal(forcedRequiredFor(zero, 'recon.inflowClaim'), 1, '被配成 0 也回落 1 —— 否则「强制审批」是一张 0 人要批的单');
  assert.equal(isAlwaysOnAction('recon.inflowClaim'), false, '不是固定开启:≤ 上限跟总开关走(PO 定 C)');
  const missing = parseApprovalConfig({ enabled: true, required: { 'deposit.manualCredit': 3 } });
  assert.equal(requiredFor(missing, 'recon.inflowClaim'), 3, '缺配置时人数跟「人工入账」那一格');
});

test('⑧ 审批 payload 只收三项承重字段,其余只是给审批人看的快照;摘要写清超上限', () => {
  const p = inflowClaimPayloadSchema.parse({ exceptionId: 'e1', userId: 'u1', reason: 'r', amount: '5000', tokenSymbol: 'USDC', usdCents: '500000', overLimit: true, username: 'alice' });
  const s = inflowClaimSummary(p);
  assert.match(s.text, /alice/);
  assert.match(s.text, /5000 USDC/);
  assert.match(s.text, /5,?000/);
  assert.match(s.text, /超过人工入账单笔上限/);
  assert.doesNotMatch(inflowClaimSummary({ ...p, overLimit: false }).text, /超过/);
  assert.ok((MANUAL_DEPOSIT_SOURCES as readonly string[]).includes('unidentified_claim'));
});

// ── ⑥(给 T15)在途入汇总 ───────────────────────────────────────────────────────
test('T15 汇总:按租户 × 网络 × 代币,挂账单单列;没金额的存量单不当 0,单独计数', () => {
  const base = { tenantId: 't1', dedupeKey: `D01:unidentified_inflow:TRON:${TX}:0`, theirsSnapshot: { network: 'TRON' }, diffUnit: 'USDT', parkedSince: null as Date | null };
  const out = summarizeUnidentifiedInflows([
    { ...base, diffMinor: 1_000_000n, diffUsdCents: 100n },
    { ...base, diffMinor: 2_000_000n, diffUsdCents: 200n },
    { ...base, diffMinor: 5_000_000n, diffUsdCents: 500n, parkedSince: new Date() },
    { ...base, diffMinor: null, diffUsdCents: null, diffUnit: null, theirsSnapshot: { network: 'TRON', tokenSymbol: 'USDT' } },
    { ...base, tenantId: 't2', diffMinor: 9n, diffUsdCents: 0n },
  ]);
  const t1 = out.find((b) => b.tenantId === 't1' && b.network === 'TRON' && b.token === 'USDT');
  assert.ok(t1);
  assert.equal(t1!.openCount, 3);
  assert.equal(t1!.openMinor, 3_000_000n);
  assert.equal(t1!.openUsdCents, 300n);
  assert.equal(t1!.parkedCount, 1);
  assert.equal(t1!.parkedUsdCents, 500n);
  assert.equal(t1!.amountMissingCount, 1);
  assert.equal(out.filter((b) => b.tenantId === 't2').length, 1, '别的租户单独成行,不混进 t1');
});
