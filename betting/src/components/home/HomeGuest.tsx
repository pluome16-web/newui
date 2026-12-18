'use client';
import { openAuth } from '@/components/AuthModal';
import { RightOutlined } from '@/components/ui/icons';
import { GiftArt } from '@/components/lobby/GiftArt';
import type { GuestHeadline } from '@/lib/homePageSpec';

/**
 * 首屏 · 未登录(2026-09-21 NFGG,设计稿 `docs/prototypes/2026-09-21-nfgg-h5-首页.html` 的 `walletHtml` 第 3 版)。
 *
 * 读运营**真配**的充值类活动,把真数字抬上来;一条都没配时换成不许诺金额的话(判定在纯层 `guestHeadline`,
 * 有单测:兜底话术里不许有数字 / 金额 / 百分比)。客户端组件只因为两个按钮要唤起登录 / 注册弹窗。
 *
 * ── 为什么是「第 3 版」──────────────────────────────────────────────────────
 * 设计稿把未登录首屏画了三版,默认值就是第 3 版(`state.gv:'3'`),稿子里写明它做了四件事:
 *   ① 欢迎卡与返水说明**并成一张**,返水那句压成卡底一条横幅 —— 它是「注册的第二个理由」,不值一张独立的卡;
 *   ② 大数字用渐变字顶上去 —— 这一屏唯一要被记住的东西;
 *   ③ 右侧半出血一张礼盒插画(**无字**,字由页面排,不像 Banner 那样烤进图里);
 *   ④ 主按钮吃满、登录退成次级 —— 两颗等宽按钮等于没有主次,转化最忌这个。
 * 勘误(2026-09-22):首页那一批我照原型重画时漏了这一条,落地成了更早的简版卡,
 * 与 `:3000` 上今早那份实现对不上 —— PO 实机比对时发现。现已按设计稿补回。
 *
 * 兜底话术(`kind === 'plain'`)**没有大数字**,所以标题直接升为主角,不补一个没人发的数字。
 */
export function HomeGuestCard({ headline, rebateEnabled }: { headline: GuestHeadline; rebateEnabled: boolean }) {
  const hasBig = headline.kind === 'promo' && !!headline.big;
  return (
    <section className="nfgg-home-guest glass" aria-label="欢迎">
      <span className="nfgg-home-guest-art" aria-hidden><GiftArt /></span>
      <div className="nfgg-home-guest-copy">
        {hasBig ? (
          <>
            <div className="nfgg-home-guest-eyebrow">{headline.title}<span>新玩家</span></div>
            <strong className="nfgg-home-guest-number">{headline.big}</strong>
          </>
        ) : (
          <div className="nfgg-home-guest-plain">{headline.title}</div>
        )}
        {headline.sub && <p>{headline.sub}</p>}
      </div>
      <div className="nfgg-home-guest-cta">
        <button type="button" className="nfgg-home-guest-primary" onClick={() => openAuth('register')}>
          立即注册 <RightOutlined />
        </button>
        <button type="button" className="nfgg-home-guest-login" onClick={() => openAuth('login')}>已有账号</button>
      </div>
      {/* 返水横幅**只在租户开着返水时**出现,措辞也不许诺到账方式(返水是领取制,不是自动到账)——
          关着返水的站点摆这一条,就是在承诺一件这里没有的事。 */}
      {rebateEnabled && (
        <button type="button" className="nfgg-home-guest-strip" onClick={() => openAuth('register')}>
          <i><span>◉</span></i>
          <span>有效投注<b>按比例返现</b> · 注册就开始算</span>
          <em>去注册 <RightOutlined /></em>
        </button>
      )}
    </section>
  );
}
