import 'server-only';
import { prisma } from './prisma';
import type { Tier } from './scoringSpec';
import { looksLikePlayerNo } from './playerNoSpec';
import type { UserStatusFilter } from './adminUserListSpec';
import { fromMinorUnits } from './money';
import { vipEnabled, getVipTiers, tierAt } from './vipConfig';
import { scoreUsers, type RiskBand } from './riskProfile';
import type { LifecycleKey } from './profileEngine';
import { tenantById } from './tenant';
import { parseFundsPage } from './fundsListSpec';
import { maskEmail } from './passwordResetSpec';

/**
 * 后台用户列表的**读侧**。2026-08-27 从 `api/admin/users/route.ts` 的 GET 里原样搬出来。
 *
 * ── 为什么要搬 ──────────────────────────────────────────────────────────────
 * 后台页此前一律是「服务端出一个空壳 → 浏览器挂载 → useEffect 打接口 → 才出内容」,
 * 也就是**两次串行往返**。要让服务端直接把首屏数据渲染出去,页面(服务端组件)
 * 就得能直接调这段逻辑 —— 它不能反过来 HTTP 调自己的接口。
 *
 * ⚠️ **只有一份实现**:接口路由和页面都调这里。抄成两份的失败形态是
 * 「页面直出的第一屏」和「翻页之后拉到的」口径不一样,而两处代码单看都对。
 *
 * ⚠️ **日期一律吐 ISO 字符串,不吐 `Date`。** 这是「HTTP+JSON」改成「服务端直传 props」
 * 时最容易漏的一条:接口那条路上 `JSON.stringify(Date)` 本来就是 ISO 字符串,
 * 前端的类型也是按 `string` 写的;而服务端直传会把**真的 `Date` 对象**递过去,
 * 于是同一个字段在两条路上是两种类型 —— typecheck 抓得到一部分,抓不到的那部分
 * 会变成「首屏的时间格式和翻页后的不一样」。统一在这里转,两条路完全同形。
 */
export interface AdminUserListQuery {
  q?: string | null;
  valueBand?: string | null;
  /** 客户等级(生效档)。'none' = 还没算过的人。 */
  customerTier?: string | null;
  lifecycle?: string | null;
  /**
   * 账号状态(2026-08-29 用户拍板,替掉原来的「流失分 ≥」筛选框)。
   *
   * **只有两档 + 全部**:`UserStatus` 枚举里还有个 `CLOSED`,但**全仓零写入路径** ——
   * 产品里没有「注销账号」这个动作(用户 2026-08-29 确认不做)。
   * 给一个永远筛不出东西的选项比不给更糟:运营选了得到空列表,
   * 他分不出是「没有这种人」还是「筛坏了」,而且会以为产品有这个功能。
   *
   * ⚠️ 文案用**玩家自己那一套**(已封禁),不复用通用档 —— `SUSPENDED` 这个字面值
   * 被三个枚举共用而三处语义不同:玩家是「已封禁」、后台账号是「停用」、
   * 租户是「停用租户(只关下注充值、保留提现)」。
   */
  status?: UserStatusFilter | null;
  /**
   * 按流失分从高到低排。**筛选框已撤、排序保留**(2026-08-29):
   * 四个筛选位让给了「状态」——「找出被封禁的账号」是客服日常,
   * 而流失分是营销的高级维度。撤掉筛选不等于能力归零:想看高流失的人按它排序,
   * 前面那些就是;逐条的分数仍在列表的「画像」列里。
   */
  byChurn?: boolean;
  /**
   * 分页(2026-09-09,战役「按形态扫全仓」T04 / 盘点 A1-04)。口径复用
   * `fundsListSpec.parseFundsPage` —— 那是资金三页改服务端分页时定的那一份,
   * 认不出来的参数一律回落第一页。**再写一份的失败形态**是两处对"每页最多多少条"
   * 的上限不一样,而两边代码单看都对。
   */
  page?: string | null;
  pageSize?: string | null;
  /**
   * 按**上级(推广邀请人)**筛(2026-09-11,返佣盘点 #6)。输完整 10 位玩家编号精确查那个上级,
   * 否则按上级的账号 / 昵称模糊查。此前列表只**展示**上级、不能按它筛 ——
   * 代理来问「我名下有哪些人」,运营在后台列不出来。
   */
  referrer?: string | null;
}

