// 返水**按场馆定价** · A 阶段服务层 E2E(betting_test 专用)。
// PRD `docs/prd/2026-09-07-rebate-venue-split.md` §3.3 / §3.6 / §4;战役 T07。
//
// ── 这里验的,单测与源码守卫都证明不了 ────────────────────────────────────
// 纯层单测能证明「归属算得对」「费率取得对」,守卫能证明「它接在计提上」。
// 只有真跑一遍才能证明**跑完之后库里那几行是对的**:
//   ① 场馆分桶:两家厂商各一行,各按各的价,计提行落在各自的 `rt:<场馆key>` 上;
//   ② **自建二级(`subcat`)行真的收得到游戏并按它的价计提** —— 这一维此前
//      **一次都没真跑过**(betting_test 里一个自建二级都没有,T05 只验到了拒绝路径);
//   ③ 系数共读:A 阶段只有返水这一方接了系数,50% 的游戏**流水与返水一起减半**;
//   ④ 返水排除名单:算流水、但**整个不进返水**(不建行、不记 turnoverCents);
//   ⑤ 未归属:禁用一行之后,那一行的游戏一分不计提(fail-closed,没有默认行接着);
//   ⑥ 自动建行:新厂商进目录 → 自动出行 → 定价后那款游戏真的开始计提;
//   ⑦ 阶梯按场馆:同一玩家当日在两个场馆**各落各档**;
//   ⑧ 切定价模式:配着实时结算的行会被判据列出来(拒绝的依据),
//      而真切过去之后那些行**不再实时计提** —— 那正是拒绝要防的玩家可感变化;
//   ⑨ 玩家端三层:比例表列出的行与后台 `enabled` 行**逐一对应**,禁用的不出现,
//      零行的一级整个不出现;
//   ⑨′ 阶梯的「今日已打」= 当天实时汇总,与第二天结算**逐位相同**,且等于手算值
//      (2026-09-11 返水第二期,PRD `2026-09-11-rebate-tiered-phase2`;自带一个新租户,理由见那一段);
//   ⑩ **系数按场馆行定价**(2026-09-09,PRD `2026-09-08-turnover-coef-by-venue`):
//      配置是新的两层形状,**新游戏进一个已定价的行、零配置就继承那个行价** ——
//      这是那个战役的核心目的,也是逐游戏平表天生做不到的事。
//
// ⚠️ **凡是期待返水的用例,先断言「这款游戏真的归得到场馆」**(战役 T04 实撞):
//    目录里没有这一行 → 厂商键解析不出 → 未归属 → 一分不计提,**而配置看起来完全正确**。
//    拿不到归属就直接失败并说清是夹具不足,别让用例绿在一个无关的理由上。
//
// 反复跑安全:自带专属租户与专属假供应商(固定标识),开头与结尾各清一次。
import type { Tenant } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { updateTenantConfig, tenantTzOffsetMin } from '../src/lib/tenant';
import {
  listVenues, venueOfGame, createVenue, updateVenue, ensureAutoVenues, _clearVenueCacheForTest,
} from '../src/lib/venues';
import { accrueRealtimeRebate, settleDailyRebate } from '../src/lib/rebateAccrual';
import { effectiveTurnoverOf } from '../src/lib/turnoverCoef';
import { vipCenterView, gameVipTag } from '../src/lib/vipView';
import { autoVenueKey } from '../src/lib/autoVenueSpec';
import { rebateDateKey } from '../src/lib/rebate';
import { gameCodeFor } from '../src/lib/lottery';
import { seedRebateVenue } from './e2eFixture';
import { realtimeVenuesBlockingTiered, rebateBlockOf } from '../src/lib/rebateVenueSpec';
import { _clearCatalogCacheForTest } from '../src/lib/catalogCache';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();


let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}
/** 夹具不足直接停 —— 后面全是空转,而空转会绿(纪律:前置断言) */
function need(cond: boolean, why: string): void {
  if (!cond) { console.error(`✗ 夹具不足:${why}`); process.exit(1); }
}

// 固定标识、专属对象。随机后缀正是当年 `lot-e2e-*` 中断 6 次、库里留下 6 个垃圾租户的成因。
const SLUG = 'e2e-rebate-venues';
const PROVIDER = 'e2e-rv';
const VA = 'RVA';      // 厂商 A(电子 + 真人各一行)
const VB = 'RVB';      // 厂商 B(电子)
const VC = 'RVC';      // 厂商 C —— ⑥ 自动建行那一组,一开始没有行
const G = {
  a1: `${PROVIDER}:a1`,      // RVA × 电子
  b1: `${PROVIDER}:b1`,      // RVB × 电子
  sub: `${PROVIDER}:sub1`,   // RVA × 电子,但进了自建二级 → 应落 subcat 行
  live: `${PROVIDER}:live1`, // RVA × 真人
  coef: `${PROVIDER}:coef1`, // RVB × 电子,系数 50%
  excl: `${PROVIDER}:excl1`, // RVA × 电子,进返水排除名单
  c1: `${PROVIDER}:c1`,      // RVC × 电子(⑥ 自动建行)
  // ⑩ 系数行价那一组用的**新游戏**:开局不在目录里,定完行价之后才进来
  //(模拟聚合商新带一批游戏),**永远不给它配任何系数**。
  fresh: `${PROVIDER}:fresh1`, // RVB × 电子,零配置
};
const K = {
  aEgame: autoVenueKey(VA, 'egame'),
  bEgame: autoVenueKey(VB, 'egame'),
  aLive: autoVenueKey(VA, 'live'),
  cEgame: autoVenueKey(VC, 'egame'),
  sub: 'e2e_rv_subvenue',
};

