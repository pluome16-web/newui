'use client';
import type { ReactNode, SVGProps } from 'react';
// Centralized line-icon set for the player UI (thin Outlined icons match the
// Nova aesthetic). One import surface so the icon style stays consistent and
// is easy to swap. Color inherits from `currentColor`.
import {
  HomeOutlined, TrophyOutlined, CrownOutlined, GiftOutlined, BellOutlined,
  WalletOutlined, SafetyOutlined, UserOutlined, LockOutlined, KeyOutlined,
  SafetyCertificateOutlined, DesktopOutlined, LogoutOutlined, CheckCircleOutlined,
  CloseCircleOutlined, InfoCircleOutlined, CopyOutlined, RightOutlined,
  CameraOutlined, ThunderboltOutlined, SoundOutlined, PlayCircleOutlined,
  ArrowDownOutlined, ArrowUpOutlined, ReloadOutlined, TeamOutlined, PlusOutlined,
  RocketOutlined, DollarOutlined, FunnelPlotOutlined, AppstoreOutlined, CaretRightOutlined,
  CalendarOutlined, FireOutlined, MenuOutlined, EyeOutlined, EyeInvisibleOutlined,
  EditOutlined, ArrowLeftOutlined, LeftOutlined, ShopOutlined, MailOutlined,
  CustomerServiceOutlined, SearchOutlined, BgColorsOutlined, CloseOutlined,
} from '@ant-design/icons';

export {
  HomeOutlined, TrophyOutlined, CrownOutlined, GiftOutlined, BellOutlined,
  WalletOutlined, SafetyOutlined, UserOutlined, LockOutlined, KeyOutlined,
  SafetyCertificateOutlined, DesktopOutlined, LogoutOutlined, CheckCircleOutlined,
  CloseCircleOutlined, InfoCircleOutlined, CopyOutlined, RightOutlined,
  CameraOutlined, ThunderboltOutlined, SoundOutlined, PlayCircleOutlined,
  ArrowDownOutlined, ArrowUpOutlined, ReloadOutlined, TeamOutlined, PlusOutlined,
  RocketOutlined, DollarOutlined, FunnelPlotOutlined, AppstoreOutlined, CaretRightOutlined,
  CalendarOutlined, FireOutlined, MenuOutlined, EyeOutlined, EyeInvisibleOutlined,
  EditOutlined, ArrowLeftOutlined, LeftOutlined, ShopOutlined, MailOutlined,
  CustomerServiceOutlined, SearchOutlined, BgColorsOutlined, CloseOutlined,
};

// ── 自绘线性图标的共用写法(2026-09-20;antd 图标集里没有的图标自己画)──────────────
// 勘误(2026-09-20 PO 定):原来在这里的转盘 / 骰子两枚随首页「非游戏宫格」删除而删除(没有别的使用方)。
// 风格对齐 antd Outlined:24×24 视口、currentColor、线宽 1.75。**尺寸跟着 font-size 走**(1em),
// 与 antd 图标同一个用法 —— 调用方用 `text-2xl` 之类控制大小,不写死宽高。
type LineIconProps = { className?: string };
const lineProps = {
  viewBox: '0 0 24 24', width: '1em', height: '1em', fill: 'none', stroke: 'currentColor',
  strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
} as const;

