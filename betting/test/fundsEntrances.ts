/**
 * **资金入口登记表**(2026-09-19,战役「风控与审计整改」批 1 · T12,PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.2)。
 *
 * ## 它补的是哪个洞
 *
 * 「钱怎么进出账户」的入口很多(下注派彩 · 充值 · 提现 · 人工调额 · 活动发放 · 三方钱包 ……),而**每个入口该过哪几道闸**
 * 只活在各自的代码里、没有一张总表 —— 新加一个入口时没人能一眼看出它该过哪些闸,漏一道也没有任何信号
 * (风控盘点 #1 三条人工入账路径没有上限、#6 EliteHubz 两条派彩不报大额中奖,都是这个形态)。
 * 三方钱包那一块已经有先例表(`providerLandings.ts` · `providerCreditSteps.ts`),其余入口没有。
 *
 * ## 粒度(写死,免得这张表无限长)
 *
 * **一行 = `src/` 里直接调用 `postJournal(` 的一个导出函数**(`ledger.ts` 里的定义本身不算入口)。
 * 判据由守卫 `test/fundsEntrances.test.ts` 用 TypeScript 语法树算出来(与登记无关,所以「新加一个记账函数没登记」会红):
 *
 *   · `postJournal(` 直接写在某个**导出**的顶层函数 / 顶层常量里 → 那一个导出符号是一行;
 *   · `postJournal(` 写在**不导出**的辅助函数里(如 `adminAdjust.ts#adjustUserBalanceCore`、`rewards.ts#move`)→
 *     登记到**引用了它的每一个导出符号**那一行下面,并把辅助函数写进 `helpers`(守卫同样按语法树核对 `helpers` 与真值相等)。
 *     不许因为它不导出就漏掉 —— 记账能力就长在它身上;
 *   · 辅助函数再调辅助函数(可逐层)算同一条链;导出符号之间互相调用**不算**(那是「调用方」,不是记账函数,见下)。
 *
 * ## 每一行写什么
 *
 * 方向 · 金额从哪来 · **八道闸各自表态**(词表 `GATES` 固定,少填一道守卫就红):
 * 下注风控 · 大额中奖 · 充值风控 · 提现风控 · 单笔上限 · 原因必填 · 审批闸 · 审计同事务。
 * 「单笔上限」在这里泛指**按笔 / 按类的额度闸**(含无锚入账的日累计阈值);「审批闸」泛指要**另一个人点头**的闸
 * (通用审批引擎 `requireApproval`,以及六合彩封盘后作废那套自己的两步确认)。
 *
 * 每道闸三选一(再加一个「引用先例表」):
 *   · `{ needs }` —— 这条入口必须过,写明**闸长在哪一层**:`'self'`(本函数体 + 它的辅助函数)· `{ caller: '<文件>#<函数>' }`
 *     (某个调用方路由 / 服务里)。守卫按**函数体切片、剥注释后**去找那道闸的标记(`GATE_MARKERS`,取自真实代码),
 *     **每个 (入口, 闸, 层) 一条断言**,不合并成「至少一处」;
 *   · `{ none }` —— 这条入口不需要它,**一句话理由**(守卫拒「同上」「无」「不适用」这类空话,也拒过短);
 *   · `{ gap }` —— **应该有而今天没有**。不修、不假装有:写清缺什么,在回报里逐条上报,由指挥官判「进 roadmap / 开新单 / 接受」。
 *     守卫对 `gap` 不查函数体(没有可查的),但要求说明非空、条数与本注释写的一致;
 *   · `{ delegate }` —— 这一格已经在三方钱包的先例表里逐项登记了(`providerCreditSteps` 的 `bigWinGate` / `unanchoredGate`、
 *     `providerLandings` 的下注入口),**引用不重抄**。守卫只核「这个函数确实在那张表里」。
 *
 * ## 业务入口挂在哪
 *
 * 链上扫描 · SGPay 验签回调 · 模拟回调 · 人工入账五种来源 · 人工调额 · 活动手动发放 · 提现争议退回 · 三方挂起局作废 ·
 * 自研 / 六合彩下注派彩 · 提现 —— **挂在它们最终调用的那个记账函数那一行下面**(`entrances`),`at` 写路由 / 服务的
 * `<文件>#<函数>`;同一个记账函数被不同入口调用、闸不一样时(如确认到账有上限而链上扫描没有),行级表态写「函数本身」的口径,
 * 入口级 `gates` 只覆盖不同的那几格。`PRD_ENTRANCE_NAMES`(守卫)钉着 PRD 点名的每一个入口都在表里。
 *
 * ## `gap` 条数(2026-09-19 登记时逐条对着代码核出来,守卫钉着与下面实际数出来的相等)
 *
 * **`GAP_COUNT` = 2**(见文件末尾导出)。全部是「应该有而今天没有」,由回报第 ③ / ④ 段逐条列给指挥官。
 * ⚠️ **勘误(2026-09-22)**:原写 3。「整期冲正不进审批闸」随「六合彩整期冲正」功能整体下线一并消失
 * (这条入口本身没了,不再是"应该有而没有")。剩下 2 条:六合彩派彩不报大额中奖 · 充值冲正不进审批闸。
 * ⚠️ **勘误(2026-09-20,T15)**:原写 4。六合彩作废的「审计同事务」那一条**已修**(审计搬进原子抢占的事务),
 * 于是少了一条。
 *
 * ⚠️ **勘误(2026-09-19,T19)**:登记时是 13 条,PO 当日按 Q9 = A 逐条判完(台账 D-338)——
 * **7 条本单补上**(整期冲正的原因必填 + 审计同事务 · 出款失败退回的原因必填 · 活动手动发放的审计同事务 ·
 * 撤销奖金的原因必填 + 审计同事务 · 三方挂起局作废的审计同事务),**2 条判为不需要**(充值冲正无单笔上限 ·
 * 平台挂起局作废无第二人闸,都改成 `none` 并写明理由),**剩下这 4 条**:六合彩派彩不报大额中奖 ·
 * 六合彩作废的审计在事务外(随 T15 并入审批引擎时一起做)· 整期冲正与充值冲正不进审批闸(进 roadmap 任务池)。
 * ⚠️ **勘误(2026-09-20,T15)**:上面那 4 条里「六合彩作废的审计在事务外」**已修**,现在是 3 条。
 *
 * ## 为什么在 test/ 而不是 src/
 *
 * 记的全是给守卫用的元信息,产品代码一行都不读。放进 `src/` 只会多一份没人消费的配置(本项目管这个叫「假配置面」)。
 * 纯数据、无 IO。
 *
 * ## 加一个记账入口时
 *
 * 新加一个直接调 `postJournal(` 的导出函数 → 守卫反向点名「没登记」→ 在这里加一行并给八道闸各自表态。
 * 新增一道闸 → 在 `GATES` / `GATE_MARKERS` 各加一项(每一行都要补表态,漏填守卫会红),标记取自真实代码。
 */

