import 'server-only';
import { DomainError } from './domainError';
import { prisma } from './prisma';
import { getOrCreateAccount, postJournal } from './ledger';
import { referralMinClaimCents, referralMilestones, referralMilestoneWageringMultiplier,
  referralMilestoneExpiryDays, referralEnabled, referralTurnoverSince,
  referralMinDepositCents, referralMinTurnoverCents } from './referralConfig';
import { claimClaimable, creditCash, grantLockedBonus, keys } from './rewards';
import { scopeBudget } from './rewardScopes';
import { tenantById } from './tenant';
import { Prisma, type Tenant } from '@prisma/client';
import { ACCOUNT_CURRENCY, formatUsdCents, fromMinorUnits } from './money';
import { assembleReferralFunnel, funnelGroupSql,
  type FunnelGroupRow, type ReferralFunnel as FunnelShape } from './referralFunnelSpec';

// 推广返佣。**计佣**按下线每天的有效投注 × 按大类 / 场馆的比例,次日结算进推广人的
// 待领佣金(REFERRAL 账户),见 `referralDaily.ts`(PRD 2026-09-17-referral-turnover-commission)。
// 本文件留下的是:累计口径、旧逐局佣金的冲正(只作用于切换前的旧行)、领取、里程碑、漏斗。
// 旧的「逐局净亏」计提已于 2026-09-17 删除(ADR-52)。

const CUR = ACCOUNT_CURRENCY;

/**
 * **终身累计返佣 —— 全仓唯一口径。**
 *
 * ⚠️ 2026-08-07 盘点查出:这个数原来有**三套算法**,都叫「累计返佣」——
 * 玩家页对最近 50 条求和、后台「返佣记录」对最近 200 条求和、后台「转化漏斗」才是全量。
 * 后台自己两个页签就对不上,而三处**都没有任何「只显示最近 N 条」的提示**。
 * 推广人拿着自己页面上的数来对账,三方各说一套 —— 这是分佣纠纷的直接燃料。
 *
 * 收成一处:明细表可以分页(那是展示),但**「累计」必须是数据库求和**,永远不许由
 * 「取回来的那几行」加出来。
 */
export async function referralLifetimeTotals(
  tenantId: string, referrerIds?: string[],
): Promise<Map<string, Map<string, bigint>>> {
  const scope = referrerIds ? { referrerId: { in: referrerIds } } : {};
  // **旧逐局 + 新按天**(PO 2026-09-17 选 8A:累计总额新旧相加)。只加一边的形态是
  // 切换那天推广人的「累计佣金」突然掉回 0。
  const [oldRows, newRows] = await Promise.all([
    prisma.referralEarning.groupBy({ by: ['referrerId', 'currency'], where: { tenantId, ...scope }, _sum: { amount: true } }),
    prisma.referralDailyEarning.groupBy({ by: ['referrerId', 'currency'], where: { tenantId, ...scope }, _sum: { amountCents: true } }),
  ]);
  const out = new Map<string, Map<string, bigint>>();
  const add = (referrerId: string, currency: string, v: bigint) => {
    const byCur = out.get(referrerId) ?? new Map<string, bigint>();
    byCur.set(currency, (byCur.get(currency) ?? 0n) + v);
    out.set(referrerId, byCur);
  };
  for (const r of oldRows) add(r.referrerId, r.currency, r._sum.amount ?? 0n);
  for (const r of newRows) add(r.referrerId, r.currency, r._sum.amountCents ?? 0n);
  return out;
}

/** 单个推广人的终身累计(按币种)。玩家页与后台明细页共用。 */
export async function referralLifetimeFor(tenantId: string, referrerId: string) {
  return (await referralLifetimeTotals(tenantId, [referrerId])).get(referrerId) ?? new Map<string, bigint>();
}

