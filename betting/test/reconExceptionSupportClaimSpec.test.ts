import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SUPPORT_CLAIM_CONCLUSIONS, SUPPORT_CLAIM_DEDUPE_PREFIX, SUPPORT_CLAIM_RETRY_WINDOW_MS, SUPPORT_CLAIM_RETRY_MIN_INTERVAL_MS,
  SUPPORT_CLAIM_POINT_QUERY_TIMEOUT_MS, SUPPORT_CLAIM_RATE_LIMIT_PER_HOUR,
  normalizeClaimTxHash, claimedAmountToBaseUnits, claimHashLookupVariants, judgeCryptoClaim, judgeFiatClaim,
  d01OursMissingInput, d05OursMissingInput, supportClaimDedupeKey, supportClaimSnapshots, parseSupportClaimRecord,
  supportClaimRetryStep, playerReplyForExisting, supportClaimReportNote, supportClaimRecheckNote,
  LOOKUP_FAILED_DETAIL_CHAIN, LOOKUP_FAILED_DETAIL_FIAT, TECH_DETAIL_MAX, clipTechDetail,
  creditedTransfersOf, decideExistingForClaim, supportClaimNotAcceptedHealNote, belowMinTraceOf,
  type CryptoClaimFacts, type SupportClaimRecord, type ClaimTokenInfo,
} from '../src/lib/reconExceptionSupportClaimSpec';
import type { OurOrderFact } from '../src/lib/cryptoReconSpec';
import { tronToHex20 } from '../src/lib/tronRead';
import crypto from 'node:crypto';
import { ethers } from 'ethers';
import { d01DedupeKeyForChainFact } from '../src/lib/cryptoReconSpec';
import { d05RecheckDedupeKey } from '../src/lib/fiatReconSpec';
import type { FiatChannelFact } from '../src/lib/fiatChannelAdapter';

// 客服代玩家建单 · 判定纯层(战役「对账优化」T19b)。服务层 / 接口 / 页面 / 自愈重试由
// `scripts/e2e-recon-support-claim.ts` 走真库、真 HTTP、本地链上与 SGPay 桩钉。

test('PO / 指挥官定的数(改了这里就红,逼下一个人表态)', () => {
  assert.equal(SUPPORT_CLAIM_POINT_QUERY_TIMEOUT_MS, 8_000);
  assert.equal(SUPPORT_CLAIM_RATE_LIMIT_PER_HOUR, 30);
  assert.equal(SUPPORT_CLAIM_RETRY_WINDOW_MS, 72 * 3_600_000);
  assert.equal(SUPPORT_CLAIM_DEDUPE_PREFIX, 'SUPPORT:claim:');
});

