// 共享测试库(betting_test)上的**批量删 / 批量改**必须圈定到自己的行 —— 判定口径。
//
// ── 为什么有这一份(2026-09-18,战役「六合彩结算吞吐」L-141)──────────────────
// `betting_test` 是多个会话、多个子代理同时在用的库。`scripts/e2e-backfill.ts` 与
// `scripts/e2e-dispatch.ts` 开头各有一行 `eventDispatch.deleteMany({})` —— 清的是**全库**
// 投递行。T03 子代理跑补漏 E2E 证伪时,正好撞上 T02 子代理在同一个库上压测,对方的投递行被清掉。
// 同一形态上一次是战役「三方游戏修复」L-138(别的会话重建了被删的行,证伪窗口被污染)。
// 按指挥官协议 §6 第 ③ 档,同一形态第二次出现必须升级成机器判据 —— 就是这一份。
//
// ── 判据 ──────────────────────────────────────────────────────────────────
// 扫 `scripts/e2e-*.ts` 与 `scripts/bench-*.ts`。凡是打在**带 tenantId 列的模型**上的
// `deleteMany` / `updateMany`,以及打在这些表上的裸 SQL `DELETE` / `UPDATE` / `TRUNCATE`:
//   · where 里有租户条件(`tenantId` 等值或 `in`)→ 过;
//   · where 里有按行收敛的键(`id` / `userId` / `eventId` …,等值或 `in`)→ 过;
//   · 否则必须在下方 `OWNED_MARKER_WRITES` 里登记:写明 where 里是哪段**本脚本独有的标记**
//     (自有前缀、自有假供应商名、自有交易号)把范围收到了自己的行上。
//
// ── 接受的口子(明写,别当它是全覆盖)─────────────────────────────────────
// ① 只看脚本自己写的删改。脚本调用的**库函数**里的全库扫描(批投递、补漏扫描)看不见 ——
//    那一类靠调用处把窗口 / 租户圈好(e2e-backfill 的 2001 年窗口 + 圈租户批投递是先例)。
// ② where 里 `OR: [{ id: x }, { status: 'pending' }]` 这种「一支按行、一支整表」会被判成已收敛;
//    源码守卫看不到运行时的值,这是它的天花板(与 tenantScopeGuard 同一个)。
// ③ where 是变量时只往上追一层 `const X = …`;追不到一律判未收敛,交给人看。
//
// ── 与 tenantScopeGuard 的关系(刻意两份)─────────────────────────────────
// 那一份扫 `src/`,问的是「玩家 / 运营会不会看到别家的数据」,放行面包括 tenantFilter / scope 变量;
// 这一份扫 `scripts/`,问的是「这个脚本会不会删改别的会话的数据」,只数删改、不数读。
// 两者共用的只有「哪些模型带 tenantId」这一条口径 —— 都从 schema 现读,不各抄一份。

/** 带 tenantId 列的模型:Prisma 访问名(首字母小写)→ 表名(本仓库无 @@map,表名 = 模型名)。 */
export function tenantModels(schema: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of schema.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    if (/^\s*tenantId\s/m.test(m[2])) out.set(m[1][0].toLowerCase() + m[1].slice(1), m[1]);
  }
  return out;
}

/** 按行收敛的键:等值查一个已知的具体行 / 具体用户 / 本脚本建的具体一批(`batchId`:站内信群发批次)。 */
const ROW_KEYS = ['id', 'userId', 'eventId', 'accountId', 'journalEntryId', 'batchId'];
const RANGE_OR_NEGATE = /\b(gt|gte|lt|lte|not|notIn|startsWith|endsWith|contains)\s*:/;

/** 去注释(只用于解析)。`//` 前面是冒号的不算(URL)。 */
export function stripComments(s: string): string {
  return s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

/** 从 `(` 起取到配对的 `)`。 */
function balancedFrom(src: string, i: number): string {
  let depth = 0;
  const start = i;
  for (; i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')') { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  return src.slice(start);
}

/** 对象字面量里某个键**每一次出现**的值表达式;简写属性返回键名本身。 */
function valuesOf(obj: string, key: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`[{,]\\s*${key}\\s*(:|[,}])`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(obj))) {
    if (m[1] !== ':') { out.push(key); continue; }
    let i = m.index + m[0].length;
    while (i < obj.length && /\s/.test(obj[i])) i++;
    let depth = 0;
    const start = i;
    for (; i < obj.length; i++) {
      const c = obj[i];
      if ('{(['.includes(c)) depth++;
      else if ('})]'.includes(c)) { if (depth === 0) break; depth--; }
      else if (c === ',' && depth === 0) break;
    }
    out.push(obj.slice(start, i).trim());
    re.lastIndex = i;
  }
  return out;
}

