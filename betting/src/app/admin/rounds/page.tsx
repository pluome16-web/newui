import { pageGuard } from '@/lib/adminSession';
import { tenantFilterOf } from '@/lib/adminScope';
import { listAdminRounds } from '@/lib/adminRoundList';
import { defaultRoundsRange } from '@/lib/adminRoundSpec';
import { tenantById, tenantTzOffsetMin } from '@/lib/tenant';
import { toJsonSafe } from '@/lib/api';
import { RoundsTable } from './RoundsTable';

export default async function RoundsPage() {
  const op = await pageGuard('rounds.view', { tenantOnly: true });
  // 默认时间窗按**租户时区**算,并把同一份日期串传给客户端做表单预填 ——
  // 客户端自己算一遍的话按浏览器时区算,运营在别的时区打开就与首屏这一页对不上。
  const tenant = op.tenantId ? await tenantById(op.tenantId) : null;
  const tz = tenant ? tenantTzOffsetMin(tenant) : undefined;
  const range = defaultRoundsRange(new Date(), tz ?? 480);
  // 首屏(默认窗口、无其它筛选)服务端直出;一律过 `toJsonSafe`。
  const { rounds, total, facet } = toJsonSafe(await listAdminRounds({
    tenantFilter: tenantFilterOf(op), from: range.from, to: range.to, tzOffsetMin: tz,
  }));
  return <RoundsTable initialRows={rounds} initialTotal={total} initialFacet={facet} defaultRange={range} />;
}
