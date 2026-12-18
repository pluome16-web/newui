#!/usr/bin/env node
/**
 * 扫描器 · 「接口 zod 静默剥键」形态(只读分诊工具,**不是守卫**,不接进任何测试)
 *
 * 战役 docs/campaigns/2026-09-11-六合彩修复/ · T13(只读单,裁决 D-155)
 * 产出:docs/inventory/audit-2026-09-11-zod静默剥键-分诊.md
 *
 * 为什么需要它:`z.object()` 默认**剥掉未声明的键**、不报错不警告。于是「类型里有、接口 zod
 * 没声明」时,运营改了、接口返回成功、值被静默丢弃。2026-08-06(租户提现配置)与
 * 2026-09-11(六合彩期次赔率的 maxOptionCents)各撞一次。现有结构守卫只钉租户配置一个类型。
 *
 * ── 为什么做不成通用守卫(本单存在的前提)──────────────────────────────
 * 「哪个 zod 对应哪个类型」在源码里没有结构性的连接:六合彩那一处的落库函数签名是
 * `plays: unknown`,类型系统从 zod 到 PlayConfig 之间是断的。所以本脚本只能**按键集相似度**
 * 找候选,判定要人工逐条复核。候选里必然有大量误报,那是方法的代价,不是缺陷。
 *
 * ── 五个检测器 ──────────────────────────────────────────────────────────
 *   D1 zod ↔ 类型:zod 对象的键几乎全在某个 interface / type / 内联子对象 / Prisma model 里,
 *      而那个类型还有 zod 没声明的键 → 报出缺的键。(抓 08-06 那一类;也抓六合彩那一处:
 *      期次接口的 plays 子对象 ⊂ PlayConfig)
 *   D1b 反向:类型 ≥60% 的键落在某一个 zod 里(zod 额外键不限)→ 报出类型多出的键。
 *      专补 D1 的盲区:一个扁平的大 zod 映射进好几个子对象(租户 PUT 那种)。
 *   D2 zod ↔ zod:两个写入面的 zod 对象高度重合,一个比另一个少键 → 报出少的键。
 *      (抓「同一类型被两个接口写」:六合彩配置接口有 maxOptionCents、期次接口没有)
 *   D3 类型流:写入路由里 `x as T` 断言与函数调用实参,若实参来自 zod 的 `.data`,
 *      用类型检查器比对「目标类型的键 − 实参类型的键」。它精确,但落库参数是 unknown / Json
 *      时看不见(六合彩那处正是如此)—— 所以不能只靠它。
 *   D4 请求体 ↔ 路由:客户端 `fetch('/api/…', { body: JSON.stringify({…}) })` 字面量里发了、
 *      目标路由文件里没有任何 zod 声明的顶层键。最直接,但看不见变量请求体与嵌套层。
 *
 * ── 扫描面 ────────────────────────────────────────────────────────────
 * 走**文件系统**,不走 `git ls-files`(理由见 change-discipline ②ᶻ′)。
 *   · 写入路由 = `src/app/api/**\/route.ts` 里导出了 POST / PUT / PATCH 的文件;
 *   · zod 扫描面 = 写入路由文件里的全部 `z.object({...})` + 被写入路由 import 的 src 文件里的
 *     `z.object({...})`(schema 常住在 lib 里);`.extend({...})` 也算一个对象(键 = 基底 + 扩展)。
 *   · 类型候选 = src 下全部 interface / type 别名(含其内联子对象、Record 值、数组元素,深 3 层)
 *     + prisma/schema.prisma 的 model 标量字段(去掉 id / tenantId / createdAt / updatedAt 与关系字段)。
 *
 * ── 用法 ──────────────────────────────────────────────────────────────
 *   node scripts/scan-zod-strip.mjs              # selftest → 扫描 → 人读报告(stdout)
 *   node scripts/scan-zod-strip.mjs --selftest   # 只跑 selftest
 *   node scripts/scan-zod-strip.mjs --json       # 机器可读
 *
 * 退出码:0 = 跑完 · 1 = selftest 不过(不输出扫描结果)· 2 = 扫描面塌了(写入路由 < 30
 * 或写入面 zod 对象 < 30,扫到 0 / 个位数 = 工具坏了,不是仓库干净)。
 */
import ts from 'typescript';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH']);
const PRISMA_SKIP = new Set(['id', 'tenantId', 'createdAt', 'updatedAt']);
const MIN_WRITE_ROUTES = 30;
const MIN_WRITE_ZOD = 30;

// ─── 文件系统 ──────────────────────────────────────────────────────────
function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

