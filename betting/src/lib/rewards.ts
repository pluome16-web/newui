import 'server-only';
import type { Prisma } from '@prisma/client';
import { getOrCreateAccount, postJournal, type JournalIdempotency } from './ledger';
import { AnalyticsEvents } from './analyticsEvents';
import { budgetAudit, checkBudget, commitBudget, type BudgetRef } from './rewardBudget';
import { ACCOUNT_CURRENCY } from './money';

// L1 统一发放执行器(PRD 2026-07-19-promo-engine · 技术方案 §3)。
//
// 存在的理由:11 个营销子系统此前各自接线、各写各的分录、各自(不)设护栏,导致
// 护栏覆盖不均、幂等强度三档并存、留痕看代码路径。本模块是**所有发钱路径的唯一入口**,
// 把预算/幂等/留痕从"各子系统的自觉"变成结构性保证。
//
// ── 三条不可违反的实现约束(ADR-21)────────────────────────────────────────
// 1. **禁止把 P2002 当控制流**。事务内唯一冲突会被 Postgres ABORT,后续语句全失败
//    (ledger.ts:29-31 注释:"poisoning the whole enclosing business tx";vipRewards.ts:36
//    为此在事务外预查)。而 L2 是**至少一次投递**,重复插入是常态路径不是异常。
//    → 幂等闸用 createMany({skipDuplicates}) 判 count===0 短路,**不得 create()+catch**。
//    副作用:单事务可安全发多笔(返佣链在一个事务里循环 level),部分重放能续发而非连坐回滚。
// 2. **护栏按动作类别分档**,不是所有原语一套:
//      发放/计提 → key 幂等(落 RewardGrant)+ 预算 + emit
//      领取(claim) → **lock 幂等,不落 key** —— 同一用户可合法重复领取,
//                     强给稳定 key 会让第二次领取被误判重复而拒发。
// 3. 金额一律 BigInt;查询一律带 tenantId。

type Tx = Prisma.TransactionClient;
const DEFAULT_CUR = ACCOUNT_CURRENCY;

export { RewardBudgetError } from './rewardBudget';
export type { BudgetRef } from './rewardBudget';

/** 幂等键**唯一来源**。双轨切换期旧路径写影子行也必须调它 —— 两边键不一致 =
 *  切换后新路径查不到旧行 = 重复发放(这正是双轨想消除的风险)。
 *  键里**不含 ruleVersion**:否则规则改版后重放同一事件会命中新键 → 二次发钱。 */
export const keys = {
  deposit: (campaignId: string, orderId: string) => `deposit:${campaignId}:${orderId}`,
  manual: (campaignId: string, userId: string, opRef: string) => `manual:${campaignId}:${userId}:${opRef}`,
  cashback: (campaignId: string, userId: string, periodKey: string) => `cashback:${campaignId}:${userId}:${periodKey}`,
  checkin: (userId: string, dateKey: string) => `checkin:${userId}:${dateKey}`,
  /**
   * **代次键**(2026-09-15,T06,修 L-131):`gen` 缺省/0 时是**存量键**,逐字不变
   * (`ref:{roundId}:{level}`)——已落库的历史发放行一个都不用改。本局本级每被
   * `reverseReferralForRound` 冲回一次,下一次重算用 `gen` = 锁内查到的本局本级
   * 已有发放行数(见 `referrals.ts` 的 `referralGrantGeneration`),键变成
   * `ref:{roundId}:{level}:{gen}`。
   *
   * 为什么需要代次——`RewardGrant` 的幂等键是**稳定值**,冲回只删 `ReferralEarning`
   * 那一行(账本正确性的判据),**不删** `RewardGrant`(它是「这把键发过」的永久记录,
   * 删了会让同一把键重放两次)。所以冲回之后原样用旧键重算,`accrueClaimable` 的
   * 幂等探针会命中那笔早已存在的 `RewardGrant` → 直接短路 `granted:false` →
   * 佣金**静默归零**——这正是 L-131(EliteHubz 取消整局→重开局→重新完结,以及
   * T06 新增的「迟到派彩重算」)今天在生产复现的那个缺陷。代次键给每一次重算
   * 一把从未用过的新键,幂等闸不会再挡住合法的重新计提。
   */
  referral: (roundId: string, level: number, gen = 0) => (gen === 0 ? `ref:${roundId}:${level}` : `ref:${roundId}:${level}:${gen}`),
  /** 全民推广按天佣金(PRD 2026-09-17-referral-turnover-commission):一个推广人一天一笔。
   *  **币种编进键**:接第二种记账币种时同一推广人同一天会有两笔,不必改键。 */
  referralDaily: (referrerId: string, dateKey: string, currency: string) => `refday:${referrerId}:${dateKey}:${currency}`,
  milestone: (userId: string, threshold: number | string) => `milestone:${userId}:${threshold}`,
  vip: (userId: string, type: string, periodKey: string) => `vip:${userId}:${type}:${periodKey}`,
  promo: (ruleId: string, dedupeSuffix: string) => `promo:${ruleId}:${dedupeSuffix}`,
  /** 后台调整余额。`opRef` 由**发起方(后台弹窗)生成并随请求带上** ——
   *  判据是「这是不是同一次操作」,只有发起方知道。服务端按 (用户+金额+时间窗) 猜的话,
   *  会把「给同一玩家连补两笔 $50」误吞成一笔。加钱与扣钱共用同一键空间:
   *  同一次操作只可能是其中之一,不会互相碰撞。 */
  adminAdjust: (userId: string, opRef: string) => `adminadj:${userId}:${opRef}`,
};

