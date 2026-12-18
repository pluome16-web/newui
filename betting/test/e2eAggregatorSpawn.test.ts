import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import * as spawnMod from '../scripts/deploySpawn.mjs';
import { stepFailure } from '../scripts/deploySpawn.mjs';
import { regionFrom } from './sliceAt';
import { syncCalls } from './syncCalls';

// ── E2E 回归聚合器收子进程输出:上限要写,「没跑完」不许说成「失败于」(2026-09-11)────────
//
// 与 `test/deploySpawnBuffer.test.ts` 同一个缺陷的第二处(数同类)。`scripts/test-rewards.mjs`
// 的 `run()` 用 `spawnSync` 收每一步的输出,没写 `maxBuffer`(默认 1MB),判定只看退出码、从不看
// `error`。而它的**第二步就是 `npm test`**,输出同日已约 1.05MB —— 所以这不是「将来某条 E2E 变长
// 才会出事」:`npm run test:rewards`(本机收尾命令,也是 CI「服务层 E2E」那道闸)在第二步就会把
// 全绿的单测报成「失败于「单测」」,后面 60 套 E2E 一套都不跑。
//
// 本文件两半,与部署那道同构:
//   ① **结构**:聚合器里每一处同步子进程都带 `maxBuffer: SPAWN_MAX_BUFFER` · `run()` 的成败只由
//      `stepFailure` 判;
//   ② **行为**:把真的子进程结果喂给 `stepFailure`,断言「通过 / 没过 / 没跑完」是三句不同的话
//      —— grep 源码证明不了判得对(纪律 ②ˣ)。

const AGG = 'scripts/test-rewards.mjs';
const aggSrc = () => readFileSync(AGG, 'utf8');

// ── ① 结构 ────────────────────────────────────────────────────────────────

test('test-rewards.mjs 里**每一处**同步子进程都带 `maxBuffer: SPAWN_MAX_BUFFER` —— 不写就是 1MB,第二步 npm test 就超', () => {
  const calls = syncCalls(aggSrc(), AGG);
  // 前置断言:每一步都经 run() 里那一处起 —— 它要是没被扫到,下面「全部带了」对空集恒真(纪律 ②ᶻ″)
  assert.ok(calls.some((c) => /^spawnSync\(cmd, args,/.test(c.text)),
    `前置断言:没扫到 ${AGG} 里 run() 那一处 \`spawnSync(cmd, args, …)\` —— 守卫已失去目标,不是代码没问题`);
  const bad = calls.filter((c) => !/\bmaxBuffer:\s*SPAWN_MAX_BUFFER\b/.test(c.text));
  assert.deepEqual(
    bad.map((c) => `${AGG}:${c.line} ${c.text.replace(/\s+/g, ' ').slice(0, 110)}`), [],
    '这几处同步子进程没带 `maxBuffer: SPAWN_MAX_BUFFER`(逐处列在上面)——\n'
    + '不写就是 Node 默认的 1MB:输出一超过子进程就被杀掉,聚合器会把它说成「失败于 X」\n'
    + '(2026-09-11:npm test 的输出已约 1.05MB,聚合器第二步就是它)。\n'
    + '上限只从 deploySpawn.mjs 取,别手写数字;选项写在调用处,不要藏进变量 —— 守卫看的是调用那一段。',
  );
});

test('test-rewards.mjs 从 deploySpawn.mjs 引的每个名字都真的导出了 —— 引错一个,聚合器在第一行就崩', () => {
  const m = aggSrc().match(/import\s*\{([^}]+)\}\s*from\s*'\.\/deploySpawn\.mjs'/);
  assert.ok(m, `${AGG} 没从 deploySpawn.mjs 引东西 —— 上限与判定都没接上`);
  const names = m[1].split(',').map((s) => s.trim()).filter(Boolean);
  for (const n of ['SPAWN_MAX_BUFFER', 'stepFailure']) assert.ok(names.includes(n), `${AGG} 没引 ${n}`);
  const exported = Object.keys(spawnMod);
  for (const n of names) assert.ok(exported.includes(n), `${AGG} 引了 ${n},而 deploySpawn.mjs 没导出它`);
});

