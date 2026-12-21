import { adminScope } from '@/lib/adminScope';
import { prisma } from '@/lib/prisma';
import { parseFundsPage } from '@/lib/fundsListSpec';
import { bonusSourceName, matchedSourceBuckets, UNLABELLED_SOURCE_TYPES } from '@/lib/bonusGrantSource';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { LOCKED_GRANT_WHERE } from '@/lib/promoGrantSql';

// Bonus grants for this tenant (发放记录), enriched with username + campaign name.
// Tenant-scoped via tenantFilter.
//
// `?ruleId=` **在服务端过滤**(2026-08-08,活动数据下钻):不加的话下钻抽屉只能
// 取回全租户最近 200 笔再在前端筛 —— 一条发得少的活动会因为被别的活动挤出这 200 笔
// 而显示成「没有发放记录」,**而它明明发过**。这与"筛选返回空"是同一种静默错。
//
// ── 服务端分页(2026-09-09,战役「按形态扫全仓」T04 / 盘点 A1-01)──────────────
// 改之前是 `take: 200` 硬截断 + 前端翻页器,翻到第 10 页就到底 —— 而"到底"看起来
// 就是"全部就这些"。**这是发钱的账**:第 201 笔之前的发放运营根本够不着,
// 对账与追责做不了。判据用的是 admin-design 那句「这一页的对象运营需不需要
// 『全都够得着』?」—— 需要,所以必须服务端分页。
//
// ⚠️ **搜索与状态筛选也必须一起搬到服务端**。留在前端的话它筛的是"当前这一页",
// 而页脚写着「共 N 条」—— 运营搜一个名字得到空结果,而那个人就在第 3 页。
// 服务端分页与前端筛选**不能并存**,这是同一个改动的两半,少一半比不改更糟。
//
// ── 来源名(2026-09-09 第二处修)────────────────────────────────────────────
// 这里原来只按 `campaignId` 解析来源、取不到就回落成常量「里程碑奖励」。而
// `BonusGrant` 有**两列**归属:`campaignId`(旧活动体系,已退役)与 `ruleId`(L3 规则),
// 而 schema 写着「双轨退役后原生规则的 campaignId 全是 null」—— 于是规则发的每一笔
// 都落进那个兜底,与真正的推广返佣里程碑混成一个词,VIP 生日礼金也被说成里程碑奖励。
// 口径现在在 `bonusGrantSource.ts`,与活动 ROI 报表(`campaignRoi`)同一份。

