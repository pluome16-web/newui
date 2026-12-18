import 'server-only';
import crypto from 'node:crypto';
import { verifyLicense, pemFromEnv } from './license';

// Machine auth for /api/central/* — split into two credentials so a self-hosting
// instance can NOT impersonate another instance, self-mint a license, or read the
// whole fleet (the old shared-secret model allowed all three).

// (1) Instance→center PUSH (ingest / snapshot / heartbeat): the caller presents its
// own center-signed LICENSE TOKEN (header x-license-token). We verify the Ed25519
// signature with the center public key and require token.instanceId === the claimed
// instanceId. The token is per-instance and unforgeable (only the center's private
// key signs it) and each instance holds only its own — so instance A cannot present a
// valid token for instance B → cross-instance forging/poisoning is closed.
// Expiry/revocation are NOT required for AUTH (an expired token still proves the
// center issued it for this instanceId); license STATUS is recorded via the heartbeat.
export function authorizeInstance(req: Request, instanceId: string): boolean {
  const pub = pemFromEnv(process.env.CENTRAL_LICENSE_PUBLIC_KEY);
  if (!pub || !instanceId) return false;
  const token = req.headers.get('x-license-token') ?? '';
  if (!token) return false;
  const check = verifyLicense(token, pub);
  const payload = check.valid ? check.payload : check.reason === 'expired' ? check.payload : undefined;
  if (!payload) return false; // bad signature / malformed → reject
  return payload.instanceId === instanceId;
}

// (2) Center-ADMIN machine endpoints (license issue/revoke, fleet overview, recon
// trigger): platform-operator actions. They use CENTRAL_ADMIN_SECRET, which lives
// ONLY at the center and is NEVER distributed to instances — so no instance can
// mint/revoke a license, enumerate the fleet, or drive recon. Not configured → locked.
export function centralAdminAuthorized(req: Request): boolean {
  return secretEquals(req.headers.get('x-central-admin-secret'), process.env.CENTRAL_ADMIN_SECRET);
}

// Constant-time equality for shared machine secrets (WATCH_TICK_SECRET etc.).
export function secretEquals(presented: string | null | undefined, secret: string | undefined): boolean {
  if (!secret || !presented) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
