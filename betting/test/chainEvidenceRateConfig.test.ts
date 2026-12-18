import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  parseChainEvidenceRateConfig, chainEvidenceRateEnv, chainEvidenceRateConfig, rateConfigAlert,
  CHAIN_EVIDENCE_RATE_ITEMS, CHAIN_EVIDENCE_RATE_KEYS, RATE_CONFIG_ALERT_KEY, type ChainEvidenceRateKey,
} from '../src/lib/chainEvidenceRateConfig';

/**
 * 链上独立取数的预算与请求间隔(战役「对账优化」T7d,D-557)。
 * 纯层:不配取默认 · 合法值生效 · 非数字 / 0 / 负数 / 超上限回落默认并返回问题项 · 上下限边界。
 */

const DEFAULTS: Record<ChainEvidenceRateKey, number> = {
  CHAIN_EVIDENCE_REQUEST_BUDGET: 400,
  CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET: 400,
  EVM_CHAIN_EVIDENCE_REQUEST_BUDGET: 400,
  EVM_CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET: 400,
  ETHERSCAN_MIN_GAP_MS: 400,
  TRONSCAN_MIN_GAP_MS: 1200,
};

test('不配 = 改前写死的值(预算 400 · Etherscan 400ms · TronScan 1200ms),不算问题', () => {
  const r = parseChainEvidenceRateConfig({});
  assert.deepEqual(r.values, DEFAULTS);
  assert.deepEqual(r.problems, []);
});

test('空串 / 纯空白 = 不配(与改前 `X || 400` 的空串口径一致),不算问题', () => {
  const r = parseChainEvidenceRateConfig({ ETHERSCAN_MIN_GAP_MS: '', TRONSCAN_MIN_GAP_MS: '   ' });
  assert.equal(r.values.ETHERSCAN_MIN_GAP_MS, 400);
  assert.equal(r.values.TRONSCAN_MIN_GAP_MS, 1200);
  assert.deepEqual(r.problems, []);
});

test('合法值生效(含前后空白),其余项仍取默认', () => {
  const r = parseChainEvidenceRateConfig({ EVM_CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET: ' 5000 ', ETHERSCAN_MIN_GAP_MS: '120' });
  assert.equal(r.values.EVM_CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET, 5000);
  assert.equal(r.values.ETHERSCAN_MIN_GAP_MS, 120);
  assert.equal(r.values.EVM_CHAIN_EVIDENCE_REQUEST_BUDGET, 400);
  assert.deepEqual(r.problems, []);
});

for (const [raw, reason] of [
  ['abc', '不是正整数'], ['0', '小于下限'], ['-5', '不是正整数'], ['1.5', '不是正整数'], ['1e3', '不是正整数'],
  ['0x10', '不是正整数'], ['+400', '不是正整数'], ['NaN', '不是正整数'], ['Infinity', '不是正整数'],
  ['100001', '大于上限'], ['99999999999999999999', '大于上限'],
] as const) {
  test(`预算填「${raw}」→ 回落 400,问题项写明「${reason}」`, () => {
    const r = parseChainEvidenceRateConfig({ EVM_CHAIN_EVIDENCE_REQUEST_BUDGET: raw });
    assert.equal(r.values.EVM_CHAIN_EVIDENCE_REQUEST_BUDGET, 400);
    assert.ok(Number.isFinite(r.values.EVM_CHAIN_EVIDENCE_REQUEST_BUDGET), '回落值必须是有限数,不许带 NaN 往下走');
    assert.equal(r.problems.length, 1);
    assert.equal(r.problems[0].key, 'EVM_CHAIN_EVIDENCE_REQUEST_BUDGET');
    assert.equal(r.problems[0].used, 400);
    assert.ok(r.problems[0].reason.startsWith(reason), r.problems[0].reason);
  });
}

test('间隔填错(非数字 / 0 / 负数 / 超上限)→ 回落各自默认,每项一条问题', () => {
  const r = parseChainEvidenceRateConfig({ ETHERSCAN_MIN_GAP_MS: 'fast', TRONSCAN_MIN_GAP_MS: '60001' });
  assert.equal(r.values.ETHERSCAN_MIN_GAP_MS, 400);
  assert.equal(r.values.TRONSCAN_MIN_GAP_MS, 1200);
  assert.deepEqual(r.problems.map((p) => [p.key, p.used]), [['ETHERSCAN_MIN_GAP_MS', 400], ['TRONSCAN_MIN_GAP_MS', 1200]]);
  for (const bad of ['0', '-1']) {
    const x = parseChainEvidenceRateConfig({ TRONSCAN_MIN_GAP_MS: bad });
    assert.equal(x.values.TRONSCAN_MIN_GAP_MS, 1200, bad);
    assert.equal(x.problems.length, 1, bad);
  }
});

