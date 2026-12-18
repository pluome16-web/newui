import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { listExceptions, RECON_EXCEPTION_VIEWS, type ReconExceptionListParams } from '@/lib/reconExceptionList';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { EXCEPTION_ID_RE } from '@/lib/reconExceptionDeepLinkSpec';

/**
 * 差错台列表(T4)。视图 × 筛选 × 分页,租户只取会话(`tenantOnly: true`),不信传参。
 */

const schema = z.object({
  view: z.enum(RECON_EXCEPTION_VIEWS as unknown as [string, ...string[]]).default('all'),
  dimension: z.string().optional(),
  kind: z.string().optional(),
  severity: z.enum(['CRITICAL', 'NORMAL']).optional(),
  status: z.string().optional(),
  source: z.enum(['SYSTEM', 'SUPPORT', 'MANUAL']).optional(),
  ageBracket: z.enum(['WITHIN_1D', 'D1_3', 'D3_7', 'OVER_7D']).optional(),
  assigneeId: z.string().optional(),
  // 窗口日(T11b):法币渠道对账页三个页签的「去差错台」深链带它。
  windowDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '窗口日格式应为 YYYY-MM-DD').optional(),
  // 差错单 id(T15 第③段):余额调节页逐张链到 `?id=`,只筛这一张;形状与深链纯层同一份。
  id: z.string().regex(EXCEPTION_ID_RE, '差错单号格式不对').optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export async function GET(req: Request) {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const url = new URL(req.url);
    const parsed = schema.safeParse(Object.fromEntries(url.searchParams));
    if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? '参数错误');
    const { rows, total } = await listExceptions(operator.tenantId!, operator.id, parsed.data as ReconExceptionListParams);
    return jsonOk({ rows, total });
  } catch (e) {
    return handleError(e);
  }
}
