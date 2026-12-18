// T05 实机验收夹具:把平台「服务状况」页上「六合彩封盘与开奖」那一行造成「卡住」或「积压」两种黄灯。
//
// 做法:在**自建租户**里造真期次 → 跑一次真的 `runLotteryTick` → 把结果按调度器同一形状
// (`{ ok, ranAt, elapsedMs, summary, degraded }`,见 `src/lib/scheduler.ts` 的 runDueJobs)写进
// `SystemState` 的 `cron:lottery-tick` 那一行 —— 服务状况页读的就是这一行。不走 `runDueJobs`:
// 它按 60 秒间隔认领,认不认得到取决于共享库上别人什么时候跑过,验收不该靠运气。
//
//   · stuck   —— 一期「结算中」、没录开奖号(每轮都抛错)、进结算中 11 分钟;本轮预算没用尽 → 「卡住」
//   · backlog —— 三期「结算中」、各 6 注、进结算中 11~13 分钟;每轮预算注入成 1 毫秒(仅本夹具进程内)
//                → 本轮只结最老那一期的一批,另两期没分到 → 「积压」
//   · --clean —— 把 `cron:lottery-tick` 那一行**原样放回**进门时拍的快照,删掉自建租户、算子与会话
//
// 进门拍快照(只拍一次,存进 SystemState 的 `t05-verify:cron-snapshot`),出门原样放回 ——
// 同一轮里再跑 stuck / backlog 不会覆盖快照(「快照要用改动前那一刻那一份」)。
//
// ⚠️ backlog 用了 `_setSettleBudgetForTest`(本夹具进程内生效,不影响任何别的进程)。那个注入口的守卫
// 只扫 src / scripts,所以对本文件是瞎的 —— 这里如实写明,本文件只许连 betting_test(下面第一行断言)。
// ⚠️ runLotteryTick 是全库的:共享库上别人停在「结算中」的期次也会被本轮推进(与任何一次真 tick 相同)。
//
// 用法(在仓库根目录):
//   DATABASE_URL=…betting_test npx tsx docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t05/t05-live-fixture.ts stuck
//   DATABASE_URL=…betting_test npx tsx docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t05/t05-live-fixture.ts backlog
//   DATABASE_URL=…betting_test npx tsx docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t05/t05-live-fixture.ts --clean
import crypto from 'node:crypto';
import { prisma } from '../../../../../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../../../../../src/lib/ledger';
import { lotteryDayOf, demoYearMappings } from '../../../../../src/lib/lotteryConfig';
import {
  saveLotteryConfig, createDraw, publishDraw, placeBets, enterDraw, reviewDraw, runLotteryTick,
  _setSettleBatchForTest, _setSettleBudgetForTest,
} from '../../../../../src/lib/lottery';
import { DEGRADED_OF } from '../../../../../src/lib/cronDegraded';
import { purgeTenants } from '../../../../../scripts/e2eCleanup';

const SLUG = 't05-verify';
const EMAIL = 't05-verify-platform@e2e.local';
const CRON_KEY = 'cron:lottery-tick';
const SNAP_KEY = 't05-verify:cron-snapshot';
const MIN = 60_000;

async function tenantId(): Promise<string> {
  const t = await prisma.tenant.findUnique({ where: { slug: SLUG } })
    ?? await prisma.tenant.create({ data: { slug: SLUG, name: 'T05 验收租户' } });
  await saveLotteryConfig(t.id, { enabled: true, yearMappings: demoYearMappings() });
  return t.id;
}

