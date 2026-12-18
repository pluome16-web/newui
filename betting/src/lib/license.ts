import 'server-only';
import crypto from 'node:crypto';

// Distributed self-host license (P3). Ed25519-signed token, offline-verifiable:
//   token = base64url(payload JSON) + '.' + base64url(signature)
// The center holds the private key (env, base64-encoded PEM); every instance embeds
// the PUBLIC key (env) and can verify without network — center downtime never blocks
// an instance (resilience-first decision). Revocation is central-side only, surfaced
// via heartbeat. Soft control: a bad license ALERTS, it never auto-restricts.

export interface LicensePayload {
  instanceId: string;
  tenantSlug: string;
  plan: string;
  iat: string; // ISO issue time
  exp: string; // ISO expiry
}

const b64u = (buf: Buffer) => buf.toString('base64url');
const fromB64u = (s: string) => Buffer.from(s, 'base64url');

// PEMs are shipped in env as base64 (PEM newlines don't survive .env files).
export function pemFromEnv(value: string | undefined): string | null {
  if (!value || !value.trim()) return null;
  const raw = value.trim();
  return raw.includes('-----BEGIN') ? raw : Buffer.from(raw, 'base64').toString('utf8');
}

export function generateLicenseKeypair(): { publicKeyPem: string; privateKeyPem: string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

export function signLicense(payload: LicensePayload, privateKeyPem: string): string {
  const body = Buffer.from(JSON.stringify(payload));
  const sig = crypto.sign(null, body, crypto.createPrivateKey(privateKeyPem));
  return `${b64u(body)}.${b64u(sig)}`;
}

export type LicenseCheck =
  | { valid: true; payload: LicensePayload }
  | { valid: false; reason: 'malformed' | 'bad_signature' | 'expired'; payload?: LicensePayload };

export function verifyLicense(token: string, publicKeyPem: string, now = new Date()): LicenseCheck {
  const parts = token.split('.');
  if (parts.length !== 2) return { valid: false, reason: 'malformed' };
  let payload: LicensePayload;
  const body = fromB64u(parts[0]);
  try {
    payload = JSON.parse(body.toString('utf8')) as LicensePayload;
    if (!payload.instanceId || !payload.exp) return { valid: false, reason: 'malformed' };
  } catch {
    return { valid: false, reason: 'malformed' };
  }
  const okSig = crypto.verify(null, body, crypto.createPublicKey(publicKeyPem), fromB64u(parts[1]));
  if (!okSig) return { valid: false, reason: 'bad_signature' };
  if (new Date(payload.exp).getTime() <= now.getTime()) return { valid: false, reason: 'expired', payload };
  return { valid: true, payload };
}
