// 活动总量闸 E2E(积木台批 3:每日发放上限 / 总人数 / 总笔数)。betting_test 专用。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-promo-caps.ts
//
// 单测(`test/promoCapSpec.test.ts`)喂的是手捏的事实,证明的是**判定**对。
// 这个脚本证明的是另外三件只有真库才看得见的事(纪律 ②⁗):
//   ① 判定真的接在四条发放路径上 —— 纯层写对、接线没接,故障形态一模一样(钱照发);
//   ② 三个数是**在锁内**按 `RewardGrant` 聚合出来的 —— 并发下不会各读一份旧快照双发;
//   ③ 计数只认 `RewardGrant`:免打码现金档也要被拦住(拿 `BonusGrant` 数的话,
//      纯现金活动的上限永远撞不到,而那正是最该设上限的一类)。
//
// **失效方向两边都要钉**:
//   · 漏拦 = 运营说好的封顶被击穿,而账目全对、零报错;
//   · 错拦 = 总人数满了之后连**已参与的老玩家**也领不到,而三个数看起来都没满
//     (这一条是本批最容易写错的,单独一组)。

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { contentHashOf } from '../src/lib/promoRules';
import { runExecutorForEvent, emptyExecSummary } from '../src/lib/promoExecutor';
import { _clearPromoRuleCacheForTest } from '../src/lib/promoRuleCache';
import { grantByRuleInvocation } from '../src/lib/promoInvocationExecutor';
import { assertCapsInTx, PromoCapError, listPromoCapStatus } from '../src/lib/promoCaps';
import { capsFromLimits } from '../src/lib/promoCapSpec';
import { listPlayerPromotions } from '../src/lib/promoPlayer';
import type { DispatchEvent } from '../src/lib/promoDispatch';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const created: string[] = [];

/** 固定金额 $50 的充值奖励 —— 金额恒定,才能把「发了几笔」换算成「发了多少钱」。 */
function buildSpec(limits: Record<string, unknown>, cash = false) {
  return {
    // 现金档在事件触发下被 DSL 禁(免打码现金 + 玩家可控触发 = 可刷穿),
    // 所以它只能挂在运营手动那条路上 —— 顺带把第四条发放路径也验了。
    trigger: cash ? { kind: 'invocation' } : { kind: 'event', event: 'deposit.credited' },
    window: { startsAt: null, endsAt: null },
    conditions: [],
    actions: [cash
      ? { type: 'creditCash', amount: { kind: 'fixed', amountCents: '5000' }, params: {} }
      : {
        type: 'grantLockedBonus',
        amount: { kind: 'fixed', amountCents: '5000' },
        params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 1, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
      }],
    limits,
    budgetRef: { kind: 'rule', mode: 'strict' },
  };
}

async function mkTenant(tag: string) {
  const t = await prisma.tenant.create({
    data: { slug: `cap-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, name: 'Caps', config: {} },
  });
  created.push(t.id);
  return t;
}

async function mkUser(tenantId: string, tag: string) {
  return prisma.user.create({
    data: { tenantId, username: `cap-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, passwordHash: 'x'.repeat(60) },
  });
}

async function mkRule(tenantId: string, limits: Record<string, unknown>, opts: { cash?: boolean } = {}) {
  const spec = buildSpec(limits, opts.cash);
  const rule = await prisma.promoRule.create({
    data: {
      // 列必须与内容自洽 —— 两者一分叉,执行器那道「spec 与列自洽」的闸会直接拒。
      tenantId, spec: spec as object, triggerKind: opts.cash ? 'INVOCATION' : 'EVENT', version: 1,
      contentHash: contentHashOf(spec), source: 'OPERATOR', status: 'ACTIVE', priority: 100,
      minEventVersion: 2, displayName: '带总量上限的活动', visible: false,
    },
  });
  // 预算显式无限额 —— 这个脚本要证明的是**总量闸**在拦,不能让预算闸混进来。
  await prisma.rewardBudget.upsert({
    where: { tenantId_scopeKey_currency: { tenantId, scopeKey: `promo:${rule.id}`, currency: 'USD' } },
    create: { tenantId, scopeKey: `promo:${rule.id}`, currency: 'USD', budgetCents: null, grantedCents: 0n },
    update: { budgetCents: null },
  });
  _clearPromoRuleCacheForTest();
  return rule;
}

