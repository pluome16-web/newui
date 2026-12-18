import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  capBlock, capBlockText, capPlayerLine, capStopsWholeRule, capsDeclared,
  type CapFacts, type CapSpec,
} from '../src/lib/promoCapSpec';
import { regionFrom } from './sliceAt';

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
const facts = (p: Partial<CapFacts> = {}): CapFacts => ({
  dayGrantedCents: 0n, totalGrants: 0, distinctUsers: 0, userAlreadyIn: false, userDayGrantedCents: 0n, ...p,
});

// 每人每日金额上限(2026-09-20,PRD `docs/prd/2026-09-20-stacking-and-per-user-caps.md` §3.3)。
//
// 它与既有的「每日发放上限」**只差两个字、管的是两件事**:那个是整条活动今天最多发多少,
// 这个是**一个人**今天最多拿多少。文档 §4-B「指定渠道加赠」点名要后者 ——
// 怕的是同一个人一天反复充提刷加赠,而活动级上限拦不住他(他一个人就能吃光额度,
// 表现是别的玩家今天什么都拿不到)。

test('① 判定:已拿 + 本笔 > 上限才拦(`>=` 会被最后一笔击穿)', () => {
  const spec: CapSpec = { perUserDailyCapCents: 5000n };
  assert.equal(capBlock(spec, facts({ userDayGrantedCents: 3000n }), 2000n), null,
    '3000 + 2000 = 5000 恰好等于上限,应该放行');
  assert.equal(capBlock(spec, facts({ userDayGrantedCents: 3000n }), 2001n), 'per-user-daily-cap',
    '超了一分也该拦 —— 写成 `已拿 >= 上限` 的话这一笔会照发,运营说好的封顶被击穿');
});

test('② 它与「整条活动每日上限」是两个数,互不影响', () => {
  // 一个人今天拿了很多,但活动整体还没满 → 只该撞**按人**那一档。
  assert.equal(
    capBlock({ dailyCapCents: 100000n, perUserDailyCapCents: 5000n },
      facts({ dayGrantedCents: 6000n, userDayGrantedCents: 5000n }), 1n),
    'per-user-daily-cap');
  // 反过来:活动整体满了,而这个人今天还没拿过 → 该撞**活动级**那一档。
  assert.equal(
    capBlock({ dailyCapCents: 6000n, perUserDailyCapCents: 5000n },
      facts({ dayGrantedCents: 6000n, userDayGrantedCents: 0n }), 1n),
    'daily-cap',
    '两道同时可能满时,先报活动级那一档 —— 它明天自己恢复且与这个玩家无关,'
    + '先报按人那档会让运营去白查某一个人的记录');
});

// ── ③ **最承重的一条**(PRD §5 点名)──────────────────────────────────────

test('③ 撞上它**只跳过这个人**,绝不停掉整轮结算', () => {
  assert.equal(capStopsWholeRule('per-user-daily-cap'), false,
    '一档「按人」的闸落到「停掉整轮」那边 —— 一个人今天拿满,整轮结算对**所有人**停掉,'
    + '账目全对、零报错,只有对账才看得出那一轮少发了几千人');
  // 对照:这两档确实该停整轮(对后面每个候选人都成立,逐个再开事务是白跑几千次)
  assert.equal(capStopsWholeRule('daily-cap'), true);
  assert.equal(capStopsWholeRule('total-grants'), true);
  // 对照:总人数是按人的,老玩家这一轮仍然该拿到钱
  assert.equal(capStopsWholeRule('total-users'), false);
});

test('③′ 这个表态必须是**显式**的,不能靠「新值默认落 false」', () => {
  const src = read('src/lib/promoCapSpec.ts');
  const fn = regionFrom(src, 'export function capStopsWholeRule', '\n}', 'capStopsWholeRule');
  assert.match(fn, /if \(b === 'per-user-daily-cap'\) return false;/,
    '按人那一档没有显式表态 —— 白名单式写法让新值恰好落在安全侧,但那是巧合不是设计:'
    + '下一个人改成「列出 false 的那几档」时它会悄悄翻面');
});

// ── ④ 说得出话:运营与玩家各一句,且不是通用话 ────────────────────────────

test('④ 运营那句话说得出「是哪一档、现在多少」,并说明活动没停', () => {
  const t = capBlockText('per-user-daily-cap',
    { perUserDailyCapCents: 5000n }, facts({ userDayGrantedCents: 5000n }));
  assert.match(t, /\$50\.00/, '没说上限是多少 —— 运营只能把几个数挨个调大试一遍');
  assert.match(t, /按人算/, '没说明这是按人的闸 —— 运营会以为整条活动停了,跑去改配置');
  assert.notEqual(t, capBlockText('daily-cap', { dailyCapCents: 5000n }, facts()),
    '与「活动每日上限」那句话一模一样 = 两档在后台长得没有区别');
});

test('④′ 玩家那句话不许把额度数字抖给他', () => {
  const line = capPlayerLine('per-user-daily-cap');
  assert.ok(line.length > 0);
  assert.doesNotMatch(line, /\d/, '玩家侧那句话里出现了数字 —— 把平台的内部额度暴露成一个可被算计的数');
  assert.notEqual(line, capPlayerLine('daily-cap'), '与「今天名额发完了」同一句 = 玩家分不清是自己拿满了还是活动发完了');
});

// ── ⑤ 配了才走这条路(高频链路不许为没配的活动多付查询)──────────────────

test('⑤ 只配了这一档也要认(否则整条闸路径不走,配了等于没配)', () => {
  assert.equal(capsDeclared({ perUserDailyCapCents: 5000n }), true);
  assert.equal(capsDeclared({ perUserDailyCapCents: 0n }), false, '0 = 不限,不该为它加锁查库');
  assert.equal(capsDeclared({}), false);
});

// ── ⑥ 取数:两个数各查各的,日界只算一次 ──────────────────────────────────

test('⑥ 取数把「这个人今天拿了多少」单独查出来,且与活动级共用同一个日界', () => {
  const src = read('src/lib/promoCaps.ts');
  const fn = regionFrom(src, 'export async function readCapFactsInTx', '\n}', '封顶取数');
  assert.match(fn, /perUserDailyCapCents != null[\s\S]{0,200}userId: a\.userId/,
    '没有按人那次聚合,或没带 userId —— 那会把整条活动的额度当成一个人的');
  assert.match(fn, /const dayStart = periodStartUtc\('day', now, a\.offsetMin\)!/,
    '日界不是单源算一次的 —— 两处各算一次必然错位(#219 的学费)');
  assert.equal((fn.match(/periodStartUtc\(/g) ?? []).length, 1,
    '日界被算了不止一次 —— 两个数会落在不同的「今天」上');
});

// ── ⑦ 试算要建模它,否则运营看到的金额偏高 ────────────────────────────────

test('⑦ 试算建模了这一档(不建模 = 运营看到的人数与金额偏高)', () => {
  const src = read('src/lib/promoDryRunGates.ts');
  assert.match(src, /const capUserDay = new Map<string, bigint>\(\)/,
    '试算没有按人逐日累计 —— 那一档在试算里恒不命中,运营看到的金额比真发的高');
  assert.match(src, /userDayGrantedCents: capUserDay\.get\(`\$\{dayKey\}\|\$\{hit\.userId\}`\) \?\? 0n/,
    '试算没把按人那个数喂进判定');
  assert.match(src, /capUserDay\.set\(`\$\{dayKey\}\|\$\{hit\.userId\}`/,
    '试算发完一笔之后没有累计 —— 同一个人在试算里可以无限拿');
});
