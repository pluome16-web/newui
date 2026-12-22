// 营销活动**积木台**的判定层(PRD `2026-09-11-promo-block-builder` 批 1)。
//
// ── 这个文件回答两件事 ───────────────────────────────────────────────────────
//   ① 一条活动配置(DSL)长成**积木图**是什么样(`decompileSpec`)
//   ② 一张积木图**编译回**配置是什么样(`compileGraph`)
// 两者必须**无损互转**:`compileGraph(decompileSpec(s)) 深等于 s`。守卫拿仓库里全部
// 夹具 spec 逐条跑这条断言(`test/promoBlocks.test.ts`)。
//
// ── 为什么不是「模板 + 反解」────────────────────────────────────────────────
// 上一版用 11 个模板 `build(params)` 生成配置、`paramsOf(spec)` 反解回参数,而反解要求
// **逐字节相等**。结果是任何模板表达不了的东西(目标人群、多动作、没做成控件的条件字段)
// 一旦进了配置,编辑页就认不出、整条退化成 JSON —— 2026-09-11 实跑证实:四种模板只要
// 设了目标人群,`paramsOf` 一律返回 null。
// 积木图是配置的**同构表示**而不是它的一个子集,所以不存在「表达不了」这一档:
// 每一个 DSL 构造都有恰好一块积木或一个底栏项负责,守卫按 DSL 路径逐条钉。
//
// ── 零 server-only、零 prisma、零 node: ────────────────────────────────────
// 面板与画布是客户端组件,而 `promoRules.ts` 的依赖链上有 `node:crypto`(打包面守卫会
// 当场拦下,那道守卫是一次生产停机换来的)。所以本文件**不 import `promoRules`** ——
// 连 type-only 也不引(守卫按 `from '...'` 取模块说明符,不区分是不是类型)。
// DSL 的形状在这里是**结构镜像**,两边一致由「编译产物必须过 `parseRuleSpec`」的
// 行为断言钉住,不是靠类型共享。
//
// ── 本文件**不是**准入闸 ───────────────────────────────────────────────────
// `graphIssues` 只是给运营的**预检**(说人话、能定位到哪一块)。唯一准入闸仍然是
// 服务端的 `parseRuleSpec`:积木台、AI、以后任何入口都从那一道门过。预检与 zod 若有
// 分歧,以 zod 为准 —— 预检漏判只会让人多点一次保存,预检自己放行不代表能存进去。

import { ALL_NETWORK_SPECS } from './networkSpec';
import type { LimitPeriod } from './promoLimitPeriods';
import { PROVIDER_CAPS } from './providerCapabilities';
import { DEFAULT_REVIEW_DAYS, WAGER_BASIS_OPTIONS } from './promoWithdrawalSpec';
import {
  CONDITION_FIELD_META, ACTION_PARAM_META, SPEC_FIELD_META,
  CONDITION_GROUP_OF, CONDITION_GROUPS, CONDITION_OPS_OF, conditionOptionsOf,
  WAGERING_BASIS_OPTIONS, WAGERING_SCOPE_OPTIONS, LIMIT_PERIOD_OPTIONS, BOOST_KIND_OPTIONS,
  LIMIT_SCOPE_OPTIONS,
  SWEEP_PERIOD_OPTIONS, POPULATION_OPTIONS, minBasisHint, BUDGET_MODE_OPTIONS, CONDITION_OPS,
  type OptionMeta,
} from './specFieldMeta';
import { WEEKDAY_LABELS, scheduleText, type Weekday } from './promoDailyWindow';
import { capSummaryText, type CapSpec } from './promoCapSpec';
import { DEFAULT_BOOST_DAYS } from './promoBoostSpec';
import { CONDITION_FIELDS } from './promoFields';
import { isSinceLastField, sinceLastReject, type SinceLastTrigger } from './promoSinceLastSpec';
// 限领「按谁算」的值集与口径(批 1)。**零 import 的叶子**,与 zod / 执行器共用一份 ——
// 这里手抄一份的形态是「面板让你勾、保存时被弹回来」。
import {
  LIMIT_SCOPES, DEFAULT_IDENTITY_SIGNALS, identitySignalsOf, IDENTITY_SIGNAL_WORD,
  type LimitScope, type IdentitySignal,
} from './promoLimitScope';
import { MECHANICS, PROGRESS_KINDS, supportsStreak, type ProgressKind } from './promoProgress';
import { PLAYS } from './lotteryRules';
import { formatUsdCents, CURRENCIES, ACCOUNT_CURRENCY } from './money';
import { ALL_DEPOSIT_TOKENS } from './networkSpec';
import { windowDays } from './promoWindowDays';

// ─────────────────────────────────────────────────────────────────────────────
// 一、轨道
// ─────────────────────────────────────────────────────────────────────────────

export const LANE_KEYS = ['trigger', 'cond', 'task', 'reward', 'withdraw'] as const;
export type LaneKey = (typeof LANE_KEYS)[number];

export interface LaneMeta {
  key: LaneKey;
  label: string;
  /** 轨道名下面那行小字 —— 说清**数量约束**,运营才知道为什么拖不进去。 */
  rule: string;
  /** 最多几块;null = 不限。0 = 本批未开放(画布画出来但不收积木)。 */
  max: number | null;
  /** 本批开不开放。**未开放的轨道也要画出来**:留一条看得见的空轨道比藏起来好 ——
   *  藏起来的话,运营会以为「出款条件」这件事这个系统压根不管。 */
  open: boolean;
  /**
   * 同一种积木能不能放两块。
   *
   * **只有条件轨允许**(`gte` + `lte` 组成一个区间是正常写法)。别的轨道放两块同类
   * 都是错的:两条「时间锁」会互相盖住(判定只看最长的那条,另一条永远清不掉),
   * 两块「人工稽核」会让同一笔提现被标两次。
   */
  uniqueTypes: boolean;
}

/**
 * 五条轨道的顺序 = **运营脑子里的那句话**(2026-09-20 PO 定,方案 A):
 *
 *   「**什么时候触发** → **面向哪些用户 / 满足什么条件** → 要不要先完成任务 →
 *     **发多少奖励** → **要不要打码、打码规则是什么、要不要人工稽核**」
 *
 * ⚠️ **这个顺序是产品决定,不是实现细节** —— 左侧积木清单直接按本数组渲染
 * (`PromoBuilder` 的 `LANES.map`),所以改这里会同时改轨道和清单两处。
 *
 * **PO 当时问的是「面向哪些用户」能不能单独排在最前面。** 没有那么做,理由写在这:
 * 「面向谁」(VIP 等级 / 国家 / 账号状态 / 注册天数…)与「满足什么条件」(充值额 / 投注额…)
 * 在引擎里是**同一件事** —— 都是 `conditions` 数组里的一条,同时满足才发。
 * 拆成两条轨道要改的不止界面:AI 知识卡、回读、确认页、存量活动的积木图都得跟着动,
 * 而收益只是「读起来更像一句话」。**拆的方案是 B,PO 2026-09-20 选了 A。**
 */
export const LANES: readonly LaneMeta[] = [
  { key: 'trigger', label: '触发', rule: '恰好 1 块 · 活动什么时候启动', max: 1, open: true, uniqueTypes: true },
  { key: 'cond', label: '条件', rule: '0 块或多块 · 多块 = 同时满足', max: null, open: true, uniqueTypes: false },
  { key: 'task', label: '任务', rule: '最多 1 块 · 只在「每注结算」下', max: 1, open: true, uniqueTypes: true },
  { key: 'reward', label: '奖励', rule: '恰好 1 块 · 发什么、发多少', max: 1, open: true, uniqueTypes: true },
  // 2026-09-11(批 2)开放。**不放 = 与今天完全一致**:参与者的提现走平常规则。
  // 批 4(2026-09-19)加第四块「先充一笔」,上限跟着从 3 改成 4 ——
  // **不改的话第四块永远拖不进去**,而报错会说「最多 3 块」,运营只会以为系统坏了。
  { key: 'withdraw', label: '出款', rule: '0 到 4 块 · 不放 = 提现走平常规则', max: 4, open: true, uniqueTypes: true },
];

/**
 * 轨道表的按键索引。**用 `Record<LaneKey, …>` 而不是 `find` + 抛错** ——
 * 少一条轨道时 typecheck 当场红,而不是等到运行时抛一个运营看不懂的异常。
 * (本仓库的判据:业务拒绝要抛 `DomainError` 的子类;而这里根本不该有运行时失败。)
 */
const LANE_BY_KEY: Record<LaneKey, LaneMeta> = Object.fromEntries(
  LANES.map((l) => [l.key, l]),
) as Record<LaneKey, LaneMeta>;

export function laneMeta(key: LaneKey): LaneMeta {
  return LANE_BY_KEY[key];
}

// ─────────────────────────────────────────────────────────────────────────────
// 二、游戏清单(从 `promoTemplates` 搬来,那个文件随本批退役)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 投注类活动能选的游戏。**故意是常量 + 守卫,不是 import 游戏注册表** ——
 * `src/games/registry` 会拉进 `provablyFair`(node:crypto),进客户端包会炸。
 * 防漂移交给 `test/promoBetTrigger.test.ts`:与注册表的 code 集合不一致即红。
 *
 * **为什么没有三方游戏**:`bet.settled` 只有自研引擎与彩票逐注两个 emit 源,
 * 三方(PP / cryptogame / EliteHubz)发的是 `bet.placed` / `round.settled` ——
 * 三方的注根本不会触发。列出来就是「能配但永不生效」,比不支持更糟。
 * (批 4 接三方触发时,这份清单跟着 `round.settled` 一起扩。)
 */
export const BET_TRIGGER_GAMES: readonly OptionMeta[] = [
  { value: 'dice', label: '骰子 Dice' },
  { value: 'limbo', label: '登高 Limbo' },
  { value: 'coinflip', label: '抛硬币 Coinflip' },
  { value: 'plinko', label: '弹珠 Plinko' },
];

/** 六合彩玩法 → 活动可选的游戏码。**从判定引擎的玩法表派生,不手抄** ——
 *  计量码是 `hk6:<play>`,抄错一个字母的后果是条件永远不命中、零报错。 */
const HK6_GAMES: readonly OptionMeta[] = PLAYS.map((p) => ({ value: `hk6:${p.code}`, label: `六合彩 · ${p.label}` }));

/** 不看输赢的玩法(活跃天 / 累计 / 里程碑)可选全部自研 + 彩票。 */
export const CHALLENGE_ALL_GAMES: readonly OptionMeta[] = [...BET_TRIGGER_GAMES, ...HK6_GAMES];

/**
 * 「游戏」条件这一格能选哪些游戏 —— **按触发口径分叉**(批 4a,2026-09-12)。
 *
 * · 每注结算 → 自研 4 款 + 六合彩玩法(与批 1 一致)
 * · 每局结算 → **该租户真正上架的三方游戏**,由调用方从目录取好传进来
 *
 * 三方那一半为什么不能像自研那样写成常量:自研游戏是代码里的引擎,清单是代码事实;
 * 三方是**租户自己上架的目录**,写死的形态是「租户新上架的游戏在活动里永远选不到」。
 * 取不到目录时返回空数组 —— **不回落到自研清单**:那会让运营在三方活动里选到
 * 一个永远不会触发它的自研游戏,配得出来、零报错、一分不发。
 */
/**
 * 充值网络(链)的可选项(批 3,2026-09-12)。**从 `networkSpec` 派生,不手抄** ——
 * 手抄的清单每加一条链就旧一次,而旧了的表现是「新链在活动里永远选不到」。
 *
 * **为什么不放在 `specFieldMeta`**:那个文件是**零依赖叶子模块**(客户端组件直接引它),
 * 文件头把这条写成了硬约束。往里加 import 当场就会破坏那个契约,
 * 而它存在的理由是一次生产停机(`node:` 内置模块打不进浏览器包)。
 *
 * 测试网也列出来:`ALLOW_TESTNET_DEPOSITS` 开着的实例上那些链是真能收币的,
 * 不列反而会让人以为配不了。
 */
/** 厂商的展示名。**只在这里写一份** —— 别处要用就引它,不要再抄。 */
const PROVIDER_LABEL: Record<string, string> = {
  cryptogame: 'CryptoGame',
  elitehubz: 'EliteHubz',
};

/**
 * 游戏厂商的可选项(批 3,2026-09-12)。**从 `PROVIDER_CAPS` 派生,不手抄** ——
 * 接第三家供应商时那张表要改,而手抄的这份不会跟着改,表现是新厂商在活动里永远选不到。
 *
 * `inhouse` 那一档不在 `PROVIDER_CAPS` 里(它不是「供应商」),但它是投注事件里
 * 真实存在的一个取值,所以显式补在前面 —— 不补的话运营圈不到自研游戏。
 */
export const GAME_PROVIDER_OPTIONS: readonly OptionMeta[] = [
  { value: 'inhouse', label: '自研游戏与六合彩' },
  ...Object.keys(PROVIDER_CAPS).sort().map((k) => ({ value: k, label: PROVIDER_LABEL[k] ?? k })),
];

export const DEPOSIT_NETWORK_OPTIONS: readonly OptionMeta[] = ALL_NETWORK_SPECS
  .map((n) => ({ value: String(n.network), label: n.isTestnet ? `${n.label}(测试网)` : n.label }));

/**
 * 充值币种的可选项(批 3)。**从两张事实源派生,不手抄**:
 * 加密币来自 `ALL_DEPOSIT_TOKENS`(链上代币登记表推出来的),法币来自 `CURRENCIES`
 * 里 `kind: 'fiat'` 且不是记账币种的那些。
 *
 * ⚠️ **记账币种 USD 要排除掉** —— 玩家不会「充 USD」,它是站点内部的记账刻度。
 * 列出来的形态是运营配了一个永远判不满足的条件,而且他会以为自己配对了。
 */
export const DEPOSIT_CURRENCY_OPTIONS: readonly OptionMeta[] = [
  ...ALL_DEPOSIT_TOKENS.map((code) => ({ value: code, label: `${CURRENCIES[code]?.name ?? code}(${code})` })),
  ...Object.values(CURRENCIES)
    .filter((c) => c.kind === 'fiat' && c.code !== ACCOUNT_CURRENCY)
    .map((c) => ({ value: c.code, label: `${c.name}(${c.code})` })),
];

