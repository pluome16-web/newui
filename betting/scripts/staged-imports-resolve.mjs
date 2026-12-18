#!/usr/bin/env node
// 暂存文件的 import 必须能在**索引**里解析(教训 L-16,PO 2026-09-05 定「开 L-16 守卫的小单」)。
//
// 要防的是什么:`git commit` 交的是索引,而人核的是工作树。2026-09-05 提交 `3082b59`
// 漏了两个新增文件(`src/lib/clientIpSpec.ts` 与它的守卫),而同一提交里的 `src/lib/clientIp.ts`
// 已经 `import … from './clientIpSpec'`。本地四项全绿 —— 文件就在树里,typecheck 当然找得到;
// 干净 checkout 上 typecheck 必红。master 坏了两个半小时,由另一会话 `46ca3ec` 补上。
// 与 L-04(CHANGELOG 卷进别人的段落)同一族:核实的对象错了,核的是工作树不是提交。
//
// 判据(机器能判的那一半):
//   **本次暂存的代码文件里,相对路径 / `@/` 别名 import 指向的模块,必须能在
//     `git ls-files`(= 提交后会存在的文件集)里找到。** 找不到就拒绝提交。
//   读的是**暂存内容**(`git show :<path>`),不是工作树 —— 工作树里的那份可能与要提交的不同。
//
// 拒绝时分两种话说(处理动作不一样):
//   · 目标在工作树里存在、但不在索引 → 「新增文件没 `git add`」,直接给出 `git add <那个文件>`(L-16 的形态);
//   · 哪儿都没有 → 「import 指向不存在的文件」(拼错了名字,或者删了文件没删引用)。
//
// 三条实现口径:
//   ① **只认 `./` `../` `@/` 三种前缀**。裸包名(`react` `zod` `server-only` `node:fs`)一律不管 ——
//      它们由 `node_modules` 提供,不是这道守卫的事。
//   ② **只认语句位置的 import/export**(行首是 `import` / `export` / `}` / `from`),
//      不认字符串或注释里的例句。全仓有几处测试把 `"import { c } from './real-one'"` 当**数据**喂给别的守卫,
//      按全文 grep 会把它们当真 import 去解析、必然误拒 —— 而稳定误拒的检查,下一次就被人关掉了。
//      「字符串里的例句」有**两半**:单行字符串由 `insideStringLiteral` 认,跨行的模板字符串由
//      `advanceTemplateStack` 认 —— 第二半是 2026-09-12 补的,补之前那一半缺着,见它头上的注释。
//   ③ **逃生口 `SKIP_IMPORT_CHECK=1` 要显式写,并且在提交说明里留痕**(照 L-04 的 `SKIP_MARK` 形状)。
//      留痕是机器加的不是人记的,所以同样装成 commit-msg。
//
// 为什么装成 `commit-msg` 而不是 `pre-commit`:pre-commit 那一刻拿不到提交说明,
// 逃生口的留痕就只能靠"人记得写一句" —— 而"靠人记得"正是这条守卫要消灭的东西。
// commit-msg 同样在提交落地之前跑,暂存区已经定稿,判据一字不变。
//
// 用法:
//   node scripts/staged-imports-resolve.mjs                 # 只检查(npm run check:imports)
//   node scripts/staged-imports-resolve.mjs <提交说明文件>   # commit-msg 钩子模式(会写留痕)
//   一般不直接装它:交接文档 §3 装的是统一入口 `scripts/commit-msg-checks.mjs`(一次装两道)。

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, appendFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { PROJECT_DIR, repoShape, revPath, toProjectPaths } from './repo-shape.mjs';

export const SKIP_ENV = 'SKIP_IMPORT_CHECK';
export const SKIP_MARK = '[skip-import-check]';

/** 扫描面:这几个目录下、这几种后缀的暂存文件。`docs/` `prisma/` 有意不扫(那里没有 TS 模块图)。 */
export const SCAN_PREFIXES = ['src/', 'test/', 'scripts/'];
export const SCAN_EXTS = ['.ts', '.tsx', '.mjs', '.js'];

/** `@/*` → `./src/*`(`tsconfig.json` 的 `paths`)。 */
export const ALIAS_PREFIX = '@/';
export const ALIAS_ROOT = 'src/';

