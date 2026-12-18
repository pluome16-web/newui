import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fiatCreditUsd, cryptoOrderUsd, statusRefusal, normalizeTxHash, txHashVariants, txHashUsedMessage, overLimitMessage,
  manualDepositPayloadSchema, manualDepositSummary, sourceOf, MANUAL_CONFIRM_STATUSES, SGPAY_REQUERY_STATUSES,
} from '../src/lib/manualDepositSpec';
import { manualCreditLimits, overManualCreditLimit, DEFAULT_MANUAL_CREDIT_MAX_CENTS } from '../src/lib/manualCredit';

// ════════════════════════════════════════════════════════════════════════════
// 人工入账口径层(战役「风控与审计整改」T11,PRD `2026-09-18-funds-entry-and-internal-control` §3.1)。
// 纯函数,**喂真实数据形状跑一遍**(纪律 ②ˣ:不 grep 源码);接线由 `test/manualDepositEntry.test.ts` 钉。
// ════════════════════════════════════════════════════════════════════════════

const fiatOrder = (over: Record<string, unknown> = {}) => ({
  channel: 'mock-fiat-bank', requestedAmount: '10000000', requestedCurrency: 'USD', metadata: {}, ...over,
});

// ── 法币「本笔入账美元分」:上限判定与入账共用这一个函数 ─────────────────────────
test('法币实到金额:填 100 而下单 10,000,000 → 入账 $100(不是下单额);不填 → 下单金额', () => {
  const got = fiatCreditUsd(fiatOrder(), { amount: '100' });
  assert.ok(got.ok && got.usdCents === 10_000n, `填了实到 100 却算成 ${got.ok ? got.usdCents : got.message}`);
  const dflt = fiatCreditUsd(fiatOrder({ requestedAmount: '30' }), {});
  assert.ok(dflt.ok && dflt.usdCents === 3_000n, '不填实到金额应按下单金额');
});

test('法币 sgpay 单:按订单锁定牌价换算;缺实付金额 / 缺牌价一律 fail-closed,不回退静态汇率', () => {
  const sg = (over: Record<string, unknown> = {}) => fiatOrder({ channel: 'sgpay', requestedAmount: '720.00', requestedCurrency: 'CNY', metadata: { lockedRate: '7.20' }, ...over });
  const ok = fiatCreditUsd(sg(), { amount: '720.00' });
  assert.ok(ok.ok && ok.usdCents === 10_000n && ok.sgpayMismatch === false, `锁价 7.20 下 720 CNY 应为 $100,实得 ${ok.ok ? ok.usdCents : ok.message}`);
  const mismatch = fiatCreditUsd(sg(), { amount: '360.00' });
  assert.ok(mismatch.ok && mismatch.usdCents === 5_000n && mismatch.sgpayMismatch === true, '实付≠下单额要标 MISMATCH 并照实付入账');
  const noAmount = fiatCreditUsd(sg(), {});
  assert.ok(!noAmount.ok && /通道未给实付金额/.test(noAmount.message), '缺实付金额必须拒(沿用「必须填实到金额」)');
  const noRate = fiatCreditUsd(sg({ metadata: {} }), { amount: '720.00' });
  assert.ok(!noRate.ok && /锁定牌价/.test(noRate.message), '缺锁定牌价必须拒,不许回退静态汇率');
});

test('法币:金额为 0 / 负数一律拒;非法金额与没有汇率的币种照旧抛(自动路径行为不变,调用方自己 catch)', () => {
  const zero = fiatCreditUsd(fiatOrder({ requestedAmount: '0' }), {});
  assert.ok(!zero.ok && zero.message === '金额无效');
  assert.throws(() => fiatCreditUsd(fiatOrder(), { amount: 'abc' }), /Invalid amount/);
  assert.throws(() => fiatCreditUsd(fiatOrder({ requestedCurrency: 'XYZ' }), {}), /No USD rate/);
});

test('加密单确认到账:按下单金额 × 汇率;金额 0 拒', () => {
  const r = cryptoOrderUsd({ requestedAmount: '7', requestedCurrency: 'USDT' });
  assert.ok(r.ok && r.usdCents === 700n && r.human === '7');
  const zero = cryptoOrderUsd({ requestedAmount: '0', requestedCurrency: 'USDT' });
  assert.ok(!zero.ok && zero.message === '到账金额无效');
});

