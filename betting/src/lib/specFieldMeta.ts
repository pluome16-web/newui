// 活动规则 DSL 的**字段元数据注册表** —— 零依赖叶子模块(只有类型,不 import 任何东西)。
//
// ── 为什么必须零依赖 ──────────────────────────────────────────────────────
// 三个消费方里有两个在**客户端组件**里(回读渲染、AI 追问卡片),而 `promoRules.ts`
// 的依赖链上有 `node:crypto` —— 浏览器打不进 `node:` 内置模块,整个构建会失败,
// 且 typecheck 与单测全绿、**只有真构建会红**(2026-08-05 那次生产停机就是这么来的)。
// 所以这里与 `promoFields.ts` 同一规格:除类型外什么都不引。
//
// ── 三个消费方共用一份 ────────────────────────────────────────────────────
//   ① 回读渲染(`specReadback`)—— 运营在确认页看到的那些话
//   ② AI 知识卡生成 —— 喂给模型的「系统能填什么」
//   ③ AI 追问卡片 —— 模型说缺哪项时,选项按这里渲染(**绝不渲染模型编的选项**)
// 各写一份的形态就是「AI 说的、界面画的、系统认的」三张皮:模型按自己那份产出一个
// 界面上根本没有的选项,运营点不了;或者界面把一个字段叫作另一个名字,运营确认的
// 与实际执行的不是一回事。

/** 一个可选值的人话标签。 */
export interface OptionMeta { value: string; label: string }

/** 值的渲染形态 —— 决定展示层怎么格式化,以及追问卡片渲染成什么控件。 */
export type ValueKind =
  | 'money'    // 最小单位(分)。**展示层必须走共享的 `fmtUsd`**,这里不自己拼 $
  | 'percent'  // 百分数(整数,100 = 100%)
  | 'count'    // 次数 / 天数 / 倍数
  | 'text'
  | 'bool'
  | 'enum';

export interface FieldMeta {
  /** DSL 里的路径,如 `event.usdCents` / `actions[].params.wageringMultiplier`。 */
  path: string;
  /** 运营语言的名字。 */
  label: string;
  kind: ValueKind;
  /** 一句人话说明:这个字段到底管什么。**写给不记得实现的人看**。 */
  hint?: string;
  /** enum 才有。 */
  options?: readonly OptionMeta[];
  /** 单位后缀(次/天/倍),`money`/`percent` 不用填。 */
  suffix?: string;
}

// ── 枚举值的人话标签(**单一事实源**)──────────────────────────────────────
// 向导的表单字段也从这里取,不在两处各写一份 —— 两份的形态是
// 「向导里叫 A、确认页叫 B」,而运营会以为那是两个不同的东西。

/** 打码基准:打码要求 = 基准 × 倍数。 */
export const WAGERING_BASIS_OPTIONS: readonly OptionMeta[] = [
  { value: 'BONUS', label: '按奖金 × 倍数' },
  { value: 'DEPOSIT', label: '按充值额 × 倍数' },
  { value: 'DEPOSIT_PLUS_BONUS', label: '按(充值 + 奖金)× 倍数' },
];

/** 打码贡献范围:哪些投注算进打码、算多少。 */
export const WAGERING_SCOPE_OPTIONS: readonly OptionMeta[] = [
  { value: 'ALL_GAMES', label: '全部游戏 100% 计入' },
  { value: 'GAME_PLANE', label: '按游戏配置的打码贡献比例' },
];

/**
 * 触发事件。**必须与 `promoRules.TRIGGER_EVENTS_2A` 逐个对齐** ——
 * 本文件是零依赖叶子(客户端组件直接引它),引不进 `promoRules`,所以这份是手抄的,
 * 由 `test/promoAccountTrigger.test.ts` 逐字比对钉住。
 *
 * ⚠️ 漏一项的两个后果,都零报错:① 确认页上那一行「触发时机」直接把事件代号
 * (`round.settled`)摆给运营看 —— `optionLabel` 查不到就回落成原值;
 * ② AI 生成配置时看到的可选清单少一项,它永远产不出那一类活动。
 * **`round.settled` 就是这么漏了 7 天的**(2026-09-12 加,2026-09-19 批 4 数同类时补上)。
 */
export const TRIGGER_EVENT_OPTIONS: readonly OptionMeta[] = [
  { value: 'deposit.credited', label: '玩家充值到账时' },
  { value: 'bet.settled', label: '玩家每一注结算时' },
  { value: 'round.settled', label: '玩家在三方游戏每结束一局时' },
  { value: 'user.registered', label: '玩家注册成功时' },
  { value: 'user.login', label: '玩家当天第一次登录时' },
  { value: 'wallet.bound', label: '玩家绑定收款地址时' },
];

/** 触发方式(DSL 的 `trigger.kind`)。 */
export const TRIGGER_KIND_OPTIONS: readonly OptionMeta[] = [
  { value: 'event', label: '按事件触发' },
  { value: 'sweep', label: '按周期批量结算' },
  { value: 'invocation', label: '由运营手动发放' },
];

/** 发放动作。 */
export const ACTION_OPTIONS: readonly OptionMeta[] = [
  { value: 'grantLockedBonus', label: '发锁定奖金(需打码才能提)' },
  { value: 'creditCash', label: '发免打码现金(直接可提)' },
];

/** 金额公式。 */
export const FORMULA_OPTIONS: readonly OptionMeta[] = [
  { value: 'fixed', label: '固定金额' },
  { value: 'percentOf', label: '按比例(封顶)' },
  { value: 'tiered', label: '按金额分档' },
  { value: 'ladder', label: '按第几笔递减' },
];

