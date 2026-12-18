'use client';
import { useEffect, useState } from 'react';
import { DAY_NIGHT_KEY } from '@/lib/skinSpec';

/**
 * 昼夜模式的**唯一读写口径**。凡是能切昼夜的地方都从这里来。
 *
 * ── 为什么要抽出来(2026-08-16)────────────────────────────────────────────
 * 昼夜原来只有顶栏 `ThemeToggle` 一个入口,它把当前值记在自己的 `useState` 里 ——
 * 一个入口时这没问题。首页主题坞加了**第二个**日/夜按钮之后就不成立了
 * (勘误 2026-09-19:主题坞已并入全站换肤面板 `SkinPanel`,第二个入口现在在那里,判据不变):
 * 两个组件各记各的 state,点坞里那个,`<html data-mode>` 变了、顶栏那颗图标**不变** ——
 * 于是顶栏显示「现在是夜间」而页面已经是白的。不报错、不红,只有肉眼看得见。
 *
 * 判据:**同一份状态被两处渲染时,状态必须在组件之外**,否则第二处永远是过时的。
 * 这里用「DOM 属性当真值 + 自定义事件当广播」,不引状态库:
 *   · 真值是 `<html data-mode>` —— 它本来就是样式的唯一来源,也是 layout 内联脚本
 *     首帧写入的那个,不会和别的副本打架;
 *   · 谁改都发一次 `au:mode` 事件,所有订阅者跟着重读。
 *
 * ⚠️ **值的写法是「light 或不设」,不是 "light|dark"**。夜是默认(`:root` 那套令牌),
 * 昼靠 `[data-mode="light"]` 覆盖。设计包原件用的是 `data-mode="night|day"` ——
 * 两套约定不一样,照抄原件的写法会**静默不生效**(属性写上了,没有任何选择器匹配它)。
 */

export type DayNightMode = 'dark' | 'light';

/** 广播用的事件名。改它要同时改所有订阅方 —— 只有本文件在用,别处不许自己 dispatch。 */
const MODE_EVENT = 'au:mode';

/** 从**唯一真值**(html 属性)读当前模式。SSR 阶段没有 document,一律按默认的夜(2026-09-23 起默认夜间;此前 09-19 起曾默认明亮)。 */
export function readMode(): DayNightMode {
  if (typeof document === 'undefined') return 'dark';
  return document.documentElement.getAttribute('data-mode') === 'light' ? 'light' : 'dark';
}

/**
 * 写模式:改属性 + 存偏好 + 广播。
 * **三件事缺一不可** —— 少了广播,另一个入口的图标就停在旧状态上(见文件头那个缺陷)。
 */
export function writeMode(next: DayNightMode): void {
  if (next === 'light') document.documentElement.setAttribute('data-mode', 'light');
  else document.documentElement.removeAttribute('data-mode');
  try { localStorage.setItem(DAY_NIGHT_KEY, next); } catch { /* 隐私模式:切换仍生效,只是不记住 */ }
  window.dispatchEvent(new CustomEvent(MODE_EVENT));
}

/** 订阅当前模式。返回 [当前值, 切换函数]。 */
export function useDayNight(): [DayNightMode, () => void] {
  // 首渲染给 'dark' —— 与服务端直出的 `<html>`(不带 data-mode = 默认夜间,2026-09-23)一致,
  // 首渲染不能读 DOM(服务端没有),给别的值会 hydration 不一致。
  // 手动选过明亮的玩家,真实值在 effect 里补,那一帧的差异只是图标,页面颜色由 CSS 令牌决定、不闪。
  const [mode, setMode] = useState<DayNightMode>('dark');

  useEffect(() => {
    const sync = () => setMode(readMode());
    sync();
    window.addEventListener(MODE_EVENT, sync);
    return () => window.removeEventListener(MODE_EVENT, sync);
  }, []);

  return [mode, () => writeMode(readMode() === 'light' ? 'dark' : 'light')];
}
