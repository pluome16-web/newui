import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EH_BET_TYPE, EH_BETNSETTLE_TYPE, EH_BETNSETTLE_WIN_SUFFIX,
  ehBetNSettleWinTxRef, ehExpectedBetTxRef, ehExpectedBetTxRefCandidates, ehPickExpectedBetTxRef,
} from '../src/lib/elitehubzReconcileSpec';
import { resolveOriginalTxRef, EH_REFUND_ORIGINAL_TYPES, type EhRoundRow } from '../src/lib/ehRefundSpec';
import { mapEhRounds } from '../src/lib/elitehubzOrders';

// EliteHubz BetNSettle(Type 19)的**口径层**守卫(2026-09-15 战役「三方游戏修复」T07 · 契约对照 K-02)。
//
// 这里钉三件事,行为验证在 `scripts/e2e-eh-betnsettle.ts`(真账本):
//  ① 一次回调落两行的**锚**:两行不撞 · 派彩行仍然能被退款族按交易号反解;
//  ② **勾对推算**:BetNSettle 的局连得上,而普通下注(Type 1)的推算一个字节不变;
//  ③ 对方注单的两种可能形状(一条 `BetNSettle` 记录 / 拆成下注 + 派彩两条)取出来的
//     下注交易号是同一个 —— 所以推算与那个未定的形状无关(文档没有 BetNSettle 的注单样例)。

const VENDOR_GAME = 'JILI_SuperAce';
const ROUND = 'round-777';
const TXN = 'tx-abc';
const betRef = `JILI:${ROUND}:${TXN}:${EH_BETNSETTLE_TYPE}`;
const winRef = ehBetNSettleWinTxRef(betRef);

// ── ① 锚 ────────────────────────────────────────────────────────────────────

test('① 两行的锚不撞,且派彩行 = 下注行 + 后缀', () => {
  assert.equal(betRef, `JILI:${ROUND}:${TXN}:19`, '下注行拿的不是规范锚 {厂商}:{局号}:{交易号}:19');
  assert.equal(winRef, `${betRef}${EH_BETNSETTLE_WIN_SUFFIX}`);
  assert.notEqual(betRef, winRef, '两行共用一个锚 —— 第二行会撞 @@unique([provider, txRef])');
});

test('① 后缀不许带冒号 —— 退款族按「倒数第二段 = 交易号」反解原交易', () => {
  assert.ok(!EH_BETNSETTLE_WIN_SUFFIX.includes(':'),
    '后缀里带冒号会把交易号挤出倒数第二段:收回派彩(Type 17)从此找不到这一行');
  const parts = winRef.split(':');
  assert.equal(parts[parts.length - 2], TXN, '派彩行的倒数第二段不是对方的交易号');
});

/** BetNSettle 一局在我方库里的两行(派彩行是**原始**派彩,不回指下注行)。 */
const bnsRows: EhRoundRow[] = [
  { txRef: betRef, type: 'BET', amountCents: 1000n, refundedCents: 0n },
  { txRef: winRef, type: 'WIN', amountCents: 2500n, refundedCents: 0n },
];

test('① 收回派彩(Type 17)按交易号解析到**派彩**那一行', () => {
  assert.equal(
    resolveOriginalTxRef(bnsRows, TXN, EH_REFUND_ORIGINAL_TYPES[17] ?? []),
    winRef,
    'Type 17 只认派彩行,却没解析到 BetNSettle 的派彩行 —— 收回派彩会被判「查无原交易」',
  );
});

test('① 取消指定交易(Type 9)同时命中两行 → 原串交回判定层(现状 fail-closed,一分不动)', () => {
  // 对方的唯一性是「局号 + 交易号 + 类型」,而 Type 9 允许的原交易类型是 BET 与 WIN 两种 ——
  // BetNSettle 的两行恰好同号同局、一 BET 一 WIN,所以「精确匹配」在这里命中两行、说不清是哪一笔。
  // 判定层拿到原串找不到行 → 回「查无原交易」,**一分钱不动**(拒绝是保守的那一侧)。
  // 该不该让 Type 9 把两行一起冲掉是**产品决定**(要改判定),已随本单上报。
  assert.equal(
    resolveOriginalTxRef(bnsRows, TXN, EH_REFUND_ORIGINAL_TYPES[9] ?? []),
    TXN,
    'Type 9 在两行之间做了选择 —— 那会只退本金不收回派彩(多付),或者反过来',
  );
});

