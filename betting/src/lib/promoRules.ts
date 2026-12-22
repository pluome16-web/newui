import { z } from 'zod';
import { stableHash } from './stableJson';
import { depositBonusCents, wageringRequiredCents, type DepositBonusTerms } from './promoFormulas';
import { PROGRESS_KINDS, checkProgressSpec } from './promoProgress';

// L3 规则 DSL(PRD §3.4a/b/d,阶段 2a A4)。**纯层:无 IO、无 Prisma、不接 dispatch。**
//
// ── 为什么 2a 不把它接进 dispatch ────────────────────────────────────────────
// 2a 的规则进不了 ACTIVE(promoLifecycle.ts,勘误 B.9),接上就是死代码。更要紧的是
// 评审 P0-2:M1 共存期的双发防线要等 A5 的迁移把 `sourceCampaignId` 填上、锚对齐之后
// 才成立。让评估路径先于防线上线,是把资损风险提前。订阅者留给 2c 与控制面一起上。
//
// ── 三条准入面(都是"会红"的常量,不是注释里的约定)────────────────────────
// ① 触发事件只放行 `deposit.credited`(勘误 B.5)。这是 #156 riskBand 物化降级为 2b
//    前置换来的对价 —— 让「2a 不碰高频事件」由 schema 拒绝保证。放开高频事件必须先做
//    §3.4c 的性能契约与 riskBand 物化。
// ② 动作只放行 `grantLockedBonus`。§3.4d② 的「creditCash 禁绑高频事件」在 2a 是
//    **结构性满足**的(压根没有 creditCash 动作),故不为一个无法表达的动作写死校验;
//    改用「枚举扩张即红」的守卫(见 test/promoRules.test.ts),扩枚举时逼人实现 ②。
// ③ 条件字段白名单**不含 `riskBand`** —— 有意偏离 §3.4b 的 player.* 白名单,见下方注释。

/** 放行的触发事件。扩这个数组前先落地 §3.4c 性能契约 + #156。
 *
 *  ── `bet.settled` 的覆盖面(2026-08-01 地基批 1,2026-09-02 勘误)──────────
 *  **不是全部下注**:`bet.settled` 只有两个 emit 源 —— 自研引擎(`games/engine.ts`)
 *  与六合彩逐注(`lottery.ts`)。三方游戏(PP / cryptogame / EliteHubz **三家**)
 *  emit 的是 `bet.placed` 与 `round.settled`,**都不是** `bet.settled`,
 *  所以**三方游戏的注不会触发任何投注类活动规则**。
 *
 *  ⚠️ **勘误(2026-09-02 盘点)**:原注释写「向导的游戏选择器据此只列自研+彩票
 *  (`betTriggerGames`)」—— **那个东西全仓不存在**,只有这句注释本身。也就是说
 *  当时声称的那道防线从来没有过,运营完全可以配一条只对三方游戏生效的投注规则,
 *  而它**永不触发且零信号**。原注释还写着「两个三方钱包」,现在是三家。
 *
 *  ⚠️ 另一处勘误:同期的盘点事实包写着「返水与投注类活动都不覆盖三方」——
 *  **返水那一半是错的**。返水订阅 `bet.placed`(三方三家都发),实测库里已计提的
 *  127 笔返水中 **114 笔正来自三方**;推广返佣订阅 `round.settled`,同样覆盖。
 *  **只有投注类活动不覆盖。**
 *
 *  现在的防线是**说出来**:`BET_TRIGGER_SCOPE_NOTE` 在后台建规则那一处原样渲染,
 *  并由守卫钉住「这句话」与「`bet.settled` 的真实 emit 源」「执行器真实订阅的事件」
 *  三者一致 —— 哪天三方补了 bet 粒度 emit,守卫会红,逼这句话跟着改。
 *  真正让它不可能配错(按游戏过滤/schema 拒绝)是另一件事,尚未做。 */
// 批 4a(2026-09-12)扩入 `round.settled` —— 三方游戏的**整局**结算。
// ⚠️ **存量规则的覆盖面一个字没变**:它们的 spec 里写着 `bet.settled`,而执行器按
// `spec.trigger.event !== ev.type` 逐条匹配(`promoExecutor.ts:114`),整局事件匹配不上它们。
// 所以「三方覆盖」是**运营显式选出来的**,不是我们替存量活动扩的面 ——
// 后者是静默的资金行为变更,没有任何人按下过同意。
// 批 4(2026-09-19,PRD `2026-09-18-promo-p0-coverage` §3.3A)扩入**账户类**三型:
// 注册 / 当日首次登录 / 绑定收款地址。三者的对价写在下面 `ACCOUNT_TRIGGER_EVENTS` 那里。
export const TRIGGER_EVENTS_2A = [
  'deposit.credited', 'bet.settled', 'round.settled',
  'user.registered', 'user.login', 'wallet.bound',
] as const;
export type TriggerEvent = (typeof TRIGGER_EVENTS_2A)[number];

/**
 * **账户类触发**(批 4):玩家做了一件与账户有关的事,不是充值也不是下注。
 *
 * 三条对价,少一条就不该放它们进来:
 * ① **它们的事件是 post-commit `.catch` 吞的**(埋点绝不能挡住注册 / 登录 / 绑定),
 *    所以先有 anti-join 补漏才翻的 tier —— 见 `eventTypes` 那三型与 `promoBackfill`;
 * ② **没有充值上下文**,锁定奖金的打码基数只能 `BONUS`(下方统一那道闸;
 *    #220 与投注触发那两次是同一个形态:基数取 0 → 算出 0 打码 → 等于发免打码现金);
 * ③ **必须设开始时间** —— 深回填会给存量事件补投递行,没有起点就意味着
 *    「全站历史上每一个注册过的人」都落在窗口里(与投注触发那条逐字同理)。
 *
 * ⚠️ **「当日首次登录」不是一个条件,是幂等键**:发放锚是
 * `keys.promo(ruleId, 'login:{userId}:{dateKey}')`(`promoEventInput.accountAnchor`),
 * 同一天第二次登录撞上 `RewardGrant @@unique` 直接幂等短路。给终身键的话玩家
 * **第二天就领不到且零报错**(PRD §3.3A 四格「幂等」那条)。
 */
export const ACCOUNT_TRIGGER_EVENTS = ['user.registered', 'user.login', 'wallet.bound'] as const;
export type AccountTriggerEvent = (typeof ACCOUNT_TRIGGER_EVENTS)[number];

/**
 * 这个触发有没有**充值上下文**(= 打码基数里那个「充值额」取得到真值)。
 *
 * **单一判据,四个消费方**:锁定奖金的打码基数闸 · 出款打码的 `DEPOSIT_PLUS_BONUS` 闸 ·
 * 积木台给不给「打码基准」那个控件 · 执行器算打码时喂哪个基数。
 * 各写一遍的形态已经兑现过三次(#220 invocation · 地基批 1 投注 · 批 4a 的
 * `round.settled` —— **那一次漏了**,见下方那道闸的勘误),所以这里收成一句话。
 */
export function triggerHasDepositContext(trigger: RuleSpec['trigger']): boolean {
  return trigger.kind === 'event' && trigger.event === 'deposit.credited';
}

/**
 * 这个触发下,锁定奖金的打码基数**只能是 `BONUS`** 吗。
 *
 * `wageringRequiredCents = 基数 × 倍数`。基数取「充值额」时,执行器在没有充值上下文的
 * 触发下只能传 `0n` —— 于是一份写着「3 倍打码」的 spec 发出去的实际是**无打码现金**。
 * 审批人看不出问题、账目也全对,是典型的静默击穿。所以堵在 zod,让它**根本表达不出来**。
 *
 * **判据是「这个触发算不算得出一个非零基数」,不是「它是不是充值触发」** ——
 * `sweep` 没有充值上下文,但它的基数是人群真实值(净亏损,执行器传 `cand.basisCents`),
 * `DEPOSIT` 在那里算出的是真实打码要求,不是 0。所以 sweep **不在**这道闸里。
 *
 * ⚠️ **勘误(2026-09-19,批 4 数同类时查出)**:这道闸此前是**两段手抄的 if**
 * (`bet.settled` 一段 + `invocation` 一段),于是 2026-09-12 批 4a 加
 * `round.settled` 时**漏了它** —— 整局触发同样没有充值上下文(`promoRuleEval` 里
 * `ctx.event.kind === 'deposit' ? usdCents : 0n`,整局事件映射成 `kind:'bet'`),
 * 却一直能配出 `DEPOSIT` 基数。积木台不给那个控件,所以运营点不出来;
 * 手写原始 JSON 与 AI 那两条路配得出来,而它发的是免打码现金。
 * **这就是「同型判定各写一遍必然漏一处」的第四次兑现**,所以本批收成这一个函数。
 */
export function wageringBasisMustBeBonus(trigger: RuleSpec['trigger']): boolean {
  if (trigger.kind === 'invocation') return true;
  if (trigger.kind === 'event') return trigger.event !== 'deposit.credited';
  return false; // sweep:基数是人群净亏损,非 0
}

/**
 * **投注触发的覆盖面,给运营看的那一句。**
 *
 * 单独导出成常量而不是写在页面里:这句话必须与三处代码事实保持一致
 * (`bet.settled` 的 emit 源 · 执行器订阅的事件 · 本表),
 * 而写在页面里的话没有任何东西能把它和那三处绑住 —— 那正是本项目
 * 「知识写在注释/文案里等于没写」那条纪律说的情况。
 */
