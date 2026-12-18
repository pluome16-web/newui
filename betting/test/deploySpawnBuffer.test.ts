import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import * as spawnMod from '../scripts/deploySpawn.mjs';
import { SPAWN_MAX_BUFFER, abortReason, precheckFailure, buildFailure } from '../scripts/deploySpawn.mjs';
import { regionFrom } from './sliceAt';
import { syncCalls } from './syncCalls';

// ── 部署脚本收子进程输出:上限要写,「没跑完」不许说成「没过」(2026-09-11 实撞)────
//
// `npm run deploy` 的前置检查报「单测 未通过 —— 实例没有停」,而同一棵树上 `npm test`
// 是 4564/4564 全绿:`spawnSync` 没写 `maxBuffer`,默认 1MB,而 `npm test` 的输出那天是
// 1,050,182 字节 —— 塞满缓冲区时子进程被杀(ENOBUFS),退出码不是 0,被判成「未通过」。
// 测试数只会涨,不修的话之后每一次部署都会被挡;而报错文案把人引向「测试坏了」。
//
// 本文件两半:
//   ① **结构**:deploy.mjs 里每一处同步子进程都带 `maxBuffer: SPAWN_MAX_BUFFER`,逐处点名;
//   ② **行为**:把真的子进程结果(真撞 ENOBUFS / 真退出 1 / 真被信号杀 / 命令不存在)喂给
//      判定函数,断言「没跑完」与「没过」说成两句话 —— grep 源码证明不了判得对(纪律 ②ˣ)。

const DEPLOY = 'scripts/deploy.mjs';
const deploySrc = () => readFileSync(DEPLOY, 'utf8');

// ── ① 结构 ────────────────────────────────────────────────────────────────

test('deploy.mjs 里**每一处**同步子进程都带 `maxBuffer: SPAWN_MAX_BUFFER` —— 不写就是 1MB,输出一超就被杀', () => {
  const calls = syncCalls(deploySrc(), DEPLOY);
  // 前置断言:扫描面没塌。只断言数量会被存量掩盖(纪律 ②ᶻ″),所以承重的几处逐个点名要在
  const SITES: [string, RegExp][] = [
    ['工作树干净核对的 git status', /'status', '--porcelain'/],
    ['前置检查(typecheck / 单测 / 文档生成)', /spawnSync\('npm', args,/],
    ['构建', /'run', 'build'/],
    ['停机前找本仓 next 进程(pgrep)', /pgrep/],
    ['按工作目录过滤进程(lsof)', /lsof/],
  ];
  for (const [name, re] of SITES) {
    assert.ok(calls.some((c) => re.test(c.text)), `前置断言:没扫到「${name}」那一处调用 —— 守卫已失去目标,不是代码没问题`);
  }
  // 判据比「带 encoding 的才要」宽一档:不写 encoding 时输出照样被收集、照样受 1MB 上限,
  // 只是拿到的是 Buffer。按 encoding 判的话,把 encoding 删掉就能绕开守卫而缺陷原样还在。
  const bad = calls.filter((c) => !/\bmaxBuffer:\s*SPAWN_MAX_BUFFER\b/.test(c.text));
  assert.deepEqual(
    bad.map((c) => `${DEPLOY}:${c.line} ${c.text.replace(/\s+/g, ' ').slice(0, 110)}`), [],
    '这几处同步子进程没带 `maxBuffer: SPAWN_MAX_BUFFER`(逐处列在上面)——\n'
    + '不写就是 Node 默认的 1MB:输出一超过子进程就被杀掉、退出码不是 0,前置检查会把它说成「未通过」\n'
    + '(2026-09-11 实撞:npm test 输出 1,050,182 字节,全绿的单测被报成未通过)。\n'
    + '上限只从 deploySpawn.mjs 取,别在这里手写数字;选项也要写在调用处,不要藏进变量 —— 守卫看的是调用那一段。',
  );
});

test('deploy.mjs 从 deploySpawn.mjs 引的每个名字都真的导出了 —— 引错一个,部署在第一行就崩', () => {
  const src = deploySrc();
  const m = src.match(/import\s*\{([^}]+)\}\s*from\s*'\.\/deploySpawn\.mjs'/);
  assert.ok(m, 'deploy.mjs 没从 deploySpawn.mjs 引东西 —— 上限与失败说明都没接上');
  const names = m[1].split(',').map((s) => s.trim()).filter(Boolean);
  for (const n of ['SPAWN_MAX_BUFFER', 'precheckFailure', 'buildFailure']) {
    assert.ok(names.includes(n), `deploy.mjs 没引 ${n}`);
  }
  const exported = Object.keys(spawnMod);
  for (const n of names) assert.ok(exported.includes(n), `deploy.mjs 引了 ${n},而 deploySpawn.mjs 没导出它`);
});

