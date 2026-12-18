'use client';
import { useMemo } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { formatUsd } from '@/lib/money';
import { prizeRank, yuan } from './engine/wheelMath';
import type { PrizeRank } from './engine/audio';

// 游戏内的结果面板:单抽奖牌、连抽结算。它们是盘面的一部分(不是弹窗),在 .lw-root 内渲染。

export interface WinView { sector: number; prizeCents: string; rank: PrizeRank }

/**
 * 单抽奖牌。外面那层 .lw-winpop-layer 负责居中且不参与动画:framer-motion 会整个接管 transform,
 * 写在 CSS 里的 translate(-50%,-50%) 会被 y/scale 顶掉,牌子就歪到右下角去了。
 */
export function WinPop({ win, onClose }: { win: WinView | null; onClose: () => void }) {
  return (
    <AnimatePresence>
      {win ? (
        <div className="lw-winpop-layer">
          <motion.div
            className={`lw-winpop lw-winpop-${win.rank}`}
            initial={{ opacity: 0, y: 14, scale: 0.86 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.9 }}
            transition={{ type: 'spring', stiffness: 460, damping: 22 }}
            onClick={onClose}
            role="status"
          >
            <span className="lw-winpop-tag">恭喜获得</span>
            <strong className="lw-winpop-amount">{formatUsd(yuan(BigInt(win.prizeCents)))}</strong>
          </motion.div>
        </div>
      ) : null}
    </AnimatePresence>
  );
}

export interface SummaryView {
  tierName: string;
  times: number;
  stake: string;
  payout: string;
  draws: Array<{ sector: number; prizeCents: string }>;
}

/**
 * 连抽结算:先合并同类项、再按奖额从大到小列明细 —— 50 连抽铺 50 行的话,
 * 玩家真正想知道的「总共中了多少」要滚半天才看得到。
 * 点「收下」才让顶栏余额涨(由上层起飞派彩动画)。
 */
export function SummaryPanel({ summary, onClose }: { summary: SummaryView | null; onClose: () => void }) {
  const rows = useMemo(() => {
    if (!summary) return [];
    const map = new Map<number, { sector: number; prize: bigint; count: number }>();
    for (const d of summary.draws) {
      const cur = map.get(d.sector) ?? { sector: d.sector, prize: BigInt(d.prizeCents), count: 0 };
      cur.count += 1;
      map.set(d.sector, cur);
    }
    return [...map.values()].sort((a, b) => (b.prize > a.prize ? 1 : b.prize < a.prize ? -1 : 0));
  }, [summary]);

  return (
    <AnimatePresence>
      {summary ? (
        <motion.div
          className="lw-mask"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
        >
          <motion.div
            className="lw-sheet"
            initial={{ opacity: 0, y: 30, scale: 0.94 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20, scale: 0.96 }}
            transition={{ type: 'spring', stiffness: 380, damping: 28 }}
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-label="连抽结算"
          >
            <h3 className="lw-sheet-title">
              {summary.tierName} · {summary.times} 连抽
            </h3>

            <div className="lw-sheet-total">
              <span className="lw-sheet-total-tag">本次共获得</span>
              <strong className="lw-sheet-total-amount">{formatUsd(summary.payout)}</strong>
              <span className="lw-sheet-total-cost">本次扣款 {formatUsd(summary.stake)}</span>
            </div>

            <ul className="lw-sheet-list">
              {rows.map((r) => (
                <li className={`lw-sheet-row lw-rank-${prizeRank(r.sector)}`} key={r.sector}>
                  <span className="lw-sheet-coin" aria-hidden="true" />
                  <span className="lw-sheet-amount">{formatUsd(yuan(r.prize))}</span>
                  <span className="lw-sheet-count">×{r.count}</span>
                </li>
              ))}
            </ul>

            <button type="button" className="lw-cap lw-sheet-ok" onClick={onClose}>
              收下
            </button>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
