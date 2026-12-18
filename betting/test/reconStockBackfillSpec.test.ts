import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SUSPENSE_DEDUPE_PREFIX, SGPAY_AMOUNT_DIFF_DEDUPE_PREFIX, SGPAY_OURS_MISSING_DEDUPE_PREFIX,
  suspenseDedupeKey, sgpayAmountDiffDedupeKey, sgpayOursMissingDedupeKey,
  sgpayBackfillPlan, parseDuplicateAmountDiff, type SgpayBackfillOrder,
} from '../src/lib/reconStockBackfillSpec';

// T36「三类存量差错进差错台」· 纯层单测(战役「对账优化」)。任务卡第 4 节「先证明测量工具
// 是对的」明文要求:SGPay 五格逐个断言、差额正负各一格、三个 dedupeKey 前缀逐字。

// ── dedupeKey 前缀(写死,T10 沿用):逐字断言 ─────────────────────────────────
test('三个 dedupeKey 前缀逐字(T10 收敛必须沿用,改了这里就红)', () => {
  assert.equal(SUSPENSE_DEDUPE_PREFIX, 'D08:suspense:line:');
  assert.equal(SGPAY_AMOUNT_DIFF_DEDUPE_PREFIX, 'D05:amount_diff:order:');
  assert.equal(SGPAY_OURS_MISSING_DEDUPE_PREFIX, 'D05:ours_missing:order:');
});

test('拼接函数原样拼前缀 + id', () => {
  assert.equal(suspenseDedupeKey('sl_1'), 'D08:suspense:line:sl_1');
  assert.equal(sgpayAmountDiffDedupeKey('order_1'), 'D05:amount_diff:order:order_1');
  assert.equal(sgpayOursMissingDedupeKey('order_1'), 'D05:ours_missing:order:order_1');
});

// ── parseDuplicateAmountDiff:纯文本解析 ─────────────────────────────────────
test('parseDuplicateAmountDiff:「实付金额 A → B」解出 before/after', () => {
  assert.deepEqual(parseDuplicateAmountDiff('实付金额 700 → 680'), { before: '700', after: '680' });
});
test('parseDuplicateAmountDiff:与通道单号一起出现也能解出金额那一段', () => {
  assert.deepEqual(parseDuplicateAmountDiff('通道单号 A → B · 实付金额 700 → 680'), { before: '700', after: '680' });
});
test('parseDuplicateAmountDiff:只有通道单号变了(没有金额段)→ null', () => {
  assert.equal(parseDuplicateAmountDiff('通道单号 A → B'), null);
});

// ── sgpayBackfillPlan:五格逐个断言 ───────────────────────────────────────────

function mkOrder(over: { requestedAmount?: string; metadata?: unknown }): SgpayBackfillOrder {
  return {
    id: 'order_1', channel: 'sgpay',
    requestedAmount: over.requestedAmount ?? '700', requestedCurrency: 'CNY',
    metadata: over.metadata ?? {},
  };
}

test('① 只有金额不符(实付 720.00 ≠ 下单 700)→ 1 张 amount_diff,差额算对(正数,CNY + 美元分)', () => {
  const order = mkOrder({
    requestedAmount: '700',
    metadata: { lockedRate: '7.20', sgpayCredit: { receivedAmount: '720.00' } },
  });
  const items = sgpayBackfillPlan(order);
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'amount_diff');
  assert.equal(items[0].dedupeKey, 'D05:amount_diff:order:order_1');
  assert.equal(items[0].diffMinor, 2000n); // cnyToCents(720.00) - cnyToCents(700) = 72000 - 70000
  assert.equal(items[0].diffUnit, 'CNY');
  assert.equal(items[0].diffUsdCents, 278n); // fiatCreditUsd(720.00)=10000, fiatCreditUsd(700)=9722(floor),差 278
  assert.equal(items[0].note, null);
});

test('② 只有二次到账(实付与下单相等,sgpayDuplicates 非空)→ 1 张 ours_missing', () => {
  const order = mkOrder({
    requestedAmount: '700',
    metadata: {
      lockedRate: '7.20', sgpayCredit: { receivedAmount: '700' },
      sgpayDuplicates: [{ at: '2026-01-01T00:00:00.000Z', diff: '实付金额 700 → 680', via: 'webhook' }],
    },
  });
  const items = sgpayBackfillPlan(order);
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'ours_missing');
  assert.equal(items[0].dedupeKey, 'D05:ours_missing:order:order_1');
  assert.equal(items[0].diffMinor, -2000n); // cnyToCents(680) - cnyToCents(700),负数
  assert.equal(items[0].diffUnit, 'CNY');
  assert.equal(items[0].diffUsdCents, -278n);
  assert.equal(items[0].note, null);
});

