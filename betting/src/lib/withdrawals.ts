import 'server-only';
// **出款一律只认一个币,而「哪个币」读单据上钉住的那个**(2026-09-01 F7 + 2026-09-02 第二轮 #1)。
// 用户当天的口径是「充值多币种,提现只 USDT」——所以出款侧仍然只认一个币。
// ⚠️ 不许改成遍历 `tokens`:那会让「玩家提 USDT」被系统用别的币的合约发出去。
import { randomUUID } from 'node:crypto';
import { DomainError } from './domainError';
import { Prisma, type Tenant, type DepositNetwork, type Transaction } from '@prisma/client';
import { prisma } from './prisma';
import { getOrCreateAccount, postJournal, InsufficientFundsError } from './ledger';
import { toMinorUnits, fromMinorUnits, DEPOSIT_CURRENCIES, ACCOUNT_CURRENCY } from './money';
import { writeAudit } from './audit';
import { ALL_NETWORKS, isNetworkAllowed, networkConfig, familyOf, type AddressFamily } from './networks';
import { isAddressAcknowledged, recordFirstWithdrawalAddress } from './withdrawalAddresses';
import { findBlockedAddress, auditBlockedWithdrawalAttempt } from './blockedWithdrawalAddresses';
import { BLOCKED_ADDRESS_PLAYER_MESSAGE } from './blockedAddressSpec';
import {
  addressCooldownVerdict, addressOpenAt, addressCooldownMessage, ADDRESS_RECORD_FAILED_MESSAGE,
} from './withdrawalCooldownSpec';
import { sendToTenantUsers } from './notifications';
import { tenantById, tenantTzOffsetMin } from './tenant';
import { isValidTxHash, TX_HASH_SHAPE, formatBaseUnits, type TxHashFamily } from './fundsMath';
import { evaluateHolds } from './promoWithdrawalHolds';
import { tzDayStartUtc } from './reportWindow';
import { cooldownVerdict, cooldownMessageWithHours } from './passwordResetSpec';
import { findExistingPayoutTx } from './payoutProbe';
import { readPayoutTx, addrKey, treasuryKeys } from './payoutChainCheck';
import {
  decideProbe, candidateHashes, txKey, transferOwnership, matchPayoutTransfers, explainPayoutMismatch, mismatchWhat, proofProblems, DISPUTE_MSG, unknownNextStep,
  type ProbeOutcome, type ManualPayoutProof,
} from './payoutDisputeSpec';
import { releaseOutcome, sanitizeReleaseReason } from './payoutRetrySpec';
// 金额口径全部在这一份无 IO 的纯模块里(2026-08-10):它们决定玩家拿到多少钱,
// 而本文件顶上的 `server-only` 会让单测 import 时整个中止 —— 留在这里就等于测不到。
import { computeWithdrawalFee, payoutBaseUnits, perTxLimitVerdict, dailyLimitVerdict } from './fundsMath';
import { isFamilyVerified, tenantPayoutSecret, tenantRpcUrl } from './custody';
import { WITHDRAWAL_DEFAULTS, parseWithdrawalConfig, type WithdrawalConfig } from './withdrawalConfigSpec';
import { AnalyticsEvents } from './analyticsEvents';
import { fundsHoldOf, FUNDS_HOLD_PLAYER_MESSAGE } from './fundsHold';
import { riskFlagType } from './riskTypeLabels';
import type { WithdrawalRiskVerdict } from './withdrawalRiskVerdict';
import { isDemoAccount, DEMO_ACCOUNT_WITHDRAW_MESSAGE } from './demoModeConfig';

export class WithdrawalError extends DomainError {}

/**
 * 退回被拒,因为链上有一笔**可能就是这单付款**的候选转账(PRD payout-disputed §3.4 第 ③ 道 / §3.6)。
 * 单独一个类是为了把候选哈希带给页面 —— 页面据此直接打开「核实已打款」并预填。
 */
export class PayoutCandidateError extends WithdrawalError {
  readonly candidateTxHash: string;
  constructor(message: string, candidateTxHash: string) {
    super(message);
    this.candidateTxHash = candidateTxHash;
  }
}

// 提现结局埋点(2026-08-02 小补)。此前只埋了「提交提现申请」,后续四种结局一条都没有 ——
// 做充提转化分析时缺的正是分子。
//
// **四个收口点各调一次,且一律在事务外**(用 base `prisma`,不用 tx client):
// 埋点写失败绝不能把一笔真钱操作带崩,也绝不能因为事务回滚而留下一条"结局已发生"的假事实。
// 这与 reward.budget.blocked 的旁路写入是相反的取舍:那条要**熬过**回滚,这条要**跟随**提交。
//
// 为什么不做成"改状态的地方自动发":那需要把 emit 塞进 updateMany 的原子认领旁边,
// 而那几行是资金路径的并发闸 —— 为一条 telemetry 事件去动它,风险远大于收益。
// 代价是四个调用点会漂,所以 `test/withdrawTracking.test.ts` 钉住「每个终态翻转都有 emit」。
function emitWithdrawResolved(p: {
  tenantId: string; userId: string;
  outcome: 'APPROVED' | 'REJECTED' | 'PAID' | 'FAILED';
  usdCents: bigint; network: string | null;
}): void {
  AnalyticsEvents.withdrawResolved(prisma, p).catch(() => {});
}

// ---- Tenant-configurable withdrawal limits & fee -------------------------
// Stored in tenant.config.withdrawal. All amounts in USD dollars; 0 = no limit.
//
// **形状与默认值住在 `withdrawalConfigSpec.ts`(纯层),不在这里** —— 后台「提现规则」
// 表单是客户端组件,引不动带 `server-only` 的本文件,于是它曾经自己抄了一份默认值,
// 两份就漂了(2026-08-31 盘点 #1,原委见那个文件的头注释)。这里只留**解析**。
// 原样再导出是为了不动那些既有的 `from '@/lib/withdrawals'` 引用点。
export type { WithdrawalConfig };
export { WITHDRAWAL_DEFAULTS };

export function withdrawalConfig(tenant?: Tenant | null): WithdrawalConfig {
  // 解析本体在纯层 `withdrawalConfigSpec.parseWithdrawalConfig`(2026-09-19 T13a 搬):放松判定读同一段。
  return parseWithdrawalConfig(tenant?.config);
}

/** 本租户是否走人工打款(M1)。三个消费方共用这一个判定,别各写各的 `=== 'MANUAL'`。 */
export function isManualPayout(tenant?: Tenant | null): boolean {
  return withdrawalConfig(tenant).payoutMode === 'MANUAL';
}

// Networks a player can actually withdraw to on-chain: tenant-enabled ∩ allowed by
// env (testnet blocked in prod) ∩ token contract configured, per family:
//   EVM  → always (M1 manual / M2 EVM signer).
//   TRON → only when the Tron family passed the custody handshake AND *someone can
//          actually sign this payout*. That question has two answers, not one:
//            M2(AUTO)   → a Tron signer daemon, so a payout secret must be set;
//            M1(MANUAL) → a human with the treasury wallet, so no secret is needed.
//          Before payoutMode existed this only checked the secret, which quietly
//          hid Tron from every manual-payout tenant — EVM was open to them (the
//          line above says so) while Tron was not, for no reason a player could see.
export function availablePayoutNetworks(tenant: Tenant | null): DepositNetwork[] {
  const enabled = withdrawalConfig(tenant).payoutNetworks;
  const tronReady = !!tenant && isFamilyVerified(tenant, 'TRON')
    && (isManualPayout(tenant) || !!tenantPayoutSecret(tenant));
  return enabled.filter((n): n is DepositNetwork => {
    if (!ALL_NETWORKS.includes(n as DepositNetwork)) return false;
    const c = networkConfig(n as DepositNetwork);
    if (!isNetworkAllowed(n as DepositNetwork) || !c.payoutToken) return false;
    if (c.family === 'EVM') return true;
    if (c.family === 'TRON') return tronReady;
    return false;
  });
}