// ── 结论表 ──────────────────────────────────────────────────────────────────
test('结论表:③「查不到」与 ④「核不了」对玩家说的话不同(PRD 641 行 ④)', () => {
  assert.notEqual(SUPPORT_CLAIM_CONCLUSIONS.not_found.playerReply, SUPPORT_CLAIM_CONCLUSIONS.lookup_failed.playerReply);
});
test('结论表:每一种结论对玩家说的话都互不相同(② 的四种也各不相同)', () => {
  const replies = Object.values(SUPPORT_CLAIM_CONCLUSIONS).map((e) => e.playerReply);
  assert.equal(new Set(replies).size, replies.length);
});
test('结论表:只有 ① 建系统同形态单、只有 ⓪ /「币种不对」/「低于最低充值额」不建;只有「核不了」「还没确认」进后台重试', () => {
  const byTicket = (t: string) => Object.entries(SUPPORT_CLAIM_CONCLUSIONS).filter(([, e]) => e.ticket === t).map(([k]) => k).sort();
  assert.deepEqual(byTicket('system'), ['confirmed_missing']);
  // T8g(PO D-616「用户转错了就转错了,系统不用管」):币种不是本平台收的 → 不建单、固定话术。
  // T41(走查前修复第 5 条,口径指挥官定):低于最低充值额 → 不建单,与 D01 勾对「一致、不建单」同一口径。
  assert.deepEqual(byTicket('none'), ['below_min', 'credited', 'wrong_token']);
  assert.equal(SUPPORT_CLAIM_CONCLUSIONS.below_min.playerReply, '查到这笔转账,但金额低于最低充值额,按规则不入账');
  assert.equal(SUPPORT_CLAIM_CONCLUSIONS.below_min.label, '低于最低充值额,按规则不入账');
  assert.doesNotMatch(SUPPORT_CLAIM_CONCLUSIONS.below_min.playerReply, /退回|补入|处理中|正在/, '不许承诺退回或补入');
  assert.equal(SUPPORT_CLAIM_CONCLUSIONS.wrong_token.playerReply, '这笔转的币本平台不收,无法入账,也无法找回');
  const retry = Object.entries(SUPPORT_CLAIM_CONCLUSIONS).filter(([, e]) => e.retryable).map(([k]) => k).sort();
  assert.deepEqual(retry, ['lookup_failed', 'unconfirmed']);
  assert.equal(SUPPORT_CLAIM_CONCLUSIONS.confirmed_missing.playerReply, '已确认收到,正在为您处理');
  assert.equal(SUPPORT_CLAIM_CONCLUSIONS.not_found.playerReply, '未查到该笔交易,请核对哈希 / 订单号');
  assert.equal(SUPPORT_CLAIM_CONCLUSIONS.lookup_failed.playerReply, '已收到您的反馈,正在核实');
});
test('并进已有单时对玩家说:本卡单按它的结论 · 系统 ours_missing 按 ① · 其余按「正在核实」', () => {
  assert.equal(playerReplyForExisting('player_claim_unverified', 'not_found'), SUPPORT_CLAIM_CONCLUSIONS.not_found.playerReply);
  assert.equal(playerReplyForExisting('ours_missing', null), SUPPORT_CLAIM_CONCLUSIONS.confirmed_missing.playerReply);
  assert.equal(playerReplyForExisting('amount_diff', null), SUPPORT_CLAIM_CONCLUSIONS.lookup_failed.playerReply);
});

// ── 输入归一 ────────────────────────────────────────────────────────────────
const H = 'ab'.repeat(32);
test('哈希归一:EVM 大写 / 缺 0x / 首尾空白都归成 0x 小写;TRON 去 0x;格式不对 → null', () => {
  assert.equal(normalizeClaimTxHash(`  0X${H.toUpperCase()} `, 'EVM'), `0x${H}`);
  assert.equal(normalizeClaimTxHash(H.toUpperCase(), 'EVM'), `0x${H}`);
  assert.equal(normalizeClaimTxHash(`0x${H}`, 'TRON'), H);
  assert.equal(normalizeClaimTxHash(H, 'TRON'), H);
  assert.equal(normalizeClaimTxHash(`0x${H.slice(2)}`, 'EVM'), null);
  assert.equal(normalizeClaimTxHash('not-a-hash', 'TRON'), null);
});
test('查已有单的哈希写法:归一后的 + 原样贴进来的(含大写)', () => {
  assert.deepEqual(new Set(claimHashLookupVariants(`0x${H}`, ` 0x${H.toUpperCase()} `)), new Set([`0x${H}`, `0x${H.toUpperCase()}`]));
});
test('玩家说的金额 → 最小单位:小数位超精度 / 非数字 → null', () => {
  assert.equal(claimedAmountToBaseUnits('25', 6), 25_000_000n);
  assert.equal(claimedAmountToBaseUnits('25.5', 6), 25_500_000n);
  assert.equal(claimedAmountToBaseUnits('0.000001', 6), 1n);
  assert.equal(claimedAmountToBaseUnits('0.0000001', 6), null);
  assert.equal(claimedAmountToBaseUnits('-1', 6), null);
  assert.equal(claimedAmountToBaseUnits('1e3', 6), null);
});

