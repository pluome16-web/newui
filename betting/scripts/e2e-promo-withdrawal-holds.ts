// 活动带来的出款条件 E2E(积木台批 2)。betting_test 专用。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-promo-withdrawal-holds.ts
//
// 这条链的失效方式全是**静默**的,而且分两个相反的方向 —— 两边都要钉:
//   · 漏挡:钱发了、义务没建成(分两次写)/ 判定读不到义务 → 玩家白拿奖励直接提走
//   · 错挡:人工稽核那一档被写成硬挡 → **完全合规的玩家提不出钱**,而后台看起来一切正常
//   · 叠挡:重投同一笔发放又建一行义务 → 玩家要打两遍码,零报错
//   · 串租户:别的租户的义务挡住本租户玩家 → 与「他自己背了条件」长得一模一样
//
// 单测(`test/promoWithdrawalHolds.test.ts`)喂的是手捏的 `HoldFacts`,证明的是**判定**对。
// 这个脚本证明的是另一件事:**判定真的接在提现那条路上,义务真的与发钱同事务落库**
// (纪律 ②⁗:纯函数守卫不覆盖接线)。

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { contentHashOf } from '../src/lib/promoRules';
import { runExecutorForEvent, emptyExecSummary } from '../src/lib/promoExecutor';
import { _clearPromoRuleCacheForTest } from '../src/lib/promoRuleCache';
import {
  createHoldsInTx, evaluateHolds, sweepHolds, releaseHold, listHoldsForUser, turnoverSinceCents, PromoHoldError,
} from '../src/lib/promoWithdrawalHolds';
import { assertWithdrawalLimits, requestWithdrawal } from '../src/lib/withdrawals';
import { DEFAULT_REVIEW_DAYS } from '../src/lib/promoWithdrawalSpec';
import type { DispatchEvent } from '../src/lib/promoDispatch';
import type { Tenant } from '@prisma/client';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const created: string[] = [];

function buildSpec(withdrawal: Record<string, unknown> | null) {
  return {
    trigger: { kind: 'event', event: 'deposit.credited' },
    window: { startsAt: null, endsAt: null },
    conditions: [],
    actions: [{
      type: 'grantLockedBonus',
      amount: { kind: 'percentOf', of: 'event.usdCents', percent: 50, capCents: '100000' },
      params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 1, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
    }],
    limits: {},
    budgetRef: { kind: 'rule', mode: 'strict' },
    ...(withdrawal ? { withdrawal } : {}),
  };
}