export async function GET(req: Request) {
  try {
    const { tenantFilter } = await adminScope('marketing.manage', { tenantOnly: true });
    const sp = new URL(req.url).searchParams;
    const ruleId = sp.get('ruleId');
    const status = (sp.get('status') ?? '').trim();
    const q = (sp.get('q') ?? '').trim();
    const { skip, take, page, pageSize } = parseFundsPage(sp.get('page'), sp.get('pageSize'));

    // 认不出来的状态**当「没筛」**,不当「筛一个不存在的档」——后者的表现是列表空着
    // 且不报错,而运营分不出是「没有这种奖金」还是「筛坏了」(口径同 `adminUserListSpec`)。
    const STATUSES = ['ACTIVE', 'COMPLETED', 'EXPIRED', 'CANCELLED'] as const;
    const statusWhere = (STATUSES as readonly string[]).includes(status)
      ? { status: status as (typeof STATUSES)[number] }
      : {};

    // ── 关键字 → 主键集合 ───────────────────────────────────────────────────
    // 前端原来筛的是**列表上显示的那两列**(用户名 / 来源),所以服务端也按这两列解析,
    // 口径不变。⚠️ 这三条解析查询**故意不加 `take`**:加了的话「同名关键字命中超过 N 人」
    // 会让筛选结果静默少人,而页面看起来完全正常(盘点 A1-16 记的正是这个形态)。
    //
    // ⚠️ **规则名必须在解析面里**(2026-09-09 补):来源列显示的主要就是规则名,
    // 少了这一条的形态是**运营在屏幕上看得见一个名字却搜不出来** —— 那是「筛选静默
    // 返回空」,比没有搜索更糟。三条查询与来源名那三档一一对应,别只补一半。
    let qWhere: Record<string, unknown> = {};
    if (q) {
      const [users, camps, rules] = await Promise.all([
        prisma.user.findMany({
          where: { ...tenantFilter, username: { contains: q, mode: 'insensitive' } },
          select: { id: true },
        }),
        prisma.campaign.findMany({
          where: { ...tenantFilter, name: { contains: q, mode: 'insensitive' } },
          select: { id: true },
        }),
        prisma.promoRule.findMany({
          where: { ...tenantFilter, displayName: { contains: q, mode: 'insensitive' } },
          select: { id: true },
        }),
      ]);
      const or: Record<string, unknown>[] = [];
      if (users.length) or.push({ userId: { in: users.map((u) => u.id) } });
      if (camps.length) or.push({ campaignId: { in: camps.map((c) => c.id) } });
      if (rules.length) or.push({ ruleId: { in: rules.map((r) => r.id) } });
      // ⚠️ 迁移产物两列都有,来源列显示的是**规则名**,而这里按活动名也能搜到它 ——
      // **这是有意的**:运营拿旧活动名去找它发过的奖金,找得到比"名字对不上就不给"有用。
      // 别为了"搜索面严格等于显示面"把这一条收窄成「只搜没有规则的行」,那会让一条
      // 迁移过来的活动**用它自己的名字搜不到自己的发放记录**。
      // 剩下三档来源名是**算出来的**(库里没有这几个字),所以反过来推:关键字命中哪一档,
      // 就把那一档对应的行捞出来。三档都只在**两列归属皆空**时才显示,所以都带 no-owner 条件。
      // 搜得到的必须是**屏幕上写着的那个词**,不是数据库里的 null。
      const buckets = matchedSourceBuckets(q);
      const noOwner = { campaignId: null, ruleId: null };
      if (buckets.sourceTypes.length) or.push({ ...noOwner, sourceType: { in: buckets.sourceTypes } });
      if (buckets.orphanRule) or.push({ ...noOwner, sourceType: 'promo' });
      if (buckets.noCampaign) {
        or.push({ ...noOwner, OR: [{ sourceType: null }, { sourceType: { notIn: UNLABELLED_SOURCE_TYPES } }] });
      }
      // 一个都没命中 = 真的没有这条记录。**这里必须短路**:`OR: []` 在 Prisma 里
      // 等于「不筛」,会把全部记录当成搜索结果吐回去(搜什么都返回全部,零报错)。
      if (!or.length) return jsonOk({ grants: [], total: 0, page, pageSize });
      qWhere = { OR: or };
    }

    // **筛选面只写一次**,列表与总数共用 —— 各写一遍会出现「页脚说 328 笔,翻到底只有 300」。
    // 周期结算现金档的占位行(`sourceType='cashback'` 且 `ruleId` 非空)不是锁定奖金,两处逐笔记录都不列
    // (X4 · PO Q5 A / Q8 A;那笔钱在交易记录里看)。判别与报表同一条:`LOCKED_GRANT_WHERE` 是
    // `LOCKED_GRANT_ROWS` 的查询构造器写法。用 `AND` 并进来,不展开 —— 搜索的 `qWhere` 也占着 `OR` 键。
    const where = { ...tenantFilter, ...(ruleId ? { ruleId } : {}), ...statusWhere, ...qWhere, AND: [LOCKED_GRANT_WHERE] };
    const [grants, total] = await Promise.all([
      prisma.bonusGrant.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take }),
      prisma.bonusGrant.count({ where }),
    ]);

    const userIds = [...new Set(grants.map((g) => g.userId))];
    const campIds = [...new Set(grants.map((g) => g.campaignId).filter((id): id is string => !!id))];
    // 规则名与用户名、活动名一样**批量查一次**;在 map 里逐条查是 N+1。
    const ruleIds = [...new Set(grants.map((g) => g.ruleId).filter((id): id is string => !!id))];
    const [users, camps, rules] = await Promise.all([
      userIds.length ? prisma.user.findMany({ where: { ...tenantFilter, id: { in: userIds } }, select: { id: true, username: true } }) : Promise.resolve([]),
      campIds.length ? prisma.campaign.findMany({ where: { ...tenantFilter, id: { in: campIds } }, select: { id: true, name: true } }) : Promise.resolve([]),
      ruleIds.length ? prisma.promoRule.findMany({ where: { ...tenantFilter, id: { in: ruleIds } }, select: { id: true, displayName: true } }) : Promise.resolve([]),
    ]);
    const userById = new Map(users.map((u) => [u.id, u.username]));
    const campById = new Map(camps.map((c) => [c.id, c.name]));
    const ruleById = new Map(rules.map((r) => [r.id, r.displayName]));

    return jsonOk({
      total,
      page,
      pageSize,
      grants: grants.map((g) => ({
        id: g.id,
        username: userById.get(g.userId) ?? g.userId,
        sourceName: bonusSourceName(g, ruleById, campById),
        amountCents: g.amountCents.toString(),
        requiredCents: g.wageringRequiredCents.toString(),
        progressCents: g.wageringProgressCents.toString(),
        convertedCents: g.convertedCents.toString(),
        status: g.status,
        expiresAt: g.expiresAt,
        createdAt: g.createdAt,
      })),
    });
  } catch (e) {
    return handleError(e);
  }
}

// (退役批次2)手动发放的旧路径 grantManualBonus 已删除 —— 唯一入口是
// 「营销活动」页的 INVOCATION 规则发放(/api/admin/promo-rules/[id]/grant)。
export async function POST() {
  return jsonError('旧活动体系已退役 —— 手动发放请在后台「营销活动」页,用「手动发放」类型的活动发起');
}
