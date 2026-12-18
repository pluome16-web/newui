// 批量结算路径的**行为等价**用例(betting_test 专用)。批四 ③(2026-08-25)。
//
// ── 为什么必须有这条 ──────────────────────────────────────────────────────
// 批四把三条发钱任务的取数从"全量拉明细进内存"改成了数据库侧聚合/游标分批:
//   · 日结返水:三个明细源 groupBy 下推(此前 10 万日活时每天要拉数百万行明细);
//   · 推广里程碑:有效邀请数一条 SQL 聚合(此前拉全部推广关系对内存里数);
//   · VIP 周/月礼金:用户遍历改游标分批(此前全租户一次拉完)。
// 这三处**改的是口径的实现**,而它们此前只有源码级守卫 —— 聚合写错(谓词丢了、
// sum 错列、游标丢人)的形态全是**发错钱且零报错**。本用例把每条路径的发放结果
// 钉在手算的期望值上;夹具刻意造了能**区分谓词错误**的形状(见各组注释)。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-settle-batch.ts

import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal, getUserBalance } from '../src/lib/ledger';
import { settleDailyRebate } from '../src/lib/rebateAccrual';
import { sweepReferralMilestones } from '../src/lib/referrals';
import { settleWeeklyStipendAll, backfillLevelUpRewardsAll, grantLevelUpRewards } from '../src/lib/vipRewards';
import { setRewardBudget } from '../src/lib/rewardBudgetAdmin';
import { DEGRADED_OF } from '../src/lib/cronDegraded';
import { seedRebateVenue } from './e2eFixture';
import { autoVenueKey } from '../src/lib/autoVenueSpec';
import { isoWeekday } from '../src/lib/vipPeriods';
import { rebateDateKey } from '../src/lib/rebate';
import { tzOffsetFromConfig } from '../src/lib/tenant';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failedCount = 0;
function check(label: string, cond: boolean, extra = '') {
  if (!cond) { failedCount++; console.error(`✗ ${label}${extra ? ` — ${extra}` : ''}`); process.exitCode = 1; }
  else console.log(`✓ ${label}${extra ? ` — ${extra}` : ''}`);
}

// ── 日结返水那一组用到的三行场馆(2026-09-07 战役 T04)────────────────────────
// 三个明细源各落一行,所以这一组同时是「多场馆分桶」的验收。key 由 `autoVenueKey` 生成,
// 与目录同步自动建出来的那一批同形 —— 夹具自己拼一套 key 的话,断言里那串
// `dy:...` 与线上长得不一样,而那串正是这条用例要钉的东西。
const SB_PROVIDER = 'e2e-sb';
/** 三方那一注的游戏码。**必须在 `ProviderGame` 里真的有一行**,否则厂商键解析不出来。 */
const SB_PROVIDER_CODE = 'e2e-sb:slot1';
const SB_VENUE_DEFS = [
  { categoryKey: 'inhouse', vendorKey: 'inhouse' },      // 自研 dice
  { categoryKey: 'egame', vendorKey: SB_PROVIDER },       // 三方
  { categoryKey: 'lottery', vendorKey: 'inhouse' },       // 六合彩(玩法码并成彩种码后归「彩票」)
] as const;
const SB_VENUES = SB_VENUE_DEFS.map((v) => autoVenueKey(v.vendorKey, v.categoryKey)).sort();

/** 三方那一注的目录行(平台级表,跑完删)。见下面 providerTransaction 那一处的 ⚠️。 */
async function ensureSbCatalogRow() {
  await prisma.providerGame.upsert({
    where: { code: SB_PROVIDER_CODE },
    update: {},
    create: { provider: SB_PROVIDER, code: SB_PROVIDER_CODE, externalCode: 'slot1', name: 'SB Slot(E2E)', category: 'egame' },
  });
}

const yday = new Date(Date.now() - 24 * 3_600_000);
/**
 * 「今天是周几」**必须按租户时区算**,不能按 UTC —— 结算那一侧算的就是租户时区
 *(`settleStipend`:`isoWeekday(rebateDateKey(now, tenantTzOffsetMin(tenant)))`)。
 *
 * ⚠️ 本行原文是 `((new Date().getUTCDay() + 6) % 7) + 1`,注释写着「UTC,租户 tz 默认 0」——
 * **那句话是错的**:`tenantTzOffsetMin` 的默认是 **+480(UTC+8)**(见 `src/lib/tenant.ts`)。
 * 于是每天 **16:00–24:00 UTC**(= 租户时区的 00:00–08:00)这 8 小时里,两边算出的星期差一天,
 * `settleStipend` 第一道闸就早返 → 510 个达标玩家一笔都不发 → 本组两条断言红。
 * 其余 16 小时全绿 —— 典型的「只在一天里的某几个钟头红」,而红的时候完全看不出与时钟有关。
 * 2026-09-10 实撞:CI 那次运行正好落在 16:54 UTC。
 *
 * 取值走产品那两个函数,**不在这里手抄 480** —— 抄一份,默认值哪天改了这里就又错回去。
 */
