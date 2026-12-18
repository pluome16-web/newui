import 'server-only';
import { Prisma, type Tenant, type VipRewardType } from '@prisma/client';
import { prisma } from './prisma';
import { creditCash, grantLockedBonus, keys } from './rewards';
import { scopeBudget } from './rewardScopes';
import { vipEnabled, getVipTiers, tierAt, rewardWagerCfg, weeklyStipendDay, monthlyStipendDay, birthdayMinSetDays, weeklyEnabled, monthlyEnabled, type VipRewardKind } from './vipConfig';
import { wagerScopeSnapshot, xpForBet } from './gamePlane';
import type { WagerScopeV2 } from './wagerVenueSpec';
import { venueOfGame } from './venues';
import { resolveVenueKey, venueResolveTally, venueTallySummary, type VenueResolveTally } from './venueResolveTally';
import { gameCodeFor } from './lottery';
import { stipendGate, stipendThresholdsOf, stipendAmountOf, type StipendKind } from './vipStipendSpec';
import { REWARD_LABEL } from './playerRewardsSpec';
import { tenantTzOffsetMin } from './tenant';
import { rebateDateKey, rebateDayWindowUtc } from './rebate';
import { isoWeekday, addDaysKey, dayOfMonth, prevMonthSameDayKey } from './vipPeriods';
import { sendToTenantUsers } from './notifications';
import { AnalyticsEvents } from './analyticsEvents';
import { failureNoter, failureSummary, type FailureNoter, type SweepFailures } from './sweepFailures';
import { uniqueConflictOn, VIP_REWARD_UNIQUE } from './uniqueConflictSpec';
import { refundsByOriginalBetDay } from './rebateAccrual';
import { pushVoidDeductByBetDay } from './pushVoidRead';
import { netTurnoverCents } from './roundReversalSpec';
import { formatUsdCents } from './money';

// VIP 四件套礼金发放 (§3.4). 升级礼金即时(下注结算后 best-effort);周/月礼金 + 生日
// 礼金由调度器每小时 tick 判界结算。全部幂等 by VipReward 唯一键 (tenant,user,type,periodKey):
// 免打码 → EXTERNAL→USER 直入余额;需打码 → `rewards.grantLockedBonus` 建锁定奖金(带游戏范围快照)。
// (2026-09-19 T19:此处原写 `grantLockedBonusInTx` —— 那个函数早已 0 调用方,当日作为死代码删除。)

const KIND_OF: Record<VipRewardType, VipRewardKind> = { LEVEL_UP: 'levelUp', WEEKLY: 'weekly', MONTHLY: 'monthly', BIRTHDAY: 'birthday' };
// 礼金类型的中文名**只有一份**(`playerRewardsSpec.REWARD_LABEL`,玩家页 / 360 抽屉 / 租户报表 /
// 站内信标题共用)。2026-09-05 改名「俸禄→礼金」时这里与 `tenantReports.ts` 各自维护着一份,
// 改名必漂一边,所以收成一处。
const LABEL = REWARD_LABEL;

// ---- 发放 chokepoint --------------------------------------------------------

