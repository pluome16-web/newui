import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { CONDITION_FIELDS } from '../src/lib/promoFields';
import { CONDITION_FIELD_META, CONDITION_OPS_OF, conditionOptionsOf } from '../src/lib/specFieldMeta';
import { conditionsMet } from '../src/lib/promoRuleEval';
import { parseRuleSpec, type RuleSpec } from '../src/lib/promoRules';
import { PLAYER_CONDITION_DISCLOSURE, hasWithheldCondition, toldPlayerConditions } from '../src/lib/promoConditionDisclosure';
import { playerTermLines, CONDITION_UNMET_TEXT, WITHHELD_TERM_TEXT } from '../src/lib/promoPlayerTerms';
import { previewPlayerPromotion } from '../src/lib/promoPlayer';
import { PromotionsClient, type PromoView } from '../src/app/(promo)/promotions/PromotionsClient';

// X23(D-750 / D-752):活动卡写明玩家条件;内部分层与敏感项一个字都不许透露。
// 「符合的人报数 ⇔ 结算会发」「不透露条件时两个人看到的逐字节相同」是真库对拍,在 `scripts/e2e-promo-player.ts`。

(globalThis as unknown as { React: typeof React }).React = React;

const fmt = (c: string | number) => `$${(Number(c) / 100).toFixed(2)}`;
const TELL = ['vipLevel', 'daysSinceRegister', 'checkinStreak', 'balanceCents', 'hasWithdrawnInWindow', 'hasOpenWagering', 'depositedEver', 'daysSinceLastDeposit', 'daysSinceLastLogin'];
const WITHHOLD = ['valueBand', 'lifecycle', 'churnScore', 'tags', 'country', 'status'];
type Cond = { field: string; op: string; value: unknown };

test('条件白名单里每个 player.* 字段都归了类,且归法与裁定一致', () => {
  const inWhitelist = CONDITION_FIELDS.filter((f) => f.startsWith('player.')).sort();
  assert.deepEqual(Object.keys(PLAYER_CONDITION_DISCLOSURE).sort(), inWhitelist, '有字段没归类(或归了一个不存在的字段)');
  const of = (k: string) => Object.entries(PLAYER_CONDITION_DISCLOSURE).filter(([, v]) => v === k).map(([f]) => f).sort();
  assert.deepEqual(of('tell'), TELL.map((f) => `player.${f}`).sort());
  assert.deepEqual(of('withhold'), WITHHOLD.map((f) => `player.${f}`).sort(), '不透露的字段被挪走了 —— 合规红线');
});

test('不在表里的 player.* 字段按不透露处理(宁可不说)', () => {
  const c = [{ field: 'player.riskBand', op: 'eq', value: 'high' }];
  assert.equal(toldPlayerConditions(c).length, 0);
  assert.ok(hasWithheldCondition(c));
  assert.deepEqual(playerTermLines(c, fmt), [WITHHELD_TERM_TEXT]);
});

// ── 可写明:字段 × 运算符逐句 ────────────────────────────────────────────────
const SENTENCES: ReadonlyArray<[field: string, op: string, value: unknown, text: string]> = [
  ['vipLevel', 'gte', 3, '仅限 VIP 3 级及以上'],
  ['vipLevel', 'lte', 3, '仅限 VIP 3 级及以下'],
  ['vipLevel', 'eq', 3, '仅限 VIP 3 级'],
  ['vipLevel', 'ne', 0, 'VIP 0 级不参与'],
  ['vipLevel', 'in', [1, 3], '仅限 VIP 1 级、3 级'],
  ['daysSinceRegister', 'lte', 6, '仅限注册未满 7 天的玩家'],
  ['daysSinceRegister', 'gte', 30, '仅限注册满 30 天的玩家'],
  ['daysSinceRegister', 'eq', 7, '仅限注册满 7 天、未满 8 天的玩家'],
  ['daysSinceRegister', 'eq', 0, '仅限注册未满 1 天的玩家'],
  ['daysSinceRegister', 'ne', 7, '注册满 7 天、未满 8 天的玩家不参与'],
  ['checkinStreak', 'gte', 7, '仅限已连续签到 7 天及以上的玩家'],
  ['checkinStreak', 'lte', 7, '仅限连续签到不超过 7 天的玩家'],
  ['checkinStreak', 'eq', 7, '仅限连续签到正好 7 天的玩家'],
  ['checkinStreak', 'ne', 7, '连续签到正好 7 天的玩家不参与'],
  ['balanceCents', 'lte', 100, '仅限可用余额不超过 $1.00 的玩家'],
  ['balanceCents', 'gte', 5000, '仅限可用余额不低于 $50.00 的玩家'],
  ['balanceCents', 'eq', 0, '仅限可用余额正好 $0.00 的玩家'],
  ['balanceCents', 'ne', 0, '可用余额正好 $0.00 的玩家不参与'],
  ['hasWithdrawnInWindow', 'eq', false, '仅限本结算期内没有提过款的玩家'],
  ['hasWithdrawnInWindow', 'eq', true, '仅限本结算期内提过款的玩家'],
  ['hasWithdrawnInWindow', 'ne', true, '仅限本结算期内没有提过款的玩家'],
  ['hasOpenWagering', 'eq', false, '仅限没有奖金正在打码的玩家'],
  ['hasOpenWagering', 'eq', true, '仅限有奖金正在打码的玩家'],
  ['depositedEver', 'eq', false, '仅限从未成功充值过的玩家'],
  ['depositedEver', 'eq', true, '仅限成功充值过的玩家'],
  ['daysSinceLastDeposit', 'gte', 15, '仅限充过值、且距上次充值已满 15 天的玩家'],
  ['daysSinceLastDeposit', 'lte', 6, '仅限最近 7 天内充过值的玩家'],
  ['daysSinceLastDeposit', 'eq', 3, '仅限距上次充值满 3 天、未满 4 天的玩家'],
  ['daysSinceLastDeposit', 'ne', 3, '仅限充过值的玩家,距上次充值满 3 天、未满 4 天的除外'],
  ['daysSinceLastLogin', 'gte', 15, '仅限登录过、且距上次登录已满 15 天的玩家'],
  ['daysSinceLastLogin', 'lte', 6, '仅限最近 7 天内登录过的玩家'],
  ['daysSinceLastLogin', 'eq', 3, '仅限距上次登录满 3 天、未满 4 天的玩家'],
];

