// L1 发放执行器 E2E(betting_test 专用)。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-rewards.ts
//
// 断言 ADR-21 的三条硬约束在代码里真的成立(不是纸面):
//   ① 幂等闸用 skipDuplicates,重复 key **不毒化事务** —— 短路后同事务仍能继续做事
//   ② 单事务多笔发放,其中一笔重复不连坐回滚其余(返佣链的部分重放能续发)
//   ③ 护栏分档:发放/计提落 key;领取不落 key、可合法重复
// 外加:预算 strict 拒发、none 审计标注、账本借贷相抵。
//
// T7 会在此基础上扩展逐子系统等价与并发用例。

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal, getUserBalance } from '../src/lib/ledger';
import { creditCash, grantLockedBonus, accrueClaimable, claimClaimable, postClaimPayout, keys, RewardBudgetError } from '../src/lib/rewards';
import { listRewardBudgets, setRewardBudget } from '../src/lib/rewardBudgetAdmin';
import { confirmCryptoDeposit } from '../src/lib/deposits';
import { cgBet, cgWin } from '../src/integrations/cryptogame/wallet';
import { cgCode, CRYPTOGAME_PROVIDER } from '../src/lib/providerGames';
import { snapshotIntegrationRow, restoreIntegrationRow, configureIntegration } from './providerIntegrationFixture';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const CUR = 'USD';
let passed = 0;
const ok = (name: string) => { passed++; console.log(`  ✓ ${name}`); };

async function ledgerBalanced(tenantId: string) {
  const rows = await prisma.posting.findMany({ where: { journalEntry: { tenantId } }, select: { amount: true } });
  const sum = rows.reduce((s, r) => s + r.amount, 0n);
  assert.equal(sum, 0n, `全局 postings 和应为 0,实为 ${sum}`);
}

/**
 * cryptogame 的接入行凭据(夹具值,不是真凭据)。
 * `#164` 那段走 `cgBet` / `cgWin`,而它们要过**供应商级开局闸**(`isGameAvailable` →
 * `providerEnabled`)—— 那道闸是 fail-closed 的:接入行不存在且环境变量也没有 = 「未配置」= 拒。
 * 本段是**服务层直调**,不经网络,所以 `apiBase` 只是必填项的占位,永远不会被打到。
 */
const CG_VALUES = {
  operatorId: 'op_e2e_rewards',
  secretKey: 'rewards-e2e-secret',
  apiBase: 'http://127.0.0.1:9/e2e-placeholder-never-called',
  currency: 'USD',
};

async function main() {
  // ── 供应商接入行:进门拍快照,`finally` 原样放回 ────────────────────────────
  // 这一行是**平台级单例**(全库一行、没有 tenantId),所以本脚本「自建租户、跑完删掉」
  // 那套躲不开它 —— 见 `providerIntegrationFixture.ts` 头部。
  //
  // ⚠️ 不配它的后果不是「这一段红」,而是**只在 CI 上红**:开发机的 `.env` 里有
  // `CRYPTOGAME_*`,接入面第一次读会从 env 自愈导入一行、闸于是开着;CI 没有 .env、
  // workflow 也不传这三个变量,同一份代码判成「未配置」→ `cgBet` 抛 `game_not_shelved`。
  // 2026-09-10 实撞:发布流水线的测试闸红在这里,db 与 deploy 两个 job 被 `needs` 挡住,
  // 生产停在九天前的提交上。**判据:E2E 要用的外部前置,自己写进去,别靠本机恰好有。**
  const cgBefore = await snapshotIntegrationRow(CRYPTOGAME_PROVIDER);
  try {
    await configureIntegration(CRYPTOGAME_PROVIDER, { values: CG_VALUES, enabled: true }, 'e2e-rewards');
    await run();
  } finally {
    await restoreIntegrationRow(CRYPTOGAME_PROVIDER, cgBefore);
  }
}