// 接线(纪律 ②⁗ / ②⁷):两处失败分支各钉一条,不合并 —— 合并的话接回旧文案的那一处照样绿
test('接线:前置检查失败时用 `precheckFailure` 出说明', () => {
  const seg = regionFrom(deploySrc(), "step('前置检查", "step('停止本机 next 实例')", '前置检查失败说明');
  // 中间那个参数是复跑命令(本身带括号,如 `args.join(' ')`),所以不用 [^)]* 去跨它
  assert.match(seg, /die\(precheckFailure\(label, [\s\S]*?, c\)\);/,
    '前置检查的失败分支没走 precheckFailure —— 「没跑完」又会被说成「未通过」');
  assert.doesNotMatch(seg, /未通过/, '前置检查里又手写了「未通过」—— 那句话只能由 precheckFailure 在确认子进程跑完之后说');
});

test('接线:构建失败时用 `buildFailure` 出说明', () => {
  const seg = regionFrom(deploySrc(), "step('构建", 'const buildAt', '构建失败说明');
  assert.match(seg, /die\(buildFailure\(b\)\)/, '构建的失败分支没走 buildFailure —— 被杀掉的构建又会被说成「构建失败」');
});

// ── ② 行为:喂真的子进程结果 ──────────────────────────────────────────────

const node = (code: string, opts: Parameters<typeof spawnSync>[2] = {}) =>
  spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', ...opts });

// 默认上限 1MB;写略多于 1MB,与 2026-09-11 那次(1,050,182 字节)同一个形状
const OVER_DEFAULT = 'process.stdout.write("x".repeat(1100000))';

test('对照组:不写 maxBuffer 时,略超 1MB 的输出会让子进程被杀(ENOBUFS)—— 这就是那次事故的机制', () => {
  const r = node(OVER_DEFAULT);
  assert.equal(r.status, null, '不写上限也跑完了 —— Node 的默认上限变了?这条对照组要重新核');
  assert.equal((r.error as NodeJS.ErrnoException | undefined)?.code, 'ENOBUFS', '没撞出 ENOBUFS,对照组不成立');
});

test('带上 SPAWN_MAX_BUFFER 后,几 MB 的输出完整收回、status 为 0', () => {
  const r = node('process.stdout.write("x".repeat(3 * 1024 * 1024))', { maxBuffer: SPAWN_MAX_BUFFER });
  assert.equal(r.status, 0, `带了上限仍没跑完:${String(r.error)}`);
  assert.equal(r.stdout.length, 3 * 1024 * 1024, '输出没收全');
  assert.ok(SPAWN_MAX_BUFFER >= 64 * 1024 * 1024, `上限只有 ${SPAWN_MAX_BUFFER} 字节 —— npm test 的输出已约 1MB 且只会涨,余量太小`);
});