test('上下限边界:恰在边界上收,越一格回落', () => {
  const at = parseChainEvidenceRateConfig({
    CHAIN_EVIDENCE_REQUEST_BUDGET: '1', CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET: '100000',
    ETHERSCAN_MIN_GAP_MS: '50', TRONSCAN_MIN_GAP_MS: '60000',
  });
  assert.deepEqual(at.problems, []);
  assert.equal(at.values.CHAIN_EVIDENCE_REQUEST_BUDGET, 1);
  assert.equal(at.values.CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET, 100000);
  assert.equal(at.values.ETHERSCAN_MIN_GAP_MS, 50);
  assert.equal(at.values.TRONSCAN_MIN_GAP_MS, 60000);

  const out = parseChainEvidenceRateConfig({
    CHAIN_EVIDENCE_REQUEST_BUDGET: '0', CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET: '100001',
    ETHERSCAN_MIN_GAP_MS: '49', TRONSCAN_MIN_GAP_MS: '60001',
  });
  assert.deepEqual(out.problems.map((p) => p.key).sort(), [
    'CHAIN_EVIDENCE_REQUEST_BUDGET', 'CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET', 'ETHERSCAN_MIN_GAP_MS', 'TRONSCAN_MIN_GAP_MS',
  ]);
  assert.equal(out.values.CHAIN_EVIDENCE_REQUEST_BUDGET, 400);
  assert.equal(out.values.CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET, 400);
  assert.equal(out.values.ETHERSCAN_MIN_GAP_MS, 400);
  assert.equal(out.values.TRONSCAN_MIN_GAP_MS, 1200);
});

test('每项的默认值落在自己的上下限之内(否则「回落默认」本身就是一个越界值)', () => {
  for (const key of CHAIN_EVIDENCE_RATE_KEYS) {
    const it = CHAIN_EVIDENCE_RATE_ITEMS[key];
    assert.ok(it.min <= it.fallback && it.fallback <= it.max, key);
  }
});

test('告警:有问题时标题固定、明细逐项写 key 与原因、不回显原值;没问题时同一个 key(供恢复通知)', () => {
  const secretish = 'sk_live_should_never_be_echoed_1234';
  const { problems } = parseChainEvidenceRateConfig({ EVM_CHAIN_EVIDENCE_REQUEST_BUDGET: 'abc', ETHERSCAN_MIN_GAP_MS: secretish });
  const a = rateConfigAlert(problems);
  assert.equal(a.key, RATE_CONFIG_ALERT_KEY);
  assert.equal(a.severity, 'warn');
  assert.match(a.detail, /EVM_CHAIN_EVIDENCE_REQUEST_BUDGET.*不是正整数.*默认 400/);
  assert.match(a.detail, /ETHERSCAN_MIN_GAP_MS.*不是正整数.*默认 400/);
  assert.ok(!a.detail.includes(secretish), '告警不许回显原值');
  assert.ok(!a.detail.includes('abc'));
  const ok = rateConfigAlert([]);
  assert.equal(ok.key, a.key);
  assert.equal(ok.title, a.title);
});

test('逐项字面读 process.env:六个键一一对上(读错键名 = 守卫看得见、配置却永远不生效)', () => {
  const saved = Object.fromEntries(CHAIN_EVIDENCE_RATE_KEYS.map((k) => [k, process.env[k]]));
  try {
    CHAIN_EVIDENCE_RATE_KEYS.forEach((k, i) => { process.env[k] = String(1000 + i); });
    const env = chainEvidenceRateEnv();
    assert.deepEqual(Object.keys(env).sort(), [...CHAIN_EVIDENCE_RATE_KEYS].sort());
    CHAIN_EVIDENCE_RATE_KEYS.forEach((k, i) => assert.equal(env[k], String(1000 + i), k));
    // 现读:改 env 后同一进程里立即生效(不是模块加载时读成常量)
    process.env.ETHERSCAN_MIN_GAP_MS = '77';
    assert.equal(chainEvidenceRateConfig().values.ETHERSCAN_MIN_GAP_MS, 77);
  } finally {
    for (const k of CHAIN_EVIDENCE_RATE_KEYS) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  }
});

test('读取只有这一处:取数层源码里不再有 `Number(process.env.*BUDGET` / 写死的第三方间隔常量', () => {
  const files = ['chainEvidence.ts', 'chainEvidenceEvm.ts', 'chainEvidenceEtherscan.ts', 'chainEvidenceEtherscanSpec.ts', 'tronScanRate.ts'];
  for (const f of files) {
    const src = readFileSync(new URL(`../src/lib/${f}`, import.meta.url), 'utf8');
    assert.ok(!/Number\(process\.env\.[A-Z_]*BUDGET/.test(src), `${f} 仍在自己读预算`);
    assert.ok(!/(ETHERSCAN|TRONSCAN)_MIN_GAP_MS\s*=\s*\d/.test(src), `${f} 仍写死了第三方间隔`);
  }
});
