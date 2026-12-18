import 'server-only';
import { DomainError } from './domainError';
import { Prisma, type Account, type AccountType, type JournalType } from '@prisma/client';
import { prisma } from './prisma';
import { journalRejection, lockOrder } from './ledgerSpec';

type Tx = Prisma.TransactionClient;

/**
 * 系统账户(HOUSE / EXTERNAL,`userId = null`)的归属键哨兵值。
 *
 * 以 `@` 开头 —— cuid 与 uuid 都不可能长这样,所以它**永远撞不上真实的 userId**。
 * 存在的理由见 `schema.prisma` 里 `Account.ownerKey` 那段:唯一约束建在可空的
 * `userId` 上时,对系统账户**完全不生效**(PG 视 NULL 互不相等)。
 */
export const SYSTEM_OWNER_KEY = '@system';

export class InsufficientFundsError extends DomainError {
  constructor() {
    super('INSUFFICIENT_FUNDS');
    this.name = 'InsufficientFundsError';
  }
}

// Find or create an account bucket. System accounts (HOUSE/EXTERNAL) have userId=null.
export async function getOrCreateAccount(
  tx: Tx,
  args: { tenantId: string; type: AccountType; currency: string; userId?: string | null },
): Promise<Account> {
  const { tenantId, type, currency } = args;
  const userId = args.userId ?? null;

  // **归属键**(2026-09-01 盘点 L4):玩家账户用 `userId`,系统账户用固定值 `@system`。
  // 唯一约束建在它上面,所以系统账户**第一次真的受约束**保护 ——
  // 原来那条建在 `userId` 上的约束对 NULL 完全不生效(PG 视 NULL 互不相等)。
  // 哨兵值以 `@` 开头:cuid / uuid 都不可能长这样,永远撞不上真实的 userId。
  const ownerKey = userId ?? SYSTEM_OWNER_KEY;

  const existing = await tx.account.findFirst({ where: { tenantId, type, currency, ownerKey } });
  if (existing) return existing;

  // Not found → serialize creation for THIS account identity with a Postgres advisory
  // xact lock (released at tx end). Two reasons a naked create() races badly:
  //   • system accounts have userId=NULL, and the @@unique treats NULLs as DISTINCT, so
  //     the constraint does NOT catch a duplicate EXTERNAL/HOUSE → two rows, split balance.
  //   • for USER accounts a P2002 fires INSIDE the tx, which Postgres then ABORTS — the
  //     recovery findFirst can't run ("current transaction is aborted"), poisoning the
  //     whole enclosing business tx.
  // The lock makes it a clean single-creator: the loser blocks, then finds the row.
  const key = `acct:${tenantId}:${type}:${currency}:${userId ?? ''}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  const again = await tx.account.findFirst({ where: { tenantId, type, currency, ownerKey } });
  if (again) return again;
  return tx.account.create({ data: { tenantId, type, currency, userId, ownerKey } });
}

/**
 * 一条分录要落在哪个账户上。**收账户对象,不收 id** —— 这是本模块最承重的一处设计:
 *
 * 调用方拿到账户的唯一途径是 `getOrCreateAccount`,而它返回的对象**天然带着
 * `tenantId` 和 `currency`**。收对象就意味着这两件事**在内存里当场就能比对**,
 * 零额外数据库往返;收 id 则意味着要么再查一次库(每笔资金变动多一次往返),
 * 要么干脆不查 —— 而"不查"正是 2026-09-01 盘点查出的那个洞。
 */
export interface PostingAccount {
  id: string;
  tenantId: string;
  currency: string;
}

export interface PostingInput {
  account: PostingAccount;
  amount: bigint; // signed minor units
}

/**
 * **每一笔凭证都必须说清「同一件事会不会被记两次」** —— 二选一,不许省。
 * 类型上是个联合,所以新增资金链路时**不表态就编译不过**。
 *
 * ── 为什么不是「一律要一个键」(2026-09-01 实现时当场撞到)─────────────────
 * 第一版就是那么设计的,写到一半被 `referrals.ts` 的注释拦下来:
 *
 *   > 领取类:lock 幂等,不落 RewardGrant(ADR-21 第 3 条)。同一用户第二天
 *   > 再领一次是完全合法的,**给它一个稳定 key 会被误判重复而拒发**。
 *
 * 而 `rebateClaim.ts` 传的 `claimAnchor` 是 `'RebateSettlement.claimedCents +
 * advisory lock'` —— **一句描述,不是唯一值**。照第一版直接拿它当键,
 * **第二次返水领取会被唯一约束拒掉**,那是往资金路径里引入一个新故障。
 *
 * 所以口径是:**有锚的给锚;没有锚的写明幂等靠什么**(行锁 / 读到 0 / 上游已自证)。
 * 后者落库为 NULL —— Postgres 里多个 NULL 互不冲突,正是「这条路径合法可重复」
 * 要的语义。`repeatable` 的文字进 `metadata.repeatableBecause`,
 * 于是「谁没有锚、为什么」可以直接从库里 grep 出来(与 `claimAnchor` 同一思路)。
 */
export type JournalIdempotency =
  /** 有真实的锚:同一件事只能记一次。键里**必须编进用途** —— 同一局的下注与派彩
   *  指向同一个 roundId,但它们是两件事,`bet:<round>` 与 `payout:<round>` 是两个键。 */
  | { idempotencyKey: string; repeatable?: never }
  /** 合法可重复:写明幂等由什么保证(会被存进 metadata,供事后枚举)。 */
  | { idempotencyKey?: never; repeatable: string };

// Post a balanced double-entry journal: postings must sum to 0. Updates cached
// balances and rejects any USER account going negative. Caller supplies the tx.
export async function postJournal(
  tx: Tx,
  args: {
    tenantId: string;
    type: JournalType;
    reference?: string;
    metadata?: Prisma.InputJsonValue;
    postings: PostingInput[];
    // Clawbacks (fiat chargeback / settlement failure) may push a USER balance
    // negative if the credited funds were already spent — that negative is the
    // debt we're owed, so we allow it for explicit reversals only.
    allowNegative?: boolean;
  } & JournalIdempotency,
) {
  // **判定口径在 `ledgerSpec.ts`**(纯层,无 IO)—— 这里只负责把它的结论变成异常。
  // 分成两层不是为了好看:`ledger.ts` 顶部有 `server-only`,判定留在这个文件里就
  // **一条行为断言都写不了**,只能 grep 源码,而 grep 证明不了谓词此刻返回什么(纪律 ②ˣ)。
  const rejection = journalRejection(args.tenantId, args.postings);
  if (rejection) throw new Error(rejection);

  const entry = await tx.journalEntry.create({
    data: {
      tenantId: args.tenantId,
      type: args.type,
      reference: args.reference,
      idempotencyKey: args.idempotencyKey ?? null,
      metadata: args.repeatable
        ? { ...(args.metadata as Record<string, unknown> ?? {}), repeatableBecause: args.repeatable }
        : (args.metadata ?? {}),
      postings: { create: args.postings.map((p) => ({ accountId: p.account.id, amount: p.amount })) },
    },
  });

  // **按 accountId 排序再更新**(批六,2026-08-25):同一组行只要**所有事务都按同一顺序**
  // 加锁,ABBA 死锁在结构上就不可能发生 —— 而全仓的 postings 数组顺序是混的
  // (实测 29 处凭证里 `[house,user]` 9 处、`[user,house]` 4 处、`[ext,user]` 6 处、
  // `[user,ext]` 2 处)。批三让无主账户不再上锁,已经消掉了当时最大的那个面;
  // 这一行是**结构性免疫**:将来新增任何双有主凭证(如玩家间转账)不会再把它带回来。
  // 排序只影响加锁次序,不影响记账结果(分录已在上面整体写入)。
  const ordered = lockOrder(args.postings);
  for (const p of ordered) {
    // **只有玩家账户做实时余额更新**(PRD 2026-08-25 批三 v2)。
    //
    // 系统账户(HOUSE/EXTERNAL/…)一租户一币种只有一行,而每笔下注、派彩、充值、
    // 提现都要 UPDATE 它 —— 行锁持有到事务提交,同租户的资金事务全在这一行上排队。
    // 实测(bench-concurrency,两轮):同租户吞吐 ~250 笔/秒见顶、p99 600ms+,
    // 而跨租户(各自的行)~660;去掉这次 UPDATE 后两条曲线完全重合(~700,比值≈1)。
    //
    // 去掉它是安全的,前提查证过三轮:**全仓没有任何资金判定读系统账户的实时余额**
    // (防穿透只判 USER;HOUSE/EXTERNAL 本来就允许为负),消费方只有三处运营展示。
    // 系统账户的 balance 从此是**定时快照**:由调度器的 `system-balance-rollup`
    // 每 5 分钟按分录全量重算(幂等自愈),页面按 updatedAt 显示「截至」。
    // 事实源永远是分录 —— 这里一笔不少、金额方向不变。
    //
    // **判据是「有没有主人」(userId 非空),不是「类型是不是 USER」** ——
    // 开发中被 e2e-rewards-concurrency 当场抓到的教训:REFERRAL(推广佣金待结算)
    // 是每玩家一行、类型却不是 USER,按类型判会把它误伤成快照,而领取路径靠它的
    // 实时余额判定能领多少。同类还有 RAKEBACK / BONUS。schema 对系统账户的定义
    // 本来就是「userId=null」—— 有主 = 每玩家一行 = 无热点 = 保持实时;
    // 无主 = 一租户一行 = 热点 = 快照。按定义判,新增账户类型不会再踩这一坑。
    //
    // 实现上是**一条**带条件的 UPDATE(不是先查再决定):零额外往返,
    // 无主账户命中 0 行即跳过。不存在的 accountId 不会被静默吞掉 —— 上面
    // postings 的外键在 create 时就会拒绝。
    // `updatedAt` 显式顶到 now():Prisma 的 @updatedAt 只在 Prisma 层生效,
    // 裸 SQL 不带这句会让有主行的时间戳从此停走 —— 将来按 updatedAt 做增量核对时
    // 会把活跃账户当成"没动过"而跳过,零报错(先例:ledgerAuditSpec 的 SLOW_MS 出路)。
    const rows = await tx.$queryRaw<Array<{ type: string; balance: bigint }>>`
      UPDATE "Account" SET balance = balance + ${p.amount}, "updatedAt" = now()
      WHERE id = ${p.account.id} AND "userId" IS NOT NULL
      RETURNING "type", balance`;
    // 防穿透的范围**不变,仍只判 USER**(与改造前逐位一致):REFERRAL/RAKEBACK/BONUS
    // 的负值语义归各自的领取/转换逻辑管,这里扩大范围就是行为变化。
    const updated = rows[0]?.type === 'USER' ? rows[0] : undefined;
    // Anti-overdraft applies to DEBITS only: a debit (amount<0) may not leave a USER
    // balance negative. A CREDIT (amount≥0) reduces an already-negative debt and must
    // never be rejected — else a user pushed negative by a reversal could never be paid
    // a deposit/win/refund again (the funds would be stuck / the credit would throw).
    if (updated && updated.balance < 0n && p.amount < 0n && !args.allowNegative) {
      throw new InsufficientFundsError();
    }
  }

  return entry;
}

// Read a user's balance for a currency (0 if no account yet).
export async function getUserBalance(
  userId: string,
  tenantId: string,
  currency: string,
): Promise<bigint> {
  const acc = await prisma.account.findFirst({
    where: { tenantId, userId, type: 'USER', currency },
  });
  return acc?.balance ?? 0n;
}

export async function getUserBalances(userId: string, tenantId: string) {
  const accounts = await prisma.account.findMany({
    where: { tenantId, userId, type: 'USER' },
    orderBy: { currency: 'asc' },
  });
  return accounts.map((a) => ({ currency: a.currency, balance: a.balance }));
}

// --- Player balance-change history ---------------------------------------
// Every money move (deposit, withdraw, bet, win, refund, bonus, referral,
// admin adjust) posts to the ledger via postJournal, so a single query over the
// user's USER-account postings is the complete, ordered record. No table union
// needed. Running balance is computed in SQL so it's exact across pages.

export interface LedgerHistoryItem {
  id: string;
  /** 这一行所属的凭证。钱包流水按它对回三方交易表,找出这一笔属于哪一局(T07 · D-134 ①)。 */
  journalEntryId: string;
  createdAt: Date;
  type: JournalType;
  reference: string | null;
  metadata: Record<string, unknown>;
  amount: bigint; // signed minor units (player-facing delta)
  balanceAfter: bigint; // running balance after this posting
  withdrawalStatus: string | null; // for WITHDRAWAL entries: PENDING/PROCESSING/COMPLETED/CANCELLED
  withdrawalId: string | null; // 提现单号 (Transaction id) for WITHDRAWAL entries
  depositOrderId: string | null; // 充值单号 (DepositOrder id) for DEPOSIT entries
  network: string | null; // crypto payout chain
  toAddress: string | null; // crypto payout destination
  payoutStatus: string | null; // NONE/QUEUED/SENT/CONFIRMED/FAILED
  txHash: string | null; // on-chain payout tx
}

// Human-readable kind for a ledger entry. ADJUSTMENT is overloaded, so we read
// metadata.reason / metadata.kind to disambiguate.
export function ledgerKindLabel(type: JournalType, metadata: Record<string, unknown> | null | undefined): string {
  const reason = metadata && typeof metadata.reason === 'string' ? metadata.reason : '';
  const kind = metadata && typeof metadata.kind === 'string' ? metadata.kind : '';
  switch (type) {
    case 'DEPOSIT': return '充值';
    case 'WITHDRAWAL': return '提现';
    case 'BET':
      if (reason === 'lottery_bet') return '六合彩投注';
      return '投注';
    case 'PAYOUT':
      if (reason === 'lottery_win') return '六合彩派彩';
      if (reason === 'lottery_draw') return '六合彩和局退款';
      if (reason === 'lottery_cancel') return '六合彩撤单退款';
      if (reason === 'lottery_void') return '六合彩作废退款';
      return '盈利';
    case 'ADJUSTMENT':
      if (reason === 'daily_bonus') return '每日奖励';
      if (reason === 'referral_commission') return '推广返佣';
      if (reason === 'referral_claim') return '推广佣金到账';
      if (reason === 'referral_milestone') return '推广里程碑奖励';
      if (reason === 'withdrawal_rejected') return '提现退回';
      // 链上打款失败、钱退回余额(`withdrawals.ts#failPayout`)。此前落到兜底「调整」——
      // 玩家收到的通知写的是「打款失败,已退回余额」,流水里却只有两个字「调整」(2026-10-03 补)。
      if (reason === 'payout_failed') return '打款失败退回';
      // 充值冲正(2026-08-31 盘点 #10):此前这条分录的 reason 是运营手填的自由文本,
      // 落到这里认不出来,玩家只看到「调整」两个字 —— 而那是一笔从他账上扣走的钱。
      if (reason === 'deposit_reversed') return '充值冲正';
      if (reason === 'withdrawal_fee') return '提现手续费';
      if (reason === 'admin_adjust') return '管理员调整';
      if (reason === 'cashback') return '亏损返现';
      // 事件触发的免打码现金(红线①′ 撤销后新增)。**与 `cashback` 分开** ——
      // 玩家没输钱,写「亏损返现」是错的(2026-09-19)。
      if (reason === 'promo_cash') return '活动现金奖励';
      if (reason === 'checkin') return '签到奖励';
      if (reason === 'rebate') return 'VIP 返水';
      if (reason === 'rebate_claim') return '返水领取';
      if (reason === 'vip_reward') return 'VIP 礼金';
      if (reason === 'rakeback') return 'VIP 返水';
      if (reason === 'rakeback_claim') return '返水到账';
      if (reason === 'bonus_convert') return '奖金到账';
      if (reason === 'bonus_grant' || reason === 'bonus_expire' || reason === 'bonus_cancel') return '活动奖金';
      if (kind === 'refund') return '游戏退款';
      return '调整';
    default: return String(type);
  }
}

export async function getUserLedgerHistory(
  userId: string,
  tenantId: string,
  currency: string,
  opts: {
    limit?: number; offset?: number; types?: JournalType[]; reasons?: string[];
    /** 只取这个时间窗里的行(`createdAt ∈ [from, to)`)。**余额照旧按整个账户累加**,筛完仍是真实余额 */
    from?: Date; to?: Date;
    /** 每页上限,默认 100。只有后台导出放宽(PRD 2026-10-03-member-funds-and-ledger §3.2,导出上限 20,000) */
    maxLimit?: number;
  } = {},
): Promise<{ items: LedgerHistoryItem[]; total: number }> {
  const acc = await prisma.account.findFirst({
    where: { tenantId, userId, type: 'USER', currency },
    select: { id: true },
  });
  if (!acc) return { items: [], total: 0 };

  const limit = Math.min(Math.max(opts.limit ?? 20, 1), opts.maxLimit ?? 100);
  const offset = Math.max(opts.offset ?? 0, 0);
  const types = opts.types && opts.types.length ? opts.types : null;
  const reasons = opts.reasons && opts.reasons.length ? opts.reasons : null; // metadata.reason 过滤(VIP 视图)

  const jeWhere: Prisma.JournalEntryWhereInput = {
    ...(types ? { type: { in: types } } : {}),
    ...(reasons ? { OR: reasons.map((rr) => ({ metadata: { path: ['reason'], equals: rr } })) } : {}),
  };
  const timeWhere = opts.from || opts.to
    ? { createdAt: { ...(opts.from ? { gte: opts.from } : {}), ...(opts.to ? { lt: opts.to } : {}) } }
    : {};
  const total = await prisma.posting.count({
    where: { accountId: acc.id, ...timeWhere, ...(types || reasons ? { journalEntry: jeWhere } : {}) },
  });

  // Running balance is computed over ALL postings (a CTE window), THEN filtered by
  // type/reason — so balanceAfter stays the true account balance even when filtering.
  const typeSql = types ? Prisma.sql`AND j."type"::text IN (${Prisma.join(types)})` : Prisma.empty;
  const reasonSql = reasons ? Prisma.sql`AND (j."metadata"->>'reason') IN (${Prisma.join(reasons)})` : Prisma.empty;
  // 时间窗只筛**输出行**(在窗口函数之外),所以「变动后余额」仍是从第一笔累加的真实值。
  const fromSql = opts.from ? Prisma.sql`AND ap."createdAt" >= ${opts.from}::timestamptz AT TIME ZONE 'UTC'` : Prisma.empty;
  const toSql = opts.to ? Prisma.sql`AND ap."createdAt" < ${opts.to}::timestamptz AT TIME ZONE 'UTC'` : Prisma.empty;
  const rows = await prisma.$queryRaw<Array<{
    id: string; journalEntryId: string; amount: bigint; createdAt: Date; type: JournalType; reference: string | null; metadata: unknown; balanceAfter: bigint;
    withdrawalStatus: string | null; withdrawalId: string | null; depositOrderId: string | null; network: string | null; toAddress: string | null; payoutStatus: string | null; txHash: string | null;
  }>>`
    WITH ap AS (
      SELECT p."id", p."amount", p."createdAt", p."journalEntryId",
             (SUM(p."amount") OVER (ORDER BY p."createdAt" ASC, p."id" ASC))::bigint AS "balanceAfter"
      FROM "Posting" p WHERE p."accountId" = ${acc.id}
    )
    SELECT ap."id", ap."journalEntryId", ap."amount", ap."createdAt" AS "createdAt", ap."balanceAfter",
           j."type" AS "type", j."reference" AS "reference", j."metadata" AS "metadata",
           t."status" AS "withdrawalStatus", t."id" AS "withdrawalId", t."network" AS "network",
           t."toAddress" AS "toAddress", t."payoutStatus" AS "payoutStatus", t."txHash" AS "txHash",
           dep."id" AS "depositOrderId"
    FROM ap
    JOIN "JournalEntry" j ON j."id" = ap."journalEntryId"
    LEFT JOIN "Transaction" t ON t."journalEntryId" = j."id" AND t."type" = 'WITHDRAWAL'
    LEFT JOIN "DepositOrder" dep ON dep."creditJournalId" = j."id"
    WHERE TRUE ${typeSql} ${reasonSql} ${fromSql} ${toSql}
    ORDER BY ap."createdAt" DESC, ap."id" DESC
    LIMIT ${limit} OFFSET ${offset}
  `;

  return {
    total,
    items: rows.map((r) => ({
      id: r.id,
      journalEntryId: r.journalEntryId,
      createdAt: r.createdAt,
      type: r.type,
      reference: r.reference,
      metadata: (r.metadata ?? {}) as Record<string, unknown>,
      amount: r.amount,
      balanceAfter: r.balanceAfter,
      withdrawalStatus: r.withdrawalStatus,
      withdrawalId: r.withdrawalId,
      depositOrderId: r.depositOrderId,
      network: r.network,
      toAddress: r.toAddress,
      payoutStatus: r.payoutStatus,
      txHash: r.txHash,
    })),
  };
}

// ── 这里原来有一个 `recordDeposit`,2026-08-31 盘点删除 ──────────────────────
// 全仓**零消费方**,而它是一条能直接造出 DEPOSIT 分录的记账原语:
// 不建订单、没有 `(channel, externalId)` 幂等锚、不触发充值奖金与推广里程碑。
// 留着的唯一作用是让下一个人以为"入账可以走这条捷径" —— 而它走出来的账
// 与真实充值链路不是同一个形状(报表按 DepositOrder 归口,这条不产生订单)。
// 真正的入账入口只有三个,都在 `deposits.ts`:
// `confirmCryptoDeposit` / `creditCryptoTransfer` / `creditFiatDeposit`。
