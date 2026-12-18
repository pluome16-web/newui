import 'server-only';
import { Prisma } from '@prisma/client';
import { PRIMITIVE_CREDIT_CASH } from './rewards';

// 活动发放口径的**共享 SQL 片段**。两个消费方:
//   · `tenantReports.campaignRoi` —— 全部活动一览(按规则分组)
//   · `promoRuleStats`           —— 单条活动下钻
//
// ── 为什么是共享片段而不是「两处照着写一遍」────────────────────────────────
// 这两个面回答的是同一个问题(这条活动花了多少钱),运营会拿它们互相对照。
// 各写一遍的形态是**同一条活动在报表和下钻里显示两个数字**,而两处单看都对 ——
// 排查时没有任何一方是"错的",只能逐个 SUM 手工比。做成一份 SQL 之后,
// 「口径一致」是结构事实,不再依赖谁记得同步。
//
// ── 两种钱**不许相加**(本文件只提供分子,合并由调用方各自表达)──────────────
// · 锁定奖金(BonusGrant):发出去时是"名义",玩家打够码转真金才是**实际成本**;
//   没打够码而过期/取消的部分是**没收**(平台并没有真花出去)。
// · 即时现金(RewardGrant · creditCash):**发出去就是真金**,没有打码、没有没收,
//   「名义 = 实际」。
// 把两者的 amountCents 相加会得到一个既不是名义也不是实际的数 —— 它对应不上账本里
// 任何一笔钱。所以下面是两组独立的聚合,永远分开呈现。

/** 现金发放的 primitive 判定(单源自 `rewards.ts` 的常量,不在这里再写一遍字面量)。 */
export const CASH_PRIMITIVE = PRIMITIVE_CREDIT_CASH;

/**
 * 锁定奖金的聚合表达式。**要求调用方把 `BonusGrant` 别名为 `g`。**
 *
 * `forfeited` 只算终态里**未转成真金**的那部分(`amountCents - convertedCents`):
 * 一笔发了 $100、转了 $30 然后过期的奖金,平台真花的是 $30、省下的是 $70 ——
 * 按整笔算没收会把已经花出去的 $30 也算成"省下了"。
 */
export const LOCKED_GRANT_AGG = Prisma.sql`
  COUNT(*)::int AS grants,
  COUNT(DISTINCT g."userId")::int AS players,
  COALESCE(SUM(g."amountCents"), 0)::bigint AS granted,
  COALESCE(SUM(g."convertedCents"), 0)::bigint AS converted,
  COALESCE(SUM(g."wageringProgressCents"), 0)::bigint AS wagering,
  COUNT(*) FILTER (WHERE g.status = 'COMPLETED')::int AS completed,
  COUNT(*) FILTER (WHERE g.status = 'ACTIVE')::int AS active,
  COUNT(*) FILTER (WHERE g.status IN ('EXPIRED', 'CANCELLED'))::int AS forfeited_cnt,
  COALESCE(SUM(g."amountCents" - g."convertedCents") FILTER (WHERE g.status IN ('EXPIRED', 'CANCELLED')), 0)::bigint AS forfeited`;

/** 锁定奖金聚合的行形状(两个消费方共用,免得各自声明一份而字段名对不上)。 */
export interface LockedAggRow {
  grants: number;
  players: number;
  granted: bigint;
  converted: bigint;
  wagering: bigint;
  completed: number;
  active: number;
  forfeited_cnt: number;
  forfeited: bigint;
}

/**
 * 即时现金的聚合表达式。**要求调用方把 `RewardGrant` 别名为 `r`**,
 * 并在 WHERE 里带上 `r.primitive = ${CASH_PRIMITIVE}`(判定不塞进聚合表达式,
 * 因为它属于"选哪些行",而不是"怎么算" —— 混在一起会让 WHERE 看起来是完整的却不是)。
 */
export const CASH_GRANT_AGG = Prisma.sql`
  COUNT(*)::int AS grants,
  COUNT(DISTINCT r."userId")::int AS players,
  COALESCE(SUM(r."amountCents"), 0)::bigint AS amount`;

export interface CashAggRow {
  grants: number;
  players: number;
  amount: bigint;
}
