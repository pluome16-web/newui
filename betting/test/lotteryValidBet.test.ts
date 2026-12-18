import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LotteryBetStatus } from '@prisma/client';
import { LOTTERY_BET_COUNTED, LOTTERY_BET_EXCLUDED, isValidLotteryBet, validLotteryBetWhere } from '../src/lib/lotteryValidBet';
import { repoFiles } from './scanFiles';

// 六合彩「有效注」谓词(D-158,战役「六合彩修复」T11)。
// 三件事分开钉:① 每个状态值算不算 · ② 状态全集被显式分到两边 · ③ 三个统计点**逐处**接上(不合并成「至少一处」,纪律 ②⁷)。

// ── ① 逐值 ────────────────────────────────────────────────────────────────

const EXPECTED: Record<LotteryBetStatus, boolean> = {
  PENDING: true, // 待开奖:下注时刻就算,与其余游戏一致
  WON: true,
  LOST: true,
  DRAWN: true, // 和局:「下了多少注」照算;和局不计流水归结算口径管
  CANCELED: false, // 撤单:本金已退
  VOIDED: false, // 作废 / 冲正:本金已退或整期撤销
};

for (const [status, counted] of Object.entries(EXPECTED) as [LotteryBetStatus, boolean][]) {
  test(`有效注 · ${status} ${counted ? '计入' : '不计入'}`, () => {
    assert.equal(isValidLotteryBet(status), counted);
    assert.equal(validLotteryBetWhere().status.notIn.includes(status), !counted,
      `where 片段与判定函数对 ${status} 说法不一致 —— 两者必须由同一张表推出`);
  });
}

// ── ② 全集 ────────────────────────────────────────────────────────────────

test('**schema 里的每个注单状态都被显式分到了「算 / 不算」一边** —— 新增状态值不登记会红', () => {
  const schemaValues = Object.values(LotteryBetStatus).sort();
  assert.ok(schemaValues.length >= 6, `只读到 ${schemaValues.length} 个状态值 —— 前置断言:枚举没读到`);
  assert.deepEqual(Object.keys(LOTTERY_BET_COUNTED).sort(), schemaValues,
    '谓词全集表与 schema 的 LotteryBetStatus 不一致:新值要先判它算不算有效注,再登记进 LOTTERY_BET_COUNTED');
  assert.deepEqual(Object.keys(EXPECTED).sort(), schemaValues, '本测试的期望表也要跟上新状态值');
});

test('排除清单由全集表推出,且恰好是撤单与作废', () => {
  assert.deepEqual([...LOTTERY_BET_EXCLUDED].sort(), ['CANCELED', 'VOIDED']);
});

test('where 片段每次给新对象 —— 调用方改了不会污染下一次', () => {
  const a = validLotteryBetWhere();
  a.status.notIn.push('PENDING');
  assert.deepEqual([...validLotteryBetWhere().status.notIn].sort(), ['CANCELED', 'VOIDED']);
});

// ── ③ 三个统计点逐处接线 ──────────────────────────────────────────────────

