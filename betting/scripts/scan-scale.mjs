#!/usr/bin/env node
/**
 * A 类「规模假设」形状扫描器(战役 2026-09-07 · T01)
 *
 * 形态册 `docs/inventory/audit-2026-09-07-问题分类(历史回顾).md` A 类三个子形状:
 *   A1 硬截断      `take: 常数`(尤其背后还给了翻页器的)
 *   A2 全租户进内存 一次 findMany/groupBy 拉整租户再在内存聚合(无 take / cursor)
 *   A3 循环内查询   循环体 / .map / .forEach 里 await prisma
 *
 * ── 为什么不用 grep(这是本扫描器存在的全部理由)────────────────────────────
 * 指挥官基线用的是行级 grep,两个子形状的数都不可信:
 *   · A1 的 37 条里有 6 条是**注释**(讲历史缺陷的说明文字,以及已修复留下的痕迹);
 *   · A3 的「112 嫌疑」是**按行窗口**近似的 —— 同一份代码,窗口 3 行数出 110、
 *     5 行 138、10 行 195、15 行 244。数字随窗口大小走,不随代码走。
 * 所以本扫描器做两件 grep 做不到的事:① 剥掉注释与字符串字面量(保留行号)
 * ② A3 用真实的括号配对求出循环体范围,不用行窗口。
 *
 * ── 前置断言(本项目 J 类 18 个「守卫空转」实例换来的规矩)──────────────────
 * 每条规则都必须先在**内嵌夹具**上证明自己能分辨:正样本必须命中、负样本必须不命中。
 * 只断言「能命中」是不够的 —— 一条恒真的规则也能命中。两个方向都过了才去扫全仓。
 * 另有一层**真锚点**断言:规则必须在仓库里已知的那处实例上命中(拿掉它,规则就该失败)。
 *
 * 用法:
 *   node scripts/scan-scale.mjs              # 全仓扫,输出 文件:行:子类:片段
 *   node scripts/scan-scale.mjs --preflight  # 只跑前置断言
 *   node scripts/scan-scale.mjs --summary    # 只出计数
 *   node scripts/scan-scale.mjs --rule A1    # 只跑一条规则
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const SCAN_DIR = join(ROOT, 'src');

// ── 词法:剥掉注释与字符串,保留行号与所有换行 ───────────────────────────────
// 注释里出现的 `take: 100`(讲历史缺陷 / 解释已修复)不是代码,不该进命中集。
// 字符串里出现的同样不是。做法是把它们整段换成空格,行号因此逐字保持不变。
export function stripCommentsAndStrings(src) {
  const out = new Array(src.length);
  let i = 0;
  const N = src.length;
  // tplStack:模板字符串里 ${...} 可以再嵌模板,要用栈记住每层的括号深度
  const tplStack = [];
  let prevSignificant = ''; // 上一个非空白有效字符,用来判斷 `/` 是除号还是正则起始
  while (i < N) {
    const c = src[i];
    const c2 = src[i + 1];
    if (c === '/' && c2 === '/') {
      while (i < N && src[i] !== '\n') { out[i] = ' '; i++; }
      continue;
    }
    if (c === '/' && c2 === '*') {
      out[i] = ' '; out[i + 1] = ' '; i += 2;
      while (i < N && !(src[i] === '*' && src[i + 1] === '/')) { out[i] = src[i] === '\n' ? '\n' : ' '; i++; }
      if (i < N) { out[i] = ' '; out[i + 1] = ' '; i += 2; }
      continue;
    }
    if (c === '"' || c === "'") {
      out[i] = ' '; i++;
      while (i < N && src[i] !== c) {
        if (src[i] === '\\') { out[i] = ' '; out[i + 1] = src[i + 1] === '\n' ? '\n' : ' '; i += 2; continue; }
        out[i] = src[i] === '\n' ? '\n' : ' '; i++;
      }
      if (i < N) { out[i] = ' '; i++; }
      prevSignificant = 'x';
      continue;
    }
    if (c === '`') {
      out[i] = ' '; i++;
      tplStack.push(0);
      while (i < N && tplStack.length) {
        if (src[i] === '\\') { out[i] = ' '; out[i + 1] = src[i + 1] === '\n' ? '\n' : ' '; i += 2; continue; }
        if (src[i] === '$' && src[i + 1] === '{') {
          // 进入插值:里面是真代码,原样保留,直到配对的 }
          out[i] = ' '; out[i + 1] = ' '; i += 2;
          let depth = 1;
          while (i < N && depth > 0) {
            if (src[i] === '{') depth++;
            else if (src[i] === '}') { depth--; if (depth === 0) { out[i] = ' '; i++; break; } }
            else if (src[i] === '`') { /* 嵌套模板:粗略跳过 */ out[i] = ' '; i++; let d2 = 0;
              while (i < N) { if (src[i] === '\\') { out[i]=' '; out[i+1]=' '; i+=2; continue; }
                if (src[i] === '`' && d2 === 0) { out[i]=' '; i++; break; }
                out[i] = src[i] === '\n' ? '\n' : ' '; i++; }
              continue; }
            out[i] = src[i]; i++;
          }
          continue;
        }
        if (src[i] === '`') { out[i] = ' '; i++; tplStack.pop(); break; }
        out[i] = src[i] === '\n' ? '\n' : ' '; i++;
      }
      prevSignificant = 'x';
      continue;
    }
    out[i] = c;
    if (!/\s/.test(c)) prevSignificant = c;
    i++;
  }
  return out.join('');
}

