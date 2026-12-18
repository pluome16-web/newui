// L3 规则的**纯选择器**(阶段 2a A7)。无 IO、无 Prisma —— 与 promoSelection.ts 同形状:
// 输入候选 + 上下文,输出**有序 viable 列表** + 带原因的 skipped。
//
// ── 它在 2a 的身份:等价验证的"另一半" ───────────────────────────────────────
// 2a 没有执行器(规则进不了 ACTIVE)。但 §3.6 第 2 层「顺序层」要求证明:同一笔充值,
// L3 的规则选择与旧 applyDepositBonus 的活动选择**选中同一条、算出同样的钱**。
// 旧侧的可比对象是 promoSelection.selectDepositCampaigns(A1);本文件就是新侧的。
// e2e-promo-equivalence.ts 拿真实迁移产物在 fixture 矩阵上逐点比对两者。
// 2c 的执行器将复用本函数做匹配 —— 到那时这里的每条语义都已经被等价测试钉死过。
//
// ── 三条与 promoSelection 刻意同构的语义 ────────────────────────────────────
// ① **预算耗尽是 continue 不是终止**(评审 P0-1):真实语义是「第一条发得出来的」,
//    高优先级预算跑满不得吞掉低优先级 —— 否则预算边界日玩家什么都拿不到,且静默。
// ② 返回列表而非单个 winner:执行侧事务内复检撞上并发发放时要能落到下一条。
// ③ skipped 带原因:「为什么一条都没发」必须可断言、可观测。
//
// ── 一条与旧侧刻意**不同**的语义(勘误 B.8)────────────────────────────────
// 事件版本低于规则 minEventVersion → **跳过而非求值**,且原因单列。v1 的 deposit.credited
// 没有 depositIndex,对它求值 `depositIndex==1` 得 undefined → 静默不发(P0-3 的形态)。
// M1 期这是安全的有意分叉:v1 事件仍由旧直调路径处理,DSL 侧跳过只是拒绝在坏输入上装懂。

import type { LimitPeriod } from './promoLimitPeriods';
import { inSchedule } from './promoDailyWindow';
import { DEFAULT_TZ_OFFSET_MIN } from './reportWindow';
import { parseRuleSpec, amountFor, wageringFor, formulaBasisField, type RuleSpec } from './promoRules';
import { basisCentsFor, depositIndexOf, type PromoEventInput } from './promoEventInput';
import { usesIdentityScope, identitySignalsOf, type IdentitySignal, type LimitScope } from './promoLimitScope';

