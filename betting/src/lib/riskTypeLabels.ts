// 风控告警类型(`RiskFlag.type`)与提现复核原因(`Transaction.metadata.riskType` /
// `reviewReasons[].type`)的**唯一登记表**:英文代码 → 运营看得懂的中文名。
//
// 纯层:无 IO、无 `server-only`。风控告警页、提现审核页这两个**客户端组件**直接引它,
// 服务端的首页待办、站内信、每日摘要也从这里取 —— 中文名只有这一份。
//
// ── 为什么要收成一张(2026-09-18,战役「三方游戏修复」T09 · 风控盘点 #12)────────
// 此前有三份表:`risk.ts` 一份、风控页一份客户端副本、提现审核页一份。每加一种告警只改了
// 其中一份,另外两份就漂 —— PO 实机走查时风控告警页 4 行里 3 行类型显示成英文代码
// (`unanchored_credit` / `voided_round_credit` / `negative_balance`),另有两种
// (`manual_credit` / `payout_transfer_contested`)在哪张表里都没有。
//
// ── 加一种告警 = 只在这里加一行 ─────────────────────────────────────────────────
// 写入口的 `type` 参数收窄成 `RiskFlagType`(`raiseFlag` / `markWithdrawalForReview` 的签名,
// 直接写库处经 `riskFlagType(...)`),所以**写一个没登记的类型编译不过** —— 不用记得来改,
// 编译器会逼你来改。`test/riskTypeLabels.test.ts` 钉着「直接写库处必须经 `riskFlagType`」。

/** 作废后对方仍来入账(T11 ①)。 */
export const VOIDED_ROUND_CREDIT_FLAG = 'voided_round_credit';
/** 玩家欠款(负余额,T22);与 `FundsHoldReason` 的那一档同值。 */
export const NEGATIVE_BALANCE_FLAG = 'negative_balance';
/** 无前置下注的入账(T07);保护态的 `fundsHoldBy` 也由它派生。 */
export const UNANCHORED_CREDIT_FLAG = 'unanchored_credit';
/** 拆单提现(T52);提现审核页用它把「拆单」与其余「需审核」原因分开显示。 */
export const SPLIT_WITHDRAWAL_FLAG = 'split_withdrawal';

export const RISK_TYPE_LABELS = {
  large_bet: '大额投注',
  bet_velocity: '高频投注',
  large_withdrawal: '大额提现',
  rapid_withdrawal: '异常提现',
  multi_account: '多账户关联',
  large_deposit: '大额充值',
  deposit_velocity: '充值高频',
  chargeback: '充值退单',
  pass_through: '过账套现',
  // 拆单提现(T52,2026-09-20):同一玩家窗口内提现笔数达到阈值,疑拆成小额绕过单笔 / 每日额度。
  // 名字带「拆单」二字 —— 它就是运营在提现审核页「转人工原因」里读到的那句话(`withdrawal_rules` 的又一条命中项)。
  split_withdrawal: '拆单提现',
  big_win: '大额中奖',
  // 对冲下注(六合彩):两个已判定关联的号在同一期押对立面,疑似刷返佣。
  hedge_betting: '对冲下注(疑刷返佣)',
  bonus_leak: '退款后奖金已兑付',
  // 无锚入账(T07):对方在**没有前置下注**的情况下给玩家加钱。
  // 名字不叫「大额入账」—— 大小是次要的,要命的是这笔钱没有任何注可以对照。
  [UNANCHORED_CREDIT_FLAG]: '无前置下注的入账',
  // 欠款(T22):余额被冲正/退款压成负数。名字里带「欠款」而不是「负余额」——
  // 后者是现象,前者才说得出运营要干的那件事:**去追这笔钱**。
  [NEGATIVE_BALANCE_FLAG]: '玩家欠款(负余额)',
  // 作废后对方仍来入账(T11):我方已把这一局作废退款,对方随后补发派彩 —— 已被拒。
  // 名字说的是**两边结论分叉**,不是「有人想多拿钱」:多数情况下是对方的补推晚到。
  [VOIDED_ROUND_CREDIT_FLAG]: '作废后对方仍来派彩(已拒)',
  // 活动带来的人工稽核(2026-09-11,积木台批 2)。玩家拿了某条活动的钱,
  // 而那条活动要求这期间的提现人工过一遍 —— **不是他做错了什么**,名字要中性。
  promo_review: '活动要求人工稽核',
  // 风控判定本身失败时把提现转人工(fail-closed)。它说的是「我们没能判,所以请你来判」。
  risk_eval_error: '风控判定失败(已转人工)',
  // 只出现在提现复核原因里(不建风控标记):建单时玩家已是高风险画像,强制人工。
  high_risk_user: '高风险用户',
  // 人工入账(2026-08-31 资金板块盘点 #6 起叫「手工补记充值」;2026-09-19 T11 含义扩大,PO 批 PRD 即批这个新名字):
  // 凭操作员输入造出余额、链上 / 通道没有任何证明,每一笔真的入了账的都挂一条等人复核 ——
  // 确认到账(法币 / 加密)· 结算导入 · 手工补记四种来源(向 SGPay 反查的金额来自通道,不落)。
  // 名字说清「是人工入的账、要人看」,不暗示有人做错。
  manual_credit: '人工入账(待复核)',
  // 出款监听发现同一笔链上转账被两笔提现争用:疑似重复打款,一单一条。
  payout_transfer_contested: '出款转账被两笔提现争用(疑重复打款)',
} as const;

