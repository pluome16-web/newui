/**
 * 「这个脚本的**异常路径**上有没有改库动作」—— 给 `test/e2eCleanupGuard.test.ts` 用。
 *
 * ── 为什么走 AST,不 grep ──────────────────────────────────────────────────
 * 要判的是**位置**:同一句 `deleteMany` 写在 `main()` 成功路径末尾是「只在跑绿时清」,
 * 写在 `finally` 里才是「跑完就清」。grep 分不出这两者,而那正是本单要守的那件事
 * (纪律 ②ˣ:grep 能证明某个符号出现过,永远证明不了它此刻在哪)。
 *
 * ── 异常路径 = 哪些节点 ───────────────────────────────────────────────────
 * `.catch(cb)` / `.finally(cb)` 的回调体,以及 `try` 的 `catch` 子句与 `finally` 块。
 * 从这些节点出发,顺着**本文件内**的函数调用链再下探 4 层 —— 清理动作常被抽成
 * `cleanup()` 放在别处。跨文件的下探不了,那一档在 `CLEANUP_SELF_VIA_HELPER` 里点名。
 */
import fs from 'node:fs';
import ts from 'typescript';

/** 会改库的 Prisma 方法。`$executeRaw` 既有调用形式也有模板串形式,两种都要认。 */
const MUTATIONS = /^(create|createMany|createManyAndReturn|upsert|update|updateMany|delete|deleteMany|\$executeRaw|\$executeRawUnsafe)$/;

export type CleanupScan = {
  /** 全文件有几处改库动作(0 = 这个脚本压根不写库)。 */
  mutations: number;
  /** **异常路径上**有几处改库动作(0 = 中断时什么都不清)。 */
  errorPathMutations: number;
  /** 异常路径上出现过的标识符(用来核 `CLEANUP_SELF_VIA_HELPER` 点名的那个函数)。 */
  errorPathNames: Set<string>;
};

export function scanCleanup(file: string): CleanupScan {
  const sf = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);

  // 本文件内定义的函数(声明式 + 赋给常量的箭头函数)→ 函数体,供调用链下探
  const bodies = new Map<string, ts.Node>();
  (function collect(n: ts.Node): void {
    if (ts.isFunctionDeclaration(n) && n.name && n.body) bodies.set(n.name.text, n.body);
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer
        && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) {
      bodies.set(n.name.text, n.initializer.body);
    }
    ts.forEachChild(n, collect);
  })(sf);

  type Acc = { mutations: number; names: Set<string> };
  const scan = (node: ts.Node, acc: Acc): void => {
    if (ts.isCallExpression(node)) {
      if (ts.isPropertyAccessExpression(node.expression) && MUTATIONS.test(node.expression.name.text)) acc.mutations++;
      if (ts.isIdentifier(node.expression)) acc.names.add(node.expression.text);
      if (ts.isPropertyAccessExpression(node.expression)) acc.names.add(node.expression.name.text);
    }
    if (ts.isTaggedTemplateExpression(node) && /\$executeRaw/.test(node.tag.getText())) acc.mutations++;
    ts.forEachChild(node, (c) => scan(c, acc));
  };

  const whole: Acc = { mutations: 0, names: new Set() };
  scan(sf, whole);

  const errorNodes: ts.Node[] = [];
  (function collectErr(n: ts.Node): void {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const m = n.expression.name.text;
      if ((m === 'catch' || m === 'finally') && n.arguments[0]) errorNodes.push(n.arguments[0]);
    }
    if (ts.isTryStatement(n)) {
      if (n.catchClause) errorNodes.push(n.catchClause);
      if (n.finallyBlock) errorNodes.push(n.finallyBlock);
    }
    ts.forEachChild(n, collectErr);
  })(sf);

  const err: Acc = { mutations: 0, names: new Set() };
  const visited = new Set<string>();
  const walk = (node: ts.Node, depth: number): void => {
    const here: Acc = { mutations: 0, names: new Set() };
    scan(node, here);
    err.mutations += here.mutations;
    for (const n of here.names) err.names.add(n);
    if (depth >= 4) return;
    for (const name of here.names) {
      if (visited.has(name)) continue;
      visited.add(name);
      const body = bodies.get(name);
      if (body) walk(body, depth + 1);
    }
  };
  for (const n of errorNodes) walk(n, 0);

  return { mutations: whole.mutations, errorPathMutations: err.mutations, errorPathNames: err.names };
}