// ── 单笔上限:没配 = $1,000、0 = 不限、正数 = 该值 ───────────────────────────────
test('单笔上限:没配 = $1,000(100000 分);显式 0 = 不限;正数 = 该值;非法值回落 $1,000', () => {
  assert.equal(DEFAULT_MANUAL_CREDIT_MAX_CENTS, 100_000n);
  assert.equal(manualCreditLimits(null).maxPerTxCents, 100_000n);
  assert.equal(manualCreditLimits({ config: {} }).maxPerTxCents, 100_000n);
  assert.equal(manualCreditLimits({ config: { deposit: {} } }).maxPerTxCents, 100_000n);
  assert.equal(manualCreditLimits({ config: { deposit: { manualCreditMaxUsd: 0 } } }).maxPerTxCents, 0n, '显式 0 = 不限');
  assert.equal(manualCreditLimits({ config: { deposit: { manualCreditMaxUsd: 250 } } }).maxPerTxCents, 25_000n);
  // 脏值不许静默变成「不限」:负数 / 字符串 / NaN 都按没配处理。
  for (const bad of [-5, '500', Number.NaN, null]) {
    assert.equal(manualCreditLimits({ config: { deposit: { manualCreditMaxUsd: bad } } }).maxPerTxCents, 100_000n, `脏值 ${String(bad)} 不该放开上限`);
  }
});

test('超限判定:等于上限放行、多一分拒、0 不限;超限话术说得出上限是多少、去哪改', () => {
  assert.equal(overManualCreditLimit(100_000n, 100_000n), false);
  assert.equal(overManualCreditLimit(100_001n, 100_000n), true);
  assert.equal(overManualCreditLimit(999_999_999n, 0n), false);
  const msg = overLimitMessage(150_000n, 100_000n);
  assert.match(msg, /1000\.00 USD/, '没说上限是多少');
  assert.match(msg, /1500\.00/, '没说本次是多少');
  assert.match(msg, /资金限额/, '没说去哪一页改');
  assert.match(msg, /\/admin\/limits/, '没给页面地址');
});

// ── 状态闸 ──────────────────────────────────────────────────────────────────
test('状态闸:确认到账只许待付款 / 确认中;已入账 / 已失败 / 已过期 / 已冲正各有自己的话', () => {
  for (const ok of MANUAL_CONFIRM_STATUSES) assert.equal(statusRefusal(ok, MANUAL_CONFIRM_STATUSES), null, `${ok} 应放行`);
  assert.equal(statusRefusal('CREDITED', MANUAL_CONFIRM_STATUSES), '订单已加值', '文案沿用改造前那一句');
  for (const [st, word] of [['FAILED', '已失败'], ['EXPIRED', '已过期'], ['REVERSED', '已冲正']] as const) {
    const m = statusRefusal(st, MANUAL_CONFIRM_STATUSES);
    assert.ok(m && m.includes(`「${word}」`), `${st} 的拒绝没说清是「${word}」:${m}`);
    assert.ok(/不能人工入账/.test(m), `${st} 的拒绝没说不能入账`);
  }
  assert.ok(statusRefusal('REVERSED', MANUAL_CONFIRM_STATUSES)!.includes('重新充值'), '已冲正的话术要给下一步');
  assert.ok(statusRefusal(undefined, MANUAL_CONFIRM_STATUSES), '订单不存在(读不到状态)也要拒,不许放行');
});

test('状态闸:SGPay 反查比确认到账多放一档「已过期」;已入账 / 已失败 / 已冲正仍拒', () => {
  assert.deepEqual([...SGPAY_REQUERY_STATUSES], ['CREATED', 'CONFIRMING', 'EXPIRED']);
  assert.equal(statusRefusal('EXPIRED', SGPAY_REQUERY_STATUSES), null, '已过期的 SGPay 单可以反查(设计内)');
  assert.ok(statusRefusal('EXPIRED', MANUAL_CONFIRM_STATUSES), '确认到账不许对已过期的单入账');
  for (const st of ['CREDITED', 'FAILED', 'REVERSED']) assert.ok(statusRefusal(st, SGPAY_REQUERY_STATUSES), `${st} 不该允许反查入账`);
});

// ── 链上哈希 ────────────────────────────────────────────────────────────────
test('链上哈希:去空白转小写;判重的写法包含原样与小写;拒绝文案不透出别家租户的任何信息', () => {
  assert.equal(normalizeTxHash('  0xABCdef12  '), '0xabcdef12');
  assert.equal(normalizeTxHash(undefined), '');
  assert.deepEqual(txHashVariants('0xABC'), ['0xABC', '0xabc']);
  assert.deepEqual(txHashVariants('0xabc'), ['0xabc']);

  const same = txHashUsedMessage({ id: 'ord_mine_1', tenantId: 'ten_A' }, 'ten_A');
  assert.ok(same.includes('ord_mine_1'), '本租户内命中可以说是哪一笔');
  const other = txHashUsedMessage({ id: 'ord_SECRET_B', tenantId: 'ten_B_SECRET' }, 'ten_A');
  assert.ok(!other.includes('ord_SECRET_B') && !other.includes('ten_B_SECRET') && !other.includes('ten_B'),
    `别家租户命中的拒绝透出了对方信息:${other}`);
  assert.match(other, /入过账/);
});

