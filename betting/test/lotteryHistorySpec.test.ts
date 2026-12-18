import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { defaultLotteryConfig, normalizeYearMappings, requireYearMapping, yearBoundaryStartAt } from '../src/lib/lotteryConfig';
import { DEFAULT_WUXING_HORSE } from '../src/lib/lotteryRules';
import {
  HISTORY_BATCH_MAX, checkHistoryLines, lotteryHistoryAccess, parseHistoryText, settledDayCovers, summarizeHistory,
  validateHistoryTokens, historyIssueRange, mergeAdminHistory, type HistoryCheckContext, type AdminHistoryDrawIn, type AdminHistoryImportIn,
} from '../src/lib/lotteryHistorySpec';
import {
  mergeRecentWithHistory, playerDrawsPayload, PLAYER_RECENT_LIMIT, type PlayerImportedRow, type PlayerRecentDraw,
} from '../src/lib/lotteryPlayerSpec';
import { regionFrom } from './sliceAt';
import { repoFiles } from './scanFiles';

// 六合彩历史开奖导入:解析 / 判重三类 / 生肖年只来自运营年份映射 / 权限口径 / 玩家端合并
// (战役「六合彩修复」T15,PRD 2026-09-11-lottery-history-and-rules §3.1 · §8 勘误 D-218 · D-222)。
// 每一类都给「应拒」与「不应拒」两个方向 —— 只断一个方向的话,把判定整条删掉(或整条恒真)照样绿。

function cfgWith(bounds: [string, string][]) {
  const cfg = defaultLotteryConfig('HORSE', DEFAULT_WUXING_HORSE);
  cfg.yearMappings = normalizeYearMappings(bounds.map(([day, z]) => ({ startAt: yearBoundaryStartAt(day), zodiacYear: z, wuxing: DEFAULT_WUXING_HORSE })));
  return cfg;
}
// 年界**故意**全配在 1 月 1 日(不是真实春节 2026-02-17 / 2027-02-06,与种子 demoYearMappings 同形)。
// 故意的理由:若有人把生肖年换回按春节算,2026-01-27 会变成蛇年 —— 两种来源在这一天给出不同答案,读错一边就红。
// 勘误(2026-09-14 补充 PRD year-mapping-gap):原夹具是「马 2026-01-01 + 羊 2027-02-06」混用两种形态,两条相隔 401 天 ——
// 新判据下那是缺年配置(保存会拒、离马年年界 353 天起拒导),所以两条都改成 1 月 1 日(相隔 365 天)。
const CFG = cfgWith([['2026-01-01', 'HORSE'], ['2027-01-01', 'GOAT']]);
const ctx = (over: Partial<HistoryCheckContext> = {}): HistoryCheckContext => ({
  cfg: CFG, importedIssues: new Map(), importedDates: new Map(), settledDates: new Set(), ...over,
});
const L = (issue: string, date: string, nums = '1 2 3 4 5 6 7') => `${issue} ${date} ${nums}`;
const run = (text: string, over: Partial<HistoryCheckContext> = {}) => {
  const { lines, batchError } = parseHistoryText(text);
  return summarizeHistory(checkHistoryLines(lines, ctx(over)), batchError);
};

// ── 解析 ────────────────────────────────────────────────────────────────
test('分隔符:空格 / 逗号(含全角)/ 制表符 解析出同一行', () => {
  const variants = ['26/020 2026-02-19 3 11 18 25 32 40 47', '26/020,2026-02-19,3,11,18,25,32,40,47', '26/020\t2026-02-19\t3\t11\t18\t25\t32\t40\t47', '26/020，2026-02-19， 3，11，18，25，32，40，47'];
  for (const v of variants) {
    const { lines } = parseHistoryText(v);
    assert.equal(lines.length, 1);
    assert.deepEqual(lines[0].errors, [], `「${v}」不该有错`);
    assert.equal(lines[0].issue, '26/020');
    assert.equal(lines[0].drawDate, '2026-02-19');
    assert.deepEqual(lines[0].normals, [3, 11, 18, 25, 32, 40]);
    assert.equal(lines[0].special, 47);
  }
});

test('空行跳过但占行号(运营回原文找得到)', () => {
  const { lines } = parseHistoryText(`\n${L('a', '2026-02-19')}\n\n${L('b', '2026-02-21')}\n`);
  assert.deepEqual(lines.map((l) => l.line), [2, 4]);
});

