import 'server-only';
// SGPay HTTP 客户端(下单 / 查询 / 余额)。接口事实:docs/法币充值/README.md。
//
// 日志纪律(PRD §5):出错时**只记 URL 路径 + HTTP 状态 + 业务错误码**,
// 禁止 dump 请求头与完整请求体 —— 请求头里是明文 api-key(`Authorization: api-key …`),
// dump 即泄漏(与 outboundUrl「URL 内嵌凭据会随日志漏出去」同一判据)。

import { sgpaySign } from './sgpaySign';
import { DomainError } from './domainError';
import { assertSafeOutboundUrl } from './outboundUrl';
import type { SgpayRuntime } from './fiatPay';

/** 下单 10s、查询/余额 5s(PRD §3.2·6:Node fetch 默认无超时,SGPay 半挂时请求无限悬)。 */
const CREATE_TIMEOUT_MS = 10_000;
const QUERY_TIMEOUT_MS = 5_000;

export class SgpayHttpError extends DomainError {
  constructor(public path: string, public reason: number | 'network' | 'timeout') {
    super(`SGPay ${path} 请求失败(${reason})`);
    this.name = 'SgpayHttpError';
  }
}

export interface SgpayResponse {
  code: number;
  message: string;
  data?: Record<string, unknown>;
}

function isLoopback(raw: string): boolean {
  try {
    const h = new URL(raw).hostname;
    return h === '127.0.0.1' || h === 'localhost' || h === '::1';
  } catch {
    return false;
  }
}

/**
 * 出站闸:与 RPC 节点/LLM 端点同一道 `assertSafeOutboundUrl`(SSRF 面)。
 * E2E 逃生口照 `LLM_E2E_ALLOW_LOCAL` 先例:显式开关 + 只放行回环地址,不进生产;
 * E2E 里要**单独一条断言**验证不开开关时闸还在(e2e-llm.ts 头注的约定)。
 */
function assertApiBase(apiBase: string): void {
  if (isLoopback(apiBase) && process.env.SGPAY_E2E_ALLOW_LOCAL === '1') return;
  assertSafeOutboundUrl(apiBase);
}

// 联调调试开关(`SGPAY_DEBUG=1` 才打)。打**请求体 + SGPay 原始响应**,方便定位 -9999
// 这类「请求到了 SGPay、被它拒」的问题。**绝不打 `Authorization` 头**(那里才是 api-key);
// 请求体里只有 mid/amount/order_no/gateway/ip/notify_url/sign —— sign 是本次派生值不是密钥,
// 可以打。默认关,生产不受影响(日志纪律见文件头注)。
const DEBUG = () => process.env.SGPAY_DEBUG === '1';

async function post(rt: SgpayRuntime, path: string, body: Record<string, unknown>, timeoutMs: number): Promise<SgpayResponse> {
  assertApiBase(rt.apiBase);
  const url = `${rt.apiBase.replace(/\/+$/, '')}${path}`;
  const payload = { ...body, sign: sgpaySign(body, rt.signKey) };
  if (DEBUG()) console.log(`[sgpay:debug] → POST ${url}\n  body=${JSON.stringify(payload)}`);
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `api-key ${rt.apiKey}` },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    const timedOut = e instanceof Error && e.name === 'TimeoutError';
    console.error(`[sgpay] ${path} ${timedOut ? 'timeout' : 'network-error'}`); // 只记路径与类别
    throw new SgpayHttpError(path, timedOut ? 'timeout' : 'network');
  }
  const rawText = await res.text();
  if (DEBUG()) console.log(`[sgpay:debug] ← ${res.status} ${path}\n  resp=${rawText}`);
  if (!res.ok) {
    console.error(`[sgpay] ${path} http ${res.status}`);
    throw new SgpayHttpError(path, res.status);
  }
  let json: unknown;
  try {
    json = JSON.parse(rawText || '{}');
  } catch {
    console.error(`[sgpay] ${path} non-json response`);
    throw new SgpayHttpError(path, res.status);
  }
  const o = (json ?? {}) as Record<string, unknown>;
  // 字段表标 String、示例是数字(README §4)—— 全部字段两者都容忍。
  return {
    code: Number(o.code),
    message: String(o.message ?? ''),
    data: (o.data ?? undefined) as Record<string, unknown> | undefined,
  };
}

