import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { defaultLotteryConfig, normalizeYearMappings, zodiacNumbers } from '../src/lib/lotteryConfig';
import { DEFAULT_WUXING_HORSE, ZODIAC_RING, wuxingOfNumber } from '../src/lib/lotteryRules';
import {
  playerDrawsPayload, playerRecentDraws, mappingOfDraw, importedRowWuxing,
  type PlayerDrawRow, type PlayerSettledRow,
} from '../src/lib/lotteryPlayerSpec';
import { regionFrom } from './sliceAt';

// 六合彩玩家端:五行 / 生肖一律取期次快照,历史每期按自己的生肖年(盘点 2026-09-11 六合彩 #5 · 战役 T07)。
//
// 缺陷形状:结算读 `LotteryDraw.mappings`(建期按开奖时刻解析的那一年),而玩家接口读配置**顶层**的
// 单值旧字段 `wuxing` / `zodiacYear`,历史各期又都按「当前期的年份」重算生肖。今天不显形(顶层恰好
// 等于马年、库里各期也都在马年);2027-02-06 春节后运营加羊年映射,玩家押「金」看到的号码
// 就不是结算判定的那一组,跨年的旧期生肖标签整体错位。
//
// 这里的夹具刻意让**顶层旧字段 = 马年、快照 / 年份映射 = 羊年**:两者不同,读错一边就红。

// 羊年的五行(测试夹具,只要与马年那份不同即可)。
const WUXING_GOAT: Record<string, number[]> = {
  GOLD: [3, 4, 17, 18, 25, 26, 33, 34, 47, 48], WOOD: [7, 8, 15, 16, 29, 30, 37, 38, 45, 46],
  WATER: [1, 2, 9, 10, 23, 24, 31, 32, 39, 40], FIRE: [5, 6, 13, 14, 21, 22, 35, 36, 43, 44],
  EARTH: [11, 12, 19, 20, 27, 28, 41, 42, 49],
};

// 顶层旧字段停在马年(后台从不更新它);年份映射配了马年与羊年两段。
function cfgFixture() {
  const cfg = defaultLotteryConfig('HORSE', DEFAULT_WUXING_HORSE);
  cfg.enabled = true;
  cfg.yearMappings = normalizeYearMappings([
    { startAt: '2026-02-17T00:00:00Z', zodiacYear: 'HORSE', wuxing: DEFAULT_WUXING_HORSE },
    { startAt: '2027-02-06T00:00:00Z', zodiacYear: 'GOAT', wuxing: WUXING_GOAT },
  ]);
  return cfg;
}

const drawGoat: PlayerDrawRow = {
  id: 'd-goat', issue: '2027-020', drawDate: '2027-03-01', closeAt: new Date('2027-03-01T13:30:00Z'),
  plays: {}, mappings: { zodiacYear: 'GOAT', wuxing: WUXING_GOAT },
};

// `drawDate` 默认给 null:这些夹具代表**回填前的存量期**,正好顺带压住过渡期兜底那条路
// (取不到开奖日期 → 退到该期 closeAt 按 UTC+8 的那一天)。要验新字段的用例自己传。
function settled(issue: string, closeAt: string, special: number, mappings: unknown, drawDate: string | null = null): PlayerSettledRow {
  return { issue, drawDate, closeAt: new Date(closeAt), drawNumbers: [11, 12, 13, 14, 15, 16], specialNumber: special, settledAt: new Date(closeAt), mappings };
}

// ── 行为 ────────────────────────────────────────────────────────────────