// ── 首页楼层竖条用的线性图标(2026-09-20 PO 追加:手机楼层左侧「上图标 / 下分类名」)──────────────
// 路径取自设计稿 `docs/prototypes/2026-09-20-asia-home.html` 的 symbol 表,风格与 antd Outlined 一致。
// 只画**内置分类**(真人 / 电子 / 棋牌 / 捕鱼 / 彩票 / 体育 / 加密指数 / 原创)与两个虚拟楼层(热门 / 最近玩过);
// 运营自建的分类没有对应图标,由 `HomeFloorIcon` 落到通用的 `AppstoreOutlined`。
export function LiveIcon({ className }: LineIconProps) {
  return (
    <svg {...lineProps} className={className}>
      <rect x="3" y="5" width="11" height="15" rx="2" /><path d="M8.5 20H17a2 2 0 0 0 2-2V7" /><path d="M8.5 9.4 10.6 12l-2.1 2.6L6.4 12l2.1-2.6Z" />
    </svg>
  );
}
export function SlotIcon({ className }: LineIconProps) {
  return (
    <svg {...lineProps} className={className}>
      <rect x="3" y="6" width="18" height="12" rx="2" /><path d="M9 6v12M15 6v12M3 10h18" />
    </svg>
  );
}
export function FishIcon({ className }: LineIconProps) {
  return (
    <svg {...lineProps} className={className}>
      <path d="M21.5 12c-2.2 3-5.3 4.6-8.6 4.6S6.3 15 4.1 12c2.2-3 5.5-4.6 8.8-4.6s6.4 1.6 8.6 4.6Z" /><path d="M4.1 12 1.2 8.2v7.6L4.1 12Z" />
      <circle cx="16.8" cy="10.7" r=".85" fill="currentColor" stroke="none" />
    </svg>
  );
}
export function CardIcon({ className }: LineIconProps) {
  return (
    <svg {...lineProps} className={className}>
      <rect x="4" y="3" width="10" height="14" rx="2" /><path d="M10 21h7a2 2 0 0 0 2-2V8" /><circle cx="9" cy="10" r="2" />
    </svg>
  );
}
export function BallIcon({ className }: LineIconProps) {
  return (
    <svg {...lineProps} className={className}>
      <circle cx="9.3" cy="9.3" r="6.1" /><circle cx="16.2" cy="16.1" r="4.9" /><path d="M7.2 7.4a3 3 0 0 1 2.4-1.2" />
    </svg>
  );
}
export function BoltIcon({ className }: LineIconProps) {
  return (
    <svg {...lineProps} className={className}>
      <path d="M13 2 4.5 13.5H11L10 22l8.5-11.5H12L13 2Z" />
    </svg>
  );
}
export function SportsIcon({ className }: LineIconProps) {
  return (
    <svg {...lineProps} className={className}>
      <circle cx="12" cy="12" r="9" /><path d="m12 8.2 3.4 2.5-1.3 4H9.9l-1.3-4L12 8.2Z" /><path d="M12 8.2V3M15.4 10.7l4.9-1.6M14.1 14.7l3 4.1M9.9 14.7l-3 4.1M8.6 10.7 3.7 9.1" />
    </svg>
  );
}
export function TrendIcon({ className }: LineIconProps) {
  return (
    <svg {...lineProps} className={className}>
      <path d="M3 17 9 11l4 4 8-8" /><path d="M15 7h6v6" />
    </svg>
  );
}
export function HotIcon({ className }: LineIconProps) {
  return (
    <svg {...lineProps} className={className}>
      <path d="M12 3s1 3.2-1.2 5.6C8.4 11.2 6 12.8 6 15.4A6 6 0 0 0 18 15.4c0-3.4-2.6-4.6-3.4-7.4-.4 1.2-1.2 2-2.2 2.6.6-2.6.6-5.6-.4-7.6Z" />
    </svg>
  );
}
export function ClockIcon({ className }: LineIconProps) {
  return (
    <svg {...lineProps} className={className}>
      <circle cx="12" cy="12" r="9" /><path d="M12 7v5.2l3.4 2" />
    </svg>
  );
}

// ── NFGG 手机端补充的线性图标(2026-09-21;路径取自设计稿 `docs/prototypes/2026-09-21-nfgg-h5-*.html` 的 symbol 表)──
/** 分享 / 推广(设计稿 `i-share`)。余额卡「推广赚钱」那一格用它 —— 与 `TeamOutlined`(一群人)语义不同,别互相替代。 */
export function ShareIcon({ className }: LineIconProps) {
  return (
    <svg {...lineProps} className={className}>
      <circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" />
      <path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4" />
    </svg>
  );
}

