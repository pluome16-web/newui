#!/usr/bin/env node
/**
 * 扫描器 · 守卫分档预扫(`test/*.test.ts` 逐个判:断言对象 · 是否调业务代码 · 扫描面 · 有无非空断言)
 *
 * 战役 docs/campaigns/2026-09-11-开发速度优化/ · T04(只读单)。产出喂给
 * `docs/inventory/audit-2026-09-11-守卫盘点.md`,**本脚本只做机械预判**,
 * 「退休」要人逐条答出 D-143 的两条判据之一才算数 —— 脚本只列候选。
 *
 * ── 为什么要自己写一个词法器,而不是 grep ────────────────────────────────
 * L-89:诊断会话拿子串 `glob` 数「空扫守卫」,撞上 `globals.css` 与 `globalThis`,
 * 8 个名单 4 个假阳,同时漏了 3 个。子串匹配在两个方向同时错,而名单看起来很像真的。
 * 所以这里所有关键词都在「剥掉注释、字符串与正则字面量内容」之后的代码上匹配,
 * 且一律匹**带括号的调用形式**(`repoFiles(` / `readdirSync(`)。
 * 每条规则在 selftest 里各有一个「不该命中」的反例。
 *
 * ── 「非空断言」的判据:断的必须是**被遍历的那个集合** ────────────────────
 * 只问「文件里有没有 `x.length > N`」是不够的 —— `assert.ok(i > 0)` 断的是锚点,
 * 与扫描面无关(selftest 反例 ③)。这里逐个遍历点追:结果绑到了哪个变量 /
 * 在哪个 for-of 里被计数 / 是不是被某个 helper 包着返回,再去找**断在它身上**的下界。
 * 结论分五档(每个消费该集合的 test 块各判一次,文件取最差的那一个):
 *   ok       同一个集合(或它的派生 / 计数器 / 已知实例)有显式下界断言,且在消费它的块里或模块顶层
 *   sibling  有显式下界断言,但在**另一个** test 块里(整套会红,本块自己不红)
 *   copy     下界断言断的是**另起一次**的遍历,参数是手抄的一份(改了一边另一边不跟)
 *   implicit 没有下界断言,只有「等于某个非空字面量」的正向断言 —— 会红,但报错指向错的方向(纪律 ②ᵉ)
 *   none     什么都没有:扫描面塌成 0 时这个块全绿
 *
 * ── 扫描面 ────────────────────────────────────────────────────────────
 * `--root <目录>` 指向一个**冻结快照**(`git worktree add --detach`),不指向主工作树:
 * 并行会话会在主树里改测试文件,扫到一半文件变了,报告就对不上任何一个提交。
 * 前置断言:readdirSync 数出的 `test/*.test.ts` 必须等于 git(已跟踪 ∪ 未跟踪未忽略)
 * 数出的同一集合,且 ≥ 200。两种取法对不上直接退出并列出差集 —— 不许带着塌掉的扫描面往下做。
 *
 * ── 用法 ──────────────────────────────────────────────────────────────
 *   node scripts/scan-guards.mjs [--root <dir>]            # selftest + 汇总
 *   node scripts/scan-guards.mjs --selftest                # 只跑 selftest
 *   node scripts/scan-guards.mjs --root <dir> --json       # 逐文件机器可读
 *   node scripts/scan-guards.mjs --root <dir> --sites      # 列出每个遍历点的判定与证据行
 *
 * selftest 不过 → 直接退出且**不输出扫描结果**:没验过的扫描器,它的「零命中」和「扫崩了」长得一模一样。
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { repoShape, toProjectPath } from './repo-shape.mjs'

/* ─────────────────────────── 词法:剥注释 / 遮字符串 ─────────────────────────── */

const REGEX_PREV = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^'])
const REGEX_KW = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'void', 'yield', 'await', 'delete', 'throw', 'new', 'instanceof'])

/**
 * 返回与原文**等长**的两份视图(位置一一对应):
 * - `code`   注释换成空格,字符串/正则原样保留 —— 取断言参数、比对手抄参数用
 * - `masked` 在 `code` 基础上再把字符串与正则的**内容**换成空格 —— 找关键词、配括号用
 * 换行一律保留,行号不漂。
 */
