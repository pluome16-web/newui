// T23 实机夹具:test1 租户超管 + 程序化会话(不涉及密码)。收尾 `--clean` 按 email 精确删(会话级联)。
import crypto from 'node:crypto';
// 仓库内相对路径:本文件在 tsconfig 的 `**/*.ts` 扫描面里,绝对路径换个检出位置 tsc 就红
import { prisma } from '../../../../../../src/lib/prisma';

const EMAIL = 't23-verify-2026-09-13@e2e.local';

async function main() {
  if (!/betting_test/.test(process.env.DATABASE_URL || '')) throw new Error('只许连 betting_test');
  if (process.argv.includes('--clean')) {
    const r = await prisma.operator.deleteMany({ where: { email: EMAIL } });
    console.log(`已删算子 ${r.count} 个(会话级联)`);
    return;
  }
  const tenant = await prisma.tenant.findUnique({ where: { slug: 'test1' } });
  if (!tenant) throw new Error('没有 test1 租户');
  const op = await prisma.operator.upsert({
    where: { email: EMAIL },
    update: {},
    create: { email: EMAIL, tenantId: tenant.id, isSuper: true, passwordHash: 'x-not-a-login', name: 'T23 验收' },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({
    data: { operatorId: op.id, tokenHash: crypto.createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + 6 * 3_600_000) },
  });
  console.log(JSON.stringify({ tenantId: tenant.id, operatorId: op.id, token }));
}
main().finally(() => prisma.$disconnect());