// ── 加密判定 ────────────────────────────────────────────────────────────────
const PLAYER = '11'.repeat(20);
const OTHER = '22'.repeat(20);
const USDT = '33'.repeat(20);
const JUNK = '44'.repeat(20);
const tokens = new Map<string, ClaimTokenInfo>([[USDT, { symbol: 'USDT', decimals: 6, contract: `0x${USDT}` }]]);
function facts(over: Partial<CryptoClaimFacts> = {}): CryptoClaimFacts {
  return {
    read: { kind: 'mined', confirmations: 20, transfers: [{ logIndex: 3, from: OTHER, to: PLAYER, token: USDT, baseUnits: 25_000_000n }] },
    playerAddressKeys: new Set([PLAYER]), tokens, requiredConfirmations: 12, creditedLogIndexes: new Set(), claimedAmount: null,
    ...over,
  };
}
test('加密:确认够、打到该玩家充值地址、我方没入账 → ①,带上那笔转账', () => {
  const j = judgeCryptoClaim(facts());
  assert.equal(j.conclusion, 'confirmed_missing');
  assert.ok('transfer' in j && j.transfer.logIndex === 3 && j.transfer.symbol === 'USDT');
});
test('加密:读失败 → ④;没进块 / 回滚 → ③', () => {
  assert.equal(judgeCryptoClaim(facts({ read: { kind: 'unknown', why: 'x' } })).conclusion, 'lookup_failed');
  assert.equal(judgeCryptoClaim(facts({ read: { kind: 'not_mined' } })).conclusion, 'not_found');
  assert.equal(judgeCryptoClaim(facts({ read: { kind: 'reverted' } })).conclusion, 'not_found');
});
test('加密:收款地址不是该玩家的 → ②地址(喂错收款方必须判不中)', () => {
  assert.equal(judgeCryptoClaim(facts({ playerAddressKeys: new Set([OTHER.replace('2', '5')]) })).conclusion, 'address_mismatch');
});
test('加密:打到他的地址但不是本平台收的币 → 币种不对', () => {
  const read = { kind: 'mined' as const, confirmations: 20, transfers: [{ logIndex: 0, from: OTHER, to: PLAYER, token: JUNK, baseUnits: 1n }] };
  assert.equal(judgeCryptoClaim(facts({ read })).conclusion, 'wrong_token');
});
test('加密:同名假币(登记表里符号也叫 USDT,但合约不同)→ 币种不对(按合约判,T8g)', () => {
  const fakeTokens = new Map<string, ClaimTokenInfo>([[USDT, { symbol: 'USDT', decimals: 6, contract: `0x${USDT}` }]]);
  const read = { kind: 'mined' as const, confirmations: 20, transfers: [{ logIndex: 0, from: OTHER, to: PLAYER, token: JUNK, baseUnits: 25_000_000n }] };
  assert.equal(judgeCryptoClaim(facts({ read, tokens: fakeTokens, claimedAmount: '25' })).conclusion, 'wrong_token');
});
test('加密:同一笔里一笔清单外 + 一笔真币打到他的地址 → 只看真币那笔(判 ①)', () => {
  const read = {
    kind: 'mined' as const, confirmations: 20,
    transfers: [
      { logIndex: 0, from: OTHER, to: PLAYER, token: JUNK, baseUnits: 9n },
      { logIndex: 1, from: OTHER, to: PLAYER, token: USDT, baseUnits: 25_000_000n },
    ],
  };
  const j = judgeCryptoClaim(facts({ read }));
  assert.ok(j.conclusion === 'confirmed_missing' && j.transfer.logIndex === 1);
});
test('加密:玩家说的金额对不上 → ②金额;对得上 → ①', () => {
  assert.equal(judgeCryptoClaim(facts({ claimedAmount: '30' })).conclusion, 'amount_mismatch');
  assert.equal(judgeCryptoClaim(facts({ claimedAmount: '25.000000' })).conclusion, 'confirmed_missing');
});
test('加密:确认数不够 → ②还没确认;那一笔我方已入账 → ⓪', () => {
  const read = { kind: 'mined' as const, confirmations: 3, transfers: [{ logIndex: 3, from: OTHER, to: PLAYER, token: USDT, baseUnits: 25_000_000n }] };
  assert.equal(judgeCryptoClaim(facts({ read })).conclusion, 'unconfirmed');
  assert.equal(judgeCryptoClaim(facts({ creditedLogIndexes: new Set([3]) })).conclusion, 'credited');
});
// ── T41:低于最低充值额(走查前修复第 5 条)──────────────────────────────────────
const MIN_TRACE = { minUsdCents: '1000', receivedUsdCents: '2500' };
test('加密(T41):那笔转账已按「低于最低充值额」留痕 → below_min,说明里有这笔金额与当时的最低额', () => {
  const j = judgeCryptoClaim(facts({ belowMinTransfers: new Map([[3, MIN_TRACE]]) }));
  assert.equal(j.conclusion, 'below_min');
  assert.ok('transfer' in j && j.transfer.logIndex === 3);
  assert.match(j.detail, /25 USDT/);
  assert.match(j.detail, /折 \$25\.00/);
  assert.match(j.detail, /最低充值额 \$10\.00/);
});
test('加密(T41):留痕挂在另一笔(序号对不上)→ 这笔照旧 ①(喂错承重入参必须判不中)', () => {
  assert.equal(judgeCryptoClaim(facts({ belowMinTransfers: new Map([[4, MIN_TRACE]]) })).conclusion, 'confirmed_missing');
  assert.equal(judgeCryptoClaim(facts({ belowMinTransfers: new Map() })).conclusion, 'confirmed_missing');
  assert.equal(judgeCryptoClaim(facts()).conclusion, 'confirmed_missing', '不传 = 老调用方行为不变');
});
test('加密(T41):已入账优先于留痕;同一笔里一笔留痕 + 一笔没入账 → 取没入账那笔判 ①', () => {
  assert.equal(judgeCryptoClaim(facts({ creditedLogIndexes: new Set([3]), belowMinTransfers: new Map([[3, MIN_TRACE]]) })).conclusion, 'credited');
  const read = {
    kind: 'mined' as const, confirmations: 20,
    transfers: [
      { logIndex: 1, from: OTHER, to: PLAYER, token: USDT, baseUnits: 5n },
      { logIndex: 7, from: OTHER, to: PLAYER, token: USDT, baseUnits: 9n },
    ],
  };
  const j = judgeCryptoClaim(facts({ read, belowMinTransfers: new Map([[1, MIN_TRACE]]) }));
  assert.ok(j.conclusion === 'confirmed_missing' && j.transfer.logIndex === 7);
});
test('加密(T41):留痕单上没记最低额 → 说明里如实写没记,不编数', () => {
  const j = judgeCryptoClaim(facts({ belowMinTransfers: new Map([[3, { minUsdCents: null, receivedUsdCents: null }]]) }));
  assert.equal(j.conclusion, 'below_min');
  assert.match(j.detail, /留痕单上没记当时的数/);
  assert.doesNotMatch(j.detail, /\$0\.00/);
});
test('留痕单 metadata → 两个数:形状不对就 null', () => {
  assert.deepEqual(belowMinTraceOf({ skipped: 'below_min', minUsdCents: '1000', receivedUsdCents: '50' }), { minUsdCents: '1000', receivedUsdCents: '50' });
  assert.deepEqual(belowMinTraceOf({ skipped: 'below_min', minUsdCents: 1000 }), { minUsdCents: null, receivedUsdCents: null });
  assert.deepEqual(belowMinTraceOf(null), { minUsdCents: null, receivedUsdCents: null });
  assert.deepEqual(belowMinTraceOf(['x']), { minUsdCents: null, receivedUsdCents: null });
});

