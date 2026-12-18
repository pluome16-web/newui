import 'server-only';
import { prisma } from './prisma';
import { fromMinorUnits } from './money';
import { referralLifetimeTotals } from './referrals';
import { parseFundsPage } from './fundsListSpec';
import { looksLikePlayerNo } from './playerNoSpec';
import { DomainError } from './domainError';
import { loadCategoryMaps, categoryLabel } from './gameCategories';
import { perWanPctLabel, ZERO_REASON_LABELS, type ZeroReason } from './referralDailySpec';

/** 返佣记录只在租户后台可看。 */
export class AdminReferralListError extends DomainError {}

/**
 * 返佣记录的**读侧**。2026-08-27 从 `api/admin/referrals/route.ts` 的 GET 里原样搬出来
 * (页面要服务端直出首屏,而服务端组件不能 HTTP 调自己的接口)。**只有一份实现**。
 *
 * ── 2026-09-11 返佣盘点 #6:服务端分页 + 按推广人 / 被推荐人筛 ─────────────────
 * 改之前是 `take: 200` 硬截断、没有任何筛选(那一行 8-27 随「首屏直出」整段搬过来,经手没被质疑)。
 * 推广人来问「上个月某个下线给我产生了多少、是哪几局」,运营答不出 —— 第 201 条之前的计提
 * 在任何界面都查不到。这是**钱的账**:判据用 admin-design 那句「运营需不需要全都够得着」,
 * 需要,所以必须服务端分页,**筛选也一起搬到服务端**(服务端分页配前端筛选比不改更糟:
 * 它筛的是当前这一页,而页脚写着「共 N 条」)。明细加了层级与局号两列,追得到来源。
 *
 * ⚠️ 日期吐 ISO 字符串,不吐 `Date` —— 与其他读侧同一条口径,理由见 `adminUserList` 头注释。
 */
export interface AdminReferralListQuery {
  /** 推广人:完整 10 位玩家编号精确查,否则按账号 / 昵称模糊查。 */
  referrer?: string | null;
  /** 被推荐人(下线):同上。 */
  referee?: string | null;
  page?: string | null;
  pageSize?: string | null;
  /** `daily`(默认)= 新规则按天明细;`legacy` = 2026-09-17 之前按净亏逐局的旧明细(只读,PO 8A)。 */
  kind?: string | null;
  /** 只看没发钱的行(按天明细专用):运营排查「这个下线怎么没佣金」。 */
  zeroOnly?: string | null;
}

