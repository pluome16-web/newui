import 'server-only';
import { prisma } from './prisma';

/**
 * 系统账户余额汇总(PRD 2026-08-25 批三 v2)。
 *
 * 批三起,**无主账户**(userId=null:HOUSE/EXTERNAL 这类一租户一行的)不再逐笔实时
 * 更新余额 —— 判据与 ledger.ts 同源:「有没有主人」,不是「类型是不是 USER」;
 * 有主的待结算账户(REFERRAL/RAKEBACK/BONUS)每玩家一行、无热点、保持实时。那一行是全系统最热的
 * 锁点,而它的实时性没有任何消费方(资金判定 / 展示 / 测试断言三轮查证,见 ledger.ts)。
 * 余额从此是快照,由这里按分录**全量重算**。调度器的 `system-balance-rollup` 每 5 分钟
 * 调一次;E2E 在并发压测后手动调,断言"快照 == 分录求和"。
 *
 * 三条口径(与 PRD §3.3 一字对应):
 * · **全量而非增量** —— 幂等且自愈:漏跑/算错一次,下一轮就对;增量会把错误永久累积。
 *   分录量涨到全量变慢时由降级判据喊"该改增量"(cronDegraded),不预建水位设施。
 * · **无条件刷全部系统账户行并顶 updatedAt** —— 页面「截至 HH:MM」与账本核对的
 *   快照新鲜度判据都读 updatedAt;只在"值变了"才刷的话,静止期会被误判成任务停摆。
 * · 这些行已无人在业务事务里抢(批三的效果本身),这条低频 UPDATE 不构成新热点。
 */
export async function rollupSystemBalances(): Promise<{ refreshed: number; durationMs: number }> {
  const t0 = Date.now();
  const refreshed = await prisma.$executeRaw`
    UPDATE "Account" a
    SET balance = COALESCE((SELECT SUM(p.amount) FROM "Posting" p WHERE p."accountId" = a.id), 0),
        "updatedAt" = now()
    WHERE a."userId" IS NULL`;
  return { refreshed, durationMs: Date.now() - t0 };
}
