import { ethers } from 'ethers';
import crypto from 'node:crypto';
import { NO_TREASURY_WHY } from './payoutDisputeSpec';

// Read-only Tron (TRC20) helpers used by the payout confirm/probe paths and (later)
// sweep. Pure fetch against TronGrid + address math — NO private key, no signing
// (scheme T: the platform never signs). Mirrors the EVM logic in payoutWatcher /
// payoutProbe, adapted to Tron's base58 addresses and TronGrid JSON shapes.

const TRANSFER_TOPIC = ethers.id('Transfer(address,address,uint256)').toLowerCase();

function sha256(b: Uint8Array): Buffer {
  return crypto.createHash('sha256').update(Buffer.from(b)).digest();
}

// Decode a base58check Tron address to its 21-byte payload (0x41 + 20-byte body),
// returning null if the string isn't a valid Tron address (bad base58 / prefix /
// checksum). Tron addresses are always 25 bytes: 0x41 ‖ body(20) ‖ sha256²[:4].
function decodeTron(addr: string): Uint8Array | null {
  let big: bigint;
  try {
    big = ethers.decodeBase58(addr);
  } catch {
    return null;
  }
  let hex = big.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  let bytes = ethers.getBytes('0x' + hex);
  if (bytes.length > 25) return null;
  if (bytes.length < 25) {
    // base58 drops leading zero bytes — left-pad back to 25.
    const padded = new Uint8Array(25);
    padded.set(bytes, 25 - bytes.length);
    bytes = padded;
  }
  const payload = bytes.slice(0, 21);
  const checksum = bytes.slice(21);
  if (payload[0] !== 0x41) return null;
  const good = sha256(sha256(payload)).subarray(0, 4);
  for (let i = 0; i < 4; i++) if (checksum[i] !== good[i]) return null;
  return payload;
}

export function isValidTronAddress(addr: unknown): boolean {
  return typeof addr === 'string' && addr.trim().startsWith('T') && decodeTron(addr.trim()) !== null;
}

// Trim + validate; returns the canonical base58 or throws. Use at input boundaries.
export function normalizeTronAddress(addr: string): string {
  const t = (addr ?? '').trim();
  if (!isValidTronAddress(t)) throw new Error('无效的 Tron 地址');
  return t;
}

// base58 Tron address → 20-byte lowercase hex body (0x41 prefix dropped) for log
// topic / contract comparison. null if invalid.
export function tronToHex20(addr: string): string | null {
  const p = decodeTron(addr.trim());
  return p ? Buffer.from(p.slice(1)).toString('hex') : null;
}

// Normalize any Tron hex chunk (topic, log address, contract) to its trailing
// 20-byte body, lowercase, no 0x / no 0x41 prefix — so comparisons are format-proof.
function hex20(s: string): string {
  const h = (s || '').toLowerCase().replace(/^0x/, '');
  return h.length >= 40 ? h.slice(-40) : h.padStart(40, '0');
}

export interface TronTransferLog { address?: string; topics?: string[]; data?: string }

export interface TronMatch { logIndex: number; valueBaseUnits: bigint }

/**
 * 回执里的一笔 TRC20 Transfer。地址 / 合约一律是 20 字节小写 hex(无 `0x`、无 `41` 前缀),
 * `logIndex` = 这条日志在回执 `log` 数组里的**下标**。
 */
export interface TronReceiptTransfer { logIndex: number; from: string; to: string; token: string; baseUnits: bigint }

/**
 * **回执日志 → 转账列表,全站只有这一份**(T8i,2026-09-29)。
 *
 * 出款确认(`matchTronTransfer` / `readTronTx`)与充值入账(`tronDepositIntake`)都从这里取 ——
 * 两边各解析一遍的形态是「出款按 A 口径认下标、入账按 B 口径认下标」,同一笔链上转账在两边对不上号。
 * 只认 Transfer 事件(topic0)且 topics 至少 3 条(from / to 各占一条);金额取 `data`。
 * `data` 不是合法 hex 时照原样抛出 —— 调用方把它当「回执读不了」,不许猜成 0。
 */
export function tronTransfersOfLogs(logs: TronTransferLog[]): TronReceiptTransfer[] {
  const out: TronReceiptTransfer[] = [];
  for (let i = 0; i < logs.length; i++) {
    const topics = logs[i].topics ?? [];
    if ((topics[0] ?? '').toLowerCase().replace(/^0x/, '') !== TRANSFER_TOPIC.replace(/^0x/, '') || topics.length < 3) continue;
    const value = BigInt('0x' + (((logs[i].data ?? '0') || '0').replace(/^0x/, '') || '0'));
    out.push({ logIndex: i, from: hex20(topics[1]), to: hex20(topics[2]), token: hex20(logs[i].address ?? ''), baseUnits: value });
  }
  return out;
}

