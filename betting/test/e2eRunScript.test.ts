import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXIT_USAGE, compareTable, parseE2eArgs, parseE2eLog, summaryTable } from '../scripts/e2eRun.mjs';

// E2E 改前改后对比(scripts/e2eRun.mjs)。纯层钉日志解析与两张表;真跑那一组用临时目录里的假 E2E
// + 假 .env(经 --scripts-dir / --env-path),不连任何库 —— 证明的是「经 withTestEnv 起、库址被换成 betting_test、
// 日志末行 EXIT、汇总表从日志算出来」这条链,不是某条真 E2E 的结论。

const SCRIPT = join(__dirname, '..', 'scripts/e2eRun.mjs');

// ── 纯层 ─────────────────────────────────────────────────────────────────────

test('日志解析:末行 EXIT、行首 ✓ / ✗ 计数(去缩进),总结行 ✅ / ❌ 不计', () => {
  const log = ['# before · x', '  ✓ 第一条', '✓ 第二条 — 细节', '✗ 第三条 — 差 1', '  ✗ 第四条', '含 ✓ 但不在行首', '✅ 全部通过', '❌ 失败', '', 'EXIT=1', ''].join('\n');
  assert.deepEqual(parseE2eLog(log), { exit: 1, pass: 2, fail: 2, failed: ['✗ 第三条 — 差 1', '✗ 第四条'] });
});

test('日志解析:没有 EXIT 行(没跑完 / 被截断)时 exit 为 null,不当成 0', () => {
  assert.equal(parseE2eLog('✓ a\n✓ b\n').exit, null);
  assert.equal(parseE2eLog('EXIT=0\n').exit, 0);
  assert.equal(parseE2eLog('EXIT=127').exit, 127);
  assert.equal(parseE2eLog('xEXIT=0').exit, null, '不在行首的不算');
});

test('汇总表与对照表', () => {
  const t = summaryTable('before', [{ script: 'e2e-a', exit: 1, pass: 3, fail: 1 }, { script: 'e2e-b', exit: null, pass: 0, fail: 0 }]);
  assert.match(t, /\| e2e-a \| 1 \| 3 \| 1 \|/);
  assert.match(t, /\| e2e-b \| — \| 0 \| 0 \|/, '没有 EXIT 的显示为 —');
  const a = new Map([['e2e-a', parseE2eLog('✓ x\n✗ y\nEXIT=1')], ['e2e-c', parseE2eLog('EXIT=0')]]);
  const b = new Map([['e2e-a', parseE2eLog('✓ x\n✓ y\n✗ z\nEXIT=1')], ['e2e-c', parseE2eLog('EXIT=0')]]);
  const c = compareTable(['before', 'after'], a, b);
  assert.match(c, /\| e2e-a \| 1 \| 1\/1 \| 1 \| 2\/1 \| 有 \|/, 'EXIT 相同但 ✓ 数变了也要标「有」');
  assert.match(c, /\| e2e-c \| 0 \| 0\/0 \| 0 \| 0\/0 \| 无 \|/);
  assert.match(c, /after 不再红:✗ y/);
  assert.match(c, /after 新红:✗ z/);
});

test('参数:缺 --out / --phase / 脚本名报错;--compare 不能带脚本名;脚本名不许带路径', () => {
  assert.ok(parseE2eArgs(['--phase', 'before', 'e2e-a']).error);
  assert.ok(parseE2eArgs(['--out', 'o', 'e2e-a']).error);
  assert.ok(parseE2eArgs(['--out', 'o', '--phase', 'before']).error);
  assert.ok(parseE2eArgs(['--out', 'o', '--compare', 'a', 'b', 'e2e-a']).error);
  assert.ok(parseE2eArgs(['--out', 'o', '--phase', 'x', '../evil']).error);
  assert.deepEqual(parseE2eArgs(['--out', 'o', '--phase', 'after', 'e2e-a.ts']).scripts, ['e2e-a'], '.ts 后缀可带可不带');
  assert.equal(parseE2eArgs(['--out', 'o', '--compare', 'before', 'after']).mode, 'compare');
});

// ── 真跑 ─────────────────────────────────────────────────────────────────────

