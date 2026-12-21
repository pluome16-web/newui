'use client';

import { useV2Surfaces } from '@/components/v2/common/V2Surfaces';
import { HomeWideBackdrop } from '@/components/v2/pages/home/HomePage';
import { HomeMobile } from '@/components/v2/pages/home/HomeMobile';
import type { V2BannerSlide } from '@/components/v2/pages/home/HomeBanner';
import type { V2AwardsState } from '@/components/v2/pages/home/awards';

/**
 * 登录 / 注册浮层背后的首页(X12 · D-712;设计稿手机 `showAuth()` / 宽屏 `pcAuth()`:先挂首页,再盖登录层)。
 * 只按外壳给的 `wide` 分岔,不读屏宽:
 * · 宽屏(`wide === true`):首页宽屏视图 `HomeWideBackdrop`(T02c,原样);
 * · 手机(含服务端直出与水合首帧):首页手机画面 `HomeMobile`(`behind`:外壳据此设 inert、读屏不读),
 *   放在 `#stage` 里、`V2AuthCover` 之后。
 *
 * 取数只用登录页服务端已经在取的那一份横幅(`loadV2BannerSlides`,与首页、宽屏背后首页同一份;任务卡 X12 第 2 节第 2 项:不新增取数)。
 * 首页手机画面另要的几样:
 * · 公告条:只给已登录玩家(`loadV2HomeNotice`),登录 / 注册页只对未登录开放 → 恒为 null(整条不渲染,与访客首页相同);
 * · 近期获奖:首页是浏览器侧另取的(不是服务端数据),这里不取,恒为 `loading` —— X13 · D-712(6①B)起取数前 / 空 / 失败都整块不画,背后首页没有获奖块;
 * · 未读数:只在已登录时有 → 0。
 */
const AWARDS_NOT_FETCHED: V2AwardsState = { kind: 'loading' };

export function AuthHomeBehind({ banners }: { banners: V2BannerSlide[] }) {
  const { wide, member, balanceHidden } = useV2Surfaces();
  if (wide === true) return <HomeWideBackdrop banners={banners} />;
  return (
    <HomeMobile behind member={member} banners={banners} awards={AWARDS_NOT_FETCHED} awardsPaused unread={0} notice={null} moneyHidden={balanceHidden} />
  );
}
