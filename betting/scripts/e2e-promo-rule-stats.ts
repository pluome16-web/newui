// 单条活动「数据下钻」查询层 E2E(PRD 2026-08-08 §3.3,批 1)。betting_test 专用。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-promo-rule-stats.ts
//
// 要钉住的四件事,每一件都是「界面有数字所以没人会去核」的形态:
//   ① **纯现金活动不再显示为零** —— 现金发放不产生 BonusGrant,旧口径只统计锁定奖金,
//      于是亏损返现(现金档)与手动发现金在「活动 ROI」里一直是 0。钱花了、报表看不见。
//   ② **两种钱不串** —— 锁定奖金的「名义发放」与现金的「已到账」不是同一种钱,
//      混进一列会得到一个对应不上账本任何一笔的数。
//   ③ **趋势按租户时区归日** —— 按 UTC 归日的话,跨日界的发放会落到前一天;
//      而这在"服务器与租户同区"时完全看不出来(部署换个区就开始错)。
//   ④ **跨租户取不到** —— 拿别家的 ruleId 必须返回 null,不能算出来再丢掉。

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { contentHashOf } from '../src/lib/promoRules';
import { creditCash } from '../src/lib/rewards';
import { grantByRuleInvocation } from '../src/lib/promoInvocationExecutor';
import { promoRuleStats } from '../src/lib/promoRuleStats';
import { campaignRoi } from '../src/lib/tenantReports';
import { statsDayKey } from '../src/lib/promoStatsSpec';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const created: string[] = [];

/** 租户时区固定 UTC+8 —— 归日断言要能算得出来,不能跟着运行机器漂。 */
const TZ = 480;

const INV_SPEC = {
  trigger: { kind: 'invocation' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'fixed', amountCents: '5000' },
    params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
  }],
  limits: {},
  budgetRef: { kind: 'rule', mode: 'strict' },
};