/**
 * **冲正某一局已计提的旧逐局返佣 —— 全仓唯一实现。**
 *
 * 2026-09-17 起新规则按天结算、结算后到的退款不追回(PO 5A),本函数只对切换前产生的
 * `ReferralEarning` 旧行生效;切换后不再有新的旧行,它自然停用。收敛条件见 PRD §3.3。
 *
 * 谁该调:任何「这一注不算数了」的路径 —— 彩票整期冲正、三方退款/回滚、孤儿自愈退款。
 *
 * ⚠️ 2026-08-07 盘点查出:这段原来只长在彩票里,**三方的三条退款路径一条都不冲** ——
 * 注被撤销了,基于它算出的佣金还留在推广人待结算账户里,可以领走。方向是多发。
 * 抽成一处 + 守卫钉住「每条退款路径都要调它」,才不会下一条路径又漏。
 *
 * 口径:全额冲回受益人的待结算账户(**允许转负** —— 佣金可能已被领走,欠款要记着,
 * 由后续佣金抵扣),并删掉计提行。删行是有意的:`ReferralEarning` 是「这一局计提过」的
 * 整轮判据,留着会让同一局无法重算,也会让报表把撤销掉的佣金算进累计。
 */
export async function reverseReferralForRound(
  tx: Prisma.TransactionClient, tenantId: string, roundId: string,
): Promise<{ rows: number; reversedCents: bigint }> {
  const earnings = await tx.referralEarning.findMany({ where: { tenantId, roundId } });
  if (earnings.length === 0) return { rows: 0, reversedCents: 0n };
  const extAcc = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: ACCOUNT_CURRENCY });
  let total = 0n;
  for (const e of earnings) {
    const pendingAcc = await getOrCreateAccount(tx, {
      tenantId, type: 'REFERRAL', currency: e.currency, userId: e.referrerId,
    });
    await postJournal(tx, {
      tenantId, type: 'ADJUSTMENT', reference: `referral-reverse:${e.id}`, allowNegative: true,
      idempotencyKey: `referral:reverse:${e.id}`,
      metadata: { reason: 'referral_reverse', roundId: e.roundId, refereeId: e.refereeId },
      postings: [
        { account: pendingAcc, amount: -e.amount },
        { account: extAcc, amount: e.amount },
      ],
    });
    await tx.referralEarning.delete({ where: { id: e.id } });
    total += e.amount;
  }
  return { rows: earnings.length, reversedCents: total };
}

// Referrer's pending (claimable) commission per currency, from REFERRAL accounts.
//
// **只返正数**:领取路径要的是「现在能领多少」,负余额在那里没有意义。
// 欠款请走 `getReferralOwed` —— 两个问题,两个函数,别让调用方自己判符号。
export async function getReferralPending(tenantId: string, userId: string) {
  const accounts = await prisma.account.findMany({
    where: { tenantId, userId, type: 'REFERRAL' },
    select: { currency: true, balance: true },
  });
  return accounts.filter((a) => a.balance > 0n).map((a) => ({ currency: a.currency, balance: a.balance }));
}

/**
 * 推广人**欠平台**的佣金(正数表示欠多少),没有就返回空数组。
 *
 * ── 这个状态从哪来 ──────────────────────────────────────────────────────
 * 一笔注被撤销(三方退款 / 回滚 / 六合彩整期冲正)时要冲回对应佣金,
 * 而佣金**可能已经被领走**了 —— 那时待结算账户会被冲成负数,
 * 意思是「先欠着,后面新产生的佣金自动抵扣」。这是设计,不是异常。
 *
 * ── 为什么必须单独暴露出来 ───────────────────────────────────────────────
 * 此前 `getReferralPending` 把负余额直接**过滤掉**,玩家页于是显示 `$0.00`。
 * 玩家的体验是:明明有下线在玩,佣金却好几天纹丝不动,而且没有任何解释。
 * 这类「数字对不上又没人解释」的形态,最后一定变成客服工单,
 * 而客服同样看不出原因(后台显示的是负数,玩家看到的是 0)。
 */
export async function getReferralOwed(tenantId: string, userId: string) {
  const accounts = await prisma.account.findMany({
    where: { tenantId, userId, type: 'REFERRAL', balance: { lt: 0n } },
    select: { currency: true, balance: true },
  });
  return accounts.map((a) => ({ currency: a.currency, owed: -a.balance }));
}

