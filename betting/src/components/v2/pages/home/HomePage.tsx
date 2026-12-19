'use client';

import { useEffect, useState } from 'react';
import { useV2Action, useV2Surfaces, V2Wide } from '@/components/v2/common/V2Surfaces';
import { v2Notifications } from '@/lib/v2/api';
import { HomeMobile } from './HomeMobile';
import { HomeWide } from './HomeWide';
import type { V2BannerSlide } from './HomeBanner';
import { fetchAwards, type V2AwardsState } from './awards';

/**
 * /v2 首页(P2)。服务端页面只给横幅;登录态取外壳布局的 `member`(服务端取的会话,只认本域名租户)——
 * 首页的「访客 / 已登录」与顶栏、底栏「我的」看的是同一份,不另判一次。
 *
 * 浏览器侧补两样(都在 `useEffect` 里,首渲染给确定的空态,水合安全):
 * · 近期获奖 `GET /api/feed?big=1`(访客也取:接口不要求登录);
 * · 站内信未读数 `GET /api/notifications`(只在已登录时取;失败 = 不显示角标,入口本身照旧「暂未开放」)。
 */
export function HomePage({ banners }: { banners: V2BannerSlide[] }) {
  const { member } = useV2Surfaces();
  const loggedIn = member !== null;
  const [awards, setAwards] = useState<V2AwardsState>({ kind: 'loading' });
  const [awardsPaused, setAwardsPaused] = useState(false);
  const [unread, setUnread] = useState(0);

  useV2Action('toggle-awards', () => setAwardsPaused((p) => !p));

  useEffect(() => {
    let alive = true;
    void fetchAwards().then((s) => { if (alive) setAwards(s); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!loggedIn) { setUnread(0); return; }
    let alive = true;
    void v2Notifications().then((r) => { if (alive) setUnread(r.ok ? r.data.unread : 0); });
    return () => { alive = false; };
  }, [loggedIn]);

  return (
    <>
      <HomeMobile member={member} banners={banners} awards={awards} awardsPaused={awardsPaused} unread={unread} />
      <V2Wide>
        <HomeWide banners={banners} awards={awards} />
      </V2Wide>
    </>
  );
}
