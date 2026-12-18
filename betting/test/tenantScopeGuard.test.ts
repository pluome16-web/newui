import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { repoFiles } from './scanFiles';
import { CROSS_TENANT_SWEEPS, matchingSweeps } from '../src/lib/crossTenantSweeps';

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');

/**
 * ── 多租户隔离的**常驻**守卫(2026-09-01 盘点 #5)────────────────────────────
 *
 * 隔离是本平台的铁律,踩过坑、做过专项审计 —— 而在这条守卫之前,
 * **`test/` 下没有任何常驻的租户作用域扫描器**。2026-08-26 那次是一次性脚本,跑完就没了。
 * 盘点当天逐条查过全仓,**一处串租户都没有**;装它不是为了修存量,
 * 是为了让第 N+1 处写漏时**有东西会响** —— 那一处的表现是运营在自己后台看到别家的玩家。
 *
 * 装在"今天是干净的"这一刻是最便宜的:零存量债要还。等有了违规再装,就得先修再装。
 *
 * ── 判据 ──────────────────────────────────────────────────────────────────
 * 带 `tenantId` 列的模型上的**集合型查询**(会返回多行的那些),
 * 参数或紧邻上文必须出现租户条件,**除非**登记在 `crossTenantSweeps.ts` 里。
 * 登记按 `anchor`(这句查询原文里的一段)**一句一条**地匹配:每句违规查询恰好命中一条登记,
 * 每条登记恰好命中一句查询(2026-09-18,PRD `2026-09-18-tenant-guard-id-in`)。
 *
 * ── 扫描面写死 `src/`,这是**取舍不是遗漏**(二审 S3)────────────────────────
 * `repoFiles` 收的是正则,扫多大由调用方定。按全仓扫会**当场红在 `scripts/e2e-*.ts` 上** ——
 * 那些脚本天生就在跨租户查询(要造对照租户、要验隔离)。
 * **红在正确代码上的守卫会被人关掉**(纪律 ②),那比不扫更糟。
 * 代价:`scripts/` 下的跨租户查询不受本条覆盖。理由是它们不对外服务。
 *
 * ── 还接受了什么(明写,别当它是全覆盖)──────────────────────────────────
 * ① **按行收敛的查询不判** —— 只认 where 里某个放行键(`id` / `userId` 这类)的**单个值等值**。
 *    那是另一类风险(拿到别人的 id 去查,IDOR),由「先查归属再决定」的写法管,
 *    与"整表捞"的串租户不是同一件事。本轮盘点逐条查过接口层,那一类是干净的。
 *    **`{ in: [...] }` 一组值不算**(2026-09-18 起,勘误见下方 `ROW_SCOPE_KEYS` 那段)。
 * ② **`where` 在上文拼好的算通过**(上文 25 行内出现 tenantId/scope)——
 *    源码守卫看不到运行时的值,这是它的天花板。口径类的正确性靠别处的行为断言。
 */

const OPS = ['findMany', 'findFirst', 'count', 'aggregate', 'groupBy', 'updateMany', 'deleteMany'];
/**
 * 按行/按用户收敛的候选键名。
 * `referredById` / `roleId` 是收紧 D-263 时**顺带**数出来的同类(纪律①「数同类」):
 * `src/app/api/account/profile/route.ts` 的 `{ referredById: dbUser.id }` 与
 * `src/app/api/admin/roles/[id]/route.ts` 的 `{ roleId: role.id }` 之前能过,靠的不是
 * "被认出是按行收敛",而是旧正则 `\bid\s*[:,}]` 拿 `dbUser.id` / `role.id` 这个**值**里的
 * "id}" 去撞,纯属正则没锚定"键名"位置的巧合(收紧后这个巧合消失,两处一度变成新 offender)。
 * 这两个键与 `userId` 同一种形状 —— 等值查一个**已解析出来的具体某一行的 id**,不是范围/否定,
 * 真按行收敛,所以补进候选键名单,不是留着旧巧合。
 */
