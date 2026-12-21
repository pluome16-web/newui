'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useV2Action, useV2Surfaces, V2Wide } from '@/components/v2/common/V2Surfaces';
import { V2_HOME } from '@/lib/v2/nextPath';
import { useV2Logout } from '../me/useV2Logout';
// 页底径向渐变:优惠模板行内那串与大厅模板逐字节相同,复用 P3 的同一份(串里的网址放 .ts,见该文件头注释)
import { LOBBY_SURFACE } from '../games/surface';
import {
  V2_OFFER_FILTER_ALL, v2Countdown, v2OfferInFilter, v2Pad2, type V2OfferCard, type V2OfferFilter,
} from './offersView';

/**
 * /v2 优惠页(P4;设计稿 `templates/view-offers.html` + 宽屏演示脚本 `pcOffers()`)。类名照模板原样,`data-n` 已删。
 *
 * 数据全部由服务端页面给(旧活动页同一个读侧 `listPlayerPromotions`,D-661),本组件只做展示与筛选,不发请求、不算口径。
 * · 卡片图:设计稿的通用底(白底 + 圆点纹理层)+ 活动标题与说明文字(D-670 ③ M8,不加字段);状态词沿用旧活动页。
 * · 结束时刻 / 倒计时:服务端按新加坡时区算好整句与剩余毫秒(首渲染就用它),挂载后每秒按「挂载以来过了多久」往下减。
 * · 点卡片(详情)、申请、报名:首批只读,一律去旧优惠页 `/promotions`(PRD §3.1)。
 * 没有搬的(记在 closing-diff-P4.md):演示活动图(图上印着演示活动的字)· 卡片左上角的演示站标 `W.CO` ·
 * 顶部状态栏的演示图 · 消息角标的写死「1」· 模板末尾的底栏(外壳 `Dock` 画)。
 */
const asset = (f: string) => `/v2/assets/${f}`;
const Img = ({ src, className = 'f6', alt = '' }: { src: string; className?: string; alt?: string }) => (
  <img alt={alt} className={className} src={asset(src)} draggable={false} decoding="async" />
);

export const V2_OFFERS_LEGACY_HREF = '/promotions';
export const V2_OFFERS_EMPTY = '当前没有优惠活动。';
export const V2_OFFERS_FAILED = '活动加载失败,请稍后再试。';


/** 挂载以来过了多少毫秒(首渲染 0 = 用服务端算好的剩余时间;只有页面上真有倒计时才走表)。 */
function useElapsed(active: boolean): number {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!active) return;
    const t0 = Date.now();
    const id = setInterval(() => setElapsed(Date.now() - t0), 1000);
    return () => clearInterval(id);
  }, [active]);
  return elapsed;
}

function remainingOf(card: V2OfferCard, elapsed: number): number | null {
  return card.remainingMs === null ? null : Math.max(0, card.remainingMs - elapsed);
}

function MobileCountdown({ ms }: { ms: number }) {
  const t = v2Countdown(ms);
  const box = (v: number, unit: string) => (
    <>
      <div className="f377">
        <div className="f378"><div className="f379" /><div className="f380"><div className="f381"><div className="f382" /></div></div></div>
        <p className="f383">{v2Pad2(v)}</p>
      </div>
      <p className="f384">{unit}</p>
    </>
  );
  return (
    <div className="f342" role="timer" aria-label={`剩余 ${t.d} 天 ${t.h} 时 ${t.m} 分`}>
      {box(t.d, '天')}{box(t.h, '时')}{box(t.m, '分')}
    </div>
  );
}

function MobileCard({ card, elapsed, hidden }: { card: V2OfferCard; elapsed: number; hidden: boolean }) {
  const ms = remainingOf(card, elapsed);
  return (
    <div className="f348 offer-card" data-action={`offer-detail/${card.id}`} role="button" tabIndex={0}
      aria-label={`${card.name} · ${card.stateText} · ${card.endLabel}`} hidden={hidden}>
      <div className="f368 offer-art">
        <div className="f370"><div className="f371"><Img src="40c16.webp" className="f12" /></div></div>
        <div className="v2-offer-copy">
          <p className="v2-offer-title">{card.name}</p>
          {card.description ? <p className="v2-offer-desc">{card.description}</p> : null}
        </div>
        <p className="v2-offer-state">{card.stateText}</p>
      </div>
      <div className="f375">
        <div className="f342" title={card.endLabel}>
          <div className="f314"><Img src="9738c.svg" /></div>
          <p className="f376">{card.endText}</p>
        </div>
        {ms !== null ? <MobileCountdown ms={ms} /> : null}
      </div>
    </div>
  );
}

