// 准调节表(D22 / D23)判定纯层单测(T15 第②段,战役「对账优化」)。
// `scripts/e2e-recon-balance-sheet.ts` 对着真库再验一遍;这里钉纯函数的每个分支 + 方向表的覆盖面。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cryptoChannelKey, fiatChannelKey, parseChannelKey, sheetDimensionOf, reconUnbalancedDedupeKey, parseReconUnbalancedDedupeKey,
  DIRECTION_TABLE, directionRuleOf, directionRuleOfException, exceptionAmount, unrecoveredContribution, attributeException,
  inclusionAtCutoff, payoutChainPhase, sweepChainPhase, SheetItemsBuilder, judgeSheet, itemsToJson, networkFromDedupeKey,
  BalanceSheetSpecError, type AttributionLookups, type ExceptionRowForSheet,
} from '../src/lib/reconBalanceSheetSpec';
import { KIND_REGISTRY } from '../src/lib/reconExceptionSpec';
import { reconRuleOf } from '../src/lib/reconRuleRegistry';
import { withdrawalNetBaseUnits } from '../src/lib/cryptoReconSpec';
import { payoutBaseUnits } from '../src/lib/fundsMath';

// ── 通道键 ──────────────────────────────────────────────────────────────────────
test('通道键:加密 EVM 合约转小写、TRON 原样;法币 fiat:<通道>;拆得回来', () => {
  assert.equal(cryptoChannelKey('ARBITRUM', '0xAbC', 'EVM'), 'crypto:ARBITRUM:0xabc');
  assert.equal(cryptoChannelKey('TRON', 'TR7NHqjeKQ', 'TRON'), 'crypto:TRON:TR7NHqjeKQ');
  assert.equal(fiatChannelKey('sgpay'), 'fiat:sgpay');
  assert.deepEqual(parseChannelKey('crypto:TRON:TR7NHqjeKQ'), { family: 'crypto', network: 'TRON', contract: 'TR7NHqjeKQ' });
  assert.deepEqual(parseChannelKey('fiat:sgpay'), { family: 'fiat', channel: 'sgpay' });
  assert.equal(parseChannelKey('crypto:tron:x'), null, '网络段必须是枚举形状');
  assert.equal(parseChannelKey('fiat:'), null);
  assert.equal(parseChannelKey('sgpay'), null);
  assert.throws(() => cryptoChannelKey('ARBITRUM', 'a:b', 'EVM'), BalanceSheetSpecError);
  assert.equal(sheetDimensionOf('crypto:TRON:T1'), 'D22');
  assert.equal(sheetDimensionOf('fiat:sgpay'), 'D23');
});

test('recon_unbalanced 去重键:带维度 · 通道 · 日期;每通道每日一个;拆得回来', () => {
  const k = reconUnbalancedDedupeKey('crypto:ARBITRUM:0xabc', '2026-09-28');
  assert.equal(k, 'D22:recon_unbalanced:crypto:ARBITRUM:0xabc:2026-09-28');
  assert.deepEqual(parseReconUnbalancedDedupeKey(k), { dimension: 'D22', channelKey: 'crypto:ARBITRUM:0xabc', windowDate: '2026-09-28' });
  assert.notEqual(reconUnbalancedDedupeKey('crypto:ARBITRUM:0xabc', '2026-09-29'), k, '换一天必须是另一张');
  assert.notEqual(reconUnbalancedDedupeKey('crypto:ARBITRUM:0xdef', '2026-09-28'), k, '换一个通道必须是另一张');
  assert.equal(reconUnbalancedDedupeKey('fiat:sgpay', '2026-09-28'), 'D23:recon_unbalanced:fiat:sgpay:2026-09-28');
  assert.equal(parseReconUnbalancedDedupeKey('D06:balance_up:sgpay:2026-09-28'), null);
  assert.throws(() => reconUnbalancedDedupeKey('fiat:sgpay', '2026/09/28'), BalanceSheetSpecError);
});

