#!/usr/bin/env node
// E2E 改前改后对比:按阶段(before / after / 自定义)依次跑若干条 E2E,各自落日志,打一张汇总表;
// 两个阶段都跑过之后,用 --compare 出对照表。
//
// 用法:
//   node scripts/e2eRun.mjs --phase <阶段名> --out <目录> [--base-url <地址>] <脚本名…>
//   node scripts/e2eRun.mjs --compare <阶段A> <阶段B> --out <目录>
//   例:node scripts/e2eRun.mjs --phase before --out /tmp/t1 e2e-deposit-credit e2e-withdrawal
//       (改代码)
//       node scripts/e2eRun.mjs --phase after  --out /tmp/t1 e2e-deposit-credit e2e-withdrawal
//       node scripts/e2eRun.mjs --compare before after --out /tmp/t1
//
// ── 为什么有这一份 ──────────────────────────────────────────────────────────
// 对账优化战役里 3 张卡各自手写了 run-e2e.sh(路径写死在各自 worktree、各自决定怎么读 .env)。
// 这件事该只有一份,且库址只走 `withTestEnv.mjs` 那一道闸。
//
// ── 口径 ────────────────────────────────────────────────────────────────────
// ① 每条 E2E 都经 `scripts/withTestEnv.mjs` 跑 `tsx scripts/<脚本名>.ts`:库址只能是 betting_test,本脚本不读 .env。
//    `--base-url` 只是给子进程设 BASE_URL,不改库址。
// ② 顺序跑,不并行:E2E 共用测试库,并行跑会互相踩夹具。
// ③ 日志 `<out>/<阶段>-<脚本名>.log`,末行固定 `EXIT=<退出码>`;✓ / ✗ 数按「行首(去缩进后)是 ✓ / ✗」计 ——
//    仓库里的 E2E 断言行都是这个形状(`  ✓ 名称` / `✗ 名称 — 详情`),总结行用的是 ✅ / ❌,不计入。
// ④ 任何一条 EXIT ≠ 0,本脚本退出码 1(改前阶段红是常态,看表,不看退出码);--compare 只读日志,退出码恒 0。
// ⑤ `--env-path` 原样转给 withTestEnv,只给本脚本自己的测试用假 .env;`--scripts-dir` 同理,默认 `scripts/`。

import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync, createWriteStream } from 'node:fs';
import { spawn } from 'node:child_process';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const EXIT_USAGE = 64;
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const NAME_RE = /^[\w.-]+$/;
const PHASE_RE = /^[\w.一-鿿-]+$/;

