import { adminScope } from '@/lib/adminScope';
import { exportAdminAudit } from '@/lib/adminAuditList';
import { auditCsv } from '@/lib/adminAuditExport';
import { parseAuditFilters } from '@/lib/adminAuditFilterSpec';
import { writeAudit } from '@/lib/audit';
import { handleError } from '@/lib/api';

export const dynamic = 'force-dynamic';

/**
 * 审计日志**导出 CSV**(2026-09-21,战役「风控与审计整改」T33 · 盘点 #20)。
 * 先例:`api/admin/rounds/export/route.ts`。
 *
 * ── 三条口径 ────────────────────────────────────────────────────────────────
 * ① **筛选与列表接口同一份解析**(`parseAuditFilters`)、**取数与列表同一份读侧**(`exportAdminAudit` 与
 *    `listAdminAudit` 共用 `filtersOf`):运营看到的与导出来的是同一批行。
 * ② **作用域 `accountScope` 不变**:平台导平台自己的操作(tenantId null),租户导本租户的。**不是 `tenantFilter`。**
 *    权限沿用 `audit.view`,不新增权限。
 * ③ **导出本身留痕**:一份审计文件离开系统之后我方就管不着了,所以**谁在什么时候导了哪个窗口的多少行**必须查得到
 *    (`audit.export`,与后台其它批量动作同一个出口 `writeAudit`)。**只记条件与行数,不记内容**。
 *    先留痕、后返回文件:留痕写不进去 = 500、不出文件,不出现「导出了但没有痕迹」。
 */
export async function GET(req: Request) {
  try {
    const { accountScope, operator } = await adminScope('audit.view');
    const sp = new URL(req.url).searchParams;
    const filters = parseAuditFilters((k) => sp.get(k));

    // 命中数超过上限 → 读侧抛业务拒绝(人话),不截断
    const { rows, total, tzOffsetMin, windowFrom, windowTo } = await exportAdminAudit({ accountScope, ...filters });

    const csv = auditCsv(rows, tzOffsetMin);
    const stamp = new Date().toISOString().slice(0, 10);

    await writeAudit({
      tenantId: operator.tenantId,
      actorLabel: operator.email,
      action: 'audit.export',
      targetType: 'audit',
      metadata: {
        rows: rows.length,
        total,
        window: { from: windowFrom.toISOString(), to: windowTo ? windowTo.toISOString() : null },
        filters: {
          action: filters.action,
          actor: filters.actor,
          targetType: filters.target?.type ?? null,
          targetId: filters.target?.id ?? null,
        },
      },
    });

    return new Response(csv, {
      status: 200,
      headers: {
        // BOM 在 `auditCsv` 里加 —— Excel 不认 UTF-8 无 BOM,中文会是乱码。
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="audit-${stamp}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (e) {
    return handleError(e);
  }
}
