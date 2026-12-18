import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, realpathSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  normalizePrefix, projectRootOf, toRepoPath, toProjectPath, toProjectPaths, revPath,
  mainWorktreeRootOf, mainProjectRootOf, repoShape, PROJECT_DIR,
} from '../scripts/repo-shape.mjs';

// 仓库形状的唯一取法(`scripts/repo-shape.mjs`)的守卫 —— 战役 new-ui-v2 T00c(L-213 · L-215 · L-216)。
//
// 防的形态:脚本默认「git 根 = 项目根」。本仓库导入后项目在子目录 `betting/`,同一个病在一个战役里撞了三次
// (取号脚本静默读到 0 份 · 提交检查恒放过 · 测试库包装找不到 .env)。每一次在「项目在根」的仓库里都是绿的,
// 所以这里**两种形状都建一个临时 git 仓库**各断一遍,哪一种退回去都当场红:
//   · 根形状:项目就是 git 根(原开发机的形状);
//   · 子目录形状:git 根在上一层、项目在 `betting/`(本仓库现在的形状)。
// 临时仓库建在系统临时目录的子目录里,跑完删;不在本仓库里 `git init`。

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'repo-shape-')));
after(() => rmSync(SCRATCH, { recursive: true, force: true }));

// 测试进程可能跑在 git 钩子里,继承来的 GIT_DIR / GIT_INDEX_FILE 会把临时仓库的命令指回本仓库。
const CLEAN_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))) as NodeJS.ProcessEnv;
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'init.defaultBranch=main', ...args], {
    cwd, encoding: 'utf8', env: CLEAN_ENV, stdio: ['ignore', 'pipe', 'pipe'],
  });

/** 建一个临时仓库;`sub` 为真时项目在 `betting/` 子目录。返回 git 根与项目目录(均为 realpath)。 */
function makeRepo(name: string, sub: boolean): { top: string; proj: string } {
  const top = join(SCRATCH, name);
  const proj = sub ? join(top, 'betting') : top;
  mkdirSync(join(proj, 'scripts'), { recursive: true });
  mkdirSync(join(proj, 'src'), { recursive: true });
  git(top, 'init', '-q');
  // 被测脚本原样拷进去:它们按**自己所在位置**求项目目录,这正是要验的那一半。
  for (const f of ['repo-shape.mjs', 'staged-imports-resolve.mjs']) copyFileSync(join(PROJECT_DIR, 'scripts', f), join(proj, 'scripts', f));
  writeFileSync(join(proj, 'src', 'ok.ts'), 'export const ok = 1;\n');
  git(top, 'add', '-A');
  git(top, 'commit', '-q', '-m', 'init');
  return { top, proj };
}

const ROOT_SHAPE = makeRepo('root-shape', false);
const SUB_SHAPE = makeRepo('sub-shape', true);

// ── 四条:两种形状 × 「项目根」「前缀」各一条(不合并,哪一个值错都单独点名)──────────

test('根形状:项目根 = git 根', () => {
  assert.equal(repoShape(ROOT_SHAPE.proj).projectRoot, ROOT_SHAPE.proj);
});

test('根形状:前缀 = 空串', () => {
  assert.equal(repoShape(ROOT_SHAPE.proj).prefix, '');
});

test('子目录形状:项目根 = git 根/betting(不是 git 根)', () => {
  const s = repoShape(SUB_SHAPE.proj);
  assert.equal(s.gitRoot, SUB_SHAPE.top, '前置:git 根应在项目上一层');
  assert.equal(s.projectRoot, SUB_SHAPE.proj, `项目根求成了 ${s.projectRoot} —— 又把 git 根当成项目根了`);
});

test('子目录形状:前缀 = betting/', () => {
  assert.equal(repoShape(SUB_SHAPE.proj).prefix, 'betting/', '前缀丢了 —— `<rev>:<路径>` / `:<路径>` / `--name-only` 的输出将全部错位');
});

// ── 主工作树里的项目根(withTestEnv 找 .env 的地方,L-216)────────────────────────────

test('子目录形状的 worktree:主树项目根 = 主工作树根/betting(.env 在那里,不在主工作树根)', () => {
  const wt = join(SCRATCH, 'sub-shape-wt');
  git(SUB_SHAPE.top, 'worktree', 'add', '-q', '-b', 'wt', wt);
  const s = repoShape(join(wt, 'betting'));
  assert.equal(s.prefix, 'betting/');
  assert.equal(s.projectRoot, join(wt, 'betting'), 'worktree 自己的项目根');
  assert.equal(s.mainProjectRoot, SUB_SHAPE.proj, `主树项目根求成了 ${s.mainProjectRoot}`);
});