/**
 * **一个条件字段的可选项,只有这一处**(批 3 收口)。
 *
 * 收之前这段 `field === 'event.game' ? … : field === 'event.network' ? …` 的链子
 * 在这个文件里有**三份**(表单控件 / 新块初值 / 摘要措辞)。加一个字段就要改三处,
 * 而漏掉任何一处都不会红:漏了表单那份是「选不了」,漏了摘要那份是「摘要里显示裸 key」。
 * 批 3 加分类与场馆时正撞上这件事,所以先收口再加。
 *
 * ⚠️ **摘要那一处历来拿不到 `ctx`**(它只有一块积木),所以三方游戏名在摘要里
 * 会回落成游戏码 —— 这是既有取舍,收口时**原样保留**:`ctx` 缺省时游戏那一格
 * 给自研常量,与收口前逐字节同行为。
 */
export function conditionOptionsFor(
  field: string,
  trigger: string | null,
  ctx?: BlockCtx,
): readonly OptionMeta[] | undefined {
  if (field === 'event.game') return ctx ? gameOptionsFor(trigger, ctx.providerGames) : CHALLENGE_ALL_GAMES;
  if (field === 'event.network') return DEPOSIT_NETWORK_OPTIONS;
  if (field === 'event.currency') return DEPOSIT_CURRENCY_OPTIONS;
  if (field === 'event.provider') return GAME_PROVIDER_OPTIONS;
  // 分类与场馆是**租户自己的数据**,没有静态清单可给 —— 取不到就返回 undefined,
  // 控件退回文本框(运营还能手填 key),而不是给一个空下拉让他以为「一个也没有」。
  if (field === 'event.category') return ctx?.categories;
  if (field === 'event.venue') return ctx?.venues;
  return conditionOptionsOf(field);
}

export function gameOptionsFor(
  trigger: string | null,
  providerGames?: readonly OptionMeta[],
): readonly OptionMeta[] {
  if (trigger === 'trigger.round') return providerGames ?? [];
  return CHALLENGE_ALL_GAMES;
}

/** 能做「连赢 / 连输」的游戏:**「中」必须等价于「赚钱」**(判定单源 `supportsStreak`)。
 *  弹珠因此被排除 —— 它弹进 0.2 倍的槽也算中,连赢活动配上去等于每注都中。 */
export const CHALLENGE_STREAK_GAMES: readonly OptionMeta[] = CHALLENGE_ALL_GAMES.filter((g) => supportsStreak(g.value));

// ─────────────────────────────────────────────────────────────────────────────
// 三、积木与积木图
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 一块积木的**来历**,决定它在画布上的颜色。
 *  · `filled` 运营亲手填的(蓝)
 *  · `stated` AI 摆的,且**核对到运营原话**(绿)
 *  · `guess`  AI 补的,运营没说过 —— **要他点一下头**(黄)
 *
 * 这三档是 2026-08-09「AI 填的每一项都要单独点头」那条判据换了载体:
 * 判据没变(原话没说的不算他定的),变的是从一张清单变成画布上的一块。
 */
export type BlockState = 'filled' | 'stated' | 'guess';

export interface TierRow { minCents: number; bonusCents: number }
export type BlockValue = string | number | boolean | null | readonly (string | number)[] | readonly TierRow[];

export interface Block {
  /** 画布内的临时 id,**不进配置**。 */
  id: string;
  type: string;
  values: Record<string, BlockValue>;
  state: BlockState;
  /** `guess` 时:AI 替运营补了哪几项(字段的运营措辞,直接显示给人看)。 */
  guessed: readonly string[];
}

/**
 * 底栏。**不做成积木**是因为它们恒定各一项(时间只有一段、预算只有一个数),
 * 做成积木会让「没放这块」与「不限」长得一样 —— 而「不限预算」与「没配预算」
 * 在本项目里是两件事:后者 fail-closed,启用了一分不发。
 *
 * `null` 一律表示**配置里没有这个键**,不是「填了 0」:
 *  · `perUserMax = null`   → `limits: {}`(不限次)
 *  · `perUserPeriod = null` → `perUser` 里没有 `period` 键(存量 spec 的形状,不许补默认值)
 */
export interface Globals {
  startsAt: string | null;
  endsAt: string | null;
  perUserMax: number | null;
  // 批 3 起含 `month`。**引事实源,不手抄**(`promoLimitPeriods` 那条链干净:
  // 它只到 `rebate` → `gamePlane`,全是纯层,打包面守卫放行)。
  perUserPeriod: LimitPeriod | null;
  /** 限领**按谁算**(批 1)。`null` = 配置里没有这个键(= 按账号,存量 spec 的形状)。
   *  ⚠️ 不许补默认值:写 `scope: 'account'` 会让所有存量活动的内容指纹漂一次,
   *  而指纹一漂,没动过的活动全被标成「改过了」(与 `perUserPeriod` 同一条口径)。 */
  perUserScope: LimitScope | null;
  /** identity 档认哪几条关联边。`null` = 配置里没有这个键(= 只认提现地址)。 */
  perUserIdentitySignals: readonly IdentitySignal[] | null;
  /** 每天的哪一段(租户本地分钟数)。**两个都为 null = 不限时段**;`from > to` 是跨夜,
   *  判定单源 `promoDailyWindow.inDailyWindow`,这里一个字都不判。 */
  dailyFromMin: number | null;
  dailyToMin: number | null;
  /** 每周的哪几天(0=周日)。**null 与空数组都表示不限** —— 判定侧同口径
   *  (`inSchedule` 把空数组视为不限,不是「一天都不发」)。 */
  weekdays: readonly Weekday[] | null;
  /** 总量闸(批 3)。三项各自可省;**金额与全 spec 一样是最小单位整数字符串**,
   *  不在界面上转 number(金额红线)。`null` = 配置里没有这个键。 */
  dailyCapCents: string | null;
  totalUsers: number | null;
  totalGrants: number | null;
  /** **每人每日金额上限**(2026-09-20)。与上面那个 `dailyCapCents` 只差两个字、
   *  管的是两件事:那个是整条活动今天最多发多少,这个是**一个人**今天最多拿多少。
   *  `null` = 配置里没有这个键(= 不限)。 */
  perUserDailyCapCents: string | null;
  /** **能不能与其他活动叠加**(2026-09-20)。默认 `false` = 一笔充值只命中一条活动。
   *  ⚠️ **`false` 时整个 `stackable` 键不写进 spec** —— 与 `optIn` / `review` 同一条口径:
   *  写成 `stackable: false` 会改变存量活动 parse 后的形状、让内容指纹漂,
   *  而指纹一漂,所有没动过的活动都会被当成「改过了」。 */
  stackable: boolean;
  /** 报名制(2026-09-13):要不要玩家自己点「参与活动」。
   *  **`false` 时整个 `optIn` 键不写进 spec** —— 写成 `optIn: undefined` 或空对象都会
   *  改变存量活动 parse 后的形状、让内容指纹漂;而指纹一漂,所有没动过的活动都会被
   *  当成「改过了」。编译侧见 `compileGraph`。 */
  optIn: boolean;
  /** 发放前人工审核(批 3,PRD 2026-09-18 §3.3C):算出来的钱要人点过才发。
   *  **`false` 时整个 `review` 键不写进 spec**(与 `optIn` 同一条口径:写成空对象会让
   *  存量活动的内容指纹漂)。 */
  review: boolean;
  /** 申请制:由**玩家**在活动页点「申请领取」发起,而不是由系统按周期算出名单发起。
   *  **只在 `review` 为真时有意义** —— 编译时不写 `review` 的话这一项没人读(假配置面),
   *  所以 UI 侧把它做成 `review` 下面的子选项。 */
  reviewSelfApply: boolean;
  budgetKind: 'rule' | 'campaign';
  budgetMode: 'strict' | 'soft';
  budgetCampaignId: string | null;
}

export interface RuleGraph {
  /** **一个扁平数组,不按轨道分桶** —— 顺序承重:条件与动作在配置里是数组,
   *  重排积木就该重排数组,分桶会让「哪个在前」丢掉一次。 */
  blocks: Block[];
  globals: Globals;
}

export function emptyGlobals(): Globals {
  return {
    startsAt: null, endsAt: null,
    perUserMax: null, perUserPeriod: null, perUserScope: null, perUserIdentitySignals: null,
    dailyFromMin: null, dailyToMin: null, weekdays: null,
    dailyCapCents: null, totalUsers: null, totalGrants: null,
    perUserDailyCapCents: null,
    // 叠加默认关 —— 「一笔充值只发一条活动」是此前成文的既定决定,
    // 默认开会让线上所有在跑的充值活动当场变成可叠加(一笔充值发出好几笔奖金)。
    stackable: false,
    optIn: false, // 默认关 —— 默认开会让线上所有在跑的活动对所有人当场停发
    // 审核同样默认关:默认开会让线上在跑的活动当场停止自动发放,全部积到人工队列里。
    review: false, reviewSelfApply: false,
    budgetKind: 'rule', budgetMode: 'strict', budgetCampaignId: null,
  };
}

export function emptyGraph(): RuleGraph {
  return { blocks: [], globals: emptyGlobals() };
}

export function blocksIn(g: RuleGraph, lane: LaneKey): Block[] {
  return g.blocks.filter((b) => blockDef(b.type)?.lane === lane);
}

/** 当前触发块的积木类型(没有触发块 = null)。很多判定都要问这一句。 */
export function triggerTypeOf(g: RuleGraph): string | null {
  return blocksIn(g, 'trigger')[0]?.type ?? null;
}

// ─────────────────────────────────────────────────────────────────────────────
// 四、字段
// ─────────────────────────────────────────────────────────────────────────────

export type FieldKind =
  | 'enum'        // 单选
  | 'multi'       // 多选(配置里是数组)
  | 'op'          // 比较方式(条件专用,选项按字段收窄)
  | 'int'         // 整数
  | 'percent'     // 百分比(整数)
  | 'moneyStr'    // 金额,配置里是**最小单位字符串**(公式里的金额)
  | 'moneyNum'    // 金额,配置里是**最小单位整数**(条件里的金额)
  | 'text'
  | 'tiers'       // 分档表
  | 'percents';   // 逐笔比例

export interface BlockFieldDef {
  key: string;
  label: string;
  kind: FieldKind;
  options?: readonly OptionMeta[];
  hint?: string;
  suffix?: string;
  /** 留空 = 配置里**没有这个键**(不是 0、不是空串)。 */
  optional?: boolean;
  min?: number;
  max?: number;
}

export interface BlockDef {
  type: string;
  lane: LaneKey;
  label: string;
  /** 面板里的分组(只有条件轨用)。 */
  group?: string;
  icon: string;
  hint?: string;
  /** 只在这些触发下可用;省略 = 任何触发下都能放。 */
  triggers?: readonly string[];
}

export const TRIGGER_TYPES = [
  'trigger.deposit', 'trigger.bet', 'trigger.round', 'trigger.sweep', 'trigger.manual',
  // 账户类(批 4,2026-09-19):注册 / 当日首次登录 / 绑定收款地址。
  'trigger.register', 'trigger.login', 'trigger.bindWallet',
] as const;

/** 触发积木 → `promoSinceLastSpec` 那张表的键。与 `compileTrigger` 编译出来的是同一个触发(单测逐块比对保存校验)。 */
const SINCE_LAST_TRIGGER_OF: Record<(typeof TRIGGER_TYPES)[number], SinceLastTrigger> = {
  'trigger.deposit': 'deposit.credited', 'trigger.bet': 'bet.settled', 'trigger.round': 'round.settled',
  'trigger.sweep': 'sweep', 'trigger.manual': 'invocation',
  'trigger.register': 'user.registered', 'trigger.login': 'user.login', 'trigger.bindWallet': 'wallet.bound',
};

/** 条件积木的类型名 = `cond:` + DSL 字段名。**一一对应,不另起名字** —— 另起一套名字
 *  就要维护一张映射表,而那张表漏一行的形态是「面板里有这块、存进去字段名不对」。 */
export function condType(field: string): string { return `cond:${field}`; }
export function taskType(kind: ProgressKind): string { return `task:${kind}`; }

const TRIGGER_DEFS: readonly BlockDef[] = [
  { type: 'trigger.deposit', lane: 'trigger', label: '充值到账', icon: '⇩', hint: '玩家每一笔充值入账时评估这条活动' },
  { type: 'trigger.bet', lane: 'trigger', label: '每注结算', icon: '◎', hint: '玩家每一注结算时评估。只覆盖自研游戏与六合彩 —— 三方游戏的注不触发,那要用「每局结算」' },
  // 批 4a(2026-09-12):三方游戏**不发逐注事件**(契约里逐注数据恒为 null),
  // 它发的是整局。所以三方是单独一档触发,不是「每注结算」的一个开关 ——
  // 做成开关的话,存量的每注活动会被动扩面到三方,那是静默的资金行为变更。
  { type: 'trigger.round', lane: 'trigger', label: '每局结算', icon: '⊞', hint: '玩家在三方游戏每结束一局时评估。条件按整局算(本局总投注、本局派彩),三方不提供逐注数据' },
  { type: 'trigger.sweep', lane: 'trigger', label: '周期结算', icon: '↻', hint: '按日或按周批量结算,人群来自该周期的净亏损' },
  { type: 'trigger.manual', lane: 'trigger', label: '运营手动', icon: '✎', hint: '不自动发,由运营在后台指定玩家逐个发' },
  // ── 账户类三块(批 4,2026-09-19)────────────────────────────────────────────
  // 三块分开而不是一块带下拉:玩家读到的行动完全不同(注册 / 每天来一次 / 去绑地址),
  // 而积木台的整个设计前提是「一块积木 = 一句人话」。
  { type: 'trigger.register', lane: 'trigger', label: '注册成功', icon: '☆', hint: '玩家注册成功时评估。每人只算一次 —— 补发、重投都不会再发第二笔' },
  {
    type: 'trigger.login', lane: 'trigger', label: '当日首次登录', icon: '☀',
    // 这句话要说清「一天一次」是**结构性**的,不是靠限领次数 —— 运营会问
    // 「那我要不要再设个每人每天 1 次」,答案是不用(设了也只是又一道同向的闸)。
    hint: '玩家每天第一次登录时发一次。按你站点的时区分天,当天再登录不会重复发',
  },
  { type: 'trigger.bindWallet', lane: 'trigger', label: '绑定收款地址', icon: '⛓', hint: '玩家在地址簿绑定收款地址时评估。每人只算一次 —— 解绑再绑不会再发' },
];

