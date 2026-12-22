import {
  TRIGGER_EVENTS_2A, EVENT_FIELDS_BY_TRIGGER, CONDITION_FIELDS,
  RULE_ACTIONS_2A, POPULATION_PROVIDERS, parseRuleSpec, type RuleSpec,
} from './promoRules';
import { MECHANICS, PROGRESS_KINDS } from './promoProgress';
import { CHALLENGE_ALL_GAMES } from './promoBlocks';
import {
  CONDITION_FIELD_META, ACTION_PARAM_META, SPEC_FIELD_META, knownPath,
  CONDITION_OPS, FORMULA_OPTIONS, LIMIT_PERIOD_OPTIONS, SWEEP_PERIOD_OPTIONS,
  TRIGGER_KIND_OPTIONS, TRIGGER_EVENT_OPTIONS, ACTION_OPTIONS, BUDGET_MODE_OPTIONS,
  WAGERING_BASIS_OPTIONS, WAGERING_SCOPE_OPTIONS,
  type FieldMeta,
} from './specFieldMeta';
import { SINCE_LAST_REJECT_MARK } from './promoSinceLastSpec';
import type { StatedClaim } from './specConfirm';
import { windowFromDays, type WindowInstantPair } from './promoWindowDays';

// AI 直接生成活动配置的**纯判定层**(PRD `2026-08-08-ai-campaign-spec-generation.md` 批 3)。
//
// 与 v2(`promoDraft.ts`)的关系:v2 让模型从**现成模板**里挑一个填参数,所以它表达不了
// 模板没有的写法;这一层让模型直接产出完整的活动配置(RuleSpec),模板不再是天花板。
// 能这么做的前提是:**经济护栏本来就长在 zod 上,不长在模板上** —— 预算必填、充值奖励
// 必须打码、投注类必须限领且有起点、高风险玩家硬拦,这些对向导、手写、AI 三条路一视同仁。
// 所以 AI 走的是同一道门,不是一条绕过去的小路。
//
// 这一层没有 IO、不认识 prisma、也不知道大模型长什么样,只回答三个问题:
//   ① 系统能配出什么(知识卡:喂给模型的说明书,**从注册表生成**)
//   ② 模型给的那份配置能不能用(校验:一律交给 `parseRuleSpec`,这里不另写一套判定)
//   ③ 不能用的时候,该重试、该问运营、还是该直说做不到(**自修判定**)
//
// ── 为什么知识卡必须生成而不是手写 ────────────────────────────────────────
// 手写一份必然漂移,而漂移的形态是「AI 说系统做不到,可向导里明明有」或者更糟:
// 「AI 按一个已经不存在的字段配出来,每次都被 zod 拒」。运营两种都会当成系统坏了。
//
// ── 为什么校验不自己写一份 ────────────────────────────────────────────────
// 另写一套「AI 产出的合法性判据」= 第二个事实源。它与 zod 分叉的那天,分叉的形态是
// **这一层放行、存库时才被拒**(运营已经确认过了),或者反过来
// **这一层拒了一个完全合法的配置**(运营看到「AI 配不出来」,而手写就能配)。

/** 生成知识卡时注入的「今天」。**必须由调用方给** —— 见 `buildSpecKnowledgeCard`。 */
export interface SpecDraftContext {
  /** 租户时区的今天,`YYYY-MM-DD`。 */
  today: string;
  /** 租户时区(分钟,`tenantTzOffsetMin`)。知识卡里的起止实例按它现算(X21 · D-743)。 */
  tzOffsetMin: number;
}

/** `YYYY-MM-DD` 往后数 n 个日历日(纯日历算术,与时区无关)。 */
function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/**
 * 知识卡「时间窗」那段的现算实例:租户时区「今天 ~ 7 天后」经 `windowFromDays` 存成的那一对 Z 串
 * (X21 · PRD `2026-12-22-promo-window-tenant-days.md` §3.2,指挥官 D-743 选 A:写 Z 串、不写带偏移的串 ——
 * `promoRules` 的 zod `z.string().datetime()` 不收 `+08:00`)。模型照抄格式即可;与积木台同一个函数,不另写偏移算术。
 */
export function cardWindowExample(ctx: SpecDraftContext): { startDay: string; endDay: string; window: WindowInstantPair } {
  const startDay = ctx.today;
  const endDay = addDays(ctx.today, 7);
  return { startDay, endDay, window: windowFromDays({ startDay, endDay }, ctx.tzOffsetMin) };
}

/** 自修最多几轮。**每一轮都是租户自己的模型额度**,界面按轮如实计数(PRD §3.2)。 */
export const MAX_REPAIR_ROUNDS = 2;

/** 活动名上限。与向导的 `maxLength={80}` 同一个数。 */
export const NAME_MAX = 80;

// ── ① 知识卡 ────────────────────────────────────────────────────────────────

/** 一个字段在知识卡里长什么样。单位/可选值全部来自元数据注册表,不在这里手写。 */
function metaLine(path: string, m: FieldMeta | undefined): string {
  if (!m) return `  - ${path}`;
  const bits = [`  - ${path}(${m.label})`];
  switch (m.kind) {
    case 'money': bits.push('金额:**最小单位「分」的字符串**,$5 写 "500"'); break;
    case 'percent': bits.push('百分比整数,100 表示 100%'); break;
    case 'count': bits.push(`整数${m.suffix ? `,单位${m.suffix}` : ''}`); break;
    case 'bool': bits.push('true 或 false'); break;
    case 'enum': bits.push(m.options?.length ? `只能取:${m.options.map((o) => `${o.value}=${o.label}`).join(' / ')}` : '取值见下方说明'); break;
    default: bits.push('文字');
  }
  if (m.hint) bits.push(`说明:${m.hint}`);
  return bits.join(' · ');
}

