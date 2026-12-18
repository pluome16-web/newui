'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { openAuth } from '@/components/AuthModal';
import { lotteryPlayerPhase, openInMs, hms, drawDateLabel, type PhaseCurrentDraw, type PhaseNextDraw, type LotteryPlayerPhase } from '@/lib/lotteryPlayerPhase';
import { colorOf, zodiacOf, ZODIAC_LABEL, type Color } from '@/lib/lotteryRules';

// 电脑端首页的六合彩两处(PRD 2026-09-23-pc-nfgg-desktop §3.2-1,原型 NFGG-PC-首页 `.lot` 速递条 + Hero 左上浮卡):
// 数据来自**现有**玩家接口 `/api/lottery/draws`(由 `PcHome` 在电脑端挂载后按需取;首页读侧 `loadHomePage` 一行不改)。
// 那个接口要求登录 —— 游客看到的是「登录后查看」,**不编任何期号 / 号码 / 倒计时**。
// 阶段判定与六合彩页、手机开奖卡同一个纯层 `lotteryPlayerPhase`;号码的波色 / 生肖用判定引擎自己的 `colorOf` / `zodiacOf`。
//
// ── 时钟 ─────────────────────────────────────────────────────────────────────
// 首渲染**不取** `Date.now()`(服务端与浏览器必然不同,水合整棵重画):初值 null,挂载后在 `useEffect` 里换真钟。
// 数据本来就是挂载后才取到的,所以首渲染时这里什么数字都没有,与服务端完全一致。

export const LOTTERY_HREF = '/lottery/hk6';

export interface PcLotteryLast { issue: string; normals: number[]; special: number | null; drawDate: string; zodiacYear: string }
export type PcLotteryFeed =
  | { state: 'guest' }
  | { state: 'loading' }
  | { state: 'off' }
  | { state: 'fail' }
  | { state: 'ok'; currentDraw: PhaseCurrentDraw | null; nextDraw: PhaseNextDraw | null; pendingIssue: string | null; last: PcLotteryLast | null };

/** 挂载后才走的秒表。首渲染恒为 null(水合安全)。 */
export function usePcClock(): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

const WAVE: Record<Color, 'r' | 'b' | 'g'> = { RED: 'r', BLUE: 'b', GREEN: 'g' };
const pad = (n: number) => String(n).padStart(2, '0');

function Ball({ n, year }: { n: number; year: string }) {
  return (
    <span className="pc-bc">
      <i className="pc-ball" data-w={WAVE[colorOf(n)]}>{pad(n)}</i>
      <small>{ZODIAC_LABEL[zodiacOf(n, year)]}</small>
    </span>
  );
}

const PHASE_LABEL: Record<LotteryPlayerPhase['kind'], string> = { open: '在售中', closed: '已封盘 · 待开奖', upcoming: '未开盘', idle: '暂未开售' };

function phaseOf(feed: Extract<PcLotteryFeed, { state: 'ok' }>, now: number | null): LotteryPlayerPhase | null {
  return now == null ? null : lotteryPlayerPhase({ currentDraw: feed.currentDraw, nextDraw: feed.nextDraw }, now);
}