test('非法行逐行说原因:项数不对 / 号码越界 / 号码重复 / 日期不存在', () => {
  const bad = (raw: string) => validateHistoryTokens(raw.split(' '), 1, raw).errors.join(';');
  assert.match(bad('26/020 2026-02-19 1 2 3 4 5 6'), /应为 9 项.*8 项/);
  assert.match(bad('26/020 2026-02-19 1 2 3 4 5 6 50'), /「50」不是 1–49/);
  assert.match(bad('26/020 2026-02-19 0 2 3 4 5 6 7'), /「0」不是 1–49/);
  assert.match(bad('26/020 2026-02-19 1 2 3 4 5 6 1.5'), /「1\.5」不是 1–49/);
  assert.match(bad('26/020 2026-02-19 1 2 3 4 5 6 6'), /不能重复.*6/);
  assert.match(bad('26/020 2026-02-30 1 2 3 4 5 6 7'), /「2026-02-30」不是合法日期/);
  assert.equal(bad('26/020 2026-02-19 01 2 3 4 5 6 49'), '', '「01」与「49」是合法号码');
});

test('整批:空批与超过 500 行都整批不导', () => {
  assert.match(parseHistoryText(' \n \n').batchError ?? '', /没有可导入的行/);
  const many = Array.from({ length: HISTORY_BATCH_MAX + 1 }, (_, i) => L(`i${i}`, '2026-03-01')).join('\n');
  assert.match(parseHistoryText(many).batchError ?? '', /最多 500 行.*501 行/);
  const exact = Array.from({ length: HISTORY_BATCH_MAX }, (_, i) => L(`i${i}`, '2026-03-01')).join('\n');
  assert.equal(parseHistoryText(exact).batchError, null, '恰好 500 行不算超');
});

test('有任何一行错整批不能导(Q-F1 = A);全对才 ok', () => {
  const good = run([L('a', '2026-03-03'), L('b', '2026-03-05')].join('\n'));
  assert.equal(good.ok, true);
  const mixed = run([L('a', '2026-03-03'), L('b', '2026-03-05', '1 2 3 4 5 6 99')].join('\n'));
  assert.equal(mixed.ok, false);
  assert.equal(mixed.errorCount, 1);
});

// ── 判重一:期号 ────────────────────────────────────────────────────────
test('期号 × 本批其它行:两行都标出、互相点名', () => {
  const p = run([L('26/020', '2026-03-03'), L('26/021', '2026-03-05'), L('26/020', '2026-03-07')].join('\n'));
  assert.match(p.rows[0].errors.join(), /期号与第 3 行重复/);
  assert.match(p.rows[2].errors.join(), /期号与第 1 行重复/);
  assert.deepEqual(p.rows[1].errors, [], '不重复的那一行不该被牵连');
});

test('期号 × 已导入:应拒;编辑时是自己那一行不拒', () => {
  const imported = new Map([['26/020', 'row-1']]);
  assert.match(run(L('26/020', '2026-03-03'), { importedIssues: imported }).rows[0].errors.join(), /已经导入过/);
  assert.deepEqual(run(L('26/020', '2026-03-03'), { importedIssues: imported, excludeId: 'row-1' }).rows[0].errors, []);
  assert.deepEqual(run(L('26/099', '2026-03-03'), { importedIssues: imported }).rows[0].errors, [], '别的期号不拒');
});

// ── 判重二:已结算正式期次同日(D-218)──────────────────────────────────
test('开奖日期 × 已结算正式期次:应拒;作废 / 冲正那天(不在已结算日期里)不拒', () => {
  const settled = new Set(['2026-03-03']);
  assert.match(run(L('26/020', '2026-03-03'), { settledDates: settled }).rows[0].errors.join(), /已有已开奖的正式期次/);
  // 服务层只把 status = SETTLED 的期次日期放进 settledDates(`lotteryHistory.settledDaysAmong`);
  // 作废 / 冲正那天因此不在集合里 → 可导入。服务层那条查询由 E2E `e2e-lottery-history` 真库钉住。
  assert.deepEqual(run(L('26/021', '2026-03-05'), { settledDates: settled }).rows[0].errors, [], '作废 / 冲正那天应可导入');
  assert.equal(settledDayCovers('2026-03-03', settled), true);
  assert.equal(settledDayCovers('2026-03-05', settled), false);
});