// ⚠️ **这两份是 `promoRules.EVENT_FIELDS_BY_TRIGGER` 的手抄副本,而且只能是手抄的。**
// 本文件要进客户端包(积木面板),而 `promoRules` 的依赖链上有 `node:crypto` ——
// 直接引会让 `next build` 失败(打包面守卫当场拦下,那道守卫是一次生产停机换来的)。
// 代价是抄一份必然漂,而漂了的形态是**面板让你放进去、保存时才被弹回来**。
// `test/promoBlocks.test.ts` ⑭ 逐字段比对两份,漂了就红 —— 加字段时两处同批。
/** 充值事件提供的字段。 */
const DEPOSIT_EVENT_FIELDS = ['event.usdCents', 'event.depositIndex', 'event.depositIndexToday', 'event.method', 'event.network', 'event.currency'];
/** 账户类三型各自提供的字段(批 4)。**一型一格**,不像投注那样两型共用一套 ——
 *  三件事的载荷完全不同,合成一张表会让「绑定送」也能配「经推广注册」。 */
const ACCOUNT_EVENT_FIELDS: Readonly<Record<string, string>> = {
  'event.referred': 'trigger.register',
  'event.twoFactor': 'trigger.login',
  'event.addressFamily': 'trigger.bindWallet',
};
/** 投注事件提供的字段(逐注与整局同一套,见批 4a)。 */
const BET_EVENT_FIELDS = [
  'event.betUsdCents', 'event.win', 'event.game', 'event.multiplier', 'event.provider',
  // 批 3:分类与场馆。载荷里没有,由执行器按 `event.game` 查目录解析 —— 但**归属维度与
  // 上面那几个一样只属投注触发**,所以在这张表里的位置没有区别。
  'event.category', 'event.venue',
];

const CONDITION_DEFS: readonly BlockDef[] = CONDITION_FIELDS.map((field) => {
  const meta = CONDITION_FIELD_META[field];
  return {
    type: condType(field),
    lane: 'cond' as LaneKey,
    label: meta.label,
    group: CONDITION_GROUP_OF[field],
    icon: field.startsWith('event.') ? '◆' : '●',
    hint: meta.hint,
    // 事件字段只能配在提供它的那个触发下 —— 与 zod 的归属校验同一条判据。
    // 写错的规则会「永远判不满足、静默不发」,所以面板直接不让放。
    triggers: DEPOSIT_EVENT_FIELDS.includes(field) ? ['trigger.deposit']
      : BET_EVENT_FIELDS.includes(field) ? ['trigger.bet', 'trigger.round']
      // 账户类三型各只属一个触发(批 4)。
      : ACCOUNT_EVENT_FIELDS[field] ? [ACCOUNT_EVENT_FIELDS[field]]
      // ── 两个**与触发方式绑死的 `player.*` 字段**(批 1)。与 zod 的 superRefine 同一条判据:
      //    · 「本期提过款」的窗口 = 本次结算周期,只有周期结算有这个量;
      //    · 「以前充过值」在充值到账那一刻恒为真(这笔已经入账),配上去等于没配。
      //    **面板直接不让放**,而不是让运营填完保存时被弹回来 —— 那样错误指向的是一个
      //    他本来就不该被问的字段(与「打码基准在投注触发下不给控件」同一条)。
      : field === 'player.hasWithdrawnInWindow' ? ['trigger.sweep']
      // 「以前充过值」在**充值到账**那一刻恒为真,所以只排除那一块;其余触发都能用 ——
      // 注册送体验金最常配的正是它(「没充过值的才送」)。清单**从 `TRIGGER_TYPES` 派生**,
      // 不手写:手写的那一份在批 4 加三块触发时必然漏,而漏掉的表现是
      // 「这个字段在注册活动里拖不进去」,运营只会以为系统坏了。
      : field === 'player.depositedEver' ? TRIGGER_TYPES.filter((t) => t !== 'trigger.deposit')
      // 「距上次充值 / 登录天数」(X24):与保存校验问同一张表。
      : isSinceLastField(field) ? TRIGGER_TYPES.filter((t) => sinceLastReject(field, SINCE_LAST_TRIGGER_OF[t]) === null)
      : undefined,
  };
});

const TASK_DEFS: readonly BlockDef[] = PROGRESS_KINDS.map((kind) => ({
  type: taskType(kind),
  lane: 'task' as LaneKey,
  label: MECHANICS[kind].label,
  icon: '◈',
  hint: MECHANICS[kind].summary,
  // 带进度的活动只能由投注结算触发 —— 别的触发没有逐注事实,进度永远停在 0。
  triggers: ['trigger.bet'],
}));

const REWARD_DEFS: readonly BlockDef[] = [
  { type: 'reward.bonus', lane: 'reward', label: '锁定奖金', icon: '▣', hint: '发到奖金账户,打码达标后才转成可提现余额' },
  {
    type: 'reward.cash', lane: 'reward', label: '免打码现金', icon: '▢',
    hint: '直接进可提现余额。只能用在周期结算与运营手动上 —— 充值与投注奖励一律须打码',
    // ⚠️ **2026-09-19 起免打码现金不再限触发**(红线①′ 撤销,PO 拍板)。
    // 原来是 `['trigger.sweep', 'trigger.manual']` —— 只有周期结算与运营手动放得进去。
    // 改成不限之后,积木台上它对所有触发都可拖;放不放得进去由 zod 说了算,
    // 而 zod 那条判定已经删了(`promoRules.ts` 那段勘误)。
    // **两处必须同时改**:积木限制没跟着放开的话,运营在界面上拖不进去,
    // 而手写 JSON 与 AI 都配得出来 —— 那是「同一件事两套口径」。
    triggers: undefined,
  },
  {
    // 批 4b。**它今天不发钱** —— 提示语第一句就说这个,否则运营会按「发一笔 $1000」读。
    type: 'reward.boost', lane: 'reward', label: '费率加成额度', icon: '◈',
    hint: '今天不发钱:把这个玩家今后的返水/返佣比例调高,额外多给的钱累计到你设的额度就结束',
  },
];

/**
 * 出款条件(2026-09-11,批 2)。**三块的性质完全不同**,所以是三块而不是一块带枚举:
 *   · 人工稽核 —— **不挡提现**,只是让这期间的提现进人工队列
 *   · 打码倍数 / 时间锁 —— 硬挡
 * 合成一块的话,「又要稽核又要打码」这种最常见的组合就摆不出来。
 */
/**
 * 出款轨道四块的顺序 = **运营脑子里那句话的后半段**(2026-09-20 PO 定,方案 A):
 *   「…发多少奖励 → **要不要打码 → 打码规则是什么 → 要不要人工稽核**」
 *
 * ⚠️ **原来是「人工稽核」排第一**,与这句话正好反过来 —— 运营先看到最重的那道闸,
 * 而他心里的顺序是先想清楚钱怎么解锁、最后才决定要不要加人看一眼。
 * **顺序就是清单渲染的顺序**(`paletteFor` 按本数组给出),所以这不是排版偏好,
 * 是运营读到的第一印象。
 */
const WITHDRAW_DEFS: readonly BlockDef[] = [
  {
    type: 'withdraw.wagering', lane: 'withdraw', label: '打码倍数', icon: '×',
    hint: '投注没打够就提不了。与奖金自己的打码是两回事:那个管「奖金能不能变成余额」,这个管「钱能不能提走」',
  },
  {
    type: 'withdraw.timeLock', lane: 'withdraw', label: '时间锁', icon: '◷',
    hint: '拿到奖励后这段时间内提不了现。期间可以正常游戏,余额不受影响',
  },
  {
    // 批 4(2026-09-19):**注册送体验金的主防线**。按身份限次对注册类几乎无效
    // (小号没提过款、没有提现地址,只剩 IP 那一维而它默认关着),
    // 而「没充过值就带不走」是结构性的。
    type: 'withdraw.depositFirst', lane: 'withdraw', label: '先充一笔', icon: '⇩',
    hint: '没完成过充值就提不了现。送体验金、注册礼这类活动靠它防薅 —— 玩家真充了一笔就自动解除',
    // **充值到账触发下不给这块**:那一刻他必然刚充过值,这条义务建出来当场就满足
    // (zod 也拒)。清单从 `TRIGGER_TYPES` 派生,不手写 —— 手写的会在下次加触发时漏。
    triggers: TRIGGER_TYPES.filter((t) => t !== 'trigger.deposit'),
  },
  {
    // **排在最后是有意的**(2026-09-20,见本组顶部):它是四块里最重的一道 ——
    // 其余三块都是「钱自己会解锁」,只有这块要人去点。运营该在想清楚前三样之后再决定要不要它。
    type: 'withdraw.review', lane: 'withdraw', label: '人工稽核', icon: '⚑',
    hint: '拿到这笔奖励之后的一段时间里,这个玩家的每笔提现都进人工队列。不挡提现 —— 只是要人看一眼再放款',
  },
];

const ALL_DEFS: readonly BlockDef[] = [...TRIGGER_DEFS, ...CONDITION_DEFS, ...TASK_DEFS, ...REWARD_DEFS, ...WITHDRAW_DEFS];
const DEF_BY_TYPE = new Map(ALL_DEFS.map((d) => [d.type, d]));

export function blockDef(type: string): BlockDef | undefined { return DEF_BY_TYPE.get(type); }
export function allBlockDefs(): readonly BlockDef[] { return ALL_DEFS; }

/** 面板:某条轨道下的积木,按分组排好。 */
export function paletteFor(lane: LaneKey): Array<{ group: string | null; items: readonly BlockDef[] }> {
  const defs = ALL_DEFS.filter((d) => d.lane === lane);
  if (lane !== 'cond') return [{ group: null, items: defs }];
  return CONDITION_GROUPS
    .map((g) => ({ group: g as string | null, items: defs.filter((d) => d.group === g) }))
    .filter((x) => x.items.length > 0);
}

/**
 * 这块积木现在能不能放进去。**不能放时必须说得出为什么** —— 灰着不说话的控件,
 * 运营的结论是「这个系统坏了」(2026-09-11 用户看原型第一句话就是这个)。
 */
export function availability(type: string, g: RuleGraph): { ok: true } | { ok: false; why: string } {
  const def = blockDef(type);
  if (!def) return { ok: false, why: '未知积木' };
  const lane = laneMeta(def.lane);
  if (!lane.open) return { ok: false, why: `「${lane.label}」轨道${lane.rule.includes('批 2') ? '批 2 才开放' : '本批未开放'}` };

  if (def.triggers) {
    const t = triggerTypeOf(g);
    if (!t) return { ok: false, why: '先放一块触发积木,才知道这一块适不适用' };
    if (!def.triggers.includes(t)) {
      // 这两个字段说得出具体原因,就不用「只在……触发下可用」那句笼统的(X24)—— 与保存被拒时同一句。
      const field = type.slice(condType('').length);
      const reason = isSinceLastField(field) ? sinceLastReject(field, SINCE_LAST_TRIGGER_OF[t as (typeof TRIGGER_TYPES)[number]]) : null;
      if (reason) return { ok: false, why: reason };
      const names = def.triggers.map((x) => blockDef(x)?.label ?? x).join(' / ');
      return { ok: false, why: `只在「${names}」触发下可用` };
    }
  }
  // **触发是「换」不是「加」**(2026-09-11 实机撞到):已经有一块触发时再点另一块,
  // 运营的意图是换触发方式 —— 回他一句「最多 1 块,先删掉现有的那块」等于把一个
  // 完全正常的动作说成越界。放行,由调用方做替换(并把换完放不下的积木当场移走)。
  if (lane.max != null && def.lane !== 'trigger') {
    const have = blocksIn(g, def.lane).length;
    if (have >= lane.max) {
      return { ok: false, why: `「${lane.label}」最多 ${lane.max} 块,先删掉现有的那块` };
    }
  }
  // 同一种积木放两块:**只有条件轨允许**(`gte` + `lte` 组成一个区间是正常写法)。
  // 别的轨道放两块同类都是错的:两条「时间锁」会互相盖住(判定只看挡得住的那条,
  // 另一条永远清不掉),两块「人工稽核」会让同一笔提现被标两次。
  if (lane.uniqueTypes && g.blocks.some((b) => b.type === type)) {
    return { ok: false, why: `「${def.label}」已经放过一块了` };
  }
  return { ok: true };
}

/** 这块积木要填的字段(随已填的值变:公式换一档,后面的字段跟着换)。 */
/**
 * 积木面板要用、但**不属于这条规则**的外部事实(批 4a)。
 * 目前只有一样:该租户上架的三方游戏清单(「每局结算」下的游戏条件靠它出选项)。
 * 收成一个可选参数而不是模块级变量 —— 模块级可变状态会让这一层不再是纯的,
 * 两个租户的后台跑在同一个进程里时还会串。
 */
export interface BlockCtx {
  providerGames?: readonly OptionMeta[];
  /** 该租户的一级游戏分类(批 3:`event.category` 的选项)。 */
  categories?: readonly OptionMeta[];
  /** 该租户的场馆行(批 3:`event.venue` 的选项)。与返水/打码看到的是同一批行。 */
  venues?: readonly OptionMeta[];
}

