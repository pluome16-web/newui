#!/usr/bin/env node
/**
 * 扫描器 · E2「裸 SQL 绕过租户守卫」形态
 *
 * 战役 docs/campaigns/2026-09-07-按形态扫全仓/ · T02(只读单)
 *
 * 为什么需要它:`test/tenantScopeGuard.test.ts` 扫的是 Prisma 集合型查询
 * (findMany/count/groupBy…),`$queryRaw` / `$executeRaw` 完全不在它的视野里。
 * 那一面此前没有任何机械判据。
 *
 * ── 与基线 grep 的关系(这是本脚本存在的理由)────────────────────────────
 * 基线命令是「文件正文里出现过 tenantId 吗」:
 *     grep -rl "queryRaw\|executeRaw" src --include='*.ts'   → 58 文件
 *     其中正文不含 tenantId / tenant_id                      → 11 文件
 * 那是**文件级**判据,会漏掉最常见的形态:**一个文件里有 10 条 SQL,9 条带了
 * 租户条件、第 10 条没带** —— 文件正文当然含 tenantId,基线 grep 判它干净。
 * 本脚本按**语句**判(逐个 tagged template 抽出 SQL 正文 + 插值表达式),
 * 所以它的命中面是基线的超集。selftest 的 fixture ④ 专门钉住这个差别。
 *
 * ── 扫描面 ────────────────────────────────────────────────────────────
 * 走**文件系统**,不走 `git ls-files`。理由见 .claude/rules/change-discipline.md ②ᶻ′:
 * 按 git 取集合的扫描器对「尚未 git add 的新代码」是瞎的,而那正是最该被扫的一批。
 *
 * ── 用法 ──────────────────────────────────────────────────────────────
 *   node scripts/scan-rawsql-tenant.mjs             # 扫描(会先跑 selftest)
 *   node scripts/scan-rawsql-tenant.mjs --selftest  # 只跑 selftest
 *   node scripts/scan-rawsql-tenant.mjs --json      # 机器可读
 *   node scripts/scan-rawsql-tenant.mjs --baseline  # 复现文件级基线(那 11 个)
 *
 * selftest 不过 → 直接退出且**不输出扫描结果**。一个自己都没验过的扫描器,
 * 它的「零命中」和「扫崩了」长得一模一样。
 */

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { RAW_SQL_SCOPES, scopesFor } from './rawSqlTenantScopes.mjs'

const ROOT = process.cwd()
const TENANT_RE = /tenant_?id/i

// 顺序有讲究:Unsafe 变体必须排在前面,否则 `$queryRaw` 会先匹配掉
// `$queryRawUnsafe` 的前缀(与 .au-hall / .au-hall-ic 同一个前缀坑)。
const METHODS = [
  { name: '$queryRawUnsafe', kind: 'read', unsafe: true },
  { name: '$executeRawUnsafe', kind: 'write', unsafe: true },
  { name: '$queryRaw', kind: 'read', unsafe: false },
  { name: '$executeRaw', kind: 'write', unsafe: false },
]

/** 插值哨兵:`${…}` 在 `holed` 里的替身。选控制字符,SQL 正文里不可能自然出现。 */
const HOLE = '\u0000'

/* ─────────────────── 表名 → 这条 SQL 到底碰了哪些业务表 ─────────────────── */

/**
 * 从 `prisma/schema.prisma` 抽出**全部模型名**。纯函数(文本进、集合出),
 * 好让 selftest 喂自己的小 schema,不受真 schema 变动影响。
 *
 * ⚠️ **只要「是不是本仓库的业务表」,不要「这张表有没有 tenantId 列」。**
 * 一度想按后者放行(没有 tenantId 的表 = 无租户维度 = 自动合规),那是**错的**:
 * `CentralEvent` / `CentralSnapshotRow` / `OutboxEvent` 都没有 tenantId 列,
 * 而它们的 payload 装的正是**逐行复制过来的租户业务数据**;
 * `snapshotTable` 更是把任意业务表整表导出。按列放行会把全仓风险最高的几条静默豁免掉,
 * 而它们恰恰是最需要有人写下「靠什么挡住租户身份」的那几条。
 * 所以判据是:**碰了业务表就要有人签字**(签在登记表里),签的内容才是「靠哪一维隔离」。
 */
