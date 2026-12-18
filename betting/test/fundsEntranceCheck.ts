import ts from 'typescript';
import {
  AMOUNT_FROMS, DIRECTIONS, GATES, GATE_MARKERS,
  type Entrance, type Gate, type Layer, type Stance,
} from './fundsEntrances';
import type { FundsRow } from './fundsEntrances';

/**
 * 资金入口登记表的**检查器**(纯函数,喂源码文本 + 登记,返回结论;测试与证伪共用)。
 *
 * 写成纯函数的理由(change-discipline ②ˣ):守卫若只是「grep 源码里有没有某个词」,证明不了它此刻指的是什么;
 * 这里的判定都用 TypeScript 语法树、按函数切片,并且能喂**构造的源码文本**单测 —— 不依赖仓库现状。
 *
 * 三条口径:
 *  · **切片取不到要炸**(②ᵃ):`unitBody` 找不到那个顶层符号直接抛,不返回空串继续跑 ——
 *    否则「这一层没有该闸」的负向结论会在锚点消失时静默变成恒真;
 *  · **剥注释**:用 TypeScript 打印器(`removeComments`)输出,注释里解释「为什么不用 requireApproval」不会让断言恒真;
 *  · **只认调用**:`postJournal` 只在调用表达式里算数,字符串 / 注释里出现不算。
 */

export interface SrcFile { path: string; text: string }
export interface Unit { name: string; node: ts.Node; exported: boolean }

export function parseTs(path: string, text: string): ts.SourceFile {
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
}

/** 文件里所有**顶层**函数声明与顶层变量声明(每个变量声明一个符号)。 */
export function topUnits(sf: ts.SourceFile): Unit[] {
  const out: Unit[] = [];
  for (const st of sf.statements) {
    const exported = ts.canHaveModifiers(st) && !!ts.getModifiers(st)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (ts.isFunctionDeclaration(st) && st.name) out.push({ name: st.name.text, node: st, exported });
    else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name)) out.push({ name: d.name.text, node: d, exported });
    }
  }
  return out;
}

const printer = ts.createPrinter({ removeComments: true });
/** 一个节点的源码,注释已剥、空白由打印器规整。 */
export function printedNode(node: ts.Node, sf: ts.SourceFile): string {
  return printer.printNode(ts.EmitHint.Unspecified, node, sf);
}

function walk(n: ts.Node, f: (n: ts.Node) => void): void {
  f(n);
  ts.forEachChild(n, (c) => walk(c, f));
}

/** 这个文件里 `postJournal` 的本地名(含 `import { postJournal as x }` 别名);没引入它就是空集。 */
function postJournalLocals(sf: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !st.importClause?.namedBindings || !ts.isNamedImports(st.importClause.namedBindings)) continue;
    for (const el of st.importClause.namedBindings.elements) {
      if ((el.propertyName ?? el.name).text === 'postJournal') names.add(el.name.text);
    }
  }
  return names;
}

function isPostJournalCall(n: ts.Node, locals: Set<string>): boolean {
  if (!ts.isCallExpression(n)) return false;
  const e = n.expression;
  if (ts.isIdentifier(e)) return locals.has(e.text);
  // `ledger.postJournal(...)` 这种命名空间调用也算
  return ts.isPropertyAccessExpression(e) && e.name.text === 'postJournal';
}

export interface DerivedEntry {
  file: string;
  fn: string;
  /** 记账实际发生在这些不导出的同文件辅助函数里。 */
  helpers: string[];
  /** 直接写在本符号里的 `postJournal(` 调用数。 */
  directCalls: number;
}

export interface DeriveResult {
  entries: DerivedEntry[];
  /** 被扫文件里 `postJournal(` 调用的总数(下限守卫用)。 */
  calls: number;
  /** 至少有一处调用的文件数。 */
  callerFiles: number;
}

/**
 * 从源码文件集合里算出「直接记账的导出符号」集合。
 *
 * 判据(写在 `fundsEntrances.ts` 头部,与这里一致):
 *  · `postJournal(` 直接写在某个导出的顶层函数 / 常量里 → 该符号一行;
 *  · 写在不导出的辅助函数里 → 登记到**引用了它的每一个导出符号**(辅助函数再调辅助函数可逐层,`helpers` 是传递闭包);
 *  · 导出符号之间互相调用不算。
 * `ledger.ts` 自身(定义处)不算入口,由 `exclude` 排除。
 */
