// E2E 的**共享夹具锚点**(betting_test 专用)。
//
// ── 为什么要有这个文件 ──────────────────────────────────────────────────────
// 2026-08-13 清理测试库时挖出来的事:回归里有 **10 条 E2E** 按
// `tenant.findFirst({ where: { users: { some: { username: 'alice' } } } })` 开局,
// 而 `alice` / `bob` **从来不是种子数据** —— `npm run seed` 只建 `player`。
// 它们是**六合彩 E2E 的临时用户**,那条脚本每跑一次建一个 `lot-e2e-*` 租户、
// 跑完删掉;库里之所以还有 6 个,是因为它**中断过 6 次**。
//
// 也就是说:**这 10 条测试能跑到今天,靠的是另一条测试崩溃时留下的垃圾。**
// 谁要是把测试库清干净,这 10 条会一起红,而失败信息分别指向获客、埋点、
// 充值入账、链上出款、大模型、画像……10 个互不相关的子系统,没有一条会说
// 「你把我的夹具删了」。
//
// 所以夹具改成**显式建、固定 slug、可反复跑**(`scripts/seed-e2e-fixture.ts`),
// 由回归聚合器在最前面自动跑一次 —— **不靠人记得**(纪律:记忆不是守卫)。
//
// ── 用法 ────────────────────────────────────────────────────────────────────
//   const tenant = await fixtureTenant();
//   const alice  = await fixtureUser('alice');
// 取不到时**直接抛**并说清怎么修,而不是回退到「随便一个租户」——
// 回退方案丢掉它所依赖的性质,只会把失败推到更远、更难认的地方(密码找回那条的教训)。
import { prisma } from '../src/lib/prisma';
import { autoVenueKey, autoVenueName } from '../src/lib/autoVenueSpec';
import { _clearVenueCacheForTest } from '../src/lib/venues';
import type { Tenant, User } from '@prisma/client';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

/** 固定 slug。**不许改**:10 个脚本按它取夹具,改名等于同时改 10 处。 */
export const FIXTURE_SLUG = 'e2e-fixture';

/** 夹具里的玩家。加人要同时改 `seed-e2e-fixture.ts`,守卫按这张表比对。 */
export const FIXTURE_USERS = ['alice', 'bob'] as const;
export type FixtureUsername = (typeof FIXTURE_USERS)[number];

const HOWTO = `先跑一次:DATABASE_URL=<betting_test> npx tsx scripts/seed-e2e-fixture.ts
  (回归聚合器 npm run test:rewards 会自动跑,单跑某个脚本时才需要手动跑)`;

export async function fixtureTenant(): Promise<Tenant> {
  const t = await prisma.tenant.findUnique({ where: { slug: FIXTURE_SLUG } });
  if (!t) throw new Error(`找不到共享夹具租户 '${FIXTURE_SLUG}'。\n  ${HOWTO}`);
  return t;
}

export async function fixtureUser(username: FixtureUsername): Promise<User> {
  const t = await fixtureTenant();
  const u = await prisma.user.findFirst({ where: { tenantId: t.id, username } });
  if (!u) throw new Error(`夹具租户 '${FIXTURE_SLUG}' 里没有玩家 '${username}'。\n  ${HOWTO}`);
  return u;
}

// ── 返水场馆行(2026-09-07 战役 T04)───────────────────────────────────────────
//
// 返水分桶从「哪一层定的价」换成**场馆 key** 之后,夹具光配 `config.rebate` 是不够的:
// 归不到场馆的注**不计提**(新模型没有默认行,fail-closed)。所以每个造返水的夹具
// 都要先给自己的租户建一行场馆,再把费率挂在那一行上。
//
// 收进这里而不是各脚本各写一遍:六个夹具各抄一份 prisma.create 的话,
// schema 加一列必填字段时会有五处忘记改,而失败信息各指各的子系统。
export async function seedRebateVenue(tenantId: string, o: {
  /** 一级类别 key(`inhouse` / `cryptoindex` / `lottery` / `egame`…,见 `BUILTIN_CATEGORIES`)。 */
  categoryKey: string;
  /** 厂商键:三方取对方厂牌(`ProviderGame.vendorCode ?? provider`),自研与六合彩用伪厂商 `inhouse`。 */
  vendorKey: string;
  name?: string;
}): Promise<string> {
  // **key 由 `autoVenueKey` 生成,夹具不自己拼**:生产上这些行是目录同步自动建的,
  // 夹具用另一种 key 形态的话,断言里那串 `rt:...` 与线上长得不一样 ——
  // 而那串正是这些用例要钉住的东西(分桶键 = 场馆 key)。
  const key = autoVenueKey(o.vendorKey, o.categoryKey);
  await prisma.rebateVenue.create({
    data: {
      tenantId, key, name: o.name ?? autoVenueName({ vendorLabel: o.vendorKey, categoryLabel: o.categoryKey }),
      categoryKey: o.categoryKey, rule: 'vendor', vendorKey: o.vendorKey,
      sortOrder: 0, enabled: true, autoManaged: false,
    },
  });
  // 场馆表按租户整表缓存,绝对 TTL 10 秒。同一个进程里先跑过 `listVenues` 的脚本
  // 会拿到「这个租户没有场馆行」的旧快照,表现是返水一分不计提,而配置看起来完全正确。
  _clearVenueCacheForTest();
  return key;
}
