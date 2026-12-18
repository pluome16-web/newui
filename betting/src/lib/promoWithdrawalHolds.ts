import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { DomainError } from './domainError';
import {
  HOLD_KINDS, DEFAULT_REVIEW_DAYS, holdVerdict, operatorReason, playerBlockMessage, playerHoldLine,
  requiredWagerCents,
  type HoldFacts, type HoldKind, type WithdrawalBlockSpec,
} from './promoWithdrawalSpec';
// 「他充过值没有」的口径单源(批 4)—— 与条件字段 `player.depositedEver` 同一个函数。
import { hasDepositedEver } from './promoPlayerContext';
import { pushVoidBetSinceCents } from './pushVoidRead';

type Tx = Prisma.TransactionClient;

// 出款条件义务的**落地层**(PRD `2026-09-11-promo-block-builder` 批 2)。
// 判定口径全在纯层 `promoWithdrawalSpec.ts`(有单测喂真实值跑);这里只负责查库与写库。
//
// ── 三条硬口径 ──────────────────────────────────────────────────────────────
// ① **建义务与发钱同一个事务**。分两次写的形态是「钱发出去了、义务没建成」——
//    而那正是这批要防的事(玩家拿了钱、条件凭空消失),且账目全对、零报错。
// ② **重投同一笔奖励不许叠义务**。锚是 `(tenantId, grantKey, kind)` 的唯一约束,
//    写入用 `createMany({ skipDuplicates })` —— **不用 create + 捕获唯一冲突**:
//    事务内的唯一冲突会 ABORT 整个事务(ADR-21 约束 1),那会把一笔已经记账的发放一起回滚。
// ③ **判定只读、不写**。提现那一刻不去「顺手把满足了的义务标成 CLEARED」——
//    写操作会把一条只读判定变成一条要加锁的路径,而提现路径上已经有两把锁了。
//    清理由 `promo-holds-sweep` 这个定时任务做;判定本身**按现值现算**,
//    所以任务停摆也不会让谁多背一天义务(纯层 `holdVerdict` 里写了这条理由)。

export interface HoldRow {
  id: string;
  kind: HoldKind;
  status: string;
  ruleId: string;
  ruleName: string;
  bonusGrantId: string | null;
  requiredCents: bigint | null;
  countFrom: Date | null;
  opensAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
}

// ── 建 ──────────────────────────────────────────────────────────────────────

/**
 * 发一笔奖励时,按这条活动的出款条件给玩家建义务。**必须在发钱的同一个事务里调**。
 *
 * `basisCents` 由调用方按 `spec.withdrawal.wagering.basis` 备好:
 *   · `BONUS`               = 这笔奖励的金额
 *   · `DEPOSIT_PLUS_BONUS`  = 触发它的那笔充值 + 奖励金额(只有充值触发算得出来,zod 已挡)
 * **不在这里现算** —— 充值金额只有执行器手上有,这一层拿不到,硬要拿就得再查一次库。
 */
