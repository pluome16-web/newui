'use client';
// 猜单双状态机(原全局 store 改为 useReducer)。
//
// 一条规矩:**先拿结果,再播动画**。盅还没盖上时点数已经在服务端定好;揭开只是把早就算好的
// 两颗骰子亮出来。前端没有任何随机数参与点数,也不算派彩 —— 余额、派彩全用接口给的值。
// 扣款在接口受理后立刻落(按 stake 用 bigint 算);派彩等揭开、钞票落袋才进账。

import { useCallback, useEffect, useReducer, useRef } from 'react';
import {
  fetchChohanState, playChohan, MinigameApiError,
  type ChohanConfigView, type ChohanResultView, type PlayResponse, type SeedView,
} from '@/components/minigames/api';
import { formatUsd } from '@/lib/money';
import * as sfx from './audio';
import * as haptics from './haptics';
import {
  COVER_MS, SHAKE_MS, LIFT_MS, cents, yuan, maxStake, resultLabel, reducedMotion,
  type ChohanRound, type Side,
} from './chohanView';

export type Phase = 'idle' | 'covering' | 'shaking' | 'lifting';

export interface LastResult {
  roundId: string;
  dice: [number, number];
  sum: number;
  parity: Side;
  win: boolean;
  stake: string;
  payout: string;
  balanceAfter: string;
  label: string;
}

export interface GameState {
  load: 'loading' | 'ready' | 'error';
  loadError: string;
  enabled: boolean;
  config: ChohanConfigView | null;
  seed: SeedView | null;
  rounds: ChohanRound[];
  /** 余额(元字符串);没拿到前为 null */
  balance: string | null;
  stake: string | null;
  side: Side | null;
  busy: boolean;
  phase: Phase;
  /** 席面上亮着的两颗骰。盖盅之后才换成本局点数,所以揭开前看到的是上一局 */
  dice: [number, number];
  lastResult: LastResult | null;
  bigWin: { amount: string; label: string } | null;
  /** 给玩家看的一句话(接口拒绝原因等) */
  notice: string;
}

type StateData = Awaited<ReturnType<typeof fetchChohanState>>;

type Action =
  | { type: 'loading' }
  | { type: 'loaded'; data: StateData }
  | { type: 'loadFailed'; message: string }
  | { type: 'stake'; stake: string }
  | { type: 'notice'; message: string }
  | { type: 'betStart'; side: Side }
  | { type: 'betFailed'; message: string }
  | { type: 'betAccepted'; balance: string }
  | { type: 'shake'; dice: [number, number] }
  | { type: 'lift' }
  | { type: 'finish'; result: LastResult; round: ChohanRound; big: boolean }
  | { type: 'dismissResult' }
  | { type: 'dismissBig' };

const INITIAL: GameState = {
  load: 'loading',
  loadError: '',
  enabled: true,
  config: null,
  seed: null,
  rounds: [],
  balance: null,
  stake: null,
  side: null,
  busy: false,
  phase: 'idle',
  dice: [3, 4],
  lastResult: null,
  bigWin: null,
  notice: '',
};

/** 默认选中中间那一档筹码(原设计默认 10) */
function defaultStake(stakes: string[]): string | null {
  return stakes.length ? stakes[Math.floor(stakes.length / 2)] : null;
}

function reducer(s: GameState, a: Action): GameState {
  switch (a.type) {
    case 'loading':
      return { ...s, load: 'loading', loadError: '' };
    case 'loaded': {
      const { data } = a;
      const stakes = data.config.stakes;
      const stake = s.stake && stakes.includes(s.stake) ? s.stake : defaultStake(stakes);
      const first = s.load !== 'ready';
      const latest = data.history[0];
      return {
        ...s,
        load: 'ready',
        loadError: '',
        enabled: data.enabled,
        config: data.config,
        seed: data.seed,
        rounds: data.history,
        balance: data.balance,
        stake,
        dice: first && latest ? latest.result.dice : s.dice,
      };
    }
    case 'loadFailed':
      return s.load === 'ready' ? s : { ...s, load: 'error', loadError: a.message };
    case 'stake':
      return s.busy ? s : { ...s, stake: a.stake, notice: '' };
    case 'notice':
      return { ...s, notice: a.message };
    case 'betStart':
      return { ...s, side: a.side, busy: true, notice: '', lastResult: null, bigWin: null };
    case 'betFailed':
      return { ...s, busy: false, phase: 'idle', notice: a.message };
    case 'betAccepted':
      return { ...s, balance: a.balance, phase: 'covering' };
    case 'shake':
      // 盅已经扣死,这时候才换成新点数,揭开才不会闪旧面
      return { ...s, phase: 'shaking', dice: a.dice };
    case 'lift':
      return { ...s, phase: 'lifting' };
    case 'finish':
      return {
        ...s,
        busy: false,
        phase: 'idle',
        balance: a.result.balanceAfter,
        lastResult: a.result,
        rounds: [a.round, ...s.rounds.filter((r) => r.id !== a.round.id)],
        bigWin: a.big ? { amount: a.result.payout, label: a.result.label } : null,
      };
    case 'dismissResult':
      return { ...s, lastResult: null };
    case 'dismissBig':
      return { ...s, bigWin: null };
    default:
      return s;
  }
}

function messageOf(e: unknown, fallback: string): string {
  return e instanceof MinigameApiError || e instanceof Error ? e.message || fallback : fallback;
}

