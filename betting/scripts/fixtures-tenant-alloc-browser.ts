// 分租户成本分摊实机验收夹具(betting_test 专用)。
//
// 造的四种情况**必须并排**,否则验不到重点:
// ① 正常租户 ② **负 GGR 租户**(占比列应显示「—」)③ **缺口日**(该单列不当 0)
// ④ 舍入差非零。配方见 docs/operations.md「后台页面的实机验收」。
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { PERMISSIONS } from '../src/lib/permissions';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const TAG = 'fx-alloc';
const PERIOD = '2026-07';

async function main() {
  const role = await prisma.adminRole.findFirst({ where: { tenantId: null, name: `${TAG}-role` } })
    ?? await prisma.adminRole.create({ data: { tenantId: null, name: `${TAG}-role`, permissions: PERMISSIONS.map((p) => p.key) } });
  const op = await prisma.operator.create({
    data: { tenantId: null, email: `${TAG}-${Date.now()}@example.com`, name: '验收员',
      passwordHash: 'x'.repeat(60), roleId: role.id, isSuper: true },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({
    data: { operatorId: op.id, tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
      expiresAt: new Date(Date.now() + 3_600_000) },
  });

  const day = async (settleDate: string, byTenant: unknown, ggr: bigint, bp: number | null) => {
    const data = {
      provider: 'cryptogame', settleDate, pulledAt: new Date(), frozen: true,
      oursGgrCents: ggr, revShareBp: bp, byTenant: byTenant as object,
      diffFlag: 'CLEAN' as const,
    };
    const ex = await prisma.providerDailyStatement.findFirst({ where: { provider: 'cryptogame', settleDate } });
    if (ex) await prisma.providerDailyStatement.update({ where: { id: ex.id }, data });
    else await prisma.providerDailyStatement.create({ data });
  };
  const t = (id: string, name: string, ggr: string) => ({
    tenantId: id, name, slug: id, turnoverCents: '0', payoutCents: '0', ggrCents: ggr,
    betCount: 3, orphanRefundCents: '0', unattributedCents: '0', lateRollbackCents: '0',
  });

  // ① 正常 + ② 负 GGR(同一天两个租户)
  await day(`${PERIOD}-10`, { tenants: [t('A', '甲品牌', '33333'), t('B', '乙品牌', '-8000')] }, 25333n, 1500);
  // ④ 再来一天让舍入差非零(逐日 HALF_UP 后与总额差几分)
  await day(`${PERIOD}-11`, { tenants: [t('A', '甲品牌', '333'), t('B', '乙品牌', '333')] }, 666n, 1500);
  // ③ 缺口日:byTenant 为 null,但已拉到对方单 → 应单列,金额可见
  await day(`${PERIOD}-12`, null, 500000n, 1500);

  // 其余 28 天补空行(有费率、零流水)—— **不补的话月度复算判「不足以复算」,
  // 总额是 null,舍入差那一行根本不会渲染,而它正是本批要验的重点之一。
  // (夹具没造出要验的那一格 = 看起来一切正常而实际没验到,本项目已栽过两次。)
  for (let i = 1; i <= 31; i++) {
    const dd = `${PERIOD}-${String(i).padStart(2, '0')}`;
    if (['10', '11', '12'].includes(dd.slice(-2))) continue;
    await day(dd, { tenants: [] }, 0n, 1500);
  }

  await prisma.providerSettlement.upsert({
    where: { provider_period: { provider: 'cryptogame', period: PERIOD } },
    update: { ourPayableCents: 78900n, status: 'DRAFT', theirFrozen: true },
    create: { provider: 'cryptogame', period: PERIOD, ourPayableCents: 78900n, status: 'DRAFT', theirFrozen: true },
  });

  console.log(JSON.stringify({
    adminCookie: `bs_admin_session=${token}`,
    页面: 'http://localhost:3001/admin/provider-settlement',
    判据: [
      '展开 2026-07 → 甲品牌正数、乙品牌**负数**分摊额',
      '占比整列显示「—」(因为有负 GGR)',
      '表尾有「舍入差」一行',
      '上方有黄色警示列出 2026-07-12 缺口及其金额,并写「未计入下表」',
      '顶部两句边界说明都在(这是成本不是收费 / 毛利桥不含这笔)',
      '有「导出 CSV」按钮',
    ],
  }, null, 2));
}
main().catch((e) => { console.error(e); process.exit(1); });
