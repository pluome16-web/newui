import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRiskPolicy, isRelaxedExtreme, isRelaxedStatus, policyRouteOf, POLICY_GROUPS, REFERENCE_ONLY,
  type PolicyEntry, type ProviderGateView, type RiskPolicyView,
} from '../src/lib/riskPolicySpec';
import { MONEY_GATE_PATHS, RISK_LEAF_PATHS, moneyGateOf, providerLimitPaths, fmtValue, type Direction } from '../src/lib/configAudit';
import { APPROVAL_ACTION_KEYS, approvalWeakenings, isAlwaysOnAction } from '../src/lib/approvalSpec';
import { TENANT_LIMIT_PROVIDERS, TENANT_OVERRIDE_KEYS, type TenantOverrideFieldView } from '../src/lib/providerLimitsSpec';
import { TENANT_MENUS, PLATFORM_MENUS, canSeeMenu } from '../src/lib/permissions';

// 「风控策略」只读总览的判定层(T41)。
//
// 三件事各自钉死,分开写(纪律 ②⁷):
//  ① 覆盖:总览的条目集合 ⊇ 登记表全部路径 —— **登记表的路径清单由另一条独立的原理算出来**
//     (`MONEY_GATE_PATHS` / `RISK_LEAF_PATHS` 从 `RISK_RULE_DEFAULTS` 推 / 三方资金闸按供应商×键 / 审批闸按 `approvalWeakenings` 的产出),
//     不能拿被验对象自己的清单当标准(纪律「守卫与被验对象同源」);
//  ② 状态判据:每个方向各一组「极端放松 → 关着」与「非极端 → 开着」,含「未设 → 平台默认同值」不能判成关着(纪律 ②⁶);
//  ③ 展示:有效值的写法与审计 / 放松判定同一个 `fmtValue`,取消上限写「不限」,密钥类一个字都不透出。

const CTX = { platformMinDepositUsd: 1 };
const ALL_PERMS = ['settings.manage', 'approvals.review'];

function build(config: Record<string, unknown> | null = {}, extra: { providerLimits?: ProviderGateView[]; permissions?: readonly string[] } = {}): RiskPolicyView {
  return buildRiskPolicy({ config, ctx: CTX, providerLimits: extra.providerLimits, permissions: extra.permissions ?? ALL_PERMS });
}
const flat = (v: RiskPolicyView): PolicyEntry[] => v.groups.flatMap((g) => g.entries);
function entryOf(v: RiskPolicyView, path: string): PolicyEntry {
  const e = flat(v).find((x) => x.path === path);
  assert.ok(e, `总览里没有 ${path} 这一项`);
  return e!;
}
/** 把 `a.b.c` 写成嵌套配置。 */
function cfgAt(path: string, value: unknown): Record<string, unknown> {
  const segs = path.split('.');
  const root: Record<string, unknown> = {};
  let cur = root;
  segs.slice(0, -1).forEach((s) => { cur = (cur[s] = {}) as Record<string, unknown>; });
  cur[segs[segs.length - 1]] = value;
  return root;
}

// ── ① 覆盖 ────────────────────────────────────────────────────────────────

/** 登记表全部路径,用与被验对象不同的原理独立算出来。 */
function registryPaths(): string[] {
  const providers = providerLimitPaths({ providerLimits: Object.fromEntries(TENANT_LIMIT_PROVIDERS.map((p) => [p.key, {}])) });
  // 审批闸:让每一类都「被调低」、总开关「被关掉」,拿 `approvalWeakenings` 自己吐出来的路径 —— 与总览各自独立命名。
  const allFive = Object.fromEntries(APPROVAL_ACTION_KEYS.map((k) => [k, 5]));
  const allOne = Object.fromEntries(APPROVAL_ACTION_KEYS.map((k) => [k, 1]));
  const approvals = [
    ...approvalWeakenings({ enabled: true, required: allFive }, { enabled: true, required: allOne }),
    ...approvalWeakenings({ enabled: true, required: allFive }, { enabled: false, required: allFive }),
  ].map((i) => i.path);
  return [...MONEY_GATE_PATHS, ...providers, ...approvals];
}

