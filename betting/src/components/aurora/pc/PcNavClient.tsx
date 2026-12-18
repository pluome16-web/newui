'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { PcTelegramOutlined } from '@/components/ui/icons';
import { Avatar } from '@/components/ui/Avatar';
import { NotificationBell } from '@/components/NotificationBell';
import { openAuth } from '@/components/AuthModal';
import { openComingSoon } from '@/components/aurora/MobileFeedback';
import { MENU } from '@/components/aurora/UserMenu';
import { BALANCE_EVENT } from '@/components/aurora/BalanceCapsule';
import { splitLabel, type CatEntry } from '@/components/aurora/CategoryBarClient';
import { isBettingPath } from '@/components/aurora/gameRoutes';
import { isPromoPath } from '@/components/aurora/promoRoutes';
import { openSupport } from '@/lib/openSupport';
import { playerLogout } from '@/lib/playerLogout';
import { formatUsd } from '@/lib/money';
import { pcNavCategories, pcNavLabel } from '@/app/games/categories';

export interface PcNavAccount {
  name: string;
  initial: string;
  avatarUrl: string | null;
  /** 主币种余额的小数串(与 `/api/wallet` 的 `display` 同一口径) */
  balance: string;
  /** 租户开了 VIP 才有值;null = 不画角标 */
  vipLevel: number | null;
  playerNo: string | null;
  showReferral: boolean;
}

/**
 * 个人菜单的图标:原型 `.umenu` 用 emoji(PO 2026-09-23 定电脑端小图标照原型)。菜单项本身仍是共用的 `MENU`(不增不减),
 * 这里只按落点换图标;原型没有的落点就近取一个,表里查不到的退回 `MENU` 自带的图标。
 */
const MENU_EMOJI: Record<string, string> = {
  '/account': '👤', '/wallet': '🧾', '/referral': '🤝', '/account/security': '🛡️', '/notifications': '🔔',
  // 「修改密码」原型没有;取 🔑,与安全中心页「登录密码」那一行同一个(PO 2026-10-05 加的项)。
  '/account/security?open=password': '🔑',
};

/** `formatUsd` 的产物拆成「$」与数字两段 —— 原型 `.wallet .cur` 把币符画成更小的次色。符号仍由 `formatUsd` 出,不在这里拼。 */
function splitUsd(v: string): { cur: string; num: string } {
  const txt = formatUsd(v);
  const m = txt.match(/^(-?)(\$)(.*)$/);
  return m ? { cur: `${m[1]}${m[2]}`, num: m[3] } : { cur: '', num: txt };
}

/** 原型 `.magnet`:鼠标在按钮上时轻微跟随(系统开了「减少动效」就不动)。 */
function magnetMove(e: ReactMouseEvent<HTMLElement>) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const b = e.currentTarget;
  const r = b.getBoundingClientRect();
  b.style.transform = `translate(${(e.clientX - r.left - r.width / 2) * 0.22}px,${(e.clientY - r.top - r.height / 2) * 0.3}px)`;
}
function magnetLeave(e: ReactMouseEvent<HTMLElement>) { e.currentTarget.style.transform = ''; }

/**
 * 电脑端顶栏(原型 `nav#nav` + `#progress`)。类名一律照原型加 `pc-` 前缀,样式在 `src/styles/pc/shell.css`。
 *
 * 口径:
 * ① **下注沉浸页整条不渲染**(原型 `immersive` 页隐藏 `nav#nav` 与 `#progress`),判定走 `isBettingPath` 单源 ——
 *    返回 null 时外面那个容器为空,`shell.css` 靠 `:empty` 把正文的顶部让位与 `--au-head-h` 一起归零;
 * ② 品类段横滑、「优惠活动」钉在可滚区之外(与旧顶栏同一条口径:厅多了让厅去滚,别把「优惠」挤掉);
 * ③ 小图标照原型用 emoji(🎧 / 📱 / 🔔 / ↻ / 个人菜单;PO 2026-09-23 定,只对电脑端);铃铛是共用的 `NotificationBell`,
 *    它的线稿图标在 `shell.css` 里换成 🔔、未读数照原型画成一个红点(数字仍在 DOM 里给读屏,不改它的取数);
 * ③′ 原型里系统没有的入口(TG「联系我们」、APP 下载)照原型画,点击统一走「正在接入」,不编链接;
 *    客服按钮只在租户开通了客服时出现(点了没反应的入口比没有更糟);
 * ④ 余额只**收** `BalanceCapsule` 的广播;手动刷新 = 派发 `wallet:changed`,由那一处去取数与整页重算。
 */
