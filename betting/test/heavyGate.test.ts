import { describe, it, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { regionFrom } from './sliceAt';
import {
  DEFAULT_MAX_WAIT_S, DEFAULT_PORT, EXIT_COMMAND_NOT_FOUND, EXIT_QUEUE_TIMEOUT,
  commandNotFoundMessage, gateConfig, holderPayload, parseGateArgs, parseHolder, timeoutMessage,
} from '../scripts/heavyGateSpec.mjs';

// 本机重活排队闸(2026-09-14 PO 定:本机同一时刻只跑一件全量单测 / typecheck / 构建)。
// 为什么排队、为什么锁是端口,见 scripts/heavyGateSpec.mjs 文件头。
//
// 「真跑」那一组是承重的:排队这件事 grep 源码证明不了(纪律 ②ˣ),必须真起两个闸抢同一个端口,
// 看两条命令的运行时间段有没有重叠。
// ⚠️ 本文件自己就跑在 `npm test` 的闸里 —— 环境里带着 HEAVY_GATE_HELD。起子闸时必须删掉它,
// 否则子闸全部走「已在闸内、不排队」,排队用例恒绿。每条用例也各用一个随机端口,不碰默认的 47831。

const ROOT = join(__dirname, '..');
const GATE = join(ROOT, 'scripts/heavy-gate.mjs');

// ── 纯层 ─────────────────────────────────────────────────────────────────────

test('命令行:名称 -- 命令 参数', () => {
  assert.deepEqual(parseGateArgs(['单测', '--', 'tsx', '--test', 'a.ts']), { label: '单测', cmd: 'tsx', args: ['--test', 'a.ts'] });
  assert.ok(parseGateArgs(['单测', 'tsx']).error, '没有 -- 分隔要报用法');
  assert.ok(parseGateArgs(['--', 'tsx']).error, '没有名称要报用法');
  assert.ok(parseGateArgs(['单测', '--']).error, '没有命令要报用法');
});

test('环境变量:默认排队 · off 关闭 · 已在闸内不排队', () => {
  assert.deepEqual(gateConfig({}), { mode: 'gate', port: DEFAULT_PORT, maxWaitMs: DEFAULT_MAX_WAIT_S * 1000 });
  assert.equal(gateConfig({ HEAVY_GATE: 'off' }).mode, 'off');
  assert.equal(gateConfig({ HEAVY_GATE_HELD: '1' }).mode, 'nested');
  assert.equal(gateConfig({ HEAVY_GATE_PORT: '50123', HEAVY_GATE_MAX_WAIT_S: '0' }).maxWaitMs, 0);
});

test('环境变量写错一律报错,不静默退回默认值', () => {
  for (const env of [
    { HEAVY_GATE: '0' }, { HEAVY_GATE: 'false' },
    { HEAVY_GATE_PORT: 'abc' }, { HEAVY_GATE_PORT: '80' }, { HEAVY_GATE_PORT: '70000' },
    { HEAVY_GATE_MAX_WAIT_S: '-1' }, { HEAVY_GATE_MAX_WAIT_S: '1.5' },
  ]) assert.ok(gateConfig(env).error, `${JSON.stringify(env)} 应当报错`);
});

test('端口应答:只认本闸的内容', () => {
  const info = { label: '单测', cwd: '/a/b/c', pid: 42, startedAt: 1 };
  assert.deepEqual(parseHolder(holderPayload(info)), { gate: 'betting-saas-heavy-gate/1', ...info });
  assert.equal(parseHolder('hello'), null);
  assert.equal(parseHolder(JSON.stringify({ gate: 'other', label: 'x' })), null);
  assert.equal(parseHolder(''), null);
});

test('排队超时的话术:说清「没有运行」与退出码,与「没过」分开', () => {
  const msg = timeoutMessage('typecheck', '「单测」(x/y,pid 1,已跑 90s)', 420_000);
  assert.equal(EXIT_QUEUE_TIMEOUT, 75);
  assert.match(msg, /没有运行/);
  assert.match(msg, /75/);
  assert.match(msg, /不是没过/);
});

// worktree 里没有 node_modules/.bin 时,裸调的命令会以 ENOENT 起不来 —— 此前这条路径的判据
// 只是行内字面量(`[重活闸] 起不来「${cmd}」…` + 裸 127),没有命名常量也没有专门消息函数,
// 于是本节此前一条断言都没有,曾被误读成「测试真的红了」。判据抽成 commandNotFoundMessage(),
// 与 timeoutMessage() 同一个形状(纯层话术 + 真跑各一条)。
test('命令起不来的话术:点名命令与系统报错,并说清是「没跑」不是「没过」', () => {
  // 命令名与系统报错原文故意不共享子串 —— 否则「话术里含命令名」这条断言即使函数没拼进 cmd
  // 也会被 errMessage 顺带救活(纪律 ②ᵃ:正向断言也可能被巧合的夹具掩盖真实缺陷)。
  const msg = commandNotFoundMessage('这条命令必须被点名', 'spawn ENOENT: no such file or directory');
  assert.equal(EXIT_COMMAND_NOT_FOUND, 127);
  assert.match(msg, /起不来/);
  assert.match(msg, /这条命令必须被点名/, '话术必须点名命令,不能只说「起不来」');
  assert.match(msg, /ENOENT/, '系统报错原文也要带上,不能只留命令名');
  assert.match(msg, /127/);
  assert.match(msg, /不是没过/);
});

// ── 真跑 ─────────────────────────────────────────────────────────────────────

type Run = { code: number | null; stderr: string };

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

/** 起一个闸,里面跑一段 node 脚本:开始与结束各往 log 追加一行带时间戳的记录 */
function gate(label: string, log: string, holdMs: number, env: Record<string, string>): Promise<Run> {
  const childEnv: NodeJS.ProcessEnv = { ...process.env, ...env };
  if (!('HEAVY_GATE_HELD' in env)) delete childEnv.HEAVY_GATE_HELD;
  delete childEnv.HEAVY_GATE;
  const f = JSON.stringify(log);
  const body = `const fs=require('fs');fs.appendFileSync(${f},'${label} start '+Date.now()+'\\n');`
    + `setTimeout(()=>fs.appendFileSync(${f},'${label} end '+Date.now()+'\\n'),${holdMs})`;
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [GATE, label, '--', process.execPath, '-e', body], { env: childEnv });
    let stderr = '';
    p.stderr.on('data', (d) => { stderr += d; });
    p.on('exit', (code) => resolve({ code, stderr }));
  });
}