// 接线(纪律 ②⁗):stepFailure 写对了、run() 却还按老办法判,故障形态一模一样
test('接线:run() 的成败只由 `stepFailure` 判 —— 不许再自己看退出码、不许再手写「失败于」', () => {
  // 滤掉整行注释再断言:run() 的注释里正该解释「为什么不看退出码 / 那次报了什么」,算进来负向断言就恒红(纪律 ②′)
  const seg = regionFrom(aggSrc(), 'function run(', 'function newestSourceMtime', 'E2E 聚合器 run() 的判定')
    .split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  assert.match(seg, /const failure = stepFailure\(name, [\s\S]*?, r\);/,
    'run() 没把子进程结果交给 stepFailure —— 「没跑完」又会被说成「失败于」');
  assert.match(seg, /if \(failure !== null\) \{/, 'run() 的失败分支不是按 stepFailure 的结论走的');
  assert.match(seg, /console\.error\(`\\n\$\{failure\}`\)/, 'run() 没把 stepFailure 给的说明打出来 —— 人只看得到一个 ❌');
  // 退出码 1 在「跑完了没过」与「经 npm 转一手被杀」两种情形下长得一样,只有 stepFailure(先看 error)分得开
  assert.doesNotMatch(seg, /\br\.status\b/, 'run() 里又自己看了退出码 —— 撞了 ENOBUFS 的一步会被说成「失败于」');
  assert.doesNotMatch(seg, /失败于/, 'run() 里又手写了「失败于」—— 那句话只能由 stepFailure 在确认子进程跑完之后说');
});

// ── ② 行为:喂真的子进程结果 ──────────────────────────────────────────────

const node = (code: string) => spawnSync(process.execPath, ['-e', code], { encoding: 'utf8' });

// 默认上限 1MB;写略多于 1MB,与 2026-09-11 那次(npm test 1,050,182 字节)同一个形状
const OVER_DEFAULT = 'process.stdout.write("x".repeat(1100000))';

test('跑完了、退出码 0:通过(返回 null)', () => {
  assert.equal(stepFailure('单测', 'npm test', node('')), null, '跑完且退出码 0 的一步被判成了没过');
});

test('跑完了、退出码非 0:照旧说「失败于「X」。」—— 真的红不许被说成「没跑完」', () => {
  const r = node('process.exit(1)');
  assert.equal(r.status, 1);
  assert.equal(stepFailure('L1 原语 E2E', 'npx tsx scripts/e2e-rewards.ts', r), '失败于「L1 原语 E2E」。');
});

test('输出超上限(真撞 ENOBUFS):说「没跑完 / 缓冲上限」,**不许说「失败于」**,并给复跑命令与测试库提示', () => {
  const r = node(OVER_DEFAULT);
  assert.equal((r.error as NodeJS.ErrnoException | undefined)?.code, 'ENOBUFS', '对照组没撞出 ENOBUFS —— Node 的默认上限变了?这条要重新核');
  const msg = stepFailure('单测', 'npm test', r);
  assert.ok(msg !== null, '撞了 ENOBUFS 的一步被当成通过了');
  assert.match(msg, /^「单测」没跑完 —— .*缓冲上限/);
  assert.doesNotMatch(msg, /失败于/, '被杀掉的子进程被说成了「失败于」—— 正是本单要修的那句误导');
  assert.match(msg, /结论未知/);
  assert.match(msg, /`npm test`/, '没给复跑命令 —— 人判断不了是聚合器的问题还是被测代码的问题');
  // 聚合器替每一步把 DATABASE_URL 换成了 betting_test;照着提示手跑一条 E2E 却忘了换库,就是对着 .env 里那个库跑
  assert.match(msg, /betting_test/, '复跑提示没说要指向 betting_test');
});

test('经 npm 转一手的实测形状:status=1 + ENOBUFS,照样说「没跑完」', () => {
  // 聚合器的前两步都是 npm / npx 起的。2026-09-11 部署那次实测:npm 收到 SIGTERM 后自己以 1 退出,
  // 所以 status=1、signal=null,只有 error 说得出真相 —— 上面那条用的是直接 node 子进程(status=null),覆盖不到。
  const real = { status: 1, signal: null, error: Object.assign(new Error('spawnSync npm ENOBUFS'), { code: 'ENOBUFS' }) };
  const msg = stepFailure('单测', 'npm test', real);
  assert.ok(msg !== null && !/失败于/.test(msg), `status=1 + ENOBUFS 被当成了「跑完了、没过」:${msg}`);
});

test('没跑完而退出码碰巧是 0:**不许算通过** —— 半截输出不能被当成绿', () => {
  // 子进程收到 SIGTERM 后自己干净退出(退出码 0)是完全合法的写法;只看退出码的话这一步会被记成 ✓
  const r = { status: 0, signal: null, error: Object.assign(new Error('spawnSync npx ENOBUFS'), { code: 'ENOBUFS' }) };
  assert.notEqual(stepFailure('并发正确性 E2E', 'npx tsx scripts/e2e-rewards-concurrency.ts', r), null,
    '没跑完的一步因为退出码是 0 被算成了通过 —— 它后半截的断言一条都没跑');
});

test('被信号杀掉(系统内存不足 / 手动终止):点名信号,不说「失败于」', () => {
  const r = node('process.kill(process.pid, "SIGKILL")');
  assert.equal(r.status, null);
  const msg = stepFailure('E2E 共享夹具', 'npx tsx scripts/seed-e2e-fixture.ts', r);
  assert.ok(msg !== null && msg.includes('SIGKILL') && !msg.includes('失败于'), `说明不对:${msg}`);
});

test('命令不存在:说「找不到命令」并带上命令名', () => {
  const r = spawnSync('bs-e2e-no-such-command-xyz', [], { encoding: 'utf8' });
  const msg = stepFailure('typecheck', 'bs-e2e-no-such-command-xyz', r);
  assert.ok(msg !== null && msg.includes('找不到命令') && msg.includes('bs-e2e-no-such-command-xyz'), `说明不对:${msg}`);
});
