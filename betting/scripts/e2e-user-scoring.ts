// 客户评级 L1–L4 端到端(服务层)。betting_test 专用。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-user-scoring.ts
//
// 为什么要这个脚本:纯层单测钉的是「公式对不对」,而这条链上真正会错的是
// **取数与编排** —— 窗口切在哪、账本聚合算不算得对、参考分布建不建得起来、
// 月度评审的幂等锚有没有真的短路。那四样单测一条都碰不到。
//
// ⚠️ **自建租户,不用共享夹具**。本功能算的是「全租户人群」的统计
// (参考分布、分档计数),共享租户里别的脚本留下的玩家会直接顶进断言 ——
// 本仓库为这个形态栽过:`e2e-profile` 四条断言连红,而肇事脚本自己全绿。

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { assertTestDb } from './assertTestDb';
import { postJournal, getOrCreateAccount } from '../src/lib/ledger';
import { ACCOUNT_CURRENCY } from '../src/lib/money';
import { refreshScores, reviewScores } from '../src/lib/scoringEngine';
import { buildReferenceDists, loadReferenceDists } from '../src/lib/scoringReferenceDist';
import { dayKeyOf, addDays, asOfUtc, reviewPeriodOf } from '../src/lib/scoringPeriods';
import { MIN_REFERENCE_SAMPLE, retentionScore } from '../src/lib/scoringSpec';

// **模块顶层顶格调** —— 装进 main() 的话,import 期库就已经连上了,而闸还没跑。
assertTestDb();

const TZ = 480; // 夹具租户用默认 UTC+8
let passed = 0;
const ok = (m: string) => { passed++; console.log(`  ✓ ${m}`); };

/** 在租户时区的第 N 天前造一笔账本事件。`kind` 决定分录形状。 */
async function ledgerAt(
  tenantId: string, userId: string, daysAgo: number,
  kind: 'DEPOSIT' | 'BET' | 'PAYOUT', cents: bigint,
) {
  const at = new Date(asOfUtc(addDays(dayKeyOf(new Date(), TZ), -daysAgo), TZ).getTime() + 3600_000);
  const user = await getOrCreateAccount(prisma, { tenantId, type: 'USER', currency: ACCOUNT_CURRENCY, userId });
  const counter = await getOrCreateAccount(prisma, {
    tenantId, type: kind === 'DEPOSIT' ? 'EXTERNAL' : 'HOUSE', currency: ACCOUNT_CURRENCY,
  });
  // 玩家视角:充值 +、投注 −、派彩 +。GGR 贡献 = −(投注 + 派彩)。
  const amt = kind === 'BET' ? -cents : cents;
  const entry = await postJournal(prisma, {
    tenantId, type: kind,
    idempotencyKey: `e2e-scoring:${userId}:${kind}:${daysAgo}:${cents}`,
    allowNegative: true,
    postings: [{ account: user, amount: amt }, { account: counter, amount: -amt }],
  });
  // postJournal 用 now() 落时间,这里改成窗口内的那一刻 —— 窗口切得对不对正是要验的东西。
  await prisma.journalEntry.update({ where: { id: entry.id }, data: { createdAt: at } });
  await prisma.posting.updateMany({ where: { journalEntryId: entry.id }, data: { createdAt: at } });
}

/** 在第 N 天前造一局下注(活跃模式与首次下注都从这三张表算)。 */
async function betAt(tenantId: string, userId: string, daysAgo: number) {
  const at = new Date(asOfUtc(addDays(dayKeyOf(new Date(), TZ), -daysAgo), TZ).getTime() + 3600_000);
  await prisma.gameRound.create({
    data: {
      tenantId, userId, game: 'dice', currency: ACCOUNT_CURRENCY,
      betAmount: 100n, payoutAmount: 0n, status: 'SETTLED', createdAt: at,
      serverSeed: 'e2e', serverSeedHash: 'e2e', clientSeed: 'e2e', nonce: daysAgo,
    },
  });
}

