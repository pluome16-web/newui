import { redirect } from 'next/navigation';
import { requirePlayerUiV2 } from '../../gate';
import { firstParam, signedInHere } from '../signedIn';
import { safeV2Next } from '@/lib/v2/nextPath';
import V2AuthView from '@/components/v2/pages/auth/V2AuthView';
import { HomeWideBackdrop } from '@/components/v2/pages/home/HomePage';
import { loadV2BannerSlides } from '@/components/v2/pages/home/homeBanners';
// 宽屏背后挂的首页要首页那三处字号下限(同首页 page.tsx 的引法)。
import '@/components/v2/pages/home/home.css';

export const dynamic = 'force-dynamic';
// 不写 metadata:标签页标题沿用根布局 `generateMetadata` → `playerSiteMeta(本租户品牌名)`(X9 #32 · D-706,与首页 / 大厅同一份)。

// /v2 登录页(P1)。已登录 → 服务端直接回 `?next=`(过 safeV2Next,只认 /v2 开头);未登录 → 登录表单。
// 宽屏时背后是首页宽屏视图(T02c,设计稿 `pcAuth()`;横幅与首页同一份取数),手机不渲染它。
export default async function V2LoginPage({ searchParams }: { searchParams: { next?: string | string[] } }) {
  await requirePlayerUiV2();
  const next = firstParam(searchParams.next);
  if (await signedInHere()) redirect(safeV2Next(next));
  const slides = await loadV2BannerSlides();
  return (
    <>
      <HomeWideBackdrop banners={slides} />
      <V2AuthView mode="login" next={next} />
    </>
  );
}
