import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CRYPTO_RUN_DIMENSIONS, CRYPTO_RUN_NETWORKS, D04_COUNT_LABELS, isCryptoRunDimension, isCryptoRunNetwork,
  cryptoRunDimension, cryptoExceptionDimensionsOf, exceptionChainRef, exceptionBelongsToTab, cryptoRunCountLabels,
} from '../src/lib/cryptoReconRunsViewSpec';
import { NETWORK_SPECS } from '../src/lib/networkSpec';
import {
  d01DedupeKeyForChainFact, d01DedupeKeyForOrder, d20DedupeKeyForOrder, d02DedupeKeyForChainFact, d02DedupeKeyForWithdrawal,
  d03DedupeKeyForChainFact, d20DedupeKeyForWithdrawal,
} from '../src/lib/cryptoReconSpec';
import { tokenFrozenDedupeKey } from '../src/lib/cryptoBalanceScreenSpec';
import { openExceptionsDeepLink, exceptionsDeepLinkFilters } from '../src/lib/reconExceptionDeepLinkSpec';
import { CIRCUIT_BREAK_DIMENSION_LABELS } from '../src/lib/reconCircuitBreakSpec';

// ════════════════════════════════════════════════════════════════════════════
// 加密渠道对账页四个页签的读侧口径(T9a,战役「对账优化」,D-569)。逐格断言;读库逐一比对在
// `scripts/e2e-crypto-recon-tabs.ts`。
// ════════════════════════════════════════════════════════════════════════════

test('维度白名单:只收 D01–D04;D05 / D20 / CHAIN / 带网络的串 / 空值 / 小写一律不收', () => {
  assert.deepEqual([...CRYPTO_RUN_DIMENSIONS], ['D01', 'D02', 'D03', 'D04']);
  for (const ok of ['D01', 'D02', 'D03', 'D04']) assert.equal(isCryptoRunDimension(ok), true, ok);
  for (const bad of ['D05', 'D20', 'D21', 'CHAIN', 'CHAIN:TRON', 'D01:TRON', 'd01', '', null, undefined, 1]) {
    assert.equal(isCryptoRunDimension(bad), false, String(bad));
  }
});

test('网络白名单 = 链注册表(不手写一份):注册表里的都收,别的一律不收', () => {
  assert.deepEqual([...CRYPTO_RUN_NETWORKS].sort(), Object.keys(NETWORK_SPECS).sort());
  for (const n of Object.keys(NETWORK_SPECS)) assert.equal(isCryptoRunNetwork(n), true, n);
  for (const bad of ['BITCOIN', 'tron', 'D01:TRON', '', null, undefined]) assert.equal(isCryptoRunNetwork(bad), false, String(bad));
  const src = readFileSync('src/lib/cryptoReconRunsViewSpec.ts', 'utf8');
  assert.ok(!/'TRON',\s*'ETHEREUM'/.test(src), '纯层里又手写了一份网络清单');
});

test('ReconRun 维度串与判定写入处同一拼法 `<前缀>:<网络>`', () => {
  assert.equal(cryptoRunDimension('D01', 'TRON'), 'D01:TRON');
  assert.equal(cryptoRunDimension('D04', 'ARBITRUM_SEPOLIA'), 'D04:ARBITRUM_SEPOLIA');
  for (const [file, re] of [
    ['src/lib/cryptoRecon.ts', /`D01:\$\{network\}`/], ['src/lib/cryptoRecon.ts', /`D02:\$\{network\}`/],
    ['src/lib/cryptoRecon.ts', /`D03:\$\{network\}`/], ['src/lib/cryptoBalanceScreen.ts', /`D04:\$\{network\}`/],
  ] as const) assert.match(readFileSync(file, 'utf8'), re, `${file} 的维度拼法变了,读侧要跟着改`);
});

test('熔断登记表已覆盖四个页签的维度(横幅在差错台,本页只链过去)', () => {
  for (const d of CRYPTO_RUN_DIMENSIONS) assert.ok(CIRCUIT_BREAK_DIMENSION_LABELS[d], d);
});

const fact = { txHash: '0xabc', logIndex: 3, factKey: '0xabc:3' };

test('差错单归哪条链:用各维度真实的去重键拼法逐种认(链上事实 → 网络 · 订单 → 订单 id · 提现 → 提现 id)', () => {
  assert.deepEqual(exceptionChainRef(d01DedupeKeyForChainFact('ours_missing', 'TRON', fact)), { kind: 'network', network: 'TRON' });
  assert.deepEqual(exceptionChainRef(d01DedupeKeyForChainFact('unidentified_inflow', 'ARBITRUM', fact)), { kind: 'network', network: 'ARBITRUM' });
  assert.deepEqual(exceptionChainRef(d02DedupeKeyForChainFact('unregistered_outflow', 'ETHEREUM', fact)), { kind: 'network', network: 'ETHEREUM' });
  assert.deepEqual(exceptionChainRef(d03DedupeKeyForChainFact('field_diff', 'NILE', fact)), { kind: 'network', network: 'NILE' });
  assert.deepEqual(exceptionChainRef(tokenFrozenDedupeKey('ARBITRUM_SEPOLIA', '0xAbC', '0xDeF', 'EVM')), { kind: 'network', network: 'ARBITRUM_SEPOLIA' });
  assert.deepEqual(exceptionChainRef(d01DedupeKeyForOrder('amount_diff', 'ord1')), { kind: 'order', id: 'ord1' });
  assert.deepEqual(exceptionChainRef(d20DedupeKeyForOrder('ord2')), { kind: 'order', id: 'ord2' });
  assert.deepEqual(exceptionChainRef(d02DedupeKeyForWithdrawal('theirs_missing', 'wd1')), { kind: 'withdrawal', id: 'wd1' });
  assert.deepEqual(exceptionChainRef(d20DedupeKeyForWithdrawal('wd2')), { kind: 'withdrawal', id: 'wd2' });
});

