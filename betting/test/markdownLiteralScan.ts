import ts from 'typescript';

/**
 * 源码里「写给人看的字面量」有没有 markdown 记号(加粗 `**` / 代码反引号)。
 *
 * 用 TypeScript 自己的语法树取字面量,不用正则或手写分词 —— 注释、正则字面量、
 * JSX 文本里的撇号,手写分词都会切错,而切错的形态是「整段被当成字符串」或「整段被跳过」,
 * 两种都不报错。语法树给的是编译器认定的字面量,注释天然不在其中。
 *
 * 三条口径:
 * ① **模板串整体拼起来再判**(`${}` 处换成占位字),不逐段判 —— 「**打码额 $${usd}**」的
 *    收尾星号单独落在下一段开头,逐段判的话那一段只剩一个挨着空格的 `**`,看不出是加粗;
 * ② **加粗只认「挨着文字的两个星号」**,三个及以上的星号串不算 —— 脱敏掩码(`***`、`****`)
 *    是真实在用的写法,把它们判成 markdown 会让守卫红在正确的代码上;
 * ③ **带标签的模板串不扫**(`prisma.$queryRaw`…`、`Prisma.sql`…`)—— 标签函数的消费方是数据库,
 *    里面的 `-- 注释` 是 SQL 注释,不是给人看的文字。
 */

export interface MarkdownHit {
  file: string;
  line: number;
  /** 离这段字面量最近的具名声明(函数 / 变量 / 对象属性),豁免按它登记,不按行号。 */
  container: string;
  text: string;
}

/** 挨着文字的 `**`(前后都不是星号,且至少一侧是非空白字符)。 */
const BOLD = /(?<!\*)\*\*(?=[^*\s])|(?<=[^*\s])\*\*(?!\*)/;
/** 代码反引号:转义后的文字里出现任何一个反引号。 */
const BACKTICK = /`/;

export function hasMarkdown(text: string): boolean {
  return BOLD.test(text) || BACKTICK.test(text);
}

function nameOf(node: ts.Node): string | null {
  if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isClassDeclaration(node)) && node.name) {
    return node.name.getText();
  }
  if ((ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node))
    && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) || ts.isNumericLiteral(node.name))) {
    return node.name.text;
  }
  return null;
}

/**
 * 源码去掉注释后的原文(代码与字符串原样保留)。给「消费方真的在用它」那条证据用 ——
 * 只出现在注释里的原文不算数。注释范围由语法树给出,不靠正则猜。
 */
export function withoutComments(file: string, src: string): string {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, kind);
  const ranges = new Map<number, number>();
  const collect = (rs: ts.CommentRange[] | undefined) => { for (const r of rs ?? []) ranges.set(r.pos, r.end); };
  const visit = (node: ts.Node): void => {
    collect(ts.getLeadingCommentRanges(src, node.pos));
    collect(ts.getTrailingCommentRanges(src, node.end));
    node.getChildren(sf).forEach(visit);
  };
  visit(sf);
  let out = '';
  let at = 0;
  for (const [pos, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
    if (pos < at) continue;
    out += src.slice(at, pos);
    at = end;
  }
  return out + src.slice(at);
}

export function markdownLiteralsIn(file: string, src: string): MarkdownHit[] {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, kind);
  const hits: MarkdownHit[] = [];
  const names: string[] = [];
  const push = (node: ts.Node, text: string) => {
    if (!hasMarkdown(text)) return;
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    hits.push({ file, line: line + 1, container: names.join('.') || '(顶层)', text: text.trim() });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isTaggedTemplateExpression(node)) return; // 口径 ③
    if (ts.isTemplateExpression(node)) {
      // 口径 ①:整串拼起来判;子节点里的 `${}` 表达式另行访问(里面可能还有字面量)
      push(node, node.head.text + node.templateSpans.map((s) => `X${s.literal.text}`).join(''));
      for (const s of node.templateSpans) visit(s.expression);
      return;
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isJsxText(node)) {
      push(node, node.text);
      return;
    }
    const n = nameOf(node);
    if (n) names.push(n);
    ts.forEachChild(node, visit);
    if (n) names.pop();
  };
  visit(sf);
  return hits;
}
