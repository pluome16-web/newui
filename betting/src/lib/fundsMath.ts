import { toMinorUnits, ACCOUNT_CURRENCY, ACCOUNT_MINOR_PER_UNIT } from './money';

// 充值 / 提现的**金额口径**。无 IO、无 `server-only`,所以单测能直接 import 它。
//
// ── 为什么单独一个文件(2026-08-10 盘点)────────────────────────────────────
// 这几个函数直接决定「玩家拿到多少钱」「一笔链上转账值多少美分」,
// 而它们此前长在 `withdrawals.ts` / `networks.ts` 里 —— 那两个文件顶部都有
// `import 'server-only'`,**在 `tsx --test` 下 import 就会整个文件中止**。
// 结果是它们一条断言都没有:41 套回归 E2E 里没有,单测里也没有。
// 护栏写得再密,没有东西证明它还活着 —— 重构改错了不会红。
//
// 这次只做**纯搬运**,一行行为都没改:先把口径挪到测得到的地方,再补断言。
// (与 `cashbackPeriods.ts` / `upstreamCatalog.ts` 同一模式:口径抽进无 IO 的纯模块,
// 断言写在行为上,而不是 grep 源码。)
//
// 判据留给下一个人:**任何「决定钱数」的计算都该在这里,不该在带 server-only 的文件里。**

/** 提现限额/手续费配置里本模块用得到的那几项(与 `WithdrawalConfig` 同名同义)。 */
export interface FeeConfig {
  feePercent: number;   // 按提现金额收的百分比
  feeFixedUsd: number;  // 每笔额外固定费用(USD)
}
export interface LimitConfig {
  minUsd: number;       // 单笔最低,0 = 不限
  maxUsd: number;       // 单笔最高,0 = 不限
  dailyMaxUsd: number;  // 每日累计上限,0 = 不限
  dailyMaxCount: number;// 每日笔数上限,0 = 不限
}

/**
 * 手续费(USD 分),并给出净额。fee 封顶在提现金额本身 —— 否则净额为负,
 * 玩家会看到一笔「提现 $1,到账 −$2」。
 */
export function computeWithdrawalFee(amountCents: bigint, cfg: FeeConfig): { feeCents: bigint; netCents: bigint } {
  // 百分比取自配置(是个小数,如 1.5 表示 1.5%),先 ×100 取整成「万分比」再做整数运算 ——
  // 浮点只碰**配置值**,不碰金额本身(金额红线:BigInt 最小单位)。
  const pct = (amountCents * BigInt(Math.round(cfg.feePercent * 100))) / 10000n;
  const fixed = toMinorUnits(String(cfg.feeFixedUsd), ACCOUNT_CURRENCY); // 字符串精确换算,不做 float × 100
  let fee = pct + fixed;
  if (fee < 0n) fee = 0n;
  if (fee > amountCents) fee = amountCents;
  return { feeCents: fee, netCents: amountCents - fee };
}

/**
 * 净额(USD 分)→ 代币最小单位。稳定币 ≈ $1,所以只是小数位对齐。
 * 分是 2 位小数,代币是 `tokenDecimals` 位,差额补零。
 */
export function payoutBaseUnits(netCents: bigint, tokenDecimals: number): bigint {
  return netCents * 10n ** BigInt(tokenDecimals - 2);
}

/**
 * 代币最小单位 → **人类可读的代币数量字符串**(纯 BigInt,无浮点)。
 *
 * 2026-08-30 从 `deposits.ts` 搬到这里,因为它有了第二个调用方:
 * 提现要用它算「玩家看到的到账金额」。改之前那一处走的是
 * `usdCentsToCrypto`(`Number(cents)/100 / rate` 再 `toFixed`)——
 * **同一个数两套算法**:玩家看到的和链上实际打出去的各算各的。
 * 今天两者恰好一致(稳定币锚 $1,波动币在 `usdRate` 那里 fail-closed),
 * 但那是"恰好",不是保证 —— 这正是「各写一遍」的形状。
 */
