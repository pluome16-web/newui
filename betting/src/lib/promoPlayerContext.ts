import 'server-only';
import { prisma } from './prisma';
import { getUserBalance } from './ledger';
import { ACCOUNT_CURRENCY } from './money';

// **`player.*` 条件的取值面**(审查 #221)。
//
// ── 为什么它必须存在,以及为什么必须是**一个**实现 ──────────────────────────
// `CONDITION_FIELDS` 白名单里有 6 个 `player.*` 字段,经 `/api/admin/promo-rules` 的
// admission 下发给后台编辑器 —— 运营可以写、四眼可以审、zod 会放行。但执行侧此前**从不
// 填 `ctx.player`**:`promoRuleEval.fieldValue` 取到 undefined,`conditionMet` 按"取不到值
// = 不满足"处理 → **带任何 player 条件的规则永不发放**,skip 原因还是普通的 condition-unmet,
// 不进任何异常计数。更糟的是影子同样不填,于是**两侧一致地不发**,diff 报表在结构上抓不到。
// (`RuleEvalCtx.player` 的注释当时写的是「留作 2c 的执行入口」—— 2c 落地了,这个入口没接。)
//
// 反方向同样错:SWEEP / INVOCATION 两个执行器**根本不求值 `spec.conditions`**,于是一条
// 「只给 VIP≥3 返现」的规则会给全体净亏人群发钱 —— **照着被四眼审批过的 spec 超发**,
// 与 #202「审的是 A、发的是 B」同型。
//
// 所以这里是**唯一**的取值面,四个消费方(event 执行器、影子、sweep 执行器、invocation
// 执行器)全部经它取。影子与执行器共用是硬要求:它们的等价性正是靠"共用同一段选择逻辑"
// 成立的,任何一侧单独实现都会让 diff 报表失去判据。

/** `player.*` 的取值。字段缺失一律留 undefined —— 求值侧按「取不到值 = 不满足」处理(宁可少发)。 */
export interface PlayerContext {
  vipLevel: number;
  country?: string;
  status: string;
  daysSinceRegister: number;
  checkinStreak: number;
  tags: string[];
  /** 画像物化档(PRD 2026-07-29 B2)。读物化列(与 riskBand 硬闸同口径,允许 6h 延迟);
   *  「—」档存 'none' 但**白名单值集只有 S/A/B/C** —— 空号写不进条件,也就圈不到。 */
  valueBand: string;
  /** 流失分 0-100;null = 特征不足,**不参与任何定向** */
  churnScore: number | null;
  lifecycle: string;
}

const DAY = 86_400_000;

function toContext(u: { vipLevel: number; country: string | null; status: string; checkinStreak: number; tags: string[]; createdAt: Date; valueBand: string; lifecycle: string; churnScore: number | null }, asOf: Date): PlayerContext {
  return {
    vipLevel: u.vipLevel,
    // null 不折成 '':空串会让 `player.country eq ''` 这种写法意外命中,而"没有国家"
    // 的正确语义是**取不到值**(→ 条件不满足),不是"国家等于空"。
    country: u.country ?? undefined,
    status: u.status,
    // **按 asOf 算,不按 now**(P7 时间口径):补漏重放旧事件时,注册天数必须是**当时**的值,
    // 否则同一个事件今天重放会得到与当初不同的判定 —— 那正是补漏最需要避免的事。
    daysSinceRegister: Math.max(0, Math.floor((asOf.getTime() - u.createdAt.getTime()) / DAY)),
    checkinStreak: u.checkinStreak,
    tags: u.tags,
    valueBand: u.valueBand,
    churnScore: u.churnScore,
    lifecycle: u.lifecycle,
  };
}

const SELECT = { id: true, vipLevel: true, country: true, status: true, checkinStreak: true, tags: true, createdAt: true, valueBand: true, lifecycle: true, churnScore: true } as const;

/** 批量取(sweep 的候选人群用)。查不到的 userId 不进 Map —— 调用方按"取不到 = 条件不满足"处理。 */
export async function playerContextsFor(tenantId: string, userIds: string[], asOf: Date): Promise<Map<string, PlayerContext>> {
  if (userIds.length === 0) return new Map();
  const users = await prisma.user.findMany({ where: { tenantId, id: { in: userIds } }, select: SELECT });
  return new Map(users.map((u) => [u.id, toContext(u, asOf)]));
}

/** 单人取(event / invocation 用)。 */
export async function playerContextFor(tenantId: string, userId: string, asOf: Date): Promise<PlayerContext | undefined> {
  const u = await prisma.user.findFirst({ where: { tenantId, id: userId }, select: SELECT });
  return u ? toContext(u, asOf) : undefined;
}