async function main() {
  const stamp = Date.now().toString(36);
  const tenant = await prisma.tenant.create({
    data: { slug: `scoring-${stamp}`, name: 'Scoring E2E' },
  });
  const tenants = [tenant.id];

  try {
    // ── ① 样本不足 → 整租户停「待观察」(影子运行)────────────────────────
    const few = await prisma.user.create({
      data: { tenantId: tenant.id, username: `few-${stamp}`, passwordHash: 'x' },
    });
    await betAt(tenant.id, few.id, 200);
    await ledgerAt(tenant.id, few.id, 10, 'DEPOSIT', 50_000n);

    let built = await buildReferenceDists(tenant);
    assert.equal(built.insufficient, true, '只有 1 个合格玩家,分布不该建起来');
    let r = await refreshScores(tenant, new Date(), { force: true });
    assert.equal(r.shadow, true, '没有分布时必须标影子运行');
    assert.equal(r.scored, 0, '影子运行时不该有人拿到分数');
    assert.ok(r.observing >= 1, '所有人该落待观察');
    ok('样本不足 → 分布建不起来 · 整租户影子运行 · 无人出分');

    // ── ② 造够样本,建分布 ────────────────────────────────────────────────
    // 关系时长必须 ≥30 天才算合格样本,所以首次下注要造在 200 天前。
    const bulk: string[] = [];
    for (let i = 0; i < MIN_REFERENCE_SAMPLE + 5; i++) {
      const u = await prisma.user.create({
        data: { tenantId: tenant.id, username: `bulk${i}-${stamp}`, passwordHash: 'x' },
      });
      bulk.push(u.id);
      await betAt(tenant.id, u.id, 200);
      // 贡献与充值都给不同的量 —— 全一样的话分布只有一个值,百分位失去区分度
      await ledgerAt(tenant.id, u.id, 5, 'DEPOSIT', BigInt((i + 1) * 1000));
      await ledgerAt(tenant.id, u.id, 5, 'BET', BigInt((i + 1) * 500));
    }
    built = await buildReferenceDists(tenant);
    assert.equal(built.insufficient, false, `样本够了应当建起来(实际 ${built.sampleSize} 人)`);
    assert.equal(built.version, 1, '第一份分布版本号该是 1');
    const dists = await loadReferenceDists(tenant.id);
    assert.equal(dists.cutpoints.e.length, 101, '每项该有 101 个切点');
    ok(`参考分布建起来了(v${built.version} · 样本 ${built.sampleSize} 人 · 三项各 101 切点)`);

    // ── ③ 跨周留存:110 得 67 分(规格 §9.6 点名)──────────────────────────
    const retainer = await prisma.user.create({
      data: { tenantId: tenant.id, username: `ret-${stamp}`, passwordHash: 'x' },
    });
    await betAt(tenant.id, retainer.id, 200); // 关系时长够
    await betAt(tenant.id, retainer.id, 3);   // W0 [D-7, D)
    await betAt(tenant.id, retainer.id, 10);  // W1 [D-14, D-7)
    // W2 刻意不造 → 模式 110
    await ledgerAt(tenant.id, retainer.id, 5, 'DEPOSIT', 20_000n);

    r = await refreshScores(tenant, new Date(), { force: true });
    assert.equal(r.shadow, false, '有分布了不该再是影子运行');
    const row = await prisma.userScore.findUnique({
      where: { tenantId_userId: { tenantId: tenant.id, userId: retainer.id } },
    });
    assert.ok(row, '批算该给每个玩家落一行');
    const comps = row!.components as Record<string, number | null>;
    assert.equal(comps.r, retentionScore('110'), `模式 110 该得 ${retentionScore('110') / 100} 分,实得 ${(comps.r ?? 0) / 100}`);
    ok('跨周留存:最近两周连续活跃(110)→ 67 分,窗口切得对');

    // ── ③ᵇ 首次落档:生效档要跟上候选档(2026-09-14 实机发现)──────────────
    // 「降级要连续两次」保护的是**已经有过等级的人**不要来回跳;而首次落档时
    // 他根本没有「已有等级」。不给初值的话,新租户跑完批算,人群结构整页显示
    // 「待观察 100%」,而 L4 待审队列里明明躺着人 —— 运营看到的是「点了重算没反应」,
    // 而每一层单看都对(候选档算对了、生效档按设计没动)。实机才看得见。
    assert.equal(row!.effectiveTier, row!.candidateTier,
      `首次批算后生效档该跟上候选档,实得 effective=${row!.effectiveTier} candidate=${row!.candidateTier}`);
    ok('首次落档:生效档跟上候选档,不是停在「待观察」');

    // ── ④ 活动参与恒为 null,且被记进 missingFields ───────────────────────
    assert.equal(comps.a, null, '活动参与该是 null(平台没有曝光埋点)');
    assert.deepEqual(row!.missingFields, ['a'], 'missingFields 要说得出缺的是哪一项');
    assert.equal(row!.dataSufficiency, 'PARTIAL', '只缺非关键项 → PARTIAL,不是 INSUFFICIENT');
    ok('活动参与恒缺 → 标 PARTIAL 且点名是哪一项,不静默');

    // ── ⑤ 关系时长:第 29 天待观察,第 30 天进正常评分(规格 §9.7)─────────
    const day29 = await prisma.user.create({
      data: { tenantId: tenant.id, username: `d29-${stamp}`, passwordHash: 'x' },
    });
    await betAt(tenant.id, day29.id, 29);
    await ledgerAt(tenant.id, day29.id, 3, 'DEPOSIT', 30_000n);
    const day30 = await prisma.user.create({
      data: { tenantId: tenant.id, username: `d30-${stamp}`, passwordHash: 'x' },
    });
    await betAt(tenant.id, day30.id, 30);
    await ledgerAt(tenant.id, day30.id, 3, 'DEPOSIT', 30_000n);

    await refreshScores(tenant, new Date(), { force: true });
    const s29 = await prisma.userScore.findUnique({ where: { tenantId_userId: { tenantId: tenant.id, userId: day29.id } } });
    const s30 = await prisma.userScore.findUnique({ where: { tenantId_userId: { tenantId: tenant.id, userId: day30.id } } });
    assert.equal(s29!.candidateTier, 'OBSERVING', '第 29 天该还在待观察');
    assert.notEqual(s30!.candidateTier, 'OBSERVING', '第 30 天该进入正常评分');
    ok('关系时长:第 29 天待观察 · 第 30 天进入正常评分');

    // ── ⑥ 每日批算幂等:今天已算过就整体跳过 ──────────────────────────────
    const again = await refreshScores(tenant, new Date());
    assert.equal(again.skipped, true, '今天已经算过,第二次该整体跳过');
    ok('每日批算:今天算过就跳过(不是白算一遍)');

    // ── ⑦ 月度评审:降级要连续两次,且同期重跑不许再加一次 ────────────────
    // 先把某人的生效档顶到 L4,候选档压到 L1,制造「该降级」的局面。
    await prisma.userScore.update({
      where: { tenantId_userId: { tenantId: tenant.id, userId: retainer.id } },
      data: { effectiveTier: 'L4', candidateTier: 'L1', downgradeStreak: 0, lastReviewedPeriod: null, l4Approved: true },
    });

    const now = new Date();
    const period = reviewPeriodOf(dayKeyOf(now, TZ));
    const rv1 = await reviewScores(tenant, now);
    const after1 = await prisma.userScore.findUnique({ where: { tenantId_userId: { tenantId: tenant.id, userId: retainer.id } } });
    assert.equal(after1!.effectiveTier, 'L4', '第一次评审不该降级');
    assert.equal(after1!.downgradeStreak, 1, '该累计一次');
    assert.equal(after1!.lastReviewedPeriod, period, '要落本期的周期键');
    assert.ok(rv1.reviewed > 0, '第一次评审该处理到人');
    ok('月度评审:第一次够不着只累计,不降级');

    // **同一期再跑两次** —— 这是 PRD §3.5② 那个幂等锚的机器判据。
    // 不短路的话 streak 会加到 3,「连续两次才降」当场失效、一次评审就把人降了。
    await reviewScores(tenant, now);
    await reviewScores(tenant, now);
    const afterRepeat = await prisma.userScore.findUnique({ where: { tenantId_userId: { tenantId: tenant.id, userId: retainer.id } } });
    assert.equal(afterRepeat!.downgradeStreak, 1, '同期重跑两次,streak 必须还是 1');
    assert.equal(afterRepeat!.effectiveTier, 'L4', '同期重跑不许把人降下去');
    ok('月度评审:同一期重跑两次,streak 不变、等级不动(幂等锚生效)');

    // 下一期再评审一次 → 这次才真降
    const nextMonth = new Date(now.getTime() + 32 * 86_400_000);
    await reviewScores(tenant, nextMonth);
    const after2 = await prisma.userScore.findUnique({ where: { tenantId_userId: { tenantId: tenant.id, userId: retainer.id } } });
    assert.equal(after2!.effectiveTier, 'L1', '连续第二次够不着,该真降级了');
    assert.equal(after2!.downgradeStreak, 0, '降完清零');
    ok('月度评审:连续第二期够不着 → 真降级并清零');

    // ── ⑧ L4 闸:没审核过的候选 L4 落不到生效档 ──────────────────────────
    await prisma.userScore.update({
      where: { tenantId_userId: { tenantId: tenant.id, userId: day30.id } },
      data: { candidateTier: 'L4', effectiveTier: 'L1', l4Approved: false, lastReviewedPeriod: null, downgradeStreak: 0 },
    });
    await reviewScores(tenant, nextMonth);
    const gated = await prisma.userScore.findUnique({ where: { tenantId_userId: { tenantId: tenant.id, userId: day30.id } } });
    assert.equal(gated!.effectiveTier, 'L3', '没人工审核过的 L4 该停在 L3');

    await prisma.userScore.update({
      where: { tenantId_userId: { tenantId: tenant.id, userId: day30.id } },
      data: { l4Approved: true, lastReviewedPeriod: null },
    });
    await reviewScores(tenant, nextMonth);
    const approved = await prisma.userScore.findUnique({ where: { tenantId_userId: { tenantId: tenant.id, userId: day30.id } } });
    assert.equal(approved!.effectiveTier, 'L4', '审核过之后才落 L4');
    ok('L4 闸:没审核停 L3,审过才落 L4');

    // ── ⑨ 不碰真金:本功能不许在账本上留下任何一笔 ────────────────────────
    // 这是 PRD「不接发钱路径」的机器判据。上面已经跑过三轮批算与四轮评审,
    // 如果它们碰了钱,这里就会多出分录。
    const myEntries = await prisma.journalEntry.count({ where: { tenantId: tenant.id } });
    const expected = await prisma.journalEntry.count({
      where: { tenantId: tenant.id, idempotencyKey: { startsWith: 'e2e-scoring:' } },
    });
    assert.equal(myEntries, expected, `评级跑了七轮,账本里只该有夹具自己造的 ${expected} 条,实际 ${myEntries} 条`);
    const grants = await prisma.rewardGrant.count({ where: { tenantId: tenant.id } });
    assert.equal(grants, 0, '评级不许发出任何奖励');
    ok(`不碰真金:七轮批算与评审之后,账本零新增分录、零奖励发放`);

    // ── ⑩ 快照可复算:同一天重跑覆盖同一行,不是又插一行 ──────────────────
    const asOf = asOfUtc(dayKeyOf(new Date(), TZ), TZ);
    const snaps = await prisma.userScoreHistory.count({
      where: { tenantId: tenant.id, userId: retainer.id, asOfDate: asOf },
    });
    assert.equal(snaps, 1, `同一天跑了三轮,快照该只有 1 行,实际 ${snaps} 行`);
    ok('每日快照:同一天重跑覆盖同一行(可复算,不堆垃圾)');

    console.log(`\n✅ 客户评级端到端通过(${passed} 组断言)\n`);
  } finally {
    // **收尾挂在「跑完」上,不是「跑绿」上** —— 挂在绿上的话一次失败就把夹具永久留下,
    // 而下一轮的红出现在别人身上(本仓库为这个形态红过好几次)。
    if (!process.env.KEEP_FIXTURES) {
      await prisma.userScoreHistory.deleteMany({ where: { tenantId: { in: tenants } } });
      await prisma.userScore.deleteMany({ where: { tenantId: { in: tenants } } });
      await prisma.scoreReferenceDist.deleteMany({ where: { tenantId: { in: tenants } } });
      await prisma.posting.deleteMany({ where: { journalEntry: { tenantId: { in: tenants } } } });
      await prisma.journalEntry.deleteMany({ where: { tenantId: { in: tenants } } });
      await prisma.account.deleteMany({ where: { tenantId: { in: tenants } } });
      await prisma.gameRound.deleteMany({ where: { tenantId: { in: tenants } } });
      await prisma.user.deleteMany({ where: { tenantId: { in: tenants } } });
      await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
    } else {
      console.log('   KEEP_FIXTURES=1 → 保留夹具供浏览器验证,记得事后清理');
    }
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