// ── 判重三:导入之间同日(PO 2026-09-13 晚确认保留,D-222)────────────────
test('开奖日期 × 本批其它行:应拒;不同日不拒', () => {
  const p = run([L('a', '2026-03-03'), L('b', '2026-03-03'), L('c', '2026-03-05')].join('\n'));
  assert.match(p.rows[0].errors.join(), /与第 2 行是同一天/);
  assert.match(p.rows[1].errors.join(), /与第 1 行是同一天/);
  assert.deepEqual(p.rows[2].errors, []);
});

test('开奖日期 × 已导入:应拒并说出期号;编辑自己那一行不拒', () => {
  const dates = new Map([['2026-03-03', { id: 'row-9', issue: '26/020' }]]);
  assert.match(run(L('26/777', '2026-03-03'), { importedDates: dates }).rows[0].errors.join(), /已经导入过.期号 26\/020./);
  assert.deepEqual(run(L('26/777', '2026-03-03'), { importedDates: dates, excludeId: 'row-9' }).rows[0].errors, []);
});

// ── 生肖年:只来自运营年份映射(D-222)────────────────────────────────────
test('配过那一年:每行生肖年 = requireYearMapping 给的那个(不是按春节算)', () => {
  // 勘误(2026-09-14 补充 PRD year-mapping-gap):第四、五个日期原为 2027-01-20 / 2027-02-06,夹具羊年年界原在 2027-02-06
  // (与马年相隔 401 天)。新判据下 2027-01-20 离马年年界 384 天 ≥ 353 → 判 gapYear 是对的(红得对),
  // 所以夹具改成两条都在 1 月 1 日,用年界前一天 / 当天(2026-12-31 / 2027-01-01)钉「跨运营年界两行不同」。
  const days = ['2026-01-27', '2026-02-16', '2026-02-17', '2026-12-31', '2027-01-01', '2027-03-02'];
  const p = run(days.map((d, i) => L(`x${i}`, d)).join('\n'));
  assert.equal(p.ok, true, JSON.stringify(p.rows.map((r) => r.errors)));
  const expected = days.map((d) => { const r = requireYearMapping(CFG, d); assert.ok(r.ok, `前置:${d} 应当配过`); return r.zodiacYear; });
  assert.deepEqual(p.rows.map((r) => r.zodiacYear), expected);
  // 两个具体值钉死:2026-01-27 在运营年界(1 月 1 日)之后、真实春节之前 —— 按配置是马年,按春节会是蛇年。
  assert.equal(p.rows[0].zodiacYear, 'HORSE');
  // 跨运营年界的两行生肖不同
  assert.deepEqual([p.rows[3].zodiacYear, p.rows[4].zodiacYear], ['HORSE', 'GOAT']);
});

