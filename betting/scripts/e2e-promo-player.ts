// 玩家侧读侧解析器 E2E(2c C6)。betting_test 专用。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-promo-player.ts
//
// 读侧的失效方式不是资损,是**误导**:玩家看到的活动与实际会发钱的活动漂移。
//   · 未切换租户读了 PromoRule → 空页面(活动"消失")
//   · 已切换租户读了 Campaign  → 展示被冻结的活动,充值后按规则发,金额对不上展示
//   · 首页角标与列表判定不一致 → 角标 3 个点进去 1 个
//   · 返现估算与 sweep 用不同公式 → 展示 $32 结算 $28,玩家投诉
// 所以核心断言全是**一致性**:同租户翻开关前后、列表与角标之间、估算与 sweep 公式之间。

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { contentHashOf, amountFor } from '../src/lib/promoRules';
import { listPlayerPromotions, countPlayerPromotions, promoRuleNamesForGrants } from '../src/lib/promoPlayer';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const created: string[] = [];

const DEPOSIT_SPEC = {
  trigger: { kind: 'event', event: 'deposit.credited' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'percentOf', of: 'event.usdCents', percent: 50, capCents: '100000' },
    params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
  }],
  limits: { perUser: { max: 1 } },
  budgetRef: { kind: 'rule', mode: 'strict' },
};
const SWEEP_SPEC = {
  trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [{ type: 'creditCash', amount: { kind: 'percentOf', of: 'event.usdCents', percent: 10, capCents: '5000' }, params: {} }],
  limits: {},
  budgetRef: { kind: 'rule', mode: 'strict' },
};

