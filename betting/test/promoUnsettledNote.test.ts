import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { minBasisNote, sweepEstimate, unsettledPeriodNote } from '../src/lib/promoPlayer';
import { parseRuleSpec, type RuleSpec } from '../src/lib/promoRules';
import { windowFromDays } from '../src/lib/promoWindowDays';
import { PromotionsClient, type PromoView } from '../src/app/(promo)/promotions/PromotionsClient';

// X21b(D-746,X21 独立验收 B-1):周期结算只发「整期都在活动时间内」的那几期,而玩家页对不发的那一期
// 照样写「预计返现 $100」。这里钉两件事:① 不发的那一期说哪一句、会发的那一期**不许**说(反方向);
// ② 那句话真的渲染出来。「报不报数 ⇔ 发不发」的真库对拍在 `scripts/e2e-promo-player.ts` ⑩。

// tsx 按经典 JSX 编译组件,渲染时要有全局 React
(globalThis as unknown as { React: typeof React }).React = React;

type Period = 'DAILY' | 'WEEKLY' | 'MONTHLY';
function specOf(period: Period, startDay: string | null, endDay: string | null, tz: number, population = 'netLoss', extra: { optIn?: boolean; minBasisCents?: string; fixedCents?: string } = {}): RuleSpec {
  const r = parseRuleSpec({
    trigger: { kind: 'sweep', population, period, ...(extra.minBasisCents ? { minBasisCents: extra.minBasisCents } : {}) }, window: windowFromDays({ startDay, endDay }, tz), conditions: [],
    actions: [{ type: 'creditCash', amount: extra.fixedCents ? { kind: 'fixed', amountCents: extra.fixedCents } : { kind: 'percentOf', of: 'event.usdCents', percent: 10, capCents: '100000' }, params: {} }],
    limits: {}, budgetRef: { kind: 'rule', mode: 'strict' }, ...(extra.optIn ? { optIn: {} } : {}),
  });
  assert.ok(r.ok, `夹具 spec 过不了校验:${JSON.stringify(r)}`);
  return r.spec;
}
/** 租户墙钟时刻 → UTC 时刻 */
const wallAt = (local: string, tz: number) => new Date(Date.parse(`${local}Z`) - tz * 60_000);

const END = '活动会在本期结束前截止,本期不参与结算。';
const SHORT = '活动时间不足一个完整结算周期,本期不参与结算。';
const from = (d: string) => `本期在活动开始前就已起算,不参与结算;从 ${d} 起累计。`;

test('不发的那一期说哪一句 / 会发的那一期不说(日周月 × +480 / 0 / −300)', () => {
  // [周期, 活动首日, 活动末日, 此刻(租户墙钟), 期望]。2026-08-10 是周一。
  const rows: Array<[Period, string | null, string | null, string, string | null]> = [
    // 起点早于活动开始,下一期会发
    ['WEEKLY', '2026-08-11', null, '2026-08-13T12:00:00.000', from('2026/08/17')],
    ['WEEKLY', '2026-08-11', null, '2026-08-16T23:59:59.999', from('2026/08/17')],
    ['MONTHLY', '2026-12-10', null, '2026-12-31T23:59:59.999', from('2027/01/01')],
    // 下一期也不会发(含两头都占)
    ['WEEKLY', '2026-08-11', '2026-08-21', '2026-08-13T12:00:00.000', SHORT],
    ['WEEKLY', '2026-08-11', '2026-08-13', '2026-08-12T12:00:00.000', SHORT],
    ['MONTHLY', '2026-08-02', '2026-09-29', '2026-08-15T12:00:00.000', SHORT],
    // 终点晚于活动截止
    ['WEEKLY', '2026-08-10', '2026-08-21', '2026-08-17T00:00:00.000', END],
    ['WEEKLY', null, '2026-08-15', '2026-08-10T00:00:00.000', END],
    ['MONTHLY', '2026-08-01', '2026-09-29', '2026-09-01T00:00:00.000', END],
    // **反方向:整期在活动内 → 不说(照常报数)**
    ['WEEKLY', '2026-08-11', null, '2026-08-17T00:00:00.000', null],        // 首个会发的那周的第一刻
    ['WEEKLY', '2026-08-10', '2026-08-16', '2026-08-10T00:00:00.000', null], // 起止恰好一整周
    ['WEEKLY', '2026-08-10', '2026-08-16', '2026-08-16T23:59:59.999', null],
    ['WEEKLY', null, null, '2026-08-13T12:00:00.000', null],
    ['MONTHLY', '2026-02-01', '2026-02-28', '2026-02-28T23:59:59.999', null],
    ['MONTHLY', '2026-08-10', '2026-09-30', '2026-09-01T00:00:00.000', null],
    ['DAILY', '2026-08-11', '2026-08-11', '2026-08-11T00:00:00.000', null],
    ['DAILY', '2026-08-11', '2026-08-13', '2026-08-13T23:59:59.999', null],
  ];
  for (const tz of [480, 0, -300]) {
    for (const [period, s, e, now, want] of rows) {
      for (const population of ['netLoss', 'netDeposit']) {
        assert.equal(unsettledPeriodNote(specOf(period, s, e, tz, population), wallAt(now, tz), tz), want,
          `tz=${tz} ${population} ${period} ${s}~${e} 此刻 ${now}`);
      }
    }
  }
});

