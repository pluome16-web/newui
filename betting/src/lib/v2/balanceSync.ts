// 外壳余额跟着 `wallet:changed` 走(T01,D-765)。纯逻辑,不引 React;接线在 `components/v2/shell/useV2LiveBalance.ts`,**全 /v2 只那一处监听**。
//
// 旧站由顶栏 `BalanceCapsule` 做同一件事:重取余额 → 值真的变了 → 整页重渲。这里照它的口径,多一条「连发只算一轮」:
//   · `signal()` 后等 `delayMs`,期间再来的并进这一轮;
//   · 取数还没回来又来了信号 → 回来后再补一轮(只补一轮),不然拿到的可能是变化前的数。

export const V2_BALANCE_EVENT = 'wallet:changed';
export const V2_BALANCE_DELAY_MS = 150;

export function createV2BalanceSync(o: {
  /** 重取余额(展示串);失败给 null。 */
  read: () => Promise<string | null>;
  /** 现在显示的是多少。 */
  shown: () => string | null;
  /** 余额真的变了:更新外壳 + 整页重渲。 */
  onChange: (balance: string) => void;
  delayMs?: number;
}) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let reading = false;
  let again = false;
  let closed = false;

  async function run(): Promise<void> {
    reading = true;
    const next = await o.read();
    reading = false;
    if (closed) return;
    if (next !== null && next !== o.shown()) o.onChange(next);
    if (again) { again = false; signal(); }
  }
  function signal(): void {
    if (closed || timer) return;
    if (reading) { again = true; return; }
    timer = setTimeout(() => { timer = null; void run(); }, o.delayMs ?? V2_BALANCE_DELAY_MS);
  }
  return {
    signal,
    close: () => { closed = true; if (timer) clearTimeout(timer); timer = null; },
  };
}