/** 每人限领的计数窗口。 */
export const LIMIT_PERIOD_OPTIONS: readonly OptionMeta[] = [
  { value: 'lifetime', label: '终身累计' },
  { value: 'day', label: '每天重置' },
  { value: 'week', label: '每周重置(周一起)' },
  // 批 3。**说清「1 号起」** —— 不说的话运营会以为是「从他配置那天起每 30 天」,
  // 而那是两种不同的周期,月底配的活动差别尤其大。
  { value: 'month', label: '每月重置(1 号起)' },
];

/**
 * 每人限领**按谁算**(批 1,PRD `2026-09-18-promo-p0-coverage` §3.3D)。
 *
 * `identity` 那一档的「同一人」判定**复用风控的多账户关联检测**(`risk.ts`),
 * 营销这边一条判定都不写 —— 各写一份的形态是「风控页说这两个号是一个人、
 * 活动却认为是两个人」,而两处代码单看都对。
 */
export const LIMIT_SCOPE_OPTIONS: readonly OptionMeta[] = [
  { value: 'account', label: '按账号(一个账号算一个人)' },
  { value: 'identity', label: '按身份(关联账号合起来算一个人)' },
];

/**
 * 「同一人」认哪几条边(批 1,PRD §3.3D)。**只有两条,不是需求文档列的五项**:
 * 手机号**全库没有这个字段**,独立的设备指纹也不存在(`risk.shareKey` 把 UA 与 IP
 * 拼成一个键,设备脱不开 IP)。把配不出来的维度摆在界面上,运营会以为自己防住了。
 *
 * 默认只勾提现地址(PRD §3.3D):它几乎不误伤;IP 被家庭宽带 / 网吧 / 移动网络共享,
 * 误伤的玩家只会看到「领不到」,所以默认关。
 */
export const IDENTITY_SIGNAL_OPTIONS: readonly OptionMeta[] = [
  { value: 'withdrawAddress', label: '同一个提现地址(推荐)' },
  { value: 'ipDevice', label: '同一个 IP / 设备(误伤面大)' },
];

/**
 * 账户状态那三个是非题的值集(批 1)。
 *
 * ⚠️ **值是字符串 `'true'`/`'false'`,不是布尔** —— 与 `WIN_OPTIONS` 同一形状,
 * 因为下拉控件的值只能是字符串。**落进配置前必须转回布尔**(判定在
 * `promoBlocks.compileCondition`,按 `CONDITION_FIELD_META[field].kind === 'bool'` 转),
 * 否则求值端 `looseEq(true, 'true')` 恒为 false —— 配得出来、永不命中、零报错(#221 同型)。
 */
export const YES_NO_OPTIONS: readonly OptionMeta[] = [
  { value: 'true', label: '是' },
  { value: 'false', label: '否' },
];

/** 批量结算的周期。 */
export const SWEEP_PERIOD_OPTIONS: readonly OptionMeta[] = [
  { value: 'DAILY', label: '每日结算' },
  { value: 'WEEKLY', label: '每周结算' },
  // 每月(2026-09-20,「累计存款阶梯」)。**对所有人群开放**,不是只给新人群用 ——
  // 亏损返现也能按月结,那是运营早就问过的能力。
  { value: 'MONTHLY', label: '每月结算' },
];

/** 参与门槛那一栏的提示,**按人群分叉**(2026-09-20)。
 *
 *  原来 `trigger.minBasisCents` 的 hint 写死「净亏损低于这个数的玩家不参与本期结算」。
 *  加了「按净存款圈人」之后那句话对新人群是**错的**,而运营配活动时只会照着它填 ——
 *  他会以为门槛比的是亏损,实际比的是存款,两者方向相反。
 *
 *  **不认识的人群返回通用句**,不要猜:猜错比不说更糟(运营会当真)。 */
export function minBasisHint(population: string | null | undefined): string {
  if (population === 'netDeposit') return '本期净存款(充值 − 提现)低于这个数的玩家不参与本期结算';
  if (population === 'netLoss') return '本期净亏损低于这个数的玩家不参与本期结算';
  return '低于这个数的玩家不参与本期结算(具体比什么,取决于上面选的人群)';
}

/** 批量结算的人群来源。 */
export const POPULATION_OPTIONS: readonly OptionMeta[] = [
  { value: 'netLoss', label: '按周期净亏损' },
  // 2026-09-20。标签写「净存款」而不是「累计充值」是**有意的**:基数是充值减提现
  // (PO 2026-09-20 定),写成「充值」的话运营会照着做宣传,而中途提过款的玩家
  // 达不到标 —— 他看到的宣传语是对的,结果是错的,客服说不清。
  { value: 'netDeposit', label: '按周期净存款(充值 − 提现)' },
];

/** 预算模式。**这两档的差别是真金** —— 严格模式一分不超,宽松只记录。 */
export const BUDGET_MODE_OPTIONS: readonly OptionMeta[] = [
  { value: 'strict', label: '严格(额度用完立即停发)' },
  { value: 'soft', label: '宽松(超了仍发,只记录告警)' },
];

/** 预算来源档。 */
export const BUDGET_KIND_OPTIONS: readonly OptionMeta[] = [
  { value: 'rule', label: '这条活动自己的额度' },
  { value: 'campaign', label: '挂在旧活动档案上(迁移产物)' },
];

/** 条件运算符。 */
export const CONDITION_OPS: readonly OptionMeta[] = [
  { value: 'eq', label: '等于' },
  { value: 'ne', label: '不等于' },
  { value: 'gte', label: '不低于' },
  { value: 'lte', label: '不高于' },
  { value: 'in', label: '属于其中之一' },
];

