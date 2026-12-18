// T09 修前复现探针(物证脚本,不进回归)。**只对修前代码成立** —— 它断言的正是缺陷本身:
// 接口只给 100 期,最早一期与三期很早的待办都不在里面。修后再跑它会红,那是预期。
//
// 用法(betting_test + 一个跑着修前代码的实例):
//   DATABASE_URL=...betting_test BASE_URL=http://localhost:3109 npx tsx docs/campaigns/2026-09-11-六合彩修复/verify/t09/before-probe.ts before [--keep]
//   ... before-probe.ts keep              —— 只建夹具并留着(实机验收用)
//   ... before-probe.ts purge <tenantId>   —— 清掉留着的夹具
// 夹具与修后 E2E(`scripts/e2e-lottery-draw-list.ts`)是同一份 `scripts/lotteryDrawListFixture.ts`。
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { prisma } from '../../../../../src/lib/prisma';
import { buildDrawListFixture, ADMIN_COOKIE } from '../../../../../scripts/lotteryDrawListFixture';
import { purgeTenants } from '../../../../../scripts/e2eCleanup';
import { assertTestDb } from '../../../../../scripts/assertTestDb';

assertTestDb();
const BASE = process.env.BASE_URL ?? 'http://localhost:3109';
const OUT = process.env.T09_OUT ?? '';

async function main() {
  const [mode, arg] = process.argv.slice(2);
  if (mode === 'purge') {
    await purgeTenants([arg]);
    console.log('purged', arg, 'left=', await prisma.tenant.count({ where: { id: arg } }));
    return;
  }
  const fx = await buildDrawListFixture(mode);
  if (OUT) writeFileSync(OUT, JSON.stringify({ tenantId: fx.tenantId, adminToken: fx.adminToken, earliest: fx.earliest, newest: fx.newest, oldPending: fx.oldPending }, null, 2));
  console.log('fixture tenant', fx.tenantId, 'draws in DB =', await prisma.lotteryDraw.count({ where: { tenantId: fx.tenantId } }));
  if (mode === 'keep') return;

  try {
    const res = await fetch(`${BASE}/api/admin/lottery`, { headers: { cookie: `${ADMIN_COOKIE}=${fx.adminToken}` } });
    const j = await res.json() as { ok: boolean; data: { draws: { id: string; issue: string; status: string; betCount: number; betCents: string; payoutCents: string }[] } };
    console.log('GET /api/admin/lottery status', res.status, 'ok', j.ok, 'draws.length', j.data.draws.length);
    const issues = j.data.draws.map((d) => d.issue);
    console.log('返回的最早一期(列表末尾):', issues[issues.length - 1], ' 最新一期:', issues[0]);
    const dbTotal = await prisma.lotteryDraw.count({ where: { tenantId: fx.tenantId } });
    console.log('库里本租户期次总数:', dbTotal, ' 接口给出:', issues.length, ' 缺:', dbTotal - issues.length);
    const has = (issue: string) => issues.includes(issue);
    console.log(`最早一期 ${fx.earliest.issue} 在不在接口里:`, has(fx.earliest.issue), '(期次页 / 冲正按钮 / 注单页期号下拉三处都只读这一份)');
    for (const p of fx.oldPending) console.log(`很早的待办 ${p.issue}(${p.status})在不在接口里:`, has(p.issue), '(开奖管理待办表只从这一份里筛)');
    const dbStatus = await prisma.lotteryDraw.findMany({ where: { tenantId: fx.tenantId, status: { in: ['CLOSED', 'ENTERED', 'SETTLING'] } }, select: { issue: true, status: true } });
    console.log('库里待办(CLOSED/ENTERED/SETTLING):', dbStatus.map((d) => `${d.issue}:${d.status}`).join(' '));
    console.log('接口里待办:', j.data.draws.filter((d) => ['CLOSED', 'ENTERED', 'SETTLING'].includes(d.status)).map((d) => `${d.issue}:${d.status}`).join(' ') || '(无)');
    const newest = j.data.draws.find((d) => d.id === fx.newest.id)!;
    console.log(`最新一期 ${fx.newest.issue} 实时聚合(修前):betCount=${newest.betCount} betCents=${newest.betCents} payoutCents=${newest.payoutCents}`);
    const betsRes = await fetch(`${BASE}/api/admin/lottery/bets?drawId=${fx.earliest.id}`, { headers: { cookie: `${ADMIN_COOKIE}=${fx.adminToken}` } });
    const bj = await betsRes.json() as { data: { items: unknown[] } };
    console.log(`注单接口按最早一期 drawId 直接查(下拉给不出这个 id):${bj.data.items.length} 注`);
    assert.equal(issues.length, 100);
    assert.equal(has(fx.earliest.issue), false);
    for (const p of fx.oldPending) assert.equal(has(p.issue), false);
    console.log('修前复现成立:第 101 期以后(含最早一期与三期很早的待办)在接口里找不到');
  } finally {
    if (process.argv.includes('--keep')) console.log('--keep:夹具留着');
    else { await purgeTenants([fx.tenantId]); console.log('夹具已清,剩余租户行=', await prisma.tenant.count({ where: { id: fx.tenantId } })); }
  }
}
main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
