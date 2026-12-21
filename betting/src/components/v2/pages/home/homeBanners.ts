// /v2 首页横幅的服务端取数(P2 起;T02c 收敛成只调 `bannerSlides`,D-675 ④)。**只给服务端页面用**
// (`src/app/v2/page.tsx` 与宽屏登录 / 注册背后挂的首页),客户端组件不许 import(会把 prisma 带进浏览器包)。
//
// 与旧首页同一个读侧:`getEnabledBanners` → `bannerSlides`(缺图跳过、没配链接 = `#`、四张图回退链),
// 租户只信 Host(`resolveTenant`)。取失败与旧首页 `block('Banner', …)` 同一个处理:记一条 `[home] Banner 取数失败` 的
// warn、返回空列表 → 整块不渲染。设计稿是单一浅色主题,所以手机用移动亮色图、宽屏用桌面亮色图。

import { resolveTenant } from '@/lib/tenant';
import { getEnabledBanners } from '@/lib/banners';
import { bannerSlides } from '@/lib/homePage';
import type { V2BannerSlide } from './HomeBanner';

export async function loadV2BannerSlides(): Promise<V2BannerSlide[]> {
  const tenant = await resolveTenant();
  if (!tenant) return [];
  try {
    return bannerSlides(await getEnabledBanners(tenant.id)).map((b) => ({ href: b.href, mobile: b.mobLight, desk: b.deskLight }));
  } catch (e) {
    console.warn('[home] Banner 取数失败,该块本次不渲染:', e instanceof Error ? e.message : e);
    return [];
  }
}
