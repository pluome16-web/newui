import 'server-only';
import { prisma } from './prisma';
import { keys } from './rewards';
import { periodStartUtc, type LimitPeriod } from './promoLimitPeriods';

// **`limits.perUser` 的计数口径**(审查 #235)。影子与执行器共用这一份实现。
//
// ── 为什么必须共用 ─────────────────────────────────────────────────────────
// 「影子连续 N 天零 diff」当切换判据,前提是两侧走同一段判定。这段计数此前在
// promoShadow.ts 与 promoExecutor.ts 里各写了一遍(注释还特意写着"必须与执行器逐字同
// 口径")—— 靠人记住的同构必然漂移,而漂移的方向在 diff 报表里看不出来(两侧都变了
// 就还是零差异,两侧变得不一样才红,但那时已经分不清是规则差异还是实现差异)。
//
// ── 「prior」的语义:**本次事件之前** ──────────────────────────────────────
// 这是 #235 的要害。生产的真实时序是(deposits.ts):
//   ① 旧路径 `applyDepositBonus` 先发钱 → 写 BonusGrant(campaignId, sourceRef=orderId)
//   ② 然后才 `dispatchDepositCreditedNow` → 影子 `runShadowForEvent`
// 影子若把 ① 那一笔算进 priorGrantCount,一条 `perUser:{max:1}` 的规则就会被判「已达
// 上限」而不记命中 —— 而迁移脚本对「账户首充 / 活动首充」产出的正是 max:1。
// 结果:**几乎每条首充活动都永久 real=1 / shadow=0**,那道 7 天零差异的 gate 永远开不了。
//
// 语义上,旧路径为**同一笔订单**发的那笔不是 "prior" —— 它是同一事件在另一条轨道上的
// 产物。执行器天然不会踩到(切换后旧路径已让位),而且它另有组级 pre-grant 检查把
// 「本单已发」判成**幂等短路**;两者语义不同,影子却混成了「限额耗尽」。
// 所以这里统一排除**本次事件的锚**,两侧同时生效:
//   · 迁移产物(有 sourceCampaignId):按 `BonusGrant.sourceRef != anchor` 排除;
//   · 原生规则(无 campaign 锚):按 `RewardGrant.idempotencyKey != promo:{ruleId}:{anchor}` 排除。
//
// sweep/invocation 不传 anchor(它们没有"本次订单"这个概念),行为与从前一致。

export interface PriorGrantCounts {
  /** 给 `PromoRuleCandidate.priorGrantCount` 用:迁移产物数 BonusGrant,原生规则数 RewardGrant。 */
  countFor(rule: { id: string; sourceCampaignId: string | null }): number;
}

/** 计数入参:规则各带自己的限领周期(`spec.limits.perUser.period`)。省略 = lifetime。 */
export interface PriorRule {
  id: string;
  sourceCampaignId: string | null;
  period?: LimitPeriod;
  /**
   * **按身份限领时,要把哪些账号的笔数合起来数**(批 1,PRD §3.3D)。
   *
   * 省略 = 按账号算(只数 `userId` 自己),与批 1 之前逐字节等价。
   * 集合由 `promoIdentity.identityIdsByRule` 产出(它调风控的关联检测,**这里不判关联**)。
   *
   * ⚠️ 传进来的集合**必须含 `userId` 自己** —— 不含的话「他自己领过的那几笔」
   * 反而不算,按身份限次会变成比按账号还宽松,而这是一条资金闸。
   */
  countUserIds?: readonly string[];
}

/**
 * 计数选项。`anchor`=本次事件锚(充值单号,排除在「已领」之外);`now`=计数时刻(默认此刻,测试可注入)。
 *
 * **`offsetMin` 是必填,而且整个 `opts` 也是必填**(2026-08-12,ADR-42 复审)——
 * 它决定 day/week 限领周期的**日界**,也就是「这个人今天还能不能再领一次」。
 * 原来它是可选、默认 0(= UTC),而全站其他地方的默认是 480 —— 两个后果都发生过:
 *   · 试算(promoDryRun)整条路径没传,于是**永远**按 UTC 算周期,
 *     运营看到的试算人数与真实执行器差着日界那 8 小时;
 *   · 两个执行器写的是 `tenant ? tenantTzOffsetMin(tenant) : 0`,取不到租户行就退回 UTC,
 *     同一个站点日里能领两次。
 * 改成必填之后,「忘了传」从**静默按别人的日历结算**变成**编译不过**
 * (与 `previousPeriodTz` 的 `tzOffsetMin` 同一处理:给默认值就是给了一条忘了传也能跑的路)。
 */
