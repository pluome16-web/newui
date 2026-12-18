import 'server-only';
import { DomainError } from './domainError';
import crypto from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { getOrCreateAccount, postJournal, type PostingInput } from './ledger';
import { AnalyticsEvents } from './analyticsEvents';
import { scopedWagerStep } from './gamePlane';
import { wagerContribOf, type WagerScopeV2 } from './wagerVenueSpec';
import { ACCOUNT_CURRENCY } from './money';
// 撤销奖金的审计与没收**同事务**(T19):写不进去没收回滚。
import { writeAudit } from './audit';

// Bonus accounting (打码 / wagering). A granted bonus is held LOCKED in a per-user
// BONUS ledger account — not withdrawable, not bet-able. Real-money wagering
// advances the grant's progress; once wageringRequired is met the locked bonus
// converts to the USER wallet (capped by maxConvert, any remainder forfeited).
// Unmet grants forfeit on expiry. Every move is a balanced ADJUSTMENT journal.

type Tx = Prisma.TransactionClient;
const CUR = ACCOUNT_CURRENCY;

/**
 * 运营撤销奖金时的业务拒绝(找不到 / 已结算 / 没写原因)。
 *
 * **必须是 `DomainError` 子类**:裸 `Error` 会被接口层当成未预期异常 → HTTP 500 +
 * 一句「服务器错误,请稍后重试」,而真实原因(「该奖金已结算,无法取消」)被吞掉,
 * 同时把一批正常拒绝混进服务器错误率里(`.claude/rules/admin-design.md`「反馈」那条)。
 *
 * 2026-09-19 T19:此处原来是 `BonusBudgetError`(旧活动体系的「活动预算不足」)——
 * 它唯一的抛出点在 `grantBonusInTx` 里,那个函数本单已作为死代码删除,故一并退役。
 */
export class BonusCancelError extends DomainError {}

interface ResolvableGrant {
  id: string;
  tenantId: string;
  userId: string;
  amountCents: bigint;
  maxConvertCents: bigint | null;
  // 下面三个只为 bonus.resolved 事件带上领域字段。全部调用点传的都是完整 BonusGrant 行,
  // 无需改任何 select。
  currency: string;
  campaignId: string | null;
  sourceType: string | null;
}

// Convert a fully-wagered bonus to real balance (BONUS -> USER), forfeiting any
// amount above maxConvert (BONUS -> EXTERNAL). Marks the grant COMPLETED.
async function resolveCompletedInTx(tx: Tx, g: ResolvableGrant) {
  const bonusAcc = await getOrCreateAccount(tx, { tenantId: g.tenantId, type: 'BONUS', currency: CUR, userId: g.userId });
  const userAcc = await getOrCreateAccount(tx, { tenantId: g.tenantId, type: 'USER', currency: CUR, userId: g.userId });
  const extAcc = await getOrCreateAccount(tx, { tenantId: g.tenantId, type: 'EXTERNAL', currency: CUR });

  const cap = g.maxConvertCents ?? g.amountCents;
  const convert = g.amountCents < cap ? g.amountCents : cap;
  const forfeit = g.amountCents - convert;

  const postings: PostingInput[] = [
    { account: bonusAcc, amount: -g.amountCents },
    { account: userAcc, amount: convert },
  ];
  if (forfeit > 0n) postings.push({ account: extAcc, amount: forfeit });

  const entry = await postJournal(tx, {
    tenantId: g.tenantId,
    type: 'ADJUSTMENT',
    // 锚 = 这张奖金单:一张单只会被转成真金一次(状态随即置 COMPLETED)。
    idempotencyKey: `bonus:convert:${g.id}`,
    metadata: { reason: 'bonus_convert', grantId: g.id },
    postings,
  });
  await tx.bonusGrant.update({
    where: { id: g.id },
    data: { status: 'COMPLETED', convertedCents: convert, resolveJournalId: entry.id, completedAt: new Date() },
  });
  // 生命周期后半段的事件(PRD §3.3a / 计划 T4)。少了它,事件流只有"发了多少"、
  // 没有"最终兑付了多少" —— 活动 ROI 只能扫 BonusGrant 表反推,阶段 1 的 L2 订阅者
  // 也拿不到兑付信号。与发放侧一样**在事务内 emit**,保证与账本原子。
  await AnalyticsEvents.bonusResolved(tx, {
    tenantId: g.tenantId, userId: g.userId, currency: g.currency, grantId: g.id,
    status: 'COMPLETED', amountCents: g.amountCents, convertedCents: convert, forfeitedCents: forfeit,
    campaignId: g.campaignId, sourceType: g.sourceType,
  });
}

