import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ethers } from 'ethers';
import { tronToHex20, matchTronTransfer, tronTransfersOfLogs, type TronTransferLog } from '../src/lib/tronRead';
import {
  tronDepositExternalId, receiptIndexOf, allocateTronTx, tronTransferVerdict, knownRowsVerdict, corruptionOf,
  type TronTxOrderFact,
} from '../src/lib/tronDepositSpec';

// T8i(战役「对账优化」):TRON 同一交易多笔转账按回执下标逐笔入账的纯判定 + 回执解析与出款确认共用一份。

function tronAddr(seed: number): string {
  const payload = Buffer.concat([Buffer.from([0x41]), Buffer.from(crypto.createHash('sha256').update(`seed-${seed}`).digest().subarray(0, 20))]);
  const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest();
  return ethers.encodeBase58(Buffer.concat([payload, sha(sha(payload)).subarray(0, 4)]));
}
const USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const OTHER = tronAddr(99);
const A = tronAddr(1);
const B = tronAddr(2);
const TX = 'ab'.repeat(32);
const TRANSFER = ethers.id('Transfer(address,address,uint256)').replace(/^0x/, '');
const log = (contract: string, to: string, amount: bigint, from = tronAddr(50)): TronTransferLog => ({
  address: tronToHex20(contract)!,
  topics: [TRANSFER, tronToHex20(from)!.padStart(64, '0'), tronToHex20(to)!.padStart(64, '0')],
  data: amount.toString(16).padStart(64, '0'),
});
const order = (p: Partial<TronTxOrderFact> & { id: string }): TronTxOrderFact => ({
  externalId: null, status: 'CREDITED', address: A, tokenContract: USDT, receivedBaseUnits: 5_000_000n,
  skippedBelowMin: false, journalMismatch: false, ...p,
});

// ── 键 ──────────────────────────────────────────────────────────────────────
test('新键 交易号#下标,与旧的 交易号:数字 格式不同;下标只从新键里读得出', () => {
  assert.equal(tronDepositExternalId(TX, 3), `${TX}#3`);
  assert.notEqual(tronDepositExternalId(TX, 0), `${TX}:0`, '新旧键相同 → 旧单占着 :0 会挡住真实下标为 0 的那笔');
  assert.equal(receiptIndexOf(`${TX}#3`, TX), 3);
  assert.equal(receiptIndexOf(`${TX.toUpperCase()}#0`, TX), 0, '交易号大小写不同也算本交易');
  assert.equal(receiptIndexOf(`${TX}:0`, TX), null, '旧键不许被认成新键');
  assert.equal(receiptIndexOf(`${'cd'.repeat(32)}#0`, TX), null, '别的交易的新键不算');
  assert.equal(receiptIndexOf(`${TX}#x`, TX), null);
  assert.equal(receiptIndexOf(null, TX), null);
});

// ── 回执解析:与出款确认共用一份,出款确认行为不变 ────────────────────────────
/** 改前 `matchTronTransfer` 的原样副本(a4dc1930 `src/lib/tronRead.ts:77-94`)—— 用来断言抽纯函数之后行为不变。 */
function matchBefore(logs: TronTransferLog[], args: { tokenContract: string; toAddress: string; minBaseUnits: bigint }) {
  const hex20 = (s: string) => { const h = (s || '').toLowerCase().replace(/^0x/, ''); return h.length >= 40 ? h.slice(-40) : h.padStart(40, '0'); };
  const wantContract = tronToHex20(args.tokenContract) ?? hex20(args.tokenContract);
  const wantTo = tronToHex20(args.toAddress);
  if (!wantTo) return null;
  for (let i = 0; i < logs.length; i++) {
    const l = logs[i];
    const topics = l.topics ?? [];
    if (hex20(l.address ?? '') !== wantContract) continue;
    if ((topics[0] ?? '').toLowerCase().replace(/^0x/, '') !== TRANSFER) continue;
    if (hex20(topics[2] ?? '') !== wantTo) continue;
    const value = BigInt('0x' + (((l.data ?? '0') || '0').replace(/^0x/, '') || '0'));
    if (value >= args.minBaseUnits) return { logIndex: i, valueBaseUnits: value };
  }
  return null;
}

