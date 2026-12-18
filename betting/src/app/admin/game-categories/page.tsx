// 分类管理(租户)。2026-08-28 从「游戏上架」拆出来 —— 与平台侧 2026-08-27 那次同一条理由:
// 分类是上线时配一次的东西(8 个),游戏上架是每天翻的(2366 款、服务端分页),
// 挤在一页时运营每次进来都要先滑过一整块不会动的分类卡。
//
// 拆的是**这一页给谁看、怎么组装**,不是「这个数怎么算、长什么样」:
// 展示组件仍是 `GamesClient`,只多传一个 `section`。复制一份组件的话,
// 分类卡改一次要改两处,必漂(操作员/角色、平台游戏库都是同一条先例)。
import { pageGuard } from '@/lib/adminSession';
import { GamesClient } from '../games/GamesClient';

export default async function TenantGameCategoriesPage() {
  // 权限与「游戏上架」同一个:分类与上架是同一件事的两半,分成两个权限位
  // 会造出「能上架但改不了分类」这种没人想要的中间态。
  await pageGuard('games.manage', { side: 'tenant' });
  return <GamesClient isPlatform={false} section="categories" />;
}