// ── 方向表 ──────────────────────────────────────────────────────────────────────
test('方向表覆盖面:加密 / 法币维度下登记过的每个细类都有一行(recon_unbalanced 与账本类除外)—— 新细类不许静默落空', () => {
  const channelDims = ['D01', 'D02', 'D03', 'D04', 'D05', 'D06', 'D08', 'D20', 'D21'];
  const missing: string[] = [];
  for (const [kind, entry] of Object.entries(KIND_REGISTRY)) {
    if (kind === 'recon_unbalanced') continue;
    const dims = entry.dimensions === 'ANY' ? ['D01'] : entry.dimensions.filter((d) => channelDims.includes(d));
    for (const d of dims) if (!directionRuleOfException(d, kind)) missing.push(`${d}:${kind}`);
  }
  // 登记表里有、但当前没有任何代码会建出来的组合(D01 status_diff 已登记在方向表;这里列出的是刻意留空、走 fail-closed 的)
  assert.deepEqual(missing.sort(), [], `这些 (维度, 细类) 没登记方向:${missing.join(', ')}`);
});

test('方向表关键几行(卡 §1 第 6 条):不明来款 + · token_frozen 只作附注 · D08 正数 = 平台亏(−)· 在途出 +', () => {
  assert.equal(directionRuleOfException('D01', 'unidentified_inflow')!.rule.direction, '+');
  assert.equal(directionRuleOfException('D01', 'unidentified_inflow')!.rule.coveredBy, 'in_transit_in_unidentified', '不明来款由 T12a 汇总计入,差错单这一段不重复计');
  assert.equal(DIRECTION_TABLE.in_transit_in_unidentified.direction, '+');
  assert.equal(directionRuleOfException('D04', 'token_frozen')!.rule.direction, 'note');
  assert.equal(directionRuleOfException('D08', 'suspense')!.rule.direction, '-');
  assert.equal(directionRuleOf('in_transit_out').direction, '+');
  assert.equal(directionRuleOf('sweep_in_transit').direction, '-');
  assert.equal(directionRuleOf('fiat_withdrawal_pending').direction, '-');
  assert.equal(directionRuleOfException('D02', 'unregistered_outflow')!.rule.direction, '-');
  assert.equal(directionRuleOfException('D01', 'ours_missing')!.rule.direction, 'note', '准版:充值地址一侧两边一起抵掉');
  assert.equal(directionRuleOfException('D15', 'ledger_drifted_account'), null);
  assert.equal(directionRuleOfException('D05', 'player_claim_unverified')!.key, 'exc:*:player_claim_unverified');
  assert.throws(() => directionRuleOf('nope'), BalanceSheetSpecError);
});

// ── 金额 ────────────────────────────────────────────────────────────────────────
const row = (p: Partial<ExceptionRowForSheet>): ExceptionRowForSheet => ({
  id: 'e1', dimension: 'D02', kind: 'amount_diff', dedupeKey: 'D02:amount_diff:ARBITRUM:0xt:0', windowDay: '2026-09-28',
  orderId: null, withdrawalId: null, oursSnapshot: {}, theirsSnapshot: {}, diffMinor: null, diffUnit: null, unrecoveredMinor: null, ...p,
});

test('差错单金额:按方向表取 diffMinor / 快照;取不到 = null(不当 0);单位对不上 = null', () => {
  const r = directionRuleOfException('D02', 'unregistered_outflow')!.rule;
  assert.equal(exceptionAmount(row({ theirsSnapshot: { valueBaseUnits: '1500' } }), r, 'USDC'), 1500n, '只在快照里有金额的单能解析');
  assert.equal(exceptionAmount(row({ theirsSnapshot: { valueBaseUnits: 7 } }), r, 'USDC'), 7n);
  assert.equal(exceptionAmount(row({ theirsSnapshot: {} }), r, 'USDC'), null, '解析不出 → 未知');
  assert.equal(exceptionAmount(row({ theirsSnapshot: { valueBaseUnits: '1.5' } }), r, 'USDC'), null);
  const d08 = directionRuleOfException('D08', 'amount_diff')!.rule;
  assert.equal(exceptionAmount(row({ diffMinor: 30n, diffUnit: 'CNY' }), d08, 'CNY'), 30n);
  assert.equal(exceptionAmount(row({ diffMinor: 30n, diffUnit: 'USD' }), d08, 'CNY'), null, '美元分记的差额不能进人民币表');
  const d02 = directionRuleOfException('D02', 'theirs_missing')!.rule;
  assert.equal(exceptionAmount(row({ oursSnapshot: { netBaseUnits: '990000' } }), d02, 'USDC'), 990_000n);
});