// ════════════ NFGG 手机端图标集(2026-09-21 设计稿)════════════
// 与上面那套自绘线性图标**并存,不互相替代**:上面那套是 1.75px、跟着 font-size 走(`1em`),
// 给首页楼层 / 分类瓷砖用;下面这套是设计稿自己的 1.8px 圆角线条,给「我的 / 安全 / 通知 / 优惠中心」
// 那些列表项的小图标用,尺寸由调用方传 `className` 控制。
// 两套的存在是**刻意的**:混用会让同一页里出现两种线宽。新增图标前先看它属于哪一套。
// NFGG 手机原型使用的 1.8px 圆角线性图标。它们仍集中在这一份图标入口，
// 页面只负责选择语义，不在各组件里散落 SVG 路径。
function NfggIcon({ children, ...props }: SVGProps<SVGSVGElement> & { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable="false"
      {...props}
    >
      {children}
    </svg>
  );
}

export function NfggKeyOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><circle cx="7.5" cy="16.5" r="4" /><path d="M10.4 13.6 20 4M17 7l2.5 2.5M14.4 9.6l2.5 2.5" /></NfggIcon>;
}

export function NfggLockOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><rect x="4" y="10" width="16" height="11" rx="2.5" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /><circle cx="12" cy="15.5" r="1.4" fill="currentColor" stroke="none" /></NfggIcon>;
}

export function NfggShieldOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><path d="m12 3 8 3v6c0 5-3.4 8.2-8 9-4.6-.8-8-4-8-9V6Z" /><path d="m8.8 12.2 2.2 2.2 4.2-4.4" /></NfggIcon>;
}

export function NfggMailOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><rect x="2.5" y="5" width="19" height="14" rx="2.5" /><path d="m3 7 9 6 9-6" /></NfggIcon>;
}

export function NfggDeviceOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><rect x="3" y="4" width="13" height="12" rx="2" /><path d="M7 20h8" /><rect x="17.5" y="9" width="4" height="11" rx="1.5" /></NfggIcon>;
}

export function NfggUserOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></NfggIcon>;
}

export function NfggBellOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.7 21a2 2 0 0 1-3.4 0" /></NfggIcon>;
}

export function NfggCreditCardOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><rect x="2.5" y="5" width="19" height="14" rx="2.5" /><path d="M2.5 10h19M6 15h3.5" /></NfggIcon>;
}

export function NfggIdCardOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><rect x="2.5" y="5" width="19" height="14" rx="2.5" /><circle cx="8.5" cy="11" r="2.2" /><path d="M5 16.2a3.8 3.8 0 0 1 7 0M14.5 10h4M14.5 13.5h3" /></NfggIcon>;
}

export function NfggGridOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></NfggIcon>;
}

export function NfggWarningOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><path d="m12 3 9.5 17h-19Z" /><path d="M12 10v4M12 17.5v.01" /></NfggIcon>;
}

export function NfggRightOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props} strokeWidth="2.4"><path d="m9 6 6 6-6 6" /></NfggIcon>;
}

export function NfggExpandOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props} strokeWidth="1.9"><path d="M9 3.6H3.6V9M15 3.6h5.4V9M9 20.4H3.6V15M15 20.4h5.4V15" /></NfggIcon>;
}

export function NfggShrinkOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props} strokeWidth="1.9"><path d="M3.6 9H9V3.6M20.4 9H15V3.6M3.6 15H9v5.4M20.4 15H15v5.4" /></NfggIcon>;
}

/** 系统分享(设计稿 `i-share`):三个节点 + 两条连线。推广页「分享」那颗按钮用。 */
export function NfggShareOutlined(props: SVGProps<SVGSVGElement>) {
  return (
    <NfggIcon {...props}>
      <circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" />
      <path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4" />
    </NfggIcon>
  );
}

/* 首页余额卡三格(设计稿 `i-q-checkin` / `i-q-referral` / `i-q-support`,2026-09-23)。描边 1.75 照稿,
   比其它 Nfgg 线稿细一档 —— 这三枚在 18px 圆钮里,1.8 会糊。与 antd 的日历 / 分享 / 耳机不是一回事:
   签到带对勾、推广是两个人、客服带麦克风杆,语义比通用字形具体。 */
export function NfggQuickCheckinOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon strokeWidth="1.75" {...props}><rect x="3.2" y="5" width="17.6" height="16" rx="2.6" /><path d="M8 3v4M16 3v4M3.2 10.2h17.6" /><path d="M8.8 15.2l2.4 2.4 4.2-4.6" /></NfggIcon>;
}

