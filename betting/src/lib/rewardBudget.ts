import 'server-only';
import { DomainError } from './domainError';
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { AnalyticsEvents } from './analyticsEvents';
import { ACCOUNT_CURRENCY } from './money';
import type { CapBlock } from './promoCapSpec';

// L1 预算护栏 —— 双后端(PRD 2026-07-19-promo-engine §3.2a / 技术方案 §4)。
//
// 为什么是两个后端而不是统一一张表:Campaign 自带 budgetCents/grantedCents 且
// campaigns.ts + cashback.ts 都在读写它(bonus.ts:52-56 的 FOR UPDATE 形态已验证)。
// 阶段 0 **不迁**,避免迁移期双写;2c 把活动迁成规则时才原值搬运到 RewardBudget
// (§3.6:不搬运会让已花额度归零重算 → 单活动敞口翻倍且静默)。
//
// 语义定死:
//  • 预算 = **累计毛发放额**(只增不减)。没收/过期/撤销不回冲,与现行
//    Campaign.grantedCents 一致 —— 后台文案须写明,免得运营按"净敞口"理解。
//  • 未配置(budgetCents=null)= 无限额,但发放侧仍记 budgetKind/budgetKey 作审计标注。
//  • strict 与 soft 的差别只是**检查时点**,不是"有没有锁":第 2 步的 increment
//    本身就取排他行锁并持到提交。
//  • **soft 的超发上界 = 检查与提交之间同时在途的笔数 × 单笔,而且这个上界是紧的**。
//    实测(scripts/e2e-rewards-concurrency.ts,8 并发抢 5 个名额,连跑 4 次):
//    **8 笔全部通过,超发 3 笔** —— 即同一批在途的请求会**无一例外**读到同一个旧快照。
//    别把它当成"偶尔多发一两笔"的悲观估计:突发并发下 soft 在窗口内近乎不设防。
//    推论:soft 只适用于**单笔金额小、预算是软性观测目标**的高频机制(签到/返佣);
//    凡是把预算当**硬性敞口上限**的场景一律用 strict(实测零超发)。

type Tx = Prisma.TransactionClient;

/** 检查时点。**strict = 行锁内复检**(与 commit 累加原子,防超发);**soft = 读快照判**
 *  (超发上界 =(并发数−1)×单笔)。注意两者都会在 commit 时取排他行锁 ——
 *  差别只是「何时检查」,不是「有没有锁」。故高频路径选 soft 换的是**正确性**而非锁开销。
 *  设计成必填:此前是可选布尔且两个后端默认值相反(campaign 默认 strict、scope 默认 soft),
 *  调用点 `{kind:'scope', scopeKey}` 看不出自己拿到的是软模式 —— 把最关键的护栏强度
 *  交回调用方的记忆力,正是 L1 要消除的东西。 */
export type BudgetMode = 'strict' | 'soft';

export type BudgetRef =
  | { kind: 'campaign'; campaignId: string; mode: BudgetMode }
  | { kind: 'scope'; scopeKey: string; mode: BudgetMode }
  /** 规则自有预算(2c C1 / plan §12 P0-2)。存储复用 RewardBudget 表(scopeKey=`promo:{ruleId}`),
   *  但**语义上不是 scope 的语法糖** —— 无行时二者相反:
   *  scope 无行 = 无限额(护栏是可选的,机制本来就在跑);
   *  rule 无行 = **拒绝发放**(规则作者声明了「用自己的预算」,没配额度就放行
   *  等于把 P0-2 的静默无限额往深挪一层 —— 不配置成了绕过预算的通道)。
   *  要表达「有意无限额」必须显式建行且 budgetCents=null:决定要留痕,不能靠缺省。 */
  | { kind: 'rule'; ruleId: string; mode: BudgetMode }
  /** 显式声明「本笔不受预算约束」。用可辨识联合而非可选参数,让编译器逼调用方表态。 */
  | { kind: 'none'; reason: string };

/** `promo:{ruleId}` 的**唯一构造点**。规则预算行的 scopeKey 只能从这里拼 ——
 *  散落的字符串模板会重演 rewardScopes.ts 文件头记录的那个坑:拼错一个字母 =
 *  静默创建一条无限额的幽灵预算行。e2e 有源码级断言:`promo:` 模板不得出现在别处。
 *  它刻意**不进 REWARD_SCOPES 白名单**:那张表是静态机制的类型面,动态 ruleId 塞不进去
 *  也不该塞(plan §12 P0-2 定死)。 */
export function ruleBudgetScopeKey(ruleId: string): string {
  return `promo:${ruleId}`;
}

export class RewardBudgetError extends DomainError {}

