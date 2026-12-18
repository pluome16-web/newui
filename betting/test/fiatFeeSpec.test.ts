import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  contractFeeMinor, judgeContractFee, d05JudgedFeeMismatch, d21DedupeKey, d21RunDimension, d21ToleranceMinor,
} from '../src/lib/fiatFeeSpec';
import type { FiatChannelFact, TheirFactResult } from '../src/lib/fiatChannelAdapter';
import { reconRuleOf } from '../src/lib/reconRuleRegistry';
import { KIND_REGISTRY } from '../src/lib/reconExceptionSpec';
import {
  parseContractFees, ratePctToBps, fixedCnyToMinor, readContractFees, contractFeesCanonical, contractFeeDisplay, contractFeesText,
} from '../src/lib/sgpaySpec';
import { SGPAY_FIAT_ADAPTER } from '../src/lib/fiatAdapters/sgpay';

/**
 * D21 法币通道费率核对 · 纯层(T10d,战役「对账优化」D-538)。
 * 合同费 = 实付 × rateBps ÷ 10000(四舍五入到分)+ 每笔固定费;|实扣 − 合同价| > 1 分 → fee_diff。
 */

const T = (rateBps: bigint, fixedMinor: bigint) => ({ rateBps, fixedMinor });

// ── 合同费计算 ─────────────────────────────────────────────────────────────────

test('合同费:1.00% + 0.50 元,实付 100.00 → 1.50(测量工具那一组)', () => {
  assert.equal(contractFeeMinor(10_000n, T(100n, 50n)), 150n);
});

test('取整:四舍五入到分 —— 0.3333 → 0.33,1.005 → 1.01(半分进位),0.0049 → 0', () => {
  assert.equal(contractFeeMinor(3_333n, T(100n, 0n)), 33n, '33.33 × 1% = 0.3333 → 33 分');
  assert.equal(contractFeeMinor(10_050n, T(100n, 0n)), 101n, '100.50 × 1% = 1.005 → 101 分(不是截断的 100)');
  assert.equal(contractFeeMinor(10_049n, T(100n, 0n)), 100n, '100.49 × 1% = 1.0049 → 100 分');
  assert.equal(contractFeeMinor(49n, T(100n, 0n)), 0n, '0.49 × 1% = 0.0049 → 0 分');
  assert.equal(contractFeeMinor(50n, T(100n, 0n)), 1n, '0.50 × 1% = 0.005 → 1 分(半分进位)');
});

test('0 费率 + 0 固定费 → 0;只有固定费 → 就是固定费;只有费率 → 只算费率', () => {
  assert.equal(contractFeeMinor(123_456n, T(0n, 0n)), 0n);
  assert.equal(contractFeeMinor(123_456n, T(0n, 80n)), 80n);
  assert.equal(contractFeeMinor(123_456n, T(185n, 0n)), 2_284n, '1234.56 × 1.85% = 22.83936 → 22.84');
});

test('大额不溢出(BigInt 全程):10 亿元 × 100% + 固定费', () => {
  const paid = 100_000_000_000n; // 10 亿元 = 1e11 分
  assert.equal(contractFeeMinor(paid, T(10_000n, 1n)), paid + 1n);
  assert.equal(contractFeeMinor(9_007_199_254_740_993n, T(1n, 0n)), 900_719_925_474n, '超过 Number 安全整数的实付照样精确');
});

test('取整方式与容差都读规则登记表(D21 = 四舍五入 · 1 分 · 不自愈 · fee_diff 一般)', () => {
  const r = reconRuleOf('D21');
  assert.equal(r.rounding, 'half_up');
  assert.equal(r.toleranceMinor, 1n);
  assert.equal(d21ToleranceMinor(), 1n);
  assert.equal(r.dayCutSource, 'adapter');
  assert.deepEqual([...r.selfHealableKinds], []);
  assert.equal(KIND_REGISTRY.fee_diff.selfHealable, false);
  assert.equal(KIND_REGISTRY.fee_diff.severity, 'NORMAL');
  assert.deepEqual([...KIND_REGISTRY.fee_diff.dimensions], ['D21']);
  assert.equal(d21DedupeKey('abc'), 'D21:fee_diff:order:abc');
  assert.equal(d21RunDimension('ch'), 'D21:ch');
});

