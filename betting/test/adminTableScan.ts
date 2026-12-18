import ts from 'typescript';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
// 列宽档位的**真实模块** —— 扫描器不手抄数字(手抄必漂,包括守卫自己抄的那一份)。
import * as widths from '../src/lib/adminColumnWidths';

// 后台表格「每列都写 width、scroll.x 恰好等于列宽之和」的**语法树扫描器**(2026-09-24 全后台横滚排查)。
// 规范原文:`.claude/rules/admin-design.md`「每一列都必须写 `width`,且 `scroll.x` 恰好等于各列宽之和」
// 与「`scroll.x` 写列宽之和,不要写 `'max-content'`」。守卫在 `adminTableScrollX.test.ts`。
//
// ── 为什么不用正则(那次排查的起因)──────────────────────────────────────────
// 第一版粗扫是按 `<Table ...>` 切片再找 `scroll=`,遇到嵌套 JSX(`locale={{ emptyText: <AdminEmpty /> }}`)
// 就在第一个 `>` 处截断,把写了 scroll 的表判成没写 —— 数出「约 47 处」,实际 40。
// 语法树按节点取属性,嵌套多深都不会截断。
//
// ── 宽度按「线性式」求值 ─────────────────────────────────────────────────────
// 大多数宽度是常数(档位之和)。唯一的例外是**按数据生成的列**:返水规则矩阵每个 VIP 等级一列,
// `scroll.x` 写成 `… + W.cell * levels.length`。两边都表示成「常数 + Σ 系数 × 某数组长度」,
// 列侧的 `...levels.map(() => ({ width: W.cell }))` 与 scroll 侧的 `W.cell * levels.length`
// 落到同一个键 `levels` 上,就能判相等,而不必把这张表当成「判不了」放行。

/** 常数 + Σ 系数 × 「名为 key 的数组的长度」。 */
export interface Lin { c: number; n: Record<string, number> }
const lin = (c: number): Lin => ({ c, n: {} });
function add(a: Lin, b: Lin, sign = 1): Lin {
  const n = { ...a.n };
  for (const [k, v] of Object.entries(b.n)) n[k] = (n[k] ?? 0) + sign * v;
  return { c: a.c + sign * b.c, n };
}
function scale(a: Lin, k: number): Lin {
  return { c: a.c * k, n: Object.fromEntries(Object.entries(a.n).map(([key, v]) => [key, v * k])) };
}
const isConst = (a: Lin) => Object.values(a.n).every((v) => v === 0);
export function linEq(a: Lin, b: Lin): boolean {
  const d = add(a, b, -1);
  return d.c === 0 && isConst(d);
}
export function linText(a: Lin): string {
  const parts = Object.entries(a.n).filter(([, v]) => v !== 0).map(([k, v]) => `${v}×${k}`);
  return [String(a.c), ...parts].join(' + ');
}

export interface ScannedColumn { title: string; width: Lin | null; widthText: string | null }
export interface ScannedTable {
  file: string;
  line: number;
  tag: string;
  /** columns 属性的原文(压成一行、截 60 字)—— 临时名单按「文件 + 这个」认一张表,不按行号(行号一改代码就漂)。 */
  columnsExpr: string;
  columns: ScannedColumn[] | null;
  /** scroll.x 的原文;null = 没写 scroll 或 scroll 里没有 x。 */
  scrollText: string | null;
  scrollX: Lin | 'max-content' | null;
  /** 不在 columns 里、却占一列的:复选框列与详情展开列的宽度之和。 */
  extra: Lin;
  problems: string[];
}

// ── 源文件与名字解析 ──────────────────────────────────────────────────────────