export function NfggQuickReferralOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon strokeWidth="1.75" {...props}><circle cx="9.2" cy="8.2" r="3.6" /><path d="M3.4 19.8c0-3.5 2.6-5.8 5.8-5.8s5.8 2.3 5.8 5.8" /><circle cx="17.6" cy="9.6" r="2.4" /><path d="M16.4 14.2c2.9.3 4.6 2.2 4.6 5.1" /></NfggIcon>;
}

export function NfggQuickSupportOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon strokeWidth="1.75" {...props}><path d="M4.4 14.2v-2.4a7.6 7.6 0 0 1 15.2 0v2.4" /><rect x="2.4" y="12.6" width="4.2" height="6.8" rx="2.1" /><rect x="17.4" y="12.6" width="4.2" height="6.8" rx="2.1" /><path d="M19.5 19.4c0 1.6-1.7 2.7-3.9 2.9" /></NfggIcon>;
}

export function NfggClockOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props} strokeWidth="1.9"><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3.4 2" /></NfggIcon>;
}

export function NfggInboxOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><path d="M3 13h4l1.6 3h6.8l1.6-3h4" /><path d="M5.2 5.5h13.6L21 13v4.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5V13Z" /></NfggIcon>;
}

export function NfggMegaphoneOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><path d="M4 10v4l11 4V6Z" /><path d="M15 9.4c2.6.7 4 1.6 4 2.6s-1.4 1.9-4 2.6M6.5 15l1.2 4h3L9.3 16" /></NfggIcon>;
}

export function NfggCheckOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props} strokeWidth="2.4"><path d="m5 12.5 4.5 4.5L19 7" /></NfggIcon>;
}

export function NfggPinOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><path d="m8 3 8 8-2 2 3 4-1 1-5-3-2 2-8-8 2-2 3 3 5-5-3-3Z" /><path d="m9 15-5 5" /></NfggIcon>;
}

export function NfggDocumentOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" /><path d="M14 3v5h5M9 13h6M9 17h4" /></NfggIcon>;
}

export function NfggGiftOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><path d="M20 12v9H4v-9M2 7h20v5H2zM12 21V7M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7zM12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z" /></NfggIcon>;
}

export function NfggCoinOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><ellipse cx="12" cy="7" rx="8" ry="3.4" /><path d="M4 7v10c0 1.9 3.6 3.4 8 3.4s8-1.5 8-3.4V7M4 12c0 1.9 3.6 3.4 8 3.4s8-1.5 8-3.4" /></NfggIcon>;
}

export function NfggCrownOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><path d="m3 18-1-10 6 4 4-7 4 7 6-4-1 10ZM3 21h18" /></NfggIcon>;
}

export function NfggTaskOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><rect x="4" y="3" width="16" height="18" rx="2.5" /><path d="m8.5 8.5 1.6 1.6 3-3.2M8.5 15l1.6 1.6 3-3.2M15.5 9H17M15.5 15.6H17" /></NfggIcon>;
}

export function NfggBankOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><path d="M3 9.5 12 4l9 5.5M5 10v8M9.7 10v8M14.3 10v8M19 10v8M3 21h18" /></NfggIcon>;
}

export function NfggCalendarOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 11h18" /></NfggIcon>;
}

export function NfggWheelOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><circle cx="12" cy="12" r="9" /><path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4" /></NfggIcon>;
}

export function NfggDiceOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><rect x="3" y="3" width="18" height="18" rx="4" /><circle cx="8.5" cy="8.5" r="1.3" fill="currentColor" stroke="none" /><circle cx="15.5" cy="15.5" r="1.3" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none" /></NfggIcon>;
}

export function NfggCloseOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props} strokeWidth="2.2"><path d="m6 6 12 12M18 6 6 18" /></NfggIcon>;
}

