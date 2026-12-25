import { redirect } from 'next/navigation';
import { requirePlayerUiV2 } from '../../gate';
import { firstParam, signedInEvenIfSuspended, signedInHere } from '../signedIn';
import { safeV2Next, v2SuspendedNext } from '@/lib/v2/nextPath';
import { normalizeReferralCodeInput } from '@/lib/referralCodeSpec';
import V2AuthView from '@/components/v2/pages/auth/V2AuthView';
import { loadV2BannerSlides } from '@/components/v2/pages/home/homeBanners';
// 背后挂的首页要首页的手写样式(字号下限、首页让出底栏;同首页 page.tsx 的引法);手机登录浮层的摆位在 auth.css(X12)。
// 在页面这里引:组件单测直出时不经 CSS 加载器。
import '@/components/v2/pages/home/home.css';
import '@/components/v2/pages/auth/auth.css';

export const dynamic = 'force-dynamic';
// 不写 metadata:标签页标题沿用根布局 `generateMetadata` → `playerSiteMeta(本租户品牌名)`(X9 #32 · D-706,与首页 / 大厅同一份)。

// /v2 注册页(P1)。邀请码与旧注册页同一口径:服务端读 `?ref=`(推广链接带来的码),规范化后预填;已登录 → 回 `?next=`。
// 手机、宽屏都是盖在首页上的浮层(X12 · D-712;设计稿 `showAuth()` / `pcAuth()`),背后的首页由 V2AuthView 按外壳 wide 画;
// 横幅与首页同一份取数(`loadV2BannerSlides`),本页不另取别的。
export default async function V2RegisterPage({ searchParams }: { searchParams: { next?: string | string[]; ref?: string | string[] } }) {
  await requirePlayerUiV2();
  const next = firstParam(searchParams.next);
  if (await signedInHere()) redirect(safeV2Next(next));
  if (await signedInEvenIfSuspended()) redirect(v2SuspendedNext(next)); // 本站停用
  const ref = normalizeReferralCodeInput(firstParam(searchParams.ref)).slice(0, 64) || undefined;
  const slides = await loadV2BannerSlides();
  return <V2AuthView mode="register" next={next} linkRef={ref} banners={slides} />;
}