test('已确认不追回:按原单细类方向折符号;附注细类 / 金额取自快照的细类不入式', () => {
  assert.equal(unrecoveredContribution(row({ dimension: 'D02', kind: 'amount_diff', unrecoveredMinor: 5n }), 'USDC'), 5n);
  assert.equal(unrecoveredContribution(row({ dimension: 'D06', kind: 'balance_down', unrecoveredMinor: 40n, diffUnit: 'CNY' }), 'CNY'), -40n);
  assert.equal(unrecoveredContribution(row({ dimension: 'D01', kind: 'amount_diff', unrecoveredMinor: 9n }), 'USDC'), null);
  assert.equal(unrecoveredContribution(row({ dimension: 'D02', kind: 'unregistered_outflow', unrecoveredMinor: 9n }), 'USDC'), null);
  assert.equal(unrecoveredContribution(row({ dimension: 'D01', kind: 'unidentified_inflow', unrecoveredMinor: 12n }), 'USDC'), 12n, '不明来款确认不追回:钱仍在国库 → +');
  assert.equal(unrecoveredContribution(row({ unrecoveredMinor: null }), 'USDC'), null);
});

// ── 通道归属 ─────────────────────────────────────────────────────────────────────
const lk: AttributionLookups = {
  withdrawals: new Map([['w1', { network: 'ARBITRUM', payoutTokenContract: '0xAAA' }]]),
  orders: new Map([
    ['o1', { method: 'FIAT', network: null, tokenContract: null, channel: 'sgpay' }],
    ['o2', { method: 'CRYPTO', network: 'TRON', tokenContract: 'TUSDT', channel: 'tron' }],
  ]),
  networkInfo: (n) => (n === 'ARBITRUM' ? { family: 'EVM', contracts: ['0xaaa', '0xbbb'] } : n === 'TRON' ? { family: 'TRON', contracts: ['TUSDT'] } : null),
};

test('通道归属:去重键 / 快照 / 提现联查 / 订单联查;解析不出 → 未知通道;账本类 → 不进表', () => {
  assert.deepEqual(attributeException(row({ dimension: 'D02', kind: 'theirs_missing', dedupeKey: 'D02:theirs_missing:withdrawal:w1', withdrawalId: 'w1' }), lk), { kind: 'channel', channelKey: 'crypto:ARBITRUM:0xaaa' });
  assert.deepEqual(attributeException(row({ dimension: 'D02', kind: 'unregistered_outflow', dedupeKey: 'D02:unregistered_outflow:ARBITRUM:0xt:1', theirsSnapshot: { tokenContractKey: '0xBBB' } }), lk), { kind: 'channel', channelKey: 'crypto:ARBITRUM:0xbbb' });
  assert.equal(attributeException(row({ dimension: 'D02', kind: 'unregistered_outflow', dedupeKey: 'D02:unregistered_outflow:ARBITRUM:0xt:1', theirsSnapshot: {} }), lk).kind, 'unknown', '多币链解析不出代币');
  assert.deepEqual(attributeException(row({ dimension: 'D04', kind: 'token_frozen', dedupeKey: 'D04:token_frozen:TRON:Taddr:TUSDT' }), lk), { kind: 'channel', channelKey: 'crypto:TRON:TUSDT' });
  assert.deepEqual(attributeException(row({ dimension: 'D06', kind: 'balance_down', dedupeKey: 'D06:balance_down:sgpay:2026-09-28' }), lk), { kind: 'channel', channelKey: 'fiat:sgpay' });
  assert.deepEqual(attributeException(row({ dimension: 'D08', kind: 'suspense', dedupeKey: 'x', theirsSnapshot: { channel: 'sgpay' } }), lk), { kind: 'channel', channelKey: 'fiat:sgpay' });
  assert.deepEqual(attributeException(row({ dimension: 'D05', kind: 'amount_diff', dedupeKey: 'D05:recheck:amount_diff:order:o1', orderId: 'o1' }), lk), { kind: 'channel', channelKey: 'fiat:sgpay' });
  assert.deepEqual(attributeException(row({ dimension: 'D20', kind: 'ledger_link_missing', dedupeKey: 'D20:ledger_link_missing:order:o2', orderId: 'o2' }), lk), { kind: 'channel', channelKey: 'crypto:TRON:TUSDT' });
  assert.equal(attributeException(row({ dimension: 'D05', kind: 'amount_diff', orderId: 'nope' }), lk).kind, 'unknown');
  assert.equal(attributeException(row({ dimension: 'D01', kind: 'ours_missing', dedupeKey: 'D01:ours_missing:SOLANA:0x:0' }), lk).kind, 'unknown', '网络不在登记表');
  assert.deepEqual(attributeException(row({ dimension: 'D15', kind: 'ledger_drifted_account' }), lk), { kind: 'not_channel' });
  assert.deepEqual(attributeException(row({ dimension: 'D22', kind: 'recon_unbalanced' }), lk), { kind: 'not_channel' });
  assert.equal(networkFromDedupeKey('D02:x:withdrawal:w1'), null);
});

