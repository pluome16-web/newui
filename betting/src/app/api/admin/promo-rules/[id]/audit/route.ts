import { adminScope } from '@/lib/adminScope';
import { jsonOk, handleError } from '@/lib/api';
import { listAdminAudit } from '@/lib/adminAuditList';

// 单条活动的**操作日志**(2026-09-11 用户要求,PRD D-20:「每个任务都要记录日志」)。
//
// ── 为什么不直接用 `/api/admin/audit` ────────────────────────────────────
// 那个端点是**审计中心**,权限是 `audit.view`。能建活动的人(`marketing.manage`)不一定有它,
// 于是「看这条活动被谁改过」会变成一个点进去被弹回来的页签 —— 列一个点不进去的入口
// 比不列更糟。这条按**能看这条活动的人就能看它的操作日志**发,权限与活动页一致。
//
// **读侧是同一份**(`listAdminAudit`):租户作用域、时间窗、游标、返回形状全复用,
// 不另写一份查询 —— 另写的那份里最容易漏掉的正是租户条件。
//
// 时间窗:审计读侧默认只回最近 7 天。活动的操作日志要能看到「这条活动一路是怎么改的」,
// 所以显式把 `from` 放到很早 —— 不是不设,是设一个明确的下限(不设会让读侧回落到 7 天)。
const SINCE = new Date('2020-01-01T00:00:00.000Z');

export async function GET(req: Request, { params }: { params: { id: string } }) {
  try {
    const { accountScope } = await adminScope('marketing.manage', { tenantOnly: true });
    const sp = new URL(req.url).searchParams;
    const limitRaw = Number(sp.get('limit'));
    const r = await listAdminAudit({
      accountScope,
      from: SINCE,
      target: { type: 'PromoRule', id: params.id },
      limit: Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 100) : 30,
    });
    return jsonOk({ logs: r.logs, hasMore: r.hasMore, tzOffsetMin: r.tzOffsetMin });
  } catch (e) {
    return handleError(e);
  }
}
