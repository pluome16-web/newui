import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  evidenceScanPlan, evidenceScanCapacity, scanPlanReasonSuffix, splitDailyAndRotation,
  type ScanPlanAddress, type EvidenceScanPlanInput,
} from '../src/lib/chainEvidenceSpec';

/**
 * 链上独立取数 · 超预算时的选址(T7c,D-539 · D-555)纯层单测。
 * 两种模式 · 优先级截断 · 可复现(同输入同输出、按截点取事实)· TRON 不转小写 · EVM 大小写归一去重。
 */

const CUTOFF = new Date('2026-03-02T02:00:00.000Z');
const OLD = new Date('2026-01-01T00:00:00.000Z');
const BEFORE = new Date('2026-02-20T00:00:00.000Z');
const AFTER = new Date('2026-03-05T00:00:00.000Z');
/** 今天轮到第 3 组。 */
const DAY3 = 3;

const addrs = (n: number, prefix = 'A'): ScanPlanAddress[] =>
  Array.from({ length: n }, (_, i) => ({ address: `${prefix}${i}`, derivationIndex: i, createdAt: OLD }));
const identity = (a: string) => a;
const lower = (a: string) => a.toLowerCase();

/** 主夹具(与 E2E ① 同形):金库 T · idx0–5 入过账 · idx6 当天有动账 · idx7/8 从没入过账。今天第 3 组。 */
function base(overrides: Partial<EvidenceScanPlanInput> = {}): EvidenceScanPlanInput {
  const a = addrs(9);
  return {
    addresses: a,
    treasury: ['T'],
    creditedFirstAt: new Map(a.slice(0, 6).map((x) => [x.address, BEFORE])),
    activeInWindow: ['A6'],
    dayIndex: DAY3,
    capacity: 3,
    cutoff: CUTOFF,
    keyOf: identity,
    ...overrides,
  };
}

// ── 容量换算只写一处 ─────────────────────────────────────────────────────────
test('一轮容量:TRON 按每地址每代币 1 次、EVM 按每地址收付 2 次', () => {
  assert.equal(evidenceScanCapacity('TRON', 400, 1), 400);
  assert.equal(evidenceScanCapacity('TRON', 400, 3), 133);
  assert.equal(evidenceScanCapacity('TRON', 400, 0), 400); // 代币清单为空不除零
  assert.equal(evidenceScanCapacity('EVM', 400, 5), 200); // 与代币数无关
  assert.equal(evidenceScanCapacity('EVM', 1, 1), 0);
});

