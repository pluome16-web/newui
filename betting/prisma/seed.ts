import { PrismaClient } from '@prisma/client';
import { SYSTEM_OWNER_KEY } from '../src/lib/ledger';
import bcrypt from 'bcryptjs';
import { TENANT_SCOPE_PERMISSIONS, DEFAULT_ROLE_TEMPLATES } from '../src/lib/permissions';
import { GAMES } from '../src/games/registry';
import { defaultLotteryConfig, demoYearMappings } from '../src/lib/lotteryConfig';
import { newPlayerNo } from '../src/lib/playerNoGen';
import { newReferralCode } from '../src/lib/referralCodeGen';
import { providerGameCode } from '../src/lib/providerCapabilities';

const prisma = new PrismaClient();

// USD is the single accounting currency; system accounts are USD.
const SUPPORTED = ['USD'];

async function main() {
  const slug = process.env.DEFAULT_TENANT_SLUG || 'demo';

  // Demo tenant
  let tenant = await prisma.tenant.upsert({
    where: { slug },
    update: {},
    create: {
      slug,
      name: '示例品牌',
      defaultCurrency: 'USD',
      config: {
        brandName: 'LuckyChain', houseEdgeBps: 100, primaryColor: '#16a34a',
        minigames: { luckywheel: true, chohan: true },
      },
    },
  });

  // Demo / local tenant opens both real minigames out of the box. Existing tenants must be
  // merged instead of replacing config, otherwise rerunning seed would erase local branding.
  const tenantConfig = tenant.config && typeof tenant.config === 'object' && !Array.isArray(tenant.config)
    ? tenant.config as Record<string, unknown>
    : {};
  const minigames = tenantConfig.minigames && typeof tenantConfig.minigames === 'object' && !Array.isArray(tenantConfig.minigames)
    ? tenantConfig.minigames as Record<string, unknown>
    : {};
  if (minigames.luckywheel !== true || minigames.chohan !== true) {
    tenant = await prisma.tenant.update({
      where: { id: tenant.id },
      data: {
        config: {
          ...tenantConfig,
          minigames: { ...minigames, luckywheel: true, chohan: true },
        } as object,
      },
    });
  }

  // Map localhost to this tenant for convenience
  await prisma.tenantDomain.upsert({
    where: { host: 'localhost' },
    update: { tenantId: tenant.id },
    create: { tenantId: tenant.id, host: 'localhost' },
  });

  // System accounts (HOUSE / EXTERNAL) per currency
  for (const currency of SUPPORTED) {
    for (const type of ['HOUSE', 'EXTERNAL'] as const) {
      const existing = await prisma.account.findFirst({
        where: { tenantId: tenant.id, type, currency, userId: null },
      });
      if (!existing) {
        // 归属键必填(2026-09-01 盘点 L4):系统账户用哨兵值 —— 唯一约束建在它上面,
        // 建在可空的 userId 上时对 NULL 完全不生效(PG 视 NULL 互不相等)。
        await prisma.account.create({ data: { tenantId: tenant.id, type, currency, ownerKey: SYSTEM_OWNER_KEY } });
      }
    }
  }

  // Demo tenant: all games allowed + published so the lobby works out of the box.
  for (const g of GAMES) {
    await prisma.tenantGame.upsert({
      where: { tenantId_gameCode: { tenantId: tenant.id, gameCode: g.code } },
      update: {},
      create: { tenantId: tenant.id, gameCode: g.code, allowed: true, published: true },
    });
  }

  // 六合彩(hk6):大厅彩票卡上架 + 默认配置(启用)。让本机/演示开箱可投注。
  await prisma.tenantGame.upsert({
    where: { tenantId_gameCode: { tenantId: tenant.id, gameCode: 'hk6' } },
    update: {},
    create: { tenantId: tenant.id, gameCode: 'hk6', allowed: true, published: true },
  });
  {
    const lc = defaultLotteryConfig();
    await prisma.lotteryConfig.upsert({
      where: { tenantId_lotteryCode: { tenantId: tenant.id, lotteryCode: 'hk6' } },
      update: {},
      create: {
        tenantId: tenant.id, lotteryCode: 'hk6', enabled: true,
        plays: lc.plays as object, zodiacYear: lc.zodiacYear, wuxing: lc.wuxing as object,
        // 生肖 / 五行年映射:**demo 数据,为了开箱就能建期**(2026-09-12 T21)。
        // 建期从这一版起是 fail-closed 的 —— 那一年没配映射就直接拒建,而默认配置给的是空数组,
        // 不带这一条的话每个新环境都会撞一次「六合彩一期也建不出来」,看起来像功能坏了。
        // ⚠️ **生产租户必须自己在「六合彩配置」页逐年配真实的春节日期与五行号码**:
        // 种子这两条是占位(本年 + 下一年、锚在 1 月 1 日、五行用系统默认),日期与号码都不是真的。
        // 换成真实数据时**整份换**:年界要么全按 1 月 1 日、要么全按真实春节,不许混用 ——
        // 只把其中一年改成春节会让相邻两条相隔 401 / 337 天这类值,保存会被拒、盲区日子建期也会被拒(补充 PRD year-mapping-gap)。
        // 没配就建不了期,那是**设计内的 fail-closed,不是缺陷** —— 别让这条种子把「必须配」掩盖掉
        // (每年元旦前补下一年那一条,见 docs/handover-deployment.md §3)。
        yearMappings: demoYearMappings() as object,
        reviewersRequired: lc.reviewersRequired, maxSelections: lc.maxSelections,
      },
    });
  }

  // 加密指数游戏方(cryptogame)目录。**必须在种子里** —— 2026-08-07 盘点查出:
  // 生产建行的唯一路径是 E2E 脚本,重装一套环境目录就是空的,而且不报任何错。
  // 与 src/lib/providerGames.ts 的 DEFAULT_CRYPTOGAME_GAMES 保持一致
  // (`test/seedCatalogSync.test.ts` 逐款比对**码 / 名 / 分类**三项 —— 2026-08-28 之前
  //  这句注释里说的那条守卫其实并不存在,两边的分类已经漂开过一次)。
  const CG_GAMES = [
  { externalCode: 'sanguo', name: '三国争霸', category: 'cryptoindex' },
  { externalCode: 'allstarclash', name: '全明星大乱斗', category: 'cryptoindex' },
  { externalCode: 'indexroulette', name: '指数轮盘', category: 'cryptoindex' },
  { externalCode: 'cryptobaccarat', name: '加密百家乐', category: 'cryptoindex' },
  { externalCode: 'oneminparlay', name: '一分钟串关', category: 'cryptoindex' },
  { externalCode: 'digitcombo', name: '数字组合', category: 'cryptoindex' },
  { externalCode: 'dualchainclash', name: '双链对决', category: 'cryptoindex' },
  { externalCode: 'cryptopaigow', name: '加密牌九', category: 'cryptoindex' },
  { externalCode: 'cryptod10sicbo', name: '加密骰宝', category: 'cryptoindex' },
  { externalCode: 'dragontiger', name: '龙虎斗', category: 'cryptoindex' },
  { externalCode: 'angelwar', name: '天使快跑', category: 'cryptoindex' },
  { externalCode: 'pachinko', name: '疯狂小钢珠', category: 'cryptoindex' },
  ];
  for (const g of CG_GAMES) {
    const code = providerGameCode('cryptogame', g.externalCode);
    await prisma.providerGame.upsert({
      where: { provider_externalCode: { provider: 'cryptogame', externalCode: g.externalCode } },
      update: { name: g.name, category: g.category },
      create: { provider: 'cryptogame', code, externalCode: g.externalCode, name: g.name, category: g.category },
    });
    // 上架行必须一起建(2026-08-16):只建目录行的话,大厅里**一款都看不到**,
    // 且不报任何错 —— 后台「游戏管理」列表看着 12 款俱全(那页会自动补 published=false 的行),
    // 玩家侧却是空的。12 款全部 published:演示环境的用途就是让人点开看。
    await prisma.tenantGame.upsert({
      where: { tenantId_gameCode: { tenantId: tenant.id, gameCode: code } },
      update: {},
      create: { tenantId: tenant.id, gameCode: code, allowed: true, published: true },
    });
  }

  // Production: set SEED_PASSWORD to avoid a well-known default password.
  const seedPassword = process.env.SEED_PASSWORD || 'Passw0rd!';
  const pw = await bcrypt.hash(seedPassword, 10);

  // ---- Backoffice: operator accounts + roles (separate from players) ----

  // Platform super operator (spans all tenants).
  const superOp = await prisma.operator.upsert({
    where: { email: 'super@demo.com' },
    update: { passwordHash: pw, isSuper: true, status: 'ACTIVE' },
    create: { email: 'super@demo.com', passwordHash: pw, name: '超级管理员', isSuper: true, tenantId: null },
  });

  // Tenant-scoped roles for the demo tenant (from templates).
  const roleByName: Record<string, string> = {};
  for (const tpl of DEFAULT_ROLE_TEMPLATES) {
    const role = await prisma.adminRole.upsert({
      where: { tenantId_name: { tenantId: tenant.id, name: tpl.name } },
      update: { permissions: tpl.permissions },
      create: { tenantId: tenant.id, name: tpl.name, permissions: tpl.permissions },
    });
    roleByName[tpl.name] = role.id;
  }

  // Tenant operator (full operations role incl. operators.manage).
  const tenantOp = await prisma.operator.upsert({
    where: { email: 'admin@demo.com' },
    update: { passwordHash: pw, status: 'ACTIVE', roleId: roleByName['运营管理员'], tenantId: tenant.id },
    create: { email: 'admin@demo.com', passwordHash: pw, name: '租户运营', tenantId: tenant.id, roleId: roleByName['运营管理员'] },
  });

  // A limited finance operator to demo menu-level RBAC.
  const financeOp = await prisma.operator.upsert({
    where: { email: 'finance@demo.com' },
    update: { passwordHash: pw, status: 'ACTIVE', roleId: roleByName['财务'], tenantId: tenant.id },
    create: { email: 'finance@demo.com', passwordHash: pw, name: '财务专员', tenantId: tenant.id, roleId: roleByName['财务'] },
  });

  // ---- Player (user-facing, username login) ----
  // **建号即分配玩家编号**(2026-08-29)。不分配的话,首次部署跑完 seed 得到的是一个
  // 「编号未分配」的玩家 —— 而正确性不该寄托在「记得跑下一条命令」上
  //(回填命令确实在交接文档里,但注册路径不需要那样,seed 也不该需要)。
  //
  // `update` 分支**刻意不写 playerNo**:seed 可以反复跑,而编号一旦发给玩家就不能变
  // (他记在本子上、写在工单里)。重复跑只刷密码,不动身份。
  const player = await prisma.user.upsert({
    where: { tenantId_username: { tenantId: tenant.id, username: 'player' } },
    update: { passwordHash: pw },
    create: {
      tenantId: tenant.id, username: 'player', telegram: '@player', passwordHash: pw,
      displayName: 'player', role: 'PLAYER', country: 'CN', playerNo: newPlayerNo(),
      // 推广码同理(2026-09-11):数据库默认值还是旧的 25 位格式,不在这里给就会落成旧码。
      referralCode: newReferralCode(),
    },
  });

  console.log('Seed complete:');
  console.log('  Tenant:', tenant.slug, `(${tenant.name})`);
  console.log('  [操作员] 超级管理员: super@demo.com ->', superOp.id);
  console.log('  [操作员] 运营管理员: admin@demo.com ->', tenantOp.id);
  console.log('  [操作员] 财务(受限): finance@demo.com ->', financeOp.id);
  console.log('  [玩家]   player (用户名登录) ->', player.id);
  console.log(`  密码均为: ${seedPassword}`);
  // ── 地理夹具:最小可用集(2026-08-31 补)────────────────────────────────
  // 为什么进种子:`GeoIpRange` 空着时,登录提醒 E2E 的**夹具充分性前置断言**会直接拦下
  // (它拒绝在"解析不出两个不同国家"的状态下报绿 —— fail-open 的设计里
  // 「数据没有」和「判定通过」是同一个观察结果)。全新库(新开发机 / CI)因此跑不起来,
  // 而这属于"环境缺数据",不该让每个人自己去 import 一份几十万行的数据集。
  //
  // **用的是 RFC 5737 文档保留段**(192.0.2.0/24 · 198.51.100.0/24 · 203.0.113.0/24):
  // 这三段永远不会出现在真实流量里,所以把它们映射到任意国家都不会误判真实玩家。
  // 真实数据集仍由 `npm run geoip:import` 导入,这份只保证"最小可验证"。
  const geoFixture = [
    { startHex: 'c0000200', endHex: 'c00002ff', country: 'SG' }, // 192.0.2.0/24
    { startHex: 'c6336400', endHex: 'c63364ff', country: 'JP' }, // 198.51.100.0/24
    { startHex: 'cb007100', endHex: 'cb0071ff', country: 'DE' }, // 203.0.113.0/24
  ];
  for (const g of geoFixture) {
    const exists = await prisma.geoIpRange.findFirst({ where: { family: 4, startHex: g.startHex } });
    if (!exists) await prisma.geoIpRange.create({ data: { family: 4, ...g } });
  }
  console.log(`  [地理] 文档保留段夹具 ${geoFixture.length} 条(真实数据集用 npm run geoip:import)`);

  console.log('  (TENANT_SCOPE_PERMISSIONS count:', TENANT_SCOPE_PERMISSIONS.length, ')');
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });
