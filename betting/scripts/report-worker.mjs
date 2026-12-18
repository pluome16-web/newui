// Instance-side reporting worker (distributed self-host P1). Thin poller, same pattern
// as worker.mjs: ticks the in-app internal route on an interval; all logic (trigger
// install, batch fetch, push to center, mark sent) runs inside the Next runtime.
//
//   npm run report:worker
//
// Env (.env or shell):
//   DEPLOYMENT_MODE=instance   required — the route refuses otherwise
//   WATCH_TICK_SECRET          shared secret for internal routes
//   APP_URL                    instance base URL (default http://localhost:3000)
//   REPORT_INTERVAL_MS         poll interval (default 10000)
// Center push additionally needs (on the instance): CENTER_URL, INSTANCE_ID, REPORT_INGEST_SECRET.

import { readFileSync } from 'node:fs';

try {
  for (const line of readFileSync(new URL('../.env', import.meta.url), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* no .env — rely on shell */ }

const BASE = process.env.APP_URL || 'http://localhost:3000';
const SECRET = process.env.WATCH_TICK_SECRET;
const INTERVAL = Number(process.env.REPORT_INTERVAL_MS || 10000);

if (!SECRET) { console.error('[report] 需配置 WATCH_TICK_SECRET'); process.exit(1); }
if (process.env.DEPLOYMENT_MODE !== 'instance') {
  console.error('[report] 仅 DEPLOYMENT_MODE=instance 下运行(当前非实例模式)');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log(`[report] 启动,目标 ${BASE},间隔 ${INTERVAL}ms`);
for (;;) {
  try {
    const res = await fetch(`${BASE}/api/internal/report`, { method: 'POST', headers: { 'x-watch-secret': SECRET } });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.ok) console.error(`[report] tick 失败: HTTP ${res.status} ${json?.error ?? ''}`);
    else if (json.data?.reported > 0) console.log(`[report] 已上报 ${json.data.reported} 条(新增 ${json.data.stored ?? '?'},重复 ${json.data.duplicate ?? 0})`);
  } catch (e) {
    console.error(`[report] 轮询失败: ${e.message}`);
  }
  await sleep(INTERVAL);
}
