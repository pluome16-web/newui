import 'server-only';
import { prisma } from './prisma';
import { DomainError } from './domainError';
import { parseRuleSpec, windowEnded } from './promoRules';
import { requiresOptIn } from './promoOptInSpec';
import type { Prisma, PrismaClient } from '@prisma/client';

/**
 * 活动报名制 · 服务层(2026-09-13,PRD `2026-09-13-promo-opt-in.md`)
 *
 * 判据本身在纯层 `promoOptInSpec.ts`(无 IO,能喂真实时刻跑断言);
 * 这一层只做取数与落行。
 *
 * **报名不发钱、不进账本、不占预算**,所以它不走 L1 发放原语、不写 `RewardGrant`。
 * 这也是「报名不占 `limits.total.users` 名额」那条口径成立的原因:
 * 那道闸数的是 `RewardGrant` 的 distinct userId(`promoCaps.ts`),报名根本不写那张表。
 */

type Tx = Prisma.TransactionClient | PrismaClient;

export class PromoOptInError extends DomainError {}

/**
 * 一批规则的报名事实。形状照 `promoPriorGrants.priorGrantCounts` ——
 * **一次查询取回这个玩家在这批规则上的全部报名**,而不是逐条规则查一次。
 *
 * 发放路径上每个事件都要判一遍,逐条查的形态是「候选 20 条规则 = 20 次往返」。
 */
export interface Enrollments {
  /** 这条规则他什么时候报的名;没报过 = null。**取不到一律当没报名**(fail-closed)。 */
  enrolledAt(ruleId: string): Date | null;
}

/**
 * 批量取:这个玩家在这批规则上分别什么时候报的名。
 *
 * ⚠️ **收 `db` 而不是直接用全局 `prisma`**。事务里调它必须把 `tx` 传进来 ——
 * 用全局客户端会在持锁的事务外另开一条连接读,读到的是事务外的快照,
 * 而且在 advisory 锁里这么做等于自己给自己制造一次跨连接等待
 * (2026-09-12 实撞过一次,`activeBoostsForUsers` 同形)。
 */
export async function enrollmentsOf(
  db: Pick<Tx, 'promoEnrollment'>,
  tenantId: string,
  userId: string,
  ruleIds: ReadonlyArray<string>,
): Promise<Enrollments> {
  if (ruleIds.length === 0) return { enrolledAt: () => null };
  const rows = await db.promoEnrollment.findMany({
    where: { tenantId, userId, ruleId: { in: [...ruleIds] } },
    select: { ruleId: true, enrolledAt: true },
  });
  const byRule = new Map(rows.map((r) => [r.ruleId, r.enrolledAt]));
  return { enrolledAt: (ruleId) => byRule.get(ruleId) ?? null };
}

/**
 * 一批玩家在**同一条规则**上的报名时刻 —— 周期结算走这条
 * (那边是「一条规则、一群人」,与事件路径的「一个人、一批规则」正好相反)。
 *
 * 分成两个函数而不是做一个通用的,是因为两条路径的**索引方向不同**:
 * 事件路径吃 `(tenantId, userId)`,周期路径吃 `(tenantId, ruleId)`,两条索引表上都有。
 */
export async function enrollmentsForRule(
  db: Pick<Tx, 'promoEnrollment'>,
  tenantId: string,
  ruleId: string,
  userIds: ReadonlyArray<string>,
): Promise<ReadonlyMap<string, Date>> {
  if (userIds.length === 0) return new Map();
  const rows = await db.promoEnrollment.findMany({
    where: { tenantId, ruleId, userId: { in: [...userIds] } },
    select: { userId: true, enrolledAt: true },
  });
  return new Map(rows.map((r) => [r.userId, r.enrolledAt]));
}

/** 后台健康行:这条活动有多少人报了名。 */
export async function enrollmentCount(
  db: Pick<Tx, 'promoEnrollment'>,
  tenantId: string,
  ruleId: string,
): Promise<number> {
  return db.promoEnrollment.count({ where: { tenantId, ruleId } });
}

/** 一批规则各有多少人报名(后台列表一次取回,免得逐行查)。 */
export async function enrollmentCounts(
  db: Pick<Tx, 'promoEnrollment'>,
  tenantId: string,
  ruleIds: ReadonlyArray<string>,
): Promise<ReadonlyMap<string, number>> {
  if (ruleIds.length === 0) return new Map();
  const rows = await db.promoEnrollment.groupBy({
    by: ['ruleId'],
    where: { tenantId, ruleId: { in: [...ruleIds] } },
    _count: { _all: true },
  });
  return new Map(rows.map((r) => [r.ruleId, r._count._all]));
}

