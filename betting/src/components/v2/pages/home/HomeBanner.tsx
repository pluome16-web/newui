'use client';

import Link from 'next/link';
import { useV2Carousel } from '@/components/v2/common/useV2Carousel';

/**
 * 首页横幅(设计稿 `.promo-banner` 手机版 / `.pc-hero` 宽屏版)。
 *
 * 图与去处来自服务端:旧首页同一取法 `loadHomePage().banners`(`getEnabledBanners` → `bannerSlides`),
 * **整图、不叠字**(D-670 ③ M1)。设计稿横幅上的「SPORTS / 体育赛事」两行字是素材字段,本平台的横幅没有,不画。
 * 去处照旧首页(`BannerCarousel` 的 `ImageSlide`):有链接 → `next/link`(站内站外同一种写法,不另开窗口);
 * 没配链接(`#`)→ 整图不可点。租户一张横幅都没有 → 整块不渲染(旧首页同样做法;宽屏同样,X9 #7 · D-706)。
 * 轮播交互用外壳公共件 `useV2Carousel`,不另写计时器。
 */
export type V2BannerSlide = { href: string; mobile: string; desk: string };

const linkable = (href: string) => href !== '' && href !== '#';

export function MobileBanner({ slides }: { slides: V2BannerSlide[] }) {
  const c = useV2Carousel(slides.length);
  if (slides.length === 0) return null;
  const active = slides[c.index] ?? slides[0];
  return (
    <div className="f24 promo-banner" role="region" aria-roledescription="轮播图" aria-label="精选活动" data-slide={c.index} {...c.rootProps}>
      {slides.map((s, i) => (
        <div key={i} className={`f25 banner-slide${i === c.index ? ' is-active' : ''}`} aria-hidden="true">
          <img alt="" className="f26" src={s.mobile} draggable={false} decoding="async" />
        </div>
      ))}
      {linkable(active.href)
        ? <Link className="banner-hit" href={active.href} aria-label={`打开第 ${c.index + 1} 张横幅`} {...c.swipeProps} />
        : <div className="banner-hit" aria-hidden="true" {...c.swipeProps} />}
      {slides.length > 1 ? (
        <>
          <div className="banner-dots" role="group" aria-label="切换横幅">
            {slides.map((_, i) => (
              <button key={i} type="button" className="banner-dot" aria-label={`第 ${i + 1} 张`} aria-current={i === c.index ? 'true' : 'false'} onClick={() => c.select(i)} />
            ))}
          </div>
          <button type="button" className="banner-play" aria-label={c.paused ? '播放横幅自动切换' : '暂停横幅自动切换'} title={c.paused ? '播放横幅自动切换' : '暂停横幅自动切换'} aria-pressed={c.paused} onClick={c.togglePause} />
        </>
      ) : null}
    </div>
  );
}

/**
 * 宽屏版(设计稿 `pcHero()`)。**一条横幅都没有 → 不渲染**(X9 #7 · D-706,以后台 Banner 页「一条都没有时不显示」为准;
 * 推翻 D-670 P2 #11「宽屏留一个空框保住两栏版面」—— PO 实机看到的是首页左上一块约 790×290 的空框)。
 * 版面怎么收拢由 `HomeWide` 管(右侧两张卡改成同一行,见那里的 `NO_BANNER`)。
 */
export function WideHero({ slides }: { slides: V2BannerSlide[] }) {
  const c = useV2Carousel(slides.length);
  if (slides.length === 0) return null;
  return (
    <div className="pc-hero" aria-label="精选活动" aria-roledescription="轮播图" {...c.rootProps}>
      {slides.map((s, j) => {
        const img = <img draggable={false} src={s.desk} alt="" />;
        const hidden = j !== c.index;
        return linkable(s.href)
          ? <Link key={j} href={s.href} className="pc-slide" aria-hidden={hidden} tabIndex={hidden ? -1 : 0} aria-label={`打开第 ${j + 1} 张横幅`} {...(hidden ? {} : c.swipeProps)}>{img}</Link>
          : <span key={j} className="pc-slide" aria-hidden={hidden} {...(hidden ? {} : c.swipeProps)}>{img}</span>;
      })}
      {slides.length > 1 ? (
        <>
          <div className="pc-dots">
            {slides.map((_, j) => (
              <button key={j} type="button" aria-label={`切换至第 ${j + 1} 张`} aria-pressed={j === c.index} onClick={() => c.select(j)} />
            ))}
          </div>
          <button type="button" className="pc-pause" aria-label={c.paused ? '继续轮播' : '暂停轮播'} onClick={c.togglePause}>{c.paused ? '▶' : 'Ⅱ'}</button>
        </>
      ) : null}
    </div>
  );
}
