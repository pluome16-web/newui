import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  dayWindowBounds, windowVerdict, derivationIndexContinuity, splitDailyAndRotation,
  FULLY_SYNCED_BUFFER_MS, dimensionOf, sourceKeyOf, ChainEvidenceSpecError,
  groupEvmAddresses, EVM_ADDRESS_GROUP_SIZE, DEFAULT_EVM_SLICE_BLOCKS, nextEvmSliceStep,
  evmConfirmationsMet, windowVerdictEvm,
} from '../src/lib/chainEvidenceSpec';

/**
 * 链上独立取数 · 判定纯层单测(T7a 第 4 节「先证明测量工具是对的」)。
 * 四组逐格断言:日窗 · 「取全了」判据 · 地址集连续性 · 必扫/轮转。
 */

// ── 维度/数据源键的拼法(D-486 ①③)────────────────────────────────────────
test('dimensionOf / sourceKeyOf 的拼法', () => {
  assert.equal(dimensionOf('TRON'), 'CHAIN:TRON');
  assert.equal(sourceKeyOf('TRON'), 'TRON:SAME_SOURCE');
});

// ── 日窗:租户时区 UTC+8 与 UTC−5 各一格,跨日界那一刻各一格 ──────────────────
test('日窗:UTC+8 租户的一天', () => {
  const { start, end } = dayWindowBounds('2026-09-20', 480);
  assert.equal(start.toISOString(), '2026-09-19T16:00:00.000Z'); // 2026-09-20 00:00 +08:00
  assert.equal(end.toISOString(), '2026-09-20T16:00:00.000Z'); // 次日 00:00 +08:00
});

test('日窗:UTC−5 租户的一天', () => {
  const { start, end } = dayWindowBounds('2026-09-20', -300);
  assert.equal(start.toISOString(), '2026-09-20T05:00:00.000Z'); // 2026-09-20 00:00 -05:00
  assert.equal(end.toISOString(), '2026-09-21T05:00:00.000Z');
});

test('日窗:跨日界那一刻(UTC+8)——终点前 1ms 属于这一天,终点那一刻属于下一天(半开区间)', () => {
  const { end } = dayWindowBounds('2026-09-20', 480);
  assert.ok(end.getTime() - 1 < end.getTime()); // 前一刻确实更早
  const next = dayWindowBounds('2026-09-21', 480);
  assert.equal(end.getTime(), next.start.getTime()); // 今天的终点 === 明天的起点,不多不少不重叠
});

test('日窗:跨日界那一刻(UTC−5)——同一条不变量', () => {
  const end = dayWindowBounds('2026-09-20', -300).end;
  const nextStart = dayWindowBounds('2026-09-21', -300).start;
  assert.equal(end.getTime(), nextStart.getTime());
});

test('日窗:非法格式直接抛错,不返回一个假日期', () => {
  assert.throws(() => dayWindowBounds('2026/09/20', 480), ChainEvidenceSpecError);
});

// ── 「取全了」判据 ───────────────────────────────────────────────────────
function cleanVerdictInput(overrides: Partial<Parameters<typeof windowVerdict>[0]> = {}) {
  const windowEnd = new Date('2026-09-21T00:00:00.000Z');
  return {
    addressSetContinuous: true,
    headAt: new Date(windowEnd.getTime() + FULLY_SYNCED_BUFFER_MS),
    windowEnd,
    incompleteAddress: null,
    expectedAddressCount: 3,
    scannedAddressCount: 3,
    ...overrides,
  };
}

test('取全了:链头刚好 = 窗口终点 + 缓冲 → 取全(等号那一刻算取全,不算差 0 秒也不算)', () => {
  const v = windowVerdict(cleanVerdictInput());
  assert.deepEqual(v, { resolvable: true });
});

test('取全了:链头差 1 秒够不到缓冲线 → 核不了(节点未追上)', () => {
  const windowEnd = new Date('2026-09-21T00:00:00.000Z');
  const v = windowVerdict(cleanVerdictInput({
    windowEnd, headAt: new Date(windowEnd.getTime() + FULLY_SYNCED_BUFFER_MS - 1000),
  }));
  assert.deepEqual(v, { resolvable: false, reason: '节点未追上' });
});

test('取全了:某地址翻页未完 → 核不了(地址 X 翻页未完)', () => {
  const v = windowVerdict(cleanVerdictInput({ incompleteAddress: 'TAbc123' }));
  assert.deepEqual(v, { resolvable: false, reason: '地址 TAbc123 翻页未完' });
});

test('取全了:覆盖 99% → 核不了,原因带"覆盖 99%"', () => {
  const v = windowVerdict(cleanVerdictInput({ expectedAddressCount: 100, scannedAddressCount: 99 }));
  assert.deepEqual(v, { resolvable: false, reason: '覆盖 99%' });
});

