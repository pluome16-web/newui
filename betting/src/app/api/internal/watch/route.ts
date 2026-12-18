import { scanAllOnce, watcherHealth } from '@/integrations/chainWatcher';
import { confirmPayoutsOnce } from '@/integrations/payoutWatcher';
import { prisma } from '@/lib/prisma';
import { secretEquals } from '@/lib/centralAuth';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// Internal deposit-watcher tick. Machine-to-machine only, guarded by a shared
// secret (WATCH_TICK_SECRET). The worker (scripts/worker.mjs) POSTs here on
// an interval; GET returns a health snapshot for monitoring. Runs inside the Next
// server runtime so all lib code (server-only) works normally.

export const dynamic = 'force-dynamic';

function authorized(req: Request): boolean {
  const header = req.headers.get('x-watch-secret') || req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  return secretEquals(header, process.env.WATCH_TICK_SECRET);
}

export async function POST(req: Request) {
  try {
    if (!authorized(req)) return jsonError('未授权', 401);
    const [results, payouts] = await Promise.all([scanAllOnce(), confirmPayoutsOnce()]);
    // 定时任务**不再在这条请求里跑**(批六第二段 §3.2,2026-08-25)。
    // 此前 runDueJobs() 就接在这一行后面 —— 全部定时任务与扫链/出款确认串在同一个请求里,
    // 一条跑 5 分钟的任务 = 5 分钟不入账、不确认出款。任务挪去 /api/internal/jobs,
    // worker 用独立循环调,两条路各自的慢互不传染。
    // Heartbeat: records that the watcher tick ran (updatedAt) → staleness = watcher down.
    // value = the worker's self-reported supervisor (pm2/systemd/…) for the services page.
    const supervisor = req.headers.get('x-supervisor') || 'unmanaged';
    await prisma.systemState.upsert({ where: { key: 'watch:lastTick' }, create: { key: 'watch:lastTick', value: supervisor }, update: { value: supervisor } }).catch(() => {});
    return jsonOk({ ts: new Date().toISOString(), results, payouts });
  } catch (e) {
    return handleError(e);
  }
}

export async function GET(req: Request) {
  try {
    if (!authorized(req)) return jsonError('未授权', 401);
    return jsonOk(await watcherHealth());
  } catch (e) {
    return handleError(e);
  }
}
