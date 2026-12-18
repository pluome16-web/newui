// 游戏挑战活动 E2E(PRD 2026-08-03 批 1)。**betting_test 专用**。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-game-promos.ts
//
// 单测钉的是「判定层算得对不对」,这里钉的是**一串真实注单跑完之后,库里的钱和状态对不对**。
// 两者抓的缺陷不同类:判定层全绿而接线错了,症状是活动不推进或推进两遍,单测一条也看不见。
//
// 这一类活动的失效方式全是资损或客诉:
//   · 每注都算达标        → 连中活动变成「每中必发」,预算一天烧穿
//   · 对冲双边算成中      → 玩家用 1.5% 的成本刷满连胜,白拿奖金
//   · 和局打断连胜        → 玩家实际连中 3 次却没拿到,必来客诉
//   · 同一注重投再计一次  → 进度虚高,提前达标 = 超发
//   · 冲正不退进度        → 被作废的那期还算在连中里,下一次达标是白送
//   · 恢复启用不清进度    → 暂停期间该发生的清零被漏掉,拿陈旧连胜领奖

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { contentHashOf, parseRuleSpec } from '../src/lib/promoRules';
import { runExecutorForEvent, emptyExecSummary } from '../src/lib/promoExecutor';
import { _clearPromoRuleCacheForTest } from '../src/lib/promoRuleCache';
import { transitionPromoRule } from '../src/lib/promoRuleAdmin';
import { drawAnchor } from '../src/lib/promoProgress';
import { reverseProgressForAnchor } from '../src/lib/promoProgressStore';
import { challengeSpec as buildChallengeSpec } from './promoFixtures';
import type { DispatchEvent } from '../src/lib/promoDispatch';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const created: string[] = [];

/** 走**积木台的编译路径**造 spec,不手写 —— 手写的话测的是一份运营永远配不出来的形状。
 *  (2026-09-11:模板层退役,工厂搬到 `scripts/promoFixtures.ts`,仍然过一遍 zod。) */
function challengeSpec(key: string, params: Record<string, unknown>) {
  const kind = key.replace(/^challenge_/, '') as 'winStreak' | 'loseStreak' | 'activeDays' | 'periodSum' | 'milestone';
  const p = params as Record<string, never>;
  // `game: 'ALL'` = 不限游戏(旧模板里那个哨兵值),其余是真实游戏码。
  const games = p.game && String(p.game) !== 'ALL' ? [String(p.game)] : undefined;
  // 周期累计按次数时目标叫 targetCount,按金额时叫 targetUsd —— 两者都落到同一个 target。
  const target = p.targetCount !== undefined ? Number(p.targetCount)
    : p.targetUsd !== undefined ? Math.round(Number(p.targetUsd) * 100)
      : p.target !== undefined ? Number(p.target) : undefined;
  const spec = buildChallengeSpec({
    kind,
    ...(games ? { games } : {}),
    ...(target !== undefined ? { target } : {}),
    ...(p.amountUsd !== undefined ? { amountCents: String(Math.round(Number(p.amountUsd) * 100)) } : {}),
    ...(p.minBetUsd !== undefined ? { minBetCents: Math.round(Number(p.minBetUsd) * 100) } : {}),
    ...(p.period ? { period: String(p.period) as 'day' | 'week' | 'month' } : {}),
    ...(p.sumKind ? { basis: (String(p.sumKind) === 'count' ? 'count' : 'amount') } : {}),
    ...(p.perUserMax !== undefined ? { perUserMax: Number(p.perUserMax) } : {}),
    ...(p.perUserPeriod ? { perUserPeriod: String(p.perUserPeriod) as 'lifetime' | 'day' | 'week' } : {}),
  });
  const parsed = parseRuleSpec(spec);
  if (!parsed.ok) throw new Error(`${key} 的夹具产物过不了 zod:${parsed.issues.join(';')}`);
  return spec;
}

