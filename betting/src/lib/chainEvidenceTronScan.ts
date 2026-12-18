import 'server-only';
import type { DepositNetwork } from '@prisma/client';
import type { TokenConfig } from './networks';
import { tronScanThrottle } from './tronScanRate';

/**
 * **链上独立取数 · TRON 第三方(TronScan)IO 层**(战役「对账优化」T7b)。`server-only`。
 *
 * ── 独立性边界 ────────────────────────────────────────────────────────────
 * 与 `chainEvidence.ts` 同一条红线:不 import `src/integrations/chainWatcher.ts`,
 * 不读 `ChainCursor` / `tron-sweep:*` / `watchUntil`。本文件只做一件事——打 TronScan
 * 公共 API,把响应逐字段映射成**与同源 `chainEvidence.ts` 写入 `ReconObservation.raw`
 * 完全相同的形状**(字段对照见 `docs/campaigns/2026-09-02-对账优化/verify/t7b/字段对照表.md`,
 * 写代码前先实测核对过,不是凭文档转述)。
 *
 * ── 为什么按地址一次拉"全部代币"、不按配置的代币逐个查(D-523/D-494 清单外代币)────────
 * 同源(`chainEvidence.ts`)按**配置的代币逐个**查(TronGrid 单次请求只认一个 `contract_address`),
 * 天生看不见清单外的代币转账。第三方要补的正是这个盲区(任务卡 §2 第 4 条:「第三方按地址查
 * 全部代币转账」),所以本文件**不传 `trc20Id`**,一次拉这个地址收到/付出的全部 TRC20 转账,
 * 拿到之后**在本地**按 `contract_address` 对照配置的代币列表分类:
 *   · 在列表里的 → 映射成与同源逐字段一致的形状(不加任何额外键);
 *   · 不在列表里的 → 同一份形状**之外**再加一个 `{ outsideTokenList: true }`(D-494 ⑦)。
 * 这不影响"两源同一笔转账形状一致"这条核心断言——清单内代币的形状不受这个决定影响,
 * 清单外代币本来就没有同源那一份可比对(同源从不查它)。
 *
 * ── 开放风险(如实记录,见字段对照表 §2)────────────────────────────────────
 * 匿名(无 key)测试观察到 TronScan 公共端点的地址 / 时间窗过滤参数(`relatedAddress` /
 * `start_timestamp` / `end_timestamp`)疑似不生效——返回的是与筛选条件无关的全局最新流。
 * 真实 key 下是否正常已在主网实测里验证(见 `verify/t7b/主网实测.md`)。为不把这个不确定性
 * 带进"两源同一笔转账形状一致"这条核心断言,本文件加了一道**客户端时间窗兜底**(按
 * `block_ts` 再筛一遍)——这不改变收下的每一行的字段形状,只影响"收不收这一行"。
 *
 * ── 执行结果过滤(D-528 第①段第二轮,退回项 2)────────────────────────────────
 * 同源 TronGrid 走的是**事件接口**(TRC20 `Transfer` 事件只在执行成功时才会 emit),结构上不
 * 可能收到失败/回滚的交易;TronScan 这个端点走的是**交易列表**接口,不受这条结构性保证约束,
 * 需要自己按执行结果过滤,否则第三方会多收一笔链上并未真正发生的转账,下游误报「链上有、
 * 我方无」或出款对不上。**以实测响应为准,不是假设**——2026-09-27 用真实 key 对一个活跃地址
 * 抽样 2000 行(`investigate-exec-result.ts`,见字段对照表 §3):每一行都带 `contractRet` 字段
 * (0 行缺失),抽样里全部 `contractRet: "SUCCESS"`(TRON 协议侧该字段的已知取值还包括
 * `REVERT`/`OUT_OF_ENERGY`/`OUT_OF_TIME` 等——抽样没覆盖到不代表不存在,过滤逻辑仍按"存在
 * 就必须等于 SUCCESS 才收"实现,不因抽样只见过 SUCCESS 就简化掉判断)。因此:
 *   · `contractRet` 缺失 → 整个地址判「翻页未完/核不了」,**不默认当成功**(与下面 tokenInfo
 *     缺字段同一处理模式);
 *   · `contractRet` 存在但不是 `"SUCCESS"` → 这一行跳过,不写观测,不计入 incomplete。
 *
 * ── 「刚上链尚未固化」不需要本文件另加缓冲(D-528 第①段第二轮,退回项 2 第二点)────────
 * 去掉 `confirm=true` 之后,新到的行不再被 TronScan 自己的入库延迟挡住,但换来一个新问题:
 * 一个窗口终点非常接近"此刻"的窗口,即使翻到了 TronScan 当前能吐出的所有行,也不能保证
 * "此刻"之后几分钟内不会再有新行补录进来。**这道闸不在本文件,在 `chainEvidenceSpec.ts` 的
 * `windowVerdict`**:`chainEvidence.ts` 把 TronGrid 的链头时间 `headAt` 同时传给同源和第三方
 * 两条判定分支(`tpVerdict = windowVerdict({ headAt, windowEnd: end, ... })`),`windowVerdict`
 * 已经有 `FULLY_SYNCED_BUFFER_MS`(1 小时)这条门槛——窗口终点距链头不足 1 小时就判「核不了
 * (节点未追上)」,不管取数来自哪个源。1 小时是刻意选的一个远大于"TronScan 入库延迟"量级的
 * 值(该延迟实测在分钟级),不是精确匹配 TronScan 自己的延迟,而是给两个独立数据源共用同一条
 * 宽松到足够安全的门槛,避免为第三方另起一套阈值造成"两条线各判各的"。
 */

