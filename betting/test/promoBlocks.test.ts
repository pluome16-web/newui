import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PROVIDER_CAPS } from '../src/lib/providerCapabilities';
import { ALL_NETWORK_SPECS } from '../src/lib/networkSpec';
import {
  LANES, LANE_KEYS, allBlockDefs, blockDef, blocksIn, compileGraph, decompileSpec,
  availability, fieldsOf, defaultValues, graphIssues, graphSummary, blockSummary,
  diffGraphs, markAiStates, specPathsOf, pendingConfirmCount, emptyGraph, emptyGlobals,
  condType, taskType, CHALLENGE_ALL_GAMES, BET_TRIGGER_GAMES,
  type RuleGraph, type Block,
  pathTarget, GAME_PROVIDER_OPTIONS, DEPOSIT_NETWORK_OPTIONS, paletteFor,
} from '../src/lib/promoBlocks';
import { parseRuleSpec, CONDITION_FIELDS, EVENT_FIELDS_BY_TRIGGER } from '../src/lib/promoRules';
import { POPULATION_OPTIONS, CONDITION_FIELD_META, CONDITION_GROUP_OF, CONDITION_OPS_OF, LIFECYCLE_OPTIONS, ACCOUNT_STATUS_OPTIONS, VALUE_BAND_OPTIONS } from '../src/lib/specFieldMeta';
import { LIFECYCLE_KEYS } from '../src/lib/profileEngine';
import { PROGRESS_KINDS } from '../src/lib/promoProgress';

// 积木台的判定层守卫(PRD `2026-09-11-promo-block-builder` 批 1)。
//
// ── 这份守卫最承重的一条是「无损往返」────────────────────────────────────────
// 积木图是配置的**同构表示**。只要有一个 DSL 构造反编译不出来、或者编译回去变了形,
// 运营在积木台上按下保存的那一刻,存进库的就不是他看到的那份配置 —— 而这件事
// **不会报错**:配置照样过 zod、活动照样启用、钱照样发,只是发的规则和他以为的不一样。
// 所以往返断言喂的是**存量真实形状**(旧模板的产物,逐条留在下面)+ 手写的边界形状。
//
// ⚠️ 旧模板层(`promoTemplates.ts`)随本批删除,所以这些形状**在这里定稿**:
// 它们代表的是「库里已经存着的那些活动长什么样」,与那个文件在不在没有关系。
const TEMPLATE_SPECS: readonly unknown[] = [
  // 旧模板 bet 的产物(模板层退役前留下的存量形状)
  {"trigger":{"kind":"event","event":"bet.settled"},"window":{"startsAt":"2026-09-01T00:00:00.000Z","endsAt":"2026-09-30T23:59:59.999Z"},"conditions":[{"field":"event.win","op":"eq","value":true},{"field":"event.betUsdCents","op":"gte","value":100}],"actions":[{"type":"grantLockedBonus","amount":{"kind":"percentOf","of":"event.betUsdCents","percent":5,"capCents":"2000"},"params":{"maxConvertCents":null,"expiryDays":7,"wageringMultiplier":3,"wageringBasis":"BONUS","wageringScope":"ALL_GAMES"}}],"limits":{"perUser":{"max":5,"period":"day"}},"budgetRef":{"kind":"rule","mode":"strict"}},
  // 旧模板 cashback 的产物(模板层退役前留下的存量形状)
  {"trigger":{"kind":"sweep","population":"netLoss","period":"WEEKLY","minBasisCents":"1000"},"window":{"startsAt":"2026-09-01T00:00:00.000Z","endsAt":"2026-09-30T23:59:59.999Z"},"conditions":[],"actions":[{"type":"creditCash","amount":{"kind":"percentOf","of":"event.usdCents","percent":10,"capCents":"10000"},"params":{}}],"limits":{},"budgetRef":{"kind":"rule","mode":"strict"}},
  // 旧模板 challenge_activeDays 的产物(模板层退役前留下的存量形状)
  {"trigger":{"kind":"event","event":"bet.settled"},"window":{"startsAt":"2026-09-01T00:00:00.000Z","endsAt":"2026-09-30T23:59:59.999Z"},"conditions":[{"field":"event.betUsdCents","op":"gte","value":100}],"actions":[{"type":"grantLockedBonus","amount":{"kind":"fixed","amountCents":"2000"},"params":{"maxConvertCents":null,"expiryDays":7,"wageringMultiplier":3,"wageringBasis":"BONUS","wageringScope":"ALL_GAMES"}}],"limits":{"perUser":{"max":1,"period":"week"}},"budgetRef":{"kind":"rule","mode":"strict"},"progress":{"kind":"activeDays","target":7}},
  // 旧模板 challenge_loseStreak 的产物(模板层退役前留下的存量形状)
  {"trigger":{"kind":"event","event":"bet.settled"},"window":{"startsAt":"2026-09-01T00:00:00.000Z","endsAt":"2026-09-30T23:59:59.999Z"},"conditions":[{"field":"event.game","op":"eq","value":"dice"},{"field":"event.betUsdCents","op":"gte","value":100}],"actions":[{"type":"grantLockedBonus","amount":{"kind":"fixed","amountCents":"500"},"params":{"maxConvertCents":null,"expiryDays":7,"wageringMultiplier":3,"wageringBasis":"BONUS","wageringScope":"ALL_GAMES"}}],"limits":{"perUser":{"max":1,"period":"week"}},"budgetRef":{"kind":"rule","mode":"strict"},"progress":{"kind":"loseStreak","target":10}},
  // 旧模板 challenge_periodSum 的产物(模板层退役前留下的存量形状)
  {"trigger":{"kind":"event","event":"bet.settled"},"window":{"startsAt":"2026-09-01T00:00:00.000Z","endsAt":"2026-09-30T23:59:59.999Z"},"conditions":[{"field":"event.betUsdCents","op":"gte","value":100}],"actions":[{"type":"grantLockedBonus","amount":{"kind":"fixed","amountCents":"3000"},"params":{"maxConvertCents":null,"expiryDays":7,"wageringMultiplier":3,"wageringBasis":"BONUS","wageringScope":"ALL_GAMES"}}],"limits":{"perUser":{"max":1,"period":"week"}},"budgetRef":{"kind":"rule","mode":"strict"},"progress":{"kind":"periodSum","target":50000,"period":"week","basis":"amount"}},
  // 旧模板 challenge_single 的产物(模板层退役前留下的存量形状)
  {"trigger":{"kind":"event","event":"bet.settled"},"window":{"startsAt":"2026-09-01T00:00:00.000Z","endsAt":"2026-09-30T23:59:59.999Z"},"conditions":[{"field":"event.betUsdCents","op":"gte","value":100},{"field":"event.multiplier","op":"gte","value":50}],"actions":[{"type":"grantLockedBonus","amount":{"kind":"fixed","amountCents":"2000"},"params":{"maxConvertCents":null,"expiryDays":7,"wageringMultiplier":3,"wageringBasis":"BONUS","wageringScope":"ALL_GAMES"}}],"limits":{"perUser":{"max":1,"period":"day"}},"budgetRef":{"kind":"rule","mode":"strict"}},
  // 旧模板 challenge_winStreak 的产物(模板层退役前留下的存量形状)
  {"trigger":{"kind":"event","event":"bet.settled"},"window":{"startsAt":"2026-09-01T00:00:00.000Z","endsAt":"2026-09-30T23:59:59.999Z"},"conditions":[{"field":"event.game","op":"eq","value":"dice"},{"field":"event.betUsdCents","op":"gte","value":100}],"actions":[{"type":"grantLockedBonus","amount":{"kind":"fixed","amountCents":"2000"},"params":{"maxConvertCents":null,"expiryDays":7,"wageringMultiplier":3,"wageringBasis":"BONUS","wageringScope":"ALL_GAMES"}}],"limits":{"perUser":{"max":1,"period":"day"}},"budgetRef":{"kind":"rule","mode":"strict"},"progress":{"kind":"winStreak","target":3}},
  // 旧模板 deposit_every_ladder 的产物(模板层退役前留下的存量形状)
  {"trigger":{"kind":"event","event":"deposit.credited"},"window":{"startsAt":"2026-09-01T00:00:00.000Z","endsAt":"2026-09-30T23:59:59.999Z"},"conditions":[{"field":"event.usdCents","op":"gte","value":500}],"actions":[{"type":"grantLockedBonus","amount":{"kind":"ladder","byIndex":"event.depositIndex","percents":[50,30,20],"capCents":"10000"},"params":{"maxConvertCents":null,"expiryDays":7,"wageringMultiplier":3,"wageringBasis":"BONUS","wageringScope":"ALL_GAMES"}}],"limits":{},"budgetRef":{"kind":"rule","mode":"strict"}},
  // 旧模板 deposit_every_percent 的产物(模板层退役前留下的存量形状)
  {"trigger":{"kind":"event","event":"deposit.credited"},"window":{"startsAt":"2026-09-01T00:00:00.000Z","endsAt":"2026-09-30T23:59:59.999Z"},"conditions":[{"field":"event.usdCents","op":"gte","value":500}],"actions":[{"type":"grantLockedBonus","amount":{"kind":"percentOf","of":"event.usdCents","percent":50,"capCents":"10000"},"params":{"maxConvertCents":null,"expiryDays":7,"wageringMultiplier":3,"wageringBasis":"BONUS","wageringScope":"ALL_GAMES"}}],"limits":{},"budgetRef":{"kind":"rule","mode":"strict"}},
  // 旧模板 deposit_every_tiered 的产物(模板层退役前留下的存量形状)
  {"trigger":{"kind":"event","event":"deposit.credited"},"window":{"startsAt":"2026-09-01T00:00:00.000Z","endsAt":"2026-09-30T23:59:59.999Z"},"conditions":[{"field":"event.usdCents","op":"gte","value":500}],"actions":[{"type":"grantLockedBonus","amount":{"kind":"tiered","of":"event.usdCents","tiers":[{"minCents":10000,"bonusCents":1000},{"minCents":50000,"bonusCents":6000},{"minCents":100000,"bonusCents":15000}]},"params":{"maxConvertCents":null,"expiryDays":7,"wageringMultiplier":3,"wageringBasis":"BONUS","wageringScope":"ALL_GAMES"}}],"limits":{},"budgetRef":{"kind":"rule","mode":"strict"}},
  // 旧模板 deposit_first_percent 的产物(模板层退役前留下的存量形状)
  {"trigger":{"kind":"event","event":"deposit.credited"},"window":{"startsAt":"2026-09-01T00:00:00.000Z","endsAt":"2026-09-30T23:59:59.999Z"},"conditions":[{"field":"event.usdCents","op":"gte","value":500}],"actions":[{"type":"grantLockedBonus","amount":{"kind":"percentOf","of":"event.usdCents","percent":50,"capCents":"10000"},"params":{"maxConvertCents":null,"expiryDays":7,"wageringMultiplier":3,"wageringBasis":"BONUS","wageringScope":"ALL_GAMES"}}],"limits":{"perUser":{"max":1}},"budgetRef":{"kind":"rule","mode":"strict"}},
  // 旧模板 deposit_first_tiered 的产物(模板层退役前留下的存量形状)
  {"trigger":{"kind":"event","event":"deposit.credited"},"window":{"startsAt":"2026-09-01T00:00:00.000Z","endsAt":"2026-09-30T23:59:59.999Z"},"conditions":[{"field":"event.usdCents","op":"gte","value":500}],"actions":[{"type":"grantLockedBonus","amount":{"kind":"tiered","of":"event.usdCents","tiers":[{"minCents":10000,"bonusCents":1000},{"minCents":50000,"bonusCents":6000},{"minCents":100000,"bonusCents":15000}]},"params":{"maxConvertCents":null,"expiryDays":7,"wageringMultiplier":3,"wageringBasis":"BONUS","wageringScope":"ALL_GAMES"}}],"limits":{"perUser":{"max":1}},"budgetRef":{"kind":"rule","mode":"strict"}},
  // 旧模板 manual 的产物(模板层退役前留下的存量形状)
  {"trigger":{"kind":"invocation"},"window":{"startsAt":"2026-09-01T00:00:00.000Z","endsAt":"2026-09-30T23:59:59.999Z"},"conditions":[],"actions":[{"type":"grantLockedBonus","amount":{"kind":"fixed","amountCents":"1000"},"params":{"maxConvertCents":null,"expiryDays":7,"wageringMultiplier":3,"wageringBasis":"BONUS","wageringScope":"ALL_GAMES"}}],"limits":{},"budgetRef":{"kind":"rule","mode":"strict"}},
];

