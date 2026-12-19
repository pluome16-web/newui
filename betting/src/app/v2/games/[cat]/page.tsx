import { notFound, redirect } from 'next/navigation';
import { requirePlayerUiV2 } from '../../gate';
import { resolveTenant } from '@/lib/tenant';
import { getCurrentUser } from '@/lib/auth';
import { browseGames, hallPage } from '@/lib/gameBrowse';
import { loadCategoryMaps } from '@/lib/gameCategories';
import { V2_GAME_CATEGORIES } from '@/lib/v2/actions';
import { V2_HALL_MAP, v2HallKey, v2PlayHref } from '@/components/v2/pages/games/hallMap';
import { toLobbyGame, type V2LobbyGame } from '@/components/v2/pages/games/browse';
import GamesLobby, { type V2LobbyChip } from '@/components/v2/pages/games/GamesLobby';

// /v2 游戏大厅(P3)。七个设计稿分类各对一个平台厅(对应表 `hallMap.ts`),对不上的显示设计稿空态。
// 首屏:服务端调旧大厅同一个函数 `hallPage(tenant.id, 厅 id)`(D-661);翻页 / 搜索 / 厂商筛选走 `GET /api/games/browse`。
// 租户只信 Host(`resolveTenant`),会话只认本域名租户(与外壳布局同一判定)。
//
// `?play=<code>`:未登录点游戏 → 登录 → 回到这里带着它。**只在本租户目录里查**这个 code(`v2PlayHref`):
// 查到且已登录 → 重定向到目录给的 `href`;查不到 / 未登录 / 维护中 → 忽略参数照常显示大厅。

export const dynamic = 'force-dynamic';

export default async function V2GamesPage({ params, searchParams }: { params: { cat: string }; searchParams: Record<string, string | string[] | undefined> }) {
  await requirePlayerUiV2();
  const cat = params.cat;
  if (!V2_GAME_CATEGORIES.includes(cat)) notFound();

  const [tenant, user] = await Promise.all([resolveTenant(), getCurrentUser().catch(() => null)]);
  const loggedIn = !!(tenant && user && user.tenantId === tenant.id);

  const play = searchParams.play;
  if (loggedIn && tenant && typeof play === 'string' && play) {
    let href: string | null = null;
    try {
      const found = await browseGames(tenant.id, { q: play, limit: Number.MAX_SAFE_INTEGER });
      href = v2PlayHref(found.items, play);
    } catch (e) {
      console.error('[v2/games] 回跳游戏时查目录失败,照常显示大厅', e);
    }
    if (href) redirect(href);
  }

  let failed = false;
  let hall: string | null = null;
  let items: V2LobbyGame[] = [];
  let total = 0;
  let nextOffset: number | null = null;
  let chips: V2LobbyChip[] = [];
  const hallIds: Record<string, string | null> = {};
  if (tenant) {
    try {
      const maps = await loadCategoryMaps(tenant.id);
      for (const c of V2_GAME_CATEGORIES) {
        const key = V2_HALL_MAP[c];
        hallIds[c] = key ? (maps.byKey.get(key)?.id ?? null) : null;
      }
      const key = v2HallKey(cat);
      hall = key ? hallIds[cat] : null;
      if (hall) {
        const page = await hallPage(tenant.id, hall);
        items = page.first.items.map(toLobbyGame);
        total = page.first.total;
        nextOffset = page.first.nextOffset;
        chips = page.chips.map((c) => ({ id: c.id, label: c.label }));
      }
    } catch (e) {
      console.error('[v2/games] 大厅取数失败,显示错误态', e);
      failed = true;
    }
  }

  return (
    <GamesLobby
      cat={cat}
      hall={hall}
      hallIds={hallIds}
      first={{ items, total, nextOffset }}
      chips={chips}
      failed={failed}
    />
  );
}
