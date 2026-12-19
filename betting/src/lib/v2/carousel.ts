// /v2 轮播的换页口径(T02;设计稿 `bannerController` 的 step)。纯函数、无 IO。

/**
 * 从第 `i` 张走 `dir` 步(-1 / 0 / 1),首尾相接。`dir = 0` 只做取模 —— 手点圆点时把越界下标收回来。
 * `count` 不是正整数时一律停在 0。
 */
export function carouselStep(i: number, count: number, dir: number): number {
  if (!Number.isInteger(count) || count <= 0) return 0;
  const base = Number.isInteger(i) ? i : 0;
  return (((base + dir) % count) + count) % count;
}
