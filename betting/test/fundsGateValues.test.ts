import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MAX_BET_CENTS, DEFAULT_MAX_PAYOUT_CENTS, DEFAULT_MAX_ADJUST_PER_TX_CENTS, DEFAULT_MANUAL_CREDIT_MAX_CENTS,
  DEFAULT_RECON_REVIEW_THRESHOLD_CENTS,
  gameLimitsFromConfig, adjustLimitsFromConfig, manualCreditMaxCentsFromConfig, minDepositUsdRawFromConfig,
  reconReviewThresholdCentsFromConfig,
} from '../src/lib/fundsGateValues';
import { manualCreditLimits, DEFAULT_MANUAL_CREDIT_MAX_CENTS as MANUAL_DEFAULT_REEXPORT } from '../src/lib/manualCredit';
import { DEFAULT_MAX_BET_CENTS as BET_REEXPORT, DEFAULT_MAX_PAYOUT_CENTS as PAYOUT_REEXPORT } from '../src/lib/gameLimits';
import { DEFAULT_MAX_ADJUST_PER_TX_CENTS as ADJUST_REEXPORT } from '../src/lib/adjustLimits';
import { WITHDRAWAL_DEFAULTS, parseWithdrawalConfig } from '../src/lib/withdrawalConfigSpec';
import { RISK_RULE_DEFAULTS, resolveRiskRules } from '../src/lib/riskRulesSpec';
import { parsePayoutMode } from '../src/lib/fundsMath';
import { tenantMinDepositUsdRaw } from '../src/lib/custody';
import { toMinorUnits, ACCOUNT_CURRENCY } from '../src/lib/money';
import type { Tenant } from '@prisma/client';

// 战役「风控与审计整改」T13a:几道资金闸的取值层搬进纯层(`fundsGateValues.ts` / `withdrawalConfigSpec.parseWithdrawalConfig` /
// `riskRulesSpec.resolveRiskRules`),原文件改成调它们 —— 「放松判定」按有效值比,要读与闸**同一段**取值。
//
// ── 这份文件钉什么 ─────────────────────────────────────────────────────────
// **搬运必须逐字节等价**(「闸的行为一字不变」)。下面每个 `old*` 是**改前那份实现的原文**(从 git 历史里原样搬来当对拍基准,
// 不是新写的),对同一张输入表跑改前与改后,结果必须逐项相同。守卫读的是**真实的取值函数**,不是 grep 源码(纪律 ②ˣ)。
// 输入表刻意包含各种「脏值」:null / 空串 / 负数 / 非有限数 / 数字串 / 布尔 / 对象 / 数组 —— 那些才是取值层各有各口径的地方。

const JUNK: unknown[] = [undefined, null, '', ' ', '5', 'abc', 0, -1, 5, 12.7, 1e12, NaN, Infinity, -Infinity, true, false, {}, [], [1]];

// ── 改前的原文(gameLimits.ts / adjustLimits.ts 的 `pick`)──
function oldPick(v: unknown, dflt: bigint): bigint {
  if (v === undefined || v === null) return dflt;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return dflt;
  return BigInt(Math.floor(n));
}

// ── 改前的原文(manualCredit.ts 的 `manualCreditLimits` 主体)──
function oldManualCreditCents(config: unknown): bigint {
  const tenant = { config } as Pick<Tenant, 'config'> | null;
  const dep = ((tenant?.config as Record<string, unknown> | null)?.deposit ?? {}) as { manualCreditMaxUsd?: unknown };
  const v = dep.manualCreditMaxUsd;
  if (typeof v === 'number' && Number.isFinite(v)) {
    if (v === 0) return 0n;
    if (v > 0) return toMinorUnits(String(v), ACCOUNT_CURRENCY);
  }
  return 100_000n;
}