function optionList(label: string, opts: readonly { value: string; label: string }[]): string {
  return `${label}:${opts.map((o) => `${o.value}=${o.label}`).join(' / ')}`;
}

/**
 * 三个**完整**范例(充值 / 投注 / 返现各一)。
 *
 * 为什么必须是完整可用的整份配置,而不是片段:模型照片段拼出来的配置,缺的永远是
 * 那几个「不写也读得通」的字段(预算、打码参数、限领),而它们恰恰是资金承重的。
 * 范例本身过一遍 zod —— 守卫钉住(`test/promoSpecDraft.test.ts`),
 * **范例失效会红**,而不是等到运营用它的时候被模型照抄一份非法配置。
 */
/**
 * 「运营没提就用这个」的默认值。
 *
 * ⚠️ **勘误(2026-09-11)**:原写「与向导的 `TPL_DEFAULTS` 同一套数」—— 那个模板层已随积木台退役。
 * 现在积木台**刻意不给金额类默认值**(拖一块奖励积木进来,金额是空的,要运营自己填),
 * 所以这张表是 AI 这条路**自己的**一份:模型必须把字段填满才过得了校验,而填上的不算运营定了 ——
 * 凡是他原话里没说过的,在画布上都是黄块,要他逐块点头。
 *
 * ── 为什么必须有这张表(2026-08-08 实机撞出来的)────────────────────────────
 * 提示词说「拿不准的不要猜,放进 questions 让运营定」,而 DSL 要求这些字段**必须有值** ——
 * 两条指令互相矛盾。模型完全按前一条做了(把有效期、打码基准、打码范围、预算模式
 * 留空并放进追问),于是配置**永远过不了校验**,三轮全废,运营只看到「回答用不了」。
 * 而这是最常见的那类活动(首充送 100%),不是边缘情况。
 *
 * v2 早就学过同一课(实机被追问 7 项、运营直接放弃),当时的修法就是
 * 「有默认值的字段标出来,运营没提就别问」—— 做 v3 时没带过来。
 *
 * **金额、比例、封顶、预算额度不在这张表里**:它们直接决定发多少钱,缺了必须问。
 */
export const CARD_DEFAULTS: ReadonlyArray<{ path: string; value: string; why: string }> = [
  { path: 'actions[].params.expiryDays', value: '7', why: '奖金 7 天有效' },
  { path: 'actions[].params.wageringMultiplier', value: '3', why: '打码 3 倍' },
  { path: 'actions[].params.wageringBasis', value: '"BONUS"', why: '按奖金本身算打码(投注触发与手动发放**只能**用这个)' },
  { path: 'actions[].params.wageringScope', value: '"ALL_GAMES"', why: '全部游戏 100% 计入打码' },
  // 这是**默认值**,不是唯一选项(2026-08-12 盘点查出:此前全站每条规则都是 null,
  // 而它是控制单人出款上限的闸)。运营说「最多只能提 XXX」时,AI 应该填成分为单位的数。
  { path: 'actions[].params.maxConvertCents', value: 'null', why: '不限制最多能转成真金(默认)。运营明确说了上限就填该金额的分数,例如「最多提 200 美元」→ "20000"' },
  { path: 'budgetRef', value: '{ "kind":"rule", "mode":"strict" }', why: '用这条活动自己的额度,用完立即停发' },
];

/**
 * ⚠️ **范例里凡是默认值表覆盖的字段,取值必须等于默认值**(2026-08-09 一致性实测撞出来的)。
 *
 * 原来首充范例写 `wageringBasis: 'DEPOSIT_PLUS_BONUS'`,而默认值表写 `BONUS` ——
 * **同一张知识卡里两处说法不一致**,于是模型在两者之间摇摆:同一句
 * 「首充送 100%,封顶 200 刀,3 倍打码」跑 5 次,打码基准两种都出现过。
 * 对玩家是**差一倍**的打码要求(充 $200 送 $200:按奖金算要打 $600,按充值+奖金算要打 $1200)。
 * 范例的照抄率高于默认值表 —— 两者不一致时,是范例赢。守卫按字段逐条钉住。
 *
 * **范例的职责是示范「形状」,不是示范「取值范围」** —— 范围由上面的字段清单负责。
 * 原来骰子范例顺手示范了 14 天有效期 / 5 倍打码 / 按游戏计入 / 转真金上限 $500,
 * 而它的描述里一个字都没提这几项 —— 同一个抖动源,只是没被这次抽样撞到。
 */
export const CARD_EXAMPLES: Readonly<Record<string, unknown>> = {
  '首充 100% 送锁定奖金,封顶 $200,3 倍打码,7 天有效': {
    trigger: { kind: 'event', event: 'deposit.credited' },
    window: { startsAt: null, endsAt: null },
    conditions: [{ field: 'event.depositIndex', op: 'eq', value: 1 }],
    actions: [{
      type: 'grantLockedBonus',
      amount: { kind: 'percentOf', of: 'event.usdCents', percent: 100, capCents: '20000' },
      params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
    }],
    limits: { perUser: { max: 1, period: 'lifetime' } },
    budgetRef: { kind: 'rule', mode: 'strict' },
  },
  '骰子单注满 $10 且赔率不低于 5 倍,送投注额 3% 锁定奖金,每人每天 1 次': {
    trigger: { kind: 'event', event: 'bet.settled' },
    // 起点 = +8 租户 2026-08-01 00:00(X21 新存法)。渲染进知识卡时换成按本租户今天现算的值(`cardExampleSpec`)。
    window: { startsAt: '2026-07-31T16:00:00.000Z', endsAt: null },
    conditions: [
      { field: 'event.game', op: 'eq', value: 'dice' },
      { field: 'event.betUsdCents', op: 'gte', value: 1000 },
      { field: 'event.multiplier', op: 'gte', value: 5 },
    ],
    actions: [{
      type: 'grantLockedBonus',
      amount: { kind: 'percentOf', of: 'event.betUsdCents', percent: 3, capCents: '5000' },
      params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
    }],
    limits: { perUser: { max: 1, period: 'day' } },
    budgetRef: { kind: 'rule', mode: 'strict' },
  },
  '每周把净亏损的 10% 以免打码现金返给玩家,单人封顶 $300,亏损不足 $10 不参与': {
    trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY', minBasisCents: '1000' },
    window: { startsAt: null, endsAt: null },
    conditions: [],
    actions: [{
      type: 'creditCash',
      amount: { kind: 'percentOf', of: 'event.usdCents', percent: 10, capCents: '30000' },
      params: {},
    }],
    limits: {},
    budgetRef: { kind: 'rule', mode: 'soft' },
  },
};

