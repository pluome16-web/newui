import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  RuleSpecSchema, parseRuleSpec, contentHashOf, nextVersion, amountFor, wageringFor,
  riskBandBlocks, TRIGGER_EVENTS_2A, RULE_ACTIONS_2A, CONDITION_FIELDS, POPULATION_PROVIDERS,
  EVENT_FIELDS_BY_TRIGGER, formulaBasisField, type Formula,
} from '../src/lib/promoRules';
import { depositBonusCents, type DepositBonusTerms } from '../src/lib/promoFormulas';

const ROOT = join(__dirname, '..');
import { compileGraph, decompileSpec, emptyGlobals, type Block, type RuleGraph } from '../src/lib/promoBlocks';

// L3 规则 DSL 的守卫(阶段 2a A4)。分三类:
//   ① 准入面锁 —— 扩枚举时强制回来想清楚(不是"以后记得")
//   ② 经济不变量 —— §3.4d 的铁律做成 zod 拒绝,不靠审批人肉眼
//   ③ 翻译等价 —— DSL 公式与 promoFormulas 基线逐 fixture 相等

const OK_SPEC = {
  trigger: { kind: 'event', event: 'deposit.credited' },
  window: { startsAt: null, endsAt: null },
  conditions: [{ field: 'event.depositIndex', op: 'eq', value: 1 }],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'percentOf', of: 'event.usdCents', percent: 50, capCents: '100000' },
    params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
  }],
  limits: {},
  budgetRef: { kind: 'campaign', campaignId: 'c1', mode: 'strict' },
};

// ── ① 准入面锁 ─────────────────────────────────────────────────────────────
// 2026-08-01 地基批 1:`bet.settled` 已放开(riskBand 物化 #156 早已落地;性能契约由
// 执行器的「按事件型短路」承担 —— 没配投注活动的租户零业务查询)。守卫**没有放松**,
// 只是钉的东西换了:从「这个事件不许进」换成「进来的每个事件都必须有字段归属条目」。
test('触发事件面快照锁 + 每个触发事件都有 event.* 字段归属', () => {
  assert.deepEqual([...TRIGGER_EVENTS_2A],
    ['deposit.credited', 'bet.settled', 'round.settled', 'user.registered', 'user.login', 'wallet.bound'],
    '再加触发事件?先想清楚它的对价 —— bet.settled 那次的对价是「短路 + perUser/startsAt 必填 + 只能 BONUS 打码基数」');
  // ── 账户类三型的对价(批 4,2026-09-19),按这条减速带的要求写明 ──────────────
  // ① **emit 是 post-commit + `.catch` 吞的**(不许改:埋点绝不能挡住注册 / 登录 / 绑定),
  //    所以对价是 **anti-join 补漏**,而且**补漏先行、翻档在后**
  //    (`test/eventTypes.test.ts` 那条「要么入事务、要么有补漏」逐型钉着接线);
  // ② **没有充值上下文** → 打码基数只能 BONUS(统一闸 `wageringBasisMustBeBonus`);
  // ③ **必须设开始时间** —— 深回填会把存量历史事件全判进窗口,等于给全站老玩家各补发一笔;
  // ④ **「当日首次登录」靠幂等键的日期后缀成立**,不是靠条件也不是靠限领次数
  //    (`promoEventInput.accountAnchor`;给终身键的话玩家第二天领不到且零报错);
  // ⑤ **没有金额** → 金额公式只有「固定金额」一档(别的档的基数字段都不属于这三型,
  //    zod 的归属校验自动拒;积木台也只给这一档,免得运营填完才被弹回来);
  // ⑥ **绑定手机没有一起做** —— 全库没有手机号字段、没有绑定动作、没有 emit 源,
  //    造一个零 emit 源的触发型 = 运营配得出一条永不触发的活动。
  // ── `round.settled` 的对价(批 4a,2026-09-12),按这条减速带的要求写明 ──────
  // ① **一局可能来多条事件**(免费旋转多次派彩,契约原文「每 round ≥1 条」)。
  //    发放靠锚在 roundId 的幂等键挡住重发;**进度类任务有意不跟过来** ——
  //    连赢/连输/活跃天是计数器,没有那种锚,一局多条会多数几次。
  // ② **同名字段换了含义**:`event.betUsdCents` 从「这一注」变成「这一局总共」。
  //    对价是标签必须按触发口径分叉,写死一种说法在另一种口径下就是错的。
  // ③ **免费旋转可能少发**:第一条事件看到的是当时的累计值。明写接受,
  //    与返佣在同一处接受的是同一笔对价(整轮判据,不补差)。
  // ④ 存量规则的覆盖面**一个字没变** —— 它们声明的是 `bet.settled`,整局事件匹配不上。
  // 漏配归属 = 该事件的 event.* 条件全部取不到值 → 规则永不命中且零信号(#221 同型)。
  // `Record<TriggerEvent,…>` 已让 typecheck 红,这里再钉一次运行时:值集不许为空。
  for (const ev of TRIGGER_EVENTS_2A) {
    const own = EVENT_FIELDS_BY_TRIGGER[ev];
    assert.ok(own && own.length > 0, `${ev} 没有 event.* 字段归属条目`);
    for (const f of own) {
      assert.ok((CONDITION_FIELDS as readonly string[]).includes(f), `${ev} 归属的 ${f} 不在 CONDITION_FIELDS 白名单里`);
    }
  }
});

// ── 投注触发的三道硬闸(地基批 1)。逐条证伪过:去掉任一条,对应断言变红。 ──────
const BET_SPEC = {
  trigger: { kind: 'event', event: 'bet.settled' },
  window: { startsAt: '2026-08-01T00:00:00.000Z', endsAt: null },
  conditions: [{ field: 'event.win', op: 'eq', value: true }],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'percentOf', of: 'event.betUsdCents', percent: 5, capCents: '2000' },
    params: { maxConvertCents: '5000', expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
  }],
  limits: { perUser: { max: 5, period: 'day' } },
  budgetRef: { kind: 'rule', mode: 'strict' },
};