const evOf = (tenantId: string, userId: string, orderId: string): DispatchEvent => ({
  id: `ev-${orderId}`, tenantId, userId, type: 'deposit.credited', version: 2,
  payload: { orderId, usdCents: '20000', depositIndex: 1, method: 'fiat' },
  occurredAt: new Date(),
});

async function fire(tenantId: string, userId: string, orderId: string) {
  const s = emptyExecSummary();
  await runExecutorForEvent(evOf(tenantId, userId, orderId), s);
  return s;
}

const grantsOf = (tenantId: string, ruleId: string) =>
  prisma.rewardGrant.count({ where: { tenantId, ruleId } });

async function cleanup(tenantId: string) {
  await prisma.promoWithdrawalHold.deleteMany({ where: { tenantId } });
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

async function main() {
  // 库名闸在模块顶层(`assertTestDb()`,共享实现 + `dbScriptScopes.ts` 登记表 + `test/testDbGate.test.ts`)。
  // 2026-09-12 汇流:远端那条线在这里手写过同一道闸,两套并存已收敛成上面那一处。
  try {
    // ── ① 总笔数:到数即停 ───────────────────────────────────────────────
    {
      const t = await mkTenant('grants');
      const u = await mkUser(t.id, 'u');
      // 限领放到 5 次,免得 perUser 先把它挡住 —— 要验的是总笔数这道闸。
      const rule = await mkRule(t.id, { perUser: { max: 5 }, total: { grants: 2 } });
      await fire(t.id, u.id, 'o1');
      await fire(t.id, u.id, 'o2');
      assert.equal(await grantsOf(t.id, rule.id), 2, '前置:头两笔该发出来');
      const s3 = await fire(t.id, u.id, 'o3');
      assert.equal(await grantsOf(t.id, rule.id), 2, '总笔数满了还在发 —— 运营配的上限被击穿');
      assert.equal(s3.rejected, 1, '被闸拦下要计进 rejected,否则这件事没有任何信号');
      ok('① 总笔数:到数即停,且拦下有计数');
    }

    // ── ② 总人数:满了只挡新人,老玩家继续领 ──────────────────────────────
    {
      const t = await mkTenant('users');
      const a = await mkUser(t.id, 'a');
      const b = await mkUser(t.id, 'b');
      const c = await mkUser(t.id, 'c');
      const rule = await mkRule(t.id, { perUser: { max: 3 }, total: { users: 2 } });
      await fire(t.id, a.id, 'o1');
      await fire(t.id, b.id, 'o2');
      assert.equal(await grantsOf(t.id, rule.id), 2, '前置:两个人各拿到一笔');

      // 第三个人:名额满了 → 拦
      await fire(t.id, c.id, 'o3');
      assert.equal(await prisma.rewardGrant.count({ where: { tenantId: t.id, ruleId: rule.id, userId: c.id } }), 0,
        '名额已满还放新玩家进来 —— 总人数上限形同虚设');

      // **老玩家的第二笔必须照发** —— 这一条是本批最容易写反的:
      // 漏掉「已参与过」判断的话,一条「限 2 人、每人 3 次」的活动在第 2 个人领完
      // 第一次之后就对所有人停发,而三个数看起来都还没满。
      await fire(t.id, a.id, 'o4');
      assert.equal(await prisma.rewardGrant.count({ where: { tenantId: t.id, ruleId: rule.id, userId: a.id } }), 2,
        '已参与的老玩家被总人数闸挡住了 —— 他的限领次数从此形同虚设');
      ok('② 总人数:满了只挡新玩家,老玩家按限领继续领');
    }

    // ── ③ 每日上限:strict 比较式 + 只认 RewardGrant(现金档也拦得住)────────
    {
      const t = await mkTenant('daily');
      const u = await mkUser(t.id, 'u');
      // 免打码现金档:它**不写真的 BonusGrant**,拿 BonusGrant 数的实现会在这里放行。
      const rule = await mkRule(t.id, { perUser: { max: 9 }, dailyCapCents: '12000' }, { cash: true });
      await grantByRuleInvocation(t.id, rule.id, u.username, 'r1');
      await grantByRuleInvocation(t.id, rule.id, u.username, 'r2');
      assert.equal(await grantsOf(t.id, rule.id), 2, '前置:$50 × 2 = $100,还没到 $120');
      // 第三笔要发 $50,已发 $100 → 100+50 > 120,strict 口径必须拦。
      // 写成「已发 >= 上限」的话这一笔会照发,封顶被击穿 $30。
      await assert.rejects(
        grantByRuleInvocation(t.id, rule.id, u.username, 'r3'),
        (e: unknown) => e instanceof Error && /上限|今天/.test(e.message),
        '每日上限没拦住第三笔 —— 或者拒绝话术没说清是哪一档',
      );
      assert.equal(await grantsOf(t.id, rule.id), 2, '每日上限被击穿');
      ok('③ 每日上限:strict 比较式,且免打码现金档一样拦得住(计数只认 RewardGrant)');
    }

    // ── ④ 锁内复检:直调 `assertCapsInTx` 两次 ───────────────────────────
    // **不能只靠上面那几组**:执行器自己的幂等短路会先挡住重投(纪律 ②‴ ——
    // 守卫要红,得有一条用例真的走到它)。这里绕开执行器直调,证明闸自己会拦。
    {
      const t = await mkTenant('lock');
      const u = await mkUser(t.id, 'u');
      const rule = await mkRule(t.id, { perUser: { max: 9 }, total: { grants: 1 } });
      await fire(t.id, u.id, 'o1');
      assert.equal(await grantsOf(t.id, rule.id), 1, '前置:第一笔发出来了');
      const caps = capsFromLimits({ total: { grants: 1 } });
      await assert.rejects(
        prisma.$transaction((tx) => assertCapsInTx(tx, {
          tenantId: t.id, ruleId: rule.id, userId: u.id, caps, offsetMin: 480, amountCents: 5_000n,
        })),
        (e: unknown) => e instanceof PromoCapError && e.which === 'total-grants',
        '闸自己不拦 —— 上面那几组绿只是因为执行器的幂等先短路了',
      );
      ok('④ 锁内复检:直调这道闸也会拦(不靠执行器的幂等短路)');
    }

    // ── ⑤ 并发:两笔同时进来,不许各读一份旧快照都放行 ────────────────────
    {
      const t = await mkTenant('race');
      const u1 = await mkUser(t.id, 'r1');
      const u2 = await mkUser(t.id, 'r2');
      const u3 = await mkUser(t.id, 'r3');
      const rule = await mkRule(t.id, { perUser: { max: 5 }, total: { grants: 2 } });
      // 三个不同玩家的三笔充值同时进来:per-user 锁与 per-order 锁都不互斥,
      // 只有规则级那把锁能把它们串起来。没有那把锁的形态是发出 3 笔而上限是 2,
      // 账本、幂等表、预算全部自洽,零信号。
      await Promise.all([
        fire(t.id, u1.id, 'c1').catch(() => {}),
        fire(t.id, u2.id, 'c2').catch(() => {}),
        fire(t.id, u3.id, 'c3').catch(() => {}),
      ]);
      assert.equal(await grantsOf(t.id, rule.id), 2, '并发下总笔数被击穿 —— 规则级的锁没起作用');
      ok('⑤ 并发:三笔同时抢 2 个名额,发出去的恰好是 2');
    }

    // ── ⑥ 没配闸的活动一个字节都不受影响 ─────────────────────────────────
    {
      const t = await mkTenant('none');
      const u = await mkUser(t.id, 'u');
      const rule = await mkRule(t.id, { perUser: { max: 9 } });
      await fire(t.id, u.id, 'o1');
      await fire(t.id, u.id, 'o2');
      await fire(t.id, u.id, 'o3');
      assert.equal(await grantsOf(t.id, rule.id), 3, '没配总量闸的活动被新加的闸拦住了 —— 这是一次静默的行为变更');
      ok('⑥ 没配闸的活动行为不变(本批不许改动存量活动的发钱行为)');
    }

    // ── ⑦ 后台列表看得见「已满」 ──────────────────────────────────────────
    // 不做这一半的后果是静默:活动状态写着「生效中」,而它一分钱也不再发
    // (与「预算未配 = 一分不发而列表看不出来」同型,那一次是生产事故)。
    {
      const t = await mkTenant('status');
      const u = await mkUser(t.id, 'u');
      const rule = await mkRule(t.id, { perUser: { max: 5 }, total: { grants: 1 } });
      const before = await listPromoCapStatus(t.id, [{ id: rule.id, spec: rule.spec }], 480);
      assert.equal(before[0]?.full, false, '一笔都没发就说「已满」');
      await fire(t.id, u.id, 'o1');
      const after = await listPromoCapStatus(t.id, [{ id: rule.id, spec: rule.spec }], 480);
      assert.equal(after[0]?.full, true, '满了而列表说没满 —— 活动看起来在跑、实际一分不发');
      assert.match(String(after[0]?.text), /不会自动恢复/, '没告诉运营这一档不会自己恢复');
      // 没配闸的活动不该出现在这张表里(否则列表上每条活动都多三次聚合查询)。
      const other = await mkRule(t.id, { perUser: { max: 1 } });
      const rows = await listPromoCapStatus(t.id, [{ id: other.id, spec: other.spec }], 480);
      assert.equal(rows.length, 0, '没配闸的活动也在跑聚合 —— 列表会随活动数线性变慢');
      ok('⑦ 后台列表:满了看得见,没配闸的不多跑查询');
    }

    // ── ⑧ 玩家页:老玩家不许被误标「名额已满」 ───────────────────────────
    // 这一条**只能在真库跑**:源码守卫看得见「玩家页调了取数」,看不见
    // 「取数时用的是这个玩家自己的视角还是新玩家的视角」(纪律 ②ˣ)。
    // 写错的形态是老玩家打开活动页看到「名额已满」灰卡,而他明明还能领 —— 他会去找客服。
    {
      const t = await mkTenant('player');
      const a = await mkUser(t.id, 'pa');
      const b = await mkUser(t.id, 'pb');
      const rule = await mkRule(t.id, { perUser: { max: 3 }, total: { users: 1 } });
      await prisma.promoRule.update({ where: { id: rule.id }, data: { visible: true } });
      _clearPromoRuleCacheForTest();
      await fire(t.id, a.id, 'p1');   // a 成为唯一的参与者,名额就此满了

      const forA = await listPlayerPromotions(t.id, a.id);
      const cardA = forA.find((p) => p.id === rule.id);
      assert.ok(cardA, '前置:活动要出现在玩家页上');
      assert.notEqual(cardA!.state, 'full',
        '已参与的老玩家被标成「名额已满」—— 他还能领两次,而页面告诉他参加不了');

      const forB = await listPlayerPromotions(t.id, b.id);
      const cardB = forB.find((p) => p.id === rule.id);
      assert.equal(cardB?.state, 'full', '新玩家没被标「名额已满」—— 他充完一分拿不到,而卡片写着「去充值」');
      assert.match(String(cardB?.stateNote), /人数已满|名额/, '没告诉玩家为什么参加不了');
      assert.doesNotMatch(String(cardB?.stateNote), /\d/, '玩家文案里出现了平台的内部额度');
      const guest = (await listPlayerPromotions(t.id, null)).find((p) => p.id === rule.id);
      assert.equal(guest?.state, 'full');
      assert.match(guest?.stateNote ?? '', /登录后查看已有资格/);
      ok('⑧ 玩家页:新玩家标「名额已满」,老玩家照常可领');
    }

    console.log(`\n✅ 活动总量闸 E2E 通过(${passed} 组)`);
  } finally {
    for (const id of created) {
      try { await cleanup(id); } catch { /* 收尾挂在「跑完」上而不是「跑绿」上 */ }
    }
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
