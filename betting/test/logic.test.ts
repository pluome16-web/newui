import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toMinorUnits, fromMinorUnits } from '../src/lib/money';
import { toUsdCents, usdRate } from '../src/lib/rates';
import { hashServerSeed, diceRoll } from '../src/lib/provablyFair';
import { multiplierFor, winChance, settleDice, validateParams } from '../src/games/dice';

test('money: round-trips and rejects bad precision', () => {
  assert.equal(toMinorUnits('1', 'USDT'), 100000000n); // 8 dp internally
  assert.equal(toMinorUnits('0.5', 'BTC'), 50000000n);
  assert.equal(fromMinorUnits(100000000n, 'USDT'), '1.00'); // display 2 dp
  assert.equal(fromMinorUnits(50000000n, 'BTC'), '0.50000000');
  assert.equal(toMinorUnits('12.34', 'USD'), 1234n);
  assert.throws(() => toMinorUnits('1.123', 'USD')); // too many dp for fiat (USD=2dp)
});

test('rates: crypto <-> USD conversion (cents)', () => {
  assert.equal(usdRate('USDT'), 1);
  // 这里原来还有两条 `usdCentsToCrypto` 的断言 —— 那个函数 2026-08-31 已删除
  // (走浮点、生产零调用点,唯一的消费方就是这两条断言;原委见 rates.ts 里那段说明)。
  assert.equal(usdRate('USD'), 1);
  assert.equal(toUsdCents('1', 'USDT'), 100n); // 1 USDT = $1.00
  // 非 1:1 汇率的换算用 CNY 验(0.14)。**原来这里用的是 ETH@3000 —— 那个静态汇率已随
  // ADR-29 删除**(前期只做稳定币充提,波动币未接价格源时 usdRate 直接抛错);别为了让
  // 这条用例"更像加密货币"把 ETH 加回汇率表,那正是守卫 test/stablecoinOnly.test.ts 要拦的事。
  assert.equal(toUsdCents('100', 'CNY'), 1400n); // 100 CNY * 0.14 = $14.00
});

test('provably fair: deterministic + commitment', () => {
  const serverSeed = 'a'.repeat(64);
  const r1 = diceRoll(serverSeed, 'client', 1);
  const r2 = diceRoll(serverSeed, 'client', 1);
  assert.equal(r1, r2); // deterministic
  assert.ok(r1 >= 0 && r1 < 100);
  assert.notEqual(diceRoll(serverSeed, 'client', 1), diceRoll(serverSeed, 'client', 2));
  assert.equal(hashServerSeed(serverSeed).length, 64);
});

test('dice: win chance and multiplier honour house edge', () => {
  assert.equal(winChance(50, 'over'), 50);
  assert.equal(winChance(50, 'under'), 50);
  // fair mult for 50% is 2.0; 1% edge -> 1.98
  assert.equal(multiplierFor(50, 'over', 100), 1.98);
  // higher target over -> lower chance -> higher multiplier
  assert.ok(multiplierFor(90, 'over', 100) > multiplierFor(50, 'over', 100));
});

test('dice: params validation', () => {
  assert.equal(validateParams({ target: 50, direction: 'over' }), null);
  assert.ok(validateParams({ target: 99, direction: 'over' })); // out of range
});

test('dice: settlement pays out only on win, in integer minor units', () => {
  const bet = 100000000n; // 1.00000000
  // Force a known roll by searching a nonce that wins "over 50".
  const serverSeed = 'b'.repeat(64);
  let winNonce = -1;
  let loseNonce = -1;
  for (let n = 1; n < 200 && (winNonce < 0 || loseNonce < 0); n++) {
    const roll = diceRoll(serverSeed, 'c', n);
    if (roll > 50 && winNonce < 0) winNonce = n;
    if (roll < 50 && loseNonce < 0) loseNonce = n;
  }
  assert.ok(winNonce > 0 && loseNonce > 0);

  const win = settleDice(bet, { target: 50, direction: 'over' }, serverSeed, 'c', winNonce, 100);
  assert.equal(win.win, true);
  assert.equal(win.payoutMinorUnits, 198000000n); // 1.98x
  assert.equal(typeof win.payoutMinorUnits, 'bigint');

  const lose = settleDice(bet, { target: 50, direction: 'over' }, serverSeed, 'c', loseNonce, 100);
  assert.equal(lose.win, false);
  assert.equal(lose.payoutMinorUnits, 0n);
});

test('dice: long-run house edge is positive (~1%)', () => {
  const serverSeed = 'edge-test-seed';
  const bet = 100000000n;
  let staked = 0n;
  let paid = 0n;
  const N = 5000;
  for (let n = 1; n <= N; n++) {
    staked += bet;
    const o = settleDice(bet, { target: 50, direction: 'over' }, serverSeed, 'client', n, 100);
    paid += o.payoutMinorUnits;
  }
  const houseProfit = staked - paid;
  // Expect roughly 1% edge; allow variance over 5000 rounds.
  const edge = Number(houseProfit) / Number(staked);
  assert.ok(edge > -0.02 && edge < 0.05, `edge out of expected band: ${edge}`);
});
