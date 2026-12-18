// 进程内缓存 + 版本号失效 E2E(betting_test 专用)。批六第二段 §3.3。
//
// ── 这条用例守的是什么 ────────────────────────────────────────────────────
// 缓存的失败形态全是**静默旧数据**:运营改了配置、页面还端着旧的;停用了租户、
// 玩家还能下注。三件事只有真跑才看得见:
//   ① 命中真的发生(不然是白装);② 写后失效真的把新数据带回来 ——
//   同进程立即(中间件失效),跨实例 ≤10s(PRD 验收上界,用第二个 PrismaClient
//   模拟另一台实例的裸写:没有中间件、没有 bump,纯靠 TTL 兜底 —— 这正是最坏情况);
//   ③ **停用闸绕过缓存**:缓存行还写着 ACTIVE 时,Fresh 判定已经说停用了。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-cache-invalidation.ts

import { PrismaClient } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { cachedTenantById, _clearTenantCacheForTest } from '../src/lib/tenantCache';
import { tenantSuspendedFresh } from '../src/lib/tenant';
import { loadCategoryMaps } from '../src/lib/gameCategories';
import { publishedGameMeta } from '../src/lib/games';
import { _clearCatalogCacheForTest } from '../src/lib/catalogCache';
import { cacheFaceStats } from '../src/lib/versionedCache';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failedCount = 0;
function check(label: string, cond: boolean, extra = '') {
  if (!cond) { failedCount++; console.error(`✗ ${label}${extra ? ` — ${extra}` : ''}`); process.exitCode = 1; }
  else console.log(`✓ ${label}${extra ? ` — ${extra}` : ''}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const other = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL! } } }); // “另一台实例”:无中间件、无 bump
  const slug = `e2e-cache-${Date.now()}`;
  const tenant = await prisma.tenant.create({ data: { slug, name: '缓存验收', config: {} } });

  try {
    _clearTenantCacheForTest();
    _clearCatalogCacheForTest();

    // ── ① 命中真的发生 ───────────────────────────────────────────────────
    const before = cacheFaceStats().find((f) => f.name === 'tenant')!;
    await cachedTenantById(tenant.id);
    await cachedTenantById(tenant.id);
    await cachedTenantById(tenant.id);
    const after = cacheFaceStats().find((f) => f.name === 'tenant')!;
    check('①三连读只有一次未命中(后两次走缓存)',
      after.misses - before.misses === 1 && after.hits - before.hits === 2,
      `misses+${after.misses - before.misses} hits+${after.hits - before.hits}`);

    // ── ② 同进程写后立即一致(中间件自动失效)───────────────────────────────
    await prisma.tenant.update({ where: { id: tenant.id }, data: { name: '改名一号' } });
    const fresh = await cachedTenantById(tenant.id);
    check('②本进程写完立刻读到新值(结构性失效,不靠调用方记得 bump)', fresh?.name === '改名一号', fresh?.name ?? 'null');

    // ── ③ 跨实例最坏情况:裸写(无 bump)≤10s 生效 ──────────────────────────
    await cachedTenantById(tenant.id); // 先把旧值压进缓存
    await other.tenant.update({ where: { id: tenant.id }, data: { name: '改名二号' } });
    const t0 = Date.now();
    let seenAt = -1;
    while (Date.now() - t0 < 15_000) {
      const row = await cachedTenantById(tenant.id);
      if (row?.name === '改名二号') { seenAt = Date.now() - t0; break; }
      await sleep(250);
    }
    // 上界是「快照 10s 过期」;观察到它需要过期后的下一次轮询(250ms 步长)+ 一次查库,
    // 所以断言给 1s 测量余量 —— 断言的是系统上界,不是轮询器的运气。
    check('③另一实例裸写(没有任何失效通知)也在 ≤10s 内生效 —— PRD 验收上界',
      seenAt >= 0 && seenAt <= 11_000, seenAt < 0 ? '15s 内没等到' : `${seenAt}ms`);

    // ── ④ 停用闸绕过缓存:缓存行还是 ACTIVE 时,Fresh 判定已经是停用 ─────────
    await cachedTenantById(tenant.id); // 压新快照(status: ACTIVE)
    await other.tenant.update({ where: { id: tenant.id }, data: { status: 'SUSPENDED' } });
    const cachedRow = await cachedTenantById(tenant.id);
    const freshVerdict = await tenantSuspendedFresh(tenant.id);
    check('④停用闸不吃缓存:直读判定立即停用(缓存行此刻还写着 ACTIVE)',
      freshVerdict === true,
      `fresh=${freshVerdict} cachedStatus=${cachedRow?.status}`);
    // 附证:缓存行确实还没追上(若追上了说明④没测到要测的东西 —— 前置断言性质)
    check('④(前置)缓存行此刻仍是旧状态,证明④测的确实是"绕过"而不是"恰好都新"',
      cachedRow?.status === 'ACTIVE', String(cachedRow?.status));

    // ── ⑤ 目录面:写覆盖行后,分类映射与游戏目录一起失效(共用版本键)─────────
    // 首读会触发内置分类种子(upsert ×N → 中间件 bump → 自失效一次,进程内仅此一次),
    // 所以先读**两次**把种子消化掉,再测命中。
    await loadCategoryMaps(tenant.id);
    await loadCategoryMaps(tenant.id);
    const catBefore = cacheFaceStats().find((f) => f.name === 'categoryMaps')!;
    await loadCategoryMaps(tenant.id);
    const catHit = cacheFaceStats().find((f) => f.name === 'categoryMaps')!;
    check('⑤分类映射第二次读走缓存', catHit.hits - catBefore.hits === 1);
    const someCat = (await loadCategoryMaps(tenant.id)).categories[0];
    if (someCat) {
      await prisma.tenantCategoryOverride.create({
        data: { tenantId: tenant.id, categoryId: someCat.id, label: '缓存验收改名', sortOrder: null, hidden: false },
      });
      const maps2 = await loadCategoryMaps(tenant.id);
      check('⑤写覆盖行后立刻读到新标签(目录类六表任何写都触发失效)',
        maps2.byId.get(someCat.id)?.label === '缓存验收改名',
        maps2.byId.get(someCat.id)?.label);
    } else {
      check('⑤(前置)库里至少要有一个分类才能测覆盖失效', false, '没有分类,夹具不足');
    }

    // ── ⑥ 返回值必须防串改:调用方改了拿到的数组,不许污染缓存 ────────────────
    const list1 = await publishedGameMeta(tenant.id);
    list1.push({ code: '__hacked__' } as never);
    if (list1[0]) (list1[0] as { name?: string }).name = '__mutated__';
    const list2 = await publishedGameMeta(tenant.id);
    check('⑥改返回的数组不影响下一位调用方(逐项拷贝)',
      !list2.some((g) => g.code === '__hacked__') && list2[0]?.name !== '__mutated__',
      `len ${list1.length} vs ${list2.length}`);
  } finally {
    await prisma.tenantCategoryOverride.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.tenant.delete({ where: { id: tenant.id } });
    await other.$disconnect();
    _clearTenantCacheForTest();
    _clearCatalogCacheForTest();
  }
  console.log(failedCount ? `\n缓存失效 E2E:${failedCount} 条失败\n` : `\n缓存失效 E2E:全部通过\n`);
}

main().then(() => process.exit(process.exitCode ?? 0)).catch((e) => { console.error(e); process.exit(1); });
