import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { diffTenantConfig, auditActionFor, moneyGateOf } from '../src/lib/configAudit';
import { TENANT_OVERRIDE_KEYS } from '../src/lib/providerLimitsSpec';

// 战役「三方游戏修复」T02 · 裁决 D-262:租户改三方资金闸,审计动作名必须是资金闸那一档。
// 规则出处:`src/lib/configAudit.ts` 资金闸判据注释(「这条改动会直接改变某个动作被放行还是被拒绝、
// 或改变钱的数额」)与 `auditActionFor`(「动了资金闸就换一个名字」);接口接线在
// `src/app/api/admin/tenant/route.ts` 的 `action: auditActionFor(changes)`。
// 实机撞到的形态:资金限额页把单笔上限 $800 → $300,审计记成 `tenant.update`、`gate: false`。

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

for (const key of TENANT_OVERRIDE_KEYS) {
  test(`① 改 providerLimits.elitehubz.${key} → 动作名是 tenant.limits.update(资金闸)`, () => {
    const before = {};
    const after = { providerLimits: { elitehubz: { [key]: key === 'negativeBalanceThresholdCents' ? -5_000 : 30_000 } } };
    const changes = diffTenantConfig(before, after);
    assert.equal(changes.length, 1);
    assert.equal(changes[0].gate, true, `${key} 没被当成资金闸 —— 审计里查「谁动过限额」查不到这一笔`);
    assert.equal(auditActionFor(changes), 'tenant.limits.update');
    assert.match(changes[0].label, /elitehubz/, '中文名里没说是哪家供应商');
    assert.match(changes[0].to, /^-?\$/, '金额没按美元格式记');
  });
}

test('① 与实机同形:单笔上限 80000 → 30000 记成「$800.00 → $300.00」', () => {
  const changes = diffTenantConfig(
    { providerLimits: { elitehubz: { unanchoredMaxPerTxCents: 80_000 } } },
    { providerLimits: { elitehubz: { unanchoredMaxPerTxCents: 30_000 } } },
  );
  assert.equal(auditActionFor(changes), 'tenant.limits.update');
  assert.equal(changes[0].from, '$800.00');
  assert.equal(changes[0].to, '$300.00');
});

test('② 反方向:与资金闸无关的改动仍是普通 tenant.update', () => {
  assert.equal(auditActionFor(diffTenantConfig({ brandName: 'a' }, { brandName: 'b' })), 'tenant.update');
  // 形状像但不是那三个键的,不算
  assert.equal(moneyGateOf('providerLimits.elitehubz.somethingElse'), undefined);
  assert.equal(moneyGateOf('providerLimits.unanchoredMaxPerTxCents'), undefined, '少一层(没有供应商段)不算');
  assert.equal(auditActionFor(diffTenantConfig({}, { providerLimits: { elitehubz: { note: 'x' } } })), 'tenant.update');
});

test('③ 接线:租户配置接口按 auditActionFor 取动作名', () => {
  const route = read('src/app/api/admin/tenant/route.ts');
  assert.match(route, /action: auditActionFor\(changes\),/, '接口不再按资金闸换动作名');
  assert.match(read('src/lib/configAudit.ts'), /const gate = moneyGateOf\(path\);/, 'diff 没经资金闸统一判定入口');
});
