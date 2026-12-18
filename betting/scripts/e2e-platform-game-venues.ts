// 平台自研游戏「一款一行场馆」· 服务层 E2E(betting_test 专用)。
// PRD `docs/prd/2026-09-08-platform-game-own-venue.md`。
//
// ── 这里验的,单测与源码守卫都证明不了 ────────────────────────────────────
// 纯层单测能证明「该建哪几行」「优先级插在哪一档」算得对;只有真跑一遍才能证明
// **跑完之后库里是对的**,尤其是那两件会掉钱、而且完全静默的事:
//
//   ① **`gameCode` 真的从库里读出来了**(PRD D-16)。`listVenues` 的 select 少这一格
//      不会报错、不会红:纯层永远收到 undefined → 单游戏行匹配不上任何游戏 →
//      平台那几款全部未归属(不返水 + 打码 0%),而后台那几行看起来建得好好的。
//      **所以这里直接断言那个字段有值**,不能只断言"归属对了" —— 归属对可能是
//      别的档兜住的(实测:第一版验证脚本硬编码一级类别,把自己的错看成了产品缺陷)。
//
//   ② **清孤儿键不许误伤**。判据必须是「这个键指向的行不存在」,不是「键长得像老行」。
//      写成后者的话,运营刚配完的费率会被当孤儿抹掉,零报错。这条用例特地在同一趟里
//      放一个**指向真实存在的行**的费率键,断言它一个字节没动。
//      两份排除名单(存的是**游戏码**、形状是数组)同理逐字节比对 —— 按场馆键去扫数组
//      会把整份名单删掉,而那只表现为"本该不返水的游戏开始返水"。
//
//   ③ **顺序:先建行、再删老行**。反过来的那一瞬间那几款游戏未归属。这里用
//      「老行没了 && 每款都有自己的行」这个**同时成立**的终态来钉它。
//
//   ④ **幂等**:连跑两次,第二次零新建、零删除、零配置变化。它挂在每天跑的目录同步上,
//      不幂等的形态是每天把运营刚改的费率打回老值,而且不报错。
//
//   ⑤ **名字是快照**:运营改了单游戏行的展示名,再同步一次名字还在(PRD D-11)。
//
//   ⑥ **PRD 3b**:运营手工建的「指定游戏」行能盖过自动的单游戏行;删掉手工行后自动行接管。
//
// 反复跑安全:自带专属租户(固定标识),开头与结尾各清一次。
import { prisma } from '../src/lib/prisma';
import {
  ensureAutoVenues, listVenues, createVenue, deleteVenue, updateVenue, venueOfGame,
  realignVenuesAfterCategoryChange, _clearVenueCacheForTest,
} from '../src/lib/venues';
import { attributeGame, lostGamesRowMembers } from '../src/lib/venueOverviewSpec';
import { venueGameKey } from '../src/lib/venueSpec';
import { autoGameVenueKey } from '../src/lib/autoVenueSpec';
import { GAME_META } from '../src/games/registry';
import { LOTTERY_CODES } from '../src/lib/lotteryCodes';
import { _clearCatalogCacheForTest } from '../src/lib/catalogCache';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();


let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

const SLUG = 'e2e-pgvenue';
/** 一个**指向真实存在的行**的费率键 —— ② 的对照组靠它才有区分度。 */
const KEEP_KEY = 'e2e_keep_row';
/** 一个**真实存在的厂商自动行**的 key —— 它以 `v:` 开头,所以"按前缀猜孤儿"会误伤它。 */
const VENDOR_KEY = 'v:E2EPG:egame';

/** 开头与结尾各跑一次。**挂在「跑完」上而不是「跑绿」上** —— 挂在绿上的话,
 *  一次失败就把夹具永久留下,而下一轮的红出现在别人身上。 */
async function cleanup() {
  for (const slug of [SLUG, `${SLUG}-partial`, `${SLUG}-2`]) {
    const t = await prisma.tenant.findUnique({ where: { slug }, select: { id: true } });
    if (t) await prisma.tenant.delete({ where: { id: t.id } });   // 场馆行挂 Cascade
  }
  _clearVenueCacheForTest();
  _clearCatalogCacheForTest();
}