test('当前期:五行 / 生肖号码取本期快照(羊年),不取配置顶层旧字段(马年)', () => {
  const cfg = cfgFixture();
  const p = playerDrawsPayload({ cfg, draw: drawGoat, recent: [], pendingPrev: null, now: new Date('2027-03-01T00:00:00Z') });
  assert.equal(p.config.zodiacYear, 'GOAT', '生肖年没有取本期快照');
  assert.deepEqual(p.config.wuxing, WUXING_GOAT, '「特码五行」的号码没有取本期快照 —— 玩家看到的与结算判定不是同一组');
  assert.notDeepEqual(p.config.wuxing, cfg.wuxing, '夹具失效:快照与顶层旧字段必须不同,否则这条证明不了任何事');
  assert.deepEqual(p.config.zodiacNumbers, zodiacNumbers('GOAT'), '生肖玩法的号码没有按本期生肖年算');
  assert.ok(p.config.zodiacNumbers.HORSE.includes(2), '羊年 02 = 马(夹具自检)');
});

test('当前期快照缺键:按这一期自己的 closeAt 解析,不回退到顶层旧字段', () => {
  const cfg = cfgFixture();
  const p = playerDrawsPayload({ cfg, draw: { ...drawGoat, mappings: {} }, recent: [], pendingPrev: null, now: new Date('2026-06-01T00:00:00Z') });
  // closeAt 在羊年;「现在」故意给马年,证明缺键时用的是期次自己的时刻
  assert.equal(p.config.zodiacYear, 'GOAT');
  assert.deepEqual(p.config.wuxing, WUXING_GOAT);
});

test('没有当前期:按「现在」解析年份映射(与建期同一个函数),不取顶层旧字段', () => {
  const cfg = cfgFixture();
  const p = playerDrawsPayload({ cfg, draw: null, recent: [], pendingPrev: null, now: new Date('2027-03-01T00:00:00Z') });
  assert.equal(p.currentDraw, null);
  assert.equal(p.config.zodiacYear, 'GOAT', '没有当前期时读了顶层旧字段(马年),应按现在解析出羊年');
  assert.deepEqual(p.config.wuxing, WUXING_GOAT, '没有当前期时五行读了顶层旧字段');
});

test('历史每期带自己的生肖年:马年期与羊年期各自对,缺键老期按它自己的 closeAt,不用当前期的年份', () => {
  const cfg = cfgFixture();
  const recent = [
    settled('2027-019', '2027-02-27T13:30:00Z', 2, { zodiacYear: 'GOAT', wuxing: WUXING_GOAT }),
    settled('2027-001', '2027-01-05T13:30:00Z', 2, { zodiacYear: 'HORSE', wuxing: DEFAULT_WUXING_HORSE }),
    settled('2026-080', '2026-07-20T13:30:00Z', 2, {}), // 快照缺键的老期
  ];
  const p = playerDrawsPayload({ cfg, draw: drawGoat, recent, pendingPrev: null, now: new Date('2027-03-01T00:00:00Z') });
  assert.equal(p.config.zodiacYear, 'GOAT', '夹具自检:当前期是羊年');
  assert.deepEqual(p.recent.map((d) => d.zodiacYear), ['GOAT', 'HORSE', 'HORSE'],
    '历史期的生肖年被当前期的年份覆盖了 —— 跨年后旧期的生肖标签会整体错位');
  // 纯函数与响应体同一个结果(响应体没有另算一遍)
  assert.deepEqual(playerRecentDraws(cfg, recent).map((d) => d.zodiacYear), ['GOAT', 'HORSE', 'HORSE']);
});

test('响应体里每一期都有生肖年这一格,且是合法生肖(历史开奖导入要直接填它)', () => {
  const cfg = cfgFixture();
  const recent = [
    settled('2027-019', '2027-02-27T13:30:00Z', 7, { zodiacYear: 'GOAT', wuxing: WUXING_GOAT }),
    settled('2026-080', '2026-07-20T13:30:00Z', 49, {}),
    settled('2026-079', '2026-07-18T13:30:00Z', 1, null),
    settled('2026-078', '2026-07-16T13:30:00Z', 1, { zodiacYear: 'NOT_A_ZODIAC' }),
  ];
  const p = playerDrawsPayload({ cfg, draw: null, recent, pendingPrev: null, now: new Date('2027-03-01T00:00:00Z') });
  assert.equal(p.recent.length, recent.length);
  for (const d of p.recent) {
    assert.ok((ZODIAC_RING as readonly string[]).includes(d.zodiacYear), `第 ${d.issue} 期没有合法的生肖年:${String(d.zodiacYear)}`);
  }
  assert.deepEqual(p.recent.map((d) => d.zodiacYear), ['GOAT', 'HORSE', 'HORSE', 'HORSE']);
});