test('投注触发:合法 spec 过 zod(基线 —— 下面三条证伪才有意义)', () => {
  const r = RuleSpecSchema.safeParse(BET_SPEC);
  assert.ok(r.success, `基线 spec 应通过:${!r.success ? JSON.stringify(r.error.issues) : ''}`);
});

test('投注触发:perUser 必填(玩家可零成本反复制造触发,不限次=可刷穿)', () => {
  const { limits: _drop, ...rest } = BET_SPEC;
  assert.ok(!RuleSpecSchema.safeParse({ ...rest, limits: {} }).success, '不设每人限领必须被拒');
});

test('投注触发:startsAt 必填(否则深回填会把存量历史注单全判进窗口)', () => {
  assert.ok(!RuleSpecSchema.safeParse({ ...BET_SPEC, window: { startsAt: null, endsAt: null } }).success,
    '没有开始时间的投注规则必须被拒');
});

test('投注触发:打码基数只能 BONUS(数同类 #220 —— 无充值上下文时其余档算出 0 打码)', () => {
  for (const basis of ['DEPOSIT', 'DEPOSIT_PLUS_BONUS']) {
    const spec = {
      ...BET_SPEC,
      actions: [{ ...BET_SPEC.actions[0], params: { ...BET_SPEC.actions[0].params, wageringBasis: basis } }],
    };
    assert.ok(!RuleSpecSchema.safeParse(spec).success, `${basis} 基数必须被拒(会发出无打码现金)`);
  }
});

// ⚠️ 这条是 2026-08-01 全量回归抓到的**真缺陷**的钉子(初版把 ladder 的 `byIndex`
// 当成金额基数返回 → 基数取 0 → 阶梯活动金额恒 0 → 整类活动静默停发,单测全绿)。
// 判据:每种公式的基数字段必须是**金额**字段,`event.depositIndex` 永远不是基数。
test('公式基数:ladder 的基数是充值额,byIndex 只是档位选择器', () => {
  assert.equal(formulaBasisField({ kind: 'ladder', byIndex: 'event.depositIndex', percents: [50] }), 'event.usdCents');
  assert.equal(formulaBasisField({ kind: 'percentOf', of: 'event.usdCents', percent: 50, capCents: '1' }), 'event.usdCents');
  assert.equal(formulaBasisField({ kind: 'percentOf', of: 'event.betUsdCents', percent: 5, capCents: '1' }), 'event.betUsdCents');
  assert.equal(formulaBasisField({ kind: 'tiered', of: 'event.usdCents', tiers: [{ minCents: 1, bonusCents: 1 }] }), 'event.usdCents');
  assert.equal(formulaBasisField({ kind: 'fixed', amountCents: '1' }), null, 'fixed 是定额,不读事件');
  // 任何公式的基数都不许是笔序(它不是金额,拿它当基数金额恒算错)
  for (const f of [
    { kind: 'ladder', byIndex: 'event.depositIndex', percents: [50] },
    { kind: 'percentOf', of: 'event.usdCents', percent: 50, capCents: '1' },
  ] as Formula[]) {
    assert.notEqual(formulaBasisField(f), 'event.depositIndex', '笔序不是金额基数');
  }
});

test('事件字段归属:条件与公式基数都不许跨事件引用', () => {
  // 投注规则写充值字段 → 取不到值 → 永不命中(静默)
  assert.ok(!RuleSpecSchema.safeParse({ ...BET_SPEC, conditions: [{ field: 'event.usdCents', op: 'gte', value: 1000 }] }).success,
    '投注规则引用 event.usdCents 必须被拒');
  // 投注规则的公式基数写充值额 → 基数取 0 → 金额恒 0
  assert.ok(!RuleSpecSchema.safeParse({
    ...BET_SPEC,
    actions: [{ ...BET_SPEC.actions[0], amount: { kind: 'percentOf', of: 'event.usdCents', percent: 5, capCents: '2000' } }],
  }).success, '投注规则的公式基数写 event.usdCents 必须被拒');
  // 反向:充值规则引用投注字段
  assert.ok(!RuleSpecSchema.safeParse({ ...OK_SPEC, conditions: [{ field: 'event.win', op: 'eq', value: true }] }).success,
    '充值规则引用 event.win 必须被拒');
});

test('动作面快照锁(批 4b 扩入 grantRateBoost,不变量已同批落地)', () => {
  assert.deepEqual([...RULE_ACTIONS_2A], ['grantLockedBonus', 'creditCash', 'grantRateBoost'],
    '再加动作?先想清楚它的经济不变量 —— creditCash 那次的对价是「有界才允许」(ADR-24)');
});