/** 平台游戏的全集(自研注册表 + 彩票),与服务层用的是同一份来源。 */
const PLATFORM_CODES = [...GAME_META.map((g) => g.code), ...LOTTERY_CODES].map(venueGameKey);

/** 「彩票」那个内置一级分类的 id —— ⑩ 要把 plinko 真的改过去(不是改行,是改游戏的分类)。 */
let LOTTERY_CAT_ID: string | null = null;

async function main() {
  await cleanup();
  LOTTERY_CAT_ID = (await prisma.gameCategory.findFirst({
    where: { key: 'lottery', tenantId: null }, select: { id: true },
  }))?.id ?? null;

  // 老世界:一个 `v:inhouse:*` 行 + 它身上的四块费率,外加一个指向别的真实行的键。
  const tenant = await prisma.tenant.create({
    data: {
      slug: SLUG, name: '平台游戏场馆 E2E',
      config: {
        rebate: {
          // ⚠️ `VENDOR_KEY` 是**长得像老行、但指向一个真实存在的厂商行**的键(证伪时补的)。
          // 少了它,「清掉指向不存在的行」与「清掉所有 v: 开头的键」两种实现算出来一模一样 ——
          // 而后者会在生产上把每个租户二十几个厂商行的费率一起抹掉,零报错。
          matrix: { 'v:inhouse:inhouse': { '0': 50 }, [KEEP_KEY]: { '0': 77 }, [VENDOR_KEY]: { '0': 66 } },
          tiers: { 'v:inhouse:inhouse': [{ minCents: 0, bps: 50 }] },
          settleMode: { 'v:inhouse:inhouse': 'realtime', [KEEP_KEY]: 'realtime' },
          // 排除名单存的是**游戏码**,不是场馆 key —— 清孤儿键绝不许碰它(D-15)。
          excluded: ['dice', 'v:inhouse:inhouse'],
        },
        wager: { byVenue: { 'v:inhouse:inhouse': 5000, [KEEP_KEY]: 8000, [VENDOR_KEY]: 6000 }, excluded: ['limbo'] },
      },
    },
    select: { id: true },
  });
  const tid = tenant.id;

  // `KEEP_KEY` 指向的那一行要真实存在,否则它自己就是孤儿、被清掉是**正确行为**,
  // 这条对照组就成了空断言(前置断言的意义:夹具得真的能产出区分度)。
  // ⚠️ 这一行**必须收一款 ③⑥ 用不到的游戏**(证伪时撞到的):它是手工 `games` 行、
  // 优先级最高,收了 `dice` 的话 ③ 的「骰子归到自己那一行」会落到它身上,
  // ⑥ 再建一个收 dice 的手工行还会撞唯一约束 —— 夹具自己把两条用例挤掉了。
  await createVenue(tid, {
    key: KEEP_KEY, name: 'E2E 保留行', rule: 'games', gameCodes: ['plinko'],
  }).catch(() => { /* 一级类别解析不出时下面的前置断言会报出来 */ });
  const seeded = (await listVenues(tid)).some((v) => v.key === KEEP_KEY);
  check('前置:对照用的手工行真的建出来了(否则 ② 是空断言)', seeded);
  // ⑩ 要把 plinko 的一级真的改到彩票 —— 分类表里没有这一行的话,那一段会变成空断言
  // (改了个 null 上去,什么也没发生,而断言可能因为别的原因绿)。
  check('前置:内置「彩票」分类存在(否则 ⑩ 改不了分类,是空断言)', !!LOTTERY_CAT_ID);

  // 一个**活着的**厂商自动行(生产上每个租户有二十几个)。它的费率键必须活下来。
  await prisma.rebateVenue.create({
    data: {
      tenantId: tid, key: VENDOR_KEY, name: '🎰 电子 × E2E 假厂牌',
      categoryKey: 'egame', rule: 'vendor', vendorKey: 'E2EPG',
      sortOrder: 5, enabled: true, autoManaged: true,
    },
  });

  // 老行:直接落库(生产上它是上一版目录同步建的)。
  await prisma.rebateVenue.create({
    data: {
      tenantId: tid, key: 'v:inhouse:inhouse', name: '⚡ 原创 × 平台',
      categoryKey: 'inhouse', rule: 'vendor', vendorKey: 'inhouse',
      sortOrder: 10, enabled: true, autoManaged: true,
    },
  });
  _clearVenueCacheForTest();

  // ── 第一轮同步 ───────────────────────────────────────────────────────────
  const r1 = await ensureAutoVenues(tid);
  _clearVenueCacheForTest();
  const rows1 = await listVenues(tid);
  const gameRows = rows1.filter((v) => v.rule === 'game');

  check('① 每款平台游戏各一行,六合彩各玩法只算一款',
    gameRows.length === PLATFORM_CODES.length,
    `建出 ${gameRows.length} 行,平台游戏 ${PLATFORM_CODES.length} 款:${gameRows.map((v) => v.key).join(',')}`);

  // **直接断言 `gameCode` 读出来了**(D-16):少这一格不会报错,只会让归属全部落空。
  const missingCode = gameRows.filter((v) => !v.gameCode);
  check('① `gameCode` 真的从库里读出来了(少这一格 → 全部未归属,而且完全静默)',
    missingCode.length === 0, `${missingCode.length} 行的 gameCode 是空的`);

  check('① key 是 `g:<归并后的游戏码>`',
    gameRows.every((v) => v.key === autoGameVenueKey(v.gameCode!)),
    gameRows.map((v) => `${v.key}=${v.gameCode}`).join(' '));

  // ③ 顺序:老行没了 **且** 每款都有落脚点 —— 两件事同时成立才说明没有出现过空窗。
  const legacyGone = !rows1.some((v) => v.rule === 'vendor' && v.vendorKey === 'inhouse');
  const allCovered = PLATFORM_CODES.every((c) => gameRows.some((v) => venueGameKey(v.gameCode!) === c));
  check('③ 老 `v:inhouse:*` 行删掉了,且每款平台游戏都有自己的行(先建后删)',
    legacyGone && allCovered, `老行没了=${legacyGone} 每款都有行=${allCovered}`);

  // 归属真的落在新行上(用真实的一级类别,不硬编码)。
  const dice = gameRows.find((v) => v.gameCode === 'dice');
  const at = dice ? attributeGame(rows1, { gameCode: 'dice', categoryKey: dice.categoryKey }) : null;
  check('③ 骰子归到它自己那一行', at?.venue?.key === 'g:dice', `→ ${at?.venue?.key ?? at?.unassignedReason}`);

  // ② 清孤儿键:老行那几个没了,指向真实行的那个一个字节没动。
  const cfg1 = ((await prisma.tenant.findUniqueOrThrow({ where: { id: tid }, select: { config: true } }))
    .config ?? {}) as Record<string, Record<string, Record<string, unknown>>>;
  const orphanLeft = ['matrix', 'tiers', 'settleMode'].filter((b) => cfg1.rebate?.[b]?.['v:inhouse:inhouse'] !== undefined)
    .concat(cfg1.wager?.byVenue?.['v:inhouse:inhouse'] !== undefined ? ['byVenue'] : []);
  check('② 四块里的孤儿键都清掉了', orphanLeft.length === 0, `还剩:${orphanLeft.join(',')}`);
  check('② 清孤儿键时**指向真实行的键一个都没动**(判据是"行不存在",不是"键长得像老行")',
    cfg1.rebate?.matrix?.[KEEP_KEY] !== undefined
    && cfg1.rebate?.settleMode?.[KEEP_KEY] !== undefined
    && cfg1.wager?.byVenue?.[KEEP_KEY] !== undefined
    // **这一条才是有区分度的那半**:它以 `v:` 开头但行还在,按前缀猜会误伤它。
    && cfg1.rebate?.matrix?.[VENDOR_KEY] !== undefined
    && cfg1.wager?.byVenue?.[VENDOR_KEY] !== undefined,
    `手工行 matrix=${JSON.stringify(cfg1.rebate?.matrix?.[KEEP_KEY])} · 厂商行 matrix=${JSON.stringify(cfg1.rebate?.matrix?.[VENDOR_KEY])} wager=${JSON.stringify(cfg1.wager?.byVenue?.[VENDOR_KEY])}`);
  check('② 两份排除名单逐字节未变(它们存的是游戏码,不是场馆 key)',
    JSON.stringify(cfg1.rebate?.excluded) === JSON.stringify(['dice', 'v:inhouse:inhouse'])
    && JSON.stringify(cfg1.wager?.excluded) === JSON.stringify(['limbo']),
    `rebate=${JSON.stringify(cfg1.rebate?.excluded)} wager=${JSON.stringify(cfg1.wager?.excluded)}`);

  // ── ④ 幂等:再跑一次,零变化 ─────────────────────────────────────────────
  const cfgBefore = JSON.stringify(cfg1);
  const r2 = await ensureAutoVenues(tid);
  _clearVenueCacheForTest();
  const cfg2 = JSON.stringify(((await prisma.tenant.findUniqueOrThrow({ where: { id: tid }, select: { config: true } })).config ?? {}));
  check('④ 第二轮零新建、零删除、零清理',
    r2.gameVenuesCreated === 0 && r2.legacyRemoved === 0 && r2.orphanKeysCleared === 0 && r2.failed === 0,
    JSON.stringify(r2));
  check('④ 第二轮之后配置逐字节未变(不幂等的形态是每天把运营改的费率打回老值)',
    cfg1 !== undefined && cfgBefore === cfg2);
  check('④ 行数也没变', (await listVenues(tid)).filter((v) => v.rule === 'game').length === gameRows.length);

  // ── ⑤ 名字是建行那一刻的快照 ────────────────────────────────────────────
  await updateVenue(tid, 'g:dice', { name: '运营改过的名字' });
  await ensureAutoVenues(tid);
  _clearVenueCacheForTest();
  const renamed = (await listVenues(tid)).find((v) => v.key === 'g:dice');
  check('⑤ 运营改的名字不会被下一轮同步抹掉(PRD D-11)',
    renamed?.name === '运营改过的名字', `现在叫「${renamed?.name}」`);

  // ── ⑥ PRD 3b:手工「指定游戏」行盖过自动行,删掉后自动行接管 ────────────────
  const diceRow = (await listVenues(tid)).find((v) => v.key === 'g:dice')!;
  await createVenue(tid, {
    key: 'e2e_manual_dice', name: '手工挑的骰子', rule: 'games', gameCodes: ['dice'],
  });
  _clearVenueCacheForTest();
  const rowsM = await listVenues(tid);
  const atM = attributeGame(rowsM, { gameCode: 'dice', categoryKey: diceRow.categoryKey });
  check('⑥ 运营手工建的「指定游戏」行盖过自动的单游戏行(PRD 3b)',
    atM.venue?.key === 'e2e_manual_dice', `→ ${atM.venue?.key}`);
  check('⑥ 两行是**并存**的,自动行没被顶掉(顶掉的话删手工行之后就没人接了)',
    rowsM.some((v) => v.key === 'g:dice'));

  await deleteVenue(tid, 'e2e_manual_dice');
  _clearVenueCacheForTest();
  const rowsD = await listVenues(tid);
  const atD = attributeGame(rowsD, { gameCode: 'dice', categoryKey: diceRow.categoryKey });
  check('⑥ 删掉手工行之后,自动的单游戏行接管', atD.venue?.key === 'g:dice', `→ ${atD.venue?.key}`);

  // ── 禁用语义:关掉单游戏行 = 那款未归属(老行已删,不会被接住)────────────────
  await updateVenue(tid, 'g:dice', { enabled: false });
  _clearVenueCacheForTest();
  const rowsOff = await listVenues(tid);
  const atOff = attributeGame(rowsOff, { gameCode: 'dice', categoryKey: diceRow.categoryKey });
  check('禁用单游戏行 = 那款游戏未归属(老行已删,所以「禁用 = 停发」这条语义成立)',
    atOff.venue === null && atOff.unassignedReason === 'venue_disabled',
    `venue=${atOff.venue?.key ?? 'null'} reason=${atOff.unassignedReason}`);

  // ── ⑨ **别人删的行**留下的孤儿键也要清(2026-09-08 PO 实机撞到,当天第二次补)──
  //
  // 第一版清理收的是「本轮我自己删掉的那几个 key」,比 PRD 的判据(「指向的行不存在」)窄。
  // 于是手工行、修数据脚本、并发删掉的行留下的键**没人清**,一直攒着 ——
  // 而返水规则页的「能不能切阶梯」拦截清单正是从 `settleMode` 的键读出来的:
  // 运营点「按打码阶梯」,弹窗列出一个页面上根本不存在的场馆编号,那个模式从此切不过去。
  const stray = 'e2e_stray_row';
  await prisma.tenant.update({
    where: { id: tid },
    data: { config: { ...(await prisma.tenant.findUniqueOrThrow({ where: { id: tid }, select: { config: true } })).config as object,
      rebate: { ...(((await prisma.tenant.findUniqueOrThrow({ where: { id: tid }, select: { config: true } })).config as Record<string, Record<string, unknown>>).rebate),
        settleMode: { ...((((await prisma.tenant.findUniqueOrThrow({ where: { id: tid }, select: { config: true } })).config as Record<string, Record<string, Record<string, unknown>>>).rebate?.settleMode) ?? {}), [stray]: 'realtime' } } } },
  });
  const rStray = await ensureAutoVenues(tid);
  const cfgS = ((await prisma.tenant.findUniqueOrThrow({ where: { id: tid }, select: { config: true } }))
    .config ?? {}) as Record<string, Record<string, Record<string, unknown>>>;
  check('⑨ **不是本轮删的**孤儿键照样清掉(判据是「指向的行不存在」)',
    cfgS.rebate?.settleMode?.[stray] === undefined && rStray.orphanKeysCleared > 0,
    `cleared=${rStray.orphanKeysCleared} 残留=${JSON.stringify(cfgS.rebate?.settleMode?.[stray])}`);
  check('⑨ 清的时候没误伤活着的行(那一趟一个真实存在的键都不许少)',
    cfgS.rebate?.settleMode?.[KEEP_KEY] !== undefined && cfgS.rebate?.matrix?.[VENDOR_KEY] !== undefined,
    `KEEP=${JSON.stringify(cfgS.rebate?.settleMode?.[KEEP_KEY])} VENDOR=${JSON.stringify(cfgS.rebate?.matrix?.[VENDOR_KEY])}`);
  const rStray2 = await ensureAutoVenues(tid);
  check('⑨ 稳态零写入(没有孤儿时不进写事务)', rStray2.orphanKeysCleared === 0);

  // ── ⑧ 运营改了游戏分类之后,行的一级类别要跟着走(2026-09-08 实撞补的)────────
  //
  // 这一条 PRD 里没有,是本机库上撞出来的:`plinko` 被改到「彩票」分类,而 `g:plinko`
  // 行上记的还是建行那天的「原创」→ 一级对不上 → 那一行**永久收不到它**,
  // 静默不返水。占位判据只看游戏码,所以下一轮同步既不建新行也不更新老行,死在那里。
  // 厂商行没这个毛病(唯一键带着一级类别,改分类会建出新行、会自愈)。
  const before = (await listVenues(tid)).find((v) => v.gameCode === 'coinflip')!;
  await prisma.rebateVenue.update({ where: { id: before.id }, data: { categoryKey: 'live' } });  // 模拟"行上的一级过期了"
  _clearVenueCacheForTest();
  const rStale = await ensureAutoVenues(tid);
  _clearVenueCacheForTest();
  const after = (await listVenues(tid)).find((v) => v.gameCode === 'coinflip')!;
  check('⑧ 行上的一级类别过期时,同步会把它对回去',
    after.categoryKey === before.categoryKey && rStale.gameVenuesRecategorized === 1,
    `${before.categoryKey} →(人为改成 live)→ ${after.categoryKey},recat=${rStale.gameVenuesRecategorized}`);
  const atStale = attributeGame(await listVenues(tid), { gameCode: 'coinflip', categoryKey: before.categoryKey });
  check('⑧ 对回去之后那款游戏重新归得上(不对的话它永久未归属,静默不返水)',
    atStale.venue?.key === 'g:coinflip', `→ ${atStale.venue?.key ?? atStale.unassignedReason}`);
  // 幂等:再跑一次不该再改。
  const rStale2 = await ensureAutoVenues(tid);
  check('⑧ 对回去是收敛的(第二轮不再改)', rStale2.gameVenuesRecategorized === 0, `recat=${rStale2.gameVenuesRecategorized}`);

  // ── ⑩ **运营改完分类立刻对齐**(战役 T06,2026-09-09)────────────────────────
  //
  // ⑧ 验的是「同步会把过期的一级对回去」,而那段修复的**唯一触发点**曾经是聚合商目录
  // 同步(24 小时一次,未配 EliteHubz 的实例根本不跑)—— 运营在后台点「改分类」
  // 不会触发它。窗口期内那一款**永久未归属**:不返水、打码 0%、经验也不涨,全程静默。
  // 这一段跑的就是 PO 那个真实受害者的情形:把 `plinko` 改到「彩票」,然后立刻查归属。
  //
  // 这里调的是**服务层那个函数**(两条 HTTP 路由都调它);「两条路都接上了没有」
  // 由 `test/venueRealign.test.ts` 按落点各钉一条。
  const plinkoRow = (await listVenues(tid)).find((v) => v.gameCode === 'plinko')!;
  await prisma.tenantGame.upsert({
    where: { tenantId_gameCode: { tenantId: tid, gameCode: 'plinko' } },
    create: { tenantId: tid, gameCode: 'plinko', categoryId: LOTTERY_CAT_ID! },
    update: { categoryId: LOTTERY_CAT_ID! },
  });
  _clearVenueCacheForTest();
  // **先证明初始状态显得出差异**(纪律 ②⁶):不先看这一眼的话,把对齐整段拆掉
  // 也可能因为别的行接住了而"看起来对",断言等于没验。
  const atMoved = await venueOfGame(tid, 'plinko', 'inhouse');
  check('⑩ 前置:改完分类、还没对齐时,那一款确实归不上(否则下面的断言没有区分度)',
    atMoved?.key !== 'g:plinko',
    `→ ${atMoved?.key ?? '未归属'}`);

  const rNow = await realignVenuesAfterCategoryChange({ tenantId: tid }, ['plinko']);
  // **不手动清缓存** —— 对齐完必须自己 bump,否则库里对上了、页面还端着旧归属,
  // 而那正是运营点完「改分类」立刻会去看的那一页。少了 bump 这条会红。
  const atFixed = await venueOfGame(tid, 'plinko', 'inhouse');
  check('⑩ 改完分类立刻对齐 —— 那一款当场归得上(不用等 24 小时后的目录同步)',
    rNow.realigned === 1 && rNow.failed === 0 && atFixed?.key === 'g:plinko',
    `${JSON.stringify(rNow)} → ${atFixed?.key ?? '未归属'}`);
  const fixedRow = (await listVenues(tid)).find((v) => v.gameCode === 'plinko')!;
  check('⑩ 行上的一级真的换成了新分类(不是靠别的行接住看起来对)',
    fixedRow.categoryKey !== plinkoRow.categoryKey,
    `${plinkoRow.categoryKey} → ${fixedRow.categoryKey}`);
  const rNow2 = await realignVenuesAfterCategoryChange({ tenantId: tid }, ['plinko']);
  check('⑩ 收敛:再触发一次零写入', rNow2.realigned === 0 && rNow2.failed === 0, JSON.stringify(rNow2));

  // ⑩′ **手工行掉出的成员要看得见**(PO 拍板①:不自动改手工行的一级,改成标出来)。
  // `KEEP_KEY` 那一行的名单里正是 `plinko` —— 它刚被改到彩票,于是悄悄掉出这一行,
  // **被单游戏行接住、按另一个价继续发钱**,而「归属场馆」那一列还是绿的。
  const rowsLost = await listVenues(tid);
  const lost = lostGamesRowMembers(rowsLost, new Map([['plinko', {
    categoryKey: fixedRow.categoryKey, venueKey: atFixed?.key ?? null,
  }]]));
  check('⑩′ 掉出手工名单的那一款被标了出来,并说得出它此刻按哪一行计价',
    lost.get(KEEP_KEY)?.[0]?.code === 'plinko'
    && lost.get(KEEP_KEY)?.[0]?.nowVenueKey === 'g:plinko',
    JSON.stringify([...lost]));

  // ⑩″ **平台侧那一改要跑所有租户**:平台指派对每个没自己覆盖的租户都生效,
  // 只跑"当前操作员的租户"的话这条路一行都对不齐(平台操作员根本没有租户)。
  const t3 = await prisma.tenant.create({
    data: { slug: `${SLUG}-2`, name: '平台游戏场馆 E2E · 第二个租户' },
    select: { id: true },
  });
  await prisma.rebateVenue.create({
    data: {
      tenantId: t3.id, key: 'g:plinko', name: 'Plinko', categoryKey: 'live',   // 人为过期
      rule: 'game', gameCode: 'plinko', sortOrder: 10, enabled: true, autoManaged: true,
    },
  });
  _clearVenueCacheForTest();
  const rAll = await realignVenuesAfterCategoryChange({ platform: true }, ['plinko']);
  const t3Row = (await listVenues(t3.id)).find((v) => v.gameCode === 'plinko')!;
  check('⑩″ 平台侧改分类会跑到别的租户身上(它的行也被对回去了)',
    rAll.tenants >= 2 && t3Row.categoryKey === 'inhouse' && rAll.failed === 0,
    `tenants=${rAll.tenants} realigned=${rAll.realigned} t3=${t3Row.categoryKey}`);

  // ── ⑦ 部分失败时不留半截状态(证伪时发现 ③ 是空断言,补的)──────────────────
  //
  // ③ 只钉了"终态两件事同时成立",而在夹具里建行从来不会失败 —— 于是
  // 「删老行之前逐款确认落脚点」那道检查**拆掉也全绿**(纪律 ②⁶:走到了那一行,
  // 但初始状态显不出差异)。这一段专门造一次建行失败:
  // 先用一行别的规则占住 `g:dice` 这个 key,单游戏行就建不出来 ——
  // 那时**老行必须留着**,否则骰子在老行被删的同一秒变成未归属(不返水,静默)。
  const t2 = await prisma.tenant.create({
    data: { slug: `${SLUG}-partial`, name: '平台游戏场馆 E2E · 部分失败' },
    select: { id: true },
  });
  await prisma.rebateVenue.create({
    data: {
      tenantId: t2.id, key: 'g:dice', name: '占住这个 key 的行',
      categoryKey: 'egame', rule: 'vendor', vendorKey: 'squatter',
      sortOrder: 1, enabled: true, autoManaged: false,
    },
  });
  await prisma.rebateVenue.create({
    data: {
      tenantId: t2.id, key: 'v:inhouse:inhouse', name: '⚡ 原创 × 平台',
      categoryKey: 'inhouse', rule: 'vendor', vendorKey: 'inhouse',
      sortOrder: 10, enabled: true, autoManaged: true,
    },
  });
  _clearVenueCacheForTest();
  const rp = await ensureAutoVenues(t2.id);
  _clearVenueCacheForTest();
  const rowsP = await listVenues(t2.id);
  check('⑦ 建行失败要报出来(不许静默吞掉)', rp.failed > 0, JSON.stringify(rp));
  check('⑦ 那一款建不出行时,**老行留着不删** —— 否则它在那一秒变成未归属(不返水,静默)',
    rowsP.some((v) => v.key === 'v:inhouse:inhouse'),
    `老行还在=${rowsP.some((v) => v.key === 'v:inhouse:inhouse')}`);
  // 归属仍然有落脚点:骰子回落到老的 `v:inhouse:inhouse`。
  // ⚠️ **`vendorKey` 必须传**(证伪时撞到的,今天第三次同形):`vendor` 行的匹配要比厂商键,
  // 不传的话匹配不上,断言会红在一个完全正确的实现上。真实路径里 `gameVenueFacts`
  // 会把它填成伪厂商 `inhouse` —— 夹具少填一格,验的就不是同一件事。
  const atP = attributeGame(rowsP, { gameCode: 'dice', categoryKey: 'inhouse', vendorKey: 'inhouse' });
  check('⑦ 半截状态下骰子仍归得上(没有出现"谁都不收"的空窗)',
    atP.venue !== null, `→ ${atP.venue?.key ?? atP.unassignedReason}`);

  console.log(`\n第一轮:${JSON.stringify(r1)}`);
}

main()
  .catch((e) => { console.error(e); failed = 1; })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
    process.exit(failed);
  });
