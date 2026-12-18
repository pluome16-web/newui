import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

// 构建时跳过类型检查(2026-09-20)。**省的是 66 秒 / 共 220 秒的构建**。
//
// ── 为什么这是安全的,以及它凭什么安全 ────────────────────────────────────
// CI 的链是 `checks → db → deploy`,每一环都 `needs` 前一环(fail-closed)。
// `checks` 里已经跑过一次类型检查(22 秒,有 tsc 增量缓存),**类型不过根本走不到部署**。
// 而 `next build` 默认会自己再跑一遍(66 秒,无缓存所以更慢)—— 同一件事做两遍。
//
// ⚠️ **它的安全性完全建立在「前面有一道闸」上。** 所以下面钉的不是「跳过」,
// 而是**跳过的那个条件**:
//   ① 判据必须是环境变量,不能是无条件 `true`(无条件 = 本地构建也不查类型了);
//   ② CI 里那个变量只许在 deploy 那一步传;
//   ③ **`deploy` 必须仍然 `needs` 到 `checks`** —— 链一断,前面那道闸就没了,
//      而这个跳过会变成「谁都不查类型」,且不会有任何东西报错。

test('① 判据是环境变量,不是无条件跳过', () => {
  const src = read('next.config.mjs');
  assert.match(src, /typescript: \{ ignoreBuildErrors: process\.env\.CI_TYPECHECKED === '1' \}/,
    '构建时的类型检查判据被改了 —— 写成 `ignoreBuildErrors: true` 的话,'
    + '本地 `npm run build` 也不再查类型,而本地没有「前面那道闸」');
  assert.doesNotMatch(src, /ignoreBuildErrors:\s*true/,
    '出现了无条件跳过');
});

test('② 那个变量只在 CI 的 deploy 步传,Dockerfile 默认不传', () => {
  const df = read('Dockerfile');
  assert.match(df, /ARG CI_TYPECHECKED=""/,
    'Dockerfile 里那个 ARG 给了非空默认值 —— 任何 `docker build` 都会跳过类型检查');
  assert.match(df, /RUN CI_TYPECHECKED="\$CI_TYPECHECKED" npx next build/,
    '构建那行没有把 ARG 传给 next build');
  const wf = read('.gitea/workflows/deploy.yml');
  assert.match(wf, /--build-arg CI_TYPECHECKED=1/, 'CI 没有传这个 build-arg —— 那 66 秒白省了');
});

test('③ **链不许断**:deploy 仍要 needs 到 checks(跳过的前提就是它)', () => {
  const wf = read('.gitea/workflows/deploy.yml');
  // deploy needs db,db needs checks —— 两段都要在,断任何一段前置闸就没了
  assert.match(wf, /\n {2}db:\n(?:.*\n)*? {4}needs: checks/,
    'db 不再 needs checks —— 测试红了也会去动生产库结构,而且类型检查的前置也没了');
  assert.match(wf, /\n {2}deploy:\n(?:.*\n)*? {4}needs: db/,
    'deploy 不再 needs db —— 构建跳过类型检查的前提(前面查过)当场不成立,'
    + '而它不会有任何报错,只会在某次类型错误上线之后才发现');
});

test('④ checks 里**真的跑了** typecheck(跳过的那一遍是它替的)', () => {
  const wf = read('.gitea/workflows/deploy.yml');
  // ⚠️ **第一版钉的是步骤名 `name: 类型检查`,证伪时没红** ——
  // 把它改成「类型检查X」之后子串仍然命中(`includes` 语义)。
  // 那是本仓库栽过的同一个坑:**按名字匹配前先问「这个名字是不是别的名字的前缀」**。
  // 更要紧的是,即使名字对得上也证明不了什么 —— 步骤叫什么不重要,
  // **重要的是那条命令真的在链上跑**。所以改钉命令本身。
  assert.match(wf, /run: npm run typecheck\n/,
    'CI 链里不再跑 `npm run typecheck` —— 而构建那一遍已经跳过,现在全链一次都不查类型,'
    + '类型错误会一路上线,且不会有任何东西报错');
  // 而且它必须在 **checks** 这个 job 里(跳过的前提是「部署之前已经查过」)。
  const checksJob = wf.slice(wf.indexOf('\n  checks:'), wf.indexOf('\n  db:'));
  assert.ok(checksJob.length > 200, '前置:没切到 checks job,守卫失去目标');
  assert.match(checksJob, /run: npm run typecheck/,
    'typecheck 不在 checks job 里了 —— 它若挪到 deploy 之后,前置闸就成了空话');
});