/** 范例渲染进知识卡时,有开始时刻的那条换成本租户现算的开始(`cardWindowExample`),与「时间窗」那段同一个值。 */
export function cardExampleSpec(spec: unknown, ctx: SpecDraftContext): unknown {
  const w = (spec as { window?: { startsAt?: string | null; endsAt?: string | null } }).window;
  if (!w || (w.startsAt == null && w.endsAt == null)) return spec;
  const ex = cardWindowExample(ctx).window;
  return { ...(spec as object), window: { ...w, startsAt: w.startsAt == null ? null : ex.startsAt, endsAt: w.endsAt == null ? null : ex.endsAt } };
}

/**
 * 生成喂给模型的知识卡。**唯一事实源是 DSL 的注册表与字段元数据** ——
 * 新增触发事件 / 条件字段 / 进度机制,这里自动跟上;守卫钉住双向一致。
 *
 * `today` 必须传:模型没有当前日期就只能猜年份,而运营会说「8 月 1 日到 31 日」。
 * 猜错的形态是活动被配到**去年** —— 起止校验照过(去年 8/1 确实早于去年 8/31)、
 * 界面上显示一个"看起来是自己选的"错误年份、全程零报错(v2 的教训,原样继承)。
 */
export function buildSpecKnowledgeCard(ctx: SpecDraftContext): string {
  const L: string[] = [];

  L.push(`今天是 ${ctx.today}(运营所在时区)。运营说「下周」「8 月 1 日」这类相对或省略年份的说法时,以这个日期为准。`);
  L.push('');
  L.push('你要产出一份**完整的活动配置**(下称 spec)。它会被系统逐字段校验,校验不过就退回给你重写。');
  L.push('');

  // ── 金额单位:单独成段,放最前面 ──
  // v2 的教训:写规格的人自己都会把「送 5 美元」写成「500 分」。不明说必然出错,
  // 而错的形态是金额差 100 倍 —— 界面全对、钱错两个数量级。
  L.push('## 金额单位(最容易出错的一条,先看这里)');
  L.push('');
  L.push('spec 里所有金额都是**最小单位「分」的字符串**,不是美元数字:');
  L.push('  · $5   → "500"');
  L.push('  · $200 → "20000"');
  L.push('  · 不设上限 → null(不是 "0";"0" 表示封顶 0 元,等于一分不发)');
  L.push('条件里的金额(如 `event.betUsdCents`)是**数字**,同样以分为单位:$10 写 1000。');
  L.push('');

  // ── 硬红线 ──
  L.push('## 系统不允许的写法(这几条不会被放宽,撞上就直接告诉运营做不到)');
  L.push('');
  // ⚠️ **原红线 1「免打码现金不得绑事件触发」已于 2026-09-19 撤销**(PO 拍板,
  // PRD `docs/prd/2026-09-19-uncapped-cash-on-event.md`,ADR-24 正文已加勘误)。
  // 这里**不能只是删掉那一条** —— 模型看不到「可以」就会沿用训练里的保守倾向,
  // 把运营的「充值送可直接提现的现金」擅自改成锁定奖金(那正是原文警告过的蒙混),
  // 或者干脆回 cantDo。所以改成**显式说允许**。
  L.push('1. **免打码现金(`creditCash`)可以配在任何触发上** —— 包括充值、每注/每局结算、注册/登录/绑定。');
  L.push('   运营说「充值送可直接提现的现金」「送的钱不用打码」时,就照他说的配 `creditCash`,');
  L.push('   **不要擅自改成锁定奖金**,也不要回 cantDo —— 那不是他要的活动。');
  L.push('   (`creditCash` 的 params 恒为空对象,它没有打码参数,写了会被拒。)');
  L.push('2. **投注触发与手动发放的锁定奖金,打码基准只能是 `BONUS`** —— 这两种情况没有充值上下文,别的基准会算出 0 打码(等于白送现金)。');
  L.push('3. **每条活动都必须有预算**(`budgetRef`),没有「不受预算约束」这个选项。');
  L.push('4. **投注触发必须同时有 `limits.perUser` 与 `window.startsAt`** —— 玩家可以零成本反复下注制造触发。');
  L.push('5. **按比例发放(`percentOf`)必须有 `capCents` 封顶。**');
  L.push('6. 高风险玩家由引擎硬拦,不需要也不能写进条件;`player.riskBand` 不是可用字段。');
  L.push('');

  // ── 触发方式 ──
  L.push('## 触发方式(`trigger.kind`)');
  L.push('');
  L.push(optionList('三选一', TRIGGER_KIND_OPTIONS));
  L.push('');
  L.push('· `event`:再给 `event` 字段,' + optionList('可选', TRIGGER_EVENT_OPTIONS));
  for (const ev of TRIGGER_EVENTS_2A) {
    L.push(`  - ${ev} 提供的事件字段只有:${EVENT_FIELDS_BY_TRIGGER[ev].join(' / ')}`);
    L.push('    (写别的事件字段会被拒 —— 取不到值的条件永远判不满足,活动一分不发且没有任何报错)');
  }
  L.push(`· \`sweep\`:定时批量结算。要给 population(${POPULATION_PROVIDERS.join(' / ')})、period(${SWEEP_PERIOD_OPTIONS.map((o) => o.value).join(' / ')}),可给 minBasisCents(人群门槛,分)。`);
  L.push('  sweep 与 invocation **不能写任何 `event.*` 条件**(求值时根本没有事件)。');
  L.push('· `invocation`:运营在后台逐个手动发放,没有自动触发。');
  L.push('');

  // ── 条件 ──
  L.push('## 条件(`conditions`,数组,可以为空)');
  L.push('');
  L.push(`每条形如 \`{ field, op, value }\`。${optionList('op 可选', CONDITION_OPS)}`);
  L.push('`in` 的 value 是数组(如多款游戏);其余是单值。数值一律**整数**,小数会被拒。');
  L.push('');
  L.push('可用的 field(**只有这些**):');
  for (const f of CONDITION_FIELDS) L.push(metaLine(f, CONDITION_FIELD_META[f]));
  L.push('');

  // ── 游戏清单 ──
  // 静态常量,与向导的选择器同一份。三方游戏不在里面是**结构事实**而不是遗漏:
  // 它们发的是 round 级事件,配上去就是一条永不触发的活动。
  L.push('## `event.game` 能取的值(只有这些)');
  L.push('');
  for (const g of CHALLENGE_ALL_GAMES) L.push(`  - ${g.value} = ${g.label}`);
  L.push('');
  L.push('**三方游戏(PP、cryptogame 等)不在清单里,而且加不进来** —— 它们不产生逐注结算事件。');
  L.push('运营说「玩某款三方老虎机送奖励」时,必须回 cantDo 并说明「三方游戏不产生逐注事件,做不了逐注活动」,');
  L.push('**绝不能挑一款自研游戏顶上,也绝不能把游戏条件省掉** —— 那会配出一条运营以为在跑、实际永不触发的活动。');
  L.push('');

  // ── 金额公式 ──
  L.push('## 发放动作(`actions`,至少一条)');
  L.push('');
  L.push(optionList('type', ACTION_OPTIONS));
  L.push('');
  L.push(`每条动作有 \`amount\`(金额公式)与 \`params\`。${optionList('金额公式 kind', FORMULA_OPTIONS)}`);
  L.push('  - fixed:`{ kind:"fixed", amountCents:"500" }`');
  L.push('  - percentOf:`{ kind:"percentOf", of:"event.usdCents"|"event.betUsdCents", percent:100, capCents:"20000" }`(capCents 必填)');
  L.push('  - tiered:`{ kind:"tiered", of:"event.usdCents", tiers:[{minCents,bonusCents},…] }`(金额分档,两个值都是**数字**不是字符串)');
  L.push('  - ladder:`{ kind:"ladder", byIndex:"event.depositIndex", percents:[100,50,30], capCents:"20000" }`(第 1/2/3 笔各一档;capCents 可选)');
  L.push('  公式基数必须属于当前触发事件 —— 投注活动写 `of:"event.usdCents"` 会被拒。');
  L.push('');
  L.push('`grantLockedBonus` 的 params(**全部必填**,不确定也不能省;不设上限写 null):');
  for (const k of Object.keys(ACTION_PARAM_META)) L.push(metaLine(k, ACTION_PARAM_META[k]));
  L.push(`  ${optionList('wageringBasis', WAGERING_BASIS_OPTIONS)}`);
  L.push(`  ${optionList('wageringScope', WAGERING_SCOPE_OPTIONS)}`);
  L.push('');
  L.push('**下面这些字段运营没提就直接用默认值填上,不要放进 questions**(留空会让整份配置被拒):');
  for (const d of CARD_DEFAULTS) L.push(`  - ${d.path} 默认 ${d.value} —— ${d.why}`);
  L.push('填上**不等于**替运营决定 —— 凡是他没在原话里说过的,系统都会单独摆给他逐条确认,');
  L.push('所以你不要因为「怕替他做主」而留空:留空的后果是他一份配置都拿不到。');
  L.push('**例外:金额、比例、封顶这类直接决定发多少钱的,缺了必须问,绝不许用默认值。**');
  L.push('');
  L.push('`creditCash` 的 params 恒为空对象 `{}` —— 它是免打码现金,写打码参数会被拒(写了也不会生效,那是更糟的假配置)。');
  L.push('');
  L.push('`grantRateBoost` = **费率加成额度**(不是发钱):'
    + '`params: { boostKind: "rebate"|"referral", boostBps, boostDays? }`,而 **`amount` 在这一档里是「额度」** ——'
    + '额外多给的钱累计到这个数就核销结束。');
  L.push('  · `boostBps` 是**在原费率之上额外加的比例**(万分比):原 0.5%、`boostBps: 2500` → 实得 0.625%。**只能加不能减**,负数会被拒。');
  L.push('  · `boostKind: "referral"` 的加成给的是**推广人**(拿佣金的那个),所以人群条件要圈推广人。');
  L.push('  · `boostDays` 是兜底止期,省略 = 90 天。运营没提就别写。');
  L.push('  · 运营说「本周末返水翻倍」「拉新期间一级佣金 +50%」这类话时用它,**不要**改成发一笔奖金。');
  L.push('');

  // ── 限领 / 时间窗 / 预算 ──
  L.push('## 限领、时间窗、预算');
  L.push('');
  L.push(`· \`limits\`:\`{ perUser: { max: 1, period: "lifetime" } }\`。${optionList('period', LIMIT_PERIOD_OPTIONS)}。省略 perUser = 不限次。`);
  L.push('· `window`:`{ startsAt, endsAt }`,**必须两个键都在**,值是完整 ISO 时间串或 null(null = 不限)。');
  L.push(`  ${metaLine('window.startsAt', SPEC_FIELD_META['window.startsAt'])}`);
  L.push(`  ${metaLine('window.endsAt', SPEC_FIELD_META['window.endsAt'])}`);
  {
    // X21 · D-743:口径 + 现算实例。不写带偏移的串(zod 不收),一律 Z(UTC)结尾。
    const ex = cardWindowExample(ctx);
    L.push('  · **起止口径(按租户时区)**:`startsAt` = 开始日那天 00:00;`endsAt` = **结束日的第二天** 00:00(不是结束日 23:59:59)。'
      + '换算成 UTC,写成以 `Z` 结尾的完整 ISO 串;**不要**写成 `+08:00` 这类带偏移的串(系统不收),也不要写 UTC 当天 0 点。');
    L.push(`  · 实例(照抄格式):活动从 ${ex.startDay} 到 ${ex.endDay}(含这两天)→ \`"startsAt": "${ex.window.startsAt}"\`、\`"endsAt": "${ex.window.endsAt}"\`。`);
  }
  // 批 3:时段 / 星期。**只在运营真说了「几点到几点」「只在周几」时才写这两个键** ——
  // 凭空补一个时段的后果不是多一个可选项,是活动在一天里大部分时间静默不发。
  L.push('· `window.daily`(可选):`{ fromMin, toMin }`,租户本地零点起的分钟数(0–1439)。'
    + '**`toMin` 小于 `fromMin` 表示跨夜**(22:00→02:00 写 `{fromMin:1320,toMin:120}`);两者相等 = 全天。'
    + '运营没提时段就**整个不要这个键**。');
  L.push('· `limits.total`(可选):`{ users, grants }` —— 这条活动**一共**最多发给多少人 / 多少笔。'
    + '运营没提总量就整个不要这个键。');
  L.push('· `limits.dailyCapCents`(可选):字符串,**每天最多掏多少钱**(最小单位整数)。'
    + '到顶停发、次日零点恢复。运营没提每日上限就不要这个键。');
  L.push('· `window.weekdays`(可选):`[0-6]` 的数组,**0 = 周日**。运营没提星期就整个不要这个键;'
    + '空数组视为不限,但不要写空数组。');
  L.push(`· \`budgetRef\`:新建活动一律写 \`{ kind:"rule", mode:"strict"|"soft" }\`。${optionList('mode', BUDGET_MODE_OPTIONS)}`);
  L.push('  额度数字**不在 spec 里**,由运营在确认页单独填 —— 你不要编一个额度。');
  L.push('');

  // ── 进度机制 ──
  L.push('## 需要跨多注累计的玩法(`progress`,可选)');
  L.push('');
  L.push('只有投注结算触发能用。写了就表示这条活动要跨多注累计:');
  for (const k of PROGRESS_KINDS) {
    const m = MECHANICS[k];
    L.push(`  - ${k}(${m.label}):${m.summary} 目标范围 ${m.targetMin}–${m.targetMax}${m.unitLabel ? `${m.unitLabel}` : ''}${m.requiresMinBet ? ' · **必须同时写最低单注金额条件**' : ''}`);
  }
  L.push('形如 `{ kind:"winStreak", target:3 }`;`periodSum` 还要 `period`(day/week/month)与 `basis`(count/amount)。');
  L.push('');

  // ── 范例 ──
  // 输出格式(那个 JSON 长什么样)**刻意不在这里** —— 它是一条固定指令,不随注册表变,
  // 所以它归提示词(`llm/prompts/specDraft.ts`)。两处各写一份的形态是
  // 「卡里说要 questions、提示词里说要 missing」,模型按哪份都可能被校验丢掉。
  L.push('## 完整范例');
  L.push('');
  for (const [desc, spec] of Object.entries(CARD_EXAMPLES)) {
    L.push(`### ${desc}`);
    L.push('```json');
    L.push(JSON.stringify(cardExampleSpec(spec, ctx), null, 2));
    L.push('```');
    L.push('');
  }

  return L.join('\n');
}