const ROW_SCOPE_KEYS = ['id', 'userId', 'journalEntryId', 'notificationId', 'readerId', 'operatorId', 'referredById', 'roleId'];
/**
 * ⚠️ 勘误(2026-09-18,PRD `2026-09-18-tenant-guard-id-in`,推翻 D-263 的一半):
 * D-263(2026-09-15,战役「三方游戏修复」T05)把旧判据收紧成「只认等值与 `id: { in: […] }`」,
 * 范围 / 否定操作符(`gt` / `notIn` …)不再豁免 —— **这一半保留**。
 * 被推翻的是 `{ in: […] }` 那一半:一组 id 往往是调用方传进来的,完全可能跨租户,而守卫把它当成
 * 「只查特定几行」放过。盘点(`docs/inventory/audit-2026-09-18-prisma-id-in.md`)数出它放行了 19 句,
 * 当日逐条查过都安全;但下一句「拿一组外来 id 去查、忘了带租户」会零信号。裸 SQL 扫描器同一天
 * 因同一形态(六合彩结算 D-290 ③)收窄成「只认单个绑定值」,两条路现在同一口径。
 * 所以现在**只认单个值的等值**:值不以 `{` 开头(字面量 / 标识符 / 成员表达式 / 函数调用 / 简写属性)。
 * `{ equals: x }` 语义上也是等值,但全仓零使用,不为不存在的写法开口子。
 */

function tenantScopedModels(): Set<string> {
  const schema = read('prisma/schema.prisma');
  const out = new Set<string>();
  for (const m of schema.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    if (/^\s*tenantId\s/m.test(m[2])) out.add(m[1][0].toLowerCase() + m[1].slice(1));
  }
  return out;
}

/** 从调用点向后取平衡括号内的实参 —— 正则数不对括号,而 where 里嵌套很深。 */
function argsAt(src: string, i: number): string {
  let depth = 0;
  const start = i;
  for (; i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')') { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  return src.slice(start, start + 500);
}

/** 去掉行注释与块注释(只用于解析,不改源码)。 */
function stripComments(s: string): string {
  return s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^[^\n]*?\/\/[^\n]*$/gm, (l) => l.slice(0, l.indexOf('//')));
}

/**
 * 取对象字面量里某个键的**值表达式**(平衡括号/花括号/方括号)。
 * `null` = 这个键根本不存在;`'<shorthand>'` 情形返回键名本身(简写属性 `{ where, … }`)。
 */
function valueOf(args: string, key: string): string | null {
  const m = args.match(new RegExp(`[{,]\\s*${key}\\s*(:|[,}])`));
  if (!m) return null;
  if (m[1] !== ':') return key;                     // 简写属性:值在别处定义
  let i = m.index! + m[0].length;
  while (i < args.length && /\s/.test(args[i])) i++;
  let depth = 0;
  const start = i;
  for (; i < args.length; i++) {
    const c = args[i];
    if ('{(['.includes(c)) depth++;
    else if ('})]'.includes(c)) { if (depth === 0) break; depth--; }
    else if (c === ',' && depth === 0) break;
  }
  return args.slice(start, i).trim();
}

/**
 * `valueOf` 的**多次出现**版本 —— D-263 修复需要它:候选键可能在 where 里出现不止一次
 * (比如同一个 `id` 既出现在 `OR` 数组里的一支、又出现在另一处条件展开里),`valueOf` 只找
 * 第一次出现就返回,会漏看后面那次真正"按行收敛"的形状。这里从每次命中位置**之后**继续找,
 * 逐个把值表达式取出来。
 */
function allValuesOf(args: string, key: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`[{,]\\s*${key}\\s*(:|[,}])`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(args))) {
    if (m[1] !== ':') { out.push(key); continue; }        // 简写属性:值在别处定义
    let i = m.index! + m[0].length;
    while (i < args.length && /\s/.test(args[i])) i++;
    let depth = 0;
    const start = i;
    for (; i < args.length; i++) {
      const c = args[i];
      if ('{(['.includes(c)) depth++;
      else if ('})]'.includes(c)) { if (depth === 0) break; depth--; }
      else if (c === ',' && depth === 0) break;
    }
    out.push(args.slice(start, i).trim());
    re.lastIndex = i;                                      // 从这次值的末尾继续找下一次出现
  }
  return out;
}