// Enforce min/max/daily limits before a withdrawal is created. Throws WithdrawalError.
// Pass `client` (a tx) to run the daily aggregate INSIDE the withdrawal transaction —
// the authoritative, TOCTOU-safe check (see requestWithdrawal). Without it, this is a
// best-effort pre-check for early UX failure.
//
// ── `family` / `address` 为什么是**必填**(2026-09-20 T53)──────────────────
// 新收款地址冷静期在这里判,判它要知道这笔提到哪个地址。写成可选的话,
// **缺参 = 静默跳过冷静期** —— 与本函数已有的 `if (args.tenant)` 缺省跳过同形的
// 第二份 fail-open,而那一份的代价是「五道闸一起失效且提现正常成功」。
// 必填让漏传**编译不过**,不靠记性(`test/withdrawalAddressCooldown.test.ts` 用
// 一条 `@ts-expect-error` 钉着:改回可选的话那条指令会变成「多余」而 typecheck 红)。
//
// 值**可以是 null**,但那是一个要写出来的决定:没有链上收款地址的单子(旧法币单、
// 只验别的闸的 E2E 夹具)传 `null`,冷静期那一段整段不判 —— 没有地址就没有东西可判。
export async function assertWithdrawalLimits(args: {
  tenant: Tenant; userId: string; amountCents: bigint;
  /** 本笔提现收款地址的链族;没有链上地址传 null。 */
  family: AddressFamily | null;
  /** 本笔提现的收款地址(已规范化);没有链上地址传 null。 */
  address: string | null;
  client?: Prisma.TransactionClient;
}): Promise<void> {
  const cfg = withdrawalConfig(args.tenant);

  // ── 密码重置冷静期(2026-08-05)────────────────────────────────────────────
  // **放在这里,不另开一个闸**:与 minUsd/dailyMax 同一个入口意味着它天然覆盖
  // 每一条创建提现的路径 —— 另写一道的话,漏接的那条路径会静默放行,
  // 而那正是这批唯一直接护住钱的东西(「敞口护栏必须覆盖每一条下注路径」的同型教训)。
  //
  // 只有**重置**触发;玩家在安全中心用旧密码正常改密码不写 `passwordResetAt`,
  // 因此不受影响(他本来就在账户里)。
  if (cfg.resetCooldownHours > 0) {
    const db = args.client ?? prisma;
    const u = await db.user.findUnique({ where: { id: args.userId }, select: { passwordResetAt: true } });
    const v = cooldownVerdict(u?.passwordResetAt, cfg.resetCooldownHours, new Date());
    if (v.blocked && v.openAt) {
      // **拒绝要说人话并给出时间** —— 不是一句「提现失败」。
      // 玩家最想知道的是「什么时候可以」,不给时间他只会反复试、反复找客服。
      throw new WithdrawalError(cooldownMessageWithHours(v.openAt, tenantTzOffsetMin(args.tenant), cfg.resetCooldownHours));
    }
  }
  // ── 活动带来的出款条件(2026-09-11,积木台批 2)────────────────────────────
  // **放在这里,不另开一道** —— 与密码重置冷静期同一条理由:这个函数长在**每一条**
  // 创建提现的路径上,别处写一道的话,漏接的那条路径会静默放行,而那正是唯一直接护住钱的东西。
  //
  // 只有**硬挡**两档(打码没打够 / 时间锁没到)在这里抛;**人工稽核不在这里** ——
  // 它要的是「进人工队列」,不是「提不了」。把它做成硬挡会让完全合规的玩家提不出钱。
  //
  // 绝大多数玩家一条义务都没有,那时这一段只多发一条走 `(tenantId, userId, status)`
  // 索引的查询;只有真的背着打码义务时才会去聚合投注。
  {
    const ev = await evaluateHolds({
      tenantId: args.tenant.id, userId: args.userId,
      tzOffsetMin: tenantTzOffsetMin(args.tenant),
      client: args.client,
    });
    // **拒绝要说人话并给出「还差多少 / 什么时候可以」**(与冷静期同一判据)。
    if (ev.blockMessage) throw new WithdrawalError(ev.blockMessage);
  }

  // 单笔限额:判定在 `fundsMath.perTxLimitVerdict`(纯、可测),这里只负责抛。
  const perTx = perTxLimitVerdict(args.amountCents, cfg);
  if (perTx) throw new WithdrawalError(perTx);

  // ── 收款地址黑名单(2026-09-21 T51,PRD `2026-09-20-withdrawal-address-controls` §3.2)──
  // **硬挡,排在新地址冷静期之前**(闸序:单笔限额 → 黑名单 → 冷静期 → 日限额)。
  // 顺序是承重的:黑名单排在冷静期**后面**的话,一个「既在黑名单、又是全新地址」的地址
  // 会先走到冷静期那一段 —— 玩家得到的是「等 24 小时」的话术(而等完了仍然提不了),
  // 并且冷静期的「自动记入地址簿」已经把这个地址写进了他的地址簿。
  //
  // **放在这里,不另开一道**:与冷静期 / 日限额 / 活动出款条件同一条理由 —— 这个函数长在每一条
  // 创建提现的路径上。继承了它的 `if (args.tenant)` 缺省跳过(PO 选「与日限额同待遇」,
  // 靠类型层必填的 `family` / `address` 与「生产路由必传 tenant」的守卫兜底,PRD §-1 问 4 / §10)。
  //
  // 话术**不透露「黑名单」三个字**;被拦的尝试留被拒审计 `withdrawal.address_block.rejected`
  // (尽力而为、不抛),**不落风控标记**(PO 选)。查询自己规范化地址、带租户条件(见该模块头注释)。
  if (args.family && args.address) {
    const blocked = await findBlockedAddress({
      tenantId: args.tenant.id, family: args.family, address: args.address, client: args.client,
    });
    if (blocked) {
      await auditBlockedWithdrawalAttempt({
        tenantId: args.tenant.id, userId: args.userId, family: args.family, address: args.address, blockId: blocked.id,
      });
      throw new WithdrawalError(BLOCKED_ADDRESS_PLAYER_MESSAGE);
    }
  }

  // ── 新收款地址冷静期(2026-09-20 T53,PRD `2026-09-20-withdrawal-address-controls` §3.1)──
  // **放在这里,不另开一道**:这个函数长在每一条创建提现的路径上(与密码重置冷静期、
  // 活动出款条件同一条理由)。原来它嵌在 `withdrawalAddresses.assertWithdrawableTo` 的
  // 白名单分支里 —— 白名单默认关,于是这道闸对绝大多数租户等于不存在。
  //
  // **闸序**:单笔限额 → 黑名单(上面)→ 本闸 → 日限额(PRD §3.1)。
  //
  // 判定口径全在纯层 `withdrawalCooldownSpec`,这里只做三件事:取数 · 写那一行 · 抛。
  if (cfg.addressCooldownHours > 0 && args.family && args.address) {
    // **写只发生在「不在事务里」的那一次**(= 路由预检)。事务内那次传了 `client`,
    // 于是这里恒为 false —— 结构上不可能在事务里写。**这不是风格问题**:写在提现事务里
    // 的话,后面任何回滚都会把「第一次提到它的时刻」一并抹掉,表现是冷静期每次重新起算、
    // 零报错(PRD §3.1 第 5 条)。
    const canRecord = !args.client;
    const db = args.client ?? prisma;
    const acknowledged = await isAddressAcknowledged({
      tenantId: args.tenant.id, userId: args.userId, family: args.family, address: args.address, client: args.client,
    });
    const bookRow = acknowledged ? null : await db.withdrawalAddress.findUnique({
      where: { tenantId_userId_family_address: { tenantId: args.tenant.id, userId: args.userId, family: args.family, address: args.address } },
      select: { createdAt: true },
    });
    let v = addressCooldownVerdict({
      cooldownHours: cfg.addressCooldownHours,
      acknowledged,
      bookCreatedAt: bookRow?.createdAt ?? null,
      now: new Date(),
    });
    if (v.action === 'record' && canRecord) {
      // **先写后拒**:写进去的那一行的 `createdAt` 就是冷静期起点,所以开放时刻要按它
      // 重算 —— 不用上面那个按 `now` 估的值(并发时这一行可能是对方刚写的)。
      // 写失败**一律按拒绝处理**(fail-closed):没有起算点就不许放行。
      let createdAt: Date;
      try {
        createdAt = await recordFirstWithdrawalAddress({
          tenantId: args.tenant.id, userId: args.userId, family: args.family, address: args.address,
        });
      } catch {
        throw new WithdrawalError(ADDRESS_RECORD_FAILED_MESSAGE);
      }
      v = { action: 'block', openAt: addressOpenAt(createdAt, cfg.addressCooldownHours) };
    }
    // `record` 而写不了(事务内那次)= 照样拒:那条路上没有放行的理由。
    if (v.action !== 'allow' && v.openAt) {
      // **拒绝要说得出「什么时候可以」** —— 与密码重置冷静期同一判据。
      throw new WithdrawalError(addressCooldownMessage(v.openAt, tenantTzOffsetMin(args.tenant), cfg.addressCooldownHours));
    }
  }

  if (cfg.dailyMaxUsd > 0 || cfg.dailyMaxCount > 0) {
    const db = args.client ?? prisma;
    // 「今天」按**租户时区**切(ADR-42 批三,2026-08-12)。原来是 `setHours(0,0,0,0)` ——
    // **服务器进程时区**的今天。这是一道资金闸:UTC-5 的租户下,玩家的「每日提现额度」
    // 会在站点日的正中间重置,于是同一个站点日里能提两倍;而运营在后台看到的日期
    // 与这道闸算的日期不是同一天,对账时怎么看都对不上,且两边都不报错。
    const start = tzDayStartUtc(new Date(), tenantTzOffsetMin(args.tenant));
    // Count every withdrawal that consumed today's allowance: PENDING (awaiting review),
    // PROCESSING (approved + debited, crypto payout in-flight), COMPLETED. Funds are
    // debited at request time regardless of status, so an in-flight PROCESSING payout
    // absolutely used the daily quota — omitting it lets auto-approved crypto payouts
    // (PENDING→PROCESSING) silently drop out and bypass the cap. Only CANCELLED/FAILED
    // (rejected or failed-and-refunded) are excluded.
    const rows = await db.transaction.findMany({
      where: { tenantId: args.tenant.id, userId: args.userId, type: 'WITHDRAWAL', status: { in: ['PENDING', 'PROCESSING', 'COMPLETED'] }, createdAt: { gte: start } },
      select: { amount: true },
    });
    // 判定同样在纯层(`fundsMath.dailyLimitVerdict`);这里只负责「今天有哪些单占了额度」
    // 这个**查询口径**。两者分开的好处:上面那句 where 改错了是行为问题(E2E 能抓),
    // 而「超了没有」的算法改错了是口径问题(单测能抓),两类缺陷不再混在一个函数里。
    const verdict = dailyLimitVerdict({ todayAmountsCents: rows.map((r) => r.amount), amountCents: args.amountCents, cfg });
    if (verdict) throw new WithdrawalError(verdict);
  }
}

// ---- Request / review ----------------------------------------------------