/** 平台算子 + 会话(tenantId 为空 = 平台侧)。全程不涉及密码。 */
async function platformSession(): Promise<string> {
  const op = await prisma.operator.upsert({
    where: { email: EMAIL },
    update: { tenantId: null, isSuper: true, status: 'ACTIVE' },
    create: { email: EMAIL, tenantId: null, isSuper: true, status: 'ACTIVE', passwordHash: 'x-not-a-valid-bcrypt-hash-verify-only' },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({
    data: { operatorId: op.id, tokenHash: crypto.createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + 6 * 3_600_000) },
  });
  return token;
}

/** 进门拍快照(只拍一次)。 */
async function snapshotOnce() {
  if (await prisma.systemState.findUnique({ where: { key: SNAP_KEY } })) return;
  const row = await prisma.systemState.findUnique({ where: { key: CRON_KEY } });
  await prisma.systemState.create({
    data: { key: SNAP_KEY, value: JSON.stringify(row ? { value: row.value, updatedAt: row.updatedAt.toISOString() } : null) },
  });
}

/** 先把本租户上一次造的「结算中」期次清掉(连注单),两种状态互不串。 */
async function clearSettling(tid: string) {
  const ds = await prisma.lotteryDraw.findMany({ where: { tenantId: tid, status: 'SETTLING' }, select: { id: true } });
  if (ds.length === 0) return;
  // 注单与账本留着无妨(整租户在 --clean 时一并删);期次改成已作废,离开「结算中」。
  await prisma.lotteryBet.updateMany({ where: { tenantId: tid, drawId: { in: ds.map((d) => d.id) }, status: 'PENDING' }, data: { status: 'VOIDED' } });
  await prisma.lotteryDraw.updateMany({ where: { tenantId: tid, id: { in: ds.map((d) => d.id) } }, data: { status: 'VOIDED' } });
}

async function age(tid: string, id: string, agoMs: number) {
  await prisma.lotteryDraw.updateMany({ where: { tenantId: tid, id }, data: { updatedAt: new Date(Date.now() - agoMs) } });
}

/** 跑一次真 tick,按调度器同一形状写进服务状况页读的那一行。 */
async function tickAndRecord(label: string) {
  const now = new Date();
  const t0 = Date.now();
  const summary = await runLotteryTick(now);
  const degraded = DEGRADED_OF['lottery-tick'](summary);
  const outcome = { ok: true, ranAt: now.toISOString(), elapsedMs: Date.now() - t0, summary, ...(degraded ? { degraded } : {}) };
  await prisma.systemState.upsert({
    where: { key: CRON_KEY }, update: { value: JSON.stringify(outcome).slice(0, 2000) }, create: { key: CRON_KEY, value: JSON.stringify(outcome).slice(0, 2000) },
  });
  console.log(`[${label}] summary`, JSON.stringify({
    resumed: summary.resumed, settleBatches: summary.settleBatches, settledBets: summary.settledBets, drawsFinished: summary.drawsFinished,
    drawsLeft: summary.drawsLeft, settleBudgetExhausted: summary.settleBudgetExhausted, staleSettling: summary.staleSettling, settleErrors: summary.settleErrors,
  }));
  console.log(`[${label}] 降级文案:${degraded ?? '(无)'}`);
}

async function stuck() {
  const tid = await tenantId();
  await clearSettling(tid);
  const closeAt = new Date(Date.now() - MIN);
  const d = await createDraw(tid, { issue: `T05-STUCK-${Date.now()}`, drawDate: lotteryDayOf(closeAt), closeAt });
  await prisma.lotteryDraw.updateMany({ where: { tenantId: tid, id: d.id }, data: { status: 'SETTLING' } });
  await age(tid, d.id, 11 * MIN);
  await tickAndRecord('卡住');
}

async function backlog() {
  const tid = await tenantId();
  await clearSettling(tid);
  const user = await prisma.user.create({ data: { tenantId: tid, username: `t05p-${Date.now()}`, passwordHash: 'x'.repeat(60) } });
  await prisma.$transaction(async (tx) => {
    const u = await getOrCreateAccount(tx, { tenantId: tid, type: 'USER', currency: 'USD', userId: user.id });
    const ext = await getOrCreateAccount(tx, { tenantId: tid, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, { repeatable: 'T05 验收夹具入金:每次运行各造一个新玩家', tenantId: tid, type: 'DEPOSIT', reference: `t05-seed:${user.id}`, postings: [{ account: ext, amount: -100_000n }, { account: u, amount: 100_000n }] });
  });
  const ids: string[] = [];
  for (let k = 0; k < 3; k++) {
    const closeAt = new Date(Date.now() + MIN);
    const d = await createDraw(tid, { issue: `T05-BACKLOG-${Date.now()}-${k}`, drawDate: lotteryDayOf(closeAt), closeAt });
    await publishDraw(tid, d.id, 't05-admin-A');
    for (let i = 0; i < 6; i++) {
      await placeBets({ tenantId: tid, userId: user.id, drawId: d.id, play: 'tema', entries: [{ option: String(11 + i), amountCents: 1000n }] });
    }
    await prisma.lotteryDraw.updateMany({ where: { tenantId: tid, id: d.id }, data: { closeAt: new Date(Date.now() - 1000), status: 'CLOSED' } });
    await enterDraw(tid, 't05-admin-A', d.id, { normals: [1, 2, 3, 4, 5, 6], special: 7 });
    await reviewDraw(tid, 't05-admin-B', d.id);
    ids.push(d.id);
  }
  for (const [i, id] of ids.entries()) await age(tid, id, (13 - i) * MIN);
  _setSettleBatchForTest(3);
  _setSettleBudgetForTest(1);
  try {
    await tickAndRecord('积压');
  } finally {
    _setSettleBudgetForTest(null);
    _setSettleBatchForTest(null);
  }
}

async function clean() {
  const snap = await prisma.systemState.findUnique({ where: { key: SNAP_KEY } });
  if (snap) {
    const orig = JSON.parse(snap.value) as { value: string; updatedAt: string } | null;
    if (orig) {
      await prisma.systemState.update({ where: { key: CRON_KEY }, data: { value: orig.value, updatedAt: new Date(orig.updatedAt) } });
    } else {
      await prisma.systemState.deleteMany({ where: { key: CRON_KEY } });
    }
    await prisma.systemState.delete({ where: { key: SNAP_KEY } });
    console.log(`已把 ${CRON_KEY} 放回进门快照(updatedAt ${orig?.updatedAt ?? '原本不存在'})`);
  }
  const op = await prisma.operator.findUnique({ where: { email: EMAIL } });
  if (op) {
    const s = await prisma.operatorSession.deleteMany({ where: { operatorId: op.id } });
    await prisma.operator.delete({ where: { id: op.id } });
    console.log(`已删平台算子与 ${s.count} 条会话`);
  }
  const t = await prisma.tenant.findUnique({ where: { slug: SLUG } });
  if (t) { await purgeTenants([t.id]); console.log('已删自建租户及其全部数据'); }
  const left = await prisma.tenant.count({ where: { slug: SLUG } }) + await prisma.operator.count({ where: { email: EMAIL } })
    + await prisma.systemState.count({ where: { key: SNAP_KEY } });
  console.log(`残留:${left}(应为 0)`);
}

async function main() {
  if (!/\/betting_test(\?|$)/.test(process.env.DATABASE_URL ?? '')) throw new Error('本夹具只许连 betting_test');
  const mode = process.argv[2];
  if (mode === '--clean') { await clean(); return; }
  if (mode !== 'stuck' && mode !== 'backlog') throw new Error('用法:stuck | backlog | --clean');
  await snapshotOnce();
  if (mode === 'stuck') await stuck(); else await backlog();
  const token = await platformSession();
  console.log(`平台会话 cookie:bs_admin_session=${token}`);
}

main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
