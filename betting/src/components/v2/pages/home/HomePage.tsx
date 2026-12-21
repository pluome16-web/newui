'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useV2Action, useV2Surfaces, V2Wide } from '@/components/v2/common/V2Surfaces';
import { v2Notifications } from '@/lib/v2/api';
import { HomeMobile, type V2HomeNotice } from './HomeMobile';
import { HomeWide } from './HomeWide';
import type { V2BannerSlide } from './HomeBanner';
import { fetchAwards, v2AwardHref, type V2AwardsState } from './awards';

/**
 * /v2 首页(P2)。服务端页面给横幅与公告条(T09a,只给已登录玩家);登录态取外壳布局的 `member`(服务端取的会话,只认本域名租户)——
 * 首页的「访客 / 已登录」与顶栏、底栏「我的」看的是同一份,不另判一次。
 *
 * 浏览器侧补两样(都在 `useEffect` 里,首渲染给确定的空态,水合安全):
 * · 近期获奖(api.ts `v2BigWinsFeed`;访客也取:接口不要求登录);
 * · 站内信未读数 `GET /api/notifications`(只在已登录时取;失败 = 不显示角标,入口本身照旧「暂未开放」)。
 */
/** 近期获奖:挂载后取一次(`enabled` 为 false 时不取)。首页与宽屏登录背后的首页共用这一份。 */
function useAwards(enabled: boolean): V2AwardsState {
  const [awards, setAwards] = useState<V2AwardsState>({ kind: 'loading' });
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void fetchAwards().then((s) => { if (alive) setAwards(s); });
    return () => { alive = false; };
  }, [enabled]);
  return awards;
}

export function HomePage({ banners, notice }: { banners: V2BannerSlide[]; notice: V2HomeNotice | null }) {
  const router = useRouter();
  const { member, balanceHidden } = useV2Surfaces();
  const loggedIn = member !== null;
  const awards = useAwards(true);
  const [awardsPaused, setAwardsPaused] = useState(false);
  const [unread, setUnread] = useState(0);

  useV2Action('toggle-awards', () => setAwardsPaused((p) => !p));
  // 点获奖卡(6②B · D-712):进那款游戏。已登录整页跳、访客 router.push —— 与大厅点游戏卡(`GamesLobby` 的 `game/`)同一分法;
  // 地址只有 `v2AwardHref` 一份(内部就是大厅的 `v2PlayLoginHref`)。
  useV2Action('award/', (action) => {
    let code = '';
    try { code = decodeURIComponent(action.slice('award/'.length)); } catch { return; }
    if (!code) return;
    const href = v2AwardHref(code);
    if (member) window.location.assign(href);
    else router.push(href);
  });

  useEffect(() => {
    if (!loggedIn) { setUnread(0); return; }
    let alive = true;
    void v2Notifications().then((r) => { if (alive) setUnread(r.ok ? r.data.unread : 0); });
    return () => { alive = false; };
  }, [loggedIn]);

  return (
    <>
      <HomeMobile member={member} banners={banners} awards={awards} awardsPaused={awardsPaused} unread={unread} notice={notice} moneyHidden={balanceHidden} />
      <V2Wide>
        <HomeWide banners={banners} awards={awards} />
      </V2Wide>
    </>
  );
}

/**
 * 宽屏登录 / 注册弹窗背后的首页(T02c,设计稿 `pcAuth()`:首页宽屏视图上盖登录层)。
 * 只在外壳判定为宽屏(`wide === true`)时渲染;手机登录 / 注册背后的首页另由 `pages/auth/AuthHomeBehind` 画 `HomeMobile behind`(X12 · D-712)。
 * 勘误(X12 · D-712):原写「手机画面与改前逐块一致(手机登录卡仍在 `#stage`,D-678 ①)」—— D-678 ① 已被 PO 推翻,手机登录也盖在首页上。
 * 宽屏正文与首页同一个 `HomeWide`、横幅同一份服务端取数(`loadV2BannerSlides`)。登录层打开时外壳把背后设为不可交互。
 */
export function HomeWideBackdrop({ banners }: { banners: V2BannerSlide[] }) {
  const { wide } = useV2Surfaces();
  const awards = useAwards(wide === true);
  if (wide !== true) return null;
  return (
    <V2Wide>
      <HomeWide banners={banners} awards={awards} />
    </V2Wide>
  );
}