test('取全了:地址集不完整优先于其它三条(结构性问题先报)', () => {
  const v = windowVerdict(cleanVerdictInput({
    addressSetContinuous: false, addressSetGapDetail: '缺 2', incompleteAddress: 'X',
    headAt: new Date(0), // 同时也"节点未追上"——但地址集问题优先
  }));
  assert.deepEqual(v, { resolvable: false, reason: '地址集不完整(缺 2)' });
});

// ── 地址集连续性:连续、缺一个、不从 0 开始各一格 ────────────────────────────
test('地址集连续性:连续', () => {
  assert.deepEqual(derivationIndexContinuity([0, 1, 2, 3]), { continuous: true });
});

test('地址集连续性:缺一个', () => {
  assert.deepEqual(derivationIndexContinuity([0, 1, 3]), { continuous: false, gap: '缺 2' });
});

test('地址集连续性:不从 0 开始', () => {
  assert.deepEqual(derivationIndexContinuity([1, 2, 3]), { continuous: false, gap: '从 1 开始,不是 0' });
});

test('地址集连续性:空集合视为连续(新租户没有充值地址是正常状态)', () => {
  assert.deepEqual(derivationIndexContinuity([]), { continuous: true });
});

test('地址集连续性:乱序 + 重复也能正确判断(不依赖调用方先排序去重)', () => {
  assert.deepEqual(derivationIndexContinuity([2, 0, 1, 1, 0]), { continuous: true });
});

// ── 必扫 / 轮转:同一地址集连续 7 天,轮转部分每个地址恰好被排到一次 ───────────
test('必扫/轮转:必扫集每天都在,不受轮转影响', () => {
  const addresses = [{ address: 'REQ', derivationIndex: 5 }, { address: 'ROT', derivationIndex: 0 }];
  const always = new Set(['REQ']);
  for (let day = 0; day < 7; day++) {
    const { required } = splitDailyAndRotation(addresses, always, day);
    assert.deepEqual(required, ['REQ']);
  }
});

test('必扫/轮转:连续 7 天,轮转集里每个地址恰好被排到一次', () => {
  const addresses = Array.from({ length: 21 }, (_, i) => ({ address: `A${i}`, derivationIndex: i }));
  const always = new Set<string>(); // 全部走轮转
  const seenCount = new Map<string, number>();
  for (let day = 0; day < 7; day++) {
    const { rotationDueToday } = splitDailyAndRotation(addresses, always, day);
    for (const a of rotationDueToday) seenCount.set(a, (seenCount.get(a) ?? 0) + 1);
  }
  assert.equal(seenCount.size, addresses.length, '7 天跑完,每个地址至少要出现过');
  for (const a of addresses) {
    assert.equal(seenCount.get(a.address), 1, `${a.address} 应该恰好被排到一次,实际 ${seenCount.get(a.address)} 次`);
  }
});

test('必扫/轮转:没有 derivationIndex 的地址并入第 0 组,不静默跳过', () => {
  const addresses = [{ address: 'NOIDX', derivationIndex: null }];
  const { rotationDueToday } = splitDailyAndRotation(addresses, new Set(), 0);
  assert.deepEqual(rotationDueToday, ['NOIDX']);
  const dueOtherDay = splitDailyAndRotation(addresses, new Set(), 3).rotationDueToday;
  assert.deepEqual(dueOtherDay, []); // 第 0 组只在 dayIndex%7===0 那天轮到
});

test('必扫/轮转:dayIndex 为负数时取模不出负数组号(JS % 对负数的坑)', () => {
  const addresses = [{ address: 'A0', derivationIndex: 0 }];
  const { rotationDueToday } = splitDailyAndRotation(addresses, new Set(), -7);
  assert.deepEqual(rotationDueToday, ['A0']); // -7 % 7 === -0,规范化后应等于第 0 组
});

/**
 * ════════════════════════════════════════════════════════════════════════════
 * EVM 专属纯层(T7e 第 4 节「先证明测量工具是对的」):地址分组 199/200/201 · 切片
 * 2,000 块默认 / 报错对半 / 切到 1 块仍错 · 确认数 所需−1(核不了)/所需(取全)。
 * 「二分找块」的四格在 `test/evmBlockTime.test.ts`(它抽到了中立文件,不在本文件里)。
 * ════════════════════════════════════════════════════════════════════════════
 */

// ── 地址分组:199 / 200 / 201 个地址的分组数(D-494②:一次 getLogs 最多 200 个地址)──
test('地址分组:199 个地址 → 1 组(不足 200 不多切一组)', () => {
  const addrs = Array.from({ length: 199 }, (_, i) => `0x${i}`);
  const groups = groupEvmAddresses(addrs);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].length, 199);
});

