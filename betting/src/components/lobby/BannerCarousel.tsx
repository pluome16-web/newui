'use client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BANNER_DESK_H, BANNER_DESK_ASPECT, BANNER_MOB_ASPECT, BANNER_INTERVAL_MS } from '@/lib/bannerSpec';

// 首页 Banner 轮播(2026-08-06 按用户需求重做)。
//
// ── 这一版改了什么、为什么 ────────────────────────────────────────────────
// ① **通栏**:铺满整个浏览器宽度,挣脱页面 `max-w-[var(--au-col-max)]` 外壳(用 `.au-bleed` 基元)。
//    勘误(2026-09-20 电脑 / 2026-09-21 手机):**两端都已改回收进内容列 + 圆角**(见 globals.css 的 `.au-banner-fit`)。
//    `.au-bleed` 仍留在 class 上:取消通栏是靠 `.au-bleed.au-banner-fit` 这条更具体的规则覆盖它的,去掉就没得可覆盖了。
// ② 桌面**按比例** `BANNER_DESK_ASPECT` 缩放(勘误:此处原写「桌面固定高 600px」,2026-09-20 起已不是),框与图同比例,四张齐传时不裁。
//    比例方案下屏幕越宽 banner 越高(4:1 在 2560 屏上是 640px),固定高度让各屏一致。
// ③ 移动按 `BANNER_MOB_ASPECT`,同样通栏贴边。尺寸数字只在 `bannerSpec.ts`,这里不抄。
// ④ 自动切换 **5 秒**(原 6 秒)。
// ⑤ **删掉了内置文本兜底帧**:租户一条 banner 都没配时,整块**不渲染**(不再拿平台自己的
//    文案占位)。所以本组件现在只有一种帧 —— 图片帧,`deskLight` 必有。
//
// ── 通栏必然去掉圆角与玻璃外框 ───────────────────────────────────────────
// 圆角是要留白才成立的;贴着屏幕两边的圆角只会露出四个缺口。通栏就是通栏。
//
// ── 手动切换保留三种,但移动端不加箭头 ───────────────────────────────────
// 桌面:左右箭头 + 进度点。移动:滑动 + 进度点(**点也是可点的按钮**,已满足「手动点击切换」)。
// 移动端不加箭头是有意的:箭头会压在图上,而滑动才是移动端的原生习惯。

export interface BannerSlide {
  href: string;
  // 按「屏幕 × 昼夜」四张图,均已在服务端按回退链解析为最终 URL(缺图的行在服务端就被跳过)。
  deskLight: string;
  deskDark: string;
  mobLight: string;
  mobDark: string;
}