/**
 * 按行/按用户收敛的判定:某个候选键(`id`/`userId`/…)的**某一次出现**是**单个值的等值**
 * (字面量 / 标识符 / 简写属性 / 函数调用……,不是对象字面量),就算"只查特定几行"。
 * 对象形态(`{ in }` / `{ gt }` / `{ notIn }` …)一律不算 —— 口径与勘误见 `ROW_SCOPE_KEYS` 下方那段。
 * **逐个出现地判**(见 `allValuesOf` 的注释)—— 用第一次出现的形状代表整个 where 会漏看后面出现的那一次。
 */
function isRowScoped(whereVal: string): boolean {
  for (const key of ROW_SCOPE_KEYS) {
    for (const v of allValuesOf(whereVal, key)) {
      if (!v.trim().startsWith('{')) return true;                   // 单个值的等值
    }
  }
  return false;
}

/**
 * 查询原文的规范形:剥注释、连续空白压成一个空格。登记的 `anchor` 就在它上面找 ——
 * 换行、缩进、注释的变动不该让登记失效,而查询本身的字改了必须失效。
 */
function normalizeCall(s: string): string {
  return stripComments(s).replace(/\s+/g, ' ').trim();
}

/**
 * 包住 `pos` 的**最内层有名字的函数**(函数声明 / `const X = … =>` / `const X = function` /
 * 对象或类的方法 / 属性箭头 `X: () =>`)。只做**定位**:出现在报错与登记的 `symbol` 里,让人找得到这句查询;
 * **不参与匹配**(匹配靠 `anchor`)。
 *
 * 为什么不再用「往上最近一行 `function X` / `const X = … =>`」(2026-09-18 勘误):那一行常常是
 * `const retryIds = …map((e) => e.id)` 这种**局部变量**,于是登记挂在局部变量名上(存量 63 条里 10 条),
 * 而且一条登记会静默盖住同段里的另一句查询。按语法树取才分得清「包住它的函数」与「它上面的一行」。
 * 当实参传进去的匿名回调(`$transaction(async (tx) => …)`)是透明的,继续往外找。
 * 同一套判定在 `rawSqlTenantGuard.test.ts` 的 `unitAt` 里也有一份(那边还要算调用链的
 * `climb` / 区间,这边只要名字);**两份的「什么算有名字的函数」必须一致**,改一边要回来看另一边。
 */
function enclosingFn(sf: ts.SourceFile, pos: number): string {
  const anc: ts.Node[] = [];
  let node: ts.Node = sf;
  for (;;) {
    const next: ts.Node | undefined = ts.forEachChild(node,
      (k) => (k.getStart(sf) <= pos && pos < k.getEnd() ? k : undefined));
    if (!next) break;
    anc.push(next);
    node = next;
  }
  let sawFn = false;
  for (let i = anc.length - 1; i >= 0; i--) {
    const n = anc[i];
    if (ts.isFunctionDeclaration(n) && n.name) return n.name.text;
    if (ts.isMethodDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n)) {
      return n.name.getText(sf);
    }
    if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) {
      const p = n.parent;
      if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text;
      if (ts.isPropertyAssignment(p)) return p.name.getText(sf);
      sawFn = true;
      continue;
    }
    // `export const GET = withAuth(async () => …)`:包了一层的顶层导出也算一个有名字的函数
    if (sawFn && ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)
      && ts.isSourceFile(n.parent.parent.parent)) return n.name.text;
  }
  return '(顶层)';
}

function sourceFileOf(f: string, text: string): ts.SourceFile {
  return ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true,
    f.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
}

/**
 * 这个表达式是不是**带租户作用域**的。
 *
 * 向下追最多 4 层。层数不是拍的:实撞过 `wdWhere → { ...depWhere } → depWhere →
 * { ...tenantFilter } → tenantFilter` 这样的三跳链(资金列表页),
 * 深度设 2 时它被报成未作用域 —— 而那是**完全正确**的代码。
 * 追不动的一律判成"未作用域"交给人看:源码守卫的天花板在这儿,宁可让人多看一眼。
 */
