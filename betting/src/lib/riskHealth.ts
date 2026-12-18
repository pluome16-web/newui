import 'server-only';
import { prisma } from './prisma';
import { buildRiskHealth, riskTimeoutCutoff, RISK_OPEN_STATUS, type RiskHealthOverview } from './riskHealthSpec';

/**
 * 平台「风控健康度」的读侧(2026-09-21,战役「风控与审计整改」T43)。
 *
 * **只读案件计数,不读案件内容**:平台看不到玩家名 / 类型 / 详情(决定 8)。
 * **不逐租户循环**:两次 `groupBy`(按租户 × 严重度的未结数、按租户的超时未结数)+ 一次租户名单,
 * 查询次数与租户数无关。跨租户的全局聚合,登记在 `crossTenantSweeps.ts`(它的输出就是按租户分行的表)。
 * 只有平台侧服务状况接口在 `isPlatform` 时才调它;租户侧不渲染这一块。
 */
export async function riskHealthOverview(nowMs: number = Date.now()): Promise<RiskHealthOverview> {
  const cutoff = riskTimeoutCutoff(nowMs);
  const [bySeverity, timedOut, tenants] = await Promise.all([
    prisma.riskFlag.groupBy({ by: ['tenantId', 'severity', 'status'], where: { status: RISK_OPEN_STATUS }, _count: { _all: true } }),
    prisma.riskFlag.groupBy({ by: ['tenantId', 'status'], where: { status: RISK_OPEN_STATUS, createdAt: { lt: cutoff } }, _count: { _all: true } }),
    prisma.tenant.findMany({ select: { id: true, name: true, slug: true } }),
  ]);
  return buildRiskHealth(
    bySeverity.map((r) => ({ tenantId: r.tenantId, severity: r.severity, status: r.status, count: r._count._all })),
    timedOut.map((r) => ({ tenantId: r.tenantId, status: r.status, count: r._count._all })),
    tenants,
  );
}
