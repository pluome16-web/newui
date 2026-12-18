import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  zodiacOf, colorOf, judgeBet, combinations,
  expandLianma, expandLianxiao, expandLianwei, lianweiOddsKey,
  lianOdds, lianComboOdds, roadCells, bigRoad,
  DEFAULT_WUXING_HORSE, numbersOfZodiac, PLAY_CODES,
  type DrawResult, type Mappings,
} from '../src/lib/lotteryRules';
import { defaultLotteryConfig, oddsSnapshotForBet, validateDrawPlays, requiredOddsKeys, normalizeYearMappings, resolveYearMapping } from '../src/lib/lotteryConfig';

const M: Mappings = { zodiacYear: 'HORSE', wuxing: DEFAULT_WUXING_HORSE };
const j = (play: string, option: string, draw: DrawResult, detail?: Record<string, unknown>, odds = 10000) =>
  judgeBet({ play, option, detail, oddsMilli: odds }, draw, M).outcome;

// ── 生肖推导 ──────────────────────────────────────────────
test('zodiacOf: 马年 01/13/25/37/49=马, 05=虎, 07=鼠', () => {
  for (const n of [1, 13, 25, 37, 49]) assert.equal(zodiacOf(n, 'HORSE'), 'HORSE', `${n}`);
  assert.equal(zodiacOf(5, 'HORSE'), 'TIGER');
  assert.equal(zodiacOf(7, 'HORSE'), 'RAT');
  assert.equal(zodiacOf(6, 'HORSE'), 'OX');
  assert.equal(zodiacOf(12, 'HORSE'), 'GOAT');
  assert.deepEqual(numbersOfZodiac('HORSE', 'HORSE'), [1, 13, 25, 37, 49]);
});

test('12 玩法目录齐全', () => {
  assert.equal(PLAY_CODES.length, 12);
  for (const c of ['tema', 'liangmian', 'texiao', 'touwei', 'wuxing', 'sebo', 'banbo', 'zhengma', 'zhengmate', 'lianma', 'lianxiao', 'lianwei'])
    assert.ok(PLAY_CODES.includes(c), c);
});

// ── 特码 ──────────────────────────────────────────────────
test('特码:直选命中,含 49', () => {
  const d: DrawResult = { normals: [1, 2, 3, 4, 5, 6], special: 7 };
  assert.equal(j('tema', '07', d), 'WON');
  assert.equal(j('tema', '08', d), 'LOST');
  assert.equal(j('tema', '49', { normals: [1, 2, 3, 4, 5, 6], special: 49 }), 'WON'); // 49 无和局
});

// ── 特码两面(10 项)+ 49 和局 ────────────────────────────
test('特码两面:大小单双/半特/家野肖', () => {
  const d31: DrawResult = { normals: [1, 2, 3, 4, 5, 6], special: 31 }; // 大单, 蓝波, 鼠
  assert.equal(j('liangmian', 'BIG', d31), 'WON');
  assert.equal(j('liangmian', 'SMALL', d31), 'LOST');
  assert.equal(j('liangmian', 'ODD', d31), 'WON');
  assert.equal(j('liangmian', 'BIG_ODD', d31), 'WON');
  assert.equal(j('liangmian', 'BIG_EVEN', d31), 'LOST');
  assert.equal(j('liangmian', 'WILD', d31), 'WON'); // 鼠=野肖
  assert.equal(j('liangmian', 'HOME', d31), 'LOST');
  const d12: DrawResult = { normals: [1, 2, 3, 4, 5, 6], special: 12 }; // 小双, 羊(家肖)
  assert.equal(j('liangmian', 'SMALL_EVEN', d12), 'WON');
  assert.equal(j('liangmian', 'HOME', d12), 'WON'); // 羊=家肖
});

test('特码两面:开 49 → 十项全部和局', () => {
  const d49: DrawResult = { normals: [1, 2, 3, 4, 5, 6], special: 49 };
  for (const o of ['BIG', 'SMALL', 'ODD', 'EVEN', 'BIG_ODD', 'BIG_EVEN', 'SMALL_ODD', 'SMALL_EVEN', 'HOME', 'WILD'])
    assert.equal(j('liangmian', o, d49), 'DRAWN', o);
});