const ROOT = join(__dirname, '..');
const sourceCache = new Map<string, ts.SourceFile>();
function sourceOf(file: string, text?: string): ts.SourceFile {
  if (text !== undefined) return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let sf = sourceCache.get(file);
  if (!sf) {
    sf = ts.createSourceFile(file, readFileSync(join(ROOT, file), 'utf8'), ts.ScriptTarget.Latest, true,
      file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    sourceCache.set(file, sf);
  }
  return sf;
}

/** 名字的定义点:变量声明(取初值)、函数声明,或某个函数的参数(列由调用方传入)。 */
type Decl =
  | { kind: 'var' | 'fn'; node: ts.VariableDeclaration | ts.FunctionDeclaration; sf: ts.SourceFile }
  | { kind: 'param'; fn: ts.SignatureDeclarationBase; sf: ts.SourceFile };

function bindsName(b: ts.BindingName, name: string): boolean {
  if (ts.isIdentifier(b)) return b.text === name;
  return b.elements.some((el) => !ts.isOmittedExpression(el) && bindsName(el.name, name));
}

/** 在一组语句里找顶层声明(不进嵌套块)。 */
function declIn(statements: readonly ts.Statement[], name: string, sf: ts.SourceFile, exportedOnly = false): Decl | null {
  for (const st of statements) {
    const exported = !!ts.getModifiers(st as ts.HasModifiers)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (exportedOnly && !exported) continue;
    if (ts.isVariableStatement(st)) {
      const d = st.declarationList.declarations.find((x) => ts.isIdentifier(x.name) && x.name.text === name);
      if (d) return { kind: 'var', node: d, sf };
    }
    if (ts.isFunctionDeclaration(st) && st.name?.text === name) return { kind: 'fn', node: st, sf };
  }
  return null;
}

/**
 * 按**词法作用域**找一个标识符的定义:由内向外逐层看函数参数与块内声明,最后看 import。
 * 不用「全文件同名取最近」—— 两个组件各有一个 `columns`(一个是 prop、一个是本地常量)时,
 * 那样会把 prop 错解成别人的常量,判出一张根本不存在的表。
 */
function resolveRef(ref: ts.Identifier, sf: ts.SourceFile): Decl | null {
  const name = ref.text;
  for (let n: ts.Node | undefined = ref.parent; n; n = n.parent) {
    if (ts.isFunctionLike(n) && n.parameters.some((p) => bindsName(p.name, name))) return { kind: 'param', fn: n, sf };
    if (ts.isBlock(n) || ts.isSourceFile(n) || ts.isModuleBlock(n) || ts.isCaseClause(n) || ts.isDefaultClause(n)) {
      const d = declIn(n.statements, name, sf);
      if (d) return d;
    }
  }
  return importedDecl(sf, name, 0);
}

function importedDecl(sf: ts.SourceFile, name: string, depth: number): Decl | null {
  if (depth > 3) return null;
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    const named = st.importClause?.namedBindings;
    if (!named || !ts.isNamedImports(named)) continue;
    const el = named.elements.find((e) => e.name.text === name);
    if (!el) continue;
    const target = resolveModule(sf.fileName, st.moduleSpecifier.text);
    if (!target) return null;
    const tsf = sourceOf(target);
    const own = (el.propertyName ?? el.name).text;
    return declIn(tsf.statements, own, tsf, true) ?? importedDecl(tsf, own, depth + 1);
  }
  return null;
}

/**
 * 「列由调用方传入」时的替换表:扫描 `<ReferralDetail columns={dailyColumns} />` 这种调用点时,
 * 把组件体里的参数 `columns` 临时绑到调用点那个表达式上,整张表按调用点逐个判一遍。
 */
let PARAM_SUBST: Map<ts.SignatureDeclarationBase, Map<string, { expr: ts.Expression; sf: ts.SourceFile }>> = new Map();

/** 标识符 → 它的初值表达式(变量)或 null;参数按替换表取调用点的表达式。 */
function valueOf(ref: ts.Identifier, sf: ts.SourceFile): { expr: ts.Expression; sf: ts.SourceFile } | null {
  const d = resolveRef(ref, sf);
  if (!d) return null;
  if (d.kind === 'param') return PARAM_SUBST.get(d.fn)?.get(ref.text) ?? null;
  if (d.kind === 'var' && ts.isVariableDeclaration(d.node) && d.node.initializer) return { expr: d.node.initializer, sf: d.sf };
  return null;
}

