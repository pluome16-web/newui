import { inSchedule } from './promoDailyWindow';
import 'server-only';
import type { PromoRule } from '@prisma/client';
import { prisma } from './prisma';
import { parseRuleSpec, amountFor, gamesFromConditions, ACCOUNT_TRIGGER_EVENTS, windowEnded, windowNotStarted, needsAccountState, type RuleSpec, type TriggerEvent } from './promoRules';
import { conditionsMet } from './promoRuleEval';
import { playerContextsFor, accountStateFor, accountStatesFor, type AccountState, type PlayerContext } from './promoPlayerContext';
import { hasWithheldCondition, toldPlayerConditions } from './promoConditionDisclosure';
import { MECHANICS, windowKeyOf } from './promoProgress';
import { applyMinBasis, netLossByUser, netDepositByUser } from './cashback';
import { periodStartUtc, type LimitPeriod } from './promoLimitPeriods';
import { capPlayerLine, capsFromLimits, type CapBlock } from './promoCapSpec';
import { venueNameMap } from './venues';
import { loadCategoryMaps } from './gameCategories';
import { needsGameScope } from './promoRules';
import { playerCapBlocks } from './promoCaps';
import { enrollmentsOf } from './promoOptIn';
import { requiresOptIn, enrolledNoteText, periodCountsForEnrollment } from './promoOptInSpec';
import { applicationsOf } from './promoApplications';
import { requiresReview, allowsSelfApply } from './promoApplicationSpec';
import { isApplicationInFlight, type PromoApplicationStatusKey } from './promoApplicationStates';
import { tenantTzOffsetMin } from './tenant';
import { reportTzOf } from './reportTz';
import { currentPeriodTz, previousPeriodTz } from './cashbackPeriods';
import { sgDay } from './singaporeTime';
import { formatUsdCents, fromMinorUnits, ACCOUNT_CURRENCY } from './money';
import { eventTermLines, playerTermLines, CONDITION_UNMET_TEXT, participationTerms, withdrawalTermsOf, gameLabel, type ScopeNames } from './promoPlayerTerms';

// 玩家侧促销的**单一读侧解析器**(2c C6)。
//
// ── 为什么必须是一个函数,而不是页面各自查 ─────────────────────────────────
// 读侧一旦分散,就会出现「玩家看到的活动」与「实际会发钱的活动」漂移。首页角标
// (page.tsx 原来的 `campaign.count({status:'ACTIVE'})`)就是这个 bug 的第二个实例:
// 它数的是旧活动表,而钱由规则引擎发。**所有玩家可见的促销数据都从这里出。**
// (退役批次2 起数据源只剩 PromoRule;Campaign 读侧分支与 promoRulesV2 开关均已删除。)
//
// ── 返现"预计金额"的口径(用户拍板:显示,措辞"预计") ──────────────────────
// 展示的是**本结算期从起点到此刻**的估算,不是结算金额:结算前净亏还会变、风控可能拦。
// 文案必须带「预计 · 以实际结算为准」。窗口取 `currentPeriodTz`(由结算用的 `previousPeriodTz` 推出,
// 不是第二份周期算法),这一期不会发时不报数、改说一句话(`unsettledPeriodNote`)。
// 勘误(2026-12-22,X21b · D-746):原来取「最近 7 天」、并写着「刻意不复刻结算窗口」——
// 那会把上一期(含活动开始前、不发的那一期)的亏损算进「本期」,月结活动也只看 7 天。
// 金额公式:新侧与 sweep 影子**同一个 `amountFor`**(等价性靠共用函数,不靠测试对齐);
// 旧侧按 Campaign 字段(percent/cap/minLoss)现算,与 settleCashback 同源字段。

// 品类清单**住在零依赖叶子模块** `promoKinds.ts`(批 4 搬出),这里只转出去 ——
// 搬走的理由与 `promoStates.ts` 一模一样:玩家活动页组件(`'use client'`)与
// 共享文案层都要用它,而它们都引不进本文件(顶部有 `server-only`)。
// 各抄一份 union 的形态就是 2026-09-13 自审第 10 条查出的那个缺陷。
export { PROMO_KINDS, type PromoKind } from './promoKinds';
import type { PromoKind } from './promoKinds';
// **加触发类型必须回来加这里**(2026-08-01 的教训):`bet.settled` 上线时这里没加档,
// `ruleToPromo` 的三元把它归进了 `deposit` —— 玩家页于是给投注活动渲染出
// 「充值按 5% 赠送」+ 按钮「去充值」,而充多少次都不会命中。这与 #227 附带项修过的
// invocation **是同一个缺陷类**,注释就写在本文件下方,却仍然复发了一次。
// 判据:`PROMO_KIND_OF` 是唯一的映射处,新增触发形态时 typecheck 会逼你显式表态。
// 状态枚举**住在零依赖叶子模块** `promoStates.ts`,这里只转出去。
// 搬走的理由:玩家活动页组件(`'use client'`)与 AI 客服形状层(纯层)都要用它,
// 而它们都引不进本文件(顶部有 `server-only`)—— 各抄一份 union 的形态正是
// 2026-09-13 自审第 10 条查出的那个缺陷(加状态时抄来的那几份静默漏掉)。
import type { PromoState } from './promoStates';
export { PROMO_STATES, type PromoState } from './promoStates';

export interface PlayerApplication {
  id: string;
  status: PromoApplicationStatusKey;
  /** 分,字符串。 */
  amountCents: string;
}

