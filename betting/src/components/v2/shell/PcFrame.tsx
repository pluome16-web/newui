'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { v2Notifications } from '@/lib/v2/api';
import { useV2Surfaces } from '../common/V2Surfaces';
import { V2Logo } from '../common/V2Brand';
import { v2NavActive } from '@/components/v2/pages/auth/homeBehind';
import { unreadBadgeText, unreadLabel } from '@/components/v2/pages/home/awards';
import { V2_AVATAR_SRC, v2MaskMoney } from '../common/shellActions';

/**
 * 宽屏(≥1024px)骨架:左侧主导航 `.pc-side` + 顶栏 `.pc-head` + 正文挂载点 `.pc-body`。
 * 结构与类名照搬设计稿演示脚本的 `pcSide()` / `pcHeader()`(`pc-h5.html` 演示脚本);
 * 演示数据(写死的用户名、余额、VIP 等级)不搬,用户名与余额来自服务端会话(布局传入)。
 * 顶栏余额跟外壳「隐藏余额」走(#27,X9:`balanceHidden` + `v2MaskMoney`,与「我的」页钱包同一份)。
 * 「个人中心」末三行(联系客服 · 消息 · 公告)是设计稿没有的(D-772)。客服图标素材里没有,用意思最近的人像。
 * 页面的宽屏正文用 `V2Wide` 放进 `.pc-body`;页脚(牌照 / 合作方 / 版权)等 PO 定(HS2-③),这里不放。
 */

const NAMES: Record<string, string> = { lottery: '彩票', slots: '电子', live: '视讯', sports: '体育', fish: '捕鱼', chain: '链游' };
/** 分类顺序以 PC/H5 版为准(design-diff D1b)。 */
const SECTIONS = ['lottery', 'slots', 'live', 'sports', 'fish', 'chain'] as const;
const ACCOUNT_ITEMS: ReadonlyArray<[string, string, string]> = [
  ['tg', 'TG小程序', 'info/TG小程序'],
  ['share', '分享好友', 'share'],
  ['security', '安全中心', 'info/安全中心'],
  ['app', 'APP下载', 'info/APP下载'],
  ['learn', '新手教程', 'info/新手教程'],
  ['0ae48', '联系客服', 'info/联系客服'],
  ['58db0', '消息', 'info/消息'],
  ['460b7', '公告', 'info/公告'],
];

const asset = (file: string) => `/v2/assets/${file}`;
const Icon = ({ name }: { name: string }) => <img draggable={false} className="pc-icon" src={asset(`${name}.svg`)} alt="" />;
const MenuIcon = ({ id }: { id: string }) => (
  <span aria-hidden="true" className="pc-icon" style={{ ['--menu-icon' as string]: `url('${asset(`${id}.svg`)}')` }} />
);

/**
 * 当前地址在侧栏里对应哪一项。「首页 / 游戏」那一级与手机底栏同一份判定(`v2NavActive`,D-670 ④),
 * 分类那一级由侧栏自己细分(fish-db 归在捕鱼下)。
 *
 * 勘误(X12 · D-712):原判定「`/v2/login` `/v2/register` 侧栏选中首页、底栏不选中」(D-682,本文件自留一份 `WIDE_HOME_BEHIND`)
 * 被 PO 推翻 —— 那条「刻意不同」的理由是手机登录卡放在 `#stage`、背后是空白(D-678 ①);PO 答 §7 Q11 5①B 后手机也盖在首页上,
 * 两边都该选中「首页」。按原注释写好的收敛条件,名单并成一份放进 `pages/auth/homeBehind.ts`,底栏与侧栏都经 `v2NavActive` 读。
 * (没并进 `@/lib/v2/actions` 的 `v2DockActive`:X12 不许碰 `src/lib/`;`v2DockActive` 仍是「按地址认页面」那一份。)
 */