// Grant one VIP reward. Idempotent by (tenant,user,type,periodKey) — the VipReward
// create is the guard (P2002 = already granted → no-op). amount<=0 → skip. wagerX=0 →
// 免打码直入余额;≥1 → 锁定奖金 required=金额×wagerX,范围 = 礼金自身 scope 或全局打码贡献。
// Returns true only when newly granted (used by callers for counting).
export async function grantVipReward(tenant: Tenant, args: {
  userId: string; type: VipRewardType; periodKey: string; tierLevel: number; amountCents: bigint;
}): Promise<boolean> {
  if (args.amountCents <= 0n) return false;
  const kind = KIND_OF[args.type];
  const wcfg = rewardWagerCfg(tenant, kind);
  // 礼金自己配过范围就用它;没配才取租户当前的打码贡献快照(T09 起是 v2 · 按场馆)。
  // ⚠️ **勘误(2026-09-09,T01)**:本段原写「那多半是一份 v1 存量配置,推进侧按 `v` 分流」——
  // 按 `v` 分流那条路**已删**。冻下来的这份快照,推进侧只看它**是不是 `null`**
  // (`null` = 全游戏 100%),价目一律读租户当前配置。写入侧本身一个字没改(停读不停写)。
  const scope: WagerScopeV2 | null = (wcfg.scope as WagerScopeV2 | null) ?? wagerScopeSnapshot(tenant);

  // Fast path for the common re-run (scheduler ticks hourly on the settle day): skip the
  // whole tx — and avoid the P2002 driver log — when the row already exists. The create
  // below is still the authoritative guard for the concurrent first-grant race.
  const existing = await prisma.vipReward.findUnique({
    where: { tenantId_userId_type_periodKey: { tenantId: tenant.id, userId: args.userId, type: args.type, periodKey: args.periodKey } },
    select: { id: true },
  });
  if (existing) return false;

  const uniq = { tenantId: tenant.id, userId: args.userId, type: args.type, periodKey: args.periodKey };
  let granted = false;
  try {
    // **从事务里 return,不再靠闭包变量**:原先 `granted = true` 是回调最后一句,
    // 但提交本身失败时它已被置位 → 会为一笔没落库的钱发"到账"站内信。
    granted = await prisma.$transaction(async (tx) => {
      // 幂等闸 FIRST。原为 create() + 外层 catch P2002 —— 而事务内唯一冲突会 ABORT
      // 整个事务(ADR-21 约束 1,本文件正是该约束的举证现场::36 的事务外预查就是
      // 为了绕开它)。改 createMany({skipDuplicates}) 后,并发输家干净返回,事务不被毒化。
      const ins = await tx.vipReward.createMany({ data: [{ ...uniq, tierLevel: args.tierLevel, amountCents: args.amountCents }], skipDuplicates: true });
      if (ins.count === 0) return false; // 并发首发的输家
      const rec = await tx.vipReward.findUniqueOrThrow({ where: { tenantId_userId_type_periodKey: uniq }, select: { id: true } });

      // v2 键与 VipReward 唯一键一一对应,故 ins.count===1 时正常必然 granted。
      // 若不然(域行被人工删过而键还在),说明钱早已发出 —— 补记的这行是对的,
      // 但不再发第二次通知、也不计入 granted 计数。
      const idempotencyKey = keys.vip(args.userId, args.type, args.periodKey);
      const budgetRef = scopeBudget('mech:vip');

      if (wcfg.wagerX <= 0) {
        // 免打码:EXTERNAL → USER 直入可提现。
        {
          const res = await creditCash.grant(tx, {
            tenantId: tenant.id, userId: args.userId, amountCents: args.amountCents,
            reason: 'vip_reward', idempotencyKey, budgetRef, sourceType: `vip_${kind}`,
            // 三个字段今天就出现在玩家余额变动记录里(getUserLedgerHistory),须原样保留。
            journalMeta: { rewardType: args.type, periodKey: args.periodKey, tierLevel: args.tierLevel },
            sourceMeta: { rewardType: args.type, periodKey: args.periodKey, tierLevel: args.tierLevel },
          });
          if (!res.granted) return false;
          await tx.vipReward.update({ where: { id: rec.id }, data: { journalId: res.journalId } });
        }
      } else {
        // 需打码:自动建锁定奖金,范围快照随礼金冻结。
        {
          const res = await grantLockedBonus(tx, {
            tenantId: tenant.id, userId: args.userId, amountCents: args.amountCents,
            reason: 'bonus_grant', idempotencyKey, budgetRef,
            sourceType: `vip_${kind}`, sourceRef: `${args.type}:${args.periodKey}`,
            campaignId: null, maxConvertCents: null,
            wageringRequiredCents: args.amountCents * BigInt(wcfg.wagerX),
            expiryDays: wcfg.expiryDays,
            // **范围快照必须随礼金冻结**:漏传等于把这笔奖金的打码范围放开成全游戏 100%,
            // 玩家可拿高贡献游戏刷穿本该受限的打码要求(金额全对,静默失效)。
            // 与 bonus.ts 同一处理:`WagerScopeV2` 是具名接口,缺索引签名故不匹配
            // Prisma 的 InputJsonValue,需显式收窄(2026-09-09 T01 把类型从 v1∪v2 的
            // `AnyWagerScope` 收敛到 `WagerScopeV2` 之后,要多绕一次 `unknown`)。
            wageringGameScope: (scope ?? undefined) as unknown as Prisma.InputJsonValue | undefined,
          });
          if (!res.granted) return false;
          await tx.vipReward.update({ where: { id: rec.id }, data: { grantId: res.bonusGrantId } });
        }
      }
      await AnalyticsEvents.vipRewardGranted(tx, {
        tenantId: tenant.id, userId: args.userId, type: args.type, periodKey: args.periodKey,
        tierLevel: args.tierLevel, amountCents: args.amountCents, wagered: wcfg.wagerX > 0,
      });
      return true;
    });
  } catch (e) {
    // 兜底:只认 **VipReward 自己那一维**(`uniqueConflictOn`,纯层可跑)。
    //
    // ⚠️ **勘误(2026-09-09,T06 / 分诊 C3-25)**:本处原写
    // 「兜底:改用 skipDuplicates 后 VipReward 不再抛 P2002,保留以防其他唯一约束」+
    // `if (code === 'P2002') return false; // 已发放`。**注释自己写明了这个口子是给别的约束用的,
    // 而它把别的约束一律翻译成「已发放」** —— 真发放走 `createMany({skipDuplicates})`,
    // VipReward 早已不抛 P2002,所以还能抛到这里的**只剩事务里的别人**
    // (`postJournal` 的 `JournalEntry @@unique([tenantId, idempotencyKey])`、
    // `BonusGrant @@unique([campaignId, sourceRef])`)。那种情形下**一分钱没发**,
    // 而函数返回 false = 调用方按「跳过」计数:不发钱、不报错、也不计数,
    // 服务状况页恒绿(合入清单④,静默失败是最坏形态)。
    //
    // 真正会**卡死**的边界:`RewardGrant(tenantId, idempotencyKey)` 已存在而 `VipReward`
    // 行被人工删过 —— 那之后每次重试都说「已发过」,这笔礼金永远发不出去。
    //
    // 现在:撞的是 VipReward 那一维 → 真·已发放,干净返回 false;**其余一律抛** ——
    // 三个调用方(settleStipend / settleBirthday / backfillLevelUpRewards)的
    // `catch (e) { fail.noteItem(e); }` 会把它计进 `itemErrors`,经 `DEGRADED_OF['vip-*']`
    // 在服务状况页标黄并说清「N 个玩家该拿的这一轮没拿到」。
    // **合法重投不受影响**:那条路走 `:56` 的事务外预查与 `skipDuplicates`,根本到不了这里。
    if (uniqueConflictOn(e, VIP_REWARD_UNIQUE)) return false; // 已发放
    throw e;
  }

  if (granted) {
    const amount = formatUsdCents(args.amountCents);
    const mode = wcfg.wagerX > 0 ? `需打码 ${wcfg.wagerX}× 后转可提现` : '已直接入余额';
    await sendToTenantUsers({
      tenantId: tenant.id, senderLabel: 'VIP 俱乐部', targetUserId: args.userId,
      title: `${LABEL[args.type]}到账`, body: `您的 VIP${args.tierLevel} ${LABEL[args.type]} ${amount} 已发放(${mode})。`,
    }).catch(() => {});
  }
  return granted;
}

