'use client';

import { useEffect, useRef, useState } from 'react';
import type { V2Member } from '@/components/v2/common/V2Surfaces';
import { MobileBanner, type V2BannerSlide } from './HomeBanner';
import { useAwardsRail } from './useAwardsRail';
import { AWARDS_EMPTY_TEXT, AWARDS_FAILED_TEXT, unreadBadgeText, unreadLabel, type V2AwardsState } from './awards';
import { V2Logo } from '@/components/v2/common/V2Brand';
import { V2_AVATAR_FILE, v2MaskMoney } from '@/components/v2/common/shellActions';
import type { HomeNotice } from '@/lib/homePageSpec';

/** 首页公告条要的那一条公告(与旧首页 `HomeData.notice` 同一形状)。 */
export type V2HomeNotice = HomeNotice;

/**
 * 首页手机画面(设计稿 `templates/view-guest.html` / `view-home.html`)。类名照模板原样,`data-n` 已删。
 *
 * **访客 / 已登录二选一只看 `member`**(外壳布局在服务端取的会话,只认本域名租户;与顶栏同一份,不另判一次)。
 * 没有搬的(写进 closing-diff-P2.md):模板顶上那条假手机状态栏里的图(`f3`,「9:41 / 信号 / 电量」;框留着)· 已登录卡上写死的 `VIP0` 角标 ·
 * APP 下载卡的示意二维码(F7;X9 #33 起连二维码那块空白方框也不画)· 页脚性质的「合作伙伴」条(D-674 ②,首批不做)· 模板末尾的底栏(外壳 `Dock` 画)。
 */
const asset = (f: string) => `/v2/assets/${f}`;
const Img = ({ src, className = 'f6', alt = '' }: { src: string; className?: string; alt?: string }) => (
  <img alt={alt} className={className} src={asset(src)} draggable={false} decoding="async" />
);

export type HomeMobileProps = {
  member: V2Member;
  banners: V2BannerSlide[];
  awards: V2AwardsState;
  awardsPaused: boolean;
  /** 站内信未读数(只在已登录时取;没取到 = 0,不显示角标)。 */
  unread: number;
  /** 本租户最新公告(服务端取,访客恒为 null);null = 公告条整条不渲染。 */
  notice: V2HomeNotice | null;
  /** 外壳「隐藏余额」开着吗(#27,X9;`useV2Surfaces().balanceHidden`)。省略 = 不遮。 */
  moneyHidden?: boolean;
  /**
   * 作为手机登录 / 注册浮层背后的首页渲染(X12 · D-712):根上挂 `data-auth-behind`(外壳据此设 inert)与 `aria-hidden`(读屏不读背景)。
   * 省略 = 普通首页,输出与改前逐字一致。
   */
  behind?: boolean;
};

/**
 * 公告条(T09a):本租户最新一条已发布公告(置顶优先),服务端取(`loadV2HomeNotice` → `loadHomeNotice`,
 * 与旧首页同一个来源、同一个可见范围:只给已登录玩家)。**没有公告(含访客)整条不渲染** —— 旧首页 `AnnouncementBanner` 同一做法。
 * 一行放不下时省略号截断(设计稿 `.f31` 自带);标题在前、正文在后,与旧首页公告位同一顺序。
 */
function Notice({ notice }: { notice: V2HomeNotice }) {
  return (
    <div className="f27" data-action="info/公告" role="button" tabIndex={0} aria-label={`公告:${notice.title}`}>
      <div className="f28"><div className="f29"><div className="f30"><Img src="460b7.svg" /></div></div></div>
      <p className="f31" style={{ lineHeight: '34.0px' }}><b>{notice.title}</b> {notice.body}</p>
    </div>
  );
}