export function fieldsOf(block: Block, g: RuleGraph, ctx?: BlockCtx): readonly BlockFieldDef[] {
  const type = block.type;
  if (type === 'trigger.sweep') {
    return [
      // 「按什么圈人」**必须是一个可见的格子**(2026-09-20)。此前它在编译时被写死成
      // `netLoss` —— 引擎支持两种人群而运营只配得出一种,那就是假配置面
      // (盘点 I-5:没有积木 = 运营配不出来)。
      { key: 'population', label: SPEC_FIELD_META['trigger.population'].label, kind: 'enum', options: POPULATION_OPTIONS },
      { key: 'period', label: SPEC_FIELD_META['trigger.period'].label, kind: 'enum', options: SWEEP_PERIOD_OPTIONS },
      {
        key: 'minBasisCents', label: SPEC_FIELD_META['trigger.minBasisCents'].label, kind: 'moneyStr',
        // **提示随人群变**:写死「净亏损低于这个数…」的话,选了净存款之后那句话是反的,
        // 而运营只会照着它填。判定单源 `minBasisHint`,后台与积木台共用。
        hint: minBasisHint(String(block.values.population ?? '')), optional: true,
      },
    ];
  }
  if (type.startsWith('trigger.')) return [];

  if (type.startsWith('cond:')) {
    const field = type.slice(5);
    const ops = CONDITION_OPS_OF[field] ?? ['eq'];
    const opField: BlockFieldDef = {
      key: 'op', label: '比较方式', kind: 'op',
      options: CONDITION_OPS.filter((o) => ops.includes(o.value)).map((o) =>
        // 标签只有 tags 这一处不一样:求值端拿数组用 `some` 比,所以 eq 的语义是「含有」。
        field === 'player.tags'
          ? { value: o.value, label: o.value === 'eq' ? '含有' : o.value === 'ne' ? '不含' : '含有其中之一' }
          : o),
    };
    return [opField, conditionValueField(field, String(block.values.op ?? ops[0]), triggerTypeOf(g), ctx)];
  }

  if (type.startsWith('task:')) {
    const kind = type.slice(5) as ProgressKind;
    const meta = MECHANICS[kind];
    const out: BlockFieldDef[] = [{
      key: 'target', label: '达标目标', kind: 'int', suffix: meta.unitLabel || undefined,
      min: meta.targetMin, max: meta.targetMax, hint: meta.summary,
    }];
    // period / basis **只有周期累计用**(`checkProgressSpec` 也只对它校验这两项)。
    // 别的机制放出来就是假配置面:填了没人读。
    if (kind === 'periodSum') {
      out.push({ key: 'period', label: '累计窗口', kind: 'enum', options: PROGRESS_PERIOD_OPTIONS });
      out.push({ key: 'basis', label: '累计口径', kind: 'enum', options: PROGRESS_BASIS_OPTIONS });
    }
    return out;
  }

  if (type === 'withdraw.review') {
    return [{
      key: 'days', label: '义务期', kind: 'int', suffix: '天', min: 1, max: 365,
      hint: '拿到奖励后这么多天内,这个玩家的提现都要人工稽核。到期自动解除',
    }];
  }
  if (type === 'withdraw.wagering') {
    return [
      {
        key: 'basis', label: '按什么算', kind: 'enum',
        options: WAGER_BASIS_OPTIONS.map((o) => ({ value: o.value, label: o.label })),
        // 「充值 + 奖励」只有充值触发算得出来(zod 挡着),所以别的触发下只给一档。
        hint: triggerTypeOf(g) === 'trigger.deposit'
          ? undefined
          : '这类活动没有充值上下文,只能按奖励金额算',
      },
      { key: 'multiplier', label: '倍数', kind: 'int', suffix: '倍', min: 1, max: 100, hint: '要打够「基数 × 倍数」才能提现' },
    ];
  }
  if (type === 'withdraw.timeLock') {
    return [{ key: 'hours', label: '锁多久', kind: 'int', suffix: '小时', min: 1, max: 8760 }];
  }
  // 「先充一笔」**没有参数**(批 4):「一笔」就是一笔。给一个「几笔」的输入框会让
  // 运营以为自己在设一个风控阈值,而它是一道资格闸;真要「累计充值满 $X」,
  // 那是另一块积木(拒绝话术与解除时机都不一样),不是往这块里塞字段。
  if (type === 'withdraw.depositFirst') return [];
  if (type === 'reward.boost') {
    return [
      { key: 'boostKind', label: ACTION_PARAM_META.boostKind.label, kind: 'enum', options: BOOST_KIND_OPTIONS },
      // **额度就是金额公式那一套**(固定 / 比例 / 分档 / 递减)—— 运营一样会想配
      // 「按充值额的 10% 给额度」。另起一个字段的话四种公式要各实现一遍。
      { key: 'formula', label: '额度怎么算', kind: 'enum', options: formulaOptionsFor(g) },
      ...formulaFields(String(block.values.formula ?? 'fixed')),
      { key: 'boostBps', label: ACTION_PARAM_META.boostBps.label, kind: 'int', suffix: '‱', min: 1, hint: ACTION_PARAM_META.boostBps.hint },
      { key: 'boostDays', label: ACTION_PARAM_META.boostDays.label, kind: 'int', suffix: '天', min: 1, max: 3650, optional: true, hint: ACTION_PARAM_META.boostDays.hint },
    ];
  }
  if (type === 'reward.bonus' || type === 'reward.cash') {
    const out: BlockFieldDef[] = [
      { key: 'formula', label: SPEC_FIELD_META['amount.kind'].label, kind: 'enum', options: formulaOptionsFor(g) },
      ...formulaFields(String(block.values.formula ?? 'fixed')),
    ];
    if (type === 'reward.bonus') {
      out.push(
        { key: 'wageringMultiplier', label: ACTION_PARAM_META.wageringMultiplier.label, kind: 'int', suffix: '倍', min: 1, hint: ACTION_PARAM_META.wageringMultiplier.hint },
        ...(wageringBasisEditable(g)
          ? [{ key: 'wageringBasis', label: ACTION_PARAM_META.wageringBasis.label, kind: 'enum' as FieldKind, options: WAGERING_BASIS_OPTIONS }]
          : []),
        { key: 'wageringScope', label: ACTION_PARAM_META.wageringScope.label, kind: 'enum', options: WAGERING_SCOPE_OPTIONS },
        { key: 'expiryDays', label: ACTION_PARAM_META.expiryDays.label, kind: 'int', suffix: '天', min: 1, max: 3650, hint: ACTION_PARAM_META.expiryDays.hint },
        { key: 'maxConvertCents', label: ACTION_PARAM_META.maxConvertCents.label, kind: 'moneyStr', optional: true, hint: ACTION_PARAM_META.maxConvertCents.hint },
      );
    }
    return out;
  }
  return [];
}

const PROGRESS_PERIOD_OPTIONS: readonly OptionMeta[] = [
  { value: 'day', label: '当天' }, { value: 'week', label: '当周' }, { value: 'month', label: '当月' },
];
const PROGRESS_BASIS_OPTIONS: readonly OptionMeta[] = [
  { value: 'amount', label: '按投注金额' }, { value: 'count', label: '按投注次数' },
];

/**
 * 打码基准**能不能改**。
 *
 * 投注触发与手动发放下,zod 只放行 `BONUS` —— 没有充值上下文,别的基数会把打码算成 0,
 * 也就是一份写着「10 倍打码」的配置实际发的是免打码现金(#220 / 地基批 1 两次同型事故)。
 * 所以那两种触发下**不给这个控件**,而不是给了再拒:给了再拒的形态是运营填完才被弹回来,
 * 而错误指向的是一个他本来就不该被问的字段。
 */
function wageringBasisEditable(g: RuleGraph): boolean {
  return triggerTypeOf(g) === 'trigger.deposit';
}

/** 金额公式能选哪几档:`tiered` / `ladder` 的基数写死在充值上,别的触发下选不了。 */
function formulaOptionsFor(g: RuleGraph): readonly OptionMeta[] {
  const t = triggerTypeOf(g);
  // **账户类只有「固定金额」一档**(批 4):注册 / 登录 / 绑定事件里**没有金额** ——
  // 「按比例」要一个基数(充值额或投注额),而那两个字段都不属于这三型,
  // zod 的归属校验会拒。给出来的形态是运营填完比例、点保存被弹回来,
  // 而错误指向的是一个他本来就不该被问的字段(与「打码基准在投注触发下不给控件」同一条)。
  if (t === 'trigger.register' || t === 'trigger.login' || t === 'trigger.bindWallet') {
    return [{ value: 'fixed', label: '固定金额' }];
  }
  const base: OptionMeta[] = [
    { value: 'fixed', label: '固定金额' },
    { value: 'percentOf', label: '按比例(必须封顶)' },
  ];
  if (t === 'trigger.deposit') {
    base.push({ value: 'tiered', label: '按充值金额分档' }, { value: 'ladder', label: '按第几笔递减' });
  }
  return base;
}

/** 比例的基数字段:充值触发按充值额,投注触发按投注额。**由触发唯一决定**,不给运营选 ——
 *  选错的形态是「取不到基数,金额算成 0」,而 zod 只会说「基数不属于这个事件」。 */
export function percentBasisFor(g: RuleGraph): 'event.usdCents' | 'event.betUsdCents' {
  const t = triggerTypeOf(g);
  return t === 'trigger.bet' || t === 'trigger.round' ? 'event.betUsdCents' : 'event.usdCents';
}

function formulaFields(kind: string): BlockFieldDef[] {
  switch (kind) {
    case 'fixed':
      return [{ key: 'amountCents', label: SPEC_FIELD_META['amount.amountCents'].label, kind: 'moneyStr' }];
    case 'percentOf':
      return [
        { key: 'percent', label: SPEC_FIELD_META['amount.percent'].label, kind: 'percent', min: 0, max: 1000 },
        {
          key: 'capCents', label: SPEC_FIELD_META['amount.capCents'].label, kind: 'moneyStr',
          // **必填**:没有封顶的比例是经济荒谬面(继承旧 PERCENT 强制 maxBonus 的铁律)。
          hint: SPEC_FIELD_META['amount.capCents'].hint,
        },
      ];
    case 'tiered':
      return [{ key: 'tiers', label: SPEC_FIELD_META['amount.tiers'].label, kind: 'tiers', hint: '充值满某个金额送固定奖金;按满足的最高一档发' }];
    case 'ladder':
      return [
        { key: 'percents', label: SPEC_FIELD_META['amount.percents'].label, kind: 'percents', hint: '第 1 笔用第 1 个比例,第 2 笔用第 2 个,以此类推;超出个数的不发' },
        { key: 'capCents', label: SPEC_FIELD_META['amount.capCents'].label, kind: 'moneyStr', optional: true },
      ];
    default:
      return [];
  }
}

/** 条件的「值」控件:形态由字段的值类型决定,`in` 时换成多选。 */
function conditionValueField(field: string, op: string, trigger: string | null, ctx?: BlockCtx): BlockFieldDef {
  const meta = CONDITION_FIELD_META[field];
  const opts = conditionOptionsFor(field, trigger, ctx);
  if (op === 'in') {
    return { key: 'value', label: `${meta.label}(可多选)`, kind: 'multi', options: opts, hint: meta.hint };
  }
  if (opts) return { key: 'value', label: meta.label, kind: 'enum', options: opts, hint: meta.hint };
  if (meta.kind === 'money') return { key: 'value', label: meta.label, kind: 'moneyNum', hint: meta.hint };
  if (meta.kind === 'count' || meta.kind === 'percent') {
    return { key: 'value', label: meta.label, kind: 'int', suffix: meta.suffix, hint: meta.hint };
  }
  return { key: 'value', label: meta.label, kind: 'text', hint: meta.hint };
}

/** 新拖进来的一块积木的初值。**不猜金额**:金额留空,由运营填 —— 猜出来的金额会被
 *  当成「系统建议」,而这个系统没有资格建议发多少钱。 */
export function defaultValues(type: string): Record<string, BlockValue> {
  // 默认仍是「按净亏损 + 每周」—— 与加这个格子之前逐字等价,存量活动打开不变形。
  if (type === 'trigger.sweep') return { population: 'netLoss', period: 'WEEKLY', minBasisCents: '' };
  if (type.startsWith('cond:')) {
    const field = type.slice(5);
    const op = (CONDITION_OPS_OF[field] ?? ['eq'])[0];
    // **游戏这一格一律留空,不猜**(批 4a):清单按触发口径分叉,
    // 猜一个出来在另一种口径下就是错的(「每局结算」下猜出个自研骰子,配得出来永不触发)。
    // 留空会显示成「还没填」,那是诚实的状态,与「不猜金额」同一条理由。
    if (field === 'event.game') return { op, value: op === 'in' ? [] : '' };
    // 分类与场馆同理**一律留空**:清单是租户自己的数据,这一层拿不到,
    // 猜一个出来就是错的(而且它长得像「系统建议」)。
    if (field === 'event.category' || field === 'event.venue') return { op, value: op === 'in' ? [] : '' };
    const opts = conditionOptionsFor(field, null);
    if (op === 'in') return { op, value: [] };
    // 是非题(`event.win` 与批 1 的三个账户状态字段)也走这一支:下拉的值是**字符串**
    // `'true'`/`'false'`,由 `compileCondition` 按字段的 `kind === 'bool'` 转回布尔。
    // ⚠️ 这里原来下面还有一行 `if (field === 'event.win') return { op, value: true }` ——
    // 它**不可达**(上面这个 `if (opts)` 先返回了),而它想修的正是「字符串进了配置、
    // 求值恒不命中」那个缺陷。2026-09-18 把修法挪到编译那一处(唯一的收口点)并删掉它:
    // 留着一行读起来像另一条分支、实际不参与判定的代码,会让下一个人改错地方还以为改对了
    // (与 `promoExecutor.effectForBet` 那条「没有兜底」同一条判据)。
    if (opts) return { op, value: opts[0].value };
    return { op, value: '' };
  }
  if (type.startsWith('task:')) {
    const kind = type.slice(5) as ProgressKind;
    const base: Record<string, BlockValue> = { target: '' };
    if (kind === 'periodSum') { base.period = 'week'; base.basis = 'amount'; }
    return base;
  }
  if (type === 'reward.bonus') {
    return {
      formula: 'fixed', amountCents: '',
      wageringMultiplier: '', wageringBasis: 'BONUS', wageringScope: 'GAME_PLANE',
      // **默认「不限」而不是留空**:DSL 里这个字段是「必填但可为 null」——
      // 只有「不限」与「一个数」两种状态,没有第三种「还没填」。
      // 默认给空串的话,预检说「都齐了」而服务端拒收(2026-09-11 实机撞到:
      // 运营把每一块都填完、右栏显示 0 项待补,点保存被弹回来)。
      // 它是运营的一个决定,所以摆在积木脸上说出来,而不是悄悄替他定。
      expiryDays: '', maxConvertCents: null,
    };
  }
  if (type === 'reward.cash') return { formula: 'fixed', amountCents: '' };
  // 加成:**比例与额度都留空,不猜** —— 两者都直接决定多给多少钱,
  // 而这个系统没有资格建议发多少(与上面「不猜金额」同一条)。
  // 止期给默认值是另一回事:它是「多久作废」,保守方向明确,且 DSL 省略即 90 天。
  if (type === 'reward.boost') return { boostKind: 'rebate', formula: 'fixed', amountCents: '', boostBps: '', boostDays: '' };
  // 出款条件:**都给一个保守的默认值**,但每一项都摆在积木脸上让运营看见 ——
  // 它们直接决定玩家能不能把钱提走,不该是个没人做过的决定。
  if (type === 'withdraw.review') return { days: DEFAULT_REVIEW_DAYS };
  if (type === 'withdraw.wagering') return { basis: 'BONUS', multiplier: '' };
  if (type === 'withdraw.timeLock') return { hours: '' };
  if (type === 'withdraw.depositFirst') return {};
  return {};
}

