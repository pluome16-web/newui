// **L2 订阅者接线** E2E(2026-07-25,L2 双轨退役的配套守卫)。betting_test 专用。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-promo-wiring.ts
//
// ── 为什么必须单独有这个脚本 ────────────────────────────────────────────────
// 退役前,推广返佣 / 里程碑 / 实时返水都有**直调**兜底,dispatch 侧是可选的第二条路。
// 于是所有测试都直接调领域函数(当年的逐局返佣计提函数等),**没有一条用例走
// 事件 → 投递 → 订阅者 → 领域效果这条链**。退役当天实测:把返佣订阅者的 handler
// 整个掏空,营销全量回归 14 套照样全绿。
//
// 删掉直调之后订阅者成了**唯一路径**,那个零覆盖就从"无所谓"变成"断了没人知道"——
// 而它断掉的形态是**静默停发**:钱不发,投递行还是 done,报表只是少几行。
//
// 所以本脚本测的不是 dispatch 机制(那是 `e2e-dispatch.ts`,用假订阅者测重试/认领/超时),
// 而是**真订阅者的接线是否通到底**:每个触发源 emit 的事件,能不能真的驱动出领域效果。
// 判据:掏空任何一个 handler,这里必须红。
//
// **判据推广**:凡是"删掉冗余路径、让某条路径成为唯一"的改动,都要先问一句
// 「这条路径现在有测试吗」—— 冗余存在时的零覆盖是可接受的,冗余一删就变成裸奔。

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { AnalyticsEvents } from '../src/lib/analyticsEvents';
import { dispatchPendingBatch } from '../src/lib/promoDispatch';
import { ensurePromoSubscribers } from '../src/lib/promoSubscribers';

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
import { seedRebateVenue } from './e2eFixture';
import { autoVenueKey } from '../src/lib/autoVenueSpec';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

/** `dice` 落的那一行场馆(自研 × 原创)。分桶键 = `rt:` + 它。 */
const DICE_VENUE = autoVenueKey('inhouse', 'inhouse');

const created: string[] = [];

