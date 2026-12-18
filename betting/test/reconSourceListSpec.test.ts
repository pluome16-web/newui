import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  parseSourceKey, sourceLabel, sourceHref, compareSources, chainFamilyOf, SOURCE_TAG, successRatePct, failureReasonOf,
  sourceKeyStatus, keyStatusText, quotaOfScanPlan, quotaText, type SourceDisplay,
} from '../src/lib/reconSourceListSpec';
import { sourceKeyOf, thirdPartySourceKeyOf } from '../src/lib/chainEvidenceSpec';
import { balanceSourceKey } from '../src/lib/fiatBalanceSpec';
import { sheetSourceKey } from '../src/lib/reconBalanceSheetSpec';
import { STATUS_TAGS } from '../src/components/admin';

// 对账总览 · 数据源块纯层(T18 第②段)+ 两条源码守卫(托管页与总览读同一个「最近一轮实际数据源」· key 原文不经过读层)。
// HTTP 那一端(黄灯阈值 / key 不下发原文 / 托管页行为不变 / 隔离)在 `scripts/e2e-recon-overview.ts` ⑪⑫。

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');

test('数据源键:四种拼法都认得(拼法取写入方自己的函数,不在测试里手写)', () => {
  assert.deepEqual(parseSourceKey(sourceKeyOf('TRON')), { kind: 'chain_same', network: 'TRON', object: null });
  assert.deepEqual(parseSourceKey(thirdPartySourceKeyOf('ARBITRUM')), { kind: 'chain_third', network: 'ARBITRUM', object: null });
  assert.deepEqual(parseSourceKey(balanceSourceKey('sgpay')), { kind: 'fiat_balance', network: null, object: 'sgpay' });
  assert.deepEqual(parseSourceKey(sheetSourceKey('fiat:sgpay')), { kind: 'sheet', network: null, object: 'fiat:sgpay' });
  assert.deepEqual(parseSourceKey('sgpay:query'), { kind: 'other', network: null, object: null }, '认不出的原样列出,不丢');
  assert.deepEqual(parseSourceKey('NOTANET:SAME_SOURCE'), { kind: 'other', network: null, object: null }, '不是登记过的网络不当 CHAIN 行');
});

test('名字 / 出处 / 链族', () => {
  assert.match(sourceLabel(parseSourceKey('TRON:THIRD_PARTY'), 'TRON:THIRD_PARTY'), /TronScan/);
  assert.match(sourceLabel(parseSourceKey('ETHEREUM:THIRD_PARTY'), 'ETHEREUM:THIRD_PARTY'), /Etherscan/);
  assert.match(sourceLabel(parseSourceKey('NILE:SAME_SOURCE'), 'NILE:SAME_SOURCE'), /同源节点/);
  assert.equal(sourceLabel(parseSourceKey('sheet:fiat:sgpay'), 'sheet:fiat:sgpay', '法币 · sgpay'), '调节表 · 法币 · sgpay');
  assert.equal(sourceLabel(parseSourceKey('x:y'), 'x:y'), 'x:y');
  assert.equal(sourceHref(parseSourceKey('sgpay:balance')), '/admin/reconciliation/fiat?tab=balance');
  assert.equal(sourceHref(parseSourceKey('other')), null);
  assert.equal(chainFamilyOf('NILE'), 'TRON');
  assert.equal(chainFamilyOf('ARBITRUM'), 'EVM');
  assert.equal(chainFamilyOf(null), null);
});

test('排序:CHAIN 行在前、按网络、同源在第三方前;再法币、调节表、认不出的', () => {
  const keys = ['sheet:crypto:TRON:T', 'zz', 'sgpay:balance', 'TRON:THIRD_PARTY', 'NILE:THIRD_PARTY', 'TRON:SAME_SOURCE', 'NILE:SAME_SOURCE'];
  const rows = keys.map((k) => ({ sourceKey: k, ...parseSourceKey(k) }));
  assert.deepEqual(rows.sort(compareSources).map((r) => r.sourceKey),
    ['NILE:SAME_SOURCE', 'NILE:THIRD_PARTY', 'TRON:SAME_SOURCE', 'TRON:THIRD_PARTY', 'sgpay:balance', 'sheet:crypto:TRON:T', 'zz']);
});

test('健康三态 → 标签:键都在登记表里,只有「健康」是绿(降级黄、未启用灰)', () => {
  const tags = STATUS_TAGS as Record<string, { color: string; text: string }>;
  for (const [d, k] of Object.entries(SOURCE_TAG) as [SourceDisplay, string][]) {
    assert.ok(tags[k], `${k} 不在 STATUS_TAGS 里`);
    if (d === 'healthy') assert.equal(tags[k].color, 'green');
    else assert.notEqual(tags[k].color, 'green', `${d} 显示成了绿色`);
  }
  assert.equal(tags[SOURCE_TAG.degraded].color, 'gold');
});

test('7 日成功率:向下取一位(89.99% 不许显示 90.0%);没有尝试 = null;失败原因只在最近一次不是 ok 时给', () => {
  assert.equal(successRatePct(10, 9), 90);
  assert.equal(successRatePct(10000, 8999), 89.9);
  assert.equal(successRatePct(0, 0), null);
  assert.equal(failureReasonOf(null), null);
  assert.equal(failureReasonOf({ outcome: 'ok', detail: 'x' }), null);
  assert.equal(failureReasonOf({ outcome: 'error', detail: '超时' }), '超时');
  assert.equal(failureReasonOf({ outcome: 'no_rpc', detail: null }), 'no_rpc');
});

