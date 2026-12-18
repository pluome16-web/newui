// T101 实机验收:在 betting_test 造一个能进「返水规则」与「打码贡献」两页的算子 +
// 一条程序化会话,并把两页当前的排除名单打印出来(**只读**,便于验完原样放回)。
// 跑完 `--clean` 只拆自己铸的那一份。
//
// 会话手法照抄 `src/lib/adminSession.ts`(随机 token → 存 sha256 → cookie `bs_admin_session`),
// **全程不涉及密码**。两把钥匙都要:返水规则页是 `settings.manage`(PRD D-13),
// 打码贡献页是 `games.manage`(D-8),而排除名单的游戏目录接口也认 `games.manage` ——
// 少一把的表现是「页面进得去、下拉永远空着」,很容易被读成这一单的缺陷。
//
// ⚠️ **这个脚本不写 `Tenant.config`**:排除名单一律经页面自己的保存动作或它那条 PUT 落库,
// 直接改 jsonb 会绕开 `updateTenantConfig` 的行锁(money-and-ledger 规则),而且验的
// 就不再是运营真正走的那条路了。
//
// 用法:
//   DATABASE_URL=…betting_test npx tsx scripts/t101-verify.ts
//   DATABASE_URL=…betting_test npx tsx scripts/t101-verify.ts --clean
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const EMAIL = 't101-verify@e2e.local';
const ROLE = 'T101 验收(返水规则 + 打码贡献)';
const PERMS = ['settings.manage', 'games.manage'];

async function main() {
  const t = await prisma.tenant.findUniqueOrThrow({ where: { slug: 'test1' } });

  if (process.argv.includes('--clean')) {
    const op = await prisma.operator.findUnique({ where: { email: EMAIL } });
    if (op) {
      await prisma.operatorSession.deleteMany({ where: { operatorId: op.id } });
      await prisma.operator.delete({ where: { id: op.id } });
    }
    await prisma.adminRole.deleteMany({ where: { tenantId: t.id, name: ROLE } });
    console.log('已清:算子 / 角色 / 会话');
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
      // 不会用它登录(会话是程序化签发的);给一个不可用的哈希,免得留下一个能登的口子。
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

  const cfg = (t.config ?? {}) as Record<string, { excluded?: unknown }>;
  console.log(`租户 ${t.slug} · 算子 ${EMAIL} · 权限 ${PERMS.join(' + ')}`);
  console.log(`当前 rebate.excluded = ${JSON.stringify(cfg.rebate?.excluded ?? null)}`);
  console.log(`当前 wager.excluded  = ${JSON.stringify(cfg.wager?.excluded ?? null)}`);
  console.log(`COOKIE=bs_admin_session=${token}`);
  await prisma.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
