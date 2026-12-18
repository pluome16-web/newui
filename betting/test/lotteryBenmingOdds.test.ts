// 六合彩 · 本命肖赔率跟着本期生肖年走(PRD 2026-09-11-lottery-benming-odds §3 · 战役「六合彩修复」T18)
//
// 三类断言,各守一件会各自出错的事:
//  ① 纯函数行为:同年原样 · 跨年特肖两格与连肖五档互换、其余格逐格不变 · 运营调过的值互换后保留;
//  ② **覆盖面**:「哪些玩法 / 哪些键随生肖年变」由默认赔率在两个年份下的差异**算出来**,
//     与对调函数**实际动了**的逐个比 —— 不许手写清单(将来加一个带本命肖折扣的玩法而忘了对调,当场红);
//  ③ 接线:建期真的调了它,并把结果写进本期快照(纯函数写对、接错地方,故障形态一模一样)。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fnBody } from './sliceAt';
import { defaultLotteryConfig, swapBenmingOdds, PLAY_LIST, type PlayConfig } from '../src/lib/lotteryConfig';
import { ZODIAC_RING } from '../src/lib/lotteryRules';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
/** 滤掉整行注释:守卫要落在真用法上,不能被解释性文字触发(纪律 ②′)。 */
const code = (p: string) => read(p).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

const tpl = (year: string) => defaultLotteryConfig(year).plays;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** 两份玩法赔率之间,逐玩法列出值不同的键(任一侧缺键也算不同)。 */
function diffKeys(a: Record<string, PlayConfig>, b: Record<string, PlayConfig>): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const play of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const oa = a[play]?.odds ?? {}; const ob = b[play]?.odds ?? {};
    for (const k of new Set([...Object.keys(oa), ...Object.keys(ob)])) {
      if (oa[k] !== ob[k]) {
        if (!out.has(play)) out.set(play, new Set());
        out.get(play)!.add(k);
      }
    }
  }
  return out;
}
const fmt = (m: Map<string, Set<string>>) => [...m.entries()].map(([p, ks]) => `${p}[${[...ks].sort().join(',')}]`).sort().join(' · ') || '(无)';

// ── 一、纯函数行为 ─────────────────────────────────────────────────────────

test('同年:本期赔率与模板逐格相等(12 个生肖逐个)', () => {
  for (const y of ZODIAC_RING) {
    const t = tpl(y);
    const before = clone(t);
    assert.deepEqual(swapBenmingOdds(t, y, y), before, `${y} 年模板建 ${y} 年的期,赔率被改动了`);
  }
});

test('模板基准年马、本期羊年:特肖马↔羊、连肖五档各自互换,其余格逐格不变', () => {
  const t = tpl('HORSE');
  const before = clone(t);
  const got = swapBenmingOdds(t, 'HORSE', 'GOAT');
  assert.deepEqual(t, before, '对调函数改动了入参(模板是配置里的那一份,被改就会带进下一期)');

  assert.equal(got.texiao.odds.GOAT, 9500, '特肖:本期羊应当取模板马那一格(9.5)');
  assert.equal(got.texiao.odds.HORSE, 11800, '特肖:本期马应当取模板羊那一格(11.8)');
  for (let n = 1; n <= 5; n++) {
    assert.equal(got.lianxiao.odds[`LX${n}:GOAT`], t.lianxiao.odds[`LX${n}:HORSE`], `连肖${n}:羊没拿到本命肖折扣`);
    assert.equal(got.lianxiao.odds[`LX${n}:HORSE`], t.lianxiao.odds[`LX${n}:GOAT`], `连肖${n}:马的折扣没撤掉`);
  }

  const expectChanged = new Set(['texiao:HORSE', 'texiao:GOAT', ...[1, 2, 3, 4, 5].flatMap((n) => [`lianxiao:LX${n}:HORSE`, `lianxiao:LX${n}:GOAT`])]);
  for (const play of PLAY_LIST) {
    const { odds: oa, ...restA } = t[play];
    const { odds: ob, ...restB } = got[play];
    assert.deepEqual(restB, restA, `${play}:限额 / 开关被对调函数动了`);
    for (const k of Object.keys(oa)) {
      if (expectChanged.has(`${play}:${k}`)) continue;
      assert.equal(ob[k], oa[k], `${play} 的 ${k} 不该变,却从 ${oa[k]} 变成了 ${ob[k]}`);
    }
    assert.deepEqual(Object.keys(ob).sort(), Object.keys(oa).sort(), `${play}:键集变了`);
  }
});

