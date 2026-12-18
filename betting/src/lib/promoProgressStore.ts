import 'server-only';
import { prisma } from './prisma';
import { periodStartUtc, type LimitPeriod } from './promoLimitPeriods';
import { assertCapsInTx } from './promoCaps';
import type { CapSpec } from './promoCapSpec';
import { parseRuleSpec } from './promoRules';
import {
  advance, afterGrant, dayKeyOf, reachedTarget, windowKeyOf,
  type Effect, type ProgressSpec, type ProgressState,
} from './promoProgress';
import type { Prisma } from '@prisma/client';
import type { GrantResult } from './rewards';

// 游戏挑战活动的**写入层**(PRD 2026-08-03 批 1)。判定在 `promoProgress.ts`(纯层),
// 这里只回答「怎么落库才不会重算、不会双发、不会把进度弄丢」。
//
// ── 为什么是**两个事务**(审查发现⑱)────────────────────────────────────────
// 段一(`advanceProgress`):条目插入 + 状态递增,**提交**。这一注已被计入,不可再丢。
// 段二(`grantIfReached`):达阈值时另起一个事务发放 + 清零,**两件事原子**。
//
// 合成一个事务的后果很具体:预算拦截会把**进度一起回滚**,dispatch 重试 5 次后事件进
// failed —— 这一注被静默丢出进度,形态是「账目全对、玩家进度悄悄少一格」。
// 而段二内部必须原子:先清零后发放失败 = 玩家进度没了钱也没拿到(审查发现⑩),
// 是最坏结局;所以「发放 + 清零」同事务,失败就整体回滚、进度停在阈值等下一次重试。
//
// ── 为什么段二要重新读状态 ──────────────────────────────────────────────────
// 段一提交之后、段二开始之前,同一玩家的下一注可能已经把计数推到 4。段二在**锁内**
// 重读并重判 `reachedTarget`,所以既不会拿陈旧的 3 去发、也不会因为多出来的那一注
// 发两次(4 只会发一次,清零后从 0 重新累计)。

/** 进度推进的串行化锁。粒度 = (租户, 规则, 玩家) —— 同一玩家的不同活动互不阻塞。
 *  它覆盖 `PromoProgress @@unique(ruleId, userId, windowKey)` 的**超集**(所有窗口),
 *  所以锁内可以放心用 Prisma 的 upsert(先查后插):并发插同一把键在这里结构上不可能。
 *  (裸 upsert 在并发下撞唯一约束是本仓库出过的真事故 —— 见 change-discipline「并发=1」栏。) */
const lockKeyOf = (tenantId: string, ruleId: string, userId: string) => `promo-progress:${tenantId}:${ruleId}:${userId}`;

export interface AdvanceArgs {
  tenantId: string;
  ruleId: string;
  userId: string;
  spec: ProgressSpec;
  /** 幂等锚 = **业务事实键**:自研注单 `GameRound.id` / 彩票按期 `draw:{drawId}`。
   *  不是事件行 id —— 补漏若为同一局重复合成事件,业务键仍是同一把锚,事件 id 就不是了。 */
  anchor: string;
  effect: Effect;
  /** 这一注(或这一期该范围内)的本金,累计档按金额时用。 */
  betCents: bigint;
  /** 事件发生时刻(不是此刻)—— 补漏的旧事件按当时的日历归属。 */
  at: Date;
  /** 租户时区偏移(分钟)。日键与窗口键都锚**日历边界**,绝不锚「此刻」(#219 学费)。 */
  offsetMin: number;
}

export interface AdvanceOutcome {
  /** false = 这一注此前已计过(投递重复 / 补漏重放),状态一动不动。 */
  counted: boolean;
  reached: boolean;
  state: ProgressState;
  windowKey: string;
}