/** 原型 `.lot`:左(图标 + 彩种 + 期号·阶段)· 倒计时 · 上期号码 · 立即投注。 */
export function PcLotteryStrip({ feed }: { feed: PcLotteryFeed }) {
  const now = usePcClock();
  const head = (sub: string) => (
    <div className="pc-l"><span className="pc-ic">🎯</span><span><b>香港六合彩</b><small>{sub}</small></span></div>
  );

  if (feed.state !== 'ok') {
    const sub = feed.state === 'guest' ? '登录后查看期号与开奖' : feed.state === 'loading' ? '开奖数据加载中…' : feed.state === 'off' ? '本站暂未开放' : '开奖数据暂时取不到';
    return (
      <div className="pc-lot pc-reveal">
        {head(sub)}
        <div className="pc-cd"><span className="pc-soon">{feed.state === 'guest' ? '登录后查看' : feed.state === 'off' ? '正在接入' : '—'}</span></div>
        <div className="pc-m"><small>{feed.state === 'guest' ? '登录后查看最新开奖号码' : feed.state === 'off' ? '六合彩正在接入' : '稍后刷新再看'}</small></div>
        <div className="pc-rr">
          {feed.state === 'guest'
            ? <button type="button" className="pc-btn pc-btn-pri pc-btn-sm pc-magnet" onClick={() => openAuth('login')}>登录 / 注册</button>
            : feed.state === 'fail' ? <Link className="pc-btn pc-btn-ghost pc-btn-sm" href={LOTTERY_HREF}>去六合彩</Link> : null}
        </div>
      </div>
    );
  }

  const phase = phaseOf(feed, now);
  const issue = phase?.kind === 'upcoming' ? phase.next.issue : phase?.kind === 'open' || phase?.kind === 'closed' ? phase.current.issue : null;
  const left = phase?.kind === 'open' ? phase.closeInMs : phase?.kind === 'upcoming' ? openInMs(phase.next, now ?? 0) : null;
  const cap = phase?.kind === 'open' ? '距本期封盘' : phase?.kind === 'upcoming' ? '距下一期开盘' : phase?.kind === 'closed' ? '等待开奖结果' : '下一期还没排';
  const last = feed.last;

  return (
    <div className="pc-lot pc-reveal">
      {head(phase ? `${issue ? `第 ${issue} 期 · ` : ''}${PHASE_LABEL[phase.kind]}` : '…')}
      <div className="pc-cd">{left != null ? <b>{hms(left)}</b> : null}<small>{phase ? cap : ''}</small></div>
      <div className="pc-m">
        {feed.pendingIssue ? (
          <span className="pc-lb">上期<b>第 {feed.pendingIssue} 期 · 开奖中</b></span>
        ) : last ? (
          <>
            <span className="pc-lb">上期 {drawDateLabel(last.drawDate)}<b>第 {last.issue} 期</b></span>
            <span className="pc-balls">
              {last.normals.map((n) => <Ball key={n} n={n} year={last.zodiacYear} />)}
              {last.special != null && <><span className="pc-plus">+</span><Ball n={last.special} year={last.zodiacYear} /></>}
            </span>
          </>
        ) : <small>暂无开奖记录</small>}
      </div>
      <div className="pc-rr">
        <Link className="pc-btn pc-btn-pri pc-btn-sm pc-magnet" href={LOTTERY_HREF}>{phase?.kind === 'open' ? '🎫 立即投注' : '去六合彩'}</Link>
      </div>
    </div>
  );
}

/** Hero 左上浮卡(原型 `.fl-a` 的位置与样式):只有在售 / 等开盘且倒计时有值时才出现 —— 没有真数字就不出这张卡。 */
export function PcHeroLotteryCard({ feed }: { feed: PcLotteryFeed }) {
  const now = usePcClock();
  if (feed.state !== 'ok') return null;
  const phase = phaseOf(feed, now);
  if (!phase) return null;
  const left = phase.kind === 'open' ? phase.closeInMs : phase.kind === 'upcoming' ? openInMs(phase.next, now ?? 0) : null;
  if (left == null) return null;
  const issue = phase.kind === 'open' ? phase.current.issue : phase.kind === 'upcoming' ? phase.next.issue : '';
  return (
    <Link href={LOTTERY_HREF} className="pc-fl-card pc-fl-a" data-depth="26">
      <div className="pc-num">{hms(left)}</div>
      <small>六合彩 第 {issue} 期 · {phase.kind === 'open' ? '距封盘' : '距开盘'}</small>
      <div className="pc-bars" aria-hidden><i /><i /><i /><i /><i /><i /></div>
    </Link>
  );
}

/** 浮卡列表里那一行(原型 `.fl-b` 第一行「六合彩 第 N 期 在售」)。 */
export function lotteryRowOf(feed: PcLotteryFeed, now: number | null): { issue: string; label: string } | null {
  if (feed.state !== 'ok') return null;
  const phase = phaseOf(feed, now);
  if (!phase || phase.kind === 'idle') return null;
  const issue = phase.kind === 'upcoming' ? phase.next.issue : phase.current.issue;
  return { issue, label: phase.kind === 'open' ? '在售' : phase.kind === 'closed' ? '待开奖' : '未开盘' };
}
