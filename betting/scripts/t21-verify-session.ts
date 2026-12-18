// T21 实机验收:在 `betting_test` 的 `test1` 租户下造一个有六合彩全权限的算子 + 一条程序化会话,
// 并把「年映射」配成**只到明年为止**的现场 —— 那是本单两道拒建闸都能在页面上看到的唯一状态。
//
// 会话手法照抄 `src/lib/adminSession.ts`(随机 token → 存 sha256 → cookie `bs_admin_session`),
// **全程不涉及密码**。收尾纪律:`--clean` **只删自己铸的那条会话**(按 tokenHash 精确删)——
// betting_test 上常有多个验收会话并行,按账号一把清会把别人的会话一起删掉。
//
// 用法:
//   DATABASE_URL=…betting_test npx tsx scripts/t21-verify-session.ts
//   DATABASE_URL=…betting_test npx tsx scripts/t21-verify-session.ts --clean
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { demoYearMappings, defaultLotteryConfig } from '../src/lib/lotteryConfig';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const EMAIL = 't21-verify@e2e.local';
const ROLE = 'T21 验收(六合彩)';
const PERMS = ['lottery.manage', 'lottery.enter', 'lottery.review'];

async function main() {
  const t = await prisma.tenant.findUniqueOrThrow({ where: { slug: 'test1' } });
  if (process.argv.includes('--clean')) {
    const hash = process.argv[process.argv.indexOf('--clean') + 1];
    const op = await prisma.operator.findUnique({ where: { email: EMAIL } });
    if (op) {
      // 只删本轮这一条(传了 tokenHash 时);没传就只删这个验收专用账号自己的。
      await prisma.operatorSession.deleteMany({ where: hash ? { tokenHash: hash } : { operatorId: op.id } });
      await prisma.operator.delete({ where: { id: op.id } });
    }
    await prisma.adminRole.deleteMany({ where: { tenantId: t.id, name: ROLE } });
    await prisma.lotteryDraw.deleteMany({ where: { tenantId: t.id, issue: { startsWith: 'T21-' } } });
    console.log('已清:算子 / 角色 / 会话 / 本轮建的 T21-* 期次');
    await prisma.$disconnect();
    return;
  }

  const role = await prisma.adminRole.upsert({
    where: { tenantId_name: { tenantId: t.id, name: ROLE } },
    update: { permissions: PERMS }, create: { tenantId: t.id, name: ROLE, permissions: PERMS },
  });
  const op = await prisma.operator.upsert({
    where: { email: EMAIL },
    update: { tenantId: t.id, roleId: role.id, status: 'ACTIVE' },
    create: {
      email: EMAIL, tenantId: t.id, roleId: role.id, status: 'ACTIVE',
      passwordHash: 'x-not-a-valid-bcrypt-hash-verify-only',
    },
  });

  // 六合彩配置:启用 + 年映射**只配到明年**(demoYearMappings 给本年 + 下一年两条)。
  // 这个状态同时能看到三件事:① 本年 / 明年的期建得出来且显示对生肖年;
  // ② 后年的期**被闸二拒**;③ 本年之前的期**被闸一拒**。
  const lc = defaultLotteryConfig();
  await prisma.lotteryConfig.upsert({
    where: { tenantId_lotteryCode: { tenantId: t.id, lotteryCode: 'hk6' } },
    update: { enabled: true, yearMappings: demoYearMappings() as object },
    create: {
      tenantId: t.id, lotteryCode: 'hk6', enabled: true,
      plays: lc.plays as object, zodiacYear: lc.zodiacYear, wuxing: lc.wuxing as object,
      yearMappings: demoYearMappings() as object,
      reviewersRequired: lc.reviewersRequired, maxSelections: lc.maxSelections,
    },
  });

  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  await prisma.operatorSession.create({
    data: { operatorId: op.id, tokenHash, expiresAt: new Date(Date.now() + 6 * 3_600_000) },
  });
  const cfg = await prisma.lotteryConfig.findFirstOrThrow({ where: { tenantId: t.id, lotteryCode: 'hk6' } });
  console.log(`租户 test1(${t.id})· 算子 ${EMAIL} · 权限 ${PERMS.join('/')}`);
  console.log(`年映射:${JSON.stringify(cfg.yearMappings)}`);
  console.log(`COOKIE=bs_admin_session=${token}`);
  console.log(`TOKEN_HASH=${tokenHash}`);
  await prisma.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
