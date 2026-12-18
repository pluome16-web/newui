// `@ant-design/pro-utils/es/useMediaQuery/index.js` 的**水合安全替身**。
// 由 `next.config.mjs` 的 NormalModuleReplacementPlugin 在打包时整module替换掉上游那份。
//
// ── 为什么需要它(2026-09-09 查出)──────────────────────────────────────────
// 打开**任意一个后台页面**,浏览器控制台都有一条:
//   Warning: Prop `className` did not match.
//     Server: "… ant-pro-layout ant-pro-layout-fix-siderbar …"
//     Client: "… ant-pro-layout screen-xl ant-pro-layout-fix-siderbar …"
//
// 根因在上游这个 hook 的**初值**:
//   var [colSpan, setColSpan] = useState(getScreenClassName());
// 而 `getScreenClassName()` 直接问 `window.matchMedia` —— 服务端没有 window 返回
// undefined,浏览器**首渲染那一拍**就返回 'xl'/'xs'。ProLayout 把它拼进根 div 的
// className(`screen-${colSize}`),于是服务端与客户端首帧必然不同。
// 这正是本仓库既有的那条纪律:**首渲染不许取「服务端与浏览器必然不同」的值,
// 真实值在 useEffect 里补**(`useDayNight`、`LotteryPlay` 都是这个形状)。
//
// 修法就是把初值改成 undefined(与服务端一致),真实断点在 useEffect 里补。
// 上游那个 useEffect 里的 `setColSpan` 在今天其实是**空转**:初值已经是对的,
// setState 同值不重渲染 —— 所以 `screen-*` 这个类**至今根本没进过 DOM**
// (React 18 对属性不匹配只警告、不回填)。改完之后它才真的被加上,
// 而 `@ant-design` 全仓没有任何一条 CSS 选择器用 `.screen-*`(已 grep),
// ProLayout 里 colSize 的另外两个用途也都到不了我们:
//   · `isMobile` —— 被 `disableMobile` 恒定为 false(那条禁忌见 admin-design.md);
//   · 折叠初值 —— 我们把 `collapsed` 受控传进去,受控值优先。
// 所以「首帧 undefined、第二帧补上」在视觉上是零影响。
//
// ⚠️ 不许改成拿掉 `disableMobile` 来"解决" —— 那会换来一个更严重的结构性水合失败。
//
// 导出面与上游**逐个对齐**(`MediaQueryEnum` / `getScreenClassName` / `useBreakpoint`),
// 少一个都会让 pro-utils 的 barrel 在打包时报「导出不存在」。
import { useEffect, useLayoutEffect, useState } from 'react';

// 浏览器一侧用 **layout effect** 补值(服务端退回 useEffect —— 服务端渲染不跑 layout effect,
// React 会为此警告)。理由是**实测**,不是推理:同一批用例(<1350px 的窄屏,后台设计宽度之下)
//   · 用 useEffect  补值 → 3/3 次出现另一条水合不匹配(QueryFilter 的栅格档);
//   · 用 layoutEffect 补值 → 1/3 次。
// 两者在后台的设计宽度(1350 / 1440 / 1920)上都干净,所以这条只是「扰动更小」的选择;
// 那条 QueryFilter 的不匹配**不是本替身造成的**,它一直都在,只是原先被外壳这条盖着
// (React 18 同一次页面加载只报第一条水合不匹配)。
var useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export var MediaQueryEnum = {
  xs: { maxWidth: 575, matchMedia: '(max-width: 575px)' },
  sm: { minWidth: 576, maxWidth: 767, matchMedia: '(min-width: 576px) and (max-width: 767px)' },
  md: { minWidth: 768, maxWidth: 991, matchMedia: '(min-width: 768px) and (max-width: 991px)' },
  lg: { minWidth: 992, maxWidth: 1199, matchMedia: '(min-width: 992px) and (max-width: 1199px)' },
  xl: { minWidth: 1200, maxWidth: 1599, matchMedia: '(min-width: 1200px) and (max-width: 1599px)' },
  xxl: { minWidth: 1600, matchMedia: '(min-width: 1600px)' },
};

export var getScreenClassName = function getScreenClassName() {
  if (typeof window === 'undefined') return undefined;
  return Object.keys(MediaQueryEnum).find(function (key) {
    return window.matchMedia(MediaQueryEnum[key].matchMedia).matches;
  });
};

var useBreakpoint = function useBreakpoint() {
  // **初值恒为 undefined**,与服务端一模一样 —— 这一行就是整个修复。
  var state = useState(undefined);
  var colSpan = state[0];
  var setColSpan = state[1];

  useIsomorphicLayoutEffect(function () {
    if (typeof window === 'undefined') return undefined;
    // 上游在都不匹配时回落 'md',这里保持一致(否则窄到 0 宽的无头窗格会拿到 undefined)。
    var sync = function sync() { setColSpan(getScreenClassName() || 'md'); };
    sync();
    var lists = Object.keys(MediaQueryEnum).map(function (k) {
      return window.matchMedia(MediaQueryEnum[k].matchMedia);
    });
    lists.forEach(function (m) {
      if (m.addEventListener) m.addEventListener('change', sync); else m.addListener(sync);
    });
    return function () {
      lists.forEach(function (m) {
        if (m.removeEventListener) m.removeEventListener('change', sync); else m.removeListener(sync);
      });
    };
  }, []);

  return colSpan;
};

export { useBreakpoint };
