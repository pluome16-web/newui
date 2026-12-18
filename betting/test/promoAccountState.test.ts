import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { conditionsMet, selectPromoRules } from '../src/lib/promoRuleEval';
import { parseRuleSpec, needsAccountState, ACCOUNT_STATE_FIELDS, EVENT_FIELDS_BY_TRIGGER } from '../src/lib/promoRules';
import { CONDITION_FIELDS } from '../src/lib/promoFields';
import { CONDITION_FIELD_META, CONDITION_OPS_OF, CONDITION_GROUP_OF } from '../src/lib/specFieldMeta';
import {
  blockDef, condType, availability, compileGraph, decompileSpec, defaultValues,
  emptyGraph, graphSummary, type RuleGraph, type Block,
} from '../src/lib/promoBlocks';

// 批 1(2026-09-18,PRD `2026-09-18-promo-p0-coverage` §3.3B / §3.3D)。
//
// 这份文件钉两件事:**账户当前状态那四个条件字段** 与 **当天第几笔**。
// 「按身份限次」在 `test/promoIdentityLimit.test.ts`。
//
// 判据都按**落点逐条钉**(纪律 ②⁷):四个字段共用一条断言的话,
// 删掉其中一个字段的接线照样绿 —— 而那一个字段对应的活动会静默不发。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

const met = (field: string, op: string, value: unknown, ctx: Record<string, unknown>) =>
  conditionsMet([{ field, op, value }] as never, { eventVersion: 2, asOf: new Date(), ...ctx } as never);

const DEPOSIT_EV = { kind: 'deposit' as const, anchor: 'o1', usdCents: 5000n, depositIndex: 1, depositIndexToday: 1 };

// ── 前置:字段真的进了白名单(否则下面每条都空转)───────────────────────────
test('前置:五个新字段都在条件白名单里', () => {
  const white = CONDITION_FIELDS as readonly string[];
  for (const f of [...ACCOUNT_STATE_FIELDS, 'event.depositIndexToday']) {
    assert.ok(white.includes(f), `${f} 不在 CONDITION_FIELDS 里 —— 本文件下面每一条都在空转`);
  }
  // 2026-09-20 加了回归存送那两个(距上次充值 / 距上次登录),从 4 变 6。
  // **这个数不是摆设**:它逼下一个加字段的人回来给新字段补一条 fail-closed 断言,
  // 而漏了那一条的表现是「那个字段取不到值时条件恒满足」—— 活动发给全站所有人。
  assert.equal(ACCOUNT_STATE_FIELDS.length, 6, '账户状态字段数变了 —— 下面的 fail-closed 断言要跟着逐条加');
});

// ── fail-closed:**四个字段各一条**(PRD §3.3B②)────────────────────────────
// 合成「accountState 不传时四个都不满足」一条的话,删掉某一个 case 分支照样绿。
test('fail-closed:player.balanceCents 取不到值判不满足', () => {
  // 整个 accountState 没解析(没人要这个字段 / 忘了接线)
  assert.equal(met('player.balanceCents', 'lte', 1000, { event: DEPOSIT_EV }), false,
    '没解析账户状态时余额条件命中了 —— 那是 fail-open,「余额低于 X」会对所有人成立');
  // 解析过了、但这一项缺(取值失败)
  assert.equal(met('player.balanceCents', 'lte', 1000, { event: DEPOSIT_EV, accountState: {} }), false);
  // 正向:真的取到值才命中
  assert.equal(met('player.balanceCents', 'lte', 1000, { event: DEPOSIT_EV, accountState: { balanceCents: 500n } }), true);
  assert.equal(met('player.balanceCents', 'lte', 1000, { event: DEPOSIT_EV, accountState: { balanceCents: 5000n } }), false);
});