// ─────────────────────────────────────────────────────────────────────────────
// 账户当前状态(批 1,2026-09-18,PRD `2026-09-18-promo-p0-coverage` §3.3B)
// ─────────────────────────────────────────────────────────────────────────────
//
// ── 为什么与上面那一份分开,而不是并进 `PlayerContext` ──────────────────────
// 上面那份是**一行 `User`**(一次查询,顺带把画像物化列一起拿到);这四个字段各自要查
// 账户余额 / 提现 / 锁定奖金 / 充值单。并进去就意味着**每一注**都多付四次查询,
// 而投注是本项目最热的链路 —— 所以它只在真有规则用到时才解析
// (判据单源 `promoRules.needsAccountState`,与分类/场馆那两个字段同一条处理)。
//
// 第二个理由更要紧:`accountState` 整个缺省 = **没人要这四个字段**,
// 某一个键缺省 = **那个值取不到**。并进 `player` 之后,「忘了接线」与
// 「这个玩家真的没有这个值」在求值上长得一模一样,而前者是缺陷、后者是正常业务。
//
// ── 三条口径都不在这里发明 ──────────────────────────────────────────────────
//   · 余额 = `getUserBalance`(玩家在钱包页看到的那个数,同一个函数);
//   · 进行中打码 = `BonusGrant.status='ACTIVE'`(与 `memberBadges` 的「锁定奖金」、
//     `getBonusSummary` 的「进行中」同一个谓词);
//   · 充过值 = 有一张 `DepositOrder.status='CREDITED'`。
// 各写一份 where 的形态是「玩家页说他有进行中的打码,活动认为他没有」。

/** `player.*` 里那四个**账户当前状态**字段的取值。每个键都可缺 —— 缺了判不满足。 */
export interface AccountState {
  balanceCents: bigint;
  hasOpenWagering: boolean;
  depositedEver: boolean;
  /** **只有周期结算填得出来**(窗口 = 本期,与人群窗口同一个,PRD §3.3B③)。
   *  别的触发下 zod 已禁止引用该字段,所以这里缺省不是遗漏。 */
  hasWithdrawnInWindow?: boolean;
  /** 距上一笔**成功充值**多少天(2026-09-20,回归存送)。
   *
   *  ⚠️ **从没充值过的人这里是 `undefined`,不是一个很大的数** —— 缺了就判不满足,
   *  而那正是要的:他不是「回归」,是新人。给一个大数的形态是
   *  「回归存送」把全站没充过值的人一起圈进来,而运营看不出为什么。 */
  daysSinceLastDeposit?: number;
  /** 距上一次**登录**多少天(2026-09-20,同上)。
   *  ⚠️ 与上面那条刻意分开:文档 §4-B 写的是「N 天没登录**或**没充值」,
   *  而两者差别很大 —— 玩家天天登录看看但不充钱,那不是沉睡;而登录很容易被刷。
   *  PO 2026-09-20 选的是**按没充值**判,登录那条留给运营自己选。 */
  daysSinceLastLogin?: number;
}

/**
 * 「本期提过款」算哪些状态(批 1)。
 *
 * **不是 `FROZEN_WITHDRAWAL_STATUSES`** —— 那一份回答的是「现在有多少钱冻着」,
 * 刻意排除了 `COMPLETED`;而这里问的是「他这期间有没有把钱拿走」,
 * 已经付出去的那笔正是最主要的一种。两个问题不同,所以是两份清单,不是漂移。
 *
 * 写成「**不算退回的**」而不是正向列举:钱在**申请那一刻**就从玩家账上扣走了
 * (`requestWithdrawal`:USER − / EXTERNAL +),只有 `CANCELLED`(驳回)与
 * `FAILED`(打款失败)才回来。将来新增一个提现状态时,这种写法把它默认算成
 * 「提过款」—— 对救援金这类活动是**收紧**的方向(少发),而正向列举会默认漏掉它。
 */
const REFUNDED_WITHDRAWAL_STATUSES = ['CANCELLED', 'FAILED'] as const;

/**
 * 「这个账号至今有没有成功充值过」的**唯一口径**(批 4 抽出)。
 *
 * 两个消费方:条件字段 `player.depositedEver`(下面的 `accountStateFor`)与出款条件
 * 「提款前须先完成一笔充值」(`promoWithdrawalHolds`)。各写一遍 where 的形态是
 * 两处对同一个玩家给出不同答案 —— 活动页说「你已经满足」,提现却还被挡着。
 */
export async function hasDepositedEver(tenantId: string, userId: string): Promise<boolean> {
  const row = await prisma.depositOrder.findFirst({
    where: { tenantId, userId, status: 'CREDITED' },
    select: { id: true },
  });
  return row != null;
}