/** 解析命令行 → { mode: 'run' | 'compare', … } 或 { error }。 */
export function parseE2eArgs(argv) {
  const o = { scripts: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const t = argv[i];
    if (t === '--phase' || t === '--out' || t === '--base-url' || t === '--env-path' || t === '--scripts-dir') {
      if (i + 1 >= argv.length) return { error: `${t} 后面缺值` };
      o[t.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = argv[i + 1];
      i += 1;
    } else if (t === '--compare') {
      if (i + 2 >= argv.length) return { error: '--compare 要两个阶段名' };
      o.compare = [argv[i + 1], argv[i + 2]];
      i += 2;
    } else if (t.startsWith('--')) {
      return { error: `认不出的参数:${t}` };
    } else {
      o.scripts.push(t.replace(/\.ts$/, ''));
    }
  }
  if (!o.out) return { error: '缺 --out <目录>' };
  if (o.compare) {
    if (o.phase || o.scripts.length) return { error: '--compare 只读已有日志,不能同时给 --phase 或脚本名' };
    const bad = o.compare.find((p) => !PHASE_RE.test(p));
    if (bad) return { error: `阶段名不合法:${bad}` };
    return { mode: 'compare', out: o.out, phases: o.compare };
  }
  if (!o.phase) return { error: '缺 --phase <阶段名>' };
  if (!PHASE_RE.test(o.phase)) return { error: `阶段名不合法:${o.phase}` };
  if (!o.scripts.length) return { error: '至少给一个脚本名(如 e2e-deposit-credit)' };
  const bad = o.scripts.find((s) => !NAME_RE.test(s));
  if (bad) return { error: `脚本名不合法:${bad}` };
  return { mode: 'run', out: o.out, phase: o.phase, baseUrl: o.baseUrl, envPath: o.envPath, scriptsDir: o.scriptsDir, scripts: o.scripts };
}

/** 一份日志 → { exit, pass, fail, failed: [✗ 行] }。没有 EXIT= 行(没跑完 / 日志被截断)时 exit 为 null。 */
export function parseE2eLog(text) {
  const lines = String(text).split('\n');
  let exit = null;
  let pass = 0;
  const failed = [];
  for (const raw of lines) {
    const l = raw.trim();
    const m = /^EXIT=(-?\d+)$/.exec(l);
    if (m) exit = Number(m[1]);
    else if (l.startsWith('✓')) pass += 1;
    else if (l.startsWith('✗')) failed.push(l);
  }
  return { exit, pass, fail: failed.length, failed };
}

const cell = (v) => (v === null || v === undefined ? '—' : String(v));

/** 单阶段汇总表(Markdown)。rows: [{ script, exit, pass, fail }] */
export function summaryTable(phase, rows) {
  const out = [`### 阶段 ${phase}`, '', '| 脚本 | EXIT | ✓ | ✗ |', '|---|---|---|---|'];
  for (const r of rows) out.push(`| ${r.script} | ${cell(r.exit)} | ${r.pass} | ${r.fail} |`);
  return out.join('\n');
}

/** 两阶段对照表 + 两边 ✗ 行的差集。a / b: Map<脚本名, parseE2eLog 结果> */
export function compareTable([pa, pb], a, b) {
  const names = [...new Set([...a.keys(), ...b.keys()])].sort();
  const out = [`### 对照 ${pa} → ${pb}`, '', `| 脚本 | ${pa} EXIT | ${pa} ✓/✗ | ${pb} EXIT | ${pb} ✓/✗ | 变化 |`, '|---|---|---|---|---|---|'];
  const detail = [];
  for (const n of names) {
    const x = a.get(n);
    const y = b.get(n);
    const change = !x || !y ? '只跑了一边' : x.exit === y.exit && x.pass === y.pass && x.fail === y.fail ? '无' : '有';
    out.push(`| ${n} | ${cell(x?.exit)} | ${x ? `${x.pass}/${x.fail}` : '—'} | ${cell(y?.exit)} | ${y ? `${y.pass}/${y.fail}` : '—'} | ${change} |`);
    if (x && y) {
      const gone = x.failed.filter((l) => !y.failed.includes(l));
      const added = y.failed.filter((l) => !x.failed.includes(l));
      if (gone.length || added.length) {
        detail.push(`- **${n}**`);
        for (const l of gone) detail.push(`  - ${pb} 不再红:${l}`);
        for (const l of added) detail.push(`  - ${pb} 新红:${l}`);
      }
    }
  }
  if (detail.length) out.push('', '✗ 行的变化:', ...detail);
  return out.join('\n');
}

function readPhase(outDir, phase) {
  const m = new Map();
  const prefix = `${phase}-`;
  for (const f of existsSync(outDir) ? readdirSync(outDir) : []) {
    if (f.startsWith(prefix) && f.endsWith('.log')) m.set(f.slice(prefix.length, -4), parseE2eLog(readFileSync(join(outDir, f), 'utf8')));
  }
  return m;
}

function runOne(o, outDir, script) {
  const scriptsDir = o.scriptsDir ? resolve(o.scriptsDir) : join(ROOT, 'scripts');
  const file = join(scriptsDir, `${script}.ts`);
  const logPath = join(outDir, `${o.phase}-${script}.log`);
  return new Promise((done) => {
    if (!existsSync(file)) {
      writeFileSync(logPath, `# 找不到 ${file}\nEXIT=127\n`);
      console.error(`e2eRun: 找不到 ${file}`);
      done();
      return;
    }
    const log = createWriteStream(logPath);
    log.write(`# ${o.phase} · ${script} · 代码根 ${ROOT} · ${new Date().toISOString()}${o.baseUrl ? ` · BASE_URL=${o.baseUrl}` : ''}\n`);
    const gateArgs = [join(ROOT, 'scripts/withTestEnv.mjs'), ...(o.envPath ? ['--env-path', o.envPath] : []), '--', join(ROOT, 'node_modules/.bin/tsx'), file];
    const env = o.baseUrl ? { ...process.env, BASE_URL: o.baseUrl } : process.env;
    const child = spawn(process.execPath, gateArgs, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => log.write(d));
    let finished = false;
    const finish = (code) => {
      if (finished) return;
      finished = true;
      log.end(`\nEXIT=${code}\n`, done);
    };
    child.on('error', (e) => { log.write(`起不来:${e.code ?? e.message}\n`); finish(127); });
    child.on('close', (code, signal) => finish(code ?? 128 + (signal === 'SIGINT' ? 2 : 15)));
  });
}

async function main() {
  const o = parseE2eArgs(process.argv.slice(2));
  if (o.error) {
    console.error(`e2eRun: ${o.error}`);
    console.error('用法:node scripts/e2eRun.mjs --phase <阶段> --out <目录> [--base-url <地址>] <脚本名…>\n     node scripts/e2eRun.mjs --compare <阶段A> <阶段B> --out <目录>');
    process.exit(EXIT_USAGE);
  }
  const outDir = resolve(o.out);
  if (o.mode === 'compare') {
    const table = compareTable(o.phases, readPhase(outDir, o.phases[0]), readPhase(outDir, o.phases[1]));
    writeFileSync(join(outDir, `compare-${o.phases[0]}-${o.phases[1]}.md`), `${table}\n`);
    console.log(table);
    return;
  }
  mkdirSync(outDir, { recursive: true });
  const rows = [];
  for (const s of o.scripts) {
    const t0 = Date.now();
    await runOne(o, outDir, s);
    const r = parseE2eLog(readFileSync(join(outDir, `${o.phase}-${s}.log`), 'utf8'));
    console.log(`${s}  EXIT=${cell(r.exit)}  ✓${r.pass} ✗${r.fail}  ${Math.round((Date.now() - t0) / 1000)}s`);
    rows.push({ script: s, ...r });
  }
  const table = summaryTable(o.phase, rows);
  writeFileSync(join(outDir, `${o.phase}-summary.md`), `${table}\n`);
  console.log(`\n${table}`);
  process.exit(rows.every((r) => r.exit === 0) ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
