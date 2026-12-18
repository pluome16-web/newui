/**
 * 对账数据接入层 · 判定纯层(T6ab 第②段,战役「对账优化」)。无 IO、不带 `server-only` ——
 * 服务层 `reconEvidence.ts`、以后的健康页(T6c)都读这一份,不许各自另判一遍。
 *
 * PRD `docs/prd/2026-09-22-reconciliation-system.md` §2.0.4 数据源健康。
 *
 * 本文件装两件事:
 * ① `tenantDayStr` —— 把一个时刻按租户时区折成 `YYYY-MM-DD`(`ReconSourceDaily.day` /
 *   `ReconObservation.windowDate` 等字段的统一口径,复用 `tenantWallTime.instantToWall`,
 *   不再另写一套"取年月日"的逻辑)。
 * ② `sourceHealthVerdict` —— §2.0.4「数据源健不健康」的唯一判据:
 *   从没尝试过 → 「未启用」,不给绿;尝试过但从没成功过,或最近一次成功已超 24 小时,
 *   或近 7 日成功率低于 90% → 黄(降级);否则绿(健康)。
 */
import { instantToWall } from './tenantWallTime';
import { DomainError } from './domainError';

/**
 * 「不该发生的内部不变量」——调用方传进来的 `Date` 本身就是坏的(不是业务拒绝),
 * 继承 `DomainError` 只是为了不撞裸抛错基线锁(`test/bareThrowBaseline.test.ts`),
 * 这条路径不面向玩家/运营展示消息。
 */
export class ReconEvidenceSpecError extends DomainError {}

/** 把一个时刻按租户时区折成 `YYYY-MM-DD`。取不出有效时刻时抛错(不返回一个假日期)。 */
export function tenantDayStr(at: Date, tzOffsetMin: number): string {
  const w = instantToWall(at, tzOffsetMin);
  if (!w) throw new ReconEvidenceSpecError(`tenantDayStr: 无法解析的时刻 ${String(at)}`);
  return `${w.year}-${String(w.month).padStart(2, '0')}-${String(w.day).padStart(2, '0')}`;
}

export interface SourceHealthDailyCount {
  attempts: number;
  successes: number;
}

export interface SourceHealthVerdictInput {
  /** 最近一次**尝试**的时间;`ReconSourceHealth` 行不存在(从没尝试过)时传 `null`。 */
  lastAttemptAt: Date | null;
  /** 最近一次**成功**的时间;从没成功过(含行不存在)传 `null`。 */
  lastOkAt: Date | null;
  /**
   * 最近 7 个自然日的计数(不足 7 天按实际传入的天数算,调用方不补 0 天的空洞行)。
   * 传空数组 = "这个窗口里完全没有尝试记录",不参与成功率判定(不会因此被判黄)。
   */
  recentDaily: readonly SourceHealthDailyCount[];
  /**
   * 展示用的配额字段,**不参与健康判定** —— 部分数据源不适用配额概念,留空不该让
   * 判定报错或被判成"降级"(第②段完成判据「额度字段为空一格」)。
   */
  quotaUsed?: number | null;
  quotaLimit?: number | null;
  now: Date;
}

export type SourceHealthVerdict =
  | { status: 'not_enabled'; reason: string }
  | { status: 'healthy' }
  | { status: 'degraded'; reason: string };

/** 近 7 日成功率低于这个比例判黄(不含等于 —— 恰好 90% 仍是健康)。 */
const SUCCESS_RATE_FLOOR = 0.9;
/** 最近一次成功超过这么久没再成功过,判黄。 */
const STALE_MS = 24 * 60 * 60 * 1000;

export function sourceHealthVerdict(input: SourceHealthVerdictInput): SourceHealthVerdict {
  if (!input.lastAttemptAt && !input.lastOkAt) {
    return { status: 'not_enabled', reason: '这个数据源从没被尝试过' };
  }
  if (!input.lastOkAt) {
    return { status: 'degraded', reason: '尝试过,但从没成功过' };
  }
  const staleMs = input.now.getTime() - input.lastOkAt.getTime();
  if (staleMs >= STALE_MS) {
    const hours = Math.floor(staleMs / (60 * 60 * 1000));
    return { status: 'degraded', reason: `已 ${hours} 小时没有成功过` };
  }
  const attempts = input.recentDaily.reduce((s, d) => s + d.attempts, 0);
  const successes = input.recentDaily.reduce((s, d) => s + d.successes, 0);
  if (attempts > 0) {
    const rate = successes / attempts;
    if (rate < SUCCESS_RATE_FLOOR) {
      return { status: 'degraded', reason: `近 7 日成功率 ${(rate * 100).toFixed(1)}%,低于 90%` };
    }
  }
  return { status: 'healthy' };
}
