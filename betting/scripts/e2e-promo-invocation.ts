// L3 INVOCATION(手动发放)执行器 E2E(#217)。betting_test 专用。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-promo-invocation.ts

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { contentHashOf } from '../src/lib/promoRules';
import { grantByRuleInvocation, PromoInvocationError } from '../src/lib/promoInvocationExecutor';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const created: string[] = [];

const INV_SPEC = (campaignId: string, amountCents: string) => ({
  trigger: { kind: 'invocation' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'fixed', amountCents },
    params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
  }],
  limits: {},
  budgetRef: { kind: 'rule', mode: 'strict' },
});

async function cleanup(tenantId: string) {
  await prisma.rewardBudget.deleteMany({ where: { tenantId } });
  await prisma.bonusGrant.deleteMany({ where: { tenantId } });
  await prisma.rewardGrant.deleteMany({ where: { tenantId } });
  await prisma.posting.deleteMany({ where: { journalEntry: { tenantId } } });
  await prisma.journalEntry.deleteMany({ where: { tenantId } });
  await prisma.account.deleteMany({ where: { tenantId } });
  await prisma.promoRule.deleteMany({ where: { tenantId } });
  await prisma.campaign.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

async function fixture(tag: string, live: boolean, status: 'ACTIVE' | 'DRAFT', budgetCents: bigint | null, riskBand?: string) {
  const t = await prisma.tenant.create({ data: { slug: `inv-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, name: 'Invoke', config: {} } });
  created.push(t.id);
  const u = await prisma.user.create({ data: { tenantId: t.id, username: `u-${t.id.slice(-8)}`, passwordHash: 'x'.repeat(60), ...(riskBand ? { riskBand } : {}) } });
  const camp = await prisma.campaign.create({ data: { tenantId: t.id, createdBy: 'e2e', name: '手动礼金', trigger: 'MANUAL', status: 'ACTIVE', bonusAmountCents: 5_000n, wageringMultiplier: 3, expiryDays: 7, wageringBasis: 'BONUS', budgetCents: 1_000_000n } });
  const spec = INV_SPEC(camp.id, '5000');
  const hash = contentHashOf(spec);
  const rule = await prisma.promoRule.create({ data: { tenantId: t.id, spec, triggerKind: 'INVOCATION', version: 1, contentHash: hash, source: 'MIGRATION', status, priority: 100, minEventVersion: 1, sourceCampaignId: camp.id, displayName: '手动礼金规则', visible: false } });
  await prisma.rewardBudget.upsert({ where: { tenantId_scopeKey_currency: { tenantId: t.id, scopeKey: `promo:${rule.id}`, currency: 'USD' } }, create: { tenantId: t.id, scopeKey: `promo:${rule.id}`, currency: 'USD', budgetCents, grantedCents: 0n }, update: { budgetCents } });
  return { t, u, camp, rule };
}

async function main() {
  try {
    // ── ①(退役批次2)租户开关已删除:INVOCATION 是手动发放的唯一路径,任何租户可用。
    const off = await fixture('off', false, 'ACTIVE', null);
    const r1 = await grantByRuleInvocation(off.t.id, off.rule.id, off.u.username, 'op-any-tenant');
    assert.equal(r1.granted, true, '无开关:任何租户的 ACTIVE INVOCATION 规则都能发');
    assert.equal(await prisma.rewardGrant.count({ where: { tenantId: off.t.id } }), 1, '发出一笔');
    ok('开关已删:手动发放唯一路径 = INVOCATION 规则(不再依赖租户切换态)');

    // ── ② 切换后真发:固定金额 + 账本 + 审计留痕在 sourceMeta ─────────────────
    const on = await fixture('on', true, 'ACTIVE', null);
    const r2 = await grantByRuleInvocation(on.t.id, on.rule.id, on.u.username, 'op-fixed-1');
    assert.equal(r2.granted, true, '发出一笔');
    assert.equal(r2.amountCents, '5000', '固定金额 5000');
    const rg = await prisma.rewardGrant.findFirstOrThrow({ where: { tenantId: on.t.id, ruleId: on.rule.id } });
    assert.equal(rg.idempotencyKey, `promo:${on.rule.id}:op-fixed-1`, '幂等键 = promo:{ruleId}:{opRef}');
    const postSum = await prisma.posting.aggregate({ where: { journalEntry: { tenantId: on.t.id } }, _sum: { amount: true } });
    assert.equal(postSum._sum.amount ?? 0n, 0n, '账本借贷相抵');

    // ── **规则归属必须落到 BonusGrant**(2026-07-25,活动 ROI 的唯一归属源)──────────
    // 结果数据(convertedCents / wageringProgressCents / status)只在 BonusGrant 上,由
    // recordWagering 与没收路径更新;RewardGrant 只有发放时刻的金额。所以「这笔奖金最终
    // 兑付了多少」与「它属于哪条规则」必须在**同一行**上,靠事后 join 拿不到。
    // 漏写这一列的后果是**静默的**:活动 ROI 报表照常出数,只是所有原生规则塌成一行
    // 「规则发放」—— 运营配了 5 条活动,看不出哪条该关。报表有数字,所以没人会去核。
    const bg = await prisma.bonusGrant.findFirstOrThrow({ where: { tenantId: on.t.id, userId: on.u.id } });
    assert.equal(bg.ruleId, on.rule.id, 'BonusGrant.ruleId 必须落发放它的规则 —— 否则活动 ROI 分不出是哪条活动花的钱');
    ok('切换后真发:固定金额 · 幂等键含 opRef · 账本和=0 · 规则归属落 BonusGrant');

    // ── ③ 同 opRef 重放幂等;不同 opRef 弱幂等(可重复发,与 grantManualBonus 同)──────
    const r3 = await grantByRuleInvocation(on.t.id, on.rule.id, on.u.username, 'op-fixed-1'); // 同 opRef
    assert.equal(r3.granted, false, '同 opRef 重放 → 幂等短路');
    assert.equal(await prisma.rewardGrant.count({ where: { tenantId: on.t.id, ruleId: on.rule.id } }), 1, '仍只有一笔');
    await grantByRuleInvocation(on.t.id, on.rule.id, on.u.username, 'op-fixed-2'); // 不同 opRef
    assert.equal(await prisma.rewardGrant.count({ where: { tenantId: on.t.id, ruleId: on.rule.id } }), 2, '不同 opRef → 再发一笔(MANUAL 弱幂等,与旧行为一致)');
    ok('幂等口径:同 opRef 短路 · 不同 opRef 可重复(与 grantManualBonus 逐字同语义)');

    // ── ④ 只认 ACTIVE:SHADOW 规则拒发 ───────────────────────────────────────
    const sh = await fixture('shadow', true, 'DRAFT', null);
    await assert.rejects(() => grantByRuleInvocation(sh.t.id, sh.rule.id, sh.u.username), /未生效/, 'SHADOW 规则不能发');
    ok('状态面:只认 ACTIVE(未审批/影子规则拒发)');

    // ── ⑤ 预算档 fail-closed:未配置 → 拒发 ──────────────────────────────────
    const nb = await fixture('nobudget', true, 'ACTIVE', null);
    await prisma.rewardBudget.deleteMany({ where: { tenantId: nb.t.id } });
    await assert.rejects(() => grantByRuleInvocation(nb.t.id, nb.rule.id, nb.u.username), /未配置额度/, '声明自有预算却没配 → 拒发');
    ok('预算档 fail-closed:未配置=拒发(不静默无限额)');

    // ── ⑥ 风控硬闸:high 用户拒发 ────────────────────────────────────────────
    const hi = await fixture('high', true, 'ACTIVE', null, 'high');
    await assert.rejects(() => grantByRuleInvocation(hi.t.id, hi.rule.id, hi.u.username), /风控档为 high/, 'high 用户引擎级硬闸拒发');
    assert.equal(await prisma.rewardGrant.count({ where: { tenantId: hi.t.id } }), 0, '零发放');
    ok('风控硬闸:high 用户不发(引擎级,规则不可覆盖)');

    // ── ⑦ 预算不足:拒发且不留残 ────────────────────────────────────────────
    const tight = await fixture('tight', true, 'ACTIVE', 3_000n); // 上限 3000 < 单笔 5000
    await assert.rejects(() => grantByRuleInvocation(tight.t.id, tight.rule.id, tight.u.username), /预算不足/, '预算不足 → 拒发');
    assert.equal(await prisma.rewardGrant.count({ where: { tenantId: tight.t.id } }), 0, '被拒的发放零残留(事务回滚)');
    ok('预算不足:拒发且零残留(事务原子)');

    console.log(`\n✅ L3 INVOCATION 发放执行器 E2E 通过(${passed} 组断言)\n`);
  } finally {
    for (const id of created) await cleanup(id);
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
