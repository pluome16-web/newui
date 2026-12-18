// 亚洲版首页(接真实数据)· 服务层 E2E(betting_test 专用)。PRD `docs/prd/2026-09-20-asia-home.md` §8「E2E」。
//
// ── 这里验的,单测与源码守卫都证明不了 ────────────────────────────────────
// 纯层单测(`homePageSpec.test.ts`)证明「判定对」,守卫(`homePageWiring.test.ts`)证明「消费方都接上了」。
// 只有真跑一遍才能证明**跑完之后世界是对的**:
//   ① 新建一个厅(租户私有分类)并上架一款游戏 → 首页楼层与顶栏品类条**同时**出现它(两处同源);
//   ② 设 `homeHidden` → 首页楼层没有它,**顶栏品类条与玩家目录仍然有、游戏仍然能玩**(与整站隐藏 `hidden` 是两件事);
//      平台分类与自建分类**都**认;
//   ③ (已撤:原验「租户关签到 → 宫格里签到那一格整格不渲染」;PO 2026-09-20 删除了宫格,该判定不复存在,序号不重排)
//   ④ 厂商图只有租户自传一档、**按分类各传各的** + 租户隔离:分类 A 下传了 → 分类 B 下同一家厂商不受影响;租户 B 没传 → 仍是内置封面;
//   ⑤ 首页读 Banner:租户配的启用 Banner 真的进了首页数据;
//   ⑥ 热门榜与最近玩过(PO 2026-09-20 追加):三源计数、**只认 BET**、**租户隔离**(别的租户刷了 20 注,本租户榜单顺序不受影响)、
//      最近玩过按玩家自己的最近投注排序、首页楼层顺序 = 最近玩过 → 热门 → 分类。
import { prisma } from '../src/lib/prisma';
import { publishedGameMeta, isGameAvailable, ensureTenantGames } from '../src/lib/games';
import { loadCategoryMaps } from '../src/lib/gameCategories';
import { loadHomePage } from '../src/lib/homePage';
import { hotGameCodes, _clearHotCacheForTest } from '../src/lib/homeHot';
import { recentGames } from '../src/lib/recentGames';
import { loadTenantVendorImages } from '../src/lib/gameVendors';
import { mergeVendorDefs } from '../src/app/games/providers';
import { buildCategoryList } from '../src/app/games/categories';
import { fixtureTenant, fixtureUser } from './e2eFixture';
import { CRYPTOGAME_PROVIDER } from '../src/lib/providerGames';
import { snapshotIntegrationRow, restoreIntegrationRow, configureIntegration } from './providerIntegrationFixture';
import { assertTestDb } from './assertTestDb';
import { runE2E, onCleanup } from './e2eCleanup';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

// cryptogame 接入行的夹具凭据(不是真凭据;本脚本不发任何对外请求)。与 e2e-category-override 同一个理由:
// 种子库里唯一的三方目录是那 12 款,供应商级开局闸 fail-closed,没有接入行整批不可见 → 分类维度无从谈起。
const CG_VALUES = { operatorId: 'op_e2e_home', secretKey: 'home-e2e-secret', apiBase: 'http://127.0.0.1:9/e2e-placeholder-never-called', currency: 'USD' };

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

// 专属租户(固定 slug,反复跑只有一个):不借共享夹具租户 —— 这里要批量上架、改分类覆盖、改配置。
const OWN_SLUG = 'e2e-home';
async function ownTenant() {
  const existing = await prisma.tenant.findUnique({ where: { slug: OWN_SLUG } });
  const tenant = existing ?? await prisma.tenant.create({ data: { slug: OWN_SLUG, name: '首页 E2E', config: {} } });
  await ensureTenantGames(tenant.id);
  // 先授权、再上架(2026-08-27 起平台授权默认 false)
  await prisma.tenantGame.updateMany({ where: { tenantId: tenant.id }, data: { allowed: true, published: true, homeFeatured: false, homeFeaturedSort: null } });
  return tenant;
}

async function main() {
  const cgBefore = await snapshotIntegrationRow(CRYPTOGAME_PROVIDER);
  try {
    await configureIntegration(CRYPTOGAME_PROVIDER, { values: CG_VALUES, enabled: true }, 'e2e-home-page');
    await run();
  } finally {
    await restoreIntegrationRow(CRYPTOGAME_PROVIDER, cgBefore);
  }
  console.log(failed ? '\n✗ 有失败项' : '\n✓ 全部通过');
  process.exitCode = failed;
}