function resolveModule(fromFile: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith('@/')) base = join('src', spec.slice(2));
  else if (spec.startsWith('.')) base = join(dirname(fromFile), spec);
  else return null;
  for (const cand of [`${base}.tsx`, `${base}.ts`, join(base, 'index.tsx'), join(base, 'index.ts')]) {
    if (existsSync(join(ROOT, cand))) return relative(ROOT, join(ROOT, cand));
  }
  return null;
}

function unwrap(e: ts.Expression): ts.Expression {
  for (;;) {
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e)) {
      e = e.expression; continue;
    }
    return e;
  }
}

function propOf(o: ts.ObjectLiteralExpression, name: string): ts.Expression | null {
  for (const p of o.properties) {
    if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === name) return p.initializer;
    if (ts.isShorthandPropertyAssignment(p) && p.name.text === name) return p.name;
  }
  return null;
}

/** 函数体的返回表达式(箭头函数体本身,或最后一条 return)。 */
function returnOf(fn: ts.SignatureDeclarationBase & { body?: ts.Node }): ts.Expression | null {
  const body = fn.body;
  if (!body) return null;
  if (!ts.isBlock(body)) return body as ts.Expression;
  const rets = body.statements.filter(ts.isReturnStatement);
  return rets[rets.length - 1]?.expression ?? null;
}

function fnOfDecl(d: Decl): (ts.SignatureDeclarationBase & { body?: ts.Node }) | null {
  if (d.kind === 'param') return null;
  if (ts.isFunctionDeclaration(d.node)) return d.node;
  const init = d.node.initializer && unwrap(d.node.initializer);
  if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) return init;
  return null;
}

// ── 宽度求值 ────────────────────────────────────────────────────────────────

const SUM_HELPERS = new Set(['sumColumnWidths', 'sumWidth', 'scrollXOf']);

