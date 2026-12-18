// 六合彩服务层 E2E(betting_test 专用)。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-lottery.ts
// 断言:资金借贷相抵、中/输/和/撤单/作废派彩、打码口径(WON/LOST 计,和局/撤单不计)、幂等续跑。
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal, getUserBalance } from '../src/lib/ledger';
import { lotteryDayOf, demoYearMappings } from '../src/lib/lotteryConfig';
import { saveLotteryConfig, createDraw, publishDraw, openDueDraws, enforceSingleOpen, placeBets, cancelBet, enterDraw, reviewDraw, rejectDraw, settleDraw, voidDraw, runLotteryTick, setDrawOdds, loadLotteryConfig, _setSettleBatchForTest, _setSettleBatchProbeForTest, _setSettleBudgetForTest, _setPostSettleImmediateForTest } from '../src/lib/lottery';
import { runLotteryPostSettle, _setPostSettleGroupForTest, _setPostSettleProbeForTest, type PostSettleSummary } from '../src/lib/lotteryPostSettle';
import { evaluateLotteryHedge } from '../src/lib/risk';
import { DEFAULT_VIP_TIERS } from '../src/lib/vipConfig';
import type { Prisma } from '@prisma/client';
import { degradedTable } from '../src/lib/cronDegraded';
// 待录号 / 待审核 / 积压 / 卡住四档只在实例形态的文案里(2026-09-18 T10,D-307 / D-308;中心托管下改由租户服务状况页按本租户实时算)。
// 本脚本断的是这几档的措辞,读实例那份表,不读随本机部署形态变的 DEGRADED_OF。
const TICK_WORDS = degradedTable('instance')['lottery-tick'];
import { staleEnteredRemedy, reviewersShortfall } from '../src/lib/lotteryDrawActions';
// 封盘后作废 T15 起走通用审批引擎:发起 / 撤回 / 驳回 / 批准四步在这里,判定在引擎里。
import { requestDrawVoid, withdrawDrawVoid, rejectDrawVoid, approveDrawVoid } from '../src/lib/lotteryVoidApproval';
import { pendingVoidRequest } from '../src/lib/lotteryVoidRequests';
// 审批待办页那条路直接走引擎(绕过期次侧的前置判断)—— 执行器的锁行复检只有这条路走得到。
import { approveRequest } from '../src/lib/approvals';
import { countPermissionHolders } from '../src/lib/permissionHolders';
import { dispatchPendingBatch, dispatchImmediate } from '../src/lib/promoDispatch';
import { ensurePromoSubscribers } from '../src/lib/promoSubscribers';
import { dispatchBackfillSweep } from '../src/lib/promoBackfill';
import { contentHashOf, parseRuleSpec } from '../src/lib/promoRules';
import { _clearPromoRuleCacheForTest } from '../src/lib/promoRuleCache';
import { seedRebateVenue } from './e2eFixture';
import { runE2E, trackTenant } from './e2eCleanup';
import { autoVenueKey } from '../src/lib/autoVenueSpec';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

/** 六合彩的注落的那一行场馆(自研 × 彩票)。分桶键 = `rt:` + 它。 */
const LOTTERY_VENUE = autoVenueKey('inhouse', 'lottery');

// 实时返水 / 推广返佣**不再由 lottery.ts 直调**(2026-07-25 L2 双轨退役):结算只写
// `lottery.settled` 事件,由 batch 档订阅者计提。所以断言返水前必须把投递队列排空 ——
// 生产上这一步由调度器做,测试里得自己来。
// (这条修正正是把本脚本并入回归聚合器时发现的:它自 L2 退役日起就一直是红的,
//  而因为不在聚合器里,没有任何人看见。)
// **只投本用例自建租户的行**(第三参 `onlyTenantId`,2026-09-18 战役「六合彩结算吞吐」T08 · L-141 遗留):
// betting_test 是多个会话同时在用的共享库。不圈租户的话,这里会把别的会话排队的投递行拿去投
// (真订阅者会真的去计提、发活动奖励),也会被别人的积压挤掉自己的行。调用方必须传自己的租户。
const drain = async (tenantId: string) => {
  await dispatchPendingBatch(200, undefined, tenantId);
  await dispatchPendingBatch(200, undefined, tenantId);
};

const CENTS = (d: number) => BigInt(Math.round(d * 100));

async function fund(tenantId: string, userId: string, dollars: number) {
  await prisma.$transaction(async (tx) => {
    const u = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId });
    const ext = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, { repeatable: 'e2e-lottery 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉', tenantId, type: 'DEPOSIT', reference: `seed:${userId}:${Math.random()}`, postings: [{ account: ext, amount: -CENTS(dollars) }, { account: u, amount: CENTS(dollars) }] });
  });
}

async function ledgerBalanced(tenantId: string) {
  const rows = await prisma.posting.findMany({ where: { journalEntry: { tenantId } }, select: { amount: true } });
  const sum = rows.reduce((s, r) => s + r.amount, 0n);
  assert.equal(sum, 0n, `全局 postings 和应为 0,实为 ${sum}`);
}