// 升级礼金:逐级补发 (fromLevel, toLevel]。每级幂等 periodKey=`L{level}`(终身一次,降级
// 重升不重发)。金额取该级 levelUpCents。从 vipXp.materializeVipLevel post-commit 调。
export async function grantLevelUpRewards(tenant: Tenant, userId: string, fromLevel: number, toLevel: number): Promise<void> {
  if (!vipEnabled(tenant) || toLevel <= fromLevel) return;
  const tiers = getVipTiers(tenant);
  for (let lv = fromLevel + 1; lv <= toLevel; lv++) {
    const tier = tierAt(tiers, lv);
    await grantVipReward(tenant, { userId, type: 'LEVEL_UP', periodKey: `L${lv}`, tierLevel: lv, amountCents: tier.levelUpCents }).catch(() => {});
  }
}

// ---- 周/月礼金的两个门槛口径 ------------------------------------------------

/**
 * 本周期**新得经验值** per user,按 UTC [start,end) 窗口内的下注行**重算**(2026-09-05 PRD §3.3)。
 *
 * **不读 `User.vipXp`** —— 那是终身累计,减不出周期。重算 = 实际入账:`addVipXpInTx` 是裸
 * increment、无封顶无取整,所以按下注行算出来的周期经验与当时真加进去的逐位相同。
 *
 * ⚠️ **「与实际入账同一个口径」的载体是 `xpForBet` 这一个函数,不是这里的算式**
 * (2026-09-08 战役 T12):经验已改成 **有效投注 × 系数**,与返水、打码共用同一个底数。
 * 门槛侧要是自己乘一遍系数(或者忘了乘),运营看到的「本周期经验」就与玩家真涨的对不上,
 * 而两处代码单看都对。所以这里只喂**原始注额**进 `xpForBet`,折算由它一家做。
 *
 * 三源与减回滚**与返水日结同源**(`rebateAccrual.settleDailyRebateForDate`):自研局(SETTLED)/
 * 三方 BET / 六合彩 WON|LOST(按 settledAt 归期),按 (用户, 游戏) 聚合后逐游戏过 `xpForBet`。
 * **被撤销的注不算数**(2026-09-04 盘点 #1):三方回滚只写 REFUND 行、不改原 BET 行,只加 BET 的话
 * 退掉的注仍然顶得起门槛;回滚按**原注那一天**归窗(`refundsByOriginalBetDay`,PRD D-6),
 * 减法与实际入账同形(`reverseVipXpInTx` 退的也是 xpForBet(退款额)),最后夹到 0。
 */