export interface PlayerPromotion {
  id: string;
  kind: PromoKind;
  /** 活动明确绑定的游戏一级分类。空数组 = 原型里的「综合」活动；多项 = 每个对应分类都可见。 */
  categoryKeys: string[];
  name: string;
  description: string | null;
  state: PromoState;
  /** 要跟玩家解释的那一句:参加不了的原因(`full` / `outside`),周期返现「本期不参与结算」(`running`),或写明的玩家条件此刻不符合。null = 不用解释。 */
  stateNote: string | null;
  /** 「你已于 X 月 X 日参与本活动」——**服务端按租户时区算好的整句**,null = 没报名
   *  (或这条活动不要求报名)。传整句而不是时间戳:客户端自己格式化会按**浏览器时区**算,
   *  与服务端直出的那一版对不上就是水合失败(生产只留一个压缩错误码,页面看着正常)。 */
  enrolledNote: string | null;
  /** 这个玩家在这条活动上最近那一张发放申请(批 3)。`null` = 这条活动不要审核 / 他还没有单。
   *  **金额是分、字符串防 JSON 精度**(与 terms 里的金额同一条口径)。 */
  application: PlayerApplication | null;
  /** 这条活动要不要玩家自己点「申请领取」(= 申请制)。**与 `application` 分开** ——
   *  「能申请」与「已经申请过」是两件事,合成一个字段的话卡片画不出「还没申请」那一档。 */
  applyCta: boolean;
  /** 玩家下一步要做什么:充值 / 下注 / **去绑定收款地址**(批 4)/ null = 不用他动手。
   *  卡片的行动按钮按它分岔 —— 多一档就要在玩家页多一个落点,漏掉的形态是
   *  「这类活动的卡片上一颗按钮都没有」。 */
  participation: 'deposit' | 'bet' | 'bind' | null;
  /** 展示条款(仅取玩家该知道的;金额为分,字符串防 JSON 精度)。 */
  terms: {
    percent: number | null;
    maxBonusCents: string | null;
    minDepositCents: string | null;
    wageringMultiplier: number | null;
    expiryDays: number | null;
    /** 每人限领次数与周期。**取代原来的 `oncePerUser: boolean`** —— 那个布尔把
     *  「限领 3 次」也渲染成「每人 1 次」(既有缺陷,与投注类同族:对玩家的错误陈述)。 */
    perUserMax: number | null;
    /** 加成活动(批 4b):加哪一样、多给多少(万分比)。其余活动恒为 null。 */
    boostKind: string | null;
    boostBps: number | null;
    /** lifetime | day | week。null = 不限次。 */
    perUserPeriod: string | null;
    /** 仅投注类:限定的游戏(null = 全部 / 或限定了多款 —— 多款时看 `betGames`);name 供 CTA 文案用。 */
    betGame: { code: string; name: string } | null;
    /** 仅投注类:限定的**全部**游戏(空数组 = 不限)。多游戏活动的文案要读它。 */
    betGames: Array<{ code: string; name: string }>;
    /** 仅投注类:是否只在中奖时发。 */
    betWinOnly: boolean | null;
    /** 投注额/倍数的口径:`perBet` = 这一注,`perRound` = 这一局总共(三方「每局结算」)。
     *  **文案层据此决定说「单注」还是「本局」** —— 同名字段两种含义,写死一种在另一种下就是错的。 */
    betBasis: 'perBet' | 'perRound' | null;
    /** 仅投注类:最低单注门槛(分)。 */
    minBetCents: string | null;
    /**
     * **活动条件逐条翻成的玩家话**(2026-08-08 §3.5)。已是完整句子,渲染侧直接显示。
     *
     * 上面那三个字段(betGame / betWinOnly / minBetCents)是**结构化的**,给「去玩」按钮
     * 拼地址、给徽标判定用;而它们只覆盖向导写得出的那三条。多游戏、赔率倍数这类
     * 手写或 AI 生成的条件在那三个字段里**没有位置** —— 于是卡片写着「投注送 3%」,
     * 玩家看不到「须赔率 ≥5 倍」,照着做拿不到钱。这一行是那个缺口的补法:
     * 条件有几条就出几句,少一条会被守卫拦下(`test/promoPlayerTerms.test.ts`)。
     */
    eventTerms: string[];
    /** 提现附加条件(玩家口吻)。空数组 = 这条活动不加任何出款条件。
     *  **与 `eventTerms` 分开** —— 前者是「怎么参与」,这个是「拿到之后怎么提」。 */
    withdrawalTerms: string[];
    /** 游戏挑战:机制、目标、单位、人话名、限定游戏码。非挑战类恒 null。 */
    challengeKind: string | null;
    challengeTarget: number | null;
    challengeUnit: string | null;
    challengeLabel: string | null;
    challengeGame: string | null;
    /** 游戏的人话名(展示用)。只有码的话卡片会写「玩dice」。 */
    challengeGameName: string | null;
    /** DAILY | WEEKLY(仅返现)。 */
    period: string | null;
    /** 返现是免打码现金还是锁定奖金。 */
    cashPayout: boolean | null;
    /** **阶梯档位**(满 X 送 Y),按 minCents 升序。金额为分、字符串防精度。
     *  没有它玩家页对阶梯活动只能显示一个空条款行 —— 而阶梯的全部信息就在这些档里。 */
    tiers: Array<{ minCents: string; bonusCents: string }> | null;
    /** **按第 N 次充值的百分比阶梯**(FIRST_N / DSL 的 ladder),下标 0 = 第 1 次。 */
    ladderPercents: number[] | null;
  };
  /** 仅返现 + 已登录:本结算期至今的进度(**估算**,文案必须声明以结算为准)。**本期不会结算时为 null**,原因在 `stateNote`;
   *  活动带不透露的玩家条件时**对所有人**为 null(挑战进度同样)。 */
  progress: {
    basisCents: string;
    estimatedCents: string;
    periodLabel: string;
  } | null;
  /** 活动开始时刻(ISO;`spec.window.startsAt`,与 `endsAt` 同源)。没配 = null。/v2 优惠卡的起止日期用(§7 Q11 8①B · D-712)。 */
  startsAt: string | null;
  endsAt: string | null;
}

/**
 * 把规则里明确声明的一级游戏分类收成玩家页左栏需要的键。
 *
 * 只认 `event.category eq/in`：按单款游戏或厂商限制的活动仍放「综合」，因为把游戏码在
 * 展示层另算一次归属，会与下注执行器的租户覆盖/目录指派口径漂移。`ne` 同样不归进
 * 某一个分类，否则它会在一个错误的栏位里消失。
 */
export function promoCategoryKeys(spec: RuleSpec): string[] {
  const out = new Set<string>();
  for (const condition of spec.conditions) {
    if (condition.field !== 'event.category') continue;
    if (condition.op === 'eq' && typeof condition.value === 'string') out.add(condition.value);
    if (condition.op === 'in' && Array.isArray(condition.value)) {
      for (const value of condition.value) if (typeof value === 'string') out.add(value);
    }
  }
  return [...out];
}

/** 周期的展示名。与窗口计算**拆开**:标签不依赖时区,而窗口依赖 ——
 *  合在一个函数里的话,渲染路径会被迫拿一个它根本用不到的时区参数。 */
function periodLabel(period: string): string {
  if (period === 'DAILY') return '每日结算';
  if (period === 'MONTHLY') return '每月结算';
  return '每周结算';
}

/**
 * 本期不参与结算时给玩家的那一句;**null = 本期会照常结算**(X21b · D-746)。
 *
 * 判据与定时结算**同一句**(`promoSweepExecutor`:只发整期都在活动时间内的周期),两个函数也是同一对 ——
 * 不在这里另写日期比较。分两份的形态就是验收 B-1:页面写「预计返现 $100」,那一期实发 0。
 *
 * 三句按「玩家接下来该怎么理解」分:还有下一期会发 → 告诉他从哪天起算;一期都轮不到 → 说活动不够长;
 * 活动先截止 → 说活动先截止。日期按新加坡时间显示,与卡片「截止」那句同一个函数(D-673 ⑤)。
 *
 * 活动时间没问题时再看报名(D-748):要报名的活动,期中才报名的那一期结算不发(`periodCountsForEnrollment`,
 * 与结算同一个函数)。**活动时间那三句优先**,其中「从 X 起累计」对期中报名的人也成立:X 是下一期首日,
 * 而他已经报名(报名时刻 ≤ 此刻 < X)。没报名的传 null,不说这句 —— 那张卡是「参与活动」。
 */
export function unsettledPeriodNote(spec: RuleSpec, now: Date, tzOffsetMin: number, enrolledAt: Date | null = null): string | null {
  if (spec.trigger.kind !== 'sweep') return null;
  const { period } = spec.trigger;
  const settles = (p: { start: Date; end: Date }) => !(windowNotStarted(spec, p.start) || windowEnded(spec, p.end));
  const current = currentPeriodTz(period, now, tzOffsetMin);
  const next = currentPeriodTz(period, current.end, tzOffsetMin);
  if (settles(current)) {
    if (!requiresOptIn(spec) || !enrolledAt || periodCountsForEnrollment(enrolledAt, current.start)) return null;
    return settles(next)
      ? `你在本期开始后才参与,本期不参与结算;从 ${sgDay(next.start)} 起累计。`
      : '你在本期开始后才参与,活动截止前没有下一个完整周期,不参与结算。';
  }
  if (!windowNotStarted(spec, current.start)) return '活动会在本期结束前截止,本期不参与结算。';
  return settles(next)
    ? `本期在活动开始前就已起算,不参与结算;从 ${sgDay(next.start)} 起累计。`
    : '活动时间不足一个完整结算周期,本期不参与结算。';
}

/**
 * 本期净亏还没到参与门槛(`trigger.minBasisCents`)时的那一句;**null = 没设门槛或已达到**(D-748)。
 * 比较走结算用的 `applyMinBasis`(恰好等于就算达到),不另写一份。
 */