test('运营调过的赔率:互换保住意图,不冲回默认', () => {
  const t = tpl('HORSE');
  t.texiao.odds.HORSE = 9000;        // 运营把本命肖调成 9.0
  t.texiao.odds.RAT = 12345;         // 运营把一个非本命肖调成自定义值
  t.lianxiao.odds['LX3:DOG'] = 17777;
  t.lianxiao.odds['LX2:GOAT'] = 7100; // 新年肖在旧模板里被调过
  const got = swapBenmingOdds(t, 'HORSE', 'GOAT');
  assert.equal(got.texiao.odds.GOAT, 9000, '本命肖那一档的自定义值没跟着挪到新年肖');
  assert.equal(got.texiao.odds.HORSE, 11800);
  assert.equal(got.texiao.odds.RAT, 12345, '非本命肖的自定义值被动了');
  assert.equal(got.lianxiao.odds['LX3:DOG'], 17777, '连肖非本命肖的自定义值被动了');
  assert.equal(got.lianxiao.odds['LX2:HORSE'], 7100, '新年肖原来那格的自定义值没挪到旧年肖');
});

test('全组合:任选基准年 T 与本期年 Y,对调默认模板 = 按 Y 年算的默认模板(12 × 12)', () => {
  for (const T of ZODIAC_RING) for (const Y of ZODIAC_RING) {
    const got = swapBenmingOdds(tpl(T), T, Y);
    const d = diffKeys(got, tpl(Y));
    assert.equal(d.size, 0, `基准年 ${T}、本期 ${Y}:对调后与 ${Y} 年默认模板不一致 —— ${fmt(d)}`);
  }
});

test('非法生肖:直接拒绝,不许把赔率挪进不存在的键里', () => {
  assert.throws(() => swapBenmingOdds(tpl('HORSE'), 'UNICORN', 'GOAT'), /UNICORN/);
  assert.throws(() => swapBenmingOdds(tpl('HORSE'), 'HORSE', 'UNICORN'), /UNICORN/);
});

// ── 二、覆盖面:随年变的集合由默认赔率差异算出,必须等于对调函数处理的集合 ──────────

/** 「随生肖年变」的玩法与键:默认赔率在 T 与 Y 两个年份下的差异。 */
const yearDependent = (T: string, Y: string) => diffKeys(tpl(T), tpl(Y));

/**
 * 「对调函数实际处理」的玩法与键:给模板每一格一个**各不相同**的值,对调后看哪些格变了。
 * 必须用互不相同的值 —— 用默认模板的话,非本命肖格彼此同值,漏换也看不出来。
 */
function handledBySwap(T: string, Y: string): Map<string, Set<string>> {
  const t = tpl(T);
  let seq = 1;
  for (const play of Object.keys(t)) for (const k of Object.keys(t[play].odds)) t[play].odds[k] = seq++;
  return diffKeys(t, swapBenmingOdds(t, T, Y));
}

test('覆盖面:随生肖年变的玩法 = 对调函数处理的玩法(不许手写清单)', () => {
  const dep = yearDependent('HORSE', 'GOAT');
  assert.ok(dep.size >= 2, `前置:默认赔率在马 / 羊两年只差出 ${dep.size} 个玩法,取数方式失效了(至少有特肖与连肖)`);
  const got = handledBySwap('HORSE', 'GOAT');
  const missing = [...dep.keys()].filter((p) => !got.has(p));
  const extra = [...got.keys()].filter((p) => !dep.has(p));
  assert.deepEqual(missing, [], `这些玩法的默认赔率随生肖年变,建期却没有对调本命肖:${missing.join('、')} —— 跨春节那一期的折扣会留在旧年生肖上`);
  assert.deepEqual(extra, [], `对调函数动了不随生肖年变的玩法:${extra.join('、')} —— 会把运营配的赔率挪乱`);
});

test('覆盖面(逐键):每个随年变的玩法里,随年变的键 = 对调函数动了的键(12 个本期年逐个)', () => {
  for (const Y of ZODIAC_RING) {
    if (Y === 'HORSE') continue;
    const dep = yearDependent('HORSE', Y);
    const got = handledBySwap('HORSE', Y);
    assert.equal(fmt(got), fmt(dep), `基准年马、本期 ${Y}:对调函数动的键与随年变的键不一致`);
  }
});

// ── 三、接线 ───────────────────────────────────────────────────────────────

test('接线:建期按本期生肖年调对调函数,并把结果(不是原模板)写进本期赔率快照', () => {
  const body = fnBody(code('src/lib/lottery.ts'), 'createDraw', '本命肖对调接线');
  const m = body.match(/const (\w+) = swapBenmingOdds\(cfg\.plays, cfg\.zodiacYear, picked\.zodiacYear\)/);
  assert.ok(m, 'createDraw 没有按「模板基准年 → 本期生肖年」调 swapBenmingOdds —— 跨春节那一期本命肖折扣会留在旧年生肖上');
  assert.match(body, new RegExp(`plays: ${m![1]} as unknown as Prisma\\.InputJsonValue`),
    'createDraw 算了对调结果,却没有把它写进本期赔率快照');
  assert.doesNotMatch(body, /plays: cfg\.plays\b/, 'createDraw 又把模板赔率原样拷进本期了 —— 对调结果被丢掉');
});