// ─────────────────────────────────────────────────────────────────────────────
// 五、编译:积木图 → 配置
// ─────────────────────────────────────────────────────────────────────────────

const isBlank = (v: BlockValue | undefined): boolean => v === undefined || v === null || v === '';

/** 金额:界面收的是「分」的字符串,配置里也是字符串(DSL 的 `cents` 就是这个形状)。 */
function centsStr(v: BlockValue | undefined): string {
  return isBlank(v) ? '' : String(v);
}
function intOf(v: BlockValue | undefined): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : NaN;
}

/**
 * 积木图 → 配置。
 *
 * **不做校验,也不补默认值**:缺的就让它缺(`''` / `NaN` 会被 `parseRuleSpec` 拒),
 * 补默认值的形态是「运营没填,系统替他发了一个数」。唯一的准入闸是服务端那道 zod。
 */
export function compileGraph(g: RuleGraph): Record<string, unknown> {
  const spec: Record<string, unknown> = {
    trigger: compileTrigger(g),
    window: compileWindow(g.globals),
    conditions: blocksIn(g, 'cond').map(compileCondition),
    actions: blocksIn(g, 'reward').map((b) => compileAction(b, g)),
    limits: compileLimits(g.globals),
    budgetRef: compileBudgetRef(g.globals),
  };
  // **勾上了才写这个键**。没勾就整个不出现 —— 写 `optIn: undefined`/`{}` 都会让
  // 存量活动的 spec 形状变化、内容指纹跟着漂,而那会把一批没动过的活动标成「改过了」。
  if (g.globals.optIn) spec.optIn = {};
  // 同上:**勾了才写这个键**。而 `selfApply` 只在 `review` 为真时写 —— 单独写它的话
  // 会产生一份「玩家能申请、但发放不需要审核」的配置,而那种形状没有任何代码会读。
  if (g.globals.review) spec.review = g.globals.reviewSelfApply ? { selfApply: true } : {};
  const task = blocksIn(g, 'task')[0];
  if (task) spec.progress = compileProgress(task);
  const withdrawal = compileWithdrawal(g);
  if (withdrawal) spec.withdrawal = withdrawal;
  return spec;
}

/** 出款条件:三块各自可选;一块都没有就整个不写这一段(zod 也拒空对象)。 */
function compileWithdrawal(g: RuleGraph): Record<string, unknown> | null {
  const blocks = blocksIn(g, 'withdraw');
  if (blocks.length === 0) return null;
  const out: Record<string, unknown> = {};
  for (const b of blocks) {
    if (b.type === 'withdraw.review') out.review = { days: intOf(b.values.days) };
    else if (b.type === 'withdraw.wagering') out.wagering = { basis: b.values.basis, multiplier: intOf(b.values.multiplier) };
    else if (b.type === 'withdraw.timeLock') out.timeLock = { hours: intOf(b.values.hours) };
    // 空对象是有意的(与 `optIn` 同一先例):这一档没有参数。
    else if (b.type === 'withdraw.depositFirst') out.depositFirst = {};
  }
  return Object.keys(out).length > 0 ? out : null;
}

function compileTrigger(g: RuleGraph): Record<string, unknown> {
  const b = blocksIn(g, 'trigger')[0];
  switch (b?.type) {
    case 'trigger.deposit': return { kind: 'event', event: 'deposit.credited' };
    case 'trigger.bet': return { kind: 'event', event: 'bet.settled' };
    case 'trigger.round': return { kind: 'event', event: 'round.settled' };
    case 'trigger.manual': return { kind: 'invocation' };
    case 'trigger.register': return { kind: 'event', event: 'user.registered' };
    case 'trigger.login': return { kind: 'event', event: 'user.login' };
    case 'trigger.bindWallet': return { kind: 'event', event: 'wallet.bound' };
    case 'trigger.sweep': {
      // ⚠️ **人群取自积木,不再写死 `netLoss`**(2026-09-20)。写死的时候引擎支持两种
      // 而运营只配得出一种;更隐蔽的是**反编译回来会对不上**(存量 netDeposit 的 spec
      // 打开是积木、一保存就被改回 netLoss,静默改掉一条在跑的活动的发钱口径)。
      const out: Record<string, unknown> = { kind: 'sweep', population: b.values.population, period: b.values.period };
      // 留空 = **配置里没有这个键**,不是 0。0 会让「不设门槛」与「门槛 0 元」长得一样,
      // 而后者在存量 spec 里不存在 —— 补出来就是一次无意义的版本变更。
      if (!isBlank(b.values.minBasisCents)) out.minBasisCents = centsStr(b.values.minBasisCents);
      return out;
    }
    // 没放触发块:给一个**不合法**的形状,让 zod 去说那句话。这里不许兜底成某个默认触发。
    default: return {};
  }
}

/**
 * 条件积木 → DSL 的一条 `conditions[i]`。
 *
 * ⚠️ **是非题要把 `'true'`/`'false'` 转回布尔**(2026-09-18 批 1 查出的真缺陷)。
 * 下拉控件的值只能是字符串,而求值端 `looseEq(true, 'true')` 走的是 `a === b` ——
 * **恒为 false**。所以在批 1 之前,运营在积木台上配出来的「这一注是否中奖 = 中奖」
 * 是一条**永不命中**的条件:活动静默不发,而 zod 放行(`value` 的联合里有 `z.string()`)、
 * typecheck 不看字符串、仓库里所有夹具都是**手写的布尔** —— 往返守卫于是永远看不到
 * 运营真正走的那条路(`defaultValues` → 字符串 → 编译)。
 *
 * 判定按 `CONDITION_FIELD_META[field].kind === 'bool'` 走,**不是按字段名逐个列** ——
 * 批 1 一次加了三个是非题字段,列名字的写法必然漏。
 * `defaultValues` 里那句 `if (field === 'event.win') return { op, value: true }`
 * 是**不可达**的(上面 `if (opts)` 先返回了),它就是当初想修这件事没修成的痕迹。
 */
function compileCondition(b: Block): Record<string, unknown> {
  const field = b.type.slice(5);
  return { field, op: b.values.op, value: conditionValueFor(field, b.values.value) };
}

/**
 * 条件值落进配置前的**唯一收口**:把控件形态的值转成 DSL 要的类型。
 *
 * ⚠️ **两类都要转,而且理由不同**(2026-09-18 批 1;数同类换来的):
 *
 * ① **是非题**(`event.win` 与批 1 的三个账户状态字段)—— 这是一个**已经兑现的缺陷**。
 *    下拉控件的值只能是字符串,而求值端 `looseEq(true, 'true')` 走 `a === b`、**恒为 false**,
 *    所以运营在积木台上配出来的「这一注是否中奖 = 中奖」是一条**永不命中**的条件:
 *    活动静默不发。它藏住是因为 zod 放行(`value` 的联合里有 `z.string()`)、
 *    typecheck 不看字符串,而仓库里所有夹具都是**手写的布尔** ——
 *    往返守卫永远看不到运营真正走的那条路(`defaultValues` → 字符串 → 编译)。
 *
 * ② **数值题**(金额 / 次数 / 百分比)—— 这一类**今天还没兑现**:`BlockEditor` 的
 *    `moneyNum` / `int` 用的是 `InputNumber`,存的本来就是 number。转它是因为
 *    **失效路径与 ① 逐字同型**:字符串 `'5000'` 被 `z.string()` 放行,而求值端
 *    `gte/lte` 要求 `typeof want === 'number'` → 永不命中、零报错。
 *    今天不出事只靠「那个控件恰好存 number」——换一种控件、或者手写一张图,
 *    它当场变成与 ① 一样的缺陷。转完之后:能转的转成数(正确),
 *    转不动的落成 `NaN` 被 zod **当场拒掉**(运营看到报错),
 *    而不是存进去之后变成一条不发钱的活动。
 *
 * **判定按字段的 `kind` 走,不按字段名逐个列** —— 列名字的写法在加第二个同类字段时必然漏。
 */
function conditionValueFor(field: string, raw: BlockValue | undefined): unknown {
  const kind = CONDITION_FIELD_META[field]?.kind;
  if (typeof raw !== 'string') return raw;
  if (kind === 'bool') return raw === 'true';
  // 空串不动:它是「还没填」,让 zod 去说那句话(补成 0 会变成一个合法但荒谬的门槛)。
  if ((kind === 'money' || kind === 'count' || kind === 'percent') && raw !== '') return Number(raw);
  return raw;
}

function compileAction(b: Block, g: RuleGraph): Record<string, unknown> {
  const amount = compileFormula(b, g);
  if (b.type === 'reward.cash') return { type: 'creditCash', amount, params: {} };
  if (b.type === 'reward.boost') {
    const params: Record<string, unknown> = {
      boostKind: b.values.boostKind,
      boostBps: intOf(b.values.boostBps),
    };
    // 止期**没填就不写这个键**(省略 = 90 天)—— 写 `null` 会被 zod 拒,
    // 写 0 会被判成「立刻作废」,两者都不是运营的意思。
    if (!isBlank(b.values.boostDays)) params.boostDays = intOf(b.values.boostDays);
    return { type: 'grantRateBoost', amount, params };
  }
  return {
    type: 'grantLockedBonus',
    amount,
    params: {
      // `null` = 不限;空串 = 运营还没填。两者在配置里都写 `null` 是**错的** ——
      // 所以这里只把「明确的不限」写成 null,空串原样落下去让 zod 红。
      // 空串也落成 `null` —— DSL 只有「不限」与「一个数」两档,没有「还没填」那一档。
      maxConvertCents: isBlank(b.values.maxConvertCents) ? null : centsStr(b.values.maxConvertCents),
      expiryDays: intOf(b.values.expiryDays),
      wageringMultiplier: intOf(b.values.wageringMultiplier),
      // 投注触发与手动发放恒 BONUS(控件不给,值也只能是它)。
      wageringBasis: wageringBasisEditable(g) ? b.values.wageringBasis : 'BONUS',
      wageringScope: b.values.wageringScope,
    },
  };
}

function compileFormula(b: Block, g: RuleGraph): Record<string, unknown> {
  const v = b.values;
  switch (v.formula) {
    case 'fixed':
      return { kind: 'fixed', amountCents: centsStr(v.amountCents) };
    case 'percentOf':
      return { kind: 'percentOf', of: percentBasisFor(g), percent: intOf(v.percent), capCents: centsStr(v.capCents) };
    case 'tiered':
      return { kind: 'tiered', of: 'event.usdCents', tiers: (v.tiers ?? []) as readonly TierRow[] };
    case 'ladder': {
      const out: Record<string, unknown> = {
        kind: 'ladder', byIndex: 'event.depositIndex', percents: (v.percents ?? []) as readonly number[],
      };
      if (!isBlank(v.capCents)) out.capCents = centsStr(v.capCents);
      return out;
    }
    default:
      return { kind: v.formula };
  }
}

function compileProgress(b: Block): Record<string, unknown> {
  const kind = b.type.slice(5);
  const out: Record<string, unknown> = { kind, target: intOf(b.values.target) };
  if (!isBlank(b.values.period)) out.period = b.values.period;
  if (!isBlank(b.values.basis)) out.basis = b.values.basis;
  return out;
}

/**
 * 时间段。**起止日期恒写、时段与星期没配就不写这两个键** ——
 * 写 `daily: null` 会让存量 spec 的 contentHash 凭空变一次(它是「内容具体是哪份」的锚)。
 *
 * ⚠️ 这个函数存在的理由是一次**静默丢配置**:批 3 加完 `window.daily` / `weekdays` 之后,
 * 这里仍然只拼 `{startsAt, endsAt}`。后果不是「配不了」,是**配了会被吃掉** ——
 * AI 摆出一条带夜场时段的活动、运营在积木台上点一次保存,时段就没了,
 * 而回读那一栏当时显示得好好的。往返守卫(`test/promoBlocks.test.ts`)钉住。
 */
function compileWindow(gl: Globals): Record<string, unknown> {
  const out: Record<string, unknown> = { startsAt: gl.startsAt, endsAt: gl.endsAt };
  if (gl.dailyFromMin != null && gl.dailyToMin != null) {
    out.daily = { fromMin: gl.dailyFromMin, toMin: gl.dailyToMin };
  }
  if (gl.weekdays != null && gl.weekdays.length > 0) out.weekdays = [...gl.weekdays];
  return out;
}

/** 两组关联边是不是同一组(顺序无关)。编译时用来判「运营有没有真的改过默认值」。 */
function sameSignals(a: readonly string[], b: readonly string[]): boolean {
  const sa = [...new Set(a)].sort();
  const sb = [...new Set(b)].sort();
  return sa.length === sb.length && sa.every((x, i) => x === sb[i]);
}

function compileLimits(gl: Globals): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (gl.perUserMax != null) {
    const perUser: Record<string, unknown> = { max: gl.perUserMax };
    if (gl.perUserPeriod != null) perUser.period = gl.perUserPeriod;
    // 按谁算(批 1)。**`null` 与 `'account'` 都不写这个键** —— 存量 spec 里没有它,
    // 补上去会让内容指纹凭空漂一次(与 `optIn: {}` / `window.daily` 同一条)。
    if (gl.perUserScope === 'identity') {
      perUser.scope = 'identity';
      // 认哪几条边:**只在运营明确改过时才写**。没改 = 省略 = 默认只认提现地址,
      // 写一份与默认值相同的数组进去同样会让指纹漂。
      if (gl.perUserIdentitySignals != null && !sameSignals(gl.perUserIdentitySignals, DEFAULT_IDENTITY_SIGNALS)) {
        perUser.identitySignals = [...gl.perUserIdentitySignals];
      }
    }
    out.perUser = perUser;
  }
  // 总量闸(批 3)。**没配的键一个都不写** —— 与时段那一条同一条口径:
  // 写 `total: {}` 或 `dailyCapCents: null` 会让存量活动的内容指纹凭空变一次。
  const total: Record<string, unknown> = {};
  if (gl.totalUsers != null) total.users = gl.totalUsers;
  if (gl.totalGrants != null) total.grants = gl.totalGrants;
  if (Object.keys(total).length > 0) out.total = total;
  if (gl.dailyCapCents != null) out.dailyCapCents = gl.dailyCapCents;
  if (gl.perUserDailyCapCents != null) out.perUserDailyCapCents = gl.perUserDailyCapCents;
  // **只在为真时写这个键**(与 optIn / review 同一条口径):写 `stackable: false`
  // 会让存量活动的内容指纹凭空漂一次,表现是一批没人动过的活动集体变成新版本。
  if (gl.stackable) out.stackable = true;
  return out;
}