// ── ② 勾对推算 ──────────────────────────────────────────────────────────────

test('② 普通下注(Type 1)的推算一个字节没变', () => {
  assert.equal(ehExpectedBetTxRef(VENDOR_GAME, ROUND, TXN), `JILI:${ROUND}:${TXN}:${EH_BET_TYPE}`);
  assert.deepEqual(
    ehExpectedBetTxRefCandidates(VENDOR_GAME, ROUND, TXN),
    [`JILI:${ROUND}:${TXN}:1`, `JILI:${ROUND}:${TXN}:19`],
    '候选的顺序承重:普通下注在前 —— 我方两种锚都没落时回落它,与改动之前一致',
  );
  assert.deepEqual(ehExpectedBetTxRefCandidates('JILI_A', 'r1', ''), [], '对方没给交易号 → 不硬拼');
  assert.deepEqual(ehExpectedBetTxRefCandidates('NOUNDERSCORE', 'r1', 't1'), ['EH:r1:t1:1', 'EH:r1:t1:19'],
    '厂商码取不到时两个候选都要回落 EH(与钱包写侧逐字一致)');
});

test('② 挑候选:按我方这一局实际落的锚挑,都没落回普通下注那一种', () => {
  const cands = ehExpectedBetTxRefCandidates(VENDOR_GAME, ROUND, TXN);
  assert.equal(ehPickExpectedBetTxRef(cands, [betRef]), betRef, 'BetNSettle 的局连不上 —— 勾对会报「锚点对不上」');
  assert.equal(ehPickExpectedBetTxRef(cands, [`JILI:${ROUND}:${TXN}:1`]), `JILI:${ROUND}:${TXN}:1`);
  assert.equal(ehPickExpectedBetTxRef(cands, []), `JILI:${ROUND}:${TXN}:1`, '两种都没落时要回落普通下注那一种');
  assert.equal(ehPickExpectedBetTxRef(cands, ['JILI:别的局:别的交易号:1']), `JILI:${ROUND}:${TXN}:1`,
    '我方那一局里没有任何一个候选时不许乱挑 —— 「连不上」这条信号要留住');
  assert.equal(ehPickExpectedBetTxRef([], [betRef]), null, '没有候选(对方没给交易号)→ null');
});

// ── ③ 对方注单的两种形状 ────────────────────────────────────────────────────

/** 对方 Bet Data 的一局(字段名照文档 §Bet Data 的响应示例)。 */
function theirRound(txns: Record<string, unknown>[]) {
  return {
    GameRoundId: ROUND, PlayerCode: 'p1', GameCode: VENDOR_GAME, Status: 'Complete',
    Date: '22/8/2025 4:24:55 PM +00:00', SettleDate: '22/8/2025 4:24:55 PM +00:00',
    Bet: '10', Win: '25', JackpotWin: '0', Gift: '0', Complete: true,
    Transactions: txns,
  };
}

test('③ 一条 BetNSettle 交易记录 / 拆成下注 + 派彩两条:取出来的下注交易号是同一个', () => {
  // 文档只说交易记录的 `Type` 是交易类型附录里的字符串(附录列着 `BetNSettle | 19`),
  // 没有给 BetNSettle 局的注单样例 —— 两种形状都要能连上,所以两种各钉一条。
  const single = mapEhRounds([theirRound([
    { TransactionId: TXN, Type: 'BetNSettle', Bet: '10', Win: '25' },
  ])]);
  const split = mapEhRounds([theirRound([
    { TransactionId: TXN, Type: 'Bet', Bet: '10', Win: '0' },
    { TransactionId: TXN, Type: 'Win', Bet: '0', Win: '25' },
  ])]);
  assert.equal(single.rounds[0].betTxnId, TXN, '一条 BetNSettle 记录的形状取不到交易号');
  assert.equal(split.rounds[0].betTxnId, TXN, '拆成两条的形状取不到交易号');
  assert.equal(single.missingBetTxn, 0);
  assert.equal(split.missingBetTxn, 0);
  // 于是推算与形状无关:两种形状下我方那一局都连得上
  for (const m of [single, split]) {
    const cands = ehExpectedBetTxRefCandidates(m.rounds[0].gameCode, m.rounds[0].orderId, m.rounds[0].betTxnId);
    assert.equal(ehPickExpectedBetTxRef(cands, [betRef]), betRef);
  }
});