/** 单人取(event / invocation 用)。`window` 只有周期结算传。 */
export async function accountStateFor(
  tenantId: string, userId: string, window?: { start: Date; end: Date },
): Promise<AccountState> {
  const [balanceCents, openWager, deposited, withdrew, lastDep, lastLogin] = await Promise.all([
    getUserBalance(userId, tenantId, ACCOUNT_CURRENCY),
    prisma.bonusGrant.findFirst({ where: { tenantId, userId, status: 'ACTIVE' }, select: { id: true } }),
    hasDepositedEver(tenantId, userId), // 口径单源,见该函数
    window
      ? prisma.transaction.findFirst({
        where: {
          tenantId, userId, type: 'WITHDRAWAL',
          createdAt: { gte: window.start, lt: window.end },
          status: { notIn: [...REFUNDED_WITHDRAWAL_STATUSES] },
        },
        select: { id: true },
      })
      : Promise.resolve(null),
    // 上一笔**入账成功**的充值。与 `hasDepositedEver` 同一个状态口径(CREDITED)——
    // 各写一份 where 的形态是「活动认为他充过值,而『距上次充值』取不到」。
    prisma.depositOrder.findFirst({
      where: { tenantId, userId, status: 'CREDITED' },
      orderBy: { creditedAt: 'desc' }, select: { creditedAt: true },
    }),
    prisma.loginEvent.findFirst({
      // **排除注册那条基线**(批 4 为此加的 `baseline` 列):注册路由也写一行 LoginEvent,
      // 不排除的话「距上次登录」对刚注册的人恒为 0 天。
      where: { tenantId, userId, baseline: false },
      orderBy: { createdAt: 'desc' }, select: { createdAt: true },
    }),
  ]);
  // 天数按**整天**算(向下取整):运营配的是「15 天没充值」,14.9 天不该算满。
  const daysSince = (at: Date | null | undefined): number | undefined =>
    at ? Math.floor((Date.now() - at.getTime()) / 86_400_000) : undefined;
  return {
    balanceCents,
    hasOpenWagering: openWager != null,
    depositedEver: deposited,
    ...(window ? { hasWithdrawnInWindow: withdrew != null } : {}),
    // **取不到就不给这个键** —— 缺了判不满足(fail-closed),见类型上的说明。
    ...(lastDep?.creditedAt ? { daysSinceLastDeposit: daysSince(lastDep.creditedAt)! } : {}),
    ...(lastLogin?.createdAt ? { daysSinceLastLogin: daysSince(lastLogin.createdAt)! } : {}),
  };
}

/**
 * 批量取(周期结算的候选人群用)。
 *
 * **四次查询覆盖全部候选人**,不是「每人四次」—— 一期几百人的话后者是上千次往返
 * (与 `playerContextsFor` 同一条理由,也与 sweep 里预算快照「必须从外面传」同一条)。
 * 查不到的 userId **不进 Map**,调用方按「取不到 = 条件不满足」处理。
 */
export async function accountStatesFor(
  tenantId: string, userIds: string[], window?: { start: Date; end: Date },
): Promise<Map<string, AccountState>> {
  if (userIds.length === 0) return new Map();
  const [accounts, wagering, deposits, withdrawals] = await Promise.all([
    prisma.account.findMany({
      where: { tenantId, userId: { in: userIds }, type: 'USER', currency: ACCOUNT_CURRENCY },
      select: { userId: true, balance: true },
    }),
    prisma.bonusGrant.findMany({
      where: { tenantId, userId: { in: userIds }, status: 'ACTIVE' },
      select: { userId: true }, distinct: ['userId'],
    }),
    prisma.depositOrder.findMany({
      where: { tenantId, userId: { in: userIds }, status: 'CREDITED' },
      select: { userId: true }, distinct: ['userId'],
    }),
    window
      ? prisma.transaction.findMany({
        where: {
          tenantId, userId: { in: userIds }, type: 'WITHDRAWAL',
          createdAt: { gte: window.start, lt: window.end },
          status: { notIn: [...REFUNDED_WITHDRAWAL_STATUSES] },
        },
        select: { userId: true }, distinct: ['userId'],
      })
      : Promise.resolve([] as Array<{ userId: string | null }>),
  ]);
  const balanceBy = new Map(accounts.map((a) => [a.userId ?? '', a.balance]));
  const wagerSet = new Set(wagering.map((r) => r.userId));
  const depositSet = new Set(deposits.map((r) => r.userId));
  const withdrewSet = new Set(withdrawals.map((r) => r.userId ?? ''));
  return new Map(userIds.map((uid) => [uid, {
    // **没有账户行 = 余额 0**,与 `getUserBalance` 逐字同口径(那边也是 `?? 0n`)。
    // 这不是「取不到值」:没开过账户的人余额确实是 0,而「余额低于 X」对他应当成立。
    balanceCents: balanceBy.get(uid) ?? 0n,
    hasOpenWagering: wagerSet.has(uid),
    depositedEver: depositSet.has(uid),
    ...(window ? { hasWithdrawnInWindow: withdrewSet.has(uid) } : {}),
  }]));
}