test('出款确认行为不变:matchTronTransfer 抽出共用解析后,与改前逐字副本在同一批回执上结果相同', () => {
  const approval = { address: tronToHex20(USDT)!, topics: [ethers.id('Approval(address,address,uint256)').replace(/^0x/, ''), '0'.repeat(64), tronToHex20(A)!.padStart(64, '0')], data: 'ff' };
  const fixtures: TronTransferLog[][] = [
    [],
    [log(USDT, B, 5_000_000n), log(USDT, A, 10_000_000n)],
    [log(USDT, A, 9_999_999n), log(USDT, A, 10_000_000n), log(USDT, A, 20_000_000n)],
    [log(OTHER, A, 50_000_000n), approval, log(USDT, A, 10_000_000n)],
    [{ ...log(USDT, A, 10_000_000n), data: '0x' + (10_000_000n).toString(16) }],
    [{ ...log(USDT, A, 0n), data: '' }],
    [{ ...log(USDT, A, 10_000_000n), address: '41' + tronToHex20(USDT)! }],
  ];
  const wants = [
    { tokenContract: USDT, toAddress: A, minBaseUnits: 10_000_000n },
    { tokenContract: USDT, toAddress: A, minBaseUnits: 0n },
    { tokenContract: USDT, toAddress: B, minBaseUnits: 1n },
    { tokenContract: OTHER, toAddress: A, minBaseUnits: 1n },
    { tokenContract: USDT, toAddress: 'not-an-address', minBaseUnits: 1n },
  ];
  for (const [fi, logs] of fixtures.entries()) {
    for (const w of wants) {
      assert.deepEqual(matchTronTransfer(logs, w), matchBefore(logs, w), `回执 #${fi} · 查 ${w.toAddress.slice(0, 6)} ≥ ${w.minBaseUnits}`);
    }
  }
});

test('tronTransfersOfLogs:只认 Transfer、下标 = 回执 log 数组下标、地址合约一律 20 字节 hex', () => {
  const approval = { address: tronToHex20(USDT)!, topics: ['00'.repeat(32), '0'.repeat(64), tronToHex20(A)!.padStart(64, '0')], data: '01' };
  const ts = tronTransfersOfLogs([log(USDT, A, 5n), approval, log(OTHER, B, 7n)]);
  assert.deepEqual(ts.map((t) => [t.logIndex, t.to, t.token, t.baseUnits]), [
    [0, tronToHex20(A), tronToHex20(USDT), 5n],
    [2, tronToHex20(B), tronToHex20(OTHER), 7n],
  ]);
  assert.throws(() => tronTransfersOfLogs([{ ...log(USDT, A, 1n), data: 'zz' }]), '金额不是 hex 时必须抛(调用方当「回执读不了」),不许猜成 0');
});

