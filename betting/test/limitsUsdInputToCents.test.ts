import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { usdInputToCents } from '../src/app/admin/limits/usdInputToCents';
import { tenantLimitsZod } from '../src/lib/tenantLimitsZod';

// 资金限额页「美元 → 分」的换算(T40)。改前是 `Math.round(v * 100)`:填 0.001 → 0 分,
// 而投注 / 派彩 / 调额三格里 0 = **不限**(改前实机:单笔最高投注 $19.99 → 填 0.001 → 提示「已保存」、库里存 0)。
// 口径:合法值(≤ 2 位小数)换成精确整数分;其它原样交接口,由 zod 的「…最多两位小数」或范围拒。
// 最后一段把换算结果喂给接口真正用的那份 zod,确认「交上去」之后确实被拒、原因是中文且点名那一格。

const schema = z.object(tenantLimitsZod);
const firstIssue = (body: unknown): string | null => {
  const r = schema.safeParse(body);
  return r.success ? null : r.error.issues[0]?.message ?? '';
};
const maxBet = (usd: number) => ({ gameLimits: { maxBetCents: usdInputToCents(usd) } });

test('0.001 不得换成 0(0 = 不限):交上去的是非整数,接口按「最多两位小数」拒', () => {
  const c = usdInputToCents(0.001);
  assert.notEqual(c, 0, '0.001 被换成了 0 分 —— 投注 / 派彩 / 调额三格里 0 = 不限,闸被悄悄打开');
  assert.equal(Number.isInteger(c), false, `0.001 被换成了整数 ${c} —— 页面替用户改了数`);
  assert.equal(firstIssue(maxBet(0.001)), '单笔最高投注最多两位小数');
});

test('合法值换成精确整数分(按十进制字符串换,不是浮点乘法)', () => {
  const cases: [number, number][] = [
    [19.99, 1999], [0.01, 1], [0.1, 10], [0.29, 29], [0.57, 57], [1.15, 115],
    [0, 0], [-0, 0], [250, 25_000], [-19.99, -1999], [-0.01, -1], [10_000_000, 1_000_000_000], [100_000_000, 10_000_000_000],
  ];
  for (const [usd, cents] of cases) {
    const got = usdInputToCents(usd);
    assert.equal(got, cents, `${usd} → ${got},应为 ${cents}`);
  }
  // 19.99 × 100 在浮点里是 1998.9999999999998:换算必须不经过这一步
  assert.notEqual(19.99 * 100, 1999, '测量工具自检:这台机器上 19.99 × 100 恰好是 1999,这条用例没在测浮点');
  assert.equal(usdInputToCents(19.99), 1999);
  assert.equal(firstIssue(maxBet(19.99)), null);
});

test('逐分扫一遍:$0.00–$1,000.00 每个两位小数的值都换成它自己的整数分', () => {
  for (let c = 0; c <= 100_000; c += 1) {
    const usd = c / 100; // 与页面回填 `toFormValues` 同一个算法:库里的分 / 100 → 框里的数
    assert.equal(usdInputToCents(usd), c, `${usd} 应换成 ${c}`);
  }
});

test('0.1 + 0.2 这类浮点值:不替用户四舍五入成 30,原样交接口按「最多两位小数」拒', () => {
  const v = 0.1 + 0.2; // 0.30000000000000004
  const c = usdInputToCents(v);
  assert.equal(Number.isInteger(c), false, `0.1 + 0.2 被换成了整数 ${c}`);
  assert.equal(firstIssue(maxBet(v)), '单笔最高投注最多两位小数');
  assert.equal(usdInputToCents(0.3), 30, '键入的 0.3 本身是合法的两位小数');
});

test('浮点巧合:0.09999999999999999 × 100 恰好是整数 10 —— 仍必须交非整数,不许存成 10 分', () => {
  const v = 0.09999999999999999;
  assert.equal(v * 100, 10, '测量工具自检:这条用例要的是「× 100 恰好是整数」');
  const c = usdInputToCents(v);
  assert.equal(Number.isInteger(c), false, `交上去的是整数 ${c} —— 接口会当合法值存下去`);
  assert.equal(firstIssue(maxBet(v)), '单笔最高投注最多两位小数');
  assert.equal(firstIssue({ adjustLimits: { maxPerTxCents: usdInputToCents(-0.049999999999999996) } }), '单笔调整余额上限最多两位小数');
});

test('多余小数位与科学计数形态:一律原样交接口,每一格都按「最多两位小数」点名拒', () => {
  const cells: [string, (cents: number) => unknown][] = [
    ['单笔最高投注', (x) => ({ gameLimits: { maxBetCents: x } })],
    ['单笔最高派彩', (x) => ({ gameLimits: { maxPayoutCents: x } })],
    ['单笔调整余额上限', (x) => ({ adjustLimits: { maxPerTxCents: x } })],
    ['三方游戏资金闸「无锚入账单笔上限」', (x) => ({ providerLimits: { elitehubz: { unanchoredMaxPerTxCents: x } } })],
    ['三方游戏资金闸「无锚入账单日上限」', (x) => ({ providerLimits: { elitehubz: { unanchoredMaxPerDayCents: x } } })],
  ];
  for (const usd of [0.001, 19.999, 1e-7, 0.005]) {
    for (const [label, wrap] of cells) assert.equal(firstIssue(wrap(usdInputToCents(usd))), `${label}最多两位小数`, `${label} 填 ${usd}`);
  }
  for (const usd of [-0.001, -19.999, -1e-7]) {
    assert.equal(firstIssue({ providerLimits: { elitehubz: { negativeBalanceThresholdCents: usdInputToCents(usd) } } }),
      '三方游戏资金闸「负余额保护阈值」最多两位小数', `负余额阈值填 ${usd}`);
  }
});

test('负数与超大值原样交接口,由范围拒(页面不夹值、不改号)', () => {
  assert.equal(usdInputToCents(-5), -500);
  assert.match(firstIssue(maxBet(-5)) ?? '', /^单笔最高投注不能为负数/);
  assert.equal(usdInputToCents(20_000_000), 2_000_000_000);
  assert.equal(firstIssue(maxBet(20_000_000)), '单笔最高投注最多 $10,000,000');
  // 1e21 的字符串形态是科学计数(1e+21),换算不了 —— 原样 ×100 交上去,仍由上限拒,不被当成 0 或留空
  const huge = usdInputToCents(1e21);
  assert.ok(huge >= 1e23, `1e21 被换成了 ${huge}`);
  assert.equal(firstIssue(maxBet(1e21)), '单笔最高投注最多 $10,000,000');
  assert.match(firstIssue({ providerLimits: { elitehubz: { negativeBalanceThresholdCents: usdInputToCents(-1e21) } } }) ?? '', /不能低于 -\$100,000,000/);
});
