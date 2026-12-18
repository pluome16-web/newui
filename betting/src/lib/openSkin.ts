/**
 * 打开全站换肤面板 —— 玩家端**唯一**的调起口(2026-09-22,NFGG「我的 · 设置」那一行要用它)。
 *
 * ── 为什么是一个事件,而不是第二套状态 ──────────────────────────────────────
 * 换肤(配色 / 气质 / 字体)与明暗的**真值在 `<html>` 的 data 属性上**,读写口径在
 * `skinSpec` + `SkinPanel` + `useDayNight` 一份里。NFGG 设计稿那一版在「我的」里另写了一套
 * `useAppearance`,那会变成**同一件事两个状态源** —— 表现是在「我的」里换了配色、
 * 右侧那个换肤面板上的选中项还停在旧值(与昼夜两个入口各自 `useState` 是同一个坑)。
 * 交接文件 §5.3 明确要求不要恢复它,所以这里只发一个「请打开那个面板」的信号,
 * 状态仍然只有 `SkinPanel` 一家在管。
 *
 * 与 `openSupport` / `openWallet` 同一个形状:调起动作只许有一份,换实现时只改这里。
 */
export const SKIN_OPEN_EVENT = 'au:skin-open';

export function openSkinPanel(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(SKIN_OPEN_EVENT));
}
