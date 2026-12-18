// 六合彩「修改期次」(官方延期)与「开盘前作废让出期号」服务层 E2E(betting_test 专用)。
// PRD docs/prd/2026-09-24-lottery-draw-reschedule.md。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-lottery-reschedule.ts(回归聚合器 `npm run test:rewards` 也会跑)。
//
// 纯层的口径(哪个状态能改哪几项、跨生肖年、重开条件)在 `test/lotteryReschedule.test.ts` 喂数据跑;
// 这里钉的是**真库上的效果**:落库值、状态跃迁、彩种锁下的「同时只卖一期」、重开后下注 / 撤单走得通且账本相抵、
// 期号唯一约束换成 (期号, 占位) 之后「开盘前作废可重建、开盘后作废不可」、跨租户够不着。
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { lotteryDayOf, demoYearMappings } from '../src/lib/lotteryConfig';
import {
  saveLotteryConfig, createDraw, publishDraw, placeBets, cancelBet, voidDraw, rescheduleDraw, closeDueDraws,
} from '../src/lib/lottery';
import { requestDrawVoid, withdrawDrawVoid } from '../src/lib/lotteryVoidApproval';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const CENTS = (d: number) => BigInt(Math.round(d * 100));
const H = 3600_000;
const ACTOR = 'e2e-reschedule@e2e.local';