function evalWidth(e: ts.Expression, sf: ts.SourceFile, depth = 0): Lin | null {
  if (depth > 40) return null;
  const ev = (x: ts.Expression, s: ts.SourceFile = sf) => evalWidth(x, s, depth + 1);
  e = unwrap(e);
  if (ts.isNumericLiteral(e)) return lin(Number(e.text));
  if (ts.isIdentifier(e)) {
    const k: unknown = (widths as Record<string, unknown>)[e.text];
    if (typeof k === 'number') return lin(k);
    const v = valueOf(e, sf);
    return v ? ev(v.expr, v.sf) : null;
  }
  if (ts.isPropertyAccessExpression(e)) {
    // `arr.length`:动态列的个数,原样当成一个符号
    if (e.name.text === 'length') return { c: 0, n: { [e.getText(sf)]: 1 } };
    if (ts.isIdentifier(e.expression)) {
      if (e.expression.text === 'COL') {
        const v: unknown = (widths.COL as unknown as Record<string, unknown>)[e.name.text];
        return typeof v === 'number' ? lin(v) : null;
      }
      const v = valueOf(e.expression, sf);
      const o = v ? unwrap(v.expr) : null;
      if (o && v && ts.isObjectLiteralExpression(o)) { const p = propOf(o, e.name.text); return p ? ev(p, v.sf) : null; }
    }
    return null;
  }
  if (ts.isCallExpression(e)) {
    const callee = e.expression;
    if (callee.getText(sf) === 'COL.ops' && e.arguments.length === 1) {
      const k = ev(e.arguments[0]);
      return k && isConst(k) ? lin(widths.COL.ops(k.c)) : null;
    }
    // `Object.values(REVIEW_COL).reduce((a, b) => a + b, 0)`:把那个档位对象的值加起来
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'reduce' && ts.isCallExpression(callee.expression)
        && callee.expression.expression.getText(sf) === 'Object.values' && callee.expression.arguments[0]) {
      const arg = unwrap(callee.expression.arguments[0]);
      const d = ts.isIdentifier(arg) ? valueOf(arg, sf) : null;
      const o = d ? unwrap(d.expr) : null;
      if (!o || !d || !ts.isObjectLiteralExpression(o)) return null;
      let t = lin(0);
      for (const p of o.properties) {
        if (!ts.isPropertyAssignment(p)) return null;
        const v = ev(p.initializer, d.sf);
        if (!v) return null;
        t = add(t, v);
      }
      return t;
    }
    // 按列求和:`sumColumnWidths(cols, extra?)` / 页面自己的 `sumWidth(cols)` / `scrollXOf(cols)` / `cols.reduce(...)`。
    // **不当成「按构造相等」直接放行**,而是真把那组列解出来加一遍 —— 传错了另一组列(同页两张表)也看得出来。
    let colsArg: ts.Expression | null = null;
    let extraArg: ts.Expression | null = null;
    if (ts.isIdentifier(callee) && SUM_HELPERS.has(callee.text)) { colsArg = e.arguments[0] ?? null; extraArg = e.arguments[1] ?? null; }
    else if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'reduce') colsArg = callee.expression;
    if (colsArg) {
      const cols = resolveColumns(colsArg, sf);
      if (!cols || cols.some((c) => !c.width)) return null;
      let t = cols.reduce((a, c) => add(a, c.width as Lin), lin(0));
      if (extraArg) { const x = ev(extraArg); if (!x) return null; t = add(t, x); }
      return t;
    }
    return null;
  }
  // 条件宽度(如 `canManage ? COL.select : 0`)按「那一列在」取值 —— 与条件列同一口径
  if (ts.isConditionalExpression(e)) return ev(e.whenTrue);
  if (ts.isBinaryExpression(e)) {
    const a = ev(e.left);
    const b = ev(e.right);
    if (!a || !b) return null;
    switch (e.operatorToken.kind) {
      case ts.SyntaxKind.PlusToken: return add(a, b);
      case ts.SyntaxKind.MinusToken: return add(a, b, -1);
      case ts.SyntaxKind.AsteriskToken:
        if (isConst(a)) return scale(b, a.c);
        if (isConst(b)) return scale(a, b.c);
        return null;
      default: return null;
    }
  }
  return null;
}

// ── 列定义解析 ──────────────────────────────────────────────────────────────

function columnOf(o: ts.ObjectLiteralExpression, sf: ts.SourceFile, times: Lin | null, suffix: string): ScannedColumn {
  const t = propOf(o, 'title') ?? propOf(o, 'key') ?? propOf(o, 'dataIndex');
  const title = (t ? t.getText(sf).replace(/\s+/g, ' ').slice(0, 30) : '(无标题)') + suffix;
  const w = propOf(o, 'width');
  if (!w) return { title, width: null, widthText: null };
  const v = evalWidth(w, sf);
  const width = v && times ? (isConst(v) ? scale(times, v.c) : null) : v;
  return { title, width, widthText: w.getText(sf) };
}

/** 数组里一个元素 → 0..n 列。`...(cond ? [a] : [])` 取有列的那一支,`...rows.map(() => ({…}))` 记成「× rows.length」。 */
function columnsOfElement(el: ts.Expression, sf: ts.SourceFile, out: ScannedColumn[], depth: number): boolean {
  if (ts.isSpreadElement(el)) {
    let x = unwrap(el.expression);
    let suffix = '';
    if (ts.isConditionalExpression(x)) {
      const t = unwrap(x.whenTrue);
      const pickTrue = ts.isArrayLiteralExpression(t) ? t.elements.length > 0 : true;
      x = unwrap(pickTrue ? x.whenTrue : x.whenFalse);
      suffix = '(条件列)';
    } else if (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
      x = unwrap(x.right);
      suffix = '(条件列)';
    }
    if (ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression) && x.expression.name.text === 'map') {
      const cb = x.arguments[0];
      const body = cb && (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb)) ? returnOf(cb) : null;
      const o = body ? unwrap(body) : null;
      if (!o || !ts.isObjectLiteralExpression(o)) return false;
      out.push(columnOf(o, sf, { c: 0, n: { [`${x.expression.expression.getText(sf)}.length`]: 1 } }, '(按数据生成)'));
      return true;
    }
    const sub = resolveColumns(x, sf, depth + 1);
    if (!sub) return false;
    for (const c of sub) out.push({ ...c, title: c.title + suffix });
    return true;
  }
  let x = unwrap(el);
  let suffix = '';
  if (ts.isConditionalExpression(x)) { x = unwrap(x.whenTrue); suffix = '(条件列)'; }
  if (!ts.isObjectLiteralExpression(x)) return false;
  out.push(columnOf(x, sf, null, suffix));
  return true;
}