test('覆盖:登记表的清单规模有下限(防扫描面塌了空转)', () => {
  assert.ok(MONEY_GATE_PATHS.length >= 40, `资金闸登记表只有 ${MONEY_GATE_PATHS.length} 项,规模不对`);
  assert.ok(RISK_LEAF_PATHS.length >= 25, `风控规则叶子只有 ${RISK_LEAF_PATHS.length} 个,规模不对`);
  const reg = registryPaths();
  assert.ok(reg.length >= MONEY_GATE_PATHS.length + TENANT_LIMIT_PROVIDERS.length * TENANT_OVERRIDE_KEYS.length + APPROVAL_ACTION_KEYS.length,
    `登记表全部路径只有 ${reg.length} 条,少于「资金闸 + 三方资金闸 + 审批各类」`);
  // 门槛 2026-09-22 由 8 降到 7:「审批闸瘦身」砍掉 notification.broadcast / announcement.edit /
  // user.passwordReset / user.emailUnbind 四个动作(前两个功能本身没删,只是不再需要人批;后两个连同功能本体整体下线)。
  assert.ok(APPROVAL_ACTION_KEYS.length >= 7, `审批动作类只有 ${APPROVAL_ACTION_KEYS.length} 个,规模不对`);
  assert.equal(new Set(reg).size, reg.length, '登记表全部路径里有重复,守卫自己的清单就不可信');
  // 风控叶子必须真的在资金闸登记表里(两条独立推导互相核对)。
  for (const p of RISK_LEAF_PATHS) assert.ok(MONEY_GATE_PATHS.includes(p), `风控叶子 ${p} 不在资金闸登记表里`);
});

test('覆盖:总览的条目集合 ⊇ 登记表全部路径(漏一个红并点名)', () => {
  const got = new Set(flat(build({})).map((e) => e.path));
  const missing = registryPaths().filter((p) => !got.has(p));
  assert.deepEqual(missing, [], `总览里少了这些登记表里的关卡:${missing.join('、')}`);
});

test('覆盖:不多不少 —— 每个条目都对应一个登记路径,条目不重复,组内计数对得上', () => {
  const v = build({});
  const paths = flat(v).map((e) => e.path);
  assert.equal(new Set(paths).size, paths.length, '总览里有重复的关卡');
  const reg = new Set(registryPaths());
  const stray = paths.filter((p) => !reg.has(p));
  assert.deepEqual(stray, [], `总览里出现了登记表里没有的条目:${stray.join('、')}`);
  assert.equal(v.total, paths.length);
  assert.equal(v.relaxed, flat(v).filter((e) => e.status === 'closed' || e.status === 'released').length);
  for (const g of v.groups) assert.equal(g.relaxed, g.entries.filter((e) => e.status === 'closed' || e.status === 'released').length, `${g.label} 组的关着或已放行计数不对`);
});

test('归属:登记表里每一项都认得出归哪个流程,去的页面是租户菜单里真有的;没有落进「未归类」的', () => {
  const orphans: string[] = [];
  for (const p of registryPaths()) {
    const r = policyRouteOf(p);
    if (!r) { orphans.push(p); continue; }
    assert.ok(TENANT_MENUS.some((m) => m.path === r.href), `${p} 指向的 ${r.href} 不在租户菜单里`);
    assert.ok(POLICY_GROUPS.some((g) => g.key === r.group), `${p} 的分组 ${r.group} 没登记`);
  }
  assert.deepEqual(orphans, [], `这些关卡没有指定归属的流程与配置页(给 riskPolicySpec 的 ROUTES 补一条):${orphans.join('、')}`);
  assert.ok(!build({}).groups.some((g) => g.key === 'other'), '总览里出现了「未归类」组');
});

test('审批闸的路径与文案对齐 approvalWeakenings(两边各写一遍的话,改一边另一边静默漂)', () => {
  const allFive = Object.fromEntries(APPROVAL_ACTION_KEYS.map((k) => [k, 5]));
  const allOne = Object.fromEntries(APPROVAL_ACTION_KEYS.map((k) => [k, 1]));
  const lowered = [
    ...approvalWeakenings({ enabled: true, required: allFive }, { enabled: true, required: allOne }),
    ...approvalWeakenings({ enabled: true, required: allFive }, { enabled: false, required: allFive }),
  ];
  assert.ok(lowered.length >= APPROVAL_ACTION_KEYS.length + 1, '前置:approvalWeakenings 没吐出全部路径');
  const v = build({});
  for (const w of lowered) assert.equal(entryOf(v, w.path).label, w.label, `${w.path} 的名字与放松判定里的不一致`);
});