// ── 特肖 ──────────────────────────────────────────────────
test('特肖:49 无和局,投马中奖', () => {
  const d49: DrawResult = { normals: [1, 2, 3, 4, 5, 6], special: 49 };
  assert.equal(j('texiao', 'HORSE', d49), 'WON');
  assert.equal(j('texiao', 'RAT', d49), 'LOST');
  assert.equal(j('texiao', 'RAT', { normals: [1, 2, 3, 4, 5, 6], special: 7 }), 'WON');
});

// ── 头尾 ──────────────────────────────────────────────────
test('特码头尾:49 → 4头/9尾正常判定', () => {
  const d49: DrawResult = { normals: [1, 2, 3, 4, 5, 6], special: 49 };
  assert.equal(j('touwei', 'H4', d49), 'WON');
  assert.equal(j('touwei', 'T9', d49), 'WON');
  assert.equal(j('touwei', 'H0', d49), 'LOST');
  assert.equal(j('touwei', 'H0', { normals: [1, 2, 3, 4, 5, 6], special: 1 }), 'WON'); // 01→0头
  assert.equal(j('touwei', 'T0', { normals: [1, 2, 3, 4, 5, 6], special: 10 }), 'WON'); // 10→0尾
});

// ── 五行 ──────────────────────────────────────────────────
test('特码五行:49∈火,无和局', () => {
  const d49: DrawResult = { normals: [1, 2, 3, 4, 5, 6], special: 49 };
  assert.equal(j('wuxing', 'FIRE', d49), 'WON');
  assert.equal(j('wuxing', 'GOLD', d49), 'LOST');
  assert.equal(j('wuxing', 'GOLD', { normals: [1, 2, 3, 4, 5, 6], special: 4 }), 'WON');
});

// ── 色波 ──────────────────────────────────────────────────
test('特码色波:49 和局(用户拍板)', () => {
  const d49: DrawResult = { normals: [1, 2, 3, 4, 5, 6], special: 49 };
  assert.equal(j('sebo', 'GREEN', d49), 'DRAWN'); // 49 属绿波但和局
  assert.equal(j('sebo', 'RED', d49), 'DRAWN');
  assert.equal(colorOf(1), 'RED');
  assert.equal(j('sebo', 'RED', { normals: [1, 2, 3, 4, 5, 6], special: 1 }), 'WON');
});

// ── 半波 ──────────────────────────────────────────────────
test('特码半波:色+形态均相符;49 和局', () => {
  const d34: DrawResult = { normals: [1, 2, 3, 4, 5, 6], special: 34 }; // 红波, 大, 双
  assert.equal(j('banbo', 'RED_BIG', d34), 'WON');
  assert.equal(j('banbo', 'RED_EVEN', d34), 'WON');
  assert.equal(j('banbo', 'RED_ODD', d34), 'LOST');
  assert.equal(j('banbo', 'BLUE_BIG', d34), 'LOST');
  assert.equal(j('banbo', 'GREEN_BIG', { normals: [1, 2, 3, 4, 5, 6], special: 49 }), 'DRAWN');
});

// ── 正码 / 正码特 ─────────────────────────────────────────
test('正码:∈6正码,特码不算', () => {
  const d: DrawResult = { normals: [1, 13, 25, 37, 5, 6], special: 7 };
  assert.equal(j('zhengma', '13', d), 'WON');
  assert.equal(j('zhengma', '07', d), 'LOST'); // 07 是特码,不算正码
});

test('正码特:位置按开出顺序', () => {
  const d: DrawResult = { normals: [1, 2, 3, 4, 5, 6], special: 7 };
  assert.equal(j('zhengmate', 'P1:01', d), 'WON');
  assert.equal(j('zhengmate', 'P1:02', d), 'LOST');
  assert.equal(j('zhengmate', 'P6:06', d), 'WON');
  assert.equal(j('zhengmate', 'P3:03', d), 'WON');
  assert.equal(j('zhengmate', 'P3:04', d), 'LOST'); // 号对位置不对
});

// ── 连码 ──────────────────────────────────────────────────
test('连码:二全中 / 三全中 / 特串', () => {
  const d: DrawResult = { normals: [6, 7, 8, 20, 30, 40], special: 12 };
  assert.equal(j('lianma', '2ALL:06+07', d), 'WON'); // 两个都是正码
  assert.equal(j('lianma', '2ALL:06+12', d), 'LOST'); // 一正一特不算
  assert.equal(j('lianma', '3ALL:06+07+08', d), 'WON');
  assert.equal(j('lianma', '3ALL:06+07+12', d), 'LOST'); // 含特码不算
  assert.equal(j('lianma', 'TE2:06+12', d), 'WON'); // 一正码(06)+特码(12)
  assert.equal(j('lianma', 'TE2:06+07', d), 'LOST'); // 两正码不算特串
});