/** L1 原语允许的账本 reason。**看似自由字符串,实为事实上的枚举** ——
 *  `ledger.ts ledgerKindLabel` 按它给玩家余额记录打中文标签,拼错不报错、
 *  只让标签静默退化成"调整"。收成联合后拼错即编译失败(#159 收尾项)。
 *  新增机制:先在 ledgerKindLabel 加标签分支,再往这里加成员。 */
export type RewardReason =
  | 'checkin' | 'cashback' | 'bonus_grant'
  | 'referral_commission' | 'referral_claim' | 'referral_milestone'
  | 'vip_reward' | 'rebate_claim' | 'admin_adjust'
  // 事件触发的免打码现金(2026-09-19,红线①′ 撤销后新增)。**与 `cashback` 分开是有意的**:
  // 那个值同时被玩家流水文案、报表 reason 白名单、报表分档三处当成「亏损返现」,
  // 而这笔钱的玩家没输过钱。合用一个值的形态是「余额记录里写着亏损返现 + 充值成本被算进返现成本」,
  // 两个数都不对且零报错(与批 4 实机抓到的「卡片套用返现的话」同源)。
  | 'promo_cash';

export interface GrantResult {
  /** false = 幂等短路(此前已发过),调用方不应重复做领域侧副作用。 */
  granted: boolean;
  grantId?: string;
  journalId?: string;
}

interface BaseArgs {
  tenantId: string;
  userId: string;
  amountCents: bigint;
  currency?: string;
  reason: RewardReason;
  idempotencyKey: string;
  budgetRef: BudgetRef;
  sourceType: string;
  ruleRef?: { ruleId: string; version: number } | null;
  /** 风控画像快照 —— 落**顶层列**,因为 CAPTURE_REDACT 只能按列名剥离(嵌套 JSON 路径无效)。 */
  riskBand?: string | null;
  /** 落 **RewardGrant.sourceMeta**(审计侧)。玩家看不到。 */
  sourceMeta?: Prisma.InputJsonValue;
  /** 落 **JournalEntry.reference**。不是装饰:`getUserLedgerHistory`(ledger.ts:205-233)
   *  把它随余额变动记录返回给玩家端 —— 改调时漏传 = 玩家的流水少一列。 */
  reference?: string;
  /** 并进 **JournalEntry.metadata**(同上,玩家可见)。与 sourceMeta 是两个去处:
   *  sourceMeta 进审计表、journalMeta 进账本。别把一份数据两边乱塞。 */
  journalMeta?: Record<string, unknown>;
}

/** 只读探针:这把键是否已发过。**不加锁、不写行** —— 只为让重放在任何护栏之前短路。 */
function probeIdempotency(tx: Tx, tenantId: string, idempotencyKey: string) {
  return tx.rewardGrant.findUnique({
    where: { tenantId_idempotencyKey: { tenantId, idempotencyKey } },
    select: { id: true },
  });
}