// Forfeit a grant's locked bonus (BONUS -> EXTERNAL) and mark it terminal.
async function forfeitGrantInTx(tx: Tx, g: ResolvableGrant, status: 'EXPIRED' | 'CANCELLED', reason?: string) {
  const bonusAcc = await getOrCreateAccount(tx, { tenantId: g.tenantId, type: 'BONUS', currency: CUR, userId: g.userId });
  const extAcc = await getOrCreateAccount(tx, { tenantId: g.tenantId, type: 'EXTERNAL', currency: CUR });
  const entry = await postJournal(tx, {
    tenantId: g.tenantId,
    type: 'ADJUSTMENT',
    // 与转真金**互斥且各只一次**,但仍要各自的键 —— 用途不同就是两件事。
    idempotencyKey: `bonus:forfeit:${g.id}`,
    metadata: { reason: reason ?? (status === 'EXPIRED' ? 'bonus_expire' : 'bonus_cancel'), grantId: g.id },
    postings: [
      { account: bonusAcc, amount: -g.amountCents },
      { account: extAcc, amount: g.amountCents },
    ],
  });
  await tx.bonusGrant.update({
    where: { id: g.id },
    data: { status, resolveJournalId: entry.id, completedAt: new Date() },
  });
  // 过期与撤销共用本函数,故一条 emit 覆盖计划 T4 里的两处(status 区分)。
  // 没收=全额:锁定奖金原路退回 EXTERNAL,玩家一分没拿到。
  await AnalyticsEvents.bonusResolved(tx, {
    tenantId: g.tenantId, userId: g.userId, currency: g.currency, grantId: g.id,
    status, amountCents: g.amountCents, convertedCents: 0n, forfeitedCents: g.amountCents,
    campaignId: g.campaignId, sourceType: g.sourceType,
  });
}

