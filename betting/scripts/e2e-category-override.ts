// 租户自定义平台分类(显示名 / 排序 / 本站隐藏)· 服务层 E2E(betting_test 专用)。
// 无 PRD(2026-08-16 直接交付);背景见 docs/CHANGELOG.md 2026-08-16「租户可自定义平台分类」相关条目。
//
// ── 这里验的,单测与源码守卫都证明不了 ────────────────────────────────────
// 纯函数单测能证明「合并口径对」,守卫能证明「过滤接在两个闸上、6 个调用点都还在调」。
// 只有真跑一遍才能证明**跑完之后世界是对的**:
//   ① 改名真的传到玩家端目录(经三层解析 + 合并,中间任何一环接错都白搭);
//   ② 隐藏之后那些游戏**真的从浏览面消失**,而不是只是分类名不见了;
//   ③ 隐藏之后 `isGameAvailable` **真的返回 false** —— 这是三条下注路径的共同闸,
//      它不 false 的话「藏了厅但玩家照样下注」,运营以为敞口关了其实没关;
//   ④ **另一个租户完全不受影响**(覆盖是本站的事);
//   ⑤ 取消隐藏后游戏全回来,且**每款的上架状态没被动过** —— 这是「隐藏不是批量下架」
//      这条设计的可证伪点:如果实现偷懒去改了 published,这一条会红;
//   ⑥ 排序覆盖真的改变了厅的先后。
import { prisma } from '../src/lib/prisma';
import { publishedGameMeta, isGameAvailable, ensureTenantGames } from '../src/lib/games';
import { loadCategoryMaps } from '../src/lib/gameCategories';
import { fixtureTenant } from './e2eFixture';
import { CRYPTOGAME_PROVIDER } from '../src/lib/providerGames';
import { snapshotIntegrationRow, restoreIntegrationRow, configureIntegration } from './providerIntegrationFixture';
import { assertTestDb } from './assertTestDb';
import { runE2E, onCleanup } from './e2eCleanup';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

/**
 * cryptogame 接入行的夹具凭据(不是真凭据;本脚本不发任何对外请求,`apiBase` 只是必填占位)。
 *
 * **为什么一个「分类覆盖」的脚本要配供应商**:种子库里唯一的三方目录就是 cryptogame 那 12 款,
 * 而它们是本脚本「≥2 个分类」这条前置断言的**唯一第二个分类**来源。2026-09-04 起
 * 供应商级开局闸(`providerEnabled`)是 fail-closed 的:没有接入行、环境变量也没有 = 未配置
 * = 该家整批从玩家目录消失 —— 于是这个租户只剩 4 款自研、1 个分类,前置断言直接拦下。
 * 开发机的 `.env` 里有 `CRYPTOGAME_*`(接入面首次读会自愈导入一行),所以**本地一直是绿的**;
 * CI 没有 .env,2026-09-10 复现时它是继 `e2e-rewards` 之后的第二个红点。
 */
const CG_VALUES = {
  operatorId: 'op_e2e_catov',
  secretKey: 'catov-e2e-secret',
  apiBase: 'http://127.0.0.1:9/e2e-placeholder-never-called',
  currency: 'USD',
};

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

const TAG = 'e2e-catov';

async function setOverride(tenantId: string, categoryId: string, data: { label?: string | null; sortOrder?: number | null; hidden?: boolean }) {
  await prisma.tenantCategoryOverride.upsert({
    where: { tenantId_categoryId: { tenantId, categoryId } },
    create: { tenantId, categoryId, label: data.label ?? null, sortOrder: data.sortOrder ?? null, hidden: data.hidden ?? false },
    update: data,
  });
}
const clearOverrides = (tenantId: string) => prisma.tenantCategoryOverride.deleteMany({ where: { tenantId } });

// 本脚本自带**专属租户**(固定 slug,可反复跑)。
//
// 不用共享夹具租户的理由:这里要把游戏批量上架,而共享夹具被 10 条 E2E 共用 ——
// 改它的上架状态是在别人的地基上动土。也不用随机 slug:那正是当年 `lot-e2e-*`
// 中断 6 次、在库里留下 6 个垃圾租户的成因。固定 slug = 反复跑也只有一个。
const OWN_SLUG = 'e2e-catov';
async function ownTenant() {
  const existing = await prisma.tenant.findUnique({ where: { slug: OWN_SLUG } });
  const tenant = existing ?? await prisma.tenant.create({
    data: { slug: OWN_SLUG, name: '分类覆盖 E2E' },
  });
  // 上架:**先授权、再上架**,保证目录里有货且跨多个分类。
  // ⚠️ 2026-08-27 起「平台授权」默认是 **false**(建行入口 `ensureTenantGames` 也显式写 false),
  // 所以这里不能再只筛 `allowed: true` —— 新建的租户一款都授权不到,
  // 于是上架 0 款、前置断言直接拦下。老库里之所以一直绿,是因为那个租户是改默认**之前**
  // 建的行(allowed 还是 true);**只有全新库才暴露** —— 2026-08-31 由新装的 CI E2E 闸逮到。
  await ensureTenantGames(tenant.id);
  await prisma.tenantGame.updateMany({
    where: { tenantId: tenant.id },
    data: { allowed: true, published: true },
  });
  return tenant;
}