test('时区承重:同一时刻同一条活动,喂错租户时区会得到另一个结论', () => {
  const spec = specOf('WEEKLY', '2026-08-10', '2026-08-16', 480);
  const now = wallAt('2026-08-12T12:00:00.000', 480);
  assert.equal(unsettledPeriodNote(spec, now, 480), null);
  assert.notEqual(unsettledPeriodNote(spec, now, 0), null, '时区参数没参与判定');
});

test('判据与定时结算是同一句、同一对函数(不另写日期比较)', () => {
  const src = readFileSync('src/lib/promoPlayer.ts', 'utf8');
  const at = src.indexOf('export function unsettledPeriodNote(');
  assert.ok(at > 0, 'unsettledPeriodNote 不见了');
  const fn = src.slice(at, src.indexOf('\n}\n', at));
  assert.match(fn, /windowNotStarted\(spec, p\.start\) \|\| windowEnded\(spec, p\.end\)/);
  assert.doesNotMatch(fn, /startsAt|endsAt/, '在这里直接比了日期 —— 与结算侧成了两份判据');
  assert.match(readFileSync('src/lib/promoSweepExecutor.ts', 'utf8'), /windowNotStarted\(spec, batch\.start\) \|\| windowEnded\(spec, batch\.end\)/);
});

// ── D-748:期中报名 / 参与门槛 ────────────────────────────────────────────────
const late = (d: string) => `你在本期开始后才参与,本期不参与结算;从 ${d} 起累计。`;
const LATE_LAST = '你在本期开始后才参与,活动截止前没有下一个完整周期,不参与结算。';