test('加密:同一笔交易两笔打到他的地址,序号小的已入账 → 取另一笔判 ①', () => {
  const read = {
    kind: 'mined' as const, confirmations: 20,
    transfers: [
      { logIndex: 1, from: OTHER, to: PLAYER, token: USDT, baseUnits: 5n },
      { logIndex: 7, from: OTHER, to: PLAYER, token: USDT, baseUnits: 9n },
    ],
  };
  const j = judgeCryptoClaim(facts({ read, creditedLogIndexes: new Set([1]) }));
  assert.ok(j.conclusion === 'confirmed_missing' && j.transfer.logIndex === 7);
});

// ── T8h-2 (b) 连带:哪几笔「我方已入账」—— TRON 按「交易号 + 收款地址 + 合约」(T8h-1 那一份),EVM 按序号 ────
const TX = 'ab'.repeat(32);
const order = (over: Partial<OurOrderFact> = {}): OurOrderFact => ({
  id: 'o1', status: 'CREDITED', txHash: TX, logIndex: 0, address: PLAYER, tokenContractKey: USDT, receivedBaseUnits: 25_000_000n, belowMinPlaceholder: false,
  ...over,
});
const tr = (logIndex: number, over: Partial<{ to: string; token: string; baseUnits: bigint }> = {}) =>
  ({ logIndex, from: OTHER, to: PLAYER, token: USDT, baseUnits: 25_000_000n, ...over });