/** 优惠中心 VIP 原型里的十四角等级章；数字由调用方叠在中心。 */
export function NfggMedalOutlined(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 48 48" fill="none" aria-hidden focusable="false" {...props}>
      <defs>
        <linearGradient id="nfgg-medal-gradient" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#FFD979" />
          <stop offset=".5" stopColor="#F5A524" />
          <stop offset="1" stopColor="#D97706" />
        </linearGradient>
      </defs>
      <path d="m24 3 5.6 3.9 6.8-.4 2.3 6.4 5.5 4-2.6 6.3 2.6 6.3-5.5 4-2.3 6.4-6.8-.4L24 43l-5.6-3.9-6.8.4-2.3-6.4-5.5-4L6.4 23l-2.6-6.3 5.5-4 2.3-6.4 6.8.4Z" fill="url(#nfgg-medal-gradient)" />
      <path d="m24 8.4 4.2 2.9 5.1-.3 1.7 4.8 4.1 3-1.9 4.7 1.9 4.7-4.1 3-1.7 4.8-5.1-.3L24 38l-4.2-2.9-5.1.3-1.7-4.8-4.1-3 1.9-4.7-1.9-4.7 4.1-3 1.7-4.8 5.1.3Z" fill="rgba(255,255,255,.22)" />
    </svg>
  );
}

export function NfggUpgradeOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props} strokeWidth="2"><path d="M12 20V6" /><path d="m6 11.8 6-6 6 6" /></NfggIcon>;
}

export function NfggWeekCalendarOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><rect x="3" y="5" width="18" height="16" rx="2.5" /><path d="M16 3v4M8 3v4M3 10.5h18M6.5 14.5h11M6.5 17.8h7" /></NfggIcon>;
}

export function NfggMonthCalendarOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><rect x="3" y="5" width="18" height="16" rx="2.5" /><path d="M16 3v4M8 3v4M3 10.5h18" /><circle cx="7.6" cy="14.4" r="1.05" fill="currentColor" stroke="none" /><circle cx="12" cy="14.4" r="1.05" fill="currentColor" stroke="none" /><circle cx="16.4" cy="14.4" r="1.05" fill="currentColor" stroke="none" /><circle cx="7.6" cy="18" r="1.05" fill="currentColor" stroke="none" /><circle cx="12" cy="18" r="1.05" fill="currentColor" stroke="none" /></NfggIcon>;
}

export function NfggCakeOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><path d="M4 21v-7a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v7Z" /><path d="M4 16.2c1.7 1.4 3.3 1.4 5 0s3.3-1.4 5 0 3.3 1.4 5 0M12 8V5.5M8.5 8V6.4M15.5 8V6.4" /></NfggIcon>;
}

function NfggCategoryGlyph({ children, ...props }: SVGProps<SVGSVGElement> & { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable="false"
      {...props}
    >
      {children}
    </svg>
  );
}

export function NfggEgameOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggCategoryGlyph {...props}><rect x="6" y="16" width="52" height="34" rx="6" /><path d="M18 26v12M12 32h12" /><circle cx="43" cy="29" r="3.2" /><circle cx="50" cy="38" r="3.2" /></NfggCategoryGlyph>;
}

export function NfggLiveOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggCategoryGlyph {...props}><rect x="6" y="10" width="52" height="38" rx="6" /><path d="M24 56h16" /><circle cx="32" cy="25" r="6" /><path d="M21 42a11 11 0 0 1 22 0" /><circle cx="14" cy="17" r="2.4" fill="currentColor" stroke="none" /></NfggCategoryGlyph>;
}

export function NfggSportsOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggCategoryGlyph {...props}><circle cx="32" cy="32" r="22" /><path d="m32 10 7 12-7 9-7-9ZM10 32l13-4 6 9-4 12ZM54 32l-13-4-6 9 4 12Z" opacity=".75" /></NfggCategoryGlyph>;
}

export function NfggFishingOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggCategoryGlyph {...props}><path d="M8 38c8-11 20-16 30-16 7 0 13 3 18 8-5 5-11 8-18 8-10 0-22-5-30-16ZM38 38l12-9v22Z" /><circle cx="24" cy="36" r="2" fill="currentColor" stroke="none" /></NfggCategoryGlyph>;
}

export function NfggBoardcardOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggCategoryGlyph {...props}><rect x="10" y="12" width="26" height="36" rx="4" transform="rotate(-9 23 30)" /><rect x="28" y="16" width="26" height="36" rx="4" transform="rotate(9 41 34)" opacity=".72" /><path d="m41 30 4 5-4 5-4-5Z" /></NfggCategoryGlyph>;
}