// ── ② 状态判据:每个方向一组「极端 → 关着」与「非极端 → 开着」 ────────────────

test('isRelaxedExtreme:五个方向的极端与非极端(纯判定)', () => {
  const cases: [Direction, number | boolean | string, boolean | null][] = [
    ['up', Infinity, true], ['up', 500, false], ['up', 0, false],
    ['down', 0, true], ['down', -1, true], ['down', 24, false], ['down', 0.5, false],
    ['off', false, true], ['off', true, false],
    ['on', true, true], ['on', false, false],
    ['any', 'AUTO', null], ['any', true, null], ['any', 0, null],
  ];
  for (const [dir, eff, want] of cases) assert.equal(isRelaxedExtreme(dir, eff), want, `${dir} + ${String(eff)}`);
});

const statusOf = (config: Record<string, unknown>, path: string) => entryOf(build(config), path).status;
/** 断言某条关卡在某份配置下的状态。**失败信息必须点名是哪条关卡、哪份配置**(证伪时靠它核对「红的正是被拆的那一项」)。 */
function expectStatus(config: Record<string, unknown>, path: string, want: 'open' | 'closed' | 'released' | 'info'): void {
  const e = entryOf(build(config), path);
  assert.equal(e.status, want, `${path}(${e.label})在配置 ${JSON.stringify(config)} 下应为 ${want},实际 ${e.status};当前值 ${e.valueText};依据 ${e.why}`);
}

test('状态 · off(保护开关):关掉 → 关着;开着 / 未设(平台默认开)→ 开着', () => {
  expectStatus({ withdrawal: { requirePaymentPassword: false } }, 'withdrawal.requirePaymentPassword', 'closed');
  expectStatus({ withdrawal: { requirePaymentPassword: true } }, 'withdrawal.requirePaymentPassword', 'open');
  // 未设 = 平台默认(开):有效值没变,不是关着。
  expectStatus({}, 'withdrawal.requirePaymentPassword', 'open');
  // 风控规则的开关同理(真实形状 `config.risk.<组>.enabled`)。
  expectStatus({ risk: { largeBet: { enabled: false } } }, 'risk.largeBet.enabled', 'closed');
  expectStatus({ risk: { largeBet: { enabled: true } } }, 'risk.largeBet.enabled', 'open');
});

test('状态 · on(放行开关):打开 → 已放行(不是关着);关着 → 开着', () => {
  expectStatus({ withdrawal: { autoApprove: true } }, 'withdrawal.autoApprove', 'released');
  expectStatus({ withdrawal: { autoApprove: false } }, 'withdrawal.autoApprove', 'open');
  // 多账户关联要求同设备(UA):打开 = 匹配变窄 = 少报,登记方向 on;默认是开 → 已放行。
  expectStatus({ risk: { multiAccount: { matchUa: true } } }, 'risk.multiAccount.matchUa', 'released');
  expectStatus({ risk: { multiAccount: { matchUa: false } } }, 'risk.multiAccount.matchUa', 'open');
  // 「已放行」是红色的另一个说法,不与「关着」混用:on 方向永远不会出现「关着」,其余方向永远不会出现「已放行」。
  for (const e of flat(build({}))) {
    const dir = moneyGateOf(e.path)?.dir;
    if (e.status === 'released') assert.equal(dir, 'on', `${e.path} 是已放行,登记方向却是 ${dir}`);
    if (e.status === 'closed') assert.notEqual(dir, 'on', `${e.path} 是关着,但 on 方向的红行应叫已放行`);
  }
  assert.ok(isRelaxedStatus('closed') && isRelaxedStatus('released') && !isRelaxedStatus('open') && !isRelaxedStatus('info'));
});