export interface RuleEvalCtx {
  /** 事件的 version(deposit.credited 现为 2;老事件 1)。 */
  eventVersion: number;
  /** **可缺省**:sweep / invocation 真的没有事件。此前它们喂一个 `{usdCents:0n}` 假事件,
   *  读起来像"有一个金额为 0 的充值",而真相是"这里没有事件" —— 现在由类型说出来,
   *  `event.*` 条件在缺省时一律取不到值(zod 也不许它们引用,两道)。 */
  event?: PromoEventInput;
  /** 权威业务时间(P7):窗口判定基准,补漏的旧事件按当时算。 */
  asOf: Date;
  /** 租户时区偏移(分钟)。**每日时段与星期按它算**(批 3,ADR-42)——
   *  按服务器时区算的形态是「只在周六发」的活动在周五深夜误发、周六深夜漏发。
   *  缺省时按平台默认,与别处同一个常量。 */
  tzOffsetMin?: number;
  /**
   * 这一注/这一局的游戏**落在哪个分类、哪个场馆**(批 3)。
   *
   * **载荷里没有这两样,要查目录解析**,所以由调用方喂进来 —— 而且只在
   * 真有规则用到时才去解析(`gameScopeNeeded`),投注是本项目最热的链路。
   * 解析口径复用返水/打码那一份(`venues.venueOfGame`),这里不写任何归属判定。
   *
   * **`null` 与不传是两件事**:不传 = 没人要这两个字段(压根没解析);
   * `null` = 解析过了、归不上(未归属)。两者在求值上都判不满足,
   * 但分开写是为了让「忘了接线」与「真的归不上」在排查时不长成同一个样子。
   */
  gameScope?: { categoryKey: string | null; venueKey: string | null };
  /**
   * **账户当前状态**的取值面(批 1,PRD §3.3B)。
   *
   * 与 `player` 分开是有意的,理由与 `gameScope` 同一条:这四个字段**取值代价高**
   * (各自一次查询),所以只在真有规则用到时才解析(`promoRules.needsAccountState`);
   * 混进 `player` 之后,「忘了接线」与「这个玩家没有这个值」在求值上长得一模一样,
   * 而前者是缺陷、后者是正常业务。
   *
   * 每个键都可缺 —— 缺了就是**取不到值 = 判不满足**(fail-closed,PRD §3.3B②):
   * 宁可少发,绝不在缺数据上猜。
   *
   * ⚠️ `hasWithdrawnInWindow` **只有周期结算填得出来**(窗口 = 本期,与人群窗口同一个);
   * 别的触发下 zod 已经禁止引用它,所以这里恒为 undefined 不是遗漏。
   */
  accountState?: Partial<{
    balanceCents: bigint;
    hasWithdrawnInWindow: boolean;
    hasOpenWagering: boolean;
    depositedEver: boolean;
    /** 回归存送(2026-09-20)。**取不到就是 undefined,条件判不满足** ——
     *  从没充过值的玩家不是「回归」,是新人。 */
    daysSinceLastDeposit: number;
    daysSinceLastLogin: number;
  }>;
  /** player.* 条件的取值面。2a 的迁移产物不产 player 条件,留作 2c 的执行入口。 */
  player?: Partial<{ vipLevel: number; country: string; status: string; daysSinceRegister: number; checkinStreak: number; tags: string[]; valueBand: string; lifecycle: string; churnScore: number | null }>;
}

export interface PromoRuleCandidate {
  id: string;
  priority: number;
  minEventVersion: number;
  spec: unknown;
  /** 预算快照。迁移产物 budgetRef=campaign → 这里喂 Campaign.budgetCents/grantedCents。 */
  budget: { budgetCents: bigint | null; grantedCents: bigint };
  /** 该玩家在本规则(经 sourceCampaignId 映射到旧活动)下已有的发放笔数。 */
  priorGrantCount: number;
}

export type RuleSkipReason =
  | 'spec-invalid' // parse 失败。调用方必须计数告警(评审 P1-5),这里只标原因
  | 'below-min-event-version' // 勘误 B.8:跳过而非求值
  | 'not-started' | 'ended'
  // 批 3:落在活动的起止之内,但不在**每天的时段 / 每周的星期**里。
  // **与 not-started/ended 分开** —— 「还没开始」是等就有,「不在时段里」是今晚还会再来一次,
  // 运营看到的处置动作完全不同,合并成一个原因会让排查走错方向。
  | 'out-of-schedule'
  | 'condition-unmet'
  | 'per-user-limit'
  // 批 1:**按身份**被拦下,与按账号分开计(PRD 四格「失败信号」:逐类分开计数,不合并)。
  // 合成一个的形态是客服拿着「已达上限」去回答玩家,而玩家自己这个号一次都没领过 ——
  // 真实原因是他另一个号领过,运营在汇总里看不出这两件事的区别。
  | 'per-user-limit-identity'
  | 'zero-amount'
  | 'budget-exhausted'; // ⚠️ continue,不是终止(P0-1)

