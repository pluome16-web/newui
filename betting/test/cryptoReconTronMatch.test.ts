import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  observedContractOf, matchByTxAddressContract, matchObservationAgainstOrders, pairOutflowFactsWithWithdrawals, ourOrderMatchKey,
  type NoIndexFactKey, type OurOrderFact, type OurWithdrawalFact, type ChainTransferFact,
} from '../src/lib/cryptoReconSpec';

// TRON 对单修复(战役「对账优化」T8h-1,D-621 / D-623):观测没有事件序号时按「交易号 + 收款地址 + 代币合约」唯一匹配,
// 一张我方单只配一次(指挥官补充)。D01 对单 · D02 出款配对 · 自愈回查三处共用 `matchByTxAddressContract`;
// 接线由 `scripts/e2e-crypto-recon-tron-match.ts` 走真实取数 + 本地桩(桩不带 event_index)钉。

const TX = 'aa'.repeat(32);
const TX2 = 'bb'.repeat(32);
const DEP = 'TDepositAddr';
const DEP2 = 'TDepositAddr2';
const USDT = 'usdt-key';
const FAKE = 'fake-key';

const fk = (p: Partial<NoIndexFactKey> & { valueBaseUnits: bigint }): NoIndexFactKey => ({
  factKey: `${p.txHash ?? TX}:USDT:F:${p.to ?? DEP}:${p.valueBaseUnits}`, txHash: TX, to: DEP, contractKey: USDT, ...p,
});
const order = (p: Partial<OurOrderFact> & { id: string }): OurOrderFact => ({
  status: 'CREDITED', txHash: TX, logIndex: 0, address: DEP, tokenContractKey: USDT, receivedBaseUnits: 5n, belowMinPlaceholder: false, ...p,
});
const chainFact = (p: Partial<ChainTransferFact> & { valueBaseUnits: bigint }): ChainTransferFact => ({
  factKey: `${p.txHash ?? TX}:USDT:F:${p.to ?? DEP}:${p.valueBaseUnits}`, txHash: TX, logIndex: null, from: 'F', to: DEP, ...p,
});

test('observedContractOf(从 IO 层挪进纯层,行为不变):TRON 取 token_info 合约;EVM 清单外取写在 token 里的合约;都没有 → null', () => {
  assert.equal(observedContractOf({ tokenContract: 'TContract', tokenSymbol: 'USDT' }, 'TRON'), 'TContract');
  assert.equal(observedContractOf({ tokenContract: null, tokenSymbol: 'USDT' }, 'TRON'), null);
  const off = `0x${'Ab'.repeat(20)}`;
  assert.equal(observedContractOf({ tokenContract: null, tokenSymbol: off }, 'EVM'), off);
  assert.equal(observedContractOf({ tokenContract: null, tokenSymbol: 'USDC' }, 'EVM'), null);
  assert.equal(observedContractOf({ tokenContract: null, tokenSymbol: off }, 'TRON'), null, 'TRON 不从符号里捞合约');
});

test('无序号匹配:交易号 + 收款地址 + 合约三键都对上且唯一 → unique;不再要求我方单序号为 null', () => {
  const f = fk({ valueBaseUnits: 5n });
  const m = matchByTxAddressContract(f, [f], [order({ id: 'o1', logIndex: 0 })], ourOrderMatchKey);
  assert.equal(m.kind, 'unique');
});

test('无序号匹配:任一键不对 → none(错交易号 / 错地址 / 错合约 / 我方合约取不到都不许配)', () => {
  const f = fk({ valueBaseUnits: 5n });
  for (const o of [order({ id: '错交易号', txHash: TX2 }), order({ id: '错地址', address: DEP2 }), order({ id: '错合约', tokenContractKey: FAKE }), order({ id: '我方合约取不到', tokenContractKey: null })]) {
    assert.equal(matchByTxAddressContract(f, [f], [o], ourOrderMatchKey).kind, 'none', o.id);
  }
  const noContract = fk({ valueBaseUnits: 5n, contractKey: null });
  assert.equal(matchByTxAddressContract(noContract, [noContract], [order({ id: 'o1' })], ourOrderMatchKey).kind, 'none', '观测合约取不到也不猜');
});

