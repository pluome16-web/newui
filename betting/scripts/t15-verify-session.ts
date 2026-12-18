// T15 实机验收:在 betting_test 的 `test1` 租户下造一个只有 `games.manage` 的算子 +
// 一条程序化会话,并把「存量已上架但不支持本站币种」那一档造出来。跑完 `--clean` 全部拆掉。
//
// 会话手法照抄 `src/lib/adminSession.ts`(随机 token → 存 sha256 → cookie `bs_admin_session`),
// **全程不涉及密码**(与 Playwright 的 storageState 同一手法)。
//
// 收尾纪律:**只删自己铸的那条会话**(按 tokenHash 精确删)——
// `betting_test` 上常有多个验收会话并行,按账号一把清会把别人的会话一起删掉,
// 表现是对方浏览器突然被踢回登录页,而两边代码都没错(operations.md 的实撞记录)。
//
// 用法:
//   DATABASE_URL=…betting_test npx tsx scripts/t15-verify-session.ts        # 造,并打印 cookie
//   DATABASE_URL=…betting_test npx tsx scripts/t15-verify-session.ts --clean
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { ELITEHUBZ_PROVIDER } from '../src/lib/providerGames';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const EMAIL = 't15-verify@e2e.local';
const ROLE = 'T15 验收(仅游戏上架)';
/**
 * 每个厂牌取几款做标本。**三个厂牌各取一批,且都要 `allowed=true`** ——
 * 第一版只给 PRGM 上架了 6 款、其余 757 款仍是「未授权」,而**未授权本身就会禁用上架开关**,
 * 于是截图里那一列灰着,却**证明不了是币种闸干的**(实机第一轮当场撞到)。
 * 可归因的形态必须是:平台已授权、供应商已启用 → 此刻**唯一**还能禁用开关的就是币种闸。
 */
const SLICE = 8;
/** 其中前几款设成**已上架**,做「存量标黄不动」那一档的标本。 */
const LEGACY_PUBLISH = 6;
/** 三个标本厂牌:不支持 · 支持 · 清单里没有(判不出来)。 */
const VENDORS = ['PRGM', 'JILI', 'SPRIBE'] as const;

async function main() {
  const t = await prisma.tenant.findUniqueOrThrow({ where: { slug: 'test1' } });
  const clean = process.argv.includes('--clean');

  if (clean) {
    const op = await prisma.operator.findUnique({ where: { email: EMAIL } });
    if (op) {
      await prisma.operatorSession.deleteMany({ where: { operatorId: op.id } });
      await prisma.operator.delete({ where: { id: op.id } });
    }
    await prisma.adminRole.deleteMany({ where: { tenantId: t.id, name: ROLE } });
    // 把本轮授权/上架的那几款还原。**只动本轮自己动过的那一批**(同样的厂牌 + 同样的 take),
    // 「PRGM 全部下架」会误伤别人此刻正在验的东西。
    // 还原成 `allowed:false, published:false` 是精确的:开工前查过这三个厂牌在 test1 下
    // **已授权 0 款**,所以它们原本就是这个状态。
    let n = 0;
    for (const v of VENDORS) {
      const codes = (await prisma.providerGame.findMany({
        where: { provider: ELITEHUBZ_PROVIDER, vendorCode: v },
        select: { code: true }, orderBy: { code: 'asc' }, take: SLICE,
      })).map((g) => g.code);
      const r = await prisma.tenantGame.updateMany({
        where: { tenantId: t.id, gameCode: { in: codes } }, data: { allowed: false, published: false },
      });
      n += r.count;
    }
    console.log(`已清:算子 / 角色 / 会话;还原 ${n} 款的授权与上架状态`);
    await prisma.$disconnect();
    return;
  }

  const role = await prisma.adminRole.upsert({
    where: { tenantId_name: { tenantId: t.id, name: ROLE } },
    update: { permissions: ['games.manage'] },
    create: { tenantId: t.id, name: ROLE, permissions: ['games.manage'] },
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

  // ── 三个厂牌各造一批标本 ────────────────────────────────────────────────
  // PRGM 前 6 款设成**已上架** = PRD §3.8 C1「标黄不动」那一档的现场标本;
  // 没有它,页面上只看得到「灰显」那一半,而「已上架的会不会被顺手下架」根本看不见。
  const seeded: Record<string, { allowed: number; published: number }> = {};
  for (const v of VENDORS) {
    const games = await prisma.providerGame.findMany({
      where: { provider: ELITEHUBZ_PROVIDER, vendorCode: v },
      select: { code: true }, orderBy: { code: 'asc' }, take: SLICE,
    });
    let pub = 0;
    for (const [i, g] of games.entries()) {
      const published = v === 'PRGM' && i < LEGACY_PUBLISH;
      if (published) pub++;
      await prisma.tenantGame.upsert({
        where: { tenantId_gameCode: { tenantId: t.id, gameCode: g.code } },
        update: { allowed: true, published },
        create: { tenantId: t.id, gameCode: g.code, allowed: true, published },
      });
    }
    seeded[v] = { allowed: games.length, published: pub };
  }

  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  await prisma.operatorSession.create({
    data: { operatorId: op.id, tokenHash, expiresAt: new Date(Date.now() + 6 * 3_600_000) },
  });

  console.log(`租户 test1 · 算子 ${EMAIL} · 权限 games.manage`);
  for (const v of VENDORS) {
    console.log(`  ${v}: 授权 ${seeded[v].allowed} 款,其中已上架 ${seeded[v].published} 款`);
  }
  console.log(`COOKIE=bs_admin_session=${token}`);
  console.log(`TOKEN_HASH=${tokenHash}`);
  await prisma.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
