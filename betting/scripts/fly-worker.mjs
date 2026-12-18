// Fly 上 worker 机器的启动器(只在 fly.toml 的 worker 进程用;自托管 / 开发机由 pm2
// 分开守护这两个进程,见 ecosystem.config.js)。Fly 一台机器只跑一条命令,这里把
// 定时心跳(worker.mjs)与出款签名器(打包版)一起拉起。只做三件事:
//   · 拉起:签名器缺密钥时不起(打一行说明,不反复重启刷屏),心跳照跑;
//   · 谁退出只重启谁:5s 起步,连续崩溃翻倍到 60s 封顶;活过 60s 算恢复,间隔回到 5s;
//   · 停机:收到 SIGTERM / SIGINT 转发给子进程,等它们都退了自己再退。签名器会把
//     已领到的那批做完(见 payout-signer.mjs 末尾),宽限由 fly.toml 的 kill_timeout 给。
// **不掺任何业务逻辑** —— 它一出错,充值入账与全部定时任务就跟着停。
//
// 演示环境 wcc 专用的例外:私钥放在 Fly 密钥里、签名器跑在平台机器上(ADR-55)。

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url));
const SIGNER_BUNDLE = here('../dist-signer/payout-signer.mjs');
const SIGNER_ENV = ['PAYOUT_TENANT', 'PAYOUT_SECRET', 'PAYOUT_PRIVATE_KEY'];
const BACKOFF_MIN = 5_000;
const BACKOFF_MAX = 60_000;
const HEALTHY_AFTER = 60_000;

const env = { ...process.env, SUPERVISOR: process.env.SUPERVISOR || 'fly' };
const log = (msg) => console.log(`[fly-worker] ${msg}`);

const specs = [{ name: 'worker', script: here('./worker.mjs') }];
const missing = SIGNER_ENV.filter((k) => !process.env[k]);
if (missing.length) log(`未配置签名器(缺 ${missing.join(' / ')}),不启动签名器;定时心跳照常`);
else if (!existsSync(SIGNER_BUNDLE)) log(`找不到打包后的签名器 ${SIGNER_BUNDLE},不启动签名器;定时心跳照常`);
else specs.push({ name: 'signer', script: SIGNER_BUNDLE });

let stopping = false;
const running = new Map();

function start(spec, backoff = BACKOFF_MIN) {
  const startedAt = Date.now();
  const child = spawn(process.execPath, [spec.script], { env, stdio: 'inherit' });
  running.set(spec.name, child);
  log(`已启动 ${spec.name}(pid ${child.pid})`);
  child.on('exit', (code, signal) => {
    running.delete(spec.name);
    if (stopping) {
      log(`${spec.name} 已退出`);
      if (running.size === 0) process.exit(0);
      return;
    }
    const next = Date.now() - startedAt >= HEALTHY_AFTER ? BACKOFF_MIN : Math.min(backoff * 2, BACKOFF_MAX);
    const wait = Date.now() - startedAt >= HEALTHY_AFTER ? BACKOFF_MIN : backoff;
    log(`${spec.name} 意外退出(退出码 ${code ?? '-'},信号 ${signal ?? '-'}),${wait / 1000}s 后重启`);
    setTimeout(() => { if (!stopping) start(spec, next); }, wait);
  });
}

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    if (stopping) return;
    stopping = true;
    log(`收到 ${sig},转发给 ${[...running.keys()].join(' / ') || '(无)'} 并等待退出`);
    if (running.size === 0) process.exit(0);
    for (const child of running.values()) child.kill(sig);
  });
}

for (const spec of specs) start(spec);