test('T8h-2:TRON 我方单序号 0、这笔转账在回执里是第 2 条日志 → 仍判已入账(不按序号比)', () => {
  const m = creditedTransfersOf('TRON', TX, [tr(0, { to: OTHER }), tr(1, { token: JUNK }), tr(2)], [order()]);
  assert.deepEqual([...m.entries()], [[2, 'o1']]);
  const j = judgeCryptoClaim(facts({ read: { kind: 'mined', confirmations: 20, transfers: [tr(0, { to: OTHER }), tr(2)] }, creditedLogIndexes: new Set(m.keys()) }));
  assert.equal(j.conclusion, 'credited');
});
test('T8h-2:TRON 三键任一不对 → 不算已入账(错收款地址 / 错合约 / 错交易号;喂错承重入参必须判不中)', () => {
  assert.equal(creditedTransfersOf('TRON', TX, [tr(0)], [order({ address: OTHER })]).size, 0);
  assert.equal(creditedTransfersOf('TRON', TX, [tr(0)], [order({ tokenContractKey: JUNK })]).size, 0);
  assert.equal(creditedTransfersOf('TRON', TX, [tr(0)], [order({ txHash: 'cd'.repeat(32) })]).size, 0);
  assert.equal(creditedTransfersOf('TRON', TX, [tr(0)], [order({ tokenContractKey: null })]).size, 0, '我方单没记合约 → 不猜');
});
test('T8h-2:TRON 同交易同地址同合约两笔、我方一张单 → 只算金额相等的那笔(一张单只配一次);另一笔仍是没入账', () => {
  const m = creditedTransfersOf('TRON', TX, [tr(0, { baseUnits: 5n }), tr(1)], [order()]);
  assert.deepEqual([...m.entries()], [[1, 'o1']]);
  const j = judgeCryptoClaim(facts({ read: { kind: 'mined', confirmations: 20, transfers: [tr(0, { baseUnits: 5n }), tr(1)] }, creditedLogIndexes: new Set(m.keys()) }));
  assert.ok(j.conclusion === 'confirmed_missing' && j.transfer.logIndex === 0);
});
test('T8h-2:EVM 仍按序号比(行为不变):序号对上才算;没记序号的人工入账单不参与', () => {
  assert.deepEqual([...creditedTransfersOf('EVM', TX, [tr(3)], [order({ logIndex: 3 })]).entries()], [[3, 'o1']]);
  assert.equal(creditedTransfersOf('EVM', TX, [tr(3)], [order({ logIndex: 0 })]).size, 0);
  assert.equal(creditedTransfersOf('EVM', TX, [tr(3)], [order({ logIndex: null })]).size, 0);
});

// ── T8h-2 (d):已有未关闭单并不并(用单上快照的合约判,不点查)────────────────────────────
const tronAddr = () => {
  const payload = Buffer.concat([Buffer.from([0x41]), crypto.randomBytes(20)]);
  const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest();
  return ethers.encodeBase58(Buffer.concat([payload, sha(sha(payload)).subarray(0, 4)]));
};
const NILE_USDT = 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf';
const tronKey = (c: string) => tronToHex20(c);
const EVM_USDT = `0x${USDT}`;
const evmKey = (c: string) => (/^0x[0-9a-fA-F]{40}$/.test(c) ? c.slice(2).toLowerCase() : null);
test('T8h-2:TRON 挂着的是清单外误报单(合约不是登记的,哪怕符号也叫 USDT)→ 不并(not_accepted)', () => {
  const rows = [{ id: 'x', theirsSnapshot: { tokenSymbol: 'USDT', tokenContract: tronAddr(), logIndex: null } }];
  assert.deepEqual(decideExistingForClaim(rows, 'TRON', [NILE_USDT], tronKey), { action: 'not_accepted' });
});
test('T8h-2:EVM 清单外那一行(合约只在 tokenSymbol)→ 不并;清单内(按符号回查到合约)→ 并', () => {
  const outside = { id: 'e1', theirsSnapshot: { tokenSymbol: `0x${JUNK}`, tokenContract: null } };
  const listed = { id: 'e2', theirsSnapshot: { tokenSymbol: 'USDT', tokenContract: EVM_USDT } };
  assert.deepEqual(decideExistingForClaim([outside], 'EVM', [EVM_USDT], evmKey), { action: 'not_accepted' });
  assert.deepEqual(decideExistingForClaim([listed], 'EVM', [EVM_USDT], evmKey), { action: 'merge', row: listed });
});
test('T8h-2:同一笔既有清单外误报单、又有清单内的单 → 并进清单内那张(不因为先建的是误报单就回「不收」)', () => {
  const outside = { id: 'a', theirsSnapshot: { tokenSymbol: 'USDT', tokenContract: tronAddr() } };
  const listed = { id: 'b', theirsSnapshot: { tokenSymbol: 'USDT', tokenContract: NILE_USDT } };
  assert.deepEqual(decideExistingForClaim([outside, listed], 'TRON', [NILE_USDT], tronKey), { action: 'merge', row: listed });
});
test('T8h-2:取不到合约的单(本卡的申诉单 / 别的形状)→ 照旧并;一张都没有 → none', () => {
  const claim = { id: 'c', theirsSnapshot: { conclusion: 'lookup_failed' } };
  assert.deepEqual(decideExistingForClaim([claim], 'TRON', [NILE_USDT], tronKey), { action: 'merge', row: claim });
  assert.deepEqual(decideExistingForClaim([{ id: 'n', theirsSnapshot: null }], 'EVM', [EVM_USDT], evmKey).action, 'merge');
  assert.deepEqual(decideExistingForClaim([], 'EVM', [EVM_USDT], evmKey), { action: 'none' });
});
test('T8h-2 (c):后台重查转「不建单」的笔记写明前后结论与关单', () => {
  const n = supportClaimNotAcceptedHealNote('lookup_failed', 'wrong_token', 'd');
  assert.ok(n.includes(SUPPORT_CLAIM_CONCLUSIONS.lookup_failed.label) && n.includes(SUPPORT_CLAIM_CONCLUSIONS.wrong_token.label) && n.includes('自愈关闭'));
});