test('没配的四种各自报错:原因原样用 requireYearMapping 那句话(说清补哪一条)、生肖年为空、整批不导', () => {
  // 第四种 gapYear(D-223):配 2026、2028 漏 2027 → 2027 年的日期不许静默套 2026。
  const GAP = cfgWith([['2026-02-17', 'HORSE'], ['2028-01-26', 'MONKEY']]);
  const cases: [string, ReturnType<typeof cfgWith>, string, 'unconfigured' | 'beforeAll' | 'yearAhead' | 'gapYear', RegExp][] = [
    ['一条没配', cfgWith([]), '2026-03-01', 'unconfigured', /2026 年/],
    ['早于所有年界', CFG, '2025-06-01', 'beforeAll', /起点早于 2025-06-01 的年界/],
    ['漏配这一年', CFG, '2028-03-01', 'yearAhead', /2028 年/],
    ['中间缺一年', GAP, '2027-06-01', 'gapYear', /开奖日期 2027-06-01 落在「2026-02-17 起的马年」与「2028-01-26 起的猴年」之间/],
    // 补充 PRD year-mapping-gap:缺年那一年的头约 30 天(离马年年界 353~385 天)原判据判不出来,导入同样要拒
    ['中间缺一年 · 头一个月', GAP, '2027-02-20', 'gapYear', /开奖日期 2027-02-20 落在「2026-02-17 起的马年」与「2028-01-26 起的猴年」之间/],
  ];
  for (const [name, cfg, day, reason, year] of cases) {
    const r = requireYearMapping(cfg, day);
    assert.equal(r.ok ? 'ok' : r.reason, reason, `前置:${name} 应当走到 ${reason}`);
    const p = run([L('x', day), L('y', '2026-03-05')].join('\n'), { cfg });
    assert.equal(p.ok, false, `${name}(${day})整批不该能导`);
    assert.ok(!r.ok && p.rows[0].errors.includes(r.message), `${name}:原因应原样是 requireYearMapping 的那句话,实为 ${p.rows[0].errors.join(';')}`);
    assert.match(p.rows[0].errors.join(), year, `${name}:原因要说清补哪一条`);
    assert.equal(p.rows[0].zodiacYear, null, `${name}:没配就不许给出任何生肖年`);
  }
  // 反方向:把缺的那一年补上,同一行立刻可导、生肖年取补上的那条
  const filled = cfgWith([['2026-02-17', 'HORSE'], ['2027-02-06', 'GOAT'], ['2028-01-26', 'MONKEY']]);
  const back = run(L('x', '2027-06-01'), { cfg: filled });
  assert.equal(back.ok, true, JSON.stringify(back.rows[0].errors));
  assert.equal(back.rows[0].zodiacYear, 'GOAT');
});