/** 代收下单 `POST /api/v3/deposits`(README §3)。 */
export function sgpayCreateDeposit(rt: SgpayRuntime, args: {
  orderNo: string; amountCny: string; gateway: string; ip: string;
  notifyUrl: string; returnUrl?: string;
}): Promise<SgpayResponse> {
  const body: Record<string, unknown> = {
    mid: rt.mid, // 出站照文档示例传字符串(待确认 #12)
    amount: args.amountCny,
    order_no: args.orderNo,
    gateway: args.gateway,
    ip: args.ip,
    notify_url: args.notifyUrl,
    ...(args.returnUrl ? { return_url: args.returnUrl } : {}),
  };
  return post(rt, '/api/v3/deposits', body, CREATE_TIMEOUT_MS);
}

// ── 查单间隔闸(T10a,战役「对账优化」)─────────────────────────────────────────
// PRD 2026-09-22 §2.0.1:SGPay 查单限频 ≥ 2 秒(同一商户号)。查单接口现在有三类调用方:
// 到账兜底轮询(`sgpayPoll.ts`)· 运营反查 / 建单撞 10105 捞单号(`manualDeposit.ts` / `deposits.ts`)·
// D05 逐笔复核(`fiatRecon.ts`)。各自控速的话照样会叠加撞限频,所以闸放在**请求层**,按商户号
// 共用一份。它只让请求**多等**,不改请求本身、不改任何调用方的判定、批量与退避。
// T10c 起**余额查询也过这道闸**(同一条车道):「测试连接」默认高优先级,D06 余额日快照低优先级。
//
// **优先级**:轮询与运营反查是防玩家漏入账的资金链路,默认 `high`;复核传 `low`。同一商户号的
// 下一个空位,只要还有 `high` 在等,就先给 `high`(复核让路,不是轮询让路)。
// **进程内**:多实例部署时每个进程各一份闸(与 `tronThrottle` 同一取舍),不是跨进程的全局限频。
/** 同一商户号两次查单请求的最小间隔(毫秒)。 */
export const SGPAY_QUERY_MIN_INTERVAL_MS = 2_000;
export type SgpayQueryPriority = 'high' | 'low';

interface QueryLane {
  /** 上一次放行的时刻(毫秒)。 */
  lastAt: number;
  queue: { priority: SgpayQueryPriority; resolve: () => void }[];
  timer: ReturnType<typeof setTimeout> | null;
}
const queryLanes = new Map<string, QueryLane>();

function pumpLane(lane: QueryLane): void {
  if (lane.timer || lane.queue.length === 0) return;
  const wait = lane.lastAt + SGPAY_QUERY_MIN_INTERVAL_MS - Date.now();
  if (wait > 0) {
    lane.timer = setTimeout(() => { lane.timer = null; pumpLane(lane); }, wait);
    return;
  }
  const hi = lane.queue.findIndex((w) => w.priority === 'high');
  const [next] = lane.queue.splice(hi === -1 ? 0 : hi, 1);
  lane.lastAt = Date.now();
  next.resolve();
  pumpLane(lane);
}

function acquireQuerySlot(mid: string, priority: SgpayQueryPriority): Promise<void> {
  let lane = queryLanes.get(mid);
  if (!lane) { lane = { lastAt: 0, queue: [], timer: null }; queryLanes.set(mid, lane); }
  const l = lane;
  return new Promise<void>((resolve) => { l.queue.push({ priority, resolve }); pumpLane(l); });
}

/** 代收订单查询 `POST /api/v3/deposits/query`(README §4;反查按我方 order_no)。先过按商户号的间隔闸。 */
export async function sgpayQueryDeposit(
  rt: SgpayRuntime, orderNo: string, opts: { priority?: SgpayQueryPriority } = {},
): Promise<SgpayResponse> {
  await acquireQuerySlot(rt.mid, opts.priority ?? 'high');
  return post(rt, '/api/v3/deposits/query', { mid: rt.mid, order_no: orderNo }, QUERY_TIMEOUT_MS);
}

/**
 * 余额查询 `POST /api/v3/balance`(README §5)。调用方:配置面「测试连接」(默认 `high`,运营点了在等)·
 * D06 余额日快照(`fiatAdapters/sgpayQuery.ts`,传 `low`)。
 *
 * **与查单共用同一道按商户号的间隔闸**(T10c,战役「对账优化」):PRD 把 ≥ 2 秒限频写在余额那一行,
 * 文档没说余额与查单是否共用额度 —— 按共用处理最稳妥(任务卡 §1 第2条)。「测试连接」的行为只是
 * 可能多等一个间隔,请求本身不变。
 */
export async function sgpayQueryBalance(
  rt: SgpayRuntime, opts: { priority?: SgpayQueryPriority } = {},
): Promise<SgpayResponse> {
  await acquireQuerySlot(rt.mid, opts.priority ?? 'high');
  return post(rt, '/api/v3/balance', { mid: rt.mid }, QUERY_TIMEOUT_MS);
}
