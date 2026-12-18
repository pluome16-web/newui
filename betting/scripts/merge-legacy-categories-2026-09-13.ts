// 一次性:收掉 8-18 那一版遗留的三个旧一级分类(🎰 老虎机 `slots` · 🃏 桌游 `table` · 🚀 快开 `crash`)。
//
// 用法(**默认 dry-run,不写库**):
//   DATABASE_URL='…/betting_test?schema=public' npx tsx scripts/merge-legacy-categories-2026-09-13.ts
//   DATABASE_URL='…/betting_test?schema=public' npx tsx scripts/merge-legacy-categories-2026-09-13.ts --apply
//   # 非 betting_test 库上执行:必须再显式加 --confirm-prod(与 pp-retire-cleanup 同一道闸)
//
// ── 为什么有这个脚本 ──────────────────────────────────────────────────────
// 8-28 重排分类的 `migrate-categories-2026-08-28.ts` 在远端(Fly)**没跑过**。之后代码里的
// `ensureBuiltinCategories` 发现缺 `egame` / `boardcard` / `sports` 就补建了新行,于是远端
// 分类管理页新旧两套并存:旧的三行带 key、不带 `t_` 前缀 → 被判成「内置 · 不可删」,
// 后台删不掉。**那份旧脚本在这种库上也跑不了**:它第一步把 `slots` 改名成 `egame`,
// 而 `egame` 已经存在,撞唯一约束,且那份脚本不在事务里,会停在改了一半的状态。
//
// ── 做什么(PO 2026-09-13 拍板:老虎机→电子 · 桌游→棋牌 · 快开删;排序只修重复值)──
//  ① 挂在旧分类上的三方游戏:按接入方的映射口径重算分类(EliteHubz 走 `ehCategoryOf`)
//  ② 租户对旧分类的**纯排序**覆盖:删(没改名、没隐藏,搬到新分类上反而改变租户的排序)
//  ③ 旧分类下的**自动场馆行**:删 —— 前提是同厂商在目标分类下已有自己的行、且没有任何
//     租户配置引用这个场馆 key(返水价目表按场馆 key 记账,删了被引用的行 = 那格费率变孤儿)
//  ④ 已退役直连厂商(`pragmatic`)留下的空自动场馆行:同一条判据一起收
//  ⑤ 删旧分类行;平台分类的**重复排序值**顺延 +1(不整体重排 —— 租户排序覆盖存的是绝对数)
//
// ── 遇到下面任何一种就整体拒绝,一行都不写(列清原因,留给人判断)────────────────
//   平台指派 / 租户单款指定 / 自建二级 挂在旧分类上 · 租户对旧分类改过名或隐藏 ·
//   旧分类下还有直连 PP 的游戏(先跑 `pp-retire-cleanup.ts`)· 游戏按映射算不出分类 ·
//   场馆行被租户配置引用 / 不是自动行 / 目标分类下没有同厂商的行
//   理由:这些都是「有人做过一个产品决定」的痕迹,静默搬走或删掉就是把那个决定抹掉。
//
// ── 🔴 不碰的东西 ────────────────────────────────────────────────────────
//   返水结算 / 计提流水里记着旧分组名的历史行(`RebateSettlement` / `RebateAccrualLog`)——
//   那是已经发生过的资金事实。事务内删前删后各数一次它们与账本两表的全表行数,变了就回滚。
//
// 缓存:本进程不挂目录缓存的写侧失效钩子,线上各实例靠快照的 10s 绝对 TTL 自愈(`versionedCache.ts`)。

import { prisma } from '../src/lib/prisma';
import { ehCategoryOf } from '../src/integrations/elitehubz/spec';

/** 旧 key → 目标 key(null = 直接删,前提是下面什么都没挂)。 */
const LEGACY: ReadonlyArray<{ key: string; target: string | null }> = [
  { key: 'slots', target: 'egame' },
  { key: 'table', target: 'boardcard' },
  { key: 'crash', target: null },
];
const LEGACY_KEYS = LEGACY.map((l) => l.key);

/** 已退役的直连厂商键(目录行由 `pp-retire-cleanup.ts` 清,那份脚本不管场馆行)。 */
const RETIRED_VENDOR_KEYS = ['pragmatic'];

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

interface GuardCount { journalEntries: number; postings: number; rebateSettlements: number; rebateAccrualLogs: number }