test('要报名的周期返现:期中报名说哪一句 / 期初整点报名不说(日周月 × +480 / 0 / −300)', () => {
  // [周期, 活动首日, 活动末日, 报名时刻(租户墙钟;null = 没报), 此刻, 期望]。2026-08-10 是周一。
  const rows: Array<[Period, string | null, string | null, string | null, string, string | null]> = [
    ['WEEKLY', null, null, '2026-08-12T12:00:00.000', '2026-08-13T12:00:00.000', late('2026/08/17')],
    ['WEEKLY', null, null, '2026-08-10T00:00:00.001', '2026-08-16T23:59:59.999', late('2026/08/17')], // 晚 1 毫秒也算期中
    ['DAILY', null, null, '2026-08-12T12:00:00.000', '2026-08-12T13:00:00.000', late('2026/08/13')],
    ['MONTHLY', null, null, '2026-12-10T12:00:00.000', '2026-12-31T23:59:59.999', late('2027/01/01')],
    // 下一期也轮不到:活动先截止
    ['WEEKLY', null, '2026-08-20', '2026-08-12T12:00:00.000', '2026-08-13T12:00:00.000', LATE_LAST],
    ['DAILY', null, '2026-08-12', '2026-08-12T12:00:00.000', '2026-08-12T13:00:00.000', LATE_LAST],
    // 活动时间那三句优先;其中「从 X 起累计」对期中报名的人同样成立(X = 下一期首日,晚于此刻、更晚于报名)
    ['WEEKLY', '2026-08-11', null, '2026-08-12T12:00:00.000', '2026-08-13T12:00:00.000', from('2026/08/17')],
    ['WEEKLY', '2026-08-11', '2026-08-21', '2026-08-12T12:00:00.000', '2026-08-13T12:00:00.000', SHORT],
    ['WEEKLY', null, '2026-08-15', '2026-08-12T12:00:00.000', '2026-08-13T12:00:00.000', END],
    // **反方向:报名不晚于本期起点 → 不说(照常报数)**
    ['WEEKLY', null, null, '2026-08-10T00:00:00.000', '2026-08-10T00:00:00.000', null], // 期初整点
    ['WEEKLY', null, null, '2026-08-12T12:00:00.000', '2026-08-17T00:00:00.000', null], // 期中报名后的下一期第一刻
    ['DAILY', null, '2026-08-12', '2026-08-12T00:00:00.000', '2026-08-12T13:00:00.000', null],
    ['MONTHLY', null, null, '2026-12-01T00:00:00.000', '2026-12-31T23:59:59.999', null],
    // 没报名:卡片是「参与活动」,不说这句
    ['WEEKLY', null, null, null, '2026-08-13T12:00:00.000', null],
  ];
  for (const tz of [480, 0, -300]) {
    for (const [period, s, e, enrolled, now, want] of rows) {
      const spec = specOf(period, s, e, tz, 'netLoss', { optIn: true });
      assert.equal(unsettledPeriodNote(spec, wallAt(now, tz), tz, enrolled === null ? null : wallAt(enrolled, tz)), want,
        `tz=${tz} ${period} ${s}~${e} 报名 ${enrolled} 此刻 ${now}`);
    }
    // 不要求报名的活动:喂了报名时刻也不受影响
    assert.equal(unsettledPeriodNote(specOf('WEEKLY', null, null, tz), wallAt('2026-08-13T12:00:00.000', tz), tz, wallAt('2026-08-12T12:00:00.000', tz)), null);
  }
});

test('参与门槛:低于门槛说一句,恰好等于 / 高于 / 没设门槛不说', () => {
  const spec = specOf('WEEKLY', null, null, 480, 'netLoss', { minBasisCents: '100000' });
  assert.equal(minBasisNote(spec, 0n), '本期净亏满 $1,000.00 才参与结算。');
  assert.equal(minBasisNote(spec, 99_999n), '本期净亏满 $1,000.00 才参与结算。');
  assert.equal(minBasisNote(spec, 100_000n), null, '恰好等于门槛:结算会发(>=),不许说不参与');
  assert.equal(minBasisNote(spec, 100_001n), null);
  assert.equal(minBasisNote(specOf('WEEKLY', null, null, 480), 0n), null, '没设门槛的活动说了门槛');
});

test('预计金额:固定金额的活动,本期基数 <= 0 报 0,满 1 分就照常报(结算只取基数 > 0 的人)', () => {
  const fixed = specOf('WEEKLY', null, null, 480, 'netLoss', { fixedCents: '500' });
  assert.deepEqual(sweepEstimate(fixed, 0n), { estimatedCents: 0n, note: null }, '没有净亏却报了固定金额');
  assert.deepEqual(sweepEstimate(fixed, -1n), { estimatedCents: 0n, note: null }, '本期是赢的却报了固定金额');
  assert.deepEqual(sweepEstimate(fixed, 1n), { estimatedCents: 500n, note: null }, '净亏 1 分:结算会发,必须照常报');
  // 同时低于门槛:沿用门槛那句
  const both = specOf('WEEKLY', null, null, 480, 'netLoss', { fixedCents: '500', minBasisCents: '100000' });
  const note = '本期净亏满 $1,000.00 才参与结算。';
  assert.deepEqual(sweepEstimate(both, 0n), { estimatedCents: 0n, note });
  assert.deepEqual(sweepEstimate(both, 99_999n), { estimatedCents: 0n, note });
  assert.deepEqual(sweepEstimate(both, 100_000n), { estimatedCents: 500n, note: null });
  // 按比例的照旧
  assert.deepEqual(sweepEstimate(specOf('WEEKLY', null, null, 480), 100_000n), { estimatedCents: 10_000n, note: null });
});

