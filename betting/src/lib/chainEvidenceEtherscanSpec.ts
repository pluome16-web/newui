import type { DepositNetwork } from '@prisma/client';

/**
 * **链上独立取数 · EVM 第三方(Etherscan V2)判定纯层**(战役「对账优化」T7b 第②段)。
 * 无 IO,不带 `server-only`——IO 层 `chainEvidenceEtherscan.ts` 只把这里的结论付诸执行,
 * 单测直接钉这里(与 `chainEvidenceSpec.ts` 同一条纪律)。
 *
 * 实测依据与原始日志:`docs/campaigns/2026-09-02-对账优化/verify/t7b/字段对照表.md`
 * 第②段 · `verify/t7b/字段实测-seg2.log`。
 */

/**
 * Etherscan V2 用 `chainid` 区分链(`docs.etherscan.io/supported-chains`:三条的 Free Tier 均为 Yes)。
 * 没登记的网络 = 第三方取不了(能力声明为「已实现」却没登记会被单测红)。
 */
export const ETHERSCAN_CHAIN_IDS: Partial<Record<DepositNetwork, number>> = {
  ETHEREUM: 1,
  ARBITRUM: 42161,
  ARBITRUM_SEPOLIA: 421614,
};

export function etherscanChainId(network: DepositNetwork): number | null {
  return ETHERSCAN_CHAIN_IDS[network] ?? null;
}

/**
 * 单次请求的条数(`page=1&offset=1000`)。文档没写单次上限;实测 `offset=1000` 返回恰好 1000 行,
 * `page × offset > 10000` 报 "Result window is too large"。**返回 ≥ 这个数 = 撞上限**,按块对半切,
 * 不翻页(翻页依赖对方排序稳定,排序不稳会漏行或重行)。
 */
export const ETHERSCAN_RESULT_CAP = 1000;

// 每个 key 两次请求的最小间隔不在这里:T7d(D-557)起改由 env `ETHERSCAN_MIN_GAP_MS` 配置,
// 默认仍是 400ms(Free 档 3 次/秒 → 2.5 次/秒),读取与校验在 `chainEvidenceRateConfig.ts`。

/**
 * 闭区间 `[a, b]` 对半:`[a, m]` + `[m+1, b]`,`m = ⌊(a+b)/2⌋`。实测 `fromBlock`/`toBlock` 两端都是闭的,
 * 所以两段并集恰为原区间、交集为空——不漏块、不重块。`a === b`(单块)时切不动,返回 `null`。
 */
export function splitBlockRange(a: number, b: number): [[number, number], [number, number]] | null {
  if (a >= b) return null;
  const m = Math.floor((a + b) / 2);
  return [[a, m], [m + 1, b]];
}

/** Etherscan `getLogs` 单行(只列本卡用到的键)。 */
export interface EtherscanLogRow {
  address?: unknown;
  topics?: unknown;
  data?: unknown;
  blockNumber?: unknown;
  logIndex?: unknown;
  transactionHash?: unknown;
}

export type EtherscanResponseVerdict =
  | { kind: 'rows'; rows: EtherscanLogRow[] }
  /** 撞条数上限,或对方说"区间太大 / 查询超时"——对半切再查。 */
  | { kind: 'tooLarge' }
  /** 其余一切(限频、key 无效、响应格式不认识)——这个地址本轮取不全。 */
  | { kind: 'error'; reason: string };

/**
 * 把一次 `getLogs` 响应分成三类。实测形状(日志 §3 §7 §8):
 * · 有数据:`{ status: "1", message: "OK", result: [...] }`;
 * · 没数据:`{ status: "0", message: "No records found", result: [] }`——**不是错**;
 * · 区间太大:`{ status: "0", message: "Query Timeout occured. Please select a smaller result dataset" }`;
 * · 其余 `status: "0"`(限频 / key 无效 / 结果窗太大 …)一律当失败,原因交给调用方脱敏后记。
 */
export function classifyEtherscanResponse(json: unknown): EtherscanResponseVerdict {
  if (!json || typeof json !== 'object') return { kind: 'error', reason: '响应不是 JSON 对象' };
  const j = json as { status?: unknown; message?: unknown; result?: unknown };
  const message = typeof j.message === 'string' ? j.message : '';
  const resultText = typeof j.result === 'string' ? j.result : '';
  if (Array.isArray(j.result) && (j.status === '1' || (j.status === '0' && /no records found/i.test(message)))) {
    const rows = j.result as EtherscanLogRow[];
    return rows.length >= ETHERSCAN_RESULT_CAP ? { kind: 'tooLarge' } : { kind: 'rows', rows };
  }
  if (/timeout|smaller result/i.test(`${message} ${resultText}`)) return { kind: 'tooLarge' };
  // **不在这里截断**:截断必须发生在脱敏之后,否则 key 被从中间切开时,前半截躲过替换留在文本里。
  return { kind: 'error', reason: `${message || '未知错误'}${resultText ? `:${resultText}` : ''}` };
}

/**
 * **key 不外泄(D-523 第 7 条,承重)**:Etherscan 的 key 在查询参数里,任何要落库 / 打印的文本
 * 先过这里——去掉 `apikey=` 参数值,并把 key 原文(若混进了别处,比如对方把请求回显在错误里)
 * 整段替换掉。**只在这一个函数里做**,别处不各写一份。
 */
export function redactEtherscanSecret(text: string, apiKey: string): string {
  let out = text.replace(/apikey=[^&\s"'<>]*/gi, 'apikey=<已隐去>');
  if (apiKey) out = out.split(apiKey).join('<已隐去>');
  return out;
}

/** 十六进制数量:Etherscan 把 0 编成 `"0x"`(实测,Arbitrum 65 行里 28 行),按 0 解析。非法 → `null`。 */
export function parseHexQuantity(v: unknown): number | null {
  if (typeof v !== 'string' || !/^0x[0-9a-fA-F]*$/.test(v)) return null;
  if (v === '0x') return 0;
  const n = Number(BigInt(v));
  return Number.isSafeInteger(n) ? n : null;
}