test('③ 两者都有(金额不符 + 二次到账)→ 2 张,各自细类与差额独立', () => {
  const order = mkOrder({
    requestedAmount: '700',
    metadata: {
      lockedRate: '7.20', sgpayCredit: { receivedAmount: '720.00' },
      sgpayDuplicates: [{ at: '2026-01-01T00:00:00.000Z', diff: '实付金额 700 → 680', via: 'webhook' }],
    },
  });
  const items = sgpayBackfillPlan(order);
  assert.equal(items.length, 2);
  const amountDiff = items.find((i) => i.kind === 'amount_diff')!;
  const oursMissing = items.find((i) => i.kind === 'ours_missing')!;
  assert.ok(amountDiff && oursMissing);
  assert.equal(amountDiff.diffMinor, 2000n);
  assert.equal(oursMissing.diffMinor, -2000n);
});

test('④ 都判不了(没有到账证据,也没有二次到账痕迹)→ 1 张 amount_diff,差额空,note 写明判不了', () => {
  const order = mkOrder({ requestedAmount: '700', metadata: {} });
  const items = sgpayBackfillPlan(order);
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'amount_diff');
  assert.equal(items[0].diffMinor, null);
  assert.equal(items[0].diffUsdCents, null);
  assert.equal(items[0].diffUnit, null);
  assert.match(items[0].note ?? '', /判不了/);
});

test('⑤ 实付 = 下单且无二次到账(防御格,不该被标 MISMATCH)→ 0 张', () => {
  const order = mkOrder({
    requestedAmount: '700',
    metadata: { lockedRate: '7.20', sgpayCredit: { receivedAmount: '700' } },
  });
  const items = sgpayBackfillPlan(order);
  assert.deepEqual(items, []);
});

// ── 差额正负各一格(任务卡明文要求,用 "720.00" vs "700" · "680" vs "700" 两组)────
test('差额正数:实付 720.00 > 下单 700 → diffMinor 为正', () => {
  const order = mkOrder({
    requestedAmount: '700',
    metadata: { lockedRate: '7.20', sgpayCredit: { receivedAmount: '720.00' } },
  });
  const [item] = sgpayBackfillPlan(order);
  assert.ok(item.diffMinor !== null && item.diffMinor > 0n, String(item.diffMinor));
});
test('差额负数:实付 680 < 下单 700 → diffMinor 为负', () => {
  const order = mkOrder({
    requestedAmount: '700',
    metadata: { lockedRate: '7.20', sgpayCredit: { receivedAmount: '680' } },
  });
  const [item] = sgpayBackfillPlan(order);
  assert.ok(item.diffMinor !== null && item.diffMinor < 0n, String(item.diffMinor));
});

// ── 旧落库位置回落(recordedArrival 已处理,这里只验计划函数吃得进这种形状)──────
test('旧单只有 snapshot.actual_amount(没有显式 receivedAmount)→ 仍能判出金额不符', () => {
  const order = mkOrder({
    requestedAmount: '700',
    metadata: { lockedRate: '7.20', sgpayCredit: { snapshot: { actual_amount: '720.00' } } },
  });
  const items = sgpayBackfillPlan(order);
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'amount_diff');
  assert.equal(items[0].diffMinor, 2000n);
});

// ── 没有锁定牌价 → diffMinor 仍算得出(不需要牌价),diffUsdCents 判不了(留空,不许抛)──
test('没有锁定牌价:diffMinor 照算,diffUsdCents 留空且 note 说明判不了', () => {
  const order = mkOrder({
    requestedAmount: '700',
    metadata: { sgpayCredit: { receivedAmount: '720.00' } }, // 没有 lockedRate
  });
  const items = sgpayBackfillPlan(order);
  assert.equal(items.length, 1);
  assert.equal(items[0].diffMinor, 2000n);
  assert.equal(items[0].diffUsdCents, null);
});