export function resolveColumns(e: ts.Expression, sf: ts.SourceFile, depth = 0): ScannedColumn[] | null {
  if (depth > 6) return null;
  e = unwrap(e);
  if (ts.isArrayLiteralExpression(e)) {
    const out: ScannedColumn[] = [];
    for (const el of e.elements) if (!columnsOfElement(el, sf, out, depth)) return null;
    return out;
  }
  if (ts.isIdentifier(e)) {
    const v = valueOf(e, sf);
    return v ? resolveColumns(v.expr, v.sf, depth + 1) : null;
  }
  if (ts.isCallExpression(e)) {
    const callee = e.expression;
    // useMemo(() => [...], deps)
    if (ts.isIdentifier(callee) && callee.text === 'useMemo' && e.arguments[0]) {
      const f = unwrap(e.arguments[0]);
      const r = (ts.isArrowFunction(f) || ts.isFunctionExpression(f)) ? returnOf(f) : null;
      return r ? resolveColumns(r, sf, depth + 1) : null;
    }
    // `[...].filter(...)`:按全集算(条件列同一口径)
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'filter') return resolveColumns(callee.expression, sf, depth + 1);
    // `Array.from({ length: n }, (_, i) => ({ … }))`:按数据生成 n 列(推广设置每个层级一列)
    if (ts.isPropertyAccessExpression(callee) && callee.getText(sf) === 'Array.from' && e.arguments.length === 2) {
      const lenObj = unwrap(e.arguments[0]);
      const cb = unwrap(e.arguments[1]);
      const len = ts.isObjectLiteralExpression(lenObj) ? propOf(lenObj, 'length') : null;
      const body = ts.isArrowFunction(cb) || ts.isFunctionExpression(cb) ? returnOf(cb) : null;
      const o = body ? unwrap(body) : null;
      if (!len || !o || !ts.isObjectLiteralExpression(o)) return null;
      return [columnOf(o, sf, { c: 0, n: { [len.getText(sf)]: 1 } }, '(按数据生成)')];
    }
    // 返回列数组的函数(同文件或 import 进来的,如 `playColumns(true)`)
    if (ts.isIdentifier(callee)) {
      const d = resolveRef(callee, sf);
      const fn = d ? fnOfDecl(d) : null;
      const r = fn ? returnOf(fn) : null;
      return r && d ? resolveColumns(r, d.sf, depth + 1) : null;
    }
  }
  return null;
}

// ── 表格扫描 ────────────────────────────────────────────────────────────────

export const TABLE_TAGS = new Set(['Table', 'AdminTable', 'ProTable']);

