import { RESET_COOLDOWN_HOURS_DEFAULT } from './passwordResetSpec';
import { parsePayoutMode } from './fundsMath';

// 提现规则的**形状与默认值**。无 IO、无 `server-only` —— 所以后台表单(客户端组件)
// 能直接 import 它。
//
// ── 为什么要单独一个文件(2026-08-31 资金板块盘点 #1)────────────────────────
// 这两样原来长在 `withdrawals.ts` 里,而那份顶上有 `import 'server-only'`,
// 客户端组件引不动(`test/clientBundleSafety.test.ts` 会红,而且它红得对)。
// 于是「提现规则」表单**自己抄了一份 14 个键的默认值**,两份就漂了:
//
//   服务端 `requirePaymentPassword: true`(2026-08-30 用户拍板 B 档)
//   表单   `requirePaymentPassword: false`(改默认值那批漏改)
//
// 后果不是"显示得不好看",是**两件事**:
//   ① 新建租户的 config 里没有 `withdrawal` 这一块(建租户只落 `{ timezone }`),
//      于是后台那个开关显示**关着**,而系统实际在**要求**支付密码 —— 显示与事实相反;
//   ② 表单保存时把整块 `withdrawal` 原样 PUT 上去。运营为了改手续费按一次保存,
//      就把 `requirePaymentPassword: false` **真的写进了 config** ——
//      一个没设支付密码的玩家从此提现路上一道闸都没有(会话被盗 → 加地址 → 提走)。
//      而这正是 `npm run paypwd:require-backfill` 那个一次性脚本刚修过的形态,
//      由表单自己重新制造。
//
// 判据推广:**「服务端有默认值 + 客户端表单也要显示它」的地方,默认值只能有一份。**
// 抄一份的代价不是"可能会漂",是"漂了之后两边单看都对" —— 服务端读的是自己那份、
// 表单显示的是自己那份,没有任何一处代码能看出矛盾,typecheck 与单测也不会响。
// 与 `fundsMath.ts` 同一模式:凡是**决定钱**的口径,都放在测得到、也引得动的纯层。

/**
 * 新收款地址冷静期的默认小时数(2026-09-20 PO 定)。**只有这一份** ——
 * 后台表单的说明文字与玩家侧话术都从配置的**有效值**取,别在别处再抄一个 24。
 */
export const ADDRESS_COOLDOWN_HOURS_DEFAULT = 24;

/** 提现规则(存 `tenant.config.withdrawal`)。金额单位一律 USD 元;`0` = 不限。 */
export interface WithdrawalConfig {
  autoApprove: boolean; // auto-approve withdrawals NOT flagged by risk (default on)
  requirePaymentPassword: boolean; // require a set + verified payment password to withdraw
  minUsd: number;       // minimum per withdrawal (0 = none)
  maxUsd: number;       // maximum per withdrawal (0 = none)
  feePercent: number;   // fee as a percent of the amount
  feeFixedUsd: number;  // flat fee added on top of the percent fee
  dailyMaxUsd: number;  // max total USD withdrawn per calendar day (0 = none)
  dailyMaxCount: number;// max number of withdrawals per calendar day (0 = none)
  payoutNetworks: string[];         // EVM networks enabled for on-chain payout
  cryptoAutoApproveMaxUsd: number;  // crypto payouts ≤ this auto-approve; above → review (0 = always review)
  whitelistOnly: boolean;           // withdrawals only to bound (address-book) addresses
  /**
   * 新收款地址冷静期(小时)。**默认 24,`0` = 关闭**(2026-09-20 T53,PRD
   * `docs/prd/2026-09-20-withdrawal-address-controls.md` §3.1)。
   *
   * ⚠️ 勘误:原注释写「a newly-bound address can't be withdrawn to for N hours (0 = off)」,
   * 且默认 0、只在 `whitelistOnly` 开着时才判 —— **两处都已被推翻**:
   *   ① **与白名单脱钩**,白名单关着同样生效,判定搬进 `assertWithdrawalLimits`;
   *   ② 起点不是「绑定时刻」,是**第一次提到它那一刻**(没绑过的地址由提现闸自动记入地址簿)。
   *
   * 「未配置」与「显式 0」要分得开:`num()` 只在**不是有限非负数**时才回退到默认,
   * 所以显式写 0 的租户拿到 0(关闭),没写的拿到 24。改 `num` 之前先回来读这一句。
   */
  addressCooldownHours: number;
  /**
   * 密码**重置**后多少小时内不能提现(0 = 关闭)。2026-08-05 密码找回批。
   *
   * **四条恢复路径共用这一个值**(邮箱 / 两步验证 / 支付密码 / 客服协助)——
   * 用户第四轮拍板统一 24 小时,取消了原先按证据强度分两档的设计。
   * 所以这里只有一个字段:**不许某条路径自带常量**,那会让「改了配置只改了一半」
   * 变成一种可能,而且改漏的那条是静默的。
   *
   * 与 `addressCooldownHours` 是两件事:那个防的是「换个收款地址就把钱转走」,
   * 这个防的是「刚拿到账号就把钱转走」。
   */
  resetCooldownHours: number;
  /**
   * **谁把币打出去**(2026-08-11 用户定,默认 AUTO)。
   *
   * - `AUTO`(M2)= 租户在自己主机上跑 `payout:signer`,持金库私钥自动签发。
   * - `MANUAL`(M1)= 不跑签名器,运营在「提现审核」页用自有钱包打款后回填 txHash。
   *
   * 两条路都是既有能力,**这个字段本身不改变打款方式** —— 它是租户对「我走哪条」的
   * 声明。之所以必须存下来,是因为在此之前**系统无从区分「故意不跑签名器」与
   * 「签名器挂了」**:服务状况页只能按「没收到心跳」一律判红,于是 M1 租户的
   * 签名器卡片永远红着。长期红着的牌等于没有牌 —— 运营学会忽略它之后,
   * 哪天 M2 租户的签名器真挂了也不会有人看。
   *
   * 三个消费方(改这里之前先看它们,少接一处就是假配置面):
   *   ① `serviceHealth.ts` —— MANUAL 下签名器卡显示「人工打款模式」而不是红;
   *   ② `/api/internal/payouts` —— MANUAL 下拒绝领单。这不是洁癖:signer 领单会
   *      持有 10 分钟排他锁,而运营同时在后台手动打款,两边都以为自己该付这一笔;
   *   ③ `availablePayoutNetworks` —— MANUAL 下 Tron 不再要求 payout secret
   *      (那道闸问的是「有没有人能签这笔」,人工打款的答案是「有,是人」)。
   */
  payoutMode: 'AUTO' | 'MANUAL';
}