// ── `grantRateBoost` 的经济不变量(批 4b,2026-09-12)────────────────────────
// 它发的不是钱,是**今后按更高比例算**的承诺 —— 危险因此不在单笔,在「一直多发」。
// 五道边界,每一道都对应一种会静默超发的形态,下面逐条钉:
//   ① **额度是硬上限**且不可恢复(用完即核销,`boostPayout` + 锁内扣减);
//   ② **额度占活动预算**(PO 2026-09-12 拍板)—— 不占的形态是运营配了预算、它一分不管;
//   ③ **只能加不能减**(`boostBps` 必须为正)——调低是商务决定,不该藏在活动里;
//   ④ **必有兜底止期**(默认 90 天)——额度制没有自然终点;
//   ⑤ **加成不能架空既有封顶** —— 日封顶仍排在加成之后(行为断言在 promoBoostWiring)。
const BOOST_ACTION = {
  type: 'grantRateBoost',
  amount: { kind: 'fixed', amountCents: '100000' },
  params: { boostKind: 'rebate', boostBps: 2500 },
};
const BOOST_SPEC = (params: Record<string, unknown>) => ({
  trigger: { kind: 'invocation' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [{ ...BOOST_ACTION, params }],
  limits: { perUser: { max: 1 } },
  budgetRef: { kind: 'rule', mode: 'strict' },
});

test('加成③:比例只能加不能减(0 与负数都拒)', () => {
  assert.equal(parseRuleSpec(BOOST_SPEC({ boostKind: 'rebate', boostBps: 2500 })).ok, true, '正常的加成配置过不了 zod');
  assert.equal(parseRuleSpec(BOOST_SPEC({ boostKind: 'rebate', boostBps: 0 })).ok, false, '加成 0 被放行 —— 配得出一条什么都不做的活动');
  assert.equal(parseRuleSpec(BOOST_SPEC({ boostKind: 'rebate', boostBps: -2500 })).ok, false,
    '**负加成被放行** —— 那是拿活动偷偷调低某个玩家的返水,而这条 DSL 明确只能加不能减');
});

test('加成:种类只认纯层那份值集,止期必须是正整数天', () => {
  assert.equal(parseRuleSpec(BOOST_SPEC({ boostKind: 'referral', boostBps: 100 })).ok, true);
  assert.equal(parseRuleSpec(BOOST_SPEC({ boostKind: 'deposit', boostBps: 100 })).ok, false, '认不出的加成种类被放行 —— 落库之后没有任何计提会读它');
  assert.equal(parseRuleSpec(BOOST_SPEC({ boostKind: 'rebate', boostBps: 100, boostDays: 0 })).ok, false, '止期 0 天被放行');
  assert.equal(parseRuleSpec(BOOST_SPEC({ boostKind: 'rebate', boostBps: 100, boostDays: 90 })).ok, true);
  // `.strict()`:多写一个参数要当场拒,不能静默吃掉(假配置面)。
  assert.equal(parseRuleSpec(BOOST_SPEC({ boostKind: 'rebate', boostBps: 100, quotaCents: '1' })).ok, false,
    '多写的参数被静默吃掉 —— 运营会以为它生效了');
});

test('加成①:额度就是 `amount`,而它恒为正(0 额度的活动发不出来)', () => {
  const zero = {
    ...BOOST_SPEC({ boostKind: 'rebate', boostBps: 2500 }),
    actions: [{ ...BOOST_ACTION, amount: { kind: 'fixed', amountCents: '0' }, params: { boostKind: 'rebate', boostBps: 2500 } }],
  };
  // zod 放行 0(金额公式面统一如此),**执行器那一层按 `zero-amount` 跳过** ——
  // 这一条钉的是「额度不会是 0」这个不变量在链路上有人管,而不是它在哪一层管。
  assert.equal(parseRuleSpec(zero).ok, true);
  const rewards = readFileSync(join(ROOT, 'src/lib/rewards.ts'), 'utf8');
  assert.match(rewards, /if \(a\.amountCents <= 0n\) throw new Error\('发放金额必须大于 0'\);/,
    'L1 不再拦 0 额度 —— 一条额度为 0 的加成会挂在玩家身上,永远「生效中」却一分不多给');
});

test('加成②:额度要占活动预算(不占 = 运营配的预算一分不管这类活动)', () => {
  const rewards = readFileSync(join(ROOT, 'src/lib/rewards.ts'), 'utf8');
  const body = rewards.slice(rewards.indexOf('export function grantRateBoost('));
  assert.match(body.slice(0, 400), /return runGrant\(tx, a, PRIMITIVE_GRANT_BOOST/,
    '加成没走 `runGrant` —— 预算、幂等闸、审计行三样会一起丢');
  // `runGrant` 里预算那两步是共用的,所以「走了 runGrant」就等于「占了预算」。
  // 这里再钉一条它自己的:记账那一步返回空,**而预算那两步不在可选之列**。
  assert.match(rewards, /await checkBudget\(tx, a\.budgetRef, a\.amountCents, a\.tenantId, cur\);/);
  assert.match(rewards, /await commitBudget\(tx, a\.budgetRef, a\.amountCents, a\.tenantId, cur\);/);
});

// ── 经济不变量②(2b B2 落地 / 2026-07-25 修订)──────────────────────────────
// 原口径「creditCash 只允许 sweep/invocation」在运营提出免打码充值礼金的用例后改成
// **有界才允许**(ADR-24)。危险从来不是"发一笔现金",是**充值→提现→再充值的自动循环**
// —— 单笔 cap 挡金额、挡不住频次。三道独立边界:限领(掐循环)/ 金额上限 / 预算。
const CASH_ACTION = {
  type: 'creditCash',
  amount: { kind: 'percentOf', of: 'event.usdCents', percent: 10, capCents: '50000' },
  params: {},
};
const SWEEP_SPEC = {
  trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [CASH_ACTION],
  limits: {},
  budgetRef: { kind: 'campaign', campaignId: 'c1', mode: 'strict' },
};

// ── 经济不变量② **已于 2026-09-19 撤销** ──────────────────────────────────────
//
// 这两条断言原来钉的是反向:「creditCash 绑事件触发必须被拒」「配了限领也不放行」。
// PO 2026-09-19 拍板撤销(PRD `docs/prd/2026-09-19-uncapped-cash-on-event.md`,
// ADR-24 正文已加勘误)。
//
// ⚠️ **换向而不是删掉,理由写死在这里**:这件事刚从「禁止」翻成「允许」,
// 正是最该被钉住的时刻 —— 删掉之后「事件触发能不能配免打码现金」就**没有任何断言在管**,
// 下一次重构把它悄悄挡回去(比如给 `creditCash` 加个别的前置条件),不会有任何东西响,
// 而表现是运营配得出来、保存被拒、看不懂为什么。
//
// **逐型各一条,不合并**:三种事件触发共用一个 `trigger.kind === 'event'` 判定,
// 但将来完全可能有人只对其中一型加限制。合并成「至少有一型能过」的话,
// 另外两型被挡住照样绿(纪律 ②⁷)。
for (const [event, label] of [
  ['deposit.credited', '充值到账'],
  ['bet.settled', '每注结算'],
  ['round.settled', '每局结算'],
] as const) {
  test(`免打码现金可以绑「${label}」触发(不变量②已撤销,2026-09-19)`, () => {
    const spec = {
      ...OK_SPEC,
      trigger: { kind: 'event', event },
      actions: [event === 'deposit.credited' ? CASH_ACTION
        : { type: 'creditCash', amount: { kind: 'fixed', amountCents: '500' }, params: {} }],
      // ⚠️ 投注类触发要换掉三样,否则红的是**别的闸**而不是本条(第一版就栽在这:
      //   `OK_SPEC` 自带充值字段的条件与基数,换触发后字段归属对不上而被拒 ——
      //   那道闸拦得对,与本次撤销无关。证伪时「红了」不等于「红对了」,纪律 ②ᵉ):
      //   ① 条件字段换成本触发提供的;② 金额公式换成不读事件的 `fixed`;
      //   ③ 补上投注触发自己那两条硬约束(必须限领 + 必须有起点),它们仍在。
      ...(event === 'deposit.credited' ? {} : {
        conditions: [{ field: 'event.betUsdCents', op: 'gte', value: 1000 }],
        limits: { perUser: { max: 1 } },
        window: { startsAt: new Date('2026-01-01').toISOString(), endsAt: null },
      }),
    };
    const r = RuleSpecSchema.safeParse(spec);
    assert.ok(r.success, `${label} + creditCash 应该放行,实际被拒:`
      + (r.success ? '' : r.error.issues.map((i) => i.message).join(' / ')));
  });
}

test('撤销的只有不变量②:**①③与风控硬闸都还在**(别顺手一起拆)', () => {
  // ① percentOf 必须封顶 —— 它挡的是单笔金额,与本次撤销无关。
  const noCap = {
    ...OK_SPEC,
    actions: [{ type: 'creditCash', amount: { kind: 'percentOf', of: 'event.usdCents', percent: 50 }, params: {} }],
  };
  assert.ok(!RuleSpecSchema.safeParse(noCap).success,
    '经济不变量①(percentOf 必须 capCents)不在本次撤销范围内,必须仍然拒');

  // ③ 投注触发的锁定奖金打码基数只能 BONUS —— 同上。
  const badBasis = {
    ...OK_SPEC,
    trigger: { kind: 'event', event: 'bet.settled' },
    limits: { perUser: { max: 1 } },
    window: { startsAt: new Date('2026-01-01').toISOString(), endsAt: null },
    actions: [{ type: 'grantLockedBonus', amount: { kind: 'fixed', amountCents: '500' },
      params: { expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'DEPOSIT', wageringScope: 'ALL_GAMES', maxConvertCents: null } }],
  };
  assert.ok(!RuleSpecSchema.safeParse(badBasis).success,
    '经济不变量③(投注触发打码基数只能 BONUS)不在本次撤销范围内,必须仍然拒');
});

test('不变量③:invocation 的锁定礼金只能按 BONUS 基数算打码(#220)', () => {
  // `wageringRequired = 基数 × 倍数`,而 invocation **没有充值上下文**(执行器只能传 0n)。
  // 于是 DEPOSIT 基数会算出 **0 打码** —— 一份写着「3 倍打码锁定礼金」、四眼照常批过的 spec,
  // 发出去的实际是无打码现金,首笔任意投注即全额转可提现。审批人看不出来,账目也全对。
  const lockedWith = (wageringBasis: string) => ({
    trigger: { kind: 'invocation' },
    window: { startsAt: null, endsAt: null },
    conditions: [],
    actions: [{
      type: 'grantLockedBonus',
      amount: { kind: 'fixed', amountCents: '50000' },
      params: { maxConvertCents: null, expiryDays: 30, wageringMultiplier: 3, wageringBasis, wageringScope: 'ALL_GAMES' },
    }],
    limits: {},
    budgetRef: { kind: 'rule', mode: 'strict' },
  });

  for (const basis of ['DEPOSIT', 'DEPOSIT_PLUS_BONUS']) {
    const r = RuleSpecSchema.safeParse(lockedWith(basis));
    assert.ok(!r.success, `invocation + grantLockedBonus + ${basis} 必须被拒(会算出 0 打码)`);
  }
  assert.ok(RuleSpecSchema.safeParse(lockedWith('BONUS')).success, 'BONUS 基数是唯一有意义的选择,必须放行');

  // 反向:event / sweep 触发有真实基数,DEPOSIT 基数合法 —— 闸不能误伤它们。
  const eventLocked = { ...OK_SPEC, actions: [{ ...OK_SPEC.actions[0], params: { ...OK_SPEC.actions[0].params, wageringBasis: 'DEPOSIT' } }] };
  assert.ok(RuleSpecSchema.safeParse(eventLocked).success, 'event 触发有真实充值额,DEPOSIT 基数合法');

  // sweep 也必须真的构造出来断言(2026-07-28:此前只有注释声称 sweep 合法,却从没建过
  // sweep+DEPOSIT 的 spec —— 那样「把闸误扩到非 event」不会被这条测试挡住)。sweep 的基数
  // 是人群净亏损(执行器传 cand.basisCents,非 0)且 amount<=0 即跳过,DEPOSIT 是真实打码要求。
  const sweepLocked = {
    trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' },
    window: { startsAt: null, endsAt: null }, conditions: [],
    actions: [{
      type: 'grantLockedBonus',
      amount: { kind: 'percentOf', of: 'event.usdCents', percent: 10, capCents: '10000' },
      params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'DEPOSIT', wageringScope: 'ALL_GAMES' },
    }],
    limits: {}, budgetRef: { kind: 'rule', mode: 'strict' },
  };
  assert.ok(RuleSpecSchema.safeParse(sweepLocked).success, 'sweep 触发有真实基数(净亏损),DEPOSIT 基数合法 —— 闸只挡 invocation');
});

test('充值奖励三档打码基准:event 触发全部合法,且往返不丢(2026-07-28)', () => {
  // 核心没变:三档都要过 zod,而且**存进去再打开来必须还是那一档** ——
  // 丢了的形态是「编辑一保存被静默打回 BONUS」,账目全对、打码要求变小、零报错。
  // 2026-09-11 把载体从「模板 build → paramsOf」换成「积木编译 → 反编译」(模板层已退役)。
  for (const basis of ['BONUS', 'DEPOSIT', 'DEPOSIT_PLUS_BONUS']) {
    const g: RuleGraph = {
      blocks: [
        { id: 't', type: 'trigger.deposit', values: {}, state: 'filled', guessed: [] },
        {
          id: 'r', type: 'reward.bonus', state: 'filled', guessed: [],
          values: {
            formula: 'percentOf', percent: 50, capCents: '10000',
            wageringMultiplier: 3, wageringBasis: basis, wageringScope: 'ALL_GAMES',
            expiryDays: 7, maxConvertCents: null,
          },
        } as Block,
      ],
      globals: { ...emptyGlobals(), perUserMax: 1 },
    };
    const spec = compileGraph(g);
    assert.ok(RuleSpecSchema.safeParse(spec).success, `充值 + ${basis} 基准必须过 zod`);
    const back = decompileSpec(spec);
    assert.ok(back.ok, `${basis}:配置反编译不回来`);
    const reward = back.ok ? back.graph.blocks.find((b) => b.type === 'reward.bonus') : undefined;
    assert.equal(reward?.values.wageringBasis, basis, `${basis} 基准必须原样回来 —— 否则编辑保存会静默改成 BONUS`);
  }
});

test('不变量②反向:creditCash 在 sweep / invocation 下合法', () => {
  assert.ok(RuleSpecSchema.safeParse(SWEEP_SPEC).success, 'sweep + creditCash 合法');
  assert.ok(RuleSpecSchema.safeParse({
    ...SWEEP_SPEC, trigger: { kind: 'invocation' }, limits: {},
  }).success, 'invocation + creditCash 合法');
});

test('creditCash 没有打码参数 —— 填了会被拒,而不是被静默忽略', () => {
  const withWager = { ...SWEEP_SPEC, actions: [{ ...CASH_ACTION, params: { wageringMultiplier: 3 } }] };
  assert.ok(!RuleSpecSchema.safeParse(withWager).success,
    '无打码现金填打码倍数 = 作者误解;静默忽略会让他以为配置生效了');
});

test('非事件触发不得引用 event.* 条件(求值时没有事件,会静默判不满足)', () => {
  const bad = { ...SWEEP_SPEC, conditions: [{ field: 'event.usdCents', op: 'gte', value: 100 }] };
  const r = RuleSpecSchema.safeParse(bad);
  assert.ok(!r.success, 'sweep 规则带 event.* 条件必须被拒');
});

test('sweep 的 population 只能取白名单(域内 provider,绝不在 DSL 重造聚合)', () => {
  // 名单是**产品决定**(加一个人群算法要有人显式改这一行),顺序也钉住。
  // 2026-09-20 加 `netDeposit`(「累计存款阶梯」,PRD 2026-09-18-deposit-sum-sweep)。
  assert.deepEqual([...POPULATION_PROVIDERS], ['netLoss', 'netDeposit']);
  assert.ok(!RuleSpecSchema.safeParse({
    ...SWEEP_SPEC, trigger: { kind: 'sweep', population: 'bogus', period: 'WEEKLY' },
  }).success, '未注册的 provider 必须被拒');
});

test('条件字段白名单**不含 riskBand**(有意偏离 §3.4b;责任博彩红线)', () => {
  assert.ok(!(CONDITION_FIELDS as readonly string[]).includes('player.riskBand'),
    'riskBand 只允许作引擎级硬闸,不允许作规则条件 —— 否则等于开出「按风险画像定向发营销」');
  assert.ok(!RuleSpecSchema.safeParse({
    ...OK_SPEC, conditions: [{ field: 'player.riskBand', op: 'eq', value: 'low' }],
  }).success, 'riskBand 作条件必须被 zod 拒');
});

test('引擎级硬闸:riskBand=high 一律不发,且不可由规则表达', () => {
  assert.equal(riskBandBlocks('high'), true);
  assert.equal(riskBandBlocks('medium'), false);
  assert.equal(riskBandBlocks(null), false);
});

// ── ② 经济不变量 ───────────────────────────────────────────────────────────
test('不变量①:percentOf 必须带 cap(继承 PERCENT 强制 maxBonus 的既有铁律)', () => {
  const noCap = { ...OK_SPEC, actions: [{ ...OK_SPEC.actions[0], amount: { kind: 'percentOf', of: 'event.usdCents', percent: 50 } }] };
  assert.ok(!RuleSpecSchema.safeParse(noCap).success, '无 cap 的百分比 = 无上限敞口,必须被拒');
});

test('不变量③:任何规则必须有 budgetRef,DSL 表达不出「不受预算约束」', () => {
  assert.ok(!RuleSpecSchema.safeParse({ ...OK_SPEC, budgetRef: { kind: 'none', reason: '不限' } }).success,
    "kind:'none' 在 DSL 里不存在(rewards.ts 的 BudgetRef 有,那是给域内直发的)");
  const { budgetRef: _drop, ...noBudget } = OK_SPEC;
  assert.ok(!RuleSpecSchema.safeParse(noBudget).success, 'budgetRef 缺失必须被拒(§3.4d③ 内控作案面)');
});

test('动作参数全部必填 —— 「忘了写」不得和「故意不限」长得一样', () => {
  const p = OK_SPEC.actions[0].params;
  for (const k of ['maxConvertCents', 'expiryDays', 'wageringMultiplier', 'wageringBasis'] as const) {
    const { [k]: _omit, ...rest } = p;
    const bad = { ...OK_SPEC, actions: [{ ...OK_SPEC.actions[0], params: rest }] };
    assert.ok(!RuleSpecSchema.safeParse(bad).success, `${k} 缺失必须被拒`);
  }
  // maxConvertCents 允许 null,但要**显式**写出来(= 不限转换上限)
  assert.ok(RuleSpecSchema.safeParse(OK_SPEC).success, 'maxConvertCents 显式 null 是合法的');
});

// ── 打码贡献范围:从「可省的 unknown」改成「必填二选一」(2026-07-25)────────────
// 旧字段 `wageringGameScope: z.unknown().nullable().default(null)` 是**第四个假配置面**,
// 而且比前三个更糟:DSL 接受它、注释当真配置解释,**三个执行器一次都没传给
// grantLockedBonus** —— 手写进 JSON 也不生效。同时 VIP 礼金用同一机制且真的在按游戏
// 加权(vipRewards 传 wagerScopeSnapshot),于是同一套打码引擎跑出两套口径:
// VIP 礼金按权重算打码,充值奖金不算 → 玩家可以用最低波动的游戏刷穿充值奖金。
test('打码范围必填 —— 「忘了写」不得和「全游戏 100%」长得一样', () => {
  const { wageringScope: _omit, ...rest } = OK_SPEC.actions[0].params;
  assert.ok(!RuleSpecSchema.safeParse({ ...OK_SPEC, actions: [{ ...OK_SPEC.actions[0], params: rest }] }).success,
    '省略 wageringScope 必须被拒:它直接决定打码进度怎么算,默默兜底成 100% 正是旧字段的老路');
});

test('打码范围只有两档,且**不许在 spec 里写逐游戏费率**', () => {
  for (const v of ['ALL_GAMES', 'GAME_PLANE']) {
    const p = { ...OK_SPEC.actions[0].params, wageringScope: v };
    assert.ok(RuleSpecSchema.safeParse({ ...OK_SPEC, actions: [{ ...OK_SPEC.actions[0], params: p }] }).success, `${v} 必须放行`);
  }
  // 逐游戏费率表塞不进来 —— tenant.config.gamePlane 是那份数据的唯一事实源,
  // 再开一处就是两个源头,而打码权重漂移是**静默的资金泄漏**(钱照发,只是打码算少了)。
  for (const bad of [{ games: { slots: 5000 } }, 'gamePlane', null, 10000]) {
    const p = { ...OK_SPEC.actions[0].params, wageringScope: bad };
    assert.ok(!RuleSpecSchema.safeParse({ ...OK_SPEC, actions: [{ ...OK_SPEC.actions[0], params: p }] }).success,
      `wageringScope 不接受 ${JSON.stringify(bad)} —— 只能是两个枚举之一`);
  }
});

test('strict:多余键一律拒(schema 漂移守卫)', () => {
  assert.ok(!RuleSpecSchema.safeParse({ ...OK_SPEC, extra: 1 }).success);
  assert.ok(!RuleSpecSchema.safeParse({ ...OK_SPEC, limits: { bogus: 1 } }).success);
});

// ── limits 收窄(#225,2026-07-25)──────────────────────────────────────────
// `perUser.window` 与 `dedupeBy` 曾经存在于 DSL、写进每条 spec、进 contentHash、
// 在后台 JSON 面板里显示,而**全库没有一行代码读它们的值**。
// 删掉之后这两条断言就是"不许再加回来"的闸:加回来必须同时实现消费面,
// 否则这里红。**注意它靠的是 `.strict()`** —— 所以下面同时钉住 strict 没被放松。
test('limits 只剩 perUser.max —— `window` 加不回来(加了必须同时实现计数的时间过滤)', () => {
  const withWindow = { ...OK_SPEC, limits: { perUser: { max: 1, window: 'day' } } };
  assert.ok(!RuleSpecSchema.safeParse(withWindow).success,
    'perUser.window 必须被拒:计数实现(promoPriorGrants)按 (租户,用户,规则) 数总数,没有任何时间过滤 —— '
    + '接受这个字段就等于告诉运营「每天限领 1 次」能用,而实际是终身一次,且零信号');
  assert.ok(RuleSpecSchema.safeParse({ ...OK_SPEC, limits: { perUser: { max: 1 } } }).success,
    '不带 window 的限领是唯一合法写法');
});

test('limits 只剩 perUser.max —— `dedupeBy` 加不回来(去重粒度由触发方式唯一决定)', () => {
  for (const v of ['event.id', 'event.orderId', 'user+window']) {
    assert.ok(!RuleSpecSchema.safeParse({ ...OK_SPEC, limits: { dedupeBy: v } }).success,
      `dedupeBy:'${v}' 必须被拒:三个执行器的幂等键后缀是各自写死的(event→orderId / sweep→periodKey:userId / invocation→opRef),`
      + '它从来不是配置项 —— 运营选错不会得到新玩法,只会重复发钱或漏发');
  }
});

test('limits 允许为空(不限领)—— 收窄不得把「不限次」也一起禁掉', () => {
  assert.ok(RuleSpecSchema.safeParse({ ...OK_SPEC, limits: {} }).success,
    '省略 perUser = 不限次,这是充值活动的默认形态');
});

// ── 解析失败必须可见 ───────────────────────────────────────────────────────
test('parseRuleSpec 返回结构化 issues,不抛错也不静默吞掉(评审 P1-5)', () => {
  const r = parseRuleSpec({ trigger: { kind: 'event', event: 'nope' } });
  assert.equal(r.ok, false);
  assert.ok(!r.ok && r.issues.length > 0, '必须给出可定位的问题清单');
  assert.ok(!r.ok && r.issues.some((i) => i.includes('trigger.event')), `issues 要带字段路径,实得 ${!r.ok && r.issues.join(' | ')}`);
  const good = parseRuleSpec(OK_SPEC);
  assert.ok(good.ok && good.contentHash.length === 64);
});

// ── 版本由内容哈希驱动 ─────────────────────────────────────────────────────
test('contentHash 与键序无关(同语义必须同哈希)', () => {
  const a = { x: 1, y: [1, { p: 'a', q: 'b' }] };
  const b = { y: [1, { q: 'b', p: 'a' }], x: 1 };
  assert.equal(contentHashOf(a), contentHashOf(b));
  assert.notEqual(contentHashOf(a), contentHashOf({ ...a, x: 2 }));
});

test('nextVersion:内容不变不 bump,内容变即 bump(评审 P1-4)', () => {
  const cur = { version: 3, contentHash: 'h1' };
  assert.equal(nextVersion(cur, 'h1'), 3, '只改 status 之类不影响内容 → 不 bump');
  assert.equal(nextVersion(cur, 'h2'), 4, '改了金额/条件/动作 → 必须 bump(否则重放被旧幂等键判已发)');
});

// ── ③ 翻译等价:DSL 公式 ↔ promoFormulas 基线 ─────────────────────────────
// 求值器是**翻译后委托**基线,所以这里守的是「翻译」这一步。
// 逐 fixture 对照,与 test/promoFormulas.test.ts 用同一组数。
test('percentOf ↔ PERCENT + maxBonus', () => {
  const f: Formula = { kind: 'percentOf', of: 'event.usdCents', percent: 50, capCents: '100000' };
  const terms: DepositBonusTerms = { depositScope: 'EVERY', rewardMode: 'PERCENT', matchPercent: 50, maxBonusCents: 100_000n };
  for (const dep of [1_000n, 10_000n, 199_999n, 500_000n]) {
    assert.equal(amountFor(f, { basisCents: dep, depositIndex: 1 }), depositBonusCents(terms, dep, 1), `充值 ${dep}`);
  }
  assert.equal(amountFor(f, { basisCents: 500_000n, depositIndex: 1 }), 100_000n, 'cap 生效');
});

test('tiered ↔ TIERED(取最高命中档,含未命中归 0)', () => {
  const tiers = [{ minCents: 10_000, bonusCents: 2_000 }, { minCents: 50_000, bonusCents: 12_000 }];
  const f: Formula = { kind: 'tiered', of: 'event.usdCents', tiers };
  const terms: DepositBonusTerms = { depositScope: 'EVERY', rewardMode: 'TIERED', tiers, maxBonusCents: null };
  for (const dep of [5_000n, 10_000n, 49_999n, 50_000n, 200_000n]) {
    assert.equal(amountFor(f, { basisCents: dep, depositIndex: 1 }), depositBonusCents(terms, dep, 1), `充值 ${dep}`);
  }
  assert.equal(amountFor(f, { basisCents: 5_000n, depositIndex: 1 }), 0n, '未达最低档 → 0');
});

test('ladder ↔ FIRST_N(按笔序取档,超出长度归 0)', () => {
  const f: Formula = { kind: 'ladder', byIndex: 'event.depositIndex', percents: [50, 30, 20] };
  const terms: DepositBonusTerms = { depositScope: 'FIRST_N', rewardMode: 'PERCENT', ladder: [50, 30, 20], maxBonusCents: null };
  for (const idx of [1, 2, 3, 4, 99]) {
    assert.equal(amountFor(f, { basisCents: 10_000n, depositIndex: idx }), depositBonusCents(terms, 10_000n, idx), `第 ${idx} 笔`);
  }
  assert.equal(amountFor(f, { basisCents: 10_000n, depositIndex: 4 }), 0n, '超出 ladder 长度 → 0');
});

test('ladder 带 cap ↔ FIRST_N + maxBonus', () => {
  const f: Formula = { kind: 'ladder', byIndex: 'event.depositIndex', percents: [50], capCents: '3000' };
  const terms: DepositBonusTerms = { depositScope: 'FIRST_N', rewardMode: 'PERCENT', ladder: [50], maxBonusCents: 3_000n };
  assert.equal(amountFor(f, { basisCents: 100_000n, depositIndex: 1 }), depositBonusCents(terms, 100_000n, 1));
  assert.equal(amountFor(f, { basisCents: 100_000n, depositIndex: 1 }), 3_000n);
});

test('fixed 直返(MANUAL 类的固定金额)', () => {
  assert.equal(amountFor({ kind: 'fixed', amountCents: '5000' }, { basisCents: 999n, depositIndex: 9 }), 5_000n);
});

test('wageringFor 三种 basis 与基线一致', () => {
  const b = 5_000n, d = 10_000n;
  assert.equal(wageringFor({ wageringMultiplier: 3, wageringBasis: 'BONUS' }, b, d), 15_000n);
  assert.equal(wageringFor({ wageringMultiplier: 3, wageringBasis: 'DEPOSIT' }, b, d), 30_000n);
  assert.equal(wageringFor({ wageringMultiplier: 3, wageringBasis: 'DEPOSIT_PLUS_BONUS' }, b, d), 45_000n);
});

// ── ④ 游戏挑战:带状态 `progress` 块的准入与经济护栏(PRD 2026-08-03 批 1)──────
//
// 这一组钉的都是**手写 JSON / 批 2 的 AI 路径**才走得到的门。向导会带上这些参数,
// 所以从界面上永远试不出来 —— 而绕过向导正是⑰认定的真实攻击面。
//
// 每条都逐一证伪过:把对应的 zod 分支拆掉,该条变红。

const PROGRESS_SPEC = {
  trigger: { kind: 'event', event: 'bet.settled' },
  window: { startsAt: '2026-08-01T00:00:00.000Z', endsAt: null },
  conditions: [{ field: 'event.game', op: 'eq', value: 'dice' }],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'fixed', amountCents: '10000' },
    params: { maxConvertCents: '20000', expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
  }],
  limits: { perUser: { max: 3, period: 'day' } },
  budgetRef: { kind: 'rule', mode: 'strict' },
  progress: { kind: 'winStreak', target: 3 },
};
const withProgress = (p: unknown, conditions?: unknown[]) =>
  RuleSpecSchema.safeParse({ ...PROGRESS_SPEC, progress: p, ...(conditions ? { conditions } : {}) });