export const GATES = [
  '下注风控', '大额中奖', '充值风控', '提现风控', '单笔上限', '原因必填', '审批闸', '审计同事务',
] as const;
export type Gate = (typeof GATES)[number];

/**
 * 每道闸对应的**代码标记**(取自真实代码,不是猜的)。匹配对象是「剥注释、由 TypeScript 打印器规整过空白」的函数体,
 * 任一条命中即算该层有这道闸。**新增闸要补标记;标记指着的东西改名了,正向守卫会红并点名。**
 */
export const GATE_MARKERS: Record<Gate, { desc: string; patterns: readonly RegExp[] }> = {
  下注风控: {
    desc: '`evaluateBetRisk(`(风控规则对下注的判定,`src/lib/risk.ts`)',
    patterns: [/\bevaluateBetRisk\(/],
  },
  大额中奖: {
    desc: '`evaluateBigWin(`(庄家敞口预警,`src/lib/risk.ts`)',
    patterns: [/\bevaluateBigWin\(/],
  },
  充值风控: {
    desc: '`evaluateDepositRisk(`(充值高频等判定,`src/lib/risk.ts`)',
    patterns: [/\bevaluateDepositRisk\(/],
  },
  提现风控: {
    desc: '`evaluateWithdrawalRisk(`(提现建单后的风控判定)· 放行时「风控标记的单必须显式确认」`riskReview === true && !args.ackRisk` · 资金保护态 `fundsHoldOf(`',
    patterns: [/\bevaluateWithdrawalRisk\(/, /riskReview === true && !args\.ackRisk/, /\bfundsHoldOf\(/],
  },
  单笔上限: {
    desc: '`overAdjustLimit(` / `overManualCreditLimit(` / `overBetLimit(`(三把尺子,各在自己的模块)· `assertWithdrawalLimits(`(提现每笔 / 日额度)· `playLimits(`(六合彩每玩法单注上下限)',
    patterns: [/\boverAdjustLimit\(/, /\boverManualCreditLimit\(/, /\boverBetLimit\(/, /\bassertWithdrawalLimits\(/, /\bplayLimits\(/],
  },
  原因必填: {
    desc: '服务端「原因不能为空」的拒绝文案(`请填写…原因` / `冲正必须填写原因` / `作废原因必填` / 存疑单 `DISPUTE_MSG.reason`);文案随代码,改名会红',
    patterns: [/请填写[^'"`]{0,20}原因/, /冲正必须填写原因/, /作废原因必填/, /DISPUTE_MSG\.reason/],
  },
  审批闸: {
    // 勘误(2026-09-20,T15):原来还认一条 `voidRequestedBy === adminId`(六合彩封盘后作废
    // 那套**自己的**两步确认)。那套已经并进通用审批引擎,那行代码连同三列的读写一起没了 ——
    // 标记留着的话它永远匹配不上,而「匹配不上」在这张表里表现为**正向守卫红在正确的代码上**。
    desc: '`requireApproval(`(通用审批引擎的提交点;六合彩封盘后作废 T15 起也走它)',
    patterns: [/\brequireApproval\(/],
  },
  审计同事务: {
    desc: '`tx.auditLog.create(`(事务内直写)· `writeAudit({ …, tx })`(带事务句柄)· 调用方把 `audit` 随入账一起传给入账函数(入账函数在自己的事务里写)',
    patterns: [
      /\btx\.auditLog\.create\(/,
      /\bwriteAudit\(\{[\s\S]{0,700}?\btx,?\s*\}\)/,
      /\baudit(?::\s|,)/,
    ],
  },
};

/** 闸长在哪一层。`'self'` = 本函数体 + 它的辅助函数;`caller` = `<文件>#<顶层函数或常量名>`。 */
export type Layer = 'self' | { caller: string };

/** 引用三方钱包先例表的哪一格。 */
export type DelegateRef =
  | { table: 'providerCreditSteps'; gate: 'bigWinGate' | 'unanchoredGate' }
  | { table: 'providerLandings'; gate: 'betLimit' };

export type Stance =
  | { needs: Layer | readonly Layer[]; why?: string }
  | { none: string }
  | { gap: string }
  | { delegate: DelegateRef };

export type Direction = '入' | '出' | '出+入' | '内部划转';
export const DIRECTIONS: readonly Direction[] = ['入', '出', '出+入', '内部划转'];
export type AmountFrom = '人' | '链' | '通道' | '游戏结果' | '规则计算';
export const AMOUNT_FROMS: readonly AmountFrom[] = ['人', '链', '通道', '游戏结果', '规则计算'];

export interface Entrance {
  /** 业务入口的名字(运营 / 产品看得懂的那个词)。 */
  name: string;
  /** 这个入口落在哪个路由 / 服务:`<文件>#<函数>`。守卫核它真实存在。 */
  at: string;
  /** 只覆盖与行级口径不同的那几格。 */
  gates?: Partial<Record<Gate, Stance>>;
}

export interface FundsRow {
  file: string;
  /** 导出符号(顶层函数或常量)名。 */
  fn: string;
  /** 记账实际发生在这些**不导出**的同文件辅助函数里(守卫按语法树核对与真值相等)。 */
  helpers?: readonly string[];
  direction: Direction;
  amountFrom: readonly AmountFrom[];
  /** 一句话:这一行是什么。 */
  what: string;
  gates: Record<Gate, Stance>;
  entrances?: readonly Entrance[];
  /**
   * 2026-09-19 T19:这里原来有一个 `unreachable?: true`(「0 个调用方的死代码」标记),
   * 唯一用它的两行是 `bonus.ts` 的 `grantBonusInTx` / `grantLockedBonusInTx` —— PO 判「删掉」,
   * 两个函数与那两行登记本单一并删除,配套的守卫 C2 也按退休条款①退役(它断的那两行已不存在,
   * 而它自己的失败文案就写着「死代码已经删掉,那就把这一条一起删」)。
   *
   * **字段跟着一起删,不留空壳**:留着的话下一个人写 `unreachable: true` 不会有任何东西去核它,
   * 那正是这张表最怕的「过期通行证」。再遇到死代码就连守卫一起重新写。
   */
}

// ── 表态的构造小工具 ─────────────────────────────────────────────────────────
const none = (why: string): Stance => ({ none: why });
const gap = (why: string): Stance => ({ gap: why });
const needs = (layer: Layer | readonly Layer[], why?: string): Stance => ({ needs: layer, ...(why ? { why } : {}) });
const caller = (at: string): Layer => ({ caller: at });

// 各类「这一格不需要」的理由(每条都写明**为什么这一类入口不需要**,不是空话;守卫拒空话)。
const R = {
  notBet: '不是下注入口,下注风控只挂在玩家下注那一步',
  notPayout: '不是游戏结果派彩,大额中奖告警(庄家敞口)只看游戏结果',
  notDeposit: '不是充值入账,充值风控只挂在充值确认到账那一步',
  notWithdraw: '不是提现路径,提现风控只挂在提现建单与放行上',
  amountNotHuman: '金额不是人输入的(来自链 / 通道 / 游戏结果 / 规则计算),没有「单笔上限」可判',
  playerSelf: '玩家自助动作,没有操作员,也就没有「原因」可填',
  systemNoActor: '系统按规则 / 定时任务 / 事件驱动,没有操作员,也就没有「原因」可填',
  providerNoActor: '三方供应商回调,金额与对象由供应商给,没有操作员,也就没有「原因」可填',
  noApprovalSelf: '玩家自助动作,不存在「另一个人点头」这一层',
  noApprovalSystem: '系统自动路径,不存在「另一个人点头」这一层;放松管控由配置审计另管',
  noApprovalProvider: '三方回调是对方已成立的结果,我方不能等人批 —— 拖住等于对方与我方账目永久分叉',
  auditSelf: '玩家自助动作:账本分录与业务行同事务提交即是留痕,不是运营动作,没有运营审计',
  auditSystem: '系统自动路径:账本分录、幂等锚行与事件同事务提交即是留痕,不是运营动作',
  auditProvider: '三方回调:账本分录与 ProviderTransaction 行同事务提交即是留痕,不是运营动作',
} as const;

/** 玩家自助路径的底表(下注 / 撤单 / 领取):再按行覆盖。 */
const playerSelf = (over: Partial<Record<Gate, Stance>> = {}): Record<Gate, Stance> => ({
  下注风控: none(R.notBet), 大额中奖: none(R.notPayout), 充值风控: none(R.notDeposit), 提现风控: none(R.notWithdraw),
  单笔上限: none(R.amountNotHuman), 原因必填: none(R.playerSelf), 审批闸: none(R.noApprovalSelf), 审计同事务: none(R.auditSelf),
  ...over,
});
/** 系统自动路径的底表(定时任务 / 事件驱动 / 规则计算)。 */
const system = (over: Partial<Record<Gate, Stance>> = {}): Record<Gate, Stance> => ({
  下注风控: none(R.notBet), 大额中奖: none(R.notPayout), 充值风控: none(R.notDeposit), 提现风控: none(R.notWithdraw),
  单笔上限: none(R.amountNotHuman), 原因必填: none(R.systemNoActor), 审批闸: none(R.noApprovalSystem), 审计同事务: none(R.auditSystem),
  ...over,
});
/** 三方钱包回调的底表:再按行覆盖(下注 / 派彩 / 无锚入账三条各不同,引用先例表)。 */
const provider = (over: Partial<Record<Gate, Stance>> = {}): Record<Gate, Stance> => ({
  下注风控: none(R.notBet), 大额中奖: none(R.notPayout), 充值风控: none(R.notDeposit), 提现风控: none(R.notWithdraw),
  单笔上限: none(R.amountNotHuman), 原因必填: none(R.providerNoActor), 审批闸: none(R.noApprovalProvider), 审计同事务: none(R.auditProvider),
  ...over,
});
const bigWinDelegate: Stance = { delegate: { table: 'providerCreditSteps', gate: 'bigWinGate' } };
const unanchoredDelegate: Stance = { delegate: { table: 'providerCreditSteps', gate: 'unanchoredGate' } };
const betLimitDelegate: Stance = { delegate: { table: 'providerLandings', gate: 'betLimit' } };

// 各路由 / 服务的锚点,写一遍复用(改名了守卫会点名)
const ROUTE_GAME_PLAY = 'src/app/api/games/[game]/play/route.ts#POST';
const ROUTE_MINIGAME_PLAY = 'src/app/api/minigames/[code]/play/route.ts#POST';
const ROUTE_LOTTERY_BET = 'src/app/api/lottery/bet/route.ts#POST';
const ROUTE_WITHDRAW = 'src/app/api/wallet/withdraw/route.ts#POST';
const ROUTE_ADMIN_WITHDRAWALS = 'src/app/api/admin/withdrawals/route.ts#POST';
const ROUTE_BONUS_GRANT = 'src/app/api/admin/bonus-grants/[id]/route.ts#DELETE';
const PROMO_INVOCATION = 'src/lib/promoInvocationExecutor.ts#grantByRuleInvocation';
const ROUTE_ADMIN_USERS = 'src/app/api/admin/users/route.ts#POST';
const SCHEMA_ADMIN_USERS = 'src/app/api/admin/users/route.ts#actionSchema';
const ROUTE_ADMIN_DEPOSITS = 'src/app/api/admin/deposits/[id]/route.ts#POST';
const SCHEMA_ADMIN_DEPOSITS = 'src/app/api/admin/deposits/[id]/route.ts#schema';
const MD_SUBMIT = 'src/lib/manualDeposit.ts#submitManualDeposit';
const MD_REQUERY = 'src/lib/manualDeposit.ts#requerySgpayDeposit';
const MDR_PLAN_CONFIRM = 'src/lib/manualDepositRun.ts#planConfirm';
const MDR_CREDIT_CONFIRM = 'src/lib/manualDepositRun.ts#creditConfirm';
const MDR_PLAN_MANUAL = 'src/lib/manualDepositRun.ts#planManual';
const MDR_CREDIT_MANUAL = 'src/lib/manualDepositRun.ts#creditManual';
// `MDR_SETTLEMENT`(结算导入)已随 T5(战役「对账优化」,2026-09-25)摘掉 —— 结算导入改只读核对,
// 不再是资金入口;`runSettlementImport` 已删除,判定与落库全在 `reconStatementSpec.ts` / `reconStatementImport.ts`。

/** 「人工入账」三种人工来源共用的门槛(确认到账 · 手工补记):上限 / 原因 / 审批闸各在入口层,留痕随入账函数走。 */
const manualCreditGates = (limitAt: string, reasonAt: string, auditAt: string): Partial<Record<Gate, Stance>> => ({
  单笔上限: needs(caller(limitAt), '默认 $1,000,读的是执行那一刻的配置'),
  原因必填: needs(caller(reasonAt), '空 / 纯空白都拒,事后追责只能靠它'),
  审批闸: needs(caller(MD_SUBMIT), '闸开着 = 建审批单、一分不入;关着 = 直接执行'),
  审计同事务: needs(caller(auditAt), '审计随入账一起传给入账函数,在入账事务里写,写不进去入账回滚'),
});

export const FUNDS_ROWS: readonly FundsRow[] = [
  // ══ 自研游戏 ═══════════════════════════════════════════════════════════════
  {
    file: 'src/games/engine.ts', fn: 'playGame', direction: '出+入', amountFrom: ['人', '游戏结果'],
    what: '自研游戏一局:扣下注额 + 按结果派彩(同一函数里两条分录)',
    gates: playerSelf({
      下注风控: needs(caller(ROUTE_GAME_PLAY), '风控在路由里判(引擎不认识租户风控配置)'),
      大额中奖: needs(caller(ROUTE_GAME_PLAY), '派彩后在路由里报,与三方钱包同一个函数'),
      单笔上限: needs('self', '`overBetLimit`,与两个三方钱包共用同一把尺子'),
    }),
    entrances: [{ name: '自研游戏下注派彩', at: ROUTE_GAME_PLAY }],
  },
  {
    file: 'src/games/minigames/engine.ts', fn: 'playMinigame', direction: '出+入', amountFrom: ['人', '游戏结果'],
    what: '营销小游戏一局(幸运转盘 / 猜单双):扣注额 + 按结果派彩(同一函数里两条分录;不进营销,ADR-53)',
    gates: playerSelf({
      下注风控: needs(caller(ROUTE_MINIGAME_PLAY), '风控在路由里判,按整次请求总额(PRD §3.9 ②)'),
      大额中奖: needs(caller(ROUTE_MINIGAME_PLAY), '派彩后在路由里报,按净赢 = 派彩 − 注额(PRD §3.9 ②)'),
      单笔上限: needs('self', '`overBetLimit` + 整数最坏派彩预检,与自研游戏同一把尺子'),
    }),
    entrances: [{ name: '营销小游戏下注派彩', at: ROUTE_MINIGAME_PLAY }],
  },

  // ══ 六合彩 ═════════════════════════════════════════════════════════════════
  {
    file: 'src/lib/lottery.ts', fn: 'placeBets', direction: '出', amountFrom: ['人'],
    what: '六合彩下注:一条 BET 分录扣总额 + 批量落注单',
    gates: playerSelf({
      下注风控: needs(caller(ROUTE_LOTTERY_BET), '风控在路由里判'),
      单笔上限: needs('self', '每玩法单注上下限 `playLimits`(不走 gameLimits 那把尺子,六合彩有自己的一套额度)'),
    }),
    entrances: [{ name: '六合彩下注', at: ROUTE_LOTTERY_BET }],
  },
  {
    file: 'src/lib/lottery.ts', fn: 'cancelBet', direction: '入', amountFrom: ['规则计算'],
    what: '六合彩封盘前撤单:全额退本金',
    gates: playerSelf({ 单笔上限: none('金额 = 原注单本金,玩家不能改数;能不能撤由封盘时间判定(canCancelLotteryBet)') }),
  },
  {
    file: 'src/lib/lottery.ts', fn: 'settleDraw', direction: '入', amountFrom: ['游戏结果'],
    what: '六合彩结算派彩:整期分批,每玩家一条汇总分录',
    gates: system({
      大额中奖: gap('六合彩派彩不报「大额中奖」—— 整个 lottery.ts 没有 evaluateBigWin;自研游戏与两家三方的派彩都报,六合彩单注赔率最高、庄家单边敞口反而最大'),
      审计同事务: none('结算由 lottery-tick 定时任务续跑,不是人工资金动作;派彩分录与注单状态同事务提交即是留痕'),
    }),
    entrances: [{ name: '六合彩派彩', at: 'src/lib/lottery.ts#settleDraw' }],
  },
  {
    file: 'src/lib/lottery.ts', fn: 'voidDraw', direction: '入', amountFrom: ['规则计算'],
    what: '六合彩作废期次:退还全部未结算本金并通知玩家(投注中及之前一个人直接作废;封盘后走申请 + 另一人确认)',
    gates: {
      下注风控: none(R.notBet), 大额中奖: none(R.notPayout), 充值风控: none(R.notDeposit), 提现风控: none(R.notWithdraw),
      单笔上限: none('金额 = 各玩家原注单本金,运营不输入数字'),
      原因必填: needs('self', '作废原因必填,会原样发给本期所有下过注的玩家'),
      // T15:封盘后那一档并入通用审批引擎。闸长在**发起**那一步(`requestDrawVoid` 调 `requireApproval`)——
      // `voidDraw(afterClose:true)` 只有审批执行器调得到,而执行器只有「批准达标」才跑得起来。
      审批闸: needs(caller('src/lib/lotteryVoidApproval.ts#requestDrawVoid'), '封盘后 / 已录号的作废走 `lottery.void` 审批动作(**固定开启**,不读租户审批总开关;批准权限 lottery.review;不许自批);投注中及之前的单人作废不在此闸内'),
      审计同事务: needs('self', 'lottery.void 写在**原子抢占**那一个事务里(抢不到就一分钱不退),写不进去抢占回滚、期次状态不变、注单不动;站内信人数由事务外的 lottery.void.note 补(与整期冲正同一处理)'),
    },
    entrances: [
      { name: '六合彩作废(投注中及之前,单人)', at: 'src/app/api/admin/lottery/draws/[id]/route.ts#POST' },
      { name: '六合彩封盘后作废(审批后执行)', at: 'src/lib/approvalActions.ts#lotteryVoid' },
    ],
  },
  // ══ 充值 ═══════════════════════════════════════════════════════════════════
  {
    file: 'src/lib/deposits.ts', fn: 'confirmCryptoDeposit', direction: '入', amountFrom: ['人', '通道'],
    what: '加密充值单确认到账(人工确认到账的加密单 + 模拟回调)',
    gates: system({
      充值风控: needs('self', '入账后判充值高频等,出错不打断入账'),
      单笔上限: none('函数本身不判上限:金额取订单;人工来源的上限在入口层(见入口)'),
      原因必填: none('函数本身不收原因;人工来源的原因在入口层(见入口)'),
      审批闸: none('函数本身不含审批;人工来源的审批闸在入口层(见入口)'),
      审计同事务: needs('self', '调用方传 audit 时在入账事务里写(写不进去入账回滚);自动路径不传'),
    }),
    entrances: [
      { name: '确认到账(加密)', at: MDR_CREDIT_CONFIRM, gates: manualCreditGates(MDR_PLAN_CONFIRM, MDR_PLAN_CONFIRM, MDR_CREDIT_CONFIRM) },
      {
        name: '模拟回调(加密)', at: 'src/app/api/integrations/payments/[channel]/route.ts#POST',
        gates: {
          单笔上限: none('只服务开发环境的模拟通道:生产由 ENABLE_MOCK_FIAT 开关关着(T18,`test/mockFiatGate.test.ts` 钉),开着时金额由回调给'),
          审批闸: none('开发环境的模拟回调,生产接口 404;不进审批'),
        },
      },
    ],
  },
  {
    file: 'src/lib/deposits.ts', fn: 'creditCryptoTransfer', direction: '入', amountFrom: ['链', '人'],
    what: '按链上转账入账(链上扫描 / 补扫 / 人工手工补记共用)',
    gates: system({
      充值风控: needs('self', '入账后判充值高频等,出错不打断入账'),
      单笔上限: none('函数本身不判上限:金额来自链上转账;人工补记的上限在入口层(见入口)'),
      原因必填: none('函数本身不收原因;手工补记的原因在入口层(见入口)'),
      审批闸: none('链上到账是既成事实,不能等人批;手工补记的审批闸在入口层(见入口)'),
      审计同事务: needs('self', '手工补记传 audit 时在入账事务里写(写不进去入账回滚);链上扫描不传'),
    }),
    entrances: [
      { name: '链上扫描', at: 'src/integrations/chainWatcher.ts#scanEvm' },
      { name: '链上扫描(Tron)', at: 'src/integrations/chainWatcher.ts#scanTron' },
      { name: '链上补扫', at: 'src/lib/depositRescan.ts#rescanEvm' },
      { name: '手工补记', at: MDR_CREDIT_MANUAL, gates: manualCreditGates(MDR_PLAN_MANUAL, MDR_PLAN_MANUAL, MDR_CREDIT_MANUAL) },
    ],
  },
  {
    file: 'src/lib/deposits.ts', fn: 'creditFiatDeposit', direction: '入', amountFrom: ['通道', '人'],
    what: '法币充值单确认到账(SGPay 验签回调 / 轮询 / 反查 / 人工确认到账 / 模拟回调共用;结算导入已于 T5 改只读核对,不再调用这个函数)',
    gates: system({
      充值风控: needs('self', '入账后判充值高频等,出错不打断入账'),
      单笔上限: none('函数本身不判上限:金额取通道返回或订单;人工来源的上限在入口层(见入口)'),
      原因必填: none('函数本身不收原因;人工来源的原因在入口层(见入口)'),
      审批闸: none('通道回调是既成事实,不能等人批;人工来源的审批闸在入口层(见入口)'),
      审计同事务: needs('self', '调用方传 audit 时在入账事务里写(写不进去入账回滚);自动路径不传'),
    }),
    entrances: [
      { name: 'SGPay 验签回调', at: 'src/lib/sgpayCallback.ts#handleSgpayCallback' },
      { name: 'SGPay 兜底轮询', at: 'src/lib/sgpayPoll.ts#pollSgpayOrders' },
      {
        name: '模拟回调', at: 'src/app/api/integrations/payments/[channel]/route.ts#POST',
        gates: {
          单笔上限: none('只服务开发环境的模拟通道:生产由 ENABLE_MOCK_FIAT 开关关着(T18,`test/mockFiatGate.test.ts` 钉),开着时金额由回调给'),
          审批闸: none('开发环境的模拟回调,生产接口 404;不进审批'),
        },
      },
      { name: '确认到账(法币)', at: MDR_CREDIT_CONFIRM, gates: manualCreditGates(MDR_PLAN_CONFIRM, MDR_PLAN_CONFIRM, MDR_CREDIT_CONFIRM) },
      {
        name: 'SGPay 反查', at: MD_REQUERY,
        gates: {
          单笔上限: none('金额取通道返回的实到金额(不是人填的),PRD §3.1 定「反查不受上限」'),
          原因必填: none('PRD §3.1 定「反查不要求原因」:金额与事实都来自通道,不是凭人判断加钱'),
          审批闸: none('PRD §3.1 Q4 定「SGPay 反查不进审批」:通道已确认付款成功,只是回调没到'),
          审计同事务: needs(caller(MD_REQUERY), '成功一条 deposit.sgpayRequery,随入账在同一事务里写'),
        },
      },
    ],
  },
  {
    file: 'src/lib/deposits.ts', fn: 'reverseDeposit', direction: '出', amountFrom: ['规则计算'],
    what: '充值冲正(退款 / 拒付):从玩家账上扣回原入账额,允许压成负数,并作废这笔充值发出的奖金',
    gates: {
      下注风控: none(R.notBet), 大额中奖: none(R.notPayout), 充值风控: none(R.notDeposit), 提现风控: none(R.notWithdraw),
      单笔上限: none('金额恒等于这张订单的原入账额,运营输不进数字 —— 人工调额那道上限防的是「多打一个 0」,这条路径结构上就发生不了(PO 2026-09-19 接受,D-338)'),
      原因必填: needs(caller(SCHEMA_ADMIN_DEPOSITS), '路由 zod refine 拦空 / 纯空白;服务层只 trim 不拦(下一个调用点会忘)'),
      审批闸: gap('冲正不进审批闸:一个持 deposits.review 的人可以把已入账的充值从玩家账上扣回(压成欠款),而同样是「从玩家账上扣钱」的人工调额负向进闸'),
      审计同事务: needs('self', '路由传 audit,冲正函数在自己的事务里写;写不进去冲正回滚(T17)'),
    },
    entrances: [{ name: '充值冲正', at: ROUTE_ADMIN_DEPOSITS }],
  },

  // ══ 提现 ═══════════════════════════════════════════════════════════════════
  {
    file: 'src/lib/withdrawals.ts', fn: 'requestWithdrawal', direction: '出', amountFrom: ['人'],
    what: '玩家提现建单:申请即冻结(玩家 → 外部),等审核 / 自动放行',
    gates: playerSelf({
      提现风控: needs(['self', caller(ROUTE_WITHDRAW)], '本函数开头判资金保护态;风控规则(大额 / 无充值 / 过账套现 / 高风险)在路由里建单后判并写待审标记'),
      单笔上限: needs('self', '事务内在玩家级锁下重判每笔 / 日额度 / 日笔数 / 冷静期 / 活动出款条件(assertWithdrawalLimits,唯一 choke point)'),
      审批闸: none('玩家申请本身不需要另一个人点头;审批闸挂在放行那一步(approveWithdrawal)'),
    }),
    entrances: [{ name: '提现', at: ROUTE_WITHDRAW }],
  },
  {
    file: 'src/lib/withdrawals.ts', fn: 'approveWithdrawal', direction: '内部划转', amountFrom: ['规则计算'],
    what: '提现放行:确认放行并把手续费从冻结的外部账户确认给平台(钱在建单时已离开玩家账)',
    gates: {
      下注风控: none(R.notBet), 大额中奖: none(R.notPayout), 充值风控: none(R.notDeposit),
      提现风控: needs('self', '风控标记的单不带 ackRisk 不许放行(人为确认字,执行器原样转交不替人签)'),
      单笔上限: none('额度在建单时判(requestWithdrawal);放行只确认已建好的单,不改金额'),
      原因必填: none('放行不需要原因;拒绝才要(rejectWithdrawal)'),
      审批闸: needs(caller(ROUTE_ADMIN_WITHDRAWALS), '闸开着 = 建审批单、批准前提现状态不变;关着 = 直接放行'),
      审计同事务: needs('self', '放行审计与状态翻转、手续费分录同一事务(tx.auditLog.create)'),
    },
    entrances: [
      { name: '提现放行(人工)', at: ROUTE_ADMIN_WITHDRAWALS },
      { name: '提现放行(审批后执行)', at: 'src/lib/approvalActions.ts#withdrawalApprove' },
      {
        name: '提现自动放行', at: 'src/lib/withdrawals.ts#maybeAutoApproveWithdrawal',
        gates: {
          审批闸: none('自动放行不是人在点,审批闸只管人工放行;额度 / 风控判定结果由 maybeAutoApproveWithdrawal 自己先看(判定结果不通过就留在待审核)'),
          提现风控: none('自动放行先看本笔判定结果(不通过就不放),标记再由 approveWithdrawal 内的 riskReview 检查兜底;这里不带 ackRisk 所以风控标记的单一定放不了'),
        },
      },
    ],
  },
  {
    file: 'src/lib/withdrawals.ts', fn: 'rejectWithdrawal', direction: '入', amountFrom: ['规则计算'],
    what: '提现驳回:冻结的钱全额退回玩家',
    gates: {
      下注风控: none(R.notBet), 大额中奖: none(R.notPayout), 充值风控: none(R.notDeposit), 提现风控: none(R.notWithdraw),
      单笔上限: none('金额 = 原提现单金额,运营不输入数字'),
      原因必填: needs('self', '空 / 纯空白都拒,这句话会展示给玩家'),
      审批闸: none('驳回是把玩家自己的钱退回去,不放松任何管控,不需要另一个人点头'),
      审计同事务: needs('self', '驳回审计与退款分录同一事务(tx.auditLog.create)'),
    },
  },
  {
    file: 'src/lib/withdrawals.ts', fn: 'failPayout', helpers: ['postPayoutRefund'], direction: '入', amountFrom: ['规则计算'],
    what: '出款失败退回:出款单标失败并把冻结的钱退回玩家(运营点「标记打款失败」/ 出款监听发现链上 reverted)',
    gates: {
      下注风控: none(R.notBet), 大额中奖: none(R.notPayout), 充值风控: none(R.notDeposit), 提现风控: none(R.notWithdraw),
      单笔上限: none('金额 = 原提现单金额,运营不输入数字;防双付另有链上探针'),
      原因必填: needs(['self', caller(ROUTE_ADMIN_WITHDRAWALS)], '服务层判非空(含纯空白),路由先拦一道并去掉了原来那个默认原因;出款监听自动路径传自己的固定原因,照常通过(T19)'),
      审批闸: none('把玩家自己的钱退回去,不放松管控;防双付由链上探针挡(探针查不了就拒绝)'),
      审计同事务: needs('self', '出款失败审计与退款分录同一事务(tx.auditLog.create)'),
    },
    entrances: [
      { name: '标记打款失败(运营)', at: ROUTE_ADMIN_WITHDRAWALS },
      { name: '出款监听失败退回', at: 'src/integrations/payoutWatcher.ts#checkOnePayout' },
    ],
  },
  {
    file: 'src/lib/withdrawals.ts', fn: 'refundDisputedPayout', helpers: ['postPayoutRefund'], direction: '入', amountFrom: ['规则计算'],
    what: '提现存疑单「核实并退回」:三道核对(占用方仍在 / 归属 / 本单没有别的付款)后退回玩家',
    gates: {
      下注风控: none(R.notBet), 大额中奖: none(R.notPayout), 充值风控: none(R.notDeposit), 提现风控: none(R.notWithdraw),
      单笔上限: none('金额 = 原提现单金额,运营不输入数字'),
      原因必填: needs('self', '原因必填 + 必须勾选「已确认没有从金库之外付过」'),
      审批闸: none('PRD payout-disputed §3.4:三道链上核对 + 运营声明代替另一个人点头(查不了一律拒绝);把玩家自己的钱退回去,不放松管控'),
      审计同事务: needs('self', '存疑退回审计与退款分录同一事务(tx.auditLog.create)'),
    },
    entrances: [{ name: '提现争议退回', at: ROUTE_ADMIN_WITHDRAWALS }],
  },

  // ══ 人工调额 ═══════════════════════════════════════════════════════════════
  {
    file: 'src/lib/adminAdjust.ts', fn: 'adjustUserBalance', helpers: ['adjustUserBalanceCore'], direction: '出+入', amountFrom: ['人'],
    what: '后台「调整用户余额」:加钱走发放原语(EXTERNAL → USER),扣钱直接记 ADJUSTMENT(USER → EXTERNAL)',
    gates: {
      下注风控: none(R.notBet), 大额中奖: none(R.notPayout), 充值风控: none(R.notDeposit), 提现风控: none(R.notWithdraw),
      单笔上限: needs('self', '按绝对值判,读执行那一刻的配置(挂起期间调低了,执行时会拒)'),
      原因必填: needs(caller(SCHEMA_ADMIN_USERS), '路由 zod 拦空 / 纯空白;审批 payload 里另有一道 min(1)'),
      审批闸: needs(caller(ROUTE_ADMIN_USERS), '闸开着 = 建审批单、批准前余额不动;关着 = 直接调'),
      审计同事务: needs('self', '审计与余额 / 发放留痕 / 分录同一事务(T17),幂等短路不写'),
    },
    entrances: [
      { name: '人工调额(直接)', at: ROUTE_ADMIN_USERS },
      { name: '人工调额(审批后执行)', at: 'src/lib/approvalActions.ts#userAdjust' },
    ],
  },

  // ══ 发放原语 / 活动 / 奖金 ═══════════════════════════════════════════════
  {
    file: 'src/lib/rewards.ts', fn: 'creditCash', helpers: ['move'], direction: '入', amountFrom: ['规则计算', '人'],
    what: '发放原语「即时现金」(EXTERNAL → USER):签到 / 返现 / 里程碑 / VIP / 活动发放 / 人工调额加钱共用',
    gates: system({
      单笔上限: none('金额由各调用方定好再传入:人工调额的单笔上限在 adjustUserBalance,规则类发放由 runGrant 里的预算闸封顶'),
      原因必填: none('这里的 reason 是账本类型标识,不是运营手填的话;人工调额的原因在 adjustUserBalance 那一行'),
      审批闸: none('发放原语本身不含审批;人工调额的审批闸在 adjustUserBalance 那一行,活动手动发放见入口'),
      审计同事务: none('每笔发放在同一事务里落 RewardGrant 幂等锚行,与分录一起提交即是这条原语自己的留痕;运营动作的审计由调用方写'),
    }),
    entrances: [
      {
        name: '活动手动发放', at: 'src/app/api/admin/promo-rules/[id]/grant/route.ts#POST',
        gates: {
          原因必填: none('金额与档位由规则固定(INVOCATION 规则),运营只选发给谁;没有「凭判断给多少」的自由度'),
          审批闸: none('PRD `2026-09-18-funds-entry-and-internal-control` §-1 Q1 / 决定 3 明写:放松控制不收「活动发奖与调预算」(风控盘点 #4 已知,PO 定不做)'),
          审计同事务: needs(caller(PROMO_INVOCATION), 'promo_rule.invoke_grant 由执行器按 audit 参数写在发放事务里(写不进去这一笔发放回滚);幂等短路不写,脚本 / 夹具不传 audit 也就不写(T19)'),
        },
      },
    ],
  },
  {
    file: 'src/lib/rewards.ts', fn: 'grantLockedBonus', helpers: ['move'], direction: '内部划转', amountFrom: ['规则计算'],
    what: '发放原语「锁定打码奖金」(EXTERNAL → BONUS)+ BonusGrant 生命周期锚点',
    gates: system(),
  },
  {
    file: 'src/lib/rewards.ts', fn: 'accrueClaimable', helpers: ['move'], direction: '内部划转', amountFrom: ['规则计算'],
    what: '发放原语「计提待结算」(EXTERNAL → REFERRAL),推广返佣逐级计提',
    gates: system(),
  },
  {
    file: 'src/lib/rewards.ts', fn: 'claimClaimable', direction: '入', amountFrom: ['规则计算'],
    what: '推广返佣领取(REFERRAL → USER),持行锁,同一用户可合法重复领取',
    gates: playerSelf({ 单笔上限: none('金额 = 玩家待结算账户当前余额,不由人输入;最小领取额在 referrals 领域判') }),
  },
  {
    file: 'src/lib/rewards.ts', fn: 'postClaimPayout', helpers: ['move'], direction: '入', amountFrom: ['规则计算'],
    what: '返水领取(EXTERNAL → USER):返水是不触账本的计数器模型,领取那一刻才第一次记账',
    gates: playerSelf({ 单笔上限: none('金额 = 玩家已计提未领取的返水,不由人输入') }),
  },
  {
    file: 'src/lib/bonus.ts', fn: 'recordWagering', helpers: ['forfeitGrantInTx', 'resolveCompletedInTx'], direction: '内部划转', amountFrom: ['规则计算'],
    what: '下注记打码:达标时奖金转真金(BONUS → USER,超额部分没收),过期时没收',
    gates: system(),
  },
  {
    file: 'src/lib/bonus.ts', fn: 'voidGrantsForReversedDeposit', helpers: ['forfeitGrantInTx'], direction: '内部划转', amountFrom: ['规则计算'],
    what: '充值冲正时作废这笔充值发出的奖金(BONUS → EXTERNAL),与冲正同事务',
    gates: system(),
  },
  {
    file: 'src/lib/bonus.ts', fn: 'cancelGrant', helpers: ['forfeitGrantInTx'], direction: '内部划转', amountFrom: ['规则计算'],
    what: '运营撤销一笔生效中的奖金(没收剩余锁定奖金,BONUS → EXTERNAL)',
    gates: {
      下注风控: none(R.notBet), 大额中奖: none(R.notPayout), 充值风控: none(R.notDeposit), 提现风控: none(R.notWithdraw),
      单笔上限: none('金额 = 该笔奖金当前未结部分,运营不输入数字'),
      原因必填: needs(['self', caller(ROUTE_BONUS_GRANT)], '服务层判非空(含纯空白),路由先拦一道;原因进审计 metadata(T19)'),
      审批闸: none('只没收玩家尚未转成真金的锁定奖金,不放松任何管控;与活动发奖同为营销侧动作(PRD 决定 3 不收)'),
      审计同事务: needs('self', 'bonus.cancel 与 forfeitGrantInTx 写在同一个事务里,写不进去这笔没收回滚;过期没收(expireUserBonuses / expireDueBonuses)不写这条 —— 那是系统跑的,没有操作员(T19)'),
    },
    entrances: [{ name: '撤销奖金', at: 'src/app/api/admin/bonus-grants/[id]/route.ts#DELETE' }],
  },
  {
    file: 'src/lib/bonus.ts', fn: 'expireUserBonuses', helpers: ['forfeitGrantInTx'], direction: '内部划转', amountFrom: ['规则计算'],
    what: '玩家取款 / 查看时顺带清理已过期奖金(没收)',
    gates: system(),
  },
  {
    file: 'src/lib/bonus.ts', fn: 'expireDueBonuses', helpers: ['forfeitGrantInTx'], direction: '内部划转', amountFrom: ['规则计算'],
    what: '定时任务批量清理已过期奖金(没收)',
    gates: system(),
  },
  {
    file: 'src/lib/referrals.ts', fn: 'reverseReferralForRound', direction: '内部划转', amountFrom: ['规则计算'],
    what: '冲回某一局旧的逐局返佣(待结算账户 → 外部,允许转负),注单被撤销时自动触发',
    gates: system(),
  },

  // ══ 三方挂起局作废 / 孤儿注单 ═════════════════════════════════════════════
  {
    file: 'src/lib/pendingRounds.ts', fn: 'voidPendingRound', direction: '入', amountFrom: ['规则计算'],
    what: '平台人工作废一局三方悬单:本金原路退回 + 四样副作用回退',
    gates: {
      下注风控: none(R.notBet), 大额中奖: none(R.notPayout), 充值风控: none(R.notDeposit), 提现风控: none(R.notWithdraw),
      单笔上限: none('金额 = 该局已扣未结算的下注本金,运营不输入数字;锁内复检防对方刚派完彩又退一遍'),
      原因必填: needs('self', '服务层再判一次非空(前端禁用按钮直接打接口就绕过去)'),
      审批闸: none('平台域动作,而审批引擎只有租户侧 —— 2026-08-02 PO 定「平台不代批」,给平台补一套第二人闸是另一件事(PO 2026-09-19 接受,D-338)'),
      审计同事务: needs('self', 'provider.pending.void 写在退款那一个事务里(tenantId 记 null,被作废的租户进 metadata),写不进去退款回滚(T19)'),
    },
    entrances: [{ name: '三方挂起局作废', at: 'src/app/api/admin/provider-settlement/pending/route.ts#POST' }],
  },
  {
    file: 'src/lib/cryptogameRecon.ts', fn: 'sweepOrphanBets', direction: '入', amountFrom: ['通道'],
    what: 'cryptogame 孤儿扣款自愈:对方没结算的下注超时后自动退回本金',
    gates: system({
      单笔上限: none('金额 = 该笔孤儿下注的原扣款,系统按对方结算状态判定,不由人输入'),
      审计同事务: none('定时任务:退款分录与 ProviderTransaction 退款行同事务提交即是留痕;失败与阻断另有告警'),
    }),
  },

  // ══ cryptogame 三方钱包(引用先例表)══════════════════════════════════════
  {
    file: 'src/integrations/cryptogame/wallet.ts', fn: 'cgBet', direction: '出', amountFrom: ['通道'],
    what: 'cryptogame 无缝钱包下注(扣款)',
    gates: provider({
      下注风控: needs('self', '下注入账后判,出错记运维告警不打断'),
      单笔上限: betLimitDelegate,
    }),
  },
  {
    file: 'src/integrations/cryptogame/wallet.ts', fn: 'cgWin', direction: '入', amountFrom: ['通道'],
    what: 'cryptogame 无缝钱包派彩',
    gates: provider({ 大额中奖: bigWinDelegate }),
  },
  {
    file: 'src/integrations/cryptogame/wallet.ts', fn: 'cgRollback', direction: '入', amountFrom: ['通道'],
    what: 'cryptogame 无缝钱包回滚(退回本金)',
    gates: provider({ 大额中奖: bigWinDelegate }),
  },

  // ══ EliteHubz 三方钱包(引用先例表)═══════════════════════════════════════
  {
    file: 'src/integrations/elitehubz/wallet.ts', fn: 'ehDeduct', direction: '出', amountFrom: ['通道'],
    what: 'EliteHubz 下注(Deduct)',
    gates: provider({
      下注风控: needs('self', '下注入账后判,出错记运维告警不打断'),
      单笔上限: betLimitDelegate,
    }),
  },
  {
    file: 'src/integrations/elitehubz/wallet.ts', fn: 'ehBetNSettle', direction: '出+入', amountFrom: ['通道'],
    what: 'EliteHubz BetNSettle:一次回调同时下注与派彩',
    gates: provider({
      下注风控: needs('self', '下注那一半入账后判'),
      大额中奖: bigWinDelegate,
      单笔上限: betLimitDelegate,
    }),
  },
  {
    file: 'src/integrations/elitehubz/wallet.ts', fn: 'ehWin', direction: '入', amountFrom: ['通道'],
    what: 'EliteHubz 派彩(Win Type 2)',
    gates: provider({ 大额中奖: bigWinDelegate }),
  },
  {
    file: 'src/integrations/elitehubz/wallet.ts', fn: 'ehComplete', direction: '入', amountFrom: ['通道'],
    what: 'EliteHubz 完结(可带 TotalPayout 一次性派彩)',
    gates: provider({ 大额中奖: bigWinDelegate }),
  },
  {
    file: 'src/integrations/elitehubz/wallet.ts', fn: 'ehRefund', helpers: ['ehApplyPlan'], direction: '入', amountFrom: ['通道'],
    what: 'EliteHubz /refund:退款族(取消整局 / 取消指定交易 / 收回派彩)与 Adjust 正数入账',
    gates: provider({ 大额中奖: bigWinDelegate, 单笔上限: unanchoredDelegate }),
  },
  {
    file: 'src/integrations/elitehubz/wallet.ts', fn: 'ehResettle', helpers: ['ehApplyPlan'], direction: '入', amountFrom: ['通道'],
    what: 'EliteHubz 重新结算(Win Type 3):收回旧彩 + 派新彩',
    gates: provider({ 大额中奖: bigWinDelegate }),
  },
  {
    file: 'src/integrations/elitehubz/wallet.ts', fn: 'ehReopenRound', helpers: ['ehApplyPlan'], direction: '入', amountFrom: ['通道'],
    what: 'EliteHubz /reopenround:把此前收回的派彩还回去',
    gates: provider({ 大额中奖: bigWinDelegate }),
  },
  {
    file: 'src/integrations/elitehubz/wallet.ts', fn: 'ehWallet', helpers: ['ehUnanchoredCall'], direction: '入', amountFrom: ['通道'],
    what: 'EliteHubz /wallet Type 16 Credit(无锚钱包入账)',
    gates: provider({ 大额中奖: bigWinDelegate, 单笔上限: unanchoredDelegate }),
  },
  {
    file: 'src/integrations/elitehubz/wallet.ts', fn: 'ehPromoWin', helpers: ['ehUnanchoredCall'], direction: '入', amountFrom: ['通道'],
    what: 'EliteHubz /promowin 正数(促销派奖)',
    gates: provider({ 大额中奖: bigWinDelegate, 单笔上限: unanchoredDelegate }),
  },
];

/** PRD §3.2 点名的业务入口 —— 守卫逐个断言它们都在表里(名字子串匹配)。 */
export const PRD_ENTRANCE_NAMES: readonly string[] = [
  '链上扫描', 'SGPay 验签回调', '模拟回调',
  // 人工入账三种来源(2026-09-25 起,T5:结算导入改只读核对,不再是资金入口,从这张表移除)
  '确认到账(法币)', '确认到账(加密)', '手工补记', 'SGPay 反查',
  '人工调额', '活动手动发放', '提现争议退回', '三方挂起局作废',
  '自研游戏下注派彩', '六合彩下注', '六合彩派彩', '提现',
];

/** 数出表里 `gap` 的条数(行级 + 入口级)。 */
export function countGaps(rows: readonly FundsRow[] = FUNDS_ROWS): number {
  let n = 0;
  for (const r of rows) {
    for (const g of GATES) { const s = r.gates[g]; if (s && 'gap' in s) n++; } // 漏填的闸由守卫 B1 点名,这里不许抛
    for (const e of r.entrances ?? []) for (const g of GATES) { const s = e.gates?.[g]; if (s && 'gap' in s) n++; }
  }
  return n;
}

/** 文件头注释写的条数;守卫钉着它与 `countGaps()` 相等(改了一边没改另一边就红)。 */
export const GAP_COUNT = 2;