test('可写明字段 × 后台配得出的每个运算符,逐句断言', () => {
  for (const f of TELL) {
    for (const op of CONDITION_OPS_OF[`player.${f}`]) {
      assert.ok(SENTENCES.some((s) => s[0] === f && s[1] === op), `${f} ${op} 没有一句断言`);
    }
  }
  for (const [f, op, value, text] of SENTENCES) {
    assert.deepEqual(playerTermLines([{ field: `player.${f}`, op, value }], fmt), [text], `${f} ${op} ${String(value)}`);
  }
});

test('天数那几句与判定说的是同一件事(「等于」「不超过」按整天向下取整)', () => {
  const met = (op: 'lte' | 'gte' | 'eq', value: number, days: number) =>
    conditionsMet([{ field: 'player.daysSinceRegister', op, value }], { eventVersion: 1, asOf: new Date(), player: { daysSinceRegister: days } });
  assert.deepEqual([met('lte', 6, 6), met('lte', 6, 7)], [true, false], '「注册未满 7 天」对应 lte 6');
  assert.deepEqual([met('gte', 30, 30), met('gte', 30, 29)], [true, false], '「注册满 30 天」对应 gte 30');
});

test('取值写坏的条件不出半截话,落到笼统那句', () => {
  for (const c of [{ field: 'player.vipLevel', op: 'gte', value: '3' }, { field: 'player.depositedEver', op: 'eq', value: 'true' }]) {
    assert.deepEqual(playerTermLines([c], fmt), [WITHHELD_TERM_TEXT]);
  }
});