/**
 * 幂等闸:插得进 = 首次;插不进 = 已发过。
 * 用 createMany + skipDuplicates 而非 create + catch(见文件头约束 1)。
 */
async function claimIdempotency(tx: Tx, a: BaseArgs, primitive: string): Promise<string | null> {
  const audit = budgetAudit(a.budgetRef);
  const res = await tx.rewardGrant.createMany({
    data: [{
      tenantId: a.tenantId,
      userId: a.userId,
      idempotencyKey: a.idempotencyKey,
      primitive,
      amountCents: a.amountCents,
      currency: a.currency ?? DEFAULT_CUR,
      sourceType: a.sourceType,
      ruleId: a.ruleRef?.ruleId ?? null,
      ruleVersion: a.ruleRef?.version ?? null,
      budgetKind: audit.budgetKind,
      budgetKey: audit.budgetKey,
      riskBandSnapshot: a.riskBand ?? null,
      sourceMeta: a.sourceMeta,
    }],
    skipDuplicates: true,
  });
  if (res.count === 0) return null; // 已发过 —— 干净短路,事务未被毒化
  const row = await tx.rewardGrant.findUnique({
    where: { tenantId_idempotencyKey: { tenantId: a.tenantId, idempotencyKey: a.idempotencyKey } },
    select: { id: true },
  });
  return row?.id ?? null;
}

/** 发放/计提三原语的公共骨架:幂等闸 → 预算 → 记账 → 预算累加 → emit。 */
async function runGrant(
  tx: Tx, a: BaseArgs, primitive: string,
  /**
   * 记账那一步。**返回 `{}` = 这条原语不动钱**(批 4b 的加成额度是第一个:
   * 它发的是「今后按更高比例算」的承诺,不是一笔余额变动)。
   *
   * ⚠️ **不动钱不等于不占预算** —— 预算那两步(check / commit)照样走,
   * 因为预算问的是「这条活动最坏要掏多少」,而额度就是那个数(PO 2026-09-12 拍板)。
   * 跳过预算的形态是运营配了额度、而它一分不管这条活动(假配置面,本仓库为它付过生产代价)。
   */
  postings: (cur: string) => Promise<{ journalId?: string }>,
): Promise<GrantResult> {
  if (a.amountCents <= 0n) throw new Error('发放金额必须大于 0');
  const cur = a.currency ?? DEFAULT_CUR;

  // 顺序 = 只读探针 → 预算 → 幂等闸,三步各自不可替代:
  //
  // ① **探针在最前**:重放是 L2「至少一次投递」的常态路径,必须干净短路。若让它先撞预算,
  //    一笔早已发出的奖励会在预算耗尽后重放时抛「预算不足」—— 把无副作用的重放变成报错,
  //    且调用方(如签到)本该回「今日已签到」却回了预算错误。探针只读不加锁。
  // ② **预算在幂等闸之前**(#158):若顺序反过来,调用方一旦 catch 掉 RewardBudgetError
  //    却继续提交事务(返佣链在单事务里循环 level 时最自然的写法就是这样),失败那笔的
  //    RewardGrant 行会随事务提交 → 重放时被判"已发过"短路 → **这笔钱永远发不出且完全静默**。
  // ③ **幂等闸仍不可省**:探针不加锁,并发首发会双双探空;由 createMany 的
  //    skipDuplicates 决胜负,输家在此返回 granted:false(此时预算尚未 commit,不多算)。
  const hit = await probeIdempotency(tx, a.tenantId, a.idempotencyKey);
  if (hit) return { granted: false, grantId: hit.id };

  await checkBudget(tx, a.budgetRef, a.amountCents, a.tenantId, cur);

  const grantId = await claimIdempotency(tx, a, primitive);
  if (!grantId) return { granted: false };

  const { journalId } = await postings(cur);
  await commitBudget(tx, a.budgetRef, a.amountCents, a.tenantId, cur);

  await AnalyticsEvents.rewardGranted(tx, {
    tenantId: a.tenantId, userId: a.userId, primitive, sourceType: a.sourceType,
    amountCents: a.amountCents, currency: cur, grantId,
    budgetKind: budgetAudit(a.budgetRef).budgetKind, ruleId: a.ruleRef?.ruleId ?? null,
  });
  return { granted: true, grantId, journalId };
}

