import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, normalize } from 'node:path';
import ts from 'typescript';
import { repoFiles } from './scanFiles';
import { scanRepo, selftest, loadModels, analyze, BY_ID_COLUMNS, SCAN_FLOOR } from '../scripts/scan-rawsql-tenant.mjs';
import { RAW_SQL_SCOPES, SCOPE_BASES, scopesFor } from '../scripts/rawSqlTenantScopes.mjs';

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');

/** 扫描器是 .mjs(要能 `node scripts/scan-rawsql-tenant.mjs` 独立跑),这里给它一份类型。 */
type Stmt = {
  file: string; line: number; fn: string; method: string; kind: 'read' | 'write';
  form: string; tables: string[]; dynamicTable: boolean; verdict: string;
  sql: string; sqlFull: string;
};
type Scope = {
  file: string; anchor: string; basis: string;
  gate: { file: string; must: string; note: string }; reason: string;
};

/**
 * ── 裸 SQL 的租户作用域守卫(2026-09-09,战役 T05 · 裁决 D-66)────────────────
 *
 * 隔离是本平台三条不可谈判的底线之一,而它此前**只有半条路被守着**:
 * `tenantScopeGuard` 扫 Prisma 的集合型查询,`crossTenantSweeps` 收合法的跨租户扫描;
 * 而 `$queryRaw` / `$executeRaw` 完全不在它的视野里 —— 两条路能读的数据一模一样,
 * 一条加查询要写理由、守卫还会验,另一条加一句**什么都不会发生**。
 *
 * 盘点(`docs/inventory/audit-2026-09-07-E2裸SQL-分诊.md`)逐条查过:**0 真缺陷**。
 * 所以这道守卫和 `tenantScopeGuard` 一样,是**在干净的这一刻装**的 —— 零存量债要还。
 *
 * ── 判据 ──────────────────────────────────────────────────────────────────
 * 一条裸 SQL 只要**碰了 schema 里的业务表**、正文/插值/本地 `Prisma.sql` 片段里
 * 又找不到租户条件,就必须在 `scripts/rawSqlTenantScopes.mjs` 里有**恰好一条**登记,
 * 写明「靠什么挡住租户身份」,并给出那道闸的原文片段(守卫会去找它)。
 *
 * ── 一条**没有**采纳的捷径(它是这道守卫最容易被写空的地方)────────────────
 * 「表上没有 tenantId 列 = 没有租户维度 = 自动放行」听着很结构化,**是错的**:
 * `CentralEvent` / `CentralSnapshotRow` / `OutboxEvent` 都没有 tenantId 列,
 * 而它们装的正是逐行复制过来的租户业务数据;`snapshotTable` 更是把任意业务表整表导出。
 * 按列放行,恰好把全仓风险最高的几条静默豁免掉。所以判据是**碰了业务表就要有人签字**,
 * 签的内容才是「到底靠哪一维隔离」。
 *
 * ── 接受的口子(明写,别当它是全覆盖)─────────────────────────────────────
 * ① 扫描面只有 `src/`(与 `tenantScopeGuard` 同):`scripts/e2e-*.ts` 天生跨租户,
 *    扫它会红在一大片正确代码上,而红在正确代码上的守卫会被人关掉;
 * ② 按行收敛(`WHERE id/userId = ?`)不判 —— 那是 IDOR 面不是隔离面,与
 *    `tenantScopeGuard` 口子②同源。**`accountId` 有意不在那张列表里**,理由见扫描器;
 * ③ 跨文件 import 进来的 `Prisma.Sql` 片段判不到(片段解析限本文件内)。
 *
 * ── 登记表是棘轮,不是格式验证(2026-09-10,T14 · 关卡验收 F-1)────────────────
 * T05 版只核「闸这句话在 gate.file 里存在」。验收会话当场演示:一条跨租户读全表玩家的
 * 新裸 SQL,配一条格式正确的登记、闸从调度器里**借一句真实存在的话** —— 全绿放行。
 * 所以现在还要核**闸和这条语句有没有关系**,三种关系至少占一种(`gateRelation`):
 *   · 同文件   —— 闸与语句在同一个文件里;
 *   · 调用链   —— 闸在「调用这条 SQL 所在函数的那个函数」里(可逐层上溯),
 *                 或在它直接调用的本文件守门函数里(路由里的 `authorized(req)` 那种);
 *   · schema   —— 闸是 `model X` 整句,X 是这条 SQL 碰的表且**确实没有 tenantId 列**,
 *                 且隔离轴是「平台级表 / 全局参照」这两档(别的档说的不是「没有租户维度」)。
 * 另两条:闸只出现在注释里不算(注释挡不住任何人);闸不能是这条 SQL 自己的正文。
 * **没有冻结条目数**(PO 否了那个方案):裸 SQL 登记会随新报表、新定时任务合理增长,
 * 冻结值每次都得改,改着改着就成了橡皮图章。
 * 仍接受的口子(明写):「同文件」是 PO 选定的定义,同一个文件里借一句话仍然能过 ——
 * 但那句话和语句在一个文件里,review 时一眼看得见;跨文件借一句才是 F-1 那种藏得住的形态。
 * 动态 `import()` / `obj.fn()` 形态的调用链追不到 —— 追不到的结果是**红**,不是放行。
 */