/** 手写的边界形状 —— 每一条都盯着一个「往返时最容易丢掉」的东西。 */
const EDGE_SPECS: ReadonlyArray<{ name: string; spec: unknown }> = [
  {
    // 目标人群。**旧模板的反解正是死在这一条上**(2026-09-11 实跑:四种模板一设人群就返回 null)。
    name: '充值 + 目标人群(价值档 in / 生命周期 in)',
    spec: {
      trigger: { kind: 'event', event: 'deposit.credited' },
      window: { startsAt: null, endsAt: null },
      conditions: [
        { field: 'event.usdCents', op: 'gte', value: 1000 },
        { field: 'player.valueBand', op: 'in', value: ['S', 'A'] },
        { field: 'player.lifecycle', op: 'in', value: ['new'] },
      ],
      actions: [{
        type: 'grantLockedBonus',
        amount: { kind: 'percentOf', of: 'event.usdCents', percent: 100, capCents: '10000' },
        params: { maxConvertCents: '50000', expiryDays: 7, wageringMultiplier: 10, wageringBasis: 'DEPOSIT_PLUS_BONUS', wageringScope: 'GAME_PLANE' },
      }],
      limits: { perUser: { max: 1, period: 'day' } },
      budgetRef: { kind: 'rule', mode: 'soft' },
    },
  },
  {
    // 六个「引擎认得、旧向导没有控件」的玩家字段 —— 它们此前只能手写 JSON 进来。
    name: '六个没有控件的玩家条件',
    spec: {
      trigger: { kind: 'invocation' },
      window: { startsAt: null, endsAt: null },
      conditions: [
        { field: 'player.vipLevel', op: 'gte', value: 3 },
        { field: 'player.daysSinceRegister', op: 'lte', value: 30 },
        { field: 'player.checkinStreak', op: 'gte', value: 7 },
        { field: 'player.country', op: 'in', value: ['TH', 'VN'] },
        { field: 'player.status', op: 'eq', value: 'ACTIVE' },
        { field: 'player.tags', op: 'eq', value: 'tg-group' },
        { field: 'player.churnScore', op: 'gte', value: 60 },
      ],
      actions: [{
        type: 'grantLockedBonus', amount: { kind: 'fixed', amountCents: '2000' },
        params: { maxConvertCents: null, expiryDays: 30, wageringMultiplier: 1, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
      }],
      limits: {},
      budgetRef: { kind: 'rule', mode: 'strict' },
    },
  },
  {
    // sweep 的 `minBasisCents` 是**可选键**;现金返现 params 是严格空对象。
    name: '周期结算 + 参与门槛 + 免打码现金',
    spec: {
      trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY', minBasisCents: '1000' },
      window: { startsAt: null, endsAt: null },
      conditions: [{ field: 'player.vipLevel', op: 'gte', value: 2 }],
      actions: [{ type: 'creditCash', amount: { kind: 'percentOf', of: 'event.usdCents', percent: 8, capCents: '20000' }, params: {} }],
      limits: {},
      budgetRef: { kind: 'rule', mode: 'strict' },
    },
  },
  {
    // 迁移产物才有的 campaign 档预算 —— 库里真有这种行,反编译不出来就等于打不开。
    name: '挂在旧活动档案上的预算',
    spec: {
      trigger: { kind: 'invocation' },
      window: { startsAt: null, endsAt: null },
      conditions: [],
      actions: [{
        type: 'grantLockedBonus', amount: { kind: 'fixed', amountCents: '500' },
        params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 1, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
      }],
      limits: { perUser: { max: 1 } },
      budgetRef: { kind: 'campaign', campaignId: 'cmp_legacy_1', mode: 'strict' },
    },
  },
  {
    // 阶梯:`capCents` 可有可无,两种都要能往返。
    name: '前 N 笔递减(不封顶)',
    spec: {
      trigger: { kind: 'event', event: 'deposit.credited' },
      window: { startsAt: null, endsAt: null },
      conditions: [],
      actions: [{
        type: 'grantLockedBonus', amount: { kind: 'ladder', byIndex: 'event.depositIndex', percents: [50, 30, 20] },
        params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'DEPOSIT', wageringScope: 'ALL_GAMES' },
      }],
      limits: { perUser: { max: 3, period: 'week' } },
      budgetRef: { kind: 'rule', mode: 'strict' },
    },
  },
  {
    name: '周期累计任务(progress 的 period / basis 都在)',
    spec: {
      trigger: { kind: 'event', event: 'bet.settled' },
      window: { startsAt: '2026-09-01T00:00:00.000Z', endsAt: null },
      conditions: [{ field: 'event.game', op: 'in', value: ['dice', 'limbo'] }],
      actions: [{
        type: 'grantLockedBonus', amount: { kind: 'fixed', amountCents: '2000' },
        params: { maxConvertCents: null, expiryDays: 30, wageringMultiplier: 1, wageringBasis: 'BONUS', wageringScope: 'GAME_PLANE' },
      }],
      limits: { perUser: { max: 1, period: 'week' } },
      budgetRef: { kind: 'rule', mode: 'strict' },
      progress: { kind: 'periodSum', target: 50000, period: 'week', basis: 'amount' },
    },
  },
  {
    name: '连输安慰奖(progress 无 period / basis)',
    spec: {
      trigger: { kind: 'event', event: 'bet.settled' },
      window: { startsAt: '2026-09-01T00:00:00.000Z', endsAt: null },
      conditions: [
        { field: 'event.game', op: 'eq', value: 'dice' },
        { field: 'event.betUsdCents', op: 'gte', value: 100 },
      ],
      actions: [{
        type: 'grantLockedBonus', amount: { kind: 'fixed', amountCents: '500' },
        params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 1, wageringBasis: 'BONUS', wageringScope: 'GAME_PLANE' },
      }],
      limits: { perUser: { max: 3, period: 'day' } },
      budgetRef: { kind: 'rule', mode: 'strict' },
      progress: { kind: 'loseStreak', target: 5 },
    },
  },
];

