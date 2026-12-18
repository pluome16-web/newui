import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ethers } from 'ethers';
import { NETWORK_SPECS } from '../src/lib/networkSpec';
import {
  TOKEN_FREEZE_CAPABILITIES, FREEZE_FN_SELECTOR, BALANCE_OF_SELECTOR, D04_READ_BUDGET,
  freezeCapabilityOf, decodeAbiBool, decodeAbiUint, expectedBalanceForAddress, expectedCutoff, balanceVerdict,
  needsFreezeCheck, tokenFrozenDedupeKey, planScreenRound, windowDayIndex, screenTally, coveragePercent,
  screenUnresolvableReason, isBelowMinTrace, BalanceScreenSpecError, isCountedDeposit, isCountedSweep, countedDepositWhere, countedSweepWhere,
  type ScreenOrderRow, type ScreenSweepRow,
} from '../src/lib/cryptoBalanceScreenSpec';
import { reconRuleOf } from '../src/lib/reconRuleRegistry';
import { kindAppliesToDimension, KIND_REGISTRY } from '../src/lib/reconExceptionSpec';

// 加密地址余额筛查(D04)与代币冻结检查 · 判定纯层单测(T8d,战役「对账优化」,D-517)。
// 期望值逐格写死(不从被测函数反推)。

// ── 能力表与代币清单一一对应 ─────────────────────────────────────────────────────
test('能力表覆盖 networkSpec 代币清单里的每一个币(网络 + 符号 + 合约逐字一致),不多不少', () => {
  const want = Object.values(NETWORK_SPECS).flatMap((s) => s.tokens.map((t) => `${s.network}|${t.symbol}|${t.defaultContract}`)).sort();
  const got = TOKEN_FREEZE_CAPABILITIES.map((c) => `${c.network}|${c.symbol}|${c.contract}`).sort();
  assert.ok(want.length >= 8, `前置断言:代币清单至少 8 个币,实际 ${want.length}`);
  assert.deepEqual(got, want);
});

test('能力表:DAI 与 USDD 登记为「不适用」,其余都有冻结接口', () => {
  const na = TOKEN_FREEZE_CAPABILITIES.filter((c) => c.fn === null).map((c) => `${c.network}:${c.symbol}`).sort();
  assert.deepEqual(na, ['ETHEREUM:DAI', 'TRON:USDD']);
});

test('选择器与函数签名一致(ethers 现算,不信手写)', () => {
  assert.equal(FREEZE_FN_SELECTOR['isBlackListed(address)'], ethers.id('isBlackListed(address)').slice(0, 10));
  assert.equal(FREEZE_FN_SELECTOR['isBlacklisted(address)'], ethers.id('isBlacklisted(address)').slice(0, 10));
  assert.equal(BALANCE_OF_SELECTOR, ethers.id('balanceOf(address)').slice(0, 10));
});