const CATALOG: { code: string; vendor: string; category: string }[] = [
  { code: G.a1, vendor: VA, category: 'egame' },
  { code: G.b1, vendor: VB, category: 'egame' },
  { code: G.sub, vendor: VA, category: 'egame' },
  { code: G.live, vendor: VA, category: 'live' },
  { code: G.coef, vendor: VB, category: 'egame' },
  { code: G.excl, vendor: VA, category: 'egame' },
  { code: G.c1, vendor: VC, category: 'egame' },
];

async function cleanup() {
  // ⑨′ 自带第二个租户(见那一段的注释),两个一起清。
  for (const slug of [SLUG, `${SLUG}-live`]) {
  const t = await prisma.tenant.findUnique({ where: { slug }, select: { id: true } });
  if (t) {
    // ⚠️ **不是所有表都 Cascade 到租户**:`ProviderTransaction` 压根没有 `tenant` 关系字段
    // (schema 里只有一列 `tenantId`),删租户不会带走它的行 —— 而它的
    // `@@unique([provider, txRef])` 是**跨租户**的,残留一行就让下一轮开局撞 P2002。
    // 实撞:第一轮全绿、第二轮在阶梯那一组直接抛异常。所以这几张按 `tenantId` 显式清。
    // ⚠️ `eventDispatch` 与 `analyticsEvent` **必须一起删**:只删事件行会留下指着不存在事件的
    // 投递行,而投递队列会被那些孤儿堵住(`test/e2eCleanup.test.ts` 钉着这条)。
    for (const m of ['eventDispatch', 'providerTransaction', 'rebateSettlement', 'rebateAccrualLog', 'analyticsEvent', 'gameSubCategoryMember', 'gameRound', 'lotteryBet', 'lotteryDraw'] as const) {
      // @ts-expect-error 动态模型名,清理专用
      await prisma[m].deleteMany({ where: { tenantId: t.id } });
    }
    await prisma.tenant.delete({ where: { id: t.id } });
  }
  }
  // 目录行是**平台级**(没有 tenantId),按供应商清。
  await prisma.providerTransaction.deleteMany({ where: { provider: PROVIDER } });
  await prisma.providerGame.deleteMany({ where: { provider: PROVIDER } });
  _clearVenueCacheForTest();
  _clearCatalogCacheForTest();
}

/** 改完 config 必须重新取一遍 —— 计提读的是**传进去的那个 tenant 对象**,不是库里最新的。 */
async function reload(): Promise<Tenant> {
  return prisma.tenant.findUniqueOrThrow({ where: { slug: SLUG } });
}

/**
 * 改 `config.rebate`。**必须走 `updateTenantConfig`** —— 那是 `Tenant.config` 的唯一写入口
 * (锁内读、锁内写、写完 bump 缓存)。夹具在事务外读改写照样会被守卫抓到,
 * 而且那条守卫是对的:白名单加一条容易,加多了就等于没有守卫。
 */
async function setRebate(block: Record<string, unknown>): Promise<Tenant> {
  const t = await reload();
  await updateTenantConfig(t.id, (cfg) => { cfg.rebate = block; });
  return reload();
}

/**
 * 改 `config.turnoverCoef`。形状是 **2026-09-09 起的两层**(PRD `2026-09-08-turnover-coef-by-venue` §3.1):
 * `{ byVenue: {场馆key: bps}, byGame: {游戏码: bps} }`,例外压过行价、行价压过默认 100%。
 *
 * ⚠️ **这份夹具用的是新形状,故意的** —— 不这样的话 `byVenue` 那条新路**一条 E2E 都不会走**,
 * 而兼容读会让整份脚本照常全绿(「绿的理由与要验的东西无关」)。
 * **旧平表那一半没有丢**:`scripts/e2e-wager-venue.ts` 的租户配置故意留着平表当兼容读的载体,
 * 那边的注释写明了别改。两条并存,不是二选一。
 *
 * 走 `updateTenantConfig`(`Tenant.config` 的唯一写入口,锁内读改写)——
 * 事务外读改写会被 `test/tenantConfigWrites.test.ts` 抓到,而那条守卫是对的。
 */
async function setCoef(byVenue: Record<string, number>, byGame: Record<string, number>): Promise<Tenant> {
  const t = await reload();
  await updateTenantConfig(t.id, (cfg) => { cfg.turnoverCoef = { byVenue, byGame }; });
  return reload();
}

/** 该玩家今天在某个场馆的计提行(实时 `rt:` + 日结 `dy:` 两种都收)。 */
async function bucket(tenantId: string, userId: string, venueKey: string) {
  const rows = await prisma.rebateSettlement.findMany({
    where: { tenantId, userId, groupKey: { in: [`rt:${venueKey}`, `dy:${venueKey}`] } },
    select: { groupKey: true, turnoverCents: true, rebateCents: true },
  });
  return {
    rows: rows.length,
    turnover: rows.reduce((s, r) => s + r.turnoverCents, 0n),
    rebate: rows.reduce((s, r) => s + r.rebateCents, 0n),
  };
}

let seq = 0;
/** 下一注。**每注一个新锚**(幂等锚重复 = 整个调用静默 no-op,那会让用例绿得毫无道理)。 */
async function bet(tenant: Tenant, userId: string, gameCode: string, cents: bigint) {
  await accrueRealtimeRebate({
    tenant, userId, gameCode, kind: 'provider', betCents: cents,
    anchor: `e2e-rv:${++seq}`, asOf: new Date(),
  });
}