export interface RulePick {
  ruleId: string;
  /** 动作类型。**打码要求只对 grantLockedBonus 有意义** —— creditCash 是无打码现金,
   *  给它算一个打码数是凭空造出来的假数据,下游对账会当真。 */
  // 批 4b 起有第三档 `grantRateBoost`(费率加成额度):它不动钱,打码恒 0。
  actionType: 'grantLockedBonus' | 'creditCash' | 'grantRateBoost';
  amountCents: bigint;
  /** 仅 grantLockedBonus 有值;creditCash 恒为 0n(语义 = 不需要打码)。 */
  wageringRequiredCents: bigint;
  /**
   * 本规则声明的每人限领上限(无声明则 null)。**执行器要靠它决定是否取 per-user 锁并做
   * 锁内复检**(审查 #223):这里的判定用的是事务外读到的 `priorGrantCount` 快照,
   * 两笔并发充值会各自读到同一个旧值、双双判为可发。选择器只能给出"按快照算是可发的",
   * 真正的上限必须在发放事务里、在锁内再判一次 —— 把这个字段带出去就是为了让下游知道
   * "这条规则有限额,需要那把锁"。
   */
  /** **能不能与其他活动叠加**(2026-09-20)。带出来是因为执行器有**两处**要读它:
   *  循环出口(发出一笔之后还继不继续试下一条)与事务内那道「本单已有谁发过」的探针。
   *  两处都在执行器里,而 spec 在那边要重新窄化才拿得到 —— 带出来省掉第二次窄化,
   *  也让「这条规则可不可叠」成为选择器输出的一部分(可断言、可观测)。 */
  stackable: boolean;
  perUserMax: number | null;
  /** 限领**周期**(2026-07-28)。锁内复检的计数窗口按它算(day/week 只数本周期内的发放,
   *  lifetime/null 数终身)。与 perUserMax 成对带出 —— 只带 max 会让锁内退回终身计数、
   *  周期切换瞬间的并发能超发(见 promoExecutor 锁内复检)。 */
  // 批 3 起是 `LimitPeriod`(含 month)。**引事实源,不再手抄 union** ——
  // 手抄的三份当天就漏了两份,typecheck 当场拦下。
  perUserPeriod: LimitPeriod | null;
  /** 限领**按谁算**(批 1)。省略档为 `'account'`。
   *
   *  执行器锁内复检要靠它决定两件事:**锁几把**(identity 档要把关联账号的键逐个锁上,
   *  否则两个关联账号并发充值各拿各的锁、双双通过)与**数谁的笔数**。
   *  不带出去的形态是选择器按身份判过、锁内又退回按账号数 —— 而那正是防超发的承重点。 */
  perUserScope: LimitScope;
  /** identity 档认哪几条关联边(口径单源 `identitySignalsOf`,省略档已展开成默认值)。
   *  拒绝话术要说得出「命中了哪一项」,所以它要跟着结果走。 */
  perUserSignals: readonly IdentitySignal[];
}

export interface RuleEvalResult {
  viable: RulePick[];
  skipped: Array<{ ruleId: string; reason: RuleSkipReason }>;
}

/** 条件求值。取不到值(字段缺失)按**不满足**处理 —— 宁可少发,绝不在缺数据上猜。 */
function conditionMet(spec: RuleSpec['conditions'][number], ctx: RuleEvalCtx): boolean {
  const v = fieldValue(spec.field, ctx);
  if (v === undefined) return false;
  const want = spec.value;
  switch (spec.op) {
    case 'eq': return looseEq(v, want);
    case 'ne': return !looseEq(v, want);
    case 'gte': return num(v) !== null && typeof want === 'number' && num(v)! >= want;
    case 'lte': return num(v) !== null && typeof want === 'number' && num(v)! <= want;
    case 'in': return Array.isArray(want) && want.some((w) => looseEq(v, w));
  }
}