export async function createHoldsInTx(tx: Tx, args: {
  tenantId: string;
  userId: string;
  ruleId: string;
  ruleName: string;
  /** 发放的幂等锚(`RewardGrant.idempotencyKey`)—— 重投同一笔不许再建一行。 */
  grantKey: string;
  bonusGrantId?: string | null;
  withdrawal: WithdrawalBlockSpec | undefined;
  /** 打码档的基数(最小单位)。没有出款打码条件时可以不给。 */
  basisCents?: bigint;
  now?: Date;
}): Promise<number> {
  const w = args.withdrawal;
  if (!w) return 0;
  const now = args.now ?? new Date();
  const base = {
    tenantId: args.tenantId, userId: args.userId,
    ruleId: args.ruleId, ruleName: args.ruleName,
    grantKey: args.grantKey, bonusGrantId: args.bonusGrantId ?? null,
  };
  const rows: Prisma.PromoWithdrawalHoldCreateManyInput[] = [];

  if (w.review) {
    rows.push({
      ...base, kind: 'review',
      expiresAt: new Date(now.getTime() + Math.max(1, w.review.days) * 86_400_000),
    });
  }
  if (w.wagering) {
    const required = requiredWagerCents(args.basisCents ?? 0n, w.wagering.multiplier);
    // **基数算成 0 就不建这一行**。建一行 `required = 0` 的义务等于建了一条永远满足的义务:
    // 它会出现在玩家的「出款条件」里、写着「还需投注 $0.00」,而那句话毫无意义。
    // (真正该防的「基数取不到」已经由 zod 的触发闸堵死,这里是第二道。)
    if (required > 0n) {
      rows.push({ ...base, kind: 'wagering', requiredCents: required, countFrom: now });
    }
  }
  if (w.timeLock) {
    rows.push({
      ...base, kind: 'timeLock',
      opensAt: new Date(now.getTime() + Math.max(1, w.timeLock.hours) * 3_600_000),
    });
  }
  // 「先充一笔」(批 4):**没有任何参数列** —— 判定要的事实(他充过没有)是
  // 求值那一刻现算的,不是发放时的快照。把它快照下来的形态是玩家后来真的充了值,
  // 而那一行还写着「没充过」,于是他永远提不出钱(而运营在后台看不出为什么)。
  if (w.depositFirst) {
    rows.push({ ...base, kind: 'depositFirst' });
  }
  if (rows.length === 0) return 0;
  // `skipDuplicates`:重投/重试撞唯一约束时**静默跳过**,而不是抛 —— 见文件头口径②。
  const r = await tx.promoWithdrawalHold.createMany({ data: rows, skipDuplicates: true });
  return r.count;
}

// ── 读 ──────────────────────────────────────────────────────────────────────

/** 这个玩家还开着的义务。**唯一的热查询**,走 `(tenantId, userId, status)` 索引。 */
export async function openHoldsOf(tenantId: string, userId: string, client?: Tx): Promise<HoldRow[]> {
  const db = client ?? prisma;
  const rows = await db.promoWithdrawalHold.findMany({
    where: { tenantId, userId, status: 'OPEN' },
    orderBy: { createdAt: 'asc' },
  });
  return rows.map(toRow);
}

function toRow(r: {
  id: string; kind: string; status: string; ruleId: string; ruleName: string;
  bonusGrantId: string | null; requiredCents: bigint | null; countFrom: Date | null;
  opensAt: Date | null; expiresAt: Date | null; createdAt: Date;
}): HoldRow {
  return {
    id: r.id, kind: (HOLD_KINDS as readonly string[]).includes(r.kind) ? (r.kind as HoldKind) : ('review' as HoldKind),
    status: r.status, ruleId: r.ruleId, ruleName: r.ruleName, bonusGrantId: r.bonusGrantId,
    requiredCents: r.requiredCents, countFrom: r.countFrom, opensAt: r.opensAt,
    expiresAt: r.expiresAt, createdAt: r.createdAt,
  };
}

/**
 * 玩家从某一刻起的**真金投注累计**(最小单位)。
 *
 * ⚠️ **这是「按营业额聚合」的又一个消费方**(`change-map.md` 那一行):新增任何一张
 * 营业额来源表,必须回来加进这三条 —— 漏了的形态是「那个品类的注不算进出款打码」,
 * 玩家怎么打都打不完,而账目全对、零报错。
 *
 * 口径与 VIP 经验那条一致:自研局按 `createdAt`、三方注按 `type='BET'`、
 * 六合彩按结算口径(WON/LOST,`settledAt`)。**不减退款** —— 与奖金打码的
 * `reverseWagering` 不同:那边有逐笔锚可退,这里是区间聚合,退款行本身
 * (`ProviderTransaction` 的退款类型)不在 `BET` 里,所以不需要再减一次。
 *
 * **按单个玩家查**,三条都走 `(tenantId, userId, …)` 索引 —— 这条查询长在提现路径上,
 * 而提现是低频动作;放在下注路径上逐笔累加才是真正贵的那种写法。
 */
