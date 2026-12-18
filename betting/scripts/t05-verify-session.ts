// T05 实机验收夹具:在 betting_test 的 `test1` 租户下造两个算子 + 各一条程序化会话。
//
// 两个算子是为了验**权限那一条**(判据「只持 games.manage 的进得去场馆页;没有的进不去」):
//   · A 只有 `games.manage`            → /admin/venues 进得去
//   · B 只有 `settings.manage`         → /admin/venues 进不去(被 pageGuard 重定向),
//                                        但 /admin/game-plane 进得去
// 合成一个算子的话这一条根本验不了 —— 而它正是「页面点得开、保存必被拒」那类缺陷的入口。
//
// 会话手法照抄 `src/lib/adminSession.ts`(随机 token → 存 sha256 → cookie `bs_admin_session`),
// **全程不涉及密码**。
//
// 收尾纪律:**只删自己铸的那两条会话与两个算子**(按邮箱/ tokenHash 精确删)——
// betting_test 上常有多个验收会话并行,按账号一把清会把别人的会话一起删掉。
// 本脚本**不造也不改任何游戏/场馆数据**:场馆行由页面上手动建,建完自己删,
// 免得给并行会话的目录状态挖坑。
//
// 用法:
//   DATABASE_URL=…betting_test npx tsx scripts/t05-verify-session.ts
//   DATABASE_URL=…betting_test npx tsx scripts/t05-verify-session.ts --clean
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const OPS = [
  { email: 't05-games@e2e.local', role: 'T05 验收(仅 games.manage)', perms: ['games.manage'] },
  { email: 't05-settings@e2e.local', role: 'T05 验收(仅 settings.manage)', perms: ['settings.manage'] },
];

async function main() {
  const t = await prisma.tenant.findUniqueOrThrow({ where: { slug: 'test1' } });

  if (process.argv.includes('--clean')) {
    for (const o of OPS) {
      const op = await prisma.operator.findUnique({ where: { email: o.email } });
      if (op) {
        await prisma.operatorSession.deleteMany({ where: { operatorId: op.id } });
        await prisma.operator.delete({ where: { id: op.id } });
      }
      await prisma.adminRole.deleteMany({ where: { tenantId: t.id, name: o.role } });
    }
    console.log('已清:两个算子 / 两个角色 / 它们的会话');
    await prisma.$disconnect();
    return;
  }

  for (const o of OPS) {
    const role = await prisma.adminRole.upsert({
      where: { tenantId_name: { tenantId: t.id, name: o.role } },
      update: { permissions: o.perms },
      create: { tenantId: t.id, name: o.role, permissions: o.perms },
    });
    const op = await prisma.operator.upsert({
      where: { email: o.email },
      update: { tenantId: t.id, roleId: role.id, status: 'ACTIVE' },
      create: {
        email: o.email, tenantId: t.id, roleId: role.id, status: 'ACTIVE',
        // 不会用它登录(会话程序化签发);给一个不可用的哈希,免得留下一个能登的口子。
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
    console.log(`${o.email} [${o.perms.join(',')}] COOKIE=${token}`);
  }
  console.log(`TENANT=${t.id} slug=test1`);
  await prisma.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