const isoWeekdayToday = isoWeekday(rebateDateKey(new Date(), tzOffsetFromConfig({})));

async function fund(tenantId: string, userId: string, cents: bigint) {
  await prisma.$transaction(async (tx) => {
    const ua = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId });
    const ext = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, {
      repeatable: 'e2e-settle-batch 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
      tenantId, type: 'DEPOSIT', reference: `seed:${userId}`,
      postings: [{ account: ext, amount: -cents }, { account: ua, amount: cents }],
    });
  });
}

async function cleanup(tenantId: string, userIds: string[]) {
  await prisma.seedState.deleteMany({ where: { userId: { in: userIds } } });
  for (const m of ['notification', 'eventDispatch', 'analyticsEvent', 'rebateSettlement', 'rebateAccrualLog',
    'referralMilestoneAward', 'referralEarning', 'referralDailyEarning', 'rewardGrant', 'vipReward', 'lotteryBet', 'lotteryDraw',
    'providerTransaction', 'depositOrder', 'gameRound', 'riskFlag'] as const) {
    // @ts-expect-error 动态模型名,清理专用
    await prisma[m].deleteMany({ where: { tenantId } });
  }
  await prisma.posting.deleteMany({ where: { journalEntry: { tenantId } } });
  await prisma.journalEntry.deleteMany({ where: { tenantId } });
  await prisma.account.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

// ── 组 1 · 日结返水:groupBy 下推后,数额与手算逐分一致 ──────────────────────
async function groupRebate() {
  const slug = `e2e-sb-rebate-${Date.now()}`;
  const tenant = await prisma.tenant.create({
    data: {
      slug, name: 'SB rebate', config: {
        vip: { enabled: true },
        // 日结 1%(matrix 按 VIP 等级取 bps;玩家是 V0)。
        //
        // ── 2026-09-07(战役 T04):分桶从「哪一层定的价」换成**场馆 key** ──────────
        // 改之前这里配的是 `gamePlane.default`,一个默认层罩住全部三个明细源。
        // 新模型**没有默认行**,而这三源分别落在**三行不同的场馆**上:
        //   · 自研 `dice` → 自研 × 原创
        //   · 三方 `SB_PROVIDER_CODE` → e2e-sb × 电子
        //   · 六合彩 `hk6:tema` → 自研 × 彩票(玩法码先并成彩种码才解析得出「彩票」)
        // 三行**各配 1%**,所以 u1 的合计仍然是 20000 × 1% = 200 —— 这条用例因此
        // 顺带成了**多场馆分桶**的验收:少建任何一行,那一源就未归属、一分不计,合计当场不等 200。
        rebate: {
          mode: 'matrix',
          matrix: Object.fromEntries(SB_VENUES.map((k) => [k, { '0': 100 }])),
          settleMode: Object.fromEntries(SB_VENUES.map((k) => [k, 'daily'])),
          dailyCapByLevel: [0], // 0 = 不限,别让封顶把手算值截掉
        },
      },
    },
  });
  for (const v of SB_VENUE_DEFS) await seedRebateVenue(tenant.id, v);
  await ensureSbCatalogRow();
  const u1 = await prisma.user.create({ data: { tenantId: tenant.id, username: `${slug}-u1`, passwordHash: 'x'.repeat(60) } });
  const u2 = await prisma.user.create({ data: { tenantId: tenant.id, username: `${slug}-u2`, passwordHash: 'x'.repeat(60) } });
  try {
    // u1:自研 2 注(3000+2000)+ 三方 1 注(5000)+ 六合彩 1 注 WON(10000)= 流水 20000 → 返 200
    // u2:只有自研 1 注(7000)→ 返 70
    // **`groupBy` 谓词试金石**:再给 u1 造一注「窗口外」(今天)与一注「非 SETTLED」——
    // 谓词哪怕丢一个条件,u1 的数额就不再是 200,当场红。
    const mkRound = (userId: string, bet: bigint, at: Date, status: 'SETTLED' | 'VOID') =>
      prisma.gameRound.create({ data: { tenantId: tenant.id, userId, game: 'dice', currency: 'USD', betAmount: bet, payoutAmount: 0n, status, serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 1, params: {}, result: {}, createdAt: at } });
    await mkRound(u1.id, 3000n, yday, 'SETTLED');
    await mkRound(u1.id, 2000n, yday, 'SETTLED');
    await mkRound(u1.id, 9999n, new Date(), 'SETTLED'); // 窗口外:今天
    await mkRound(u1.id, 8888n, yday, 'VOID');          // 非 SETTLED
    await mkRound(u2.id, 7000n, yday, 'SETTLED');
    // gameCode 必须给:无游戏码的三方行会被日结跳过(那是产品行为 —— 归不了组就不知道费率)
    // ⚠️ **gameCode 必须是目录里真的有的那个码**(2026-09-07 战役 T04):三方那一路的厂商键
    // 取自 `ProviderGame.vendorCode ?? provider`,目录里没有这一行 → 厂商键 undefined →
    // 归不到场馆 → 一分不计提,而配置看起来完全正确。改之前这里写的是 `'dice'`(自研的码),
    // 旧模型有默认层兜着所以照样算;新模型下它会静默漏掉这 5000。
    await prisma.providerTransaction.create({ data: { provider: SB_PROVIDER, tenantId: tenant.id, userId: u1.id, type: 'BET', txRef: `${slug}-pt1`, amount: 5000n, currency: 'USD', gameCode: SB_PROVIDER_CODE, createdAt: yday } });
    const draw = await prisma.lotteryDraw.create({ data: { tenantId: tenant.id, issue: '2099-001', closeAt: yday, status: 'SETTLED' } });
    await prisma.lotteryBet.create({ data: { tenantId: tenant.id, userId: u1.id, drawId: draw.id, play: 'tema', option: '01', oddsMilli: 40_000, amountCents: 10_000n, status: 'WON', payoutCents: 0n, settledAt: yday, createdAt: yday } });

    const r1 = await settleDailyRebate(tenant.id);
    const sum = async (uid: string) => (await prisma.rebateSettlement.aggregate({ _sum: { rebateCents: true }, where: { tenantId: tenant.id, userId: uid } }))._sum.rebateCents ?? 0n;
    check('返水:u1 三源合计 20000×1% = 200(窗口外与 VOID 不计)', (await sum(u1.id)) === 200n, `${await sum(u1.id)}`);
    check('返水:u2 单源 7000×1% = 70', (await sum(u2.id)) === 70n, `${await sum(u2.id)}`);
    check('返水:参与结算的用户数 = 2', r1.users === 2, `${r1.users}`);
    await settleDailyRebate(tenant.id);
    check('返水:重跑幂等,不翻倍', (await sum(u1.id)) === 200n && (await sum(u2.id)) === 70n);
    // **分桶键真的是场馆 key**(战役 T04 的主验收点):u1 的 200 分散在三行不同的场馆上,
    // 只断言合计的话,三源全落进同一个桶(比如有人把默认层建回来)也照样是 200。
    const buckets = await prisma.rebateSettlement.findMany({
      where: { tenantId: tenant.id, userId: u1.id }, select: { groupKey: true }, orderBy: { groupKey: 'asc' },
    });
    check('返水:u1 的三源各落各的场馆桶(分桶键 = dy: + 场馆 key)',
      JSON.stringify(buckets.map((b) => b.groupKey)) === JSON.stringify(SB_VENUES.map((k) => `dy:${k}`).sort()),
      JSON.stringify(buckets.map((b) => b.groupKey)));
  } finally {
    await cleanup(tenant.id, [u1.id, u2.id]);
    await prisma.providerGame.deleteMany({ where: { code: SB_PROVIDER_CODE } }).catch(() => {});
  }
}

// ── 组 1b · 日结按「结算那一刻的等级」取费率与日封顶(矩阵模式,2026-09-10 T105)──
//
// 组 1 全组只有一个等级(V0)、矩阵只配 `{'0':100}` 一格,所以「按等级取费率」这一维在
// 日结这条路上**从来没被端到端验过** —— 把 `settleDailyRebateForDate` 里读等级那一处
// 改成恒读 0,全量单测与本脚本照样全绿(T105 开工时实测)。
//
// 日结读的是**结算那一刻**的 `User.vipLevel`,实时读的是**下注那一刻**的 —— 两条故意不同
// (PRD「不动等级取自计提时刻」)。玩家白天升级,当天两段各按各的。写错的形态是金额悄悄差一截:
// 不报错、不缺行、账目自洽。三条断言各钉一件事,**不许合并成一条「金额对」**:
//   ① 同一次日结里,生来不同级的两个玩家各按各的档 —— 验「等级这一维被读了」;
//   ② 下注时 V0、**结算前**升到 V2 的玩家按 V2 结 —— 验「**什么时候**读的」。
//      少了它,①用「两个玩家生来就不同级」也能绿,而那验不出读等级的时刻;
//   ③ 日封顶同样按结算那一刻的等级取(费率与封顶是两处独立的读,各自会错)。
// 金额刻意取成「读错等级就落在另一个可辨认的数上」,失败文案据此说出读到的是哪一档。
const LV_VENUE_DEF = { categoryKey: 'inhouse', vendorKey: 'inhouse' } as const; // 自研 dice 归这一行
const LV_BPS = { 0: 50, 2: 200 } as const;         // V0 = 0.5% · V2 = 2%
// 日封顶(分):V0 $4 · V1 $5 · V2 $6。**最低一档也高于 ①② 的毛额(最多 200)** ——
// 否则封顶读错时 ①② 会跟着红,三条就不再各钉一件事(T105 证伪时实撞:第一版取 100/200/300,
// 把封顶改读 V0 之后 ①②③ 一起红,①② 的失败文案还说「不对应任何一档」)。
const LV_CAP = [400, 500, 600] as const;
async function groupRebateByLevel() {
  const slug = `e2e-sb-rblv-${Date.now()}`;
  const venueKey = autoVenueKey(LV_VENUE_DEF.vendorKey, LV_VENUE_DEF.categoryKey);
  const tenant = await prisma.tenant.create({
    data: {
      slug, name: 'SB rebate by level', config: {
        vip: { enabled: true },
        rebate: {
          mode: 'matrix',
          matrix: { [venueKey]: { '0': LV_BPS[0], '2': LV_BPS[2] } },
          settleMode: { [venueKey]: 'daily' },
          // 真配三档(`[0]` 是「不限」,那样 ③ 什么都验不出来)。V1 不参与,只为让下标对得上等级。
          dailyCapByLevel: [...LV_CAP],
        },
      },
    },
  });
  const mkUser = (name: string, vipLevel: number) =>
    prisma.user.create({ data: { tenantId: tenant.id, username: `${slug}-${name}`, passwordHash: 'x'.repeat(60), vipLevel } });
  const mkRound = (userId: string, bet: bigint) =>
    prisma.gameRound.create({ data: { tenantId: tenant.id, userId, game: 'dice', currency: 'USD', betAmount: bet, payoutAmount: 0n, status: 'SETTLED', serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 1, params: {}, result: {}, createdAt: yday } });
  const levelOf = async (userId: string) => (await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { vipLevel: true } })).vipLevel;
  const sum = async (userId: string) => (await prisma.rebateSettlement.aggregate({ _sum: { rebateCents: true }, where: { tenantId: tenant.id, userId } }))._sum.rebateCents ?? 0n;
  /** 实得额反推「读到的是哪一档」,让失败文案直接说出是等级那一维错了,而不是只甩一个金额不等。 */
  const which = (got: bigint, byLevel: Record<string, bigint>) => {
    const hit = Object.entries(byLevel).filter(([, v]) => v === got).map(([k]) => k);
    return `实得 ${got}${hit.length ? `,等于「${hit.join(' / ')}」的结果` : ',不对应任何一档'}`;
  };
  const userIds: string[] = [];
  try {
    await seedRebateVenue(tenant.id, LV_VENUE_DEF);
    const T = 10_000n;     // ①② 每人流水 $100:V0 → 50 · V2 → 200,低于任何一档封顶(最低 400)
    const TD = 50_000n;     // ③ 流水 $500:V2 费率毛额 1000,超过 V0 / V2 两档封顶,于是实得 = 封顶本身
    const uA = await mkUser('a', 0);  // ① 生来 V0
    const uB = await mkUser('b', 2);  // ① 生来 V2
    const uC = await mkUser('up', 0); // ② 下注时 V0,结算前升 V2
    const uD = await mkUser('cap', 0); // ③ 下注时 V0,结算前升 V2
    userIds.push(uA.id, uB.id, uC.id, uD.id);
    await mkRound(uA.id, T);
    await mkRound(uB.id, T);
    await mkRound(uC.id, T);
    await mkRound(uD.id, TD);

    // 夹具自检:下注落库时 uC / uD 确实是 V0 —— 否则 ② ③ 验的就不是「升级之后」。
    check('按等级·夹具:下注时 uC / uD 都是 V0', (await levelOf(uC.id)) === 0 && (await levelOf(uD.id)) === 0);
    // 「结算前升级」:只改物化等级(生产上升级落的就是这一列),不碰注单。
    await prisma.user.updateMany({ where: { tenantId: tenant.id, id: { in: [uC.id, uD.id] } }, data: { vipLevel: 2 } });
    check('按等级·夹具:结算前 uC / uD 已是 V2', (await levelOf(uC.id)) === 2 && (await levelOf(uD.id)) === 2);

    await settleDailyRebate(tenant.id);

    const rate = (t: bigint, bps: number) => (t * BigInt(bps)) / 10_000n;
    // ① 10000 × 0.5% = 50 · 10000 × 2% = 200
    const gotA = await sum(uA.id); const gotB = await sum(uB.id);
    const expA = rate(T, LV_BPS[0]); const expB = rate(T, LV_BPS[2]);
    check('按等级 ①:同一次日结,V0 按 0.5%、V2 按 2%(同额流水 $100 → 50 / 200)',
      gotA === expA && gotB === expB,
      `uA ${which(gotA, { 'V0 费率': expA, 'V2 费率': expB })};uB ${which(gotB, { 'V0 费率': expA, 'V2 费率': expB })}`);
    // ② 同样 10000,结算那一刻是 V2 → 200;若读成下注时的 V0 → 50
    const gotC = await sum(uC.id);
    check('按等级 ②:下注时 V0、结算前升到 V2 → 按 V2 的 2% 结(200),不是下注时 V0 的 0.5%(50)',
      gotC === expB,
      `${which(gotC, { '结算时 V2 费率': expB, '下注时 V0 费率 —— 等级取的不是结算那一刻': expA })}`);
    // ③ 50000 × 2% = 1000 → 截到 V2 封顶 600;封顶若读成 V0 → 400;费率若读成 V0 → 250(未触顶)
    const gotD = await sum(uD.id);
    const capV2 = BigInt(LV_CAP[2]); const capV0 = BigInt(LV_CAP[0]);
    check('按等级 ③:日封顶按结算那一刻的 V2 取($6 = 600),不是下注时 V0 的 $4(400)',
      gotD === capV2,
      `${which(gotD, {
        '结算时 V2 封顶': capV2,
        '下注时 V0 封顶 —— 封顶取的不是结算那一刻的等级': capV0,
        'V0 费率未触顶 —— 这一条错在费率那一维,不在封顶': rate(TD, LV_BPS[0]),
      })}`);
  } finally {
    // 收尾挂在「跑完」上:红了也清,别把夹具留给共用 betting_test 的别的会话。场馆行随租户级联删除。
    await cleanup(tenant.id, userIds);
  }
}