test('出款确认与充值入账是同一份解析:readTronTx / matchTronTransfer / 回执读取都经 tronTransfersOfLogs,文件里没有第二个循环', () => {
  const src = readFileSync('src/lib/tronRead.ts', 'utf8');
  assert.equal((src.match(/TRANSFER_TOPIC\.replace/g) ?? []).length, 1, 'Transfer topic 比对出现不止一处 —— 回执解析又长出了第二份');
  assert.match(src, /const transfers = tronTransfersOfLogs\(/, 'readTronTx 没走共用解析');
  assert.match(src, /for \(const t of tronTransfersOfLogs\(logs\)\)/, 'matchTronTransfer 没走共用解析');
  assert.match(src, /transfers: tronTransfersOfLogs\(info\.log \?\? \[\]\)/, '充值回执读取没走共用解析');
  const read = src.slice(src.indexOf('export async function readTronReceiptTransfers'));
  assert.doesNotMatch(read, /getnowblock/, '入账的回执读取多打了链头 —— 每笔充值多吃一次限额');
});

// ── 按件数分摊 ────────────────────────────────────────────────────────────────
const tA5 = { logIndex: 0, from: 'f', to: tronToHex20(A)!, token: tronToHex20(USDT)!, baseUnits: 5_000_000n };
const tA5b = { ...tA5, logIndex: 1 };
const tB7 = { ...tA5, logIndex: 2, to: tronToHex20(B)!, baseUnits: 7_000_000n };

test('没有任何单:每一笔都是 free', () => {
  const a = allocateTronTx(TX, [tA5, tB7], [], { failedOffsets: false });
  assert.equal(a.blocked, null);
  assert.equal(tronTransferVerdict(a, 0), 'free');
  assert.equal(tronTransferVerdict(a, 2), 'free');
});

test('新键单精确认领自己那一笔;另一笔不受影响', () => {
  const a = allocateTronTx(TX, [tA5, tB7], [order({ id: 'o1', externalId: `${TX}#0` })], { failedOffsets: false });
  assert.equal(tronTransferVerdict(a, 0), 'claimed');
  assert.equal(tronTransferVerdict(a, 2), 'free', '同一交易打到 B 的那笔被当成已入账 —— 就是本卡修的缺陷');
});

test('旧键已入账单按「同地址同合约同金额」抵掉回执里下标最小的同形转账,其余入账(同地址同金额两笔只抵一笔)', () => {
  const legacy = order({ id: 'old', externalId: `${TX}:0` });
  const a = allocateTronTx(TX, [tA5, tA5b, tB7], [legacy], { failedOffsets: false });
  assert.equal(tronTransferVerdict(a, 0), 'offset');
  assert.equal(tronTransferVerdict(a, 1), 'free', '历史上被吞的第二笔要能补入账(口径 3)');
  assert.equal(tronTransferVerdict(a, 2), 'free');
});

test('人工补记填错下标(旧键 :7)同样按形状抵掉;已冲正的旧单也抵', () => {
  const a = allocateTronTx(TX, [tA5, tB7], [order({ id: 'm', externalId: `${TX}:7` }), order({ id: 'r', externalId: `${TX}:1`, status: 'REVERSED', address: B, receivedBaseUnits: 7_000_000n })], { failedOffsets: false });
  assert.equal(tronTransferVerdict(a, 0), 'offset');
  assert.equal(tronTransferVerdict(a, 2), 'offset');
});

test('认领一笔没被抵掉的转账,不改变其余转账的抵扣结论(并发 / 逐笔入账稳定)', () => {
  const legacy = order({ id: 'old', externalId: `${TX}:0` });
  const before = allocateTronTx(TX, [tA5, tA5b], [legacy], { failedOffsets: false });
  const after = allocateTronTx(TX, [tA5, tA5b], [legacy, order({ id: 'new', externalId: `${TX}#1` })], { failedOffsets: false });
  assert.equal(tronTransferVerdict(before, 0), 'offset');
  assert.equal(tronTransferVerdict(after, 0), 'offset', '补入账之后,旧单抵的那一笔变成 free → 双入账');
  assert.equal(tronTransferVerdict(after, 1), 'claimed');
});

test('旧键已入账单在回执里找不到同形转账 → 整笔拦下(人工补记金额 / 地址填错,不许猜)', () => {
  const a = allocateTronTx(TX, [tA5, tB7], [order({ id: 'bad', externalId: `${TX}:0`, receivedBaseUnits: 6_000_000n })], { failedOffsets: false });
  assert.deepEqual(a.blocked, { kind: 'legacy_unmatched', orderId: 'bad' });
  assert.equal(tronTransferVerdict(a, 2), 'blocked');
});

test('被串过的旧单(已入账却留着 below_min / 分录玩家对不上)→ 整笔拦下,哪怕形状对得上', () => {
  const cor = order({ id: 'c', externalId: `${TX}:0`, skippedBelowMin: true });
  assert.equal(corruptionOf(cor, TX), 'corrupted_below_min');
  assert.deepEqual(allocateTronTx(TX, [tA5, tB7], [cor], { failedOffsets: false }).blocked, { kind: 'corrupted_below_min', orderId: 'c' });
  const jm = order({ id: 'j', externalId: `${TX}:0`, journalMismatch: true });
  assert.deepEqual(allocateTronTx(TX, [tA5, tB7], [jm], { failedOffsets: false }).blocked, { kind: 'journal_user_mismatch', orderId: 'j' });
  assert.equal(corruptionOf(order({ id: 'f', status: 'FAILED', skippedBelowMin: true }), TX), null, '正常的失败留痕单不是串单');
});

test('新键单与它下标对应的转账形状对不上 → 整笔拦下(口径 8 在新键下的那一半)', () => {
  const a = allocateTronTx(TX, [tA5, tB7], [order({ id: 'k', externalId: `${TX}#2`, status: 'FAILED' })], { failedOffsets: false });
  assert.deepEqual(a.blocked, { kind: 'receipt_key_mismatch', orderId: 'k' });
});

test('旧键失败留痕单:只在留痕那一步抵(不重复留痕),入账那一步不抵(最低额调低后能按新键入账)', () => {
  const failed = order({ id: 'f', externalId: `${TX}:0`, status: 'FAILED', skippedBelowMin: true });
  assert.equal(tronTransferVerdict(allocateTronTx(TX, [tA5], [failed], { failedOffsets: true }), 0), 'offset');
  assert.equal(tronTransferVerdict(allocateTronTx(TX, [tA5], [failed], { failedOffsets: false }), 0), 'free');
});

test('旧单没存合约:合约一维不比(与原防重组闸同口径)', () => {
  const a = allocateTronTx(TX, [tA5], [order({ id: 'n', externalId: `${TX}:0`, tokenContract: null })], { failedOffsets: false });
  assert.equal(tronTransferVerdict(a, 0), 'offset');
});

// ── 已有着落的行不再拉回执 ───────────────────────────────────────────────────
test('knownRowsVerdict:按金额计件;新键与旧键的已入账单算着落,失败单(新旧键都一样)与串单不算', () => {
  const kn = (p: { externalId: string; status: string; v: bigint; below?: boolean }) =>
    ({ externalId: p.externalId, status: p.status, receivedBaseUnits: p.v, skippedBelowMin: !!p.below });
  assert.deepEqual(knownRowsVerdict(TX, [5n, 5n], [kn({ externalId: `${TX}#0`, status: 'CREDITED', v: 5n }), kn({ externalId: `${TX}#1`, status: 'CREDITED', v: 5n })]), ['already_credited', 'already_credited']);
  assert.equal(knownRowsVerdict(TX, [5n, 5n], [kn({ externalId: `${TX}:0`, status: 'CREDITED', v: 5n })]), null, '两行只一张单 —— 被吞的第二笔要拉回执');
  assert.equal(knownRowsVerdict(TX, [1n], [kn({ externalId: `${TX}#0`, status: 'FAILED', v: 1n, below: true })]), null, '新键失败单算着落 → 最低额调低后重扫直接跳过,永远补不进来(r2 返修)');
  assert.equal(knownRowsVerdict(TX, [1n], [kn({ externalId: `${TX}:0`, status: 'FAILED', v: 1n, below: true })]), null, '旧键失败单算着落 → 最低额调低后永远补不进来');
  assert.equal(knownRowsVerdict(TX, [5n], [kn({ externalId: `${TX}:0`, status: 'CREDITED', v: 5n, below: true })]), null, '串单算着落 → 这个地址重扫时拦截与告警都不会发生');
  assert.equal(knownRowsVerdict(TX, [5n], [kn({ externalId: `${TX}#0`, status: 'CREDITED', v: 6n })]), null, '金额对不上不算着落');
});

test('r2 返修:新键失败留痕单不算着落;它被同一笔钱改成已入账后也不算串单(新键已入账算着落,不再拉回执)', () => {
  const kn = (p: { externalId: string; status: string; v: bigint; below?: boolean }) =>
    ({ externalId: p.externalId, status: p.status, receivedBaseUnits: p.v, skippedBelowMin: !!p.below });
  // 新键失败留痕单:两行里只有一行有已入账单 → 仍要拉回执(失败那笔交给入账函数按当前最低额判)
  assert.equal(knownRowsVerdict(TX, [5n, 1n], [kn({ externalId: `${TX}#0`, status: 'CREDITED', v: 5n }), kn({ externalId: `${TX}#1`, status: 'FAILED', v: 1n, below: true })]), null);
  // 最低额调低后被同一笔钱改成已入账:metadata 上的失败标记还在 —— 新键下算着落
  assert.deepEqual(knownRowsVerdict(TX, [1n], [kn({ externalId: `${TX}#0`, status: 'CREDITED', v: 1n, below: true })]), ['already_credited']);
  const upgraded = order({ id: 'u', externalId: `${TX}#0`, status: 'CREDITED', skippedBelowMin: true });
  assert.equal(corruptionOf(upgraded, TX), null, '新键已入账单留着失败标记是正常升级,不是串单');
  const a = allocateTronTx(TX, [tA5, tB7], [upgraded], { failedOffsets: false });
  assert.equal(a.blocked, null, '同交易里别的转账不许因此被整笔拦下');
  assert.equal(tronTransferVerdict(a, 0), 'claimed');
  assert.equal(tronTransferVerdict(a, 2), 'free');
  assert.equal(corruptionOf(order({ id: 'j', externalId: `${TX}#0`, status: 'CREDITED', journalMismatch: true }), TX), 'journal_user_mismatch', '分录玩家对不上那一条新键照样认');
});

// ── 接线(文本锚点,判的是代码不是注释)────────────────────────────────────────
const code = (f: string) => readFileSync(f, 'utf8').split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');

test('接线:扫链与重扫都经 intakeTronRows 按回执入账,不再读 event_index、不再拼 交易号:0', () => {
  for (const f of ['src/integrations/chainWatcher.ts', 'src/lib/depositRescan.ts']) {
    const src = code(f);
    assert.match(src, /await intakeTronRows\(\{/, `${f} 的 TRON 路径没走共用的回执入账`);
    assert.doesNotMatch(src, /event_index/, `${f} 又在读 TronGrid 的 event_index —— 真实响应里没有这个键,读它 = 永远 0`);
  }
  const intake = code('src/lib/tronDepositIntake.ts');
  assert.match(intake, /tronReceipt: \{ transfers: receipt\.transfers \}/, '回执入账没把回执交给入账函数 —— 按件数抵扣与串单拦截都不会发生');
  assert.match(intake, /await tronThrottle\(\);\s*const read = await readTronReceiptTransfers\(/, '拉回执没先过 tronThrottle');
  assert.doesNotMatch(intake, /logIndex: 0\b/, '回执拉不到时退回了 交易号:0');
});

test('接线:入账函数按回执模式换键、取与人工补记同一把交易号锁、按件数抵扣,EVM 仍走原防重组闸', () => {
  const dep = code('src/lib/deposits.ts');
  const body = dep.slice(dep.indexOf('export async function creditCryptoTransfer('), dep.indexOf('async function noteIfDuplicateArrival('));
  assert.match(body, /const externalId = receipt \? tronDepositExternalId\(args\.txHash, args\.logIndex\) : `\$\{args\.txHash\}:\$\{args\.logIndex\}`;/);
  const lock = 'pg_advisory_xact_lock(hashtextextended(${`manual-deposit-txhash:${';
  assert.ok(body.includes(lock), '回执入账没取「按交易号」的 advisory 锁');
  assert.ok(code('src/lib/manualDepositRun.ts').includes(lock), '人工补记那一把锁的键格式变了 —— 两边不再互斥,新键与旧键并发会双入账');
  assert.ok(body.indexOf(lock) < body.indexOf('let existing = await tx.depositOrder.findUnique'), '锁取晚了:先读后锁等于没锁');
  assert.match(body, /if \(v === 'offset'\) return null;/, '按件数抵扣没接上');
  assert.match(body, /if \(!existing && !receipt\) \{/, '原防重组闸的适用范围变了(EVM 必须照旧走它,TRON 回执模式必须不走)');
  assert.match(body, /existing\?\.status === 'FAILED' && \(existing\.address !== args\.toAddress/, '失败留痕单不覆写的判定没了(口径 8)');
});