test('连码:三中二 双档(中二/中三)', () => {
  const d: DrawResult = { normals: [6, 7, 8, 20, 30, 40], special: 12 };
  const detail = { odds2: 7500, odds3: 150000 };
  // 命中 2 个正码(06,07),08 不在 → 中二
  const r2 = judgeBet({ play: 'lianma', option: '3OF2:06+07+09', detail, oddsMilli: 7500 }, d, M);
  assert.equal(r2.outcome, 'WON');
  assert.equal(r2.oddsMilli, 7500);
  // 命中 3 个正码 → 中三
  const r3 = judgeBet({ play: 'lianma', option: '3OF2:06+07+08', detail, oddsMilli: 7500 }, d, M);
  assert.equal(r3.outcome, 'WON');
  assert.equal(r3.oddsMilli, 150000);
  // 命中 1 个 → 输
  assert.equal(judgeBet({ play: 'lianma', option: '3OF2:06+09+10', detail, oddsMilli: 7500 }, d, M).outcome, 'LOST');
});

// ── 连肖 / 连尾 ───────────────────────────────────────────
test('连肖:7 号生肖集合含全部所选肖;同肖多现只一次', () => {
  // normals 06(牛)07(鼠)08(猪)20(猪)30(牛)40(兔), special 12(羊)
  const d: DrawResult = { normals: [6, 7, 8, 20, 30, 40], special: 12 };
  assert.equal(j('lianxiao', 'LX1:RAT', d), 'WON'); // 07=鼠
  assert.equal(j('lianxiao', 'LX2:OX+PIG', d), 'WON'); // 牛+猪都在
  assert.equal(j('lianxiao', 'LX2:OX+RABBIT', d), 'WON'); // 牛(06/30)+兔(40)都在
  assert.equal(j('lianxiao', 'LX2:OX+TIGER', d), 'LOST'); // 无虎
  assert.equal(j('lianxiao', 'LX2:OX+DRAGON', d), 'LOST'); // 无龙
});

test('连尾:7 号个位集合含全部所选尾;含0尾档', () => {
  const d: DrawResult = { normals: [6, 7, 8, 9, 10, 11], special: 12 }; // 尾 6,7,8,9,0,1,2
  assert.equal(j('lianwei', 'LW2:1+2', d), 'WON');
  assert.equal(j('lianwei', 'LW3:0+1+2', d), 'WON');
  assert.equal(j('lianwei', 'LW2:3+4', d), 'LOST');
  assert.equal(lianweiOddsKey(2, [0, 7]), 'LW2_Z'); // 含 0 尾
  assert.equal(lianweiOddsKey(2, [1, 7]), 'LW2');
});

// ── 连肖/连尾 逐选项赔率 + 组合最低赔率(2026-07-14 模型)──
test('连肖/连尾:组合结算赔率 = 成员最低;旧快照回退档位键', () => {
  // 新键:LX2 牛 4720 / 马 4020 → 组合按 4020
  const oddsNew = { 'LX2:OX': 4720, 'LX2:HORSE': 4020, 'LW3:0': 7250, 'LW3:1': 7200, 'LW3:5': 7200 };
  assert.equal(lianComboOdds(oddsNew, 'LX', 2, ['OX', 'HORSE']), 4020);
  assert.equal(lianComboOdds(oddsNew, 'LW', 3, ['0', '1', '5']), 7200); // 含0取min(用户拍板)
  assert.equal(lianComboOdds(oddsNew, 'LX', 2, ['OX', 'RAT']), 0); // 鼠未配 → 整注不可下
  // 旧快照(仅档位键)回退:LX2=7000;LW3=18000 / LW3_Z=24000(0 尾成员回退含0档)
  const oddsOld = { LX2: 7000, LW3: 18000, LW3_Z: 24000 };
  assert.equal(lianOdds(oddsOld, 'LX', 2, 'OX'), 7000);
  assert.equal(lianComboOdds(oddsOld, 'LX', 2, ['OX', 'HORSE']), 7000);
  assert.equal(lianComboOdds(oddsOld, 'LW', 3, ['1', '2', '5']), 18000);
  assert.equal(lianComboOdds(oddsOld, 'LW', 3, ['0', '1', '5']), 18000); // min(24000,18000,18000)
});