// ── 判定 ──────────────────────────────────────────────────────────────────────

function ours(p: Partial<FiatChannelFact> = {}): FiatChannelFact {
  return {
    channel: 'ch', providerNo: 'N1', status: 'succeeded', paidMinor: 10_000n, feeMinor: 150n, currency: 'CNY', dayCutTz: 480,
    subChannel: 'alipay', contractFee: T(100n, 50n), ...p,
  };
}
function theirs(p: Partial<FiatChannelFact> = {}): TheirFactResult {
  return { ok: true, fact: { channel: 'ch', providerNo: 'N1', status: 'succeeded', paidMinor: 10_000n, feeMinor: 150n, currency: 'CNY', dayCutTz: 480, ...p } };
}

test('容差 1 分:实扣 1.50 / 1.51 / 1.49 一致;1.52 / 1.48 fee_diff(差额 = 实扣 − 合同价)', () => {
  for (const fee of [150n, 151n, 149n]) {
    const v = judgeContractFee({ ours: ours(), theirs: theirs({ feeMinor: fee }), d05FeeMismatch: false });
    assert.equal(v.outcome, 'consistent', `实扣 ${fee} 应一致`);
  }
  const hi = judgeContractFee({ ours: ours(), theirs: theirs({ feeMinor: 152n }), d05FeeMismatch: false });
  assert.equal(hi.outcome, 'mismatch');
  assert.ok(hi.outcome === 'mismatch' && hi.kind === 'fee_diff' && hi.diffMinor === 2n && hi.contractMinor === 150n && hi.source === 'theirs');
  assert.ok(hi.outcome === 'mismatch' && /alipay/.test(hi.detail) && /多扣 2 分/.test(hi.detail), hi.outcome === 'mismatch' ? hi.detail : '');
  const lo = judgeContractFee({ ours: ours(), theirs: theirs({ feeMinor: 148n }), d05FeeMismatch: false });
  assert.ok(lo.outcome === 'mismatch' && lo.diffMinor === -2n && /少扣 2 分/.test(lo.detail));
});

test('实扣手续费取哪一方:优先对方查单;对方没有(或本轮没查到)用我方;两边都没有 → 核不了', () => {
  const a = judgeContractFee({ ours: ours({ feeMinor: 999n }), theirs: theirs({ feeMinor: 150n }), d05FeeMismatch: false });
  assert.ok(a.outcome === 'consistent' && a.source === 'theirs', '对方有就用对方的');
  const b = judgeContractFee({ ours: ours({ feeMinor: 150n }), theirs: theirs({ feeMinor: null }), d05FeeMismatch: false });
  assert.ok(b.outcome === 'consistent' && b.source === 'ours', '对方没给手续费 → 用我方记的');
  const c = judgeContractFee({ ours: ours({ feeMinor: 150n }), theirs: undefined, d05FeeMismatch: false });
  assert.ok(c.outcome === 'consistent' && c.source === 'ours', '本轮没查到对方 → 用我方记的');
  const d = judgeContractFee({ ours: ours({ feeMinor: 150n }), theirs: { ok: false, reason: '查单失败' }, d05FeeMismatch: false });
  assert.ok(d.outcome === 'consistent' && d.source === 'ours', '对方核不了 → 用我方记的');
  const e = judgeContractFee({ ours: ours({ feeMinor: null }), theirs: theirs({ feeMinor: null }), d05FeeMismatch: false });
  assert.equal(e.outcome, 'unresolvable');
  assert.ok(e.outcome === 'unresolvable' && /都没有手续费/.test(e.reason));
});

test('实付与实扣取同一方:对方实付 100.50、手续费 1.51 → 按 100.50 算合同价(1.51),不按我方 100.00', () => {
  const v = judgeContractFee({ ours: ours({ paidMinor: 10_000n }), theirs: theirs({ paidMinor: 10_050n, feeMinor: 151n }), d05FeeMismatch: false });
  assert.ok(v.outcome === 'consistent' && v.paidMinor === 10_050n && v.contractMinor === 151n, JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)));
});