/** 复选框列 / 详情展开列:它们不在 columns 里,但占一列,要算进 scroll.x。 */
function extraColumns(opening: ts.JsxOpeningLikeElement, sf: ts.SourceFile, problems: string[]): Lin {
  let extra = lin(0);
  const props = opening.attributes.properties;
  const byName = (k: string) => props.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(sf) === k);
  const objOf = (a: ts.JsxAttribute | undefined): ts.ObjectLiteralExpression | null => {
    const init = a?.initializer && ts.isJsxExpression(a.initializer) ? a.initializer.expression : undefined;
    if (!init) return null;
    let x = unwrap(init);
    if (ts.isIdentifier(x)) {
      const v = valueOf(x, sf);
      if (v) x = unwrap(v.expr);
    }
    return ts.isObjectLiteralExpression(x) ? x : null;
  };
  // rowSelection 可能直接写,也可能藏在 `{...(canManage ? { rowSelection: {…} } : {})}` 里
  let sel: ts.ObjectLiteralExpression | null = objOf(byName('rowSelection'));
  const selPresent = !!byName('rowSelection') || props.some((p) => ts.isJsxSpreadAttribute(p) && /\browSelection\b/.test(p.getText(sf)));
  if (!sel && selPresent) {
    const visit = (n: ts.Node): void => {
      if (sel) return;
      if (ts.isPropertyAssignment(n) && n.name.getText(sf) === 'rowSelection' && ts.isObjectLiteralExpression(unwrap(n.initializer))) {
        sel = unwrap(n.initializer) as ts.ObjectLiteralExpression;
      }
      ts.forEachChild(n, visit);
    };
    props.filter(ts.isJsxSpreadAttribute).forEach(visit);
  }
  if (selPresent) {
    const w = sel ? propOf(sel, 'columnWidth') : null;
    const v = w ? evalWidth(w, sf) : null;
    if (!v) problems.push('复选框列没给 columnWidth(antd 默认 32px,规范要 COL.select)');
    else extra = add(extra, v);
  }
  // 只有「详情展开」(expandedRowRender)多出一列;树形数据的展开箭头嵌在首列里,不占列
  const ex = objOf(byName('expandable'));
  if (ex && propOf(ex, 'expandedRowRender')) {
    const hidden = propOf(ex, 'showExpandColumn');
    if (!(hidden && hidden.kind === ts.SyntaxKind.FalseKeyword)) {
      const w = propOf(ex, 'columnWidth');
      const v = w ? evalWidth(w, sf) : null;
      if (!v) problems.push('详情展开列没给 columnWidth(不在 columns 里,却占一列)');
      else extra = add(extra, v);
    }
  }
  return extra;
}

function evalTable(opening: ts.JsxOpeningLikeElement, sf: ts.SourceFile, file: string, colExpr: ts.Expression | undefined,
  label: string, line: number): ScannedTable | null {
  const attr = (k: string) => opening.attributes.properties
    .find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(sf) === k);
  const problems: string[] = [];
  const columns = colExpr ? resolveColumns(colExpr, sf) : null;
  // 加载中的骨架占位 `columns={[]}` 不是一张表
  if (columns && columns.length === 0) return null;
  if (!columns) problems.push('列定义解析不了');
  else {
    const missing = columns.filter((c) => !c.widthText);
    if (missing.length) problems.push(`${missing.length} 列没写 width:${missing.map((c) => c.title).join(' / ')}`);
    const unknown = columns.filter((c) => c.widthText && !c.width);
    if (unknown.length) problems.push(`列宽认不出:${unknown.map((c) => `${c.title}=${c.widthText}`).join(' / ')}`);
  }
  const extra = extraColumns(opening, sf, problems);
  const scrollAttr = attr('scroll');
  let scrollText: string | null = null;
  let scrollX: ScannedTable['scrollX'] = null;
  const sInit = scrollAttr?.initializer && ts.isJsxExpression(scrollAttr.initializer) ? scrollAttr.initializer.expression : undefined;
  let so = sInit ? unwrap(sInit) : null;
  if (so && ts.isIdentifier(so)) {
    const v = valueOf(so, sf);
    so = v ? unwrap(v.expr) : so;
  }
  const x = so && ts.isObjectLiteralExpression(so) ? propOf(so, 'x') : null;
  if (!x) problems.push(scrollAttr ? 'scroll 里没有 x' : '没写 scroll');
  else {
    scrollText = x.getText(sf).replace(/\s+/g, ' ');
    const ux = unwrap(x);
    if (ts.isStringLiteral(ux) && ux.text === 'max-content') { scrollX = 'max-content'; problems.push("scroll.x 写成了 'max-content'"); }
    else {
      scrollX = evalWidth(x, sf);
      if (!scrollX) problems.push(`scroll.x 认不出:${scrollText}`);
    }
  }
  if (columns && scrollX && scrollX !== 'max-content' && columns.every((c) => c.width)) {
    const sum = add(columns.reduce((a, c) => add(a, c.width as Lin), lin(0)), extra);
    if (!linEq(scrollX, sum)) problems.push(`scroll.x = ${linText(scrollX)} ≠ 列宽之和 ${linText(sum)}`);
  }
  return { file, line, tag: (opening.tagName as ts.Identifier).text, columnsExpr: label, columns, scrollText, scrollX, extra, problems };
}

