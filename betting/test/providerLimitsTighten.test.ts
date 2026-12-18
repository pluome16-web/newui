import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  effectiveProviderLimits, platformProviderLimits, tenantOverrideRejection, applyTenantProviderLimits, tenantOverrideView,
  acceptPlatformCap, acceptPlatformThreshold, parsePositiveHours,
  TENANT_LIMIT_PROVIDERS, TENANT_OVERRIDE_KEYS, PLATFORM_LIMIT_KEYS,
} from '../src/lib/providerLimitsSpec';
import { providerFieldError, PROVIDER_NUMERIC_FIELD_CHECKS } from '../src/lib/providerConfigFieldSpec';
import { revShareBpOf } from '../src/lib/providerSettlementSpec';
import { PROVIDER_FIELDS } from '../src/lib/providerIntegrationSpec';
import { DEFAULT_UNANCHORED_MAX_PER_TX_CENTS } from '../src/lib/unanchoredCreditSpec';
import { DEFAULT_NEGATIVE_BALANCE_THRESHOLD_CENTS } from '../src/lib/fundsHoldSpec';
import { regionFrom } from './sliceAt';

// 战役「三方游戏修复」T02 · 盘点 #6(租户资金阈值只许收紧)+ #19(接入面数值字段保存时校验)。
// 盘点原件 `docs/inventory/audit-2026-09-15-三方游戏.md` §2、§3.5。

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
/** 挖掉注释行,守卫只判代码(纪律 ②′:注释也算命中会让断言恒真)。 */
const code = (src: string) => src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

const PLAT = { unanchoredMaxPerTx: '500', unanchoredMaxPerDay: '2000', negativeBalanceThreshold: '-100' };
const eff = (platformConfig: Record<string, unknown> | null, tenantOverride: unknown) =>
  effectiveProviderLimits({ platformConfig, tenantOverride });

// ── ① 取值:三个值 × 四档(租户比平台严 / 宽 / 平台不限 / 认不出)──────────────────

test('① 单笔上限 · 租户比平台严 → 用租户的($500 平台 / $300 租户 → $300)', () => {
  assert.equal(eff(PLAT, { unanchoredMaxPerTxCents: 30_000 }).unanchoredMaxPerTxCents, 30_000n);
});
test('① 单笔上限 · 租户比平台宽 → 仍按平台($800 租户 → $500)', () => {
  assert.equal(eff(PLAT, { unanchoredMaxPerTxCents: 80_000 }).unanchoredMaxPerTxCents, 50_000n,
    '租户把上限放宽到 $800 也生效了 —— 取值又退回「租户有值就用」,租户可以自己把闸关掉');
});
test('① 单笔上限 · 平台不限(0)→ 租户值照用($300)', () => {
  assert.equal(eff({ ...PLAT, unanchoredMaxPerTx: '0' }, { unanchoredMaxPerTxCents: 30_000 }).unanchoredMaxPerTxCents, 30_000n,
    '平台不限时租户加一个上限就是收紧,不许被当成「比 0 大 = 更宽」拒掉');
});
test('① 单笔上限 · 租户值认不出 / 填 0 → 回落平台值', () => {
  assert.equal(eff(PLAT, { unanchoredMaxPerTxCents: 'abc' }).unanchoredMaxPerTxCents, 50_000n);
  assert.equal(eff(PLAT, { unanchoredMaxPerTxCents: 0 }).unanchoredMaxPerTxCents, 50_000n);
});

test('① 单日上限 · 严 / 宽 / 平台不限 / 认不出 四档', () => {
  assert.equal(eff(PLAT, { unanchoredMaxPerDayCents: 150_000 }).unanchoredMaxPerDayCents, 150_000n, '严 → 租户');
  assert.equal(eff(PLAT, { unanchoredMaxPerDayCents: 900_000 }).unanchoredMaxPerDayCents, 200_000n, '宽 → 平台');
  assert.equal(eff({ ...PLAT, unanchoredMaxPerDay: '0' }, { unanchoredMaxPerDayCents: 900_000 }).unanchoredMaxPerDayCents, 900_000n, '平台不限 → 租户');
  assert.equal(eff(PLAT, { unanchoredMaxPerDayCents: '3.5' }).unanchoredMaxPerDayCents, 200_000n, '认不出 → 平台');
});