/** 值是「等值」或「`{ in: … }`」—— 不是范围、否定、前缀匹配。 */
function isPinned(v: string): boolean {
  const t = v.trim();
  if (!t) return false;
  if (!t.startsWith('{')) return true;
  return /^\{\s*in\s*:/.test(t) && !RANGE_OR_NEGATE.test(t);
}

export type Verdict = 'tenant' | 'row' | 'unscoped';

/** where 表达式(已去注释)是否收敛到了自己的行。 */
export function judgeWhere(where: string | null, src: string): Verdict {
  if (where === null) return 'unscoped';
  let w = where.trim();
  // 变量:往上追一层 const
  if (/^[A-Za-z_$][\w$]*$/.test(w)) {
    const d = src.match(new RegExp(`(?:const|let)\\s+${w}\\s*(?::[^=\\n]+)?=\\s*(\\{[\\s\\S]{0,600})`));
    if (!d) return 'unscoped';
    w = d[1];
  }
  if (!w.startsWith('{')) return 'unscoped';
  if (valuesOf(w, 'tenantId').some(isPinned)) return 'tenant';
  for (const k of ROW_KEYS) if (valuesOf(w, k).some(isPinned)) return 'row';
  return 'unscoped';
}

export interface Write {
  file: string;
  line: number;
  model: string;
  op: string;
  /** where 的原文(去注释、压空白);裸 SQL 为语句原文 */
  where: string;
  verdict: Verdict;
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Prisma 调用:`<任意接收者>.<模型>.deleteMany|updateMany(…)`。 */
export function prismaWrites(file: string, raw: string, models: Map<string, string>): Write[] {
  const src = stripComments(raw);
  const out: Write[] = [];
  for (const m of src.matchAll(/\.\s*([a-zA-Z]\w*)\s*\.\s*(deleteMany|updateMany)\s*\(/g)) {
    const [, model, op] = m;
    if (!models.has(model)) continue;
    const args = balancedFrom(src, m.index! + m[0].length - 1);
    const inner = args.slice(1, -1).trim();
    const where = inner.startsWith('{') ? (valuesOf(inner, 'where')[0] ?? null) : null;
    out.push({
      file, line: src.slice(0, m.index).split('\n').length, model, op,
      where: norm(where ?? inner), verdict: judgeWhere(where, src),
    });
  }
  return out;
}

/** 裸 SQL:`$executeRaw` / `$executeRawUnsafe` / `$queryRaw*` 的正文里的 DELETE / UPDATE / TRUNCATE。 */
export function rawWrites(file: string, raw: string, models: Map<string, string>): Write[] {
  const src = stripComments(raw);
  const tables = new Set(models.values());
  const out: Write[] = [];
  for (const m of src.matchAll(/\$(?:executeRaw|queryRaw)(?:Unsafe)?\s*([`(])/g)) {
    const at = m.index! + m[0].length - 1;
    let body: string;
    if (m[1] === '`') {
      const end = src.indexOf('`', at + 1);
      body = src.slice(at + 1, end < 0 ? undefined : end);
    } else body = balancedFrom(src, at);
    const line = src.slice(0, m.index).split('\n').length;
    for (const s of body.matchAll(/\b(DELETE\s+FROM|UPDATE|TRUNCATE(?:\s+TABLE)?)\s+"?(\w+)"?([\s\S]*?)(?=;|$)/gi)) {
      const table = s[2];
      if (!tables.has(table)) continue;
      const op = s[1].toUpperCase().split(/\s+/)[0];
      const whereTxt = (s[3].match(/\bWHERE\b([\s\S]*)/i) ?? [])[1] ?? '';
      let verdict: Verdict = 'unscoped';
      if (op !== 'TRUNCATE') {
        if (/"?tenantId"?\s*(=|IN\b)/i.test(whereTxt)) verdict = 'tenant';
        else if (new RegExp(`(^|[^\\w"])"?(${ROW_KEYS.join('|')})"?\\s*(=|IN\\b)`, 'i').test(whereTxt)) verdict = 'row';
      }
      out.push({ file, line, model: table, op, where: norm(s[0]), verdict });
    }
  }
  return out;
}

/**
 * **不带租户 / 行键、但由本脚本独有标记收敛**的删改登记。
 *
 * 出口是这张表,不是注释豁免(随手可加的白名单等于没有守卫)。每条要写清:
 * `fragment` = where 原文里那段标记(守卫逐字核对它仍在那条调用里),`why` = 为什么它只碰得到自己的行。
 * **新写的脚本优先加 `tenantId`,别往这里加** —— 这张表收的是装守卫时的存量。
 * 登记项**会自清洁**:对应的调用没了,守卫就红,提示删掉这一条。
 */
export const OWNED_MARKER_WRITES: ReadonlyArray<{ file: string; model: string; fragment: string; why: string }> = [
  { file: 'scripts/e2e-acquisition.ts', model: 'acquisitionTouch', fragment: "visitorId: { startsWith: 'e2e_' }",
    why: '匿名标识是本脚本自造的 e2e_shared_ / e2e_cap_ / e2e_old_;别的脚本的 visitorId 用 v / vb 开头,不会以 e2e_ 开头' },
  { file: 'scripts/e2e-acquisition.ts', model: 'acquisitionTouch', fragment: 'visitorId: v',
    why: 'v 是本用例当场生成的匿名标识,只属于这一段' },
  { file: 'scripts/e2e-admin-bulk-status.ts', model: 'auditLog', fragment: 'targetId: { in: mine }',
    why: 'mine 是本脚本自建的四个用户的 id,审计行按操作对象收敛' },
  { file: 'scripts/e2e-admin-bulk-status.ts', model: 'user', fragment: 'username: { startsWith: TAG }',
    why: "异常出口兜底清理:TAG = 'e2e-bulkstatus',本脚本独有的用户名前缀" },
  { file: 'scripts/e2e-cryptogame.ts', model: 'providerTransaction', fragment: "txRef: { in: ['CGB-ORPH', 'CGB-OK', 'CGB-LOST'] }",
    why: '交易号是本脚本自造的固定串(CGB-*),全仓只有本脚本用' },
  { file: 'scripts/e2e-cryptogame.ts', model: 'providerTransaction', fragment: "txRef: 'CGB-ORPH",
    why: '同上,孤儿注单用例自造的交易号(CGB-ORPH2/3/4)' },
  { file: 'scripts/e2e-provider-integration.ts', model: 'providerTransaction', fragment: "txRef: 'CGB-PI-ORPH'",
    why: '本脚本自造的交易号,全仓唯一' },
  { file: 'scripts/e2e-deposit-credit.ts', model: 'depositAddress', fragment: 'address: { in: [mine, foreign] }',
    why: 'mine / foreign 是按本脚本 TAG 派生的假地址' },
  { file: 'scripts/e2e-elitehubz-currency-gate.ts', model: 'tenantGame', fragment: 'gameCode: { in: [GAME_OK, GAME_NO] }',
    why: '两个游戏编码由本脚本自造的厂商名(E2ECGOK / E2ECGNO)派生,全仓唯一' },
  { file: 'scripts/e2e-rebate-venues.ts', model: 'providerTransaction', fragment: 'provider: PROVIDER',
    why: "PROVIDER = 'e2e-rv',本脚本自造的假供应商名,真实供应商不会叫这个" },
  { file: 'scripts/e2e-referral-daily.ts', model: 'providerTransaction', fragment: 'provider: PROVIDER',
    why: "PROVIDER = 'e2e-refday',本脚本自造的假供应商名" },
  { file: 'scripts/e2e-switch-off-no-backfill.ts', model: 'providerTransaction', fragment: 'provider: PROVIDER',
    why: "PROVIDER = 'e2e-switchoff',本脚本自造的假供应商名" },
  { file: 'scripts/e2e-venue-materialize.ts', model: 'gameCategory', fragment: "label: { startsWith: '物化E2E自建一级' }",
    why: '分类名前缀「物化E2E自建一级」由本脚本自造,全仓只有本脚本用' },
  { file: 'scripts/e2e-venue-materialize.ts', model: 'gameSubCategoryMember', fragment: 'gameCode: { startsWith: `${PROVIDER}:` }',
    why: "PROVIDER = 'e2e-matz',游戏编码前缀是本脚本自造的假供应商名" },
];

/** 一次写是不是被登记表覆盖了。 */
export function registeredFor(w: Write): (typeof OWNED_MARKER_WRITES)[number] | undefined {
  return OWNED_MARKER_WRITES.find((e) => e.file === w.file && e.model === w.model && w.where.includes(norm(e.fragment)));
}