async function move(
  tx: Tx, tenantId: string, cur: string, amount: bigint, reason: string,
  from: { type: 'EXTERNAL' | 'REFERRAL'; userId?: string },
  to: { type: 'USER' | 'BONUS' | 'REFERRAL'; userId: string },
  // **幂等表态由调用方给,不在这里编一个** —— 这是个共用原语,四个调用方的
  // 幂等来源各不相同(三个有 RewardGrant 的键,返水领取靠上游的行锁)。
  // 在这里替它们决定,等于把「这条路径会不会记两遍」这个问题藏起来。
  opts: { meta?: Record<string, unknown>; reference?: string } & JournalIdempotency,
): Promise<{ journalId: string }> {
  const src = await getOrCreateAccount(tx, { tenantId, type: from.type, currency: cur, userId: from.userId });
  const dst = await getOrCreateAccount(tx, { tenantId, type: to.type, currency: cur, userId: to.userId });
  const entry = await postJournal(tx, {
    tenantId, type: 'ADJUSTMENT', reference: opts.reference,
    metadata: { reason, ...opts.meta },
    postings: [{ account: src, amount: -amount }, { account: dst, amount }],
    ...(opts.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : { repeatable: opts.repeatable as string }),
  });
  return { journalId: entry.id };
}

// ── 发放:即时真金 ─────────────────────────────────────────────────────────
/**
 * 即时现金发放的 `RewardGrant.primitive` 值。**读侧按它认「哪些是现金发放」**
 * (活动数据下钻与「活动 ROI」报表的现金列都查这个值),所以它是**跨模块契约**,
 * 不是一个内部字符串:改名而读侧没跟上,现金那一列会静默变 0 —— 而 0 与
 * 「这条活动确实没发过现金」在界面上长得一模一样。
 */
export const PRIMITIVE_CREDIT_CASH = 'creditCash.grant';

export const creditCash = {
  /** EXTERNAL → USER。收编签到 / 返现-CASH / 里程碑现金 / VIP 免打码。 */
  grant(tx: Tx, a: BaseArgs): Promise<GrantResult> {
    return runGrant(tx, a, PRIMITIVE_CREDIT_CASH, (cur) =>
      move(tx, a.tenantId, cur, a.amountCents, a.reason, { type: 'EXTERNAL' }, { type: 'USER', userId: a.userId },
        { meta: a.journalMeta, reference: a.reference, idempotencyKey: a.idempotencyKey }));
  },
};

// ── 发放:锁定打码奖金 ─────────────────────────────────────────────────────
/** EXTERNAL → BONUS + BonusGrant(生命周期锚点,recordWagering 的 FOR UPDATE 依赖它)。
 *  合并原 grantBonusInTx / grantLockedBonusInTx:campaign 语义由 budgetRef 后端 +
 *  sourceMeta 承载,**不在原语内 if(campaign)**。 */