export interface PriorGrantOpts {
  anchor?: string | null;
  offsetMin: number;
  now?: Date;
}

export async function priorGrantCounts(
  tenantId: string,
  userId: string,
  rules: ReadonlyArray<PriorRule>,
  opts: PriorGrantOpts,
): Promise<PriorGrantCounts> {
  const anchor = opts.anchor ?? null;
  const now = opts.now ?? new Date();
  const offsetMin = opts.offsetMin;

  // **按 (period, 数谁的笔数) 分桶**(period 那一维 2026-07-28,第二维批 1)。
  //
  // ① period:一次查多条规则,每条周期可能不同(一条按周、一条终身),不能在 where 上加
  //    一个统一 createdAt。同桶规则共用一个周期起点,可一次 groupBy;lifetime 桶不加时间
  //    条件。周期起点按**租户 tz**(periodStartUtc),绝不用服务器 tz(见 promoLimitPeriods)。
  // ② 数谁的笔数(批 1「按身份」带来的):同一次事件里可能同时有「只数自己」与
  //    「数这一串关联账号」两种规则,而它们的 where 在 `userId` 那一格上不同 ——
  //    合成一个桶就必然有一半算错。桶键用**排序后**的 id 串:同一组账号无论顺序如何都
  //    必须落进同一个桶,否则同一批人会被查两遍、各算一份计数。
  const byBucket = new Map<string, { period: LimitPeriod; userIds: readonly string[]; group: PriorRule[] }>();
  for (const r of rules) {
    const p = r.period ?? 'lifetime';
    // 省略 `countUserIds` = 按账号算。**在这里兜底一次,下面只认 `userIds`** ——
    // 下面再写一遍 `?? [userId]` 的形态是某一处漏了,而漏掉的那一处按账号算。
    const ids = r.countUserIds && r.countUserIds.length > 0 ? [...r.countUserIds].sort() : [userId];
    const key = `${p}|${ids.join(',')}`;
    const bucket = byBucket.get(key);
    if (bucket) bucket.group.push(r);
    else byBucket.set(key, { period: p, userIds: ids, group: [r] });
  }

  const campMap = new Map<string, number>();
  const ruleMap = new Map<string, number>();

  for (const [, { period, userIds, group }] of byBucket) {
    const start = periodStartUtc(period, now, offsetMin); // null = lifetime(不加下界)
    const sinceCond = start ? { createdAt: { gte: start } } : {};
    // 一个账号时写 `userId`、多个时写 `in` —— 两种形态的 where 都带 `tenantId`,
    // 租户作用域一个字没少(隔离红线)。
    const userCond = userIds.length === 1 ? { userId: userIds[0] } : { userId: { in: [...userIds] } };
    const campIds = group.map((r) => r.sourceCampaignId).filter((x): x is string => x != null);
    const nativeRuleIds = group.filter((r) => !r.sourceCampaignId).map((r) => r.id);

    const [byCamp, byRule] = await Promise.all([
      campIds.length
        ? prisma.bonusGrant.groupBy({
          by: ['campaignId'],
          where: {
            tenantId, ...userCond, campaignId: { in: campIds }, ...sinceCond,
            ...(anchor ? { NOT: { sourceRef: anchor } } : {}),
          },
          _count: true,
        })
        : Promise.resolve([]),
      nativeRuleIds.length
        ? prisma.rewardGrant.groupBy({
          by: ['ruleId'],
          where: {
            tenantId, ...userCond, ruleId: { in: nativeRuleIds }, ...sinceCond,
            // 原生规则没有 campaign 锚,本次事件的那笔只能按幂等键认(keys.promo(ruleId, anchor))
            ...(anchor ? { NOT: { idempotencyKey: { in: nativeRuleIds.map((id) => keys.promo(id, anchor)) } } } : {}),
          },
          _count: true,
        })
        : Promise.resolve([]),
    ]);

    // `groupBy` 按 campaignId / ruleId 聚合,**userId 不在 by 里**,所以多账号时
    // 每组的 `_count` 已经是这一串账号的合计 —— 正是按身份要的那个数。
    for (const r of byCamp) campMap.set(r.campaignId ?? '', r._count);
    for (const r of byRule) ruleMap.set(r.ruleId ?? '', r._count);
  }

  return {
    countFor: (r) => (r.sourceCampaignId ? (campMap.get(r.sourceCampaignId) ?? 0) : (ruleMap.get(r.id) ?? 0)),
  };
}