test('默认配置:连肖当年肖打折、连尾 0 尾高配;快照走 min 规则', () => {
  const cfg = defaultLotteryConfig('HORSE');
  const lx = cfg.plays.lianxiao.odds;
  assert.equal(lx['LX2:OX'], 4720);
  assert.ok(lx['LX2:HORSE'] < lx['LX2:OX'], '当年肖(马)默认低于其他肖');
  const lw = cfg.plays.lianwei.odds;
  assert.ok(lw['LW3:0'] > lw['LW3:1'], '0 尾默认高于其他尾');
  // 快照:二连肖 牛+马 → 取马(低);三连尾 1+2+5 → 常规档
  const s1 = oddsSnapshotForBet(cfg, 'lianxiao', 'LX2:OX+HORSE');
  assert.equal(s1.oddsMilli, lx['LX2:HORSE']);
  const s2 = oddsSnapshotForBet(cfg, 'lianwei', 'LW3:1+2+5');
  assert.equal(s2.oddsMilli, lw['LW3:1']);
});

// ── 组合展开 ──────────────────────────────────────────────
test('组合数学:C(n,k) 正确', () => {
  assert.equal(combinations([1, 2, 3, 4], 2).length, 6);
  assert.equal(combinations([1, 2, 3, 4, 5], 3).length, 10);
  // 二连尾选 0/1/2/3 → 6 注(用户举例)
  assert.equal(expandLianwei(2, [0, 1, 2, 3]).length, 6);
  assert.deepEqual(expandLianma('2ALL', [5, 17]), ['2ALL:05+17']);
  assert.equal(expandLianma('3OF2', [1, 2, 3, 4]).length, 4); // C(4,3)
  assert.deepEqual(expandLianxiao(1, ['HORSE']), ['LX1:HORSE']);
});

// ── 路单(玩家端右栏) ──────────────────────────────────────
test('路单:大小/单双/家野肖三条路,49 不计入大小与单双', () => {
  // 30=大双(野:30→? 见下)、07=小单、49=和局、01=小单
  const r = roadCells([30, 7, 49, 1].map((special) => ({ special, zodiacYear: 'HORSE' })));
  assert.deepEqual(r.size.map((c) => c.label), ['大', '小', '小']);   // 49 被跳过
  assert.deepEqual(r.parity.map((c) => c.label), ['双', '单', '单']); // 49 被跳过
  assert.equal(r.home.length, 4);                                     // 家野肖对 49 仍有结果
  assert.equal(r.home[3].label, '家');                                 // 马年 01=马 → 家肖
});

test('路单:家野肖按每一期自己的生肖年判 —— 跨年两期同一个特码,各按各的年份', () => {
  // 特码 02:马年 = 蛇(野肖);羊年 = 马(家肖)。按单一年份判的话两格必然同色。
  assert.equal(zodiacOf(2, 'HORSE'), 'SNAKE');
  assert.equal(zodiacOf(2, 'GOAT'), 'HORSE');
  const r = roadCells([{ special: 2, zodiacYear: 'HORSE' }, { special: 2, zodiacYear: 'GOAT' }]);
  assert.deepEqual(r.home.map((c) => c.label), ['野', '家'], '家野肖没有按每期自己的生肖年判');
  // 大小 / 单双与年份无关,不受影响
  assert.deepEqual(r.size.map((c) => c.label), ['小', '小']);
});

test('路单:大路排布——同结果向下堆叠,变则换列,列满 6 换列', () => {
  const cells = ['大', '大', '小', '大', '大', '大', '大', '大', '大', '大'].map((label) => ({ label, side: 'A' as const }));
  const cols = bigRoad(cells);
  assert.equal(cols.length, 4);            // [大大] [小] [大×6] [大]
  assert.equal(cols[0].length, 2);
  assert.equal(cols[1].length, 1);
  assert.equal(cols[2].length, 6);         // 列满换列
  assert.equal(cols[3].length, 1);
});