function compileBudgetRef(gl: Globals): Record<string, unknown> {
  if (gl.budgetKind === 'campaign') {
    return { kind: 'campaign', campaignId: gl.budgetCampaignId ?? '', mode: gl.budgetMode };
  }
  return { kind: 'rule', mode: gl.budgetMode };
}

// ─────────────────────────────────────────────────────────────────────────────
// 六、反编译:配置 → 积木图
// ─────────────────────────────────────────────────────────────────────────────

export type DecompileResult =
  | { ok: true; graph: RuleGraph }
  /** 认不出来。**界面必须把这条活动整条标红并禁止保存**,不许「尽力画一部分」——
   *  画一半的形态是运营点了保存,而画不出来的那一半被悄悄改掉了。 */
  | { ok: false; reason: string };

let seq = 0;
function mkId(): string { seq += 1; return `b${seq}`; }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** 数字原样回来,别的落空串(= 界面上显示「还没填」)。 */
const numOr = (v: unknown): BlockValue => (typeof v === 'number' ? v : '');

/**
 * 配置 → 积木图。**总函数**:任何能过 `parseRuleSpec` 的配置都必须反编译得出来,
 * 反过来说,反编译不出来就是积木层漏了一个 DSL 构造 —— 守卫按仓库里全部夹具跑这条。
 *
 * `state` 一律给 `filled`(运营自己配的)。AI 那条路另外覆盖(见 `markAiStates`)。
 */
export function decompileSpec(spec: unknown, opts?: { state?: BlockState }): DecompileResult {
  if (!isObj(spec)) return { ok: false, reason: '配置不是一个对象' };
  const state = opts?.state ?? 'filled';
  const blocks: Block[] = [];
  const mk = (type: string, values: Record<string, BlockValue>): Block =>
    ({ id: mkId(), type, values, state, guessed: [] });

  // ── 触发 ──
  const t = spec.trigger;
  if (!isObj(t)) return { ok: false, reason: '配置里没有触发方式' };
  if (t.kind === 'event' && t.event === 'deposit.credited') blocks.push(mk('trigger.deposit', {}));
  else if (t.kind === 'event' && t.event === 'bet.settled') blocks.push(mk('trigger.bet', {}));
  else if (t.kind === 'event' && t.event === 'round.settled') blocks.push(mk('trigger.round', {}));
  else if (t.kind === 'event' && t.event === 'user.registered') blocks.push(mk('trigger.register', {}));
  else if (t.kind === 'event' && t.event === 'user.login') blocks.push(mk('trigger.login', {}));
  else if (t.kind === 'event' && t.event === 'wallet.bound') blocks.push(mk('trigger.bindWallet', {}));
  else if (t.kind === 'invocation') blocks.push(mk('trigger.manual', {}));
  else if (t.kind === 'sweep') {
    // **认不出就明说,不要兜底成某一个人群** —— 兜底的形态是一条按净存款发钱的活动
    // 被打开成「按净亏损」,运营点一次保存就把口径改了,而界面上什么都没提示。
    if (!POPULATION_OPTIONS.some((o) => o.value === t.population)) {
      return { ok: false, reason: `认不出的人群来源:${String(t.population)}` };
    }
    blocks.push(mk('trigger.sweep', {
      population: String(t.population),
      period: String(t.period ?? ''),
      minBasisCents: t.minBasisCents === undefined ? '' : String(t.minBasisCents),
    }));
  } else return { ok: false, reason: `认不出的触发方式:${JSON.stringify(t.kind ?? null)}` };

  // ── 条件 ──
  const conds = spec.conditions;
  if (!Array.isArray(conds)) return { ok: false, reason: '配置里的条件不是一个列表' };
  for (const c of conds) {
    if (!isObj(c) || typeof c.field !== 'string') return { ok: false, reason: '条件的形状认不出来' };
    if (!(CONDITION_FIELDS as readonly string[]).includes(c.field)) {
      return { ok: false, reason: `认不出的条件字段:${c.field}` };
    }
    blocks.push(mk(condType(c.field), { op: String(c.op), value: c.value as BlockValue }));
  }

  // ── 任务 ──
  if (spec.progress !== undefined) {
    const p = spec.progress;
    if (!isObj(p) || typeof p.kind !== 'string' || !(PROGRESS_KINDS as readonly string[]).includes(p.kind)) {
      return { ok: false, reason: `认不出的任务类型:${isObj(p) ? String(p.kind) : '形状不对'}` };
    }
    const values: Record<string, BlockValue> = { target: typeof p.target === 'number' ? p.target : '' };
    if (p.period !== undefined) values.period = String(p.period);
    if (p.basis !== undefined) values.basis = String(p.basis);
    blocks.push(mk(taskType(p.kind as ProgressKind), values));
  }

  // ── 出款条件 ──
  if (spec.withdrawal !== undefined) {
    const w = spec.withdrawal;
    if (!isObj(w)) return { ok: false, reason: '出款条件的形状认不出来' };
    for (const k of Object.keys(w)) {
      if (!['review', 'wagering', 'timeLock', 'depositFirst'].includes(k)) {
        return { ok: false, reason: `认不出的出款条件:${k}` };
      }
    }
    if (isObj(w.review)) blocks.push(mk('withdraw.review', { days: numOr(w.review.days) }));
    if (isObj(w.wagering)) {
      blocks.push(mk('withdraw.wagering', { basis: String(w.wagering.basis ?? ''), multiplier: numOr(w.wagering.multiplier) }));
    }
    if (isObj(w.timeLock)) blocks.push(mk('withdraw.timeLock', { hours: numOr(w.timeLock.hours) }));
    if (isObj(w.depositFirst)) blocks.push(mk('withdraw.depositFirst', {}));
  }

  // ── 奖励 ──
  const actions = spec.actions;
  if (!Array.isArray(actions)) return { ok: false, reason: '配置里的奖励不是一个列表' };
  for (const a of actions) {
    if (!isObj(a)) return { ok: false, reason: '奖励的形状认不出来' };
    const amount = decompileFormula(a.amount);
    if (!amount.ok) return { ok: false, reason: amount.reason };
    if (a.type === 'creditCash') {
      blocks.push(mk('reward.cash', amount.values));
    } else if (a.type === 'grantLockedBonus') {
      const p = a.params;
      if (!isObj(p)) return { ok: false, reason: '锁定奖金缺少打码参数' };
      blocks.push(mk('reward.bonus', {
        ...amount.values,
        maxConvertCents: p.maxConvertCents == null ? null : String(p.maxConvertCents),
        expiryDays: typeof p.expiryDays === 'number' ? p.expiryDays : '',
        wageringMultiplier: typeof p.wageringMultiplier === 'number' ? p.wageringMultiplier : '',
        wageringBasis: String(p.wageringBasis ?? ''),
        wageringScope: String(p.wageringScope ?? ''),
      }));
    } else if (a.type === 'grantRateBoost') {
      const p = a.params;
      if (!isObj(p)) return { ok: false, reason: '费率加成缺少参数' };
      blocks.push(mk('reward.boost', {
        ...amount.values,
        boostKind: String(p.boostKind ?? ''),
        boostBps: typeof p.boostBps === 'number' ? p.boostBps : '',
        // 省略 = 用默认止期。**回读成空串而不是补上 90** —— 补上的话运营点一次保存
        // 就把「跟随默认」变成了「写死 90」,而那两者是不同的决定。
        boostDays: typeof p.boostDays === 'number' ? p.boostDays : '',
      }));
    } else return { ok: false, reason: `认不出的奖励类型:${String(a.type)}` };
  }

  // ── 底栏 ──
  const w = isObj(spec.window) ? spec.window : {};
  const limits = isObj(spec.limits) ? spec.limits : {};
  const perUser = isObj(limits.perUser) ? limits.perUser : null;
  const br = spec.budgetRef;
  if (!isObj(br) || (br.kind !== 'rule' && br.kind !== 'campaign')) {
    return { ok: false, reason: '配置里没有可识别的预算来源' };
  }
  const globals: Globals = {
    startsAt: typeof w.startsAt === 'string' ? w.startsAt : null,
    endsAt: typeof w.endsAt === 'string' ? w.endsAt : null,
    perUserMax: perUser && typeof perUser.max === 'number' ? perUser.max : null,
    perUserPeriod: perUser && perUser.period !== undefined
      ? (String(perUser.period) as Globals['perUserPeriod']) : null,
    // 批 1。**认不出的值回落成 null**(= 按账号),不猜 —— 一个认不出的 scope
    // 回读成 identity 的话,运营点一次保存就把一条按账号的活动改成了按身份。
    perUserScope: perUser && (LIMIT_SCOPES as readonly string[]).includes(String(perUser.scope))
      ? (String(perUser.scope) as LimitScope) : null,
    perUserIdentitySignals: perUser && Array.isArray(perUser.identitySignals)
      ? (perUser.identitySignals.map((x) => String(x)) as IdentitySignal[]) : null,
    dailyFromMin: isObj(w.daily) && typeof w.daily.fromMin === 'number' ? w.daily.fromMin : null,
    dailyToMin: isObj(w.daily) && typeof w.daily.toMin === 'number' ? w.daily.toMin : null,
    weekdays: Array.isArray(w.weekdays) && w.weekdays.length > 0
      ? (w.weekdays.filter((d): d is Weekday => typeof d === 'number' && d >= 0 && d <= 6) as Weekday[])
      : null,
    dailyCapCents: typeof limits.dailyCapCents === 'string' ? limits.dailyCapCents : null,
    perUserDailyCapCents: typeof limits.perUserDailyCapCents === 'string' ? limits.perUserDailyCapCents : null,
    stackable: limits.stackable === true,
    totalUsers: isObj(limits.total) && typeof limits.total.users === 'number' ? limits.total.users : null,
    totalGrants: isObj(limits.total) && typeof limits.total.grants === 'number' ? limits.total.grants : null,
    // **有这个块就是要报名**(块本身是空的)。少了这一行的形态是:运营勾上、保存成功、
    // 重新打开那条活动时勾选框是空的 —— 而库里其实配着,两边说的不是一回事。
    optIn: isObj(spec.optIn),
    // 同上:**有这个块就是要审核**。少了这两行的形态是运营勾上、保存成功、
    // 重新打开时勾选框是空的 —— 而库里其实配着。
    review: isObj(spec.review),
    reviewSelfApply: isObj(spec.review) && (spec.review as { selfApply?: unknown }).selfApply === true,
    budgetKind: br.kind,
    budgetMode: br.mode === 'soft' ? 'soft' : 'strict',
    budgetCampaignId: br.kind === 'campaign' ? String(br.campaignId ?? '') : null,
  };

  return { ok: true, graph: { blocks, globals } };
}