test('状态 · up(上限):不限(配置里的 0)→ 关着;有具体数 / 未设走平台默认 → 开着', () => {
  expectStatus({ withdrawal: { maxUsd: 0 } }, 'withdrawal.maxUsd', 'closed');
  expectStatus({ withdrawal: { maxUsd: 500 } }, 'withdrawal.maxUsd', 'open');
  // 分的口径(取值层里 0n = 不限);未设时取平台默认 $1,000 —— 不是关着。
  expectStatus({ adjustLimits: { maxPerTxCents: 0 } }, 'adjustLimits.maxPerTxCents', 'closed');
  expectStatus({ adjustLimits: { maxPerTxCents: 50_000 } }, 'adjustLimits.maxPerTxCents', 'open');
  expectStatus({}, 'adjustLimits.maxPerTxCents', 'open');
  // 美元口径的人工入账上限:显式 0 = 不限;未设 = $1,000。
  expectStatus({ deposit: { manualCreditMaxUsd: 0 } }, 'deposit.manualCreditMaxUsd', 'closed');
  expectStatus({}, 'deposit.manualCreditMaxUsd', 'open');
  // 风控阈值也是 up:调得再高也是有值,不是不限。
  expectStatus({ risk: { largeBet: { thresholdUsd: 1_000_000 } } }, 'risk.largeBet.thresholdUsd', 'open');
});

test('状态 · down(下限 / 冷静期 / 费用 / 时间窗):调到 0 → 关着;有数 / 未设走平台默认 → 开着', () => {
  expectStatus({ withdrawal: { addressCooldownHours: 0 } }, 'withdrawal.addressCooldownHours', 'closed');
  expectStatus({ withdrawal: { addressCooldownHours: 12 } }, 'withdrawal.addressCooldownHours', 'open');
  // **未设 → 平台默认(24 小时)**:有效值没变,不能被判成关着(若把「未设」当 0,这一条会红)。
  expectStatus({}, 'withdrawal.addressCooldownHours', 'open');
  assert.equal(entryOf(build({}), 'withdrawal.addressCooldownHours').valueText, '24');
  // 冷静期同理:改密后提现冷静期。
  expectStatus({ withdrawal: { resetCooldownHours: 0 } }, 'withdrawal.resetCooldownHours', 'closed');
  expectStatus({ withdrawal: { resetCooldownHours: 24 } }, 'withdrawal.resetCooldownHours', 'open');
  // 风控规则的 down 项:最低打码比例允许 0(= 不查),关着;
  expectStatus({ risk: { passThrough: { minWagerRatioPct: 0 } } }, 'risk.passThrough.minWagerRatioPct', 'closed');
  expectStatus({ risk: { passThrough: { minWagerRatioPct: 30 } } }, 'risk.passThrough.minWagerRatioPct', 'open');
  // 回看小时数被取值层夹在 ≥ 1:配 0 的有效值是 1,不是关着 —— 有效值口径,不是原始值口径。
  expectStatus({ risk: { passThrough: { windowHours: 0 } } }, 'risk.passThrough.windowHours', 'open');
});

test('状态 · any(没有大小之分):只显示当前值,记「参考」,不判红', () => {
  for (const cfg of [{}, { withdrawal: { payoutMode: 'MANUAL' } }, { withdrawal: { payoutMode: 'AUTO' } }]) {
    expectStatus(cfg, 'withdrawal.payoutMode', 'info');
  }
  for (const p of ['custody.treasury.evm', 'custody.treasury.tron', 'custody.payoutSecret']) {
    assert.equal(statusOf({}, p), 'info', `${p} 应记参考`);
    assert.equal(statusOf(cfgAt('custody.treasury.evm', ['0xabc']), p), 'info', `${p} 应记参考(即使有值)`);
  }
});

// ── 参考类小表(指挥官裁定 T41 Q1 = B)──────────────────────────────────────────