// ── 组 2 · 推广里程碑:SQL 聚合后,「有效邀请」的谓词一个都不能丢 ─────────────
async function groupMilestone() {
  const slug = `e2e-sb-ms-${Date.now()}`;
  const tenant = await prisma.tenant.create({
    data: {
      slug, name: 'SB milestone', config: {
        // 两档阈值是**谓词试金石**。2026-09-17 起有效邀请 = 累计到账充值 ≥ X **且** 一级累计有效投注 ≥ Y
        // (投注取按天佣金明细),并且新规则要已起算(没起算里程碑暂停)。4 个下线里只有 2 个两条都满足:
        // 谓词正确 → 只发 2 档;丢了充值条件(k2 未到账)或丢了投注条件(k3 投注差 1 分)→ 数到 3,两档都发,红;
        // 谓词过严(一个都数不到)→ 一档都不发,红。
        loyalty: {
          referralMilestones: [{ invites: 2, rewardCents: 500 }, { invites: 3, rewardCents: 700 }],
          referralTurnoverSince: new Date(Date.now() - 86_400_000).toISOString(),
          referralMinDepositCents: 1000, referralMinTurnoverCents: 5000,
        },
      },
    },
  });
  const referrer = await prisma.user.create({ data: { tenantId: tenant.id, username: `${slug}-r`, passwordHash: 'x'.repeat(60) } });
  const kids: string[] = [];
  for (let i = 0; i < 4; i++) {
    const k = await prisma.user.create({ data: { tenantId: tenant.id, username: `${slug}-k${i}`, passwordHash: 'x'.repeat(60), referredById: referrer.id } });
    kids.push(k.id);
    if (i !== 2) { // k0/k1/k3 有 CREDITED 充值;k2 只有一张 CREATED(未到账)—— 也不许被算进
      await prisma.depositOrder.create({ data: { tenantId: tenant.id, userId: k.id, method: 'CRYPTO', channel: 'e2e', status: 'CREDITED', requestedCurrency: 'USDT', requestedAmount: '10', creditedUsdCents: 1000n } });
    } else {
      await prisma.depositOrder.create({ data: { tenantId: tenant.id, userId: k.id, method: 'CRYPTO', channel: 'e2e', status: 'CREATED', requestedCurrency: 'USDT', requestedAmount: '10' } });
    }
    // 一级有效投注:k0/k1/k2 各 $50(达 Y);k3 差 1 分 —— 充值够、投注不够,也不许被算进
    await prisma.referralDailyEarning.create({
      data: {
        tenantId: tenant.id, referrerId: referrer.id, refereeId: k.id, dateKey: '2026-09-16', level: 1, currency: 'USD',
        venueKey: 'rt:e2e', venueName: 'E2E 场馆', categoryKey: 'inhouse',
        turnoverCents: i === 3 ? 4999n : 5000n, ratePerWanCents: 0, baseCents: 0n, amountCents: 0n, zeroReason: 'no_rate',
      },
    });
  }
  try {
    const r = await sweepReferralMilestones();
    const awards = await prisma.referralMilestoneAward.findMany({ where: { tenantId: tenant.id }, select: { threshold: true, amountCents: true } });
    check('里程碑:恰好解锁 2 邀档(未到账的 k2、投注差 1 分的 k3 都不算有效邀请)', awards.length === 1 && awards[0].threshold === 2, JSON.stringify(awards.map((a) => a.threshold)));
    check('里程碑:金额对', awards[0]?.amountCents === 500n, `${awards[0]?.amountCents}`);
    check('里程碑:本轮 failed=0', r.failed === 0, `${r.failed}`);
    await sweepReferralMilestones();
    check('里程碑:重跑不重复发', (await prisma.referralMilestoneAward.count({ where: { tenantId: tenant.id } })) === 1);
  } finally {
    await cleanup(tenant.id, [referrer.id, ...kids]);
  }
}