export async function periodXpByUser(
  tenant: Tenant, start: Date, end: Date, venueTally: VenueResolveTally = venueResolveTally(),
): Promise<Map<string, bigint>> {
  const tenantId = tenant.id;
  const map = new Map<string, bigint>();
  const refunds = new Map<string, bigint>();
  const bump = (m: Map<string, bigint>, u: string, v: bigint) => m.set(u, (m.get(u) ?? 0n) + v);
  // ⚠️ **这里曾经逐款游戏去查五层继承键**(`gamePlaneKeys`,per-game 缓存)。经验改按
  // 有效投注系数算之后 `xpForBet` 不再读那两把 key —— 留着就是对每款玩过的游戏各发三条
  // 查询、算出一个没人读的值。
  //
  // 2026-09-09(T02)起 `kind` 又回来了,但理由完全不同:系数按**场馆行**取价,
  // 而归属解析要 `(租户, 游戏码, kind)`。三条源的 `kind` 各不相同(自研局 inhouse /
  // 三方注与回滚 provider / 六合彩 inhouse),混用会把一款游戏解析到别的行上。
  //
  // ⚠️ **按 `kind|游戏码` 缓存**:下面四条源都是 `(用户 × 游戏)` 的聚合行,
  // 同一款游戏会被几百个用户各带一遍 —— 不缓存就是逐行查库(归属与用户无关)。
  // 三态照原样传下去:命中 `key` / 已解析归不到 `null`(经验不涨)/ 查库失败 `undefined`
  // (→ 100%)。**catch 落 `undefined` 不落 `null`** —— 一次抖动让这一周期的经验按 0 算,
  // 门槛会把本该领礼金的人判成没达标,而重放一次就好了的东西没人会回来重放。
  // 三态与「失败落 undefined」收在 `resolveVenueKey` 一处;失败同时计进 `venueTally`(T04),
  // 由周 / 月礼金那两条任务摊进 summary —— 按 100% 算的经验可能让门槛判错,不数就没人知道。
  const venueByGame = new Map<string, string | null | undefined>();
  const venueKeyOf = async (gameCode: string, kind: 'inhouse' | 'provider') => {
    const key = `${kind}:${gameCode}`;
    if (venueByGame.has(key)) return venueByGame.get(key);
    const venueKey = await resolveVenueKey(() => venueOfGame(tenantId, gameCode, kind), venueTally);
    venueByGame.set(key, venueKey);
    return venueKey;
  };
  const xpOf = async (gameCode: string, cents: bigint, kind: 'inhouse' | 'provider') =>
    xpForBet(tenant, gameCode, cents, { venueKey: await venueKeyOf(gameCode, kind) });

  const gr = await prisma.gameRound.groupBy({ by: ['userId', 'game'], where: { tenantId, status: 'SETTLED', createdAt: { gte: start, lt: end } }, _sum: { betAmount: true } });
  for (const r of gr) bump(map, r.userId, await xpOf(r.game, r._sum.betAmount ?? 0n, 'inhouse'));
  const pt = await prisma.providerTransaction.groupBy({ by: ['userId', 'gameCode'], where: { tenantId, type: 'BET', createdAt: { gte: start, lt: end } }, _sum: { amount: true } });
  for (const r of pt) bump(map, r.userId, await xpOf(r.gameCode ?? '', r._sum.amount ?? 0n, 'provider'));
  for (const r of await refundsByOriginalBetDay(tenantId, start, end)) {
    bump(refunds, r.userId, await xpOf(r.gameCode ?? '', r.refundCents, 'provider'));
  }
  // 和局退本的局不涨经验(PRD 2026-10-11-live-push-void),与日结内核同一份认定记录、同一个归日。
  for (const v of await pushVoidDeductByBetDay(tenantId, start, end)) {
    bump(refunds, v.userId, await xpOf(v.gameCode, v.deductCents, 'provider'));
  }
  // 第三源:六合彩有效投注(WON/LOST,按 settledAt 归期)计入,否则纯彩票玩家永不达标。
  // 玩法码**必须用 `gameCodeFor`**(2026-09-04 盘点 #8:手拼分隔符错一个字符,六合彩就落进别的分组)。
  // (六合彩整期冲正把注单置 VOIDED,自动移出这一源,不需要单独减。)
  const lb = await prisma.lotteryBet.groupBy({ by: ['userId', 'lotteryCode', 'play'], where: { tenantId, status: { in: ['WON', 'LOST'] }, settledAt: { gte: start, lt: end } }, _sum: { amountCents: true } });
  for (const r of lb) bump(map, r.userId, await xpOf(gameCodeFor(r.play, r.lotteryCode), r._sum.amountCents ?? 0n, 'inhouse'));
  // 减完夹到 0(负数会让「达没达标」反过来判)。
  for (const [u, v] of map) map.set(u, netTurnoverCents(v, refunds.get(u) ?? 0n));
  return map;
}