/**
 * 推广佣金「现在能不能领」的**唯一口径**(2026-09-11,优惠中心 PRD §3.6)。
 * 推广页的领取按钮与「我的」待办都从这里取 —— 各算一遍的形态是「待办说可领、点进去按钮灰着」。
 *
 * 可领 = **任一币种**待结算 ≥ 最低领取门槛(与 `claimReferral` 的放行条件同一个);
 * `pendingUsdCents` 只是美元那一格的待结算,给展示用。两者可以不一致:接第二种结算币那天,
 * 「可领」可能来自别的币种而美元那格是 0 —— 调用方要能说「可领」而不写 $0.00。
 * 今天结算币只有 USD(`31183cd3`),碰不到这一支,但它有单测。
 *
 * 纯函数(无 IO),接口那边已经取过待结算,直接喂进来,不必再查一次。
 */
export function referralClaimOf(
  pending: { currency: string; balance: bigint }[],
  minClaimCents: bigint,
): { claimable: boolean; pendingUsdCents: bigint } {
  return {
    claimable: pending.some((p) => p.balance >= minClaimCents),
    pendingUsdCents: pending.find((p) => p.currency === ACCOUNT_CURRENCY)?.balance ?? 0n,
  };
}

/** 取数 + `referralClaimOf`。「我的」待办用它(推广页接口已有待结算,直接调纯函数)。 */
export async function referralClaimSummary(tenant: Tenant, userId: string) {
  const pending = await getReferralPending(tenant.id, userId);
  return referralClaimOf(pending, referralMinClaimCents(tenant));
}

export class ReferralClaimError extends DomainError {}

// Move claimable commission REFERRAL -> USER for currencies at/over the threshold.
export async function claimReferral(tenant: Tenant, userId: string): Promise<{ currency: string; amount: bigint }[]> {
  const minClaim = referralMinClaimCents(tenant);
  const pending = await getReferralPending(tenant.id, userId);
  const eligible = pending.filter((p) => p.balance >= minClaim);
  if (eligible.length === 0) {
    throw new ReferralClaimError(`未达最低领取门槛(${formatUsdCents(minClaim)})`);
  }

  return prisma.$transaction(async (tx) => {
    // ── 账号状态闸(2026-08-07 补)────────────────────────────────────────
    // **计提侧一直有这道闸,领取侧一直没有** —— 于是被封禁/冻结的推广人照样能
    // 把待结算佣金搬进可提现余额,再走提现。封号拦住的是他下注,不是他取钱。
    //
    // 必须**在事务内**判:封禁动作与领取请求会撞在一起,事务外判等于给了一个
    // 「先点领取、运营同时点封禁」的窗口(与 `betGate.assertUserActive` 同一条口径)。
    const me = await tx.user.findUnique({
      where: { id: userId }, select: { status: true, tenantId: true },
    });
    if (!me || me.tenantId !== tenant.id) throw new ReferralClaimError('账号不存在');
    if (me.status !== 'ACTIVE') {
      // 说清楚是账号状态,不是门槛 —— 否则玩家会反复点「领取」而永远看到「未达门槛」。
      throw new ReferralClaimError('账号当前不可领取佣金,请联系客服');
    }

    const claimed: { currency: string; amount: bigint }[] = [];
    for (const p of eligible) {
      const refAcc = await getOrCreateAccount(tx, { tenantId: tenant.id, type: 'REFERRAL', currency: p.currency, userId });
      const userAcc = await getOrCreateAccount(tx, { tenantId: tenant.id, type: 'USER', currency: p.currency, userId });
      // Read claimable balance UNDER a row lock (not the pre-tx snapshot): two
      // concurrent claims would otherwise both read the full balance and double-credit
      // USER while driving REFERRAL negative. The loser reads 0 here and skips.
      const [locked] = await tx.$queryRaw<{ balance: bigint }[]>`SELECT balance FROM "Account" WHERE id = ${refAcc.id} FOR UPDATE`;
      const amount = locked?.balance ?? 0n; // full available balance (under lock)
      if (amount <= 0n) continue;
      {
        // **领取类:lock 幂等,不落 RewardGrant**(ADR-21 第 3 条)。同一用户第二天
        // 再领一次是完全合法的,给它一个稳定 key 会被误判重复而拒发。幂等来自上面那把
        // FOR UPDATE 行锁 + 「输家读到 0 → continue」。币种循环与 minClaim 门槛留在本域。
        await claimClaimable(tx, {
          tenantId: tenant.id, userId, account: 'REFERRAL',
          currency: p.currency, amountCents: amount, reason: 'referral_claim',
        });
      }
      claimed.push({ currency: p.currency, amount });
    }
    return claimed;
  });
}