// Pure: among a tx's logs, find a TRC20 Transfer to `toAddress` of ≥ minBaseUnits on
// the given token contract. Returns the FIRST match with its array index (bound as a
// unique logRef upstream so one transfer can't confirm two payouts). Kept pure for
// unit testing without the network. 解析走 `tronTransfersOfLogs`(与充值入账同一份)。
export function matchTronTransfer(
  logs: TronTransferLog[],
  args: { tokenContract: string; toAddress: string; minBaseUnits: bigint },
): TronMatch | null {
  const wantContract = tronToHex20(args.tokenContract) ?? hex20(args.tokenContract);
  const wantTo = tronToHex20(args.toAddress);
  if (!wantTo) return null;
  for (const t of tronTransfersOfLogs(logs)) {
    if (t.token !== wantContract || t.to !== wantTo) continue;
    if (t.baseUnits >= args.minBaseUnits) return { logIndex: t.logIndex, valueBaseUnits: t.baseUnits };
  }
  return null;
}

async function tronPost(base: string, path: string, body: unknown, apiKey: string | null): Promise<any | null> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers['TRON-PRO-API-KEY'] = apiKey;
  const res = await fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  if (!res.ok) return null;
  return res.json();
}

export interface TronConfirmResult {
  mined: boolean; // false → not yet in a block; caller should wait
  success: boolean; // contract executed OK (false → reverted → safe to refund)
  confirmations: number;
  match: TronMatch | null; // matching Transfer to the payee, if any
}

// Confirm a broadcast Tron payout by txid: fetch its receipt + logs, verify a Transfer
// to `toAddress` ≥ min on the token contract, and compute confirmations vs chain head.
export async function getTronTxConfirm(
  base: string, apiKey: string | null, txHash: string,
  args: { tokenContract: string; toAddress: string; minBaseUnits: bigint },
): Promise<TronConfirmResult | null> {
  const info = await tronPost(base, '/wallet/gettransactioninfobyid', { value: txHash }, apiKey);
  if (!info || !info.id || info.blockNumber == null) return { mined: false, success: false, confirmations: 0, match: null };
  const result = info.receipt?.result as string | undefined;
  // Contract-call receipts report 'SUCCESS'; anything else (REVERT/OUT_OF_ENERGY/…) = failed.
  const success = result == null || result === 'SUCCESS';
  const now = await tronPost(base, '/wallet/getnowblock', {}, apiKey);
  const head = Number(now?.block_header?.raw_data?.number ?? 0);
  const confirmations = head > 0 ? head - Number(info.blockNumber) + 1 : 0;
  const match = success ? matchTronTransfer((info.log ?? []) as TronTransferLog[], args) : null;
  return { mined: true, success, confirmations, match };
}

// On-chain idempotency probe (mirror of EVM findExistingPayoutTx): has a TRC20 transfer
// to `toAddress` of ≥ net already landed? Scans the payee's recent inbound TRC20 via the
// TronGrid v1 account endpoint. Returns the txid to recover a lost broadcast, else null.
//
// ── 2026-09-03 真机实撞后补两维:from + 时间 ────────────────────────────────
// 原判据只有 (to, contract, 金额≥净额) —— **任何人**给收款地址的转账都会被认成
// 「我们已付款」。Nile 实测:玩家提现到自己的 faucet 钱包,探针把 51 分钟前
// faucet 发的 1000 USDT 认领成这单的付款,单据一路 CONFIRMED,平台一分没付。
// 真实世界同形态:提现到交易所热钱包(别人一直在给它转账)→ 永不真付 → 玩家收不到钱。
// · `fromAddresses`:只认**我方金库**(登记 ∪ 签名器自报)发出的转账 —— 集合为空时
//   直接不认领(fail-closed:宁可等人工,也不把别人的转账当成自己的付款);
// · `sinceMs`:只认**首次领取之后**的转账(付款只可能发生在签名器领单之后)。
//
// ── 2026-09-11 三态(PRD payout-disputed §3.6)──────────────────────────────
// 原来返回 `string | null`,而 null 同时表示「没找到」与「查不了」(未登记金库 / TronGrid 非 2xx /
// 请求失败)—— 退款路径据此把「查不了」当成「没付过」直接退钱。现在返回全部候选(新的在前),
// 查不了单独成一态;挑哪一笔、认不认,由 `payoutDisputeSpec.decideProbe` 判。
export async function findTronTransferTo(
  base: string, apiKey: string | null,
  args: { toAddress: string; tokenContract: string; minBaseUnits: bigint; fromAddresses: string[]; sinceMs?: number },
): Promise<import('./payoutDisputeSpec').ProbeOutcome> {
  if (args.fromAddresses.length === 0) return { kind: 'unknown', why: NO_TREASURY_WHY };
  const fromSet = new Set(args.fromAddresses);
  const headers: Record<string, string> = {};
  if (apiKey) headers['TRON-PRO-API-KEY'] = apiKey;
  const since = args.sinceMs && args.sinceMs > 0 ? `&min_timestamp=${Math.floor(args.sinceMs)}` : '';
  const url = `${base}/v1/accounts/${args.toAddress}/transactions/trc20?only_to=true&only_confirmed=true&contract_address=${args.tokenContract}&limit=50${since}`;
  let res: Response;
  try {
    res = await fetch(url, { headers });
  } catch (e) {
    return { kind: 'unknown', why: `TronGrid 请求失败:${e instanceof Error ? e.message.slice(0, 120) : String(e)}` };
  }
  if (!res.ok) return { kind: 'unknown', why: `TronGrid 返回 ${res.status}` };
  const json = (await res.json()) as { data?: Array<{ transaction_id: string; value: string; from?: string; to?: string }> };
  const candidates: { txHash: string; baseUnits: bigint }[] = [];
  for (const t of json.data ?? []) {
    if (!t.from || !fromSet.has(t.from)) continue; // 不是我方金库发的 —— 不是我们的付款
    try {
      const v = BigInt(t.value);
      if (v >= args.minBaseUnits) candidates.push({ txHash: t.transaction_id, baseUnits: v });
    } catch { /* skip malformed */ }
  }
  return { kind: 'scanned', candidates };
}