export function BannerCarousel({ slides }: { slides: BannerSlide[] }) {
  const [idx, setIdx] = useState(0);
  const [paused, setPaused] = useState(false);
  const touchX = useRef<number | null>(null);
  const n = slides.length;

  const go = useCallback((next: number) => setIdx(((next % n) + n) % n), [n]);

  useEffect(() => {
    if (n <= 1 || paused) return;
    // 自动轮播是动效,`reduced-motion` 下要一起关(全局降级块只压 animation-* 是漏的)
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const t = setInterval(() => setIdx((i) => (i + 1) % n), BANNER_INTERVAL_MS);
    return () => clearInterval(t);
  }, [n, paused]);

  // 一条都没有 → 整块不渲染。**不再回退内置文案帧**(2026-08-06 用户要求删除)。
  if (n === 0) return null;

  return (
    <div
      className="au-bleed au-banner-fit relative"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onTouchStart={(e) => { touchX.current = e.touches[0].clientX; setPaused(true); }}
      onTouchEnd={(e) => {
        const x0 = touchX.current;
        touchX.current = null;
        setPaused(false);
        if (x0 === null) return;
        const dx = e.changedTouches[0].clientX - x0;
        if (dx < -40) go(idx + 1);
        else if (dx > 40) go(idx - 1);
      }}
      role="region"
      aria-label="活动轮播"
    >
      <div className="au-banner-clip overflow-hidden">
        <div
          className="flex transition-transform duration-500 ease-out motion-reduce:transition-none"
          style={{ transform: `translateX(-${idx * 100}%)` }}
        >
          {slides.map((s, i) => (
            <div key={i} className="relative min-w-full" aria-hidden={i !== idx}>
              <ImageSlide slide={s} active={i === idx} />
            </div>
          ))}
        </div>
      </div>

      {n > 1 && (
        <>
          {/* 箭头只在桌面。移动端靠滑动 + 进度点,箭头会压住图。 */}
          <button onClick={() => go(idx - 1)} aria-label="上一帧" className="glass-pop absolute left-3 top-1/2 hidden h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full text-sm sm:flex" style={{ color: 'var(--au-ink)' }}>‹</button>
          <button onClick={() => go(idx + 1)} aria-label="下一帧" className="glass-pop absolute right-3 top-1/2 hidden h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full text-sm sm:flex" style={{ color: 'var(--au-ink)' }}>›</button>
          {/* 指示器:**手机右下角进度条**(NFGG 2026-09-21 `.bprog` —— 比圆点多给一个信息:这一张还剩多久翻页);
              **桌面仍是居中的圆点**(那边有箭头、也有鼠标悬停暂停,信息密度不需要再加)。
              两种形态各自渲染、靠断点显隐,不用 JS 判屏宽(挂载时算一次的判定在窗口拉宽后会静默失效)。 */}
          <div className="au-bprog absolute bottom-2.5 right-3 z-[3] flex gap-1 lg:hidden" data-hold={paused || undefined} aria-hidden>
            {slides.map((_, i) => (
              <i key={i} data-state={i === idx ? 'on' : i < idx ? 'done' : undefined} style={{ ['--dwell' as string]: `${BANNER_INTERVAL_MS}ms` }} />
            ))}
          </div>
          <div className="absolute bottom-4 left-1/2 hidden -translate-x-1/2 gap-1.5 lg:flex">
            {slides.map((_, i) => (
              <button
                key={i}
                onClick={() => go(i)}
                aria-label={`第 ${i + 1} 帧`}
                aria-current={i === idx}
                className="h-[5px] rounded-full transition-all duration-300"
                style={{ width: i === idx ? 22 : 6, background: i === idx ? 'var(--au-tag)' : 'rgba(255,255,255,.55)' }}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// 图片帧:按屏宽取桌面(≥sm)/ 移动(<sm)对应图(比例见 `bannerSpec`),
// 每档亮色图铺底、暗色图叠加(夜显昼隐,纯 CSS)。四张图 URL 已在服务端按回退链解析好。
function ImageSlide({ slide, active }: { slide: BannerSlide; active: boolean }) {
  const cover = 'absolute inset-0 h-full w-full object-cover';
  const inner = (
    <>
      {/* 移动(<sm):按 `BANNER_MOB_ASPECT`,通栏之后高度随屏宽走。没传移动图时这里放的是桌面图,居中裁左右 —— 见 `BANNER_MOB_FALLBACK_CROP_PCT` */}
      <div className="relative w-full sm:hidden" style={{ aspectRatio: BANNER_MOB_ASPECT }}>
        <img src={slide.mobLight} alt="" aria-hidden className={cover} />
        <img src={slide.mobDark} alt="" aria-hidden className={`au-banner-dark-img ${cover}`} />
      </div>
      {/* 桌面(≥sm):按 `BANNER_DESK_ASPECT` 等比缩放,框与图同比例,所以不裁(2026-09-20 起不再是固定 600 高:
          电脑版收进主栏后,固定 600 会比一屏还高)。`maxHeight` 在当前版面下**永远触发不到** —— 主栏被
          `--au-col-max` 封顶在约 1000px,按比例只有两百多像素高;只有桌面改回通栏时才会生效,届时裁的是上下不是左右。 */}
      <div className="relative hidden w-full sm:block" style={{ aspectRatio: BANNER_DESK_ASPECT, maxHeight: BANNER_DESK_H }}>
        <img src={slide.deskLight} alt="" aria-hidden className={cover} />
        <img src={slide.deskDark} alt="" aria-hidden className={`au-banner-dark-img ${cover}`} />
      </div>
    </>
  );
  if (slide.href && slide.href !== '#') {
    return (
      <Link href={slide.href} tabIndex={active ? 0 : -1} aria-label="活动详情" className="block">
        {inner}
      </Link>
    );
  }
  return inner;
}
