// 自动建 `vendor` 场馆行 + 自建一级分类补稳定标识 · 服务层 E2E(betting_test 专用)。
// PRD `docs/prd/2026-09-07-rebate-venue-split.md` §3.2 D-11(c) · 战役 T02(裁决 D-21)。
//
// ── 这里验的,单测与源码守卫都证明不了 ────────────────────────────────────
// 纯层单测能证明「该建哪几行」算得对,守卫能证明「它接在目录同步上」。
// 只有真跑一遍才能证明**跑完之后库里是对的**:
//   ① 新厂商进目录 → 它每个一级各出一行,标「自动」;
//   ② **再跑一次不重复建**(幂等锚是库上的 `(tenantId, vendorKey, categoryKey)`);
//   ③ **删自动行被拒、禁用允许**;
//   ④ **禁用之后再同步一次,它仍然是禁用的** —— 这条是本单最承重的一条:
//      判定里少了「禁用行照样占位」,禁用这个动作会被下一轮同步静默撤销,
//      表现是运营关掉的那一批游戏第二天自己又开始返水,而没有任何东西报错;
//   ⑤ **根因修**:自建一级分类**没有**标识时,它下面的游戏归不到任何场馆行(fail-closed);
//      回填之后同一款游戏**归到了行上**;回填**可重跑**;
//   ⑥ **补标识对旧五层继承是行为中性的** —— 返水档 / 经验 / 打码贡献逐位相同。
//      这条守的是「顺手改了钱」:旧链此刻仍然在跑,补 key 绝不许动它一分。
//
// 反复跑安全:自带专属租户与专属假供应商(固定标识),开头与结尾各清一次。
import { prisma } from '../src/lib/prisma';
import {
  ensureAutoVenues, ensureAutoVenuesAllTenants, listVenues, updateVenue, deleteVenue,
  venueOfGame, _clearVenueCacheForTest,
} from '../src/lib/venues';
import { backfillCategoryKeys } from '../src/lib/categoryKeys';
import { gamePlaneKeys } from '../src/lib/gameCategories';
import { rebateSource, xpForBet } from '../src/lib/gamePlane';
import { autoVenueKey } from '../src/lib/autoVenueSpec';
import { isSynthesizedCategoryKey } from '../src/lib/categoryKeySpec';
import { _clearCatalogCacheForTest } from '../src/lib/catalogCache';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

/** 「这款游戏此刻值多少钱」——**前后各调一次同一个函数**,两处各写一遍必然漂。 */
function money(tenant: Parameters<typeof rebateSource>[0], keys: Awaited<ReturnType<typeof gamePlaneKeys>>) {
  return {
    rebate: rebateSource(tenant, GAME, keys),
    // ⚠️ **场馆这一维故意让开**(`venueKey: undefined` = 「没解析出来」→ 只认逐游戏例外)。
    // 与下方 ⑥ 注释里那条同一个理由:补标识之后归属**本来就要**从「未归属」变成
    // 「归到自己那一行」,把它算进「逐位相同」的对照里,这条用例会永远红,
    // 而红的理由与要验的东西相反。这里量的是**补标识不许偷偷改逐游戏的价**。
    xp: xpForBet(tenant, GAME, 10_000n, { venueKey: undefined }).toString(), // BigInt 不能直接进 JSON.stringify
  };
}


let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

// 固定标识、专属对象。随机后缀正是当年 `lot-e2e-*` 中断 6 次、库里留下 6 个垃圾租户的成因。
const SLUG = 'e2e-autovenue';
const PROVIDER = 'e2e-autovenue';      // 假供应商:全程只碰它,不动三家真行
const VENDOR = 'E2EAV';
const GAME = `${PROVIDER}:g1`;

/** 开头与结尾各跑一次。**收尾挂在「跑完」上而不是「跑绿」上** —— 挂在绿上的话,
 *  一次失败就把夹具永久留下,而下一轮的红出现在别人身上。 */
async function cleanup() {
  const t = await prisma.tenant.findUnique({ where: { slug: SLUG }, select: { id: true } });
  if (t) {
    // 场馆行、成员、TenantGame、租户私有分类都挂 Cascade,删租户一起走。
    await prisma.tenant.delete({ where: { id: t.id } });
  }
  await prisma.providerGame.deleteMany({ where: { provider: PROVIDER } });
  _clearVenueCacheForTest();
  _clearCatalogCacheForTest();
}

