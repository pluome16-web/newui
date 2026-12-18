/**
 * 不明来款 · 认领与在途汇总的**判定纯层**(T12a,战役「对账优化」,PRD §4.6.1 · 台账 D-583 / D-586)。
 * 无 IO、不带 `server-only`:认领执行层(`manualDepositRun.ts`)、差错台只读接口(`reconExceptionInflow.ts`)、
 * 抽屉页面都读这一份 —— 「这张单的链上快照里哪几项承重」只在这里判一次。
 *
 * ── 为什么金额 / 代币 / 哈希只从快照取 ─────────────────────────────────────────
 * 认领 = 运营**只选玩家**,钱数、币种、哪笔链上转账全部取自 D01 建单时写下的链上快照(`theirsSnapshot`,
 * 即取数层那条观测归一化后的事实)。运营能手填的只有「给谁」和「为什么」—— 与手工补记(金额、哈希全由人填)
 * 不是同一档风险,这是 PO 定「≤ 上限跟总开关走」的前提(D-586)。
 */

export type InflowClaimFacts = {
  network: string;
  txHash: string;
  logIndex: number;
  from: string;
  to: string;
  tokenSymbol: string;
  tokenContract: string | null;
  decimals: number;
  valueBaseUnits: bigint;
};

export type InflowClaimFactsResult = { ok: true; facts: InflowClaimFacts } | { ok: false; reason: string };

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

/**
 * `D01:unidentified_inflow:<网络>:<txHash>:<logIndex>`(`cryptoReconSpec.d01DedupeKeyForChainFact`)里取网络。
 * T12a 之前建的单快照里没有 `network`,只能从事实键回推;之后建的单快照里直接有,优先用快照。
 */
export function networkFromInflowDedupeKey(dedupeKey: string): string | null {
  const m = /^D01:unidentified_inflow:([A-Z_]+):/.exec(dedupeKey);
  return m ? m[1] : null;
}

/**
 * 从差错单取出认领要用的链上事实。缺任何一项承重字段 → 拒绝并说清缺什么(不猜、不回落)。
 * · 只认 D01(加密)的不明来款:法币无主行走 `suspense`,一期不做认领;
 * · 没有日志位(`logIndex`)的退化事实不许认领 —— 同一笔交易里可能有多笔转账,定位不到是哪一笔;
 * · 代币符号 / 精度缺失(清单外代币、TRON 侧 `token_info` 没给)不许认领 —— 错币识别在 T8f。
 */
export function inflowClaimFactsOf(row: {
  kind: string; dimension: string; dedupeKey: string; theirsSnapshot: unknown;
}): InflowClaimFactsResult {
  if (row.kind !== 'unidentified_inflow') return { ok: false, reason: '只有「不明来款」单可以认领给玩家' };
  if (row.dimension !== 'D01') return { ok: false, reason: '法币不明来款一期不支持认领(只支持加密充值链上勾对发现的不明来款)' };
  const s = (row.theirsSnapshot && typeof row.theirsSnapshot === 'object' && !Array.isArray(row.theirsSnapshot))
    ? row.theirsSnapshot as Record<string, unknown> : {};
  const network = str(s.network) ?? networkFromInflowDedupeKey(row.dedupeKey);
  if (!network) return { ok: false, reason: '差错单快照里查不到是哪条链,无法认领' };
  const txHash = str(s.txHash);
  if (!txHash) return { ok: false, reason: '差错单快照里没有交易哈希,无法认领' };
  const logIndex = s.logIndex;
  if (typeof logIndex !== 'number' || !Number.isInteger(logIndex) || logIndex < 0) {
    return { ok: false, reason: '这笔链上转账缺日志位(logIndex),定位不到是交易里的哪一笔,不能认领' };
  }
  const tokenSymbol = str(s.tokenSymbol);
  const decimals = s.decimals;
  if (!tokenSymbol || typeof decimals !== 'number' || !Number.isInteger(decimals) || decimals < 0) {
    return { ok: false, reason: '差错单快照里查不到代币或代币精度(可能是清单外代币),不能认领' };
  }
  const rawValue = typeof s.valueBaseUnits === 'bigint' ? s.valueBaseUnits.toString() : str(s.valueBaseUnits);
  if (!rawValue || !/^\d+$/.test(rawValue)) return { ok: false, reason: '差错单快照里的链上金额缺失或格式不对,不能认领' };
  const valueBaseUnits = BigInt(rawValue);
  if (valueBaseUnits <= 0n) return { ok: false, reason: '链上金额为 0,没有可认领的钱' };
  const to = str(s.to);
  if (!to) return { ok: false, reason: '差错单快照里没有收款地址,不能认领' };
  return {
    ok: true,
    facts: {
      network, txHash: txHash.toLowerCase(), logIndex, from: str(s.from) ?? '', to,
      tokenSymbol, tokenContract: str(s.tokenContract), decimals, valueBaseUnits,
    },
  };
}

