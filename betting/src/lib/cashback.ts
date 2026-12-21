import 'server-only';
import { prisma } from './prisma';
import { previousPeriodTz } from './cashbackPeriods';
import { reportTzOf } from './reportTz';
import { ACCOUNT_CURRENCY } from './money';
import { NET_TXN_TYPES, bucketsOf, playerNetLossCents, type ProviderTxnSum } from './providerTxnNet';
import { tenantDayKeysInWindow, netLossAfterDeductions } from './netLossSpec';
import { PRIMITIVE_CREDIT_CASH } from './rewards';

// 亏损返现 (loss cashback). Periodic rebate on a player's net loss over a window.
// Default payout is CASH (credited straight to the withdrawable balance, no
// wagering — it's money the player already lost); optionally BONUS (locked +
// wagering). 结算由 `cashback-settle` 每小时 tick 驱动(也可由运营手工触发);
// idempotent per period via the BonusGrant (campaignId, sourceRef) unique constraint.
//
// 注:原注释写的是「operator-triggered (no cron)」—— 那是加 `cashback-settle` cron
// **之前**的事实,而 #219 的多发正是因为"周期键"这个前提在补 cron 时没人复核。

const CUR = ACCOUNT_CURRENCY;

/**
 * **换周期键口径的一次性过渡闸**(#219)。
 *
 * 旧实现的 WEEKLY 键是滚动窗口 `W:{今天-7}~{今天-1}`,与新的自然周键**不可能相等** —— 于是一条
 * 在旧口径下已结算过的活动,换口径后的头几期会拿到"没发过"的新键,把与旧窗口**重叠的那几天
 * 再返一次**。旧口径的覆盖上界恰好是**升级当天 00:00**(它的 end 恒为 today 00:00),所以水位取
 * 升级当天的 dateKey:新周期起点早于它 = 与已结算区间重叠 → 跳过。头一两期少发,是刻意的方向
 * 选择 —— 重复发钱不可逆,漏发一期运营可手工补。
 *
 * 水位**只写一次、从不更新**:它是过渡标记,不是"上次结算到哪"的游标。写成游标会让同一周内的
 * 重跑被自己挡掉(首轮部分用户失败就再也补不上),而周内幂等本就该由 sourceRef 承担。
 * 从未结算过的活动写入的是本期起点(等价于不设限),所以新活动第一期照常结算。
 *
 * 只对 WEEKLY 设:DAILY 的键没变、不存在过渡问题,加闸只会白白漏发一天。
 */
/**
 * 净亏聚合(口径的**唯一权威**)。
 *
 * **净亏 = (投注 − 派彩) − 同期已领取返水 − 同期已发放且未作废的活动奖金。**
 * (2026-09-18,PRD `2026-09-18-promo-p0-coverage` §3.4;此前只有三源毛额那一半。)
 * 扣减项的取数口径与理由逐条写在下面各个 where 上方;**不夹下限 0** —— 那是发钱侧的
 * 口径,由消费方各自 `> 0n` 过滤时兑现(后台输赢榜靠负数区分输赢,夹在这里会看不到赢家)。
 *
 * ⚠️ **全量切换、只有一个实现**(PO 2026-09-18 定):所有消费方都吃这一个函数,
 * 不许再出现第二个"净亏"。两套的形态是「同一笔亏损在两条活动里算出不同的数,
 * 而两处代码单看都对」。改口径的当天,正在跑的亏损返现金额就会变小 —— 这是预期,不是故障。
 *
 * 扣减用的窗口**与毛额是同一个** `[start, end)`,没有第二个周期键:各算一次就会错位。
 *
 * `opts.userId` —— 只算这一个玩家(批六,2026-08-25 架构复评)。
 * **不是另写一份实现**:同一个函数、同一组 where、同一套加减法,只是多一个等值过滤。
 * 各写一份的形态是「玩家在活动页看到的预估返现,与结算真发的数不一样」,
 * 而两边代码单看都对 —— 本项目对此有明确纪律(口径只许有一份)。
 *
 * 为什么需要它:消费方里**只有玩家活动页要单人**(后台榜单/试算/人群门槛
 * 确实要全租户)。而活动页是玩家侧高频入口 —— 每打开一次就做一遍**全租户**
 * 周级三表聚合,再把结果丢掉只取自己那一行。日活 10 万下这是最直接的打库放大器。
 */
