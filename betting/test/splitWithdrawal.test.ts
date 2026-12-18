import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom, fnBody } from './sliceAt';
import { repoFiles } from './scanFiles';
import { stripComments } from './riskFlagWriteScan';
import {
  SPLIT_COUNTED_STATUSES, SPLIT_MIN_COUNT_FLOOR, SPLIT_MIN_COUNT_CEIL, SPLIT_WINDOW_HOURS_FLOOR, SPLIT_WINDOW_HOURS_CEIL,
  countsTowardSplit, judgeSplitWithdrawal, splitWindowStart, splitWithdrawalCount,
  type SplitWithdrawalRow, type SplitWithdrawalRule,
} from '../src/lib/splitWithdrawalSpec';
import { RISK_RULE_DEFAULTS, resolveRiskRules } from '../src/lib/riskRulesSpec';
import {
  RISK_TYPE_LABELS, RISK_CASE_KIND, riskTypeLabel, isBehaviorFlagType,
} from '../src/lib/riskTypeLabels';
import { RISK_DETAIL_FIELDS, renderRiskDetail } from '../src/lib/riskDetailSpec';
import { moneyGateOf } from '../src/lib/configAudit';
import { WITHDRAWAL_CHECK_LABELS } from '../src/lib/withdrawalRiskVerdict';

// ═════════════════════════════════════════════════════════════════════════════
// 拆单检测(第四条提现风控规则)· 战役「风控与审计整改」批 5 · T52
// PRD `docs/prd/2026-09-20-withdrawal-address-controls.md` §3.3 · §4 拆单 / 类型 / 判定位置 / 后台页
// ═════════════════════════════════════════════════════════════════════════════
//
// 判定口径在纯层 `splitWithdrawalSpec.ts` —— **喂真实形状进去跑**(纪律 ②ˣ),不 grep 源码;
// 源码守卫只钉「接线」与「登记」,而且**逐处各一条**(纪律 ②⁷):漏一处红,不合并成「至少一处」。
// 端到端(建单 → 第 5 笔转人工 → 案件只有一个 → 提现审核页原因含「拆单」)在 `scripts/e2e-split-withdrawal.ts`。

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const RISK = stripComments(read('src/lib/risk.ts'));

// ── 一、判定口径(纯函数,喂真实数据形状)──────────────────────────────────────

const H = 3_600_000;
const NOW = new Date('2026-09-21T12:00:00.000Z');
const RULE: SplitWithdrawalRule = { enabled: true, minCount: 5, windowHours: 24 };
const CUR = 'wd_current';

/** 距 NOW 若干毫秒前建的一笔提现(状态默认待审)。 */
const ago = (id: string, ms: number, status = 'PENDING'): SplitWithdrawalRow => ({ id, status, createdAt: new Date(NOW.getTime() - ms) });
/** 本笔:刚建单(几毫秒前),待审。 */
const current = (): SplitWithdrawalRow => ago(CUR, 5);
/** 窗口内已经有 n 笔待审的旧单(相隔一小时,都在窗口内)。 */
const prior = (n: number, status = 'PENDING'): SplitWithdrawalRow[] => Array.from({ length: n }, (_, i) => ago(`wd_${i}`, (i + 1) * H, status));
const judge = (rows: SplitWithdrawalRow[], rule: SplitWithdrawalRule = RULE, currentId: string | null = CUR) =>
  judgeSplitWithdrawal({ rule, rows, now: NOW, currentId });

test('前置:默认值就是 PRD 定的「开 · 5 笔 · 24 小时」(用例在测的世界没变)', () => {
  assert.deepEqual(RISK_RULE_DEFAULTS.splitWithdrawal, { enabled: true, minCount: 5, windowHours: 24 });
  assert.deepEqual([...SPLIT_COUNTED_STATUSES], ['PENDING', 'PROCESSING', 'COMPLETED']);
});

