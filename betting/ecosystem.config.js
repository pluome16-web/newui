// pm2 process supervisor for betting-saas — keeps the platform's long-running
// processes alive (auto-restart on crash + start on boot). This is the fix for the
// "worker died for 2 days undetected → deposits stopped crediting" incident:
// crashed workers now come back on their own, and survive a machine reboot.
//
// Setup:
//   npm i -g pm2
//   npm run build                                        # prod build first (next start serves .next)
//   pm2 start ecosystem.config.js --only bs-app,bs-worker # central-hosted platform (app + chain watcher)
//   pm2 save && pm2 startup                              # persist across reboots (run the printed command)
//   pm2 status / pm2 logs bs-worker                       # inspect
//
// Self-host INSTANCE (DEPLOYMENT_MODE=instance) additionally runs the reporter, and
// the payout signer if it does auto-withdrawal:
//   pm2 start ecosystem.config.js --only bs-app,bs-worker,bs-report,bs-signer
//
// Single-instance invariants — do NOT cluster or run two of these against one target:
//   • bs-signer: exactly one per treasury wallet (sequential = correct on-chain nonce)
//   • bs-report: exactly one per instance (single-threaded hash-chain reporter)
//   • bs-worker : one scanner (redundant scans waste RPC; crediting is idempotent anyway)
// Hence exec_mode 'fork' + instances 1 (never 'cluster').
//
// NOTE: the app/scripts load .env themselves; pm2 does not need an env file. After a
// new `npm run build`, restart the app so it serves the fresh bundle: `pm2 restart bs-app`.

// SUPERVISOR=pm2 is injected into every process so each one can self-report, in its
// heartbeat, that it runs under a supervisor (auto-restart on crash). The services
// page turns this into a 「受守护 · pm2 / 未守护」 badge — answering "will it come
// back if it dies?", the half a liveness heartbeat can't show. A process started by
// hand (npm run …) leaves SUPERVISOR unset → reports "unmanaged" → 未守护.
// TZ=UTC 钉住**每一个**进程的时钟(ADR-42 批二)。日历口径已全部改由租户时区决定,
// 所以这一条今天不影响算账 —— 它挡的是**将来**:任何新写的 `new Date().getHours()`
// 都会按进程钟跑,不设的话那就是「这台机器碰巧的时区」,换台机器部署静默漂。
// 注意要挂在 base 上而不是只给 bs-app:定时任务与扫链进程也在算日期。
const base = { cwd: __dirname, exec_mode: 'fork', instances: 1, autorestart: true, restart_delay: 5000, max_restarts: 30, env: { SUPERVISOR: 'pm2', TZ: 'UTC' } };
const withEnv = (extra) => ({ ...base, env: { ...base.env, ...extra } });

module.exports = {
  apps: [
    // Next.js production server (network + API). Run `npm run build` before starting.
    { name: 'bs-app', script: 'npm', args: 'run start', ...base, max_restarts: 60 },

    // 平台唯一的定时心跳进程,内部两条独立循环(2026-09-12 由 bs-watch 改名):
    //   · watch —— 扫链充值到账 + 出款确认(中心化形态一个进程扫所有租户;自托管各跑各的);
    //   · jobs  —— scheduler.ts 注册的全部定时任务(返水/优惠/对账/三方/风控…)。
    // 名字原来叫 bs-watch,而它从 2026-08-25 拆出 jobs 循环起就不只是扫链了 ——
    // 「返水不发」曾因此没人想到来看这个进程(2026-09-12 实撞)。
    // ⚠️ 已经在跑 bs-watch 的实例升级时要先 `pm2 delete bs-watch`,否则新旧两个进程会同时打 tick。
    { name: 'bs-worker', script: 'scripts/worker.mjs', ...withEnv({ WATCH_INTERVAL_MS: '15000' }) },

    // Self-host reporter (only meaningful when DEPLOYMENT_MODE=instance): pushes the
    // hash-chained outbox to the center. Harmless no-op in central mode.
    { name: 'bs-report', script: 'scripts/report-worker.mjs', ...withEnv({ REPORT_INTERVAL_MS: '10000' }) },

    // Auto-payout signer (holds the treasury private key, off-platform). Enable per
    // tenant that does automatic crypto withdrawal; configure PAYOUT_* in its env.
    { name: 'bs-signer', script: 'scripts/payout-signer.mjs', ...base },
  ],
};