function Empty({ text, button, action }: { text: string; button?: string; action?: string }) {
  return (
    <div className="catalog-empty" role="status">
      <strong>暂无展示内容</strong>{text}
      {button && action ? <><br /><button type="button" data-action={action}>{button}</button></> : null}
    </div>
  );
}

function OffersMobile({ cards, filters, filter, failed, elapsed }: {
  cards: V2OfferCard[]; filters: V2OfferFilter[]; filter: string; failed: boolean; elapsed: number;
}) {
  const current = filters.find((f) => f.key === filter) ?? filters[0];
  const visible = cards.filter((c) => v2OfferInFilter(c, filter));
  let empty: ReactNode = null;
  if (failed) empty = <Empty text={V2_OFFERS_FAILED} button="重新加载" action="offers-reload" />;
  else if (cards.length === 0) empty = <Empty text={V2_OFFERS_EMPTY} />;
  else if (visible.length === 0) empty = <Empty text={`当前没有${current.label}活动。`} button="查看全部活动" action={`offer-filter/${V2_OFFER_FILTER_ALL}`} />;
  return (
    <div className="f222 board offers-board" data-screen="offers" style={{ backgroundImage: LOBBY_SURFACE }}>
      <div className="f130 section-content">
        <div className="f223">
          {/* 顶部假手机状态栏:演示图不画,框留着(同 P2 首页) */}
          <div className="f3"><div className="f4" /></div>
          <div className="f8">
            <div className="f9">
              <div className="f224"><div className="f225"><Img src="a92fb.svg" /></div></div>
              <p className="f226" style={{ lineHeight: '45.0px' }}>优惠</p>
              <div className="f227">
                <div className="f132"><div className="f133"><div className="f134"><div className="f135"><Img src="58db0.svg" /></div></div></div>
                  <div className="f136"><div className="f137"><Img src="95dc1.svg" /></div></div>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div className="f241 horizontal offer-filters" role="group" aria-label="优惠分类">
          {filters.map((f) => {
            const on = f.key === filter;
            return (
              <div key={f.key} className={`${on ? 'f242' : 'f246'} offer-filter`} data-action={`offer-filter/${f.key}`}
                role="button" tabIndex={0} aria-label={f.label} aria-pressed={on}>
                <p className={on ? 'f366' : 'f367'} style={{ lineHeight: '39.0px' }}>{f.label}</p>
              </div>
            );
          })}
        </div>
        {cards.map((c) => <MobileCard key={c.id} card={c} elapsed={elapsed} hidden={!v2OfferInFilter(c, filter)} />)}
        {empty}
      </div>
    </div>
  );
}

function PcCountdown({ ms }: { ms: number }) {
  const t = v2Countdown(ms);
  return (
    <span className="pc-countdown" role="timer" aria-label={`剩余 ${t.d} 天 ${t.h} 时 ${t.m} 分`}>
      <b>{v2Pad2(t.d)}</b>天<b>{v2Pad2(t.h)}</b>时<b>{v2Pad2(t.m)}</b>分
    </span>
  );
}

/**
 * 宽屏页头(设计稿 `pcTitle`):返回上一页 + 标题;已登录时右侧「退出登录」(与个人中心同一个确认流程)。
 * 「‹」:身后有站内页才退,否则回 `/v2` 首页(T09b #19:新标签直接打开时 `history.length` 也是 2,退回去是空白页;
 * 判定在外壳 `canGoBack` → `common/shellActions.ts` 的 `v2CanGoBack`)。
 */
export function V2PcTitle({ title, id }: { title: string; id: string }) {
  const router = useRouter();
  const { member, canGoBack } = useV2Surfaces();
  const back = () => {
    if (canGoBack()) router.back();
    else router.push(V2_HOME);
  };
  return (
    <div className="profile-top">
      <div className="pc-page-heading">
        <button type="button" className="pc-back" onClick={back} aria-label="返回上一页">
          <svg aria-hidden="true" width="24" height="24" viewBox="0 0 48 48" fill="none"><path fill="currentColor" d="M27.6118 11.3588c.2929-.2929.7678-.2929 1.0607 0l1.0606 1.0606c.2929.2929.2929.7678 0 1.0607l-11.449 11.449 11.536 11.5361c.2929.2929.2929.7678 0 1.0607l-1.0606 1.0606c-.2929.2926-.7679.2928-1.0607 0L15.8389 26.7266c-.0903-.0366-.1747-.0918-.2479-.165l-1.0607-1.0607c-.2929-.2929-.2929-.7678 0-1.0607z" /></svg>
        </button>
        <h1 id={id}>{title}</h1>
      </div>
      <button type="button" data-action="logout" hidden={!member}><Img src="32991.svg" className="pc-icon" />退出登录</button>
    </div>
  );
}