function Awards({ awards, paused }: { awards: V2AwardsState; paused: boolean }) {
  const rail = useRef<HTMLDivElement>(null);
  const cards = awards.kind === 'ready' ? awards.cards : [];
  // 只有一份卡已经放不下时才接第二份、才滚(卡少时两份并排会看到同一条获奖重复出现)。首渲染一份,挂载后量。
  const [loop, setLoop] = useState(false);
  useEffect(() => {
    const el = rail.current;
    setLoop(!!el && cards.length > 0 && el.scrollWidth > el.clientWidth + 1);
  }, [cards.length]);
  useAwardsRail(rail, paused || !loop, cards.length);
  const title = `${paused ? '继续' : '暂停'}近期获奖滚动`;
  const card = (a: (typeof cards)[number], copy: boolean) => (
    <div key={`${copy ? 'c' : 'o'}${a.id}`} className="f45" data-action="games/slots" role="button" tabIndex={copy ? -1 : 0}
      aria-label={copy ? undefined : `查看获奖游戏 ${a.game}`} aria-hidden={copy || undefined}>
      {/* 缩略图位:接口不给游戏图,放游戏名(指挥官裁定取 C;扩不扩接口给图待收口,见 closing-diff-P2.md 第 1 条) */}
      <div className="f46"><p className="f48">{a.game}</p></div>
      <div className="f47">
        <p className="f48">{a.player}</p>
        <p className="f49">{a.amount}</p>
      </div>
    </div>
  );
  const message = awards.kind === 'failed' ? AWARDS_FAILED_TEXT : awards.kind === 'ready' && cards.length === 0 ? AWARDS_EMPTY_TEXT : null;
  return (
    <div className="f39">
      <div className="f40 award-heading">
        <div className="f41"><Img src="46fc0.svg" /></div>
        <p className="f42" style={{ lineHeight: '39.0px' }}>近期获奖</p>
        <button className="award-toggle" type="button" data-action="toggle-awards" aria-label={title} aria-pressed={paused} title={title} />
      </div>
      <div ref={rail} className="f43 horizontal awards" role="region" aria-label="近期获奖" tabIndex={0}>
        {/* 空态 / 取失败那句话直接挂在轨道 .awards 下(不进卡片行 .f44):样式见 home.css `.w2 .awards>.f48`(T08a) */}
        {message ? <p className="f48">{message}</p> : null}
        <div className="f44">
          {cards.map((a) => card(a, false))}
          {loop ? cards.map((a) => card(a, true)) : null}
        </div>
      </div>
    </div>
  );
}

/** 六个分类入口:固定六项、顺序照模板;租户没有某类游戏也照样显示(D-673 ⑤ b)。 */
function Categories() {
  const big = (action: string, label: string, art: string, icon: string) => (
    <div className="f51" data-action={action} role="button" tabIndex={0} aria-label={label}>
      <div className="f52" />
      <div className="f53"><Img src="cf38e.webp" className="f12" /></div>
      <div className="f54"><Img src={art} className="f12" /></div>
      <div className="f55"><div className="f56"><Img src={icon} /></div><p className="f57">{label}</p></div>
    </div>
  );
  const small = (action: string, label: string, frame: string, art: string) => (
    <div className="f58" data-action={action} role="button" tabIndex={0} aria-label={label}>
      <div className="f59"><Img src="cf38e.webp" className="f12" /></div>
      <div className="f60">
        <div className="f61"><div className={frame}><Img src={art} className="f12" /></div></div>
        <p className="f63">{label}</p>
      </div>
    </div>
  );
  return (
    <>
      <div className="f50">
        {big('games/lottery', '彩票', '12fad.webp', '83f7e.svg')}
        {big('games/live', '视讯', '21150.webp', 'f59cb.svg')}
      </div>
      <div className="f50">
        {small('games/slots', '电子', 'f62', '616a0.webp')}
        {small('games/sports', '体育', 'f64', 'a5f7e.webp')}
        {small('games/chain', '区块链', 'f62', '235da.webp')}
        {small('games/fish', '捕鱼', 'f65', '868b5.webp')}
      </div>
    </>
  );
}

/** APP 下载卡。访客与已登录两版只差「下载」那颗按钮的类名(`f72` / `f160`)与位置。 */
function Download({ loggedIn }: { loggedIn: boolean }) {
  const dl = (
    <div className={loggedIn ? 'f160' : 'f72'}>
      <div className="f73"><Img src="12090.svg" /></div>
      <p className="f74" style={{ lineHeight: '34.0px' }}>下载</p>
    </div>
  );
  return (
    <div className="f66 download-block" data-action="info/APP下载" role="button" tabIndex={0} aria-label="APP下载">
      <div className="f67 download-art" style={{ backgroundImage: 'linear-gradient(120.39686364324459deg, rgb(10, 186, 181) 0.74111%, rgb(41, 121, 124) 97.908%)' }}>
        <div className="f68"><div className="f69"><div className="f70"><div className="f71" style={{ maskImage: `url("${asset('7bb7c.webp')}")` }} /></div></div></div>
        {loggedIn ? null : dl}
        {/* 二维码位(`f75>f76>f77`):设计稿是示意图(F7),没有真实下载地址 → 整块不画(X9 #33 · D-706:原先留的空白方框像缺图)。
            它是绝对定位,拿掉不挪动卡里别的东西;将来有真实二维码时按设计稿类名放回 */}
        <div className="f79"><div className="f80"><Img src="ed3ec.svg" className="f22" /></div></div>
        <div className="f81"><div className="f82" style={{ maskImage: `url("${asset('24b82.svg')}")` }}><Img src="f55e8.webp" className="f12" /></div></div>
        <div className="f83"><div className="f84"><Img src="f55e8.webp" className="f85" /></div></div>
        <div className="f86"><div className="f87"><div className="f88"><div className="f84"><Img src="f55e8.webp" className="f89" /></div></div></div></div>
        {loggedIn ? dl : null}
      </div>
      <div className="f90 download-copy">
        <p className="f91">APP下载</p>
        <p className="f92"><span className="phrase">打开 App，</span><wbr /><span className="phrase">直达你喜欢的游戏。</span></p>
      </div>
    </div>
  );
}

