import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeWithdrawalFee, payoutBaseUnits, usdCentsFromBaseUnits,
  perTxLimitVerdict, dailyLimitVerdict,
} from '../src/lib/fundsMath';

// 充提金额口径的单测(2026-08-10 盘点补)。
//
// ── 为什么它到今天才存在 ──────────────────────────────────────────────────
// 这五个函数直接决定「玩家拿到多少钱」「一笔链上转账值多少美分」,而在今天之前
// **一条断言都没有** —— 它们长在带 `server-only` 的文件里,单测 import 就整个中止。
// 护栏(幂等锚、重组守卫、锁行复检)写得很密,但没有任何东西证明它们还活着。
//
// 下面每一条都对应一种「不报错、账目自洽、只有对账时才发现」的错法。

const FEE0 = { feePercent: 0, feeFixedUsd: 0 };

// ── 手续费 ────────────────────────────────────────────────────────────────

test('手续费 = 百分比 + 固定费,净额 = 金额 − 手续费', () => {
  // $100 提现,1.5% + $2 → 费 $3.50,到手 $96.50
  const r = computeWithdrawalFee(10_000n, { feePercent: 1.5, feeFixedUsd: 2 });
  assert.equal(r.feeCents, 350n);
  assert.equal(r.netCents, 9_650n);
  // 不变量:两者相加恒等于原金额,一分不多一分不少
  assert.equal(r.feeCents + r.netCents, 10_000n);
});

test('不配手续费 = 一分不收(默认值必须是零,不能是「某个小数」)', () => {
  const r = computeWithdrawalFee(10_000n, FEE0);
  assert.equal(r.feeCents, 0n);
  assert.equal(r.netCents, 10_000n);
});

test('**手续费封顶在提现金额本身** —— 否则玩家会看到「到账 −$1」', () => {
  // 提 $1 而固定费 $5:费只能收到 $1,净额 0,绝不能是负数。
  const r = computeWithdrawalFee(100n, { feePercent: 0, feeFixedUsd: 5 });
  assert.equal(r.feeCents, 100n);
  assert.equal(r.netCents, 0n);
  assert.ok(r.netCents >= 0n, '净额为负 = 账本会被要求付一笔负数');
});

test('百分比手续费**向下取整**,不许把零头算给平台', () => {
  // $10.01 的 1% = 10.01 分。向下取整 = 10 分;四舍五入成 11 分就是多收玩家 1 分,
  // 每笔多收一点,量大了就是一笔对不上的钱。
  const r = computeWithdrawalFee(1_001n, { feePercent: 1, feeFixedUsd: 0 });
  assert.equal(r.feeCents, 10n);
});

test('百分比带小数(0.25%)不落到浮点上', () => {
  // 0.25% × $400 = $1.00。写成 amount * 0.0025 在浮点下可能得到 99.99999…,
  // 取整后少一分 —— 这类偏差只有对账才看得见。
  const r = computeWithdrawalFee(40_000n, { feePercent: 0.25, feeFixedUsd: 0 });
  assert.equal(r.feeCents, 100n);
});

test('大额不溢出、不失精度(远超 2^53)', () => {
  // 一亿美元 = 10^10 分,已经超出 JS 安全整数能表达的分。走 BigInt 必须精确。
  const huge = 10_000_000_000n;
  const r = computeWithdrawalFee(huge, { feePercent: 1, feeFixedUsd: 0 });
  assert.equal(r.feeCents, 100_000_000n);
  assert.equal(r.feeCents + r.netCents, huge);
});

// ── 分 ↔ 代币最小单位 ─────────────────────────────────────────────────────

test('净额 → 代币最小单位(USDT/USDC 6 位小数)', () => {
  assert.equal(payoutBaseUnits(9_650n, 6), 96_500_000n);   // $96.50
  assert.equal(payoutBaseUnits(1n, 6), 10_000n);           // $0.01
  assert.equal(payoutBaseUnits(0n, 6), 0n);
});

test('代币最小单位 → 分,**向下取整**(不许入账比链上实收更多)', () => {
  assert.equal(usdCentsFromBaseUnits(96_500_000n, 6), 9_650n);
  // 0.019999 USDT:真值 1.9999 分 → 只能记 1 分。进位成 2 分就是凭空多给玩家钱。
  assert.equal(usdCentsFromBaseUnits(19_999n, 6), 1n);
  // 低于 1 分的灰尘一律记 0,不许变成 1 分
  assert.equal(usdCentsFromBaseUnits(9_999n, 6), 0n);
});