/** 段一:把这一注计进进度。**幂等的根是条目唯一键**,不是"我记得处理过"。 */
export async function advanceProgress(a: AdvanceArgs): Promise<AdvanceOutcome> {
  const windowKey = windowKeyOf(a.spec, a.at, a.offsetMin);
  const dayKey = dayKeyOf(a.at, a.offsetMin);

  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKeyOf(a.tenantId, a.ruleId, a.userId)}, 0))`;

    // **`createMany({skipDuplicates})` 而不是 `create()` + catch P2002**(ADR-21 约束 1):
    // 事务内的唯一冲突会 **ABORT 整个事务**,捕获也救不回来 —— 后续语句全部失败。
    const ins = await tx.promoProgressEntry.createMany({
      data: [{
        tenantId: a.tenantId, ruleId: a.ruleId, userId: a.userId,
        anchor: a.anchor, effect: a.effect, windowKey, createdAt: a.at,
        // 存本金是为了**冲正能退干净**:金额档只按次数退的话,退回去的量与当初加进来的
        // 对不上,而对不上是静默的(状态行不会报错,只是数字慢慢偏)。
        amountCents: a.betCents,
      }],
      skipDuplicates: true,
    });

    const cur = await tx.promoProgress.upsert({
      where: { ruleId_userId_windowKey: { ruleId: a.ruleId, userId: a.userId, windowKey } },
      create: { tenantId: a.tenantId, ruleId: a.ruleId, userId: a.userId, windowKey },
      update: {},
      select: { count: true, amountCents: true, lastDayKey: true },
    });
    const state: ProgressState = { count: cur.count, amountCents: cur.amountCents, lastDayKey: cur.lastDayKey };

    // 条目插不进去 = 这一注早就计过。**状态一律不动**,但仍要把当前状态如实返回 ——
    // 「已达标但上次发放失败」的重试要靠它(段二会重判)。
    if (ins.count === 0) return { counted: false, reached: reachedTarget(a.spec, state), state, windowKey };

    const r = advance({ spec: a.spec, state, effect: a.effect, betCents: a.betCents, dayKey });
    await tx.promoProgress.update({
      where: { ruleId_userId_windowKey: { ruleId: a.ruleId, userId: a.userId, windowKey } },
      data: { count: r.next.count, amountCents: r.next.amountCents, lastDayKey: r.next.lastDayKey },
    });
    return { counted: true, reached: r.reached, state: r.next, windowKey };
  });
}

export interface GrantIfReachedArgs {
  tenantId: string;
  ruleId: string;
  userId: string;
  spec: ProgressSpec;
  windowKey: string;
  /** 每人限领上限(null = 不限)。**里程碑靠它防重复发**:里程碑达标后不清零,
   *  没有这道闸的话第 N 局之后每一局都会再发一次。 */
  perUserMax: number | null;
  // 批 3 起是 `LimitPeriod`(含 month)。**引事实源,不再手抄 union** ——
  // 手抄的三份当天就漏了两份,typecheck 当场拦下。
  perUserPeriod: LimitPeriod | null;
  /**
   * **按身份限领时,把哪些账号的笔数合起来数**(批 1,PRD §3.3D)。
   *
   * 省略 = 按账号算(只数 `userId`),与批 1 之前逐字节等价。
   * 集合由 `promoIdentity.identityIdsByRule` 产出 —— **这里不判关联**。
   *
   * ⚠️ **进度类活动也要接**:它是第四条发放路径(挑战/连胜/里程碑),
   * 不接的形态是运营在一条挑战活动上勾了「按身份」、界面显示得好好的、
   * 而计数仍按单个账号走 —— 假配置面,而且是发钱那一侧的。
   */
  countUserIds?: readonly string[];
  /** 总量闸(批 3)。`null` = 这条规则没配 —— 那一行零开销返回。 */
  caps: CapSpec | null;
  /** 这一轮要发多少(分)。**只给每日上限那道闸用**(`已发 + 本笔 > 上限` 的 strict
   *  比较式);金额怎么算仍然只有执行器一处,这里不参与成形。 */
  amountCents: bigint;
  offsetMin: number;
  /** 真正动钱的那一步。**由调用方提供** —— 金额/打码/预算档的成形只有执行器一处,
   *  这里只管「什么时候允许发、发完怎么清」。`round` = 第几轮(进幂等键)。 */
  grant: (tx: Prisma.TransactionClient, round: number) => Promise<GrantResult>;
}

export type GrantOutcome = 'granted' | 'not-reached' | 'per-user-limit' | 'deduped';

/**
 * 段二:达阈值就发,发成功才清零。**整段一个事务** —— 见文件头。
 *
 * 抛出的异常(预算拒绝等)由调用方处理:进度已在段一提交,不受影响。
 */
export async function grantIfReached(a: GrantIfReachedArgs): Promise<GrantOutcome> {
  return prisma.$transaction(async (tx) => {
    // **总量闸排在进度行锁之前**(锁序,见 promoCaps 文件头):它是规则级的,
    // 比这把「规则 + 玩家」的锁粗一级,两处顺序相反就是 ABBA 的构成条件。
    // 撞闸抛 `PromoCapError`(继承 `RewardBudgetError`),由 `advanceMatched` 那条
    // 「只有预算拒绝才吞」的 catch 接住 —— 进度已在段一提交,下次命中会再试,不会丢。
    await assertCapsInTx(tx, {
      tenantId: a.tenantId, ruleId: a.ruleId, userId: a.userId,
      caps: a.caps, offsetMin: a.offsetMin, amountCents: a.amountCents,
    });
    // 按身份限领时,**关联账号的进度锁也要取上**(批 1):只锁自己那把的形态是
    // 两个关联账号同时达标 → 各拿各的锁 → 双双通过下面那道限领复检 → 同一个人领两笔。
    // **按键排序后逐个取**(与 `postJournal` 的排序加锁、与事件执行器那一处同一条家法):
    // 同一顺序 ⇒ ABBA 死锁结构上不可能。自己那把也在这个集合里(关联集合含自己)。
    const progressLockUsers = a.countUserIds && a.countUserIds.length > 0 ? a.countUserIds : [a.userId];
    for (const k of progressLockUsers.map((uid) => lockKeyOf(a.tenantId, a.ruleId, uid)).sort()) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${k}, 0))`;
    }

    const cur = await tx.promoProgress.findUnique({
      where: { ruleId_userId_windowKey: { ruleId: a.ruleId, userId: a.userId, windowKey: a.windowKey } },
      select: { count: true, amountCents: true, lastDayKey: true },
    });
    if (!cur) return 'not-reached';
    const state: ProgressState = { count: cur.count, amountCents: cur.amountCents, lastDayKey: cur.lastDayKey };
    // **锁内重判**:段一之后可能又进了几注,以此刻的状态为准。
    if (!reachedTarget(a.spec, state)) return 'not-reached';

    // 限领复检必须在**锁内**,与充值侧同型(#223):事务外的快照在并发下会双双判为可发。
    // 进度规则一律是原生规则(没有 sourceCampaignId —— 迁移产物全是充值活动),
    // 所以只数 `RewardGrant(ruleId, userId)`,不走 BonusGrant 那一路。
    const since = periodStartUtc(a.perUserPeriod ?? 'lifetime', new Date(), a.offsetMin);
    // 数谁的笔数:按身份档要把关联账号合起来数(批 1)。**只改锁不改计数的形态是
    // 「锁对了、数的还是他自己那几笔」** —— 防超发的承重点当场失效。
    const countUsers = a.countUserIds && a.countUserIds.length > 0 ? [...a.countUserIds] : [a.userId];
    const grantsInPeriod = await tx.rewardGrant.count({
      where: {
        tenantId: a.tenantId,
        ...(countUsers.length === 1 ? { userId: countUsers[0] } : { userId: { in: countUsers } }),
        ruleId: a.ruleId,
        ...(since ? { createdAt: { gte: since } } : {}),
      },
    });
    if (a.perUserMax != null && grantsInPeriod >= a.perUserMax) return 'per-user-limit';

    // ── 轮次号:**终身计数,不能与限领窗口共用**(2026-08-03 自审查出的 P0)────────
    // 轮次进幂等键(`progress:{userId}:{round}`),而**幂等键的作用域是终身** ——
    // 若按「本周期已发几次」算,新周期计数归零 → 轮次回到 1 → 键与上个周期第一次发放
    // 完全相同 → L1 判为重复发放 → **静默不发**:玩家达标了、账目全对、零报错。
    // 五个模板的默认限领周期全是 day/week,所以这是**默认配置就会踩**的路径。
    //
    // 两个计数回答的是两个问题,只是曾经长得像:
    //   · 限领 = 「这个周期内他领过几次」  → 带 since
    //   · 轮次 = 「这条规则一共给他发过几次」→ 不带 since,只增不减
    // lifetime 档下两者恒等,省掉第二次查询。
    const lifetimeGrants = since === null
      ? grantsInPeriod
      : await tx.rewardGrant.count({ where: { tenantId: a.tenantId, userId: a.userId, ruleId: a.ruleId } });

    // **由 RewardGrant 计**(天然幂等):同一轮重试算出同一个数字 → 同一把幂等键 → L1 短路。
    // 用状态行上自己维护一个计数器的话,清零失败就会错位 —— 所以不留那个字段。
    const res = await a.grant(tx, lifetimeGrants + 1);
    if (!res.granted) return 'deduped'; // L1 幂等短路:这一轮早发过,不再清零(状态已是清零后的)

    await tx.promoProgress.update({
      where: { ruleId_userId_windowKey: { ruleId: a.ruleId, userId: a.userId, windowKey: a.windowKey } },
      data: afterGrant(a.spec, state),
    });
    return 'granted';
  });
}

