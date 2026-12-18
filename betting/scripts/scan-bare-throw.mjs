#!/usr/bin/env node
/**
 * 扫描器 · 裸 `throw new Error(...)`(形态册 D3 静默失败)
 *
 * 战役 `docs/campaigns/2026-09-07-按形态扫全仓/` T08。分诊见
 * `docs/inventory/audit-2026-09-07-D3裸抛错-分诊.md`;基线锁在
 * `test/bareThrowBaseline.test.ts`(它 import 本文件,**判定只有这一份实现**)。
 *
 * 为什么要它:业务拒绝抛裸 `Error` 时,接口层当成未预期异常 →
 * 运营看到 HTTP 500 +「服务器错误,请稍后重试」,真实原因被吞掉;
 * 附带把监控面的服务器错误率灌进一批正常拒绝,真故障被淹。
 * 正确写法见 `src/lib/domainError.ts` 与 `src/lib/rebateClaim.ts` 的 `RebateClaimError`。
 *
 * ── 两个计数口径,别混用 ─────────────────────────────────────────────
 * `raw`  = 复刻 roadmap 里那条命令的**朴素 grep**(`grep -rn "throw new Error(" src/lib`),
 *          只为与历史记录的 111 / 117 对得上号。**它会数进注释**。
 * `code` = 本文件解析出来的**真实语句**(跳过注释与字符串字面量,跨行语句算一条,
 *          中文判定看整条语句而不是首行)。基线锁**只锁 code**。
 *
 * 为什么不锁 raw:一条提到 `throw new Error(` 的注释就能让它红 ——
 * 红在正确的代码上比不扫更糟,它会被人关掉(change-discipline 已记在案)。
 *
 * 用法:
 *   node scripts/scan-bare-throw.mjs            # 摘要 + 逐条
 *   node scripts/scan-bare-throw.mjs --json     # 机器可读
 *   node scripts/scan-bare-throw.mjs --by-file  # 只看文件分布
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** 被锁住的扫描面:与 roadmap 那条命令一致(`src/lib` 下的 `.ts`)。 */
export const SCOPE = /^src\/lib\/.*\.ts$/;

const NEEDLE = 'throw new Error(';
const CJK = /[一-鿿]/;

/**
 * 扫描面 = 已跟踪 ∪ 未跟踪但未被 .gitignore 排除。
 *
 * **不能只用 `git ls-files`** —— 它只列已跟踪文件,而一批新代码恰恰是新增未 add 的,
 * 于是守卫对最该扫的那部分一个文件都没扫(2026-08-05 实撞,`test/scanFiles.ts` 有全文)。
 */
export function scopeFiles(pattern = SCOPE) {
  const g = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  const tracked = g(['ls-files']);
  const untracked = g(['ls-files', '--others', '--exclude-standard']);
  return [...new Set(`${tracked}\n${untracked}`.split('\n'))]
    .filter((f) => f && pattern.test(f))
    .filter((f) => existsSync(join(ROOT, f)))
    .sort();
}

/**
 * 把源码里**注释与字符串字面量**的位置标出来。
 *
 * 返回一个与 src 等长的 Uint8Array:1 = 该字符属于注释或字符串,0 = 真代码。
 * 逐字符状态机 —— 用正则挖注释会把 `'https://…'` 里的 `//` 当成注释开头。
 */