export function schemaModels(schemaText) {
  const out = new Set()
  for (const m of schemaText.matchAll(/^model\s+(\w+)\s*\{/gm)) out.add(m[1])
  return out
}

/** 读真 schema(有 IO,与 `analyze` 分开,保持后者是纯函数)。 */
export function loadModels(root = ROOT) {
  return schemaModels(readFileSync(join(root, 'prisma', 'schema.prisma'), 'utf8'))
}

/**
 * 这条 SQL 碰了哪些**已知业务表**,以及表名是不是插值拼出来的。
 *
 * 口径故意**宽**:扫的是「正文里出现的所有带引号标识符」,不是「FROM/JOIN 后面那个」。
 * 理由是语法形态太多(`FROM a, b` / `USING` / CTE / 子查询 / `MERGE INTO`),
 * 按语法收窄必然漏掉某一种,而漏掉的那一种没有任何信号。
 * 宽的代价是可能把同名列当成表 —— 那只会**多要一次签字**,不会放过任何一条。
 */
export function tablesOf(rawProbe, models) {
  // `$queryRawUnsafe("SELECT * FROM \"User\"")` 这种普通字符串实参里,表名的引号是**转义**的。
  // 不还原的话 `\"User\"` 匹配不上 `"User"` —— 整条被判成「一张表都没碰」而静默放行
  // (selftest ⑦ 当场抓到的:改完 no-table 档它立刻从 FLAG 掉成 no-table)。
  const probe = rawProbe.replace(/\\"/g, '"')
  const hit = new Set()
  for (const m of probe.matchAll(/"([A-Za-z_][A-Za-z0-9_]*)"/g)) if (models.has(m[1])) hit.add(m[1])
  // 表位置上出现哨兵 = 表名由插值拼出来,静态判不了它碰哪张表
  const dynamic = /\b(?:from|join|into|update|using)\s+(?:only\s+)?"?[\w.]*\u0000/i.test(probe)
  return { tables: [...hit].sort(), dynamic }
}

/**
 * 逐字符读一个模板字面量,返回 { end, literal, holed, exprs }。处理转义与嵌套模板。
 *
 * `holed` = 正文里每个 `${…}` 换成一个哨兵字符(`HOLE`),**位置保留**。
 * 它是「表名是不是插值拼出来的」唯一能问的地方 —— `literal` 把插值整个丢掉了,
 * 于是 `FROM "${table}"` 在 `literal` 里长成 `FROM ""`,与「这条 SQL 一张表都不碰」
 * 一模一样。少了 holed,`snapshotTable` 那条**整表导出**会被判成无表语句静默放行,
 * 而它恰好是全仓风险最高的一条(见 rawSqlTenantScopes.mjs 的 reporting/snapshotTable)。
 */
function readTemplate(src, i) {
  if (src[i] !== '`') return null
  let j = i + 1
  let literal = ''
  let holed = ''
  const exprs = []
  while (j < src.length) {
    const c = src[j]
    if (c === '\\') { j += 2; continue }
    if (c === '`') return { end: j, literal, holed, exprs }
    if (c === '$' && src[j + 1] === '{') {
      let k = j + 2
      let depth = 1
      let expr = ''
      while (k < src.length) {
        const ch = src[k]
        if (ch === '`') {                       // 嵌套模板:整段吞掉
          const nested = readTemplate(src, k)
          if (!nested) break
          expr += src.slice(k, nested.end + 1)
          k = nested.end + 1
          continue
        }
        if (ch === '{') depth++
        else if (ch === '}') { depth--; if (depth === 0) break }
        expr += ch
        k++
      }
      exprs.push(expr)
      holed += HOLE
      j = k + 1
      continue
    }
    literal += c
    holed += c
    j++
  }
  return null // 未闭合
}

/** 从 `(` 起读到配对的 `)`,返回参数原文。 */
function readCall(src, i) {
  if (src[i] !== '(') return null
  let j = i + 1
  let depth = 1
  let out = ''
  while (j < src.length) {
    const c = src[j]
    if (c === '`') {
      const nested = readTemplate(src, j)
      if (!nested) break
      out += src.slice(j, nested.end + 1)
      j = nested.end + 1
      continue
    }
    if (c === "'" || c === '"') {              // 普通字符串,整段吞掉
      let k = j + 1
      while (k < src.length && src[k] !== c) { if (src[k] === '\\') k++; k++ }
      out += src.slice(j, k + 1)
      j = k + 1
      continue
    }
    if (c === '(') depth++
    else if (c === ')') { depth--; if (depth === 0) return { end: j, arg: out } }
    out += c
    j++
  }
  return null
}

/**
 * 收集文件内的 `Prisma.sql` 片段,建立「标识符 → SQL 正文」映射。
 *
 * 三种赋值形态都要认(实测 providerRoundsSql.ts 三种全用上了):
 *   const w = Prisma.sql`…`            直接赋值
 *   const arr = [Prisma.sql`…`]        数组字面量(条件 where 的常见起手式)
 *   arr.push(Prisma.sql`…`)            往数组里追加
 * 然后做**传递闭包**:片段 A 的插值里引用了片段 B,就把 B 的正文并进 A。
 * 少了这一步,`folded` → `candWhere` → `t."tenantId" = ${tenantId}` 这条链断在第一跳,
 * 一条**完全正确**的租户作用域查询会被报成命中 —— 而守卫红在正确代码上比不扫更糟。
 */
function collectFragments(src) {
  const frags = new Map()
  const add = (name, text) => frags.set(name, (frags.get(name) || '') + ' ' + text)
  const grab = (idx) => {
    const tpl = readTemplate(src, idx)
    return tpl ? tpl.literal + ' ' + tpl.exprs.join(' ') : null
  }
  // const NAME = Prisma.sql`…`  /  const NAME = [ … Prisma.sql`…`
  const assign = /(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*(?::[^=]*)?=\s*\[?\s*Prisma\.sql\s*`/g
  let m
  while ((m = assign.exec(src))) { const t = grab(assign.lastIndex - 1); if (t) add(m[1], t) }
  // NAME.push(Prisma.sql`…`)
  const push = /([A-Za-z0-9_$]+)\s*\.push\(\s*Prisma\.sql\s*`/g
  while ((m = push.exec(src))) { const t = grab(push.lastIndex - 1); if (t) add(m[1], t) }
  // 传递闭包:片段引用片段。三轮足够本仓库最深的链(folded → candWhere → 字面量)。
  for (let pass = 0; pass < 3; pass++) {
    for (const [name, body] of [...frags]) {
      for (const [other, otherBody] of frags) {
        if (other === name) continue
        if (new RegExp(`\\b${other.replace(/\$/g, '\\$')}\\b`).test(body) && !body.includes(otherBody)) {
          frags.set(name, body + ' ' + otherBody)
        }
      }
    }
  }
  return frags
}

/**
 * 注释剥离:把 // 与块注释内容换成等长空格,**保持字节位置不变**(行号与切片都不受影响)。
 * 字符串与模板字面量原样保留 —— 裸 SQL 就住在里面。
 * 理由:不滤注释的话,一句「别在 $queryRaw 里裸绑 Date」的注释会被当成一条真 SQL
 * (实测 analyticsQuery.ts:210 与 deploymentConfig.ts:426 就是这么被误报的)。
 */
function stripComments(src) {
  const out = src.split('')
  let i = 0
  const blank = (a, b) => { for (let k = a; k < b; k++) if (out[k] !== '\n') out[k] = ' ' }
  while (i < src.length) {
    const c = src[i]
    if (c === '\\') { i += 2; continue }
    if (c === '`' || c === "'" || c === '"') {
      const q = c
      let j = i + 1
      while (j < src.length) {
        if (src[j] === '\\') { j += 2; continue }
        if (src[j] === q) break
        j++
      }
      i = j + 1
      continue
    }
    if (c === '/' && src[i + 1] === '/') { let j = src.indexOf('\n', i); if (j < 0) j = src.length; blank(i, j); i = j; continue }
    if (c === '/' && src[i + 1] === '*') { let j = src.indexOf('*/', i + 2); j = j < 0 ? src.length : j + 2; blank(i, j); i = j; continue }
    i++
  }
  return out.join('')
}

/**
 * 按行收敛判定:`WHERE id = $1` / `WHERE "userId" = $1` 这类。
 * 与 test/tenantScopeGuard.test.ts 头部登记的口子②同源 —— 它不判这类,理由是那属于
 * 另一类风险(IDOR),由「先查归属再决定」的写法管,不是隔离。
 * 单列成一档而不是并进 ok,是为了让它在报告里**数得出来**:悄悄归进合规的话这一整档没人看。
 *
 * ⚠️ 列名必须整词匹配:第一版写成 /(?:id|userId)"?\s*=/i,而 `"instanceId" = ` 里的
 * `Id"` 当场命中 —— 中央汇聚那三条按 instanceId 取数的 SQL 被误判成「按行收敛」放过了。
 * 与 .au-hall / .au-hall-ic 是同一个坑,这次栽在 SQL 列名上。
 */
/**
 * 「按行收敛」认哪几个列。**这是一张登记表,不是一条正则里的顺手清单**
 * (T02 自评为 H4「硬编码清单」形态:随手加一列 = 悄悄放宽一档,而没有任何信号)。
 * 守卫 `test/rawSqlTenantGuard.test.ts` 断言这张表**逐字**等于下面这几项 ——
 * 想加一列,得改守卫,那一刻会有人看见。每列都要写清凭什么算「收敛到一行」:
 */
export const BY_ID_COLUMNS = [
  'id',        // 主键:cuid,全局唯一,拿不到就查不出
  'userId',    // 归属到人:调用方的会话决定它,归属校验在调用点
  'user_id',   // 同上,蛇形写法
  'orderId',   // 归属到单
  'txId',      // 归属到一笔交易
  // ⚠️ **`accountId` 有意不在这张表里**(2026-09-09,T05 实测后撤回)。
  // T02 把「漏了 accountId」记成本扫描器的已知局限,建议补全。**补进去当场证伪失败**:
  // `BY_ID_RE` 是「WHERE 之后 120 字内出现该列」的文本判据,不认子查询边界 ——
  // 而 `systemBalanceRollup.ts` 的全平台快照重算正好长这样:
  //     UPDATE "Account" a SET balance = (SELECT SUM(p.amount) … WHERE p."accountId" = a.id)
  //     WHERE a."userId" IS NULL
  // 子查询里那个 `accountId =` 让整条被判成「按行收敛」,于是**跨全平台重算余额**
  // 这条(T02 的 E2-10、本轮风险最高的写侧语句之一)被静默放行,而扫描器全绿。
  // 改成「只看括号深度 0 的 WHERE」也不行:`ledger.ts` 玩家流水的收敛条件长在 CTE 里,
  // 外层是 `WHERE TRUE`,同样判不出来。
  // 结论:**这一档不补**。两条真正按账户收敛的语句改为逐条进 `rawSqlTenantScopes.mjs`
  // 签字(那里能写清「账户对象自带 tenantId」这种正则表达不了的理由)。
  // 教训:补一个「看起来该补」的漏洞,可能让守卫在更承重的地方空转 —— 先证伪再补。
]

/**
 * 「按行收敛」的右边必须是**一个标量绑定值**(2026-09-18,六合彩结算吞吐 T04 证伪 F5b 引出)。
 *
 * 原判据是「WHERE 后 120 字内出现 `id =` 或 `id IN`」,**不看右边是什么**。于是凡是
 * 「id 来自一组值」的批量写 —— `FROM unnest(${ids}) v … WHERE b.id = v.id`、
 * `id = ANY(${ids})`、`id IN (${Prisma.join(ids)})`、`id IN (SELECT unnest(…))`、
 * 乃至 `id IN (SELECT id FROM "X" WHERE createdAt < …)` 这种**全表子查询** ——
 * 都被归进「按行收敛」而静默放行。T04 实测:把结算批 SQL 的 `"tenantId" = ${tenantId}`
 * 删掉,扫描器 18 → 19 条 by-id、零信号。而数组是调用方传进来的,**完全可能跨租户**;
 * 那不是 IDOR(一行),是一批 —— 与 tenantScopeGuard 口子②「按行收敛」的前提不符。
 *
 * 所以这一档只认两种右边:tagged template 的插值哨兵(`= ${x}`),或 Unsafe 形态的 `$1`。
 * 并且:
 *   · 插值后面紧跟数组转型(`${ids}::text[]`)不算标量;
 *   · 插值表达式本身是片段 / 列表(`Prisma.join` / `Prisma.sql` / `Prisma.raw` / `unnest`)不算标量。
 * `IN` 整个撤出这一档:IN 的右边按定义就是一组值。
 * 判定只收窄、不放宽:被撤出来的语句要么补租户条件,要么进登记表签字。
 */
const SCALAR_BIND = '(?:\\u0000|\\$\\d+)(?!\\s*::\\s*"?[A-Za-z_][A-Za-z0-9_]*"?\\s*\\[\\])'
const BY_ID_RE = new RegExp(
  '\\bwhere\\b[\\s\\S]{0,120}?(?<![A-Za-z0-9_])"?\\b(?:' + BY_ID_COLUMNS.join('|') + ')\\b"?\\s*=\\s*' + SCALAR_BIND, 'gi')
const NON_SCALAR_EXPR = /\bPrisma\s*\.\s*(?:join|sql|raw)\b|\bunnest\b/

/**
 * 按行收敛判定。`holed` = 插值换成哨兵后的正文;`holeExprs[i]` = 第 i 个哨兵原本的表达式
 * (调用形态也按同一条替换规则抽出来,下标与哨兵一一对应)。
 * 逐个候选看:任一候选的右边是真标量就算 by-id。
 */
export function isById(holed, holeExprs = []) {
  BY_ID_RE.lastIndex = 0
  for (let m; (m = BY_ID_RE.exec(holed));) {
    const end = m.index + m[0].length
    if (holed[end - 1] === HOLE) {
      let idx = -1
      for (let k = 0; k < end; k++) if (holed[k] === HOLE) idx++
      if (NON_SCALAR_EXPR.test(holeExprs[idx] ?? '')) { BY_ID_RE.lastIndex = m.index + 1; continue }
    }
    return true
  }
  return false
}

const lineOf = (src, idx) => src.slice(0, idx).split('\n').length

/** 最近的一个上文函数/常量名,用来在报告里指位置。 */
function enclosing(src, idx) {
  const head = src.slice(0, idx)
  const re = /(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)|(?:export\s+)?const\s+([A-Za-z0-9_$]+)\s*=/g
  let m, last = null
  while ((m = re.exec(head))) last = m[1] || m[2]
  return last || '(top-level)'
}

/**
 * 主判定:从一份源码里抽出所有裸 SQL 语句并分类。**纯函数,无 IO** ——
 * 模型清单由 `ctx.models` 传进来(`loadModels()` 负责那次 IO)。
 * 收 ctx 而不是自己去读 schema,是为了让 selftest 喂自己的小 schema:
 * fixture 不该随真 schema 改动一起红。
 */
export function analyze(rawSrc, file = '<mem>', ctx = { models: new Set() }) {
  const models = ctx.models ?? new Set()
  const src = stripComments(rawSrc)
  const frags = collectFragments(src)
  const out = []
  for (const meth of METHODS) {
    let from = 0
    for (;;) {
      const at = src.indexOf(meth.name, from)
      if (at < 0) break
      from = at + meth.name.length
      // 前缀防护:`$queryRaw` 不许匹配到 `$queryRawUnsafe`
      if (!meth.unsafe && /[A-Za-z0-9_$]/.test(src[at + meth.name.length] || '')) continue
      // 跳过定义处 / 类型位置(极少见,但别把 import 当调用)
      let k = at + meth.name.length
      while (k < src.length && /\s/.test(src[k])) k++
      if (src[k] === '<') { let d = 1; k++; while (k < src.length && d > 0) { if (src[k] === '<') d++; if (src[k] === '>') d--; k++ } }
      while (k < src.length && /\s/.test(src[k])) k++

      let literal = '', holed = '', exprs = [], holeExprs = [], form = null
      if (src[k] === '`') {
        const tpl = readTemplate(src, k)
        if (!tpl) continue
        literal = tpl.literal; holed = tpl.holed; exprs = tpl.exprs; holeExprs = tpl.exprs; form = 'template'
      } else if (src[k] === '(') {
        const call = readCall(src, k)
        if (!call) continue
        // 调用形态里 `${…}` 是**原文**(readCall 照抄源码,不解析插值),
        // 所以哨兵要自己打进去,否则 `$queryRawUnsafe(`… FROM "${t}"`)` 判不出动态表名。
        literal = call.arg; holed = call.arg.replace(/\$\{[^{}]*\}/g, HOLE)
        holeExprs = [...call.arg.matchAll(/\$\{([^{}]*)\}/g)].map((x) => x[1])
        exprs = []; form = meth.unsafe ? 'unsafe-call' : 'call'
      } else continue

      // 一层片段解析:插值里引用的本地 Prisma.sql 片段,把它的正文并进来
      // 引用面:tagged template 形态看插值;`$queryRaw(Prisma.sql`…`)` 调用形态
      // 整个实参就是引用面(插值被 readCall 一并吞进 literal 了,exprs 为空)。
      const refText = exprs.join(' ') + (form === 'template' ? '' : ' ' + literal)
      let fragText = ''
      for (const [name, body] of frags) {
        if (new RegExp(`\\b${name.replace(/\$/g, '\\$')}\\b`).test(refText)) fragText += ' ' + body
      }

      const inLiteral = TENANT_RE.test(literal)
      const inExpr = exprs.some((e) => TENANT_RE.test(e))
      const inFrag = TENANT_RE.test(fragText)
      const { tables, dynamic } = tablesOf(holed, models)

      out.push({
        file,
        line: lineOf(src, at),
        fn: enclosing(src, at),
        method: meth.name,
        kind: meth.kind,
        form,
        tables,
        dynamicTable: dynamic,
        // 判定阶梯,顺序即优先级:
        //   ok-*      租户条件在正文 / 插值 / 本地片段里
        //   by-id     按行收敛(IDOR 面,不是隔离面 —— 与 tenantScopeGuard 口子②同源)
        //   no-table  一张业务表都没碰(SELECT 1 / SAVEPOINT / SHOW / advisory 锁 /
        //             information_schema / pg_catalog / DDL)。**表名是插值拼的不算**,
        //             那种静态看不见表,必须有人签字。
        //   FLAG      碰了业务表又没有租户条件 → 必须进 rawSqlTenantScopes 登记表
        verdict: inLiteral ? 'ok-literal' : inExpr ? 'ok-interp' : inFrag ? 'ok-fragment'
          : isById(holed, holeExprs) ? 'by-id'
          : (!dynamic && tables.length === 0) ? 'no-table' : 'FLAG',
        // `sql` 是给人看的(截断到 160);`sqlFull` 是给登记表**定位**用的完整归一化正文。
        // 两者分开是必需的:centralRecon 有两条语句前 160 字**逐字相同**,
        // 拿截断版当锚点的话,一条登记会同时命中两条 —— 那正是「一条断言盖多个落点」
        // (纪律 ②⁷):删掉其中一条照样绿。
        sql: literal.replace(/\s+/g, ' ').trim().slice(0, 160),
        sqlFull: literal.replace(/\s+/g, ' ').trim(),
      })
    }
  }
  return out.sort((a, b) => a.line - b.line)
}

/* ─────────────────────────── selftest ───────────────────────────
 * 两个方向都要断。只断「正例判合规」的话,把判定改成恒真照样绿。
 */
/**
 * selftest 用的**合成** schema —— 不读真 schema。
 * 真 schema 一改 fixture 就红的话,红的原因与 fixture 要守的东西无关(纪律:
 * 红在正确代码上的守卫会被人关掉)。
 */
const FIXTURE_MODELS = new Set(['User', 'Posting', 'Account', 'DepositOrder', 'CentralEvent', 'T', 'LotteryBet'])

const FIXTURES = [
  {
    id: '① 正例·SQL 正文带 tenant_id',
    src: 'await prisma.$queryRaw`SELECT id FROM "User" WHERE tenant_id = ${tid}`',
    want: 'ok-literal',
  },
  {
    id: '② 正例·租户条件在插值表达式里',
    src: 'await prisma.$queryRaw`SELECT id FROM "User" WHERE ${scoped(tenantId)}`',
    want: 'ok-interp',
  },
  {
    id: '③ 正例·租户条件在本地 Prisma.sql 片段里',
    src: 'const w = Prisma.sql`tenant_id = ${t}`\nawait prisma.$queryRaw`SELECT id FROM "User" WHERE ${w}`',
    want: 'ok-fragment',
  },
  {
    id: '④ 反例·SQL 无租户条件(整份文件也无)',
    src: 'await prisma.$queryRaw`SELECT id FROM "User"`',
    want: 'FLAG',
  },
  {
    id: '⑤ 反例·陷阱:文件别处有 tenantId,但这条 SQL 没有 —— 基线 grep 判它干净',
    src: 'const tenantId = ctx.tenantId\nawait prisma.$queryRaw`SELECT SUM(amount) FROM "Posting"`',
    want: 'FLAG',
  },
  {
    id: '⑥ 反例·写侧 $executeRaw 无租户条件',
    src: 'await prisma.$executeRaw`UPDATE "Account" SET balance = 0`',
    want: 'FLAG',
  },
  {
    id: '⑦ 反例·Unsafe 变体也要被抓到(且不被 $queryRaw 前缀吞掉)',
    src: 'await prisma.$queryRawUnsafe("SELECT * FROM \\"User\\"")',
    want: 'FLAG',
    wantMethod: '$queryRawUnsafe',
  },
  {
    id: '⑧ 正例·按行收敛(WHERE id = ?)单列成 by-id 档,不混进合规也不混进命中',
    src: 'await prisma.$queryRaw`SELECT id FROM "DepositOrder" WHERE id = ${id} FOR UPDATE`',
    want: 'by-id',
  },
  {
    id: '⑨ 反例·注释里提到 $queryRaw 不算一条语句(注释必须被剥掉)',
    src: '// 别在 $queryRaw `SELECT x` 里裸绑 Date\nawait prisma.$queryRaw`SELECT 1 FROM "T" WHERE tenant_id = ${t}`',
    want: 'ok-literal',
  },
  {
    id: '⑩ 反例·块注释同理',
    src: '/* 历史:曾用 $executeRaw`UPDATE "A" SET b=1` */\nawait prisma.$queryRaw`SELECT 1 FROM "T" WHERE tenant_id = ${t}`',
    want: 'ok-literal',
  },
  {
    id: '⑪ 反例·无 WHERE 的全表聚合不许被 by-id 档吞掉',
    src: 'await prisma.$queryRaw`SELECT SUM("amountCents") FROM "Posting"`',
    want: 'FLAG',
  },
  {
    id: '⑫ 反例·"instanceId" 不许被当成 id(整词边界)',
    src: 'await prisma.$queryRaw`SELECT payload FROM "CentralEvent" WHERE "instanceId" = ${iid}`',
    want: 'FLAG',
  },
  {
    id: '⑬ 正例·租户条件经 push 进数组再 join(传递闭包必须走通)',
    src: 'const candWhere = [Prisma.sql`1=1`]\ncandWhere.push(Prisma.sql`t."tenantId" = ${tid}`)\nconst folded = Prisma.sql`WHERE ${Prisma.join(candWhere)}`\nawait prisma.$queryRaw(Prisma.sql`SELECT 1 ${folded}`)',
    want: 'ok-fragment',
  },
  {
    id: '⑭ 正例·一张业务表都没碰(SELECT 1)不该占用命中额度',
    src: 'await prisma.$queryRaw`SELECT 1`',
    want: 'no-table',
  },
  {
    id: '⑮ 正例·advisory 锁不是数据查询,归 no-table(整类,不逐条豁免)',
    src: "await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${k}, 0))`",
    want: 'no-table',
  },
  {
    id: '⑯ 反例·表没有 tenantId 列**也要**签字(不许按列自动放行)',
    src: 'await prisma.$queryRaw`SELECT payload FROM "CentralEvent" ORDER BY seq`',
    want: 'FLAG',
  },
  {
    id: '⑰ 反例·表名由插值拼出来:静态看不见碰了哪张表,一律要签字',
    src: 'await db.$queryRawUnsafe(`SELECT to_jsonb(t)::text AS row FROM "${table}" t`)',
    want: 'FLAG',
  },
  {
    // 这条钉的是一个**被证伪掉的修法**:T02 建议把 accountId 补进 by-id 档,
    // 补了之后子查询里的 `accountId =` 会把这条全平台写侧语句吞成「按行收敛」。
    // 谁哪天再想补,这条 fixture 会当场红。
    id: '⑲ 反例·子查询里的 accountId 不许把全平台 UPDATE 吞成按行收敛',
    src: 'await prisma.$executeRaw`UPDATE "Account" a SET balance = COALESCE((SELECT SUM(p.amount) FROM "Posting" p WHERE p."accountId" = a.id), 0) WHERE a."userId" IS NULL`',
    want: 'FLAG',
  },
  // ── ⑳ 起:id 来自**一组值**的批量写,不是按行收敛(2026-09-18,T04 证伪 F5b 引出)──────
  // 原判据只看「WHERE 后出现 id =」,不看右边;下面每一条在旧判据下都是 by-id、零信号。
  {
    id: '⑳ 反例·unnest 数组批量 UPDATE 不带租户条件(T04 结算批去掉 tenantId 的原形)',
    src: 'await tx.$queryRaw`UPDATE "LotteryBet" AS b SET "status" = v.status FROM unnest(${ids}::text[], ${sts}::text[]) AS v(id, status) WHERE b."id" = v.id AND b."drawId" = ${drawId} AND b."status" = \'PENDING\' RETURNING b."id"`',
    want: 'FLAG',
  },
  {
    id: '㉑ 正例·同一条 unnest 批量 UPDATE 带上租户条件就合规',
    src: 'await tx.$queryRaw`UPDATE "LotteryBet" AS b SET "status" = v.status FROM unnest(${ids}::text[], ${sts}::text[]) AS v(id, status) WHERE b."id" = v.id AND b."tenantId" = ${tenantId} AND b."drawId" = ${drawId} AND b."status" = \'PENDING\' RETURNING b."id"`',
    want: 'ok-literal',
  },
  {
    id: '㉒ 反例·数组 = ANY(${ids}) 不是按行收敛',
    src: 'await prisma.$executeRaw`UPDATE "Account" SET balance = 0 WHERE id = ANY(${ids})`',
    want: 'FLAG',
  },
  {
    id: '㉓ 反例·数组 IN (Prisma.join(ids)) 不是按行收敛(调用形态)',
    src: 'await tx.$executeRaw(Prisma.sql`UPDATE "Account" SET balance = 0 WHERE "id" IN (${Prisma.join(ids)})`)',
    want: 'FLAG',
  },
  {
    id: '㉔ 反例·数组 IN (SELECT unnest(${ids})) 不是按行收敛',
    src: 'await prisma.$executeRaw`DELETE FROM "LotteryBet" WHERE id IN (SELECT unnest(${ids}::text[]))`',
    want: 'FLAG',
  },
  {
    id: '㉕ 反例·id IN (全表子查询) 不是按行收敛',
    src: 'await prisma.$executeRaw`DELETE FROM "LotteryBet" WHERE id IN (SELECT id FROM "LotteryBet" WHERE "createdAt" < ${cutoff} LIMIT 5000)`',
    want: 'FLAG',
  },
  {
    id: '㉖ 反例·id = ${ids}::text[] 数组转型不是标量',
    src: 'await prisma.$queryRaw`SELECT id FROM "User" WHERE id = ${ids}::text[]`',
    want: 'FLAG',
  },
  {
    id: '㉙ 反例·= 右边的插值本身是 Prisma.sql 片段(= ${Prisma.sql`ANY(…)`})不是标量',
    src: 'await prisma.$executeRaw`UPDATE "Account" SET balance = 0 WHERE id = ${Prisma.sql`ANY(${ids})`}`',
    want: 'FLAG',
  },
  {
    id: '㉗ 正例·插值后跟标量转型(${id}::text)仍是按行收敛',
    src: 'await prisma.$queryRaw`SELECT id FROM "User" WHERE id = ${id}::text FOR UPDATE`',
    want: 'by-id',
  },
  {
    id: '㉘ 正例·Unsafe 形态的 $1 位置参数仍是按行收敛',
    src: "await prisma.$queryRawUnsafe('SELECT id FROM \"User\" WHERE id = $1 FOR UPDATE', id)",
    want: 'by-id',
  },
]

/**
 * 跑一遍 fixture,返回失败清单(空数组 = 全过)。**导出给守卫用** ——
 * 一个自己没验过的扫描器,它的「零命中」和「扫崩了」长得一模一样。
 */
export function selftest(verbose = true) {
  const fails = []
  for (const f of FIXTURES) {
    const got = analyze(f.src, f.id, { models: FIXTURE_MODELS })
    if (got.length !== 1) { fails.push(`${f.id}:抽出 ${got.length} 条语句,期望恰好 1 条`); continue }
    if (got[0].verdict !== f.want) fails.push(`${f.id}:判为 ${got[0].verdict},期望 ${f.want}`)
    if (f.wantMethod && got[0].method !== f.wantMethod) fails.push(`${f.id}:识别成 ${got[0].method},期望 ${f.wantMethod}`)
  }
  // 前置断言:fixture 集本身必须两个方向都有,否则「全绿」不说明任何事
  const oks = FIXTURES.filter((f) => f.want !== 'FLAG').length
  const flags = FIXTURES.filter((f) => f.want === 'FLAG').length
  if (oks < 2) fails.push('fixture 集缺正例(判定改成恒 FLAG 也会绿)')
  if (flags < 2) fails.push('fixture 集缺反例(判定改成恒 ok 也会绿)')
  if (!FIXTURES.some((f) => f.want === 'by-id')) fails.push('fixture 集缺 by-id 档正例')
  if (!FIXTURES.some((f) => f.want === 'no-table')) fails.push('fixture 集缺 no-table 档正例')
  if (!FIXTURES.some((f) => f.id.includes('注释'))) fails.push('fixture 集缺注释剥离用例')
  // 这两条钉的是**最容易被顺手放宽的两档**:按「表没有 tenantId 列」自动放行,
  // 以及动态表名被当成无表语句。少了它们,把判定改回去也全绿。
  if (!FIXTURES.some((f) => f.id.includes('没有 tenantId 列'))) fails.push('fixture 集缺「无 tenantId 列的表也要签字」反例')
  if (!FIXTURES.some((f) => f.id.includes('插值拼出来'))) fails.push('fixture 集缺动态表名反例')
  if (!FIXTURES.some((f) => f.id.includes('子查询里的 accountId'))) fails.push('fixture 集缺「by-id 档不许放宽到 accountId」反例')
  // 数组批量写那一族:少了它们,把 by-id 判据改回「只看左边的列名」也全绿
  if (!FIXTURES.some((f) => f.id.includes('unnest') && f.want === 'FLAG')) fails.push('fixture 集缺「unnest 数组批量写不带租户条件」反例')
  if (!FIXTURES.some((f) => f.id.includes('ANY(') && f.want === 'FLAG')) fails.push('fixture 集缺「= ANY(数组)」反例')
  if (!FIXTURES.some((f) => f.id.includes('全表子查询') && f.want === 'FLAG')) fails.push('fixture 集缺「id IN (全表子查询)」反例')

  if (verbose) {
    for (const f of FIXTURES) {
      const bad = fails.some((x) => x.startsWith(f.id))
      console.log(`  ${bad ? '✗' : '✓'} ${f.id}`)
    }
  }
  return fails
}

/* ─────────────────────────── 扫描 ─────────────────────────── */
/**
 * 扫描面下限。写**下限**不写等号(教训 L-39):新增一条合规裸 SQL 不该让它红。
 * 守卫与命令行共用这一份 —— 各抄一个数必然漂。
 */
export const SCAN_FLOOR = { files: 40, statements: 150 }

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next' || name.startsWith('.')) continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

/**
 * 扫一遍 `src/`,返回 { withRaw(用了裸 SQL 的文件), all(全部裸 SQL 语句) }。
 *
 * 走**文件系统**而不是 `git ls-files`(见文件头)。守卫那边用的是项目统一的
 * `test/scanFiles.ts`(已跟踪 ∪ 未跟踪未忽略),两条路各算各的 ——
 * 守卫会断言两个集合相等,这是**用另一个原理算出来的同一件事**,
 * 而不是拿同一套取数方式自证(纪律:守卫与被验对象同源 = 错误对称抵消)。
 */
export function scanRepo(root = ROOT, models = loadModels(root)) {
  const withRaw = []
  const all = []
  for (const f of walk(join(root, 'src'))) {
    const src = readFileSync(f, 'utf8')
    if (!/\$(?:query|execute)Raw/.test(src)) continue
    const rel = relative(root, f)
    withRaw.push(rel)
    all.push(...analyze(src, rel, { models }))
  }
  return { withRaw, all }
}

function main() {
  const argv = process.argv.slice(2)
  const only = argv.includes('--selftest')
  const asJson = argv.includes('--json')
  const baseline = argv.includes('--baseline')

  if (!asJson) console.log('前置断言(selftest):')
  const fails = selftest(!asJson)
  if (fails.length) {
    console.error('\n✗ selftest 未通过,拒绝输出扫描结果:')
    for (const f of fails) console.error('  - ' + f)
    process.exit(1)
  }
  if (only) { console.log('\n✓ selftest 全过(%d 条 fixture)', FIXTURES.length); return }

  const { withRaw, all } = scanRepo()
  // 扫描面塌了(路径写错 / 解析坏了)时,「零命中」与「全合规」长得一模一样 —— 先喊出来
  if (withRaw.length < SCAN_FLOOR.files || all.length < SCAN_FLOOR.statements) {
    console.error(`\n✗ 扫描面塌了:只找到 ${withRaw.length} 个用裸 SQL 的文件(下限 ${SCAN_FLOOR.files})、`
      + `${all.length} 条语句(下限 ${SCAN_FLOOR.statements})—— 拒绝输出「零命中」`)
    process.exit(1)
  }
  const flagged = all.filter((s) => s.verdict === 'FLAG')
  const byId = all.filter((s) => s.verdict === 'by-id')
  const noTable = all.filter((s) => s.verdict === 'no-table')
  // 登记表(`rawSqlTenantScopes.mjs`)是**同一份**,守卫也 import 它 ——
  // 判定抄第二份必然漂(纪律 ②⁗)。
  const unregistered = flagged.filter((s) => scopesFor(s).length !== 1)

  if (baseline) {
    // 复现文件级基线,让那 11 个数字长在脚本里而不是长在一条会漂的 shell 命令里
    const noTenant = withRaw.filter((f) => !TENANT_RE.test(readFileSync(join(ROOT, f), 'utf8')))
    console.log(`\n文件级基线(与 grep 口径一致):用裸 SQL 的文件 ${withRaw.length} 个,正文不含 tenant 的 ${noTenant.length} 个`)
    for (const f of noTenant) console.log('  ' + f)
    return
  }

  if (asJson) {
    console.log(JSON.stringify({
      files: withRaw.length, statements: all.length,
      byId: byId.length, noTable: noTable.length,
      registered: flagged.length - unregistered.length, unregistered, flagged,
    }, null, 2))
    if (unregistered.length) process.exitCode = 1
    return
  }

  // ⚠️ 两个文件数不是一回事,分开报:
  // `withRaw` 是**正文里提到** $queryRaw/$executeRaw 的文件(与基线 grep 同口径,含只在注释里提的);
  // 真正有语句的少几个。不分开报的话,谁写一句「别在 $queryRaw 里裸绑 Date」的注释,
  // 这个数就会涨 1,而下一轮比数的人会以为有人新写了裸 SQL(纪律 ②ʸ:
  // 扫描器分不出「主张」和「对主张的引用」)—— 本轮就是这么涨的:
  // `crossTenantSweeps.ts` 的注释里指了一句路。
  const withStmt = new Set(all.map((x) => x.file))
  console.log(`\n扫描面:src/**/*.ts(x) · 真的有裸 SQL 语句的文件 ${withStmt.size} 个 `
    + `(正文提到 $queryRaw/$executeRaw 的 ${withRaw.length} 个,差额是只在注释里提的)· 裸 SQL 语句 ${all.length} 条`)
  console.log(`语句级命中(SQL 正文、插值表达式、本地 Prisma.sql 片段里都找不到 tenant):${flagged.length} 条`)
  console.log(`  其中已登记 ${flagged.length - unregistered.length} 条 · **未登记 ${unregistered.length} 条**`)
  console.log(`另有 ${byId.length} 条是按行收敛(WHERE id/userId = ?),按 tenantScopeGuard 同一口子不判 —— 单列可数,不静默归入合规`)
  console.log(`另有 ${noTable.length} 条一张业务表都没碰(SELECT 1 / SAVEPOINT / SHOW / advisory 锁 / information_schema / DDL)`)
  console.log(`分布:命中语句落在 ${new Set(flagged.map((s) => s.file)).size} 个文件里`)
  console.log(`登记表 scripts/rawSqlTenantScopes.mjs:${RAW_SQL_SCOPES.length} 条\n`)

  if (unregistered.length) {
    console.log('\n════ 未登记命中(守卫会红)════')
    for (const s of unregistered) {
      const n = scopesFor(s).length
      console.log(`  ${s.file}:${s.line}  ${s.kind} ${s.method} ${s.fn}` + (n > 1 ? `  ⚠️ 有 ${n} 条登记同时命中它(anchor 不够独特)` : ''))
      console.log(`        ${s.sql}`)
    }
    console.log('\n  → 要么给这条 SQL 补租户条件;要么进 scripts/rawSqlTenantScopes.mjs 登记:')
    console.log('     file / anchor(只许命中这一条)/ basis / gate.must(那道闸的原文)/ reason\n')
    // 退出码与守卫同口径:有未登记命中就是红。原来这里恒为 0,只有守卫会红 ——
    // 单独跑扫描器的人只能靠读输出判断,而判绿只认退出码。
    process.exitCode = 1
  }

  let cur = ''
  for (const s of flagged) {
    if (s.file !== cur) { cur = s.file; console.log(`\n── ${cur}`) }
    const reg = scopesFor(s)
    console.log(`  ${String(s.line).padStart(4)}  ${s.kind.padEnd(5)} ${s.method.padEnd(18)} ${s.fn}` + (reg.length === 1 ? `   [已登记 · ${reg[0].basis}]` : '   [未登记]'))
    console.log(`        ${s.sql}`)
  }
}

// 只有被直接执行时才跑 main —— 留出 `import { analyze }` 的口子,
// 阶段二 T05 装常驻守卫时直接复用这个纯函数,不必把判定再抄一遍
// (判定抄第二份 = 两份必然漂,change-discipline ②⁗)。
// `process.argv[1]` 在 `node -e` / 某些 loader 下是 undefined —— 不判它的话
// 这个模块**一被 import 就抛**,而它正是要被守卫 import 的那一个。
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
