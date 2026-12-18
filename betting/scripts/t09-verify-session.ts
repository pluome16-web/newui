// T09 实机验收:在 betting_test 的 test1 租户下造一个算子 + 一条程序化会话。
// 手法照抄 scripts/t03-verify-session.ts(随机 token → 存 sha256 → cookie bs_admin_session),
// 全程不涉及密码。--clean 只删自己铸的那一条(betting_test 上常有别的验收会话并行)。
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const EMAIL = 't09-verify@e2e.local';
const ROLE = 'T09 验收(场馆树)';
// 三张表分别在 games.manage(场馆) / marketing.manage 或 settings.manage(返水·打码)后面,
// 权限配不全的表现是被 pageGuard 弹回,而那看起来和"页面坏了"一模一样 —— 一次给足。
const PERMS = ['games.manage', 'marketing.manage', 'settings.manage', 'finance.view', 'users.manage'];

async function main() {
  const url = process.env.DATABASE_URL ?? '';
  if (!/betting_test/.test(url)) throw new Error('只跑 betting_test');
  const clean = process.argv.includes('--clean');
  const t = await prisma.tenant.findUniqueOrThrow({ where: { slug: 'test1' } });

  if (clean) {
    const op = await prisma.operator.findUnique({ where: { email: EMAIL } });
    if (op) {
      await prisma.operatorSession.deleteMany({ where: { operatorId: op.id } });
      await prisma.operator.delete({ where: { id: op.id } });
    }
    await prisma.adminRole.deleteMany({ where: { tenantId: t.id, name: ROLE } });
    console.log('已清:T09 的算子 / 角色 / 会话');
    await prisma.$disconnect();
    return;
  }

  const role = await prisma.adminRole.upsert({
    where: { tenantId_name: { tenantId: t.id, name: ROLE } },
    update: { permissions: PERMS },
    create: { tenantId: t.id, name: ROLE, permissions: PERMS },
  });
  const op = await prisma.operator.upsert({
    where: { email: EMAIL },
    update: { tenantId: t.id, roleId: role.id, status: 'ACTIVE' },
    create: {
      email: EMAIL, tenantId: t.id, roleId: role.id, status: 'ACTIVE',
      passwordHash: 'x-not-a-valid-bcrypt-hash-verify-only',
    },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({
    data: {
      operatorId: op.id,
      tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
      expiresAt: new Date(Date.now() + 6 * 3_600_000),
    },
  });
  console.log(`COOKIE=bs_admin_session=${token}`);
  await prisma.$disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
