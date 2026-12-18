import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import { conditionsMet } from '../src/lib/promoRuleEval';
import { needsGameScope, EVENT_FIELDS_BY_TRIGGER } from '../src/lib/promoRules';
import { CONDITION_FIELDS } from '../src/lib/promoFields';
import { eventTermLines } from '../src/lib/promoPlayerTerms';
import { conditionOptionsFor, DEPOSIT_CURRENCY_OPTIONS } from '../src/lib/promoBlocks';
import { ALL_DEPOSIT_TOKENS } from '../src/lib/networkSpec';
import { CURRENCIES, ACCOUNT_CURRENCY } from '../src/lib/money';

const ROOT = join(__dirname, '..');

const betEvent = {
  kind: 'bet' as const, anchor: 'r1', betUsdCents: 2000n, payoutUsdCents: 0n,
  win: false, game: 'blackjack-x', multiplier: 0, provider: 'pp',
};
const met = (field: string, op: string, value: unknown, ctx: Record<string, unknown>) =>
  conditionsMet([{ field, op, value }] as never, { eventVersion: 2, asOf: new Date(), ...ctx } as never);

// ── 分类 / 场馆:取不到值一律判不满足 ──────────────────────────────────────
test('分类 / 场馆:解析出来了才命中', () => {
  const ctx = { event: betEvent, gameScope: { categoryKey: 'live', venueKey: 'venue-live' } };
  assert.equal(met('event.category', 'eq', 'live', ctx), true);
  assert.equal(met('event.venue', 'eq', 'venue-live', ctx), true);
  assert.equal(met('event.category', 'in', ['live', 'egame'], ctx), true);
});

test('归不上(null)与没解析(不传)都判不满足,不是「匹配任意」', () => {
  // 归不上:租户私有分类没有稳定 key / 没有场馆行收这款游戏。
  const unresolved = { event: betEvent, gameScope: { categoryKey: null, venueKey: null } };
  assert.equal(met('event.category', 'eq', 'live', unresolved), false,
    '归不上的游戏命中了分类条件 —— 那是 fail-open,活动会发给它本不该覆盖的游戏');
  assert.equal(met('event.venue', 'ne', 'venue-live', unresolved), false,
    '`ne` 在取不到值时命中了 —— 「不是真人厅」被读成「连厅都没有也算」');
  // 压根没解析(执行器判定这条规则不需要):同样不满足。
  assert.equal(met('event.category', 'eq', 'live', { event: betEvent }), false);
});

test('分类 / 场馆是投注侧字段:充值事件下取不到', () => {
  const deposit = { kind: 'deposit' as const, anchor: 'o1', usdCents: 5000n, depositIndex: 1 };
  const ctx = { event: deposit, gameScope: { categoryKey: 'live', venueKey: 'venue-live' } };
  assert.equal(met('event.category', 'eq', 'live', ctx), false,
    '充值事件命中了游戏分类 —— 跨事件取值,配错的规则会静默发钱');
  assert.equal(met('event.venue', 'eq', 'venue-live', ctx), false);
});

// ── 只在需要时才查库 ──────────────────────────────────────────────────────
test('needsGameScope:只有用到这两个字段才说「要查」', () => {
  assert.equal(needsGameScope([]), false);
  assert.equal(needsGameScope([{ field: 'event.game' }, { field: 'player.vipLevel' }]), false,
    '没用到分类/场馆却说要查 —— 每一注都白付几次查询,而投注是最热的链路');
  assert.equal(needsGameScope([{ field: 'event.category' }]), true);
  assert.equal(needsGameScope([{ field: 'event.venue' }]), true);
  // `ne`(不是某个厅)同样要先知道它落在哪个厅 —— 判据只看字段名,不看 op。
  assert.equal(needsGameScope([{ field: 'event.venue' }]), true);
});

test('接线:执行器真的按 needsGameScope 决定查不查,而且复用返水那份归属', () => {
  const src = readFileSync(join(ROOT, 'src/lib/promoExecutor.ts'), 'utf8');
  const body = regionFrom(src, 'async function gameScopeFor(', '\n/** 推进 + 达标发放', '分类/场馆解析');
  assert.match(body, /if \(!specs\.some\(\(p\) => p\.ok && needsGameScope\(p\.spec\.conditions\)\)\) return undefined;/,
    '解析没加「只在需要时」那道闸 —— 每一注都多付几次查询');
  assert.match(body, /return gameScopeOf\(tenantId, input\.game, kind\)/,
    '归属没走 `venues.gameScopeOf` —— 营销这边另写一套的形态是「返水按 A 厅算、活动按 B 厅算」');
  assert.doesNotMatch(body, /categoryKey ===|venueKey ===|rule ===/,
    '解析函数里自己写了归属判定');
});