/**
 * 撞了活动的**总量闸**(每日发放上限 / 总人数 / 总笔数,积木台批 3)。
 *
 * ⚠️ **它住在这里,而不是住在 `promoCaps.ts`,是被一次 CI 红逼出来的。**
 * `class X extends Y` 的父类在**模块求值期**就要拿到,而
 * `promoCaps → rewardBudget → analyticsEvents → promoSubscribers → promoExecutor → promoCaps`
 * 是一条**早就存在**的 import 环 —— 环里其余模块只在函数体里用 `RewardBudgetError`
 * (运行时,那时早就初始化好了),所以这条环一直没咬人;`extends` 是第一个在求值期
 * 就伸手要它的,于是 `Cannot access 'RewardBudgetError' before initialization`。
 * **单测抓不到**(不加载这条链),只有真库 E2E 会炸 —— 本次正是 CI 拦下的。
 *
 * 判据推广:**跨模块 `extends` 一个 import 进来的类,等于在模块求值期建立一条硬依赖** ——
 * 其余写法(函数里 new、instanceof)都不是。有 import 环的地方尤其别这么写。
 *
 * 继承 `RewardBudgetError` 是有意的:四条发放路径早就各自写着「只有预算拒绝才
 * fall-through / 才计 rejected」,而「活动额度用完了」与「今天发完了」在控制流上是同一件事。
 */
export class PromoCapError extends RewardBudgetError {
  // ⚠️ **`which` 引 `CapBlock` 类型,不再手抄 union**(2026-09-20)。
  // 手抄那一份在加第四档(`per-user-daily-cap`)时当场被 typecheck 拦下 ——
  // 而它本来可以是另一种形态:union 写得比实际宽或窄时不报错,只是某一档悄悄
  // 走不进来。**`import type` 不参与模块求值**,所以与上面那条「别跨模块 extends」
  // 的顾虑无关(那条针对的是 `extends`,不是类型引用)。
  constructor(message: string, readonly which: CapBlock) {
    super(message);
  }
}

/**
 * 预算拦截的可观测化(T5)。**这是本文件里最需要小心的一段,三条都不能改:**
 *
 * ① **必须用 base client,不能用 tx**。抛 RewardBudgetError 会让整个发放事务回滚,
 *    事务内写的任何记录都会一起消失 —— 于是"运营配的额度正在拦人"这件事在线上
 *    **没有任何信号**:钱没发、玩家看到一句错误提示、后台什么都看不到。
 *    base client 从连接池另取一条连接,该写入独立提交,不受回滚影响。
 * ② **不 await**。持有事务连接时去等另一条连接,连接池打满时会自锁。
 *    fire-and-forget + catch:丢一条告警远好过卡死一笔发放。
 * ③ **只写 AnalyticsEvent(纯 INSERT 新行),绝不碰 RewardBudget / Campaign** ——
 *    那些行正被本事务的 FOR UPDATE 持着,跨连接去写就是死锁。
 */
function reportBlocked(tenantId: string, budgetKey: string, budgetKind: string, amountCents: bigint, currency: string): void {
  // 经注册表 helper(type/payload 受校验),但保持三条铁律:base client、不 await、.catch。
  void AnalyticsEvents.rewardBudgetBlocked(prisma, { tenantId, budgetKind, budgetKey, amountCents, currency })
    .catch(() => { /* 告警尽力而为,绝不影响业务路径 */ });
}

/** 写进 RewardGrant 的审计标注(哪笔算在哪个预算上)。 */
export function budgetAudit(ref: BudgetRef): { budgetKind: string; budgetKey: string | null } {
  if (ref.kind === 'campaign') return { budgetKind: 'campaign', budgetKey: ref.campaignId };
  if (ref.kind === 'scope') return { budgetKind: 'scope', budgetKey: ref.scopeKey };
  // budgetKey 记 scopeKey(而非裸 ruleId):审计标注要能直接对上它消费的那条 RewardBudget 行。
  if (ref.kind === 'rule') return { budgetKind: 'rule', budgetKey: ruleBudgetScopeKey(ref.ruleId) };
  return { budgetKind: 'none', budgetKey: ref.reason };
}

/**
 * 检查额度。strict 时在行锁内复检(与随后的 commit 累加原子),soft 只读快照判。
 * 超额抛 RewardBudgetError —— 调用方(原语)不吞,让整个发放事务回滚。
 */
