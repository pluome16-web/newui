'use client';
// 《猜单双》营销小游戏(原 Vite 工程移植,PRD `2026-09-19-minigames-wheel-chohan` §3.4 / §3.5)。
// 黑金皮:席面只放盅和骰子;底栏是筹码 + 押单 / 押双(一点即开盅)。
// 结果全部来自服务端;余额在派彩落袋那一刻涨,同一刻派发 `wallet:changed`。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { useRouter } from 'next/navigation';
import { motion, AnimatePresence } from 'framer-motion';
import { notifyWalletChanged } from '@/components/minigames/api';
import { openWallet } from '@/components/WalletModals';
import { ArrowLeftOutlined, SafetyCertificateOutlined } from '@/components/ui/icons';
import { formatUsd } from '@/lib/money';
import * as sfx from './audio';
import {
  ASSET, BET_ORDER, FLIGHT_SKINS, HISTORY_SLOTS, SIDE_META,
  cents, chipFace, yuan,
  type ChohanRound,
} from './chohanView';
import { useChohanGame, type GameState, type LastResult } from './useChohanGame';
import { CupAndDice } from './CupAndDice';
import { MiniDice } from './Die';
import { MoneyFlight, noteCountFor } from './MoneyFlight';
import { FairnessModal } from './FairnessModal';
import { RulesModal } from './RulesModal';
import './ChoHan.css';

/** 左下为原稿,其余三角镜像 */
const CORNERS = ['tl', 'tr', 'bl', 'br'] as const;

interface Flight { id: number; from: bigint; to: bigint; total: number; arrived: number; active: boolean }

