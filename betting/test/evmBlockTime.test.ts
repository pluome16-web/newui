import test from 'node:test';
import assert from 'node:assert/strict';
import { firstBlockAtOrAfter, type BlockTimestampFetcher } from '../src/lib/evmBlockTime';

/**
 * **EVM「按时间戳二分找块」纯层测试**(战役「对账优化」T7e,D-494①)。
 *
 * `firstBlockAtOrAfter` 从 `payoutProbe.ts` 抽到中立文件 `evmBlockTime.ts` 后第一次有
 * 直接的单测——此前只能靠 `test/payoutProbe.test.ts` 的字符串锚点断言它"被调用过",
 * 从没有对它的二分算法本身逐格验证过。这里用一段内存里的假块时间序列(不连号、不等间隔,
 * 模拟真实链上"平均出块间隔"只是均值、单块间隔会抖动这件事),覆盖任务卡第 4 节
 * 「先证明测量工具是对的」点名的四格:目标时间正好落在某块、落在两块之间、早于回看窗口、
 * 晚于链头。
 */

// 块号 n 的时间戳(秒)。刻意不是 n*10 这种整齐倍数——块间隔真实世界会抖动,
// 用等间隔序列测二分容易把"边界算对了"和"运气好凑巧对上"混在一起看不出来。
const BLOCK_TS: Record<number, number> = {
  0: 1000, 10: 1103, 20: 1211, 30: 1298, 40: 1407, 50: 1500,
  60: 1612, 70: 1699, 80: 1804, 90: 1902, 100: 2000,
};
const BLOCKS = Object.keys(BLOCK_TS).map(Number).sort((a, b) => a - b);

/** 只认上面登记的整十块号(其余块号线性插值,让"落在两块之间"的场景有意义)。 */
function tsAt(n: number): number {
  if (BLOCK_TS[n] !== undefined) return BLOCK_TS[n];
  let lo = BLOCKS[0]; let hi = BLOCKS[BLOCKS.length - 1];
  for (let i = 0; i < BLOCKS.length - 1; i++) {
    if (BLOCKS[i] <= n && n <= BLOCKS[i + 1]) { lo = BLOCKS[i]; hi = BLOCKS[i + 1]; break; }
  }
  const frac = (n - lo) / (hi - lo);
  return Math.round(BLOCK_TS[lo] + frac * (BLOCK_TS[hi] - BLOCK_TS[lo]));
}

function makeFetcher(calls: number[] = []): BlockTimestampFetcher {
  return async (n) => { calls.push(n); return tsAt(n); };
}

test('二分找块①:目标时间正好落在某块的时间戳上 → 返回那个块', async () => {
  const got = await firstBlockAtOrAfter(makeFetcher(), 0, 100, tsAt(50));
  assert.equal(got, 50);
});

test('二分找块②:目标时间落在两块之间(没有任何块恰好等于它) → 返回其后第一个块', async () => {
  // tsAt(50)=1500, tsAt(60)=1612 —— 选一个严格落在中间、又不等于任何整十块时间戳的目标。
  const target = 1550;
  assert.ok(target > tsAt(50) && target < tsAt(60), '前置:目标确实夹在两个已知块之间');
  const got = await firstBlockAtOrAfter(makeFetcher(), 0, 100, target);
  assert.equal(tsAt(got!) >= target, true, `返回的块 ${got} 时间戳没有 ≥ 目标`);
  assert.equal(tsAt(got! - 1) < target, true, `返回的块 ${got} 不是"第一个"满足条件的块`);
});

test('二分找块③:目标时间早于整个回看窗口(比 lo 块还早) → 返回 lo 本身', async () => {
  const got = await firstBlockAtOrAfter(makeFetcher(), 20, 100, tsAt(0)); // 比窗口起点 20 的时间戳还早
  assert.equal(got, 20, '窗口里第一个块本来就满足"时间戳 ≥ 目标",应该直接返回 lo');
});

test('二分找块④:目标时间晚于链头(hi 块的时间戳都早于目标) → 返回 hi + 1(什么都不用扫)', async () => {
  const got = await firstBlockAtOrAfter(makeFetcher(), 0, 100, tsAt(100) + 1);
  assert.equal(got, 101);
});

test('取不到某个块的时间戳(节点报错)→ 返回 null,不假装找到了(fail-closed)', async () => {
  const flaky: BlockTimestampFetcher = async (n) => (n === 50 ? null : tsAt(n));
  // 二分路径必然会在某一步问到 50 附近——用一个会踩中 50 的窗口。
  const got = await firstBlockAtOrAfter(flaky, 0, 100, tsAt(51));
  assert.equal(got, null);
});

test('hi 本身取不到时间戳 → 立即返回 null,不继续二分', async () => {
  const calls: number[] = [];
  const flaky: BlockTimestampFetcher = async (n) => { calls.push(n); return n === 100 ? null : tsAt(n); };
  const got = await firstBlockAtOrAfter(flaky, 0, 100, tsAt(50));
  assert.equal(got, null);
  assert.deepEqual(calls, [100], 'hi 取不到时不该再去问任何别的块');
});
