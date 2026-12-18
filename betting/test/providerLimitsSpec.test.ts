import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  effectiveProviderLimits, TENANT_OVERRIDE_KEYS, PLATFORM_LIMIT_KEYS, DEFAULT_PENDING_ROUND_HOURS,
} from '../src/lib/providerLimitsSpec';
import { PROVIDER_FIELDS } from '../src/lib/providerIntegrationSpec';
import { DEFAULT_UNANCHORED_MAX_PER_TX_CENTS, DEFAULT_UNANCHORED_MAX_PER_DAY_CENTS } from '../src/lib/unanchoredCreditSpec';
import { DEFAULT_NEGATIVE_BALANCE_THRESHOLD_CENTS } from '../src/lib/fundsHoldSpec';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

// 阈值取值单源(PRD 2026-09-05 §3.9,PO Q2=C:平台默认 + 租户覆盖)。
// 三个读方(无锚入账闸 / 资金保护态 / 提现入口)都调 `effectiveProviderLimits`。

// 勘误(2026-09-15,战役「三方游戏修复」T02,盘点 #6):本条原写「租户填了 → 以租户为准(可松可紧,PO 选 C 的含义)」,
// 断言租户把单日上限放宽到 $9999.99 也生效 —— 那正是盘点查出的缺陷(租户能自己把资金闸关掉),PO 定只许收紧。
// 改的是**被验的产品决定**,不是为了让守卫变绿;四档完整用例在 `test/providerLimitsTighten.test.ts`。
test('① 租户填了 → 与平台值取更严(严的照用,宽的不生效)', () => {
  const l = effectiveProviderLimits({
    platformConfig: { unanchoredMaxPerTx: '500', unanchoredMaxPerDay: '2000', negativeBalanceThreshold: '-100' },
    tenantOverride: { unanchoredMaxPerTxCents: 1_234n, unanchoredMaxPerDayCents: 999_999n, negativeBalanceThresholdCents: -50n },
  });
  assert.equal(l.unanchoredMaxPerTxCents, 1_234n, '租户比平台严 → 用租户的');
  assert.equal(l.unanchoredMaxPerDayCents, 200_000n, '租户比平台宽 → 仍按平台 $2000');
  assert.equal(l.negativeBalanceThresholdCents, -50n, '阈值 -$0.50 比 -$100 更早挂保护 = 更严 → 用租户的');
});

test('② 租户留空 → 回落平台默认(USD 折分,不走浮点)', () => {
  const l = effectiveProviderLimits({
    platformConfig: { unanchoredMaxPerTx: '500', unanchoredMaxPerDay: '2000', negativeBalanceThreshold: '-100' },
    tenantOverride: {},
  });
  assert.equal(l.unanchoredMaxPerTxCents, 50_000n, '$500 = 50000 分');
  assert.equal(l.unanchoredMaxPerDayCents, 200_000n);
  assert.equal(l.negativeBalanceThresholdCents, -10_000n);
});

test('③ 租户填 0 被拒 → 回落平台值(要「不限」只能在平台级配)', () => {
  const l = effectiveProviderLimits({
    platformConfig: { unanchoredMaxPerTx: '500', unanchoredMaxPerDay: '2000' },
    tenantOverride: { unanchoredMaxPerTxCents: 0, unanchoredMaxPerDayCents: 0 },
  });
  assert.equal(l.unanchoredMaxPerTxCents, 50_000n, '租户不许自己把闸关掉');
  assert.equal(l.unanchoredMaxPerDayCents, 200_000n);
});

test('平台填 0 = 不限,这是合法的', () => {
  const l = effectiveProviderLimits({ platformConfig: { unanchoredMaxPerTx: '0' }, tenantOverride: {} });
  assert.equal(l.unanchoredMaxPerTxCents, 0n);
});

test('两侧都没配 → 代码默认(闸是守着的,不是敞开的)', () => {
  const l = effectiveProviderLimits({ platformConfig: undefined, tenantOverride: null });
  assert.equal(l.unanchoredMaxPerTxCents, DEFAULT_UNANCHORED_MAX_PER_TX_CENTS);
  assert.equal(l.unanchoredMaxPerDayCents, DEFAULT_UNANCHORED_MAX_PER_DAY_CENTS);
  assert.equal(l.negativeBalanceThresholdCents, DEFAULT_NEGATIVE_BALANCE_THRESHOLD_CENTS);
  assert.equal(l.pendingRoundHours, DEFAULT_PENDING_ROUND_HOURS);
});

test('负余额阈值填成正数(把 -100 敲成 100)→ 不按笔误执行,回落', () => {
  // 照它执行的话,**每个**余额低于 $100 的正常玩家都会被挂上资金保护态。
  const l = effectiveProviderLimits({
    platformConfig: { negativeBalanceThreshold: '100' },
    tenantOverride: { negativeBalanceThresholdCents: 5_000 },
  });
  assert.equal(l.negativeBalanceThresholdCents, DEFAULT_NEGATIVE_BALANCE_THRESHOLD_CENTS);
});

