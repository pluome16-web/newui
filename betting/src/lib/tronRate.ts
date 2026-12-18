/**
 * TronGrid 的**请求节流**(2026-09-02 实撞)。
 *
 * 公共端点对 `getTrc20TransactionsByAccount` 这类接口的限制是 **`allowed_rps(1)`**
 * —— 每秒一次。原文:
 *   `{"Error":"request rate of (getTrc20TransactionsByAccount) exceeded the allowed_rps(1)"}`
 *
 * 批 D 把 TRON 扫链改成**逐代币查**之后,一个地址一轮要发 N 次;加上 USDD 变成 2 次,
 * 背靠背发出去 → **每一轮必然有一个吃 429**。表现是扫链日志每轮
 * 「1/1 个地址未翻完(HTTP 失败 1 次)—— 本轮不推进游标」,而且**游标永远停在 0**
 *(`drained` 的口径是「所有代币都翻干净」,一个失败就整轮不推进)。
 *
 * 这里用**串行 + 最小间隔**而不是重试:429 不是抖动,是我们发太快了,
 * 重试只会把同一堵墙再撞一次。
 *
 * 配了 `TRON-PRO-API-KEY` 的话限额会高很多,但**代码不能假设配了** ——
 * 没配是默认状态,而默认状态下扫不动等于充值不入账。
 */

/** 两次 TronGrid 调用之间的最小间隔。1000ms 是限额本身,留 20% 余量。 */
export const TRON_MIN_GAP_MS = 1200;

let lastCallAt = 0;

/**
 * 等到「距上次调用已过 `TRON_MIN_GAP_MS`」为止。
 *
 * 进程内串行:同一进程里所有 TronGrid 调用共用这一个闸。跨进程不管 ——
 * 扫链是单进程常驻的,而后台的合约核验是人工触发的低频动作。
 */
export async function tronThrottle(): Promise<void> {
  const wait = lastCallAt + TRON_MIN_GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCallAt = Date.now();
}

/** 测试用:清掉节流状态。 */
export function _resetTronThrottleForTest(): void { lastCallAt = 0; }
