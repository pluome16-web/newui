import { redirect } from 'next/navigation';
import { isSignedInOnSuspendedSite } from '@/lib/auth';

// 登录已改为全局弹窗(AuthModal)。本路由保留为深链入口:受保护页的
// redirect('/login')、老书签、外部链接都重定向到首页并自动弹出登录框。
//
// 停用站点上已登录的玩家被别的页面拒绝后也会到这里:他不缺登录,送去钱包页(有停用横幅、能提现),不再弹登录框。
export default async function LoginPage() {
  if (await isSignedInOnSuspendedSite()) redirect('/wallet');
  redirect('/?auth=login');
}
