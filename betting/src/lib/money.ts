import { ALL_DEPOSIT_TOKENS } from './networkSpec';

// Money utilities. All amounts move around the system as BigInt minor units.
// Crypto uses 8 decimals (satoshi-style) so balances stay within int64 range.

export interface CurrencyMeta {
  code: string;
  name: string;
  decimals: number; // internal storage decimals
  display: number; // default display decimals
  kind: 'crypto' | 'fiat';
}

export const CURRENCIES: Record<string, CurrencyMeta> = {
  // USD is the internal accounting + gameplay currency (cents, 2 dp).
  USD: { code: 'USD', name: '美元', decimals: 2, display: 2, kind: 'fiat' },
  // Crypto are deposit/withdrawal currencies only; converted to/from USD.
  BTC: { code: 'BTC', name: '比特币', decimals: 8, display: 8, kind: 'crypto' },
  ETH: { code: 'ETH', name: '以太坊', decimals: 8, display: 6, kind: 'crypto' },
  USDT: { code: 'USDT', name: '泰达币', decimals: 8, display: 2, kind: 'crypto' },
  USDC: { code: 'USDC', name: 'USD Coin', decimals: 8, display: 2, kind: 'crypto' },
  // 2026-09-02 补:批 D 加 DAI 时漏了这一条(潜伏一天 —— `currencyMeta('DAI')` 会抛错)。
  // 现在由 `test/tokenRegistry.test.ts` 钉住:每个登记的充值币种都必须有展示元信息。
  DAI: { code: 'DAI', name: 'Dai', decimals: 8, display: 2, kind: 'crypto' },
  // 2026-09-02:Tron 上的 USDD(链上 18 位;这里的 decimals 是**内部记账刻度**,与链上小数位无关)
  USDD: { code: 'USDD', name: 'Decentralized USD', decimals: 8, display: 2, kind: 'crypto' },
  // Fiat deposit currencies (delayed settlement, T+1).
  CNY: { code: 'CNY', name: '人民币', decimals: 2, display: 2, kind: 'fiat' },
};

export const SUPPORTED_CURRENCIES = Object.keys(CURRENCIES);

// The single currency in which balances, bets, winnings and the ledger are kept.
export const ACCOUNT_CURRENCY = 'USD';

/**
 * **结算币一个单位等于多少个最小单位**(USD:100 分)。
 *
 * 从 `CURRENCIES` 推导,不写死 —— 全仓「除以 100 / 乘以 100」的地方都该用它。
 *
 * ⚠️ **这是「结算币是 USD」这个假设的绊线。** 日元是 **0 位小数**(¥1 就是最小单位),
 * 结算币一旦改成 JPY,这个值会变成 `1n`,而所有「按分四舍五入」「除以 100 显示」
 * 的地方都要重审舍入方向。`test/settlementCurrency.test.ts` 钉住:
 * 它必须等于 `10 ** currencyMeta(ACCOUNT_CURRENCY).decimals`,而不是某个人手写的 100。
 */
export const ACCOUNT_MINOR_PER_UNIT = 10n ** BigInt(CURRENCIES[ACCOUNT_CURRENCY].decimals);

/** 结算币在界面上显示几位小数(USD:2)。 */
export const ACCOUNT_DISPLAY_DECIMALS = CURRENCIES[ACCOUNT_CURRENCY].display;