// 文案本体在 `promoScopeCopy.ts`(**没有任何 import** 的纯模块)——
// 后台那一页是 `'use client'`,而本文件的依赖链上有 `node:crypto`,
// 直接从这里引会让 `next build` 失败(打包面守卫当场拦下,那道守卫是一次生产停机换来的)。
export { BET_TRIGGER_SCOPE_NOTE } from './promoScopeCopy';

/**
 * **事件字段归属表**:哪个触发事件提供哪些 `event.*` 字段。
 *
 * 存在的理由:`event.usdCents`(充值额)与 `event.betUsdCents`(投注额)是两个语义,
 * 一条投注规则若引用了 `event.usdCents`,求值取不到值 → `conditionMet` 判不满足 →
 * **规则永不发放且零信号**(#221 同型)。靠人记住"投注规则别写充值字段"必然出事,
 * 所以做成 schema 拒绝(见下方 superRefine)。
 *
 * `Record<TriggerEvent, …>` 是承重的:扩 `TRIGGER_EVENTS_2A` 而这里没加条目 →
 * **typecheck 直接红**,而不是运行时静默地"新事件没有任何可用字段"。
 */
export const EVENT_FIELDS_BY_TRIGGER: Record<TriggerEvent, readonly string[]> = {
  // 批 3 扩入支付方式与链。**只属充值触发** —— 投注事件里没有这两样,
  // 混用由 zod 拒绝,而不是求值时静默判不满足(#221 同型)。
  // 批 1 扩入 `event.depositIndexToday`(当天第几笔)。**随载荷走**,与 `depositIndex` 同一处算定。
  'deposit.credited': ['event.usdCents', 'event.depositIndex', 'event.depositIndexToday', 'event.method', 'event.network', 'event.currency'],
  'bet.settled': ['event.betUsdCents', 'event.win', 'event.game', 'event.multiplier', 'event.provider', 'event.category', 'event.venue'],
  // 整局口径:**字段名相同、含义变成「这一局」**(投注额 = 本局总投注,倍数 = 派彩 ÷ 总投注)。
  // 不另起一套 `event.roundUsdCents` 之类的名字 —— 那会让运营在两套词汇里各学一遍同样的东西,
  // 而条件的语义(下了多少 / 中没中 / 什么游戏 / 几倍)本来就是一样的。
  // 标签按触发口径分叉,判定在 `promoBlocks.fieldLabelFor`。
  'round.settled': ['event.betUsdCents', 'event.win', 'event.game', 'event.multiplier', 'event.provider', 'event.category', 'event.venue'],
  // ── 账户类三型(批 4)。每一项都**真的在载荷里**,不是占位 ─────────────────
  // 这张表不许有空条目:空 = 该触发的 `event.*` 条件全部取不到值,而运营在面板上
  // 仍然看得到那些积木(守卫 `test/promoRules.test.ts` 钉着「每型至少一个字段」)。
  'user.registered': ['event.referred'],
  'user.login': ['event.twoFactor'],
  'wallet.bound': ['event.addressFamily'],
};

/** 放行的动作。扩这个数组时**必须同时实现经济不变量 ②**(见文件头)。
 *  2b 扩入 `creditCash`(承载 CASHBACK 的 payoutMode=CASH:无打码现金)。 */
export const RULE_ACTIONS_2A = ['grantLockedBonus', 'creditCash', 'grantRateBoost'] as const;

/** 人群 provider 白名单(§3.4b:sweep 的候选人由**域内** provider 产出)。
 *  `netLoss` = cashback.ts 的三源聚合,**绝不在 DSL 里重造**(重造必然破坏等价)。 */
// 人群算法的名字清单。**与 `cashback.POPULATION_REGISTRY` 的键必须一一对应** ——
// 这里多一个名字而注册表里没有,表现是运营在下拉里选得到、执行器 `POPULATION_REGISTRY[...]`
// 取到 undefined;反过来则是能力配不出来。两处同批改。
export const POPULATION_PROVIDERS = ['netLoss', 'netDeposit'] as const;

// 条件字段白名单搬去了零依赖叶子模块 `promoFields.ts`(客户端组件要引用它,
// 而本文件的依赖链上有 node:crypto,打包不进浏览器)。这里原样再导出,既有 import 不受影响。
import { CONDITION_FIELDS } from './promoFields';
import { SINCE_LAST_FIELDS, sinceLastReject } from './promoSinceLastSpec';
import { CONDITION_FIELD_META } from './specFieldMeta';
import { BOOST_KINDS } from './promoBoostSpec';
// 限领「按谁算」的值集与口径(批 1)。零 import 的叶子,zod / 积木台 / 执行器共用一份 ——
// 手抄的那一份漂掉的形态是「面板让你勾、保存时被弹回来」,或者「存进去了没人读」。
import { LIMIT_SCOPES, IDENTITY_SIGNALS } from './promoLimitScope';
export { CONDITION_FIELDS };

const cents = z.string().regex(/^\d+$/, '金额必须是最小单位整数字符串(非负)');
/** 百分比允许 >100(如 200% 首充),但要有上限 —— 无上限的百分比是 §3.4d 的经济荒谬面。 */
const percent = z.number().int().min(0).max(1000);

// ── 金额公式(§3.4b 四种)────────────────────────────────────────────────────
// `percentOf` **必须带 capCents** = 经济不变量①(继承 campaigns.ts 对 PERCENT 强制
// maxBonus 的既有铁律)。做成 zod 必填字段,而不是审批人肉眼看。
export const FormulaSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('fixed'), amountCents: cents }).strict(),
  // `of` 二选一:充值额 或 投注额。**哪个合法由 trigger 决定**(superRefine 的归属校验),
  // 不在这里用 literal 锁死 —— 锁死就表达不了投注类活动。
  z.object({ kind: z.literal('percentOf'), of: z.enum(['event.usdCents', 'event.betUsdCents']), percent, capCents: cents }).strict(),
  z.object({
    kind: z.literal('tiered'), of: z.literal('event.usdCents'),
    tiers: z.array(z.object({ minCents: z.number().int().nonnegative(), bonusCents: z.number().int().nonnegative() }).strict()).min(1),
  }).strict(),
  z.object({
    kind: z.literal('ladder'), byIndex: z.literal('event.depositIndex'),
    percents: z.array(percent).min(1), capCents: cents.optional(),
  }).strict(),
]);
export type Formula = z.infer<typeof FormulaSchema>;

/**
 * 公式的**金额基数**字段(`fixed` 是定额,不读事件 → null)。
 *
 * **单一实现,两个消费方**:① zod 的归属校验(基数必须属于本 trigger 的事件);
 * ② 求值时挑基数(`promoRuleEval`)。各写一遍的话,校验放行的组合与求值实际读的字段
 * 会分叉,而分叉的形态是「按错误的基数算钱」——账目自洽、金额是错的、零信号。
 *
 * ⚠️ **`ladder` 有两个字段,只有一个是基数**(2026-08-01 回归抓到的真缺陷):
 * `byIndex: 'event.depositIndex'` 是**档位选择器**(第几笔用第几档比例),
 * 金额基数仍然是**充值额** —— `depositBonusCents(terms, basisCents, depositIndex)`
 * 两个参数分别喂这两样。初版把 `byIndex` 当基数返回,于是 basis 取到 0、
 * 阶梯活动金额恒为 0 → `zero-amount` 跳过 → **整类活动静默停发**。
 * 单测在 `test/promoRules.test.ts` 钉住这一条。
 */
export function formulaBasisField(f: Formula): string | null {
  switch (f.kind) {
    case 'fixed': return null;
    case 'percentOf': return f.of;
    case 'tiered': return f.of;
    case 'ladder': return 'event.usdCents'; // 见上:基数是充值额,不是 byIndex
  }
}

const ConditionSchema = z.object({
  field: z.enum(CONDITION_FIELDS),
  op: z.enum(['eq', 'ne', 'gte', 'lte', 'in']),
  // **数值必须是整数**(审查 P1-12)。条件求值里 `looseEq` 对 bigint×number 走 `BigInt(b)`,
  // 非整数直接抛 `RangeError`,而抛出点在执行器的 try **之外** —— 一条 `value: 10.5`
  // 就能让该租户**每一条**充值事件在遍历前爆掉,所有规则一起停发,重试 5 次进 failed。
  // 审批人看 spec 也看不出 10.5 有什么问题,所以这道闸必须在 zod 上。
  value: z.union([
    z.number().int('条件数值必须是整数(金额用最小单位、百分比用整数)'),
    z.string(),
    // boolean:`event.win`(中奖/未中奖)唯一的表达方式。**没有它这个字段配不出来** ——
    // 而字段在白名单里、编辑器能选,配了却存不进去,是另一种「点得到但不生效」。
    z.boolean(),
    z.array(z.union([z.string(), z.number().int('条件数值必须是整数')])),
  ]),
}).strict();

