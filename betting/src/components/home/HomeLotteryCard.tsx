'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { GiftOutlined, RightOutlined, BallIcon } from '@/components/ui/icons';
import { lotteryPlayerPhase, openInMs, hms } from '@/lib/lotteryPlayerPhase';
import { colorOf, type Color } from '@/lib/lotteryRules';
import type { HomeAccount, HomeCell, HomeClaim, HomeLottery } from '@/lib/homePageSpec';
import { HOME_CELL_ICON } from './HomeBalanceCard';

// 演示「开奖版」首页(PRD `docs/prd/2026-09-23-mobile-demo-panel.md` §11,原型「登录 2 · 开奖」):
// 余额压成一条窄条 + 六合彩开奖卡。**只在演示账号点了「演示 2」时由首页渲染**(判定单源 `demoHomeVariant`),
// 正常玩家首页没有这张卡(2026-09-20 `asia-home` 那条决定照旧)。
//
// ── 与六合彩页说同一个结论 ─────────────────────────────────────────────────
// 阶段用同一个纯层 `lotteryPlayerPhase`(在售中 / 已封盘 / 未开盘 / 暂未开售),取数用同样的 `currentDraw` / `nextScheduledDraw`。
// 首渲染**不许取浏览器的 `Date.now()`**(服务端与浏览器必然不同,水合会整棵重画):初值用服务端给的 `serverNowMs`,挂载后再换真钟。
// 形状取回自 2026-09-20 删掉的 `HomeLotteryCard`(`git show dabe8679^`),另按原型补回「上期号码」与卡底三格。
const LOTTERY_HREF = '/lottery/hk6';
const WAVE: Record<Color, string> = { RED: '红', BLUE: '蓝', GREEN: '绿' };
const pad = (n: number) => String(n).padStart(2, '0');

/** 余额窄条(原型 `.balbar`):余额是玩家最常看的一个数,开奖版里不整块拿掉,压成一条。 */
export function HomeBalanceBar({ account }: { account: HomeAccount }) {
  return (
    <Link href="/wallet/deposit" className="nfgg-balbar" aria-label={`可用余额 ${account.balance},去存款`}>
      <span className="k">可用余额</span>
      <span className="v">{account.balance}</span>
      {account.yesterdayRebate && <span className="reb">昨日 {account.yesterdayRebate}</span>}
      <span className="go">去存款<RightOutlined /></span>
    </Link>
  );
}

function Ball({ n }: { n: number }) {
  return <i className="nfgg-ball" data-w={WAVE[colorOf(n)]}>{pad(n)}</i>;
}

export function HomeLotteryCard({ lottery, cells, claim }: { lottery: HomeLottery; cells: HomeCell[]; claim: HomeClaim | null }) {
  const [now, setNow] = useState(lottery.serverNowMs);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const phase = lotteryPlayerPhase({ currentDraw: lottery.currentDraw, nextDraw: lottery.nextDraw }, now);
  const opensIn = phase.kind === 'upcoming' ? openInMs(phase.next, now) : null;
  const k = phase.kind === 'open' ? 'open' : phase.kind === 'closed' ? 'closed' : phase.kind === 'upcoming' ? 'upcoming' : 'idle';
  const PH = { open: '在售中', closed: '已封盘 · 待开奖', upcoming: '未开盘', idle: '暂未开售' } as const;
  const issue = phase.kind === 'upcoming' ? phase.next.issue : phase.kind === 'open' || phase.kind === 'closed' ? phase.current.issue : null;
  const cap = k === 'open' ? '距本期封盘' : k === 'upcoming' ? '距下一期开盘' : k === 'closed' ? '等待开奖结果' : '下一期还没排';
  const betLabel = k === 'open' ? '去投注' : k === 'closed' ? '已封盘' : k === 'upcoming' ? '未开盘' : '暂未开售';
  const left = phase.kind === 'open' ? phase.closeInMs : opensIn;
  const [hh, mm, ss] = left != null ? hms(left).split(':') : ['', '', ''];

  const checkin = cells.find((c) => c.id === 'checkin');
  const referral = cells.find((c) => c.id === 'referral');

  return (
    <section className="glass nfgg-lotto" aria-label="香港六合彩开奖">
      <div className="lh">
        <BallIcon /><b>六合彩</b>
        <span className="issue">{issue ? `第 ${issue} 期` : '暂无期数'}</span>
        <span className="ph" data-k={k}><i />{PH[k]}</span>
      </div>
      <div className="lmid">
        <div className="cd">
          <div className="cap">{cap}</div>
          {left != null
            ? <div className="t"><u>{hh}</u><s>:</s><u>{mm}</u><s>:</s><u>{ss}</u></div>
            : <div className="soon">{k === 'upcoming' ? '即将开盘' : k === 'closed' ? '开奖中…' : '敬请期待'}</div>}
        </div>
        <Link href={LOTTERY_HREF} className="bet" data-off={k !== 'open'}>{betLabel}</Link>
      </div>
      {k === 'open' && lottery.mine && (
        <Link href={LOTTERY_HREF} className="mine">
          <span>我有 <b>{lottery.mine.count}</b> 注待开奖</span><b>{lottery.mine.total}</b><span className="go">看注单 ›</span>
        </Link>
      )}
      <div className="last">
        <span className="lb">上期<b>{lottery.pendingIssue ? `第 ${lottery.pendingIssue} 期` : lottery.last ? `第 ${lottery.last.issue} 期` : '—'}</b></span>
        {lottery.pendingIssue
          ? <span className="none">开奖中,结果出来后显示在这里</span>
          : lottery.last
            ? <span className="balls">
                {lottery.last.normals.map((n) => <Ball key={n} n={n} />)}
                <span className="plus">+</span>
                {lottery.last.special != null ? <Ball n={lottery.last.special} /> : <span className="none">未开</span>}
              </span>
            : <span className="none">还没有开奖记录</span>}
      </div>
      <nav className="nfgg-lrow" aria-label="常用功能">
        {checkin?.href && (
          <Link href={checkin.href} className="nfgg-lcell" aria-label={`${checkin.label},${checkin.sub}`}>
            <span className="nfgg-lci" data-hot="true">{HOME_CELL_ICON.checkin}{checkin.badge && <i className="nfgg-wdot" aria-hidden />}</span><span>{checkin.label}</span>
          </Link>
        )}
        {referral?.href && (
          <Link href={referral.href} className="nfgg-lcell" aria-label={`${referral.label},${referral.sub}`}>
            <span className="nfgg-lci">{HOME_CELL_ICON.referral}</span><span>{referral.label}</span>
          </Link>
        )}
        {claim && (
          <Link href={claim.href} className="nfgg-lcell" data-money="true" aria-label={`${claim.label} ${claim.amount}`}>
            <span className="nfgg-lci"><GiftOutlined /></span><span>待领 <b>{claim.amount}</b></span>
          </Link>
        )}
      </nav>
    </section>
  );
}