test('① 负余额阈值 · 平台 −$100:租户 −$50 → −$50;租户 −$200 → −$100', () => {
  assert.equal(eff(PLAT, { negativeBalanceThresholdCents: -5_000 }).negativeBalanceThresholdCents, -5_000n, '更接近 0 = 更早挂保护 = 更严');
  assert.equal(eff(PLAT, { negativeBalanceThresholdCents: -20_000 }).negativeBalanceThresholdCents, -10_000n,
    '租户把阈值放宽到 −$200 也生效了 —— 欠 $150 的玩家不再进保护态');
});
test('① 负余额阈值 · 平台没配(代码默认 −$100)时同样取更严;认不出 / 正数 → 回落', () => {
  assert.equal(eff(null, { negativeBalanceThresholdCents: -5_000 }).negativeBalanceThresholdCents, -5_000n);
  assert.equal(eff(null, { negativeBalanceThresholdCents: -1_000_000_000_000 }).negativeBalanceThresholdCents, DEFAULT_NEGATIVE_BALANCE_THRESHOLD_CENTS,
    '−1e12 = 把保护档实际关掉,必须回落平台');
  assert.equal(eff(PLAT, { negativeBalanceThresholdCents: 5_000 }).negativeBalanceThresholdCents, -10_000n, '正数是笔误');
  assert.equal(eff(PLAT, { negativeBalanceThresholdCents: 'x' }).negativeBalanceThresholdCents, -10_000n);
});

test('① 平台有效值 = 平台卡 ?? 代码默认(租户比较的对象是它,不是平台卡原文)', () => {
  assert.equal(platformProviderLimits(null).unanchoredMaxPerTxCents, DEFAULT_UNANCHORED_MAX_PER_TX_CENTS);
  assert.equal(eff(null, { unanchoredMaxPerTxCents: 1_000_000_000_000 }).unanchoredMaxPerTxCents, DEFAULT_UNANCHORED_MAX_PER_TX_CENTS,
    '平台卡没配时,租户填 1e12 分也不能越过代码默认');
});

// ── ② 保存拒宽:文案带平台值 ────────────────────────────────────────────────