/**
 * 报名。**重复点是幂等的,不是错误**。
 *
 * ⚠️ 用 `createMany({ skipDuplicates: true })` 作锚,**不得** `create()` + 捕获唯一冲突:
 * 事务内的唯一冲突会 ABORT 整个事务(ADR-21 约束 1),而这个函数将来完全可能
 * 被别的路径包进事务里调 —— 那时「捕获了唯一冲突继续跑」会变成「事务已经死了还在跑」。
 *
 * 返回**权威的报名时刻**:第一次报名返回刚落的那一行,重复点返回**第一次**那一行。
 * 这一点承重 —— 判据全部拿它跟事件时刻比,返回「这一次的时刻」会让先充值后报名的玩家
 * 每点一次按钮就把自己的起算点往后推。
 */
export async function enroll(
  db: Pick<Tx, 'promoEnrollment'>,
  a: { tenantId: string; userId: string; ruleId: string; at?: Date },
): Promise<{ enrolledAt: Date; created: boolean }> {
  const at = a.at ?? new Date();
  const res = await db.promoEnrollment.createMany({
    data: [{ tenantId: a.tenantId, userId: a.userId, ruleId: a.ruleId, enrolledAt: at }],
    skipDuplicates: true,
  });
  const row = await db.promoEnrollment.findUnique({
    where: { tenantId_ruleId_userId: { tenantId: a.tenantId, ruleId: a.ruleId, userId: a.userId } },
    select: { enrolledAt: true },
  });
  if (!row) {
    // 结构上到不了:刚 createMany 过,要么插进去了、要么本来就有。
    // 真到了说明租户作用域串了或者行被并发删了 —— 宁可报错,不许静默返回一个编造的时刻。
    throw new PromoOptInError('报名没有落库,请重试');
  }
  return { enrolledAt: row.enrolledAt, created: res.count > 0 };
}

/**
 * 玩家自己报名前的核对(无 IO):这条活动此刻能不能报名。`null` = 能;否则是**给玩家看的**拒绝原因。
 *
 * 抽成纯函数是为了让守卫能喂 `parseRuleSpec` 解析过的真实配置与真实时刻跑断言,
 * 而不是 grep 源码(纪律 ②ˣ)。取数(按租户查规则)仍在 `enrollSelf` 里。
 */
export function enrollSelfRefusal(rule: { status: string; spec: unknown }, now: Date): string | null {
  // ② **必须是生效中的活动**。给草稿 / 已暂停 / 已结束的活动报名没有任何意义,
  //    而它会在报名表里留下一行看起来「已参与」的假象,玩家页据此显示「已参与」。
  if (rule.status !== 'ACTIVE') return '活动当前不可参与';

  // ③ **这条活动真的要求报名**。不要求报名的活动本来就自动命中,给它造一行报名记录
  //    是纯噪音;更糟的是运营以后把 `optIn` 加上时,这批人会凭一个当时毫无含义的
  //    时间戳被当成「早就报过名」。
  const parsed = parseRuleSpec(rule.spec);
  if (!parsed.ok || !requiresOptIn(parsed.spec)) {
    return '这个活动不需要参与,符合条件会自动发放';
  }

  // ④ **报名窗口没结束**(2026-12-21,X14 · PO D-712)。「结束」= 停止报名(PO D-673 ⑤)。
  //    没有任何进程会把过期活动自动改成 ENDED,所以时间到了之后 `status` 往往还是 ACTIVE ——
  //    第②道拦不住,玩家页早已把卡片下线,而直接打接口仍能报上名。
  //    ⚠️ **判定只许这一份**:复用玩家页下线卡片的 `windowEnded`(`promoRules.ts`)(绝对时刻比较,与时区无关),
  //    不在这里另写一句比较 —— 两边各写一句的形态是页面说结束了、接口说还开着。
  //    截止核对在落库之前:截止后已报过名的人再点同样拒绝,与运营点「结束」后再点同一处理;不动已有报名行。
  if (windowEnded(parsed.spec, now)) return '活动已结束,不能再参与';
  return null;
}

/**
 * 玩家自己报名:`tenantId` / `userId` 都来自会话,**不信任何传参**(隔离铁律)。
 * 传进来的只有 `ruleId`,而它要经下面几道核对才算数。
 */
export async function enrollSelf(a: {
  tenantId: string;
  userId: string;
  ruleId: string;
}): Promise<{ enrolledAt: Date; created: boolean }> {
  // ① **规则必须属于这个租户** —— `findFirst` 里带 tenantId,不是查到之后再比。
  //    少了它,按 id 直传就能给别家租户的活动报名。
  const rule = await prisma.promoRule.findFirst({
    where: { id: a.ruleId, tenantId: a.tenantId },
    select: { id: true, spec: true, status: true },
  });
  if (!rule) throw new PromoOptInError('活动不存在');

  const now = new Date();
  const refusal = enrollSelfRefusal(rule, now);
  if (refusal) throw new PromoOptInError(refusal);

  return enroll(prisma, { ...a, at: now });
}
