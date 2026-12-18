import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { DomainError } from './domainError';
import {
  boostLive, boostPayout, mergeBoost, remainingCents, DEFAULT_BOOST_DAYS,
  type BoostFacts, type BoostKind,
} from './promoBoostSpec';

// 返水 / 返佣**加成额度**的取数与核销(PRD `2026-09-12-promo-rebate-referral-boost`,批 4b)。
//
// 判定一条都不写在这里 —— 全在纯层 `promoBoostSpec`,那边能喂真实数字跑断言(纪律 ②ˣ)。
// 这一层只管三件事:查出来、在事务里扣、把终态落库。
//
// ── 扣减为什么用 `FOR UPDATE` 而不是 PRD 写的条件更新 ──────────────────────
// PRD §3.4 建议 `updateMany({ where: { id, usedCents: 当前值 } })` + 败者重读重算。
// 这里改成**行锁内读、锁内扣**,与 `rewardBudget.checkBudget` / `commitBudget` 同一形态 ——
// 那一对解决的正是同一个问题(一份额度、并发扣、不许超发),本仓库已经跑了很久。
// 换掉的理由是条件更新多出一条**会静默少发**的分支:重试若干次仍抢不到时,
// 只能按原费率发,而玩家那一笔就悄悄少了加成,没有任何信号。行锁没有这一档。
// PRD 要的保证(不许两笔各扣一次同一份额度)两者都满足,差别只在失败形态。
//
// ── 「这一笔实际多给了多少」要在封顶**之后**算 ─────────────────────────────
// 加成把费率抬高 → 毛额变大 → 可能被日封顶截掉。按毛额差扣额度的话,
// 截掉的那部分**没发给玩家却把额度用掉了** —— 运营说好的 1000 只兑现了 900。
// 所以口径是:`实付加成 = 封顶后的加成额 − 封顶后的原价额`,两边都过同一个封顶。

type Tx = Prisma.TransactionClient;

/** 库里那一行 → 纯层要的事实。**只此一处转换**,免得各调用点各拼一遍。 */
function factsOf(row: {
  id: string; kind: string; status: string; boostBps: number;
  quotaCents: bigint; usedCents: bigint; expiresAt: Date; ruleName: string;
}): BoostFacts & { id: string } {
  return {
    id: row.id,
    kind: row.kind as BoostKind,
    status: row.status as BoostFacts['status'],
    boostBps: row.boostBps,
    quotaCents: row.quotaCents,
    usedCents: row.usedCents,
    expiresAt: row.expiresAt,
    ruleName: row.ruleName,
  };
}

const SELECT = {
  id: true, kind: true, status: true, boostBps: true,
  quotaCents: true, usedCents: true, expiresAt: true, ruleName: true,
} as const;

/**
 * 这个玩家此刻生效中的那一条加成(**取最高,不叠加** —— PO 2026-09-12 拍板)。
 *
 * **按现值现算**:状态、止期、剩余额度三样都在纯层判(`boostLive`),
 * 不依赖清理任务跑没跑 —— 依赖它的形态是任务停一天 = 所有人多拿一天加成,而没人看得出来。
 * 清理任务只把终态落库,影响的是界面干不干净。
 */
export async function activeBoostOf(
  tenantId: string, userId: string, kind: BoostKind, now = new Date(),
): Promise<(BoostFacts & { id: string }) | null> {
  const rows = await prisma.promoRateBoost.findMany({
    where: { tenantId, userId, kind, status: 'OPEN' },
    select: SELECT,
  });
  const all = rows.map(factsOf);
  const best = mergeBoost(all, kind, now);
  return best ? (best as BoostFacts & { id: string }) : null;
}

export interface CreateBoostArgs {
  tenantId: string;
  /** 谁拿这份加成。**返佣那一档给的是推广人**(拿佣金的那个),不是被推荐人 ——
   *  加成的目的是激励拉新(PO 2026-09-12 拍板)。活动圈的人群本来就是推广人,
   *  所以这里就是这条规则发放到的那个玩家,不另做一次「找上级」。 */
  userId: string;
  ruleId: string;
  ruleName: string;
  /** 发放幂等键(`RewardGrant.idempotencyKey`)。重投同一笔不许再发一份额度。 */
  grantKey: string;
  kind: BoostKind;
  boostBps: number;
  quotaCents: bigint;
  /** 兜底止期的天数。省略 = `DEFAULT_BOOST_DAYS`(PO 定 90 天)。 */
  days?: number;
  now?: Date;
}

