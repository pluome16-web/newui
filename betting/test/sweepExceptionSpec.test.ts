import test from 'node:test';
import assert from 'node:assert/strict';
import { SWEEP_MISMATCH_KIND, sweepMismatchDiff, sweepMismatchReasonFromNote } from '../src/lib/sweepExceptionSpec';

// 归集验真失败 → 差错单细类映射与差额计算(T35,战役「对账优化」)。纯层,无 IO。

test('SWEEP_MISMATCH_KIND:四个原因码各自的细类映射(任务卡第②段第2条)', () => {
  assert.equal(SWEEP_MISMATCH_KIND.not_on_chain, 'theirs_missing');
  assert.equal(SWEEP_MISMATCH_KIND.no_matching_transfer, 'theirs_missing');
  assert.equal(SWEEP_MISMATCH_KIND.missing_contract, 'field_diff');
  assert.equal(SWEEP_MISMATCH_KIND.amount_mismatch, 'amount_diff');
});

test('sweepMismatchDiff:amount_mismatch 算出差额 = 回报 − 链上,USD 分按已知精度换算', () => {
  const d = sweepMismatchDiff('amount_mismatch', {
    reportedBaseUnits: 1_000_000n, onChainBaseUnits: 500_000n, tokenContract: '0xusdt', decimals: 6,
  });
  assert.equal(d.diffMinor, 500_000n);
  assert.equal(d.diffUsdCents, 50n); // 500_000 最小单位(6位精度)= 0.5 USDT ≈ $0.50 = 50 分
  assert.equal(d.diffUnit, '0xusdt');
});

test('sweepMismatchDiff:回报小于链上时差额为负(正负号约定:正=平台多出,负=平台损失)', () => {
  const d = sweepMismatchDiff('amount_mismatch', {
    reportedBaseUnits: 500_000n, onChainBaseUnits: 1_000_000n, tokenContract: '0xusdt', decimals: 6,
  });
  assert.equal(d.diffMinor, -500_000n);
  assert.equal(d.diffUsdCents, -50n);
});

test('sweepMismatchDiff:精度未知(decimals=null)时差额分不倒推,但最小单位差额仍给出', () => {
  const d = sweepMismatchDiff('amount_mismatch', {
    reportedBaseUnits: 1_000_000n, onChainBaseUnits: 900_000n, tokenContract: '0xunknown', decimals: null,
  });
  assert.equal(d.diffMinor, 100_000n);
  assert.equal(d.diffUsdCents, null);
});

test('sweepMismatchDiff:非 amount_mismatch 的三个原因码 —— 三个字段恒为 null(不倒推、不猜)', () => {
  for (const reason of ['not_on_chain', 'no_matching_transfer', 'missing_contract'] as const) {
    const d = sweepMismatchDiff(reason, {
      reportedBaseUnits: 1_000_000n, onChainBaseUnits: 0n, tokenContract: '0xusdt', decimals: 6,
    });
    assert.deepEqual(d, { diffMinor: null, diffUsdCents: null, diffUnit: null });
  }
});

test('sweepMismatchReasonFromNote:四种判定层原文精确反推(供存量行「找到或建出」用)', () => {
  assert.equal(sweepMismatchReasonFromNote('链上没有这笔交易'), 'not_on_chain');
  assert.equal(sweepMismatchReasonFromNote('记录缺代币合约(旧格式行),无法核对'), 'missing_contract');
  assert.equal(sweepMismatchReasonFromNote('交易里没有「该充值地址 → 该国库地址」的这个代币转账'), 'no_matching_transfer');
  assert.equal(sweepMismatchReasonFromNote('金额不符:链上 999999,回报 1000000(最小单位)'), 'amount_mismatch');
});

test('sweepMismatchReasonFromNote:识别不了的原文 / 空值 → null(调用方据此从严按 theirs_missing 处理,不在本函数里猜)', () => {
  assert.equal(sweepMismatchReasonFromNote('某个第三方签名器自定义的错误文案'), null);
  assert.equal(sweepMismatchReasonFromNote(null), null);
  assert.equal(sweepMismatchReasonFromNote(''), null);
});
