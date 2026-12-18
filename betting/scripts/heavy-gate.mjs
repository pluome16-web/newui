#!/usr/bin/env node
// 本机「重活」排队闸:同一时刻本机只跑一件全量单测 / typecheck / 构建。
// 用法:node scripts/heavy-gate.mjs <名称> -- <命令> [参数…](平时经 npm test / typecheck / build 调到)
// 为什么排队、为什么锁是端口、三条口径,见 `heavyGateSpec.mjs` 文件头;守卫 `test/heavyGate.test.ts`。
import net from 'node:net';
import { spawn } from 'node:child_process';
import {
  EXIT_COMMAND_NOT_FOUND, EXIT_QUEUE_TIMEOUT, EXIT_USAGE, SILENT_PROBES_BEFORE_FOREIGN, WAIT_REPORT_EVERY_MS,
  commandNotFoundMessage, describeHolder, foreignPortMessage, gateConfig, holderPayload, parseGateArgs, parseHolder,
  pollDelayMs, timeoutMessage, waitingLine,
} from './heavyGateSpec.mjs';

const parsed = parseGateArgs(process.argv.slice(2));
if (parsed.error) {
  console.error(parsed.error);
  process.exit(EXIT_USAGE);
}
const cfg = gateConfig({
  HEAVY_GATE: process.env.HEAVY_GATE,
  HEAVY_GATE_PORT: process.env.HEAVY_GATE_PORT,
  HEAVY_GATE_MAX_WAIT_S: process.env.HEAVY_GATE_MAX_WAIT_S,
  HEAVY_GATE_HELD: process.env.HEAVY_GATE_HELD,
});
if (cfg.error) {
  console.error(`[重活闸] ${cfg.error}`);
  process.exit(EXIT_USAGE);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function tryListen(port) {
  return new Promise((resolve) => {
    const payload = holderPayload({ label: parsed.label, cwd: process.cwd(), pid: process.pid, startedAt: Date.now() });
    const server = net.createServer((sock) => sock.end(payload));
    server.once('error', (e) => resolve(e.code === 'EADDRINUSE' ? { busy: true } : { error: e }));
    server.listen({ port, host: '127.0.0.1' }, () => resolve({ server }));
  });
}

function probe(port) {
  return new Promise((resolve) => {
    let data = '';
    const sock = net.connect({ port, host: '127.0.0.1' });
    sock.setTimeout(5000, () => { sock.destroy(); resolve({ kind: 'silent' }); });
    sock.on('data', (d) => { data += d; });
    sock.on('end', () => {
      const info = parseHolder(data);
      resolve(info ? { kind: 'holder', info } : { kind: 'foreign' });
    });
    sock.on('error', (e) => resolve(e.code === 'ECONNREFUSED' ? { kind: 'gone' } : { kind: 'silent' }));
  });
}

function run(server) {
  const child = spawn(parsed.cmd, parsed.args, { stdio: 'inherit', env: { ...process.env, HEAVY_GATE_HELD: '1' } });
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  const forward = (sig) => child.kill(sig);
  for (const sig of signals) process.on(sig, forward);
  child.on('error', (e) => {
    console.error(commandNotFoundMessage(parsed.cmd, e.message));
    server?.close();
    process.exit(EXIT_COMMAND_NOT_FOUND);
  });
  child.on('exit', (code, signal) => {
    server?.close();
    if (signal) {
      // 被信号杀的要原样传出去:上游(部署脚本 / 聚合器)据此区分「没跑完」与「没过」
      for (const sig of signals) process.removeListener(sig, forward);
      process.kill(process.pid, signal);
      return;
    }
    process.exit(code ?? 1);
  });
}

async function acquire() {
  const t0 = Date.now();
  let lastReport = 0;
  let silent = 0;
  let holderDesc = '一个没应答的持锁方';
  for (;;) {
    const r = await tryListen(cfg.port);
    if (r.server) {
      if (lastReport) console.error(`[重活闸] 等了 ${Math.round((Date.now() - t0) / 1000)}s,轮到「${parsed.label}」开跑。`);
      return run(r.server);
    }
    if (r.error) {
      console.error(`[重活闸] 占不上端口 ${cfg.port}(${r.error.code}),这次不排队直接跑。`);
      return run(null);
    }
    const p = await probe(cfg.port);
    if (p.kind === 'gone') continue;
    if (p.kind === 'foreign' || (p.kind === 'silent' && ++silent >= SILENT_PROBES_BEFORE_FOREIGN)) {
      console.error(foreignPortMessage(cfg.port));
      return run(null);
    }
    if (p.kind === 'holder') {
      silent = 0;
      holderDesc = describeHolder(p.info, Date.now());
    }
    const now = Date.now();
    if (now - t0 >= cfg.maxWaitMs) {
      console.error(timeoutMessage(parsed.label, holderDesc, now - t0));
      process.exit(EXIT_QUEUE_TIMEOUT);
    }
    if (!lastReport || now - lastReport >= WAIT_REPORT_EVERY_MS) {
      console.error(waitingLine(parsed.label, holderDesc, now - t0, cfg.maxWaitMs));
      lastReport = now;
    }
    await sleep(pollDelayMs(Math.random()));
  }
}

if (cfg.mode === 'gate') acquire();
else run(null);
