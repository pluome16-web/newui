#!/usr/bin/env node
/**
 * C3 并发假设扫描器(战役 `docs/campaigns/2026-09-07-按形态扫全仓/`,T03)。
 *
 * 扫两个子形状,**只报形状、不下最终判断** —— 判断在
 * `docs/inventory/audit-2026-09-07-C3并发-分诊.md` 里逐条人工做:
 *
 *   C3  `catch (P2002)` 的每一处,判它「有没有先查归属再决定」。
 *       危险形态是**无条件当成功**:唯一约束是跨玩家的,别人的交易号撞进来时
 *       事务已整体回滚、一分没扣,回「成功」= 玩家免费下注(2026-07-27 实撞资损)。
 *   C1  `findFirst` / `findUnique` → 同模型 `create`(先查后插)。并发下两路
 *       双双查到「没有」然后一起插,后到的撞唯一约束把整轮打断(2026-07-23 实撞)。
 *
 * ── 为什么要有前置断言(纪律 ②′ / ②ᵃ)────────────────────────────────────
 * 「扫出 0 处」与「规则失效」在输出里长得一模一样。所以本脚本**每次运行**先跑两个
 * 方向的自检,任一不过直接退出码 1:
 *   ① 已知写对的实现(两个无缝钱包 9 个 catch,`walletGuards` 钉着)必须被判成
 *      「已回查归属」—— 规则不能把正确代码判成缺陷,红在正确代码上的守卫会被人关掉;
 *   ② 一段合成的「无条件 catch P2002 → return 成功」反例必须被判成危险形态 ——
 *      判不出来就说明规则空转。
 *
 * ── 扫描面 ────────────────────────────────────────────────────────────────
 * 已跟踪 ∪ 未跟踪但未被 .gitignore 排除(与 `test/scanFiles.ts` 同口径)。
 * 只用 `git ls-files` 的话,一批新增未 add 的文件一个都扫不到(2026-08-05 实撞)。
 *
 * 用法:
 *   node scripts/scan-concurrency.mjs            # 人读的报告
 *   node scripts/scan-concurrency.mjs --json     # 机器读的
 *   node scripts/scan-concurrency.mjs --c1       # 只看先查后插
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// ── 扫描面 ──────────────────────────────────────────────────────────────────
function repoFiles(pattern) {
  const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' });
  const untracked = execFileSync('git', ['ls-files', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' });
  return [...new Set(`${tracked}\n${untracked}`.split('\n'))]
    .filter((f) => f && pattern.test(f))
    .filter((f) => existsSync(join(ROOT, f)))
    .sort();
}

/**
 * 把注释挖空(**保留行列位置**),字符串字面量原样留下。
 *
 * 留字符串是有意的:要判的正是 `code === 'P2002'` 这种比较,把字符串也挖掉就什么都不剩了。
 * 挖注释是必须的:本仓库大量注释在解释 P2002 的处理规矩,不滤掉的话
 * 「注释里写着怎么做」会被当成「代码真的这么做」(纪律 ②′ 第③条实撞过)。
 */
export function blankComments(src) {
  const out = src.split('');
  let i = 0;
  const n = src.length;
  let state = 'code'; // code | line | block | sq | dq | tpl
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (state === 'code') {
      if (c === '/' && d === '/') { state = 'line'; out[i] = ' '; out[i + 1] = ' '; i += 2; continue; }
      if (c === '/' && d === '*') { state = 'block'; out[i] = ' '; out[i + 1] = ' '; i += 2; continue; }
      if (c === "'") state = 'sq';
      else if (c === '"') state = 'dq';
      else if (c === '`') state = 'tpl';
      i += 1; continue;
    }
    if (state === 'line') {
      if (c === '\n') { state = 'code'; i += 1; continue; }
      out[i] = ' '; i += 1; continue;
    }
    if (state === 'block') {
      if (c === '*' && d === '/') { out[i] = ' '; out[i + 1] = ' '; state = 'code'; i += 2; continue; }
      if (c !== '\n') out[i] = ' ';
      i += 1; continue;
    }
    // 字符串里:原样保留,只处理转义与收尾
    if (c === '\\') { i += 2; continue; }
    if ((state === 'sq' && c === "'") || (state === 'dq' && c === '"') || (state === 'tpl' && c === '`')) state = 'code';
    i += 1;
  }
  return out.join('');
}

const lineOf = (src, idx) => src.slice(0, idx).split('\n').length;