test('无序号匹配:同一交易同一地址同一合约两张我方单 → ambiguous(退化键多命中)', () => {
  const f = fk({ valueBaseUnits: 5n });
  const m = matchByTxAddressContract(f, [f], [order({ id: 'o1', logIndex: 0 }), order({ id: 'o2', logIndex: 1, receivedBaseUnits: 7n })], ourOrderMatchKey);
  assert.equal(m.kind, 'ambiguous');
});

test('一张我方单只配一次:两笔观测争一张单 → 金额相等的配上,另一笔 taken(调用方按没配上处理)', () => {
  const a = fk({ valueBaseUnits: 8n });
  const b = fk({ valueBaseUnits: 9n });
  const o = order({ id: 'o1', receivedBaseUnits: 8n });
  assert.equal(matchByTxAddressContract(a, [a, b], [o], ourOrderMatchKey).kind, 'unique');
  const mb = matchByTxAddressContract(b, [a, b], [o], ourOrderMatchKey);
  assert.equal(mb.kind, 'taken');
  // 顺序无关:竞争者集合换个顺序结论一样
  assert.equal(matchByTxAddressContract(b, [b, a], [o], ourOrderMatchKey).kind, 'taken');
});

test('一张我方单只配一次:都不等额时按事实键字典序定一个,另一个 taken —— 两边各自算,结论互补', () => {
  const a = fk({ valueBaseUnits: 3n });
  const b = fk({ valueBaseUnits: 4n });
  const o = order({ id: 'o1', receivedBaseUnits: 99n });
  const ka = matchByTxAddressContract(a, [a, b], [o], ourOrderMatchKey).kind;
  const kb = matchByTxAddressContract(b, [a, b], [o], ourOrderMatchKey).kind;
  assert.deepEqual([ka, kb].sort(), ['taken', 'unique']);
});

test('竞争者只算同一交易、同一地址、同一合约的:打到别的地址 / 别的合约的观测不来抢', () => {
  const a = fk({ valueBaseUnits: 3n });
  const otherAddr = fk({ valueBaseUnits: 5n, to: DEP2 });
  const otherContract = fk({ valueBaseUnits: 5n, contractKey: FAKE });
  const o = order({ id: 'o1', receivedBaseUnits: 5n });
  assert.equal(matchByTxAddressContract(a, [a, otherAddr, otherContract], [o], ourOrderMatchKey).kind, 'unique');
});

test('D01 对单:TRON 观测无序号、我方单序号 0 → 一致;金额不符 → amount_diff;没有单 → ours_missing;两张单 → 退化键多命中', () => {
  const f = chainFact({ valueBaseUnits: 5n });
  const peers = [fk({ valueBaseUnits: 5n })];
  assert.deepEqual(matchObservationAgainstOrders(f, 500n, [order({ id: 'o1', receivedBaseUnits: 5n })], { contractKey: USDT, peers }), { outcome: 'consistent', orderId: 'o1' });
  assert.deepEqual(matchObservationAgainstOrders(f, 500n, [order({ id: 'o1', receivedBaseUnits: 6n })], { contractKey: USDT, peers }), { outcome: 'exception', kind: 'amount_diff', orderId: 'o1' });
  assert.deepEqual(matchObservationAgainstOrders(f, 500n, [], { contractKey: USDT, peers }), { outcome: 'exception', kind: 'ours_missing' });
  assert.deepEqual(
    matchObservationAgainstOrders(f, 500n, [order({ id: 'o1' }), order({ id: 'o2', logIndex: 1 })], { contractKey: USDT, peers }),
    { outcome: 'exception', kind: 'field_diff', orderId: null, detail: '退化键多命中' },
  );
});

