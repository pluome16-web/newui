import { notFound } from 'next/navigation';
import { resolveTenant } from '@/lib/tenant';
import { getCurrentUser, isSignedInOnSuspendedSite } from '@/lib/auth';
import { hallPage } from '@/lib/gameBrowse';
import { HallBrowser } from '@/components/games/HallBrowser';

// 厅内页:首页楼层「全部 N 款 ›」与顶栏品类条的落点(路径参数 = 分类 id)。
// **与 /games 是同一个组件**,只是左树选中项不同(2026-07-26 阶段 4)——
// 改版前这里是一张孤岛网格:整页零个通向其他厅的链接,而顶栏品类条在移动端根本不渲染,
// 手机玩家想从电子去真人,只能先退回上一页。
// 分类不存在或该租户下无游戏 → 404(空厅不会进 buildCategoryList,也就不会出现在左树里)。
export default async function CategoryPage({ params }: { params: { cat: string } }) {
  const tenant = await resolveTenant();
  if (!tenant) notFound();
  const [{ halls, provHalls, first, chips }, user] = await Promise.all([
    hallPage(tenant.id, params.cat),
    getCurrentUser().catch(() => null),
  ]);

  // 空厅不会进 `halls`(计数与左树同源),所以「不在清单里」= 这个厅对本租户不存在。
  if (!halls.some((h) => h.id === params.cat)) notFound();

  // 本站停用时已登录的玩家也算已登录:点游戏由游戏页拒绝并送去钱包页,不弹登录框
  const loggedIn = !!user || (await isSignedInOnSuspendedSite());
  return <HallBrowser halls={halls} provHalls={provHalls} first={first} chips={chips} active={params.cat} loggedIn={loggedIn} />;
}