/** 押注区与历史栏的宽度跟着席面走(写进 `--ch-row-w`) */
function useBoardWidthSync(boardRef: RefObject<HTMLDivElement>) {
  useEffect(() => {
    const el = boardRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const frame = el.closest<HTMLElement>('.ch-frame');
    if (!frame) return undefined;
    const apply = () => frame.style.setProperty('--ch-row-w', `${Math.round(el.offsetWidth)}px`);
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, [boardRef]);
}

function Board({ game }: { game: GameState }) {
  const boardRef = useRef<HTMLDivElement>(null);
  useBoardWidthSync(boardRef);
  return (
    <div className="ch-board-stage">
      <div className="ch-board-wrap">
        <div className="ch-board" ref={boardRef}>
          <div className="ch-table">
            {CORNERS.map((pos) => (
              <img key={pos} className={`ch-corner ch-corner-${pos}`} src={ASSET.corner} alt="" draggable={false} />
            ))}
            <CupAndDice phase={game.phase} dice={game.dice} />
          </div>
        </div>
      </div>
    </div>
  );
}

function BoardState({ game, onRetry }: { game: GameState; onRetry: () => void }) {
  return (
    <div className="ch-board-stage">
      <div className="ch-board-wrap">
        <div className="ch-board">
          <div className="ch-table">
            {game.load === 'error' ? (
              <div className="ch-state" role="alert">
                <p>{game.loadError || '加载失败'}</p>
                <button type="button" className="ch-howto" onClick={onRetry}>重试</button>
              </div>
            ) : (
              <div className="ch-state" aria-busy="true">
                <p>加载中…</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function BetRow({ game, onPlay }: { game: GameState; onPlay: (side: 'even' | 'odd') => void }) {
  const { busy, bigWin, balance, stake, phase, lastResult, side, enabled } = game;
  const opened = lastResult && phase === 'idle' ? lastResult.parity : null;
  const broke = balance !== null && stake !== null && cents(balance) < cents(stake);
  const disabled = busy || !!bigWin || !enabled || stake === null;

  return (
    <div className="ch-bets" role="group" aria-label="押注开盅" aria-busy={busy}>
      {BET_ORDER.map((item) => (
        <button
          key={item.id}
          type="button"
          className={`ch-bet ch-bet-${item.id} ${side === item.id && busy ? 'is-on' : ''} ${opened === item.id ? 'is-open' : ''}`}
          disabled={disabled && !(broke && enabled && !busy)}
          onClick={() => {
            sfx.click();
            if (broke) {
              openWallet('deposit');
              return;
            }
            if (!disabled) onPlay(item.id);
          }}
          aria-label={broke ? '余额不足,点击充值' : `押${item.zh}并开盅 ${formatUsd(stake ?? '0')}`}
        >
          <span className="ch-bet-face">{item.zh}</span>
          <span className="ch-bet-copy">
            <b>押{item.zh}</b>
            <em>{!enabled ? '暂未开放' : broke ? '余额不足' : formatUsd(stake ?? '0')}</em>
          </span>
        </button>
      ))}
    </div>
  );
}

function HistoryRow({ rounds }: { rounds: ChohanRound[] }) {
  const slots = Array.from({ length: HISTORY_SLOTS }, (_, i) => rounds[i] ?? null);
  return (
    <section className="ch-history">
      <div className="ch-history-head">
        <span className="ch-diamond" aria-hidden="true" />
        <h2>开盅记录</h2>
        <span className="ch-diamond" aria-hidden="true" />
      </div>
      <div className="ch-history-row">
        {slots.map((item, i) => (
          <div key={item?.id ?? `empty-${i}`} className={item ? 'ch-hist is-filled' : 'ch-hist'}>
            {item ? (
              <>
                <MiniDice d1={item.result.dice[0]} d2={item.result.dice[1]} />
                {/* 12px 下「单 $19.50」放不进这一格会被截成省略号;格里只写中没中,金额进悬停与读屏(结果浮层里也有) */}
                <span className="ch-hist-label" title={item.result.win ? `猜中 ${formatUsd(item.payoutAmount)}` : '未中'}>
                  {SIDE_META[item.result.parity].zh} · {item.result.win ? '中' : '未中'}
                  {item.result.win ? <span className="sr-only">,猜中 {formatUsd(item.payoutAmount)}</span> : null}
                </span>
              </>
            ) : (
              <>
                <span className="ch-hist-glyph"><img src={ASSET.gift} alt="" draggable={false} /></span>
                <span className="ch-hist-label">待开盅</span>
              </>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

function ChipRow({ game, onSelect }: { game: GameState; onSelect: (s: string) => void }) {
  const stakes = game.config?.stakes ?? [];
  return (
    <div className="ch-chips" role="group" aria-label="筹码">
      {stakes.map((n) => (
        <button
          key={n}
          type="button"
          className={`ch-chip ${game.stake === n ? 'is-on' : ''}`}
          disabled={game.busy}
          onClick={() => onSelect(n)}
          aria-pressed={game.stake === n}
          aria-label={`筹码 ${formatUsd(n)}`}
        >
          <img src={ASSET.chip} alt="" draggable={false} />
          <span className="ch-chip-val">{chipFace(n)}</span>
        </button>
      ))}
    </div>
  );
}

function BalancePlate({ balance, flight, plateRef }: { balance: string | null; flight: Flight; plateRef: RefObject<HTMLDivElement> }) {
  // 飞行中按落袋张数把余额从「派彩前」推到「派彩后」(整数分),其余时候显示真值
  const shown = flight.active
    ? yuan(flight.from + ((flight.to - flight.from) * BigInt(Math.min(flight.arrived, flight.total))) / BigInt(flight.total))
    : balance;
  return (
    <div className={`ch-wallet ${flight.active ? 'is-hot' : ''}`} ref={plateRef}>
      <span className="ch-wallet-k">余额</span>
      <span className="ch-wallet-v" key={flight.active ? flight.arrived : 'idle'}>
        {shown === null ? '—' : formatUsd(shown)}
      </span>
    </div>
  );
}

function ResultToast({ result, hidden, onDismiss }: { result: LastResult | null; hidden: boolean; onDismiss: () => void }) {
  const show = !!result && !hidden;
  return (
    <AnimatePresence>
      {show && result && (
        <motion.button
          key={result.roundId}
          type="button"
          className={`ch-toast ${result.win ? 'ch-toast-cash' : 'ch-toast-miss'}`}
          initial={{ opacity: 0, y: 16, scale: 0.92, x: '-50%' }}
          animate={{ opacity: 1, y: 0, scale: 1, x: '-50%' }}
          exit={{ opacity: 0, y: 8, x: '-50%' }}
          onClick={onDismiss}
        >
          <MiniDice d1={result.dice[0]} d2={result.dice[1]} />
          <span className="ch-toast-label">{result.label}</span>
          <span className="ch-toast-tap">
            {result.dice[0]} + {result.dice[1]} = {result.sum} · 点击关闭
          </span>
        </motion.button>
      )}
    </AnimatePresence>
  );
}

function NoticeToast({ notice, onDismiss }: { notice: string; onDismiss: () => void }) {
  return (
    <AnimatePresence>
      {notice && (
        <motion.button
          key={notice}
          type="button"
          role="alert"
          className="ch-toast ch-toast-notice"
          initial={{ opacity: 0, y: 16, scale: 0.92, x: '-50%' }}
          animate={{ opacity: 1, y: 0, scale: 1, x: '-50%' }}
          exit={{ opacity: 0, y: 8, x: '-50%' }}
          onClick={onDismiss}
        >
          <span className="ch-toast-label">{notice}</span>
          <span className="ch-toast-tap">点击关闭</span>
        </motion.button>
      )}
    </AnimatePresence>
  );
}

function BigWinRain() {
  const count = typeof window !== 'undefined' && window.innerWidth <= 480 ? 16 : 30;
  const items = useMemo(
    () => Array.from({ length: count }, (_, i) => ({
      src: FLIGHT_SKINS[i % FLIGHT_SKINS.length],
      left: Math.random() * 96,
      size: 28 + Math.random() * 36,
      dur: (2.6 + Math.random() * 2.6).toFixed(2),
      delay: (-Math.random() * 5.2).toFixed(2),
    })),
    [count],
  );
  return (
    <div className="ch-bigwin-rain" aria-hidden="true">
      {items.map((it, i) => (
        <img
          key={i}
          className="ch-bigwin-rain-item"
          src={it.src}
          alt=""
          draggable={false}
          style={{ left: `${it.left}%`, width: it.size, animationDuration: `${it.dur}s`, animationDelay: `${it.delay}s` }}
        />
      ))}
    </div>
  );
}

function BigWinBanner({ bigWin, onDismiss }: { bigWin: GameState['bigWin']; onDismiss: () => void }) {
  return (
    <AnimatePresence>
      {bigWin && (
        <motion.div
          key={bigWin.label + bigWin.amount}
          className="ch-bigwin"
          role="dialog"
          aria-label="猜中了"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.42 }}
          onClick={onDismiss}
        >
          <span className="ch-bigwin-rays" aria-hidden="true" />
          <span className="ch-bigwin-rays is-back" aria-hidden="true" />
          <span className="ch-bigwin-halo" aria-hidden="true" />
          <span className="ch-bigwin-burst" aria-hidden="true" />
          <BigWinRain />
          <motion.div
            className="ch-bigwin-card"
            initial={{ scale: 0.35, y: 54, rotate: -3 }}
            animate={{ scale: 1, y: 0, rotate: 0 }}
            transition={{ type: 'spring', stiffness: 120, damping: 15, mass: 1.1 }}
          >
            <img className="ch-bigwin-dragon" src={ASSET.wings} alt="" draggable={false} />
            <div className="ch-bigwin-crest">
              <img src={ASSET.sparkles} alt="" draggable={false} /> 猜中了 <img src={ASSET.sparkles} alt="" draggable={false} />
            </div>
            <div className="ch-bigwin-amt">{formatUsd(bigWin.amount)}</div>
            <div className="ch-bigwin-sub">{bigWin.label}</div>
            <div className="ch-bigwin-tap">点击继续</div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export default function ChoHan() {
  const router = useRouter();
  const rootRef = useRef<HTMLDivElement>(null);
  const plateRef = useRef<HTMLDivElement>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [fairOpen, setFairOpen] = useState(false);
  const [muted, setMuted] = useState(() => sfx.isMuted());
  const [flight, setFlight] = useState<Flight>({ id: 0, from: 0n, to: 0n, total: 1, arrived: 0, active: false });
  const flightActive = useRef(false);
  flightActive.current = flight.active;

  // 揭盅那一刻:猜中就起飞(余额随钞票落袋上涨,落完再通知全站);没中就在此刻通知(扣款已在下注时落)
  const onRevealed = useCallback((r: LastResult) => {
    const payout = cents(r.payout);
    if (r.win && payout > 0n) {
      const to = cents(r.balanceAfter);
      setFlight((f) => ({ id: f.id + 1, from: to - payout, to, total: Math.max(1, noteCountFor(payout)), arrived: 0, active: true }));
    } else {
      notifyWalletChanged();
    }
  }, []);

  const { state: game, load, refresh, selectStake, play, dismissResult, dismissBig, clearNotice } = useChohanGame(onRevealed);

  useEffect(() => {
    const onChanged = () => refresh();
    window.addEventListener('wallet:changed', onChanged);
    return () => window.removeEventListener('wallet:changed', onChanged);
  }, [refresh]);

  // 离场时若钞票还在飞,余额已经落定,补发一次通知,别让别处的余额停在旧值
  useEffect(() => () => {
    if (flightActive.current) notifyWalletChanged();
  }, []);

  useEffect(() => {
    if (!game.notice) return undefined;
    const t = setTimeout(clearNotice, 3200);
    return () => clearTimeout(t);
  }, [game.notice, clearNotice]);

  useEffect(() => {
    if (!game.lastResult) return undefined;
    const t = setTimeout(dismissResult, 2800);
    return () => clearTimeout(t);
  }, [game.lastResult, dismissResult]);

  const getOrigin = useCallback(() => rootRef.current?.querySelector('[data-ch-arena]')?.getBoundingClientRect() ?? null, []);
  const getTarget = useCallback(() => plateRef.current?.getBoundingClientRect() ?? null, []);
  const onArrive = useCallback((i: number) => setFlight((f) => ({ ...f, arrived: Math.max(f.arrived, i + 1) })), []);
  const onFlightDone = useCallback(() => {
    setFlight((f) => ({ ...f, arrived: f.total, active: false }));
    notifyWalletChanged();
  }, []);

  const goBack = () => {
    sfx.click();
    if (window.history.length > 1) router.back();
    else router.push('/promotions');
  };

  const toggleMute = () => {
    const nowMuted = sfx.toggleMuted();
    setMuted(nowMuted);
    if (!nowMuted) sfx.unlock();
    sfx.click();
  };

  const closeRules = useCallback(() => setRulesOpen(false), []);
  const closeFair = useCallback(() => setFairOpen(false), []);
  const reloadSilently = useCallback(() => load(true), [load]);
  const ready = game.load === 'ready';

  return (
    <div className="ch-root" ref={rootRef} onPointerDown={() => sfx.unlock()}>
      <div className="ch-shell">
        <div className="ch-rays" aria-hidden="true" />
        <div className="ch-vignette" aria-hidden="true" />
        <div className="ch-frame">
          <header className="ch-header">
            <button type="button" className="ch-back" onClick={goBack} aria-label="返回">
              <ArrowLeftOutlined />
            </button>
            <BalancePlate balance={game.balance} flight={flight} plateRef={plateRef} />
            <button
              type="button"
              className="ch-howto ch-topup"
              onClick={() => {
                sfx.click();
                openWallet('deposit');
              }}
            >
              充值
            </button>
            <div className="ch-header-actions">
              <button
                type="button"
                className={`ch-icon-btn ${muted ? 'is-muted' : ''}`}
                onClick={toggleMute}
                aria-label={muted ? '开启声音' : '静音'}
                aria-pressed={muted}
              >
                <img src={muted ? ASSET.volumeOff : ASSET.volumeOn} alt="" draggable={false} />
              </button>
              {/* 公平性 / 玩法做成图标按钮:顶栏六样挤一行,写字的话余额一长(如 $1,009,846.94)就把这一组挤到第二行 */}
              <button
                type="button"
                className="ch-circle-btn"
                aria-label="公平性"
                title="公平性"
                onClick={() => {
                  sfx.click();
                  setFairOpen(true);
                }}
              >
                <SafetyCertificateOutlined />
              </button>
              <button
                type="button"
                className="ch-circle-btn"
                aria-label="玩法"
                title="玩法"
                onClick={() => {
                  sfx.click();
                  setRulesOpen(true);
                }}
              >
                <img className="ch-circle-img" src={ASSET.howto} alt="" draggable={false} />
              </button>
            </div>
          </header>

          {ready ? (
            <>
              <Board game={game} />
              <HistoryRow rounds={game.rounds} />
              <ChipRow game={game} onSelect={selectStake} />
              <BetRow game={game} onPlay={(side) => void play(side)} />
              <p className="ch-tip">
                {game.enabled ? '提示:先选筹码,再点押单或押双,自动开盅。' : '该小游戏暂未开放,开盅记录与公平性验证仍可查看。'}
              </p>
            </>
          ) : (
            <BoardState game={game} onRetry={() => void load()} />
          )}

          <ResultToast result={game.lastResult} hidden={!!game.bigWin} onDismiss={dismissResult} />
          <NoticeToast notice={game.notice} onDismiss={clearNotice} />
          <BigWinBanner bigWin={game.bigWin} onDismiss={dismissBig} />
          <MoneyFlight
            flightId={flight.id}
            payoutCents={flight.to - flight.from}
            getOrigin={getOrigin}
            getTarget={getTarget}
            onArrive={onArrive}
            onDone={onFlightDone}
          />
        </div>
      </div>

      <RulesModal open={rulesOpen} onClose={closeRules} config={game.config} />
      <FairnessModal
        open={fairOpen}
        onClose={closeFair}
        seed={game.seed}
        rounds={game.rounds}
        onRotated={reloadSilently}
      />
    </div>
  );
}