test('取人口径没有漂:两个人群 provider 仍是「基数 > 0 才进人群」(玩家页的「基数 <= 0 报 0」跟着它)', () => {
  const src = readFileSync('src/lib/cashback.ts', 'utf8');
  for (const name of ['netLossPopulation', 'netDepositPopulation']) {
    const at = src.indexOf(`export const ${name}:`);
    assert.ok(at > 0, `${name} 不见了`);
    assert.match(src.slice(at, src.indexOf('\n};\n', at)), /\.filter\(\(\[, v\]\) => v > 0n\)/, `${name} 的取人条件变了 —— 同批改 promoPlayer.sweepEstimate`);
  }
});

test('两处判断都复用结算侧的函数,不另写比较', () => {
  const src = readFileSync('src/lib/promoPlayer.ts', 'utf8');
  const body = (name: string) => { const at = src.indexOf(`export function ${name}(`); assert.ok(at > 0, `${name} 不见了`); return src.slice(at, src.indexOf('\n}\n', at)); };
  assert.match(body('unsettledPeriodNote'), /periodCountsForEnrollment\(enrolledAt, current\.start\)/);
  assert.doesNotMatch(body('unsettledPeriodNote'), /getTime\(|enrolledAt\s*[<>]/, '在这里直接比了报名时刻');
  assert.match(body('minBasisNote'), /applyMinBasis\(/);
  assert.doesNotMatch(body('minBasisNote'), /BigInt\(|basisCents\s*[<>]/, '在这里直接比了门槛');
});

// ── 渲染 ────────────────────────────────────────────────────────────────────
const view = (p: Partial<PromoView>): PromoView => ({
  id: 'r1', kind: 'cashback', categoryKeys: [], name: '周返现', description: null, state: 'running', stateNote: null,
  enrolledNote: null, application: null, applyCta: false, participation: null,
  terms: {
    percent: 10, maxBonus: null, minDeposit: null, wageringMultiplier: null, expiryDays: null, perUserMax: null, perUserPeriod: null,
    boostKind: null, boostBps: null, betGame: null, betWinOnly: null, minBet: null, betBasis: null, betGames: [], eventTerms: [],
    withdrawalTerms: [], period: 'WEEKLY', cashPayout: true, tiers: null, ladderPercents: null, challengeKind: null,
    challengeTarget: null, challengeUnit: null, challengeLabel: null, challengeGame: null, challengeGameName: null,
  },
  progress: null, endsAt: null, ...p,
});
const render = (p: Partial<PromoView>, loggedIn = true) =>
  renderToStaticMarkup(createElement(PromotionsClient, { promos: [view(p)], categories: [], loggedIn }));

test('渲染:「进行中」的卡片把「本期不参与结算」那句画出来(登录与未登录都给),且没有预计返现', () => {
  const note = from('2026/08/17');
  for (const loggedIn of [true, false]) {
    const html = render({ stateNote: note }, loggedIn);
    assert.ok(html.includes(note), `loggedIn=${loggedIn}:running 卡片没渲染 stateNote —— 玩家看不到为什么没有预计金额`);
    assert.ok(!html.includes('预计返现'), '不发的那一期还写着预计返现');
  }
});

test('渲染反方向:会发的那一期照常显示「本期累计净亏 / 预计返现」,小字说「按本期至今估算」', () => {
  const html = render({ progress: { basis: '1000.00', estimated: '100.00', periodLabel: '每周结算' } });
  assert.ok(html.includes('本期累计净亏') && html.includes('预计返现') && html.includes('$100.00'), '会发的那一期没报数');
  assert.ok(html.includes('按本期至今估算,以实际结算为准'), '小字没说新口径');
  assert.ok(!html.includes('最近周期'), '小字还在说「最近周期」');
  assert.ok(!html.includes('不参与结算'));
});

test('渲染:低于门槛的卡片同时有累计、预计 $0.00 和门槛那句', () => {
  const note = '本期净亏满 $1,000.00 才参与结算。';
  const html = render({ stateNote: note, progress: { basis: '400.00', estimated: '0.00', periodLabel: '每周结算' } });
  for (const t of ['本期累计净亏', '$400.00', '预计返现', '$0.00', note]) assert.ok(html.includes(t), `没渲染「${t}」`);
});