test('key 状态:只有配没配 / 来源 / 可选三样;第三方按链族取来源,同源 TRON 看本站 TronGrid key,其余不适用', () => {
  const flags = { tronApiKeySet: true, tronScanApiKeyOrigin: 'tenant' as const, etherscanApiKeyOrigin: null };
  assert.deepEqual(sourceKeyStatus(parseSourceKey('NILE:THIRD_PARTY'), flags), { configured: true, origin: 'tenant', optional: false });
  assert.deepEqual(sourceKeyStatus(parseSourceKey('ARBITRUM:THIRD_PARTY'), flags), { configured: false, origin: null, optional: false });
  assert.deepEqual(sourceKeyStatus(parseSourceKey('TRON:SAME_SOURCE'), flags), { configured: true, origin: 'tenant', optional: true });
  assert.equal(sourceKeyStatus(parseSourceKey('ETHEREUM:SAME_SOURCE'), flags), null);
  assert.equal(sourceKeyStatus(parseSourceKey('sgpay:balance'), flags), null);
  assert.equal(keyStatusText(null), '不适用');
  assert.equal(keyStatusText({ configured: true, origin: 'platform', optional: false }), '已配置(平台默认)');
  assert.equal(keyStatusText({ configured: false, origin: null, optional: true }), '未配置(可选)');
  // 形状本身就装不下原文:只有这三个键
  assert.deepEqual(Object.keys(sourceKeyStatus(parseSourceKey('NILE:THIRD_PARTY'), flags)!).sort(), ['configured', 'optional', 'origin']);
});

test('额度用量:只在 CHAIN 行;同源行取同源预算、第三方行取第三方预算;形状认不出 = null', () => {
  const plan = { version: 1, mode: 'SELECTED', planned: 50, fullSet: 80, truncated: 10, counts: null,
    capacity: { capacity: 40, injected: false, requestsPerAddress: 2, sameSourceBudget: 300, thirdPartyBudget: 100, thirdPartyGapMs: 250 } };
  assert.deepEqual(quotaOfScanPlan('chain_same', plan), { mode: 'SELECTED', scanned: 40, planned: 50, truncated: 10, capacity: 40, budget: 300 });
  assert.equal(quotaOfScanPlan('chain_third', plan)?.budget, 100);
  assert.equal(quotaOfScanPlan('fiat_balance', plan), null, '不是 CHAIN 行不给额度');
  assert.equal(quotaOfScanPlan('chain_same', null), null);
  assert.equal(quotaOfScanPlan('chain_same', { mode: 'FULL' }), null);
  assert.equal(quotaText(null), '—');
  assert.equal(quotaText(quotaOfScanPlan('chain_same', plan)), '上一轮扫 40 / 计划 50 个地址(容量 40,截掉 10)· 每轮请求预算 300');
});

test('守卫:托管页与总览读同一个「最近一轮实际数据源」—— 托管接口不许再有私有副本', () => {
  const custody = read('src/app/api/admin/custody/route.ts');
  assert.match(custody, /import \{ thirdPartyLastRunLine \} from '@\/lib\/reconSourceList'/);
  assert.doesNotMatch(custody, /function thirdPartyLastRunLine/, '托管接口又写了一份私有的 —— 两边会各自漂');
  assert.match(custody, /thirdPartyLastRun: await thirdPartyLastRunLine\(tenant\.id, n\)/);
  const list = read('src/lib/reconSourceList.ts');
  assert.match(list, /export async function thirdPartyLastRunLine/);
  assert.match(list, /thirdPartyLastRunLine\(tenantId, p\.network as DepositNetwork\)/, '总览第三方行要读同一个函数');
});

test('守卫:key 原文不经过数据源读层 —— 只读 custodyView 的布尔与来源标签,不调解密 / 解析原文的函数', () => {
  const list = read('src/lib/reconSourceList.ts');
  for (const fn of ['tenantTronScanApiKey', 'tenantEtherscanApiKey', 'tenantTronApiKey', 'decryptSecret', 'decryptOrNull', 'process.env']) {
    assert.ok(!list.includes(fn), `数据源读层碰了 ${fn} —— key 原文会有机会进返回体`);
  }
  assert.match(list, /const flags = \{ tronApiKeySet: cv\.tronApiKeySet, tronScanApiKeyOrigin: cv\.tronScanApiKeyOrigin, etherscanApiKeyOrigin: cv\.etherscanApiKeyOrigin \}/,
    '只许从 custodyView 挑这三样,不许把整个视图带出去');
  // 数据源健康判定只有一个判据:读层调 currentSourceHealthVerdict,纯层不另写阈值
  assert.match(list, /currentSourceHealthVerdict\(tenantId, sourceKey, now\)/);
  const spec = read('src/lib/reconSourceListSpec.ts');
  assert.doesNotMatch(spec, /0\.9\b|90 \* |24 \* 60/, '纯层另写了黄灯阈值 —— 判据只在 reconEvidenceSpec.sourceHealthVerdict');
});
