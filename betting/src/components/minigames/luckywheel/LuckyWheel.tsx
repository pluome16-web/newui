'use client';
import './LuckyWheel.css';
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AnimatePresence, MotionConfig, motion } from 'framer-motion';
import { formatUsd } from '@/lib/money';
import { openWallet } from '@/components/WalletModals';
import { ArrowLeftOutlined, ReloadOutlined } from '@/components/ui/icons';
import {
  MinigameApiError, fetchWheelState, notifyWalletChanged, playWheel,
  type MinigameState, type PlayResponse, type WheelConfigView, type WheelParamsView, type WheelResultView, type WheelTierView,
} from '@/components/minigames/api';
import Wheel from './Wheel';
import MoneyFlight from './MoneyFlight';
import { SummaryPanel, WinPop, type SummaryView, type WinView } from './Panels';
import { FairnessModal, HelpModal, OddsModal } from './InfoModals';
import { cents, pieceCountFor, prizeRank, yuan } from './engine/wheelMath';
import * as sfx from './engine/audio';

// 《幸运转盘》顶层组件(PRD 2026-09-19-minigames-wheel-chohan §3.4)。
// 结构自上而下:顶栏(返回 · 标题 · 余额 · 充值)→ 三档页签 → 转盘 → 抽数 → 底部信息。
// 规矩:**先拿结果,再播动画** —— 落点、奖额、扣款、派彩全部来自服务端,前端只把盘转到那一格。
// 余额时序照原设计:下注时先扣(显示「已扣未派」的中间值);单抽在转盘停下、派彩飞行落袋时涨,
// 连抽在结算面板点「收下」后涨;涨完那一刻才派发 wallet:changed。

type WheelState = MinigameState<WheelConfigView, WheelParamsView, WheelResultView>;
type TierId = WheelTierView['id'];

interface Pending { res: PlayResponse<WheelResultView>; tier: WheelTierView; times: number }
interface Payout { id: number; amountCents: bigint; from: 'hub' | 'sheet' }
interface Summary extends SummaryView { finalCents: bigint; payoutCents: bigint }

interface State {
  phase: 'loading' | 'error' | 'ready';
  loadError: string;
  data: WheelState | null;
  balanceCents: bigint;
  tierId: TierId;
  times: number;
  /** 每开一局 +1:开局前发出、开局后才回来的余额查询作废,免得旧余额盖掉新的。 */
  epoch: number;
  requesting: boolean;
  spinning: boolean;
  spinToken: number;
  targetIndex: number;
  jitterSeed: number;
  pending: Pending | null;
  lastWin: WinView | null;
  summary: Summary | null;
  payout: Payout | null;
  flying: boolean;
  banner: string;
}

type Action =
  | { type: 'loading' }
  | { type: 'loaded'; data: WheelState; epoch: number }
  | { type: 'loadFailed'; msg: string }
  | { type: 'tier'; id: TierId }
  | { type: 'times'; n: number }
  | { type: 'request' }
  | { type: 'requestFailed'; msg: string }
  | { type: 'spin'; res: PlayResponse<WheelResultView>; tier: WheelTierView; times: number }
  | { type: 'settle' }
  | { type: 'collect' }
  | { type: 'flightDone' }
  | { type: 'dismissWin' }
  | { type: 'banner'; msg: string };

const initial: State = {
  phase: 'loading', loadError: '', data: null, balanceCents: 0n, tierId: 'silver', times: 1, epoch: 0,
  requesting: false, spinning: false, spinToken: 0, targetIndex: -1, jitterSeed: 0,
  pending: null, lastWin: null, summary: null, payout: null, flying: false, banner: '',
};

function roundBusy(s: State) {
  return s.requesting || s.spinning || !!s.pending || !!s.summary || s.flying;
}