/**
 * 本周期**到账充值** per user(USD 分)。口径(PRD §3.3):`DepositOrder` 状态 CREDITED 且
 * `creditedAt` 落在 [start,end) —— 充值按**到账时间**归期(PO 裁定)。
 *   · `REVERSED` 不算:冲正只改状态、`creditedUsdCents` 不清零(`deposits.ts` reverse 路径),
 *     不按 status 排除的话被退回的充值照样顶门槛;
 *   · `CREATED` / `CONFIRMING` 未到账的不算;
 *   · **人工调额不算充值**:`manualCredit` 不建充值单 —— 运营手工加钱不该让玩家领礼金(PRD 明写)。
 * 加密与法币都在这一张表,一起算。
 */
export async function periodDepositByUser(tenantId: string, start: Date, end: Date): Promise<Map<string, bigint>> {
  const rows = await prisma.depositOrder.groupBy({
    by: ['userId'],
    where: { tenantId, status: 'CREDITED', creditedAt: { gte: start, lt: end } },
    _sum: { creditedUsdCents: true },
  });
  return new Map(rows.map((r) => [r.userId, r._sum.creditedUsdCents ?? 0n]));
}

// ---- 周/月礼金 --------------------------------------------------------------

type Stipend = StipendKind;

/**
 * `settleStipend` 对外部世界的六个触点。**默认走真实实现**(prisma / grantVipReward);
 * 只有单测会注入假件 —— 用来把「关闭期间先推进水位再返回」(D-3)与「双门槛接线」这两条
 * 做成**行为**用例,而不是 grep 源码(纪律 ②ˣ / ②⁗)。流程本身一行不因它改变。
 */
export interface StipendDeps {
  readWatermark(key: string): Promise<string | null>;
  writeWatermark(key: string, value: string): Promise<void>;
  periodXpByUser: typeof periodXpByUser;
  periodDepositByUser: typeof periodDepositByUser;
  /** 游标分批取用户(`orderBy id asc, take 500`),与实现里的 where 一致。 */
  listUsers(tenantId: string, minLevel: number, cursor: string | undefined): Promise<{ id: string; vipLevel: number }[]>;
  grant: typeof grantVipReward;
}

const REAL_STIPEND_DEPS: StipendDeps = {
  readWatermark: async (key) => (await prisma.systemState.findUnique({ where: { key }, select: { value: true } }))?.value ?? null,
  writeWatermark: async (key, value) => {
    await prisma.systemState.upsert({ where: { key }, create: { key, value }, update: { value } });
  },
  periodXpByUser,
  periodDepositByUser,
  listUsers: (tenantId, minLevel, cursor) => prisma.user.findMany({
    where: { tenantId, vipLevel: { gte: minLevel } },
    select: { id: true, vipLevel: true },
    orderBy: { id: 'asc' },
    take: 500,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  }),
  grant: grantVipReward,
};