async function mkRule(tenantId: string, spec: unknown, displayName: string) {
  const r = await prisma.promoRule.create({
    data: {
      tenantId, spec: spec as object, triggerKind: 'EVENT', version: 1, contentHash: contentHashOf(spec),
      source: 'TEMPLATE', status: 'ACTIVE', priority: 100, minEventVersion: 1,
      displayName, visible: true,
    },
  });
  await prisma.rewardBudget.create({
    data: { tenantId, scopeKey: `promo:${r.id}`, currency: 'USD', budgetCents: null, grantedCents: 0n },
  });
  _clearPromoRuleCacheForTest();
  return r;
}

/** 一注自研游戏的结算事件。`payout > bet` = 净赢。锚用业务键(局号),与生产一致。 */
const betEv = (
  tenantId: string, userId: string, roundId: string,
  betCents: number, payoutCents: number, game = 'dice', at = new Date(),
): DispatchEvent => ({
  id: `ev-${roundId}`, tenantId, userId, type: 'bet.settled', version: 1,
  payload: {
    game, kind: 'inhouse', currency: 'USD',
    betCents: String(betCents), payoutCents: String(payoutCents),
    win: payoutCents > 0, multiplier: betCents > 0 ? payoutCents / betCents : 0,
    roundId, result: {},
  },
  occurredAt: at,
});

async function feed(ev: DispatchEvent) {
  const s = emptyExecSummary();
  await runExecutorForEvent(ev, s);
  return s;
}

const grantsOf = (tenantId: string, ruleId: string, userId: string) =>
  prisma.rewardGrant.count({ where: { tenantId, ruleId, userId } });

async function progressOf(tenantId: string, ruleId: string, userId: string) {
  const rows = await prisma.promoProgress.findMany({ where: { tenantId, ruleId, userId } });
  return rows.reduce((a, r) => a + r.count, 0);
}