test('参考类小表:每个键都真在登记表里(死键红)· 有理由 · 不许收进风控规则 / 审批 / 三方资金闸(不能是吞新闸的黑洞)', () => {
  const keys = Object.keys(REFERENCE_ONLY);
  assert.ok(keys.length >= 5, `小表只有 ${keys.length} 项,扫描面可能塌了`);
  for (const k of keys) {
    assert.ok(MONEY_GATE_PATHS.includes(k), `小表里的 ${k} 不在登记表里(死键:登记表改名或删除后这一行不会再起作用,还会给人「这项被照顾了」的错觉)`);
    assert.ok(REFERENCE_ONLY[k].trim().length >= 10, `小表里的 ${k} 没写理由`);
    assert.doesNotMatch(REFERENCE_ONLY[k], /[*`]/, `${k} 的理由里有 markdown 记号`);
    // 真闸不许被小表吞掉:风控规则叶子、审批、三方资金闸都必须按方向判。
    assert.ok(!/^(risk|approvals|providerLimits|custody|gameLimits|adjustLimits)\./.test(k), `${k} 是真闸,不许收进参考类小表`);
    assert.notEqual(k, 'deposit.manualCreditMaxUsd', '人工入账上限是真闸');
    assert.doesNotMatch(k, /^withdrawal\.(autoApprove|requirePaymentPassword|whitelistOnly|maxUsd|dailyMax|cryptoAutoApprove|addressCooldown|resetCooldown)/, `${k} 是提现保护闸,不许收进参考类小表`);
  }
});

test('参考类小表:每一项都真的在吞红 —— 没有它,把这一项拨到放松极端会判红(走到那一行,而不是恒等)', () => {
  for (const k of Object.keys(REFERENCE_ONLY)) {
    const gate = moneyGateOf(k)!;
    // 把它拨到登记方向的放松极端(on = 打开 · down = 0 · off = 关 · up = 0 即不限)。
    const extreme = gate.dir === 'on' ? true : gate.dir === 'off' ? false : 0;
    const cfg = cfgAt(k, extreme);
    // 前置:按登记方向,这一项此刻确实处在放松极端(否则小表在这里吞的不是红,用例走不到要验的那一行)。
    assert.equal(isRelaxedExtreme(gate.dir, gate.eff(cfg, CTX)), true, `前置:${k} 拨到 ${String(extreme)} 后按方向 ${gate.dir} 并不处在放松极端,这一项放进小表没有意义`);
    expectStatus(cfg, k, 'info');
    // 而且显示的当前值还在(参考 ≠ 隐藏)。
    assert.notEqual(entryOf(build(cfg), k).valueText, '', `${k} 的当前值不见了`);
  }
});

test('参考类小表:小表之外的同类项照旧判红(小表不是「整组都不判」)', () => {
  // 返佣封顶是限额类(up),不在小表里:不限 → 关着。
  expectStatus({ loyalty: { referralLifetimeCapCents: 0 } }, 'loyalty.referralLifetimeCapCents', 'closed');
  expectStatus({ loyalty: { referralDailyCapCents: 0 } }, 'loyalty.referralDailyCapCents', 'closed');
  // 提现限额类在小表之外:0 = 不限 → 关着。
  expectStatus({ withdrawal: { dailyMaxCount: 0 } }, 'withdrawal.dailyMaxCount', 'closed');
  // 冷静期(down)不在小表里,调到 0 → 关着。
  expectStatus({ withdrawal: { addressCooldownHours: 0 } }, 'withdrawal.addressCooldownHours', 'closed');
});

test('默认租户(config 什么都没配)的红项清单钉死 —— 红多了运营就不看了,新加一道默认就红的闸得有人来看一眼', () => {
  const v = build({});
  const red = flat(v).filter((e) => isRelaxedStatus(e.status)).map((e) => `${e.path}:${e.status}`).sort();
  assert.deepEqual(red, [
    'approvals.enabled:closed',
    'loyalty.referralDailyCapCents:closed',
    'loyalty.referralLifetimeCapCents:closed',
    'risk.multiAccount.matchUa:released',
    'withdrawal.autoApprove:released',
    'withdrawal.dailyMaxCount:closed',
    'withdrawal.dailyMaxUsd:closed',
    'withdrawal.maxUsd:closed',
    'withdrawal.whitelistOnly:closed',
  ], '默认租户的红项变了:如果是登记表新加了一道默认就放松的闸,先判它该不该红(费用 / 营销类应进 REFERENCE_ONLY),再来改这张清单');
  assert.equal(v.relaxed, red.length);
});

test('状态:凡是「关着」的项,登记表里的方向都不是 any;凡是 any 的项都不会是关着(反向核对)', () => {
  // 拿一份把所有开关都拨到极端放松态的配置,逐项核对状态与登记方向一致。
  const cfg: Record<string, unknown> = {
    withdrawal: { autoApprove: true, requirePaymentPassword: false, whitelistOnly: false, minUsd: 0, maxUsd: 0, dailyMaxUsd: 0, dailyMaxCount: 0, feePercent: 0, feeFixedUsd: 0, addressCooldownHours: 0, resetCooldownHours: 0 },
    risk: Object.fromEntries(['largeBet', 'betVelocity', 'largeWithdrawal', 'rapidWithdrawal', 'multiAccount', 'largeDeposit', 'depositVelocity', 'chargeback', 'passThrough', 'splitWithdrawal', 'bigWin']
      .map((g) => [g, { enabled: false }])),
  };
  const v = build(cfg);
  for (const e of flat(v)) {
    const gate = moneyGateOf(e.path);
    if (!gate) continue;
    if (gate.dir === 'any') assert.ok(!isRelaxedStatus(e.status), `${e.path} 是 any 方向,不该被判红`);
    if (isRelaxedStatus(e.status)) assert.notEqual(gate.dir, 'any', `${e.path} 被判红,但登记方向是 any`);
  }
  assert.ok(v.relaxed > 10, `极端放松态下只有 ${v.relaxed} 项关着或已放行,判据可能整体失效了`);
  assert.equal(entryOf(v, 'withdrawal.autoApprove').status, 'released');
  assert.equal(entryOf(v, 'withdrawal.requirePaymentPassword').status, 'closed');
});

test('状态:取值层抛错时不猜 —— 记参考,值写「—」,不判红,也不让整页挂掉', () => {
  // 一个不合法的美元金额(1e21 转成字符串是科学计数法)会让人工入账上限的取值层抛错。
  const bad = { deposit: { manualCreditMaxUsd: 1e21 } };
  // 前置:确认真的走到了 catch 那一支 —— 取值层此刻确实抛(否则下面的断言与被验分支无关,纪律 ②‴)。
  assert.throws(() => moneyGateOf('deposit.manualCreditMaxUsd')!.eff(bad, CTX), '前置:取值层没抛错,这条用例走不到 catch 分支');
  const v = build(bad);
  const e = entryOf(v, 'deposit.manualCreditMaxUsd');
  assert.equal(e.status, 'info');
  assert.equal(e.valueText, '—');
  assert.ok(v.total > 40, '取值抛错不该让别的关卡也消失');
});

// ── ③ 展示:与审计同一个 fmtValue;不限写「不限」;密钥不透出 ──────────────────────

test('展示:金额类闸的当前值 = 把同一个数当原值喂 fmtValue(逐项核对,再有单位不一致的会被点名)', () => {
  let checked = 0;
  for (const path of MONEY_GATE_PATHS) {
    const gate = moneyGateOf(path)!;
    if (gate.fmt !== 'usd' && gate.fmt !== 'usdCents') continue;
    const e = entryOf(build(cfgAt(path, 500)), path);
    assert.equal(e.valueText, fmtValue(500, gate.fmt, path), `${path}(${gate.fmt}):显示 ${e.valueText},审计里同一个数会写成 ${fmtValue(500, gate.fmt, path)}`);
    checked++;
  }
  assert.ok(checked >= 15, `只核对了 ${checked} 个金额类闸,判据可能塌了`);
});

test('展示:取消上限写「不限」;未设写平台默认那个数', () => {
  assert.equal(entryOf(build({ withdrawal: { maxUsd: 0 } }), 'withdrawal.maxUsd').valueText, '不限');
  assert.equal(entryOf(build({ adjustLimits: { maxPerTxCents: 0 } }), 'adjustLimits.maxPerTxCents').valueText, '不限');
  assert.equal(entryOf(build({}), 'adjustLimits.maxPerTxCents').valueText, '$1,000.00');
  assert.equal(entryOf(build({}), 'deposit.manualCreditMaxUsd').valueText, '$1,000.00');
  assert.equal(entryOf(build({ deposit: { manualCreditMaxUsd: 250 } }), 'deposit.manualCreditMaxUsd').valueText, '$250.00');
  assert.equal(entryOf(build({}), 'deposit.minUsd').valueText, '$1.00');
  assert.equal(entryOf(build({ withdrawal: { requirePaymentPassword: false } }), 'withdrawal.requirePaymentPassword').valueText, '关');
});

test('展示:出款密钥与国库地址只说「已设置 / 几个地址」,原值(含密文)一个字都不进页面数据', () => {
  const secret = 'SECRET-CIPHERTEXT-do-not-leak-0123456789';
  const addr = '0x1234567890abcdef1234567890abcdef12345678';
  const v = build({ custody: { payoutSecret: secret, treasury: { evm: [addr, addr.replace('1', '2')], tron: [] } } });
  assert.equal(entryOf(v, 'custody.payoutSecret').valueText, '已设置');
  assert.equal(entryOf(v, 'custody.treasury.evm').valueText, '2 个地址');
  assert.equal(entryOf(v, 'custody.treasury.tron').valueText, '未登记');
  const json = JSON.stringify(v);
  assert.ok(!json.includes(secret), '出款密钥密文进了页面数据');
  assert.ok(!json.includes(addr), '国库地址原文进了页面数据');
  assert.equal(entryOf(build({}), 'custody.payoutSecret').valueText, '未设置');
});

// ── 审批闸 ────────────────────────────────────────────────────────────────

test('审批:总开关关着 → 总开关标红;普通类记参考(不重复标红),固定开启的那几类照常判且不会关着', () => {
  const v = build({ approvals: { enabled: false, required: {} } });
  assert.equal(entryOf(v, 'approvals.enabled').status, 'closed');
  assert.equal(entryOf(v, 'approvals.enabled').valueText, '关');
  let ordinary = 0; let always = 0;
  for (const k of APPROVAL_ACTION_KEYS) {
    const e = entryOf(v, `approvals.required.${k}`);
    if (isAlwaysOnAction(k)) { always++; assert.equal(e.status, 'open', `${k} 是固定开启类,总开关关着也要人批`); assert.match(e.valueText, /^[1-9]\d* 人$/); }
    else { ordinary++; assert.equal(e.status, 'info', `${k} 在总开关关着时不该重复标红`); }
  }
  assert.ok(ordinary > 0 && always > 0, '前置:普通类与固定开启类都要有,否则上面两条断言空转');
});

test('审批:总开关开着 → 总开关开着;某一类人数调到 0 → 那一类关着;固定开启类调到 0 也拦不住(下限 1)', () => {
  const ordinary = APPROVAL_ACTION_KEYS.find((k) => !isAlwaysOnAction(k))!;
  const fixed = APPROVAL_ACTION_KEYS.find((k) => isAlwaysOnAction(k))!;
  const required = Object.fromEntries(APPROVAL_ACTION_KEYS.map((k) => [k, 2]));
  const on = build({ approvals: { enabled: true, required } });
  assert.equal(entryOf(on, 'approvals.enabled').status, 'open');
  assert.equal(entryOf(on, `approvals.required.${ordinary}`).status, 'open');
  assert.equal(entryOf(on, `approvals.required.${ordinary}`).valueText, '2 人');

  const zero = build({ approvals: { enabled: true, required: { ...required, [ordinary]: 0, [fixed]: 0 } } });
  assert.equal(entryOf(zero, `approvals.required.${ordinary}`).status, 'closed');
  assert.equal(entryOf(zero, `approvals.required.${ordinary}`).valueText, '不需要审批');
  assert.equal(entryOf(zero, `approvals.required.${fixed}`).status, 'open');
});

// ── 三方资金闸 ────────────────────────────────────────────────────────────

function providerView(over: Partial<Record<(typeof TENANT_OVERRIDE_KEYS)[number], string>>): ProviderGateView[] {
  return TENANT_LIMIT_PROVIDERS.map((p) => ({
    provider: p.key,
    fields: TENANT_OVERRIDE_KEYS.map((key): TenantOverrideFieldView => ({
      key, label: key, platformCents: '0', storedCents: null, effectiveCents: over[key] ?? '10000', storedIgnored: false,
    })),
  }));
}
const P = TENANT_LIMIT_PROVIDERS[0].key;

test('三方资金闸:取「真实生效值」—— 不限 → 关着;有具体值 → 开着;租户没配覆盖(走平台值)不能被标成关着', () => {
  const closed = build({}, { providerLimits: providerView({ unanchoredMaxPerTxCents: '0' }) });
  assert.equal(entryOf(closed, `providerLimits.${P}.unanchoredMaxPerTxCents`).status, 'closed', `providerLimits.${P}.unanchoredMaxPerTxCents 应为 closed`);
  assert.equal(entryOf(closed, `providerLimits.${P}.unanchoredMaxPerTxCents`).valueText, '不限');
  const open = build({}, { providerLimits: providerView({ unanchoredMaxPerTxCents: '50000', unanchoredMaxPerDayCents: '100000' }) });
  assert.equal(entryOf(open, `providerLimits.${P}.unanchoredMaxPerTxCents`).status, 'open', `providerLimits.${P}.unanchoredMaxPerTxCents 应为 open`);
  assert.equal(entryOf(open, `providerLimits.${P}.unanchoredMaxPerTxCents`).valueText, '$500.00');
  assert.equal(entryOf(open, `providerLimits.${P}.unanchoredMaxPerDayCents`).valueText, '$1,000.00');
  // 租户配置里完全没有 providerLimits(走平台值),登记表的「只看租户一份」口径会把它当成不限 —— 总览不许。
  assert.equal(entryOf(open, `providerLimits.${P}.unanchoredMaxPerDayCents`).status, 'open', `providerLimits.${P}.unanchoredMaxPerDayCents 应为 open`);
});

test('三方资金闸:负余额保护阈值没有「关」这一档 —— 任何值都记参考,不判红', () => {
  for (const cents of ['0', '-10000', '-500000']) {
    const e = entryOf(build({}, { providerLimits: providerView({ negativeBalanceThresholdCents: cents }) }), `providerLimits.${P}.negativeBalanceThresholdCents`);
    assert.equal(e.status, 'info', `阈值 ${cents} 被判成了 ${e.status}`);
  }
});

test('三方资金闸:读侧视图缺一家 / 缺一格 → 那几行记参考,值写「—」,不猜', () => {
  const v = build({}, { providerLimits: [] });
  for (const key of TENANT_OVERRIDE_KEYS) {
    const e = entryOf(v, `providerLimits.${P}.${key}`);
    assert.equal(e.status, 'info');
    assert.equal(e.valueText, '—');
  }
});

// ── 去配置:权限 ──────────────────────────────────────────────────────────

test('去配置:有权限的页可点;没权限的页置灰并说明为什么(名字取自菜单,不另写一份)', () => {
  const none = build({}, { permissions: [] });
  for (const e of flat(none)) {
    assert.equal(e.canOpen, false, `${e.path} 没权限却可点`);
    assert.ok(e.blockedReason && e.blockedReason.length > 0, `${e.path} 点不动却没说为什么`);
    assert.ok(e.blockedReason!.includes(e.pageLabel), `${e.path} 的理由没说是哪一页`);
  }
  const mgr = build({}, { permissions: ['settings.manage'] });
  assert.equal(entryOf(mgr, 'risk.largeBet.enabled').canOpen, true);
  assert.equal(entryOf(mgr, 'risk.largeBet.enabled').pageLabel, '风控规则');
  assert.equal(entryOf(mgr, 'risk.largeBet.enabled').blockedReason, null);
  // 审批页认的是审批权,不是 settings.manage:只有配置权的人点不进去,得说清。
  const appr = entryOf(mgr, 'approvals.enabled');
  assert.equal(appr.canOpen, false);
  assert.match(appr.blockedReason!, /审批/);
  // 每一项的 canOpen 都与侧栏同一个判定(`canSeeMenu`)一致。
  for (const e of flat(mgr)) {
    const menu = TENANT_MENUS.find((m) => m.path === e.href)!;
    assert.equal(e.canOpen, canSeeMenu(menu, ['settings.manage']), `${e.path} 的可点判定与侧栏不一致`);
  }
});

test('菜单:风控策略在租户「风控」组,排在告警之后、规则之前,权限 = 风控规则那一把;平台菜单里没有', () => {
  const i = TENANT_MENUS.findIndex((m) => m.path === '/admin/risk-policy');
  assert.ok(i >= 0, '租户菜单里没有 /admin/risk-policy');
  assert.equal(TENANT_MENUS[i].group, 'risk');
  assert.equal(TENANT_MENUS[i].perm, 'settings.manage');
  assert.equal(TENANT_MENUS[i - 1].path, '/admin/risk', '风控策略应紧跟在风控告警之后');
  assert.equal(TENANT_MENUS[i + 1].path, '/admin/risk-rules', '风控策略应排在风控规则之前');
  assert.equal(TENANT_MENUS[i].perm, TENANT_MENUS[i + 1].perm, '权限应与风控规则同一把');
  assert.ok(!PLATFORM_MENUS.some((m) => m.path.includes('risk-policy')), '平台菜单里不该有风控策略');
});