// ── 条件字段 ────────────────────────────────────────────────────────────────
// **与 `promoFields.CONDITION_FIELDS` 逐条对应**(守卫双向钉住:白名单里有的这里必须有,
// 这里有的白名单里也必须有)。少一条的后果是回读时那一行显示成裸字段名 `event.multiplier`,
// 运营看不懂就会跳过 —— 而跳过的可能正是决定发多少钱的那一条。
export const CONDITION_FIELD_META: Readonly<Record<string, FieldMeta>> = {
  'event.usdCents': { path: 'event.usdCents', label: '本次充值金额', kind: 'money', hint: '这一笔充值到账的金额' },
  'event.depositIndex': { path: 'event.depositIndex', label: '这是第几笔充值', kind: 'count', suffix: '笔', hint: '按玩家账户累计,首充 = 1' },
  // 批 1:**当天**第几笔。与上面那个是两件事,措辞必须一眼分得开 ——
  // 两个标签都叫「第几笔充值」的话,运营配「每日首存加赠」会随手点中终身那个,
  // 结果是只有账户首充那一次才发。
  'event.depositIndexToday': {
    path: 'event.depositIndexToday', label: '今天第几笔充值', kind: 'count', suffix: '笔',
    hint: '按你站点的时区分天,每天零点从 1 重新数。「每日首存加赠」就是它 = 1',
  },
  'event.betUsdCents': { path: 'event.betUsdCents', label: '本注投注额', kind: 'money' },
  'event.win': { path: 'event.win', label: '这一注是否中奖', kind: 'bool', hint: '按净赢判定(派彩 > 本金);和局不算赢也不算输' },
  'event.game': { path: 'event.game', label: '游戏', kind: 'enum', hint: '只有自研游戏与彩票会逐注触发;三方游戏不产生逐注事件' },
  'event.multiplier': { path: 'event.multiplier', label: '本注赔付倍数', kind: 'count', suffix: '倍', hint: '本注派彩 ÷ 本金' },
  // 充值维度(批 3,2026-09-12)。两者都是**枚举**,不是自由文本 ——
  // 让运营手打 'ARBITRUM' 的形态是打错一个字母就永不命中,而且零报错。
  'event.method': { path: 'event.method', label: '支付方式', kind: 'enum', hint: '这笔充值是加密还是法币' },
  'event.network': {
    path: 'event.network', label: '充值网络(链)', kind: 'enum',
    // ⚠️ 这句话要写出来:法币充值没有链,值是空的 —— 配了链的活动对法币天然不发。
    hint: '只有加密充值有链;法币充值这一项是空的,配了链的活动对法币充值不会发放',
  },
  'event.currency': {
    path: 'event.currency', label: '充值币种', kind: 'enum',
    // ⚠️ 要说清它**不是记账币种** —— 站点的账是美元记的,这一项问的是「他充的是哪种资产」。
    hint: '玩家实际充进来的那种币(USDT / USDC / 人民币…)。到账金额早已折成美元,这一项不影响金额',
  },
  'event.provider': {
    path: 'event.provider', label: '游戏厂商', kind: 'enum',
    hint: '自研游戏与六合彩算「自研」;其余是三方那一家。按厂商圈,不用逐个游戏挑',
  },
  // 分类与场馆(批 3)。**两者都是「这款游戏归在哪」,不是「这是哪款游戏」** ——
  // 按它们圈比逐个挑游戏稳:租户上架一款新游戏,它自动落进对应的分类/场馆,活动不用改。
  'event.category': {
    path: 'event.category', label: '游戏分类', kind: 'enum',
    hint: '玩家在大厅看到的那一层分类(老虎机 / 真人 / 彩票…)。租户自己新建的私有分类没有稳定标识,归不上的游戏不会命中',
  },
  'event.venue': {
    path: 'event.venue', label: '游戏场馆', kind: 'enum',
    hint: '与返水、打码用的是同一批场馆行 —— 在这里圈「真人厅」,和返水页上那个「真人厅」是同一个。没有场馆行收的游戏不会命中',
  },
  'player.vipLevel': { path: 'player.vipLevel', label: 'VIP 等级', kind: 'count', suffix: '级' },
  'player.country': { path: 'player.country', label: '国家 / 地区', kind: 'text' },
  'player.status': { path: 'player.status', label: '账号状态', kind: 'text' },
  'player.daysSinceRegister': { path: 'player.daysSinceRegister', label: '注册天数', kind: 'count', suffix: '天' },
  'player.checkinStreak': { path: 'player.checkinStreak', label: '连续签到天数', kind: 'count', suffix: '天' },
  'player.tags': { path: 'player.tags', label: '玩家标签', kind: 'text' },
  'player.valueBand': { path: 'player.valueBand', label: '价值档', kind: 'enum', hint: 'S/A/B/C;没有数据的玩家不参与定向' },
  'player.lifecycle': { path: 'player.lifecycle', label: '生命周期', kind: 'enum' },
  'player.churnScore': { path: 'player.churnScore', label: '流失分', kind: 'count', hint: '0–100,越高越可能流失;特征不足(空)的玩家不匹配任何条件' },
  // ── 账户当前状态(批 1)。四个都在**求值那一刻**现算,不是昨天的快照。 ──
  'player.balanceCents': {
    path: 'player.balanceCents', label: '当前可用余额', kind: 'money',
    // ⚠️ 要说清它**不含锁定奖金** —— 玩家在钱包页看到的那个数就是它,
    // 而「我的奖金」里打码中的钱不在里面。不说的话运营会按「他账上一共多少钱」配。
    hint: '玩家此刻能直接用、能提的现金,不含还在打码的锁定奖金。救援金一类活动靠它拦「手上还有钱的人」',
  },
  'player.hasWithdrawnInWindow': {
    path: 'player.hasWithdrawnInWindow', label: '本期提过款', kind: 'bool',
    hint: '本次结算周期里申请过提现(被驳回、打款失败退回的不算)。只能用在「周期结算」的活动上 —— 别的触发没有「本期」这个量',
  },
  'player.hasOpenWagering': {
    path: 'player.hasOpenWagering', label: '有进行中的打码', kind: 'bool',
    hint: '手上还有没打完的锁定奖金。与玩家在「我的奖金」里看到的「进行中」是同一笔账',
  },
  'player.depositedEver': {
    path: 'player.depositedEver', label: '以前充过值', kind: 'bool',
    hint: '这个账号至今有没有成功充值过。不能用在「充值到账」的活动上 —— 那一刻这笔已经入账、它恒为「是」;想表达首充请用「这是第几笔充值 = 1」',
  },
  'player.daysSinceLastDeposit': {
    path: 'player.daysSinceLastDeposit', label: '距上次充值天数', kind: 'count', suffix: '天',
    // 不能用在哪由 `promoSinceLastSpec` 说了算;这里写给人看,单测逐个触发对账。
    hint: '距他上一笔成功充值过了多少天。从没充值过的玩家取不到这个值,一律判不满足。'
      + '不能用在「充值到账」的活动上(取到的就是刚到账的这一笔),所以「很久没充、回来充值就送」现在配不出来;'
      + '也不能用在「注册成功」与「周期结算」的活动上(取不到,谁都不发)',
  },
  'player.daysSinceLastLogin': {
    path: 'player.daysSinceLastLogin', label: '距上次登录天数', kind: 'count', suffix: '天',
    hint: '距他上一次登录过了多少天(注册时那条不算)。'
      + '不能用在「当日首次登录」的活动上(取到的就是这一次登录),'
      + '也不能用在「注册成功」与「周期结算」的活动上(取不到,谁都不发)。'
      + '它比「距上次充值」容易被刷 —— 玩家登录一下就能重置,想防故意沉睡请优先用充值那一条',
  },
  // ── 账户类触发的三个事件字段(批 4,2026-09-19)────────────────────────────
  'event.referred': {
    path: 'event.referred', label: '经推广注册', kind: 'bool',
    // ⚠️ 要说清它问的是**注册那一刻**的事实,不是「他现在有没有上级」。
    hint: '注册时带着推广码 / 从推广链接进来的。它记的是注册那一刻的事实,之后人工改归属不会改变它',
  },
  'event.twoFactor': {
    path: 'event.twoFactor', label: '本次登录用了两步验证', kind: 'bool',
    hint: '这次登录输了动态码。补漏补回来的登录事件这一项恒为「否」—— 登录记录里没有这一项,补不出来',
  },
  'event.addressFamily': {
    path: 'event.addressFamily', label: '绑定的地址类型', kind: 'enum',
    hint: 'EVM 一个地址通吃所有以太系链,TRON 单独一类。绑定送一类活动常只对其中一类开',
  },
};

