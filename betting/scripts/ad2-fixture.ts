import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();
const PERMS = ['dashboard.view','marketing.manage','settings.manage','referrals.view',
  'reports.view','withdrawals.view','lottery.manage','risk.view','risk.resolve'];

async function main() {
  const t = await prisma.tenant.findFirst({ where: { slug: 'vr-1784882378478' } });
  if (!t) throw new Error('no tenant');
  const role = await prisma.adminRole.upsert({ where: { tenantId_name: { tenantId: t.id, name: 'ad2-role' } }, update: { permissions: PERMS }, create: { tenantId: t.id, name: 'ad2-role',
    permissions: PERMS } });
  const op = await prisma.operator.create({ data: { tenantId: t.id, email: `ad2${Date.now()}@x.io`, passwordHash: 'x'.repeat(60), roleId: role.id, isSuper: true } });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({ data: { operatorId: op.id,
    tokenHash: crypto.createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + 7200_000) } });
  console.log('ADMIN_COOKIE=' + token);
}
main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