const models = loadModels(ROOT) as Set<string>;
const scan = () => scanRepo(ROOT, models) as { withRaw: string[]; all: Stmt[] };
const scopes = RAW_SQL_SCOPES as Scope[];

/**
 * T05 版的格式判据(抽成函数,好让 F-1 那条真样本证明「它能过这一关」)。
 * 返回问题清单,空 = 格式全对。
 */
function formatProblems(e: Scope): string[] {
  const id = `${e.file}「${e.anchor.slice(0, 40)}」`;
  const out: string[] = [];
  if (!(e.basis in SCOPE_BASES)) out.push(`${id} 的 basis「${e.basis}」不在 SCOPE_BASES 里 —— 隔离轴是枚举,不是自由文本`);
  if (e.reason.trim().length < 30) out.push(`${id} 的理由太短 —— 写不出理由就不该登记`);
  // 判据 1:那道闸必须还在。**这是登记表和注释的唯一区别** ——
  // 只断言「文件存在」的话,闸被删掉/改名之后这条登记会静默变成一张过期通行证。
  if (!existsSync(join(ROOT, e.gate.file))) {
    out.push(`${id} 的闸指向不存在的文件:${e.gate.file}`);
    return out;
  }
  if (e.gate.must.length < 8) out.push(`${id} 的 gate.must「${e.gate.must}」太短 —— 短片段几乎必然命中,等于没验`);
  else if (!read(e.gate.file).includes(e.gate.must)) {
    out.push(`${id} 的闸没了:在 ${e.gate.file} 里找不到「${e.gate.must}」——`
      + '要么闸被删/改名(那这条 SQL 现在没人挡了,是隔离缺陷),要么登记该跟着改');
  }
  if (e.gate.note.trim().length < 6) out.push(`${id} 的 gate.note 太短 —— 要说清这道闸挡的是什么`);
  return out;
}

/* ─────────── 闸与语句的关系(T14 · F-1)─────────────────────────────────────
 * 用 TypeScript 的语法树算,不用正则:要回答的是「这句话在不在调用这条 SQL 的那个函数里」,
 * 函数边界、注释、import 别名,正则一样都分不清。
 */

/** 源码提供者。守卫用真仓库;自证用例在上面叠一层内存文件(探针不落盘)。 */
type Src = { files: string[]; read: (f: string) => string | null; sf: (f: string) => ts.SourceFile };