function reducer(s: State, a: Action): State {
  switch (a.type) {
    case 'loading':
      return { ...s, phase: 'loading', loadError: '' };
    case 'loaded': {
      const tiers = a.data.config.tiers;
      const tierId = tiers.some((t) => t.id === s.tierId) ? s.tierId : (tiers[0]?.id ?? s.tierId);
      const times = a.data.config.times.includes(s.times) ? s.times : (a.data.config.times[0] ?? 1);
      // 一局还没演完(或查询发出后又开了一局)时不动余额:否则动画还没落袋,顶栏数字就先跳到了最终值
      const keep = roundBusy(s) || a.epoch !== s.epoch;
      return {
        ...s, phase: 'ready', loadError: '', data: a.data, tierId, times,
        balanceCents: keep && s.data ? s.balanceCents : cents(a.data.balance),
      };
    }
    case 'loadFailed':
      return s.data ? s : { ...s, phase: 'error', loadError: a.msg };
    case 'tier':
      return s.requesting || s.spinning ? s : { ...s, tierId: a.id, banner: '', lastWin: null };
    case 'times':
      return s.requesting || s.spinning ? s : { ...s, times: a.n, banner: '' };
    case 'request':
      return { ...s, requesting: true, epoch: s.epoch + 1, banner: '', lastWin: null };
    case 'requestFailed':
      return { ...s, requesting: false, banner: a.msg };
    case 'spin': {
      const draws = a.res.result.draws;
      const last = draws[draws.length - 1];
      return {
        ...s,
        requesting: false,
        spinning: true,
        // 扣款立刻落:显示「已扣未派」的中间值;派彩等动画停下再兑现
        balanceCents: cents(a.res.balanceAfter) - cents(a.res.payout),
        pending: { res: a.res, tier: a.tier, times: a.times },
        targetIndex: last ? last.sector : 0,
        jitterSeed: a.res.nonce,
        spinToken: s.spinToken + 1,
      };
    }
    case 'settle': {
      const p = s.pending;
      if (!p) return { ...s, spinning: false };
      const draws = p.res.result.draws;
      if (p.times > 1) {
        // 连抽的钱不在这里进账:面板盖住整屏,这时偷偷改掉顶栏数字,玩家点「收下」之后就没有可涨的了
        return {
          ...s, spinning: false, pending: null, lastWin: null,
          summary: {
            tierName: p.tier.name, times: p.times, stake: p.res.stake, payout: p.res.payout, draws,
            finalCents: cents(p.res.balanceAfter), payoutCents: cents(p.res.payout),
          },
        };
      }
      const last = draws[draws.length - 1];
      return {
        ...s, spinning: false, pending: null, summary: null,
        balanceCents: cents(p.res.balanceAfter),
        lastWin: last ? { sector: last.sector, prizeCents: last.prizeCents, rank: prizeRank(last.sector) } : null,
        payout: { id: (s.payout?.id ?? 0) + 1, amountCents: cents(p.res.payout), from: 'hub' },
        flying: true,
      };
    }
    case 'collect': {
      const sum = s.summary;
      if (!sum) return s;
      return {
        ...s, summary: null, balanceCents: sum.finalCents,
        payout: { id: (s.payout?.id ?? 0) + 1, amountCents: sum.payoutCents, from: 'sheet' },
        flying: true,
      };
    }
    case 'flightDone':
      return { ...s, flying: false };
    case 'dismissWin':
      return { ...s, lastWin: null };
    case 'banner':
      return { ...s, banner: a.msg };
    default:
      return s;
  }
}

type FlightEvt =
  | { phase: 'start'; from: bigint; to: bigint; total: number }
  | { phase: 'tick'; i: number }
  | { phase: 'end' };

interface FlightBus {
  walletEl: HTMLDivElement | null;
  listeners: Set<(e: FlightEvt) => void>;
  emit: (e: FlightEvt) => void;
}

function makeBus(): FlightBus {
  const listeners = new Set<(e: FlightEvt) => void>();
  return { walletEl: null, listeners, emit: (e) => listeners.forEach((f) => f(e)) };
}

/**
 * 顶栏余额。平时显示真实余额;派彩飞行期间改由落袋事件驱动 —— 每落一片往上滚一段并弹一下,
 * 飞完落到最终值。数字自己跑定时器也能「涨」,但那样声音、画面、数字会各跑各的。
 */
