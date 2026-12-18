import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();
// 平台超管会话(tenantId=null)—— 批 5 验的是平台后台
async function main() {
  const role = await prisma.adminRole.upsert({
    where: { tenantId_name: { tenantId: null as unknown as string, name: 'ad5-platform' } },
    update: {}, create: { tenantId: null, name: 'ad5-platform', permissions: [] },
  }).catch(async () => {
    const r = await prisma.adminRole.findFirst({ where: { tenantId: null, name: 'ad5-platform' } });
    return r ?? prisma.adminRole.create({ data: { tenantId: null, name: 'ad5-platform', permissions: [] } });
  });
  const op = await prisma.operator.create({
    data: { tenantId: null, email: `ad5${Date.now()}@x.io`, passwordHash: 'x'.repeat(60), roleId: role.id, isSuper: true },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({ data: { operatorId: op.id,
    tokenHash: crypto.createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + 7200_000) } });
  console.log('ADMIN_COOKIE=' + token);
}
main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