test('fail-closed:player.daysSinceLastDeposit 取不到值判不满足(回归存送,2026-09-20)', () => {
  // **这一条比别的更要紧**:它的 fail-open 形态不是「少发」,是「多发给所有人」。
  // 从没充过值的玩家取不到这个值 —— 若兜底成一个大数,「距上次充值 ≥ 15 天」
  // 对**全站每个新人**都成立,回归存送当场变成全员送。
  assert.equal(met('player.daysSinceLastDeposit', 'gte', 15, { event: DEPOSIT_EV }), false,
    '没解析账户状态时「沉睡 15 天」命中了 —— 回归存送会发给所有人');
  assert.equal(met('player.daysSinceLastDeposit', 'gte', 15, { event: DEPOSIT_EV, accountState: {} }), false,
    '取不到值(从没充过值)时命中了 —— 他不是回归,是新人');
  assert.equal(met('player.daysSinceLastDeposit', 'gte', 15, { event: DEPOSIT_EV, accountState: { daysSinceLastDeposit: 20 } }), true);
  assert.equal(met('player.daysSinceLastDeposit', 'gte', 15, { event: DEPOSIT_EV, accountState: { daysSinceLastDeposit: 3 } }), false);
});

test('fail-closed:player.daysSinceLastLogin 取不到值判不满足(回归存送,2026-09-20)', () => {
  assert.equal(met('player.daysSinceLastLogin', 'gte', 30, { event: DEPOSIT_EV }), false,
    '没解析账户状态时「30 天没登录」命中了');
  assert.equal(met('player.daysSinceLastLogin', 'gte', 30, { event: DEPOSIT_EV, accountState: {} }), false);
  assert.equal(met('player.daysSinceLastLogin', 'gte', 30, { event: DEPOSIT_EV, accountState: { daysSinceLastLogin: 45 } }), true);
  assert.equal(met('player.daysSinceLastLogin', 'gte', 30, { event: DEPOSIT_EV, accountState: { daysSinceLastLogin: 1 } }), false);
});

test('fail-closed:player.hasWithdrawnInWindow 取不到值判不满足', () => {
  assert.equal(met('player.hasWithdrawnInWindow', 'eq', false, {}), false,
    '没解析时「本期没提过款」命中了 —— 救援金会发给已经把钱提走的人');
  assert.equal(met('player.hasWithdrawnInWindow', 'eq', false, { accountState: {} }), false,
    '窗口没传(事件触发)时这一项命中了 —— 它只有周期结算填得出来');
  assert.equal(met('player.hasWithdrawnInWindow', 'eq', false, { accountState: { hasWithdrawnInWindow: false } }), true);
  assert.equal(met('player.hasWithdrawnInWindow', 'eq', false, { accountState: { hasWithdrawnInWindow: true } }), false);
});

test('fail-closed:player.hasOpenWagering 取不到值判不满足', () => {
  assert.equal(met('player.hasOpenWagering', 'eq', false, {}), false,
    '没解析时「没有进行中的打码」命中了 —— 救援金会发给手上还压着打码的人');
  assert.equal(met('player.hasOpenWagering', 'eq', false, { accountState: {} }), false);
  assert.equal(met('player.hasOpenWagering', 'eq', false, { accountState: { hasOpenWagering: false } }), true);
  assert.equal(met('player.hasOpenWagering', 'eq', true, { accountState: { hasOpenWagering: true } }), true);
});

test('fail-closed:player.depositedEver 取不到值判不满足', () => {
  assert.equal(met('player.depositedEver', 'eq', false, {}), false,
    '没解析时「没充过值」命中了 —— 注册送体验金那类活动会发给所有人');
  assert.equal(met('player.depositedEver', 'eq', false, { accountState: {} }), false);
  assert.equal(met('player.depositedEver', 'eq', false, { accountState: { depositedEver: false } }), true);
  assert.equal(met('player.depositedEver', 'eq', false, { accountState: { depositedEver: true } }), false);
});

// ── 只在需要时才查(否则每一注多付四次查询)────────────────────────────────
test('needsAccountState:只有用到这四个字段才说「要查」', () => {
  assert.equal(needsAccountState([]), false);
  assert.equal(needsAccountState([{ field: 'player.vipLevel' }, { field: 'event.usdCents' }]), false,
    '没用到账户状态却说要查 —— 每一注白付四次查询,而投注是最热的链路');
  // **逐字段各一条**:写成 `some(f => ACCOUNT_STATE_FIELDS.includes(f))` 的话
  // 把判据改成只认其中一个字段照样有一条绿的。
  for (const f of ACCOUNT_STATE_FIELDS) {
    assert.equal(needsAccountState([{ field: f }]), true, `${f} 用到了却说不用查 —— 那条活动会静默不发`);
  }
});