/** 登记过的类型。写 `RiskFlag.type` 与提现复核原因的入口都收窄成它。 */
export type RiskFlagType = keyof typeof RISK_TYPE_LABELS;

// ── 种类:行为型 / 事件型(2026-09-19 批 2,PRD `docs/prd/2026-09-18-risk-case-model.md` §3.1)──
//
// **这张表是 `raiseFlag` 的分派依据**,不是展示用的分类:
// · **行为型** —— 会随**正常行为**反复命中的规则。同一玩家同一类只有一个未结**案件**,
//   反复命中只更新「最近命中时间 / 严重度 / 详情」(判定在 `riskDedupeSpec.decideCaseWrite`)。
// · **事件型** —— 每一条对应一笔具体的单 / 一个事件(退单、无锚入账、欠款……),
//   本来就少、本来就要逐条看。写入路径**一字不动**(原来的窗口去重口径保持)。
//
// `Record<RiskFlagType, …>` 按类型穷举:**登记表加一种类型而这里没排,编译不过** ——
// 与中文名同一个模式,不用记得来改。
//
// 为什么 `big_win`(大额中奖)是事件型:六合彩结算后按期落的大奖标记有自己的按期锚
// (`LotteryDrawEffect`,同一期同一人一条),`lotteryPostSettle.ts` 还靠标记详情识别旧格式标记 ——
// 并进案件会让「最近详情覆盖写」与「按期识别」冲突(PRD §3.1)。
//
// `high_risk_user` 只作提现复核原因出现、**不建风控标记**,登记为事件型仅为类型完备。
export type RiskCaseKind = 'behavior' | 'event';

export const RISK_CASE_KIND: Readonly<Record<RiskFlagType, RiskCaseKind>> = {
  large_bet: 'behavior',
  bet_velocity: 'behavior',
  large_deposit: 'behavior',
  deposit_velocity: 'behavior',
  large_withdrawal: 'behavior',
  rapid_withdrawal: 'behavior',
  pass_through: 'behavior',
  // 拆单:玩家一批正常的小额提现同样会反复命中,一人一类一个未结案件,反复命中只更新「最近一次 / 严重度 / 详情」。
  split_withdrawal: 'behavior',
  multi_account: 'behavior',
  hedge_betting: 'behavior',
  big_win: 'event',
  chargeback: 'event',
  bonus_leak: 'event',
  promo_review: 'event',
  risk_eval_error: 'event',
  high_risk_user: 'event',
  manual_credit: 'event',
  payout_transfer_contested: 'event',
  [UNANCHORED_CREDIT_FLAG]: 'event',
  [NEGATIVE_BALANCE_FLAG]: 'event',
  [VOIDED_ROUND_CREDIT_FLAG]: 'event',
};

/** 这一类走「案件累加」吗(行为型)。`raiseFlag` 的分派判据只有这一句。 */
export function isBehaviorFlagType(type: RiskFlagType): boolean {
  return RISK_CASE_KIND[type] === 'behavior';
}

/**
 * 直接写库处(`prisma.riskFlag.create`)取类型的唯一写法。恒等函数 ——
 * 它存在只为让类型在**那一行**被检查:没登记的类型传进来编译不过。
 * Prisma 那一侧 `type` 是 `string`,裸写字面值或常量它什么都不查。
 */
export function riskFlagType<T extends RiskFlagType>(type: T): T {
  return type;
}

/** 库里有、登记表里没有的类型(历史数据 / 已退役)显示成这句,**不回落成裸代码**。 */
export function unregisteredRiskTypeText(type: string): string {
  return `未登记的类型(${type})`;
}

export function isRegisteredRiskType(type: string): type is RiskFlagType {
  return Object.prototype.hasOwnProperty.call(RISK_TYPE_LABELS, type);
}

/** 告警类型的中文名。没登记的给人话兜底(带原代码便于追查),不给空串、也不给裸代码。 */
export function riskTypeLabel(type: string): string {
  return isRegisteredRiskType(type) ? RISK_TYPE_LABELS[type] : unregisteredRiskTypeText(type);
}

/**
 * 这笔单命中的**全部**原因类型码(代码,不是中文名)。`reviewReasons` 非空就返回它们的
 * `type`;否则回落单值 `riskType`(存量单只写过这一个字段的时代)。
 *
 * **判定只有这一份**(2026-09-21,战役「风控与审计整改」T-tw78 #33):提现审核页拼中文原因
 * (`riskReasonText`)与「是否命中拆单」两处都要读同一批原因,不许各自再挑一遍 ——
 * 否则会出现「悬停说命中了拆单,标签却还是通用的需审核」这种口径分叉。
 */
export function riskReasonTypeCodes(w: { riskType?: string | null; reviewReasons?: Array<{ type: string }> }): string[] {
  const rows = w.reviewReasons ?? [];
  if (rows.length > 0) return rows.map((r) => r.type);
  return w.riskType ? [w.riskType] : [];
}