function fieldValue(field: string, ctx: RuleEvalCtx): unknown {
  const ev = ctx.event;
  switch (field) {
    // event.* 一律**按事件型取值**:字段不属于本事件 → undefined → 条件判不满足。
    // 配得出这种组合的唯一路径是绕过服务层写 spec(zod 的归属校验已挡住正常路径)。
    case 'event.usdCents': return ev?.kind === 'deposit' ? ev.usdCents : undefined;
    case 'event.depositIndex': return ev?.kind === 'deposit' ? ev.depositIndex : undefined;
    // 当天第几笔(批 1)。**存量事件没有这个键** → undefined → 判不满足;
    // 也就是「每日首存加赠」对补漏回来的老充值不发,方向是收紧(与 `currency` 同一条)。
    case 'event.depositIndexToday': return ev?.kind === 'deposit' ? ev.depositIndexToday : undefined;
    case 'event.method': return ev?.kind === 'deposit' ? ev.method : undefined;
    // ⚠️ 法币充值的 `network` 是 **null**。这里原样返回 null 而不是 undefined 没有区别:
    // 两者在比较时都判不满足 —— 也就是配了链的活动对法币充值不发,方向是收紧。
    case 'event.network': return ev?.kind === 'deposit' ? (ev.network ?? undefined) : undefined;
    // 充值币种(批 3)。**存量事件没有这个键** → undefined → 判不满足;
    // 也就是配了币种的活动对补漏回来的老充值不发,方向是收紧(D-17)。
    case 'event.currency': return ev?.kind === 'deposit' ? ev.currency : undefined;
    case 'event.betUsdCents': return ev?.kind === 'bet' ? ev.betUsdCents : undefined;
    case 'event.win': return ev?.kind === 'bet' ? ev.win : undefined;
    case 'event.game': return ev?.kind === 'bet' ? ev.game : undefined;
    case 'event.multiplier': return ev?.kind === 'bet' ? ev.multiplier : undefined;
    case 'event.provider': return ev?.kind === 'bet' ? ev.provider : undefined;
    // 分类 / 场馆(批 3)。**`null`(归不上)要转成 undefined** —— 让它与「没解析」
    // 走同一条「取不到值 = 判不满足」的路,而不是拿 null 去和运营配的那个 key 比。
    // ── 账户类三型的事件字段(批 4)。**各只属一个事件**,写错的组合由 zod 拒 ──
    // 判的是 `ev.event`(哪一件事)而不只是 `ev.kind` —— 只判 kind 的形态是
    // 「绑定送」活动配了「经推广注册 = 是」也判得动,而那个字段在绑定事件里根本没有。
    case 'event.referred': return ev?.kind === 'account' && ev.event === 'user.registered' ? ev.referred : undefined;
    case 'event.twoFactor': return ev?.kind === 'account' && ev.event === 'user.login' ? ev.twoFactor : undefined;
    case 'event.addressFamily': return ev?.kind === 'account' && ev.event === 'wallet.bound' ? ev.addressFamily : undefined;
    case 'event.category': return ev?.kind === 'bet' ? (ctx.gameScope?.categoryKey ?? undefined) : undefined;
    case 'event.venue': return ev?.kind === 'bet' ? (ctx.gameScope?.venueKey ?? undefined) : undefined;
    case 'player.vipLevel': return ctx.player?.vipLevel;
    case 'player.country': return ctx.player?.country;
    case 'player.status': return ctx.player?.status;
    case 'player.daysSinceRegister': return ctx.player?.daysSinceRegister;
    case 'player.checkinStreak': return ctx.player?.checkinStreak;
    case 'player.tags': return ctx.player?.tags;
    case 'player.valueBand': return ctx.player?.valueBand;
    case 'player.lifecycle': return ctx.player?.lifecycle;
    // 流失分。**null(特征不足)返回 undefined 而不是 0** —— 返回 0 会让
    // 「churnScore < 50」这类条件把所有没数据的人一网打尽(把「不知道」当成「很安全」),
    // 而 undefined 在求值层是「条件不满足」,也就是不被定向。与价值档「—」不在值集同一口径。
    case 'player.churnScore': return ctx.player?.churnScore ?? undefined;
    // ── 账户当前状态(批 1)。**取值面是 `accountState` 不是 `player`** ——
    // 没解析 → 整个对象 undefined → 四个字段一起判不满足(fail-closed)。
    // 与 `gameScope` 同一条:只在真有规则用到时才去查(`needsAccountState`)。
    case 'player.balanceCents': return ctx.accountState?.balanceCents;
    case 'player.hasWithdrawnInWindow': return ctx.accountState?.hasWithdrawnInWindow;
    case 'player.hasOpenWagering': return ctx.accountState?.hasOpenWagering;
    case 'player.depositedEver': return ctx.accountState?.depositedEver;
    // **取不到值时返回 undefined,不要兜底成 0 或一个大数**:
    // 兜成 0 的话「距上次充值 ≥ 15 天」对新人恒不满足(还行);
    // 兜成大数的话它对新人**恒满足** —— 回归存送会把全站没充过值的人一起圈进来,
    // 而运营在配置面上看不出任何异常。fail-closed 是这里唯一安全的方向。
    case 'player.daysSinceLastDeposit': return ctx.accountState?.daysSinceLastDeposit;
    case 'player.daysSinceLastLogin': return ctx.accountState?.daysSinceLastLogin;
    // 加白名单字段必须同步加这里 —— test/profileTargeting.test.ts 钉住"每个白名单字段
    // 都取得到值";漏接的形态是「条件永不命中、规则静默停发」,没有任何报错(#221 同型)。
    default: return undefined;
  }
}