// ── 当天第几笔 ────────────────────────────────────────────────────────────
test('event.depositIndexToday:命中、缺失、跨事件三个方向', () => {
  assert.ok(EVENT_FIELDS_BY_TRIGGER['deposit.credited'].includes('event.depositIndexToday'),
    '归属表里没有它 —— zod 会把它判给所有事件');
  assert.equal(met('event.depositIndexToday', 'eq', 1, { event: DEPOSIT_EV }), true);
  assert.equal(met('event.depositIndexToday', 'lte', 2, { event: { ...DEPOSIT_EV, depositIndexToday: 2 } }), true);
  // 存量事件没有这个键(additive optional)→ 判不满足,方向是收紧。
  const { depositIndexToday: _drop, ...legacy } = DEPOSIT_EV;
  assert.equal(met('event.depositIndexToday', 'eq', 1, { event: legacy }), false,
    '老事件缺「当天第几笔」却命中了 —— 补漏回来的历史充值会被当成今天的首笔');
  // 跨事件取不到
  assert.equal(met('event.depositIndexToday', 'eq', 1, {
    event: { kind: 'bet', anchor: 'r1', betUsdCents: 100n, payoutUsdCents: 0n, win: false, game: 'dice', multiplier: 0 },
  }), false, '投注事件命中了「当天第几笔充值」');
});

test('当天第几笔与终身第几笔是两个字段,标签也分得开', () => {
  const a = CONDITION_FIELD_META['event.depositIndex'].label;
  const b = CONDITION_FIELD_META['event.depositIndexToday'].label;
  assert.notEqual(a, b);
  // 两个标签都叫「第几笔充值」的话,运营配「每日首存加赠」会随手点中终身那个,
  // 结果是只有账户首充那一次才发。所以「今天」这两个字必须出现在标签里。
  assert.match(b, /今天/, '「当天第几笔」的标签没说「今天」—— 与终身那个分不开');
});

// ── 元数据配对(每个新字段都要有分组 / 比较方式 / 人话)────────────────────
for (const f of [...ACCOUNT_STATE_FIELDS, 'event.depositIndexToday']) {
  test(`元数据齐备:${f}`, () => {
    const meta = CONDITION_FIELD_META[f];
    assert.ok(meta, `${f} 没有元数据 —— 回读时会显示成裸字段名,运营看不懂就会跳过`);
    assert.ok(meta.hint && meta.hint.length > 10, `${f} 没有一句人话说明`);
    assert.doesNotMatch(meta.hint ?? '', /\*\*/, '纯层写给运营看的句子里不许有 markdown 星号(页面会原样显示)');
    assert.ok(CONDITION_GROUP_OF[f], `${f} 没登记面板分组 —— 面板里找不到它`);
    assert.ok((CONDITION_OPS_OF[f] ?? []).length > 0, `${f} 没登记可用的比较方式`);
  });
}

// ── 积木:每个新字段都有一块,而且与触发绑死的那两个放不进去 ────────────────
for (const f of [...ACCOUNT_STATE_FIELDS, 'event.depositIndexToday']) {
  test(`积木存在:${f}`, () => {
    // **积木台的原始配置框只读** —— 没有积木 = 运营配不出来 = 假配置面(继承盘点 I-5)。
    assert.ok(blockDef(condType(f)), `${f} 没有对应积木 —— 运营在积木台上配不出来`);
  });
}

const withTrigger = (t: string): RuleGraph => {
  const g = emptyGraph();
  g.blocks.push({ id: 't', type: t, values: {}, state: 'filled', guessed: [] });
  return g;
};

test('积木台:「本期提过款」只在周期结算下放得进去', () => {
  const type = condType('player.hasWithdrawnInWindow');
  assert.equal(availability(type, withTrigger('trigger.sweep')).ok, true);
  for (const t of ['trigger.deposit', 'trigger.bet', 'trigger.round', 'trigger.manual']) {
    const r = availability(type, withTrigger(t));
    assert.equal(r.ok, false, `${t} 下放进了「本期提过款」—— 它没有「本期」这个窗口,活动会永远判不满足`);
  }
});