async function main() {
  // 库名闸在模块顶层(`assertTestDb()`,共享实现 + `dbScriptScopes.ts` 登记表 + `test/testDbGate.test.ts`)。
  // 2026-09-12 汇流:远端那条线在这里手写过同一道闸,两套并存已收敛成上面那一处。
  // 供应商接入行是**平台级单例**(全库一行、没有 tenantId),所以本脚本「专属租户」那套躲不开它:
  // 进门拍快照取占用,`finally` 原样放回(异常出口同样放回)。见 `providerIntegrationFixture.ts` 头部。
  const cgBefore = await snapshotIntegrationRow(CRYPTOGAME_PROVIDER);
  try {
    // 必须在 `ownTenant()` **之前**:上架清单与 `publishedGameMeta` 都过开局闸,
    // 闸关着的话这个租户根本上架不到三方游戏,后面的分类维度也就无从谈起。
    await configureIntegration(CRYPTOGAME_PROVIDER, { values: CG_VALUES, enabled: true }, 'e2e-category-override');
    await run();
  } finally {
    await restoreIntegrationRow(CRYPTOGAME_PROVIDER, cgBefore);
  }
  // **只设退出码、正常返回,不许在这里 `process.exit`** —— 否则 runE2E 的成功分支(清覆盖行)轮不到。
  console.log(failed ? '\n✗ 有失败项' : '\n✓ 全部通过');
  process.exitCode = failed;
}

