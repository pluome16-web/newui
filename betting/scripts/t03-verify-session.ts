// T03 实机验收(战役「系数按场馆定价」):在 betting_test 的 `test1` 租户下造两个算子 +
// 各一条程序化会话,用来看**场馆页的两块**与**目录页那一列改只读**。
//
//   ① `games.manage`      —— 能配行价与例外(正常路径);
//   ② `settings.manage`   —— **点不开场馆页、也写不了系数**,而且不是静默失败
//                            (判据第 9 条:拒绝要有原因、要能被运营看见)。
//
// 会话手法照抄 `src/lib/adminSession.ts`(随机 token → 存 sha256 → cookie `bs_admin_session`),
// **全程不涉及密码**。收尾 `--clean` **只删自己铸的那两条会话**(按 operatorId,而这两个
// 算子是本脚本专用的)—— `betting_test` 上常有多个验收会话并行,按种子账号一把清
// 会把别人的会话一起删掉,表现是对方浏览器突然被踢回登录页(operations.md 的实撞记录)。
//
// 用法:
//   DATABASE_URL=…betting_test npx tsx scripts/t03-verify-session.ts
//   DATABASE_URL=…betting_test npx tsx scripts/t03-verify-session.ts --clean
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const OPS = [
  { email: 't03-games@e2e.local', role: 'T03 验收(游戏管理)', perms: ['games.manage'] },
  { email: 't03-settings@e2e.local', role: 'T03 验收(仅站点设置)', perms: ['settings.manage'] },
] as const;

async function main() {
  const t = await prisma.tenant.findUniqueOrThrow({ where: { slug: 'test1' } });
  const clean = process.argv.includes('--clean');

  if (clean) {
    for (const o of OPS) {
      const op = await prisma.operator.findUnique({ where: { email: o.email } });
      if (op) {
        await prisma.operatorSession.deleteMany({ where: { operatorId: op.id } });
        await prisma.operator.delete({ where: { id: op.id } });
      }
      await prisma.adminRole.deleteMany({ where: { tenantId: t.id, name: o.role } });
    }
    console.log('已清:两个算子 / 两个角色 / 它们各自的会话');
    await prisma.$disconnect();
    return;
  }

  for (const o of OPS) {
    const role = await prisma.adminRole.upsert({
      where: { tenantId_name: { tenantId: t.id, name: o.role } },
      update: { permissions: [...o.perms] },
      create: { tenantId: t.id, name: o.role, permissions: [...o.perms] },
    });
    const op = await prisma.operator.upsert({
      where: { email: o.email },
      update: { tenantId: t.id, roleId: role.id, status: 'ACTIVE' },
      create: {
        email: o.email, tenantId: t.id, roleId: role.id, status: 'ACTIVE',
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
    console.log(`${o.perms.join(',')}\tCOOKIE=bs_admin_session=${token}`);
  }
  console.log(`租户 ${t.slug} (${t.id})`);
  await prisma.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