export function deriveEntrances(files: readonly SrcFile[], exclude: readonly string[] = ['src/lib/ledger.ts']): DeriveResult {
  const entries: DerivedEntry[] = [];
  let calls = 0;
  let callerFiles = 0;
  for (const f of files) {
    if (exclude.includes(f.path)) continue;
    if (!f.text.includes('postJournal')) continue; // 便宜的预筛;真判定在下面
    const sf = parseTs(f.path, f.text);
    const locals = postJournalLocals(sf);
    const units = topUnits(sf);
    const direct = new Map<string, number>();
    const refs = new Map<string, Set<string>>();
    let fileCalls = 0;
    for (const u of units) {
      let d = 0;
      const r = new Set<string>();
      walk(u.node, (n) => {
        if (isPostJournalCall(n, locals)) d++;
        // 引用 = 标识符出现,但不是 `x.name` 里的 name 部分
        if (ts.isIdentifier(n) && !(n.parent && ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) r.add(n.text);
      });
      direct.set(u.name, d);
      refs.set(u.name, r);
      fileCalls += d;
    }
    calls += fileCalls;
    if (fileCalls > 0) callerFiles++;
    const nonExported = new Set(units.filter((u) => !u.exported).map((u) => u.name));
    const reaches = (name: string, seen = new Set<string>()): boolean => {
      if ((direct.get(name) ?? 0) > 0) return true;
      if (seen.has(name)) return false;
      seen.add(name);
      for (const r of refs.get(name) ?? []) if (nonExported.has(r) && r !== name && reaches(r, seen)) return true;
      return false;
    };
    /** 从 `name` 出发经「引用」能走到的、会记账的不导出符号(传递闭包,含 `name` 直接引用的)。 */
    const helperClosure = (name: string): string[] => {
      const out = new Set<string>();
      const stack = [...(refs.get(name) ?? [])];
      while (stack.length) {
        const r = stack.pop()!;
        if (!nonExported.has(r) || out.has(r) || !reaches(r)) continue;
        out.add(r);
        for (const next of refs.get(r) ?? []) stack.push(next);
      }
      return [...out].sort();
    };
    for (const u of units.filter((x) => x.exported)) {
      const helpers = helperClosure(u.name);
      const directCalls = direct.get(u.name) ?? 0;
      if (directCalls > 0 || helpers.length > 0) entries.push({ file: f.path, fn: u.name, helpers, directCalls });
    }
  }
  return { entries, calls, callerFiles };
}

/** 取一个顶层符号(函数 / 常量)剥注释后的完整文本。**取不到直接抛**,不返回空串。 */
export function unitBody(text: string, path: string, name: string): string {
  const sf = parseTs(path, text);
  const u = topUnits(sf).find((x) => x.name === name);
  if (!u) throw new Error(`${path} 里找不到顶层符号 ${name} —— 改名了?登记与守卫的锚点已失效`);
  const body = printedNode(u.node, sf);
  if (body.trim() === '') throw new Error(`${path}#${name} 切出来是空串 —— 守卫不许在空片段上跑`);
  return body;
}

/** 「本层」= 记账函数自己 + 它登记的辅助函数。 */
export function selfBody(text: string, path: string, fn: string, helpers: readonly string[] = []): string {
  return [fn, ...helpers].map((n) => unitBody(text, path, n)).join('\n');
}

export function splitLayerRef(ref: string): { file: string; name: string } {
  const i = ref.indexOf('#');
  if (i <= 0 || i === ref.length - 1) throw new Error(`调用方写法不对(要 <文件>#<函数>):${ref}`);
  return { file: ref.slice(0, i), name: ref.slice(i + 1) };
}

/** 这段(已剥注释的)代码里有没有那道闸的标记。 */
export function gateInBody(gate: Gate, body: string): boolean {
  return GATE_MARKERS[gate].patterns.some((re) => re.test(body));
}

/** 取某一层的代码文本。`read` 按仓库相对路径读文件。 */
export function layerBody(read: (file: string) => string, row: FundsRow, layer: Layer): string {
  if (layer === 'self') return selfBody(read(row.file), row.file, row.fn, row.helpers ?? []);
  const { file, name } = splitLayerRef(layer.caller);
  return unitBody(read(file), file, name);
}

export function layersOf(stance: Extract<Stance, { needs: unknown }>): readonly Layer[] {
  return Array.isArray(stance.needs) ? (stance.needs as readonly Layer[]) : [stance.needs as Layer];
}

/** 理由是不是空话(与 `providerLandings.noneReason` 同一条规矩:随手可加的白名单等于没有守卫)。 */
export function reasonProblem(why: unknown): string | null {
  if (typeof why !== 'string') return '理由不是字符串';
  const t = why.trim();
  if (t.length < 10) return `理由太短(${JSON.stringify(why)})`;
  if (/^(同上|见上|无|没有|不适用|n\/?a|暂无|略|待定|todo)[\s,,。.;;]*$/i.test(t) || /^(同上|见上)/.test(t)) {
    return `理由写成了「${t}」—— 要写清为什么这一类入口不需要 / 缺了什么`;
  }
  return null;
}

/** 一条表态的**形状**问题(不查代码)。`unitExists` 由调用方注入(读真实文件,或测试里给构造数据)。 */
export function stanceProblems(
  where: string, stance: unknown, unitExists: (file: string, name: string) => boolean,
): string[] {
  const out: string[] = [];
  if (!stance || typeof stance !== 'object') return [`${where}:表态缺失或不是对象`];
  const keys = Object.keys(stance).filter((k) => k !== 'why');
  if (keys.length !== 1 || !['needs', 'none', 'gap', 'delegate'].includes(keys[0])) {
    return [`${where}:表态必须恰好是 needs / none / gap / delegate 之一(现在是 ${JSON.stringify(keys)})`];
  }
  const s = stance as Record<string, unknown>;
  if ('none' in s) { const p = reasonProblem(s.none); if (p) out.push(`${where}:none ${p}`); }
  else if ('gap' in s) { const p = reasonProblem(s.gap); if (p) out.push(`${where}:gap ${p}`); }
  else if ('delegate' in s) {
    const d = s.delegate as { table?: string; gate?: string } | undefined;
    const okPairs = new Set(['providerCreditSteps:bigWinGate', 'providerCreditSteps:unanchoredGate', 'providerLandings:betLimit']);
    if (!d || !okPairs.has(`${d.table}:${d.gate}`)) out.push(`${where}:delegate 引用了不存在的先例表格(${JSON.stringify(d)})`);
  } else {
    const layers = Array.isArray(s.needs) ? (s.needs as unknown[]) : [s.needs];
    if (layers.length === 0) out.push(`${where}:needs 没写闸长在哪一层`);
    for (const l of layers) {
      if (l === 'self') continue;
      if (!l || typeof l !== 'object' || typeof (l as { caller?: unknown }).caller !== 'string') { out.push(`${where}:needs 的层写法不对(要 'self' 或 { caller })`); continue; }
      const ref = (l as { caller: string }).caller;
      try {
        const { file, name } = splitLayerRef(ref);
        if (!unitExists(file, name)) out.push(`${where}:调用方 ${ref} 不存在(文件或符号改名了?豁免会静默扩大)`);
      } catch (e) { out.push(`${where}:${(e as Error).message}`); }
    }
  }
  return out;
}

/** 登记表**本身**的合法性(纯函数)。返回问题清单,空 = 合法。 */
export function registryProblems(
  rows: readonly FundsRow[], unitExists: (file: string, name: string) => boolean,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const key = `${r.file}#${r.fn}`;
    if (seen.has(key)) out.push(`${key}:登记重复`);
    seen.add(key);
    if (!unitExists(r.file, r.fn)) out.push(`${key}:文件或导出符号不存在`);
    for (const h of r.helpers ?? []) if (!unitExists(r.file, h)) out.push(`${key}:辅助函数 ${h} 不存在`);
    if (!DIRECTIONS.includes(r.direction)) out.push(`${key}:方向 ${String(r.direction)} 不在词表`);
    if (!r.amountFrom || r.amountFrom.length === 0 || r.amountFrom.some((a) => !AMOUNT_FROMS.includes(a))) out.push(`${key}:金额来源缺失或不在词表`);
    if (!r.what || r.what.trim().length < 6) out.push(`${key}:缺「这一行是什么」的说明`);
    const given = Object.keys(r.gates ?? {});
    for (const g of GATES) if (!given.includes(g)) out.push(`${key}:漏填闸「${g}」的表态`);
    for (const g of given) if (!(GATES as readonly string[]).includes(g)) out.push(`${key}:出现词表外的闸「${g}」`);
    for (const g of GATES) if (r.gates?.[g]) out.push(...stanceProblems(`${key} · ${g}`, r.gates[g], unitExists));
    const names = new Set<string>();
    for (const e of r.entrances ?? []) {
      const ek = `${key} · 入口「${e.name}」`;
      if (!e.name || e.name.trim() === '') out.push(`${key}:有入口没写名字`);
      if (names.has(e.name)) out.push(`${ek}:入口名重复`);
      names.add(e.name);
      try {
        const at = splitLayerRef(e.at);
        if (!unitExists(at.file, at.name)) out.push(`${ek}:落点 ${e.at} 不存在`);
      } catch (err) { out.push(`${ek}:${(err as Error).message}`); }
      for (const g of Object.keys(e.gates ?? {})) {
        if (!(GATES as readonly string[]).includes(g)) { out.push(`${ek}:出现词表外的闸「${g}」`); continue; }
        out.push(...stanceProblems(`${ek} · ${g}`, (e as Entrance).gates?.[g as Gate], unitExists));
      }
    }
  }
  return out;
}