test('两个换算互为逆运算(分 → 最小单位 → 分,回到原值)', () => {
  for (const cents of [1n, 99n, 100n, 12_345n, 9_650n, 100_000_000n]) {
    assert.equal(usdCentsFromBaseUnits(payoutBaseUnits(cents, 6), 6), cents, `${cents} 分往返后变了`);
  }
});

test('不同小数位的代币也成立(18 位)', () => {
  // 换链/换代币时小数位会变;写死 6 会让金额差 10^12 倍。
  // $1.00 = 100 分,18 位小数下是 10^18 个最小单位。
  assert.equal(payoutBaseUnits(100n, 18), 10n ** 18n);
  assert.equal(usdCentsFromBaseUnits(10n ** 18n, 18), 100n);
});

// ── 单笔限额 ──────────────────────────────────────────────────────────────

const NOLIMIT = { minUsd: 0, maxUsd: 0, dailyMaxUsd: 0, dailyMaxCount: 0 };

test('0 = 不限(四个上限的默认值都必须是「放行」,不是「拦住」)', () => {
  assert.equal(perTxLimitVerdict(1n, NOLIMIT), null);
  assert.equal(perTxLimitVerdict(10n ** 12n, NOLIMIT), null);
});

test('低于单笔最低 → 拦;正好等于最低 → 放行', () => {
  const cfg = { ...NOLIMIT, minUsd: 10 };
  assert.match(perTxLimitVerdict(999n, cfg) ?? '', /单笔最低/);
  assert.equal(perTxLimitVerdict(1_000n, cfg), null, '正好卡在门槛上必须放行,否则永远提不了那个整数额');
});

test('高于单笔最高 → 拦;正好等于最高 → 放行', () => {
  const cfg = { ...NOLIMIT, maxUsd: 500 };
  assert.equal(perTxLimitVerdict(50_000n, cfg), null);
  assert.match(perTxLimitVerdict(50_001n, cfg) ?? '', /单笔最高/);
});

test('带小数的限额($9.99)按字符串精确换算,不走 float', () => {
  const cfg = { ...NOLIMIT, minUsd: 9.99 };
  assert.equal(perTxLimitVerdict(999n, cfg), null, '$9.99 应正好达标');
  assert.match(perTxLimitVerdict(998n, cfg) ?? '', /单笔最低/);
});

// ── 每日限额 ──────────────────────────────────────────────────────────────

test('每日笔数:已达上限就拦(第 N+1 笔,不是第 N 笔)', () => {
  const cfg = { ...NOLIMIT, dailyMaxCount: 3 };
  assert.equal(dailyLimitVerdict({ todayAmountsCents: [1n, 1n], amountCents: 1n, cfg }), null, '今天第 3 笔应放行');
  assert.match(dailyLimitVerdict({ todayAmountsCents: [1n, 1n, 1n], amountCents: 1n, cfg }) ?? '', /笔数上限/);
});

test('每日额度:**本笔要算进总额**,否则最后一笔永远超不了', () => {
  const cfg = { ...NOLIMIT, dailyMaxUsd: 100 };
  // 已提 $60,再提 $40 = 正好 $100 → 放行
  assert.equal(dailyLimitVerdict({ todayAmountsCents: [6_000n], amountCents: 4_000n, cfg }), null);
  // 已提 $60,再提 $40.01 → 超
  assert.match(dailyLimitVerdict({ todayAmountsCents: [6_000n], amountCents: 4_001n, cfg }) ?? '', /每日提现额度/);
});

test('今天一笔都没有时,限额判定不许把「空」当成「已超」', () => {
  const cfg = { minUsd: 0, maxUsd: 0, dailyMaxUsd: 100, dailyMaxCount: 3 };
  assert.equal(dailyLimitVerdict({ todayAmountsCents: [], amountCents: 5_000n, cfg }), null);
});

test('笔数与额度同时超时,先说笔数(玩家更看得懂,也更容易自己判断)', () => {
  const cfg = { minUsd: 0, maxUsd: 0, dailyMaxUsd: 10, dailyMaxCount: 1 };
  const v = dailyLimitVerdict({ todayAmountsCents: [100_000n], amountCents: 100_000n, cfg });
  assert.match(v ?? '', /笔数上限/);
});