async function countGuarded(tx: Tx): Promise<GuardCount> {
  const [journalEntries, postings, rebateSettlements, rebateAccrualLogs] = await Promise.all([
    tx.journalEntry.count(), tx.posting.count(), tx.rebateSettlement.count(), tx.rebateAccrualLog.count(),
  ]);
  return { journalEntries, postings, rebateSettlements, rebateAccrualLogs };
}

const fmtGuard = (c: GuardCount) =>
  `JournalEntry=${c.journalEntries} · Posting=${c.postings} · RebateSettlement=${c.rebateSettlements} · RebateAccrualLog=${c.rebateAccrualLogs}`;

/** 三方游戏按接入方口径该落哪个分类;算不出 = null(拒绝,不猜)。 */
function categoryOfGame(g: { provider: string; externalCode: string; upstreamType: number | null; upstreamCategory: number | null }): string | null {
  if (g.provider === 'elitehubz') {
    return g.upstreamType === null ? null : ehCategoryOf(g.upstreamType, g.upstreamCategory ?? undefined, g.externalCode);
  }
  if (g.provider === 'cryptogame') return 'cryptoindex';
  return null;
}

export interface MergePlan {
  refusals: string[];
  gameMoves: Array<{ id: string; code: string; vendorKey: string; from: string; to: string }>;
  overrideDeletes: Array<{ id: string; tenant: string; key: string }>;
  venueDeletes: Array<{ id: string; tenant: string; key: string }>;
  categoryDeletes: Array<{ id: string; key: string; label: string }>;
  sortFixes: Array<{ id: string; label: string; from: number; to: number }>;
}

