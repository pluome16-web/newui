/**
 * 首屏未登录欢迎卡右侧那张礼盒插画(NFGG 设计稿 `walletHtml` 第 3 版)。
 *
 * **为什么住在这里而不是 `components/home/`**:插画的颜色是**内容**,不是主题 ——
 * 礼盒的金红配色在三档配色、昼夜两模式下都该长一个样,跟着 `--au-*` 走会让它在翡翠档变成绿礼盒。
 * 这与游戏封面渐变(`FloorArt.ts`)是同一类,所以照它的先例放在首页链**外面**:
 * 首页那条「不许出现字面色值」的守卫因此仍然完整,不用为这一处开豁免口子
 * (`test/homePageWiring.test.ts` 同时钉着本文件存在、且欢迎卡是从这里 import 的)。
 *
 * 插画**无字** —— 文案由页面排,不像 Banner 那样烤进图里,换语言时不用重做图。
 */
export function GiftArt() {
  return (
    <svg viewBox="0 0 120 100" aria-hidden>
      <defs>
        <linearGradient id="nfgg-gift-box" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#FFE9A8"></stop><stop offset="1" stopColor="#F0A63C"></stop></linearGradient>
        <linearGradient id="nfgg-gift-lid" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#FFF6D6"></stop><stop offset="1" stopColor="#FFCF6B"></stop></linearGradient>
        <linearGradient id="nfgg-gift-coin" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#FFF0B8"></stop><stop offset="1" stopColor="#E8A020"></stop></linearGradient>
      </defs>
      <g transform="translate(30 22)">
        <ellipse cx="32" cy="62" rx="36" ry="6" fill="#1B1030" opacity=".16" />
        <rect x="8" y="22" width="48" height="36" rx="5" fill="url(#nfgg-gift-box)" />
        <rect x="2" y="12" width="60" height="14" rx="4" fill="url(#nfgg-gift-lid)" />
        <rect x="27" y="12" width="10" height="46" fill="#E2565F" opacity=".92" />
        <path d="M32 12c-5-8-15-9-18-4-2.4 4.6 4 7.6 18 4zM32 12c5-8 15-9 18-4 2.4 4.6-4 7.6-18 4z" fill="#E2565F" />
        <circle cx="32" cy="12" r="4" fill="#F27C84" />
      </g>
      <circle cx="20" cy="30" r="11" fill="url(#nfgg-gift-coin)" />
      <circle cx="102" cy="62" r="8" fill="url(#nfgg-gift-coin)" opacity=".92" />
      <circle cx="14" cy="72" r="6" fill="url(#nfgg-gift-coin)" opacity=".8" />
      <g fill="#FFE07A" opacity=".9">
        <path d="M96 20l2.6 5.8 5.8 2.6-5.8 2.6-2.6 5.8-2.6-5.8-5.8-2.6 5.8-2.6z" />
        <path d="M44 84l1.8 4 4 1.8-4 1.8-1.8 4-1.8-4-4-1.8 4-1.8z" opacity=".75" />
      </g>
    </svg>
  );
}