// Advance wagering on a user's ACTIVE bonus grants for a (real-money) bet.
// Runs inside the bet transaction so it's atomic with the stake. Applies the
// bet to the oldest active grant first, cascading any overflow; auto-converts a
// grant the moment its requirement is met; sweeps expired grants in passing.
// USD only (the gameplay currency). 每笔奖金按 gameCode 的**贡献比例**推进(0 → 跳过顺延);
// 比例从哪来见 `wagerVenueSpec.wagerContribOf` 的三档。The caller MUST resolve the config
// and venue BEFORE opening the bet transaction — this function issues no queries of its own
// beyond the grant rows, so a lookup can never throw inside (and abort) the authoritative
// stake transaction.
export async function recordWagering(
  tx: Tx,
  args: {
    tenantId: string; userId: string; amountCents: bigint; refKey: string;
    gameCode?: string;
    /**
     * 租户**当前**的打码贡献配置(`wagerScopeV2Of(tenant.config)`)。**必填属性**
     * (可以是 undefined,但必须写出来),与 `venueKey` 同一条理由:漏传的形态是那条
     * 下注通道的打码贡献恒按 100% 算,而别的通道正常 —— 静默、且只在某一类游戏上出现。
     *
     * · 对象      —— 按它算(PRD `2026-09-09-wagering-live-config` §3.1:**实时读配置**,
     *                不再读那笔奖金发放时冻结的快照);
     * · `undefined` —— 调用方拿不到租户配置(tenant 为 null / 查库失败)→ **按 100%**,
     *                与 `venueKey === undefined` 同一条理由:临时故障不该永久改变计量。
     *                这一档**必须留信号**(见下方 `console.warn`),否则它与另外两种 100%
     *                在结果上完全不可分(§3.3d)。
     *
     * 🔴 **绝不许在本函数内部重读配置**「以求更实时」:那会破坏「除奖金行不发任何查询」
     * 这条硬约束,而它防的是「一次查库失败回滚一笔真实下注」(§3.3e)。
     * 口径因此是「**下注那一刻**读到的配置」,不是事务提交那一刻 —— 并发改配置时,
     * 正在途中的那一笔用旧值,这是唯一能同时满足「实时」与「不在事务里查库」的做法。
     */
    wagerConfig: WagerScopeV2 | undefined;
    /**
     * 这款游戏归属的**场馆 key** —— v2 快照按它取价(T09)。**三态,且是必填属性**:
     *  · `string`    —— 归到了这一行;
     *  · `null`      —— 已解析,归不到任何场馆 → 打码贡献 0%(PRD D-11 c,fail-closed);
     *  · `undefined` —— 没解析出来(查库失败)→ 场馆这一维让开,按 100%。
     *
     * **写成必填(可以是 undefined,但必须写出来)是有意的**:漏传的形态是那条下注通道
     * 的打码贡献恒按 100% 算,而别的通道正常 —— 静默、且只在某一类游戏上出现。
     * 让编译器替人记住,比守卫 grep 一遍调用点可靠(纪律 ②)。
     *
     * 调用方必须在**打开下注事务之前**解析好:本函数除了奖金行不发任何查询,
     * 一次场馆查库失败绝不能回滚一笔真实下注。
     */
    venueKey: string | null | undefined;
  },
) {
  if (args.amountCents <= 0n) return;
  // Lock this user's ACTIVE grants FOR UPDATE before reading them. Without the
  // lock, two concurrent bets both read the same grant as ACTIVE, each sees its
  // wagering requirement met, and each calls resolveCompletedInTx → the locked
  // bonus is converted to real USER cash once PER concurrent bet (a $100 bonus
  // becomes $100×N). In READ COMMITTED the lock re-checks the `status='ACTIVE'`
  // predicate after blocking, so a grant another bet just resolved is excluded here.
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "BonusGrant"
    WHERE "tenantId" = ${args.tenantId} AND "userId" = ${args.userId}
      AND status = 'ACTIVE' AND currency = ${CUR}
    ORDER BY "createdAt" ASC
    FOR UPDATE`;
  if (locked.length === 0) return;
  const grants = await tx.bonusGrant.findMany({
    where: { tenantId: args.tenantId, id: { in: locked.map((r) => r.id) } },
    orderBy: { createdAt: 'asc' },
  });
  if (grants.length === 0) return;

  const now = new Date();
  let remaining = args.amountCents;
  /** 「配置取不到」这一声只喊一次(见循环里那段)。**只管日志,不参与取数**。 */
  let warnedNoConfig = false;
  for (const g of grants) {
    if (g.expiresAt <= now) {
      await forfeitGrantInTx(tx, g, 'EXPIRED');
      continue;
    }
    if (remaining <= 0n) break;
    const need = g.wageringRequiredCents - g.wageringProgressCents;
    if (need <= 0n) {
      await resolveCompletedInTx(tx, g);
      continue;
    }
    // 🔴 **逐笔算,绝不许提到循环外**(PRD §3.3c′)。循环里同时有两种来源:快照 `null`
    // 的那些恒 100%(活动里选了「全部游戏」),其余读当前配置。「反正都读配置了,提出去
    // 算一次」是个看起来完全合理的优化,而它会把 `null` 那一档吃掉 —— 一笔承诺「全部游戏
    // 都算」的奖金开始被排除名单卡住,**不报错**。判定本身在纯层,这里只按笔取。
    const { bps: contribBps, source } = wagerContribOf({
      grantScope: g.wageringGameScope,
      config: args.wagerConfig,
      gameCode: args.gameCode ?? '',
      venueKey: args.venueKey,
    });
    // 「配置取不到」是**第三种 100%**,与另外两种在结果上一模一样 —— 信号是唯一能把它们
    // 分开的东西(§3.3d)。**不写库、不发网络**:本函数除奖金行不许再发任何查询。
    // 一次调用只喊一声:一笔注可能推进多笔奖金,逐笔喊会把日志刷成噪音。
    if (source === 'configUnavailable' && !warnedNoConfig) {
      warnedNoConfig = true;
      console.warn(`[wagering] ⚠️ 拿不到租户打码配置,本次按 100% 推进(不是配置状态,是一次故障)`
        + ` tenant=${args.tenantId} user=${args.userId} game=${args.gameCode ?? ''} ref=${args.refKey}`);
    }
    const { progress: adv, consume } = scopedWagerStep(remaining, need, contribBps);
    if (adv <= 0n) continue; // 0% for this game → 跳过,原值留给后续礼金
    const progress = g.wageringProgressCents + adv;
    remaining -= consume;
    await tx.bonusGrant.update({ where: { id: g.id }, data: { wageringProgressCents: progress } });
    // 打码流水:退款/冲正靠它原样退回(BON-M1)。与进度更新同事务 —— 事务外写会出现
    // 「进度涨了、流水没记」,而那笔进度此后永远反转不掉(静默,只在冲正时少退)。
    await writeWagerEntry(tx, {
      tenantId: args.tenantId, userId: args.userId, refKey: args.refKey,
      grantId: g.id, progressCents: adv, stakeConsumedCents: consume, contribBps,
    });
    if (progress >= g.wageringRequiredCents) {
      await resolveCompletedInTx(tx, g);
    }
  }
}

/** 写一行打码流水。**唯一写法:冲突即累加**(不是覆盖、更不是丢弃)。
 *
 *  为什么所有锚统一用累加(2026-07-29 实现时对 PRD 的 U1 收敛):
 *  · 六合彩按 用户×玩法 聚合推进,而结算**分批**(每批一事务),同一组合会跨批推进多次 ——
 *    用「冲突即跳过」会把第二批的流水静默丢掉,冲正时少退,零报错。
 *  · 逐注锚(pp/cg/game)一个锚只推进一次,累加与跳过等价;真出现二次推进时,
 *    累加记录的是**实际发生的总量**,反转才退得干净。
 *  两种锚各配一种写法(PRD U1 原设计)要多一个「这是哪种锚」的参数,而它一旦传错/漏传
 *  就是静默少记 —— 统一成累加后这个失误面直接消失。**绝不用 `create()` + 捕获唯一冲突**:
 *  事务内唯一冲突会 ABORT 整个下注事务(ADR-21 约束 1)。 */
async function writeWagerEntry(
  tx: Tx,
  e: { tenantId: string; userId: string; refKey: string; grantId: string; progressCents: bigint; stakeConsumedCents: bigint; contribBps: number },
) {
  // 原生 SQL 才有 ON CONFLICT DO UPDATE;id 由本侧生成(Prisma 的 cuid() 只在客户端层生效)。
  await tx.$executeRaw`
    INSERT INTO "WagerEntry"
      ("id","tenantId","userId","refKey","grantId","progressCents","stakeConsumedCents","contribBps","createdAt","updatedAt")
    VALUES (${crypto.randomUUID()}, ${e.tenantId}, ${e.userId}, ${e.refKey}, ${e.grantId},
            ${e.progressCents}, ${e.stakeConsumedCents}, ${e.contribBps}, NOW(), NOW())
    ON CONFLICT ("tenantId","refKey","grantId") DO UPDATE SET
      "progressCents"      = "WagerEntry"."progressCents"      + EXCLUDED."progressCents",
      "stakeConsumedCents" = "WagerEntry"."stakeConsumedCents" + EXCLUDED."stakeConsumedCents",
      "updatedAt"          = NOW()`;
}

export interface ReverseWageringResult {
  /** 真正退回的打码额 */
  reversedCents: bigint;
  /** 奖金已转真金、退不回来的额(> 0 时调用方必须告警,见 risk.bonus_leak) */
  unrecoverableCents: bigint;
  /** 命中的流水行数(0 = 该注单下注时没有活跃奖金,正常态) */
  entries: number;
}

/** 退款/回滚/冲正时,把该锚推进过的打码原样退回(BON-M1)。
 *
 *  `ratioNum/ratioDen` = **累计已退款额** / 原注额(全额退款传默认 1/1)。
 *
 *  **必须传累计、不是本次额** —— 本函数按「目标 = 推进额 × 比例,再减已冲正额」算,
 *  这个口径才幂等(同一笔退款重投不会二次扣)。传本次额时第二笔部分退款会被减掉第一笔
 *  已冲的量:400 + 600 两笔退完,本金全退而打码残留 40%(2026-07-29 实测复现,
 *  `test/wagerReversal.test.ts` 与专项 E2E 各钉一条)。
 *
 *  **锁序与 `recordWagering` 一致**(按奖金 createdAt ASC),否则并发退款与下注会死锁;
 *  **不论奖金状态都锁**:已转真金那条分支只改流水不改奖金,不锁的话两次并发退款会并行
 *  跑到同一行上 —— 双发告警、脏写 reversedCents。
 *
 *  奖金状态分流:ACTIVE 退进度;COMPLETED(已转真金)一分不动 + 记 UNRECOVERABLE(告警);
 *  EXPIRED/CANCELLED 记 MOOT —— 锁定奖金已被没收回平台、玩家一分没拿到,**不是泄漏,不告警**。 */
export async function reverseWagering(
  tx: Tx,
  args: { tenantId: string; userId: string; refKey: string; ratioNum?: bigint; ratioDen?: bigint; reason: string },
): Promise<ReverseWageringResult> {
  const num = args.ratioNum ?? 1n;
  const den = args.ratioDen ?? 1n;
  const out: ReverseWageringResult = { reversedCents: 0n, unrecoverableCents: 0n, entries: 0 };
  if (den <= 0n || num <= 0n) return out;

  const rows = await tx.$queryRaw<Array<{
    id: string; grantId: string; progressCents: bigint; reversedCents: bigint; outcome: string; status: string;
  }>>`
    SELECT e."id", e."grantId", e."progressCents", e."reversedCents",
           e."outcome"::text AS outcome, g."status"::text AS status
    FROM "WagerEntry" e
    JOIN "BonusGrant" g ON g."id" = e."grantId"
    WHERE e."tenantId" = ${args.tenantId} AND e."refKey" = ${args.refKey}
    ORDER BY g."createdAt" ASC
    FOR UPDATE OF e, g`;
  out.entries = rows.length;
  if (rows.length === 0) return out; // 下注时没有活跃奖金 → 无可反转,不是错误

  const now = new Date();
  for (const r of rows) {
    if (r.outcome !== 'PENDING') continue; // 已结清(幂等:重复退款不产生第二次扣减)
    const room = r.progressCents - r.reversedCents;
    if (room <= 0n) continue;
    const target = (r.progressCents * num) / den; // BigInt 除法向下取整(两数恒非负)
    let want = target - r.reversedCents;
    if (want <= 0n) continue;
    if (want > room) want = room;

    if (r.status === 'ACTIVE') {
      await tx.$executeRaw`
        UPDATE "BonusGrant"
        SET "wageringProgressCents" = GREATEST(0, "wageringProgressCents" - ${want}), "updatedAt" = NOW()
        WHERE "id" = ${r.grantId}`;
      const totalReversed = r.reversedCents + want;
      const done = totalReversed >= r.progressCents;
      await tx.wagerEntry.update({
        where: { id: r.id },
        data: {
          reversedCents: totalReversed,
          ...(done ? { outcome: 'REVERSED' as const, reversedAt: now, reverseReason: args.reason } : {}),
        },
      });
      out.reversedCents += want;
    } else if (r.status === 'COMPLETED') {
      // 已转真金:用户拍板不追讨(ADR 见 PRD §3.4)。钱一分不动,只留证 + 让调用方告警。
      await tx.wagerEntry.update({
        where: { id: r.id },
        data: { outcome: 'UNRECOVERABLE', reversedAt: now, reverseReason: args.reason },
      });
      out.unrecoverableCents += want;
    } else {
      // EXPIRED / CANCELLED:奖金已没收回平台,进度已无意义 —— 非泄漏,不告警。
      await tx.wagerEntry.update({
        where: { id: r.id },
        data: { outcome: 'MOOT', reversedAt: now, reverseReason: args.reason },
      });
    }
  }
  return out;
}

/** 充值被冲正/退单时,作废**这笔充值发出的**奖金(BON-M1 批 3)。
 *
 *  为什么必须做:钱退回去了而奖金留着,就是经典的「充值 → 拿奖金 → 刷完提现 → 对充值拒付」——
 *  平台既退了钱又送了奖金。此前 `deposits.ts` 的冲正路径**完全不碰奖金**(全文件零处奖金逻辑)。
 *
 *  分流与退款路径同口径:
 *  · 仍 ACTIVE(锁定中)→ 作废,锁定的奖金收回平台,**不动玩家真金余额**;它的打码流水置 MOOT
 *    (奖金都没了,进度无从谈起)。
 *  · 已 COMPLETED(奖金已转成真金)→ **不追讨**(产品拍板),返回泄漏额让调用方告警。
 *
 *  必须在冲正的**同一个事务**里调:分开做会出现「钱退了、奖金还活着」的中间态。
 *
 *  **「这笔充值发出的」怎么认**(2026-09-30 修):`sourceRef = 充值单号`,且 `sourceType` 是下面两档之一 ——
 *  · `promo`:营销执行器充值触发的发放(`promoExecutor` 的 grantRef 在充值事件下就是**裸** orderId)。
 *    **今天唯一的生产写入方**。此前这里只认 `deposit`,于是生产上一笔都没作废过,而 E2E 自己造
 *    `deposit` 的行,一直是绿的。
 *  · `deposit`:旧 Campaign 直发(07-28 已删)留下的存量行。
 *  同为 `promo` 的其它发放锚都带前缀或为空(投注 `bet:` · 账户类 `reg:`/`wallet:`/`login:` ·
 *  进度 `progress:` · 周期结算 `<周期>:<userId>` · 手动 null),与一个裸单号不可能相等,
 *  所以不会误伤非充值触发的营销奖金;VIP / 推广 / 签到各有自己的 sourceType,不在这两档里。 */
export async function voidGrantsForReversedDeposit(
  tx: Tx,
  args: { tenantId: string; userId: string; orderId: string },
): Promise<{ voidedCents: bigint; leakedCents: bigint; voidedCount: number }> {
  const out = { voidedCents: 0n, leakedCents: 0n, voidedCount: 0 };
  // 锁行再读:并发的第二次冲正不会重复作废(外层订单行锁已挡住绝大多数,这里是纵深)。
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "BonusGrant"
    WHERE "tenantId" = ${args.tenantId} AND "userId" = ${args.userId}
      AND "sourceType" IN ('promo', 'deposit') AND "sourceRef" = ${args.orderId}
    ORDER BY "createdAt" ASC
    FOR UPDATE`;
  if (locked.length === 0) return out; // 这笔充值没发过奖金 —— 正常态,不是错误
  const grants = await tx.bonusGrant.findMany({ where: { tenantId: args.tenantId, id: { in: locked.map((r) => r.id) } } });

  for (const g of grants) {
    if (g.status === 'ACTIVE') {
      await forfeitGrantInTx(tx, g, 'CANCELLED', 'deposit_reversal');
      // 奖金已作废 → 它名下未冲正的打码流水失去意义(不是泄漏,不告警)
      await tx.wagerEntry.updateMany({
        // 带上 tenantId:grantId 虽已唯一,但「业务查询必须租户作用域」是本仓库铁律,
        // 逐条带才不会在将来某次改写里悄悄漏掉(multi-tenant-isolation rule)。
        where: { tenantId: args.tenantId, grantId: g.id, outcome: 'PENDING' },
        data: { outcome: 'MOOT', reversedAt: new Date(), reverseReason: 'deposit_reversal' },
      });
      out.voidedCents += g.amountCents;
      out.voidedCount += 1;
    } else if (g.status === 'COMPLETED') {
      out.leakedCents += g.convertedCents;
    }
    // EXPIRED / CANCELLED:早已没收回平台,无事可做
  }
  return out;
}