// ── 改前的原文(withdrawals.ts 的 `num` 与 `withdrawalConfig` 主体)──
function oldNum(v: unknown, d: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d;
}
function oldWithdrawalConfig(config: unknown) {
  const cfg = (config as Record<string, unknown> | null) ?? {};
  const w = (cfg.withdrawal as Record<string, unknown> | undefined) ?? {};
  const D = WITHDRAWAL_DEFAULTS;
  return {
    autoApprove: typeof w.autoApprove === 'boolean' ? w.autoApprove : D.autoApprove,
    requirePaymentPassword: typeof w.requirePaymentPassword === 'boolean' ? w.requirePaymentPassword : D.requirePaymentPassword,
    minUsd: oldNum(w.minUsd, D.minUsd),
    maxUsd: oldNum(w.maxUsd, D.maxUsd),
    feePercent: oldNum(w.feePercent, D.feePercent),
    feeFixedUsd: oldNum(w.feeFixedUsd, D.feeFixedUsd),
    dailyMaxUsd: oldNum(w.dailyMaxUsd, D.dailyMaxUsd),
    dailyMaxCount: oldNum(w.dailyMaxCount, D.dailyMaxCount),
    payoutNetworks: Array.isArray(w.payoutNetworks) ? (w.payoutNetworks as unknown[]).filter((x): x is string => typeof x === 'string') : D.payoutNetworks,
    cryptoAutoApproveMaxUsd: oldNum(w.cryptoAutoApproveMaxUsd, D.cryptoAutoApproveMaxUsd),
    whitelistOnly: typeof w.whitelistOnly === 'boolean' ? w.whitelistOnly : D.whitelistOnly,
    addressCooldownHours: oldNum(w.addressCooldownHours, D.addressCooldownHours),
    resetCooldownHours: oldNum(w.resetCooldownHours, D.resetCooldownHours),
    payoutMode: parsePayoutMode(w.payoutMode),
  };
}

// ── 改前的原文(risk.ts 的 `asBool` / `asNum` 与 `riskRules` 主体)──
const asBool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
const asNum = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d);
function oldRiskRules(config: unknown) {
  const cfg = (config as Record<string, unknown> | null) ?? {};
  const r = (cfg.risk as Record<string, Record<string, unknown>> | undefined) ?? {};
  const legacyNum = (k: string, d: number) => (typeof cfg[k] === 'number' ? (cfg[k] as number) : d);
  const D = RISK_RULE_DEFAULTS;
  return {
    largeBet: {
      enabled: asBool(r.largeBet?.enabled, D.largeBet.enabled),
      thresholdUsd: asNum(r.largeBet?.thresholdUsd, legacyNum('riskLargeBetUnits', D.largeBet.thresholdUsd)),
    },
    betVelocity: {
      enabled: asBool(r.betVelocity?.enabled, D.betVelocity.enabled),
      perMin: asNum(r.betVelocity?.perMin, legacyNum('riskVelocityPerMin', D.betVelocity.perMin)),
    },
    largeWithdrawal: {
      enabled: asBool(r.largeWithdrawal?.enabled, D.largeWithdrawal.enabled),
      thresholdUsd: asNum(r.largeWithdrawal?.thresholdUsd, legacyNum('riskLargeWithdrawalUnits', D.largeWithdrawal.thresholdUsd)),
    },
    rapidWithdrawal: { enabled: asBool(r.rapidWithdrawal?.enabled, D.rapidWithdrawal.enabled) },
    multiAccount: {
      enabled: asBool(r.multiAccount?.enabled, D.multiAccount.enabled),
      minAccounts: Math.max(2, Math.round(asNum(r.multiAccount?.minAccounts, D.multiAccount.minAccounts))),
      windowDays: Math.max(1, Math.round(asNum(r.multiAccount?.windowDays, D.multiAccount.windowDays))),
      matchUa: asBool(r.multiAccount?.matchUa, D.multiAccount.matchUa),
    },
    largeDeposit: {
      enabled: asBool(r.largeDeposit?.enabled, D.largeDeposit.enabled),
      thresholdUsd: asNum(r.largeDeposit?.thresholdUsd, D.largeDeposit.thresholdUsd),
    },
    depositVelocity: {
      enabled: asBool(r.depositVelocity?.enabled, D.depositVelocity.enabled),
      perDay: Math.max(1, Math.round(asNum(r.depositVelocity?.perDay, D.depositVelocity.perDay))),
    },
    chargeback: {
      enabled: asBool(r.chargeback?.enabled, D.chargeback.enabled),
      maxCount: Math.max(1, Math.round(asNum(r.chargeback?.maxCount, D.chargeback.maxCount))),
    },
    passThrough: {
      enabled: asBool(r.passThrough?.enabled, D.passThrough.enabled),
      minWagerRatioPct: Math.min(100, Math.max(0, Math.round(asNum(r.passThrough?.minWagerRatioPct, D.passThrough.minWagerRatioPct)))),
      windowHours: Math.max(1, Math.round(asNum(r.passThrough?.windowHours, D.passThrough.windowHours))),
    },
    bigWin: {
      enabled: asBool(r.bigWin?.enabled, D.bigWin.enabled),
      thresholdUsd: asNum(r.bigWin?.thresholdUsd, D.bigWin.thresholdUsd),
    },
    scoring: {
      highThreshold: Math.min(100, Math.max(1, Math.round(asNum(r.scoring?.highThreshold, D.scoring.highThreshold)))),
      forceReviewHighRisk: asBool(r.scoring?.forceReviewHighRisk, D.scoring.forceReviewHighRisk),
    },
  };
}