test('输出超上限:说「没跑完 / 缓冲上限」,**不许说「未通过」**,并给出复跑命令', () => {
  const r = node(OVER_DEFAULT);
  const why = abortReason(r);
  assert.ok(why !== null, '撞了 ENOBUFS 却被当成跑完了');
  // 这条排在「缓冲上限」前面:先判了 signal 时两条都会红,排前面的才能把根因说出来
  assert.doesNotMatch(why, /信号/, 'ENOBUFS 时 signal 也有值 —— 先判了 signal,原因被说成「被信号杀掉」');
  assert.match(why, /缓冲上限/, `撞了 ENOBUFS,原因却没说是输出超过缓冲上限:${why}`);
  const msg = precheckFailure('单测', 'npm test', r);
  assert.match(msg, /单测 没跑完/);
  assert.doesNotMatch(msg, /未通过/, '被杀掉的子进程被说成了「未通过」—— 正是 2026-09-11 那句误导');
  assert.match(msg, /实例没有停/, '前置检查在停机之前,要说清线上还在跑');
  assert.match(msg, /`npm test`/, '没给复跑命令 —— 人判断不了是脚本的问题还是代码的问题');
});

test('经 npm 转一手的真实形状:退出码是 1 而不是 null,照样要说「没跑完」', () => {
  // 2026-09-11 用部署脚本那一行原样跑 `npm test`(不写上限)实测拿到的结果:npm 收到 SIGTERM 后
  // 自己以 1 退出,所以 status=1、signal=null,只有 error 说得出真相。先看 status 的判定会把它说成「未通过」。
  // 上面几条用的是直接 node 子进程(status=null),覆盖不到这个形状 —— 所以按实测值单独喂一次。
  const real = { status: 1, signal: null, error: Object.assign(new Error('spawnSync npm ENOBUFS'), { code: 'ENOBUFS' }) };
  assert.ok(abortReason(real) !== null, 'status=1 + ENOBUFS 被当成了「跑完了、没过」—— 正是那次部署实际拿到的形状');
  assert.doesNotMatch(precheckFailure('单测', 'npm test', real), /未通过/);
});

test('正常跑完、退出码非 0:照旧说「未通过」—— 真红不许被说成「没跑完」', () => {
  const r = node('process.exit(1)');
  assert.equal(r.status, 1);
  assert.equal(abortReason(r), null, '跑完了的子进程被当成了没跑完 —— 真的红会被读成「脚本的问题」');
  const msg = precheckFailure('typecheck', 'npm run typecheck', r);
  assert.match(msg, /^typecheck 未通过 —— \*\*实例没有停/);
  assert.match(msg, /DEPLOY_SKIP_CHECKS=1/);
});

test('被信号杀掉(系统内存不足 / 手动终止):点名信号,不说「未通过」', () => {
  const r = node('process.kill(process.pid, "SIGKILL")');
  assert.equal(r.status, null);
  const why = abortReason(r);
  assert.ok(why !== null && why.includes('SIGKILL'), `原因没点名信号:${why}`);
  assert.doesNotMatch(precheckFailure('文档生成', 'npm run prebuild', r), /未通过/);
});

test('命令不存在:说「找不到命令」并带上命令名', () => {
  const r = spawnSync('bs-deploy-no-such-command-xyz', [], { encoding: 'utf8' });
  const why = abortReason(r);
  assert.ok(why !== null && why.includes('bs-deploy-no-such-command-xyz') && why.includes('找不到命令'), `原因不对:${why}`);
});

test('构建那一步在停机**之后**:两种失败都说「线上保持停机」,绝不能说「实例没有停」', () => {
  const failed = buildFailure(node('process.exit(2)'));
  const aborted = buildFailure(node(OVER_DEFAULT));
  assert.match(failed, /^构建失败 —— 未启动任何实例,线上保持停机状态/);
  assert.match(aborted, /^构建没跑完 —— .*缓冲上限/);
  for (const m of [failed, aborted]) {
    assert.match(m, /线上保持停机/);
    assert.doesNotMatch(m, /实例没有停/, '构建时实例已经停了,这句话是假的 —— 会让人以为线上还在跑');
  }
});
