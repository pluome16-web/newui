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

/**
 * 「哪些 `BonusGrant` 行算锁定奖金」的**行判定**(WHERE 片段)。**要求调用方把 `BonusGrant` 别名为 `g`**,
 * 写成 `AND ${LOCKED_GRANT_ROWS}`。凡是把锁定侧与现金侧摆在一起看的读者(活动数据下钻、活动 ROI)都要带它。
 *
 * 排除的是周期结算类活动**现金档**的占位行(`promoGrantCore.ts` `grantSweepAward` 末尾写的那条:
 * `sourceType='cashback'`、`COMPLETED`、`amountCents = convertedCents = 发放额`,#231 的跨路径幂等锚)。
 * 同一笔现金已经在现金侧(`RewardGrant` · `creditCash.grant`,见下方 `CASH_GRANT_AGG`)记过一次;
 * 不排除的话它在锁定侧又出现一次 —— 一笔 3500 的现金返现,花费(已转真金 + 现金)显示成 7000
 * (X2,任务卡 `task-X2-活动报表现金返现重复计.md`;口径 = D-688 修法 A 的同一条判别,净亏 ②b 用的也是它)。
 *
 * 三个分支各有理由,少一个就错一个方向:
 * - `sourceType IS NULL`:SQL 的 `<> 'cashback'` 对空值不成立,单写它会把 sourceType 为空的**真锁定奖金**一起排掉;
 * - `<> 'cashback'`:判别前提由 `test/netLossDeduction.test.ts` ④″ 钉着 —— 任何 `grantLockedBonus(` 都不许传
 *   `sourceType: 'cashback'`,所以这个值只会出现在占位行上;
 * - `ruleId IS NULL`:**不补存量**。旧 Campaign 时代写的 `sourceType='cashback'` 行没有 `ruleId`
 *   (其中 BONUS 档是真锁定奖金,CASH 档的现金侧 `RewardGrant` 也没有 `ruleId`、进不了现金侧),
 *   排掉它们会让那些历史发放从报表上整笔消失。与净亏 ②b 一样只对 `ruleId` 非空的行判别。
 *
 * 判定是「选哪些行」,不是「怎么算」,所以不塞进 `LOCKED_GRANT_AGG`(同 `CASH_GRANT_AGG` 那条说明)。
 */
export const LOCKED_GRANT_ROWS = Prisma.sql`(g."sourceType" IS NULL OR g."sourceType" <> 'cashback' OR g."ruleId" IS NULL)`;

/**
 * `LOCKED_GRANT_ROWS` 的 **Prisma 查询构造器写法** —— 同一条判别的第二种写法,不是第二条口径。
 * 消费方:后台逐笔记录 `src/app/api/admin/bonus-grants/route.ts`(活动数据下钻抽屉 + 独立「奖金发放记录」页,
 * X4 / PO D-693 Q5 A · D-696 Q8 A)。并进去要写 `AND: [LOCKED_GRANT_WHERE]` —— 直接展开会和搜索的 `OR` 撞键。
 *
 * ── 两套并存(合入清单第 6 条)──────────────────────────────────────────────────
 * · **口径源是上面的 `LOCKED_GRANT_ROWS`**(判别与三个分支的理由都写在那里,先有、报表在用);本片段逐支照抄。
 * · **为什么不能只留一份**:报表是带别名 `g` 的原生 SQL 聚合(Prisma 查询构造器表达不了 FILTER / 分组),
 *   逐笔列表走 `findMany` + `count` + 分页(拼原生 SQL 等于把搜索 / 状态 / 分页整套重写一遍)。
 *   两边各自需要自己那种形状,硬统一只会让其中一边变成手拼字符串。
 * · **靠什么保持一致**:`scripts/e2e-admin-bonus-list-placeholder.ts` 的「真值表」段 ——
 *   `sourceType` ∈ {null, 'cashback', 'deposit'} × `ruleId` ∈ {null, 非空} 六行在 betting_test 各造一行,
 *   两种写法选出的行集合必须相同;外加 `test/adminBonusListPlaceholder.test.ts` 钉三个分支都在、路由真的用了它。
 *   改其中一份判别而不改另一份,真值表当场红。
 *
 * 三支与 SQL 一一对应:`{ sourceType: null }` ↔ `IS NULL`(Prisma 的 `not: 'cashback'` 与 SQL `<>` 一样对空值不成立,
 * 少这一支会把 sourceType 为空的真锁定奖金排掉)· `{ sourceType: { not: 'cashback' } }` ↔ `<> 'cashback'` ·
 * `{ ruleId: null }` ↔ `ruleId IS NULL`(旧 Campaign 时代没有 ruleId 的 cashback 行照常列出,不补存量)。
 */
export const LOCKED_GRANT_WHERE = {
  OR: [{ sourceType: null }, { sourceType: { not: 'cashback' } }, { ruleId: null }],
} satisfies Prisma.BonusGrantWhereInput;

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
