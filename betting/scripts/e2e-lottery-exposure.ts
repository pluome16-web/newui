// 六合彩「盘中敞口看板按玩法族」E2E(betting_test 专用,服务层直调)。
// PRD docs/prd/2026-09-17-lottery-exposure-by-family.md §8。
//
// 为什么直调 `drawExposure` / `drawExposureOptions` 而不走 HTTP:接口层只多一道 zod 与权限(与改前同一个
// `adminScope`),而承重的是取数 + 期次选择 + 口径;HTTP 条目只在有人手动起了 :3101 实例时才跑
// (聚合器里那段注释记着「停跑四天没人发现」的现场),直调条目无条件跑。
//
// 场景:同一租户两期 ——
//   A 期:下三族注单后**封盘**(已封盘待开奖),其中一个重大项被一名玩家占满、一个正码到上限 80%、一组三中二;
//   B 期:A 封盘后开盘(**排队的下一期已开盘、同时有一期封盘待开奖** —— PRD 审核查出的那个形态)。
// 钉:默认看在售期 · 可选清单含封盘期 · 按 id 取封盘期 · 族注额之和 · 正码族精确最坏 · 三中二按中三档 ·
//     三条预警 · 全部投注项逐页取完不重不漏 · 撤单不计 · 已录号「不再显示」· 跨租户「不再显示」且不带注额。
// 收尾挂在「建出来」那一刻(`trackTenant`),正常跑完与异常两条出口都由 `runE2E` 清。

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { lotteryDayOf, demoYearMappings } from '../src/lib/lotteryConfig';
import { saveLotteryConfig, createDraw, publishDraw, placeBets, cancelBet, closeDueDraws, enterDraw } from '../src/lib/lottery';
import { drawExposure, drawExposureOptions } from '../src/lib/lotteryReports';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

async function seedTenant(label: string) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const tenant = await prisma.tenant.create({ data: { slug: `lot-exp-${label}-${stamp}`, name: `Lottery exposure · ${label}` } });
  trackTenant(tenant.id);
  const players: { id: string; username: string }[] = [];
  for (const n of ['p1', 'p2', 'p3']) {
    const u = await prisma.user.create({ data: { tenantId: tenant.id, username: `lot-exp-${n}-${stamp}`, passwordHash: 'x'.repeat(60) } });
    await prisma.$transaction(async (tx) => {
      const acc = await getOrCreateAccount(tx, { tenantId: tenant.id, type: 'USER', currency: 'USD', userId: u.id });
      const ext = await getOrCreateAccount(tx, { tenantId: tenant.id, type: 'EXTERNAL', currency: 'USD' });
      await postJournal(tx, {
        repeatable: '敞口看板 E2E 夹具:每轮自建租户,跑完整个删掉', tenantId: tenant.id, type: 'DEPOSIT',
        reference: `seed:${u.id}`, postings: [{ account: ext, amount: -1_000_000n }, { account: acc, amount: 1_000_000n }],
      });
    });
    players.push({ id: u.id, username: u.username });
  }
  await saveLotteryConfig(tenant.id, { enabled: true, yearMappings: demoYearMappings() });
  return { tid: tenant.id, players };
}

type Exposure = Awaited<ReturnType<typeof drawExposure>>;
type FullExposure = Extract<Exposure, { totalStakeCents: bigint }>;
/** 看得到敞口的那一种返回形状;拿到「不再显示」就当场炸并说清是哪一期。 */
function full(x: Exposure, label: string): FullExposure {
  assert.ok('totalStakeCents' in x, `${label}:应能看到敞口,实为「${x.unavailable?.message ?? '空态'}」`);
  return x as FullExposure;
}