test('mappingOfDraw:快照合法时原样用快照(与结算读同一份)', () => {
  const cfg = cfgFixture();
  // 时刻在马年,快照写羊年 —— 快照优先(建期后改年份映射不影响已建期次)
  const m = mappingOfDraw(cfg, { zodiacYear: 'GOAT', wuxing: WUXING_GOAT }, '2026-06-01');
  assert.equal(m.zodiacYear, 'GOAT');
  assert.deepEqual(m.wuxing, WUXING_GOAT);
});

// ── 源码守卫:玩家侧不许读配置顶层的 wuxing / zodiacYear ──────────────────
// 滤掉注释(整行 // 与块注释)再判;按函数定位,不是全文件字符串匹配(纪律 ②′)。
// 接受的口子:同一行代码后面跟的行尾注释不滤 —— 行尾注释里写 `cfg.wuxing` 会误红,那是往安全方向错。

function code(path: string): string {
  return readFileSync(path, 'utf8')
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
}

// 读顶层旧字段的三种写法:点号 / 方括号 / 解构。
// `[!?]?` 同时认可选链 `cfg?.` 与非空断言 `cfg!.` —— 第一版只认 `?`,
// 证伪时注入 `cfg!.zodiacYear` 没红(2026-09-11 T07 F4),当场补上。
const TOP_LEVEL_READ: RegExp[] = [
  /\bcfg\s*[!?]?\s*\.\s*(wuxing|zodiacYear)\b/,
  /\bcfg\s*[!?]?\s*\.?\s*\[\s*['"`](wuxing|zodiacYear)['"`]\s*\]/,
  /\{[^{}]*\b(wuxing|zodiacYear)\b[^{}]*\}\s*=\s*(args\.)?cfg\b/,
];

const ROUTE = 'src/app/api/lottery/draws/route.ts';
const SPEC = 'src/lib/lotteryPlayerSpec.ts';

test('守卫:玩家接口 GET 不许读配置顶层的 wuxing / zodiacYear', () => {
  const get = regionFrom(code(ROUTE), 'export async function GET', null, '玩家六合彩接口守卫');
  for (const re of TOP_LEVEL_READ) {
    assert.doesNotMatch(get, re, `玩家接口 ${ROUTE} 又读了配置顶层的旧字段(${re})—— 春节换年后与结算判定不是同一组号码`);
  }
});

test('守卫:玩家首屏组装口径(lotteryPlayerSpec)不许读配置顶层的 wuxing / zodiacYear', () => {
  const src = code(SPEC);
  assert.ok(src.includes('export function playerDrawsPayload'), '守卫失去目标:lotteryPlayerSpec 里找不到 playerDrawsPayload');
  for (const re of TOP_LEVEL_READ) {
    assert.doesNotMatch(src, re, `${SPEC} 读了配置顶层的旧字段(${re})`);
  }
});

test('接线:玩家接口的响应体就是 playerDrawsPayload 的产出,接口里不另拼 config / recent', () => {
  const get = regionFrom(code(ROUTE), 'export async function GET', null, '玩家六合彩接口接线');
  assert.match(get, /return jsonOk\(playerDrawsPayload\(\{[^}]*\bcfg\b[^}]*\bdraw\b[^}]*\brecent\b[^}]*\}\)\)/,
    '玩家接口没有把 playerDrawsPayload 的产出原样返回 —— 纯函数写对、接错地方,故障形态一模一样');
  assert.doesNotMatch(get, /\b(config|recent|wuxing|zodiacNumbers)\s*:/, '玩家接口在纯函数之外又拼了一遍响应字段');
});