// Player requests a withdrawal in USD; the full USD is debited immediately (held
// in EXTERNAL) so it can't be re-spent while awaiting review. Fee (kept by the
// platform at payout) + net payout crypto are recorded in metadata.
export async function requestWithdrawal(args: {
  tenantId: string;
  userId: string;
  usdAmount: bigint;    // USD cents (full requested amount, debited)
  feeCents?: bigint;    // fee kept by platform (recognized to HOUSE on approval)
  netCents?: bigint;    // amount actually paid out (usdAmount − fee)
  payoutCurrency: string;
  payoutAmount: string; // human crypto amount for the NET
  rate: number;
  idempotencyKey?: string; // dedupes double-submits (unique per tenant)
  network?: DepositNetwork | null; // set → on-chain crypto payout; null → fiat/legacy
  toAddress?: string | null;
  /** 出款代币,**建单这一刻钉住**(见 schema 上 `payoutTokenContract` 的说明)。
   *  network 非空时必填 —— 缺了就不是"回落到全局配置",而是这笔单子根本建不出来。 */
  payoutTokenContract?: string | null;
  payoutTokenDecimals?: number | null;
  tenant?: Tenant | null; // pass → authoritative in-tx daily-limit enforcement (TOCTOU-safe)
}) {
  // 资金保护态(T08,PRD §3.3)。**开头判**:提现是这条链上最贵的一个出口 ——
  // 挂着保护态还能提,「后台显示已冻结、告警也发了」就只是一句好看的话。
  // 判定单源 `fundsHoldSpec`,取数单源 `fundsHold.fundsHoldOf`,这里一条判定都不写。
  //
  // 抛 `WithdrawalError`(`DomainError` 子类)而不是裸 `Error`:后者会变成 HTTP 500 +
  // 「服务器错误,请稍后重试」,真原因被吞掉,还把一批正常拒绝灌进服务器错误率。
  // 文案 `FUNDS_HOLD_PLAYER_MESSAGE` 是各读方共用的那一份,**不指方位**(FP-04)。
  if (await fundsHoldOf(prisma, args.userId)) throw new WithdrawalError(FUNDS_HOLD_PLAYER_MESSAGE);
  // 演示账号(PRD 2026-09-23-mobile-demo-panel §3.3):与资金保护闸同位置、同样永远生效 ——
  // 不挂在 `if (args.tenant)` 下面,所以将来新的建单入口忘了传 tenant 也拦得住。
  // 提现路由开头另有一道(那道在支付密码校验与额度预检**之前**,防别人借提现锁死演示号的支付密码 / 往地址簿里写地址);
  // 这道是兜底,两道都要在(`test/demoMode.test.ts` 各钉一条)。
  const demoTenant = await prisma.tenant.findUnique({ where: { id: args.tenantId }, select: { config: true } });
  if (isDemoAccount(demoTenant?.config, args.userId)) throw new WithdrawalError(DEMO_ACCOUNT_WITHDRAW_MESSAGE);
  if (args.usdAmount <= 0n) throw new WithdrawalError('提现金额必须大于 0');
  // **链上出款必须带着当时的币** —— 在这里拦,而不是在派单那一刻回落到全局配置。
  // 回落看起来更"稳",实际是把「配置中途被改」那个洞原样留着(第二轮盘点 #1)。
  if (args.network && (!args.payoutTokenContract || args.payoutTokenDecimals == null)) {
    throw new WithdrawalError('这条链此刻没有出款代币,提现暂不可用');
  }
  try {
    return await prisma.$transaction(async (tx) => {
      // Authoritative daily-limit enforcement (TOCTOU-safe): the route's pre-check reads
      // the day's total, then this create happens in a separate tx — two concurrent
      // requests could both pass the pre-check and blow the daily cap. Serialize all
      // withdrawal creation for this user with an advisory xact lock, then re-run the
      // daily check INSIDE the tx (the loser now sees the winner's PENDING row).
      if (args.tenant) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`wd:${args.tenantId}:${args.userId}`}, 0))`;
        // **传 `client: tx` 的这一次只读判定,不写地址簿** —— 那一行必须熬过这个事务的
        // 任何回滚(见 `assertWithdrawalLimits` 里 `canRecord` 那一段)。
        await assertWithdrawalLimits({
          tenant: args.tenant, userId: args.userId, amountCents: args.usdAmount,
          family: args.network ? familyOf(args.network) : null,
          address: args.toAddress ?? null,
          client: tx,
        });
      }
      const userAcc = await getOrCreateAccount(tx, { tenantId: args.tenantId, type: 'USER', currency: ACCOUNT_CURRENCY, userId: args.userId });
      const extAcc = await getOrCreateAccount(tx, { tenantId: args.tenantId, type: 'EXTERNAL', currency: ACCOUNT_CURRENCY });
      // **单号预先生成**,好让凭证有一个真实的锚。
      //
      // 这条凭证写在 `Transaction` **之前**(冻结要先于建单),所以此刻没有单号可用;
      // 而玩家自带的幂等键是可选的(不填时本来就没有去重)。与其塞一个假键,
      // 不如把单号提前生成出来 —— 它本来就是这笔提现的身份。
      // 先例:`bonus.ts` 走原生 SQL 时同样自己生成 id(Prisma 的 cuid 在本侧拿不到)。
      // 事务重试时这段会重跑、拿到新 id,而上一轮已整体回滚,不会残留。
      const txId = randomUUID();
      const entry = await postJournal(tx, {
        tenantId: args.tenantId, type: 'WITHDRAWAL',
        idempotencyKey: `withdraw:request:${txId}`,
        postings: [
          { account: userAcc, amount: -args.usdAmount },
          { account: extAcc, amount: args.usdAmount },
        ],
      });
      return tx.transaction.create({
        data: {
          id: txId, // 上面那条凭证的锚指着它
          tenantId: args.tenantId, userId: args.userId, type: 'WITHDRAWAL', status: 'PENDING',
          currency: ACCOUNT_CURRENCY, amount: args.usdAmount, journalEntryId: entry.id,
          idempotencyKey: args.idempotencyKey ?? null,
          network: args.network ?? null, toAddress: args.toAddress ?? null,
          payoutTokenContract: args.payoutTokenContract ?? null,
          payoutTokenDecimals: args.payoutTokenDecimals ?? null,
          metadata: {
            payoutCurrency: args.payoutCurrency, payoutAmount: args.payoutAmount, rate: args.rate,
            feeCents: (args.feeCents ?? 0n).toString(), netCents: (args.netCents ?? args.usdAmount).toString(),
          },
        },
      });
    });
  } catch (e) {
    if (e instanceof InsufficientFundsError) throw new WithdrawalError('余额不足');
    // Unique(tenantId, idempotencyKey) violation = the same submit was already accepted.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      throw new WithdrawalError('请勿重复提交,请在记录中查看该笔提现');
    }
    throw e;
  }
}

// Admin approves. Funds already left the ledger at request time; we only confirm.
// Atomic: claim the row with a conditional update so a concurrent reject can't
// double-process. A withdrawal flagged for risk review requires explicit ackRisk.
export async function approveWithdrawal(args: {
  transactionId: string; tenantId: string; actorLabel: string; isPlatform: boolean; ackRisk?: boolean; ip?: string;
}) {
  const done = await prisma.$transaction(async (tx) => {
    const txRow = await tx.transaction.findUnique({ where: { id: args.transactionId } });
    if (!txRow || txRow.type !== 'WITHDRAWAL') throw new WithdrawalError('提现单不存在');
    if (!args.isPlatform && txRow.tenantId !== args.tenantId) throw new WithdrawalError('无权操作');
    if (txRow.status !== 'PENDING') throw new WithdrawalError('该提现单已处理');

    const meta = (txRow.metadata as Record<string, unknown>) ?? {};
    if (meta.riskReview === true && !args.ackRisk) {
      throw new WithdrawalError('该提现被风控标记为需审核,请确认已核实后再放行');
    }

    // Crypto on-chain payout → PROCESSING + queue for the tenant to sign; fiat/legacy → COMPLETED.
    const isPayout = txRow.network != null;

    // **没有链但币种是加密币 = 配置没做完,不许当成"已付"**(2026-08-03 盘点查出)。
    //
    // `COMPLETED` 这个分支是给**法币线下打款**留的:钱由人从银行转出去,管理员点一下确认。
    // 但今天提现只放行 USDT/USDC(`payoutCurrency` 白名单),所以走到这里的
    // `network == null` **只可能是租户还没配出款网络** —— 玩家提现时拿到空的网络列表,
    // 请求里就没有 network,后台一批准,单子直接变「已完成」:
    // **账本扣了钱、界面显示已到账、链上一分没动,且零信号。**
    //
    // 自动放行那条路早就防住了(见 `autoApproveIfEligible` 里 `network == null → PENDING`
    // 和它上面那句注释),而人工放行这条漏了 —— **同一个判断只做了一半**,
    // 是「数同类」的典型反面(纪律 ①)。
    // 判据取**这笔单子自己记下的出款币种**(`metadata.payoutCurrency`),不是账本币种 ——
    // `txRow.currency` 对提现恒为 USD(记账本位),拿它判断永远不会命中。
    const payoutCurrency = String(meta.payoutCurrency ?? '');
    if (!isPayout && DEPOSIT_CURRENCIES.includes(payoutCurrency)) {
      throw new WithdrawalError(
        `这笔是 ${payoutCurrency} 提现,但没有出款网络 —— 该租户还没配置链上出款。`
        + '现在放行会把单子标成「已完成」而链上不会打款。请先在「资金托管」配好出款网络,再来放行。',
      );
    }
    // Atomic claim: only one of concurrent approve/reject can flip PENDING.
    const claim = await tx.transaction.updateMany({
      where: { id: txRow.id, status: 'PENDING' },
      data: {
        status: isPayout ? 'PROCESSING' : 'COMPLETED',
        ...(isPayout ? { payoutStatus: 'QUEUED' as const } : {}),
        metadata: { ...meta, riskReview: false, ...(meta.riskReview === true ? { riskClearedBy: args.actorLabel } : {}) } as Prisma.InputJsonValue,
      },
    });
    if (claim.count !== 1) throw new WithdrawalError('该提现单已处理');

    // Recognize the withdrawal fee as house revenue: the held funds sit in EXTERNAL
    // (full amount debited at request); on payout the fee stays with the platform.
    const feeCents = BigInt((meta.feeCents as string) ?? '0');
    if (feeCents > 0n) {
      const extAcc = await getOrCreateAccount(tx, { tenantId: txRow.tenantId, type: 'EXTERNAL', currency: txRow.currency });
      const houseAcc = await getOrCreateAccount(tx, { tenantId: txRow.tenantId, type: 'HOUSE', currency: txRow.currency });
      await postJournal(tx, {
        tenantId: txRow.tenantId, type: 'ADJUSTMENT', reference: txRow.id,
        idempotencyKey: `withdraw:fee:${txRow.id}`,
        metadata: { reason: 'withdrawal_fee' },
        postings: [
          { account: extAcc, amount: -feeCents },
          { account: houseAcc, amount: feeCents },
        ],
      });
    }

    await tx.auditLog.create({
      data: {
        tenantId: txRow.tenantId, actorLabel: args.actorLabel, action: 'withdrawal.approve',
        targetType: 'transaction', targetId: txRow.id,
        metadata: { amount: txRow.amount.toString(), currency: txRow.currency, riskReviewed: meta.riskReview === true, payout: isPayout }, ip: args.ip,
      },
    });
    return {
      status: (isPayout ? 'PROCESSING' : 'COMPLETED') as 'PROCESSING' | 'COMPLETED',
      tenantId: txRow.tenantId, userId: txRow.userId, amount: txRow.amount, network: txRow.network,
    };
  });
  // 事务提交后才埋点。**加密单此刻只是"审核放行"、钱还没出去** —— 到账是后面 confirmPayout 那条。
  emitWithdrawResolved({
    tenantId: done.tenantId, userId: done.userId, outcome: 'APPROVED',
    usdCents: done.amount, network: done.network,
  });
  return { status: done.status };
}

// After risk evaluation: auto-approve a withdrawal that the tenant allows AND that
// was NOT flagged for review (metadata.riskReview). Flagged withdrawals (amount ≥
// risk threshold, no-deposit, etc.) stay PENDING for a human. Returns the status.
//
// **先看本笔判定结果**(2026-09-18 T06,PRD `2026-09-18-withdrawal-risk-verdict` §3 第 7 条):
// `verdict` 是提现接口那一段把四道必须到场的判定合成出来的(`withdrawalRiskVerdict.ts`),
// 只来自判定本身、不依赖任何一次写库成功。它不是「通过」就直接留在待审核;类型上必传,
// 不给就编译不过。原有检查(租户开关 · 库里那格待审标记 · 必须链上出款 · 额度)原样排在它之后 ——
// 库里那格标记降为第二道保险:原来它是唯一依据,而标记写失败的单子在它眼里和没命中一样。
export async function maybeAutoApproveWithdrawal(args: { tenant: Tenant; transactionId: string; verdict: WithdrawalRiskVerdict }): Promise<'PENDING' | 'COMPLETED' | 'PROCESSING'> {
  if (!args.verdict.pass) return 'PENDING';
  const cfg = withdrawalConfig(args.tenant);
  if (!cfg.autoApprove) return 'PENDING';
  const tx = await prisma.transaction.findUnique({ where: { id: args.transactionId }, select: { status: true, metadata: true, network: true, amount: true } });
  if (!tx || tx.status !== 'PENDING') return 'PENDING';
  const flagged = ((tx.metadata as Record<string, unknown>) ?? {}).riskReview === true;
  if (flagged) return 'PENDING';
  // Auto-approve only applies to on-chain payouts (verifiable). A legacy/ledger-only
  // withdrawal (network=null) must NEVER auto-complete — that would mark it "done"
  // with no on-chain proof (the "silent fake success" trap). Force manual review.
  if (tx.network == null) return 'PENDING';
  // Crypto on-chain payout above the (tighter, irreversible) ceiling → human review.
  // Compare in BigInt cents, not Number(cents)/100 (X-8).
  if (cfg.cryptoAutoApproveMaxUsd <= 0 || tx.amount > toMinorUnits(String(cfg.cryptoAutoApproveMaxUsd), ACCOUNT_CURRENCY)) return 'PENDING';
  const res = await approveWithdrawal({ transactionId: args.transactionId, tenantId: args.tenant.id, actorLabel: '系统自动放行', isPlatform: false });
  return res.status;
}

// Admin rejects: return the held funds to the player and cancel. Atomic claim so
// a concurrent approve can't also process (which would be a double-spend).
/**
 * 驳回提现:退回全额,并把**原因**写给玩家看。
 *
 * ── 原因是必填的(2026-08-11)────────────────────────────────────────────
 * 2026-08-07 就把这句话的通道建全了:后台队列显示 · 玩家交易记录显示 ·
 * AI 客服原样转述(还为此加了 300 字上限)。**唯独没有任何东西要求运营去填** ——
 * 8-11 实测那笔驳回的 `rejectReason` 是空字符串,于是玩家只看到「已拒绝」三个字,
 * 问「为什么」就只能转人工,而那正是当初做这条通道要消灭的场景。
 *
 * 校验放在**服务层**,不是只在前端:与「调整用户余额的原因必须服务端校验非空」
 * 同一条判据(money-and-ledger 规则)—— 只在前端拦等于没拦,而事后玩家问起来、
 * 运营复盘起来,唯一能问的就是它。纯空白也算没填。
 */
export async function rejectWithdrawal(args: {
  transactionId: string; tenantId: string; actorLabel: string; isPlatform: boolean; reason?: string; ip?: string;
}) {
  // 纯空白也算没填 —— 玩家看到一个空原因和看不到原因是同一件事。
  const rejectNote = (args.reason ?? '').trim();
  if (!rejectNote) throw new WithdrawalError('请填写拒绝原因 —— 这句话会展示给玩家,留空他只会看到一笔无法解释的退款');

  const done = await prisma.$transaction(async (tx) => {
    const txRow = await tx.transaction.findUnique({ where: { id: args.transactionId } });
    if (!txRow || txRow.type !== 'WITHDRAWAL') throw new WithdrawalError('提现单不存在');
    if (!args.isPlatform && txRow.tenantId !== args.tenantId) throw new WithdrawalError('无权操作');
    if (txRow.status !== 'PENDING') throw new WithdrawalError('该提现单已处理');

    const meta = (txRow.metadata as Record<string, unknown>) ?? {};
    // Atomic claim before refunding, so approve+reject can't both run.
    const claim = await tx.transaction.updateMany({
      where: { id: txRow.id, status: 'PENDING' },
      data: { status: 'CANCELLED', metadata: { ...meta, rejectReason: rejectNote } as Prisma.InputJsonValue },
    });
    if (claim.count !== 1) throw new WithdrawalError('该提现单已处理');

    const userAcc = await getOrCreateAccount(tx, { tenantId: txRow.tenantId, type: 'USER', currency: txRow.currency, userId: txRow.userId });
    const extAcc = await getOrCreateAccount(tx, { tenantId: txRow.tenantId, type: 'EXTERNAL', currency: txRow.currency });
    // 拒绝原因**跟着这笔退款一起写进账本**,玩家的余额记录才解释得了「钱为什么回来了」。
    //
    // 盘点(2026-08-03)查出:`rejectReason` 只写进 Transaction.metadata,而**全仓零读取点** ——
    // 后台不显示、玩家看不到,运营被问只能翻数据库。写了没人读 = 白写。
    //
    // 键名用 `rejectNote` 而**不复用 `reason`**:`metadata.reason` 已经是这条分录的**类型标识**
    // (`withdrawal_rejected`),`ledgerKindLabel` 与玩家端的实时返水聚合都按它分支 ——
    // 把运营手写的自由文本塞进去会让那两处一起错判。
    await postJournal(tx, {
      tenantId: txRow.tenantId, type: 'ADJUSTMENT', reference: txRow.id,
      idempotencyKey: `withdraw:reject:${txRow.id}`,
      metadata: { reason: 'withdrawal_rejected', ...(rejectNote ? { rejectNote } : {}) },
      postings: [
        { account: extAcc, amount: -txRow.amount },
        { account: userAcc, amount: txRow.amount },
      ],
    });
    await tx.auditLog.create({
      data: {
        tenantId: txRow.tenantId, actorLabel: args.actorLabel, action: 'withdrawal.reject',
        targetType: 'transaction', targetId: txRow.id,
        metadata: { amount: txRow.amount.toString(), reason: args.reason ?? '' }, ip: args.ip,
      },
    });
    return {
      status: 'CANCELLED' as const,
      tenantId: txRow.tenantId, userId: txRow.userId, amount: txRow.amount, network: txRow.network,
    };
  });
  emitWithdrawResolved({
    tenantId: done.tenantId, userId: done.userId, outcome: 'REJECTED',
    usdCents: done.amount, network: done.network,
  });
  return { status: done.status };
}

// ---- On-chain payout execution (crypto withdrawals) ---------------------


/**
 * 链上探针查到了钱、但回报没写进去 —— **这一步失败是最坏的形态**:
 * 钱已经出去、单子还挂着,而调用方必须继续(重新广播 = 双付)。
 * 所以既不能抛、也不能静默 —— 写一条审计,让它在审计日志里查得到。
 * 用 base client 直写,绕开可能已回滚的事务(与预算拦截同一处理)。
 */
async function logPayoutRecoveryFailure(transactionId: string, tenantId: string, txHash: string, err: unknown) {
  await prisma.auditLog.create({
    data: {
      tenantId, actorLabel: 'system', action: 'payout.recover.failed',
      targetType: 'transaction', targetId: transactionId,
      metadata: { txHash, error: err instanceof Error ? err.message : String(err),
        note: '链上已查到该笔转账,但回写 SENT 失败 —— 钱已出账、单子仍在排队,需人工核对' },
    },
  }).catch(() => {});
}

/** 这个 txHash 是不是已经记在本租户**另一笔**提现上(验收 D1:一笔转账只能付一单)。 */
/**
 * 占用闸按**整笔 txHash** 判(验收 D1),而 `payoutLogRef` 原设计是 `<network>:<txHash>:<logIndex>`
 * (一笔交易里可以有多笔转账,各确认一笔提现)。两者有意不一致:**本平台不做批量出款**
 * (签名器逐单串行),一笔交易只会付一单,所以按 txHash 判更严、更不易绕。
 * ⚠️ 将来做批量出款时,第二腿会在 `markPayoutSent` 被本闸拒掉,看起来像莫名其妙的拒绝 ——
 * 那时把判定改成按 `txHash:logIndex`,并同步这段注释。(REVIEW-归集-2026-09-04-r2 §6.4,PO 定先写注释)
 */
async function payoutTxHashTakenByOther(tenantId: string, txHash: string, exceptId: string, db: Prisma.TransactionClient | typeof prisma = prisma): Promise<boolean> {
  const hit = await db.transaction.findFirst({
    where: { tenantId, type: 'WITHDRAWAL', txHash: { equals: txHash, mode: 'insensitive' }, id: { not: exceptId } },
    select: { id: true },
  });
  return hit !== null;
}

async function logPayoutRecoverSkipped(transactionId: string, tenantId: string, txHash: string) {
  await prisma.auditLog.create({
    data: {
      tenantId, actorLabel: 'system', action: 'payout.recover.skipped',
      targetType: 'transaction', targetId: transactionId,
      metadata: { txHash, note: '探针找到的这笔链上转账已是本租户另一笔提现的付款,不认领给这一单;本单照常交签名器' },
    },
  }).catch(() => {});
}

const probeUnknown = (e: unknown): ProbeOutcome => ({ kind: 'unknown', why: e instanceof Error ? e.message.slice(0, 120) : String(e) });

/** 本租户其它提现上已记着的哈希(小写)—— 探针候选里这些一律不算(一笔转账只能付一单,验收 D1)。 */
async function takenHashSet(tenantId: string, hashes: string[], exceptId: string): Promise<Set<string>> {
  if (hashes.length === 0) return new Set();
  const rows = await prisma.transaction.findMany({
    where: { tenantId, type: 'WITHDRAWAL', id: { not: exceptId }, OR: hashes.map((h) => ({ txHash: { equals: h, mode: 'insensitive' as const } })) },
    select: { txHash: true },
  });
  return new Set(rows.map((r) => txKey(r.txHash ?? '')));
}

/** 候选里第一笔被占用的(用来留「探到了但不认领」的审计痕迹)。 */
function firstTaken(o: ProbeOutcome, taken: Set<string>): string | null {
  return o.kind === 'scanned' ? o.candidates.find((c) => taken.has(txKey(c.txHash)))?.txHash ?? null : null;
}

/**
 * 超时重领时链上核对不了 → 这一轮不派,并把原因写到单子上(PRD payout-disputed §3.6)。
 * **内容没变就不写库** —— 签名器 10 秒轮询一次,每次写都会刷新 `updatedAt`,
 * 对账页「卡在待打款」按它算时长,单子就永远算不满、永远不上异常线(与出款监听那处同一个坑)。
 */
async function noteProbeHold(transactionId: string, tenantId: string, why: string): Promise<void> {
  const row = await prisma.transaction.findFirst({ where: { id: transactionId, tenantId, payoutStatus: 'QUEUED' }, select: { metadata: true } });
  if (!row) return;
  const meta = (row.metadata as Record<string, unknown>) ?? {};
  const note = `链上核对失败,本轮未派单(防止重复打款):${why}`;
  if (meta.payoutFailNote === note) return;
  await prisma.transaction.updateMany({
    where: { id: transactionId, tenantId, payoutStatus: 'QUEUED' },
    data: { metadata: { ...meta, payoutFailNote: note, payoutFailAt: new Date().toISOString() } as never },
  }).catch(() => { /* 留痕失败不该让这一轮派单中断 */ });
}

/**
 * 关闭一笔提现名下全部未处理的「一条转账被两笔争用」告警(PRD payout-disputed Q3:随结案关闭)。
 * 存量那 23,604 条就是在这里一次关掉的 —— 不写一次性清理脚本。
 */
async function closeContestedFlags(
  db: Prisma.TransactionClient | typeof prisma, tenantId: string, transactionId: string, resolvedById: string | null, resolution: string,
): Promise<number> {
  const r = await db.riskFlag.updateMany({
    where: { tenantId, type: 'payout_transfer_contested', status: 'OPEN', detail: { path: ['transactionId'], equals: transactionId } },
    data: { status: 'RESOLVED', resolvedById, resolvedAt: new Date(), resolution },
  });
  return r.count;
}

/**
 * 出款退款的账本效果(净额从 EXTERNAL、手续费从 HOUSE,全额回 USER)+ 通知玩家。
 * `failPayout` 与「核实并退回」(`refundDisputedPayout`)**共用这一份,幂等键也共用** ——
 * 同一单无论从哪条路退,库里的唯一约束都只让它退一次。
 */
async function postPayoutRefund(
  tx: Prisma.TransactionClient, row: Pick<Transaction, 'id' | 'tenantId' | 'userId' | 'currency' | 'amount' | 'metadata'>,
): Promise<void> {
  // Refund: reverse net from EXTERNAL + fee from HOUSE; full amount back to USER.
  const meta = (row.metadata as Record<string, unknown>) ?? {};
  const feeCents = BigInt((meta.feeCents as string) ?? '0');
  const netCents = row.amount - feeCents;
  const userAcc = await getOrCreateAccount(tx, { tenantId: row.tenantId, type: 'USER', currency: row.currency, userId: row.userId });
  const extAcc = await getOrCreateAccount(tx, { tenantId: row.tenantId, type: 'EXTERNAL', currency: row.currency });
  const postings = [
    { account: extAcc, amount: -netCents },
    { account: userAcc, amount: row.amount },
  ];
  if (feeCents > 0n) {
    const houseAcc = await getOrCreateAccount(tx, { tenantId: row.tenantId, type: 'HOUSE', currency: row.currency });
    postings.push({ account: houseAcc, amount: -feeCents });
  }
  await postJournal(tx, { tenantId: row.tenantId, type: 'ADJUSTMENT', reference: row.id, idempotencyKey: `withdraw:payout-failed:${row.id}`, metadata: { reason: 'payout_failed' }, postings });
  await sendToTenantUsers({ tenantId: row.tenantId, senderLabel: '提现', title: '提现已退回', body: `您的提现 ${fromMinorUnits(row.amount, ACCOUNT_CURRENCY)} USD 打款失败,已退回余额。`, targetUserId: row.userId }).catch(() => {});
}

// M1 operator / M2 signer records the broadcast tx. Atomic QUEUED→SENT (single
// winner) so a payout is broadcast at most once.
export async function markPayoutSent(args: {
  transactionId: string; tenantId: string; isPlatform: boolean; txHash: string; actorLabel: string; ip?: string;
}) {
  const txHash = args.txHash.trim();
  return prisma.$transaction(async (tx) => {
    const row = await tx.transaction.findUnique({ where: { id: args.transactionId } });
    if (!row || row.type !== 'WITHDRAWAL') throw new WithdrawalError('提现单不存在');
    // 哈希格式**按这一单自己的链族**判(2026-08-12 盘点查出)。原来是一条写死的
    // EVM 正则,而 Tron 的哈希不带 `0x` —— 于是自动出款时签名器已经把钱广播出去了,
    // 回报却被拒,单子永远停在 QUEUED;人工打款则是运营根本填不进去。
    // 校验挪到取到 row 之后,就是为了能拿到 `network` 再判。
    const family = row.network ? (familyOf(row.network as DepositNetwork) as TxHashFamily) : null;
    if (!isValidTxHash(txHash, family)) {
      throw new WithdrawalError(`txHash 格式不正确 —— 需要${family ? TX_HASH_SHAPE[family].hint : '有效的交易哈希'}`);
    }
    if (!args.isPlatform && row.tenantId !== args.tenantId) throw new WithdrawalError('无权操作');
    // 一个 txHash 只能是一笔提现的付款(验收 D1):探针与人工回填都从这里过。
    if (await payoutTxHashTakenByOther(row.tenantId, txHash, row.id, tx)) throw new WithdrawalError('该交易哈希已用于本租户另一笔提现,不能再记给这一单');
    const claim = await tx.transaction.updateMany({
      // STALLED 也收:探针在 STALLED 单上找到链上转账时要能恢复成 SENT ——
      // 只收 QUEUED 的话,恢复会报「不在待打款状态」而钱已在链上(S11)。
      where: { id: row.id, payoutStatus: { in: ['QUEUED', 'STALLED'] } },
      data: { payoutStatus: 'SENT', txHash },
    });
    if (claim.count !== 1) throw new WithdrawalError('该出款已处理或不在待打款状态');
    await tx.auditLog.create({ data: { tenantId: row.tenantId, actorLabel: args.actorLabel, action: 'payout.sent', targetType: 'transaction', targetId: row.id, metadata: { txHash }, ip: args.ip } });
    return { ok: true };
  });
}

// Watcher: on-chain confirmed + content-verified → CONFIRMED/COMPLETED. Idempotent
// (conditional on payoutStatus=SENT). `logRef` = "<network>:<txHash>:<logIndex>" of
// the matching on-chain Transfer; it is bound uniquely (payoutLogRef) so a single
// transfer log can confirm AT MOST ONE withdrawal (WD-2) — two same-amount payouts
// to the same address can't both be confirmed by one on-chain transfer. Returns:
//   'ok'    → this call confirmed it
//   'taken' → that transfer log already confirmed another withdrawal (try next log)
//   'noop'  → not in SENT state (already confirmed / not sent)
export async function confirmPayout(transactionId: string, logRef: string): Promise<'ok' | 'taken' | 'noop'> {
  // 先查一次这条转账凭证在不在别的单上(PRD payout-disputed §3.8)。唯一约束与下面的 P2002 分支
  // 仍然兜并发 —— 这一步只是让预期内的「已被占用」不再每次靠撞约束来判:Prisma 会在抛给调用方
  // 之前把被捕获的错误也打成 `prisma:error`,本机九天刷了两万多条,真错误被埋在里面。
  // 按唯一键查一行,与库里的全局唯一约束同口径(不是集合查询,不走租户作用域)。
  const holder = await prisma.transaction.findUnique({ where: { payoutLogRef: logRef }, select: { id: true } });
  if (holder && holder.id !== transactionId) return 'taken';
  try {
    const claim = await prisma.transaction.updateMany({
      where: { id: transactionId, payoutStatus: 'SENT' },
      data: { payoutStatus: 'CONFIRMED', status: 'COMPLETED', payoutLogRef: logRef },
    });
    if (claim.count !== 1) return 'noop';
  } catch (e) {
    // Another withdrawal already claimed this exact Transfer log (unique payoutLogRef).
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return 'taken';
    throw e;
  }
  const tx = await prisma.transaction.findUnique({ where: { id: transactionId }, select: { tenantId: true, userId: true, amount: true, network: true, metadata: true } });
  if (tx) {
    await sendToTenantUsers({ tenantId: tx.tenantId, senderLabel: '提现', title: '提现已到账', body: `您的提现 ${fromMinorUnits(tx.amount, ACCOUNT_CURRENCY)} USD 已链上打款并确认。`, targetUserId: tx.userId }).catch(() => {});
    // 到账是提现的**终态**,也是「充提转化」这条漏斗的终点。
    emitWithdrawResolved({ tenantId: tx.tenantId, userId: tx.userId, outcome: 'PAID', usdCents: tx.amount, network: tx.network });
    // 经「核实已打款」回到监听的存疑单:到账即结案,同类告警一并关闭(PRD payout-disputed Q3)。
    if (((tx.metadata as Record<string, unknown>) ?? {}).disputedAt) {
      await closeContestedFlags(prisma, tx.tenantId, transactionId, null, `随提现 ${transactionId.slice(0, 8)} 链上到账一并关闭`).catch(() => {});
    }
  }
  return 'ok';
}

// Payout failed → refund full amount (net EXTERNAL→USER + fee HOUSE→USER). Auto
// path only for QUEUED (never broadcast) unless allowSent (watcher proved an
// on-chain revert, receipt.status=0). Never auto-refunds a SENT tx that merely
// hasn't confirmed yet (double-pay guard). Idempotent.
export async function failPayout(args: {
  transactionId: string; tenantId: string; isPlatform: boolean; reason: string; allowSent?: boolean; actorLabel: string; ip?: string;
}): Promise<boolean> {
  // **原因必填**(T19):这笔钱要退回玩家、提现单置失败,`payoutError` 与审计里记的就是这句话。
  // 判在服务层而不只在路由 —— 路由原来写的是 `reason ?? '运营标记打款失败'`,一个默认值就把
  // 「谁也说不清为什么退的」变成了常态;下一个调用点同样会忘。出款监听那条自动路径传的是
  // 自己的固定原因(`链上执行失败(reverted)`),不受影响。
  if (!args.reason.trim()) throw new WithdrawalError('请填写标记打款失败的原因');
  // Double-pay guard (pre-tx, no chain call inside the DB transaction): a QUEUED payout
  // that a signer has EVER claimed may already be broadcast — the signer could have sent
  // the tx then crashed/lost the report before markPayoutSent, leaving it QUEUED. Blindly
  // refunding here would pay the player twice (refund + on-chain transfer). So before
  // refunding a claimed QUEUED payout, probe the chain:
  //   • found on-chain  → recover as SENT (do NOT refund).
  //   • claim still active (within TTL) & not found → refuse: the signer may broadcast
  //     imminently; operator retries after the claim goes stale.
  //   • claim stale & not found → the signer is presumed dead and never broadcast → refund.
  // A never-claimed QUEUED payout (payoutClaimedAt=null) skips this — no signer touched it.
  // `allowSent` (watcher proved an on-chain revert) bypasses the guard.
  if (!args.allowSent) {
    const pre = await prisma.transaction.findUnique({
      where: { id: args.transactionId },
      select: { type: true, tenantId: true, payoutStatus: true, payoutClaimedAt: true, payoutFirstClaimedAt: true, createdAt: true,
        network: true, toAddress: true, amount: true, metadata: true, payoutTokenContract: true, payoutTokenDecimals: true },
    });
    // STALLED 与 QUEUED 同样过探针:STALLED 只可能经 release 到达,而 release 正是
    // 「签名器不确定广播成没成」的场景 —— 判死不豁免防双付(S11)。
    if (pre && pre.type === 'WITHDRAWAL' && (args.isPlatform || pre.tenantId === args.tenantId)
        && (pre.payoutStatus === 'QUEUED' || pre.payoutStatus === 'STALLED') && pre.payoutClaimedAt && pre.network && pre.toAddress) {
      const tenant = await tenantById(pre.tenantId);
      // **币与小数位读单据上钉住的**(第二轮盘点 #1)。这一处最要紧:它回答的是
      // 「这笔款是不是已经打出去过」,拿错币就会答"没打过" → 退款 + 链上那笔 = 双付。
      if (tenant && pre.payoutTokenContract && pre.payoutTokenDecimals != null) {
        const meta = (pre.metadata as Record<string, unknown>) ?? {};
        const netCents = meta.netCents ? BigInt(meta.netCents as string) : pre.amount;
        const netBaseUnits = payoutBaseUnits(netCents, pre.payoutTokenDecimals);
        const outcome = await findExistingPayoutTx({
          tenant, network: pre.network, toAddress: pre.toAddress, netBaseUnits,
          tokenContract: pre.payoutTokenContract,
          sinceMs: (pre.payoutFirstClaimedAt ?? pre.createdAt).getTime(),
        }).catch(probeUnknown);
        // 认领前查占用(验收 D1):已是本租户另一笔提现的付款,就不是这一单的。
        const taken = await takenHashSet(pre.tenantId, candidateHashes(outcome), args.transactionId);
        const d = decideProbe(outcome, netBaseUnits, (h) => taken.has(txKey(h)), 'refund');
        const skipped = firstTaken(outcome, taken);
        if (skipped && d.action !== 'recover') await logPayoutRecoverSkipped(args.transactionId, pre.tenantId, skipped);
        if (d.action === 'recover') {
          const existingTx = d.txHash;
          await markPayoutSent({ transactionId: args.transactionId, tenantId: pre.tenantId, isPlatform: true, txHash: existingTx, actorLabel: 'recover:onchain-probe(failPayout)' })
            .catch((e) => logPayoutRecoveryFailure(args.transactionId, pre.tenantId, existingTx, e));
          return false; // already paid on-chain → not failed, not refunded
        }
        // 只满足「不少于」、不是等额的候选:可能是这单的付款(人工多打了),也可能不是 ——
        // 系统不替人认,也不退钱(自动挂上去正是 2026-09-03 出事的形态,PRD payout-disputed §3.6)。
        if (d.action === 'refuseCandidate') {
          throw new PayoutCandidateError(`链上发现一笔可能是这单付款的转账 ${d.txHash} —— 金额与应付不完全一致,系统不自动认领,也不退款。请人工核对链上后处理`, d.txHash);
        }
        // 查不了 ≠ 没付过(PRD payout-disputed S3):原来这里 `.catch(() => null)` 后照常往下退款,
        // 节点一报错 / 没登记金库就把「可能已广播」的单子退掉,签名器若其实广播过就是双付。
        if (d.action === 'refuseUnknown') {
          throw new WithdrawalError(`链上核对失败,不能退回(防止重复打款):${d.why}。${unknownNextStep(d.why)}`);
        }
        if (pre.payoutClaimedAt.getTime() > Date.now() - PAYOUT_CLAIM_TTL_MS) {
          throw new WithdrawalError('该出款正被签名器领取处理,可能即将广播,请稍后重试');
        }
      } else {
        // 被签名器领取过、却核对不了(租户不存在 / 单据没钉出款币的历史单)—— 同样不许当成没付过。
        throw new WithdrawalError('单据上没有出款代币(2026-09-02 之前建的历史单),无法核对链上是否已经付过,不能自动退回。请人工核对链上后找技术');
      }
    }
  }
  const done = await prisma.$transaction(async (tx) => {
    const row = await tx.transaction.findUnique({ where: { id: args.transactionId } });
    if (!row || row.type !== 'WITHDRAWAL') throw new WithdrawalError('提现单不存在');
    if (!args.isPlatform && row.tenantId !== args.tenantId) throw new WithdrawalError('无权操作');
    // STALLED(重试耗尽、钱未动)照常可退(S11)—— 运营不想重试时直接退回玩家。
    const from: ('QUEUED' | 'SENT' | 'STALLED')[] = args.allowSent ? ['QUEUED', 'STALLED', 'SENT'] : ['QUEUED', 'STALLED'];
    const claim = await tx.transaction.updateMany({
      where: { id: row.id, payoutStatus: { in: from } },
      data: { payoutStatus: 'FAILED', status: 'CANCELLED', payoutError: args.reason },
    });
    if (claim.count !== 1) return null; // 没抢到 = 已是终态,不该再发一条"失败"
    await postPayoutRefund(tx, row);
    await tx.auditLog.create({ data: { tenantId: row.tenantId, actorLabel: args.actorLabel, action: 'payout.fail', targetType: 'transaction', targetId: row.id, metadata: { reason: args.reason }, ip: args.ip } });
    return { tenantId: row.tenantId, userId: row.userId, amount: row.amount, network: row.network };
  });
  if (!done) return false;
  emitWithdrawResolved({
    tenantId: done.tenantId, userId: done.userId, outcome: 'FAILED',
    usdCents: done.amount, network: done.network,
  });
  return true;
}

// ---- M2 signer: atomic claim + release ----------------------------------
// A signer daemon claims QUEUED payouts (with a TTL) so a payout is signed at
// most once even if two signer instances race. Claim ≠ SENT: the signer still
// broadcasts and reports the txHash via markPayoutSent.
const PAYOUT_CLAIM_TTL_MS = 10 * 60 * 1000;

export interface ClaimedPayout {
  id: string;
  network: string;
  tokenContract: string;
  tokenDecimals: number;
  toAddress: string;
  amountBaseUnits: string; // token base units (net) to send
  /** **仅供签名器日志显示**(2026-08-26 从 `netUsd` 改名)。真正打出去的金额是
   *  `amountBaseUnits`(BigInt 字符串)—— 这个浮点数**绝不许参与任何计算或比较**。
   *  改名就是为了让下一个人写 `if (netUsd > x)` 之前先愣一下(金额红线见 money-and-ledger)。 */
  netUsdDisplayOnly: number;
  /** 广播用的 RPC(2026-09-02 用户拍板「下发打通」):租户后台「资金托管」配的该链
   *  RPC,退平台 env 兜底;两处都没有则 null。签名器**本机的 RPC_URL_* 优先于它** ——
   *  下发只是免去「后台配了一份、签名器 .env 还要再配一份」的双重配置。 */
  rpcUrl: string | null;
}

/**
 * 单据上没有钉住出款币 —— 只可能是**这次改动之前建的历史行**(建单入口现在必填)。
 * 不派单,并且**留下人看得见的痕迹**:静默跳过的话,那笔单子会永远停在队列里,
 * 而运营看到的是「排队中」,和"签名器没起来"长得一模一样。
 */
async function noteMissingPinnedToken(transactionId: string, tenantId: string): Promise<void> {
  await prisma.transaction.updateMany({
    where: { id: transactionId, tenantId, payoutStatus: 'QUEUED' },
    data: { payoutError: '单据上没有出款代币(2026-09-02 之前建的历史单)—— 请人工核对后重建或手动打款' },
  }).catch(() => { /* 留痕失败不该让这一轮派单中断 */ });
}


export async function claimQueuedPayouts(tenantId: string, limit = 20): Promise<ClaimedPayout[]> {
  const now = new Date();
  const stale = new Date(Date.now() - PAYOUT_CLAIM_TTL_MS);
  const staleOr = [{ payoutClaimedAt: null }, { payoutClaimedAt: { lt: stale } }];
  const candidates = await prisma.transaction.findMany({
    // 退避到点前不派(PRD payout-reliability §3.2):release 计次后写了 payoutRetryAt,
    // 未到点的单跳过 —— 「间隔重试」的间隔就落在这一个条件上。
    where: {
      tenantId, type: 'WITHDRAWAL', payoutStatus: 'QUEUED', network: { not: null },
      AND: [{ OR: staleOr }, { OR: [{ payoutRetryAt: null }, { payoutRetryAt: { lte: now } }] }],
    },
    take: limit, orderBy: { createdAt: 'asc' },
    select: { id: true, network: true, toAddress: true, amount: true, metadata: true, payoutClaimedAt: true,
      payoutFirstClaimedAt: true, createdAt: true, payoutTokenContract: true, payoutTokenDecimals: true },
  });
  let tenant: Tenant | null | undefined; // lazily loaded, only for on-chain probes
  const won: ClaimedPayout[] = [];
  for (const c of candidates) {
    if (!c.network || !c.toAddress) continue;
    // **币与小数位一律读单据上钉住的**,不读 `networkConfig().payoutToken`
    //(第二轮盘点 #1:那个值是后台一个单选按钮,单子在队列里躺着时会被人改)。
    // 钉不到就**不派单**:回落到全局配置等于把洞留着,而漏派一笔的代价是它停在队列里
    // 等人看 —— 比按错的币发出去小得多。
    if (!c.payoutTokenContract || c.payoutTokenDecimals == null) {
      await noteMissingPinnedToken(c.id, tenantId);
      continue;
    }
    const meta = (c.metadata as Record<string, unknown>) ?? {};
    const netCents = meta.netCents ? BigInt(meta.netCents as string) : c.amount;
    const netBaseUnits = payoutBaseUnits(netCents, c.payoutTokenDecimals);

    // Double-pay guard for STALE re-claims: a previously-claimed QUEUED payout means a
    // signer may have broadcast then crashed/lost the report before markPayoutSent.
    // Before re-broadcasting, probe the chain — if the payout already went out, recover
    // its txHash and mark SENT instead of paying twice. (Fresh, never-claimed payouts
    // skip this — no chain call on the normal path.)
    if (c.payoutClaimedAt) {
      if (tenant === undefined) tenant = await tenantById(tenantId);
      const outcome: ProbeOutcome = tenant
        ? await findExistingPayoutTx({
          tenant, network: c.network, toAddress: c.toAddress, netBaseUnits,
          tokenContract: c.payoutTokenContract,
          // 时间下限锚在**首次领取**(验收 D1):release 把 payoutClaimedAt 写成哨兵(1970),
          // 拿它当下限等于没有下限 —— 上一版正是这么写的。历史行退到 createdAt。
          sinceMs: (c.payoutFirstClaimedAt ?? c.createdAt).getTime(),
        }).catch(probeUnknown)
        : { kind: 'unknown', why: '租户不存在' };
      // 认领前查占用:已是别的单的付款 → 不是这一单的。**只认等额**(PRD payout-disputed §3.6):
      // 签名器按净额原样转账,把金额不等的转账认成本单付款,正是 2026-09-03 两次误认领的形态。
      const taken = await takenHashSet(tenantId, candidateHashes(outcome), c.id);
      const d = decideProbe(outcome, netBaseUnits, (h) => taken.has(txKey(h)), 'claim');
      const skipped = firstTaken(outcome, taken);
      if (skipped && d.action !== 'recover') await logPayoutRecoverSkipped(c.id, tenantId, skipped);
      if (d.action === 'recover') {
        const existingTx = d.txHash;
        // 这里**不许再吞异常**(2026-08-12 盘点查出):钱已经在链上了,回报失败
        // 意味着单子会永远停在「排队中」而没有任何信号。留痕 + 继续跳过签名器
        // (绝不能因为回报失败就再广播一次 —— 那是双付)。
        await markPayoutSent({ transactionId: c.id, tenantId, isPlatform: true, txHash: existingTx, actorLabel: 'recover:onchain-probe' })
          .catch((e) => logPayoutRecoveryFailure(c.id, tenantId, existingTx, e));
        continue; // recovered — do NOT hand to signer
      }
      // 查不了 → **这一轮不派**(PRD payout-disputed §3.6):原来当成没找到直接交签名器,
      // 它若其实已经广播过,就是同一笔付两次。钱卡着比双付好;原因写在单子上。
      if (d.action === 'refuseUnknown') {
        await noteProbeHold(c.id, tenantId, d.why);
        continue;
      }
    }

    // Atomic claim: only one signer wins this row.
    const claim = await prisma.transaction.updateMany({
      where: { id: c.id, payoutStatus: 'QUEUED', OR: staleOr },
      data: { payoutClaimedAt: now },
    });
    if (claim.count !== 1) continue;
    // 首次领取时刻只写一次(为空才写);release 只动 payoutClaimedAt,重新打款也不清它。
    await prisma.transaction.updateMany({ where: { id: c.id, payoutFirstClaimedAt: null }, data: { payoutFirstClaimedAt: now } });
    if (tenant === undefined) tenant = await tenantById(tenantId); // rpcUrl 下发需要租户 config
    won.push({
      id: c.id, network: c.network, tokenContract: c.payoutTokenContract, tokenDecimals: c.payoutTokenDecimals,
      toAddress: c.toAddress, amountBaseUnits: netBaseUnits.toString(), netUsdDisplayOnly: Number(netCents) / 100,
      rpcUrl: (tenant ? tenantRpcUrl(tenant, c.network) : null) || networkConfig(c.network).rpcUrl || null,
    });
  }
  return won;
}

// Signer couldn't broadcast (transient: gas/nonce) → release the claim so it can
// be retried. Does NOT refund (refund is only via failPayout / watcher).
//
// Release to a STALE SENTINEL (epoch), not null: the payout becomes immediately
// re-claimable (matches the stale OR in claimQueuedPayouts) BUT payoutClaimedAt
// stays truthy, so the double-pay chain probe in claimQueuedPayouts / failPayout
// (both gated on `payoutClaimedAt` being set) still fires on the next attempt.
// Clearing it to null would erase the "has ever been claimed" evidence — and
// "release" is exactly the case where a signer that already broadcast can't be
// sure the tx went out, which is what the probe exists to catch. (WD-1)
const RELEASED_CLAIM_SENTINEL = new Date(0);
export async function releasePayoutClaim(id: string, tenantId: string, reason?: string): Promise<boolean> {
  // 计次 + 退避 + 判死(PRD 2026-09-03 payout-reliability)。
  // **原子性靠 claimedAt 旧值做条件**(S1):两轮同时 release 同一单时,第二个的
  // updateMany 条件对不上(claimedAt 已被第一个改成哨兵)→ count=0,不双计。
  const row = await prisma.transaction.findFirst({
    where: { id, tenantId, payoutStatus: 'QUEUED' },
    select: { payoutAttempts: true, payoutClaimedAt: true, metadata: true },
  });
  if (!row) return false;
  const { attempts, stalled, retryAt } = releaseOutcome(row.payoutAttempts, Date.now());
  const note = sanitizeReleaseReason(reason);
  const meta = (row.metadata as Record<string, unknown>) ?? {};
  const r = await prisma.transaction.updateMany({
    where: { id, tenantId, payoutStatus: 'QUEUED', payoutClaimedAt: row.payoutClaimedAt },
    data: {
      payoutClaimedAt: RELEASED_CLAIM_SENTINEL,
      payoutAttempts: attempts,
      payoutRetryAt: retryAt,
      ...(stalled ? { payoutStatus: 'STALLED' as const } : {}),
      metadata: { ...meta, payoutFailNote: note, payoutFailAt: new Date().toISOString() } as never,
    },
  });
  if (r.count === 1 && stalled) {
    await prisma.auditLog.create({
      data: {
        tenantId, actorLabel: 'M2 signer', action: 'payout.stalled', targetType: 'transaction', targetId: id,
        metadata: { attempts, reason: note, note: '广播前失败重试耗尽 —— 钱未动、未退款,等运营在提现审核页「重新打款」或退回' },
      },
    }).catch(() => {});
  }
  return r.count === 1;
}

/**
 * 运营手动恢复一笔 STALLED 单(§3.4)。只是把它送回队列(计次清零)——
 * 之后走**全部既有闸**(领取原子、防双付探针、余额预检),不是强制发。
 */
export async function retryStalledPayout(args: {
  transactionId: string; tenantId: string; isPlatform: boolean; actorLabel: string; ip?: string;
}): Promise<void> {
  const row = await prisma.transaction.findUnique({
    where: { id: args.transactionId },
    select: { type: true, tenantId: true, payoutStatus: true, payoutAttempts: true, metadata: true },
  });
  if (!row || row.type !== 'WITHDRAWAL') throw new WithdrawalError('提现单不存在');
  if (!args.isPlatform && row.tenantId !== args.tenantId) throw new WithdrawalError('无权操作');
  const r = await prisma.transaction.updateMany({
    where: { id: args.transactionId, payoutStatus: 'STALLED' },
    data: { payoutStatus: 'QUEUED', payoutAttempts: 0, payoutRetryAt: null },
  });
  if (r.count !== 1) throw new WithdrawalError('该单不在「打款失败·待处理」状态');
  const meta = (row.metadata as Record<string, unknown>) ?? {};
  await prisma.auditLog.create({
    data: {
      tenantId: row.tenantId, actorLabel: args.actorLabel, action: 'payout.retry', targetType: 'transaction', targetId: args.transactionId,
      metadata: { previousAttempts: row.payoutAttempts, lastFailNote: (meta.payoutFailNote as string) ?? null }, ip: args.ip,
    },
  });
}

// ---- 打款存疑·待核实(PRD 2026-09-11 payout-disputed)-----------------------
//
// 起因:本机一笔 $33 提现被超时重领前的探针挂上了另一笔已到账提现的交易哈希,之后出款监听
// 每 15 秒用那条转账去确认它、每次撞唯一约束、每次建一条高危告警 —— 九天 23,604 条,单子永远
// 收不了尾,后台没有任何按钮能处理它,对账页因为诊断刷新 updatedAt 一条都看不见。
//
// 这里只有「转入」一个自动动作;三个出口全部由运营点击,且除「标记已付」外都先证明再动作。
// 判定口径在 `payoutDisputeSpec.ts`(纯层,有单测),这里只取数、把结论变成动作。

/**
 * 出款监听判定「每一条对得上的转账都已确认过别的提现」时调用:SENT → DISPUTED,只做一次。
 * **不动钱、不动账本、不清哈希**(哈希是证据,也是页面上的链接)。告警只在抢到时建,且先去重。
 */
export async function markPayoutDisputed(
  transactionId: string, args: { txHash: string; logRef: string; transferBaseUnits: bigint },
): Promise<boolean> {
  const row = await prisma.transaction.findUnique({ where: { id: transactionId }, select: { type: true, tenantId: true, userId: true, metadata: true } });
  if (!row || row.type !== 'WITHDRAWAL') return false;
  // 占用方只在同租户时记下来 —— payoutLogRef 是全局唯一的,别的租户的单号不该出现在本租户的页面上。
  const holder = await prisma.transaction.findUnique({ where: { payoutLogRef: args.logRef }, select: { id: true, tenantId: true } });
  const occupierId = holder && holder.tenantId === row.tenantId ? holder.id : null;
  const meta = (row.metadata as Record<string, unknown>) ?? {};
  const now = new Date().toISOString();
  const note = `记录的打款哈希已是另一笔提现${occupierId ? `(${occupierId.slice(0, 8)})` : ''}的付款 —— 这笔提现没有属于自己的链上付款证据,请在提现审核页核实处理`;
  const r = await prisma.transaction.updateMany({
    where: { id: transactionId, payoutStatus: 'SENT', txHash: args.txHash },
    data: {
      payoutStatus: 'DISPUTED',
      metadata: {
        ...meta, disputedWith: occupierId, disputedLogRef: args.logRef, disputedTransferBaseUnits: args.transferBaseUnits.toString(),
        disputedAt: now, payoutCheckNote: note, payoutCheckAt: now,
      } as never,
    },
  });
  if (r.count !== 1) return false;
  await prisma.auditLog.create({
    data: {
      tenantId: row.tenantId, actorLabel: '出款监听', action: 'payout.disputed', targetType: 'transaction', targetId: transactionId,
      metadata: { txHash: args.txHash, logRef: args.logRef, occupierId, transferBaseUnits: args.transferBaseUnits.toString() },
    },
  }).catch(() => {});
  // 「一条转账被两笔提现争用」是疑似重复打款的味道,升成风控告警 —— **一单一条**。
  const open = await prisma.riskFlag.findFirst({
    where: { tenantId: row.tenantId, type: 'payout_transfer_contested', status: 'OPEN', detail: { path: ['transactionId'], equals: transactionId } },
    select: { id: true },
  });
  if (!open) {
    await prisma.riskFlag.create({
      data: {
        tenantId: row.tenantId, userId: row.userId, type: riskFlagType('payout_transfer_contested'), severity: 'HIGH',
        detail: { transactionId, note, txHash: args.txHash, occupierId },
      },
    }).catch(() => {});
  }
  return true;
}

/** 三个出口共用:取单 + 权限 + 状态 + 单据字段齐全。 */
async function loadDisputed(transactionId: string, tenantId: string, isPlatform: boolean) {
  const row = await prisma.transaction.findUnique({ where: { id: transactionId } });
  if (!row || row.type !== 'WITHDRAWAL') throw new WithdrawalError('提现单不存在');
  if (!isPlatform && row.tenantId !== tenantId) throw new WithdrawalError('无权操作');
  if (row.payoutStatus !== 'DISPUTED') throw new WithdrawalError(DISPUTE_MSG.notDisputed);
  if (!row.network || !row.toAddress || !row.payoutTokenContract || row.payoutTokenDecimals == null) {
    throw new WithdrawalError('单据缺少链 / 收款地址 / 出款代币,无法核对链上。请找技术');
  }
  const meta = (row.metadata as Record<string, unknown>) ?? {};
  const netCents = meta.netCents ? BigInt(meta.netCents as string) : row.amount;
  return {
    row, meta,
    network: row.network, toAddress: row.toAddress, tokenContract: row.payoutTokenContract,
    tokenDecimals: row.payoutTokenDecimals,
    tokenSymbol: typeof meta.payoutCurrency === 'string' ? meta.payoutCurrency : '',
    need: payoutBaseUnits(netCents, row.payoutTokenDecimals),
  };
}

/**
 * 「核实并退回」(PRD §3.4)。三道闸依次过,任一道不过就拒绝并说出下一步;全过才退款。
 * 账本效果与幂等键与 `failPayout` 共用(`postPayoutRefund`)。
 */
export async function refundDisputedPayout(args: {
  transactionId: string; tenantId: string; isPlatform: boolean; reason?: string; attestNoOffTreasury?: boolean;
  actorLabel: string; actorId?: string | null; ip?: string;
}): Promise<void> {
  const reason = (args.reason ?? '').trim();
  if (!reason) throw new WithdrawalError(DISPUTE_MSG.reason);
  // 系统只认得已登记出款钱包发出的转账,对别处付的款是瞎的 —— 第 ③ 道会判「明确没有」而放行。
  if (args.attestNoOffTreasury !== true) throw new WithdrawalError(DISPUTE_MSG.attest);
  const { row, meta, network, toAddress, tokenContract, need } = await loadDisputed(args.transactionId, args.tenantId, args.isPlatform);
  const tenant = await tenantById(row.tenantId);
  if (!tenant) throw new WithdrawalError('租户不存在');

  // ① 占用方仍在:记录的哈希在本租户另一笔「已到账」提现上。
  const occ = row.txHash
    ? await prisma.transaction.findFirst({
      where: {
        tenantId: row.tenantId, type: 'WITHDRAWAL', id: { not: row.id }, payoutStatus: 'CONFIRMED',
        payoutLogRef: { startsWith: `${network}:${row.txHash}:`, mode: 'insensitive' },
      },
      select: { id: true, userId: true, toAddress: true, amount: true, metadata: true, payoutTokenContract: true, payoutTokenDecimals: true },
    })
    : null;
  if (!occ) throw new WithdrawalError(DISPUTE_MSG.occupierGone);

  // ② 这条转账是谁的(Q8)。
  const occMeta = (occ.metadata as Record<string, unknown>) ?? {};
  const occNet = occMeta.netCents ? BigInt(occMeta.netCents as string) : occ.amount;
  const ownership = transferOwnership({
    transferBaseUnits: typeof meta.disputedTransferBaseUnits === 'string' ? BigInt(meta.disputedTransferBaseUnits) : null,
    selfNeed: need,
    occupierNeed: occ.payoutTokenDecimals != null ? payoutBaseUnits(occNet, occ.payoutTokenDecimals) : null,
    sameToken: !!occ.payoutTokenContract && addrKey(network, occ.payoutTokenContract) === addrKey(network, tokenContract),
    sameUser: occ.userId === row.userId,
    sameAddress: !!occ.toAddress && addrKey(network, occ.toAddress) === addrKey(network, toAddress),
  });
  if (ownership === 'self') throw new WithdrawalError(DISPUTE_MSG.self);
  if (ownership === 'unclear') throw new WithdrawalError(DISPUTE_MSG.unclear);

  // ③ 本单没有别的付款:「不少于」就算候选,查不了一律拒绝。
  const outcome = await findExistingPayoutTx({
    tenant, network, toAddress, netBaseUnits: need, tokenContract,
    sinceMs: (row.payoutFirstClaimedAt ?? row.createdAt).getTime(),
  }).catch(probeUnknown);
  const taken = await takenHashSet(row.tenantId, candidateHashes(outcome), row.id);
  const d = decideProbe(outcome, need, (h) => taken.has(txKey(h)), 'disputeRefund');
  if (d.action === 'refuseCandidate') throw new PayoutCandidateError(DISPUTE_MSG.candidate(d.txHash), d.txHash);
  if (d.action === 'refuseUnknown') throw new WithdrawalError(DISPUTE_MSG.unknown(d.why));

  const now = new Date().toISOString();
  await prisma.$transaction(async (tx) => {
    const claim = await tx.transaction.updateMany({
      where: { id: row.id, payoutStatus: 'DISPUTED' },
      data: {
        payoutStatus: 'FAILED', status: 'CANCELLED', payoutError: reason, txHash: null,
        metadata: { ...meta, disputedTxHash: row.txHash, payoutCheckNote: null, disputeResolution: { kind: 'refund', by: args.actorLabel, at: now, reason, ownership, occupierId: occ.id } } as never,
      },
    });
    if (claim.count !== 1) throw new WithdrawalError(DISPUTE_MSG.notDisputed);
    await postPayoutRefund(tx, row);
    const closedFlags = await closeContestedFlags(tx, row.tenantId, row.id, args.actorId ?? null, `随提现 ${row.id.slice(0, 8)} 核实退回一并关闭`);
    await tx.auditLog.create({
      data: {
        tenantId: row.tenantId, actorLabel: args.actorLabel, action: 'payout.dispute.refund', targetType: 'transaction', targetId: row.id,
        metadata: { reason, attestNoOffTreasury: true, recordedTxHash: row.txHash, occupierId: occ.id, ownership, probe: 'none', closedFlags },
        ip: args.ip,
      },
    });
  });
  emitWithdrawResolved({ tenantId: row.tenantId, userId: row.userId, outcome: 'FAILED', usdCents: row.amount, network });
}

/** 新哈希的链上内容核对,「核实已打款」与「标记已付」共用。返回对得上的那些转账。 */
async function verifyManualTransfer(
  d: Awaited<ReturnType<typeof loadDisputed>>, tenant: Tenant, txHash: string, opts: { requireTreasury: boolean; requireConfirmations: boolean },
) {
  const family = familyOf(d.network) as TxHashFamily;
  if (!isValidTxHash(txHash, family)) throw new WithdrawalError(`txHash 格式不正确 —— 需要${TX_HASH_SHAPE[family].hint}`);
  if (await payoutTxHashTakenByOther(d.row.tenantId, txHash, d.row.id)) throw new WithdrawalError(DISPUTE_MSG.hashTaken);
  if (d.row.txHash && txKey(d.row.txHash) === txKey(txHash)) throw new WithdrawalError(DISPUTE_MSG.logRefTaken);
  const read = await readPayoutTx(tenant, d.network, txHash);
  if (read.kind === 'unknown') throw new WithdrawalError(DISPUTE_MSG.unknown(read.why));
  if (read.kind === 'not_mined') throw new WithdrawalError(DISPUTE_MSG.notMined);
  if (read.kind === 'reverted') throw new WithdrawalError(DISPUTE_MSG.reverted);
  const need = networkConfig(d.network).confirmations;
  if (opts.requireConfirmations && read.confirmations < need) throw new WithdrawalError(DISPUTE_MSG.unconfirmed(read.confirmations, need));
  const to = addrKey(d.network, d.toAddress);
  const token = addrKey(d.network, d.tokenContract);
  if (!to || !token) throw new WithdrawalError('单据上的收款地址或出款代币认不出来,无法核对链上。请找技术');
  const want = { token, to, minBaseUnits: d.need };
  // 对不上时说出是哪一项(关卡验收 R-2);口径与收窄顺序的理由在纯层。
  const off = explainPayoutMismatch(read.transfers, want);
  if (off) {
    const fmt = (b: bigint) => `${formatBaseUnits(b, d.tokenDecimals)}${d.tokenSymbol ? ` ${d.tokenSymbol}` : ''}`;
    throw new WithdrawalError(DISPUTE_MSG.mismatch(mismatchWhat(off, fmt, d.need)));
  }
  const content = matchPayoutTransfers(read.transfers, want);
  if (!opts.requireTreasury) return content;
  const fromOk = matchPayoutTransfers(content, { ...want, fromSet: treasuryKeys(tenant, d.network) });
  if (fromOk.length === 0) throw new WithdrawalError(DISPUTE_MSG.notTreasury);
  return fromOk;
}

/**
 * 「核实已打款」(PRD §3.5,Q7):运营指出真实付款的那笔交易。当场查链(**必须是金库发出**),
 * 对得上就放回「已广播」,由出款监听按常规再核一次并到账。运营不能凭一个按钮宣布「已付」。
 */
export async function repointDisputedPayout(args: {
  transactionId: string; tenantId: string; isPlatform: boolean; txHash: string; reason?: string; actorLabel: string; ip?: string;
}): Promise<void> {
  const reason = (args.reason ?? '').trim();
  if (!reason) throw new WithdrawalError(DISPUTE_MSG.reason);
  const d = await loadDisputed(args.transactionId, args.tenantId, args.isPlatform);
  const tenant = await tenantById(d.row.tenantId);
  if (!tenant) throw new WithdrawalError('租户不存在');
  const txHash = args.txHash.trim();
  // 确认数不够也放行 —— 单子回到「已广播」由监听等,不在按钮里等(PRD §3.5)。
  await verifyManualTransfer(d, tenant, txHash, { requireTreasury: true, requireConfirmations: false });
  const now = new Date().toISOString();
  const r = await prisma.transaction.updateMany({
    where: { id: d.row.id, payoutStatus: 'DISPUTED' },
    data: {
      payoutStatus: 'SENT', txHash,
      metadata: { ...d.meta, disputedTxHash: d.row.txHash, payoutCheckNote: null, disputeResolution: { kind: 'repoint', by: args.actorLabel, at: now, reason, txHash } } as never,
    },
  });
  if (r.count !== 1) throw new WithdrawalError(DISPUTE_MSG.notDisputed);
  await prisma.auditLog.create({
    data: {
      tenantId: d.row.tenantId, actorLabel: args.actorLabel, action: 'payout.dispute.repoint', targetType: 'transaction', targetId: d.row.id,
      metadata: { reason, fromTxHash: d.row.txHash, toTxHash: txHash }, ip: args.ip,
    },
  });
}

/**
 * 「标记已付」(PRD §3.5b,Q9):登记付款证明后直接结为已到账,**不走审批**(PO 2026-09-11)。
 * 账本不动 —— 钱在申请提现时已离开玩家余额。链上方式当场核对(发出方不限)并绑定凭证;
 * 链下方式无法核对,证明字段一律必填。错标的代价由玩家承担,控制只在留痕(标签 / 详情 / 审计)。
 */
export async function markDisputedPaid(args: {
  transactionId: string; tenantId: string; isPlatform: boolean; proof: ManualPayoutProof;
  actorLabel: string; actorId?: string | null; ip?: string;
}): Promise<void> {
  const problems = proofProblems(args.proof, Date.now());
  if (problems.length) throw new WithdrawalError(`付款证明缺少:${problems.join('、')}`);
  const d = await loadDisputed(args.transactionId, args.tenantId, args.isPlatform);
  let bind: { txHash: string; logRef: string } | null = null;
  if (args.proof.method === 'onchain') {
    const tenant = await tenantById(d.row.tenantId);
    if (!tenant) throw new WithdrawalError('租户不存在');
    const txHash = args.proof.txHash.trim();
    const matches = await verifyManualTransfer(d, tenant, txHash, { requireTreasury: false, requireConfirmations: true });
    for (const m of matches) {
      const logRef = `${d.network}:${txHash}:${m.logIndex}`;
      const holder = await prisma.transaction.findUnique({ where: { payoutLogRef: logRef }, select: { id: true } });
      if (!holder) { bind = { txHash, logRef }; break; }
    }
    if (!bind) throw new WithdrawalError(DISPUTE_MSG.logRefTaken);
  }
  const p = args.proof;
  const proofRecord = p.method === 'onchain'
    ? { method: 'onchain' as const, txHash: bind!.txHash, note: p.note.trim(), verified: 'onchain' as const }
    : { method: 'offchain' as const, ref: p.ref.trim(), paidAt: new Date(Date.parse(p.paidAt)).toISOString(), payer: p.payer.trim(), note: p.note.trim(), verified: 'offchain' as const };
  const now = new Date().toISOString();
  try {
    await prisma.$transaction(async (tx) => {
      const r = await tx.transaction.updateMany({
        where: { id: d.row.id, payoutStatus: 'DISPUTED' },
        data: {
          payoutStatus: 'CONFIRMED', status: 'COMPLETED', txHash: bind?.txHash ?? null, payoutLogRef: bind?.logRef ?? null,
          metadata: { ...d.meta, disputedTxHash: d.row.txHash, payoutCheckNote: null, manualPayout: { ...proofRecord, by: args.actorLabel, at: now } } as never,
        },
      });
      if (r.count !== 1) throw new WithdrawalError(DISPUTE_MSG.notDisputed);
      const closedFlags = await closeContestedFlags(tx, d.row.tenantId, d.row.id, args.actorId ?? null, `随提现 ${d.row.id.slice(0, 8)} 人工标记已付一并关闭`);
      await tx.auditLog.create({
        data: {
          tenantId: d.row.tenantId, actorLabel: args.actorLabel, action: 'payout.mark-paid', targetType: 'transaction', targetId: d.row.id,
          metadata: { proof: proofRecord, recordedTxHash: d.row.txHash, closedFlags }, ip: args.ip,
        },
      });
    });
  } catch (e) {
    // 两个人同时拿同一条转账去证明两笔:唯一约束让后到的那一笔整体回滚。
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new WithdrawalError(DISPUTE_MSG.logRefTaken);
    throw e;
  }
  // 玩家端不说「链上确认」—— 链下付款没有链上确认可言。
  await sendToTenantUsers({ tenantId: d.row.tenantId, senderLabel: '提现', title: '提现已完成打款', body: `您的提现 ${fromMinorUnits(d.row.amount, ACCOUNT_CURRENCY)} USD 已完成打款。`, targetUserId: d.row.userId }).catch(() => {});
  emitWithdrawResolved({ tenantId: d.row.tenantId, userId: d.row.userId, outcome: 'PAID', usdCents: d.row.amount, network: d.network });
}