async function main() {
  // 库名闸在模块顶层(`assertTestDb()`,共享实现 + `dbScriptScopes.ts` 登记表 + `test/testDbGate.test.ts`)。
  // 2026-09-12 汇流:远端那条线在这里手写过同一道闸,两套并存已收敛成上面那一处。
  ensurePromoSubscribers();   // 没有它,drain() 会把事件标 done 却什么都不做
  const slug = `lot-e2e-${Date.now()}`;
  const tenant = await prisma.tenant.create({ data: { slug, name: 'Lottery E2E' } });
  const tid = tenant.id;
  // 建完**立刻**登记:收尾挂在「跑完」上,不是「跑绿」上。此前清理只写在成功路径
  // 末尾,中断一次就永久留下一个 lot-e2e-* 租户(2026-09-12 在 betting_test 里撞到两个)。
  trackTenant(tid);
  const pass = 'x'.repeat(60);
  const mk = (name: string) => prisma.user.create({ data: { tenantId: tid, username: name, passwordHash: pass } });
  const alice = await mk('alice'); const bob = await mk('bob');
  await fund(tid, alice.id, 10000); await fund(tid, bob.id, 10000);
  // 建期要有年映射,否则一期都建不出来(T21 起 fail-closed);理由见 e2eFixture 那个 helper。
  await saveLotteryConfig(tid, { enabled: true, yearMappings: demoYearMappings() });

  let passed = 0; const ok = (m: string) => { console.log('  ✓', m); passed++; };

  // ── 1. 建期 + 投注 ──────────────────────────────────────
  // 建期只落草稿;要开卖必须「确认赔率并开盘」。测试里统一用这个 helper。
  // 开奖日期:E2E 里一律取「截止时间那一天(UTC+8)」—— 与建期表单的默认值同一条算法。
  // **不给 createDraw 加默认值**(那会让「忘了传」静默退回今天的近似),所以每个调用点显式传。
  const openDraw = async (issue: string, closeAt: Date) => {
    const d = await createDraw(tid, { issue, drawDate: lotteryDayOf(closeAt), closeAt });
    await publishDraw(tid, d.id, 'admin-A');
    return d;
  };

  // ── T03:审核通过**只把期次置「结算中」**,派彩由 `lottery-tick` 续跑 ────────────────
  // 所以每个「审核完要断言到账」的用例都必须**显式跑一次 tick**。
  //
  // ⚠️ **不许**改成在用例里直调 `settleDraw` 让断言过去:那会把本单要验的整条路径恒定住
  // (纪律 ②‴,上层路径掩盖下层守卫的缺失)—— 把 tick 里那个 SETTLING 续跑循环整个删掉,
  // 全部用例照样绿,而生产上的表现是**所有审核过的期次永远卡在「结算中」、奖金一分不到**。
  // 本文件里保留的两处直调 `settleDraw` 是**另外两件事**(无 PENDING 的 no-op · 对已 SETTLED
  // 期次重跑模拟竞态落败方),别跟这条混起来。
  const settleViaTick = async (drawId: string, label: string) => {
    const before = await prisma.lotteryDraw.findUniqueOrThrow({ where: { id: drawId } });
    assert.equal(before.status, 'SETTLING', `${label}:审核达标后期次应停在「结算中」,实「${before.status}」`);
    await runLotteryTick(new Date());
    const after = await prisma.lotteryDraw.findUniqueOrThrow({ where: { id: drawId } });
    assert.equal(after.status, 'SETTLED', `${label}:tick 续跑之后期次应变「已开奖」,实「${after.status}」—— 结算的唯一入口没跑通`);
  };

  const d1 = await openDraw('T-001', new Date(Date.now() + 60_000));
  const balBefore = await getUserBalance(alice.id, tid, 'USD');
  // tema 07(WON) + 08(LOST) 各 $10
  const r1 = await placeBets({ tenantId: tid, userId: alice.id, drawId: d1.id, play: 'tema', entries: [{ option: '07', amountCents: CENTS(10) }, { option: '08', amountCents: CENTS(10) }] });
  assert.equal(r1.count, 2);
  // liangmian SMALL+ODD(都 WON,特码 07 小单)
  await placeBets({ tenantId: tid, userId: alice.id, drawId: d1.id, play: 'liangmian', entries: [{ option: 'SMALL', amountCents: CENTS(10) }, { option: 'ODD', amountCents: CENTS(10) }] });
  // sebo RED(WON,07 红波)
  await placeBets({ tenantId: tid, userId: alice.id, drawId: d1.id, play: 'sebo', entries: [{ option: 'RED', amountCents: CENTS(10) }] });
  // zhengma 03(WON,∈正码) + zhengmate P1:01(WON)
  await placeBets({ tenantId: tid, userId: alice.id, drawId: d1.id, play: 'zhengma', entries: [{ option: '03', amountCents: CENTS(10) }] });
  await placeBets({ tenantId: tid, userId: alice.id, drawId: d1.id, play: 'zhengmate', entries: [{ option: 'P1:01', amountCents: CENTS(10) }] });
  // 撤单一注:再下一注 tema 09 然后撤掉
  const rCancel = await placeBets({ tenantId: tid, userId: alice.id, drawId: d1.id, play: 'tema', entries: [{ option: '09', amountCents: CENTS(10) }] });
  const cancelBetRow = await prisma.lotteryBet.findFirst({ where: { groupId: rCancel.groupId } });
  const balAfterBets = await getUserBalance(alice.id, tid, 'USD');
  assert.equal(balBefore - balAfterBets, CENTS(80), '8 注 × $10 应扣 $80'); ok('投注扣款正确($80)');

  await cancelBet(tid, alice.id, cancelBetRow!.id);
  const balAfterCancel = await getUserBalance(alice.id, tid, 'USD');
  assert.equal(balAfterCancel - balAfterBets, CENTS(10), '撤单退 $10');
  assert.equal((await prisma.lotteryBet.findUnique({ where: { id: cancelBetRow!.id } }))!.status, 'CANCELED'); ok('撤单退款 + 状态 CANCELED');

  // ── 2. 封盘 → 录入 → 审核(maker≠checker)→ 结算 ──────────
  await prisma.lotteryDraw.update({ where: { id: d1.id }, data: { closeAt: new Date(Date.now() - 1000) } });
  await runLotteryTick(new Date()); // OPEN→CLOSED
  assert.equal((await prisma.lotteryDraw.findUnique({ where: { id: d1.id } }))!.status, 'CLOSED'); ok('调度器到点封盘');

  // 投注已封盘应被拒
  await assert.rejects(placeBets({ tenantId: tid, userId: bob.id, drawId: d1.id, play: 'tema', entries: [{ option: '01', amountCents: CENTS(10) }] }), /封盘/); ok('封盘后拒绝投注');

  await enterDraw(tid, 'admin-A', d1.id, { normals: [1, 2, 3, 4, 5, 6], special: 7 });
  await assert.rejects(reviewDraw(tid, 'admin-A', d1.id), /录入人不能审核/); ok('录入人自审被拒');
  const balBeforeReview = await getUserBalance(alice.id, tid, 'USD');
  const rev = await reviewDraw(tid, 'admin-B', d1.id);
  assert.equal(rev.settling, true); ok('他人审核达标 → 期次进「结算中」');

  // T03 的核心断言:**审核那一下什么钱都不动**。
  // 原来这里 `reviewDraw` 里跟着 `await settleDraw(...)`,整期派彩在同一个 HTTP 请求里跑完;
  // 现在它只置状态,派彩要等 `lottery-tick`。三条一起断,少一条都留得住缺陷:
  //   · 状态必须是 SETTLING(不是 SETTLED —— 那说明还在同步结算);
  //   · 余额必须**没变**(同步结算会让这一条红);
  //   · 中奖信必须**还没发**(发信在 settleDraw 里,提前发就是"钱没到信先到")。
  const d1mid = await prisma.lotteryDraw.findUniqueOrThrow({ where: { id: d1.id } });
  assert.equal(d1mid.status, 'SETTLING', `审核通过后应停在「结算中」,实「${d1mid.status}」`);
  assert.equal(await getUserBalance(alice.id, tid, 'USD'), balBeforeReview, '审核那一下不许动钱 —— 派彩在 tick 里');
  assert.equal(await prisma.lotteryBet.count({ where: { drawId: d1.id, status: 'PENDING' } }), 7, '审核那一下不许结注单');
  assert.equal(await prisma.notification.count({ where: { tenantId: tid, targetUserId: alice.id, title: { contains: '恭喜中奖' } } }), 0,
    '中奖信不许先于派彩发出去');
  ok('T03:审核通过只置「结算中」,钱与站内信都还没动');

  await settleViaTick(d1.id, '主场景 T-001');
  ok('T03:lottery-tick 续跑完成结算(结算的唯一入口)');

  const d1x = await prisma.lotteryDraw.findUnique({ where: { id: d1.id } });
  assert.equal(d1x!.status, 'SETTLED');
  assert.ok((await getUserBalance(alice.id, tid, 'USD')) > balBeforeReview, 'tick 跑完赢家应已到账');
  // 中奖:tema07=10*48.995=489.95;SMALL/ODD/RED/zhengma03/zhengmateP1:01 各按赔率;08 输
  const wonBets = await prisma.lotteryBet.findMany({ where: { drawId: d1.id, status: 'WON' } });
  const lostBets = await prisma.lotteryBet.findMany({ where: { drawId: d1.id, status: 'LOST' } });
  assert.equal(wonBets.length, 6, `应 6 注中奖,实 ${wonBets.length}`);
  assert.equal(lostBets.length, 1); ok(`结算命中:6 WON / 1 LOST`);
  const tema07 = wonBets.find((b) => b.play === 'tema' && b.option === '07')!;
  assert.equal(tema07.payoutCents, CENTS(489.95), 'tema07 派彩 = 10×48.995'); ok('派彩 = 注额 × 赔率(含本金)');

  // 打码口径:WON/LOST 计,和局/撤单不计。alice 有效投注 = 7 注($70,含 08 LOST,不含撤单 09)
  const aliceAfter = await prisma.user.findUnique({ where: { id: alice.id } });
  assert.equal(aliceAfter!.wageredPoints, CENTS(70), `wageredPoints 应=$70,实 ${aliceAfter!.wageredPoints}`); ok('打码/流水口径正确(WON+LOST,不含和局/撤单)');

  await ledgerBalanced(tid); ok('结算后账本借贷相抵');

  // 中奖站内信:alice 本期有派彩 → 应收到一条 USER 定向开奖通知(含开奖号码 + 到账金额);输家不发。
  const winNotif = await prisma.notification.findFirst({
    where: { tenantId: tid, audience: 'USER', targetUserId: alice.id, title: { contains: '恭喜中奖' } },
  });
  assert.ok(winNotif, 'alice 应收到中奖站内信 —— 同一轮 lottery-tick 结束时就该有(T06b):没有 = 结算收尾没做即时投递、中奖信在等批量投递,或结算后效果订阅者没跑');
  assert.match(winNotif!.body, /开奖号码/, '通知含开奖号码');
  assert.match(winNotif!.body, /489\.95|已到账/, '通知含到账金额');
  const bobWinNotif = await prisma.notification.findFirst({ where: { tenantId: tid, audience: 'USER', targetUserId: bob.id, title: { contains: '恭喜中奖' } } });
  assert.equal(bobWinNotif, null, 'bob 本期未投注 → 不应收到中奖通知');
  ok('中奖站内信:中奖者收到开奖通知,非中奖者不发');
  // T06b:上面这封信是**同一轮 lottery-tick 里**由结算收尾的即时投递发出的 —— 本段与上面之间没跑过任何批量投递。
  // 钉两件事:信的正文与改前逐字相同(D-284 ①),且该期结算后效果的投递行此刻已是 done(不是在等 15 秒一轮的批量)。
  const aliceWonCents = wonBets.filter((b) => b.userId === alice.id).reduce((a, b) => a + b.payoutCents, 0n);
  const aliceWonUsd = `${aliceWonCents / 100n}.${String(aliceWonCents % 100n).padStart(2, '0')}`;
  assert.equal(winNotif!.body, `本期开奖号码 01 02 03 04 05 06 特 07。您中奖派彩 $${aliceWonUsd} 已到账,详情见六合彩页的「我的投注」。`,
    '中奖信正文与改前不一致(D-284 ①)');
  {
    const ev1 = (await prisma.analyticsEvent.findMany({ where: { tenantId: tid, type: 'lottery.settled' } }))
      .find((e) => (e.payload as { drawId?: unknown } | null)?.drawId === d1.id);
    const row1 = ev1 && await prisma.eventDispatch.findFirst({ where: { tenantId: tid, eventId: ev1.id, subscriber: 'lottery-post-settle' } });
    assert.equal(row1?.status, 'done', `即时投递:T-001 所在那一轮 lottery-tick 结束时,结算后效果的投递行应已 done,实「${row1?.status}」—— 中奖信在等批量投递`);
  }
  ok('T06b 即时投递:期次「已开奖」的同一轮 lottery-tick 结束时中奖信已发出,正文与改前逐字相同');

  // ── 3. 和局(开 49)───────────────────────────────────────
  const d2 = await openDraw('T-002', new Date(Date.now() + 60_000));
  const bBefore = await getUserBalance(bob.id, tid, 'USD');
  await placeBets({ tenantId: tid, userId: bob.id, drawId: d2.id, play: 'liangmian', entries: [{ option: 'BIG', amountCents: CENTS(20) }] });
  await placeBets({ tenantId: tid, userId: bob.id, drawId: d2.id, play: 'sebo', entries: [{ option: 'GREEN', amountCents: CENTS(20) }] });
  await prisma.lotteryDraw.update({ where: { id: d2.id }, data: { closeAt: new Date(Date.now() - 1000), status: 'CLOSED' } });
  await enterDraw(tid, 'admin-A', d2.id, { normals: [10, 11, 12, 13, 14, 15], special: 49 });
  await reviewDraw(tid, 'admin-B', d2.id);
  await settleViaTick(d2.id, '和局 T-002');
  const drawn = await prisma.lotteryBet.findMany({ where: { drawId: d2.id, status: 'DRAWN' } });
  assert.equal(drawn.length, 2, '开 49:两面BIG + 色波GREEN 均和局');
  const bAfter = await getUserBalance(bob.id, tid, 'USD');
  assert.equal(bAfter, bBefore, '和局全额退款,净额不变'); ok('开 49 和局退本金(两面+色波)');
  const bobUser = await prisma.user.findUnique({ where: { id: bob.id } });
  assert.equal(bobUser!.wageredPoints, 0n, '和局不计打码'); ok('和局不计流水');

  // ── 4. 作废退款 ──────────────────────────────────────────
  const d3 = await openDraw('T-003', new Date(Date.now() + 60_000));
  const cBefore = await getUserBalance(alice.id, tid, 'USD');
  await placeBets({ tenantId: tid, userId: alice.id, drawId: d3.id, play: 'tema', entries: [{ option: '22', amountCents: CENTS(30) }] });
  await voidDraw(tid, d3.id, { reason: '官方公告本期延期开奖,本期投注全额退回' });
  assert.equal((await prisma.lotteryDraw.findUnique({ where: { id: d3.id } }))!.status, 'VOIDED');
  assert.equal(await getUserBalance(alice.id, tid, 'USD'), cBefore, '作废全额退款'); ok('作废退款 + 状态 VOIDED');

  // ── 4b. 封盘后作废:发起 → 另一名审核人批准(T02;T15 起走通用审批引擎)────────────
  // 在 T02 之前,已封盘 / 已录号的期次**没有任何出口**:官方延期或取消时,玩家的投注款
  // 无限期冻着(本机生产库有一期封盘 28 天、$40 冻着)。下面这一整段验的就是那条出口。
  //
  // T15 把它并进了通用审批引擎:申请 = 一张 `lottery.void` 审批单(**固定开启**,不读租户审批总开关;
  // 批准权限 `lottery.review`)。所以下面用的是**真的操作员行** —— 引擎在执行前会重核投票人与提交人
  // 仍在职、仍有权限,拿字符串当 id 的话每一次批准都会落「失败」。
  const mkOp = async (tag: string, perms: string[]) => {
    const role = await prisma.adminRole.create({ data: { tenantId: tid, name: `lot-${tag}-${slug}`, permissions: perms } });
    const op = await prisma.operator.create({
      data: { tenantId: tid, email: `lot-${tag}-${slug}@e2e.local`, passwordHash: 'x'.repeat(60), name: `LOT ${tag}`, roleId: role.id, isSuper: false },
    });
    return { id: op.id, label: op.email };
  };
  // 发起人只有 `lottery.manage`;两名复核员只有 `lottery.review`(**没有** `approvals.review` ——
  // PRD 验收明写:只有六合彩复核权限的人必须批得了这一类)。
  const vSubmit = await mkOp('submit', ['lottery.manage']);
  const vReview = await mkOp('review', ['lottery.review']);
  const vReview2 = await mkOp('review2', ['lottery.review']);

  /** 造一期「已封盘、有注单」的期次(把整段流程要用的夹具收在一处)。 */
  const closedDrawWithBet = async (issue: string, bettor: { id: string }, dollars: number) => {
    await prisma.lotteryDraw.updateMany({ where: { tenantId: tid, status: { in: ['OPEN', 'SCHEDULED'] } }, data: { status: 'CLOSED' } });
    const d = await openDraw(issue, new Date(Date.now() + 120_000));
    await placeBets({ tenantId: tid, userId: bettor.id, drawId: d.id, play: 'tema', entries: [{ option: '07', amountCents: CENTS(dollars) }] });
    await prisma.lotteryDraw.update({ where: { id: d.id }, data: { status: 'CLOSED' } });
    return d;
  };

  const dv1 = await closedDrawWithBet('T-VOID-CLOSED', alice, 40);
  const vBal0 = await getUserBalance(alice.id, tid, 'USD');
  // 原因必填:空白不算填
  await assert.rejects(requestDrawVoid({ tenantId: tid, operator: vSubmit, drawId: dv1.id, reason: '   ' }), /作废原因/); ok('封盘后作废:空白原因被拒');
  // 封盘后**一个人直接作废**这条路必须是堵死的(否则双人确认是摆设)
  await assert.rejects(voidDraw(tid, dv1.id, { reason: '想一个人就把它作废掉' }), /投注中|申请作废/); ok('封盘后单人直接作废被拒(必须走申请)');
  const reqReason = '官方公告本期延期开奖,本期投注全额退回';
  // **固定开启**:本租户审批总开关此刻是关着的(夹具没开过),发起照样转成审批单。
  const cfgNow = (await prisma.tenant.findUniqueOrThrow({ where: { id: tid } })).config as { approvals?: { enabled?: boolean } } | null;
  assert.notEqual(cfgNow?.approvals?.enabled, true, '前置:本用例要在「审批总开关关着」的租户上验固定开启');
  const sub1 = await requestDrawVoid({ tenantId: tid, operator: vSubmit, drawId: dv1.id, reason: reqReason });
  assert.equal(sub1.approval.requiredCount, 1, '固定开启:总开关关着也要 1 个人批');
  assert.match(sub1.approval.approverHint, /批准/, '发起之后要说得出「等谁批」');
  const pend1 = await pendingVoidRequest(tid, dv1.id);
  assert.equal(pend1?.requestedBy, vSubmit.id);
  assert.equal(pend1?.reason, reqReason, '作废原因固化在审批单上');
  ok('固定开启:审批总开关关着,封盘后作废仍然转成审批单(1 人批)');
  await assert.rejects(requestDrawVoid({ tenantId: tid, operator: vSubmit, drawId: dv1.id, reason: '再发一条' }), /已有一个待确认|审批中/); ok('一期同一时刻只能有一个待确认申请');
  // 发起人自己批不了 —— 双人确认的全部意义在这一句上(引擎闸①)
  await assert.rejects(approveDrawVoid({ tenantId: tid, operator: vSubmit, drawId: dv1.id }), /不能批准自己/); ok('发起人自己批准被拒');
  // 发起人也**驳回不了**自己的申请(T15 起的差异,PO 按 D-326 Q5 定):要收回请用「撤回」
  await assert.rejects(rejectDrawVoid({ tenantId: tid, operator: vSubmit, drawId: dv1.id }), /已处理|不能驳回自己/); ok('发起人驳回自己的申请被拒(改用撤回)');
  // 挂起期间录号照常(万一官方最后开了奖,驳回申请就能继续走结算)
  await enterDraw(tid, 'admin-A', dv1.id, { normals: [1, 2, 3, 4, 5, 6], special: 7 });
  assert.equal((await prisma.lotteryDraw.findUnique({ where: { id: dv1.id } }))!.status, 'ENTERED'); ok('挂起期间录号照常');
  // 挂起期间**禁审核**:一边申请作废一边结算,两个动作的意图互相矛盾
  await assert.rejects(reviewDraw(tid, 'admin-B', dv1.id), /作废申请/); ok('挂起期间「审核通过」被拒,且说得出是因为作废申请');
  // 另一名**只有 `lottery.review`** 的复核员批准 → 退本金 + 期次已作废 + 玩家收到信
  const cv1 = await approveDrawVoid({ tenantId: tid, operator: vReview, drawId: dv1.id });
  assert.equal(cv1.status, 'APPROVED', `批准后应执行成功,实得 ${cv1.status}${cv1.failReason ? `(${cv1.failReason})` : ''}`);
  assert.equal((await prisma.lotteryDraw.findUnique({ where: { id: dv1.id } }))!.status, 'VOIDED');
  assert.equal(await getUserBalance(alice.id, tid, 'USD'), vBal0 + CENTS(40), '作废后本金全额退回');
  // 已录号的期次:审计要拿得到「如果照常结算,庄家本期盈亏」
  const voidAudit = await prisma.auditLog.findFirst({ where: { tenantId: tid, action: 'lottery.void', targetId: dv1.id }, orderBy: { createdAt: 'desc' } });
  const vm = (voidAudit?.metadata ?? {}) as Record<string, unknown>;
  assert.equal(vm.afterClose, true, '封盘后那一档的审计要带 afterClose 标记(平台报表按它数)');
  assert.equal(vm.reason, reqReason);
  assert.equal(vm.requestedBy, vSubmit.id, '审计要说得出是谁发起的');
  assert.equal(vm.refunded, 1, '本期 1 张注单应退款');
  assert.equal(vm.profitIfSettledCents, String(CENTS(40) - CENTS(40 * 48.995)), '盈亏 = 投注合计 − 应派彩合计(特码 07 命中)');
  const noteAudit = await prisma.auditLog.findFirst({ where: { tenantId: tid, action: 'lottery.void.note', targetId: dv1.id }, orderBy: { createdAt: 'desc' } });
  assert.equal(((noteAudit?.metadata ?? {}) as Record<string, unknown>).notified, 1, '被退款的玩家应各收到一条站内信(人数走事务外那条 .note)');
  ok('封盘后作废:只有 lottery.review 的复核员批准 → 退本金、期次已作废、审计带盈亏与发起人');

  const voidNotif = await prisma.notification.findFirst({
    where: { tenantId: tid, audience: 'USER', targetUserId: alice.id, title: { contains: '已作废' } },
    orderBy: { createdAt: 'desc' },
  });
  assert.ok(voidNotif, '被退款的玩家应收到作废站内信');
  assert.match(voidNotif!.body, new RegExp(reqReason), '信里的原因必须是发起时写的**原文**');
  assert.match(voidNotif!.body, /\$40\.00/, '信里要写退回了多少钱');
  ok('作废站内信:原因原文 + 退回金额');

  // 撤回:只有提交人本人能撤,撤完申请就没了、本期照常走结算
  const dv2 = await closedDrawWithBet('T-VOID-WITHDRAW', bob, 10);
  await requestDrawVoid({ tenantId: tid, operator: vSubmit, drawId: dv2.id, reason: '先申请着看看' });
  await assert.rejects(withdrawDrawVoid({ tenantId: tid, operator: vReview, drawId: dv2.id }), /不是您提交的|已处理/); ok('别人替提交人撤回被拒');
  await withdrawDrawVoid({ tenantId: tid, operator: vSubmit, drawId: dv2.id });
  assert.equal(await pendingVoidRequest(tid, dv2.id), null, '撤回后申请要消失');
  await enterDraw(tid, 'admin-A', dv2.id, { normals: [1, 2, 3, 4, 5, 6], special: 7 });
  await reviewDraw(tid, 'admin-B', dv2.id);
  await settleViaTick(dv2.id, '撤回作废申请后 T-VOID-WITHDRAW');
  assert.equal((await prisma.lotteryDraw.findUnique({ where: { id: dv2.id } }))!.status, 'SETTLED'); ok('撤回后本期照常录号 / 审核 / 结算');

  // 驳回:复核员否决(不能是提交人自己),申请同样消失
  const dv3 = await closedDrawWithBet('T-VOID-REJECT', bob, 10);
  await requestDrawVoid({ tenantId: tid, operator: vSubmit, drawId: dv3.id, reason: '申请作废,理由待补' });
  await rejectDrawVoid({ tenantId: tid, operator: vReview, drawId: dv3.id, reason: '官方已确认照常开奖' });
  assert.equal(await pendingVoidRequest(tid, dv3.id), null, '驳回后申请要消失');
  await assert.rejects(approveDrawVoid({ tenantId: tid, operator: vReview2, drawId: dv3.id }), /没有待确认/); ok('驳回后申请消失,批准无从谈起');

  // 竞速方向一:先审核通过(→已结算),再去批准作废 → 执行器复检拒绝,单子落「失败」并说清原因
  const dv4 = await closedDrawWithBet('T-VOID-RACE-1', bob, 10);
  await enterDraw(tid, 'admin-A', dv4.id, { normals: [1, 2, 3, 4, 5, 6], special: 7 });
  await requestDrawVoid({ tenantId: tid, operator: vSubmit, drawId: dv4.id, reason: '申请作废' });
  const race1Approval = (await pendingVoidRequest(tid, dv4.id))!.approvalId;
  const race1Bal = await getUserBalance(bob.id, tid, 'USD');
  // 直接把状态推到已结算(模拟「批准按钮点下去之前,那边刚审核完」)
  await prisma.lotteryDraw.update({ where: { id: dv4.id }, data: { status: 'SETTLED' } });
  // 两条路各验一次(它们在**不同的层**上拦,少验一条就会有一整条路没人看):
  // ① 开奖管理页那条(`approveDrawVoid`):期次侧的前置判断先拦,说得出「现在是什么状态」,单子仍待批;
  await assert.rejects(approveDrawVoid({ tenantId: tid, operator: vReview, drawId: dv4.id }), /已开奖|不能确认作废/);
  assert.equal((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: race1Approval } })).status, 'PENDING',
    '开奖管理页那条路被前置判断拦下时,这张单还该在原地等着(不许被悄悄结掉)');
  // ② 审批待办页那条(直接走引擎 `approveRequest`,**绕过期次侧的前置判断**):
  //    执行器锁行复检拒绝 → 引擎把这张单落成 FAILED 并把原因原样写进去、发给提交人。
  //    不绕过 ① 的话这一层永远走不到 —— 而它才是「批准之后才发现不能作废」的那条真实路径(纪律 ②‴)。
  const race1 = await approveRequest({
    tenantId: tid, requestId: race1Approval, operatorId: vReview.id, operatorLabel: vReview.label,
  });
  assert.equal(race1.status, 'FAILED', '复检不过时这张单要落「失败」,不是悄悄什么都不做');
  assert.match(race1.failReason ?? '', /已经不能作废|已开奖/, `失败原因要说清期次当前状态,实得:${race1.failReason}`);
  assert.equal((await prisma.lotteryDraw.findUnique({ where: { id: dv4.id } }))!.status, 'SETTLED', '复检不过时期次状态不许变');
  assert.equal(await getUserBalance(bob.id, tid, 'USD'), race1Bal, '复检不过时一分钱都不许退');
  assert.equal((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: race1Approval } })).status, 'FAILED');
  assert.equal(await prisma.auditLog.count({ where: { tenantId: tid, action: 'lottery.void', targetId: dv4.id } }), 0, '没执行就不许有作废审计');
  ok('竞速:期间已被结算 → 执行器复检拒绝,单子失败并说清原因,业务效果未发生');

  // 竞速方向二:先批准作废(→已作废),那边的审核必然失败
  const dv5 = await closedDrawWithBet('T-VOID-RACE-2', bob, 10);
  await enterDraw(tid, 'admin-A', dv5.id, { normals: [1, 2, 3, 4, 5, 6], special: 7 });
  await requestDrawVoid({ tenantId: tid, operator: vSubmit, drawId: dv5.id, reason: '申请作废' });
  await approveDrawVoid({ tenantId: tid, operator: vReview, drawId: dv5.id });
  await assert.rejects(reviewDraw(tid, 'admin-C', dv5.id), /不在待审核状态/); ok('竞速:已批准作废 → 审核失败');

  // 7 天过期(引擎的惰性判定):把单子的创建时间拨到 8 天前,再去批 → 过期并拒,期次回到可发起状态
  const dv8 = await closedDrawWithBet('T-VOID-EXPIRE', bob, 10);
  await requestDrawVoid({ tenantId: tid, operator: vSubmit, drawId: dv8.id, reason: '放着不管看会不会过期' });
  const expId = (await pendingVoidRequest(tid, dv8.id))!.approvalId;
  await prisma.approvalRequest.update({ where: { id: expId }, data: { createdAt: new Date(Date.now() - 8 * 86_400_000) } });
  await assert.rejects(approveDrawVoid({ tenantId: tid, operator: vReview, drawId: dv8.id }), /过期/);
  assert.equal((await prisma.approvalRequest.findUniqueOrThrow({ where: { id: expId } })).status, 'EXPIRED');
  assert.equal(await pendingVoidRequest(tid, dv8.id), null, '过期之后这一期不该再挂着申请');
  assert.equal((await prisma.lotteryDraw.findUnique({ where: { id: dv8.id } }))!.status, 'CLOSED', '过期后期次回到可发起状态');
  // 过期要有留痕与通知(T14 的通道,这里只验证接上了)
  assert.ok(await prisma.auditLog.count({ where: { tenantId: tid, action: 'approval.expired', targetId: expId } }) > 0, '过期要写审计');
  assert.ok(await prisma.notification.count({ where: { tenantId: tid, audience: 'OPERATOR', targetUserId: vSubmit.id } }) > 0, '过期要通知提交人');
  // 过期之后还能重新发起(那正是「回到可发起状态」的意思)
  await requestDrawVoid({ tenantId: tid, operator: vSubmit, drawId: dv8.id, reason: '重新申请' });
  await withdrawDrawVoid({ tenantId: tid, operator: vSubmit, drawId: dv8.id });
  ok('7 天过期:批准被拒、单子 EXPIRED、期次回到可发起状态,过期有审计与给提交人的通知');

  // 「结算中」的期次一个字都不许碰(抢过来就是双付,PRD §7 点名的最大风险)
  const dv6 = await closedDrawWithBet('T-VOID-SETTLING', bob, 10);
  await prisma.lotteryDraw.update({ where: { id: dv6.id }, data: { status: 'SETTLING' } });
  await assert.rejects(requestDrawVoid({ tenantId: tid, operator: vSubmit, drawId: dv6.id, reason: '想作废结算中的期' }), /结算中/);
  await assert.rejects(voidDraw(tid, dv6.id, { reason: '想作废结算中的期' }), /结算中/); ok('「结算中」的期次不能作废(两条路都堵)');
  await prisma.lotteryDraw.update({ where: { id: dv6.id }, data: { status: 'CLOSED' } });

  // 隔离:别的租户拿不到本租户的期次
  const other = await prisma.tenant.create({ data: { slug: `${slug}-x`, name: 'Lottery E2E X' } });
  trackTenant(other.id);
  await assert.rejects(requestDrawVoid({ tenantId: other.id, operator: vSubmit, drawId: dv6.id, reason: '跨租户发起' }), /期次不存在/);
  await requestDrawVoid({ tenantId: tid, operator: vSubmit, drawId: dv6.id, reason: '本租户发起' });
  await assert.rejects(approveDrawVoid({ tenantId: other.id, operator: vReview, drawId: dv6.id }), /期次不存在/);
  await withdrawDrawVoid({ tenantId: tid, operator: vSubmit, drawId: dv6.id });
  await prisma.tenant.delete({ where: { id: other.id } });
  ok('隔离:别的租户的期次发起 / 批准都被拒');

  // 这一段造的三名操作员**用完就删**:后面「有审核权的人数」那条断言数的是本租户持 `lottery.review`
  // 的在职账号,留着会把它顶成 4。夹具自己圈定人群,不去改别人的断言(纪律:共享夹具 (b))。
  for (const op of [vSubmit, vReview, vReview2]) await prisma.operator.delete({ where: { id: op.id } });
  await prisma.adminRole.deleteMany({ where: { tenantId: tid, name: { startsWith: 'lot-' } } });

  // 投注中作废也要填原因,并给玩家发信(D-171:所有档位)
  const dv7 = await openDraw('T-VOID-OPEN', new Date(Date.now() + 120_000));
  await placeBets({ tenantId: tid, userId: bob.id, drawId: dv7.id, play: 'tema', entries: [{ option: '07', amountCents: CENTS(5) }] });
  await assert.rejects(voidDraw(tid, dv7.id, { reason: '' }), /作废原因/);
  const openVoid = await voidDraw(tid, dv7.id, { reason: '系统故障,本期取消' });
  assert.equal(openVoid.notified, 1, '投注中作废同样要通知玩家');
  const openVoidNotif = await prisma.notification.findFirst({
    where: { tenantId: tid, audience: 'USER', targetUserId: bob.id, title: { contains: '已作废' } }, orderBy: { createdAt: 'desc' },
  });
  assert.match(openVoidNotif!.body, /系统故障,本期取消/); ok('投注中作废:原因必填 + 玩家收到信');
  await ledgerBalanced(tid);

  // ── 5. 结算幂等(重跑不双付)─────────────────────────────
  const balPre = await getUserBalance(alice.id, tid, 'USD');
  await prisma.lotteryDraw.update({ where: { id: d1.id }, data: { status: 'SETTLING' } });
  await settleDraw(tid, d1.id); // 无 PENDING,应 no-op
  assert.equal(await getUserBalance(alice.id, tid, 'USD'), balPre, '重跑结算不改余额'); ok('结算幂等(重跑不双付)');
  await ledgerBalanced(tid); ok('最终账本借贷相抵');

  // ── 6. F1:结算重入不重复计提实时返水 ─────────────────────
  // 开 VIP 实时返水(彩票组 1%),新期投注中奖 → 结算计提一次返水;再对 SETTLED 期次重跑 settle,
  // 应因未赢得 SETTLING→SETTLED 抢占而不再发「本期结算了」(返水与结算后效果都挂在它上面),返水不翻倍。
  // 返水改按**场馆**定价(2026-09-07 战役 T04)。改之前配的是 `gamePlane.groups.lottery`;
  // 新模型没有默认行,所以要先建一行「自研 × 彩票」的场馆,再把 1% 挂在它上面。
  await seedRebateVenue(tid, { categoryKey: 'lottery', vendorKey: 'inhouse' });
  await prisma.tenant.update({ where: { id: tid }, data: { config: {
    vip: { enabled: true },
    rebate: {
      mode: 'matrix',
      matrix: { [LOTTERY_VENUE]: { '0': 100 } },
      settleMode: { [LOTTERY_VENUE]: 'realtime' },
    },
  } } });
  const d4 = await openDraw('T-F1', new Date(Date.now() + 60_000));
  await placeBets({ tenantId: tid, userId: alice.id, drawId: d4.id, play: 'tema', entries: [{ option: '07', amountCents: CENTS(10) }] });
  await prisma.lotteryDraw.update({ where: { id: d4.id }, data: { closeAt: new Date(Date.now() - 1000), status: 'CLOSED' } });
  await enterDraw(tid, 'admin-A', d4.id, { normals: [1, 2, 3, 4, 5, 6], special: 7 });
  await reviewDraw(tid, 'admin-B', d4.id); // 只置「结算中」(T03)
  await settleViaTick(d4.id, 'F1 返水 T-F1'); // tick 续跑结算 → 写 lottery.settled
  await drain(tid);                         // → 订阅者计提一次实时返水(只投主租户 tid 的行)
  const rebate1 = (await prisma.rebateSettlement.aggregate({ _sum: { rebateCents: true }, where: { tenantId: tid, userId: alice.id } }))._sum.rebateCents ?? 0n;
  assert.ok(rebate1 > 0n, `实时返水应已计提,实 ${rebate1}`);
  // **必须落在「自研 × 彩票」那一行场馆**,不是只要有钱就行。2026-07-25 实测缺陷:
  // 订阅者手拼了 `hk6-tema`(连字符),而分类前缀是 `hk6:` —— 归组回退到「原创」,
  // 租户只给彩票配了实时返水时就是**一分不发且零报错**。
  // 2026-09-07(战役 T04)分桶换成场馆 key 之后,这条断言同时还钉住**六合彩按彩种归并**:
  // `hk6:tema` 必须先并成 `hk6` 才解析得出「彩票」这个一级,不并就归不到这一行。
  const rtRows = await prisma.rebateSettlement.findMany({ where: { tenantId: tid, userId: alice.id }, select: { groupKey: true } });
  assert.deepEqual([...new Set(rtRows.map((r) => r.groupKey))], [`rt:${LOTTERY_VENUE}`],
    `彩票返水必须归入「自研 × 彩票」那一行场馆,实 ${JSON.stringify(rtRows.map((r) => r.groupKey))}`);
  await settleDraw(tid, d4.id); // 对已 SETTLED 期次重跑(模拟 review+tick 竞态的落败方)
  await drain(tid);             // 连同重投一起排空:锚不变 ⇒ 不得翻倍
  const rebate2 = (await prisma.rebateSettlement.aggregate({ _sum: { rebateCents: true }, where: { tenantId: tid, userId: alice.id } }))._sum.rebateCents ?? 0n;
  assert.equal(rebate2, rebate1, `重入不得翻倍返水,首 ${rebate1} 再 ${rebate2}`); ok('F1:结算重入不重复计提实时返水');
  // #164:lottery.settled 与 SETTLING→SETTLED 抢占同事务 —— 单赢家翻转 ⇒ 每期恰好 1 条,重入不重发
  const lsCount = await prisma.analyticsEvent.count({ where: { tenantId: tid, type: 'lottery.settled', payload: { path: ['drawId'], equals: d4.id } } });
  assert.equal(lsCount, 1, `每期恰好 1 条 lottery.settled,实 ${lsCount}`); ok('#164:lottery.settled 每期恰好 1 条(重入不重发)');

  // ── 7. 每期绑定赔率:改本期赔率,结算按本期赔率派彩 ─────────
  const d5 = await openDraw('T-ODDS', new Date(Date.now() + 60_000));
  const tplCfg = await loadLotteryConfig(tid);
  const drawPlays = JSON.parse(JSON.stringify(tplCfg.plays));
  drawPlays.tema.odds['07'] = 20000; // 本期特码07 改为 20 倍(默认 48.995)
  await setDrawOdds(tid, d5.id, drawPlays);
  await placeBets({ tenantId: tid, userId: bob.id, drawId: d5.id, play: 'tema', entries: [{ option: '07', amountCents: CENTS(10) }] });
  await prisma.lotteryDraw.update({ where: { id: d5.id }, data: { closeAt: new Date(Date.now() - 1000), status: 'CLOSED' } });
  await enterDraw(tid, 'admin-A', d5.id, { normals: [1, 2, 3, 4, 5, 6], special: 7 });
  await reviewDraw(tid, 'admin-B', d5.id);
  await settleViaTick(d5.id, '每期绑定赔率 T-ODDS');
  const oddBet = await prisma.lotteryBet.findFirst({ where: { drawId: d5.id, option: '07' } });
  assert.equal(oddBet!.oddsMilli, 20000, '注单应快照本期赔率 20000');
  assert.equal(oddBet!.payoutCents, CENTS(200), '派彩按本期赔率 = 10×20 = $200(非默认 48.995)'); ok('每期绑定赔率:改本期赔率后按本期派彩');

  // ── 8. 封盘后禁止改本期赔率 / 禁止作废 ─────────────────────
  const d6 = await openDraw('T-LOCK', new Date(Date.now() + 60_000));
  const tpl6 = await loadLotteryConfig(tid);
  await setDrawOdds(tid, d6.id, JSON.parse(JSON.stringify(tpl6.plays))); // OPEN:可改
  await prisma.lotteryDraw.update({ where: { id: d6.id }, data: { status: 'CLOSED' } }); // 封盘
  await assert.rejects(setDrawOdds(tid, d6.id, JSON.parse(JSON.stringify(tpl6.plays))), /投注中/);
  await assert.rejects(voidDraw(tid, d6.id, { reason: '测试:封盘后不许单人直接作废' }), /投注中/);
  ok('封盘后禁止改本期赔率与作废(仅投注中可改)');

  // ── 9. 建期 = 草稿(必须确认赔率才开卖) ───────────────────
  const d7 = await createDraw(tid, { issue: 'T-DRAFT', drawDate: lotteryDayOf(new Date(Date.now() + 60_000)), closeAt: new Date(Date.now() + 60_000) });
  assert.equal(d7.status, 'DRAFT', '建期应落草稿,不能直接开卖');
  await assert.rejects(
    placeBets({ tenantId: tid, userId: alice.id, drawId: d7.id, play: 'tema', entries: [{ option: '07', amountCents: CENTS(2) }] }),
    /已封盘/, '草稿期不可投注');
  ok('建期落草稿:未确认赔率前玩家不可投注');

  // 漏配赔率 → 开盘被拒
  const tpl7 = await loadLotteryConfig(tid);
  const broken = JSON.parse(JSON.stringify(tpl7.plays));
  broken.tema.odds['07'] = 0;
  await setDrawOdds(tid, d7.id, broken);
  await assert.rejects(publishDraw(tid, d7.id, 'admin-A'), /赔率未配置完整/, '漏配赔率不得开盘');
  ok('开盘校验:有投注项未配赔率 → 拒绝开盘');

  // 补齐赔率 → 开盘成功(当前无在售期)
  await setDrawOdds(tid, d7.id, JSON.parse(JSON.stringify(tpl7.plays)));
  const p7 = await publishDraw(tid, d7.id, 'admin-A');
  assert.equal(p7.status, 'OPEN', '当前无在售期 → 直接开盘');
  const row7 = await prisma.lotteryDraw.findUnique({ where: { id: d7.id } });
  assert.equal(row7!.confirmedBy, 'admin-A', '确认人应留痕');
  ok('确认赔率并开盘:留痕 confirmedBy,状态转 OPEN');

  // ── 10. 同一时刻只卖一期 + 排队自动开盘 ────────────────────
  const d8 = await createDraw(tid, { issue: 'T-QUEUE', drawDate: lotteryDayOf(new Date(Date.now() + 120_000)), closeAt: new Date(Date.now() + 120_000) });
  await setDrawOdds(tid, d8.id, JSON.parse(JSON.stringify(tpl7.plays)));
  const p8 = await publishDraw(tid, d8.id, 'admin-A');
  assert.equal(p8.status, 'SCHEDULED', '已有在售期(T-DRAFT)→ 本期排队');
  await assert.rejects(
    placeBets({ tenantId: tid, userId: alice.id, drawId: d8.id, play: 'tema', entries: [{ option: '07', amountCents: CENTS(2) }] }),
    /已封盘/, '排队期不可投注');
  const opens = await prisma.lotteryDraw.count({ where: { tenantId: tid, status: 'OPEN' } });
  assert.equal(opens, 1, '同一时刻只能有一期在售');
  ok('单期硬约束:已有在售期时开盘 → 排队(SCHEDULED),且不可投注');

  // 上期封盘 → tick 自动把排队期开出来
  await prisma.lotteryDraw.update({ where: { id: d7.id }, data: { status: 'CLOSED' } });
  const tick = await runLotteryTick(new Date());
  assert.ok(tick.opened >= 1, 'tick 应自动开盘一期');
  const row8 = await prisma.lotteryDraw.findUnique({ where: { id: d8.id } });
  assert.equal(row8!.status, 'OPEN', '排队期应自动顶上');
  ok('排队自动开盘:上期封盘后调度器把下一期开出来');

  // openAt 未到 → 不自动开盘
  await prisma.lotteryDraw.update({ where: { id: d8.id }, data: { status: 'CLOSED' } });
  const d9 = await createDraw(tid, { issue: 'T-LATER', drawDate: lotteryDayOf(new Date(Date.now() + 600_000)), closeAt: new Date(Date.now() + 600_000), openAt: new Date(Date.now() + 300_000) });
  await setDrawOdds(tid, d9.id, JSON.parse(JSON.stringify(tpl7.plays)));
  assert.equal((await publishDraw(tid, d9.id, 'admin-A')).status, 'SCHEDULED', 'openAt 未到 → 排队');
  assert.equal(await openDueDraws(tid), 0, 'openAt 未到不应开盘');
  assert.equal(await openDueDraws(tid, 'hk6', new Date(Date.now() + 301_000)), 1, 'openAt 到点应开盘');
  ok('排期:openAt 未到不开盘,到点才开');

  // 历史数据收敛:改动前建的期次都是直接 OPEN 的,可能多期并存
  const legacyA = await createDraw(tid, { issue: 'T-LEGACY-A', drawDate: lotteryDayOf(new Date(Date.now() + 60_000)), closeAt: new Date(Date.now() + 60_000) });
  const legacyB = await createDraw(tid, { issue: 'T-LEGACY-B', drawDate: lotteryDayOf(new Date(Date.now() + 120_000)), closeAt: new Date(Date.now() + 120_000) });
  await prisma.lotteryDraw.updateMany({ where: { id: { in: [legacyA.id, legacyB.id] } }, data: { status: 'OPEN' } });
  await prisma.lotteryDraw.updateMany({ where: { id: d9.id }, data: { status: 'CLOSED' } }); // 让场上只剩这两期
  assert.equal(await enforceSingleOpen(tid), 1, '多期在售 → 只留最早截止的一期');
  assert.equal((await prisma.lotteryDraw.findUnique({ where: { id: legacyA.id } }))!.status, 'OPEN');
  assert.equal((await prisma.lotteryDraw.findUnique({ where: { id: legacyB.id } }))!.status, 'SCHEDULED');
  ok('历史多期在售 → 收敛为一期,其余(无注单)退回排队');

  // 收敛不误伤:玩家已在「多余的那期」下过注 → 不得被悄悄下架(留给运营决定封盘还是作废)
  await prisma.lotteryDraw.updateMany({ where: { id: legacyB.id }, data: { status: 'OPEN' } });
  await placeBets({ tenantId: tid, userId: alice.id, drawId: legacyB.id, play: 'tema', entries: [{ option: '07', amountCents: CENTS(2) }] });
  assert.equal(await enforceSingleOpen(tid), 0, '有注单的在售期不得被自动下架');
  assert.equal((await prisma.lotteryDraw.findUnique({ where: { id: legacyB.id } }))!.status, 'OPEN');
  ok('收敛不误伤:已有注单的在售期保持原样');

  // ── 单选项接单上限 + 并发互斥(庄家单边敞口封顶)──────────────
  // 先清空场上在售期,单开一期做上限测试(避免受前面遗留在售期干扰)。
  await prisma.lotteryDraw.updateMany({ where: { tenantId: tid, status: { in: ['OPEN', 'SCHEDULED'] } }, data: { status: 'CLOSED' } });
  const capCfg = await loadLotteryConfig(tid);
  const capPlays = JSON.parse(JSON.stringify(capCfg.plays));
  capPlays.tema.maxOptionCents = Number(CENTS(10)); // 每 (期,玩法,选项) 上限 $10
  await saveLotteryConfig(tid, { plays: capPlays });
  const dCap = await openDraw('T-CAP', new Date(Date.now() + 120_000));

  // 顺序:单注超上限即拒
  await assert.rejects(
    placeBets({ tenantId: tid, userId: alice.id, drawId: dCap.id, play: 'tema', entries: [{ option: '07', amountCents: CENTS(11) }] }),
    /接单已达上限/, '单注超上限即拒');
  ok('单选项接单上限:超额单注被拒');

  // 并发:两笔各 $6 同时押 '07'(上限 $10)。无锁 → 都读到 already=0、都通过 → 合计 $12 击穿;
  // 有 (期,玩法) advisory 事务锁 → 串行,恰好一成一败,DB 该选项累计 ≤ 上限。
  const both = await Promise.allSettled([
    placeBets({ tenantId: tid, userId: alice.id, drawId: dCap.id, play: 'tema', entries: [{ option: '07', amountCents: CENTS(6) }] }),
    placeBets({ tenantId: tid, userId: bob.id, drawId: dCap.id, play: 'tema', entries: [{ option: '07', amountCents: CENTS(6) }] }),
  ]);
  const wins = both.filter((r) => r.status === 'fulfilled').length;
  const rejd = both.filter((r) => r.status === 'rejected').length;
  assert.equal(wins, 1, `并发两笔应恰好 1 成,实 ${wins}`);
  assert.equal(rejd, 1, `并发两笔应恰好 1 败,实 ${rejd}`);
  const capSum = await prisma.lotteryBet.aggregate({
    _sum: { amountCents: true },
    where: { tenantId: tid, drawId: dCap.id, play: 'tema', option: '07', status: { notIn: ['CANCELED', 'VOIDED'] } },
  });
  assert.ok((capSum._sum.amountCents ?? 0n) <= CENTS(10), `该选项累计不得击穿上限,实 ${capSum._sum.amountCents}`);
  ok('单选项接单上限:并发互斥,合计不击穿上限(advisory 锁)');
  await ledgerBalanced(tid);

  // ⚠️ 原「结算后整期冲正」整段场景(回收派彩 + 退本金 + 反转 XP/打码、冲正通知玩家、
  // 净额为 0 的措辞、幂等 + 前置状态守卫)已随「六合彩冲正」功能整体下线(2026-09-22)一并删除 ——
  // `reverseSettledDraw` 已不存在。

  // ── T04:「已录号、没人审核」超期也要有信号 ──────────────────────────────
  // tick 的计数是**全库**的(betting_test 里有别的脚本留下的期次),所以断言看**差值**:
  // 同一期从「刚录号」改成「录号 3 小时前」,staleEntered 恰好 +1;改回来,恰好回到原值。
  {
    const past = new Date(Date.now() - 3 * 3600_000);
    const dSt = await createDraw(tid, { issue: 'T-STALE-ENTERED', drawDate: lotteryDayOf(past), closeAt: past });
    await prisma.lotteryDraw.update({ where: { id: dSt.id }, data: { status: 'CLOSED' } });
    await enterDraw(tid, 'admin-A', dSt.id, { normals: [1, 2, 3, 4, 5, 6], special: 7 });
    const fresh = await runLotteryTick(new Date());
    await prisma.lotteryDraw.update({ where: { id: dSt.id }, data: { enteredAt: new Date(Date.now() - 3 * 3600_000) } });
    const aged = await runLotteryTick(new Date());
    assert.equal(aged.staleEntered - fresh.staleEntered, 1,
      `录号 3 小时前、还没审核的一期没被数进 staleEntered(改前 ${fresh.staleEntered} → 改后 ${aged.staleEntered})`);
    const verdict = TICK_WORDS(aged) ?? '';
    assert.match(verdict, /待审核/, `降级判定没点名「待审核」:${verdict}`);
    assert.ok(verdict.includes(staleEnteredRemedy()), '降级判定里的补救动作不是动作表生成的那一句');
    await prisma.lotteryDraw.update({ where: { id: dSt.id }, data: { enteredAt: new Date() } });
    const back = await runLotteryTick(new Date());
    assert.equal(back.staleEntered, fresh.staleEntered, '录号时间改回刚才之后,这一期仍被算作超期 —— 阈值没按 enteredAt 判');
    await rejectDraw(tid, 'admin-B', dSt.id); // 不留一期挂着的待审核
    ok('待审核超期:录号超过 2 小时 → staleEntered +1 且判定点名「待审核」;未超期不计');
  }

  // ── T04:审核人数凑不齐 → 保存照常成功,另给提示 ─────────────────────────
  // 人数口径:本租户 · 启用中 · 有「开奖审核」权限(含租户超管);停用账号、只有录号权的、别的租户的都不算。
  {
    const role = await prisma.adminRole.create({ data: { tenantId: tid, name: 'e2e-t04-reviewer', permissions: ['lottery.review'] } });
    const enterOnly = await prisma.adminRole.create({ data: { tenantId: tid, name: 'e2e-t04-enter', permissions: ['lottery.enter'] } });
    const mkOp = (tenantId: string, tag: string, data: { roleId?: string; isSuper?: boolean; status?: 'ACTIVE' | 'SUSPENDED' }) =>
      prisma.operator.create({ data: { tenantId, email: `t04-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@e2e.local`, passwordHash: pass, ...data } });
    await mkOp(tid, 'rev', { roleId: role.id });
    await mkOp(tid, 'super', { isSuper: true });
    await mkOp(tid, 'enter', { roleId: enterOnly.id });
    await mkOp(tid, 'suspended', { roleId: role.id, status: 'SUSPENDED' });
    const other = await prisma.tenant.create({ data: { slug: `lot-e2e-t04-${Date.now()}`, name: 'Lottery E2E T04 other' } });
    trackTenant(other.id);
    const otherRole = await prisma.adminRole.create({ data: { tenantId: other.id, name: 'e2e-t04-reviewer', permissions: ['lottery.review'] } });
    await mkOp(other.id, 'other-rev', { roleId: otherRole.id });

    const holders = await countPermissionHolders(tid, 'lottery.review');
    assert.equal(holders, 2, `有审核权的人数应为 2(角色审核人 + 租户超管),实 ${holders} —— 停用账号 / 只有录号权的 / 别的租户的被数进来了,或漏了超管`);
    await saveLotteryConfig(tid, { reviewersRequired: 2 });
    assert.equal((await loadLotteryConfig(tid)).reviewersRequired, 2, '配 2 人没保存上 —— 这一条只许提示,不许拦');
    assert.ok(reviewersShortfall(2, holders), '2 人配 2 人没有提示');
    await saveLotteryConfig(tid, { reviewersRequired: 1 });
    assert.equal((await loadLotteryConfig(tid)).reviewersRequired, 1);
    assert.equal(reviewersShortfall(1, holders), null, '2 人配 1 人不该提示');
    ok('审核人数:本租户有审核权 2 人,配 2 → 照常保存 + 提示;配 1 → 无提示');
  }

  // ── T18:本命肖赔率跟本期生肖年走 ─────────────────────────────────────────
  // 夹具年映射:今年马、明年(1 月 1 日起)羊;模板基准年 = 配置的生肖年字段(默认马)。
  // 跨年那一期:本期快照里特肖马↔羊、连肖五档各自互换,其余格与模板逐格相等;同一年那一期原样。
  {
    const cfgNow = await loadLotteryConfig(tid);
    assert.equal(cfgNow.zodiacYear, 'HORSE', `前置:模板基准年应为马,实 ${cfgNow.zodiacYear}`);
    const tplPlays = cfgNow.plays;
    const soon = new Date(Date.now() + 10 * 60_000);
    const nextYear = Number(lotteryDayOf(soon).slice(0, 4)) + 1;
    const dSame = await createDraw(tid, { issue: 'T-BENMING-SAME', drawDate: lotteryDayOf(soon), closeAt: soon });
    const dCross = await createDraw(tid, { issue: 'T-BENMING-CROSS', drawDate: `${nextYear}-01-05`, closeAt: soon });
    type Snap = Record<string, { odds: Record<string, number> }>;
    const readDraw = async (id: string) => {
      const r = await prisma.lotteryDraw.findUniqueOrThrow({ where: { id } });
      return { zodiacYear: (r.mappings as { zodiacYear: string }).zodiacYear, plays: r.plays as unknown as Snap };
    };
    const same = await readDraw(dSame.id);
    const cross = await readDraw(dCross.id);
    assert.equal(same.zodiacYear, 'HORSE', `同年那期的本期生肖年应为马,实 ${same.zodiacYear}`);
    assert.equal(cross.zodiacYear, 'GOAT', `跨年那期的本期生肖年应为羊,实 ${cross.zodiacYear}(夹具年映射没生效)`);
    assert.deepEqual(same.plays, JSON.parse(JSON.stringify(tplPlays)), '同一年那一期的本期赔率与模板不一致');

    const swapped = new Map<string, string>([['texiao:HORSE', 'GOAT'], ['texiao:GOAT', 'HORSE']]);
    for (let n = 1; n <= 5; n++) { swapped.set(`lianxiao:LX${n}:HORSE`, `LX${n}:GOAT`); swapped.set(`lianxiao:LX${n}:GOAT`, `LX${n}:HORSE`); }
    for (const [play, pc] of Object.entries(tplPlays)) {
      for (const [k, v] of Object.entries(pc.odds)) {
        const partner = swapped.get(`${play}:${k}`);
        const want = partner ? pc.odds[partner] : v;
        assert.equal(cross.plays[play].odds[k], want, `跨年那期 ${play} 的 ${k}:应为 ${want},实 ${cross.plays[play].odds[k]}`);
      }
    }
    // 业务上要看到的那句话:本命肖折扣落在新年生肖上。
    assert.ok(cross.plays.texiao.odds.GOAT < cross.plays.texiao.odds.HORSE, '跨年那期特肖的本命肖折扣没落在羊上');
    for (let n = 1; n <= 5; n++) {
      assert.ok(cross.plays.lianxiao.odds[`LX${n}:GOAT`] < cross.plays.lianxiao.odds[`LX${n}:HORSE`], `跨年那期连肖${n}的本命肖折扣没落在羊上`);
    }
    // 两期都是草稿、没有注单;删掉,不给后面(或重跑时)的期次状态留尾巴。
    await prisma.lotteryDraw.deleteMany({ where: { tenantId: tid, id: { in: [dSame.id, dCross.id] } } });
    ok('本命肖对调:开奖日期落在明年(羊)那期,特肖与连肖五档的本命肖折扣落在羊上、其余格与模板相等;同年那期原样');
  }

  // ── 同一玩家的注单跨批:结算派彩与作废退款都不许卡死 ────────────────────────
  // 2026-09-15 演示环境实撞:一个玩家 581 注跨两批且两批都中奖,两批算出同一个入账幂等键
  // `lottery-win:{期}:{人}`,第二批永远撞唯一约束,期次卡在「结算中」一个多小时 —— 而 `runLotteryTick`
  // 把异常吞成一个计数,页面上一切正常。修法是幂等键第四段带上「这一批里该玩家最早一注」当锚
  // (PRD `2026-09-17-lottery-settle-throughput` §3.1)。作废退款 `lottery-void:{期}:{人}` 同形同修。
  //
  // 批大小注入成 3,7 注全中 → 3 批每批都有这个玩家的派彩。**「入账分录恰好 3 条」是前置断言**:
  // 注入口没接上的话一批就结完,只有 1 条分录,用例会在修复前后都绿 —— 那就什么也没验。
  // 独立租户:主租户前面的场景留着在售 / 排队的期次,「同一时刻只卖一期」会让这里开不了盘。
  {
    const xt = await prisma.tenant.create({ data: { slug: `lot-e2e-xbatch-${Date.now()}`, name: 'Lottery E2E cross-batch' } });
    trackTenant(xt.id);
    await saveLotteryConfig(xt.id, { enabled: true, yearMappings: demoYearMappings() });
    const carol = await prisma.user.create({ data: { tenantId: xt.id, username: 'carol', passwordHash: pass } });
    await fund(xt.id, carol.id, 1000);
    const openX = async (issue: string) => {
      const closeAt = new Date(Date.now() + 60_000);
      const d = await createDraw(xt.id, { issue, drawDate: lotteryDayOf(closeAt), closeAt });
      await publishDraw(xt.id, d.id, 'admin-A');
      return d;
    };
    const entriesOf = async (prefix: string) => prisma.journalEntry.findMany({
      where: { tenantId: xt.id, reference: { startsWith: prefix } }, include: { postings: true },
    });
    const creditTo = (entries: Awaited<ReturnType<typeof entriesOf>>, accountIds: Set<string>) =>
      entries.reduce((s, e) => s + e.postings.filter((p) => accountIds.has(p.accountId)).reduce((a, p) => a + p.amount, 0n), 0n);
    const carolAccs = new Set((await prisma.account.findMany({ where: { tenantId: xt.id, userId: carol.id }, select: { id: true } })).map((a) => a.id));

    _setSettleBatchForTest(3);
    try {
      // 结算派彩:开奖 正码 1–6 特码 7,下面 7 注全中;逐注单独下,保证注单 id 递增、分到三批。
      const dx = await openX('T-XBATCH-WIN');
      const wins: Array<[string, string]> = [['tema', '07'], ['liangmian', 'SMALL'], ['liangmian', 'ODD'], ['sebo', 'RED'], ['zhengma', '03'], ['zhengma', '01'], ['zhengmate', 'P1:01']];
      for (const [play, option] of wins) {
        await placeBets({ tenantId: xt.id, userId: carol.id, drawId: dx.id, play, entries: [{ option, amountCents: CENTS(10) }] });
      }
      const balBeforeSettle = await getUserBalance(carol.id, xt.id, 'USD');
      await prisma.lotteryDraw.update({ where: { id: dx.id }, data: { closeAt: new Date(Date.now() - 1000), status: 'CLOSED' } });
      await enterDraw(xt.id, 'admin-A', dx.id, { normals: [1, 2, 3, 4, 5, 6], special: 7 });
      await reviewDraw(xt.id, 'admin-B', dx.id);
      const tick = await runLotteryTick(new Date());
      const dxAfter = await prisma.lotteryDraw.findUniqueOrThrow({ where: { id: dx.id } });
      assert.equal(dxAfter.status, 'SETTLED',
        `同一玩家跨批中奖:期次应「已开奖」,实「${dxAfter.status}」—— 本轮 settleErrors=${tick.settleErrors},首个错误:${tick.firstError ?? '无'}(撞唯一约束 = 幂等键没带批次锚)`);
      const won = await prisma.lotteryBet.findMany({ where: { drawId: dx.id, status: 'WON' } });
      assert.equal(won.length, 7, `7 注应全中,实 ${won.length}`);
      const expectPayout = won.reduce((s, b) => s + b.payoutCents, 0n);
      const winEntries = await entriesOf(`lottery-win:${dx.id}:${carol.id}`);
      assert.equal(winEntries.length, 3, `前置:批大小 3 × 7 注应产生 3 条派彩分录,实 ${winEntries.length} —— 批大小注入没生效,这条用例什么也没验`);
      assert.equal(creditTo(winEntries, carolAccs), expectPayout, '三批派彩分录合计应等于逐注派彩之和');
      assert.equal(await getUserBalance(carol.id, xt.id, 'USD'), balBeforeSettle + expectPayout, '跨批派彩到账金额不对');
      await settleDraw(xt.id, dx.id); // 对已开奖期次重跑:不许再入一笔
      assert.equal((await entriesOf(`lottery-win:${dx.id}:${carol.id}`)).length, 3, '重跑结算多出了派彩分录');
      assert.equal(await getUserBalance(carol.id, xt.id, 'USD'), balBeforeSettle + expectPayout, '重跑结算动了余额');
      ok('同一玩家跨三批中奖:结算完成、三批派彩合计逐分正确、重跑不双付');

      // 作废退款:投注中作废,7 注分三批退。
      const dv = await openX('T-XBATCH-VOID');
      for (const option of ['11', '12', '13', '14', '15', '16', '17']) {
        await placeBets({ tenantId: xt.id, userId: carol.id, drawId: dv.id, play: 'tema', entries: [{ option, amountCents: CENTS(5) }] });
      }
      const balBeforeVoidBets = await getUserBalance(carol.id, xt.id, 'USD') + CENTS(35);
      try {
        await voidDraw(xt.id, dv.id, { reason: 'E2E:同一玩家跨批作废退款' });
      } catch (e) {
        assert.fail(`同一玩家跨批作废:voidDraw 抛错 —— ${e instanceof Error ? e.message.split('\n').filter(Boolean).pop() : String(e)}(撞唯一约束 = 退款幂等键没带批次锚)`);
      }
      assert.equal((await prisma.lotteryDraw.findUniqueOrThrow({ where: { id: dv.id } })).status, 'VOIDED', '跨批作废:期次应已作废');
      assert.equal(await prisma.lotteryBet.count({ where: { drawId: dv.id, status: 'PENDING' } }), 0, '跨批作废:还有注单没退');
      const voidEntries = await entriesOf(`lottery-void:${dv.id}:${carol.id}`);
      assert.equal(voidEntries.length, 3, `前置:批大小 3 × 7 注应产生 3 条退款分录,实 ${voidEntries.length}`);
      assert.equal(creditTo(voidEntries, carolAccs), CENTS(35), '三批退款合计应等于本金 $35');
      assert.equal(await getUserBalance(carol.id, xt.id, 'USD'), balBeforeVoidBets, '跨批作废后余额应回到下注前');
      await voidDraw(xt.id, dv.id, { reason: 'E2E:重跑作废' }); // 已作废期次续跑:不许再退
      assert.equal((await entriesOf(`lottery-void:${dv.id}:${carol.id}`)).length, 3, '重跑作废多出了退款分录');
      assert.equal(await getUserBalance(carol.id, xt.id, 'USD'), balBeforeVoidBets, '重跑作废动了余额');
      ok('同一玩家跨三批作废:全额退回、三批退款合计逐分正确、重跑不重退');
      await ledgerBalanced(xt.id);
    } finally {
      _setSettleBatchForTest(null);
    }
  }

  // ── 彩票逐注事件只投给声明「收」的订阅者(战役「六合彩结算吞吐」T03 · PRD 2026-09-17 §3.2 · D-283)──
  // 每张注单结算发一条 `bet.settled`(载荷 `result.drawId` 存在 = 彩票逐注事件)。订阅它的两个订阅者里,
  // `promo-executor` 声明收(PO Q2′=A:彩票注单照旧计入投注类活动),`rebate-accrual` 声明不收
  // (六合彩返水按期在 `lottery.settled` 里算,逐注那一行收到也是直接跳过)。三件事一起钉:
  //   G4   结算一期 N 注 → 该期逐注事件的投递行恰好 N 行,且全是 promo-executor;
  //   G4′  跑一轮补漏之后仍是 N 行 —— 补漏不许把省掉的那一行补回来;
  //   Q2′  不限游戏的投注结算活动,彩票注单照旧发放(投递行少一行不能把这条也砍掉)。
  // 两处刻意与本文件其它用例不同,都是因为 betting_test 是**共享库**(别的会话可能正在造几万注压测数据):
  //   · 直调 settleDraw,不走全局 `runLotteryTick` —— 全局 tick 会顺手结掉别人停在「结算中」的期次;
  //   · 投递用 `dispatchImmediate(本期事件)`,不用 `drain()` —— 当时批投递按 createdAt 全库取最老的 200 行,
  //     别人的积压在前面时轮不到本期,用例会红在与本单无关的地方。(2026-09-18 起 `drain` 已圈租户,
  //     这条理由不再成立;保留 `dispatchImmediate` 是因为它只碰本期这 N 个事件,范围比圈租户更窄。)
  {
    const ft = await prisma.tenant.create({ data: { slug: `lot-e2e-fanout-${Date.now()}`, name: 'Lottery E2E fan-out' } });
    trackTenant(ft.id);
    await saveLotteryConfig(ft.id, { enabled: true, yearMappings: demoYearMappings() });
    const erin = await prisma.user.create({ data: { tenantId: ft.id, username: 'erin', passwordHash: pass } });
    await fund(ft.id, erin.id, 1000);

    // 投注类活动:**不限游戏、不限输赢**,每注发注额 5%(PRD §4「配一条不限游戏的投注结算活动」)
    const betSpec = {
      trigger: { kind: 'event', event: 'bet.settled' },
      window: { startsAt: new Date(Date.now() - 24 * 3600_000).toISOString(), endsAt: null },
      conditions: [],
      actions: [{
        type: 'grantLockedBonus',
        amount: { kind: 'percentOf', of: 'event.betUsdCents', percent: 5, capCents: '2000' },
        params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
      }],
      limits: { perUser: { max: 10, period: 'day' } }, // 投注触发必须设每人限领(规则校验会拒);10 次盖得住本期 5 注
      budgetRef: { kind: 'rule', mode: 'strict' },
    };
    const parsedBetSpec = parseRuleSpec(betSpec);
    assert.ok(parsedBetSpec.ok, `投注类活动:前置 —— 夹具规则本身不合法,执行器会把它计成 invalidRules、一分不发:${JSON.stringify(parsedBetSpec)}`);
    const rule = await prisma.promoRule.create({
      data: {
        tenantId: ft.id, spec: betSpec, triggerKind: 'EVENT', version: 1, contentHash: contentHashOf(betSpec),
        source: 'OPERATOR', status: 'ACTIVE', priority: 100, minEventVersion: 1,
        sourceCampaignId: null, displayName: '投注加奖(不限游戏)', visible: true,
      },
    });
    await prisma.rewardBudget.create({ data: { tenantId: ft.id, scopeKey: `promo:${rule.id}`, currency: 'USD', budgetCents: null, grantedCents: 0n } });
    _clearPromoRuleCacheForTest();

    const closeAt = new Date(Date.now() + 60_000);
    const d = await createDraw(ft.id, { issue: 'T-FANOUT', drawDate: lotteryDayOf(closeAt), closeAt });
    await publishDraw(ft.id, d.id, 'admin-A');
    const picks: Array<[string, string]> = [['tema', '07'], ['tema', '08'], ['liangmian', 'SMALL'], ['sebo', 'BLUE'], ['zhengma', '03']];
    for (const [play, option] of picks) {
      await placeBets({ tenantId: ft.id, userId: erin.id, drawId: d.id, play, entries: [{ option, amountCents: CENTS(10) }] });
    }
    const N = picks.length;
    await prisma.lotteryDraw.update({ where: { id: d.id }, data: { closeAt: new Date(Date.now() - 1000), status: 'CLOSED' } });
    await enterDraw(ft.id, 'admin-A', d.id, { normals: [1, 2, 3, 4, 5, 6], special: 7 });
    await reviewDraw(ft.id, 'admin-B', d.id);
    await settleDraw(ft.id, d.id);
    assert.equal((await prisma.lotteryDraw.findUniqueOrThrow({ where: { id: d.id } })).status, 'SETTLED', '逐注减负:前置 —— 这一期没结完');

    const drawIdOf = (payload: unknown): unknown => {
      const r = (payload as { result?: unknown } | null)?.result;
      return r && typeof r === 'object' ? (r as { drawId?: unknown }).drawId : undefined;
    };
    const perBet = (await prisma.analyticsEvent.findMany({ where: { tenantId: ft.id, type: 'bet.settled' }, select: { id: true, payload: true } }))
      .filter((e) => drawIdOf(e.payload) === d.id);
    assert.equal(perBet.length, N, `逐注减负:前置 —— ${N} 注应有 ${N} 条彩票逐注事件,实 ${perBet.length}(数错了表,下面的断言什么也没验)`);
    const ids = perBet.map((e) => e.id);
    const rowsBySub = async (): Promise<Record<string, number>> => {
      const g = await prisma.eventDispatch.groupBy({ by: ['subscriber'], where: { tenantId: ft.id, eventId: { in: ids } }, _count: { _all: true } });
      return Object.fromEntries(g.map((r) => [r.subscriber, r._count._all]));
    };
    const afterSettle = await rowsBySub();
    const total = Object.values(afterSettle).reduce((a, b) => a + b, 0);
    console.log(`    该期 ${N} 注的逐注投递行:${JSON.stringify(afterSettle)} —— 每注 ${total / N} 行`);
    assert.deepEqual(afterSettle, { 'promo-executor': N },
      `G4:该期 ${N} 条彩票逐注事件应恰好写 ${N} 行投递且全是 promo-executor,实 ${JSON.stringify(afterSettle)}`
      + ' —— 多出来的是声明不收的订阅者(rebate-accrual),写入端没按声明扇出');
    ok(`G4:结算一期 ${N} 注,逐注投递行 = ${N} 行且全是 promo-executor(rebate-accrual 一行不写)`);

    // Q2′:照旧发放。只投本期事件,理由见本块开头。
    for (const id of ids) await dispatchImmediate(id);
    const grants = await prisma.bonusGrant.findMany({ where: { tenantId: ft.id, userId: erin.id }, select: { sourceRef: true, amountCents: true } });
    const bets = await prisma.lotteryBet.findMany({ where: { drawId: d.id }, select: { id: true } });
    const execRows = await prisma.eventDispatch.findMany({ where: { tenantId: ft.id, eventId: { in: ids } }, select: { status: true, lastError: true } });
    assert.deepEqual(grants.map((g) => g.sourceRef).sort(), bets.map((b) => `bet:${b.id}`).sort(),
      `投注类活动:彩票注单应每注各发一笔(锚 = bet:注单号),实 ${JSON.stringify(grants.map((g) => g.sourceRef))}`
      + `;该期投递行状态 ${JSON.stringify(execRows)}`);
    assert.equal(grants.reduce((s, g) => s + g.amountCents, 0n), BigInt(N) * CENTS(0.5), `投注类活动:${N} 注 × $10 × 5% 应合计 $${N * 0.5}`);
    ok('投注类活动照旧触发:不限游戏的投注结算活动,彩票注单每注一笔、金额逐分正确(Q2′=A)');

    // G4′:补漏一轮后仍是 N 行。补漏扫的是**全租户**的时间窗(`AnalyticsEvent.occurredAt`),
    // 共享库上别人的事件会进窗口 —— 所以把本期事件挪进一个没人用的历史窗口,游标也钉在那里,
    // 窗口里只有本租户这 N 条。(事件表「只追加」是产品口径;这里改的是本用例自建租户的夹具行。)
    // 先删掉一行 promo-executor 的投递行当前置:补漏把它补回来,才证明窗口确实罩住了本期事件。
    //
    // 历史时间窗的分工(2026-09-18 战役「六合彩结算吞吐」T08):**本脚本占 2002-01-01**
    // (补漏实际扫 [游标 − 1h, 游标 + 2h) = 2001-12-31T23:00Z ~ 2002-01-01T02:00Z);
    // `scripts/e2e-backfill.ts` 占 2001-01-01 ~ 2001-01-05。两段不相交 —— 原来两边都用 2001-01-01,
    // 同时跑时各自的补漏窗口里都混着对方的事件,「恰好 N 行」会被对方顶歪。
    // 新加用到历史窗口的脚本,另挑一段,并在这里与那边各写一句。
    const CURSOR = 'promo-backfill:dispatch-cursor';
    const T0 = new Date('2002-01-01T00:00:00.000Z');
    const SWEEP_FROM = new Date(T0.getTime() - 3600_000);      // dispatchBackfillSweep 从「游标 − 1h 重叠」起扫
    const SWEEP_TO = new Date(T0.getTime() + 2 * 3600_000);    // graceMs = 0 ⇒ 扫到传进去的 now
    await prisma.analyticsEvent.updateMany({ where: { tenantId: ft.id, id: { in: ids } }, data: { occurredAt: new Date(T0.getTime() + 60_000) } });
    await prisma.eventDispatch.deleteMany({ where: { tenantId: ft.id, eventId: ids[0], subscriber: 'promo-executor' } });
    // 前置:补漏窗口里只有本租户的事件。有别人的 = 共享库上有人占了这段时间窗 —— 往下跑的话,
    // 补漏会给**别人的租户**补上投递行(本脚本的收尾清不到它们),计数也不再只属于本用例。点名红,不静默往下跑。
    const foreign = await prisma.analyticsEvent.groupBy({
      by: ['tenantId'], where: { occurredAt: { gte: SWEEP_FROM, lt: SWEEP_TO }, tenantId: { not: ft.id } }, _count: { _all: true },
    });
    assert.equal(foreign.length, 0,
      `G4′ 前置:补漏窗口 ${SWEEP_FROM.toISOString()} ~ ${SWEEP_TO.toISOString()} 里有别的租户的事件`
      + ` ${JSON.stringify(foreign.map((f) => ({ tenantId: f.tenantId, events: f._count._all })))}`
      + ' —— 共享库上有人占了这段时间窗,补漏会写进别人的租户、计数也不再只属于本用例');
    // 全库补漏游标(SystemState 单行)只在「钉 → 扫一轮 → 恢复」这三步之间被改,断言全部挪到恢复之后,
    // 把别的会话 / 连着 betting_test 的实例在这段时间里跑补漏、从 2002 年起扫的窗口压到最短。
    // `dispatchBackfillSweep` 的窗口只能来自这个游标(没有按参数指定窗口的入口),所以做不到「不改」。
    const savedCursor = await prisma.systemState.findUnique({ where: { key: CURSOR } });
    const pinnedAt = Date.now();
    let pinnedMs = -1;
    const sweep = await (async () => {
      try {
        await prisma.systemState.upsert({ where: { key: CURSOR }, create: { key: CURSOR, value: T0.toISOString() }, update: { value: T0.toISOString() } });
        return await dispatchBackfillSweep(SWEEP_TO, 0);
      } finally {
        if (savedCursor) await prisma.systemState.update({ where: { key: CURSOR }, data: { value: savedCursor.value } });
        else await prisma.systemState.deleteMany({ where: { key: CURSOR } });
        pinnedMs = Date.now() - pinnedAt;
      }
    })();
    assert.equal(sweep.skipped, false, 'G4′:前置 —— 补漏这一轮被跳过了,什么也没验');
    assert.equal(sweep.restored, 1,
      `G4′:这一轮补漏应恰好补回删掉的那 1 行,实 ${sweep.restored} 行 —— 多出来的是窗口里别的事件被补了投递行`
      + '(前置断言之后又有人往这段时间窗写了事件?),少了 = 窗口没罩住本期');
    const afterSweep = await rowsBySub();
    assert.deepEqual(afterSweep, { 'promo-executor': N },
      `G4′:补漏一轮后应仍是 ${N} 行且全是 promo-executor,实 ${JSON.stringify(afterSweep)}(补回来 ${sweep.restored} 行)`
      + ' —— promo-executor 不足 N = 窗口没罩住本期;多出 rebate-accrual = 补漏把省掉的行补回来了');
    ok(`G4′:跑一轮补漏后仍是 ${N} 行 promo-executor(删掉的那行补回来了,rebate-accrual 没被补回来;全库补漏游标被改动 ${pinnedMs} 毫秒)`);
    await ledgerBalanced(ft.id);
  }

  // ── 批内批量写入(战役「六合彩结算吞吐」T04 · PRD 2026-09-17 §3.3 / §4「入账锚」「隔离」)──────────
  // 结算批改注单状态从「逐注 updateMany」换成「一条 UPDATE … RETURNING id」、逐注事件一次批量写。
  // 资金语义必须逐字不变,这一块钉四件事:
  //   Ⓐ 入账锚:同一批「注入失败回滚后重跑」—— 两次算出的四段式键相同、每把键只有一条分录;
  //   Ⓑ 取批之后、抢占之前被别的调用改掉的注单 —— 不进派彩汇总、不发事件,它的终态也不被覆盖;
  //   Ⓒ 两个租户同时结算(并发两个 settleDraw)—— 注单、分录、事件、投递行逐租户核对不串;
  //   Ⓓ 作废同形:退款合计 = 本金、重跑不重退。
  // 每一期都核「注单 settledAt 与期次 settledAt 逐毫秒相等」:批量 SQL 以 UTC 串写时间,写错时区会差出几小时。
  // ⚠️ 这条在「库会话时区 = UTC」的环境里抓不到「改传裸 Date」(本机即如此,T04 证伪 F7 实测仍绿)——
  //    那一半由源码守卫 `test/lotterySettleBatchWrite.test.ts` ④ 钉;这里钉的是写进去的值与期次逐毫秒相等。
  // 共享库说明:这一块直调 settleDraw(不走全局 lottery-tick,理由同上一块);期次进「结算中」之后立刻自己结,
  // 别的会话的 tick 若恰好在这几毫秒里捡走,Ⓐ 的「观察到 3 次批」前置会红并写明原因。
  {
    const bt = await prisma.tenant.create({ data: { slug: `lot-e2e-batchw-${Date.now()}`, name: 'Lottery E2E batch write' } });
    trackTenant(bt.id);
    await saveLotteryConfig(bt.id, { enabled: true, yearMappings: demoYearMappings() });
    const dave = await prisma.user.create({ data: { tenantId: bt.id, username: 'dave', passwordHash: pass } });
    const fay = await prisma.user.create({ data: { tenantId: bt.id, username: 'fay', passwordHash: pass } });
    await fund(bt.id, dave.id, 1000); await fund(bt.id, fay.id, 1000);
    const openIn = async (tenantId: string, issue: string) => {
      const closeAt = new Date(Date.now() + 60_000);
      const d = await createDraw(tenantId, { issue, drawDate: lotteryDayOf(closeAt), closeAt });
      await publishDraw(tenantId, d.id, 'admin-A');
      return d;
    };
    const toSettling = async (tenantId: string, drawId: string, special: number, normals = [1, 2, 3, 4, 5, 6]) => {
      await prisma.lotteryDraw.update({ where: { id: drawId }, data: { closeAt: new Date(Date.now() - 1000), status: 'CLOSED' } });
      await enterDraw(tenantId, 'admin-A', drawId, { normals, special });
      await reviewDraw(tenantId, 'admin-B', drawId);
    };
    const entriesOf = (tenantId: string, prefix: string) => prisma.journalEntry.findMany({
      where: { tenantId, reference: { startsWith: prefix } }, include: { postings: { include: { account: { select: { userId: true } } } } },
    });
    /** 分录记到玩家账户的合计(派彩 / 退款的「到账」一侧)。 */
    const creditedToPlayers = (entries: Awaited<ReturnType<typeof entriesOf>>) =>
      entries.reduce((s, e) => s + e.postings.filter((p) => p.account.userId).reduce((a, p) => a + p.amount, 0n), 0n);
    /** 本租户账本自洽:每条凭证借贷相抵 · 每个有主账户余额 = 分录求和 · 全租户分录合计 0。 */
    const ledgerConsistent = async (tenantId: string, label: string) => {
      const unbalanced = await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT je.id FROM "JournalEntry" je JOIN "Posting" p ON p."journalEntryId" = je.id
        WHERE je."tenantId" = ${tenantId} GROUP BY je.id HAVING SUM(p.amount) <> 0`;
      assert.deepEqual(unbalanced, [], `${label}:有凭证借贷不相抵`);
      const drift = await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT a.id FROM "Account" a LEFT JOIN "Posting" p ON p."accountId" = a.id
        WHERE a."tenantId" = ${tenantId} AND a."userId" IS NOT NULL
        GROUP BY a.id, a.balance HAVING a.balance <> COALESCE(SUM(p.amount), 0)`;
      assert.deepEqual(drift, [], `${label}:有玩家账户余额 ≠ 分录求和`);
      await ledgerBalanced(tenantId);
    };
    /** 注单 settledAt 与期次 settledAt 逐毫秒相等(批量 SQL 写时间的时区口径)。 */
    const settledAtMatches = async (drawId: string, label: string) => {
      const d = await prisma.lotteryDraw.findUniqueOrThrow({ where: { id: drawId }, select: { settledAt: true } });
      const bets = await prisma.lotteryBet.findMany({ where: { drawId }, select: { id: true, settledAt: true } });
      assert.ok(d.settledAt, `${label}:前置 —— 期次没有 settledAt`);
      const off = bets.filter((b) => b.settledAt?.getTime() !== d.settledAt!.getTime());
      assert.deepEqual(off.map((b) => `${b.id}:${b.settledAt?.toISOString()}`), [],
        `${label}:注单 settledAt 应与期次 ${d.settledAt!.toISOString()} 逐毫秒相等(差出整小时 = 批量 SQL 把时间按本地钟面写了)`);
    };
    const perBetEvents = (tenantId: string, drawId: string) => prisma.analyticsEvent.findMany({
      where: { tenantId, type: 'bet.settled', payload: { path: ['result', 'drawId'], equals: drawId } }, select: { id: true, tenantId: true, payload: true },
    });
    const roundIdOf = (payload: unknown) => (payload as { roundId?: string }).roundId;
    const WINS: Array<[string, string]> = [['tema', '07'], ['liangmian', 'SMALL'], ['liangmian', 'ODD'], ['sebo', 'RED'], ['zhengma', '03']];

    // Ⓐ 入账锚:批大小 3、dave 5 注全中 → 两批;第一批入账写完后注入失败(整批回滚),再重跑。
    const dA = await openIn(bt.id, 'T-BW-ANCHOR');
    for (const [play, option] of WINS) {
      await placeBets({ tenantId: bt.id, userId: dave.id, drawId: dA.id, play, entries: [{ option, amountCents: CENTS(10) }] });
    }
    const daveBefore = await getUserBalance(dave.id, bt.id, 'USD');
    const seen: string[][] = [];
    let failOnce = true;
    _setSettleBatchForTest(3);
    _setSettleBatchProbeForTest({
      afterBatch: ({ drawId, journalKeys }) => {
        if (drawId !== dA.id) return;
        seen.push([...journalKeys]);
        if (failOnce) { failOnce = false; throw new Error('E2E 注入:第一批入账写完后回滚'); }
      },
    });
    try {
      await toSettling(bt.id, dA.id, 7);
      await assert.rejects(settleDraw(bt.id, dA.id), /E2E 注入:第一批入账写完后回滚/, 'Ⓐ 前置:注入的失败没有抛出来,这条什么也没验');
      assert.equal(await prisma.lotteryBet.count({ where: { drawId: dA.id, status: 'PENDING' } }), 5, 'Ⓐ 回滚后 5 注应全部仍待结算(第一批整批回滚)');
      assert.equal((await entriesOf(bt.id, `lottery-win:${dA.id}:`)).length, 0, 'Ⓐ 回滚后不应留下任何派彩分录');
      assert.equal(await getUserBalance(dave.id, bt.id, 'USD'), daveBefore, 'Ⓐ 回滚后余额不应变');
      await settleDraw(bt.id, dA.id);
    } finally {
      _setSettleBatchProbeForTest(null);
      _setSettleBatchForTest(null);
    }
    assert.equal(seen.length, 3, `Ⓐ 前置:应观察到 3 次批(失败的第一批 + 重跑的两批),实 ${seen.length} —— 期次可能被别的会话的 tick 捡走了`);
    assert.equal(seen[0].length, 1, `Ⓐ 前置:第一批应恰有 1 把派彩键(dave),实 ${JSON.stringify(seen[0])}`);
    assert.deepEqual(seen[1], seen[0], `Ⓐ 同一批回滚后重跑,四段式入账键应相同:第一次 ${JSON.stringify(seen[0])} / 重跑 ${JSON.stringify(seen[1])}`);
    const wonA = await prisma.lotteryBet.findMany({ where: { drawId: dA.id }, orderBy: { id: 'asc' } });
    assert.ok(wonA.every((b) => b.status === 'WON'), 'Ⓐ 5 注应全中');
    assert.equal(seen[0][0], `lottery-win:${dA.id}:${dave.id}:${wonA[0].id}`, 'Ⓐ 第一批的锚应是本批 dave 取批顺序最靠前的那注');
    const entriesA = await entriesOf(bt.id, `lottery-win:${dA.id}:`);
    assert.deepEqual(entriesA.map((e) => e.idempotencyKey).sort(), [...seen[1], ...seen[2]].sort(), 'Ⓐ 分录应恰好是重跑两批的那两把键,每把一条');
    const payoutA = wonA.reduce((s, b) => s + b.payoutCents, 0n);
    assert.equal(creditedToPlayers(entriesA), payoutA, 'Ⓐ 派彩分录合计应等于逐注派彩之和');
    assert.equal(await getUserBalance(dave.id, bt.id, 'USD'), daveBefore + payoutA, 'Ⓐ 余额应逐分正确');
    await settleDraw(bt.id, dA.id); // 重跑:不许再入账
    assert.equal((await entriesOf(bt.id, `lottery-win:${dA.id}:`)).length, entriesA.length, 'Ⓐ 重跑结算多出了派彩分录');
    assert.equal(await getUserBalance(dave.id, bt.id, 'USD'), daveBefore + payoutA, 'Ⓐ 重跑结算动了余额');
    await settledAtMatches(dA.id, 'Ⓐ');
    ok('Ⓐ 入账锚:同一批注入失败回滚后重跑,四段式键两次相同、每把键一条分录、余额逐分正确、再重跑不双付');

    // Ⓑ 取批之后、抢占之前,别的调用(另一个连接)先把两注改成终态:它们不入账、不发事件、终态不被覆盖。
    const dB = await openIn(bt.id, 'T-BW-RACE');
    for (const [play, option] of WINS.slice(0, 4)) {
      await placeBets({ tenantId: bt.id, userId: dave.id, drawId: dB.id, play, entries: [{ option, amountCents: CENTS(10) }] });
    }
    for (const [play, option] of WINS.slice(0, 2)) {
      await placeBets({ tenantId: bt.id, userId: fay.id, drawId: dB.id, play, entries: [{ option, amountCents: CENTS(10) }] });
    }
    const betsB = await prisma.lotteryBet.findMany({ where: { drawId: dB.id }, orderBy: { id: 'asc' } });
    const daveB = betsB.filter((b) => b.userId === dave.id);
    const fayB = betsB.filter((b) => b.userId === fay.id);
    const taken = [daveB[0].id, fayB[0].id]; // dave 取批顺序第一张 + fay 第一张:锚必须因此后移
    const MARK = 424242n; // 「别的调用」写下的派彩额:抢占条件若失效,它会被本次覆盖
    const takenAt = new Date(Date.now() - 60_000);
    const balB = { dave: await getUserBalance(dave.id, bt.id, 'USD'), fay: await getUserBalance(fay.id, bt.id, 'USD') };
    let raced = 0;
    _setSettleBatchProbeForTest({
      afterFetch: async (ids) => {
        if (raced > 0 || !ids.includes(taken[0])) return;
        raced++;
        await prisma.lotteryBet.updateMany({ where: { tenantId: bt.id, id: { in: taken } }, data: { status: 'WON', payoutCents: MARK, settledAt: takenAt } });
      },
    });
    try {
      await toSettling(bt.id, dB.id, 7);
      await settleDraw(bt.id, dB.id);
    } finally {
      _setSettleBatchProbeForTest(null);
    }
    assert.equal(raced, 1, 'Ⓑ 前置:观察点没在取批之后改到注单,这条什么也没验');
    const afterB = await prisma.lotteryBet.findMany({ where: { drawId: dB.id }, orderBy: { id: 'asc' } });
    for (const id of taken) {
      const b = afterB.find((x) => x.id === id)!;
      assert.equal(b.payoutCents, MARK, `Ⓑ 被别人先改掉的注单 ${id} 的派彩额被本次覆盖了(抢占条件「只改仍是待结算的行」失效)`);
      assert.equal(b.settledAt?.getTime(), takenAt.getTime(), `Ⓑ 被别人先改掉的注单 ${id} 的结算时间被本次覆盖了`);
    }
    const oursB = afterB.filter((b) => !taken.includes(b.id));
    assert.ok(oursB.every((b) => b.status === 'WON'), 'Ⓑ 其余注单应由本次结成中奖');
    const evB = await perBetEvents(bt.id, dB.id);
    assert.deepEqual(evB.map((e) => roundIdOf(e.payload)).sort(), oursB.map((b) => b.id).sort(),
      'Ⓑ 逐注事件应只发给本次实际结掉的注单(被别人改掉的两注不许发)');
    const entriesB = await entriesOf(bt.id, `lottery-win:${dB.id}:`);
    const payOf = (uid: string) => oursB.filter((b) => b.userId === uid).reduce((s, b) => s + b.payoutCents, 0n);
    assert.equal(creditedToPlayers(entriesB), payOf(dave.id) + payOf(fay.id), 'Ⓑ 派彩分录合计应只含本次结掉的注单(别人改掉的不许再入一次账)');
    assert.deepEqual(entriesB.map((e) => e.idempotencyKey).sort(), [
      `lottery-win:${dB.id}:${dave.id}:${daveB[1].id}`, `lottery-win:${dB.id}:${fay.id}:${fayB[1].id}`,
    ].sort(), 'Ⓑ 锚应是本批实际改到的注单里取批顺序最靠前的那张(被别人拿走的第一张之后那张)');
    assert.equal(await getUserBalance(dave.id, bt.id, 'USD'), balB.dave + payOf(dave.id), 'Ⓑ dave 余额不对');
    assert.equal(await getUserBalance(fay.id, bt.id, 'USD'), balB.fay + payOf(fay.id), 'Ⓑ fay 余额不对');
    ok('Ⓑ 取批后被别的调用改掉的注单:不入账、不发事件、终态不被覆盖,锚后移到本批实际改到的第一张');

    // Ⓒ 两个租户同时结算:注单、分录、事件、投递行逐租户核对不串。B 租户开 49,混出中 / 输 / 和。
    const ct = await prisma.tenant.create({ data: { slug: `lot-e2e-batchw2-${Date.now()}`, name: 'Lottery E2E batch write 2' } });
    trackTenant(ct.id);
    await saveLotteryConfig(ct.id, { enabled: true, yearMappings: demoYearMappings() });
    const gus = await prisma.user.create({ data: { tenantId: ct.id, username: 'gus', passwordHash: pass } });
    await fund(ct.id, gus.id, 1000);
    const dC1 = await openIn(bt.id, 'T-BW-ISO-A');
    for (const [play, option] of [...WINS, ['tema', '08'] as [string, string]]) {
      await placeBets({ tenantId: bt.id, userId: fay.id, drawId: dC1.id, play, entries: [{ option, amountCents: CENTS(10) }] });
    }
    const dC2 = await openIn(ct.id, 'T-BW-ISO-B');
    for (const [play, option] of [['tema', '49'], ['tema', '01'], ['liangmian', 'BIG'], ['sebo', 'GREEN']] as Array<[string, string]>) {
      await placeBets({ tenantId: ct.id, userId: gus.id, drawId: dC2.id, play, entries: [{ option, amountCents: CENTS(10) }] });
    }
    await toSettling(bt.id, dC1.id, 7);
    await toSettling(ct.id, dC2.id, 49, [10, 11, 12, 13, 14, 15]);
    const [r1, r2] = await Promise.all([settleDraw(bt.id, dC1.id), settleDraw(ct.id, dC2.id)]);
    assert.deepEqual([r1.settled, r2.settled], [6, 4], `Ⓒ 前置:两期应由这两次调用各自结完(6 / 4 注),实 ${r1.settled} / ${r2.settled}`);
    const iso = [
      { t: bt.id, d: dC1.id, label: 'A 租户' },
      { t: ct.id, d: dC2.id, label: 'B 租户' },
    ];
    for (const { t, d, label } of iso) {
      const bets = await prisma.lotteryBet.findMany({ where: { drawId: d } });
      assert.ok(bets.every((b) => b.tenantId === t && b.status !== 'PENDING'), `Ⓒ ${label}:注单应全部结完且都属于本租户`);
      // 事件与分录**不按租户筛**再查一遍:串到别的租户的行按租户筛是看不见的
      const evs = await prisma.analyticsEvent.findMany({ where: { type: 'bet.settled', payload: { path: ['result', 'drawId'], equals: d } }, select: { id: true, tenantId: true, payload: true } });
      assert.equal(evs.length, bets.length, `Ⓒ ${label}:逐注事件应恰好每注一条,实 ${evs.length} / ${bets.length}`);
      assert.ok(evs.every((e) => e.tenantId === t), `Ⓒ ${label}:逐注事件串到了别的租户`);
      assert.deepEqual(evs.map((e) => roundIdOf(e.payload)).sort(), bets.map((b) => b.id).sort(), `Ⓒ ${label}:逐注事件与注单对不上`);
      const disp = await prisma.eventDispatch.findMany({ where: { eventId: { in: evs.map((e) => e.id) } }, select: { tenantId: true, subscriber: true } });
      assert.equal(disp.length, bets.length, `Ⓒ ${label}:投递行应每注一行(只给 promo-executor),实 ${disp.length}`);
      assert.ok(disp.every((x) => x.tenantId === t && x.subscriber === 'promo-executor'), `Ⓒ ${label}:投递行串租户或投错了订阅者:${JSON.stringify(disp)}`);
      const entries = await prisma.journalEntry.findMany({
        where: { OR: [{ reference: { startsWith: `lottery-win:${d}:` } }, { reference: { startsWith: `lottery-draw:${d}:` } }] }, include: { postings: { include: { account: { select: { tenantId: true, userId: true } } } } },
      });
      assert.ok(entries.length > 0, `Ⓒ ${label}:前置 —— 这一期一条派彩 / 和局分录都没有,这条什么也没验`);
      assert.ok(entries.every((e) => e.tenantId === t && e.postings.every((p) => p.account.tenantId === t)), `Ⓒ ${label}:派彩分录或它的账户串到了别的租户`);
      const credited = entries.reduce((s, e) => s + e.postings.filter((p) => p.account.userId).reduce((a, p) => a + p.amount, 0n), 0n);
      assert.equal(credited, bets.reduce((s, b) => s + b.payoutCents, 0n), `Ⓒ ${label}:派彩 + 和局退款合计应等于逐注派彩之和`);
      await settledAtMatches(d, `Ⓒ ${label}`);
      await ledgerConsistent(t, `Ⓒ ${label}`);
    }
    const outcomesB = (await prisma.lotteryBet.findMany({ where: { drawId: dC2.id }, select: { status: true } })).map((b) => b.status).sort();
    assert.deepEqual(outcomesB, ['DRAWN', 'DRAWN', 'LOST', 'WON'], `Ⓒ 前置:B 租户这期应混出中 / 输 / 和(开 49),实 ${outcomesB.join(',')}`);
    ok('Ⓒ 两个租户同时结算:注单、事件、投递行、派彩分录逐租户核对不串,金额逐分,账本自洽');

    // Ⓓ 作废同形:B 租户投注中作废,退款合计 = 本金、settledAt 一致、重跑不重退。
    const dD = await openIn(ct.id, 'T-BW-VOID');
    for (const option of ['21', '22', '23']) {
      await placeBets({ tenantId: ct.id, userId: gus.id, drawId: dD.id, play: 'tema', entries: [{ option, amountCents: CENTS(5) }] });
    }
    const gusBeforeVoid = await getUserBalance(gus.id, ct.id, 'USD');
    await voidDraw(ct.id, dD.id, { reason: 'E2E:批量写入作废' });
    assert.ok((await prisma.lotteryBet.findMany({ where: { drawId: dD.id } })).every((b) => b.status === 'VOIDED'), 'Ⓓ 注单应全部作废');
    const voidEntries = await entriesOf(ct.id, `lottery-void:${dD.id}:`);
    assert.equal(creditedToPlayers(voidEntries), CENTS(15), 'Ⓓ 退款合计应等于本金 $15');
    assert.equal(await getUserBalance(gus.id, ct.id, 'USD'), gusBeforeVoid + CENTS(15), 'Ⓓ 余额应回到下注前');
    // 在重跑之前核:重跑作废会再抢占一次期次(VOIDED → VOIDED)并把期次的 settledAt 刷成重跑时刻,那是改写前就有的行为
    await settledAtMatches(dD.id, 'Ⓓ');
    await voidDraw(ct.id, dD.id, { reason: 'E2E:重跑作废' });
    assert.equal((await entriesOf(ct.id, `lottery-void:${dD.id}:`)).length, voidEntries.length, 'Ⓓ 重跑作废多出了退款分录');
    await ledgerConsistent(bt.id, 'T04 收尾 · A 租户');
    await ledgerConsistent(ct.id, 'T04 收尾 · B 租户');
    ok('Ⓓ 作废同形:退款合计 = 本金、重跑不重退;两租户收尾账本自洽(借贷相抵、余额 = 分录求和)');
  }

  // ── T05:分轮续跑(战役「六合彩结算吞吐」T05 · PRD 2026-09-17-lottery-settle-throughput §3.4)──────────────
  // `lottery-tick` 每轮结算有预算、多期按批轮询、只差收尾的先收尾;滞留判据改成「10 分钟没有进展」并分卡住 / 积压。
  // 六件事各一段:G3(小预算每轮至多一批且每轮有进展)· 多期并发(轮换 + 积压)· 卡住 · 收尾优先 ·
  // 不饿死(兼滞留「分轮中每轮有进展不黄」)· 隔离(两租户交替推进,场馆归属按各自租户取)。
  //
  // ⚠️ **这一段必须走全局 `runLotteryTick`**(那正是要验的东西),而 betting_test 是共享库:别的会话的期次
  // 若也在「结算中」,本轮的批会被它们分走;别的进程的 tick 若捡走本用例的期次,轮换顺序就不是本进程排的。
  // 所以每一轮都过 `tickMine` 三道核对,被干扰时**点名原因红**,不静默误判:
  //   ① 跑之前:全库「结算中」的期次必须全是本段的;
  //   ② 两轮之间:本段期次的待结注数不许变(变了 = 别的进程在结它们);
  //   ③ 本轮之内:本段期次待结注数的减少量 = summary 报的本轮结算注数(对不上 = 有别的进程并发结算)。
  // 批次顺序由结算批观察点记录(`afterBatch` 在批事务提交前触发,一批一条)。
  {
    const T05_VENUE_KEY = autoVenueKey('inhouse', 'lottery');
    const mkT = async (tag: string) => {
      const t = await prisma.tenant.create({ data: { slug: `lot-e2e-t05-${tag}-${Date.now()}`, name: `Lottery E2E T05 ${tag}` } });
      trackTenant(t.id);
      await saveLotteryConfig(t.id, { enabled: true, yearMappings: demoYearMappings() });
      return t.id;
    };
    const mkP = async (tenantId: string, name: string) => {
      const u = await prisma.user.create({ data: { tenantId, username: name, passwordHash: pass } });
      await fund(tenantId, u.id, 1000);
      return u.id;
    };
    /** 开一期 → 逐注单独下(注单 id 递增、按批大小分批)→ 封盘 → 录号,停在「待审核」。 */
    const readyDraw = async (tenantId: string, userId: string, issue: string, bets: Array<[string, string]>) => {
      const closeAt = new Date(Date.now() + 60_000);
      const d = await createDraw(tenantId, { issue, drawDate: lotteryDayOf(closeAt), closeAt });
      await publishDraw(tenantId, d.id, 'admin-A');
      for (const [play, option] of bets) {
        await placeBets({ tenantId, userId, drawId: d.id, play, entries: [{ option, amountCents: CENTS(10) }] });
      }
      await prisma.lotteryDraw.update({ where: { id: d.id }, data: { closeAt: new Date(Date.now() - 1000), status: 'CLOSED' } });
      await enterDraw(tenantId, 'admin-A', d.id, { normals: [1, 2, 3, 4, 5, 6], special: 7 });
      return d.id;
    };
    const toSettlingNow = async (tenantId: string, drawId: string) => {
      const r = await reviewDraw(tenantId, 'admin-B', drawId);
      assert.ok(r.settling, `前置:${drawId} 审核后应进「结算中」`);
    };
    /**
     * 把期次的 updatedAt 往回拨(= 「进入结算中」发生在 N 毫秒前)。显式给值时 Prisma 不再自动刷 @updatedAt;
     * 走 Prisma 而不是裸 SQL(`test/regressionCoverage.test.ts`:无时区列 + 非 UTC 会话会差 8 小时)。
     * 拨没拨成由后面的滞留断言自己证明(拨不成的话「积压 2 期」那条就红)。
     */
    const ageDraw = async (tenantId: string, drawId: string, agoMs: number) => {
      const r = await prisma.lotteryDraw.updateMany({ where: { id: drawId, tenantId }, data: { updatedAt: new Date(Date.now() - agoMs) } });
      assert.equal(r.count, 1, `前置:把期次 ${drawId} 的 updatedAt 往回拨没改到行`);
    };
    const LOSE = (n: number): Array<[string, string]> => Array.from({ length: n }, (_, i) => ['tema', String(11 + i)]);
    const WIN7: Array<[string, string]> = [['tema', '07'], ['liangmian', 'SMALL'], ['liangmian', 'ODD'], ['sebo', 'RED'], ['zhengma', '03'], ['zhengma', '01'], ['zhengmate', 'P1:01']];
    const statusOf = async (drawId: string) => (await prisma.lotteryDraw.findUniqueOrThrow({ where: { id: drawId }, select: { status: true } })).status;
    const pendingOf = async (drawIds: string[]) => {
      const rows = await prisma.lotteryBet.groupBy({ by: ['drawId'], where: { drawId: { in: drawIds }, status: 'PENDING' }, _count: { _all: true } });
      return new Map(drawIds.map((id) => [id, rows.find((r) => r.drawId === id)?._count._all ?? 0]));
    };

    /** 一段用例的共享库干扰核对(见段首 ①②③)。 */
    const scope = (mine: string[]) => {
      let last: Map<string, number> | null = null;
      return async (label: string) => {
        const foreign = (await prisma.lotteryDraw.findMany({ where: { status: 'SETTLING' }, select: { id: true, tenantId: true } }))
          .filter((d) => !mine.includes(d.id));
        assert.deepEqual(foreign.map((d) => `${d.tenantId}/${d.id}`), [],
          `${label}:共享库里有别的期次也在「结算中」—— 本轮的批会被它们分走,这条判不了(等它们结完再跑;不是产品缺陷)`);
        const before = await pendingOf(mine);
        if (last) {
          for (const [id, n] of last) {
            assert.equal(before.get(id), n, `${label}:期次 ${id} 在两轮之间从 ${n} 注待结变成 ${before.get(id)} 注 —— 共享库上有别的进程(别人的 lottery-tick)在结它,本用例的顺序判定作废(不是产品缺陷)`);
          }
        }
        const s = await runLotteryTick(new Date());
        const after = await pendingOf(mine);
        let delta = 0;
        for (const id of mine) delta += (before.get(id) ?? 0) - (after.get(id) ?? 0);
        assert.equal(delta, s.settledBets,
          `${label}:本轮本进程报结了 ${s.settledBets} 注,而本用例的期次少了 ${delta} 注待结 —— 有别的进程在并发结算(或 summary 的注单数报错了)`);
        last = after;
        return s;
      };
    };

    let vclock = 0;
    const order: string[] = [];
    _setSettleBatchForTest(3);
    _setSettleBatchProbeForTest({ afterBatch: ({ drawId }) => { order.push(drawId); vclock += 400; } });
    try {
      // ── G3:注入 1 毫秒预算 —— 每轮至多一批(保底那一批),每轮都有进展,最终金额逐分正确 ──
      {
        const t = await mkT('g3'); const p = await mkP(t, 'g3p');
        const d = await readyDraw(t, p, 'T05-G3', WIN7);
        const balBefore = await getUserBalance(p, t, 'USD');
        await toSettlingNow(t, d);
        _setSettleBudgetForTest(1);
        const tick = scope([d]);
        const rounds: Array<{ batches: number; bets: number; finished: number; left: number; exhausted: boolean; status: string }> = [];
        for (let i = 0; i < 6 && (await statusOf(d)) === 'SETTLING'; i++) {
          const s = await tick(`G3 第 ${i + 1} 轮`);
          assert.equal(s.resumed, 1, `G3 第 ${i + 1} 轮:本轮应只捡到本期这一期,实 ${s.resumed}`);
          assert.ok(s.settleBatches <= 1, `G3 第 ${i + 1} 轮:1 毫秒预算下每轮至多一批,实 ${s.settleBatches} 批`);
          assert.ok(s.settleBatches === 1 || s.drawsFinished === 1, `G3 第 ${i + 1} 轮:这一轮既没结一批也没收尾 —— 没有进展`);
          rounds.push({ batches: s.settleBatches, bets: s.settledBets, finished: s.drawsFinished, left: s.drawsLeft, exhausted: s.settleBudgetExhausted, status: await statusOf(d) });
        }
        assert.deepEqual(rounds, [
          { batches: 1, bets: 3, finished: 0, left: 1, exhausted: true, status: 'SETTLING' },
          { batches: 1, bets: 3, finished: 0, left: 1, exhausted: true, status: 'SETTLING' },
          { batches: 1, bets: 1, finished: 1, left: 0, exhausted: false, status: 'SETTLED' },
        ], 'G3:每轮的批数 / 注单数 / 结完期数 / 留待下轮期数 / 预算是否用尽 与实际不一致');
        const won = await prisma.lotteryBet.findMany({ where: { tenantId: t, drawId: d, status: 'WON' } });
        assert.equal(won.length, 7, `G3:7 注应全中,实 ${won.length}`);
        const expect = won.reduce((s, b) => s + b.payoutCents, 0n);
        assert.equal(await getUserBalance(p, t, 'USD'), balBefore + expect, 'G3:三轮分批派彩后余额与逐注派彩之和不符');
        await ledgerBalanced(t);
        ok('T05 G3:1 毫秒预算下每轮恰好一批、三轮结完,期次在结完前保持结算中,summary 逐轮与实际一致,派彩逐分正确');
      }

      // ── 多期并发 + 积压:一轮只够 2 批(虚拟时钟:每批 400、预算 700),4 期同时结算 ────────────────
      {
        const t = await mkT('multi'); const p = await mkP(t, 'mp');
        const ids: string[] = [];
        for (const k of ['A', 'B', 'C', 'D']) ids.push(await readyDraw(t, p, `T05-M-${k}`, LOSE(6)));
        for (const id of ids) await toSettlingNow(t, id);
        // 四期都「进结算中」11~14 分钟了、一注没结(A 最老):没分到批的就是滞留;按先后拨开,顺序不靠 id 撞运气。
        for (const [i, id] of ids.entries()) await ageDraw(t, id, (14 - i) * 60_000);
        _setSettleBudgetForTest(700, () => vclock);
        const tick = scope(ids);
        const perRound: string[][] = [];
        const tag = (id: string) => 'ABCD'[ids.indexOf(id)] ?? `?${id}`;
        order.length = 0;
        const r1 = await tick('多期并发 第 1 轮');
        perRound.push(order.splice(0).map(tag));
        assert.deepEqual(perRound[0], ['A', 'B'], `多期并发 第 1 轮应给 A、B 各一批,实 ${perRound[0].join(',')}`);
        assert.equal(r1.settleBudgetExhausted, true, '多期并发 第 1 轮:C、D 没分到,预算应报用尽');
        assert.equal(r1.staleSettling, 2, `多期并发 第 1 轮:没分到批的 C、D 已 10 分钟没进展,应数 2 期滞留,实 ${r1.staleSettling}`);
        const v1 = TICK_WORDS(r1) ?? '';
        assert.match(v1, /积压:2 期结算中超过 10 分钟没有进展,本轮结算能力已用满/, `预算用尽时滞留应说「积压」:${v1}`);
        assert.doesNotMatch(v1, /卡住:/, `预算用尽却说成了「卡住」:${v1}`);
        const r2 = await tick('多期并发 第 2 轮');
        perRound.push(order.splice(0).map(tag));
        assert.deepEqual(perRound[1], ['C', 'D'], `多期并发 第 2 轮应轮到 C、D,实 ${perRound[1].join(',')} —— 轮询没按「最近进展」排,或一期结完才下一期`);
        assert.deepEqual(new Set([...perRound[0], ...perRound[1]]), new Set(['A', 'B', 'C', 'D']), '连续两轮内应每一期都分到过一批');
        assert.equal(r2.staleSettling, 0, `多期并发 第 2 轮:四期在两轮内都有过进展,不该有滞留,实 ${r2.staleSettling}`);
        for (let i = 3; i <= 6 && (await Promise.all(ids.map(statusOf))).some((st) => st === 'SETTLING'); i++) {
          await tick(`多期并发 第 ${i} 轮`);
          perRound.push(order.splice(0).map(tag));
        }
        assert.deepEqual(perRound, [['A', 'B'], ['C', 'D'], ['A', 'B'], ['C', 'D']], `多期并发:四轮的分配顺序不对:${JSON.stringify(perRound)}`);
        assert.deepEqual(await Promise.all(ids.map(statusOf)), ['SETTLED', 'SETTLED', 'SETTLED', 'SETTLED']);
        await ledgerBalanced(t);
        ok('T05 多期并发:一轮 2 批、4 期同时结算,按最近进展轮换(AB → CD → AB → CD),连续两轮内每期都分到;没分到且 10 分钟无进展的报「积压」');
      }

      // ── 卡住:结算中 11 分钟一注没结,且本轮预算没用尽(这一期每轮都在报错)──────────────────────
      {
        const t = await mkT('stuck');
        const closeAt = new Date(Date.now() - 60_000);
        const d = await createDraw(t, { issue: 'T05-STUCK', drawDate: lotteryDayOf(closeAt), closeAt });
        // 没录开奖号就进了「结算中」:settleDraw 每轮都抛「尚未录入开奖号码」—— 最直接的「有能力却推不动」。
        await prisma.lotteryDraw.update({ where: { id: d.id }, data: { status: 'SETTLING' } });
        await ageDraw(t, d.id, 11 * 60_000);
        _setSettleBudgetForTest(null);
        try {
          const s = await scope([d.id])('卡住');
          assert.equal(s.staleSettling, 1, `卡住:一期结算中 11 分钟没进展,应数 1 期滞留,实 ${s.staleSettling}`);
          assert.equal(s.settleBudgetExhausted, false, '卡住:本轮只有这一期且它抛错了,预算不该报用尽');
          assert.ok(s.settleErrors >= 1, '前置:这一期应抛错(没录开奖号)');
          const v = TICK_WORDS(s) ?? '';
          assert.match(v, /卡住:1 期结算中超过 10 分钟没有进展/, `预算没用尽时滞留应说「卡住」:${v}`);
          assert.match(v, /玩家奖金还没派出去/, `「卡住」要点名玩家奖金还没派出去:${v}`);
          assert.doesNotMatch(v, /积压:/, `预算没用尽却说成了「积压」:${v}`);
        } finally {
          // 立刻离开「结算中」:别的会话的 tick 会每轮在它上面抛错,本段后面的用例也会被它干扰。
          await prisma.lotteryDraw.deleteMany({ where: { id: d.id, tenantId: t } });
        }
        ok('T05 卡住:结算中 11 分钟没进展且本轮预算没用尽 → 黄灯说「卡住」、点名玩家奖金还没派出去');
      }

      // ── 收尾优先:一期只差收尾(待结 0、未标已开奖)+ 一期大期次 → 先收尾,大期次仍拿到保底那一批 ─────
      {
        const t = await mkT('fin'); const p = await mkP(t, 'fp');
        const g = await readyDraw(t, p, 'T05-F-BIG', LOSE(9));
        const f = await readyDraw(t, p, 'T05-F-DONE', LOSE(6));
        await toSettlingNow(t, g);
        await toSettlingNow(t, f);
        // 造「最后一批恰好用完上一轮预算」:6 注 / 批 3 → 结满 2 批就返回,不再查是否已空。
        order.length = 0;
        const pre = await settleDraw(t, f, undefined, { maxBatches: 2 });
        assert.deepEqual([pre.batches, pre.settled, pre.drained, await statusOf(f)], [2, 6, false, 'SETTLING'],
          '前置:结满 2 批的那次调用应停在「待结 0、还没标已开奖」');
        assert.equal((await pendingOf([f])).get(f), 0);
        order.length = 0;
        _setSettleBudgetForTest(1);
        const s = await scope([g, f])('收尾优先');
        assert.equal(await statusOf(f), 'SETTLED', '收尾优先:只差收尾的那一期应在这一轮标成已开奖');
        const settledEvt = await prisma.analyticsEvent.count({ where: { tenantId: t, type: 'lottery.settled', payload: { path: ['drawId'], equals: f } } });
        assert.equal(settledEvt, 1, `收尾优先:收尾应发出恰好一条「本期结算了」事件,实 ${settledEvt}`);
        assert.deepEqual(order.splice(0), [g], '收尾优先:大期次当轮应拿到保底那一批(收尾不占保底)');
        assert.deepEqual([s.settleBatches, s.settledBets, s.drawsFinished, s.drawsLeft], [1, 3, 1, 1],
          `收尾优先:本轮应是 1 批 3 注、结完 1 期、留 1 期,实 ${JSON.stringify([s.settleBatches, s.settledBets, s.drawsFinished, s.drawsLeft])}`);
        _setSettleBudgetForTest(null);
        await scope([g])('收尾优先 · 结完大期次');
        assert.equal(await statusOf(g), 'SETTLED');
        await ledgerBalanced(t);
        ok('T05 收尾优先:只差收尾的期次先标已开奖并发出结算事件(不算批),大期次当轮仍拿到保底那一批');
      }

      // ── 不饿死 + 滞留「分轮中每轮有进展不黄」:先进大期次、后进小期次,1 毫秒预算 ─────────────────────
      {
        const t = await mkT('fair'); const p = await mkP(t, 'np');
        const big = await readyDraw(t, p, 'T05-N-BIG', LOSE(9));
        const small = await readyDraw(t, p, 'T05-N-SMALL', LOSE(6));
        await toSettlingNow(t, big);
        await toSettlingNow(t, small);
        // 大期次「进结算中」已 11 分钟:按旧判据(结算中超过 10 分钟)它第一轮就会被报滞留,而它每轮都在推进。
        await ageDraw(t, big, 11 * 60_000);
        _setSettleBudgetForTest(1);
        const tick = scope([big, small]);
        const seq: string[] = [];
        order.length = 0;
        for (let i = 1; i <= 8 && ((await statusOf(big)) === 'SETTLING' || (await statusOf(small)) === 'SETTLING'); i++) {
          const s = await tick(`不饿死 第 ${i} 轮`);
          assert.equal(s.staleSettling, 0, `不饿死 第 ${i} 轮:两期每轮都有进展(或刚进结算中),不该报滞留,实 ${s.staleSettling} —— 滞留判据又在看「进结算中多久」了?`);
          const v = TICK_WORDS(s) ?? '';
          assert.doesNotMatch(v, /卡住:|积压:/, `不饿死 第 ${i} 轮:每轮有进展却亮了滞留黄灯:${v}`);
          seq.push(...order.splice(0).map((id) => (id === big ? 'big' : id === small ? 'small' : `?${id}`)));
        }
        assert.deepEqual(seq, ['big', 'small', 'big', 'small', 'big'],
          `不饿死:应从第二轮起轮到小期次、两期轮流推进,实 ${seq.join(' → ')}`);
        assert.deepEqual([await statusOf(big), await statusOf(small)], ['SETTLED', 'SETTLED']);
        ok('T05 不饿死:先进的大期次与后进的小期次轮流推进直到都结完;大期次进结算中 11 分钟但每轮有进展,不亮滞留黄灯');
      }

      // ── 隔离:两个租户各一期同时结算,一轮里交替推进;场馆归属按各自租户取 ─────────────────────────
      // 甲租户有六合彩场馆行 → 经验 100%;乙租户没有 → 已解析、归不到场馆 → 经验 0(`coefBpsOf` 三态表)。
      // 场馆缓存键若丢了租户,先解析的那家的结果会被另一家拿去用,两边总有一边算错。
      {
        const tA = await mkT('isoA'); const tB = await mkT('isoB');
        await seedRebateVenue(tA, { categoryKey: 'lottery', vendorKey: 'inhouse' });
        const pA = await mkP(tA, 'ia'); const pB = await mkP(tB, 'ib');
        const dA = await readyDraw(tA, pA, 'T05-I-A', LOSE(6));
        const dB = await readyDraw(tB, pB, 'T05-I-B', LOSE(6));
        await toSettlingNow(tA, dA);
        await toSettlingNow(tB, dB);
        _setSettleBudgetForTest(null);
        order.length = 0;
        const s = await scope([dA, dB])('隔离');
        assert.deepEqual(order.splice(0).map((id) => (id === dA ? '甲' : id === dB ? '乙' : `?${id}`)), ['甲', '乙', '甲', '乙'],
          '隔离:两个租户的期次应在同一轮里交替推进');
        assert.equal(s.drawsFinished, 2);
        const [uA, uB] = await Promise.all([
          prisma.user.findUniqueOrThrow({ where: { id: pA }, select: { vipXp: true, wageredPoints: true } }),
          prisma.user.findUniqueOrThrow({ where: { id: pB }, select: { vipXp: true, wageredPoints: true } }),
        ]);
        assert.equal(uA.wageredPoints, CENTS(60), '前置:甲租户玩家流水应为 $60');
        assert.equal(uB.wageredPoints, CENTS(60), '前置:乙租户玩家流水应为 $60');
        assert.equal(uA.vipXp, CENTS(60), `隔离:甲租户有场馆行(${T05_VENUE_KEY}),经验应按 100% 计 $60,实 ${uA.vipXp} —— 场馆归属拿了乙租户的结果?`);
        assert.equal(uB.vipXp, 0n, `隔离:乙租户没有场馆行,经验应为 0,实 ${uB.vipXp} —— 场馆归属拿了甲租户的结果(缓存键丢了租户)`);
        await ledgerBalanced(tA); await ledgerBalanced(tB);
        ok('T05 隔离:两租户期次在同一轮交替推进;场馆归属按各自租户取(有场馆行的经验 100%、没有的 0),不串');
      }
    } finally {
      _setSettleBudgetForTest(null);
      _setSettleBatchProbeForTest(null);
      _setSettleBatchForTest(null);
    }
  }

  // ── T06b:结算后效果可续跑(战役「六合彩结算吞吐」T06b · PRD 2026-09-17-lottery-settle-throughput §3.5)──────────
  // 中奖信 / 大奖标记 / VIP 定级改由「本期结算了」事件的订阅者 `lottery-post-settle` 按期成组做,
  // 锚(`LotteryDrawEffect`)与信 / 标记同一个事务;触发 = 结算收尾即时投递 + 批量投递兜底。
  // 六段各自成立(纪律 ②⁷):基本面 + 即时投递 + 双租户隔离 · 即时投递失败后兜底 · 冲正赛跑 ·
  // G5 发信中途失败 · 冲正穿插分组发信 · 上线过渡(含大奖来源)。
  //
  // 两处刻意与本文件主线不同,都是因为 betting_test 是**共享库**:
  //   · 直调 `settleDraw`,不走全局 `runLotteryTick`(那会顺手结掉别人停在「结算中」的期次);
  //     「同一轮 lottery-tick 结束时中奖信已发出」由主线 T-001 那一段钉(它走的就是 tick);
  //   · 批量兜底用 `dispatchPendingBatch`(要验的正是批量那条路),**圈在该段自建租户里**(`onlyTenantId`,
  //     T08:不拿别的会话的行去投),且每次之前先核该期投递行**还是本用例留下的样子**
  //     (pending + 预期的尝试次数)—— 别的进程的 promo-dispatch 先处理掉它时,
  //     点名原因红,不把「别人做的」当成「兜底做的」。
  // 人群全部由本段自建租户圈定;「几封信 / 几条标记 / 几个锚」与 `docs/campaigns/2026-09-17-六合彩结算吞吐/
  // verify/t06b/t06b-measure.ts` 同一套查询(那份在改前代码上先跑过一次,证明它数得对:3 封 / 1 条 / 0 个)。
  {
    const BIG_RULE = { enabled: true, thresholdUsd: 100 };
    const mkT = async (tag: string, config: Record<string, unknown>) => {
      const t = await prisma.tenant.create({ data: { slug: `lot-e2e-t06b-${tag}-${Date.now()}`, name: `Lottery E2E T06b ${tag}`, config: config as Prisma.InputJsonValue } });
      trackTenant(t.id);
      await saveLotteryConfig(t.id, { enabled: true, yearMappings: demoYearMappings() });
      return t.id;
    };
    const mkP = async (tenantId: string, name: string) => {
      const u = await prisma.user.create({ data: { tenantId, username: name, passwordHash: pass } });
      await fund(tenantId, u.id, 1000);
      return u.id;
    };
    const WIN_BIG: [string, string] = ['tema', '07']; // $10 → $489.95,过 $100 阈值
    const WIN_S: [string, string] = ['liangmian', 'SMALL']; // $10 → $19.90
    const WIN_O: [string, string] = ['liangmian', 'ODD']; // $10 → $19.90
    const LOSE: [string, string] = ['tema', '08'];
    /** 开一期 → 各人下注 → 封盘 → 录号(01..06 特 07)→ 审核,停在「结算中」。 */
    const settlingDraw = async (tenantId: string, issue: string, bets: Array<[string, [string, string]]>) => {
      const closeAt = new Date(Date.now() + 60_000);
      const d = await createDraw(tenantId, { issue, drawDate: lotteryDayOf(closeAt), closeAt });
      await publishDraw(tenantId, d.id, 'admin-A');
      for (const [userId, [play, option]] of bets) {
        await placeBets({ tenantId, userId, drawId: d.id, play, entries: [{ option, amountCents: CENTS(10) }] });
      }
      await prisma.lotteryDraw.update({ where: { id: d.id }, data: { closeAt: new Date(Date.now() - 1000), status: 'CLOSED' } });
      await enterDraw(tenantId, 'admin-A', d.id, { normals: [1, 2, 3, 4, 5, 6], special: 7 });
      await reviewDraw(tenantId, 'admin-B', d.id);
      return d.id;
    };
    /** 结一期,并确认**是本进程**赢得了收尾抢占(否则后面的计数说的是别人的事)。 */
    const settleMine = async (tenantId: string, drawId: string, label: string) => {
      const r = await settleDraw(tenantId, drawId);
      assert.equal(r.finalized, true, `${label}:前置 —— 这一期的收尾不是本进程做的(共享库上别的进程的 lottery-tick 先结了它),下面的计数说的是别人的事`);
    };
    // 数三样:与 verify/t06b/t06b-measure.ts 同一套查询(人群由租户圈定)。
    const effectsOf = async (tenantId: string, drawId: string) => ({
      notices: await prisma.notification.findMany({
        where: { tenantId, audience: 'USER', senderLabel: '六合彩开奖' },
        select: { targetUserId: true, senderType: true, title: true, body: true, createdAt: true },
      }),
      flags: await prisma.riskFlag.findMany({ where: { tenantId, type: 'big_win' }, select: { userId: true, severity: true, detail: true } }),
      anchors: await prisma.lotteryDrawEffect.findMany({ where: { tenantId, drawId }, select: { userId: true, kind: true, tenantId: true } }),
    });
    const countBy = <T,>(rows: T[], key: (r: T) => string | null) => {
      const m = new Map<string, number>();
      for (const r of rows) { const k = key(r) ?? '(null)'; m.set(k, (m.get(k) ?? 0) + 1); }
      return m;
    };
    const lotteryFlags = (flags: Array<{ userId: string; detail: unknown }>) =>
      flags.filter((f) => (f.detail as { source?: unknown } | null)?.source === 'hk6');
    const anchorsOf = (anchors: Array<{ userId: string; kind: string }>, kind: string) => anchors.filter((a) => a.kind === kind).map((a) => a.userId).sort();
    /** 本期的 lottery.settled 事件(载荷按 drawId 认)。 */
    const settledEventOf = async (tenantId: string, drawId: string) => {
      const evs = await prisma.analyticsEvent.findMany({ where: { tenantId, type: 'lottery.settled' } });
      const mine = evs.filter((e) => (e.payload as { drawId?: unknown } | null)?.drawId === drawId);
      assert.equal(mine.length, 1, `前置:该期应恰有 1 条「本期结算了」事件,实 ${mine.length}`);
      return mine[0];
    };
    const postRowOf = async (tenantId: string, drawId: string) => {
      const ev = await settledEventOf(tenantId, drawId);
      const row = await prisma.eventDispatch.findFirst({ where: { tenantId, eventId: ev.id, subscriber: 'lottery-post-settle' } });
      assert.ok(row, '前置:该期没有 lottery-post-settle 的投递行 —— 扇出没写(注册表没就绪?)');
      return row!;
    };
    /** 批量兜底:先核投递行还是本用例留下的样子,再跑批量投递直到它离开 pending。 */
    const batchDeliver = async (tenantId: string, drawId: string, label: string, wantAttempts: number) => {
      const before = await postRowOf(tenantId, drawId);
      assert.ok(before.status === 'pending' && before.attempts === wantAttempts,
        `${label}:批量兜底之前,该期结算后效果的投递行应是 pending / 已尝试 ${wantAttempts} 次,实「${before.status}」/ ${before.attempts} 次`
        + `(lastError:${before.lastError ?? '无'})—— 不是本用例做的:共享库上别的进程先处理了它`
        + `(「订阅者未注册」= 那个进程跑的是没有本订阅者的旧代码)`);
      for (let i = 0; i < 20; i++) {
        await dispatchPendingBatch(200, undefined, tenantId); // 只投本用例这个租户的行(共享库,理由见 drain)
        if ((await postRowOf(tenantId, drawId)).status !== 'pending') break;
      }
      const after = await postRowOf(tenantId, drawId);
      assert.equal(after.status, 'done', `${label}:批量兜底之后投递行应是 done,实「${after.status}」(lastError:${after.lastError ?? '无'})`);
    };
    const asDispatchEvent = (e: Awaited<ReturnType<typeof settledEventOf>>) => ({
      id: e.id, tenantId: e.tenantId, userId: e.userId, type: e.type as 'lottery.settled', version: e.version, payload: e.payload, occurredAt: e.occurredAt,
    });
    const expectedBody = (usd: string) => `本期开奖号码 01 02 03 04 05 06 特 07。您中奖派彩 $${usd} 已到账,详情见六合彩页的「我的投注」。`;

    try {
      // ── ① 基本面 + 即时投递 + 双租户隔离 ──────────────────────────────────────────
      const silver = DEFAULT_VIP_TIERS[1].xpThresholdCents;
      const tA = await mkT('a', { risk: { bigWin: BIG_RULE }, vip: { enabled: true } });
      const tB = await mkT('b', { risk: { bigWin: BIG_RULE } });
      const A = { big: await mkP(tA, 'a-big'), w1: await mkP(tA, 'a-w1'), w2: await mkP(tA, 'a-w2'), lose: await mkP(tA, 'a-lose') };
      const B = { big: await mkP(tB, 'b-big'), w1: await mkP(tB, 'b-w1'), lose: await mkP(tB, 'b-lose') };
      // a-w1 的经验已够白银而等级还是 0:本期结完应被定级(改前由 accruePostSettlement 逐人做)
      await prisma.user.update({ where: { id: A.w1 }, data: { vipXp: silver, vipLevel: 0 } });
      const dA = await settlingDraw(tA, 'T06B-A', [[A.big, WIN_BIG], [A.w1, WIN_S], [A.w2, WIN_O], [A.lose, LOSE]]);
      const dB = await settlingDraw(tB, 'T06B-B', [[B.big, WIN_BIG], [B.w1, WIN_S], [B.lose, LOSE]]);
      await Promise.all([settleMine(tA, dA, '基本面 甲'), settleMine(tB, dB, '基本面 乙')]);
      // 不跑任何批量投递:此刻看到的全是即时投递做的
      for (const [tag, tid2, dId, P, winners] of [
        ['甲', tA, dA, A, [A.big, A.w1, A.w2]], ['乙', tB, dB, B, [B.big, B.w1]],
      ] as const) {
        const row = await postRowOf(tid2, dId);
        assert.equal(row.status, 'done', `即时投递(${tag}):结算一返回,该期结算后效果的投递行就应是 done,实「${row.status}」—— 收尾没有即时投递,在等批量`);
        const e = await effectsOf(tid2, dId);
        const perUser = countBy(e.notices, (n) => n.targetUserId);
        for (const u of winners) assert.equal(perUser.get(u), 1, `基本面(${tag}):每个中奖玩家恰好一封中奖信,${u} 实 ${perUser.get(u) ?? 0}`);
        assert.equal(perUser.get(P.lose), undefined, `基本面(${tag}):输家不收中奖信`);
        assert.equal(e.notices.length, winners.length, `基本面(${tag}):中奖信总数应 = 中奖人数 ${winners.length},实 ${e.notices.length}`);
        const bigN = e.notices.find((n) => n.targetUserId === P.big)!;
        assert.deepEqual({ senderType: bigN.senderType, title: bigN.title, body: bigN.body },
          { senderType: 'TENANT', title: `${tag === '甲' ? 'T06B-A' : 'T06B-B'} 期开奖 · 恭喜中奖`, body: expectedBody('489.95') },
          `基本面(${tag}):中奖信文案与改前不一致(D-284 ①)`);
        assert.equal(e.notices.find((n) => n.targetUserId === P.w1)!.body, expectedBody('19.90'));
        assert.deepEqual(e.flags.map((f) => ({ userId: f.userId, severity: f.severity, detail: f.detail })),
          [{ userId: P.big, severity: 'MEDIUM', detail: { payoutUsd: 490, source: 'hk6', currency: 'USD' } }],
          `基本面(${tag}):过阈值的恰好一条大奖标记,detail / 严重度与改前逐字相同`);
        assert.deepEqual(anchorsOf(e.anchors, 'WIN_NOTICE'), [...winners].sort(), `基本面(${tag}):每个中奖玩家一个中奖信锚`);
        assert.deepEqual(anchorsOf(e.anchors, 'BIG_WIN'), [P.big], `基本面(${tag}):大奖玩家一个大奖锚`);
        assert.ok(e.anchors.every((a) => a.tenantId === tid2), `隔离(${tag}):锚串到了别的租户`);
        const own = new Set((await prisma.user.findMany({ where: { tenantId: tid2 }, select: { id: true } })).map((u) => u.id));
        assert.ok(e.notices.every((n) => n.targetUserId && own.has(n.targetUserId)), `隔离(${tag}):中奖信发给了别的租户的人`);
        assert.ok(e.flags.every((f) => own.has(f.userId)), `隔离(${tag}):大奖标记落在了别的租户的人身上`);
      }
      assert.ok((await prisma.user.findUniqueOrThrow({ where: { id: A.w1 } })).vipLevel >= 1, '基本面:经验已够白银的玩家本期结完应被定级');
      assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: A.w2 } })).vipLevel, 0, '基本面:经验不够的不升级');
      // 重复投递(至少一次语义下的正常事件):直接再跑一次 handler,一封不多
      const reSum = await runLotteryPostSettle(asDispatchEvent(await settledEventOf(tA, dA)));
      assert.deepEqual([reSum.notices, reSum.bigWins], [0, 0], '重复投递:锚在就不再发信、不再建标记');
      const eA2 = await effectsOf(tA, dA);
      assert.equal(eA2.notices.length, 3, '重复投递后中奖信仍是 3 封');
      assert.equal(eA2.flags.length, 1, '重复投递后大奖标记仍是 1 条');
      await ledgerBalanced(tA); await ledgerBalanced(tB);
      ok('T06b 基本面:每个中奖玩家恰好一封(文案逐字不变)、过阈值恰好一条大奖标记(detail/严重度不变)、该升级的升级、输家不收;即时投递在结算返回前做完;两租户同时结算不串;重复投递不重发');

      // ── ② 即时投递失败 → 批量兜底后恰好一封 ─────────────────────────────────────────
      const tC = await mkT('c', { risk: { bigWin: BIG_RULE } });
      const C = { big: await mkP(tC, 'c-big'), w1: await mkP(tC, 'c-w1') };
      const dC = await settlingDraw(tC, 'T06B-C', [[C.big, WIN_BIG], [C.w1, WIN_S]]);
      _setPostSettleImmediateForTest(false);
      try { await settleMine(tC, dC, '兜底'); } finally { _setPostSettleImmediateForTest(true); }
      const eC0 = await effectsOf(tC, dC);
      assert.deepEqual([eC0.notices.length, eC0.flags.length, eC0.anchors.length], [0, 0, 0], '兜底:前置 —— 即时投递已关,结算返回时不该有任何结算后效果');
      await batchDeliver(tC, dC, '兜底', 0);
      await dispatchPendingBatch(200, undefined, tC); // 再跑一轮也不多(只投 tC —— 兜底这一段的租户)
      const eC = await effectsOf(tC, dC);
      const cPer = countBy(eC.notices, (n) => n.targetUserId);
      assert.deepEqual([cPer.get(C.big), cPer.get(C.w1)], [1, 1], '兜底:批量投递后每个中奖玩家恰好一封');
      assert.equal(eC.flags.length, 1, '兜底:恰好一条大奖标记');
      ok('T06b 即时投递失败:结算返回时零封信,批量兜底之后每人恰好一封、大奖恰好一条');

      // ⚠️ 原「③ 冲正赛跑」场景(即时投递失败 → 运营冲正 → 批量兜底跑到该行 → 零信/零标记/零锚)
      // 已随「六合彩冲正」功能整体下线(2026-09-22)一并删除 —— `reverseSettledDraw` 已不存在。

      // ── ③ G5:第二组锚已写、信未写时失败 → 重试后每人恰好一封、大奖恰好一条 ──────────────────
      const tE = await mkT('e', { risk: { bigWin: BIG_RULE } });
      const E = { big: await mkP(tE, 'e-big'), w1: await mkP(tE, 'e-w1'), w2: await mkP(tE, 'e-w2') };
      const dE = await settlingDraw(tE, 'T06B-E', [[E.big, WIN_BIG], [E.w1, WIN_S], [E.w2, WIN_O]]);
      const eWinners = [E.big, E.w1, E.w2].sort();
      _setPostSettleGroupForTest(2);
      let injected = 0;
      _setPostSettleProbeForTest({
        afterAnchors: ({ kind, group }) => {
          if (kind === 'WIN_NOTICE' && group === 1 && injected === 0) { injected++; throw new Error('注入:第二组锚已写、信还没写时失败(G5)'); }
        },
      });
      try {
        await settleMine(tE, dE, 'G5'); // 即时投递:第二组失败 → 投递行回 pending(已尝试 1 次)
        assert.equal(injected, 1, 'G5:前置 —— 注入点没被走到(中奖人数没跨两组?)');
        const eE0 = await effectsOf(tE, dE);
        const e0 = countBy(eE0.notices, (n) => n.targetUserId);
        assert.deepEqual(eWinners.map((u) => e0.get(u) ?? 0), [1, 1, 0], 'G5:前置 —— 第一组已提交(两人各一封),第二组整组回滚(零封)');
        assert.deepEqual(anchorsOf(eE0.anchors, 'WIN_NOTICE'), eWinners.slice(0, 2), 'G5:前置 —— 第二组的锚应随信一起回滚');
        await batchDeliver(tE, dE, 'G5 重试', 1);
      } finally { _setPostSettleProbeForTest(null); _setPostSettleGroupForTest(null); }
      const eE = await effectsOf(tE, dE);
      const ePer = countBy(eE.notices, (n) => n.targetUserId);
      assert.deepEqual(eWinners.map((u) => ePer.get(u) ?? 0), [1, 1, 1],
        `G5:重试后每个中奖玩家恰好一封,实 ${JSON.stringify(eWinners.map((u) => ePer.get(u) ?? 0))} —— 0 = 锚先提交了而信没发(锚与信不在同一个事务);2 = 重试重发`);
      assert.equal(eE.flags.length, 1, `G5:重试后大奖标记恰好一条,实 ${eE.flags.length}`);
      assert.deepEqual(anchorsOf(eE.anchors, 'WIN_NOTICE'), eWinners, 'G5:重试后三个中奖锚齐');
      ok('T06b G5:发完第一组、第二组中途失败 → 第二组整组回滚,重试后每人恰好一封、大奖恰好一条');

      // ⚠️ 原「⑤ 冲正穿插分组发信」场景(第一组提交后、第二组开始前冲正 → 第二组零封信、零个锚)
      // 已随「六合彩冲正」功能整体下线(2026-09-22)一并删除 —— `reverseSettledDraw` 已不存在。

      // ── ④ 上线过渡 + 大奖来源 ───────────────────────────────────────────────────
      // 造一期「旧代码已结完、已直接发过信、已报过大奖、没有锚、结算于 50 分钟前」,由批量兜底处理:
      //   old1:旧格式中奖信 + 旧大奖标记都在(结算之后)→ 只补锚,不发第二封、不建第二条;
      //   old2:一封标题相同但**早于**本期 settledAt 的信(别的彩种同期号)→ 不当成本期已发,照常发一封;
      //   carol:结算之后在自研游戏中了个大奖(big_win,source = 游戏码)→ 不当成本期旧标记,本期照建。
      const tG = await mkT('g', { risk: { bigWin: BIG_RULE } });
      const G = { old1: await mkP(tG, 'g-old1'), old2: await mkP(tG, 'g-old2'), carol: await mkP(tG, 'g-carol') };
      const dG = await settlingDraw(tG, 'T06B-G', [[G.old1, WIN_BIG], [G.old2, WIN_S], [G.carol, WIN_BIG]]);
      _setPostSettleImmediateForTest(false);
      try { await settleMine(tG, dG, '上线过渡'); } finally { _setPostSettleImmediateForTest(true); }
      const MIN = 60_000; const t0 = Date.now();
      await prisma.lotteryDraw.update({ where: { id: dG }, data: { settledAt: new Date(t0 - 50 * MIN) } });
      const oldNotice = (userId: string, usd: string, at: number) => prisma.notification.create({ data: {
        tenantId: tG, audience: 'USER', targetUserId: userId, senderType: 'TENANT', senderLabel: '六合彩开奖',
        title: 'T06B-G 期开奖 · 恭喜中奖', body: expectedBody(usd), createdAt: new Date(at),
      } });
      await oldNotice(G.old1, '489.95', t0 - 49 * MIN);
      await oldNotice(G.old2, '19.90', t0 - 120 * MIN); // 早于本期 settledAt
      await prisma.riskFlag.create({ data: { tenantId: tG, userId: G.old1, type: 'big_win', severity: 'MEDIUM', detail: { payoutUsd: 490, source: 'hk6', currency: 'USD' }, createdAt: new Date(t0 - 49 * MIN) } });
      await prisma.riskFlag.create({ data: { tenantId: tG, userId: G.carol, type: 'big_win', severity: 'MEDIUM', detail: { payoutUsd: 800, source: 'dice', currency: 'USD' }, createdAt: new Date(t0 - 30 * MIN) } });
      const gSums: PostSettleSummary[] = [];
      _setPostSettleProbeForTest({ onSummary: (s) => gSums.push({ ...s }) });
      try { await batchDeliver(tG, dG, '上线过渡', 0); } finally { _setPostSettleProbeForTest(null); }
      const eG = await effectsOf(tG, dG);
      const gPer = countBy(eG.notices, (n) => n.targetUserId);
      assert.equal(gPer.get(G.old1), 1, `上线过渡:旧代码已发过信的玩家不许收第二封,实 ${gPer.get(G.old1)}`);
      assert.equal(gPer.get(G.old2), 2, `上线过渡:早于本期 settledAt 的同标题信不是本期的 —— 本期仍要发一封(连那封旧的共 2 封),实 ${gPer.get(G.old2)}`);
      assert.equal(gPer.get(G.carol), 1, '上线过渡:没有旧信的照常一封');
      const gFlags = countBy(lotteryFlags(eG.flags), (f) => f.userId);
      assert.equal(gFlags.get(G.old1), 1, `上线过渡:旧代码已建过大奖标记的玩家不许建第二条,实 ${gFlags.get(G.old1)}`);
      assert.equal(gFlags.get(G.carol), 1,
        `过渡 · 大奖来源:结算后在自研游戏中的大奖(source = 游戏码)不是本期的 —— 本期仍要建自己的大奖标记,实 ${gFlags.get(G.carol) ?? 0}`);
      assert.deepEqual(anchorsOf(eG.anchors, 'WIN_NOTICE'), [G.old1, G.old2, G.carol].sort(), '上线过渡:中奖信锚补齐');
      assert.deepEqual(anchorsOf(eG.anchors, 'BIG_WIN'), [G.old1, G.carol].sort(), '上线过渡:大奖锚补齐');
      assert.equal(gSums[0]?.legacyAnchored, 2, `上线过渡:应恰好认出 2 处旧痕迹(old1 的信 + 标记)只补锚,实 ${JSON.stringify(gSums)}`);
      ok('T06b 上线过渡:旧代码发过的信 / 建过的标记只补锚不重做;早于 settledAt 的同标题信、别的游戏的大奖都不被当成本期旧痕迹');
    } finally {
      _setPostSettleImmediateForTest(true);
      _setPostSettleProbeForTest(null);
      _setPostSettleGroupForTest(null);
    }
  }

  // ── T07:对冲刷佣检测按人查关联(战役「六合彩结算吞吐」T07 · D-294)──────────
  // 结算收尾的对冲检测改成「每人查一次关联、到对立面里只看这些人」,告警结果必须与旧写法相同。
  // 这里走真路径(真会话 / 真提现地址 → `linkedAccounts` → 结算收尾抢占赢家那一支):
  //   第一期:两对关联账户押对立面(一对量级相当、一对不相当)+ 一对不关联的押对立面 → 恰好前一对被标记、各一条;
  //           重跑检测不重复标;
  //   第二期:只靠「同提现地址」关联的一对 → 被标记,且详情里「共用提现地址」为真(取 A 这一侧的查询结果)。
  // 人群由本段自建租户圈定(betting_test 是共享库);直调 `settleDraw` 并确认收尾是本进程做的。
  {
    const t = await prisma.tenant.create({ data: { slug: `lot-e2e-t07-${Date.now()}`, name: 'Lottery E2E T07' } });
    trackTenant(t.id);
    await saveLotteryConfig(t.id, { enabled: true, yearMappings: demoYearMappings() });
    const mkH = async (name: string) => {
      const u = await prisma.user.create({ data: { tenantId: t.id, username: `${name}-${t.id.slice(-6)}`, passwordHash: pass } });
      await fund(t.id, u.id, 1000);
      return u;
    };
    const session = (userId: string, ip: string) => prisma.session.create({
      data: { userId, tokenHash: `t07-${t.id}-${userId}`, expiresAt: new Date(Date.now() + 3_600_000), ip, userAgent: 'e2e-t07 shared device', lastSeenAt: new Date() },
    });
    const p1 = await mkH('hedge-p1'); const p2 = await mkH('hedge-p2'); // 同 IP 关联 · 量级相当($10 vs $10)
    const q1 = await mkH('hedge-q1'); const q2 = await mkH('hedge-q2'); // 同 IP 关联 · 量级不相当($20 vs $5)
    const r1 = await mkH('hedge-r1'); const r2 = await mkH('hedge-r2'); // 不关联 · 量级相当
    await session(p1.id, '198.18.7.1'); await session(p2.id, '198.18.7.1');
    await session(q1.id, '198.18.7.2'); await session(q2.id, '198.18.7.2');
    await session(r1.id, '198.18.7.3'); await session(r2.id, '198.18.7.4');

    const settleWith = async (issue: string, bets: Array<[string, string, number]>) => {
      const closeAt = new Date(Date.now() + 60_000);
      const d = await createDraw(t.id, { issue, drawDate: lotteryDayOf(closeAt), closeAt });
      await publishDraw(t.id, d.id, 'admin-A');
      for (const [userId, option, dollars] of bets) {
        await placeBets({ tenantId: t.id, userId, drawId: d.id, play: 'liangmian', entries: [{ option, amountCents: CENTS(dollars) }] });
      }
      await prisma.lotteryDraw.update({ where: { id: d.id }, data: { closeAt: new Date(Date.now() - 1000), status: 'CLOSED' } });
      await enterDraw(t.id, 'admin-A', d.id, { normals: [1, 2, 3, 4, 5, 6], special: 7 });
      await reviewDraw(t.id, 'admin-B', d.id);
      const r = await settleDraw(t.id, d.id);
      assert.equal(r.finalized, true, `T07 ${issue}:前置 —— 这一期的收尾不是本进程做的(共享库上别的进程的 lottery-tick 先结了它),下面的标记说的是别人的事`);
      return d.id;
    };
    const hedgeFlags = () => prisma.riskFlag.findMany({ where: { tenantId: t.id, type: 'hedge_betting' }, select: { userId: true, severity: true, detail: true } });

    // 第一期
    const d1 = await settleWith('T07-1', [
      [p1.id, 'BIG', 10], [q1.id, 'BIG', 20], [r1.id, 'BIG', 10],
      [p2.id, 'SMALL', 10], [q2.id, 'SMALL', 5], [r2.id, 'SMALL', 10],
    ]);
    const f1 = await hedgeFlags();
    assert.deepEqual(f1.map((f) => f.userId).sort(), [p1.id, p2.id].sort(),
      `T07 第一期:应恰好标记同 IP 且量级相当的那一对(p1 / p2)各一条;量级不相当的 q 对、不关联的 r 对都不许标。实标 ${JSON.stringify(f1.map((f) => f.userId))}`);
    for (const f of f1) {
      const d = f.detail as Record<string, unknown>;
      assert.equal(f.severity, 'HIGH', 'T07:对冲标记是高危');
      assert.deepEqual(Object.keys(d).sort(), ['accounts', 'amounts', 'drawId', 'play', 'sharedWithdrawalAddress', 'sides', 'why'].sort(), `T07:详情字段应与改前逐字相同,实 ${Object.keys(d)}`);
      assert.equal(d.drawId, d1);
      assert.equal(d.play, 'liangmian');
      // 谁当 A 取决于注单从库里取回的先后(查询没写排序,改前改后同一份输入),所以只断言成对的内容
      assert.deepEqual([...(d.sides as string[])].sort(), ['BIG', 'SMALL']);
      assert.deepEqual(d.amounts, ['1000', '1000']);
      assert.deepEqual([...(d.accounts as string[])].sort(), [p1.username, p2.username].sort(), 'T07:详情里是这一对的用户名');
      assert.equal(d.sharedWithdrawalAddress, false, 'T07:p1 没有提现地址');
      assert.equal(typeof d.why, 'string');
    }
    ok('T07 对冲检测:关联且量级相当的一对被标记(两人各一条,详情字段齐全);量级不相当的关联对、不关联的对都不标');

    const tenantRow = (await prisma.tenant.findUnique({ where: { id: t.id } }))!;
    const again = await evaluateLotteryHedge({ tenant: tenantRow, drawId: d1 });
    assert.equal(again.pairs, 1, `T07 重跑:仍应找出同一对,实 ${again.pairs}`);
    assert.equal(again.flagged, 0, `T07 重跑:24 小时内不许重复建标记,实新建 ${again.flagged}`);
    assert.ok(again.lookups <= 3, `T07 重跑:每面 3 人,只该在一面逐人查关联(至多 3 人),实查 ${again.lookups} 人`);
    assert.equal((await hedgeFlags()).length, 2, 'T07 重跑:标记仍是 2 条');
    ok('T07 对冲检测:重跑不重复标;关联查询只在一面逐人查');

    // 第二期:只靠同提现地址关联的一对(无会话)
    const s1 = await mkH('hedge-s1'); const s2 = await mkH('hedge-s2');
    for (const u of [s1, s2]) {
      await prisma.transaction.create({ data: { tenantId: t.id, userId: u.id, type: 'WITHDRAWAL', status: 'CANCELLED', currency: 'USDT', amount: 1000n, toAddress: `0xe2e-t07-${t.id}` } });
    }
    const d2 = await settleWith('T07-2', [[s2.id, 'EVEN', 8], [s1.id, 'ODD', 10]]);
    const f2 = (await hedgeFlags()).filter((f) => (f.detail as { drawId?: unknown }).drawId === d2);
    assert.deepEqual(f2.map((f) => f.userId).sort(), [s1.id, s2.id].sort(), `T07 第二期:同提现地址的一对应被标记,实 ${JSON.stringify(f2.map((f) => f.userId))}`);
    for (const f of f2) {
      const d = f.detail as Record<string, unknown>;
      // 两面与两个金额要逐位对应:押双的是 $8、押单的是 $10(不论谁当 A)
      const sides = d.sides as string[]; const amounts = d.amounts as string[];
      assert.deepEqual(Object.fromEntries(sides.map((s, i) => [s, amounts[i]])), { EVEN: '800', ODD: '1000' }, `T07 第二期:两面与金额没对上,实 ${JSON.stringify(d)}`);
      assert.equal(d.sharedWithdrawalAddress, true, 'T07 第二期:A 共用过提现地址,详情应为真');
    }
    ok('T07 对冲检测:只靠同提现地址关联的一对也被标记,详情「共用提现地址」取 A 这一侧');
  }

  // 清理不再写在这里:两个临时租户都已 trackTenant,由 runE2E 在**成功与异常两条出口**
  // 各清一次(删除面由 schema 的 tenantId 列自动枚举,加表不会漏)。
  console.log(`\n✅ 六合彩 E2E 全部通过(${passed} 断言)`);
}

runE2E(main, '六合彩 E2E');