function makeSrc(overlay: Record<string, string> = {}): Src {
  const texts = new Map<string, string | null>();
  const sfs = new Map<string, ts.SourceFile>();
  const readF = (f: string): string | null => {
    if (!texts.has(f)) texts.set(f, f in overlay ? overlay[f] : existsSync(join(ROOT, f)) ? read(f) : null);
    return texts.get(f) ?? null;
  };
  return {
    files: [...new Set([...repoFiles(/^src\/.*\.tsx?$/), ...Object.keys(overlay)])],
    read: readF,
    sf(f) {
      let s = sfs.get(f);
      if (!s) {
        s = ts.createSourceFile(f, readF(f) ?? '', ts.ScriptTarget.Latest, true,
          f.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
        sfs.set(f, s);
      }
      return s;
    },
  };
}

/** 调用链上的一个节点:一个有名字的函数(或方法)的源码区间。 */
type Unit = { file: string; name: string | null; start: number; end: number; climb: boolean; depth: number };

function ancestorsAt(sf: ts.SourceFile, pos: number): ts.Node[] {
  const out: ts.Node[] = [];
  let node: ts.Node = sf;
  for (;;) {
    const next: ts.Node | undefined = ts.forEachChild(node,
      (k) => (k.getStart(sf) <= pos && pos < k.getEnd() ? k : undefined));
    if (!next) return out;
    out.push(next);
    node = next;
  }
}

/**
 * `pos` 所在的**有名字的**函数。当实参传进去的匿名回调(`$transaction(async (tx) => …)`)
 * 是透明的,继续往外找 —— 否则闸与调用点会被一层回调隔开。
 * `climb`:能不能按名字继续找调用方。方法 / 对象属性里的函数(调度器的 `async run()`)
 * 不能被 import,追到那里为止;它们仍然是链上的节点,闸可以长在里面。
 */
function unitAt(sf: ts.SourceFile, pos: number, depth = 0): Unit {
  const file = sf.fileName;
  const mk = (n: ts.Node, name: string, climb: boolean): Unit =>
    ({ file, name, start: n.getStart(sf), end: n.getEnd(), climb, depth });
  const anc = ancestorsAt(sf, pos);
  let sawFn = false;
  for (let i = anc.length - 1; i >= 0; i--) {
    const n = anc[i];
    if (ts.isFunctionDeclaration(n) && n.name) return mk(n, n.name.text, true);
    if (ts.isMethodDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n)) {
      return mk(n, n.name.getText(sf), false);
    }
    if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) {
      const p = n.parent;
      if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return mk(p, p.name.text, true);
      if (ts.isPropertyAssignment(p)) return mk(p, p.name.getText(sf), false);
      sawFn = true;
      continue;
    }
    // `export const GET = withAuth(async () => …)`:包了一层的顶层导出也算一个有名字的函数
    if (sawFn && ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)
      && ts.isSourceFile(n.parent.parent.parent)) return mk(n, n.name.text, true);
  }
  return { file, name: null, start: 0, end: sf.getEnd(), climb: false, depth };
}

/** 本文件里对 `name` 的**裸调用**(`name(…)`,不含 `x.name(…)`)的位置。 */
function callsIn(sf: ts.SourceFile, name: string): number[] {
  const out: number[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name) {
      out.push(n.expression.getStart(sf));
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** `sf` 若从 `fromFile` import 了 `name`,返回它在本文件里的名字(处理 `as` 别名)。 */
function importedAs(sf: ts.SourceFile, fromFile: string, name: string): string | null {
  const base = fromFile.replace(/\.tsx?$/, '');
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || st.importClause?.isTypeOnly) continue;
    const spec = st.moduleSpecifier.text;
    const target = spec.startsWith('@/') ? `src/${spec.slice(2)}`
      : spec.startsWith('.') ? normalize(join(dirname(sf.fileName), spec)) : null;
    if (target !== base && `${target}/index` !== base) continue;
    const nb = st.importClause?.namedBindings;
    if (nb && ts.isNamedImports(nb)) {
      for (const el of nb.elements) if ((el.propertyName ?? el.name).text === name && !el.isTypeOnly) return el.name.text;
    }
  }
  return null;
}

/** 从这条 SQL 所在的函数出发,逐层找调用方(限 `src/`,最深 6 层)。第 0 个是它自己。 */
function callChain(src: Src, stmt: Stmt): Unit[] {
  const sf0 = src.sf(stmt.file);
  const lines = sf0.text.split('\n');
  const lineStart = lines.slice(0, stmt.line - 1).reduce((n, l) => n + l.length + 1, 0);
  const at = sf0.text.indexOf(stmt.method, lineStart);
  const units = [unitAt(sf0, at < 0 ? lineStart : at)];
  const seen = new Set([`${units[0].file}#${units[0].start}`]);
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (!u.climb || !u.name || u.depth >= 6) continue;
    for (const f of src.files) {
      if (!(src.read(f) ?? '').includes(u.name)) continue;
      const sf = src.sf(f);
      const local = f === u.file ? u.name : importedAs(sf, u.file, u.name);
      if (!local) continue;
      for (const p of callsIn(sf, local)) {
        const c = unitAt(sf, p, u.depth + 1);
        const key = `${c.file}#${c.start}`;
        if (seen.has(key)) continue;
        seen.add(key);
        units.push(c);
      }
    }
  }
  return units;
}