/** 去掉注释行,守卫不认注释里提到的名字。 */
const codeOf = (path: string) => readFileSync(path, 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

/** 取函数体:从签名锚点到下一个顶格的 `}`。锚点丢了直接红,不许切出空串。 */
function fnBody(src: string, anchor: string, where: string): string {
  const i = src.indexOf(anchor);
  assert.ok(i >= 0, `${where}:找不到函数锚点「${anchor}」—— 守卫已失去目标,不是代码没问题`);
  const j = src.indexOf('\n}\n', i);
  assert.ok(j > i, `${where}:找不到函数结尾`);
  return src.slice(i, j);
}

/** 函数体里每一处 `lotteryBet.<method>(…)` 的完整调用(按括号配平)。 */
function lotteryBetCalls(body: string): string[] {
  const calls: string[] = [];
  const re = /lotteryBet\.(aggregate|groupBy|count|findMany|findFirst)\(/g;
  for (let m = re.exec(body); m; m = re.exec(body)) {
    let depth = 0;
    let k = m.index + m[0].length - 1;
    for (; k < body.length; k++) {
      if (body[k] === '(') depth++;
      else if (body[k] === ')' && --depth === 0) break;
    }
    calls.push(body.slice(m.index, k + 1));
  }
  return calls;
}

/** `complement`:这一处另有一条取**被排除部分**的查询(只进详情、不进判定),它必须写成由同一张表推出的补集。 */
const SITES: ReadonlyArray<{ file: string; fn: string; what: string; complement?: true }> = [
  // 2026-10-03(PRD member-funds-and-ledger):「我的数据 · 累计」的钱搬进了共用核心 memberMoneyTotals ——
  // 后台资金汇总、风险画像也读它。**事实没变,位置变了**,这一处跟着走;playerStats 调它由 memberCenter / memberLedger 两份测试钉接线。
  // 2026-10-04(PRD user-list-funds):核心改成批量 `memberMoneyTotalsMany`,单个会员版只调它 —— 六合彩那条查询跟着搬过去。
  { file: 'src/lib/memberMoneyTotals.ts', fn: 'export async function memberMoneyTotalsMany(', what: '玩家「我的数据」/ 后台资金汇总与用户列表资金列 / 风险画像的净输赢与总投注' },
  { file: 'src/lib/tenantDashboard.ts', fn: 'async function buildTop(', what: '后台首页今日输赢榜的「主玩品类」' },
  { file: 'src/lib/profile360.ts', fn: 'async function preferenceTop3(', what: '玩家画像「主玩 Top3」' },
  // 第四处(2026-09-13,T24 / D-221):撤单与作废算进去的话,「充值 → 下注 → 撤单 → 提现」不会转人工审核。
  { file: 'src/lib/risk.ts', fn: 'export async function evaluateWithdrawalRisk(', what: '提现风控「充值后投注不足」的已投注额', complement: true },
  // 第五处(2026-09-17,期次数据报表重做,PRD lottery-draw-report §3.2):全页口径 = 有效注。
  { file: 'src/lib/lotteryDrawReport.ts', fn: 'async function aggregateBets(', what: '期次数据报表的逐玩法投注 / 派彩与理论值分组' },
];

for (const s of SITES) {
  test(`**${s.file} · ${s.fn.replace(/^(export )?async function /, '').replace('(', '')} 的六合彩统计必须带有效注谓词** —— ${s.what}`, () => {
    const body = fnBody(codeOf(s.file), s.fn, `${s.file} ${s.fn}`);
    const calls = lotteryBetCalls(body);
    assert.ok(calls.length >= 1, `${s.file} ${s.fn}:函数里没找到 lotteryBet 的统计调用 —— 前置断言:目标没了`);
    if (s.complement) {
      assert.ok(calls.some((c) => /\.\.\.validLotteryBetWhere\(\)/.test(c)),
        `${s.file} 的 ${s.fn}:只剩取「被排除部分」的查询,没有一条带 validLotteryBetWhere() —— ${s.what}没有有效注口径了`);
    }
    for (const call of calls) {
      if (s.complement && /status: \{ in: \[\.\.\.LOTTERY_BET_EXCLUDED\] \}/.test(call)) continue;
      assert.match(call, /\.\.\.validLotteryBetWhere\(\)/,
        `${s.file} 的 ${s.fn.replace(/^(export )?async function /, '').replace('(', '')} 统计六合彩时没带 validLotteryBetWhere():`
        + `撤单与作废(含冲正)的注会被算进${s.what}\n  ${call.replace(/\s+/g, ' ').slice(0, 160)}`);
    }
    assert.match(codeOf(s.file), /import \{[^}]*\bvalidLotteryBetWhere\b[^}]*\} from '\.\/lotteryValidBet'/,
      `${s.file}:谓词必须从 lotteryValidBet 引入,不许就地手写一份状态清单`);
  });
}

