import crypto from 'node:crypto';

// Minimal TOTP (RFC 6238, SHA-1, 6 digits, 30s) with base32 secrets — no deps.

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function generateSecret(bytes = 20): string {
  const buf = crypto.randomBytes(bytes);
  let bits = '';
  for (const b of buf) bits += b.toString(2).padStart(8, '0');
  let out = '';
  for (let i = 0; i + 5 <= bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)];
  return out;
}

function base32Decode(s: string): Buffer {
  const clean = s.replace(/=+$/, '').toUpperCase().replace(/\s/g, '');
  let bits = '';
  for (const c of clean) {
    const idx = B32.indexOf(c);
    if (idx < 0) continue;
    bits += idx.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

function hotp(secret: string, counter: number): string {
  const key = base32Decode(secret);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return (code % 1_000_000).toString().padStart(6, '0');
}

export function totpNow(secret: string, atMs = Date.now()): string {
  return hotp(secret, Math.floor(atMs / 1000 / 30));
}

function codesEqual(a: string, b: string): boolean {
  // Constant-time compare of two 6-digit strings (avoids a timing side channel).
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

// Verify with a ±1 step window for clock skew; returns the matched 30s step number
// (for anti-replay bookkeeping) or null. Callers persist the step and reject a code
// whose step was already consumed (see login / 2fa-disable routes).
export function verifyTotpStep(secret: string, token: string, atMs = Date.now()): number | null {
  const t = token.trim();
  if (!/^\d{6}$/.test(t)) return null;
  const counter = Math.floor(atMs / 1000 / 30);
  for (let w = -1; w <= 1; w++) {
    if (codesEqual(hotp(secret, counter + w), t)) return counter + w;
  }
  return null;
}

// Verify with a ±1 step window for clock skew.
export function verifyTotp(secret: string, token: string, atMs = Date.now()): boolean {
  return verifyTotpStep(secret, token, atMs) !== null;
}

export function otpauthUrl(secret: string, label: string, issuer = 'BettingSaaS'): string {
  const l = encodeURIComponent(label);
  const i = encodeURIComponent(issuer);
  return `otpauth://totp/${i}:${l}?secret=${secret}&issuer=${i}&algorithm=SHA1&digits=6&period=30`;
}