async function buildPlan(tx: Tx): Promise<MergePlan> {
  const plan: MergePlan = { refusals: [], gameMoves: [], overrideDeletes: [], venueDeletes: [], categoryDeletes: [], sortFixes: [] };
  const refuse = (s: string) => plan.refusals.push(s);

  const legacyRows = await tx.gameCategory.findMany({ where: { tenantId: null, key: { in: LEGACY_KEYS } } });
  const legacyIds = legacyRows.map((r) => r.id);
  const targets = await tx.gameCategory.findMany({
    where: { tenantId: null, key: { in: LEGACY.map((l) => l.target).filter((t): t is string => !!t) } },
    select: { key: true },
  });
  const targetKeys = new Set(targets.map((t) => t.key));
  for (const r of legacyRows) {
    const target = LEGACY.find((l) => l.key === r.key)?.target;
    if (target && !targetKeys.has(target)) refuse(`目标分类 ${target} 不存在(旧分类 ${r.key} 无处可并)`);
  }

  if (legacyIds.length) {
    const [assigns, tenantGames, subs] = await Promise.all([
      tx.gameCatalogCategory.count({ where: { categoryId: { in: legacyIds } } }),
      tx.tenantGame.count({ where: { categoryId: { in: legacyIds } } }),
      tx.gameSubCategory.count({ where: { parentCategoryId: { in: legacyIds } } }),
    ]);
    if (assigns) refuse(`平台给 ${assigns} 款游戏指派到了旧分类`);
    if (tenantGames) refuse(`租户给 ${tenantGames} 款游戏单独指定了旧分类`);
    if (subs) refuse(`旧分类下有 ${subs} 个自建二级分类`);
  }

  const tenants = await tx.tenant.findMany({ select: { id: true, slug: true, config: true } });
  const slugOf = new Map(tenants.map((t) => [t.id, t.slug]));
  const configText = new Map(tenants.map((t) => [t.id, JSON.stringify(t.config ?? {})]));

  // ② 租户对旧分类的覆盖:只允许纯排序
  const overrides = legacyIds.length
    ? await tx.tenantCategoryOverride.findMany({ where: { categoryId: { in: legacyIds } }, include: { category: { select: { key: true } } } })
    : [];
  for (const o of overrides) {
    const tenant = slugOf.get(o.tenantId) ?? o.tenantId;
    if (o.label !== null || o.hidden) refuse(`租户 ${tenant} 对旧分类 ${o.category.key} 改过名或隐藏过(label=${o.label} hidden=${o.hidden})`);
    else plan.overrideDeletes.push({ id: o.id, tenant, key: o.category.key ?? '' });
  }

  // ① 旧分类下的三方游戏
  const games = await tx.providerGame.findMany({
    where: { category: { in: LEGACY_KEYS } },
    select: { id: true, code: true, provider: true, vendorCode: true, externalCode: true, category: true, upstreamType: true, upstreamCategory: true },
    orderBy: { code: 'asc' },
  });
  for (const g of games) {
    if (RETIRED_VENDOR_KEYS.includes(g.provider)) { refuse(`${g.code} 是已退役直连厂商的游戏 —— 先跑 scripts/pp-retire-cleanup.ts`); continue; }
    const to = categoryOfGame(g);
    if (!to || LEGACY_KEYS.includes(to)) { refuse(`${g.code}(${g.provider})按映射算不出新分类`); continue; }
    // 厂商键口径与场馆行一致:`vendorCode ?? provider`(见 `venueSpec.vendorKeyOf`)
    plan.gameMoves.push({ id: g.id, code: g.code, vendorKey: g.vendorCode ?? g.provider, from: g.category, to });
  }

  // ③④ 场馆行
  const venues = await tx.rebateVenue.findMany({
    where: { OR: [{ categoryKey: { in: LEGACY_KEYS } }, { vendorKey: { in: RETIRED_VENDOR_KEYS } }] },
    orderBy: [{ tenantId: 'asc' }, { key: 'asc' }],
  });
  const retiredGameCount = await tx.providerGame.count({
    where: { OR: [{ provider: { in: RETIRED_VENDOR_KEYS } }, { vendorCode: { in: RETIRED_VENDOR_KEYS } }] },
  });
  for (const v of venues) {
    const tenant = slugOf.get(v.tenantId) ?? v.tenantId;
    const label = `${tenant}/${v.key}`;
    if (!v.autoManaged || v.rule !== 'vendor' || !v.vendorKey) { refuse(`场馆 ${label} 不是自动维护的厂商行,不替运营删`); continue; }
    if (configText.get(v.tenantId)?.includes(`"${v.key}"`)) { refuse(`场馆 ${label} 被租户配置引用(返水/打码/系数价目按场馆 key 记)`); continue; }
    if (RETIRED_VENDOR_KEYS.includes(v.vendorKey)) {
      if (retiredGameCount > 0) { refuse(`场馆 ${label} 的厂商目录里还有 ${retiredGameCount} 款游戏 —— 先跑 scripts/pp-retire-cleanup.ts`); continue; }
      plan.venueDeletes.push({ id: v.id, tenant, key: v.key });
      continue;
    }
    // 旧分类下的普通厂商行:它的游戏迁去哪,那里就必须已有同厂商的行,否则迁过去就落不到场馆(= 不返水)
    const moveTargets = new Set(
      plan.gameMoves.filter((m) => m.from === v.categoryKey && m.vendorKey === v.vendorKey).map((m) => m.to),
    );
    if (moveTargets.size === 0) {
      const target = LEGACY.find((l) => l.key === v.categoryKey)?.target;
      if (target) moveTargets.add(target);
    }
    let ok = true;
    for (const to of moveTargets) {
      const has = await tx.rebateVenue.count({ where: { tenantId: v.tenantId, vendorKey: v.vendorKey, categoryKey: to } });
      if (!has) { refuse(`场馆 ${label} 的游戏要迁到 ${to},但该租户在 ${to} 下还没有 ${v.vendorKey} 的场馆行`); ok = false; }
    }
    if (ok) plan.venueDeletes.push({ id: v.id, tenant, key: v.key });
  }

  for (const r of legacyRows) plan.categoryDeletes.push({ id: r.id, key: r.key ?? '', label: r.label });

  // ⑤ 删完之后平台分类的重复排序值:按 (sortOrder, createdAt) 的现有先后,重复的顺延到前一个 +1
  const remaining = (await tx.gameCategory.findMany({
    where: { tenantId: null }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, key: true, label: true, sortOrder: true },
  })).filter((c) => !legacyIds.includes(c.id));
  let prev: number | null = null;
  for (const c of remaining) {
    const next: number = prev !== null && c.sortOrder <= prev ? prev + 1 : c.sortOrder;
    if (next !== c.sortOrder) plan.sortFixes.push({ id: c.id, label: c.label, from: c.sortOrder, to: next });
    prev = next;
  }
  return plan;
}