/**
 * 账户页外框(T02c,D-680 ③ · D-682):设计稿 `isAccountPage`(优惠 + 个人中心)的宽屏骨架是 `.pc-frame.pc-profile-frame`
 * (顶栏下边距 13→20px 等,规则在 w2.css)。骨架属外壳 `PcFrame`;页面宽屏正文挂载时给它挂上这个类、卸载时摘掉。
 * 两页共用这一份(个人中心从这里引,同 `V2PcTitle`)。只在浏览器里跑:宽屏正文在 `V2Wide` 里,首渲染为 null。
 */
export function useV2ProfileFrame<T extends HTMLElement>() {
  const root = useRef<T>(null);
  useLayoutEffect(() => {
    const frame = root.current?.closest('.pc-frame');
    frame?.classList.add('pc-profile-frame');
    return () => frame?.classList.remove('pc-profile-frame');
  }, []);
  return root;
}

function OffersWide({ cards, failed, elapsed }: { cards: V2OfferCard[]; failed: boolean; elapsed: number }) {
  const root = useV2ProfileFrame<HTMLElement>();
  return (
    <main ref={root} className="pc-offers" aria-labelledby="pc-offers-title">
      <V2PcTitle title="优惠活动" id="pc-offers-title" />
      {failed || cards.length === 0 ? (
        <div className="pc-offer-grid">
          {failed ? <Empty text={V2_OFFERS_FAILED} button="重新加载" action="offers-reload" /> : <Empty text={V2_OFFERS_EMPTY} />}
        </div>
      ) : (
        <div className="pc-offer-grid">
          {cards.map((c) => {
            const ms = remainingOf(c, elapsed);
            return (
              <button key={c.id} type="button" className="pc-offer" data-action={`offer-detail/${c.id}`}
                aria-label={`${c.name} · ${c.stateText} · ${c.endLabel}`}>
                <span className="pc-offer-art">
                  <b className="v2-offer-copy">
                    <span className="v2-offer-title">{c.name}</span>
                    {c.description ? <span className="v2-offer-desc">{c.description}</span> : null}
                  </b>
                  <span className="v2-offer-state">{c.stateText}</span>
                </span>
                <span className="pc-offer-meta">
                  <span title={c.endLabel}><Img src="9738c.svg" className="pc-icon" />{c.endText}</span>
                  {ms !== null ? <PcCountdown ms={ms} /> : null}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </main>
  );
}

export function OffersPage({ cards, filters, failed }: { cards: V2OfferCard[]; filters: V2OfferFilter[]; failed: boolean }) {
  const router = useRouter();
  const [filter, setFilter] = useState(V2_OFFER_FILTER_ALL);
  const elapsed = useElapsed(cards.some((c) => c.remainingMs !== null));
  useV2Logout();
  useV2Action('offer-filter/', (a) => {
    const key = a.slice('offer-filter/'.length);
    if (filters.some((f) => f.key === key)) setFilter(key);
  });
  // 详情 / 申请 / 报名:首批只读,去旧优惠页办(PRD §3.1)。手机卡与宽屏卡同一个动作、同一个处理。
  // **整页跳转**(T09b #17),不用 `router.push`:旧页在旧外壳里,软跳转不换根布局,旧优惠页会丢掉旧站顶栏 / 底栏
  // (实机 375 截到过);与大厅进旧游戏页同一做法(`GamesLobby` 的 `window.location.assign`)。
  useV2Action('offer-detail/', () => window.location.assign(V2_OFFERS_LEGACY_HREF));
  useV2Action('offers-reload', () => router.refresh());
  return (
    <>
      <OffersMobile cards={cards} filters={filters} filter={filter} failed={failed} elapsed={elapsed} />
      <V2Wide>
        <OffersWide cards={cards} failed={failed} elapsed={elapsed} />
      </V2Wide>
    </>
  );
}
