import { redirect } from 'next/navigation';

// 注册已改为全局弹窗(AuthModal)。本路由保留为深链入口 —— 对外分享的邀请链接
// `${origin}/register?ref=CODE` 必须继续有效,所以把 ref 透传到首页 query。
export default function RegisterPage({ searchParams }: { searchParams: { ref?: string } }) {
  const ref = searchParams.ref ? `&ref=${encodeURIComponent(searchParams.ref)}` : '';
  redirect(`/?auth=register${ref}`);
}