export function minBasisNote(spec: RuleSpec, basisCents: bigint): string | null {
  if (spec.trigger.kind !== 'sweep') return null;
  const { minBasisCents } = spec.trigger;
  if (applyMinBasis([{ userId: '', basisCents }], minBasisCents).length > 0) return null;
  return `本期净亏满 ${formatUsdCents(minBasisCents)} 才参与结算。`;
}

/**
 * 本期会照常结算时,「预计返现」报多少(D-748)。金额与 sweep 影子 / 执行**同一个 `amountFor`** ——
 * 展示、影子、真发三者等价靠共用代码。两种情形结算不发,这里报 0:
 *   · 没到参与门槛 —— 说一句(`minBasisNote`);
 *   · 本期基数 <= 0 —— 结算根本不会把他取进人群。按比例的本来就算出 0,**固定金额的公式不看基数**,
 *     不拦就是「没输钱也预计返 $5」。
 * ⚠️ 基数那条没有现成函数可复用:结算侧是 `cashback.ts` 两个 provider 里内联的 `.filter(v > 0n)`,
 *    而 provider 只取**上一期**、全租户。`test/promoUnsettledNote.test.ts` 钉着那两行,口径变了会红。
 */
export function sweepEstimate(spec: RuleSpec, basisCents: bigint): { estimatedCents: bigint; note: string | null } {
  const note = minBasisNote(spec, basisCents);
  if (note !== null || basisCents <= 0n) return { estimatedCents: 0n, note };
  const est = amountFor(spec.actions[0].amount, { basisCents, depositIndex: 1 });
  return { estimatedCents: est > 0n ? est : 0n, note };
}

/** 阶梯档位 → 玩家可读列表(按门槛升序)。金额转字符串:JSON 里的数字过 2^53 会丢精度,
 *  而档位金额是玩家据以判断"充多少划算"的依据,错一位就是客诉。 */
function tierList(raw: unknown): Array<{ minCents: string; bonusCents: string }> | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out = (raw as unknown[])
    .filter((x): x is { minCents: number; bonusCents: number } =>
      !!x && typeof x === 'object'
      && Number.isFinite((x as { minCents?: unknown }).minCents)
      && Number.isFinite((x as { bonusCents?: unknown }).bonusCents))
    .sort((a, b) => a.minCents - b.minCents)
    .map((x) => ({ minCents: String(x.minCents), bonusCents: String(x.bonusCents) }));
  return out.length > 0 ? out : null;
}

/** 从 spec 提取玩家该看到的条款。**阶梯/ladder 必须展开** —— 不展开的话阶梯活动
 *  在玩家页只剩一个 percent=null 的空条款行,而阶梯的全部信息就在那些档位里。 */
function specTerms(spec: RuleSpec) {
  const action = spec.actions[0];
  const amount = action.amount;
  const percent = amount.kind === 'percentOf' ? amount.percent : null;
  const maxBonusCents =
    amount.kind === 'percentOf' ? amount.capCents ?? null
      : amount.kind === 'fixed' ? amount.amountCents
        : amount.kind === 'ladder' ? amount.capCents ?? null
          : null;
  // 新侧的阶梯直接在公式里(DSL 的 `tiered` / `ladder`)。
  const tiers = amount.kind === 'tiered' ? tierList(amount.tiers) : null;
  const ladderPercents = amount.kind === 'ladder' ? [...amount.percents] : null;
  if (action.type === 'grantLockedBonus') {
    return {
      percent, maxBonusCents, cash: false, tiers, ladderPercents,
      wageringMultiplier: action.params.wageringMultiplier, expiryDays: action.params.expiryDays,
    };
  }
  return { percent, maxBonusCents, cash: true, tiers, ladderPercents, wageringMultiplier: null, expiryDays: null };
}

/* 时间窗是否已过 → `windowEnded`,定义在 `promoRules.ts`(2026-12-21 X14 原样搬过去,行为未改):
 * 报名接口 `promoOptIn` 也要用这一份,而 `promoOptIn` 被本文件引用 —— 留在这里会成环(实测环会让
 * deposits 一族模块初始化顺序错乱、整文件测试加载失败)。说明见那边的注释。 */

/**
 * 触发事件 → 玩家要做的那个动作。**这是「去充值」还是「去下注」的唯一判据**,
 * 品类判定(`promoKindOf`)、参与入口(`participation`)、投注条款反解三处共用它。
 *
 * ⚠️ **必须是 `Record<TriggerEvent, …>` 这张表,不许写回 if 链。**
 * 原来那句是 `if (event !== 'bet.settled') return 'deposit'` —— 落进 `else` 的新事件
 * 会**静默**变成充值活动。2026-09-12 加 `round.settled`(每局结算)时就这么栽了一次:
 * 玩家卡片写着「充值按 5% 赠送锁定奖金」+ 一颗「去充值」按钮,而它按整局投注额算,
 * 充多少次都不会命中;条款里还并排写着「单注不低于 $10.00」,自己跟自己矛盾。
 * 而**本文件上方 `PROMO_KINDS` 那段注释当时就写着「加触发类型必须回来加这里」**,
 * 还写着「typecheck 会逼你显式表态」—— 那句话当时是假的,if 链逼不出任何东西。
 * 换成这张表之后它才成立:扩 `TRIGGER_EVENTS_2A` 而这里没加条目,typecheck 直接红。
 */
const PLAYER_ACTION_BY_EVENT: Record<TriggerEvent, 'deposit' | 'bet' | 'bind' | null> = {
  'deposit.credited': 'deposit',
  'bet.settled': 'bet',
  // 整局结算(批 4a,2026-09-12):三方游戏不发逐注事件,发的是整局。
  // **玩家要做的动作与逐注完全一样 —— 去下注**,所以这里是 'bet' 不是 'deposit'。
  'round.settled': 'bet',
  // ── 账户类三型(批 4,2026-09-19)。**值域多了两档,两档都要看懂** ──────────
  // `null` = **他不用再做什么**:注册已经发生了、登录也已经发生了,卡片上给一颗
  // 「去充值」按钮是把他引到一个不会触发这条活动的地方(2026-08-01 那次事故的形态)。
  // `bind` = 去绑定收款地址,这是一条真的行动 —— 所以它不是 null。
  'user.registered': null,
  'user.login': null,
  'wallet.bound': 'bind',
};

/**
 * 这条活动要玩家做什么:`deposit` = 去充值,`bet` = 去下注,`null` = 不用他动手
 * (周期结算类自动发)。**卡片的行动按钮按它分岔**。
 */
export function playerActionOf(spec: RuleSpec): 'deposit' | 'bet' | 'bind' | null {
  return spec.trigger.kind === 'event' ? PLAYER_ACTION_BY_EVENT[spec.trigger.event] : null;
}

/** 触发形态 → 玩家侧品类。**唯一映射处** —— 各处内联三元正是上次漏掉 bet 的原因。
 *  `invocation` 在查询层就被 `triggerKind: {in:['EVENT','SWEEP']}` 排除(手动发放没有
 *  玩家参与动作,给它渲染任何卡片都是误导,#227 附带项),故这里不需要它的分支。 */