test('① 默认值:搬进纯层后,原文件 re-export 的还是同一个数(既有引用点不用动)', () => {
  assert.equal(BET_REEXPORT, DEFAULT_MAX_BET_CENTS);
  assert.equal(PAYOUT_REEXPORT, DEFAULT_MAX_PAYOUT_CENTS);
  assert.equal(ADJUST_REEXPORT, DEFAULT_MAX_ADJUST_PER_TX_CENTS);
  assert.equal(MANUAL_DEFAULT_REEXPORT, DEFAULT_MANUAL_CREDIT_MAX_CENTS);
  // 数值本身也钉住 —— 后台表单的占位提示写着这几个数(LimitsForm 注释),改了要一起改。
  assert.equal(DEFAULT_MAX_BET_CENTS, 500_000n);
  assert.equal(DEFAULT_MAX_PAYOUT_CENTS, 10_000_000n);
  assert.equal(DEFAULT_MAX_ADJUST_PER_TX_CENTS, 100_000n);
  assert.equal(DEFAULT_MANUAL_CREDIT_MAX_CENTS, 100_000n);
});

test('② 敞口护栏 / 调额上限:对同一张脏值表,搬运前后取值逐项相同', () => {
  for (const v of JUNK) {
    const g = gameLimitsFromConfig({ gameLimits: { maxBetCents: v, maxPayoutCents: v } });
    assert.equal(g.maxBetCents, oldPick(v, DEFAULT_MAX_BET_CENTS), `gameLimits.maxBetCents=${String(v)} 取值变了`);
    assert.equal(g.maxPayoutCents, oldPick(v, DEFAULT_MAX_PAYOUT_CENTS), `gameLimits.maxPayoutCents=${String(v)} 取值变了`);
    const a = adjustLimitsFromConfig({ adjustLimits: { maxPerTxCents: v } });
    assert.equal(a.maxPerTxCents, oldPick(v, DEFAULT_MAX_ADJUST_PER_TX_CENTS), `adjustLimits.maxPerTxCents=${String(v)} 取值变了`);
  }
  // 整块缺失 / 不是对象 / config 本身是空:都回默认
  for (const cfg of [undefined, null, {}, { gameLimits: null }, { gameLimits: 'x' }, { gameLimits: 5 }, 5, 'x']) {
    const g = gameLimitsFromConfig(cfg);
    assert.equal(g.maxBetCents, DEFAULT_MAX_BET_CENTS, `config=${JSON.stringify(cfg)} 没回默认`);
    assert.equal(g.maxPayoutCents, DEFAULT_MAX_PAYOUT_CENTS);
    assert.equal(adjustLimitsFromConfig(cfg).maxPerTxCents, DEFAULT_MAX_ADJUST_PER_TX_CENTS);
  }
});

test('③ 历史特性原样保留:空串会被当成 0(= 不限),null 不会(回默认)', () => {
  // ⚠️ 这是搬运前就有的取值特性(`Number('')` 是 0),T13a **没改它** —— 改它就是动闸的行为。
  // 能走到这里的值只有直接改库写进去的(PUT 的 zod 只收 number)。钉在这里是让下一个动 `pickLimitCents` 的人看见:
  // 放松判定按这个取值层比,所以空串在判定里也是「取消上限」(见 controlWeakening.test.ts)。
  assert.equal(gameLimitsFromConfig({ gameLimits: { maxBetCents: '' } }).maxBetCents, 0n, '空串不再是 0 —— 闸的行为变了');
  assert.equal(gameLimitsFromConfig({ gameLimits: { maxBetCents: null } }).maxBetCents, DEFAULT_MAX_BET_CENTS, 'null 不再回默认');
});