function WalletPlate({ balanceCents, bus, onRefresh, refreshDisabled }: {
  balanceCents: bigint; bus: FlightBus; onRefresh: () => void; refreshDisabled: boolean;
}) {
  const [anim, setAnim] = useState<{ from: bigint; to: bigint; total: number; landed: number } | null>(null);
  const [pop, setPop] = useState(0);

  useEffect(() => {
    const on = (e: FlightEvt) => {
      if (e.phase === 'start') setAnim({ from: e.from, to: e.to, total: Math.max(1, e.total), landed: 0 });
      else if (e.phase === 'tick') {
        setAnim((a) => (a ? { ...a, landed: Math.min(a.total, e.i + 1) } : a));
        setPop((v) => v + 1);
      } else setAnim(null);
    };
    bus.listeners.add(on);
    return () => { bus.listeners.delete(on); };
  }, [bus]);

  const shown = anim ? anim.from + ((anim.to - anim.from) * BigInt(anim.landed)) / BigInt(anim.total) : balanceCents;

  return (
    <div className={`lw-wallet ${anim ? 'is-hot' : ''}`} ref={(el) => { bus.walletEl = el; }}>
      <span className="lw-coin-ico" aria-hidden="true" />
      {/* key 变化用来重放弹跳动画 —— 每一片落袋弹一次 */}
      <b className="lw-wallet-num" key={pop}>{formatUsd(yuan(shown))}</b>
      <button type="button" className="lw-refresh" onClick={onRefresh} disabled={refreshDisabled} aria-label="刷新余额">
        <ReloadOutlined aria-hidden="true" />
      </button>
      <span className="lw-wallet-ring" aria-hidden="true" />
    </div>
  );
}

function errMsg(e: unknown, fallback: string) {
  return e instanceof MinigameApiError ? e.message : fallback;
}

