// 建/补齐 E2E 的**共享夹具**(betting_test 专用)。**全 upsert,可反复跑。**
//
// 背景与判据见 `scripts/e2eFixture.ts` 顶部:此前 10 条 E2E 借的是六合彩 E2E
// 中断时留下的临时租户与它的 alice/bob。那不是夹具,是垃圾 —— 清一次库就全红。
//
// 这里建的是一个**显式的、固定 slug 的**夹具租户:
//   · 玩家 alice / bob(10 条脚本按名字取)
//   · 系统账户 HOUSE / EXTERNAL(账本要用)
//   · 一个租户操作员 + 角色(密码找回 E2E 的「客服协助」那段要「有操作员的租户」)
//
// **不建域名映射**:`localhost` 那条留给种子租户,两边抢同一个 host 会互相覆盖。
import { prisma } from '../src/lib/prisma';
import { SYSTEM_OWNER_KEY } from '../src/lib/ledger';
import { FIXTURE_SLUG, FIXTURE_USERS } from './e2eFixture';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

async function main() {

  const tenant = await prisma.tenant.upsert({
    where: { slug: FIXTURE_SLUG },
    update: { status: 'ACTIVE' },
    create: {
      slug: FIXTURE_SLUG, name: 'E2E 共享夹具', defaultCurrency: 'USD', status: 'ACTIVE',
      // 时区显式写死:很多口径(返水日键 / 签到日键 / 报表分桶)按它算,
      // 留空会拿到默认值,而默认值哪天改了这些脚本会一起漂。
      config: { brandName: 'E2E Fixture', timezoneOffsetMin: 0 },
    },
  });

  // 系统账户 —— 账本落分录要用;缺了的表现是「记账时报账户不存在」。
  for (const type of ['HOUSE', 'EXTERNAL'] as const) {
    const has = await prisma.account.findFirst({ where: { tenantId: tenant.id, type, currency: 'USD', userId: null } });
    // 归属键必填(2026-09-01 盘点 L4):系统账户用哨兵值,见 ledger.ts 的说明。
    if (!has) await prisma.account.create({ data: { tenantId: tenant.id, type, currency: 'USD', ownerKey: SYSTEM_OWNER_KEY } });
  }

  for (const username of FIXTURE_USERS) {
    await prisma.user.upsert({
      where: { tenantId_username: { tenantId: tenant.id, username } },
      // **update 留空**:脚本会临时改它们的档位/风控档,重跑夹具不该把跑到一半的状态冲掉。
      update: {},
      create: {
        tenantId: tenant.id, username, displayName: username,
        passwordHash: 'x'.repeat(60), role: 'PLAYER', status: 'ACTIVE',
      },
    });
  }

  // 租户操作员 —— 只为「这个租户有操作员」这一个性质存在(密码找回 ⑦ 客服协助)。
  // 权限给全,免得以后哪个脚本多要一个键又来改这里。
  const role = await prisma.adminRole.upsert({
    where: { tenantId_name: { tenantId: tenant.id, name: 'E2E 夹具运营' } },
    update: {},
    create: { tenantId: tenant.id, name: 'E2E 夹具运营', permissions: ['dashboard.view', 'users.manage'] },
  });
  // **两个操作员,不是一个**(2026-09-01 盘点 #4)。
  //
  // 只建一个的时候,`e2e-password-reset` ⑦ 里那条
  //   `const otherOp = await prisma.operator.findFirst({ …, id: { not: op.id } })`
  //   `if (otherOp && mine) { check('⑦ 非提交人取不到码', …) }`
  // 恒为 null → **整条断言从来没执行过**,而且连一行输出都没有(不是"跳过打勾",是"跳过且无声")。
  // 它守的是客服协助重置的分权闸 —— 那是唯一能接管任意玩家账户的路,而账户里有钱。
  //
  // 所以第二个操作员是**承重夹具**,不是凑数:删掉它那条断言会立刻变红(守卫 A 钉着)。
  for (const suffix of ['op', 'op2']) {
    await prisma.operator.upsert({
      where: { email: `${FIXTURE_SLUG}-${suffix}@e2e.local` },
      update: { status: 'ACTIVE', tenantId: tenant.id, roleId: role.id },
      create: {
        email: `${FIXTURE_SLUG}-${suffix}@e2e.local`, passwordHash: 'x'.repeat(60),
        name: suffix === 'op' ? 'E2E 夹具运营' : 'E2E 夹具运营(第二人)', tenantId: tenant.id, roleId: role.id,
      },
    });
  }

  // ── 顺手自愈:清掉指向已不存在租户的孤儿行 ──────────────────────────────
  // `Operator.tenantId` / `AdminRole.tenantId` 都是**裸 `String?`、没有外键**,
  // 所以任何删租户的动作(E2E 自己的清理、证伪、手工整理)都会在库里留下孤儿。
  // 2026-08-13 实撞两次:一次让密码找回 E2E 锚到一个不存在的租户、回退后拿到
  // 一个没有操作员的租户,报「先跑 seed」而种子没问题;一次是证伪删夹具留下的。
  // 本脚本每次回归都会跑,所以**顺手清掉**比留一份「记得手工清」的说明可靠。
  // 生产不删租户,这只是测试库现象,不改 schema。
  const live = new Set((await prisma.tenant.findMany({ select: { id: true } })).map((t) => t.id));
  const staleOps = (await prisma.operator.findMany({ where: { tenantId: { not: null } }, select: { id: true, tenantId: true } }))
    .filter((o) => !live.has(o.tenantId!)).map((o) => o.id);
  const staleRoles = (await prisma.adminRole.findMany({ where: { tenantId: { not: null } }, select: { id: true, tenantId: true } }))
    .filter((r) => !live.has(r.tenantId!)).map((r) => r.id);
  if (staleOps.length) {
    await prisma.operatorSession.deleteMany({ where: { operatorId: { in: staleOps } } });
    await prisma.operator.deleteMany({ where: { id: { in: staleOps } } });
  }
  if (staleRoles.length) await prisma.adminRole.deleteMany({ where: { id: { in: staleRoles } } });
  if (staleOps.length || staleRoles.length) {
    console.log(`  顺手清掉孤儿行:操作员 ${staleOps.length} 条、角色 ${staleRoles.length} 条`);
  }

  const users = await prisma.user.count({ where: { tenantId: tenant.id } });
  const ops = await prisma.operator.count({ where: { tenantId: tenant.id } });
  console.log(`✓ 共享夹具就绪:租户 ${FIXTURE_SLUG}(玩家 ${users} · 操作员 ${ops})`);
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
