// 分类管理(平台)。2026-08-27 从「游戏目录」拆出来 —— 拆的是**这一页给谁看、怎么组装**,
// 不是「这个数怎么算、长什么样」:展示组件仍是 `GamesClient`,只多传一个 `section`。
// 复制一份组件的话,分类卡改一次要改两处,必漂(操作员/角色是同一条先例)。
import { pageGuard } from '@/lib/adminSession';
import { GamesClient } from '@/app/admin/games/GamesClient';

export default async function PlatformGameCategoriesPage() {
  await pageGuard('tenants.manage', { side: 'platform' });
  return <GamesClient isPlatform section="categories" />;
}