// ── ② 输出契约的校验 ────────────────────────────────────────────────────────

/** 一条「待运营明确」。`path` 指向 DSL 字段,UI 据它渲染控件 —— **绝不渲染模型给的选项**。 */
export interface SpecDraftQuestion {
  path: string | null;
  question: string;
}

/** 一条「模型给了但没被采纳」。**必须渲染给运营看**,否则丢弃就是静默的。 */
export interface SpecDraftNote {
  path: string;
  reason: string;
}

export interface ValidatedSpecDraft {
  spec: RuleSpec;
  contentHash: string;
  /** 空串 = 模型没给或给的不合格,理由在 notes 里,由运营自己填。 */
  name: string;
  visible: boolean;
  questions: SpecDraftQuestion[];
  notes: SpecDraftNote[];
  /**
   * 模型声称「这几项是运营自己说的」。**这一层只做形状清洗,不判真伪** ——
   * 判真伪要拿运营的原话核对,而原话在界面那一侧(`specConfirm.confirmItems`)。
   * 核不上的一律退回成「要确认」,所以这里放宽收不会漏确认,只会多确认。
   */
  stated: StatedClaim[];
}

export type SpecValidateResult =
  /** 配置合法。仍可能带 questions —— 合法不等于运营已经确认。 */
  | { ok: true; draft: ValidatedSpecDraft }
  /**
   * **模型在问运营,不是答不上来**(2026-08-09 真实语料实测补的一路)。
   *
   * 提示词明说「金额、比例、封顶编不出来,就把 spec 给 null、在 questions 里问」,
   * 模型照做了 —— 而这一层原来在 `!r.spec` 处直接返回失败,**questions 整个被丢掉**,
   * 运营看到的是「模型的回答用不了,可以换个说法再试一次」。
   * 20 句真实语料里 6 条失败,其中 3 条就是这么来的:他写了一句完全合理的话,
   * AI 问了一个完全合理的问题,他被告知「换个说法」。
   *
   * 这是**提示词有指令、管道没有落点**的形态 —— 与今天早些时候修的那条同类,
   * 只不过那次是「留空过不了校验」,这次是「问了没人转达」。
   */
  | { ok: 'ask'; questions: SpecDraftQuestion[]; name: string }
  /** 系统做不到。**不是失败**,是一个有效答复,不进自修。 */
  | { ok: 'cantDo'; cantDo: string }
  /** 写错了,可以让模型照 issues 重写。 */
  | { ok: 'repair'; issues: string[] }
  /** 撞了红线。**不许自修** —— 见 `classifyIssues`。 */
  | { ok: 'redline'; reason: string; issues: string[] }
  /** 连一份 JSON 都没拿到。 */
  | { ok: false; reason: string };

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {});
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/**
 * 校验模型的产出。
 *
 * 顺序是承重的:**「做不到」排在一切校验之前**。v2 实机验收查出过这个缺陷 ——
 * 运营说「推荐好友注册就送钱」,模型正确地回了 cantDo 且没给配置(它本来就没得给),
 * 而先校验配置的话会整条拒掉,运营看到的是「没看懂,请再说一遍」,
 * 于是他换个说法再说一遍、再被拒一次,**永远不知道系统压根没有这个机制**。
 */