// ── 整张卡(走真的 `ruleToPromo`)──────────────────────────────────────────────
const bonus = { type: 'grantLockedBonus', params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' } };
const SHAPES: Record<string, object> = {
  充值: { trigger: { kind: 'event', event: 'deposit.credited' }, actions: [{ ...bonus, amount: { kind: 'percentOf', of: 'event.usdCents', percent: 50, capCents: '100000' } }] },
  投注: { trigger: { kind: 'event', event: 'round.settled' }, actions: [{ ...bonus, amount: { kind: 'fixed', amountCents: '500' } }] },
  周返现: { trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' }, actions: [{ type: 'creditCash', amount: { kind: 'percentOf', of: 'event.usdCents', percent: 10, capCents: '100000' }, params: {} }] },
};
function specOf(shape: string, conditions: Cond[]): RuleSpec {
  const limits = shape === '周返现' ? {} : { perUser: { max: 1 } };
  const r = parseRuleSpec({ window: { startsAt: null, endsAt: null }, limits, budgetRef: { kind: 'rule', mode: 'strict' }, ...SHAPES[shape], conditions });
  assert.ok(r.ok, `夹具 spec 过不了校验:${JSON.stringify(r)}`);
  return r.spec;
}
const card = (shape: string, conditions: Cond[]) => previewPlayerPromotion(specOf(shape, conditions), '测试活动').promo;

test('三类活动的「参与条件」都带上玩家条件;没配的活动一句不多', () => {
  for (const shape of Object.keys(SHAPES)) {
    const base = card(shape, []).terms.eventTerms;
    assert.ok(!base.join().includes('VIP') && !base.includes(WITHHELD_TERM_TEXT), `${shape}:没配条件却写了条件`);
    assert.deepEqual(card(shape, [{ field: 'player.vipLevel', op: 'gte', value: 3 }]).terms.eventTerms, [...base, '仅限 VIP 3 级及以上'], shape);
  }
});

test('不透露的字段:换哪个字段、哪个取值,整张卡逐字节相同,只多一句笼统的话', () => {
  const VALUES: Record<string, unknown[]> = {
    valueBand: ['S', 'C'], lifecycle: conditionOptionsOf('player.lifecycle')!.map((o) => o.value), churnScore: [70, 5],
    tags: ['大R', 'vip-secret'], country: ['SG', 'CN'], status: ['ACTIVE', 'SUSPENDED'],
  };
  for (const shape of Object.keys(SHAPES)) {
    const base = card(shape, []);
    const want = JSON.stringify({ ...base, terms: { ...base.terms, eventTerms: [...base.terms.eventTerms, WITHHELD_TERM_TEXT] } });
    for (const f of WITHHOLD) {
      const field = `player.${f}`;
      for (const op of CONDITION_OPS_OF[field]) {
        for (const v of VALUES[f]) {
          const got = JSON.stringify(card(shape, [{ field, op, value: op === 'in' ? [v] : v }]));
          assert.equal(got, want, `${shape} ${field} ${op} ${String(v)}:卡片透露了这个条件`);
        }
      }
      // 上面是「逐字节相同」;这里再直接点名标签与枚举中文名,防两边一起漏
      const text = JSON.stringify(card(shape, [{ field, op: 'eq', value: VALUES[f][0] }]).terms.eventTerms);
      for (const word of [CONDITION_FIELD_META[field].label, f, ...(conditionOptionsOf(field) ?? []).map((o) => o.label)]) {
        assert.ok(!text.includes(word), `${field}:参与条件里出现了「${word}」`);
      }
    }
  }
});

test('多条不透露的只出一句;与可写明的混配时各说各的', () => {
  const lines = playerTermLines([
    { field: 'player.valueBand', op: 'in', value: ['S'] }, { field: 'player.vipLevel', op: 'gte', value: 3 },
    { field: 'player.tags', op: 'eq', value: '大R' },
  ], fmt);
  assert.deepEqual(lines, ['仅限 VIP 3 级及以上', WITHHELD_TERM_TEXT]);
});

test('判断复用发放侧的函数,不另写比较;定时结算那一档用批量版取数', () => {
  const src = readFileSync('src/lib/promoPlayer.ts', 'utf8');
  const at = src.indexOf('async function unmetConditionRules(');
  assert.ok(at > 0, 'unmetConditionRules 不见了');
  const fn = src.slice(at, src.indexOf('\n}\n', at));
  assert.match(fn, /const conditions = toldPlayerConditions\(spec\.conditions\)/, '喂进判断的不是「可写明的那几条」');
  assert.match(fn, /!conditionsMet\(conditions, /);
  assert.match(fn, /period !== null && !selfApply\s*\? \(await accountStatesFor\(/, '定时结算那一档没用结算自己的取数函数');
  assert.doesNotMatch(fn, /vipLevel|balanceCents|\.op\b|\.value\b/, '在这里另写了比较');
});

// ── 渲染 ────────────────────────────────────────────────────────────────────
const view = (p: Partial<PromoView>): PromoView => ({
  id: 'r1', kind: 'deposit', categoryKeys: [], name: '充值送', description: null, state: 'available', stateNote: null,
  enrolledNote: null, application: null, applyCta: false, participation: 'deposit',
  terms: {
    percent: 10, maxBonus: null, minDeposit: null, wageringMultiplier: null, expiryDays: null, perUserMax: null, perUserPeriod: null,
    boostKind: null, boostBps: null, betGame: null, betWinOnly: null, minBet: null, betBasis: null, betGames: [], eventTerms: ['仅限 VIP 3 级及以上'],
    withdrawalTerms: [], period: null, cashPayout: null, tiers: null, ladderPercents: null, challengeKind: null,
    challengeTarget: null, challengeUnit: null, challengeLabel: null, challengeGame: null, challengeGameName: null,
  },
  progress: null, endsAt: null, ...p,
});
// 报名 / 申请按钮用 useRouter;静态渲染不会点它,给个空路由即可
const router = {} as NonNullable<React.ContextType<typeof AppRouterContext>>;
const render = (p: Partial<PromoView>) => renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router },
  createElement(PromotionsClient, { promos: [view(p)], categories: [], loggedIn: true })));

test('渲染:四种状态都把「目前不符合」画出来,按钮照给;没有这句时不出', () => {
  const rows: Array<[Partial<PromoView>, string]> = [
    [{ state: 'available' }, '去充值'], [{ state: 'enrollable' }, '参与活动'], [{ state: 'applicable' }, '申请领取'],
    [{ state: 'running', kind: 'cashback', participation: null }, '进行中'],
  ];
  for (const [p, cta] of rows) {
    const html = render({ ...p, stateNote: CONDITION_UNMET_TEXT });
    assert.ok(html.includes(CONDITION_UNMET_TEXT), `${p.state}:没渲染「目前不符合」`);
    assert.ok(html.includes('仅限 VIP 3 级及以上') && html.includes(cta), `${p.state}:条件行或「${cta}」不见了`);
    assert.ok(!render(p).includes('目前不符合'), `${p.state}:没有说明却出了那句`);
  }
});