/** 目标形状——**必须**与 `chainEvidence.ts` 里的同源 `TronTransferRow` 逐字段一致。 */
export interface TronTransferRow {
  transaction_id: string;
  token_info: { symbol: string; address: string; decimals: number; name: string };
  block_timestamp: number;
  from: string;
  to: string;
  type: string;
  value: string;
}

/** 清单外代币的观测——同源形状之外只多这一个键(D-494 ⑦)。 */
export interface TronTransferRowMaybeOutsideList extends TronTransferRow {
  outsideTokenList?: true;
}

interface TronScanTransferItem {
  transaction_id?: string;
  from_address?: string;
  to_address?: string;
  contract_address?: string;
  quant?: string;
  block_ts?: number;
  event_type?: string;
  tokenInfo?: { tokenAbbr?: string; tokenName?: string; tokenDecimal?: number };
  /** 执行结果(实测字段名,见文件头「执行结果过滤」)。`"SUCCESS"` 才是真正发生的转账。 */
  contractRet?: string;
}

export interface FetchTronScanResult {
  transfers: TronTransferRowMaybeOutsideList[];
  drained: boolean;
  incompleteDetail: string | null;
}

/** 每页条数(TronScan `token_trc20/transfers` 实测支持的 `limit`/`start` 偏移分页)。 */
const TRONSCAN_PAGE_LIMIT = 50;
/** 翻页上限,与同源 `TRON_MAX_PAGES` 同量级,独立登记(不 import 那一份,避免耦合)。 */
const TRONSCAN_MAX_PAGES = 100;

function tronScanApiBase(network: DepositNetwork): string {
  // Nile 测试网走独立 env(与 `TRONGRID_URL_NILE` 同一惯例),E2E 本地桩在 import 前设置它。
  if (network === 'NILE') return process.env.TRONSCAN_API_BASE_NILE || 'https://nileapi.tronscan.org/api';
  return process.env.TRONSCAN_API_BASE || 'https://apilist.tronscanapi.com/api';
}

/**
 * 单个地址,把窗口内**全部代币**的转账翻到底(收付两向都要——`relatedAddress` 按官方参数
 * 惯例过滤"该地址作为发送方或接收方",不带 `only_to`,收付两向都要)。
 * `configuredTokens` 只用来判断"这一笔是不是清单外代币",**不用来过滤请求**。
 *
 * ⚠️ **不带 `confirm=true`,这是主网只读实测(D-523 §8)实测出来的一个真 bug,不是没写**——
 * 写代码时以为它与同源 `only_confirmed=true` 同一口径(见字段对照表.md,当时只匿名测过
 * 有没有这个参数、没测过带这个参数会怎样),真实带 key 主网实测发现:TronScan 把
 * `confirm=true` 理解成"只要 `confirmed` 字段字面值为 true 的行",而**新发生、刚成功上链
 * 的转账在 TronScan 自己的入库延迟里长期是 `confirmed:false`**(与链上 `contractRet:SUCCESS`
 * 无关,是 TronScan 自己另一套确认状态)——带这个参数会把几乎所有真实新转账全部过滤掉,
 * 对一个已验证活跃的地址(2 天窗口)从 50 条掉到 0 条。去掉这个参数后恢复正常
 * (数据见 `docs/campaigns/2026-09-02-对账优化/verify/t7b/主网实测.md`)。
 */
