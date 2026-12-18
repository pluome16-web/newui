'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  TeamOutlined, WalletOutlined, SafetyOutlined, AppstoreOutlined, BellOutlined, KeyOutlined,
} from '@/components/ui/icons';
import { Avatar } from '@/components/ui/Avatar';
import { playerLogout } from '@/lib/playerLogout';
import { DAY_NIGHT_KEY } from '@/lib/skinSpec';

// 顶栏行一右端的头像下拉。
//
// 这里收纳的是**营销与账户功能**——它们原来占着旧左侧栏的一级导航位。改版把一级位
// 只留给"能玩的东西"(行二品类条),这些就降到二级。删掉左栏时这几个入口必须在这里落地,
// 否则玩家永久够不着(test/playerNav.test.ts 逐条钉住)。
//
// 昼夜切换在移动端也放进本菜单:行一在 375px 宽度下放不下第三个圆钮,
// 桌面端仍是行一的独立按钮(见 TopBar 的 hidden lg:inline-flex)。

export interface Entry { href: string; label: string; icon: ReactNode }

// **一条平铺的清单,顺序由用户 2026-07-26 拍板**,不再分「优惠 / 账户」两组 ——
// 新顺序把交易记录排到第二位、安全与消息压到最后,横跨了原来的两个分组,
// 分组标题留着只会把它切碎。顺序即优先级,别按功能归类重排。
//
// 「账户总览」指向 `/account`:这里原来叫「个人中心」,而个人中心左菜单里同一个地址叫
// 「账户总览」—— 同一个页面两个名字,玩家会以为是两处。这次统一成后者。
export const MENU: Entry[] = [
  { href: '/account', label: '账户总览', icon: <AppstoreOutlined /> },
  { href: '/wallet', label: '交易记录', icon: <WalletOutlined /> },
  // VIP 俱乐部 / 返水中心 / 奖金中心 2026-09-11 起在优惠中心(PRD §3.4):这个下拉就挂在
  // 顶栏上,而顶栏的「优惠」就在它旁边 —— 再列一遍是同一入口一屏两处。推广返佣留着(D-3)。
  { href: '/referral', label: '推广返佣', icon: <TeamOutlined /> },
  { href: '/account/security', label: '安全中心', icon: <SafetyOutlined /> },
  // 修改密码(PO 2026-10-05,客户问题 3「会员修改密码在哪」):点进去直接弹出「修改登录密码」,不用先进安全中心再找。
  // 落点仍是安全中心那一页(同一个弹层,不另写一份表单),`?open=password` 由页面读了交给弹层。
  { href: '/account/security?open=password', label: '修改密码', icon: <KeyOutlined /> },
  { href: '/notifications', label: '站内消息', icon: <BellOutlined /> },
];

export function UserMenu({ initial, username, avatarUrl, showReferral }: {
  initial: string; username: string; avatarUrl?: string | null;
  /** 显示「推广返佣」吗。由顶栏按 `referralEntryVisible` 算好传进来(与个人中心菜单同一个判定)。 */
  showReferral: boolean;
}) {
  const items = MENU.filter((e) => e.href !== '/referral' || showReferral);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'dark' | 'light'>('dark');
  const wrapRef = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    setMode(document.documentElement.getAttribute('data-mode') === 'light' ? 'light' : 'dark');
  }, []);

  // 导航后自动收起 —— 否则点了菜单项、页面换了,菜单还浮在那儿。
  useEffect(() => { setOpen(false); }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const toggleMode = useCallback(() => {
    const next = mode === 'light' ? 'dark' : 'light';
    setMode(next);
    if (next === 'light') document.documentElement.setAttribute('data-mode', 'light');
    else document.documentElement.removeAttribute('data-mode');
    try { localStorage.setItem(DAY_NIGHT_KEY, next); } catch { /* 隐私模式:仅本次生效 */ }
  }, [mode]);

  const logout = useCallback(async () => {
    setOpen(false);
    await playerLogout();
    router.push('/');
    router.refresh();
  }, [router]);

  // 外层 `flex items-center`、按钮 `flex`:头像是 <img> 时它是行内元素,坐在按钮的行框基线上,行框比头像高约 7px,
  // 头像被顶到比顶栏其它元素高约 3px(PO 2026-09-20 指出「头像和其它元素不在一条水平线」;首字母头像本身是 flex 盒,
  // 没有这个问题,所以只有传了头像的玩家看得到 —— 单测与无头像的实机都看不出来)。
  return (
    <div className="relative flex shrink-0 items-center" ref={wrapRef}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${username} 的账户菜单`}
        title={username}
        className="flex shrink-0"
      >
        <Avatar avatarUrl={avatarUrl} initial={initial} size={32} ring />
      </button>

      {open && (
        <div
          role="menu"
          // `.glass-pop` 而不是 `.glass`:浮层盖住的是正文,底料太透会让下面的字和按钮
          // 从菜单里透出来(2026-07-26 用户反馈)。面板浮在背景上才用得起 42% 的通透。
          className="glass-pop absolute right-0 top-11 z-50 w-56 rounded-2xl p-1.5"
          style={{ boxShadow: 'inset 0 1px 0 var(--au-spec), 0 20px 48px -16px rgba(0,0,0,.5)' }}
        >
          <div className="px-3 pb-1.5 pt-1">
            <b className="block truncate text-sm font-extrabold" style={{ color: 'var(--au-ink)' }}>{username}</b>
          </div>

          {items.map((e) => (
            <Link key={e.href} href={e.href} role="menuitem" className="au-menu-item">
              <span className="text-base leading-none">{e.icon}</span>{e.label}
            </Link>
          ))}

          {/* 移动端专属:行一放不下昼夜按钮,收进这里(2026-09-20 起桌面顶栏也没有昼夜按钮了,桌面走换肤面板) */}
          <button type="button" role="menuitem" onClick={toggleMode} className="au-menu-item lg:hidden">
            <span className="text-base leading-none">{mode === 'light' ? '🌙' : '☀️'}</span>
            {mode === 'light' ? '切到夜间' : '切到日间'}
          </button>

          <hr className="mx-2 my-1.5 border-0 border-t" style={{ borderColor: 'var(--au-hair)' }} />

          <button type="button" role="menuitem" onClick={logout} className="au-menu-item" style={{ color: 'var(--au-down)' }}>
            退出登录
          </button>
        </div>
      )}
    </div>
  );
}