async function cleanup(tenantId: string) {
  await prisma.rewardGrant.deleteMany({ where: { tenantId } });
  await prisma.bonusGrant.deleteMany({ where: { tenantId } });
  await prisma.gameRound.deleteMany({ where: { tenantId } });
  await prisma.promoRule.deleteMany({ where: { tenantId } });
  await prisma.campaign.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

async function main() {
  try {
    const t = await prisma.tenant.create({ data: { slug: `pp-${Date.now()}`, name: 'Player E2E' } });
    created.push(t.id);
    const u = await prisma.user.create({ data: { tenantId: t.id, username: `pp-${Date.now()}`, passwordHash: 'x'.repeat(60) } });

    // 旧侧夹具:充值活动(首充,每人一次)+ 返现活动 + 已结束活动
    const campDep = await prisma.campaign.create({
      data: {
        tenantId: t.id, createdBy: 'e2e', name: '首充 50% 送', trigger: 'DEPOSIT', status: 'ACTIVE',
        bonusAmountCents: 0n, wageringMultiplier: 3, expiryDays: 7, wageringBasis: 'BONUS',
        depositScope: 'ACCOUNT_FIRST', rewardMode: 'PERCENT', matchPercent: 50, maxBonusCents: 100_000n,
      },
    });
    const campCb = await prisma.campaign.create({
      data: {
        tenantId: t.id, createdBy: 'e2e', name: '周亏损返现', trigger: 'CASHBACK', status: 'ACTIVE',
        bonusAmountCents: 0n, wageringMultiplier: 1, expiryDays: 7, wageringBasis: 'BONUS',
        cashbackPercent: 10, cashbackPeriod: 'WEEKLY', payoutMode: 'CASH', maxBonusCents: 5_000n,
      },
    });
    await prisma.campaign.create({
      data: {
        tenantId: t.id, createdBy: 'e2e', name: '春节活动', trigger: 'DEPOSIT', status: 'ENDED',
        bonusAmountCents: 0n, wageringMultiplier: 3, expiryDays: 7, wageringBasis: 'BONUS', matchPercent: 20,
      },
    });
    // MANUAL 活动**不该**出现在玩家列表(无参与动作)
    await prisma.campaign.create({
      data: {
        tenantId: t.id, createdBy: 'e2e', name: '内部补偿', trigger: 'MANUAL', status: 'ACTIVE',
        bonusAmountCents: 1_000n, wageringMultiplier: 1, expiryDays: 7, wageringBasis: 'BONUS', budgetCents: 10_000n,
      },
    });
    // 净亏夹具:最近窗口内亏 30000(bet 40000, payout 10000)
    await prisma.gameRound.create({
      data: {
        tenantId: t.id, userId: u.id, game: 'dice', currency: 'USD', betAmount: 40_000n, payoutAmount: 10_000n,
        serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 1, result: {},
        createdAt: new Date(Date.now() - 86_400_000),
      },
    });

    // (退役批次2)旧侧 Campaign 读面 ①-④ 已删除 —— 玩家读侧唯一来源是 PromoRule。

    // ── ① 规则读面:visible 过滤 + 估算公式与执行器同源 ──────────────────────
    const ruleDep = await prisma.promoRule.create({
      data: {
        tenantId: t.id, spec: DEPOSIT_SPEC, triggerKind: 'EVENT', version: 1, contentHash: contentHashOf(DEPOSIT_SPEC),
        source: 'MIGRATION', status: 'ACTIVE', priority: 100, minEventVersion: 2,
        sourceCampaignId: campDep.id, displayName: '首充 50% 送(规则)', visible: true,
      },
    });
    await prisma.promoRule.create({
      data: {
        tenantId: t.id, spec: SWEEP_SPEC, triggerKind: 'SWEEP', version: 1, contentHash: contentHashOf(SWEEP_SPEC),
        source: 'MIGRATION', status: 'ACTIVE', priority: 90, minEventVersion: 1,
        sourceCampaignId: campCb.id, displayName: '周亏损返现(规则)', visible: true,
      },
    });
    // 一条 ACTIVE 但 visible=false 的规则:**不该**出现在玩家列表
    await prisma.promoRule.create({
      data: {
        tenantId: t.id, spec: SWEEP_SPEC, triggerKind: 'SWEEP', version: 1, contentHash: `x${contentHashOf(SWEEP_SPEC)}`,
        source: 'OPERATOR', status: 'ACTIVE', priority: 80, minEventVersion: 1,
        displayName: '内部测试规则', visible: false,
      },
    });

    const l3 = await listPlayerPromotions(t.id, u.id);
    assert.equal(l3.length, 2, '玩家读侧 = PromoRule:2 条 visible 规则(invisible 不出现,Campaign 不再是读源)');
    assert.ok(l3.every((p) => p.name.endsWith('(规则)')), '名字来自规则 displayName —— 证明读的是新侧');
    const ruleCb = l3.find((p) => p.kind === 'cashback')!;
    // **估算公式与 sweep 影子/执行同一个 amountFor** —— 三方等价靠共用函数
    const expected = amountFor(SWEEP_SPEC.actions[0].amount as never, { basisCents: 30_000n, depositIndex: 1 });
    assert.equal(ruleCb.progress!.estimatedCents, expected.toString(),
      `新侧估算必须逐分等于 amountFor(实得 ${ruleCb.progress!.estimatedCents} vs ${expected})`);
    assert.equal(ruleCb.progress!.estimatedCents, '3000', '30000 × 10% = 3000');
    ok('**规则读面**:visible 过滤 + 估算与 sweep 执行器同公式(单一读源)');

    // ── ⑥ 新侧已参与:RewardGrant 计数达 perUser.max ────────────────────────
    await prisma.rewardGrant.create({
      data: {
        tenantId: t.id, userId: u.id, idempotencyKey: `promo:${ruleDep.id}:pp-ord-9`, primitive: 'grantLockedBonus',
        amountCents: 5_000n, sourceType: 'promo', ruleId: ruleDep.id, ruleVersion: 1,
        sourceMeta: { orderId: 'pp-ord-9', ruleId: ruleDep.id },
      },
    });
    const l4 = await listPlayerPromotions(t.id, u.id);
    assert.equal(l4.find((p) => p.id === ruleDep.id)!.state, 'participated', 'RewardGrant 计数 ≥ perUser.max → 已参与');
    ok('新侧已参与:按 RewardGrant(ruleId) 计数,与执行器同一事实源');

    // ── ⑦ 奖金来源显示规则名(纯新建规则,campaignId=null 的那种)────────────
    const names = await promoRuleNamesForGrants(t.id, u.id, [
      { sourceType: 'promo', sourceRef: 'pp-ord-9' },
      { sourceType: 'deposit', sourceRef: 'pp-ord-1' }, // 非 promo 的不该被碰
    ]);
    assert.equal(names.get('pp-ord-9'), '首充 50% 送(规则)',
      '**promo grant 反查规则名** —— 此前回落 campaignName,纯新建规则会显示空');
    assert.equal(names.has('pp-ord-1'), false, '非 promo 来源不受影响');
    ok('奖金来源:sourceType=promo 经 RewardGrant.sourceMeta.orderId 反查规则 displayName');

    // ── ladder 条款显形(#230):前N笔递减的**单笔上限**必须进玩家条款 ────────────
    // 不显示的话玩家按无上限预期充大额,实发被 cap 截断 = 客诉;而金额引擎照常正确,
    // 只有读侧漏字段 —— 四层测试全绿也抓不到,只能靠条款断言钉住。
    const LADDER_SPEC = {
      trigger: { kind: 'event', event: 'deposit.credited' },
      window: { startsAt: null, endsAt: null },
      conditions: [],
      actions: [{
        type: 'grantLockedBonus',
        amount: { kind: 'ladder', byIndex: 'event.depositIndex', percents: [50, 30, 20], capCents: '88800' },
        params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
      }],
      limits: {},
      budgetRef: { kind: 'rule', mode: 'strict' },
    };
    await prisma.promoRule.create({
      data: {
        tenantId: t.id, spec: LADDER_SPEC, triggerKind: 'EVENT', version: 1, contentHash: contentHashOf(LADDER_SPEC),
        source: 'OPERATOR', status: 'ACTIVE', priority: 70, minEventVersion: 2,
        displayName: '前N笔递减(规则)', visible: true,
      },
    });
    const lLadder = await listPlayerPromotions(t.id, u.id);
    const ladderPromo = lLadder.find((p2) => p2.name === '前N笔递减(规则)')!;
    assert.ok(ladderPromo, 'ladder 规则要出现在玩家列表');
    assert.deepEqual(ladderPromo.terms.ladderPercents, [50, 30, 20], '各笔比例逐档下发');
    assert.equal(ladderPromo.terms.maxBonusCents, '88800', '**ladder 的单笔上限必须显形**(#230:此前恒 null,玩家看不到 cap)');
    ok('**ladder 条款显形(#230)**:前N笔比例 + 单笔上限都进玩家条款');

    // ── ⑨ 已结束的活动**不出现在玩家页**(2026-07-25 产品决定)────────────────
    // 原设计给已结束的活动留了一张灰卡「可回溯」。玩家侧没有回溯需求 —— 一张点不动、
    // 参加不了的卡只会挤占真正能参加的活动。**两个来源都要滤**:
    //   · status = ENDED               运营显式结束
    //   · spec.window.endsAt 已过期     时间到了但状态还没切(没有任何进程会自动切)
    // 后者才是常态,只判 status 会让上周就该下架的活动继续挂着 —— 而它此刻连钱都不发了
    // (执行器按 window 判)。展示面与发放面必须同一个判据。
    const tEnd = await prisma.tenant.create({ data: { slug: `pp-end-${Date.now()}`, name: 'Ended E2E' } });
    created.push(tEnd.id);
    const uEnd = await prisma.user.create({
      data: { tenantId: tEnd.id, username: `u-${tEnd.id.slice(-8)}`, passwordHash: 'x'.repeat(60) },
    });
    const mkRule = async (name: string, status: 'ACTIVE' | 'ENDED', endsAt: string | null) => {
      const spec = { ...DEPOSIT_SPEC, window: { startsAt: null, endsAt } };
      return prisma.promoRule.create({
        data: {
          tenantId: tEnd.id, spec, triggerKind: 'EVENT', version: 1, contentHash: contentHashOf(spec) + name,
          source: 'OPERATOR', status, priority: 100, minEventVersion: 2, displayName: name, visible: true,
        },
      });
    };
    await mkRule('还在跑的活动', 'ACTIVE', null);
    await mkRule('运营点了结束', 'ENDED', null);
    await mkRule('时间窗过期了但状态还是生效中', 'ACTIVE', '2020-01-01T00:00:00.000Z');
    const listEnd = await listPlayerPromotions(tEnd.id, uEnd.id);
    assert.deepEqual(listEnd.map((p) => p.name), ['还在跑的活动'],
      '玩家页只出还在跑的活动:ENDED 与「窗口过期但状态没切」都必须滤掉');
    assert.ok(!listEnd.some((p) => (p.state as string) === 'ended'),
      '不该再有 ended 这个状态 —— 已结束的活动根本不进列表,而不是进来了再灰显');
    ok('已结束不进玩家页:status=ENDED 与 window 过期两个来源都滤');

    console.log(`\n✅ 玩家侧读侧解析器 E2E 通过(${passed} 组断言)\n`);
  } finally {
    for (const id of created) await cleanup(id);
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
