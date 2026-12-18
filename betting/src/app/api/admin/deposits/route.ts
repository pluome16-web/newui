import { adminScope } from '@/lib/adminScope';
import { listAdminDeposits } from '@/lib/adminDepositList';
import { toUsdCents } from '@/lib/rates';
import { jsonOk, handleError } from '@/lib/api';
import { tenantById, tenantTzOffsetMin } from '@/lib/tenant';

// Format on-chain base units to a human token amount for display.
// Tenant backoffice: deposit orders (both crypto + fiat) for the operator's
// tenant, with a pending-arrival (un-credited fiat) summary. Tenant-scoped.
export async function GET(req: Request) {
  try {
    const { tenantFilter, operator } = await adminScope('deposits.view', { tenantOnly: true });
    const sp = new URL(req.url).searchParams;
    // 读侧在 `@/lib/adminDepositList`(2026-08-27 搬出去,页面要服务端直出首屏)。
    // 日期边界按**租户时区**解释(ADR-42):按服务器时区解释会让边界那几笔跑到隔壁那一天。
    const tenant = operator.tenantId ? await tenantById(operator.tenantId) : null;
    return jsonOk(await listAdminDeposits({
      tenantFilter, method: sp.get('method'), status: sp.get('status'),
      recon: sp.get('recon'), user: sp.get('user'), q: sp.get('q'),
      page: sp.get('page'), pageSize: sp.get('pageSize'),
      from: sp.get('from'), to: sp.get('to'),
      tzOffsetMin: tenant ? tenantTzOffsetMin(tenant) : undefined,
      tenant, // 「牌价旧了没有」那条提醒(FP-07)由读侧算 —— 两个调用方都要传
    }));
  } catch (e) {
    return handleError(e);
  }
}