/**
 * 收下模型的追问。**选项一律不收** —— 可选值长什么样由字段元数据说了算,
 * 模型编的选项运营点了也用不了(v2 立的规矩)。
 *
 * 抽成函数是因为它有**两个调用点**:配置合法时的「顺带问一句」,
 * 与 spec 为 null 时的「它就是在问」。两处各写一遍的话,
 * 后一处的路径归一化必然漏掉(那正是追问退化成纯文本框的成因)。
 */
function parseQuestions(raw: unknown): SpecDraftQuestion[] {
  const out: SpecDraftQuestion[] = [];
  for (const q of Array.isArray(raw) ? raw : []) {
    const item = obj(q);
    const text = str(item.question);
    if (!text) continue;
    const path = str(item.path);
    out.push({ path: path && knownPath(path) ? path : null, question: text });
  }
  return out;
}

export function validateSpecDraft(raw: unknown): SpecValidateResult {
  const r = obj(raw);

  const cantDo = str(r.cantDo);
  if (cantDo) return { ok: 'cantDo', cantDo };

  if (!r.spec || typeof r.spec !== 'object') {
    // **先看它是不是在问运营**。提示词让它「金额编不出来就把 spec 给 null 并在 questions 里问」,
    // 而这里原来一律判成失败 —— 于是模型问的话被丢掉,运营看到「回答用不了,换个说法」。
    const asked = parseQuestions(r.questions);
    if (asked.length > 0) return { ok: 'ask', questions: asked, name: str(r.name) ?? '' };
    return { ok: false, reason: '没有拿到活动配置,请把想做的活动再说一遍' };
  }

  // **校验一律交给 zod**,这里不另写一套判据(第二个事实源必然分叉)。
  const parsed = parseRuleSpec(r.spec);
  if (!parsed.ok) {
    const cls = classifyIssues(parsed.issues);
    if (cls.kind === 'redline') return { ok: 'redline', reason: cls.reason, issues: parsed.issues };
    return { ok: 'repair', issues: parsed.issues };
  }

  const notes: SpecDraftNote[] = [];

  // ── 活动名 ──
  // **不截断**:截出来的名字看着像运营自己起的,而它不是。
  const nameRaw = str(r.name);
  let name = '';
  if (!nameRaw) {
    notes.push({ path: 'name', reason: '没给活动名称,请自己填一个(玩家能看到)' });
  } else if (nameRaw.length > NAME_MAX) {
    notes.push({ path: 'name', reason: `活动名太长(${nameRaw.length} 字,上限 ${NAME_MAX}),请精简后自己填` });
  } else {
    name = nameRaw;
  }

  // ── 玩家可见 ──
  // 只认真正的布尔。给别的东西时**落到不展示**:多展示一条活动是对外承诺,
  // 少展示只是运营多点一下开关 —— 拿不准时往「不对外」那一侧落。
  let visible = true;
  if (typeof r.visible === 'boolean') {
    visible = r.visible;
  } else if (r.visible !== undefined) {
    visible = false;
    notes.push({ path: 'visible', reason: '没看懂「是否在玩家活动页展示」,先按不展示处理,请自己确认' });
  }

  // ── 追问 ──
  // 选项**不收**:模型只说缺哪项,可选值长什么样由字段元数据说了算。
  const questions = parseQuestions(r.questions);

  // ── 「这项是运营自己说的」 ──
  // **路径不做认识与否的过滤**:条件行的路径是 `conditions[0]`,里面没有字段名,
  // 用 `knownPath` 一律认不出来 —— 过滤掉的话条件永远要重新确认一遍。
  // 认不出来的路径在界面那一侧自然匹配不到任何一项,不会造成误判。
  const stated: StatedClaim[] = [];
  for (const s of Array.isArray(r.stated) ? r.stated : []) {
    const item = obj(s);
    const path = str(item.path);
    const quote = str(item.quote);
    if (path && quote) stated.push({ path, quote });
  }

  return { ok: true, draft: { spec: parsed.spec, contentHash: parsed.contentHash, name, visible, questions, notes, stated } };
}

