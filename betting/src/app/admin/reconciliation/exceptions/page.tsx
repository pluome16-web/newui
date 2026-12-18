import { pageGuard } from '@/lib/adminSession';
import { exceptionsDeepLinkFilters } from '@/lib/reconExceptionDeepLinkSpec';
import { listExceptions } from '@/lib/reconExceptionList';
import { toJsonSafe } from '@/lib/api';
import { ExceptionsClient } from './ExceptionsClient';
import type { ReconExceptionRow } from './types';

export default async function ReconciliationExceptionsPage({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const operator = await pageGuard('recon.manage', { tenantOnly: true });
  // 深链 `?dimension=&kind=&window=`(T11b,法币渠道对账页「去差错台」):只做打开时的初始筛选。
  // 深链 `?id=`(T15 第③段,余额调节页逐张链到这里):**首屏服务端直出那一张**,与列表接口读同一个 `listExceptions`
  // (租户只取会话;别的租户的 id 查出来是空列表,不透露那张单在不在)。
  const initialFilters = exceptionsDeepLinkFilters(searchParams);
  let initialList: { rows: ReconExceptionRow[]; total: number } | null = null;
  if (initialFilters?.id) {
    const r = await listExceptions(operator.tenantId!, operator.id, { view: 'all', ...initialFilters, page: 1, pageSize: 20 });
    initialList = toJsonSafe(r) as unknown as { rows: ReconExceptionRow[]; total: number };
  }
  return <ExceptionsClient meActorId={operator.id} initialFilters={initialFilters} initialList={initialList} />;
}