// ── 动作参数白名单(§3.4b)──────────────────────────────────────────────────
// 每个字段都直接影响资金,故**全部必填**(可为 null 的用 `.nullable()` 而非 `.optional()`
// —— 逼作者显式表态,而不是"忘了写"和"故意不限"长得一样):
//   · maxConvertCents 缺失 = 没收上限失效、放大出款(bonus.ts:145-153)
//   · expiryDays 缺省会取 bonus.ts 的 30 天而非 Campaign 的 7 天 → **迁移即不等价**
//
// ── `wageringScope`(2026-07-25:从第四个假配置面改成真开关)────────────────────
// 它原来叫 `wageringGameScope`,类型是 `z.unknown().nullable()`,注释当作「打码游戏
// 范围」解释 —— 而**三个执行器一次都没把它传给 `grantLockedBonus`**。手写进 JSON 也
// 不生效。同时 VIP 礼金用的是**同一个机制**(vipRewards 传 `wagerScopeSnapshot`)且
// 真的在按游戏加权 —— 于是同一套打码引擎跑出两套口径:VIP 礼金按权重算,充值奖金
// 不算,玩家可以用最低波动的游戏把充值奖金刷穿。
//
// 现在是**必填二选一**,而不是让人往 spec 里塞一张逐游戏费率表:
//   · `ALL_GAMES`   全游戏 100%(旧行为;迁移一律落这一档,不改动任何存量经济)
//   · `GAME_PLANE`  按租户配的打码贡献比例(2026-09-09 起**跟随当前配置**,不再是发放时快照 ——
//                    运营改比例或排除名单,这笔奖金剩下的打码当场按新值算)
// **刻意不支持在 spec 里写逐游戏费率**:`tenant.config.gamePlane` 已经是那份数据的
// 唯一事实源,再开一处就是两个源头,而打码权重漂移是静默的资金泄漏。
const GrantLockedBonusParams = z.object({
  maxConvertCents: cents.nullable(),
  expiryDays: z.number().int().positive(),
  wageringMultiplier: z.number().int().min(1),
  wageringBasis: z.enum(['BONUS', 'DEPOSIT', 'DEPOSIT_PLUS_BONUS']),
  wageringScope: z.enum(['ALL_GAMES', 'GAME_PLANE']),
}).strict();

// creditCash = **无打码现金**,直入可提现余额。所以它没有 wagering 系列参数 ——
// 用同一个 params 形状会让作者以为"填了打码倍数就会生效",而实际被忽略(静默的假配置)。
const CreditCashParams = z.object({}).strict();

// grantRateBoost = **费率加成额度**(批 4b)。发出去的不是钱,是「今后按更高比例算、
// 额外部分累计到 N 就核销」的承诺;真正的钱在返水/返佣计提时逐笔发出。
//
// **`amount` 在这一档里是「额度」**,不是发多少钱 —— 复用同一个公式面是有意的:
// 运营一样会想配「按充值额的 10% 给额度」。另起一个 `quota` 字段的话,
// 四种金额公式(固定/比例/分档/递减)要在两个字段上各实现一遍。
// ⚠️ 三个参数**都带 `boost` 前缀**,不叫 `kind` / `days`:动作参数的元数据表按
// **裸参数名**索引(`ACTION_PARAM_META[tail]`),而 spec 里已经有 `amount.kind`、
// `progress.kind`、`withdrawal.review.days` —— 重名会让回读把另一处的标签套上来,
// 而那是一句读起来完全通顺的错话。
const GrantRateBoostParams = z.object({
  /** 加哪一样。值集事实源在纯层 `promoBoostSpec.BOOST_KINDS`。 */
  boostKind: z.enum(BOOST_KINDS),
  /** 在原费率之上**额外**加多少(万分比)。必须为正 —— 这条 DSL **只能加不能减**
   *  (PRD §2 非目标:调低是商务决定,不该藏在活动里)。 */
  boostBps: z.number().int().positive(),
  /** 兜底止期天数。省略 = 90 天(PO 定)。额度制没有自然终点,不设兜底的形态是
   *  「玩家半年后回来还带着一笔谁也想不起来的加成」。 */
  boostDays: z.number().int().positive().optional(),
}).strict();

const ActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('grantLockedBonus'), amount: FormulaSchema, params: GrantLockedBonusParams }).strict(),
  z.object({ type: z.literal('creditCash'), amount: FormulaSchema, params: CreditCashParams }).strict(),
  z.object({ type: z.literal('grantRateBoost'), amount: FormulaSchema, params: GrantRateBoostParams }).strict(),
]);

// ── 预算引用:经济不变量③ ──────────────────────────────────────────────────
// **任何规则必须有 budgetRef** —— 继承 campaigns.ts 对 MANUAL 的铁律「否则=内控作案面」,
// 按 §3.4d③ 推广到全部规则。故这里**没有** `kind:'none'` 这个选项(rewards.ts 的 BudgetRef
// 有,那是给域内直发用的);DSL 里表达不出「不受预算约束」。
const BudgetRefSchema = z.discriminatedUnion('kind', [
  // 迁移产物指向来源 Campaign,与旧路径共用 `Campaign.grantedCents` 计数
  // (§3.2a:预算不迁,2c 才原值搬运到 RewardBudget)。
  z.object({ kind: z.literal('campaign'), campaignId: z.string().min(1), mode: z.enum(['strict', 'soft']) }).strict(),
  // 规则自有预算 → 引擎填 scopeKey = `promo:{ruleId}`。规则 id 在写 spec 时还不存在,
  // 故 spec 里只声明"用自己的",不写死 key。
  z.object({ kind: z.literal('rule'), mode: z.enum(['strict', 'soft']) }).strict(),
]);

// ── limits:**只保留引擎真的执行的那一个字段**(2026-07-25 收窄,#225)────────────
//
// 收窄前这里有两个字段是纯装饰 —— 写进每一条 spec、进 contentHash、在后台 JSON 面板里
// 显示,但**全库没有一行代码读它们的值**:
//
//   · `perUser.window: 'lifetime'|'day'|'week'|'campaign'`
//       计数实现(promoPriorGrants.ts)的 where 里没有任何时间条件,永远是终身累计。
//       运营配「每周限领 1 次」→ 保存通过、界面正常、玩家第一周领完**永久领不到**,
//       而且发出去的钱账目全对、没有任何错误信号。这是最难查的一类:
//       症状长得像"运营填错了",排查方向从一开始就是错的。
//   · `dedupeBy: 'event.id'|'event.orderId'|'user+window'`
//       注释声称它决定幂等键后缀,实际三个执行器各自写死
//       (event→orderId / sweep→`periodKey:userId` / invocation→opRef)。
//       而且它**本就不该是配置项** —— 去重粒度由触发方式唯一决定,运营选错不会得到
//       新玩法,只会重复发钱或漏发。
//
// **为什么是删而不是实现**:按日/按周限领(每日充值奖励、周重载奖金)是真实且常见的
// 玩法,但目前不做(2026-07-25 产品确认)。留着一个配得出来、不生效、无信号的开关,
// 比没有这个开关危险得多。删掉之后要加就得改 schema —— `.strict()` 会让漏改消费面的
// 那次提交在测试里红,而不是在生产上静默少发。
//
// **加回来时的硬要求**:周期口径必须复用 `cashbackPeriods.ts` 锚到 ISO 自然周/自然日的
// 实现,绝不重造 —— 上一次重造周期键(写成"今天往回 7 天")直接兑现成生产 P0(#219,
// 同一笔亏损被按天重返最多 7 次)。
const LimitsSchema = z.object({
  /** 每人限领次数 + 周期。**`period` 决定计数窗口**(2026-07-28 加):
   *   · `lifetime`(省略即此)= 终身累计,与旧行为逐字节等价;
   *   · `day` / `week` = 按租户 tz 的自然日 / ISO 自然周重置(周期起点见 `promoLimitPeriods`)。
   *  **字段名用 `period` 不用 `window`** —— DSL 顶层已有 `window`(活动起止时间窗),同 spec
   *  两个 `window` 会混,且 `window` 曾是被删的假配置面旧名(2026-07-25 收窄 #225)。
   *  **用 `.optional()` 不带 `.default`**:存量 spec(只有 `max`)parse 后形状不变、contentHash
   *  不漂;消费方一律 `period ?? 'lifetime'` 兜底。省略 perUser = 不限次。 */
  perUser: z.object({
    max: z.number().int().positive(),
    // 批 3 补 'month':与 `progress.period` 对齐(那边早就有月)。
    // 周期起点单源 `promoLimitPeriods.periodStartUtc`,**锚在日历月初** ——
    // 写成「往回 30 天」的形态是周期键每天前移、窗口重叠,#219 的 P0 就是这么来的。
    period: z.enum(['lifetime', 'day', 'week', 'month']).optional(),
    /** **按谁算**(批 1,PRD §3.3D)。省略 = `account`,与存量 spec 逐字节等价。
     *
     *  `identity` = 关联账号合起来算一个人。「同一人」的判定**复用风控的多账户关联检测**
     *  (`promoIdentity.ts` → `risk.linkedAccountIdsFor`),营销这边一条判定都不写。
     *
     *  ⚠️ **只放行 event / invocation 两种触发**(见下方 superRefine):周期结算执行器
     *  **根本不读 `limits.perUser`**(它按 `periodKey:userId` 天然一期一次),
     *  放行 sweep 的形态是运营勾了「按身份」、界面显示得好好的、而没有任何代码读它 ——
     *  假配置面。 */
    scope: z.enum(LIMIT_SCOPES).optional(),
    /** `identity` 才有意义:认哪几条关联边。省略 = 只认提现地址(PRD §3.3D 的默认)。
     *
     *  ⚠️ **scope 不是 identity 时不许出现**(superRefine 拒):填了没人读就是假配置面,
     *  而它长得像「我已经选好按什么判了」。 */
    identitySignals: z.array(z.enum(IDENTITY_SIGNALS)).min(1).optional(),
  }).strict().optional(),
  /** **总量闸**(批 3,D-18)。与 `perUser` 是两件事:那个管「一个人能领几次」,
   *  这个管「这条活动一共能发多少」。判定口径单源 `promoCapSpec.capBlock`,
   *  取数与加锁在 `promoCaps.ts`;**不建预算行** —— 直接按 `RewardGrant` 聚合。
   *  两个数都可省;省了 = 不限(与 `perUser` 省略同一条口径,存量 spec 形状不变)。 */
  total: z.object({
    users: z.number().int().positive().optional(),
    grants: z.number().int().positive().optional(),
  }).strict().optional(),
  /** 每日发放上限(分,租户本地日)。**放在 `limits` 而不是新开一个 `budget` 顶层键** ——
   *  PRD 里写的是 `budget.dailyCapCents`,但 spec 顶层已经有 `budgetRef`,
   *  两个只差三个字母的键会被混着读(与「`perUser.period` 不叫 `window`」同一条判据:
   *  同 spec 里两个近名键,漏改的那一处不会红,只会静默按另一个走)。
   *  语义上它也确实是闸不是预算:它不建行、不累计、不参与 `grantedCents`。 */
  dailyCapCents: cents.optional(),
  /** **每人每日金额上限**(分,租户本地日;2026-09-20,PRD `2026-09-20-stacking-and-per-user-caps.md`)。
   *
   *  与上面那个 `dailyCapCents` **只差两个字,但管的是两件事**:那个是**整条活动**今天最多发多少,
   *  这个是**一个人**今天最多从这条活动拿多少。指定渠道加赠那类按比例发的活动要的是后者 ——
   *  怕的是同一个人一天反复充提刷加赠,而活动级上限拦不住他(他一个人就能把额度吃光,
   *  表现是别的玩家今天什么都拿不到)。
   *
   *  **封金额不封次数**(PO 2026-09-20 定):次数用 `perUser{max, period:'day'}` 就能表达。
   *  **省略 = 不限**;`.optional()` 不带 `.default`,存量 spec 形状不变、contentHash 不漂。
   *  **撞上是整笔不发,不做截断**(PRD §3.3)—— 截断会让玩家拿到一个他看不懂的零头。 */
  perUserDailyCapCents: cents.optional(),
  /** **能不能与其他活动叠加**(2026-09-20,同一份 PRD)。
   *
   *  ⚠️ **省略 = false = 不可叠**,与本键存在之前**逐字等价**。
   *  「一笔充值只发一条活动」此前是成文的既定决定(`prd/2026-07-19-promo-engine.md:205`
   *  称它「已是成文产品承诺」),本键是那条决定的**逐条例外开关** ——
   *  文档 §4-B「指定渠道加赠」要求它「默认可叠加」,而那条活动要与首存送同时发。
   *
   *  ⚠️ **判定不只在选择器里**:执行器事务内那道「本单已有谁发过」的探针**也读它**
   *  (`promoExecutor`,PRD §3.1)。只改一处的形态是「勾了可叠加但第二笔就是不发,
   *  而后台显示的是幂等去重」—— 看起来完全正常。 */
  stackable: z.boolean().optional(),
}).strict();

const TriggerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('event'), event: z.enum(TRIGGER_EVENTS_2A) }).strict(),
  // sweep:定时 + 域内 population provider 产出候选人(承载 CASHBACK)。
  // `period` 与 provider 的窗口口径绑定 —— **periodKey 由 provider 产出,引擎只透传**
  // (plan §11 P0-2:引擎自己重算窗口,差一秒跨天就是不同的幂等锚 = 同周期双发)。
  // `minBasisCents`:人群门槛 —— 基数(如净亏)低于它的候选人不参与(承载旧 CASHBACK 的
  // `minLossCents`,语义逐字对齐 settleCashback:`basis < min → skip`)。它是**人群**参数
  // 而不是 condition:sweep 无事件,conditions 只有 player.*,而这个门槛作用在 provider
  // 产出的 basis 上。过滤实现收口在 applyMinBasis(单一实现,shadow 与执行器共用)。
  z.object({ kind: z.literal('sweep'), population: z.enum(POPULATION_PROVIDERS), period: z.enum(['DAILY', 'WEEKLY', 'MONTHLY']), minBasisCents: cents.optional() }).strict(),
  // invocation:运营/API 显式调用(承载 MANUAL)。**不进 dispatch 匹配** ——
  // 这一条由 PromoRule.triggerKind 顶层列结构性保证(2a A3 提前埋的),不靠运行时判断。
  z.object({ kind: z.literal('invocation') }).strict(),
]);

// ── 带状态进度块(游戏挑战活动,PRD 2026-08-03 批 1)────────────────────────────
//
// **可选**:不写 = 现有的无状态规则,一字节不变(存量 spec parse 后形状不变、contentHash 不漂)。
// 写了 = 这条规则要跨多注累计(连中/连输/连续活跃天/周期累计/里程碑)。
//
// 参数**形状**在这里、参数**边界与经济护栏**在 `checkProgressSpec`(纯层,单测直接喂)。
// 分开的理由是 ②ˣ:边界判定是口径,口径要能喂真实值跑,不能只能通过构造整份 spec 间接验。
const ProgressSchema = z.object({
  kind: z.enum(PROGRESS_KINDS),
  target: z.number().int(),
  period: z.enum(['day', 'week', 'month']).optional(),
  basis: z.enum(['count', 'amount']).optional(),
  // `firstEver`(首玩)**刻意不在这里** —— 它要查源表历史才算数,而那条查询本批没做。
  // 放行一个没人读的字段 = 「首次体验送 $5」发给每个第 1 局的人,包括老玩家。见 promoProgress。
}).strict();

/**
 * conditions 有没有「最低单注金额」下限 —— 连输安慰奖的经济护栏(§3.1g⑰)。
 *
 * **只认 `>=` 且为正**:`lte` 是上限,配上去反而把玩家钉在小额注上,风险更大;
 * `>= 0` 等于没设。判定写在这里而不是 checkProgressSpec 里,是因为「什么样的条件算最低单注」
 * 是 DSL 的事,而「哪些机制需要它」是机制的事。
 */
function hasMinBetCondition(cs: readonly { field: string; op: string; value: unknown }[]): boolean {
  return cs.some((c) => c.field === 'event.betUsdCents' && c.op === 'gte' && typeof c.value === 'number' && c.value > 0);
}

/**
 * 这条规则要不要**查目录**才判得了(批 3)。
 *
 * `event.category` / `event.venue` 不在事件载荷里,得按 `event.game` 去解析归属。
 * **投注是本项目最热的链路**,所以执行器只在这个函数说「要」的时候才去查 ——
 * 无条件解析的形态是:全站没有一条规则用到分类,而每一注都多付几次查询。
 *
 * 判据只看字段名,不看 op:`ne`(不是某个厅)同样要先知道它落在哪个厅。
 */
export function needsGameScope(cs: readonly { field: string }[]): boolean {
  return cs.some((c) => c.field === 'event.category' || c.field === 'event.venue');
}

/**
 * **账户当前状态**那四个条件字段(批 1,PRD §3.3B)。
 *
 * 单独成集是因为它们的**取值代价**与别的 `player.*` 不是一个量级:那些全落在
 * `User` 一行上(`playerContextFor` 一次查询),这四个各自要查账户余额 / 提现 /
 * 锁定奖金 / 充值单。所以取值面只在**真有规则用到**时才建(`needsAccountState`),
 * 与分类/场馆那两个「载荷里没有、要查目录」的字段同一条处理 ——
 * 投注是本项目最热的链路,无条件查的形态是「全站没有一条规则用到余额,
 * 而每一注都多付四次查询」。
 */
export const ACCOUNT_STATE_FIELDS = [
  'player.balanceCents', 'player.hasWithdrawnInWindow', 'player.hasOpenWagering', 'player.depositedEver',
  // 回归存送(2026-09-20):距上次充值 / 距上次登录多少天。
  // **取不到值就判不满足** —— 从没充过值的人不是「回归」,是新人。
  'player.daysSinceLastDeposit', 'player.daysSinceLastLogin',
] as const;

/** 这批条件里有没有用到账户当前状态 —— **判据单源**,四个消费方都问这一句。
 *  各写一遍 `field.startsWith('player.has')` 之类的形态是漏掉 `balanceCents`,
 *  而漏掉的那一处取不到值 = 条件判不满足 = 那条活动静默不发(#221 同型)。 */
export function needsAccountState(cs: readonly { field: string }[]): boolean {
  return cs.some((c) => (ACCOUNT_STATE_FIELDS as readonly string[]).includes(c.field));
}

/**
 * conditions 圈定了哪些游戏。**只从正向限定(`eq` / `in`)取**。
 *
 * **两个消费方**:zod 的连中白名单校验(下方 superRefine)与**按期判定的范围过滤**
 * (`promoExecutor` 的 lottery.settled 路径按它把该期注单聚合成一次净赢判定)。
 * 各写一遍的话,zod 按一套游戏放行、执行器按另一套聚合 —— 形态是「活动配了 A+B,
 * 只按 A 判」,账目全对、静默。
 *
 * `ne`(排除某个游戏)取不到集合 → 返回空 → `checkProgressSpec` 判「连赢/连输必须指定游戏」而拒。
 * 这是有意的 fail-closed:排除式写法下,新上架的游戏会自动落进活动范围,而
 * 「中 ≠ 赚」的白名单是逐个游戏列出来的,拦不住一个还没列过的新游戏。
 */