// Settle one tenant's stipend for the just-closed period, if today (tenant tz) is its
// settle day. Idempotent (VipReward unique). 金额/门槛按用户当前等级取值。
// `venueTally`(T04):周期经验重放里场馆解析失败的计数器,由 `settle*StipendAll` 整轮共用一个传进来。
// 放在最后一个参数、带默认值:单测按位置传 `deps`,不必改。
export async function settleStipend(tenant: Tenant, kind: Stipend, now: Date, fail: FailureNoter, deps: StipendDeps = REAL_STIPEND_DEPS, venueTally: VenueResolveTally = venueResolveTally()): Promise<{ granted: number }> {
  if (!vipEnabled(tenant)) return { granted: 0 };
  const tz = tenantTzOffsetMin(tenant);
  const todayKey = rebateDateKey(now, tz);
  const type: VipRewardType = kind === 'weekly' ? 'WEEKLY' : 'MONTHLY';

  let periodStartKey: string;
  if (kind === 'weekly') {
    if (isoWeekday(todayKey) !== weeklyStipendDay(tenant)) return { granted: 0 };
    periodStartKey = addDaysKey(todayKey, -7);
  } else {
    if (dayOfMonth(todayKey) !== monthlyStipendDay(tenant)) return { granted: 0 };
    periodStartKey = prevMonthSameDayKey(todayKey, monthlyStipendDay(tenant));
  }
  const periodKey = periodStartKey;

  // 结算日变更从下一周期生效(PRD §3.4:当期已按旧界结算的不重算)。水位存上次已结算的
  // 周期结束日(= 结算当日 todayKey);新周期起始早于它 = 与已发周期重叠 → 跳过,避免改结算日
  // 后重复发放。dateKey 同格式,字符串比较即时序比较。(调度器已串行化同 job,无并发。)
  const wmKey = `vip:${kind}:${tenant.id}`;
  const wm = await deps.readWatermark(wmKey);
  if (wm && periodStartKey < wm) return { granted: 0 };

  // 租户开关(2026-09-05 PRD §3.2,D-3「关闭期间不补发」):结算日命中、开关关着 →
  // **先推进水位到今天,再返回**。顺序承重:先 return 后写水位的话,水位停在上次开着的那个
  // 周期,开关一开回来,下一个 tick 就把关闭期间的整个周期一次性补发出去 —— 而两边代码单看都对。
  // 非结算日的早返(上面两处)不推进水位,照旧。`test/vipStipendGate.test.ts` 用行为用例钉住。
  const switchOn = kind === 'weekly' ? weeklyEnabled(tenant) : monthlyEnabled(tenant);
  if (!switchOn) {
    await deps.writeWatermark(wmKey, todayKey);
    return { granted: 0 };
  }

  const start = rebateDayWindowUtc(periodStartKey, tz)[0];
  const end = rebateDayWindowUtc(todayKey, tz)[0];

  const tiers = getVipTiers(tenant);
  const stipendLevels = tiers.filter((t) => stipendAmountOf(t, kind) > 0n).map((t) => t.level);
  if (stipendLevels.length === 0) return { granted: 0 };

  // 双门槛的两个口径各算一次(全租户、按用户聚合),判定在纯层 `stipendGate`。
  const periodXp = await deps.periodXpByUser(tenant, start, end, venueTally);
  const periodDeposit = await deps.periodDepositByUser(tenant.id, start, end);
  // `>= min` (not `IN`): a user whose only-up vipLevel sits ABOVE a later-shrunk tier
  // table must still be reached — tierAt clamps them to the top tier's amount; the
  // amount<=0 guard below skips in-range levels that carry no stipend.
  // 游标分批(批四 ③,2026-08-25):此前一次把全租户达标用户拉进内存 ——
  // 评估登记的「规模 = 极小」接受项之一,10 万用户时是长扫大查询、与线上流量抢库。
  // 分批不改口径:同样的 where、同样的遍历顺序无关性(每人独立发放,幂等锚各自的)。
  let granted = 0;
  let cursor: string | undefined;
  for (;;) {
    const users = await deps.listUsers(tenant.id, Math.min(...stipendLevels), cursor);
    if (users.length === 0) break;
    cursor = users[users.length - 1].id;
    for (const u of users) {
      const tier = tierAt(tiers, u.vipLevel);
      const amount = stipendAmountOf(tier, kind);
      if (amount <= 0n) continue;
      const verdict = stipendGate({
        thresholds: stipendThresholdsOf(tier, kind),
        periodXpCents: periodXp.get(u.id) ?? 0n,
        periodDepositCents: periodDeposit.get(u.id) ?? 0n,
      });
      if (!verdict.ok) continue; // 两条门槛都没过 → 不发不通知(维持「未达不通知」)
      // 逐人 catch 照旧不阻断(一个人发不出去不该拖垮整个租户),但**不再不留痕**(盘点 #5)——
      // 原来是 `.catch(() => false)`:那个人的礼金没到账,而 tenantErrors 仍是 0、页面全绿。
      try {
        if (await deps.grant(tenant, { userId: u.id, type, periodKey, tierLevel: u.vipLevel, amountCents: amount })) granted += 1;
      } catch (e) { fail.noteItem(e); }
    }
  }
  // 推进水位到本次周期结束日。放行后写,partial-fail(抛错)则不更新,下 tick 重试(幂等)。
  await deps.writeWatermark(wmKey, todayKey).catch(() => {});
  return { granted };
}

// ---- 生日礼金 ---------------------------------------------------------------

