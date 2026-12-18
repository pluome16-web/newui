import { currencyMeta, ACCOUNT_MINOR_PER_UNIT } from './money';
import { ALL_NETWORK_SPECS } from './networkSpec';

// 汇率:1 单位该币种值多少美元。**只登记价格不会漂的币种**(稳定币锚 $1、法币慢变),
// 波动币种(ETH/BTC…)一律不给默认值 —— 见下方 fail-closed 说明。
//
// ── 为什么这里没有 ETH/BTC(2026-07-28,ADR-29)──────────────────────────────
// 平台以 USDT 为记账本位,前期充提只开稳定币(`money.ts` 的 DEPOSIT_CURRENCIES),
// 稳定币 1:1 是事实而不是估值,静态表天然正确。波动币的价格必须来自实时价格源;
// 在没接价格源之前给它一个写死的数字,是**最坏的一种错**:系统不报错、账目自洽、
// 每笔按过期价成交,只有对账时才发现钱少了。所以这里删掉它们,让 `usdRate` 抛错——
// 将来谁开放波动币充提,会被这个错逼着先接价格源,而不是靠人记得。
const DEFAULT_RATES: Record<string, number> = {
  USD: 1,
  // **稳定币那几行从链登记表派生**(2026-09-02),不再手写。
  // 每个代币在 `networkSpec` 里声明 `pegUsd: 1`(字面量类型,波动币过不了编译),
  // 这里照单全收 —— 加币种时"忘了改汇率表"这件事从此不可能发生。
  ...Object.fromEntries(ALL_NETWORK_SPECS.flatMap((s) => s.tokens.map((t) => [t.symbol, t.pegUsd]))),
  CNY: 0.14, // fiat: ~7.1 CNY per USD
};

export function usdRate(currency: string): number {
  // env 覆盖是运维的显式动作(如临时校准 CNY),**不构成价格源** —— 它同样是一个静态数字,
  // 只是从代码搬到了配置。开放波动币的正解是接实时价格源,不是设 RATE_BTC。
  const env = process.env[`RATE_${currency}`];
  if (env && !Number.isNaN(Number(env))) return Number(env);
  const r = DEFAULT_RATES[currency];
  if (r === undefined) {
    throw new Error(`No USD rate for ${currency} —— 未接价格源的币种不参与金额换算(ADR-29:前期只做稳定币充提)`);
  }
  return r;
}

// 结算币一个单位 = 多少最小单位。**不写死 100** —— 见 `money.ACCOUNT_MINOR_PER_UNIT`
// 那段说明:它是「结算币是 USD」这个假设的绊线,日元会变成 1n。
const USD_CENTS = ACCOUNT_MINOR_PER_UNIT;

// Fixed-point scale for money conversion. We NEVER let a JS float touch the amount:
// float multiply + Math.round is half-UP, which over-credits by a cent on ties and
// carries binary-fraction error (0.1*3 ≠ 0.3). Instead we parse the decimal STRING
// exactly into scaled BigInt, scale the rate to the same precision, multiply in
// BigInt, and FLOOR to cents — a deposit credit must never exceed what was received.
const AMOUNT_SCALE = 1_000_000_000_000n; // 1e12 sub-units for the amount (captures 1e-8 crypto)
const AMOUNT_DIGITS = 12;
// Rate is scaled by only 1e9 so `rate × RATE_SCALE` stays within 2^53 even for large
// rates (BTC 60000 → 6e13 ≪ 9.007e15): Math.round on a float above the safe-integer
// limit would silently lose precision. 9 dp of rate precision is ample.
const RATE_SCALE = 1_000_000_000n;

// Convert a human crypto amount (e.g. "0.01" ETH) into USD cents (BigInt), rounding
// DOWN. String-exact; no float participates in the amount. Rejects malformed input.
export function toUsdCents(humanAmount: string | number, currency: string): bigint {
  const s = (typeof humanAmount === 'number' ? numberToDecimalString(humanAmount) : String(humanAmount)).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error('Invalid amount');
  const [intPart, fracRaw = ''] = s.split('.');
  const frac = (fracRaw + '0'.repeat(AMOUNT_DIGITS)).slice(0, AMOUNT_DIGITS);
  const amountScaled = BigInt(intPart) * AMOUNT_SCALE + BigInt(frac); // amount × 1e12, exact
  const rateScaled = BigInt(Math.round(usdRate(currency) * Number(RATE_SCALE))); // rate × 1e9, safe-integer
  // amount×rate at scale 1e21 → cents = ÷(1e21/100) = ÷1e19, integer division floors (≥0).
  return (amountScaled * rateScaled) / ((AMOUNT_SCALE * RATE_SCALE) / USD_CENTS);
}

// Render a finite non-negative number as a plain decimal string (no exponent), so
// float callers still route through the string-exact path above.
function numberToDecimalString(n: number): string {
  if (!Number.isFinite(n) || n < 0) return 'NaN'; // → regex reject → throw
  if (!/e/i.test(String(n))) return String(n);
  return n.toFixed(AMOUNT_DIGITS).replace(/0+$/, '').replace(/\.$/, '');
}

// ── 这里原来有一个 `usdCentsToCrypto`,2026-08-31 盘点删除 ──────────────────
// 它走浮点(`Number(cents)/100 / rate` 再 `toFixed`),2026-08-30 已经把加密出款那条
// 唯一的真实调用点改走纯 BigInt(`fundsMath.payoutBaseUnits`)。当时留了它,注释写的是
// 「保留它是因为还有**非加密**的用途(法币币种的展示换算)」—— **那句话是假的**:
// 全仓生产代码零调用,唯一的消费方是它自己的单测。
// 一个没人用的浮点金额函数,唯一的作用是等着被下一个人捡起来用在钱上。
// USD value (as a number, dollars) of a USD-cents amount — for display helpers.
export function usdCentsToUsd(usdCents: bigint): number {
  return Number(usdCents) / 100;
}

export { USD_CENTS };