/** 函数(组件)的名字:`function X` 或 `const X = (...) =>`。 */
function fnName(fn: ts.SignatureDeclarationBase): string | null {
  if (ts.isFunctionDeclaration(fn)) return fn.name?.text ?? null;
  const p = fn.parent;
  return p && ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) ? p.name.text : null;
}

export function scanSource(file: string, text?: string): ScannedTable[] {
  const sf = sourceOf(file, text);
  const out: ScannedTable[] = [];
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const flat = (e: ts.Node) => e.getText(sf).replace(/\s+/g, ' ').slice(0, 60);
  const visit = (n: ts.Node) => {
    const opening = ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n) ? n : null;
    if (opening && ts.isIdentifier(opening.tagName) && TABLE_TAGS.has(opening.tagName.text)) {
      const colAttr = opening.attributes.properties
        .find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(sf) === 'columns');
      const colExpr = colAttr?.initializer && ts.isJsxExpression(colAttr.initializer) ? colAttr.initializer.expression : undefined;
      const ref = colExpr && ts.isIdentifier(unwrap(colExpr)) ? unwrap(colExpr) as ts.Identifier : null;
      const d = ref ? resolveRef(ref, sf) : null;
      if (d && d.kind === 'param' && !PARAM_SUBST.has(d.fn)) {
        // 列由组件参数传入:到同文件的每个调用点 `<组件 columns={…} />` 各判一遍
        const name = fnName(d.fn);
        const sites: ts.JsxOpeningLikeElement[] = [];
        const find = (m: ts.Node) => {
          if ((ts.isJsxSelfClosingElement(m) || ts.isJsxOpeningElement(m)) && ts.isIdentifier(m.tagName) && m.tagName.text === name) sites.push(m);
          ts.forEachChild(m, find);
        };
        if (name) find(sf);
        if (!sites.length) {
          out.push({ file, line: lineOf(opening), tag: opening.tagName.text, columnsExpr: flat(colExpr as ts.Expression), columns: null,
            scrollText: null, scrollX: null, extra: lin(0), problems: [`列由参数「${ref?.text}」传入,但同文件里找不到 <${name ?? '?'}> 的调用点`] });
        }
        for (const site of sites) {
          const subst = new Map<string, { expr: ts.Expression; sf: ts.SourceFile }>();
          for (const p of site.attributes.properties) {
            if (ts.isJsxAttribute(p) && p.initializer && ts.isJsxExpression(p.initializer) && p.initializer.expression) {
              subst.set(p.name.getText(sf), { expr: p.initializer.expression, sf });
            }
          }
          PARAM_SUBST.set(d.fn, subst);
          try {
            const siteCols = subst.get(ref!.text);
            const t = evalTable(opening, sf, file, colExpr, `<${name}> 调用点 columns=${siteCols ? flat(siteCols.expr) : '(没传)'}`, lineOf(site));
            if (t) out.push(t);
          } finally {
            PARAM_SUBST.delete(d.fn);
          }
        }
      } else {
        const t = evalTable(opening, sf, file, colExpr, colExpr ? flat(colExpr) : '(无 columns 属性)', lineOf(opening));
        if (t) out.push(t);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}
