import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import { weakenedControls, isLooser, type WeakenedItem } from '../src/lib/controlWeakening';
import {
  MONEY_GATE_PATHS, RISK_LEAF_PATHS, moneyGateOf, diffTenantConfig, auditActionFor,
  type Direction, type EffectiveContext,
} from '../src/lib/configAudit';
import {
  APPROVAL_ACTION_KEYS, approvalWeakenings, isAlwaysOnAction, isControlWeakened, parseApprovalConfig, requiredFor,
} from '../src/lib/approvalSpec';
import { weakenedPathLabel } from '../src/lib/controlRelaxSpec';
import { TENANT_OVERRIDE_KEYS, type TenantOverrideKey } from '../src/lib/providerLimitsSpec';
import { RISK_RULE_DEFAULTS } from '../src/lib/riskRulesSpec';
import { WITHDRAWAL_DEFAULTS } from '../src/lib/withdrawalConfigSpec';
import {
  DEFAULT_MAX_BET_CENTS, DEFAULT_MAX_PAYOUT_CENTS, DEFAULT_MAX_ADJUST_PER_TX_CENTS, DEFAULT_MANUAL_CREDIT_MAX_CENTS,
} from '../src/lib/fundsGateValues';

// 战役「风控与审计整改」T13a:「放松管控」判定 —— 一个纯函数(`controlWeakening.weakenedControls`)、每个资金闸都有方向、
// 审计里所有放松项都标 `weakened`。规格:PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.3。
//
// 判定口径是纯函数,所以这里**喂真实形状的配置进去跑**(纪律 ②ˣ),不 grep 源码;只有「接线」(纪律 ②⁗)一节读源码,
// 且逐处各钉一条(纪律 ②⁷)。方向表的**期望值写在本文件里**,不从登记表读 —— 从登记表读的话,把登记表里某项方向翻反,
// 用例会跟着翻、照样全绿(纪律 ②ᵉ 「证伪红了也要看它为什么红」的另一面)。

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const code = (s: string) => s.split('\n').filter((l) => {
  const t = l.trim();
  return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
}).join('\n');

/** 测试夹具用的平台默认(与任何真实 env 无关,纯粹是喂给判定的一个上下文值)。 */
const CTX: EffectiveContext = { platformMinDepositUsd: 3 };

type Cfg = Record<string, unknown>;

/** 按点路径在新对象里放一个值。 */
function put(obj: Cfg, path: string, value: unknown): Cfg {
  const segs = path.split('.');
  let cur = obj;
  for (const s of segs.slice(0, -1)) {
    cur[s] = (cur[s] as Cfg | undefined) ?? {};
    cur = cur[s] as Cfg;
  }
  cur[segs[segs.length - 1]] = value;
  return obj;
}
const cfgOf = (path: string, value: unknown): Cfg => put({}, path, value);
const paths = (items: WeakenedItem[]) => items.map((i) => i.path);
const judge = (before: Cfg, after: Cfg) => weakenedControls(before, after, CTX);

// ── 方向表(期望值,逐项独立写出来)───────────────────────────────────────────
// 数值项 `[路径, 方向, 较小值, 较大值]`;开关项 `[路径, 方向]`。
type NumRow = [path: string, dir: 'up' | 'down', lo: number, hi: number];
const NUM_ROWS: NumRow[] = [
  // 上限 / 额度:调高(或改成不限)= 松
  ['gameLimits.maxBetCents', 'up', 100_000, 200_000],
  ['gameLimits.maxPayoutCents', 'up', 100_000, 200_000],
  ['adjustLimits.maxPerTxCents', 'up', 100_000, 200_000],
  ['deposit.manualCreditMaxUsd', 'up', 500, 2000],
  ['recon.reviewThresholdUsd', 'up', 50, 200],
  ['withdrawal.maxUsd', 'up', 1000, 5000],
  ['withdrawal.dailyMaxUsd', 'up', 1000, 5000],
  ['withdrawal.dailyMaxCount', 'up', 5, 10],
  ['withdrawal.cryptoAutoApproveMaxUsd', 'up', 50, 500],
  ['loyalty.referralLifetimeCapCents', 'up', 100_000, 200_000],
  ['loyalty.referralDailyCapCents', 'up', 100_000, 200_000],
  ['risk.largeBet.thresholdUsd', 'up', 100, 200],
  ['risk.betVelocity.perMin', 'up', 30, 60],
  ['risk.largeWithdrawal.thresholdUsd', 'up', 500, 900],
  ['risk.multiAccount.minAccounts', 'up', 3, 5],
  ['risk.largeDeposit.thresholdUsd', 'up', 2000, 3000],
  ['risk.depositVelocity.perDay', 'up', 8, 16],
  ['risk.chargeback.maxCount', 'up', 1, 3],
  ['risk.bigWin.thresholdUsd', 'up', 1000, 2000],
  ['risk.scoring.highThreshold', 'up', 60, 80],
  // 下限 / 冷静期 / 费用 / 时间窗:调低 = 松
  ['deposit.minUsd', 'down', 1, 5],
  ['withdrawal.minUsd', 'down', 1, 10],
  ['withdrawal.feePercent', 'down', 1, 2],
  ['withdrawal.feeFixedUsd', 'down', 1, 2],
  ['withdrawal.addressCooldownHours', 'down', 1, 24],
  ['withdrawal.resetCooldownHours', 'down', 1, 48],
  ['loyalty.referralMinClaimCents', 'down', 100, 500],
  ['risk.multiAccount.windowDays', 'down', 3, 9],
  ['risk.passThrough.minWagerRatioPct', 'down', 10, 40],
  ['risk.passThrough.windowHours', 'down', 24, 96],
  // 拆单提现(2026-09-20,T52):笔数阈值调大 = 更难命中 = 松;回看窗口调短 = 数得少 = 松。
  // 期望值独立写在这里,不从登记表读(纪律 ②ᵉ:登记表翻反了,从它读的用例会跟着翻)。
  ['risk.splitWithdrawal.minCount', 'up', 5, 10],
  ['risk.splitWithdrawal.windowHours', 'down', 24, 72],
];
const RISK_GROUPS = Object.keys(RISK_RULE_DEFAULTS);
const BOOL_ROWS: [path: string, dir: 'on' | 'off'][] = [
  // 保护开关:关掉 = 松
  ['withdrawal.requirePaymentPassword', 'off'],
  ['withdrawal.whitelistOnly', 'off'],
  ...RISK_GROUPS.filter((g) => g !== 'scoring').map((g): [string, 'on' | 'off'] => [`risk.${g}.enabled`, 'off']),
  ['risk.scoring.forceReviewHighRisk', 'off'],
  // 放行 / 发钱开关:打开 = 松
  ['withdrawal.autoApprove', 'on'],
  ['loyalty.referralEnabled', 'on'],
  ['checkinEnabled', 'on'],
  // 营销小游戏(2026-09-19,ADR-53):开 = 放开一条收钱路径
  ['minigames.luckywheel', 'on'],
  ['minigames.chohan', 'on'],
  // 演示模式(PRD 2026-09-23-mobile-demo-panel):开 = 任何访客可免密进演示账号,放松方向与小游戏开关同向
  ['demoMode.enabled', 'on'],
  // 「同 IP 还要求同设备(UA)才算关联」:打开 = 匹配变窄 = 少报 = 松
  ['risk.multiAccount.matchUa', 'on'],
];
// 「任何变化都算放松」的那一档。托管那三项是 T13c 加的:改国库地址 = 下一次归集进别人口袋、
// 换出款密钥 = 换一台机器来领单,两者都没有大小之分。
// ⚠️ 只登记**人改的那两格**:签名器自报的 `custody.treasury.observed*` 不是人改的,不在登记表里
//(登记它等于每次 10 秒轮询都在「放松管控」)—— 下面 ④ 那条反向钉着它不许被判成放松。
// SGPay 合同费率(T10d,D21):整组当一个叶子,任何变化都算放松(PRD 第 349 行「修改走放松管控审批」)。
const ANY_ROWS = ['withdrawal.payoutMode', 'custody.treasury.evm', 'custody.treasury.tron', 'custody.payoutSecret', 'fiatPay.sgpay.contractFees'];