async function run() {
  const tenant = await prisma.tenant.create({ data: { slug: `rw-e2e-${Date.now()}`, name: 'Rewards E2E' } });
  const tid = tenant.id;
  const mk = (n: string) => prisma.user.create({ data: { tenantId: tid, username: `${n}-${Date.now()}`, passwordHash: 'x'.repeat(60) } });
  const u1 = await mk('u1');
  const u2 = await mk('u2');

  try {
    // ── ① 幂等闸:重复 key 短路,且**事务未被毒化** ──────────────────────
    const key1 = keys.checkin(u1.id, '2026-07-19');
    const first = await prisma.$transaction((tx) =>
      creditCash.grant(tx, {
        tenantId: tid, userId: u1.id, amountCents: 500n, reason: 'checkin',
        idempotencyKey: key1, budgetRef: { kind: 'none', reason: 'test' }, sourceType: 'checkin',
      }));
    assert.equal(first.granted, true);
    ok('首次发放成功');

    // 同一事务里:先撞重复 key,再做另一件事 —— 若用 create()+catch,此处事务已 abort,
    // 后续语句必然报 "current transaction is aborted"。这是 ADR-21 第 1 条的核心断言。
    const combo = await prisma.$transaction(async (tx) => {
      const dup = await creditCash.grant(tx, {
        tenantId: tid, userId: u1.id, amountCents: 500n, reason: 'checkin',
        idempotencyKey: key1, budgetRef: { kind: 'none', reason: 'test' }, sourceType: 'checkin',
      });
      // 关键:短路之后事务必须仍然可用
      const stillWorks = await tx.rewardGrant.count({ where: { tenantId: tid } });
      const another = await creditCash.grant(tx, {
        tenantId: tid, userId: u1.id, amountCents: 700n, reason: 'checkin',
        idempotencyKey: keys.checkin(u1.id, '2026-07-20'), budgetRef: { kind: 'none', reason: 'test' }, sourceType: 'checkin',
      });
      return { dup, stillWorks, another };
    });
    assert.equal(combo.dup.granted, false, '重复 key 应短路');
    assert.equal(combo.stillWorks, 1, '短路后同事务仍可查询(事务未被毒化)');
    assert.equal(combo.another.granted, true, '短路后同事务仍可发下一笔');
    ok('重复 key 短路且不毒化事务(ADR-21 ①)');

    // 余额:只入账两笔(500 + 700),重复的那次没入账
    assert.equal(await getUserBalance(u1.id, tid, CUR), 1_200n);
    ok('重复发放未入账(幂等生效)');

    // ── ② 单事务多笔:一笔重复不连坐 ────────────────────────────────────
    // 夹具键 2026-09-17 由逐局返佣键(`keys.referral`,已无发放方)换成按天佣金键:
    // 同一事务里前一笔(已结过的那天)撞键短路,后一笔(另一天)照常入账。
    const dayA = '2026-07-20';
    const dayB = '2026-07-21';
    await prisma.$transaction((tx) =>
      accrueClaimable(tx, {
        tenantId: tid, userId: u2.id, amountCents: 100n, reason: 'referral_commission', account: 'REFERRAL',
        idempotencyKey: keys.referralDaily(u2.id, dayA, CUR), budgetRef: { kind: 'none', reason: 'test' }, sourceType: 'referral',
      }));
    const chain = await prisma.$transaction(async (tx) => {
      const first = await accrueClaimable(tx, { // 已存在 → 短路
        tenantId: tid, userId: u2.id, amountCents: 100n, reason: 'referral_commission', account: 'REFERRAL',
        idempotencyKey: keys.referralDaily(u2.id, dayA, CUR), budgetRef: { kind: 'none', reason: 'test' }, sourceType: 'referral',
      });
      const second = await accrueClaimable(tx, { // 新的 → 应成功
        tenantId: tid, userId: u2.id, amountCents: 50n, reason: 'referral_commission', account: 'REFERRAL',
        idempotencyKey: keys.referralDaily(u2.id, dayB, CUR), budgetRef: { kind: 'none', reason: 'test' }, sourceType: 'referral',
      });
      return { first, second };
    });
    assert.equal(chain.first.granted, false);
    assert.equal(chain.second.granted, true, '前一笔重复不应连坐后一笔(部分重放可续发)');
    ok('单事务多笔:重复不连坐(ADR-21 ②)');

    // ── ③ 领取类:不落 key、可合法重复 ──────────────────────────────────
    const before = await prisma.rewardGrant.count({ where: { tenantId: tid } });
    await prisma.$transaction((tx) => claimClaimable(tx, {
      tenantId: tid, userId: u2.id, account: 'REFERRAL', amountCents: 100n, reason: 'referral_claim',
    }));
    await prisma.$transaction((tx) => claimClaimable(tx, {
      tenantId: tid, userId: u2.id, account: 'REFERRAL', amountCents: 50n, reason: 'referral_claim',
    }));
    assert.equal(await prisma.rewardGrant.count({ where: { tenantId: tid } }), before, '领取不得落 RewardGrant');
    assert.equal(await getUserBalance(u2.id, tid, CUR), 150n, '两次领取都应到账');
    ok('领取类 lock 幂等、不落 key、可合法重复(ADR-21 ③)');

    // ── 预算:strict 超额拒发 ───────────────────────────────────────────
    await prisma.rewardBudget.create({
      data: { tenantId: tid, scopeKey: 'mech:checkin', currency: CUR, budgetCents: 1_000n, grantedCents: 0n },
    });
    const within = await prisma.$transaction((tx) => creditCash.grant(tx, {
      tenantId: tid, userId: u1.id, amountCents: 600n, reason: 'checkin',
      idempotencyKey: `budget-ok-${Date.now()}`, budgetRef: { kind: 'scope', scopeKey: 'mech:checkin', mode: 'strict' }, sourceType: 'checkin',
    }));
    assert.equal(within.granted, true);
    await assert.rejects(
      prisma.$transaction((tx) => creditCash.grant(tx, {
        tenantId: tid, userId: u1.id, amountCents: 600n, reason: 'checkin',
        idempotencyKey: `budget-over-${Date.now()}`, budgetRef: { kind: 'scope', scopeKey: 'mech:checkin', mode: 'strict' }, sourceType: 'checkin',
      })),
      RewardBudgetError, '超预算应拒发',
    );
    const bud = await prisma.rewardBudget.findFirstOrThrow({ where: { tenantId: tid, scopeKey: 'mech:checkin' } });
    assert.equal(bud.grantedCents, 600n, '被拒的那笔不得计入已发额度');
    ok('预算 strict:超额拒发且不计入');

    // 拒发的那笔连 RewardGrant 行都不该留下(整事务回滚)
    assert.equal(await prisma.rewardGrant.count({ where: { tenantId: tid, idempotencyKey: { startsWith: 'budget-over-' } } }), 0);
    ok('拒发时幂等行随事务回滚(不占键位)');

    // ── 审计标注:budgetKind ────────────────────────────────────────────
    const noneGrant = await prisma.rewardGrant.findFirstOrThrow({ where: { tenantId: tid, idempotencyKey: key1 } });
    assert.equal(noneGrant.budgetKind, 'none');
    assert.equal(noneGrant.budgetKey, 'test', '未配预算须留审计标注');
    ok('未配预算=无限额+审计标注');

    // ── 锁定奖金 + 无 key 变体 ──────────────────────────────────────────
    const lb = await prisma.$transaction((tx) => grantLockedBonus(tx, {
      tenantId: tid, userId: u1.id, amountCents: 2_000n, reason: 'bonus_grant',
      idempotencyKey: keys.manual('camp-x', u1.id, 'op1'), budgetRef: { kind: 'none', reason: 'test' },
      sourceType: 'manual', wageringRequiredCents: 6_000n, expiryDays: 7,
    }));
    assert.equal(lb.granted, true);
    assert.ok(lb.bonusGrantId, '须写 BonusGrant 生命周期锚点');
    const bg = await prisma.bonusGrant.findUniqueOrThrow({ where: { id: lb.bonusGrantId! } });
    assert.equal(bg.wageringRequiredCents, 6_000n);
    ok('grantLockedBonus:入 BONUS 账户 + 写 BonusGrant 锚点');

    await prisma.$transaction((tx) => postClaimPayout(tx, {
      tenantId: tid, userId: u2.id, amountCents: 30n, reason: 'rebate_claim', claimAnchor: `rebate:${tid}:${u2.id}:2026-07-19`,
    }));
    ok('postClaimPayout:无 key 变体(上游持锁)');

    // ── 发钱必留痕 ──────────────────────────────────────────────────────
    const evs = await prisma.analyticsEvent.count({ where: { tenantId: tid, type: 'reward.granted' } });
    const grants = await prisma.rewardGrant.count({ where: { tenantId: tid } });
    assert.equal(evs, grants, `每笔发放都应有 reward.granted 事件(${evs} vs ${grants})`);
    // 领域事件并存:锁定奖金另发 bonus.granted(带 campaignId),保证 T4 改调后事件流等价
    assert.equal(await prisma.analyticsEvent.count({ where: { tenantId: tid, type: 'bonus.granted' } }), 1,
      'grantLockedBonus 须同时发领域事件 bonus.granted');
    ok('发钱必留痕:统一事件 = 发放数,且领域事件并存');

    // ── 跨租户隔离(回归:checkBudget 曾漏 tenantId → 串读别租户预算行)──────
    const t2 = await prisma.tenant.create({ data: { slug: `rw-e2e-b-${Date.now()}`, name: 'Rewards E2E B' } });
    try {
      const ub = await prisma.user.create({ data: { tenantId: t2.id, username: `ub-${Date.now()}`, passwordHash: 'x'.repeat(60) } });
      // B 租户用**同名 scopeKey** 但额度充足;A 租户那条已耗尽(1000/1000 用了 600 + 拒了 600)
      await prisma.rewardBudget.create({
        data: { tenantId: t2.id, scopeKey: 'mech:checkin', currency: CUR, budgetCents: 100_000n, grantedCents: 0n },
      });
      const cross = await prisma.$transaction((tx) => creditCash.grant(tx, {
        tenantId: t2.id, userId: ub.id, amountCents: 900n, reason: 'checkin',
        idempotencyKey: keys.checkin(ub.id, '2026-07-19'),
        budgetRef: { kind: 'scope', scopeKey: 'mech:checkin', mode: 'strict' }, sourceType: 'checkin',
      }));
      assert.equal(cross.granted, true, 'B 租户应按自己的预算判定,不受 A 租户同名 scopeKey 影响');
      const aBud = await prisma.rewardBudget.findFirstOrThrow({ where: { tenantId: tid, scopeKey: 'mech:checkin' } });
      assert.equal(aBud.grantedCents, 600n, 'B 租户的发放不得累加到 A 租户的预算行');
      // 同一 idempotencyKey 在不同租户下互不冲突(复合唯一键)
      ok('跨租户隔离:同名 scopeKey / 同 key 互不干扰');
    } finally {
      await prisma.analyticsEvent.deleteMany({ where: { tenantId: t2.id } });
      await prisma.rewardGrant.deleteMany({ where: { tenantId: t2.id } });
      await prisma.rewardBudget.deleteMany({ where: { tenantId: t2.id } });
      await prisma.posting.deleteMany({ where: { journalEntry: { tenantId: t2.id } } });
      await prisma.journalEntry.deleteMany({ where: { tenantId: t2.id } });
      await prisma.account.deleteMany({ where: { tenantId: t2.id } });
      await prisma.user.deleteMany({ where: { tenantId: t2.id } });
      await prisma.tenant.delete({ where: { id: t2.id } });
    }

    // ── campaign 预算后端(T4 首批唯一使用的路径,此前 0 覆盖)──────────────
    const camp = await prisma.campaign.create({
      data: {
        tenantId: tid, createdBy: 'e2e', name: 'E2E 活动', trigger: 'MANUAL', status: 'ACTIVE',
        bonusAmountCents: 1_000n, wageringMultiplier: 1, expiryDays: 7,
        wageringBasis: 'BONUS', budgetCents: 1_500n,
      },
    });
    const cRef = { kind: 'campaign' as const, campaignId: camp.id, mode: 'strict' as const };
    const c1 = await prisma.$transaction((tx) => grantLockedBonus(tx, {
      tenantId: tid, userId: u1.id, amountCents: 1_000n, reason: 'bonus_grant',
      idempotencyKey: `camp-ok-${Date.now()}`, budgetRef: cRef, sourceType: 'manual',
      campaignId: camp.id, wageringRequiredCents: 1_000n, expiryDays: 7,
    }));
    assert.equal(c1.granted, true);
    assert.equal((await prisma.campaign.findUniqueOrThrow({ where: { id: camp.id } })).grantedCents, 1_000n,
      'campaign 预算须精确累加到 Campaign.grantedCents');
    await assert.rejects(prisma.$transaction((tx) => grantLockedBonus(tx, {
      tenantId: tid, userId: u1.id, amountCents: 1_000n, reason: 'bonus_grant',
      idempotencyKey: `camp-over-${Date.now()}`, budgetRef: cRef, sourceType: 'manual',
      campaignId: camp.id, wageringRequiredCents: 1_000n, expiryDays: 7,
    })), RewardBudgetError, 'campaign 超预算应拒发');
    ok('campaign 后端:grantLockedBonus 精确累加 + 超额拒发');

    // 跨租户 campaignId:必须抛错,且不得写到对方的 grantedCents(本轮 P0 回归)
    const tOther = await prisma.tenant.create({ data: { slug: `rw-e2e-o-${Date.now()}`, name: 'Other' } });
    try {
      const otherCamp = await prisma.campaign.create({
        data: {
          tenantId: tOther.id, createdBy: 'e2e', name: '他租活动', trigger: 'MANUAL', status: 'ACTIVE',
          bonusAmountCents: 1_000n, wageringMultiplier: 1, expiryDays: 7,
          wageringBasis: 'BONUS', budgetCents: 1_000n,
        },
      });
      await assert.rejects(prisma.$transaction((tx) => grantLockedBonus(tx, {
        tenantId: tid, userId: u1.id, amountCents: 5_000n, reason: 'bonus_grant',
        idempotencyKey: `cross-${Date.now()}`,
        budgetRef: { kind: 'campaign', campaignId: otherCamp.id, mode: 'strict' },
        sourceType: 'manual', campaignId: otherCamp.id, wageringRequiredCents: 5_000n, expiryDays: 7,
      })), RewardBudgetError, '用他租的 campaignId 必须被拒(不能 fail-open)');
      assert.equal((await prisma.campaign.findUniqueOrThrow({ where: { id: otherCamp.id } })).grantedCents, 0n,
        '不得把本租户的发放额写进他租活动的 grantedCents');
      ok('跨租户 campaignId:拒发且不污染对方预算计数(P0 回归)');
    } finally {
      await prisma.campaign.deleteMany({ where: { tenantId: tOther.id } });
      await prisma.tenant.delete({ where: { id: tOther.id } });
    }

    // ── 预算失败不得「烧掉」幂等键(#158 回归)────────────────────────────
    // 模拟返佣链最自然的错误写法:catch 掉某一级的预算错误后**继续提交事务**。
    // 若 checkBudget 在幂等闸之后,失败那笔的 RewardGrant 行会随事务提交,
    // 重放时 count===0 短路 → 这笔钱永远发不出且完全静默。
    const burnKey = `burn-${Date.now()}`;
    const burnBudget = await prisma.rewardBudget.create({
      data: { tenantId: tid, scopeKey: 'mech:burn', currency: CUR, budgetCents: 100n, grantedCents: 0n },
    });
    await prisma.$transaction(async (tx) => {
      try {
        await creditCash.grant(tx, { // 超预算 → 抛
          tenantId: tid, userId: u1.id, amountCents: 999n, reason: 'checkin',
          idempotencyKey: burnKey, budgetRef: { kind: 'scope', scopeKey: 'mech:burn', mode: 'strict' }, sourceType: 'checkin',
        });
      } catch { /* 调用方吞掉,继续提交事务 —— 正是危险写法 */ }
      // 事务照常提交(下面这句证明事务仍可用)
      await tx.rewardGrant.count({ where: { tenantId: tid } });
    });
    assert.equal(await prisma.rewardGrant.count({ where: { tenantId: tid, idempotencyKey: burnKey } }), 0,
      '预算失败不得留下幂等行(否则键位被烧、钱永远发不出)');
    // 提额后同一 key 必须还能正常发出
    await prisma.rewardBudget.update({ where: { id: burnBudget.id }, data: { budgetCents: 10_000n } });
    const retry = await prisma.$transaction((tx) => creditCash.grant(tx, {
      tenantId: tid, userId: u1.id, amountCents: 999n, reason: 'checkin',
      idempotencyKey: burnKey, budgetRef: { kind: 'scope', scopeKey: 'mech:burn', mode: 'strict' }, sourceType: 'checkin',
    }));
    assert.equal(retry.granted, true, '提额后同一 key 应能补发(键位未被烧)');
    ok('预算失败不烧幂等键,提额后可补发(#158 回归)');

    // ── 预算拦截的可观测化:告警必须**熬过事务回滚**(T5)──────────────────
    // 这是 rewardBudget.reportBlocked 那段"从事务内用 base client 旁路写入"的验收。
    // 若误写成 tx,事件会随回滚一起消失 —— 而那正是问题本身:运营配的额度在悄悄拦人,
    // 钱没发、后台却什么都看不到。断言两件事同时成立:发放**被回滚**、告警**留下了**。
    const obsKey = `obs-${Date.now()}`;
    await prisma.rewardBudget.create({
      data: { tenantId: tid, scopeKey: 'mech:obs', currency: 'USD', budgetCents: 100n, grantedCents: 0n },
    });
    await assert.rejects(prisma.$transaction((tx) => creditCash.grant(tx, {
      tenantId: tid, userId: u1.id, amountCents: 5_000n, reason: 'checkin',
      idempotencyKey: obsKey, budgetRef: { kind: 'scope', scopeKey: 'mech:obs', mode: 'strict' }, sourceType: 'checkin',
    })), /预算不足/);
    assert.equal(await prisma.rewardGrant.count({ where: { tenantId: tid, idempotencyKey: obsKey } }), 0,
      '发放本身必须被回滚(没有幂等行)');
    // fire-and-forget:不 await(await 会在连接池打满时自锁),故这里有界轮询
    let blocked = 0;
    for (let i = 0; i < 40 && blocked === 0; i++) {
      // 只数本 scope 的:脚本前面那些预算拒绝用例现在也会各发一条(机制本身生效的旁证)
      blocked = await prisma.analyticsEvent.count({
        where: { tenantId: tid, type: 'reward.budget.blocked', payload: { path: ['budgetKey'], equals: 'mech:obs' } },
      });
      if (blocked === 0) await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(blocked, 1, '**告警必须熬过回滚** —— 写成 tx 的话这里会是 0');
    const ev = await prisma.analyticsEvent.findFirstOrThrow({
      where: { tenantId: tid, type: 'reward.budget.blocked', payload: { path: ['budgetKey'], equals: 'mech:obs' } },
    });
    assert.deepEqual(ev.payload, { budgetKind: 'scope', budgetKey: 'mech:obs', amountCents: '5000', currency: 'USD' },
      '告警载荷要能直接定位是哪个机制、被拦了多少');
    ok('预算拦截告警熬过事务回滚(T5 可观测性)');

    // ── T5 配置面:护栏从死代码变成可配 ──────────────────────────────────
    const list1 = await listRewardBudgets(tid);
    // 数字随 rewardScopes.ts 的白名单走。**故意写死**:新增一个机制就该回来看一眼
    // 它是不是真该出现在这个配置面上,而不是被自动放行。
    assert.equal(list1.length, 5, '五个机制**全部**列出,包括一行都没有的 —— 缺行 = 运营以为该机制不存在');
    const vipRow = list1.find((b) => b.scopeKey === 'mech:vip')!;
    assert.equal(vipRow.budgetCents, null, '未配置 = 无限额');
    assert.equal(vipRow.exhausted, false);
    assert.equal(vipRow.mode, 'strict', '强度由代码定义,不是可配项');
    assert.ok(!list1.some((b) => b.scopeKey === 'mech:obs'), '只列注册过的机制(mech:obs 是临时造的,不该出现)');
    ok('T5 预算列表:五机制全列、未配置=无限额、强度只读');

    // 未知机制标识必须拒绝 —— 自由文本会写出永远不被命中的"幽灵预算"
    await assert.rejects(setRewardBudget(tid, 'mech:typo', 100n), /未知的机制标识/);
    await assert.rejects(setRewardBudget(tid, 'mech:vip', -1n), /不能为负/);
    ok('T5 拒绝未知机制标识与负额度');

    // **改额度不得动已发额度**。此前 mech:checkin 已累计发放 600;调高上限后
    // grantedCents 必须原样保留 —— 顺手清零会让敞口静默翻倍(PRD §3.6 同款陷阱)。
    const after = await setRewardBudget(tid, 'mech:checkin', 5_000n);
    assert.equal(after.grantedCents, 600n, '**改额度不得清零已发额度**');
    assert.equal(after.budgetCents, 5_000n);
    assert.equal(after.remainingCents, 4_400n, '剩余 = 上限 − 已发');
    assert.equal(after.exhausted, false);
    ok('T5 设额度:已发额度原样保留,剩余正确');

    // 调到刚好卡住 → 发放应被拦,且列表要能看见"耗尽 + 24h 拦截数"
    await setRewardBudget(tid, 'mech:checkin', 600n);
    await assert.rejects(prisma.$transaction((tx) => creditCash.grant(tx, {
      tenantId: tid, userId: u1.id, amountCents: 100n, reason: 'checkin',
      idempotencyKey: `t5-block-${Date.now()}`,
      budgetRef: { kind: 'scope', scopeKey: 'mech:checkin', mode: 'strict' }, sourceType: 'checkin',
    })), RewardBudgetError);
    let ckRow = list1[0];
    for (let i = 0; i < 40; i++) {
      ckRow = (await listRewardBudgets(tid)).find((b) => b.scopeKey === 'mech:checkin')!;
      if (ckRow.blocked24h > 0) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(ckRow.exhausted, true, '已发 = 上限 → 标记耗尽');
    assert.ok(ckRow.blocked24h > 0, '拦截计数要能看见 —— 这是"护栏在生效还是在误伤"的唯一线上信号');
    assert.ok(ckRow.lastBlockedAt instanceof Date, '带最近一次拦截时间');
    ok('T5 耗尽状态 + 24h 拦截计数可见(可观测性闭环)');

    // 取消上限
    const cleared = await setRewardBudget(tid, 'mech:checkin', null);
    assert.equal(cleared.budgetCents, null);
    assert.equal(cleared.remainingCents, null);
    assert.equal(cleared.exhausted, false, '取消上限后不再是耗尽态');
    assert.equal(cleared.grantedCents, 600n, '取消上限同样不得动已发额度');
    ok('T5 取消上限:回到无限额,已发额度仍保留');

    // ── #163:deposit.credited 与入账同事务 + 重放不双发 ──────────────────
    // emit 挪进事务后要验两件事:①入账成功则事件恰好 1 条(原子);②重放同一确认
    // (webhook at-least-once 常态)不双发 —— FOR UPDATE 输家在 emit 之前就短路返回。
    const dep = await prisma.depositOrder.create({
      data: {
        tenantId: tid, userId: u1.id, method: 'CRYPTO', channel: 'mock-crypto',
        requestedCurrency: 'USDT', requestedAmount: '77', status: 'CREATED',
      },
    });
    const balBefore = await getUserBalance(u1.id, tid, CUR);
    await confirmCryptoDeposit({ orderId: dep.id, txHash: `0xe2e-${Date.now()}`, confirmations: 12 });
    assert.equal(await getUserBalance(u1.id, tid, CUR), balBefore + 7_700n, '入账 $77');
    const evCount = () => prisma.analyticsEvent.count({ where: { tenantId: tid, type: 'deposit.credited' } });
    assert.equal(await evCount(), 1, '入账成功 → deposit.credited 恰好 1 条(同事务)');
    // 重放同一确认(幂等路径):不加钱、不加事件
    await confirmCryptoDeposit({ orderId: dep.id, txHash: `0xe2e-replay`, confirmations: 12 });
    assert.equal(await getUserBalance(u1.id, tid, CUR), balBefore + 7_700n, '重放不得再入账');
    assert.equal(await evCount(), 1, '**重放不得双发事件**(输家在 emit 前短路)');
    ok('#163 deposit.credited:与入账原子,重放不双发');

    // ── #164:无缝钱包两段协议契约(bet.placed / round.settled)─────────────────
    // 契约:每 BET 回调 1 条 bet.placed(锚字段 txRef);每带 roundId 的 WIN 回调
    // 1 条 round.settled(整局口径聚合,订阅者按 roundId 去重);txRef 重放走
    // findOwnTx 短路 → **不双发事件**。
    //
    // 2026-09-04:载体从我方直连的 PP 电子换成 cryptogame —— 那家整家退役,钱包与模拟器
    // 一起删除。**契约本身没变,换的只是跑它的那条路**:两家都在同一事务里发这两条事件,
    // 而这两条事件是返佣/返水订阅者的唯一输入。原样删掉的话,`bet.placed` × N /
    // `round.settled` × 1 / 重放不双发 / 整局口径这四条**全仓再没有第二处跑过**
    // (`e2e-cryptogame` 与 `e2e-elitehubz` 都不断言事件条数)。
    //
    // 与 PP 的两处口径差异(来自 `providerCapabilities.PROVIDER_CAPS`,不是这里编的):
    //   · cryptogame 的 `roundRef` 是**复合键** `{ext}:{roundId}` —— 对方 roundId 只是场次号、跨游戏会撞;
    //   · 聚合按 `gameCode + roundRef` 查,所以夹具必须建出真的目录行与上架行。
    const CG_EXT = 'sanguo';
    const CG_CODE = cgCode(CG_EXT);
    await prisma.providerGame.upsert({
      where: { provider_externalCode: { provider: 'cryptogame', externalCode: CG_EXT } },
      update: { enabled: true, upstreamEnabled: true },
      create: { provider: 'cryptogame', code: CG_CODE, externalCode: CG_EXT, name: '三国争霸', category: 'cryptoindex' },
    });
    await prisma.tenantGame.create({ data: { tenantId: tid, gameCode: CG_CODE, allowed: true, published: true } });
    const cgArgs = { playerId: u1.id, gameCode: CG_EXT, currency: 'USD' };
    const ppEv = (type: string) => prisma.analyticsEvent.count({ where: { tenantId: tid, type } });
    await cgBet({ ...cgArgs, transactionId: 'b1', roundId: 'R1', amount: '1.00' });
    await cgBet({ ...cgArgs, transactionId: 'b2', roundId: 'R1', amount: '1.00' }); // 同局第二笔(bonus-buy 形态)
    assert.equal(await ppEv('bet.placed'), 2, '每 BET 回调 1 条 bet.placed');
    await cgBet({ ...cgArgs, transactionId: 'b1', roundId: 'R1', amount: '1.00' }); // 重放同 txRef
    assert.equal(await ppEv('bet.placed'), 2, '**txRef 重放不双发**(findOwnTx 在 emit 前短路)');

    await cgWin({ ...cgArgs, transactionId: 'w1', referenceTransactionId: 'b1', roundId: 'R1', amount: '0.50' });
    assert.equal(await ppEv('round.settled'), 1, '带 roundId 的 WIN 回调 → 1 条 round.settled');
    const rs = await prisma.analyticsEvent.findFirstOrThrow({ where: { tenantId: tid, type: 'round.settled' } });
    const rsp = rs.payload as Record<string, unknown>;
    assert.equal(rsp.betTotalCents, '200', '整局口径:两笔 BET 合计 $2(REF-L1,不是单笔)');
    assert.equal(rsp.winTotalCents, '50', 'WIN 合计含本回调自身(事务内能看见自己)');
    assert.equal(rsp.roundRef, `${CG_EXT}:R1`, '复合键 {ext}:{roundId} —— 跨游戏撞号时靠它区分');
    await cgWin({ ...cgArgs, transactionId: 'w1', referenceTransactionId: 'b1', roundId: 'R1', amount: '0.50' }); // 重放
    assert.equal(await ppEv('round.settled'), 1, 'WIN 重放不双发');
    ok('#164 无缝钱包契约:bet.placed×2 / round.settled×1 / 重放均不双发 / 整局口径');

    // ── 非法金额 ────────────────────────────────────────────────────────
    await assert.rejects(prisma.$transaction((tx) => creditCash.grant(tx, {
      tenantId: tid, userId: u1.id, amountCents: 0n, reason: 'checkin',
      idempotencyKey: `zero-${Date.now()}`, budgetRef: { kind: 'none', reason: 'test' }, sourceType: 'checkin',
    })), /必须大于 0/);
    ok('金额 <= 0 拒绝');

    await ledgerBalanced(tid);
    ok('账本借贷相抵');

    // ── L1 是**唯一**发放路径(2026-07-25 双轨退役)────────────────────────────
    // 阶段 0 给五个子系统建了预算护栏与统一幂等,但当年是**双轨**:`tenant.config.rewardsV2`
    // 列出哪些子系统走 v2。生产上这个数组一直是 null —— 也就是签到 / VIP / 返佣 / 返水
    // 四个子系统**从来没走过 L1**,护栏对它们等于没装,发放也不进 RewardGrant
    // (不受预算约束、不出现在统一发放记录与活动 ROI 里)。而这件事在文档里只有一行「遗留」。
    //
    // 双轨已删,四处 `if (v2) … else 裸 postJournal` 全部去分支化。守卫钉住两件事:
    //   ① 这四个文件里**不得再出现 postJournal** —— 发钱必须经 L1 原语,否则预算与幂等
    //      又被绕过一次,且和当年一样静默(账目自洽,只是护栏不生效)。
    //   ② 必须扫到 L1 原语调用 —— 否则文件被重写成别的样子时守卫会空转变成绿的注释。
    const L1_SUBSYSTEMS = [
      'src/lib/checkin.ts', 'src/lib/vipRewards.ts', 'src/lib/referrals.ts', 'src/lib/rebateClaim.ts',
      // 2026-09-17 推广佣金改按天结算,入账搬进这个文件 —— 不列进来的话,返佣发钱这一处就没人守了。
      'src/lib/referralDaily.ts',
    ];
    const PRIMITIVES = /creditCash\.grant\(|grantLockedBonus\(|accrueClaimable\(|claimClaimable\(|postClaimPayout\(/;
    for (const rel of L1_SUBSYSTEMS) {
      const src = await readFile(new URL(`../${rel}`, import.meta.url), 'utf8');
      // 注释行豁免:这几个文件的注释里会解释"当年旧路径怎么写的",那是知识不是代码。
      const code = src.split('\n').filter((l) => {
        const t = l.trim();
        return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
      }).join('\n');
      assert.ok(PRIMITIVES.test(code), `${rel} 应当调用 L1 原语 —— 扫不到说明守卫在空转`);

      // **冲正不是发放,L1 没有对应的原语。**(2026-08-09 收窄)
      // 这道守卫写于双轨退役当天,那时这几个文件只发钱,于是「一个 postJournal 都不许有」
      // 与「发钱必须经 L1」等价。返佣批(2026-08-07)加了三方回滚冲正之后两者不再等价:
      // 冲正是把已计提的佣金**扣回去**(允许转负,欠款由后续佣金抵扣),L1 五个原语都是
      // 发放语义,套不上。守卫于是红在了一段正确代码上 —— 而红在正确代码上的守卫会被关掉,
      // 那比收窄它糟得多(纪律:红在正确的代码上比不扫更糟)。
      //
      // 收窄成:**只豁免那个冲正函数,并且钉住它真的是冲正**(ADJUSTMENT + allowNegative)。
      // 只写「允许 referrals.ts 有 postJournal」的话,明天在同一个文件里加一段发钱也照样绿。
      const REVERSAL_FN = 'reverseReferralForRound';
      const bodyOf = (fnName: string) => {
        const at = code.indexOf(`export async function ${fnName}`);
        if (at < 0) return '';
        const next = code.indexOf('\nexport ', at + 1);
        return code.slice(at, next < 0 ? code.length : next);
      };
      const reversal = rel === 'src/lib/referrals.ts' ? bodyOf(REVERSAL_FN) : '';
      if (rel === 'src/lib/referrals.ts') {
        assert.ok(reversal, `referrals.ts 找不到 ${REVERSAL_FN} —— 豁免指向了一个不存在的函数,守卫在空转`);
        assert.ok(/type:\s*'ADJUSTMENT'/.test(reversal) && /allowNegative:\s*true/.test(reversal),
          `${REVERSAL_FN} 不再是冲正的形状(ADJUSTMENT + allowNegative)—— 豁免不成立,它可能已被改成一条发钱路径`);
      }
      const outsideReversal = reversal ? code.replace(reversal, '') : code;
      assert.ok(!/postJournal\(/.test(outsideReversal),
        `${rel} 不得直接 postJournal:发钱必须经 L1 原语,否则预算护栏与统一幂等被静默绕过(冲正函数 ${REVERSAL_FN} 除外)`);
    }
    assert.ok(!existsSync(new URL('../src/lib/rewardsSwitch.ts', import.meta.url)),
      'rewardsSwitch.ts 必须已删除 —— 留着开关就留着"某天有人把某个子系统切回旧路径"的可能');
    ok(`L1 唯一发放路径:${L1_SUBSYSTEMS.length} 个子系统均经原语、无裸 postJournal、双轨开关已删`);

    console.log(`\n✅ L1 发放执行器 E2E 通过(${passed} 项断言)\n`);
  } finally {
    await prisma.campaign.deleteMany({ where: { tenantId: tid } });
    await prisma.eventDispatch.deleteMany({ where: { tenantId: tid } });
    await prisma.analyticsEvent.deleteMany({ where: { tenantId: tid } });
    await prisma.rewardGrant.deleteMany({ where: { tenantId: tid } });
    await prisma.rewardBudget.deleteMany({ where: { tenantId: tid } });
    await prisma.bonusGrant.deleteMany({ where: { tenantId: tid } });
    await prisma.depositOrder.deleteMany({ where: { tenantId: tid } });
    await prisma.referralEarning.deleteMany({ where: { tenantId: tid } });
    await prisma.providerTransaction.deleteMany({ where: { tenantId: tid } });
    await prisma.providerGameToken.deleteMany({ where: { tenantId: tid } });
    await prisma.tenantGame.deleteMany({ where: { tenantId: tid } });
    await prisma.posting.deleteMany({ where: { journalEntry: { tenantId: tid } } });
    await prisma.journalEntry.deleteMany({ where: { tenantId: tid } });
    await prisma.account.deleteMany({ where: { tenantId: tid } });
    await prisma.user.deleteMany({ where: { tenantId: tid } });
    await prisma.tenant.delete({ where: { id: tid } });
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
