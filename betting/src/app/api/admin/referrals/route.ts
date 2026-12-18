import { adminScope } from '@/lib/adminScope';
import { listAdminReferrals } from '@/lib/adminReferralList';
import { jsonOk, handleError } from '@/lib/api';

// Referral commission records + per-referrer summary.
// 分页与两个筛选(推广人 / 被推荐人)都在服务端(2026-09-11,返佣盘点 #6)。
// 读侧在 `@/lib/adminReferralList`(2026-08-27 搬出去,页面要服务端直出首屏)。
// 参数的宽容口径与其他列表一致:认不出来的页码回落第一页,空筛选当「没筛」。
export async function GET(req: Request) {
  try {
    const { tenantFilter } = await adminScope('referrals.view', { tenantOnly: true });
    const sp = new URL(req.url).searchParams;
    return jsonOk(await listAdminReferrals({
      tenantFilter,
      referrer: sp.get('referrer'),
      referee: sp.get('referee'),
      page: sp.get('page'),
      pageSize: sp.get('pageSize'),
      kind: sp.get('kind'),
      zeroOnly: sp.get('zeroOnly'),
    }));
  } catch (e) {
    return handleError(e);
  }
}