function isScoped(expr: string, src: string, depth: number): boolean {
  const e = expr.trim();
  if (!e) return false;
  if (/tenantId|tenantFilter|accountScope/.test(e)) return true;
  if (/\bscope\b/i.test(e)) return true;
  if (depth >= 4) return false;
  // 纯标识符(含成员表达式):名字本身可能是作用域标记,否则去找它的定义
  if (/^[A-Za-z_$][\w$.]*$/.test(e)) {
    if (/tenantFilter|accountScope|scope/i.test(e)) return true;
    const base = e.split('.').pop()!;
    const d = src.match(new RegExp(`(?:const|let|var)\\s+${base}\\s*(?::[^=\\n]+)?=\\s*([\\s\\S]{0,400})`));
    if (d) return isScoped(d[1], src, depth + 1);
    // **函数参数**:作用域由调用方给(形如 `listX(where: Prisma.XWhereInput)`,收的是 adminScope 的
    // tenantFilter)。这里判不了,也不该判 —— 责任在调用点,而调用点同样被本守卫扫着。
    // 明写这是**接受的口子**:参数在本文件内看不出来源,只能靠"调用点必须带作用域"接住。
    if (new RegExp(`^\\s*${base}\\s*:\\s*Prisma\\.`, 'm').test(src)) return true;
    return false;
  }
  // 展开:`{ ...someVar, … }` —— 被展开的那个可能已经带了租户条件
  for (const sp of e.matchAll(/\.\.\.\s*([A-Za-z_$][\w$]*)/g)) {
    if (isScoped(sp[1], src, depth + 1)) return true;
  }
  return false;
}

type Offender = { file: string; line: number; symbol: string; model: string; op: string; why: string; text: string };

/**
 * 认数据库连接的变量名。`Prisma` 是 2026-09-18 补的:`promoDryRun.ts` 用的是 `simulationPrisma`,
 * 旧写法只认小写 `prisma`,那 3 处查询从来不在扫描面里(当天都带租户,盘点 §2.3)。
 * 不加词边界是**有意的**:`this.prisma.` / `ctx.`(含 `tx.`)这类前缀照样要认。
 */