function maskCommentsAndStrings(src) {
  const mask = new Uint8Array(src.length);
  let i = 0;
  // 模板字符串可以嵌套(`${ `a` }`),用栈记住回到哪一层
  const stack = [];
  let mode = 'code';
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (mode === 'code') {
      if (c === '/' && n === '/') { mode = 'line'; mask[i] = mask[i + 1] = 1; i += 2; continue; }
      if (c === '/' && n === '*') { mode = 'block'; mask[i] = mask[i + 1] = 1; i += 2; continue; }
      if (c === "'" || c === '"') { mode = c; mask[i] = 1; i++; continue; }
      if (c === '`') { mode = '`'; mask[i] = 1; i++; continue; }
      if (c === '}' && stack.length) { mode = stack.pop(); mask[i] = 1; i++; continue; }
      i++; continue;
    }
    mask[i] = 1;
    if (mode === 'line') { if (c === '\n') mode = 'code'; i++; continue; }
    if (mode === 'block') { if (c === '*' && n === '/') { mask[i + 1] = 1; mode = 'code'; i += 2; continue; } i++; continue; }
    // 字符串三态
    if (c === '\\') { mask[i + 1] = 1; i += 2; continue; }
    if (c === mode) { mode = 'code'; i++; continue; }
    if (mode === '`' && c === '$' && n === '{') { mask[i + 1] = 1; stack.push('`'); mode = 'code'; i += 2; continue; }
    if (mode !== '`' && c === '\n') { mode = 'code'; i++; continue; } // 未闭合的单/双引号不吃掉整个文件
    i++;
  }
  return mask;
}

/**
 * 从 `(` 起按括号配对找出整条 `throw new Error(...)` 的文本(跳过字符串里的括号)。
 * @param {string} src @param {Uint8Array} mask @param {number} openParen @returns {string}
 */
function statementText(src, mask, openParen) {
  let depth = 0;
  for (let i = openParen; i < src.length; i++) {
    if (mask[i]) continue;
    if (src[i] === '(') depth++;
    else if (src[i] === ')') { depth--; if (depth === 0) return src.slice(openParen, i + 1); }
  }
  return src.slice(openParen, Math.min(src.length, openParen + 500));
}

/** 朴素 grep 口径:只为与 roadmap 记录的 111 / 117 对号,**会数进注释**。 */
export function scanRaw(files = scopeFiles()) {
  let total = 0;
  let chinese = 0;
  for (const f of files) {
    for (const line of readFileSync(join(ROOT, f), 'utf8').split('\n')) {
      if (!line.includes(NEEDLE)) continue;
      total++;
      if (CJK.test(line)) chinese++;
    }
  }
  return { total, chinese };
}

/** 真实语句口径。基线锁只用它。 */
export function scanBareThrows(files = scopeFiles()) {
  /** @type {{ file: string, line: number, chinese: boolean, text: string }[]} */
  const entries = [];
  for (const f of files) {
    const src = readFileSync(join(ROOT, f), 'utf8');
    if (!src.includes(NEEDLE)) continue;
    const mask = maskCommentsAndStrings(src);
    let from = 0;
    for (;;) {
      const at = src.indexOf(NEEDLE, from);
      if (at < 0) break;
      from = at + NEEDLE.length;
      if (mask[at]) continue; // 注释里 / 字符串里提到它,不是一条真语句
      const stmt = statementText(src, mask, at + NEEDLE.length - 1);
      entries.push({
        file: f,
        line: src.slice(0, at).split('\n').length,
        chinese: CJK.test(stmt),
        text: stmt.replace(/\s+/g, ' ').slice(0, 160),
      });
    }
  }
  /** @type {Record<string, number>} */
  const byFile = {};
  for (const e of entries) byFile[e.file] = (byFile[e.file] ?? 0) + 1;
  return {
    entries,
    byFile,
    total: entries.length,
    chinese: entries.filter((e) => e.chinese).length,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const files = scopeFiles();
  const res = scanBareThrows(files);
  const raw = scanRaw(files);
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ ...res, raw, scannedFiles: files.length }, null, 2));
  } else if (process.argv.includes('--by-file')) {
    for (const [f, n] of Object.entries(res.byFile).sort((a, b) => b[1] - a[1])) console.log(`${String(n).padStart(3)}  ${f}`);
  } else {
    for (const e of res.entries) console.log(`${e.file}:${e.line}${e.chinese ? ' [中]' : '     '}  ${e.text}`);
    console.log('');
    console.log(`扫描面      ${files.length} 个文件(src/lib/**/*.ts,已跟踪 ∪ 未跟踪未忽略)`);
    console.log(`code 口径   总 ${res.total} · 中文 ${res.chinese}   ← 基线锁用这个`);
    console.log(`raw  口径   总 ${raw.total} · 中文 ${raw.chinese}   ← 朴素 grep,会数进注释,只为与历史记录对号`);
  }
}
