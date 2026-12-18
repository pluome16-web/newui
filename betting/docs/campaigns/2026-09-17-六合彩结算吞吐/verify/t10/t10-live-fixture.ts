// T10 实机夹具:造两种部署形态下服务状况页要看的几种状态,用完原样放回。
//
// 自建两个租户(`t10-live-a` 造滞留 · `t10-live-b` 什么都不造,看它全绿)+ 各一个租户超管会话 + 一个平台超管会话。
// 六合彩那一行的「任务本身跑没跑」与「结算能力用满没有」读全局 `SystemState['cron:lottery-tick']`:
// 本夹具进门拍一次快照(存进 `t10-live:cron-snapshot`,只拍一次),按调度器同一形状
// (`{ ok, ranAt, elapsedMs, summary, degraded }`)写进那一行,出门原样放回。
// **不跑 `runLotteryTick`**:它是全库的,会推进共享库里别人的期次(D-306 ③);summary 按要造的状态直接写,
// 降级文案用 `degradedTable(<读者>)` 现拼 —— 与调度器落库时走的是同一个函数。
//
//   setup            建租户 / 会话、拍快照,打印三个会话 cookie
//   instance-stuck   全局那一行写成「卡住」(读者 = 实例),租户 A 造一期结算中滞留
//   instance-backlog 同上,「积压」
//   central-stuck    全局那一行:本轮结算能力没用满 + 一期续跑失败(读者 = 中心托管);租户 A 一期结算中滞留
//   central-backlog  同上,结算能力用满、没有续跑失败
//   central-closed   租户 A 一期封盘 3 小时没录号
//   --clean          放回快照,删两个租户(连期次)、算子与会话,回查残留
import crypto from 'node:crypto';
import { prisma } from '../../../../../src/lib/prisma';
import { degradedTable } from '../../../../../src/lib/cronDegraded';
import type { DegradedReader } from '../../../../../src/lib/cronDegradedOwner';
import { STALE_CLOSED_MS, STALE_SETTLING_MS } from '../../../../../src/lib/lotteryTickSpec';
import { purgeTenants } from '../../../../../scripts/e2eCleanup';

const SLUG_A = 't10-live-a';
const SLUG_B = 't10-live-b';
const EMAIL_PLATFORM = 't10-live-platform@e2e.local';
const EMAIL_A = 't10-live-a-admin@e2e.local';
const EMAIL_B = 't10-live-b-admin@e2e.local';
const CRON_KEY = 'cron:lottery-tick';
const SNAP_KEY = 't10-live:cron-snapshot';
const MIN = 60_000;

async function tenant(slug: string, name: string) {
  return (await prisma.tenant.findUnique({ where: { slug } })) ?? prisma.tenant.create({ data: { slug, name } });
}

