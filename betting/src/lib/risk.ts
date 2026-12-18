import 'server-only';
import { RISK_RULE_DEFAULTS, resolveRiskRules, type RiskRules } from './riskRulesSpec';
import { buildHedgeAlert, findLinkedHedgePairs, HEDGE_PLAYS } from './lotteryHedge';
import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { currencyMeta, ACCOUNT_CURRENCY } from './money';
import { usdRate } from './rates';
import { sendToTenantOperators } from './notifications';
import { tenantById } from './tenant';
import { reportTzOf } from './reportTz';
import { tzDayStartUtc } from './reportWindow';
import type { Tenant, RiskSeverity } from '@prisma/client';
import { failureNoter, failureSummary, type SweepFailures } from './sweepFailures';
import { reportCondition } from './opsAlert';
import { refundsByOriginalBetDay } from './rebateAccrual';
import {
  dedupeSwallows, SUSTAINED_PLAY_DEDUPE_MS, decideCaseWrite, caseNotifies, caseSeverityAfter,
  type FlagDedupeMode,
} from './riskDedupeSpec';
import { validLotteryBetWhere, LOTTERY_BET_EXCLUDED } from './lotteryValidBet';
import {
  riskTypeLabel, riskFlagType, isBehaviorFlagType, VOIDED_ROUND_CREDIT_FLAG, type RiskFlagType,
} from './riskTypeLabels';
import type { ReviewWriteFailure } from './withdrawalRiskVerdict';
import {
  NEGATIVE_BALANCE_FLAG, negativeBalanceSeverity, negativeBalanceAlertKey, negativeBalanceAlertText,
} from './negativeBalanceSpec';
import { judgeSplitWithdrawal, splitWindowStart } from './splitWithdrawalSpec';

// Risk rules are per-tenant configurable via tenant.config.risk: each scenario
// has an enabled toggle and its threshold(s). The HANDLING of each scenario is
// fixed by its nature, not chosen:
//   - Betting risks (large_bet / bet_velocity) → NOTIFY the tenant's operators
//     (站内信). Bets already settled; we never freeze the player over a bet.
//   - Withdrawal risks (large_withdrawal / rapid_withdrawal) → mark the pending
//     withdrawal as REQUIRING REVIEW (it can't be paid out without an operator
//     clearing it) and notify operators. We flag the payout, not the account.
// Thresholds are in USD (all currencies normalized via rates.ts, so a large BTC
// bet and a large USDT bet are comparable).

// 形状与默认值住在 `riskRulesSpec.ts`(纯层)—— 后台「风控规则」表单是客户端组件,
// 引不动带 `server-only` 的本文件。原样再导出,既有引用点不用动。
export type { RiskRules };
export { RISK_RULE_DEFAULTS };

// Resolve a tenant's risk rules: config.risk (new) → legacy flat keys → defaults.
// 解析本体在纯层 `riskRulesSpec.resolveRiskRules`(2026-09-19 T13a 搬):放松判定读同一段。
export function riskRules(tenant?: Tenant | null): RiskRules {
  return resolveRiskRules(tenant?.config);
}

// Human amount of a minor-units value (e.g. 0.01 for 1_000_000 sat-scale ETH).
export function unitValue(amount: bigint, currency: string): number {
  return Number(amount) / 10 ** currencyMeta(currency).decimals;
}

// USD value (dollars) of a minor-units amount, via the currency's USD rate.
export function usdValue(amount: bigint, currency: string): number {
  try {
    return unitValue(amount, currency) * usdRate(currency);
  } catch {
    return unitValue(amount, currency); // unknown rate: fall back to face units
  }
}

// 告警类型的中文名与 `VOIDED_ROUND_CREDIT_FLAG` 住在纯层 `riskTypeLabels.ts`(唯一登记表,
// 2026-09-18 T09)—— 风控页 / 提现审核页是客户端组件,引不动本文件。原样再导出,既有引用点不用动。
export { riskTypeLabel, VOIDED_ROUND_CREDIT_FLAG } from './riskTypeLabels';

/**
 * **行为型的案件累加**(2026-09-19 批 2,PRD `docs/prd/2026-09-18-risk-case-model.md` §3.1)。
 *
 * 同一 `(租户, 玩家, 类型)` 只有一个未结案件:有就更新(最近命中时间 / 严重度取高 / 详情覆盖写),
 * 没有才新开。返回值 = 「这一次是新开或升级」(调用方据此通知运营)。
 *
 * 三段,每一段都承重:
 * ① **先不加锁读一次**。命中是热路径(大户每一注都命中),节流窗内的不升级命中在这里就返回 ——
 *    与改前的窗口去重同样只是一次索引查询,不开事务、不加锁、不通知。
 * ② **要写才进事务**,锁内**重新读一遍**再决定。advisory 锁键带**租户与类型**(64 位
 *    `hashtextextended`,见 `.claude/rules/money-and-ledger.md`「加锁纪律」)——
 *    不重读的话两个并发命中会各自按锁外那次快照去 `create`,同一类冒出两条未结案件。
 * ③ **条件更新带 `status: 'OPEN'`**。结案路由(`api/admin/risk`)不取这把锁,运营可能正好在
 *    读与写之间把案件结了 —— 不带这个条件就会把**已结的案件复活**(运营处理过的事情又冒回来)。
 *    命中 0 行 = 已被结案,视作没有未结案件、新开一条(`createdAt` 是新的等待起点)。
 */
