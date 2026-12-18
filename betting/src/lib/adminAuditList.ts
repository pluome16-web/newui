import 'server-only';
import { prisma } from './prisma';
import { reportTzOf } from './reportTz';
import { DEFAULT_TZ_OFFSET_MIN, tzWindowStartUtc } from './reportWindow';
import type { Prisma } from '@prisma/client';
import { AuditExportTooLargeError, auditExportRefusal, AUDIT_EXPORT_MAX } from './adminAuditExport';

/**
 * 审计日志的**读侧**。2026-08-27 从 `api/admin/audit/route.ts` 的 GET 里原样搬出来
 * (两侧页面要服务端直出首屏,而服务端组件不能 HTTP 调自己的接口)。**只有一份实现**。
 *
 * ⚠️ 作用域是 **`accountScope`(按组织)而不是 `tenantFilter`(按数据)**:
 * 平台看平台自己的操作(tenantId null),每个租户只看自己的 —— 这是隔离面,别改成 tenantFilter。
 *
 * ── 2026-09-01 盘点 #1:从「最新 100 条」改成游标分页 + 筛选 ─────────────────
 * 原实现是 `take: 100`,无游标、无筛选、无总数,而**界面对这 100 条做前端分页** ——
 * 运营翻到第 5 页就到底了,看起来像是全部历史。更早的记录不是"翻不到",
 * 是根本没被取出来,页面上没有任何地方说这件事。
 *
 * 而这一页正是回答「三个月前谁把单笔调额上限从 $1,000 改成 $500,000」的地方。
 *
 * 三条实现口径:
 * ① **游标(keyset)不用 offset** —— 这一页就是要"翻到很久以前",offset 深翻会随数据增长变慢。
 *    游标 = `(createdAt, id)`,`createdAt` 降序,`id` 只作同一时刻多行时的稳定 tiebreaker。
 *    > **已知取舍,明写**:索引是 `@@index([tenantId, createdAt])`,**不含 `id`** ——
 *    > `id` 走的是过滤不是索引。当前量级无影响。**这里没有"已经优化过了"这回事**;
 *    > 上量后若成为热点,再评估 `(tenantId, createdAt, id)`。
 * ② **时区跟报表同源** —— 日界是每租户可配的(默认 UTC+8)。按服务器时区切的话,
 *    同一天在审计页和报表页不是同一天(台账 C-07 那一类)。
 *    平台侧的审计行 `tenantId` 是 null,**没有租户可取** → 显式用 `DEFAULT_TZ_OFFSET_MIN`。
 * ③ **动作下拉的 distinct 限定在当前时间窗内** —— 裸 `DISTINCT action WHERE tenantId=?`
 *    要扫该租户**全部**审计行,而这一页的行数只会涨,且它每次开页都跑。
 *    限定在窗内既有界,语义也更对:下拉里出现的就是这段时间真的发生过的动作。
 */

/** 默认看最近 7 天。**给一个有明确含义的窗口** —— "最新 100 条"没有含义,
 *  它随平台繁忙程度代表完全不同的时间跨度。 */
export const AUDIT_DEFAULT_DAYS = 7;
export const AUDIT_PAGE_SIZE = 50;

export interface AuditQuery {
  accountScope: { tenantId: string | null };
  /** 起始时刻(UTC)。不传 = 按租户时区的最近 7 个整天。 */
  from?: Date | null;
  /** 结束时刻(UTC),开区间。不传 = 不限。 */
  to?: Date | null;
  /** 动作类型精确匹配。 */
  action?: string | null;
  /** 操作者模糊匹配(本组织范围内)。 */
  actor?: string | null;
  /** 游标:上一页最后一行的 `(createdAt, id)`。 */
  cursor?: { createdAt: Date; id: string } | null;
  limit?: number;
  /**
   * 只看某一个对象的操作日志(2026-09-11:营销活动的「操作日志」页签)。
   *
   * **加在这里而不是另写一个查询**:租户作用域、时间窗、游标、返回形状全在这一份读侧,
   * 另写一份的形态是两处口径慢慢分叉 —— 而其中一处是隔离面。
   * 两个字段一起给才有意义(只给 id 不给 type 时,不同对象的 id 理论上可以撞)。
   */
  target?: { type: string; id: string } | null;
}