export async function fetchTronScanTransfersForAddress(
  network: DepositNetwork, apiKey: string, address: string, configuredTokens: readonly TokenConfig[],
  windowStartMs: number, windowEndMs: number, budget: { remaining: number },
): Promise<FetchTronScanResult> {
  const base = tronScanApiBase(network);
  const headers: Record<string, string> = { 'TRON-PRO-API-KEY': apiKey };
  const listedContracts = new Set(configuredTokens.map((t) => t.contract));
  const transfers: TronTransferRowMaybeOutsideList[] = [];
  let start = 0;
  for (let page = 0; page < TRONSCAN_MAX_PAGES; page++) {
    if (budget.remaining <= 0) return { transfers, drained: false, incompleteDetail: `${address}(预算用尽)` };
    budget.remaining--;
    await tronScanThrottle();
    const url = `${base}/token_trc20/transfers?limit=${TRONSCAN_PAGE_LIMIT}&start=${start}`
      + `&relatedAddress=${encodeURIComponent(address)}`
      + `&start_timestamp=${windowStartMs}&end_timestamp=${windowEndMs}`;
    let res: Response;
    try {
      res = await fetch(url, { headers });
    } catch (e) {
      return { transfers, drained: false, incompleteDetail: `${address}(请求失败:${e instanceof Error ? e.message.slice(0, 80) : String(e)})` };
    }
    if (!res.ok) return { transfers, drained: false, incompleteDetail: `${address}(HTTP ${res.status})` };
    const json = await res.json() as { token_transfers?: TronScanTransferItem[] };
    const rows = json.token_transfers ?? [];
    for (const r of rows) {
      // 客户端时间窗兜底(见文件头「开放风险」)——只影响收不收这一行,不改变收下的字段形状。
      if (typeof r.block_ts !== 'number' || r.block_ts < windowStartMs || r.block_ts > windowEndMs) continue;
      // 执行结果过滤(见文件头「执行结果过滤」)——字段缺失判整个地址「翻页未完」,不默认当成功;
      // 字段存在但不是 SUCCESS 的行直接跳过(不写观测,也不算 incomplete——这行不是"取不到",
      // 是"取到了、判定为没有真正发生")。
      if (r.contractRet === undefined) {
        return { transfers, drained: false, incompleteDetail: `${address}(TronScan 响应缺执行结果字段 contractRet)` };
      }
      if (r.contractRet !== 'SUCCESS') continue;
      // **必须四个 tokenInfo 子字段齐全才收**——缺任何一个就不拿本地 token 配置去顶替
      // (字段对照表 §1 的结论:顶替 = 编造一个可能与这笔转账实际不符的值)。
      if (!r.transaction_id || !r.from_address || !r.to_address || !r.contract_address
        || typeof r.quant !== 'string' || !r.event_type
        || !r.tokenInfo || typeof r.tokenInfo.tokenAbbr !== 'string'
        || typeof r.tokenInfo.tokenName !== 'string' || typeof r.tokenInfo.tokenDecimal !== 'number') {
        return { transfers, drained: false, incompleteDetail: `${address}(TronScan 响应缺字段,与字段对照表要求不符)` };
      }
      const row: TronTransferRowMaybeOutsideList = {
        transaction_id: r.transaction_id,
        token_info: {
          symbol: r.tokenInfo.tokenAbbr,
          address: r.contract_address,
          decimals: r.tokenInfo.tokenDecimal,
          name: r.tokenInfo.tokenName,
        },
        block_timestamp: r.block_ts,
        from: r.from_address,
        to: r.to_address,
        type: r.event_type,
        value: r.quant,
      };
      if (!listedContracts.has(r.contract_address)) row.outsideTokenList = true;
      transfers.push(row);
    }
    if (rows.length < TRONSCAN_PAGE_LIMIT) return { transfers, drained: true, incompleteDetail: null };
    start += TRONSCAN_PAGE_LIMIT;
  }
  return { transfers, drained: false, incompleteDetail: `${address}(超过分页上限 ${TRONSCAN_MAX_PAGES})` };
}