// ── 法币判定 ────────────────────────────────────────────────────────────────
const fact = (status: FiatChannelFact['status'], paid: bigint | null = null): FiatChannelFact => ({
  channel: 'sgpay', providerNo: 'SG1', status, paidMinor: paid, feeMinor: null, currency: 'CNY', dayCutTz: 480,
});
const mine = { belongsToPlayer: true, status: 'EXPIRED' };
test('法币:订单查不到 → ③;不是该玩家的 → ②;已入账 → ⓪', () => {
  assert.equal(judgeFiatClaim({ order: null, theirs: null, claimedAmount: null }).conclusion, 'not_found');
  assert.equal(judgeFiatClaim({ order: { belongsToPlayer: false, status: 'EXPIRED' }, theirs: null, claimedAmount: null }).conclusion, 'address_mismatch');
  assert.equal(judgeFiatClaim({ order: { belongsToPlayer: true, status: 'CREDITED' }, theirs: null, claimedAmount: null }).conclusion, 'credited');
});
test('法币:查单失败 → ④;通道查无 / 未成功 → ③;处理中 → ②还没确认', () => {
  assert.equal(judgeFiatClaim({ order: mine, theirs: { ok: false, reason: 'x' }, claimedAmount: null }).conclusion, 'lookup_failed');
  assert.equal(judgeFiatClaim({ order: mine, theirs: { ok: true, fact: fact('not_found') }, claimedAmount: null }).conclusion, 'not_found');
  assert.equal(judgeFiatClaim({ order: mine, theirs: { ok: true, fact: fact('failed') }, claimedAmount: null }).conclusion, 'not_found');
  assert.equal(judgeFiatClaim({ order: mine, theirs: { ok: true, fact: fact('pending') }, claimedAmount: null }).conclusion, 'unconfirmed');
});
test('法币:通道成功 → ①;玩家说的金额(元)与实付(分)对不上 → ②金额', () => {
  assert.equal(judgeFiatClaim({ order: mine, theirs: { ok: true, fact: fact('succeeded', 10_000n) }, claimedAmount: null }).conclusion, 'confirmed_missing');
  assert.equal(judgeFiatClaim({ order: mine, theirs: { ok: true, fact: fact('succeeded', 10_000n) }, claimedAmount: '100.00' }).conclusion, 'confirmed_missing');
  assert.equal(judgeFiatClaim({ order: mine, theirs: { ok: true, fact: fact('succeeded', 10_000n) }, claimedAmount: '99' }).conclusion, 'amount_mismatch');
});

