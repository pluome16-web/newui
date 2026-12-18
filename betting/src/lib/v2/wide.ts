// /v2 手机 / 宽屏判定(PRD §2 目标②:≥1024px 切 PC 布局,切换不丢登录态)。纯函数、无 IO。
//
// **只按宽度判**(PRD 为准;设计稿 `pc-h5.html:624` 另看 UA,不采)。
// 判定在浏览器里用 `matchMedia(V2_WIDE_QUERY)` 并**监听 change**(挂载时算一次的判定在窗口拉宽后会静默失效,
// frontend-aurora「按屏宽分岔」一节);首渲染不取浏览器值 —— 服务端与水合首帧一律按「未判定」出 HTML,
// 由 `shell.css` 里「没有 JS 判定时」的媒体查询兜住宽屏外观,判定落地后才挂 `.pc-app`。

/** 宽屏断点(与 `shell.css` 的兜底媒体查询同值)。 */
export const V2_WIDE_MIN_PX = 1024;
export const V2_WIDE_QUERY = `(min-width:${V2_WIDE_MIN_PX}px)`;

/** 这个视口宽度算不算宽屏。 */
export function isV2Wide(viewportWidth: number): boolean {
  return Number.isFinite(viewportWidth) && viewportWidth >= V2_WIDE_MIN_PX;
}

/**
 * 设计稿 `size()`(`pc-h5.html` 演示脚本):整页按 750 设计宽缩放。宽屏下手机画布固定按 375 宽算。
 * 返回要写到 `#app` 上的三个 CSS 变量。宽高为 0(还没布局)时返回 null,别写。
 */
export function v2ScaleVars(appWidth: number, appHeight: number, wide: boolean): Record<'--s' | '--design-height' | '--nav-h', string> | null {
  const width = wide ? 375 : appWidth;
  if (!(width > 0) || !(appHeight > 0)) return null;
  const scale = width / 750;
  return { '--s': String(scale), '--design-height': `${appHeight / scale}px`, '--nav-h': `${124 * scale}px` };
}
