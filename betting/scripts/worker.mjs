// 平台唯一的定时心跳进程。按固定节奏敲 Next 服务的两个内部接口,**所有业务逻辑都在
// Next 进程里**(这里不连库、不认识任何业务)—— 本文件是闹钟,不是干活的人。
// 心跳 + 每轮结果日志;连续失败也继续重试(两个接口都幂等)。
//
//   npm run worker
//
// ⚠️ **名字 2026-09-12 由 `watch:chain` 改过来**(PO 定)。它从 2026-08-25 拆出 jobs 循环起
// 就不只是扫链了,而名字一直只说了扫链那一半 —— 当天实撞:玩家返水一整天没计提,
// 而没有人会想到去看一个叫「扫链」的进程死没死(实时返水由 `promo-dispatch` 任务驱动,
// 那条任务名里既没有「返水」也没有「计提」)。改名买的是「看名字就知道它管什么」,
// **不是**故障隔离 —— 两条循环本来就互不影响(见下面的双循环注释),
// 拆成两个进程只会多一个可忘记启动的东西。
//
// Env (from .env or shell): WATCH_TICK_SECRET (required), WATCH_BASE_URL
// (default http://localhost:3000), WATCH_INTERVAL_MS (default 15000).

import { readFileSync } from 'node:fs';

// Minimal .env loader for keys not already in the environment (no dep).
try {
  for (const line of readFileSync(new URL('../.env', import.meta.url), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* no .env — rely on shell */ }

const BASE = process.env.WATCH_BASE_URL || 'http://localhost:3000';
const SECRET = process.env.WATCH_TICK_SECRET;
const INTERVAL = Number(process.env.WATCH_INTERVAL_MS || 15000);

if (!SECRET) {
  console.error('[watch] WATCH_TICK_SECRET 未配置,退出');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── 双循环(批六第二段 §3.2,2026-08-25)────────────────────────────────────
// 扫链/出款确认(/watch)与定时任务(/jobs)**各自独立的循环** —— 此前串在同一个
// 请求里,一条慢任务 = 充值不入账。三条口径:
//  · **fetch 带超时**:没有超时的话,一次挂起的请求会把整条循环永远吊死,
//    而服务端的 route handler 在客户端断开后照常跑完(Node 不杀 handler),
//    加上任务侧的运行中租约,断开不会造成双跑。
//  · **固定节奏**:睡 `max(0, 间隔 − 本轮耗时)`,而不是"跑完再睡整段" ——
//    否则一次慢请求让节奏整体漂移,扫链间隔悄悄变成 15s + 慢的那部分。
//  · 任务循环的超时给得宽(120s):runDueJobs 一轮里可能真有秒级任务;
//    扫链的给 60s。超时只是让循环活着,不代表服务端没在干活。
function loop(name, path, intervalMs, fetchTimeoutMs, summarize) {
  let consecutiveFailures = 0;
  return (async () => {
    console.log(`[${name}] 启动,目标 ${BASE}${path},间隔 ${intervalMs}ms`);
    for (;;) {
      const started = Date.now();
      const stamp = new Date().toISOString();
      try {
        const res = await fetch(`${BASE}${path}`, {
          method: 'POST',
          headers: { 'x-watch-secret': SECRET, 'x-supervisor': process.env.SUPERVISOR || 'unmanaged' },
          signal: AbortSignal.timeout(fetchTimeoutMs),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        consecutiveFailures = 0;
        console.log(`[${name}] ${stamp} ${summarize(json.data ?? {})}`);
      } catch (e) {
        consecutiveFailures++;
        // Repeated failures = this loop is blind → surface loudly.
        console.error(`[${name}] ${stamp} 失败(连续 ${consecutiveFailures} 次): ${e.message}`);
      }
      await sleep(Math.max(0, intervalMs - (Date.now() - started)));
    }
  })();
}

await Promise.all([
  loop('watch', '/api/internal/watch', INTERVAL, 60_000, (d) => {
    const results = d.results ?? [];
    return results
      .map((r) => (r.error ? `${r.network}:ERR(${r.error})` : `${r.network}:+${r.credited ?? 0}/~${r.confirming ?? 0}`))
      .join(' ') || '(无可用网络)';
  }),
  loop('jobs', '/api/internal/jobs', INTERVAL, 120_000, (d) => {
    const ran = (d.results ?? []).filter((r) => r.ran).map((r) => r.key);
    return ran.length ? `跑了 ${ran.join(', ')}` : '(本轮无到期任务)';
  }),
]);