/**
 * 运营撤销一笔生效中的奖金(没收剩余锁定奖金)。**人工资金动作**,所以三样一个都不能少:
 *
 * · **原因必填**(空 / 纯空白拒绝)—— 这是从玩家名下没收钱,事后追责唯一能问的就是它;
 *   判在服务层而不只在路由,下一个调用点忘了传也拦得住(与调额 / 冲正 / 驳回提现同一条内控)。
 * · **审计与没收同一个事务**(T19):`bonus.cancel` 经 `writeAudit({ …, tx })` 写在
 *   `forfeitGrantInTx` 所在事务里 —— 审计写不进去,没收整体回滚,奖金还在玩家名下。
 *   原来这条写在路由里、事务之外:没收已提交而审计落不下时,这笔钱没有任何痕迹。
 * · **业务拒绝抛 `DomainError` 子类**,不抛裸 `Error`(否则运营看到的是 500 + 一句与事实无关的话)。
 *
 * **过期没收(`expireUserBonuses` / `expireDueBonuses`)不写这条审计** —— 它们是系统按到期时间
 * 自动跑的,没有操作员;写了的话审计流水里会混进一批没有人做过的「撤销」。
 */
export async function cancelGrant(
  tenantId: string, grantId: string,
  input: { reason: string; actorLabel?: string | null },
) {
  const reason = input.reason.trim();
  if (!reason) throw new BonusCancelError('请填写撤销奖金的原因');
  const actorLabel = input.actorLabel ?? null;
  return prisma.$transaction(async (tx) => {
    const g = await tx.bonusGrant.findFirst({ where: { id: grantId, tenantId } });
    if (!g) throw new BonusCancelError('未找到奖金记录');
    if (g.status !== 'ACTIVE') throw new BonusCancelError('该奖金已结算,无法取消');
    await forfeitGrantInTx(tx, g, 'CANCELLED');
    await writeAudit({
      tenantId, actorLabel, action: 'bonus.cancel', targetType: 'bonusGrant', targetId: grantId,
      metadata: { reason, userId: g.userId, amountCents: g.amountCents.toString(), sourceType: g.sourceType },
      tx,
    });
  });
}