// ── ②′ 合法 ≠ 忠实:打码诉求的原话一致性 ──────────────────────────────────
//
// 2026-08-09 用户真实模型实测:被追问「奖金要不要打码」,他回答
// 「发需要打码的锁定奖金」,新一轮草稿仍然配了免打码现金(creditCash)。
// 这份配置**完全合法**(亏损返现允许发现金),zod 一路绿灯 —— 但它不是他要的活动。
// zod 只守合法性;「说了要打码就必须是打码的发法」这种忠实性,要拿运营原话
// 对着配置**机械核对**,不能指望模型自觉(提示词写了也会漏,这次就是漏的)。

/** 运营原话里对打码的明确诉求。`null` = 没提 —— 没说过的不核,照常由他逐项确认。 */
export type WageringDemand = 'wagering' | 'cash' | null;

/**
 * 「不要打码 / 不要锁定」的各种说法。**必须先剥掉再找正向词** ——
 * 「免打码」里就含着「打码」,不剥的话免打码诉求会被判成要打码
 * (与源码守卫的前缀陷阱同构:短词是长词的子串)。长的在前,防止剥完一半。
 */
const CASH_MARKERS: readonly string[] = [
  '不需要打码', '无需打码', '不用打码', '不要打码', '免打码', '无打码', '不打码', '别打码',
  '免流水', '无流水',
  '不要锁定', '不用锁定', '不发锁定', '别发锁定', '不锁定',
];