const msgs = (r: ReturnType<typeof RuleSpecSchema.safeParse>): string =>
  r.success ? '' : r.error.issues.map((i) => i.message).join(' | ');

test('游戏挑战:合法的连中 spec 过 zod(基线 —— 下面几条证伪才有意义)', () => {
  const r = RuleSpecSchema.safeParse(PROGRESS_SPEC);
  assert.ok(r.success, `基线应通过:${msgs(r)}`);
});

test('**不写 progress 的存量 spec 一字节不变** —— 加块不许让老活动改哈希', () => {
  const before = contentHashOf(RuleSpecSchema.parse(OK_SPEC));
  const parsed = RuleSpecSchema.parse(OK_SPEC) as Record<string, unknown>;
  assert.ok(!('progress' in parsed), 'optional 不带 default,parse 后不许凭空多出 progress 键');
  assert.equal(contentHashOf(parsed), before);
});

test('**进度只能挂投注结算** —— 挂充值/定时/手动 = 进度永远停在 0,保存却成功', () => {
  // ⚠️ 用例必须**只剩这一道闸**能拒。第一版用连中 + `event.game` 条件写,拆掉这道闸后
  // 照样红 —— 因为字段归属闸(event.game 不属于 deposit.credited)和「连中必须圈游戏」
  // 先把它挡下了(②‴:纵深防御掩盖下层守卫的缺失)。这里换成:
  //   · `activeDays`(不要求圈游戏)· 条件用各触发自己合法的字段
  // 于是只有「进度只能挂投注结算」这一条能让它红。
  const cases = [
    { trigger: { kind: 'event', event: 'deposit.credited' }, conditions: [{ field: 'event.usdCents', op: 'gte', value: 1000 }] },
    { trigger: { kind: 'sweep', population: 'netLoss', period: 'DAILY' }, conditions: [] },
    { trigger: { kind: 'invocation' }, conditions: [] },
  ];
  for (const c of cases) {
    const r = RuleSpecSchema.safeParse({ ...PROGRESS_SPEC, ...c, progress: { kind: 'activeDays', target: 7 } });
    assert.ok(!r.success, `${JSON.stringify(c.trigger)} 带 progress 必须被拒`);
    assert.match(msgs(r), /投注结算/);
  }
});