// ── 在途判定 ─────────────────────────────────────────────────────────────────────
test('在途判定:EVM 确认数够才算在钉块里;TRON 进块即算;查不了 = unknown(不猜)', () => {
  assert.equal(inclusionAtCutoff('EVM', { kind: 'mined', confirmations: 12, transfers: [] }, 12), 'included');
  assert.equal(inclusionAtCutoff('EVM', { kind: 'mined', confirmations: 11, transfers: [] }, 12), 'not_included');
  assert.equal(inclusionAtCutoff('TRON', { kind: 'mined', confirmations: 1, transfers: [] }, 19), 'included');
  assert.equal(inclusionAtCutoff('EVM', { kind: 'not_mined' }, 12), 'not_included');
  assert.equal(inclusionAtCutoff('EVM', { kind: 'reverted' }, 12), 'not_included');
  assert.equal(inclusionAtCutoff('TRON', { kind: 'unknown', why: 'x' }, 19), 'unknown');
  assert.equal(payoutChainPhase('CONFIRMED'), 'on_chain');
  assert.equal(payoutChainPhase('SENT'), 'check');
  for (const s of ['QUEUED', 'STALLED', 'DISPUTED'] as const) assert.equal(payoutChainPhase(s), 'off_chain');
  assert.equal(sweepChainPhase('VERIFIED'), 'on_chain');
  assert.equal(sweepChainPhase('PENDING'), 'check');
});

// ── 判定 ─────────────────────────────────────────────────────────────────────────
const CK = 'crypto:ARBITRUM:0xaaa';
test('判定:平 / 不平 / 核不了;方向按表;容差读规则登记表(0)', () => {
  assert.equal(reconRuleOf('D22').toleranceMinor, 0n);
  assert.equal(reconRuleOf('D23').toleranceMinor, 0n);
  const b = new SheetItemsBuilder();
  b.add('in_transit_out', 30n, { type: 'withdrawal', id: 'w' });
  b.add('sweep_in_transit', 10n, { type: 'sweep', id: 's' });
  b.add('exc:D04:token_frozen', -999n, { type: 'exception', id: 'x' }); // 附注,不入式
  const items = b.build();
  const ok = judgeSheet({ channelKey: CK, oursMinor: 100n, theirsMinor: 120n, items, anchorOpening: 0n });
  assert.equal(ok.outcome, 'BALANCED');
  assert.equal(ok.adjustedMinor, 120n);
  const bad = judgeSheet({ channelKey: CK, oursMinor: 100n, theirsMinor: 121n, items, anchorOpening: 0n });
  assert.equal(bad.outcome, 'UNBALANCED');
  assert.equal(bad.diffMinor, 1n);
  const b2 = new SheetItemsBuilder();
  b2.add('exc:D02:unregistered_outflow', null, { type: 'exception', id: 'u' });
  const unres = judgeSheet({ channelKey: CK, oursMinor: 100n, theirsMinor: 100n, items: b2.build(), anchorOpening: 0n });
  assert.equal(unres.outcome, 'UNRESOLVABLE', '金额未知不当 0');
  assert.match(unres.unresolvedReason!, /国库去向不明的转出.*1 张金额取不到/);
  const b3 = new SheetItemsBuilder();
  b3.add('exc:D04:token_frozen', null, { type: 'exception', id: 'x' });
  assert.equal(judgeSheet({ channelKey: CK, oursMinor: 5n, theirsMinor: 5n, items: b3.build(), anchorOpening: 0n }).outcome, 'BALANCED', '附注项金额未知不影响结论');
  assert.equal(judgeSheet({ channelKey: CK, oursMinor: null, oursUnknownReason: '我方取不到', theirsMinor: 5n, items: [], anchorOpening: 0n }).outcome, 'UNRESOLVABLE');
  assert.equal(judgeSheet({ channelKey: CK, oursMinor: 5n, theirsMinor: null, items: [], anchorOpening: 0n }).outcome, 'UNRESOLVABLE');
  const b4 = new SheetItemsBuilder();
  b4.add('unregistered_kind', null, { type: 'exception', id: 'k' });
  assert.equal(judgeSheet({ channelKey: CK, oursMinor: 5n, theirsMinor: 5n, items: b4.build(), anchorOpening: 0n }).outcome, 'UNRESOLVABLE', '方向没登记 → 核不了');
});

