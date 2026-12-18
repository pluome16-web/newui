// 六合彩「期次数据报表」E2E(betting_test 专用,服务层直调)。
// PRD docs/prd/2026-09-17-lottery-draw-report.md §4。
//
// 为什么直调读侧函数而不走 HTTP:接口层只多 zod 与 `adminScope`(与敞口看板同一处理,见 e2e-lottery-exposure 头注),
// 承重的是取数口径 —— 合计三方相等、归属日、冲正 / 作废 / 未结算、包号、分页、隔离。
//
// 场景:同一租户五期,**全部经真实下注 → 封盘 → 录号 → 审核 → lottery-tick 结算**(不直写注单状态):
//   D1 已结算(特码 07):p1 押 07 中奖 · p2 两面「大」输 + 正码 03 中 · p3 连码二全中中 + 39 号均摊 + 一个重注号(不是包号)
//        + 一注撤单 · p4 均摊 40 个特码号(包号);
//   D2 已结算(特码 49):p1 两面「大」和局 · p4 再包号一次;
//   D3 结算后整期冲正 · D4 在售时作废 · D5 在售未结算。
// 收尾挂在「建出来」那一刻(`trackTenant`),正常跑完与异常两条出口都由 `runE2E` 清。

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { lotteryDayOf, demoYearMappings } from '../src/lib/lotteryConfig';
import {
  saveLotteryConfig, createDraw, publishDraw, placeBets, cancelBet, closeDueDraws, enterDraw, reviewDraw,
  runLotteryTick, voidDraw,
} from '../src/lib/lottery';
import {
  drawReportOverview, drawReportPlays, drawReportPlayers, drawReportDetail, findDrawByIssue, resolveRange, LotteryReportError,
} from '../src/lib/lotteryDrawReport';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const pad = (n: number) => String(n).padStart(2, '0');

async function seedTenant(label: string) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const tenant = await prisma.tenant.create({ data: { slug: `lot-rep-${label}-${stamp}`, name: `Lottery draw report · ${label}` } });
  trackTenant(tenant.id);
  const players: { id: string; username: string }[] = [];
  for (const n of ['p1', 'p2', 'p3', 'p4']) {
    const u = await prisma.user.create({ data: { tenantId: tenant.id, username: `lot-rep-${n}-${stamp}`, passwordHash: 'x'.repeat(60) } });
    await prisma.$transaction(async (tx) => {
      const acc = await getOrCreateAccount(tx, { tenantId: tenant.id, type: 'USER', currency: 'USD', userId: u.id });
      const ext = await getOrCreateAccount(tx, { tenantId: tenant.id, type: 'EXTERNAL', currency: 'USD' });
      await postJournal(tx, {
        repeatable: '期次数据报表 E2E 夹具:每轮自建租户,跑完整个删掉', tenantId: tenant.id, type: 'DEPOSIT',
        reference: `seed:${u.id}`, postings: [{ account: ext, amount: -1_000_000n }, { account: acc, amount: 1_000_000n }],
      });
    });
    players.push({ id: u.id, username: u.username });
  }
  await saveLotteryConfig(tenant.id, { enabled: true, yearMappings: demoYearMappings() });
  return { tid: tenant.id, players };
}

