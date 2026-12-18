import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { parseFundsPage } from './fundsListSpec';

/**
 * 风控标记列表的**读侧**。2026-08-27 从 `api/admin/risk/route.ts` 的 GET 里原样搬出来。
 *
 * 搬它的理由与 `adminUserList` 相同:页面(服务端组件)要直出首屏,就得能直接调这段逻辑,
 * 而服务端组件不能反过来 HTTP 调自己的接口。**只有一份实现**,接口与两侧页面都调这里。
 *
 * ⚠️ **日期吐 ISO 字符串,不吐 `Date`**(与 `adminUserList` 同一条口径):接口那条路上
 * `JSON.stringify(Date)` 本来就是 ISO,前端类型也是按 `string` 写的;服务端直传 props
 * 会把真的 `Date` 递过去,于是同一个字段在两条路上是两种类型。统一在这里转。
 */
export async function listRiskFlags(args: {
  /** 数据作用域,来自 `adminScope`(平台 = {},租户 = { tenantId }) */
  tenantFilter: { tenantId?: string };
  /** 'OPEN' | 'RESOLVED' | 'ALL';'ALL' 表示不按状态筛 */
  status?: string | null;
  /**
   * 分页(2026-09-18 T03)。不传 = 第一页 20 条 —— 服务端直出首屏就是这么用的。
   * 口径与资金列表同一个解析器(`parseFundsPage`):认不出来回落第一页,每页上限 100。
   *
   * 为什么必须分页:09-15 为修「截断到 200 条」把上限整个删掉,于是点「已处理 / 全部」
   * 会一次拉下整张表(本机已处理 24,171 条)—— 量上来之后这一页打不开。
   */
  page?: string | null;
  pageSize?: string | null;
}) {
  const { tenantFilter } = args;
  const status = args.status || 'OPEN';
  const { skip, take, page, pageSize } = parseFundsPage(args.page, args.pageSize);
  // **筛选面只写一次**,列表与总数共用 —— 各写一遍的形态是「页脚说 N 条,翻到底对不上」。
  const where = { ...tenantFilter, ...(status !== 'ALL' ? { status: status as never } : {}) };
  // 「持续」列的相对时间(「3 天前 → 5 分钟前」)**基准由服务端给**,客户端只负责格式化 ——
  // 先例是服务状况页的 `lastSeenMs`。客户端自己取 `Date.now()` 的话,服务端直出的那一份 HTML
  // 与浏览器首渲染必然算出不同值 = 水合失败,而生产构建里它只留一个压缩错误码,页面看起来完全正常。
  const now = Date.now();
  const [flags, total, openCount] = await Promise.all([
    prisma.riskFlag.findMany({
      where,
      orderBy: riskListOrder(status),
      skip, take,
      include: { user: { select: { username: true, email: true, displayName: true, status: true } } },
    }),
    // **总数按筛选条件下的全集算**,不是本页条数 —— 翻页器靠它知道还有几页。
    prisma.riskFlag.count({ where }),
    countOpenRiskFlags(tenantFilter),
  ]);
  return {
    openCount,
    total, page, pageSize,
    flags: flags.map((f) => {
      const detail = (f.detail as Record<string, unknown>) ?? {};
      return {
        id: f.id,
        type: f.type,
        severity: f.severity,
        status: f.status,
        userId: f.userId,
        // **用户名是这个平台的身份**(玩家用 username 注册,邮箱是选填)。
        // 2026-08-27 之前这一列只发邮箱,而实测本地 9 条标记的用户全都没有邮箱 ——
        // 也就是「用户」那一列一直是空的,运营看不出这条标记是谁的。
        username: f.user.username,
        email: f.user.email,
        userStatus: f.user.status,
        withdrawalId: typeof detail.withdrawalId === 'string' ? detail.withdrawalId : null,
        // `detail` 在 schema 里是**非空、默认 {}**(`Json @default("{}")`),
        // 实测也全是对象 —— 所以这里按对象类型返回,接口输出一个字节不变,
        // 而服务端直传那条路才不会把 `JsonValue` 递给按对象写的前端。
        detail: (f.detail ?? {}) as Record<string, unknown>,
        resolution: f.resolution,
        createdAt: f.createdAt.toISOString(),
        // 案件最近一次命中(行为型才写;事件型与从未累加过的为 null,页面回落 `createdAt`)。
        // 与上面同一条口径:**吐 ISO 字符串,不吐 `Date`**。
        lastHitAt: f.lastHitAt ? f.lastHitAt.toISOString() : null,
        // 距今多久(毫秒),见上方 `now` 那段注释。两个字段用**同一个** now 算,
        // 各取一次的话「首次」与「最近」会差出几毫秒,而它们之间的先后是这一列唯一要表达的事。
        createdAgoMs: now - f.createdAt.getTime(),
        lastHitAgoMs: f.lastHitAt ? now - f.lastHitAt.getTime() : null,
      };
    }),
  };
}

/**
 * 列表排序口径 —— **「待处理」与其余两档刻意不同**(2026-09-19 批 2 · T24,PRD §3.3)。
 *
 * · **待处理**:严重度降序,再按创建时间**升序** —— 等待最久的排在前面。
 *   改前三档都是时间降序,于是**老的高危案件被新的挤到后面几页**:运营每天看第一页,
 *   最该先处理的那条反而最不容易被看见。
 * · **已处理 / 全部**:保持原来的时间降序(那两档是「翻历史」,最近发生的在前才顺手)。
 *
 * 末尾补 `id` 只为**翻页稳定** —— 同一时刻建出的几条(关联扫描一次建一簇)只按时间排的话,
 * 会在两页之间重复或丢失。`id` 的方向跟着 `createdAt` 走,同一簇内的相对次序才不会在两档之间反着来。
 *
 * 导出是为了能**喂真实形状跑一遍**(`test/riskCasePage.test.ts` 按这份描述真排一次),
 * 而不是 grep 源码里有没有出现 `'asc'`(纪律 ②ˣ)。
 * ⚠️ 它必须排在 `listRiskFlags` **之后** —— 与下面的计数函数同一个理由。
 */
export function riskListOrder(status: string): Prisma.RiskFlagOrderByWithRelationInput[] {
  return status === 'OPEN'
    ? [{ severity: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }]
    : [{ severity: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }];
}

/**
 * **待处理风控告警的条数 —— 全后台只有这一份口径**(2026-09-18 战役「风控与审计整改」T03)。
 *
 * 放在 `listRiskFlags` 之后是有意的:`test/adminFirstPaint.test.ts` ⑥ 取文件里**第一个**导出函数当读侧,
 * 核它被接口调用 —— 这个计数函数排在前面的话,那条守卫认错对象。
 *
 * 告警页的角标(经 `listRiskFlags` 返回的 `openCount`)与顶栏待办(T04)都调它。
 * 各算一遍的形态是「顶栏说 12 条、点进去角标写 11 条」,而两处代码单看都对。
 * 别在调用方照着 `status: 'OPEN'` 再写一次 count。
 */
export async function countOpenRiskFlags(tenantFilter: { tenantId?: string }): Promise<number> {
  return prisma.riskFlag.count({ where: { ...tenantFilter, status: 'OPEN' } });
}