export async function netLossByUser(
  tenantId: string, start: Date, end: Date, opts?: { userId?: string },
): Promise<Map<string, bigint>> {
  const userScope = opts?.userId ? { userId: opts.userId } : {};
  const where = { tenantId, ...userScope, createdAt: { gte: start, lt: end } };
  // 返水按**归属日**归期(理由见 `netLossSpec.ts` 头部),所以先把窗口换算成租户本地日期键。
  const tz = await reportTzOf(tenantId);
  const dayKeys = tenantDayKeysInWindow(start, end, tz);
  const [rounds, pt, lottery, rebate, promoCash, promoLocked] = await Promise.all([
    prisma.gameRound.groupBy({ by: ['userId'], where, _sum: { betAmount: true, payoutAmount: true } }),
    prisma.providerTransaction.groupBy({ by: ['userId', 'type'], where: { ...where, type: { in: [...NET_TXN_TYPES] } }, _sum: { amount: true } }),
    // 第三源:六合彩注单(WON/LOST 计,按 settledAt 归期;净亏 = 投注 − 派彩)。和局/撤单净 0 不计。
    prisma.lotteryBet.groupBy({ by: ['userId'], where: { tenantId, ...userScope, status: { in: ['WON', 'LOST'] }, settledAt: { gte: start, lt: end } }, _sum: { amountCents: true, payoutCents: true } }),
    // 扣减①:**已领取**返水(`claimedCents`),按**归属日** `dateKey`。
    // ⚠️ 不取 `rebateCents`(计提):那是玩家还没领到手的钱,扣了等于罚他手慢。
    // ⚠️ 不按 `createdAt`:补结的日结行到账最晚而归属日很早,会落进错误的周期。
    dayKeys.length === 0 ? [] : prisma.rebateSettlement.groupBy({
      by: ['userId'], where: { tenantId, ...userScope, dateKey: { in: dayKeys } }, _sum: { claimedCents: true },
    }),
    // 扣减②a:活动发出的**现金**奖金。现金一旦到账就不存在"作废",所以无状态条件。
    // `ruleId: { not: null }` = 由营销活动规则发出的(人工调额 / VIP / 签到 / 返佣不是活动奖金)。
    prisma.rewardGrant.groupBy({
      by: ['userId'],
      where: { ...where, primitive: PRIMITIVE_CREDIT_CASH, currency: CUR, ruleId: { not: null } },
      _sum: { amountCents: true },
    }),
    // 扣减②b:活动发出的**锁定奖金**,只算**未作废**的 —— EXPIRED(到期没打完被没收)
    // 与 CANCELLED(运营撤销)那两档玩家一分钱没拿到,扣了就是凭空把他的亏损算小。
    //
    // ⚠️ **排除 `sourceType='cashback'` 的占位行**(X1,PRD `2026-12-19-cashback-double-deduct` 修法 A)。
    // 周期结算类活动的**现金档**在同一事务里写两行:`RewardGrant`(`creditCash.grant`,上面 ②a 已扣)
    // + 一条占位 `BonusGrant`(`COMPLETED`、`ruleId` 非空、`sourceType='cashback'`,
    // 写入点 `promoGrantCore.ts` `grantSweepAward` 末尾,它是 #231 的跨路径幂等锚)。不排除的话
    // 同一笔现金在下一期净亏里被 ②a、②b 各扣一次 → 下一期返现 / 救援金少发(实测 7% × 3500 = 245)。
    // 这两处是**一对**:改占位行的形态(`sourceType` / `status` / `ruleId`)必须回来看这里,反之亦然。
    // 写法必须**对空值安全**:`{ not: 'cashback' }` 单独写会生成 `<> 'cashback'`,把 `sourceType`
    // 为空的真锁定奖金也排除掉(那些该扣)。守卫 `test/netLossDeduction.test.ts` ④′ 钉着这两个分支,
    // 以及「任何 `grantLockedBonus(` 调用点都不许传 `sourceType: 'cashback'`」这个标记前提。
    prisma.bonusGrant.groupBy({
      by: ['userId'],
      where: {
        tenantId, ...userScope, createdAt: { gte: start, lt: end }, currency: CUR, ruleId: { not: null }, status: { in: ['ACTIVE', 'COMPLETED'] },
        OR: [{ sourceType: null }, { sourceType: { not: 'cashback' } }],
      },
      _sum: { amountCents: true },
    }),
  ]);
  const loss = new Map<string, bigint>();
  for (const r of rounds) {
    loss.set(r.userId, (loss.get(r.userId) ?? 0n) + (r._sum.betAmount ?? 0n) - (r._sum.payoutAmount ?? 0n));
  }
  // 净亏口径**只在 `providerTxnNet` 定义一处**:押注侧 Σ BET − Σ REFUND,派彩侧 Σ WIN − Σ WINBACK。
  // 此前这里写的是 `type === 'BET' ? 1n : -1n` —— 收回派彩(WINBACK)被当成一笔派彩加给玩家,
  // 玩家的亏损被算小、亏损返现少发,而那是玩家直接看得见的钱(2026-09-06 D-34)。
  const byUser = new Map<string, ProviderTxnSum[]>();
  for (const p of pt) {
    const acc = byUser.get(p.userId) ?? [];
    acc.push({ type: p.type, amountCents: p._sum.amount ?? 0n });
    byUser.set(p.userId, acc);
  }
  for (const [userId, sums] of byUser) {
    loss.set(userId, (loss.get(userId) ?? 0n) + playerNetLossCents(bucketsOf(sums)));
  }
  for (const b of lottery) {
    loss.set(b.userId, (loss.get(b.userId) ?? 0n) + (b._sum.amountCents ?? 0n) - (b._sum.payoutCents ?? 0n));
  }
  const sumOf = <T extends { userId: string }>(rows: T[], pick: (r: T) => bigint | null | undefined) =>
    new Map(rows.map((r) => [r.userId, pick(r) ?? 0n]));
  return netLossAfterDeductions(loss, [
    sumOf(rebate, (r) => r._sum.claimedCents),
    sumOf(promoCash, (r) => r._sum.amountCents),
    sumOf(promoLocked, (r) => r._sum.amountCents),
  ]);
}