export function promoKindOf(spec: RuleSpec): PromoKind {
  // **加成先判,而且判的是「发什么」不是「什么时候触发」**(批 4b)。
  // 不先判的话,一条充值触发的加成活动会被归成 `deposit` —— 玩家卡片写着
  // 「充值按 X% 赠送锁定奖金」,而它一分奖金都不发。这与 2026-08-01 把投注活动
  // 渲染成充值奖励是同一缺陷类,而本文件上方那段教训就写着「加类型必须回来加这里」。
  if (spec.actions[0]?.type === 'grantRateBoost') return 'boost';
  // sweep **再按人群分叉**(2026-09-20)。`cashback` 不再是 sweep 的同义词 ——
  // 「按净存款圈人」是完全相反的一件事(你存得多所以奖励你 vs 你亏了所以退你一点)。
  // 不分叉的表现是达标活动的卡片写着「本期累计净亏 $X」+ 标签「返现」,
  // 三样全错且默认可达 —— 与 2026-08-01 那次玩家侧事故同型,而本文件上方那段注释
  // 就写着「加触发类型必须回来加这里」。
  if (spec.trigger.kind === 'sweep') {
    return spec.trigger.population === 'netDeposit' ? 'depositTier' : 'cashback';
  }
  if (spec.trigger.kind === 'event') {
    // 账户类先判(批 4)。**按事件型判,不按「玩家要做什么」判** ——
    // 注册与登录的动作是 `null`,而 `null` 也是 sweep 的值;拿动作当判据的话
    // 一条注册活动会掉进下面那条 `bet` 分支(`progress ? challenge : bet`)。
    if ((ACCOUNT_TRIGGER_EVENTS as readonly string[]).includes(spec.trigger.event)) return 'signup';
    if (PLAYER_ACTION_BY_EVENT[spec.trigger.event] === 'deposit') return 'deposit';
    // **带进度的活动要单独一档**(2026-08-03)。归进 `bet` 的话,玩家看到的是
    // 「每注按 X% 赠送」——而连中活动是「连赢 3 次发 $100」,一注也不会单独发。
    // 这与 8/1 把投注活动渲染成充值奖励是同一缺陷类,本文件上方那段教训就写着
    // 「加触发类型必须回来加这里」,所以这次连带把判据也换成了看 spec 的形状。
    // (`progress` 被 zod 限死只能配在 `bet.settled` 上,整局结算走不到这一档。)
    return spec.progress ? 'challenge' : 'bet';
  }
  return 'deposit';
}

/** 游戏挑战的展示条款。玩家要看懂的只有三件事:做什么、要几次、现在几次。 */
export interface ChallengeTerms {
  challengeKind: string | null; challengeTarget: number | null;
  challengeUnit: string | null; challengeLabel: string | null;
  /** 游戏码(决定「去玩」按钮落到哪一页)与人话名(展示用)。两个都要 —— 只留码会
   *  让卡片写「玩dice」,只留名字则拼不出跳转地址。 */
  challengeGame: string | null; challengeGameName: string | null;
}
export function challengeTermsOf(spec: RuleSpec): ChallengeTerms {
  const p = spec.progress;
  if (!p) return { challengeKind: null, challengeTarget: null, challengeUnit: null, challengeLabel: null, challengeGame: null, challengeGameName: null };
  const meta = MECHANICS[p.kind];
  // 与 betTermsOf 同一个判定(认 eq 也认 in);连中/连输本来就只允许单游戏或白名单集合
  const codes = gamesFromConditions(spec.conditions);
  const code = codes.length === 1 ? codes[0] : null;
  return {
    challengeKind: p.kind,
    // 金额档的目标是最小单位,展示层要换算 —— 这里原样带出,由渲染侧按单位处理。
    challengeTarget: p.target,
    challengeUnit: p.kind === 'periodSum' && p.basis === 'amount' ? 'cents' : meta.unitLabel,
    challengeLabel: meta.label,
    // **给玩家看名字,不是游戏码**。原样吐 `dice` 出去,活动卡上就写着「活动期内玩dice」
    // ——对玩家是一串没意义的英文(2026-08-03 实机抓到)。六合彩玩法码 `hk6:tema` 更甚。
    challengeGame: code,
    // 名字与游戏码的对应**收成一份**(`promoPlayerTerms.gameLabel`,含彩票玩法)——
    // 勘误(2026-08-08):原用的名字表不含 `hk6:*`,六合彩挑战卡片会写着「玩hk6:tema」。
    challengeGameName: code ? gameLabel(code) : null,
  };
}

/**
 * 投注类活动的展示条款。
 *
 * ── 2026-08-08 实机验收修的两处 ──────────────────────────────────────────
 * 勘误(2026-08-08):原来只认**单个游戏的 `eq`**,名字取自一份不含彩票玩法的表。两个后果当场撞到:
 *   ① 多游戏(`in`)取不到 → `betGame = null` → 卡片标题句说「玩**任意支持的游戏**」,
 *      而下方的参与条件写着「仅限 骰子、登高」—— **同一张卡片两句话互相矛盾**,
 *      而标题句在上面、字更大,玩家先信的是错的那句。
 *   ② 勘误:那份表不含六合彩玩法 → 名字回退成码 → 标题句与按钮写着 `hk6:tema`,
 *      并且按钮链接落到 `/games/hk6:tema`(**404**)。挑战类早就修过这条,
 *      投注类漏了 —— 典型的「数同类」没数干净。
 *
 * 现在:游戏集合走 `gamesFromConditions`(zod 校验与执行器同一个函数,认 `eq` 也认 `in`),
 * 名字走与向导 / AI 说明书同一份常量(含彩票玩法)。
 */
export function betTermsOf(spec: RuleSpec) {
  const m = spec.conditions.find((c) => c.field === 'event.betUsdCents' && c.op === 'gte');
  const codes = gamesFromConditions(spec.conditions);
  return {
    /** 限定的游戏(空 = 不限)。**逐个带名字** —— 只给码的话卡片会写「玩dice」。 */
    betGames: codes.map((code) => ({ code, name: gameLabel(code) })),
    /** 单游戏时才有,给「去玩 X」按钮拼地址用;多游戏时按钮落游戏厅。 */
    betGame: codes.length === 1 ? { code: codes[0], name: gameLabel(codes[0]) } : null,
    betWinOnly: spec.conditions.some((c) => c.field === 'event.win' && c.op === 'eq' && c.value === true),
    minBetCents: m && typeof m.value === 'number' ? String(m.value) : null,
  };
}

const termMoney = (c: string | number) => `$${fromMinorUnits(BigInt(c), ACCOUNT_CURRENCY)}`;