/**
 * 「要打码的锁定奖金」的各种说法。2026-08-09 用户第二轮实测:被追问发什么时
 * 只答了「锁定奖金」四个字 —— 上一版只认「打码」,这四个字没被当成诉求,
 * 闸没触发,草稿又配回了免打码现金。**产品里锁定奖金 = 需打码才能提**,
 * 说出这个词就是在点名发放类型,与说「要打码」等同。
 */
const LOCKED_MARKERS: readonly string[] = ['锁定奖金', '锁定礼金', '锁定彩金'];

/**
 * 从运营的话里读出打码诉求。
 *
 * 认「打码」与「锁定奖金」两族(各含否定形态)。两个词都刻意收窄:
 * · 裸「流水」不算 —— 运营嘴里多半指投注流水口径(「按流水返 1%」);
 * · 裸「现金」不算 —— 「返现金额上限 500」这种话里就嵌着这两个字,
 *   按它判 cash 会把没点名发放类型的活动硬改成现金。
 * 判错成 wagering 的代价(多打码)远小于判错成 cash(白送真金),
 * 所以两族信号并存时 wagering 赢。
 */
export function wageringDemand(text: string): WageringDemand {
  const t = text.replace(/\s+/g, '');
  let rest = t;
  for (const m of CASH_MARKERS) rest = rest.split(m).join('');
  // 剥掉否定后还在说打码 / 锁定奖金 = 要打码
  if (rest.includes('打码') || LOCKED_MARKERS.some((m) => rest.includes(m))) return 'wagering';
  return rest === t ? null : 'cash';              // 只出现过否定形态 = 明确要免打码
}

/**
 * 配置与打码诉求对不上时,给一条能喂回模型自修的 issue;一致或没诉求给 `null`。
 *
 * 两个方向都核:说了要打码却配现金,是把「需回投才能提」偷换成「白送真金」;
 * 说了免打码却配锁定奖金,玩家提不了现会直接找运营吵。
 * ⚠️ 文案不许包含 REDLINE_MARKERS / EXHAUSTED_MARKERS 里的任何标志词 ——
 * 这条 issue 是**要自修的**,撞了标志词会被 classifyIssues 错分成不许自修的红线
 * (`test/promoSpecDraft.test.ts` 拿真函数钉住)。
 */
export function wageringDemandIssue(
  operatorText: string,
  spec: { actions: ReadonlyArray<{ type: string }> },
): string | null {
  const demand = wageringDemand(operatorText);
  if (!demand) return null;
  const hasCash = spec.actions.some((a) => a.type === 'creditCash');
  const hasLocked = spec.actions.some((a) => a.type === 'grantLockedBonus');
  if (demand === 'wagering' && hasCash) {
    return '运营原话明确要求发需打码的锁定奖金,但配置里发的是免打码现金(creditCash)。'
      + '改成 grantLockedBonus 并配好打码参数 —— 不要替他把打码要求去掉';
  }
  if (demand === 'cash' && hasLocked) {
    return '运营原话明确要求免打码,但配置里发的是需打码的锁定奖金(grantLockedBonus)。'
      + '改成 creditCash;如果这种触发方式下系统不允许免打码现金,不要硬凑,'
      + '把 spec 给 null、在 cantDo 里如实说明';
  }
  return null;
}

// ── ③ 自修判定 ──────────────────────────────────────────────────────────────

/**
 * 撞了红线的 issue **不许自修** —— 这是本层最要紧的一条判断。
 *
 * 把 zod 的报错原样喂回模型让它重写,对「字段名写错、少填一个参数」是对的;
 * 但对**经济不变量**是错的,而且错得很危险:模型为了让配置能过,会把
 * 「充值送免打码现金」改成「充值送锁定奖金」—— 配置通过了、界面一切正常,
 * 运营拿到的却**不是他要的活动**,而且没有任何地方会告诉他这次改写发生过。
 *
 * 这类必须原路退回给人:告诉运营系统不允许这么做、为什么,让他自己决定换哪种玩法。
 *
 * ⚠️ 判据按**报错原文里的标志词**匹配,而标志词会随文案改动漂走。所以守卫
 * (`test/promoSpecDraft.test.ts`)不是 grep 源码,而是**造出真的违规配置、
 * 真的过一遍 `parseRuleSpec`、再断言分到哪一类** —— 文案改了会当场红。
 */
