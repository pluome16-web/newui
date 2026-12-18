import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

// 源码守卫的**扫描面**,只有这一份。
//
// ── 为什么不能直接用 `git ls-files`(2026-08-05 实测栽了)──────────────────
// `git ls-files` 只列**已被跟踪**的文件。而一批新功能的文件恰恰都是**新增未 add** 的 ——
// 于是所有按它取扫描面的守卫,对这批新代码**一个文件都没扫**。
//
// 这次的实证:密码找回批新加了 3 个玩家页 + 8 个 lib,
// 打包面守卫(`clientBundleSafety`,那可是一次生产停机换来的)、
// 归属回落守卫、以及我当场新写的渲染守卫,**全都扫不到它们**。
// 更糟的是前置断言还是绿的 —— `files.length > 200` 由存量文件撑着,
// 「扫描面塌了」这件事被存量掩盖住了。
//
// 判据推广:**凡是「扫全仓库」的守卫,都要问一句「新加的文件在这个集合里吗」。**
// 按 git 跟踪状态取集合的,答案是「不在」—— 而新代码正是最需要被扫的那部分。
//
// ── 为什么不用裸的目录递归 ────────────────────────────────────────────────
// 递归会扫进 `node_modules` / `.next` / 构建产物。这里的做法是两者相加:
// 已跟踪 ∪ 未跟踪但没被 .gitignore 排除 —— 既包含新文件,又天然排除掉忽略项。
//
// ── 为什么必须带 `-z`(2026-09-07 实测,与上面那次同一个病)────────────────
// `git ls-files` 默认对**非 ASCII 路径**做 C 风格转义并加引号,输出形如:
//     "docs/campaigns/2026-09-07-\346\214\211\345\275\242\346\200\201.../plan.md"
// 这种字符串:① 开头是 `"` 而不是 `d`,过不了调用方的 pattern;
// ② 就算过了也过不了下面的 `existsSync`(磁盘上没有这个字面路径)。
// 于是它们被**静静滤掉** —— 守卫不红,只是少扫。
//
// 实测的量:本仓库 337 个路径带非 ASCII 字符(docs 332 · design-system 5),
// 而战役文档、盘点文档、`docs/法币充值/` 整个目录**全是中文名**。
// `src/` 全是 ASCII,所以 40 多处 `repoFiles(/^src\//…)` 的守卫不受影响;
// 真正被挖空的是**两处 `repoFiles(/./)`** —— `retiredMechanisms`(已退役机制的名字
// 不许活在仓库里)与 `docFacts`(已交付的不许被写成未做),它们要的就是全仓。
//
// `-z` 让 git 输出 NUL 分隔的**原始字节**,不转义也不加引号。
// **两条调用都要带** —— 只改 tracked 那条的话,未跟踪的中文名新文件仍然看不见,
// 而那恰好是上面那段注释里说的「最需要被扫的那部分」。
// 不用 `-c core.quotepath=false` 的理由:它只关掉非 ASCII 的转义,
// 路径里若含引号/换行仍会被引起来;`-z` 是唯一不留边角的那条。
//
// 守卫在 `test/scanFiles.test.ts` —— 有人把 `-z` 改回去,那条会红。

const ROOT = join(__dirname, '..');

/** 跑一次 `git ls-files -z`,按 NUL 切成原始路径(不转义、不加引号)。 */
function lsFiles(args: string[]): string[] {
  const out = execFileSync('git', ['ls-files', '-z', ...args], { cwd: ROOT, encoding: 'utf8' });
  return out.split('\0').filter(Boolean);
}

/**
 * 仓库里「属于源码」的文件清单(相对路径)。
 *
 * 已跟踪 + 未跟踪但未被忽略;**已跟踪但工作区已删的会被剔掉** ——
 * `git ls-files` 照样会列出它们,直接读会 ENOENT,
 * 于是守卫红在一个与它要守的东西完全无关的原因上(2026-08-05 实撞)。
 */
export function repoFiles(pattern: RegExp): string[] {
  const tracked = lsFiles([]);
  // `--others --exclude-standard` = 未跟踪、且不在 .gitignore 里的
  const untracked = lsFiles(['--others', '--exclude-standard']);
  return [...new Set([...tracked, ...untracked])]
    .filter((f) => f && pattern.test(f))
    .filter((f) => existsSync(join(ROOT, f)))
    .sort();
}
