'use client';

import { usePathname } from 'next/navigation';
import { useV2Surfaces } from '../common/V2Surfaces';
import { V2Logo } from '../common/V2Brand';
import { v2DockActive } from '@/lib/v2/actions';
import { V2_AVATAR_SRC, v2MaskMoney } from '../common/shellActions';

/**
 * 宽屏(≥1024px)骨架:左侧主导航 `.pc-side` + 顶栏 `.pc-head` + 正文挂载点 `.pc-body`。
 * 结构与类名照搬设计稿演示脚本的 `pcSide()` / `pcHeader()`(`pc-h5.html` 演示脚本);
 * 演示数据(写死的用户名、余额、VIP 等级)不搬,用户名与余额来自服务端会话(布局传入)。
 * 顶栏余额跟外壳「隐藏余额」走(#27,X9:`balanceHidden` + `v2MaskMoney`,与「我的」页钱包同一份)。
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
];

const asset = (file: string) => `/v2/assets/${file}`;
const Icon = ({ name }: { name: string }) => <img draggable={false} className="pc-icon" src={asset(`${name}.svg`)} alt="" />;
const MenuIcon = ({ id }: { id: string }) => (
  <span aria-hidden="true" className="pc-icon" style={{ ['--menu-icon' as string]: `url('${asset(`${id}.svg`)}')` }} />
);

/** 宽屏时背后挂着首页的认证页(T02c,设计稿 `pcAuth()`):侧栏把它们算作「首页」。 */
const WIDE_HOME_BEHIND: readonly string[] = ['/v2/login', '/v2/register'];

/**
 * 当前地址在侧栏里对应哪一项。「首页 / 游戏」那一级与手机底栏同一份判定(`v2DockActive`,D-670 ④),
 * 分类那一级由侧栏自己细分(fish-db 归在捕鱼下)。
 *
 * **刻意不同的一处(D-682,T02c)**:`/v2/login` `/v2/register` 侧栏选中「首页」,底栏不选中。
 * · 共用的:除这两条地址外,「首页 / 游戏」一律取 `v2DockActive` 的结论,侧栏不自己比地址。
 * · 为什么不同:侧栏只在宽屏出现,宽屏登录 / 注册弹窗背后挂的就是首页(`HomeWideBackdrop`,与设计稿 `pcAuth()` 一致,
 *   设计稿此时侧栏「首页」选中);手机登录卡放在 `#stage`、背后是空白(D-678 ①),底栏选中「首页」会指向一个看不见的页面。
 * · 收敛条件:手机登录也改成浮层、背后挂首页时(D-678 ① 待 PO 收口),把这两条并进 `v2DockActive`,删掉这里的例外。
 */
export function sideState(pathname: string): { primary: 'home' | 'games' | null; section: string | null } {
  const dock = WIDE_HOME_BEHIND.includes(pathname) ? 'home' : v2DockActive(pathname);
  const primary = dock === 'home' || dock === 'games' ? dock : null;
  const m = primary === 'games' ? /^\/v2\/games\/([^/?#]+)/.exec(pathname) : null;
  return { primary, section: m ? (m[1] === 'fish-db' ? 'fish' : m[1]) : null };
}

export default function PcFrame() {
  const { member, setPcBodyEl, balanceHidden } = useV2Surfaces();
  const { primary, section } = sideState(usePathname() ?? '');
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
            <button type="button" key={id} data-action={action}><MenuIcon id={id} />{name}<i /></button>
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
