import { adminScope } from '@/lib/adminScope';
import { listAdminAudit, listAuditActions, listAuditTargetTypes, AUDIT_PAGE_SIZE } from '@/lib/adminAuditList';
import { auditDateParam, parseAuditFilters } from '@/lib/adminAuditFilterSpec';
import { jsonOk, handleError } from '@/lib/api';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    // Audit is scoped by the actor's org: platform sees platform actions
    // (tenantId null), each tenant sees only its own. Fully isolated.
    const { accountScope } = await adminScope('audit.view');
    const sp = new URL(req.url).searchParams;

    // 动作 / 对象类型下拉的选项(与列表同一个时间窗,见读侧口径③)。
    // 只认时间窗,**不解析对象筛选** —— 选项要能换,不能被已选的条件收窄成只剩一个。
    if (sp.get('facet') === 'actions') {
      return jsonOk({ actions: await listAuditActions({ accountScope, from: auditDateParam(sp.get('from')), to: auditDateParam(sp.get('to')) }) });
    }
    if (sp.get('facet') === 'targetTypes') {
      return jsonOk({ targetTypes: await listAuditTargetTypes({ accountScope, from: auditDateParam(sp.get('from')), to: auditDateParam(sp.get('to')) }) });
    }

    // **筛选解析与导出接口同一份**(`parseAuditFilters`):命中数与导出行数不许对不上。
    // 对象类型与对象 ID 只给一个 → 400 明确提示,不静默忽略。
    const filters = parseAuditFilters((k) => sp.get(k));

    // 游标要两段一起给:少给 id 的话同一毫秒的多行会在翻页边界重复或漏掉。
    const cAt = auditDateParam(sp.get('cursorAt'));
    const cId = sp.get('cursorId');
    const cursor = cAt && cId ? { createdAt: cAt, id: cId } : null;

    // `limit` 此前是被忽略的(读侧写死 take:100)—— 现在它真的生效,上界在读侧夹住
    const limitRaw = Number(sp.get('limit'));
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : AUDIT_PAGE_SIZE;

    return jsonOk(await listAdminAudit({ accountScope, ...filters, cursor, limit }));
  } catch (e) {
    return handleError(e);
  }
}