test('积木台:「以前充过值」在充值到账下放不进去', () => {
  const type = condType('player.depositedEver');
  const r = availability(type, withTrigger('trigger.deposit'));
  assert.equal(r.ok, false, '充值触发下放进了「以前充过值」—— 那一刻这笔已经入账,它恒为「是」');
  // 别的触发下要放得进去(反方向:写成「哪都不许放」的话这个字段等于不存在)
  for (const t of ['trigger.bet', 'trigger.sweep', 'trigger.manual']) {
    assert.equal(availability(type, withTrigger(t)).ok, true, `${t} 下反而放不进「以前充过值」`);
  }
});

// ── zod:两个与触发绑死的字段,准入闸各钉一条 ──────────────────────────────
const specWith = (over: Record<string, unknown>) => ({
  trigger: { kind: 'event', event: 'deposit.credited' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'fixed', amountCents: '1000' },
    params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
  }],
  limits: {},
  budgetRef: { kind: 'rule', mode: 'strict' },
  ...over,
});

test('zod:「本期提过款」配在非周期结算上被拒', () => {
  const bad = parseRuleSpec(specWith({ conditions: [{ field: 'player.hasWithdrawnInWindow', op: 'eq', value: false }] }));
  assert.equal(bad.ok, false, '充值触发 + 「本期提过款」被放行了 —— 那条活动会永远判不满足、静默不发');
  // 周期结算上放行(反方向:写成「一律拒」的话救援金就配不出来了)
  const good = parseRuleSpec(specWith({
    trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' },
    conditions: [{ field: 'player.hasWithdrawnInWindow', op: 'eq', value: false }],
    actions: [{ type: 'creditCash', amount: { kind: 'fixed', amountCents: '1000' }, params: {} }],
  }));
  assert.equal(good.ok, true, `周期结算 + 「本期提过款」被拒了 —— 救援金配不出来。${good.ok ? '' : JSON.stringify(good)}`);
});

test('zod:「以前充过值」配在充值到账上被拒', () => {
  const bad = parseRuleSpec(specWith({ conditions: [{ field: 'player.depositedEver', op: 'eq', value: false }] }));
  assert.equal(bad.ok, false, '充值触发 + 「以前充过值」被放行了 —— 它在那一刻恒为真,条件形同虚设');
  const good = parseRuleSpec(specWith({
    trigger: { kind: 'invocation' },
    conditions: [{ field: 'player.depositedEver', op: 'eq', value: false }],
  }));
  assert.equal(good.ok, true, '手动发放 + 「以前充过值」被拒了 —— 注册送体验金那类活动配不出来');
});

// ── **是非题的编译**:2026-09-18 查出的真缺陷,逐字段各钉一条 ────────────────
//
// 缺陷原样:下拉控件的值是字符串 `'true'`,而求值端 `looseEq(true, 'true')` 恒为 false ——
// 运营在积木台上配出来的「这一注是否中奖 = 中奖」是一条**永不命中**的条件,活动静默不发。
// 它藏住的原因:仓库里所有夹具都是**手写的布尔**,往返守卫永远看不到运营真正走的那条路。
// 所以这几条断言**必须从 `defaultValues` 出发**(= 运营点一下积木得到的那个值)。
// 批 4(2026-09-19)加两个:`event.referred`(经推广注册)· `event.twoFactor`(两步验证登录)。
const BOOL_FIELDS = [
  'event.win', 'player.hasWithdrawnInWindow', 'player.hasOpenWagering', 'player.depositedEver',
  'event.referred', 'event.twoFactor',
];
/** 这个是非题字段放得进哪种触发积木。**一张显式表**,不是「不是这个就是那个」——
 *  后者在加字段时会把新字段测到一个它根本放不进去的触发下,而断言仍然过(空转)。 */