// ── 组 3 · VIP 周礼金:游标分批(500/批)跨批不丢人、不重复 ─────────────────
async function groupStipend() {
  const slug = `e2e-sb-vip-${Date.now()}`;
  const N = 510; // 跨过一个批边界(500)—— 游标 off-by-one 的经典丢人处正是第 501 个
  // 2026-09-05 双门槛:门槛 0 = 不启用(两条都 0 = 恒不发),所以夹具要给一条真门槛并让每个人过它 ——
  // 这里用充值门槛 $1 + 每人一笔昨天到账的 $1 充值单(经验那条走下注行,造 510 人的注单太重)。
  const tier = (level: number, weekly: number) => ({
    level, name: `V${level}`, xpThresholdCents: 0, levelUpCents: 0, weeklyCents: weekly, monthlyCents: 0,
    birthdayCents: 0, weeklyXpThresholdCents: 0, weeklyDepositCents: 100, monthlyXpThresholdCents: 0, monthlyDepositCents: 0, dailyRebateCapCents: 0,
  });
  const tenant = await prisma.tenant.create({
    data: {
      slug, name: 'SB vip', config: {
        vip: { enabled: true, weeklyStipendDay: isoWeekdayToday, tiers: [tier(0, 0), tier(1, 100)] },
      },
    },
  });
  const userIds: string[] = [];
  try {
    await prisma.user.createMany({
      data: Array.from({ length: N }, (_x, i) => ({
        tenantId: tenant.id, username: `${slug}-v${i}`, passwordHash: 'x'.repeat(60), vipLevel: 1,
      })),
    });
    userIds.push(...(await prisma.user.findMany({ where: { tenantId: tenant.id }, select: { id: true } })).map((u) => u.id));
    await prisma.depositOrder.createMany({
      data: userIds.map((userId) => ({
        tenantId: tenant.id, userId, method: 'CRYPTO' as const, channel: 'e2e-sb', requestedCurrency: 'USDT', requestedAmount: '1',
        status: 'CREDITED' as const, creditedUsdCents: 100n, creditedAt: yday,
      })),
    });

    await settleWeeklyStipendAll();
    const got = await prisma.vipReward.count({ where: { tenantId: tenant.id, type: 'WEEKLY' } });
    check(`周礼金:${N} 个达标用户(跨过 500 批边界)每人恰好一笔`, got === N, `${got}(丢 ${N - got})`);
    await settleWeeklyStipendAll();
    const again = await prisma.vipReward.count({ where: { tenantId: tenant.id, type: 'WEEKLY' } });
    check('周礼金:重跑不翻倍(幂等锚仍在)', again === N, `${again}`);
  } finally {
    await cleanup(tenant.id, userIds);
  }
}


