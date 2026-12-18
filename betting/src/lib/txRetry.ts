import 'server-only';
import { Prisma } from '@prisma/client';

/**
 * 事务重试(批六,2026-08-25)。
 *
 * ── 为什么需要 ────────────────────────────────────────────────────────────
 * 架构复评查实:**全仓零处死锁重试**(`40P01` / `P2034` 一次都没处理过)。
 * 批三让无主系统账户不再上锁,消掉了当时最大的那个死锁面;但死锁不只来自
 * 账本行 —— 咨询锁、`FOR UPDATE`、多张表的行锁**跨资源的加锁次序**同样能撞上,
 * 而这类顺序无法靠"排序 postings"结构性免疫。
 *
 * 关键在于**死锁是设计内的正常事件**:Postgres 检测到就回滚其中一个,
 * 那一个**重试就会成功**。不重试的形态是玩家侧一个裸 500、三方回调一个非幂等失败 ——
 * 而它偏偏只在高峰期出现,也就是最不该出错的时候。
 *
 * ── 只重试"重试有意义"的错 ────────────────────────────────────────────────
 * 死锁(40P01/P2034)与序列化失败(40001):数据库明确告诉你"换个时序再来一次"。
 * **绝不重试**业务异常(余额不足、幂等冲突 P2002、参数错)—— 那些重试多少次都一样,
 * 盲目重试只会把一次失败变成 N 次相同的失败,并掩盖真正的原因。
 *
 * ── 用在哪 ────────────────────────────────────────────────────────────────
 * 包在**整个事务**外面(不是事务内部某一步):重试必须重跑整个事务,
 * 因为回滚已经把中途的写入全撤了。所以调用方形态是
 * `withTxRetry(() => prisma.$transaction(async (tx) => {...}))`。
 *
 * **幂等前提**:被包住的事务必须能安全重跑。本项目的资金事务都以幂等锚
 * (唯一约束 / 条件更新 / advisory 锁内复检)开头,重跑落在同一个锚上会被自然挡住 ——
 * 这也是为什么这一层可以是通用的,而不必逐处定制。
 */

/** Postgres 明确表示"再来一次可能成功"的错误码。 */
const RETRYABLE_PG = new Set(['40P01', '40001']); // deadlock_detected / serialization_failure

export function isRetryableTxError(e: unknown): boolean {
  // Prisma 把死锁包成 P2034(transaction failed due to a write conflict or a deadlock)
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    if (e.code === 'P2034') return true;
    const pg = (e.meta as { code?: string } | undefined)?.code;
    if (typeof pg === 'string' && RETRYABLE_PG.has(pg)) return true;
    return false;
  }
  // 裸 SQL 路径(`$queryRaw`)抛出的原始错误可能只带 message
  const msg = e instanceof Error ? e.message : '';
  return /deadlock detected|40P01|could not serialize access|40001/i.test(msg);
}

export interface TxRetryOptions {
  /** 最多重试几次(不含首次)。默认 3 —— 死锁是瞬时的,三次还撞说明另有原因。 */
  retries?: number;
  /** 首次退避毫秒,之后指数增长并叠加抖动。 */
  baseDelayMs?: number;
  /** 观测钩子:重试发生时调用(用于日志/计数),不许抛。 */
  onRetry?: (attempt: number, error: unknown) => void;
}

/**
 * 跑一个事务,遇到死锁/序列化失败时按指数退避重试。
 *
 * **退避带抖动**:两个互相死锁的事务如果用同一个固定退避,重试时会**再次同时**
 * 撞上 —— 抖动是让它们错开的唯一手段。
 */
export async function withTxRetry<T>(fn: () => Promise<T>, opts: TxRetryOptions = {}): Promise<T> {
  const retries = opts.retries ?? 3;
  const base = opts.baseDelayMs ?? 25;
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (!isRetryableTxError(e) || attempt === retries) throw e;
      lastError = e;
      try { opts.onRetry?.(attempt + 1, e); } catch { /* 观测钩子不许影响重试 */ }
      const jitter = Math.floor(Math.random() * base); // 抖动:避免两个死锁方同步重试再撞
      await new Promise((r) => setTimeout(r, base * 2 ** attempt + jitter));
    }
  }
  throw lastError; // 不可达(循环内已 throw),留着让类型收敛
}