export function gamesFromConditions(cs: readonly { field: string; op: string; value: unknown }[]): string[] {
  const out: string[] = [];
  for (const c of cs) {
    if (c.field !== 'event.game') continue;
    if (c.op === 'eq' && typeof c.value === 'string') out.push(c.value);
    else if (c.op === 'in' && Array.isArray(c.value)) out.push(...c.value.filter((v): v is string => typeof v === 'string'));
  }
  return out;
}

// ── 出款条件(2026-09-11,积木台批 2)──────────────────────────────────────────
//
// **可选**:不写 = 与今天完全一致(参与者的提现走平常规则)。写了 = 拿到这条活动的钱之后,
// 这个玩家身上会多出几条义务(见 `PromoWithdrawalHold`)。
//
// 三种条件的性质**完全不同**,所以是三个独立的可选块,不是一个枚举:
//   · `review`   —— **不挡提现**,只是让这期间的提现进人工队列(骑在既有的风控复核链上)
//   · `wagering` —— 硬挡:真金投注没打够就提不了
//   · `timeLock` —— 硬挡:时间没到就提不了
// 合成一个枚举的话,「又要稽核又要打码」这种常见组合就表达不出来。
//
// ⚠️ **与奖金自己的打码是两回事**:`grantLockedBonus.params.wageringMultiplier` 管的是
// 「这笔奖金什么时候能变成可提现余额」,这里管的是「这个玩家什么时候能把钱提走」。
// 免打码现金没有前者、却可能需要后者 —— 那正是这一段存在的理由。
const WithdrawalBlockSchema = z.object({
  // 义务期上限 365 天:再长就不是「这次活动的条件」,是给这个玩家挂了一个永久标记,
  // 而那种事该由风控画像做,不该由一条营销活动做。
  review: z.object({ days: z.number().int().min(1).max(365) }).strict().optional(),
  wagering: z.object({
    basis: z.enum(['BONUS', 'DEPOSIT_PLUS_BONUS']),
    // 上限 100 倍:与奖金打码倍数同一个量级上限。没有上限的倍数是经济荒谬面的另一种形态
    // —— 只不过这次荒谬的方向是**玩家永远提不出钱**,而那会变成客诉与退款。
    multiplier: z.number().int().min(1).max(100),
  }).strict().optional(),
  timeLock: z.object({ hours: z.number().int().min(1).max(8760) }).strict().optional(),
  // ── 「提款前须先完成一笔充值」(批 4,2026-09-19,PRD §3.2 P0-4)──────────────
  //
  // **注册送体验金的主防线**(PO 2026-09-18 选 A)。按身份限次对它几乎无效 ——
  // 小号没提过款、没有提现地址,那一维只剩 IP 而 IP 默认关着(PRD §3.3D);
  // 而「没充过值就提不走」是结构性的:薅到了也带不走。
  //
  // **空对象,和 `optIn` 同一个先例**:这一档没有参数(「一笔」就是一笔,
  // 给个「几笔」会让运营以为自己在设一个风控阈值,而它是一道资格闸不是额度)。
  // 将来真要「累计充值满 $X」,那是**另一个键**,不是往这里塞字段 ——
  // 两者的拒绝话术与解除时机都不一样。
  depositFirst: z.object({}).strict().optional(),
}).strict();

