// 仓库形状的**唯一**取法:项目根 · git 根 · 项目相对 git 根的前缀(战役 new-ui-v2 T00c · L-213 / L-215 / L-216)。
//
// ── 为什么有这一份 ──────────────────────────────────────────────────────────
// 本仓库的历代脚本默认「git 根 = 项目根」。原开发机上确实如此;仓库导入新机器后,项目落在
// 子目录 `betting/`、git 根在上一层,同一个病在一个战役里撞了三次:
//   L-213 取号脚本 `git show <ref>:docs/…` 少前缀 → 静默读到 0 份;
//   L-215 `staged-imports-resolve.mjs` 的 `git diff --cached --name-only` / `:<路径>` 按 git 根出路径,
//         而扫描面按项目根比 → 子目录仓库里**每一次提交都被判「没有暂存代码文件,跳过」**(放过);
//   L-216 `withTestEnv.mjs` 到「主工作树根/.env」找文件,真文件在「主工作树根/betting/.env」。
// 按「同一形态第三次 → 数同类 + 装会红的东西」,各处不再各写一份,统一从这里取。
//
// ── git 哪些输出相对 git 根、哪些相对 cwd(判据,改调用前先对这张表)──────────
//   相对 **cwd**(在项目目录里跑就是项目相对路径):`git ls-files`(只列 cwd 之下)· pathspec 参数(`-- docs/x`)。
//   相对 **git 根**:`git diff --name-only`(不带 `--relative`)· `git log --name-only` · `git ls-tree --full-tree`
//                   · `<rev>:<路径>` 与 `:<路径>`(索引)对象名 · `git rev-parse --show-toplevel`。
//   后一类拿到的路径要用 `toProjectPath` 去前缀;往后一类里**喂**项目相对路径要用 `revPath` 补前缀。
//
// ── 「项目根」怎么定 ─────────────────────────────────────────────────────────
// 调用方传**项目目录**(脚本一律用 `PROJECT_DIR` = 本文件所在 `scripts/` 的上一层),不用 `process.cwd()`:
// commit-msg 钩子由 git 在 **git 根**启动,`npm run` 在项目目录启动,两者 cwd 不同;按脚本位置求才两边一致。
//
// 无 IO 的部分(前缀归一、加/去前缀、主树项目根)是纯函数,`test/repoShape.test.ts` 直接喂;
// 有 IO 的只有 `repoShape()` 一个(三条 `git rev-parse`),同一文件用两种形状的临时仓库各跑一遍。

import { execFileSync } from 'node:child_process';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 本仓库的项目目录(`scripts/` 的上一层)。worktree 里就是该 worktree 的项目目录。 */
export const PROJECT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** `git rev-parse --show-prefix` 的输出 → 规范前缀:项目在 git 根时为 `''`,否则以 `/` 结尾(如 `betting/`)。 */
export function normalizePrefix(raw) {
  const p = String(raw ?? '').trim().replace(/\\/g, '/').replace(/^\.\/+/, '');
  if (p === '' || p === '.' || p === './') return '';
  return p.endsWith('/') ? p : `${p}/`;
}

/** 项目根 = git 根 + 前缀。 */
export function projectRootOf(gitRoot, prefix) {
  const p = normalizePrefix(prefix);
  return p === '' ? resolve(gitRoot) : resolve(gitRoot, p);
}

/** 项目相对路径 → git 根相对路径(喂给 `<rev>:<路径>`、`:<路径>` 用)。 */
export function toRepoPath(prefix, projectPath) {
  return `${normalizePrefix(prefix)}${projectPath}`;
}

/** git 根相对路径 → 项目相对路径;不在项目之下返回 null(调用方据此丢弃,不许当成项目内文件)。 */
export function toProjectPath(prefix, repoPath) {
  const p = normalizePrefix(prefix);
  if (p === '') return repoPath;
  return repoPath.startsWith(p) ? repoPath.slice(p.length) : null;
}

/** 一批 git 根相对路径 → 项目相对路径,项目之外的丢掉。 */
export function toProjectPaths(prefix, repoPaths) {
  const out = [];
  for (const r of repoPaths) {
    const p = toProjectPath(prefix, r);
    if (p !== null && p !== '') out.push(p);
  }
  return out;
}

/** git 对象名:`<rev>:<前缀><项目相对路径>`;`rev` 为空串时是索引(`:<路径>`)。 */
export function revPath(rev, prefix, projectPath) {
  return `${rev}:${toRepoPath(prefix, projectPath)}`;
}

/** `git rev-parse --git-common-dir` 的输出 → 主工作树根;拿不到(裸仓库等)返回 null。 */
export function mainWorktreeRootOf(commonDir, cwd) {
  const abs = resolve(cwd, String(commonDir).trim());
  return basename(abs) === '.git' ? dirname(abs) : null;
}

/** 主工作树里**本项目**的根 = 主工作树根 + 前缀(worktree 与主树的前缀相同)。求不出返回 null。 */
export function mainProjectRootOf(commonDir, cwd, prefix) {
  const root = mainWorktreeRootOf(commonDir, cwd);
  return root === null ? null : projectRootOf(root, prefix);
}

/**
 * 有 IO 的唯一一处:在 `projectDir` 里跑三条 `git rev-parse`。
 * `env` 可选(T00d 加):调用方自己剥了 `GIT_DIR` 等钩子继承变量的(如 `scan-campaign-ledger.mjs`)把那份环境传进来,
 * 取前缀与它其余 git 命令同一个环境;不传 = 继承 `process.env`,与原来逐字节相同。
 * @returns {{ gitRoot: string, prefix: string, projectRoot: string, mainProjectRoot: string | null }}
 * 不在 git 仓库里会抛(调用方决定是中止还是跳过,这里不猜)。
 */
export function repoShape(projectDir = PROJECT_DIR, { env } = {}) {
  const g = (args) => execFileSync('git', args, { cwd: projectDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...(env ? { env } : {}) });
  const gitRoot = g(['rev-parse', '--show-toplevel']).trim();
  const prefix = normalizePrefix(g(['rev-parse', '--show-prefix']));
  const commonDir = g(['rev-parse', '--git-common-dir']);
  return {
    gitRoot,
    prefix,
    projectRoot: projectRootOf(gitRoot, prefix),
    mainProjectRoot: mainProjectRootOf(commonDir, projectDir, prefix),
  };
}
