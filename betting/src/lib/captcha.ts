import crypto from 'node:crypto';
import { prisma } from './prisma';

// Dependency-free SVG graphic captcha (M1). The answer is NEVER sent to the client
// and NEVER stored as a globally-salted hash (which would be precomputable from one
// static salt). Instead each challenge gets a server-side row with the answer hashed
// under a PER-CHALLENGE salt (the random challengeId); the cookie carries only that
// opaque id. Verified once, then consumed — so a captured cookie can't be replayed.

const CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no ambiguous 0/O/1/I/L
const CAPTCHA_TTL_MS = 5 * 60 * 1000;
export const CAPTCHA_COOKIE = 'bs_captcha';

// Hash the code under a per-challenge salt (the challengeId) — not a global secret.
function hashCode(code: string, challengeId: string): string {
  return crypto.createHash('sha256').update(code.toLowerCase() + challengeId).digest('hex');
}

// Create a one-time challenge: persist {id, codeHash, expiresAt} and return the id
// (for the cookie) + svg. `code` is returned only so the route's test hook can expose it.
export async function createChallenge(len = 5): Promise<{ id: string; svg: string; code: string }> {
  const { code, svg } = generateCaptcha(len);
  const id = crypto.randomUUID();
  await prisma.captchaChallenge.create({
    data: { id, codeHash: hashCode(code, id), expiresAt: new Date(Date.now() + CAPTCHA_TTL_MS) },
  });
  return { id, svg, code };
}

// Verify + consume a challenge. Returns true only for a live, unconsumed, matching
// challenge; marks it consumed atomically so it can't be reused. Fail-closed on error.
export async function verifyChallenge(challengeId: string, input: string): Promise<boolean> {
  if (!challengeId || !input) return false;
  const row = await prisma.captchaChallenge.findUnique({ where: { id: challengeId } });
  if (!row || row.consumedAt || row.expiresAt.getTime() < Date.now()) return false;
  const ok = crypto.timingSafeEqual(Buffer.from(hashCode(input, challengeId)), Buffer.from(row.codeHash));
  // Consume regardless of match (one attempt per challenge → no online guessing).
  const claim = await prisma.captchaChallenge.updateMany({ where: { id: challengeId, consumedAt: null }, data: { consumedAt: new Date() } });
  return ok && claim.count === 1;
}

function rnd(max: number): number {
  return crypto.randomInt(0, max);
}

export function generateCaptcha(len = 5): { code: string; svg: string } {
  let code = '';
  for (let i = 0; i < len; i++) code += CHARS[rnd(CHARS.length)];

  const W = 20 + len * 26; // widen with length so 5+ glyphs don't overflow
  const H = 40;
  const colors = ['#16a34a', '#2563eb', '#d97706', '#dc2626', '#7c3aed'];

  let glyphs = '';
  for (let i = 0; i < len; i++) {
    const x = 16 + i * 26 + rnd(6);
    const y = 26 + rnd(8);
    const rot = rnd(40) - 20;
    const color = colors[rnd(colors.length)];
    glyphs += `<text x="${x}" y="${y}" font-size="${22 + rnd(6)}" font-family="monospace" font-weight="bold" fill="${color}" transform="rotate(${rot} ${x} ${y})">${code[i]}</text>`;
  }

  let noise = '';
  for (let i = 0; i < 4; i++) {
    noise += `<line x1="${rnd(W)}" y1="${rnd(H)}" x2="${rnd(W)}" y2="${rnd(H)}" stroke="${colors[rnd(colors.length)]}" stroke-width="1" opacity="0.5"/>`;
  }
  for (let i = 0; i < 18; i++) {
    noise += `<circle cx="${rnd(W)}" cy="${rnd(H)}" r="1" fill="#94a3b8" opacity="0.6"/>`;
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" rx="6" fill="#0b1120"/>${noise}${glyphs}</svg>`;
  return { code, svg };
}
