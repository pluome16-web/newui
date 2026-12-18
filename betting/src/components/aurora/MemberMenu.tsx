'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useState } from 'react';
import type { ReactNode } from 'react';
import {
  WalletOutlined, TeamOutlined, UserOutlined, SafetyOutlined, BellOutlined, AppstoreOutlined,
  DollarOutlined, RightOutlined,
  DesktopOutlined,
  NfggBellOutlined, NfggCreditCardOutlined, NfggDeviceOutlined, NfggDocumentOutlined,
  NfggGridOutlined, NfggIdCardOutlined, NfggKeyOutlined, NfggLockOutlined,
  NfggMailOutlined, NfggShieldOutlined, NfggUserOutlined,
} from '@/components/ui/icons';
import { Avatar } from '@/components/ui/Avatar';
import { PlayerNo, VipBadge } from '@/components/ui/PlayerIdentity';
import { playerLogout } from '@/lib/playerLogout';
import { formatUsd } from '@/lib/money';
import { SupportEntry } from './SupportEntry';
import { useDayNight } from './useDayNight';
import { openComingSoon } from '@/components/aurora/MobileFeedback';
// ⚠️ **不引入设计稿那一版的 `useAppearance` / `AppearanceSettings`**:换肤(配色 / 气质 / 字体)
// 的状态源全站只有 `SkinPanel` 一家,另写一套会让两个入口各显各的选中项(交接 §5.3 明确要求)。
// 这里只发一个「请打开那个面板」的信号,理由与写法见 `lib/openSkin.ts`。
import { openSkinPanel } from '@/lib/openSkin';

// 个人中心导航的**唯一事实源**:桌面左菜单与移动端分组列表都从这张表渲染,
// 两端不可能列出不同的东西(改一处两端同步)。
//
// **存款/取款刻意不在这里**(2026-07-25 用户定):它们是动作不是去处,入口在
// 账户总览的余额卡与顶栏按钮上。菜单只放"去处"。
// 2026-09-11 起只剩站内信未读:返水可领 / 锁定奖金 / 今日可签三个角标与签到开关
// 随「优惠」组搬去了优惠中心(`promoRoutes.PromoBadgeView`)。留着那几个字段就是没人读的开关。
export interface MemberBadgeView {
  unreadMessages: number;
  /** 这个站点有推广计划吗(`referralConfig.referralEntryVisible`)。false = 菜单里不列「推广返佣」。 */
  referralVisible: boolean;
}

export interface MemberSecurityView {
  paymentPasswordSet: boolean;
  twoFactorEnabled: boolean;
  emailVerified: boolean;
  activeSessions: number;
}

export interface MemberReferralView {
  inviteCount: number;
  lifetimeUsd: string;
  pendingUsd: string;
  /** 只用于手机「我的」入口。桌面左菜单不因本轮改动。 */
  programState: 'never' | 'paused' | 'running';
}

export interface MemberNavItem {
  href: string;
  label: string;
  note?: string;
  icon: ReactNode;
  mobileIcon?: ReactNode;
  mobileIconKind?: 'document' | 'credit' | 'user' | 'bell';
  badge?: (b: MemberBadgeView) => { text: string; tone: 'accent' | 'alert' | 'muted' } | null;
}