const BOOL_TRIGGER_OF: Record<string, string> = {
  'event.win': 'trigger.bet',
  'event.referred': 'trigger.register',
  'event.twoFactor': 'trigger.login',
  'player.hasWithdrawnInWindow': 'trigger.sweep',
  'player.hasOpenWagering': 'trigger.sweep',
  'player.depositedEver': 'trigger.sweep',
};
test('前置:是非题字段一个都没少(少了下面就有一条在空转)', () => {
  const boolFields = (CONDITION_FIELDS as readonly string[]).filter((f) => CONDITION_FIELD_META[f]?.kind === 'bool');
  assert.deepEqual([...boolFields].sort(), [...BOOL_FIELDS].sort(),
    '是非题字段的清单变了 —— 下面要逐字段各加一条「编译成布尔」的断言');
});
for (const f of BOOL_FIELDS) {
  test(`是非题编译成布尔:${f}(字符串会让条件永不命中)`, () => {
    const g = emptyGraph();
    // 触发选一个这个字段放得进去的(`event.win` 要投注,`depositedEver` 不能充值,
    // 账户类那两个各只属自己那一块)。**查表,不猜** —— 见 `BOOL_TRIGGER_OF`。
    const trig = BOOL_TRIGGER_OF[f];
    assert.ok(trig, `${f} 没登记它该放在哪种触发下 —— 这条断言会在一个放不进去的触发上空转`);
    g.blocks.push({ id: 't', type: trig, values: {}, state: 'filled', guessed: [] });
    const type = condType(f);
    g.blocks.push({ id: 'c', type, values: defaultValues(type), state: 'filled', guessed: [] });
    const conds = (compileGraph(g) as { conditions: Array<{ field: string; value: unknown }> }).conditions;
    assert.equal(typeof conds[0].value, 'boolean',
      `${f} 编译出来是 ${typeof conds[0].value} 而不是布尔 —— 求值端 looseEq(true,'true') 恒为 false,这条条件永不命中且零报错`);
  });
}

// ── 数值题同一条收口(数同类:失效路径与是非题逐字同型)────────────────────
//
// 今天**还没兑现** —— `BlockEditor` 的数值控件用 `InputNumber`,存的本来就是 number。
// 钉它是因为:字符串 `'5000'` 会被 zod 的 `z.string()` 放行,而求值端 `gte/lte` 要求
// `typeof want === 'number'` → 永不命中、零报错。换一种控件、或者手写一张图,
// 它当场变成与是非题一样的缺陷。
test('数值题条件:字符串也收口成数(与是非题同一处),空串不动', () => {
  const g = emptyGraph();
  g.blocks.push({ id: 't', type: 'trigger.deposit', values: {}, state: 'filled', guessed: [] });
  const t = condType('event.usdCents');
  g.blocks.push({ id: 'c', type: t, values: { op: 'gte', value: '5000' }, state: 'filled', guessed: [] });
  const conds = (compileGraph(g) as { conditions: Array<{ value: unknown }> }).conditions;
  assert.equal(conds[0].value, 5000);
  assert.equal(typeof conds[0].value, 'number',
    '金额条件编译出来是字符串 —— zod 的 z.string() 会放行它,而求值端 gte 要求 number,条件永不命中');
  // 空串是「还没填」:**不许补成 0** —— 0 是一个合法但荒谬的门槛(所有充值都满足)。
  // 让它原样落下去被 zod 拒掉,运营看到报错。
  const g2 = emptyGraph();
  g2.blocks.push({ id: 't', type: 'trigger.deposit', values: {}, state: 'filled', guessed: [] });
  g2.blocks.push({ id: 'c', type: t, values: { op: 'gte', value: '' }, state: 'filled', guessed: [] });
  const conds2 = (compileGraph(g2) as { conditions: Array<{ value: unknown }> }).conditions;
  assert.equal(conds2[0].value, '', '空串被补成了一个数 —— 「还没填」变成了一个真实门槛');
});