function GuestPanel() {
  return (
    <div className="f32">
      <p className="f33" style={{ lineHeight: '34.0px' }}>您当前尚未登录</p>
      <div className="f34">
        <div className="f35" data-action="login" role="button" tabIndex={0}><p className="f36" style={{ lineHeight: '39.0px' }}>登录</p></div>
        <div className="f37 register-cta" data-action="register" role="button" tabIndex={0}><p className="f38" style={{ lineHeight: '39.0px' }}>注册</p></div>
      </div>
    </div>
  );
}

function MemberPanel({ member, moneyHidden }: { member: NonNullable<V2Member>; moneyHidden: boolean }) {
  return (
    <div className="f139">
      <div className="f140" data-action="account" role="button" tabIndex={0} aria-label="查看个人中心">
        <div className="f141">
          <div className="f142">
            <div className="f143"><div className="f144" style={{ maskImage: `url("${asset('6bc9e.svg')}")` }}><Img src={V2_AVATAR_FILE} className="f12" /></div></div>
            <div className="f145"><div className="f146"><Img src="3fd92.svg" className="f22" /></div></div>
          </div>
        </div>
        <div className="f150">
          <div className="f151"><p className="f14" style={{ lineHeight: '34.0px' }}>{member.username}</p></div>
          <div className="f152"><p className="f14" style={{ lineHeight: '32.0px' }}>{v2MaskMoney(member.balance ?? '—', moneyHidden)}</p></div>
        </div>
      </div>
      <div className="f153">
        <div className="f154" data-action="deposit" role="button" tabIndex={0}>
          <div className="f155"><Img src="efe31.svg" /><div className="f156"><Img src="3f43a.svg" /></div></div>
          <p className="f157" style={{ lineHeight: '34.0px' }}>充值</p>
        </div>
        <div className="f154" data-action="info/提款" role="button" tabIndex={0}>
          <div className="f158"><Img src="7da09.svg" /></div>
          <p className="f159" style={{ lineHeight: '34.0px' }}>提款</p>
        </div>
        <div className="f154" data-action="info/代理" role="button" tabIndex={0}>
          <div className="f158"><Img src="f4a66.svg" /></div>
          <p className="f159" style={{ lineHeight: '34.0px' }}>代理</p>
        </div>
      </div>
    </div>
  );
}

function MessageEntry({ unread }: { unread: number }) {
  return (
    <div className="f131" data-action="info/消息" role="button" tabIndex={0} aria-label={unreadLabel(unread)}>
      <div className="f132">
        <div className="f133"><div className="f134"><div className="f135"><Img src="58db0.svg" /></div></div></div>
        <div className="f136 unread-badge" hidden={unread <= 0}>
          <div className="f137 unread-dot"><Img src="95dc1.svg" /></div>
          <p className="f138" style={{ lineHeight: '22.0px' }}>{unreadBadgeText(unread)}</p>
        </div>
      </div>
    </div>
  );
}

export function HomeMobile({ member, banners, awards, awardsPaused, unread, notice, moneyHidden = false, behind = false }: HomeMobileProps) {
  const loggedIn = member !== null;
  return (
    <div className={`${loggedIn ? 'f129' : 'f0'} board home-board`} data-screen={loggedIn ? 'home' : 'guest'}
      data-auth-behind={behind ? '' : undefined} aria-hidden={behind || undefined}>
      <div className={`${loggedIn ? 'f130' : 'f1'} home-content`}>
        <div className="f2">
          {/* 设计稿这里是一条假手机状态栏(「9:41 / 信号 / 电量」,演示件):图不画,框留着保住版面与消息角标的位置 */}
          <div className="f3"><div className="f4" /></div>
          <div className="f8">
            <div className="f9">
              {/* 本租户 logo / 品牌名(T09a;设计稿这里是那家站点的 logo + 口号「小梦想 大乐透 / 2U 博千万」,不搬) */}
              <V2Logo className="f10" />
              {loggedIn ? <MessageEntry unread={unread} /> : null}
            </div>
          </div>
        </div>
        <div className="f23">
          <MobileBanner slides={banners} />
          {notice ? <Notice notice={notice} /> : null}
        </div>
        {member ? <MemberPanel member={member} moneyHidden={moneyHidden} /> : <GuestPanel />}
        <Awards awards={awards} paused={awardsPaused} />
        <Categories />
        <Download loggedIn={loggedIn} />
      </div>
    </div>
  );
}