test('接线:三条求值入口都喂了 gameScope(漏一处 = 那条路永远判不满足)', () => {
  const src = readFileSync(join(ROOT, 'src/lib/promoExecutor.ts'), 'utf8');
  // **逐处各钉一条**(②⁷):合并成「文件里出现过 gameScope」的话,删掉任一处照样绿。
  //
  // ⚠️ **锚点刻意不含相邻的那几个键**(2026-09-18 批 1 改)。原来三条写的是
  // 「`player,` 紧跟着 `gameScope,`」这种把邻居一起钉住的形状,于是批 1 往同一个
  // 求值上下文里加一个 `accountState` 就让三条**同时**红了 —— 而 gameScope 一个字没动。
  // 那种红是**假红**:它报的是「排版变了」,而它的文案说的是「没喂 gameScope」,
  // 排查方向从一开始就是错的。凡是「相邻行必须长这样」的锚点,每加一个同类字段都会红一次,
  // 而红了几次之后下一个人会直接把守卫改松 —— 那时真缺陷就穿过去了。
  // 现在每条只钉两件事:**是哪个调用点**(各自有一个唯一的标识符)+ **它喂了 gameScope**。
  assert.match(src, /selectPromoRules\(candidates, \{[\s\S]{0,600}?\n {4}gameScope,\n {2}\}\);/,
    '普通发放那条路没喂 gameScope');
  assert.match(src, /gameScope: drawScope/, '六合彩按期那条路没喂 gameScope');
  assert.match(src, /gameScope: a\.gameScope/, '逐注进度那条路没喂 gameScope');
});

test('接线:试算也解析分类/场馆,并按游戏码缓存', () => {
  const src = readFileSync(join(ROOT, 'src/lib/promoDryRun.ts'), 'utf8');
  assert.match(src, /gameScope: await scopeFor\(input\.input\)/,
    '试算没解析分类/场馆 —— 带这类条件的活动会预演出 0 命中,而运营据此得出「这个范围一个人都没有」');
  assert.match(src, /scopeCache\.set\(key, got\)/,
    '没按游戏码缓存 —— 几千注逐注查目录,预演会从「几秒」变成「等不下去」');
  // 顺带钉住同批补的那一条:试算要判「发放时段 / 星期」。
  assert.match(src, /if \(!inSchedule\(ev\.occurredAt, tzOffsetMin, spec\.window\)\) continue;/,
    '试算没判发放时段 —— 「只在周末夜里发」的活动会预演出十几倍的命中数');
});

// ── 充值币种 ──────────────────────────────────────────────────────────────
test('充值币种:命中、缺失、跨事件三个方向', () => {
  const dep = (currency?: string) => ({
    event: { kind: 'deposit' as const, anchor: 'o1', usdCents: 5000n, depositIndex: 1, ...(currency ? { currency } : {}) },
  });
  assert.equal(met('event.currency', 'eq', 'USDT', dep('USDT')), true);
  assert.equal(met('event.currency', 'in', ['USDT', 'USDC'], dep('USDC')), true);
  // 存量事件没有这个键(additive optional)→ 判不满足,方向是收紧。
  assert.equal(met('event.currency', 'eq', 'USDT', dep()), false,
    '老事件缺币种却命中了 —— 补漏回来的历史充值会被当成符合条件');
  assert.equal(met('event.currency', 'eq', 'USDT', { event: { ...betEvent } }), false,
    '投注事件命中了充值币种');
});

test('充值币种的选项从事实源派生,且不列记账币种', () => {
  const values = DEPOSIT_CURRENCY_OPTIONS.map((o) => o.value);
  // 加密那半必须等于代币登记表 —— 手抄一份的形态是新接一种币,活动里永远选不到。
  for (const t of ALL_DEPOSIT_TOKENS) {
    assert.ok(values.includes(t), `代币登记表里有 ${t},而活动的币种下拉里没有`);
  }
  assert.equal(values.includes(ACCOUNT_CURRENCY), false,
    '把记账币种 USD 列进了充值币种 —— 玩家不会「充 USD」,配上去永远判不满足');
  // 法币那半:登记为 fiat 且不是记账币种的都要在。
  for (const c of Object.values(CURRENCIES)) {
    if (c.kind !== 'fiat' || c.code === ACCOUNT_CURRENCY) continue;
    assert.ok(values.includes(c.code), `法币 ${c.code} 没进充值币种下拉`);
  }
  assert.ok(DEPOSIT_CURRENCY_OPTIONS.every((o) => o.label.includes(o.value)),
    '选项只显示代号 —— 运营要能看出 USDD 是什么');
});

