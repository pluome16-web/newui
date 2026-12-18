// T11 实机夹具:只造「能打开服务状况页」所需的最少东西,用完原样删掉。
//
// 与 T10 那份的区别(照它复制后删减):T11 只看页头在接口数据回来之前说的是哪一句,不需要任何滞留状态,
// 所以**不碰全局 `SystemState['cron:lottery-tick']`**、不造期次。前缀另起 `t11-live-`,
// 不与指挥官在 :3931 给 PO 走查用的 `t10-live-a` / `t10-live-b` 撞。
//
//   setup   建租户 `t11-live-a` + 一个平台超管会话 + 一个租户超管会话,打印两个会话 cookie
//   --clean 删算子与会话、删租户,回查残留
import crypto from 'node:crypto';
import { prisma } from '../../../../../src/lib/prisma';
import { purgeTenants } from '../../../../../scripts/e2eCleanup';

const SLUG_A = 't11-live-a';
const EMAIL_PLATFORM = 't11-live-platform@e2e.local';
const EMAIL_A = 't11-live-a-admin@e2e.local';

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

async function main() {
  if (!/\/betting_test(\?|$)/.test(process.env.DATABASE_URL ?? '')) throw new Error('本夹具只许连 betting_test');
  const mode = process.argv[2];
  if (mode === '--clean') return clean();
  if (mode !== 'setup') throw new Error('用法:setup | --clean');
  const a = (await prisma.tenant.findUnique({ where: { slug: SLUG_A } })) ?? await prisma.tenant.create({ data: { slug: SLUG_A, name: 'T11 实机 A' } });
  console.log(`PLATFORM=${await session(EMAIL_PLATFORM, null)}`);
  console.log(`TENANT=${await session(EMAIL_A, a.id)}`);
}

async function clean() {
  for (const email of [EMAIL_PLATFORM, EMAIL_A]) {
    const op = await prisma.operator.findUnique({ where: { email } });
    if (!op) continue;
    const s = await prisma.operatorSession.deleteMany({ where: { operatorId: op.id } });
    await prisma.operator.delete({ where: { id: op.id } });
    console.log(`已删算子 ${email} 与 ${s.count} 条会话`);
  }
  const ts = await prisma.tenant.findMany({ where: { slug: SLUG_A }, select: { id: true } });
  if (ts.length) await purgeTenants(ts.map((t) => t.id));
  const left = await prisma.tenant.count({ where: { slug: { startsWith: 't11-live-' } } })
    + await prisma.operator.count({ where: { email: { startsWith: 't11-live-' } } });
  console.log(`残留:${left}(应为 0)`);
}

main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