// ── 动作参数 ────────────────────────────────────────────────────────────────
/** 加成作用在哪一样。**与纯层 `promoBoostSpec.BOOST_KINDS` 同集合**,守卫钉着。 */
export const BOOST_KIND_OPTIONS: readonly OptionMeta[] = [
  { value: 'rebate', label: '返水' },
  { value: 'referral', label: '返佣(给推广人)' },
];

export const ACTION_PARAM_META: Readonly<Record<string, FieldMeta>> = {
  maxConvertCents: {
    path: 'maxConvertCents', label: '最多能转成真金', kind: 'money',
    hint: '打码完成后最多能变成可提现余额的金额;留空 = 不设上限',
  },
  expiryDays: { path: 'expiryDays', label: '奖金有效期', kind: 'count', suffix: '天', hint: '到期还没打完则全额没收' },
  wageringMultiplier: { path: 'wageringMultiplier', label: '打码倍数', kind: 'count', suffix: '倍', hint: '打码要求 = 基准 × 倍数' },
  wageringBasis: { path: 'wageringBasis', label: '打码基准', kind: 'enum', options: WAGERING_BASIS_OPTIONS },
  wageringScope: { path: 'wageringScope', label: '打码贡献范围', kind: 'enum', options: WAGERING_SCOPE_OPTIONS },
  // 费率加成额度(批 4b)。**「额度」那一项不在这里** —— 它就是动作的 `amount`,
  // 与另外两种动作共用同一套金额公式面(固定 / 比例 / 分档 / 递减)。
  boostKind: { path: 'boostKind', label: '加哪一样', kind: 'enum', options: BOOST_KIND_OPTIONS },
  boostBps: {
    path: 'boostBps', label: '加成比例', kind: 'percent',
    // ⚠️ 纯层写给运营看的句子里**不许有 markdown 星号** —— 页面只是把它塞进 antd 的
    // `<Text>`,星号会原样显示出来(守卫扫着,本仓库为这类字面星号修过一整页)。
    hint: '在这个玩家原本的比例之上额外加多少。原 0.5%、加成 25% → 实得 0.625%;只能加不能减',
  },
  boostDays: {
    path: 'boostDays', label: '兜底止期', kind: 'count', suffix: '天',
    hint: '额度没用完也到此作废,不补。留空 = 90 天 —— 额度制没有自然终点,所以一定有一个止期',
  },
};