test('数值题:十个数值字段编译出来都是 number(逐类各一条,不合并)', () => {
  // 合成「至少有一个是 number」的话,把收口改成只认金额那一类照样绿。
  const numeric = (CONDITION_FIELDS as readonly string[])
    .filter((f) => ['money', 'count', 'percent'].includes(CONDITION_FIELD_META[f]?.kind ?? ''));
  assert.ok(numeric.length >= 8, `前置:只找到 ${numeric.length} 个数值型字段,筛选写法失效了`);
  for (const f of numeric) {
    const g = emptyGraph();
    // 充值侧字段配充值触发,投注侧配投注触发,player.* 随便一个都行
    const isBet = ['event.betUsdCents', 'event.multiplier'].includes(f);
    g.blocks.push({ id: 't', type: isBet ? 'trigger.bet' : 'trigger.deposit', values: {}, state: 'filled', guessed: [] });
    const t = condType(f);
    g.blocks.push({ id: 'c', type: t, values: { op: (CONDITION_OPS_OF[f] ?? ['eq'])[0], value: '7' }, state: 'filled', guessed: [] });
    const conds = (compileGraph(g) as { conditions: Array<{ value: unknown }> }).conditions;
    assert.equal(typeof conds[0].value, 'number', `${f} 编译出来不是 number —— 那条条件会永不命中`);
  }
});

// ── 接线:四个消费方**各钉一条**(合并的话删掉任一处照样绿)──────────────────
test('接线:事件执行器按 needsAccountState 决定查不查,并喂进求值', () => {
  const src = read('src/lib/promoExecutor.ts');
  assert.match(src, /needsAccountState\(ps\.spec\.conditions\)/,
    '事件执行器没按 needsAccountState 决定查不查 —— 每一注都多付四次查询');
  assert.match(src, /accountState = wantAccountState \? await accountStateFor\(ev\.tenantId, ev\.userId\)/,
    '事件执行器没解析账户状态');
  assert.match(src, /\n {4}accountState,\n/,
    '事件执行器没把 accountState 喂进 selectPromoRules —— 带这类条件的活动会永远判不满足');
});

test('接线:周期结算喂了账户状态,而且窗口就是本期', () => {
  const src = read('src/lib/promoSweepExecutor.ts');
  assert.match(src, /accountStatesFor\(tenantId, userIds, \{ start: batch\.start, end: batch\.end \}\)/,
    '周期结算没把**本期**窗口传给账户状态 —— 「本期提过款」会按别的窗口算,'
    + '而 PRD §3.3B③ 明写它必须与人群窗口是同一个');
  assert.match(src, /accountState: accountStates\?\.get\(cand\.userId\)/,
    '周期结算没把账户状态喂进条件求值 —— 救援金的三个前置条件会全部判不满足');
  // **绝不许在这里按「此刻」重算周期窗口**(#219 的形态)。
  assert.doesNotMatch(src, /accountStatesFor\([^)]*new Date\(\)/,
    '周期结算按「此刻」算了账户状态的窗口 —— 那正是 #219 让周返现按天重发七次的写法');
});

test('接线:手动发放喂了账户状态', () => {
  const src = read('src/lib/promoInvocationExecutor.ts');
  assert.match(src, /accountState = needsAccountState\(spec\.conditions\)/,
    '手动发放没按 needsAccountState 决定查不查');
  assert.match(src, /conditionsMet\(spec\.conditions, \{[^}]*accountState \}\)/,
    '手动发放没把账户状态喂进条件求值 —— 一条「余额低于 X」的规则对谁都发得出来');
});

test('接线:试算也喂了账户状态(否则运营看到 0 命中,结论是「这个条件没人符合」)', () => {
  const src = read('src/lib/promoDryRun.ts');
  assert.match(src, /accountStateBy = needsAccountState\(spec\.conditions\)/,
    '试算没解析账户状态');
  assert.match(src, /accountState: accountStateBy\?\.get\(ev\.userId\)/,
    '试算没把账户状态喂进求值 —— 带这类条件的活动会预演出 0 命中,'
    + '而运营据此得出「这个条件一个人都不符合」的错误结论(与 valueBand 那次同型)');
});