const EXPECTED_DIR = new Map<string, Direction>([
  ...NUM_ROWS.map(([p, d]): [string, Direction] => [p, d]),
  ...BOOL_ROWS.map(([p, d]): [string, Direction] => [p, d]),
  ...ANY_ROWS.map((p): [string, Direction] => [p, 'any']),
]);

// ─────────────────────────────────────────────────────────────────────────────
// ① 方向完整性
// ─────────────────────────────────────────────────────────────────────────────

test('① 资金闸登记表每一项都有方向,且与本文件独立写出的期望方向逐项一致', () => {
  assert.ok(MONEY_GATE_PATHS.length >= 40, `前置:登记表只剩 ${MONEY_GATE_PATHS.length} 项 —— 是不是被清空了`);
  for (const p of MONEY_GATE_PATHS) {
    const g = moneyGateOf(p);
    assert.ok(g, `${p} 不在登记表里`);
    assert.ok(['up', 'down', 'off', 'on', 'any'].includes(g.dir), `${p} 没有放松方向(或不是合法值):${String(g.dir)}`);
    assert.equal(typeof g.eff, 'function', `${p} 没有有效值取法`);
    assert.equal(g.dir, EXPECTED_DIR.get(p), `${p} 的方向与期望不一致(登记 ${g.dir},期望 ${EXPECTED_DIR.get(p)})`);
  }
});

test('① 反向:本文件的方向表里每一项都在登记表里(没有多登记 / 漏登记)', () => {
  const reg = new Set(MONEY_GATE_PATHS);
  for (const p of EXPECTED_DIR.keys()) assert.ok(reg.has(p), `${p} 在期望表里,不在登记表里`);
  for (const p of MONEY_GATE_PATHS) assert.ok(EXPECTED_DIR.has(p), `${p} 在登记表里,没有登记期望方向(方向行为用例会漏掉它)`);
});

test('① 原来就在登记表里的 25 项(含推广与签到几项、评分两项)一项不少', () => {
  const ORIGINAL = [
    'gameLimits.maxBetCents', 'gameLimits.maxPayoutCents', 'adjustLimits.maxPerTxCents', 'deposit.minUsd', 'deposit.manualCreditMaxUsd',
    'withdrawal.autoApprove', 'withdrawal.requirePaymentPassword', 'withdrawal.whitelistOnly', 'withdrawal.minUsd', 'withdrawal.maxUsd',
    'withdrawal.dailyMaxUsd', 'withdrawal.dailyMaxCount', 'withdrawal.cryptoAutoApproveMaxUsd', 'withdrawal.feePercent',
    'withdrawal.feeFixedUsd', 'withdrawal.addressCooldownHours', 'withdrawal.resetCooldownHours', 'withdrawal.payoutMode',
    'loyalty.referralLifetimeCapCents', 'loyalty.referralDailyCapCents', 'loyalty.referralMinClaimCents', 'loyalty.referralEnabled',
    'checkinEnabled', 'risk.scoring.forceReviewHighRisk', 'risk.scoring.highThreshold',
  ];
  assert.equal(ORIGINAL.length, 25);
  for (const p of ORIGINAL) assert.ok(MONEY_GATE_PATHS.includes(p), `原有的资金闸 ${p} 掉出了登记表`);
});

test('① 风控规则的每个叶子(由 RISK_RULE_DEFAULTS 现算)都登记了方向;登记表里的 risk.* 也没有多出来的', () => {
  // 叶子集合在这里**独立**从默认值现算(不读 `RISK_LEAF_PATHS`),再与登记表、与 `RISK_LEAF_PATHS` 三方比对。
  const leaves = Object.entries(RISK_RULE_DEFAULTS).flatMap(([g, l]) => Object.keys(l).map((k) => `risk.${g}.${k}`));
  assert.ok(leaves.length >= 24, `前置:只算出 ${leaves.length} 个风控叶子`);
  for (const p of leaves) {
    const g = moneyGateOf(p);
    assert.ok(g, `风控叶子 ${p} 没登记方向 —— 规则里新加一项而登记表没跟上`);
    assert.ok(EXPECTED_DIR.has(p), `风控叶子 ${p} 没有期望方向`);
  }
  const registeredRisk = MONEY_GATE_PATHS.filter((p) => p.startsWith('risk.'));
  assert.deepEqual([...registeredRisk].sort(), [...leaves].sort(), '登记表里的 risk.* 与 RISK_RULE_DEFAULTS 的叶子集合不相等');
  assert.deepEqual([...RISK_LEAF_PATHS].sort(), [...leaves].sort(), 'RISK_LEAF_PATHS 与现算的叶子集合不相等');
});

