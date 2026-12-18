// 营销小游戏:玩家端取数的唯一出口(两款游戏共用)。接口口径见
// `src/app/api/minigames/[code]/*` 与 PRD `docs/prd/2026-09-19-minigames-wheel-chohan.md`。
// 金额一律是「元」字符串(如 "12.80"),展示用 `formatUsd`,**别在组件里拼 `$`**。

import { DomainError } from '@/lib/domainError';

export type MinigameCode = 'luckywheel' | 'chohan';

export interface SeedView { serverSeedHash: string; clientSeed: string; nonce: number }

export interface RoundView<P, R> {
  id: string;
  roundNo: string | null;
  nonce: number;
  betAmount: string;
  payoutAmount: string;
  params: P;
  result: R;
  clientSeed: string;
  serverSeedHash: string;
  /** 这颗种子轮换之后才有;没轮换是 null。 */
  serverSeed: string | null;
  createdAt: string;
}

export interface WheelTierView { id: 'silver' | 'gold' | 'star'; name: string; cost: string; prizes: string[]; rtpBps: number }
export interface WheelConfigView { paytableVersion: number; weights: number[]; times: number[]; tiers: WheelTierView[] }
export interface WheelParamsView { tier: 'silver' | 'gold' | 'star'; times: number; paytableVersion: number }
export interface WheelResultView { draws: Array<{ sector: number; prizeCents: string }> }

export interface ChohanConfigView { paytableVersion: number; odds: string; stakes: string[]; rtpBps: number }
export interface ChohanParamsView { side: 'even' | 'odd'; paytableVersion: number }
export interface ChohanResultView { dice: [number, number]; sum: number; parity: 'even' | 'odd'; win: boolean }

export interface MinigameState<C, P, R> {
  game: { code: MinigameCode; name: string };
  enabled: boolean;
  config: C;
  seed: SeedView;
  balance: string;
  history: Array<RoundView<P, R>>;
}

export interface PlayResponse<R> {
  roundId: string;
  roundNo: string;
  nonce: number;
  result: R;
  stake: string;
  payout: string;
  balanceAfter: string;
  serverSeedHash: string;
  clientSeed: string;
}

/** 接口拒绝(余额不足 / 未开放 / 超上限……)。`message` 是给玩家看的中文原因。 */
export class MinigameApiError extends DomainError {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'MinigameApiError';
  }
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) } });
  } catch {
    throw new MinigameApiError('网络异常,请检查连接后重试', 0);
  }
  const body = (await res.json().catch(() => null)) as { ok?: boolean; data?: T; error?: string } | null;
  if (!res.ok || !body?.ok) throw new MinigameApiError(body?.error || '请求失败,请稍后重试', res.status);
  return body.data as T;
}

export function fetchWheelState() {
  return call<MinigameState<WheelConfigView, WheelParamsView, WheelResultView>>('/api/minigames/luckywheel/state');
}
export function fetchChohanState() {
  return call<MinigameState<ChohanConfigView, ChohanParamsView, ChohanResultView>>('/api/minigames/chohan/state');
}

export function playWheel(tier: WheelTierView['id'], times: number) {
  return call<PlayResponse<WheelResultView>>('/api/minigames/luckywheel/play', {
    method: 'POST', body: JSON.stringify({ params: { tier, times } }),
  });
}
/** `amount` 是筹码面额的元字符串,原样取自 `config.stakes`。 */
export function playChohan(side: 'even' | 'odd', amount: string) {
  return call<PlayResponse<ChohanResultView>>('/api/minigames/chohan/play', {
    method: 'POST', body: JSON.stringify({ params: { side }, amount }),
  });
}

/** 轮换种子(与自研游戏共用):揭示当前服务器种子,换一颗新的。 */
export function rotateSeed(clientSeed?: string) {
  return call<{ revealed: { serverSeed: string; serverSeedHash: string; nonce: number }; next: SeedView }>(
    '/api/games/seed/rotate', { method: 'POST', body: JSON.stringify(clientSeed ? { clientSeed } : {}) },
  );
}

/** 公开复算:拿已揭示的种子重算某一局。 */
export function verifyRound<R>(code: MinigameCode, round: { serverSeed: string; clientSeed: string; nonce: number; params: { paytableVersion: number } & Record<string, unknown> }) {
  return call<{ serverSeedHash: string; result: R; payoutTotal?: string }>(`/api/minigames/${code}/verify`, {
    method: 'POST',
    body: JSON.stringify({
      serverSeed: round.serverSeed, clientSeed: round.clientSeed, nonce: round.nonce,
      params: round.params, paytableVersion: round.params.paytableVersion,
    }),
  });
}

/** 余额变了(下注 / 派彩落袋):全站的余额落点据此重取。派彩动画落袋那一刻再发,别在接口一返回就发。 */
export function notifyWalletChanged() {
  window.dispatchEvent(new CustomEvent('wallet:changed'));
}