const ALL_SPECS: ReadonlyArray<{ name: string; spec: unknown }> = [
  ...TEMPLATE_SPECS.map((spec, i) => ({ name: `存量形状 #${i + 1}`, spec })),
  ...EDGE_SPECS,
];

test('① 每一份配置都能反编译成积木,再编译回去逐字段相同', () => {
  // 前置断言:夹具面塌了(比如有人把上面那个数组清空)要当场喊,不能空转全绿。
  assert.ok(ALL_SPECS.length >= 15, `夹具太少(${ALL_SPECS.length})—— 往返断言等于没跑`);
  for (const { name, spec } of ALL_SPECS) {
    const d = decompileSpec(spec);
    assert.ok(d.ok, `${name}:反编译失败 —— ${d.ok ? '' : d.reason}`);
    const back = compileGraph(d.graph);
    // **deepStrictEqual**:它对「多一个值为 undefined 的键」也会红 —— 那正是
    // 「把可选键补成默认值」这个缺陷的形态(补完 contentHash 漂,版本无端 +1)。
    assert.deepStrictEqual(back, spec, `${name}:编译回来的配置和原来的不一样`);
  }
});

test('② 编译产物必须过 parseRuleSpec —— 积木层与准入闸不许各说各话', () => {
  for (const { name, spec } of ALL_SPECS) {
    const d = decompileSpec(spec);
    assert.ok(d.ok, name);
    const r = parseRuleSpec(compileGraph(d.graph));
    assert.ok(r.ok, `${name}:编译出来的配置过不了 zod —— ${r.ok ? '' : JSON.stringify(r.issues)}`);
  }
});

test('③ 每条 DSL 路径都有积木或底栏认领 —— 新加字段没人管会红', () => {
  // 把一份「什么都有」的配置摊平成路径集合,逐条问「谁负责它」。
  // 这条断言的价值:DSL 加一个字段而积木层没跟上时,**运营会在界面上看不见也改不了它**,
  // 而配置里它确实存在 —— 往返断言那条抓不到(它只比对能反编译出来的部分)。
  const rich = EDGE_SPECS[0].spec as Record<string, unknown>;
  const d = decompileSpec(rich);
  assert.ok(d.ok);
  const claimed = new Set<string>();
  for (const b of d.graph.blocks) for (const p of specPathsOf(b, d.graph)) claimed.add(p.path.replace(/\.\d+(?=\.|$)/g, ''));
  const GLOBAL_PATHS = ['window.startsAt', 'window.endsAt', 'limits.perUser.max', 'limits.perUser.period', 'budgetRef.kind', 'budgetRef.mode', 'budgetRef.campaignId'];
  for (const p of GLOBAL_PATHS) claimed.add(p);
  const paths: string[] = [];
  const walk = (o: unknown, prefix: string) => {
    if (Array.isArray(o)) { o.forEach((x) => walk(x, prefix)); return; }
    if (o && typeof o === 'object') {
      for (const [k, v] of Object.entries(o as Record<string, unknown>)) walk(v, prefix ? `${prefix}.${k}` : k);
      return;
    }
    paths.push(prefix);
  };
  walk(rich, '');
  for (const p of paths) {
    // `conditions` / `actions` 的下标已在上面抹掉;`amount.of` / `byIndex` 由触发唯一决定,
    // 不是运营能填的东西,所以由编译器补 —— 它们不需要积木认领,但要在这里明写为什么。
    if (/^(conditions|actions)\./.test(p) || p === 'trigger.kind' || p === 'trigger.event') {
      const norm = p.replace(/\.\d+(?=\.|$)/g, '');
      if (['actions.amount.of', 'actions.amount.byIndex', 'trigger.event'].includes(norm)) continue;
      assert.ok(claimed.has(norm) || claimed.has(norm.replace(/\.(field|op|value)$/, '')),
        `DSL 路径 ${p} 没有任何积木认领 —— 运营在界面上看不见也改不了它`);
    }
  }
});

test('④ 反编译认不出来时必须明说,不许画一半', () => {
  const bad = [
    { spec: { ...(EDGE_SPECS[0].spec as object), trigger: { kind: 'cron' } }, hint: '触发' },
    { spec: { ...(EDGE_SPECS[0].spec as object), conditions: [{ field: 'player.riskBand', op: 'eq', value: 'high' }] }, hint: '条件字段' },
    { spec: { ...(EDGE_SPECS[0].spec as object), actions: [{ type: 'grantFreeSpins', amount: { kind: 'fixed', amountCents: '1' }, params: {} }] }, hint: '奖励类型' },
    { spec: { ...(EDGE_SPECS[0].spec as object), progress: { kind: 'firstEver', target: 1 } }, hint: '任务类型' },
  ];
  for (const b of bad) {
    const d = decompileSpec(b.spec);
    assert.equal(d.ok, false, `${b.hint}:认不出的东西被悄悄画出来了`);
  }
});