// ── ④ 六合彩自己的 4 处收敛(战役「六合彩修复」T25,D-219 ③ / D-221)──────────────
//
// 下注限额、结算回写、敞口看板、期次列表这 4 处原来各自手写「不是撤单也不是作废」。
// 今天都写对了;风险在于注单状态多一个值时,改的人只会想起全集表,这 4 处会静默把新状态
// 算进(或漏掉)单选项限额 —— 那是风控闸。所以:
//   ④-a 穷举证明替换前后逐位等价(由 schema 枚举推出,不手写 6 个值);
//   ④-b 4 处接线**逐处**钉(不合并成「至少一处」,纪律 ②⁷);
//   ④-c `src/` 里不许再出现手写的「撤单与作废成对排除」。
//
// **不在这里管的**(有意为之,别顺手收进来):专门数撤单的 `status: 'CANCELED'`(旧期次报表里有过一处,2026-09-17 随报表重做删除);
// 结算口径 `status in [WON, LOST]` + `settledAt`(返水 / 打码 / 经验,换成有效注会把和局与待开奖算进发钱的流水);
// `lottery.ts` 里写入 CANCELED / VOIDED 的状态迁移语句。

/** T25 替换前 4 处的原文判定,逐字抄下来做对照(①③ 是 where 的 notIn,②④ 是分组后的 continue)。 */
const LEGACY = {
  notIn: (s: LotteryBetStatus) => !(['CANCELED', 'VOIDED'] as string[]).includes(s),
  skip: (s: LotteryBetStatus) => !(s === 'CANCELED' || s === 'VOIDED'),
};

test('④-a **替换前后逐位等价**:schema 里每一个注单状态,旧的两种手写判定与有效注谓词说法一致', () => {
  const all = Object.values(LotteryBetStatus);
  assert.ok(all.length >= 6, `只读到 ${all.length} 个状态值 —— 前置断言:枚举没读到,穷举形同虚设`);
  for (const s of all) {
    assert.equal(isValidLotteryBet(s), LEGACY.skip(s),
      `状态 ${s}:isValidLotteryBet 说 ${isValidLotteryBet(s)},而 T25 替换掉的「=== CANCELED || === VOIDED」说 ${LEGACY.skip(s)} —— `
      + '期次回写与期次列表(②④)的注数 / 投注额 / 派彩会变');
    assert.equal(!validLotteryBetWhere().status.notIn.includes(s), LEGACY.notIn(s),
      `状态 ${s}:validLotteryBetWhere 与 T25 替换掉的「notIn [CANCELED, VOIDED]」说法不一致 —— `
      + '单选项上限累计与敞口看板(①③)的已接注额会变');
  }
});

/** 从锚点所在行起,算出片段在文件里的行号(报错要点名文件 + 行)。 */
const lineOf = (src: string, idx: number) => src.slice(0, idx).split('\n').length;

/** 同 codeOf,但**保留行号**:注释行换成空行,而不是删掉。 */
const stripCommentLines = (text: string) => text.split('\n').map((l) => (/^\s*(\/\/|\*|\/\*)/.test(l) ? '' : l)).join('\n');
const codeKeepLines = (path: string) => stripCommentLines(readFileSync(path, 'utf8'));

type Site = { file: string; fn: string; what: string; check: (body: string) => string | null; imports: string };