export function NfggLotteryOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggCategoryGlyph {...props}><circle cx="21" cy="23" r="12" /><circle cx="43" cy="40" r="13" opacity=".62" /><circle cx="38" cy="16" r="7" opacity=".45" /><path d="m17 27 4-9 4 9" /></NfggCategoryGlyph>;
}

export function NfggCryptoIndexOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggCategoryGlyph {...props}><path d="m8 44 11-13 9 7 12-16 8 6M48 28h8v8M8 54h48" opacity=".85" /></NfggCategoryGlyph>;
}

export function NfggInhouseOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggCategoryGlyph {...props}><path d="M34 6 14 36h14l-4 22 22-32H32Z" /></NfggCategoryGlyph>;
}

// ── PC 外壳 ──
// 电脑端外壳(PRD 2026-09-23-pc-nfgg-desktop)用到、antd 图标集里没有的几枚,线形照原型 `NFGG-PC-首页.html` 的内联 SVG。
// 尺寸跟 font-size 走(1em),颜色 currentColor,与上面自绘线性图标同一写法。
export function PcTelegramOutlined({ className }: LineIconProps) {
  return <svg {...lineProps} strokeWidth={1.9} className={className}><path d="M21 3 3 10.5l6.5 2.2L20 5.5 11.8 14.2l.6 5.8 3.2-3.6 4.3 2.4z" /></svg>;
}

export function PcHeadsetOutlined({ className }: LineIconProps) {
  return <svg {...lineProps} strokeWidth={1.9} className={className}><path d="M3 18v-6a9 9 0 0 1 18 0v6" /><path d="M21 19a2 2 0 0 1-2 2h-2v-7h2a2 2 0 0 1 2 2zM3 19a2 2 0 0 0 2 2h2v-7H5a2 2 0 0 0-2 2z" /></svg>;
}

export function PcPhoneOutlined({ className }: LineIconProps) {
  return <svg {...lineProps} className={className}><rect x="6.5" y="2.5" width="11" height="19" rx="2.5" /><path d="M10.5 18.5h3" /></svg>;
}

export function PcSunOutlined({ className }: LineIconProps) {
  return <svg {...lineProps} className={className}><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>;
}

export function PcMoonOutlined({ className }: LineIconProps) {
  return <svg {...lineProps} className={className}><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" /></svg>;
}

export function PcGlobeOutlined({ className }: LineIconProps) {
  return <svg {...lineProps} className={className}><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></svg>;
}