/** bigint 与 number 的跨型比较(金额条件的 value 在 JSON 里是 number)。 */
function num(v: unknown): number | null {
  if (typeof v === 'number') return v;
  if (typeof v === 'bigint') return Number(v);
  return null;
}
function looseEq(a: unknown, b: unknown): boolean {
  if (typeof a === 'bigint' && typeof b === 'number') return a === BigInt(b);
  if (Array.isArray(a)) return a.some((x) => looseEq(x, b)); // tags 含即命中
  return a === b;
}

/**
 * 求值一条规则的全部 `conditions`(审查 #221)。
 *
 * 导出是因为 **SWEEP / INVOCATION 两个执行器不走 `selectPromoRules`**(它们没有事件、
 * 没有优先级竞争),此前就因此**根本不求值 conditions** —— 一条「只给 VIP≥3 返现」的规则
 * 会给全体净亏人群发钱,照着被四眼审批过的 spec 超发。让它们复用**这一段**判定,而不是
 * 各自再写一份:两份实现必然漂移,而漂移的方向没人看得见。
 *
 * 空数组 = 无条件命中(「全体充值送」这类促销的正常表达)。
 */
export function conditionsMet(conditions: RuleSpec['conditions'], ctx: RuleEvalCtx): boolean {
  return conditions.every((c) => conditionMet(c, ctx));
}