// ── 顶层与其它字段 ──────────────────────────────────────────────────────────
export const SPEC_FIELD_META: Readonly<Record<string, FieldMeta>> = {
  'trigger.kind': { path: 'trigger.kind', label: '触发方式', kind: 'enum', options: TRIGGER_KIND_OPTIONS },
  'trigger.event': { path: 'trigger.event', label: '触发时机', kind: 'enum', options: TRIGGER_EVENT_OPTIONS },
  'trigger.population': { path: 'trigger.population', label: '人群来源', kind: 'enum', options: POPULATION_OPTIONS },
  'trigger.period': { path: 'trigger.period', label: '结算周期', kind: 'enum', options: SWEEP_PERIOD_OPTIONS },
  // ⚠️ **提示按人群分叉**(2026-09-20):原来写死「净亏损低于这个数…」,
  // 选了「按净存款」之后那句话是**错的**,而运营只会照着它填。
  // 判定单源 `minBasisHint`,后台与积木台共用 —— 各写一遍的形态是两个界面教出两套口径。
  'trigger.minBasisCents': { path: 'trigger.minBasisCents', label: '参与门槛', kind: 'money', hint: '低于这个数的玩家不参与本期结算(具体比什么,看上面选的人群)' },
  'window.startsAt': { path: 'window.startsAt', label: '开始时间', kind: 'text', hint: '留空 = 立即生效' },
  'window.endsAt': { path: 'window.endsAt', label: '结束时间', kind: 'text', hint: '留空 = 不自动结束' },
  'limits.perUser.max': { path: 'limits.perUser.max', label: '每人限领', kind: 'count', suffix: '次' },
  'limits.perUser.period': { path: 'limits.perUser.period', label: '限领周期', kind: 'enum', options: LIMIT_PERIOD_OPTIONS },
  'limits.perUser.scope': { path: 'limits.perUser.scope', label: '限领按谁算', kind: 'enum', options: LIMIT_SCOPE_OPTIONS },
  'limits.perUser.identitySignals': {
    path: 'limits.perUser.identitySignals', label: '「同一人」认哪几条', kind: 'enum', options: IDENTITY_SIGNAL_OPTIONS,
    hint: '提现地址是强信号、几乎不误伤;IP / 设备被家庭宽带、网吧、手机网络共享,勾上会误伤真实玩家,而他只会看到「领不到」',
  },
  // 批 3 的总量闸。**措辞要说清「会不会自己恢复」** —— 每天那一档明天回来、
  // 另外两档不会,而运营对着一条不发钱的活动最先要判的就是这件事。
  'limits.dailyCapCents': {
    path: 'limits.dailyCapCents', label: '每日发放上限', kind: 'money',
    hint: '这条活动每天最多掏这么多钱(按你站点的时区算);到顶就停发,第二天零点自动恢复',
  },
  'limits.perUserDailyCapCents': {
    path: 'limits.perUserDailyCapCents', label: '每人每日上限', kind: 'money',
    // ⚠️ 标签与上面那条只差三个字,所以提示里**必须把两者的差别说出来** ——
    // 运营在下拉里看到「每日发放上限」和「每人每日上限」两行,不说清就会配错一个。
    hint: '一个人每天最多从这条活动拿这么多(按你站点的时区算)。'
      + '与上面那条的区别是:那个管整条活动一天掏多少,这个管一个人一天拿多少。'
      + '到顶那一笔整笔不发,不会发个零头',
  },
  'limits.stackable': {
    path: 'limits.stackable', label: '可与其他活动叠加', kind: 'text',
    hint: '默认关:一笔充值只会命中一条活动(按优先级取第一条)。'
      + '打开之后这条活动变成「附加项」—— 玩家拿了主力奖励之后,这条照样发。'
      + '渠道加赠、时段加赠这类小额加赠通常要打开它',
  },
  'limits.total.users': {
    path: 'limits.total.users', label: '总人数上限', kind: 'count', suffix: '人',
    hint: '最多让这么多人参与;满了之后新玩家不再进入,已参与的玩家仍可按限领次数继续领',
  },
  'limits.total.grants': {
    path: 'limits.total.grants', label: '总笔数上限', kind: 'count', suffix: '笔',
    hint: '这条活动一共最多发这么多笔;到顶即停,不会自动恢复',
  },
  'budgetRef.kind': { path: 'budgetRef.kind', label: '预算来源', kind: 'enum', options: BUDGET_KIND_OPTIONS },
  'budgetRef.mode': { path: 'budgetRef.mode', label: '额度模式', kind: 'enum', options: BUDGET_MODE_OPTIONS },
  'budgetRef.campaignId': { path: 'budgetRef.campaignId', label: '关联的旧活动', kind: 'text' },
  'actions.type': { path: 'actions.type', label: '发什么', kind: 'enum', options: ACTION_OPTIONS },
  'amount.kind': { path: 'amount.kind', label: '金额怎么算', kind: 'enum', options: FORMULA_OPTIONS },
  'amount.amountCents': { path: 'amount.amountCents', label: '固定金额', kind: 'money' },
  'amount.of': { path: 'amount.of', label: '按什么算比例', kind: 'enum' },
  'amount.percent': { path: 'amount.percent', label: '比例', kind: 'percent' },
  'amount.capCents': { path: 'amount.capCents', label: '单笔封顶', kind: 'money', hint: '按比例算出来再多也不超过这个数' },
  'amount.tiers': { path: 'amount.tiers', label: '金额档位', kind: 'text' },
  'amount.byIndex': { path: 'amount.byIndex', label: '按第几笔取档', kind: 'text' },
  'amount.percents': { path: 'amount.percents', label: '逐笔比例', kind: 'text' },
  'progress.kind': { path: 'progress.kind', label: '玩法', kind: 'enum' },
  'progress.target': { path: 'progress.target', label: '达标目标', kind: 'count' },
  'progress.period': { path: 'progress.period', label: '累计窗口', kind: 'enum' },
  'progress.basis': { path: 'progress.basis', label: '累计口径', kind: 'enum' },
};

