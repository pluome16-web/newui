import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  EXIT_REFUSED, EXIT_USAGE, VERDICT_GREEN, VERDICT_RED,
  changeDiff, countOccurrences, isFullSuiteCommand, parseFalsifyArgs, verdictLines,
} from '../scripts/falsify.mjs';

// 证伪一键跑(scripts/falsify.mjs)。承重的是「真跑」那一组:恢复这件事读源码证明不了,
// 必须真起进程、真改一个临时文件、真把它打断,再逐字节比对。
// 被改文件故意带 CRLF、中文、无结尾换行 —— 恢复若走「按字符串重写」而不是原字节,这里会露出来。

const SCRIPT = join(__dirname, '..', 'scripts/falsify.mjs');
const ORIGINAL = Buffer.from('const limit = 60_000;\r\nconst 名称 = "边界";\r\nexport { limit }', 'utf8');

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'falsify-'));
  const file = join(dir, 'target.ts');
  writeFileSync(file, ORIGINAL);
  return { dir, file, log: join(dir, 'out', 'f.log') };
}

const argsOf = (s: ReturnType<typeof sandbox>, find: string, replace: string, run: string, extra: string[] = []) =>
  [SCRIPT, '--name', '测', '--file', s.file, '--find', find, '--replace', replace, '--run', run, '--log', s.log, ...extra];

function runSync(args: string[], cwd: string) {
  return spawnSync(process.execPath, args, { cwd, encoding: 'utf8' });
}

const lastTwo = (log: string) => readFileSync(log, 'utf8').trimEnd().split('\n').slice(-2);

// ── 纯层 ─────────────────────────────────────────────────────────────────────

test('参数:六个必填缺一不可;--replace 可以是空串;find 与 replace 相同要报错', () => {
  const full = ['--name', 'n', '--file', 'f', '--find', 'a', '--replace', 'b', '--run', 'r', '--log', 'l'];
  assert.equal(parseFalsifyArgs(full).error, undefined);
  for (let i = 0; i < full.length; i += 2) {
    const cut = [...full.slice(0, i), ...full.slice(i + 2)];
    assert.ok(parseFalsifyArgs(cut).error, `少了 ${full[i]} 应当报错`);
  }
  assert.equal(parseFalsifyArgs([...full.slice(0, 6), '--replace', '', ...full.slice(8)]).replace, '');
  assert.ok(parseFalsifyArgs([...full.slice(0, 6), '--replace', 'a', ...full.slice(8)]).error);
  assert.ok(parseFalsifyArgs([...full, '--bogus', 'x']).error);
});

test('命中计数:不重叠计数', () => {
  assert.equal(countOccurrences('aaaa', 'aa'), 2);
  assert.equal(countOccurrences('abc', 'x'), 0);
  assert.equal(countOccurrences('abc', ''), 0);
});

test('全量单测不许当证伪命令', () => {
  for (const c of ['npm test', 'npm run test', 'npx tsx --test test/*.test.ts', 'node scripts/heavy-gate.mjs 单测 -- x']) {
    assert.equal(isFullSuiteCommand(c), true, c);
  }
  for (const c of ['npx tsx --test test/snapshotAgeSpec.test.ts', 'node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-x.ts']) {
    assert.equal(isFullSuiteCommand(c), false, c);
  }
});

test('差异:只列被改的那一行,带行号', () => {
  const d = changeDiff('a\nb = 1\nc', '= 1', '= 2');
  assert.equal(d, '-    2| b = 1\n+    2| b = 2');
});

test('结论行:红 / 绿 / 起不来 / 被打断各自分开,起不来与被打断不下结论', () => {
  assert.deepEqual(verdictLines({ code: 1, signal: null }), [VERDICT_RED, 'EXIT=1']);
  assert.deepEqual(verdictLines({ code: 0, signal: null }), [VERDICT_GREEN, 'EXIT=0']);
  assert.match(verdictLines({ code: 127, signal: null })[0], /判不了/);
  assert.match(verdictLines({ spawnError: true })[0], /判不了/);
  assert.deepEqual(verdictLines({ code: null, signal: 'SIGINT' })[1], 'EXIT=130');
  assert.match(verdictLines({ code: null, signal: 'SIGTERM' })[0], /判不了.*SIGTERM/);
});

// ── 真跑 ─────────────────────────────────────────────────────────────────────