async function raiseBehaviorCase(args: {
  tenantId: string;
  userId: string;
  type: RiskFlagType;
  severity: RiskSeverity;
  detail: Record<string, unknown>;
  // 刻意**不收**去重窗与去重口径:行为型的节流由 `decideCaseWrite` 一处定,
  // 收了就会有人往行为型调用点上传一个被默默忽略的窗口(假配置面)。
}, client: Prisma.TransactionClient | typeof prisma): Promise<boolean> {
  const pick = { id: true, severity: true, lastHitAt: true, createdAt: true } as const;
  // ① 锁外一次索引查询。作用域写在查询点上(纪律:别藏进构造函数里)。
  const peek = await client.riskFlag.findFirst({
    where: { tenantId: args.tenantId, userId: args.userId, type: args.type, status: 'OPEN' },
    orderBy: { createdAt: 'desc' }, select: pick,
  });
  if (decideCaseWrite(peek, args.severity, new Date()) === 'skip') return false;

  const write = async (tx: Prisma.TransactionClient): Promise<boolean> => {
    // ② 锁 + 重读。键里带租户与类型:少了租户,两家租户的同名玩家会互相串行(隔离红线)。
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`risk-case:${args.tenantId}:${args.userId}:${args.type}`}, 0))`;
    const fresh = await tx.riskFlag.findFirst({
      where: { tenantId: args.tenantId, userId: args.userId, type: args.type, status: 'OPEN' },
      orderBy: { createdAt: 'desc' }, select: pick,
    });
    const action = decideCaseWrite(fresh, args.severity, new Date());
    if (action === 'skip') return false;
    if (fresh && action !== 'create') {
      // ③ 条件更新:`status: 'OPEN'` 不许去掉,去掉就是「结了案又被命中复活」。
      const touched = await tx.riskFlag.updateMany({
        where: { id: fresh.id, tenantId: args.tenantId, status: 'OPEN' },
        data: {
          lastHitAt: new Date(),
          severity: caseSeverityAfter(fresh.severity, args.severity),
          detail: args.detail as Prisma.InputJsonValue,
        },
      });
      if (touched.count > 0) return caseNotifies(action);
      // 改到 0 行 = 运营刚把它结了 → 落到下面新开一条。
    }
    await tx.riskFlag.create({
      data: {
        tenantId: args.tenantId,
        userId: args.userId,
        type: riskFlagType(args.type),
        severity: args.severity,
        detail: args.detail as Prisma.InputJsonValue,
      },
    });
    return true;
  };

  // 调用方传了事务就在它里面做;没传就自己开一个 —— advisory 锁只能在事务里取。
  return client === prisma ? prisma.$transaction(write) : write(client as Prisma.TransactionClient);
}

// Create a risk flag, deduped. Returns true only when a NEW flag was created
// (so the caller runs its handling once, not on every repeat within the window).
// **2026-09-19 批 2 起按类型的种类分派**(`riskTypeLabels.RISK_CASE_KIND`):
//   · 行为型 → `raiseBehaviorCase`(案件累加);返回值含义扩成「新开**或升级**」。
//   · 事件型 → 下面这条原路径,一字未动(窗口去重 + 每次新开一行)。
// 二选一,不并存 —— 同一个类型不会两条路都走。
// `client`:可选的事务客户端(T06b)。六合彩结算后效果要让「大奖锚 + 标记」同一个事务提交,
// 所以标记得能写进调用方的事务里;不传 = 照旧用全局 client,既有调用点逐字不变。
async function raiseFlag(args: {
  tenantId: string;
  userId: string;
  /** 只收登记过的类型(`riskTypeLabels.ts`)—— 没登记的编译不过,页面就不会冒出裸代码。 */
  type: RiskFlagType;
  severity: RiskSeverity;
  detail: Record<string, unknown>;
  dedupeWindowMs?: number;
  /** 去重口径(判定在 `riskDedupeSpec.ts`)。不传 = `any`(窗口内有就吞),既有调用点逐字不变。 */
  dedupeMode?: FlagDedupeMode;
}, client: Prisma.TransactionClient | typeof prisma = prisma): Promise<boolean> {
  if (isBehaviorFlagType(args.type)) return raiseBehaviorCase(args, client);
  if (args.dedupeWindowMs) {
    const since = new Date(Date.now() - args.dedupeWindowMs);
    const existing = await client.riskFlag.findMany({
      where: { tenantId: args.tenantId, userId: args.userId, type: args.type, status: 'OPEN', createdAt: { gte: since } },
      select: { severity: true },
    });
    if (dedupeSwallows(existing.map((f) => f.severity), args.severity, args.dedupeMode ?? 'any')) return false;
  }
  await client.riskFlag.create({
    data: {
      tenantId: args.tenantId,
      userId: args.userId,
      type: args.type,
      severity: args.severity,
      detail: args.detail as Prisma.InputJsonValue,
    },
  });
  return true;
}

/**
 * `bonus_leak` 通知给运营的那句话。**文案按来源分**:充值退单那条没有"注单",金额也不是
 * 打码额而是**已兑付的现金**;沿用同一句话会让运营照着去查一个不存在的注单(2026-07-29 自审发现)。
 * 抽成纯函数是为了能喂输入真跑、断言产出(T28:站内信不解析 markdown)。
 */
export function bonusLeakNote(args: { cents: bigint; source: string; refKey: string }): string {
  // 金额用美元两位小数(风控通知里的既有口径:分 → 元),避免运营看到一串"分"。
  const usd = (Number(args.cents) / 100).toFixed(2);
  return args.source === 'deposit_reversal'
    ? `充值单 ${args.refKey} 已冲正/退单,但它发出的奖金此前已转为可提现真金 $${usd},按规则不予追讨。`
      + `请核查是否为「充值→拿奖金→提现→拒付」套利,必要时就地处置。`
    : `注单 ${args.refKey} 已退款/回滚,但它推进的打码额 $${usd} 所属奖金已转为可提现真金(来源 ${args.source}),按规则不予追讨。`
      + `请核查是否在反复「下注→退款」刷打码,必要时就地处置。`;
}

/** 作废之后对方还来入账时通知给运营的那句话(见 `raiseVoidedRoundCreditFlag`)。 */
export function voidedRoundCreditNote(args: {
  provider: string; gameCode: string; roundRef: string; verb: string; cents: bigint; voidedAt: Date;
  /** 这一局是怎么没的:我方人工作废(默认)· 对方自己取消过(2026-09-15 T01 · 契约对照 K-01)。 */
  cause?: 'manual_void' | 'provider_cancelled';
}): string {
  const usd = (Number(args.cents) / 100).toFixed(2);
  const how = args.cause === 'provider_cancelled'
    ? `此前已被对方自己取消、本金已退还玩家`
    : `已于 ${args.voidedAt.toISOString()} 被我方人工作废、本金已退还玩家`;
  return `供应商 ${args.provider} 的局 ${args.roundRef}(${args.gameCode})${how},`
    + `而对方随后又发来一笔 $${usd} 的入账(${args.verb})—— 已拒收,玩家没有多拿钱。`
    + `两边对这一局的结论不一致:请核实对方那边这一局到底成没成,必要时与对方对单。`;
}

/** 退款到达时,该注单推进的打码所属奖金**已经转成真金**(BON-M1)。
 *
 *  产品拍板:**不追讨** —— 退款不是我方发起的,倒扣会把玩家余额扣成负数,纠纷成本高于损失本身。
 *  所以这里唯一要做的是**让人看见**:风控页出一条可就地处置的告警 + 通知运营。
 *  与「软管控」一致:不冻结、不自动拒绝提现,处置权在运营手里。
 *
 *  注意它与既有 `chargeback`(检测到充值退单)不是一回事,别合并:那条是「有人退单了」,
 *  这条是「退单/回滚之后,奖金已经兑付出去了」,处置动作不同。
 *
 *  去重窗口 10 分钟:一次批量冲正会连着触发多笔,运营需要的是一条线索而不是一屏。 */
export async function raiseBonusLeakFlag(args: {
  tenantId: string; userId: string; cents: bigint; source: string; refKey: string;
}): Promise<void> {
  if (args.cents <= 0n) return;
  const created = await raiseFlag({
    tenantId: args.tenantId,
    userId: args.userId,
    type: 'bonus_leak',
    severity: 'HIGH',
    detail: { leakedCents: args.cents.toString(), source: args.source, refKey: args.refKey },
    dedupeWindowMs: 10 * 60_000,
  });
  if (created) {
    const body = bonusLeakNote(args);
    await notifyOperators(args.tenantId, args.userId, 'bonus_leak', 'HIGH', body).catch(() => {});
  }
}

/**
 * **作废之后对方还来派彩 —— 拒了,但必须有人知道**(T11 ①,🔴 双付路径)。
 *
 * 拦截本身在 `elitehubz/wallet.ts`。这里只是信号,而它是**必需的一半**:拒绝意味着
 * 不落流水行,于是 T09 那张「作废之后对方又动了这一局」的表从此数不到这一笔 ——
 * 堵住双付的同时把唯一的信号也堵没了。两边结论分叉这件事仍然要有人去查(对方为什么
 * 认为这一局还活着?我方作废对不对?),所以走风控标记 + 运营通知,与 T07 无锚入账同一通道。
 *
 * **开去重窗**:被拒之后对方通常会重投,每次都建一条标记的话运营看到的是一屏同样的行。
 * 10 分钟一条,与 `bonus_leak` 同档。
 */
export async function raiseVoidedRoundCreditFlag(args: {
  tenantId: string; userId: string; provider: string;
  gameCode: string; roundRef: string;
  /** 哪个动词被拒(win / complete)。 */
  verb: string;
  /** 对方想入账的金额(分)。0 也要报 —— 0 元派彩同样会带完结事件。 */
  cents: bigint;
  voidedAt: Date;
  /** 我方人工作废(默认)· 对方自己取消过(2026-09-15 T01 · K-01)。进标记详情与运营通知正文。 */
  cause?: 'manual_void' | 'provider_cancelled';
}): Promise<void> {
  const created = await raiseFlag({
    tenantId: args.tenantId,
    userId: args.userId,
    type: VOIDED_ROUND_CREDIT_FLAG,
    severity: 'HIGH',
    detail: {
      provider: args.provider, gameCode: args.gameCode, roundRef: args.roundRef,
      verb: args.verb, cents: args.cents.toString(), voidedAt: args.voidedAt.toISOString(),
      cause: args.cause ?? 'manual_void',
    },
    dedupeWindowMs: 10 * 60_000,
  });
  if (!created) return;
  await notifyOperators(
    args.tenantId, args.userId, VOIDED_ROUND_CREDIT_FLAG, 'HIGH', voidedRoundCreditNote(args),
  ).catch(() => {});
}

/**
 * **玩家欠着平台的钱 —— 让人知道**(T22,PRD §3.3)。事务**之后**调,best-effort。
 *
 * ── 这个函数不拦任何东西,它只是信号 ────────────────────────────────────────
 * 「禁下注 / 禁提现」账本已经挡死了(不变量:借记不得使余额转负)。这里补的是
 * 缺的那一半:**没有任何人会知道有人欠着钱**。三样一起给,少一样这条链就断:
 * 风控标记(能就地处置)· 运维告警(推到人手上)· 后台列表角标(T08 已做,读同一列)。
 *
 * ── 为什么放在事务外 ────────────────────────────────────────────────────────
 * 两样都不影响「钱扣没扣成」,而放进事务里会让一次告警发不出去连带把已经落定的
 * 退款/冲正整个回滚 —— 对方那边这笔已经成了,回滚就是两边账目分叉。
 * 代价是它们可能落不下来,所以**每一条失败都在服务端日志留一行**(最后的痕迹)。
 *
 * ── 不开去重窗 ──────────────────────────────────────────────────────────────
 * 调用方只在**这一次真的挂上保护态**时调(`enterNegativeBalanceHold` 返回 true),
 * 而那个闸要求 `currentReason === null` —— 它本身就是去重锚。再叠一个时间窗的话,
 * 「人工解除之后马上又欠上」会被吃掉,而那正是最该看见的一次。
 */
export async function raiseNegativeBalanceFlag(args: {
  tenantId: string; userId: string;
  /** 挂上时的余额(负数,分)。 */
  balanceCents: bigint;
  /** 已取值的阈值(≤ 0,分)。见 `negativeBalanceThresholdFor`。 */
  thresholdCents: bigint;
  source: string; refKey: string;
}): Promise<void> {
  const debtCents = -args.balanceCents;
  const severity = negativeBalanceSeverity({ debtCents, thresholdCents: args.thresholdCents });

  try {
    await prisma.riskFlag.create({
      data: {
        tenantId: args.tenantId, userId: args.userId, type: riskFlagType(NEGATIVE_BALANCE_FLAG), severity,
        detail: {
          balanceCents: args.balanceCents.toString(),
          debtCents: debtCents.toString(),
          thresholdCents: args.thresholdCents.toString(),
          source: args.source, refKey: args.refKey,
        } as Prisma.InputJsonValue,
      },
    });
  } catch (e) {
    console.error(`[negativeBalance] 风控标记落不下来 user=${args.userId} ref=${args.refKey}:`, e instanceof Error ? e.message : e);
  }

  // 玩家编号而不是邮箱(PRD §3.3):邮箱是选填的,本平台多数玩家没有。
  const user = await prisma.user.findUnique({
    where: { id: args.userId }, select: { playerNo: true, username: true },
  }).catch(() => null);
  const who = user?.playerNo ?? user?.username ?? args.userId;
  const text = negativeBalanceAlertText({
    who, debtCents, thresholdCents: args.thresholdCents, source: args.source, refKey: args.refKey,
  });

  // `reportCondition` 而不是裸 `fireAlert`:这是一个**有恢复态的条件**(欠款会被抵平),
  // 只写报警那一半的形态是「他早就还清了,而告警一直挂着,下一次真出事被当成那条还没消」。
  // 恢复那一半接在充值抵平自动解除上(`clearNegativeBalanceAlert`)。
  // 不带 `href`(2026-09-19 批 2,PRD §3.4):这是经 `fireAlert` 发给**平台运维**的告警,
  // 而 `/admin/risk` 是**租户**页 —— 平台账号点进去会被弹回来。租户运营看同一件事的地方
  // 是风控告警页与顶栏待办,不靠这条链接。一个点了到不了的链接比没有链接更糟。
  await reportCondition({
    key: negativeBalanceAlertKey(args.tenantId, args.userId),
    severity: 'critical', title: text.title, detail: text.detail,
  }, true).catch((e) => {
    console.error(`[negativeBalance] 告警发不出去 user=${args.userId} ref=${args.refKey}:`, e instanceof Error ? e.message : e);
  });
}

/**
 * **欠款还清了**(充值把负余额抵平、保护态自动解除)—— 报恢复,把那条告警收掉。
 *
 * 只在 `clearFundsHoldOnCredit` **真的解除了 `negative_balance`** 时调:
 * 充了但没充够(余额仍为负)时它返回 null,这里就不会被调到 —— 提前报「好了」
 * 比不报更糟,运营会以为这个人已经不欠钱了。
 *
 * **两半一起收**(2026-09-19 批 2,PRD §3.4):运维告警报恢复,**同一玩家未结的欠款标记
 * 也一并结掉**。原来只收了告警那一半,风控页上那条「玩家欠款」一直挂着 ——
 * 运营看到的是一件早就了结的事,而真信号被这种永远亮着的行埋掉。
 * 两个动作都**事务外、尽力而为**:失败只在服务端日志留一行,绝不阻塞入账(与本函数现有取舍一致)。
 */
export async function clearNegativeBalanceAlert(tenantId: string, userId: string): Promise<void> {
  // 自动结案:`resolvedById` 留空 = 不是人结的。结论写成人话,运营在已处理页签看得出是谁结的。
  await prisma.riskFlag.updateMany({
    where: { tenantId, userId, type: riskFlagType(NEGATIVE_BALANCE_FLAG), status: 'OPEN' },
    data: { status: 'RESOLVED', resolvedAt: new Date(), resolution: '欠款已抵平,系统自动结案' },
  }).catch((e) => {
    console.error(`[negativeBalance] 欠款标记结不掉 user=${userId}:`, e instanceof Error ? e.message : e);
  });

  const user = await prisma.user.findUnique({
    where: { id: userId }, select: { playerNo: true, username: true },
  }).catch(() => null);
  const who = user?.playerNo ?? user?.username ?? userId;
  await reportCondition({
    key: negativeBalanceAlertKey(tenantId, userId),
    // 标题要与报警那条**同形**(`clearAlert` 拿它去发恢复通知),否则收到的人对不上是哪一条。
    severity: 'critical', title: `玩家 ${who} 的欠款已抵平,资金保护态已自动解除`, detail: '',
  }, false).catch((e) => {
    console.error(`[negativeBalance] 恢复通知发不出去 user=${userId}:`, e instanceof Error ? e.message : e);
  });
}

// Message the tenant's operators about a fired risk. Best-effort.
async function notifyOperators(tenantId: string, userId: string, type: RiskFlagType, severity: RiskSeverity, note: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { username: true } });
  const who = user?.username ?? userId;
  const label = riskTypeLabel(type);
  await sendToTenantOperators({
    tenantId,
    senderLabel: '风控系统',
    title: `风控告警(${severity})· ${label}`,
    body: `用户 ${who} 触发「${label}」。${note}`,
  });
}

/** 测试注入:让某一类待审标记写入失败(`throw`)或改到 0 行(`zero_rows`)。见 `_setReviewMarkFaultForTest`。 */
export type ReviewMarkFault = 'throw' | 'zero_rows';
let reviewMarkFault: ((type: RiskFlagType) => ReviewMarkFault | null) | null = null;

/**
 * 仅测试用(PRD `2026-09-18-withdrawal-risk-verdict` §4.5):让 `markWithdrawalForReview` 对指定类型
 * 抛错或改到 0 行(传 null 还原)。没有它,「标记写失败不许被自动放行」只能靠推理。
 * 生产代码不许调,`test/withdrawalRiskVerdict.test.ts` 钉着调用点只在 `scripts/e2e-*`。
 */
export function _setReviewMarkFaultForTest(f: ((type: RiskFlagType) => ReviewMarkFault | null) | null): void {
  reviewMarkFault = f;
}

// Mark a pending withdrawal as requiring review so it isn't paid out until an
// operator clears it (surfaced with a badge in the withdrawal queue). Merges the
// marker into the transaction's metadata; keeps it PENDING.
// **返回改到的行数**(2026-09-18 T06):调用点全作用在「刚建好、还是待审核」的单上,
// 改到 0 行只可能是作用域错或运营毫秒级并发 —— 两种都不该悄悄过去,由调用方记为写入失败。
export async function markWithdrawalForReview(
  withdrawalId: string, tenantId: string, type: RiskFlagType, severity: RiskSeverity,
  /** 这一条原因的补充信息(活动稽核会带上是哪条活动)。进 `reviewReasons` 那一项。 */
  detail?: Record<string, string>,
): Promise<number> {
  const fault = reviewMarkFault?.(type) ?? null;
  if (fault === 'throw') throw new Error(`测试注入:${type} 的待审标记写入失败`);
  if (fault === 'zero_rows') return 0;
  // Atomic merge into metadata via jsonb_set, gated on the withdrawal still being
  // PENDING. The old read-modify-write raced approveWithdrawal's own metadata write
  // (lost update — the review flag could be silently dropped) and could stamp a
  // withdrawal that was already approved/paid. jsonb_set + WHERE status='PENDING'
  // fixes both (WD-3).
  // ⚠️ **`riskType` 是单值,后写的会盖掉先写的**(2026-09-11 查出并修)。
  // 一笔同时命中「大额提现」与「活动稽核」的提现,队列里只显示后写的那一个 ——
  // 而审核的人据此判断放不放行。所以除了保留 `riskType`(存量消费方还在读它),
  // **另外追加一个 `reviewReasons` 数组**:每种原因各占一项,去重后累积。
  // 两者并存是有意的:单值那一列是「最近一次的标记」,数组才是「这笔到底命中了几件事」。
  const reason = JSON.stringify([{ type, severity, ...(detail ?? {}) }]);
  return prisma.$executeRaw`
    UPDATE "Transaction"
    SET metadata = jsonb_set(jsonb_set(jsonb_set(jsonb_set(
        COALESCE(metadata, '{}'::jsonb),
        '{riskReview}', 'true'::jsonb, true),
        '{riskType}', to_jsonb(${type}::text), true),
        '{riskSeverity}', to_jsonb(${severity}::text), true),
        '{reviewReasons}',
        (
          SELECT jsonb_agg(DISTINCT r)
          FROM jsonb_array_elements(
            COALESCE(metadata->'reviewReasons', '[]'::jsonb) || ${reason}::jsonb
          ) AS r
        ), true)
    WHERE id = ${withdrawalId} AND "tenantId" = ${tenantId} AND type = 'WITHDRAWAL' AND status = 'PENDING'`;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * 收一次待审标记写入的结果,**不抛**:写失败或改到 0 行 → 返回一条写入失败,否则 null(2026-09-18 T06)。
 * 用法是把 `markWithdrawalForReview(...)` 的调用直接交进来 —— 标记仍走既有那一条复核链,这里只收结果。
 * 放不放行不看它(看本笔判定结果),它只决定队列里原因全不全 —— 所以一条写失败不许打断其余的写入,
 * 失败交给提现接口汇总(补写一次 `risk_eval_error`,条数交服务状况页)。「改到 0 行算写入失败」只在这一处判。
 */
export async function collectReviewWrite(type: RiskFlagType, write: Promise<number>): Promise<ReviewWriteFailure | null> {
  try {
    const n = await write;
    return n === 0 ? { type, stage: 'mark', reason: 'zero_rows' } : null;
  } catch (e) {
    return { type, stage: 'mark', reason: 'error', error: errText(e) };
  }
}

/**
 * 活动带来的人工稽核(2026-09-11,积木台批 2)。
 *
 * **骑在既有的复核链上,不另开一条**:标记 → `maybeAutoApproveWithdrawal` 拒绝自动放行 →
 * 提现队列红标 → 放行必须显式 `ackRisk` → 清除时留 `riskClearedBy`。
 * 另开一条的形态是「两套队列、两套放行动作」,而运营只会记得其中一套。
 *
 * **不去重**:与 `large_withdrawal` 那条同一条理由(`risk.ts` 已写过)——
 * 去重的是告警,而标记一旦被去掉,下一笔提现就会变成可自动放行的。
 * 告警那一半按提现去重(同一笔提现只叫一次)。
 *
 * **先判后写**(2026-09-18 T06):原因清单来自 `evaluateHolds` 的结论(判定已在内存里做完),
 * 这里只写;某一条写失败不打断其余的写入,失败收进返回的写入失败清单。
 */
export async function markPromoReview(args: {
  tenantId: string; userId: string; withdrawalId: string;
  reasons: ReadonlyArray<{ ruleId: string; ruleName: string; reason: string }>;
}): Promise<{ writeFailures: ReviewWriteFailure[] }> {
  const writeFailures: ReviewWriteFailure[] = [];
  if (args.reasons.length === 0) return { writeFailures };
  // 多条活动同时要求时,**每条各标一次** —— `reviewReasons` 数组会把它们都收下,
  // 而队列里那一列要能列出全部原因(只显示一条的话,运营会以为只有一个原因)。
  for (const r of args.reasons) {
    const f = await collectReviewWrite('promo_review', markWithdrawalForReview(args.withdrawalId, args.tenantId, 'promo_review', 'MEDIUM', {
      ruleId: r.ruleId, ruleName: r.ruleName, note: r.reason,
    }));
    if (f) writeFailures.push(f);
  }
  try {
    await raiseFlag({
      tenantId: args.tenantId, userId: args.userId, type: 'promo_review', severity: 'MEDIUM',
      detail: {
        withdrawalId: args.withdrawalId,
        rules: args.reasons.map((r) => ({ ruleId: r.ruleId, ruleName: r.ruleName })),
        note: args.reasons.map((r) => r.reason).join(';'),
      },
    });
  } catch (e) {
    writeFailures.push({ type: 'promo_review', stage: 'flag', reason: 'error', error: errText(e) });
  }
  return { writeFailures };
}

// Evaluate a settled bet. Non-blocking — call after the bet commits.
// Handling: NOTIFY operators (never freezes the player).
// 大额投注 / 高频投注是**行为型**:同一玩家同一类只有一个未结案件,反复命中只更新它
// (2026-09-19 批 2,`riskDedupeSpec.decideCaseWrite`)。不传去重窗 —— 传了也会被忽略,
// 而一个被忽略的参数会让下一个人以为这里的节流口径归调用点管。
// 勘误(2026-09-19):原写「去重窗 24 小时、只吞同级或更低级(D-311 ① / D-312)」,
// 那是 T01 的止血口径,已随案件累加退役;**大额中奖仍是**那个口径(事件型,见 `evaluateBigWin`)。
export async function evaluateBetRisk(args: {
  tenant: Tenant;
  userId: string;
  currency: string;
  betAmount: bigint;
}) {
  const rules = riskRules(args.tenant);

  if (rules.largeBet.enabled) {
    const usd = usdValue(args.betAmount, args.currency);
    if (usd >= rules.largeBet.thresholdUsd) {
      const severity: RiskSeverity = usd >= rules.largeBet.thresholdUsd * 5 ? 'HIGH' : 'MEDIUM';
      const created = await raiseFlag({
        tenantId: args.tenant.id, userId: args.userId, type: 'large_bet', severity,
        detail: { usd: Math.round(usd * 100) / 100, currency: args.currency, amount: args.betAmount.toString() },
      });
      if (created) await notifyOperators(args.tenant.id, args.userId, 'large_bet', severity, '请到风控页核实处理。').catch(() => {});
    }
  }

  if (rules.betVelocity.enabled) {
    // Velocity across BOTH self-built rounds and provider (seamless-wallet) bets.
    const oneMinAgo = new Date(Date.now() - 60_000);
    const [roundCount, provCount, lotGroups] = await Promise.all([
      // 三条都带租户作用域:结果值不会变(userId 全局唯一),但裸查询是隔离红线点名的形态,
      // 且少了索引前缀 —— 同一函数上方的另一条聚合本来就带着它,这里是漏的(2026-08-07)。
      prisma.gameRound.count({ where: { tenantId: args.tenant.id, userId: args.userId, createdAt: { gte: oneMinAgo } } }),
      prisma.providerTransaction.count({ where: { tenantId: args.tenant.id, userId: args.userId, type: 'BET', createdAt: { gte: oneMinAgo } } }),
      // 六合彩计入投注频次(行为口径),但按**投注动作**(distinct groupId)计,
      // 否则一次复式(如 49 号特码)生成多注单会让频次虚高误报(F2)。
      prisma.lotteryBet.groupBy({ by: ['groupId'], where: { tenantId: args.tenant.id, userId: args.userId, createdAt: { gte: oneMinAgo } } }),
    ]);
    const recent = roundCount + provCount + lotGroups.length;
    if (recent >= rules.betVelocity.perMin) {
      const created = await raiseFlag({
        tenantId: args.tenant.id, userId: args.userId, type: 'bet_velocity', severity: 'MEDIUM',
        detail: { betsLastMinute: recent, threshold: rules.betVelocity.perMin },
      });
      if (created) await notifyOperators(args.tenant.id, args.userId, 'bet_velocity', 'MEDIUM', '请到风控页核实处理。').catch(() => {});
    }
  }
}

// Evaluate a withdrawal request. Non-blocking.
// Handling: mark the withdrawal as REQUIRING REVIEW + notify operators.
// EX-5: a single game payout ≥ threshold → house-exposure / big-win alert (notify).
// Called after a settled win on self-built OR provider games. Best-effort.
export async function evaluateBigWin(args: { tenant: Tenant; userId: string; currency: string; payoutAmount: bigint; source: string }): Promise<void> {
  const v = bigWinVerdict(args.tenant, args);
  if (!v) return;
  const created = await raiseFlag({
    tenantId: args.tenant.id, userId: args.userId, type: 'big_win', severity: v.severity, detail: v.detail,
    dedupeWindowMs: SUSTAINED_PLAY_DEDUPE_MS, dedupeMode: 'sameOrLower',
  });
  if (created) await notifyBigWin(args.tenant.id, args.userId, v);
}

/** 一次大奖判定的结论:严重度、标记的 detail、通知运营的那句话。三样只在 `bigWinVerdict` 里算。 */
export interface BigWinVerdict {
  severity: RiskSeverity;
  detail: { payoutUsd: number; source: string; currency: string };
  note: string;
}

/**
 * **大奖阈值判定 —— 全仓唯一一份口径**(T06b 抽出,PRD 2026-09-17 §3.5 第 3 步)。
 * 自研 / 三方钱包经 `evaluateBigWin` 调它,六合彩结算后效果(`lotteryPostSettle.ts`)直接调它 ——
 * 两处共用,不许第二份阈值 / 严重度写法(`test/lotteryPostSettle.test.ts` 钉着)。
 * 无 IO:只读租户配置(`riskRules`)与静态汇率表(`usdValue`)。没过阈值 / 规则关着 / 派彩 ≤ 0 → null。
 */
export function bigWinVerdict(tenant: Tenant, a: { payoutAmount: bigint; currency: string; source: string }): BigWinVerdict | null {
  const rule = riskRules(tenant).bigWin;
  if (!rule.enabled || a.payoutAmount <= 0n) return null;
  const usd = usdValue(a.payoutAmount, a.currency);
  if (usd < rule.thresholdUsd) return null;
  const severity: RiskSeverity = usd >= rule.thresholdUsd * 5 ? 'HIGH' : 'MEDIUM';
  return {
    severity,
    detail: { payoutUsd: Math.round(usd), source: a.source, currency: a.currency },
    note: `单笔中奖 $${Math.round(usd)}(${a.source}),请留意庄家敞口。`,
  };
}

/**
 * 在调用方的事务里建一条大奖标记(T06b)。**不带去重窗口**:六合彩那条路径的幂等靠
 * `LotteryDrawEffect` 的 BIG_WIN 锚(与本条标记同一个事务),10 分钟窗口反而有害 ——
 * 玩家开奖后在别的游戏中个大奖,窗口会把本期的大奖标记吞掉。
 */
export async function raiseBigWinFlagInTx(tx: Prisma.TransactionClient, tenantId: string, userId: string, v: BigWinVerdict): Promise<void> {
  await raiseFlag({ tenantId, userId, type: 'big_win', severity: v.severity, detail: v.detail }, tx);
}

/** 大奖通知运营(best-effort,吞异常 —— 标记已经落库,通知只是信号)。事务提交之后再调。 */
export async function notifyBigWin(tenantId: string, userId: string, v: BigWinVerdict): Promise<void> {
  await notifyOperators(tenantId, userId, 'big_win', v.severity, v.note).catch(() => {});
}

/** 一条命中的提现风控规则(本笔判定结果只看它,不看标记写没写进去)。 */
export interface WithdrawalRiskHit { type: RiskFlagType; severity: RiskSeverity }

/** 判定段产出的待写项:命中 + 写告警与通知要用的材料。 */
// 2026-09-19 批 2:提现规则都是**行为型**,去重改由案件累加统一管 ——
// 这里不再带 `dedupeWindowMs`(原来无充值即提现 / 过账套现各 60 分钟)。
interface WithdrawalHitToWrite extends WithdrawalRiskHit {
  detail: Record<string, unknown>;
  notifyNote: string;
}

/**
 * 提现风控四条规则(大额 / 无充值即提现 / 过账套现 / 拆单)。
 *
 * **先判后写**(2026-09-18 T06,PRD `2026-09-18-withdrawal-risk-verdict` §3 第 3 条):
 * 第一段只读,四条规则**全部判完**得到命中清单;第二段逐条「待审标记 → 风控告警 → 通知运营」。
 * 某一条写失败**不打断**其余的写入,失败收进返回的 `writeFailures`。原来三处写标记在判定中途、
 * 各自 `.catch(() => {})` 吞掉 —— 写失败既不抛也不留痕,单子看起来和没命中一样,随后被自动放行;
 * 而只删掉 `.catch` 让它抛的话,第一处写失败会连带后面几条规则判都不判、告警也不落。
 * 判定段抛错(如退款回查失败)照旧**整体抛出**:提现接口接住后记为「判定出错」→ 转人工。
 * 放不放行由提现接口按 `hits` 合成的本笔判定结果决定,不读库里那格标记。
 */
export async function evaluateWithdrawalRisk(args: {
  tenant: Tenant;
  userId: string;
  currency: string;
  amount: bigint;
  withdrawalId?: string; // the pending WITHDRAWAL transaction to mark for review
}): Promise<{ hits: WithdrawalRiskHit[]; writeFailures: ReviewWriteFailure[] }> {
  const rules = riskRules(args.tenant);
  const hits: WithdrawalHitToWrite[] = [];

  // ── 第一段:只判不写 ──────────────────────────────────────────────────────
  if (rules.largeWithdrawal.enabled) {
    const usd = usdValue(args.amount, args.currency);
    if (usd >= rules.largeWithdrawal.thresholdUsd) {
      const severity: RiskSeverity = usd >= rules.largeWithdrawal.thresholdUsd * 4 ? 'HIGH' : 'MEDIUM';
      hits.push({
        type: 'large_withdrawal', severity,
        detail: { usd: Math.round(usd * 100) / 100, currency: args.currency, amount: args.amount.toString(), withdrawalId: args.withdrawalId ?? null },
        notifyNote: '该提现已标记为需人工审核,请在提现审核页核实后再放行。',
      });
    }
  }

  if (rules.rapidWithdrawal.enabled) {
    // Rapid withdrawal: a withdrawal with no credited deposit on record.
    // Deposits are tracked as DepositOrder(status=CREDITED) — NOT the cashier
    // Transaction table — so we must count DepositOrder here (matches referrals).
    const [depCount, wdCount] = await Promise.all([
      prisma.depositOrder.count({ where: { tenantId: args.tenant.id, userId: args.userId, status: 'CREDITED' } }),
      prisma.transaction.count({ where: { tenantId: args.tenant.id, userId: args.userId, type: 'WITHDRAWAL' } }),
    ]);
    if (depCount === 0 && wdCount >= 1) {
      hits.push({
        type: 'rapid_withdrawal', severity: 'HIGH',
        detail: { note: '无充值记录即发起提现', withdrawalId: args.withdrawalId ?? null },
        notifyNote: '该提现已标记为需人工审核,请在提现审核页核实后再放行。',
      });
    }
  }

  // PT-4: pass-through / cash-out — deposited in the window but wagered < ratio of it.
  // Classic money-laundering / bonus-cash-out shape (deposit → barely play → withdraw).
  if (rules.passThrough.enabled) {
    const now = new Date();
    const windowStart = new Date(now.getTime() - rules.passThrough.windowHours * 3_600_000);
    const dep = await prisma.depositOrder.aggregate({
      where: { tenantId: args.tenant.id, userId: args.userId, status: 'CREDITED', creditedAt: { gte: windowStart } },
      _sum: { creditedUsdCents: true },
    });
    const depositedCents = dep._sum.creditedUsdCents ?? 0n;
    if (depositedCents > 0n) {
      // 「已投注」= 窗口内下的注 − 其中又退回去的(PRD `2026-09-13-withdrawal-pass-through-refunds`,D-221)。
      // 下了又退回的注照算的话,「充值 → 下注 → 撤单 / 被退款 → 提现」能把投注额刷够、本金原路回来。
      // · 自研:只算 SETTLED(与出款条件、VIP 经验同形);非 SETTLED 另取一份,只进打标详情。
      // · 三方:窗口内 BET 减这些 BET 的退款 —— 按**原下注时间**归窗,与返水日结、VIP 活跃门槛同一个函数。
      //   退款回查失败**必须抛出**:提现接口接住后强制转人工;吞成「0 退款」等于放行。
      // · 六合彩:有效注(撤单 / 作废不算,待开奖与和局照算,D-158);被排除的那部分另取一份,只进打标详情。
      // · **下注侧五个聚合与退款回查共用同一个窗口 [windowStart, now)**(2026-09-18 风控整改 T01,盘点 #19)。
      //   不变量:同一笔下注,要么同时进下注合计与退款扣除,要么都不进。原来下注侧只卡下界、退款回查
      //   卡到 now —— 写库时钟比这里的 now 快几秒时,刚下又被全额退款的注算进了下注、退款却没扣,
      //   该转人工的套现单被放行。上界统一在下注侧加,退款回查(返水日结与 VIP 门槛共用)不动。
      const [selfSettled, selfVoided, providerBet, refunds, lotteryValid, lotteryExcluded] = await Promise.all([
        prisma.gameRound.aggregate({ where: { tenantId: args.tenant.id, userId: args.userId, currency: ACCOUNT_CURRENCY, createdAt: { gte: windowStart, lt: now }, status: 'SETTLED' }, _sum: { betAmount: true } }),
        prisma.gameRound.aggregate({ where: { tenantId: args.tenant.id, userId: args.userId, currency: ACCOUNT_CURRENCY, createdAt: { gte: windowStart, lt: now }, status: { not: 'SETTLED' } }, _sum: { betAmount: true } }),
        prisma.providerTransaction.aggregate({ where: { tenantId: args.tenant.id, userId: args.userId, type: 'BET', currency: ACCOUNT_CURRENCY, createdAt: { gte: windowStart, lt: now } }, _sum: { amount: true } }),
        refundsByOriginalBetDay(args.tenant.id, windowStart, now, args.userId),
        prisma.lotteryBet.aggregate({ where: { tenantId: args.tenant.id, userId: args.userId, currency: ACCOUNT_CURRENCY, createdAt: { gte: windowStart, lt: now }, ...validLotteryBetWhere() }, _sum: { amountCents: true } }),
        prisma.lotteryBet.aggregate({ where: { tenantId: args.tenant.id, userId: args.userId, currency: ACCOUNT_CURRENCY, createdAt: { gte: windowStart, lt: now }, status: { in: [...LOTTERY_BET_EXCLUDED] } }, _sum: { amountCents: true } }),
      ]);
      const refundCents = refunds.reduce((sum, r) => sum + r.refundCents, 0n);
      const { wageredCents, deductions } = passThroughWagered({
        selfSettledCents: selfSettled._sum.betAmount ?? 0n,
        selfVoidedCents: selfVoided._sum.betAmount ?? 0n,
        providerBetCents: providerBet._sum.amount ?? 0n,
        providerRefundCents: refundCents,
        lotteryValidCents: lotteryValid._sum.amountCents ?? 0n,
        lotteryExcludedCents: lotteryExcluded._sum.amountCents ?? 0n,
      });
      const needCents = (depositedCents * BigInt(rules.passThrough.minWagerRatioPct)) / 100n;
      if (wageredCents < needCents) {
        hits.push({
          type: 'pass_through', severity: 'HIGH',
          detail: { depositedCents: depositedCents.toString(), wageredCents: wageredCents.toString(), ...deductions, minWagerRatioPct: rules.passThrough.minWagerRatioPct, windowHours: rules.passThrough.windowHours, withdrawalId: args.withdrawalId ?? null },
          notifyNote: `疑似过账套现:近 ${rules.passThrough.windowHours} 小时充值 $${Math.round(Number(depositedCents) / 100)},投注不足充值的 ${rules.passThrough.minWagerRatioPct}%。该提现已标记需人工审核。`,
        });
      }
    }
  }

  // 拆单检测(2026-09-20,T52,PRD `2026-09-20-withdrawal-address-controls` §3.3):同一玩家窗口内(含本笔)
  // 未失败 / 未取消 / 未驳回的提现笔数 ≥ 阈值 → **转人工**(不拒绝玩家)。与上面三条同形「先判后写」:
  // 这里只读、只产出命中,标记 / 告警 / 案件累加 / 通知都在下面第二段统一写。
  // **口径全在纯层 `splitWithdrawalSpec`**(哪些状态算、窗口怎么划、含本笔、夹值上下限)—— 这里只把该玩家的提现行读出来交给它。
  // 硬挡的判定只有 `assertWithdrawalLimits` 一处,拆单**不进那里**:提现不被拒绝,只进人工队列。
  if (rules.splitWithdrawal.enabled) {
    const now = new Date();
    // 只读窗口下界之后的行(下界与判定共用 `splitWindowStart`);行数上限 = 阈值上限,判定只看够不够。
    const rows = await prisma.transaction.findMany({
      where: {
        tenantId: args.tenant.id, userId: args.userId, type: 'WITHDRAWAL',
        createdAt: { gte: splitWindowStart(now, rules.splitWithdrawal.windowHours) },
      },
      select: { id: true, status: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
      take: 1000,
    });
    const v = judgeSplitWithdrawal({ rule: rules.splitWithdrawal, rows, now, currentId: args.withdrawalId ?? null });
    if (v.hit) {
      hits.push({
        type: 'split_withdrawal', severity: 'MEDIUM',
        detail: { count: v.count, minCount: v.minCount, windowHours: v.windowHours, withdrawalId: args.withdrawalId ?? null },
        notifyNote: `疑似拆单提现:近 ${v.windowHours} 小时内已提现 ${v.count} 笔(阈值 ${v.minCount} 笔)。该提现已标记需人工审核。`,
      });
    }
  }

  // ── 第二段:逐条写(待审标记 → 风控告警 → 通知运营)──────────────────────────
  // 标记**无条件**写、不受告警去重影响:去重的是告警,标记一旦被去重吞掉,这笔就像没命中一样。
  // 写失败不打断其余的写入;通知失败不算写入失败(通知是信号,不是闸)。
  const writeFailures: ReviewWriteFailure[] = [];
  for (const h of hits) {
    if (args.withdrawalId) {
      const f = await collectReviewWrite(h.type, markWithdrawalForReview(args.withdrawalId, args.tenant.id, h.type, h.severity));
      if (f) writeFailures.push(f);
    }
    try {
      const created = await raiseFlag({
        tenantId: args.tenant.id, userId: args.userId, type: h.type, severity: h.severity,
        detail: h.detail,
      });
      if (created) await notifyOperators(args.tenant.id, args.userId, h.type, h.severity, h.notifyNote).catch(() => {});
    } catch (e) {
      writeFailures.push({ type: h.type, stage: 'flag', reason: 'error', error: errText(e) });
    }
  }
  return { hits: hits.map((h) => ({ type: h.type, severity: h.severity })), writeFailures };
}

/** 穿透检查的打标详情里,各来源**实际被扣掉**的金额(分,字符串 —— 与 depositedCents 同形)。 */
export interface PassThroughDeductions {
  selfVoidedCents: string;
  providerRefundedCents: string;
  lotteryCanceledOrVoidedCents: string;
}

/**
 * 穿透检查的「已投注」合成(纯函数;`test/withdrawalPassThrough.test.ts` 钉行为与三个来源的接线)。
 * 自研与六合彩的「被排除」那部分**不进合计**,只进明细;三方按净额算,下注减退款**不低于 0** ——
 * 退款回查不按币种过滤而下注聚合按币种(PRD §10 接受),扣成负数会把别的来源的投注吃掉。
 */
export function passThroughWagered(p: {
  selfSettledCents: bigint; selfVoidedCents: bigint;
  providerBetCents: bigint; providerRefundCents: bigint;
  lotteryValidCents: bigint; lotteryExcludedCents: bigint;
}): { wageredCents: bigint; deductions: PassThroughDeductions } {
  const providerNetCents = p.providerBetCents > p.providerRefundCents ? p.providerBetCents - p.providerRefundCents : 0n;
  return {
    wageredCents: p.selfSettledCents + providerNetCents + p.lotteryValidCents,
    deductions: {
      selfVoidedCents: p.selfVoidedCents.toString(),
      providerRefundedCents: (p.providerBetCents - providerNetCents).toString(),
      lotteryCanceledOrVoidedCents: p.lotteryExcludedCents.toString(),
    },
  };
}

// ---- 充值侧风控 -----------------------------------------------------------
// Handling: NOTIFY operators (investigation-oriented; the risk profile also picks
// up chargebacks/velocity to raise the user's score). Loads the tenant itself so
// deposit call-sites (which have only tenantId) stay lean.

// Called after a deposit is CREDITED. Best-effort.
export async function evaluateDepositRisk(args: { tenantId: string; userId: string; amountCents: bigint; currency: string }): Promise<void> {
  const tenant = await tenantById(args.tenantId);
  if (!tenant) return;
  const rules = riskRules(tenant);

  if (rules.largeDeposit.enabled) {
    const usd = usdValue(args.amountCents, args.currency);
    if (usd >= rules.largeDeposit.thresholdUsd) {
      const severity: RiskSeverity = usd >= rules.largeDeposit.thresholdUsd * 5 ? 'HIGH' : 'MEDIUM';
      const created = await raiseFlag({
        tenantId: args.tenantId, userId: args.userId, type: 'large_deposit', severity,
        detail: { usd: Math.round(usd * 100) / 100, currency: args.currency, amount: args.amountCents.toString() },
      });
      if (created) await notifyOperators(args.tenantId, args.userId, 'large_deposit', severity, '请到风控页核实处理。').catch(() => {});
    }
  }

  if (rules.depositVelocity.enabled) {
    // Structuring: many credited deposits in one day (e.g. splitting to stay under limits).
    //
    // 「一天」按**租户时区**切(ADR-42 批六,2026-08-12)。原来用 `setHours(0,0,0,0)`,
    // 那是**服务器进程时区**的一天 —— UTC-5 的租户下,这道闸的计数窗口与运营看到的
    // 站点日错开半天:玩家在站点日的前半天拆 8 笔不触发,后半天又从头数起。
    // 风控闸的判定期必须与运营看到的一天是同一天,否则告警与流水对不上而两边都不报错。
    const dayStart = tzDayStartUtc(new Date(), await reportTzOf(args.tenantId));
    const count = await prisma.depositOrder.count({
      where: { tenantId: args.tenantId, userId: args.userId, status: 'CREDITED', createdAt: { gte: dayStart } },
    });
    if (count >= rules.depositVelocity.perDay) {
      const created = await raiseFlag({
        tenantId: args.tenantId, userId: args.userId, type: 'deposit_velocity', severity: 'MEDIUM',
        detail: { depositsToday: count, threshold: rules.depositVelocity.perDay },
      });
      if (created) await notifyOperators(args.tenantId, args.userId, 'deposit_velocity', 'MEDIUM', '疑似拆分充值,请到风控页核实。').catch(() => {});
    }
  }
}

// Called after a deposit is REVERSED (refund / chargeback). Best-effort.
export async function evaluateChargebackRisk(args: { tenantId: string; userId: string }): Promise<void> {
  const tenant = await tenantById(args.tenantId);
  if (!tenant) return;
  const rules = riskRules(tenant);
  if (!rules.chargeback.enabled) return;
  const count = await prisma.depositOrder.count({ where: { tenantId: args.tenantId, userId: args.userId, status: 'REVERSED' } });
  if (count >= rules.chargeback.maxCount) {
    const created = await raiseFlag({
      tenantId: args.tenantId, userId: args.userId, type: 'chargeback', severity: 'HIGH',
      detail: { chargebacks: count },
      dedupeWindowMs: 3_600_000,
    });
    if (created) await notifyOperators(args.tenantId, args.userId, 'chargeback', 'HIGH', `该用户已有 ${count} 笔充值退单/冲正,疑似欺诈,请核实处理。`).catch(() => {});
  }
}

// ---- 多账户/同设备关联检测 ------------------------------------------------
// Signals available today: session `ip` + `userAgent`. We link accounts in the
// SAME tenant that share an IP (and, when matchUa, the same UA) within a window.
// Coarse & spoofable (VPN/NAT) — so handling is FLAG + notify for human review,
// never auto-ban.

function shareKey(ip: string | null, ua: string | null, matchUa: boolean): string {
  return `${ip ?? ''}|${matchUa ? (ua ?? '') : ''}`;
}

// Accounts (userIds, incl. self) in this tenant linked to the user by EITHER a
// shared recent IP[+UA] OR a shared on-chain withdrawal address (RM-2). Shared
// withdrawal address is a much stronger collusion/multi-account signal than IP/UA
// (which VPN/NAT spoof), and we already record every payout's toAddress.
// **按需选边**(批 1,2026-09-18):营销的「按身份限次」只认运营勾上的那几条
// (默认只有提现地址),而风控告警一直是三条一起看。所以这里收一个 `signals` 参数,
// **缺省 = 两条都查**,与批 1 之前逐字节同行为 —— 风控那条调用点一个字没动。
//
// ⚠️ 推广关系(信号 3)**不参与营销的按身份限次**:它只是给已经关联上的那批账户
// 多带一个决定性事实,不扩大账户集合(见下方它自己的注释)。营销那边若把
// 「A 推荐了 B」当成同一个人,每个真实推广人的下线都会被判成他自己 —— 领不到任何活动。
//
// `now`:时间窗的「此刻」。对冲检测一次要查很多人,传同一个值,A 看 B 与 B 看 A 才用同一个窗口
// (关联对称的前提之一,见 `lotteryHedge.findLinkedHedgePairs`);其余调用点不传,行为不变。
// (2026-09-19 汇流合并:六合彩结算吞吐 T07 加 `now` 与营销批 1 加 `signals` 撞在同一签名,两个都保留、都有缺省值。)
interface LinkSignals { ipDevice: boolean; withdrawAddress: boolean }
const ALL_LINK_SIGNALS: LinkSignals = { ipDevice: true, withdrawAddress: true };

async function linkedAccounts(tenantId: string, userId: string, cfg: RiskRules['multiAccount'], signals: LinkSignals = ALL_LINK_SIGNALS, now: Date = new Date()): Promise<{ accounts: string[]; ip: string | null; sharedAddress: boolean; selfReferral: boolean }> {
  const since = new Date(now.getTime() - cfg.windowDays * 86_400_000);
  const accounts = new Set<string>([userId]);

  // Signal 1: shared session IP[+UA] within the window.
  const mine = signals.ipDevice ? await prisma.session.findMany({
    where: { userId, lastSeenAt: { gte: since }, ip: { not: null } },
    select: { ip: true, userAgent: true },
  }) : [];
  const ips = [...new Set(mine.map((s) => s.ip).filter((x): x is string => !!x))];
  if (ips.length > 0) {
    const myKeys = new Set(mine.map((s) => shareKey(s.ip, s.userAgent, cfg.matchUa)));
    const cand = await prisma.session.findMany({
      where: { ip: { in: ips }, lastSeenAt: { gte: since }, user: { tenantId } },
      select: { userId: true, ip: true, userAgent: true },
    });
    for (const s of cand) {
      if (myKeys.has(shareKey(s.ip, s.userAgent, cfg.matchUa))) accounts.add(s.userId);
    }
  }

  // Signal 2: shared on-chain withdrawal address (any time — collusion doesn't expire).
  let sharedAddress = false;
  const myAddrs = signals.withdrawAddress ? await prisma.transaction.findMany({
    where: { tenantId, userId, type: 'WITHDRAWAL', toAddress: { not: null } },
    select: { toAddress: true }, distinct: ['toAddress'],
  }) : [];
  const addrs = myAddrs.map((t) => t.toAddress).filter((x): x is string => !!x);
  if (addrs.length > 0) {
    const peers = await prisma.transaction.findMany({
      where: { tenantId, type: 'WITHDRAWAL', toAddress: { in: addrs }, userId: { not: userId } },
      select: { userId: true },
    });
    for (const p of peers) { accounts.add(p.userId); sharedAddress = true; }
  }

  // Signal 3: 推广关系(2026-08-07 补)。**刻意不扩大账户集合** ——
  // 「A 推荐了 B」是完全正常的事,把它当成一条关联边的话,每个真实推广人都会
  // 被他自己的下线撑过 minAccounts,风控页会被合法推广人塞满、而且**永远清不掉**。
  // 一页里只要有一批永远亮着的行,整页就没人看了,真信号被埋在里面
  // (与定时任务「正常的不许黄」是同一条判据)。
  //
  // 所以只在**已经因同 IP / 同提现地址被判定关联**的这批账户里,再问一句:
  // 他们之间有没有推广关系?有 = 自己推自己,推广人正在从自己的亏损里抽佣。
  // 这不新增任何一条告警,只让已经该看的那条告警多带一个决定性事实。
  let selfReferral = false;
  if (accounts.size > 1) {
    const ids = [...accounts];
    const edge = await prisma.user.count({
      where: { tenantId, id: { in: ids }, referredById: { in: ids } },
    });
    selfReferral = edge > 0;
  }

  return { accounts: [...accounts], ip: ips[0] ?? null, sharedAddress, selfReferral };
}

/**
 * 「这个玩家名下有哪些关联账号」——**营销按身份限次的唯一取数入口**(批 1,PRD §3.3D)。
 *
 * 返回值含**自己**(与 `linkedAccounts` 一致):调用方拿它直接当「要数谁的笔数」的集合。
 *
 * ── 两条必须写下来的口径 ────────────────────────────────────────────────────
 * ① **不读 `multiAccount.enabled`。** 那个开关管的是「要不要给运营发多账户告警」;
 *    按身份限次是**活动配置显式要求**的资金闸。跟着它走的形态是:运营关掉一个告警开关,
 *    全站所有「按身份限次」的活动**静默退化成按账号** —— fail-open 的资金闸,零报错。
 *    参数(`windowDays` / `matchUa`)照读,那是判定的口径本身。
 * ② **关联是对称的**,这一点承重:执行器靠「把集合里每个 id 的锁都取上」防并发超发,
 *    而那只在「A 的集合含 B ⇒ B 的集合含 A」时成立。两条边都对称 ——
 *    同址是双方都有那个地址;同 IP 是双方的 `shareKey` 相等。**加第三条边时要先验这一点。**
 */
export async function linkedAccountIdsFor(
  tenant: Tenant,
  userId: string,
  signals: { ipDevice: boolean; withdrawAddress: boolean },
): Promise<{ ids: string[]; sharedAddress: boolean; sharedIp: boolean }> {
  if (!signals.ipDevice && !signals.withdrawAddress) return { ids: [userId], sharedAddress: false, sharedIp: false };
  const cfg = riskRules(tenant).multiAccount; // 见 ① —— 只取参数,不看 enabled
  const r = await linkedAccounts(tenant.id, userId, cfg, signals);
  return { ids: r.accounts, sharedAddress: r.sharedAddress, sharedIp: r.ip != null && r.accounts.length > 1 };
}

async function usernamesOf(tenantId: string, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await prisma.user.findMany({ where: { tenantId, id: { in: ids } }, select: { username: true } });
  return rows.map((r) => r.username);
}

// Event-driven: called at high-value moments (register / withdraw). Best-effort.
// 返回命中与否(2026-09-18 T06):提现接口把它作为「多账号检测」那一道报到 —— 命中只落标记、算通过;
// **抛错**算转人工(本函数不吞判定段的错,吞了就退回「判不了也放行」)。
export async function evaluateMultiAccount(args: { tenant: Tenant; userId: string }): Promise<{ hit: boolean }> {
  const cfg = riskRules(args.tenant).multiAccount;
  if (!cfg.enabled) return { hit: false };
  const { accounts, ip, sharedAddress, selfReferral } = await linkedAccounts(args.tenant.id, args.userId, cfg);
  if (accounts.length < cfg.minAccounts) return { hit: false };

  // A shared withdrawal address is a strong signal, so escalate severity when present.
  // 自推自(关联账户之间存在推广关系)与同提现地址同级:两者都说明这不是「碰巧同网」,
  // 而是同一个人在两头拿钱 —— 一头输,另一头按输的钱抽佣。
  const severity: RiskSeverity = accounts.length >= 5 || sharedAddress || selfReferral ? 'HIGH' : 'MEDIUM';
  const names = await usernamesOf(args.tenant.id, accounts);
  const via = [ip ? (cfg.matchUa ? '同设备+IP' : '同IP') : null, sharedAddress ? '同提现地址' : null,
    selfReferral ? '互为推广关系' : null].filter(Boolean).join(' / ') || '关联';
  const created = await raiseFlag({
    tenantId: args.tenant.id, userId: args.userId, type: 'multi_account', severity,
    detail: { count: accounts.length, accounts: names, ip, matchUa: cfg.matchUa, sharedWithdrawalAddress: sharedAddress,
      // 这批关联账户之间存在推广关系 = 自己推自己,正在从自己的亏损里抽佣。
      selfReferral },
  });
  if (created) {
    await notifyOperators(args.tenant.id, args.userId, 'multi_account', severity,
      `疑似关联 ${accounts.length} 个账户(${via}),请到风控页核实处理。`).catch(() => {});
  }
  return { hit: true };
}

/**
 * 六合彩「两个号押对立面刷返佣」的检测(2026-08-07 补)。
 *
 * 处置口径 = **只做风控信号,不动钱**(用户拍板)——
 * 与「租户违规只告警、处罚人工执行」同一条立场。硬拦的风险是误判:
 * 两个真实玩家碰巧押了对立面并不违法,直接扣佣金会引发申诉而我方举证困难。
 *
 * **按人查关联,每人只查一次**(2026-09-18 战役「六合彩结算吞吐」T07 · D-294)。
 * 原来是「先两两配出候选对,再逐对查关联」—— 理由是「候选对通常只有个位数」,而修前基线实测
 * 5 万注均匀组配出约 10 万对、这一段约 20 万次查询,占整期结算的 43%;两面各两万人时候选对能上亿,
 * 先撑爆的是内存。关联集合只取决于一个人,所以改成:对一面的每个玩家查一次他的关联集合,
 * 再到对立面里只看这些人(`lotteryHedge.findLinkedHedgePairs`)。查询随「玩家数」涨,不随「对数」涨;
 * 告警集合与旧写法逐一相同(`test/lotteryHedgeEquivalence.test.ts` 多种子比对)。
 *
 * 判定口径在 `lotteryHedge.ts` 的纯函数里,守卫喂真数据跑(纪律 ②ˣ)。
 *
 * 返回值:`pairs` = 已关联且量级相当的对数(改前是「全部候选对」,T07 起不再枚举候选对;
 * 没有消费方读它)· `lookups` = 这次查了几个人的关联 · `flagged` = 新建的标记条数。
 */
export async function evaluateLotteryHedge(args: { tenant: Tenant; drawId: string }): Promise<{ pairs: number; lookups: number; flagged: number }> {
  const cfg = riskRules(args.tenant).multiAccount;
  // 复用多账户那道开关:关掉多账户检测的租户,本条也不该突然冒出来。
  if (!cfg.enabled) return { pairs: 0, lookups: 0, flagged: 0 };

  const bets = await prisma.lotteryBet.findMany({
    where: { tenantId: args.tenant.id, drawId: args.drawId, play: { in: [...HEDGE_PLAYS] } },
    select: { userId: true, play: true, option: true, amountCents: true },
  });
  // 只有**已经因同 IP / 同提现地址判定关联**的两个号才算信号。
  // 不关联的两个人押对立面是正常对赌,报了就是永久噪声。
  // 一次检测只取一个「此刻」:每个人的时间窗都按它算,A 看 B 与 B 看 A 才是同一个窗口(关联对称的前提)。
  const now = new Date();
  const { pairs, lookups } = await findLinkedHedgePairs(bets, async (userId) => {
    const r = await linkedAccounts(args.tenant.id, userId, cfg, ALL_LINK_SIGNALS, now);
    return { accounts: new Set(r.accounts), sharedAddress: r.sharedAddress };
  });
  if (pairs.length === 0) return { pairs: 0, lookups, flagged: 0 };

  // 用户名一次取齐(带租户作用域),不逐对查。名字的先后按 A、B(与 `sides` / `amounts` 逐位对应),
  // 由 `buildHedgeAlert` 拼 —— 详情与通知文案出自同一个 `[A, B]`(2026-09-18 T09 · D-303;改前按用户 id 升序)。
  const nameRows = await prisma.user.findMany({
    where: { tenantId: args.tenant.id, id: { in: [...new Set(pairs.flatMap((p) => [p.userA, p.userB]))] } },
    select: { id: true, username: true },
  });
  const nameOf = new Map(nameRows.map((r) => [r.id, r.username] as const));

  let flagged = 0;
  for (const p of pairs) {
    const alert = buildHedgeAlert(args.drawId, p, nameOf);
    for (const uid of [p.userA, p.userB]) {
      const created = await raiseFlag({
        tenantId: args.tenant.id, userId: uid, type: 'hedge_betting', severity: 'HIGH',
        detail: alert.detail,
      });
      if (created) flagged++;
    }
    if (flagged > 0) {
      await notifyOperators(args.tenant.id, p.userA, 'hedge_betting', 'HIGH', alert.message).catch(() => {});
    }
  }
  return { pairs: pairs.length, lookups, flagged };
}

// Number of accounts (incl. self) linked to this user by shared IP[+UA]. For the
// risk profile; returns 1 when detection is disabled or no session data.
export async function linkedAccountCount(tenant: Tenant, userId: string): Promise<number> {
  const cfg = riskRules(tenant).multiAccount;
  if (!cfg.enabled) return 1;
  const { accounts } = await linkedAccounts(tenant.id, userId, cfg);
  return accounts.length;
}

export interface MultiAccountCluster { ip: string; count: number; usernames: string[] }

// Manual sweep (operator-initiated): group the tenant's recent sessions by IP[+UA],
// raise a multi_account flag per member of each qualifying cluster (deduped), and
// return the clusters for display. No operator notification (they ran it).
export async function scanMultiAccount(tenant: Tenant): Promise<{ clusters: MultiAccountCluster[]; flagged: number }> {
  const cfg = riskRules(tenant).multiAccount;
  if (!cfg.enabled) return { clusters: [], flagged: 0 };
  const since = new Date(Date.now() - cfg.windowDays * 86_400_000);
  const rows = await prisma.session.findMany({
    where: { lastSeenAt: { gte: since }, ip: { not: null }, user: { tenantId: tenant.id } },
    select: { userId: true, ip: true, userAgent: true },
  });

  const byKey = new Map<string, { ip: string; users: Set<string> }>();
  for (const s of rows) {
    if (!s.ip) continue;
    const k = shareKey(s.ip, s.userAgent, cfg.matchUa);
    const bucket = byKey.get(k) ?? { ip: s.ip, users: new Set<string>() };
    bucket.users.add(s.userId);
    byKey.set(k, bucket);
  }

  const clusters: MultiAccountCluster[] = [];
  let flagged = 0;
  for (const { ip, users } of byKey.values()) {
    if (users.size < cfg.minAccounts) continue;
    const ids = [...users];
    const names = await usernamesOf(tenant.id, ids);
    clusters.push({ ip, count: ids.length, usernames: names });
    const severity: RiskSeverity = ids.length >= 5 ? 'HIGH' : 'MEDIUM';
    for (const uid of ids) {
      const created = await raiseFlag({
        tenantId: tenant.id, userId: uid, type: 'multi_account', severity,
        detail: { count: ids.length, accounts: names, ip, matchUa: cfg.matchUa },
      });
      if (created) flagged++;
    }
  }
  clusters.sort((a, b) => b.count - a.count);
  return { clusters, flagged };
}

// ---- OPS-6: scheduled risk sweep + operator digest ------------------------
// Turns detection from reactive (per-event) to proactive: on a ~daily cadence,
// re-run the multi-account scan for every active tenant and push a digest of open
// flags + withdrawals awaiting review to that tenant's operators. Alert-only.

// Build + send one tenant a digest of what needs attention. Returns true if sent.
// **发送失败抛出,不吞**(T07,盘点 #15):原来 `.catch(() => {})` 之后照样 `return true`,
// 发不出去的摘要被数成「已发」—— 运营没收到提醒,而任务那一行是绿的。由调用方计入逐项失败。
async function sendRiskDigest(tenant: Tenant): Promise<boolean> {
  const [byType, pendingReview] = await Promise.all([
    prisma.riskFlag.groupBy({ by: ['type'], where: { tenantId: tenant.id, status: 'OPEN' }, _count: { _all: true } }),
    prisma.transaction.count({ where: { tenantId: tenant.id, type: 'WITHDRAWAL', status: 'PENDING', metadata: { path: ['riskReview'], equals: true } } }),
  ]);
  const totalOpen = byType.reduce((s, r) => s + r._count._all, 0);
  if (totalOpen === 0 && pendingReview === 0) return false; // nothing actionable
  const top = byType
    .sort((a, b) => b._count._all - a._count._all)
    .slice(0, 5)
    .map((r) => `${riskTypeLabel(r.type)} ${r._count._all}`)
    .join('、');
  await sendToTenantOperators({
    tenantId: tenant.id,
    senderLabel: '风控系统',
    title: '风控每日摘要',
    body: `待处理风控告警 ${totalOpen} 条${top ? `(${top})` : ''};待人工审核提现 ${pendingReview} 笔。请到风控页 / 提现审核页处理。`,
  });
  return true;
}

// Run one full sweep across all active tenants (scan + digest). Idempotent-ish
// (scanMultiAccount dedups its own flags; digests are throttled by the caller).
// `onlyTenantIds`:只扫这几个租户(E2E 用 —— 共享测试库上不许给别人的运营发摘要,纪律「共享夹具」(c));
// 定时任务不传 = 全部 ACTIVE 租户,行为不变。
export async function runRiskSweeps(opts: { onlyTenantIds?: string[] } = {}): Promise<{ tenants: number; flagged: number; digests: number } & SweepFailures> {
  const tenants = await prisma.tenant.findMany({ where: { status: 'ACTIVE', ...(opts.onlyTenantIds ? { id: { in: opts.onlyTenantIds } } : {}) } });
  let flagged = 0, digests = 0;
  // 失败的形态是「那个租户当轮零告警」—— 与「本来就没有可疑行为」在页面上完全同形。
  const fail = failureNoter();
  for (const t of tenants) {
    try {
      const scan = await scanMultiAccount(t);
      flagged += scan.flagged;
    } catch (e) { fail.note(e); continue; }
    // 摘要单独一层:扫描成功、摘要没发出去 = 告警已落库但运营没收到提醒,记逐项失败
    // (`cronDegraded` 的 'risk-sweep' 判据读它)。只有真发出去的才计入 digests。
    try {
      if (await sendRiskDigest(t)) digests++;
    } catch (e) { fail.noteItem(e); }
  }
  return { tenants: tenants.length, flagged, digests, ...failureSummary(fail) };
}