export async function listAdminReferrals(args: { tenantFilter: { tenantId?: string } } & AdminReferralListQuery) {
  // 取不到租户就**拒**(返佣盘点 #19)。原来回落成空串 → 汇总静默为空;两个调用方都是租户后台
  // (`tenantOnly`),今天走不到,但那一行是 #6 重写时原样搬过来的,不留一个「看起来正常的空表」。
  const tenantId = args.tenantFilter.tenantId;
  if (!tenantId) throw new AdminReferralListError('返佣记录只在租户后台可看');
  const referrerQ = args.referrer?.trim();
  const refereeQ = args.referee?.trim();
  const { skip, take, page, pageSize } = parseFundsPage(args.page, args.pageSize);

  // **筛选面只写一次**,列表与总数共用 —— 各写一遍会出现「页脚说 328 条,翻到底只有 300」。
  // 走**关系过滤**(一条查询),不先把人解析成 id 列表:那样要么截断(同名关键字命中超过 N 人时
  // 静默少人,盘点 A1-16 的形态),要么无上限地拉一遍。
  const where = {
    tenantId,
    ...(referrerQ ? { referrer: { is: whoMatches(referrerQ) } } : {}),
    ...(refereeQ ? { referee: { is: whoMatches(refereeQ) } } : {}),
  };

  if (args.kind !== 'legacy') {
    const dailyWhere = { ...where, ...(args.zeroOnly === '1' ? { amountCents: 0n } : {}) };
    const [rows, dailyTotal, lifetimeAll, maps] = await Promise.all([
      prisma.referralDailyEarning.findMany({
        where: dailyWhere,
        orderBy: [{ dateKey: 'desc' }, { referrerId: 'asc' }, { level: 'asc' }, { id: 'asc' }],
        skip, take,
        include: { referrer: { select: { username: true } }, referee: { select: { username: true } } },
      }),
      prisma.referralDailyEarning.count({ where: dailyWhere }),
      referralLifetimeTotals(tenantId),
      loadCategoryMaps(tenantId),
    ]);
    return {
      kind: 'daily' as const,
      total: dailyTotal,
      page,
      pageSize,
      records: rows.map((r) => ({
        id: r.id,
        dateKey: r.dateKey,
        referrer: r.referrer.username,
        referee: r.referee.username,
        level: r.level,
        venueName: r.venueName,
        categoryLabel: categoryLabel(maps, r.categoryKey),
        currency: r.currency,
        turnoverCents: r.turnoverCents.toString(),
        rateLabel: perWanPctLabel(r.ratePerWanCents),
        amountCents: r.amountCents.toString(),
        zeroReason: r.zeroReason ? (ZERO_REASON_LABELS[r.zeroReason as ZeroReason] ?? r.zeroReason) : null,
      })),
      summary: await summaryOf(tenantId, lifetimeAll),
    };
  }

  const [earnings, total, lifetime] = await Promise.all([
    prisma.referralEarning.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip, take,
      include: {
        referrer: { select: { username: true } },
        referee: { select: { username: true } },
      },
    }),
    prisma.referralEarning.count({ where }),
    // **汇总走数据库求和,不由明细加出来**(2026-08-07)。原来两者同源,于是本页的「累计返佣」
    // 只是最近 200 条的尾巴 —— 而同一个后台的「转化漏斗」页签算的是全量,两个页签对不上。
    referralLifetimeTotals(tenantId),
  ]);

  const summary = await summaryOf(tenantId, lifetime);

  return {
    kind: 'legacy' as const,
    total,
    page,
    pageSize,
    records: earnings.map((e) => ({
      id: e.id,
      referrer: e.referrer.username,
      referee: e.referee.username,
      // 层级与局号(盘点 #6):没有这两列,运营只知道「这个人拿了一笔钱」,不知道是哪一局、第几级
      level: e.level,
      roundId: e.roundId,
      currency: e.currency,
      amount: fromMinorUnits(e.amount, e.currency),
      amountCents: e.amount.toString(),
      basisBps: e.basisBps,
      ratePct: e.basisBps / 100,
      createdAt: e.createdAt.toISOString(),
    })),
    summary,
  };
}

/**
 * 推广人汇总:累计 = 旧逐局 + 新按天(`referralLifetimeTotals`,与玩家页、漏斗同一口径)。
 * 名字**按汇总里的每一个推广人去查**(返佣盘点 #8)。此前取自「最近 200 条明细」,
 * 不在那 200 条里的老推广人显示成一串内部 id —— 数据一多,汇总表就满屏乱码。
 * `totalCents` 给后台金额单元格用(返佣盘点 #11:单元格按「分」收);小数串保留给别的消费方。
 */
async function summaryOf(tenantId: string, lifetime: Map<string, Map<string, bigint>>) {
  const summaryIds = [...lifetime.keys()];
  const people = summaryIds.length
    ? await prisma.user.findMany({ where: { tenantId, id: { in: summaryIds } }, select: { id: true, username: true } })
    : [];
  const nameOf = new Map(people.map((u) => [u.id, u.username]));
  const summary: { referrer: string; currency: string; total: string; totalCents: string }[] = [];
  for (const [referrerId, byCur] of lifetime) {
    for (const [currency, sum] of byCur) {
      summary.push({ referrer: nameOf.get(referrerId) ?? '—', currency, total: fromMinorUnits(sum, currency), totalCents: sum.toString() });
    }
  }
  return summary;
}

/** 按「账号 / 昵称 / 玩家编号」认一个人(推广人与被推荐人两个筛选共用)。完整 10 位编号精确查。 */
function whoMatches(q: string) {
  return looksLikePlayerNo(q)
    ? { playerNo: q }
    : {
        OR: [
          { username: { contains: q, mode: 'insensitive' as const } },
          { displayName: { contains: q, mode: 'insensitive' as const } },
        ],
      };
}
