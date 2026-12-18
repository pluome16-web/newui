import { prisma } from '@/lib/prisma';
import { isInstanceMode, listBusinessTables, snapshotTableRows } from '@/lib/reporting';
import { secretEquals } from '@/lib/centralAuth';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// Instance-side snapshot push (P1 补全, one-shot): dump every business table (redacted,
// text-precision) to the center as the reconstruction baseline. Run ONCE when an
// already-operating instance first connects to the center (or to re-baseline):
//   curl -X POST -H "x-watch-secret: $WATCH_TICK_SECRET" $APP_URL/api/internal/snapshot
// Rows are pushed in chunks of 500 per request. NOTE: tables are dumped whole (fine at
// onboarding scale); very large historical tables may need offset batching later.

export const dynamic = 'force-dynamic';

function authorized(req: Request): boolean {
  const header = req.headers.get('x-watch-secret') || req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  return secretEquals(header, process.env.WATCH_TICK_SECRET);
}

export async function POST(req: Request) {
  try {
    if (!authorized(req)) return jsonError('未授权', 401);
    if (!isInstanceMode()) return jsonError('仅 DEPLOYMENT_MODE=instance 可用', 400);
    const center = process.env.CENTER_URL;
    const instanceId = process.env.INSTANCE_ID;
    const token = process.env.LICENSE_KEY; // per-instance auth to the center
    if (!center || !instanceId || !token) return jsonError('未配置 CENTER_URL/INSTANCE_ID/LICENSE_KEY', 400);

    const tables = await listBusinessTables(prisma);
    const summary: Record<string, number> = {};
    for (const table of tables) {
      const rows = await snapshotTableRows(prisma, table);
      summary[table] = rows.length;
      for (let i = 0; i < rows.length; i += 500) {
        const res = await fetch(`${center}/api/central/snapshot`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-license-token': token },
          body: JSON.stringify({ instanceId, table, rows: rows.slice(i, i + 500) }),
        });
        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.ok) return jsonError(`中心快照拒收(${table} 第 ${i / 500 + 1} 批):HTTP ${res.status}`, 502);
      }
    }
    return jsonOk({ tables: Object.keys(summary).length, rows: Object.values(summary).reduce((a, b) => a + b, 0), summary });
  } catch (e) {
    return handleError(e);
  }
}