// ---- 里程碑 (milestones) -------------------------------------------------

/**
 * 有效邀请的门槛(PRD 2026-09-17 §3.4):一级下线「累计到账充值 ≥ X」且「新按天表里他作为这位推广人
 * 一级下线的有效投注合计 ≥ Y」。新规则没起算、或 X/Y 没填 → null(里程碑暂停)。
 * Y 只从新规则起算累计(旧期间没有按有效投注的数据),已登记为接受的风险。
 */
function inviteThresholds(tenant: Tenant): { x: bigint; y: bigint } | null {
  if (!referralTurnoverSince(tenant)) return null;
  const x = referralMinDepositCents(tenant);
  const y = referralMinTurnoverCents(tenant);
  return x === null || y === null ? null : { x, y };
}

/**
 * 「这个下线算不算有效邀请」的**判据本身**,抽成一个片段。
 *
 * 三个消费方共用它:数人头(单人)、补发扫描(全租户)、以及玩家推广页上**逐个下线**的那个标记。
 * **各写一遍的形态是「里程碑说有效 12 人,而列表里数出来只有 9 个打勾」** —— 两处代码单看都对,
 * 而玩家会拿着截图问客服,客服两边都解释不了。所以判据只许有这一份,
 * 谁要用就自己拼 SELECT(`test/referralMobile.test.ts` 钉着没有第二份)。
 */
function effectiveInvitePredicate(x: bigint, y: bigint) {
  return Prisma.sql`
      AND (
        SELECT COALESCE(SUM(d."creditedUsdCents"), 0) FROM "DepositOrder" d
        WHERE d."tenantId" = u."tenantId" AND d."userId" = u.id AND d.status = 'CREDITED'
      ) >= ${x}
      AND (
        SELECT COALESCE(SUM(e."turnoverCents"), 0) FROM "ReferralDailyEarning" e
        WHERE e."tenantId" = u."tenantId" AND e."refereeId" = u.id
          AND e."referrerId" = u."referredById" AND e.level = 1
      ) >= ${y}`;
}

/** 按推广人数有效邀请 —— 单人与补发扫描共用这一条 SQL,口径只有一份。 */
function effectiveInviteSql(tenantId: string, x: bigint, y: bigint, referrerId?: string) {
  return Prisma.sql`
    SELECT u."referredById" AS referrer, count(*)::bigint AS n
    FROM "User" u
    WHERE u."tenantId" = ${tenantId} AND u."referredById" IS NOT NULL
      ${referrerId ? Prisma.sql`AND u."referredById" = ${referrerId}` : Prisma.empty}
      ${effectiveInvitePredicate(x, y)}
    GROUP BY u."referredById"`;
}

/**
 * 这一页的哪几个下线是**有效邀请**(玩家推广页「我的邀请」每行那个标记,2026-09-22 设计稿)。
 *
 * 只问**这一页的这几个 id**(每页 ≤50),不扫全租户。判据与上面数人头的是同一个片段。
 * 租户没配门槛(`inviteThresholds` 为 null)时返回空集 —— 那种站点上「有效邀请」本来就恒为 0,
 * 给每个人都打勾是**伪造状态**,比不显示更糟。
 */