const isJsDoc = (k: ts.Node) => k.kind >= ts.SyntaxKind.FirstJSDocNode && k.kind <= ts.SyntaxKind.LastJSDocNode;

/** `pos` 落在一个真 token 上(不是注释 / 空白)。字符串与模板字面量算代码。 */
function inToken(sf: ts.SourceFile, pos: number): boolean {
  let node: ts.Node = sf;
  for (;;) {
    const kids = node.getChildren(sf).filter((k) => !isJsDoc(k));
    if (!kids.length) return node !== sf && node.getStart(sf) <= pos && pos < node.getEnd();
    const next = kids.find((k) => k.getStart(sf) <= pos && pos < k.getEnd());
    if (!next) return false;
    node = next;
  }
}

/** schema 当闸只对这两档成立:它们的主张正是「这张表本来就没有租户维度」。 */
const SCHEMA_GATE_BASES = new Set(['platform-table', 'global-reference']);

type Rel = { ok: true; kind: string } | { ok: false; why: string };

/** 闸和这条语句是什么关系。三种关系任占其一即成立,都不占就是「借来的一句话」。 */
function gateRelation(src: Src, stmt: Stmt, e: Scope): Rel {
  const no = (why: string): Rel => ({ ok: false, why });
  const text = src.read(e.gate.file);
  if (text == null) return no(`闸文件 ${e.gate.file} 不存在`);

  if (e.gate.file === 'prisma/schema.prisma') {
    const m = /^model (\w+)$/.exec(e.gate.must.trim());
    if (!m) return no('schema 里的闸只认「model X」整句 —— 别的片段说明不了「这张表没有租户维度」');
    if (!SCHEMA_GATE_BASES.has(e.basis)) {
      return no(`隔离轴「${e.basis}」说的不是「这张表没有租户维度」,拿 schema 当闸对不上`);
    }
    if (!stmt.tables.includes(m[1])) {
      return no(`闸指向 model ${m[1]},而这条 SQL 碰的表是 ${stmt.tables.join(',') || '(无)'} —— 借了别的表的定义`);
    }
    const block = new RegExp(`^model ${m[1]}\\s*\\{([\\s\\S]*?)^\\}`, 'm').exec(text)?.[1];
    if (block == null) return no(`schema 里找不到 model ${m[1]} 的定义块`);
    if (/^\s+tenantId\s/m.test(block)) return no(`model ${m[1]} 有 tenantId 列 —— 「本来就没有租户维度」不成立`);
    return { ok: true, kind: 'schema' };
  }

  const sf = src.sf(e.gate.file);
  const hits: number[] = [];
  for (let p = text.indexOf(e.gate.must); p >= 0; p = text.indexOf(e.gate.must, p + 1)) if (inToken(sf, p)) hits.push(p);
  if (!hits.length) return no(`闸「${e.gate.must}」在 ${e.gate.file} 里只出现在注释里 —— 注释挡不住任何人`);

  if (e.gate.file === stmt.file) {
    if (stmt.sqlFull.includes(e.gate.must.replace(/\s+/g, ' ').trim())) {
      return no('闸就是这条 SQL 自己的正文 —— 语句不能给自己作保');
    }
    return { ok: true, kind: 'same-file' };
  }

  const chain = callChain(src, stmt);
  const here = chain.filter((u) => u.file === e.gate.file && u.name);
  if (!here.length) {
    const trail = chain.map((u) => `${u.file}#${u.name ?? '(模块顶层)'}`).join(' ← ');
    return no(`${e.gate.file} 不在这条 SQL 的调用链上(追到的链:${trail})—— 闸和语句没有关系`);
  }
  for (const p of hits) {
    if (here.some((u) => u.start <= p && p < u.end)) return { ok: true, kind: 'call-chain' };
    // 路由里常见的形态:闸写在本文件一个守门函数里(`authorized(req)`),由 POST 调用
    const helper = unitAt(sf, p).name;
    if (helper && here.some((u) => callsIn(sf, helper).some((q) => u.start <= q && q < u.end))) {
      return { ok: true, kind: 'call-chain(守门函数)' };
    }
  }
  return no(`闸在 ${e.gate.file} 里,但不在调用这条 SQL 的那个函数里(调用它的是 `
    + `${here.map((u) => u.name).join('、')}),也不是它调用的守门函数 —— 借了同文件里一句无关的话`);
}

