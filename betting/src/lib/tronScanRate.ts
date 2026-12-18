/**
 * TronScan 的**请求节流**(战役「对账优化」T7b,独立于同源 TronGrid 的 `tronRate.ts`)。
 *
 * PRD §2.2.1 要求第三方数据源**不共用**扫链/同源取数的节流闸(独立性)——本文件是
 * 单独一份，不 import `tronRate.ts`，也不被它 import。
 *
 * ── 数值来源:**没有找到能访问的官方限频文档**(`docs.tronscan.org` 对本会话的抓取
 * 工具返回 403,已在 `verify/t7b/字段对照表.md` §3 如实记录)。这里的间隔**照抄同源
 * TronGrid 已在生产验证过的节奏**(`TRON_MIN_GAP_MS` = 1200ms,见 `tronRate.ts`)作为
 * 保守默认——不是官方数字,是"拿不到文档时选一个已知不会更激进的量级"。
 * 等主网实测撞到限频错误,或 PO/后续会话找到官方文档,再回来调整默认值。
 *
 * ── T7d(D-557)起可配置 ──────────────────────────────────────────────────
 * 间隔改由 env `TRONSCAN_MIN_GAP_MS` 配置(升级付费套餐后调小),**不配 = 1200ms**,与改前逐字相同;
 * 读取与校验(正整数、50–60000ms,填错回落默认并由取数 sweep 发告警)在 `chainEvidenceRateConfig.ts`,
 * 每次调用现读。同源 TronGrid 的 `TRON_MIN_GAP_MS`(`tronRate.ts`)与充值扫链共用,**不在此列、不改**。
 */

import { chainEvidenceRate } from './chainEvidenceRateConfig';

let lastCallAt = 0;

/** 等到「距上次调用已过 env `TRONSCAN_MIN_GAP_MS`(默认 1200ms)」为止。进程内串行,与 TronGrid 的节流闸互不影响。 */
export async function tronScanThrottle(): Promise<void> {
  const wait = lastCallAt + chainEvidenceRate('TRONSCAN_MIN_GAP_MS') - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCallAt = Date.now();
}

/** 测试用:清掉节流状态。 */
export function _resetTronScanThrottleForTest(): void { lastCallAt = 0; }
