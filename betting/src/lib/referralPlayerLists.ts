import 'server-only';
import type { Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { fromMinorUnits, ACCOUNT_CURRENCY } from './money';
import { tenantTzOffsetMin } from './tenant';
import { dayKeyInTz } from './analyticsSpec';
import { shiftDayKey } from './promoStatsSpec';
import { effectiveInviteeIds } from './referrals';
import { NET_TXN_TYPES, bucketsOf, stakeForCommissionCents } from './providerTxnNet';
import { loadCategoryMaps, categoryLabel } from './gameCategories';

/**
 * 玩家推广页那两张明细表(已邀请用户 · 佣金明细)的**读侧**,按页取。
 *
 * ── 为什么要改(2026-09-11,返佣盘点 #6)────────────────────────────────────
 * 两张表原来各 `take: 50`,页面写着「只显示最近 50 条」—— 说是说了,但第 51 条之后的
 * 推广人**自己的钱的记录**在任何地方都看不到,而他拿着页面找运营对账时,运营那边也只有最近 200 条。
 * 现在是游标分页:首屏取第一页,「加载更多」一页一页往后取,**能翻到底**。
 *
 * **只有一份实现**:推广页接口出首屏、`/api/account/referrals/list` 出后面的页,都调这里 ——
 * 各写一遍的形态是「首屏是一个口径、翻页后是另一个」,而两处单看都对。
 */

/** 每页多少条。**不是上限** —— 「加载更多」可以一直翻到底。 */
export const REFERRAL_LIST_PAGE = 50;

/** 下线用户名脱敏:推广人只看得到前两位。 */
function maskName(name: string): string {
  if (!name) return '***';
  if (name.length <= 2) return name[0] + '*';
  return name.slice(0, 2) + '***';
}

/**
 * 佣金明细 —— **按天一行**(PO 2026-09-17 选 9A),点开看各游戏大类。只列有佣金(金额 > 0)的天。
 * `cursor` 是上一页最后一天的 dateKey(YYYY-MM-DD,字典序即时间序)。
 * 旧规则的逐局明细不在玩家页展示(累计佣金仍含旧的,见 `referralLifetimeTotals`),PRD §3.8。
 */
export async function referralDailyEarningsPage(tenantId: string, referrerId: string, cursor: string | null) {
  const where = { tenantId, referrerId, currency: ACCOUNT_CURRENCY, amountCents: { gt: 0n } };
  const days = await prisma.referralDailyEarning.groupBy({
    by: ['dateKey'],
    where: { ...where, ...(cursor ? { dateKey: { lt: cursor } } : {}) },
    _sum: { amountCents: true },
    orderBy: { dateKey: 'desc' },
    take: REFERRAL_LIST_PAGE + 1,
  });
  const page = days.slice(0, REFERRAL_LIST_PAGE);
  // 当天下线的**净有效投注**(手机版那一行「下线有效投注」,2026-09-22 设计稿)。
  // ⚠️ 这一份**刻意不带 `amountCents > 0` 这道滤网**,与上面取「哪几天」的查询不同:
  //    有佣金为 0 的行(`zeroReason`:封顶 / 无比例 / 不算有效 / 推广人不活跃),
  //    那些投注**确实发生了**。按 amount>0 去求和会写出一个比真实投注小的数,
  //    玩家拿它对账时对不上的是**投注额**本身 —— 那比「佣金比预期少」更像我方在藏数。
  //    封顶之类的解释由比例表那一页的规则说明承担。
  // 读的是与计佣同一张表的 `turnoverCents`,页面不另算(各算一遍就是分佣纠纷)。
  const dayKeys = page.map((d) => d.dateKey);
  const [cats, turnovers, maps] = page.length
    ? await Promise.all([
      prisma.referralDailyEarning.groupBy({
        by: ['dateKey', 'categoryKey'],
        where: { ...where, dateKey: { in: dayKeys } },
        _sum: { amountCents: true },
      }),
      prisma.referralDailyEarning.groupBy({
        by: ['dateKey'],
        where: { tenantId, referrerId, currency: ACCOUNT_CURRENCY, dateKey: { in: dayKeys } },
        _sum: { turnoverCents: true },
      }),
      loadCategoryMaps(tenantId),
    ])
    : [[], [], null] as const;
  const turnoverByDay = new Map(turnovers.map((t) => [t.dateKey, t._sum.turnoverCents ?? 0n]));
  const byDay = new Map<string, { key: string; label: string; cents: bigint }[]>();
  for (const c of cats) {
    const list = byDay.get(c.dateKey) ?? [];
    list.push({ key: c.categoryKey, label: categoryLabel(maps, c.categoryKey), cents: c._sum.amountCents ?? 0n });
    byDay.set(c.dateKey, list);
  }
  return {
    items: page.map((d) => ({
      dateKey: d.dateKey,
      amount: fromMinorUnits(d._sum.amountCents ?? 0n, ACCOUNT_CURRENCY),
      turnoverUsd: fromMinorUnits(turnoverByDay.get(d.dateKey) ?? 0n, ACCOUNT_CURRENCY),
      byCategory: (byDay.get(d.dateKey) ?? [])
        .sort((x, y) => (x.cents > y.cents ? -1 : x.cents < y.cents ? 1 : 0))
        .map((c) => ({ key: c.key, label: c.label, amount: fromMinorUnits(c.cents, ACCOUNT_CURRENCY) })),
    })),
    nextCursor: days.length > REFERRAL_LIST_PAGE ? page[page.length - 1].dateKey : null,
  };
}

/**
 * 佣金「本月 / 昨日」两个数(手机版佣金明细那张卡,2026-09-22 设计稿)。
 *
 * **两个都按租户时区的自然日 / 自然月算,不按服务器时区** —— `dateKey` 本身就是
 * 「结算日(租户时区)」,拿服务器的今天去比,跨时区租户会整天错位。
 * ⚠️ 「昨日」**不许拿明细第一行顶替**:那一行是「最近有佣金的一天」,很可能不是昨天
 * (昨天没佣金时它是前天甚至上周),而标签写着「昨日」。宁可显示 $0.00,也不写一个别的日子的钱。
 */
// `tenant` 可能取不到(数据异常)。那时**不猜**:两个数给 0、标记一律不打 ——
// 猜出来的「有效」与「本月」比空着更糟,玩家会照着它算账。
export async function referralEarningsSummary(tenant: Tenant | null, referrerId: string) {
  if (!tenant) return { monthUsd: '0', yesterdayUsd: '0' };
  const today = dayKeyInTz(new Date(), tenantTzOffsetMin(tenant));
  const yesterday = shiftDayKey(today, -1);
  const where = { tenantId: tenant.id, referrerId, currency: ACCOUNT_CURRENCY };
  const [month, yest] = await Promise.all([
    prisma.referralDailyEarning.aggregate({ where: { ...where, dateKey: { startsWith: today.slice(0, 7) } }, _sum: { amountCents: true } }),
    prisma.referralDailyEarning.aggregate({ where: { ...where, dateKey: yesterday }, _sum: { amountCents: true } }),
  ]);
  return {
    monthUsd: fromMinorUnits(month._sum.amountCents ?? 0n, ACCOUNT_CURRENCY),
    yesterdayUsd: fromMinorUnits(yest._sum.amountCents ?? 0n, ACCOUNT_CURRENCY),
  };
}

/** 已邀请用户,按注册时间倒序。用户名脱敏;累计投注含三方。 */
export async function referralInviteesPage(tenant: Tenant | null, tenantIdArg: string, referrerId: string, cursor: string | null) {
  const tenantId = tenant?.id ?? tenantIdArg;
  const rows = await prisma.user.findMany({
    where: { tenantId, referredById: referrerId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: REFERRAL_LIST_PAGE + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    select: { id: true, username: true, createdAt: true, wageredPoints: true },
  });
  const page = rows.slice(0, REFERRAL_LIST_PAGE);
  // 被邀请人的累计投注:`wageredPoints` **只由自研引擎与六合彩写入,三方一处都没有**。
  // 只玩三方的下线在推广人眼里投注恒为 $0,却确实在给他产生佣金(2026-08-07 盘点)。
  // 这里把这一页人的三方下注补上,与后台漏斗的「活跃」口径对齐。
  // 三方那一截走**共用净额口径**(返佣盘点 #14):净押注 = BET − REFUND,夹到 0,与计佣用的是同一份
  // `stakeForCommissionCents`。原来是 BET 裸求和,被回滚的注照样算进投注额,推广人看到的数偏大。
  const prov = page.length
    ? await prisma.providerTransaction.groupBy({
      by: ['userId', 'type'],
      where: { tenantId, userId: { in: page.map((r) => r.id) }, type: { in: [...NET_TXN_TYPES] } },
      _sum: { amount: true },
    })
    : [];
  const sumsByUser = new Map<string, { type: string; amountCents: bigint }[]>();
  for (const row of prov) {
    const list = sumsByUser.get(row.userId) ?? [];
    list.push({ type: row.type, amountCents: row._sum.amount ?? 0n });
    sumsByUser.set(row.userId, list);
  }
  const provByUser = new Map([...sumsByUser].map(([uid, sums]) => [uid, stakeForCommissionCents(bucketsOf(sums))]));
  // 每行那个「有效邀请」标记(2026-09-22 设计稿)。判据与里程碑数人头**是同一个 SQL 片段**
  // (`referrals.effectiveInviteeIds`)—— 各写一遍的形态是「里程碑说有效 12 人,列表里只数得出 9 个打勾」。
  // ⚠️ 不许拿「累计投注 > 0」当近似:有效邀请要**充值与有效投注两道门槛都过**,
  // 只看投注会把「投了一点但没充值」的人错标成有效,那是伪造状态。
  const effective = tenant ? await effectiveInviteeIds(tenant, referrerId, page.map((r) => r.id)) : new Set<string>();
  return {
    items: page.map((r) => ({
      effective: effective.has(r.id),
      // 列表的 React key 与翻页游标都用它;用户名是脱敏后的,可能重复
      id: r.id,
      username: maskName(r.username),
      joinedAt: r.createdAt.toISOString(),
      // wageredPoints 是 USD 分(BigInt);之前直接 toString() 把分当美元展示了。
      wageredUsd: fromMinorUnits(r.wageredPoints + (provByUser.get(r.id) ?? 0n), ACCOUNT_CURRENCY),
    })),
    nextCursor: rows.length > REFERRAL_LIST_PAGE ? page[page.length - 1].id : null,
  };
}