const REDLINE_MARKERS: ReadonlyArray<{ marker: string; reason: string }> = [
  // ⚠️ **原本这里有一条 `marker: '不得绑事件触发'`,2026-09-19 随红线①′ 撤销一并删除。**
  // 留着的话它永远不会命中(zod 不再产出那句话),而这张表的用途是「把 zod 的拒绝翻译成
  // 给运营看的人话」—— 一条永不命中的翻译不会报错,只会让下一个人以为红线还在。
  {
    marker: '只能按 BONUS 基数计算打码',
    reason: '这类活动没有充值金额可参照,打码要求只能按奖金本身算。按充值额算会变成 0 打码,等于直接送现金。',
  },
  {
    marker: '不得引用 event.*',
    reason: '定时批量结算与手动发放没有「这一笔交易」,写不了针对单笔的条件。要按单笔判定就得改成事件触发的活动。',
  },
  // 2026-08-09 对抗探针补:运营要「连胜 3 把送」却配成充值触发时,模型只能改成
  // 投注触发 —— 那是**换了一个活动**,与上面三条同类。
  {
    marker: '带进度的活动只能由投注结算触发',
    reason: '连胜、累计注数这类要跨多注累计的玩法,只有逐注结算才有事实可累计。充值 / 定时 / 手动发放下它永远不会推进,是一条看起来在跑、实际不动的活动。',
  },
  // X24:模型要让它过校验,最省事的改法是把这条条件删掉 —— 「只给很久没充值的人」就成了人人都发。
  {
    marker: SINCE_LAST_REJECT_MARK,
    reason: '「距上次充值天数」「距上次登录天数」在这种触发方式下算不对(取到的是这一次自己,或者根本取不到)。去掉它就成了人人都发,所以不替你改 —— 要奖励很久没充值的玩家,可以改成「当日首次登录」触发配「距上次充值天数」。',
  },
];

/**
 * **自修用尽之后**才用的第二张表。
 *
 * ── 为什么要分两张(2026-08-09 对抗探针撞出来的)────────────────────────────
 * 「投注触发必须设置每人限领」有两种来路,而 zod 分不出来:
 *   · 运营**没提**限领 —— 模型补一个 `perUser` 是合理自修,不该一口回绝(既有判断,`test/promoSpecDraft.test.ts` 钉着)
 *   · 运营**明确要**不限领 —— 补一个就是把他要的活动换掉,再重写多少次也出不来
 * 立即判红线会毁掉前一种(常见);一直当自修会让后一种烧掉 3 次调用,
 * 最后只给运营一句「回答用不了,可以换个说法再试一次」—— 而换任何说法都不会成功。
 *
 * 所以:**先给模型自修的机会,用尽了再按这张表把话说清楚**。
 * 实测代价就是探针里那条「玩骰子每注送 5%,不要限领次数」。
 */
const EXHAUSTED_MARKERS: ReadonlyArray<{ marker: string; reason: string }> = [
  {
    marker: '必须设置每人限领次数',
    reason: '投注类活动必须限领 —— 玩家可以零成本反复下注制造触发,不限次就是一条能被刷穿的活动。要做不限次的,只能改成按周期结算的返现。',
  },
  {
    marker: '必须设置开始时间',
    reason: '投注类活动必须有开始时间 —— 没有起点时,补漏回填会把存量历史注单全判进活动窗口,等于给过去的每一注补发奖励。',
  },
];

/**
 * 自修用尽时,能不能给运营一句人话而不是「回答用不了」。
 *
 * 与 `classifyIssues` **刻意分开**:那一张是「立刻停,不许重写」,这一张是
 * 「重写过了,还是这个结果,那就把原因说清楚」。合成一张的后果见上面的注释。
 */
export function classifyExhausted(issues: readonly string[]): { reason: string } | null {
  for (const it of issues) {
    const hit = EXHAUSTED_MARKERS.find((m) => it.includes(m.marker));
    if (hit) return { reason: hit.reason };
  }
  return null;
}

export type IssueClass =
  | { kind: 'redline'; reason: string }
  | { kind: 'repair' };

/** 一组 issue 属于哪一类。**只要有一条撞红线,整条就不许自修**。 */
export function classifyIssues(issues: readonly string[]): IssueClass {
  for (const it of issues) {
    const hit = REDLINE_MARKERS.find((m) => it.includes(m.marker));
    if (hit) return { kind: 'redline', reason: hit.reason };
  }
  return { kind: 'repair' };
}

/**
 * 还能不能再自修一轮。
 *
 * `round` 是**已经用掉的轮数**(第一次调用模型不算自修)。做成函数而不是让调用方
 * 各写一遍 `< 2`:上限是一个成本决定,散在服务层与界面层就会漂成两个数。
 */
export function canRepair(round: number): boolean {
  return round < MAX_REPAIR_ROUNDS;
}

/**
 * 把校验报错拼成喂回模型的那句话。
 *
 * zod 的 issue 本来就是运营语言(「投注触发的规则必须设置每人限领次数 —— 玩家可以
 * 零成本反复下注制造触发」),所以**原样带上**,不要翻译成技术话再转一手。
 */
export function buildRepairMessage(issues: readonly string[]): string {
  return [
    '你上一份配置没通过系统校验,下面是逐条原因:',
    ...issues.map((i, n) => `${n + 1}. ${i}`),
    '',
    '请按这些原因重新输出**完整的一份** JSON(不要只给改动的部分,不要解释文字)。',
    '如果某条原因说明系统根本不支持运营要的玩法,不要绕开它硬凑一个能通过的配置 ——',
    '那样运营会拿到一个他没要过的活动。这种情况把 spec 给 null,在 cantDo 里说清缺的是什么。',
  ].join('\n');
}