function ruleToPromo(r: PromoRule, spec: RuleSpec, now: Date, userGrantCount: number, cashbackBasis: bigint | null, challengeState: { count: number; amountCents: bigint } | null = null, capBlocked: CapBlock | null = null, scopeNames: ScopeNames = {}, offsetMin = 0, guest = false, enrolledAt: Date | null = null, application: PlayerApplication | null = null, unsettledNote: string | null = null, conditionUnmet = false): PlayerPromotion {
  const kind: PromoKind = promoKindOf(spec);
  const triggerEvent = spec.trigger.kind === 'event' ? spec.trigger.event : null;
  const endsAt = spec.window.endsAt ? new Date(spec.window.endsAt) : null;
  const perUserMax = spec.limits.perUser?.max ?? null;
  const perUserPeriod = perUserMax != null ? (spec.limits.perUser?.period ?? 'lifetime') : null;
  // 投注条款(限定游戏 / 最低投注 / 须中奖)对**每注结算与每局结算都要反解** ——
  // 只认 `bet.settled` 的形态是:一条每局结算的加成活动,按钮落到游戏厅而不是它限定的那款游戏。
  const bet = (kind === 'bet' || (kind === 'boost' && playerActionOf(spec) === 'bet')) ? betTermsOf(spec) : null;
  const chal = kind === 'challenge' ? betTermsOf(spec) : null; // 门槛条件的反解与投注类同形
  const challengeTerms: ChallengeTerms = kind === 'challenge'
    ? challengeTermsOf(spec)
    : { challengeKind: null, challengeTarget: null, challengeUnit: null, challengeLabel: null, challengeGame: null, challengeGameName: null };

  // 已结束的活动在入口处就被滤掉了(状态由查询筛、时间窗由 windowEnded 筛),
  // 这里只剩「能参加 / 已参加」两态。
  let state: PromoState;
  // 顺序:**先看他自己领没领满,再看活动发没发完**。反过来的话,一个已经领满的人
  // 会看到「名额已满」,而他真正该看到的是「你已经参加过了」——
  // 两句话指向的下一步不同(前者让他去等,后者让他去看自己的奖金)。
  // 「还没开始」与「今天这个点不在时段里」是**两句不同的话**:前者让他过几天再来,
  // 后者让他今晚 22:00 再来。合成一句的形态是卡片对一条还没开始的活动说
  // 「请在上述参与时段内参与」—— 而那张卡上一个时段都没有(它压根没配每日时段),
  // 玩家得到一句指着空气的指引(2026-09-13 实机验收撞到)。
  const notStarted = Boolean(spec.window.startsAt) && now < new Date(spec.window.startsAt!);
  const offWindow = !inSchedule(now, offsetMin, spec.window);
  // 「要报名但还没报」排在 `outside` / `full` **之后**:不在时段、或名额已满时不该
  // 引导他去报名 —— 报了也拿不到,而那颗按钮本身在说「点了就能参加」。
  // 排在 `participated` 之后同理:已经领满的人该看到「你已经参加过了」。
  const needsEnroll = requiresOptIn(spec) && !enrolledAt;
  // 申请制 / 人工审核(批 3)。**「在途」排在「可申请」之前** —— 已经交了单还显示
  // 「申请领取」的话,玩家会再点一次,而后端会拒(同一期只能有一张),
  // 他得到的是一句报错而不是「我们在看了」。
  const inReview = application != null && isApplicationInFlight(application.status);
  const canApply = allowsSelfApply(spec) && !inReview && application?.status !== 'APPROVED';
  if (perUserMax != null && userGrantCount >= perUserMax) state = 'participated';
  else if (capBlocked) state = 'full';
  else if (notStarted || offWindow) state = 'outside';
  else if (needsEnroll) state = 'enrollable';
  else if (inReview) state = 'reviewing';
  else if (canApply) state = 'applicable';
  else state = kind === 'cashback' ? 'running' : 'available';

  // 只在他还会继续操作的那几种状态说。**状态与按钮不因此改变**:条件会变(今天 VIP 2、明天 VIP 3),
  // 而报名要赶在期初,拦了就误事。
  const conditionNote = conditionUnmet
    && (state === 'available' || state === 'enrollable' || state === 'applicable' || state === 'running')
    ? CONDITION_UNMET_TEXT : null;

  const t = specTerms(spec);
  let progress: PlayerPromotion['progress'] = null;
  let belowMinNote: string | null = null;
  // 带不透露的玩家条件 → 个人数字对所有人一律不给(X23):返现预计金额按符合与否给,就等于告诉他在不在那一档。
  // 挑战进度同理 —— 引擎只给符合条件的人推进度(`promoExecutor.runProgressRules`),「玩了却一直 0」就是答案。
  const withheld = hasWithheldCondition(spec.conditions);
  if (kind === 'challenge' && spec.progress && !withheld) {
    // 「已连中 2/3」。**没有进度行时显示 0**,而不是不显示 —— 一张挑战卡片上没有进度,
    // 玩家读不出这是「还没开始」还是「这活动不显示进度」。
    const byAmount = spec.progress.kind === 'periodSum' && spec.progress.basis === 'amount';
    const cur = byAmount ? (challengeState?.amountCents ?? 0n) : BigInt(challengeState?.count ?? 0);
    progress = {
      basisCents: cur.toString(),
      estimatedCents: String(spec.progress.target),
      periodLabel: byAmount ? 'amount' : 'count', // 渲染侧据此决定是按金额还是按次数显示
    };
  } else if (state === 'running' && cashbackBasis != null && spec.trigger.kind === 'sweep' && unsettledNote === null) {
    // 本期不会结算(`unsettledNote` 非空)就不报数 —— 报了就是「页面说预计发 $100,实发 0」。
    // 会结算的那一期:累计照报,预计金额与门槛那句都由 `sweepEstimate` 给。
    // 写明的玩家条件此刻不符合:累计照报、预计报 0,原因由 `conditionNote` 说。
    const est = conditionUnmet ? { estimatedCents: 0n, note: null } : sweepEstimate(spec, cashbackBasis);
    belowMinNote = est.note;
    if (!withheld) progress = {
      basisCents: cashbackBasis.toString(),
      estimatedCents: est.estimatedCents.toString(),
      periodLabel: periodLabel(spec.trigger.period),
    };
  }

  return {
    id: r.id, kind, categoryKeys: promoCategoryKeys(spec), name: r.displayName, description: r.description, state,
    // 「你已于 X 月 X 日参与本活动」。**只有要求报名的活动才给** —— 不要求报名的活动
    // 本来就自动命中,给它写一句「你已参与」会让玩家以为自己做过什么动作。
    enrolledNote: requiresOptIn(spec) ? enrolledNoteText(enrolledAt, offsetMin) : null,
    // 申请制 / 人工审核(批 3)。**只给要审核的活动** —— 别的活动给它一个 null 之外的值,
    // 卡片会长出一颗点不动的按钮。
    application: requiresReview(spec) && application ? application : null,
    applyCta: allowsSelfApply(spec),
    // 「为什么参加不了」那一句。**措辞单源 `capPlayerLine`**,而且与给运营的那句
    // 刻意不同 —— 运营要看见「上限多少已用多少」,玩家不该看到平台的内部额度。
    stateNote: capBlocked
      ? (guest && capBlocked === 'total-users' ? '新参与名额已满,登录后查看已有资格。' : capPlayerLine(capBlocked))
      : state === 'outside'
        ? (notStarted ? '活动还没开始,开始后就能参与。' : '现在不在活动的参与时段内 —— 时段见上方「参与条件」,到点再来。')
        // 周期返现照常「进行中」,但本期不参与结算:说清为什么、从哪天起算(活动时间那三句登录与否都给)。
        // 同时命中时:活动时间 → 期中报名(都在 `unsettledNote`)→ 条件不符 → 门槛。
        : state === 'running' ? (unsettledNote ?? conditionNote ?? belowMinNote) : conditionNote,
    participation: playerActionOf(spec),
    terms: {
      percent: t.percent,
      maxBonusCents: t.maxBonusCents,
      minDepositCents: null, // DSL 用 conditions 表达门槛,玩家侧条款行不展开条件树
      wageringMultiplier: t.wageringMultiplier,
      expiryDays: t.expiryDays,
      perUserMax, perUserPeriod,
      betGame: bet?.betGame ?? null,
      betGames: bet?.betGames ?? chal?.betGames ?? [],
      betWinOnly: bet ? bet.betWinOnly : null,
      // 挑战活动也有「最低单注」这道门槛,玩家一样该看见 —— 只按 kind==='bet' 取的话,
      // 挑战卡片会漏掉它,玩家用小额注玩半天不涨进度还不知道为什么。
      minBetCents: bet?.minBetCents ?? chal?.minBetCents ?? null,
      // 加成活动的两个数(批 4b)。**放进 terms 而不是塞进描述** —— 文案层要能
      // 按它拼出「返水比例多给 X%,最多多给 $Y」,而不是拿充值奖励那套话去套。
      boostKind: kind === 'boost' && spec.actions[0].type === 'grantRateBoost' ? spec.actions[0].params.boostKind : null,
      boostBps: kind === 'boost' && spec.actions[0].type === 'grantRateBoost' ? spec.actions[0].params.boostBps : null,
      // 金额换算走 money.ts 那一份(玩家端不碰 BigInt) —— 注入而不是在纯层里再写一遍
      // 玩家条件排最后:其中「只面向部分玩家」那句是对整张卡的说明。
      eventTerms: [
        ...participationTerms(spec),
        ...eventTermLines(spec.conditions, termMoney, scopeNames, triggerEvent).map((l) => l.text),
        ...playerTermLines(spec.conditions, termMoney),
      ],
      // 「本注」还是「本局」——**文案层据此分叉**(对价 ②)。整局口径下说「单注最高 $X」
      // 是错的:那个上限判的是本局总投注。
      betBasis: triggerEvent === 'round.settled' ? 'perRound' : bet ? 'perBet' : null,
      /** 提现附加条件。**单独一块渲染** —— 它不是参与条件,塞进同一个框里是把两件事混在一起。 */
      withdrawalTerms: withdrawalTermsOf(spec),
      ...challengeTerms,
      period: kind === 'cashback' && spec.trigger.kind === 'sweep' ? spec.trigger.period : null,
      // ⚠️ **不再只算返现档(2026-09-19,红线①′ 撤销同批)。**
      // 原来是 `kind === 'cashback' ? t.cash : null` —— 那是红线还在时的写法:
      // 只有周期结算能发免打码现金,别的档问这个值没有意义。
      // **撤销之后充值 / 投注 / 账户类都能发现金**,而这一行让 `cashPayout` 在那几档恒为 `null`,
      // 于是卡片上那句「免打码 · 直接可提现」**永远不出现** —— 玩家分不清能不能直接提。
      //
      // ⚠️ **这个缺陷是实机看出来的,单测抓不到**:我给三档各加了一条守卫,
      // 但那是**喂假形状**给纯层跑的(`termChips({ terms: { cashPayout: true } })`),
      // 而真实链路上这个字段根本到不了 `true`。纯函数测试不覆盖接线(纪律 ②⁗)。
      cashPayout: t.cash,
      tiers: t.tiers,
      ladderPercents: t.ladderPercents,
    },
    progress,
    startsAt: spec.window.startsAt ? new Date(spec.window.startsAt).toISOString() : null,
    endsAt: endsAt?.toISOString() ?? null,
  };
}