// Pay a cashback to one user inside a transaction. CASH -> withdrawable balance;
// BONUS -> locked grant with wagering. Recorded as a BonusGrant for the 发放记录.
/** 事务内发现租户已切换到 L3 —— 由 settleCashback 捕获并中止整轮结算(#223)。 */
// (退役批次2)legacy 结算机器已删除:weeklyPeriodSettleable / payCashbackInTx /
// CashbackResult / settleCashback —— 返现的唯一执行体是 promoSweepExecutor(SWEEP 规则)。
// 本文件保留:净亏聚合 netLossByUser(三源口径的唯一权威)+ population provider + 人群门槛。

export interface PopulationCandidate {
  userId: string;
  /** 该周期的净亏(分),作为金额公式的基数。 */
  basisCents: bigint;
}

export interface PopulationBatch {
  /** ⚠️ **periodKey 由 provider 产出,引擎只透传,绝不重算**(plan §11 P0-2)。
   *
   *  旧路径的幂等锚是 `BonusGrant @@unique(campaignId, sourceRef)`,
   *  `sourceRef = "{periodKey}:{userId}"`,而 periodKey 形如 `D:2026-07-21` /
   *  `W:2026-07-15~2026-07-21` —— 它里面**编码了窗口的日期字符串**。
   *  引擎若自己按 period 重算窗口,只要差一秒跨天,算出的 periodKey 就不同,
   *  于是 sourceRef 不同 → 锚失效 → **同一周期发两次**。
   *  所以窗口口径只有一个权威来源:本文件的 `previousPeriod`。 */
  periodKey: string;
  start: Date;
  end: Date;
  candidates: PopulationCandidate[];
}