export async function checkBudget(
  tx: Tx, ref: BudgetRef, amountCents: bigint, tenantId: string, currency: string,
): Promise<void> {
  if (ref.kind === 'none') return;

  if (ref.kind === 'campaign') {
    // 沿用 bonus.ts:52-56 已验证的形态:行锁内读,与 commitBudget 的 increment 原子。
    // campaign 路径此前就是 FOR UPDATE(bonus.ts:52-56),降级到 soft 会让 BON-M4 的
    // 超发回归 —— 调用方应传 'strict'。带 tenantId 是隔离铁律,即便 id 已唯一。
    // campaign 后端只有一个 grantedCents 列、没有 currency 维度 —— 多币种发放会把
    // satoshi 与 cent 加进同一个数(金额红线)。旧 bonus.ts 靠 `const CUR='USD'` 硬编码
    // 规避,新原语放开了 currency 却没在预算侧补回。2c 迁到 RewardBudget 前先约束死。
    if (currency !== ACCOUNT_CURRENCY) {
      throw new RewardBudgetError('campaign 预算后端仅支持 USD;多币种请用 scope 后端');
    }
    const rows = ref.mode === 'soft'
      ? await tx.$queryRaw<{ grantedCents: bigint; budgetCents: bigint | null }[]>`
          SELECT "grantedCents", "budgetCents" FROM "Campaign"
          WHERE id = ${ref.campaignId} AND "tenantId" = ${tenantId}`
      : await tx.$queryRaw<{ grantedCents: bigint; budgetCents: bigint | null }[]>`
          SELECT "grantedCents", "budgetCents" FROM "Campaign"
          WHERE id = ${ref.campaignId} AND "tenantId" = ${tenantId} FOR UPDATE`;
    const row = rows[0];
    // **查无行必须抛错,不能 fail-open**:campaignId 不属于本租户(或不存在)时
    // rows 为空,若只判 `row?.budgetCents != null` 就会静默放行 —— 预算完全失效。
    // 注意这与 scope 后端不同:scope 的「无行 = 无限额」是设计语义,campaign 不是。
    if (!row) throw new RewardBudgetError('活动不存在或不属于本租户');
    if (row.budgetCents != null && row.grantedCents + amountCents > row.budgetCents) {
      reportBlocked(tenantId, ref.campaignId, 'campaign', amountCents, currency);
      throw new RewardBudgetError('活动预算不足');
    }
    return;
  }

  // scope / rule 共用 RewardBudget 表:唯一键是 (tenantId, scopeKey, currency) ——
  // 不同租户可有同名 scopeKey('mech:checkin'),**查询必须带 tenantId**,
  // 否则跨租户串读别人的预算行。
  // scope 是高频机制路径:strict 会让全租户压在同一行上串行,调用方需按机制权衡。
  const scopeKey = ref.kind === 'rule' ? ruleBudgetScopeKey(ref.ruleId) : ref.scopeKey;
  const rows = ref.mode === 'strict'
    ? await tx.$queryRaw<{ grantedCents: bigint; budgetCents: bigint | null }[]>`
        SELECT "grantedCents", "budgetCents" FROM "RewardBudget"
        WHERE "tenantId" = ${tenantId} AND "scopeKey" = ${scopeKey} AND currency = ${currency} FOR UPDATE`
    : await tx.$queryRaw<{ grantedCents: bigint; budgetCents: bigint | null }[]>`
        SELECT "grantedCents", "budgetCents" FROM "RewardBudget"
        WHERE "tenantId" = ${tenantId} AND "scopeKey" = ${scopeKey} AND currency = ${currency}`;
  const row = rows[0];
  // 无行语义按档分叉(见 BudgetRef 类型注释):scope 无行 = 无限额;
  // rule 无行 = **fail-closed**。规则声明了「用自己的预算」却没人配行,放行就是
  // P0-2 的静默无限额换个位置 —— 这里拦下并旁路上报,后台立刻能看见"有规则在等预算"。
  if (!row && ref.kind === 'rule') {
    reportBlocked(tenantId, scopeKey, 'rule', amountCents, currency);
    throw new RewardBudgetError('规则预算未配置:请先在营销预算页为该规则设置额度(或显式设为无限额)');
  }
  if (row?.budgetCents != null && row.grantedCents + amountCents > row.budgetCents) {
    reportBlocked(tenantId, scopeKey, ref.kind, amountCents, currency);
    throw new RewardBudgetError(ref.kind === 'rule' ? '规则预算不足' : '本机制发放预算不足');
  }
}

/**
 * 累加已发额度。**单一权威计数点**:campaign 只累加 Campaign.grantedCents,
 * scope 只累加 RewardBudget.grantedCents,禁止双写(§3.2a)。
 * scope 行不存在时按「无限额」upsert 出一行,使额度可追溯。
 */
