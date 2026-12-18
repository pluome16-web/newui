import { NETWORK_SPECS } from './networkSpec';
import { isCryptoRunNetwork } from './cryptoReconRunsViewSpec';
import type { SourceHealthVerdict } from './reconEvidenceSpec';

/**
 * **对账总览 · 数据源块 · 纯层**(T18 第②段,战役「对账优化」,PRD §5.1 T1 页 ⑤ · §2.0.4 数据源健康)。无 IO、不带 `server-only`:
 * 读层 `reconSourceList.ts`、接口、页面、单测与 E2E 读同一份。
 *
 * **健不健康只有一个判据**:`reconEvidenceSpec.sourceHealthVerdict`(经 `reconEvidence.currentSourceHealthVerdict` 组装)——
 * 成功率 < 90% 或 24 小时没成功过 → 降级(黄);从没尝试过 → 未启用(灰,不给绿)。这里只把它的三态翻成标签键,
 * **不另写阈值**(合入清单第 6 条:数据源健康页 T6c 将来也读这一份)。
 *
 * 数据源键(`ReconSourceHealth.sourceKey`)的四种拼法,拼 / 拆各自在写入方的纯层:
 * - `<网络>:SAME_SOURCE` / `<网络>:THIRD_PARTY`(`chainEvidenceSpec.sourceKeyOf` / `thirdPartySourceKeyOf`)—— 链上取数,**CHAIN 行**;
 * - `<通道>:balance`(`fiatBalanceSpec.balanceSourceKey`)—— 法币通道余额查询(D06);
 * - `sheet:<通道键>`(`reconBalanceSheetSpec.sheetSourceKey`)—— 调节表算表(D22 / D23);
 * 认不出的键原样列出(`other`),不丢 —— 缺席与故障在页面上长得一样,宁可多列一行。
 *
 * **key 原文绝不下发**:key 状态只有「已配置 / 未配置 / 来源」三样(`SourceKeyStatus`),读层只从 `custodyView` 取布尔与来源标签。
 */

export type SourceKind = 'chain_same' | 'chain_third' | 'fiat_balance' | 'sheet' | 'other';

export interface ParsedSourceKey {
  kind: SourceKind;
  /** CHAIN 行的网络枚举值;其余 `null`。 */
  network: string | null;
  /** 法币通道(`fiat_balance`)或调节表通道键(`sheet`);其余 `null`。 */
  object: string | null;
}

export function parseSourceKey(key: string): ParsedSourceKey {
  const chain = /^([A-Z][A-Z0-9_]*):(SAME_SOURCE|THIRD_PARTY)$/.exec(key);
  if (chain && isCryptoRunNetwork(chain[1])) {
    return { kind: chain[2] === 'SAME_SOURCE' ? 'chain_same' : 'chain_third', network: chain[1], object: null };
  }
  if (key.startsWith('sheet:') && key.length > 'sheet:'.length) return { kind: 'sheet', network: null, object: key.slice('sheet:'.length) };
  const bal = /^(.+):balance$/.exec(key);
  if (bal) return { kind: 'fiat_balance', network: null, object: bal[1] };
  return { kind: 'other', network: null, object: null };
}

export function isChainSource(kind: SourceKind): boolean {
  return kind === 'chain_same' || kind === 'chain_third';
}

/** 链族(TRON / EVM);不是 CHAIN 行 = `null`。 */
export function chainFamilyOf(network: string | null): 'TRON' | 'EVM' | null {
  if (!network || !isCryptoRunNetwork(network)) return null;
  return NETWORK_SPECS[network].family === 'TRON' ? 'TRON' : 'EVM';
}

/** 第三方数据源的名字:TRON 族 = TronScan,EVM 族 = Etherscan(与 `custody.tenantTronScanApiKey` / `tenantEtherscanApiKey` 一一对应)。 */
function thirdPartyName(network: string): string {
  return chainFamilyOf(network) === 'TRON' ? 'TronScan' : 'Etherscan';
}

/** 一行的名字(页面第一列)。`sheetLabel` = 调节表通道的显示名(读层用 `channelLabel` 算好传进来,没有就用通道键)。 */
export function sourceLabel(p: ParsedSourceKey, rawKey: string, sheetLabel?: string | null): string {
  switch (p.kind) {
    case 'chain_same': return `${NETWORK_SPECS[p.network as keyof typeof NETWORK_SPECS].label} · 同源节点`;
    case 'chain_third': return `${NETWORK_SPECS[p.network as keyof typeof NETWORK_SPECS].label} · 第三方(${thirdPartyName(p.network!)})`;
    case 'fiat_balance': return `${p.object} · 通道余额查询`;
    case 'sheet': return `调节表 · ${sheetLabel ?? p.object}`;
    default: return rawKey;
  }
}

/** 出处页(这个数据源喂给哪一页的结论)。 */
export function sourceHref(p: ParsedSourceKey): string | null {
  switch (p.kind) {
    case 'chain_same': case 'chain_third': return '/admin/reconciliation/crypto?tab=deposit';
    case 'fiat_balance': return '/admin/reconciliation/fiat?tab=balance';
    case 'sheet': return '/admin/reconciliation/close';
    default: return null;
  }
}

/** 排序:CHAIN 行在前(按网络、同源在第三方前),再法币余额查询,再调节表,最后认不出的。 */
const KIND_ORDER: readonly SourceKind[] = ['chain_same', 'chain_third', 'fiat_balance', 'sheet', 'other'];
export function compareSources(a: { sourceKey: string; kind: SourceKind; network: string | null }, b: { sourceKey: string; kind: SourceKind; network: string | null }): number {
  const ca = isChainSource(a.kind); const cb = isChainSource(b.kind);
  if (ca && cb && a.network !== b.network) return (a.network ?? '') < (b.network ?? '') ? -1 : 1;
  const ka = KIND_ORDER.indexOf(a.kind); const kb = KIND_ORDER.indexOf(b.kind);
  if (ka !== kb) return ka - kb;
  return a.sourceKey < b.sourceKey ? -1 : a.sourceKey > b.sourceKey ? 1 : 0;
}