test('期初口径 C:还没有起算日 → 本次差额记期初、判平;有起算日 → 读回同一个值;之后新差额照常判不平', () => {
  const first = judgeSheet({ channelKey: CK, oursMinor: 100n, theirsMinor: 107n, items: [], anchorOpening: null });
  assert.equal(first.outcome, 'BALANCED');
  assert.equal(first.openingToWrite, 7n);
  assert.deepEqual(first.items.map((i) => [i.kind, i.amountMinor]), [['opening', 7n]]);
  const next = judgeSheet({ channelKey: CK, oursMinor: 200n, theirsMinor: 207n, items: [], anchorOpening: 7n });
  assert.equal(next.outcome, 'BALANCED');
  assert.equal(next.openingToWrite, null, '起算日之后不再写 openingMinor');
  const drift = judgeSheet({ channelKey: CK, oursMinor: 200n, theirsMinor: 210n, items: [], anchorOpening: 7n });
  assert.equal(drift.outcome, 'UNBALANCED');
  assert.equal(drift.diffMinor, 3n);
  const unres = judgeSheet({ channelKey: CK, oursMinor: null, theirsMinor: 210n, items: [], anchorOpening: null });
  assert.equal(unres.openingToWrite, null, '核不了的那天不能成为起算日');
  assert.throws(() => judgeSheet({ channelKey: 'fiat:sgpay', oursMinor: 1n, theirsMinor: 1n, items: [], anchorOpening: 0n }), BalanceSheetSpecError, '法币链式没有期初项');
  assert.throws(() => judgeSheet({ channelKey: CK, oursMinor: 1n, theirsMinor: 1n, items: [] }), BalanceSheetSpecError);
  assert.equal(judgeSheet({ channelKey: 'fiat:sgpay', oursMinor: 1n, theirsMinor: 1n, items: [] }).outcome, 'BALANCED');
});

test('调节项落库形状:金额十进制字符串、带中文名、引用只放本库 id', () => {
  const b = new SheetItemsBuilder();
  b.add('in_transit_out', 12345678901234567890n, { type: 'withdrawal', id: 'w1' });
  b.add('in_transit_out', null, { type: 'withdrawal', id: 'w2' });
  const [j] = itemsToJson(b.build());
  assert.deepEqual(j, { kind: 'in_transit_out', label: DIRECTION_TABLE.in_transit_out.label, direction: '+', amountMinor: '12345678901234567890', count: 2, unknownAmountCount: 1, refs: [{ type: 'withdrawal', id: 'w1' }, { type: 'withdrawal', id: 'w2' }] });
});

// ── 与 D02 共用的出款净额 ─────────────────────────────────────────────────────────
test('出款净额(D02 与调节表共用):metadata.netCents 优先,没有用 amount;精度取不到 = null', () => {
  assert.equal(withdrawalNetBaseUnits({ amount: 1000n, metadata: { netCents: '990' }, payoutTokenDecimals: 6 }), payoutBaseUnits(990n, 6));
  assert.equal(withdrawalNetBaseUnits({ amount: 1000n, metadata: {}, payoutTokenDecimals: 6 }), payoutBaseUnits(1000n, 6));
  assert.equal(withdrawalNetBaseUnits({ amount: 1000n, metadata: null, payoutTokenDecimals: 18 }), payoutBaseUnits(1000n, 18));
  assert.equal(withdrawalNetBaseUnits({ amount: 1000n, metadata: { netCents: '990' }, payoutTokenDecimals: null }), null);
});