/**
 * 冲正(开奖回滚)时的进度处置。**按机制分别处理**(PRD §3.4):
 *   · 累计类 → 扣减该期计入的量(加法状态可干净回退)
 *   · 连中/连输/活跃天 → **清零**(序列状态无法干净回退:被冲正的那次之后可能已有
 *     清零或累加,重放不可行)。清零是保守方向 —— 宁少发不多发。
 * 已发出去的奖励**不追讨**(BON-M1 同 doctrine),由调用方记异常。
 *
 * @param anchor 该期条目的业务锚(按期判定恒为 `draw:{drawId}`)
 */
export async function reverseProgressForAnchor(args: {
  tenantId: string;
  anchor: string;
}): Promise<{ entries: number; reset: number; decremented: number }> {
  const entries = await prisma.promoProgressEntry.findMany({
    where: { tenantId: args.tenantId, anchor: args.anchor },
    select: { id: true, ruleId: true, userId: true, windowKey: true, amountCents: true },
  });
  let reset = 0; let decremented = 0;
  if (entries.length === 0) return { entries: 0, reset: 0, decremented: 0 };

  // 规则的 spec 决定怎么退(加法状态扣减 / 序列状态清零),所以要按 ruleId 取一次。
  const ruleRows = await prisma.promoRule.findMany({
    where: { tenantId: args.tenantId, id: { in: [...new Set(entries.map((e) => e.ruleId))] } },
    select: { id: true, spec: true },
  });
  const specs = new Map<string, ProgressSpec>();
  for (const r of ruleRows) {
    const ps = parseRuleSpec(r.spec);
    if (ps.ok && ps.spec.progress) specs.set(r.id, ps.spec.progress);
  }

  for (const e of entries) {
    const spec = specs.get(e.ruleId);
    if (!spec) continue; // 规则已删/spec 已坏:条目删掉即可,没有状态可回退
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKeyOf(args.tenantId, e.ruleId, e.userId)}, 0))`;
      const where = { ruleId_userId_windowKey: { ruleId: e.ruleId, userId: e.userId, windowKey: e.windowKey } };
      const cur = await tx.promoProgress.findUnique({ where, select: { count: true, amountCents: true } });
      if (!cur) return;
      if (spec.kind === 'periodSum' || spec.kind === 'milestone') {
        // 加法状态可干净回退。**两个量都要退**:次数档退次数、金额档退当初计入的本金
        // (存在条目里)。只退次数的话,金额档的累计只涨不退 —— 玩家投注被冲正了,
        // 「本周已投 $500」却还挂着,下一次达标是白送。都不许退成负数。
        await tx.promoProgress.update({
          where,
          data: {
            count: Math.max(0, cur.count - 1),
            amountCents: cur.amountCents > e.amountCents ? cur.amountCents - e.amountCents : 0n,
          },
        });
        decremented += 1;
      } else {
        await tx.promoProgress.update({ where, data: { count: 0, lastDayKey: null } });
        reset += 1;
      }
    });
  }

  await prisma.promoProgressEntry.deleteMany({ where: { tenantId: args.tenantId, anchor: args.anchor } });
  return { entries: entries.length, reset, decremented };
}