// 按交易号读一笔 Tron 交易里的全部 TRC20 Transfer(`payoutChainCheck.readPayoutTx` 的 Tron 半边)。
// 与 `getTronTxConfirm` 的区别:它不替调用方判「对不对得上」,只把事实原样交出去,
// 并把「查不了」与「还没进块」分开 —— 后者 `getTronTxConfirm` 合在了 `mined:false` 里。
// `logIndex` 沿用数组下标,与 `matchTronTransfer` 绑定 payoutLogRef 的口径一致。
export async function readTronTx(base: string, apiKey: string | null, txHash: string): Promise<import('./payoutDisputeSpec').ChainTxRead> {
  const why = (e: unknown) => `TronGrid 请求失败:${e instanceof Error ? e.message.slice(0, 120) : String(e)}`;
  let info: any;
  try { info = await tronPost(base, '/wallet/gettransactioninfobyid', { value: txHash }, apiKey); } catch (e) { return { kind: 'unknown', why: why(e) }; }
  if (info === null) return { kind: 'unknown', why: 'TronGrid 返回非 2xx' };
  if (!info.id || info.blockNumber == null) return { kind: 'not_mined' };
  const result = info.receipt?.result as string | undefined;
  if (!(result == null || result === 'SUCCESS')) return { kind: 'reverted' };
  let now: any;
  try { now = await tronPost(base, '/wallet/getnowblock', {}, apiKey); } catch (e) { return { kind: 'unknown', why: why(e) }; }
  const head = Number(now?.block_header?.raw_data?.number ?? 0);
  if (!(head > 0)) return { kind: 'unknown', why: '取不到 Tron 链头高度' };
  const transfers = tronTransfersOfLogs((info.log ?? []) as TronTransferLog[]);
  return { kind: 'mined', confirmations: head - Number(info.blockNumber) + 1, transfers };
}

export type TronReceiptRead =
  | { kind: 'mined'; transfers: TronReceiptTransfer[] }
  | { kind: 'unknown'; why: string };

/**
 * **充值入账用的回执读取**(T8i):按交易号取回执,只交出转账列表。
 *
 * 与 `readTronTx` 的区别只有一处:**不取链头**(`getnowblock`)—— 入账这条路的行来自 TronGrid 的
 * `only_confirmed=true`,确认数本来就够;多打一次链头等于每笔充值多吃一次限额。
 * 「查不了」(非 2xx / 请求失败 / 节点查无此交易 / 回执的交易号对不上 / 日志解析失败)一律 `unknown`,
 * 调用方据此**不入账、不推进游标**(DEP-5),绝不退回用 `交易号:0`。
 * 交易执行失败(`receipt.result` ≠ SUCCESS)= 链上没有钱动过 → `mined` + 空列表。
 * 节流由调用方在调用前过 `tronThrottle`(与扫链翻页同一道闸)。
 */
/** `gettransactioninfobyid` 应答里入账这条路用得到的几个字段。 */
interface TronTxInfo { id?: string; blockNumber?: number | null; receipt?: { result?: string }; log?: TronTransferLog[] }

export async function readTronReceiptTransfers(base: string, apiKey: string | null, txHash: string): Promise<TronReceiptRead> {
  let info: TronTxInfo | null;
  try { info = await tronPost(base, '/wallet/gettransactioninfobyid', { value: txHash }, apiKey); } catch (e) {
    return { kind: 'unknown', why: `TronGrid 请求失败:${e instanceof Error ? e.message.slice(0, 120) : String(e)}` };
  }
  if (info === null) return { kind: 'unknown', why: 'TronGrid 返回非 2xx' };
  if (!info.id || info.blockNumber == null) return { kind: 'unknown', why: '节点上还查不到这笔交易的回执' };
  if (String(info.id).toLowerCase() !== txHash.toLowerCase()) return { kind: 'unknown', why: '回执的交易号与所查的不一致' };
  const result = info.receipt?.result as string | undefined;
  if (!(result == null || result === 'SUCCESS')) return { kind: 'mined', transfers: [] };
  try {
    return { kind: 'mined', transfers: tronTransfersOfLogs(info.log ?? []) };
  } catch (e) {
    return { kind: 'unknown', why: `回执日志解析失败:${e instanceof Error ? e.message.slice(0, 120) : String(e)}` };
  }
}