// ── 开盘前赔率校验 ────────────────────────────────────────
test('开盘校验:默认模板完整 → 无问题', () => {
  const cfg = defaultLotteryConfig('HORSE');
  assert.deepEqual(validateDrawPlays(cfg.plays, 'HORSE'), []);
});

test('开盘校验:漏配赔率 / 限额倒挂 / 无启用玩法 都拦下', () => {
  const cfg = defaultLotteryConfig('HORSE');
  // 漏一个正码特位置的赔率(6×49 最容易漏)
  const p1 = JSON.parse(JSON.stringify(cfg.plays));
  p1.zhengmate.odds['P3:07'] = 0;
  const i1 = validateDrawPlays(p1, 'HORSE');
  assert.equal(i1.length, 1);
  assert.equal(i1[0].play, 'zhengmate');
  assert.match(i1[0].message, /P3:07/);

  // 限额倒挂
  const p2 = JSON.parse(JSON.stringify(cfg.plays));
  p2.tema.minCents = 5000; p2.tema.maxCents = 100;
  assert.ok(validateDrawPlays(p2, 'HORSE').some((i) => i.play === 'tema' && /下限大于上限/.test(i.message)));

  // 未启用的玩法漏配赔率不算问题(不卖就不校验)
  const p3 = JSON.parse(JSON.stringify(cfg.plays));
  p3.zhengmate.enabled = false; p3.zhengmate.odds = {};
  assert.deepEqual(validateDrawPlays(p3, 'HORSE'), []);

  // 一个玩法都没启用
  const p4 = JSON.parse(JSON.stringify(cfg.plays));
  for (const k of Object.keys(p4)) p4[k].enabled = false;
  assert.equal(validateDrawPlays(p4, 'HORSE').length, 1);
});

test('开盘校验:必需赔率键集 = 默认表键集(新增档位不会漏校验)', () => {
  assert.equal(requiredOddsKeys('zhengmate', 'HORSE').length, 6 * 49);
  assert.equal(requiredOddsKeys('lianxiao', 'HORSE').length, 5 * 12);
  assert.equal(requiredOddsKeys('lianwei', 'HORSE').length, 5 * 10);
});

// ── 按农历年映射(生肖/五行按年 + 起始时间生效,无兜底单值)────────────────
test('resolveYearMapping:按开奖时刻取 startAt≤该时刻的最新一条', () => {
  const cfg = defaultLotteryConfig('RAT');
  cfg.yearMappings = normalizeYearMappings([
    { startAt: '2026-02-17T00:00:00Z', zodiacYear: 'HORSE', wuxing: { GOLD: [1, 2], WOOD: [], WATER: [], FIRE: [], EARTH: [] } },
    { startAt: '2027-02-06T00:00:00Z', zodiacYear: 'GOAT', wuxing: { GOLD: [3], WOOD: [], WATER: [], FIRE: [], EARTH: [] } },
  ]);
  // 早于所有 startAt → 用最早一年(马年),不看单值 zodiacYear
  assert.equal(resolveYearMapping(cfg, new Date('2026-01-01T00:00:00Z')).zodiacYear, 'HORSE');
  // 落在马年区间
  assert.equal(resolveYearMapping(cfg, new Date('2026-06-01T00:00:00Z')).zodiacYear, 'HORSE');
  // 恰好等于起点(边界含)
  assert.equal(resolveYearMapping(cfg, new Date('2027-02-06T00:00:00Z')).zodiacYear, 'GOAT');
  // 落在羊年区间
  assert.equal(resolveYearMapping(cfg, new Date('2027-08-01T00:00:00Z')).zodiacYear, 'GOAT');
  assert.deepEqual(resolveYearMapping(cfg, new Date('2027-08-01T00:00:00Z')).wuxing.GOLD, [3]);
});

test('resolveYearMapping:一个年份都没配 → 系统硬默认马年', () => {
  const cfg = defaultLotteryConfig('RAT'); // 单值即便是鼠也不用
  cfg.yearMappings = [];
  assert.equal(resolveYearMapping(cfg, new Date('2026-06-01T00:00:00Z')).zodiacYear, 'HORSE');
});