function spans(log: string): Map<string, { start: number; end: number }> {
  const out = new Map<string, { start: number; end: number }>();
  for (const line of existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []) {
    const [label, kind, ts] = line.split(' ');
    const s = out.get(label) ?? { start: NaN, end: NaN };
    s[kind as 'start' | 'end'] = Number(ts);
    out.set(label, s);
  }
  return out;
}

async function waitUntilHeld(port: number): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const text = await new Promise<string>((resolve) => {
      let d = '';
      const s = net.connect({ port, host: '127.0.0.1' });
      s.on('data', (c) => { d += c; });
      s.on('end', () => resolve(d));
      s.on('error', () => resolve(''));
    });
    if (parseHolder(text)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`端口 ${port} 始终没被闸占上 —— 前置条件不成立,后面的断言不可信`);
}

const tmp = () => join(mkdtempSync(join(tmpdir(), 'heavy-gate-')), 'log');

describe('真跑:两个闸抢同一个端口', { concurrency: true }, () => {
  it('两条命令的运行时间段不重叠,且其中一个说出了自己在排队', async () => {
    const port = String(await freePort());
    const log = tmp();
    const [a, b] = await Promise.all([
      gate('A', log, 700, { HEAVY_GATE_PORT: port }),
      gate('B', log, 700, { HEAVY_GATE_PORT: port }),
    ]);
    assert.equal(a.code, 0, a.stderr);
    assert.equal(b.code, 0, b.stderr);
    const s = spans(log);
    const A = s.get('A'); const B = s.get('B');
    assert.ok(A && B && Number.isFinite(A.end) && Number.isFinite(B.end), `两条命令没都跑完:${readFileSync(log, 'utf8')}`);
    assert.ok(A.end <= B.start || B.end <= A.start, `重叠了 —— 闸没排队:A ${A.start}–${A.end} · B ${B.start}–${B.end}`);
    assert.equal([a, b].filter((r) => /排队中/.test(r.stderr)).length, 1, '等的那一个要说出自己在排队、在等谁');
  });

  it('排队超时:退出码 75,命令没有运行', async () => {
    const port = String(await freePort());
    const log = tmp();
    const holder = gate('A', log, 1200, { HEAVY_GATE_PORT: port });
    await waitUntilHeld(Number(port));
    const b = await gate('B', log, 10, { HEAVY_GATE_PORT: port, HEAVY_GATE_MAX_WAIT_S: '0' });
    assert.equal(b.code, EXIT_QUEUE_TIMEOUT, b.stderr);
    assert.match(b.stderr, /没有运行/);
    assert.equal((await holder).code, 0);
    assert.equal(spans(log).has('B'), false, '超时的那条命令居然跑了');
  });

  it('命令起不来:退出码 127,点名命令名,且不被误判成排队超时', async () => {
    const port = String(await freePort());
    const env: NodeJS.ProcessEnv = { ...process.env, HEAVY_GATE_PORT: port };
    delete env.HEAVY_GATE_HELD;
    delete env.HEAVY_GATE;
    const bogus = 'this-command-does-not-exist-xyz-heavygate';
    const r = await new Promise<Run>((resolve) => {
      const p = spawn(process.execPath, [GATE, 'X', '--', bogus], { env });
      let stderr = '';
      p.stderr.on('data', (d) => { stderr += d; });
      p.on('exit', (code) => resolve({ code, stderr }));
    });
    assert.equal(r.code, EXIT_COMMAND_NOT_FOUND, r.stderr);
    assert.match(r.stderr, /起不来/);
    assert.match(r.stderr, new RegExp(bogus), '话术要点名到底是哪条命令起不来');
    assert.doesNotMatch(r.stderr, /排队超时/, '命令起不来不该被说成排队超时(两个成因,判据不能混)');
  });

  it('正常命令不会被误判成「起不来」', async () => {
    const port = String(await freePort());
    const log = tmp();
    const r = await gate('X', log, 10, { HEAVY_GATE_PORT: port });
    assert.equal(r.code, 0, r.stderr);
    assert.doesNotMatch(r.stderr, /起不来/, '真能跑的命令被误判成命令找不到');
    assert.ok(spans(log).has('X'), '命令应该真的跑起来过');
  });

  it('已在闸内(嵌套调用)不排队:持锁方还没结束,它已经跑完', async () => {
    const port = String(await freePort());
    const log = tmp();
    const holder = gate('A', log, 1200, { HEAVY_GATE_PORT: port });
    await waitUntilHeld(Number(port));
    const b = await gate('B', log, 10, { HEAVY_GATE_PORT: port, HEAVY_GATE_HELD: '1', HEAVY_GATE_MAX_WAIT_S: '0' });
    assert.equal(b.code, 0, `嵌套调用去排队了(槽位 1 时会自己等自己):${b.stderr}`);
    await holder;
    const s = spans(log);
    assert.ok(s.get('B')!.end < s.get('A')!.end, '嵌套调用应当在持锁方结束前就跑完');
  });

  it('子命令的退出码原样传出(否则「没过」会被报成「过了」)', async () => {
    const port = String(await freePort());
    const code = await new Promise<number | null>((resolve) => {
      const env: NodeJS.ProcessEnv = { ...process.env, HEAVY_GATE_PORT: port };
      delete env.HEAVY_GATE_HELD;
      spawn(process.execPath, [GATE, 'x', '--', process.execPath, '-e', 'process.exit(3)'], { env, stdio: 'ignore' })
        .on('exit', resolve);
    });
    assert.equal(code, 3);
  });

  it('端口被别的程序占着:不排队直接跑,并且说出来', async () => {
    const port = await freePort();
    const foreign = net.createServer((s) => s.end('hello')).listen(port, '127.0.0.1');
    await new Promise((r) => foreign.once('listening', r));
    try {
      const log = tmp();
      const r = await gate('A', log, 10, { HEAVY_GATE_PORT: String(port), HEAVY_GATE_MAX_WAIT_S: '0' });
      assert.equal(r.code, 0, r.stderr);
      assert.match(r.stderr, /别的程序占着/);
      assert.ok(spans(log).has('A'), '命令没跑');
    } finally {
      foreign.close();
    }
  });
});