export const RuleSpecSchema = z.object({
  trigger: TriggerSchema,
  /** 活动时间窗。与 conditions 分开:它判的是 `asOf`(P7 的业务时间),不是事件 payload。 */
  window: z.object({
    startsAt: z.string().datetime().nullable(),
    endsAt: z.string().datetime().nullable(),
    // ── 每日时段 / 星期(批 3,2026-09-12)。**additive,老配置照常解析** ──────
    // 与 startsAt/endsAt 是两回事:那个管「活动哪天开始哪天结束」,
    // 这两个管「每天哪几个小时、每周哪几天」。判定按**租户时区**(ADR-42),
    // 单源 `promoDailyWindow.inSchedule`。
    //
    // ⚠️ `toMin < fromMin` 是**合法的跨夜**(22:00→次日 02:00),不是笔误 ——
    // 它恰恰是夜场加成最常见的配法。别在这里加「to 必须大于 from」的校验。
    daily: z.object({
      fromMin: z.number().int().min(0).max(1439),
      toMin: z.number().int().min(0).max(1439),
    }).strict().nullable().optional(),
    // 0=周日…6=周六。**空数组 = 不限**(与不配等价)——
    // 当成「一天都不发」的话,运营把勾全取消就是静默停发。
    weekdays: z.array(z.number().int().min(0).max(6)).max(7).nullable().optional(),
  }).strict(),
  conditions: z.array(ConditionSchema),
  actions: z.array(ActionSchema).min(1),
  limits: LimitsSchema,
  budgetRef: BudgetRefSchema,
  progress: ProgressSchema.optional(),
  withdrawal: WithdrawalBlockSchema.optional(),
  // ── 报名制(2026-09-13,PRD `2026-09-13-promo-opt-in.md`)──────────────────
  // **有这个块 = 这条活动要玩家自己点「参与」才算数。** 空对象是有意的,
  // 与 `CreditCashParams` 同一先例:将来「前 N 名报名者」「报名有效期」这类参数
  // 长在这个块里,不必再挪位置。
  //
  // ⚠️ **默认不写这个键**(`.optional()` 且**不给 `.default`**)——
  // 给了默认值的话,存量活动 parse 之后形状会变、内容指纹跟着漂;
  // 而「默认要报名」更糟:线上所有在跑的活动对所有人当场停发。
  // 与 `limits.perUser.period` 的处理同形。
  optIn: z.object({}).strict().optional(),
  // ── 发放前人工审核 / 申请制(批 3,PRD §3.3C)────────────────────────────
  // **有这个块 = 这条活动算出来的钱要人点过才发。** 两种发起方式同一张单
  // (`PromoApplication`):默认由**系统**按周期算出名单时落单;
  // `selfApply` = 由**玩家**在活动页点「申请」落单(申请制,PRD 说的「参与方式第三态」)。
  //
  // ⚠️ **玩家不进审批闸** —— 闸的 `requestedBy` 是操作员 id。玩家的申请只落这张单,
  // **运营那个「批准发放」的动作才进闸**,再由另一个人批(闸①禁自批)。
  //
  // ⚠️ 与 `optIn` 是两件事,别合并:`optIn` 是「先报名才开始算」(报完名照样自动发),
  // 这个是「算出来了也不自动发」。一条活动可以两样都要。
  //
  // 默认不写这个键(`.optional()` 且不给 `.default`)—— 给默认值会让存量 spec
  // parse 后形状变、内容指纹漂;而「默认要审核」更糟:线上在跑的活动当场全部停发。
  review: z.object({
    selfApply: z.boolean().optional(),
  }).strict().optional(),
}).strict().superRefine((spec, ctx) => {
  // ── 人工审核**本批只覆盖周期结算类**(PO 2026-09-18 选「只覆盖周期结算类 + 玩家申请」)──
  // 理由不是产品偏好,是**发钱那段代码目前在三个执行器里各有一份**(充值路还是两份):
  // 本批只把周期结算那一条抽成共用实现(`promoGrantCore`)。给充值/投注类放行的形态是
  // 运营勾了「发放前人工审核」、界面显示得好好的、而事件执行器根本不读这个键 ——
  // **钱照发,审核形同虚设**,且零报错。在 schema 就拒掉,运营当场看得见。
  // 要放开:先统一那四份发钱代码,再把这条判定改了,两件事必须同批。
  if (spec.review && spec.trigger.kind !== 'sweep') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom, path: ['review'],
      message: '「发放前人工审核 / 申请制」目前只支持周期结算类活动(如救援金、亏损返现)—— 充值、投注、手动发放这三类的发放路径本批还没接审核,配上去审核不会生效',
    });
  }
  // ── 手动发放不许配报名(PRD §3.3)───────────────────────────────────────
  // 运营手动发放的活动**玩家在活动页上根本看不到**(`promoPlayer` 不列 invocation),
  // 也就没有任何可点的「参与」按钮 —— 配上它就是一条**永远发不出去**的活动,
  // 而表现是「运营点了发放、没报错、玩家一分没拿到」。在 schema 就拒掉,
  // 比等到发放时静默跳过强:前者运营当场看得见。
  if (spec.optIn && spec.trigger.kind === 'invocation') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom, path: ['optIn'],
      message: '手动发放的活动不能要求玩家报名 —— 玩家在活动页上看不到这类活动,没有可点「参与」的地方,配了就是一条永远发不出的活动',
    });
  }
  // ── 一条规则**只能有一个奖励动作**(2026-09-11,积木台 PRD D-8)───────────────
  // 收窄前 `actions` 是 `min(1)` 无上限,而**全部消费方都只读 `actions[0]`**
  // (promoExecutor / promoSweepExecutor / promoInvocationExecutor / promoRuleEval /
  //  promoDryRun / promoPlayer 逐个查过,一律写死下标 0)。唯一遍历整个数组的是
  // `specReadback` —— 也就是说,一份两个动作的配置:**回读说发两笔、引擎发一笔、零报错**。
  //
  // 模板层产不出这种形状,能造出它的只有「手写原始 JSON」与 AI 那两条路;积木台把
  // 原始 JSON 降成只读之后,新的配置里不可能再有。这道闸管的是**存量**与将来:
  // 与其让它继续静默少发,不如让它停下来并进 `invalidRules` 异常计数 —— 停发看得见,
  // 少发看不见。
  //
  // ⚠️ **上线前跑一次 `npx tsx scripts/check-multi-action-rules.ts`**(交接文档 §3 已登记):
  // 生产库里若真有这种行,它会被这道闸拦成 `spec-invalid` 而停发。要先看见,再决定怎么改。
  // 批 4 加「加成」积木时这里放宽到 2,同批让执行器真的遍历动作 —— **两件事必须同批**。
  if (spec.actions.length > 1) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom, path: ['actions'],
      message: `一条活动只能有一个奖励动作(这份配置有 ${spec.actions.length} 个)—— 引擎只会发第一个,多出来的会被静默丢掉`,
    });
  }
  // ── 经济不变量②(§3.4d②)—— **2026-09-19 已撤销,这里不再有判定** ──────────
  //
  // ⚠️ **这段留着是因为下面这句话曾经写在这里,而它现在是假的:**
  //     「留这段记录是为了让下一个想开它的人看见这次决定已经做过 —— 不要再拆一遍。」
  // **拆了。** PO 2026-09-19 拍板,PRD `docs/prd/2026-09-19-uncapped-cash-on-event.md`,
  // ADR-24 正文已加勘误。删掉整段的话,下一个人只会看到「这里什么都没有」,
  // 既不知道曾有过这道闸,也不知道它是被谁、凭什么撤的。
  //
  // **原判定**:`creditCash` + `trigger.kind === 'event'` 一律拒
  // (比 PRD 原文更紧 —— 原文只禁 `bet.settled` 等高频事件,这里连充值也不开)。
  // **原理由**:`creditCash` 是无打码现金、直入可提现余额,绑事件会开出
  // **充值 → 提现 → 再充值**这个循环;封顶只挡单笔金额,挡不住频次。
  // 2026-07-25 曾被提议改成「配了限领就允许」,当天被产品方否决并撤回。
  //
  // **撤销时知情的代价**(PRD §4,逐条写在那里,不在这里重抄):设备/IP 去重仍未做 ·
  // 提现侧默认零摩擦(≤$50 加密自动放行,更高的进人工)· 按身份限次对新账户几乎无效 ·
  // 监控面没有「这条活动的钱正在被反复领走」的信号 · `ladder` 的单笔上限仍是可选的 ·
  // **每注结算那一档比充值更危险**(触发权在玩家手里且零成本,送投注额 X% 免打码现金时
  // 只要 X > 庄家优势就是刷注稳赚),而本次一并放开、不分档设限。
  //
  // **没有跟着撤的**:经济不变量①(`percentOf` 必须 `capCents`)、③(打码基数)、
  // 引擎级风控硬闸(高风险玩家一律不发)—— 三样都还在,别顺手一起拆。
  // sweep/invocation 的规则不该带 event.* 条件(求值时根本没有事件)。
  if (spec.trigger.kind !== 'event' && spec.conditions.some((c) => c.field.startsWith('event.'))) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom, path: ['conditions'],
      message: '非事件触发的规则不得引用 event.* 条件(求值时没有事件,会静默判为不满足)',
    });
  }
  // ── **账户状态字段的归属**(批 1,PRD §3.3B)────────────────────────────────
  // 上面两条管的是 `event.*`;这两条管的是两个**与触发方式绑死**的 `player.*` 字段。
  // 症状与 #221 逐字同型:配得出来、求值永远取不到值 / 恒为真、活动静默不发或条件形同虚设。
  //
  // ① `hasWithdrawnInWindow` 的窗口 = **本次结算周期**(PRD §3.3B③,与人群窗口同一个)。
  //    只有 sweep 有「本期」这个量;事件触发与手动发放下它无从取值。
  if (spec.conditions.some((c) => c.field === 'player.hasWithdrawnInWindow') && spec.trigger.kind !== 'sweep') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom, path: ['conditions'],
      message: '「本期提过款」只能用在周期结算的活动上 —— 别的触发没有「本期」这个窗口,配上去会永远判不满足、活动静默不发',
    });
  }
  // ② `depositedEver` 在**充值到账**那一刻恒为真(这笔已经入账了,`depositIndexInTx`
  //    数的就是含本笔的名次)。所以「以前充过值 = 否」在充值触发下**永不命中**,
  //    而「= 是」是一句废话。想表达首充请用 `event.depositIndex = 1`。
  if (spec.conditions.some((c) => c.field === 'player.depositedEver')
      && spec.trigger.kind === 'event' && spec.trigger.event === 'deposit.credited') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom, path: ['conditions'],
      message: '「以前充过值」不能用在充值到账的活动上 —— 那一刻这笔充值已经入账,它恒为「是」;要表达首充请用「这是第几笔充值 = 1」',
    });
  }
  // ②′ 「距上次充值 / 登录天数」:有的触发下取到的是本次自己、有的根本取不到(X24 · D-754)。
  //    哪些不行、为什么,只在 `promoSinceLastSpec` 那一张表;积木面板问的是同一张。
  const sinceTrigger = spec.trigger.kind === 'event' ? spec.trigger.event : spec.trigger.kind;
  for (const field of SINCE_LAST_FIELDS) {
    if (!spec.conditions.some((c) => c.field === field)) continue;
    const why = sinceLastReject(field, sinceTrigger);
    if (why) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['conditions'], message: `「${CONDITION_FIELD_META[field].label}」${why}` });
  }
  // ── **限领「按谁算」的准入**(批 1,PRD §3.3D)──────────────────────────────
  const pu = spec.limits.perUser;
  // ③ `identitySignals` 只在 identity 档有意义。填了没人读就是假配置面,
  //    而它长得像「我已经选好按什么判了」。
  if (pu?.identitySignals && pu.scope !== 'identity') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom, path: ['limits', 'perUser', 'identitySignals'],
      message: '只有「按身份」限领才需要选认哪几条关联 —— 按账号算时这一项没有任何代码会读它',
    });
  }
  // ④ 同一条边不许写两遍:`['ipDevice','ipDevice']` 会让关联查询白跑一遍,
  //    而两份计数合起来还是同一批人。zod 的 array 不管重复,这里管。
  if (pu?.identitySignals && new Set(pu.identitySignals).size !== pu.identitySignals.length) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom, path: ['limits', 'perUser', 'identitySignals'],
      message: '同一条关联不要选两遍',
    });
  }
  // ⑤ **周期结算不许设每人限领 —— 整块都不许**(PO 2026-09-18 拍板,方案②)。
  //
  // 这是一个**既有假配置面**,不是本批新开的:`promoSweepExecutor` 里
  // 「perUser」这个词一次都没出现过,`dryRunSweep` 也不过这道闸 ——
  // 也就是运营在一条亏损返现上设「每人终身 1 次」,**没有任何代码读它**,
  // 而界面照样让他设、回读照样把它念出来。他得到的结论是「我设了限领」。
  // (它靠 `periodKey:userId` 天然一期一人一次,与「限领几次」不是同一件事。)
  //
  // **为什么是拒绝,而不是「真的去执行它」**:执行它会让一条设了
  // 「每人终身 1 次」的周返现在**第一期之后永久停发** —— 那是静默停发,
  // 本仓库最贵的一类形态(#219 / 预算 fail-closed 都是它)。而拒绝是当场可见的。
  // 拍板时实查过:库里两条周期结算规则**都没设**这一项,所以这条闸
  // **不会让任何在跑的活动变成 spec-invalid**。
  //
  // ⚠️ 真正的上界在周期结算上仍然配得出来:`limits.total` 与 `dailyCapCents`
  // **是**被读的(`capsFromLimits` → `assertCapsInTx`),所以这里只拒 `perUser` 这一块。
  if (pu && spec.trigger.kind === 'sweep') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom, path: ['limits', 'perUser'],
      message: '周期结算的活动不能设「每人限领」—— 它本来就是一期一人一次,而这一项在这条路径上'
        + '没有任何代码会读(设了等于没设)。要限总量请用「总人数 / 总笔数 / 每日发放上限」',
    });
  }
  // ── **事件字段归属**(地基批 1)────────────────────────────────────────────
  // 上一条挡的是「非事件触发引用 event.*」;这一条挡的是**引用了别的事件的字段**。
  // 症状完全一样且更隐蔽:一条投注规则写 `event.usdCents >= 1000`,求值取不到值 →
  // 判不满足 → 规则永不发放,skip 原因只是普通的 condition-unmet,不进异常计数。
  // 条件面与公式基数**两处都要查** —— 只查条件的话,`percentOf of=event.usdCents`
  // 配在投注规则上会按「充值额」取基数,而投注事件没有充值额,金额算成 0 → zero-amount。
  if (spec.trigger.kind === 'event') {
    const own = EVENT_FIELDS_BY_TRIGGER[spec.trigger.event];
    const ev = spec.trigger.event;
    for (const c of spec.conditions) {
      if (c.field.startsWith('event.') && !own.includes(c.field)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom, path: ['conditions'],
          message: `条件字段 ${c.field} 不属于触发事件 ${ev}(它提供的是 ${own.join(' / ')})—— 写错的规则会永远判不满足、静默不发`,
        });
      }
    }
    for (const a of spec.actions) {
      const basis = formulaBasisField(a.amount);
      if (basis && !own.includes(basis)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom, path: ['actions'],
          message: `金额公式的基数 ${basis} 不属于触发事件 ${ev}(它提供的是 ${own.join(' / ')})—— 取不到基数会把金额算成 0`,
        });
      }
    }
  }
  // ── **投注触发的两道经济硬闸**(地基批 1)──────────────────────────────────
  // 投注触发与充值触发有一处本质差别:**触发权在玩家手里且零成本**。充值要真金进来,
  // 投注可以反复制造。算一笔账:dice 庄家优势约 1%,配「中奖发投注额 5% 奖金」→
  // 每注期望奖金 ≈ 2.5% > 期望损耗 1%,**刷注稳赚**,cap 只挡单笔、挡不住频次。
  // 所以两样在充值侧是可选项的东西,在这里是必填:
  //   ① `perUser` 限领 —— 频次上界(现状「省略=不限次」对玩家可控的触发不可接受);
  //   ② `window.startsAt` —— 起点。它同时是**深回填的防线**:`backfillSubscriberFrom`
  //      会给存量事件补投递行,规则没有起点就意味着全部历史注单都在窗口内。
  //      (时间窗按 `ev.occurredAt` 求值已存在于 promoRuleEval,这里只是保证它有得判。)
  if (spec.trigger.kind === 'event' && spec.trigger.event === 'bet.settled') {
    if (!spec.limits.perUser) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom, path: ['limits', 'perUser'],
        message: '投注触发的规则必须设置每人限领次数 —— 玩家可以零成本反复下注制造触发,不限次就是可被刷穿的正期望活动',
      });
    }
    if (!spec.window.startsAt) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom, path: ['window', 'startsAt'],
        message: '投注触发的规则必须设置开始时间 —— 没有起点时,补漏深回填会把存量历史注单全判进活动窗口',
      });
    }
    // (③ 打码基数只能 BONUS —— **已收进下方那道统一闸** `wageringBasisMustBeBonus`。
    //  收口的理由见那个函数的勘误:手抄两段的写法在加 `round.settled` 时漏了一处。)
  }
  // ── 出款条件的准入(2026-09-11,积木台批 2)──────────────────────────────────
  if (spec.withdrawal) {
    const w = spec.withdrawal;
    // ① **三块都不放 = 不该写这一段**。空对象会在库里留下一段没有任何含义的配置,
    //    而运营在界面上看到「出款条件」四个字、以为自己配了什么。
    if (!w.review && !w.wagering && !w.timeLock && !w.depositFirst) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom, path: ['withdrawal'],
        message: '出款条件至少要有一项(人工稽核 / 打码倍数 / 时间锁 / 先充一笔)—— 一项都没有的话,这一段应该整个不写',
      });
    }
    // ② ′ **「先充一笔」配在充值触发上是一句废话**(数同类:与 `player.depositedEver`
    //    那条逐字同型)。充值到账触发的活动,拿到奖励的人这一刻**必然已经充过值**,
    //    这条义务建出来当场就满足 —— 玩家在「我的奖金」里看到一条永远绿着的条款,
    //    而运营以为自己加了一道闸。在 schema 就拒掉,运营当场看得见。
    if (w.depositFirst && triggerHasDepositContext(spec.trigger)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom, path: ['withdrawal', 'depositFirst'],
        message: '「提款前须先完成一笔充值」不能配在充值到账的活动上 —— 拿到这笔奖励的人本来就刚充过值,这条义务建出来当场就满足,等于没配',
      });
    }
    // ② **`DEPOSIT_PLUS_BONUS` 基数只有充值触发才算得出来**(数同类:#220 与投注触发那两次
    //    都是同一个形态 —— 没有充值上下文,基数取 0,于是「打 10 倍」变成「不用打」)。
    //    堵在这里让它**根本表达不出来**,而不是让执行器发放时兜底。
    // 判据单源 `triggerHasDepositContext`(批 4 收口)—— 原来这里手抄了一遍
    // 「kind === 'event' && event === 'deposit.credited'」,而同一句话在本文件里
    // 出现第四遍的那一次就漏了(见 `wageringBasisMustBeBonus` 的勘误)。
    if (w.wagering?.basis === 'DEPOSIT_PLUS_BONUS' && !triggerHasDepositContext(spec.trigger)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom, path: ['withdrawal', 'wagering', 'basis'],
        message: '只有充值触发的活动能按「充值 + 奖励」算出款打码 —— 别的触发没有充值上下文,基数会算成只有奖励那一半',
      });
    }
  }

  // ── 游戏挑战:带状态进度的准入与经济护栏(PRD 2026-08-03 §3.1a/§3.1g)────────
  if (spec.progress) {
    // ① **只有逐注事实能推进进度**。充值/定时/手动发放没有「这一注赢没赢」,
    //    配上去的形态是:保存通过、界面正常、进度永远停在 0/3 —— 又一个「点得到不生效」。
    if (spec.trigger.kind !== 'event' || spec.trigger.event !== 'bet.settled') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom, path: ['progress'],
        message: '带进度的活动只能由投注结算触发 —— 充值 / 定时 / 手动发放没有逐注事实,进度永远不会推进',
      });
    } else {
      // ② 参数边界与经济护栏。**判定复用纯层的 `checkProgressSpec`**,这里只负责
      //    「从 conditions 里读出它要的三个事实」。各写一遍的下场是向导放行的配置
      //    与手写 JSON 放行的配置不是同一套,而批 2 的 AI 走的正是后一条路。
      for (const it of checkProgressSpec({
        spec: spec.progress,
        hasMinBet: hasMinBetCondition(spec.conditions),
        // `event.win` 是机制的**输入**不是过滤器(§3.1a):用它过滤会把输的注挡在机制外,
        // 清零永不发生 → 连胜只涨不断,零报错的纯超发。
        usesOutcomeField: spec.conditions.some((c) => c.field === 'event.win'),
        games: gamesFromConditions(spec.conditions),
      })) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: it.path.split('.'), message: it.message });
      }
    }
  }
  // ── 经济不变量③:invocation 的锁定礼金不得按「充值额」算打码(审查 #220)───────
  // `wageringRequiredCents = 基数 × 倍数`,而 invocation **没有充值上下文** —— 执行器
  // 只能传 `depositCents = 0n`。于是 basis=DEPOSIT / DEPOSIT_PLUS_BONUS 时打码要求算出
  // **0**,礼金首笔任意投注即全额转可提现:一份写着「3 倍打码锁定礼金」、四眼照常批过的
  // spec,发出去的实际是**无打码现金**。审批人看不出问题,账目也全对 —— 典型的静默击穿。
  //
  // 堵在 zod 而不是执行器兜底,是为了让这种 spec **根本表达不出来**:执行器兜底只能
  // 在发放那一刻拒绝(运营已经审批完、以为活动能用了),而且下一个执行器还得记得再兜一次。
  // 旧 `grantManualBonus` 恒用 bonus 基数 × max(1,倍数),结构上不可能为 0 —— 这个敞口
  // 是 DSL 把 wageringBasis 暴露给 invocation 才开出来的,属新增,不是继承。
  //
  // **为什么只挡 invocation、不挡 sweep**(2026-07-28 自审:一度想扩到「非 event」,是错的):
  // sweep 的基数是人群真实值(净亏损),执行器传 `cand.basisCents`(非 0),且 `amount<=0 →
  // continue`,所以 sweep+DEPOSIT 算出的是 `净亏损 × 倍数`(真实打码要求),不是 0、不是击穿。
  // invocation 的金额是**定额**、基数恒 0 才有「真金 + 0 打码」的洞。二者结构不同,不可一概而论。
  // (充值奖励向导只把三档基准暴露给 event 模板,sweep/manual 模板恒 BONUS —— 运营侧另有一道。)
  //
  // ⚠️ **一道闸盖住全部无充值上下文的触发**(批 4 收口,2026-09-19)。判据单源
  // `wageringBasisMustBeBonus` —— 此前是「投注一段 + 手动发放一段」两份手抄,
  // 而 `round.settled` 进来时漏了第三段(见那个函数的勘误)。
  if (wageringBasisMustBeBonus(spec.trigger)) {
    const t = spec.trigger;
    const what = t.kind !== 'event' ? '手动发放'
      : t.event === 'bet.settled' ? '每注结算'
        : t.event === 'round.settled' ? '每局结算' : '账户类';
    for (const a of spec.actions) {
      if (a.type === 'grantLockedBonus' && a.params.wageringBasis !== 'BONUS') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom, path: ['actions'],
          message: `${what}触发的锁定礼金只能按 BONUS 基数计算打码 —— 没有充值上下文,${a.params.wageringBasis} 基数会算出 0 打码(等于直接发无打码现金)`,
        });
      }
    }
  }
  // ── 账户类触发必须设开始时间(批 4)────────────────────────────────────────
  // 与投注触发那一条逐字同理:`backfillSubscriberFrom` 会给**存量事件**补投递行,
  // 规则没有起点就意味着「全站历史上每一个注册过的人 / 绑过地址的人」都落在活动窗口里。
  // 注册与绑定的锚是终身键,一人只会多发一笔 —— 但那也是一整批人凭空各拿一笔钱。
  if (spec.trigger.kind === 'event'
      && (ACCOUNT_TRIGGER_EVENTS as readonly string[]).includes(spec.trigger.event)
      && !spec.window.startsAt) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom, path: ['window', 'startsAt'],
      message: '注册 / 登录 / 绑定类活动必须设置开始时间 —— 没有起点时,补漏深回填会把存量历史事件全判进活动窗口(等于给全站老玩家各补发一笔)',
    });
  }
});

