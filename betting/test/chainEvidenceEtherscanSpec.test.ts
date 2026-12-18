import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALL_NETWORK_SPECS } from '../src/lib/networkSpec';
import { CHANNEL_CAPABILITIES, thirdPartyReady } from '../src/lib/reconChannelCapability';
import {
  ETHERSCAN_CHAIN_IDS, etherscanChainId, splitBlockRange, classifyEtherscanResponse, redactEtherscanSecret,
  parseHexQuantity, ETHERSCAN_RESULT_CAP,
} from '../src/lib/chainEvidenceEtherscanSpec';

/**
 * EVM 第三方(Etherscan V2)判定纯层(战役「对账优化」T7b 第②段)。实测依据见
 * `docs/campaigns/2026-09-02-对账优化/verify/t7b/字段对照表.md` 第②段。
 */

test('chainid 与网络一一对应(Etherscan 官方 supported-chains:1 / 42161 / 421614)', () => {
  assert.equal(etherscanChainId('ETHEREUM'), 1);
  assert.equal(etherscanChainId('ARBITRUM'), 42161);
  assert.equal(etherscanChainId('ARBITRUM_SEPOLIA'), 421614);
  assert.equal(etherscanChainId('TRON'), null);
  assert.equal(etherscanChainId('NILE'), null);
  const ids = Object.values(ETHERSCAN_CHAIN_IDS);
  assert.equal(new Set(ids).size, ids.length, 'chainid 不许重复');
});

test('声明「第三方已实现」的 EVM 网络必须登记了 chainid(否则取数层只能每轮报失败回落)', () => {
  const evm = ALL_NETWORK_SPECS.filter((s) => s.family === 'EVM').map((s) => s.network);
  assert.ok(evm.length >= 3, `只扫到 ${evm.length} 条 EVM 网络`);
  for (const n of evm) {
    if (CHANNEL_CAPABILITIES[n].thirdPartyImpl === 'IMPLEMENTED') assert.notEqual(etherscanChainId(n), null, `${n} 声明已实现却没有 chainid`);
  }
  assert.equal(thirdPartyReady('ETHEREUM'), true);
  assert.equal(thirdPartyReady('ARBITRUM'), true);
  assert.equal(thirdPartyReady('ARBITRUM_SEPOLIA'), true);
});

test('对半切:闭区间两段并集恰为原区间、交集为空(穷举小区间,不漏块不重块)', () => {
  for (let a = 0; a < 40; a++) {
    for (let b = a; b < 40; b++) {
      const halves = splitBlockRange(a, b);
      if (a === b) { assert.equal(halves, null, '单块切不动'); continue; }
      assert.ok(halves);
      const [[a1, b1], [a2, b2]] = halves;
      assert.equal(a1, a); assert.equal(b2, b);
      assert.equal(a2, b1 + 1, `[${a},${b}] 两段之间不连续`);
      assert.ok(a1 <= b1 && a2 <= b2, '两段都非空');
      const covered: number[] = [];
      for (let x = a1; x <= b1; x++) covered.push(x);
      for (let x = a2; x <= b2; x++) covered.push(x);
      assert.equal(covered.length, b - a + 1, `[${a},${b}] 块数不等`);
      assert.equal(new Set(covered).size, covered.length, `[${a},${b}] 有重块`);
    }
  }
  // 大块号也不溢出(Arbitrum 已过 5 亿块)
  const big = splitBlockRange(509_000_000, 509_345_600);
  assert.deepEqual(big, [[509_000_000, 509_172_800], [509_172_801, 509_345_600]]);
});

test('响应分类:有数据 / 没数据(status 0 + No records found)/ 撞上限 / 超时 / 其它错', () => {
  const row = { transactionHash: '0x' + 'a'.repeat(64) };
  assert.deepEqual(classifyEtherscanResponse({ status: '1', message: 'OK', result: [row] }), { kind: 'rows', rows: [row] });
  assert.deepEqual(classifyEtherscanResponse({ status: '0', message: 'No records found', result: [] }), { kind: 'rows', rows: [] });
  const full = Array.from({ length: ETHERSCAN_RESULT_CAP }, () => row);
  assert.deepEqual(classifyEtherscanResponse({ status: '1', message: 'OK', result: full }), { kind: 'tooLarge' });
  assert.deepEqual(classifyEtherscanResponse({ status: '0', message: 'Query Timeout occured. Please select a smaller result dataset', result: null }), { kind: 'tooLarge' });
  const rl = classifyEtherscanResponse({ status: '0', message: 'NOTOK', result: 'Max calls per sec rate limit reached (3/sec)' });
  assert.equal(rl.kind, 'error');
  assert.match((rl as { reason: string }).reason, /rate limit/);
  // status 0 + 非「无记录」的数组:不当成功(不许把"对方说出错了"读成"这段没有转账")
  assert.equal(classifyEtherscanResponse({ status: '0', message: 'NOTOK', result: [] }).kind, 'error');
  assert.equal(classifyEtherscanResponse('not json').kind, 'error');
});

test('key 脱敏:apikey 参数值与混进文本里的 key 原文都被去掉', () => {
  const key = 'ABCDEF1234567890SECRETKEY';
  const url = `https://api.etherscan.io/v2/api?chainid=1&module=logs&apikey=${key}&page=1`;
  const out = redactEtherscanSecret(`请求失败:${url};对方回显:Invalid API Key ${key}`, key);
  assert.ok(!out.includes(key), out);
  assert.match(out, /apikey=<已隐去>/);
  assert.equal(redactEtherscanSecret('地址 0xabc(HTTP 500)', key), '地址 0xabc(HTTP 500)', '不含 key 的文本原样不动');
});

test('十六进制数量:Etherscan 把 0 编成 "0x"(实测),按 0 解析;非法值返回 null', () => {
  assert.equal(parseHexQuantity('0x'), 0);
  assert.equal(parseHexQuantity('0x0'), 0);
  assert.equal(parseHexQuantity('0xa0'), 160);
  assert.equal(parseHexQuantity('0x1e5cad7d'), 509390205);
  assert.equal(parseHexQuantity('12'), null);
  assert.equal(parseHexQuantity('0xzz'), null);
  assert.equal(parseHexQuantity(undefined), null);
  assert.equal(parseHexQuantity(5), null);
});