// ── 玩家页:四处按每期自己的生肖年画(逐处各钉一条,纪律 ②⁷)─────────────

const PAGE = 'src/app/lottery/[code]/LotteryPlay.tsx';

// 勘误(2026-09-23,手机六合彩照 NFGG H5 设计稿改版):头部「上期」挪进期次卡(`NfggIssueCard`),
// 手机「近期开奖」从页签改成平铺列表,两处的号码都经 `NfggDrawRow` 画。原来钉的锚(头部 h1 / `ResultBall`)已不存在,
// 下面逐处改钉:**两个落点各一条** + `NfggDrawRow` 里正码 / 特码各一条(纪律 ②⁷:合成一条的话漏一处照样绿)。
test('玩家页 · 手机开奖号那一行:正码与特码都按那一期自己的年份与五行', () => {
  const row = regionFrom(code(PAGE), 'function NfggDrawRow(', 'function NfggIssueCard(', '手机开奖号行');
  const balls = row.match(/<NfggBallW\b[^>]*>/g) ?? [];
  assert.equal(balls.length, 2, `开奖号行应有正码 + 特码两处,实际 ${balls.length}`);
  for (const b of balls) {
    assert.match(b, /zodiacYear=\{d\.zodiacYear\}/, `开奖号行:${b} 没有按那一期自己的年份`);
    assert.match(b, /wuxing=\{d\.wuxing\}/, `开奖号行:${b} 没有传那一期自己的五行`);
  }
  const w = regionFrom(code(PAGE), 'function NfggBallW(', 'function NfggDrawRow(', '号码 + 生肖五行');
  assert.match(w, /zodiacOfClient\(n, zodiacYear\)/, '球下的生肖没有按传进来的那一年算');
  assert.match(w, /wuxingOfNumber\(n, wuxing\)/, '球下的五行没有按传进来的那一年的号码表查');
});

test('玩家页 · 头部「上期」(手机期次卡)用的是那一期自己的开奖号行', () => {
  const card = regionFrom(code(PAGE), 'function NfggIssueCard(', 'function tabSections(', '手机期次卡');
  assert.match(card, /<NfggDrawRow d=\{last!\} \/>/, '期次卡「上期」那一行没有用开奖号行(那一期自己的年份)');
});

test('玩家页 · 历史开奖弹窗的每个号码按那一期自己的年份', () => {
  const modal = regionFrom(code(PAGE), 'title="历史开奖"', '</Modal>', '历史开奖弹窗');
  const balls = modal.match(/<ResultBall\b[^>]*>/g) ?? [];
  assert.equal(balls.length, 2, `历史开奖弹窗应有正码 + 特码两处 ResultBall,实际 ${balls.length}`);
  for (const b of balls) assert.match(b, /zodiacYear=\{d\.zodiacYear\}/, `历史开奖弹窗:${b} 没有按那一期自己的年份`);
});