// ── 组 4 · 升级礼金补发巡检(2026-09-05 盘点 #2)────────────────────────────
//
// 升级礼金是四件套里唯一**一次性**的:等级先落库、礼金后发(post-commit best-effort),
// 礼金那一步失败被吞掉之后,下一次会因为「等级已经是目标值」直接短路 —— **永久丢失**。
// 周/月/生日靠每小时 tick 自愈,它没有自愈路径,所以补了这条巡检。
//
// 夹具刻意造了三个**能区分口径错误**的形状(少一个,写错的实现照样全绿):
//   · **0 档配了升级礼金** —— 即时路径遍历 `(fromLevel, toLevel]`、玩家从 0 起步,
//     所以 L0 永远发不出去。巡检若不跳过 0 档,**全站每个玩家白拿一笔**。
//   · **有一档礼金为 0**(V2)—— 不该发,也不该因为"缺这一档"而被当成漏发反复重试。
//   · **等级高过等级表**(uD 是 V5,表只到 V3)—— `tierAt` 对表外等级是向下夹取,
//     照 `1..vipLevel` 循环的话会按顶档金额补出 L4/L5 两笔**运营已经删掉的档位**。
async function groupLevelUpBackfill() {
  const slug = `e2e-sb-lvup-${Date.now()}`;
  const tier = (level: number, up: number) => ({
    level, name: `V${level}`, xpThresholdCents: level * 1000, levelUpCents: up, weeklyCents: 0,
    monthlyCents: 0, birthdayCents: 0, weeklyXpThresholdCents: 0, weeklyDepositCents: 0, monthlyXpThresholdCents: 0, monthlyDepositCents: 0, dailyRebateCapCents: 0,
  });
  const tenant = await prisma.tenant.create({
    data: {
      slug, name: 'SB levelup', config: {
        // V0 也配了礼金(试金石:它永远不该发出去);V2 的礼金是 0(试金石:不该发)。
        // `levelUp.wagerX: 0` = 免打码直入余额 —— **默认是 1**(建锁定奖金),
        // 那条路余额不动,本组要断言的「钱真的到账」就断不出来(第一版就这么写的,当场红)。
        vip: {
          enabled: true, tiers: [tier(0, 500), tier(1, 100), tier(2, 0), tier(3, 300)],
          rewards: { levelUp: { wagerX: 0 } },
        },
      },
    },
  });
  const mkUser = (name: string, vipLevel: number) =>
    prisma.user.create({ data: { tenantId: tenant.id, username: `${slug}-${name}`, passwordHash: 'x'.repeat(60), vipLevel } });
  const userIds: string[] = [];
  try {
    const uA = await mkUser('a', 3); // 一笔没发过 → 该补 L1($1)+ L3($3);L2 礼金为 0 不发
    const uB = await mkUser('b', 3); // 已有 L1 → 只该补 L3
    const uC = await mkUser('c', 0); // V0 → 一笔都不该有(哪怕 0 档配了 $5)
    const uD = await mkUser('d', 5); // 等级高过表(表只到 V3)→ 只该补 L1+L3,不许有 L4/L5
    userIds.push(uA.id, uB.id, uC.id, uD.id);
    await prisma.vipReward.create({
      data: { tenantId: tenant.id, userId: uB.id, type: 'LEVEL_UP', periodKey: 'L1', tierLevel: 1, amountCents: 100n },
    });

    const r1 = await backfillLevelUpRewardsAll();
    const keysOf = async (userId: string) => (await prisma.vipReward.findMany({
      where: { tenantId: tenant.id, userId, type: 'LEVEL_UP' }, select: { periodKey: true },
    })).map((r) => r.periodKey).sort().join(',');

    check('补发:等级已升但礼金没发的玩家被补上(L2 礼金为 0,不发)', await keysOf(uA.id) === 'L1,L3', await keysOf(uA.id));
    check('补发:已经发过的那一档不重发,只补缺的', await keysOf(uB.id) === 'L1,L3', await keysOf(uB.id));
    check('**不误发:0 档配了礼金也永远不发**(即时路径发不出 L0,巡检也不许)', await keysOf(uC.id) === '', await keysOf(uC.id));
    check('**不误发:等级高过等级表时不补表外档位**(缩表后运营已删的档位)', await keysOf(uD.id) === 'L1,L3', await keysOf(uD.id));
    check('补发:granted 计数与真实新增笔数一致', r1.granted === 5, `granted=${r1.granted}`);
    check('补发:这一轮没有逐项失败', r1.itemErrors === 0 && r1.tenantErrors === 0, JSON.stringify(r1));

    // 钱真的到账了(免打码 → EXTERNAL→USER 直入余额):uA 拿 $1 + $3。
    check('补发:钱真的进了余额,不只是登记了一行', await getUserBalance(uA.id, tenant.id, 'USD') === 400n,
      String(await getUserBalance(uA.id, tenant.id, 'USD')));

    // 幂等 ①:同一天连跑两轮不重发。
    const r2 = await backfillLevelUpRewardsAll();
    const total = await prisma.vipReward.count({ where: { tenantId: tenant.id, type: 'LEVEL_UP' } });
    // 6 行 = uA 两笔 + uB 两笔(其中 L1 是夹具预置的)+ uD 两笔;granted 只数**新增**的 5 笔。
    check('幂等:同一天连跑两轮不重发', r2.granted === 0 && total === 6, `granted=${r2.granted} total=${total}`);

    // 幂等 ②:与**即时路径并发**不重发(两边共用 `L{level}` 唯一键)。
    // 造一个新玩家,让巡检与 `grantLevelUpRewards` 同时跑同一档。
    const uE = await mkUser('e', 3);
    userIds.push(uE.id);
    await Promise.all([backfillLevelUpRewardsAll(), grantLevelUpRewards(tenant, uE.id, 0, 3)]);
    check('幂等:与即时路径并发也不重发(共用 L{level} 唯一键)',
      await keysOf(uE.id) === 'L1,L3', await keysOf(uE.id));
  } finally {
    await cleanup(tenant.id, userIds);
  }
}