export const MEMBER_NAV: { group: string; items: MemberNavItem[] }[] = [
  {
    group: '资金',
    items: [
      { href: '/account', label: '账户总览', note: '余额、数据与待办事项', icon: <AppstoreOutlined /> },
      { href: '/wallet', label: '交易记录', note: '充值 / 提现 / 投注流水与明细', icon: <WalletOutlined />, mobileIcon: <NfggDocumentOutlined />, mobileIconKind: 'document' },
      { href: '/wallet/addresses', label: '收款地址', note: '仅允许提现到已绑定地址', icon: <DollarOutlined />, mobileIcon: <NfggCreditCardOutlined />, mobileIconKind: 'credit' },
    ],
  },
  // 「优惠」组(奖金 / 返水 / VIP / 签到)2026-09-11 搬去优惠中心(PRD D-5):
  // 桌面顶栏与移动底部 Tab 的「优惠」一步就到,这里再列一遍就是同一入口一屏两处。
  // 推广返佣**留在这里**(D-3):它是拉人赚佣金的账户能力,不是给玩家的优惠。
  { group: '推广', items: [{ href: '/referral', label: '推广返佣', note: '邀请好友与佣金明细', icon: <TeamOutlined /> }] },
  {
    group: '账户',
    items: [
      { href: '/account/profile', label: '个人资料', note: '头像、用户名与联系方式', icon: <UserOutlined />, mobileIcon: <NfggUserOutlined />, mobileIconKind: 'user' },
      { href: '/account/security', label: '安全中心', note: '密码、两步验证与账户恢复', icon: <SafetyOutlined /> },
      { href: '/notifications', label: '站内消息', note: '公告与系统通知', icon: <BellOutlined />, mobileIcon: <NfggBellOutlined />, mobileIconKind: 'bell', badge: (b) => (b.unreadMessages > 0 ? { text: String(b.unreadMessages > 99 ? '99+' : b.unreadMessages), tone: 'alert' } : null) },
    ],
  },
];

/**
 * 按租户状态过滤菜单项。**桌面左菜单与移动端分组列表共用这一个函数** —— 各滤一遍的形态是
 * 一端藏了、另一端还在(签到那一份当年就是这么要求的,见 `promoRoutes.visiblePromoTabs`)。
 *
 * 2026-09-11 起唯一的开关项是「推广返佣」(返佣盘点 #2):租户**从没配过**推广计划时整项隐藏,
 * 判定单源 `referralConfig.referralEntryVisible`。**关掉的不隐藏** —— 已算出的佣金仍要能领。
 * 整组都被滤空的分组不渲染标题(否则只剩一个孤零零的「推广」)。
 */
export function visibleMemberNav(view: MemberBadgeView): typeof MEMBER_NAV {
  return MEMBER_NAV
    .map((g) => ({ ...g, items: g.items.filter((it) => it.href !== '/referral' || view.referralVisible) }))
    .filter((g) => g.items.length > 0);
}

/** 精确匹配优先:/account 不能被 /account/profile 点亮,反之亦然。 */
export function isMemberItemActive(pathname: string, href: string): boolean {
  return pathname === href;
}

/** 菜单角标的配色。优惠中心竖栏复用这一份,两处角标长得一样。 */
export function badgeStyle(tone: 'accent' | 'alert' | 'muted'): React.CSSProperties {
  if (tone === 'alert') return { background: 'var(--au-down)', color: '#fff' };
  if (tone === 'accent') return { background: 'var(--au-chip)', color: 'var(--au-tag)' };
  return { background: 'var(--au-chip)', color: 'var(--au-sub)' };
}

// 电脑端左栏的小图标照原型用 emoji(PO 2026-09-23 拍板「电脑端小图标照原型」;原型 `member_shell.py` 的 `member_menu`)。
// 按地址查,不往 `MEMBER_NAV` 上加字段 —— 那张表两端共用,手机那一支一个字都不动。
// 表里没有的项(将来新加的菜单)退回它自己的线条图标,不会空着。
const PC_MENU_EMOJI: Record<string, string> = {
  '/account': '▦',
  '/wallet': '💳',
  '/wallet/addresses': '💲',
  '/referral': '👥',
  '/account/profile': '👤',
  '/account/security': '🛡',
  '/notifications': '🔔',
};

