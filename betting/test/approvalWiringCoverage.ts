import ts from 'typescript';

/**
 * 审批接线**行为用例**(`scripts/e2e-approval-wiring-http.ts`)的覆盖清单读取器(纯函数,喂源码文本)。
 *
 * 为什么要读源码而不是 import 那个脚本:脚本模块顶层就 `assertTestDb()` 并起 `runE2E`,被单测 import 一下就会去连库、跑用例。
 * 所以用语法树只读它的两样东西 ——
 *  · `export const COVERED_APPROVAL_ACTIONS = [...]`:脚本声明「我覆盖了哪些审批动作」(字符串字面量数组);
 *  · `const SCENARIOS: Record<…> = { '<动作>': …, … }`:脚本里真正写了场景的动作(对象字面量的键)。
 * 两者都要与 `APPROVAL_ACTION_KEYS` 集合相等 —— 只有声明没有场景,是「写在清单里的覆盖」,不是覆盖。
 * (E2E 不进 `npm test`,所以单测这一条兜住「有没有人补」:新增审批动作没补行为用例,当场红。)
 *
 * **两个读取器都收变量名**(2026-09-19 T13c):「放松管控」一个动作有**多个提交来源**
 * (租户配置 / 审批配置 / 六合彩模板 / 本期赔率 / 托管),而 `SCENARIOS` 是按动作 key 建的、
 * 一个动作只放得下一组。来源那一层用另一对同形的表(`COVERED_RELAX_SOURCES` / `RELAX_SOURCES`),
 * 读取器共用这一份 —— 各写一个语法树读取器的形态是「其中一份的解析口径悄悄漂掉,而两边单看都对」。
 */

function parse(text: string): ts.SourceFile {
  return ts.createSourceFile('e2e-approval-wiring-http.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

function findVar(sf: ts.SourceFile, name: string): ts.VariableDeclaration | null {
  let found: ts.VariableDeclaration | null = null;
  const walk = (n: ts.Node): void => {
    if (found) return;
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name) { found = n; return; }
    ts.forEachChild(n, walk);
  };
  walk(sf);
  return found;
}

/** 剥掉 `as const` / 括号 / 类型断言,拿到真正的初始化表达式。 */
function unwrap(e: ts.Expression): ts.Expression {
  let cur = e;
  while (ts.isAsExpression(cur) || ts.isParenthesizedExpression(cur) || ts.isSatisfiesExpression(cur) || ts.isTypeAssertionExpression(cur)) cur = cur.expression;
  return cur;
}

/** 声明的覆盖清单;找不到 / 不是字符串字面量数组就抛(不返回空数组继续跑 —— 空集合与「全没覆盖」在断言里长得一样)。 */
export function coveredActionsOf(text: string, name = 'COVERED_APPROVAL_ACTIONS'): string[] {
  const decl = findVar(parse(text), name);
  if (!decl?.initializer) throw new Error(`脚本里找不到 ${name} 的声明 —— 覆盖清单丢了`);
  const arr = unwrap(decl.initializer);
  if (!ts.isArrayLiteralExpression(arr)) throw new Error(`${name} 必须是字符串字面量数组(守卫用语法树读它)`);
  return arr.elements.map((el) => {
    if (!ts.isStringLiteral(el) && !ts.isNoSubstitutionTemplateLiteral(el)) throw new Error(`${name} 里只许写字符串字面量`);
    return el.text;
  });
}

/** 脚本里真正写了场景的动作 key(`SCENARIOS` 对象字面量的键)。 */
export function scenarioKeysOf(text: string, name = 'SCENARIOS'): string[] {
  const decl = findVar(parse(text), name);
  if (!decl?.initializer) throw new Error(`脚本里找不到 ${name} 的声明 —— 场景表丢了`);
  const obj = unwrap(decl.initializer);
  if (!ts.isObjectLiteralExpression(obj)) throw new Error(`${name} 必须是对象字面量`);
  return obj.properties.map((p) => {
    if (!ts.isPropertyAssignment(p) || !(ts.isStringLiteral(p.name) || ts.isIdentifier(p.name))) throw new Error(`${name} 的键必须是字符串字面量或标识符`);
    return p.name.text;
  });
}

/** 两个集合的差(a 有 b 没有)。 */
export function missingFrom(a: readonly string[], b: readonly string[]): string[] {
  const set = new Set(b);
  return [...new Set(a)].filter((x) => !set.has(x)).sort();
}