const lineOf = (src, idx) => src.slice(0, idx).split('\n').length;
const rawLine = (raw, n) => (raw.split('\n')[n - 1] ?? '').trim().slice(0, 160);

// ── 规则 A1:硬截断 ─────────────────────────────────────────────────────────
export function ruleA1(code, raw, file) {
  const hits = [];
  // **命名常量也是截断**(2026-09-11,返佣盘点 #6 附带查出)。此前本规则只认数字字面量,
  // 写成 `take: LIST_LIMIT` 的截断对它完全不可见 —— 当日全仓 25 处这种写法,
  // 其中返佣三处(后台 200 条、玩家两处 50 条)正是盘点查出的「能力消失」,却不在登记表里。
  // 值从**同文件**的 `const NAME = 数字;` 取;取不到(从别的文件引进来的)记 -1,仍然算命中 ——
  // 宁可让人登记一条「值不详」,也不让它从扫描面里消失。
  const consts = new Map();
  for (const c of code.matchAll(/\bconst\s+([A-Z][A-Z0-9_]*)\s*=\s*([\d_]+)\s*;/g)) consts.set(c[1], Number(c[2].replace(/_/g, '')));
  // 只认**裸值**:`take: PAGE + 1` 是「多取一行判断还有没有下一页」,不是截断;表达式不在本规则里。
  const re = /\btake\s*:\s*(\d+\b|[A-Z][A-Z0-9_]*\b)(?!\s*[-+*/.(])/g;
  let m;
  while ((m = re.exec(code))) {
    // 游标分批不是截断:`take: 500` + `cursor:` 是「每批 500 条,一直翻到尽头」,
    // 玩家/运营一条都没少。把它算进硬截断会让守卫红在**正确的写法**上,
    // 而红在正确代码上的守卫早晚会被人关掉(本项目 08-27 打包面守卫的原话)。
    // 判据:同一个参数对象里出现 cursor: → 放行。
    const enclosing = enclosingObject(code, m.index);
    if (enclosing && /\bcursor\s*:/.test(enclosing)) continue;
    // `take: 1` 不是截断,是「只要一行」—— 与 findFirst 等价(常见写法:按时间倒序取最近那一条)。
    // 它背后没有"第 2 条被吃掉了"这回事,所以不该逼人写进豁免表:
    // 豁免表里塞满正常写法之后,没人会再逐条读它,而那正是登记表失效的方式。
    // 2026-09-09(T04 装常驻守卫时补)。**本仓当时 `take: 1` 命中数为 0,所以计数不变**,
    // 冻结基线块的 A1=28 不受影响。
    const value = /^\d+$/.test(m[1]) ? Number(m[1]) : (consts.get(m[1]) ?? -1);
    if (value === 1) continue;
    const n = lineOf(code, m.index);
    hits.push({ file, line: n, sub: 'A1', value, snippet: rawLine(raw, n) });
  }
  return hits;
}

// 从 idx 往外找最近的一层 { ... },返回其内容
function enclosingObject(code, idx) {
  let depth = 0;
  for (let i = idx; i >= 0; i--) {
    if (code[i] === '}') depth++;
    else if (code[i] === '{') { if (depth === 0) { const br = matchBracket(code, i, '{', '}'); return br ? code.slice(br.start + 1, br.end) : null; } depth--; }
  }
  return null;
}


// ── 模型增长类别 ────────────────────────────────────────────────────────────
// A2 的形状只在「行数会随租户长大」的表上才是缺陷。配置表(运营手工建的那几十行)
// 一次性拉进内存完全正常。所以按增长维度分四档,**未登记的模型一律按 unbounded 处理**
// —— 新加的表默认被扫到,而不是默认逃掉(漏登记的代价必须是误报,不能是漏报)。
const GROWTH = {
  // player:每玩家至少一行,或每次玩家动作一行 —— 10 万日活下最危险的一档
  account: 'player', analyticsEvent: 'player', bonusGrant: 'player', checkinClaim: 'player',
  depositAddress: 'player', depositOrder: 'player', gameRound: 'player', loginEvent: 'player',
  lotteryBet: 'player', passwordResetToken: 'player', profileSnapshot: 'player', profileSummary: 'player',
  promoProgress: 'player', promoProgressEntry: 'player', providerBetOrder: 'player',
  providerGameToken: 'player', providerTransaction: 'player', rebateAccrualLog: 'player',
  rebateSettlement: 'player', referralMilestoneAward: 'player', rewardGrant: 'player',
  riskFlag: 'player', session: 'player', transaction: 'player', twoFactorRecoveryCode: 'player',
  userDayStat: 'player', vipReward: 'player', wagerEntry: 'player', withdrawalAddress: 'player',
  user: 'player', referralEarning: 'player', emailVerifyToken: 'player', notificationRead: 'player',
  // activity:随时间/流水增长,不挂在某个玩家上
  journalEntry: 'activity', posting: 'activity', auditLog: 'activity', lotteryDraw: 'activity',
  sweepRecord: 'activity', notification: 'activity', notificationBatch: 'activity',
  acquisitionTouch: 'activity', providerDailyStatement: 'activity', providerSettlement: 'activity',
  settlementBatch: 'activity', settlementLine: 'activity', eventDispatch: 'activity',
  outboxEvent: 'activity', centralEvent: 'activity', centralRecon: 'activity',
  centralAlert: 'activity', centralSnapshotRow: 'activity', llmTrace: 'activity',
  llmUsage: 'activity', llmUsageMonth: 'activity', rateWindow: 'activity',
  captchaChallenge: 'activity', providerNonce: 'activity', approvalRequest: 'activity',
  geoIpRange: 'activity', operatorSession: 'activity', announcement: 'activity',
  // catalog:随游戏目录增长(实测三方目录 3352 款,已经是「千行级」)
  tenantGame: 'catalog', providerGame: 'catalog', gameSubCategoryMember: 'catalog',
  gameImage: 'catalog', gameCatalogImage: 'catalog', gameCatalogCategory: 'catalog',
  rebateVenueGame: 'catalog', gameVendorOverride: 'catalog', chainToken: 'catalog',
  // config:运营手工建的,几十行封顶 —— 全量载入是正常写法
  tenant: 'config', adminRole: 'config', operator: 'config', banner: 'config',
  campaign: 'config', promoRule: 'config', gameCategory: 'config', gameSubCategory: 'config',
  rebateVenue: 'config', lotteryConfig: 'config', tenantDomain: 'config',
  tenantCategoryOverride: 'config', rewardBudget: 'config', chainCursor: 'config',
  chainScanStatus: 'config', systemState: 'config', instanceState: 'config',
  providerIntegration: 'config', providerVendor: 'config', centralInstance: 'config',
  centralLicense: 'config', addressIndexCounter: 'config', seedState: 'config',
  promoCantDo: 'config',
};
export const growthOf = (model) => GROWTH[model] ?? 'unbounded?';

// ── 规则 A2:全租户进内存 ────────────────────────────────────────────────────
// 形状 = 一次集合型查询,where 里带 tenantId(所以它按租户圈了一整个租户),
// 而参数对象里既没有 take 也没有 cursor —— 返回行数随租户长大,全部进内存。
// 只判 findMany / groupBy(会返回**行集合**的)。aggregate / count 返回的是标量,不进内存。
export function ruleA2(code, raw, file) {
  const hits = [];
  const re = /(?:prisma|tx|db)\s*\.\s*(\w+)\s*\.(findMany|groupBy)\s*\(/g;
  let m;
  while ((m = re.exec(code))) {
    const open = code.indexOf('(', m.index + m[0].length - 1);
    const arg = matchBracket(code, open, '(', ')');
    if (!arg) continue;
    const body = code.slice(arg.start + 1, arg.end);
    if (/\btake\s*:/.test(body) || /\bcursor\s*:/.test(body)) continue;
    // 「按行收敛」只看 where 子句 —— select/orderBy 里出现 id 是常态,不代表这条查询收敛到了一行。
    // ⚠️ 这里**不再要求 where 里出现 tenantId**。第一版要求了,后果是漏报:where 用变量传进来时
    //(`groupBy({ by: ['userId'], where, ... })`,本仓大量这么写)正则看不见租户条件,
    // 于是 `netLossByUser` 三条全租户聚合里有两条被静默跳过 —— 而它正是 product-goals 点名的那处。
    // 漏报比误报贵得多:误报会在分诊时被人看到,漏报不会。跨租户全局任务同样是规模问题
    //(隔离由 crossTenantSweeps 登记表另管),所以也不该在这里被排除。
    const whereClause = clauseOf(body, 'where');
    if (whereClause && /\b(id|userId)\s*:\s*(?!\{)/.test(whereClause) && !/\bin\s*:/.test(whereClause)) continue;
    const n = lineOf(code, m.index);
    const growth = growthOf(m[1]);
    hits.push({ file, line: n, sub: 'A2', model: m[1], growth, method: m[2], snippet: rawLine(raw, n) });
  }
  return hits;
}

// ── 规则 A3:循环内查询 ──────────────────────────────────────────────────────
// 用真实括号配对求循环体范围,不用行窗口。
export function ruleA3(code, raw, file) {
  const bodies = [];
  // for (...) / while (...)
  const kw = /\b(for|while)\s*(await\s*)?\(/g;
  let m;
  while ((m = kw.exec(code))) {
    const open = code.indexOf('(', m.index);
    const paren = matchBracket(code, open, '(', ')');
    if (!paren) continue;
    let j = paren.end + 1;
    while (j < code.length && /\s/.test(code[j])) j++;
    const header = raw.split('\n')[lineOf(code, m.index) - 1]?.trim().slice(0, 110) ?? '';
    if (code[j] === '{') {
      const br = matchBracket(code, j, '{', '}');
      if (br) bodies.push({ start: br.start, end: br.end, kind: m[1], header });
    } else {
      const semi = code.indexOf(';', j);
      if (semi > -1) bodies.push({ start: j, end: semi, kind: m[1], header });
    }
  }
  // .map(async / .forEach(async / .flatMap(async  —— 只认异步回调,同步回调里不可能 await
  const cb = /\.(map|forEach|flatMap)\s*\(\s*async\b/g;
  while ((m = cb.exec(code))) {
    const open = code.indexOf('(', m.index);
    const paren = matchBracket(code, open, '(', ')');
    if (paren) bodies.push({ start: paren.start, end: paren.end, kind: `.${m[1]}(async`, header: raw.split('\n')[lineOf(code, m.index) - 1]?.trim().slice(0, 110) ?? '' });
  }

  const hits = [];
  const q = /\bawait\s+(prisma|tx|db)\s*[.$]/g;
  while ((m = q.exec(code))) {
    const idx = m.index;
    const inside = bodies.filter((b) => idx > b.start && idx < b.end && !boundedLoop(b.header));
    if (!inside.length) continue;
    // 取最内层那个循环报告
    const innermost = inside.sort((a, b) => (b.end - b.start) - (a.end - a.start)).pop();
    const n = lineOf(code, idx);
    hits.push({ file, line: n, sub: 'A3', kind: innermost.kind, header: innermost.header, snippet: rawLine(raw, n) });
  }
  return hits;
}

// 取参数对象里某个键的值(对象字面量),用于只在 where 子句里判「按行收敛」
function clauseOf(body, key) {
  const m = new RegExp(`\\b${key}\\s*:\\s*\\{`).exec(body);
  if (!m) return null;
  const open = body.indexOf('{', m.index);
  const br = matchBracket(body, open, '{', '}');
  return br ? body.slice(br.start + 1, br.end) : null;
}

// 「循环次数由代码写死」的循环不是 N+1 —— 它的轮数不随租户/玩家长大。
// ⚠️ 这条排除比看上去重要:游标分批(`for (;;)` 拉一批处理一批,直到拉空)恰恰是
// A2「全租户进内存」的**正确修法**。不排除的话,本扫描器会把修好的代码报成缺陷,
// 而「红在正确代码上的守卫早晚被人关掉」是本项目 08-27 已经付过学费的判据。
function boundedLoop(header = '') {
  // 游标/分批排空循环:for (;;) —— 出口是「拉不到了就 break」
  if (/for\s*\(\s*;\s*;\s*\)/.test(header)) return true;
  // 计数循环,上界是字面量或全大写常量或 maxBatches 这类批次上限
  if (/for\s*\([^;]*;\s*\w+\s*<=?\s*([0-9_]+|[A-Z][A-Z0-9_]{2,}|maxBatches|levelCount|levels\.length)\b/.test(header)) return true;
  // 分块推进:i += 1000 / i += 500
  if (/for\s*\([^;]*;[^;]*;\s*\w+\s*\+=\s*[0-9_]+\s*\)/.test(header)) return true;
  // 遍历全大写常量数组(变量名可以是解构 `const [a, b]` / `const { x }`)
  const binding = String.raw`(?:\w+|\[[^\]]*\]|\{[^}]*\})`;
  if (new RegExp(String.raw`for\s*\(\s*const\s+${binding}\s+of\s+[A-Z][A-Z0-9_]{2,}\b`).test(header)) return true;
  // 遍历**就地写死的**字面量数组 —— 轮数是代码里数得出来的
  if (new RegExp(String.raw`for\s*\(\s*const\s+${binding}\s+of\s+\[`).test(header)) return true;
  return false;
}

function matchBracket(s, openIdx, o, c) {
  if (s[openIdx] !== o) return null;
  let depth = 0;
  for (let i = openIdx; i < s.length; i++) {
    if (s[i] === o) depth++;
    else if (s[i] === c) { depth--; if (depth === 0) return { start: openIdx, end: i }; }
  }
  return null;
}

// ── 前置断言 ────────────────────────────────────────────────────────────────
// 两个方向都要过:正样本命中(证明规则会响)+ 负样本不命中(证明它不是恒真的)。
const FIXTURES = {
  A1: {
    positive: `const rows = await prisma.auditLog.findMany({ where: { tenantId }, take: 200 });`,
    negative: `const rows = await prisma.auditLog.findMany({ where: { tenantId }, skip, take: pageSize });`,
    negativeCursor: `const b = await prisma.user.findMany({ where: { tenantId }, orderBy: { id: 'asc' }, take: 500, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });`,
    negativeSingle: `const last = await prisma.loginEvent.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 1 });`,
  },
  A2: {
    positive: `const all = await prisma.user.findMany({ where: { tenantId }, select: { id: true } });`,
    negative: `const page = await prisma.user.findMany({ where: { tenantId }, take: 20, skip: 40 });`,
  },
  A3: {
    positive: `for (const u of users) { const a = await prisma.account.findFirst({ where: { userId: u.id } }); }`,
    negative: `const accts = await prisma.account.findMany({ where: { userId: { in: users.map((u) => u.id) } } });`,
    negativeCursor: `for (;;) { const batch = await prisma.user.findMany({ take: 500, cursor }); if (!batch.length) break; }`,
  },
};

// 真锚点:仓库里已知的**具体那一处**实例。拿掉它,对应规则必须失败(判据 #2)。
//
// ⚠️ 锚点必须精确到「这一处」,不能只写文件名 —— 写文件名的话,同一文件里**另一处**命中
// 就能让检查通过,而它证明的是另一件事。本表第一版正是文件级的:证伪时把 vipRewards 里
// 点名的那处循环内查询拆掉,检查照样绿(该文件另有 3 处游标分批的命中顶着)。
// 这就是本项目 J 类「守卫与被验对象同源 / 断言恒真」的同一个形状,栽在自己的锚点表上。
// 所以每条锚点都带 `match`:命中的那一行必须**匹配这个正则**才算数。
const REAL_ANCHORS = {
  A1: [
    { file: 'src/lib/adminAuditList.ts', match: /take: 200/, why: '审计日志「动作」下拉 take: 200' },
    { file: 'src/app/api/admin/sweep/overview/route.ts', match: /take: 20\b/, why: '归集总览未确认差异清单 take: 20' },
  ],
  A2: [
    { file: 'src/lib/cashback.ts', match: /gameRound\.groupBy/, why: 'netLossByUser 全租户三表 groupBy(product-goals 已点名)' },
  ],
  A3: [
    { file: 'src/lib/analyticsArchive.ts', match: /userDayStat\.upsert/, why: '归档逐行 upsert(形态册 A3 记载的 08-02 批 4 实例)' },
    { file: 'src/lib/bonus.ts', match: /wagerEntry\.update\b/, why: '流水逐行 update' },
  ],
};

const RULES = { A1: ruleA1, A2: ruleA2, A3: ruleA3 };

function preflight(only) {
  const problems = [];
  for (const [name, fn] of Object.entries(RULES)) {
    if (only && only !== name) continue;
    const f = FIXTURES[name];
    const pos = fn(stripCommentsAndStrings(f.positive), f.positive, 'fixture');
    const neg = fn(stripCommentsAndStrings(f.negative), f.negative, 'fixture');
    if (pos.length === 0) problems.push(`${name}: 正样本没命中 —— 规则不会响,等于没装`);
    if (neg.length > 0) problems.push(`${name}: 负样本命中了 —— 规则恒真,等于没装`);
    // 其余负样本(`negativeCursor` / `negativeSingle` / 将来新加的)一律按前缀取,
    // **不逐个 if** —— 逐个写的形态是加了新样本却忘了加对应的 if,而那时前置断言
    // 少验一条却仍然全绿(纪律 ②⁷:一条断言盖多个落点,少一个照样绿)。
    for (const key of Object.keys(f)) {
      if (!key.startsWith('negative') || key === 'negative') continue;
      const extra = fn(stripCommentsAndStrings(f[key]), f[key], 'fixture');
      if (extra.length > 0) problems.push(`${name}: 合法写法被当成缺陷(${key})—— 会红在正确写法上`);
    }
    // 注释与字符串必须被剥掉(A1 的 6 条误报就是这么来的)
    if (name === 'A1') {
      const commented = `// 原来这里写的是 take: 50,已改成服务端分页\nconst s = 'take: 99';`;
      if (fn(stripCommentsAndStrings(commented), commented, 'fixture').length > 0) {
        problems.push('A1: 注释/字符串里的 take 仍被计入 —— 剥离器失效');
      }
    }
  }
  return problems;
}

function anchorCheck(all, only) {
  const problems = [];
  for (const [name, anchors] of Object.entries(REAL_ANCHORS)) {
    if (only && only !== name) continue;
    for (const a of anchors) {
      if (!all.some((h) => h.sub === name && h.file === a.file && a.match.test(h.snippet))) {
        problems.push(`${name}: 真锚点丢失 —— ${a.file}(${a.why})。要么实例被修了(去更新本表),要么规则坏了`);
      }
    }
  }
  return problems;
}

function walk(dir, acc = []) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, acc);
    else if (/\.tsx?$/.test(e)) acc.push(p);
  }
  return acc;
}

function main() {
  const args = process.argv.slice(2);
  const only = args.includes('--rule') ? args[args.indexOf('--rule') + 1] : null;
  const pf = preflight(only);

  if (args.includes('--preflight')) {
    if (pf.length) { console.error('前置断言失败:\n' + pf.map((p) => '  ✗ ' + p).join('\n')); process.exit(1); }
    console.log('前置断言全部通过(每条规则:正样本命中 + 负样本不命中)');
  }
  if (pf.length) { console.error('前置断言失败,拒绝扫描:\n' + pf.map((p) => '  ✗ ' + p).join('\n')); process.exit(1); }
  if (args.includes('--preflight')) return;

  const files = walk(SCAN_DIR);
  if (files.length < 200) { console.error(`扫描面塌了:只找到 ${files.length} 个文件,预期 >200`); process.exit(1); }

  const all = [];
  for (const f of files) {
    const raw = readFileSync(f, 'utf8');
    const code = stripCommentsAndStrings(raw);
    const rel = relative(ROOT, f);
    for (const [name, fn] of Object.entries(RULES)) {
      if (only && only !== name) continue;
      all.push(...fn(code, raw, rel));
    }
  }
  all.sort((a, b) => a.sub.localeCompare(b.sub) || a.file.localeCompare(b.file) || a.line - b.line);

  const anchorProblems = anchorCheck(all, only);

  if (!args.includes('--summary')) {
    for (const h of all) {
      const tag = h.sub === 'A2' ? `A2/${h.growth}/${h.model}` : h.sub === 'A3' ? `A3/${h.kind}/${(h.header||'').replace(/:/g,'\uFF1A')}` : `A1/${h.value}`;
      console.log(`${h.file}:${h.line}:${tag}:${h.snippet}`);
    }
  }
  const counts = {};
  for (const h of all) counts[h.sub] = (counts[h.sub] ?? 0) + 1;
  console.error(`\n扫描面 ${files.length} 个 .ts/.tsx 文件`);
  for (const k of Object.keys(RULES)) { if (!only || only === k) console.error(`  ${k}: ${counts[k] ?? 0}`); }
  if (anchorProblems.length) { console.error('\n真锚点检查失败:\n' + anchorProblems.map((p) => '  ✗ ' + p).join('\n')); process.exit(1); }
  console.error('前置断言 + 真锚点 全部通过');
}

if (import.meta.url === `file://${process.argv[1]}`) main();