test('⑤ 轨道数量约束:每条各一条断言,不合并', () => {
  // 合并成 `every` 的话,删掉其中一条约束照样绿(纪律 ②⁷)。
  const g = emptyGraph();
  g.blocks.push({ id: 'x1', type: 'trigger.deposit', values: {}, state: 'filled', guessed: [] });
  // **触发是「换」不是「加」**:再点一块触发,运营的意图是换触发方式,不是越界 ——
  // 2026-09-11 实机撞到:那时回的是「最多 1 块,先删掉现有的那块」,
  // 一个完全正常的动作被说成了越界。放行由界面做替换(见下一条)。
  assert.equal(availability('trigger.bet', g).ok, true, '换触发方式被当成越界拒了');
  assert.equal(availability('task:winStreak', { blocks: [
    { id: 'y', type: 'trigger.bet', values: {}, state: 'filled', guessed: [] },
    { id: 'k', type: 'task:winStreak', values: {}, state: 'filled', guessed: [] },
  ], globals: g.globals }).ok, false, '任务轨道放得下第二块');
  assert.equal(availability('cond:event.usdCents', g).ok, true, '充值条件在充值触发下应该能放');
  assert.equal(availability('cond:event.betUsdCents', g).ok, false, '投注字段不该能配在充值触发下');
  assert.equal(availability('task:winStreak', g).ok, false, '任务不该能配在充值触发下');
  // ⚠️ **2026-09-19 换向**:原来断言「免打码现金不该能配在充值触发下(ADR-24)」,
  // 红线①′ 撤销后它可以了(PO 拍板,PRD `2026-09-19-uncapped-cash-on-event`)。
  // **换向不是删掉** —— 删掉之后「积木台放不放得进去」就没有断言在管,
  // 而它刚从禁止翻成允许,被谁悄悄改回去都不会有东西响。
  assert.equal(availability('reward.cash', g).ok, true, '免打码现金现在可以配在充值触发下(红线①′ 已撤销)');
  assert.equal(availability('reward.bonus', g).ok, true, '锁定奖金在充值触发下应该能放');
  const bet = emptyGraph();
  bet.blocks.push({ id: 'y1', type: 'trigger.bet', values: {}, state: 'filled', guessed: [] });
  assert.equal(availability('task:winStreak', bet).ok, true, '任务在投注触发下应该能放');
  assert.equal(availability('cond:event.usdCents', bet).ok, false, '充值字段不该能配在投注触发下');
  const sweep = emptyGraph();
  sweep.blocks.push({ id: 'z1', type: 'trigger.sweep', values: { period: 'WEEKLY', minBasisCents: '' }, state: 'filled', guessed: [] });
  assert.equal(availability('reward.cash', sweep).ok, true, '免打码现金在周期结算下应该能放');
});

test('⑥ 拖不进去时必须说得出为什么', () => {
  // 2026-09-11 用户看原型的第一句话就是「有一些灰色的为何拖拽不了」——
  // 灰着不说话的控件,运营的结论是「这个系统坏了」。
  const g = emptyGraph();
  for (const def of allBlockDefs()) {
    const av = availability(def.type, g);
    if (!av.ok) assert.ok(av.why.length >= 6, `「${def.label}」放不进去却说不出为什么(只有「${av.why}」)`);
  }
  const withTrigger = emptyGraph();
  withTrigger.blocks.push({ id: 't', type: 'trigger.deposit', values: {}, state: 'filled', guessed: [] });
  const bet = availability('cond:event.betUsdCents', withTrigger);
  assert.equal(bet.ok, false);
  assert.match(bet.ok ? '' : bet.why, /每注结算/, '理由要说清「在哪种触发下才能用」,不是一句「不可用」');
});