export async function turnoverSinceCents(tenantId: string, userId: string, since: Date): Promise<bigint> {
  const [inhouse, provider, lottery, pushVoid] = await Promise.all([
    prisma.gameRound.aggregate({
      _sum: { betAmount: true },
      where: { tenantId, userId, status: 'SETTLED', createdAt: { gte: since } },
    }),
    prisma.providerTransaction.aggregate({
      _sum: { amount: true },
      where: { tenantId, userId, type: 'BET', createdAt: { gte: since } },
    }),
    prisma.lotteryBet.aggregate({
      _sum: { amountCents: true },
      where: { tenantId, userId, status: { in: ['WON', 'LOST'] }, settledAt: { gte: since } },
    }),
    // 和局退本的局不算流水(PRD 2026-10-11-live-push-void)。这里本来就不减 REFUND,所以扣认定时的原始下注额。
    pushVoidBetSinceCents(tenantId, userId, since),
  ]);
  const total = (inhouse._sum.betAmount ?? 0n) + (provider._sum.amount ?? 0n) + (lottery._sum.amountCents ?? 0n) - pushVoid;
  return total > 0n ? total : 0n;
}

export interface HoldEvaluation {
  /** 硬挡:第一条挡住的义务给出的玩家可见理由。null = 不挡。 */
  blockMessage: string | null;
  /** 这笔提现要不要人工稽核,以及为什么(可能有多条活动同时要求)。 */
  review: Array<{ holdId: string; ruleId: string; ruleName: string; reason: string }>;
  /** 逐条判定后的明细(给运营界面与玩家页用)。 */
  rows: Array<HoldRow & { blocking: boolean; line: string | null }>;
}

/**
 * 这个玩家此刻的出款条件是什么结论。**只读**。
 *
 * 打码档要拿投注累计,所以**只在真的有打码义务时**才发那三条聚合查询 ——
 * 绝大多数玩家一条义务都没有,那时这个函数只发一条 `openHolds` 查询。
 */
export async function evaluateHolds(args: {
  tenantId: string; userId: string; tzOffsetMin: number; now?: Date; client?: Tx;
}): Promise<HoldEvaluation> {
  const now = args.now ?? new Date();
  const holds = await openHoldsOf(args.tenantId, args.userId, args.client);
  if (holds.length === 0) return { blockMessage: null, review: [], rows: [] };

  // 打码档按**最早的那个 countFrom** 算一次总量,再逐条比 —— 每条各查一次的话,
  // 一个背了三条打码义务的玩家提现要发九条聚合查询。
  const wagering = holds.filter((h) => h.kind === 'wagering' && h.countFrom);
  let turnoverFrom: Date | null = null;
  let turnover = 0n;
  if (wagering.length > 0) {
    turnoverFrom = wagering.reduce<Date>((a, h) => (h.countFrom! < a ? h.countFrom! : a), wagering[0].countFrom!);
    turnover = await turnoverSinceCents(args.tenantId, args.userId, turnoverFrom);
  }
  // 「先充一笔」也是**只在真有这类义务时才查**(与打码那三条聚合同一条处理)——
  // 绝大多数玩家一条义务都没有,那时这个函数仍然只发一条 `openHolds` 查询。
  // 查一次给全部同类义务用:一个玩家同时背两条「先充一笔」时不该查两遍。
  const hasDepositFirst = holds.some((h) => h.kind === 'depositFirst');
  const deposited = hasDepositFirst ? await hasDepositedEver(args.tenantId, args.userId) : undefined;

  const rows: HoldEvaluation['rows'] = [];
  const review: HoldEvaluation['review'] = [];
  let blockMessage: string | null = null;

  for (const h of holds) {
    // 每条义务只算**它自己那段窗口**内的投注:总量是从最早那条起算的,
    // 晚建的那条不该白拿前面那段的流水。差值按各自的 countFrom 现减。
    const facts: HoldFacts = {
      kind: h.kind, status: h.status as HoldFacts['status'],
      requiredCents: h.requiredCents, opensAt: h.opensAt, expiresAt: h.expiresAt,
      hasDeposited: h.kind === 'depositFirst' ? deposited : undefined,
      turnoverCents: h.kind === 'wagering' && h.countFrom && turnoverFrom
        ? (h.countFrom.getTime() === turnoverFrom.getTime()
          ? turnover
          : await turnoverSinceCents(args.tenantId, args.userId, h.countFrom))
        : null,
    };
    const v = holdVerdict(facts, now);
    const line = playerHoldLine(facts, h.ruleName, args.tzOffsetMin, now);
    rows.push({ ...h, blocking: v.blocking, line });
    if (v.blocking && !blockMessage) blockMessage = playerBlockMessage(v, h.ruleName, args.tzOffsetMin);
    if (!v.blocking && v.why === 'review') {
      review.push({ holdId: h.id, ruleId: h.ruleId, ruleName: h.ruleName, reason: operatorReason(h.ruleName) });
    }
  }
  return { blockMessage, review, rows };
}