export async function listAdminUsers(
  args: {
    /** 数据作用域,来自 `adminScope`(平台 = {},租户 = { tenantId }) */
    tenantFilter: { tenantId?: string };
    /** 风控分与 VIP 等级表要用;平台操作员为 null(那时两者都不算) */
    operatorTenantId: string | null;
  } & AdminUserListQuery,
) {
  const { tenantFilter, operatorTenantId } = args;
  const q = args.q?.trim();
  const valueBand = args.valueBand ?? null;
  const customerTier = args.customerTier ?? null;
  const lifecycle = args.lifecycle ?? null;
  const status = args.status ?? null;
  const byChurn = !!args.byChurn;
  const referrer = args.referrer?.trim();
  const operator = { tenantId: operatorTenantId };
  const { skip, take, page, pageSize } = parseFundsPage(args.page, args.pageSize);

    // **筛选面只写一次**,列表与总数共用 —— 各写一遍会出现「页脚说 328 人,翻到底只有 300」。
    const where = {
        ...tenantFilter,
        // 上级筛选走**关系过滤**(一条查询),不先把上级解析成 id 列表 —— 那样要么截断
        // (同名关键字命中超过 N 人时静默少人,盘点 A1-16 的形态),要么无上限地拉一遍。
        // 上级与本人同租户(推广关系天然不跨租户),外层的租户条件已经把范围收住。
        ...(referrer
          ? {
              referredBy: {
                is: looksLikePlayerNo(referrer)
                  ? { playerNo: referrer }
                  : {
                      OR: [
                        { username: { contains: referrer, mode: 'insensitive' as const } },
                        { displayName: { contains: referrer, mode: 'insensitive' as const } },
                      ],
                    },
              },
            }
          : {}),
        ...(valueBand && ['S', 'A', 'B', 'C', 'none'].includes(valueBand) ? { valueBand } : {}),
        // 客户等级(2026-09-14):走一对一关系筛,不物化到 User ——
        // 那张表本身就是物化的,再存一份会有「列表说 L3、评级页说 L2」的风险。
        // **'none' 筛的是「还没算过的人」**(关系行不存在),与「算过、判成待观察」
        // 是两回事 —— 后者是 OBSERVING。合成一档的话运营会以为系统漏算了一批人。
        ...(customerTier === 'none'
          ? { customerScore: { is: null } }
          : customerTier && ['OBSERVING', 'L1', 'L2', 'L3', 'L4'].includes(customerTier)
            ? { customerScore: { effectiveTier: customerTier as 'L1' } }
            : {}),
        ...(lifecycle && ['new', 'inactive', 'churned', 'declining', 'mature', 'growing'].includes(lifecycle) ? { lifecycle } : {}),
        // 账号状态(2026-08-29)。**`null` = 不筛**,而「认不出来的值算 null」由
        // `parseUserStatus` 在解析那一层保证 —— 这里不再兜一遍:兜两遍的形态是
        // 有人改了其中一处口径,而另一处还按旧的兜着,两边都"看起来对"。
        ...(status ? { status } : {}),
        // ── 搜索(2026-08-29 加玩家编号)────────────────────────────────────
        // 输的是**完整 10 位编号**就精确查那一个人;否则按关键字模糊查。
        // 两者混在一起(编号也走 contains)的话,输了完整编号仍会捞出一堆
        // 「名字里恰好含这串数字」的人 —— 而编号存在的意义就是无歧义定位到一个人。
        // 不完整的数字**仍走模糊** —— 他可能在搜名字里带数字的玩家。
        ...(q
          ? looksLikePlayerNo(q)
            ? { playerNo: q }
            : {
                OR: [
                  { username: { contains: q, mode: 'insensitive' as const } },
                  { telegram: { contains: q, mode: 'insensitive' as const } },
                  // 展示写法与登录键 2026-08-29 起可能不同(大小写),两个都要能搜到 ——
                  // 运营抄的是玩家自称的写法。
                  { displayName: { contains: q, mode: 'insensitive' as const } },
                  // **邮箱**(2026-08-29 补)。此前搜不到 —— 而邮箱恰恰是找回密码流程里
                  // 唯一的凭据,也是「协助重置密码」核身时最该核对的东西:玩家找客服说
                  // 「我邮箱是 xxx@yyy」,客服在这里搜,一个人都搜不出来。
                  //
                  // ⚠️ 只用于**定位**,不进列表响应体 —— 完整邮箱是玩家的联系方式,
                  // 列表接口只给「有没有 / 验没验」两个事实(见下方 emailVerified/hasEmail),
                  // 要看完整地址去 360 抽屉。搜得到 ≠ 列得出来。
                  { email: { contains: q, mode: 'insensitive' as const } },
                ],
              }
          : {}),
    };

    // ── 服务端分页(2026-09-09,A1-04)────────────────────────────────────────
    // 改之前是 `take: 100` 硬截断 + 前端 20 条一页的翻页器:翻到第 5 页就到底,
    // 而"到底"看起来就是"全部就这些"。**这一页是后台样板间**,而 admin-design
    // 自己就写着「截断到 100 意味着剩下的运营根本够不着,那是**能力消失**」。
    // 搜索能救急,但「翻一翻找人」这件事在这一页做不了。
    const [users, total] = await Promise.all([
      prisma.user.findMany({
        where,
        // 按流失分排序时 **null 排最后**(`nulls: 'last'`)—— 默认 Postgres DESC 会把 null
        // 排在最前,于是「最危险的人」那一屏全是没数据的人,而它看起来完全正常。
        orderBy: byChurn
          ? [{ churnScore: { sort: 'desc' as const, nulls: 'last' as const } }, { createdAt: 'desc' as const }]
          : { createdAt: 'desc' },
        skip,
        take,
        include: { accounts: { where: { type: 'USER' } } },
      }),
      prisma.user.count({ where }),
    ]);

    // Batch risk score/band for the page (tenant operator → own tenant).
    const tenant = operator.tenantId ? await tenantById(operator.tenantId) : null;
    const scores = tenant ? await scoreUsers(tenant, users.map((u) => ({ id: u.id, createdAt: u.createdAt }))) : new Map();
    // 客户等级(2026-09-14,PRD advanced-scoring)。**只读、只给人看** ——
    // 这一列不参与任何筛选与判定,与画像的价值档是两套口径、各说各的:
    // 价值档回答「这个玩家长什么样」,客户等级回答「该给他什么服务」。
    // 取的是**生效档**(effectiveTier),不是候选档 —— 客服看的就是这个,它月度评审才变。
    const tierBy = new Map<string, Tier>(
      (await prisma.userScore.findMany({
        where: { tenantId: operator.tenantId ?? '', userId: { in: users.map((u) => u.id) } },
        select: { userId: true, effectiveTier: true },
      })).map((r) => [r.userId, r.effectiveTier as Tier]),
    );

    // VIP 等级(新模型):物化的 user.vipLevel + 租户等级表名;VIP 关闭时仅显示级号。
    const vipTiers = tenant ? getVipTiers(tenant) : [];
    const vipOn = !!tenant && vipEnabled(tenant);
    const vipLabel = (level: number) => (vipOn ? `VIP${level} · ${tierAt(vipTiers, level).name.split(' ')[0]}` : `VIP${level}`);

    // ── 上级(推广邀请这个玩家的人)────────────────────────────────────────
    // 一次批量查,不在 map 里逐个查(那是 N+1)。推广关系不跨租户,所以照样带租户作用域。
    // 显示用**玩家自己的写法**(`displayName`,如 `VIP888`),与第一列口径一致。
    const referrerIds = [...new Set(users.map((u) => u.referredById).filter((v): v is string => !!v))];
    const referrers = referrerIds.length
      ? await prisma.user.findMany({
          where: { ...tenantFilter, id: { in: referrerIds } },
          select: { id: true, username: true, displayName: true },
        })
      : [];
    const referrerName = new Map(referrers.map((r) => [r.id, r.displayName || r.username]));

    // ── 最后一次登录(IP / 时间 / 国家)────────────────────────────────────
    //
    // ⚠️ **两步查询是实测逼出来的,别"简化"回 `distinct`**(2026-09-06 探针实证):
    // Prisma 5.18 的 `distinct: ['userId']` **不生成 `DISTINCT ON`** —— 它把符合条件的
    // 行全部拉回来再在客户端去重。这一屏 100 个玩家 × 保留期内(默认 180 天)的全部登录行,
    // 每次打开用户列表都要拉一遍,而生成的 SQL 看起来完全正常、结果也完全正确。
    // 所以:① `groupBy` 让数据库算出每人最近一次的时刻;② 按 (userId, createdAt) 精确取那些行。
    // 两步都走现成的 `@@index([userId, createdAt])`。
    const userIds = users.map((u) => u.id);
    const latestAt = userIds.length
      ? await prisma.loginEvent.groupBy({
          by: ['userId'],
          where: { ...tenantFilter, userId: { in: userIds } },
          _max: { createdAt: true },
        })
      : [];
    const latestPairs = latestAt
      .map((r) => ({ userId: r.userId, createdAt: r._max.createdAt }))
      .filter((p): p is { userId: string; createdAt: Date } => p.createdAt != null);
    const loginRows = latestPairs.length
      ? await prisma.loginEvent.findMany({
          where: { ...tenantFilter, OR: latestPairs },
          select: { userId: true, ip: true, ipMasked: true, country: true, createdAt: true },
        })
      : [];
    const lastLoginByUser = new Map<string, { ip: string | null; at: string; country: string | null }>();
    for (const r of loginRows) {
      // 同一毫秒登录两次会取回两行 —— 取第一行即可(它们的时刻相同,选哪个都一样)。
      if (lastLoginByUser.has(r.userId)) continue;
      lastLoginByUser.set(r.userId, {
        // 新行有完整 IP,存量行只有脱敏值(原始值从没存过,补不回来)。两种形态如实透出。
        ip: r.ip ?? r.ipMasked,
        at: r.createdAt.toISOString(),
        country: r.country,
      });
    }

    // Batch crypto deposit addresses (self-custody HD, per family) for the page.
    const addrRows = await prisma.depositAddress.findMany({
      where: { ...tenantFilter, userId: { in: users.map((u) => u.id) }, family: { not: null } },
      select: { userId: true, family: true, address: true },
    });
    const addrByUser = new Map<string, { family: string; address: string }[]>();
    for (const a of addrRows) {
      const arr = addrByUser.get(a.userId) ?? [];
      arr.push({ family: a.family as string, address: a.address });
      addrByUser.set(a.userId, arr);
    }

  return {
      /** 命中筛选的**全量**人数(不是这一页的条数)—— 翻页器与「共 N 条」都读它。 */
      total,
      page,
      pageSize,
      users: users.map((u) => ({
        id: u.id,
        // 玩家编号(2026-08-29)。**可能为 null** —— 存量账号在回填脚本跑过之前没有,
        // 展示层要显式处理,别假设它一定有值。
        playerNo: u.playerNo,
        username: u.username,
        telegram: u.telegram,
        displayName: u.displayName,
        role: u.role,
        status: u.status,
        // 资金保护态(T08,PRD §3.3)。**三列一起透出**:只给原因的话,运营看得见
        // 「冻着」却答不出「什么时候冻的、谁冻的」—— 而人工放行前唯一要核的就是这两件事。
        // 日期按本文件的口径吐 ISO 字符串,别吐 `Date`(服务端直出与接口两条路要同形)。
        fundsHoldReason: u.fundsHoldReason,
        fundsHoldAt: u.fundsHoldAt ? u.fundsHoldAt.toISOString() : null,
        fundsHoldBy: u.fundsHoldBy,
        country: u.country,
        lastCountry: u.lastCountry,
        twoFactorEnabled: u.twoFactorEnabled,
        // 邮箱与验证状态(2026-08-05 密码找回)。判据钉在「找不找得回密码」上:未验证 = 找不回,与没填是同一个结局。
        // 勘误(2026-10-03,PRD member-funds-and-ledger §3.1):原写「只给有没有 / 验没验两个事实,完整邮箱不进列表接口」——
        // 现在多给一个**打码值**(用户详情的「邮箱」格默认显示它);**完整邮箱仍不进列表接口**,
        // 只经「查看」接口一次一人地取,且先落审计(`api/admin/users/[id]/email`)。
        emailVerified: u.emailVerifiedAt != null,
        hasEmail: !!u.email,
        emailMasked: maskEmail(u.email),
        vip: vipLabel(u.vipLevel),
        // 风险 / 客户等级 / 上级 / 最后登录这四样:2026-10-04 起**列表不再显示,由用户详情读**
        // (PRD user-list-funds §3.3)—— 详情的基本信息就是这一行,所以仍随行下发、不另起请求。
        riskScore: scores.get(u.id)?.score ?? 0,
        riskBand: (scores.get(u.id)?.band ?? 'low') as RiskBand,
        // 画像物化列(价值档 / 流失分)**不再下发**(2026-10-04,PRD user-list-funds §3.3):「画像」列收进用户详情,
        // 详情由 `profile360` 实时算;按价值档筛选、按流失分排序仍在上面的 where / orderBy 里照常用物化列。
        lifecycle: u.lifecycle as LifecycleKey,
        // 客户等级:没算过的人给 null,**不要替换成 'OBSERVING'** ——
        // 「还没算过」与「算过、判定为待观察」是两回事,前端要说得出区别。
        customerTier: tierBy.get(u.id) ?? null,
        createdAt: u.createdAt.toISOString(),
        /** 上级(推广邀请他的人)的展示名;没有上级 = null。 */
        referrerName: u.referredById ? referrerName.get(u.referredById) ?? null : null,
        /**
         * 最后一次登录。**null 有两种含义,展示层要说清是哪一种**:从没登录过(几乎不可能 ——
         * 注册本身就落一条基线行),或**登录记录已过保留期被清理**(租户可配,默认 180 天)。
         * 后者才是常态:久不登录的老号会自然变成"无记录"。
         */
        lastLogin: lastLoginByUser.get(u.id) ?? null,
        balances: u.accounts.map((a) => ({ currency: a.currency, balance: fromMinorUnits(a.balance, a.currency) })),
        depositAddresses: addrByUser.get(u.id) ?? [],
      })),
  };
}
