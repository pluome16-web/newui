// 删一级分类 / 删自建二级时一并处理场馆行 · 服务层 E2E(betting_test 专用)。
// PRD `docs/prd/2026-09-14-category-delete-venue-cleanup.md`。
//
// ── 这里验的,纯层单测证明不了 ────────────────────────────────────────────
// 单测证明「该删哪几行、建哪几行、价怎么变」算得对;只有真跑一遍才能证明**跑完之后库里是对的**,
// 以及事务、锁、指纹、唯一约束这几样只在真库上才成立的东西:
//   ① 租户删自建一级(回落行不存在):当场建回落行、孤儿行删掉、按行记的价清掉、游戏立刻归到回落行;
//   ② 回落行被抢先建出(同样没价):删除照常成功,那一格恰好一行;
//   ③ 注入失败(回落行的 key 被别的行占着,建不出来):整体回滚,分类 / 孤儿行 / 价一样没动;
//   ④ 名下有手工行:预演拒绝、执行也拒绝(不靠前端);
//   ⑤ 活动引用:拒绝;改完活动拿旧指纹执行 → 「情况变了」;改了价拿旧指纹执行 → 同样拒绝;
//   ⑥ 单游戏行(平台自研 dice)跟着对齐;
//   ⑦ 租户删自建二级:`subcat` 行与价随二级删,游戏回落到厂商行;
//   ⑧ 平台删平台级二级:两个租户各自的 `subcat` 行都删掉,别的租户不出现在清单里。
//
// 反复跑安全:固定标识的专属租户 / 假厂商 / 平台二级,开头先清一次;收尾经 `runE2E` 在成功与异常两条出口都清。
import { prisma } from '../src/lib/prisma';
import {
  previewDelete, executeDelete, CategoryDeleteError, type DeleteSubject,
} from '../src/lib/categoryDelete';
import {
  ensureAutoVenues, createVenue, deleteVenue, venueOfGame, _clearVenueCacheForTest,
} from '../src/lib/venues';
import { tenantCategoryKey } from '../src/lib/categoryKeySpec';
import { autoVenueKey } from '../src/lib/autoVenueSpec';
import { _clearCatalogCacheForTest } from '../src/lib/catalogCache';
import { onCleanup, trackTenant, runE2E } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const SLUG_A = 'e2e-catdel-a';
const SLUG_B = 'e2e-catdel-b';
const PROVIDER = 'e2e-catdel';
const VENDOR = 'E2ECD';
const G1 = `${PROVIDER}:g1`;
const G2 = `${PROVIDER}:g2`;
const PLAT_SUB_LABEL = 'E2E 删二级 · 平台级';
const FALLBACK = autoVenueKey(VENDOR, 'egame');

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

const clearCaches = () => { _clearVenueCacheForTest(); _clearCatalogCacheForTest(); };
const venue = (tenantId: string, key: string) =>
  prisma.rebateVenue.findUnique({ where: { tenantId_key: { tenantId, key } } });
const configText = async (tenantId: string) =>
  JSON.stringify((await prisma.tenant.findUnique({ where: { id: tenantId }, select: { config: true } }))?.config ?? {});

/** 上一轮中断留下的同名夹具。租户下的分类 / 场馆 / 覆盖 / 二级都挂 Cascade。 */
async function preClean() {
  await prisma.tenant.deleteMany({ where: { slug: { in: [SLUG_A, SLUG_B] } } });
  await prisma.gameSubCategory.deleteMany({ where: { tenantId: null, label: PLAT_SUB_LABEL } });
  await prisma.providerGame.deleteMany({ where: { provider: PROVIDER } });
  clearCaches();
}

async function mkTenant(slug: string) {
  const t = await prisma.tenant.create({ data: { slug, name: `删分类 E2E ${slug}`, config: {} } });
  trackTenant(t.id);
  return t;
}

