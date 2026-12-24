// /v2「领取」的提交流程(T05)。纯逻辑,不引 React,单测直接驱动(`test/v2Claim.test.ts`)。
//
// 领取会真的发钱,所以三条:
// ① 上一次没有了结之前再点一律不发请求(锁在这里,不靠按钮的禁用状态 —— 那要等下一次渲染);
// ② 领取请求**不自动重发**;
// ③ 没收到回答(断网、超时、网关报错)≠ 没领到:不说「失败」,重取数据,看到钱到了就说到了,没看到就照实说没看到。
// 「只到账一次」由服务端的锁保证(`rebateClaim.ts` · `referrals.ts`),这里只管不多发请求、不说错话。

import { V2_NETWORK_ERROR, type V2Result } from './api';

export type V2ClaimOutcome =
  /** 接口答复已到账。`stale` = 之后的重取没成,页面上还是旧数。 */
  | { kind: 'paid'; cents: bigint; stale: boolean }
  /** 没收到答复(或答复说这次没有领到钱),但重取后看到钱已经到账。 */
  | { kind: 'landed'; cents: bigint }
  /** 接口说成功但这次领到 0(别的设备先领走了),重取也没看到新到账。 */
  | { kind: 'empty' }
  /** 接口明确拒绝,话原样给。 */
  | { kind: 'refused'; status: number; message: string; stale: boolean }
  /** 没收到答复,重取了,还没看到到账。 */
  | { kind: 'unknown' }
  /** 没收到答复,重取也没成。 */
  | { kind: 'unread' };

export const V2_CLAIM_TIMEOUT_MS = 20_000;
/** 没看到到账时隔多久再看一眼(只重取数据,不重发领取):请求可能还在服务端排队。 */
export const V2_CLAIM_LOOKS_MS = [0, 1500, 3000] as const;

/** 没有收到接口的明确答复。429 / 400 带原话的是明确答复。 */
export function v2ClaimUnanswered(r: { status: number; message: string }): boolean {
  return r.status === 0 || r.status === 408 || r.status >= 500 || r.message === V2_NETWORK_ERROR;
}

export function createV2Claim<S>(o: {
  post: () => Promise<V2Result<bigint>>;
  read: () => Promise<V2Result<S>>;
  /** 两份数据之间到账了多少(没有给 0)。 */
  landed: (before: S, after: S) => bigint;
  /** 重取到的新数据。 */
  onData: (s: S) => void;
  /** 确认到账,每笔只叫一次(页面在这里发 `wallet:changed`)。 */
  onPaid: () => void;
  wait?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}) {
  const wait = o.wait ?? ((ms: number) => new Promise<void>((done) => { setTimeout(done, ms); }));
  let busy = false;
  /** 还没弄清结果的那次领取之前的数据。 */
  let open: S | null = null;
  let last: V2ClaimOutcome | null = null;

  async function within<T>(run: () => Promise<V2Result<T>>): Promise<V2Result<T>> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<V2Result<T>>((done) => {
      timer = setTimeout(() => done({ ok: false, status: 0, message: V2_NETWORK_ERROR }), o.timeoutMs ?? V2_CLAIM_TIMEOUT_MS);
    });
    try { return await Promise.race([run(), late]); } finally { clearTimeout(timer); }
  }

  async function read(): Promise<S | null> {
    const r = await within(o.read);
    if (!r.ok) return null;
    o.onData(r.data);
    return r.data;
  }

  /** 重取几次,看 `before` 之后有没有钱到账。 */
  async function look(before: S, looks: readonly number[]): Promise<{ cents: bigint; seen: boolean }> {
    let seen = false;
    for (const ms of looks) {
      if (ms > 0) await wait(ms);
      const now = await read();
      if (!now) continue;
      seen = true;
      const cents = o.landed(before, now);
      if (cents > 0n) { open = null; o.onPaid(); return { cents, seen }; }
    }
    return { cents: 0n, seen };
  }

  async function locked(run: () => Promise<V2ClaimOutcome>): Promise<V2ClaimOutcome | null> {
    if (busy) return null;
    busy = true;
    try { last = await run(); return last; } finally { busy = false; }
  }

  /** 领一次。上一次还没了结时返回 null,什么都不做。 */
  const claim = (shown: S) => locked(async () => {
    const before = open ?? shown;
    const r = await within(o.post);
    if (r.ok && r.data > 0n) {
      open = null;
      o.onPaid();
      return { kind: 'paid', cents: r.data, stale: (await read()) === null };
    }
    const lost = !r.ok && v2ClaimUnanswered(r);
    // 明确被拒、又没有悬着的上一次:重取一遍让页面对上(比如别的设备刚领走)
    if (!r.ok && !lost && open === null) return { kind: 'refused', status: r.status, message: r.message, stale: (await read()) === null };
    open = before;
    const { cents, seen } = await look(before, lost ? V2_CLAIM_LOOKS_MS : [0]);
    if (cents > 0n) return { kind: 'landed', cents };
    if (lost || !seen) return { kind: seen ? 'unknown' : 'unread' };
    open = null;
    return r.ok ? { kind: 'empty' } : { kind: 'refused', status: r.status, message: r.message, stale: false };
  });

  /** 再看一眼,**不发领取请求**:上一次没弄清结果的接着看有没有到账;已经有结论的只把页面上的数补成最新。 */
  const check = () => locked(async () => {
    if (open === null) {
      const fresh = (await read()) !== null;
      return last && 'stale' in last ? { ...last, stale: !fresh } : { kind: fresh ? 'unknown' : 'unread' };
    }
    const { cents, seen } = await look(open, [0]);
    if (cents > 0n) return { kind: 'landed', cents };
    return { kind: seen ? 'unknown' : 'unread' };
  });

  return { claim, check };
}

/** 给玩家看的话。到账那句由页面给(与旧站同一句)。 */
export function v2ClaimNote(x: V2ClaimOutcome, paidText: (cents: bigint) => string): { tone: 'good' | 'bad' | 'wait'; text: string } {
  const stale = 'stale' in x && x.stale ? '页面上的数还没更新,点「重新查看」。' : '';
  switch (x.kind) {
    case 'paid': return { tone: 'good', text: `${paidText(x.cents)}${stale ? `。${stale}` : ''}` };
    case 'landed': return { tone: 'good', text: paidText(x.cents) };
    case 'empty': return { tone: 'wait', text: '这次没有可领取的金额,页面已更新为最新的数。' };
    case 'refused': return { tone: 'bad', text: stale ? `${x.message}。${stale}` : x.message };
    case 'unknown': return { tone: 'wait', text: '还没收到领取结果。已重新取过数据,暂时没看到到账;可以点「重新查看」,不会重复发放。' };
    case 'unread': return { tone: 'wait', text: '还没收到领取结果,最新的数也没取到。网络恢复后点「重新查看」,不会重复发放。' };
  }
}
/** 要不要给「重新查看」。 */
export const v2ClaimNeedsLook = (x: V2ClaimOutcome): boolean => x.kind === 'unknown' || x.kind === 'unread' || ('stale' in x && x.stale);