// ── 入口 ────────────────────────────────────────────────────────────────────

/**
 * 玩家可见的促销列表。`userId` 可空(未登录):列表照常,但没有个人态
 * (不会出现 participated,返现无进度)。
 */
export async function listPlayerPromotions(tenantId: string, userId: string | null, now = new Date()): Promise<PlayerPromotion[]> {
  // 取整行:除了存在性判断,还要 `tenantTzOffsetMin` 算限领周期的日界。
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
  if (!tenant) return [];
  // (退役批次2)Campaign 读侧分支已删除 —— 玩家活动页的唯一来源是 PromoRule(visible=true)。

  // **必须排除 INVOCATION**(审查 #227 附带项)。旧侧 Campaign 分支明确 `trigger in [DEPOSIT,CASHBACK]`
  // 排除了 MANUAL,新侧漏了这道过滤:`ruleToPromo` 会把 invocation 归进 `kind:'deposit'` →
  // 玩家看到一张带「去充值」CTA 的卡片,而这条规则只能由运营手动触发,充多少次都不会命中。
  // 在 `visible` 还没有写入路径时它不可达;#227 把 visible 开放给运营后就立刻可达了 ——
  // 这两件事必须同一批修,否则等于用一个 P0 换一次客诉。
  const rules = await prisma.promoRule.findMany({
    // **只有 ACTIVE**:已结束的不给玩家看(2026-07-25),草稿/暂停的更不该看见。
    // 但只按 status 筛**不够** —— 规则可以还是 ACTIVE 而 spec.window.endsAt 已过
    // (没有任何进程会自动切状态),那种活动同样不该挂在玩家页上,由 windowEnded 补筛。
    where: { tenantId, visible: true, status: 'ACTIVE', triggerKind: { in: ['EVENT', 'SWEEP'] } },
    orderBy: [{ priority: 'desc' }, { createdAt: 'desc' }],
  });
  const parsed = rules.map((r) => ({ rule: r, spec: parseRuleSpec(r.spec) }));
  const usable = parsed
    .filter((p): p is { rule: PromoRule; spec: { ok: true; spec: RuleSpec; contentHash: string } } => p.spec.ok)
    // 过期时间窗滤在这里,而不是让 ruleToPromo 产出一个 'ended' 卡片:活动结束了就不该
    // 出现在玩家页上,一张点不动、参加不了的卡只会挤占真正能参加的活动(2026-07-25 产品决定)。
    .filter((p) => !windowEnded(p.spec.spec, now));
  // 解析失败的规则不进玩家列表(它们也不会发钱 —— 引擎侧同样 skip),但不静默:计数由影子/执行 summary 报

  // ── 「已参与」必须**按限领周期**数,不能一把终身计数走天下(2026-08-01 修)──────
  // 原来是一次 groupBy 数该规则的全部发放。对 `period: 'day' | 'week'` 的活动,
  // 玩家今天领满 → 明天窗口重置、实际还能领,卡片却**永久灰显「已参与」**。
  // 投注类默认按天限领,必然踩;充值类只要配了按天/按周同样踩(既有缺陷,一并修)。
  // 周期起点复用发放侧的 `periodStartUtc`(**绝不重造周期键** —— 上一次重造直接
  // 兑现成生产 P0 #219)。按周期分桶查,最多 3 次查询(lifetime / day / week)。
  const offsetMin = tenantTzOffsetMin(tenant);
  const buckets = new Map<string, string[]>();
  for (const p of usable) {
    const k = p.spec.spec.limits.perUser?.period ?? 'lifetime';
    const arr = buckets.get(k) ?? [];
    arr.push(p.rule.id);
    buckets.set(k, arr);
  }
  const countBy = new Map<string, number>();
  if (userId) {
    for (const [period, ids] of buckets) {
      const since = periodStartUtc(period as LimitPeriod, now, offsetMin);
      const rows = await prisma.rewardGrant.groupBy({
        by: ['ruleId'],
        where: { tenantId, userId, ruleId: { in: ids }, ...(since ? { createdAt: { gte: since } } : {}) },
        _count: true,
      });
      for (const g of rows) countBy.set(g.ruleId ?? '', g._count);
    }
  }
  // **只为返现类(sweep)规则算净亏基数**(批六,2026-08-25 架构复评)。
  // 改前是 `usable.map(... : 'WEEKLY')` —— 非返现规则也被映射成 WEEKLY,于是
  // **只要租户有任何一条活动在跑**(哪怕全是充值奖励),打开活动页就触发一次
  // 周级三表聚合。而 `ruleToPromo` 里 `cashbackBasis` 只在 `trigger.kind === 'sweep'`
  // 那个分支被读 —— 非返现规则拿到它也没人用,纯浪费。
  // 没有返现活动的租户从此这条查询**一次都不发**。
  //
  // ⚠️ **2026-09-20:键里必须带上人群,不能只带周期。** sweep 现在有两种基数
  // (净亏 / 净存款),同为 WEEKLY 的两条活动会共用一个缓存键 ——
  // 表现是达标活动的卡片上显示的是**净亏损**的数,而两处代码单看都对。
  const sweeps = usable
    .filter((p) => p.spec.spec.trigger.kind === 'sweep')
    .map((p) => p.spec.spec.trigger as { population: string; period: string });
  const basis = userId && sweeps.length ? await sweepBasisFor(tenantId, userId, sweeps, now) : new Map<string, bigint>();

  // ── 游戏挑战:本人的当前进度(「已连中 2/3」)──────────────────────────────
  // **按当前窗口键取**,不是把该规则下这个人的所有行加起来 —— 周期累计的上一窗口
  // 也有行,加起来会显示一个早就作废的数字(而且只多不少,玩家会以为快达标了)。
  const progressBy = new Map<string, { count: number; amountCents: bigint }>();
  if (userId) {
    const chal = usable.filter((p) => p.spec.spec.progress);
    if (chal.length > 0) {
      const rows = await prisma.promoProgress.findMany({
        where: { tenantId, userId, ruleId: { in: chal.map((p) => p.rule.id) } },
        select: { ruleId: true, windowKey: true, count: true, amountCents: true },
      });
      for (const p of chal) {
        const wk = windowKeyOf(p.spec.spec.progress!, now, offsetMin);
        const row = rows.find((r) => r.ruleId === p.rule.id && r.windowKey === wk);
        if (row) progressBy.set(p.rule.id, { count: row.count, amountCents: row.amountCents });
      }
    }
  }

  // ── 总量闸:这个玩家还参加得了吗(批 3)────────────────────────────────
  // **只为声明了闸的规则查**(绝大多数活动没配,零开销),而且必须按**真实 userId**
  // 取「已参与过没有」—— 拿「新玩家」的视角算会把老玩家的卡片误标成「名额已满」。
  // 不接这一段的形态是卡片照写「去充值」,玩家充完一分没拿到,而页面一切正常。
  const capRules = usable.flatMap((p) => {
    const caps = capsFromLimits(p.spec.spec.limits);
    return caps ? [{ id: p.rule.id, caps }] : [];
  });
  const capBy = capRules.length
    ? await playerCapBlocks(tenantId, userId ?? '', capRules, offsetMin, now)
    : new Map<string, CapBlock>();

  // ── 报名事实(2026-09-13 报名制)──────────────────────────────────────
  // **只为要求报名的活动查**(绝大多数活动没配,零开销)。游客没有 userId ——
  // 一律当没报名,卡片显示「参与活动」,点了引导登录(不静默失败)。
  const optInRuleIds = usable.filter((p) => requiresOptIn(p.spec.spec)).map((p) => p.rule.id);
  const enrollments = userId && optInRuleIds.length
    ? await enrollmentsOf(prisma, tenantId, userId, optInRuleIds)
    : null;

  // ── 发放申请(批 3,人工审核 / 申请制)──────────────────────────────────
  // **只为要审核的活动查**(绝大多数活动没配,零开销)。游客没有 userId —— 一律当没申请,
  // 卡片显示「申请领取」,点了引导登录(不静默失败,与报名那颗按钮同一条口径)。
  const reviewRuleIds = usable.filter((p) => requiresReview(p.spec.spec)).map((p) => p.rule.id);
  const applications = userId && reviewRuleIds.length
    ? await applicationsOf(tenantId, userId, reviewRuleIds)
    : null;

  // ── 分类 / 场馆的**名字**(批 3)────────────────────────────────────────
  // 条款里写的是运营选的那个分类/场馆,而配置里存的是 key。不把名字喂进去的话,
  // 玩家会在活动条款上读到 `venue-live` 这种内部标识 —— 与「玩家文案不指方位」
  // 同一条判据:给玩家的话里不许出现只有我们看得懂的东西。
  // **只在真有活动用到时才取**(两份都是按租户缓存的读,但零需求时一次都不该发)。
  const scopeNames: ScopeNames = usable.some((p) => needsGameScope(p.spec.spec.conditions))
    ? {
      categories: Object.fromEntries(
        [...(await loadCategoryMaps(tenantId)).byKey].map(([k, c]) => [k, c.label]),
      ),
      venues: await venueNameMap(tenantId),
    }
    : {};

  const unmet = userId
    ? await unmetConditionRules(tenantId, userId, usable.map((p) => ({ id: p.rule.id, spec: p.spec.spec })), now, offsetMin)
    : new Set<string>();

  return sort(usable.map((p) => {
    // 取基数的键 **必须与 `sweepBasisFor` 写进去的那个同源**(`sweepBasisKey`)——
    // 两处各拼一次字符串的形态是「算了但取不到」,表现为卡片上基数恒为空,零报错。
    const basisKey = p.spec.spec.trigger.kind === 'sweep'
      ? sweepBasisKey(p.spec.spec.trigger.population, p.spec.spec.trigger.period)
      : null;
    const app = applications?.get(p.rule.id) ?? null;
    const enrolledAt = enrollments?.enrolledAt(p.rule.id) ?? null;
    return ruleToPromo(p.rule, p.spec.spec, now, countBy.get(p.rule.id) ?? 0, (basisKey ? basis.get(basisKey) ?? null : null), progressBy.get(p.rule.id) ?? null, capBy.get(p.rule.id) ?? null, scopeNames, offsetMin, !userId, enrolledAt,
      // BigInt 不进接口(JSON 精度)—— 与 terms 里的金额同一条口径。
      app ? { id: app.id, status: app.status, amountCents: app.amountCents.toString() } : null,
      unsettledPeriodNote(p.spec.spec, now, offsetMin, enrolledAt), unmet.has(p.rule.id));
  }));
}