test('④ 人工入账单笔上限:搬运前后取值逐项相同(含会抛的那几个),且原文件的取值函数就是它', () => {
  const cases: unknown[] = [...JUNK, 500, 0.5, 1000.25, 12.345, 1e21, '500', 999999.99];
  for (const v of cases) {
    const cfg = { deposit: { manualCreditMaxUsd: v } };
    let oldR: bigint | 'throw';
    let newR: bigint | 'throw';
    try { oldR = oldManualCreditCents(cfg); } catch { oldR = 'throw'; }
    try { newR = manualCreditMaxCentsFromConfig(cfg); } catch { newR = 'throw'; }
    assert.equal(newR, oldR, `manualCreditMaxUsd=${String(v)} 取值变了`);
    // 真正被闸调用的那个函数(manualCredit.ts,带 server-only)必须与纯层一致
    let viaGate: bigint | 'throw';
    try { viaGate = manualCreditLimits({ config: cfg } as Pick<Tenant, 'config'>).maxPerTxCents; } catch { viaGate = 'throw'; }
    assert.equal(viaGate, newR, `manualCredit.manualCreditLimits 与纯层不一致 (${String(v)})`);
  }
  assert.equal(manualCreditLimits(null).maxPerTxCents, DEFAULT_MANUAL_CREDIT_MAX_CENTS, 'tenant 为 null 没回默认');
});

test('⑤ 提现规则:搬运前后 14 个键逐项相同(每个脏值 × 每个键)', () => {
  const keys = ['autoApprove', 'requirePaymentPassword', 'minUsd', 'maxUsd', 'feePercent', 'feeFixedUsd', 'dailyMaxUsd',
    'dailyMaxCount', 'payoutNetworks', 'cryptoAutoApproveMaxUsd', 'whitelistOnly', 'addressCooldownHours', 'resetCooldownHours', 'payoutMode'];
  for (const k of keys) {
    for (const v of [...JUNK, 'MANUAL', 'AUTO', ['a', 1, 'b']]) {
      const cfg = { withdrawal: { [k]: v } };
      assert.deepEqual(parseWithdrawalConfig(cfg), oldWithdrawalConfig(cfg), `withdrawal.${k}=${JSON.stringify(v)} 取值变了`);
    }
  }
  for (const cfg of [undefined, null, {}, { withdrawal: null }, { withdrawal: 'x' }, { withdrawal: 5 }]) {
    assert.deepEqual(parseWithdrawalConfig(cfg), oldWithdrawalConfig(cfg), `config=${JSON.stringify(cfg)} 取值变了`);
  }
});

// 搬运之后才加进来的规则组:`oldRiskRules` 是**搬运前那份原文**(逐字冻结,只证明搬运没改任何一组的取值),
// 新加的组不在原文里 —— 它们的取值另有各自的单测(拆单:`test/splitWithdrawal.test.ts`)。
// 比对时把它们从新实现的结果里剔掉;剔掉的只有这一份名单,别的组一组都不许被剔。
const POST_MOVE_GROUPS = ['splitWithdrawal'] as const;
function withoutPostMoveGroups(rules: ReturnType<typeof resolveRiskRules>): Record<string, unknown> {
  const rest: Record<string, unknown> = { ...rules };
  for (const g of POST_MOVE_GROUPS) delete rest[g];
  return rest;
}

test('⑥ 风控规则:搬运前后逐叶子相同(含旧平铺键 / 夹取)', () => {
  const groups = (Object.entries(RISK_RULE_DEFAULTS) as [string, Record<string, unknown>][])
    .filter(([g]) => !(POST_MOVE_GROUPS as readonly string[]).includes(g));
  for (const [g, leaves] of groups) {
    for (const k of Object.keys(leaves)) {
      for (const v of [...JUNK, 0.4, 1.5, 2, 101, 100000]) {
        const cfg = { risk: { [g]: { [k]: v } } };
        assert.deepEqual(withoutPostMoveGroups(resolveRiskRules(cfg)), oldRiskRules(cfg), `risk.${g}.${k}=${JSON.stringify(v)} 取值变了`);
      }
    }
  }
  // 旧的三个平铺键(config 顶层):`risk` 下没配时回退到它们
  for (const legacy of ['riskLargeBetUnits', 'riskVelocityPerMin', 'riskLargeWithdrawalUnits']) {
    for (const v of [...JUNK, 7]) {
      const cfg = { [legacy]: v };
      assert.deepEqual(withoutPostMoveGroups(resolveRiskRules(cfg)), oldRiskRules(cfg), `旧键 ${legacy}=${JSON.stringify(v)} 取值变了`);
    }
  }
  for (const cfg of [undefined, null, {}, { risk: null }, { risk: 'x' }, { risk: { largeBet: null } }]) {
    assert.deepEqual(withoutPostMoveGroups(resolveRiskRules(cfg)), oldRiskRules(cfg), `config=${JSON.stringify(cfg)} 取值变了`);
  }
});