test('① 三方资金闸(providerLimits.<供应商>.<键>)形状门也有方向:上限调高算松、负余额阈值调得更负算松', () => {
  const EXPECT: Record<TenantOverrideKey, Direction> = {
    unanchoredMaxPerTxCents: 'up', unanchoredMaxPerDayCents: 'up', negativeBalanceThresholdCents: 'down',
  };
  assert.ok(TENANT_OVERRIDE_KEYS.length >= 3, '前置:租户可覆盖的键少于三个');
  for (const k of TENANT_OVERRIDE_KEYS) {
    const g = moneyGateOf(`providerLimits.elitehubz.${k}`);
    assert.ok(g, `三方资金闸 ${k} 不被形状门认作资金闸`);
    assert.equal(g.dir, EXPECT[k], `三方资金闸 ${k} 的方向不对`);
    assert.equal(typeof g.eff, 'function', `三方资金闸 ${k} 没有有效值取法`);
  }
  assert.equal(moneyGateOf('providerLimits.elitehubz.somethingElse'), undefined, '形状像但不是那三个键的,不该被认作资金闸');
  assert.equal(moneyGateOf('providerLimits.unanchoredMaxPerTxCents'), undefined, '少一层(没有供应商段)不该被认作资金闸');
});

// ─────────────────────────────────────────────────────────────────────────────
// ② 方向行为:每个登记项两个方向各一条(每项一个 test,失败时点得到名)
// ─────────────────────────────────────────────────────────────────────────────