async function main() {
  let passed = 0;
  const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
  const { tid, players: [p1, p2, p3, p4] } = await seedTenant('main');
  // 五期共用一个开奖日期 `drawDay` = 香港「明天」,下面所有区间都按它取。
  // 两条约束要同时成立:① 五期同一天(区间断言按一天取);② `createDraw` 要求开奖日期不早于封盘那天,
  // 而封盘 = 「现在 + 1 小时」。原来钉的是香港「今天」,只满足 ①:23 点后封盘落到明天,建期直接被拒,
  // 每天香港 23:00–24:00 必红(2026-09-18 23:48 实撞)。取「明天」对一天里任何时刻都成立 ——
  // 封盘那天最晚就是明天,除非整套跑超过 23 小时。时钟维度,纪律表「时钟 = 此刻」那一行。
  const drawDay = lotteryDayOf(new Date(Date.now() + 86_400_000));

  const openDraw = async (issue: string) => {
    const closeAt = new Date(Date.now() + 3_600_000);
    assert.ok(lotteryDayOf(closeAt) <= drawDay, `前置断言:${issue} 封盘那天不应晚于开奖日期 ${drawDay}`);
    const d = await createDraw(tid, { issue, drawDate: drawDay, closeAt });
    await publishDraw(tid, d.id, 'fixture-A');
    assert.equal((await prisma.lotteryDraw.findFirstOrThrow({ where: { id: d.id, tenantId: tid } })).status, 'OPEN', `前置断言:${issue} 应在售`);
    return d;
  };
  /** 分批下特码(一次提交最多 10 个号)。 */
  const temaSpread = async (userId: string, drawId: string, nums: number[], amountOf: (n: number) => bigint) => {
    for (let i = 0; i < nums.length; i += 10) {
      await placeBets({ tenantId: tid, userId, drawId, play: 'tema', entries: nums.slice(i, i + 10).map((n) => ({ option: pad(n), amountCents: amountOf(n) })) });
    }
  };
  const settle = async (drawId: string, normals: number[], special: number) => {
    await prisma.lotteryDraw.update({ where: { id: drawId }, data: { closeAt: new Date(Date.now() - 1000) } });
    await closeDueDraws(tid);
    await enterDraw(tid, 'fixture-A', drawId, { normals, special });
    await reviewDraw(tid, 'fixture-B', drawId);
    await runLotteryTick(new Date());
    assert.equal((await prisma.lotteryDraw.findFirstOrThrow({ where: { id: drawId, tenantId: tid } })).status, 'SETTLED', '前置断言:tick 之后应已结算');
  };

  // ── D1 ────────────────────────────────────────────────────────────────
  const D1 = await openDraw('REP-001');
  await placeBets({ tenantId: tid, userId: p1.id, drawId: D1.id, play: 'tema', entries: [{ option: '07', amountCents: 1000n }] });
  await placeBets({ tenantId: tid, userId: p2.id, drawId: D1.id, play: 'liangmian', entries: [{ option: 'BIG', amountCents: 2000n }] });
  await placeBets({ tenantId: tid, userId: p2.id, drawId: D1.id, play: 'zhengma', entries: [{ option: '03', amountCents: 500n }] });
  await placeBets({ tenantId: tid, userId: p3.id, drawId: D1.id, play: 'lianma', entries: [{ option: '2ALL:01+02', amountCents: 200n }] });
  // p3:39 个号各 $1 + 48 号 $4.83 → 覆盖 40 个号,但 48 号占 11.0% → 不是包号
  await temaSpread(p3.id, D1.id, Array.from({ length: 39 }, (_, i) => i + 9), () => 100n);
  await placeBets({ tenantId: tid, userId: p3.id, drawId: D1.id, play: 'tema', entries: [{ option: '48', amountCents: 483n }] });
  const cxl = await placeBets({ tenantId: tid, userId: p3.id, drawId: D1.id, play: 'tema', entries: [{ option: '49', amountCents: 900n }] });
  await cancelBet(tid, p3.id, (await prisma.lotteryBet.findFirstOrThrow({ where: { tenantId: tid, groupId: cxl.groupId } })).id);
  // p4:08..47 共 40 个号各 $1 → 包号
  await temaSpread(p4.id, D1.id, Array.from({ length: 40 }, (_, i) => i + 8), () => 100n);
  await settle(D1.id, [1, 2, 3, 4, 5, 6], 7);

  // ── D2:特码 49 → 两面和局;p4 再包号 ───────────────────────────────────────
  const D2 = await openDraw('REP-002');
  await placeBets({ tenantId: tid, userId: p1.id, drawId: D2.id, play: 'liangmian', entries: [{ option: 'BIG', amountCents: 1500n }] });
  await temaSpread(p4.id, D2.id, Array.from({ length: 45 }, (_, i) => i + 1), () => 100n);
  await settle(D2.id, [10, 11, 12, 13, 14, 15], 49);
  assert.equal(await prisma.lotteryBet.count({ where: { tenantId: tid, drawId: D2.id, status: 'DRAWN' } }), 1, '前置断言:D2 两面应和局');

  // ── D3 冲正 · D4 作废 · D5 在售 ─────────────────────────────────────────
  const D3 = await openDraw('REP-003');
  await placeBets({ tenantId: tid, userId: p2.id, drawId: D3.id, play: 'tema', entries: [{ option: '10', amountCents: 3000n }] });
  await settle(D3.id, [21, 22, 23, 24, 25, 26], 10);
  // ⚠️ 「整期冲正」入口(`reverseSettledDraw`)已于 2026-09-22 下线,直接调不到了。
  // 这里只需要报表把 REVERSED 状态的期次按「不给结算数据」处理(见 `lotteryDrawReport.ts`
  // 的 `status === 'SETTLED'` 判据),所以直接把期次状态改成 REVERSED 来模拟存量冲正数据,
  // 不必重放整条冲正流程(退款 / 反转经验 / 通知都不是这份报表 E2E 要验的东西)。
  await prisma.lotteryDraw.update({ where: { id: D3.id }, data: { status: 'REVERSED' } });
  const D4 = await openDraw('REP-004');
  await placeBets({ tenantId: tid, userId: p2.id, drawId: D4.id, play: 'tema', entries: [{ option: '11', amountCents: 700n }] });
  await voidDraw(tid, D4.id, { reason: '期次数据报表 E2E:模拟官方延期' });
  const D5 = await openDraw('REP-005');
  await placeBets({ tenantId: tid, userId: p1.id, drawId: D5.id, play: 'tema', entries: [{ option: '12', amountCents: 800n }] });

  const range = { from: drawDay, to: drawDay };

  // ── ① 合计三方相等(期次落库值 = 按玩法聚合 = 按玩家聚合),独立对照 = 直接对注单求和 ───────────
  const truth = await prisma.lotteryBet.aggregate({
    where: { tenantId: tid, drawId: { in: [D1.id, D2.id] }, status: { in: ['WON', 'LOST', 'DRAWN'] } },
    _sum: { amountCents: true, payoutCents: true },
  });
  const ov = await drawReportOverview(tid, range);
  assert.equal(ov.totals.draws, 2, '只算两期已结算');
  assert.equal(ov.totals.betCents, truth._sum.amountCents, '汇总有效投注 = 注单求和(撤单 $9 不算)');
  assert.equal(ov.totals.payoutCents, truth._sum.payoutCents, '汇总派彩 = 注单求和(和局退本金算派彩)');
  const plays = await drawReportPlays(tid, range);
  assert.equal(plays.rows.reduce((s, r) => s + r.stakeCents, 0n), ov.totals.betCents, '玩法合计投注 = 汇总');
  assert.equal(plays.rows.reduce((s, r) => s + r.payoutCents, 0n), ov.totals.payoutCents, '玩法合计派彩 = 汇总');
  let stake = 0n; let payout = 0n; const seen: string[] = [];
  for (let page = 1; ; page++) {
    const pg = await drawReportPlayers(tid, range, { sort: 'turnover', page, pageSize: 3 });
    if (page === 1) assert.equal(pg.total, 4, '四名玩家都有有效注');
    for (const r of pg.rows) { stake += r.stakeCents; payout += r.payoutCents; seen.push(r.userId); }
    if (pg.rows.length < 3) break;
  }
  assert.equal(seen.length, 4); assert.equal(new Set(seen).size, 4, '翻页出现重复');
  assert.equal(stake, ov.totals.betCents, '玩家合计投注 = 汇总');
  assert.equal(payout, ov.totals.payoutCents, '玩家合计派彩 = 汇总');
  ok(`合计三方相等:投注 ${ov.totals.betCents} 分 / 派彩 ${ov.totals.payoutCents} 分;玩家每页 3 条翻完 4 人不重不漏`);

  // ── ② 冲正 / 作废 / 未结算 ───────────────────────────────────────────────
  assert.deepEqual(ov.notes, { reversed: 1, voided: 1, unsettled: 1 });
  const rowOf = (id: string) => ov.draws.find((d) => d.id === id);
  assert.equal(rowOf(D3.id)?.status, 'REVERSED'); assert.equal(rowOf(D3.id)?.betCents, null, '冲正期金额显示「—」');
  assert.equal(rowOf(D4.id)?.status, 'VOIDED'); assert.equal(rowOf(D4.id)?.pnlCents, null);
  assert.equal(rowOf(D5.id), undefined, '未结算的期不列');
  assert.equal(ov.trend.length, 2, '趋势只画已结算期');
  assert.deepEqual(ov.trend.map((t) => t.issue), ['REP-001', 'REP-002'], '趋势按期号升序');
  ok('冲正 / 作废列出但不计入合计,未结算不列只计数,趋势只画已结算期');

  // ── ③ 特码名次 · 开奖运气 · 包号 ─────────────────────────────────────────
  const r1 = rowOf(D1.id)!; const r2 = rowOf(D2.id)!;
  assert.equal(r1.specialRank, 1, 'D1 开出 07 = p1 重注的号,特码类最坏');
  assert.ok((r1.luckCents ?? 0n) < 0n, 'D1 开出最坏号,开奖运气为负');
  assert.equal(r1.packagers, 1, 'D1 只有 p4 是包号(p3 有一个号占 11%)');
  assert.equal(r2.packagers, 1);
  assert.equal(r1.players, 4); assert.equal(r2.players, 2);
  const byPkg = await drawReportPlayers(tid, range, { sort: 'package', page: 1, pageSize: 2 });
  assert.equal(byPkg.rows[0].userId, p4.id); assert.equal(byPkg.rows[0].packageDraws, 2, 'p4 两期都包号');
  assert.equal(byPkg.rows.length, 2, '包号的人排完,后面按投注额接上');
  const byPkg2 = await drawReportPlayers(tid, range, { sort: 'package', page: 2, pageSize: 2 });
  assert.equal(new Set([...byPkg.rows, ...byPkg2.rows].map((r) => r.userId)).size, 4, '按包号排序翻页也不重不漏');
  ok('D1 特码名次第 1、开奖运气为负;包号只认 p4(均摊 40 号),p3(一号占 11%)不算;按包号排序翻页不重不漏');

  // ── ④ 玩法判定 ───────────────────────────────────────────────────────────
  const playOf = (p: string) => plays.rows.find((r) => r.play === p)!;
  assert.equal(playOf('lianma').oddsVerdict, 'na'); assert.equal(playOf('lianma').deviationVerdict, 'na');
  assert.equal(playOf('lianma').theoryBps, null, '组合族不算理论值');
  assert.equal(playOf('tema').oddsVerdict, 'ok', '特码默认赔率 48.995 不标');
  assert.ok(playOf('tema').theoryBps! >= 9990 && playOf('tema').theoryBps! <= 10000);
  assert.ok(['normal', 'high', 'low'].includes(playOf('tema').deviationVerdict));
  ok(`组合族两个判定都「不计算」;特码理论派彩率 ${playOf('tema').theoryBps} 万分比不标`);

  // ── ⑤ 单期复盘 ───────────────────────────────────────────────────────────
  const det = await drawReportDetail(tid, D1.id);
  assert.ok(det.settled, 'D1 应有复盘数据');
  assert.equal(det.settled!.special?.rank, 1); assert.equal(det.settled!.special?.actual?.n, 7);
  assert.equal(det.settled!.special?.heat.length, 49);
  assert.deepEqual(det.settled!.packagers.map((p) => [p.userId, p.covered]), [[p4.id, 40]]);
  assert.equal(det.settled!.plays.reduce((s, r) => s + r.stakeCents, 0n), r1.betCents, '单期玩法合计 = 期次行');
  assert.ok(det.settled!.topPayout.every((t) => t.payoutCents > 0n), '中奖榜只列有派彩的人');
  assert.equal((await drawReportDetail(tid, D3.id)).settled, null, '冲正期不给复盘数据');
  assert.equal((await findDrawByIssue(tid, 'REP-002'))?.id, D2.id);
  assert.equal(await findDrawByIssue(tid, 'NOPE-999'), null);
  ok('单期复盘:名次、49 格、包号名单、玩法合计与期次行一致;冲正期无复盘;期号查期次');

  // ── ⑥ 归属日:按开奖日期,结算时间与冲正不改归属;存量空值按封盘那天(香港) ───────────────
  await prisma.lotteryDraw.update({ where: { id: D2.id }, data: { settledAt: new Date(Date.now() + 3 * 86_400_000) } });
  assert.equal((await drawReportOverview(tid, range)).totals.draws, 2, '结算时间挪到三天后,D2 仍归开奖日期那天');
  // 封盘时刻取「开奖日前一天的香港中午」= UTC 前一天 04:00:落在取数时放宽的那一天窗口里(数据库粗筛放得进来),
  // 只有按 `drawDateOrFallback` 精确归日才会把它排出开奖日 —— 取两天前的话粗筛就挡掉了,那道精确过滤走不到(证伪实测)。
  const dayBefore = new Date(Date.parse(`${drawDay}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const closeDayBeforeNoonHk = new Date(`${dayBefore}T04:00:00Z`);
  await prisma.lotteryDraw.update({ where: { id: D1.id }, data: { drawDate: null, closeAt: closeDayBeforeNoonHk } });
  assert.equal((await drawReportOverview(tid, range)).totals.draws, 1, 'D1 开奖日期清空、封盘在开奖日前一天中午 → 不再归开奖日');
  const back = lotteryDayOf(closeDayBeforeNoonHk);
  assert.equal(back, dayBefore, '前置断言:封盘时刻按香港日历应是开奖日前一天');
  const old = await drawReportOverview(tid, { from: back, to: back });
  assert.equal(old.totals.draws, 1); assert.equal(old.draws[0].id, D1.id); assert.equal(old.draws[0].drawDate, back);
  ok(`归属按开奖日期:结算时间改了不换天;开奖日期为空的按封盘那天(${back})归属`);

  // ── ⑦ 区间校验 · 跨租户 ─────────────────────────────────────────────────
  assert.throws(() => resolveRange({ from: '2026-01-01', to: '2027-01-05' }), (e) => e instanceof LotteryReportError && /366/.test(e.message));
  assert.throws(() => resolveRange({ from: '2026-03-02', to: '2026-03-01' }), LotteryReportError);
  const other = await seedTenant('other');
  assert.equal((await drawReportOverview(other.tid, range)).totals.draws, 0, '别的租户看不到这些期次');
  await assert.rejects(drawReportDetail(other.tid, D2.id), (e) => e instanceof LotteryReportError && /期次不存在/.test(e.message));
  assert.equal(await findDrawByIssue(other.tid, 'REP-002'), null);
  assert.equal((await drawReportPlayers(other.tid, range, { sort: 'turnover', page: 1, pageSize: 20 })).total, 0);
  ok('区间超 366 天 / 先后颠倒被拒;跨租户看不到期次、单期、期号与玩家');

  console.log(`\n期次数据报表 E2E:${passed} 组通过`);
}

runE2E(main, '期次数据报表 E2E');
