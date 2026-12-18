import crypto from 'node:crypto';

// Provably-fair primitives (Stake-style).
//
// Commitment flow:
//   1. Server generates a random serverSeed and publishes sha256(serverSeed).
//   2. Player provides a clientSeed; each bet uses an incrementing nonce.
//   3. Result = HMAC_SHA256(key=serverSeed, msg=`${clientSeed}:${nonce}`).
//   4. After rotating the seed, the serverSeed is revealed so the player can
//      verify every past result: hash(serverSeed) must equal the commitment,
//      and recomputing the HMAC must reproduce each roll.

export function randomSeed(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('hex');
}

export function hashServerSeed(serverSeed: string): string {
  return crypto.createHash('sha256').update(serverSeed).digest('hex');
}

export function hmac(serverSeed: string, clientSeed: string, nonce: number): string {
  return crypto
    .createHmac('sha256', serverSeed)
    .update(`${clientSeed}:${nonce}`)
    .digest('hex');
}

// A deterministic sequence of floats in [0,1) from one HMAC digest (32 bytes ->
// up to 8 floats of 4 bytes each). Used by multi-step games (e.g. Plinko paths).
export function floatsFromHmac(serverSeed: string, clientSeed: string, nonce: number): number[] {
  const digest = hmac(serverSeed, clientSeed, nonce);
  const out: number[] = [];
  for (let i = 0; i + 8 <= digest.length; i += 8) {
    out.push(parseInt(digest.slice(i, i + 8), 16) / 0x100000000);
  }
  return out;
}

// `count` floats for one round, for games that need more than the 8 one digest gives
// (营销小游戏的转盘 50 连抽). Block 0 **is** `floatsFromHmac` — a round needing ≤ 8 floats
// reproduces exactly what the existing games would compute; block k ≥ 1 is
// HMAC(serverSeed, `${clientSeed}:${nonce}:${k}`). The hash method is unchanged: the
// extra blocks only extend the message, so every block is still recomputable from the
// revealed seed.
export function floatStream(serverSeed: string, clientSeed: string, nonce: number, count: number): number[] {
  const out = floatsFromHmac(serverSeed, clientSeed, nonce);
  for (let k = 1; out.length < count; k++) {
    const digest = crypto.createHmac('sha256', serverSeed).update(`${clientSeed}:${nonce}:${k}`).digest('hex');
    for (let i = 0; i + 8 <= digest.length; i += 8) {
      out.push(parseInt(digest.slice(i, i + 8), 16) / 0x100000000);
    }
  }
  return out.slice(0, count);
}

// Convert the HMAC into a uniform float in [0, 1) using the first 8 hex chars.
export function floatFromHmac(serverSeed: string, clientSeed: string, nonce: number): number {
  const digest = hmac(serverSeed, clientSeed, nonce);
  const int = parseInt(digest.slice(0, 8), 16); // 32-bit
  return int / 0x100000000; // divide by 2^32
}

// Dice roll: a number in [0, 100) with 2 decimal places, e.g. 0.00 .. 99.99.
export function diceRoll(serverSeed: string, clientSeed: string, nonce: number): number {
  const f = floatFromHmac(serverSeed, clientSeed, nonce);
  return Math.floor(f * 10000) / 100; // 0.00 .. 99.99
}