// 玩家可充值 / 提现的加密币种 —— **只放稳定币**(2026-07-28 用户拍板,ADR-29)。
//
// 为什么这条清单不是"支持哪些币"的展示项,而是一道资金闸:提现路由用它校验手工/线下
// 出款的币种(`api/wallet/withdraw`),链上出款那条分支的币种由网络配置写死。清单里一旦
// 混进波动币(此前误留了 ETH/BTC),玩家就能选它提现,而金额换算走的是 `rates.ts` 里
// **写死的静态汇率** —— BTC 写死 $60,000 而市价 $90,000 时,平台每笔按五折卖币。
// 稳定币按 $1 记账是本平台的记账本位,静态表天然正确;要开放 ETH/BTC 必须先接价格源
// (`rates.ts` 已 fail-closed:未接价格源时对波动币抛错,不会静默按旧价成交)。
// 2026-09-01 加入 DAI(用户拍板,ADR-29 扩充):它同样是锚 $1 的稳定币,
// 与 USDT/USDC 落在 ADR-29 那条理由的同一侧 ——「1:1 是事实而非估值,静态表天然正确」。
// **这张清单不再手写**(2026-09-02):它从 `networkSpec` 的链登记表派生。
// 改之前加一个币要同时改三处(这里 + `rates.ts` + `networkSpec`),**少一处什么都不会发生**
// —— 而那不是理论:批 D 加 DAI 时就漏了下面 `CURRENCIES` 那一条,潜伏一天没人知道。
// 现在加币只改 `networkSpec.tokens` 一处,汇率与本清单自动跟上;
// 仍需手写的只有 `CURRENCIES` 的展示元信息(名字/显示位数推不出来),由守卫钉住。
export const DEPOSIT_CURRENCIES: string[] = ALL_DEPOSIT_TOKENS;

// Fiat currencies a player may deposit in (delayed/T+1 settlement).
export const FIAT_DEPOSIT_CURRENCIES = ['CNY'];

export function isSupportedCurrency(code: string): boolean {
  return code in CURRENCIES;
}

export function currencyMeta(code: string): CurrencyMeta {
  const m = CURRENCIES[code];
  if (!m) throw new Error(`Unsupported currency: ${code}`);
  return m;
}

// Parse a human string like "1.25" into BigInt minor units for a currency.
export function toMinorUnits(value: string | number, currency: string): bigint {
  const { decimals } = currencyMeta(currency);
  const str = String(value).trim();
  if (!/^-?\d+(\.\d+)?$/.test(str)) {
    throw new Error(`Invalid amount: ${value}`);
  }
  const negative = str.startsWith('-');
  const [intPart, fracPartRaw = ''] = str.replace('-', '').split('.');
  if (fracPartRaw.length > decimals) {
    throw new Error(`Too many decimal places for ${currency} (max ${decimals})`);
  }
  const fracPart = fracPartRaw.padEnd(decimals, '0');
  const combined = `${intPart}${fracPart}`.replace(/^0+(?=\d)/, '');
  const result = BigInt(combined || '0');
  return negative ? -result : result;
}

// Format BigInt minor units back into a human string.
export function fromMinorUnits(
  amount: bigint,
  currency: string,
  opts: { displayDecimals?: number } = {},
): string {
  const meta = currencyMeta(currency);
  const decimals = meta.decimals;
  const display = opts.displayDecimals ?? meta.display;

  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  const base = 10n ** BigInt(decimals);
  const intPart = abs / base;
  const fracPart = abs % base;

  let fracStr = fracPart.toString().padStart(decimals, '0');
  // Trim/extend to the requested display precision.
  if (display < decimals) {
    fracStr = fracStr.slice(0, display);
  } else if (display > decimals) {
    fracStr = fracStr.padEnd(display, '0');
  }

  const sign = negative ? '-' : '';
  return fracStr.length > 0 ? `${sign}${intPart}.${fracStr}` : `${sign}${intPart}`;
}

// BigInt is not JSON-serializable; convert balances to strings for API output.
export function serializeAmount(amount: bigint): string {
  return amount.toString();
}