/** provider 注册表(§3.4b:sweep 的人群由**域内** provider 产出,DSL 只声明名字)。
 *  `netLoss` 复用本文件的三源聚合 —— **绝不在 DSL 里重造**(重造必然破坏等价)。 */
export type PopulationProvider = (tenantId: string, period: 'DAILY' | 'WEEKLY' | 'MONTHLY', now: Date, limit?: number) => Promise<PopulationBatch>;

export const netLossPopulation: PopulationProvider = async (tenantId, period, now, limit) => {
  // 周期按**租户时区**切(ADR-42 批六,2026-08-12)。原来跑的是**服务器进程时区** ——
  // 那意味着换一台机器部署,同一个租户的「上一周」就悄悄换了七天里的另一段,
  // 而返现的幂等锚里编码着这段日期,失配的表现是**同一期重发一遍**。
  // 迁移前已用 `scripts/tz-migration-parity.ts` 对拍:现网配置下键逐字节不变。
  const tz = await reportTzOf(tenantId);
  const { start, end, key } = previousPeriodTz(period, now, tz);
  const losses = await netLossByUser(tenantId, start, end);
  const all = [...losses.entries()]
    .filter(([, v]) => v > 0n)
    .map(([userId, basisCents]) => ({ userId, basisCents }))
    // 排序让 limit 截断是确定性的(否则"每次跑到的人不同"会让影子报表无法复现)
    .sort((a, b) => (a.userId < b.userId ? -1 : 1));
  // P2-8:规模债是从 settleCashback 继承的,不是新增。limit 是**钩子** ——
  // 真要分页时在这里加游标,而不是等"候选人 × 规则数"的乘积在多规则时代失控了才动。
  return { periodKey: key, start, end, candidates: limit ? all.slice(0, limit) : all };
};

/**
 * 净存款聚合(「累计存款阶梯」人群的基数,2026-09-20;PRD `2026-09-18-deposit-sum-sweep.md` §3.1)。
 *
 * **本期净存款 = Σ(本期入账成功的充值) − Σ(本期未被退回的提现)**,负数由消费方夹成 0。
 *
 * ⚠️ **为什么不走账本(写下来,否则下一个人会「顺手统一」过去)**:账本里
 * **冲正与拒绝都记成 `ADJUSTMENT`**,不是反向的 `DEPOSIT`/`WITHDRAWAL`
 * (`deposits.ts` 的 `deposit_reversed`、`withdrawals.ts` 的 `withdrawal_rejected`),
 * 所以按 journal type 求和拿到的是**毛额**:被冲正的充值仍计入(**发钱方向的误差**)、
 * 被拒的提现算成提走了(玩家会说「我明明充了这么多」)。按订单终态算则两者都对。
 * 这与 `netLossByUser` 同一思路 —— 它也从域表按状态算。
 *
 * ⚠️ **同批发现、本批不修**:`tenantReports.ledgerByUser` 给「玩家价值」「渠道效果」两张报表
 * 算的「累计充值 / 净存款」正是上面那个毛额口径。既有偏差,与本需求无关,**不顺手改**
 * (PRD §7 已登记)。
 *
 * 两侧的归期字段**刻意不同**,各有理由:
 * · 充值按 `creditedAt`(钱真正到账的时刻;`createdAt` 是玩家点下单的时刻,
 *   跨周期下单的单子会算进错误的月);
 * · 提现按 `createdAt`(**申请即冻结**,那一刻钱就离开了可用余额 —— 与提现日限额
 *   那条查询同口径)。
 *
 * 提现侧的状态集 `PENDING/PROCESSING/COMPLETED` **与 `withdrawals.ts#assertWithdrawalLimits`
 * 的日限额查询逐字相同**,不是巧合:两处问的是同一个问题(「哪些提现已经把钱带走了」)。
 * 改一处必须同改另一处,否则同一个玩家在「今天还能提多少」与「本期净存款是多少」
 * 两个界面上看到的钱对不上,而两处代码单看都对。
 * ⚠️ 这里**不过滤 `currency`**,与那条查询保持一致:提现单只有一个建单入口
 * (`requestWithdrawal`),它写死 `currency: ACCOUNT_CURRENCY, amount: usdAmount`,
 * 所以 WITHDRAWAL 行恒为美分。接第二种计价货币的那天,**两处要一起加过滤**。
 *
 * `opts.userId` —— 只算这一个玩家,与 `netLossByUser` 同一处理:申请制那条路
 * (`promoApplications.selfApplyQuote`)只要自己那一行,全租户聚合完再取一行是打库放大器。
 */