test('命中 0 次 / 2 次:拒改,文件原字节不动,不留备份', () => {
  for (const find of ['不存在的原文', 'const']) {
    const s = sandbox();
    const r = runSync(argsOf(s, find, 'X', 'true'), s.dir);
    assert.equal(r.status, EXIT_REFUSED, `${find}:${r.stderr}`);
    assert.match(r.stderr, /必须恰好 1 次/);
    assert.ok(readFileSync(s.file).equals(ORIGINAL));
    assert.equal(existsSync(`${s.log}.backup`), false);
  }
});

test('--run 是全量单测:用法错误,不改文件', () => {
  const s = sandbox();
  const r = runSync(argsOf(s, '60_000', '1', 'npm test'), s.dir);
  assert.equal(r.status, EXIT_USAGE);
  assert.ok(readFileSync(s.file).equals(ORIGINAL));
});

test('测试红了:结论为证伪成立,EXIT=1,文件逐字节恢复,本脚本退出码 0', () => {
  const s = sandbox();
  // 测试命令只在「变异确实落盘」时才红 —— 证明它跑的时候看到的是改过的文件
  const r = runSync(argsOf(s, '60_000', '59_999', 'grep -q 60_000 target.ts'), s.dir);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(lastTwo(s.log), [VERDICT_RED, 'EXIT=1']);
  assert.ok(readFileSync(s.file).equals(ORIGINAL), '被改文件没有逐字节恢复');
  assert.match(readFileSync(s.log, 'utf8'), /恢复核对:逐字节一致/);
  assert.match(readFileSync(s.log, 'utf8'), /\+ {4}1\| const limit = 59_999;/);
  assert.equal(existsSync(`${s.log}.backup`), false, '恢复成功后磁盘备份应当删掉');
});

test('测试仍绿:结论为证伪不成立,EXIT=0,文件恢复', () => {
  const s = sandbox();
  const r = runSync(argsOf(s, '"边界"', '"边界2"', 'grep -q limit target.ts'), s.dir);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(lastTwo(s.log), [VERDICT_GREEN, 'EXIT=0']);
  assert.ok(readFileSync(s.file).equals(ORIGINAL));
});

test('异常路径(测试命令起不来):照样恢复,结论为判不了', () => {
  const s = sandbox();
  const r = runSync(argsOf(s, '60_000', '1', 'true', ['--cwd', join(s.dir, '不存在的目录')]), s.dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(lastTwo(s.log)[0], /判不了/);
  assert.ok(readFileSync(s.file).equals(ORIGINAL));
});

test('上一轮磁盘备份还在:拒跑,不改文件', () => {
  const s = sandbox();
  runSync(argsOf(s, '60_000', '1', 'true'), s.dir); // 先跑一轮建出日志目录
  writeFileSync(`${s.log}.backup`, 'stale');
  const r = runSync(argsOf(s, '60_000', '1', 'true'), s.dir);
  assert.equal(r.status, EXIT_REFUSED);
  assert.match(r.stderr, /上一轮的磁盘备份还在/);
  assert.ok(readFileSync(s.file).equals(ORIGINAL));
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  test(`跑到一半被 ${sig}:文件逐字节恢复,测试进程组一并停掉`, async () => {
    const s = sandbox();
    const seen = join(s.dir, 'seen');
    const pidFile = join(s.dir, 'pid');
    // 测试命令:确认看到了变异 → 记下自己的 pid → 挂住
    const run = `grep -q 1234 target.ts && echo $$ > pid && touch seen; sleep 60`;
    const child = spawn(process.execPath, argsOf(s, '60_000', '1234', run), { cwd: s.dir, stdio: 'ignore' });
    const exited = new Promise<number | null>((r) => child.on('exit', (code) => r(code)));
    const t0 = Date.now();
    while (!existsSync(seen)) {
      assert.ok(Date.now() - t0 < 15_000, '测试命令 15 秒内没看到变异');
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(!readFileSync(s.file).equals(ORIGINAL), '打断前文件应当处于变异状态');
    child.kill(sig);
    assert.equal(await exited, 0);
    assert.ok(readFileSync(s.file).equals(ORIGINAL), `${sig} 之后文件没有逐字节恢复`);
    assert.match(lastTwo(s.log)[0], new RegExp(`判不了.*${sig}`));
    const shPid = Number(readFileSync(pidFile, 'utf8'));
    assert.throws(() => process.kill(shPid, 0), '测试命令的进程还活着');
  });
}