export function formatBaseUnits(baseUnits: bigint, decimals: number): string {
  const base = 10n ** BigInt(decimals);
  const int = baseUnits / base;
  const frac = (baseUnits % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac ? `${int}.${frac}` : `${int}`;
}

/**
 * 代币最小单位 → USD 分(上面的逆运算,充值入账用)。
 * **向下取整**:多余的零头不给玩家,而不是四舍五入进来 —— 后者在极端情况下
 * 会入账比链上实收更多的钱。
 */
export function usdCentsFromBaseUnits(baseUnits: bigint, decimals: number): bigint {
  // **不写死 100** —— 结算币是日元时它是 1n(见 `money.ACCOUNT_MINOR_PER_UNIT`)。
  return (baseUnits * ACCOUNT_MINOR_PER_UNIT) / 10n ** BigInt(decimals);
}

/**
 * 单笔限额判定。命中返回给玩家看的那句话,不命中返回 null。
 *
 * 全程 BigInt 比较:配置里的 USD 用 `toMinorUnits` 字符串精确换算成分,
 * **不能**写成 `Number(cents)/100` —— 那会把钱放到浮点上比大小。
 */
export function perTxLimitVerdict(amountCents: bigint, cfg: LimitConfig): string | null {
  if (cfg.minUsd > 0 && amountCents < toMinorUnits(String(cfg.minUsd), ACCOUNT_CURRENCY)) return `单笔最低提现 $${cfg.minUsd}`;
  if (cfg.maxUsd > 0 && amountCents > toMinorUnits(String(cfg.maxUsd), ACCOUNT_CURRENCY)) return `单笔最高提现 $${cfg.maxUsd}`;
  return null;
}

/**
 * 每日限额判定。`todayAmountsCents` = 今天已占用额度的那些提现金额。
 *
 * 「哪些算占用」由调用方决定并且**必须包含在途的**:钱在申请那一刻就已经扣了,
 * 一笔已放行未确认的链上出款当然占了今天的额度。漏掉它,自动放行的加密提现
 * 就会静默掉出上限之外。
 *
 * 笔数先判、金额后判:两条都超时,玩家先看到笔数那句(更好懂,也更容易自己判断)。
 */
export function dailyLimitVerdict(args: {
  todayAmountsCents: bigint[]; amountCents: bigint; cfg: LimitConfig;
}): string | null {
  const { cfg } = args;
  if (cfg.dailyMaxCount > 0 && args.todayAmountsCents.length >= cfg.dailyMaxCount) {
    return `已达每日提现笔数上限(${cfg.dailyMaxCount} 笔)`;
  }
  if (cfg.dailyMaxUsd > 0) {
    const total = args.todayAmountsCents.reduce((a, c) => a + c, 0n) + args.amountCents;
    if (total > toMinorUnits(String(cfg.dailyMaxUsd), ACCOUNT_CURRENCY)) {
      return `超过每日提现额度上限($${cfg.dailyMaxUsd})`;
    }
  }
  return null;
}

/**
 * 谁把币打出去。`AUTO`(M2)= 租户主机上的签名器自动签发;`MANUAL`(M1)= 运营
 * 用自有钱包打款后回填哈希。
 *
 * **默认 AUTO,且一切认不出的值都落回 AUTO** —— 这个方向是刻意的。认错方向的两种后果
 * 不对称:误判成 AUTO,最坏是服务状况页多红一格(看得见、改得动);误判成 MANUAL,
 * 平台会开始拒绝给一个**正在正常工作的签名器**派单,而那一侧的表现只是「出款忽然不动了」。
 * 所以只认精确的 'MANUAL',别的一律 AUTO。
 *
 * 放在这里(纯模块)而不是 withdrawals.ts,是因为那份带 `server-only`,
 * 一旦被单测 import 会让整个测试文件当场中止 —— 上一轮资金数学零覆盖就是栽在这。
 */
export function parsePayoutMode(v: unknown): 'AUTO' | 'MANUAL' {
  return v === 'MANUAL' ? 'MANUAL' : 'AUTO';
}


// ── 打款交易哈希的格式判定(2026-08-12 盘点查出)──────────────────────────
//
// **两条链的哈希长得不一样,而原来只有一条正则**:
//   · EVM(以太坊 / Arbitrum 等):`0x` + 64 位十六进制
//   · TRON:**不带 `0x`** 的 64 位十六进制(签名器返回 `tx.txID`,链上查回 `transaction_id`)
//
// 用 EVM 那条正则卡所有链的后果,分两种,**都是静默的**:
//   · 自动出款:签名器已经把钱**广播到链上**了,回报被格式校验拒绝 → 单子永远停在
//     「排队中」。更糟的是链上探针后来查到那笔转账、调回报时同样被拒,
//     而那个调用的异常是被 `.catch(() => {})` 吞掉的 —— 钱出去了、单子没闭环、零信号;
//     · 人工打款:运营在后台表单里**根本填不进** Tron 哈希。
//
// 判定放这里(无 IO 的纯层)而不是 `networks.ts`:后者顶部有 `server-only`,
// 后台表单是客户端组件,引它会整个炸(纪律 ②ᶜ 的同一形态)。

/** 链族。与 `networks.ts` 的 `AddressFamily` 同一套取值,但这里不 import 它(那边是 server-only)。 */
export type TxHashFamily = 'EVM' | 'TRON';

/** 该链族的交易哈希长什么样。**给运营看的提示文案也从这里出**,别在表单里另写一句。 */
export const TX_HASH_SHAPE: Record<TxHashFamily, { re: RegExp; hint: string }> = {
  EVM: { re: /^0x[0-9a-fA-F]{64}$/, hint: '以 0x 开头的 64 位十六进制' },
  TRON: { re: /^[0-9a-fA-F]{64}$/, hint: '64 位十六进制(TRON 不带 0x 前缀)' },
};

/**
 * 这个哈希对这条链族合法吗。
 *
 * `family` 取不到时(存量单据没记链、或调用方拿不到)**放行两种形态之一**,
 * 而不是一律按 EVM 卡死 —— fail-closed 在这里是错的:卡住的那一刻钱已经在链上了,
 * 拒绝回报不会把钱收回来,只会让单子永远挂着。
 */
export function isValidTxHash(hash: string, family?: TxHashFamily | null): boolean {
  const h = hash.trim();
  if (family) return TX_HASH_SHAPE[family].re.test(h);
  return TX_HASH_SHAPE.EVM.re.test(h) || TX_HASH_SHAPE.TRON.re.test(h);
}
