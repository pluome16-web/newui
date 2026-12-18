import { pageGuard } from '@/lib/adminSession';
import { ReconciliationClient } from './ReconciliationClient';

/**
 * 对账总览(T18,战役「对账优化」,PRD §5.1 T1 页):旧「对账管理」路径原地改放总览,权限不变。
 * `?from=&to=` 只原样转给总览接口(校验在接口,不合法的日期接口回 400、页面显示原因)。
 */
export default async function ReconciliationPage({ searchParams }: { searchParams: { from?: string | string[]; to?: string | string[] } }) {
  await pageGuard('recon.manage', { tenantOnly: true });
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || null;
  const from = one(searchParams.from);
  const to = one(searchParams.to);
  return <ReconciliationClient from={from && to ? from : null} to={from && to ? to : null} />;
}