export function selectPromoRules(
  candidates: PromoRuleCandidate[],
  // 事件触发的选择器 —— `event` 在这里是**必填**(与 RuleEvalCtx 的可缺省相对)。
  ctx: RuleEvalCtx & { event: PromoEventInput },
): RuleEvalResult {
  const viable: RulePick[] = [];
  const skipped: RuleEvalResult['skipped'] = [];
  const skip = (id: string, reason: RuleSkipReason) => { skipped.push({ ruleId: id, reason }); };

  // 不信任输入顺序:priority 降序 = 遍历序(迁移按旧 createdAt desc 的 rank 回填);
  // 同 priority 用 id 决定序,保证结果确定(迁移产物不会同 priority,这是防御)。
  const ordered = [...candidates].sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));

  for (const c of ordered) {
    // B.8 的门放在**一切求值之前**:坏输入不进任何判定。
    if (ctx.eventVersion < c.minEventVersion) { skip(c.id, 'below-min-event-version'); continue; }

    const parsed = parseRuleSpec(c.spec);
    if (!parsed.ok) { skip(c.id, 'spec-invalid'); continue; }
    const spec = parsed.spec;

    const startsAt = spec.window.startsAt ? new Date(spec.window.startsAt) : null;
    const endsAt = spec.window.endsAt ? new Date(spec.window.endsAt) : null;
    if (startsAt && startsAt > ctx.asOf) { skip(c.id, 'not-started'); continue; }
    if (endsAt && endsAt < ctx.asOf) { skip(c.id, 'ended'); continue; }
    // 每日时段 / 星期(批 3)。判定单源 `promoDailyWindow` —— 这里一条口径都不写。
    if (!inSchedule(ctx.asOf, ctx.tzOffsetMin ?? DEFAULT_TZ_OFFSET_MIN, spec.window)) {
      skip(c.id, 'out-of-schedule'); continue;
    }

    if (!spec.conditions.every((cond) => conditionMet(cond, ctx))) { skip(c.id, 'condition-unmet'); continue; }

    // 限领。**`priorGrantCount` 的口径由调用方决定** —— identity 档时它已经是
    // 「这个人名下全部关联账号加起来领过几次」(`priorGrantCounts` 按 userIds 数)。
    // 这里只负责把**拦下的原因**分开说:客服要能回答「你这个号没领过,为什么领不到」。
    if (spec.limits.perUser && c.priorGrantCount >= spec.limits.perUser.max) {
      skip(c.id, usesIdentityScope(spec.limits.perUser) ? 'per-user-limit-identity' : 'per-user-limit');
      continue;
    }

    const action = spec.actions[0];
    // **基数按公式自己声明的字段取**(不是"金额字段恒为充值额")。两个消费方共用
    // `formulaBasisField`,所以「zod 放行的组合」与「求值实际读的字段」不可能分叉。
    const amountCents = amountFor(action.amount, {
      basisCents: basisCentsFor(ctx.event, formulaBasisField(action.amount)),
      depositIndex: depositIndexOf(ctx.event),
    });
    if (amountCents <= 0n) { skip(c.id, 'zero-amount'); continue; }

    // ⚠️ continue,**不是 break/终止**(P0-1)。见文件头。
    if (c.budget.budgetCents != null && c.budget.grantedCents + amountCents > c.budget.budgetCents) {
      skip(c.id, 'budget-exhausted'); continue;
    }

    viable.push({
      ruleId: c.id,
      actionType: action.type,
      amountCents,
      // creditCash 无打码 → 0n(不是"忘了算",是语义如此);grantLockedBonus 走基线公式。
      // 打码基数:充值事件传充值额(DEPOSIT / DEPOSIT_PLUS_BONUS 档要用);
      // **投注事件传 0n** —— 它没有充值上下文,而 zod 已强制投注规则只能用 BONUS 基数
      // (数同类 #220),所以这个 0 永远不会被乘进去。两道都要有:zod 挡住配置面,
      // 这里挡住"绕过服务层写进来的 spec"。
      wageringRequiredCents: action.type === 'grantLockedBonus'
        ? wageringFor(action.params, amountCents, ctx.event.kind === 'deposit' ? ctx.event.usdCents : 0n)
        : 0n,
      // 带给执行器做锁内复检(#223)。这里判过一次不够 —— 见 RulePick.perUserMax 的说明。
      // **省略 = false**(不可叠),与本键存在之前逐字等价 —— 安全侧默认。
      stackable: spec.limits.stackable === true,
      perUserMax: spec.limits.perUser?.max ?? null,
      perUserPeriod: spec.limits.perUser?.period ?? null,
      // 省略档展开成 `'account'` / 默认那条边 —— **在这里展开一次,下游不再各自兜底**
      // (各自 `?? 'account'` 的形态是某一处漏了,而漏掉的那一处按账号算,零报错)。
      perUserScope: spec.limits.perUser?.scope ?? 'account',
      perUserSignals: identitySignalsOf(spec.limits.perUser),
    });
  }

  return { viable, skipped };
}