/**
 * 路径**归一形态**:去掉 `spec.` 前缀,把 `[0]` 与 `.0.` 两种下标写法统一成 `.0.`。
 *
 * 模型给的路径形态五花八门(实机见过 `spec.actions[0].params.expiryDays`、
 * `spec.actions.0.params.expiryDays`),而回读行给的是 `actions[0].params.expiryDays`。
 * 不归一的话两边一个都对不上,**而对不上是静默的** —— 界面照常显示,只是
 * 该给按钮的地方给了个空框、该跳过的确认项又冒出来问一遍。
 *
 * **保留下标**:`actions.0.…` 与 `actions.1.…` 是两个不同的东西,抹掉下标会让
 * 「第一个动作的封顶」被当成「第二个动作的封顶」。
 */
export function canonPath(path: string): string {
  return path.replace(/^spec\./, '').replace(/\[(\d+)\]/g, '.$1');
}

/** 去掉全部下标 —— 用来查元数据(元数据按字段登记,与第几条无关)。 */
export function stripIndex(path: string): string {
  return canonPath(path).replace(/\.\d+(?=\.|$)/g, '');
}

/**
 * 按路径取字段元数据。取不到就是 `undefined`(**不猜**)。
 *
 * 条件行的路径里没有字段名(`conditions[0]`),所以条件的元数据由调用方
 * 拿 `spec.conditions[i].field` 直接查 `CONDITION_FIELD_META`。
 */
export function metaForPath(path: string): FieldMeta | undefined {
  const key = stripIndex(path);
  if (CONDITION_FIELD_META[key]) return CONDITION_FIELD_META[key];
  if (SPEC_FIELD_META[key]) return SPEC_FIELD_META[key];
  // 回读把金额公式挂在动作下面(`actions[0].amount.capCents`),而元数据按 `amount.capCents` 登记
  const noAction = key.replace(/^actions\./, '');
  if (SPEC_FIELD_META[noAction]) return SPEC_FIELD_META[noAction];
  // 动作参数在 spec 里的完整路径是 `actions.params.x`,而元数据以裸键登记
  const tail = key.split('.').pop() ?? '';
  return ACTION_PARAM_META[tail];
}

/**
 * 这个字段路径认不认识 —— 认识才交给界面渲染成对应的控件(选项按钮 / 金额输入框)。
 *
 * 放在这个零依赖叶子里而不是 AI 那一层:**AI 追问卡片是客户端组件**,而 AI 那一层的
 * 依赖链上有 `node:crypto`(它要调 DSL 的 zod 校验)。放错地方的代价是 `next build` 直接失败,
 * 且 typecheck 与单测全绿 —— 2026-08-05 那次生产停机就是这么来的。
 */
export function knownPath(path: string): boolean {
  return Boolean(metaForPath(path));
}

/** 按 key 取标签,取不到就回退成原始 key(**不静默吞掉**:显示裸字段名总比什么都不显示好)。 */
export function optionLabel(options: readonly OptionMeta[], value: string): string {
  return options.find((o) => o.value === value)?.label ?? value;
}

// ─────────────────────────────────────────────────────────────────────────────
// 逐注口径 vs 整局口径:**同名字段,两种含义**(批 4a,2026-09-12)
//
// `round.settled`(每局结算,三方游戏)复用了 `bet.settled` 的字段名,而含义换了:
// `event.betUsdCents` 从「这一注下了多少」变成「这一局总共下了多少」,
// `event.multiplier` 从「本注派彩 ÷ 本金」变成「本局派彩 ÷ 本局总投注」。
// 这是 `promoRules.EVENT_FIELDS_BY_TRIGGER` 注释里明写的**对价 ②**:
// **标签必须按触发口径分叉,写死一种说法在另一种口径下就是错的。**
//
// ⚠️ 那条对价当时只写在注释里,`fieldLabelFor` 从来没被实现过(`promoRules.ts` 里
// 「判定在 promoBlocks.fieldLabelFor」指向的是一个不存在的函数)。代价已经兑现:
// 一条「每局结算」活动的玩家卡片上写着「单注不低于 $10.00」,而它判的是本局总投注 ——
// 玩家照着一注 $10 去玩,条件根本没满足。**知识写在注释里等于没写**,所以这次
// 把它落成这张表 + 下面这个函数,`test/promoPlayerTerms.test.ts` 逐字段钉住。
// ─────────────────────────────────────────────────────────────────────────────

/** 整局口径下要换一种说法的字段。**没列进来的字段两种口径通用**(游戏、场馆、是否中奖…)。 */
const PER_ROUND_META: Readonly<Record<string, { label: string; hint?: string }>> = {
  'event.betUsdCents': { label: '本局总投注额' },
  'event.multiplier': { label: '本局赔付倍数', hint: '本局派彩 ÷ 本局总投注' },
  'event.win': { label: '这一局是否中奖', hint: '按整局净赢判定(本局派彩 > 本局总投注)' },
};

/**
 * 字段的人话标签,**按触发口径取**。`event` 省略 = 逐注口径(既有调用点的行为一个字不变)。
 *
 * 取不到元数据时回退成原始字段名 —— 与 `optionLabel` 同一条兜底:
 * 显示裸字段名总比显示半截话好,而半截话会被当成 bug。
 */
export function fieldLabelFor(field: string, event?: string | null): string {
  if (event === 'round.settled') {
    const per = PER_ROUND_META[field];
    if (per) return per.label;
  }
  return CONDITION_FIELD_META[field]?.label ?? field;
}

/** 字段的补充说明,同样按触发口径取。没有说明返回 undefined。 */
export function fieldHintFor(field: string, event?: string | null): string | undefined {
  if (event === 'round.settled') {
    const per = PER_ROUND_META[field];
    if (per) return per.hint;
  }
  return CONDITION_FIELD_META[field]?.hint;
}