/** 从 `pos` 起取一段「分支体」:有花括号就取配平的那一块,没有就取到这一句结束。 */
function branchBody(code, pos) {
  const brace = code.indexOf('{', pos);
  const semi = code.indexOf(';', pos);
  const nl = code.indexOf('\n', pos);
  // 单行形态:`if (...) return x;` / `if (...) continue;` —— 花括号在后面很远,别误取
  if (brace < 0 || (semi >= 0 && semi < brace) || (nl >= 0 && nl < brace)) {
    return code.slice(pos, Math.max(semi >= 0 ? semi + 1 : pos, nl >= 0 ? nl : pos));
  }
  let depth = 0;
  for (let i = brace; i < code.length; i += 1) {
    if (code[i] === '{') depth += 1;
    else if (code[i] === '}') { depth -= 1; if (depth === 0) return code.slice(pos, i + 1); }
  }
  return code.slice(pos, Math.min(code.length, pos + 2000));
}

/** 这一处 P2002 所在函数的粗略文本(往前找最近的 `function`/`=> {`/`async`,往后 120 行)。 */
function around(code, pos) {
  const start = Math.max(0, pos - 4000);
  const end = Math.min(code.length, pos + 4000);
  return code.slice(start, end);
}

const RE_OWNER = /find(?:Unique|First|Many)(?:OrThrow)?\(|findOwnProviderTx\(|findOwnTx\(/;
const RE_MONEY = /postJournal|creditCash|grantLockedBonus|balanceCents|amountCents|rebateCents|payout|Journal|\.account\.|debit|credit/i;

/**
 * 一处 P2002 的形状判定。返回:
 *   comment     注释里提到,不是判定(**滤掉它是这条规则最承重的一步**)
 *   predicate   谓词定义(`return e.code === 'P2002'`),真正的判定在它的调用点
 *   reject      命中后抛 —— 拒绝/转成业务错,不会装成功
 *   ownership   命中后**先回查一次**再决定 —— 本仓库对 P2002 的规矩
 *   swallow     命中后直接当成功 / 跳过,分支体里没有任何回查 —— 要人判
 */
function verdictOf(code, pos) {
  const body = branchBody(code, pos);
  const isPredicate = /return[^;\n]*P2002/.test(code.slice(Math.max(0, pos - 120), pos + 40));
  if (isPredicate && !/\bif\s*\(/.test(code.slice(Math.max(0, pos - 200), pos))) return { verdict: 'predicate', body };
  // 反向形态 `!== 'P2002'` / `!(... P2002 ...)`:非 P2002 才抛 = P2002 被吞
  const head = code.slice(Math.max(0, pos - 200), pos + 20);
  const negated = /!==\s*'P2002'|!\([^)]*P2002/.test(head);
  if (negated) return { verdict: 'swallow', body, negated: true };
  // **顺序承重**:先判有没有回查,再判有没有抛。
  // 写对的实现是「回查 → 是自己的就回放,不是自己的就抛」,分支体里两者都有;
  // 先判 throw 的话,这几处已知正确实现会被判成 reject,而真正要区分的
  // 「有没有回查」反而看不出来(第一版就是这么写的,前置断言当场把它红出来了)。
  if (RE_OWNER.test(body)) return { verdict: 'ownership', body };
  if (/\bthrow\b/.test(body)) return { verdict: 'reject', body };
  return { verdict: 'swallow', body };
}

export function scanC3(files) {
  const hits = [];
  for (const rel of files) {
    const raw = readFileSync(join(ROOT, rel), 'utf8');
    const code = blankComments(raw);
    let idx = raw.indexOf('P2002');
    while (idx >= 0) {
      const inCode = code.slice(idx, idx + 5) === 'P2002';
      if (!inCode) {
        hits.push({ file: rel, line: lineOf(raw, idx), verdict: 'comment', text: raw.split('\n')[lineOf(raw, idx) - 1].trim() });
      } else {
        const v = verdictOf(code, idx);
        hits.push({
          file: rel, line: lineOf(raw, idx), verdict: v.verdict, negated: !!v.negated,
          money: RE_MONEY.test(around(code, idx)),
          text: raw.split('\n')[lineOf(raw, idx) - 1].trim(),
        });
      }
      idx = raw.indexOf('P2002', idx + 1);
    }
  }
  return hits;
}

// ── C1 先查后插 ─────────────────────────────────────────────────────────────
//
// **不是每个「先查再建」都是 C1。** 本仓库里 `findFirst` 更多是「取当前最大 sortOrder」
// 「取最新那条码」这类**取值**查询,后面跟一个 create 纯属顺序相邻,与并发无关。
// 真正的 C1 形状要多一件东西:**查询结果被当成「在不在」的闸**(`if (x) return` /
// `if (!x) create`)—— 那才是并发下两路双双读到「不在」然后一起插的形状。
// 不加这个判据的话,21 处嫌疑里有一半是取值查询,而「红在正确代码上的守卫会被人关掉」。
const RE_Q = /(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*await\s+(?:prisma|tx|db|deps\.db|client|base)\.([A-Za-z][A-Za-z0-9_]*)\.(findUnique|findFirst)(?:OrThrow)?\(/g;
const RE_C = /(?:prisma|tx|db|deps\.db|client|base)\.([A-Za-z][A-Za-z0-9_]*)\.(create|upsert)\(/g;

/**
 * 这个 create 调用**自己**后面紧跟着 `.catch(() => {})` 吗?
 *
 * 判据必须收在**同一条语句**里:第一版是「往后 1200 字符里有没有 .catch(()=>{})」,
 * 结果把邻近另一条语句的 `.catch`(`depositAddress.update(...).catch(()=>{})`、
 * 审计写入的 `.catch(()=>{})`)算到了 create 头上,3 处里 2 处是误报。
 * 「红在正确代码上」的守卫会被人关掉 —— 所以按括号配平走到调用结束再看。
 */
function swallowsAll(code, createIdx) {
  const open = code.indexOf('(', createIdx);
  if (open < 0) return false;
  let depth = 0;
  for (let i = open; i < code.length; i += 1) {
    if (code[i] === '(') depth += 1;
    else if (code[i] === ')') {
      depth -= 1;
      if (depth === 0) return /^\s*\.catch\(\s*\(\s*\)\s*=>\s*\{?\s*\}?\s*\)/.test(code.slice(i + 1, i + 60));
    }
  }
  return false;
}

export function scanC1(files, windowLines = 45) {
  const hits = [];
  for (const rel of files) {
    const raw = readFileSync(join(ROOT, rel), 'utf8');
    const code = blankComments(raw);
    const queries = [];
    for (const m of code.matchAll(RE_Q)) queries.push({ name: m[1], model: m[2], idx: m.index, line: lineOf(code, m.index) });
    for (const m of code.matchAll(RE_C)) {
      if (m[2] === 'upsert') continue; // upsert 自带「没有就插」的原子语义,不是先查后插
      const line = lineOf(code, m.index);
      const q = queries.filter((x) => x.model === m[1] && x.line < line && line - x.line <= windowLines).pop();
      if (!q) continue;
      const between = code.slice(q.idx, m.index);
      // 「在不在」的闸:查询结果出现在一个 if 里(含 `if (x)` / `if (!x)` / `x ?` / `x &&`)
      const n = q.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const gating = new RegExp(`if\\s*\\(\\s*!?\\s*${n}\\b|\\b${n}\\s*(\\?|&&|\\|\\|)`).test(between);
      hits.push({
        file: rel, model: m[1], variable: q.name, queryLine: q.line, createLine: line, gating,
        lock: /pg_advisory_xact_lock/.test(between) || /pg_advisory_xact_lock/.test(code.slice(Math.max(0, q.idx - 1500), q.idx)),
        caught: /P2002/.test(code.slice(m.index, Math.min(code.length, m.index + 1500))),
        swallowAll: swallowsAll(code, m.index),
        inTx: /\$transaction\(/.test(code.slice(Math.max(0, q.idx - 2500), q.idx)),
      });
    }
  }
  return hits;
}

/** 只给自检用:对一段内存里的源码跑 C1 规则(不落盘)。 */
function scanC1Text(text) {
  const code = blankComments(text);
  const out = [];
  const queries = [];
  for (const m of code.matchAll(RE_Q)) queries.push({ name: m[1], model: m[2], idx: m.index, line: lineOf(code, m.index) });
  for (const m of code.matchAll(RE_C)) {
    if (m[2] === 'upsert') continue;
    const line = lineOf(code, m.index);
    const q = queries.filter((x) => x.model === m[1] && x.line < line && line - x.line <= 45).pop();
    if (!q) continue;
    const between = code.slice(q.idx, m.index);
    const n = q.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out.push({
      model: m[1], variable: q.name,
      gating: new RegExp(`if\\s*\\(\\s*!?\\s*${n}\\b|\\b${n}\\s*(\\?|&&|\\|\\|)`).test(between),
      lock: /pg_advisory_xact_lock/.test(between),
      caught: /P2002/.test(code.slice(m.index, Math.min(code.length, m.index + 1500))),
    });
  }
  return out;
}

// ── 前置断言(两个方向,任一不过 = 规则不可信)──────────────────────────────
const WALLETS = ['src/integrations/cryptogame/wallet.ts', 'src/integrations/elitehubz/wallet.ts'];

const FIXTURE_BAD = `
import { Prisma } from '@prisma/client';
export async function badBet(args: { txRef: string }) {
  try {
    return await prisma.providerTransaction.create({ data: { txRef: args.txRef } });
  } catch (e) {
    // 无条件当成功 —— 2026-07-27 那次资损的原形
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      return { ok: true, transactionId: args.txRef };
    }
    throw e;
  }
}
`;
const FIXTURE_GOOD = `
export async function okBet(args: { txRef: string }) {
  try {
    return await prisma.providerTransaction.create({ data: { txRef: args.txRef } });
  } catch (e) {
    if ((e as { code?: string }).code === 'P2002') {
      const own = await findOwnProviderTx('x', args.txRef);
      if (own) return { ok: true };
      throw new Error('txRef_conflict');
    }
    throw e;
  }
}
`;

const C1_BAD = `
export async function makeThing(key: string) {
  const existing = await prisma.thing.findFirst({ where: { key } });
  if (existing) return existing;
  return prisma.thing.create({ data: { key } });
}
`;
const C1_OK = `
export async function addBanner(tenantId: string) {
  const last = await prisma.banner.findFirst({ where: { tenantId }, orderBy: { sortOrder: 'desc' } });
  return prisma.banner.create({ data: { tenantId, sortOrder: (last?.sortOrder ?? 0) + 10 } });
}
`;

/**
 * 前置断言。`checks` 是**跑过的检查项数**,由每一项自己 +1 并打印出来 ——
 * 写死一个数字的话,加了检查项而忘了改数,输出就会声称跑了比实际更少/更多的项
 * (「文档里手写的数必然漂」,本仓库已栽过)。
 */
function selfTest(files) {
  const problems = [];
  let checks = 0;

  checks += 1;
  // ① 扫描面没塌
  if (files.length < 200) problems.push(`扫描面只有 ${files.length} 个文件 —— 塌了`);
  for (const w of WALLETS) if (!files.includes(w)) problems.push(`扫描面里没有 ${w}`);

  checks += 1;
  // ② 正方向:两个无缝钱包**每一个** P2002 判定分支都必须被判成「已回查归属」。
  //    这几处是 walletGuards / providerBatch20260807 钉着的已知正确实现;
  //    规则把它们判成缺陷 = 规则会红在正确代码上,那种守卫会被人关掉(纪律 ②ᶻ 配套)。
  const walletHits = scanC3(WALLETS).filter((h) => h.verdict !== 'comment' && h.verdict !== 'predicate');
  // 8 = cryptogame 3(bet/win/rollback)+ elitehubz 5(bet/win/complete/退款族共用 catch/未锚入账)。
  // 第 6 处 elitehubz P2002 在函数头注释里,按设计被滤掉。
  if (walletHits.length < 8) problems.push(`两个钱包只扫到 ${walletHits.length} 个 P2002 判定分支(应 ≥8)—— 扫描规则塌了`);
  for (const h of walletHits) {
    if (h.verdict !== 'ownership') problems.push(`已知正确实现被判成 ${h.verdict}:${h.file}:${h.line}`);
  }

  checks += 1;
  // ③ 反方向:合成一个「无条件当成功」的反例,必须被判成 swallow。
  //    判不出来 = 规则空转,那正是 2026-07-27 免费下注的形状。
  const badCode = blankComments(FIXTURE_BAD);
  const badV = verdictOf(badCode, badCode.indexOf("'P2002'"));
  if (badV.verdict !== 'swallow') problems.push(`反例(无条件 catch P2002 → return 成功)被判成 ${badV.verdict},应为 swallow`);
  const goodCode = blankComments(FIXTURE_GOOD);
  const goodV = verdictOf(goodCode, goodCode.indexOf("'P2002'"));
  if (goodV.verdict !== 'ownership') problems.push(`正例(先查归属)被判成 ${goodV.verdict},应为 ownership`);

  checks += 1;
  // ④ C1 两个方向:存在性闸的裸写法必须扫出来;「取最大 sortOrder」这种取值查询不许误报。
  //    只判「find 后面跟着 create」的话,21 处嫌疑里有一半是取值查询 —— 那种守卫会被人关掉。
  const c1bad = scanC1Text(C1_BAD);
  if (!(c1bad.length === 1 && c1bad[0].gating && !c1bad[0].lock && !c1bad[0].caught)) {
    problems.push(`C1 反例(裸的存在性闸 find→create)没被识别:${JSON.stringify(c1bad)}`);
  }
  const c1ok = scanC1Text(C1_OK);
  if (c1ok.some((h) => h.gating)) problems.push('C1 正例(取最大 sortOrder 后 create)被误判成先查后插');
  // 已知真实存在的一处:getOrCreateAccount 是存在性闸,但由 advisory 锁串行化 —— 必须两项都识别出来
  const led = scanC1(['src/lib/ledger.ts']).filter((h) => h.model === 'account');
  if (!led.some((h) => h.gating && h.lock)) problems.push('ledger.getOrCreateAccount 没被识别成「存在性闸 + advisory 锁」');

  checks += 1;
  // ⑤ 裸 catch 的归属:必须收在**同一条语句**里。
  //    第一版按「往后 1200 字符」判,把邻近另一条语句的 `.catch(()=>{})` 算到 create 头上,
  //    3 处告警里 2 处是误报 —— 误报会让这一栏从此没人看。
  const swMine = blankComments("await prisma.a.create({ data: { x: 1 } }).catch(() => {});");
  if (!swallowsAll(swMine, swMine.indexOf('prisma.a.create'))) problems.push('裸 catch:自己那条 create 上的 .catch 没认出来');
  const swOther = blankComments("await prisma.a.create({ data: { x: 1 } });\nawait prisma.b.update({ where: { id } }).catch(() => {});");
  if (swallowsAll(swOther, swOther.indexOf('prisma.a.create'))) problems.push('裸 catch:把邻近另一条语句的 .catch 算到了 create 头上');

  checks += 1;
  // ⑥ 注释必须被滤掉:本仓库注释里到处在解释 P2002 的规矩,不滤就会把「写着怎么做」当「真的这么做」
  const cmt = blankComments('// if (e.code === \'P2002\') return ok;\nconst x = 1;\n');
  if (cmt.includes('P2002')) problems.push('注释挖空失效 —— 注释里的 P2002 会被当成代码');

  return { problems, checks };
}

// ── 主流程 ──────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const asJson = args.includes('--json');
const onlyC1 = args.includes('--c1');

const files = repoFiles(/^src\/.*\.tsx?$/);
const { problems, checks } = selfTest(files);
if (problems.length) {
  console.error('前置断言未通过 —— 本次扫描结果不可信:');
  for (const p of problems) console.error(`  ✗ ${p}`);
  process.exit(1);
}

const c3 = scanC3(files);
const c1 = scanC1(files);

if (asJson) {
  // Node 20 can terminate before an async stdout pipe has flushed when this
  // command is called through execFileSync. Do not call process.exit here:
  // leaving naturally lets Node drain the whole machine-readable document.
  process.stdout.write(`${JSON.stringify({ files: files.length, c3, c1 }, null, 2)}\n`);
} else {
  const by = (v) => c3.filter((h) => h.verdict === v);
  console.log(`扫描面 ${files.length} 个 src 文件 · 前置断言 ${checks} 项全过\n`);
  if (!onlyC1) {
    console.log(`== C3 · P2002 出现 ${c3.length} 处 ==`);
    console.log(`   注释/说明   ${by('comment').length}`);
    console.log(`   谓词定义    ${by('predicate').length}`);
    console.log(`   命中后拒绝  ${by('reject').length}`);
    console.log(`   先查归属    ${by('ownership').length}`);
    console.log(`   直接吞掉    ${by('swallow').length}   ← 分诊面\n`);
    for (const h of c3.filter((x) => x.verdict !== 'comment')) {
      console.log(`${h.verdict.padEnd(10)} ${h.money ? '💰' : '  '} ${h.file}:${h.line}  ${h.text.slice(0, 90)}`);
    }
  }
  const gated = c1.filter((h) => h.gating);
  console.log(`\n== C1 · find→create 相邻 ${c1.length} 处,其中「存在性闸」${gated.length} 处 ==`);
  console.log('   (非存在性闸的那些是取最大 sortOrder / 取最新一条这类取值查询,与并发无关)\n');
  for (const h of gated) {
    const tag = [h.lock ? 'advisory锁' : '', h.caught ? 'P2002兜底' : '', h.swallowAll ? '⚠️裸catch吞全部' : '', h.inTx ? '事务内' : ''].filter(Boolean).join(' ');
    console.log(`${h.file}:${h.queryLine}→${h.createLine}  ${h.model}(${h.variable})  ${tag || '**裸的**'}`);
  }
}