// ── 解析只做几个候选,**不是**完整的 module resolution ──────────────────────────────
//
// 候选 = 原样 · +.ts +.tsx +.js +.mjs +.d.ts · /index.ts /index.tsx;specifier 以 `.js` 结尾时另试换成 `.ts` / `.tsx`
// (TS 惯例,当前 0 处但便宜)。全仓实测形态(2026-09-05):
//   相对 import/export-from 1956 · @/ 别名 1833 · 副作用 import 相对 2(都是 .css,原样候选即可命中)·
//   动态 import 51 · require(相对) 0 · 带扩展名的相对 import 只有 3 处,全是 .mjs
// 这几个候选覆盖全部形态。**它会漏什么,明写**:
//   · `tsconfig` 里除 `@/` 之外的任何 paths 别名(当前没有第二个);
//   · `package.json` 的 `exports` / `imports`(`#internal` 那类子路径映射,当前 0 处);
//   · `.json` / `.node` / `.wasm` 之类 TS 之外的解析规则 —— 原样候选能命中带后缀的写法,不带后缀的漏;
//   · `require()`(当前 0 处)与 `import x = require()`;
//   · 写在**续行**上的 `from`(`import { a }\n  from './x'` 这种,行首既不是 import 也不是 `}`)—— 口径②的代价。
//   · 动态 `import(` 同一行前面出现过撇号的写法(`"it's"; await import('./x')`)—— 会被当成字符串里的例句,口径②的另一半代价。
//   · `advanceTemplateStack` 把模板文本与代码分开时用的是**逐行的小状态机**,不是真词法分析器:
//     行内 `//` 注释、正则字面量(含字符类里的 `/`)都认,但反引号落在更冷僻的位置(比如跨行的
//     JSX 文本)时仍可能判错 —— 判错的方向是把后面几行当成模板内容,即**少拦**。
// 漏掉的形态都是**少拦一次**(退回到 CI 干净 checkout 的 typecheck 会红),不会多拦;
// 而多拦一次的代价是这道检查被关掉。要扩候选之前先数同类,别凭感觉加。
export const CANDIDATE_SUFFIXES = ['', '.ts', '.tsx', '.js', '.mjs', '.d.ts', '/index.ts', '/index.tsx'];

export function isScanned(file) {
  return SCAN_PREFIXES.some((p) => file.startsWith(p)) && SCAN_EXTS.some((e) => file.endsWith(e));
}

/** 去掉块注释与整行 `//` 注释;不碰行内 `//`(URL 里常有),口径②的行首规则已经把注释行挡在外面了。 */
export function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''))
    .split('\n')
    .filter((l) => !/^\s*\/\//.test(l))
    .join('\n');
}