function printPlan(p: MergePlan): void {
  console.log('\n── 计划 ──────────────────────────────────────────────');
  console.log(`三方游戏改分类 ${p.gameMoves.length} 款`);
  for (const m of p.gameMoves) console.log(`    · ${m.code}  ${m.from} → ${m.to}`);
  console.log(`租户纯排序覆盖删除 ${p.overrideDeletes.length} 条`);
  for (const o of p.overrideDeletes) console.log(`    · ${o.tenant} / ${o.key}`);
  console.log(`自动场馆行删除 ${p.venueDeletes.length} 行`);
  for (const v of p.venueDeletes) console.log(`    · ${v.tenant} / ${v.key}`);
  console.log(`旧分类删除 ${p.categoryDeletes.length} 行`);
  for (const c of p.categoryDeletes) console.log(`    · ${c.key}  ${c.label}`);
  console.log(`平台分类重复排序值顺延 ${p.sortFixes.length} 处`);
  for (const s of p.sortFixes) console.log(`    · ${s.label}  ${s.from} → ${s.to}`);
}

export async function mergeLegacyCategories(apply: boolean): Promise<MergePlan> {
  return prisma.$transaction(async (tx) => {
    const plan = await buildPlan(tx);
    if (plan.refusals.length) {
      throw new Error(`拒绝执行(一行都没写),原因 ${plan.refusals.length} 条:\n` + plan.refusals.map((r) => `  · ${r}`).join('\n'));
    }
    printPlan(plan);
    if (!apply) return plan;

    const before = await countGuarded(tx);
    for (const m of plan.gameMoves) await tx.providerGame.update({ where: { id: m.id }, data: { category: m.to } });
    await tx.tenantCategoryOverride.deleteMany({ where: { id: { in: plan.overrideDeletes.map((o) => o.id) } } });
    await tx.rebateVenue.deleteMany({ where: { id: { in: plan.venueDeletes.map((v) => v.id) } } });
    await tx.gameCategory.deleteMany({ where: { id: { in: plan.categoryDeletes.map((c) => c.id) } } });
    for (const s of plan.sortFixes) await tx.gameCategory.update({ where: { id: s.id }, data: { sortOrder: s.to } });

    const after = await countGuarded(tx);
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      throw new Error(`账本或返水历史行数变了,已整体回滚。\n  删前 ${fmtGuard(before)}\n  删后 ${fmtGuard(after)}`);
    }
    const [leftCats, leftGames, leftVenues] = await Promise.all([
      tx.gameCategory.count({ where: { tenantId: null, key: { in: LEGACY_KEYS } } }),
      tx.providerGame.count({ where: { category: { in: LEGACY_KEYS } } }),
      tx.rebateVenue.count({ where: { categoryKey: { in: LEGACY_KEYS } } }),
    ]);
    if (leftCats || leftGames || leftVenues) {
      throw new Error(`收尾复核没过,已整体回滚:旧分类 ${leftCats} · 旧分类游戏 ${leftGames} · 旧分类场馆 ${leftVenues}`);
    }
    console.log(`\n🔴 账本与返水历史(执行前 == 执行后,否则已回滚):${fmtGuard(after)}`);
    return plan;
  }, { timeout: 60_000 });
}

function assertDatabase(apply: boolean, confirmProd: boolean): void {
  const url = process.env.DATABASE_URL ?? '';
  if (/betting_test/.test(url)) return;
  if (!apply) return; // dry-run 只读,任何库上都允许(先在线上看清计划)
  if (confirmProd) { console.log('⚠️  非 betting_test 库 + --confirm-prod:按你的显式确认执行。'); return; }
  throw new Error(
    '拒绝执行:DATABASE_URL 不指向 betting_test。\n'
    + '  · 只想看计划:去掉 --apply(dry-run 只读)\n'
    + '  · 真要在线上库执行:必须显式写 --apply --confirm-prod',
  );
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  assertDatabase(apply, argv.includes('--confirm-prod'));
  await mergeLegacyCategories(apply);
  console.log(apply ? '\n已执行。可反复跑:第二遍计划全部为 0。\n' : '\n加 --apply 才会真正写入。\n');
}

if (process.argv[1]?.endsWith('merge-legacy-categories-2026-09-13.ts')) {
  main().then(() => process.exit(0)).catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
}