async function settleBirthday(tenant: Tenant, now: Date, fail: FailureNoter): Promise<{ granted: number }> {
  if (!vipEnabled(tenant)) return { granted: 0 };
  const tz = tenantTzOffsetMin(tenant);
  const todayKey = rebateDateKey(now, tz);
  const year = todayKey.slice(0, 4);
  const todayMmdd = todayKey.slice(5); // "MM-DD"
  const leapToday = new Date(Date.parse(`${year}-02-29T00:00:00Z`)).getUTCMonth() === 1; // 本年是否闰年
  const cutoff = new Date(now.getTime() - birthdayMinSetDays(tenant) * 86_400_000);

  const tiers = getVipTiers(tenant);
  const bdayLevels = tiers.filter((t) => t.birthdayCents > 0n).map((t) => t.level);
  if (bdayLevels.length === 0) return { granted: 0 };

  // 游标分批(批四 ③):与周/月礼金同一处理。生日 + 已设满冷静期的谓词已把候选集缩小,
  // 但它的上限仍是"全租户当天生日的达标用户",分批是下限保障不是优化。
  let granted = 0;
  let cursor: string | undefined;
  for (;;) {
  const users = await prisma.user.findMany({
    // `>= min` so users clamped above a shrunk tier table aren't skipped; grantVipReward
    // no-ops when the resolved tier's birthdayCents is 0.
    where: { tenantId: tenant.id, vipLevel: { gte: Math.min(...bdayLevels) }, birthday: { not: null }, birthdaySetAt: { lte: cutoff } },
    select: { id: true, vipLevel: true, birthday: true },
    orderBy: { id: 'asc' },
    take: 500,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });
  if (users.length === 0) break;
  cursor = users[users.length - 1].id;
  for (const u of users) {
    if (!u.birthday) continue;
    const bd = u.birthday;
    const bMmdd = `${String(bd.getUTCMonth() + 1).padStart(2, '0')}-${String(bd.getUTCDate()).padStart(2, '0')}`;
    // 02-29 出生者在非闰年按 02-28 触发。
    const match = bMmdd === todayMmdd || (bMmdd === '02-29' && !leapToday && todayMmdd === '02-28');
    if (!match) continue;
    const tier = tierAt(tiers, u.vipLevel);
    // 逐人留痕,理由同周/月礼金那一处(盘点 #5)。
    try {
      if (await grantVipReward(tenant, { userId: u.id, type: 'BIRTHDAY', periodKey: year, tierLevel: u.vipLevel, amountCents: tier.birthdayCents })) granted += 1;
    } catch (e) { fail.noteItem(e); }
  }
  }
  return { granted };
}

// ---- 调度器入口 (all active tenants) ---------------------------------------

async function activeVipTenants(): Promise<Tenant[]> {
  const tenants = await prisma.tenant.findMany({ where: { status: 'ACTIVE' } });
  return tenants.filter((t) => vipEnabled(t));
}

// 三条礼金巡检的 catch 照旧不阻断,但**不再不留痕** —— 失败的形态是「那个租户的玩家
// 这一周/这个月/生日当天没收到礼金」,而此前服务状况页是绿的(2026-08-11 全平台盘点)。
//
// 同一个计数器往下传到**逐人**那一层(2026-09-05 盘点 #5):整个租户塌了记 tenantErrors,
// 租户跑完但某几个玩家没发出去记 itemErrors。只记租户级的话,「这个租户里 30 个人的礼金
// 没发」与「一切正常」在页面上完全同形 —— 那正是 08-11 那轮修 sweep 时漏掉的一格。
//
// 周 / 月两条再多摊一组 `venueResolveErrors` / `venueFirstError`(T04):「本周期经验」重放时
// 场馆解析失败按 100% 算,门槛可能判错。生日礼与升级礼金补发不读周期经验,没有这一组。
type StipendSweepSummary = { tenants: number; granted: number } & SweepFailures & ReturnType<typeof venueTallySummary>;
export async function settleWeeklyStipendAll(now = new Date()): Promise<StipendSweepSummary> {
  const tenants = await activeVipTenants();
  let granted = 0; const fail = failureNoter(); const venue = venueResolveTally();
  for (const t of tenants) { try { granted += (await settleStipend(t, 'weekly', now, fail, REAL_STIPEND_DEPS, venue)).granted; } catch (e) { fail.note(e); } }
  return { tenants: tenants.length, granted, ...failureSummary(fail), ...venueTallySummary(venue) };
}
export async function settleMonthlyStipendAll(now = new Date()): Promise<StipendSweepSummary> {
  const tenants = await activeVipTenants();
  let granted = 0; const fail = failureNoter(); const venue = venueResolveTally();
  for (const t of tenants) { try { granted += (await settleStipend(t, 'monthly', now, fail, REAL_STIPEND_DEPS, venue)).granted; } catch (e) { fail.note(e); } }
  return { tenants: tenants.length, granted, ...failureSummary(fail), ...venueTallySummary(venue) };
}
export async function settleBirthdayAll(now = new Date()): Promise<{ tenants: number; granted: number } & SweepFailures> {
  const tenants = await activeVipTenants();
  let granted = 0; const fail = failureNoter();
  for (const t of tenants) { try { granted += (await settleBirthday(t, now, fail)).granted; } catch (e) { fail.note(e); } }
  return { tenants: tenants.length, granted, ...failureSummary(fail) };
}