// 行首四种形态里 `}` 后面不能接 `\b`:`}` 与空格都是非单词字符,中间没有边界,多行 import 的末行会整条漏掉
//(第一版就是这么写的,单测②当场红;而真实文件那条①没红 —— 它还有一行 `export {…} from` 指向同一个文件,去重后盖住了)。
const STATEMENT_FROM = /^\s*(?:(?:import|export|from)\b|\})[^'"\n]*?\bfrom\s*['"]([^'"\n]+)['"]/;
const STATEMENT_FROM_ONLY = /^\s*from\s*['"]([^'"\n]+)['"]/;
const SIDE_EFFECT = /^\s*import\s*['"]([^'"\n]+)['"]/;
const DYNAMIC = /\bimport\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g;

/**
 * 动态 import 没有「行首」可锚,口径②对它的那一半改成看**同一行前面的引号**:
 * `import(` 之前有奇数个未转义的引号 = 它在字符串字面量里,是例句不是语句。
 * 本单自己的单测就撞上了这条:`"  const { y } = await import('./dynamic');"` 是喂给提取函数的**数据**,
 * 而这个测试文件本身也在扫描面里 —— 第一版把它当真 import 去解析,统一入口当场拒了本单自己的提交。
 * 会漏什么(少拦,不会多拦):同一行 `import(` 之前出现过撇号(`"it's"` 这类)的真动态 import。
 */
function insideStringLiteral(prefix) {
  const odd = (re) => ((prefix.match(re) || []).length % 2) === 1;
  return odd(/(?<!\\)"/g) || odd(/(?<!\\)'/g) || odd(/(?<!\\)`/g);
}

/**
 * 口径②的另一半:**跨行的模板字符串**。
 *
 * ⚠️ **原来的判定是错的,别改回去。** 它只处理了**单行**字符串(上面那个 `insideStringLiteral`
 * 看的是同一行 `import(` 前面的引号奇偶),而行首规则(`STATEMENT_FROM` 那三条)是**逐行**匹配的 ——
 * 多行模板字符串里的例句,每一行都独立地以 `import` 开头,行首规则完全看不出它在反引号里面,
 * 于是被当成语句。2026-09-12 实撞:`scripts/scan-zod-strip.mjs` 的自检把一段假接口源码写进
 * 模板字符串当样例,里面那句 `import { saveFx, type FxConfig } from '@/lib/fx';` 被当成脚本
 * 自己的 import 去解析,守卫⑨「零误拒」当场红、提交被拒 —— 而文件头第 23 行早就承诺了
 * 「不认字符串或注释里的例句」。**稳定误拒的检查下一次就被人关掉了**,那正是口径②存在的理由。
 *
 * 做法:逐行推进一个小状态机,**跨行只有「模板文本」这一种状态需要保留** —— 单双引号字符串
 * 不能跨行,行内消费掉就行。判据落在**行开始时**的状态上:那一刻在模板文本里 = 这一行的行首
 * 不是语句位置,整行不提取(三条行首规则与动态 import 一并跳过)。
 * `${…}` 插值里的内容是**代码**(真能写 import),所以插值单独压一层,并跟着数大括号深度 ——
 * 不数的话 `${ f({a:1}) }` 里那个 `}` 会提前收口,后面的模板文本被当成代码。
 *
 * **反引号不是只出现在模板里**,所以代码区还得认两样东西 —— 这两条是实测逼出来的,别删:
 *   · **正则字面量**:`test/gameHall.test.ts:167` 有 `/href={` + 反引号 + `#cat-/`,那个反引号落单。
 *     第一版没认正则,状态从那行起就卡在「模板内」,**把同文件后面一条真的动态 import 漏掉了**
 *     (全仓实测 4832 → 4830,两个文件各少一条)。写这条注释时我先写的是「正则里的反引号全仓 0 处」,
 *     没数就写 —— 实测当场打脸,数一遍才是判据(纪律 ①)。
 *   · **行内 `//` 注释**:`stripComments` 只滤整行注释,行内的还在,里面落单的反引号同样会卡住状态。
 * 块注释不用管(`stripComments` 已抹成空白),整行注释也不用(已滤掉)—— 状态与提取跑在同一份
 * 文本上,两边自洽。反过来在**原文**上跟踪才危险:中文注释里一个落单的反引号会把后面整份文件判成模板内。
 *
 * 判错时的方向:把后面几行当成模板内容 = **少拦**,与文件头「宁可少拦不可多拦」的取舍一致。
 * 实测(2026-09-12,全仓 1366 个被扫文件):**逐文件提取出的 specifier 数与加这层之前逐条相同**
 * (4832 → 4832),末态没回到零的只有 2 个文件,而且卡住的位置都在该文件最后一条 import 之后。
 * 那两处卡住的成因都不在这里,是 `stripComments` 把 **`test/[星]test.ts` 里那个「斜杠星」** 当成块注释
 * 开头、一路抹到后面某个「星斜杠」,把同一行的闭合反引号抹掉了 —— 既有行为,方向同样是少拦,本单不动它。
 * (这两个记号只能这么写:块注释里出现真的「星斜杠」会把注释提前关掉,而 `node --check` 之外的
 *  任何检查都不一定跑到这个文件 —— 写这段时就撞了一次。)
 *
 * `stack` 原地推进:元素 `'tpl'` = 模板文本里,`{ braces }` = 模板插值里的代码。
 */
function advanceTemplateStack(line, stack) {
  let i = 0;
  let prev = '';                                         // 上一个有意义(非空白)的字符,给 `/` 定性用
  while (i < line.length) {
    const top = stack[stack.length - 1];
    const c = line[i];
    if (top === 'tpl') {
      if (c === '\\') { i += 2; continue; }              // 转义(含 \` )
      if (c === '`') { stack.pop(); i += 1; continue; }
      if (c === '$' && line[i + 1] === '{') { stack.push({ braces: 0 }); i += 2; continue; }
      i += 1; continue;
    }
    // ── 以下是代码区(顶层,或模板插值内部)──
    if (c === '`') { stack.push('tpl'); i += 1; prev = c; continue; }
    if (c === "'" || c === '"') {                        // 单双引号不跨行,行内消费掉
      i += 1;
      while (i < line.length) {
        if (line[i] === '\\') { i += 2; continue; }
        if (line[i] === c) { i += 1; break; }
        i += 1;
      }
      prev = c; continue;
    }
    if (c === '/') {
      // 行内 `//` 注释:本行到此为止。**不看前一个字符** —— JS 里 `//` 永远是注释,
      // 空正则得写成 `/(?:)/`;第一版按「正则可以在这儿开始吗」判,于是把 `; // …` 里的
      // 那两个斜杠当成一条空正则吃掉,注释里落单的反引号照样开了模板(⑰ 当场红)。
      if (line[i + 1] === '/') break;
      const end = regexLiteralEnd(line, i, prev);
      if (end > 0) { i = end; prev = '/'; continue; }     // 整个正则字面量当一个 token 吃掉
      i += 1; prev = c; continue;
    }
    if (top && typeof top === 'object') {                // 插值内部:`}` 收口才回到模板文本
      if (c === '{') { top.braces += 1; i += 1; prev = c; continue; }
      if (c === '}') { if (top.braces > 0) top.braces -= 1; else stack.pop(); i += 1; prev = c; continue; }
    }
    if (!/\s/.test(c)) prev = c;
    i += 1;
  }
}

/**
 * `/` 在 JS 里既是除号又是正则起点,只能看**前一个有意义的字符**定性:
 * 它是值的结尾(标识符 / 数字 / `)` / `]` / 引号)= 除号,否则 = 正则起点。
 * `<` 排除掉是为了 JSX 的 `</div>`(那个 `/` 不是正则,吃错了会连带吞掉后面半行)。
 * 关键字后面也能接正则(`return /x/.test(s)`),而关键字末字符是字母、按上面的规则会被当成除号,
 * 所以单独补一条尾词判定。
 */
function regexCanStartAfter(prev, before) {
  if (!prev) return true;
  if (prev === '<') return false;
  if (/[\w$)\]'"`]/.test(prev)) return /\b(return|typeof|instanceof|in|of|new|delete|void|case|do|else|yield|await)$/.test(before.trimEnd());
  return true;
}

/**
 * `line[at]` 处若真是一条正则字面量,返回它结束后的下标(否则 0)。
 * 字符类 `[...]` 里的 `/` 不算收尾;**行内收不了尾就当自己判错了**(正则字面量不跨行),
 * 返回 0 让调用方退回按普通字符处理 —— 宁可少吃一个 token,也不要吞掉半行。
 */
function regexLiteralEnd(line, at, prev) {
  if (!regexCanStartAfter(prev, line.slice(0, at))) return 0;
  let i = at + 1;
  let inClass = false;
  while (i < line.length) {
    const c = line[i];
    if (c === '\\') { i += 2; continue; }
    if (inClass) { if (c === ']') inClass = false; i += 1; continue; }
    if (c === '[') { inClass = true; i += 1; continue; }
    if (c === '/') { i += 1; while (i < line.length && /[a-z]/.test(line[i])) i += 1; return i; } // 吃掉 flags
    i += 1;
  }
  return 0;
}

export function isLocalSpecifier(spec) {
  return spec.startsWith('./') || spec.startsWith('../') || spec.startsWith(ALIAS_PREFIX);
}

/**
 * 取出一份源码里所有**本地** specifier(相对路径 / `@/` 别名),去重、保序。
 * 静态 `import … from` / `export … from`(多行 import 的 `from` 在末行,行首是 `}`)、
 * 副作用 `import './x'`、动态 `import('./x')`。裸包名不认。
 * 落在**多行模板字符串**里的行整行跳过(口径②,见 `advanceTemplateStack`)。
 */
export function extractSpecifiers(text) {
  const out = [];
  const seen = new Set();
  const add = (s) => { if (s && isLocalSpecifier(s) && !seen.has(s)) { seen.add(s); out.push(s); } };
  const stack = [];
  for (const line of stripComments(text).split('\n')) {
    const startsInTemplate = stack[stack.length - 1] === 'tpl'; // 行**开始时**的状态,推进之前取
    advanceTemplateStack(line, stack);
    if (startsInTemplate) continue;                             // 行首在模板文本里 → 整行不是语句位置
    const m = line.match(STATEMENT_FROM) || line.match(STATEMENT_FROM_ONLY);
    if (m) add(m[1]);
    else {
      const se = line.match(SIDE_EFFECT);
      if (se) add(se[1]);
    }
    for (const d of line.matchAll(DYNAMIC)) if (!insideStringLiteral(line.slice(0, d.index))) add(d[1]);
  }
  return out;
}

/** 一个 specifier 从 `fromFile` 出发,可能落在仓库里的哪几个路径(POSIX、相对仓库根、无 `./`)。 */
export function resolveCandidates(fromFile, spec) {
  const base = spec.startsWith(ALIAS_PREFIX)
    ? path.posix.normalize(ALIAS_ROOT + spec.slice(ALIAS_PREFIX.length))
    : path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), spec));
  const bases = [base];
  if (base.endsWith('.js')) bases.push(base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx'));
  const out = [];
  for (const b of bases) for (const suf of CANDIDATE_SUFFIXES) {
    const c = b + suf;
    if (!out.includes(c)) out.push(c);
  }
  return out;
}