test('差错单归哪条链:认不出的不猜(归集验真 / 法币 / 乱串 → null)', () => {
  for (const k of ['D03:theirs_missing:sweep:sw1', 'D05:amount_diff:sgpay:o1', 'D06:balance_down:sgpay:2026-09-01', 'x', 'D01:ours_missing', 'D01:k:BITCOIN:0x:1']) {
    assert.equal(exceptionChainRef(k), null, k);
  }
});

test('差错单跟哪个页签:D20 订单的归充值、提现的归提现;其余只在自己的页签', () => {
  const order = { kind: 'order' as const, id: 'o' };
  const wd = { kind: 'withdrawal' as const, id: 'w' };
  const net = { kind: 'network' as const, network: 'TRON' as const };
  assert.deepEqual(cryptoExceptionDimensionsOf('D01'), ['D01', 'D20']);
  assert.deepEqual(cryptoExceptionDimensionsOf('D02'), ['D02', 'D20']);
  assert.deepEqual(cryptoExceptionDimensionsOf('D03'), ['D03']);
  assert.deepEqual(cryptoExceptionDimensionsOf('D04'), ['D04']);
  assert.equal(exceptionBelongsToTab('D01', 'D20', order), true);
  assert.equal(exceptionBelongsToTab('D01', 'D20', wd), false);
  assert.equal(exceptionBelongsToTab('D02', 'D20', wd), true);
  assert.equal(exceptionBelongsToTab('D02', 'D20', order), false);
  assert.equal(exceptionBelongsToTab('D03', 'D20', order), false);
  assert.equal(exceptionBelongsToTab('D01', 'D01', net), true);
  assert.equal(exceptionBelongsToTab('D01', 'D02', net), false);
});

test('D04 四个数的表头按它自己的含义写,不沿用「一致 / 不一致」原词;D01–D03 沿用通用四词(null)', () => {
  assert.equal(cryptoRunCountLabels('D04'), D04_COUNT_LABELS);
  for (const d of ['D01', 'D02', 'D03'] as const) assert.equal(cryptoRunCountLabels(d), null);
  assert.equal(D04_COUNT_LABELS.mismatch, '被冻结');
  assert.equal(D04_COUNT_LABELS.pending, '覆盖存疑');
  for (const v of Object.values(D04_COUNT_LABELS)) assert.ok(v !== '一致' && v !== '不一致', v);
});

test('「去差错台」深链:单一维度单一细类 → 维度 + 细类 + 窗口日;按差错台读的一半读回原样', () => {
  const href = openExceptionsDeepLink('2026-09-01', [{ dimension: 'D01', kind: 'ours_missing', count: 2 }], 'D01');
  assert.deepEqual(exceptionsDeepLinkFilters(Object.fromEntries(new URL(href, 'http://x').searchParams)), { dimension: 'D01', kind: 'ours_missing', windowDay: '2026-09-01' });
  const mixed = openExceptionsDeepLink('2026-09-01', [{ dimension: 'D01', kind: 'ours_missing', count: 1 }, { dimension: 'D20', kind: 'ledger_link_missing', count: 1 }], 'D01');
  assert.deepEqual(exceptionsDeepLinkFilters(Object.fromEntries(new URL(mixed, 'http://x').searchParams)), { windowDay: '2026-09-01' }, '跨维度只带窗口日');
  const none = openExceptionsDeepLink('2026-09-01', [], 'D04');
  assert.deepEqual(exceptionsDeepLinkFilters(Object.fromEntries(new URL(none, 'http://x').searchParams)), { dimension: 'D04', windowDay: '2026-09-01' });
});

test('页面:四个页签各读自己的维度;D04 用自己的标签映射;「去差错台」旁写明不区分链;接口取租户只信会话', () => {
  const tabs = readFileSync('src/app/admin/reconciliation/crypto/cryptoReconTabs.ts', 'utf8');
  for (const [k, dim] of [['deposit', 'D01'], ['withdrawal', 'D02'], ['sweep', 'D03'], ['balance', 'D04']]) {
    assert.match(tabs, new RegExp(`${k}: \\{ dimension: '${dim}'`), `${k} 应读 ${dim}`);
  }
  const tab = readFileSync('src/app/admin/reconciliation/crypto/CryptoRunsTab.tsx', 'utf8');
  assert.match(tab, /const mapping = dimension === 'D04' \? SCREEN_RUN_TAG : RUN_TAG;/);
  // 「无对象」只许改写一致那一格:应核 0 · 核不了 1(取数层没结论)不许被显示成「无对象」——对象数走通用层那一份(T9b 收成一份,
  // 判据见 test/reconRunsViewSpec.test.ts 的 runTagCheckedCount 用例)
  assert.match(tab, /<AuditTag level=\{r\.state\} accountsChecked=\{runTagCheckedCount\(r\)\} mapping=\{mapping\} \/>/);
  assert.match(tab, /差错台不区分链,会看到这一天所有链的该类单子/);
  const route = readFileSync('src/app/api/admin/reconciliation/crypto/runs/route.ts', 'utf8');
  assert.match(route, /adminScope\('recon\.manage', \{ tenantOnly: true \}\)/);
  assert.ok(!/searchParams\.get\('tenant/.test(route) && !/sp\.get\('tenant/.test(route), '接口不许从参数取租户');
});
