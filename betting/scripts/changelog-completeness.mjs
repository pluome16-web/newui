#!/usr/bin/env node
// 共享文档的**提交完整性检查**(教训 L-04,PO 2026-09-04 拍板)。
//
// 要防的是什么:`docs/CHANGELOG.md` / `docs/data-model.md` / `docs/modules.md` 这几份是
// **多个会话同时在写**的。纪律写的是「提交只 `git add` 自己动过的路径」—— 而这条纪律
// 对**同一个文件里别人的 hunk** 无能为力:`git add docs/CHANGELOG.md` 会把文件里所有
// 未提交的段落一起暂存,包括另一条线刚写完还没提交的那一段。
//
// 已经发生三次(同一形态换了三次载体):
//   2026-09-01  `git add -A` 把另一会话的验收协议卷进不相干的提交
//   2026-09-04  归集线整文件 add `docs/CHANGELOG.md`,卷走供应商接入面 T01/T02 两条
//   2026-09-04  `dcf0120` 又卷走 task-14 那条
// 内容都没错,**错的是归属**:CHANGELOG 说"这一批干了 X",而那一批的提交里没有 X 的代码。
// 事后没有任何东西能把它们分开,谁改的、跟哪批代码一起上的,查不回来。
//
// 判据(机器能判的那一半):
//   **本次提交暂存的 CHANGELOG 新增段落里,反引号引用的仓库代码路径,必须全部出现在
//     同一次提交的变更文件集合里。** 有一条不在,就极可能是别人的段落被卷进来了。
//
// 三条实现口径(缺一条它就会变成噪音,而噪音守卫最后一定被关掉):
//   ① **只认 CHANGELOG 里的路径**,不扫 `data-model.md` / `modules.md` 的 AUTO 块 ——
//      那两块是生成物,里面的路径按定义全仓都有,扫它必然满屏误报。
//   ② **仓库里不存在的路径不算违规**,只有"存在但没跟着这次提交"才算 ——
//      否则「删除了 X」「计划中的 Y」这类条目永远过不了。
//   ③ **逃生口 `SKIP_CHANGELOG_CHECK=1` 要显式写,并且在提交说明里留痕**
//      (照 `deploy.mjs` 的 `DEPLOY_SKIP_CHECKS` 那个形状)。留痕是**机器加的**不是人记的:
//      装成 commit-msg 钩子时本脚本会把标记写进提交说明,漏不掉。
//
// 为什么装成 `commit-msg` 而不是 `pre-commit`:pre-commit 那一刻拿不到提交说明,
// 逃生口的留痕就只能靠"人记得写一句" —— 而"靠人记得"正是这条守卫要消灭的东西。
// commit-msg 同样在提交落地之前跑,暂存区已经定稿,判据一字不变。
//
// 用法:
//   node scripts/changelog-completeness.mjs                 # 只检查(npm run check:changelog)
//   node scripts/changelog-completeness.mjs <提交说明文件>   # commit-msg 钩子模式(会写留痕)

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, appendFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { CHANGELOG, SLICE_DIR } from './changelog-slice.mjs';
import { PROJECT_DIR, repoShape, toProjectPaths } from './repo-shape.mjs';

export { CHANGELOG };

/**
 * 哪些文件算 CHANGELOG(2026-09-13 起按体积切片,T05)。新条目照约定写在 `docs/CHANGELOG.md` 的收件区,
 * 但有人直接写进分片也要照样查 —— 只认顶层那一个文件的话,写进分片的段落就整段逃过这道检查。
 */
export function isChangelogFile(p) {
  return p === CHANGELOG || (p.startsWith(`${SLICE_DIR}/`) && p.endsWith('.md'));
}
export const SKIP_ENV = 'SKIP_CHANGELOG_CHECK';
export const SKIP_MARK = '[skip-changelog-check]';

/**
 * 认哪些前缀。**故意不含 `docs/`**:CHANGELOG 条目经常横向引用一份**没有跟着这次改**的
 * 文档(「口径见 `docs/flows.md`」),把它算成违规就是稳定误报 —— 而一栏稳定误报的检查,
 * 下一次就没人看了(与部署说明里那条「去日志里找 CREATE TABLE」同一个教训)。
 * 代码路径没有这个问题:CHANGELOG 引用一个源码文件,几乎总是在说"这次改了它"。
 */