export function MemberMenu({
  username, initial, playerNo, vipLabel, vipLevel = null, balance, badges, avatarUrl,
}: {
  username: string; initial: string; vipLabel: string | null; balance: string; badges: MemberBadgeView;
  /** 玩家编号(10 位)。`null` = 存量账号还没回填,组件会整个不渲染。 */
  playerNo: string | null;
  avatarUrl?: string | null;
  /** 头像角上那枚「V3」小章(原型 `.ava .vip`)。租户关了 VIP(`vipLabel` 为 null)时传 null,不画。 */
  vipLevel?: number | null;
}) {
  const pathname = usePathname();
  const router = useRouter();

  const logout = useCallback(async () => {
    await playerLogout();
    router.push('/');
    router.refresh();
  }, [router]);

  // 电脑端个人中心左栏 238(PRD 2026-09-23-pc-nfgg-desktop;原型 `member_shell.py` 的 `.mmenu`,★e 不吸顶)。
  // 整块只在 ≥1024px 显示(`hidden lg:flex`),样式全部在 `src/styles/pc/wallet.css` 的 `pc-mmenu*`。
  // 数据与改版前逐项相同:头像 / 昵称 / 编号 / VIP · 可用余额 + 存款 / 取款 · 三组菜单(走 visibleMemberNav)
  // · 站内信未读角标 · 退出登录。原型底部的「帮助」系统里没有帮助中心 → 走「正在接入」;
  // **不接客服** —— 桌面客服悬浮球一直在,左栏再放一个就是同一入口一屏两处(下方守卫钉着)。
  return (
    <aside className="pc-mmenu hidden lg:flex" aria-label="个人中心">
      <div className="pc-mmenu-h">
        <span className="pc-mmenu-ava">
          <Avatar avatarUrl={avatarUrl} initial={initial} size={40} />
          {vipLevel !== null && <i className="pc-mmenu-vip">V{vipLevel}</i>}
        </span>
        <div className="min-w-0 flex-1">
          <b>{username}</b>
          {/* 玩家编号(2026-08-29 用户要求)与 VIP 胶囊都走共用组件 —— 两端同一份样式。
              桌面**不传 href**:VIP 页在顶栏「优惠」里,胶囊可点就是同一入口一屏两处。 */}
          <div className="pc-mmenu-sub">
            <PlayerNo value={playerNo} />
            <VipBadge label={vipLabel} />
          </div>
        </div>
      </div>

      {/* 余额 + 存/取款:菜单里没有这两项,入口在这里和顶栏 */}
      <div className="pc-mmenu-bal">
        <Link href="/wallet" className="block transition-opacity hover:opacity-75">
          <small>可用余额</small>
          <b>{formatUsd(balance)}</b>
        </Link>
        <div className="pc-mmenu-acts">
          <Link href="/wallet/deposit" className="pc-dep">存款</Link>
          <Link href="/wallet/withdraw" className="pc-wd">取款</Link>
        </div>
      </div>

      {visibleMemberNav(badges).map((g) => (
        <div key={g.group}>
          <div className="pc-mmenu-grp">{g.group}</div>
          {g.items.map((it) => {
            const b = it.badge?.(badges) ?? null;
            return (
              <Link key={it.href} href={it.href} className="pc-mmenu-mi" data-active={isMemberItemActive(pathname, it.href)}>
                <span className="pc-ic" aria-hidden>{PC_MENU_EMOJI[it.href] ?? it.icon}</span>
                {it.label}
                {b && <span className="pc-bd">{b.text}</span>}
              </Link>
            );
          })}
        </div>
      ))}

      <div className="pc-mmenu-f">
        <button type="button" onClick={logout}>退出登录</button>
        <button type="button" onClick={() => openComingSoon({
          feature: '帮助中心',
          description: '帮助中心正在整理中。遇到问题可以先联系在线客服。',
        })}>帮助</button>
      </div>
    </aside>
  );
}