/**
 * 哪几条活动的**写明的**玩家条件,这个玩家此刻不满足(X23)。不透露的条件不参与 —— 见 `promoConditionDisclosure`。
 * **只为真配了这类条件的活动查**(绝大多数活动没配,零开销)。
 *
 * 比较只走 `conditionsMet`;取数按这条活动将来**由哪条发放路径判**来选,用那条路径自己的取数函数与窗口:
 *   · 事件触发 → `accountStateFor`,无窗口(`promoExecutor`);
 *   · 申请制 → `accountStateFor` + 被申请的那一期,即上一期(`promoApplications.selfApplyQuote`)——
 *     于是「你目前不符合」⇔ 现在点申请会被拒;
 *   · 其余周期结算 → 批量版 `accountStatesFor` + 本期起点至今(`promoSweepExecutor`)。
 *     ⚠️ 不许换成单人版:批量版不给「距上次充值 / 登录天数」,那类条件在定时结算里恒不满足、一分不发,
 *     换成单人版就成了「页面报预计、实际不发」。
 */
async function unmetConditionRules(
  tenantId: string, userId: string, rules: ReadonlyArray<{ id: string; spec: RuleSpec }>, now: Date, tzOffsetMin: number,
): Promise<Set<string>> {
  const out = new Set<string>();
  const players = new Map<number, PlayerContext | undefined>();
  const states = new Map<string, AccountState | undefined>();
  for (const { id, spec } of rules) {
    const conditions = toldPlayerConditions(spec.conditions);
    if (conditions.length === 0) continue;
    const period = spec.trigger.kind === 'sweep' ? spec.trigger.period : null;
    const selfApply = period !== null && allowsSelfApply(spec);
    const window = period === null ? undefined
      : selfApply ? previousPeriodTz(period, now, tzOffsetMin)
        : { start: currentPeriodTz(period, now, tzOffsetMin).start, end: now };
    const asOf = selfApply && window ? window.end : now;
    if (!players.has(asOf.getTime())) {
      players.set(asOf.getTime(), (await playerContextsFor(tenantId, [userId], asOf)).get(userId));
    }
    const key = `${selfApply}:${period}`;
    if (needsAccountState(conditions) && !states.has(key)) {
      states.set(key, period !== null && !selfApply
        ? (await accountStatesFor(tenantId, [userId], window)).get(userId)
        : await accountStateFor(tenantId, userId, window));
    }
    if (!conditionsMet(conditions, {
      eventVersion: 1, asOf, player: players.get(asOf.getTime()), accountState: states.get(key),
    })) out.add(id);
  }
  return out;
}

/** 玩家页上「本期你的基数是多少」:本结算期起点(`currentPeriodTz`)到此刻。
 *
 *  键是 `{population}:{period}`,**每个组合只算一次**。
 *  ⚠️ **键里的人群不能省**(2026-09-20):同为 WEEKLY 的净亏活动与净存款活动
 *  会共用同一个键,后算的那个把先算的覆盖掉 —— 表现是达标活动的卡片上
 *  显示着净亏损的数字,零报错。
 *
 *  两种基数都**复用结算用的那个聚合函数**(`netLossByUser` / `netDepositByUser`),
 *  绝不在这里重造 —— 重造的形态是「玩家看到的预估与真发的数不一样」。
 *  作用域都收到这一个玩家上(批六:全租户聚合完再取自己那一行是打库放大器)。 */