/**
 * 玩家端**美元金额的唯一展示口径**:`$8,205.30`(2026-08-30 用户拍板「都带 $ 和千分位」)。
 *
 * ── 它解决的问题 ──────────────────────────────────────────────────────────
 * 同一个余额此前在玩家端有**五种写法**:钱包大卡 `$8205.30`、顶栏胶囊 `$8,205.30`、
 * 游戏内钱包 `8205.30`(连 $ 都没有)、提现页 `8205.30 USD`、加载前还会闪一下 `0`。
 * 每个落点各自 `\`$${…}\`` 拼一遍,而**每一处单看都写得对** —— 错在没有一处口径。
 * 更早还兑现过一次:钱包大卡的首屏由服务端拼 `$`、刷新走接口拿纯数字,
 * 于是玩家切个窗口回来 `$` 就没了(用户实机报的就是这个)。
 *
 * ── 两个入口,按**输入形状**选,不许猜 ────────────────────────────────────
 * · `formatUsd`      —— 喂**小数串**(`fromMinorUnits` 的产物 / 接口的 `display` 字段)
 * · `formatUsdCents` —— 喂**最小单位**(分)
 * 分成两个是因为喂错的形态是 `$820,530.00` 而不是报错 —— 一眼看不出来,
 * 而它恰好是「金额多了两个零」这种最贵的显示缺陷。
 *
 * ── 不走浮点 ──────────────────────────────────────────────────────────────
 * 千分位是在**字符串上**插的,不经 `Number` —— 与本文件其余部分同一条铁律。
 * (`toLocaleString` 要先转 number,大额会掉精度。)
 */
export function formatUsd(v: string | number | null | undefined): string {
  const g = groupAmount(v);
  // 认不出形状就原样退回(调用方喂了 `—`/`…` 这类占位符时,该由它自己分支)。
  if (g === null) return String(v ?? '').trim();
  // **负号在 `$` 外面**:`-$5.00`,不是 `$-5.00`。重构成两层时这里第一次写反了,
  // 被 `test/usdDisplay.test.ts` 当场抓住 —— 那条断言存在的理由就是这个。
  return g.startsWith('-') ? `-$${g.slice(1)}` : `$${g}`;
}

/**
 * **只加千分位与两位小数,不加货币符号** —— 给「符号由别处给」的场合用。
 *
 * 现在唯一的用处是后台用户列表那一格:它是**多币种堆叠**(`USD 1,499.78` /
 * `USDT 30.00`),币种代码已经写在前面,再套 `formatUsd` 会变成 `USD $1,499.78`。
 * 2026-09-01 之前那一格是**裸的小数串**(`USD 1499.78`,没有千分位)。
 *
 * 返回 `null` = 认不出形状(占位符之类),调用方自己决定显示什么 ——
 * 不在这里替它编一个数字出来。同样**不走浮点**,千分位在字符串上插。
 */
export function groupAmount(v: string | number | null | undefined): string | null {
  if (typeof v === 'number' && !Number.isFinite(v)) return '0.00';
  const s = String(v ?? '').trim();
  if (s === '') return '0.00';
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const neg = s.startsWith('-');
  const [int, frac = ''] = (neg ? s.slice(1) : s).split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${grouped}.${(frac + '00').slice(0, 2)}`;
}

/** 同上,但输入是**最小单位(分)**。 */
export function formatUsdCents(cents: bigint | string | number | null | undefined): string {
  if (cents === null || cents === undefined || cents === '') return '$0.00';
  try {
    return formatUsd(fromMinorUnits(BigInt(cents), ACCOUNT_CURRENCY));
  } catch {
    return formatUsd(String(cents)); // 不是整数形状时退回小数串那条路
  }
}

/**
 * **人民币展示的唯一口径**(2026-09-02,法币充值 SGPay)—— 与 `formatUsd` 同族。
 *
 * 玩家端本来只有美元一个口径(`usdDisplayGuard` 只守 `$`)。法币充值引入了 CNY 落点
 * (充值金额、通道限额、`pay_amount` 大字),不给一个统一口径的话,每一处各自
 * `¥${…}` / `元` / 千分位有无地拼一遍,就是「美元五种写法」那个事故换成人民币重演。
 * 页面一律走这个函数,不许自己拼符号。千分位在字符串上插(走 `groupAmount`,不经
 * `Number`),与「金额禁用浮点」同一条铁律。
 *
 * 喂**小数串**(接口给的 `requestedAmount`/`lockedRate`/`pay_amount` 都是小数串)。
 * 认不出形状原样退回(占位符 `—`/`…` 由调用方分支),与 `formatUsd` 一致。
 */
export function formatCny(v: string | number | null | undefined): string {
  const g = groupAmount(v);
  if (g === null) return String(v ?? '').trim();
  return g.startsWith('-') ? `-¥${g.slice(1)}` : `¥${g}`;
}