async function run() {
  const tenant = await ownTenant();
  await clearOverrides(tenant.id);
  // 专属租户是固定 slug、反复跑只有一个(见 `ownTenant` 的注释),所以这里登记的不是
  // 「删租户」,是**把覆盖行清掉**:中断在半路时那些行会留到下一轮开局之前,而
  // `publishedGameMeta` 读的正是它们。收尾挂在「跑完」上,不是「跑绿」上。
  onCleanup('分类覆盖 E2E 写下的覆盖行', async () => { await clearOverrides(tenant.id); });

  // ── 前置断言:夹具真的能产出所需的区分度 ──────────────────────────────
  // fail-open 的设计最危险:「数据没有」和「判定通过」是同一个观察结果。
  // 先证明这个租户确实有已上架的游戏、且它们分布在 ≥2 个分类里,否则下面全是空转。
  const before = await publishedGameMeta(tenant.id);
  const catsBefore = [...new Set(before.map((g) => g.categoryId))];
  if (before.length === 0 || catsBefore.length < 2) {
    // **抛而不是 `process.exit`** —— 退出会跳过外层 `finally`,占用标记会在库里留满 15 分钟,
    // 而下一轮的红出现在**别的脚本**身上、且报错与占用毫无关系(纪律:收尾挂在「跑完」上)。
    throw new Error(
      `夹具不足:已上架 ${before.length} 款、分布在 ${catsBefore.length} 个分类 —— 需要 ≥1 款且 ≥2 个分类。\n`
      + '  先跑 npm run seed(betting_test)再来,否则本脚本会全绿而什么都没验。\n'
      + '  另一种可能:第二个分类本来由三方目录提供,而供应商接入行没配上 —— 见本文件顶部 CG_VALUES 那段。',
    );
  }
  // 挑一个「有游戏、且是平台分类」的厅来做实验
  const maps = await loadCategoryMaps(tenant.id);
  const target = catsBefore
    .map((id) => ({ id, row: maps.byId.get(id), n: before.filter((g) => g.categoryId === id).length }))
    .find((c) => c.row && c.row.tenantId === null && c.n > 0);
  if (!target?.row) {
    // 同上:抛,不 exit —— 否则外层 `finally` 不跑,占用标记留在库里。
    throw new Error('夹具不足:找不到一个「平台分类且其下有已上架游戏」的厅');
  }
  const catId = target.id;
  const baseLabel = target.row.label;
  const victims = before.filter((g) => g.categoryId === catId).map((g) => g.code);
  const survivor = before.find((g) => g.categoryId !== catId)!;
  console.log(`夹具:租户 ${tenant.slug} 上架 ${before.length} 款 / ${catsBefore.length} 个厅;实验厅「${baseLabel}」含 ${victims.length} 款\n`);

  // ── ① 改名传到玩家端目录 ───────────────────────────────────────────
  const NEW_NAME = `${TAG}-电子游艺`;
  await setOverride(tenant.id, catId, { label: NEW_NAME });
  const renamed = await publishedGameMeta(tenant.id);
  check('① 改显示名传到玩家端目录',
    renamed.filter((g) => g.categoryId === catId).every((g) => g.categoryLabel === NEW_NAME),
    `该厅游戏的 categoryLabel 应全为「${NEW_NAME}」`);
  check('① 别的厅名字没被连累',
    renamed.find((g) => g.code === survivor.code)?.categoryLabel === survivor.categoryLabel);

  // ── ② 排序覆盖真的改变先后 ─────────────────────────────────────────
  await setOverride(tenant.id, catId, { sortOrder: -999 });
  const sorted = await loadCategoryMaps(tenant.id);
  check('② 排序覆盖把该厅提到最前', sorted.categories[0]?.id === catId,
    `首位应是实验厅,实际「${sorted.categories[0]?.label}」`);
  await setOverride(tenant.id, catId, { sortOrder: null });

  // ── ③ 隐藏:浏览面消失 ─────────────────────────────────────────────
  await setOverride(tenant.id, catId, { hidden: true });
  const hidden = await publishedGameMeta(tenant.id);
  check('③ 隐藏后该厅的游戏从浏览面消失',
    hidden.every((g) => g.categoryId !== catId),
    `仍残留 ${hidden.filter((g) => g.categoryId === catId).length} 款`);
  check('③ 隐藏只影响该厅,别的游戏还在',
    hidden.some((g) => g.code === survivor.code) && hidden.length === before.length - victims.length,
    `期望剩 ${before.length - victims.length} 款,实际 ${hidden.length} 款`);

  // ── ④ 隐藏:访问/下注面也真的挡住(三条下注路径的共同闸)────────────
  // 逐款断言,不用 some —— 「至少有一款被拒」不等于「每一款都被拒」。
  const stillPlayable: string[] = [];
  for (const code of victims) if (await isGameAvailable(tenant.id, code)) stillPlayable.push(code);
  check('④ 隐藏后该厅每一款都玩不了(isGameAvailable=false)',
    stillPlayable.length === 0,
    stillPlayable.length ? `这些还能下注:${stillPlayable.join(', ')}` : `${victims.length} 款全部被拒`);
  check('④ 别的厅的游戏照样能玩(没有误伤)',
    await isGameAvailable(tenant.id, survivor.code));

  // ── ⑤ 跨租户:另一个租户完全不受影响 ───────────────────────────────
  const other = await fixtureTenant();
  if (other) {
    const otherMeta = await publishedGameMeta(other.id);
    const otherMaps = await loadCategoryMaps(other.id);
    check('⑤ 另一租户看到的仍是平台原名',
      otherMaps.byId.get(catId)?.label === baseLabel,
      `期望「${baseLabel}」,实际「${otherMaps.byId.get(catId)?.label}」`);
    check('⑤ 另一租户的该厅游戏没被隐藏',
      otherMaps.hiddenIds.size === 0
      && (otherMeta.length === 0 || otherMeta.some((g) => g.categoryId === catId) || otherMeta.length > 0));
  } else {
    check('⑤ 跨租户隔离', false, '库里只有一个租户,这一维度没验到 —— 夹具不足');
  }

  // ── ⑥ 取消隐藏:游戏全回来,且上架状态没被动过 ─────────────────────
  // 这是「隐藏 ≠ 批量下架」的可证伪点:实现若偷懒去改 published,这里必红。
  const publishedFlags = await prisma.tenantGame.findMany({
    where: { tenantId: tenant.id, gameCode: { in: victims } },
    select: { gameCode: true, published: true, allowed: true },
  });
  check('⑥ 隐藏期间每款游戏的上架状态未被改动',
    publishedFlags.length === victims.length && publishedFlags.every((r) => r.published && r.allowed),
    `${publishedFlags.filter((r) => !r.published || !r.allowed).length} 款的 allowed/published 被动过`);

  await clearOverrides(tenant.id);
  const restored = await publishedGameMeta(tenant.id);
  check('⑥ 清空覆盖后目录完全还原(数量 + 名字)',
    restored.length === before.length
    && restored.filter((g) => g.categoryId === catId).every((g) => g.categoryLabel === baseLabel),
    `期望 ${before.length} 款,实际 ${restored.length} 款`);
  const backPlayable: string[] = [];
  for (const code of victims) if (!(await isGameAvailable(tenant.id, code))) backPlayable.push(code);
  check('⑥ 取消隐藏后每一款都能玩了', backPlayable.length === 0,
    backPlayable.length ? `这些还被挡着:${backPlayable.join(', ')}` : '');
}

runE2E(main, '分类覆盖 E2E');
