// 触感反馈:不连续震、尊重「减少动态效果」、调用前判 `navigator.vibrate` 存在且兜住异常。

import { reducedMotion } from './chohanView';

function fire(pattern: number | number[]) {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
  if (reducedMotion()) return;
  try {
    navigator.vibrate(pattern);
  } catch {
    // 部分浏览器在无用户手势时会抛:不震即可
  }
}

export const cover = () => fire(18);
export const reveal = (win: boolean) => fire(win ? [22, 40, 34] : 12);
export const bigWin = () => fire([30, 50, 30, 50, 60]);