// ── 装得下:与改前逐字相同 ───────────────────────────────────────────────────
test('装得下:计划 = 改前的全集(同一算法、同一顺序),模式 FULL,无分档计数', () => {
  const input = base({ capacity: 400 });
  const plan = evidenceScanPlan(input);
  const always = new Set(['T', ...input.creditedFirstAt.keys()]);
  const { required, rotationDueToday } = splitDailyAndRotation(input.addresses, always, DAY3);
  const legacy = [...new Set([...required, ...rotationDueToday, 'T'])];
  assert.equal(plan.mode, 'FULL');
  assert.deepEqual(plan.toScan, legacy); // 顺序也相同
  assert.deepEqual(plan.toScan, ['A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'T']);
  assert.equal(plan.planned, 7);
  assert.equal(plan.fullSet, 7);
  assert.equal(plan.truncated, 0);
  assert.equal(plan.counts, null);
});

test('装得下的边界:全集恰好等于容量仍是 FULL;少 1 就切到选址', () => {
  assert.equal(evidenceScanPlan(base({ capacity: 7 })).mode, 'FULL');
  assert.equal(evidenceScanPlan(base({ capacity: 6 })).mode, 'SELECTED');
});

test('装得下模式用「此刻」入过账的全集(与改前一致):截点之后才入账的也算必扫', () => {
  const a = addrs(2);
  const plan = evidenceScanPlan({
    addresses: a, treasury: [], creditedFirstAt: new Map([['A1', AFTER]]), activeInWindow: [],
    dayIndex: 0, capacity: 400, cutoff: CUTOFF, keyOf: identity,
  });
  assert.deepEqual(plan.toScan, ['A1', 'A0']); // A1 必扫;A0 今天轮到第 0 组
});

// ── 装不下:选址 ─────────────────────────────────────────────────────────────
test('装不下:计划 = 金库 + 当天动账 + 入过账里今天那组,应扫 = 计划大小', () => {
  const plan = evidenceScanPlan(base());
  assert.equal(plan.mode, 'SELECTED');
  assert.deepEqual(plan.toScan, ['T', 'A6', 'A3']);
  assert.equal(plan.planned, 3);
  assert.equal(plan.fullSet, 7);
  assert.equal(plan.truncated, 0);
  assert.deepEqual(plan.counts, { treasury: 1, active: 1, creditedRotation: 1, neverCreditedRotation: 0 });
});

test('装不下:从没入过账、今天那组的地址排在入过账那档之后', () => {
  const a = addrs(11); // idx 3、10 都在第 3 组
  const plan = evidenceScanPlan({
    addresses: a, treasury: ['T'], creditedFirstAt: new Map([['A3', BEFORE], ['A0', BEFORE], ['A1', BEFORE]]),
    activeInWindow: [], dayIndex: DAY3, capacity: 3, cutoff: CUTOFF, keyOf: identity,
  });
  assert.equal(plan.mode, 'SELECTED');
  assert.deepEqual(plan.toScan, ['T', 'A3', 'A10']);
  assert.deepEqual(plan.counts, { treasury: 1, active: 0, creditedRotation: 1, neverCreditedRotation: 1 });
});

// ── 优先级截断 ───────────────────────────────────────────────────────────────
test('优先级截断:容量 1 → 只剩金库;容量 2 → 金库 + 当天动账;被截掉的计入应扫', () => {
  const p1 = evidenceScanPlan(base({ capacity: 1 }));
  assert.deepEqual(p1.toScan, ['T']);
  assert.equal(p1.planned, 3);
  assert.equal(p1.truncated, 2);
  const p2 = evidenceScanPlan(base({ capacity: 2 }));
  assert.deepEqual(p2.toScan, ['T', 'A6']);
  assert.equal(p2.truncated, 1);
});

test('优先级截断:入过账那档先于从没入过账那档保留(不按 derivationIndex 混排)', () => {
  const a = addrs(18); // 第 3 组:idx 3 / 10 / 17
  const plan = evidenceScanPlan({
    addresses: a, treasury: [], creditedFirstAt: new Map([['A17', BEFORE], ['A0', BEFORE], ['A1', BEFORE], ['A2', BEFORE]]),
    activeInWindow: [], dayIndex: DAY3, capacity: 1, cutoff: CUTOFF, keyOf: identity,
  });
  assert.deepEqual(plan.toScan, ['A17']); // idx 更大,但它入过账
  assert.equal(plan.planned, 3);
});

test('容量 0:一个都不扫,全部计入应扫未扫', () => {
  const plan = evidenceScanPlan(base({ capacity: 0 }));
  assert.deepEqual(plan.toScan, []);
  assert.equal(plan.planned, 3);
  assert.equal(plan.truncated, 3);
});

// ── 可复现 ───────────────────────────────────────────────────────────────────
test('可复现:同一份输入两次调用,结果逐字相同(输入顺序打乱也一样)', () => {
  const a = base();
  const b = base({ addresses: [...base().addresses].reverse() });
  assert.deepEqual(evidenceScanPlan(a), evidenceScanPlan(a));
  assert.deepEqual(evidenceScanPlan(a), evidenceScanPlan(b));
});

test('可复现:截点之后才首次入账的地址,选址时仍按从没入过账算(计划不因复核时刻变)', () => {
  const a = addrs(18);
  const credited = new Map<string, Date>([['A3', BEFORE], ['A0', BEFORE], ['A1', BEFORE], ['A2', BEFORE]]);
  const input: EvidenceScanPlanInput = { addresses: a, treasury: ['T'], creditedFirstAt: credited, activeInWindow: [], dayIndex: DAY3, capacity: 3, cutoff: CUTOFF, keyOf: identity };
  const scheduled = evidenceScanPlan(input);
  const recheck = evidenceScanPlan({ ...input, creditedFirstAt: new Map([...credited, ['A17', AFTER]]) }); // T+1 时 A17 已入账,但在截点之后
  assert.deepEqual(scheduled.toScan, ['T', 'A3', 'A10']);
  assert.deepEqual(recheck, scheduled);
  // 对照:若 A17 真是截点前入账,它会升档、挤掉 A10(证明上面那条断言是承重的)
  const counter = evidenceScanPlan({ ...input, creditedFirstAt: new Map([...credited, ['A17', BEFORE]]) });
  assert.deepEqual(counter.toScan, ['T', 'A3', 'A17']);
});

test('可复现:截点之后才建档的地址不进选址计划', () => {
  const a = [...addrs(10), { address: 'A10', derivationIndex: 10, createdAt: AFTER }];
  const plan = evidenceScanPlan({ addresses: a, treasury: ['T'], creditedFirstAt: new Map([['A0', BEFORE], ['A1', BEFORE], ['A2', BEFORE]]), activeInWindow: [], dayIndex: DAY3, capacity: 3, cutoff: CUTOFF, keyOf: identity });
  assert.equal(plan.mode, 'SELECTED');
  assert.deepEqual(plan.toScan, ['T', 'A3']);
});

// ── 当天动账只认本族已建档的地址 ─────────────────────────────────────────────
test('当天动账:不在本族充值地址里的地址(别的租户 / 别的族 / 不认识的)不进计划', () => {
  const plan = evidenceScanPlan(base({ activeInWindow: ['A6', 'ZZZ-not-ours', '0xdeadbeef'] }));
  assert.deepEqual(plan.toScan, ['T', 'A6', 'A3']);
  assert.equal(plan.counts?.active, 1);
});

test('当天动账的地址即便入过账,也排在动账档(不重复出现在轮转档)', () => {
  const plan = evidenceScanPlan(base({ activeInWindow: ['A3'] }));
  assert.deepEqual(plan.toScan, ['T', 'A3']);
  assert.deepEqual(plan.counts, { treasury: 1, active: 1, creditedRotation: 0, neverCreditedRotation: 0 });
});

// ── 大小写 ───────────────────────────────────────────────────────────────────
test('TRON:base58 区分大小写 —— 只差大小写的两个地址各算各的,原样写回,不转小写', () => {
  const a: ScanPlanAddress[] = [
    ...addrs(3, 'TX'),
    { address: 'TAbCdEf3', derivationIndex: 3, createdAt: OLD },
    { address: 'TabcdEF4', derivationIndex: 4, createdAt: OLD },
  ];
  const plan = evidenceScanPlan({
    addresses: a, treasury: ['TTreasuryMixedCase'], creditedFirstAt: new Map([['TX0', BEFORE], ['TX1', BEFORE], ['TX2', BEFORE]]),
    activeInWindow: ['TAbCdEf3', 'TabcdEF4', 'tabcdef3'], dayIndex: 0, capacity: 3, cutoff: CUTOFF, keyOf: identity,
  });
  assert.equal(plan.mode, 'SELECTED');
  assert.deepEqual(plan.toScan, ['TTreasuryMixedCase', 'TAbCdEf3', 'TabcdEF4']);
  assert.ok(plan.toScan.every((x) => x !== x.toLowerCase()), '计划里不许出现被转成小写的地址');
});

test('EVM:充值单小写 + 归集记录校验和大小写 → 归一后只算一个,写回建档时的写法;金库与充值地址大小写不同也只算一次', () => {
  const a: ScanPlanAddress[] = [
    { address: '0xabc0', derivationIndex: 0, createdAt: OLD },
    { address: '0xabc1', derivationIndex: 1, createdAt: OLD },
    { address: '0xabc2', derivationIndex: 2, createdAt: OLD },
    { address: '0xabc3', derivationIndex: 3, createdAt: OLD },
  ];
  const plan = evidenceScanPlan({
    addresses: a, treasury: ['0xTREASURY', '0xtreasury'],
    creditedFirstAt: new Map([['0xabc1', BEFORE], ['0xabc2', BEFORE], ['0xABC3', BEFORE]]),
    activeInWindow: ['0xabc0', '0xABC0'], dayIndex: 3, capacity: 2, cutoff: CUTOFF, keyOf: lower,
  });
  assert.equal(plan.mode, 'SELECTED');
  assert.deepEqual(plan.toScan, ['0xTREASURY', '0xabc0']);
  assert.deepEqual(plan.counts, { treasury: 1, active: 1, creditedRotation: 1, neverCreditedRotation: 0 }); // 0xABC3 与 0xabc3 归一后是同一个入过账地址
  assert.equal(plan.planned, 3);
});

// ── 结论里写明模式 ───────────────────────────────────────────────────────────
test('原因后缀:选址写明计划 / 全集 / 截掉;全扫为空串', () => {
  assert.equal(scanPlanReasonSuffix(evidenceScanPlan(base({ capacity: 1 }))), '(选址:计划 3 个 / 全集 7 个,截掉 2 个)');
  assert.equal(scanPlanReasonSuffix(evidenceScanPlan(base({ capacity: 400 }))), '');
});