for (const [path, dir, lo, hi] of NUM_ROWS) {
  test(`② ${path}(${dir === 'up' ? '调高算松' : '调低算松'}):松的方向被判为放松,紧的方向不判`, () => {
    const [loose, tight] = dir === 'up'
      ? [[lo, hi], [hi, lo]] as const
      : [[hi, lo], [lo, hi]] as const;
    const looseItems = judge(cfgOf(path, loose[0]), cfgOf(path, loose[1]));
    assert.deepEqual(paths(looseItems), [path], `${path}:${loose[0]} → ${loose[1]} 应恰好判出这一项放松`);
    assert.equal(looseItems[0].dir, dir);
    assert.ok(looseItems[0].why.length > 0 && !/[*`]/.test(looseItems[0].why), '放松原因要有人话且不写 markdown');
    assert.deepEqual(paths(judge(cfgOf(path, tight[0]), cfgOf(path, tight[1]))), [], `${path}:${tight[0]} → ${tight[1]} 是收紧,不该判放松`);
  });
}

for (const [path, dir] of BOOL_ROWS) {
  test(`② ${path}(${dir === 'off' ? '关掉算松' : '打开算松'}):松的方向被判为放松,紧的方向不判`, () => {
    const loose = dir === 'off' ? [true, false] : [false, true];
    const tight = [loose[1], loose[0]];
    assert.deepEqual(paths(judge(cfgOf(path, loose[0]), cfgOf(path, loose[1]))), [path], `${path}:${loose[0]} → ${loose[1]} 应判放松`);
    assert.deepEqual(paths(judge(cfgOf(path, tight[0]), cfgOf(path, tight[1]))), [], `${path}:${tight[0]} → ${tight[1]} 是收紧,不该判放松`);
  });
}

test('② withdrawal.payoutMode(任何变化都算):两个方向都判放松;没变化不判', () => {
  assert.deepEqual(paths(judge(cfgOf('withdrawal.payoutMode', 'AUTO'), cfgOf('withdrawal.payoutMode', 'MANUAL'))), ['withdrawal.payoutMode']);
  assert.deepEqual(paths(judge(cfgOf('withdrawal.payoutMode', 'MANUAL'), cfgOf('withdrawal.payoutMode', 'AUTO'))), ['withdrawal.payoutMode']);
  assert.deepEqual(paths(judge(cfgOf('withdrawal.payoutMode', 'AUTO'), cfgOf('withdrawal.payoutMode', 'AUTO'))), []);
  // 认不出的值按 AUTO 取有效值:「未设 → AUTO」有效值没变,不算
  assert.deepEqual(paths(judge({}, cfgOf('withdrawal.payoutMode', 'AUTO'))), []);
});

test('② 三方资金闸:上限调高 / 清空覆盖算松,收紧不算;负余额阈值调得更负算松', () => {
  const P = 'providerLimits.elitehubz';
  const cap = `${P}.unanchoredMaxPerTxCents`;
  assert.deepEqual(paths(judge(cfgOf(cap, 30_000), cfgOf(cap, 60_000))), [cap], '单笔上限 300 → 600 是调高');
  assert.deepEqual(paths(judge(cfgOf(cap, 60_000), cfgOf(cap, 30_000))), [], '单笔上限调低是收紧');
  assert.deepEqual(paths(judge(cfgOf(cap, 30_000), {})), [cap], '清空租户覆盖 = 回到平台值,不比任何一个被采纳的租户值更紧');
  assert.deepEqual(paths(judge({}, cfgOf(cap, 30_000))), [], '从没覆盖到设一个上限是收紧');
  const day = `${P}.unanchoredMaxPerDayCents`;
  assert.deepEqual(paths(judge(cfgOf(day, 100_000), cfgOf(day, 300_000))), [day]);
  assert.deepEqual(paths(judge(cfgOf(day, 300_000), cfgOf(day, 100_000))), []);
  const neg = `${P}.negativeBalanceThresholdCents`;
  assert.deepEqual(paths(judge(cfgOf(neg, -1_000), cfgOf(neg, -5_000))), [neg], '阈值从 -$10 调到 -$50:更晚才挂保护 = 松');
  assert.deepEqual(paths(judge(cfgOf(neg, -5_000), cfgOf(neg, -1_000))), [], '阈值调回 -$10 是收紧');
  assert.deepEqual(paths(judge(cfgOf(neg, -1_000), {})), [neg], '清空阈值覆盖算松');
  // 认不出的租户值(取值层不采纳:0 不是合法上限)按「没有覆盖」取有效值 —— 不许被当成 0 = 不限
  assert.deepEqual(paths(judge(cfgOf(cap, 0), cfgOf(cap, 30_000))), [], '被取值层忽略的 0 → 30000 是收紧,不是放松');
  assert.deepEqual(paths(judge(cfgOf(cap, 0), {})), [], '被忽略的 0 → 未设,有效值没变');
  // 供应商键不限于某一家:两份配置里出现的每一家都判
  assert.deepEqual(paths(judge(cfgOf('providerLimits.someOther.unanchoredMaxPerTxCents', 1), cfgOf('providerLimits.someOther.unanchoredMaxPerTxCents', 2))),
    ['providerLimits.someOther.unanchoredMaxPerTxCents']);
});

test('② 审批配置:关总开关 / 调低人数算松;开闸 / 调高人数不算', () => {
  const on = (required: Cfg = {}): Cfg => ({ approvals: { enabled: true, required } });
  const off = (): Cfg => ({ approvals: { enabled: false, required: {} } });
  assert.deepEqual(paths(judge(on(), off())), ['approvals.enabled']);
  assert.deepEqual(paths(judge(on({ 'user.adjust': 2 }), on({ 'user.adjust': 1 }))), ['approvals.required.user.adjust']);
  assert.deepEqual(paths(judge(off(), on())), [], '开闸不是放松');
  assert.deepEqual(paths(judge(on(), on({ 'user.adjust': 5 }))), [], '调高人数不是放松');
  assert.deepEqual(paths(judge(on({ 'user.adjust': 1 }), on({ 'user.adjust': 0 }))), ['approvals.required.user.adjust'], '某一类调成 0(不要审批)是放松');
  // 总开关关着时各类人数怎么改都不相干(有效人数都是 0)
  assert.deepEqual(paths(judge({ approvals: { enabled: false, required: { 'user.adjust': 3 } } }, { approvals: { enabled: false, required: { 'user.adjust': 1 } } })), []);
});

// ── ②′ 固定开启的那一类:总开关关着时调低人数**也要判**(T20;关卡验收 G1 的 N-2)──────
// 它们不读总开关(`requiredFor` 下限 1),所以关着总开关把「六合彩封盘后作废」从 2 人改成 1 人,
// 有效管控真的松了。原来逐类判定整段包在 `if (next.enabled)` 里 → 判不出来 → 审计 `weakened:false`、
// 审批页「近 7 天放松」告警条也看不到,与一次普通配置保存长得一模一样。
// 前置断言防空转:注册表里 `lottery.void` 必须仍是固定开启、`user.adjust` 必须仍不是。
const AO = 'lottery.void';
const NORMAL = 'user.adjust';
const apr = (enabled: boolean, required: Cfg): Cfg => ({ approvals: { enabled, required } });

test("②′ 前置:`lottery.void` 是固定开启、`user.adjust` 不是 —— 下面几条用例全靠这个区分", () => {
  assert.equal(isAlwaysOnAction(AO), true, `前置:${AO} 不再是固定开启,②′ 那几条用例会变成空转`);
  assert.equal(isAlwaysOnAction(NORMAL), false, `前置:${NORMAL} 变成固定开启了,「不误报」那条不再测得到东西`);
  assert.equal(requiredFor(parseApprovalConfig({ enabled: false, required: { [AO]: 2 } }), AO), 2,
    '前置:固定开启的有效人数应不读总开关(关着也是 2)—— 不成立的话这一组判的就不是「有效管控真的松了」');
});

test("②′ 总开关关着:固定开启的那一类调低人数要判出来(路径点名、方向 down)", () => {
  const items = judge(apr(false, { [AO]: 2 }), apr(false, { [AO]: 1 }));
  assert.deepEqual(paths(items), [`approvals.required.${AO}`], '总开关关着 + 六合彩作废 2→1 没被判为放松');
  assert.equal(items[0].dir, 'down');
  assert.equal(items[0].before, 2);
  assert.equal(items[0].after, 1);
  assert.match(items[0].why, /2 人 → 1 人/, '原因要说得出从几人降到几人');
  // 告警条那一行显示的名字(读侧 `weakenedPathLabel` 按同一条路径翻)
  assert.equal(weakenedPathLabel(`approvals.required.${AO}`), '六合彩封盘后作废所需审批人数');
});

test("②′ 总开关关着:固定开启的那一类 3→2 同样判(不是只认掉到 1 那一档)", () => {
  assert.deepEqual(paths(judge(apr(false, { [AO]: 3 }), apr(false, { [AO]: 2 }))), [`approvals.required.${AO}`]);
});

test("②′ 总开关关着:固定开启的那一类没动 → 不报(调高也不报)", () => {
  assert.deepEqual(paths(judge(apr(false, { [AO]: 2 }), apr(false, { [AO]: 2 }))), [], '没动却报了放松');
  assert.deepEqual(paths(judge(apr(false, { [AO]: 1 }), apr(false, { [AO]: 3 }))), [], '调高不是放松');
});

test("②′ 总开关关着:普通动作调低**不许**误报(它的有效人数本来就是 0)", () => {
  assert.deepEqual(paths(judge(apr(false, { [NORMAL]: 2 }), apr(false, { [NORMAL]: 1 }))), [],
    '总开关关着时普通动作的有效人数是 0,报它等于给运营一条假信号');
});

test("②′ 总开关由开变关:只报总开关那一条,不许多报一串逐类调低", () => {
  assert.deepEqual(paths(judge(apr(true, { [NORMAL]: 2, [AO]: 2 }), apr(false, { [NORMAL]: 2, [AO]: 2 }))),
    ['approvals.enabled'], '关总开关时把各类逐条也报了一遍 —— 那已经由总开关那一条表达');
});

test("②′ 总开关由开变关、同时把固定开启的那一类调低 → 两条都报", () => {
  assert.deepEqual(paths(judge(apr(true, { [NORMAL]: 2, [AO]: 2 }), apr(false, { [NORMAL]: 2, [AO]: 1 }))).sort(),
    ['approvals.enabled', `approvals.required.${AO}`].sort());
});

test("②′ 回归:总开关开着时各类调低的判定与改前一致(固定开启的那一类也照旧报)", () => {
  assert.deepEqual(paths(judge(apr(true, { [NORMAL]: 2 }), apr(true, { [NORMAL]: 1 }))), [`approvals.required.${NORMAL}`]);
  assert.deepEqual(paths(judge(apr(true, { [AO]: 2 }), apr(true, { [AO]: 1 }))), [`approvals.required.${AO}`]);
  assert.deepEqual(paths(judge(apr(true, { [NORMAL]: 1 }), apr(true, { [NORMAL]: 2 }))), [], '调高仍然不是放松');
});

// ─────────────────────────────────────────────────────────────────────────────
// ③ 有效值三态
// ─────────────────────────────────────────────────────────────────────────────

test('③ 未设 → 0:变成「不限」算松(默认不是 0 的上限类);默认本来就是不限的,未设 → 0 有效值没变,不算', () => {
  assert.deepEqual(paths(judge({}, cfgOf('gameLimits.maxBetCents', 0))), ['gameLimits.maxBetCents'], '未设(平台默认 $5,000)→ 0(不限)是放松');
  assert.deepEqual(paths(judge({}, cfgOf('gameLimits.maxPayoutCents', 0))), ['gameLimits.maxPayoutCents']);
  assert.deepEqual(paths(judge({}, cfgOf('adjustLimits.maxPerTxCents', 0))), ['adjustLimits.maxPerTxCents']);
  assert.deepEqual(paths(judge({}, cfgOf('deposit.manualCreditMaxUsd', 0))), ['deposit.manualCreditMaxUsd'], '人工入账未设(默认 $1,000)→ 0(不限)是放松');
  // 对照:提现单笔上限的平台默认本来就是 0 = 不限 —— 「未设 → 0」有效值没变
  assert.equal(WITHDRAWAL_DEFAULTS.maxUsd, 0, '前置:提现单笔上限的平台默认应是 0(不限)—— 这条对照用例的前提变了');
  assert.deepEqual(paths(judge({}, cfgOf('withdrawal.maxUsd', 0))), [], '提现单笔上限未设(默认不限)→ 0 有效值没变,不该报放松');
  assert.deepEqual(paths(judge({}, cfgOf('loyalty.referralLifetimeCapCents', 0))), [], '返佣终身封顶未设(= 不限)→ 0 有效值没变');
  // 数 → 0 也是放松
  assert.deepEqual(paths(judge(cfgOf('gameLimits.maxBetCents', 100), cfgOf('gameLimits.maxBetCents', 0))), ['gameLimits.maxBetCents']);
});

test('③ 未设 → 平台默认同值:有效值没变,不算放松(不是「有人动了这个键」就算)', () => {
  const same: [string, number][] = [
    ['gameLimits.maxBetCents', Number(DEFAULT_MAX_BET_CENTS)],
    ['gameLimits.maxPayoutCents', Number(DEFAULT_MAX_PAYOUT_CENTS)],
    ['adjustLimits.maxPerTxCents', Number(DEFAULT_MAX_ADJUST_PER_TX_CENTS)],
    ['deposit.manualCreditMaxUsd', Number(DEFAULT_MANUAL_CREDIT_MAX_CENTS / 100n)],
    ['deposit.minUsd', CTX.platformMinDepositUsd],
    ['withdrawal.cryptoAutoApproveMaxUsd', WITHDRAWAL_DEFAULTS.cryptoAutoApproveMaxUsd],
    ['withdrawal.resetCooldownHours', WITHDRAWAL_DEFAULTS.resetCooldownHours],
    ['risk.largeBet.thresholdUsd', RISK_RULE_DEFAULTS.largeBet.thresholdUsd],
    ['risk.multiAccount.windowDays', RISK_RULE_DEFAULTS.multiAccount.windowDays],
    ['risk.scoring.highThreshold', RISK_RULE_DEFAULTS.scoring.highThreshold],
  ];
  for (const [path, v] of same) {
    assert.deepEqual(paths(judge({}, cfgOf(path, v))), [], `${path}:未设 → ${v}(平台默认同值)有效值没变,不该报放松`);
    assert.deepEqual(paths(judge(cfgOf(path, v), {})), [], `${path}:${v}(平台默认同值)→ 未设 有效值没变,不该报放松`);
  }
  // 开关类同理:未设 = 平台默认(开),显式写成默认值不是放松
  assert.deepEqual(paths(judge({}, cfgOf('checkinEnabled', true))), []);
  assert.deepEqual(paths(judge({}, cfgOf('loyalty.referralEnabled', true))), []);
  assert.deepEqual(paths(judge({}, cfgOf('withdrawal.autoApprove', true))), []);
  assert.deepEqual(paths(judge(cfgOf('checkinEnabled', false), {})), ['checkinEnabled'], '关着 → 未设(= 开)是开始发钱,算松');
});

test('③ null 与空串不许被当成 0:留空 = 回退平台默认,不是「取消上限」', () => {
  // gameLimits:null → 回默认(不是 0)。500000 = 默认;把 null 当 0 会判成「取消上限」
  assert.deepEqual(paths(judge(cfgOf('gameLimits.maxBetCents', Number(DEFAULT_MAX_BET_CENTS)), cfgOf('gameLimits.maxBetCents', null))), [],
    'null 被当成了 0(不限)—— 留空会被误报成取消上限');
  assert.deepEqual(paths(judge(cfgOf('adjustLimits.maxPerTxCents', Number(DEFAULT_MAX_ADJUST_PER_TX_CENTS)), cfgOf('adjustLimits.maxPerTxCents', null))), []);
  // 人工入账:null / 空串 / 数字串 都按「没配 = $1,000」取有效值
  const D = Number(DEFAULT_MANUAL_CREDIT_MAX_CENTS / 100n);
  for (const junk of [null, '', ' ', '500', 'abc', -1]) {
    assert.deepEqual(paths(judge(cfgOf('deposit.manualCreditMaxUsd', D), cfgOf('deposit.manualCreditMaxUsd', junk))), [],
      `manualCreditMaxUsd ${D} → ${JSON.stringify(junk)}:有效值仍是默认 $${D},不该报放松(被当成 0 就会误报)`);
  }
  // 提现规则(`num`):null / 空串回默认
  for (const junk of [null, '', 'x']) {
    assert.deepEqual(paths(judge(cfgOf('withdrawal.cryptoAutoApproveMaxUsd', WITHDRAWAL_DEFAULTS.cryptoAutoApproveMaxUsd),
      cfgOf('withdrawal.cryptoAutoApproveMaxUsd', junk))), [], `cryptoAutoApproveMaxUsd → ${JSON.stringify(junk)} 有效值没变`);
  }
  // 审批人数:null / 空串回默认 1,不是 0(那会静默关掉那一类的闸 —— `pickCount` 那段注释讲的坑)
  const req = (v: unknown): Cfg => ({ approvals: { enabled: true, required: { 'user.adjust': v } } });
  for (const junk of [null, '', 'x']) {
    assert.deepEqual(paths(judge(req(1), req(junk))), [], `required=${JSON.stringify(junk)} 被当成 0 了 —— 审批人数留空会被误判成取消审批`);
  }
  assert.deepEqual(paths(judge(req(2), req(null))), ['approvals.required.user.adjust'], '2 → 留空(默认 1)是调低,要判出来');
});

test('③ 历史特性照实反映:gameLimits 的空串被取值层当成 0(不限)—— 判定跟着取值层走,不比它更宽容', () => {
  // `pickLimitCents` 里 `Number('')` 是 0,所以空串 = 不限(见 fundsGateValues.test.ts ③)。判定按有效值比,
  // 于是空串在这里也是「取消上限」。这条不是在赞同那个特性,而是钉住「判定与闸读同一段取值」:
  // 哪天有人把取值层改成空串回默认,这条会跟着红,提醒把两边的说法一起改。
  assert.deepEqual(paths(judge(cfgOf('gameLimits.maxBetCents', 100_000), cfgOf('gameLimits.maxBetCents', ''))), ['gameLimits.maxBetCents']);
});

test('③ 数 → 未设:按平台默认换算再比,不是按「未设 = 0」', () => {
  // 默认 $5,000。$10,000 → 未设 = 变紧;$1,000 → 未设 = 变松
  assert.deepEqual(paths(judge(cfgOf('gameLimits.maxBetCents', 1_000_000), {})), [], '$10,000 → 未设(默认 $5,000)是收紧');
  assert.deepEqual(paths(judge(cfgOf('gameLimits.maxBetCents', 100_000), {})), ['gameLimits.maxBetCents'], '$1,000 → 未设(默认 $5,000)是放松');
  // 最小充值:平台默认取自上下文($3)
  assert.deepEqual(paths(judge(cfgOf('deposit.minUsd', 5), {})), ['deposit.minUsd'], '最小充值 $5 → 未设(平台 $3)是调低');
  assert.deepEqual(paths(judge(cfgOf('deposit.minUsd', 1), {})), [], '最小充值 $1 → 未设(平台 $3)是调高');
  assert.deepEqual(paths(judge({}, cfgOf('deposit.minUsd', 0))), ['deposit.minUsd'], '未设(平台 $3)→ 0(不设下限)是放松');
  // 旧的平铺键:同一个有效值换个写法不算改动
  assert.deepEqual(paths(judge({ riskLargeBetUnits: 250 }, cfgOf('risk.largeBet.thresholdUsd', 250))), [], '旧平铺键与新键写出同一个有效值,不该报放松');
});

test('③ 0 → 正数:0 = 不限,变成有限值是收紧', () => {
  assert.deepEqual(paths(judge(cfgOf('gameLimits.maxBetCents', 0), cfgOf('gameLimits.maxBetCents', 500))), []);
  assert.deepEqual(paths(judge(cfgOf('deposit.manualCreditMaxUsd', 0), cfgOf('deposit.manualCreditMaxUsd', 500))), []);
  assert.deepEqual(paths(judge(cfgOf('withdrawal.dailyMaxCount', 0), cfgOf('withdrawal.dailyMaxCount', 3))), []);
  // 但「加密自动放行上限」的 0 是「一律人工审核」,是最严的一档,不能按不限算:0 → 50 是放松
  assert.deepEqual(paths(judge(cfgOf('withdrawal.cryptoAutoApproveMaxUsd', 0), cfgOf('withdrawal.cryptoAutoApproveMaxUsd', 50))),
    ['withdrawal.cryptoAutoApproveMaxUsd'], '0 = 一律人工审核;改成 50 是开始自动放行');
  assert.deepEqual(paths(judge(cfgOf('withdrawal.cryptoAutoApproveMaxUsd', 50), cfgOf('withdrawal.cryptoAutoApproveMaxUsd', 0))), []);
});

test('③ 取值算不出来时:两份原始值不同就按放松处理并写明原因;没变就不报', () => {
  // 人工入账上限的取值层(`toMinorUnits`)对三位小数会抛 —— 判定在配置已保存之后才跑,抛出去只会把一次成功的保存变成 500
  const path = 'deposit.manualCreditMaxUsd';
  const items = judge(cfgOf(path, 500), cfgOf(path, 12.345));
  assert.deepEqual(paths(items), [path], '取值抛错时应按放松处理,不是吞掉');
  assert.match(items[0].why, /算不出/, '原因没说是取值算不出');
  assert.deepEqual(paths(judge(cfgOf(path, 12.345), cfgOf(path, 12.345))), [], '两份一样就不该报');
});

test('③ isLooser 的边界:无穷大只在「不限」上出现,与无穷大比不产生假阳性', () => {
  assert.equal(isLooser('up', 100, Infinity), true);
  assert.equal(isLooser('up', Infinity, Infinity), false);
  assert.equal(isLooser('up', Infinity, 100), false);
  assert.equal(isLooser('down', 5, -Infinity), true);
  assert.equal(isLooser('up', 'AUTO', 'MANUAL'), false, '数值方向遇到非数值不许乱判');
  assert.equal(isLooser('any', 'AUTO', 'MANUAL'), true);
  assert.equal(isLooser('any', 'AUTO', 'AUTO'), false);
});

// ─────────────────────────────────────────────────────────────────────────────
// ④ isControlWeakened 与统一判定同口径
// ─────────────────────────────────────────────────────────────────────────────

test('④ isControlWeakened 与统一判定:同一组输入结果一致,且与改前的实现(原文)一致', () => {
  // 改前的实现原文(approvalSpec.ts,T13a 之前)当对拍基准:
  const oldWeakened = (prev: ReturnType<typeof parseApprovalConfig>, next: ReturnType<typeof parseApprovalConfig>) => {
    if (prev.enabled && !next.enabled) return true;
    return APPROVAL_ACTION_KEYS.some((key) => requiredFor(next, key) < requiredFor(prev, key));
  };
  const reqs: unknown[] = [undefined, 0, 1, 2, 3, null, ''];
  const shapes: Cfg[] = [];
  for (const enabled of [true, false]) {
    for (const r1 of reqs) {
      for (const r2 of [undefined, 0, 2]) {
        shapes.push({ enabled, required: { 'user.adjust': r1, 'withdrawal.approve': r2 } });
      }
    }
  }
  assert.ok(shapes.length >= 40, '前置:形状表太小');
  let flagged = 0;
  for (const p of shapes) {
    for (const n of shapes) {
      const prev = parseApprovalConfig(p);
      const next = parseApprovalConfig(n);
      const viaWrapper = isControlWeakened(prev, next);
      const viaUnified = judge({ approvals: p }, { approvals: n }).length > 0;
      const viaSegment = approvalWeakenings(p, n).length > 0;
      assert.equal(viaWrapper, oldWeakened(prev, next), `isControlWeakened 与改前实现不一致:${JSON.stringify(p)} → ${JSON.stringify(n)}`);
      assert.equal(viaUnified, viaWrapper, `统一判定与 isControlWeakened 不一致:${JSON.stringify(p)} → ${JSON.stringify(n)}`);
      assert.equal(viaSegment, viaWrapper);
      if (viaWrapper) flagged++;
    }
  }
  assert.ok(flagged > 100 && flagged < shapes.length * shapes.length, `前置:放松的组合数不合理(${flagged})—— 网格没覆盖到两种结果`);
});

// ─────────────────────────────────────────────────────────────────────────────
// ⑤ 审计标 weakened:diffTenantConfig 标记、排序,截断不丢放松项
// ─────────────────────────────────────────────────────────────────────────────

test('⑤ diffTenantConfig 把放松项标 weakened、其余不标;审计动作名规则不变', () => {
  const before: Cfg = { adjustLimits: { maxPerTxCents: 100_000 }, gameLimits: { maxBetCents: 500_000 }, brandName: 'A' };
  const after: Cfg = { adjustLimits: { maxPerTxCents: 5_000_000 }, gameLimits: { maxBetCents: 100_000 }, brandName: 'B' };
  const weakened = judge(before, after);
  assert.deepEqual(paths(weakened), ['adjustLimits.maxPerTxCents']);
  const changes = diffTenantConfig(before, after, weakened);
  const byPath = new Map(changes.map((c) => [c.path, c]));
  assert.equal(byPath.get('adjustLimits.maxPerTxCents')?.weakened, true, '调高的调额上限没标 weakened');
  assert.equal(byPath.get('gameLimits.maxBetCents')?.weakened, false, '收紧的投注上限被标了 weakened');
  assert.equal(byPath.get('brandName')?.weakened, false, '无关改动被标了 weakened');
  assert.equal(auditActionFor(changes), 'tenant.limits.update');
  // 不传判定结果 = 没有放松项(标记只来自判定,不是 diff 自己猜的)
  assert.ok(diffTenantConfig(before, after).every((c) => c.weakened === false));
});

test('⑤ 风控规则的改动现在也是资金闸:动作名走 tenant.limits.update、标记随判定', () => {
  const changes = diffTenantConfig(
    cfgOf('risk.largeBet.enabled', true), cfgOf('risk.largeBet.enabled', false),
    judge(cfgOf('risk.largeBet.enabled', true), cfgOf('risk.largeBet.enabled', false)),
  );
  assert.equal(changes[0].gate, true);
  assert.equal(changes[0].weakened, true);
  assert.equal(changes[0].label, '大额投注告警开关', '风控规则的改动读起来还是原始路径');
  assert.equal(auditActionFor(changes), 'tenant.limits.update');
});

test('⑤ 截断:放松项排在 41 条之后也不被截掉,判定读的是完整差异', () => {
  // 造 45 条**不放松**的资金闸改动(全部往紧的方向改)+ 1 条放松,放松项按路径排序排在最后(`withdrawal.whitelistOnly`)。
  // 不给放松项优先权的话,它会落在第 46 位、被 `slice(0, 40)` 截掉 —— 而判定本身(读完整配置)仍然判得出来,
  // 所以「审计里少了这一条」是排序的责任,「判没判出来」是判定的责任,两者分开验。
  const before: Cfg = {};
  const after: Cfg = {};
  let tightCount = 0;
  for (const [path, dir, lo, hi] of NUM_ROWS) {
    put(before, path, dir === 'up' ? hi : lo);
    put(after, path, dir === 'up' ? lo : hi);
    tightCount++;
  }
  for (const [path, dir] of BOOL_ROWS) {
    if (path === 'withdrawal.whitelistOnly') continue;
    put(before, path, dir === 'off' ? false : true);
    put(after, path, dir === 'off' ? true : false);
    tightCount++;
  }
  put(before, 'withdrawal.whitelistOnly', true);
  put(after, 'withdrawal.whitelistOnly', false); // 唯一的放松
  assert.ok(tightCount > 40, `前置:收紧的改动只有 ${tightCount} 条,不足以触发截断`);

  const weakened = judge(before, after);
  assert.deepEqual(paths(weakened), ['withdrawal.whitelistOnly'], '判定应恰好只判出那一条放松(其余都是收紧)');
  const changes = diffTenantConfig(before, after, weakened);
  assert.ok(changes.length <= 40, `没有截断:${changes.length} 条`);
  const hit = changes.find((c) => c.path === 'withdrawal.whitelistOnly');
  assert.ok(hit, '放松项被截掉了 —— 审计里只剩一堆收紧的改动,看不出谁放松了什么');
  assert.equal(hit.weakened, true);
  assert.equal(changes[0].path, 'withdrawal.whitelistOnly', '放松项没有排在最前');
});

// ─────────────────────────────────────────────────────────────────────────────
// ⑥ 接线(纪律 ②⁗):纯函数写对、接错地方,故障形态一模一样 —— 逐处各钉一条
// ─────────────────────────────────────────────────────────────────────────────

test('⑥ isControlWeakened 内部调用审批配置那一段判定(approvalWeakenings),没有自己另写一套', () => {
  const spec = code(read('src/lib/approvalSpec.ts'));
  const body = regionFrom(spec, 'export function isControlWeakened(', '\n}', 'isControlWeakened 函数体');
  assert.match(body, /approvalWeakenings\(/, 'isControlWeakened 不再调统一判定的审批那一段');
  assert.doesNotMatch(body, /requiredFor\(|\.enabled/, 'isControlWeakened 里又自己写了一套判据');
});

test('⑥ 统一判定 weakenedControls 把审批配置那一段并进来(与 isControlWeakened 同一个函数)', () => {
  const src = code(read('src/lib/controlWeakening.ts'));
  const body = regionFrom(src, 'export function weakenedControls(', '\n}\n', 'weakenedControls 函数体');
  assert.match(body, /approvalWeakenings\(b\.approvals, a\.approvals\)/, '统一判定没把审批配置那一段并进来');
});

test('⑥ PUT /api/admin/approvals/config 的 weakened 来自统一判定,并带 weakenedPaths', () => {
  const route = code(read('src/app/api/admin/approvals/config/route.ts'));
  // 2026-09-19(T13b):这条路由改成调**统一判定** `weakenedControls`(它内部调 `approvalWeakenings` 那一段),
  // 因为它现在还要按叶子路径拆分与转审批。原来钉的是「调了 `approvalWeakenings(prev, next)`」——
  // 那是实现细节,换一个更上层、口径相同的入口就红,而行为一点没变。断言意图不变:
  // 判定必须来自那一份口径(不许在路由里另判一套)、`weakened` 与 `weakenedPaths` 由判定结果给出。
  assert.match(route, /weakenedControls\(before, nextCfg,/, '路由没调统一的放松判定(审批配置那一段在它里面)');
  assert.match(route, /const weakenedItems = appliedWeakened/, 'weakened 不是由判定结果给出的');
  assert.match(route, /weakened: weakenedItems\.length > 0,/, 'weakened 不是由判定结果给出的');
  assert.match(route, /weakenedPaths: weakenedItems\.map\(\(w\) => w\.path\),/, '审计里没写 weakenedPaths');
});

test('⑥ PUT /api/admin/tenant:用完整的改前 / 改后配置判放松,先于 diff,结果传进 diffTenantConfig 并写进审计 metadata', () => {
  const route = code(read('src/app/api/admin/tenant/route.ts'));
  // 2026-09-19(T13b):判定**搬进了行锁内**(要按叶子路径拆开、把放松项还原成改前值再落库),
  // 所以第二个参数从锁外的 `afterConfig` 换成锁内那份 `nextCfg`;审计里记的是**真正生效了的**
  // 那几条(`appliedWeakened`)—— 转审批的已经被还原,不在这次改动里。断言意图不变:
  // 判定喂的仍是**完整的两份配置**(不是截断后的清单)、仍先于 `diffTenantConfig`、结果仍进审计。
  const judgeAt = route.indexOf('weakenedControls(before, nextCfg,');
  const diffAt = route.indexOf('diffTenantConfig(before, afterConfig, weakened)');
  assert.ok(judgeAt > 0, '路由没有调放松判定(且必须喂完整的 before / nextCfg,不是截断后的清单)');
  assert.ok(diffAt > 0, 'diffTenantConfig 没收到放松判定结果 —— 审计里 weakened 永远是 false');
  assert.ok(judgeAt < diffAt, '放松判定必须先于 diffTenantConfig(它会截断)');
  assert.match(route, /platformMinDepositUsd: platformDefaultMinDepositUsd\(\)/, '最小充值金额的平台默认没喂给判定(未设的有效值会算错)');
  assert.match(route, /const weakened = appliedWeakened;/, '审计记的不是「真正生效了的那几条放松」—— 转审批的那几项会被误记成已生效');
  assert.match(route, /\.\.\.\(weakened\.length > 0 \? \{ weakened: true, weakenedPaths: weakened\.map\(\(w\) => w\.path\) \} : \{\}\)/,
    '有放松项时审计 metadata 没写 weakened / weakenedPaths');
  // 改前快照仍取自行锁内(与 configAudit.test.ts ⑧ 同一条,这里只确认判定读的就是那份 `before`)
  assert.match(route, /before = structuredClone\(cfg\)/, '改前快照不在行锁内取了');
});

test('⑥ 放松判定文件是纯的:只引 configAudit / approvalSpec 两个纯模块,不引 server-only / prisma,不读 env 与时钟', () => {
  const src = read('src/lib/controlWeakening.ts');
  const froms = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
  assert.ok(froms.length >= 2, '前置:没解析出 import 来源');
  assert.deepEqual([...new Set(froms)].sort(), ['./approvalSpec', './configAudit'], `放松判定引了别的东西:${froms.join(', ')}`);
  assert.doesNotMatch(code(src), /server-only|process\.env|Date\.now|new Date\(/, '放松判定读了 env 或时钟,或引了 server-only');
});