async function mkCategory(tenantId: string, label: string) {
  const c = await prisma.gameCategory.create({ data: { tenantId, label, sortOrder: 900 } });
  const key = tenantCategoryKey(c.id);
  await prisma.gameCategory.update({ where: { id: c.id }, data: { key } });
  return { id: c.id, key, label };
}

const catSubject = (c: { id: string; key: string; label: string }, tenantId: string): DeleteSubject =>
  ({ kind: 'category', id: c.id, key: c.key, label: c.label, tenantId });

/** 期望被拒:返回错误文案;没被拒返回 null。 */
async function expectRefused(run: () => Promise<unknown>): Promise<string | null> {
  try { await run(); return null; } catch (e) {
    if (e instanceof CategoryDeleteError && e.status === 409) return e.message;
    throw e;
  }
}

async function main() {
  await preClean();
  const egame = await prisma.gameCategory.findFirst({ where: { tenantId: null, key: 'egame' } });
  if (!egame) throw new Error('夹具不足:平台内置分类 egame 不存在(先跑一次种子或任意会触发 ensureBuiltinCategories 的读)');

  onCleanup('假厂商目录与平台二级', async () => {
    await prisma.gameSubCategory.deleteMany({ where: { tenantId: null, label: PLAT_SUB_LABEL } });
    await prisma.providerGame.deleteMany({ where: { provider: PROVIDER } });
  });
  await prisma.providerGame.createMany({
    data: [G1, G2].map((code) => ({
      provider: PROVIDER, code, externalCode: code.split(':')[1], name: code,
      category: 'egame', vendorCode: VENDOR, vendorName: 'E2E 删分类厂牌',
    })),
  });
  const A = await mkTenant(SLUG_A);
  const B = await mkTenant(SLUG_B);

  // ── ① 租户删自建一级(回落行不存在)─────────────────────────────────────────
  // ③ 先在 B 上把回落行的 key 用一行别的厂商占住 → 执行时建不出回落行 → 必须整体回滚
  const catB = await mkCategory(B.id, 'E2E 自建一级 B');
  await prisma.tenantGame.createMany({
    data: [G1, G2].map((gameCode) => ({ tenantId: B.id, gameCode, categoryId: catB.id, allowed: true, published: true })),
  });
  clearCaches();
  await ensureAutoVenues(B.id);
  const orphanB = autoVenueKey(VENDOR, catB.key);
  await prisma.tenant.update({
    where: { id: B.id },
    data: { config: { rebate: { matrix: { [orphanB]: { 0: 100, 1: 200 } }, settleMode: { [orphanB]: 'realtime' } }, turnoverCoef: { byVenue: { [orphanB]: 8000 }, byGame: {} } } },
  });
  check('① 前置:自建一级下自动建出了行,回落行此刻不存在',
    !!(await venue(B.id, orphanB)) && !(await venue(B.id, FALLBACK)));

  const blocker = await prisma.rebateVenue.create({
    data: { tenantId: B.id, key: FALLBACK, name: '占位', categoryKey: 'live', rule: 'vendor', vendorKey: 'E2E-OTHER', autoManaged: true },
  });
  clearCaches();
  const pvInject = await previewDelete(catSubject(catB, B.id));
  let injectErr: string | null = null;
  try { await executeDelete(catSubject(catB, B.id), pvInject.digest); } catch (e) { injectErr = e instanceof Error ? e.message : String(e); }
  clearCaches();
  check('③ 注入失败:回落行建不出来 → 抛错',
    !!injectErr && /回落场馆行没建出来/.test(injectErr), injectErr ?? '(没抛)');
  check('③ 整体回滚:分类、孤儿行、三条价都还在',
    !!(await prisma.gameCategory.findUnique({ where: { id: catB.id } }))
    && !!(await venue(B.id, orphanB))
    && (await configText(B.id)).includes(orphanB)
    && (await prisma.tenantGame.count({ where: { tenantId: B.id, categoryId: catB.id } })) === 2);
  await prisma.rebateVenue.delete({ where: { id: blocker.id } });
  clearCaches();

  const pvB = await previewDelete(catSubject(catB, B.id));
  const planB = pvB.tenants.find((t) => t.tenantId === B.id);
  check('① 预演:收 1 行 · 建 1 行回落 · 清 3 条价 · 2 款换场馆且都换了价',
    !!planB && !pvB.blocked
    && JSON.stringify(planB.deleteRows.map((r) => r.key)) === JSON.stringify([orphanB])
    && JSON.stringify(planB.createRows.map((r) => r.key)) === JSON.stringify([FALLBACK])
    && planB.configKeys.length === 3
    && planB.moves.length === 2 && planB.moves.every((m) => m.priceChanged && m.to?.created),
    JSON.stringify({ d: planB?.deleteRows.map((r) => r.key), c: planB?.createRows.map((r) => r.key), k: planB?.configKeys.length, m: planB?.moves.length }));
  const r1 = await executeDelete(catSubject(catB, B.id), pvB.digest);
  clearCaches();
  const fb = await venue(B.id, FALLBACK);
  check('① 执行:分类没了、孤儿行没了、回落行建出(自动 · 启用 · E2ECD × egame)',
    !(await prisma.gameCategory.findUnique({ where: { id: catB.id } })) && !(await venue(B.id, orphanB))
    && !!fb && fb.autoManaged && fb.enabled && fb.vendorKey === VENDOR && fb.categoryKey === 'egame',
    JSON.stringify(r1));
  check('① 执行:三条价随行清掉', !(await configText(B.id)).includes(orphanB));
  check('① 执行:游戏立刻归到回落行、租户覆盖已回落',
    (await venueOfGame(B.id, G1, 'provider'))?.key === FALLBACK
    && (await prisma.tenantGame.count({ where: { tenantId: B.id, categoryId: { not: null } } })) === 0);

  // ── ② 回落行被抢先建出(A 上)────────────────────────────────────────────
  const catA = await mkCategory(A.id, 'E2E 自建一级 A');
  await prisma.tenantGame.createMany({
    data: [G1, G2].map((gameCode) => ({ tenantId: A.id, gameCode, categoryId: catA.id, allowed: true, published: true })),
  });
  clearCaches();
  await ensureAutoVenues(A.id);
  const pvA = await previewDelete(catSubject(catA, A.id));
  check('② 前置:预演里要建 1 行回落', pvA.tenants[0]?.createRows.length === 1);
  await prisma.rebateVenue.create({
    data: { tenantId: A.id, key: FALLBACK, name: '抢先建出', categoryKey: 'egame', rule: 'vendor', vendorKey: VENDOR, autoManaged: true },
  });
  clearCaches();
  const raced = await expectRefused(() => executeDelete(catSubject(catA, A.id), pvA.digest));
  clearCaches();
  check('② 抢先建出同样没价的回落行:删除照常成功', raced === null, raced ?? '');
  check('② 那一格恰好一行',
    (await prisma.rebateVenue.count({ where: { tenantId: A.id, vendorKey: VENDOR, categoryKey: 'egame' } })) === 1);

  // ── ④ 手工行拒绝 ───────────────────────────────────────────────────────
  const cat4 = await mkCategory(A.id, 'E2E 手工行挡删');
  await prisma.tenantGame.updateMany({ where: { tenantId: A.id, gameCode: G1 }, data: { categoryId: cat4.id } });
  clearCaches();
  await ensureAutoVenues(A.id);
  const manual = await createVenue(A.id, { key: 'e2e-catdel-manual', name: '手工指定', rule: 'games', gameCodes: [G1] });
  clearCaches();
  const pv4 = await previewDelete(catSubject(cat4, A.id));
  const refused4 = await expectRefused(() => executeDelete(catSubject(cat4, A.id), pv4.digest));
  check('④ 名下有手工「指定游戏」行:预演拒绝、执行也拒绝、分类还在',
    pv4.blocked && !!refused4 && /手工建的/.test(refused4) && !!(await prisma.gameCategory.findUnique({ where: { id: cat4.id } })),
    refused4 ?? '(没拒)');
  await deleteVenue(A.id, manual.key);
  clearCaches();

  // ── ⑤ 活动引用 + 指纹过期 ──────────────────────────────────────────────
  const orphan4 = autoVenueKey(VENDOR, cat4.key);
  const spec = { conditions: [{ field: 'event.venue', op: 'ne', value: orphan4 }] };
  const promo = await prisma.promoRule.create({
    data: {
      tenantId: A.id, spec, triggerKind: 'EVENT', version: 1, contentHash: 'e2e-catdel', source: 'OPERATOR',
      status: 'DRAFT', priority: 100, minEventVersion: 2, displayName: 'E2E 场馆≠孤儿行', visible: false,
    },
  });
  const pv5 = await previewDelete(catSubject(cat4, A.id));
  check('⑤ 活动条件 场馆≠被删行:预演拒绝并点名活动',
    pv5.blocked && pv5.tenants.some((t) => t.refusals.some((r) => r.kind === 'promo_rule' && r.ruleId === promo.id)));
  await prisma.promoRule.delete({ where: { id: promo.id } });
  const stale = await expectRefused(() => executeDelete(catSubject(cat4, A.id), pv5.digest));
  check('⑤ 改完活动拿旧指纹执行 → 「情况变了」', !!stale && /有了变化/.test(stale), stale ?? '(没拒)');
  const pv5b = await previewDelete(catSubject(cat4, A.id));
  await prisma.tenant.update({
    where: { id: A.id }, data: { config: { rebate: { matrix: { [FALLBACK]: { 0: 700 } } } } },
  });
  const repriced = await expectRefused(() => executeDelete(catSubject(cat4, A.id), pv5b.digest));
  check('⑤ 预演之后回落行被定了价,拿旧指纹执行 → 同样拒绝', !!repriced && /有了变化/.test(repriced), repriced ?? '(没拒)');
  const pv5c = await previewDelete(catSubject(cat4, A.id));
  const done5 = await expectRefused(() => executeDelete(catSubject(cat4, A.id), pv5c.digest));
  clearCaches();
  check('⑤ 重新预演后执行成功', done5 === null && !(await prisma.gameCategory.findUnique({ where: { id: cat4.id } })), done5 ?? '');

  // ── ⑥ 单游戏行对齐(平台自研 dice)──────────────────────────────────────────
  const cat6 = await mkCategory(A.id, 'E2E 单游戏行');
  await prisma.tenantGame.upsert({
    where: { tenantId_gameCode: { tenantId: A.id, gameCode: 'dice' } },
    create: { tenantId: A.id, gameCode: 'dice', categoryId: cat6.id, allowed: true, published: true },
    update: { categoryId: cat6.id },
  });
  clearCaches();
  await ensureAutoVenues(A.id);
  const diceBefore = await venue(A.id, 'g:dice');
  check('⑥ 前置:g:dice 行的一级是自建分类', diceBefore?.categoryKey === cat6.key, diceBefore?.categoryKey ?? '(没有 g:dice 行)');
  const pv6 = await previewDelete(catSubject(cat6, A.id));
  check('⑥ 预演:g:dice 列为对齐,不删', pv6.tenants.some((t) => t.realignRows.some((r) => r.key === 'g:dice'))
    && !pv6.tenants.some((t) => t.deleteRows.some((r) => r.key === 'g:dice')));
  await executeDelete(catSubject(cat6, A.id), pv6.digest);
  clearCaches();
  const diceAfter = await venue(A.id, 'g:dice');
  check('⑥ 执行:g:dice 还在、一级已对齐、dice 仍归到它',
    !!diceAfter && diceAfter.categoryKey !== cat6.key && (await venueOfGame(A.id, 'dice', 'inhouse'))?.key === 'g:dice',
    diceAfter?.categoryKey ?? '');

  // ── ⑦ 租户删自建二级 ───────────────────────────────────────────────────
  const subA = await prisma.gameSubCategory.create({ data: { tenantId: A.id, parentCategoryId: egame.id, label: 'E2E 租户二级' } });
  await prisma.gameSubCategoryMember.create({ data: { tenantId: A.id, subCategoryId: subA.id, gameCode: G2 } });
  clearCaches();
  const subRow = await createVenue(A.id, { key: 'e2e-catdel-sub', name: '租户二级行', rule: 'subcat', subCategoryId: subA.id });
  await prisma.tenant.update({ where: { id: A.id }, data: { config: { rebate: { matrix: { [subRow.key]: { 0: 300 } } } } } });
  clearCaches();
  check('⑦ 前置:G2 归到二级行', (await venueOfGame(A.id, G2, 'provider'))?.key === subRow.key);
  const subjSub: DeleteSubject = { kind: 'subcategory', id: subA.id, label: subA.label, tenantId: A.id };
  const pv7 = await previewDelete(subjSub);
  await executeDelete(subjSub, pv7.digest);
  clearCaches();
  check('⑦ 执行:二级没了、二级行没了、价清掉、G2 回落到厂商行',
    !(await prisma.gameSubCategory.findUnique({ where: { id: subA.id } })) && !(await venue(A.id, subRow.key))
    && !(await configText(A.id)).includes(subRow.key)
    && (await venueOfGame(A.id, G2, 'provider'))?.key === FALLBACK);

  // ── ⑧ 平台删平台级二级(两个租户各有 subcat 行)─────────────────────────────
  const plat = await prisma.gameSubCategory.create({ data: { tenantId: null, parentCategoryId: egame.id, label: PLAT_SUB_LABEL } });
  await prisma.gameSubCategoryMember.create({ data: { tenantId: null, subCategoryId: plat.id, gameCode: G1 } });
  clearCaches();
  await createVenue(A.id, { key: 'e2e-catdel-plat', name: '平台二级行 A', rule: 'subcat', subCategoryId: plat.id });
  await createVenue(B.id, { key: 'e2e-catdel-plat', name: '平台二级行 B', rule: 'subcat', subCategoryId: plat.id });
  clearCaches();
  const subjPlat: DeleteSubject = { kind: 'subcategory', id: plat.id, label: plat.label, tenantId: null };
  const pv8 = await previewDelete(subjPlat);
  const ids8 = pv8.tenants.map((t) => t.tenantId).sort();
  check('⑧ 预演:只列出 A、B 两个租户,各收 1 行二级行,不给别的租户补厂商行',
    JSON.stringify(ids8) === JSON.stringify([A.id, B.id].sort())
    && pv8.tenants.every((t) => t.deleteRows.length === 1 && t.createRows.length === 0),
    JSON.stringify(pv8.tenants.map((t) => ({ t: t.tenantLabel, d: t.deleteRows.length, c: t.createRows.length }))));
  await executeDelete(subjPlat, pv8.digest);
  clearCaches();
  check('⑧ 执行:平台二级没了、A 与 B 的二级行都没了、G1 在两边都回落到厂商行',
    !(await prisma.gameSubCategory.findUnique({ where: { id: plat.id } }))
    && !(await venue(A.id, 'e2e-catdel-plat')) && !(await venue(B.id, 'e2e-catdel-plat'))
    && (await venueOfGame(A.id, G1, 'provider'))?.key === FALLBACK
    && (await venueOfGame(B.id, G1, 'provider'))?.key === FALLBACK);

  console.log(failed ? '\n✗ 有失败项' : '\n✓ 全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, '删分类场馆清理 E2E');