test('freezeCapabilityOf:EVM 合约大小写不敏感;TRON 精确比;不在表里的合约 = unregistered(不许当不适用)', () => {
  assert.deepEqual(freezeCapabilityOf('ETHEREUM', '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', 'EVM'), { kind: 'fn', fn: 'isBlacklisted(address)' });
  assert.deepEqual(freezeCapabilityOf('ETHEREUM', '0xdac17f958d2ee523a2206206994597c13d831ec7', 'EVM'), { kind: 'fn', fn: 'isBlackListed(address)' });
  assert.deepEqual(freezeCapabilityOf('ETHEREUM', '0x6B175474E89094C44Da98b954EedeAC495271d0F', 'EVM'), { kind: 'not_applicable' });
  assert.deepEqual(freezeCapabilityOf('TRON', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', 'TRON'), { kind: 'fn', fn: 'isBlackListed(address)' });
  assert.deepEqual(freezeCapabilityOf('TRON', 'tr7nhqjekqxgtci8q8zy4pl8otszgjlj6t', 'TRON'), { kind: 'unregistered' });
  assert.deepEqual(freezeCapabilityOf('ARBITRUM', '0x0000000000000000000000000000000000000001', 'EVM'), { kind: 'unregistered' });
  // 同一个合约地址换了网络不算
  assert.deepEqual(freezeCapabilityOf('ARBITRUM', '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', 'EVM'), { kind: 'unregistered' });
});

// ── 返回值解码:认不出的一律抛错,不当 0 / 不当未冻结 ─────────────────────────────────
test('decodeAbiBool:只认 32 字节的 0 与 1', () => {
  assert.equal(decodeAbiBool('0x' + '0'.repeat(64)), false);
  assert.equal(decodeAbiBool('0x' + '0'.repeat(63) + '1'), true);
  assert.equal(decodeAbiBool('0'.repeat(63) + '1'), true); // TRON constant_result 不带 0x
  for (const bad of ['', '0x', '0x00', '0x' + '0'.repeat(63) + '2', 'zz'.repeat(32), '0x' + '0'.repeat(66)]) {
    assert.throws(() => decodeAbiBool(bad), BalanceScreenSpecError, `应拒绝「${bad.slice(0, 12)}」`);
  }
});

test('decodeAbiUint:32 字节才认,空结果抛错不当 0', () => {
  assert.equal(decodeAbiUint('0x' + (123456789n).toString(16).padStart(64, '0')), 123456789n);
  assert.throws(() => decodeAbiUint('0x'), BalanceScreenSpecError);
  assert.throws(() => decodeAbiUint(''), BalanceScreenSpecError);
});

// ── 应有余额 ────────────────────────────────────────────────────────────────────
const USDC = '0xUSDC000000000000000000000000000000000001';
const USDT = '0xUSDT000000000000000000000000000000000002';
const T0 = new Date('2026-09-27T00:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const order = (p: Partial<ScreenOrderRow>): ScreenOrderRow => ({ address: '0xa', status: 'CREDITED', tokenContract: USDC, receivedBaseUnits: 0n, createdAt: at(0), metadata: {}, ...p });
const sweep = (p: Partial<ScreenSweepRow>): ScreenSweepRow => ({ fromAddress: '0xa', status: 'VERIFIED', tokenContract: USDC.toLowerCase(), baseUnits: 0n, createdAt: at(0), ...p });

test('应有余额 = 入账 + 低于最小额留痕 − 非 MISMATCH 归集;各币分开算', () => {
  const r = expectedBalanceForAddress({
    family: 'EVM', tokens: [USDC, USDT], cutoff: at(100),
    orders: [
      order({ receivedBaseUnits: 100_000_000n }),
      order({ status: 'FAILED', metadata: { skipped: 'below_min' }, receivedBaseUnits: 500_000n }),
      order({ status: 'FAILED', metadata: {}, receivedBaseUnits: 7n }), // 普通失败单不算
      order({ status: 'CONFIRMING', receivedBaseUnits: 9n }),            // 还没入账不算
      order({ tokenContract: USDT.toLowerCase(), receivedBaseUnits: 3_000_000n }),
    ],
    sweeps: [
      sweep({ baseUnits: 60_000_000n, status: 'VERIFIED' }),
      sweep({ baseUnits: 1_000_000n, status: 'PENDING' }),
      sweep({ baseUnits: 30_000_000n, status: 'MISMATCH' }), // 不扣
    ],
  });
  assert.equal(r.unattributable, 0);
  assert.equal(r.byContract.get(USDC.toLowerCase()), 100_000_000n + 500_000n - 60_000_000n - 1_000_000n);
  assert.equal(r.byContract.get(USDT.toLowerCase()), 3_000_000n);
});

test('应有余额:只算截止时刻之前(含)的单据', () => {
  const r = expectedBalanceForAddress({
    family: 'EVM', tokens: [USDC], cutoff: at(50),
    orders: [order({ receivedBaseUnits: 10n, createdAt: at(50) }), order({ receivedBaseUnits: 1000n, createdAt: at(51) })],
    sweeps: [sweep({ baseUnits: 3n, createdAt: at(49) }), sweep({ baseUnits: 500n, createdAt: at(60) })],
  });
  assert.equal(r.byContract.get(USDC.toLowerCase()), 7n);
});

test('应有余额:缺合约的存量行 —— 一链一币时归给那个币,多币时算不了', () => {
  const one = expectedBalanceForAddress({ family: 'EVM', tokens: [USDC], cutoff: at(10), orders: [order({ tokenContract: null, receivedBaseUnits: 5n })], sweeps: [sweep({ tokenContract: '', baseUnits: 2n })] });
  assert.equal(one.unattributable, 0);
  assert.equal(one.byContract.get(USDC.toLowerCase()), 3n);
  const many = expectedBalanceForAddress({ family: 'EVM', tokens: [USDC, USDT], cutoff: at(10), orders: [order({ tokenContract: null, receivedBaseUnits: 5n })], sweeps: [] });
  assert.equal(many.unattributable, 1);
  const noAmount = expectedBalanceForAddress({ family: 'EVM', tokens: [USDC], cutoff: at(10), orders: [order({ receivedBaseUnits: null })], sweeps: [] });
  assert.equal(noAmount.unattributable, 1);
});

test('应有余额:TRON 合约精确比(大小写不同 = 不同的币)', () => {
  const r = expectedBalanceForAddress({ family: 'TRON', tokens: ['TAbc'], cutoff: at(10), orders: [order({ tokenContract: 'TAbc', receivedBaseUnits: 4n }), order({ tokenContract: 'tabc', receivedBaseUnits: 99n })], sweeps: [] });
  assert.equal(r.byContract.get('TAbc'), 4n);
});

// ── T15:D04 与准调节表共用的两条判据(内存形状 vs 库条件形状逐项一致)─────────────────
// 库条件形状的「解释器」只认本文件给出的那两种形状 —— 形状一变,这里先红,不会让调节表的聚合悄悄换口径。
function matchesDepositWhere(w: ReturnType<typeof countedDepositWhere>, row: { status: string; metadata: unknown }): boolean {
  return w.OR.some((c) => {
    if (c.status !== row.status) return false;
    if (!('metadata' in c)) return true;
    const m = row.metadata;
    return !!m && typeof m === 'object' && !Array.isArray(m) && (m as Record<string, unknown>)[c.metadata.path[0]] === c.metadata.equals;
  });
}
test('T15 共用判据:isCountedDeposit 与 countedDepositWhere 逐项一致(D04 与调节表同一口径)', () => {
  const w = countedDepositWhere();
  const rows = [
    { status: 'CREDITED', metadata: {} }, { status: 'CREDITED', metadata: { skipped: 'below_min' } },
    { status: 'FAILED', metadata: { skipped: 'below_min' } }, { status: 'FAILED', metadata: {} }, { status: 'FAILED', metadata: null },
    { status: 'FAILED', metadata: ['below_min'] }, { status: 'FAILED', metadata: { skipped: 'other' } },
    { status: 'CONFIRMING', metadata: {} }, { status: 'EXPIRED', metadata: { skipped: 'below_min' } }, { status: 'REVERSED', metadata: {} },
  ];
  let counted = 0;
  for (const r of rows) {
    assert.equal(matchesDepositWhere(w, r), isCountedDeposit(r), `两种形状对 ${JSON.stringify(r)} 判法不同`);
    if (isCountedDeposit(r)) counted++;
  }
  assert.equal(counted, 3, '前置:计入的恰是 CREDITED ×2 + 留痕 ×1(真值表不能全真或全假)');
});
test('T15 共用判据:isCountedSweep 与 countedSweepWhere 逐项一致;MISMATCH 不扣', () => {
  const w = countedSweepWhere();
  for (const st of ['PENDING', 'VERIFIED', 'MISMATCH']) {
    assert.equal(st !== w.status.not, isCountedSweep({ status: st }), `两种形状对 ${st} 判法不同`);
  }
  assert.equal(isCountedSweep({ status: 'MISMATCH' }), false);
  assert.equal(isCountedSweep({ status: 'PENDING' }), true);
});
test('T15 抽共用判据后 D04 应有余额逐字不变:与抽出前的字面量写法对同一批单据算出同一个数', () => {
  const orders = [
    order({ receivedBaseUnits: 11n }), order({ status: 'FAILED', metadata: { skipped: 'below_min' }, receivedBaseUnits: 5n }),
    order({ status: 'FAILED', metadata: { skipped: 'x' }, receivedBaseUnits: 700n }), order({ status: 'CONFIRMING', receivedBaseUnits: 900n }),
  ];
  const sweeps = [sweep({ baseUnits: 3n, status: 'PENDING' }), sweep({ baseUnits: 4n, status: 'VERIFIED' }), sweep({ baseUnits: 1000n, status: 'MISMATCH' })];
  // 抽出前的写法(原样抄自 2b60a4bc 的循环体):CREDITED || isBelowMinTrace;status === 'MISMATCH' 跳过。
  let legacy = 0n;
  for (const o of orders) if (o.status === 'CREDITED' || isBelowMinTrace(o)) legacy += o.receivedBaseUnits ?? 0n;
  for (const x of sweeps) if (x.status !== 'MISMATCH') legacy -= x.baseUnits;
  const r = expectedBalanceForAddress({ family: 'EVM', tokens: [USDC], cutoff: at(10), orders, sweeps });
  assert.equal(r.byContract.get(USDC.toLowerCase()), legacy);
  assert.equal(legacy, 11n + 5n - 3n - 4n);
});

test('isBelowMinTrace 只认 FAILED + metadata.skipped = below_min', () => {
  assert.equal(isBelowMinTrace({ status: 'FAILED', metadata: { skipped: 'below_min' } }), true);
  assert.equal(isBelowMinTrace({ status: 'CREDITED', metadata: { skipped: 'below_min' } }), false);
  assert.equal(isBelowMinTrace({ status: 'FAILED', metadata: null }), false);
  assert.equal(isBelowMinTrace({ status: 'FAILED', metadata: ['below_min'] }), false);
});

test('截止时刻 = 读取时点 − 缓冲;缓冲从规则登记表读(10 分钟)', () => {
  assert.equal(reconRuleOf('D04').candidateWindowMs, 10 * 60_000);
  assert.equal(expectedCutoff(at(30).getTime(), reconRuleOf('D04').candidateWindowMs).getTime(), at(20).getTime());
});

test('余额判定:相等一致;差 1 个原始单位就是覆盖存疑,diff 有符号', () => {
  assert.deepEqual(balanceVerdict(40n, 40n), { outcome: 'consistent' });
  assert.deepEqual(balanceVerdict(41n, 40n), { outcome: 'coverage_doubt', diff: 1n });
  assert.deepEqual(balanceVerdict(39n, 40n), { outcome: 'coverage_doubt', diff: -1n });
});

test('冻结检查范围:充值地址余额 > 0 才查;国库一律查', () => {
  assert.equal(needsFreezeCheck('deposit', 0n), false);
  assert.equal(needsFreezeCheck('deposit', null), false);
  assert.equal(needsFreezeCheck('deposit', 1n), true);
  assert.equal(needsFreezeCheck('treasury', null), true);
});

test('token_frozen 登记在 D04、严重、不可自愈;dedupeKey 按网络 + 归一地址 + 归一合约', () => {
  assert.equal(kindAppliesToDimension('token_frozen', 'D04'), true);
  assert.equal(KIND_REGISTRY.token_frozen.severity, 'CRITICAL');
  assert.equal(KIND_REGISTRY.token_frozen.selfHealable, false);
  assert.equal(tokenFrozenDedupeKey('ETHEREUM', '0xABC', '0xDEF', 'EVM'), 'D04:token_frozen:ETHEREUM:0xabc:0xdef');
  assert.equal(tokenFrozenDedupeKey('TRON', 'TAbC', 'TXyz', 'TRON'), 'D04:token_frozen:TRON:TAbC:TXyz');
});

// ── 预算与轮转 ─────────────────────────────────────────────────────────────────
test('预算够:全读,不跳', () => {
  const p = planScreenRound({ depositAddresses: ['0xc', '0xa', '0xb'], family: 'EVM', tokenCount: 1, freezeTokenCount: 1, treasuryCount: 0, budget: 100, windowDate: '2026-09-27' });
  assert.deepEqual(p.selected, ['0xa', '0xb', '0xc']);
  assert.equal(p.skipped, 0);
});

test('预算不够:按最坏成本预留后切片,相邻两天接续读、⌈N/B⌉ 天读完一遍', () => {
  const addrs = ['0x01', '0x02', '0x03', '0x04', '0x05'];
  // EVM 预留 1(取块号)+ 国库 1 × 冻结币 1 × 2 = 3;每地址最坏 1 + 1 = 2;预算 7 → 容量 ⌊(7−3)/2⌋ = 2
  const plan = (d: string) => planScreenRound({ depositAddresses: addrs, family: 'EVM', tokenCount: 1, freezeTokenCount: 1, treasuryCount: 1, budget: 7, windowDate: d });
  const day0 = windowDayIndex('2026-09-27');
  const p1 = plan('2026-09-27');
  const p2 = plan('2026-09-28');
  const p3 = plan('2026-09-29');
  assert.equal(p1.addressCapacity, 2);
  assert.equal(p1.skipped, 3);
  assert.equal(p1.startIndex, (day0 * 2) % 5);
  assert.equal(p2.startIndex, ((day0 + 1) * 2) % 5, '第二天从第一天的末尾接上');
  assert.equal(p3.startIndex, ((day0 + 2) * 2) % 5);
  assert.notDeepEqual(p1.selected, p2.selected, '预算不够时相邻两天读的不是同一批');
  assert.deepEqual(new Set([...p1.selected, ...p2.selected, ...p3.selected]), new Set(addrs), '⌈5/2⌉ = 3 天读完一遍');
  // 同一窗口重算 = 同一段(重跑 / 熔断放行可复现)
  assert.deepEqual(plan('2026-09-27').selected, p1.selected);
});

test('预算连预留都不够:一个充值地址都不读,全部记跳过', () => {
  const p = planScreenRound({ depositAddresses: ['0x1', '0x2'], family: 'TRON', tokenCount: 2, freezeTokenCount: 1, treasuryCount: 5, budget: 10, windowDate: '2026-09-27' });
  assert.equal(p.addressCapacity, 0);
  assert.deepEqual(p.selected, []);
  assert.equal(p.skipped, 2);
});

test('EVM 地址大小写不同算同一个(去重)', () => {
  const p = planScreenRound({ depositAddresses: ['0xAB', '0xab'], family: 'EVM', tokenCount: 1, freezeTokenCount: 0, treasuryCount: 0, budget: 100, windowDate: '2026-09-27' });
  assert.equal(p.selected.length, 1);
});

test('预算常量独立登记、两族分开', () => {
  assert.equal(D04_READ_BUDGET.EVM, 20_000);
  assert.equal(D04_READ_BUDGET.TRON, 1_500);
});

// ── 本轮结论 ─────────────────────────────────────────────────────────────────────
test('四数:一致 = 余额一致 + 未冻结;不一致 = 冻结;待处理 = 覆盖存疑;核不了单列;不适用不计', () => {
  const t = screenTally({ balanceConsistent: 3, coverageDoubt: 2, freezeClear: 4, frozen: 1, unresolvable: 5, notApplicable: 7 });
  assert.deepEqual(t, { consistentCount: 7, mismatchCount: 1, pendingCount: 2, unresolvableCount: 5, expectedCount: 15, scannedCount: 10 });
  assert.equal(coveragePercent(10, 15), 66);
  assert.equal(coveragePercent(0, 0), 100);
  assert.equal(screenUnresolvableReason(t, ['取余额失败 5 项']), '核不了(覆盖 66%):取余额失败 5 项');
  assert.equal(screenUnresolvableReason(screenTally({ balanceConsistent: 1, coverageDoubt: 0, freezeClear: 0, frozen: 0, unresolvable: 0, notApplicable: 0 }), []), null);
});