function decompileFormula(a: unknown): { ok: true; values: Record<string, BlockValue> } | { ok: false; reason: string } {
  if (!isObj(a)) return { ok: false, reason: '金额公式的形状认不出来' };
  switch (a.kind) {
    case 'fixed':
      return { ok: true, values: { formula: 'fixed', amountCents: String(a.amountCents ?? '') } };
    case 'percentOf':
      return {
        ok: true,
        values: {
          formula: 'percentOf',
          percent: typeof a.percent === 'number' ? a.percent : '',
          capCents: String(a.capCents ?? ''),
        },
      };
    case 'tiered':
      return { ok: true, values: { formula: 'tiered', tiers: (a.tiers ?? []) as readonly TierRow[] } };
    case 'ladder':
      return {
        ok: true,
        values: {
          formula: 'ladder',
          percents: (a.percents ?? []) as readonly number[],
          capCents: a.capCents === undefined ? '' : String(a.capCents),
        },
      };
    default:
      return { ok: false, reason: `认不出的金额公式:${String(a.kind)}` };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 七、人话
// ─────────────────────────────────────────────────────────────────────────────

const optLabel = (opts: readonly OptionMeta[] | undefined, v: unknown): string =>
  opts?.find((o) => o.value === String(v))?.label ?? String(v);

const OP_WORD: Record<string, string> = { gte: '不低于', lte: '不高于', eq: '等于', ne: '不等于', in: '属于' };

/** 放进句子里时用的说法(表单标签是问句的那几个)。没有条目就用表单标签。 */
const SENTENCE_LABEL: Record<string, string> = {
  'event.depositIndex': '充值笔数',
};

/** 一块积木在画布上那一行字。**填不全时说「还差什么」,不说半句话。** */
export function blockSummary(b: Block, g: RuleGraph): string {
  const missing = missingFields(b, g);
  if (missing.length > 0) return `还没填:${missing.join('、')}`;
  const v = b.values;
  switch (b.type) {
    case 'trigger.deposit': return '玩家充值到账时';
    case 'trigger.bet': return '玩家每一注结算时';
    case 'trigger.round': return '玩家在三方游戏每结束一局时';
    case 'trigger.manual': return '由运营指定玩家发放';
    case 'trigger.register': return '玩家注册成功时(每人一次)';
    case 'trigger.login': return '玩家当天第一次登录时(按站点时区分天)';
    case 'trigger.bindWallet': return '玩家绑定收款地址时(每人一次)';
    case 'trigger.sweep': {
      // 回读要把**人群**说出来:两种人群的方向相反(亏得多 vs 存得多),
      // 只说周期的话运营看不出自己选的是哪一种。
      const p = v.period === 'DAILY' ? '每日' : v.period === 'MONTHLY' ? '每月' : '每周';
      const isDeposit = v.population === 'netDeposit';
      const basis = isDeposit ? '净存款(充值 − 提现)' : '净亏损';
      return isBlank(v.minBasisCents)
        ? `${p}结算,按${basis}算`
        : `${p}结算,${basis}满 ${formatUsdCents(String(v.minBasisCents))} 才参与`;
    }
    case 'reward.bonus':
      return `${formulaWords(b, g)} · 打码 ${v.wageringMultiplier}× ${optLabel(WAGERING_BASIS_OPTIONS, v.wageringBasis)} · ${v.expiryDays} 天有效 · ${
        // 「最多能转成真金」是运营的一个决定(不限 / 一个数),不是可以省略的项 ——
        // 不说出来的话,「不限」就成了一个没人做过的决定(而它决定了没收多少)。
        v.maxConvertCents == null || v.maxConvertCents === '' ? '转真金不限' : `最多转真金 ${formatUsdCents(String(v.maxConvertCents))}`
      }`;
    case 'reward.cash':
      return `${formulaWords(b, g)} · 免打码,直接进余额`;
    case 'reward.boost':
      return `${optLabel(BOOST_KIND_OPTIONS, v.boostKind)}比例多给 ${(Number(v.boostBps ?? 0) / 100).toFixed(2)}%`
        + ` · 额度 ${formulaWords(b, g)} · ${isBlank(v.boostDays) ? `${DEFAULT_BOOST_DAYS} 天` : `${v.boostDays} 天`}内没用完作废`
        + ' · 今天不发钱';
    case 'withdraw.review':
      return `拿到奖励后 ${v.days} 天内,提现要人工稽核(不挡提现)`;
    case 'withdraw.wagering':
      return `要投注满「${optLabel(WAGER_BASIS_OPTIONS.map((o) => ({ value: o.value, label: o.label })), v.basis)}」的 ${v.multiplier} 倍才能提现`;
    case 'withdraw.timeLock':
      return `拿到奖励后 ${v.hours} 小时内不能提现`;
    case 'withdraw.depositFirst':
      return '没完成过充值就不能提现(充值到账后自动解除)';
    default: break;
  }
  if (b.type.startsWith('cond:')) return conditionWords(b);
  if (b.type.startsWith('task:')) return taskWords(b);
  return b.type;
}

function conditionWords(b: Block): string {
  const field = b.type.slice(5);
  const meta = CONDITION_FIELD_META[field];
  const op = String(b.values.op);
  const raw = b.values.value;
  // 摘要里的游戏名:自研那套是常量查得到;三方那套的名字在租户目录里,
  // 这一层拿不到 —— `optLabel` 查不到时回落显示游戏码,**不显示空**。
  const opts = conditionOptionsFor(field, null);
  const one = (x: unknown): string => (meta.kind === 'money' ? formatUsdCents(Number(x)) : optLabel(opts, x));
  const val = Array.isArray(raw) ? raw.map(one).join(' / ') : one(raw);
  if (field === 'player.tags') return op === 'ne' ? `不带标签 ${val}` : `带标签 ${val}`;
  if (field === 'event.win') return raw === true || raw === 'true' ? '只在这一注中奖时' : '只在这一注未中奖时';
  // 「第几笔充值 = 1」在运营嘴里就是**首充**。按字面拼出来是「这是第几笔充值等于 1 笔」——
  // 语法没错、没人这么说话(2026-09-11 实机看见这一句才补的)。
  if (field === 'event.depositIndex' && op === 'eq' && Number(raw) === 1) return '只认账户第 1 笔充值';
  const suffix = meta.suffix ? ` ${meta.suffix}` : '';
  // 少数字段的**表单标签**是个问句(「这是第几笔充值」),放进句子里就成了
  // 「这是第几笔充值不低于 3 笔」—— 语法没错、没人这么说话。给它们一个句子形态的说法。
  // **只改这一处的措辞,不动 `CONDITION_FIELD_META`**:那张表的标签是表单标签,
  // 回读与 AI 卡片都在用,改它会牵动三个消费方。
  return `${SENTENCE_LABEL[field] ?? meta.label}${OP_WORD[op] ?? op} ${val}${suffix}`;
}

function taskWords(b: Block): string {
  const kind = b.type.slice(5) as ProgressKind;
  const meta = MECHANICS[kind];
  const t = b.values.target;
  if (kind === 'periodSum') {
    const w = optLabel(PROGRESS_PERIOD_OPTIONS, b.values.period);
    return b.values.basis === 'count' ? `${w}累计投注 ${t} 次` : `${w}累计投注 ${formatUsdCents(Number(t))}`;
  }
  return `${meta.label} ${t} ${meta.unitLabel}`;
}

function formulaWords(b: Block, g: RuleGraph): string {
  const v = b.values;
  const ofWord = percentBasisFor(g) === 'event.betUsdCents' ? '投注额' : '充值额';
  switch (v.formula) {
    case 'fixed': return `固定发 ${formatUsdCents(String(v.amountCents))}`;
    case 'percentOf': return `按${ofWord}的 ${v.percent}% 发,单笔最高 ${formatUsdCents(String(v.capCents))}`;
    case 'tiered': {
      const rows = (v.tiers ?? []) as readonly TierRow[];
      return `按充值金额分 ${rows.length} 档发`;
    }
    case 'ladder': {
      const ps = (v.percents ?? []) as readonly number[];
      return `前 ${ps.length} 笔充值按 ${ps.join('% / ')}% 递减发`;
    }
    default: return '金额还没定';
  }
}

export interface SummaryLine { key: string; label: string; text: string; empty: boolean }

/** 底栏那两项的人话。**措辞单源 `promoDailyWindow.scheduleText`** —— 玩家条款、
 *  回读栏、这里三处都读它,各写一份的形态是同一条活动在三个地方说三种时间。 */
/**
 * 摘要里那句「按身份合并(…)」的括号内容。
 *
 * ⚠️ **用 `IDENTITY_SIGNAL_WORD`,不是下拉的 `IDENTITY_SIGNAL_OPTIONS` 标签**
 * (2026-09-18 实机改)。下拉标签带着选择时才需要的后缀(「(推荐)」「(误伤面大)」),
 * 塞进摘要就读成**括号套括号**:`按身份合并(同一个提现地址(推荐)))` ——
 * 实机截图才看出来的那一类。两份措辞各有各的用处:
 * 下拉要帮运营**选**,摘要只要说清**按什么判**。
 */
export function identitySignalWords(gl: Globals): string {
  const signals = identitySignalsOf({
    scope: gl.perUserScope ?? undefined,
    identitySignals: gl.perUserIdentitySignals ?? undefined,
  });
  return signals.map((x) => IDENTITY_SIGNAL_WORD[x]).join(' / ');
}

export function windowScheduleText(gl: Globals): string | null {
  return scheduleText({
    daily: gl.dailyFromMin != null && gl.dailyToMin != null
      ? { fromMin: gl.dailyFromMin, toMin: gl.dailyToMin } : null,
    weekdays: gl.weekdays,
  });
}

/** 底栏三个数 → 判定层那份形状。**界面与执行器共用同一个 `CapSpec`**,
 *  各拼一份的形态是底栏说「每天最多 $1000」而引擎按另一个数判。 */
export function capsOf(gl: Globals): CapSpec {
  return {
    dailyCapCents: gl.dailyCapCents != null ? BigInt(gl.dailyCapCents) : null,
    totalUsers: gl.totalUsers,
    totalGrants: gl.totalGrants,
  };
}

/** 底栏 / 回读那句话。措辞单源 `promoCapSpec.capSummaryText`。 */
export function capsSummaryOf(gl: Globals): string | null {
  return capSummaryText(capsOf(gl));
}

/** 星期多选的选项(0=周日)。标签单源 `WEEKDAY_LABELS`。 */
export const WEEKDAY_OPTIONS: readonly OptionMeta[] =
  WEEKDAY_LABELS.map((label, value) => ({ value: String(value), label }));

/** 右栏「这条活动会怎么发钱」。**七行固定**,没配的那行说清是没配,不省略 ——
 *  省略会让运营以为那一项不存在(预算那行尤其:没配 = 启用了一分不发)。
 *
 *  `tzOffsetMin`(X21 §3.4):「时间」那行的起止日按**租户时区**切,结束日 = 结束时刻减 1ms 那天
 *  (`windowDays`,与积木台底栏 / 设置弹窗 / 回读卡同一个函数)。**必填,不给默认值** —— 给了默认值
 *  就是一条「忘了传也能跑」的路,那条路上显示的是另一个时区的日子。 */
export function graphSummary(g: RuleGraph, tzOffsetMin: number): SummaryLine[] {
  const conds = blocksIn(g, 'cond');
  const task = blocksIn(g, 'task')[0];
  const reward = blocksIn(g, 'reward')[0];
  const trig = blocksIn(g, 'trigger')[0];
  const gl = g.globals;
  const days = windowDays(gl, tzOffsetMin);
  const line = (key: string, label: string, text: string, empty = false): SummaryLine => ({ key, label, text, empty });
  return [
    line('when', '何时', trig ? blockSummary(trig, g) : '还没选触发方式', !trig),
    line('who', '给谁', conds.length
      ? conds.map((c) => blockSummary(c, g)).join(';')
      : '所有玩家(风控判为高风险的玩家一律不发,这是引擎硬闸)', conds.length === 0),
    line('task', '要做', task ? blockSummary(task, g) : '不需要完成任务', !task),
    line('give', '发什么', reward ? blockSummary(reward, g) : '还没选奖励', !reward),
    // 时段 / 星期跟在起止日期后面同一行:它们回答的是同一个问题(这条活动什么时候发钱),
    // 拆两行会让运营以为「时间」那行已经说完了。
    line('window', '时间', `${days.startDay ?? '立即生效'} 到 ${days.endDay ?? '不自动结束'}`
      + (windowScheduleText(gl) ? ` · ${windowScheduleText(gl)}` : '')),
    // 按身份那一档**必须出现在这一行里**(批 1):它决定「同一个人能领几次」,
    // 而运营在确认页只看这一行 —— 不说的话,勾了与没勾长得一模一样。
    line('limit', '限领', gl.perUserMax == null
      ? '不限次数'
      : `每人 ${gl.perUserMax} 次 · ${optLabel(LIMIT_PERIOD_OPTIONS, gl.perUserPeriod ?? 'lifetime')}`
        + (gl.perUserScope === 'identity' ? ` · 按身份合并(${identitySignalWords(gl)})` : ''), gl.perUserMax == null),
    // 第七行。**没配也要出这一行**(与预算那行同一条理由):总量上限是钱闸,
    // 「没设」与「不存在这个东西」在运营脑子里是两件事,省掉它会让人以为管不了。
    line('caps', '总量上限', capsSummaryOf(gl) ?? '不限(只受每人限领与预算约束)', capsSummaryOf(gl) == null),
  ];
}

// ─────────────────────────────────────────────────────────────────────────────
// 八、预检
// ─────────────────────────────────────────────────────────────────────────────

export interface GraphIssue {
  level: 'error' | 'warn';
  message: string;
  /** 定位:点一下能跳到哪块积木 / 哪条轨道 / 底栏。 */
  blockId?: string;
  lane?: LaneKey;
  /** 底栏里的哪一项。 */
  globalKey?: keyof Globals;
}

/** 这块积木还有哪几项没填(按**当前可见**的字段判 —— 隐藏的字段不算缺)。 */
export function missingFields(b: Block, g: RuleGraph): string[] {
  return fieldsOf(b, g)
    .filter((f) => !f.optional && isEmptyValue(b.values[f.key]))
    .map((f) => f.label);
}

function isEmptyValue(v: BlockValue | undefined): boolean {
  if (v === null) return false; // null 是「明确的不限」,不是没填
  if (Array.isArray(v)) return v.length === 0;
  return v === undefined || v === '';
}

/**
 * 给运营的预检。**与 zod 的关系在文件头写了:这里说人话,那里才是闸。**
 *
 * 每一条都带定位,点一条能跳到那块积木 —— 一条说不出「去哪儿改」的报错,
 * 与没有这条报错差不多。
 */
export function graphIssues(g: RuleGraph): GraphIssue[] {
  const out: GraphIssue[] = [];
  const t = triggerTypeOf(g);
  const rewards = blocksIn(g, 'reward');
  const tasks = blocksIn(g, 'task');

  if (!t) out.push({ level: 'error', lane: 'trigger', message: '还没有触发积木:活动不知道什么时候启动' });
  if (rewards.length === 0) out.push({ level: 'error', lane: 'reward', message: '还没有奖励积木:活动不知道发什么' });

  for (const b of g.blocks) {
    const miss = missingFields(b, g);
    if (miss.length > 0) {
      out.push({ level: 'error', blockId: b.id, message: `「${blockDef(b.type)?.label ?? b.type}」还没填:${miss.join('、')}` });
    }
    const av = availability(b.type, { blocks: g.blocks.filter((x) => x.id !== b.id), globals: g.globals });
    if (!av.ok) out.push({ level: 'error', blockId: b.id, message: `「${blockDef(b.type)?.label ?? b.type}」${av.why}` });
  }

  // 投注触发的两道经济硬闸(与 zod 同一条判据,这里提前说,省得运营填完才被弹回来)。
  // 整局触发与逐注触发**共用这两道闸**:触发权同样在玩家手里、同样零成本。
  if (t === 'trigger.bet' || t === 'trigger.round') {
    if (g.globals.perUserMax == null) {
      out.push({
        level: 'error', globalKey: 'perUserMax',
        message: '每注结算的活动必须设每人限领 —— 玩家可以零成本反复下注制造触发,不限次就是能被刷穿的活动',
      });
    }
    if (!g.globals.startsAt) {
      out.push({
        level: 'error', globalKey: 'startsAt',
        message: '每注结算的活动必须设开始时间 —— 没有起点时,补漏回填会把存量历史注单全判进活动窗口',
      });
    }
  }
  // **账户类必须设开始时间**(批 4,与 zod 同一条判据,理由见那边:
  // 深回填会把存量历史事件全判进窗口 = 给全站老玩家各补发一笔)。
  // 在这里也说一遍的理由与投注那两道一样:**预检与 zod 必须一致**,
  // 不一致的形态是「右栏显示都齐了、点保存被弹回来」。
  if ((t === 'trigger.register' || t === 'trigger.login' || t === 'trigger.bindWallet') && !g.globals.startsAt) {
    out.push({
      level: 'error', globalKey: 'startsAt',
      message: '注册 / 登录 / 绑定类活动必须设开始时间 —— 没有起点时,补漏回填会把存量历史事件全判进活动窗口(等于给全站老玩家各补发一笔)',
    });
  }
  // **周期结算不许设每人限领**(2026-09-18,PO 方案②;与 zod 同一条判据)。
  // 在这里也说一遍的理由与上面那两道一样:**预检与 zod 必须一致** ——
  // 不一致的形态是「右栏显示都齐了、点保存被弹回来」,而 `test/promoBlocks.test.ts` ⑱
  // 正是钉这件事的那条守卫(它当场就红了,本条是它逼出来的)。
  if (t === 'trigger.sweep' && g.globals.perUserMax != null) {
    out.push({
      level: 'error', globalKey: 'perUserMax',
      message: '周期结算的活动不能设每人限领 —— 它本来就是一期一人一次,这一项在这条路径上没有任何代码会读'
        + '(设了等于没设)。要限总量请用「总人数 / 总笔数 / 每日发放上限」',
    });
  }
  // 连输安慰奖的经济护栏:没有最低单注,一分钱注连输就能白拿钱。
  if (tasks.some((b) => b.type === 'task:loseStreak') && !hasMinBet(g)) {
    out.push({
      level: 'error', lane: 'cond',
      message: '连输安慰奖必须加一块「本注投注额 不低于 X」—— 否则一分钱下注连输就能白拿奖金',
    });
  }
  // 连赢 / 连输必须圈定游戏,且只能是「中 = 赚钱」的那几个。
  if (tasks.some((b) => b.type === 'task:winStreak' || b.type === 'task:loseStreak')) {
    const games = gamesPicked(g);
    if (games.length === 0) {
      out.push({
        level: 'error', lane: 'cond',
        message: '连赢 / 连输活动必须用「游戏」积木圈定游戏 —— 不限游戏会把「中奖不等于赚钱」的玩法(如弹珠)算进去',
      });
    }
    for (const gm of games) {
      if (!supportsStreak(gm)) {
        out.push({
          level: 'error', lane: 'cond',
          message: `${CHALLENGE_ALL_GAMES.find((x) => x.value === gm)?.label ?? gm}不适合做连赢 / 连输活动(它「中奖」不等于「赚钱」)`,
        });
      }
    }
  }
  // 输赢是机制的输入,不是过滤条件 —— 用它过滤会让清零永不发生,连胜只涨不断。
  if (tasks.length > 0 && g.blocks.some((b) => b.type === 'cond:event.win')) {
    out.push({
      level: 'error', lane: 'cond',
      message: '有任务积木时不能再用「是否中奖」做条件 —— 输赢由任务自己判(赢加一次、输清零)',
    });
  }
  return out;
}

function hasMinBet(g: RuleGraph): boolean {
  return g.blocks.some((b) => b.type === 'cond:event.betUsdCents' && b.values.op === 'gte' && Number(b.values.value) > 0);
}

/** 条件里正向圈定了哪些游戏(只认 `eq` / `in`,与 `gamesFromConditions` 同口径)。 */
function gamesPicked(g: RuleGraph): string[] {
  const out: string[] = [];
  for (const b of g.blocks) {
    if (b.type !== 'cond:event.game') continue;
    const v = b.values.value;
    if (b.values.op === 'eq' && typeof v === 'string') out.push(v);
    else if (b.values.op === 'in' && Array.isArray(v)) out.push(...v.map(String));
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// 九、改了什么(进审计:D-20)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 两张积木图的差别,写成人话。**进 `AuditLog.metadata`** —— 「谁改了什么」不能只有
 * 一个版本号,那样运营出事时没人说得出上一次改动动了哪一块。
 *
 * 按**类型 + 序号**配对,不按 id:id 是画布内的临时值,同一块积木重新反编译一次就换了。
 *
 * `tzOffsetMin`(X22):起止写成**租户时区的日期**,只经 `windowDays`,与积木台底栏 / 右栏同一个日子。
 */
export function diffGraphs(before: RuleGraph, after: RuleGraph, tzOffsetMin: number): string[] {
  const out: string[] = [];
  const key = (b: Block, i: number) => `${b.type}#${i}`;
  const index = (g: RuleGraph) => {
    const seen = new Map<string, number>();
    return new Map(g.blocks.map((b) => {
      const n = seen.get(b.type) ?? 0;
      seen.set(b.type, n + 1);
      return [key(b, n), b];
    }));
  };
  const a = index(before); const z = index(after);
  for (const [k, b] of z) {
    const old = a.get(k);
    const label = blockDef(b.type)?.label ?? b.type;
    if (!old) { out.push(`加了「${label}」:${blockSummary(b, after)}`); continue; }
    if (JSON.stringify(old.values) !== JSON.stringify(b.values)) {
      out.push(`改了「${label}」:${blockSummary(old, before)} → ${blockSummary(b, after)}`);
    }
  }
  for (const [k, b] of a) {
    if (!z.has(k)) out.push(`删了「${blockDef(b.type)?.label ?? b.type}」:${blockSummary(b, before)}`);
  }
  const gl = (['perUserMax', 'perUserPeriod', 'optIn', 'review', 'reviewSelfApply', 'budgetKind', 'budgetMode'] as const);
  const GL_LABEL: Record<string, string> = {
    perUserMax: '每人限领',
    perUserPeriod: '限领周期', optIn: '需要玩家自己参与',
    review: '发放前须人工审核', reviewSelfApply: '由玩家自己申请',
    budgetKind: '预算来源', budgetMode: '额度模式',
  };
  // 起止:「改没改」按**原始时刻**比,显示才换成日期。时刻变了而日期没变(旧草稿的 23:59:59.999 → 次日 00:00)
  // 要说明白 —— 写成「12-31 → 12-31」看不出改了什么。解析不出的时刻原样显示。
  const daysBefore = windowDays(before.globals, tzOffsetMin);
  const daysAfter = windowDays(after.globals, tzOffsetMin);
  for (const [at, day, label] of [['startsAt', 'startDay', '开始时间'], ['endsAt', 'endDay', '结束时间']] as const) {
    if (before.globals[at] === after.globals[at]) continue;
    if (daysBefore[day] !== null && daysBefore[day] === daysAfter[day]) {
      out.push(`改了「${label}」:日期没变(仍是 ${daysAfter[day]}),只是存的具体时刻变了`);
    } else {
      out.push(`改了「${label}」:${daysBefore[day] ?? before.globals[at] ?? '未设置'} → ${daysAfter[day] ?? after.globals[at] ?? '未设置'}`);
    }
  }
  for (const k of gl) {
    if (before.globals[k] !== after.globals[k]) {
      out.push(`改了「${GL_LABEL[k]}」:${before.globals[k] ?? '未设置'} → ${after.globals[k] ?? '未设置'}`);
    }
  }
  // 时段与星期**不能进上面那个循环**:`weekdays` 是数组,`!==` 比的是引用 ——
  // 每次渲染都会「改了发放时段」,而真改了反而混在噪音里看不见。三项合成一句话比,
  // 因为它们在运营眼里就是一件事(这条活动每天什么时候发)。
  const schedBefore = windowScheduleText(before.globals);
  const schedAfter = windowScheduleText(after.globals);
  if (schedBefore !== schedAfter) {
    out.push(`改了「发放时段」:${schedBefore ?? '不限'} → ${schedAfter ?? '不限'}`);
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// 十、AI 摆积木后的上色
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 把「模型声称运营说过的字段路径」翻成积木的颜色。
 *
 * **判据不在这里**:哪些路径算「运营真说过」由 `specConfirm` 拿原话核对
 * (模型可以声称,系统拿真实输入对,对不上一律仍要确认)。这里只负责
 * 「一块积木里只要有一项是模型补的,整块就黄」—— 因为运营点头的单位是一块,
 * 而一块里混着说过的和没说过的,按绿处理就等于替他决定了那一项。
 */
export function markAiStates(graph: RuleGraph, statedPaths: readonly string[]): RuleGraph {
  const stated = new Set(statedPaths.map(canonAiPath));
  const blocks = graph.blocks.map((b) => {
    const paths = specPathsOf(b, graph);
    const guessedKeys = paths.filter((p) => !stated.has(p.path)).map((p) => p.label);
    return guessedKeys.length === 0
      ? { ...b, state: 'stated' as BlockState, guessed: [] }
      : { ...b, state: 'guess' as BlockState, guessed: guessedKeys };
  });
  return { ...graph, blocks };
}

/** 与 `specFieldMeta.canonPath` 同一口径的归一(这里只用得上去前缀 + 下标形态统一)。 */
function canonAiPath(p: string): string {
  return p.replace(/^spec\./, '').replace(/\[(\d+)\]/g, '.$1');
}

/**
 * 一块积木**占了配置里的哪几条路径**。
 *
 * 两个用处:AI 上色(这条路径运营说过没有)、以及守卫的「每条 DSL 路径都有积木负责」。
 * 后者是本文件最重要的一条结构断言 —— 新加 DSL 字段而没有积木认领它,守卫当场红,
 * 而不是等到运营发现「这个活动的某一项在界面上看不见也改不了」。
 */
/**
 * 回读里某一行的 DSL 路径 → 该去哪条轨道(2026-09-12)。
 *
 * 右栏「逐项核对」点一行时,要把人送回画布上对应那块积木。**按前缀判,不按精确路径**:
 * 回读那套路径(`amount.capCents`)与积木那套(`actions.0.amount.capCents`)本来就是
 * 两套词汇,精确匹配要维护一张对照表,而那张表会随任何一边加字段而漂。
 * 前缀只依赖「哪条轨道管这一段」—— 那是结构事实,加字段不会变。
 *
 * 返回 `'settings'` 表示它不是积木:底栏那几项(起止 / 限领 / 预算 / 展示)住在活动设置弹窗里。
 * 返回 `null` = 认不出来,调用方**什么都不做**(不要瞎跳到第一块积木上去)。
 */
export type PathTarget =
  | { kind: 'lane'; lane: LaneKey; index?: number; blockType?: string }
  | { kind: 'settings' }
  | null;

export function pathTarget(path: string): PathTarget {
  const p = path.replace(/^spec\./, '');
  if (/^(limits|window|budgetRef|displayName|priority|visible)\b/.test(p)) return { kind: 'settings' };
  if (p.startsWith('trigger.')) return { kind: 'lane', lane: 'trigger' };
  if (p.startsWith('conditions')) {
    const m = p.match(/^conditions\[(\d+)\]/);
    return { kind: 'lane', lane: 'cond', index: m ? Number(m[1]) : 0 };
  }
  if (p.startsWith('progress.')) return { kind: 'lane', lane: 'task' };
  if (p.startsWith('amount.') || p.startsWith('actions')) return { kind: 'lane', lane: 'reward' };
  if (p.startsWith('withdrawal.')) {
    // **出款轨道有三种积木,必须按种类挑** —— 挑第一块的话,运营点「打码倍数」
    // 会打开「人工稽核」的编辑框,而两者改的是完全不同的东西。
    const kind = p.split('.')[1];
    if (!kind) return null;
    return { kind: 'lane', lane: 'withdraw', blockType: `withdraw.${kind}` };
  }
  return null;
}

export function specPathsOf(b: Block, g: RuleGraph): Array<{ path: string; label: string }> {
  const def = blockDef(b.type);
  if (!def) return [];
  if (def.lane === 'trigger') {
    const base = [{ path: 'trigger.kind', label: '触发方式' }];
    if (b.type === 'trigger.sweep') {
      base.push({ path: 'trigger.period', label: '结算周期' });
      if (!isBlank(b.values.minBasisCents)) base.push({ path: 'trigger.minBasisCents', label: '参与门槛' });
    }
    return base;
  }
  if (def.lane === 'cond') {
    const i = blocksIn(g, 'cond').findIndex((x) => x.id === b.id);
    return [{ path: `conditions.${i}`, label: def.label }];
  }
  if (def.lane === 'withdraw') {
    const key = b.type.slice('withdraw.'.length);
    return fieldsOf(b, g).map((f) => ({ path: `withdrawal.${key}.${f.key}`, label: `${def.label} · ${f.label}` }));
  }
  if (def.lane === 'task') {
    const out = [{ path: 'progress.kind', label: '任务类型' }, { path: 'progress.target', label: '达标目标' }];
    if (!isBlank(b.values.period)) out.push({ path: 'progress.period', label: '累计窗口' });
    if (!isBlank(b.values.basis)) out.push({ path: 'progress.basis', label: '累计口径' });
    return out;
  }
  const i = blocksIn(g, 'reward').findIndex((x) => x.id === b.id);
  const out = [{ path: `actions.${i}.type`, label: '发什么' }, { path: `actions.${i}.amount.kind`, label: '金额怎么算' }];
  for (const f of fieldsOf(b, g)) {
    if (f.key === 'formula') continue;
    const amountKeys = ['amountCents', 'percent', 'capCents', 'tiers', 'percents'];
    out.push({
      path: amountKeys.includes(f.key) ? `actions.${i}.amount.${f.key}` : `actions.${i}.params.${f.key}`,
      label: f.label,
    });
  }
  return out;
}

/**
 * 新建活动时**建议的匹配优先级**。
 *
 * 引擎的充值互斥是全局的:按 `priority DESC, id ASC` 逐条试、发出一笔即停。
 * 首充给 200、常规充值给 100 是旧模板的默认值,而它是一条**产品事实**,不是模板的实现细节:
 * **首充一辈子只有一次,被一条小额常规活动吃掉是永久损失**。模板层退役后如果不把它搬过来,
 * 所有活动都会默认 100,同优先级按 id 字典序 —— 也就是「两条充值活动同时在线时哪条中奖不可控」,
 * 而运营对此毫无察觉。
 *
 * 只在**新建**时用作初值,不强制、不在保存时改写运营填的数 ——
 * 替他改数字是另一种「系统替我做了决定」。
 */
export function suggestedPriority(g: RuleGraph): number {
  if (triggerTypeOf(g) !== 'trigger.deposit') return 100;
  const firstOnly = g.blocks.some((b) =>
    b.type === condType('event.depositIndex') && b.values.op === 'eq' && Number(b.values.value) === 1);
  return firstOnly ? 200 : 100;
}

/** 画布上还有几块等运营点头。**有黄块就不许提交** —— 那正是 2026-08-09 定的判据。 */
export function pendingConfirmCount(g: RuleGraph): number {
  return g.blocks.filter((b) => b.state === 'guess').length;
}