async function mkTenant(tag: string) {
  const t = await prisma.tenant.create({
    data: { slug: `hold-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, name: 'Holds', config: {} },
  });
  created.push(t.id);
  const u = await prisma.user.create({
    data: { tenantId: t.id, username: `hold-${t.id.slice(-8)}`, passwordHash: 'x'.repeat(60) },
  });
  const c = await prisma.campaign.create({
    data: {
      tenantId: t.id, createdBy: 'e2e', name: '来源活动', trigger: 'DEPOSIT', status: 'ACTIVE',
      bonusAmountCents: 0n, wageringMultiplier: 1, expiryDays: 7, wageringBasis: 'BONUS',
      matchPercent: 50, maxBonusCents: 100_000n, payoutMode: 'BONUS',
    },
  });
  return { t, u, c };
}

async function mkRule(tenantId: string, campaignId: string, withdrawal: Record<string, unknown> | null, name = '带出款条件的活动') {
  const spec = buildSpec(withdrawal);
  const rule = await prisma.promoRule.create({
    data: {
      tenantId, spec: spec as object, triggerKind: 'EVENT', version: 1, contentHash: contentHashOf(spec),
      source: 'OPERATOR', status: 'ACTIVE', priority: 100, minEventVersion: 2,
      sourceCampaignId: campaignId, displayName: name, visible: false,
    },
  });
  await prisma.rewardBudget.upsert({
    where: { tenantId_scopeKey_currency: { tenantId, scopeKey: `promo:${rule.id}`, currency: 'USD' } },
    create: { tenantId, scopeKey: `promo:${rule.id}`, currency: 'USD', budgetCents: null, grantedCents: 0n },
    update: { budgetCents: null },
  });
  _clearPromoRuleCacheForTest();
  return rule;
}

const evOf = (tenantId: string, userId: string, orderId: string, cents = 20_000): DispatchEvent => ({
  id: `ev-${orderId}`, tenantId, userId, type: 'deposit.credited', version: 2,
  payload: { orderId, usdCents: String(cents), depositIndex: 1, method: 'fiat' },
  occurredAt: new Date(),
});

async function fire(tenantId: string, userId: string, orderId: string, cents = 20_000) {
  const s = emptyExecSummary();
  await runExecutorForEvent(evOf(tenantId, userId, orderId, cents), s);
  return s;
}

/** 造一笔已结算的真金投注(自研厅那张表)。打码进度的三个来源之一。 */
async function bet(tenantId: string, userId: string, cents: bigint) {
  await prisma.gameRound.create({
    data: {
      tenantId, userId, game: 'dice', betAmount: cents, payoutAmount: 0n,
      status: 'SETTLED', currency: 'USD',
      serverSeedHash: 'h'.repeat(64), serverSeed: 's'.repeat(64), clientSeed: 'c', nonce: 1,
      result: {},
    },
  });
}


/** 给玩家记一笔真钱余额(走账本,不直接改余额字段)。 */
async function creditForTest(tenantId: string, userId: string, cents: bigint) {
  const { postJournal } = await import('../src/lib/ledger');
  const { getOrCreateAccount } = await import('../src/lib/ledger');
  await prisma.$transaction(async (tx) => {
    const user = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId });
    const ext = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, {
      tenantId, type: 'ADJUSTMENT', idempotencyKey: `e2e-hold-credit:${userId}`,
      postings: [{ account: user, amount: cents }, { account: ext, amount: -cents }],
    });
  });
}

/** 直接拿 `assertWithdrawalLimits` 判 —— 提现的判定都在它里面。 */
async function withdrawBlockedBy(tenant: Tenant, userId: string): Promise<string | null> {
  try {
    // `family` / `address` 传 null:这几条验的是活动出款条件那道硬挡,本笔没有链上收款地址,
    // 新地址冷静期整段不判(2026-09-20 T53 起必填,传 null 是显式决定)。
    await assertWithdrawalLimits({ tenant, userId, amountCents: 1_000n, family: null, address: null });
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

async function cleanup(tenantId: string) {
  await prisma.transaction.deleteMany({ where: { tenantId } });
  await prisma.promoWithdrawalHold.deleteMany({ where: { tenantId } });
  await prisma.gameRound.deleteMany({ where: { tenantId } });
  await prisma.rewardGrant.deleteMany({ where: { tenantId } });
  await prisma.rewardBudget.deleteMany({ where: { tenantId } });
  await prisma.bonusGrant.deleteMany({ where: { tenantId } });
  await prisma.posting.deleteMany({ where: { journalEntry: { tenantId } } });
  await prisma.journalEntry.deleteMany({ where: { tenantId } });
  await prisma.account.deleteMany({ where: { tenantId } });
  await prisma.promoRule.deleteMany({ where: { tenantId } });
  await prisma.campaign.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

async function main() {
  // 库名闸在模块顶层(`assertTestDb()`,共享实现 + `dbScriptScopes.ts` 登记表 + `test/testDbGate.test.ts`)。
  // 2026-09-12 汇流:远端那条线在这里手写过同一道闸,两套并存已收敛成上面那一处。
  try {
    // ── ① 不配出款条件 = 一行义务都不落(今天的行为一个字不变)──────────────
    {
      const { t, u, c } = await mkTenant('none');
      await mkRule(t.id, c.id, null);
      const s = await fire(t.id, u.id, 'o-1');
      assert.equal(s.granted, 1, '钱要发出来(不然下面几条都是空转)');
      assert.equal(await prisma.promoWithdrawalHold.count({ where: { tenantId: t.id } }), 0,
        '没配出款条件却落下了义务 —— 那是给所有存量活动的参与者凭空加条件');
      assert.equal(await withdrawBlockedBy(t, u.id), null, '没有义务时提现不该被挡');
      ok('① 不配出款条件:零义务、提现照常 —— 存量活动行为不变');
    }

    // ── ② 发钱与建义务同一个事务:钱在、义务也在,且锚住重投 ──────────────
    {
      const { t, u, c } = await mkTenant('tx');
      await mkRule(t.id, c.id, { wagering: { basis: 'BONUS', multiplier: 3 }, timeLock: { hours: 24 } });
      await fire(t.id, u.id, 'o-1');

      const holds = await prisma.promoWithdrawalHold.findMany({ where: { tenantId: t.id }, orderBy: { kind: 'asc' } });
      assert.equal(holds.length, 2, '配了两块积木就该落两条义务');
      const wag = holds.find((h) => h.kind === 'wagering')!;
      // 奖金 = 20000 × 50% = 10000;打码倍数 3 → 要求 30000
      assert.equal(wag.requiredCents, 30_000n, '打码要求 = 这笔奖励 × 倍数');
      assert.ok(wag.bonusGrantId, '义务要指得回那笔奖金 —— 否则运营看不出它是哪笔钱带来的');
      const bg = await prisma.bonusGrant.findFirstOrThrow({ where: { tenantId: t.id } });
      assert.equal(wag.bonusGrantId, bg.id, '指的必须是真的那一笔');

      // **重投同一笔充值**:执行器自己的幂等先挡住,钱不会再发。
      const again = await fire(t.id, u.id, 'o-1');
      assert.equal(again.granted, 0, '重投不该再发钱(执行器级幂等)');
      assert.equal(await prisma.promoWithdrawalHold.count({ where: { tenantId: t.id } }), 2,
        '重投之后义务变多了');
      ok('② 与发钱同事务落库(义务指得回那笔奖金)· 重投不再发钱也不多义务');
    }

    // ── ②′ 义务自己那道锚:**执行器的幂等被绕过时,它是唯一还在的一道** ────────
    //
    // 上面那条走的是执行器,而执行器自己的幂等先挡住了重投 —— 于是 `createHoldsInTx`
    // **第二次根本没被调到**,把义务上的唯一约束整个拆掉那条用例照样绿
    // (写这个脚本时当场证伪撞到,纪律 ②‴:纵深防御会掩盖下层守卫的缺失)。
    // 这一条直接调落地层两次,让那道锚真的被走到。
    {
      const { t, u, c } = await mkTenant('anchor');
      const rule = await mkRule(t.id, c.id, { wagering: { basis: 'BONUS', multiplier: 2 } });
      const args = {
        tenantId: t.id, userId: u.id, ruleId: rule.id, ruleName: '锚测试',
        grantKey: `promo:${rule.id}:order-x`,
        withdrawal: { wagering: { basis: 'BONUS' as const, multiplier: 2 } },
        basisCents: 10_000n,
      };
      const n1 = await prisma.$transaction((tx) => createHoldsInTx(tx, args));
      const n2 = await prisma.$transaction((tx) => createHoldsInTx(tx, args));
      assert.equal(n1, 1, '第一次要真的建出来');
      assert.equal(n2, 0, '同一个发放锚第二次还建 —— 玩家要打两遍码,而没有任何报错');
      assert.equal(await prisma.promoWithdrawalHold.count({ where: { tenantId: t.id } }), 1,
        '库里叠出了第二行义务');
      ok('②′ 义务锚:同一发放键重复落地只留一行(`(租户, 发放锚, 种类)` 唯一)');
    }

    // ── ③ 打码没打够 → 提现被挡,而且说得出还差多少 ────────────────────────
    {
      const { t, u, c } = await mkTenant('wager');
      await mkRule(t.id, c.id, { wagering: { basis: 'BONUS', multiplier: 3 } }, '三倍打码活动');
      await fire(t.id, u.id, 'o-1');

      const msg1 = await withdrawBlockedBy(t, u.id);
      assert.ok(msg1, '打码一分没打就该挡住');
      assert.match(msg1!, /三倍打码活动/, '拒绝话术要说清是哪条活动 —— 否则玩家以为平台在无故扣钱');
      assert.match(msg1!, /\$300\.00/, '要说出**还差多少**(30000 分),只说「提现失败」玩家只能反复试');

      // 打一半:差额要跟着变小,不是一个写死的数
      await bet(t.id, u.id, 10_000n);
      const msg2 = await withdrawBlockedBy(t, u.id);
      assert.match(msg2!, /\$200\.00/, '差额没跟着投注走 —— 玩家打了码看到的还是原数');

      // 打够:立刻放行,**不等清理任务**
      await bet(t.id, u.id, 20_000n);
      assert.equal(await turnoverSinceCents(t.id, u.id, new Date(Date.now() - 3600_000)), 30_000n, '三表聚合要数得对');
      assert.equal(await withdrawBlockedBy(t, u.id), null,
        '打够了还挡 —— 判定必须按现值现算,不能等 promo-holds-sweep 跑过才放行');
      const still = await prisma.promoWithdrawalHold.findFirstOrThrow({ where: { tenantId: t.id, kind: 'wagering' } });
      assert.equal(still.status, 'OPEN', '放行不许顺手写库 —— 提现路径上的只读判定要保持只读');
      ok('③ 打码档:挡得住 · 说得出还差多少 · 打够当场放行(不依赖清理任务)');
    }

    // ── ④ 时间锁:没到点挡住并说出时刻,到点后放行 ──────────────────────────
    {
      const { t, u, c } = await mkTenant('lock');
      await mkRule(t.id, c.id, { timeLock: { hours: 24 } }, '24 小时时间锁活动');
      await fire(t.id, u.id, 'o-1');

      const msg = await withdrawBlockedBy(t, u.id);
      assert.ok(msg, '时间锁没到点就该挡');
      assert.match(msg!, /才能提现/, '要说出什么时候可以');
      assert.match(msg!, /余额不受影响/, '要说清这期间照常能玩 —— 否则玩家以为钱被冻了');

      // 把解锁时刻拨到过去 = 到点
      await prisma.promoWithdrawalHold.updateMany({
        where: { tenantId: t.id, kind: 'timeLock' },
        data: { opensAt: new Date(Date.now() - 60_000) },
      });
      assert.equal(await withdrawBlockedBy(t, u.id), null, '到点了还挡');
      ok('④ 时间锁:挡得住 · 说得出什么时候可以 · 到点自动放行');
    }

    // ── ⑤ 人工稽核**永不硬挡**,但要把这笔提现推进人工队列 ────────────────
    {
      const { t, u, c } = await mkTenant('review');
      await mkRule(t.id, c.id, { review: { days: DEFAULT_REVIEW_DAYS } }, '要稽核的活动');
      await fire(t.id, u.id, 'o-1');

      assert.equal(await withdrawBlockedBy(t, u.id), null,
        '**人工稽核把提现挡死了** —— 它要的是进人工队列,不是提不了;这会让完全合规的玩家取不出钱');
      const ev = await evaluateHolds({ tenantId: t.id, userId: u.id, tzOffsetMin: 0 });
      assert.equal(ev.blockMessage, null, '稽核档不该产出挡人理由');
      assert.equal(ev.review.length, 1, '稽核档必须产出一条「要人工看」的理由,否则这一档等于没配');
      assert.match(ev.review[0].reason, /要稽核的活动/, '运营那一行要说得出是哪条活动带来的');
      assert.equal(ev.review[0].ruleId.length > 0, true, '要带 ruleId —— 运营要能点回那条活动');

      // 到期后自动不再要求(按 expiresAt 现算,同样不依赖清理任务)
      await prisma.promoWithdrawalHold.updateMany({
        where: { tenantId: t.id, kind: 'review' },
        data: { expiresAt: new Date(Date.now() - 60_000) },
      });
      const ev2 = await evaluateHolds({ tenantId: t.id, userId: u.id, tzOffsetMin: 0 });
      assert.equal(ev2.review.length, 0, '稽核义务到期了还在要求人工看 —— 任务停一天就是所有人多背一天');
      ok('⑤ 人工稽核:不挡提现 · 产出运营看得懂的原因 · 到期按现值自动失效');
    }

    // ── ⑥ 运营解除:原因必填,解除后不再挡,并发只生效一次 ────────────────
    {
      const { t, u, c } = await mkTenant('release');
      await mkRule(t.id, c.id, { wagering: { basis: 'BONUS', multiplier: 5 } });
      await fire(t.id, u.id, 'o-1');
      const hold = await prisma.promoWithdrawalHold.findFirstOrThrow({ where: { tenantId: t.id } });
      assert.ok(await withdrawBlockedBy(t, u.id), '前置:解除之前必须是挡着的');

      await assert.rejects(
        releaseHold({ tenantId: t.id, holdId: hold.id, operatorLabel: 'op', reason: '   ' }),
        (e: unknown) => e instanceof PromoHoldError,
        '空白原因被放过了 —— 这是把钱放出去的动作,事后追责只能问它',
      );

      await releaseHold({ tenantId: t.id, holdId: hold.id, operatorLabel: 'op@e2e', reason: '玩家申诉已核实' });
      assert.equal(await withdrawBlockedBy(t, u.id), null, '解除之后还挡');
      const after = await prisma.promoWithdrawalHold.findFirstOrThrow({ where: { id: hold.id } });
      assert.equal(after.status, 'RELEASED', '状态要能与「自己打够了」「到期了」分得开 —— 三件事事后追责不同');
      assert.equal(after.releasedBy, 'op@e2e');
      assert.equal(after.releaseReason, '玩家申诉已核实');

      // 并发/重复解除:第二次要拒,不是静默成功
      await assert.rejects(
        releaseHold({ tenantId: t.id, holdId: hold.id, operatorLabel: 'op2', reason: '再来一次' }),
        (e: unknown) => e instanceof PromoHoldError,
        '重复解除静默成功了 —— 那会把第一次的操作人/原因覆盖掉',
      );
      const after2 = await prisma.promoWithdrawalHold.findFirstOrThrow({ where: { id: hold.id } });
      assert.equal(after2.releasedBy, 'op@e2e', '第一次的留痕被第二次覆盖了');
      ok('⑥ 运营解除:原因必填 · 解除即放行 · 重复解除拒绝且不覆盖留痕');
    }

    // ── ⑦ 清理任务:落终态但**不改变放不放行**;三种终态各归各的 ──────────
    {
      const { t, u, c } = await mkTenant('sweep');
      await mkRule(t.id, c.id, {
        review: { days: DEFAULT_REVIEW_DAYS }, wagering: { basis: 'BONUS', multiplier: 1 }, timeLock: { hours: 1 },
      });
      await fire(t.id, u.id, 'o-1');
      // 打够码 + 时间锁到点 + 稽核到期
      await bet(t.id, u.id, 10_000n);
      await prisma.promoWithdrawalHold.updateMany({
        where: { tenantId: t.id, kind: 'timeLock' }, data: { opensAt: new Date(Date.now() - 60_000) },
      });
      await prisma.promoWithdrawalHold.updateMany({
        where: { tenantId: t.id, kind: 'review' }, data: { expiresAt: new Date(Date.now() - 60_000) },
      });

      const before = await withdrawBlockedBy(t, u.id);
      const res = await sweepHolds();
      const after = await withdrawBlockedBy(t, u.id);
      assert.equal(before, after, '清理任务改变了放不放行 —— 它只该影响界面干不干净(停摆不影响资金判定)');
      assert.equal(after, null, '三条都满足了却还挡');
      assert.equal(res.truncated, false, '这点数据量不该触顶(触顶时调度器要标黄)');

      const rows = await listHoldsForUser(t.id, u.id);
      const byKind = Object.fromEntries(rows.map((r) => [r.kind, r.status]));
      assert.equal(byKind.wagering, 'CLEARED', '打码打够了 = 自己满足的');
      assert.equal(byKind.timeLock, 'CLEARED', '时间锁到点 = 自己满足的');
      assert.equal(byKind.review, 'EXPIRED', '稽核到期 = 到期的,**不能与「自己满足」合并**');
      ok('⑦ 清理任务:落三种终态 · 不改变放不放行 · 不与解除混为一谈');
    }

    // ── ⑦′ **接线**:走真正的建单入口,而不是直接调那道闸 ────────────────────
    //
    // 上面几条调的都是 `assertWithdrawalLimits` —— 那证明的是**判定对**。
    // 而提现是经 `requestWithdrawal` 建单的,那道闸在它里面是**有条件的**:
    //
    //     if (args.tenant) { …advisory lock…; await assertWithdrawalLimits(…) }
    //
    // 不传 `tenant` 的调用方会静默跳过**全部**限额(日额度、每笔上限、密码重置冷静期,
    // 以及这一批加的出款条件)。今天生产只有一个建单入口(`api/wallet/withdraw`),
    // 它传了;而「判定对」与「判定真的接在建单那条路上」是两件事(纪律 ②⁗)。
    // 这一条把它们分开钉住。
    {
      const { t, u, c } = await mkTenant('wire');
      await mkRule(t.id, c.id, { wagering: { basis: 'BONUS', multiplier: 3 } }, '接线用活动');
      await fire(t.id, u.id, 'o-1');

      // 先给他一点真钱余额,否则会先被余额不足挡下 —— 那样这条用例证明不了任何事
      // (纪律 ②⁶:走到了那一行,不等于这个初始状态能显出差异)。
      await creditForTest(t.id, u.id, 100_000n);

      let msg: string | null = null;
      try {
        await requestWithdrawal({
          tenantId: t.id, userId: u.id, usdAmount: 1_000n,
          payoutCurrency: 'USDT', payoutAmount: '10', rate: 1,
          network: 'ARBITRUM', toAddress: '0x' + 'a'.repeat(40),
          payoutTokenContract: '0x' + 'b'.repeat(40), payoutTokenDecimals: 6,
          tenant: t,
        });
      } catch (e) {
        msg = e instanceof Error ? e.message : String(e);
      }
      assert.ok(msg, '**经建单入口提现没有被挡住** —— 闸的判定对,但它没接在这条路上');
      assert.match(msg!, /接线用活动/, '拒绝话术要说清是哪条活动');
      assert.equal(
        await prisma.transaction.count({ where: { tenantId: t.id, userId: u.id, type: 'WITHDRAWAL' } }), 0,
        '被挡下却还是建出了提现单 —— 钱已经冻住了,而玩家看到的是「申请已提交」',
      );
      ok('⑦′ 接线:经 `requestWithdrawal` 建单同样被挡,且不留下半张单子');
    }

    // ── ⑧ 跨租户:**能被别人指名道姓的那个东西**是 holdId,不是 userId ──────────
    //
    // ⚠️ 写这条时第一版是「A 租户建义务、看 B 租户的玩家会不会被挡」—— 拆掉
    // `openHoldsOf` 的 `tenantId` 之后**它照样绿**:userId 是全局唯一的 cuid,
    // 按 userId 查本来就不可能串到另一个租户的人身上。那条用例**结构上就看不见**
    // 这个差异(纪律 ②⁶:走到了那一行,不等于这个初始状态能让它显出差异)。
    //
    // 真正会被跨租户触到的是**解除**:holdId 是运营界面上传进来的参数,
    // B 租户的运营拿到 A 租户的 holdId 就能把 A 的义务解掉 —— 那是直接把钱放出去。
    // 按 userId 查那一路的租户条件由 `tenantScopeGuard` 静态扫描守着(它看得见,这里看不见)。
    {
      const a = await mkTenant('iso-a');
      const b = await mkTenant('iso-b');
      await mkRule(a.t.id, a.c.id, { wagering: { basis: 'BONUS', multiplier: 9 } });
      await fire(a.t.id, a.u.id, 'o-1');
      const aHold = await prisma.promoWithdrawalHold.findFirstOrThrow({ where: { tenantId: a.t.id } });
      assert.ok(await withdrawBlockedBy(a.t, a.u.id), '前置:A 租户玩家确实背着一条挡人的义务');

      // B 租户的运营拿着 A 的 holdId 来解除 —— 必须拒绝
      await assert.rejects(
        releaseHold({ tenantId: b.t.id, holdId: aHold.id, operatorLabel: 'b-op', reason: '越权试探' }),
        (e: unknown) => e instanceof PromoHoldError,
        'B 租户解掉了 A 租户的出款条件 —— 这是直接把别人家的钱放出去',
      );
      const untouched = await prisma.promoWithdrawalHold.findFirstOrThrow({ where: { id: aHold.id } });
      assert.equal(untouched.status, 'OPEN', 'A 的义务被改动了');
      assert.equal(untouched.releasedBy, null, 'A 的义务留痕被别的租户写进去了');
      assert.ok(await withdrawBlockedBy(a.t, a.u.id), 'A 租户玩家现在提得出来了 —— 越权解除生效了');

      // 列表同理:B 看不到 A 的义务
      assert.equal((await listHoldsForUser(b.t.id, a.u.id)).length, 0,
        'B 租户按 A 的玩家 id 读出了 A 的义务明细');
      ok('⑧ 跨租户:别的租户解不掉、也读不到本租户的出款条件');
    }

    console.log(`\n✅ 出款条件 E2E 通过(${passed} 组)`);
  } finally {
    for (const id of created) {
      try { await cleanup(id); } catch { /* 收尾挂在「跑完」上而不是「跑绿」上 */ }
    }
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