export const CODE_PREFIXES = ['src/', 'test/', 'scripts/', 'prisma/'];

// ── 已知盲区,以及**为什么不去补它**(2026-09-04 实测,别凭感觉推翻)────────────────
//
// 判据只认**带路径前缀**的引用。三次事故里它拦得住第三次(`dcf0120`,实测重放:
// 拦下 `test/providerOnboarding.test.ts` / `test/providerLandings.ts`),**拦不住第二次**
// (`cdf7fbf`:被卷走的 T01/T02 两段引用的是裸文件名 `providerIntegration.ts`,没有 `src/lib/` 前缀)。
//
// 「那就连裸文件名也认(唯一命中时解析成全路径)」这条路**量过了,不走**:
// 拿最近 40 个动过 CHANGELOG 的提交重放 —— 严格版拦 2 个(1 真 1 误),
// 放宽版拦 9 个,多出来的 7 个几乎全是**正当的横向引用**(「照 `tenant.ts` 的写法」
// 「`deploymentConfig.ts` 那条清单」)。约 17% 的误拒率会让这道检查很快被人关掉,
// 而一道被关掉的检查比没有更糟 —— 它还占着"已经防住了"的位置。
//
// 所以现状是明写的取舍:**拦住引用了具体路径的那一类,漏掉只写裸文件名的那一类。**
// 要改进的话,方向不是放宽匹配,是让写 CHANGELOG 的人**引用路径而不是裸文件名**。

/** 从 `git diff --cached` 的原文里取出**新增行**(`+` 开头,排除 `+++` 文件头)。 */
export function addedLines(diffText) {
  return diffText.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1));
}

/**
 * **净新增**的行:新增行按多重集合抵掉同样内容的删除行。
 * 为什么要抵:跑 `scripts/changelog-slice.mjs` 收件或重排分片时,条目从一个文件搬到另一个文件,
 * diff 里是成千上万行「一边删、一边加」—— 只取 `+` 的话,那些历史条目引用的路径全被当成「本次新写的」,
 * 一次正常的重排提交必然被拒。搬运的行两边相抵,真正新写的段落抵不掉,判据不变。
 * 接受的代价:新写的一行与同一次提交里删掉的某行一字不差时会被抵掉(实际上只有空行、分隔行会这样)。
 */
export function netAddedLines(diffText) {
  const removed = new Map();
  const lines = diffText.split('\n');
  for (const l of lines) {
    if (l.startsWith('-') && !l.startsWith('---')) removed.set(l.slice(1), (removed.get(l.slice(1)) ?? 0) + 1);
  }
  const out = [];
  for (const l of addedLines(diffText)) {
    const n = removed.get(l) ?? 0;
    if (n > 0) removed.set(l, n - 1);
    else out.push(l);
  }
  return out;
}

/**
 * 新增段落里被反引号引用的仓库代码路径。
 * 排除通配符(`scripts/e2e-*.ts` 这类是"一族文件"的写法,不是某个具体文件)。
 */