// ─────────────────────────────────────────────────────────────────────────────
// 积木台(2026-09-11,PRD `2026-09-11-promo-block-builder`)追加的三张表。
//
// **为什么加在这里而不是积木层**:本文件已经是「字段 → 运营看到的样子」的单一事实源
// (回读 / AI 知识卡 / AI 追问卡片三个消费方),积木面板是第**四**个。选项与分组各写一份的
// 形态是「面板里叫 A、回读里叫 B」,而运营会以为那是两个不同的东西。
// 值集的**语义**源头在别处(生命周期在 `profileEngine.LIFECYCLE_KEYS`、账号状态在
// schema 的 `UserStatus`),这里是它们的**运营措辞**;两边不一致由守卫钉住
// (`test/promoBlocks.test.ts`),不靠人同步 —— 那两个模块的依赖链进不了客户端包。
// ─────────────────────────────────────────────────────────────────────────────

/** 价值档。**没有「—」(空号)** —— 从未充值也从未下注的人不参与定向,这是 B2 定的口径。 */
export const VALUE_BAND_OPTIONS: readonly OptionMeta[] = [
  { value: 'S', label: 'S · 核心高价值' },
  { value: 'A', label: 'A · 高价值' },
  { value: 'B', label: 'B · 中坚' },
  { value: 'C', label: 'C · 低贡献' },
];

/** 生命周期六态。与 `profileEngine.LIFECYCLE_DICT` 同集合(守卫钉)。 */
export const LIFECYCLE_OPTIONS: readonly OptionMeta[] = [
  { value: 'new', label: '新手' },
  { value: 'growing', label: '成长' },
  { value: 'mature', label: '成熟' },
  { value: 'declining', label: '衰退' },
  { value: 'inactive', label: '未激活' },
  { value: 'churned', label: '流失' },
];

/** 账号状态。与 schema 的 `UserStatus` 同集合(守卫钉)。 */
export const ACCOUNT_STATUS_OPTIONS: readonly OptionMeta[] = [
  { value: 'ACTIVE', label: '正常' },
  { value: 'SUSPENDED', label: '已封禁' },
  { value: 'CLOSED', label: '已注销' },
];

/** 是否中奖。做成枚举而不是开关:条件行统一「字段 · 比较 · 值」三段,少一种控件形态。 */
/** 支付方式。值与 `deposit.credited.method` 的载荷**逐字一致**('crypto' / 'fiat')——
 *  这里写错一个字母的形态是「配得出来、永不命中、零报错」。 */
export const DEPOSIT_METHOD_OPTIONS: readonly OptionMeta[] = [
  { value: 'crypto', label: '加密充值' },
  { value: 'fiat', label: '法币充值' },
];

/** 收款地址的家族。值与 `WithdrawalAddress.family` / `wallet.bound` 的载荷**逐字一致**
 *  ('EVM' / 'TRON')—— 这里写错一个字母的形态是「配得出来、永不命中、零报错」。 */
export const ADDRESS_FAMILY_OPTIONS: readonly OptionMeta[] = [
  { value: 'EVM', label: 'EVM(以太 / Arbitrum 等)' },
  { value: 'TRON', label: 'TRON(波场)' },
];

export const WIN_OPTIONS: readonly OptionMeta[] = [
  { value: 'true', label: '中奖' },
  { value: 'false', label: '未中奖' },
];

/**
 * 条件字段在面板里的**分组**。分组是给运营找东西用的,与 DSL 的 `event.` / `player.`
 * 前缀**不是一回事** —— 「本次充值金额」前缀是 event,但运营找它会去「财务」那一组。
 *
 * `Record<string, …>` 而不是穷举 Record<ConditionField, …>:本文件零依赖,拿不到那个
 * 联合类型。漏登记的形态由守卫接住(每个白名单字段都必须有分组)。
 */
export const CONDITION_GROUP_OF: Readonly<Record<string, string>> = {
  'player.vipLevel': '会员', 'player.daysSinceRegister': '会员', 'player.valueBand': '会员',
  'player.lifecycle': '会员', 'player.checkinStreak': '会员', 'player.tags': '会员',
  'player.country': '会员', 'player.status': '会员', 'player.churnScore': '会员',
  'event.usdCents': '财务', 'event.depositIndex': '财务', 'event.depositIndexToday': '财务',
  'event.method': '财务', 'event.network': '财务', 'event.currency': '财务',
  // 账户当前状态(批 1)。**归「财务」而不是「会员」** —— 运营找「余额低于多少」
  // 会去财务那一组;`player.` 前缀只是 DSL 的分区,与面板分组不是一回事(见本表头注)。
  'player.balanceCents': '财务', 'player.hasWithdrawnInWindow': '财务',
  'player.hasOpenWagering': '财务', 'player.depositedEver': '财务',
  // 「距上次充值」归财务,「距上次登录」归会员 —— 按**运营脑子里它属于哪一类**分,
  // 不按 DSL 前缀分(本表头注那条)。
  'player.daysSinceLastDeposit': '财务', 'player.daysSinceLastLogin': '会员',
  'event.provider': '游戏',
  'event.category': '游戏', 'event.venue': '游戏',
  'event.game': '游戏',
  'event.betUsdCents': '投注', 'event.win': '投注', 'event.multiplier': '投注',
  // 账户类三型(批 4)。**按运营去哪一组找它来分**,不按 DSL 前缀(见本表头注):
  // 「经推广注册」「本次登录用了两步验证」是这个人的属性 → 会员;
  // 「绑定的地址类型」是收款那一侧的事 → 财务。
  'event.referred': '会员', 'event.twoFactor': '会员',
  'event.addressFamily': '财务',
};

