import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRuleSpec, TRIGGER_EVENTS_2A } from '../src/lib/promoRules';
import {
  TRIGGER_TYPES, availability, blockDef, compileGraph, condType, decompileSpec, defaultValues, emptyGraph, graphIssues,
  type RuleGraph,
} from '../src/lib/promoBlocks';
import { CONDITION_FIELD_META, CONDITION_OPS, CONDITION_OPS_OF, TRIGGER_KIND_OPTIONS } from '../src/lib/specFieldMeta';
import { validateSpecDraft } from '../src/lib/promoSpecDraft';

// X24(D-754):「距上次充值 / 登录天数」在有些触发下取到的是本次自己、或根本取不到 —— 保存时就拒。
//
// ⚠️ 下表**人手写**(照任务卡),刻意不从实现那张表推:推出来的话实现写错这里跟着错。
// 触发清单从代码的 `TRIGGER_TYPES` / `TRIGGER_EVENTS_2A` 派生:加了新触发而这里没归类就红。
const DEP = 'player.daysSinceLastDeposit';
const LOGIN = 'player.daysSinceLastLogin';
const REJECTED: Record<string, readonly string[]> = {
  'trigger.deposit': [DEP],
  'trigger.login': [LOGIN],
  'trigger.register': [DEP, LOGIN],
  'trigger.sweep': [DEP, LOGIN],
  'trigger.bet': [],
  'trigger.round': [],
  'trigger.bindWallet': [],
  'trigger.manual': [],
};