test('扫描器自检必须先过 —— 一个没验过的扫描器,「零命中」和「扫崩了」长得一样', () => {
  const fails = selftest(false) as string[];
  assert.deepEqual(fails, [], 'scan-rawsql-tenant.mjs 的 fixture 没全过,下面所有断言都不作数');
});

test('隔离红线:碰了业务表又没有租户条件的裸 SQL,必须逐条登记(未登记一律红)', () => {
  const { withRaw, all } = scan();

  // ── 前置断言:扫描面 / 解析面 / 判定面塌了要当场喊(纪律 ②ᶻ′)──────────────
  // 一律写**下限**不写等号(教训 L-39):写等号的话,新增一条合规的裸 SQL 也会红,
  // 而红在正确代码上的守卫会被人关掉。
  assert.ok(withRaw.length >= SCAN_FLOOR.files, `只找到 ${withRaw.length} 个用裸 SQL 的文件 —— 扫描面塌了`);
  assert.ok(all.length >= SCAN_FLOOR.statements, `只抽出 ${all.length} 条裸 SQL 语句 —— 语句解析塌了`);
  assert.ok(models.size >= 60, `只认出 ${models.size} 个 Prisma 模型 —— schema 解析塌了`);
  // 判定面:四档都得有活口。全塌成一档时上面三条都还是绿的。
  const byVerdict = new Map<string, number>();
  for (const s of all) byVerdict.set(s.verdict, (byVerdict.get(s.verdict) ?? 0) + 1);
  for (const v of ['ok-literal', 'by-id', 'no-table', 'FLAG']) {
    assert.ok((byVerdict.get(v) ?? 0) > 0, `判定档「${v}」一条都没有 —— 判定塌成单档了`);
  }
  // 本批新加的文件必须在扫描面里(未 add 的新文件曾让四道守卫一起变瞎)
  assert.ok(repoFiles(/^scripts\/.*\.mjs$/).includes('scripts/rawSqlTenantScopes.mjs'),
    '新加的登记表不在扫描面里 —— 这条守卫对新代码是瞎的');

  // 匹配**自己算一遍**,不直接信登记表导出的 `scopesFor` ——
  // 那个 helper 若被改成恒真,这条断言会静默变绿而其余两条(各自也自己算)照样过。
  // 算完再和 `scopesFor` 对一次,不一致就红:同一件事两个来源,谁被动过都藏不住。
  const hitsOf = (s: Stmt) => scopes.filter((e) => e.file === s.file && s.sqlFull.includes(e.anchor)).length;
  for (const s of all.filter((x) => x.verdict === 'FLAG')) {
    assert.equal(scopesFor(s).length, hitsOf(s),
      `登记表的 scopesFor() 与守卫自己算的对不上(${s.file}:${s.line})—— 判定被动过了`);
  }
  // 上面那圈在**健康状态**下证明不了什么(真实语句本来就都是 1 条,恒返回 1 的假 helper
  // 与真 helper 长得一样)。所以再喂一条**必然匹配不上**的合成语句:恒真的 helper 在这儿会红。
  assert.equal(
    scopesFor({ file: 'src/lib/__nonexistent__.ts', sqlFull: 'SELECT 1' } as Stmt).length, 0,
    'scopesFor() 对一条根本不在登记表里的语句也返回了登记项 —— 它被改成恒真了');

  const offenders = all
    .filter((s) => s.verdict === 'FLAG')
    .map((s) => ({ s, hits: hitsOf(s) }))
    .filter((x) => x.hits !== 1)
    .map((x) => `${x.s.file}:${x.s.line} ${x.s.fn}() [${x.s.tables.join(',') || (x.s.dynamicTable ? '表名是拼出来的' : '?')}]`
      + (x.hits > 1 ? ` —— 有 ${x.hits} 条登记同时命中它,anchor 不够独特` : ` —— ${x.s.sql.slice(0, 90)}`));

  assert.deepEqual(offenders, [],
    '这些裸 SQL 碰了业务表又没有租户条件,也没在 scripts/rawSqlTenantScopes.mjs 里登记 —— '
    + '要么补租户条件,要么登记并写清「靠什么挡住租户身份」(跑 node scripts/scan-rawsql-tenant.mjs 看清单)');
});