test('① 边界:24 小时内第 4 笔(含本笔)不命中,第 5 笔命中 —— 前 4 笔不受影响', () => {
  // 4 笔 = 3 笔旧单 + 本笔;5 笔 = 4 笔旧单 + 本笔。两组之间只差一笔旧单,证伪 `>=` 改 `>` 时这一笔就是差异。
  assert.equal(judge([...prior(3), current()]).hit, false, '第 4 笔(含本笔)不该转人工');
  const v = judge([...prior(4), current()]);
  assert.equal(v.hit, true, '第 5 笔(含本笔)起要转人工');
  if (v.hit) assert.deepEqual({ count: v.count, minCount: v.minCount, windowHours: v.windowHours }, { count: 5, minCount: 5, windowHours: 24 });
  // 第 6 笔仍命中(不是「恰好 5 才命中」)
  assert.equal(judge([...prior(5), current()]).hit, true);
});

test('② 含本笔:本笔恰好算一笔 —— 行里有它不重复数,行里没有它(读不到 / 时钟越界)也补上', () => {
  // 行里带着本笔:4 笔旧单 + 本笔 = 5,不是 6。
  const withCurrent = splitWithdrawalCount({ rows: [...prior(4), current()], now: NOW, windowHours: 24, currentId: CUR });
  assert.equal(withCurrent, 5, '「含本笔」不对:4 笔旧单 + 本笔应恰好是 5 —— 少了 = 判成了不含本笔,多了 = 本笔被数了两次(行里一次 + 补一次)');
  // 行里没有本笔(读不到):4 笔旧单 + 补的本笔 = 5,不是 4 —— 不含本笔的形态在这里少数一笔。
  const missing = splitWithdrawalCount({ rows: prior(4), now: NOW, windowHours: 24, currentId: CUR });
  assert.equal(missing, 5, '「含本笔」不对:行里没有本笔时也要补上(4 笔旧单 + 本笔 = 5)—— 少了 = 判成了不含本笔,第 5 笔会被数成第 4 笔而放行');
  assert.equal(judge(prior(4)).hit, true);
  // 本笔的写库时间戳比调用方的 now 还晚几秒(库时钟比应用快):窗口上界不含它,但它仍是本笔。
  const skewed: SplitWithdrawalRow = { id: CUR, status: 'PENDING', createdAt: new Date(NOW.getTime() + 3000) };
  assert.equal(splitWithdrawalCount({ rows: [...prior(4), skewed], now: NOW, windowHours: 24, currentId: CUR }), 5, '写库时钟越过 now 的本笔被排除了');
  // 不给 currentId(只有测试直调):不含本笔,只数行里的 —— 这是判定函数的合同,不是漏洞(生产路径恒传本笔单号,见下方接线守卫)。
  assert.equal(splitWithdrawalCount({ rows: prior(4), now: NOW, windowHours: 24 }), 4);
});

test('③ 窗口:下界含、上界不含,窗口外的不计', () => {
  // 恰在 now − 24h:算(下界含)。多 1 毫秒前:不算。
  const atEdge = ago('edge', 24 * H);
  const justOut = ago('out', 24 * H + 1);
  assert.equal(countsTowardSplit(atEdge, NOW, 24), true, '恰在窗口下界的那一笔不算数 —— 下界该是含的');
  assert.equal(countsTowardSplit(justOut, NOW, 24), false, '早于窗口 1 毫秒的还被数进来了');
  // 上界不含:与 now 同一毫秒及之后建的别的提现不进本次判定。
  assert.equal(countsTowardSplit(ago('now', 0), NOW, 24), false, '上界该是不含的');
  // 用例要能显出差异:3 笔窗内 + 2 笔窗外 + 本笔 = 4 → 不命中;把窗外那 2 笔换成窗内 → 命中。
  const outside = [ago('o1', 25 * H), ago('o2', 48 * H)];
  assert.equal(judge([...prior(3), ...outside, current()]).hit, false, '窗口外的提现被数进来了');
  assert.equal(judge([...prior(5), current()]).hit, true);
});

test('④ 失败 / 取消 / 驳回的提现不计(驳回落成 CANCELLED),待审 / 打款中 / 已完成都计', () => {
  // 4 笔旧单里 1 笔是失败的:算下来只有 3 笔 + 本笔 = 4 → 不命中。全算的话是 5 → 命中(显出差异)。
  for (const dead of ['FAILED', 'CANCELLED']) {
    const rows = [...prior(3), ago('dead', 2 * H, dead), current()];
    assert.equal(judge(rows).hit, false, `${dead} 的提现被算进了拆单笔数`);
  }
  // 三种「还活着」的状态各自都算(换任意一种都命中):
  for (const alive of ['PENDING', 'PROCESSING', 'COMPLETED']) {
    const rows = [...prior(3), ago('alive', 2 * H, alive), current()];
    assert.equal(judge(rows).hit, true, `${alive} 的提现没被算进拆单笔数`);
  }
  // 未知状态不算(集合以代码里的登记为准,不是「不是 FAILED 就算」)
  assert.equal(countsTowardSplit(ago('x', H, 'WHATEVER'), NOW, 24), false);
});

