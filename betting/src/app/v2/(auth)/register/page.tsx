import { redirect } from 'next/navigation';
import { requirePlayerUiV2 } from '../../gate';
import { firstParam, signedInHere } from '../signedIn';
import { safeV2Next } from '@/lib/v2/nextPath';
import { normalizeReferralCodeInput } from '@/lib/referralCodeSpec';
import V2AuthView from '@/components/v2/pages/auth/V2AuthView';
import { HomeWideBackdrop } from '@/components/v2/pages/home/HomePage';
import { loadV2BannerSlides } from '@/components/v2/pages/home/homeBanners';
// 宽屏背后挂的首页要首页那三处字号下限(同首页 page.tsx 的引法)。
import '@/components/v2/pages/home/home.css';

export const dynamic = 'force-dynamic';
// 不写 metadata:标签页标题沿用根布局 `generateMetadata` → `playerSiteMeta(本租户品牌名)`(X9 #32 · D-706,与首页 / 大厅同一份)。

// /v2 注册页(P1)。邀请码与旧注册页同一口径:服务端读 `?ref=`(推广链接带来的码),规范化后预填;已登录 → 回 `?next=`。
// 宽屏时背后是首页宽屏视图(T02c,设计稿 `pcAuth()`;横幅与首页同一份取数),手机不渲染它。
export default async function V2RegisterPage({ searchParams }: { searchParams: { next?: string | string[]; ref?: string | string[] } }) {
  await requirePlayerUiV2();
  const next = firstParam(searchParams.next);
  if (await signedInHere()) redirect(safeV2Next(next));
  const ref = normalizeReferralCodeInput(firstParam(searchParams.ref)).slice(0, 64) || undefined;
  const slides = await loadV2BannerSlides();
  return (
    <>
      <HomeWideBackdrop banners={slides} />
      <V2AuthView mode="register" next={next} linkRef={ref} />
    </>
  );
}