test('D01 对单:一张单被同交易同地址同合约的等额观测配走 → 另一笔判 ours_missing(不是退化键多命中)', () => {
  const f9 = chainFact({ valueBaseUnits: 9n });
  const peers = [fk({ valueBaseUnits: 8n }), fk({ valueBaseUnits: 9n })];
  assert.deepEqual(matchObservationAgainstOrders(f9, 900n, [order({ id: 'o1', receivedBaseUnits: 8n })], { contractKey: USDT, peers }), { outcome: 'exception', kind: 'ours_missing' });
});

test('D01 对单:观测带序号(EVM)行为不变 —— 序号对上一致;序号对不上、同交易同地址同合约也不走新键(仍 ours_missing);人工单退化键照旧', () => {
  const f = chainFact({ valueBaseUnits: 5n, logIndex: 5 });
  const none = { contractKey: USDT, peers: [] };
  assert.deepEqual(matchObservationAgainstOrders(f, 500n, [order({ id: 'o1', logIndex: 5, receivedBaseUnits: 5n })], none), { outcome: 'consistent', orderId: 'o1' });
  assert.deepEqual(matchObservationAgainstOrders(f, 500n, [order({ id: 'o1', logIndex: 4, receivedBaseUnits: 5n })], none), { outcome: 'exception', kind: 'ours_missing' });
  assert.deepEqual(matchObservationAgainstOrders(f, 500n, [order({ id: 'o1', logIndex: null, receivedBaseUnits: 5n, tokenContractKey: null })], none), { outcome: 'consistent', orderId: 'o1' });
});

test('D02 出款配对:TRON 无序号观测 ↔ 已确认(序号 0)出款 → 配上;同交易转给别的地址的那笔配不上;带序号(EVM)照旧只认序号', () => {
  const wd = (p: Partial<OurWithdrawalFact>): OurWithdrawalFact => ({ id: 'w1', status: 'CONFIRMED', txHash: TX, logIndex: 0, toAddress: 'payee', tokenContract: USDT, netBaseUnits: 29n, ...p });
  const toPayee = { ...chainFact({ valueBaseUnits: 29n, to: 'payee' }), tokenContractKey: USDT };
  const toOther = { ...chainFact({ valueBaseUnits: 1n, to: 'other' }), tokenContractKey: USDT };
  const r = pairOutflowFactsWithWithdrawals([toPayee, toOther], [wd({})]);
  assert.deepEqual(r.paired.map((p) => [p.fact.to, p.withdrawal.id]), [['payee', 'w1']]);
  assert.deepEqual(r.unmatchedFacts.map((f) => f.to), ['other']);
  assert.equal(r.unmatchedWithdrawals.length, 0);
  const evm = { ...chainFact({ valueBaseUnits: 29n, to: 'payee', logIndex: 1 }), tokenContractKey: USDT };
  const r2 = pairOutflowFactsWithWithdrawals([evm], [wd({})]);
  assert.equal(r2.paired.length, 0, '带序号的观测不走无序号键');
});

test('D02 出款配对:同交易同收款地址同合约两笔转出、一笔提现 → 只配一笔(等额那笔),另一笔进「配不上」', () => {
  const wd: OurWithdrawalFact = { id: 'w1', status: 'CONFIRMED', txHash: TX, logIndex: 0, toAddress: 'payee', tokenContract: USDT, netBaseUnits: 29n };
  const a = { ...chainFact({ valueBaseUnits: 29n, to: 'payee' }), tokenContractKey: USDT };
  const b = { ...chainFact({ valueBaseUnits: 30n, to: 'payee' }), tokenContractKey: USDT };
  const r = pairOutflowFactsWithWithdrawals([b, a], [wd]);
  assert.deepEqual(r.paired.map((p) => p.fact.valueBaseUnits), [29n]);
  assert.deepEqual(r.unmatchedFacts.map((f) => f.valueBaseUnits), [30n]);
});