export function sideState(pathname: string): { primary: 'home' | 'games' | null; section: string | null } {
  const dock = v2NavActive(pathname);
  const primary = dock === 'home' || dock === 'games' ? dock : null;
  const m = primary === 'games' ? /^\/v2\/games\/([^/?#]+)/.exec(pathname) : null;
  return { primary, section: m ? (m[1] === 'fish-db' ? 'fish' : m[1]) : null };
}

/** 消息页标记成功后发的事件,`detail` 带是谁、还剩几封;侧栏直接用,不再问一次接口。事件名只写在这里。 */
export const V2_UNREAD_EVENT = 'v2:unread';
export type V2UnreadDetail = { username: string; unread: number };

/**
 * 一位玩家在一页上的未读数:取一次(与手机首页同一个接口、同一个数,失败 = 0),或听到「标完已读」直接用带来的数。
 * 以最后一件事为准 —— 标记之前发出的取数晚回来不算,`close` 之后回来的也不算;别人的通知不理。
 */
export function createV2UnreadSync(username: string, read: typeof v2Notifications, show: (unread: number) => void) {
  let live = true;
  return {
    fetch: async () => {
      const r = await read();
      if (live) show(r.ok ? r.data.unread : 0);
    },
    marked: (d: V2UnreadDetail) => {
      if (d.username !== username) return;
      live = false;
      show(d.unread);
    },
    close: () => { live = false; },
  };
}

/** 「消息」行的未读数。只在宽屏取,换一页重取一次(布局在站内跳转时不重跑,由服务端给的话会一直是旧数)。 */
function useUnread(pathname: string): number {
  const { member, wide } = useV2Surfaces();
  const username = member?.username ?? null;
  const [seen, setSeen] = useState<V2UnreadDetail | null>(null);
  useEffect(() => {
    if (username === null) { setSeen(null); return; }
    if (!wide) return;
    const sync = createV2UnreadSync(username, v2Notifications, (unread) => setSeen({ username, unread }));
    const onMarked = (e: Event) => sync.marked((e as CustomEvent<V2UnreadDetail>).detail);
    window.addEventListener(V2_UNREAD_EVENT, onMarked);
    void sync.fetch();
    return () => {
      window.removeEventListener(V2_UNREAD_EVENT, onMarked);
      sync.close();
    };
  }, [username, wide, pathname]);
  return seen !== null && seen.username === username ? seen.unread : 0;
}

/** 「个人中心」菜单的一行;只有「消息」给未读数,0 不画。 */
export function PcMenuRow({ id, name, action, unread = 0 }: { id: string; name: string; action: string; unread?: number }) {
  return (
    <button type="button" data-action={action} aria-label={unread > 0 ? unreadLabel(unread) : undefined}>
      <MenuIcon id={id} />{name}{unread > 0 ? <span className="pc-unread">{unreadBadgeText(unread)}</span> : null}<i />
    </button>
  );
}

export default function PcFrame() {
  const { member, setPcBodyEl, balanceHidden } = useV2Surfaces();
  const pathname = usePathname() ?? '';
  const { primary, section } = sideState(pathname);
  const unread = useUnread(pathname);
  return (
    <div className="pc-frame">
      <nav className="pc-side" aria-label="主导航">
        <div className="pc-primary">
          <button type="button" data-action="home" aria-current={primary === 'home' ? 'page' : undefined}><Icon name="home" />首页</button>
          <button type="button" data-action="games/slots" aria-current={primary === 'games' ? 'page' : undefined}><Icon name="games" />游戏</button>
        </div>
        <button type="button" className="pc-find" data-action="search"><Icon name="find" />搜索游戏</button>
        <button type="button" className="pc-promo" data-action="offers">
          <strong>优惠活动</strong><span>查看最新活动与奖励</span>
          <img draggable={false} src={asset('gift.webp')} alt="" />
        </button>
        <h2>游戏</h2>
        <div className="pc-menu">
          {SECTIONS.map((id) => (
            <button type="button" key={id} data-action={`games/${id}`} aria-current={section === id ? 'page' : undefined}>
              <MenuIcon id={id} />{NAMES[id]}<i />
            </button>
          ))}
        </div>
        <h2><button type="button" data-action="account">个人中心</button></h2>
        <div className="pc-menu">
          {ACCOUNT_ITEMS.map(([id, name, action]) => (
            <PcMenuRow key={id} id={id} name={name} action={action} unread={action === 'info/消息' ? unread : 0} />
          ))}
        </div>
      </nav>
      <div className="pc-main">
        <header className="pc-head">
          <button type="button" data-action="home" className="pc-logo">
            {/* 本租户 logo / 品牌名(T09a;设计稿这里是那家站点的宽 logo 素材,不用) */}
            <V2Logo />
          </button>
          {member ? (
            <div className="pc-user">
              <button type="button" className="pc-quick" data-action="deposit"><Icon name="recharge" />充值</button>
              <button type="button" className="pc-quick" data-action="info/提款"><Icon name="withdraw" />提款</button>
              <button type="button" className="pc-quick" data-action="info/代理"><Icon name="agency" />代理</button>
              <button type="button" className="pc-account" data-action="account" aria-label="进入个人中心">
                <span><img draggable={false} src={V2_AVATAR_SRC} alt="" /></span>
                <span>{member.username}<strong>{v2MaskMoney(member.balance ?? '—', balanceHidden)}</strong></span>
              </button>
            </div>
          ) : (
            <div className="pc-enter">
              <button type="button" data-action="login">登录</button>
              <button type="button" className="pc-gloss" data-action="register">注册</button>
            </div>
          )}
        </header>
        <div className="pc-body" ref={setPcBodyEl} />
      </div>
    </div>
  );
}