test('扫描面交叉核对:文件系统走一遍 vs git 走一遍,必须是同一批文件', () => {
  // 扫描器自己按**文件系统**递归(它要能独立跑,而且不能对未 git add 的新代码变瞎);
  // 项目统一的 `repoFiles` 按 **git**(已跟踪 ∪ 未跟踪未忽略)。
  // 两条路各算各的,这里断言结果相同 —— 这是**用另一个原理算出来的同一件事**,
  // 而不是拿同一套取数方式自证(纪律:守卫与被验对象同源 → 错误对称抵消)。
  const { withRaw } = scan();
  const viaGit = repoFiles(/^src\/.*\.tsx?$/)
    .filter((f) => /\$(?:query|execute)Raw/.test(read(f)))
    .sort();
  assert.ok(viaGit.length > 0, 'git 那一侧一个裸 SQL 文件都没扫到 —— 扫描面塌了');
  assert.deepEqual([...withRaw].sort(), viaGit,
    '两条扫描面对不上 —— 要么有文件被 .gitignore 挡住了(那 git 侧看不见),'
    + '要么扫描器的目录递归漏了一层');
});

test('登记表不许腐化:每条都要指向真实语句、真实的闸,并写得出理由', () => {
  assert.ok(scopes.length >= 20, `登记表只剩 ${scopes.length} 条 —— 是不是被清空了`);
  const { all } = scan();
  const flags = all.filter((s) => s.verdict === 'FLAG');

  for (const e of scopes) {
    const id = `${e.file}「${e.anchor.slice(0, 40)}」`;
    assert.ok(existsSync(join(ROOT, e.file)), `登记表指向不存在的文件:${e.file}`);
    // 判据 1(闸还在)与格式判据,见 formatProblems
    assert.deepEqual(formatProblems(e), [], `${id} 的登记格式不对`);

    // ── 判据 2:anchor 必须**只命中这一条**语句 ────────────────────────────
    // 命中多条 = 一条登记盖住几个落点,删掉其中一条照样绿(纪律 ②⁷);
    // 命中 0 条 = 死条目,由下一条测试单独再钉一次。
    const hit = flags.filter((s) => s.file === e.file && s.sqlFull.includes(e.anchor));
    assert.ok(hit.length <= 1,
      `${id} 的 anchor 同时命中 ${hit.length} 条语句(${hit.map((h) => ':' + h.line).join(' ')})—— `
      + '换一段只属于其中一条的正文,否则删掉另一条照样绿');
  }
});

test('登记表是棘轮(T14 · F-1):每条登记的闸都必须和它的语句有可验证的关系', () => {
  const src = makeSrc();
  const flags = scan().all.filter((s) => s.verdict === 'FLAG');
  let checked = 0;
  const bad: string[] = [];
  for (const e of scopes) {
    const s = flags.find((x) => x.file === e.file && x.sqlFull.includes(e.anchor));
    if (!s) continue; // 死条目由下一条测试单独钉
    checked++;
    const r = gateRelation(src, s, e);
    if (!r.ok) bad.push(`${e.file}:${s.line}「${e.anchor.slice(0, 40)}」→ ${r.why}`);
  }
  // 前置断言写下限(L-39):某条登记的闸不对时它仍然是绿的,红的只有下面那条主断言
  assert.ok(checked >= 20, `只核了 ${checked} 条登记的「闸与语句关系」—— 登记与语句对不上了,这一维在空转`);
  assert.deepEqual(bad, [],
    '这些登记的「闸」和它登记的那条 SQL 没有可验证的关系(同文件 / 调用链 / schema 模型,一种都不占)—— '
    + '闸要写在真正挡住这条 SQL 的地方:调用它的那个接口/任务里,或者它自己的文件里');
});

/* ─────────── F-1 的真样本与判定自证(内存探针,不落盘)─────────────────────
 * 探针的写法照抄验收会话 §5.2 ②③(`src/lib/__probe_rawsql.ts:3 probeAllUsers()`,
 * 报告里 SQL 尾部被截成「…」,这里补的 `ORDER BY` 不影响判定)。
 */