// ── 写(清理 / 解除)──────────────────────────────────────────────────────────

/**
 * 把已经满足 / 已到期的义务落成终态。**由定时任务调,不在提现路径上调** ——
 * 判定本身按现值现算(见文件头口径③),所以这个任务只影响「界面上看起来干不干净」,
 * 不影响放不放行。停摆不会让任何人多背一天义务。
 */
export async function sweepHolds(now = new Date()): Promise<{ cleared: number; expired: number; scanned: number; truncated: boolean }> {
  // 时间锁到点、稽核义务到期:两条纯按时间判,直接批量更新。
  const [lock, review] = await Promise.all([
    prisma.promoWithdrawalHold.updateMany({
      where: { status: 'OPEN', kind: 'timeLock', opensAt: { lte: now } },
      data: { status: 'CLEARED', clearedAt: now },
    }),
    prisma.promoWithdrawalHold.updateMany({
      where: { status: 'OPEN', kind: 'review', expiresAt: { lte: now } },
      data: { status: 'EXPIRED', clearedAt: now },
    }),
  ]);
  // 打码档要按人算投注,逐个判。**跨租户扫**(定时任务本来就该扫全平台),
  // 已在 `crossTenantSweeps.ts` 登记。
  //
  // ⚠️ **游标分批,不是 `take: 500` 一刀切**(2026-09-11 被规模守卫当场拦下)。
  // 一刀切的形态不是「慢」,是**饿死**:打不完码的那批会永久占住前 500 个位置,
  // 第 501 条起**永远轮不到**。而它不报错 —— 那几条义务就一直挂着,
  // 玩家明明打够了码却还显示「还需投注 $X」,只有他会来吵。
  let cleared = lock.count;
  // 「先充一笔」:充过了就落终态。**与判定无关** —— `holdVerdict` 每次现算,
  // 任务停摆不会让谁多背一天义务(文件头口径③)。这一段只让界面干净。
  // 逐个玩家查一次「充过没有」会把一轮变成几千次往返,所以反过来:
  // 先把还开着的那批义务按玩家去重,再一次 `findMany` 把充过值的玩家捞出来。
  cleared += await sweepDepositFirst(now);
  let cursor: string | undefined;
  let scanned = 0;
  for (;;) {
    const page = await prisma.promoWithdrawalHold.findMany({
      where: { status: 'OPEN', kind: 'wagering' },
      select: { id: true, tenantId: true, userId: true, requiredCents: true, countFrom: true },
      orderBy: { id: 'asc' },
      take: SWEEP_PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (page.length === 0) break;
    for (const h of page) {
      if (!h.countFrom || !h.requiredCents) continue;
      const done = await turnoverSinceCents(h.tenantId, h.userId, h.countFrom);
      if (done < h.requiredCents) continue;
      const r = await prisma.promoWithdrawalHold.updateMany({
        where: { id: h.id, status: 'OPEN' },
        data: { status: 'CLEARED', clearedAt: now },
      });
      cleared += r.count;
    }
    scanned += page.length;
    cursor = page[page.length - 1].id;
    // 安全上界:一轮最多看这么多条,**超了要留信号**而不是静默停下 ——
    // 静默停下就又回到了「后面那批永远轮不到」,只是换了个理由。
    if (page.length < SWEEP_PAGE || scanned >= SWEEP_MAX) break;
  }
  return { cleared, expired: review.count, scanned, truncated: scanned >= SWEEP_MAX };
}

/**
 * 「先充一笔」义务的落终态(批 4)。**游标分批**,与打码那一支同一条理由:
 * 一刀切会让永远不充值的那批人永久占住前 N 个位置,后面的永远轮不到。
 */
async function sweepDepositFirst(now: Date): Promise<number> {
  let cleared = 0;
  let cursor: string | undefined;
  let scanned = 0;
  for (;;) {
    const page = await prisma.promoWithdrawalHold.findMany({
      where: { status: 'OPEN', kind: 'depositFirst' },
      select: { id: true, tenantId: true, userId: true },
      orderBy: { id: 'asc' },
      take: SWEEP_PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (page.length === 0) break;
    // 一页里按 (租户, 玩家) 去重后一次查回「谁充过值」—— 逐条查的形态是一页 500 次往返。
    const byTenant = new Map<string, Set<string>>();
    for (const h of page) {
      const set = byTenant.get(h.tenantId) ?? new Set<string>();
      set.add(h.userId);
      byTenant.set(h.tenantId, set);
    }
    const okUsers = new Set<string>();
    for (const [tenantId, users] of byTenant) {
      const rows = await prisma.depositOrder.findMany({
        where: { tenantId, userId: { in: [...users] }, status: 'CREDITED' },
        select: { userId: true }, distinct: ['userId'],
      });
      for (const r of rows) okUsers.add(`${tenantId}|${r.userId}`);
    }
    for (const h of page) {
      if (!okUsers.has(`${h.tenantId}|${h.userId}`)) continue;
      const r = await prisma.promoWithdrawalHold.updateMany({
        where: { id: h.id, status: 'OPEN' },
        data: { status: 'CLEARED', clearedAt: now },
      });
      cleared += r.count;
    }
    scanned += page.length;
    cursor = page[page.length - 1].id;
    if (page.length < SWEEP_PAGE || scanned >= SWEEP_MAX) break;
  }
  return cleared;
}

/** 一页多少条。与 VIP 俸禄那几个 sweep 同一个数(500),没有特别理由要不一样。 */
const SWEEP_PAGE = 500;
/** 一轮最多看多少条。到顶要在返回值里说出来 —— 调度器据它标黄(见 `cronDegraded`)。 */
const SWEEP_MAX = 20_000;

/** 业务拒绝(不是内部异常)—— 继承 `DomainError` 才会被接口层翻成 400 + 原因,
 *  裸 `Error` 会变成「服务器错误,请稍后重试」,而真实原因被吞掉(见 admin-design 规范)。 */
export class PromoHoldError extends DomainError {}

/**
 * 运营解除一条义务。**原因必填**(服务端校验,含纯空白)——
 * 这是一个把钱放出去的动作,事后追责唯一能问的就是它。
 */
export async function releaseHold(args: {
  tenantId: string; holdId: string; operatorLabel: string; reason: string;
}): Promise<HoldRow> {
  const reason = args.reason.trim();
  if (!reason) throw new PromoHoldError('解除原因必须填写 —— 这是把钱放出去的动作,事后要能查到为什么');
  // 条件更新抢占:并发两次解除只有一次生效(与提现审核的 updateMany 同一手法)。
  const r = await prisma.promoWithdrawalHold.updateMany({
    where: { id: args.holdId, tenantId: args.tenantId, status: 'OPEN' },
    data: { status: 'RELEASED', clearedAt: new Date(), releasedBy: args.operatorLabel, releaseReason: reason },
  });
  if (r.count === 0) throw new PromoHoldError('这条出款条件不存在,或者已经不再生效了');
  const row = await prisma.promoWithdrawalHold.findFirst({ where: { id: args.holdId, tenantId: args.tenantId } });
  if (!row) throw new PromoHoldError('这条出款条件不存在');
  return toRow(row);
}

/** 某个玩家的全部义务(含已清的)—— 用户 360 抽屉那一列。 */
export async function listHoldsForUser(tenantId: string, userId: string, limit = 50): Promise<HoldRow[]> {
  const rows = await prisma.promoWithdrawalHold.findMany({
    where: { tenantId, userId },
    orderBy: { createdAt: 'desc' },
    take: limit,
  });
  return rows.map(toRow);
}

export { DEFAULT_REVIEW_DAYS };