test('根形状:主树项目根 = 主工作树根', () => {
  assert.equal(repoShape(ROOT_SHAPE.proj).mainProjectRoot, ROOT_SHAPE.top);
});

// ── 端到端:提交检查在两种形状下都要拒「import 指向不存在的文件」(L-215 的真缺陷)────────
// 改前实测:子目录形状下它把一切提交判成「没有暂存代码文件,跳过」,退出码 0 —— 对所有提交恒放过。
// 两种 cwd 都要跑:`npm run check:imports` 在项目目录启动,commit-msg 钩子由 git 在 git 根启动。

function stageBadImport(repo: { top: string; proj: string }): void {
  writeFileSync(join(repo.proj, 'src', 'bad.ts'), "import { x } from './missing';\nexport const y = x;\n");
  git(repo.top, 'add', '-A');
}

for (const [label, repo] of [['根形状', ROOT_SHAPE], ['子目录形状', SUB_SHAPE]] as const) {
  test(`提交检查 · ${label}:import 指向不存在的文件 → 拒(项目目录与 git 根两种 cwd)`, () => {
    stageBadImport(repo);
    for (const cwd of [repo.proj, repo.top]) {
      const r = spawnSync(process.execPath, [join(repo.proj, 'scripts', 'staged-imports-resolve.mjs')], { cwd, encoding: 'utf8', env: CLEAN_ENV });
      assert.equal(r.status, 1, `cwd=${cwd} 退出码 ${r.status},输出:${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /src\/bad\.ts {2}→ {2}'\.\/missing'/, `没点名那条坏 import:${r.stderr}`);
    }
    git(repo.top, 'rm', '-q', '--cached', '-f', join(repo.proj, 'src', 'bad.ts'));
  });
}

// ── 纯函数 ────────────────────────────────────────────────────────────────────

test('normalizePrefix:空 / 点 → 空串;有值一律以 / 结尾', () => {
  for (const raw of ['', '\n', '.', './', undefined]) assert.equal(normalizePrefix(raw), '', String(raw));
  assert.equal(normalizePrefix('betting/\n'), 'betting/');
  assert.equal(normalizePrefix('betting'), 'betting/');
  assert.equal(normalizePrefix('a/b/'), 'a/b/');
});

test('加 / 去前缀:两个方向互逆;项目之外的路径去前缀得 null(不许当成项目内文件)', () => {
  assert.equal(toRepoPath('betting/', 'src/a.ts'), 'betting/src/a.ts');
  assert.equal(toRepoPath('', 'src/a.ts'), 'src/a.ts');
  assert.equal(toProjectPath('betting/', 'betting/src/a.ts'), 'src/a.ts');
  assert.equal(toProjectPath('betting/', 'other/src/a.ts'), null);
  assert.equal(toProjectPath('betting/', 'bettingx/src/a.ts'), null, '前缀要整段匹配');
  assert.equal(toProjectPath('', 'src/a.ts'), 'src/a.ts');
  assert.deepEqual(toProjectPaths('betting/', ['betting/src/a.ts', 'README.md', 'betting/test/b.ts']), ['src/a.ts', 'test/b.ts']);
  assert.equal(revPath('HEAD', 'betting/', 'src/a.ts'), 'HEAD:betting/src/a.ts');
  assert.equal(revPath('', 'betting/', 'src/a.ts'), ':betting/src/a.ts', 'rev 为空 = 索引');
  assert.equal(projectRootOf('/r', 'betting/'), '/r/betting');
  assert.equal(projectRootOf('/r', ''), '/r');
});

test('主树根:git-common-dir 推主工作树根;裸仓库返回 null;主树项目根补前缀', () => {
  assert.equal(mainWorktreeRootOf('/repo/main/.git\n', '/anywhere'), '/repo/main');
  assert.equal(mainWorktreeRootOf('../.git', '/repo/main/betting'), '/repo/main', '相对路径按 cwd 解');
  assert.equal(mainWorktreeRootOf('/repo/bare.git', '/x'), null);
  assert.equal(mainProjectRootOf('/repo/main/.git', '/x', 'betting/'), '/repo/main/betting');
  assert.equal(mainProjectRootOf('/repo/main/.git', '/x', ''), '/repo/main');
  assert.equal(mainProjectRootOf('/repo/bare.git', '/x', 'betting/'), null);
});

test('本仓库自己:PROJECT_DIR 就是 repoShape 求出的项目根(两份取法对得上)', () => {
  const s = repoShape(PROJECT_DIR);
  assert.equal(s.projectRoot, realpathSync(PROJECT_DIR));
  assert.equal(join(s.gitRoot, s.prefix), join(realpathSync(PROJECT_DIR), '/'));
});
