import { notFound } from 'next/navigation';
import { resolveTenant } from '@/lib/tenant';
import { getCurrentUser, isSignedInOnSuspendedSite } from '@/lib/auth';
import { hallPage } from '@/lib/gameBrowse';
import { HallBrowser } from '@/components/games/HallBrowser';
import { provHall } from '@/app/games/providers';

// 厂商厅:按游戏方逛的落点(2026-07-28「按游戏方分厅」)。
// **与 /games、/games/category/[cat] 是同一个组件的第三种初始状态** —— 三个地址共用
// 左树与网格,玩家换厅不用重新认路。
//
// 地址是对外资产:首页厂商楼层的「全部 N 款 ›」、游戏厅左树的厂商区块都指向这里,
// 租户后台配的 Banner ctaHref 也能直接填。所以必须是真实路由,不能做成前端筛选状态。
//
// 该租户没上架这家厂商的游戏 → 404(与分类厅同一口径:空厅不会进清单,也就不该有页面)。
export default async function ProviderHallPage({ params }: { params: { provider: string } }) {
  const tenant = await resolveTenant();
  if (!tenant) notFound();
  const active = provHall(params.provider);
  const [{ halls, provHalls, first, chips }, user] = await Promise.all([
    hallPage(tenant.id, active),
    getCurrentUser().catch(() => null),
  ]);

  // 空厅不会进 `provHalls`(计数与左树同源),所以「不在清单里」= 本租户没上架这家的游戏。
  if (!provHalls.some((h) => h.id === active)) notFound();

  // 本站停用时已登录的玩家也算已登录:点游戏由游戏页拒绝并送去钱包页,不弹登录框
  const loggedIn = !!user || (await isSignedInOnSuspendedSite());
  return <HallBrowser halls={halls} provHalls={provHalls} first={first} chips={chips} active={active} loggedIn={loggedIn} />;
}
