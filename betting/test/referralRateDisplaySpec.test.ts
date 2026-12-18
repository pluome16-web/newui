import { test } from 'node:test';
import assert from 'node:assert/strict';
import { referralRateExample, exampleCommissionCents, EXAMPLE_TURNOVER_CENTS, type RateLine } from '../src/lib/referralRateDisplaySpec';
import { commissionOf, perWanPctLabel } from '../src/lib/referralDailySpec';

// 玩家推广页「佣金比例」卡的算例口径。
// 勘误(2026-09-17 当日,PO 指出):第一版的「默认一组 + 例外」聚合已撤掉 —— 各分类比例后台可各配各的,
// 页面逐分类一行(不合并)的接线守卫在 `referralDailyWiring.test.ts` ⑳′。
const line = (key: string, perWan: number[]): RateLine => ({ key, label: key, perWan, levels: perWan.map(perWanPctLabel) });

test('① 算例挂在表里第一个 1 级比例 > 0 的分类上,用它自己的比例', () => {
  const ex = referralRateExample([line('彩票', [0, 5000, 1000]), line('电子', [20000, 5000, 1000]), line('真人', [10000, 0, 0])]);
  assert.deepEqual(ex, { label: '电子', cents: 2000n }, '算例没挂在第一个有 1 级比例的分类上');
});

test('② 没有任何分类配了 1 级比例:不给算例', () => {
  assert.equal(referralRateExample([line('a', [0, 5000])]), null);
  assert.equal(referralRateExample([]), null);
});

test('③ 算例与结算同一个 commissionOf:$1,000 × 1% = $10.00,舍入方向一致', () => {
  assert.equal(EXAMPLE_TURNOVER_CENTS, 100_000n);
  assert.equal(exampleCommissionCents(10000), 1000n);
  for (const r of [1, 33, 12345, 99999]) assert.equal(exampleCommissionCents(r), commissionOf(100_000n, r));
});