export async function netDepositByUser(
  tenantId: string, start: Date, end: Date, opts?: { userId?: string },
): Promise<Map<string, bigint>> {
  const userScope = opts?.userId ? { userId: opts.userId } : {};
  const [deposits, withdrawals] = await Promise.all([
    prisma.depositOrder.groupBy({
      by: ['userId'],
      where: { tenantId, ...userScope, status: 'CREDITED', creditedAt: { gte: start, lt: end } },
      _sum: { creditedUsdCents: true },
    }),
    prisma.transaction.groupBy({
      by: ['userId'],
      where: {
        tenantId, ...userScope, type: 'WITHDRAWAL',
        status: { in: ['PENDING', 'PROCESSING', 'COMPLETED'] },
        createdAt: { gte: start, lt: end },
      },
      _sum: { amount: true },
    }),
  ]);
  const net = new Map<string, bigint>();
  for (const d of deposits) net.set(d.userId, (net.get(d.userId) ?? 0n) + (d._sum.creditedUsdCents ?? 0n));
  for (const w of withdrawals) net.set(w.userId, (net.get(w.userId) ?? 0n) - (w._sum.amount ?? 0n));
  return net;
}

/**
 * 「按周期累计净存款圈人」人群(2026-09-20)。
 *
 * 与 `netLossPopulation` **刻意长得一模一样**(同样经 `previousPeriodTz` 取窗口与键、
 * 同样按 userId 排序、同样把 limit 当钩子)—— 两个 provider 的差别**只有基数那一行**。
 * 各写一套流程的形态是「换个人群,周期键的算法也悄悄换了一种」。
 *
 * **负数夹成 0 在这里兑现**(提现多于充值的玩家):`> 0n` 的过滤与 netLoss 同一行代码,
 * 语义也相同 —— 基数 ≤ 0 的人本来就不该参与这一期。
 */
export const netDepositPopulation: PopulationProvider = async (tenantId, period, now, limit) => {
  const tz = await reportTzOf(tenantId);
  const { start, end, key } = previousPeriodTz(period, now, tz);
  const nets = await netDepositByUser(tenantId, start, end);
  const all = [...nets.entries()]
    .filter(([, v]) => v > 0n)
    .map(([userId, basisCents]) => ({ userId, basisCents }))
    .sort((a, b) => (a.userId < b.userId ? -1 : 1));
  return { periodKey: key, start, end, candidates: limit ? all.slice(0, limit) : all };
};

/** 人群注册表。**加一个人群 = 在这里加一行**,`POPULATION_PROVIDERS`(promoRules)那份
 *  枚举要同批加同一个名字 —— 两处对不上的表现是:运营在下拉里选得到,而执行器取不到 provider。 */
export const POPULATION_REGISTRY: Record<string, PopulationProvider> = {
  netLoss: netLossPopulation,
  netDeposit: netDepositPopulation,
};

/** sweep 的人群门槛(spec `trigger.minBasisCents`):基数低于门槛的候选人不参与。
 *  语义逐字对齐旧路径 settleCashback 的 `netLoss < minLossCents → continue`(≥ 才发)。
 *  **单一实现**(#235 的教训):影子跑批与真发执行器都必须经这里,不得各自 filter ——
 *  两侧各写一遍的同构必然漂移,而漂移方向在 diff 报表里看不出来。 */
export function applyMinBasis(candidates: PopulationCandidate[], minBasisCents?: string): PopulationCandidate[] {
  if (!minBasisCents) return candidates;
  const min = BigInt(minBasisCents);
  return candidates.filter((c) => c.basisCents >= min);
}

// Settle the previous period for all ACTIVE cashback campaigns of a tenant.
// Idempotent: re-running the same period is a no-op (unique sourceRef).
