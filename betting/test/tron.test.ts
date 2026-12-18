import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { ethers } from 'ethers';
import { isValidTronAddress, normalizeTronAddress, tronToHex20, matchTronTransfer } from '../src/lib/tronRead';

// Build a valid base58check Tron address from a 20-byte body (mirrors the encoding
// in hdWallet.deriveTronAddress) so tests don't depend on hard-coded addresses.
function tronAddressFromBody(body20: Uint8Array): string {
  const payload = new Uint8Array(21);
  payload[0] = 0x41;
  payload.set(body20, 1);
  const sha = (b: Uint8Array) => crypto.createHash('sha256').update(Buffer.from(b)).digest();
  const checksum = sha(sha(payload)).subarray(0, 4);
  const full = new Uint8Array(25);
  full.set(payload, 0);
  full.set(checksum, 21);
  return ethers.encodeBase58(full);
}

const BODY_A = ethers.getBytes('0x' + 'a1'.repeat(20));
const BODY_B = ethers.getBytes('0x' + 'b2'.repeat(20));
const ADDR_A = tronAddressFromBody(BODY_A);
const ADDR_B = tronAddressFromBody(BODY_B);
const USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'; // real mainnet USDT TRC20 contract

test('tron address: accepts valid, round-trips to 20-byte body', () => {
  assert.ok(isValidTronAddress(ADDR_A));
  assert.ok(isValidTronAddress(USDT));
  assert.equal(tronToHex20(ADDR_A), 'a1'.repeat(20));
  assert.equal(normalizeTronAddress(`  ${ADDR_A}  `), ADDR_A); // trims
});

test('tron address: rejects bad checksum / wrong family / garbage', () => {
  // Flip one char of a valid address → checksum fails.
  const tampered = ADDR_A.slice(0, -1) + (ADDR_A.endsWith('1') ? '2' : '1');
  assert.equal(isValidTronAddress(tampered), false);
  assert.equal(isValidTronAddress('0x' + 'a1'.repeat(20)), false); // EVM address
  assert.equal(isValidTronAddress('nope'), false);
  assert.equal(isValidTronAddress(''), false);
  assert.equal(isValidTronAddress(undefined), false);
  assert.throws(() => normalizeTronAddress('0xdeadbeef'));
});

// Build a TronGrid-style Transfer log to `to` for `amount` on `contract`.
function transferLog(contract: string, to: string, amount: bigint) {
  const TRANSFER = ethers.id('Transfer(address,address,uint256)').replace(/^0x/, '');
  return {
    address: tronToHex20(contract)!,
    topics: [TRANSFER, '0'.repeat(64), tronToHex20(to)!.padStart(64, '0')],
    data: amount.toString(16).padStart(64, '0'),
  };
}

test('matchTronTransfer: finds a transfer to payee ≥ min, binds first match index', () => {
  const logs = [
    transferLog(USDT, ADDR_B, 5_000_000n), // wrong payee
    transferLog(USDT, ADDR_A, 10_000_000n), // ✓ the payout
  ];
  const m = matchTronTransfer(logs, { tokenContract: USDT, toAddress: ADDR_A, minBaseUnits: 10_000_000n });
  assert.ok(m);
  assert.equal(m!.logIndex, 1);
  assert.equal(m!.valueBaseUnits, 10_000_000n);
});

test('matchTronTransfer: rejects amount below net, wrong token, wrong payee', () => {
  const okLog = [transferLog(USDT, ADDR_A, 9_999_999n)];
  assert.equal(matchTronTransfer(okLog, { tokenContract: USDT, toAddress: ADDR_A, minBaseUnits: 10_000_000n }), null); // below net
  const wrongToken = [transferLog(ADDR_B, ADDR_A, 10_000_000n)]; // contract = some other address
  assert.equal(matchTronTransfer(wrongToken, { tokenContract: USDT, toAddress: ADDR_A, minBaseUnits: 1n }), null);
  const wrongPayee = [transferLog(USDT, ADDR_B, 10_000_000n)];
  assert.equal(matchTronTransfer(wrongPayee, { tokenContract: USDT, toAddress: ADDR_A, minBaseUnits: 1n }), null);
});