/** 这次查询实际用的时区偏移(分钟)。平台侧没有租户可问 → 平台默认。
 *  **不导出** —— 外部没有消费方,而 `adminFirstPaint` 那条守卫按「文件里第一个
 *  `export async function` 就是读侧」认人,导出它会把读侧认成这个 helper。 */
async function auditTzOf(accountScope: { tenantId: string | null }): Promise<number> {
  return accountScope.tenantId === null ? DEFAULT_TZ_OFFSET_MIN : reportTzOf(accountScope.tenantId);
}

/**
 * 筛选面(**不含租户作用域**)。作用域一律在**查询点上**写出来 ——
 * 藏进这个函数的话,查询那一行看不出它带没带租户条件,而这是隔离面:
 * 隔离守卫(`test/tenantScopeGuard.test.ts`)判的就是查询点,
 * 而人来读代码时也该在同一行看见它。
 */
function filtersOf(q: AuditQuery, windowStart: Date): Prisma.AuditLogWhereInput {
  const from = q.from ?? windowStart;
  const createdAt: Prisma.DateTimeFilter = { gte: from };
  if (q.to) createdAt.lt = q.to;
  return {
    createdAt,
    ...(q.action ? { action: q.action } : {}),
    ...(q.actor ? { actorLabel: { contains: q.actor, mode: 'insensitive' as const } } : {}),
    // 类型大小写不敏感(2026-09-21 战役「风控与审计整改」T-tw78 #1):下拉现在按归一化(小写)
    // 值去重,而库里同一类型历史上有大小写不一致的写法(`tenant` / `Tenant`)—— 精确匹配会把
    // 选中「租户」却只筛出一半、另一半大小写的行漏掉。`targetId` 不受影响,仍精确匹配。
    ...(q.target ? { targetType: { equals: q.target.type, mode: 'insensitive' as const }, targetId: q.target.id } : {}),
  };
}

export async function listAdminAudit(q: AuditQuery) {
  const tz = await auditTzOf(q.accountScope);
  const windowStart = tzWindowStartUtc(new Date(), AUDIT_DEFAULT_DAYS, tz);
  const filters = filtersOf(q, windowStart);
  const limit = Math.min(Math.max(q.limit ?? AUDIT_PAGE_SIZE, 1), 200);

  // 游标:比上一页最后一行更早的行。`createdAt` 相等时用 `id` 做稳定次序,
  // 否则同一毫秒的多行会在翻页边界上重复或漏掉。
  const cursorWhere: Prisma.AuditLogWhereInput = q.cursor
    ? {
      OR: [
        { createdAt: { lt: q.cursor.createdAt } },
        { createdAt: q.cursor.createdAt, id: { lt: q.cursor.id } },
      ],
    }
    : {};

  // 多取一条来判断"还有没有更多" —— 比多跑一次 count 便宜,而且这一页不需要总数
  //(总数对"翻到很久以前"没有帮助,却要全表扫)。
  const rows = await prisma.auditLog.findMany({
    // 租户作用域**写在这一行**(见 `filtersOf` 的说明):
    // `accountScope` = 平台看 tenantId null,租户看自己的
    where: { ...q.accountScope, ...filters, ...cursorWhere },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
  });
  const hasMore = rows.length > limit;
  const logs = (hasMore ? rows.slice(0, limit) : rows).map((l) => ({
    id: l.id,
    action: l.action,
    actor: l.actorLabel ?? '系统',
    targetType: l.targetType,
    targetId: l.targetId,
    metadata: l.metadata,
    /** 来源 IP(`writeAudit` 自己从请求头取;系统任务 / 无请求上下文写的行是 null)。与其它字段同一个作用域:只给本组织。 */
    ip: l.ip,
    createdAt: l.createdAt,
  }));
  return { logs, hasMore, tzOffsetMin: tz, windowStart, defaultDays: AUDIT_DEFAULT_DAYS };
}

/**
 * 动作类型下拉的选项。**从库里当前存在的取**,不硬编码 ——
 * 硬编码的话新加的动作永远不在下拉里,而运营只会觉得"筛不出来"。
 * 限定在当前时间窗内(见文件头口径③)。
 */