// ── 审批 payload 与摘要 ────────────────────────────────────────────────────
test('审批 payload:旧 payload(无 source)一律视为手工补记,字段与改造前逐个一致', () => {
  const legacy = { network: 'ARBITRUM', txHash: '0xabc', toAddress: '0xdef', amount: '12.5', logIndex: 0, reason: '扫链漏了' };
  const parsed = manualDepositPayloadSchema.safeParse(legacy);
  assert.ok(parsed.success, '旧 payload 解析不过 —— 在途的 deposit.manualCredit 审批单会变成「提交内容不兼容」');
  assert.equal(sourceOf(parsed.data), 'manual');
  assert.ok(!('source' in parsed.data) || parsed.data.source === undefined, '解析不许凭空补一个 source(会改变 payloadHash)');
  const sum = manualDepositSummary(legacy);
  assert.match(sum.text, /手工补记 12\.5\(ARBITRUM\)到 0xdef · 交易 0xabc · 原因:扫链漏了/, '旧摘要文案变了');
});

test('审批 payload:四种来源各自解析;缺字段 / 未知来源解析不过', () => {
  const fiat = { source: 'fiat_confirm', orderId: 'o1', reason: 'r', receivedAmount: '100', username: 'alice', amount: '10000000', currency: 'USD' };
  const crypto = { source: 'crypto_confirm', orderId: 'o2', reason: 'r', txHash: '0xabc', username: 'bob', amount: '7', currency: 'USDT' };
  const imp = { source: 'settlement_import', channel: 'bank-x', fileSource: 'a.csv', reason: 'r', lines: [{ reference: 'o1', amount: '10', currency: 'USD' }] };
  const manual = { source: 'manual', network: 'TRON', txHash: '0xabc', toAddress: 'T1', amount: '1', logIndex: 0, reason: 'r' };
  for (const [name, p] of [['fiat', fiat], ['crypto', crypto], ['import', imp], ['manual', manual]] as const) {
    assert.ok(manualDepositPayloadSchema.safeParse(p).success, `${name} payload 解析不过`);
  }
  assert.equal(sourceOf(manualDepositPayloadSchema.parse(fiat)), 'fiat_confirm');
  assert.equal(sourceOf(manualDepositPayloadSchema.parse(crypto)), 'crypto_confirm');
  assert.equal(sourceOf(manualDepositPayloadSchema.parse(imp)), 'settlement_import');
  assert.equal(sourceOf(manualDepositPayloadSchema.parse(manual)), 'manual');
  assert.ok(!manualDepositPayloadSchema.safeParse({ ...crypto, txHash: undefined }).success, '加密确认缺哈希不该解析过');
  assert.ok(!manualDepositPayloadSchema.safeParse({ ...imp, lines: [] }).success, '结算导入零行不该解析过');
  assert.ok(!manualDepositPayloadSchema.safeParse({ source: 'who_knows', reason: 'r' }).success, '未知来源不该解析过');
});

test('审批摘要:每种来源都说出「补多少 · 给谁 · 哪笔单 / 哪个哈希 · 为什么」', () => {
  const fiat = manualDepositSummary({ source: 'fiat_confirm', orderId: 'ord1', reason: '银行已到账', receivedAmount: '100', username: 'alice', amount: '10000000', currency: 'USD' }).text;
  for (const k of ['alice', 'ord1', '10000000 USD', '实到 100', '银行已到账']) assert.ok(fiat.includes(k), `法币确认摘要缺「${k}」:${fiat}`);
  const fiatDefault = manualDepositSummary({ source: 'fiat_confirm', orderId: 'ord1', reason: 'r', username: 'alice', amount: '30', currency: 'USD' }).text;
  assert.ok(fiatDefault.includes('按下单金额'), '没填实到金额时摘要要说明按下单金额入账');
  const crypto = manualDepositSummary({ source: 'crypto_confirm', orderId: 'ord2', reason: '已核对', txHash: '0xfeed', username: 'bob', amount: '7', currency: 'USDT' }).text;
  for (const k of ['bob', 'ord2', '7 USDT', '0xfeed', '已核对']) assert.ok(crypto.includes(k), `加密确认摘要缺「${k}」:${crypto}`);
  const imp = manualDepositSummary({ source: 'settlement_import', channel: 'bank-x', fileSource: 'a.csv', reason: '补三笔', lines: [1, 2, 3] });
  for (const k of ['bank-x', 'a.csv', '共 3 行', '补三笔']) assert.ok(imp.text.includes(k), `结算导入摘要缺「${k}」:${imp.text}`);
  assert.equal(imp.href, '/admin/reconciliation/fiat?tab=statement', '结算导入的入口在法币渠道对账「流水文件核对」页签(T18 改指)');
});