const graphOf = (trigger: string): RuleGraph => {
  const g = emptyGraph();
  g.blocks.push({ id: 't', type: trigger, values: defaultValues(trigger), state: 'filled', guessed: [] });
  return g;
};
/** 除了条件以外处处合法的配置:红了只可能是那条条件的事。 */
const specOf = (trigger: string, conditions: unknown[], over: Record<string, unknown> = {}) => {
  const compiled = (compileGraph(graphOf(trigger)) as { trigger: Record<string, unknown> }).trigger;
  const sweep = compiled.kind === 'sweep';
  return {
    trigger: sweep ? { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' } : compiled,
    window: { startsAt: '2026-08-01T00:00:00.000Z', endsAt: null },
    conditions,
    actions: [{
      type: 'grantLockedBonus', amount: { kind: 'fixed', amountCents: '1000' },
      params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
    }],
    limits: sweep ? {} : { perUser: { max: 1 } },
    budgetRef: { kind: 'rule', mode: 'strict' },
    ...over,
  };
};
const issuesOf = (spec: unknown): string[] => { const p = parseRuleSpec(spec); return p.ok ? [] : p.issues; };

test('触发清单一个不漏:新触发没在这里归类就红', () => {
  assert.deepEqual([...TRIGGER_TYPES].sort(), Object.keys(REJECTED).sort());
  const triggers = TRIGGER_TYPES.map((t) => (compileGraph(graphOf(t)) as { trigger: { kind: string; event?: string } }).trigger);
  assert.deepEqual(triggers.flatMap((t) => (t.event ? [t.event] : [])).sort(), [...TRIGGER_EVENTS_2A].sort());
  assert.deepEqual([...new Set(triggers.map((t) => t.kind))].sort(), TRIGGER_KIND_OPTIONS.map((o) => o.value).sort());
});

for (const trigger of TRIGGER_TYPES) {
  test(`前置:${trigger} 不带条件时配置合法(否则下面的「被拒」说明不了问题)`, () => {
    assert.deepEqual(issuesOf(specOf(trigger, [])), []);
  });
  for (const field of [DEP, LOGIN]) {
    const label = CONDITION_FIELD_META[field].label;
    const reject = REJECTED[trigger].includes(field);
    // 拒绝的格子连界面给不出的运算符也要拒(手写 / AI 那条路配得出来);允许的格子按界面给得出的逐个断。
    const ops = reject ? CONDITION_OPS.map((o) => o.value) : CONDITION_OPS_OF[field];
    assert.ok(ops.length >= 3, '前置:运算符清单为空,下面会空转');
    for (const op of ops) {
      test(`${trigger} × ${label} × ${op}:${reject ? '拒绝' : '允许'}`, () => {
        const issues = issuesOf(specOf(trigger, [{ field, op, value: op === 'in' ? [3, 15] : 3 }]));
        if (!reject) { assert.deepEqual(issues, []); return; }
        assert.equal(issues.length, 1, `应当恰好一条原因:${JSON.stringify(issues)}`);
        assert.ok(issues[0].includes(`「${label}」`), `原因没点名是哪一条条件:${issues[0]}`);
        assert.ok(issues[0].includes(`「${blockDef(trigger)!.label}」`), `原因没点名是哪种触发:${issues[0]}`);
        assert.match(issues[0], /请改用|去掉这一条/, `原因没说替代做法:${issues[0]}`);
        assert.doesNotMatch(issues[0], /\*\*/, '给运营看的句子里不许有星号');
      });
    }
    test(`积木台与保存校验同一个结论:${trigger} × ${label}`, () => {
      const av = availability(condType(field), graphOf(trigger));
      assert.equal(av.ok, issuesOf(specOf(trigger, [{ field, op: 'gte', value: 15 }])).length === 0);
      assert.equal(av.ok, !reject);
    });
  }
}

test('周期结算的每一种形状都拒:两种人群 × 三种周期 × 申请制', () => {
  for (const field of [DEP, LOGIN]) for (const population of ['netLoss', 'netDeposit']) for (const period of ['DAILY', 'WEEKLY', 'MONTHLY']) for (const review of [undefined, {}, { selfApply: true }]) {
    const over = { trigger: { kind: 'sweep', population, period }, ...(review ? { review } : {}) };
    assert.deepEqual(issuesOf(specOf('trigger.sweep', [], over)), [], '前置:这个形状本身要合法');
    assert.equal(issuesOf(specOf('trigger.sweep', [{ field, op: 'gte', value: 15 }], over)).length, 1, `${field} ${population} ${period} ${JSON.stringify(review)}`);
  }
});

test('同一字段写两条(区间)只说一遍;两个字段都不行就各说一遍', () => {
  const range = [{ field: DEP, op: 'gte', value: 15 }, { field: DEP, op: 'lte', value: 60 }];
  assert.equal(issuesOf(specOf('trigger.deposit', range)).length, 1);
  assert.equal(issuesOf(specOf('trigger.sweep', [...range, { field: LOGIN, op: 'gte', value: 15 }])).length, 2);
});

test('打开一条已存在的坏活动:积木图认得出来,预检点名是哪一块、为什么(与保存时同一句)', () => {
  for (const trigger of TRIGGER_TYPES) for (const field of REJECTED[trigger]) {
    const spec = specOf(trigger, [{ field, op: 'lte', value: 3 }]);
    const d = decompileSpec(spec);
    assert.ok(d.ok);
    const hit = graphIssues(d.graph).filter((i) => i.message.includes(`「${CONDITION_FIELD_META[field].label}」`));
    assert.equal(hit.length, 1, `${trigger} × ${field}`);
    assert.equal(hit[0].level, 'error');
    assert.ok(hit[0].blockId, '没定位到积木');
    assert.deepEqual(issuesOf(spec), [`conditions: ${hit[0].message}`]);
  }
});

test('字段说明写明了每一种不能用的触发,不再宣称回归存送靠它', () => {
  for (const field of [DEP, LOGIN]) {
    const hint = CONDITION_FIELD_META[field].hint ?? '';
    for (const trigger of TRIGGER_TYPES) {
      assert.equal(hint.includes(`「${blockDef(trigger)!.label}」`), REJECTED[trigger].includes(field), `${field} 的说明与 ${trigger} 对不上`);
    }
    assert.doesNotMatch(hint, /回归存送靠它/);
  }
});

test('AI 摆出这种搭配:原路退回给运营,不许让模型自己改到能过(它会把条件删掉 = 人人都发)', () => {
  for (const trigger of TRIGGER_TYPES) for (const field of [DEP, LOGIN]) {
    const r = validateSpecDraft({ name: '回归礼', spec: specOf(trigger, [{ field, op: 'gte', value: 15 }]) });
    assert.equal(r.ok, REJECTED[trigger].includes(field) ? 'redline' : true, `${trigger} × ${field}`);
  }
});