async function main() {
  let passed = 0;
  const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
  const { tid, players: [p1, p2, p3] } = await seedTenant('main');

  // ── A 期:三族注单,然后封盘 ────────────────────────────────────────────
  const soon = new Date(Date.now() + 60_000);
  const A = await createDraw(tid, { issue: 'EXP-A', drawDate: lotteryDayOf(soon), closeAt: soon });
  // 正码配单选项上限 $10(快照里改,与建期冻结的口径一致),下面押 $8 = 80%
  const snap = (await prisma.lotteryDraw.findFirstOrThrow({ where: { id: A.id, tenantId: tid }, select: { plays: true } })).plays as Record<string, Record<string, unknown>>;
  snap.zhengma = { ...snap.zhengma, maxOptionCents: 1000 };
  await prisma.lotteryDraw.update({ where: { id: A.id }, data: { plays: snap as never } });
  await publishDraw(tid, A.id, 'fixture-A');

  await placeBets({ tenantId: tid, userId: p1.id, drawId: A.id, play: 'tema', entries: [{ option: '07', amountCents: 5000n }] });
  await placeBets({ tenantId: tid, userId: p2.id, drawId: A.id, play: 'tema', entries: [{ option: '07', amountCents: 100n }, { option: '12', amountCents: 300n }] });
  await placeBets({ tenantId: tid, userId: p2.id, drawId: A.id, play: 'texiao', entries: [{ option: 'HORSE', amountCents: 400n }] });
  await placeBets({ tenantId: tid, userId: p2.id, drawId: A.id, play: 'zhengma', entries: [{ option: '01', amountCents: 800n }] });
  await placeBets({ tenantId: tid, userId: p3.id, drawId: A.id, play: 'zhengmate', entries: [{ option: 'P1:05', amountCents: 100n }] });
  await placeBets({ tenantId: tid, userId: p3.id, drawId: A.id, play: 'lianma', entries: [{ option: '3OF2:02+03+04', amountCents: 200n }] });
  const canceled = await placeBets({ tenantId: tid, userId: p3.id, drawId: A.id, play: 'tema', entries: [{ option: '30', amountCents: 9000n }] });
  const cancelRow = await prisma.lotteryBet.findFirstOrThrow({ where: { tenantId: tid, groupId: canceled.groupId } });
  await cancelBet(tid, p3.id, cancelRow.id);

  await prisma.lotteryDraw.update({ where: { id: A.id }, data: { closeAt: new Date(Date.now() - 1000) } });
  await closeDueDraws(tid);
  assert.equal((await prisma.lotteryDraw.findFirstOrThrow({ where: { id: A.id, tenantId: tid } })).status, 'CLOSED', '前置断言:A 期应已封盘');

  // ── B 期:A 封盘后开盘;一注 40 分钟前、一注刚下(封盘前突增) ───────────────
  const tomorrow = new Date(Date.now() + 86_400_000);
  const B = await createDraw(tid, { issue: 'EXP-B', drawDate: lotteryDayOf(tomorrow), closeAt: tomorrow });
  await publishDraw(tid, B.id, 'fixture-A');
  assert.equal((await prisma.lotteryDraw.findFirstOrThrow({ where: { id: B.id, tenantId: tid } })).status, 'OPEN', '前置断言:B 期应在售');
  const oldB = await placeBets({ tenantId: tid, userId: p1.id, drawId: B.id, play: 'tema', entries: [{ option: '09', amountCents: 100n }] });
  await prisma.lotteryBet.updateMany({ where: { tenantId: tid, groupId: oldB.groupId }, data: { createdAt: new Date(Date.now() - 40 * 60_000) } });
  await placeBets({ tenantId: tid, userId: p1.id, drawId: B.id, play: 'tema', entries: [{ option: '09', amountCents: 200n }] });

  // ── ① 期次选择 ──────────────────────────────────────────────────────────
  const def = await drawExposure(tid);
  assert.equal(def.draw?.id, B.id, '默认应看在售期 B');
  assert.deepEqual(def.draws.map((d) => d.issue), ['EXP-A', 'EXP-B'], '可选清单 = 在售 + 已封盘待开奖,按封盘时间升序');
  assert.equal(def.defaultDrawId, B.id);
  ok('排队的下一期已开盘、A 期封盘待开奖:默认看在售期 B,可选清单里有 A');

  // ── ② A 期:族注额、正码族精确最坏、组合族排行 ─────────────────────────────
  const a = full(await drawExposure(tid, A.id), 'A 期');
  assert.equal(a.draw?.id, A.id, '按 id 取封盘期,不重套默认规则');
  assert.equal(a.draw?.status, 'CLOSED');
  const expectTotal = 5000n + 100n + 300n + 400n + 800n + 100n + 200n;
  assert.equal(a.totalStakeCents, expectTotal, '总注额只算有效注(撤单那 $90 不算)');
  assert.equal(a.draw?.betCount, 7);
  assert.equal(a.draw?.bettors, 3);
  const fam = Object.fromEntries((a.families ?? []).map((f) => [f.family, f]));
  assert.equal((a.families ?? []).reduce((s, f) => s + f.stakeCents, 0n), expectTotal, '三族注额之和 = 总注额(逐分)');
  assert.equal(fam.special.stakeCents, 5800n); assert.equal(fam.normal.stakeCents, 900n); assert.equal(fam.combo.stakeCents, 200n);
  ok(`A 期总注额 ${expectTotal} 分 = 特码族 5800 + 正码族 900 + 组合族 200;撤单不计;7 注 3 人`);

  const bets = await prisma.lotteryBet.findMany({ where: { tenantId: tid, drawId: A.id, status: 'PENDING' }, select: { play: true, option: true, oddsMilli: true, amountCents: true, detail: true } });
  const odds = (play: string, option: string) => bets.find((b) => b.play === play && b.option === option)!;
  const zmPay = (800n * BigInt(odds('zhengma', '01').oddsMilli)) / 1000n;
  const zmtPay = (100n * BigInt(odds('zhengmate', 'P1:05').oddsMilli)) / 1000n;
  assert.equal(a.normal?.worst?.payoutCents, zmPay + zmtPay, '正码族最坏 = 正码 01 与正一 05 同时开出');
  assert.deepEqual(a.normal?.worst?.numbers, [5, 1, 2, 3, 4, 6], '最怕开法:正一 05,其余位字典序最小');
  assert.deepEqual(fam.normal.worstNormals?.map((h) => [h.position, h.number]), [[1, 5], [2, 1]], '概览只列要赔钱的两位,补位号不列');
  assert.equal(fam.normal.worstNetCents, 900n - zmPay - zmtPay);
  const temaPay = (5100n * BigInt(odds('tema', '07').oddsMilli)) / 1000n;
  assert.equal(fam.special.worstSpecial, 7, '特码族最怕开 07');
  assert.ok((fam.special.worstPayoutCents ?? 0n) >= temaPay, '特码 07 的赔付至少是两注特码之和(特肖若同号还会叠加)');
  ok(`正码族最坏赔付 ${zmPay + zmtPay} 分(正一 05 · 01 · …);特码族最怕开 07`);

  const lm = odds('lianma', '3OF2:02+03+04');
  const odds3 = Number((lm.detail as Record<string, unknown>).odds3);
  assert.ok(odds3 > lm.oddsMilli, '前置断言:三中二中三档赔率应高于注单上的中二档');
  assert.equal(a.combo?.count, 1);
  assert.equal(a.combo?.top[0].maxPayoutCents, (200n * BigInt(odds3)) / 1000n, '三中二最高赔付按中三档');
  assert.equal(fam.combo.worstPayoutCents, null, '组合族不计算最坏');
  ok(`组合族:三中二最高赔付按中三档 ${odds3 / 1000} 倍;组合族最坏不计算`);

  // ── ③ 预警 ──────────────────────────────────────────────────────────────
  const alertOf = (opt: string) => (a.alerts ?? []).find((x) => x.option === opt);
  assert.deepEqual(alertOf('07')?.kinds, ['concentrated'], '特码 07:重大项 + p1 占 98% → 单人集中');
  assert.equal(alertOf('07')?.topUsername, p1.username, '单人集中要显示账号');
  assert.deepEqual(alertOf('01')?.kinds, ['capNearFull'], '正码 01:上限 $10 已接 $8 → 上限将满');
  assert.equal(alertOf('01')?.topUsername, null, '不是单人集中就不带账号');
  assert.ok(!(a.alerts ?? []).some((x) => x.kinds.includes('surge')), '已封盘期不判封盘前突增');
  const b = full(await drawExposure(tid, B.id), 'B 期');
  assert.deepEqual(b.alerts?.find((x) => x.option === '09')?.kinds, ['concentrated', 'surge'], 'B 期特码 09:最近 10 分钟 $2 / $3,首注 40 分钟前 → 封盘前突增');
  ok('预警:单人集中带账号、上限将满、封盘期不判突增、在售期突增');

  // ── ④ 全部投注项:逐页取完不重不漏;筛选在全量上 ───────────────────────────
  const seen: string[] = [];
  let total = -1;
  for (let page = 1; page <= 10; page++) {
    const r = await drawExposureOptions(tid, A.id, { page, pageSize: 2 });
    total = r.total;
    seen.push(...r.rows.map((x) => `${x.play}|${x.option}`));
    if (r.rows.length < 2) break;
  }
  const distinct = new Set(bets.map((x) => `${x.play}|${x.option}`));
  assert.equal(total, distinct.size, '总数 = 去重后的投注项数');
  assert.equal(seen.length, distinct.size); assert.equal(new Set(seen).size, distinct.size, '逐页取完出现重复');
  assert.equal((await drawExposureOptions(tid, A.id, { family: 'normal', page: 1, pageSize: 20 })).total, 2);
  assert.equal((await drawExposureOptions(tid, A.id, { q: '三中二', page: 1, pageSize: 20 })).total, 1);
  assert.ok(!('topUserId' in (await drawExposureOptions(tid, A.id, { page: 1, pageSize: 1 })).rows[0]), '全部投注项不下发玩家 id');
  ok(`全部投注项:每页 2 条翻完 ${distinct.size} 项不重不漏;族筛选与搜索在全量上`);

  // ── ⑤ 跨租户 & 已录号 ────────────────────────────────────────────────────
  const other = await seedTenant('other');
  const cross = await drawExposure(other.tid, A.id);
  assert.equal(cross.draw, null);
  assert.match(cross.unavailable?.message ?? '', /找不到/);
  assert.ok(!('totalStakeCents' in cross), '跨租户不许带任何注额');
  const crossOpt = await drawExposureOptions(other.tid, A.id, { page: 1, pageSize: 20 });
  assert.equal(crossOpt.total, 0); assert.match(crossOpt.unavailable?.message ?? '', /找不到/);
  ok('跨租户传 A 期 id:两个视图都返回「敞口不再显示」且不带注额');

  await enterDraw(tid, 'fixture-A', A.id, { normals: [1, 2, 3, 4, 5, 6], special: 7 });
  const entered = await drawExposure(tid, A.id);
  assert.equal(entered.draw, null);
  assert.match(entered.unavailable?.message ?? '', /已录入开奖号码/);
  assert.equal(entered.defaultDrawId, B.id, '「切换到默认期次」应指向在售期 B');
  assert.ok(!entered.draws.some((d) => d.id === A.id), '已录号的期次不再进可选清单');
  ok('A 期录号后:按 id 取返回「已录入开奖号码,敞口不再显示」,清单里没有它,默认期次仍是 B');

  console.log(`\n盘中敞口看板 E2E:${passed} 组通过`);
}

runE2E(main, '盘中敞口看板 E2E');
