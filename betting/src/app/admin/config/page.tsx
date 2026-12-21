import { pageGuard } from '@/lib/adminSession';
import { BUILTIN_CATEGORIES } from '@/lib/gameCategories';
import { v2HiddenHalls } from '@/components/v2/pages/games/hallMap';
import { ConfigClient } from './ConfigClient';

export default async function ConfigPage() {
  await pageGuard('settings.manage', { tenantOnly: true });
  // 「新版玩家前端」开关说明里那几个在 /v2 看不到的厅名(X11):口径是 hallMap 的 `V2_HALL_MAP`,
  // 内置分类表是 server-only,所以在这里取好传下去,表单里不另写名单。
  return <ConfigClient v2HiddenHalls={v2HiddenHalls(BUILTIN_CATEGORIES).map((c) => c.label)} />;
}