test('接线:导入逐行的生肖年只许来自 requireYearMapping(源码层,拆掉改成别的来源必红)', () => {
  const src = readFileSync('src/lib/lotteryHistorySpec.ts', 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  const fn = regionFrom(src, 'export function checkHistoryLines(', 'export function summarizeHistory(', '导入逐行判定');
  assert.match(fn, /const mapped = requireYearMapping\(ctx\.cfg, l\.drawDate\);/, '逐行判定没有调 requireYearMapping(ctx.cfg, 开奖日期)');
  assert.match(fn, /if \(mapped\.ok\) zodiacYear = mapped\.zodiacYear;\s*else errors\.push\(mapped\.message\);/,
    '生肖年没取 requireYearMapping 的结果,或没配时没把它那句话当错误 —— 导入历史会与正式期次两套来源');
  const assigns = fn.match(/\bzodiacYear\s*=(?!=)/g) ?? [];
  assert.equal(assigns.length, 1, `逐行判定里给 zodiacYear 赋值的地方应当只有一处(来自 mapped),实际 ${assigns.length} 处`);
  assert.doesNotMatch(src, /resolveYearMapping(ByDay)?\(/, '纯层用了宽容版年份解析 —— 没配时会静默套一个年份,而 D-222 要的是拒导');
});

test('春节日期表已删除:仓库代码里不再有它的引用(D-222)', () => {
  const needle = ['lunar', 'NewYear'].join(''); // 拆开写,免得本文件自己命中
  const files = repoFiles(/^(src|test|scripts|prisma)\/.*\.(ts|tsx|mts|mjs|js|prisma)$/);
  assert.ok(files.length >= 300, `扫描面塌了(只拿到 ${files.length} 个文件)`);
  assert.ok(files.includes('src/lib/lotteryHistorySpec.ts'), '前置:扫描面里没有导入纯层');
  const hits = files.filter((f) => readFileSync(f, 'utf8').includes(needle));
  assert.deepEqual(hits, [], `这些文件还引用着已删除的春节日期表:${hits.join('、')}`);
});

// ── 其它 ────────────────────────────────────────────────────────────────
test('审计的期号范围按开奖日期取最早 / 最晚', () => {
  assert.deepEqual(historyIssueRange([{ issue: 'b', drawDate: '2026-03-05' }, { issue: 'a', drawDate: '2026-03-01' }, { issue: 'c', drawDate: '2026-03-09' }]), { from: 'a', to: 'c' });
  assert.equal(historyIssueRange([]), null);
});

test('权限:写 = 录号或建期;读 = 三种任一;只有审核权 = 只读', () => {
  const as = (...perms: string[]) => lotteryHistoryAccess((k) => perms.includes(k));
  assert.deepEqual(as('lottery.review'), { canRead: true, canWrite: false });
  assert.deepEqual(as('lottery.enter'), { canRead: true, canWrite: true });
  assert.deepEqual(as('lottery.manage'), { canRead: true, canWrite: true });
  assert.deepEqual(as('users.manage'), { canRead: false, canWrite: false });
});

// ── 玩家端合并(PRD §3.1.4 · §8 勘误)─────────────────────────────────────
const real = (issue: string, drawDate: string, settledAt: string, zodiacYear = 'HORSE'): PlayerRecentDraw => ({
  issue, drawDate, zodiacYear, normals: [1, 2, 3, 4, 5, 6], special: 7, settledAt: new Date(settledAt), wuxing: null,
});
const imp = (issue: string, drawDate: string, zodiacYear = 'HORSE'): PlayerImportedRow => ({
  issue, drawDate, zodiacYear, drawNumbers: [11, 12, 13, 14, 15, 16], specialNumber: 17,
});

test('合并:同一天以已结算正式期次为准(期号写法不同也判得出),其余按开奖日期插入', () => {
  const r = [real('2026-100', '2026-09-10', '2026-09-10T14:00:00Z'), real('2026-099', '2026-09-08', '2026-09-08T14:00:00Z'), real('2026-098', '2026-09-05', '2026-09-05T14:00:00Z')];
  const h = [imp('26/101', '2026-09-12'), imp('26/099', '2026-09-08'), imp('26/100x', '2026-09-09'), imp('26/090', '2026-09-01')];
  const out = mergeRecentWithHistory(r, h);
  assert.deepEqual(out.map((d) => d.issue), ['26/101', '2026-100', '26/100x', '2026-099', '2026-098', '26/090']);
  assert.ok(!out.some((d) => d.issue === '26/099'), '与正式期次同一天的导入行不显示');
  const x = out.find((d) => d.issue === '26/101')!;
  assert.equal(x.settledAt, null, '导入行 settledAt 为空');
  assert.deepEqual([x.normals, x.special], [[11, 12, 13, 14, 15, 16], 17]);
});

test('合并:正式期次之间的先后一个不动(存量期退到 closeAt 那天时顺序可能不单调)', () => {
  const r = [real('A', '2026-09-10', '2026-09-10T14:00:00Z'), real('B', '2026-09-11', '2026-09-01T14:00:00Z'), real('C', '2026-09-08', '2026-09-08T14:00:00Z')];
  assert.deepEqual(mergeRecentWithHistory(r, [imp('X', '2026-09-09')]).map((d) => d.issue), ['A', 'B', 'X', 'C']);
});

test('合并:最多 30 期;没有导入历史时原样返回', () => {
  const day = (i: number) => new Date(Date.UTC(2025, 0, 1 + i * 2)).toISOString().slice(0, 10);
  const uniq = Array.from({ length: 45 }, (_, i) => imp(`h${i}`, day(i)));
  assert.ok(uniq.length > PLAYER_RECENT_LIMIT, '前置:夹具要多于 30 期');
  assert.equal(mergeRecentWithHistory([], uniq).length, PLAYER_RECENT_LIMIT);
  const r = [real('A', '2026-09-10', '2026-09-10T14:00:00Z')];
  assert.equal(mergeRecentWithHistory(r, []), r, '没有导入历史 → 同一个数组,不改既有行为');
});

test('合并接进响应体:导入行的生肖年直接用快照,不按当前配置重算(快照不回算)', () => {
  // 运营后来把年界改成 2026-01-01 马年:当前配置会把 2026-01-27 算作马年,而这一行导入时存的是蛇年。
  const cfg = cfgWith([['2026-01-01', 'HORSE']]);
  const payload = playerDrawsPayload({
    cfg, draw: null, recent: [], pendingPrev: null, now: new Date('2026-09-13T00:00:00Z'),
    imported: [imp('26/010', '2026-01-27', 'SNAKE')],
  });
  assert.equal(payload.recent.length, 1);
  assert.equal(payload.recent[0].zodiacYear, 'SNAKE', '导入行的生肖年是导入那一刻的快照,改年界后不回算(D-222)');
});

test('接线:玩家接口另取导入历史并交给合并,且不改 recentSettled', () => {
  const route = readFileSync('src/app/api/lottery/draws/route.ts', 'utf8');
  assert.match(route, /historyForPlayer\(user\.tenantId/, '玩家接口没取导入历史 —— 合并函数写对了也不会生效');
  const call = regionFrom(route, 'playerDrawsPayload({', '})', '玩家接口 → playerDrawsPayload 调用点');
  assert.match(call, /\bimported\b/, '取到的导入历史没传进 playerDrawsPayload');
  const lottery = readFileSync('src/lib/lottery.ts', 'utf8');
  assert.doesNotMatch(lottery, /lotteryHistoryDraw|LotteryHistoryDraw/, 'lottery.ts 不许读写导入历史(PRD §5:T15 不碰 lottery.ts)');
});

// ── 后台「历史开奖」列表 = 已结算正式期次 ∪ 导入历史(2026-09-26 PO 选「合并列表」)────────────
// 原缺陷:这张表只列导入行,正常录号结算的期次在开奖管理页看不到。两个方向都断:正式期次必须出现;
// 被覆盖的导入行**不许**被剔掉(后台要能改 / 删它)—— 只断前一个方向的话,照抄玩家端剔除逻辑照样绿。
const drawIn = (id: string, date: string, issue = id): AdminHistoryDrawIn => ({
  id, issue, drawDate: date, normals: [1, 2, 3, 4, 5, 6], special: 7, zodiacYear: 'HORSE', settledAt: new Date(`${date}T14:00:00Z`),
});
const impIn = (id: string, date: string, issue = id): AdminHistoryImportIn => ({
  id, issue, drawDate: date, normals: [1, 2, 3, 4, 5, 6], special: 7, zodiacYear: 'HORSE', updatedBy: 'ops@x', updatedAt: new Date('2026-09-01T00:00:00Z'),
});

test('后台列表:正式期次与导入行都在,按开奖日期倒序;同一天正式在前、被覆盖的导入行留着并标出', () => {
  const rows = mergeAdminHistory(
    [drawIn('d2', '2026-09-25', '2026-105'), drawIn('d1', '2026-09-23', '2026-104')],
    [impIn('h1', '2026-09-20', '26/103'), impIn('h2', '2026-09-23', '26/104')],
  );
  assert.deepEqual(rows.map((r) => `${r.source}:${r.id}`), ['draw:d2', 'draw:d1', 'import:h2', 'import:h1']);
  assert.deepEqual(rows.map((r) => r.coveredByReal), [false, false, true, false], '只有与正式期次同一天的导入行被标「已被真实期次覆盖」');
  assert.equal(rows[0].updatedBy, null, '正式期次不展示修改人');
  assert.equal(rows[0].updatedAt?.toISOString(), '2026-09-25T14:00:00.000Z', '正式期次的时间格 = 结算时间');
});

test('后台列表:没有导入历史时只列正式期次(原缺陷:这时整张表是空的);没有正式期次时与原先一致', () => {
  const onlyDraws = mergeAdminHistory([drawIn('d1', '2026-09-23')], []);
  assert.deepEqual(onlyDraws.map((r) => r.source), ['draw']);
  const onlyImports = mergeAdminHistory([], [impIn('a', '2026-09-01', '26/001'), impIn('b', '2026-09-03', '26/002')]);
  assert.deepEqual(onlyImports.map((r) => r.id), ['b', 'a']);
  assert.ok(onlyImports.every((r) => !r.coveredByReal));
});

test('后台列表:正式期次之间保持传入顺序(同一天两期按结算时刻,由取数端排好)', () => {
  const rows = mergeAdminHistory([drawIn('late', '2026-09-23'), drawIn('early', '2026-09-23')], []);
  assert.deepEqual(rows.map((r) => r.id), ['late', 'early']);
});

test('接线:后台列表服务只取 SETTLED 期次并交给合并函数', () => {
  const svc = readFileSync('src/lib/lotteryHistory.ts', 'utf8');
  const fn = regionFrom(svc, 'export async function listHistoryDraws(', '\n}\n', 'lotteryHistory.listHistoryDraws');
  assert.match(fn, /lotteryDraw\.findMany\(\{\s*where: \{ tenantId, lotteryCode, status: 'SETTLED' \}/, '后台列表没取已结算正式期次(或放进了非 SETTLED 的期)');
  assert.match(fn, /mergeAdminHistory\(/, '后台列表没走合并口径 mergeAdminHistory');
});
