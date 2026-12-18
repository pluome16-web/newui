// 首页 Banner 的**尺寸与节奏口径**(2026-08-06 用户定)。纯常量,无 IO。
//
// ── 为什么要单独一份 ────────────────────────────────────────────────────────
// 这几个数字有**两个消费方**:玩家端怎么排版(`BannerCarousel`)、后台告诉运营传多大的图
// (`admin/banners`)。两边各写一遍的结果是**运营按后台说的尺寸做图,玩家端按另一个比例裁**——
// 表现是图上的字被裁掉一半,而两处代码单看都"对"。
// 这类漂移在本项目已经吃过:文档里手抄的计数每加一个任务就旧一次(`docFacts` 那道守卫)。
//
// 注意本文件**会进客户端包**(两个消费方都是 client 组件),所以只许放常量,
// 不许 import 任何带 `node:` 或 `server-only` 的东西(`clientBundleSafety` 守卫钉着)。

/**
 * 桌面:**通栏铺满浏览器宽度 + 固定高度**(2026-08-06 用户拍板,推翻了原来的 4:1 比例)。
 *
 * 为什么是固定高度而不是比例:铺满之后屏幕越宽 banner 就越高 ——
 * 4:1 在 2560 宽屏上是 640px 高,首页几乎只剩 banner。固定高度让各种屏宽下高度一致。
 * 代价是超宽屏上图的两侧会被裁掉一点,所以**建议尺寸给得比常见屏宽更宽**(2560),
 * 并要求设计把文字放中间安全区。
 */
export const BANNER_DESK_W = 2560;
export const BANNER_DESK_H = 600;

/** 移动:1080×500(2026-08-06 用户定)。也通栏贴边,所以 1080 宽在手机上刚好满宽不浪费像素。 */
export const BANNER_MOB_W = 1080;
export const BANNER_MOB_H = 500;

/**
 * 自动切换间隔。**5 秒**(2026-08-06 用户定,原 6 秒)。
 * `prefers-reduced-motion` 下不自动播 —— 自动轮播属于动效,降级里要一起关。
 */
export const BANNER_INTERVAL_MS = 5000;

/**
 * 电脑端的 CSS 宽高比 `2560 / 600`(2026-09-20 亚洲版首页起用,与上面的建议尺寸**同一份数字**)。
 * 首页电脑版的 Banner 收进主栏(不再通栏铺满浏览器),主栏只有约 900~1000px 宽 —— 固定 600 高会比一屏还高,
 * 所以改按这个比例缩放、`BANNER_DESK_H` 只作最高限制。运营仍按 2560×600 做图,图上的主体放中间安全区。
 */
export const BANNER_DESK_ASPECT = `${BANNER_DESK_W} / ${BANNER_DESK_H}`;

/** 移动端的 CSS 宽高比,如 `1080 / 500`。**从上面的数字算出来,不许手写 `54/25`。** */
export const BANNER_MOB_ASPECT = `${BANNER_MOB_W} / ${BANNER_MOB_H}`;

/**
 * 移动槽留空时的代价(2026-09-23)。玩家端手机档**只有** `BANNER_MOB_ASPECT` + `object-cover` 一条路:
 * 没传移动图就拿桌面图(4.267:1)塞进 2.16:1 的框,居中裁 —— 左右各丢掉下面这个百分比。
 * **由四个尺寸常量算出来,不许手写 25**(手写的那个数在尺寸改了之后就是一句假话)。
 * 不改成「回退时按桌面比例不裁」:那样整张图按长边缩,390 宽手机上只剩一条 91px 高的窄带,标题小到读不了 ——
 * 比裁掉两边更糟。真正的修法是让运营传移动图,所以后台列表对缺图的行挂角标。
 */
const MOB_VISIBLE = (BANNER_MOB_W * BANNER_DESK_H) / (BANNER_MOB_H * BANNER_DESK_W); // 桌面图在手机框里露出的宽度占比
export const BANNER_MOB_FALLBACK_CROP_PCT = Math.round(((1 - MOB_VISIBLE) / 2) * 1000) / 10;
/** 回退时桌面画布上**手机仍看得见**的横向区间(像素)。确实要留空移动槽,主体与文字就放在这一段里。 */
export const BANNER_MOB_FALLBACK_SAFE_PX = {
  from: Math.round((BANNER_DESK_W * (1 - MOB_VISIBLE)) / 2),
  to: Math.round((BANNER_DESK_W * (1 + MOB_VISIBLE)) / 2),
};

/** 后台上传页的建议尺寸文案。**运营看到的字与玩家端的排版出自同一处。** */
export const BANNER_DESK_HINT = `${BANNER_DESK_W}×${BANNER_DESK_H}`;
export const BANNER_MOB_HINT = `${BANNER_MOB_W}×${BANNER_MOB_H}`;

/** 后台缩略图按真实比例画,运营在列表里看到的形状就是玩家看到的形状。 */
export function thumbSize(wide: boolean, width: number): { width: number; height: number } {
  const ratio = wide ? BANNER_DESK_H / BANNER_DESK_W : BANNER_MOB_H / BANNER_MOB_W;
  return { width, height: Math.round(width * ratio) };
}