// Lazily forfeit a user's ACTIVE grants past their expiry (called on read so the
// summary is always accurate without a cron). Each in its own transaction.
export async function expireUserBonuses(tenantId: string, userId: string) {
  const stale = await prisma.bonusGrant.findMany({
    where: { tenantId, userId, status: 'ACTIVE', expiresAt: { lte: new Date() } },
  });
  for (const g of stale) {
    await prisma.$transaction((tx) => forfeitGrantInTx(tx, g, 'EXPIRED'));
  }
}

// Batch counterpart of expireUserBonuses: forfeit every ACTIVE grant past expiry
// across all tenants. Driven by the scheduler so locked funds don't sit stale
// until the owner next opens their bonus panel. Same chokepoint (forfeitGrantInTx),
// each in its own transaction; one bad grant must not abort the rest.
export async function expireDueBonuses(now = new Date()): Promise<{ expired: number; failed: number }> {
  const stale = await prisma.bonusGrant.findMany({
    where: { status: 'ACTIVE', expiresAt: { lte: now } },
    orderBy: { expiresAt: 'asc' },
  });
  let expired = 0;
  for (const g of stale) {
    try {
      await prisma.$transaction((tx) => forfeitGrantInTx(tx, g, 'EXPIRED'));
      expired += 1;
    } catch { /* skip; next tick retries this grant — failure is COUNTED below, not silent */ }
  }
  // `failed`(批四 ②,2026-08-25):此前 catch 把失败吞成"下轮再试",而**稳定失败**
  // (数据坏了、约束冲突)的形态是同一笔到期奖金每轮都被跳过 —— 锁定的钱既不释放
  // 也不没收,永远滞留,页面恒绿。计数给 cronDegraded 的判据读(服务层报事实,
  // 监控层下结论)。瞬时失败下轮自愈后此数自动归零,不会常亮。
  return { expired, failed: stale.length - expired };
}