/**
 * 未配置时的默认提现规则。**全站唯一一份** —— 服务层(`withdrawalConfig`)与
 * 后台「提现规则」表单都读这里,不许任何地方再抄一遍(见文件头)。
 */
export const WITHDRAWAL_DEFAULTS: WithdrawalConfig = {
  // **`requirePaymentPassword` 默认 true**(2026-08-30 用户拍板 B 档)。
  // 改之前默认 false,后果很具体:一个没设支付密码的玩家,提现路径上**一道闸都没有** ——
  // 会话被盗 → 加自己的收款地址 → 提走,全程只需要一个会话。
  // 而账户总览的「未设置支付密码」待办**也只在这个开关为 true 时才出现**,
  // 所以他既没有闸,也没人告诉他没有闸。
  // 默认打开之后:未设置者提现与加地址被 428 挡下并引导去设置,待办同时出现。
  // ⚠️ 存量租户的 config 里显式写着 false(后台表单保存整块时写进去的),
  // **不会**被这个默认值覆盖 —— 那要跑一次 `npm run paypwd:require-backfill`(交接文档一次性动作)。
  autoApprove: true, requirePaymentPassword: true, minUsd: 0, maxUsd: 0, feePercent: 0, feeFixedUsd: 0, dailyMaxUsd: 0, dailyMaxCount: 0,
  // **`addressCooldownHours` 默认 24**(2026-09-20 PO 定,T53)。改之前默认 0、而且嵌在白名单里,
  // 白名单本身默认关 —— 两个默认叠起来的结果是:这道闸对**绝大多数租户等于不存在**,
  // 而后台那一格写着一个像模像样的数字。盗号者改完密码就能提到自己的新地址。
  // ⚠️ 这是**资金闸默认值的变更**:没显式配过它的租户,上线后玩家第一次提到新地址要等一天。
  payoutNetworks: [], cryptoAutoApproveMaxUsd: 50, whitelistOnly: false, addressCooldownHours: ADDRESS_COOLDOWN_HOURS_DEFAULT,
  resetCooldownHours: RESET_COOLDOWN_HOURS_DEFAULT,
  // 默认自动 —— 大多数租户最终会自动化,且这也保持了本字段引入前的行为完全不变。
  payoutMode: 'AUTO',
};

function num(v: unknown, d: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d;
}

/**
 * `tenant.config` → 提现规则的**有效值**(缺字段 / 类型不对 / 负数 / 非有限数 = 默认)。
 *
 * 2026-09-19(战役「风控与审计整改」T13a)从 `withdrawals.ts#withdrawalConfig` 搬进纯层:「放松判定」
 * (`controlWeakening.ts`)要按有效值比,必须读与提现闸**同一段**解析 —— 搬运逐字节等价,`withdrawalConfig`
 * 现在只是把 `tenant.config` 交给它。`payoutNetworks` 只认字符串元素;`payoutMode` 走 `parsePayoutMode`。
 */
export function parseWithdrawalConfig(config: unknown): WithdrawalConfig {
  const cfg = (config as Record<string, unknown> | null | undefined) ?? {};
  const w = (cfg.withdrawal as Record<string, unknown> | undefined) ?? {};
  const D = WITHDRAWAL_DEFAULTS;
  return {
    autoApprove: typeof w.autoApprove === 'boolean' ? w.autoApprove : D.autoApprove,
    requirePaymentPassword: typeof w.requirePaymentPassword === 'boolean' ? w.requirePaymentPassword : D.requirePaymentPassword,
    minUsd: num(w.minUsd, D.minUsd),
    maxUsd: num(w.maxUsd, D.maxUsd),
    feePercent: num(w.feePercent, D.feePercent),
    feeFixedUsd: num(w.feeFixedUsd, D.feeFixedUsd),
    dailyMaxUsd: num(w.dailyMaxUsd, D.dailyMaxUsd),
    dailyMaxCount: num(w.dailyMaxCount, D.dailyMaxCount),
    payoutNetworks: Array.isArray(w.payoutNetworks) ? (w.payoutNetworks as unknown[]).filter((x): x is string => typeof x === 'string') : D.payoutNetworks,
    cryptoAutoApproveMaxUsd: num(w.cryptoAutoApproveMaxUsd, D.cryptoAutoApproveMaxUsd),
    whitelistOnly: typeof w.whitelistOnly === 'boolean' ? w.whitelistOnly : D.whitelistOnly,
    addressCooldownHours: num(w.addressCooldownHours, D.addressCooldownHours),
    resetCooldownHours: num(w.resetCooldownHours, D.resetCooldownHours),
    payoutMode: parsePayoutMode(w.payoutMode),
  };
}