test('② 拒宽文案:说清平台值是多少(三个键各一条)', () => {
  const p = platformProviderLimits(PLAT);
  const tx = tenantOverrideRejection('unanchoredMaxPerTxCents', p, 80_000n);
  assert.ok(tx, '比平台宽没被拒');
  assert.match(tx!, /\$500\.00/, '文案里没有平台值,运营不知道能填多少');
  assert.match(tenantOverrideRejection('unanchoredMaxPerDayCents', p, 900_000n) ?? '', /\$2,000\.00/);
  assert.match(tenantOverrideRejection('negativeBalanceThresholdCents', p, -20_000n) ?? '', /-\$100\.00/);
  assert.doesNotMatch(tx!, /\*\*|`/, '拒绝文案进 antd message,不许写 markdown');
});
test('② 不宽不拒:比平台严、等于平台、平台不限', () => {
  const p = platformProviderLimits(PLAT);
  assert.equal(tenantOverrideRejection('unanchoredMaxPerTxCents', p, 30_000n), null);
  assert.equal(tenantOverrideRejection('unanchoredMaxPerTxCents', p, 50_000n), null);
  assert.equal(tenantOverrideRejection('negativeBalanceThresholdCents', p, -5_000n), null);
  assert.equal(tenantOverrideRejection('unanchoredMaxPerTxCents', platformProviderLimits({ unanchoredMaxPerTx: '0' }), 9_999_999n), null);
});

test('② 应用函数:有一条宽 → 整笔不改 config;严的写进去;null 删键;不在册的供应商拒', () => {
  const plat = platformProviderLimits(PLAT);
  const of = (p: string) => (p === 'elitehubz' ? plat : undefined);
  const cfg: Record<string, unknown> = { providerLimits: { elitehubz: { unanchoredMaxPerTxCents: 30_000 } } };
  const before = structuredClone(cfg);
  const err = applyTenantProviderLimits(cfg, { elitehubz: { unanchoredMaxPerDayCents: 100_000, unanchoredMaxPerTxCents: 90_000 } }, of);
  assert.match(err ?? '', /单笔上限/);
  assert.deepEqual(cfg, before, '拒了还改了 config —— 锁内调用时事务回滚能救,但函数本身不许半写');

  assert.equal(applyTenantProviderLimits(cfg, { elitehubz: { unanchoredMaxPerDayCents: 100_000 } }, of), null);
  assert.deepEqual(cfg.providerLimits, { elitehubz: { unanchoredMaxPerTxCents: 30_000, unanchoredMaxPerDayCents: 100_000 } });

  assert.equal(applyTenantProviderLimits(cfg, { elitehubz: { unanchoredMaxPerTxCents: null, unanchoredMaxPerDayCents: null } }, of), null);
  assert.equal(cfg.providerLimits, undefined, '全删空要连 providerLimits 一起移除(「没覆盖」与「覆盖成默认值」可区分)');

  assert.match(applyTenantProviderLimits({}, { cryptogame: { unanchoredMaxPerTxCents: 1 } }, of) ?? '', /cryptogame/,
    '没有读方的供应商也收了 —— 存进去就是假配置面');
});
test('② 与库里已存值相同的宽值不再判宽(平台后来改严时,别让整页保存都被拒)', () => {
  const tightened = platformProviderLimits({ ...PLAT, unanchoredMaxPerTx: '200' });
  const cfg: Record<string, unknown> = { providerLimits: { elitehubz: { unanchoredMaxPerTxCents: 30_000 } } };
  assert.equal(applyTenantProviderLimits(cfg, { elitehubz: { unanchoredMaxPerTxCents: 30_000 } }, () => tightened), null);
  assert.match(applyTenantProviderLimits(cfg, { elitehubz: { unanchoredMaxPerTxCents: 30_001 } }, () => tightened) ?? '', /\$200\.00/,
    '新填的宽值必须拒');
});

test('② 页面视图:已存值比平台宽 → 标「未生效」,并给出实际执行值', () => {
  const [tx, day, th] = tenantOverrideView({
    platformConfig: { ...PLAT, unanchoredMaxPerTx: '200' },
    tenantOverride: { unanchoredMaxPerTxCents: 30_000, unanchoredMaxPerDayCents: 100_000 },
  });
  assert.equal(tx.storedIgnored, true);
  assert.equal(tx.effectiveCents, '20000');
  assert.equal(tx.platformCents, '20000');
  assert.equal(day.storedIgnored, false, '比平台严的已存值是生效的');
  assert.equal(day.effectiveCents, '100000');
  assert.equal(th.storedCents, null);
  assert.equal(th.storedIgnored, false, '没存值不许标未生效');
});

// ── ③ 接线:接口 / 页面 / 读方 ─────────────────────────────────────────────────

test('③ 接口在锁内应用并拒宽(不在锁外判、不手写合并)', () => {
  const route = code(read('src/app/api/admin/tenant/route.ts'));
  assert.match(route, /await prepareTenantProviderLimits\(d\.providerLimits\)/, '接口没按平台值判宽');
  const lockBody = regionFrom(route, 'await updateTenantConfig(tenant.id, async (cfg) => {', 'applyTenantConfigEffects(', 'T02 租户锁内回调');
  assert.match(lockBody, /applyProviderLimits\(cfg\)/, '判宽不在锁内 —— 已存值读的不是锁内那一份');
  assert.doesNotMatch(route, /for \(const k of PROVIDER_LIMIT_KEYS\)/, '接口里又手写了一份合并,绕过了拒宽');
  const lib = code(read('src/lib/providerLimits.ts'));
  assert.match(lib, /throw new ProviderLimitRejectError\(err\)/, '拒绝没抛 —— 事务不回滚,宽值照样落库');
  assert.match(lib, /class ProviderLimitRejectError extends DomainError/, '拒绝不是 DomainError → 500 + 一句「服务器错误」');
});

test('③ 资金限额页渲染「三方游戏资金闸」,且真的提交 providerLimits(配置入口与执行代码同批)', () => {
  const page = code(read('src/app/admin/limits/page.tsx'));
  assert.match(page, /await tenantProviderLimitsView\(config\)/, '页面没取平台值');
  assert.match(page, /providerGates=\{providerGates\}/, '取了没传给表单');
  const form = code(read('src/app/admin/limits/LimitsForm.tsx'));
  assert.match(form, /三方游戏资金闸/);
  assert.match(form, /name=\{\['providerLimits', g\.provider, f\.key\]\}/, '输入框没绑到 providerLimits');
  assert.match(form, /providerLimits: Object\.fromEntries\(providerGates\.map/, '保存体里没有 providerLimits —— 页面能改、接口收不到');
  assert.match(form, /f\.storedIgnored &&/, '已存值比平台宽时页面没说「未生效」');
  assert.doesNotMatch(form, /addonAfter|addonBefore/, 'addon 已弃用,资金限额页不在登记表里');
});

for (const p of TENANT_LIMIT_PROVIDERS) {
  test(`③ 在册供应商 ${p.key}:平台卡上有这三格,钱包真的在读(没有读方就不许列)`, () => {
    const fields = (PROVIDER_FIELDS[p.key] ?? []).map((f) => f.key);
    for (const k of ['unanchoredMaxPerTx', 'unanchoredMaxPerDay', 'negativeBalanceThreshold']) {
      assert.ok(fields.includes(k), `${p.key} 的平台卡上没有 ${k} —— 租户页面会显示一个平台根本没配的值`);
    }
    const wallet = code(read(`src/integrations/${p.key}/wallet.ts`));
    assert.match(wallet, /providerLimitsFor\(tenant, ELITEHUBZ_PROVIDER\)/, `${p.key} 钱包不再读阈值 —— 页面成了假配置面`);
    assert.match(wallet, /negativeBalanceThresholdFor\(tenant\)/);
  });
}
test('③ 在册表没塌(前置断言)且与租户可覆盖键对得上', () => {
  assert.ok(TENANT_LIMIT_PROVIDERS.length >= 1);
  assert.equal(TENANT_OVERRIDE_KEYS.length, 3);
});

// ── ④ 接入面保存校验(#19):解析与取值层同一份 ───────────────────────────────

test('④ 保存校验:15% / abc / -3 / 正数阈值 → 拒并点名字段', () => {
  assert.match(providerFieldError('revShareBp', '15%') ?? '', /分成率/);
  assert.match(providerFieldError('negativeBalanceThreshold', 'abc') ?? '', /负余额保护阈值/);
  assert.match(providerFieldError('pendingRoundHours', '-3') ?? '', /悬单判定小时数/);
  assert.match(providerFieldError('unanchoredMaxPerTx', '$500') ?? '', /单笔上限/);
  assert.match(providerFieldError('negativeBalanceThreshold', '100') ?? '', /不能填正数/);
});
test('④ 保存校验:合法值 / 留空 / 不登记的键 → 放行', () => {
  for (const [k, v] of [['revShareBp', '1500'], ['revShareBp', '0'], ['negativeBalanceThreshold', '-100'], ['negativeBalanceThreshold', '0'],
    ['pendingRoundHours', '24'], ['unanchoredMaxPerTx', '500.00'], ['unanchoredMaxPerDay', '0'], ['revShareBp', ''], ['apiUrl', 'whatever']] as const) {
    assert.equal(providerFieldError(k, v), null, `${k}=${v} 应放行`);
  }
});

test('④ 解析单源(行为):保存放行 ⇔ 读方采纳,逐键喂同一批写法', () => {
  const samples = ['500', '500.00', '0', '-100', '-0.5', '15%', 'abc', '1e3', '12.345', ' 24 ', '-3', '3.5', '10000', '10001', '+5', '0x10'];
  const readerAccepts: Record<string, (raw: string) => boolean> = {
    unanchoredMaxPerTx: (r) => acceptPlatformCap(r) !== null,
    unanchoredMaxPerDay: (r) => acceptPlatformCap(r) !== null,
    negativeBalanceThreshold: (r) => acceptPlatformThreshold(r) !== null,
    pendingRoundHours: (r) => parsePositiveHours(r) !== null,
    revShareBp: (r) => revShareBpOf(r) !== null,
  };
  for (const [key, accepts] of Object.entries(readerAccepts)) {
    for (const raw of samples) {
      assert.equal(providerFieldError(key, raw) === null, accepts(raw.trim()),
        `${key}「${raw}」:保存校验与读方口径分叉 —— 存得进、读不懂(或反过来)`);
    }
  }
});
for (const k of PLATFORM_LIMIT_KEYS) {
  test(`④ 平台阈值键 ${k} 在保存校验登记表里(漏一个 = 那一格写错照样静默回落)`, () => {
    assert.ok(PROVIDER_NUMERIC_FIELD_CHECKS[k], `${k} 没有保存校验`);
  });
}
test('④ 解析单源(源码):校验模块不许自己写解析', () => {
  const src = code(read('src/lib/providerConfigFieldSpec.ts'));
  assert.ok(src.length > 500, '没读到源文件 —— 守卫在空转');
  assert.doesNotMatch(src, /\.test\(|new RegExp|\.match\(|Number\(|parseFloat|parseInt|toMinorUnits/,
    '保存校验自己写了解析 —— 与取值层同一格的口径会漂开');
  for (const fn of ['acceptPlatformCap(', 'acceptPlatformThreshold(', 'parsePositiveHours(', 'revShareBpOf(']) {
    assert.ok(src.includes(fn), `保存校验没调读方的 ${fn}`);
  }
});
test('④ 接线:saveProviderConfig 在写库之前逐字段调保存校验', () => {
  const body = regionFrom(code(read('src/lib/providerConsole.ts')), 'export async function saveProviderConfig(', 'return providerIntegrationView(provider);', 'T02 保存校验');
  const iCheck = body.indexOf('providerFieldError(k, v)');
  const iWrite = body.indexOf('updateProviderIntegration(');
  assert.ok(iCheck > 0, '保存时没调校验');
  assert.ok(iWrite > 0, '没找到写入 —— 守卫失去目标');
  assert.ok(iCheck < iWrite, '先写库后校验 —— 非法值已经落库了');
  assert.match(body, /if \(err\) throw new DomainError\(err\);[\s\S]*providerFieldError/, '校验失败没抛 DomainError');
});