export interface BonusSummary {
  lockedCents: bigint;
  // FIFO 顺序(旧→新):第 0 个是「进行中」(打码优先推进它),其余「排队中」。
  active: Array<{ id: string; campaignName: string; sourceType: string | null; sourceRef: string | null; scope: unknown; amountCents: bigint; requiredCents: bigint; progressCents: bigint; expiresAt: Date }>;
  history: Array<{ id: string; status: string; amountCents: bigint; convertedCents: bigint; createdAt: Date }>;
}

export async function getBonusSummary(tenantId: string, userId: string): Promise<BonusSummary> {
  await expireUserBonuses(tenantId, userId);
  const grants = await prisma.bonusGrant.findMany({
    where: { tenantId, userId },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  const campIds = [...new Set(grants.map((g) => g.campaignId).filter((id): id is string => !!id))];
  const camps = campIds.length
    ? await prisma.campaign.findMany({ where: { tenantId, id: { in: campIds } }, select: { id: true, name: true } })
    : [];
  const nameById = new Map(camps.map((c) => [c.id, c.name]));
  // FIFO 打码顺序 = 发放时间升序(recordWagering 也按 createdAt ASC 推进),与「进行中/排队」一致。
  const active = grants.filter((g) => g.status === 'ACTIVE').sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  return {
    lockedCents: active.reduce((acc, g) => acc + g.amountCents, 0n),
    active: active.map((g) => ({
      id: g.id,
      campaignName: (g.campaignId ? nameById.get(g.campaignId) : undefined) ?? '活动奖金',
      sourceType: g.sourceType,
      sourceRef: g.sourceRef,
      scope: g.wageringGameScope,
      amountCents: g.amountCents,
      requiredCents: g.wageringRequiredCents,
      progressCents: g.wageringProgressCents,
      expiresAt: g.expiresAt,
    })),
    history: grants
      .filter((g) => g.status !== 'ACTIVE')
      .map((g) => ({ id: g.id, status: g.status, amountCents: g.amountCents, convertedCents: g.convertedCents, createdAt: g.createdAt })),
  };
}