export function citedPaths(text) {
  const out = new Set();
  for (const m of text.matchAll(/`([^`\n]+)`/g)) {
    const tok = m[1].trim();
    if (tok.includes('*') || /\s/.test(tok)) continue;
    if (!CODE_PREFIXES.some((p) => tok.startsWith(p))) continue;
    if (!/\.[a-z0-9]+$/i.test(tok)) continue; // 目录不算(`src/lib/` 这种)
    out.add(tok);
  }
  return [...out].sort();
}

/**
 * 哪几条"提到了、却没跟着这次提交"。
 * `exists` 由调用方注入,便于单测喂真实形状而不碰文件系统(纪律 ②ˣ)。
 */
export function missingFromCommit(cited, changedFiles, exists) {
  const changed = new Set(changedFiles);
  return cited.filter((p) => !changed.has(p) && exists(p));
}

// ── 仓库形状(L-217,2026-12-19 T00d;与 `staged-imports-resolve.mjs` 的 L-215 同一个病、同一份取法)──────
// ⚠️ **原来的取法在「项目在 git 子目录」的仓库里是错的,别改回去。** 原来:git 命令跟着 `process.cwd()` 跑,
// `git diff --cached --name-only` 出的是**相对 git 根**的路径(`betting/docs/CHANGELOG.md`),`isChangelogFile`
// 按**项目根**比(`docs/CHANGELOG.md`)永远判不中 —— 子目录仓库里每一次提交都被判「CHANGELOG 不在本次提交里,跳过」,
// 退出码 0,与「通过」分不出来(临时仓实测:CHANGELOG 引用了存在却没暂存的 `src/lib/a.ts`,子目录形状退出码 0、
// 项目在根的对照仓退出码 1);`existsSync(p)` 按 cwd 解析,钩子从 git 根启动时也落在错的目录。
// 现在:git 命令一律在 `PROJECT_DIR` 里跑(pathspec `-- docs/CHANGELOG.md` 因此按项目解析),暂存路径用
// `toProjectPaths` 去前缀,存在性按 `PROJECT_DIR` 解析。项目在 git 根时前缀为空串,行为与原来逐字节相同。
function git(args) {
  return execFileSync('git', args, { cwd: PROJECT_DIR, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}

export function check() {
  const prefix = repoShape(PROJECT_DIR).prefix;
  const changedFiles = toProjectPaths(prefix, git(['diff', '--cached', '--name-only']).split('\n').map((s) => s.trim()).filter(Boolean));
  if (!changedFiles.some(isChangelogFile)) return { ok: true, skipped: 'CHANGELOG(含分片)不在本次提交里', missing: [] };

  // `--no-renames`:分片改名(止日期变了)要以「整份删 + 整份加」出现,才能被 netAddedLines 相抵;
  // 让 git 按改名折叠的话,取决于相似度阈值,结果不稳定。
  const diff = git(['diff', '--cached', '--no-renames', '-U0', '--', CHANGELOG, SLICE_DIR]);
  const cited = citedPaths(netAddedLines(diff).join('\n'));
  const missing = missingFromCommit(cited, changedFiles, (p) => existsSync(path.join(PROJECT_DIR, p)));
  return { ok: missing.length === 0, cited, missing, changedFiles };
}

function main() {
  const msgFile = process.argv[2];
  const skipping = process.env[SKIP_ENV] === '1';

  if (skipping) {
    // 逃生口的留痕由机器加,不靠人记得(口径 ③)。
    if (msgFile && existsSync(msgFile) && !readFileSync(msgFile, 'utf8').includes(SKIP_MARK)) {
      appendFileSync(msgFile, `\n${SKIP_MARK} 共享文档提交完整性检查被显式跳过(${SKIP_ENV}=1)\n`);
    }
    console.log(`⚠️  ${SKIP_ENV}=1:跳过共享文档提交完整性检查,已在提交说明里留痕 ${SKIP_MARK}`);
    process.exit(0);
  }

  const r = check();
  if (r.skipped) { console.log(`共享文档提交完整性检查:${r.skipped},跳过`); process.exit(0); }
  if (r.ok) {
    console.log(`共享文档提交完整性检查:通过(CHANGELOG 新增段落引用了 ${r.cited.length} 个代码路径,都在本次提交里)`);
    process.exit(0);
  }
  console.error('');
  console.error('✗ 共享文档提交完整性检查未通过 —— 这几条路径写在本次暂存的 CHANGELOG 段落里,却不在本次提交:');
  for (const p of r.missing) console.error(`    ${p}`);
  console.error('');
  console.error('  最可能的原因:`git add docs/CHANGELOG.md` 把**别的会话**还没提交的那一段一起暂存了。');
  console.error('  处理:`git restore --staged docs/CHANGELOG.md`,再用 `git add -p docs/CHANGELOG.md` 只挑自己那一段。');
  console.error(`  确实是自己的段落、而那些文件本来就不在这一批(比如条目在说别处的既有实现):`);
  console.error(`    ${SKIP_ENV}=1 git commit …   # 会自动在提交说明里留下 ${SKIP_MARK}`);
  console.error('');
  process.exit(1);
}

// 作为主模块运行时才跑 main。用 realpath 比对而不是 `argv[1].endsWith(...)`(2026-09-05 task-21 实测):
// 经 `.git/hooks/commit-msg` 软链调起时 argv[1] 是软链的名字 `.git/hooks/commit-msg`,
// 后缀判定为假、main() 静默不跑 —— 按交接文档原来那条 `ln -sf` 装上的钩子,一次检查都没做过。
function isMain() {
  try { return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; }
}
if (isMain()) main();