test('地址分组:恰好 200 个地址 → 1 组(边界:不提前多切一组)', () => {
  assert.equal(EVM_ADDRESS_GROUP_SIZE, 200);
  const addrs = Array.from({ length: 200 }, (_, i) => `0x${i}`);
  const groups = groupEvmAddresses(addrs);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].length, 200);
});

test('地址分组:201 个地址 → 2 组(200 + 1,边界那一个不能被吞掉也不能独立分组之外)', () => {
  const addrs = Array.from({ length: 201 }, (_, i) => `0x${i}`);
  const groups = groupEvmAddresses(addrs);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((g) => g.length), [200, 1]);
  // 分组不许丢地址、不许重复
  const flat = groups.flat();
  assert.deepEqual(flat, addrs);
});

test('地址分组:空集合 → 0 组,不返回一个空数组占位', () => {
  assert.deepEqual(groupEvmAddresses([]), []);
});

// ── 切片:2,000 块默认;报错一次对半;切到 1 块仍报错 → 核不了(D-494④)────────────
test('切片:默认段大小是 2,000 块', () => {
  assert.equal(DEFAULT_EVM_SLICE_BLOCKS, 2000);
});

test('切片:报错一次 → 对半(2000 → 1000)', () => {
  const step = nextEvmSliceStep(DEFAULT_EVM_SLICE_BLOCKS);
  assert.deepEqual(step, { action: 'retry', nextSize: 1000 });
});

test('切片:连续报错持续对半,最终收敛到 1 块', () => {
  let size = DEFAULT_EVM_SLICE_BLOCKS;
  const sizes: number[] = [size];
  for (let i = 0; i < 20; i++) {
    const step = nextEvmSliceStep(size);
    if (step.action === 'unresolvable') break;
    size = step.nextSize;
    sizes.push(size);
  }
  assert.equal(size, 1, `没有收敛到 1 块,序列:${sizes.join(',')}`);
});

test('切片:已经切到 1 块仍报错 → 「核不了」,不再往下切成 0', () => {
  const step = nextEvmSliceStep(1);
  assert.equal(step.action, 'unresolvable');
  assert.ok((step as { reason: string }).reason.includes('1 块'));
});

// ── 确认数:窗口终点块确认数 = 所需 − 1(核不了)、= 所需(取全)(D-494③)──────────
test('确认数:窗口终点块的确认数恰好等于所需 − 1 → 不够,核不了', () => {
  assert.equal(evmConfirmationsMet({ headBlock: 1010, windowEndBlock: 1000, requiredConfirmations: 12 }), false); // confirmations = 11
});

test('确认数:窗口终点块的确认数恰好等于所需 → 够了,取全', () => {
  assert.equal(evmConfirmationsMet({ headBlock: 1011, windowEndBlock: 1000, requiredConfirmations: 12 }), true); // confirmations = 12
});

function cleanEvmVerdictInput(overrides: Partial<Parameters<typeof windowVerdictEvm>[0]> = {}) {
  const windowEnd = new Date('2026-09-21T00:00:00.000Z');
  return {
    addressSetContinuous: true,
    headAt: new Date(windowEnd.getTime() + FULLY_SYNCED_BUFFER_MS),
    windowEnd,
    incompleteAddress: null,
    expectedAddressCount: 3,
    scannedAddressCount: 3,
    headBlock: 1011, windowEndBlock: 1000, requiredConfirmations: 12,
    ...overrides,
  };
}

test('windowVerdictEvm:确认数所需 − 1(不够)→ 核不了(节点未追上(确认数不足)),哪怕其它三条都满足', () => {
  const v = windowVerdictEvm(cleanEvmVerdictInput({ headBlock: 1010 })); // confirmations = 11 < 12
  assert.deepEqual(v, { resolvable: false, reason: '节点未追上(确认数不足)' });
});

test('windowVerdictEvm:确认数刚好够 + T7a 四条都满足 → 取全了', () => {
  const v = windowVerdictEvm(cleanEvmVerdictInput());
  assert.deepEqual(v, { resolvable: true });
});

test('windowVerdictEvm:确认数够,但覆盖不到 100% → 仍然交给 T7a 判据报"覆盖 N%"', () => {
  const v = windowVerdictEvm(cleanEvmVerdictInput({ expectedAddressCount: 100, scannedAddressCount: 80 }));
  assert.deepEqual(v, { resolvable: false, reason: '覆盖 80%' });
});

test('windowVerdictEvm:地址集不连续优先于确认数(结构性问题先报,即便确认数也不够)', () => {
  const v = windowVerdictEvm(cleanEvmVerdictInput({
    addressSetContinuous: false, addressSetGapDetail: '缺 2', headBlock: 1000, // 确认数也不够(=0)
  }));
  assert.deepEqual(v, { resolvable: false, reason: '地址集不完整(缺 2)' });
});