test('⑦ 预检:每条都带得出定位', () => {
  const g = emptyGraph();
  const issues = graphIssues(g);
  assert.ok(issues.length >= 2, '空画布至少要说「没有触发」「没有奖励」');
  for (const it of issues) {
    assert.ok(it.blockId || it.lane || it.globalKey, `这条预检说不出去哪儿改:${it.message}`);
  }
  // 投注触发的两道经济硬闸要在预检里提前说(与 zod 同一条判据)。
  const bet: RuleGraph = {
    blocks: [
      { id: 't', type: 'trigger.bet', values: {}, state: 'filled', guessed: [] },
      { id: 'r', type: 'reward.bonus', values: { formula: 'fixed', amountCents: '500', wageringMultiplier: 1, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES', expiryDays: 7, maxConvertCents: null }, state: 'filled', guessed: [] },
    ],
    globals: { ...emptyGlobals() },
  };
  const msgs = graphIssues(bet).map((i) => i.message).join('|');
  assert.match(msgs, /每人限领/, '投注触发没设限领,预检没说');
  assert.match(msgs, /开始时间/, '投注触发没设开始时间,预检没说');
});

test('⑧ 连输安慰奖的经济护栏:预检与 zod 同口径', () => {
  const base: RuleGraph = {
    blocks: [
      { id: 't', type: 'trigger.bet', values: {}, state: 'filled', guessed: [] },
      { id: 'c', type: 'cond:event.game', values: { op: 'eq', value: 'dice' }, state: 'filled', guessed: [] },
      { id: 'k', type: 'task:loseStreak', values: { target: 5 }, state: 'filled', guessed: [] },
      { id: 'r', type: 'reward.bonus', values: { formula: 'fixed', amountCents: '500', wageringMultiplier: 1, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES', expiryDays: 7, maxConvertCents: null }, state: 'filled', guessed: [] },
    ],
    globals: { ...emptyGlobals(), startsAt: '2026-09-01T00:00:00.000Z', perUserMax: 3, perUserPeriod: 'day' },
  };
  assert.match(graphIssues(base).map((i) => i.message).join('|'), /本注投注额/, '连输没设最低单注,预检没说');
  assert.equal(parseRuleSpec(compileGraph(base)).ok, false, 'zod 也该拒 —— 两边口径不一致');
  // 弹珠不能做连赢:它「中」不等于「赚钱」。
  const plinko: RuleGraph = {
    ...base,
    blocks: base.blocks.map((b) => (b.type === 'cond:event.game' ? { ...b, values: { op: 'eq', value: 'plinko' } } : b.type === 'task:loseStreak' ? { ...b, type: 'task:winStreak' } : b)),
  };
  assert.match(graphIssues(plinko).map((i) => i.message).join('|'), /弹珠|赚钱/, '弹珠做连赢,预检没说');
});

test('⑨ 同一个条件字段可以放两块(组成区间)', () => {
  const g: RuleGraph = {
    blocks: [
      { id: 't', type: 'trigger.deposit', values: {}, state: 'filled', guessed: [] },
      { id: 'c1', type: 'cond:event.usdCents', values: { op: 'gte', value: 1000 }, state: 'filled', guessed: [] },
      { id: 'c2', type: 'cond:event.usdCents', values: { op: 'lte', value: 50000 }, state: 'filled', guessed: [] },
      { id: 'r', type: 'reward.bonus', values: { formula: 'fixed', amountCents: '500', wageringMultiplier: 1, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES', expiryDays: 7, maxConvertCents: null }, state: 'filled', guessed: [] },
    ],
    globals: { ...emptyGlobals(), perUserMax: 1 },
  };
  assert.equal(availability('cond:event.usdCents', g).ok, true, '区间的第二块被挡住了');
  const spec = compileGraph(g) as { conditions: unknown[] };
  assert.equal(spec.conditions.length, 2);
  assert.ok(parseRuleSpec(spec).ok);
});

test('⑩ AI 上色:一块里只要有一项是模型补的,整块黄', () => {
  const d = decompileSpec(EDGE_SPECS[0].spec);
  assert.ok(d.ok);
  // 只声称「充值金额那条是运营说的」,别的都没说过。
  const marked = markAiStates(d.graph, ['conditions[0]']);
  const cond0 = marked.blocks.find((b) => b.type === condType('event.usdCents'));
  assert.equal(cond0?.state, 'stated', '运营原话里有的那块应该是绿的');
  const reward = marked.blocks.find((b) => b.type === 'reward.bonus');
  assert.equal(reward?.state, 'guess', '模型自己填的打码参数那块应该是黄的');
  assert.ok((reward?.guessed.length ?? 0) > 0, '黄块要说得出补了哪几项');
  assert.ok(pendingConfirmCount(marked) > 0, '有黄块就该算「等运营点头」');
  const allStated = markAiStates(d.graph, marked.blocks.flatMap((b) => specPathsOf(b, marked).map((p) => p.path)));
  assert.equal(pendingConfirmCount(allStated), 0, '全部核对到原话时不该还有黄块');
});

test('⑪ 改了什么:diff 说得出人话', () => {
  const a = decompileSpec(EDGE_SPECS[0].spec);
  assert.ok(a.ok);
  const b: RuleGraph = {
    blocks: a.graph.blocks.map((x) => (x.type === 'reward.bonus' ? { ...x, values: { ...x.values, wageringMultiplier: 20 } } : x)),
    globals: { ...a.graph.globals, perUserMax: 2 },
  };
  const d = diffGraphs(a.graph, b, 480);
  assert.match(d.join('|'), /锁定奖金/, 'diff 没说改了哪块积木');
  assert.match(d.join('|'), /每人限领/, 'diff 没说改了底栏');
  assert.equal(diffGraphs(a.graph, a.graph, 480).length, 0, '没改的时候不该产生 diff');
});

// ── ⑪b 起止日写成租户时区的日期(X22)──────────────────────────────────────────
// 原来直接打印存库的 ISO 串:「改了「结束时间」:2026-12-31T16:00:00.000Z → …」,+8 租户选的 12-31 读成一串 UTC。
// 期望值写死成**运营在积木台上选的那天**,不拿 `windowDays` 现算 —— 拿它算就成了自己证明自己。
const windowGraph = ([startsAt, endsAt]: readonly [string | null, string | null]): RuleGraph => ({ ...emptyGraph(), globals: { ...emptyGlobals(), startsAt, endsAt } });

test('⑪b 改了起止:三种租户偏移都写运营所选的日期,不写原始时刻', () => {
  // 改前选「12/09 – 12/20」、改后选「12/10 – 12/31」,各偏移下积木台存出来的时刻(结束 = 次日 00:00)。
  const CASES = [
    { tz: 480, before: ['2026-12-08T16:00:00.000Z', '2026-12-20T16:00:00.000Z'], after: ['2026-12-09T16:00:00.000Z', '2026-12-31T16:00:00.000Z'] },
    { tz: 0, before: ['2026-12-09T00:00:00.000Z', '2026-12-21T00:00:00.000Z'], after: ['2026-12-10T00:00:00.000Z', '2027-01-01T00:00:00.000Z'] },
    { tz: -300, before: ['2026-12-09T05:00:00.000Z', '2026-12-21T05:00:00.000Z'], after: ['2026-12-10T05:00:00.000Z', '2027-01-01T05:00:00.000Z'] },
  ] as const;
  for (const c of CASES) {
    assert.deepEqual(diffGraphs(windowGraph(c.before), windowGraph(c.after), c.tz), [
      '改了「开始时间」:2026-12-09 → 2026-12-10',
      '改了「结束时间」:2026-12-20 → 2026-12-31',
    ], `tz=${c.tz}:起止没写成运营所选的日期`);
    assert.deepEqual(diffGraphs(windowGraph([null, c.before[1]]), windowGraph([c.after[0], null]), c.tz), [
      '改了「开始时间」:未设置 → 2026-12-10',
      '改了「结束时间」:2026-12-20 → 未设置',
    ], `tz=${c.tz}:一侧未设置时写错`);
  }
});

test('⑪b 没改起止:不产生改动记录(含旧存法、坏时刻、未设置)', () => {
  const WINDOWS = [['2026-12-08T16:00:00.000Z', '2026-12-31T16:00:00.000Z'], ['2026-12-08T16:00:00.000Z', '2026-12-31T15:59:59.999Z'], ['坏时刻', '坏时刻'], [null, null]] as const;
  for (const w of WINDOWS) for (const tz of [480, 0, -300]) {
    assert.deepEqual(diffGraphs(windowGraph(w), windowGraph(w), tz), [], `tz=${tz} ${JSON.stringify(w)}:没改起止却写了改动`);
  }
});

test('⑪b 时刻变了、日期没变:说明是同一天,不写「12-31 → 12-31」', () => {
  // 旧草稿存「当天 23:59:59.999」,重选同一天后存「次日 00:00」。是否改了按原始时刻判,所以仍有这一行。
  const CASES = [
    { tz: 480, before: '2026-12-31T15:59:59.999Z', after: '2026-12-31T16:00:00.000Z' },
    { tz: 0, before: '2026-12-31T23:59:59.999Z', after: '2027-01-01T00:00:00.000Z' },
    { tz: -300, before: '2027-01-01T04:59:59.999Z', after: '2027-01-01T05:00:00.000Z' },
  ];
  for (const c of CASES) {
    assert.deepEqual(diffGraphs(windowGraph([null, c.before]), windowGraph([null, c.after]), c.tz),
      ['改了「结束时间」:日期没变(仍是 2026-12-31),只是存的具体时刻变了'], `tz=${c.tz}:同一天那一档写错`);
  }
});

test('⑪b 时刻解析不出:原样显示,不吞掉也不写成「未设置」', () => {
  assert.deepEqual(diffGraphs(windowGraph(['坏时刻', '2026-12-31T16:00:00.000Z']), windowGraph(['2026-12-08T16:00:00.000Z', '另一个坏时刻']), 480), [
    '改了「开始时间」:坏时刻 → 2026-12-09',
    '改了「结束时间」:2026-12-31 → 另一个坏时刻',
  ]);
});

test('⑪b 接线:保存接口把本租户的时区交给 diffGraphs(租户只取会话里的,偏移不写死)', () => {
  const src = readFileSync('src/app/api/admin/promo-rules/[id]/route.ts', 'utf8').replace(/^\s*(\/\/|\*|\/\*).*$/gm, '');
  assert.match(src, /diffGraphs\(a\.graph, b\.graph, tzOffsetMin\)/, 'blockChanges 没把偏移交给 diffGraphs');
  assert.match(src, /const tenantId = operator\.tenantId!;[\s\S]*tenantById\(tenantId\)[\s\S]*const tzOffsetMin = tenant \? tenantTzOffsetMin\(tenant\) : DEFAULT_TZ_OFFSET_MIN;/,
    '偏移不是从会话租户取的');
  assert.match(src, /changes: blockChanges\(before\?\.spec, rule\.spec, tzOffsetMin\)/, '保存时没把本租户偏移传给 blockChanges');
});

test('⑫ 人话摘要:七行固定,没配的那行要说清是没配', () => {
  const lines = graphSummary(emptyGraph(), 0);
  // 批 3 起第七行是「总量上限」。**行数与逐行 key 都钉** —— 只钉行数的话,
  // 把某一行换成另一行照样绿,而那正是「有一项从回读里消失了」的形态。
  assert.deepEqual(lines.map((l) => l.key), ['when', 'who', 'task', 'give', 'window', 'limit', 'caps']);
  assert.ok(lines.every((l) => l.text.length > 0), '有一行是空的 —— 空行会让运营以为那一项不存在');
  const budgetish = lines.find((l) => l.key === 'limit');
  assert.ok(budgetish && budgetish.empty, '没设限领时应标成「没配」');
  const caps = lines.find((l) => l.key === 'caps');
  assert.ok(caps && caps.empty, '没设总量上限时应标成「没配」');
  assert.match(caps!.text, /不限/, '没设总量上限那一行没说清是没设 —— 运营会以为管不了');
});

test('⑬ 面板的三张表与事实源同集合', () => {
  // 这三张表长在零依赖叶子模块里(客户端要引),所以**只能靠守卫**与真正的事实源对齐。
  assert.deepEqual([...LIFECYCLE_OPTIONS.map((o) => o.value)].sort(), [...LIFECYCLE_KEYS].sort(),
    '生命周期选项与 profileEngine 的值集不一致');
  assert.deepEqual(ACCOUNT_STATUS_OPTIONS.map((o) => o.value), ['ACTIVE', 'SUSPENDED', 'CLOSED'],
    '账号状态选项与 schema 的 UserStatus 不一致');
  assert.deepEqual(VALUE_BAND_OPTIONS.map((o) => o.value), ['S', 'A', 'B', 'C'],
    '价值档不该包含空号「—」—— 没数据的人不参与定向');
  for (const f of CONDITION_FIELDS) {
    assert.ok(CONDITION_GROUP_OF[f], `条件字段 ${f} 没有面板分组 —— 它会从面板里消失`);
    assert.ok((CONDITION_OPS_OF[f] ?? []).length > 0, `条件字段 ${f} 没有可用的比较方式`);
    assert.ok(CONDITION_FIELD_META[f], `条件字段 ${f} 没有运营措辞`);
  }
});

test('⑭ 事件字段的归属与 promoRules 同一份', () => {
  // 面板按「这块积木在哪种触发下可用」置灰,zod 按 EVENT_FIELDS_BY_TRIGGER 拒。
  // 两边分叉的形态是:面板让你放进去,保存时才被弹回来。
  for (const [ev, fields] of Object.entries(EVENT_FIELDS_BY_TRIGGER)) {
    // ⚠️ **三个事件三种触发积木**(批 4a 起)。原来是「不是充值就是每注」的二分,
    // 而 `round.settled` 进来之后它会把整局事件测成每注那一档 —— 断言仍然过,
    // 但验的是另一件事。三元映射写死在这里而不是猜。
    // 批 4:账户类三型各自一块触发积木。**一张显式的映射表**,不是「剩下的都算每注」——
    // 后者在加新触发时会把它测成另一件事,断言仍然过(这正是本注释上一段说的那个坑)。
    const TRIGGER_OF: Record<string, string> = {
      'deposit.credited': 'trigger.deposit',
      'round.settled': 'trigger.round',
      'bet.settled': 'trigger.bet',
      'user.registered': 'trigger.register',
      'user.login': 'trigger.login',
      'wallet.bound': 'trigger.bindWallet',
    };
    const triggerType = TRIGGER_OF[ev];
    assert.ok(triggerType, `新触发事件 ${ev} 没在这里映射到积木 —— 这条守卫会漏掉它`);
    const g = emptyGraph();
    g.blocks.push({ id: 't', type: triggerType, values: {}, state: 'filled', guessed: [] });
    for (const f of fields) {
      assert.equal(availability(condType(f), g).ok, true, `${f} 在 ${ev} 下应该放得进去`);
    }
    for (const f of CONDITION_FIELDS.filter((x) => x.startsWith('event.') && !fields.includes(x))) {
      assert.equal(availability(condType(f), g).ok, false, `${f} 不属于 ${ev},面板不该让它放进去`);
    }
  }
});

test('⑮ 每种积木都填得完 —— 默认值 + 字段清单不许互相对不上', () => {
  const g = emptyGraph();
  g.blocks.push({ id: 't', type: 'trigger.deposit', values: {}, state: 'filled', guessed: [] });
  for (const def of allBlockDefs()) {
    const block: Block = { id: 'p', type: def.type, values: defaultValues(def.type), state: 'filled', guessed: [] };
    const probe: RuleGraph = { blocks: [...g.blocks, block], globals: g.globals };
    for (const f of fieldsOf(block, probe)) {
      assert.ok(Object.prototype.hasOwnProperty.call(block.values, f.key) || f.optional,
        `「${def.label}」的字段 ${f.key} 没有初值 —— 它会以「还没填」的样子出现,而运营根本没被问过`);
    }
    assert.ok(blockSummary(block, probe).length > 0, `「${def.label}」画不出那行字`);
  }
});

test('⑯ 轨道表:五条都开着,且数量约束各自成立', () => {
  // ⚠️ 2026-09-11 批 2 改写:出款轨道原来 `max: 0 / open: false`(本批未开放)。
  // **判据没变**:每条轨道的数量约束要写在表里、由 `availability` 执行,
  // 而不是靠界面画不画 —— 靠界面的版本里,AI 或存量配置带出的块会静默消失。
  assert.deepEqual(LANES.map((l) => l.key), [...LANE_KEYS]);
  assert.equal(LANES.filter((l) => l.open).length, 5, '五条轨道现在都开着');
  const w = LANES.find((l) => l.key === 'withdraw');
  // 批 4 从 3 改成 4(加「先充一笔」)。**这个数与 `WITHDRAW_DEFS` 的条数必须一致** ——
  // 不一致的形态是最后那块永远拖不进去,而报错会说「最多 N 块」,运营只会以为系统坏了。
  // 所以这里不写死 4,而是直接比对积木条数:下次再加一块时,漏改 `max` 会当场红。
  const withdrawDefs = allBlockDefs().filter((d) => d.lane === 'withdraw');
  assert.equal(withdrawDefs.length, 4, '出款积木现在有四块(人工稽核 / 打码倍数 / 时间锁 / 先充一笔)');
  assert.equal(w?.max, withdrawDefs.length, '出款轨道的上限与出款积木条数对不上 —— 多出来的那块永远拖不进去');
  // 四块各自只能放一次 —— 放两块「时间锁」没有意义,而且两条义务会互相盖住。
  const g = emptyGraph();
  g.blocks.push({ id: 't', type: 'trigger.manual', values: {}, state: 'filled', guessed: [] });
  assert.equal(availability('withdraw.timeLock', g).ok, true);
  g.blocks.push({ id: 'w1', type: 'withdraw.timeLock', values: { hours: 24 }, state: 'filled', guessed: [] });
  assert.equal(availability('withdraw.timeLock', g).ok, false, '同一种出款条件放了两块');
  assert.equal(availability('withdraw.review', g).ok, true, '另一种出款条件应该还能放');
});

test('⑰ 游戏清单与彩票玩法表同源,且连赢清单排除了「中 ≠ 赚」的玩法', () => {
  assert.ok(CHALLENGE_ALL_GAMES.length > BET_TRIGGER_GAMES.length, '彩票玩法没有并进游戏清单');
  assert.ok(CHALLENGE_ALL_GAMES.some((g) => g.value.startsWith('hk6:')), '游戏清单里没有六合彩玩法');
  assert.ok(!BET_TRIGGER_GAMES.some((g) => g.value.includes(':')), '自研游戏码不该带冒号');
  assert.equal(PROGRESS_KINDS.length, allBlockDefs().filter((d) => d.lane === 'task').length,
    '任务积木与机制表数量对不上 —— 少一块就是那种玩法在界面上消失了');
  for (const k of PROGRESS_KINDS) assert.ok(blockDef(taskType(k)), `机制 ${k} 没有积木`);
});

test('⑱ 预检说「都齐了」的配置,服务端必须真的收得下', () => {
  // ⚠️ **2026-09-11 实机撞出来的**:运营把每一块都填完、右栏「还缺什么」显示 0 项,
  // 点保存被服务端弹回来 ——「最多能转成真金」的默认值是空串,而 DSL 里那个字段
  // 只有「不限(null)」与「一个数」两档,没有「还没填」。预检不判可选项,于是
  // **预检与准入闸各说各话**,而运营看到的是一个他明明补齐了的表单被拒。
  //
  // 这条钉的是那个关系本身:`graphIssues` 为空 ⇒ `parseRuleSpec` 必须通过。
  // 单独钉某一个字段的话,下一个可选字段进来会原样复现这个形态。
  const money = (n: number) => String(n);
  const fill = (b: Block, g: RuleGraph): Block => {
    const values = { ...b.values };
    for (const f of fieldsOf(b, g)) {
      // **可选项一律不填** —— 这正是运营的路径:预检不要求的,他就不会去动。
      // 填上的话这条守卫就永远走不到那个形态(2026-09-11 第一版就是这么写空的:
      // 证伪时把缺陷放回去,守卫照样绿)。
      if (f.optional) continue;
      if (!isEmpty(values[f.key])) continue;
      if (f.kind === 'moneyStr') values[f.key] = money(1000);
      else if (f.kind === 'moneyNum') values[f.key] = 1000;
      else if (f.kind === 'int') values[f.key] = f.min ?? 1;
      else if (f.kind === 'percent') values[f.key] = 10;
      else if (f.kind === 'tiers') values[f.key] = [{ minCents: 1000, bonusCents: 100 }];
      else if (f.kind === 'percents') values[f.key] = [50, 30];
      else if (f.kind === 'multi') values[f.key] = [String(f.options?.[0]?.value ?? 'dice')];
      else if (f.options?.length) values[f.key] = f.options[0].value;
      else values[f.key] = 'x';
    }
    return { ...b, values };
  };
  const isEmpty = (v: unknown) => v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

  // 四种触发 × 它能放的奖励,各造一张「填满了」的图。
  const combos: Array<{ label: string; trigger: string; reward: string }> = [
    { label: '充值 + 锁定奖金', trigger: 'trigger.deposit', reward: 'reward.bonus' },
    { label: '投注 + 锁定奖金', trigger: 'trigger.bet', reward: 'reward.bonus' },
    { label: '周期结算 + 锁定奖金', trigger: 'trigger.sweep', reward: 'reward.bonus' },
    { label: '周期结算 + 免打码现金', trigger: 'trigger.sweep', reward: 'reward.cash' },
    { label: '手动 + 锁定奖金', trigger: 'trigger.manual', reward: 'reward.bonus' },
    { label: '手动 + 免打码现金', trigger: 'trigger.manual', reward: 'reward.cash' },
  ];
  for (const c of combos) {
    const g: RuleGraph = emptyGraph();
    g.globals = {
      ...g.globals,
      // 投注触发的两道硬闸(起点 + 限领)由界面的预检提示运营补,这里直接给上 ——
      // 本条要验的是「补齐之后能不能存」,不是那两道闸本身(它们另有断言)。
      startsAt: '2026-09-01T00:00:00.000Z',
      // ⚠️ **周期结算恰恰相反:它不许设每人限领**(2026-09-18,PO 方案②)——
      // 那条执行器不读 `limits.perUser`,设了等于没设,所以预检与 zod 两边都拒。
      // 于是这一行**必须按触发分叉**,不能一口价给所有组合都填上。
      // 别「顺手统一一下」:统一成都填 = 周期结算那两组必红;统一成都不填 = 投注那组必红。
      perUserMax: c.trigger === 'trigger.sweep' ? null : 1,
    };
    const t: Block = { id: 't', type: c.trigger, values: defaultValues(c.trigger), state: 'filled', guessed: [] };
    g.blocks = [fill(t, g)];
    const r: Block = { id: 'r', type: c.reward, values: defaultValues(c.reward), state: 'filled', guessed: [] };
    g.blocks = [g.blocks[0], fill(r, { ...g, blocks: [g.blocks[0], r] })];

    assert.deepEqual(graphIssues(g).filter((i) => i.level === 'error'), [],
      `${c.label}:填满之后预检还在报错`);
    const parsed = parseRuleSpec(compileGraph(g));
    assert.ok(parsed.ok,
      `${c.label}:预检说「都齐了」,服务端却收不下 —— ${parsed.ok ? '' : parsed.issues.join(';')}`);
  }
});

// ── 回读点一行 → 该去哪条轨道(2026-09-12 用户提)────────────────────────────
//
// 用户要的是「逐项核对那里点一行就能去改」。改值仍发生在画布上,所以这一层要回答的是
// **导航**:这一行的 DSL 路径归哪条轨道管。
//
// 它必须是纯函数并按真值跑断言,而不是源码 grep —— grep 能证明写了一个 `startsWith`,
// 永远证明不了 `withdrawal.wagering.multiplier` 此刻指向的是「打码倍数」那块积木
// 而不是「人工稽核」那块(纪律 ②ˣ)。
test('回读路径 → 轨道:五条轨道各归各的', () => {
  const lane = (p: string) => {
    const t = pathTarget(p);
    return t && t.kind === 'lane' ? t.lane : null;
  };
  assert.equal(lane('trigger.kind'), 'trigger');
  assert.equal(lane('trigger.period'), 'trigger');
  assert.equal(lane('conditions[0]'), 'cond');
  assert.equal(lane('progress.target'), 'task');
  // 回读那套叫 `amount.*`,积木那套叫 `actions.0.amount.*` —— 两套都要落到奖励轨道
  assert.equal(lane('amount.capCents'), 'reward');
  assert.equal(lane('actions.0.amount.capCents'), 'reward');
  assert.equal(lane('withdrawal.review.days'), 'withdraw');
});

test('回读路径 → 轨道:条件按第几条走,不是恒定第一条', () => {
  const t0 = pathTarget('conditions[0]');
  const t2 = pathTarget('conditions[2]');
  assert.deepEqual(t0, { kind: 'lane', lane: 'cond', index: 0 });
  assert.deepEqual(t2, { kind: 'lane', lane: 'cond', index: 2 },
    '第三个条件被路由到了第一块积木 —— 运营点第三行会打开第一行那块');
});

test('回读路径 → 轨道:出款要按种类挑,三块积木改的是完全不同的东西', () => {
  // 挑错的形态:运营点「打码倍数」那一行,打开的却是「人工稽核」的编辑框。
  for (const [path, type] of [
    ['withdrawal.review.days', 'withdraw.review'],
    ['withdrawal.wagering.multiplier', 'withdraw.wagering'],
    ['withdrawal.wagering.basis', 'withdraw.wagering'],
    ['withdrawal.timeLock.hours', 'withdraw.timeLock'],
  ] as const) {
    const t = pathTarget(path);
    assert.ok(t && t.kind === 'lane', `${path} 没路由到轨道`);
    assert.equal(t.blockType, type, `${path} 指到了 ${t.blockType},应该是 ${type}`);
  }
});

test('回读路径 → 轨道:底栏那几项去设置弹窗,不是积木', () => {
  for (const p of ['limits.perUser.max', 'window.startsAt', 'budgetRef.kind', 'displayName']) {
    assert.deepEqual(pathTarget(p), { kind: 'settings' }, `${p} 应该去活动设置弹窗`);
  }
});

test('回读路径 → 轨道:认不出来的路径返回 null,而不是瞎跳', () => {
  // **这一条守的是「默认值」这个形态**:返回第一块积木当兜底的话,
  // 运营点一行,画布上莫名其妙弹开一块与它无关的积木 —— 比没反应更糟。
  for (const p of ['', 'nonsense', 'foo.bar', 'withdrawal.']) {
    assert.equal(pathTarget(p), null, `「${p}」不该被路由到任何地方`);
  }
});

// ── 批 3:枚举清单必须从事实源派生,不许手抄 ────────────────────────────────
//
// 这三份清单(链 / 厂商 / 游戏)都有一个共同的坏法:**写死之后,事实源变了它不跟着变**,
// 而表现是「新加的那一条在活动里永远选不到」—— 没有报错,运营只会以为系统不支持。
//
// 写这条守卫时当场撞到:把厂商清单改成写死的一行,**全量测试一条都不红**。
// 也就是说在此之前,接第三家供应商时这里会静默落后。
test('批3:厂商清单从 PROVIDER_CAPS 派生 —— 接第三家时必须自动出现', () => {
  const values = GAME_PROVIDER_OPTIONS.map((o) => o.value);
  // 自研那一档不在 PROVIDER_CAPS 里(它不是供应商),但它是事件里真实存在的取值。
  assert.ok(values.includes('inhouse'), '自研那一档没了 —— 运营圈不到自研游戏');
  for (const key of Object.keys(PROVIDER_CAPS)) {
    assert.ok(values.includes(key), `厂商 ${key} 不在清单里 —— 它在活动里永远选不到`);
  }
  // 反方向:清单里不许有 PROVIDER_CAPS 之外的东西(已退役的那家不该回来)。
  for (const v of values) {
    if (v === 'inhouse') continue;
    assert.ok(v in PROVIDER_CAPS, `清单里的 ${v} 不是现役供应商 —— 配了也不会触发`);
  }
});

test('批3:链清单从 networkSpec 派生 —— 新链必须自动出现', () => {
  const values = DEPOSIT_NETWORK_OPTIONS.map((o) => o.value);
  assert.equal(values.length, ALL_NETWORK_SPECS.length,
    '链清单与登记表条数对不上 —— 手抄的那份落后了');
  for (const n of ALL_NETWORK_SPECS) {
    assert.ok(values.includes(String(n.network)), `链 ${n.network} 不在清单里`);
  }
});

// ── 清单顺序 = 运营脑子里的那句话(2026-09-20 PO 定,方案 A)────────────────────
//
// 「什么时候触发 → 面向哪些用户 / 满足什么条件 → 要不要先完成任务 →
//   发多少奖励 → 要不要打码、打码规则是什么、要不要人工稽核」
//
// **这是产品决定,不是排版偏好** —— 左侧积木清单直接按 `LANES` 与各组数组的顺序渲染,
// 所以随手重排一次,运营读到的第一印象就变了。钉住它,改要有人显式改这条断言。
test('轨道顺序讲得出那句话:触发 → 条件 → 任务 → 奖励 → 出款', () => {
  assert.deepEqual(LANES.map((l) => l.key), ['trigger', 'cond', 'task', 'reward', 'withdraw'],
    '轨道顺序是产品决定(2026-09-20 方案 A),改它要连同 promoBlocks.ts 顶部那段说明一起改');
});

test('「面向哪些用户」排在条件的最前面', () => {
  const groups = paletteFor('cond').map((g) => g.group);
  assert.equal(groups[0], '会员',
    '「面向哪些用户」(VIP 等级 / 国家 / 账号状态 / 注册天数…)必须是条件里的第一组 —— '
    + '运营先想的是发给谁,再想满足什么条件');
});

test('出款四块:先打码规则,最后才是人工稽核', () => {
  const labels = paletteFor('withdraw')[0].items.map((d) => d.label);
  assert.deepEqual(labels, ['打码倍数', '时间锁', '先充一笔', '人工稽核'],
    '出款轨道原来把「人工稽核」排第一,与运营的思路正好相反(2026-09-20 改)—— '
    + '前三块是「钱自己会解锁」,只有稽核要人去点,该放在最后');
});

// ── 周期结算积木:人群必须是一个可见格子(2026-09-20)────────────────────────
//
// 加这组之前,`compileGraph` 把 `population` **写死成 `'netLoss'`** ——
// 引擎支持两种人群而运营只配得出一种(盘点 I-5:没有积木 = 假配置面)。
// 更隐蔽的是往返:一条按净存款发钱的活动打开成积木、点一次保存,
// 口径就被静默改回净亏损,而界面上什么都不会提示。
test('周期结算积木有「人群来源」这个格子,且选项来自唯一那份清单', () => {
  const fields = fieldsOf(
    { id: 'x', type: 'trigger.sweep', values: defaultValues('trigger.sweep') , state: 'filled', guessed: [] },
    emptyGraph(),
  );
  const pop = fields.find((f) => f.key === 'population');
  assert.ok(pop, '周期结算积木没有「人群来源」格子 —— 运营只配得出写死的那一种');
  assert.deepEqual(pop!.options?.map((o) => o.value), POPULATION_OPTIONS.map((o) => o.value),
    '人群选项没走 POPULATION_OPTIONS —— 手抄一份的话,加人群时积木台不会跟上');
});

test('参与门槛的提示**随人群变**(写死的话选了净存款就是反话)', () => {
  const mk = (population: string) => fieldsOf(
    { id: 'x', type: 'trigger.sweep', values: { ...defaultValues('trigger.sweep'), population } , state: 'filled', guessed: [] },
    emptyGraph(),
  ).find((f) => f.key === 'minBasisCents')!.hint ?? '';
  assert.match(mk('netLoss'), /净亏损/, '选净亏损时提示没说净亏损');
  assert.match(mk('netDeposit'), /净存款/, '选净存款时提示还在说净亏损 —— 运营会照着它填一个方向相反的门槛');
  assert.notEqual(mk('netLoss'), mk('netDeposit'), '两种人群的提示一模一样 = 提示没有跟着分叉');
});

test('编译不许把人群写死 —— 积木上选了什么就编译成什么', () => {
  for (const population of POPULATION_OPTIONS.map((o) => o.value)) {
    const g = emptyGraph();
    g.blocks.push({ id: 't', type: 'trigger.sweep', values: { population, period: 'MONTHLY', minBasisCents: '' }, state: 'filled', guessed: [] });
    g.blocks.push({ id: 'r', type: 'reward.cash', values: { ...defaultValues('reward.cash'), amountCents: '88800' }, state: 'filled', guessed: [] });
    const spec = compileGraph(g) as { trigger?: { population?: string; period?: string } };
    assert.equal(spec.trigger?.population, population,
      `选了「${population}」却编译成别的 —— 写死人群的形态是运营配不出另一种,且存量 spec 往返即被改写`);
    assert.equal(spec.trigger?.period, 'MONTHLY', '周期也要原样带过去');
  }
});

test('往返不丢人群:两种人群各自 compile → decompile → compile 逐字相同', () => {
  for (const population of POPULATION_OPTIONS.map((o) => o.value)) {
    const g = emptyGraph();
    g.blocks.push({ id: 't', type: 'trigger.sweep', values: { population, period: 'MONTHLY', minBasisCents: '1000000' }, state: 'filled', guessed: [] });
    // 奖励积木用 `defaultValues` 构造 —— 手写字段名的夹具会在字段改名时红在一条无关的断言上
    // (本条第一版就是这么红的:「认不出的金额公式」,与人群毫无关系)。
    g.blocks.push({ id: 'r', type: 'reward.cash', values: { ...defaultValues('reward.cash'), amountCents: '88800' }, state: 'filled', guessed: [] });
    const spec1 = compileGraph(g);
    const back = decompileSpec(spec1 as never);
    assert.ok(back.ok, `按「${population}」配的活动打不开成积木:${back.ok ? '' : back.reason}`);
    const spec2 = compileGraph(back.graph);
    assert.deepEqual(spec2, spec1,
      `「${population}」往返一圈变了样 —— 运营打开再保存就会静默改掉发钱口径`);
  }
});