export async function effectiveInviteeIds(tenant: Tenant, referrerId: string, ids: readonly string[]): Promise<Set<string>> {
  const th = inviteThresholds(tenant);
  if (!th || ids.length === 0) return new Set();
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT u.id FROM "User" u
    WHERE u."tenantId" = ${tenant.id} AND u."referredById" = ${referrerId}
      AND u.id IN (${Prisma.join(ids)})
      ${effectiveInvitePredicate(th.x, th.y)}`);
  return new Set(rows.map((r) => r.id));
}

async function effectiveInviteCount(tenant: Tenant, referrerId: string): Promise<number> {
  const th = inviteThresholds(tenant);
  if (!th) return 0;
  const rows = await prisma.$queryRaw<Array<{ referrer: string; n: bigint }>>(effectiveInviteSql(tenant.id, th.x, th.y, referrerId));
  return Number(rows[0]?.n ?? 0n);
}

/**
 * 给**一个**推广人发出所有「已达标但还没发过」的里程碑档位。返回发出的档位数。
 *
 * ── 为什么要抽出来(2026-08-08)───────────────────────────────────────────
 * 原来这段只长在「下线首充」那条路径上,于是有两个洞,而两个都静默:
 *   ① **运营新增低门槛档位不追溯**:已经邀满 10 人的推广人,运营新加「邀 5 人送 $10」,
 *      他要等**下一个下线首充**才发得出;不再拉人就永久拿不到。而玩家页此时
 *      正显示「已达成,发放中」—— 界面说的和实际发生的对不上。
 *   ② **封禁期间错过的里程碑永久丢失**:下面这道状态闸挡住之后没有任何补发路径,
 *      解封了也不会回来。
 * 现在这段由两个调用方共用:充值即时路径(快)与补发扫描(全)。
 * 扫描每轮都重算,所以 ① 和 ② 都变成「下一轮自动补上」——**一个机制解决两件事**。
 *
 * 幂等锚不变:`ReferralMilestoneAward @@unique(tenantId, userId, threshold)`。
 * 扫描反复跑不会重发,这也是它敢做成「全量重算」的前提。
 */
async function awardMilestonesFor(args: {
  tenant: Tenant;
  referrerId: string;
  /** 已知的有效邀请数与已发档位;不传则现查(充值路径用现查,扫描用批量预算好的)。 */
  count?: number;
  already?: Set<number>;
}): Promise<number> {
  const tenantId = args.tenant.id;
  const milestones = referralMilestones(args.tenant);
  if (milestones.length === 0) return 0;

  // 总开关管的是**整个推广计划**,不只是佣金(2026-09-11 PO 定,盘点 #3)。
  // 此前它只接在计提入口上 —— 运营关了「启用推广返佣」,里程碑奖金照发、真金照出。
  // 与下面的状态闸同一口径:**不是丢弃,是这一轮跳过** —— 重新打开后,
  // 每日补发扫描会把关闭期间达标的档位补上(PO 选「补发」)。
  if (!referralEnabled(args.tenant)) return 0;

  // 新规则没起算 / 门槛没填 → 里程碑暂停(规则调整中)。起算后下一轮扫描补发。
  if (!inviteThresholds(args.tenant)) return 0;

  // 状态闸:封禁/冻结期间不发。**不是丢弃,是这一轮跳过** —— 解封后下一轮扫描会补上。
  const ref = await prisma.user.findFirst({ where: { id: args.referrerId, tenantId }, select: { status: true } });
  if (!ref || ref.status !== 'ACTIVE') return 0;

  const count = args.count ?? (await effectiveInviteCount(args.tenant, args.referrerId));
  const already = args.already ?? new Set(
    (await prisma.referralMilestoneAward.findMany({ where: { tenantId, userId: args.referrerId }, select: { threshold: true } }))
      .map((a) => a.threshold),
  );

  // D-1: gate the milestone reward behind wagering. >0 → grant a LOCKED bonus that
  // must be wagered reward×multiplier before it converts to cash (stops "open N
  // accounts, deposit min, cross the threshold, withdraw the cash" farming). 0 →
  // legacy behaviour: pay cash straight to the withdrawable balance.
  const wageringMult = referralMilestoneWageringMultiplier(args.tenant);
  const expiryDays = referralMilestoneExpiryDays(args.tenant);

  let awardedCount = 0;
  for (const m of milestones) {
    if (count < m.invites) break; // ascending — nothing further qualifies
    if (already.has(m.invites)) continue; // already awarded (avoids a unique-violation log)
    const rewardCents = BigInt(m.rewardCents);
    const budgetRef = scopeBudget('mech:referral_milestone');
    const idempotencyKey = keys.milestone(args.referrerId, m.invites);
    try {
      const awarded = await prisma.$transaction(async (tx) => {
        // Dedup: award each milestone once (rolls back the grant below on a race).
        // 原为 create() + 外层 catch P2002 —— 事务内唯一冲突会 ABORT 整个事务
        // (ADR-21 约束 1),且它是事务首条语句,一冲突后面全废。改 skipDuplicates
        // 后语义不变(都是"跳过这个里程碑"),但不再靠异常做控制流。
        const ins = await tx.referralMilestoneAward.createMany({
          data: [{ tenantId, userId: args.referrerId, threshold: m.invites, amountCents: rewardCents }],
          skipDuplicates: true,
        });
        if (ins.count === 0) return false;
        if (wageringMult > 0) {
          await grantLockedBonus(tx, {
            tenantId, userId: args.referrerId, amountCents: rewardCents,
            reason: 'bonus_grant', idempotencyKey, budgetRef,
            sourceType: 'referral_milestone', sourceRef: `milestone:${m.invites}`,
            campaignId: null, maxConvertCents: null,
            wageringRequiredCents: rewardCents * BigInt(wageringMult),
            // 有效期由租户配置决定(2026-08-08)。此前写死 30,而后台配置页
            // 正在向运营描述这个数字 —— 界面在解释一个不存在的参数。
            // **必须显式传**(#159):新原语的 expiryDays 是必填但无默认,
            // 漏传在类型上就过不去,传错则奖金提前过期且完全静默。
            expiryDays,
          });
        } else {
          await creditCash.grant(tx, {
            tenantId, userId: args.referrerId, amountCents: rewardCents,
            reason: 'referral_milestone', idempotencyKey, budgetRef,
            sourceType: 'referral_milestone',
            journalMeta: { threshold: m.invites }, // 玩家余额记录里那一列
            sourceMeta: { threshold: m.invites },
          });
        }
        return true;
      });
      if (!awarded) continue;
      awardedCount += 1;
    } catch (e) {
      // 兜底:改用 skipDuplicates 后这里正常不会再被触发,保留以防其他唯一约束。
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') continue;
      throw e;
    }
  }
  return awardedCount;
}

// Auto-award referral milestones after a deposit is credited. 新口径下「累计充值 ≥ X」
// 可能在任意一笔充值时才跨过,所以不再只看首充(原「只在首充时动」的快路径已删)。
// Best-effort; never blocks the deposit. 漏掉的情形由补发扫描兜住。
export async function applyReferralMilestones(order: { id: string; tenantId: string; userId: string }): Promise<void> {
  const tenant = await tenantById(order.tenantId);
  if (!tenant || referralMilestones(tenant).length === 0) return;

  const referee = await prisma.user.findFirst({ where: { id: order.userId, tenantId: order.tenantId }, select: { referredById: true } });
  const referrerId = referee?.referredById;
  if (!referrerId) return;

  await awardMilestonesFor({ tenant, referrerId });
}

/** 按天结算写完一级行后调:这位推广人一级下线的累计有效投注涨了,看看有没有新达标的档位。 */
export async function refreshReferralMilestones(tenant: Tenant, referrerId: string): Promise<number> {
  if (referralMilestones(tenant).length === 0) return 0;
  return awardMilestonesFor({ tenant, referrerId });
}

export interface MilestoneSweepSummary {
  tenantsScanned: number;
  referrersScanned: number;
  /** 本轮补发出去的档位数。>0 不是异常 —— 运营新增档位或推广人解封后就该有。 */
  awarded: number;
  /** 逐租户失败数。>0 = 有推广人这一轮该拿没拿到,且**不会自己重试到成功**。 */
  failed: number;
}

/**
 * 里程碑补发扫描(2026-08-08 新增)。逐租户重算每个推广人的达标档位,补发漏掉的。
 *
 * 覆盖两种「即时路径结构上够不到」的情形(详见 `awardMilestonesFor` 的注释):
 * 运营新增低门槛档位 · 推广人在封禁期间达标。
 *
 * ── 为什么敢做成全量重算 ────────────────────────────────────────────────
 * 幂等锚是 `ReferralMilestoneAward` 的唯一约束,重复跑只会 `skipDuplicates` 掉。
 * 所以这条任务**没有「跑多了会多发」的风险**,只有「跑一次要多久」的问题。
 *
 * ── 规模 ────────────────────────────────────────────────────────────────
 * 每租户 2 条聚合查询(推广关系 + 已充值下线)+ 1 条已发档位,**不是每人一次查询** ——
 * 逐人查会让这条任务的耗时随推广人数线性涨,而它每天只跑一次、没人盯着。
 * 真正的发放事务只对「算出来确实缺档位」的人开。
 */
export async function sweepReferralMilestones(): Promise<MilestoneSweepSummary> {
  const out: MilestoneSweepSummary = { tenantsScanned: 0, referrersScanned: 0, awarded: 0, failed: 0 };
  const tenants = await prisma.tenant.findMany({ where: { status: 'ACTIVE' } });

  for (const tenant of tenants) {
    if (referralMilestones(tenant).length === 0) continue; // 没配里程碑的租户不扫
    // 总开关关着的租户整家跳过 —— 只为省这一轮的查询;**判定的那道闸在共用发放函数里**,
    // 这里漏了也不会多发。开回后下一轮照常扫,关闭期间达标的档位随之补发(PO 2026-09-11 选「补发」)。
    if (!referralEnabled(tenant)) continue;
    out.tenantsScanned += 1;

    // ①+② 有效邀请数按推广人聚合,**一条查询下推数据库**(批四 ③,2026-08-25)。
    // 2026-09-17 口径换成新规则(累计充值 ≥ X 且一级累计有效投注 ≥ Y),与单人那条共用 `effectiveInviteSql`。
    const th = inviteThresholds(tenant);
    if (!th) continue;
    const grouped = await prisma.$queryRaw<Array<{ referrer: string; n: bigint }>>(effectiveInviteSql(tenant.id, th.x, th.y));
    const countByReferrer = new Map<string, number>(grouped.map((g) => [g.referrer, Number(g.n)]));
    if (countByReferrer.size === 0) continue;

    // ③ 已发过的档位,一次取全
    const awards = await prisma.referralMilestoneAward.findMany({
      where: { tenantId: tenant.id, userId: { in: [...countByReferrer.keys()] } },
      select: { userId: true, threshold: true },
    });
    const awardedBy = new Map<string, Set<number>>();
    for (const a of awards) {
      const set = awardedBy.get(a.userId) ?? new Set<number>();
      set.add(a.threshold);
      awardedBy.set(a.userId, set);
    }

    const milestones = referralMilestones(tenant);
    for (const [referrerId, count] of countByReferrer) {
      const already = awardedBy.get(referrerId) ?? new Set<number>();
      // 先在内存里判「有没有缺的档位」,有才开事务 —— 绝大多数推广人每轮都没有变化。
      const missing = milestones.some((m) => count >= m.invites && !already.has(m.invites));
      if (!missing) continue;
      out.referrersScanned += 1;
      try {
        out.awarded += await awardMilestonesFor({ tenant, referrerId, count, already });
      } catch (e) {
        // 一个推广人失败不该打断整轮(下一个人与他无关)。但**失败要被看见** ——
        // 计进 failed,由 `cronDegraded` 判据渲成黄灯;否则这就是又一个没人读的计数。
        out.failed += 1;
        console.error('[referral] 里程碑补发失败', tenant.slug, referrerId, e);
      }
    }
  }
  return out;
}

export interface MilestoneStatus {
  effectiveInvites: number;
  milestones: { invites: number; reward: string; awarded: boolean }[];
}

// Milestone progress for the player's referral page.
export async function getReferralMilestoneStatus(tenant: Tenant, userId: string): Promise<MilestoneStatus> {
  const milestones = referralMilestones(tenant);
  const [effectiveInvites, awarded] = await Promise.all([
    effectiveInviteCount(tenant, userId),
    prisma.referralMilestoneAward.findMany({ where: { tenantId: tenant.id, userId }, select: { threshold: true } }),
  ]);
  const awardedSet = new Set(awarded.map((a) => a.threshold));
  return {
    effectiveInvites,
    milestones: milestones.map((m) => ({
      invites: m.invites,
      reward: fromMinorUnits(BigInt(m.rewardCents), ACCOUNT_CURRENCY),
      awarded: awardedSet.has(m.invites),
    })),
  };
}

// ---- 转化漏斗 (funnel report, admin) -------------------------------------

export type { ReferralFunnel } from './referralFunnelSpec';

/**
 * 后台「推广返佣 → 转化漏斗」:邀请 → 首充 → 活跃 → 产生佣金,外加每推广人明细。
 *
 * ── 2026-09-05:不再把全租户被推荐用户拉进内存(盘点 #13)──────────────────────
 * 原实现第一步把 `User` 表里**所有带推广人的行**整表捞进内存(无分页、无上限),
 * 再拿这份 id 列表去五张表做超大 `IN`。按 10 万日活的规模目标,第一步就是十万行进内存,
 * 而最终只需要「每个推广人几个人、几笔」。
 * ⚠️ 上一段**不许把旧写法抄成一句真的查询代码** —— `tenantScopeGuard` 扫的是源码文本,
 *    分不出「主张」与「对旧主张的引用」,原样抄进注释会让隔离守卫当场误红(纪律 ②ʸ)。
 *
 * 照 `sweepReferralMilestones`(批四 ③,2026-08-25)的手法把聚合下推数据库:
 * **返回行数 = 有下线的推广人数**,比「全部推广对」低一个量级。
 *
 * **口径一个字没改** —— 判定与装配都在 `referralFunnelSpec.ts`(无 IO,有行为断言):
 * · 「活跃」仍是三源并集(自研局 ∪ 三方 BET ∪ 六合彩),少一源的形态是
 *   纯彩票玩家在漏斗里显示成「没投过注」(H7 修过一次);
 * · 「产生佣金」仍按**全租户** `ReferralEarning` 的 refereeId 去重 ——
 *   它有意不受当前推广关系限制(下线的 `referredById` 后来被清掉,佣金也已经发生过)。
 */
export async function referralFunnel(tenantId: string): Promise<FunnelShape> {
  // ① 主查询:按推广人聚合 invited / deposited / active,一条查询下推数据库。
  //    SQL 全文由 `funnelGroupSql()` 生成(常量拼装,唯一参数 `$1` = tenantId),
  //    所以单测读到的就是真正会执行的那条语句。
  //    ⚠️ 裸 SQL **不被 `tenantScopeGuard` 扫到** —— 每张表的 where 里都显式带租户条件
  //    (外层 `u."tenantId" = $1`,各 EXISTS 里 `x."tenantId" = u."tenantId"`),
  //    由 `test/referralFunnel.test.ts` 那条「每个 EXISTS 都要带 tenantId」看着。
  const groups = await prisma.$queryRawUnsafe<FunnelGroupRow[]>(funnelGroupSql(), tenantId);
  const referrerIds = groups.map((g) => g.referrer);

  const [commissionedRows, earnByReferrer, refUsers, pendingAccts] = await Promise.all([
    // ② 产生过佣金的被推荐人**去重数**。原来是把全租户 `ReferralEarning` 整表
    //    `findMany` 进内存再 `new Set(...)`,只为了得到这一个数字。
    //    **旧逐局 ∪ 新按天**(新表只数金额 > 0 的行 —— 0 金额行是「没给」的留痕,不算产生过佣金)。
    prisma.$queryRaw<Array<{ n: number }>>`
      SELECT count(DISTINCT x."refereeId")::int AS n FROM (
        SELECT e."refereeId" FROM "ReferralEarning" e WHERE e."tenantId" = ${tenantId}
        UNION
        SELECT d."refereeId" FROM "ReferralDailyEarning" d WHERE d."tenantId" = ${tenantId} AND d."amountCents" > 0
      ) x`,
    // ③ 终身累计佣金按推广人聚合 —— 与玩家页、汇总同一个口径(旧 + 新)
    referralLifetimeTotals(tenantId),
    // ④⑤ 显示名与待结算余额:key 集合是**推广人**,本来就是推广人数量级,维持原样
    referrerIds.length
      ? prisma.user.findMany({ where: { tenantId, id: { in: referrerIds } }, select: { id: true, username: true } })
      : Promise.resolve([]),
    referrerIds.length
      ? prisma.account.findMany({ where: { tenantId, type: 'REFERRAL', userId: { in: referrerIds }, currency: CUR }, select: { userId: true, balance: true } })
      : Promise.resolve([]),
  ]);

  return assembleReferralFunnel({
    groups,
    commissionedReferees: commissionedRows[0]?.n ?? 0,
    commissionByReferrer: new Map([...earnByReferrer].map(([id, byCur]) => [id, byCur.get(CUR) ?? 0n])),
    nameByReferrer: new Map(refUsers.map((u) => [u.id, u.username])),
    pendingByReferrer: new Map(pendingAccts.map((a) => [a.userId as string, a.balance])),
  });
}
