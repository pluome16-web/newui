import { runDueJobs } from '@/lib/scheduler';
import { prisma } from '@/lib/prisma';
import { secretEquals } from '@/lib/centralAuth';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 定时任务的独立入口(批六第二段 §3.2,2026-08-25)。
//
// ── 为什么从 /api/internal/watch 拆出来 ────────────────────────────────────
// 此前全部定时任务(数量以 `scheduler.ts` 的 `JOBS` 为准)与扫链(充值入账)、出款确认**串在同一个请求里**顺序执行 ——
// 一条跑 5 分钟的任务 = 5 分钟不入账、不确认出款。外部架构复评点名,核对属实。
// 拆开后:扫链保持 15 秒节奏走 /watch;任务走这里,worker 用两个独立循环各调各的。
//
// ── 心跳是独立的(jobs:lastTick,不复用 watch:lastTick)────────────────────
// 拆分前一个心跳同时代表"扫链活着"和"调度器活着";拆开后若仍共用,
// 「任务循环挂了而扫链活着」会让服务状况页恒绿 —— 单任务的停摆有 per-job 判据兜住,
// 但**整条循环挂掉**必须有自己的信号。

export const dynamic = 'force-dynamic';

function authorized(req: Request): boolean {
  const header = req.headers.get('x-watch-secret') || req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  return secretEquals(header, process.env.WATCH_TICK_SECRET);
}

export async function POST(req: Request) {
  try {
    if (!authorized(req)) return jsonError('未授权', 401);
    const results = await runDueJobs();
    const supervisor = req.headers.get('x-supervisor') || 'unmanaged';
    await prisma.systemState.upsert({ where: { key: 'jobs:lastTick' }, create: { key: 'jobs:lastTick', value: supervisor }, update: { value: supervisor } }).catch(() => {});
    return jsonOk({ ts: new Date().toISOString(), results });
  } catch (e) {
    return handleError(e);
  }
}
