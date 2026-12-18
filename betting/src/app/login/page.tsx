import { redirect } from 'next/navigation';

// 登录已改为全局弹窗(AuthModal)。本路由保留为深链入口:受保护页的
// redirect('/login')、老书签、外部链接都重定向到首页并自动弹出登录框。
export default function LoginPage() {
  redirect('/?auth=login');
}
