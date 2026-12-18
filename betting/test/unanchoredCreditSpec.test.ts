import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  evaluateUnanchoredCredit,
  DEFAULT_UNANCHORED_MAX_PER_TX_CENTS, DEFAULT_UNANCHORED_MAX_PER_DAY_CENTS,
} from '../src/lib/unanchoredCreditSpec';
import { effectiveProviderLimits } from '../src/lib/providerLimitsSpec';

// 无锚入账阈值闸(PRD 2026-09-05 §3.2)。对方可以在**没有任何前置下注**的情况下直接给玩家加钱,
// 那是最短的一条提款路。五条口径**逐条分开断言** —— 合并成一条的话,拆掉其中一个判定
// 仍可能因为另一个先命中而绿(纪律 ②‴ / ②⁷)。

test('① 超单笔上限 → 该挂保护态', () => {
  const v = evaluateUnanchoredCredit({
    amountCents: 60_000n, todayCreditedCents: 0n,
    maxPerTxCents: 50_000n, maxPerDayCents: 200_000n,
  });
  assert.equal(v.overPerTx, true);
  assert.equal(v.overPerDay, false, '当日只有这一笔,没到日上限');
  assert.equal(v.shouldHold, true);
});

test('② 单笔不超但当日累计超 → 该挂保护态', () => {
  const v = evaluateUnanchoredCredit({
    amountCents: 10_000n, todayCreditedCents: 195_000n,
    maxPerTxCents: 50_000n, maxPerDayCents: 200_000n,
  });
  assert.equal(v.overPerTx, false);
  assert.equal(v.overPerDay, true, '日累计**含本笔**:195000 + 10000 > 200000');
  assert.equal(v.shouldHold, true);
});

test('③ 两条都不超 → 照常入账,不挂', () => {
  const v = evaluateUnanchoredCredit({
    amountCents: 10_000n, todayCreditedCents: 100_000n,
    maxPerTxCents: 50_000n, maxPerDayCents: 200_000n,
  });
  assert.deepEqual(v, { overPerTx: false, overPerDay: false, shouldHold: false });
});

test('④ 平台与租户都没配 → 用代码默认值($500 / $2,000)', () => {
  const limits = effectiveProviderLimits({ platformConfig: null, tenantOverride: undefined });
  assert.equal(limits.unanchoredMaxPerTxCents, DEFAULT_UNANCHORED_MAX_PER_TX_CENTS);
  assert.equal(limits.unanchoredMaxPerDayCents, DEFAULT_UNANCHORED_MAX_PER_DAY_CENTS);
  // 默认值真的把闸守住了(不是「默认 0 = 不限」那种假守)
  const v = evaluateUnanchoredCredit({
    amountCents: DEFAULT_UNANCHORED_MAX_PER_TX_CENTS + 1n, todayCreditedCents: 0n,
    maxPerTxCents: limits.unanchoredMaxPerTxCents, maxPerDayCents: limits.unanchoredMaxPerDayCents,
  });
  assert.equal(v.shouldHold, true, '未配时闸必须是守着的,不是敞开的');
});

test('⑤ 平台显式配 0 = 不限 → 多大都不挂', () => {
  const limits = effectiveProviderLimits({
    platformConfig: { unanchoredMaxPerTx: '0', unanchoredMaxPerDay: '0' }, tenantOverride: undefined,
  });
  assert.equal(limits.unanchoredMaxPerTxCents, 0n);
  const v = evaluateUnanchoredCredit({
    amountCents: 10_000_000_00n, todayCreditedCents: 10_000_000_00n,
    maxPerTxCents: limits.unanchoredMaxPerTxCents, maxPerDayCents: limits.unanchoredMaxPerDayCents,
  });
  assert.deepEqual(v, { overPerTx: false, overPerDay: false, shouldHold: false }, '0 = 不限(三态口径照抄 gameLimits)');
});

test('闸只管入账侧:扣款(负数)一律不判超阈', () => {
  // PRD §3.2:Debit / PromoWin 负数走普通扣款,防穿透,余额不足回 301。
  const v = evaluateUnanchoredCredit({
    amountCents: -999_999n, todayCreditedCents: 0n, maxPerTxCents: 50_000n, maxPerDayCents: 200_000n,
  });
  assert.equal(v.shouldHold, false);
});

test('压线不算超:正好等于上限放行,超一分才拦', () => {
  const at = evaluateUnanchoredCredit({ amountCents: 50_000n, todayCreditedCents: 0n, maxPerTxCents: 50_000n, maxPerDayCents: 0n });
  assert.equal(at.overPerTx, false, '「上限」是可以取到的');
  const over = evaluateUnanchoredCredit({ amountCents: 50_001n, todayCreditedCents: 0n, maxPerTxCents: 50_000n, maxPerDayCents: 0n });
  assert.equal(over.overPerTx, true);
});

test('本层无 IO、无 server-only', () => {
  const src = readFileSync(new URL('../src/lib/unanchoredCreditSpec.ts', import.meta.url), 'utf8');
  const imports = [...src.matchAll(/^\s*import\s.*$/gm)].map((m) => m[0]).join('\n');
  assert.ok(src.length > 1000, '源文件没读到 —— 守卫在空转');
  assert.doesNotMatch(imports, /['"]server-only['"]|prisma/, '判定层带了 IO,单测会整个文件中止');
});