async function run() {
  const tenant = await ownTenant();
  const other = await fixtureTenant(); // 另一个租户:验隔离
  const cleanAll = async () => {
    await prisma.tenantCategoryOverride.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.tenantVendorImage.deleteMany({ where: { tenantId: { in: [tenant.id, other.id] } } });
    await prisma.banner.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.gameSubCategoryMember.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.gameCategory.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.tenant.update({ where: { id: tenant.id }, data: { config: {} } });
  };
  await cleanAll();
  // 收尾挂在「跑完」上,不是「跑绿」上(纪律:一次失败不许把夹具永久留下)
  onCleanup('首页 E2E 写下的覆盖 / 图 / Banner / 自建分类', cleanAll);

  // ── 前置:夹具真的能产出所需的区分度 ──────────────────────────────────
  const before = await publishedGameMeta(tenant.id);
  const catsBefore = [...new Set(before.map((g) => g.categoryId))];
  if (before.length === 0 || catsBefore.length < 2) {
    throw new Error(`夹具不足:已上架 ${before.length} 款、分布在 ${catsBefore.length} 个分类 —— 需要 ≥2 个分类(见 e2e-category-override 同款说明)`);
  }
  const home0 = await loadHomePage({ tenant, user: null });
  check('前置:首页楼层非空且来自上架数据', home0.floors.floors.length >= 2 && home0.floors.empty === null,
    `楼层 ${home0.floors.floors.length} 个`);

  // ── ① 新建厅 + 上架一款 → 首页与顶栏同时出现 ─────────────────────────────
  const maps = await loadCategoryMaps(tenant.id);
  const donor = before.find((g) => g.kind === 'inhouse') ?? before[0];
  const own = await prisma.gameCategory.create({ data: { tenantId: tenant.id, label: 'E2E 新厅', sortOrder: 5 } });
  await prisma.tenantGame.update({ where: { tenantId_gameCode: { tenantId: tenant.id, gameCode: donor.code } }, data: { categoryId: own.id } });
  const after1 = await publishedGameMeta(tenant.id);
  const topbar1 = buildCategoryList(after1).some((c) => c.id === own.id);
  const home1 = await loadHomePage({ tenant, user: null });
  check('① 新建厅并上架一款后,顶栏品类条(buildCategoryList)有它', topbar1);
  check('① 同时,首页楼层也有它(两处同源)', home1.floors.floors.some((f) => f.id === own.id));
  check('① 楼层标题是租户自建分类的显示名', home1.floors.floors.find((f) => f.id === own.id)?.title === 'E2E 新厅');
  check('① 手机分类卡片也有它(由楼层推出来,同源;自建分类没有稳定 key → 通用插画)', home1.categoryCards.some((c) => c.id === own.id && c.iconKey === null && c.title === 'E2E 新厅'));

  // ── ② homeHidden:只藏首页(平台分类与自建分类都认)─────────────────────────
  const platCat = maps.categories.find((c) => c.tenantId === null && after1.some((g) => g.categoryId === c.id) && c.id !== own.id);
  if (!platCat) throw new Error('夹具不足:找不到一个有上架游戏的平台分类');
  const victims = after1.filter((g) => g.categoryId === platCat.id).map((g) => g.code);
  await prisma.tenantCategoryOverride.upsert({
    where: { tenantId_categoryId: { tenantId: tenant.id, categoryId: platCat.id } },
    create: { tenantId: tenant.id, categoryId: platCat.id, homeHidden: true }, update: { homeHidden: true },
  });
  const home2 = await loadHomePage({ tenant, user: null });
  const after2 = await publishedGameMeta(tenant.id);
  check('② 平台分类设 homeHidden → 首页楼层没有它', !home2.floors.floors.some((f) => f.id === platCat.id));
  check('② 同时手机分类卡片也没有它(与楼层同一个「首页显示」开关)', !home2.categoryCards.some((c) => c.id === platCat.id));
  check('② 顶栏品类条仍然有它(homeHidden 不是整站隐藏)', buildCategoryList(after2).some((c) => c.id === platCat.id));
  check('② 它的游戏仍在玩家目录里、数量没变', victims.every((c) => after2.some((g) => g.code === c)) && after2.length === after1.length);
  const playable: string[] = [];
  for (const code of victims) if (await isGameAvailable(tenant.id, code)) playable.push(code);
  check('② 游戏仍然能玩(没被整站隐藏)', playable.length === victims.length, `${playable.length}/${victims.length}`);
  const maps2 = await loadCategoryMaps(tenant.id);
  check('② homeHiddenIds 有它、hiddenIds(整站隐藏)没有它', maps2.homeHiddenIds.has(platCat.id) && !maps2.hiddenIds.has(platCat.id));

  await prisma.tenantCategoryOverride.upsert({
    where: { tenantId_categoryId: { tenantId: tenant.id, categoryId: own.id } },
    create: { tenantId: tenant.id, categoryId: own.id, homeHidden: true }, update: { homeHidden: true },
  });
  const home3 = await loadHomePage({ tenant, user: null });
  check('② 租户自建分类同样认 homeHidden', !home3.floors.floors.some((f) => f.id === own.id));
  check('② 自建分类的顶栏入口仍在', buildCategoryList(await publishedGameMeta(tenant.id)).some((c) => c.id === own.id));

  // ── ④ 厂商图:只有租户自传一档,且**按分类各传各的**(PO 2026-09-20 定)─────────────────────
  // 同一家厂商在分类 A 下传了图 → A 下看自己的;**分类 B 下同一家厂商不受影响**(仍是内置封面);租户 B 也不串;清除 = 删行。
  const vendorKey = 'E2E_HOME_VENDOR';
  const [catA, catB] = catsBefore.filter((c): c is string => !!c);
  const imgA = await prisma.gameImage.create({ data: { data: Buffer.from('tenantA'), mimeType: 'image/png' } });
  onCleanup('首页 E2E 建的厂商图', async () => {
    await prisma.tenantVendorImage.deleteMany({ where: { tenantId: { in: [tenant.id, other.id] }, vendorKey } });
    await prisma.gameImage.deleteMany({ where: { id: imgA.id } });
  });
  const resolve = async (tenantId: string, categoryId: string) => {
    const all = await loadTenantVendorImages(tenantId);
    return mergeVendorDefs([vendorKey], [], all[categoryId] ?? {})[0];
  };
  check('④ 没传:没有图(null),玩家端画内置封面', (await resolve(tenant.id, catA)).heroImageId === null);
  check('④ 没传图的厂商也有内置封面(渐变 + 图案),首页不会开洞', !!(await resolve(tenant.id, catA)).art?.glyph);
  await prisma.tenantVendorImage.create({ data: { tenantId: tenant.id, categoryId: catA, vendorKey, imageId: imgA.id } });
  check('④ 分类 A 下传了自己的:分类 A 看租户的', (await resolve(tenant.id, catA)).heroImageId === imgA.id);
  check('④ **同一家厂商在分类 B 下不受影响**(每个分类各传各的)', (await resolve(tenant.id, catB)).heroImageId === null);
  check('④ 租户 B 没传:仍是 null(A 传图不影响 B)', (await resolve(other.id, catA)).heroImageId === null);
  check('④ 数据库层:同一 (租户, 分类, 厂商) 只能有一行;换个分类可以再建一行', await (async () => {
    let dup = false;
    try { await prisma.tenantVendorImage.create({ data: { tenantId: tenant.id, categoryId: catA, vendorKey, imageId: imgA.id } }); } catch { dup = true; }
    const imgB = await prisma.gameImage.create({ data: { data: Buffer.from('catB'), mimeType: 'image/png' } });
    await prisma.tenantVendorImage.create({ data: { tenantId: tenant.id, categoryId: catB, vendorKey, imageId: imgB.id } });
    const ok = (await resolve(tenant.id, catB)).heroImageId === imgB.id && (await resolve(tenant.id, catA)).heroImageId === imgA.id;
    await prisma.tenantVendorImage.deleteMany({ where: { tenantId: tenant.id, categoryId: catB, vendorKey } });
    await prisma.gameImage.deleteMany({ where: { id: imgB.id } });
    return dup && ok;
  })());
  await prisma.tenantVendorImage.deleteMany({ where: { tenantId: tenant.id, categoryId: catA, vendorKey } });
  check('④ 清除 = 删行后回到内置封面', (await resolve(tenant.id, catA)).heroImageId === null);

  // ── ⑤ 首页读 Banner ────────────────────────────────────────────────────
  const bImg = await prisma.gameImage.create({ data: { data: Buffer.from('banner'), mimeType: 'image/png' } });
  onCleanup('首页 E2E 建的 Banner 图', async () => { await prisma.gameImage.deleteMany({ where: { id: bImg.id } }); });
  await prisma.banner.create({ data: { tenantId: tenant.id, imageDeskLightId: bImg.id, ctaHref: '/promotions', enabled: true } });
  const home5 = await loadHomePage({ tenant, user: null });
  check('⑤ 租户启用的 Banner 进了首页数据', home5.banners.length === 1 && home5.banners[0].href === '/promotions');

  // ── ⑥ 热门榜 + 最近玩过 ──────────────────────────────────────────────────
  // ② 留下了「首页隐藏」的配置(租户 config 也一并复位为空):先清掉,不然 dice 所在的厅可能正被首页隐藏(热门榜按设计不收被首页隐藏厅里的游戏)。
  await prisma.tenantCategoryOverride.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.tenant.update({ where: { id: tenant.id }, data: { config: {} } });
  const tenantFresh = await prisma.tenant.findUniqueOrThrow({ where: { id: tenant.id } });
  // 造数:本租户玩家 p —— 三方 BET×5(+ 2 笔 WIN,不许计入)、自研 dice×3;别的租户玩家 alice —— dice×20(不许串进本租户)。
  // 所以本租户榜单必须是 [三方码(5), dice(3)]:若 WIN 被计入三方码是 7(顺序不变,靠下面的 count 无法看出,故 WIN 只用来验「不改变排名的边界」);
  // 若租户隔离漏了,dice = 23 > 5,榜首会变成 dice —— 顺序就是隔离的证据。
  const alice = await fixtureUser('alice');
  const MARK = 'e2e-home-hot';
  const hotCleanup = async () => {
    await prisma.providerTransaction.deleteMany({ where: { tenantId: tenant.id, txRef: { startsWith: MARK } } });
    await prisma.gameRound.deleteMany({ where: { tenantId: { in: [tenant.id, other.id] }, clientSeed: MARK } });
    await prisma.user.deleteMany({ where: { tenantId: tenant.id, username: 'e2e-home-p' } });
    _clearHotCacheForTest();
  };
  onCleanup('首页 E2E 造的投注与玩家', hotCleanup);
  await hotCleanup(); // 开局也清(上一轮若被杀掉)
  await prisma.user.create({ data: { tenantId: tenant.id, username: 'e2e-home-p', displayName: 'e2e-home-p', passwordHash: 'x'.repeat(60), role: 'PLAYER', status: 'ACTIVE' } });
  const pUser = await prisma.user.findUniqueOrThrow({ where: { tenantId_username: { tenantId: tenant.id, username: 'e2e-home-p' } }, include: { tenant: { select: { name: true } } } });
  const now = Date.now();
  const round = (tenantId: string, userId: string, i: number, ageMs: number) => ({
    tenantId, userId, game: 'dice', currency: 'USD', betAmount: 100n, serverSeed: 's', serverSeedHash: 'h', clientSeed: MARK, nonce: i,
    createdAt: new Date(now - ageMs),
  });
  await prisma.gameRound.createMany({ data: [
    ...[0, 1, 2].map((i) => round(tenant.id, pUser.id, i, 3600_000 + i)),         // 一小时前起,自研 ×3
    ...Array.from({ length: 20 }, (_, i) => round(other.id, alice.id, 100 + i, 60_000 + i)), // 别的租户 ×20
  ] });
  const PT = 'E2E_HOT_PT_GAME';
  const txn = (type: string, i: number, ageMs: number) => ({
    provider: 'e2e-home', tenantId: tenant.id, userId: pUser.id, type, gameCode: PT, txRef: `${MARK}-${type}-${i}`, amount: 100n, currency: 'USD',
    createdAt: new Date(now - ageMs),
  });
  await prisma.providerTransaction.createMany({ data: [
    ...[0, 1, 2, 3, 4].map((i) => txn('BET', i, 300_000 + i)),  // 五分钟前起,三方 BET ×5
    ...[0, 1].map((i) => txn('WIN', i, 200_000 + i)),
  ] });
  _clearHotCacheForTest();

  const hot = await hotGameCodes(tenant.id);
  check('⑥ 热门榜:三方 BET(5)排在自研(3)前,且别的租户的 20 注没串进来', hot[0] === PT && hot[1] === 'dice', `榜首:${hot.slice(0, 3).join(',')}`);
  const recent = await recentGames(tenant.id, pUser.id);
  check('⑥ 最近玩过:按玩家自己最近一次投注倒序(三方在五分钟前,自研在一小时前)', recent[0]?.code === PT && recent[1]?.code === 'dice', recent.map((r) => r.code).join(','));
  check('⑥ 最近玩过带租户作用域:拿别的租户玩家的 id 查本租户,什么都查不到', (await recentGames(tenant.id, alice.id)).length === 0);

  const homeP = await loadHomePage({ tenant: tenantFresh, user: pUser });
  const kinds = homeP.floors.floors.map((f) => f.kind);
  check('⑥ 已登录首页楼层顺序:最近玩过 → 热门 → 分类', kinds[0] === 'recent' && kinds[1] === 'hot' && kinds.slice(2).every((k) => k === 'category'), kinds.join(','));
  check('⑥ 最近玩过 / 热门里的自研游戏 dice 在目录里,所以出现;不在目录的三方码被跳过',
    homeP.floors.floors[0]?.games.some((g) => g.code === 'dice') === true && !homeP.floors.floors.some((f) => f.games.some((g) => g.code === PT)));
  const homeG = await loadHomePage({ tenant: tenantFresh, user: null });
  check('⑥ 未登录首页没有「最近玩过」,热门照出', !homeG.floors.floors.some((f) => f.kind === 'recent') && homeG.floors.floors.some((f) => f.kind === 'hot'));
}

runE2E(main, '首页 E2E');