test('玩家页 · 手机近期开奖列表每一期用它自己的开奖号行', () => {
  const board = regionFrom(code(PAGE), 'function SideBoard(', 'function NfggRoad(', '手机近期开奖');
  assert.match(board, /recent\.slice\(0, rn\)\.map\(\(d\) => \([\s\S]*?<NfggDrawRow d=\{d\} \/>/, '手机近期开奖没有按每一期自己的开奖号行画');
});

test('玩家页 · 路单家野肖:每个特码带自己那一期的年份喂给 roadCells', () => {
  const board = regionFrom(code(PAGE), 'function SideBoard(', 'function NfggRoad(', '路单');
  assert.match(board, /roadCells\(\[\.\.\.recent\]\.reverse\(\)\.map\(\(d\) => \(\{ special: d\.special, zodiacYear: d\.zodiacYear \}\)\)\)/,
    '路单没有按每期自己的生肖年喂 roadCells');
});

// ── 号码下面「生肖/五行」(2026-09-14 PO 定)──────────────────────────────
// 五行没有公式、逐年配,所以**每一期必须带自己那一年的五行号码表** —— 只带一份当前期的,
// 跨年后旧期的五行会整体按新年份画错,而生肖是对的(两样来源不同,最难一眼看出来)。

test('号码 → 五行:按给定那一年的号码表查;查不到返回 null(PO 例:马年 11 = 猴/火)', () => {
  assert.equal(wuxingOfNumber(11, DEFAULT_WUXING_HORSE), 'FIRE');
  assert.equal(ZODIAC_RING[(((ZODIAC_RING.indexOf('HORSE') - 10) % 12) + 12) % 12], 'MONKEY', '夹具自检:马年 11 = 猴');
  assert.equal(wuxingOfNumber(11, WUXING_GOAT), 'EARTH', '换一年的号码表,同一个号码的五行应当跟着变');
  assert.equal(wuxingOfNumber(11, null), null, '这一期没有五行号码表时回退了某张默认表 —— 别的年份会被标上马年的五行');
  assert.equal(wuxingOfNumber(11, { GOLD: [], WOOD: [], WATER: [], FIRE: [], EARTH: [] }), null, '那一年五行没填时不许瞎猜一个');
});

test('近期开奖每一期带自己那一年的五行:羊年期取羊年表、马年期取马年表、缺键老期按自己的日期', () => {
  const cfg = cfgFixture();
  const recent = [
    settled('2027-019', '2027-02-27T13:30:00Z', 11, { zodiacYear: 'GOAT', wuxing: WUXING_GOAT }),
    settled('2027-001', '2027-01-05T13:30:00Z', 11, { zodiacYear: 'HORSE', wuxing: DEFAULT_WUXING_HORSE }),
    settled('2026-080', '2026-07-20T13:30:00Z', 11, {}), // 快照缺键的老期 → 按它自己的日期(马年)
  ];
  const p = playerDrawsPayload({ cfg, draw: drawGoat, recent, pendingPrev: null, now: new Date('2027-03-01T00:00:00Z') });
  assert.deepEqual(p.recent.map((d) => d.wuxing), [WUXING_GOAT, DEFAULT_WUXING_HORSE, DEFAULT_WUXING_HORSE],
    '历史期的五行没有按那一期自己的年份 —— 跨年后旧期号码下面的五行会整体画错');
  assert.deepEqual(p.recent.map((d) => wuxingOfNumber(d.special!, d.wuxing)), ['EARTH', 'FIRE', 'FIRE']);
  assert.deepEqual(playerRecentDraws(cfg, recent).map((d) => d.wuxing), p.recent.map((d) => d.wuxing), '响应体另算了一遍五行');
});

// 导入历史行:五行现算(PO 2026-09-14 选 A)。夹具里马年 2026-02-17 起、羊年 2027-02-06 起。
test('导入历史 · 年份对得上:按那一行开奖日期取当年的五行表', () => {
  const cfg = cfgFixture();
  assert.deepEqual(importedRowWuxing(cfg, { drawDate: '2027-03-01', zodiacYear: 'GOAT' }), WUXING_GOAT);
  assert.deepEqual(importedRowWuxing(cfg, { drawDate: '2026-07-01', zodiacYear: 'HORSE' }), DEFAULT_WUXING_HORSE);
});

test('导入历史 · 快照生肖年与现算的对不上(导入后改过年界):不显示五行', () => {
  const cfg = cfgFixture();
  assert.equal(importedRowWuxing(cfg, { drawDate: '2027-03-01', zodiacYear: 'HORSE' }), null,
    '生肖是马年快照、五行却按羊年现算 —— 同一个号码下面会是「这一年的生肖 + 另一年的五行」');
});

test('导入历史 · 那一年五行没填 / 那一年没配:不显示五行,不套默认表', () => {
  const cfg = cfgFixture();
  cfg.yearMappings = normalizeYearMappings([
    { startAt: '2026-02-17T00:00:00Z', zodiacYear: 'HORSE', wuxing: DEFAULT_WUXING_HORSE },
    { startAt: '2027-02-06T00:00:00Z', zodiacYear: 'GOAT', wuxing: { GOLD: [], WOOD: [], WATER: [], FIRE: [], EARTH: [] } },
  ]);
  assert.equal(importedRowWuxing(cfg, { drawDate: '2027-03-01', zodiacYear: 'GOAT' }), null,
    '羊年五行没填,却回退了马年默认表 —— 标出来的五行是错的');
  assert.equal(importedRowWuxing(cfg, { drawDate: '2025-06-01', zodiacYear: 'SNAKE' }), null,
    '那一年没配却给了五行 —— 宽容版会退到最早一年,标出来是另一年的五行');
});

test('导入历史 · 接线:响应体里导入行的五行就是现算的那一份', () => {
  const cfg = cfgFixture();
  const p = playerDrawsPayload({
    cfg, draw: drawGoat, recent: [], pendingPrev: null, now: new Date('2027-03-01T00:00:00Z'),
    imported: [{ issue: '27/020', drawDate: '2027-03-01', drawNumbers: [1, 2, 3, 4, 5, 6], specialNumber: 11, zodiacYear: 'GOAT' }],
  });
  assert.equal(p.recent.length, 1);
  assert.deepEqual(p.recent[0].wuxing, WUXING_GOAT, '导入行的五行没有接进响应体 —— 玩家页会一直显示「生肖/—」');
  assert.equal(wuxingOfNumber(p.recent[0].special!, p.recent[0].wuxing), 'EARTH');
});

test('玩家页 · 开奖球显示「生肖/五行」,五行按传进来的那一期号码表查', () => {
  const ball = regionFrom(code(PAGE), 'function ResultBall(', '\n}', '开奖球');
  assert.match(ball, /wuxingOfNumber\(n, wuxing\)/, '开奖球没有按这一期的五行号码表查五行');
  assert.match(ball, /\{ZODIAC_LABEL\[zodiacOfClient\(n, zodiacYear\)\]\}\/\{wx \? WUXING_LABEL\[wx\] : '—'\}/,
    '开奖球的文字不是「生肖/五行」,或查不到五行时没有占位');
});

test('玩家页 · 历史开奖弹窗的每个号码都传了那一期自己的五行', () => {
  // 勘误(2026-09-23):原来这一条同时钉「历史开奖弹窗 + 近期开奖」两处的 `ResultBall`。手机近期开奖改走 `NfggDrawRow`,
  // 那一半挪到上面「手机开奖号那一行」逐处钉;这里只剩弹窗。
  const modal = regionFrom(code(PAGE), 'title="历史开奖"', '</Modal>', '历史开奖弹窗 · 五行');
  const balls = modal.match(/<ResultBall\b[^>]*>/g) ?? [];
  assert.equal(balls.length, 2, `历史开奖弹窗应有正码 + 特码两处 ResultBall,实际 ${balls.length}`);
  for (const b of balls) assert.match(b, /wuxing=\{d\.wuxing\}/, `历史开奖弹窗:${b} 没有传那一期自己的五行`);
});

test('玩家页不许再读配置里的单一生肖年去画历史', () => {
  const src = code(PAGE);
  assert.doesNotMatch(src, /\bcfg\s*[!?]?\s*\.\s*zodiacYear\b/, '玩家页又拿当前期(配置)的生肖年去画历史开奖');
  assert.doesNotMatch(src, /zodiacYear=\{zodiacYear\}/, '玩家页又把同一个年份传给所有期');
});
