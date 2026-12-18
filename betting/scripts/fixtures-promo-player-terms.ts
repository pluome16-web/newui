// 玩家活动页「参与条件」实机验收夹具(betting_test 专用)。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/fixtures-promo-player-terms.ts
//
// 造的是**向导配不出来、AI 才会生成的那一类**活动 —— 多游戏 + 赔率倍数 +
// 最低单注 + 须中奖。老版卡片对这类活动只显示其中两条,另外两条整个消失。

import { prisma } from '../src/lib/prisma';
import { contentHashOf, parseRuleSpec } from '../src/lib/promoRules';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const stamp = Date.now();

/** AI 才配得出的组合:两款游戏 + 赔率门槛 + 单注门槛 + 须中奖。 */
const MULTI_SPEC = {
  trigger: { kind: 'event', event: 'bet.settled' },
  window: { startsAt: '2026-08-01T00:00:00.000Z', endsAt: null },
  conditions: [
    { field: 'event.game', op: 'in', value: ['dice', 'limbo'] },
    { field: 'event.betUsdCents', op: 'gte', value: 1000 },
    { field: 'event.multiplier', op: 'gte', value: 5 },
    { field: 'event.win', op: 'eq', value: true },
  ],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'percentOf', of: 'event.betUsdCents', percent: 3, capCents: '5000' },
    params: { maxConvertCents: '50000', expiryDays: 14, wageringMultiplier: 5, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
  }],
  limits: { perUser: { max: 1, period: 'day' } },
  budgetRef: { kind: 'rule', mode: 'strict' },
};

/** 充值类:首充 + 金额门槛。老版这两条也只显示一条(门槛写死成 null)。 */
const DEPOSIT_SPEC = {
  trigger: { kind: 'event', event: 'deposit.credited' },
  window: { startsAt: null, endsAt: null },
  conditions: [
    { field: 'event.depositIndex', op: 'eq', value: 1 },
    { field: 'event.usdCents', op: 'gte', value: 5000 },
  ],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'percentOf', of: 'event.usdCents', percent: 100, capCents: '20000' },
    params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'DEPOSIT_PLUS_BONUS', wageringScope: 'ALL_GAMES' },
  }],
  limits: { perUser: { max: 1, period: 'lifetime' } },
  budgetRef: { kind: 'rule', mode: 'strict' },
};

/** 六合彩玩法:玩法码对玩家是天书,这条专门验它翻没翻成中文。 */
const HK6_SPEC = {
  trigger: { kind: 'event', event: 'bet.settled' },
  window: { startsAt: '2026-08-01T00:00:00.000Z', endsAt: null },
  conditions: [
    { field: 'event.game', op: 'eq', value: 'hk6:tema' },
    { field: 'event.betUsdCents', op: 'gte', value: 500 },
  ],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'fixed', amountCents: '200' },
    params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 2, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
  }],
  limits: { perUser: { max: 3, period: 'day' } },
  budgetRef: { kind: 'rule', mode: 'soft' },
};

async function mkRule(tenantId: string, spec: unknown, name: string) {
  const parsed = parseRuleSpec(spec);
  if (!parsed.ok) throw new Error(`夹具本身非法(${name}):${parsed.issues.join(' | ')}`);
  const rule = await prisma.promoRule.create({
    data: {
      tenantId, spec: spec as object, triggerKind: 'EVENT', version: 1,
      contentHash: contentHashOf(spec), source: 'OPERATOR', status: 'ACTIVE', priority: 100,
      minEventVersion: 1, displayName: name, visible: true,
    },
  });
  await prisma.rewardBudget.create({
    data: { tenantId, scopeKey: `promo:${rule.id}`, currency: 'USD', budgetCents: 1_000_000n, grantedCents: 0n },
  });
  return rule;
}

async function main() {

  const slug = `terms-${stamp}`;
  const t = await prisma.tenant.create({ data: { slug, name: '条款验收', config: { timezone: 480 } } });

  await mkRule(t.id, MULTI_SPEC, '高倍中奖加奖(多游戏)');
  await mkRule(t.id, DEPOSIT_SPEC, '首充满额 100% 礼金');
  await mkRule(t.id, HK6_SPEC, '六合彩特码加奖');

  console.log(JSON.stringify({ tenantId: t.id, slug }, null, 2));
  await prisma.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
