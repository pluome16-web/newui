// 存量费率**物化对照** · 服务层 E2E(betting_test 专用)。
// PRD `docs/prd/2026-09-07-rebate-venue-split.md` §3.8 / §4;战役 T06。
//
// ── 这里验的,单测与源码守卫都证明不了 ────────────────────────────────────
// 纯层单测能证明「签名一样就是一样」「转换表挑得对」;守卫能证明脚本进了聚合器。
// 只有真跑一遍才能证明**跑完之后库里是对的、而且玩家拿到的钱一分没变**:
//   ① **对照报告在一份有区分度的存量配置上差异为零** —— 默认层 / 一级 / 厂商 /
//      自建二级 / 逐游戏五层同时有值,五种定价各自落到不同的场馆行;
//   ② **报告不是恒真的** —— 物化完把网格里的一格改坏,同一份报告必须当场报出差异。
//      这一条最承重:差异为零是本单唯一的交付判据,而「永远为零」与「真的相同」
//      在报告上长得一模一样;
//   ③ **真跑一笔计提**:物化后按新读侧计提出来的返水,与**旧五层模型**算出来的
//      逐位同额,且分桶落在场馆 key 上。报告说等价是一回事,钱真的一样是另一回事;
//   ④ **空租户零回归**:从来没配过返水的租户物化后,下注**一行计提都不建**
//      (与今天逐位相同)。写「显式 0」的话这里会当场红 —— 那正是本脚本不写 0 的理由;
//   ⑤ **可重跑**:第二次是空操作(配置无改动、场馆行不重复建);
//   ⑦ **打码贡献真的搬过去了**(T11):在一个**真有非满额打码配置**的租户上验 ——
//      现成那几个夹具租户一层打码都没配,在它们身上「差异为零」是**恒真的**,
//      与要验的东西完全无关(纪律 ②⁶:走到那一行 ≠ 这个初始状态能显出差异);
//   ⑥ **日封顶真的搬过去了**:`rebate.dailyCapByLevel` 逐等级等于 `vip.tiers` 原值。
//      `dailyCapCentsFor` 刻意不回退到租户自己的 `vip.tiers`,所以这一条不会被兜底糊过去。
//
// 反复跑安全:自带两个专属租户与专属假供应商(固定标识),开头与结尾各清一次。
import { prisma } from '../src/lib/prisma';
import { listVenues, _clearVenueCacheForTest } from '../src/lib/venues';
import { _clearCatalogCacheForTest } from '../src/lib/catalogCache';
import { accrueRealtimeRebate } from '../src/lib/rebateAccrual';
import { rebateSource, wagerScopeSnapshot } from '../src/lib/gamePlane';
import { resolveWagerBpsV2 } from '../src/lib/wagerVenueSpec';
import { gamePlaneKeys } from '../src/lib/gameCategories';
import { rebateRateBps, computeRebate, rebateDateKey } from '../src/lib/rebate';
import { rebateBlockOf, dailyCapCentsFor } from '../src/lib/rebateVenueSpec';
import { wagerBlockOf, venueWagerBps, isWagerExcluded, WAGER_FULL_BPS } from '../src/lib/wagerVenueSpec';
import { getVipTiers } from '../src/lib/vipConfig';
import { updateTenantConfig, tenantTzOffsetMin } from '../src/lib/tenant';
import { materializeTenant } from './materialize-venues';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();


let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

const SLUG = 'e2e-matz';          // 配过五层返水的租户
const SLUG_EMPTY = 'e2e-matz0';   // 从来没配过返水的租户(PRD §4「空租户零回归」)
const SLUG_X = 'e2e-matzx';       // 存着**做不到逐位等价**的配置 —— 用来证明报告不是恒为零的
const SLUG_W = 'e2e-matzw';       // **真有非满额打码配置**的租户(战役 T11)—— 见 ⑦ 那一段的理由
const PROVIDER = 'e2e-matz';
const VENDOR_A = 'MATZA';
const VENDOR_B = 'MATZB';
const G = (n: string) => `${PROVIDER}:${n}`;

/** 十档矩阵:按倍数生成,方便造「等比降价」。 */
const mx = (base: number) => Object.fromEntries([...Array(10)].map((_, i) => [String(i), base * (i + 1)]));