test('接线:三个入账点都把币种带进了事件', () => {
  const src = readFileSync(join(ROOT, 'src/lib/deposits.ts'), 'utf8');
  const sites = [...src.matchAll(/AnalyticsEvents\.depositCredited\(/g)];
  assert.equal(sites.length, 3, `入账点从 3 个变成了 ${sites.length} 个 —— 新增的那条也要带币种`);
  // 逐处各钉一条(②⁷):合并成「文件里出现过 currency:」的话,漏掉一个入账点照样绿。
  for (const [i, m] of sites.entries()) {
    const seg = src.slice(m.index!, m.index! + 320);
    assert.match(seg, /currency: (order|orderRow)\.requestedCurrency/,
      `第 ${i + 1} 个入账点没把充值币种带进事件 —— 从这条路进来的充值配不到币种活动`);
  }
  // 补漏那条同理:不带的话「晚到的那笔拿不到活动」,而它与实时入账是同一批钱。
  const bf = readFileSync(join(ROOT, 'src/lib/promoBackfill.ts'), 'utf8');
  assert.match(bf, /currency: o\.requestedCurrency/, '补漏出来的充值事件没有币种');
});

// ── 三个新字段都要有玩家条款 ──────────────────────────────────────────────
test('三个新字段都翻得出玩家话,且不漏出内部标识', () => {
  const fmt = (c: string | number) => `$${(Number(c) / 100).toFixed(2)}`;
  const names = { categories: { live: '真人' }, venues: { 'venue-live': '真人厅' } };
  const cat = eventTermLines([{ field: 'event.category', op: 'eq', value: 'live' }], fmt, names);
  assert.match(cat[0].text, /真人/, '分类条款没用运营给的名字');
  assert.doesNotMatch(cat[0].text, /\blive\b/, '分类条款漏出了内部 key');
  const ven = eventTermLines([{ field: 'event.venue', op: 'eq', value: 'venue-live' }], fmt, names);
  assert.match(ven[0].text, /真人厅/);
  assert.doesNotMatch(ven[0].text, /venue-live/, '场馆条款漏出了内部 key —— 玩家读到只有我们看得懂的东西');
  const cur = eventTermLines([{ field: 'event.currency', op: 'eq', value: 'USDT' }], fmt);
  assert.match(cur[0].text, /泰达币/, '币种条款只写了代号 —— 玩家在充值页看到的是中文名');
  // **不注入名字时回落成 key**,而不是半截话「仅限  类游戏」。
  const fallback = eventTermLines([{ field: 'event.venue', op: 'eq', value: 'venue-live' }], fmt);
  assert.match(fallback[0].text, /venue-live/, '没有名字表时应回落成 key,而不是吐出半截话');
});

test('三个新字段在积木面板上都有可选项(不至于让运营手打 key)', () => {
  assert.ok((conditionOptionsFor('event.currency', null) ?? []).length > 0, '币种下拉是空的');
  // 分类与场馆是租户数据,**没有 ctx 时返回 undefined** —— 控件退回文本框,
  // 而不是给一个空下拉让运营以为「一个也没有」。
  assert.equal(conditionOptionsFor('event.category', null), undefined);
  assert.deepEqual(conditionOptionsFor('event.category', null, { categories: [{ value: 'live', label: '真人' }] }),
    [{ value: 'live', label: '真人' }]);
  assert.deepEqual(conditionOptionsFor('event.venue', null, { venues: [{ value: 'v1', label: '真人厅' }] }),
    [{ value: 'v1', label: '真人厅' }]);
});

test('前置:三个新字段真的进了白名单与归属表(守卫不许空转)', () => {
  for (const f of ['event.category', 'event.venue', 'event.currency']) {
    assert.ok((CONDITION_FIELDS as readonly string[]).includes(f), `${f} 不在条件白名单里`);
  }
  assert.ok(EVENT_FIELDS_BY_TRIGGER['deposit.credited'].includes('event.currency'));
  assert.ok(EVENT_FIELDS_BY_TRIGGER['bet.settled'].includes('event.category'));
  assert.ok(EVENT_FIELDS_BY_TRIGGER['round.settled'].includes('event.venue'));
  // 充值侧不许出现游戏维度,投注侧不许出现币种 —— 混进去的规则会永远判不满足。
  assert.equal(EVENT_FIELDS_BY_TRIGGER['deposit.credited'].includes('event.venue'), false);
  assert.equal(EVENT_FIELDS_BY_TRIGGER['bet.settled'].includes('event.currency'), false);
});