export type RuleSpec = z.infer<typeof RuleSpecSchema>;

/** 时间窗是否已过。
 *
 *  **这是「已结束」的第二个来源,也是更常见的那个**:没有任何进程会把过期的规则自动
 *  改成 ENDED,所以时间到了之后它的 `status` 往往还是 ACTIVE。只按状态筛会让"上周就
 *  该下架的活动"继续挂在玩家页上 —— 而它此刻连钱都不发了(执行器按 window 判,不按
 *  status)。**展示面与发放面必须同一个判据。**
 *
 *  第一个来源(运营显式点「结束」)由查询的 `status: 'ACTIVE'` 负责,不在这里重复判 ——
 *  写成两处都判会让两边都拆得掉却仍然绿,那种"守卫"只是注释(见 change-discipline ②′)。
 *
 *  ⚠️ 2026-12-21(X14)从 `promoPlayer.ts` 原样搬到这里,行为一字未改:玩家页下线卡片
 *  (`listPlayerPromotions`)与报名接口拒绝报名(`promoOptIn.enrollSelfRefusal`)共用这一份 ——
 *  两边各写一句的形态是页面说结束了、接口说还开着。不留在 `promoPlayer.ts` 是因为
 *  `promoOptIn` → `promoPlayer` → `promoOptIn` 成环,实测让 deposits 一族模块初始化失败。 */
