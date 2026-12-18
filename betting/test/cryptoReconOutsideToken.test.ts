import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenListingOf } from '../src/lib/cryptoReconSpec';

// 清单外代币判据(战役「对账优化」T8g,PO D-616:不做错币识别,对账时一律忽略)。
// D01 勾对与客服代建单共用这一份;接线(D01 在对单前剔除 · 代建单不建单)由
// `scripts/e2e-crypto-recon-outside-token.ts` 走真实取数 + 本地桩钉。

// 测试用归一:EVM 口径(小写去 0x),认不出的(不是 40 位十六进制)给 null —— 与 `addrKey` 同形。
const evmKey = (c: string): string | null => {
  const h = c.toLowerCase().replace(/^0x/, '');
  return /^[0-9a-f]{40}$/.test(h) ? h : null;
};
const USDT = `0x${'aa'.repeat(20)}`;
const USDC = `0x${'bb'.repeat(20)}`;
const FAKE = `0x${'cc'.repeat(20)}`;

test('按合约比:登记的合约 → listed(大小写 / 带不带 0x 都归一后再比)', () => {
  assert.equal(tokenListingOf(USDT, [USDT, USDC], evmKey), 'listed');
  assert.equal(tokenListingOf(USDC.toUpperCase().replace('0X', '0x'), [USDT, USDC], evmKey), 'listed');
  assert.equal(tokenListingOf(USDT.slice(2), [USDT], evmKey), 'listed');
});

test('不在清单里的合约 → outside(同名假币也一样:判据里根本没有符号这个入参)', () => {
  assert.equal(tokenListingOf(FAKE, [USDT, USDC], evmKey), 'outside');
});

test('合约写法认不出 → outside(登记的合约都认得出,认不出的一定不在清单里)', () => {
  assert.equal(tokenListingOf('not-an-address', [USDT], evmKey), 'outside');
});

test('合约取不到 → unknown,不是 outside(不知道是什么币 ≠ 转错了币,调用方按原路记核不了)', () => {
  assert.equal(tokenListingOf(null, [USDT], evmKey), 'unknown');
  assert.equal(tokenListingOf(undefined, [USDT], evmKey), 'unknown');
  assert.equal(tokenListingOf('', [USDT], evmKey), 'unknown');
});

test('这条链一个币都没登记 → 有合约的一律 outside', () => {
  assert.equal(tokenListingOf(USDT, [], evmKey), 'outside');
});