export async function commitBudget(
  tx: Tx, ref: BudgetRef, amountCents: bigint, tenantId: string, currency: string,
): Promise<void> {
  if (ref.kind === 'none') return;

  if (ref.kind === 'campaign') {
    // **必须带 tenantId**:只按 id 定位会跨租户写别人的预算计数(实测可把 A 租户的
    // 发放额记到 B 租户的活动上,且 B 的预算完全失效)。用 updateMany 而非 update ——
    // 后者要求 where 唯一,且行不存在时抛 P2025 这种与业务无关的 Prisma 错误。
    const r = await tx.campaign.updateMany({
      where: { id: ref.campaignId, tenantId },
      data: { grantedCents: { increment: amountCents } },
    });
    if (r.count !== 1) throw new RewardBudgetError('活动不存在或不属于本租户');
    return;
  }

  if (ref.kind === 'rule') {
    // **不 upsert**:rule 档 fail-closed,checkBudget 已保证行存在(无行早就抛了)。
    // 这里若查无行 = 检查与提交之间行被删了 —— 该让整笔发放回滚,
    // 而不是按「无限额」静默补建一行把 fail-closed 语义悄悄改回 fail-open。
    const r = await tx.rewardBudget.updateMany({
      where: { tenantId, scopeKey: ruleBudgetScopeKey(ref.ruleId), currency },
      data: { grantedCents: { increment: amountCents } },
    });
    if (r.count !== 1) throw new RewardBudgetError('规则预算行不存在(可能已被删除)');
    return;
  }

  await tx.rewardBudget.upsert({
    where: { tenantId_scopeKey_currency: { tenantId, scopeKey: ref.scopeKey, currency } },
    create: { tenantId, scopeKey: ref.scopeKey, currency, budgetCents: null, grantedCents: amountCents },
    update: { grantedCents: { increment: amountCents } },
  });
}

// ── 影子侧的只读快照(2c C1)──────────────────────────────────────────────────
// promoShadow / promoSweep **只算不发**,不能走 checkBudget(它要事务与行锁,还会抛错
// 中断评估)。但它们必须与真实路径**读同一份数据、判同一种无行语义** —— 此前两个引擎
// 各自拼读取逻辑,kind:'rule' 就是这么漏成静默无限额的(plan §12 P0-2)。
// 单入口 + 按 ref.kind 分发,声明的预算档在这里**必然**被读到。

export interface BudgetSnapshot {
  budgetCents: bigint | null;
  grantedCents: bigint;
  /** false = 该 ref 找不到承载行:campaign 不存在,或 rule 档无 RewardBudget 行。
   *  消费方(影子)应视为**发不出去**并计数上报 —— 与真实路径的 fail-closed 对齐,
   *  绝不能当无限额(那正是本函数要消灭的缺陷)。 */
  configured: boolean;
}

/** 批量读快照(无锁、base/任意 client 均可)。返回数组与入参 refs 一一对应。 */
export async function readBudgetSnapshots(
  tenantId: string, refs: BudgetRef[], currency = ACCOUNT_CURRENCY,
): Promise<BudgetSnapshot[]> {
  const campaignIds = [...new Set(refs.flatMap((r) => (r.kind === 'campaign' ? [r.campaignId] : [])))];
  const scopeKeys = [...new Set(refs.flatMap((r) => {
    if (r.kind === 'scope') return [r.scopeKey];
    if (r.kind === 'rule') return [ruleBudgetScopeKey(r.ruleId)];
    return [];
  }))];
  const [camps, scopes] = await Promise.all([
    campaignIds.length
      ? prisma.campaign.findMany({ where: { tenantId, id: { in: campaignIds } }, select: { id: true, budgetCents: true, grantedCents: true } })
      : Promise.resolve([]),
    scopeKeys.length
      ? prisma.rewardBudget.findMany({ where: { tenantId, scopeKey: { in: scopeKeys }, currency }, select: { scopeKey: true, budgetCents: true, grantedCents: true } })
      : Promise.resolve([]),
  ]);
  const campById = new Map(camps.map((c) => [c.id, c]));
  const scopeByKey = new Map(scopes.map((s) => [s.scopeKey, s]));

  return refs.map((ref): BudgetSnapshot => {
    if (ref.kind === 'none') return { budgetCents: null, grantedCents: 0n, configured: true };
    if (ref.kind === 'campaign') {
      const c = campById.get(ref.campaignId);
      // campaign 无行 = 活动不存在/不属本租户 —— checkBudget 会抛错,影子对齐为 configured:false。
      return c ? { budgetCents: c.budgetCents, grantedCents: c.grantedCents, configured: true }
               : { budgetCents: null, grantedCents: 0n, configured: false };
    }
    const key = ref.kind === 'rule' ? ruleBudgetScopeKey(ref.ruleId) : ref.scopeKey;
    const s = scopeByKey.get(key);
    if (!s) {
      // 无行语义与 checkBudget 逐档对齐:scope = 无限额;rule = fail-closed。
      return ref.kind === 'rule'
        ? { budgetCents: null, grantedCents: 0n, configured: false }
        : { budgetCents: null, grantedCents: 0n, configured: true };
    }
    return { budgetCents: s.budgetCents, grantedCents: s.grantedCents, configured: true };
  });
}