test('无合同价快照 → 核不了(不读当前配置顶替);不是已入账的单 → 不参与', () => {
  const v = judgeContractFee({ ours: ours({ contractFee: null }), theirs: theirs(), d05FeeMismatch: false });
  assert.ok(v.outcome === 'unresolvable' && /无合同价快照/.test(v.reason));
  const v2 = judgeContractFee({ ours: ours({ contractFee: undefined }), theirs: theirs(), d05FeeMismatch: false });
  assert.equal(v2.outcome, 'unresolvable', '字段缺失与 null 同一档');
  for (const status of ['failed', 'pending', 'not_found'] as const) {
    assert.equal(judgeContractFee({ ours: ours({ status }), theirs: theirs(), d05FeeMismatch: false }).outcome, 'not_applicable');
  }
});

test('D05 本轮已判手续费不符 → D21 跳过;D05 判的是实付不符 → D21 照判', () => {
  assert.equal(d05JudgedFeeMismatch({ outcome: 'mismatch', kind: 'amount_diff', field: 'fee', detail: 'x' }), true);
  assert.equal(d05JudgedFeeMismatch({ outcome: 'mismatch', kind: 'amount_diff', field: 'paid', detail: 'x' }), false);
  assert.equal(d05JudgedFeeMismatch({ outcome: 'consistent' }), false);
  assert.equal(d05JudgedFeeMismatch(undefined), false);
  const skipped = judgeContractFee({ ours: ours(), theirs: theirs({ feeMinor: 999n }), d05FeeMismatch: true });
  assert.equal(skipped.outcome, 'skipped');
  const judged = judgeContractFee({ ours: ours(), theirs: theirs({ paidMinor: 10_050n, feeMinor: 999n }), d05FeeMismatch: false });
  assert.equal(judged.outcome, 'mismatch');
});

// ── 配置的换算与读侧(sgpaySpec)───────────────────────────────────────────────

test('费率 % → 万分点:1.85 → 185,0 → 0,100 → 10000;超过 100%、三位小数、负数、空串 → 不合法', () => {
  assert.equal(ratePctToBps('1.85'), 185);
  assert.equal(ratePctToBps('1.5'), 150);
  assert.equal(ratePctToBps('0'), 0);
  assert.equal(ratePctToBps('100'), 10_000);
  assert.equal(ratePctToBps('100.01'), null);
  assert.equal(ratePctToBps('1.855'), null);
  assert.equal(ratePctToBps('-1'), null);
  assert.equal(ratePctToBps(''), null);
  assert.equal(fixedCnyToMinor('0.50'), 50n);
  assert.equal(fixedCnyToMinor('0'), 0n);
  assert.equal(fixedCnyToMinor('0.505'), null);
  assert.equal(fixedCnyToMinor('-0.5'), null);
});

test('页面输入 → 落库:两格都空 = 不配;只填一格另一格按 0;逐项点名;同 code 两行不同价报错', () => {
  const ok = parseContractFees([
    { code: 'alipay', ratePct: '1.00', fixedCny: '0.50' },
    { code: 'wechat', ratePct: '', fixedCny: '' },
    { code: 'qr', ratePct: '0.6', fixedCny: '' },
    { code: 'card', ratePct: '', fixedCny: '2' },
  ]);
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.fees, {
    alipay: { rateBps: 100, fixedMinor: '50' }, qr: { rateBps: 60, fixedMinor: '0' }, card: { rateBps: 0, fixedMinor: '200' },
  });
  const bad = parseContractFees([
    { code: 'a', ratePct: '101', fixedCny: '' },
    { code: 'b', ratePct: '1', fixedCny: '-1' },
    { code: 'c', ratePct: '1', fixedCny: '' },
    { code: 'c', ratePct: '2', fixedCny: '' },
  ]);
  assert.equal(bad.errors.length, 3, bad.errors.join(' / '));
  assert.ok(bad.errors[0].includes('「a」') && bad.errors[1].includes('「b」') && bad.errors[2].includes('「c」'));
});

