// 充值扫链的「空闲推进」与「落后时长」口径(PRD docs/prd/2026-09-13-deposit-scan-idle-cursor-and-lag.md)。
//
// 无 IO、无 server-only:扫链(chainWatcher)、服务状况(serviceHealth)、资金对账接口与页面
// 四处共用。**判定只有这一份** —— 各算一遍的形态是「服务状况卡说落后 40 分钟变红,
// 对账页那条链写着落后 3 分钟」,两处代码单看都对。

/** 落后到这个秒数,服务状况卡变黄。PO 2026-09-13 定。 */
export const LAG_WARN_SEC = 5 * 60;
/** 落后到这个秒数,服务状况卡变红。PO 2026-09-13 定。 */
export const LAG_DOWN_SEC = 30 * 60;

export type LagStatus = 'up' | 'warn' | 'down';

/**
 * EVM 链**零热地址**时,游标该写成多少。`null` = 不写。
 *
 * - 原游标为 0(从没扫过)→ 不写:第一个热地址出现时本来就从链头开扫,别替它建行;
 * - 否则跟到「链头 − 确认数」,**只进不退**。
 *
 * 调用方必须**先读链头、再读热地址**:读地址那一刻之后才变热的地址,变热之后才发生的转账
 * 只可能落在比先读到的链头更晚的块里,下一轮从 `链头 − 确认数 + 1` 开扫覆盖得到。
 */
export function idleCursorTarget(cursor: number, head: number, confirmations: number): number | null {
  if (cursor <= 0) return null;
  return Math.max(cursor, head - confirmations);
}

/** EVM:扫描成功那一刻落后多少秒。按登记的出块间隔估算(不为此多调 RPC)。 */
export function evmLagSeconds(head: number, cursor: number, blockSeconds: number): number {
  return Math.max(0, Math.round((head - cursor) * blockSeconds));
}

/** 某条链**此刻**落后多少秒;`null` = 没有读数。 */
export function chainLagSeconds(args: {
  family: 'EVM' | 'TRON';
  /** EVM:最近一次扫描成功时记下的秒数与测量时刻 */
  lagSeconds: number | null;
  lagMeasuredAt: Date | null;
  /** 波场:游标行最后一次写入 = 上一趟完整扫完的时刻 */
  cursorUpdatedAt: Date | null;
  nowMs: number;
}): number | null {
  if (args.family === 'TRON') {
    if (!args.cursorUpdatedAt) return null;
    return Math.max(0, Math.floor((args.nowMs - args.cursorUpdatedAt.getTime()) / 1000));
  }
  if (args.lagSeconds === null || !args.lagMeasuredAt) return null;
  // 记下的数 + 距测量已经过去的时间:报错那几轮不刷新读数,落后会自然涨上去。
  return args.lagSeconds + Math.max(0, Math.floor((args.nowMs - args.lagMeasuredAt.getTime()) / 1000));
}

export function classifyLag(seconds: number): LagStatus {
  return seconds < LAG_WARN_SEC ? 'up' : seconds < LAG_DOWN_SEC ? 'warn' : 'down';
}

const RANK = { na: 0, up: 1, warn: 2, down: 3 } as const;
type AnyStatus = keyof typeof RANK;

/** 两个状态取更坏的那个。 */
export function worseStatus<T extends AnyStatus>(a: T, b: T): T {
  return RANK[a] >= RANK[b] ? a : b;
}

/** 多条链里落后最多的那条;全都没有读数返回 null。 */
export function worstChainLag<R extends { label: string; seconds: number | null }>(rows: R[]): { label: string; seconds: number } | null {
  let worst: { label: string; seconds: number } | null = null;
  for (const r of rows) {
    if (r.seconds === null) continue;
    if (!worst || r.seconds > worst.seconds) worst = { label: r.label, seconds: r.seconds };
  }
  return worst;
}

/** 落后时长说成人话。 */
export function humanizeLag(seconds: number): string {
  if (seconds < 60) return '不足 1 分钟';
  const min = Math.floor(seconds / 60);
  if (min < 60) return `${min} 分钟`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
}

/** 资金对账页各链那一行的说法。不足 1 分钟说「跟上了」,别写成「落后不足 1 分钟」这种让人多想一下的话。 */
export function lagPhrase(seconds: number): string {
  return seconds < 60 ? '已跟上链头' : `落后约 ${humanizeLag(seconds)}`;
}

/** 服务状况卡上的状态标签(只在落后导致变黄 / 变红时用)。 */
export function lagStatusLabel(seconds: number, chainLabel: string): string {
  return `落后 ${humanizeLag(seconds)} · ${chainLabel}`;
}