/**
 * 落一行加成额度。**与发钱同一个事务**(锚 = 发放幂等键,与出款条件同一条家法)。
 *
 * 重投同一笔发放时 `@@unique(tenantId, grantKey, kind)` 会挡住 —— 用
 * `createMany + skipDuplicates` 而不是 `create + catch`:事务内的唯一冲突会
 * **ABORT 整个事务**(ADR-21 约束 1),而那会把已经发出去的那一笔一起回滚。
 */
export async function createBoostInTx(tx: Tx, a: CreateBoostArgs): Promise<{ created: boolean }> {
  const now = a.now ?? new Date();
  const days = a.days && a.days > 0 ? a.days : DEFAULT_BOOST_DAYS;
  const r = await tx.promoRateBoost.createMany({
    data: [{
      tenantId: a.tenantId, userId: a.userId, ruleId: a.ruleId, ruleName: a.ruleName,
      grantKey: a.grantKey, kind: a.kind, boostBps: a.boostBps,
      quotaCents: a.quotaCents, usedCents: 0n, status: 'OPEN',
      expiresAt: new Date(now.getTime() + days * 86_400_000),
    }],
    skipDuplicates: true,
  });
  return { created: r.count > 0 };
}

/**
 * 一次取一批人的加成(返佣链上最多几级,但**不许一级一条查询**)。
 *
 * 与 `activeBoostOf` **共用同一份合并规则**(`mergeBoost`,取最高不叠加)——
 * 各写一遍的形态是「单人看到的加成」与「计提用的加成」在多条并存时给出不同答案。
 */
export async function activeBoostsForUsers(
  /**
   * 用哪个客户端读。**在事务里调就要传 `tx`** —— 传全局 `prisma` 的话这次读会从
   * 连接池另开一条连接,而调用方那个事务正握着一条(返佣计提还在锁内)。
   * 池小的时候就是「事务等连接、连接等事务」的自锁;即便不锁死,它读到的也是
   * 事务外的视图,与同一段代码里紧接着的锁内复读不是同一份世界。
   * 第一版写死了全局 `prisma`,而**本地一条 E2E 都没跑过**,所以这条路从没被走过。
   */
  db: Pick<Tx, 'promoRateBoost'>,
  tenantId: string, userIds: readonly string[], kind: BoostKind, now = new Date(),
): Promise<Map<string, BoostFacts & { id: string }>> {
  const out = new Map<string, BoostFacts & { id: string }>();
  if (userIds.length === 0) return out;
  const rows = await db.promoRateBoost.findMany({
    where: { tenantId, userId: { in: [...userIds] }, kind, status: 'OPEN' },
    select: { ...SELECT, userId: true },
  });
  const byUser = new Map<string, Array<BoostFacts & { id: string }>>();
  for (const r of rows) {
    const arr = byUser.get(r.userId) ?? [];
    arr.push(factsOf(r));
    byUser.set(r.userId, arr);
  }
  for (const [uid, all] of byUser) {
    const best = mergeBoost(all, kind, now);
    if (best) out.set(uid, best as BoostFacts & { id: string });
  }
  return out;
}

/** 玩家页 / 后台 360 要的那一条(与计提用的是**同一个** `activeBoostOf`)。 */
export async function activeBoostBps(
  tenantId: string, userId: string, kind: BoostKind, now = new Date(),
): Promise<number> {
  return (await activeBoostOf(tenantId, userId, kind, now))?.boostBps ?? 0;
}

export interface BoostConsumed {
  /** 这一笔真的多给了多少(已按剩余额度夹过;可能是 0)。 */
  extraCents: bigint;
  /** 扣完之后额度用光了 —— 已在同一事务里落 `USED` 终态。 */
  exhausted: boolean;
}

/**
 * 在**发钱的同一个事务里**扣额度。锁内读、锁内扣。
 *
 * 传进来的 `wantExtraCents` 必须是**封顶之后**的实付加成(见文件头)。
 * 返回实际扣掉的数 —— 调用方要按它决定最终发多少,**不能按自己算的那个数发**:
 * 额度剩 $3 而这一笔想给 $10 时,发出去的必须是 $3(PRD §3.4)。
 */