export function windowEnded(spec: RuleSpec, now: Date): boolean {
  const endsAt = spec.window.endsAt ? new Date(spec.window.endsAt) : null;
  return endsAt != null && endsAt < now;
}

/** 时间窗是否还没开始 —— `windowEnded` 的另一半(`startsAt > at` 即未开始,起点那一毫秒算已开始)。
 *
 *  2026-12-21(X17b · PRD `2026-12-21-promo-application-window.md` §3.1,PO Q1(b) = 加):
 *  「这一期在不在活动时间内」= `!windowEnded(spec, T) && !windowNotStarted(spec, T)`,
 *  T = 那一期的终点。定时结算(`promoSweepExecutor`)与申请这条路的四个入口共用这一对,
 *  入口里不许再写 `startsAt` / `endsAt` 字面比较(`test/promoApplicationWindow.test.ts` 源码守卫)。 */
export function windowNotStarted(spec: RuleSpec, at: Date): boolean {
  const startsAt = spec.window.startsAt ? new Date(spec.window.startsAt) : null;
  return startsAt != null && startsAt > at;
}

// ── 预算引用解析:两个引擎的**唯一**入口(2c C1 / plan §12 P0-2)────────────
/** spec 声明的预算档 → 可交给 rewardBudget 的具体 BudgetRef。
 *
 *  为什么必须收口成一个函数:此前 promoShadow / promoSweep 各自拼读取逻辑,
 *  都只认 `kind:'campaign'` —— `kind:'rule'` 就是这么漏成静默无限额的。
 *  单入口之后「spec 声明的档必然被读到」由结构保证:这里是 exhaustive switch,
 *  DSL 加新档而这里没接住,typecheck 就红(never 收窄),而不是运行时静默放行。
 *
 *  纯映射、无 IO —— `ruleId` 在写 spec 时还不存在(A6:id 由创建时生成),
 *  故 spec 里只声明「用自己的」,id 由调用方从规则行带入。
 *  返回类型与 rewards.ts 的 BudgetRef 结构兼容(campaign/rule 两档的子集);
 *  这里不 import 它 —— 本文件是纯层,连 type-only 依赖也不建(防未来改成值依赖)。 */
export function budgetRefFor(spec: RuleSpec, rule: { id: string }):
  | { kind: 'campaign'; campaignId: string; mode: 'strict' | 'soft' }
  | { kind: 'rule'; ruleId: string; mode: 'strict' | 'soft' } {
  const b = spec.budgetRef;
  switch (b.kind) {
    case 'campaign': return { kind: 'campaign', campaignId: b.campaignId, mode: b.mode };
    case 'rule': return { kind: 'rule', ruleId: rule.id, mode: b.mode };
    default: { const _exhaustive: never = b; throw new Error(`未接住的预算档:${JSON.stringify(_exhaustive)}`); }
  }
}

// ── 解析:失败必须可见 ──────────────────────────────────────────────────────
export type ParseResult =
  | { ok: true; spec: RuleSpec; contentHash: string }
  | { ok: false; issues: string[] };

/**
 * 解析并校验 spec。**失败返回结构化 issues,调用方不得静默丢弃**(评审 P1-5)。
 *
 * zod schema 会随阶段演进,存量规则可能解析失败。若实现成 `try/catch` 跳过,
 * 症状是「活动无声停发」—— 运营看不到任何错误,玩家只是拿不到钱。
 * 正确处置:该规则不参与匹配 **且** 计数进 job summary → SystemState → 服务状况页,
 * 与 `emit-backfill` 的 `total > 0` 走同一套可见性。
 */
export function parseRuleSpec(raw: unknown): ParseResult {
  const r = RuleSpecSchema.safeParse(raw);
  if (!r.success) {
    return { ok: false, issues: r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`) };
  }
  return { ok: true, spec: r.data, contentHash: contentHashOf(r.data) };
}

// ── 版本:由内容哈希驱动,不接受手填 ────────────────────────────────────────
/** 规范化 JSON(键排序)后取 sha256。同一份语义的 spec 必须得到同一个哈希。
 *  实现在 `stableJson.ts`(2026-08-02 抽出共用,原文未改)—— 审批闸给 payload 取指纹
 *  用的是同一份,两份稳定序列化会静默漂移。 */
export const contentHashOf = stableHash;

/**
 * 下一个版本号。**version 由 contentHash 变化驱动,API 绝不接受手填**(评审 P1-4)。
 *
 * 手填的后果很具体:改了规则却忘了 bump → 幂等键不变 → 重放同一事件被**旧键**判「已发」
 * → 改版后的第一批用户**静默拿不到新奖金**。这正是「幂等键含 version」想防的事,
 * 一个手填字段就能把它原样放回来。
 */
export function nextVersion(current: { version: number; contentHash: string }, newHash: string): number {
  return newHash === current.contentHash ? current.version : current.version + 1;
}

// ── 求值:委托给纯函数基线,等价是**结构性**的 ────────────────────────────
/**
 * 按公式算发放金额。
 *
 * **实现上刻意"翻译后委托"给 `promoFormulas.depositBonusCents`,而不是另写一遍。**
 * PRD §3.6 第 1 层原本设想「同一组 fixture 同时喂旧函数与 DSL 求值器断言相等」——
 * 但两份实现的等价只能靠测试**统计**地保证,漏一个 fixture 就漏一个分叉。委托之后
 * 等价是**结构性**的:DSL 表达不出旧函数表达不了的东西,而 fixture 测试转而守护
 * 「翻译」这一步(见 test/promoRules.test.ts)。这与 PRD 自己对 `wageringBasis`
 * 采取的保守做法(三枚举原样搬,不引入表达式求值)是同一个取向。
 */
/** @param ctx.basisCents 公式的**基数**。它是什么由 `formulaBasisField(f)` 决定
 *   (充值额 / 投注额 / sweep 的净亏基数);调用方必须按那个字段取值,不能想当然。
 *   **原名 `depositCents` 是遗留**:四个调用点里只有一个真的是充值额,另外三个
 *   (sweep 的净亏、invocation 的 0、玩家侧预估)早就在喂别的量。 */
export function amountFor(f: Formula, ctx: { basisCents: bigint; depositIndex: number }): bigint {
  if (f.kind === 'fixed') return BigInt(f.amountCents);
  const terms = toTerms(f);
  return depositBonusCents(terms, ctx.basisCents, ctx.depositIndex);
}

function toTerms(f: Exclude<Formula, { kind: 'fixed' }>): DepositBonusTerms {
  switch (f.kind) {
    case 'percentOf':
      return { depositScope: 'EVERY', rewardMode: 'PERCENT', matchPercent: f.percent, maxBonusCents: BigInt(f.capCents) };
    case 'tiered':
      return { depositScope: 'EVERY', rewardMode: 'TIERED', tiers: f.tiers, maxBonusCents: null };
    case 'ladder':
      // FIRST_N 的档位按笔序取;超出 ladder 长度 → 0(等同于"不再发"),与旧行为一致。
      return { depositScope: 'FIRST_N', rewardMode: 'PERCENT', ladder: f.percents, maxBonusCents: f.capCents ? BigInt(f.capCents) : null };
  }
}

/** 打码要求。同样直接委托基线,三枚举原样搬(§3.4b 的保守做法)。 */
export function wageringFor(
  params: { wageringMultiplier: number; wageringBasis: 'BONUS' | 'DEPOSIT' | 'DEPOSIT_PLUS_BONUS' },
  bonusCents: bigint, depositCents: bigint,
): bigint {
  return wageringRequiredCents(params, bonusCents, depositCents);
}

// ── 引擎级硬闸(§3.4d⑥ / §6 🔴)────────────────────────────────────────────
/**
 * `riskBand='high'` 一律不发。**这是引擎级硬编码,运营与 AI 均不可关闭** ——
 * 按风险画像定向发营销在多数辖区是高压线(向问题赌徒定向促销)。
 *
 * 它刻意**不是** DSL 里的一个默认条件:默认值是可以被改掉的,红线不行。
 * 与此配套,`CONDITION_FIELDS` 也不含 riskBand —— 规则连"读"它的能力都没有。
 */
export const RISK_BAND_BLOCKED = 'high';
export function riskBandBlocks(band: string | null | undefined): boolean {
  return band === RISK_BAND_BLOCKED;
}