async function main() {
  await cleanup();

  const tenant0 = await prisma.tenant.create({
    data: {
      slug: SLUG, name: '返水按场馆定价 E2E',
      config: { vip: { enabled: true }, rebate: {} },
    },
  });
  for (const g of CATALOG) {
    await prisma.providerGame.create({
      data: {
        provider: PROVIDER, externalCode: g.code.split(':')[1], code: g.code,
        name: `E2E ${g.code}`, category: g.category, vendorCode: g.vendor, vendorName: `E2E ${g.vendor}`,
      },
    });
  }
  _clearCatalogCacheForTest();
  const user = await prisma.user.create({
    data: { tenantId: tenant0.id, username: `${SLUG}-u1`, passwordHash: 'x'.repeat(60), vipLevel: 1 },
  });
  const tid = tenant0.id;

  // ── 场馆行:RVA×电子、RVB×电子、RVA×真人 三行 + 一行自建二级 ──────────────
  for (const [key, categoryKey, vendorKey, name] of [
    [K.aEgame, 'egame', VA, 'RVA · 电子'],
    [K.bEgame, 'egame', VB, 'RVB · 电子'],
    [K.aLive, 'live', VA, 'RVA · 真人'],
  ] as const) {
    await createVenue(tid, { key, name, rule: 'vendor', categoryKey, vendorKey });
  }

  // ── ② 自建二级(`subcat`)行的夹具 —— 本单要补的那一维 ─────────────────────
  // 一个**租户私有**的自建二级,挂在「电子」下,收 G.sub 这一款游戏。
  const egameCat = await prisma.gameCategory.findUniqueOrThrow({ where: { key: 'egame' }, select: { id: true } });
  const sub = await prisma.gameSubCategory.create({
    data: { tenantId: tid, parentCategoryId: egameCat.id, label: 'E2E 精选', sortOrder: 1 },
  });
  await prisma.gameSubCategoryMember.create({ data: { tenantId: tid, subCategoryId: sub.id, gameCode: G.sub } });
  _clearCatalogCacheForTest();
  await createVenue(tid, { key: K.sub, name: 'E2E 精选(自建二级)', rule: 'subcat', subCategoryId: sub.id });

  // ── ① 前置:每款期待返水的游戏都真的归得到场馆 ─────────────────────────────
  // 拿不到归属就停:后面每一条断言都会「绿」在「一分没计提」这个无关的理由上(T04 实撞)。
  const owner = async (code: string) => (await venueOfGame(tid, code, 'provider'))?.key ?? null;
  for (const [code, want] of [[G.a1, K.aEgame], [G.b1, K.bEgame], [G.live, K.aLive], [G.coef, K.bEgame], [G.excl, K.aEgame]] as const) {
    need((await owner(code)) === want, `${code} 归到的是 ${await owner(code)},期望 ${want} —— 目录行/厂商键/分类有一处不对`);
  }
  check('① 前置:五款样品各自归到了预期的场馆行(归不到的话后面全是空转)', true);

  // **优先级**:G.sub 同时命中 vendor(RVA×电子)与 subcat 两行 —— `subcat` 赢。
  check('② 自建二级行赢过厂商行(优先级 games > subcat > vendor)',
    (await owner(G.sub)) === K.sub, `${await owner(G.sub)}`);

  // ── 实时矩阵:三行各配各的价 ───────────────────────────────────────────────
  //   RVA×电子 0.3% · RVB×电子 1% · 自建二级 2%(与它的父厂商行不同,才验得出落哪一行)
  let tenant = await setRebate({
    enabled: true, mode: 'matrix',
    matrix: {
      [K.aEgame]: { '0': 10, '1': 30 },
      [K.bEgame]: { '0': 50, '1': 100 },
      [K.sub]: { '0': 100, '1': 200 },
      [K.aLive]: { '0': 5, '1': 10 },
    },
    settleMode: { [K.aEgame]: 'realtime', [K.bEgame]: 'realtime', [K.sub]: 'realtime', [K.aLive]: 'realtime' },
    dailyCapByLevel: [0, 0], // 0 = 不限,别让封顶把手算值截掉
    excluded: [G.excl],
  });

  // ── ① 场馆分桶:两家厂商各按各的价,落各自的桶 ─────────────────────────────
  await bet(tenant, user.id, G.a1, 100_000n);  // 0.3% → 300
  // 返水明细实时行写游戏名的来源(2026-09-11 PRD `venue-name-vendor-only`):事件真的带上了游戏码。
  // 单测只钉得到「源码里写了这一行」;那次 schema 漏认 gameCode(每笔实时返水在计提事务里抛)正是在这里第一次红的。
  const rtEv = await prisma.analyticsEvent.findFirst({
    where: { tenantId: tenant.id, userId: user.id, type: 'rebate.settled' }, orderBy: { occurredAt: 'desc' }, select: { payload: true },
  });
  const rtGame = (rtEv?.payload as Record<string, unknown> | undefined)?.gameCode;
  check('③′ 实时计提事件带上了游戏码(返水明细实时行写游戏名的来源)', rtGame === G.a1, `实得 ${JSON.stringify(rtGame)},应为 ${G.a1}`);
  await bet(tenant, user.id, G.b1, 100_000n);  // 1%   → 1000
  const bA = await bucket(tid, user.id, K.aEgame);
  const bB = await bucket(tid, user.id, K.bEgame);
  check('① 场馆分桶:同额下注在两家厂商各按各的价(0.3% vs 1%)',
    bA.rebate === 300n && bB.rebate === 1000n, `A=${bA.rebate} B=${bB.rebate}`);
  check('① 分桶键就是 `rt:` + 场馆 key,不是「哪一层定的价」',
    bA.rows === 1 && bB.rows === 1, `A行=${bA.rows} B行=${bB.rows}`);

  // ── ② 自建二级行真的按**它自己**的价计提 ──────────────────────────────────
  await bet(tenant, user.id, G.sub, 100_000n); // 2% → 2000
  const bSub = await bucket(tid, user.id, K.sub);
  check('② 自建二级场馆按它自己的价计提(2%,不是父厂商行的 0.3%)',
    bSub.rebate === 2000n && bSub.turnover === 100_000n, `${bSub.rebate} / ${bSub.turnover}`);
  const aAfterSub = await bucket(tid, user.id, K.aEgame);
  check('② 自建二级那一注**没有**落进父厂商的桶(落错桶时两个桶合计仍然对,只看合计看不出来)',
    aAfterSub.turnover === 100_000n, `${aAfterSub.turnover}`);

  // ── ③ 系数共读(A 阶段只有返水这一方接了)────────────────────────────────
  // G.coef 系数 50%:**流水与返水一起减半**。只乘进费率、不乘进 turnoverCents 的话,
  // 玩家侧「今日已打」与阶梯门槛会按打折前走,而返水按打折后发 —— 两个数并排矛盾。
  //
  // ⚠️ **配置写的是两层新形状**(`{ byVenue, byGame }`)。G.coef 挂的是**逐游戏例外**,
  // 而它所在的那一行(RVB×电子)同时定着 30% 的行价 —— 两层都配上,下面 ⑩ 才验得出
  // 「例外压过行价」与「没挂例外的那一款继承行价」是两件不同的事。
  tenant = await setCoef({ [K.bEgame]: 3000 }, { [G.coef]: 5000 });
  const beforeCoef = await bucket(tid, user.id, K.bEgame);
  await bet(tenant, user.id, G.coef, 100_000n); // RVB 1% × 系数 50% → 流水 50000、返水 500
  const afterCoef = await bucket(tid, user.id, K.bEgame);
  check('③ 系数 50%:**有效投注**与返水一起减半(不是只乘进费率)',
    afterCoef.turnover - beforeCoef.turnover === 50_000n && afterCoef.rebate - beforeCoef.rebate === 500n,
    `Δ流水=${afterCoef.turnover - beforeCoef.turnover} Δ返水=${afterCoef.rebate - beforeCoef.rebate}`);
  // ⚠️ 这里**不再加一条「例外压过行价」** —— 计提侧眼下传的是 `{ venueKey: undefined }`,
  // 行价那一层压根不会被读到,那条断言会绿在一个与它无关的理由上(拆掉行价照样绿)。
  // 真正验「例外压过行价」的是下面 ⑩,它喂的是**真解析出来的** venueKey。

  // ── ⑩ 行价:**新游戏进已定价的行,零配置就继承行价**(本战役的核心目的)────────
  //
  // 逐游戏平表对增量天生失效:聚合商每批带进来几百款新游戏,它们一律拿默认 100%,
  // 而同场馆的老游戏是 50% —— 同一批游戏算法不一致,**而没有任何东西会响**。
  // 这一组把那件事在真库上跑一遍:先给 RVB×电子 定行价,**再**把新游戏放进目录,
  // 全程不给它配任何系数。
  await prisma.providerGame.create({
    data: {
      provider: PROVIDER, externalCode: G.fresh.split(':')[1], code: G.fresh,
      name: `E2E ${G.fresh}`, category: 'egame', vendorCode: VB, vendorName: `E2E ${VB}`,
    },
  });
  _clearCatalogCacheForTest();
  need((await owner(G.fresh)) === K.bEgame,
    `新游戏归到的是 ${await owner(G.fresh)},期望 ${K.bEgame} —— 归不到行的话下面全是空转`);
  {
    const cfg = (await reload()).config;
    // ⚠️ **判据取的是「真库里的配置 + 真解析出来的归属」**,不是喂一份手写的形状:
    // 归属是这条链上唯一只有真库才验得出来的一环(目录行 → 厂商键 → 场馆行)。
    const vk = await owner(G.fresh);
    const inherited = effectiveTurnoverOf(cfg, G.fresh, 100_000n, { venueKey: vk });
    check('⑩ 🔴 新游戏零配置落进已定价的行 → **自动继承行价 30%**(平表时代它只能拿 100%)',
      inherited === 30_000n, `${inherited}(没继承的话是 100000)`);
    const exception = effectiveTurnoverOf(cfg, G.coef, 100_000n, { venueKey: await owner(G.coef) });
    check('⑩ 同一行里挂着例外的那一款仍按例外走(50%),不被行价盖掉',
      exception === 50_000n, `${exception}`);
    const unattributed = effectiveTurnoverOf(cfg, G.fresh, 100_000n, { venueKey: null });
    const notResolved = effectiveTurnoverOf(cfg, G.fresh, 100_000n, { venueKey: undefined });
    check('⑩ 三态不许合并:未归属(null)→ 0,没解析出来(undefined)→ 100%',
      unattributed === 0n && notResolved === 100_000n, `null=${unattributed} undefined=${notResolved}`);
  }
  // 计提这一侧:新游戏真的落进 RVB×电子 的桶,**并且按行价打折**。
  //
  // 🔴 **这条是「行价对返水生效」这条链上唯一只有真跑才验得出来的一环**(2026-09-09 T05 补齐,
  // 交接自 T04)。上面 ⑩ 那三条钉死的是「配置 + 真归属 → 系数」这一段(纯函数),
  // 缺的一直是**计提侧那一次传参** —— `accrueRealtimeRebate` 有没有把解析出来的
  // `venueKey` 交给系数那一层。它漏传的形态是 `{ venueKey: undefined }`,而按 §3.3
  // 那一档取 **100%**:于是**返水按全额发,而后台系数列显示 30%** ——
  // 账目自洽、页面正常、玩家多拿钱,没有任何东西会响。
  //
  // 所以断言必须是**等值**,不能是「涨了」:涨了在漏传时同样成立(100000 > 0)。
  // T02 `4245c3d` 把 `venueOfGame` 提到了系数之前并传 `venue.key`,现在它验得出来了。
  const beforeFresh = await bucket(tid, user.id, K.bEgame);
  await bet(await reload(), user.id, G.fresh, 100_000n);
  const afterFresh = await bucket(tid, user.id, K.bEgame);
  check('⑩ 新游戏的注真的落进 RVB×电子 那个桶(归属这一段计提侧也走通了)',
    afterFresh.turnover > beforeFresh.turnover && afterFresh.rebate > beforeFresh.rebate,
    `Δ流水=${afterFresh.turnover - beforeFresh.turnover} Δ返水=${afterFresh.rebate - beforeFresh.rebate}`);
  check('⑩ 🔴 计提侧真的按**行价 30%** 打折(漏传 venueKey 的话这里是 100000,而后台显示 30%)',
    afterFresh.turnover - beforeFresh.turnover === 30_000n,
    `Δ流水=${afterFresh.turnover - beforeFresh.turnover}(期望 30000;100000 = 计提侧没拿到 venueKey)`);
  // 费率乘的也必须是**打折后**的基数(与 ③ 同一条口径):30000 × 1% = 300。
  // 只把系数乘进 turnoverCents 而费率仍按原始注额算的话,这一条会是 1000。
  check('⑩ 🔴 返水金额按打折后的基数算(30000 × RVB 的 1% = 300,不是 1000)',
    afterFresh.rebate - beforeFresh.rebate === 300n,
    `Δ返水=${afterFresh.rebate - beforeFresh.rebate}(期望 300)`);

  // ── ④ 返水排除名单:算流水、但整个不进返水 ────────────────────────────────
  const beforeExcl = await bucket(tid, user.id, K.aEgame);
  await bet(tenant, user.id, G.excl, 500_000n);
  const afterExcl = await bucket(tid, user.id, K.aEgame);
  check('④ 排除名单的游戏:一分不返,**连 turnoverCents 都不记**(记了会把阶梯顶进高档)',
    afterExcl.turnover === beforeExcl.turnover && afterExcl.rebate === beforeExcl.rebate,
    `流水 ${beforeExcl.turnover}→${afterExcl.turnover}`);

  // ── ⑨ 玩家端三层:比例表与后台 enabled 行逐一对应 ──────────────────────────
  {
    const view = await vipCenterView(tenant, { id: user.id, vipLevel: user.vipLevel, vipXp: 0n });
    const enabled = (await listVenues(tid)).filter((v) => v.enabled).map((v) => v.key).sort();
    const shown = view.rebateCategories.flatMap((c) => c.venues.map((v) => v.venueKey)).sort();
    check('⑨ 玩家比例表列出的行 = 后台启用的场馆行,逐一对应',
      JSON.stringify(shown) === JSON.stringify(enabled), `页面 ${shown.join(',')} / 后台 ${enabled.join(',')}`);
    check('⑨ 三层结构:一级类别 → 场馆行(「电子」与「真人」各一组)',
      view.rebateCategories.length === 2
      && view.rebateCategories.every((c) => c.venues.length > 0), JSON.stringify(view.rebateCategories.map((c) => [c.categoryKey, c.venues.length])));
    const aRow = view.rebateCategories.flatMap((c) => c.venues).find((v) => v.venueKey === K.aEgame);
    check('⑨ 费率取的是**这个玩家等级**那一格(V1 → 0.3%,不是 V0 的 0.1%)',
      aRow?.myRateBps === 30, `${aRow?.myRateBps}`);
    // 「今日在该场馆已打」= 今天落在这一行上的计提行合计。**它同时验着两件事**:
    // `rt:` / `dy:` 前缀被正确剥掉,以及那张 Map 是按场馆 key 索引的 ——
    // 少剥前缀的形态是每一行的「今日已打」恒为 0,而页面看起来完全正常。
    check('⑨ 「今日在该场馆已打」对得上今天真打的那一注(前缀剥掉了、按场馆索引)',
      aRow?.todayTurnoverCents === 100_000n, `${aRow?.todayTurnoverCents}`);
    const subRow = view.rebateCategories.flatMap((c) => c.venues).find((v) => v.venueKey === K.sub);
    check('⑨ 自建二级那一行带着「自建分类」标记(PRD §3.6 要的三种标记之一)',
      subRow?.ruleLabel === '自建分类', `${subRow?.ruleLabel}`);
  }

  // ── ⑤ 未归属:禁用一行 → 那一行的游戏一分不计提(没有默认行接着)──────────
  await updateVenue(tid, K.bEgame, { enabled: false });
  tenant = await reload();
  // ⚠️ **判据是「这个玩家一分都没多拿」,不是「那一个桶没涨」**(证伪时抓到的):
  // 给 `venueOf` 装一个默认行兜底之后,这一注会落到**别的**桶里 —— 只看 `K.bEgame`
  // 那一个桶的话,它确实没涨,断言照样绿,而钱按一个编出来的费率发出去了。
  // 所以这里取全量合计。
  const totalOf = async () => (await prisma.rebateSettlement.aggregate({
    _sum: { rebateCents: true, turnoverCents: true }, where: { tenantId: tid, userId: user.id },
  }))._sum;
  const beforeDisabled = await totalOf();
  await bet(tenant, user.id, G.b1, 100_000n);
  const afterDisabled = await totalOf();
  check('⑤ 未归属:本该收下它的行被禁用后,`venueOfGame` 返回 null',
    (await owner(G.b1)) === null, `${await owner(G.b1)}`);
  check('⑤ 未归属 = 一分不计提(fail-closed;有默认行兜着的话这里会静默按默认价发钱)',
    afterDisabled.rebateCents === beforeDisabled.rebateCents
    && afterDisabled.turnoverCents === beforeDisabled.turnoverCents,
    `返水 ${beforeDisabled.rebateCents}→${afterDisabled.rebateCents} 流水 ${beforeDisabled.turnoverCents}→${afterDisabled.turnoverCents}`);
  {
    const view = await vipCenterView(tenant, { id: user.id, vipLevel: user.vipLevel, vipXp: 0n });
    const shown = view.rebateCategories.flatMap((c) => c.venues.map((v) => v.venueKey));
    check('⑨ 禁用的行从玩家比例表里消失(列着一个不会发的比例比不列更糟)',
      !shown.includes(K.bEgame), shown.join(','));
  }

  // ── ⑥ 自动建行:新厂商 → 自动出行 → 定价后真的开始计提 ────────────────────
  check('⑥ 自动建行前:RVC 的游戏归不到任何行', (await owner(G.c1)) === null);
  const auto = await ensureAutoVenues(tid);
  check('⑥ 自动建行之后,RVC×电子 出现了一行,且那款游戏归到了它上面',
    (await owner(G.c1)) === K.cEgame, `created=${auto.created} failed=${auto.failed} 归到 ${await owner(G.c1)}`);
  const beforePriced = await bucket(tid, user.id, K.cEgame);
  await bet(await reload(), user.id, G.c1, 100_000n);
  const unpriced = await bucket(tid, user.id, K.cEgame);
  check('⑥ 自动行**没定价 = 不计提**(那不是费率兜底,是「这一行还没进价目表」)',
    unpriced.rows === beforePriced.rows && unpriced.rebate === 0n, `行=${unpriced.rows} 返=${unpriced.rebate}`);
  tenant = await setRebate({
    ...rebateBlockOf((await reload()).config) as Record<string, unknown>,
    matrix: { ...(rebateBlockOf((await reload()).config).matrix ?? {}), [K.cEgame]: { '0': 20, '1': 40 } },
    settleMode: { ...(rebateBlockOf((await reload()).config).settleMode ?? {}), [K.cEgame]: 'realtime' },
  });
  await bet(tenant, user.id, G.c1, 100_000n); // 0.4% → 400
  const priced = await bucket(tid, user.id, K.cEgame);
  check('⑥ 给自动行填上价之后,同一款游戏立刻按新价计提',
    priced.rebate === 400n, `${priced.rebate}`);

  // ── ⑧ 切定价模式:配着实时的行会被判据列出来 ──────────────────────────────
  // 第二个参数是**当前真实存在的行** —— 孤儿键(行删了、配置键还在)不许进拦截清单。
  const liveKeys = (await listVenues(tid)).map((v) => v.key);
  const blockers = realtimeVenuesBlockingTiered(rebateBlockOf((await reload()).config), liveKeys);
  check('⑧ 矩阵→阶梯的拦截判据列得出「还配着实时结算」的那几行(拒绝文案要说得出是哪几行)',
    blockers.includes(K.aEgame) && blockers.includes(K.sub) && blockers.length >= 3, blockers.join(','));

  // ── ⑦ 阶梯按场馆:同一玩家当日在两个场馆各落各档 ──────────────────────────
  // 阶梯只支持日结,所以这一组走 `settleDailyRebate` + 昨天的注单。
  // 门槛按 PRD §4 的形状:两行的门槛与档数**各不相同**,一行的档位换到另一行必然算错。
  const yday = new Date(Date.now() - 24 * 3_600_000);
  await prisma.providerTransaction.createMany({
    data: [
      { provider: PROVIDER, tenantId: tid, userId: user.id, type: 'BET', txRef: `${SLUG}-t1`, amount: 1_500_000n, currency: 'USD', gameCode: G.live, createdAt: yday },
      { provider: PROVIDER, tenantId: tid, userId: user.id, type: 'BET', txRef: `${SLUG}-t2`, amount: 500_000n, currency: 'USD', gameCode: G.a1, createdAt: yday },
    ],
  });
  tenant = await setRebate({
    enabled: true, mode: 'tiered',
    tiers: {
      [K.aLive]: [{ minCents: 100_000, bps: 10 }, { minCents: 1_000_000, bps: 20 }, { minCents: 10_000_000, bps: 30 }],
      [K.aEgame]: [{ minCents: 200_000, bps: 15 }, { minCents: 2_000_000, bps: 30 }, { minCents: 20_000_000, bps: 45 }],
    },
    settleMode: { [K.aEgame]: 'realtime', [K.aLive]: 'realtime' }, // 阶梯下会被取值层按死成日结
    dailyCapByLevel: [0, 0],
    excluded: [G.excl],
  });
  const beforeTierLive = await bucket(tid, user.id, K.aLive);
  const beforeTierEgame = await bucket(tid, user.id, K.aEgame);
  await settleDailyRebate(tid);
  const tierLive = await bucket(tid, user.id, K.aLive);
  const tierEgame = await bucket(tid, user.id, K.aEgame);
  // 真人:打 1,500,000 → 落第二档 0.2% → 3000;电子:打 500,000 → 落第一档 0.15% → 750。
  // 换成对方的档位表:真人会算成 0.15%(2250)、电子会算成 0.2%(1000)——都不等于期望值。
  check('⑦ 阶梯按场馆:同一玩家当日在真人落第二档(0.2% → 3000)',
    tierLive.rebate - beforeTierLive.rebate === 3000n, `Δ=${tierLive.rebate - beforeTierLive.rebate}`);
  check('⑦ 阶梯按场馆:同一天在电子落第一档(0.15% → 750),两行各定各的档',
    tierEgame.rebate - beforeTierEgame.rebate === 750n, `Δ=${tierEgame.rebate - beforeTierEgame.rebate}`);

  // ⑧ 的后半:切成阶梯之后,原来配着实时的行**不再在下注时计提**(改由日结出)——
  // 那正是「矩阵→阶梯要先拦一下」要防的、玩家能感觉到的变化。
  const beforeRt = await bucket(tid, user.id, K.aEgame);
  await bet(await reload(), user.id, G.a1, 100_000n);
  const afterRt = await bucket(tid, user.id, K.aEgame);
  check('⑧ 切成阶梯之后,原来实时的那一行不再在下注时计提(改成次日结算)',
    afterRt.rebate === beforeRt.rebate, `${beforeRt.rebate}→${afterRt.rebate}`);

  // ⑨′ 阶梯的「今日已打」是**当天实时汇总**,且与第二天真正结算用的那个数**逐位相同**
  //(返水第二期,PRD `2026-09-11-rebate-tiered-phase2` §4 / §8)。
  // ⚠️ 这一段原来只断言「下一档门槛 = 第一档」—— 那恰恰是「今日已打当成 0」时才成立的值,
  //    缺陷在它眼皮底下活了整个第一期。现在断言今日已打 = **手算**的净有效投注。
  //    承重的是「= 手算」那几条:结算与页面共用一个函数,「两边相等」结构上几乎必然成立,抓不到函数本身算错。
  // ⚠️ **自带一个新租户**:上面 ⑥ 跑过 `ensureAutoVenues`,主租户里已有自研 / 彩种的单游戏行,
  //    自研局与六合彩会落到那些行上、而不是这里配了档位的行 —— 手算值就对不上了,而产品没有错。
  {
    const LIVE_SLUG = `${SLUG}-live`;
    const V_IN = autoVenueKey('inhouse', 'inhouse');
    const V_LOT = autoVenueKey('inhouse', 'lottery');
    const t9 = await prisma.tenant.create({ data: { slug: LIVE_SLUG, name: '返水第二期 今日实时汇总 E2E', config: {
      vip: { enabled: true },
      rebate: {
        enabled: true, mode: 'tiered',
        tiers: {
          [K.aLive]: [{ minCents: 100_000, bps: 10 }, { minCents: 1_000_000, bps: 20 }, { minCents: 10_000_000, bps: 30 }],
          [K.aEgame]: [{ minCents: 200_000, bps: 15 }, { minCents: 2_000_000, bps: 30 }, { minCents: 20_000_000, bps: 45 }],
          [K.bEgame]: [{ minCents: 1_000_000, bps: 12 }, { minCents: 3_000_000, bps: 24 }],
          [V_IN]: [{ minCents: 10_000, bps: 5 }, { minCents: 100_000, bps: 8 }],
          [V_LOT]: [{ minCents: 10_000, bps: 5 }],
        },
        dailyCapByLevel: [0], excluded: [G.excl],
      },
      turnoverCoef: { byVenue: {}, byGame: { [G.coef]: 5000 } },
    } } });
    for (const [categoryKey, vendorKey] of [['live', VA], ['egame', VA], ['egame', VB], ['inhouse', 'inhouse'], ['lottery', 'inhouse']] as const) {
      await seedRebateVenue(t9.id, { categoryKey, vendorKey });
    }
    const u9 = await prisma.user.create({ data: { tenantId: t9.id, username: `${LIVE_SLUG}-u`, passwordHash: 'x'.repeat(60) } });
    const now = new Date();
    const tz = tenantTzOffsetMin(t9);
    const todayKey = rebateDateKey(now, tz);
    const pt = (ref: string, gameCode: string, amount: bigint, extra: Record<string, unknown> = {}) =>
      prisma.providerTransaction.create({ data: { provider: PROVIDER, tenantId: t9.id, userId: u9.id, type: 'BET', txRef: `${SLUG}-${ref}`, amount, currency: 'USD', gameCode, createdAt: now, ...extra } });
    await pt('9a', G.live, 600_000n);
    await pt('9a-r', G.live, 100_000n, { type: 'REFUND', referenceTxRef: `${SLUG}-9a` }); // 部分退款
    await pt('9b', G.a1, 1_500_000n);
    await pt('9c', G.excl, 5_000_000n); // 返水排除名单
    await pt('9d', G.coef, 4_000_000n); // 系数 50%
    const round = (bet: bigint, status: 'SETTLED' | 'VOID') => prisma.gameRound.create({ data: {
      tenantId: t9.id, userId: u9.id, game: 'dice', currency: 'USD', betAmount: bet, payoutAmount: 0n, status,
      serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 1, params: {}, result: {}, createdAt: now,
    } });
    await round(30_000n, 'SETTLED');
    await round(50_000n, 'VOID'); // 作废局
    const draw = await prisma.lotteryDraw.create({ data: { tenantId: t9.id, issue: '2099-e2e9', closeAt: now, status: 'SETTLED' } });
    const lb = await prisma.lotteryBet.create({ data: { tenantId: t9.id, userId: u9.id, drawId: draw.id, play: 'tema', option: '01', oddsMilli: 40_000, amountCents: 20_000n, status: 'WON', payoutCents: 0n, settledAt: now, createdAt: now } });
    await prisma.lotteryBet.create({ data: { tenantId: t9.id, userId: u9.id, drawId: draw.id, play: 'tema', option: '02', oddsMilli: 40_000, amountCents: 70_000n, status: 'PENDING', payoutCents: 0n, settledAt: null, createdAt: now } }); // 还没开奖
    // 前置:每一款都真的归得到配了档位的那一行(归不到的话后面全是空转,而配置看起来完全正确)。
    need((await venueOfGame(t9.id, G.live, 'provider'))?.key === K.aLive, `⑨′ ${G.live} 归不到 ${K.aLive}`);
    need((await venueOfGame(t9.id, G.a1, 'provider'))?.key === K.aEgame, `⑨′ ${G.a1} 归不到 ${K.aEgame}`);
    need((await venueOfGame(t9.id, G.coef, 'provider'))?.key === K.bEgame, `⑨′ ${G.coef} 归不到 ${K.bEgame}`);
    need((await venueOfGame(t9.id, 'dice', 'inhouse'))?.key === V_IN, `⑨′ dice 归不到 ${V_IN}`);
    need((await venueOfGame(t9.id, gameCodeFor(lb.play, lb.lotteryCode), 'inhouse'))?.key === V_LOT, `⑨′ 六合彩归不到 ${V_LOT}`);

    // 手算(不经任何产品函数):
    //   真人   = 600,000 − 100,000(部分退款)          = 500,000 → 第 1 档 0.10%;下一档 1,000,000、差 500,000、比例 0.20%
    //   电子 A = 1,500,000(排除名单那 5,000,000 不算)            → 第 1 档 0.15%
    //   电子 B = 4,000,000 × 50%(系数)            = 2,000,000 → 第 1 档 0.12%
    //   自研   = 30,000(作废那 50,000 不算)                      → 第 1 档 0.05%
    //   彩票   = 20,000(没开奖那 70,000 不算)                    → 第 1 档 0.05%,也是最高档
    const WANT = new Map<string, bigint>([[K.aLive, 500_000n], [K.aEgame, 1_500_000n], [K.bEgame, 2_000_000n], [V_IN, 30_000n], [V_LOT, 20_000n]]);
    const WANT_REBATE = new Map<string, bigint>([[K.aLive, 500n], [K.aEgame, 2250n], [K.bEgame, 2400n], [V_IN, 15n], [V_LOT, 10n]]);
    const rowsOf = (v: Awaited<ReturnType<typeof vipCenterView>>) => new Map(v.rebateCategories.flatMap((c) => c.venues).map((r) => [r.venueKey, r]));

    const live = await vipCenterView(t9, { id: u9.id, vipLevel: 0, vipXp: 0n }, { liveTurnover: true });
    check('⑨′ 要了实时数:状态是「算了」', live.rebateLiveStatus === 'ok', live.rebateLiveStatus);
    const lr = rowsOf(live);
    for (const [k, want] of WANT) {
      check(`⑨′ 今日已打 = 手算的净有效投注(${k})`, lr.get(k)?.todayTurnoverCents === want, `实得 ${lr.get(k)?.todayTurnoverCents},应为 ${want}`);
    }
    const aliveRow = lr.get(K.aLive);
    check('⑨′ 真人:第 1 档 0.10%,下一档 $10,000、还差 $5,000、下一档 0.20%',
      aliveRow?.tierIndex === 1 && aliveRow.myRateBps === 10 && aliveRow.nextTierMinCents === 1_000_000
      && aliveRow.toNextTierCents === 500_000n && aliveRow.nextTierBps === 20,
      JSON.stringify({ i: aliveRow?.tierIndex, r: aliveRow?.myRateBps, n: aliveRow?.nextTierMinCents, d: String(aliveRow?.toNextTierCents), b: aliveRow?.nextTierBps }));
    const lotRow = lr.get(V_LOT);
    check('⑨′ 彩票:只有一档且已达到 → 没有下一档(页面说「已到最高档」)',
      lotRow?.tierIndex === 1 && lotRow.nextTierMinCents === null && lotRow.toNextTierCents === null);

    // 没要实时数(VIP 页那一路):次日场馆给空,不给 0。
    const skipped = await vipCenterView(t9, { id: u9.id, vipLevel: 0, vipXp: 0n });
    const sRow = rowsOf(skipped).get(K.aLive);
    check('⑨′ 没要实时数:状态是「没要」,次日场馆今日已打与阶梯比例都是空(不是 0)',
      skipped.rebateLiveStatus === 'skipped' && sRow?.todayTurnoverCents === null && sRow?.myRateBps === null,
      JSON.stringify({ s: skipped.rebateLiveStatus, t: String(sRow?.todayTurnoverCents), r: sRow?.myRateBps }));

    // 游戏页标签:阶梯场馆按真实当前档写;没登录没有「今日已打」可说,不写返水。
    const tagLive = await gameVipTag(t9, G.live, 'provider', { id: u9.id, vipLevel: 0 });
    check('⑨′ 游戏页标签按真实当前档写(真人 0.1%,不是按 0 算的 0%)', !!tagLive?.includes('返水 0.1% 日结·阶梯'), `${tagLive}`);
    const tagGuest = await gameVipTag(t9, G.live, 'provider', null);
    check('⑨′ 游戏页标签:没登录时阶梯场馆不写返水(写 0% 是错的)', !tagGuest?.includes('返水'), `${tagGuest}`);

    // 第二天结算:结算行营业额 = 今天看到的数(逐位相同),返水 = 手算。
    need(rebateDateKey(new Date(), tz) === todayKey, '⑨′ 跑到一半跨过了站点零点 ——「今天」变了,重跑一次即可(不是产品缺陷)');
    await settleDailyRebate(t9.id, new Date(now.getTime() + 24 * 3_600_000));
    const settled = new Map((await prisma.rebateSettlement.findMany({ where: { tenantId: t9.id, userId: u9.id, dateKey: todayKey } })).map((r) => [r.groupKey, r]));
    for (const [k, want] of WANT) {
      const row = settled.get(`dy:${k}`);
      check(`⑨′ 次日结算的营业额 = 今天看到的数 = 手算(${k})`,
        row?.turnoverCents === lr.get(k)?.todayTurnoverCents && row?.turnoverCents === want,
        `结算 ${row?.turnoverCents} / 今天 ${lr.get(k)?.todayTurnoverCents} / 手算 ${want}`);
      check(`⑨′ 次日结算的返水 = 手算(${k})`, row?.rebateCents === WANT_REBATE.get(k), `实得 ${row?.rebateCents},应为 ${WANT_REBATE.get(k)}`);
    }
  }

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