test('⑤ 关着不判:enabled = false → 任何笔数都不命中', () => {
  assert.equal(judge([...prior(30), current()], { ...RULE, enabled: false }).hit, false);
  assert.equal(judge([...prior(30), current()]).hit, true, '同一批数据规则开着必须命中(证明上面那条不是空转)');
});

test('⑥ 阈值 / 窗口可调且生效', () => {
  // 阈值 3:2 笔旧单 + 本笔 = 3 → 命中;阈值 5 时同一批数据不命中。
  const rows = [...prior(2), current()];
  assert.equal(judge(rows, { ...RULE, minCount: 3 }).hit, true);
  assert.equal(judge(rows, RULE).hit, false);
  // 窗口 1 小时:旧单相隔一小时以上,只剩最近那笔(H*1 恰在下界,算)+ 本笔。
  const spread = [...prior(4), current()];
  assert.equal(judge(spread, { ...RULE, windowHours: 1 }).hit, false, '窗口调成 1 小时后旧单仍被数进来');
  assert.equal(judge(spread, { ...RULE, windowHours: 24 }).hit, true);
  // 窗口越大数得越多:把 windowHours 拉到 168 时 3 天前的也进来
  const old = [ago('d3', 72 * H), ago('d4', 80 * H), ago('d5', 90 * H), ago('d6', 100 * H)];
  assert.equal(judge([...old, current()], { ...RULE, windowHours: 24 }).hit, false);
  assert.equal(judge([...old, current()], { ...RULE, windowHours: 168 }).hit, true);
});

test('⑦ 下界函数只有一份:查询与判定共用 splitWindowStart', () => {
  assert.equal(splitWindowStart(NOW, 24).getTime(), NOW.getTime() - 24 * H);
  assert.equal(splitWindowStart(NOW, 168).getTime(), NOW.getTime() - 168 * H);
});

test('⑧ 「被拒的尝试不留提现单」不进计数:计数只看提现行,没建单就没有行', () => {
  // 冷静期 / 黑名单 / 额度拒绝都发生在建单之前,库里没有对应的行 —— 纯层按行数,被拒的尝试自然不在其中。
  // (端到端的对应断言在 e2e-split-withdrawal:先被额度拒 4 次,再成功 4 笔,第 4 笔仍不命中。)
  const successfulOnly = [...prior(3), current()];
  assert.equal(judge(successfulOnly).hit, false);
  // 构造一个「如果拒绝的尝试也算」的对照:再加 3 条本不该存在的行会让它命中 —— 说明上面的 false 取决于「没有这些行」。
  assert.equal(judge([...successfulOnly, ago('rej1', 3 * H), ago('rej2', 4 * H)]).hit, true);
});

// ── 二、读侧夹值(resolveRiskRules)与写侧 zod 同一组数 ───────────────────────────

test('⑨ resolveRiskRules:默认 / 夹值(笔数下限 2、窗口 1–168)/ 脏值回默认', () => {
  const r = (v: unknown) => resolveRiskRules({ risk: { splitWithdrawal: v } }).splitWithdrawal;
  assert.deepEqual(resolveRiskRules({}).splitWithdrawal, { enabled: true, minCount: 5, windowHours: 24 });
  assert.deepEqual(resolveRiskRules(null).splitWithdrawal, { enabled: true, minCount: 5, windowHours: 24 });
  assert.equal(r({ minCount: 1 }).minCount, SPLIT_MIN_COUNT_FLOOR, '笔数下限没夹到 2');
  assert.equal(r({ minCount: 0 }).minCount, SPLIT_MIN_COUNT_FLOOR);
  assert.equal(r({ minCount: 99999 }).minCount, SPLIT_MIN_COUNT_CEIL);
  assert.equal(r({ windowHours: 0 }).windowHours, SPLIT_WINDOW_HOURS_FLOOR);
  assert.equal(r({ windowHours: 100000 }).windowHours, SPLIT_WINDOW_HOURS_CEIL);
  assert.equal(r({ windowHours: 168 }).windowHours, 168);
  assert.equal(r({ minCount: 7.4, windowHours: 36.6 }).minCount, 7, '小数要取整');
  assert.equal(r({ minCount: 7.4, windowHours: 36.6 }).windowHours, 37);
  assert.equal(r({ enabled: false }).enabled, false, '显式关闭没被读到');
  // 脏值(字符串 / 负数 / null)回默认,不静默变成别的数
  assert.deepEqual(r({ enabled: 'yes', minCount: '3', windowHours: -5 }), { enabled: true, minCount: 5, windowHours: 24 });
  assert.deepEqual(r(null), { enabled: true, minCount: 5, windowHours: 24 });
});