export function useChohanGame(onRevealed: (r: LastResult) => void) {
  const [state, dispatch] = useReducer(reducer, INITIAL);
  const stateRef = useRef(state);
  stateRef.current = state;
  const gen = useRef(0);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const mounted = useRef(true);
  const refreshPending = useRef(false);
  // 同步闸:两次点击落在同一帧里时,state 还没来得及变成 busy,只靠它会发出两注
  const inFlight = useRef(false);
  const revealedRef = useRef(onRevealed);
  revealedRef.current = onRevealed;

  const wait = useCallback((ms: number) => new Promise<void>((resolve) => {
    const t = setTimeout(() => {
      timers.current.delete(t);
      resolve();
    }, ms);
    timers.current.add(t);
  }), []);

  /** 取一次状态。`silent`:已经在玩时刷新(余额变了 / 轮换种子后),失败不打断画面。 */
  const load = useCallback(async (silent = false) => {
    if (!silent) dispatch({ type: 'loading' });
    try {
      const data = await fetchChohanState();
      if (mounted.current) dispatch({ type: 'loaded', data });
    } catch (e) {
      if (mounted.current && !silent) dispatch({ type: 'loadFailed', message: messageOf(e, '加载失败,请重试') });
    }
  }, []);

  /** 余额在别处变了(充值到账等):一局进行中先记下,这局结束再取 —— 否则会提前亮出派彩后的余额。 */
  const refresh = useCallback(() => {
    if (inFlight.current || stateRef.current.busy) {
      refreshPending.current = true;
      return;
    }
    void load(true);
  }, [load]);

  useEffect(() => {
    mounted.current = true;
    void load();
    const pending = timers.current;
    return () => {
      mounted.current = false;
      inFlight.current = false;
      gen.current += 1;
      pending.forEach((t) => clearTimeout(t));
      pending.clear();
      sfx.stopAll();
    };
  }, [load]);

  useEffect(() => {
    if (!state.busy && refreshPending.current) {
      refreshPending.current = false;
      void load(true);
    }
  }, [state.busy, load]);

  const selectStake = useCallback((stake: string) => {
    if (stateRef.current.busy) return;
    sfx.click();
    dispatch({ type: 'stake', stake });
  }, []);

  const play = useCallback(async (side: Side) => {
    const s = stateRef.current;
    if (inFlight.current || s.busy || s.load !== 'ready' || s.bigWin || !s.config || !s.stake || s.balance === null) return;
    const stake = s.stake;
    if (cents(s.balance) < cents(stake)) {
      dispatch({ type: 'notice', message: `余额不足,本次需要 ${formatUsd(stake)}` });
      return;
    }

    const my = ++gen.current;
    inFlight.current = true;
    sfx.unlock();
    dispatch({ type: 'betStart', side });

    let payload: PlayResponse<ChohanResultView>;
    try {
      payload = await playChohan(side, stake);
    } catch (e) {
      if (my === gen.current) {
        inFlight.current = false;
        dispatch({ type: 'betFailed', message: messageOf(e, '开盅失败,请稍后重试') });
      }
      return;
    }
    if (my !== gen.current) return;

    // 扣款立刻落:钱花出去的感知不该等动画。基数用接口返回前一刻的余额。
    const before = stateRef.current.balance ?? s.balance;
    dispatch({ type: 'betAccepted', balance: yuan(cents(before) - cents(payload.stake)) });
    sfx.cupDown();
    haptics.cover();

    const skip = reducedMotion();
    await wait(skip ? 180 : COVER_MS);
    if (my !== gen.current) return;

    dispatch({ type: 'shake', dice: payload.result.dice });
    sfx.rattleStart();
    await wait(skip ? 120 : SHAKE_MS);
    if (my !== gen.current) return;

    sfx.rattleStop();
    dispatch({ type: 'lift' });
    sfx.cupUp();
    await wait(skip ? 220 : LIFT_MS);
    if (my !== gen.current) return;

    const { result } = payload;
    const top = maxStake(s.config.stakes);
    const big = result.win && top !== null && cents(payload.stake) === cents(top);
    const label = resultLabel(result.parity, result.win, payload.payout);
    if (!result.win) sfx.miss();
    else if (big) sfx.bigWin();
    else sfx.win();
    if (big) haptics.bigWin();
    else haptics.reveal(result.win);

    const last: LastResult = {
      roundId: payload.roundId,
      dice: result.dice,
      sum: result.sum,
      parity: result.parity,
      win: result.win,
      stake: payload.stake,
      payout: payload.payout,
      balanceAfter: payload.balanceAfter,
      label,
    };
    const round: ChohanRound = {
      id: payload.roundId,
      roundNo: payload.roundNo,
      nonce: payload.nonce,
      betAmount: payload.stake,
      payoutAmount: payload.payout,
      params: { side, paytableVersion: s.config.paytableVersion },
      result,
      clientSeed: payload.clientSeed,
      serverSeedHash: payload.serverSeedHash,
      serverSeed: null,
      createdAt: new Date().toISOString(),
    };
    inFlight.current = false;
    dispatch({ type: 'finish', result: last, round, big });
    revealedRef.current(last);
  }, [wait]);

  const dismissResult = useCallback(() => dispatch({ type: 'dismissResult' }), []);
  const dismissBig = useCallback(() => dispatch({ type: 'dismissBig' }), []);
  const clearNotice = useCallback(() => dispatch({ type: 'notice', message: '' }), []);

  return { state, load, refresh, selectStake, play, dismissResult, dismissBig, clearNotice };
}