test('**连输安慰奖没有最低单注 → zod 拒**(⑰:一分钱注连输是确定性稳赚脚本)', () => {
  const lose = { kind: 'loseStreak', target: 10 };
  const bad = withProgress(lose);
  assert.ok(!bad.success, '没有最低单注的连输 spec 必须被拒');
  assert.match(msgs(bad), /最低单注/);

  // 上限不算下限:`<=` 反而把玩家钉在小额注上,风险更大
  assert.ok(!withProgress(lose, [
    { field: 'event.game', op: 'eq', value: 'dice' },
    { field: 'event.betUsdCents', op: 'lte', value: 100 },
  ]).success, '把「最多 $1」当成最低单注放行 = 护栏反向');
  // `>= 0` 等于没设
  assert.ok(!withProgress(lose, [
    { field: 'event.game', op: 'eq', value: 'dice' },
    { field: 'event.betUsdCents', op: 'gte', value: 0 },
  ]).success, '门槛为 0 等于没有门槛');
  // 正确写法放行
  assert.ok(withProgress(lose, [
    { field: 'event.game', op: 'eq', value: 'dice' },
    { field: 'event.betUsdCents', op: 'gte', value: 100 },
  ]).success, '带 $1 最低单注的连输应通过');
});

test('**筛选条件里不许出现「是否中奖」** —— 把输的注滤掉,连胜就只涨不断', () => {
  const r = withProgress({ kind: 'winStreak', target: 3 }, [
    { field: 'event.game', op: 'eq', value: 'dice' },
    { field: 'event.win', op: 'eq', value: true },
  ]);
  assert.ok(!r.success, '拿 event.win 当过滤条件必须被拒');
  assert.match(msgs(r), /是否中奖/);
});

