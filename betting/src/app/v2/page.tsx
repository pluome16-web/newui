import { requirePlayerUiV2 } from './gate';
import { resolveTenant } from '@/lib/tenant';
import { loadHomePage } from '@/lib/homePage';
import { HomePage } from '@/components/v2/pages/home/HomePage';
import type { V2BannerSlide } from '@/components/v2/pages/home/HomeBanner';
// 首页的字号下限(设计稿里渲染不到 12px 的三处,选择器都在 `.w2` 之下)。在页面这里引:组件单测直出时不经 CSS 加载器。
import '@/components/v2/pages/home/home.css';

// /v2 首页(P2;设计稿 guest / home 两个视图 + 宽屏 `pcHome()`)。第一句调开关闸(理由见 `./gate.ts`)。
//
// 服务端只取横幅:调**旧首页同一个读侧** `loadHomePage(...).banners`(`getEnabledBanners` → `bannerSlides`,
// 缺图跳过、没配链接 = `#`),租户只信 Host(`resolveTenant`)。`bannerSlides` 没有导出、`src/lib/` 本单不碰,
// 所以整份调 `loadHomePage`(按访客取,代价 = 旧首页访客首屏的同一组查询);横幅那一块取失败由它记 warn、返回空列表 → 整块不渲染。
// 收敛条件:补丁单把 `bannerSlides` 导出后,这里改成只调它。
// 设计稿是单一浅色主题(`color-scheme:light`),所以手机用移动亮色图、宽屏用桌面亮色图(回退链已在 `bannerSlides` 里解析好)。
//
// 访客 / 已登录不在这里判:外壳布局已在服务端取了会话(只认本域名租户),页面组件读同一份 `member`。
export const dynamic = 'force-dynamic';

export default async function V2HomePage() {
  await requirePlayerUiV2();
  const tenant = await resolveTenant();
  const { banners } = await loadHomePage({ tenant, user: null });
  const slides: V2BannerSlide[] = banners.map((b) => ({ href: b.href, mobile: b.mobLight, desk: b.deskLight }));
  return <HomePage banners={slides} />;
}