async function session(email: string, tenantId: string | null): Promise<string> {
  const op = await prisma.operator.upsert({
    where: { email },
    update: { tenantId, isSuper: true, status: 'ACTIVE' },
    create: { email, tenantId, isSuper: true, status: 'ACTIVE', passwordHash: 'x-not-a-valid-bcrypt-hash-verify-only' },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({
    data: { operatorId: op.id, tokenHash: crypto.createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + 6 * 3_600_000) },
  });
  return token;
}

async function snapshotOnce() {
  if (await prisma.systemState.findUnique({ where: { key: SNAP_KEY } })) return;
  const row = await prisma.systemState.findUnique({ where: { key: CRON_KEY } });
  await prisma.systemState.create({
    data: { key: SNAP_KEY, value: JSON.stringify(row ? { value: row.value, updatedAt: row.updatedAt.toISOString() } : null) },
  });
}

/** 按调度器同一形状写全局那一行;降级文案按读者现拼(调度器落库走的也是这一张表)。 */
async function writeTick(reader: DegradedReader, summary: Record<string, unknown>) {
  const now = new Date();
  const degraded = degradedTable(reader)['lottery-tick'](summary);
  const outcome = { ok: true, ranAt: now.toISOString(), elapsedMs: 12, summary, ...(degraded ? { degraded } : {}) };
  const value = JSON.stringify(outcome).slice(0, 2000);
  await prisma.systemState.upsert({ where: { key: CRON_KEY }, update: { value }, create: { key: CRON_KEY, value } });
  console.log(`[${reader}] 全局那一行降级文案:${degraded ?? '(无)'}`);
}

/** 清掉 A 上一次造的期次(本夹具只在自建租户里写期次)。 */
async function resetDraws(tid: string) {
  await prisma.lotteryDraw.deleteMany({ where: { tenantId: tid, issue: { startsWith: 'T10L-' } } });
}

async function settlingDraw(tid: string) {
  const d = await prisma.lotteryDraw.create({ data: { tenantId: tid, issue: `T10L-SETTLING-${Date.now()}`, status: 'SETTLING', closeAt: new Date(Date.now() - 30 * MIN) } });
  await prisma.lotteryDraw.updateMany({ where: { tenantId: tid, id: d.id }, data: { updatedAt: new Date(Date.now() - STALE_SETTLING_MS - MIN) } });
}

const BASE = { closed: 0, opened: 0, laneErrors: 0, settleErrors: 0, staleClosed: 0, staleEntered: 0, staleSettling: 0, venueResolveErrors: 0, venueFirstError: null, firstError: null };

async function main() {
  if (!/\/betting_test(\?|$)/.test(process.env.DATABASE_URL ?? '')) throw new Error('本夹具只许连 betting_test');
  const mode = process.argv[2];
  if (mode === '--clean') return clean();
  const a = await tenant(SLUG_A, 'T10 实机 A');
  const b = await tenant(SLUG_B, 'T10 实机 B');
  if (mode === 'setup') {
    await snapshotOnce();
    console.log(`平台会话 cookie(admin.localhost):bs_admin_session=${await session(EMAIL_PLATFORM, null)}`);
    console.log(`租户 A 会话 cookie(localhost):bs_admin_session=${await session(EMAIL_A, a.id)}`);
    console.log(`租户 B 会话 cookie(127.0.0.1):bs_admin_session=${await session(EMAIL_B, b.id)}`);
    return;
  }
  if (!(await prisma.systemState.findUnique({ where: { key: SNAP_KEY } }))) throw new Error('先跑 setup(要先拍快照)');
  await resetDraws(a.id);
  switch (mode) {
    case 'instance-stuck':
      await settlingDraw(a.id);
      await writeTick('instance', { ...BASE, resumed: 1, staleSettling: 1, settleBudgetExhausted: false, settleErrors: 1, firstError: '尚未录入开奖号码' });
      break;
    case 'instance-backlog':
      await settlingDraw(a.id);
      await writeTick('instance', { ...BASE, resumed: 3, staleSettling: 2, settleBudgetExhausted: true });
      break;
    case 'central-stuck':
      await settlingDraw(a.id);
      await writeTick('central', { ...BASE, resumed: 1, staleSettling: 1, settleBudgetExhausted: false, settleErrors: 1, firstError: '尚未录入开奖号码' });
      break;
    case 'central-backlog':
      await settlingDraw(a.id);
      await writeTick('central', { ...BASE, resumed: 3, staleSettling: 2, settleBudgetExhausted: true });
      break;
    case 'central-closed':
      await prisma.lotteryDraw.create({ data: { tenantId: a.id, issue: `T10L-CLOSED-${Date.now()}`, status: 'CLOSED', closeAt: new Date(Date.now() - STALE_CLOSED_MS - 60 * MIN) } });
      await writeTick('central', { ...BASE, staleClosed: 1 });
      break;
    default:
      throw new Error('用法:setup | instance-stuck | instance-backlog | central-stuck | central-backlog | central-closed | --clean');
  }
  console.log(`已造:${mode}`);
}

async function clean() {
  const snap = await prisma.systemState.findUnique({ where: { key: SNAP_KEY } });
  if (snap) {
    const orig = JSON.parse(snap.value) as { value: string; updatedAt: string } | null;
    if (orig) await prisma.systemState.update({ where: { key: CRON_KEY }, data: { value: orig.value, updatedAt: new Date(orig.updatedAt) } });
    else await prisma.systemState.deleteMany({ where: { key: CRON_KEY } });
    await prisma.systemState.delete({ where: { key: SNAP_KEY } });
    console.log(`已把 ${CRON_KEY} 放回进门快照(updatedAt ${orig?.updatedAt ?? '原本不存在'})`);
  }
  for (const email of [EMAIL_PLATFORM, EMAIL_A, EMAIL_B]) {
    const op = await prisma.operator.findUnique({ where: { email } });
    if (!op) continue;
    const s = await prisma.operatorSession.deleteMany({ where: { operatorId: op.id } });
    await prisma.operator.delete({ where: { id: op.id } });
    console.log(`已删算子 ${email} 与 ${s.count} 条会话`);
  }
  const ts = await prisma.tenant.findMany({ where: { slug: { in: [SLUG_A, SLUG_B] } }, select: { id: true } });
  if (ts.length) await purgeTenants(ts.map((t) => t.id));
  const left = await prisma.tenant.count({ where: { slug: { in: [SLUG_A, SLUG_B] } } })
    + await prisma.operator.count({ where: { email: { in: [EMAIL_PLATFORM, EMAIL_A, EMAIL_B] } } })
    + await prisma.systemState.count({ where: { key: SNAP_KEY } })
    + await prisma.lotteryDraw.count({ where: { issue: { startsWith: 'T10L-' } } });
  console.log(`残留:${left}(应为 0)`);
}

main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