async function cleanup() {
  for (const slug of [SLUG, SLUG_EMPTY, SLUG_X, SLUG_W]) {
    const t = await prisma.tenant.findUnique({ where: { slug }, select: { id: true } });
    if (t) await prisma.tenant.delete({ where: { id: t.id } });
  }
  await prisma.gameCategory.deleteMany({ where: { label: { startsWith: '物化E2E自建一级' } } });
  await prisma.gameSubCategoryMember.deleteMany({ where: { gameCode: { startsWith: `${PROVIDER}:` } } });
  await prisma.providerGame.deleteMany({ where: { provider: PROVIDER } });
  _clearVenueCacheForTest();
  _clearCatalogCacheForTest();
}

async function main() {
  await cleanup();

  // ── 夹具:6 款假游戏,两个厂商 × 两个一级 ────────────────────────────────
  for (const [code, category, vendor] of [
    ['s1', 'egame', VENDOR_A], ['s2', 'egame', VENDOR_A], ['s3', 'egame', VENDOR_A],
    ['s4', 'egame', VENDOR_A], ['s5', 'egame', VENDOR_B], ['l1', 'live', VENDOR_A],
  ] as const) {
    await prisma.providerGame.create({
      data: {
        provider: PROVIDER, externalCode: code, code: G(code), name: `物化 E2E ${code}`,
        category, vendorCode: vendor, vendorName: `假厂牌 ${vendor}`,
      },
    });
  }
  _clearCatalogCacheForTest();

  const egame = await prisma.gameCategory.findFirstOrThrow({ where: { key: 'egame' } });
  // **自建二级建在平台侧**(tenantId null):租户私有的二级也一样,这里取平台侧是因为
  // 夹具租户是后建的,而成员表的唯一键是 (tenantId, gameCode)。
  const sub = await prisma.gameSubCategory.create({
    data: { parentCategoryId: egame.id, tenantId: null, label: `物化E2E二级${Date.now()}` },
  });
  await prisma.gameSubCategoryMember.create({ data: { subCategoryId: sub.id, gameCode: G('s3'), tenantId: null } });

  // ── 五层同时有值的存量配置 —— 少一层这份夹具就没有区分度 ──────────────────
  const DEFAULT_MX = mx(10);   // 0.10% / 0.20% / …
  const tenant = await prisma.tenant.create({
    data: {
      slug: SLUG, name: '物化对照 E2E',
      config: {
        vip: {
          enabled: true,
          // 自定义日返上限:与平台默认表**不同**,否则「有没有真的搬过去」验不出来
          //(`dailyCapCentsFor` 没配时回退平台默认表,同数的话两边恒等)。
          tiers: getVipTiers(null).map((t, i) => ({
            name: t.name, xpThresholdCents: Number(t.xpThresholdCents),
            levelUpCents: Number(t.levelUpCents), weeklyCents: Number(t.weeklyCents),
            monthlyCents: Number(t.monthlyCents), birthdayCents: Number(t.birthdayCents),
            weeklyXpThresholdCents: 0, monthlyXpThresholdCents: 0,
            dailyRebateCapCents: 777_00 + i,
          })),
        },
        gamePlane: {
          default: { rebate: { mode: 'daily', pricing: 'matrix', matrix: DEFAULT_MX } },
          groups: { live: { rebate: { mode: 'realtime', pricing: 'matrix', matrix: mx(50) } } },
          vendors: { [VENDOR_B]: { rebate: { mode: 'daily', pricing: 'matrix', matrix: mx(80) } } },
          subcats: { [sub.id]: { rebate: { mode: 'daily', pricing: 'matrix', matrix: mx(120) } } },
          games: {
            // 非等比(只动一格)→ 必须升成 games 场馆行
            [G('s1')]: { rebate: { mode: 'daily', pricing: 'matrix', matrix: { ...DEFAULT_MX, '3': 7 } } },
            // 各等级全 0 → 转成有效投注系数 0(这款游戏整个不算流水)。
            // **刻意不用「整表打五折」** —— 实测那种最普通的等比在 667 分的注上就差一分
            //(两次向下取整),`classifyOverride` 会把它退回 games 行,验不到系数这条分支。
            [G('s2')]: { rebate: { mode: 'daily', pricing: 'matrix', matrix: mx(0) } },
          },
        },
      },
    },
  });
  const empty = await prisma.tenant.create({ data: { slug: SLUG_EMPTY, name: '空租户 E2E', config: {} } });

  const levels = [...Array(10)].map((_, i) => i);

  // ── ① 有区分度的存量配置上,对照差异为零 ────────────────────────────────
  const t1 = await prisma.tenant.findUniqueOrThrow({ where: { id: tenant.id }, select: { id: true, slug: true, config: true } });
  const rep = await materializeTenant(t1, { apply: true });
  _clearVenueCacheForTest();
  const capDiff = rep.capRows.filter((c) => !c.same).length;
  check('① 五层存量配置物化后,逐款逐等级返水差异为零',
    rep.rebateDiff.length === 0 && rep.errors.length === 0,
    `覆盖 ${rep.games} 款 · 差异 ${rep.rebateDiff.length} · 错误 ${rep.errors.join('|') || '无'}`);
  // 「全量」的下界从**另一个来源**数(直接数目录表),不用 `catalogMeta` ——
  // 与被验对象同源的话错误会对称抵消、断言恒真(纪律:守卫与被验对象共用一套取数 = 证明不了任何事)。
  // 三方目录 + 自研至少一款 ⇒ 报告覆盖数必须**严格大于**三方那部分。
  //
  // ⚠️ 本行原文是 `rep.games > 100`(2026-09-07 落地)。那个 100 是**开发机上攒出来的目录规模**:
  // 本机 `betting_test` 里有上百款(历次目录同步留下的),而 **CI 的库每轮新建**,种子只建 12 款三方
  // + 几款自研,加上本夹具那 6 款一共 23 款 —— 于是这条断言**在 CI 上永远不可能成立**,
  // 而它自 2026-09-07 落地起从没在 CI 上跑过(最后一次 CI 全绿的部署是 09-01)。
  // 2026-09-10 复现时它是继 e2e-rewards / e2e-category-override 之后的第三个红点。
  const providerCatalogN = await prisma.providerGame.count();
  check('① 报告覆盖的是目录全量,不是只有配过费率的那几款',
    rep.rebateSame + rep.rebateDiff.length === rep.games && rep.games > providerCatalogN,
    `${rep.rebateSame}+${rep.rebateDiff.length} == ${rep.games} · 三方目录 ${providerCatalogN} 款(报告须严格多于它 = 自研也走到了)`);

  const venues = await listVenues(tenant.id);
  const byKey = new Map(venues.map((v) => [v.key, v]));
  check('① 五种定价各自落到不同的场馆行(厂商×2 · 自建二级 · 指定游戏 · 一级)',
    !!byKey.get(`v:${VENDOR_A}:egame`) && !!byKey.get(`v:${VENDOR_B}:egame`)
    && !!byKey.get(`v:${VENDOR_A}:live`) && !!venues.find((v) => v.rule === 'subcat' && v.subCategoryId === sub.id)
    && !!venues.find((v) => v.rule === 'games' && v.gameCodes.includes(G('s1'))),
    `共 ${venues.length} 行`);
  check('① 等比覆盖转成了有效投注系数(不占一行场馆)',
    rep.coefWrites.length === 1 && rep.coefWrites[0].code === G('s2') && rep.coefWrites[0].bps === 0,
    JSON.stringify(rep.coefWrites));

  // ── ⑥ 日封顶真的搬过去了 ─────────────────────────────────────────────────
  const after = await prisma.tenant.findUniqueOrThrow({ where: { id: tenant.id } });
  const block = rebateBlockOf(after.config);
  const capsOk = levels.every((l) => dailyCapCentsFor(block, l) === BigInt(777_00 + l));
  check('⑥ 日封顶逐等级从 vip.tiers 搬进 rebate.dailyCapByLevel', capsOk && capDiff === 0,
    `dailyCapByLevel=${JSON.stringify(block.dailyCapByLevel?.slice(0, 3))}… · 报告差异 ${capDiff}`);

  // ── ③ 真跑一笔计提:金额与旧五层模型逐位同额,桶落在场馆 key 上 ───────────
  const user = await prisma.user.create({
    data: { tenantId: tenant.id, username: 'matz_e2e', email: 'matz@e2e.local', passwordHash: 'x', vipLevel: 4 },
  });
  const BET = 123_456n;
  const keysL1 = await gamePlaneKeys(tenant.id, G('l1'), 'provider');
  const oldCfg = rebateSource(tenant as never, G('l1'), keysL1).cfg!;
  const expected = computeRebate(BET, rebateRateBps(oldCfg, 4, 0n));
  await accrueRealtimeRebate({
    tenant: after, userId: user.id, gameCode: G('l1'), kind: 'provider', betCents: BET, anchor: 'e2e-matz:round1',
  });
  const dateKey = rebateDateKey(new Date(), tenantTzOffsetMin(after));
  const row = await prisma.rebateSettlement.findFirst({ where: { tenantId: tenant.id, userId: user.id, dateKey } });
  check('③ 物化后真跑一笔:返水额与旧五层模型逐位同额',
    !!row && row.rebateCents === expected && expected > 0n,
    `实得 ${row?.rebateCents ?? '(无行)'} · 旧模型 ${expected}`);
  check('③ 分桶键落在场馆上(rt:<场馆key>),不是旧的「哪一层定的价」',
    row?.groupKey === `rt:v:${VENDOR_A}:live`, row?.groupKey ?? '(无行)');

  // ── ② 报告不是恒为零的:两种**真的做不到逐位等价**的存量,必须当场被报出来 ─────
  // 这一条最承重。「差异为零」是本单唯一的交付判据,而**恒为零**与**真的相同**
  // 在报告上长得一模一样 —— 所以必须有一份存量能让它红。
  // 两种各自独立,分开断言(合成一条的话删掉其中一种照样绿,纪律 ②⁷)。
  const xTenant = await prisma.tenant.create({
    data: {
      slug: SLUG_X, name: '不可等价 E2E',
      config: {
        gamePlane: {
          default: { rebate: { mode: 'daily', pricing: 'matrix', matrix: DEFAULT_MX } },
          games: {
            // (a) 阶梯 + 矩阵混存:新模型定价模式**全站二选一**(PRD §3.3),
            //     少数派那一款必然被甩下 —— 它今天有返水,切换后没有。
            [G('s5')]: { rebate: { mode: 'daily', pricing: 'tiered', tiers: [{ minCents: 1000, bps: 500 }] } },
          },
        },
      },
    },
  });
  // (b) 一款游戏被挪进**没有稳定标识的租户自建一级分类** —— 它归不到任何场馆行,
  //     而旧模型里它拿着默认层的返水。这正是 PRD 审查 #3 点名的
  //     「从默认层定价变成不返水」,报告漏掉它就等于给那批玩家静默停返水。
  const custom = await prisma.gameCategory.create({
    data: { tenantId: xTenant.id, key: null, label: `物化E2E自建一级${Date.now()}` },
  });
  await prisma.tenantGame.upsert({
    where: { tenantId_gameCode: { tenantId: xTenant.id, gameCode: G('s4') } },
    create: { tenantId: xTenant.id, gameCode: G('s4'), categoryId: custom.id, allowed: false, published: false },
    update: { categoryId: custom.id },
  });
  const tx = await prisma.tenant.findUniqueOrThrow({ where: { id: xTenant.id }, select: { id: true, slug: true, config: true } });
  const bad = await materializeTenant(tx, { apply: false }); // **不写** —— 只要报告认不认得出
  const hitTiered = bad.rebateDiff.find((g) => g.code === G('s5'));
  const hitUnassigned = bad.rebateDiff.find((g) => g.code === G('s4'));
  check('②a 阶梯与矩阵混存 → 少数派被报成差异,并列进「定价模式少数派」',
    !!hitTiered && bad.pricingMinority.includes(G('s5')),
    `差异 ${bad.rebateDiff.length} 款 · 少数派 ${JSON.stringify(bad.pricingMinority)}`);
  check('②b 从默认层定价变成不返水(未归属)→ 报告认得出来(PRD 审查 #3)',
    !!hitUnassigned && bad.unassigned.some((g) => g.code === G('s4')),
    hitUnassigned ? `${hitUnassigned.diff!.oldSig} → ${hitUnassigned.diff!.newSig}` : `差异里没有 ${G('s4')}`);

  // ── ⑦ 打码贡献:在一个**真有非满额配置**的租户上物化(战役 T11)──────────
  //
  // 🔴 **为什么另起一个租户**:上面那几个夹具一层 `wagerBps` 都没配,所以每一款都是
  // 100%、每一行场馆也都是 100% —— 在它们身上「打码差异为零」与「一行都不写」
  // 都是**恒真**的,拆掉整段物化代码照样绿。这一份配置五层里有三层非满额、
  // 外加两条逐游戏覆盖(一条 0、一条非 0),每一条判据才有东西可以显出差异。
  //
  // 期望的落点(下面逐条断言):
  //   `v:MATZA:egame`(s1..s4)= 80%    · `v:MATZB:egame`(s5)= 25% · `v:MATZA:live`(l1)= 50%
  //   目录里其余分类的场馆 = 100% → **一行都不许落库**(只存例外)
  //   `s1` 逐游戏 0  → 打码排除名单,贡献仍是 0 → **逐位相同**
  //   `s4` 逐游戏 30% → 无等价落点 → 只进报告,搬过去后按行价 80% → **差异,报告必须报出来**
  const wt = await prisma.tenant.create({
    data: {
      slug: SLUG_W, name: '打码物化 E2E',
      config: {
        gamePlane: {
          // **default 层刻意不配** —— 留一批 100% 的场馆行出来,「只存例外」才有东西可验。
          groups: { egame: { wagerBps: 8000 }, live: { wagerBps: 5000 } },
          vendors: { [VENDOR_B]: { wagerBps: 2500 } },
          // 自建二级只配了**打码**、没配返水 → 不会另成一行场馆,s3 仍留在 `v:MATZA:egame` 里,
          // 于是那一行的成员旧值**不一致**(三款 80% + 它 40%)—— 这正是 ⑦-7 要验的形态。
          subcats: { [sub.id]: { wagerBps: 4000 } },
          games: {
            [G('s1')]: { wagerBps: 0 },      // 逐游戏 0   → 排除名单
            [G('s4')]: { wagerBps: 3000 },   // 逐游戏 30% → 没有等价落点,进报告
          },
        },
      },
    },
  });
  const wBefore = JSON.stringify((await prisma.tenant.findUniqueOrThrow({ where: { id: wt.id }, select: { config: true } })).config);

  // ⑦-0 **dry-run 一个字节都不许写**(T20 的只读保证 —— 本单加了写入,别把它捅漏)
  const wt0 = await prisma.tenant.findUniqueOrThrow({ where: { id: wt.id }, select: { id: true, slug: true, config: true } });
  const dry = await materializeTenant(wt0, { apply: false });
  _clearVenueCacheForTest();
  const wAfterDry = JSON.stringify((await prisma.tenant.findUniqueOrThrow({ where: { id: wt.id }, select: { config: true } })).config);
  check('⑦-0 dry-run 跑完,租户配置**逐字节没变**(T20 的只读保证仍在)',
    wAfterDry === wBefore, `预演算出要写 ${Object.keys(dry.wagerWritten).length} 行,而库里 ${wAfterDry === wBefore ? '一个字节没动' : '被改了'}`);
  check('⑦-0 dry-run 的报告已经预告了要写哪些行(不是等 apply 才知道)',
    dry.wagerWritten[`v:${VENDOR_A}:egame`] === 8000 && dry.wagerExcludedAdds.includes(G('s1')),
    JSON.stringify(dry.wagerWritten).slice(0, 160));

  const wt1 = await prisma.tenant.findUniqueOrThrow({ where: { id: wt.id }, select: { id: true, slug: true, config: true } });
  const wrep = await materializeTenant(wt1, { apply: true });
  _clearVenueCacheForTest();
  const wCfg = (await prisma.tenant.findUniqueOrThrow({ where: { id: wt.id } })).config;
  const wBlock = wagerBlockOf(wCfg);
  const wKeys = Object.keys(wBlock.byVenue ?? {});

  check('⑦-1 三层非满额的价真的搬进了 `wager.byVenue`',
    venueWagerBps(wBlock, `v:${VENDOR_A}:egame`) === 8000
    && venueWagerBps(wBlock, `v:${VENDOR_B}:egame`) === 2500
    && venueWagerBps(wBlock, `v:${VENDOR_A}:live`) === 5000,
    `${JSON.stringify([wBlock.byVenue?.[`v:${VENDOR_A}:egame`], wBlock.byVenue?.[`v:${VENDOR_B}:egame`], wBlock.byVenue?.[`v:${VENDOR_A}:live`]])}`);

  // 🔴 本单最承重的一条,而且**库里的真值**比源码守卫硬:写满 100% 的实现在这里当场红。
  const fullRows = wKeys.filter((k) => wBlock.byVenue![k] === WAGER_FULL_BPS);
  const allVenues = (await listVenues(wt.id)).length;
  check('⑦-2 🔴 只存例外:落库的 byVenue 里**一个 100% 都没有**,且远少于场馆总行数',
    fullRows.length === 0 && wKeys.length > 0 && wKeys.length < allVenues,
    `落库 ${wKeys.length} 行 / 场馆共 ${allVenues} 行 · 其中等于 100% 的 ${fullRows.length} 行`);

  check('⑦-3 逐游戏覆盖 = 0 → 进了打码排除名单(不是被丢掉)',
    isWagerExcluded(wBlock, G('s1')) && wrep.wagerExcludedAdds.includes(G('s1')),
    JSON.stringify(wBlock.excluded));
  check('⑦-4 逐游戏覆盖 ≠ 0 → **不自动搬**,逐条列进报告等 PO 定',
    wrep.wagerOverridesToDecide.length === 1
    && wrep.wagerOverridesToDecide[0].code === G('s4')
    && wrep.wagerOverridesToDecide[0].ownBps === 3000
    && wrep.wagerOverridesToDecide[0].venueBps === 8000
    && !isWagerExcluded(wBlock, G('s4')),
    JSON.stringify(wrep.wagerOverridesToDecide));

  // ⑦-5 **搬过去之后贡献不变** —— 逐款拿新旧两条真读侧各算一遍。
  //     这一条不是抽样:目录里每一款都比(3000+ 款),差一款就红。
  const scopeNow = wagerScopeSnapshot({ config: wCfg } as never);
  let wagerMismatch: string[] = [];
  for (const r of wrep.rows) {
    // 2026-09-09(T01)分流器 `resolveWagerContrib` 删除后直接调 v2 取价:
    // `scopeNow` 本来就是 `wagerScopeSnapshot` 产的 v2,逐位同值。
    const nowBps = resolveWagerBpsV2(scopeNow, r.code, r.venueKey);
    if (nowBps !== r.oldWagerBps) wagerMismatch.push(`${r.code} ${r.oldWagerBps}→${nowBps}`);
  }
  const expectedDiff = [G('s3'), G('s4')].sort();
  check('⑦-5 物化后逐款打码贡献与旧五层模型**逐位相同** —— 只有那两款搬不过去的例外',
    wagerMismatch.length === 2 && JSON.stringify(wagerMismatch.map((x) => x.split(' ')[0]).sort()) === JSON.stringify(expectedDiff),
    `覆盖 ${wrep.rows.length} 款 · 不同 ${wagerMismatch.length} 款:${wagerMismatch.slice(0, 5).join(' | ') || '无'}`);
  check('⑦-5 报告自己也把那两款(且只有那两款)报成了差异 —— 报告不是恒为零的',
    JSON.stringify(wrep.wagerDiff.map((g) => g.code).sort()) === JSON.stringify(expectedDiff),
    `差异 ${wrep.wagerDiff.length} 款:${wrep.wagerDiff.map((g) => g.code).slice(0, 5).join(', ')}`);

  // ⑦-6 可重跑:第二次是空操作。
  const wt2 = await prisma.tenant.findUniqueOrThrow({ where: { id: wt.id }, select: { id: true, slug: true, config: true } });
  const wagain = await materializeTenant(wt2, { apply: true });
  _clearVenueCacheForTest();
  const wCfg2 = JSON.stringify((await prisma.tenant.findUniqueOrThrow({ where: { id: wt.id }, select: { config: true } })).config);
  check('⑦-6 连跑两次 --apply:第二次配置无改动、排除名单不重复追加',
    !wagain.configChanged && wagain.wagerExcludedAdds.length === 0
    && wCfg2 === JSON.stringify(wCfg),
    `配置改动=${wagain.configChanged} · 本轮新进排除名单 ${wagain.wagerExcludedAdds.length} 款`);

  // ⑦-7 **同一行里旧值不一致时取多数派,少数派的打码会变** —— 必须报出来。
  //     ⚠️ 我第一版这条写的是「把库里那一格改坏,报告要报出差异」,**它验错了东西**:
  //     报告预告的是「物化之后」的状态,而物化会按票重算、把那一格盖回去 ——
  //     所以那种改法下报告说「无差异」才是对的。真正会显出差异的是**输入端**
  //     (成员旧值不一致),不是输出端被人改了一格。
  const egameRow = wrep.wagerPriced.find((v) => v.key === `v:${VENDOR_A}:egame`);
  check('⑦-7 行内旧值不一致 → 取多数派(80%),并且标出「不一致」给 PO 看',
    !!egameRow && egameRow.bps === 8000 && egameRow.unanimous === false,
    JSON.stringify(egameRow));
  const s3row = wrep.wagerDiff.find((g) => g.code === G('s3'));
  check('⑦-7 被多数派顶掉的那一款(自建二级 40%)真的被报成了差异',
    !!s3row && s3row.oldWagerBps === 4000 && s3row.newWagerBps === 8000 && s3row.oldWagerFrom === 'subcat',
    s3row ? `${s3row.oldWagerBps}→${s3row.newWagerBps} (旧值来自 ${s3row.oldWagerFrom})` : '差异里没有 s3');

  // ── ⑤ 可重跑:第二次空操作 ───────────────────────────────────────────────
  const t3 = await prisma.tenant.findUniqueOrThrow({ where: { id: tenant.id }, select: { id: true, slug: true, config: true } });
  const venuesBefore = (await listVenues(tenant.id)).length;
  const again = await materializeTenant(t3, { apply: true });
  _clearVenueCacheForTest();
  const venuesAfter = (await listVenues(tenant.id)).length;
  check('⑤ 连跑两次:第二次配置无改动、场馆行不重复建、差异仍为零',
    !again.configChanged && venuesAfter === venuesBefore && again.rebateDiff.length === 0 && again.errors.length === 0,
    `配置改动=${again.configChanged} · 场馆 ${venuesBefore}→${venuesAfter} · 差异 ${again.rebateDiff.length}`
    + ` · 新建行 ${again.createdRows.length} · 错误 ${again.errors.join('|') || '无'}`);

  // ── ④ 空租户零回归 ──────────────────────────────────────────────────────
  const e0 = await prisma.tenant.findUniqueOrThrow({ where: { id: empty.id }, select: { id: true, slug: true, config: true } });
  const rep0 = await materializeTenant(e0, { apply: true });
  _clearVenueCacheForTest();
  check('④ 空租户:物化后返水差异为零、日封顶差异为零',
    rep0.rebateDiff.length === 0 && rep0.capRows.every((c) => c.same) && rep0.errors.length === 0,
    `覆盖 ${rep0.games} 款`);
  const emptyAfter = await prisma.tenant.findUniqueOrThrow({ where: { id: empty.id } });
  const u0 = await prisma.user.create({
    data: { tenantId: empty.id, username: 'matz0_e2e', email: 'matz0@e2e.local', passwordHash: 'x', vipLevel: 3 },
  });
  await accrueRealtimeRebate({
    tenant: emptyAfter, userId: u0.id, gameCode: G('s4'), kind: 'provider', betCents: BET, anchor: 'e2e-matz0:round1',
  });
  const rows0 = await prisma.rebateSettlement.count({ where: { tenantId: empty.id } });
  const logs0 = await prisma.rebateAccrualLog.count({ where: { tenantId: empty.id } });
  check('④ 空租户下注后**一行计提都不建**(写「显式 0」的话这里会红)',
    rows0 === 0 && logs0 === 0, `settlement=${rows0} accrualLog=${logs0}`);
  // 但场馆行是建出来的 —— 「不返水」不等于「没有分堆」。
  check('④ 空租户仍然建出了自动场馆行(只是不进价目表)',
    (await listVenues(empty.id)).length > 0, `${(await listVenues(empty.id)).length} 行`);
}

main()
  .catch((e) => { console.error(e); failed = 1; })
  // 收尾挂在「跑完」上而不是「跑绿」上 —— 挂在绿上的话,一次失败就把夹具永久留下,
  // 而下一轮的红出现在别人身上。
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
    process.exit(failed);
  });