async function main() {
  await cleanup();

  const tenant = await prisma.tenant.create({
    data: {
      slug: SLUG, name: '自动建场馆行 E2E',
      // 旧五层继承链的一份真配置 —— ⑥ 的行为中性对照要靠它才有区分度:
      // 什么都没配的话「改前改后都落 100% 兜底」,那条断言会全绿而什么都没验。
      config: { gamePlane: {
        default: { xpBps: 1000, wagerBps: 5000, rebate: { mode: 'realtime', pricing: 'matrix', matrix: { '0': 30 } } },
        groups: { egame: { xpBps: 2000, wagerBps: 6000, rebate: { mode: 'realtime', pricing: 'matrix', matrix: { '0': 55 } } } },
      } },
    },
  });
  await prisma.providerGame.create({
    data: {
      provider: PROVIDER, externalCode: 'g1', code: GAME, name: 'E2E 自动建行样品',
      category: 'egame', vendorCode: VENDOR, vendorName: 'E2E 假厂牌',
    },
  });
  _clearCatalogCacheForTest();

  // ── ① 新厂商进目录 → 自动出一行 ─────────────────────────────────────────
  const KEY = autoVenueKey(VENDOR, 'egame');
  const r1 = await ensureAutoVenues(tenant.id);
  let rows = await listVenues(tenant.id);
  const auto = rows.find((v) => v.key === KEY);
  check('① 新厂商的每个一级各自动出一行(标「自动」· 默认启用)',
    !!auto && auto.autoManaged && auto.enabled && auto.rule === 'vendor' && auto.vendorKey === VENDOR,
    auto ? `${auto.key} / ${auto.name}` : `没建出 ${KEY};本轮 created=${r1.created} failed=${r1.failed}`);
  check('① 那款游戏真的归到了这一行上(不是建了行却匹配不上)',
    (await venueOfGame(tenant.id, GAME, 'provider'))?.key === KEY);
  // ⚠️ **这条 2026-09-08 方向反过来了**(PRD `platform-game-own-venue` D-3)。
  // 它原来钉的是「自研(伪厂商 inhouse)同样有 `vendor` 自动行」——那在本单之前是对的。
  // 现在平台自研游戏**每款一行**(`rule: 'game'`),伪厂商那几格**刻意不再建**:
  // 两种行同时存在的话,老行每轮又被建回来、删老行那段每轮又把它删掉,两段互相拆台。
  // 「每款一行」由 `scripts/e2e-platform-game-venues.ts` 逐条钉;这里钉**旧形态确实没了**,
  // 否则删掉 D-3 那段跳过逻辑,本文件照样全绿(而线上会天天建了又删)。
  check('① 伪厂商 inhouse **不再**有 vendor 自动行(D-3:平台游戏改成每款一行)',
    !rows.some((v) => v.rule === 'vendor' && v.vendorKey === 'inhouse'),
    rows.filter((v) => v.vendorKey === 'inhouse').map((v) => `${v.key}(${v.rule})`).join(', ') || '(一行都没有)');
  check('① 平台自研游戏改走单游戏行,而且真的建出来了',
    rows.some((v) => v.rule === 'game' && v.gameCode === 'dice')
    && rows.some((v) => v.rule === 'game' && v.gameCode === 'hk6'),
    rows.filter((v) => v.rule === 'game').map((v) => v.key).join(', ') || '(一行都没有)');

  // ── ② 幂等:再跑一次不重复建 ────────────────────────────────────────────
  const n1 = rows.length;
  const r2 = await ensureAutoVenues(tenant.id);
  rows = await listVenues(tenant.id);
  check('② 再同步一次不重复建', r2.created === 0 && rows.length === n1,
    `第二轮 created=${r2.created},行数 ${n1} → ${rows.length}`);

  // ── ③ 删自动行被拒,禁用允许 ────────────────────────────────────────────
  let rejected = '';
  try { await deleteVenue(tenant.id, KEY); } catch (e) { rejected = e instanceof Error ? e.message : String(e); }
  check('③ 删除自动行被拒,且说得出该怎么办', /禁用/.test(rejected), rejected || '竟然删成功了');
  await updateVenue(tenant.id, KEY, { enabled: false });
  check('③ 禁用允许', (await listVenues(tenant.id)).find((v) => v.key === KEY)?.enabled === false);

  // ── ④ 禁用之后再跑一轮全平台同步,那一行**一个字节都不许被动** ──────────
  // **真跑 `ensureAutoVenuesAllTenants`**,不是只跑本租户那一支。
  //
  // ⚠️ 断言比「它还是禁用的」更严,理由是证伪时发现的:把纯层的「已有行就跳过」
  // 拆掉之后这一条**照样绿** —— 库上的 `(tenantId, vendorKey, categoryKey)` 唯一约束
  // 会挡住重建,我方的 P2002 分支查到归属后 continue,于是观察不到任何差别。
  // 也就是说「禁用不复活」在 `vendor` 这一维上是**数据库结构性保证**的,
  // 纯层那一跳只是省一次撞约束(它自己由 `test/autoVenues.test.ts` ① 钉着)。
  // 这里真正还能出事、而且库拦不住的形态是:有人把 `create` 改成 `upsert`
  // 或在 P2002 分支里去 `update` 那一行 —— 那会把运营刚关掉的行重新打开。
  // 所以按**「那一行一个字节都没被动过」**来断言(`updatedAt` 是 `@updatedAt`,写就会跳)。
  const beforeSweep = await prisma.rebateVenue.findFirst({
    where: { tenantId: tenant.id, key: KEY }, select: { enabled: true, name: true, updatedAt: true },
  });
  const sweep = await ensureAutoVenuesAllTenants();
  rows = await listVenues(tenant.id);
  const after = rows.find((v) => v.key === KEY);
  const afterRow = await prisma.rebateVenue.findFirst({
    where: { tenantId: tenant.id, key: KEY }, select: { enabled: true, name: true, updatedAt: true },
  });
  check('④ **禁用之后再同步一次,它仍然是禁用的**(不是被重建成启用)',
    !!after && after.enabled === false && rows.length === n1,
    after ? `enabled=${after.enabled},行数 ${rows.length}(应 ${n1})` : '那一行没了');
  check('④ 同步没有去写那一行(没被 upsert / update 重新打开)',
    !!afterRow && !!beforeSweep && JSON.stringify(afterRow) === JSON.stringify(beforeSweep),
    `前 ${JSON.stringify(beforeSweep)} / 后 ${JSON.stringify(afterRow)}`);
  check('④ 全平台一轮跑完没有建行失败,也没有租户塌掉',
    sweep.failed === 0 && sweep.tenantErrors === 0 && sweep.categoryKeysEmpty === 0,
    `failed=${sweep.failed} tenantErrors=${sweep.tenantErrors} keysEmpty=${sweep.categoryKeysEmpty} ${sweep.firstError ?? ''}`);
  await updateVenue(tenant.id, KEY, { enabled: true });

  // ── ⑤ 根因修:自建一级分类 ──────────────────────────────────────────────
  // 造一条**没有标识**的自建分类(回填之前存量长的就是这个样子),把样品游戏改派过去。
  const custom = await prisma.gameCategory.create({
    data: { tenantId: tenant.id, label: 'E2E 自建一级', sortOrder: 999 },
  });
  await prisma.tenantGame.create({
    data: { tenantId: tenant.id, gameCode: GAME, categoryId: custom.id, allowed: true, published: true },
  });
  _clearCatalogCacheForTest();

  // 前置断言:确认这个夹具**真的**处在「没有标识」那一档,否则下面全是空转。
  const raw = await prisma.gameCategory.findUnique({ where: { id: custom.id }, select: { key: true } });
  if (raw?.key) {
    console.error('✗ 夹具不足:自建分类竟然已经有标识,「回填前 vs 回填后」这组对照失去区分度');
    process.exit(1);
  }
  const beforeFix = {
    venue: await venueOfGame(tenant.id, GAME, 'provider'),
    plane: await gamePlaneKeys(tenant.id, GAME, 'provider'),
  };
  const beforeMoney = money(tenant, beforeFix.plane);
  check('⑤ 回填前:自建分类下的游戏归不到任何场馆行(fail-closed)', beforeFix.venue === null,
    beforeFix.venue ? `竟然归到了 ${beforeFix.venue.key}` : '');

  const fill = await backfillCategoryKeys();
  _clearCatalogCacheForTest();
  const fixed = await prisma.gameCategory.findUnique({ where: { id: custom.id }, select: { key: true } });
  check('⑤ 回填给它补上了标识,且形态是合成标识(不会被当成内置分类)',
    fill.filled >= 1 && fill.stillEmpty === 0 && isSynthesizedCategoryKey(fixed?.key),
    `filled=${fill.filled} stillEmpty=${fill.stillEmpty} key=${fixed?.key}`);

  const r3 = await ensureAutoVenues(tenant.id);
  const nowVenue = await venueOfGame(tenant.id, GAME, 'provider');
  check('⑤ 回填 + 同步之后,自建一级下的游戏归到了自己那一行',
    !!nowVenue && nowVenue.categoryKey === fixed?.key && nowVenue.vendorKey === VENDOR,
    nowVenue ? nowVenue.key : `没归上;本轮 created=${r3.created} unassigned=${r3.unassigned}`);

  const again = await backfillCategoryKeys();
  check('⑤ 回填可重跑:第二次一个都不用补,也没有漏网的',
    again.filled === 0 && again.stillEmpty === 0, `filled=${again.filled} stillEmpty=${again.stillEmpty}`);

  // ── ⑥ 行为中性:补标识不许偷偷改价 ──────────────────────────────────────
  // 补标识之后 `group` 从 undefined 变成了 `t_xxx`,而没有人配过 `groups['t_xxx']`。
  //
  // ⚠️ **勘误(2026-09-08,战役 T13)**:这里原来量的是「旧五层的三个旋钮」
  // (`rebateSource` / `gameXpBps` / `gameWagerBps`)。后两个已随 T13 删除 ——
  // 经验改按有效投注系数算(T12)、打码贡献改按场馆取价(T09),旧链不再给它们供值。
  //
  // 换成**今天真的决定钱**的两个量,两个都仍然与 `group` 有关系、所以这组对照仍有意义:
  //  · `rebateSource` —— 旧链的返水档与分桶。它没退役,只是换了读者:
  //    `scripts/materialize-venues.ts` 按它取存量值,取错就是搬错价(PRD §3.8);
  //  · `xpForBet` —— 今天的经验换算(注额 × 有效投注系数)。
  //
  // ⚠️ **场馆归属故意不进这组对照**:补标识之后它**本来就要从「未归属」变成「归到自己那行」**,
  // 那正是 ⑤ 在验的事。把它塞进「逐位相同」里,这条用例会永远红,而红的理由与要验的东西相反。
  const afterPlane = await gamePlaneKeys(tenant.id, GAME, 'provider');
  const afterMoney = money(tenant, afterPlane);
  check('⑥ 补标识前后:返水档 / 分桶 / 经验换算**逐位相同**',
    JSON.stringify(beforeMoney) === JSON.stringify(afterMoney),
    `前 ${JSON.stringify(beforeMoney)} / 后 ${JSON.stringify(afterMoney)}`);
  check('⑥ 前置:这组对照真的有区分度(group 从空变成了合成标识)',
    beforeFix.plane.group === undefined && isSynthesizedCategoryKey(afterPlane.group),
    `前 group=${beforeFix.plane.group} 后 group=${afterPlane.group}`);

  // ── ⑦ 定时任务这一条链自己就能自愈 ──────────────────────────────────────
  // ⑤ 是**手工**先跑回填、再跑建行,证明的是两个函数各自对。
  // 但生产上没人会去手工跑 —— 靠的是同步任务里「先补标识、再建行」那个顺序。
  // 证伪时发现:把 `ensureAutoVenuesAllTenants` 里的回填拆掉,⑤ **照样全绿**
  // (它自己调了回填)。所以这里再造一个**全新的**自建分类,只跑那一条链,不手工补。
  const custom2 = await prisma.gameCategory.create({
    data: { tenantId: tenant.id, label: 'E2E 自建一级 · 自愈', sortOrder: 998 },
  });
  const GAME2 = `${PROVIDER}:g2`;
  await prisma.providerGame.create({
    data: {
      provider: PROVIDER, externalCode: 'g2', code: GAME2, name: 'E2E 自愈样品',
      category: 'live', vendorCode: VENDOR, vendorName: 'E2E 假厂牌',
    },
  });
  await prisma.tenantGame.create({
    data: { tenantId: tenant.id, gameCode: GAME2, categoryId: custom2.id, allowed: true, published: true },
  });
  _clearCatalogCacheForTest();
  const raw2 = await prisma.gameCategory.findUnique({ where: { id: custom2.id }, select: { key: true } });
  if (raw2?.key) {
    console.error('✗ 夹具不足:新建的自建分类竟然已经有标识,「只跑同步链」这组对照失去区分度');
    process.exit(1);
  }
  const sweep2 = await ensureAutoVenuesAllTenants();   // 只跑这条链,不手工回填
  const healed = await prisma.gameCategory.findUnique({ where: { id: custom2.id }, select: { key: true } });
  const venue2 = await venueOfGame(tenant.id, GAME2, 'provider');
  check('⑦ 只跑定时任务那条链,新建的自建分类自己补上标识并建出了行(不依赖人记得跑脚本)',
    isSynthesizedCategoryKey(healed?.key) && !!venue2 && venue2.categoryKey === healed?.key,
    `key=${healed?.key} venue=${venue2?.key ?? '无'} filled=${sweep2.categoryKeysFilled} created=${sweep2.created}`);

  console.log(failed ? '\n✗ 有失败项' : '\n✓ 全部通过');
}

main()
  .then(async () => { await cleanup(); process.exit(failed); })
  .catch(async (e) => {
    console.error(e);
    // 收尾挂在「跑完」上,不是「跑绿」上 —— 异常出口也要清,否则一次失败就把夹具永久留下。
    await cleanup().catch(() => {});
    process.exit(1);
  });
