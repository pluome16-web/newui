import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ERC20_TRANSFER_TOPIC, parseErc20Transfers, verifySweepAgainstTransfers, isSweepTransfer,
} from '../src/lib/sweepVerifySpec';

// 归集链上验真的判定层(PRD 2026-09-02-sweep-chain-verify)。
// 纯函数看不见界面 —— 这里不对页面下任何结论(纪律 ②⁗)。

const USDT = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
const FROM = '0x1B48Bdb477f6e6beF0152868C2327e4C2d2d7Ab9';
const TO = '0x94eB47559340e60828c747c058ff661B803A96FB';
const pad = (a: string) => '0x' + a.replace(/^0x/, '').toLowerCase().padStart(64, '0');
const row = { fromAddress: FROM, toAddress: TO, tokenContract: USDT.toLowerCase(), baseUnits: 1_000_000n };

test('parseErc20Transfers:解出 Transfer,跳过别的事件与坏形状', () => {
  const logs = [
    { address: USDT, topics: [ERC20_TRANSFER_TOPIC, pad(FROM), pad(TO)], data: '0x0f4240' }, // 1_000_000
    { address: USDT, topics: ['0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925', pad(FROM), pad(TO)], data: '0x01' }, // Approval,跳过
    { address: USDT, topics: [ERC20_TRANSFER_TOPIC], data: '0x01' }, // 缺 topics,跳过
  ];
  const out = parseErc20Transfers(logs);
  assert.equal(out.length, 1);
  assert.equal(out[0].amount, 1_000_000n);
  assert.equal(out[0].from.toLowerCase(), FROM.toLowerCase());
  assert.equal(out[0].to.toLowerCase(), TO.toLowerCase());
});

test('verify:链上完全一致 → VERIFIED;大小写差异不影响(R5)', () => {
  // 事实全大写化 —— 库里是 checksum、receipt 里常是小写,比较必须归一。
  const t = [{ contract: USDT.toUpperCase().replace('0X', '0x'), from: FROM.toLowerCase(), to: TO.toUpperCase().replace('0X', '0x'), amount: 1_000_000n }];
  assert.deepEqual(verifySweepAgainstTransfers(row, t), { status: 'VERIFIED' });
});

test('verify:链上没有这笔交易 → MISMATCH,说清原因', () => {
  const v = verifySweepAgainstTransfers(row, null);
  assert.equal(v.status, 'MISMATCH');
  assert.match((v as { note: string }).note, /链上没有/);
  // T35:原因码给 `not_on_chain`(细类映射 / 差额计算的判定入口,见 sweepExceptionSpec.ts);
  // 判定逻辑与文案本身一字不改,只加这个码。
  assert.equal((v as { reason: string }).reason, 'not_on_chain');
});

test('verify:金额不符 → MISMATCH 并给出两个数(排查的下手线索);原因码 amount_mismatch 且带链上金额', () => {
  const v = verifySweepAgainstTransfers(row, [{ contract: USDT, from: FROM, to: TO, amount: 999_999n }]);
  assert.equal(v.status, 'MISMATCH');
  assert.match((v as { note: string }).note, /999999/);
  assert.match((v as { note: string }).note, /1000000/);
  assert.equal((v as { reason: string }).reason, 'amount_mismatch');
  // 只有 amount_mismatch 才带 `onChainBaseUnits`(差额计算要用)——其余三种原因不带。
  assert.equal((v as { onChainBaseUnits?: bigint }).onChainBaseUnits, 999_999n);
});

test('verify:交易里没有对应转账(from/to 都对不上任何一条)→ 原因码 no_matching_transfer', () => {
  const other = '0x0000000000000000000000000000000000000001';
  const v = verifySweepAgainstTransfers(row, [{ contract: USDT, from: FROM, to: other, amount: 1_000_000n }]);
  assert.equal(v.status, 'MISMATCH');
  assert.equal((v as { reason: string }).reason, 'no_matching_transfer');
  assert.equal((v as { onChainBaseUnits?: bigint }).onChainBaseUnits, undefined);
});

test('verify:同路径拆多条 Transfer 按和算 —— 非标准合约不许误杀', () => {
  const t = [
    { contract: USDT, from: FROM, to: TO, amount: 400_000n },
    { contract: USDT, from: FROM, to: TO, amount: 600_000n },
  ];
  assert.deepEqual(verifySweepAgainstTransfers(row, t), { status: 'VERIFIED' });
});

test('verify:换一个收款地址 / 换一个合约 → 不算数(灌数字的那两个方向)', () => {
  const other = '0x0000000000000000000000000000000000000001';
  assert.equal(verifySweepAgainstTransfers(row, [{ contract: USDT, from: FROM, to: other, amount: 1_000_000n }]).status, 'MISMATCH');
  assert.equal(verifySweepAgainstTransfers(row, [{ contract: other, from: FROM, to: TO, amount: 1_000_000n }]).status, 'MISMATCH');
});

test('verify:旧格式行(缺代币合约)显式 MISMATCH,不静默通过;原因码 missing_contract', () => {
  const v = verifySweepAgainstTransfers({ ...row, tokenContract: '' }, [{ contract: USDT, from: FROM, to: TO, amount: 1_000_000n }]);
  assert.equal(v.status, 'MISMATCH');
  assert.equal((v as { reason: string }).reason, 'missing_contract');
});

test('isSweepTransfer:from 不在充值地址集合 / 合约不在目录 → 不算归集(补录筛选)', () => {
  const fundedLower = new Set([FROM.toLowerCase()]);
  const knownContractsLower = new Set([USDT.toLowerCase()]);
  const base = { contract: USDT, from: FROM, to: TO, amount: 1n };
  assert.equal(isSweepTransfer(base, { fundedLower, knownContractsLower }), true);
  // 别人打进国库的钱(比如租户自己充值金库)不是归集
  assert.equal(isSweepTransfer({ ...base, from: TO }, { fundedLower, knownContractsLower }), false);
  assert.equal(isSweepTransfer({ ...base, contract: '0x0000000000000000000000000000000000000002' }, { fundedLower, knownContractsLower }), false);
});
