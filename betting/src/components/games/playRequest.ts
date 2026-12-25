// 自研游戏下注:发一次请求,把回应分成三种(2026-12-25)。
//
// 「没收到结果」不等于「下注失败」:请求可能已送达、已成局、已扣款,只是回应丢了。
// 原来两者都落进同一个 catch,提示「网络错误,请重试」—— 玩家照做就多下一注。
// **这里绝不自动重发**:下注接口没有幂等键,重发一次就是另一注。

/** 下注接口的成功回应(`/api/games/[game]/play`)。 */
export interface PlayResult {
  /** 注单号,16 位纯数字(接口不带分隔符;展示一律 `formatRoundNo`)。 */
  roundId: string; roundNo: string; nonce: number; win: boolean; multiplier: number;
  result: Record<string, unknown>; payout: string; balanceAfter: string;
  serverSeedHash: string; clientSeed: string;
}

export type PlayReply =
  | { kind: 'settled'; data: PlayResult }
  /** 服务器明确拒绝(余额不足 / 超上限 / 未登录……),这一注没有成立,原文案照旧给玩家。 */
  | { kind: 'rejected'; message: string }
  /** 断网、回应不是 JSON、形状不对、服务器内部出错:这一注可能成了,也可能没成。 */
  | { kind: 'unknown' };

/** 结果不明之后重新取数走到哪一步:正在取 / 两样都取到了 / 至少一样没取到。 */
export type RecheckState = 'checking' | 'fresh' | 'stale';

const HEAD = '没有收到这一注的结果,它可能已经成功。';
export const UNKNOWN_BET_TEXT: Record<RecheckState, string> = {
  checking: `${HEAD}正在重新读取余额和「我的投注」,请先不要重新下注。`,
  fresh: `${HEAD}余额和「我的投注」已重新读取,请先核对,再决定要不要重新下注。`,
  stale: `${HEAD}余额和「我的投注」暂时读不到最新的,现在显示的可能不准。网络恢复后请点「刷新余额和投注」,核对后再决定要不要重新下注。`,
};

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

function isPlayResult(d: unknown): d is PlayResult {
  const x = d as Partial<PlayResult> | null | undefined;
  return !!x && typeof x === 'object' && typeof x.roundId === 'string' && typeof x.win === 'boolean'
    && typeof x.multiplier === 'number' && typeof x.payout === 'string' && typeof x.balanceAfter === 'string';
}

/** 发一注。**不抛错、不重发**;调用方拿到什么就如实告诉玩家什么。 */
export async function sendPlay(gameCode: string, body: { amount: string; params: Record<string, unknown> }, send: Fetcher = (u, i) => fetch(u, i)): Promise<PlayReply> {
  try {
    const res = await send(`/api/games/${gameCode}/play`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await res.json()) as { ok?: unknown; data?: unknown; error?: unknown } | null;
    if (json?.ok === true && isPlayResult(json.data)) return { kind: 'settled', data: json.data };
    // 5xx 是「服务器自己也没料到」,不是拒绝:提交那一刻断了数据库连接也会走到这里,钱可能已经扣了。
    if (json?.ok === false && res.status < 500) {
      return { kind: 'rejected', message: typeof json.error === 'string' && json.error ? json.error : '投注失败' };
    }
    return { kind: 'unknown' };
  } catch {
    return { kind: 'unknown' };
  }
}

/** 重新取数的上限:弱网下请求会一直挂着,不设的话提示永远停在「正在重新读取」。 */
export const READ_TIMEOUT_MS = 10_000;

/** 读一个接口的 `data`;没取到(断网 / 超时 / 不是 JSON / `ok:false`)一律 null。`no-store`:缓存里的旧余额看起来与没刷新一模一样。 */
export async function readFresh<T>(url: string, send: Fetcher = (u, i) => fetch(u, i), timeoutMs = READ_TIMEOUT_MS): Promise<T | null> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await send(url, { cache: 'no-store', signal: ctl.signal });
    const json = (await res.json()) as { ok?: unknown; data?: T } | null;
    return json?.ok === true && json.data ? json.data : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
