'use client';

import type { CSSProperties } from 'react';
import { WideHero, type V2BannerSlide } from './HomeBanner';
import { AWARDS_EMPTY_TEXT, AWARDS_FAILED_TEXT, v2AwardAction, type V2AwardCard, type V2AwardsState } from './awards';

/**
 * 首页宽屏正文(≥1024px)。设计稿没有模板,由演示脚本 `pcHome()` 拼出(`pc-h5.html`):
 * `.pc-feature`(横幅 + 右侧「优惠活动」「APP下载」两张卡)→ `.pc-tiles`(六个大厅)→ 「近期获奖」滚动列表
 *(设计稿宽屏写「近期获胜」、手机写「近期获奖」;X9 #11 · D-706 两宽统一「近期获奖」)。
 * 侧栏与顶栏是外壳 `PcFrame` 的,这里不画;页面用 `V2Wide` 把这棵树放进外壳的 `.pc-body`。
 * 没有搬的:APP 下载卡的示意二维码(F7)· 获胜行的游戏图与「盈亏」那一格(接口不给,待定,见 closing-diff-P2.md)· 页脚(D-674 ②)。
 */
const asset = (f: string) => `/v2/assets/${f}`;
const img = (src: string, alt = '', className?: string) => <img draggable={false} className={className} src={asset(src)} alt={alt} />;

/** 设计稿 `pcCards`:前两项是大卡(英文 + 说明),顺序照设计稿。 */
const TILES: ReadonlyArray<{ key: string; name: string; en?: string; desc?: string }> = [
  { key: 'lottery', name: '彩票', en: 'Lottery', desc: '提供各类热门彩票游戏，给予玩家更多样化选择' },
  { key: 'live', name: '视讯', en: 'Live', desc: '汇集多家真人视讯场馆，体验丰富的桌台游戏' },
  { key: 'slots', name: '电子' },
  { key: 'fish', name: '捕鱼' },
  { key: 'sports', name: '体育' },
  { key: 'chain', name: '链游' },
];

/**
 * 租户一条横幅都没有时(X9 #7 · D-706)右侧两张卡怎么收拢:横幅整块不画,两张卡从「竖排在右栏」改成「同一行铺满」——
 * 「优惠活动」在左、「APP下载」在右,**两张各自按原来的宽高比等比放大、同高**,不留洞、不拉伸。
 * · 两卡原宽高比(1440 实测,随宽度等比):优惠 318.5×90.1、APP下载 318.5×182.9(`.pc-feature` 4:1、两栏 900fr/364fr、右栏两行 103fr/209fr)。
 *   同高 ⇒ 列宽之比 = 高度的反比 = 209:103。
 * · 卡里的字号 / 圆角是按右栏宽度写的 `cqw`;改成每张卡自己当尺寸容器,卡内的 `cqw` 就跟着卡宽走,整张卡等比放大,内部布局不变形。
 * 用行内样式只在这一种状态下改这几处(同 P1 `AuthMobile` 的写法):有横幅时一个字节不变。
 */
const NO_BANNER: Record<'feature' | 'rail' | 'promo' | 'download', CSSProperties> = {
  feature: { display: 'block', aspectRatio: 'auto' },
  rail: { gridTemplateRows: 'none', gridTemplateColumns: '209fr 103fr', gap: '1.25cqw' },
  promo: { containerType: 'inline-size', aspectRatio: '3185 / 901' },
  download: { containerType: 'inline-size', aspectRatio: '3185 / 1829' },
};

function Win({ a, copy }: { a: V2AwardCard; copy: boolean }) {
  return (
    <button type="button" className="pc-win" data-action={v2AwardAction(a)} tabIndex={copy ? -1 : undefined} aria-label={`进入获奖游戏 ${a.game}`}>
      <span><span>{a.game}<small>{a.amount}</small></span></span>
      <span>投注金额<b>{a.bet}</b></span>
      <span>倍数<b>{a.multiplier}</b></span>
    </button>
  );
}

function Wins({ awards }: { awards: V2AwardsState }) {
  const cards = awards.kind === 'ready' ? awards.cards : [];
  const message = awards.kind === 'failed' ? AWARDS_FAILED_TEXT : awards.kind === 'ready' && cards.length === 0 ? AWARDS_EMPTY_TEXT : null;
  return (
    <section className="pc-wins" aria-label="近期获奖">
      {message ? <p className="pc-win"><span><span>{message}</span></span></p> : null}
      {cards.length > 0 ? (
        <div className="pc-moving">
          {cards.map((a) => <Win key={a.id} a={a} copy={false} />)}
          <div aria-hidden="true">{cards.map((a) => <Win key={a.id} a={a} copy />)}</div>
        </div>
      ) : null}
    </section>
  );
}

export function HomeWide({ banners, awards }: { banners: V2BannerSlide[]; awards: V2AwardsState }) {
  const solo = banners.length === 0;
  return (
    <>
      <div className="pc-feature" style={solo ? NO_BANNER.feature : undefined}>
        <WideHero slides={banners} />
        <div className="pc-feature-rail" style={solo ? NO_BANNER.rail : undefined}>
          <button type="button" className="pc-promo" data-action="offers" style={solo ? NO_BANNER.promo : undefined}><strong>优惠活动</strong><span>查看最新活动与奖励</span>{img('gift.webp')}</button>
          <button type="button" className="pc-download" data-action="info/APP下载" style={solo ? NO_BANNER.download : undefined}>
            <strong>APP下载</strong><small>打开 App，直达你喜欢的游戏。</small>
            <span className="pc-slab">{img('7bb7c.webp')}</span>
            <span className="pc-dl">{img('dl.svg', '', 'pc-icon')}下载</span><span className="pc-shadow" />
            <span className="pc-dragon">{img('f55e8.webp')}</span><span className="pc-poker">{img('f55e8.webp')}</span><span className="pc-coin">{img('f55e8.webp')}</span>
          </button>
        </div>
      </div>
      <div className="pc-tiles">
        {TILES.map((t) => (
          <button type="button" key={t.key} data-action={`games/${t.key}`} className={`pc-tile ${t.en ? 'pc-big' : ''}`}>
            {t.en ? <em aria-hidden="true">{t.en}</em> : null}
            <strong>{t.name}大厅</strong>
            {t.desc ? <small>{t.desc}</small> : null}
            {img(`${t.key}.webp`)}
          </button>
        ))}
      </div>
      <h2 className="pc-win-title">{img('trophy.webp')}近期获奖</h2>
      <Wins awards={awards} />
    </>
  );
}