export default function LuckyWheel() {
  const router = useRouter();
  const [s, dispatch] = useReducer(reducer, initial);
  const stateRef = useRef(s);
  stateRef.current = s;
  const [bus] = useState(makeBus);
  const rootRef = useRef<HTMLDivElement>(null);
  const sheetRect = useRef<DOMRect | null>(null);
  const selfNotify = useRef(false);
  const [muted, setMuted] = useState(() => sfx.isMuted());
  const [help, setHelp] = useState(false);
  const [odds, setOdds] = useState(false);
  const [fair, setFair] = useState(false);

  const reload = useCallback(async () => {
    const epoch = stateRef.current.epoch;
    try {
      const data = await fetchWheelState();
      dispatch({ type: 'loaded', data, epoch });
    } catch (e) {
      dispatch({ type: 'loadFailed', msg: errMsg(e, '加载失败,请稍后重试') });
    }
  }, []);

  useEffect(() => {
    void reload();
    return () => sfx.stopAll();
  }, [reload]);

  // 充值成功等外部改余额的动作会派发 wallet:changed;自己派发的那一次不重取
  useEffect(() => {
    const on = () => {
      if (selfNotify.current) return;
      void reload();
    };
    window.addEventListener('wallet:changed', on);
    return () => window.removeEventListener('wallet:changed', on);
  }, [reload]);

  // 提示条自己退场,不占一个需要玩家点掉的位置
  useEffect(() => {
    if (!s.banner) return undefined;
    const t = window.setTimeout(() => dispatch({ type: 'banner', msg: '' }), 2600);
    return () => window.clearTimeout(t);
  }, [s.banner]);

  // 单抽奖牌停留 2.4 秒后淡出,别挡住下一次抽奖
  useEffect(() => {
    if (!s.lastWin) return undefined;
    const t = window.setTimeout(() => dispatch({ type: 'dismissWin' }), 2400);
    return () => window.clearTimeout(t);
  }, [s.lastWin]);

  // 派彩起飞:layout effect 保证顶栏在同一帧里切到「从扣后余额往上涨」,不会先闪一下最终值
  useLayoutEffect(() => {
    const p = s.payout;
    if (!p || p.amountCents <= 0n) return;
    bus.emit({ phase: 'start', from: s.balanceCents - p.amountCents, to: s.balanceCents, total: pieceCountFor(p.amountCents) });
  }, [s.payout?.id]);

  const config = s.data?.config ?? null;
  const tiers = config?.tiers ?? [];
  const tier = tiers.find((t) => t.id === s.tierId) ?? tiers[0] ?? null;
  const title = s.data?.game.name ?? '幸运转盘';
  const enabled = s.data?.enabled ?? false;
  const costCents = tier ? cents(tier.cost) : 0n;
  const needCents = costCents * BigInt(s.times);
  const affordable = costCents > 0n ? (s.balanceCents / costCents).toString() : '0';
  const canSpin = s.phase === 'ready' && enabled && !s.requesting && !s.spinning && !s.summary && !!tier;

  const spin = useCallback(async () => {
    const cur = stateRef.current;
    const t = cur.data?.config.tiers.find((x) => x.id === cur.tierId);
    if (!t || cur.requesting || cur.spinning || cur.summary) return;
    const need = cents(t.cost) * BigInt(cur.times);
    if (cur.balanceCents < need) {
      dispatch({ type: 'banner', msg: `余额不足,本次需要 ${formatUsd(yuan(need))}` });
      return;
    }
    sfx.unlock();
    const times = cur.times;
    dispatch({ type: 'request' });
    try {
      const res = await playWheel(t.id, times);
      dispatch({ type: 'spin', res, tier: t, times });
    } catch (e) {
      dispatch({ type: 'requestFailed', msg: errMsg(e, '抽奖失败,请稍后重试') });
    }
  }, []);

  const onSettled = useCallback(() => {
    const p = stateRef.current.pending;
    if (p) {
      if (p.times > 1) sfx.settle();
      else {
        const draws = p.res.result.draws;
        sfx.win(prizeRank(draws[draws.length - 1]?.sector ?? 0));
      }
    }
    dispatch({ type: 'settle' });
  }, []);

  // 结算面板「收下」之后面板就没了,飞行起点得在它消失之前量好
  const collect = useCallback(() => {
    sheetRect.current = rootRef.current?.querySelector('.lw-sheet-total-amount')?.getBoundingClientRect() ?? null;
    sfx.click();
    dispatch({ type: 'collect' });
  }, []);

  const getOrigin = useCallback((): DOMRect | null => {
    const root = rootRef.current;
    if (stateRef.current.payout?.from === 'sheet') {
      return sheetRect.current ?? root?.querySelector('.lw-wheel')?.getBoundingClientRect() ?? null;
    }
    return root?.querySelector('.lw-hub')?.getBoundingClientRect() ?? null;
  }, []);
  const getTarget = useCallback(() => bus.walletEl?.getBoundingClientRect() ?? null, [bus]);
  const onArrive = useCallback((i: number) => bus.emit({ phase: 'tick', i }), [bus]);
  const onFlightDone = useCallback(() => {
    bus.emit({ phase: 'end' });
    dispatch({ type: 'flightDone' });
    // 余额在这一刻真正落到最终值:通知全站余额落点;自己的监听跳过这一次
    selfNotify.current = true;
    try {
      notifyWalletChanged();
    } finally {
      selfNotify.current = false;
    }
  }, [bus]);

  const refresh = useCallback(() => {
    if (roundBusy(stateRef.current)) return;
    sfx.click();
    void reload();
  }, [reload]);

  const back = useCallback(() => {
    if (window.history.length > 1) router.back();
    else router.push('/promotions');
  }, [router]);

  const deposit = useCallback(() => {
    sfx.click();
    openWallet('deposit');
  }, []);

  // 转盘转动中不许换档 / 换抽数(按钮外观保持原设计,不置灰,只是不响应)
  const pick = useCallback((a: Extract<Action, { type: 'tier' | 'times' }>) => {
    const cur = stateRef.current;
    if (cur.requesting || cur.spinning) return;
    sfx.click();
    dispatch(a);
  }, []);

  const toggleMute = useCallback(() => {
    setMuted((m) => sfx.setMuted(!m));
  }, []);

  // 浏览器只在用户手势里放行音频:按下时解锁(重复调用无副作用)
  const onPointerDown = useCallback(() => sfx.unlock(), []);

  const topbar = (withWallet: boolean) => (
    <header className="lw-topbar">
      <button type="button" className="lw-back" onClick={back} aria-label="返回">
        <ArrowLeftOutlined aria-hidden="true" />
      </button>
      <p className="lw-title">{title}</p>
      {withWallet ? (
        <WalletPlate balanceCents={s.balanceCents} bus={bus} onRefresh={refresh} refreshDisabled={roundBusy(s)} />
      ) : null}
      <button type="button" className="lw-cap lw-bet" onClick={deposit}>
        充值
      </button>
    </header>
  );

  if (s.phase !== 'ready' || !config || !tier) {
    return (
      <div className="lw-root" ref={rootRef}>
        {topbar(false)}
        {s.phase === 'error' || (s.phase === 'ready' && !tier) ? (
          <div className="lw-error" role="alert">
            <p className="lw-error-msg">{s.loadError || '游戏配置加载失败,请稍后重试'}</p>
            <button
              type="button"
              className="lw-cap lw-sheet-ok"
              onClick={() => { dispatch({ type: 'loading' }); void reload(); }}
            >
              重试
            </button>
          </div>
        ) : (
          <div className="lw-loading" role="status">加载中…</div>
        )}
      </div>
    );
  }

  return (
    <MotionConfig reducedMotion="user">
      <div className={`lw-root lw-theme-${tier.id}`} ref={rootRef} onPointerDown={onPointerDown}>
        {topbar(true)}

        <nav className="lw-tiers" aria-label="选择转盘档位">
          {tiers.map((t) => (
            <button
              type="button"
              key={t.id}
              className={`lw-tier lw-tone-${t.id} ${t.id === tier.id ? 'is-active' : ''}`}
              onClick={() => pick({ type: 'tier', id: t.id })}
              aria-pressed={t.id === tier.id}
            >
              <i className="lw-tier-badge" aria-hidden="true" />
              <span className="lw-tier-text">
                <span className="lw-tier-name">{t.name}</span>
                <span className="lw-tier-cost">{formatUsd(t.cost)} / 次</span>
              </span>
            </button>
          ))}
        </nav>

        <div className="lw-stage">
          <Wheel
            prizes={tier.prizes}
            spinToken={s.spinToken}
            targetIndex={s.targetIndex}
            times={s.pending?.times ?? s.times}
            jitterSeed={s.jitterSeed}
            canSpin={canSpin}
            affordable={affordable}
            onSpin={spin}
            onSettled={onSettled}
          >
            <WinPop win={s.lastWin} onClose={() => dispatch({ type: 'dismissWin' })} />
          </Wheel>
          {/* 底部礼盒金币堆,中间是空的,转盘正好坐进去 */}
          <div className="lw-podium" aria-hidden="true" />
        </div>

        <div className="lw-side-tabs">
          <button type="button" className="lw-side-tab" onClick={() => setHelp(true)}>
            活动规则
          </button>
          <button type="button" className="lw-side-tab lw-odds-side" onClick={() => setOdds(true)}>
            赔率
          </button>
          <button type="button" className="lw-side-tab lw-fair-side" onClick={() => setFair(true)}>
            公平性
          </button>
          <button
            type="button"
            className={`lw-side-tab ${muted ? 'is-muted' : ''}`}
            onClick={toggleMute}
            aria-pressed={muted}
          >
            {muted ? '已静音' : '音效'}
          </button>
        </div>

        {/* 抽数放在转盘下面:这是整页唯一要反复点的选项,拇指够得到的是屏幕下半部分 */}
        <div className="lw-modes" role="radiogroup" aria-label="选择抽奖次数">
          {config.times.map((n) => (
            <button
              type="button"
              key={n}
              className={`lw-cap lw-mode ${n === s.times ? 'is-active' : ''}`}
              onClick={() => pick({ type: 'times', n })}
              role="radio"
              aria-checked={n === s.times}
            >
              <span className="lw-mode-dot" aria-hidden="true" />
              {n === 1 ? '抽1次' : `${n}连抽`}
            </button>
          ))}
        </div>

        <footer className="lw-foot">
          <span className="lw-foot-item">
            {tier.name} · 单抽 <b>{formatUsd(tier.cost)}</b>
          </span>
          <span className="lw-foot-item">
            本次扣款 <b>{formatUsd(yuan(needCents))}</b>
          </span>
        </footer>

        <AnimatePresence>
          {s.banner || !enabled ? (
            <motion.div
              className="lw-banner"
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              role="status"
            >
              {s.banner || '该游戏暂未开放'}
            </motion.div>
          ) : null}
        </AnimatePresence>

        <SummaryPanel summary={s.summary} onClose={collect} />

        <MoneyFlight
          flightId={s.payout?.id ?? 0}
          payoutCents={s.payout?.amountCents ?? 0n}
          skin={`/minigames-assets/luckywheel/lw-badge-${tier.id}.webp`}
          getOrigin={getOrigin}
          getTarget={getTarget}
          onArrive={onArrive}
          onDone={onFlightDone}
        />
      </div>

      <HelpModal open={help} onClose={() => setHelp(false)} config={config} />
      <OddsModal open={odds} onClose={() => setOdds(false)} config={config} tierId={tier.id} />
      <FairnessModal
        open={fair}
        onClose={() => setFair(false)}
        seed={s.data?.seed ?? null}
        history={s.data?.history ?? []}
        tiers={tiers}
        onReload={reload}
      />
    </MotionConfig>
  );
}
