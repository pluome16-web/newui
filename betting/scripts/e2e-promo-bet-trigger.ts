// 投注触发的营销活动 E2E(地基批 1)。betting_test 专用。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-promo-bet-trigger.ts
//
// 与充值触发的关键差别,也是本脚本要钉的东西:
//   · **触发权在玩家手里且零成本** → perUser 是硬闸,必须真的挡住第 N+1 次
//   · **深回填**会给存量注单补投递行 → 早于 startsAt 的注必须一分不发
//   · **打码基数**没有充值上下文 → 只能 BONUS,算出来不能是 0(0 = 免打码现金)
//   · **锚是业务事实键**(roundId)且带 `bet:` 命名空间 → 与充值锚不同域
//   · **短路**:没有投注类活规则的租户,不许因为一条注就跑一堆业务查询

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { contentHashOf } from '../src/lib/promoRules';
import { runExecutorForEvent, emptyExecSummary } from '../src/lib/promoExecutor';
import { _clearPromoRuleCacheForTest } from '../src/lib/promoRuleCache';
import { keys } from '../src/lib/rewards';
import type { DispatchEvent } from '../src/lib/promoDispatch';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const created: string[] = [];

const DAY_AGO = new Date(Date.now() - 24 * 3600_000);

/** 「dice 中奖且注额 ≥ $10 → 发注额 5%(封顶 $20),每人每天 2 次」 */
const BET_SPEC = (startsAt: Date, perUserMax = 2) => ({
  trigger: { kind: 'event', event: 'bet.settled' },
  window: { startsAt: startsAt.toISOString(), endsAt: null },
  conditions: [
    { field: 'event.game', op: 'eq', value: 'dice' },
    { field: 'event.win', op: 'eq', value: true },
    { field: 'event.betUsdCents', op: 'gte', value: 1000 },
  ],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'percentOf', of: 'event.betUsdCents', percent: 5, capCents: '2000' },
    params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
  }],
  limits: { perUser: { max: perUserMax, period: 'day' } },
  budgetRef: { kind: 'rule', mode: 'strict' },
});

/** 三方整局触发的规则(批 4a)。条件与逐注那条**同一套字段**,只是口径变成整局。 */
const ROUND_SPEC = (startsAt: Date, game = 'eh:slot1') => ({
  trigger: { kind: 'event', event: 'round.settled' },
  window: { startsAt: startsAt.toISOString(), endsAt: null },
  conditions: [
    { field: 'event.game', op: 'eq', value: game },
    { field: 'event.betUsdCents', op: 'gte', value: 1000 },
  ],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'percentOf', of: 'event.betUsdCents', percent: 5, capCents: '2000' },
    params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
  }],
  limits: { perUser: { max: 5, period: 'day' } },
  budgetRef: { kind: 'rule', mode: 'strict' },
});

/** 三方整局结算事件。`txRef` 每条不同、`roundRef` 同一局恒定 —— 契约就是这个形状。 */
const roundEv = (
  tenantId: string, userId: string, roundRef: string,
  o: { betCents?: bigint; winCents?: bigint; game?: string; provider?: string; currency?: string; txRef?: string } = {},
): DispatchEvent => ({
  id: `ev-${o.txRef ?? roundRef}`, tenantId, userId, type: 'round.settled', version: 1,
  payload: {
    kind: 'provider', provider: o.provider ?? 'elitehubz', game: o.game ?? 'eh:slot1',
    roundRef, txRef: o.txRef ?? `t-${roundRef}`,
    betTotalCents: String(o.betCents ?? 2000n), winTotalCents: String(o.winCents ?? 5000n),
    currency: o.currency ?? 'USD',
  },
  occurredAt: new Date(),
});

async function mkRule(tenantId: string, spec: unknown, priority = 100) {
  return prisma.promoRule.create({
    data: {
      tenantId, spec: spec as object, triggerKind: 'EVENT', version: 1, contentHash: contentHashOf(spec),
      source: 'OPERATOR', status: 'ACTIVE', priority, minEventVersion: 1,
      sourceCampaignId: null, displayName: '限时投注加奖', visible: true,
    },
  });
}

async function setBudget(tenantId: string, ruleId: string, budgetCents: bigint | null) {
  await prisma.rewardBudget.upsert({
    where: { tenantId_scopeKey_currency: { tenantId, scopeKey: `promo:${ruleId}`, currency: 'USD' } },
    create: { tenantId, scopeKey: `promo:${ruleId}`, currency: 'USD', budgetCents, grantedCents: 0n },
    update: { budgetCents, grantedCents: 0n },
  });
}