/** 面板里分组的排列顺序。 */
export const CONDITION_GROUPS = ['会员', '财务', '游戏', '投注'] as const;

/**
 * 每个条件字段**允许的比较方式**。
 *
 * 不给全集是有原因的,每一条都对应一种「配得出来但不生效」:
 *  · 数值字段没有 `in`(求值的 `in` 是集合成员判定,对区间没有意义);
 *  · 枚举 / 文本字段没有 `gte` / `lte`(求值的大小比较只对 number 成立,字符串恒不满足);
 *  · `event.win` 只有 `eq`(`ne true` 与 `eq false` 是同一件事,两种写法只会让人以为有区别)。
 *
 * `player.tags` 的 `eq` 语义是**含有**(求值端数组用 `some` 比较),措辞在积木层按这个说。
 */
export const CONDITION_OPS_OF: Readonly<Record<string, readonly string[]>> = {
  'event.usdCents': ['gte', 'lte', 'eq', 'ne'],
  'event.depositIndex': ['eq', 'gte', 'lte', 'ne'],
  'event.depositIndexToday': ['eq', 'gte', 'lte', 'ne'],
  'event.betUsdCents': ['gte', 'lte', 'eq', 'ne'],
  'event.multiplier': ['gte', 'lte', 'eq', 'ne'],
  'event.win': ['eq'],
  'event.game': ['in', 'eq', 'ne'],
  // 批 3:两者都是枚举,**不给大小比较** —— 「支付方式 > 加密」没有意义,
  // 而给出来的形态是运营配得出一个永远判不满足的条件,零报错。
  'event.method': ['eq', 'ne'],
  'event.network': ['in', 'eq', 'ne'],
  'event.currency': ['in', 'eq', 'ne'],
  'event.provider': ['in', 'eq', 'ne'],
  // 分类 / 场馆:枚举,**不给大小比较**(同 method/network 那条理由)。
  'event.category': ['in', 'eq', 'ne'],
  'event.venue': ['in', 'eq', 'ne'],
  'player.vipLevel': ['gte', 'lte', 'eq', 'ne'],
  'player.daysSinceRegister': ['lte', 'gte', 'eq', 'ne'],
  'player.checkinStreak': ['gte', 'lte', 'eq', 'ne'],
  'player.churnScore': ['gte', 'lte', 'eq', 'ne'],
  'player.valueBand': ['in', 'eq', 'ne'],
  'player.lifecycle': ['in', 'eq', 'ne'],
  'player.status': ['eq', 'ne'],
  'player.country': ['in', 'eq', 'ne'],
  'player.tags': ['eq', 'ne', 'in'],
  'player.balanceCents': ['lte', 'gte', 'eq', 'ne'],
  // 是非题**只给 `eq`** —— 与 `event.win` 同一条理由:`ne true` 与 `eq false`
  // 是同一件事,两种写法只会让人以为有区别。
  'player.hasWithdrawnInWindow': ['eq'],
  'player.hasOpenWagering': ['eq'],
  'player.depositedEver': ['eq'],
  // 天数是数值:回归存送要的是「**不少于** 15 天」,所以必须给大小比较。
  // 只给 eq 的形态是运营只能配「恰好第 15 天回来的人」,那条活动几乎永不命中。
  'player.daysSinceLastDeposit': ['gte', 'lte', 'eq'],
  'player.daysSinceLastLogin': ['gte', 'lte', 'eq'],
  // 账户类三型(批 4):两个是非题只给 `eq`(同上那条理由);地址类型是枚举,
  // **不给大小比较** —— 「地址类型 > EVM」没有意义,给出来就是一条永不命中的条件。
  'event.referred': ['eq'],
  'event.twoFactor': ['eq'],
  'event.addressFamily': ['eq', 'ne', 'in'],
};

/**
 * 条件值的选项。**用函数而不是把 `options` 写进 `CONDITION_FIELD_META`** —— 那张表在本文件
 * 上方,常量初始化早于下方这几张表,写进去会在模块求值时撞 TDZ(运行时 ReferenceError,
 * 而 typecheck 不报)。
 *
 * `event.game` 不在这里:游戏清单要从彩票玩法表派生,那是积木层的事(见 `promoBlocks`)。
 * 返回 `undefined` = 这个字段不是选项型(填数字或文本)。
 */
export function conditionOptionsOf(field: string): readonly OptionMeta[] | undefined {
  switch (field) {
    case 'player.valueBand': return VALUE_BAND_OPTIONS;
    case 'player.lifecycle': return LIFECYCLE_OPTIONS;
    case 'player.status': return ACCOUNT_STATUS_OPTIONS;
    case 'event.win': return WIN_OPTIONS;
    // 账户状态那三个是非题(批 1)。**共用一份值集** —— 三处各写一份「是/否」的形态是
    // 某一处写成「有/没有」,而运营在同一张面板里读到两种说法。
    case 'player.hasWithdrawnInWindow':
    case 'player.hasOpenWagering':
    case 'player.depositedEver':
      return YES_NO_OPTIONS;
    case 'event.method': return DEPOSIT_METHOD_OPTIONS;
    // 账户类三型(批 4)。两个是非题**共用同一份「是/否」值集**(与账户状态那三个
    // 同一条理由:各写一份的形态是某一处写成「有/没有」,而运营在同一张面板里读到两种说法)。
    case 'event.referred':
    case 'event.twoFactor':
      return YES_NO_OPTIONS;
    case 'event.addressFamily': return ADDRESS_FAMILY_OPTIONS;
    default: return undefined;
  }
}