export async function grantLockedBonus(
  tx: Tx,
  a: BaseArgs & {
    wageringRequiredCents: bigint;
    expiryDays: number;
    maxConvertCents?: bigint | null;
    /** 打码贡献范围快照(`wagerVenueSpec` 的 `WagerScopeV2`)。**省略 = 全游戏 100%**。
     *  ⚠️ **勘误(2026-09-09,战役「打码实时读配置」)**:原写「发放时快照:此后租户改
     *  gamePlane 不追溯影响在途奖金」—— 后半句已被推翻。
     *  **写入侧仍然逐笔冻结(停读不停写),但取值链上只判它是不是 `null`**:
     *  `null` = 活动选了「全部游戏」,恒 100%;非 `null` = 跟随租户**当前**配置。 */
    wageringGameScope?: Prisma.InputJsonValue;
    campaignId?: string | null;
    sourceRef?: string | null;
  },
): Promise<GrantResult & { bonusGrantId?: string }> {
  const expiresAt = new Date(Date.now() + Math.max(1, a.expiryDays) * 86_400_000);
  let bonusGrantId: string | undefined;

  const res = await runGrant(tx, a, 'grantLockedBonus', async (cur) => {
    const r = await move(tx, a.tenantId, cur, a.amountCents, a.reason,
      { type: 'EXTERNAL' }, { type: 'BONUS', userId: a.userId },
      { meta: { campaignId: a.campaignId ?? null, sourceType: a.sourceType, ...a.journalMeta }, reference: a.reference,
        idempotencyKey: a.idempotencyKey });
    const bg = await tx.bonusGrant.create({
      data: {
        tenantId: a.tenantId, userId: a.userId, campaignId: a.campaignId ?? null, currency: cur,
        amountCents: a.amountCents, wageringRequiredCents: a.wageringRequiredCents,
        maxConvertCents: a.maxConvertCents ?? null,
        sourceType: a.sourceType, sourceRef: a.sourceRef ?? null,
        // **规则归属从 `ruleRef` 派生,不另设参数**(2026-07-25)。三个执行器本来就传
        // ruleRef(它要落 RewardGrant.ruleId/ruleVersion),再给一个同义参数只会漂移。
        // 少写这一列的后果:活动 ROI 只能看到一个「规则发放」总桶 —— 双轨退役后原生规则的
        // campaignId 全是 null,报表说不出是哪条活动花的钱。
        ruleId: a.ruleRef?.ruleId ?? null,
        grantJournalId: r.journalId, expiresAt,
        wageringGameScope: a.wageringGameScope,
      },
    });
    bonusGrantId = bg.id;
    // 领域事件保留(design §3.3a):`reward.granted` 是跨原语的统一口径,
    // `bonus.granted` 带 campaignId 等领域字段。T4 改调后事件流才与改造前等价 ——
    // 少发它会让历史事件流在切换点出现断层(当前虽无消费方,但它是报表/AI 的既有素材)。
    await AnalyticsEvents.bonusGranted(tx, {
      tenantId: a.tenantId, userId: a.userId, currency: cur,
      amountCents: a.amountCents, campaignId: a.campaignId ?? null, sourceType: a.sourceType,
    });
    return r;
  });
  return { ...res, bonusGrantId };
}

// ── 发放:费率加成额度(不动钱,但占预算)────────────────────────────────
/**
 * `RewardGrant.primitive` 值。与 `PRIMITIVE_CREDIT_CASH` 同理是**跨模块契约** ——
 * 读侧要能把它与真正发出去的现金分开,否则「活动 ROI」会把一笔还没花的额度算成花了。
 */
export const PRIMITIVE_GRANT_BOOST = 'grantRateBoost';

/**
 * 发一份**费率加成额度**(批 4b)。它与另外三个原语的差别只有一处:**不记账**。
 *
 * 发出去的不是钱,是「今后按更高比例算,额外部分累计到 N 就核销」的承诺 ——
 * 真正的钱在返水/返佣计提时才逐笔发出,由那边的额度扣减(`promoBoost.consumeBoostInTx`)管住。
 *
 * ⚠️ **额度照样占活动预算**(PO 2026-09-12 拍板):预算问的是「这条活动最坏要掏多少」,
 * 而额度就是那个数。不占的形态是运营配了预算、它一分不管这类活动 —— 那是假配置面。
 * 已知代价明写:玩家没把额度用完时,活动 ROI 会把没花的钱算成花了;
 * 真实花费在加成行的 `usedCents` 上。
 *
 * 加成行本身由调用方在**同一个事务**里落(`promoBoost.createBoostInTx`)——
 * 这一层只负责幂等闸、预算、审计行,不认识 `PromoRateBoost` 那张表。
 */
export function grantRateBoost(tx: Tx, a: BaseArgs): Promise<GrantResult> {
  // 记账那一步返回空:不动钱。其余(幂等探针 → 预算 → 幂等闸 → 预算累加 → emit)一步不少。
  return runGrant(tx, a, PRIMITIVE_GRANT_BOOST, async () => ({}));
}

// ── 计提:入待结算账户 ─────────────────────────────────────────────────────
/** EXTERNAL → REFERRAL。**单笔** —— 多级返佣的链遍历留在 referrals 领域循环驱动。
 *  返水**不走这里**:它是不触账本的计数器模型(RebateSettlement),套进来 = 引入全新记账。 */