export function sweepBasisKey(population: string, period: string): string {
  return `${population}:${period === 'DAILY' ? 'DAILY' : period === 'MONTHLY' ? 'MONTHLY' : 'WEEKLY'}`;
}

async function sweepBasisFor(
  tenantId: string, userId: string,
  sweeps: ReadonlyArray<{ population: string; period: string }>, now: Date,
): Promise<Map<string, bigint>> {
  const out = new Map<string, bigint>();
  const tz = await reportTzOf(tenantId); // 每个租户一次,不进循环
  const seen = new Set<string>();
  for (const sw of sweeps) {
    const key = sweepBasisKey(sw.population, sw.period);
    if (seen.has(key)) continue;
    seen.add(key);
    const [population, period] = key.split(':');
    const { start } = currentPeriodTz(period, now, tz);
    const rows = population === 'netDeposit'
      ? await netDepositByUser(tenantId, start, now, { userId })
      : await netLossByUser(tenantId, start, now, { userId });
    const v = rows.get(userId) ?? 0n;
    out.set(key, v > 0n ? v : 0n);
  }
  return out;
}

/** 排序:可参与 → 进行中 → 已参与 → 已结束(灰显在尾部,用户拍板)。 */
function sort(list: PlayerPromotion[]): PlayerPromotion[] {
  // 「发完了」排在「已参与」前面:前者玩家还可能想再看看条款、等明天,
  // 后者是他已经拿到手的,信息价值最低。
  // `enrollable` 排 **0**:它是唯一「不动手就永远拿不到」的一档,最该被先看见
  // (2026-09-13 报名制,PRD §3.5b)。**这里是 `Record<PromoState, …>`,
  // 所以加状态时它会编译报错 —— 那是好事,别改成 `Record<string, …>`。**
  // `applicable` 与 `enrollable` 同排 0:两者都是「不动手就永远拿不到」。
  // `reviewing` 排在 `running` 后面 —— 钱在路上,玩家这一刻做不了任何事。
  const rank: Record<PromoState, number> = {
    enrollable: 0, applicable: 0, available: 1, running: 2, reviewing: 3, outside: 4, full: 5, participated: 6,
  };
  return [...list].sort((a, b) => rank[a.state] - rank[b.state]);
}

/** 首页促销角标:**与列表同一判定**(plan §12 P2-7 的修复)。只数玩家点进去真能参与的。 */
export async function countPlayerPromotions(tenantId: string): Promise<number> {
  const list = await listPlayerPromotions(tenantId, null);
  // **`enrollable` 要数上**(2026-09-13,PRD §3.5b)。角标回答的是「有没有我能参加的活动」,
  // 而「等你点一下就能参加」正是最该提醒的一档;漏掉它的话,报名制活动在首页完全看不见,
  // 而这里是 `filter` 不是 `Record<PromoState,…>` —— 漏了**不会编译报错、也没有测试**。
  // **`applicable` 也要数上**(批 3,与 `enrollable` 同一条理由:「等你点一下就能参加」
  // 正是最该提醒的一档)。`reviewing` **不数** —— 那一档玩家这一刻做不了任何事,
  // 数进去会让角标常年不归零。
  return list.filter((p) => p.state === 'available' || p.state === 'running' || p.state === 'enrollable' || p.state === 'applicable').length;
}

/**
 * 奖金来源显示名(C6 读侧修复之一):执行器发的 grant `sourceType='promo'`,
 * 老的 SOURCE_LABEL 没这一档 → 回落 campaignName,而**纯新建规则没有来源活动,会显示空**。
 * 按 BonusGrant 的 (sourceRef=orderId) ↔ RewardGrant.sourceMeta.orderId 反查 ruleId → displayName。
 */
export async function promoRuleNamesForGrants(
  tenantId: string, userId: string,
  grants: Array<{ sourceType: string | null; sourceRef: string | null }>,
): Promise<Map<string, string>> {
  const refs = grants.filter((g) => g.sourceType === 'promo' && g.sourceRef).map((g) => g.sourceRef!);
  if (refs.length === 0) return new Map();
  const rgs = await prisma.rewardGrant.findMany({
    where: { tenantId, userId, sourceType: 'promo', ruleId: { not: null } },
    select: { ruleId: true, sourceMeta: true },
    orderBy: { createdAt: 'desc' }, take: 200,
  });
  const refToRule = new Map<string, string>();
  for (const rg of rgs) {
    const orderId = (rg.sourceMeta as Record<string, unknown> | null)?.orderId;
    if (typeof orderId === 'string' && refs.includes(orderId) && rg.ruleId) refToRule.set(orderId, rg.ruleId);
  }
  if (refToRule.size === 0) return new Map();
  const rules = await prisma.promoRule.findMany({
    where: { tenantId, id: { in: [...new Set(refToRule.values())] } },
    select: { id: true, displayName: true },
  });
  const nameOf = new Map(rules.map((r) => [r.id, r.displayName]));
  const out = new Map<string, string>();
  for (const [ref, ruleId] of refToRule) {
    const name = nameOf.get(ruleId);
    if (name) out.set(ref, name);
  }
  return out;
}

/**
 * **草稿的玩家侧预览**(2026-08-09,AI 建活动 D 段)。
 *
 * 运营在后台把一条活动配完,最后一步该看的是「玩家会读到什么」——
 * 后台三面全绿而玩家页三句话全错,这件事 2026-08-01 真的发生过一次
 * (投注类活动被渲染成充值奖励:说充值额、说「每人 1 次」、按钮写「去充值」)。
 *
 * 三条实现口径:
 * ① **必须走 `ruleToPromo`**,与玩家页同一个翻译函数。预览自己拼一遍 terms 的形态是
 *    「预览写对、玩家页写错」—— 那比没有预览更糟,因为运营刚刚亲眼确认过。
 * ② **零 IO、不落库**:草稿还没保存,这里只是把 spec 翻一遍。
 * ③ 用**没有本人数据**的口径(未登录玩家视角):限领次数 0、返现基数 null、进度 null。
 *    玩家条件的条款照出(与玩家页同一份),「你目前不符合」不出 —— 没有指定玩家。
 *    「本期不参与结算」那一句也不算:这里拿不到租户时区,按 0 时区算会说错。
 *    预览的是「这张卡长什么样」,不是「某个人看到什么」—— 后者要指定玩家,而那是另一件事。
 */
export function previewPlayerPromotion(
  spec: RuleSpec, displayName: string, now = new Date(),
): { promo: PlayerPromotion; hidden: string | null } {
  // 玩家页会把这两类整条滤掉。预览必须**说出来**而不是照样画一张卡 ——
  // 画出来的形态是运营以为玩家看得到,而活动页上根本没有它。
  if (spec.trigger.kind === 'invocation') {
    return {
      promo: previewCard(spec, displayName, now),
      hidden: '手动发放的活动不会出现在玩家活动页上 —— 它由运营点一下才发,玩家没有可参与的动作。',
    };
  }
  if (windowEnded(spec, now)) {
    return {
      promo: previewCard(spec, displayName, now),
      hidden: '结束时间已经过了,这条活动不会出现在玩家活动页上(已结束的活动不进列表)。',
    };
  }
  return { promo: previewCard(spec, displayName, now), hidden: null };
}

function previewCard(spec: RuleSpec, displayName: string, now: Date): PlayerPromotion {
  // 造一行**只用于翻译**的假规则:`ruleToPromo` 只读 id / displayName / description。
  // 直接把 spec 传给一个新写的翻译函数才是危险的做法(那就是第二份文案)。
  const fake = { id: 'preview', displayName, description: null } as unknown as PromoRule;
  return ruleToPromo(fake, spec, now, 0, null, null);
}