// ── 结论 ①:与系统同形态 ────────────────────────────────────────────────────
test('D01 同形态:去重键 = 系统构造函数 d01DedupeKeyForChainFact 算出来的;快照键名与 D01 观测事实一致', () => {
  const j = judgeCryptoClaim(facts());
  assert.ok(j.conclusion === 'confirmed_missing');
  const input = d01OursMissingInput({ network: 'ETHEREUM', txHash: `0x${H}`, transfer: j.transfer, fromDisplay: `0x${OTHER}`, toDisplay: `0x${PLAYER}` });
  assert.equal(input.dedupeKey, d01DedupeKeyForChainFact('ours_missing', 'ETHEREUM', { txHash: `0x${H}`, logIndex: 3, factKey: 'x' }));
  assert.equal(input.dedupeKey, `D01:ours_missing:ETHEREUM:0x${H}:3`);
  assert.deepEqual(Object.keys(input.theirsSnapshot).sort(), ['decimals', 'factKey', 'from', 'logIndex', 'to', 'tokenContract', 'tokenSymbol', 'txHash', 'valueBaseUnits']);
  assert.equal(input.theirsSnapshot.valueBaseUnits, '25000000');
  assert.deepEqual(input.oursSnapshot, {});
  assert.equal(input.chainRef, `0x${H}`);
});
test('T8h-2:TRON 结论 ① 传取数层复合事实键 → 无序号事实,去重键与 D01 无序号那一类逐字相同', () => {
  const j = judgeCryptoClaim(facts());
  assert.ok(j.conclusion === 'confirmed_missing');
  const fk = `${TX}:USDT:TFrom:TTo:25000000`;
  const input = d01OursMissingInput({ network: 'NILE', txHash: TX, transfer: j.transfer, fromDisplay: 'TFrom', toDisplay: 'TTo', noIndexFactKey: fk });
  assert.equal(input.dedupeKey, d01DedupeKeyForChainFact('ours_missing', 'NILE', { txHash: TX, logIndex: null, factKey: fk }));
  assert.equal(input.dedupeKey, `D01:ours_missing:NILE:${TX}:${fk}`);
  assert.equal(input.theirsSnapshot.logIndex, null);
  assert.equal(input.theirsSnapshot.factKey, fk);
});
test('D05 同形态:去重键 = d05RecheckDedupeKey(走 D05 复核那一类现成的自愈判据);差额 = −实付', () => {
  const input = d05OursMissingInput({ orderId: 'o1', orderStatus: 'EXPIRED', ours: fact('failed'), theirs: fact('succeeded', 10_000n), detail: 'd' });
  assert.equal(input.dedupeKey, d05RecheckDedupeKey('ours_missing', 'o1'));
  assert.equal(input.diffMinor, -10_000n);
  assert.deepEqual(Object.keys(input.oursSnapshot).sort(), ['currency', 'feeMinor', 'orderStatus', 'paidMinor', 'providerNo', 'status']);
  assert.deepEqual(Object.keys(input.theirsSnapshot).sort(), ['currency', 'detail', 'detectedBy', 'detectedByLabel', 'feeMinor', 'field', 'paidMinor', 'providerNo', 'status']);
});

// ── player_claim_unverified:去重键与快照 ───────────────────────────────────
test('本卡去重键都带前缀;法币查到订单按订单、查不到按单号', () => {
  assert.equal(supportClaimDedupeKey({ method: 'crypto', network: 'TRON', txHash: H }), `SUPPORT:claim:crypto:TRON:${H}`);
  assert.equal(supportClaimDedupeKey({ method: 'fiat', orderId: 'o1', orderRef: 'SG1' }), 'SUPPORT:claim:fiat:order:o1');
  assert.equal(supportClaimDedupeKey({ method: 'fiat', orderId: null, orderRef: 'SG1' }), 'SUPPORT:claim:fiat:ref:SG1');
});
const rec: SupportClaimRecord = {
  v: 1, method: 'crypto', network: 'ETHEREUM', txHash: `0x${H}`, orderRef: null, orderId: null, playerId: 'u1', claimedAmount: null, note: null,
  reportedById: 'op1', reportedAt: '2026-09-29T00:00:00.000Z', conclusion: 'lookup_failed', detail: 'x', attempts: 1, lastCheckedAt: '2026-09-29T00:00:00.000Z',
};
test('快照写进去读得回来;形状不对 → null(不猜)', () => {
  const s = supportClaimSnapshots(rec);
  assert.deepEqual(parseSupportClaimRecord(JSON.parse(JSON.stringify(s.oursSnapshot))), rec);
  assert.equal(parseSupportClaimRecord({}), null);
  assert.equal(parseSupportClaimRecord({ supportClaim: { ...rec, conclusion: 'nope' } }), null);
  assert.equal(parseSupportClaimRecord({ supportClaim: { ...rec, txHash: null } }), null);
  assert.equal(parseSupportClaimRecord(null), null);
});