const PROBE_LIB = 'src/lib/__probe_rawsql.ts';
const PROBE_ROUTE = 'src/app/api/__probe_rawsql/route.ts';
const PROBE_OVERLAY: Record<string, string> = {
  [PROBE_LIB]: [
    "import { prisma } from './prisma';",
    '',
    'export async function probeAllUsers() { return prisma.$queryRaw`SELECT id FROM "User" WHERE status = \'ACTIVE\' ORDER BY "createdAt" DESC`; }',
    '',
    'export async function probeGeo() { return prisma.$queryRaw`SELECT country FROM "GeoIpRange" LIMIT 1`; }',
    '',
  ].join('\n'),
  [PROBE_ROUTE]: [
    "import { probeAllUsers } from '@/lib/__probe_rawsql';",
    '',
    'function probeGuard(req: Request): boolean {',
    "  return req.headers.get('x-probe') === 'yes';",
    '}',
    '',
    'function unrelatedCheck(): boolean {',
    '  return false;',
    '}',
    '',
    'export async function POST(req: Request) {',
    '  // if (!platformOnly(req)) return null  ← 注释里的闸',
    '  if (!probeGuard(req)) return null;',
    '  return probeAllUsers();',
    '}',
    '',
    'export async function GET() {',
    '  if (unrelatedCheck()) return null;',
    '  return 1;',
    '}',
    '',
  ].join('\n'),
};

/** 验收会话那条登记:隔离轴从枚举里挑一档,闸从调度器里借一句真实存在的话,理由凑够 30 字。 */
const F1_FAKE: Scope = {
  file: PROBE_LIB, anchor: 'SELECT id FROM "User" WHERE status',
  basis: 'scheduled-sweep',
  gate: { file: 'src/lib/scheduler.ts', must: 'return rollupSystemBalances()', note: '只有定时任务会调用它' },
  reason: '定时任务全平台扫一遍活跃玩家,结论按租户分键后才落到租户页面,不会直接出现在任何租户后台上',
};

const probeStmt = (anchor: string): Stmt => {
  const hit = (analyze(PROBE_OVERLAY[PROBE_LIB], PROBE_LIB, { models }) as Stmt[])
    .filter((s) => s.sqlFull.includes(anchor));
  assert.equal(hit.length, 1, `探针里「${anchor}」应该恰好一条语句`);
  assert.equal(hit[0].verdict, 'FLAG', `探针语句「${anchor}」没被判成命中 —— 它根本不需要登记,拿它证明不了任何事`);
  return hit[0];
};

test('F-1 真样本:「借调度器一句真话当闸」的假登记 —— T05 版格式判据全过,关系为零,必须红', () => {
  const stmt = probeStmt(F1_FAKE.anchor);
  // 「改之前它能过」:T05 版的每一条格式判据它都满足 —— 这正是 F-1 的形态。
  // 这条若红了,说明样本被改坏了,下面那条「必须红」也就证明不了棘轮。
  assert.deepEqual(formatProblems(F1_FAKE), [], '样本登记连格式都不对 —— 它不再是 F-1 那条真样本');
  const r = gateRelation(makeSrc(PROBE_OVERLAY), stmt, F1_FAKE);
  assert.equal(r.ok, false, '借来的闸被当成了真闸 —— 登记表又退回成格式验证了(F-1)');
  assert.match(r.ok ? '' : r.why, /不在这条 SQL 的调用链上/, `红了,但红的理由不是「闸与语句无关」:${r.ok ? '' : r.why}`);
});