/** 一条 bet.settled 投递事件。形状**逐字段照抄 games/engine.ts 的真实 emit**。 */
const betEv = (
  tenantId: string, userId: string, roundId: string,
  o: { betCents?: bigint; win?: boolean; game?: string; currency?: string; occurredAt?: Date } = {},
): DispatchEvent => ({
  id: `ev-${roundId}`, tenantId, userId, type: 'bet.settled', version: 1,
  payload: {
    game: o.game ?? 'dice', kind: 'inhouse', currency: o.currency ?? 'USD',
    betCents: String(o.betCents ?? 2000n), payoutCents: '4000',
    win: o.win ?? true, multiplier: 2, result: { roll: 42 }, roundId,
  },
  occurredAt: o.occurredAt ?? new Date(),
});

async function cleanup(tenantId: string) {
  await prisma.rewardGrant.deleteMany({ where: { tenantId } });
  await prisma.rewardBudget.deleteMany({ where: { tenantId } });
  await prisma.bonusGrant.deleteMany({ where: { tenantId } });
  await prisma.posting.deleteMany({ where: { journalEntry: { tenantId } } });
  await prisma.journalEntry.deleteMany({ where: { tenantId } });
  await prisma.account.deleteMany({ where: { tenantId } });
  await prisma.promoRule.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

async function mkTenant(tag: string) {
  const t = await prisma.tenant.create({
    data: { slug: `bt-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, name: 'BetTrigger', config: {} },
  });
  created.push(t.id);
  const u = await prisma.user.create({ data: { tenantId: t.id, username: `bt-${t.id.slice(-8)}`, passwordHash: 'x'.repeat(60) } });
  return { t, u };
}

async function main() {
  try {
    // ── ① 主路径:命中 → 锁定奖金到账、金额/打码/锚都对 ─────────────────────
    const a = await mkTenant('hit');
    const rA = await mkRule(a.t.id, BET_SPEC(DAY_AGO));
    await setBudget(a.t.id, rA.id, null);
    _clearPromoRuleCacheForTest();
    const s1 = emptyExecSummary();
    await runExecutorForEvent(betEv(a.t.id, a.u.id, 'r-1'), s1);
    assert.equal(s1.granted, 1, '中奖的 dice 大注应发一笔');

    const bg = await prisma.bonusGrant.findFirstOrThrow({ where: { tenantId: a.t.id } });
    assert.equal(bg.amountCents, 100n, '注额 2000 × 5% = 100');
    // **打码不能是 0** —— 0 就等于发了无打码现金(zod 已禁非 BONUS 基数,这里验真实结果)
    assert.equal(bg.wageringRequiredCents, 300n, '打码 = 奖金 × 3 = 300(基数是奖金,不是 0)');
    assert.equal(bg.sourceRef, 'bet:r-1', '锚 = bet: 命名空间 + 业务事实键 roundId');
    const rg = await prisma.rewardGrant.findFirstOrThrow({ where: { tenantId: a.t.id } });
    assert.equal(rg.idempotencyKey, keys.promo(rA.id, 'bet:r-1'), '幂等键后缀 = 带命名空间的锚');
    assert.equal(rg.ruleId, rA.id, 'ROI 归因回填了 ruleId');
    // 事件输入快照(重放不得重求值 → 输入必须留痕)
    const meta = rg.sourceMeta as Record<string, unknown>;
    const ei = meta.eventInput as Record<string, unknown>;
    assert.equal(ei.betUsdCents, '2000');
    assert.equal(ei.win, true);
    assert.equal(ei.game, 'dice');
    assert.equal(ei.eventType, 'bet.settled');
    ok('主路径:金额 / 打码基数 / bet: 锚 / 幂等键 / ruleId / 事件输入快照 全部正确');

    // ── ② 幂等:同一注重投不双发 ──────────────────────────────────────────
    const s2 = emptyExecSummary();
    await runExecutorForEvent(betEv(a.t.id, a.u.id, 'r-1'), s2);
    assert.equal(s2.granted, 0, '同一注重投不得再发');
    assert.equal(await prisma.bonusGrant.count({ where: { tenantId: a.t.id } }), 1);
    ok('幂等:同一 roundId 重投 → 零新增发放(至少一次投递是常态)');

    // ── ③ 条件面:不中奖 / 小注 / 别的游戏 一律不发 ────────────────────────
    for (const [tag, ev] of [
      ['未中奖', betEv(a.t.id, a.u.id, 'r-lose', { win: false })],
      ['注额不足', betEv(a.t.id, a.u.id, 'r-small', { betCents: 500n })],
      ['别的游戏', betEv(a.t.id, a.u.id, 'r-limbo', { game: 'limbo' })],
    ] as const) {
      const s = emptyExecSummary();
      await runExecutorForEvent(ev, s);
      assert.equal(s.granted, 0, `${tag} 不该发`);
    }
    assert.equal(await prisma.bonusGrant.count({ where: { tenantId: a.t.id } }), 1, '三种不命中都没有新增发放');
    ok('条件面:未中奖 / 注额不足 / 非指定游戏 —— 三种都不发');

    // ── ④ **深回填防线**:早于 startsAt 的存量注一分不发 ───────────────────
    // 这是本批最大的资损面:`backfillSubscriberFrom` 会给**存量真实事件**补投递行,
    // 它们没有 backfill 标记,拦不住就是把历史注单全部重放一遍。
    // 真正的防线是「按 ev.occurredAt 判时间窗」+「投注规则强制 startsAt」两者合起来。
    const s4 = emptyExecSummary();
    await runExecutorForEvent(
      betEv(a.t.id, a.u.id, 'r-old', { occurredAt: new Date(DAY_AGO.getTime() - 3600_000) }), s4,
    );
    assert.equal(s4.granted, 0, '早于活动开始时间的注必须零发放');
    assert.equal(await prisma.bonusGrant.count({ where: { tenantId: a.t.id } }), 1);
    ok('深回填防线:occurredAt 早于 startsAt 的存量注 → not-started 跳过,零发放');

    // ── ⑤ perUser 硬闸:第 3 次不再发(玩家可零成本刷,这是频次上界)─────────
    const s5a = emptyExecSummary();
    await runExecutorForEvent(betEv(a.t.id, a.u.id, 'r-2'), s5a);
    assert.equal(s5a.granted, 1, '第 2 次仍在限额内');
    const s5b = emptyExecSummary();
    await runExecutorForEvent(betEv(a.t.id, a.u.id, 'r-3'), s5b);
    assert.equal(s5b.granted, 0, '第 3 次必须被 perUser 挡住');
    assert.equal(await prisma.bonusGrant.count({ where: { tenantId: a.t.id } }), 2, '总共只发 2 笔');
    ok('perUser 硬闸:每人每天 2 次,第 3 注不再发(账目上真的只有 2 笔)');

    // ── ⑥ 非 USD fail-closed 且**可见**(不静默)──────────────────────────
    const s6 = emptyExecSummary();
    await runExecutorForEvent(betEv(a.t.id, a.u.id, 'r-cny', { currency: 'CNY' }), s6);
    assert.equal(s6.granted, 0, '非 USD 不发');
    assert.equal(s6.nonUsdSkipped, 1, '非 USD 必须计数 —— 不计数就与「没人配活动」长得一样');
    ok('非 USD:fail-closed 不发 + nonUsdSkipped 计数(有信号)');

    // ── ⑦ 短路:只配了充值活动的租户,收到投注事件零发放零异常 ───────────────
    const b = await mkTenant('dep-only');
    const depSpec = {
      trigger: { kind: 'event', event: 'deposit.credited' },
      window: { startsAt: null, endsAt: null },
      conditions: [],
      actions: [{
        type: 'grantLockedBonus',
        amount: { kind: 'percentOf', of: 'event.usdCents', percent: 50, capCents: '100000' },
        params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
      }],
      limits: {},
      budgetRef: { kind: 'rule', mode: 'strict' },
    };
    const rB = await mkRule(b.t.id, depSpec);
    await setBudget(b.t.id, rB.id, null);
    _clearPromoRuleCacheForTest();
    const s7 = emptyExecSummary();
    await runExecutorForEvent(betEv(b.t.id, b.u.id, 'r-x'), s7);
    assert.equal(s7.granted, 0, '充值活动不该被投注事件触发');
    // **筛掉别的事件型不是 mismatch** —— 那个信号只留给「列与 spec 内容漂移」
    assert.equal(s7.triggerMismatch, 0, '不同事件型被正常筛掉,不许污染 triggerMismatch 信号');
    assert.equal(await prisma.bonusGrant.count({ where: { tenantId: b.t.id } }), 0);
    ok('短路:只有充值活动的租户收到投注事件 → 零发放,且不误报 triggerMismatch');

    // ── ⑧ 反向:充值事件不被投注活动触发(两个方向都要验)────────────────────
    const s8 = emptyExecSummary();
    await runExecutorForEvent({
      id: 'ev-dep', tenantId: a.t.id, userId: a.u.id, type: 'deposit.credited', version: 2,
      payload: { orderId: 'o-1', usdCents: '20000', depositIndex: 1 }, occurredAt: new Date(),
    }, s8);
    assert.equal(s8.granted, 0, '只有投注活动的租户收到充值事件 → 零发放');
    assert.equal(s8.triggerMismatch, 0);
    ok('反向短路:只有投注活动的租户收到充值事件 → 零发放,信号干净');

    // ── 批 4a:三方整局触发 ──────────────────────────────────────────────
    {
      const r = await mkTenant('round');
      const rule = await mkRule(r.t.id, ROUND_SPEC(DAY_AGO));
      await setBudget(r.t.id, rule.id, null);
      _clearPromoRuleCacheForTest();

      // ① 三方整局结算 → 真发钱
      const s1 = emptyExecSummary();
      await runExecutorForEvent(roundEv(r.t.id, r.u.id, 'R-1'), s1);
      assert.equal(s1.granted, 1, '三方整局事件没发出奖金 —— 那这一整批等于没做');
      const g1 = await prisma.bonusGrant.findFirstOrThrow({ where: { tenantId: r.t.id } });
      assert.equal(g1.amountCents, 100n, '2000 × 5% = 100');
      ok('批4a①:三方整局结算真发钱,金额按本局总投注算');

      // ② **同一局多条事件只发一笔**(免费旋转多次派彩)。
      //    第二条的累计值更大,锚仍是同一把 —— 挡不住的话这里会变成两笔。
      const s2 = emptyExecSummary();
      await runExecutorForEvent(
        roundEv(r.t.id, r.u.id, 'R-1', { betCents: 6000n, winCents: 20000n, txRef: 'second-win' }), s2,
      );
      assert.equal(s2.granted, 0, '同一局第二条结算事件又发了一笔 —— 免费旋转转几次就发几笔');
      assert.equal(await prisma.bonusGrant.count({ where: { tenantId: r.t.id } }), 1, '库里出现了第二笔');
      ok('批4a②:同一局多条结算事件只发一笔(锚在局号上)');

      // ③ **两家供应商用同一个局号不许互相顶掉**
      const s3 = emptyExecSummary();
      await runExecutorForEvent(
        roundEv(r.t.id, r.u.id, 'R-1', { provider: 'cryptogame', game: 'eh:slot1', txRef: 'cg-1' }), s3,
      );
      assert.equal(s3.granted, 1, '另一家供应商的同号局被当成重复事件吃掉了');
      ok('批4a③:两家供应商的同号局互不相扰(锚带厂商前缀)');
    }

    // ── 批 4a④:**存量的逐注规则不会因为本批开始给三方付钱** ────────────────
    // 这是整批里最贵的一条:直接扩订阅的形态是「已经在跑的活动突然多发一笔」,
    // 而没有任何人按下过同意。执行器按 `spec.trigger.event !== ev.type` 逐条匹配,
    // 这一条就是钉住那个匹配还在。
    {
      const legacy = await mkTenant('legacy');
      const rule = await mkRule(legacy.t.id, BET_SPEC(DAY_AGO));
      await setBudget(legacy.t.id, rule.id, null);
      _clearPromoRuleCacheForTest();
      const s = emptyExecSummary();
      await runExecutorForEvent(roundEv(legacy.t.id, legacy.u.id, 'RX', { game: 'dice' }), s);
      assert.equal(s.granted, 0,
        '**存量逐注规则被三方整局事件触发了** —— 这是静默的资金行为变更,没有人同意过');
      assert.equal(await prisma.bonusGrant.count({ where: { tenantId: legacy.t.id } }), 0, '库里真发了钱');
      ok('批4a④:存量逐注规则不被三方整局事件触发(覆盖面必须运营显式选)');
    }

    console.log(`\n✅ 投注触发营销活动 E2E 通过(${passed} 组断言)\n`);
  } finally {
    for (const id of created) await cleanup(id);
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
