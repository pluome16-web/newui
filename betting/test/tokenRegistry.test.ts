import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ALL_NETWORK_SPECS, ALL_DEPOSIT_TOKENS } from '../src/lib/networkSpec';
import { DEPOSIT_CURRENCIES, CURRENCIES } from '../src/lib/money';
import { usdRate } from '../src/lib/rates';

// 加一个币种原来要改**四处**:`networkSpec.tokens`、`money.DEPOSIT_CURRENCIES`、
// `rates` 的静态表、`money.CURRENCIES` 的展示元信息。**少一处什么都不会发生。**
//
// 不是理论:批 D 加 DAI 时漏了 `CURRENCIES`,`currencyMeta('DAI')` 会抛错,
// 潜伏了一天没人知道(今天顺着这个问题才查出来)。
//
// 2026-09-02 起前两处从链登记表派生,第三处由本文件钉住。

test('前置断言:登记表真的有东西,否则下面全是空转', () => {
  assert.ok(ALL_NETWORK_SPECS.length >= 3, `只有 ${ALL_NETWORK_SPECS.length} 条链`);
  assert.ok(ALL_DEPOSIT_TOKENS.length >= 3, `只派生出 ${ALL_DEPOSIT_TOKENS.length} 个币种`);
});

test('充值币种白名单是派生的,不是手写的', () => {
  const src = readFileSync('src/lib/money.ts', 'utf8');
  assert.match(src, /export const DEPOSIT_CURRENCIES: string\[\] = ALL_DEPOSIT_TOKENS;/,
    'DEPOSIT_CURRENCIES 又变回手写清单了 —— 加币种「忘了改这里」会重新变成可能');
  assert.deepEqual([...DEPOSIT_CURRENCIES].sort(), [...ALL_DEPOSIT_TOKENS].sort());
});

test('稳定币汇率是派生的,不是手写的', () => {
  const src = readFileSync('src/lib/rates.ts', 'utf8');
  assert.match(src, /ALL_NETWORK_SPECS\.flatMap\(\(s\) => s\.tokens\.map\(\(t\) => \[t\.symbol, t\.pegUsd\]\)\)/,
    '汇率表又变回手写了');
  // 派生出来的每个币都真的取得到汇率(派生写错时这条会红,而上面那条不会)
  for (const c of ALL_DEPOSIT_TOKENS) assert.equal(usdRate(c), 1, `${c} 的汇率不是 1`);
});

test('每个登记币种都有展示元信息 —— 这一处仍然要手写,所以必须钉住', () => {
  // 名字和显示位数推不出来(链上的 symbol 是 `USD₮0` 这种,不能直接当展示名),
  // 所以 `CURRENCIES` 只能手写 —— 那就必须有东西盯着「写没写」。
  for (const c of ALL_DEPOSIT_TOKENS) {
    assert.ok(CURRENCIES[c], `${c} 没有展示元信息:currencyMeta('${c}') 会抛错`);
    assert.equal(CURRENCIES[c].kind, 'crypto', `${c} 的 kind 不是 crypto`);
  }
});

test('锚定价的类型是字面量 1 —— 波动币在编译期就登记不进来', () => {
  // 这是 ADR-29 的编译期表达。写成 `pegUsd: number` 的那天,
  // 「给波动币写死一个价」就重新变成一个打字就能做到的事。
  const src = readFileSync('src/lib/networkSpec.ts', 'utf8');
  assert.match(src, /\n  pegUsd: 1;/, 'pegUsd 不再是字面量 1 类型');
  for (const s of ALL_NETWORK_SPECS) {
    for (const t of s.tokens) assert.equal(t.pegUsd, 1, `${s.network} 上的 ${t.symbol} 锚定价不是 1`);
  }
});

test('派生不许把波动币带进来', () => {
  // 上面那条守的是"登记时",这条守的是"派生结果" —— 两头都要堵:
  // 有人给 BTC 写个 `pegUsd: 1` 并登记进某条链,前一条会通过,这一条会红。
  for (const c of ['BTC', 'ETH', 'SOL', 'BNB']) {
    assert.ok(!ALL_DEPOSIT_TOKENS.includes(c),
      `${c} 被登记成了充值币种 —— 波动币按写死的价折算 = 每笔按过期价成交(ADR-29)`);
  }
});
