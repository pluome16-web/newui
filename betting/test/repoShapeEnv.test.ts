import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { repoShape } from '../scripts/repo-shape.mjs';
import { CLEAN_ENV, gitIn, makeScratch, makeShapeRepo } from './repoShapeFixture';

// `repoShape(projectDir, { env })` 的 `env` 选项(战役 new-ui-v2 T00d 加;`scan-campaign-ledger.mjs` 用它取前缀)。
//
// 为什么要这个选项:git 在 **worktree** 里跑钩子时给子进程设了绝对路径的 `GIT_DIR`(2026-12-19 临时仓实测)。
// 带着它在项目子目录 `betting/` 里跑 `git rev-parse`,git 把 **cwd 当成工作树根** —— 前缀求成空串、git 根求成 `betting/`。
// `scan-campaign-ledger.mjs` 为此一向剥掉 GIT_* 再跑 git;它的前缀取法收敛到这里之后,必须用同一份剥过的环境,
// 否则就把它原来防住的那一种又放回来。下面两条:带 GIT_DIR 时确实会求错(证明剥它是必要的,不是仪式);剥了就对。

const SCRATCH = makeScratch('repo-shape-env');
after(() => rmSync(SCRATCH, { recursive: true, force: true }));
const MAIN = makeShapeRepo(SCRATCH, 'main', true, ['repo-shape.mjs'], { 'src/a.ts': 'export const a = 1;\n' });
const WT = join(SCRATCH, 'wt');
gitIn(MAIN.top, 'worktree', 'add', '-q', '-b', 'wt', WT);
const WT_GIT_DIR = join(MAIN.top, '.git', 'worktrees', 'wt');

test('env 选项生效:带着 worktree 钩子那样的 GIT_DIR 在 betting/ 里取形状 → 前缀求成空串(这就是要剥它的原因)', () => {
  const s = repoShape(join(WT, 'betting'), { env: { ...CLEAN_ENV, GIT_DIR: WT_GIT_DIR } });
  assert.equal(s.prefix, '', `前置不成立:带 GIT_DIR 时前缀是 ${JSON.stringify(s.prefix)} —— git 行为变了,本文件的理由要重新核`);
});

test('env 选项生效:剥掉 GIT_* 的环境 → 前缀 = betting/、项目根 = worktree/betting', () => {
  const s = repoShape(join(WT, 'betting'), { env: CLEAN_ENV });
  assert.equal(s.prefix, 'betting/');
  assert.equal(s.projectRoot, join(WT, 'betting'));
});