async function mkTenant(tag: string) {
  const t = await prisma.tenant.create({
    data: { slug: `gp-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, name: 'GamePromo', config: {} },
  });
  created.push(t.id);
  const u = await prisma.user.create({
    data: { tenantId: t.id, username: `gp-${t.id.slice(-8)}`, passwordHash: 'x'.repeat(60) },
  });
  return { t, u };
}

async function cleanup(tenantId: string) {
  await prisma.promoProgressEntry.deleteMany({ where: { tenantId } });
  await prisma.promoProgress.deleteMany({ where: { tenantId } });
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
  try {
    // ── ① 连中:输一次清零,达标只发一次 ────────────────────────────────────
    // PRD §4:WON/WON/LOST/WON/WON/WON → 只在第 6 注后发放一次。
    // 少了「输了清零」这一步,第 3 注就会达标 —— 而账目全对、无任何报错。
    const a = await mkTenant('streak');
    const rA = await mkRule(a.t.id, challengeSpec('challenge_winStreak', {
      game: 'dice', target: 3, minBetUsd: 1, amountUsd: 20, perUserMax: 10, perUserPeriod: 'lifetime',
    }), '连中三次');
    const seq: Array<[string, number]> = [
      ['w1', 400], ['w2', 400], ['l1', 0], ['w3', 400], ['w4', 400], ['w5', 400],
    ];
    for (const [rid, payout] of seq) await feed(betEv(a.t.id, a.u.id, rid, 200, payout));
    assert.equal(await grantsOf(a.t.id, rA.id, a.u.id), 1, '六注里只该发一次 —— 中间那次输必须把计数清零');
    assert.equal(await progressOf(a.t.id, rA.id, a.u.id), 0, '发放成功后计数清零,重新累计');
    assert.equal(
      await prisma.promoProgressEntry.count({ where: { tenantId: a.t.id, ruleId: rA.id } }), 6,
      '六注都要留下明细 —— 输的那注也要,否则「他为什么被清零」事后查不出来',
    );
    ok('连中:输一次清零 → 六注只发一次 + 明细逐注可回放');

    // ── ② 和局不计不断 ──────────────────────────────────────────────────────
    // 派彩 = 本金(退款)既不加数也不清零。少了这一条,玩家实际连中 3 次却拿不到。
    const b = await mkTenant('draw');
    const rB = await mkRule(b.t.id, challengeSpec('challenge_winStreak', {
      game: 'dice', target: 3, minBetUsd: 1, amountUsd: 20, perUserMax: 10, perUserPeriod: 'lifetime',
    }), '连中三次');
    for (const [rid, payout] of [['d1', 400], ['d2', 200], ['d3', 400], ['d4', 400]] as Array<[string, number]>) {
      await feed(betEv(b.t.id, b.u.id, rid, 200, payout)); // 第二注 payout=bet → 和局
    }
    assert.equal(await grantsOf(b.t.id, rB.id, b.u.id), 1, '和局不该打断连胜 —— 三次真赢就该发');
    ok('和局(退本金)不计不断:赢/和/赢/赢 仍然达标发放');

    // ── ③ 对冲双边刷不出连胜(净赢口径,防刷 P0)──────────────────────────
    // 两面盘各下 100、中的那边赔 197:总投 200 收 197 → 净输。
    // 若按「任一注中」算,这种注每期必中,连中奖就是白拿(代价只有庄家优势)。
    const c = await mkTenant('hedge');
    const rC = await mkRule(c.t.id, challengeSpec('challenge_winStreak', {
      game: 'dice', target: 3, minBetUsd: 1, amountUsd: 20, perUserMax: 10, perUserPeriod: 'lifetime',
    }), '连中三次');
    for (const rid of ['h1', 'h2', 'h3', 'h4', 'h5']) {
      await feed(betEv(c.t.id, c.u.id, rid, 200, 197)); // 净亏 3 分
    }
    assert.equal(await grantsOf(c.t.id, rC.id, c.u.id), 0, '**对冲下注一分钱都不该发** —— 净输就是输');
    assert.equal(await progressOf(c.t.id, rC.id, c.u.id), 0, '净输每次都清零,连胜涨不起来');
    ok('对冲双边被判为输:五注净亏 → 零发放、进度恒 0(防刷 P0)');

    // ── ④ 幂等:同一注重投不重复计 ──────────────────────────────────────────
    // dispatch 至少一次投递是常态。锚是业务键(局号),重投时条目插不进去 → 计数不动。
    const d = await mkTenant('idem');
    const rD = await mkRule(d.t.id, challengeSpec('challenge_winStreak', {
      game: 'dice', target: 3, minBetUsd: 1, amountUsd: 20, perUserMax: 10, perUserPeriod: 'lifetime',
    }), '连中三次');
    await feed(betEv(d.t.id, d.u.id, 'i1', 200, 400));
    await feed(betEv(d.t.id, d.u.id, 'i1', 200, 400)); // 同一局重投
    await feed(betEv(d.t.id, d.u.id, 'i1', 200, 400)); // 再来一次
    assert.equal(await progressOf(d.t.id, rD.id, d.u.id), 1, '同一注投三遍只能算一次 —— 否则重投就能提前达标');
    assert.equal(await grantsOf(d.t.id, rD.id, d.u.id), 0, '一次真实命中不该发放(阈值是 3)');
    ok('幂等:同一局重投三次,进度只 +1(锚 = 业务键,不是事件 id)');

    // ── ⑤ 最低单注:低于门槛的注根本不进机制 ─────────────────────────────
    // 一分钱注刷连输是确定性稳赚脚本,门槛必须真的挡住。
    const e = await mkTenant('minbet');
    const rE = await mkRule(e.t.id, challengeSpec('challenge_loseStreak', {
      game: 'dice', target: 3, minBetUsd: 1, amountUsd: 5, perUserMax: 10, perUserPeriod: 'lifetime',
    }), '连输安慰');
    for (const rid of ['p1', 'p2', 'p3', 'p4', 'p5']) {
      await feed(betEv(e.t.id, e.u.id, rid, 1, 0)); // 一分钱注,全输
    }
    assert.equal(await progressOf(e.t.id, rE.id, e.u.id), 0, '低于最低单注的注不计进度');
    assert.equal(await grantsOf(e.t.id, rE.id, e.u.id), 0, '**一分钱连输五次不该拿到安慰奖**');
    for (const rid of ['q1', 'q2', 'q3'] as string[]) await feed(betEv(e.t.id, e.u.id, rid, 200, 0));
    assert.equal(await grantsOf(e.t.id, rE.id, e.u.id), 1, '达到门槛的注连输三次要发');
    ok('最低单注门槛:一分钱注全部不计 + 达标注正常累计发放');

    // ── ⑥ 每人限领:达上限后进度继续涨、钱不再发 ─────────────────────────
    // 限领是**发放**的闸,不是计数的闸 —— 在计数处拦会让玩家的进度条卡死。
    const f = await mkTenant('limit');
    const rF = await mkRule(f.t.id, challengeSpec('challenge_winStreak', {
      game: 'dice', target: 2, minBetUsd: 1, amountUsd: 20, perUserMax: 1, perUserPeriod: 'lifetime',
    }), '连中两次');
    for (const rid of ['m1', 'm2', 'm3', 'm4', 'm5', 'm6']) {
      await feed(betEv(f.t.id, f.u.id, rid, 200, 400));
    }
    assert.equal(await grantsOf(f.t.id, rF.id, f.u.id), 1, '终身限领 1 次 —— 六连胜也只发一次');
    assert.ok(await progressOf(f.t.id, rF.id, f.u.id) > 0, '**达上限后进度仍要涨** —— 停在 0 会让玩家以为活动坏了');
    ok('每人限领:达上限后只挡发放、不挡计数(进度条继续走)');

    // ── ⑥ˣ **跨限领周期必须还能再发**(2026-08-03 自审查出的 P0)────────────
    // 轮次号进幂等键,而幂等键的作用域是**终身**。若轮次按「本周期已发几次」算,
    // 新周期计数归零 → 轮次回到 1 → 键与上个周期第一次发放**完全相同** →
    // L1 判为重复发放 → **静默不发**:玩家达标了、账目全对、零报错。
    // 五个模板的默认限领周期全是 day/week,所以这条路径是**默认配置就会踩**的。
    const j = await mkTenant('period');
    const rJ = await mkRule(j.t.id, challengeSpec('challenge_winStreak', {
      game: 'dice', target: 2, minBetUsd: 1, amountUsd: 20, perUserMax: 1, perUserPeriod: 'day',
    }), '每天连中两次');
    for (const rid of ['t1', 't2']) await feed(betEv(j.t.id, j.u.id, rid, 200, 400));
    assert.equal(await grantsOf(j.t.id, rJ.id, j.u.id), 1, '第一个周期该发一次');
    // 把这笔挪到「昨天」= 模拟上一个限领周期;并清掉进度与条目,让玩家重新攒
    await prisma.rewardGrant.updateMany({
      where: { tenantId: j.t.id, ruleId: rJ.id },
      data: { createdAt: new Date(Date.now() - 36 * 3600 * 1000) },
    });
    await prisma.promoProgress.updateMany({ where: { tenantId: j.t.id, ruleId: rJ.id }, data: { count: 0 } });
    for (const rid of ['t3', 't4']) await feed(betEv(j.t.id, j.u.id, rid, 200, 400));
    assert.equal(
      await grantsOf(j.t.id, rJ.id, j.u.id), 2,
      '**新周期必须能再发** —— 轮次号若按周期计数会与上个周期撞幂等键,导致永久静默停发',
    );
    ok('跨限领周期:新周期重新达标能再发(轮次号终身递增,不与限领窗口共用计数)');

    // ── ⑦ 冲正:序列类清零、累计类扣减,条目删干净 ───────────────────────
    // 锚必须与推进时逐字一致,否则一条也退不掉 —— 而退不掉是静默的。
    const g = await mkTenant('reverse');
    const rG = await mkRule(g.t.id, challengeSpec('challenge_periodSum', {
      game: 'ALL', sumKind: 'count', period: 'month', targetCount: 100,
      minBetUsd: 0, amountUsd: 30, perUserMax: 5, perUserPeriod: 'week',
    }), '本月累计注数');
    const drawId = `dr-${Date.now()}`;
    // 直接造两条按期条目(模拟按期判定已推进过),再走冲正
    for (const uid of [g.u.id]) {
      await prisma.promoProgressEntry.create({
        data: {
          tenantId: g.t.id, ruleId: rG.id, userId: uid, anchor: drawAnchor(drawId),
          effect: 'hit', windowKey: '-', amountCents: 5_000n,
        },
      });
      await prisma.promoProgress.create({
        data: { tenantId: g.t.id, ruleId: rG.id, userId: uid, windowKey: '-', count: 7, amountCents: 20_000n },
      });
    }
    const rev = await reverseProgressForAnchor({ tenantId: g.t.id, anchor: drawAnchor(drawId) });
    assert.equal(rev.entries, 1, '要认出这一期产生的条目');
    assert.equal(rev.decremented, 1, '累计类走扣减分支');
    const after = await prisma.promoProgress.findFirst({ where: { tenantId: g.t.id, ruleId: rG.id } });
    assert.equal(after?.count, 6, '次数退一格');
    assert.equal(after?.amountCents, 15_000n, '**金额也要退**(20000 − 5000)—— 只退次数的话累计额只涨不退');
    assert.equal(
      await prisma.promoProgressEntry.count({ where: { tenantId: g.t.id, anchor: drawAnchor(drawId) } }), 0,
      '条目要删干净,否则重复冲正会退两遍',
    );
    ok('冲正:按期锚认得出 + 次数与金额同步回退 + 条目清空');

    // ── ⑧ 恢复启用清零在途进度(发现⑨)────────────────────────────────────
    // 暂停期间事件不评估 →「清零」被漏掉;恢复后拿陈旧连胜领奖是超发。
    const h = await mkTenant('resume');
    const rH = await mkRule(h.t.id, challengeSpec('challenge_winStreak', {
      game: 'dice', target: 3, minBetUsd: 1, amountUsd: 20, perUserMax: 10, perUserPeriod: 'lifetime',
    }), '连中三次');
    await feed(betEv(h.t.id, h.u.id, 'r1', 200, 400));
    await feed(betEv(h.t.id, h.u.id, 'r2', 200, 400));
    assert.equal(await progressOf(h.t.id, rH.id, h.u.id), 2, '暂停前已攒到 2');
    await transitionPromoRule(h.t.id, rH.id, 'PAUSED');
    const resumed = await transitionPromoRule(h.t.id, rH.id, 'ACTIVE');
    assert.equal(await progressOf(h.t.id, rH.id, h.u.id), 0, '**恢复启用必须清零在途进度**');
    assert.equal(resumed.progressCleared, 1, '清零人数要如实回给运营 —— 否则客诉时查不出原因');
    _clearPromoRuleCacheForTest();
    await feed(betEv(h.t.id, h.u.id, 'r3', 200, 400));
    assert.equal(await grantsOf(h.t.id, rH.id, h.u.id), 0, '恢复后第一次赢只能算 1/3,不能拿暂停前的连胜领奖');
    ok('恢复启用:在途进度清零 + 清零人数回报 + 不能用陈旧连胜领奖');

    // ── ⑨ 六合彩按期判定:逐注事件必须跳过(否则同一期算两遍)──────────────
    const i = await mkTenant('hk6');
    const rI = await mkRule(i.t.id, challengeSpec('challenge_winStreak', {
      game: 'hk6:tema', target: 2, minBetUsd: 1, amountUsd: 50, perUserMax: 10, perUserPeriod: 'lifetime',
    }), '连中特码');
    for (const rid of ['k1', 'k2', 'k3']) {
      await feed(betEv(i.t.id, i.u.id, rid, 200, 4000, 'hk6:tema'));
    }
    assert.equal(await progressOf(i.t.id, rI.id, i.u.id), 0, '**六合彩逐注事件不该推进进度** —— 它按期判定');
    assert.equal(await grantsOf(i.t.id, rI.id, i.u.id), 0, '逐注推进的话同一期会被算两遍');
    ok('六合彩:逐注 bet.settled 被按期单位主动跳过(与 lottery.settled 订阅互补)');

    console.log(`\n✅ 游戏挑战活动 E2E 通过(${passed} 组断言)\n`);
  } finally {
    for (const id of created) await cleanup(id);
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