/** 函数体里 `for (const r of agg) {` 之后第一句必须是有效注跳过。 */
const skipsInvalidRight = (body: string) =>
  /for \(const r of agg\) \{\s*if \(!isValidLotteryBet\(r\.status\)\) continue;/.test(body)
    ? null : '分组后没有用 `if (!isValidLotteryBet(r.status)) continue;` 跳过无效注';

const T25_SITES: Site[] = [
  {
    file: 'src/lib/lottery.ts', fn: 'export async function placeBets(', what: '① 下注时单选项上限累计(风控闸)',
    imports: 'validLotteryBetWhere',
    check: (body) => {
      const groups = lotteryBetCalls(body).filter((c) => c.includes('lotteryBet.groupBy('));
      if (groups.length !== 1) return `上限累计应恰好 1 处 lotteryBet.groupBy,实为 ${groups.length} 处 —— 前置断言:目标没了`;
      if (!/\.\.\.validLotteryBetWhere\(\)/.test(groups[0])) return '上限累计的 groupBy 没带 ...validLotteryBetWhere()';
      const lock = body.indexOf('pg_advisory_xact_lock');
      if (lock < 0 || lock > body.indexOf(groups[0])) return '上限累计必须在 (期,玩法) advisory 锁**之后**读 —— 先读后锁会被并发击穿';
      return null;
    },
  },
  {
    file: 'src/lib/lottery.ts', fn: 'async function finalizeDraw(', what: '② 结算收尾回写期次的注数 / 投注额 / 派彩',
    imports: 'isValidLotteryBet', check: skipsInvalidRight,
  },
  {
    // 2026-09-17 看板的两个视图(概览 + 全部投注项)共用一个取注单函数,这一处从 drawExposure 挪到它(PRD lottery-exposure-by-family §5)。
    file: 'src/lib/lotteryReports.ts', fn: 'async function loadExposureBets(', what: '③ 盘中敞口看板(概览与全部投注项共用)',
    imports: 'validLotteryBetWhere',
    check: (body) => {
      const finds = lotteryBetCalls(body).filter((c) => c.includes('lotteryBet.findMany('));
      if (finds.length !== 1) return `敞口看板应恰好 1 处 lotteryBet.findMany,实为 ${finds.length} 处 —— 前置断言:目标没了`;
      return /\.\.\.validLotteryBetWhere\(\)/.test(finds[0]) ? null : '取注单的 findMany 没带 ...validLotteryBetWhere()';
    },
  },
  {
    file: 'src/app/api/admin/lottery/route.ts', fn: 'export async function GET(', what: '④ 期次列表的注数 / 投注额 / 派彩实时聚合',
    imports: 'isValidLotteryBet', check: skipsInvalidRight,
  },
];

for (const s of T25_SITES) {
  const name = s.fn.replace(/^(export )?async function /, '').replace('(', '');
  test(`④-b **${s.file} · ${name} 接的是有效注谓词** —— ${s.what}`, () => {
    const src = codeKeepLines(s.file);
    const body = fnBody(src, s.fn, `${s.file} ${s.fn}`);
    const problem = s.check(body);
    assert.equal(problem, null, `${s.file}:${lineOf(src, src.indexOf(s.fn))} ${name}(${s.what}):${problem}`);
    const importFrom = s.file.startsWith('src/app/') ? '@/lib/lotteryValidBet' : './lotteryValidBet';
    assert.match(src, new RegExp(`import \\{[^}]*\\b${s.imports}\\b[^}]*\\} from '${importFrom.replace(/[/.@]/g, '\\$&')}'`),
      `${s.file}:${s.imports} 必须从 lotteryValidBet 引入,不许就地手写一份状态清单`);
  });
}

/** 手写「撤单与作废成对排除」的形状。两个值哪个在前都认。 */
const PAIR = `(?:'CANCELED'|"CANCELED")\\s*,\\s*(?:'VOIDED'|"VOIDED")|(?:'VOIDED'|"VOIDED")\\s*,\\s*(?:'CANCELED'|"CANCELED")`;
const HANDWRITTEN: { shape: string; re: RegExp }[] = [
  { shape: 'where 里 notIn 两值', re: new RegExp(`notIn\\s*:\\s*\\[\\s*(?:${PAIR})\\s*\\]`, 'g') },
  { shape: '=== CANCELED || === VOIDED', re: /===\s*['"](CANCELED|VOIDED)['"]\s*\|\|\s*[\w.?]+\s*===\s*['"](?!\1)(CANCELED|VOIDED)['"]/g },
  { shape: '!== CANCELED && !== VOIDED', re: /!==\s*['"](CANCELED|VOIDED)['"]\s*&&\s*[\w.?]+\s*!==\s*['"](?!\1)(CANCELED|VOIDED)['"]/g },
];

/** 在一段代码里找手写成对排除,返回「文件:行 形状」列表。 */
function findHandwritten(file: string, code: string): string[] {
  const hits: string[] = [];
  for (const h of HANDWRITTEN) {
    for (const m of code.matchAll(h.re)) hits.push(`${file}:${lineOf(code, m.index ?? 0)}(${h.shape})`);
  }
  return hits;
}

test('④-c 判定器自检:两种手写形状都认、调换顺序也认、注释与专门数撤单不认', () => {
  const positive = [
    "where: { status: { notIn: ['CANCELED', 'VOIDED'] } }",
    'where: { status: { notIn: ["VOIDED", "CANCELED"] } }',
    "if (r.status === 'CANCELED' || r.status === 'VOIDED') continue;",
    "if (b.status === 'VOIDED' || b.status === 'CANCELED') continue;",
    "if (r.status !== 'CANCELED' && r.status !== 'VOIDED') n++;",
  ];
  for (const p of positive) assert.equal(findHandwritten('x.ts', p).length, 1, `应认出:${p}`);
  const negative = [
    "where: { tenantId, drawId: { in: ids }, status: 'CANCELED' }", // lotteryReports 专门数撤单
    "where: { status: { in: ['WON', 'LOST'] }, settledAt: { gte: since } }", // 结算口径
    "data: { status: 'VOIDED', settledAt: now }", // 状态迁移
    "if (r.status === 'CANCELED' || r.status === 'CANCELED') continue;", // 不是一对
  ];
  for (const n of negative) assert.equal(findHandwritten('x.ts', n).length, 0, `不应认出:${n}`);
  const comments = [
    "  // 原来写的是 status: { notIn: ['CANCELED', 'VOIDED'] }",
    "   * if (r.status === 'CANCELED' || r.status === 'VOIDED') continue;",
    "  /* notIn: ['VOIDED', 'CANCELED'] */",
  ].join('\n');
  assert.deepEqual(findHandwritten('x.ts', stripCommentLines(comments)), [], '注释里提到原写法不算手写');
  assert.equal(findHandwritten('x.ts', comments).length, 3, '前置断言:同一段文字不滤注释时三条都认得出 —— 否则上一条是空转');
});

test('④-c **src/ 里不许再出现手写的「撤单与作废成对排除」** —— 一律走 lotteryValidBet(自身除外)', () => {
  const files = repoFiles(/^src\/.*\.tsx?$/);
  assert.ok(files.length > 500, `src/ 只扫到 ${files.length} 个文件 —— 前置断言:扫描面塌了`);
  for (const must of ['src/lib/lottery.ts', 'src/lib/lotteryReports.ts', 'src/app/api/admin/lottery/route.ts']) {
    assert.ok(files.includes(must), `扫描面里没有 ${must} —— T25 收敛的那几处不在扫描范围内,守卫空转`);
  }
  const hits = files
    .filter((f) => f !== 'src/lib/lotteryValidBet.ts')
    .flatMap((f) => findHandwritten(f, codeKeepLines(f)));
  assert.deepEqual(hits, [],
    `这些地方又手写了「撤单与作废成对排除」:\n  ${hits.join('\n  ')}\n`
    + '改成 ...validLotteryBetWhere()(where 片段)或 if (!isValidLotteryBet(status))(分组后跳过)。'
    + '口径只有 src/lib/lotteryValidBet.ts 那一张全集表 —— 注单状态多一个值时,手写的这份不会跟着改。');
});

// ── ⑤ 裸 SQL 也必须走同一张全集表(2026-09-17,期次数据报表)────────────────────
// Prisma 那几处由 ③ 钉;报表里人数 / 包号 / 玩家分页是 `$queryRaw`,where 片段用不上,
// 排除清单只能以数组参数传进去 —— 那个数组必须由 `LOTTERY_BET_EXCLUDED` 推出,且**每一条**读注单的 SQL 都要带它。
test('⑤ **lotteryDrawReport 的每条裸 SQL 读注单时都排除撤单与作废**,排除清单由全集表推出', () => {
  const src = codeOf('src/lib/lotteryDrawReport.ts');
  assert.match(src, /const EXCLUDED = \[\.\.\.LOTTERY_BET_EXCLUDED\]/, '排除清单不是由 LOTTERY_BET_EXCLUDED 推出的 —— 状态多一个值时这里不会跟着变');
  const sqls = [...src.matchAll(/\$queryRaw<[^`]*`([\s\S]*?)`/g)].map((m) => m[1]).filter((q) => q.includes('"LotteryBet"'));
  assert.ok(sqls.length >= 5, `只找到 ${sqls.length} 条读注单的裸 SQL —— 前置断言:扫描面塌了`);
  const missing = sqls.filter((q) => !q.includes('"status"::text <> ALL(${EXCLUDED}::text[])'));
  assert.deepEqual(missing.map((q) => q.replace(/\s+/g, ' ').slice(0, 120)), [],
    '这些读注单的裸 SQL 没排除撤单与作废 —— 被撤掉的注会算进报表');
});
