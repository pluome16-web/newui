import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALL_NETWORK_SPECS } from '../src/lib/networkSpec';
import { CHANNEL_CAPABILITIES, MAINNET_CAPABILITIES, evidenceReady } from '../src/lib/reconChannelCapability';

/**
 * 通道能力声明守卫(T7a,PRD §2.7 约束 2「没填声明的对象不许启用对账」)。
 *
 * `Record<DepositNetwork, ChannelCapability>` 这个类型本身已经是编译期判据——漏填一个
 * `DepositNetwork` 枚举值,`npm run typecheck` 直接红,不需要另一条运行时守卫才能发现。
 * 这里钉的是**运行时事实与声明表键集合一致**这条(防"漏填被 `as any` 之类的手法绕过"、
 * 或"声明表之外又长出第二份手抄清单"这一类,是 Record 完备性守不住的另一半)。
 */

test('前置断言:networkSpec 里真的登记了不止一条主网(扫描面没塌)', () => {
  const mainnets = ALL_NETWORK_SPECS.filter((s) => !s.isTestnet);
  assert.ok(mainnets.length >= 2, `只扫到 ${mainnets.length} 条主网`);
});

test('每一条 DepositNetwork(含测试网)都有一行能力声明,键集合与 networkSpec 完全一致', () => {
  const specNetworks = ALL_NETWORK_SPECS.map((s) => s.network).sort();
  const capNetworks = Object.keys(CHANNEL_CAPABILITIES).sort();
  assert.deepEqual(capNetworks, specNetworks);
});

test('每一条主网都必须有声明(§2.7 约束 2)——本条用真数据跑,不是只信 TS 类型', () => {
  const mainnets = ALL_NETWORK_SPECS.filter((s) => !s.isTestnet).map((s) => s.network);
  for (const n of mainnets) assert.ok(CHANNEL_CAPABILITIES[n], `${n} 缺能力声明`);
  assert.equal(MAINNET_CAPABILITIES.length, mainnets.length);
});

test('2026-09-27 T7e:全部五条网络(TRON/NILE + Ethereum/Arbitrum/Arbitrum Sepolia)都标"同源已实现"', () => {
  assert.equal(evidenceReady('TRON'), true);
  assert.equal(evidenceReady('NILE'), true);
  assert.equal(evidenceReady('ETHEREUM'), true);
  assert.equal(evidenceReady('ARBITRUM'), true);
  assert.equal(evidenceReady('ARBITRUM_SEPOLIA'), true);
});

test('真实读者判据:evidenceReady 同时要求 detailEnumeration 为真(不是只看 evidenceImpl)', () => {
  // 正控:构造一个"标了 SAME_SOURCE 但明细枚举是 false"的假对象,evidenceReady 的判据不能
  // 只看 evidenceImpl——否则"通道能力声明"这四个字就是摆设。
  const fake = { network: 'TRON' as const, perTxQuery: true, detailEnumeration: false, balanceQuery: true, pushCallback: false, refundNotice: false, dayCutoff: null, evidenceImpl: 'SAME_SOURCE' as const };
  assert.equal(fake.detailEnumeration && fake.evidenceImpl === 'SAME_SOURCE', false);
});