test('配置坏了(乱填的字符串)→ 回落默认,**不抛错**', () => {
  // 阈值坏了应该退回默认继续守着,而不是把下注链一起弄停。
  const l = effectiveProviderLimits({
    platformConfig: { unanchoredMaxPerTx: '不是数字', unanchoredMaxPerDay: '  ', pendingRoundHours: 'abc' },
    tenantOverride: { unanchoredMaxPerTxCents: '3.5' },
  });
  assert.equal(l.unanchoredMaxPerTxCents, DEFAULT_UNANCHORED_MAX_PER_TX_CENTS);
  assert.equal(l.unanchoredMaxPerDayCents, DEFAULT_UNANCHORED_MAX_PER_DAY_CENTS);
  assert.equal(l.pendingRoundHours, DEFAULT_PENDING_ROUND_HOURS);
});

test('悬单小时数是平台级 —— 租户写了也不生效', () => {
  const l = effectiveProviderLimits({
    platformConfig: { pendingRoundHours: '48' },
    tenantOverride: { pendingRoundHours: 1, pendingRoundHoursCents: 1 },
  });
  assert.equal(l.pendingRoundHours, 48, '平台配的要生效');
  assert.equal(TENANT_OVERRIDE_KEYS.includes('pendingRoundHours' as never), false, '它不在租户可覆盖清单里');
});

// ── 结构守卫:配置面与读方必须成对 ────────────────────────────────────────────

test('**租户覆盖的每个键都必须出现在 tenant PUT 的 zod 里**(少一个 = 静默丢弃)', () => {
  // 2026-08-06 实撞:`z.object()` 默认剥掉未声明的键、不报错不警告 ——
  // 运营改了、界面显示改了、值被静默丢弃,而两道防盗提币的闸一直是关的。
  // `test/loginAlert.test.ts` 对 withdrawal / loginAlert 钉了同一条;这里钉本单新加的这一族。
  const route = read('src/app/api/admin/tenant/route.ts');
  // 声明 2026-09-30(T39)搬进纯模块 `tenantLimitsZod`(每格带中文原因),路由按键引用 —— 两段都钉。
  const limitsZod = read('src/lib/tenantLimitsZod.ts');
  assert.ok(TENANT_OVERRIDE_KEYS.length >= 3, '没解析出租户覆盖键 —— 守卫在空转');
  // **逐个键各一条断言**,不用 some 合并:合并的话删掉其中一个键照样绿(纪律 ②⁷)。
  for (const k of TENANT_OVERRIDE_KEYS) {
    assert.match(limitsZod, new RegExp(`\\b${k}:\\s*provider(Cap|Threshold)Cents\\(`), `providerLimits.${k} 不在 PUT 的 zod 里 —— 运营改了会被静默丢弃`);
  }
  assert.match(limitsZod, /providerLimits: z/, 'providerLimits 整块不在 zod 里 —— 后台改了完全不生效');
  assert.match(route, /providerLimits: tenantLimitsZod\.providerLimits,/, '路由没引用 providerLimits 的声明 —— 后台改了完全不生效');
  // 勘误(2026-09-15 T02):本条原钉「route 里有 cfg.providerLimits = 」。写入搬进了纯层 `applyTenantProviderLimits`
  // (应用与判宽同一份函数),所以钉两段:路由真的在锁内调它 · 纯层真的写进 config。
  assert.match(route, /prepareTenantProviderLimits\(d\.providerLimits\)/, 'zod 收了但接口没应用 —— 假配置面的另一半');
  assert.match(route, /if \(applyProviderLimits\) applyProviderLimits\(cfg\);/, '应用函数没在 updateTenantConfig 的锁内调用');
  assert.match(read('src/lib/providerLimitsSpec.ts'), /cfg\.providerLimits = pl;/, '纯层没把覆盖写进 config');
});

test('**平台卡上的每个新字段都要有读方**(字段在、没人读 = 假配置面)', () => {
  const fields = PROVIDER_FIELDS.elitehubz.map((f) => f.key);
  const spec = read('src/lib/providerLimitsSpec.ts');
  for (const k of PLATFORM_LIMIT_KEYS) {
    assert.ok(fields.includes(k), `${k} 不在 PROVIDER_FIELDS.elitehubz 里 —— 运营点不到`);
    // 钉「取值层真的读了它」,而不是「文件里出现过这个字符串」:
    // 后者在删掉那一行之后照样绿(键清单常量里还留着同名字符串)。
    assert.match(spec, new RegExp(`[pt]\\.${k}\\b`), `${k} 有配置项但取值层没读 —— 假配置面`);
  }
});

test('平台默认值只有一份 —— 界面上那句「留空 = 平台默认 N」由常量插值,不许手抄', () => {
  const src = read('src/lib/providerIntegrationSpec.ts');
  assert.match(src, /\$\{DEFAULT_UNANCHORED_MAX_PER_TX_CENTS \/ 100n\}/, '手抄的数字必然与常量漂开');
  assert.match(src, /\$\{DEFAULT_UNANCHORED_MAX_PER_DAY_CENTS \/ 100n\}/);
  assert.match(src, /\$\{DEFAULT_NEGATIVE_BALANCE_THRESHOLD_CENTS \/ 100n\}/);
  assert.match(src, /\$\{DEFAULT_PENDING_ROUND_HOURS\}/);
});

test('本层无 IO、无 server-only', () => {
  const src = read('src/lib/providerLimitsSpec.ts');
  const imports = [...src.matchAll(/^\s*import\s.*$/gm)].map((m) => m[0]).join('\n');
  assert.ok(src.length > 1000, '源文件没读到 —— 守卫在空转');
  assert.doesNotMatch(imports, /['"]server-only['"]|prisma/, '取值层带了 IO,单测会整个文件中止');
});