test('读侧:只留合法的格;规范串与键序无关;展示与人话', () => {
  const raw = { b: { rateBps: 60, fixedMinor: '0' }, a: { rateBps: 185, fixedMinor: '50' }, bad: { rateBps: -1, fixedMinor: '1' }, x: 'nope', __proto__: { rateBps: 1, fixedMinor: '1' } };
  const fees = readContractFees(raw);
  assert.deepEqual(Object.keys(fees).sort(), ['a', 'b']);
  assert.equal(contractFeesCanonical({ a: fees.a, b: fees.b }), contractFeesCanonical({ b: fees.b, a: fees.a }));
  assert.equal(contractFeesCanonical(undefined), contractFeesCanonical({}), '未配与空对象同一个有效值');
  assert.notEqual(contractFeesCanonical({ a: fees.a }), contractFeesCanonical({ a: { rateBps: 185, fixedMinor: '51' } }));
  assert.deepEqual(contractFeeDisplay(fees.a), { ratePct: '1.85', fixedCny: '0.50' });
  assert.equal(contractFeesText(raw), 'a 1.85% + 每笔 ¥0.50;b 0.60% + 每笔 ¥0.00');
  assert.equal(contractFeesText(undefined), '未配');
});

// ── 适配器:把订单元数据里的快照翻成通用字段 ───────────────────────────────────────

test('适配器:metadata.contractFee / gateway → contractFee / subChannel(BigInt);没有快照 → null', () => {
  const row = (metadata: unknown) => ({ id: 'o1', channel: SGPAY_FIAT_ADAPTER.channel, status: 'CREDITED', externalId: 'M:N1', requestedAmount: '100.00', requestedCurrency: 'CNY', metadata });
  const f = SGPAY_FIAT_ADAPTER.ourFact(row({ gateway: 'alipay', contractFee: { rateBps: 100, fixedMinor: '50' }, sgpayCredit: { receivedAmount: '100.00', fee: '1.50' } }));
  assert.equal(f.subChannel, 'alipay');
  assert.deepEqual(f.contractFee, { rateBps: 100n, fixedMinor: 50n });
  assert.equal(SGPAY_FIAT_ADAPTER.ourFact(row({ gateway: 'alipay' })).contractFee, null);
  assert.equal(SGPAY_FIAT_ADAPTER.ourFact(row({ gateway: 'alipay', contractFee: { rateBps: 'x', fixedMinor: '50' } })).contractFee, null, '形状不对 = 当没有快照');
});

// ── 合同费率只能经「放松管控」闸改 ──────────────────────────────────────────────
// fiatPay.ts 不许 import 那道闸(对账复核的 import 闭包不许到达记账执行层),所以「谁有权改合同费率」
// 由调用点决定:放行开关 `allowContractFeeChange: true` 只许出现在后台保存接口,且那里必须把 mutate 交给闸执行。

test('合同费率放行开关只有一个调用点,且那里经放松管控保存壳执行', async () => {
  const { readFileSync, readdirSync, statSync } = await import('node:fs');
  const { join } = await import('node:path');
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const n of readdirSync(dir)) {
      const p = join(dir, n);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (!/\.(ts|tsx)$/.test(n)) continue;
      if (/allowContractFeeChange:\s*true/.test(readFileSync(p, 'utf8'))) hits.push(p);
    }
  };
  walk('src');
  walk('scripts');
  assert.deepEqual(hits, ['src/app/api/admin/fiatpay/route.ts'], `放行开关出现在:${hits.join(', ')}`);
  const route = readFileSync('src/app/api/admin/fiatpay/route.ts', 'utf8');
  assert.match(route, /saveTenantConfigWithRelaxGate\(\{[^}]*mutate:\s*plan\.mutate/, '放行开关所在的接口必须把 mutate 交给放松管控保存壳');
  const fiatPay = readFileSync('src/lib/fiatPay.ts', 'utf8');
  assert.doesNotMatch(fiatPay, /from\s+['"]\.\/relaxGate['"]|import\(\s*['"]\.\/relaxGate/, 'fiatPay.ts 不许引入放松管控闸(对账 import 闭包会到达记账执行层)');
});
