import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RECON_RULE_REGISTRY, reconRuleOf, candidateWindowMs, isRegisteredReconDimension,
  allReconRules, isSelfHealableInKindRegistry,
} from '../src/lib/reconRuleRegistry';
import { KIND_REGISTRY } from '../src/lib/reconExceptionSpec';

// 对账规则登记表(T6ab 第②段)的单测。守卫本身,不是行为测试——行为（候选窗真的被
// reconStatementSpec/reconStatementImport 读到）在服务层 E2E `scripts/e2e-recon-evidence.ts`
// 用证伪④钉住(把候选窗改回写死不读登记表,现有 E2E 行为要红)。

test('前置断言:登记表至少登记了 D08,不是空表', () => {
  assert.ok(Object.keys(RECON_RULE_REGISTRY).length >= 1);
  assert.ok(isRegisteredReconDimension('D08'));
});

test('D08 的字段与任务卡/reconStatementSpec 的实际匹配逻辑一致', () => {
  const d08 = reconRuleOf('D08');
  assert.deepEqual(d08.matchKeyPriority, ['orderId', 'payerRef']);
  assert.deepEqual(d08.compareFields, ['amount', 'currency']);
  assert.equal(d08.toleranceMinor, 0n);
  assert.deepEqual([...d08.allowedShapes].sort(), ['MANY_TO_ONE', 'ONE_TO_ONE']);
  assert.equal(d08.candidateWindowMs, 30 * 60 * 1000);
});

test('candidateWindowMs("D08") 与 reconRuleOf 读到的是同一个数字', () => {
  assert.equal(candidateWindowMs('D08'), reconRuleOf('D08').candidateWindowMs);
});

test('未登记的维度:reconRuleOf / candidateWindowMs 都显式抛错,不静默返回 undefined', () => {
  assert.throws(() => reconRuleOf('D99'), /没有维度/);
  assert.throws(() => candidateWindowMs('D99'), /没有维度/);
  assert.equal(isRegisteredReconDimension('D99'), false);
});

// ── 核心守卫:登记表里每条规则的可自愈细类,必须在 KIND_REGISTRY 里 selfHealable:true ──
// 反过来不要求——差错台里可自愈的细类,不代表每个适用维度都需要在规则登记表里出现
// (规则登记表本卡只登记了 D08 一条,其余维度的规则留给各自的适配器任务登记)。
test('**每条规则的 selfHealableKinds 都必须在 KIND_REGISTRY 里被登记为 selfHealable:true**', () => {
  const rules = allReconRules();
  assert.ok(rules.length >= 1, '前置断言:扫到的规则条数不该是 0(扫不到东西的绿没有意义)');
  for (const rule of rules) {
    for (const kind of rule.selfHealableKinds) {
      assert.ok(
        isSelfHealableInKindRegistry(kind),
        `${rule.dimension} 登记 ${kind} 为可自愈,但 KIND_REGISTRY 里它不是 selfHealable:true(或未登记)`,
      );
    }
  }
});

test('正控:D08 登记的 awaiting_credit 确实是 KIND_REGISTRY 里 selfHealable:true', () => {
  assert.equal(KIND_REGISTRY.awaiting_credit.selfHealable, true);
  assert.equal(isSelfHealableInKindRegistry('awaiting_credit'), true);
});

test('正控:守卫分得出「不可自愈」——D08 的 suspense/double_claim/amount_diff 都不在 selfHealableKinds 里,且它们本身在 KIND_REGISTRY 里确实是 false', () => {
  const d08 = reconRuleOf('D08');
  for (const kind of ['suspense', 'double_claim', 'amount_diff'] as const) {
    assert.ok(!d08.selfHealableKinds.includes(kind), `${kind} 不该出现在 D08 的 selfHealableKinds 里`);
    assert.equal(KIND_REGISTRY[kind].selfHealable, false, `KIND_REGISTRY.${kind} 应为 false`);
  }
});

test('正控:守卫真的会抓到「登记了一个 KIND_REGISTRY 里不是 selfHealable 的细类」', () => {
  // 不改生产登记表,单独构造一份假登记表跑同一条判据,证明判据本身会红。
  const fakeRule = { dimension: 'FAKE', selfHealableKinds: ['amount_diff'] as const };
  assert.ok(
    !isSelfHealableInKindRegistry(fakeRule.selfHealableKinds[0]),
    '正控失败:amount_diff 在 KIND_REGISTRY 里不是 selfHealable,守卫应该判它不通过',
  );
});
