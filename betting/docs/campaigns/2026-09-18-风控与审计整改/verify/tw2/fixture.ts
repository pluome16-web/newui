// TW2 实机夹具:四个后台操作员 + 会话,只连 betting_test。用法:tsx fixture.ts up <token 输出文件> | down
// 不涉及密码(会话程序化签发,口径照抄 src/lib/adminSession.ts);全部行带前缀 tw2fx-,down 按前缀清。
import crypto from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';

const url = process.env.DATABASE_URL ?? '';
if (!/\/betting_test(\?|$)/.test(url)) {
  console.error('拒绝运行:DATABASE_URL 不是 betting_test');
  process.exit(2);
}
const prisma = new PrismaClient();
const PREFIX = 'tw2fx-';

async function down(): Promise<void> {
  const ops = await prisma.operator.findMany({ where: { email: { startsWith: PREFIX } }, select: { id: true } });
  await prisma.operatorSession.deleteMany({ where: { operatorId: { in: ops.map((o) => o.id) } } });
  await prisma.operatorLoginEvent.deleteMany({ where: { operatorId: { in: ops.map((o) => o.id) } } });
  await prisma.operator.deleteMany({ where: { email: { startsWith: PREFIX } } });
  await prisma.adminRole.deleteMany({ where: { name: { startsWith: PREFIX } } });
  const left = {
    operators: await prisma.operator.count({ where: { email: { startsWith: PREFIX } } }),
    roles: await prisma.adminRole.count({ where: { name: { startsWith: PREFIX } } }),
    sessions: await prisma.operatorSession.count({ where: { operator: { email: { startsWith: PREFIX } } } }),
  };
  console.log('清理后残留', JSON.stringify(left));
  if (left.operators || left.roles || left.sessions) process.exit(1);
}

async function up(outFile: string): Promise<void> {
  await down();
  const tenant = await prisma.tenant.findFirst({ where: { slug: process.env.DEFAULT_TENANT_SLUG ?? undefined }, orderBy: { createdAt: 'asc' } });
  if (!tenant) throw new Error('betting_test 里找不到租户');
  const tenantRole = await prisma.adminRole.create({
    data: { tenantId: tenant.id, name: `${PREFIX}权限与审计`, permissions: ['operators.manage', 'audit.view'] },
  });
  const platformRole = await prisma.adminRole.create({
    data: { tenantId: null, name: `${PREFIX}平台审计`, permissions: ['audit.view', 'reports.view'] },
  });
  const specs = [
    { key: 'tenantLimited', tenantId: tenant.id, isSuper: false, roleId: tenantRole.id, twoFactorEnabled: false },
    { key: 'tenantSuper', tenantId: tenant.id, isSuper: true, roleId: null, twoFactorEnabled: true },
    { key: 'platformLimited', tenantId: null, isSuper: false, roleId: platformRole.id, twoFactorEnabled: false },
    { key: 'platformSuper', tenantId: null, isSuper: true, roleId: null, twoFactorEnabled: true },
  ];
  const tokens: Record<string, string> = {};
  for (const s of specs) {
    const op = await prisma.operator.create({
      data: {
        email: `${PREFIX}${s.key}@fixture.test`, passwordHash: 'x', tenantId: s.tenantId, isSuper: s.isSuper,
        roleId: s.roleId, twoFactorEnabled: s.twoFactorEnabled, mustChangePassword: false,
      },
    });
    const token = crypto.randomBytes(32).toString('hex');
    await prisma.operatorSession.create({
      data: { operatorId: op.id, tokenHash: crypto.createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + 3 * 3_600_000) },
    });
    tokens[s.key] = token;
  }
  writeFileSync(outFile, JSON.stringify(tokens), { mode: 0o600 });
  console.log('夹具已建:', Object.keys(tokens).join(', '));
}

const [mode, out] = process.argv.slice(2);
(mode === 'up' ? up(out) : down())
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