export async function consumeBoostInTx(
  tx: Tx, a: { tenantId: string; boostId: string; wantExtraCents: bigint; now?: Date },
): Promise<BoostConsumed> {
  if (a.wantExtraCents <= 0n) return { extraCents: 0n, exhausted: false };
  const now = a.now ?? new Date();

  // **行锁内复现一遍判定**:事务外读到的是快照,两笔并发计提会各自读到同一个旧值。
  // 带 tenantId 是隔离铁律,即便 id 已唯一。
  const locked = await tx.$queryRaw<Array<{
    id: string; kind: string; status: string; boostBps: number;
    quotaCents: bigint; usedCents: bigint; expiresAt: Date; ruleName: string;
  }>>`
    SELECT id, kind, status, "boostBps", "quotaCents", "usedCents", "expiresAt", "ruleName"
    FROM "PromoRateBoost"
    WHERE id = ${a.boostId} AND "tenantId" = ${a.tenantId}
    FOR UPDATE`;
  const row = locked[0];
  // 查无行 / 锁内已失效(被撤、过期、刚被别人扣光)→ 这一笔按原费率走,不报错。
  // **不抛异常**:加成拿不到不是故障,而抛出去会把一整笔正常的返水计提一起回滚。
  if (!row) return { extraCents: 0n, exhausted: false };
  const facts = factsOf(row);
  if (!boostLive(facts, now)) return { extraCents: 0n, exhausted: remainingCents(facts) <= 0n };

  const payout = boostPayout(facts, a.wantExtraCents);
  if (payout.extraCents <= 0n) return payout;

  await tx.promoRateBoost.update({
    where: { id: row.id },
    data: {
      usedCents: { increment: payout.extraCents },
      // 用完即核销。**终态与扣减同一次写** —— 分两次写的形态是扣成功、落终态失败,
      // 于是一条已经用光的加成还挂着 OPEN,玩家页上继续显示「加成中,还剩 $0.00」。
      ...(payout.exhausted ? { status: 'USED', closedAt: now } : {}),
    },
  });
  return payout;
}

export class PromoBoostError extends DomainError {}

/** 后台 360 抽屉那一块:这个玩家身上有哪些加成(含已结束的,按新到旧)。 */
export async function listBoostsForUser(tenantId: string, userId: string) {
  return prisma.promoRateBoost.findMany({
    where: { tenantId, userId },
    orderBy: { createdAt: 'desc' },
    select: {
      ...SELECT, quotaCents: true, usedCents: true, closedAt: true,
      revokedBy: true, revokeReason: true, createdAt: true, ruleId: true,
    },
  });
}

/**
 * 运营撤销一条加成。**原因必填** —— 这是个影响发钱的动作,事后追责唯一能问的就是它
 * (与解除出款条件、驳回提现、调整余额同一条判据)。
 *
 * **只撤得动 OPEN 的**:已核销 / 已过期 / 已撤销的行再撤一次没有意义,
 * 而放行会把 `closedAt` 与撤销留痕覆盖成今天 —— 事后看不出它当初是怎么结束的。
 * 撤销**不退已经多发出去的钱**:那些返水已经进了玩家的可领取余额,追讨是另一件事。
 */
export async function revokeBoost(a: {
  tenantId: string; boostId: string; operatorLabel: string; reason: string; now?: Date;
}) {
  const now = a.now ?? new Date();
  // **带 tenantId 的条件更新**:按 id 直接改会让 B 租户的运营撤掉 A 租户玩家的加成
  // (与出款条件那条越权解除同型 —— holdId 是界面传进来的参数)。
  const r = await prisma.promoRateBoost.updateMany({
    where: { id: a.boostId, tenantId: a.tenantId, status: 'OPEN' },
    data: { status: 'REVOKED', closedAt: now, revokedBy: a.operatorLabel, revokeReason: a.reason },
  });
  if (r.count !== 1) throw new PromoBoostError('这条加成不存在、不属于本租户,或已经结束了');
  return prisma.promoRateBoost.findFirstOrThrow({
    where: { id: a.boostId, tenantId: a.tenantId },
    select: { ...SELECT, closedAt: true, ruleId: true },
  });
}

/**
 * 清理任务:把**已经不生效**的行落终态。
 *
 * ⚠️ **它不影响谁能拿到加成** —— 生效与否按现值现算(`activeBoostOf`),
 * 这个任务停一天不会让任何人多拿一天。它管的只是界面与对账看到的状态干不干净,
 * 与出款条件的清理任务同一条家法。
 */
export async function sweepBoosts(now = new Date()): Promise<{ expired: number }> {
  const r = await prisma.promoRateBoost.updateMany({
    where: { status: 'OPEN', expiresAt: { lte: now } },
    data: { status: 'EXPIRED', closedAt: now },
  });
  return { expired: r.count };
}