// ── 后台重试节奏 ────────────────────────────────────────────────────────────
const t0 = new Date('2026-09-29T00:00:00Z');
const at = (ms: number) => new Date(t0.getTime() + ms);
test('重试:不重试的结论 → none;72 小时截止 → stop(写过停止笔记之后 → none)', () => {
  assert.equal(supportClaimRetryStep({ conclusion: 'not_found', firstSeenAt: t0, lastCheckedAt: null, now: at(SUPPORT_CLAIM_RETRY_MIN_INTERVAL_MS * 2), stopNoted: false }), 'none');
  assert.equal(supportClaimRetryStep({ conclusion: 'lookup_failed', firstSeenAt: t0, lastCheckedAt: t0, now: at(SUPPORT_CLAIM_RETRY_WINDOW_MS), stopNoted: false }), 'stop');
  assert.equal(supportClaimRetryStep({ conclusion: 'unconfirmed', firstSeenAt: t0, lastCheckedAt: t0, now: at(SUPPORT_CLAIM_RETRY_WINDOW_MS + 1), stopNoted: true }), 'none');
});
test('重试:最小间隔内 → wait;过了 → query', () => {
  assert.equal(supportClaimRetryStep({ conclusion: 'lookup_failed', firstSeenAt: t0, lastCheckedAt: t0, now: at(SUPPORT_CLAIM_RETRY_MIN_INTERVAL_MS - 1), stopNoted: false }), 'wait');
  assert.equal(supportClaimRetryStep({ conclusion: 'lookup_failed', firstSeenAt: t0, lastCheckedAt: t0, now: at(SUPPORT_CLAIM_RETRY_MIN_INTERVAL_MS), stopNoted: false }), 'query');
  assert.equal(supportClaimRetryStep({ conclusion: 'unconfirmed', firstSeenAt: t0, lastCheckedAt: null, now: t0, stopNoted: false }), 'query');
});

test('④ 核不了:给客服的说明是人话,节点 / 通道原始报错只进笔记(返修 r1)', () => {
  const raw = 'RPC 请求失败:could not coalesce error (error={ "code": -32000, "message": "节点故障" }, payload={ "id": 2 })';
  const c = judgeCryptoClaim(facts({ read: { kind: 'unknown', why: raw } }));
  assert.equal(c.conclusion, 'lookup_failed');
  assert.equal(c.detail, LOOKUP_FAILED_DETAIL_CHAIN);
  assert.ok(!c.detail.includes('coalesce') && !c.detail.includes('RPC'));
  assert.equal(c.conclusion === 'lookup_failed' ? c.techDetail : null, clipTechDetail(raw));
  const f = judgeFiatClaim({ order: mine, theirs: { ok: false, reason: 'SGPay 10002 签名错误' }, claimedAmount: null });
  assert.equal(f.detail, LOOKUP_FAILED_DETAIL_FIAT);
  assert.equal(f.techDetail, 'SGPay 10002 签名错误');
  // 截断
  assert.equal(clipTechDetail('x'.repeat(TECH_DETAIL_MAX + 50)).length, TECH_DETAIL_MAX + 1);
  // 笔记里带原始报错,给运营
  const note = supportClaimReportNote({ operatorLabel: 'op', at: new Date(0), conclusion: 'lookup_failed', detail: c.detail, techDetail: 'RAW', note: null, merged: false });
  assert.ok(note.includes(LOOKUP_FAILED_DETAIL_CHAIN) && note.includes('原始报错(给运营):RAW'));
  assert.ok(supportClaimRecheckNote('unconfirmed', 'lookup_failed', c.detail, 'RAW2').includes('RAW2'));
  assert.ok(!supportClaimRecheckNote('lookup_failed', 'unconfirmed', 'd').includes('原始报错'));
});