export async function listAuditActions(q: Pick<AuditQuery, 'accountScope' | 'from' | 'to'>) {
  const tz = await auditTzOf(q.accountScope);
  const windowStart = tzWindowStartUtc(new Date(), AUDIT_DEFAULT_DAYS, tz);
  const rows = await prisma.auditLog.findMany({
    // 同样把作用域写在查询点上;时间窗来自 `filtersOf`(见文件头口径③)
    where: { ...q.accountScope, ...filtersOf({ ...q, accountScope: q.accountScope }, windowStart) },
    select: { action: true },
    distinct: ['action'],
    orderBy: { action: 'asc' },
    take: 200,
  });
  return rows.map((r) => r.action);
}

/**
 * 对象类型下拉的选项(2026-09-21,T33)。与动作下拉**同一口径**:从库里当前存在的取(不硬编码),
 * 限定在**时间窗**内(文件头口径③)。**只认时间窗,不带动作 / 操作者 / 对象筛选** ——
 * 选了一个类型之后下拉里只剩那一个,运营就没法换成别的了。
 */
export async function listAuditTargetTypes(q: Pick<AuditQuery, 'accountScope' | 'from' | 'to'>) {
  const tz = await auditTzOf(q.accountScope);
  const windowStart = tzWindowStartUtc(new Date(), AUDIT_DEFAULT_DAYS, tz);
  const rows = await prisma.auditLog.findMany({
    // 同样把作用域写在查询点上;窗口内的 distinct
    where: { ...q.accountScope, ...filtersOf({ accountScope: q.accountScope, from: q.from, to: q.to }, windowStart), targetType: { not: null } },
    select: { targetType: true },
    distinct: ['targetType'],
    orderBy: { targetType: 'asc' },
    take: 200,
  });
  return rows.map((r) => r.targetType).filter((t): t is string => t !== null);
}

/**
 * **导出全集**(2026-09-21,T33):当前筛选命中的**全部**行,不经游标分页。
 * 筛选、时间窗、租户作用域、排序与 `listAdminAudit` **同一份**(`filtersOf` + `accountScope`),
 * 所以页面上看到的与导出来的是同一批行。
 *
 * 上限是**硬的**:命中数超过 `max`,抛 `AuditExportTooLargeError`(业务拒绝、人话透出),**不截断** ——
 * 与游戏注单导出同一口径(那边原来的静默截断导出过 20 行残缺文件、审计还记了「导出成功」)。
 * 先数后取:超限时一行都不读出来。
 */
export async function exportAdminAudit(q: Omit<AuditQuery, 'cursor' | 'limit'> & { exportMax?: number }) {
  const max = q.exportMax ?? AUDIT_EXPORT_MAX;
  const tz = await auditTzOf(q.accountScope);
  const windowStart = tzWindowStartUtc(new Date(), AUDIT_DEFAULT_DAYS, tz);
  const filters = filtersOf(q, windowStart);

  const total = await prisma.auditLog.count({ where: { ...q.accountScope, ...filters } });
  const refusal = auditExportRefusal(total, max);
  if (refusal) throw new AuditExportTooLargeError(refusal);

  const rows = await prisma.auditLog.findMany({
    // 租户作用域写在这一行:平台导平台自己的(tenantId null),租户导本租户的
    where: { ...q.accountScope, ...filters },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    // 数完到取之间可能又写进来几行:多出来的不要,别让「命中数」与「行数」在上限边缘对不上
    take: max,
  });
  return {
    rows: rows.map((l) => ({
      action: l.action,
      actor: l.actorLabel ?? '系统',
      targetType: l.targetType,
      targetId: l.targetId,
      metadata: l.metadata,
      ip: l.ip,
      createdAt: l.createdAt,
    })),
    total,
    tzOffsetMin: tz,
    /** 实际用的时间窗起点(没传 `from` 时是租户时区的最近 7 个整天)—— 留痕要记它,不是记「没传」。 */
    windowFrom: q.from ?? windowStart,
    windowTo: q.to ?? null,
  };
}