// 【已退役 2026-09-19 T13c · 守卫退休条款 ①】原 ⑦「最小充值金额:纯层的判据与
// `custody.tenantMinDepositUsdRaw` 对拍」—— 它断的是「两份同一句判据没有漂开」,
// 而 T13c 已把 `custody.tenantMinDepositUsdRaw` 改成直接调 `minDepositUsdRawFromConfig`,
// **两份变成了一份**,那句话不再存在。换成一条「确实只剩一份」的结构断言,
// 不是删掉了事 —— 删干净的话,下一个人把判据抄回去也不会有任何东西响。
test('⑦ 最小充值金额的「显式配过」判据只剩一份:`custody` 直接调纯层那一个(原来的对拍随之退休)', () => {
  const { readFileSync } = require('node:fs') as typeof import('node:fs');
  const { join } = require('node:path') as typeof import('node:path');
  const src = readFileSync(join(__dirname, '..', 'src', 'lib', 'custody.ts'), 'utf8');
  const i = src.indexOf('export function tenantMinDepositUsdRaw(');
  assert.ok(i > 0, '前置断言:`tenantMinDepositUsdRaw` 不在了 —— 锚点丢了');
  const body = src.slice(i, src.indexOf('\n}\n', i));
  assert.match(body, /return minDepositUsdRawFromConfig\(tenant\.config\)/, '`custody` 又自己判了一遍「显式配过」—— 闸与放松判定会漂开');
  assert.ok(!/typeof dep\?\.minUsd === 'number'/.test(body), '那句判据被抄回 custody.ts 了');
  // 行为仍然要对(退役的是「两份对拍」,不是「这个函数的口径」)
  assert.equal(tenantMinDepositUsdRaw({ config: { deposit: { minUsd: 2.5 } } } as unknown as Tenant), 2.5);
  assert.equal(tenantMinDepositUsdRaw({ config: { deposit: { minUsd: '5' } } } as unknown as Tenant), null);
  assert.equal(tenantMinDepositUsdRaw({ config: {} } as unknown as Tenant), null);
});

// ── ⑧ 差错复核门槛(T30,D-447)—— 新写的取值层,**没有「0 = 不限」这一档**:
// 未配 / 非数字 / ≤0 一律回落默认 $100,与人工入账上限(0 = 不限)刻意不同,逐点断言。
test('⑧ 差错复核门槛:未配 / 非数字 / 0 / 负数一律回落默认 $100,正数取该值', () => {
  assert.equal(DEFAULT_RECON_REVIEW_THRESHOLD_CENTS, 10_000n, '默认 $100 = 10000 分');
  assert.equal(reconReviewThresholdCentsFromConfig(undefined), 10_000n, 'config 整体缺失');
  assert.equal(reconReviewThresholdCentsFromConfig(null), 10_000n, 'config 为 null');
  assert.equal(reconReviewThresholdCentsFromConfig({}), 10_000n, '没有 recon 键');
  assert.equal(reconReviewThresholdCentsFromConfig({ recon: {} }), 10_000n, '有 recon 键但没配 reviewThresholdUsd');
  for (const v of JUNK) {
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) continue; // 正数走下面那组单独断言
    assert.equal(
      reconReviewThresholdCentsFromConfig({ recon: { reviewThresholdUsd: v } }), 10_000n,
      `脏值 ${JSON.stringify(v)} 应回落默认 $100`,
    );
  }
  // ≤0(含 -0)与非有限数都按脏值处理,不是「显式 0 = 不限」——这是与人工入账上限刻意不同的那一半。
  assert.equal(reconReviewThresholdCentsFromConfig({ recon: { reviewThresholdUsd: 0 } }), 10_000n, '0 不是「不限」,回落默认');
  assert.equal(reconReviewThresholdCentsFromConfig({ recon: { reviewThresholdUsd: -1 } }), 10_000n, '负数回落默认');
  assert.equal(reconReviewThresholdCentsFromConfig({ recon: { reviewThresholdUsd: -0.01 } }), 10_000n, '负小数回落默认');
  assert.equal(reconReviewThresholdCentsFromConfig({ recon: { reviewThresholdUsd: NaN } }), 10_000n, 'NaN 回落默认');
  assert.equal(reconReviewThresholdCentsFromConfig({ recon: { reviewThresholdUsd: Infinity } }), 10_000n, 'Infinity 回落默认');
  // 正数取该值(元 → 分)。
  assert.equal(reconReviewThresholdCentsFromConfig({ recon: { reviewThresholdUsd: 500 } }), 50_000n, '$500 = 50000 分');
  assert.equal(reconReviewThresholdCentsFromConfig({ recon: { reviewThresholdUsd: 0.01 } }), 1n, '最小正值 $0.01 = 1 分,不回落默认');
});