test('⑩ zod 的上下限与读侧夹值是同一组常量(zod 放行的值不会被读侧悄悄改成别的数)', () => {
  const route = stripComments(read('src/app/api/admin/tenant/route.ts'));
  const line = route.split('\n').find((l) => /^\s+splitWithdrawal: z\.object\(/.test(l));
  assert.ok(line, 'PUT 的 zod 里没有 risk.splitWithdrawal 整组 —— 运营在风控规则页改了会被静默丢弃');
  assert.match(line, /minCount: z\.number\(\)\.int\(\)\.min\(SPLIT_MIN_COUNT_FLOOR\)\.max\(SPLIT_MIN_COUNT_CEIL\)/, 'minCount 的 zod 上下限不是纯层那组常量');
  assert.match(line, /windowHours: z\.number\(\)\.int\(\)\.min\(SPLIT_WINDOW_HOURS_FLOOR\)\.max\(SPLIT_WINDOW_HOURS_CEIL\)/, 'windowHours 的 zod 上下限不是纯层那组常量');
  assert.match(line, /enabled: z\.boolean\(\)/);
  // 读侧夹值同样引用这四个常量(各写一遍数字的话,两边迟早漂开)
  const spec = stripComments(read('src/lib/riskRulesSpec.ts'));
  for (const c of ['SPLIT_MIN_COUNT_FLOOR', 'SPLIT_MIN_COUNT_CEIL', 'SPLIT_WINDOW_HOURS_FLOOR', 'SPLIT_WINDOW_HOURS_CEIL']) {
    assert.ok(spec.includes(c), `riskRulesSpec 的夹值没引用 ${c}`);
  }
});

// ── 三、类型登记:五处联动,逐处各一条(漏一处红)─────────────────────────────────

test('登记 ① RISK_TYPE_LABELS:有 split_withdrawal,名字带「拆单」(运营在提现审核页读到的转人工原因)', () => {
  assert.ok(Object.prototype.hasOwnProperty.call(RISK_TYPE_LABELS, 'split_withdrawal'), 'RISK_TYPE_LABELS 没登记 split_withdrawal');
  assert.match(riskTypeLabel('split_withdrawal'), /拆单/);
});

test('登记 ② RISK_CASE_KIND:split_withdrawal 是行为型(走案件累加,重复命中不刷屏)', () => {
  assert.equal(RISK_CASE_KIND.split_withdrawal, 'behavior', '拆单被登记成了事件型 —— 每次命中都新开一行,同一个玩家的告警页被刷屏');
  assert.equal(isBehaviorFlagType('split_withdrawal'), true);
});

test('登记 ③ riskDetailSpec:详情字段登记了 count / minCount / windowHours,且渲染读得懂「N 笔 / M 小时」', () => {
  const keys = RISK_DETAIL_FIELDS.split_withdrawal.map((f) => f.key);
  for (const k of ['count', 'minCount', 'windowHours']) assert.ok(keys.includes(k), `split_withdrawal 的详情字段没登记 ${k}`);
  assert.ok(RISK_DETAIL_FIELDS.split_withdrawal.some((f) => f.lead), 'split_withdrawal 没有 lead 字段 —— 告警页格子里会是「—」');
  // 喂 `evaluateWithdrawalRisk` 真实写入的 detail 形状
  const v = renderRiskDetail('split_withdrawal', { count: 5, minCount: 5, windowHours: 24, withdrawalId: 'tx_9' }, { dateTime: (s) => s });
  assert.match(v.lead, /窗口内提现笔数\(含本笔\) 5/);
  assert.match(v.lead, /统计窗口\(小时\) 24/);
  assert.ok(v.rows.some((r) => r.label === '转人工阈值(笔)' && r.value === '5'), '阈值没进展开区');
  assert.ok(v.rows.some((r) => r.label === '提现单号' && r.value === 'tx_9'), '提现单号没进展开区');
});

test('登记 ④ RiskRules 类型 + 默认值:splitWithdrawal 三个叶子齐全', () => {
  assert.deepEqual(Object.keys(RISK_RULE_DEFAULTS.splitWithdrawal).sort(), ['enabled', 'minCount', 'windowHours']);
  const iface = regionFrom(read('src/lib/riskRulesSpec.ts'), 'export interface RiskRules {', '\n}', 'RiskRules 类型');
  assert.match(iface, /^\s{2}splitWithdrawal: \{ enabled: boolean; minCount: number; windowHours: number \};/m, 'RiskRules 类型里没有 splitWithdrawal 这一组');
});

test('登记 ⑤ RISK_LEAVES(放松方向):三个叶子逐个登记,方向 enabled 关 = 放松 · minCount 调大 = 放松 · windowHours 调小 = 放松', () => {
  assert.equal(moneyGateOf('risk.splitWithdrawal.enabled')?.dir, 'off', '开关关掉该算放松');
  assert.equal(moneyGateOf('risk.splitWithdrawal.minCount')?.dir, 'up', '笔数阈值调大该算放松');
  assert.equal(moneyGateOf('risk.splitWithdrawal.windowHours')?.dir, 'down', '回看窗口调短该算放松');
});

test('登记 ⑥ withdrawal_rules 的中文标签点名「拆单」(运营在提现审核页看到的转人工原因)', () => {
  assert.match(WITHDRAWAL_CHECK_LABELS.withdrawal_rules, /拆单/);
});

test('登记 ⑦ 后台「风控规则」页本地 `interface Rules`(手抄的第二份)与 RiskRules 同步:键 / merge / 表单三处各一条', () => {
  const form = stripComments(read('src/app/admin/risk/RiskRulesForm.tsx'));
  const iface = regionFrom(form, 'interface Rules {', '\n}', 'RiskRulesForm 本地 Rules 接口');
  const keys = [...iface.matchAll(/^\s{2}(\w+):/gm)].map((m) => m[1]);
  assert.ok(keys.length >= 11, `没解析出 Rules 的键(只找到 ${keys.length} 个)—— 守卫在空转`);
  // 双向:表单接口里的每个键都在 RiskRules 里,RiskRules 的每个键也都在表单接口里(漏改不报错、只是不显示)
  assert.deepEqual([...keys].sort(), Object.keys(RISK_RULE_DEFAULTS).sort(), '风控规则表单的本地 Rules 接口与 RiskRules 的键对不上');
  assert.match(iface, /^\s{2}splitWithdrawal: \{ enabled: boolean; minCount: number; windowHours: number \};/m, '表单本地接口里的 splitWithdrawal 形状不对');
  // merge:回填时每个键都合并默认值(少了它,老租户配置里没写这一组就 undefined,页面白屏)
  const merge = regionFrom(form, 'function merge(raw: unknown): Rules {', '\n}\n', 'RiskRulesForm merge');
  assert.match(merge, /splitWithdrawal: \{ \.\.\.DEFAULTS\.splitWithdrawal, \.\.\.\(r\.splitWithdrawal \?\? \{\}\) \},/, 'merge 里没有拆单这一组');
  // 表单:有开关 + 两个输入,且都绑到 splitWithdrawal
  assert.match(form, /checked=\{rules\.splitWithdrawal\.enabled\}/, '页面上没有拆单的开关');
  assert.match(form, /value=\{rules\.splitWithdrawal\.minCount\}/, '页面上没有拆单的笔数输入');
  assert.match(form, /value=\{rules\.splitWithdrawal\.windowHours\}/, '页面上没有拆单的窗口输入');
});

// ── 四、接线:判定只在 evaluateWithdrawalRisk,查询带租户与玩家,口径不另写一份 ───────

/** evaluateWithdrawalRisk 整个函数体。 */
const EVAL_FN = regionFrom(RISK, 'export async function evaluateWithdrawalRisk(', 'export interface PassThroughDeductions', 'evaluateWithdrawalRisk');

test('接线 ① 拆单只出现在 evaluateWithdrawalRisk(转人工,不硬挡):调判定函数 + 命中登记 split_withdrawal', () => {
  assert.match(EVAL_FN, /judgeSplitWithdrawal\(\{/, 'evaluateWithdrawalRisk 里没有调拆单判定');
  assert.match(EVAL_FN, /type: 'split_withdrawal', severity: 'MEDIUM',/, '拆单命中没有落 split_withdrawal / MEDIUM');
  assert.match(EVAL_FN, /if \(rules\.splitWithdrawal\.enabled\) \{/, '拆单不看 rules.splitWithdrawal.enabled');
});

test('接线 ② 拆单不进 assertWithdrawalLimits(那里是硬挡,提现会被拒绝)—— 全仓只有 risk.ts 调拆单判定', () => {
  const wd = stripComments(read('src/lib/withdrawals.ts'));
  const limits = fnBody(wd, 'assertWithdrawalLimits', '拆单判定位置');
  assert.doesNotMatch(limits, /splitWithdrawal|judgeSplitWithdrawal|split_withdrawal/, '拆单被挪进了 assertWithdrawalLimits —— 那是硬挡,玩家会被拒绝而不是转人工');
  const callers = repoFiles(/^src\/.*\.tsx?$/).filter((f) => {
    if (f === 'src/lib/splitWithdrawalSpec.ts') return false;
    return /\bjudgeSplitWithdrawal\(/.test(stripComments(read(f)));
  });
  assert.deepEqual(callers, ['src/lib/risk.ts'], `拆单判定只许在 risk.ts 里调,现在还有:${callers.join(', ')}`);
});

test('接线 ③ 查询带租户与玩家、只取提现行;窗口下界用纯层那一个函数;不另写状态集合', () => {
  const q = regionFrom(EVAL_FN, 'if (rules.splitWithdrawal.enabled) {', 'if (v.hit) {', '拆单读提现行的那段');
  assert.match(q, /tenantId: args\.tenant\.id, userId: args\.userId, type: 'WITHDRAWAL'/, '拆单查询没同时带租户 + 玩家 + 只取提现');
  assert.match(q, /splitWindowStart\(now, rules\.splitWithdrawal\.windowHours\)/, '窗口下界不是纯层那个函数');
  assert.doesNotMatch(q, /'FAILED'|'CANCELLED'|status: \{ in/, '查询里另写了一份状态集合 —— 状态口径只许在纯层');
  assert.match(q, /judgeSplitWithdrawal\(\{ rule: rules\.splitWithdrawal, rows, now, currentId: args\.withdrawalId \?\? null \}\)/, '判定没把本笔单号交给纯层 —— 「含本笔」就靠库里恰好读得到');
});

test('接线 ④ 提现接口那一段:拆单是 withdrawal_rules 的又一条命中项,传本笔单号,不新增必须到场项', () => {
  const route = stripComments(read('src/app/api/wallet/withdraw/route.ts'));
  assert.match(route, /evaluateWithdrawalRisk\(\{ tenant, userId: user\.id, currency: ACCOUNT_CURRENCY, amount: usdCents, withdrawalId: txRow\.id \}\)/, '提现接口没把本笔单号传给 evaluateWithdrawalRisk');
  // 必须到场清单没变(拆单不新增一项)
  const verdict = read('src/lib/withdrawalRiskVerdict.ts');
  assert.match(verdict, /REQUIRED_WITHDRAWAL_CHECKS = \['withdrawal_rules', 'promo_review', 'high_risk_band', 'multi_account'\] as const;/, '必须到场清单变了 —— 拆单不该新增一项');
});

test('接线 ⑤ 通知文案不写 markdown 记号(站内信不解析它)', () => {
  const note = regionFrom(EVAL_FN, "type: 'split_withdrawal'", 'notifyNote:', '拆单命中');
  assert.ok(note.length > 20);
  const line = EVAL_FN.split('\n').find((l) => l.includes('疑似拆单提现'));
  assert.ok(line, '找不到拆单的通知文案');
  assert.doesNotMatch(line, /\*\*/, '拆单通知文案里有 markdown 记号');
});
