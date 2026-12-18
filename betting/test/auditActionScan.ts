import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import { stripComments } from './riskFlagWriteScan';

// 审计动作键的**扫描器**(T31,2026-09-21)。`test/auditActionLabels.test.ts` 用它回答两个问题:
// 「仓库里到底有哪些动作键」与「哪些写审计的地方,它认不出动作键是什么」。
//
// ── 它认得出什么 ─────────────────────────────────────────────────────────────────
// ① **收成的**:任何 `action: <表达式>` 属性里的带点字符串字面量(`'user.adjust'`,含三元 `c ? 'a.b' : 'c.d'`)。
//    不限于审计调用点 —— 好几处是先把 `{ action: 'deposit.credit', … }` 造成对象、再当 `audit` 参数递进去写的。
// ② **审计调用点**:`writeAudit` / `writeAuditBestEffort` / `writeRejectionAudit` / `writePendingApprovalAudit` /
//    `auditLog.create` / `auditLog.createMany` / `deps.audit` 的每一处。
//
// ── 它认不出什么,以及怎么办 ─────────────────────────────────────────────────────
// 动作键不是字面量的调用点(`action: auditAction` / `` `user.${x}` `` / 常量 / 简写 / 展开),扫描器看不出它写的是哪几个键。
// 这类点**必须在 `DYNAMIC_SITES` 里登记**:写明它可能写哪几个键(键必须在登记表里、且在指定文件里真以字面量出现),
// 没登记的调用点会红并点名 —— 「新加了一处间接写审计的地方而登记表没人知道」在这里被拦住。
// 少数点的键是参数传进来的(`gated(fn, 'custody.setX', …)`),用 `sweepPrefix` 让整个文件里同前缀的字面量都算进来。
//
// ── 接受的口子(明写)──────────────────────────────────────────────────────────
// ① 扫描面只有 `src/`(脚本里直接 `prisma.auditLog.create` 的不算);
// ② 剥注释用 `riskFlagWriteScan.stripComments`(块注释 + 整行 `//`),行尾注释不剥 —— 行尾注释里带 `action: 'x.y'` 的会被当成键(多报不会漏报,由死键那一向拦下);
// ③ 登记的间接点只验「键在文件里以字面量出现」,不验它真的从那个调用点写出去 —— 那一半是纪律,不是守卫。

const ROOT = join(__dirname, '..');

/** 审计调用点。`deps.audit` 是 `providerIntegration.ts` 把 `writeAudit` 当依赖传进来的写法。 */
const SITE_FN = /\b(writeAudit|writeAuditBestEffort|writeRejectionAudit|writePendingApprovalAudit|auditLog\.createMany|auditLog\.create|deps\.audit)\s*\(/g;

/** 审计键的形状:小写字母开头、至少一个点。审计动作**没有**不带点的(实测),所以不带点的 `action: 'save'` 是界面的请求体,不算。 */
const KEY = /'([a-z0-9][a-z0-9_]*(?:\.[A-Za-z0-9_-]+)+)'/g;

/** 定义审计写入口本身的文件:里面的 `args.action` / 模板后缀是「怎么写」,不是「写了什么键」。 */
const DEFINITION_FILES = new Set(['src/lib/audit.ts']);

export interface AuditSite {
  file: string;
  line: number;
  fn: string;
  /** 归一化(空白压成一格)的 `action:` 表达式;调用点根本没有 `action:` 属性(展开 / 简写)时是 `NO_ACTION_PROP`。 */
  expr: string;
}

export const NO_ACTION_PROP = '(no action: property)';

export interface AuditScan {
  /** 扫到的动作键 → 在哪些文件里出现。 */
  keys: Map<string, Set<string>>;
  sites: AuditSite[];
  /** 动作键不是字面量的调用点(需要在 `DYNAMIC_SITES` 里登记)。 */
  indirectSites: AuditSite[];
  filesScanned: number;
  /** 扫描面(相对路径),给守卫断言「本批的代表性新文件在集合里」用。 */
  files: string[];
}

function lineOf(src: string, index: number): number {
  return src.slice(0, index).split('\n').length;
}

/** 从 `open`(一个 `(`)起配对到 `)`,返回括号内文本;字符串里的括号不算。 */
function parenBody(src: string, open: number): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
    if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) return src.slice(open + 1, i); }
  }
  return src.slice(open + 1);
}

/** 一个 `action:` 之后的表达式:读到同一层的逗号 / 闭括号为止。 */
function exprAfter(src: string, from: number): string {
  let depth = 0;
  let quote: string | null = null;
  let i = from;
  for (; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) { if (depth === 0) break; depth--; }
    else if (c === ',' && depth === 0) break;
  }
  return src.slice(from, i).replace(/\s+/g, ' ').trim();
}

function literalsIn(expr: string): string[] {
  return [...expr.matchAll(KEY)].map((m) => m[1]);
}

/** 表达式里有模板字符串(`user.${x}`)—— 键由运行时拼出来,扫描器读不出,归间接点。 */
function hasTemplate(expr: string): boolean {
  return expr.includes('`');
}

export function scanAuditActions(): AuditScan {
  const files = repoFiles(/^src\/.*\.(ts|tsx)$/).filter((f) => !DEFINITION_FILES.has(f));
  const keys = new Map<string, Set<string>>();
  const sites: AuditSite[] = [];
  const indirectSites: AuditSite[] = [];

  for (const f of files) {
    const src = stripComments(readFileSync(join(ROOT, f), 'utf8'));

    // ① 收成:任何 `action:` 属性里的带点字面量
    const propRe = /\baction\s*:\s*/g;
    let pm: RegExpExecArray | null;
    while ((pm = propRe.exec(src))) {
      const expr = exprAfter(src, pm.index + pm[0].length);
      if (hasTemplate(expr)) continue; // 模板不是字面量(`user.${x}`),归间接点
      for (const k of literalsIn(expr)) {
        if (!keys.has(k)) keys.set(k, new Set());
        keys.get(k)!.add(f);
      }
    }

    // ② 审计调用点
    SITE_FN.lastIndex = 0;
    let sm: RegExpExecArray | null;
    while ((sm = SITE_FN.exec(src))) {
      const open = sm.index + sm[0].length - 1;
      const body = parenBody(src, open);
      const am = /\baction\s*:\s*/.exec(body);
      const expr = am ? exprAfter(body, am.index + am[0].length) : NO_ACTION_PROP;
      const site: AuditSite = { file: f, line: lineOf(src, sm.index), fn: sm[1], expr };
      sites.push(site);
      // 「键全在字面量里」= 有字面量、没有模板。有字面量的三元(`c ? 'a.b' : 'c.d'`)算直接点;
      // 没有任何字面量 / 是模板 / 根本没有 `action:` 属性 → 间接点。
      if (expr === NO_ACTION_PROP || hasTemplate(expr) || literalsIn(expr).length === 0) indirectSites.push(site);
    }
  }
  return { keys, sites, indirectSites, filesScanned: files.length, files };
}

/** 读一个文件(不剥注释;用来验「键在文件里以字面量出现」)。 */
export function readSrc(file: string): string {
  return readFileSync(join(ROOT, file), 'utf8');
}