// ── 组 5 · 补发失败要留痕、要报黄(2026-09-05 盘点 #5)──────────────────────
//
// 这条兜底任务**自己**静默失败的代价是「兜底也没了」:玩家等级涨了、礼金永久不到账,
// 而它没有任何其它自愈路径。所以逐人失败必须计数,并且判据要把它读出来。
async function groupBackfillFailureSignal() {
  const slug = `e2e-sb-lvup-fail-${Date.now()}`;
  const tenant = await prisma.tenant.create({
    data: {
      slug, name: 'SB levelup fail', config: {
        vip: {
          enabled: true,
          tiers: [{ level: 0, name: 'V0', xpThresholdCents: 0, levelUpCents: 0, weeklyCents: 0, monthlyCents: 0, birthdayCents: 0, dailyRebateCapCents: 0 },
            { level: 1, name: 'V1', xpThresholdCents: 1000, levelUpCents: 100, weeklyCents: 0, monthlyCents: 0, birthdayCents: 0, dailyRebateCapCents: 0 }],
        },
      },
    },
  });
  const userIds: string[] = [];
  try {
    const u = await prisma.user.create({ data: { tenantId: tenant.id, username: `${slug}-u`, passwordHash: 'x'.repeat(60), vipLevel: 1 } });
    userIds.push(u.id);

    // 注入真实的发放失败:把机制预算压到 0 → `checkBudget` 抛 RewardBudgetError。
    // 这与生产上"升级礼金发不出去"是同一条路径(即时路径正是在这里 `.catch(() => {})` 吞掉的)。
    await setRewardBudget(tenant.id, 'mech:vip', 0n);
    const bad = await backfillLevelUpRewardsAll();
    check('失败留痕:逐人失败计进了 itemErrors(不再静默)', bad.itemErrors >= 1, JSON.stringify(bad));
    check('失败留痕:首例错误说得出是预算', /预算/.test(bad.firstItemError ?? ''), String(bad.firstItemError));
    check('失败留痕:钱确实没发出去(事务整体回滚,不留半行)',
      (await prisma.vipReward.count({ where: { tenantId: tenant.id } })) === 0);

    // 判据要把它读出来 —— 服务状况页那一行必须变黄。
    const msg = DEGRADED_OF['vip-levelup-backfill']?.(bad) ?? null;
    check('失败报黄:服务状况页那一行不再是绿的', msg !== null, String(msg));
    check('失败报黄:文案说得出后果(该拿的没拿到)', /没拿到/.test(msg ?? ''), String(msg));

    // 预算补上之后,下一轮把这笔补出来 —— 证明它**没有被永久丢掉**。
    await setRewardBudget(tenant.id, 'mech:vip', 1_000_000n);
    const good = await backfillLevelUpRewardsAll();
    check('预算补上后下一轮把钱补出来(这正是 #2 要修的:原来永久丢失)',
      good.granted >= 1 && (await prisma.vipReward.count({ where: { tenantId: tenant.id } })) === 1,
      `granted=${good.granted}`);
    check('恢复之后这一轮不许再黄(正常的不许黄)', DEGRADED_OF['vip-levelup-backfill']?.(good) === null);
  } finally {
    await prisma.rewardBudget.deleteMany({ where: { tenantId: tenant.id } });
    await cleanup(tenant.id, userIds);
  }
}

async function main() {
  await groupRebate();
  await groupRebateByLevel();
  await groupMilestone();
  await groupStipend();
  await groupLevelUpBackfill();
  await groupBackfillFailureSignal();
  console.log(failedCount ? `\n批量结算行为 E2E:${failedCount} 条失败\n` : '\n批量结算行为 E2E:全部通过\n');
}

main().then(() => process.exit(process.exitCode ?? 0)).catch((e) => { console.error(e); process.exit(1); });