async function cleanup(tenantId: string) {
  await prisma.rewardBudget.deleteMany({ where: { tenantId } });
  await prisma.bonusGrant.deleteMany({ where: { tenantId } });
  await prisma.rewardGrant.deleteMany({ where: { tenantId } });
  await prisma.posting.deleteMany({ where: { journalEntry: { tenantId } } });
  await prisma.journalEntry.deleteMany({ where: { tenantId } });
  await prisma.account.deleteMany({ where: { tenantId } });
  await prisma.promoRule.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

async function fixture(tag: string) {
  const t = await prisma.tenant.create({
    data: { slug: `stats-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, name: 'Stats', config: { timezone: TZ } },
  });
  created.push(t.id);
  const u = await prisma.user.create({ data: { tenantId: t.id, username: `u-${t.id.slice(-8)}`, passwordHash: 'x'.repeat(60) } });
  const rule = await prisma.promoRule.create({
    data: {
      tenantId: t.id, spec: INV_SPEC, triggerKind: 'INVOCATION', version: 1,
      contentHash: contentHashOf(INV_SPEC), source: 'OPERATOR', status: 'ACTIVE', priority: 100,
      minEventVersion: 1, displayName: `活动-${tag}`, visible: false,
    },
  });
  await prisma.rewardBudget.create({
    data: { tenantId: t.id, scopeKey: `promo:${rule.id}`, currency: 'USD', budgetCents: 1_000_000n, grantedCents: 0n },
  });
  return { t, u, rule };
}

/** 发一笔**即时现金**(走 L1 原语,与 sweep/invocation 的现金档同一条路径)。 */
async function grantCash(tenantId: string, userId: string, ruleId: string, amountCents: bigint, key: string) {
  return prisma.$transaction((tx) => creditCash.grant(tx, {
    tenantId, userId, amountCents, reason: 'cashback',
    idempotencyKey: key, budgetRef: { kind: 'rule', ruleId, mode: 'soft' },
    sourceType: 'cashback', ruleRef: { ruleId, version: 1 },
  }));
}

async function main() {
  try {
    // ── ① 纯现金活动:旧口径显示为零,新口径必须看得见 ────────────────────────
    const cash = await fixture('cash');
    await grantCash(cash.t.id, cash.u.id, cash.rule.id, 1_234n, `e2e-cash-1`);
    await grantCash(cash.t.id, cash.u.id, cash.rule.id, 766n, `e2e-cash-2`);

    const cs = await promoRuleStats(cash.t.id, cash.rule.id);
    assert.ok(cs, '查得到');
    assert.equal(cs.cash.amountCents, 2_000n, '现金合计 = 1234 + 766');
    assert.equal(cs.cash.grants, 2, '现金两笔');
    assert.equal(cs.cash.players, 1, '现金去重 1 人');
    // 这一条是本批存在的理由:同一条活动的锁定奖金侧是 0,而钱**确实花出去了**。
    assert.equal(cs.locked.grantedCents, 0n, '纯现金活动的锁定奖金侧为 0 —— 旧报表只看这一列,所以显示成"没花钱"');
    ok('纯现金活动的发放看得见了(现金 $20;锁定奖金侧确为 0)');

    // ── ② 锁定奖金活动:走真执行器,证明读侧与写侧接在同一处(纪律 ②⁗)──────────
    const lock = await fixture('lock');
    await grantByRuleInvocation(lock.t.id, lock.rule.id, lock.u.username, 'e2e-op-1');
    const ls = await promoRuleStats(lock.t.id, lock.rule.id);
    assert.ok(ls, '查得到');
    assert.equal(ls.locked.grants, 1, '真执行器发出的那笔被读侧数到了');
    assert.equal(ls.locked.grantedCents, 5_000n, '名义发放 $50');
    assert.equal(ls.locked.active, 1, '打码中 1 笔');
    assert.equal(ls.locked.convertedCents, 0n, '还没打够码,实际成本为 0');
    assert.equal(ls.locked.costRateBps, 0, '成本率 0');
    assert.equal(ls.cash.amountCents, 0n, '锁定奖金活动的现金侧为 0 —— 两种钱不许互相串');
    ok('锁定奖金活动:真执行器写入 → 读侧数得到;现金侧为 0(两种钱不串)');

    // ── ③ 窗口:全期含存量,近 7 天不含 ──────────────────────────────────────
    // 直接改 createdAt 造一笔 100 天前的发放 —— 时间旅行是这条断言的唯一造数方式。
    const old = await prisma.rewardGrant.findFirstOrThrow({ where: { tenantId: cash.t.id, idempotencyKey: 'e2e-cash-2' } });
    await prisma.rewardGrant.update({
      where: { id: old.id },
      data: { createdAt: new Date(Date.now() - 100 * 86_400_000) },
    });
    const allTime = await promoRuleStats(cash.t.id, cash.rule.id);
    const week = await promoRuleStats(cash.t.id, cash.rule.id, { days: 7 });
    assert.equal(allTime!.cash.amountCents, 2_000n, '全期仍是 2000(默认口径 = 全期)');
    assert.equal(allTime!.window.days, null, '默认窗口 = 全期');
    assert.equal(week!.cash.amountCents, 1_234n, '近 7 天只剩 1234 —— 100 天前那笔被窗口挡在外面');
    assert.equal(week!.window.days, 7, '窗口回显 7');
    // 非法窗口值一律落回全期(**不落回某个默认天数**:少显示是没有信号的)
    const bogus = await promoRuleStats(cash.t.id, cash.rule.id, { days: 999 });
    assert.equal(bogus!.window.days, null, '非法天数落回全期');
    assert.equal(bogus!.cash.amountCents, 2_000n, '落回全期后看到的是全部');
    ok('窗口:默认全期 · 切 7 天挡住存量 · 非法值落回全期(不静默截断)');

    // ── ④ 趋势:按**租户时区**归日,且零填充满 30 天 ──────────────────────────
    const trendT = await fixture('trend');
    await grantCash(trendT.t.id, trendT.u.id, trendT.rule.id, 500n, 'e2e-tz-1');
    // 把这笔挪到「UTC 今天 22:00」。UTC+8 下它属于**明天**的租户本地日 ——
    // 按 UTC 归日会落在今天,按租户时区归日会落在明天。两者必然不同,能真的分辨。
    const utcNow = new Date();
    const at = new Date(Date.UTC(utcNow.getUTCFullYear(), utcNow.getUTCMonth(), utcNow.getUTCDate(), 22, 0, 0));
    await prisma.rewardGrant.updateMany({ where: { tenantId: trendT.t.id, idempotencyKey: 'e2e-tz-1' }, data: { createdAt: at } });

    const expectedDay = statsDayKey(at, TZ);
    const utcDay = at.toISOString().slice(0, 10);
    assert.notEqual(expectedDay, utcDay, '前置断言:这一刻在两种时区下确实归到不同的日子(否则本条用例什么也证明不了)');

    // 趋势窗口以「租户此刻」为右端;上面那笔落在租户的明天,所以要把 now 往后推一天才看得见。
    const ts = await promoRuleStats(trendT.t.id, trendT.rule.id, { now: new Date(at.getTime() + 86_400_000) });
    assert.equal(ts!.trend.length, 30, '趋势零填充满 30 天 —— 没发放的日子必须是 0,不能从图上消失');
    const hit = ts!.trend.find((p) => p.cashCents > 0n);
    assert.ok(hit, '趋势里找得到那笔现金');
    assert.equal(hit.day, expectedDay, `归日必须按租户时区(应为 ${expectedDay},按 UTC 会算成 ${utcDay})`);
    assert.equal(hit.cashCents, 500n, '金额落在那一天');
    ok('趋势:按租户时区归日(与 UTC 归日结果不同并取到了正确那天)· 零填充满 30 天');

    // ── ⑤ 跨租户:必须返回 null,不能算出来 ──────────────────────────────────
    const other = await fixture('other');
    assert.equal(await promoRuleStats(other.t.id, cash.rule.id), null, '拿别家的 ruleId 必须返回 null');
    assert.equal(await promoRuleStats(cash.t.id, other.rule.id), null, '反向同理');
    ok('隔离:跨租户的 ruleId 一律 null(不是"算出来再丢掉")');

    // ── ⑥ 报表「活动 ROI」的现金列:与下钻同一口径 ───────────────────────────
    const roi = await campaignRoi(cash.t.id, 365);
    const row = roi.campaigns.find((c) => c.ruleId === cash.rule.id);
    assert.ok(row, '纯现金活动必须在 ROI 表里有一行 —— 此前它一行都没有(不产生 BonusGrant)');
    assert.equal(row.cashCents, 2_000n, '近 365 天含 100 天前那笔,现金列 = 2000');
    assert.equal(row.grantedCents, 0n, '锁定奖金列仍为 0,两列并列不相加');
    // **报表与下钻同窗必须同数**:两处各查各的,窗口口径一旦漂,同一条活动会显示两个数,
    // 而两边单看都"对"。这条断言是把它们钉在一起的唯一方式。
    const roi7 = await campaignRoi(cash.t.id, 7);
    const row7 = roi7.campaigns.find((c) => c.ruleId === cash.rule.id);
    assert.equal(row7?.cashCents, 1_234n, '近 7 天挡住 100 天前那笔');
    assert.equal(row7?.cashCents, week!.cash.amountCents, '同一窗口下,报表的数必须等于下钻的数');
    const lockRoi = await campaignRoi(lock.t.id, 365);
    const lockRow = lockRoi.campaigns.find((c) => c.ruleId === lock.rule.id);
    assert.equal(lockRow?.cashCents, 0n, '锁定奖金活动的现金列为 0');
    assert.equal(lockRow?.grantedCents, 5_000n, '锁定奖金列 = 5000');
    assert.equal(roi.summary.cashCents, 2_000n, '概览的现金合计也要有(否则总账对不上明细)');
    ok('报表「活动 ROI」:纯现金活动不再缺行 · 现金列与锁定奖金列并列不相加 · 与下钻同窗同数');

    // ── ⑦ 预算视图与配置页同源 ──────────────────────────────────────────────
    assert.equal(ls.budget.kind, 'rule', 'rule 档预算');
    assert.equal(ls.budget.configured, true, '配过额度');
    assert.equal(ls.budget.budgetCents, 1_000_000n, '额度 $10000');
    assert.equal(ls.budget.grantedCents, 5_000n, '已用 = 刚发的那笔');
    assert.equal(ls.budget.remainingCents, 995_000n, '剩余 = 额度 − 已用');
    ok('预算卡:额度/已用/剩余与规则预算配置页同一读侧');

    console.log(`\n全部通过(${passed} 组)`);
  } finally {
    for (const id of created) await cleanup(id).catch(() => {});
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
