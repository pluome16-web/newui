import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { ACCOUNT_CURRENCY } from './money';
import {
  REWARD_QUERY_REASONS, rewardOuterWindow, rewardTotalsFromReasonSums, zeroRewardTotals,
  type RewardColumnTotals, type RewardWindow,
} from './playerRewardColumnsSpec';

// /v2「我的 · 数据概览」两列的读侧(PRD `docs/prd/2026-12-21-v2-me-two-columns.md` §5 ③)。只读,不写任何行。
// 口径(哪个 reason 归哪列)只在纯模块 `playerRewardColumnsSpec.ts`,这里只负责把账本分录按窗口求和。
//
// ── 为什么是裸 SQL ──────────────────────────────────────────────────────────
// 要的是「按 `metadata.reason` × 每个窗口」的合计,而 Prisma `groupBy` 分不了 JSON 路径、也做不了按窗口的条件求和;
// 用类型化查询就只剩两条路:按期各查一次(PRD 明令不许),或把近 7 天的分录行拉进内存(不许无上限拉行)。
// 所以一条 `SUM(...) FILTER (WHERE ...)` 聚合,形状同 `tenantReports.loyaltyCost`;结果行数 ≤ reason 个数(十来行)。
//
// ── 三条硬约束(各有一条会红的东西钉着,见 `test/playerRewardColumns.test.ts` 与 `scripts/e2e-v2-me-columns.ts`)──
// ① 租户三处都写:定位账户时的 `tenantId`、SQL 里的 `a."tenantId"` 与 `j."tenantId"`。`Posting` 表自己没有 `tenantId` 列,
//    `tenantScopeGuard` 只扫带这一列的模型 —— 这条漏写租户时常驻守卫不会响,只有跨租户 E2E 会红。
// ② 时间边界一律 `${d}::timestamptz AT TIME ZONE 'UTC'`:`Posting.createdAt` 是无时区列,裸绑 Date 会按会话时区
//    (生产 UTC+8)平移,边界整整偏 8 小时且零报错。E2E 在非 UTC 会话里跑边界用例。
// ③ 只读 `USER` 账户:锁定奖金发放(BONUS)、佣金计提(REFERRAL)、奖金没收(EXTERNAL)都不在查询面 —— 同一笔钱不数两次。

/**
 * 一个玩家在若干窗口里「两列各进了钱包多少」。窗口由调用方给(页面传 `v2MePeriodWindow` 三期,与「实际盈亏」同一个 `now`)。
 * 一条聚合查询取齐全部窗口;没有 USER 账户(从没动过钱)→ 全 0。
 */
export async function playerRewardCredits<K extends string>(
  tenant: { id: string },
  userId: string,
  windows: Readonly<Record<K, RewardWindow>>,
): Promise<RewardColumnTotals<K>> {
  const keys = Object.keys(windows) as K[];
  if (keys.length === 0) return zeroRewardTotals(keys);
  const account = await prisma.account.findFirst({
    where: { tenantId: tenant.id, userId, type: 'USER', currency: ACCOUNT_CURRENCY },
    select: { id: true },
  });
  if (!account) return zeroRewardTotals(keys);

  const outer = rewardOuterWindow(keys.map((k) => windows[k]));
  if (!outer) return zeroRewardTotals(keys);
  const sums = Prisma.join(keys.map((k) => Prisma.sql`COALESCE(SUM(p.amount) FILTER (WHERE p."createdAt" >= ${windows[k].gte}::timestamptz AT TIME ZONE 'UTC' AND p."createdAt" < ${windows[k].lt}::timestamptz AT TIME ZONE 'UTC'), 0)::bigint`));
  const rows = await prisma.$queryRaw<{ reason: string | null; sums: bigint[] }[]>`
    SELECT j.metadata->>'reason' AS reason, ARRAY[${sums}]::bigint[] AS sums
    FROM "Posting" p
    JOIN "Account" a ON a.id = p."accountId"
    JOIN "JournalEntry" j ON j.id = p."journalEntryId"
    WHERE p."accountId" = ${account.id}
      AND a."tenantId" = ${tenant.id} AND a."userId" = ${userId} AND a.type = 'USER' AND a.currency = ${ACCOUNT_CURRENCY}
      AND j."tenantId" = ${tenant.id}
      AND p."createdAt" >= ${outer.gte}::timestamptz AT TIME ZONE 'UTC' AND p."createdAt" < ${outer.lt}::timestamptz AT TIME ZONE 'UTC'
      AND j.metadata->>'reason' = ANY(${[...REWARD_QUERY_REASONS]})
    GROUP BY 1`;
  return rewardTotalsFromReasonSums(keys, rows);
}
