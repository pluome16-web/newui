import { PrismaClient } from '@prisma/client';
import crypto from 'node:crypto';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();
const prisma = new PrismaClient();

// 实机验收夹具(2026-08-07 批):把「运营要处置的四种状态」一次造齐。
// 判据写在最后的输出里 —— 夹具没造出要验的那一格,就是看起来一切正常而实际没验到。
const P = 'cryptogame';
const day = (d: string, over: Record<string, unknown>) => prisma.providerDailyStatement.upsert({
  where: { provider_settleDate: { provider: P, settleDate: d } },
  update: over as never, create: { provider: P, settleDate: d, pulledAt: new Date(), ...over } as never,
});

async function main() {
  // ① 曾违约 2 次、当前比对已自愈(CLEAN)、未处置 —— 验「红旗自愈但留痕」
  await day('2026-07-20', { diffFlag: 'CLEAN', tamperCount: 2, resolvedAt: null, frozen: true, oursGgrCents: 120000n, revShareBp: 1500 });
  // ② 当前 UNRESOLVABLE、已处置 —— 验「已核实 ✓」且不再进角标
  await day('2026-07-21', { diffFlag: 'UNRESOLVABLE', tamperCount: 1, resolvedAt: new Date(), resolvedBy: 'ops@demo', resolveNote: '已与对方核实:对方修正版号未同步', frozen: true, oursGgrCents: 90000n, revShareBp: 1500 });
  // ③ 干净的一天 —— 验「正常的不许显示待处置」
  await day('2026-07-22', { diffFlag: 'CLEAN', tamperCount: 0, frozen: true, oursGgrCents: 80000n, revShareBp: 1500 });

  // ④ 月单:已签核 40 天没付款(进角标)+ 已标暂缓付款
  await prisma.providerSettlement.upsert({
    where: { provider_period: { provider: P, period: '2026-06' } },
    update: {}, create: {
      provider: P, period: '2026-06', status: 'CONFIRMED', theirFrozen: true, theirStatus: 'FINAL',
      payableCents: 78900n, providerShareCents: 78900n, ourPayableCents: 78900n, recomputedShareCents: 78900n,
      confirmedAt: new Date(Date.now() - 40 * 86400000), confirmNote: '线下已核对',
      disputeState: 'HOLD', disputeReason: '对方 6/18 的调整项我方查无此单,已发函核实', disputeAt: new Date(), disputeBy: 'ops@demo',
    },
  });
  // ⑤ 已打款且实付与应付不等 —— 验标黄
  await prisma.providerSettlement.upsert({
    where: { provider_period: { provider: P, period: '2026-05' } },
    update: {}, create: {
      provider: P, period: '2026-05', status: 'PAID', theirFrozen: true, theirStatus: 'FINAL',
      payableCents: 50000n, providerShareCents: 50000n, ourPayableCents: 50000n, recomputedShareCents: 50000n,
      confirmedAt: new Date(Date.now() - 60 * 86400000), paidAt: new Date(Date.now() - 55 * 86400000),
      paidAmountCents: 49850n, voucherRef: 'TT-20260605-001',
    },
  });

  const op = await prisma.operator.findFirst({ where: { tenantId: null } });
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  await prisma.operatorSession.create({ data: { operatorId: op!.id, tokenHash, expiresAt: new Date(Date.now() + 864e5) } });
  console.log(JSON.stringify({ adminCookie: `bs_admin_session=${token}`, 判据: [
    '① 日表 2026-07-20:比对绿,但「处置」列显示「曾违约 2 次」+「待处置」,操作列有「重拉」「已核实」',
    '② 日表 2026-07-21:「已核实 ✓」(悬停有核实人与结果),操作列只剩「重拉」',
    '③ 日表 2026-07-22:处置列空(正常的不许显示待处置)',
    '④ 月表 2026-06:争议列「暂缓付款」红标签,操作列是「解除争议」而不是「暂缓付款」',
    '⑤ 月表 2026-05:核对与打款列有两行时间 + 「实付 $498.50(与应付不等)」标黄',
    '⑥ 左菜单「游戏方结算」带角标(违约未处置 1 + 签核挂 40 天 1 + 暂缓付款 1 = 3)',
  ] }, null, 1));
}
main().finally(() => prisma.$disconnect());
