import { pageGuard } from '@/lib/adminSession';
import { tenantById, tenantTzOffsetMin } from '@/lib/tenant';
import { tenantDayKey } from '@/lib/cashbackPeriods';
import { DEFAULT_TZ_OFFSET_MIN } from '@/lib/reportWindow';
import { listMemberLedger, memberOfTenant } from '@/lib/adminMemberLedger';
import { toJsonSafe } from '@/lib/api';
import { MemberLedgerClient } from './MemberLedgerClient';

// 后台「会员账变」(PRD 2026-10-03-member-funds-and-ledger §3.2):资金管理 → 会员账变。
// 地址参数 `userId` 是**预选会员**(用户详情里的「查看账变」带过来)。会员由服务端在本租户内查好当 props 传下去 ——
// 客户端不读 `window.location`(首渲染两边取值不同 = 水合失败);查不到(别的租户的 id、已删的)就当没带。
// 默认时间范围最近 30 天,按**站点时区**算好再传下去(浏览器所在时区可能不同)。
export default async function MemberLedgerPage({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const op = await pageGuard('transactions.view', { tenantOnly: true });
  const tenant = op.tenantId ? await tenantById(op.tenantId) : null;
  const tz = tenant ? tenantTzOffsetMin(tenant) : DEFAULT_TZ_OFFSET_MIN;
  const now = new Date();
  const range = { from: tenantDayKey(new Date(now.getTime() - 29 * 86_400_000), tz), to: tenantDayKey(now, tz) };
  const raw = searchParams.userId;
  const userId = (Array.isArray(raw) ? raw[0] : raw) || '';
  const member = tenant && userId ? await memberOfTenant(tenant.id, userId) : null;
  // 带了会员就首屏直出第一页;没带就是一个选人框(每行的余额要从这个会员第一笔累加,没有会员算不出来)。
  const initial = tenant && member
    ? toJsonSafe(await listMemberLedger({ tenantId: tenant.id, tzOffsetMin: tz, userId: member.id, ...range }))
    : null;
  return <MemberLedgerClient initialMember={member} initialRange={range} initialData={initial} />;
}