/** 移动端:/account 页底部的分组列表(桌面隐藏 —— 那边由左菜单承担)。 */
export function MemberList({
  badges, security, referral, supportEnabled = false,
}: {
  badges: MemberBadgeView;
  security: MemberSecurityView;
  referral: MemberReferralView;
  supportEnabled?: boolean;
}) {
  const [mode, toggleMode] = useDayNight();
  const byHref = new Map(MEMBER_NAV.flatMap((group) => group.items).map((item) => [item.href, item]));
  const mobileGroups = [
    { group: '账户', hrefs: ['/wallet', '/wallet/addresses', '/account/profile', '/notifications'] },
  ].map((group) => ({ ...group, items: group.hrefs.map((href) => byHref.get(href)).filter((item): item is MemberNavItem => !!item) }));
  const securityRows = [
    { label: '登录密码', note: '用于登录和账户保护', state: '已设置', tone: 'on', icon: <NfggKeyOutlined />, kind: 'password' },
    { label: '支付密码', note: '本站提现需要支付密码授权', state: security.paymentPasswordSet ? '已设置' : '未设置', tone: security.paymentPasswordSet ? 'on' : 'off', icon: <NfggLockOutlined />, kind: 'pin' },
    { label: '两步验证', note: '开启后每次登录需输入动态码', state: security.twoFactorEnabled ? '已设置' : '未设置', tone: security.twoFactorEnabled ? 'on' : 'off', icon: <NfggShieldOutlined />, kind: '2fa' },
    { label: '邮箱', note: '验证后可用于找回密码', state: security.emailVerified ? '已验证' : '未设置', tone: security.emailVerified ? 'on' : 'off', icon: <NfggMailOutlined />, kind: 'email' },
    { label: '登录与设备', note: `当前在线 ${security.activeSessions} 台 · 可远程下线`, state: null, tone: 'on', icon: <NfggDeviceOutlined />, kind: 'devices' },
  ] as const;

  return (
    <div className="flex flex-col gap-3 lg:hidden">
      {mobileGroups.map((g) => (
        <div key={g.group}>
          <div className="px-1 pb-1.5 text-xs font-semibold" style={{ color: 'var(--au-tag)' }}>{g.group}</div>
          <div className="glass-thin overflow-hidden rounded-2xl">
            {g.items.map((it, i) => {
              const b = it.badge?.(badges) ?? null;
              return (
                <Link key={it.href} href={it.href}
                  className="flex items-center gap-3 px-3.5 py-3 text-[12.5px]"
                  style={i > 0 ? { borderTop: '1px solid var(--au-hair)' } : undefined}>
                  <span className="nfgg-member-icon" data-kind={it.mobileIconKind}>{it.mobileIcon ?? it.icon}</span>
                  <span className="min-w-0 flex-1">
                    <b className="block text-[12.5px]">{it.label}</b>
                    {it.note && <small className="mt-0.5 block truncate text-[10.5px]" style={{ color: 'var(--au-sub)' }}>{it.note}</small>}
                  </span>
                  {b && <span className="ml-auto rounded-full px-2 py-0.5 font-mono text-[9.5px] font-bold" style={badgeStyle(b.tone)}>{b.text}</span>}
                  <span className="text-xs" style={{ color: 'var(--au-sub)' }}><RightOutlined /></span>
                </Link>
              );
            })}
            {g.group === '安全' && (
              <button
                type="button"
                onClick={() => openComingSoon({
                  feature: '实名认证',
                  description: '实名认证将在后续开放。现有账户安全、充值和提现规则不受影响。',
                })}
                className="flex w-full items-center gap-3 border-t px-3.5 py-3 text-left text-[12.5px]"
                style={{ borderColor: 'var(--au-hair)' }}
              >
                <span className="nfgg-member-icon"><UserOutlined /></span>
                <span className="min-w-0 flex-1">
                  <b className="block text-[12.5px]">实名认证</b>
                  <small className="mt-0.5 block text-[10.5px]" style={{ color: 'var(--au-sub)' }}>后续开放</small>
                </span>
                <span className="text-xs" style={{ color: 'var(--au-sub)' }}><RightOutlined /></span>
              </button>
            )}
          </div>
        </div>
      ))}

      <div>
        <div className="nfgg-account-group-title">安全</div>
        <div className="glass-thin overflow-hidden rounded-2xl">
          {securityRows.map((item, index) => (
            <Link
              key={item.label}
              href="/account/security"
              className="nfgg-account-menu-row"
              style={index > 0 ? { borderTop: '1px solid var(--au-hair)' } : undefined}
            >
              <span className="nfgg-member-icon" data-kind={item.kind}>{item.icon}</span>
              <span className="min-w-0 flex-1">
                <b>{item.label}</b>
                <small>{item.note}</small>
              </span>
              {item.state && <i className="nfgg-account-state" data-tone={item.tone}>{item.state}</i>}
              <span className="text-xs" style={{ color: 'var(--au-sub)' }}><RightOutlined /></span>
            </Link>
          ))}
          <button
            type="button"
            onClick={() => openComingSoon({
              feature: '实名认证',
              description: '实名认证将在后续开放。现有账户安全、充值和提现规则不受影响。',
            })}
            className="nfgg-account-menu-row w-full border-t text-left"
            style={{ borderColor: 'var(--au-hair)' }}
          >
            <span className="nfgg-member-icon" data-kind="kyc"><NfggIdCardOutlined /></span>
            <span className="min-w-0 flex-1">
              <b>实名认证</b>
              <small>后端能力正在接入</small>
            </span>
            <i className="nfgg-account-state" data-tone="soon">后期开放</i>
            <span className="text-xs" style={{ color: 'var(--au-sub)' }}><RightOutlined /></span>
          </button>
        </div>
      </div>

      {/* ⚠️ 这一组的闸**必须与桌面左菜单同一个** —— `badges.referralVisible`(源头是
          `referralEntryVisible(tenant)`,全站判「推广入口给不给看」都用它)。
          设计稿那一版在这里用的是 `referral.programState !== 'never'`,那是**另一套口径**:
          租户在后台关掉推广时 `referralVisible` 会是 false,而 programState 仍可能不是 'never',
          于是桌面没有这一项、手机还留着 —— 点进去被弹回来的入口比没有更糟,而且两端代码单看都对。
          `programState` 留着只用来决定**文案**(下面那行说明),不参与显不显示。 */}
      {badges.referralVisible && <div>
        <div className="nfgg-account-group-title">推广</div>
        <Link href="/referral" className="nfgg-account-referral glass-thin">
          <span className="nfgg-member-icon"><TeamOutlined /></span>
          <span className="min-w-0 flex-1">
            <b>推广返佣</b>
            <small>已邀请 {referral.inviteCount} 人 · 累计佣金 {referral.lifetimeUsd}</small>
          </span>
          <span className="shrink-0 text-right">
            <b className="block text-base" style={{ color: 'var(--au-gold)' }}>{referral.pendingUsd}</b>
            <small className="block text-[9.5px]" style={{ color: 'var(--au-sub)' }}>未领佣金</small>
          </span>
        </Link>
      </div>}

      {supportEnabled && (
        <div>
          <div className="px-1 pb-1.5 font-mono text-[9.5px] font-semibold uppercase tracking-[.12em]" style={{ color: 'var(--au-tag)' }}>客服</div>
          <SupportEntry variant="row" />
        </div>
      )}

      <div>
        <div className="nfgg-account-group-title">设置</div>
        <div className="glass-thin overflow-hidden rounded-2xl">
          <button type="button" onClick={toggleMode} className="nfgg-account-menu-row w-full text-left">
            <span className="nfgg-member-icon"><DesktopOutlined /></span>
            <span className="min-w-0 flex-1">
              <b className="block">夜间模式</b>
              <small className="mt-0.5 block text-[10.5px]" style={{ color: 'var(--au-sub)' }}>玩家级偏好，本机记住</small>
            </span>
            <span className="nfgg-mobile-switch" data-on={mode === 'dark'} aria-hidden><i /></span>
          </button>
          <button
            type="button"
            onClick={openSkinPanel}
            className="nfgg-account-menu-row w-full border-t text-left"
            style={{ borderColor: 'var(--au-hair)' }}
          >
            <span className="nfgg-member-icon"><NfggGridOutlined /></span>
            <span className="min-w-0 flex-1">
              <b>配色 / 气质 / 字体</b>
              {/* 不在这里复述当前选中值:那要么再读一遍状态(= 第二个状态源),要么会与面板对不上。 */}
              <small>10 套配色 · 4 种气质 · 4 种字体</small>
            </span>
            <span className="text-xs" style={{ color: 'var(--au-sub)' }}><RightOutlined /></span>
          </button>
        </div>
      </div>
    </div>
  );
}
