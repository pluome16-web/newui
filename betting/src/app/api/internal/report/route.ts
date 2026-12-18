import { prisma } from '@/lib/prisma';
import { isInstanceMode, installCaptureTriggers, chainPendingBatch, markSent, purgeSentOutbox } from '@/lib/reporting';
import { verifyLicense, pemFromEnv } from '@/lib/license';
import { secretEquals } from '@/lib/centralAuth';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// Instance-side reporting tick (P1). Only meaningful when DEPLOYMENT_MODE=instance.
// The worker (scripts/report-worker.mjs) POSTs here on an interval, same pattern as
// /api/internal/watch. Each tick: ensure capture triggers are installed (idempotent,
// memoized per process), then push pending outbox events to the center and mark them
// sent on ack. Center env: CENTER_URL + INSTANCE_ID + REPORT_INGEST_SECRET.

export const dynamic = 'force-dynamic';

function authorized(req: Request): boolean {
  const header = req.headers.get('x-watch-secret') || req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  return secretEquals(header, process.env.WATCH_TICK_SECRET);
}

let triggersInstalled = false;

export async function POST(req: Request) {
  try {
    if (!authorized(req)) return jsonError('未授权', 401);
    if (!isInstanceMode()) return jsonError('仅 DEPLOYMENT_MODE=instance 可用', 400);

    if (!triggersInstalled) {
      await installCaptureTriggers(prisma);
      triggersInstalled = true;
    }

    // License check (P3, 纯告警 · 决策已定): verify LICENSE_KEY offline against the
    // embedded public key and record the status — NEVER restrict anything here.
    let licenseStatus = 'missing';
    const pub = pemFromEnv(process.env.CENTRAL_LICENSE_PUBLIC_KEY);
    if (!pub) licenseStatus = 'unknown';
    else if (process.env.LICENSE_KEY) {
      const check = verifyLicense(process.env.LICENSE_KEY, pub);
      licenseStatus = check.valid ? 'valid' : check.reason;
    }
    await prisma.instanceState.upsert({
      where: { key: 'license:status' },
      create: { key: 'license:status', value: licenseStatus },
      update: { value: licenseStatus },
    }).catch(() => {});

    const center = process.env.CENTER_URL;
    const instanceId = process.env.INSTANCE_ID;
    // Auth to the center is the instance's OWN license token (per-instance, unforgeable).
    // No license → can't report (still captures locally + serves players). This binds the
    // report identity so no instance can impersonate another.
    const token = process.env.LICENSE_KEY;
    if (!center || !instanceId || !token) {
      return jsonOk({ captured: true, reported: 0, licenseStatus, note: '未配置 CENTER_URL/INSTANCE_ID/LICENSE_KEY,仅本地捕获(需先获发 license 才能上报)' });
    }
    const authHeaders = { 'content-type': 'application/json', 'x-license-token': token };

    // Heartbeat (P3): liveness + version + license token. Best-effort — never blocks reporting.
    fetch(`${center}/api/central/heartbeat`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ instanceId, token, version: process.env.APP_VERSION ?? null }),
    }).catch(() => {});

    // P2: assign the hash chain here (single-threaded reporter), then ship with it.
    const batch = await chainPendingBatch(prisma);
    if (batch.length === 0) return jsonOk({ reported: 0, licenseStatus });

    const res = await fetch(`${center}/api/central/ingest`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ instanceId, events: batch }),
    });
    if (!res.ok) return jsonError(`中心响应 ${res.status}`, 502);
    const json = await res.json();
    if (!json.ok) return jsonError(`中心拒收:${json.error ?? 'unknown'}`, 502);

    await markSent(prisma, batch.map((e) => e.seq)); // ack 后才标记;失败则下轮重投(幂等)
    // Retention: opportunistic purge of old sent events (keeps the chain head).
    const purged = await purgeSentOutbox(prisma, Number(process.env.REPORT_RETENTION_DAYS || 7)).catch(() => 0);
    return jsonOk({ reported: batch.length, purged, ...json.data });
  } catch (e) {
    return handleError(e);
  }
}