// ── 健康三态 → 标签 ──────────────────────────────────────────────────────────────

export type SourceDisplay = SourceHealthVerdict['status'];

/** 标签键(词与颜色只取全后台状态词登记表 `STATUS_TAGS`;守卫:只有「健康」是绿)。 */
export const SOURCE_TAG: Record<SourceDisplay, string> = {
  healthy: 'RECON_SOURCE_HEALTHY', degraded: 'RECON_SOURCE_DEGRADED', not_enabled: 'RECON_SOURCE_NOT_ENABLED',
};

/** 7 日成功率(百分比,一位小数,向下取整 —— 89.99% 不许显示成 90.0%);没有尝试 = `null`(显示「—」,不是 0%)。 */
export function successRatePct(attempts: number, successes: number): number | null {
  if (attempts <= 0) return null;
  return Math.floor((successes * 1000) / attempts) / 10;
}

/** 失败原因:最近一次尝试不是 ok 时取来源健康表记的原文(`detail`,写入方已截到 500 字、不含密钥),没写原文就写结果分类。 */
export function failureReasonOf(health: { outcome: string; detail: string | null } | null): string | null {
  if (!health || health.outcome === 'ok') return null;
  return health.detail ?? health.outcome;
}

// ── key 状态(只有三样,不许带原文)──────────────────────────────────────────────

/** `null` = 这个数据源没有 key 这回事(同源 EVM 节点 / 法币余额查询 / 调节表)。`optional` = 不配也能跑(TronGrid 节点 key)。 */
export type SourceKeyStatus = { configured: boolean; origin: 'tenant' | 'platform' | null; optional: boolean } | null;

/** 托管视图里与 key 有关的几样(只有布尔与来源标签 —— `custodyView` 本来就不回显原文)。 */
export interface CustodyKeyFlags {
  tronApiKeySet: boolean;
  tronScanApiKeyOrigin: 'tenant' | 'platform' | null;
  etherscanApiKeyOrigin: 'tenant' | 'platform' | null;
}

/**
 * 这一行的 key 状态。第三方:来源 = `custody.tenantTronScanApiKey` / `tenantEtherscanApiKey` 这一刻解析出的来源
 * (本租户 > 平台环境变量 > 都没有,全仓只有那一份优先级,这里只读结果);TRON 族同源节点:只看本站存没存 TronGrid key(可选)。
 */
export function sourceKeyStatus(p: ParsedSourceKey, flags: CustodyKeyFlags): SourceKeyStatus {
  const fam = chainFamilyOf(p.network);
  if (p.kind === 'chain_third' && fam) {
    const origin = fam === 'TRON' ? flags.tronScanApiKeyOrigin : flags.etherscanApiKeyOrigin;
    return { configured: origin !== null, origin, optional: false };
  }
  if (p.kind === 'chain_same' && fam === 'TRON') {
    return { configured: flags.tronApiKeySet, origin: flags.tronApiKeySet ? 'tenant' : null, optional: true };
  }
  return null;
}

export function keyStatusText(k: SourceKeyStatus): string {
  if (!k) return '不适用';
  if (k.configured) return k.origin === 'platform' ? '已配置(平台默认)' : '已配置(本站)';
  return k.optional ? '未配置(可选)' : '未配置';
}

// ── 额度用量(只在 CHAIN 行)──────────────────────────────────────────────────────

export interface SourceQuota {
  /** 全扫 / 选址(`EvidenceScanPlanRecord.mode`)。 */
  mode: string;
  /** 本轮真去扫的地址数 = 计划 − 截掉。 */
  scanned: number;
  planned: number;
  truncated: number;
  /** 一轮最多扫几个地址。 */
  capacity: number;
  /** 这一路的每轮请求预算(同源行 = 同源预算,第三方行 = 第三方预算);记录里没有 = `null`。 */
  budget: number | null;
}

const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);

/**
 * 从最近一轮 `CHAIN:<网络>` 的 `ReconRun.scanPlan`(`chainEvidenceSpec.EvidenceScanPlanRecord`)取额度用量。
 * 不是 CHAIN 行、没有记录、形状认不出 → `null`(页面写「—」,不猜)。
 */
export function quotaOfScanPlan(kind: SourceKind, scanPlan: unknown): SourceQuota | null {
  if (!isChainSource(kind) || !scanPlan || typeof scanPlan !== 'object') return null;
  const r = scanPlan as Record<string, unknown>;
  const planned = num(r.planned); const truncated = num(r.truncated);
  const cap = r.capacity && typeof r.capacity === 'object' ? (r.capacity as Record<string, unknown>) : null;
  const capacity = cap ? num(cap.capacity) : null;
  if (planned === null || truncated === null || capacity === null || typeof r.mode !== 'string') return null;
  const budget = cap ? num(kind === 'chain_same' ? cap.sameSourceBudget : cap.thirdPartyBudget) : null;
  return { mode: r.mode, scanned: Math.max(0, planned - truncated), planned, truncated, capacity, budget };
}

export function quotaText(q: SourceQuota | null): string {
  if (!q) return '—';
  const cut = q.truncated > 0 ? `,截掉 ${q.truncated}` : '';
  const budget = q.budget !== null ? `· 每轮请求预算 ${q.budget}` : '';
  return `上一轮扫 ${q.scanned} / 计划 ${q.planned} 个地址(容量 ${q.capacity}${cut})${budget}`;
}
