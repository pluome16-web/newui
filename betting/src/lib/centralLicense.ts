import 'server-only';
import { PrismaClient } from '@prisma/client';
import { signLicense, verifyLicense, type LicensePayload } from './license';

// Central-side license lifecycle + instance heartbeat (P3).
// Soft control (决策已定): a bad/expired/revoked license only ALERTS the platform —
// nothing here (or instance-side) auto-restricts a tenant. Measures are manual.

export async function issueLicense(db: PrismaClient, args: {
  instanceId: string; tenantSlug: string; plan?: string; days: number; privateKeyPem: string;
}): Promise<{ token: string; expiresAt: Date }> {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + args.days * 86_400_000);
  const payload: LicensePayload = {
    instanceId: args.instanceId, tenantSlug: args.tenantSlug, plan: args.plan ?? 'standard',
    iat: now.toISOString(), exp: expiresAt.toISOString(),
  };
  const token = signLicense(payload, args.privateKeyPem);
  await db.centralLicense.upsert({
    where: { instanceId: args.instanceId },
    create: { instanceId: args.instanceId, tenantSlug: args.tenantSlug, plan: payload.plan, token, expiresAt },
    update: { tenantSlug: args.tenantSlug, plan: payload.plan, token, expiresAt, revokedAt: null },
  });
  return { token, expiresAt };
}

export async function revokeLicense(db: PrismaClient, instanceId: string): Promise<boolean> {
  const res = await db.centralLicense.updateMany({
    where: { instanceId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return res.count > 0;
}

export type HeartbeatStatus = 'valid' | 'expired' | 'revoked' | 'invalid' | 'unknown';

// Process an instance heartbeat: verify the token (signature + expiry), then check
// central-side revocation. Upserts CentralInstance; a CentralAlert fires only on a
// TRANSITION into a non-valid status (no per-heartbeat spam).
export async function handleHeartbeat(db: PrismaClient, args: {
  instanceId: string; token: string | null; version: string | null; publicKeyPem: string;
}): Promise<{ status: HeartbeatStatus; detail: string }> {
  let status: HeartbeatStatus;
  let detail: string;

  if (!args.token) {
    status = 'unknown'; detail = '实例未携带 license';
  } else {
    const check = verifyLicense(args.token, args.publicKeyPem);
    if (!check.valid) {
      status = check.reason === 'expired' ? 'expired' : 'invalid';
      detail = check.reason === 'expired' ? `license 已过期(${check.payload?.exp})` : `license 无效(${check.reason})`;
    } else if (check.payload.instanceId !== args.instanceId) {
      status = 'invalid'; detail = `license 归属不符(${check.payload.instanceId})`;
    } else {
      const rec = await db.centralLicense.findUnique({ where: { instanceId: args.instanceId } });
      if (rec?.revokedAt) { status = 'revoked'; detail = `license 已吊销(${rec.revokedAt.toISOString()})`; }
      else { status = 'valid'; detail = `有效至 ${check.payload.exp}`; }
    }
  }

  const prev = await db.centralInstance.findUnique({ where: { instanceId: args.instanceId } });
  await db.centralInstance.upsert({
    where: { instanceId: args.instanceId },
    create: { instanceId: args.instanceId, version: args.version, licenseStatus: status, lastHeartbeatAt: new Date(), detail },
    update: { version: args.version, licenseStatus: status, lastHeartbeatAt: new Date(), detail },
  });
  if (status !== 'valid' && prev?.licenseStatus !== status) {
    await db.centralAlert.create({
      data: { instanceId: args.instanceId, kind: 'license_invalid', detail: `${status}: ${detail}` },
    });
  }
  return { status, detail };
}

// Center overview (the seed of 平台功能迁移): per-instance liveness + license + data
// health, aggregated from what instances reported. Read-only.
export async function centerOverview(db: PrismaClient, staleMinutes = 10) {
  const [instances, alerts] = await Promise.all([
    db.centralInstance.findMany({ orderBy: { instanceId: 'asc' } }),
    db.centralAlert.groupBy({ by: ['instanceId', 'kind'], _count: { _all: true } }),
  ]);
  const alertMap = new Map<string, Record<string, number>>();
  for (const a of alerts) {
    const m = alertMap.get(a.instanceId) ?? {};
    m[a.kind] = a._count._all;
    alertMap.set(a.instanceId, m);
  }
  const now = Date.now();
  const rows = await Promise.all(instances.map(async (i) => {
    const [events, mismatches] = await Promise.all([
      db.centralEvent.count({ where: { instanceId: i.instanceId } }),
      db.centralRecon.count({ where: { instanceId: i.instanceId, verdict: 'mismatch' } }),
    ]);
    return {
      instanceId: i.instanceId,
      version: i.version,
      licenseStatus: i.licenseStatus,
      lastHeartbeatAt: i.lastHeartbeatAt,
      heartbeatStale: i.lastHeartbeatAt ? (now - i.lastHeartbeatAt.getTime()) / 60_000 > staleMinutes : true,
      events,
      reconMismatches: mismatches,
      alerts: alertMap.get(i.instanceId) ?? {},
      detail: i.detail,
    };
  }));
  return { instances: rows };
}