test('**连中/连输必须圈定游戏** —— 不写游戏条件就是把弹珠也算进来', () => {
  // 不限游戏:下面那道逐游戏白名单对空集恒真,省略即等于关闸(与⑰同型)
  assert.ok(!withProgress({ kind: 'winStreak', target: 3 }, [
    { field: 'player.vipLevel', op: 'gte', value: 1 },
  ]).success, '不圈游戏的连中必须被拒');
  // 排除式(ne)取不到集合 → 同样拒:新上架的游戏会自动落进范围。
  // **这里刻意排除的是 dice(能做连中的游戏)而不是 plinko** —— 写 `ne plinko` 的话,
  // 就算把 ne 错当成正向白名单也会因为「plinko 不能连中」而红,证伪不出这一条(②‴)。
  assert.ok(!withProgress({ kind: 'winStreak', target: 3 }, [
    { field: 'event.game', op: 'ne', value: 'dice' },
  ]).success, '用「排除某个游戏」代替白名单必须被拒 —— 剩下什么它没说');
  // 显式选了弹珠:白名单直接拒
  const p = withProgress({ kind: 'winStreak', target: 3 }, [
    { field: 'event.game', op: 'in', value: ['dice', 'plinko'] },
  ]);
  assert.ok(!p.success);
  assert.match(msgs(p), /弹珠|Plinko/i);
  // 六合彩玩法按前缀识别,应放行
  assert.ok(withProgress({ kind: 'winStreak', target: 3 }, [
    { field: 'event.game', op: 'in', value: ['hk6:tema', 'hk6:liangmian'] },
  ]).success, '六合彩玩法应可做连中');
});

test('阈值边界经 zod 生效(1 / 0 / 超上限 / 非整数一律拒)', () => {
  for (const target of [1, 0, -3, 999, 2.5]) {
    assert.ok(!withProgress({ kind: 'winStreak', target }).success, `阈值 ${target} 必须被拒`);
  }
});

test('周期累计缺周期/口径要被拒(缺了会静默按日+按次,与运营意图无关)', () => {
  assert.ok(!withProgress({ kind: 'periodSum', target: 50000, basis: 'amount' }).success, '缺 period 必须被拒');
  assert.ok(!withProgress({ kind: 'periodSum', target: 50000, period: 'week' }).success, '缺 basis 必须被拒');
  assert.ok(withProgress({ kind: 'periodSum', target: 50000, period: 'week', basis: 'amount' }).success);
});

test('progress 是 strict:拼错字段名要红,不能被静默丢弃', () => {
  assert.ok(!withProgress({ kind: 'winStreak', target: 3, treshold: 5 }).success, '未知键必须被拒');
});