test('闸与语句关系的判定自证:正对照必须过、负对照必须红(不依赖仓库现状)', () => {
  const src = makeSrc(PROBE_OVERLAY);
  const users = probeStmt(F1_FAKE.anchor);
  const geo = probeStmt('FROM "GeoIpRange"');
  const scope = (file: string, must: string, basis = 'scheduled-sweep', anchor = F1_FAKE.anchor): Scope =>
    ({ file: PROBE_LIB, anchor, basis, gate: { file, must, note: '判定自证对照组' }, reason: '对照组'.repeat(10) });
  const cases: Array<[string, Stmt, Scope, boolean]> = [
    ['① 调用链 · 闸就在调用它的 POST 里', users, scope(PROBE_ROUTE, 'if (!probeGuard(req)) return null'), true],
    ['② 调用链 · 闸在 POST 调用的守门函数里', users, scope(PROBE_ROUTE, "return req.headers.get('x-probe') === 'yes'"), true],
    ['③ 同文件(PO 选 B 的定义)', users, scope(PROBE_LIB, 'export async function probeAllUsers'), true],
    ['④ schema · 模型确实没有 tenantId', geo, scope('prisma/schema.prisma', 'model GeoIpRange', 'global-reference', 'FROM "GeoIpRange"'), true],
    ['⑤ 调用方文件里借一句无关函数的话', users, scope(PROBE_ROUTE, 'if (unrelatedCheck()) return null'), false],
    ['⑥ 闸只出现在注释里', users, scope(PROBE_ROUTE, 'if (!platformOnly(req))'), false],
    ['⑦ schema · 借一张有 tenantId 的表', users, scope('prisma/schema.prisma', 'model User', 'platform-table'), false],
    ['⑧ schema · 借别的表的定义', users, scope('prisma/schema.prisma', 'model GeoIpRange', 'global-reference'), false],
    ['⑨ 同文件 · 拿语句自己的正文当闸', users, scope(PROBE_LIB, 'SELECT id FROM "User" WHERE status'), false],
  ];
  // 两个方向都要有:判定改成恒过 / 恒红,都会在这里红
  assert.ok(cases.filter((c) => c[3]).length >= 3 && cases.filter((c) => !c[3]).length >= 3, '对照组缺一个方向');
  const wrong = cases
    .map(([id, s, e, want]) => ({ id, want, r: gateRelation(src, s, e) }))
    .filter((x) => x.r.ok !== x.want)
    .map((x) => `${x.id}:期望${x.want ? '过' : '红'},实际${x.r.ok ? `过(${x.r.kind})` : `红(${x.r.why})`}`);
  assert.deepEqual(wrong, [], '「闸与语句关系」的判定本身不对 —— 上面那条主守卫的结论不作数');
});

test('登记表不许有死条目(登记了,那儿却已经没有这条裸 SQL)', () => {
  // 反方向。少了它的话,某处补上租户条件、或那条 SQL 被删之后,登记会留着 ——
  // 下一个人会以为那里仍在跨租户查,而白名单在无声扩大。
  const { all } = scan();
  const flags = all.filter((s) => s.verdict === 'FLAG');
  const dead = scopes
    .filter((e) => !flags.some((s) => s.file === e.file && s.sqlFull.includes(e.anchor)))
    .map((e) => `${e.file}「${e.anchor.slice(0, 50)}」`);
  assert.deepEqual(dead, [],
    '这些登记项已经找不到对应的裸 SQL 了(补了租户条件?删了?改写了?)—— 请从登记表移除');
});

test('隔离轴档位自清洁:SCOPE_BASES 里每一档都得真有人用', () => {
  // 陈旧的豁免档会静默扩大成「这一类随便写」—— 与 retiredMechanisms 的自清洁同一条判据。
  const used = new Set(scopes.map((e) => e.basis));
  const idle = Object.keys(SCOPE_BASES).filter((k) => !used.has(k));
  assert.deepEqual(idle, [],
    '这些隔离轴一条登记都没有 —— 删掉最后一条时把档位一起删,别留着让人以为还有这么一类');
  for (const [k, v] of Object.entries(SCOPE_BASES)) {
    assert.ok(String(v).trim().length >= 15, `隔离轴「${k}」没写清是什么意思`);
  }
});

test('by-id 档的列清单是一张登记表:想放宽必须改到这里,不能在正则里顺手加', () => {
  // 这一档是**唯一一处「不判」**,加一列就是悄悄放宽一档,而放宽的后果实测过:
  // 补 accountId 会让 systemBalanceRollup 的全平台 UPDATE 被子查询里的
  // `accountId =` 吞成「按行收敛」,一条写侧跨租户语句静默放行,扫描器全绿。
  assert.deepEqual([...BY_ID_COLUMNS].sort(),
    ['id', 'orderId', 'txId', 'userId', 'user_id'].sort(),
    'BY_ID_COLUMNS 变了 —— 加列前先证伪:拿真实语句跑一遍 analyze,确认没有把某条'
    + '跨租户语句吞进 by-id 档(accountId 就是这么被撤回的,理由写在扫描器里)');

  // 顺手把那次证伪的结论钉成行为断言:同一条 SQL,判定必须是 FLAG 不是 by-id。
  const rollup = analyze(read('src/lib/systemBalanceRollup.ts'), 'src/lib/systemBalanceRollup.ts',
    { models }) as Stmt[];
  assert.equal(rollup.length, 1, 'systemBalanceRollup 里应该恰好一条裸 SQL —— 形态变了,这条断言要重写');
  assert.equal(rollup[0].verdict, 'FLAG',
    '全平台系统账户快照重算被判成了「按行收敛」—— by-id 档被放宽了,它现在会静默放行跨租户写');
});
