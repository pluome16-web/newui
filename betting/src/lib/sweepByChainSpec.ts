// 按链待归集快照的**判定层**(PRD 2026-09-02-sweep-ops-page)。
// 无 IO、无 `server-only`(纪律 ②ᶜ);取数与落库在 `sweepByChain.ts`。
//
// 快照是全站「待归集」的**唯一展示源**(S1):新页、对账页总数、平台偿付列都读它 ——
// 不单源的话,重查刷新一处、其余两处停在昨天,「两处列得不一样」当场发生。

import type { DepositNetwork } from '@prisma/client';

/** 扫描层收集到的单链明细(金额一律 bigint 分)。 */
export interface ChainScanDetail {
  network: DepositNetwork;
  /** 本链扫描失败(RPC 挂等)—— 快照里保留上一次的数,只更新失败标记与原因 */
  failed: boolean;
  failReason?: string | null;
  /** 租户已停用这条链(存量仍归,展示打标) */
  disabled: boolean;
  /** 地址级明细(仅真收到过钱的地址;可为空数组) */
  addresses: Array<{ address: string; cents: bigint; tokens: Array<{ symbol: string; cents: bigint }> }>;
}

/** 落盘/下发的单链条目(金额转字符串 —— BigInt 不进 JSON)。 */
export interface ChainSnapshotEntry {
  network: DepositNetwork;
  /** 该链待归集合计(分,十进制字符串) */
  unsweptCents: string;
  addressCount: number;
  /** 金额最大的前 N 个地址(倒序) */
  top: Array<{ address: string; cents: string; tokens: Array<{ symbol: string; cents: string }> }>;
  /** 没进 top 的尾部:数量与合计(「另有 N 个地址合计 $X」那一句) */
  dustCount: number;
  dustCents: string;
  disabled: boolean;
  failed: boolean;
  failReason: string | null;
  /** 这条链的数是什么时刻查的(每链各自的「截至」—— 重查只刷新单链) */
  at: string;
}

export interface ChainSweepSnapshot {
  chains: ChainSnapshotEntry[];
}

export const SWEEP_TOP_N = 50;
/** 重查节流:每链 10 分钟一次(grilling 决定 4)。 */
export const RESCAN_COOLDOWN_MS = 10 * 60 * 1000;

/**
 * 单链明细 → 快照条目。top N 截断 + 尾部聚合;`at` 由调用方传入(纪律:纯层不取 Date.now)。
 *
 * ⚠️ **failed 链不在这里造 0**:扫描失败时调用方应保留旧条目、只翻 failed 标记 ——
 * 「没查到」和「没钱了」是两回事(与偿付「失败绝不当 0」同一口径)。
 * 本函数只处理扫描**成功**的明细;failed=true 的输入直接抛,防止有人把失败当成空。
 */
export function buildChainEntry(d: ChainScanDetail, at: string, topN = SWEEP_TOP_N): ChainSnapshotEntry {
  if (d.failed) throw new Error('failed 链不许构建新条目 —— 保留旧条目并翻 failed 标记(没查到 ≠ 0)');
  const sorted = [...d.addresses].filter((a) => a.cents > 0n).sort((a, b) => (b.cents > a.cents ? 1 : b.cents < a.cents ? -1 : 0));
  const top = sorted.slice(0, topN);
  const dust = sorted.slice(topN);
  const sum = (xs: Array<{ cents: bigint }>) => xs.reduce((s, x) => s + x.cents, 0n);
  return {
    network: d.network,
    unsweptCents: sum(sorted).toString(),
    addressCount: sorted.length,
    top: top.map((a) => ({
      address: a.address,
      cents: a.cents.toString(),
      tokens: a.tokens.filter((t) => t.cents > 0n).map((t) => ({ symbol: t.symbol, cents: t.cents.toString() })),
    })),
    dustCount: dust.length,
    dustCents: sum(dust).toString(),
    disabled: d.disabled,
    failed: false,
    failReason: null,
    at,
  };
}

/** 快照合计(分)。failed 链的旧数照算 —— 它是"上次查到的下界",不算比当 0 更糟。 */
export function snapshotTotalCents(snap: ChainSweepSnapshot | null): bigint {
  if (!snap) return 0n;
  return snap.chains.reduce((s, c) => {
    try { return s + BigInt(c.unsweptCents); } catch { return s; }
  }, 0n);
}

/** 单链条目合并进快照(重查只刷新一条链,其余链的数不动)。 */
export function mergeChainEntry(snap: ChainSweepSnapshot | null, entry: ChainSnapshotEntry): ChainSweepSnapshot {
  const chains = [...(snap?.chains ?? [])];
  const i = chains.findIndex((c) => c.network === entry.network);
  if (i >= 0) chains[i] = entry; else chains.push(entry);
  return { chains };
}

/** 扫描失败:保留旧条目、只翻标记;没有旧条目时造一个「查过但没查到」的条目(不是 0)。 */
export function markChainFailed(
  snap: ChainSweepSnapshot | null, network: DepositNetwork, reason: string, at: string,
): ChainSweepSnapshot {
  const chains = [...(snap?.chains ?? [])];
  const i = chains.findIndex((c) => c.network === network);
  if (i >= 0) chains[i] = { ...chains[i], failed: true, failReason: reason };
  else chains.push({ network, unsweptCents: '0', addressCount: 0, top: [], dustCount: 0, dustCents: '0', disabled: false, failed: true, failReason: reason, at });
  return { chains };
}

/** 重查节流判定。lastAt = 上次触发时刻(ISO,null = 从没查过)。 */
export function rescanVerdict(lastAt: string | null, nowMs: number): { allowed: boolean; remainSec: number } {
  if (!lastAt) return { allowed: true, remainSec: 0 };
  const last = Date.parse(lastAt);
  if (!Number.isFinite(last)) return { allowed: true, remainSec: 0 };
  const remain = last + RESCAN_COOLDOWN_MS - nowMs;
  return remain > 0 ? { allowed: false, remainSec: Math.ceil(remain / 1000) } : { allowed: true, remainSec: 0 };
}

/**
 * 快照条目 ∪ 候选链骨架(2026-09-03 实撞后加):部署首日快照还不存在,而「重查」按钮
 * 长在链行上 —— 没快照就没行、没行就没按钮,第一次永远只能等每日轮(鸡生蛋)。
 * 对快照里没有的候选链(该租户启用的 ∪ 真收过钱的)补一条 `at: null` 的骨架行:
 * 金额显示「还没查过」**而不是 0**,重查按钮照常可点。
 */
export type ChainEntryOrSkeleton = ChainSnapshotEntry | {
  network: DepositNetwork;
  /** 骨架行的标记:还没查过(与「查过但失败」「查过是 0」都不同) */
  at: null;
  disabled: boolean;
};

export function chainsWithSkeletons(
  snap: ChainSweepSnapshot | null,
  candidates: Array<{ network: DepositNetwork; disabled: boolean }>,
): ChainEntryOrSkeleton[] {
  const have = new Set((snap?.chains ?? []).map((c) => c.network));
  const skeletons = candidates.filter((c) => !have.has(c.network))
    .map((c) => ({ network: c.network, at: null as null, disabled: c.disabled }));
  return [...(snap?.chains ?? []), ...skeletons];
}

/** 反序列化(记录坏了当没查过 —— 空态比编出来的数有用)。 */
export function parseChainSnapshot(raw: string | null | undefined): ChainSweepSnapshot | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as ChainSweepSnapshot;
    if (!Array.isArray(v?.chains)) return null;
    return v;
  } catch { return null; }
}
