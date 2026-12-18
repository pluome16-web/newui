import 'server-only';
import { tenantById, tenantTzOffsetMin, DEFAULT_TZ_OFFSET_MIN } from './tenant';
import { prisma } from './prisma';

/**
 * 报表层拿「这个租户按哪个时区切日」的**唯一入口**(2026-08-11)。
 *
 * 口径与理由写在 `reportWindow.ts` 头部;这里只负责把它从库里取出来。
 * 单独成一个函数而不是各处 `tenantById + tenantTzOffsetMin`,是为了让守卫能钉住
 * 「报表查询必须问过时区」——散在各处的话,漏一处的表现是那张表悄悄按 UTC 归日。
 *
 * 取不到租户(跨租户报表里被删的租户、或调用方传了脏 id)时回落 480,
 * **与 `tenantTzOffsetMin` 的默认值一致** —— 两处默认值不同的话,
 * 同一个租户在两条路径上会归到不同的日。
 */
export async function reportTzOf(tenantId: string): Promise<number> {
  const t = await tenantById(tenantId);
  return t ? tenantTzOffsetMin(t) : DEFAULT_TZ_OFFSET_MIN;
}

/**
 * 跨租户报表用:在 SQL 里就地取每个租户自己的时区。
 *
 * 平台报表一条查询要覆盖多个租户,而它们可能配了**不同**的时区 ——
 * 在 JS 里取一个值传进去就等于把所有租户按同一把尺子切,那正是这次要修掉的东西。
 * 用法(必须 join `"Tenant" t`):
 *   `to_char(j."createdAt" + ${TENANT_TZ_SHIFT_SQL}, 'YYYY-MM-DD')`
 *
 * `config->>'timezone'` 取不到或不是数字时回落 480,与 `tenantTzOffsetMin` 同默认。
 */
export const TENANT_TZ_SHIFT_SQL =
  `(COALESCE(NULLIF(t.config->>'timezone', '')::int, 480) * INTERVAL '1 minute')`;

/**
 * 跨租户报表的**窗口**该从哪一刻开始(2026-08-12,ADR-42 批一)。
 *
 * ── 为什么这里需要一个专门的判断 ──────────────────────────────────────────
 * 「最近 7 天」对单个租户是明确的:它自己时区的 7 个整天。
 * 但平台报表一条 SQL 要覆盖所有租户,而它们的「今天 00:00」落在**不同的 UTC 时刻**上。
 * 取任何一个租户的日界当窗口,都会把偏东租户的**最早那天**截掉一段
 * (表现是那一天的数偏小,而没有任何东西会报错)。
 *
 * 所以取**最宽**的那个:偏移最大(最东)的租户的日界最早,用它当下界,
 * 每个租户的 N 个整天就都被完整覆盖。多捞进来的那点行会被
 * **按租户各自的时区归日**分到窗口外的桶里 —— 调用方按自己的轴取数,不受影响。
 * ⚠️ 但**合计**必须按轴上的桶累加,不能直接把所有行加起来
 * (否则合计里含了轴外那点行 → 「合计 ≠ 各列之和」,计费口径自相矛盾)。
 */
export async function widestTenantTzOffsetMin(): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ mx: number | null }>>`
    SELECT MAX(COALESCE(NULLIF(config->>'timezone', '')::int, 480))::int AS mx FROM "Tenant"`;
  const mx = rows[0]?.mx;
  return typeof mx === 'number' && Number.isFinite(mx) ? mx : DEFAULT_TZ_OFFSET_MIN;
}