export function PcNavClient({ brandName, logoMark, cats, supportEnabled, account }: {
  brandName: string;
  logoMark: string | null;
  cats: CatEntry[];
  supportEnabled: boolean;
  account: PcNavAccount | null;
}) {
  const pathname = usePathname() ?? '';
  const router = useRouter();
  const progRef = useRef<HTMLDivElement>(null);
  const [scrolled, setScrolled] = useState(false);

  // 滚动进度 + 顶栏底线(原型:scrollY > 10 出底线)。进度条直接写 style,不走 state —— 每帧重渲一次整条顶栏不值当。
  useEffect(() => {
    const onScroll = () => {
      const h = document.documentElement.scrollHeight - window.innerHeight;
      if (progRef.current) progRef.current.style.transform = `scaleX(${h > 0 ? window.scrollY / h : 0})`;
      setScrolled(window.scrollY > 10);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, []);

  if (isBettingPath(pathname)) return null;

  return (
    <>
      <div className="pc-progress" ref={progRef} aria-hidden />
      <nav className={`pc-nav${scrolled ? ' pc-scrolled' : ''}`} aria-label="主导航">
        <div className="pc-wrap pc-nav-in">
          <Link className="pc-logo" href="/" title={brandName}>
            <span className="pc-logo-mark">
              {logoMark ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={logoMark} alt="" aria-hidden />
              ) : brandName.slice(0, 1).toUpperCase()}
            </span>
            <span className="pc-logo-txt"><b>{brandName}</b><small>GAMING</small></span>
          </Link>

          <div className="pc-nav-links">
            <div className="pc-nav-scroll" aria-label="游戏品类">
              <Link href="/" data-active={pathname === '/'}>首页</Link>
              {pcNavCategories(cats).map((c) => {
                const { text } = splitLabel(pcNavLabel(c));
                const href = c.key === 'lottery' ? '/lottery/hk6' : `/games/category/${c.id}`;
                const active = c.key === 'lottery' ? pathname.startsWith('/lottery/') : pathname === href;
                return (
                  <Link key={c.id} href={href} data-active={active} title={`${text} · ${c.count} 款`}>
                    {text === 'FGG专题游戏' ? <><b className="pc-fgg-prefix">FGG</b>专题游戏</> : text}
                  </Link>
                );
              })}
            </div>
            <Link href="/promotions" className="pc-promo" data-active={isPromoPath(pathname)}>
              优惠活动<i className="pc-sp" aria-hidden />
            </Link>
          </div>

          <div className="pc-nav-ico">
            <button type="button" className="pc-tg" title="Telegram 联系我们" onClick={() => openComingSoon('Telegram 联系我们')}>
              <PcTelegramOutlined />
              <span>联系我们<b className="pc-tgd">TG</b></span>
            </button>
            {supportEnabled && (
              <button type="button" className="pc-ib" title="在线客服" aria-label="在线客服" onClick={openSupport}>
                🎧
              </button>
            )}
            <button type="button" className="pc-ib" title="APP 下载" aria-label="APP 下载" onClick={() => openComingSoon('APP 下载')}>
              📱
            </button>
            {account && <NotificationBell />}
          </div>

          {account ? (
            <PcUserBox account={account} onLoggedOut={() => { router.push('/'); router.refresh(); }} pathname={pathname} />
          ) : (
            <button
              type="button"
              className="pc-btn pc-btn-pri pc-btn-sm pc-auth-btn"
              onClick={() => openAuth('login')}
              onMouseMove={magnetMove}
              onMouseLeave={magnetLeave}
            >
              登录<span className="pc-sep">/</span>注册
            </button>
          )}
        </div>
      </nav>
    </>
  );
}

function PcUserBox({ account, onLoggedOut, pathname }: { account: PcNavAccount; onLoggedOut: () => void; pathname: string }) {
  const [balance, setBalance] = useState(account.balance);
  const [spin, setSpin] = useState(false);
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  // 只收广播(见文件头 ④)
  useEffect(() => {
    const onBal = (e: Event) => {
      const v = (e as CustomEvent<string>).detail;
      if (typeof v === 'string') setBalance(v);
    };
    window.addEventListener(BALANCE_EVENT, onBal);
    return () => window.removeEventListener(BALANCE_EVENT, onBal);
  }, []);

  // 导航后收起;点外面 / Esc 收起(原型 `#userBox` 外点击与 Escape)
  useEffect(() => { setOpen(false); }, [pathname]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!boxRef.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  const refresh = useCallback(() => {
    setSpin(true);
    window.dispatchEvent(new CustomEvent('wallet:changed'));
    window.setTimeout(() => setSpin(false), 600);
  }, []);

  const logout = useCallback(async () => {
    setOpen(false);
    await playerLogout();
    onLoggedOut();
  }, [onLoggedOut]);

  const { cur, num } = splitUsd(balance);
  const items = MENU.filter((e) => e.href !== '/referral' || account.showReferral);
  const vip = account.vipLevel !== null ? <i className="pc-vip">V{account.vipLevel}</i> : null;
  const sub = [account.vipLevel !== null ? `VIP ${account.vipLevel}` : null, account.playerNo ? `UID ${account.playerNo}` : null].filter(Boolean).join(' · ');

  return (
    <div className="pc-userbox" ref={boxRef}>
      <div className="pc-wallet">
        <Link href="/wallet" className="pc-wallet-amt" title="查看交易记录">
          <span className="pc-cur">{cur}</span><b>{num}</b>
        </Link>
        <button type="button" className="pc-rf" data-spin={spin} title="刷新余额" aria-label="刷新余额" onClick={refresh}>
          ↻
        </button>
        <Link className="pc-dep" href="/wallet/deposit">充值</Link>
      </div>
      <button
        type="button"
        className="pc-ava-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${account.name} 的账户菜单`}
        title={account.name}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="pc-ava"><Avatar avatarUrl={account.avatarUrl} initial={account.initial} size={32} />{vip}</span>
        <span className="pc-chev" aria-hidden>▼</span>
      </button>
      <div className="pc-umenu" role="menu" data-open={open} aria-hidden={!open}>
        <div className="pc-uh">
          <span className="pc-ava"><Avatar avatarUrl={account.avatarUrl} initial={account.initial} size={36} />{vip}</span>
          <div className="min-w-0"><b className="truncate">{account.name}</b>{sub && <small>{sub}</small>}</div>
        </div>
        {items.map((e) => (
          <Link key={e.href} href={e.href} role="menuitem" tabIndex={open ? 0 : -1}>
            <span className="pc-ic">{MENU_EMOJI[e.href] ?? e.icon}</span>{e.label}
          </Link>
        ))}
        <button type="button" role="menuitem" tabIndex={open ? 0 : -1} className="pc-out" onClick={logout}>
          <span className="pc-ic">⏏</span>退出登录
        </button>
      </div>
    </div>
  );
}