const CALL_RE = /(?:prisma|Prisma|tx|db|base)\s*\.\s*([a-zA-Z]\w*)\s*\.\s*(\w+)\s*\(/g;

let scanCache: ReturnType<typeof scanOnce> | null = null;
function scan() { return (scanCache ??= scanOnce()); }

function scanOnce() {
  const models = tenantScopedModels();
  const files = repoFiles(/^src\/.*\.tsx?$/);
  const offenders: Offender[] = [];
  const callsByFile = new Map<string, number>();
  let calls = 0;
  for (const f of files) {
    const src = read(f);
    let sf: ts.SourceFile | null = null;
    for (const m of src.matchAll(CALL_RE)) {
      const [full, model, op] = m;
      if (!OPS.includes(op) || !models.has(model)) continue;
      calls++;
      callsByFile.set(f, (callsByFile.get(f) ?? 0) + 1);
      // **先剥注释再解析** —— `{` 与 `where:` 之间常夹着解释性注释,
      // 不剥的话 `[{,]\s*where` 匹配不上,会把一堆**完全正确**的查询报成"没有 where"
      // (2026-09-01 装守卫时实撞:passwordReset / vipRewards 都是这么被误报的)。
      const rawArgs = argsAt(src, m.index! + full.length - 1);
      const args = stripComments(rawArgs);
      const line = src.slice(0, m.index!).split('\n').length;

      // ── 判定:取出 `where` 的**值表达式**,交给递归的 `isScoped` ────────────
      // 不用"附近 20 行出现过 tenantId"那种窗口判定 —— 那是假守卫:多数 lib 文件
      // 前后都会出现 tenantId,往任何文件插一处裸查询都能溜过去(2026-09-01 证伪当场发现)。
      //
      // `isScoped` 认四种形态,少认一种就会红在**正确**代码上,
      // 而红在正确代码上的守卫会被人关掉(纪律 ②),那比不扫更糟:
      //   ① `where: { tenantId, … }`          内联字面量
      //   ② `where: v` / `where: a.b` / `{ where, … }`  标识符(名字本身可能就是作用域标记)
      //   ③ `where: buildWhere(tenantId, …)`  函数调用
      //   ④ `where: { ...scopedVar, … }`      展开(要跟进被展开变量的定义)
      const whereVal = valueOf(args, 'where');
      if (whereVal !== null && isScoped(whereVal, src, 0)) continue;
      if (whereVal !== null && isRowScoped(whereVal)) continue; // 按行/按用户收敛,是另一类风险
      const why = whereVal === null
        ? '这个查询没有 where —— 它会捞整张表'
        : `where(${whereVal.replace(/\s+/g, ' ').slice(0, 60)})里没有租户条件`;

      sf ??= sourceFileOf(f, src);
      const text = normalizeCall(src.slice(m.index!, m.index! + full.length - 1) + rawArgs);
      offenders.push({ file: f, line, symbol: enclosingFn(sf, m.index!), model, op, why, text });
    }
  }
  return { offenders, calls, callsByFile, files: files.length, models: models.size };
}

const label = (o: Offender) => `${o.file}:${o.line} ${o.symbol}() ${o.model}.${o.op}`;

test('隔离红线:租户作用域模型的集合查询必须带租户条件(未登记的一律红)', () => {
  const { offenders, calls, callsByFile, files, models } = scan();
  // 前置断言:扫描面与判定面都别塌了(纪律 ②ᶻ′ —— 存量文件会把"扫描面塌了"完全掩盖)
  assert.ok(files > 400, `只扫到 ${files} 个 src 文件 —— 扫描面塌了`);
  assert.ok(models > 40, `只认出 ${models} 个带 tenantId 的模型 —— schema 解析塌了`);
  assert.ok(calls > 300, `只找到 ${calls} 处集合查询 —— 调用点识别塌了`);
  // 本批新加的文件必须在扫描面里(未 add 的新文件曾让四道守卫一起变瞎)
  assert.ok(repoFiles(/^src\/.*\.tsx?$/).includes('src/lib/crossTenantSweeps.ts'),
    '新加的登记表不在扫描面里 —— 这条守卫对新代码是瞎的');
  // 连接变量名不叫 `prisma` 的查询也要被认出来(2026-09-18:`simulationPrisma` 那 3 处曾整个不在扫描面里)
  assert.ok((callsByFile.get('src/lib/promoDryRun.ts') ?? 0) >= 3,
    'promoDryRun.ts 的 simulationPrisma 查询没被认出来 —— 调用点正则又只认小写 prisma 了');

  const unregistered: string[] = [];
  const ambiguous: string[] = [];
  for (const o of offenders) {
    const hits = matchingSweeps(o.file, o.model, o.symbol, o.text);
    if (hits.length === 0) unregistered.push(`${label(o)} — ${o.why}`);
    else if (hits.length > 1) ambiguous.push(`${label(o)} — 同时命中 ${hits.length} 条登记:${hits.map((h) => h.anchor).join(' | ')}`);
  }
  assert.deepEqual(unregistered, [],
    '这些集合查询没有租户条件,也没登记为跨租户全局任务 —— 要么补租户条件,'
    + '要么进 src/lib/crossTenantSweeps.ts,写清为什么它可以跨租户,并用 anchor 钉到这一句');
  assert.deepEqual(ambiguous, [],
    '这些查询同时命中多条登记 —— 把 anchor 写得更具体,让每句查询恰好对应一条登记');
});

test('登记表一句一条:每条登记恰好钉住一句跨租户查询,且 symbol 是那句查询所在的函数', () => {
  const { offenders } = scan();
  assert.ok(CROSS_TENANT_SWEEPS.length >= 80, `登记表只有 ${CROSS_TENANT_SWEEPS.length} 条 —— 是不是被清空了`);
  const problems: string[] = [];
  for (const s of CROSS_TENANT_SWEEPS) {
    const id = `${s.file} / ${s.symbol} / ${s.model} / anchor「${s.anchor}」`;
    if (!existsSync(join(ROOT, s.file))) { problems.push(`${id}:文件不存在`); continue; }
    if (s.reason.trim().length < 12) problems.push(`${id}:理由太短 —— 写不出理由就不该登记`);
    if (s.anchor.trim().length < 10) problems.push(`${id}:anchor 太短 —— 短到能同时命中好几句,等于没钉`);
    const hit = offenders.filter((o) => matchingSweeps(o.file, o.model, o.symbol, o.text).includes(s));
    if (hit.length === 1) continue;
    if (hit.length > 1) { problems.push(`${id}:anchor 命中 ${hit.length} 处(${hit.map((o) => o.line).join('、')} 行)—— 一条登记只许豁免一句`); continue; }
    // 0 处:先看是不是 symbol 写错了(原文对得上、函数对不上),报错才说得出根因
    const byText = offenders.filter((o) => o.file === s.file && o.model === s.model
      && o.text.includes(s.anchor.replace(/\s+/g, ' ').trim()));
    if (byText.length > 0) {
      problems.push(`${id}:symbol 不是这句查询所在的函数(实际在 ${byText.map((o) => `${o.symbol},第 ${o.line} 行`).join(' / ')})`);
    } else {
      // 查询改了 / 删了 / 已经补上租户条件 —— 登记留着的话,下一个人会以为那里仍在跨租户查,
      // 而白名单在无声扩大(原「死条目」那条并进这里)
      problems.push(`${id}:anchor 命中 0 处 —— 那句查询已改、已删或已不跨租户,请更新或移除这条登记`);
    }
  }
  assert.deepEqual(problems, []);
});

test('按行收敛的口径:只认单个值的等值,一组值与范围 / 否定都不算', () => {
  // 直接喂字符串 —— 口径类的守卫必须能真跑(纪律 ②ˣ),不能只 grep 自己的源码
  assert.equal(isRowScoped('{ id: x }'), true, '单个值的等值是按行收敛');
  assert.equal(isRowScoped('{ userId, day }'), true, '简写属性也是单个值');
  assert.equal(isRowScoped('{ id: row.id, status: "OPEN" }'), true);
  assert.equal(isRowScoped('{ id: { in: ids } }'), false, '一组 id 不算按行收敛(2026-09-18 推翻 D-263 的 in 那半句)');
  assert.equal(isRowScoped('{ userId: { in: xs }, type: "BET" }'), false, '8 个放行键一视同仁');
  assert.equal(isRowScoped('{ id: { gt: cursor } }'), false, '范围不算(D-263 保留的那一半)');
  assert.equal(isRowScoped('{ id: { notIn: done } }'), false, '否定不算');
  assert.equal(isRowScoped('{ type: "BET" }'), false, '没有放行键');
});

test('定位:symbol 取包住查询的最内层有名字的函数,不取它上面那一行的局部变量', () => {
  const code = [
    'export async function outer(ids: string[]) {',
    '  const picked = ids.map((x) => x);',
    '  await prisma.$transaction(async (tx) => { await tx.user.findMany({ where: { id: { in: picked } } }); });',
    '}',
    'const JOBS = [{ key: "a", async run(now: Date) { await prisma.user.findMany({}); } }];',
    'export const GET = withAuth(async () => prisma.user.count({}));',
    'const helper = (): Promise<{ a: number }> => prisma.user.findMany({});',
  ].join('\n');
  const sf = sourceFileOf('x.ts', code);
  const at = (needle: string, nth = 0) => {
    let i = -1;
    for (let k = 0; k <= nth; k++) i = code.indexOf(needle, i + 1);
    assert.ok(i >= 0, `自测夹具里找不到 ${needle}`);
    return enclosingFn(sf, i);
  };
  assert.equal(at('tx.user.findMany'), 'outer', '匿名回调透明,不能取成上一行的 picked');
  assert.equal(at('prisma.user.findMany', 0), 'run', '对象方法');
  assert.equal(at('prisma.user.count'), 'GET', '包了一层的顶层导出');
  assert.equal(at('prisma.user.findMany', 1), 'helper', '返回类型里带花括号的箭头函数');
});
