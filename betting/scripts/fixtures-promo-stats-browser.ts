// 批 2 实机验收夹具(betting_test 专用)。造三条活动 + 真实发放数据 + 后台会话。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/fixtures-promo-stats-browser.ts
//
// 三条活动是刻意选的,各验一件事:
//   ① 模板形(首充按比例)+ 真发放 → 下钻抽屉的锁定奖金块、趋势、逐笔记录
//   ② **模板放不下**(多游戏 + 赔率倍数 + 连中进度)→ 详情页的人话回读与警示
//   ③ 纯现金(周期返现走现金档)→ 现金块不为零、且锁定奖金块为零(两种钱不串)

import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { contentHashOf } from '../src/lib/promoRules';
import { creditCash } from '../src/lib/rewards';
import { grantByRuleInvocation } from '../src/lib/promoInvocationExecutor';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const stamp = Date.now();

const LOCKED_SPEC = {
  trigger: { kind: 'invocation' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'fixed', amountCents: '5000' },
    params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
  }],
  limits: { perUser: { max: 5, period: 'day' } },
  budgetRef: { kind: 'rule', mode: 'strict' },
};

/** 一份**旧模板表达不出来**的配置(模板层 2026-09-11 已退役):多游戏 `in` + 赔率倍数 + 连中进度。
 *  它现在是积木台里普通的几块积木 —— 留着这份夹具是因为人话回读仍然要在它上面证明价值。 */
const FREEFORM_SPEC = {
  trigger: { kind: 'event', event: 'bet.settled' },
  window: { startsAt: '2026-08-01T00:00:00.000Z', endsAt: null },
  conditions: [
    { field: 'event.game', op: 'in', value: ['dice', 'limbo'] },
    { field: 'event.betUsdCents', op: 'gte', value: 1000 },
    { field: 'event.multiplier', op: 'gte', value: 5 },
    { field: 'player.vipLevel', op: 'gte', value: 2 },
  ],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'percentOf', of: 'event.betUsdCents', percent: 3, capCents: '20000' },
    params: { maxConvertCents: '100000', expiryDays: 14, wageringMultiplier: 5, wageringBasis: 'BONUS', wageringScope: 'GAME_PLANE' },
  }],
  limits: { perUser: { max: 1, period: 'day' } },
  budgetRef: { kind: 'rule', mode: 'soft' },
  progress: { kind: 'winStreak', target: 3 },
};

const CASH_SPEC = {
  trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY', minBasisCents: '1000' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [{ type: 'creditCash', amount: { kind: 'percentOf', of: 'event.usdCents', percent: 10, capCents: '30000' }, params: {} }],
  limits: {},
  budgetRef: { kind: 'rule', mode: 'soft' },
};

async function mkRule(tenantId: string, spec: unknown, name: string, triggerKind: string, budgetCents: bigint | null) {
  const rule = await prisma.promoRule.create({
    data: {
      tenantId, spec: spec as object, triggerKind: triggerKind as never, version: 1,
      contentHash: contentHashOf(spec), source: 'OPERATOR', status: 'ACTIVE', priority: 100,
      minEventVersion: 1, displayName: name, visible: triggerKind !== 'INVOCATION',
    },
  });
  await prisma.rewardBudget.create({
    data: { tenantId, scopeKey: `promo:${rule.id}`, currency: 'USD', budgetCents, grantedCents: 0n },
  });
  return rule;
}

async function main() {

  const t = await prisma.tenant.create({
    data: { slug: `stats-ui-${stamp}`, name: '下钻验收', config: { timezone: 480 } },
  });
  const users = await Promise.all([1, 2, 3].map((i) => prisma.user.create({
    data: { tenantId: t.id, username: `p${i}-${stamp}`, passwordHash: 'x'.repeat(60) },
  })));

  const locked = await mkRule(t.id, LOCKED_SPEC, '首存礼金 $50(模板形)', 'INVOCATION', 1_000_000n);
  const free = await mkRule(t.id, FREEFORM_SPEC, '高倍连中加奖(模板放不下)', 'EVENT', 500_000n);
  const cash = await mkRule(t.id, CASH_SPEC, '周亏损返现 10%(纯现金)', 'SWEEP', null);

  // ── 真发放:锁定奖金走真执行器,现金走 L1 原语(与 sweep 现金档同一条路径)──
  for (const [i, u] of users.entries()) {
    await grantByRuleInvocation(t.id, locked.id, u.username, `ui-fx-${i}`);
  }
  // 造出「已转入 / 已过期」两种终态,让成本率、完成率、未兑付节省都不是 0
  const grants = await prisma.bonusGrant.findMany({ where: { tenantId: t.id }, orderBy: { createdAt: 'asc' } });
  await prisma.bonusGrant.update({
    where: { id: grants[0].id },
    data: { status: 'COMPLETED', convertedCents: 5_000n, wageringProgressCents: 15_000n },
  });
  await prisma.bonusGrant.update({
    where: { id: grants[1].id },
    data: { status: 'EXPIRED', convertedCents: 0n, wageringProgressCents: 4_000n },
  });
  // 把其中一笔挪到 5 天前 —— 趋势图上要看得出「不是全堆在今天」
  await prisma.bonusGrant.update({
    where: { id: grants[2].id }, data: { createdAt: new Date(Date.now() - 5 * 86_400_000) },
  });

  for (const [i, u] of users.entries()) {
    await prisma.$transaction((tx) => creditCash.grant(tx, {
      tenantId: t.id, userId: u.id, amountCents: BigInt(1200 + i * 800), reason: 'cashback',
      idempotencyKey: `ui-cash-${i}-${stamp}`, budgetRef: { kind: 'rule', ruleId: cash.id, mode: 'soft' },
      sourceType: 'cashback', ruleRef: { ruleId: cash.id, version: 1 },
    }));
  }
  // 进度进行中的人(挑战类抽屉里那一格)
  await prisma.promoProgress.create({
    data: { tenantId: t.id, ruleId: free.id, userId: users[0].id, count: 2, windowKey: '-' },
  });

  // ── 后台会话(全程不涉及密码)──
  const role = await prisma.adminRole.create({
    data: { tenantId: t.id, name: `stats-ui-${stamp}`, permissions: ['marketing.manage', 'reports.view'] },
  });
  const op = await prisma.operator.create({
    data: { tenantId: t.id, email: `stats-ui-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: '验收算子', roleId: role.id, isSuper: false },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({
    data: {
      operatorId: op.id,
      tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });

  console.log(JSON.stringify({
    tenantId: t.id, cookie: `bs_admin_session=${token}`,
    rules: { locked: locked.id, free: free.id, cash: cash.id },
  }, null, 2));
  await prisma.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
