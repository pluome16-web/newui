// T22 实机验收夹具:**自建租户** + 租户算子 + 程序化会话 + 九种状态各一期。
//
// 会话手法照抄 `src/lib/adminSession.ts`(随机 token → 存 sha256 → cookie `bs_admin_session`),
// 全程不涉及密码。收尾**只删自己造的那一份**(整个租户自建自删,不碰共享夹具租户,
// 也不按账号批量删会话 —— betting_test 上常有别的验收会话在跑)。
//
// 用法:
//   DATABASE_URL=…betting_test npx tsx docs/campaigns/2026-09-11-六合彩修复/verify/task-22/fixture.ts
//   DATABASE_URL=…betting_test npx tsx docs/campaigns/2026-09-11-六合彩修复/verify/task-22/fixture.ts --clean
import crypto from 'node:crypto';
import { prisma } from '../../../../../src/lib/prisma';

const SLUG = 't22-verify';
const EMAIL = 't22-verify@e2e.local';
const ROLE = 'T22 验收(六合彩全权)';

/** 九种状态各一期 —— 操作列的每一档都要在同一屏上看得见(尤其 SETTLING / VOIDED / REVERSED)。 */
const DRAWS: { issue: string; status: string; extra?: Record<string, unknown> }[] = [
  { issue: 'T22-001', status: 'DRAFT' },
  { issue: 'T22-002', status: 'SCHEDULED' },
  { issue: 'T22-003', status: 'OPEN' },
  { issue: 'T22-004', status: 'CLOSED' },
  { issue: 'T22-005', status: 'ENTERED', extra: { drawNumbers: [1, 2, 3, 4, 5, 6], specialNumber: 7, enteredBy: 'someone-else', enteredAt: new Date() } },
  { issue: 'T22-006', status: 'SETTLING', extra: { drawNumbers: [8, 9, 10, 11, 12, 13], specialNumber: 14, betCount: 3, betCents: 3000n } },
  { issue: 'T22-007', status: 'SETTLED', extra: { drawNumbers: [2, 4, 6, 8, 10, 12], specialNumber: 20, betCount: 5, betCents: 5000n, payoutCents: 4200n, settledAt: new Date() } },
  { issue: 'T22-008', status: 'VOIDED', extra: { betCount: 2, betCents: 2000n, voidReason: '官方公告本期延期' } },
  { issue: 'T22-009', status: 'REVERSED', extra: { drawNumbers: [3, 6, 9, 12, 15, 18], specialNumber: 21, betCount: 4, betCents: 4000n, payoutCents: 0n, settledAt: new Date() } },
];

async function main() {
  if (!/betting_test/.test(process.env.DATABASE_URL ?? '')) throw new Error('只跑 betting_test');
  const clean = process.argv.includes('--clean');
  const t = await prisma.tenant.findUnique({ where: { slug: SLUG } });

  if (clean) {
    if (!t) { console.log('夹具租户不存在,无需清理'); await prisma.$disconnect(); return; }
    const op = await prisma.operator.findUnique({ where: { email: EMAIL } });
    if (op) {
      await prisma.operatorSession.deleteMany({ where: { operatorId: op.id } });
      await prisma.operator.delete({ where: { id: op.id } });
    }
    await prisma.adminRole.deleteMany({ where: { tenantId: t.id } });
    await prisma.lotteryDraw.deleteMany({ where: { tenantId: t.id } });
    await prisma.lotteryConfig.deleteMany({ where: { tenantId: t.id } });
    await prisma.tenant.delete({ where: { id: t.id } });
    console.log('已清:期次 / 彩种配置 / 会话 / 算子 / 角色 / 租户');
    await prisma.$disconnect();
    return;
  }

  const tenant = t ?? await prisma.tenant.create({
    data: { slug: SLUG, name: 'T22 验收租户', defaultCurrency: 'USDT' },
  });
  const role = (await prisma.adminRole.findFirst({ where: { tenantId: tenant.id, name: ROLE } }))
    ?? await prisma.adminRole.create({
      data: {
        tenantId: tenant.id, name: ROLE,
        permissions: ['lottery.manage', 'lottery.enter', 'lottery.review'],
      },
    });
  const op = await prisma.operator.upsert({
    where: { email: EMAIL },
    update: { tenantId: tenant.id, roleId: role.id, status: 'ACTIVE' },
    create: {
      email: EMAIL, tenantId: tenant.id, roleId: role.id, status: 'ACTIVE',
      passwordHash: 'x-not-a-valid-bcrypt-hash-verify-only',
    },
  });
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  await prisma.operatorSession.create({
    data: { operatorId: op.id, tokenHash, expiresAt: new Date(Date.now() + 6 * 3_600_000) },
  });

  await prisma.lotteryConfig.upsert({
    where: { tenantId_lotteryCode: { tenantId: tenant.id, lotteryCode: 'hk6' } },
    update: { enabled: true },
    create: { tenantId: tenant.id, lotteryCode: 'hk6', enabled: true, reviewersRequired: 1 },
  });

  const base = Date.now();
  for (const [i, d] of DRAWS.entries()) {
    const extra: Record<string, unknown> = d.extra ?? {};
    await prisma.lotteryDraw.upsert({
      where: { tenantId_lotteryCode_issue_issueSlot: { tenantId: tenant.id, lotteryCode: 'hk6', issue: d.issue, issueSlot: 0 } },
      update: { status: d.status, ...extra } as never,
      create: {
        tenantId: tenant.id, lotteryCode: 'hk6', issue: d.issue, status: d.status,
        closeAt: new Date(base + (i - 4) * 3_600_000),
        ...(d.status === 'SCHEDULED' ? { openAt: new Date(base + 7_200_000) } : {}),
        ...extra,
      } as never,
    });
  }

  console.log(`租户 ${tenant.slug} (${tenant.id})`);
  console.log(`cookie bs_admin_session=${token}`);
  console.log(`tokenHash=${tokenHash}`);
  console.log(`期次:${DRAWS.map((d) => `${d.issue}/${d.status}`).join(' ')}`);
  await prisma.$disconnect();
}
main();