function sandbox(dbName: string) {
  const dir = mkdtempSync(join(tmpdir(), 'e2erun-'));
  const scripts = join(dir, 'scripts');
  mkdirSync(scripts);
  // 假 E2E:只看环境变量,不连库。库址是否被换成 betting_test 由它自己打 ✓ / ✗
  writeFileSync(join(scripts, 'e2e-fake-db.ts'), [
    "const db = process.env.DATABASE_URL ?? '';",
    "console.log(db.endsWith('/betting_test') ? '  ✓ 库址是 betting_test' : '  ✗ 库址不是 betting_test');",
    "console.log(process.env.BASE_URL === 'http://localhost:3999' ? '  ✓ BASE_URL 传到了' : '✗ BASE_URL 没传到');",
    "console.log('✅ 总结行不计');",
  ].join('\n'));
  writeFileSync(join(scripts, 'e2e-fake-red.ts'), "console.log('✓ a'); console.error('✗ b — 差 1'); process.exit(1);\n");
  const env = join(dir, 'fake.env');
  writeFileSync(env, `DATABASE_URL=postgresql://u:p@127.0.0.1:1/${dbName}\n`);
  return { dir, scripts, env, out: join(dir, 'out') };
}

const run = (args: string[]) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });

test('真跑:经 withTestEnv 起、库址换成 betting_test、BASE_URL 传到、日志末行 EXIT、汇总表与对照表', () => {
  const s = sandbox('betting');
  const common = ['--out', s.out, '--scripts-dir', s.scripts, '--env-path', s.env, '--base-url', 'http://localhost:3999'];
  const r1 = run(['--phase', 'before', ...common, 'e2e-fake-db', 'e2e-fake-red']);
  assert.equal(r1.status, 1, '有一条 EXIT≠0,本脚本退出码应为 1');
  const dbLog = readFileSync(join(s.out, 'before-e2e-fake-db.log'), 'utf8');
  assert.equal(dbLog.trimEnd().split('\n').at(-1), 'EXIT=0');
  assert.deepEqual(parseE2eLog(dbLog), { exit: 0, pass: 2, fail: 0, failed: [] });
  assert.doesNotMatch(dbLog, /postgresql:\/\//, '日志里不许出现库址');
  const summary = readFileSync(join(s.out, 'before-summary.md'), 'utf8');
  assert.match(summary, /\| e2e-fake-db \| 0 \| 2 \| 0 \|/);
  assert.match(summary, /\| e2e-fake-red \| 1 \| 1 \| 1 \|/, 'stderr 里的 ✗ 也要计入');

  const r2 = run(['--phase', 'after', ...common, 'e2e-fake-db']);
  assert.equal(r2.status, 0, r2.stderr);
  const r3 = run(['--compare', 'before', 'after', '--out', s.out]);
  assert.equal(r3.status, 0);
  assert.match(r3.stdout, /\| e2e-fake-db \| 0 \| 2\/0 \| 0 \| 2\/0 \| 无 \|/);
  assert.match(r3.stdout, /\| e2e-fake-red \| 1 \| 1\/1 \| — \| — \| 只跑了一边 \|/);
});

test('真跑:.env 的库不是 betting / betting_test 时被 withTestEnv 拦下(EXIT=3),脚本根本没跑', () => {
  const s = sandbox('betting_prod');
  const r = run(['--phase', 'before', '--out', s.out, '--scripts-dir', s.scripts, '--env-path', s.env, 'e2e-fake-db']);
  assert.equal(r.status, 1);
  const log = parseE2eLog(readFileSync(join(s.out, 'before-e2e-fake-db.log'), 'utf8'));
  assert.equal(log.exit, 3);
  assert.equal(log.pass + log.fail, 0);
});

test('真跑:脚本不存在记 EXIT=127;参数错退出码 64', () => {
  const s = sandbox('betting');
  const r = run(['--phase', 'before', '--out', s.out, '--scripts-dir', s.scripts, '--env-path', s.env, 'e2e-no-such']);
  assert.equal(r.status, 1);
  assert.equal(parseE2eLog(readFileSync(join(s.out, 'before-e2e-no-such.log'), 'utf8')).exit, 127);
  assert.equal(run(['--phase', 'before']).status, EXIT_USAGE);
});