// ---- 升级礼金补发巡检(2026-09-05 盘点 #2,PRD §3.2 方案 B)--------------------
//
// ── 修的是什么 ────────────────────────────────────────────────────────────
// 升级礼金是四件套里**唯一一次性**的:周/月/生日礼金每小时 tick 都会重来一遍,
// 发失败下一轮自愈;而升级礼金只在 `materializeVipLevel` 里发一次,且那一次是
// **post-commit best-effort**(`.catch(() => {})`)。等级先落库、礼金后发 ——
// 礼金那一步失败被吞掉之后,下一次跑到那里会因为「等级已经是目标值」直接短路返回,
// **该级礼金再也不会重试**。玩家侧的表现是等级涨了、钱没到、零报错。
//
// ── 为什么是巡检而不是挪进事务(PO 已定,别再提议改回去)────────────────────
// 方案 B:即时路径**一个字不改**(仍是 post-commit best-effort),这里只做兜底。
// 每天一次、逐租户游标分批(PRD D-3)。
//
// ── 两条不许写错的口径 ────────────────────────────────────────────────────
// ① **只补等级表里真实存在的档位**,不是 `1..vipLevel`。`tierAt` 对表外的等级是
//    **向下夹取**(缩表后 L6/L7/L8 都会夹到顶档),所以照 `1..vipLevel` 循环的话,
//    运营把 10 档缩成 5 档之后,巡检会按顶档金额补出 L6~L8 三笔**运营已经删掉的档位**。
//    即时路径不会:它的 toLevel 来自 `vipLevelForXp`,只可能返回表里有的等级。
// ② **跳过 level 0**。即时路径遍历的是 `(fromLevel, toLevel]`,而玩家从 0 起步,
//    所以 L0 永远发不出去。这里若不跳过,租户一旦给 0 档配了升级礼金,
//    **全站每个玩家都会白拿一笔**。
//
// 幂等锚与即时路径**同一个**(`periodKey = L{level}`,VipReward 唯一键),
// 所以巡检与即时路径并发不会重发,同一天连跑两轮也不会。
async function backfillLevelUpRewards(tenant: Tenant, fail: FailureNoter): Promise<{ scanned: number; granted: number }> {
  const tiers = getVipTiers(tenant);
  // 口径①②:只有「表里存在 · 非 0 档 · 有升级礼金」的等级才是候选。
  const payLevels = tiers.filter((t) => t.level > 0 && t.levelUpCents > 0n).map((t) => t.level).sort((a, b) => a - b);
  if (payLevels.length === 0) return { scanned: 0, granted: 0 };
  const minLevel = payLevels[0];

  let scanned = 0;
  let granted = 0;
  let cursor: string | undefined;
  for (;;) {
    // 游标分批,与周/月礼金/生日两处同一形状 —— 一次性把全租户用户拉进内存在 10 万日活下
    // 是长扫大查询、与线上流量抢库(评估表「规模 = 极小」那一行的既有决定)。
    const users = await prisma.user.findMany({
      where: { tenantId: tenant.id, vipLevel: { gte: minLevel } },
      select: { id: true, vipLevel: true },
      orderBy: { id: 'asc' },
      take: 500,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (users.length === 0) break;
    cursor = users[users.length - 1].id;
    scanned += users.length;

    // **整页一次取已发档位**,不是逐人查一次 —— 逐人查在 10 万用户下是 10 万次往返。
    const had = await prisma.vipReward.findMany({
      where: { tenantId: tenant.id, type: 'LEVEL_UP', userId: { in: users.map((u) => u.id) } },
      select: { userId: true, periodKey: true },
    });
    const seen = new Map<string, Set<string>>();
    for (const r of had) {
      const set = seen.get(r.userId) ?? new Set<string>();
      set.add(r.periodKey);
      seen.set(r.userId, set);
    }

    for (const u of users) {
      const mine = seen.get(u.id);
      for (const lv of payLevels) {
        if (lv > u.vipLevel) break; // payLevels 升序,后面的更够不着
        if (mine?.has(`L${lv}`)) continue;
        const tier = tierAt(tiers, lv); // lv 一定在表里,这里等于精确取该档
        // 逐人逐档留痕(盘点 #5):补发本身失败了同样不许静默 ——
        // 否则这条**专门用来兜底的**任务自己变成了新的静默失败点。
        try {
          if (await grantVipReward(tenant, { userId: u.id, type: 'LEVEL_UP', periodKey: `L${lv}`, tierLevel: lv, amountCents: tier.levelUpCents })) granted += 1;
        } catch (e) { fail.noteItem(e); }
      }
    }
  }
  return { scanned, granted };
}

/** 调度器入口:每天一次,给全部启用 VIP 的活跃租户补发漏掉的升级礼金。 */
export async function backfillLevelUpRewardsAll(): Promise<{ tenants: number; scanned: number; granted: number } & SweepFailures> {
  const tenants = await activeVipTenants();
  let scanned = 0;
  let granted = 0;
  const fail = failureNoter();
  for (const t of tenants) {
    try {
      const r = await backfillLevelUpRewards(t, fail);
      scanned += r.scanned; granted += r.granted;
    } catch (e) { fail.note(e); }
  }
  return { tenants: tenants.length, scanned, granted, ...failureSummary(fail) };
}