const rel = (root, f) => path.relative(root, f).split(path.sep).join('/');
const lineOf = (sf, node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
const propName = (n) => {
  if (!n) return null;
  if (ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNumericLiteral(n)) return n.text;
  return null;
};

// ─── 解析一个工程 ─────────────────────────────────────────────────────
function analyze(root) {
  const srcFiles = walk(path.join(root, 'src'));
  const options = {
    target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler, jsx: ts.JsxEmit.Preserve,
    strict: true, noEmit: true, skipLibCheck: true, allowJs: false, esModuleInterop: true,
    resolveJsonModule: true, baseUrl: root, paths: { '@/*': ['./src/*'] },
  };
  const program = ts.createProgram(srcFiles, options);
  const checker = program.getTypeChecker();
  const srcSet = new Set(srcFiles.map((f) => path.resolve(f)));

  // 1) 写入路由
  const writeRoutes = new Map(); // abs → [methods]
  for (const f of srcFiles) {
    const r = rel(root, f);
    if (!/^src\/app\/api\/.*\/route\.tsx?$/.test(r)) continue;
    const sf = program.getSourceFile(f);
    const methods = [];
    for (const st of sf.statements) {
      const exported = st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
      if (!exported) continue;
      if (ts.isFunctionDeclaration(st) && st.name && WRITE_METHODS.has(st.name.text)) methods.push(st.name.text);
      if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && WRITE_METHODS.has(d.name.text)) methods.push(d.name.text);
        }
      }
    }
    if (methods.length) writeRoutes.set(path.resolve(f), methods);
  }

  // 2) 写入路由 import 了哪些 src 文件(schema 常住在 lib)
  const resolveSpec = (fromAbs, spec) => {
    let base;
    if (spec.startsWith('@/')) base = path.join(root, 'src', spec.slice(2));
    else if (spec.startsWith('.')) base = path.resolve(path.dirname(fromAbs), spec);
    else return null;
    for (const c of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')]) {
      if (srcSet.has(path.resolve(c))) return path.resolve(c);
    }
    return null;
  };
  const importedByWrite = new Map(); // abs → Set(route rel)
  for (const [abs] of writeRoutes) {
    const sf = program.getSourceFile(abs);
    for (const st of sf.statements) {
      if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
      const target = resolveSpec(abs, st.moduleSpecifier.text);
      if (!target || writeRoutes.has(target)) continue;
      if (!importedByWrite.has(target)) importedByWrite.set(target, new Set());
      importedByWrite.get(target).add(rel(root, abs));
    }
  }

  // 3) zod 对象
  const zods = [];
  let zodTotalInSrc = 0;
  let nonLiteral = 0;
  for (const f of srcFiles) {
    const abs = path.resolve(f);
    const sf = program.getSourceFile(f);
    const inWriteRoute = writeRoutes.has(abs);
    const viaImport = importedByWrite.get(abs);
    // 同文件里 `const X = z.object({...})` 的键,供 .extend / 展开解析
    const localShapes = new Map();
    const visitCollect = (n) => {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) {
        let init = n.initializer;
        while (ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression)
          && !(isZodObjectCall(init))) init = init.expression.expression;
        if (isZodObjectCall(init)) localShapes.set(n.name.text, keysOfLiteral(init.arguments[0], localShapes).keys);
        else if (ts.isObjectLiteralExpression(n.initializer)) localShapes.set(n.name.text, keysOfLiteral(n.initializer, localShapes).keys);
      }
      ts.forEachChild(n, visitCollect);
    };
    visitCollect(sf);

    const visit = (n) => {
      if (isZodObjectCall(n)) {
        zodTotalInSrc++;
        const arg = n.arguments[0];
        if (!arg || !ts.isObjectLiteralExpression(arg)) { nonLiteral++; }
        else if (inWriteRoute || viaImport) {
          const { keys, unresolvedSpread } = keysOfLiteral(arg, localShapes);
          zods.push(mkZod(sf, n, keys, 'object', unresolvedSpread, abs, inWriteRoute, viaImport));
        }
      } else if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)
        && n.expression.name.text === 'extend' && n.arguments[0] && ts.isObjectLiteralExpression(n.arguments[0])
        && (inWriteRoute || viaImport)) {
        const baseExpr = n.expression.expression;
        let baseKeys = null;
        if (ts.isIdentifier(baseExpr) && localShapes.has(baseExpr.text)) baseKeys = localShapes.get(baseExpr.text);
        else if (isZodObjectCall(baseExpr) && ts.isObjectLiteralExpression(baseExpr.arguments[0])) baseKeys = keysOfLiteral(baseExpr.arguments[0], localShapes).keys;
        const { keys, unresolvedSpread } = keysOfLiteral(n.arguments[0], localShapes);
        const all = [...new Set([...(baseKeys ?? []), ...keys])];
        zods.push(mkZod(sf, n, all, baseKeys ? 'extend' : 'extend(基底未解析)', unresolvedSpread || !baseKeys, abs, inWriteRoute, viaImport));
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }

  function mkZod(sf, node, keys, kind, unresolvedSpread, abs, inWriteRoute, viaImport) {
    // 链式修饰:.passthrough() / .strict() / .partial() / .catchall()
    const mods = [];
    let cur = node;
    while (cur.parent && ts.isPropertyAccessExpression(cur.parent) && cur.parent.expression === cur
      && cur.parent.parent && ts.isCallExpression(cur.parent.parent)) {
      mods.push(cur.parent.name.text);
      cur = cur.parent.parent;
    }
    // 最近的变量名 / 属性名(给人读)
    let owner = null;
    for (let p = node.parent; p && !owner; p = p.parent) {
      if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) owner = p.name.text;
      else if (ts.isPropertyAssignment(p)) owner = `…${propName(p.name) ?? '?'}`;
    }
    return {
      file: rel(root, sf.fileName), line: lineOf(sf, node), keys, kind, owner,
      mods, passthrough: mods.includes('passthrough') || mods.includes('catchall'),
      strict: mods.includes('strict'), unresolvedSpread,
      surface: inWriteRoute ? 'write-route' : `imported-by:${[...viaImport].length}`,
      writeRouteMethods: inWriteRoute ? writeRoutes.get(abs) : null,
    };
  }

  // 4) 类型候选
  const types = [];
  const seen = new Set();
  const register = (name, file, line, props, origin) => {
    const k = `${file}:${line}:${name}`;
    if (seen.has(k) || props.length < 2) return;
    seen.add(k);
    types.push({ name, file, line, keys: props, origin });
  };
  const isPlainObj = (t) => {
    if (!t || !(t.flags & ts.TypeFlags.Object)) return false;
    if (t.getCallSignatures().length || t.getConstructSignatures().length) return false;
    if (checker.isArrayType?.(t) || checker.isTupleType?.(t)) return false;
    return true;
  };
  const expand = (name, type, file, line, depth, origin) => {
    if (depth > 3 || !isPlainObj(type)) return;
    const props = checker.getPropertiesOfType(type);
    // 只记来自 src 的类型(库类型如 Date / Map 不是落库目标)
    const decl = type.symbol?.declarations?.[0];
    if (decl && !srcSet.has(path.resolve(decl.getSourceFile().fileName)) && depth > 0) return;
    register(name, file, line, props.map((p) => p.name), origin);
    for (const p of props) {
      const pd = p.valueDeclaration ?? p.declarations?.[0];
      if (!pd) continue;
      let pt = checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(p, pd));
      const subs = [];
      if (checker.isArrayType?.(pt)) subs.push([`${name}.${p.name}[]`, checker.getTypeArguments(pt)[0]]);
      else if (isPlainObj(pt)) {
        const idx = checker.getIndexInfosOfType(pt);
        if (idx.length && checker.getPropertiesOfType(pt).length === 0) subs.push([`${name}.${p.name}[*]`, idx[0].type]);
        else if (pt.objectFlags & ts.ObjectFlags.Anonymous || pt.objectFlags & ts.ObjectFlags.Mapped) subs.push([`${name}.${p.name}`, pt]);
      }
      for (const [n2, t2] of subs) {
        if (!t2) continue;
        const nn = checker.getNonNullableType(t2);
        // 命名类型(interface)会被自己单独登记,这里只下钻匿名的
        if (nn.symbol && (nn.symbol.flags & ts.SymbolFlags.Interface)) continue;
        const pdf = pd.getSourceFile();
        expand(n2, nn, rel(root, pdf.fileName), lineOf(pdf, pd), depth + 1, origin);
      }
    }
  };
  for (const f of srcFiles) {
    const sf = program.getSourceFile(f);
    const visit = (n) => {
      if ((ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) && n.name) {
        const sym = checker.getSymbolAtLocation(n.name);
        if (sym) {
          const t = checker.getDeclaredTypeOfSymbol(sym);
          expand(n.name.text, t, rel(root, f), lineOf(sf, n), 0, 'ts');
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  // Prisma model(标量字段)
  const schemaPath = path.join(root, 'prisma', 'schema.prisma');
  if (fs.existsSync(schemaPath)) {
    const txt = fs.readFileSync(schemaPath, 'utf8');
    const models = new Set([...txt.matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1]));
    const re = /^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm;
    let m;
    while ((m = re.exec(txt))) {
      const startLine = txt.slice(0, m.index).split('\n').length;
      const keys = [];
      for (const ln of m[2].split('\n')) {
        const fm = ln.match(/^\s+(\w+)\s+(\w+)(\[\])?\??/);
        if (!fm || ln.trim().startsWith('@@') || ln.trim().startsWith('//')) continue;
        if (models.has(fm[2]) || PRISMA_SKIP.has(fm[1])) continue;
        keys.push(fm[1]);
      }
      register(`prisma:${m[1]}`, 'prisma/schema.prisma', startLine, keys, 'prisma');
    }
  }

  // 4b) 与粗扫 grep 的对账:grep 数的是「文本里出现 z.object( 的次数」,
  //     它会多数注释里的提及,会少数 `z\n  .object(` 这种跨行写法
  const recon = { apiFilesWithZod: 0, grepEquivalent: 0, inComments: 0, multiline: 0, astCalls: 0 };
  for (const f of srcFiles) {
    const r = rel(root, f);
    if (!r.startsWith('src/app/api/')) continue;
    const text = fs.readFileSync(f, 'utf8');
    const hits = [...text.matchAll(/z\.object\(/g)].map((m) => m.index);
    const commentRanges = [];
    const sc = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, text);
    for (let k = sc.scan(); k !== ts.SyntaxKind.EndOfFileToken; k = sc.scan()) {
      if (k === ts.SyntaxKind.SingleLineCommentTrivia || k === ts.SyntaxKind.MultiLineCommentTrivia) commentRanges.push([sc.getTokenPos(), sc.getTextPos()]);
    }
    const sf = program.getSourceFile(f);
    let calls = 0; let ml = 0;
    const v = (n) => { if (isZodObjectCall(n)) { calls++; if (/\n/.test(n.expression.getText(sf))) ml++; } ts.forEachChild(n, v); };
    v(sf);
    if (hits.length || calls) recon.apiFilesWithZod += calls ? 1 : 0;
    recon.grepEquivalent += hits.length;
    recon.inComments += hits.filter((p) => commentRanges.some(([a, b]) => p >= a && p < b)).length;
    recon.multiline += ml;
    recon.astCalls += calls;
  }

  // 4c) D4 请求体 ↔ 路由 zod:客户端 `fetch('/api/…', { body: JSON.stringify({…}) })` 的字面量里
  //     发了、而目标路由文件(含它 import 的 schema 文件)里**没有任何 z.object 声明**的顶层键。
  //     这是「运营改了不生效」最直接的证据:页面确实在送,接口确实在剥。
  //     口径偏松(比的是整个路由文件所有 zod 键的并集,且只比顶层)—— 漏报方向,不会误报成缺陷。
  const zodKeysByRoute = new Map();
  const addKeys = (routeRel, keys) => {
    if (!zodKeysByRoute.has(routeRel)) zodKeysByRoute.set(routeRel, new Set());
    for (const k of keys) zodKeysByRoute.get(routeRel).add(k);
  };
  for (const z of zods) {
    if (z.surface === 'write-route') addKeys(z.file, z.keys);
    else for (const rr of importedByWrite.get(path.resolve(root, z.file)) ?? []) addKeys(rr, z.keys);
  }
  const routeIndex = [...writeRoutes.keys()].map((abs) => {
    const r = rel(root, abs);
    return { rel: r, segs: r.replace(/^src\/app/, '').replace(/\/route\.tsx?$/, '').split('/').filter(Boolean) };
  });
  const urlSegs = (e) => {
    let t;
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) t = e.text;
    else if (ts.isTemplateExpression(e)) t = e.head.text + e.templateSpans.map((s) => `\x00${s.literal.text}`).join('');
    else return null;
    if (!t.startsWith('/api/')) return null;
    return t.split('?')[0].split('/').filter(Boolean);
  };
  const matchRoute = (segs) => {
    let best = null;
    for (const r of routeIndex) {
      if (r.segs.length !== segs.length) continue;
      let lit = 0; let ok = true;
      for (let i = 0; i < segs.length; i++) {
        if (r.segs[i] === segs[i]) lit++;
        else if (!/^\[.+\]$/.test(r.segs[i])) { ok = false; break; }
      }
      if (ok && (!best || lit > best.lit)) best = { r, lit };
    }
    return best?.r ?? null;
  };
  const d4 = [];
  let d4Calls = 0; let d4Unresolved = 0;
  for (const f of srcFiles) {
    const r0 = rel(root, f);
    if (r0.startsWith('src/app/api/')) continue;
    const sf = program.getSourceFile(f);
    const objs = new Map(); // 同文件里 `const x = {…}` —— 给 JSON.stringify(x) 用(取最近的一个)
    const collectObjs = (n) => {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && ts.isObjectLiteralExpression(n.initializer)) {
        if (!objs.has(n.name.text)) objs.set(n.name.text, []);
        objs.get(n.name.text).push(n.initializer);
      }
      ts.forEachChild(n, collectObjs);
    };
    collectObjs(sf);
    const visit = (n) => {
      if (ts.isCallExpression(n) && n.arguments.length >= 2 && ts.isObjectLiteralExpression(n.arguments[1])) {
        const segs = urlSegs(n.arguments[0]);
        const bodyProp = segs && n.arguments[1].properties.find((p) => ts.isPropertyAssignment(p) && propName(p.name) === 'body');
        if (bodyProp) {
          const init = bodyProp.initializer;
          const route = matchRoute(segs);
          if (route && ts.isCallExpression(init) && init.expression.getText(sf) === 'JSON.stringify' && init.arguments[0]) {
            d4Calls++;
            let lit = init.arguments[0];
            if (ts.isIdentifier(lit)) {
              const cands = (objs.get(lit.text) ?? []).filter((o) => o.pos < n.pos);
              lit = cands[cands.length - 1] ?? lit;
            }
            if (!ts.isObjectLiteralExpression(lit)) { d4Unresolved++; }
            else {
              const { keys, unresolvedSpread } = keysOfLiteral(lit, new Map());
              const declared = zodKeysByRoute.get(route.rel) ?? new Set();
              const missing = keys.filter((k) => !declared.has(k));
              if (missing.length) d4.push({ file: r0, line: lineOf(sf, n), url: segs.join('/').replace(/\x00/g, '${…}'), route: route.rel, sent: keys, missing, spread: unresolvedSpread, routeHasZod: declared.size > 0 });
            }
          }
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }

  // 5) D3 类型流:写入路由里 as 断言 / 调用实参(实参文本来自 zod 的 .data 或其解构)
  const d3 = [];
  let d3SkippedLiteral = 0;
  for (const [abs] of writeRoutes) {
    const sf = program.getSourceFile(abs);
    // 从 `const { a, b } = parsed.data` / `const d = parsed.data` 收集源自 zod 的名字
    const fromZod = new Set();
    const collect = (n) => {
      if (ts.isVariableDeclaration(n) && n.initializer && /\.data\b/.test(n.initializer.getText(sf))
        && /parse|parsed|result|body|input|\.data$/.test(n.initializer.getText(sf))) {
        if (ts.isIdentifier(n.name)) fromZod.add(n.name.text);
        else if (ts.isObjectBindingPattern(n.name)) for (const el of n.name.elements) if (ts.isIdentifier(el.name)) fromZod.add(el.name.text);
      }
      ts.forEachChild(n, collect);
    };
    collect(sf);
    const looksZod = (e) => {
      const t = e.getText(sf);
      if (/\b(parsed|parse\w*|result|body|input|b|p)\.data\b/.test(t)) return true;
      const root0 = t.split(/[.[(]/)[0];
      return fromZod.has(root0) && !/\(/.test(t);
    };
    const compare = (srcExpr, targetType, where) => {
      const st = checker.getNonNullableType(checker.getTypeAtLocation(srcExpr));
      const tt = checker.getNonNullableType(targetType);
      diffTypes(st, tt, '', 0, (pathStr, missing) => {
        d3.push({ file: rel(root, abs), line: lineOf(sf, srcExpr), expr: srcExpr.getText(sf).slice(0, 80), where, path: pathStr, missing });
      });
    };
    const visit = (n) => {
      // 在调用点现拼的对象字面量不是 zod 的输出(它缺的键是调用方没传,不是被剥掉),不比
      if ((ts.isAsExpression(n) && ts.isObjectLiteralExpression(n.expression))
        || (ts.isCallExpression(n) && n.arguments.some((a) => ts.isObjectLiteralExpression(a) && looksZod(a)))) d3SkippedLiteral++;
      if (ts.isAsExpression(n) && looksZod(n.expression) && !ts.isObjectLiteralExpression(n.expression)) {
        compare(n.expression, checker.getTypeFromTypeNode(n.type), `as ${n.type.getText(sf).slice(0, 60)}`);
      } else if (ts.isCallExpression(n)) {
        const sig = checker.getResolvedSignature(n);
        n.arguments.forEach((a, i) => {
          const inner = ts.isAsExpression(a) || ts.isObjectLiteralExpression(a) ? null : a;
          if (!inner || !looksZod(inner) || !sig) return;
          const param = sig.parameters[i];
          if (!param) return;
          const decl = param.valueDeclaration ?? param.declarations?.[0];
          if (!decl || !srcSet.has(path.resolve(decl.getSourceFile().fileName))) return;
          const pt = checker.getTypeOfSymbolAtLocation(param, decl);
          compare(inner, pt, `→ ${n.expression.getText(sf).slice(0, 50)}(#${i + 1} ${param.name})`);
        });
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  function diffTypes(st, tt, prefix, depth, report) {
    if (depth > 3 || !isPlainObj(st) || !isPlainObj(tt)) return;
    const sp = new Map(checker.getPropertiesOfType(st).map((p) => [p.name, p]));
    const tp = checker.getPropertiesOfType(tt);
    if (sp.size < 2 || tp.length === 0) return;
    const missing = tp.map((p) => p.name).filter((k) => !sp.has(k));
    const shared = tp.length - missing.length;
    if (missing.length && shared >= 1) report(prefix || '(顶层)', missing);
    for (const p of tp) {
      const s = sp.get(p.name);
      if (!s) continue;
      const sd = s.valueDeclaration ?? s.declarations?.[0];
      const pd = p.valueDeclaration ?? p.declarations?.[0];
      if (!sd || !pd) continue;
      let a = checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(s, sd));
      let b = checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(p, pd));
      const unwrap = (t) => {
        if (checker.isArrayType?.(t)) return checker.getTypeArguments(t)[0];
        const idx = isPlainObj(t) && checker.getPropertiesOfType(t).length === 0 ? checker.getIndexInfosOfType(t) : [];
        return idx.length ? idx[0].type : t;
      };
      a = checker.getNonNullableType(unwrap(a)); b = checker.getNonNullableType(unwrap(b));
      diffTypes(a, b, `${prefix}${prefix ? '.' : ''}${p.name}`, depth + 1, report);
    }
  }

  return {
    srcFiles: srcFiles.length, writeRoutes, importedByWrite, zods, zodTotalInSrc, nonLiteral, types, recon, d3SkippedLiteral,
    d4, d4Calls, d4Unresolved,
    d1: matchD1(zods, types), d1b: matchD1b(zods, types), d2: matchD2(zods), d3,
  };
}

// ─── D1b:反向 —— 类型的大半键出现在某一个 zod 里(zod 额外键不限)───────
// 专抓「一个扁平的大 zod 映射进好几个子对象」:租户 PUT 顶层有 30 个键,分别落进
// config.loyalty / config.deposit…,D1 的「zod 额外键 ≤ 1」会把它整个滤掉。
function matchD1b(zods, types) {
  const out = [];
  for (const t of types) {
    if (t.keys.length < 3) continue;
    const tk = new Set(t.keys);
    let best = null;
    for (const z of zods) {
      if (z.passthrough) continue;
      const zk = new Set(z.keys);
      let shared = 0;
      for (const k of tk) if (zk.has(k)) shared++;
      if (shared < 3 || shared / tk.size < 0.6 || shared === tk.size) continue;
      if (zk.size - shared <= (zk.size >= 4 ? 1 : 0)) continue; // 这一档 D1 已经报了
      if (!best || shared > best.shared) best = { zod: z, type: t, shared, missing: t.keys.filter((k) => !zk.has(k)) };
    }
    if (best) out.push(best);
  }
  return out;
}

function isZodObjectCall(n) {
  return ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)
    && n.expression.name.text === 'object' && ts.isIdentifier(n.expression.expression)
    && n.expression.expression.text === 'z';
}
function keysOfLiteral(obj, localShapes) {
  const keys = [];
  let unresolvedSpread = false;
  for (const p of obj.properties) {
    if (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p) || ts.isMethodDeclaration(p)) {
      const k = propName(p.name);
      if (k) keys.push(k); else unresolvedSpread = true; // 计算键
    } else if (ts.isSpreadAssignment(p)) {
      const e = p.expression;
      if (ts.isIdentifier(e) && localShapes.has(e.text)) keys.push(...localShapes.get(e.text));
      else if (ts.isPropertyAccessExpression(e) && e.name.text === 'shape' && ts.isIdentifier(e.expression) && localShapes.has(e.expression.text)) keys.push(...localShapes.get(e.expression.text));
      else unresolvedSpread = true;
    }
  }
  return { keys: [...new Set(keys)], unresolvedSpread };
}

// ─── D1:zod ⊆ 类型,类型还有 zod 没有的键 ───────────────────────────
function matchD1(zods, types) {
  const out = [];
  for (const z of zods) {
    if (z.passthrough || z.keys.length < 2) continue;
    const zk = new Set(z.keys);
    const cands = [];
    for (const t of types) {
      const tk = new Set(t.keys);
      let shared = 0;
      for (const k of zk) if (tk.has(k)) shared++;
      const extra = zk.size - shared;
      const missing = t.keys.filter((k) => !zk.has(k));
      if (shared < 2 || missing.length === 0) continue;
      const allowExtra = zk.size >= 4 ? 1 : 0; // 允许一个判别键(如 action)
      if (extra > allowExtra) continue;
      const coverage = shared / tk.size;
      if (coverage < 0.5) continue;
      cands.push({ type: t, shared, extra, missing, coverage });
    }
    cands.sort((a, b) => b.shared - a.shared || b.coverage - a.coverage || a.type.keys.length - b.type.keys.length);
    for (const c of cands.slice(0, 3)) out.push({ zod: z, ...c });
  }
  return out;
}

// ─── D2:zod ↔ zod,一个比另一个少键 ──────────────────────────────────
function matchD2(zods) {
  const out = [];
  for (const a of zods) {
    if (a.passthrough) continue;
    const ak = new Set(a.keys);
    for (const b of zods) {
      if (a === b) continue;
      const bk = new Set(b.keys);
      let shared = 0;
      for (const k of ak) if (bk.has(k)) shared++;
      if (shared < 3) continue;
      const extraA = ak.size - shared;
      const lacks = b.keys.filter((k) => !ak.has(k));
      if (lacks.length === 0 || extraA > (ak.size >= 4 ? 1 : 0)) continue;
      if (shared / bk.size < 0.6) continue;
      out.push({ a, b, shared, lacks, sameFile: a.file === b.file });
    }
  }
  return out;
}

// ─── selftest:构造样例必须报出来,反例必须不报 ──────────────────────
function selftest() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-zod-strip-'));
  const w = (p, s) => { fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), s); };
  // D3 要类型检查器推出 zod 的输出类型,样例工程得解析得到 zod(软链,rmSync 只删链接)
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  w('src/lib/fx.ts', `
export interface FxConfig { alpha: number; beta: string; gamma: boolean }
export interface Outer { inner: { aa: number; bb: number; cc: number }; other: string }
export interface Unrelated { zzz: number; yyy: number }
export interface Loy { la: number; lb: number; lc: number; ld: number }
export function saveFx(v: FxConfig): void { void v; }
`);
  w('src/app/api/fx/route.ts', `
import { z } from 'zod';
import { saveFx, type FxConfig } from '@/lib/fx';
const s = z.object({ alpha: z.number(), beta: z.string() });                 // ① 缺 gamma
const nested = z.object({ inner: z.object({ aa: z.number(), bb: z.number() }) }); // ② 内联子对象缺 cc
const loose = z.object({ alpha: z.number(), beta: z.string() }).passthrough(); // ③ passthrough 不报
const nomatch = z.object({ qqq: z.number(), rrr: z.number() });              // ④ 无匹配类型不报
const sib1 = z.object({ p1: z.number(), p2: z.number(), p3: z.number() });
const sib2 = z.object({ p1: z.number(), p2: z.number(), p3: z.number(), p4: z.number() }); // ⑤ sib1 缺 p4
const flat = z.object({ la: z.number(), lb: z.number(), lc: z.number(), x1: z.number(), x2: z.number(), x3: z.number() }); // ⑦ 扁平大 zod,Loy 缺 ld
// ⑧ 对账:注释里提到 z.object( 只算 grep 口径、不算调用;下面这个跨行写法只算调用、grep 数不到
const ml = z
  .object({ m1: z.number(), m2: z.number() });
export async function PUT(req: Request) {
  const parsed = s.safeParse(await req.json());
  if (!parsed.success) return;
  saveFx(parsed.data as FxConfig);                                           // ⑥ D3:as 断言缺 gamma
  void nested; void loose; void nomatch; void sib1; void sib2; void flat; void ml;
}
export async function GET() {}
`);
  w('src/app/api/readonly/route.ts', `export async function GET() {}\n`);
  w('src/app/api/fx/[id]/route.ts', `
import { z } from 'zod';
const one = z.object({ a1: z.string() });
export async function POST() { void one; }
`);
  w('src/app/admin/fx/client.ts', `
export async function go(id: string) {
  await fetch('/api/fx', { method: 'PUT', body: JSON.stringify({ alpha: 1, beta: 'b', omega: true }) }); // ⑨ omega 没有任何 zod 声明
  const payload = { alpha: 1, p4: 2 };
  await fetch(\`/api/fx?x=\${id}\`, { method: 'PUT', body: JSON.stringify(payload) });                   // ⑩ 全有声明,不报
  await fetch(\`/api/fx/\${id}\`, { method: 'POST', body: JSON.stringify({ a1: 'x', a2: 'y' }) });       // ⑪ 动态段路由,a2 没声明
}
`);
  const r = analyze(dir);
  const fails = [];
  const ok = (cond, msg) => { if (!cond) fails.push(msg); };
  ok(r.writeRoutes.size === 2, `写入路由应为 2(只读路由不算),得 ${r.writeRoutes.size}`);
  ok(r.d1.some((h) => h.zod.keys.join() === 'alpha,beta' && !h.zod.passthrough && h.type.name === 'FxConfig' && h.missing.join() === 'gamma'),
    '① 类型 3 键、zod 2 键 —— 没报出第 3 键 gamma');
  ok(r.d1.some((h) => h.type.name === 'Outer.inner' && h.missing.join() === 'cc'), '② 内联子对象缺 cc 没报出');
  ok(!r.d1.some((h) => h.zod.passthrough), '③ passthrough 的对象被报了(它不剥键)');
  ok(!r.d1.some((h) => h.zod.keys.includes('qqq')), '④ 无匹配类型的对象被报了');
  ok(r.d2.some((h) => h.a.keys.join() === 'p1,p2,p3' && h.lacks.join() === 'p4'), '⑤ 兄弟 zod 缺 p4 没报出');
  ok(r.d3.some((h) => h.missing.includes('gamma')), '⑥ D3 as 断言缺 gamma 没报出');
  ok(r.d1b.some((h) => h.type.name === 'Loy' && h.missing.join() === 'ld'), '⑦ 扁平大 zod(额外键多)里 Loy 缺 ld 没报出');
  // 样例里 10 个真调用(fx:s / nested 内外 / loose / nomatch / sib1 / sib2 / flat / ml;fx/[id]:one)+ 1 处注释提及;
  // grep 口径 = 9 个单行调用 + 1 处注释 = 10,跨行的 ml 它数不到
  ok(r.recon.astCalls === 10 && r.recon.grepEquivalent === 10 && r.recon.inComments === 1 && r.recon.multiline === 1,
    `⑧ 对账计数不对(应为 调用 10 / grep 10 / 注释 1 / 跨行 1):${JSON.stringify(r.recon)}`);
  ok(r.d4.some((h) => h.route === 'src/app/api/fx/route.ts' && h.missing.join() === 'omega'), '⑨ 请求体发了 omega、路由没声明 —— 没报出');
  ok(!r.d4.some((h) => h.sent.includes('p4')), '⑩ 请求体键全有声明,却被报了');
  ok(r.d4.some((h) => h.route === 'src/app/api/fx/[id]/route.ts' && h.missing.join() === 'a2'), '⑪ 动态段路由没匹配上 / a2 没报出');
  ok(r.d4Calls === 3, `D4 应识别 3 处带 JSON 请求体的调用,得 ${r.d4Calls}`);
  fs.rmSync(dir, { recursive: true, force: true });
  return { fails, cases: 13 };
}

// ─── main ────────────────────────────────────────────────────────────
const args = new Set(process.argv.slice(2));
const st = selftest();
if (st.fails.length) {
  console.error(`selftest 失败(${st.fails.length}/${st.cases}):\n  - ${st.fails.join('\n  - ')}`);
  process.exit(1);
}
if (args.has('--selftest')) { console.log(`selftest 通过(${st.cases} 条)`); process.exit(0); }

const r = analyze(ROOT);
const writeZod = r.zods.filter((z) => z.surface === 'write-route');
const calib = r.d1.some((h) => h.zod.file === 'src/app/api/admin/lottery/draws/[id]/route.ts' && h.missing.includes('maxOptionCents'))
  || r.d2.some((h) => h.a.file === 'src/app/api/admin/lottery/draws/[id]/route.ts' && h.lacks.includes('maxOptionCents'));
const summary = {
  selftest: `通过(${st.cases} 条)`,
  srcFiles: r.srcFiles,
  writeRouteFiles: r.writeRoutes.size,
  writeMethods: [...r.writeRoutes.values()].reduce((a, m) => a + m.length, 0),
  zodObjectsInSrc: r.zodTotalInSrc,
  zodNonLiteralArg: r.nonLiteral,
  zodOnWriteSurface: r.zods.length,
  zodInWriteRouteFiles: writeZod.length,
  zodInImportedFiles: r.zods.length - writeZod.length,
  importedFilesWithZod: [...new Set(r.zods.filter((z) => z.surface !== 'write-route').map((z) => z.file))],
  passthroughOrStrict: r.zods.filter((z) => z.passthrough || z.strict).length,
  typeCandidates: r.types.length,
  reconApi: `api 下含 z.object 调用的文件 ${r.recon.apiFilesWithZod} · 文本出现 ${r.recon.grepEquivalent}(= grep -o 口径)· 其中在注释里 ${r.recon.inComments} · 语法上的调用 ${r.recon.astCalls}(其中跨行写法 ${r.recon.multiline})`,
  d1Hits: r.d1.length, d1bHits: r.d1b.length, d2Hits: r.d2.length, d3Hits: r.d3.length, d3SkippedLiteral: r.d3SkippedLiteral,
  d4ClientCallsWithJsonBody: r.d4Calls, d4BodyUnresolved: r.d4Unresolved, d4Hits: r.d4.length,
  calibrationDrawsMaxOptionCents: calib ? '命中' : '未命中',
};
if (args.has('--json')) {
  console.log(JSON.stringify({ summary, d1: r.d1.map((h) => ({ zod: h.zod, type: { name: h.type.name, file: h.type.file, line: h.type.line, origin: h.type.origin }, shared: h.shared, extra: h.extra, missing: h.missing, coverage: +h.coverage.toFixed(2) })), d1b: r.d1b.map((h) => ({ type: { name: h.type.name, file: h.type.file, line: h.type.line, origin: h.type.origin }, zod: { file: h.zod.file, line: h.zod.line, owner: h.zod.owner }, shared: h.shared, missing: h.missing })), d2: r.d2.map((h) => ({ a: { file: h.a.file, line: h.a.line, owner: h.a.owner, keys: h.a.keys }, b: { file: h.b.file, line: h.b.line, owner: h.b.owner }, shared: h.shared, lacks: h.lacks, sameFile: h.sameFile })), d3: r.d3, d4: r.d4 }, null, 2));
} else {
  console.log('== 概要 ==');
  for (const [k, v] of Object.entries(summary)) console.log(`${k}: ${Array.isArray(v) ? `${v.length} 个 → ${v.join(', ')}` : v}`);
  console.log('\n== D1 zod ⊆ 类型(类型还有 zod 没声明的键)==');
  for (const h of r.d1) console.log(`${h.zod.file}:${h.zod.line} [${h.zod.owner ?? '-'}]{${h.zod.keys.join(',')}}${h.zod.strict ? ' .strict' : ''}${h.zod.unresolvedSpread ? ' (有未解析展开)' : ''}  ⊆ ${h.type.origin}:${h.type.name} (${h.type.file}:${h.type.line}) 共享 ${h.shared}/${h.type.keys.length}  缺 → ${h.missing.join(', ')}`);
  console.log('\n== D1b 类型的大半键落在某个扁平大 zod 里(类型还有 zod 没声明的键)==');
  for (const h of r.d1b) console.log(`${h.type.origin}:${h.type.name} (${h.type.file}:${h.type.line}) 共享 ${h.shared}/${h.type.keys.length}  ← ${h.zod.file}:${h.zod.line} [${h.zod.owner ?? '-'}]  缺 → ${h.missing.join(', ')}`);
  console.log('\n== D2 zod ↔ zod(A 比 B 少的键)==');
  for (const h of r.d2) console.log(`A ${h.a.file}:${h.a.line} [${h.a.owner ?? '-'}]  vs  B ${h.b.file}:${h.b.line} [${h.b.owner ?? '-'}]${h.sameFile ? ' (同文件)' : ''}  共享 ${h.shared}  A 缺 → ${h.lacks.join(', ')}`);
  console.log('\n== D4 请求体发了、目标路由没有任何 zod 声明的顶层键 ==');
  for (const h of r.d4) console.log(`${h.file}:${h.line} → ${h.route}${h.routeHasZod ? '' : ' (路由里没有 z.object)'}  发 {${h.sent.join(',')}}${h.spread ? ' +展开' : ''}  未声明 → ${h.missing.join(', ')}`);
  console.log('\n== D3 类型流(目标类型的键 − 实参类型的键)==');
  for (const h of r.d3) console.log(`${h.file}:${h.line} ${h.expr}  ${h.where}  @${h.path}  缺 → ${h.missing.join(', ')}`);
}
if (r.writeRoutes.size < MIN_WRITE_ROUTES || writeZod.length < MIN_WRITE_ZOD) {
  console.error(`扫描面塌了:写入路由 ${r.writeRoutes.size}(下限 ${MIN_WRITE_ROUTES})· 写入路由内 zod 对象 ${writeZod.length}(下限 ${MIN_WRITE_ZOD})—— 先修工具`);
  process.exit(2);
}
