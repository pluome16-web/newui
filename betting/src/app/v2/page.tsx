import { requirePlayerUiV2 } from './gate';
import { HomePage } from '@/components/v2/pages/home/HomePage';
import { loadV2BannerSlides } from '@/components/v2/pages/home/homeBanners';
import { loadV2HomeNotice } from '@/components/v2/pages/home/homeNotice';
// 首页的字号下限(设计稿里渲染不到 12px 的几处,选择器都在 `.w2` 之下)。在页面这里引:组件单测直出时不经 CSS 加载器。
import '@/components/v2/pages/home/home.css';

// /v2 首页(P2;设计稿 guest / home 两个视图 + 宽屏 `pcHome()`)。第一句调开关闸(理由见 `./gate.ts`)。
//
// 服务端取横幅与公告条。横幅:`loadV2BannerSlides`(旧首页同一个读侧 `getEnabledBanners` → `bannerSlides`,租户只信 Host;
// T02c 起不再整份调 `loadHomePage`,D-675 ④)。宽屏登录 / 注册背后挂的首页也调它,只有这一份。
//
// 公告条(T09a):`loadV2HomeNotice`(旧首页同一个读侧 `loadHomeNotice`,只给已登录玩家;访客 / 没有公告 = null,整条不渲染)。
//
// 访客 / 已登录不在这里判:外壳布局已在服务端取了会话(只认本域名租户),页面组件读同一份 `member`。
export const dynamic = 'force-dynamic';

export default async function V2HomePage() {
  await requirePlayerUiV2();
  const slides = await loadV2BannerSlides();
  const notice = await loadV2HomeNotice();
  return <HomePage banners={slides} notice={notice} />;
}
