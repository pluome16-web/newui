'use client';
import { useDayNight } from './useDayNight';

// 昼夜切换:默认夜间(2026-09-23 PO 定;layout 内联脚本负责首帧,无闪白),手动切换后
// localStorage(`DAY_NIGHT_KEY`,见 skinSpec)持久并优先。只改 <html data-mode>,样式全靠令牌。
// 勘误(2026-09-19):原写「默认跟随系统」,已按 PO 拍板改为默认明亮(PRD 2026-09-19-player-skin-switcher §3.6)。
//
// 读写口径 2026-08-16 抽到 `useDayNight` —— **因为昼夜从此有两个入口**
// (顶栏这颗 + 换肤面板里那颗;勘误 2026-09-20:桌面顶栏这颗已删,现在只剩手机未登录访客的顶栏、手机「我的」菜单与换肤面板;勘误 2026-09-19:原写「首页主题坞里那颗」,主题坞已并入全站换肤面板)。各自 useState 的话,点一个另一个的图标不会变,
// 顶栏会显示「现在是夜间」而页面已经白了。理由与判据写在那个文件的头部。
export function ThemeToggle() {
  const [mode, toggle] = useDayNight();

  return (
    <button onClick={toggle} className="au-icon-btn" aria-label="切换昼夜模式" title={mode === 'light' ? '切到夜间' : '切到日间'}>
      {mode === 'light' ? (
        // 月亮(当前为昼,点击回夜)
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M20 13.5A8 8 0 0 1 10.5 4 8 8 0 1 0 20 13.5Z" />
        </svg>
      ) : (
        // 太阳(当前为夜,点击到昼)
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
          <circle cx="12" cy="12" r="4.2" />
          <path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M18.5 5.5l-1.7 1.7M7.2 16.8l-1.7 1.7" />
        </svg>
      )}
    </button>
  );
}