async function main() {
  let passed = 0;
  const ok = (m: string) => { passed++; console.log('  ✓', m); };

  const slug = `lot-resched-${Date.now()}`;
  const tenant = await prisma.tenant.create({ data: { slug, name: 'Lottery Reschedule E2E' } });
  const tid = tenant.id;
  trackTenant(tid);
  // 年映射:今年马年、明年 1 月 1 日起羊年(`demoYearMappings`)—— 跨年那几条用例靠它。
  await saveLotteryConfig(tid, { enabled: true, yearMappings: demoYearMappings() });
  const thisYear = Number(lotteryDayOf(new Date()).slice(0, 4));
  const nextYearDay = `${thisYear + 1}-01-05`;

  const alice = await prisma.user.create({ data: { tenantId: tid, username: `rs-player-${Date.now()}`, passwordHash: 'x'.repeat(60) } });
  await prisma.$transaction(async (tx) => {
    const u = await getOrCreateAccount(tx, { tenantId: tid, type: 'USER', currency: 'USD', userId: alice.id });
    const ext = await getOrCreateAccount(tx, { tenantId: tid, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, {
      repeatable: 'e2e 夹具:每轮新租户,入金一次', tenantId: tid, type: 'DEPOSIT', reference: `seed:${alice.id}`,
      postings: [{ account: ext, amount: -CENTS(1000) }, { account: u, amount: CENTS(1000) }],
    });
  });
  const role = await prisma.adminRole.create({ data: { tenantId: tid, name: `resched-${slug}`, permissions: ['lottery.manage'] } });
  const op = await prisma.operator.create({
    data: { tenantId: tid, email: `resched-${slug}@e2e.local`, passwordHash: 'x'.repeat(60), name: 'RS', roleId: role.id, isSuper: false },
  });

  const soon = (hours: number) => new Date(Date.now() + hours * H);
  const mk = (issue: string, closeAt: Date, openAt?: Date) =>
    createDraw(tid, { issue, drawDate: lotteryDayOf(closeAt), closeAt, openAt: openAt ?? null });
  const row = (id: string) => prisma.lotteryDraw.findUniqueOrThrow({ where: { id } });

  // ── ① 草稿:期号 / 开盘 / 截止 / 开奖日期都能改,审计带改前改后 ─────────────
  const d1 = await mk('RS-001', soon(24));
  const newClose = soon(48);
  const r1 = await rescheduleDraw(tid, d1.id, {
    issue: 'RS-001A', closeAt: newClose, drawDate: lotteryDayOf(newClose), openAt: soon(30),
  }, ACTOR);
  const a1 = await row(d1.id);
  assert.equal(a1.issue, 'RS-001A');
  assert.equal(a1.closeAt.getTime(), newClose.getTime());
  assert.equal(a1.drawDate, lotteryDayOf(newClose));
  assert.equal(a1.status, 'DRAFT');
  assert.deepEqual(r1.changed.sort(), ['closeAt', 'drawDate', 'issue', 'openAt']);
  const audit1 = await prisma.auditLog.findFirst({ where: { tenantId: tid, action: 'lottery.reschedule', targetId: d1.id } });
  assert.ok(audit1, '改期要落审计');
  const meta1 = audit1!.metadata as { before: { issue: string }; after: { issue: string } };
  assert.equal(meta1.before.issue, 'RS-001');
  assert.equal(meta1.after.issue, 'RS-001A');
  ok('草稿:期号 / 开盘 / 截止 / 开奖日期改成功,审计带改前改后');

  await rescheduleDraw(tid, d1.id, { openAt: null }, ACTOR);
  assert.equal((await row(d1.id)).openAt, null);
  ok('草稿:开盘时间可清空');

  const d2 = await mk('RS-002', soon(24));
  await assert.rejects(rescheduleDraw(tid, d2.id, { issue: 'RS-001A' }, ACTOR), /期号已存在/);
  ok('草稿改期号撞上在用期号 → 「期号已存在」');

  // ── ② 待开盘:跨生肖年 → 退回草稿、确认人清空、映射换年 ───────────────────
  const d3 = await mk('RS-003', soon(72), soon(60));
  const p3 = await publishDraw(tid, d3.id, op.id);
  assert.equal(p3.status, 'SCHEDULED', '前置:开盘时间在未来 → 排队');
  const crossClose = new Date(`${nextYearDay}T13:15:00Z`);
  const r3 = await rescheduleDraw(tid, d3.id, { closeAt: crossClose, drawDate: nextYearDay }, ACTOR);
  const a3 = await row(d3.id);
  assert.equal(a3.status, 'DRAFT', '换了生肖年要退回草稿');
  assert.equal(a3.confirmedBy, null, '赔率确认人要清空');
  assert.equal((a3.mappings as { zodiacYear: string }).zodiacYear, 'GOAT', '映射按新开奖日期那一年重拍');
  assert.ok(r3.backToDraft && r3.warnings.some((w) => /退回草稿/.test(w)));
  ok('待开盘:跨生肖年改开奖日期 → 退回草稿、确认人清空、映射换成新年份,并给出看得见的提示');

  // ── ③ 投注中(有注单):延后截止照改;跨生肖年拒绝 ─────────────────────────
  // 同一时刻只卖一期:先把本租户别的在售期收掉(这里还没有)。
  const d4 = await mk('RS-004', soon(2));
  assert.equal((await publishDraw(tid, d4.id, op.id)).status, 'OPEN');
  await placeBets({ tenantId: tid, userId: alice.id, drawId: d4.id, play: 'tema', entries: [{ option: '07', amountCents: CENTS(10) }] });
  const later4 = soon(26);
  await rescheduleDraw(tid, d4.id, { closeAt: later4, drawDate: lotteryDayOf(later4) }, ACTOR);
  const a4 = await row(d4.id);
  assert.equal(a4.status, 'OPEN');
  assert.equal(a4.closeAt.getTime(), later4.getTime());
  await assert.rejects(rescheduleDraw(tid, d4.id, { drawDate: nextYearDay }, ACTOR), /另一个生肖年/);
  assert.equal((await row(d4.id)).drawDate, lotteryDayOf(later4), '被拒的那次不许落库');
  await assert.rejects(rescheduleDraw(tid, d4.id, { closeAt: new Date(Date.now() - 60_000) }, ACTOR), /必须晚于现在/);
  ok('投注中:延后截止生效、仍在卖;跨生肖年与截止改到过去都被拒且不落库');

  // ── ④ 已封盘:只改开奖日期 → 仍待录号;有别的在售期时重开被拒;没有时重开成功 ──────
  await prisma.lotteryDraw.update({ where: { id: d4.id }, data: { closeAt: new Date(Date.now() - 1000) } });
  await closeDueDraws(tid);
  assert.equal((await row(d4.id)).status, 'CLOSED', '前置:到点封盘');
  const postponed = lotteryDayOf(soon(72));
  await rescheduleDraw(tid, d4.id, { drawDate: postponed }, ACTOR);
  const a4b = await row(d4.id);
  assert.equal(a4b.status, 'CLOSED', '只改开奖日期不重开');
  assert.equal(a4b.drawDate, postponed);
  assert.equal(await prisma.lotteryBet.count({ where: { tenantId: tid, drawId: d4.id, status: 'PENDING' } }), 1, '注单原样等开奖');
  ok('已封盘只改开奖日期:仍是待录号,注单原样');

  const d5 = await mk('RS-005', soon(5));
  assert.equal((await publishDraw(tid, d5.id, op.id)).status, 'OPEN', '前置:另一期在卖');
  await assert.rejects(rescheduleDraw(tid, d4.id, { closeAt: soon(70) }, ACTOR), /第 RS-005 期正在投注中/);
  assert.equal((await row(d4.id)).status, 'CLOSED');
  ok('有别的期次在卖时重开被拒,并说出是哪一期');

  await voidDraw(tid, d5.id, { reason: 'e2e:腾出在售名额', actorLabel: ACTOR });
  const reopenUntil = soon(70);
  const r4 = await rescheduleDraw(tid, d4.id, { closeAt: reopenUntil }, ACTOR);
  assert.ok(r4.reopen);
  assert.equal((await row(d4.id)).status, 'OPEN', '重开后是投注中');
  const bet = await placeBets({ tenantId: tid, userId: alice.id, drawId: d4.id, play: 'tema', entries: [{ option: '08', amountCents: CENTS(5) }] });
  const betRow = await prisma.lotteryBet.findFirstOrThrow({ where: { groupId: bet.groupId } });
  const refund = await cancelBet(tid, alice.id, betRow.id);
  assert.equal(refund.refundCents, CENTS(5));
  const sum = (await prisma.posting.findMany({ where: { journalEntry: { tenantId: tid } }, select: { amount: true } }))
    .reduce((s, p) => s + p.amount, 0n);
  assert.equal(sum, 0n, '账本借贷相抵');
  ok('没有别的在售期时重开成功:玩家能继续下注、能撤单,账本相抵');

  // ── ⑤ 已封盘挂着作废申请:不许改期 ───────────────────────────────────
  await prisma.lotteryDraw.update({ where: { id: d4.id }, data: { closeAt: new Date(Date.now() - 1000) } });
  await closeDueDraws(tid);
  await requestDrawVoid({ tenantId: tid, operator: { id: op.id, label: op.email }, drawId: d4.id, reason: 'e2e:挂一个申请' });
  await assert.rejects(rescheduleDraw(tid, d4.id, { drawDate: lotteryDayOf(soon(96)) }, ACTOR), /待确认的作废申请/);
  await withdrawDrawVoid({ tenantId: tid, operator: { id: op.id, label: op.email }, drawId: d4.id });
  await rescheduleDraw(tid, d4.id, { drawDate: lotteryDayOf(soon(96)) }, ACTOR);
  ok('已封盘挂着作废申请时改期被拒;撤回申请后可以改');

  // ── ⑥ 期号:开盘前作废让出、可重建;开盘后作废不让出 ─────────────────────
  await voidDraw(tid, d2.id, { reason: 'e2e:排错了,重建', actorLabel: ACTOR });
  assert.equal((await row(d2.id)).issueSlot, 1, '草稿作废 → 让出期号(占位 1)');
  const d2b = await mk('RS-002', soon(24));
  assert.equal(d2b.issueSlot, 0, '重建的那一期占着期号');
  await voidDraw(tid, d2b.id, { reason: 'e2e:再作废一次', actorLabel: ACTOR });
  assert.equal((await row(d2b.id)).issueSlot, 2, '同一期号第二次让出 → 占位 2');
  await mk('RS-002', soon(24));
  ok('开盘前作废让出期号:同一期号可以反复重建(占位 1、2 依次递增)');

  assert.equal((await row(d5.id)).issueSlot, 0, '投注中作废不让出期号');
  await assert.rejects(mk('RS-005', soon(24)), /期号已存在/);
  const audit5 = await prisma.auditLog.findFirst({ where: { tenantId: tid, action: 'lottery.void', targetId: d2.id } });
  assert.equal((audit5!.metadata as { issueReleased: boolean }).issueReleased, true, '作废审计要记下让没让出期号');
  ok('投注中作废的期号不让出,重建仍报「期号已存在」;作废审计记下 issueReleased');

  // ── ⑦ 跨租户够不着 ─────────────────────────────────────────────────
  const other = await prisma.tenant.create({ data: { slug: `${slug}-other`, name: 'Lottery Reschedule E2E other' } });
  trackTenant(other.id);
  await assert.rejects(rescheduleDraw(other.id, d1.id, { issue: 'HACK' }, ACTOR), /期次不存在/);
  assert.equal((await row(d1.id)).issue, 'RS-001A');
  ok('别的租户改不了本租户的期次');

  console.log(`\n✅ 六合彩修改期次 E2E 通过(${passed} 组断言)\n`);
}

runE2E(main, '六合彩修改期次 E2E');
