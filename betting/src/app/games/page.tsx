import { resolveTenant } from '@/lib/tenant';
import { getCurrentUser, isSignedInOnSuspendedSite } from '@/lib/auth';
import { hallPage } from '@/lib/gameBrowse';
import { HallBrowser } from '@/components/games/HallBrowser';
import { ALL_HALL } from '@/lib/gameBrowseSpec';

// 「全部游戏」= 游戏厅界面的「全部」状态。**与 /games/category/[cat] 是同一个组件**
// (2026-07-26 阶段 4):改版前这两个地址各有桌面/移动两套形态,共四种界面,
// 玩家每换一个入口就要重新认一次路。
// 顶栏品类条末位「全部游戏」与移动 Tab 的「游戏」都指向这里。
//
// 2026-08-14:左树计数与首屏那一页都由服务端算好(`hallPage`),不再把整份目录
// 序列化给浏览器 —— 千款目录下那是 1.41MB,而首屏看得见的只有几十款。
export default async function GamesIndexPage() {
  const tenant = await resolveTenant();
  const [data, user] = await Promise.all([
    tenant
      ? hallPage(tenant.id, ALL_HALL)
      : Promise.resolve({ halls: [], provHalls: [], first: { items: [], total: 0, nextOffset: null }, chips: [] }),
    getCurrentUser().catch(() => null),
  ]);
  // 本站停用时已登录的玩家也算已登录:点游戏由游戏页拒绝并送去钱包页,不弹登录框
  const loggedIn = !!user || (await isSignedInOnSuspendedSite());
  return <HallBrowser halls={data.halls} provHalls={data.provHalls} first={data.first} chips={data.chips} active={ALL_HALL} loggedIn={loggedIn} />;
}