export function accrueClaimable(tx: Tx, a: BaseArgs & { account: 'REFERRAL' }): Promise<GrantResult> {
  return runGrant(tx, a, 'accrueClaimable', (cur) =>
    move(tx, a.tenantId, cur, a.amountCents, a.reason,
      { type: 'EXTERNAL' }, { type: a.account, userId: a.userId },
      { meta: a.journalMeta, reference: a.reference, idempotencyKey: a.idempotencyKey }));
}

// ── 领取:lock 幂等,不落 key ──────────────────────────────────────────────
/** REFERRAL → USER。**单币单账户**;币种循环与 minClaim 门槛留 referrals 领域。
 *  不落 RewardGrant:同一用户可合法重复领取,key 幂等会误拒第二次(ADR-21 第 3 条)。
 *  幂等来自调用方持有的行锁 + 「第二次读到 0」。 */
export async function claimClaimable(
  tx: Tx, a: { tenantId: string; userId: string; account: 'REFERRAL'; currency?: string; amountCents: bigint; reason: RewardReason },
): Promise<{ journalId: string }> {
  if (a.amountCents <= 0n) throw new Error('领取金额必须大于 0');
  const cur = a.currency ?? DEFAULT_CUR;
  const src = await getOrCreateAccount(tx, { tenantId: a.tenantId, type: a.account, currency: cur, userId: a.userId });
  const dst = await getOrCreateAccount(tx, { tenantId: a.tenantId, type: 'USER', currency: cur, userId: a.userId });
  const entry = await postJournal(tx, {
    tenantId: a.tenantId, type: 'ADJUSTMENT', metadata: { reason: a.reason },
    postings: [{ account: src, amount: -a.amountCents }, { account: dst, amount: a.amountCents }],
    // 同一用户第二天再领一次是**完全合法**的(ADR-21 第 3 条),给稳定键会被误拒。
    repeatable: '调用方持有 REFERRAL 账户的 FOR UPDATE 行锁;并发时输家读到 0 并跳过',
  });
  return { journalId: entry.id };
}

// ── 通知:无资金 ───────────────────────────────────────────────────────────
/** 通知类奖励。无资金变动、不落 RewardGrant、不查预算 —— 列为原语只是为了让
 *  L3 的动作白名单能统一表达「发一条站内信」而不必绕出执行器。 */
export async function sendMessage(
  tx: Tx, a: { tenantId: string; userId: string; title: string; body: string; senderLabel?: string },
): Promise<void> {
  await tx.notification.create({
    data: {
      tenantId: a.tenantId,
      audience: 'USER',            // 定向单人(与 notifications.ts:61 的收件箱查询口径一致)
      targetUserId: a.userId,
      senderType: 'TENANT',
      senderLabel: a.senderLabel ?? '系统',
      title: a.title,
      body: a.body,
    },
  });
}

/** EXTERNAL → USER,**无 key、不查预算**。只承载「上游已持锁并已自证幂等」的 posting
 *  (返水领取:advisory lock + 多行 FOR UPDATE 扫描 + claimedCents 回写都在 rebateClaim 域内)。
 *  故意**不放进 creditCash** —— 与 .grant 一字之差却绕过幂等出口,review diff 里几乎不可分辨。
 *  `claimAnchor` 强制调用方写明上游幂等锚,使「谁绕过了 RewardGrant」可 grep 枚举。 */
export async function postClaimPayout(
  tx: Tx,
  a: {
    tenantId: string; userId: string; amountCents: bigint; currency?: string; reason: RewardReason;
    claimAnchor: string;
    /** 原分录 metadata 里调用方自己的字段。与其他原语同义:进账本、玩家可见。 */
    journalMeta?: Record<string, unknown>;
  },
): Promise<{ journalId: string }> {
  if (a.amountCents <= 0n) throw new Error('领取金额必须大于 0');
  const cur = a.currency ?? DEFAULT_CUR;
  const r = await move(tx, a.tenantId, cur, a.amountCents, a.reason,
    { type: 'EXTERNAL' }, { type: 'USER', userId: a.userId },
    { meta: { claimAnchor: a.claimAnchor, ...a.journalMeta },
      // `claimAnchor` 是一句**描述**(如「RebateSettlement.claimedCents + advisory lock」),
      // 不是唯一值 —— 拿它当键会让第二次返水领取被唯一约束拒掉。
      repeatable: a.claimAnchor });
  return { journalId: r.journalId };
}