export function PcSlidersOutlined({ className }: LineIconProps) {
  return <svg {...lineProps} className={className}><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" /><circle cx="16" cy="6" r="2" /><circle cx="10" cy="12" r="2" /><circle cx="18" cy="18" r="2" /></svg>;
}
// ── PC 首页 ──
// 电脑端首页(PRD 2026-09-23-pc-nfgg-desktop §3.2-1)Hero「下载 APP」按钮与 APP 区的手机图标(原型是 📱 表情,这里按规范换成线性图标)。
export function PcMobileOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><rect x="6.5" y="2.5" width="11" height="19" rx="2.5" /><path d="M10.5 18.5h3" /></NfggIcon>;
}
// ── PC 游戏 ──
// 电脑端游戏厅 / 游戏页(PRD 2026-09-23-pc-nfgg-desktop §3.2 第 2–4 条)专用线性图标,路径取自原型
// `NFGG-PC-游戏厅.html` / `NFGG-PC-游戏启动页.html` / `NFGG-PC-自研游戏.html`(原型里是内联 svg 或字符,这里收成图标)。
/** 游戏卡收藏心(原型 `.fav` 的 ♡)。收藏功能未接,点击走「正在接入」。 */
export function PcHeartOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><path d="M12 20s-7.5-4.6-9.2-9.3C1.7 7.6 3.9 4.5 7.1 4.5c2 0 3.4 1.1 4.9 3 1.5-1.9 2.9-3 4.9-3 3.2 0 5.4 3.1 4.3 6.2C19.5 15.4 12 20 12 20Z" /></NfggIcon>;
}
/** 厅内搜索框的放大镜(原型 `.search svg`)。 */
export function PcSearchOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props} strokeWidth="2"><circle cx="10.6" cy="10.6" r="6.6" /><path d="M15.4 15.4 20.6 20.6" /></NfggIcon>;
}
/** 游戏头「返回大厅」的左箭头(原型 `.ghead .back svg`)。 */
export function PcBackOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props} strokeWidth="2.2"><path d="M15 6l-6 6 6 6" /></NfggIcon>;
}
/** 侧板折叠竖条:展开投注面板(原型 `.fold` 的 🎯)。 */
export function PcBetOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="4.5" /><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" /></NfggIcon>;
}
/** 侧板折叠竖条:记录(原型 `.fold` 的 🧾)。 */
export function PcRecordOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><path d="M6 3.5h12v17l-2.4-1.6L13.2 20.5 12 19.7l-1.2.8-2.4-1.6L6 20.5Z" /><path d="M9 8.5h6M9 12h6M9 15.5h3.5" /></NfggIcon>;
}
// ── PC 优惠中心 ──
// 电脑端优惠中心竖栏(PRD 2026-09-23-pc-nfgg-desktop §3.2 第 9 条)。原型用 emoji(💧 / ↗),
// 玩家端图标只从这里取,所以按同一套 1.8px 线宽补两枚;尺寸由调用方的 CSS 控制。
export function PcDropOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><path d="M12 3.2c3.6 4.3 6 7.6 6 10.6a6 6 0 0 1-12 0c0-3 2.4-6.3 6-10.6Z" /><path d="M9.2 14.4a2.9 2.9 0 0 0 2.6 2.6" /></NfggIcon>;
}

export function PcArrowUpRightOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><path d="M7 17 17 7M9 7h8v8" /></NfggIcon>;
}
// ── PC 六合彩 ──
// 电脑端注单栏空态那张「票」(原型 `.dock .de .eg` 是 🎫,玩家端不用 emoji,换成同风格线性图标)。
export function PcTicketOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><path d="M4 7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v2.5a2.5 2.5 0 0 0 0 5V17a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-2.5a2.5 2.5 0 0 0 0-5Z" /><path d="M14 5v2M14 11v2M14 17v2" /></NfggIcon>;
}
// ── PC 账户 ──
// 电脑端账户 / 安全 / 推广 / 找回四组页面(PRD 2026-09-23-pc-nfgg-desktop §3.2 第 12–16 条)。
// 原型用 emoji 占位(💡 💧 🔗 📱 💻 ⬇️ ⬆️ 👥);玩家端图标只从本文件取,这里补成同一套线稿(复用 NfggIcon 的 24 格描边)。

export function PcBulbOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><path d="M9 18h6M10 21h4" /><path d="M12 3a6 6 0 0 0-3.6 10.8c.7.5 1.1 1.3 1.1 2.2h5c0-.9.4-1.7 1.1-2.2A6 6 0 0 0 12 3Z" /></NfggIcon>;
}

export function PcAcDropOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><path d="M12 3.5s-6 6.6-6 11a6 6 0 0 0 12 0c0-4.4-6-11-6-11Z" /><path d="M9.5 15a2.5 2.5 0 0 0 2.5 2.5" /></NfggIcon>;
}

export function PcLinkOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></NfggIcon>;
}

export function PcAcPhoneOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><rect x="7" y="2.5" width="10" height="19" rx="2.5" /><path d="M11 18.5h2" /></NfggIcon>;
}

export function PcMonitorOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8.5 20h7M12 16v4" /></NfggIcon>;
}

export function PcArrowInOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><path d="M12 4v11M7 10.5l5 5 5-5M5 20h14" /></NfggIcon>;
}

export function PcArrowOutOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><path d="M12 16V5M7 9.5l5-5 5 5M5 20h14" /></NfggIcon>;
}

export function PcUsersOutlined(props: SVGProps<SVGSVGElement>) {
  return <NfggIcon {...props}><circle cx="9" cy="8.5" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /><path d="M16 5.2a3.5 3.5 0 0 1 0 6.6M18 14.5a6.5 6.5 0 0 1 3.5 5.5" /></NfggIcon>;
}