// ── 接线:每条重活命令各钉一条(合成一条的话删掉任一处照样绿,纪律 ②⁷)────────────

const scripts = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts as Record<string, string>;
for (const [name, inner] of [['test', /tsx --test/], ['typecheck', /tsc --noEmit/], ['build', /next build/], ['build:verify', /next build/]] as const) {
  test(`npm run ${name} 经过重活闸`, () => {
    assert.match(scripts[name], /node scripts\/heavy-gate\.mjs \S+ -- /, `${name} 没走闸:${scripts[name]}`);
    assert.match(scripts[name].split(' -- ').slice(1).join(' -- '), inner, `${name} 闸里跑的不是原来那条命令:${scripts[name]}`);
  });
}

// ── 规矩文本:派单协议的核验与合并步骤 ─────────────────────────────────────────

const protocol = readFileSync(join(ROOT, 'docs/commander-protocol.md'), 'utf8');
const verifyAndMerge = regionFrom(protocol, '### 8.3 ', '### 8.4′', 'heavyGate:协议 §8.3–§8.4');

test('协议 §8.3–§8.4:验证命令走 npm(过闸),不直接调 npx tsc / npx tsx --test', () => {
  assert.doesNotMatch(verifyAndMerge, /npx tsc --noEmit/, '直接调 tsc 会绕过重活闸');
  assert.doesNotMatch(verifyAndMerge, /npx tsx --test/, '直接调 tsx --test 会绕过重活闸');
  assert.match(verifyAndMerge, /npm run typecheck/);
  assert.match(verifyAndMerge, /npm test/);
});

test('协议 §8.4:合并后快进到验过的提交,不再在主树复跑(2026-09-14 PO 定)', () => {
  assert.match(verifyAndMerge, /--ff-only/);
  assert.doesNotMatch(verifyAndMerge, /主树跑一次/);
});

test('CLAUDE.md 的命令段说了重活闸与退出码 75', () => {
  const claude = readFileSync(join(ROOT, 'CLAUDE.md'), 'utf8');
  const commands = regionFrom(claude, '## Commands', '## Coding Rules', 'heavyGate:CLAUDE.md 命令段');
  assert.match(commands, /重活闸/);
  assert.match(commands, /75/);
});
