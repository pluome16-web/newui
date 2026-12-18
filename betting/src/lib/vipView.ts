import 'server-only';
import type { Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { vipEnabled, getVipTiers, rewardWagerCfg, weeklyStipendDay, monthlyStipendDay, birthdayMinSetDays, weeklyEnabled, monthlyEnabled } from './vipConfig';
import { tenantTzOffsetMin } from './tenant';
import { rebateBlockOf, rebateEnabledOf, dailyCapCentsFor, venueRateConfig, rebatePricingOf } from './rebateVenueSpec';
import { loadCategoryMaps } from './gameCategories';
// 「这款游戏算不算流水」的唯一口径 —— 与返水计提、打码推进读同一份(PRD D-3)。
import { coefBpsOf, turnoverCoefOf } from './turnoverCoef';
import { listVenues, venueOfGame } from './venues';
import {
  buildRebateCategories, venueRateRow, rebateDayKeys, rebateDayFigures, withDayRebate, needsLiveTurnover,
  type PlayerRebateCategory, type LiveTurnover,
} from './rebatePlayerView';
import { todayDailyVenueTurnover } from './rebateAccrual';
import { activeBoostOf } from './promoBoost';
import { boostPlayerLine } from './promoBoostSpec';

// bps → 百分比字符串,去掉多余 0(100→"1%", 30→"0.3%", 10000→"100%")。
function fmtPct(bps: number): string {
  return (bps / 100).toFixed(2).replace(/\.?0+$/, '') + '%';
}

/**
 * 游戏详情页头部标签(§3.7③ / PRD §3.6)。
 *
 * ── 经验那一半 2026-09-08(战役 T12)从「显示比例」改成「只提醒不计成长的那一档」──
 * 旧写法是 `经验 100% · 返水 …`。经验改按**有效投注系数**算之后(PRD D-3),
 * 系数与返水、打码是同一个,而**「100%」对玩家没有信息量** —— 绝大多数游戏都是 100%,
 * 一行标签里挂一个恒定值只会把真正要看的返水挤走。
 * PRD §3.5 因此定死:**只在系数为 0 的游戏上显示「本游戏不计成长」** ——
 * 那是唯一一档玩家非知道不可的(打一整晚一点经验都不涨,而页面上什么都不说)。
 *
 * ⚠️ **判据必须与计提侧读同一个函数**(`turnoverCoef`),不许在这里照谓词再拼一遍:
 * 拼错的形态是页面说「不计成长」而后台照涨,或者反过来 —— 两处代码单看都对。
 *
 * ── 返水那一半 2026-09-07(战役 T07)改成**按该游戏归属的场馆取** ────────────
 * 改之前走的是五层继承链(`resolveRebate`),显示的是**所有等级的比例区间**;
 * 现在先 `venueOfGame` 归到恰好一行场馆,再按那一行的价目取**这个玩家自己**的费率:
 * 矩阵取他等级那一格,阶梯取他今日在该场馆已打对应的当前档。
 * 区间不再显示 —— 玩家问的是「我打这个能返多少」,给区间等于让他自己猜落在哪一头。
 *
 * **归不到场馆 / 那一行还没定价 → 整个不显示返水**(fail-closed,与计提侧同向)。
 * 显示一个编出来的数是这次要拆掉的旧默认层的形态。
 *
 * ⚠️ **两个开关是分开的**(PRD D-1,战役 T04):经验那一半归 VIP 总开关,
 * 返水那一半归 `rebate.enabled`。合成一个的话,关掉 VIP 会让返水标签跟着消失,
 * 而返水照常在计提 —— 玩家在游戏页看不到、在返水中心却收得到,两处自相矛盾。
 */
export async function gameVipTag(
  tenant: Tenant,
  gameCode: string,
  kind: 'inhouse' | 'provider',
  user?: { id: string; vipLevel: number } | null,
): Promise<string | null> {
  const parts: string[] = [];

  // **场馆归属解析一次,两半共用**(PRD §0:不许一笔注解析两次)。原来它长在下面返水那一半里,
  // 2026-09-09(T02)提到最前面 —— 系数改按场馆行取价之后,经验那一半也要它。
  //
  // 🔴 **失败档必须是 `undefined`,不是 `null`。** 返水那一半原来写的是 `.catch(() => null)`,
  //    对返水那是对的(归不到 / 查不到,两者都不显示返水);**照抄过来就是资损级的误导**:
  //    系数这一侧 `null` = 「已解析,归不到任何场馆」→ 0 → 玩家页挂「本游戏不计成长」,
  //    而 `undefined` = 「查库失败」→ 100%。一次数据库抖动会让玩家在一款**完全正常**的
  //    游戏上看到「本游戏不计成长」,而后台一切正常。
  //    所以这里拆成两个变量:`venue`(返水那一半用,失败仍当没归到)与
  //    `coefVenueKey`(系数用,失败落 `undefined`)。
  let venue: Awaited<ReturnType<typeof venueOfGame>> = null;
  let coefVenueKey: string | null | undefined;
  try {
    venue = await venueOfGame(tenant.id, gameCode, kind);
    coefVenueKey = venue?.key ?? null;
  } catch {
    venue = null;
    coefVenueKey = undefined;
  }

  // `kind` 这一维经验自己不用(系数只按游戏码取,六合彩由 `venueGameKey` 归并),
  // 但归属解析与返水那一半都要它,所以签名不变。
  if (vipEnabled(tenant) && coefBpsOf(turnoverCoefOf(tenant.config), gameCode, { venueKey: coefVenueKey }) <= 0) {
    parts.push('本游戏不计成长');
  }

  if (rebateEnabledOf(tenant.config)) {
    const block = rebateBlockOf(tenant.config);
    // 只有**启用**的行才算数:`venueOf` 已经跳过禁用行,这里拿到的必然是启用的。
    const cfg = venue ? venueRateConfig(block, venue.key) : null;
    if (venue && cfg) {
      const level = user?.vipLevel ?? 0;
      // 阶梯要「今日在该场馆已打」才定得出档 —— 与返水页读**同一个实时汇总**(返水第二期 PRD §3.6)。
      // 原来读的是已结算的行,次日场馆当天没有行,于是标签一整天写「返水 0%」。
      // **只在阶梯时才算**:等级定价的比例与流水无关,多算一次是白花(游戏页每次打开都服务端直出)。
      // 没登录 / 取不到 → 给空 → 下面整个不显示返水那一半,与「归不到场馆就不显示」同向。
      let turnover: bigint | null = 0n;
      if (cfg.pricing === 'tiered') {
        const live = user ? await todayDailyVenueTurnover(tenant, user.id) : null;
        turnover = live?.status === 'ok' ? live.byVenue.get(venue.key) ?? 0n : null;
      }
      const row = venueRateRow(
        { key: venue.key, name: venue.name, categoryKey: venue.categoryKey, rule: venue.rule, enabled: true },
        block, level, turnover,
      );
      if (row.myRateBps != null) {
        const mode = row.mode === 'realtime' ? '实时' : '日结';
        parts.push(`返水 ${fmtPct(row.myRateBps)} ${mode}${row.pricing === 'tiered' ? '·阶梯' : ''}`);
      }
    }
  }

  return parts.length ? parts.join(' · ') : null;
}

// Player VIP-center read model. Assembles the /api/vip payload from the new config.vip
// model (levels/XP + rewards config) + **返水按场馆定价**(config.rebate + 场馆表)。
// Pure reads.

export interface VipUser { id: string; vipLevel: number; vipXp: bigint }

/**
 * 返水那一块。**VIP 开不开都要算** —— PRD D-1 把返水从 VIP 总开关上摘了下来,
 * 所以「VIP 关着」不再等于「没有返水」:那种租户的玩家照样在计提、照样能领,
 * 比例表也照样该给他看(T04 在返水中心留了这条待办,指名交给 T07)。
 *
 * VIP 未开启时**全员按 VIP0 取值**(PRD §3.3 审查 #12):那种租户的 `User.vipLevel`
 * 不再变动,矩阵取的就是 0 那一列 —— 与计提侧读同一个字段,不另立一套。
 */
async function rebateView(tenant: Tenant, user: VipUser, level: number, wantLive: boolean) {
  const tz = tenantTzOffsetMin(tenant);
  const block = rebateBlockOf(tenant.config);
  const now = new Date();
  // 今天 + 昨天按场馆的结算行(2026-09-11 返水页改版:卡片上的「今日已返 / 昨日返」)。
  // 日期键与合并口径都在纯层(`rebateDayKeys` / `rebateDayFigures`,有单测):
  // 计提行的 `groupKey` 带 `rt:` / `dy:` 前缀,**同一个场馆的两种行要合起来算** ——
  // 一行曾配实时、后改日结时两种行会同日并存,分开算会让「今日已打」比玩家真打的少一截。
  const { today: todayKey, yesterday: yesterdayKey } = rebateDayKeys(now, tz);
  const dayRows = await prisma.rebateSettlement.findMany({
    where: { tenantId: tenant.id, userId: user.id, dateKey: { in: [todayKey, yesterdayKey] } },
    select: { groupKey: true, dateKey: true, turnoverCents: true, rebateCents: true },
  });
  const figures = rebateDayFigures(dayRows, todayKey, yesterdayKey);

  // **行的来源只有这一处**:后台场馆表(PRD §3.6「不另算一套」)。
  // 分类名与玩家顶栏品类条、游戏厅同源(`loadCategoryMaps`),各查各的形态是
  // 同一个厅在两页上有两个名字。任一段取数失败只让这一块空着,不整页失败。
  const [venues, maps, boost] = await Promise.all([
    listVenues(tenant.id).catch(() => []),
    loadCategoryMaps(tenant.id).catch(() => null),
    // 活动加成(批 4b)。**与计提读同一个 `activeBoostOf`** —— 各读各的形态正是
    // PRD §3.3 点名的那一个:页面按原价显示、到账按加成算,玩家看到 0.5% 收到 0.75%。
    // 取不到就按 0(没有加成),与这一块其余取数同一条「任一段失败只让这块空着」。
    activeBoostOf(tenant.id, user.id, 'rebate').catch(() => null),
  ]);
  const categories = (maps?.categories ?? [])
    .filter((c): c is typeof c & { key: string } => !!c.key)
    .map((c) => ({ key: c.key, label: c.label, sortOrder: c.sortOrder }));

  // 次日场馆的「今日已打」(返水第二期 PRD §3.6):**只有要显示比例表的调用方才算**(返水页、360 抽屉)。
  // VIP 页与 AI 客服不显示它却共用这个视图 —— 默认算的话它们每次打开都白付一次汇总。
  // 没有「已定价的次日场馆」时没什么可算(全部实时的等级定价租户),直接给「算了、都是 0」。
  // 不算 / 取不到时次日场馆给空,不给 0(见 `buildRebateCategories` 的 `live`)。
  const live: LiveTurnover = !wantLive
    ? { status: 'skipped' }
    : !needsLiveTurnover(venues, block)
      ? { status: 'ok', byVenue: new Map() }
      : await todayDailyVenueTurnover(tenant, user.id, now);

  return {
    rebateCategories: withDayRebate(buildRebateCategories(venues, categories, block, level, figures.todayTurnover, live, boost?.boostBps ?? 0), figures),
    // 「今日已打」为什么是空:算了 / 没要 / 取不到。页面按它说话,不从空值去猜。
    rebateLiveStatus: live.status,
    // 「进度截至几点」用服务端的取数时刻(PRD §3.3),不用玩家电脑的钟。
    rebateAsOf: now.toISOString(),
    // 加成中时给玩家一句话。**必须写「还剩多少」,不能只写「加成中」**(PRD §3.6)——
    // 额度制下他最想知道的是「我还能多拿多少」,而那个数每天都在变;只说「加成中」的话,
    // 等它某天悄悄没了,他会以为平台偷偷调低了比例。措辞单源 `promoBoostSpec.boostPlayerLine`。
    rebateBoostNote: boost ? boostPlayerLine(boost, new Date()) : null,
    // 「已停止计提」与计提侧读**同一个函数**(PRD D-1)。两处各读各的,就是
    // 「页面说停了、钱照发」或者反过来 —— 而两处代码单看都对。
    rebateAccrualStopped: !rebateEnabledOf(tenant.config),
    // 全站定价模式与本等级的日上限(2026-09-11 返水页改版):返水页顶部条只在阶梯定价时出现、说上限
    //(等级定价那一支原来放 VIP 进度,2026-09-12 用户定删除)。
    // 日上限按**计提侧读的同一个函数**取(`dailyCapCentsFor`),0 = 不限。
    rebatePricing: rebatePricingOf(block),
    dailyRebateCapCents: dailyCapCentsFor(block, level),
    timezoneOffsetMin: tz,
  };
}

/**
 * @param opts.liveTurnover 要不要次日场馆「今日已打」的实时数(返水第二期 PRD §3.6)。
 *   **默认不要** —— 要的人显式说(返水页、360 抽屉)。默认给全量的话,以后新加的调用方忘了关
 *   就会静默多付一次汇总;默认不给,它看到的是一个明摆着的空(状态 `skipped`),而不是一个像真的 0。
 */
export async function vipCenterView(tenant: Tenant, user: VipUser, opts: { liveTurnover?: boolean } = {}) {
  const wantLive = opts.liveTurnover === true;
  // VIP 关着时返水仍然要算(见 `rebateView` 的注释),且按 VIP0 取值。
  if (!vipEnabled(tenant)) {
    return { enabled: false as const, ...(await rebateView(tenant, user, 0, wantLive)) };
  }

  // 日封顶的**存储**已搬到 `config.rebate.dailyCapByLevel`(PRD D-10,战役 T04),
  // 所以这里把每一档的 `dailyRebateCapCents` 覆盖成**真正生效的那个数**。
  // 不覆盖的后果是玩家 VIP 页与 360 抽屉照着 `vip.tiers` 里那个**已经没人读**的旧值显示,
  // 而计提按新值截断 —— 玩家看到「日上限 $50」却在 $30 就不涨了,两处代码单看都对。
  // ⚠️ 覆盖只发生在**读侧**:后台 VIP 表单读的是原始 config(`adminTenantConfigView`),
  // 它要把那一格原样写回去给物化脚本当取值源(见 `VipForm` 文件头)。
  const rebateBlock = rebateBlockOf(tenant.config);
  const tiers = getVipTiers(tenant).map((t) => ({ ...t, dailyRebateCapCents: dailyCapCentsFor(rebateBlock, t.level) }));
  const level = user.vipLevel;
  const xp = user.vipXp;
  const next = tiers.find((t) => t.level === level + 1) ?? null; // levels are 0..n contiguous
  const toNextXpCents = next ? (next.xpThresholdCents > xp ? next.xpThresholdCents - xp : 0n) : null;

  const rw = (k: Parameters<typeof rewardWagerCfg>[1]) => {
    const c = rewardWagerCfg(tenant, k);
    return { wagerX: c.wagerX, expiryDays: c.expiryDays };
  };

  return {
    enabled: true as const,
    level,
    xpCents: xp,
    tiers,
    nextTier: next ? { level: next.level, name: next.name, xpThresholdCents: next.xpThresholdCents } : null,
    toNextXpCents,
    rewardWager: { levelUp: rw('levelUp'), weekly: rw('weekly'), monthly: rw('monthly'), birthday: rw('birthday') },
    stipend: {
      weeklyStipendDay: weeklyStipendDay(tenant),
      monthlyStipendDay: monthlyStipendDay(tenant),
      birthdayMinSetDays: birthdayMinSetDays(tenant),
      // 周/月礼金租户开关(2026-09-05):玩家页与 360 抽屉都从这里读,关着时两边都说「已暂停」。
      weeklyEnabled: weeklyEnabled(tenant),
      monthlyEnabled: monthlyEnabled(tenant),
    },
    ...(await rebateView(tenant, user, level, wantLive)),
  };
}

export type { PlayerRebateCategory };