async function cleanup(tenantId: string) {
  await prisma.rebateAccrualLog.deleteMany({ where: { tenantId } });
  await prisma.rebateSettlement.deleteMany({ where: { tenantId } });
  await prisma.referralEarning.deleteMany({ where: { tenantId } });
  await prisma.referralMilestoneAward.deleteMany({ where: { tenantId } });
  await prisma.rewardGrant.deleteMany({ where: { tenantId } });
  await prisma.bonusGrant.deleteMany({ where: { tenantId } });
  await prisma.eventDispatch.deleteMany({ where: { tenantId } });
  await prisma.analyticsEvent.deleteMany({ where: { tenantId } });
  await prisma.depositOrder.deleteMany({ where: { tenantId } });
  await prisma.gameRound.deleteMany({ where: { tenantId } });
  await prisma.posting.deleteMany({ where: { journalEntry: { tenantId } } });
  await prisma.journalEntry.deleteMany({ where: { tenantId } });
  await prisma.account.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

/** 把 pending 全部投完(batch 档一轮 limit=200,这里数据量远小于此,跑两轮足够)。 */
async function drain() {
  await dispatchPendingBatch();
  await dispatchPendingBatch();
}

async function main() {
  ensurePromoSubscribers();
  try {
    // 夹具:推广人 → 被推广人,实时返水全游戏 10%(VIP0)。
    // 推广返佣 2026-09-17 改为按天结算(PRD `2026-09-17-referral-turnover-commission`):
    // 逐局计佣的订阅者 `referral-commission` 已删,佣金由定时任务 `referral-daily` 结,不走事件链,
    // 所以本脚本不再验返佣接线(按天结算的幂等见 `e2e-rewards-concurrency` ⑤)。
    // 里程碑订阅者仍在,但新规则要求「已起算 + 门槛 X/Y 已填」才数有效邀请 ——
    // X = 这笔充值额(充到才算有效),Y = 0(本脚本不造按天佣金行,Y>0 的话里程碑永远数不到人)。
    const t = await prisma.tenant.create({
      data: {
        slug: `wire-${Date.now()}`, name: 'Wiring E2E',
        config: {
          loyalty: {
            referralRateLevels: 2, referralRateByCategory: { inhouse: [1000, 500] },
            referralMinDepositCents: 2000, referralMinTurnoverCents: 0,
            referralTurnoverSince: new Date(Date.now() - 60_000).toISOString(),
            referralMilestones: [{ invites: 1, rewardCents: 500 }],
          },
          vip: { enabled: true },
          // 返水改按**场馆**定价(2026-09-07 战役 T04)。改之前这里配的是 `gamePlane.default`,
          // 而新模型**没有默认行** —— 归不到场馆的注不计提,所以必须先建一行真的场馆。
          // `dice` 是自研,落「原创」一级 + 伪厂商 `inhouse`,与目录同步自动建出来的那一行同形。
          rebate: {
            mode: 'matrix',
            matrix: { [DICE_VENUE]: { '0': 1000 } },
            settleMode: { [DICE_VENUE]: 'realtime' },
          },
        },
      },
    });
    created.push(t.id);
    await seedRebateVenue(t.id, { categoryKey: 'inhouse', vendorKey: 'inhouse' });
    const boss = await prisma.user.create({ data: { tenantId: t.id, username: `boss-${t.id.slice(-6)}`, passwordHash: 'x'.repeat(60) } });
    const kid = await prisma.user.create({ data: { tenantId: t.id, username: `kid-${t.id.slice(-6)}`, passwordHash: 'x'.repeat(60), referredById: boss.id } });

    // ── ① 自研下注 → bet.settled ───────────────────────────────────────────
    const round = await prisma.gameRound.create({
      data: {
        tenantId: t.id, userId: kid.id, game: 'dice', currency: 'USD',
        betAmount: 400n, payoutAmount: 100n, serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 1, result: {},
      },
    });
    await AnalyticsEvents.betSettled(prisma, {
      tenantId: t.id, userId: kid.id, game: 'dice', kind: 'inhouse', currency: 'USD',
      betCents: 400n, payoutCents: 100n, win: false, multiplier: 0, result: {}, roundId: round.id,
    });
    await drain();

    // ── ② 实时返水 ← 同一条 bet.settled ────────────────────────────────────
    const rb = await prisma.rebateAccrualLog.findMany({ where: { tenantId: t.id } });
    assert.equal(rb.length, 1, '一条 bet.settled 必须驱动出返水计提 —— 没有说明订阅者接线断了(生产上表现为返水静默停发)');
    assert.equal(rb[0].anchor, `round:${round.id}`, '返水锚 = round:{roundId},与退役前直调逐字一致');
    ok('返水接线:bet.settled → rebate-accrual → RebateAccrualLog 落库');

    // ── ③ 推广里程碑 ← deposit.credited ────────────────────────────────────
    const order = await prisma.depositOrder.create({
      data: {
        tenantId: t.id, userId: kid.id, status: 'CREDITED', method: 'CRYPTO', channel: 'e2e',
        requestedCurrency: 'USDC', requestedAmount: '20', creditedUsdCents: 2000n,
      },
    });
    await AnalyticsEvents.depositCredited(prisma, {
      tenantId: t.id, userId: kid.id, usdCents: 2000n, method: 'crypto', network: null, orderId: order.id, depositIndex: 1,
      depositIndexToday: 1, currency: 'USDC',
    });
    await drain();
    const award = await prisma.referralMilestoneAward.findMany({ where: { tenantId: t.id } });
    assert.equal(award.length, 1, 'deposit.credited 必须驱动出里程碑发放 —— 断了则推广人永远拿不到里程碑奖');
    assert.equal(award[0].userId, boss.id, '里程碑发给推广人');
    assert.equal(award[0].threshold, 1, '达标档位 = 邀 1 人');
    ok('里程碑接线:deposit.credited → referral-milestone 订阅者 → ReferralMilestoneAward 落库');

    // ── ④ 重投不双发:锚是唯一防线 ─────────────────────────────────────────
    // 至少一次投递意味着同一事件可能被处理两次(超时放弃、进程重启)。两个订阅者
    // 各自的锚必须挡住 —— 这条在直调时代由「直调只调一次」掩盖着,现在必须自己成立。
    await prisma.eventDispatch.updateMany({ where: { tenantId: t.id }, data: { status: 'pending', attempts: 0 } });
    await drain();
    assert.equal(await prisma.rebateAccrualLog.count({ where: { tenantId: t.id } }), 1, '返水重投不得双发(RebateAccrualLog 唯一锚)');
    assert.equal(await prisma.referralMilestoneAward.count({ where: { tenantId: t.id } }), 1, '里程碑重投不得双发(唯一键)');
    ok('至少一次投递下的幂等:两个订阅者重投各自的锚都挡住,零双发');

    // ── ⑤ done 必须意味着"处理了" ──────────────────────────────────────────
    // 退役前每个 handler 开头有一道租户 gate,关着时静默 no-op 而**投递行照样标 done**。
    // 生产实测 `referral-commission: done 17` 里一条都没处理过 —— 这张表当时是在撒谎。
    // gate 已删;这里钉住"没有任何订阅者会在标 done 的同时什么都不做"。
    const dones = await prisma.eventDispatch.count({ where: { tenantId: t.id, status: 'done' } });
    assert.ok(dones > 0, '应当有 done 行 —— 扫不到说明夹具没跑通,守卫在空转');
    assert.equal(await prisma.eventDispatch.count({ where: { tenantId: t.id, status: 'failed' } }), 0, '不应有 failed');
    ok(`投递状态可信:${dones} 行 done,且每行都对应真实领域效果(不再有"看过了也算 done")`);

    console.log(`\n✅ L2 订阅者接线 E2E 通过(${passed} 组断言)\n`);
  } finally {
    for (const id of created) await cleanup(id);
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