export function lex(src) {
  const n = src.length
  const code = src.split('')
  const masked = src.split('')
  const comments = []
  const strings = []
  const regexes = []
  const stack = []
  let lastSig = ''
  const blank = (arr, a, b) => { for (let k = a; k < b && k < n; k++) if (arr[k] !== '\n') arr[k] = ' ' }
  const prevWord = (i) => {
    let k = i - 1
    while (k >= 0 && /\s/.test(masked[k])) k--
    const e = k + 1
    while (k >= 0 && /[\w$]/.test(masked[k])) k--
    return masked.slice(k + 1, e).join('')
  }
  let i = 0
  while (i < n) {
    const top = stack[stack.length - 1]
    if (top && top.t === 'tpl') {
      const s = i
      while (i < n && src[i] !== '`' && !(src[i] === '$' && src[i + 1] === '{')) i += src[i] === '\\' ? 2 : 1
      if (i > n) i = n
      top.text += src.slice(s, i)
      blank(masked, s, i)
      if (i >= n) break
      if (src[i] === '`') {
        stack.pop()
        strings.push({ start: top.start, end: i + 1, value: top.text, quote: '`', hasExpr: top.hasExpr })
        i++
        lastSig = '`'
        continue
      }
      top.hasExpr = true
      stack.push({ t: 'expr', depth: 0 })
      i += 2
      continue
    }
    const c = src[i]
    const d = src[i + 1]
    if (c === '/' && d === '/') {
      let e = src.indexOf('\n', i)
      if (e < 0) e = n
      comments.push({ start: i, end: e, kind: 'line', text: src.slice(i + 2, e) })
      blank(code, i, e)
      blank(masked, i, e)
      i = e
      continue
    }
    if (c === '/' && d === '*') {
      let e = src.indexOf('*/', i + 2)
      e = e < 0 ? n : e + 2
      comments.push({ start: i, end: e, kind: 'block', text: src.slice(i + 2, Math.max(i + 2, e - 2)) })
      blank(code, i, e)
      blank(masked, i, e)
      i = e
      continue
    }
    if (c === '/') {
      const isRegex = /[\w$]/.test(lastSig) ? REGEX_KW.has(prevWord(i)) : REGEX_PREV.has(lastSig)
      if (isRegex) {
        let j = i + 1
        let cls = false
        let ok = false
        while (j < n) {
          const ch = src[j]
          if (ch === '\n') break
          if (ch === '\\') { j += 2; continue }
          if (cls) { if (ch === ']') cls = false }
          else if (ch === '[') cls = true
          else if (ch === '/') { ok = true; break }
          j++
        }
        if (ok) {
          let e = j + 1
          while (e < n && /[a-z]/i.test(src[e])) e++
          regexes.push({ start: i, end: e, source: src.slice(i + 1, j), flags: src.slice(j + 1, e) })
          blank(masked, i + 1, j)
          i = e
          lastSig = '/'
          continue
        }
      }
      lastSig = '/'
      i++
      continue
    }
    if (c === '"' || c === "'") {
      let j = i + 1
      while (j < n && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1
      const e = Math.min(j + 1, n)
      strings.push({ start: i, end: e, value: src.slice(i + 1, Math.min(j, n)), quote: c, hasExpr: false })
      blank(masked, i + 1, Math.min(j, n))
      i = e
      lastSig = c
      continue
    }
    if (c === '`') {
      stack.push({ t: 'tpl', start: i, text: '', hasExpr: false })
      i++
      continue
    }
    if (top && top.t === 'expr') {
      if (c === '{') top.depth++
      else if (c === '}') {
        if (top.depth === 0) { stack.pop(); i++; lastSig = '}'; continue }
        top.depth--
      }
    }
    if (!/\s/.test(c)) lastSig = c
    i++
  }
  return { code: code.join(''), masked: masked.join(''), comments, strings, regexes }
}

const PAIRS = { '(': ')', '[': ']', '{': '}' }

/** 在 masked 上从开括号配到对应的闭括号(字符串与正则内容已遮掉,里面的括号不干扰)。 */
export function matchClose(s, open) {
  const st = []
  for (let k = open; k < s.length; k++) {
    const ch = s[k]
    if (PAIRS[ch]) st.push(PAIRS[ch])
    else if (ch === ')' || ch === ']' || ch === '}') {
      st.pop()
      if (st.length === 0) return k
    }
  }
  return s.length - 1
}

/** 一次调用的参数(按顶层逗号切),返回 code 视图里的原文片段。 */
function callArgs(L, openParen) {
  const close = matchClose(L.masked, openParen)
  const out = []
  let depth = 0
  let from = openParen + 1
  for (let k = openParen + 1; k < close; k++) {
    const ch = L.masked[k]
    if (PAIRS[ch]) depth++
    else if (ch === ')' || ch === ']' || ch === '}') depth--
    else if (ch === ',' && depth === 0) { out.push(L.code.slice(from, k).trim()); from = k + 1 }
  }
  out.push(L.code.slice(from, close).trim())
  return { args: out.filter((a, idx) => a !== '' || idx === 0), close }
}

function lineIndex(src) {
  const starts = [0]
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') starts.push(i + 1)
  return (pos) => {
    let lo = 0
    let hi = starts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (starts[mid] <= pos) lo = mid
      else hi = mid - 1
    }
    return lo + 1
  }
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/* ─────────────────────────── 结构:test 块 / 模块级 helper ─────────────────────────── */

/** 顶层 `test(` / `it(` / `describe(` 块。`re.test(s)` 这类方法调用不算(前面是 `.`)。 */
export function testBlocks(L) {
  const out = []
  const re = /(?<![.\w$])(test|it|describe)(?:\.(?:skip|only|todo))?\s*\(/g
  let m
  while ((m = re.exec(L.masked))) {
    if (out.some((b) => m.index > b.start && m.index < b.end)) continue
    const open = m.index + m[0].length - 1
    const end = matchClose(L.masked, open)
    const nameStr = L.code.slice(open + 1, Math.min(end, open + 200)).match(/^\s*(['"`])((?:\\.|(?!\1).)*)\1/)
    out.push({ start: m.index, end: end + 1, name: nameStr ? nameStr[2] : '(动态名)', id: `test#${out.length + 1}` })
  }
  return out
}

/** 模块级 helper:`function f(` / `const f = (…) =>` / `const f = function`。只收不在 test 块里的最外层。 */
export function helpers(L, blocks) {
  const out = []
  const inBlock = (p) => blocks.some((b) => p >= b.start && p < b.end) || out.some((h) => p >= h.start && p < h.end)
  const fnRe = /(?<![.\w$])(?:export\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^>(]*>)?\s*\(/g
  const arrowRe = /(?<![.\w$])(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+?)?=\s*(?:async\s+)?(?:function\b[^(]*)?\(/g
  const cands = []
  let m
  while ((m = fnRe.exec(L.masked))) cands.push({ m, kind: 'fn' })
  while ((m = arrowRe.exec(L.masked))) cands.push({ m, kind: 'arrow' })
  cands.sort((a, b) => a.m.index - b.m.index)
  for (const { m: mm, kind } of cands) {
    if (inBlock(mm.index)) continue
    const open = mm.index + mm[0].length - 1
    const pClose = matchClose(L.masked, open)
    const rest = L.masked.slice(pClose + 1, pClose + 400)
    let end
    if (kind === 'fn' || /^\s*(?::[^{=]*)?\{/.test(rest) && !/=>/.test(L.masked.slice(mm.index, open))) {
      if (kind === 'arrow' && !/function\b/.test(L.masked.slice(mm.index, open))) {
        const arrow = rest.match(/^\s*(?::[^=;]*?)?=>/)
        if (!arrow) continue
      }
      const b = L.masked.indexOf('{', pClose + 1)
      if (b < 0) continue
      end = matchClose(L.masked, b) + 1
    } else {
      const arrow = rest.match(/^\s*(?::[^=;{]*?)?=>\s*/)
      if (!arrow) continue
      const bodyAt = pClose + 1 + arrow[0].length
      if (L.masked[bodyAt] === '{') end = matchClose(L.masked, bodyAt) + 1
      else end = exprEnd(L.masked, bodyAt)
    }
    out.push({ name: mm[1], start: mm.index, end, id: `helper:${mm[1]}` })
  }
  return out
}

/** 表达式体箭头函数的结尾:顶层 `;`,或顶层换行且下一行不以续行符开头。 */
function exprEnd(s, from) {
  let depth = 0
  for (let k = from; k < s.length; k++) {
    const ch = s[k]
    if (PAIRS[ch]) depth++
    else if (ch === ')' || ch === ']' || ch === '}') { if (depth === 0) return k; depth-- }
    else if (depth === 0 && ch === ';') return k
    else if (depth === 0 && ch === '\n') {
      const next = s.slice(k + 1).match(/^\s*(\S)/)
      if (!next || !/[.?:+|&]/.test(next[1])) return k
    }
  }
  return s.length
}

function containerOf(pos, blocks, hs) {
  const b = blocks.find((x) => pos >= x.start && pos < x.end)
  if (b) return b.id
  const h = hs.find((x) => pos >= x.start && pos < x.end)
  if (h) return h.id
  return 'module'
}

/* ─────────────────────────── 遍历点与非空断言 ─────────────────────────── */

const TRAVERSE_RE = /(?<![\w$])(repoFiles|readdirSync|globSync)\s*\(/g

/** 遍历点:只认调用形式。`'ls-files'` / `find` 这类经 exec 的遍历单列为 ext,不进 81 那个口径。 */
export function traversalSites(L) {
  const out = []
  let m
  TRAVERSE_RE.lastIndex = 0
  while ((m = TRAVERSE_RE.exec(L.masked))) out.push({ pos: m.index, fn: m[1], open: m.index + m[0].length - 1 })
  const ext = L.strings.filter((s) => s.value === 'ls-files' || /^(find|grep -r[a-z]*l)\b/.test(s.value) || s.value === 'find')
  return { sites: out, ext: ext.map((s) => ({ pos: s.start, value: s.value })) }
}

/** 遍历结果落到哪儿:变量 / for-of 循环 / return / 内联表达式。 */
function bindingAt(L, pos) {
  const from = Math.max(0, pos - 500)
  const back = L.masked.slice(from, pos)
  const mFor = /for\s*\(\s*(?:const|let|var)\s+[\w$]+\s+of\s+(?:await\s+)?$/.exec(back)
  if (mFor) {
    const forAt = from + mFor.index
    const paren = L.masked.indexOf('(', forAt)
    const pClose = matchClose(L.masked, paren)
    const brace = L.masked.slice(pClose + 1).search(/\S/)
    const bAt = pClose + 1 + brace
    const bodyEnd = L.masked[bAt] === '{' ? matchClose(L.masked, bAt) : exprEnd(L.masked, bAt)
    return { kind: 'forof', bodyStart: bAt, bodyEnd }
  }
  const cut = Math.max(back.lastIndexOf(';'), back.lastIndexOf('{'), back.lastIndexOf('}'))
  const stmt = back.slice(cut + 1)
  // 解构取回(`const { offenders, files } = scan()`):helper 把遍历的统计量一起带回来,
  // 下界往往断在其中某个名字上(tenantScopeGuard 的 `files > 400`)。
  // 这里 `{` 已被上面当成语句起点切掉了,所以从切点前面再看一眼。
  const dz = /(?:const|let|var)\s*\{([^{}]*)\}\s*(?::[^=]*)?=(?!=)\s*(?:await\s+)?$/.exec(back.slice(Math.max(0, back.lastIndexOf(';', cut - 1) + 1)))
  if (dz) {
    const names = dz[1].split(',').map((p) => p.split(':').pop().split('=')[0].trim()).filter((p) => /^[A-Za-z_$][\w$]*$/.test(p))
    if (names.length) return { kind: 'destructure', names }
  }
  const decl = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]*)?=(?!=)/.exec(stmt)
  if (decl) return { kind: 'var', name: decl[1] }
  const asg = /(?:^|[)\s])([A-Za-z_$][\w$]*)\s*=(?![=>])\s*$/.exec(stmt)
  if (asg) return { kind: 'var', name: asg[1] }
  if (/\breturn\b/.test(stmt) || /=>\s*$/.test(stmt)) return { kind: 'return' }
  return { kind: 'inline' }
}

/** 循环体里被计数 / 收集的变量:`n++` / `n += 1` / `x.push(` / `x.add(`。 */
function countersIn(L, a, b) {
  const body = L.masked.slice(a, b)
  const out = new Set()
  for (const m of body.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*(?:\+\+|\+=)/g)) out.add(m[1])
  for (const m of body.matchAll(/\+\+\s*([A-Za-z_$][\w$]*)/g)) out.add(m[1])
  for (const m of body.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\.(?:push|add)\s*\(/g)) out.add(m[1])
  return out
}

/** 在范围内找从变量 X 派生出的变量:`const Y = X.filter(…)` / `new Set(X)` / `[...X]`。 */
function derivedOf(L, name, a, b) {
  const out = new Set()
  const body = L.masked.slice(a, b)
  const re = new RegExp(`(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*(?::[^=]*)?=\\s*(?:new\\s+Set\\(\\s*|\\[\\s*\\.\\.\\.\\s*)?${esc(name)}\\b(?!\\s*\\()`, 'g')
  for (const m of body.matchAll(re)) out.add(m[1])
  return out
}

/** for-of 遍历集合 X 的循环里的计数器(X 可以带 `.filter(…)` 链)。 */
function loopCountersOver(L, name, a, b) {
  const out = new Set()
  const re = new RegExp(`for\\s*\\(\\s*(?:const|let|var)\\s+[\\w$]+\\s+of\\s+${esc(name)}\\b`, 'g')
  const seg = L.masked.slice(a, b)
  for (const m of seg.matchAll(re)) {
    const forAt = a + m.index
    const paren = L.masked.indexOf('(', forAt)
    const pClose = matchClose(L.masked, paren)
    const bAt = pClose + 1 + L.masked.slice(pClose + 1).search(/\S/)
    const bodyEnd = L.masked[bAt] === '{' ? matchClose(L.masked, bAt) : exprEnd(L.masked, bAt)
    for (const c of countersIn(L, bAt, bodyEnd)) out.add(c)
  }
  return out
}

const ASSERT_RE = /(?<![\w$.])assert(?:\.(ok|equal|strictEqual|notEqual|notStrictEqual|deepEqual|deepStrictEqual))?\s*\(/g

/** 文件里全部断言调用(只收判「非空」要用到的几种)。 */
function assertCalls(L) {
  const out = []
  let m
  ASSERT_RE.lastIndex = 0
  while ((m = ASSERT_RE.exec(L.masked))) {
    const open = m.index + m[0].length - 1
    const { args } = callArgs(L, open)
    out.push({ pos: m.index, method: m[1] || 'ok', args })
  }
  return out
}

function splitAnd(expr) {
  const parts = []
  let depth = 0
  let from = 0
  for (let k = 0; k < expr.length; k++) {
    const ch = expr[k]
    if (PAIRS[ch]) depth++
    else if (ch === ')' || ch === ']' || ch === '}') depth--
    else if (depth === 0 && ch === '&' && expr[k + 1] === '&') { parts.push(expr.slice(from, k)); from = k + 2; k++ }
  }
  parts.push(expr.slice(from))
  return parts.map((p) => p.trim().replace(/^\((.*)\)$/s, '$1').trim())
}

/**
 * 这条断言是不是「T 至少有东西」:`T.length > N` / `T >= N` / `T.size` / `T.length !== 0` /
 * `T.includes(已知实例)` / `notEqual(T.length, 0)`。T 是正则源串(变量名或调用形式)。
 * **`i > 0` 这类锚点断言断的是别的变量,不算** —— selftest 反例 ③。
 */
export function isLowerBound(call, T) {
  const t = `(?:${T})`
  const lb = new RegExp(`^${t}(?:\\s*\\.\\s*(?:length|size))?\\s*(?:>=?\\s*[\\w.$]+|===?\\s*[1-9]\\d*)$`, 's')
  const rev = new RegExp(`^[\\w.$]+\\s*<=?\\s*${t}(?:\\s*\\.\\s*(?:length|size))?$`, 's')
  const nz = new RegExp(`^${t}\\s*\\.\\s*(?:length|size)\\s*!==?\\s*0$`, 's')
  const truthy = new RegExp(`^${t}\\s*\\.\\s*(?:length|size)$`, 's')
  const inc = new RegExp(`^${t}\\s*\\.\\s*(?:includes|has|some)\\s*\\(`, 's')
  const judge = (e) => lb.test(e) || rev.test(e) || nz.test(e) || truthy.test(e) || inc.test(e)
  const [a0 = '', a1 = ''] = call.args
  if (call.method === 'ok') return splitAnd(a0).some(judge)
  if (call.method === 'equal' || call.method === 'strictEqual') return a1 === 'true' && splitAnd(a0).some(judge)
  if (call.method === 'notEqual' || call.method === 'notStrictEqual') {
    return new RegExp(`^${t}\\s*\\.\\s*(?:length|size)$`, 's').test(a0) && a1 === '0'
  }
  return false
}

/** 等于非空字面量的正向断言:`deepEqual(T…, ['x'])` / `equal(T.length, 3)`。塌成 0 时会红,但报错指向错的方向。 */
export function isImplicit(call, T) {
  const [a0 = '', a1 = ''] = call.args
  const ref = new RegExp(`^(?:\\[\\s*\\.\\.\\.\\s*)?${`(?:${T})`}\\b`)
  if (!ref.test(a0)) return false
  if (call.method === 'deepEqual' || call.method === 'deepStrictEqual') return /^\[\s*\S/.test(a1) && !/^\[\s*\]$/.test(a1)
  if (call.method === 'equal' || call.method === 'strictEqual') return /\.(length|size)$/.test(a0) && /^[1-9]\d*$/.test(a1)
  return false
}

/**
 * 逐遍历点判定。返回每个「消费者」(test 块)的档位 + 证据行。
 * 文件的遍历结论 = 所有消费者里最差的那一档。
 */
export function traversalVerdict(L, src) {
  const lineOf = lineIndex(src)
  const blocks = testBlocks(L)
  const hs = helpers(L, blocks)
  const calls = assertCalls(L).map((c) => ({ ...c, container: containerOf(c.pos, blocks, hs), line: lineOf(c.pos) }))
  const { sites, ext } = traversalSites(L)
  const RANK = { ok: 0, sibling: 1, copy: 2, implicit: 3, none: 4 }
  const results = []

  const rangeOf = (cid) => {
    if (cid === 'module') return [0, src.length]
    const b = blocks.find((x) => x.id === cid) || hs.find((x) => x.id === cid)
    return [b.start, b.end]
  }

  /** 给「集合 T 在容器 cid 里被消费」判档。targets = 可承载下界的名字(变量 / 派生 / 计数器)。 */
  function judge(cid, targetRes, freshRe, copyRe) {
    const inScope = (c) => c.container === cid || c.container === 'module'
    for (const T of targetRes) {
      const hit = calls.find((c) => inScope(c) && isLowerBound(c, T))
      if (hit) return { v: 'ok', line: hit.line }
    }
    if (freshRe) {
      const same = calls.find((c) => inScope(c) && isLowerBound(c, freshRe))
      if (same) return { v: 'ok', line: same.line }
      // helper 返回的是判定结果(页面在不在)并被正向断言:塌了会直接红,且报错说的就是「找不到」
      const truthy = calls.find((c) => inScope(c) && ((c.method === 'ok' && splitAnd(c.args[0] || '').some((e) => new RegExp(`^(?:${freshRe})$`, 's').test(e)))
        || ((c.method === 'equal' || c.method === 'strictEqual') && new RegExp(`^(?:${freshRe})$`, 's').test(c.args[0] || '') && c.args[1] === 'true')))
      if (truthy) return { v: 'ok', line: truthy.line }
      const other = calls.find((c) => isLowerBound(c, freshRe))
      if (other) return { v: 'sibling', line: other.line }
    }
    for (const T of targetRes) {
      const other = calls.find((c) => isLowerBound(c, T))
      if (other) return { v: 'sibling', line: other.line }
    }
    if (copyRe) {
      const cp = calls.find((c) => isLowerBound(c, copyRe))
      if (cp) return { v: 'copy', line: cp.line }
    }
    for (const T of [...targetRes, ...(freshRe ? [freshRe] : [])]) {
      const im = calls.find((c) => inScope(c) && isImplicit(c, T))
      if (im) return { v: 'implicit', line: im.line }
    }
    return { v: 'none', line: null }
  }

  /** 从一个「集合产出点」出发(遍历点本身,或 helper 的调用点),判它的消费者。 */
  function fromProducer(pos, freshRe, copyRe, depth) {
    const cid = containerOf(pos, blocks, hs)
    const bnd = bindingAt(L, pos)
    if (cid.startsWith('helper:') && depth < 3) {
      const h = hs.find((x) => x.id === cid)
      // helper 自己体内若已对结果下断言,所有调用方都受保护
      if (bnd.kind === 'var') {
        const own = calls.find((c) => c.container === cid && isLowerBound(c, esc(bnd.name)))
        if (own) return [{ consumer: cid, v: 'ok', line: own.line }]
      }
      const callRe = new RegExp(`(?<![\\w$.])${esc(h.name)}\\s*\\(`, 'g')
      const out = []
      for (const m of L.masked.matchAll(callRe)) {
        if (m.index >= h.start && m.index < h.end) continue
        if (m.index === h.start || L.masked.slice(Math.max(0, m.index - 12), m.index).match(/function\s*$/)) continue
        // helper 调用本身作为断言目标时(`H().length >= N`)不是消费者
        if (calls.some((c) => m.index > c.pos && m.index < c.pos + 400 && c.args[0] && L.code.slice(m.index).startsWith(c.args[0].slice(0, 20)) && isLowerBound(c, `${esc(h.name)}\\s*\\([^()]*\\)`))) continue
        out.push(...fromProducer(m.index, `${esc(h.name)}\\s*\\([^()]*\\)`, copyRe, depth + 1))
      }
      return out.length ? out : [{ consumer: cid, v: 'none', line: null, note: 'helper 无调用方' }]
    }
    if (bnd.kind === 'destructure') {
      return [{ consumer: cid, ...judge(cid, bnd.names.map(esc), freshRe, copyRe) }]
    }
    if (bnd.kind === 'forof') {
      const ctr = countersIn(L, bnd.bodyStart, bnd.bodyEnd)
      const r = judge(cid, [...ctr].map(esc), freshRe, copyRe)
      return [{ consumer: cid, ...r }]
    }
    if (bnd.kind === 'var') {
      const [a, b] = rangeOf(cid)
      const names = new Set([bnd.name, ...derivedOf(L, bnd.name, a, b)])
      for (const nm of [...names]) for (const c2 of loopCountersOver(L, nm, a, b)) names.add(c2)
      if (cid === 'module') {
        // 模块级集合:每个引用它的 test 块各是一个消费者
        const consumers = new Set()
        for (const nm of names) {
          for (const m of L.masked.matchAll(new RegExp(`(?<![\\w$.])${esc(nm)}\\b`, 'g'))) {
            const c = containerOf(m.index, blocks, hs)
            if (c !== 'module') consumers.add(c)
          }
        }
        const out = []
        for (const c of consumers) {
          const [ca, cb] = rangeOf(c)
          const local = new Set(names)
          for (const nm of names) for (const d of derivedOf(L, nm, ca, cb)) local.add(d)
          for (const nm of [...local]) for (const c2 of loopCountersOver(L, nm, ca, cb)) local.add(c2)
          out.push({ consumer: c, ...judge(c, [...local].map(esc), freshRe, copyRe) })
        }
        return out.length ? out : [{ consumer: 'module', ...judge('module', [...names].map(esc), freshRe, copyRe) }]
      }
      return [{ consumer: cid, ...judge(cid, [...names].map(esc), freshRe, copyRe) }]
    }
    return [{ consumer: cid, ...judge(cid, [], freshRe, copyRe) }]
  }

  for (const s of sites) {
    // 这个遍历点本身就是某条下界断言的参数(`assert.ok(repoFiles(/x/).length > 1)`)—— 不是消费者
    const ownerAssert = calls.find((c) => s.pos > c.pos && s.pos < c.pos + 20 + (c.args[0] || '').length + 20 && c.args[0] && c.args[0].includes(`${s.fn}(`) && isLowerBound(c, `${esc(s.fn)}\\s*\\(.*?\\)`))
    if (ownerAssert) continue
    const { args } = callArgs(L, s.open)
    const argText = args[0] || ''
    const copyRe = s.fn === 'repoFiles' && argText ? `${esc(s.fn)}\\s*\\(\\s*${esc(argText)}\\s*\\)` : null
    // 「唯一落点」形态:遍历结果(或它的派生 / 循环里 push 的收集数组)被 deepEqual 到一张固定名单或 [] ——
    // 即「这个写法只许出现在这几个文件里」。合并组 G2 按它聚类。
    const sCid = containerOf(s.pos, blocks, hs)
    const lb = bindingAt(L, s.pos)
    const lnames = new Set(lb.kind === 'var' ? [lb.name] : [])
    if (lb.kind === 'forof') for (const m of L.masked.slice(lb.bodyStart, lb.bodyEnd).matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\.push\s*\(/g)) lnames.add(m[1])
    const [la, lz] = rangeOf(sCid)
    for (const nm of [...lnames]) for (const d of derivedOf(L, nm, la, lz)) lnames.add(d)
    const landing = [...lnames].some((nm) => calls.some((c) => c.container === sCid && (c.method === 'deepEqual' || c.method === 'deepStrictEqual')
      && new RegExp(`^(?:\\[\\s*\\.\\.\\.\\s*)?${esc(nm)}\\b`).test(c.args[0] || '')))
    const seen = new Set()
    const consumers = fromProducer(s.pos, null, copyRe, 0).filter((c) => {
      const k = `${c.consumer}|${c.v}|${c.line}`
      if (seen.has(k)) return false
      seen.add(k)
      return true
    })
    results.push({ fn: s.fn, line: lineOf(s.pos), arg: argText, container: sCid, consumers, landing })
  }
  // 同一份参数在别处被遍历且那一处有下界:这一处没有,就不是「什么都没有」——
  // 参数是共享常量(`SRC_TS`)算 sibling(改一处两处都跟着变);是手抄的正则字面量算 copy。
  for (const r of results) {
    if (!r.arg) continue
    const guarded = results.find((o) => o !== r && o.arg === r.arg && o.consumers.some((c) => c.v === 'ok'))
    if (!guarded) continue
    const at = guarded.consumers.find((c) => c.v === 'ok').line
    for (const c of r.consumers) {
      if (c.v === 'none' || c.v === 'implicit') { c.note = `${c.v} → 同参数的 L${guarded.line} 有下界`; c.v = /^\//.test(r.arg) ? 'copy' : 'sibling'; c.line = at }
    }
  }
  for (const r of results) r.verdict = r.consumers.reduce((w, c) => (RANK[c.v] > RANK[w] ? c.v : w), 'ok')
  // 遍历点全都长在下界断言自己的参数里(`assert.ok(repoFiles(/x/).length === 1)`)= 它本身就是那条非空断言
  const verdict = sites.length === 0 ? 'n/a' : results.reduce((w, r) => (RANK[r.verdict] > RANK[w] ? r.verdict : w), 'ok')
  return { verdict, rawSites: sites.length, sites: results, ext: ext.map((e) => ({ value: e.value, line: lineOf(e.pos) })), blocks: blocks.length }
}

/* ─────────────────────────── 文件顶部注释(「它防什么形态」的出处) ─────────────────────────── */

/**
 * 取「文件顶部注释」:第一个 test 块之前、模块级、**不是**贴在 import / helper / 类型声明上的那段。
 * 例外:文件最开头(前面没有任何代码)的注释即使紧贴 import 也算 —— 那是文件头,不是 import 旁注。
 * 取不到 = 「无出处」,**不许**读断言反推后当成事实(判据 3)。
 */
export function headerOf(src, L, blocks, hs) {
  const firstTest = blocks.length ? blocks[0].start : src.length
  const cs = L.comments.filter((c) => c.start < firstTest && !hs.some((h) => c.start > h.start && c.start < h.end))
  const groups = []
  for (const c of cs) {
    const g = groups[groups.length - 1]
    if (g && /^[ \t]*\n?[ \t]*$/.test(src.slice(g.end, c.start))) { g.end = c.end; g.parts.push(c) }
    else groups.push({ start: c.start, end: c.end, parts: [c] })
  }
  for (const g of groups) {
    const lineStart = src.lastIndexOf('\n', g.start - 1) + 1
    if (src.slice(lineStart, g.start).trim() !== '') continue // 行尾注释
    const text = g.parts.map((p) => (p.kind === 'block' ? p.text.split('\n').map((l) => l.replace(/^\s*\*\s?/, '')).join('\n') : p.text)).join('\n')
    const clean = text.replace(/^[ \t]*\/?/gm, '').trim()
    if (!clean) continue
    if (/^(eslint|@ts-|prettier|<reference)/.test(clean)) continue
    if (!clean.includes('\n') && /^[─━—=\-]{2,}/.test(clean)) continue // 单行分隔线
    const after = src.slice(g.end)
    const gap = after.match(/^\s*/)[0]
    const nextLine = after.slice(gap.length).split('\n')[0].trim()
    const detached = (gap.match(/\n/g) || []).length >= 2
    const atTop = L.masked.slice(0, g.start).replace(/^#!.*\n/, '').trim() === ''
    if (!detached) {
      if (/^(import\b|export\s+(\*|\{[^}]*\})\s*from\b)/.test(nextLine) && !atTop) continue
      // 贴在 helper / 类型上的注释是它们自己的说明 —— 但**三行以上的 `//` 段**是文件头恰好
      // 紧挨着第一个 helper 写(fggSplit 实撞),`/** */` 则一律视为 helper 的 JSDoc。
      const helperDoc = g.parts.some((p) => p.kind === 'block') || g.parts.length < 3
      if (helperDoc && /^(export\s+)?(async\s+)?function\b/.test(nextLine)) continue
      if (helperDoc && /^(export\s+)?(const|let|var)\s+[\w$]+\s*(:[^=]+)?=\s*(async\s+)?(function\b|\([^)]*\)\s*(:[^=]+)?=>|[\w$]+\s*=>)/.test(nextLine)) continue
      if (helperDoc && /^(export\s+)?(const|let|var)\s+[\w$]+\s*(:[^=]+)?=\s*(async\s+)?\($/.test(nextLine)) continue
      if (helperDoc && /^(export\s+)?(type|interface)\b/.test(nextLine)) continue
    }
    return { text: clean, line: lineIndex(src)(g.start) }
  }
  return null
}

/** 顶部注释的第一句(原文照抄,只折叠空白、去掉 markdown 的 `**`)。太短就再接一句。 */
export function excerptOf(text, max = 110) {
  // `── 标题 ──` 这类分隔装饰去掉,标题文字留下(很多文件头的第一行就是这个形状)
  const flat = text.replace(/[─━═]{2,}/g, ' ').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim()
  const sentences = flat.match(/[^。!?!?]+[。!?!?]?/g) || [flat]
  let out = sentences[0].trim()
  if (out.length < 18 && sentences[1]) out = `${out}${sentences[1].trim()}`
  return out.length > max ? `${out.slice(0, max - 1)}…` : out
}

/* ─────────────────────────── 引用面:导入 / 路径字面量 / 断言构成 ─────────────────────────── */

const PATH_RE = /^(src|docs|scripts|prisma|test|\.claude|\.gitea|\.github|design-system|vendor|public|e2e)\/[^\s*?`'"]+$/
const ROOT_FILE_RE = /^(CLAUDE\.md|AGENTS\.md|README\.md|package\.json|package-lock\.json|tsconfig\.json|next\.config\.mjs|Dockerfile|\.env\.example|docker-compose\.yml|fly\.toml|\.gitignore|\.dockerignore|middleware\.ts|tailwind\.config\.(ts|js)|postcss\.config\.(js|mjs))$/

/** 整个字符串字面量**就是**一条仓库路径才算(报错文案里提到的路径不算 —— selftest 反例)。 */
export function pathLiterals(L) {
  const out = []
  for (const s of L.strings) {
    if (s.hasExpr) continue
    if (isImportSpec(L, s)) continue // `import … from '../src/lib/x'` 是依赖,不是扫描面
    let v = s.value.trim()
    if (v !== s.value) continue
    v = v.replace(/^\.\//, '').replace(/^\.\.\//, '')
    if (PATH_RE.test(v) || ROOT_FILE_RE.test(v)) out.push({ value: v, pos: s.start })
  }
  return out
}

function isImportSpec(L, s) {
  const before = L.masked.slice(Math.max(0, s.start - 300), s.start)
  return /\bfrom\s*$/.test(before) || /\b(?:import|require)\s*\(\s*$/.test(before)
}

export function importsOf(L) {
  const out = { src: [], scripts: [], local: [], pkg: [] }
  for (const s of L.strings) {
    const before = L.masked.slice(Math.max(0, s.start - 300), s.start)
    const isStatic = /\bfrom\s*$/.test(before)
    const isDyn = /\b(?:import|require)\s*\(\s*$/.test(before)
    if (!isStatic && !isDyn) continue
    if (isStatic) {
      const stmtStart = before.lastIndexOf('import')
      if (stmtStart >= 0 && /^import\s+type\b/.test(before.slice(stmtStart))) continue
    }
    const v = s.value
    if (/^\.\.\/src\//.test(v)) out.src.push(v)
    else if (/^\.\.\/scripts\//.test(v)) out.scripts.push(v)
    else if (/^\.\//.test(v)) out.local.push(v)
    else out.pkg.push(v)
  }
  return out
}

function callCount(L, name) {
  return (L.masked.match(new RegExp(`(?<![\\w$])${esc(name)}\\s*\\(`, 'g')) || []).length
}

/* ─────────────────────────── 单文件分析 ─────────────────────────── */

const FUND_ISO_RE = /资金|账本|余额|分录|扣款|加钱|发钱|多发|超发|重复发|资损|派彩|提现|出款|充值|入账|幂等|租户|隔离|越权|权限|跨租户|tenantId|postJournal|ledger/i
const FUND_ISO_MODULES = /^src\/lib\/(ledger|ledgerSpec|money|fundsMath|withdrawals|deposits|custody|creditCash|rewardBudget\w*|tenant|adminScope|permissions|auth|txRetry|payout\w*|sweep\w*|tenantConfig\w*)\.ts$/

/**
 * @param ctx { root, repoList: string[], retiredNames: string[], helperReads: Map<string, boolean> }
 */
export function analyze(rel, src, ctx) {
  const L = lex(src)
  const lineOf = lineIndex(src)
  const blocks = testBlocks(L)
  const hs = helpers(L, blocks)
  const imp = importsOf(L)
  const trav = traversalVerdict(L, src)
  const fsCalls = ['readFileSync', 'existsSync', 'statSync', 'readdirSync', 'repoFiles', 'globSync'].reduce((n, f) => n + callCount(L, f), 0)
  const spawn = ['execFileSync', 'execSync', 'spawnSync'].reduce((n, f) => n + callCount(L, f), 0)
  const indirect = [...imp.local, ...imp.scripts].filter((p) => ctx.helperReads.get(p))
  const readsFS = fsCalls > 0 || spawn > 0 || indirect.length > 0
  const importsExec = imp.src.length > 0 || imp.scripts.length > 0

  // 路径串常省略扩展名(`read('src/lib/x')` 由 helper 补 `.ts`),按模块解析的几种写法都试一遍
  const resolves = (v) => ['', '.ts', '.tsx', '.mjs', '.js', '/index.ts'].some((ext) => existsSync(join(ctx.root, v + ext)))
  const paths = pathLiterals(L).map((p) => ({ ...p, line: lineOf(p.pos), exists: resolves(p.value) }))
  const uniqPaths = [...new Set(paths.map((p) => p.value))]

  // 断言构成
  const count = (re) => (L.masked.match(re) || []).length
  const nMatch = count(/(?<![\w$])assert\.(?:match|doesNotMatch)\s*\(/g)
  const nNeg = count(/(?<![\w$])assert\.doesNotMatch\s*\(/g)
  const nAll = count(/(?<![\w$.])assert(?:\.\w+)?\s*\(/g)

  // 负向断言里出现已退役机制的名字(D-143 ② 的候选:retiredMechanisms 登记表是它的上游)
  const negRetired = []
  if (!rel.endsWith('retiredMechanisms.test.ts')) {
    const negRe = /(?<![\w$])assert\.(?:doesNotMatch|ok|equal)\s*\(/g
    for (const m of L.masked.matchAll(negRe)) {
      const open = m.index + m[0].length - 1
      const { args } = callArgs(L, open)
      const a = args.slice(0, 2).join(' , ')
      const isNeg = /doesNotMatch/.test(m[0]) || /^!/.test(args[0] || '') || /,\s*false$/.test(a)
      if (!isNeg) continue
      for (const nm of ctx.retiredNames) if (a.includes(nm)) negRetired.push({ name: nm, line: lineOf(m.index) })
    }
  }

  // 当场空扫:repoFiles 的正则字面量在冻结快照里一个文件都匹配不到
  const emptyNow = []
  for (const s of trav.sites) {
    if (s.fn !== 'repoFiles') continue
    // 参数是常量名(`SRC_TS`)时,去文件里找它的正则定义
    let lit = s.arg
    if (/^[A-Za-z_$][\w$]*$/.test(lit)) {
      const def = L.code.match(new RegExp(`(?:const|let|var)\\s+${esc(lit)}\\s*(?::[^=]+)?=\\s*(\\/.+\\/[a-z]*)\\s*;?\\s*$`, 'm'))
      if (def) lit = def[1]
    }
    const rm = lit.match(/^\/(.*)\/([a-z]*)$/s)
    if (!rm) continue
    let re
    try { re = new RegExp(rm[1], rm[2]) } catch { continue }
    const hits = ctx.repoList.filter((f) => re.test(f)).length
    s.nowMatches = hits
    if (hits === 0) emptyNow.push({ line: s.line, arg: s.arg })
  }

  const header = headerOf(src, L, blocks, hs)
  const refsSrc = uniqPaths.filter((p) => p.startsWith('src/'))
  const refsDoc = uniqPaths.filter((p) => /^(docs\/|\.claude\/)|\.md$/.test(p))
  let target
  if (!readsFS) target = importsExec ? '行为' : '其他(不读文件也不调代码)'
  // 混合文件里「断措辞的几条 / 断行为的几条」**不在这里拆**:`assert.ok(src.includes(…))` 这类写法
  // 按断言方法数会被算成行为,拆出来的比例是假的。要拆得逐条追断言参数来自读文件还是调函数。
  else if (importsExec) target = '混合(调代码+读文本)'
  else if (refsDoc.length > refsSrc.length) target = '文档措辞'
  else if (refsSrc.length || trav.sites.length) target = '源码措辞'
  else target = '仓库结构/配置'

  const fundIso = FUND_ISO_RE.test(header ? header.text : '') || imp.src.some((p) => FUND_ISO_MODULES.test(p.replace(/^\.\.\//, '') + '.ts')) || refsSrc.some((p) => FUND_ISO_MODULES.test(p))

  return {
    file: rel,
    tests: blocks.length,
    importsExec,
    imports: imp,
    readsFS,
    fsCalls,
    spawn,
    indirect,
    behavior: importsExec && !readsFS,
    target,
    asserts: { all: nAll, match: nMatch, doesNotMatch: nNeg },
    traversal: trav,
    emptyNow,
    paths: uniqPaths.map((v) => ({ value: v, exists: paths.find((p) => p.value === v).exists, line: paths.find((p) => p.value === v).line })),
    missingPaths: uniqPaths.filter((v) => !paths.find((p) => p.value === v).exists),
    negRetired,
    header: header ? { line: header.line, excerpt: excerptOf(header.text), date: (header.text.match(/20\d\d-\d\d-\d\d/) || [null])[0] } : null,
    fundIso,
  }
}

/** 机械预判档位。退休只给「候选」,要人答出 D-143 的两条之一才落定。 */
export function preTier(r) {
  if (r.behavior) return { tier: '保留', why: '行为测试(调业务代码、不读文件)' }
  const retire = []
  if (r.missingPaths.length) retire.push(`①? 引用的路径已不存在:${r.missingPaths.join('、')}`)
  if (r.emptyNow.length) retire.push(`①? 遍历的正则当场匹配 0 个文件:${r.emptyNow.map((e) => `L${e.line}`).join('、')}`)
  if (r.negRetired.length) retire.push(`②? 负向断言里的名字已进退役登记表:${[...new Set(r.negRetired.map((x) => x.name))].join('、')}`)
  if (retire.length) return { tier: '退休候选', why: retire.join(';') }
  if (['none', 'implicit'].includes(r.traversal.verdict)) return { tier: '加固', why: `遍历无显式非空断言(${r.traversal.verdict})` }
  return { tier: '保留', why: r.fundIso ? '防资金/隔离形态' : '—' }
}

/* ─────────────────────────── 仓库级:扫描面 + 上下文 ─────────────────────────── */

function gitList(root, args) {
  return execFileSync('git', ['ls-files', '-z', ...args], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean)
}

/** 扫描面前置断言:两种取法必须一致且 ≥ 200。对不上直接抛,带差集。 */
export function scanSurface(root) {
  const byFs = readdirSync(join(root, 'test')).filter((f) => f.endsWith('.test.ts')).map((f) => `test/${f}`).sort()
  const byGit = [...new Set([...gitList(root, ['--', 'test']), ...gitList(root, ['--others', '--exclude-standard', '--', 'test'])])]
    .filter((f) => /^test\/[^/]+\.test\.ts$/.test(f) && existsSync(join(root, f))).sort()
  const onlyFs = byFs.filter((f) => !byGit.includes(f))
  const onlyGit = byGit.filter((f) => !byFs.includes(f))
  if (onlyFs.length || onlyGit.length) {
    throw new Error(`前置断言失败:两种取法的扫描面对不上 —— 只在目录里 ${onlyFs.length} 个(${onlyFs.slice(0, 5).join(', ')}),只在 git 里 ${onlyGit.length} 个(${onlyGit.slice(0, 5).join(', ')})`)
  }
  if (byFs.length < 200) throw new Error(`前置断言失败:只扫到 ${byFs.length} 个 test/*.test.ts —— 扫描面塌了`)
  return byFs
}

function retiredNamesAt(root) {
  const p = join(root, 'src/lib/retiredMechanisms.ts')
  if (!existsSync(p)) return []
  const L = lex(readFileSync(p, 'utf8'))
  const out = []
  for (const m of L.code.matchAll(/names:\s*\[([^\]]*)\]/g)) for (const s of m[1].matchAll(/'([^']+)'|"([^"]+)"/g)) out.push(s[1] || s[2])
  return out
}

// ⚠️ `git log --name-only` 出的是**相对 git 根**的路径(2026-12-19 T00c,L-213 同形)。原来直接拿它当键,
// 而查表用的是项目相对路径(`test/x.test.ts`)—— 项目在 git 子目录时(本仓库:`betting/test/x.test.ts`)
// 一条都对不上,`addedAt` 全为 null(实测 562 行 0 行有日期)。去前缀的取法在 repo-shape.mjs。
function addDates(root) {
  const out = new Map()
  let raw = ''
  let prefix = ''
  try { prefix = repoShape(root).prefix } catch { return out }
  try { raw = execFileSync('git', ['log', '--diff-filter=A', '--format=@%ad', '--date=short', '--name-only', '--', 'test'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }) } catch { return out }
  let date = null
  for (const line of raw.split('\n')) {
    if (line.startsWith('@')) date = line.slice(1)
    else if (line.trim()) {
      const rel = toProjectPath(prefix, line.trim())
      if (rel !== null) out.set(rel, date) // 从新到旧,最后写入的是最早那次新增
    }
  }
  return out
}

export function scanRepo(root) {
  const files = scanSurface(root)
  const repoList = [...new Set([...gitList(root, []), ...gitList(root, ['--others', '--exclude-standard'])])].filter((f) => existsSync(join(root, f)))
  const helperReads = new Map()
  for (const f of readdirSync(join(root, 'test')).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
    const L = lex(readFileSync(join(root, 'test', f), 'utf8'))
    const reads = /(?<![\w$])(readFileSync|readdirSync|execFileSync|execSync)\s*\(/.test(L.masked)
    helperReads.set(`./${f.replace(/\.ts$/, '')}`, reads && f !== 'scanFiles.ts' && f !== 'sliceAt.ts')
  }
  for (const f of readdirSync(join(root, 'scripts')).filter((f) => /\.(mjs|js)$/.test(f))) {
    const L = lex(readFileSync(join(root, 'scripts', f), 'utf8'))
    helperReads.set(`../scripts/${f}`, /(?<![\w$])(readFileSync|readdirSync|execFileSync|execSync)\s*\(/.test(L.masked))
  }
  const ctx = { root, repoList, retiredNames: retiredNamesAt(root), helperReads }
  const dates = addDates(root)
  return files.map((rel) => {
    const r = analyze(rel, readFileSync(join(root, rel), 'utf8'), ctx)
    r.addedAt = dates.get(rel) || null
    r.pre = preTier(r)
    return r
  })
}

/* ─────────────────────────── selftest:每条规则一个正例 + 一个反例 ─────────────────────────── */

export function selftest() {
  const fails = []
  const eq = (name, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) fails.push(`${name}:得到 ${JSON.stringify(got)},应为 ${JSON.stringify(want)}`) }
  const tv = (s) => traversalVerdict(lex(s), s)

  // ① 遍历点只认调用形式(L-89 的反例:globals.css / globalThis / 注释 / 字符串 / 正则 / 前缀名)
  eq('①正例', traversalSites(lex("const a = repoFiles(/x/); fs.readdirSync(d);")).sites.map((s) => s.fn), ['repoFiles', 'readdirSync'])
  eq('①反例', traversalSites(lex([
    "// repoFiles(/x/) 在注释里",
    "const s = 'readdirSync(dir)';",
    "const r = /repoFiles\\(/;",
    "const g = globalThis; readFileSync('src/app/globals.css');",
    "myrepoFiles(1); repoFilesX(2);",
  ].join('\n'))).sites.length, 0)

  // ② 导入:注释里、路径字符串里的 ../src/ 不算;import type 不算
  eq('②正例', importsOf(lex("import { a } from '../src/lib/a';\nconst m = await import('../scripts/x.mjs');")), { src: ['../src/lib/a'], scripts: ['../scripts/x.mjs'], local: [], pkg: [] })
  eq('②反例', importsOf(lex("// import { a } from '../src/lib/a'\nimport type { T } from '../src/lib/t';\nreadFileSync('../src/lib/b.ts');")).src.length, 0)

  // ③ test 块:`re.test(s)` 不是 test 块
  eq('③正例', testBlocks(lex("test('a', () => { x(); });\ndescribe('b', () => {});")).length, 2)
  eq('③反例', testBlocks(lex("const ok = /x/.test(s) && re.test(t);")).length, 0)

  // ④ 非空断言:逐档
  eq('④ok', tv("test('t', () => { const files = repoFiles(/a/); assert.ok(files.length > 10); for (const f of files) {} });").verdict, 'ok')
  eq('④none', tv("test('t', () => { const bad = []; for (const f of repoFiles(/a/)) { if (x) bad.push(f); } assert.deepEqual(bad, []); });").verdict, 'none')
  eq('④反例·锚点断言不算', tv("test('t', () => { const files = repoFiles(/a/); const i = src.indexOf('x'); assert.ok(i > 0); assert.deepEqual(files.filter(p), []); });").verdict, 'none')
  eq('④copy', tv("test('t', () => { const off = repoFiles(/a/).filter(p); assert.deepEqual(off, []); assert.ok(repoFiles(/a/).length > 5); });").verdict, 'copy')
  eq('④sibling', tv([
    "function pages() { const out = []; for (const e of readdirSync('x')) out.push(e); return out; }",
    "test('用', () => { assert.deepEqual(pages().filter(bad), []); });",
    "test('下界', () => { assert.ok(pages().length >= 3); });",
  ].join('\n')).verdict, 'sibling')
  eq('④计数器', tv("test('t', () => { let n = 0; for (const f of repoFiles(/a/)) { n++; } assert.ok(n >= 2); });").verdict, 'ok')
  eq('④implicit', tv("test('t', () => { const s = repoFiles(/a/).filter(p); assert.deepEqual(s.sort(), ['x']); });").verdict, 'implicit')
  eq('④模块级', tv("const FILES = repoFiles(/a/);\nassert.ok(FILES.length > 1);\ntest('t', () => { assert.deepEqual(FILES.filter(p), []); });").verdict, 'ok')
  eq('④已知实例', tv("test('t', () => { const scanned = repoFiles(/a/); assert.ok(scanned.includes('src/x.ts')); assert.deepEqual(scanned.filter(p), []); });").verdict, 'ok')
  eq('④派生', tv("test('t', () => { const files = repoFiles(/a/); const ts = files.filter(q); assert.ok(ts.length >= 4); });").verdict, 'ok')

  // ⑤ 路径字面量:整串是路径才算;报错文案里的、注释里的、带插值的都不算
  eq('⑤正例', pathLiterals(lex("const H = 'docs/handover-deployment.md'; read('../src/lib/a.ts'); r('CLAUDE.md');")).map((p) => p.value), ['docs/handover-deployment.md', 'src/lib/a.ts', 'CLAUDE.md'])
  eq('⑤反例', pathLiterals(lex("assert.ok(x, '交接文档 docs/handover-deployment.md 里没写');\n// 'docs/x.md'\nconst p = `docs/${n}.md`;\nconst q = 'docs/*.md';")).length, 0)

  // ⑥ 顶部注释:跳过 import 旁注与 helper 的 JSDoc;文件开头贴着 import 的算;都没有 = 无出处
  const hd = (s) => { const L = lex(s); const b = testBlocks(L); return headerOf(s, L, b, helpers(L, b)) }
  eq('⑥跳旁注', hd("import a from 'a';\n// 旁注:为什么引这个\nimport b from 'b';\n/** helper 的说明 */\nfunction h() {}\n\n// 真正的文件头:防 X 形态。\n\ntest('t', () => {});")?.text, '真正的文件头:防 X 形态。')
  eq('⑥文件开头', hd("// 文件头:防 Y。\nimport a from 'a';\ntest('t', () => {});")?.text, '文件头:防 Y。')
  eq('⑥长段贴 helper 仍算文件头', hd("import a from 'a';\n// 产物守卫:防 Z。\n//\n// 为什么需要它。\nconst read = (p) => a(p);\ntest('t', () => {});")?.text.split('\n')[0], '产物守卫:防 Z。')
  eq('⑥反例·JSDoc 贴 helper 不算', hd("import a from 'a';\n/**\n * 这个 helper 做什么\n * 第二行\n */\nfunction h() {}\ntest('t', () => {});"), null)
  eq('⑥无出处', hd("import a from 'a';\n// 旁注\nimport b from 'b';\nconst x = 1; // 行尾\ntest('t', () => { // 块内注释\n});"), null)

  // ⑦ 词法:除号不是正则;正则里的引号不开字符串
  eq('⑦除号', lex("const r = a / b / c; const s = 'k';").strings.map((s) => s.value), ['k'])
  eq('⑦正则里的引号', lex("const ok = /'/.test(s); const t = 'z';").strings.map((s) => s.value), ['z'])

  // ⑧ 退役名:只认负向断言
  // 夹具名故意用编的 —— 真登记名写进这里,本文件自己就会撞上退役登记表的全仓扫描
  const neg = analyze('test/x.test.ts', "test('t', () => { assert.doesNotMatch(src, /ZzGoneAlpha/); assert.match(src, /ZzGoneBeta/); });", { root: '.', repoList: [], retiredNames: ['ZzGoneAlpha', 'ZzGoneBeta'], helperReads: new Map() })
  eq('⑧只认负向', neg.negRetired.map((x) => x.name), ['ZzGoneAlpha'])

  return fails
}

/* ─────────────────────────── CLI ─────────────────────────── */

function main() {
  const argv = process.argv.slice(2)
  const fails = selftest()
  if (fails.length) {
    console.error(`selftest 失败 ${fails.length} 条 —— 不输出扫描结果:\n  ${fails.join('\n  ')}`)
    process.exit(1)
  }
  if (argv.includes('--selftest')) { console.log('selftest 全过'); return }
  const ri = argv.indexOf('--root')
  const root = resolve(ri >= 0 ? argv[ri + 1] : process.cwd())
  let rows
  try {
    rows = scanRepo(root)
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e))
    process.exit(1)
  }
  if (argv.includes('--json')) { process.stdout.write(JSON.stringify({ root, rows }, null, 1)); return }
  if (argv.includes('--sites')) {
    for (const r of rows) {
      for (const s of r.traversal.sites) {
        const ev = s.consumers.map((c) => `${c.consumer}=${c.v}${c.line ? `@L${c.line}` : ''}`).join(' ')
        console.log(`${r.file}:${s.line}\t${s.verdict}\t${s.fn}(${s.arg.slice(0, 40)})\t${ev}`)
      }
    }
    return
  }
  const tally = (k) => rows.reduce((m, r) => ((m[k(r)] = (m[k(r)] || 0) + 1), m), {})
  const refBy = (p) => rows.filter((r) => r.paths.some((x) => x.value === p)).length
  console.log(`扫描面:${rows.length} 个 test/*.test.ts(目录与 git 两种取法一致)· 根 ${root}`)
  console.log('预判档位', tally((r) => r.pre.tier))
  console.log('遍历结论', tally((r) => r.traversal.verdict))
  console.log(`行为测试 ${rows.filter((r) => r.behavior).length} · 遍历(调用形式) ${rows.filter((r) => r.traversal.rawSites).length} · 无出处 ${rows.filter((r) => !r.header).length}`)
  console.log(`校准:按路径引用 docs/handover-deployment.md ${refBy('docs/handover-deployment.md')} · docs/CHANGELOG.md ${refBy('docs/CHANGELOG.md')} · CLAUDE.md ${refBy('CLAUDE.md')}`)
  const bad = rows.filter((r) => r.behavior && r.pre.tier !== '保留')
  if (bad.length) { console.error(`行为测试被判成非保留:${bad.map((r) => r.file).join(', ')}`); process.exit(1) }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main()