/**
 * 判据本身:每个暂存文件的每个本地 specifier,候选里至少一个在索引里;否则登记一条 miss。
 * `indexFiles` = `git ls-files` 的输出(提交后会存在的文件集);
 * `existsInWorktree` 由调用方注入,只用来区分「没 add」与「不存在」两种话,便于单测喂真实形状而不碰文件系统(纪律 ②ˣ)。
 * @returns {{file:string, spec:string, kind:'unstaged'|'absent', hint?:string}[]}
 */
export function missingTargets(stagedFiles, indexFiles, existsInWorktree) {
  const index = new Set(indexFiles);
  const misses = [];
  for (const { path: file, text } of stagedFiles) {
    for (const spec of extractSpecifiers(text)) {
      const cands = resolveCandidates(file, spec);
      if (cands.some((c) => index.has(c))) continue;
      const inTree = cands.find((c) => existsInWorktree(c));
      misses.push(inTree ? { file, spec, kind: 'unstaged', hint: inTree } : { file, spec, kind: 'absent' });
    }
  }
  return misses;
}

// ── 仓库形状(L-215,2026-12-19 T00c)───────────────────────────────────────────
// ⚠️ **原来的取法在「项目在 git 子目录」的仓库里是错的,别改回去。** 原来:git 命令跟着 `process.cwd()` 跑,
// `git diff --cached --name-only` 出的是**相对 git 根**的路径(`betting/src/…`),而扫描面 `isScanned`
// 按**项目根**比(`src/…`)—— 于是子目录仓库里每一次提交都被判「没有暂存代码文件,跳过」,
// 这道检查对**一切提交恒放过**(临时仓实测:子目录形状下 import 指向不存在的文件,退出码 0;
// 项目在根的对照仓同一份暂存退出码 1)。索引读取 `:<路径>` 同样相对 git 根,少前缀就取不到。
// 现在:命令一律在 `PROJECT_DIR`(本脚本所在项目)里跑 —— commit-msg 钩子由 git 在 git 根启动、
// `npm run` 在项目目录启动,按脚本位置求两边一致;相对 git 根的输出用 `toProjectPaths` 去前缀,
// 往 `:<路径>` 里喂的用 `revPath` 补前缀。项目在 git 根时前缀为空串,行为与原来逐字节相同。
// 判据为什么不更弱:扫描面、候选、索引集合一个字没动,只是让三处路径落在同一个坐标系里。
function git(args) {
  return execFileSync('git', args, { cwd: PROJECT_DIR, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

let shapeMemo = null;
/** 本项目相对 git 根的前缀(一次进程只求一次)。 */
function projectPrefix() {
  if (shapeMemo === null) shapeMemo = repoShape(PROJECT_DIR);
  return shapeMemo.prefix;
}

const lines = (s) => s.split('\n').map((x) => x.trim()).filter(Boolean);

/** `git ls-files`(在项目目录里跑,输出即项目相对路径)= 提交后会存在的文件集(含刚 add 的新文件、不含未 add 的、不含已暂存删除的 —— 2026-09-05 临时仓实测)。 */
export function indexFileList() {
  return lines(git(['ls-files']));
}

/**
 * 一次取回多份**索引里**的文件内容(`:<path>`),一个 `git cat-file --batch` 进程搞定。
 * 逐个 `git show :<path>` 也对,只是全仓 1147 个文件要 18 秒 —— 单测里的全仓扫描扛不住。
 * 索引里没有的路径映射为 null。`paths` 是**项目相对**路径,对象名按仓库前缀补全(`revPath('', 前缀, p)`)。
 */
export function indexContents(paths) {
  const map = new Map();
  if (paths.length === 0) return map;
  const prefix = projectPrefix();
  const out = execFileSync('git', ['cat-file', '--batch'], {
    cwd: PROJECT_DIR, input: paths.map((p) => revPath('', prefix, p)).join('\n') + '\n', maxBuffer: 256 * 1024 * 1024,
  });
  let off = 0;
  for (const p of paths) {
    const nl = out.indexOf(0x0a, off);
    const header = out.subarray(off, nl).toString('utf8');
    off = nl + 1;
    const m = header.match(/^\S+ \S+ (\d+)$/);
    if (!m) {
      if (/ (missing|ambiguous)$/.test(header)) { map.set(p, null); continue; }
      throw new Error(`git cat-file --batch 返回了看不懂的头:${header}`);
    }
    const size = Number(m[1]);
    map.set(p, out.subarray(off, off + size).toString('utf8'));
    off += size + 1; // 内容后面跟一个换行
  }
  return map;
}

export function check() {
  // `--name-only` 出的是相对 git 根的路径 → 去前缀成项目相对路径(项目之外的暂存文件不归本项目管)。
  const staged = toProjectPaths(projectPrefix(), lines(git(['diff', '--cached', '--name-only', '--diff-filter=AM']))).filter(isScanned);
  if (staged.length === 0) return { ok: true, skipped: '本次提交没有暂存 src/ test/ scripts/ 下的代码文件', misses: [], staged };
  const indexFiles = indexFileList();
  const contents = indexContents(staged);
  const stagedFiles = staged.map((p) => ({ path: p, text: contents.get(p) ?? '' }));
  const misses = missingTargets(stagedFiles, indexFiles, (p) => existsSync(path.join(PROJECT_DIR, p)));
  return { ok: misses.length === 0, misses, staged };
}

function main() {
  const msgFile = process.argv[2];
  const skipping = process.env[SKIP_ENV] === '1';

  if (skipping) {
    // 逃生口的留痕由机器加,不靠人记得(口径 ③)。
    if (msgFile && existsSync(msgFile) && !readFileSync(msgFile, 'utf8').includes(SKIP_MARK)) {
      appendFileSync(msgFile, `\n${SKIP_MARK} 暂存文件 import 可解析检查被显式跳过(${SKIP_ENV}=1)\n`);
    }
    console.log(`⚠️  ${SKIP_ENV}=1:跳过暂存文件 import 可解析检查,已在提交说明里留痕 ${SKIP_MARK}`);
    process.exit(0);
  }

  const r = check();
  if (r.skipped) { console.log(`暂存文件 import 可解析检查:${r.skipped},跳过`); process.exit(0); }
  if (r.ok) {
    console.log(`暂存文件 import 可解析检查:通过(${r.staged.length} 个暂存代码文件的本地 import 都能在索引里找到)`);
    process.exit(0);
  }
  const unstaged = r.misses.filter((m) => m.kind === 'unstaged');
  const absent = r.misses.filter((m) => m.kind === 'absent');
  console.error('');
  console.error('✗ 暂存文件 import 可解析检查未通过 —— 提交交的是索引,而下面这些 import 在索引里找不到目标:');
  if (unstaged.length) {
    console.error('');
    console.error('  【新增文件没 `git add`】文件在工作树里、不在索引里 —— 本地全绿、干净 checkout 必红(L-16 的形态):');
    for (const m of unstaged) console.error(`    ${m.file}  →  '${m.spec}'  (在工作树里找到 ${m.hint},但它没被暂存)`);
    console.error('  处理:');
    for (const p of [...new Set(unstaged.map((m) => m.hint))]) console.error(`    git add ${p}`);
  }
  if (absent.length) {
    console.error('');
    console.error('  【import 指向不存在的文件】工作树与索引里都没有 —— 名字拼错了,或者删了文件没删引用:');
    for (const m of absent) console.error(`    ${m.file}  →  '${m.spec}'`);
  }
  console.error('');
  console.error(`  确认是误判(比如目标由构建生成、不进仓库):`);
  console.error(`    ${SKIP_ENV}=1 git commit …   # 会自动在提交说明里留下 ${SKIP_MARK}`);
  console.error('');
  process.exit(1);
}

// 作为主模块运行时才跑 main。用 realpath 比对而不是 `argv[1].endsWith(...)`:
// 经 `.git/hooks/commit-msg` 软链调起时 argv[1] 是软链的名字,后缀判定会静默不跑。
function isMain() {
  try { return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; }
}
if (isMain()) main();