/**
 * 审批期间「批的是内容」:提交时给审批人看的那份链上金额 / 代币,与执行这一刻差错单上的快照比一次。
 * 不等 → 这张申请作废(D01 复现时证据变了会改写快照 —— 审的是 A、入的是 B 是最坏的形态)。
 */
export function inflowClaimSnapshotChanged(
  submitted: { baseUnits?: string; tokenSymbol?: string; txHash?: string },
  now: InflowClaimFacts,
): boolean {
  if (submitted.baseUnits !== undefined && submitted.baseUnits !== now.valueBaseUnits.toString()) return true;
  if (submitted.tokenSymbol !== undefined && submitted.tokenSymbol !== now.tokenSymbol) return true;
  if (submitted.txHash !== undefined && submitted.txHash.toLowerCase() !== now.txHash) return true;
  return false;
}

// ── 给 T15 的只读汇总:在途入 · 不明来款 ──────────────────────────────────────────

export interface InflowSummaryInputRow {
  tenantId: string;
  dedupeKey: string;
  theirsSnapshot: unknown;
  diffMinor: bigint | null;
  diffUsdCents: bigint | null;
  diffUnit: string | null;
  parkedSince: Date | null;
}

export interface InflowSummaryBucket {
  tenantId: string;
  /** 取不到网络的存量单记为 `'UNKNOWN'`(不丢行 —— 丢了就少算在途)。 */
  network: string;
  /** 代币;存量单没有金额时为 `'UNKNOWN'`。 */
  token: string;
  /** 未挂账那一部分:张数 · 代币最小单位合计 · 美元分合计(美元分换算不了的单只计张数,另计 `usdMissingCount`)。 */
  openCount: number;
  openMinor: bigint;
  openUsdCents: bigint;
  /** 挂账中那一部分(单列,T15 要能分开看)。 */
  parkedCount: number;
  parkedMinor: bigint;
  parkedUsdCents: bigint;
  /** 没有金额(存量单)或美元分换算不了的张数 —— 合计里没算进去,调用方要把这个数摆出来,不能当 0。 */
  amountMissingCount: number;
}

/**
 * 未关闭不明来款单 → 按「租户 × 网络 × 代币」汇总(T15 直接调 `reconExceptionInflow.unidentifiedInflowSummary`,
 * 不自己再算一遍;判定口径只有这一份)。输入必须已是「未关闭」的单(状态过滤在 IO 层,口径 `UNCLOSED_RECON_EXCEPTION_STATUSES`)。
 */
export function summarizeUnidentifiedInflows(rows: readonly InflowSummaryInputRow[]): InflowSummaryBucket[] {
  const buckets = new Map<string, InflowSummaryBucket>();
  for (const r of rows) {
    const snap = (r.theirsSnapshot && typeof r.theirsSnapshot === 'object' && !Array.isArray(r.theirsSnapshot))
      ? r.theirsSnapshot as Record<string, unknown> : {};
    const network = str(snap.network) ?? networkFromInflowDedupeKey(r.dedupeKey) ?? 'UNKNOWN';
    const token = r.diffUnit ?? str(snap.tokenSymbol) ?? 'UNKNOWN';
    const key = `${r.tenantId}::${network}::${token}`;
    let b = buckets.get(key);
    if (!b) {
      b = {
        tenantId: r.tenantId, network, token,
        openCount: 0, openMinor: 0n, openUsdCents: 0n, parkedCount: 0, parkedMinor: 0n, parkedUsdCents: 0n, amountMissingCount: 0,
      };
      buckets.set(key, b);
    }
    const missing = r.diffMinor === null || r.diffUsdCents === null;
    if (missing) b.amountMissingCount++;
    if (r.parkedSince) {
      b.parkedCount++;
      if (!missing) { b.parkedMinor += r.diffMinor!; b.parkedUsdCents += r.diffUsdCents!; }
    } else {
      b.openCount++;
      if (!missing) { b.openMinor += r.diffMinor!; b.openUsdCents += r.diffUsdCents!; }
    }
  }
  return [...buckets.values()].sort((a, b) => (a.tenantId + a.network + a.token).localeCompare(b.tenantId + b.network + b.token));
}