test('normalizeYearMappings:过滤非法项 + 按 startAt 升序 + 五行补全五键', () => {
  const out = normalizeYearMappings([
    { startAt: '2027-02-06T00:00:00Z', zodiacYear: 'GOAT', wuxing: { GOLD: [1, 50, 0] } }, // 50/0 越界被过滤
    { startAt: 'not-a-date', zodiacYear: 'HORSE', wuxing: {} }, // 非法时间 → 丢弃
    { startAt: '2026-02-17T00:00:00Z', zodiacYear: 'PIGGY', wuxing: {} }, // 非法生肖 → 丢弃
    { startAt: '2026-02-17T00:00:00Z', zodiacYear: 'HORSE', wuxing: {} },
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[0].zodiacYear, 'HORSE'); // 升序:马年在前
  assert.equal(out[1].zodiacYear, 'GOAT');
  assert.deepEqual(out[1].wuxing.GOLD, [1]); // 越界号码被过滤
  assert.deepEqual(out[0].wuxing.EARTH, []); // 缺失键补空数组
});

// ── tick 的失败必须被数出来(2026-08-11 盘点补)────────────────────────────
//
// `cronDegraded.test.ts` 测的是**判据**:给它 settleErrors=2,它会不会标黄。
// 但判据再对,如果 tick 那两个 catch 是空的,`settleErrors` 就**永远是 0** ——
// 判据正确、却永远等不到非零值,页面照旧恒绿。这正是本项目定义的假绿形态:
// 「护栏在、判定对、没人给它喂事实」。证伪时实测到了:把 catch 改回空的,
// 判据那 5 条守卫**一条都不红**。
//
// `lottery.ts` 带 `server-only`,import 它会让整个测试文件当场中止,所以这里只能
// 钉源码形状 —— 钉的是「catch 里有没有把错误数进计数器」,不是「有没有 catch」。
const LOTTERY_SRC = readFileSync(join(__dirname, '..', 'src/lib/lottery.ts'), 'utf8');

test('tick 的两个 catch 必须留痕,不许再退回空 catch', () => {
  const code = LOTTERY_SRC.replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.ok(/catch \(e\) \{ laneErrors\+\+; note\(e\);/.test(code),
    '开盘失败又变回不留痕了 —— 某个租户彩票停售,而服务状况页是绿的');
  // ⚠️ 勘误(2026-09-18 T05):原来钉的是 `catch (e) { settleErrors++; note(e);`。T05 把结算阶段改成按批轮询,
  // 逐期的 try/catch 挪进了纯层 `lotteryTickSpec.runSettleRound`(抛错 → 调 `onError`,本轮不再给这一期批),
  // tick 里留痕的那一行变成 `onError` 回调。守的事没变:结算失败必须计数 + 留首例。
  // `runSettleRound` 真的在抛错时调 `onError` 由 `test/lotteryTickSpec.test.ts`「出错的期次」那条行为断言钉着。
  assert.ok(/onError: \(_d, e\) => \{ settleErrors\+\+; note\(e\);/.test(code),
    '结算续跑失败又变回不留痕了 —— 玩家奖金没派出去,而服务状况页是绿的');
  // 负向:整个 tick 函数体里不许再出现空 catch。
  const body = code.slice(code.indexOf('export async function runLotteryTick'));
  assert.ok(!/catch \{/.test(body.slice(0, body.indexOf('\n}'))), 'tick 里又出现了空 catch');
});

test('tick 的 summary 必须带齐三个事实字段(判据按名字读它们)', () => {
  // **必须钉在 return 那一行上,不能扫全文** —— 这些名字在 interface 声明里也有,
  // 扫全文的话「从返回值里删掉一个字段」照样绿(第一版就是这么写的,证伪当场没红)。
  const ret = LOTTERY_SRC.slice(LOTTERY_SRC.indexOf('export async function runLotteryTick'));
  const line = ret.slice(ret.lastIndexOf('return {'), ret.indexOf('};', ret.lastIndexOf('return {')) + 2);
  assert.ok(line.startsWith('return {'), 'tick 的 return 语句取不到 —— 锚点变了,这条守卫已经在空转');
  for (const k of ['laneErrors', 'settleErrors', 'staleClosed', 'firstError']) {
    assert.ok(line.includes(k), `tick 的返回值里少了 ${k} —— cronDegraded 按这个名字读,少一个那一路降级永远不触发`);
  }
  assert.ok(/status: 'CLOSED', closeAt: \{ lte:/.test(LOTTERY_SRC),
    'staleClosed 不再按 closeAt 过滤 —— 要么全算超期(永远黄)要么一个都不算(永远绿)');
});