// ── 取值口径:不许在营销这边另拼一份 where ────────────────────────────────
test('账户状态的取数复用各功能自己的读侧口径', () => {
  const src = read('src/lib/promoPlayerContext.ts');
  // 余额:走 `getUserBalance`(玩家在钱包页看到的那个数,同一个函数)
  assert.match(src, /getUserBalance\(userId, tenantId, ACCOUNT_CURRENCY\)/,
    '余额没走 getUserBalance —— 另拼一份的形态是「钱包页说 $5,活动认为 $0」');
  // 进行中打码:与 memberBadges / getBonusSummary 同一个谓词
  assert.match(src, /bonusGrant\.findFirst\(\{ where: \{ tenantId, userId, status: 'ACTIVE' \}/,
    '「进行中的打码」没用 status=ACTIVE —— 与玩家在「我的奖金」里看到的那一笔账不同口径');
  // 「本期提过款」:**不算退回的**,而不是正向列举(新增状态默认算成「提过款」= 收紧)
  assert.match(src, /REFUNDED_WITHDRAWAL_STATUSES = \['CANCELLED', 'FAILED'\]/,
    '「本期提过款」改成了正向列举 —— 将来新增一个提现状态会被默认漏掉(fail-open)');
  assert.match(src, /status: \{ notIn: \[\.\.\.REFUNDED_WITHDRAWAL_STATUSES\] \}/,
    '没按「不算退回的」写 —— 正向列举漏掉新状态时是少算一笔提款,救援金会多发');
});

test('隔离:账户状态的每一条查询都带租户作用域', () => {
  const src = read('src/lib/promoPlayerContext.ts');
  const from = src.indexOf('export async function accountStateFor');
  assert.ok(from > 0, '前置:没找到账户状态那两个函数,本条在空转');
  const region = src.slice(from);
  const queries = [...region.matchAll(/prisma\.(\w+)\.(findFirst|findMany)\(\{\s*\n?\s*where: \{([^}]*)/g)];
  assert.ok(queries.length >= 6, `前置:只扫到 ${queries.length} 条查询,扫描写法失效了`);
  for (const q of queries) {
    assert.match(q[3], /tenantId/, `${q[1]}.${q[2]} 的 where 里没有 tenantId —— 隔离红线`);
  }
});

// ── 入账那一侧:三个入账点 + 补漏都要带「当天第几笔」──────────────────────
test('三个入账点都带上了「当天第几笔」,而且与终身名次在同一把锁内算', () => {
  const src = read('src/lib/deposits.ts');
  const sites = [...src.matchAll(/AnalyticsEvents\.depositCredited\(/g)];
  assert.equal(sites.length, 3, `入账点从 3 个变成了 ${sites.length} 个 —— 新增的那条也要带当天名次`);
  // 逐处各钉一条(②⁷):合并的话漏掉一个入账点照样绿,而从那条路进来的充值
  // 永远拿不到「每日首存加赠」。
  for (const [i, m] of sites.entries()) {
    const seg = src.slice(m.index!, m.index! + 400);
    assert.match(seg, /depositIndexToday: depositIndex\.indexToday/,
      `第 ${i + 1} 个入账点没带「当天第几笔」—— 从这条路进来的充值配不到每日首存加赠`);
  }
  // **同一把 advisory 锁**:两个名次都要在它里面算。锁外数的话,两笔并发入账会
  // 双双算出「今天第 1 笔」→ 每日首存加赠发两笔(账目全对、零报错)。
  const fn = src.slice(src.indexOf('async function depositIndexInTx'));
  const body = fn.slice(0, fn.indexOf('\n}'));
  assert.match(body, /pg_advisory_xact_lock/, '名次不在 advisory 锁内算 —— 并发入账会算出同一个名次');
  assert.ok(body.indexOf('pg_advisory_xact_lock') < body.indexOf('creditedAt: { gte: dayStart }'),
    '「当天第几笔」的计数排在了加锁之前 —— 那把锁就白取了');
  assert.match(body, /tzDayStartUtc\(new Date\(\), tenant \? tenantTzOffsetMin\(tenant\)/,
    '日界没按租户时区切 —— 「每日首存」会在租户那边的下午某个点重置(ADR-42)');
});

test('补漏也带「当天第几笔」,而且按那一笔的入账时刻算,不是按今天', () => {
  const src = read('src/lib/promoBackfill.ts');
  assert.match(src, /depositIndexToday: priorToday \+ 1/,
    '补漏出来的充值事件没有「当天第几笔」—— 它与实时入账是同一批钱,'
    + '表现是「同样两笔充值,晚到的那笔拿不到加赠」');
  assert.match(src, /tzDayStartUtc\(o\.creditedAt,/,
    '补漏按「今天」算当天名次 —— 那是 #171 的原样复发(补一笔三天前的充值会算成今天的名次)');
});
