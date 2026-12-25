import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import { repoFiles } from './scanFiles';
import { parseFundsPage, dateRangeToUtc, mergeFetchSize, FUNDS_PAGE_MAX } from '../src/lib/fundsListSpec';
import { overManualCreditLimit, manualCreditLimits } from '../src/lib/manualCredit';
import { withdrawalConfig } from '../src/lib/withdrawalsConfigShim';
import { WITHDRAWAL_DEFAULTS } from '../src/lib/withdrawalConfigSpec';
import { FROZEN_WITHDRAWAL_STATUSES, FROZEN_WITHDRAWAL_LABEL } from '../src/lib/withdrawNotice';
import { STATUS_TAGS } from '../src/components/admin';
import { solvencyVerdict, totalLiabilityCents } from '../src/lib/solvencySpec';

const read = (p: string) => readFileSync(p, 'utf8');
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');

// ── ① 提现幂等键 ────────────────────────────────────────────────────────────
//
// 服务端有 `@@unique(tenantId, idempotencyKey)`,撞了就回「请勿重复提交」——
// 机制是真的。而客户端**每次提交都现生成一个新 UUID**,新值永远不会撞已有的值,
// 所以那道唯一约束**一次都没触发过**。两个标签页、超时重发、点两下,都是两笔真实提现。
// 同一个仓库里有做对的先例:后台调额的 opRef 在**弹窗打开时**生成并固定。
test('提现的幂等键不在提交函数里生成', () => {
  // 2026-12-24 勘误(v2-features T08):提交流程从 `WithdrawForm.tsx` 搬进新旧两页共用的 `withdrawFlow.ts`,
  // 挂载后备钥匙的那一句在它的 React 壳 `useWithdraw.ts`。守的三件事不变;「拒绝 / 断网不换、成功才换」由
  // `test/withdrawFlow.test.ts` 真跑一遍。
  const src = strip(read('src/components/wallet/withdrawFlow.ts'));
  const body = regionFrom(src, 'async submit()', "if (live) f.set(settle(r))", '幂等键守卫');
  assert.ok(body.length > 200, '切出来的片段太短,守卫在空转');
  // 2026-09-15 勘误:生成幂等键的调用从 `crypto.randomUUID()` 改成了 `randomId()`
  // (演示环境 http 下 `crypto.randomUUID` 不存在,裸调用会让整页崩溃,见 `randomId.ts`
  // 顶部注释)——本条断言原来钉的是「不许再出现 randomUUID」,现在改钉「不许再出现
  // 现生成幂等键的调用本身(不管叫什么名字)」,判据不变:提交函数体内不许调用
  // 生成随机值的函数来算 idempotencyKey,必须用挂载时就固定下来的那个(现在叫 `s.key`)。
  assert.doesNotMatch(body, /randomUUID|randomId\(\)/, '幂等键又在提交函数里现生成 —— 那样它永远不会重复,防重复形同虚设');
  assert.match(body, /idempotencyKey:\s*s\.key/, '提交时没有带那个固定下来的键');
  // 键必须在**挂载后**生成:首渲染取随机值 = 服务端与浏览器不同 = 水合失败。
  assert.match(src, /arm\(\) \{ if \(!f\.get\(\)\.key\) f\.set\(\{ key: randomId\(\) \}\); \}/, '备钥匙的那一步不在了');
  assert.match(src, /key: '',/, '钥匙的初值不是空串');
  assert.match(strip(read('src/components/wallet/useWithdraw.ts')), /useEffect\(\(\)\s*=>\s*\{\s*flow\.arm\(\)/, '键不是在挂载后生成的');
  // 两套外观都只从这个壳拿流程,谁也没有自己的提交。
  for (const page of ['src/components/wallet/WithdrawForm.tsx', 'src/components/v2/pages/withdraw/WithdrawPage.tsx']) {
    assert.match(strip(read(page)), /useWithdraw\(/, `${page} 没走共用流程`);
    assert.doesNotMatch(strip(read(page)), /idempotencyKey|\bfetch\(|randomId/, `${page} 自己又写了一份提交`);
  }
});

// ── ⑥ 手工补记的三条护栏 ────────────────────────────────────────────────────
test('手工补记:原因必填、有单笔上限、挂了审批闸', () => {
  const route = strip(read('src/app/api/admin/deposits/manual-credit/route.ts'));
  // 与「调整余额」同一条:只在前端拦等于没拦,事后追责唯一能问的就是它。
  assert.match(route, /reason:\s*z\.string\(\)\.trim\(\)\.min\(1/, '原因不是必填、或没拦纯空白');
  // 2026-09-19 T11:审批闸与补记服务层并入人工入账入口 —— 路由只调 `submitManualDeposit`,闸在入口文件里(`test/approvalWiring.test.ts` 也扫它);
  // 判定 / 执行在 `manualDepositRun.ts`。锚点随形状改,断言意图不变。
  assert.match(route, /submitManualDeposit\(/, '补记路由没走人工入账入口 —— 审批闸与上限都在入口里');
  assert.match(strip(read('src/lib/manualDeposit.ts')), /actionKey:\s*'deposit\.manualCredit'/, '没挂审批闸');
  const svc = strip(read('src/lib/manualDepositRun.ts'));
  // ⚠️ **不能只断言这个名字出现过** —— 它的**定义**在 `manualCredit.ts`,而这里是调用点,
  // 把调用点改成 `if (false)` 照样命中(证伪时当场撞到)。
  // 与资金铁律里那条一模一样:要钉「判定直接构成 if 条件」+「命中后真的抛」。
  const plan = regionFrom(svc, 'async function planManual(', 'async function creditManual(', '补记预检');
  assert.match(plan, /if \(overManualCreditLimit\(usdCents, cap\)\) throw new ManualCreditError\(/, '上限判定不是那个 if 的条件本身,或超限了没抛(只是走过场)');
  // 上限要在**执行那一刻**读,不是提交那一刻 —— 挂起期间被调低就该拒。
  assert.match(plan, /const cap = await limitCents\(ctx\.tenantId\)/, '补记预检没读上限');
  const readLimit = regionFrom(svc, 'async function limitCents(', 'export async function findTxHashUse(', '读上限');
  assert.match(readLimit, /manualCreditLimits\(await tenantById/, '上限不是在执行时读的(读了缓存的旧值?)');
});

test('单笔上限:0 = 不限,超了才拦', () => {
  assert.equal(overManualCreditLimit(1_000_00n, 0n), false, '0 应当表示不限');
  assert.equal(overManualCreditLimit(500_00n, 1_000_00n), false);
  assert.equal(overManualCreditLimit(1_000_00n, 1_000_00n), false, '等于上限应当放行');
  assert.equal(overManualCreditLimit(1_000_01n, 1_000_00n), true);
  // 2026-09-19 T11(D-326 Q1):没配 = $1,000(原来「没配 = 不限」是护栏最少的造钱路径);配 0 才是不限;配正数 = 该值。
  // 意图不变:仍钉「0 = 不限」「正数 = 该值」,只是「没配」那一档由「不限」改成「$1,000」。
  assert.equal(manualCreditLimits(null).maxPerTxCents, 100_000n, '没配上限应为 $1,000');
  assert.equal(manualCreditLimits({ config: { deposit: {} } }).maxPerTxCents, 100_000n, '没配上限应为 $1,000');
  assert.equal(manualCreditLimits({ config: { deposit: { manualCreditMaxUsd: 0 } } }).maxPerTxCents, 0n, '显式配 0 = 不限');
  assert.equal(manualCreditLimits({ config: { deposit: { manualCreditMaxUsd: 500 } } }).maxPerTxCents, 500_00n);
});

test('补记上限有配置入口(否则是个没人能改的死数)', () => {
  // 「配置入口与执行代码同批交付」—— 少任何一半都不许合入。
  // 2026-08-31 落点:风控组的独立页「资金限额」(原「系统配置 → 风险与额度」Tab)。
  const form = read('src/app/admin/limits/LimitsForm.tsx');
  assert.match(form, /depositManualCreditMaxUsd/, '后台没有改这个上限的地方');
  const api = strip(read('src/app/api/admin/tenant/route.ts'));
  // 声明 2026-09-30(T39)搬进纯模块 `tenantLimitsZod`,路由按键引用 —— 两段各钉一条。
  assert.match(api, /depositManualCreditMaxUsd:\s*tenantLimitsZod\.depositManualCreditMaxUsd,/, 'PUT 的 zod 里没声明 —— 保存时会被静默剥掉');
  assert.match(strip(read('src/lib/tenantLimitsZod.ts')), /depositManualCreditMaxUsd:\s*z\s*\.number\(/, '限额 zod 模块里没声明这一键');
  assert.match(api, /dep\.manualCreditMaxUsd\s*=/, '声明了但没落库');
});

// ── ⑨-B 默认强制支付密码 ────────────────────────────────────────────────────
test('提现默认要求支付密码', () => {
  // 玩家不设支付密码时,提现路径上一道闸都没有 —— 而产品此前既不强制也不告知。
  assert.equal(withdrawalConfig(null).requirePaymentPassword, true, '默认又变回不要求了');
  // 服务层的解析与常量本身必须是同一个答案 —— 上面那条只走解析,这条钉常量。
  assert.equal(WITHDRAWAL_DEFAULTS.requirePaymentPassword, true, '默认常量又变回 false 了');
});

// ── ⑨-C 提现规则的默认值只能有一份(2026-08-31 资金板块盘点 #1)───────────────
//
// 上面那条只钉了**服务端**。而 2026-08-30 把默认值从 false 改成 true 时,
// 后台「提现规则」表单里那份**自己抄的** 14 个键的 `DEFAULTS` 没跟着改,于是:
//   ① 新建租户的 config 里没有 `withdrawal` 这一块(建租户只落 `{ timezone }`),
//      表单显示这个开关**关着**,而系统实际在要求 —— 显示与事实相反;
//   ② 表单保存把整块原样 PUT 上去 —— 运营改一下手续费按保存,就把这道
//      防盗提币的闸**真的写成关闭**了。这正是 `paypwd:require-backfill` 刚修过的形态。
// 两边代码单看都对,typecheck 与 2114 条单测全绿 —— 只有把两份默认值并排看才发现。
//
// 所以判据不是「两边要一致」(那要靠人记得),是「**只能有一份**」。

/** `WithdrawalConfig` 的全部键。锚在纯层的 interface 上,新增字段自动进来。 */
function withdrawalConfigKeys(): string[] {
  const src = read('src/lib/withdrawalConfigSpec.ts');
  const at = src.indexOf('interface WithdrawalConfig');
  assert.ok(at >= 0, '找不到 WithdrawalConfig —— 类型搬家了,这条守卫的锚点要跟着改');
  const body = src.slice(at, src.indexOf('\n}', at));
  const keys = [...body.matchAll(/^ {2}(\w+)\s*[?:]/gm)].map((m) => m[1]);
  // 前置断言:切歪了会解析出 0 个键,而「逐个 key 都没命中」是恒真的(纪律 ②ᵃ)。
  assert.ok(keys.length >= 14, `只解析出 ${keys.length} 个键 —— 守卫在空转`);
  return keys;
}

test('提现规则的默认值全仓只有一份(谁再抄一遍就红)', () => {
  const keys = withdrawalConfigKeys();
  // 认的是「键: 字面量」——`minUsd: z.number()`(zod 声明)与
  // `minUsd: num(w.minUsd, D.minUsd)`(解析)都不算,它们本来就该在别处。
  const pat = new RegExp(String.raw`\b(${keys.join('|')})\s*:\s*(true|false|-?\d[\d_]*|'[A-Z]+'|\[\s*\])(?![\w(])`);
  const files = repoFiles(/^src\/.*\.tsx?$/).filter((f) => f !== 'src/lib/withdrawalConfigSpec.ts');
  // 扫描面塌了(比如 repoFiles 只列已跟踪文件)时下面会空转全绿(纪律 ②ᶻ″)。
  assert.ok(files.length >= 200, `只扫到 ${files.length} 个文件,扫描面塌了`);
  assert.ok(files.includes('src/app/admin/withdrawals/WithdrawalRulesForm.tsx'), '要守的那个表单不在扫描面里');

  const bad: string[] = [];
  for (const f of files) {
    strip(read(f)).split('\n').forEach((l, i) => {
      if (l.trim().startsWith('//')) return;
      const m = pat.exec(l);
      if (m) bad.push(`${f}:${i + 1} 又抄了一份默认值(${m[0]})`);
    });
  }
  assert.deepEqual(bad, [], `提现规则的默认值只许写在 withdrawalConfigSpec.ts:\n${bad.join('\n')}`);
});

test('提现规则表单用的就是那一份常量(不是自己另编一套兜底)', () => {
  // 上一条只挡住「抄一份字面量」。表单换成别的兜底(比如 `?? {} as Cfg`)时它照样绿,
  // 而那同样是"表单显示的不是系统在用的" —— 所以正反两条都要钉(纪律 ②⁗:接线也要守)。
  const form = strip(read('src/app/admin/withdrawals/WithdrawalRulesForm.tsx'));
  assert.match(form, /import \{ WITHDRAWAL_DEFAULTS[^}]*\} from '@\/lib\/withdrawalConfigSpec'/,
    '表单没有引用共享的默认值');
  assert.match(form, /\{\s*\.\.\.DEFAULTS,\s*\.\.\.r\s*\}/, 'merge() 的兜底不是那份共享常量');
  assert.match(form, /const DEFAULTS = WITHDRAWAL_DEFAULTS/, 'DEFAULTS 不是直接指向共享常量');
});

// ── ⑨-D 冻结中提现:两个数据源必须同一个口径(2026-08-31 盘点 #5)──────────────
//
// 余额卡上那一行有**两个来源**:服务端首屏(`WalletShell`)与刷新用的 `GET /api/wallet`
// (卡片挂着 `wallet:changed` 与 `window.focus`)。两边各写了一份 where:
// 首屏 `PENDING + PROCESSING`,接口只有 `PENDING`。
// 加密提现自动放行后是 `PROCESSING` —— 玩家进页面看到「已冻结 $100」,
// 切个窗口回来那一行**整个消失**,而余额还是少的,看起来就是钱不见了。
// 与 08-30 修的「$ 一会儿有一会儿没有」是同一张卡、同一形状。

test('冻结口径本身:申请了还没到终态的都算(不是只算待审核)', () => {
  // 钱在申请那一刻就扣走了,到 CANCELLED / FAILED 才回来 —— 所以 PROCESSING 必须在里面。
  // 这条是**值断言**:少了 PROCESSING 就红,不管代码怎么重构。
  assert.deepEqual([...FROZEN_WITHDRAWAL_STATUSES], ['PENDING', 'PROCESSING']);
});

// **两个落点各钉一条**,不合并成「至少有一处用了」—— 合并的话删掉其中一处照样绿,
// 而"有一处漏了"正是这个缺陷本来的形态(纪律 ②⁷)。
const FROZEN_SITES: [string, string][] = [
  ['src/components/wallet/WalletShell.tsx', '钱包页服务端首屏'],
  ['src/app/api/wallet/route.ts', '余额刷新接口'],
];
for (const [file, label] of FROZEN_SITES) {
  test(`冻结中提现:${label}走共享状态集`, () => {
    const src = strip(read(file));
    assert.match(src, /FROZEN_WITHDRAWAL_STATUSES/, `${label}没有引用共享状态集`);
    assert.match(src, /status:\s*\{\s*in:\s*\[\.\.\.FROZEN_WITHDRAWAL_STATUSES\s*\]\s*\}/,
      `${label}的 where 不是用共享状态集拼的`);
    // 负向:不许再在这里手写状态字面量 —— 那正是当初两份 where 的来源。
    assert.doesNotMatch(src, /'(PENDING|PROCESSING)'/,
      `${label}又手写了提现状态字面量 —— 口径会再次分叉`);
  });
}

test('余额卡那一行的标题走共享常量,且不再自称「审核中」', () => {
  const card = strip(read('src/components/wallet/WalletBalanceCard.tsx'));
  assert.match(card, /FROZEN_WITHDRAWAL_LABEL/, '标题没走共享常量');
  assert.doesNotMatch(card, /审核中提现/, '又把含「打款中」的那一行叫成「审核中」');
  // 集合里有两档,标题就不能是其中一档的名字 —— 玩家在交易记录页看到的是「打款中」,
  // 卡片却说「审核中」,同一笔钱两个说法。
  assert.ok(FROZEN_WITHDRAWAL_STATUSES.length >= 2 && !FROZEN_WITHDRAWAL_LABEL.includes('审核中'),
    '标题盖不住集合里的全部状态');
});

// ── ⑨-E 造钱路径的留痕跟着业务逻辑走(2026-08-31 盘点 #6)────────────────────
//
// 审批闸打开后,「调整余额」与「手工补记」各有两个入口:运营直接点(走路由),
// 与审批通过后由 `approvalActions` 的执行器调同一个业务函数。执行器按设计
// **只调既有业务函数、不重写任何判定** —— 于是副作用要是留在路由里,
// 走审批的那些笔就没有:调额丢 `user.adjust` 审计、补记丢 `manual_credit` 风控标记。
// 而闸恰恰是给「最该被复核的那些笔」开的,结果那些笔的留痕反而更少。
//
// 判据:**副作用(审计 / 风控标记)必须和业务逻辑住在同一个函数里**,
// 留在某一个调用点 = 另一个调用点没有。正反两条都钉。

// 2026-09-19 T17:第 5 项是**路由那条反向断言**单独用的判据(缺省 = 与服务层同一个)。调额的路由现在要写
// `user.adjust.pending_approval` / `.rejected`(转审批与被拒的留痕,服务层看不到路由层的拒绝),
// 动作名里含 `action: 'user.adjust'` 这一段 —— 原来那条裸字面值的判据把它们一起判成「又写了一份成功审计」,红得不对
// (它要防的是路由里再写一条**成功**的 `user.adjust`,即 `writeAudit({ … action: 'user.adjust' })`)。
// 判据收窄到「路由里不许再有 writeAudit 调用带这个动作」,断言意图不变;`writePendingApprovalAudit` / `writeRejectionAudit`
// 是另一个函数名,不会被它命中,而路由里若又写回裸 `writeAudit({ … 'user.adjust' })` 仍会红。
const TRACE_SITES: [string, string, RegExp, string, RegExp?][] = [
  ['调整用户余额', 'src/lib/adminAdjust.ts', /action: 'user\.adjust'/, 'src/app/api/admin/users/route.ts', /writeAudit\(\{[^}]*action: 'user\.adjust'/],
  // 2026-09-18 T09:风控类型改经登记表的 `riskFlagType(...)` 写入(没登记编译不过),
  // 原来的 `/type: 'manual_credit'/` 只认裸字面值 —— 留痕还在服务层,守卫却红了。两种写法都认,
  // 路由那条反向断言也跟着认两种(只认新写法的话,有人在路由里用新写法再写一份会漏掉)。
  // 2026-09-19 T11:手工补记升为「人工入账」,留痕挪到入口的执行层(四种人工来源共用这一处),意图不变:留痕在服务层、路由里不许再留一份。
  ['人工入账', 'src/lib/manualDepositRun.ts', /type: (?:riskFlagType\()?'manual_credit'/, 'src/app/api/admin/deposits/manual-credit/route.ts'],
];
for (const [label, service, needle, route, routeNeedle] of TRACE_SITES) {
  test(`${label}:留痕写在服务层(审批那条路才有)`, () => {
    assert.match(strip(read(service)), needle, `${label}的留痕不在服务层 —— 走审批的那些笔会没有`);
  });
  test(`${label}:路由里不许再留一份(留了就是两条路各写各的)`, () => {
    assert.doesNotMatch(strip(read(route)), routeNeedle ?? needle,
      `${label}的路由里又出现了留痕 —— 直接点会写两条,而走审批仍可能只有一条`);
  });
}

test('调额的审计在幂等短路时不写(否则审计笔数比真实发生的多)', () => {
  const svc = strip(read('src/lib/adminAdjust.ts'));
  assert.match(svc, /if \(!duplicated\) \{[\s\S]{0,200}?action: 'user\.adjust'/,
    '审计没有被幂等短路挡住 —— 重复提交会多记一条');
});

// ── ⑨-F 租户对账页只许看自己的账本结论(2026-08-31 盘点 #9)──────────────────
//
// `runLedgerAudit` 是**跨租户**跑一遍的,而它的结论此前只写进全局 key
// `cron:ledger-audit`,租户对账页直接读那一条 —— 于是租户 A 的页面上显示着
// 租户 B 造成的「对不上 · 差额 $X」,A 既查不到也处理不了;反过来 A 自己的漂移
// 也显示在所有人页上。跨租户的数字出现在租户页面上,既穿了隔离面,
// 也是「给了一个无法行动的数字」。照 `solvency:<tenantId>` 的先例改成逐租户一行。

test('对账页读的是本租户那一行,不是全平台汇总', () => {
  // 2026-09-29 T28:账本读数随偿付与账本卡从旧对账接口搬到资金安全页的取数层。
  const route = strip(read('src/lib/reconSafetyPage.ts'));
  assert.match(route, /key: `ledger-audit:\$\{tenantId\}`/, '资金安全页没有按租户读账本核对结果');
  assert.doesNotMatch(route, /'cron:ledger-audit'/,
    '又回去读全局汇总 —— 租户会看到别人租户造成的「对不上」');
});

test('逐租户结论真的被算出来并落库(算了没写 = 页面永远「还没跑过」)', () => {
  const audit = strip(read('src/lib/ledgerAudit.ts'));
  assert.match(audit, /perTenant/, 'runLedgerAudit 没有产出逐租户结论');
  assert.match(audit, /GROUP BY t\.id, t\.slug/, '逐租户查询没有按租户分组');
  const sched = strip(read('src/lib/scheduler.ts'));
  assert.match(sched, /key: `ledger-audit:\$\{t\.tenantId\}`/, '逐租户结论没有写进 SystemState');
  // 全局那条要保留 —— 平台侧服务状况与告警读它,两拨人问的不是同一个问题。
  assert.match(sched, /key: 'ledger-drift'/, '平台侧的告警通道被顺手删了');
});

test('逐租户判定复用同一个 auditVerdict,不另写一套', () => {
  // 各写一遍的形态是平台页说「对不上」而租户页说「自洽」,两边都不知道对方在说什么。
  const audit = strip(read('src/lib/ledgerAudit.ts'));
  assert.match(audit, /const v = auditVerdict\(f\)/, '逐租户结论没有走共享判定');
});

// ── ⑨-G 状态色表收成一张(2026-08-31 盘点 #7)────────────────────────────────
//
// 同一笔充值在充值订单页是绿色「已加值」,在交易记录页是**灰色的英文 `CREDITED`** ——
// 因为那两页走的是两张不同的私有色表,而第三张(共享注册表)里一个充值状态都没登记。
// 后台规范原文:同一业务状态在全后台必须同色同文案,页面里不许自配色。

test('充值 / 对账 / 玩家状态都在共享注册表里(否则页面会显示英文枚举)', () => {
  for (const k of ['DEPOSIT_CREATED', 'DEPOSIT_CONFIRMING', 'DEPOSIT_CREDITED', 'DEPOSIT_EXPIRED', 'DEPOSIT_FAILED', 'DEPOSIT_REVERSED']) {
    assert.ok(k in STATUS_TAGS, `注册表缺 ${k} —— 那一档会原样显示英文`);
  }
  for (const k of ['RECON_NOT_REQUIRED', 'RECON_PENDING', 'RECON_MATCHED', 'RECON_MISMATCH']) {
    assert.ok(k in STATUS_TAGS, `注册表缺 ${k}`);
  }
  for (const k of ['USER_ACTIVE', 'USER_SUSPENDED', 'USER_CLOSED']) {
    assert.ok(k in STATUS_TAGS, `注册表缺 ${k}`);
  }
  // 前缀是承重的:`PENDING` 在对账里是「待结算」、在单据流里是「待处理」;
  // `SUSPENDED` 在玩家身上是「已封禁」、在租户身上是「已停用」。
  // 合用一档必然有一处显示的是别人的词(注册表顶部为 SUSPENDED 已经踩过一次)。
  assert.notEqual(STATUS_TAGS.RECON_PENDING.text, STATUS_TAGS.PENDING.text, '对账的待结算与通用待处理串了');
  assert.notEqual(STATUS_TAGS.USER_SUSPENDED.text, STATUS_TAGS.TENANT_SUSPENDED.text, '玩家封禁与租户停用串了');
});

test('第三张色表已删,没人再自配色', () => {
  // 文件在但没人 import 正是「能力消失」的反面:表还在,下一个人就会照抄。
  assert.ok(!existsSync('src/app/admin/StatusBadge.tsx'), 'StatusBadge 又回来了');
  // 「后台页不许再自己写状态色表」已并进 test/singleSiteRegistry.test.ts G2-07(2026-09-11 T09)。
  // 上面那条「文件不许存在」留在这里:退役登记表只扫文本,表达不了「文件不许存在」。
});

// **两页各钉一条**:合并成「至少有一页用了注册表」的话,漏掉其中一页照样绿(纪律 ②⁷)。
test('充值订单页的状态走注册表', () => {
  const src = strip(read('src/app/admin/deposits/DepositsClient.tsx'));
  assert.match(src, /StatusTag status=\{depositStatusKey\(s\)\}/, '充值订单页的状态没走注册表');
  // T31:「对账」列不再逐字读 `reconStatus`——SGPay 一致的单存的是 `NOT_REQUIRED`,
  // 要按 `reconMatched(r)` 判定后才决定给哪个注册表键,不判定为一致时仍走 `reconStatusKey(s)` 落回注册表。
  assert.match(src, /StatusTag status=\{reconMatched\(r\) \? 'RECON_MATCHED' : reconStatusKey\(s\)\}/,
    '对账列没有先经 reconMatched 判定就落回注册表 —— SGPay 一致的单会显示成「无需对账」而不是「一致」');
});
test('交易记录页按行的种类选状态键(一列里有两种状态机)', () => {
  const src = strip(read('src/app/admin/transactions/TransactionsTable.tsx'));
  assert.match(src, /r\.kind === 'DEPOSIT' \? depositStatusKey\(s\) : s/,
    '交易记录页没有按行种类选键 —— 充值行会显示英文枚举');
});

// ── ⑨-H 冲正:类型标识与运营手填的话分开(2026-08-31 盘点 #10)────────────────
//
// `metadata.reason` 是这条分录的**类型标识**:`ledgerKindLabel` 按它给玩家显示标签,
// 玩家端的实时返水聚合也按它分组。冲正原来把**运营手填的自由文本**塞进这个键 ——
// 撞上 `rebate` / `cashback` 之类的值时,一笔扣款会在玩家余额记录里显示成「VIP 返水」。
// 同一个仓库里已有正解:驳回提现用 `withdrawal_rejected`(类型)+ `rejectNote`(自由文本)。

test('冲正的分录类型是固定标识,不是运营填的字', () => {
  const src = strip(read('src/lib/deposits.ts'));
  assert.match(src, /reason: 'deposit_reversed'/, '冲正没有固定的类型标识');
  assert.doesNotMatch(src, /reason: args\.reason/, '又把运营手填的文本塞进类型标识字段了');
  assert.match(src, /reverseNote/, '运营填的原因没有自己的键');
});

test('冲正原因一路透到玩家眼前(写了没人读 = 白写)', () => {
  // 逐层各钉一条:标签 → 接口 → 页面。少任何一层,玩家看到的就是一笔无法解释的扣款。
  assert.match(strip(read('src/lib/ledger.ts')), /deposit_reversed'\) return '充值冲正'/, '玩家侧标签认不出这个类型,会显示成「调整」');
  assert.match(strip(read('src/app/api/wallet/history/route.ts')), /reverseNote: str\(md\.reverseNote\)/, '接口没把冲正原因透出去');
  assert.match(strip(read('src/app/(member)/wallet/WalletClient.tsx')), /h\.reverseNote/, '玩家页没有渲染冲正原因');
});

// ── ⑨-I 清理类:死的资金代码不许留着等人捡起来 ───────────────────────────────

test('绕过订单与幂等锚的记账原语没有回来', () => {
  const src = read('src/lib/ledger.ts');
  assert.doesNotMatch(src, /export async function recordDeposit/,
    'recordDeposit 又回来了 —— 它不建订单、无幂等锚、不触发奖金,是一条看起来能用的捷径');
});
test('走浮点的金额换算函数没有回来', () => {
  assert.doesNotMatch(read('src/lib/rates.ts'), /export function usdCentsToCrypto/,
    'usdCentsToCrypto 又回来了 —— 浮点算钱,而它没有任何真实调用点');
});
test('提现页的比例按钮走整数,不碰浮点', () => {
  // 2026-12-24(T08):算法搬进新旧两页共用的 `withdrawView.ts`;两页都必须用它,自己不许再算。
  const src = strip(read('src/components/wallet/withdrawView.ts'));
  for (const page of ['src/components/wallet/WithdrawForm.tsx', 'src/components/v2/pages/withdraw/WithdrawPage.tsx']) {
    const ui = strip(read(page));
    assert.doesNotMatch(ui, /balNum \* p|Number\(s?\.?balance\)/, '快捷比例按钮又走浮点了');
    assert.match(ui, /WITHDRAW_RATIOS\.map\(\(\[num, den\]\)[\s\S]{0,260}?ratioAmount\(s\.balance, num, den\)/, `${page} 的比例按钮没走共用算法`);
  }
  assert.doesNotMatch(src, /balNum \* p|Number\(balance\)/, '快捷比例按钮又走浮点了');
  assert.match(src, /balanceCents \* BigInt\(num\) \/ BigInt\(den\)/, '比例没走分的整数运算');
});
test('对不上的账户有地方看(否则「N 个对不上」是个无法行动的数字)', () => {
  // 2026-09-29 T28:漂移明细随偿付与账本卡搬到资金安全页(取数 reconSafetyPage · 页面 SafetyClient)。
  assert.match(strip(read('src/lib/reconSafetyPage.ts')),
    /driftedAccountDetails\(SAFETY_DETAIL_LIMIT, tenantId\)/, '资金安全页没有按租户取明细');
  assert.match(strip(read('src/app/admin/reconciliation/safety/SafetyClient.tsx')),
    /dataSource=\{c\.rows as DriftRow\[\]\}/, '资金安全页没有渲染漂移明细 —— 函数在、没人读,与改之前一样');
});

// ── ⑨-J 扫尾批(2026-08-31 盘点 #12 #15 #16 #17 #18 #19)───────────────────────

test('#12 过期未支付的法币单真的会被翻成 EXPIRED(字段与枚举不能只写不用)', () => {
  // `expiresAt` 一直在写、`EXPIRED` 从来没人写入 —— 一个字段、一个枚举档、
  // 一整条产品意图躺着从没生效,而那些单子永远算进充值成功率的分母。
  const sched = strip(read('src/lib/scheduler.ts'));
  assert.match(sched, /key: 'deposit-expire'/, '没有过期任务 —— 那些单子会永远停在「待支付」');
  const job = regionFrom(sched, "key: 'deposit-expire'", '},\n  {', '过期任务守卫');
  assert.match(job, /status: 'EXPIRED'/, '任务没有真的把状态翻成 EXPIRED');
  assert.match(job, /expiresAt: \{ lt: now \}/, '不是按行上那个 expiresAt 判 —— 改 TTL 会追溯影响老单');
  // **只动法币的 CREATED**:加密单由扫链驱动,CONFIRMING 意味着钱可能已经在链上,
  // 过期掉等于把一笔真钱标成废单。
  assert.match(job, /method: 'FIAT'/, '把加密单也过期掉了 —— 链上的钱会被标成废单');
  assert.match(job, /status: 'CREATED'/, '不该动 CREATED 以外的状态');
});

test('#15 出款确认一轮有上限,且没轮到的会报出来', () => {
  const src = strip(read('src/integrations/payoutWatcher.ts'));
  assert.match(src, /take: MAX_PER_PASS/, '又变回一次拉全部 SENT —— 卡住的单子会永远霸占每一轮');
  assert.match(src, /orderBy: \{ updatedAt: 'asc' \}/, '没有最老的先查,卡住的那些永远轮不到');
  // 静默截断会让「查过了都没问题」与「压根没轮到」长得一模一样。
  assert.match(src, /backlog/, '拉满上限时没有把剩余数报出来');
});

test('#16 链下架之后不再发这条链的充值地址', () => {
  const src = strip(read('src/lib/deposits.ts'));
  const fn = regionFrom(src, 'export async function getOrCreateDepositAddress', 'async function resyncAddressIndex', '发地址守卫');
  // 判据是**顺序**:live 判定必须在「已有地址就直接返回」之前。
  const gate = fn.indexOf('isNetworkLive(tenant, args.network)');
  const early = fn.indexOf('return { address: existing.address');
  assert.ok(gate > 0 && early > gate,
    '这条链是否开放的判定又跑到「已有地址直接返回」后面去了 —— 下架的链仍会发地址,而扫链已经不扫它');
});

test('#17 三条入账路径都会通知玩家(同一件事不许有时通知有时不通知)', () => {
  const src = strip(read('src/lib/deposits.ts'));
  assert.match(src, /async function notifyDepositCredited/, '没有共用的到账通知');
  // 1 个定义 + 3 个调用。合并成「至少调过一次」的话,漏掉其中一条路照样绿(纪律 ②⁷)。
  const n = (src.match(/notifyDepositCredited\(/g) ?? []).length;
  assert.equal(n, 4, `到账通知的调用点应为 3 条入账路径各一次(实测 ${n - 1} 次)`);
});

test('#18 充值订单页的状态筛选覆盖全部档位(手写必然漏)', () => {
  const src = strip(read('src/app/admin/deposits/DepositsClient.tsx'));
  assert.match(src, /STATUS_FILTER/, '筛选项不是生成的');
  for (const v of ['CREATED', 'CONFIRMING', 'CREDITED', 'EXPIRED', 'FAILED', 'REVERSED']) {
    assert.match(src, new RegExp(`'${v}'`), `筛选缺 ${v} —— 运营筛不到这一档的单子`);
  }
});

test('#19 冲正弹窗的金额走后台共享外壳', () => {
  const src = strip(read('src/app/admin/deposits/DepositsClient.tsx'));
  assert.match(src, /fmtUsd\(reverseOf\.usdCredited/, '二次确认弹窗里的金额没走 fmtUsd');
});

// ── ⑨-K #8 负债含未决提现(用户拍板 b)· #27 密文解不开时回落 ─────────────────

test('#8 负债 = 钱包余额 + 未决提现,且两块都说得出来', () => {
  // 钱在申请那一刻就从玩家账上扣走了,而链上那笔还没出去 —— 资产照数、负债不算,
  // 两头都偏乐观:有大量未决提现的租户会显示「资产覆盖负债」,而他正要付不出来。
  // 2026-09-28(D-570):负债扩成四块、文案改美元(盘点 #16)。这条守的「两块都说得出来」不变。
  const v = solvencyVerdict({
    tenantId: 't', slug: 's', assetsCents: 50_000n, liabilitiesCents: 60_000n,
    playerBalanceCents: 40_000n, pendingWithdrawalCents: 20_000n, pendingReferralCents: 0n, pendingRebateCents: 0n,
    lockedBonusCents: 0n, frozenCents: 0n, frozenLines: [], hasFiatDeposits: false, fiatNetDepositCents: 0n,
    addressesChecked: 2, unsweptCents: null, fetchFailures: 0, failedNetworks: [], noKnownAddresses: false,
  });
  assert.equal(v.level, 'insolvent');
  // 缺口要说清由哪几块构成 —— 只报一个总数,运营看不出该去催归集还是该拦提现。
  assert.match(v.detail, /玩家余额 \$400\.00/);
  assert.match(v.detail, /未决提现 \$200\.00/);
});

test('#8 负债合计真的把未决提现加上了(这条证伪时抓到过一次空转)', () => {
  // ⚠️ 上面那条喂的是手搓的 facts,**走不到这行算术** —— 把 `+ 未决提现` 删掉它照样绿。
  // 所以算术单独钉一条值断言。
  const z = { pendingReferralCents: 0n, pendingRebateCents: 0n };
  assert.equal(totalLiabilityCents({ playerBalanceCents: 40_000n, pendingWithdrawalCents: 20_000n, ...z }), 60_000n);
  assert.equal(totalLiabilityCents({ playerBalanceCents: 40_000n, pendingWithdrawalCents: 0n, ...z }), 40_000n);
  // 接线:取数点必须调它,不许自己写加号(纪律 ②⁗)。
  assert.match(strip(read('src/lib/solvency.ts')), /totalCents: totalLiabilityCents\(/,
    '取数点没走共享算术 —— 删掉那个加号不会有任何东西红');
});

test('#8 负债只有一个取数点(对账页与偿付能力不许各查各的)', () => {
  const sol = strip(read('src/lib/solvency.ts'));
  assert.match(sol, /export async function tenantLiabilityParts/, '没有共享取数点');
  // 「已扣未付」复用 #5 那份口径,不再造第二份。
  assert.match(sol, /FROZEN_WITHDRAWAL_STATUSES/, '未决提现的状态集又自己写了一份');
  // 2026-09-29 T28(PRD §4.12「平台偿付页与租户资金安全页判定口径与金额格式同一份」):租户侧的负债
  // 不再实时调 `tenantLiabilityParts`,改读偿付快照 `solvency:<租户>` —— 与资产、与平台偿付页同一时刻同一份数。
  // 旧接口那种「负债实时算、资产读快照」两个时刻拼在一起的读法不许回来。
  const safety = strip(read('src/lib/reconSafetyPage.ts'));
  assert.match(safety, /key: `solvency:\$\{tenantId\}`/, '资金安全页没读偿付快照');
  assert.doesNotMatch(safety, /tenantLiabilityParts/, '资金安全页又实时算负债了 —— 负债与资产不再是同一时刻');
  // 负向:对账页不许再自己聚合玩家余额当负债 —— 那样同一屏会有两个对不上的「负债」。
  // (T18:旧接口 `funds/route.ts` 已删,它剩下的三栏搬进对账总览读层 `reconOverview.ts`,这条跟着钉新落点。)
  for (const f of ['src/lib/reconSafetyPage.ts', 'src/lib/reconOverview.ts', 'src/app/api/admin/reconciliation/overview/route.ts']) {
    assert.doesNotMatch(strip(read(f)), /type: 'USER' \}, _sum: \{ balance: true \}/, `${f} 又自己算了一遍负债`);
  }
});

test('#27 托管密文解不开时回落,不把整条链路带崩', () => {
  const src = strip(read('src/lib/custody.ts'));
  // 收在一处:10 个调用点都写着 `|| cfg.rpcUrl`,抛出来就轮不到那个兜底。
  assert.match(src, /function decryptOrNull/, '没有统一的回落');
  assert.match(src, /export function tenantRpcUrl[\s\S]{0,120}?decryptOrNull/, 'RPC 没走回落');
  assert.match(src, /export function tenantTronApiKey[\s\S]{0,120}?decryptOrNull/, 'TronGrid key 没走回落(数同类:两个一起改)');
  // 回落不许变静默:坏密文的常驻信号由服务状况页的密文自检负责。
  assert.match(strip(read('src/lib/serviceHealth.ts')), /secretHealthNotice/, '密文自检没了 —— 回落就真成静默了');
});

test('未设支付密码的玩家在提现页被提前引导,而不是提交后吃 428', () => {
  // 2026-12-24(T08):判定与话搬进 `withdrawView.ts`,两页各画外观、各自禁用提交钮。
  const view = strip(read('src/components/wallet/withdrawView.ts'));
  assert.match(view, /needSetup: !!s\.rules\?\.requirePaymentPassword && !s\.hasPin,/, '没有"本站要求但你没设"这一档');
  assert.match(view, /setupAct: '去设置支付密码'/, '没有引导入口');
  for (const [page, entry, off] of [
    ['src/components/wallet/WithdrawForm.tsx', /<a href="\/account\/security"[^>]*>\{WITHDRAW_TEXT\.setupAct\}/, /disabled=\{s\.busy \|\| needSetup\}/],
    ['src/components/v2/pages/withdraw/WithdrawPage.tsx', /data-action="info\/安全中心">\{WITHDRAW_TEXT\.setupAct\}/, /disabled=\{needSetup \|\| !s\.key/],
  ] as const) {
    const ui = strip(read(page));
    assert.match(ui, /\{needSetup \? \(/, `${page} 没有"本站要求但你没设"这一档`);
    assert.match(ui, entry, `${page} 没有引导入口`);
    assert.match(ui, off, `${page} 没设支付密码时提交钮还能点`);
  }
});

// ── ③④ 提现规则提前告知 ────────────────────────────────────────────────────
test('提现规则在提交前就下发给玩家', () => {
  const api = strip(read('src/app/api/wallet/withdraw/route.ts'));
  const get = regionFrom(api, 'export async function GET', 'export async function POST', '规则下发守卫');
  // **逐条各钉一句**(纪律 ②⁷):合并成「至少下发了一项」的话,漏掉手续费照样绿。
  for (const k of ['feePercent', 'feeFixedUsd', 'minUsd', 'maxUsd', 'dailyMaxUsd', 'dailyMaxCount']) {
    assert.match(get, new RegExp(`\\b${k}\\b`), `提现规则里没下发 ${k} —— 玩家提交后才知道`);
  }
});

test('手续费预估走后端同一个纯函数,不在前端重写', () => {
  // 各写一遍的形态是「页面说到账 95,实际到账 94.5」,而两边代码单看都对。
  // 2026-12-24(T08):预估搬进 `withdrawView.ts`;两页都只许用它的结果。四种费率组合与库里的单对账在 T08 实机验证里。
  assert.match(strip(read('src/components/wallet/withdrawView.ts')), /const \{ feeCents, netCents \} = computeWithdrawalFee\(cents, rules\);/, '预估没走后端那个纯函数');
  for (const f of ['src/components/wallet/withdrawView.ts', 'src/components/wallet/withdrawFlow.ts', 'src/components/wallet/WithdrawForm.tsx', 'src/components/v2/pages/withdraw/WithdrawPage.tsx']) {
    assert.doesNotMatch(strip(read(f)), /feePercent\s*\/\s*100|\*\s*0\.01/, `${f} 自己算了一遍百分比`);
  }
  for (const page of ['src/components/wallet/WithdrawForm.tsx', 'src/components/v2/pages/withdraw/WithdrawPage.tsx']) {
    assert.match(strip(read(page)), /const preview = withdrawPreview\(s\.amount, (s\.)?rules\);/, `${page} 的预估没走共用算法`);
  }
});

// ── ⑤ 到账金额只有一套算法 ──────────────────────────────────────────────────
test('玩家看到的到账金额与链上打出去的由同一个函数算', () => {
  const src = strip(read('src/app/api/wallet/withdraw/route.ts'));
  assert.match(src, /formatBaseUnits\(payoutBaseUnits\(/, '到账金额没走 BigInt 那一套');
  assert.doesNotMatch(src, /usdCentsToCrypto\(/, '又用回了走浮点的那个换算');
});

// ── ⑧ 删收款地址也要支付密码 ────────────────────────────────────────────────
test('收款地址的增与删走同一道支付密码闸', () => {
  const src = strip(read('src/app/api/wallet/addresses/route.ts'));
  const del = regionFrom(src, 'export async function DELETE', 'removeAddress(', '删除闸守卫');
  // 同上:`user.paymentPasswordHash` 在被拆掉的分支**里面**也还在,
  // 只断言它出现过的话,`if (false) { …还在… }` 照样绿(证伪时当场撞到)。
  assert.match(del, /if \(user\.paymentPasswordHash\) \{/, '删除的支付密码闸不是那个 if 的条件本身');
  assert.match(del, /recordPaymentFailure\(/, '删除的密码校验没接失败锁定');
  assert.match(del, /return jsonError\('支付密码错误', 401\)/, '校验失败没有真的拒绝');
});

// ── ② 资金列表服务端分页 ────────────────────────────────────────────────────
test('三个资金列表都不再硬截断 100 条', () => {
  // 改造前:服务端 take 100 + 前端翻页 —— 翻到第 5 页就到底,而"到底"看起来就是"全部就这些"。
  for (const f of ['src/lib/adminDepositList.ts', 'src/lib/adminWithdrawalList.ts', 'src/lib/adminTransactionList.ts']) {
    const src = strip(read(f));
    assert.doesNotMatch(src, /take:\s*100\b/, `${f} 还在硬截断 100 条`);
    assert.match(src, /parseFundsPage\(/, `${f} 没走共用的分页口径`);
    assert.match(src, /\.count\(\{\s*where/, `${f} 没算全集总数 —— 前端不知道还有多少页`);
  }
});

test('分页参数认不出来时回落第一页,不是筛空也不是报错', () => {
  assert.deepEqual(parseFundsPage(null, null), { skip: 0, take: 20, page: 1, pageSize: 20 });
  assert.deepEqual(parseFundsPage('0', '20'), { skip: 0, take: 20, page: 1, pageSize: 20 });
  assert.deepEqual(parseFundsPage('-3', 'abc'), { skip: 0, take: 20, page: 1, pageSize: 20 });
  assert.deepEqual(parseFundsPage('3', '50'), { skip: 100, take: 50, page: 3, pageSize: 50 });
  // 每页条数有上限 —— 再大就不是翻页而是导出。
  assert.equal(parseFundsPage('1', String(FUNDS_PAGE_MAX + 1)).pageSize, 20);
});

test('日期边界按租户时区解释,且结束那天是含当天的', () => {
  // ADR-42:按服务器时区解释会整体偏移,表现是**边界那几笔跑到隔壁那一天**,而两边看都像对的。
  const tz = 480; // UTC+8
  const r = dateRangeToUtc('2026-08-30', '2026-08-30', tz);
  assert.equal(r.gte?.toISOString(), '2026-08-29T16:00:00.000Z', '开始边界没按租户时区换算');
  // 含当天 = 取次日零点之前。用 `lte 23:59:59` 是错的 —— 会漏掉最后一秒里的行。
  assert.equal(r.lt?.toISOString(), '2026-08-30T16:00:00.000Z', '结束边界不是"含当天"');
  // 换个时区,同一个日期字符串换出来的时刻必须不同 —— 相同就说明压根没用 tz。
  assert.notEqual(dateRangeToUtc('2026-08-30', null, 0).gte?.toISOString(), r.gte?.toISOString());
  // 只选一端 / 都不选。
  assert.deepEqual(dateRangeToUtc(null, null, tz), {});
  assert.equal(dateRangeToUtc('bad-date', null, tz).gte, undefined);
});

test('两源合并的分页每源取 skip+take,不是 take、也不是固定 100', () => {
  // 各取 take 条是错的:某一源在这页占了 18 条时,另一源只取 20 条会漏行。
  assert.equal(mergeFetchSize(0, 20), 20);
  assert.equal(mergeFetchSize(100, 20), 120);
  const src = strip(read('src/lib/adminTransactionList.ts'));
  assert.match(src, /take:\s*fetchSize/, '两源没按 skip+take 取');
  assert.match(src, /slice\(skip,\s*skip \+ take\)/, '合并之后没有切这一页');
});

test('三个后台列表页都用受控的服务端分页', () => {
  // 用回 antd 默认分页 = 在本地这一页里切,翻页翻不到第二页的数据。
  for (const f of [
    'src/app/admin/deposits/DepositsClient.tsx',
    'src/app/admin/withdrawals/WithdrawalsManager.tsx',
    'src/app/admin/transactions/TransactionsTable.tsx',
  ]) {
    const src = strip(read(f));
    assert.match(src, /serverPagination\(page,/, `${f} 没用受控分页`);
    // 2026-09-06「二档」起日期区间长在查询表单里(`DateRangeFilter` 随之删除,零消费方)。
    // 钉的是**这一页有没有日期区间筛选**这件事,不是它由哪个组件实现(纪律:钉落点不钉机制)。
    assert.match(src, /ProFormDateRangePicker name="range"/, `${f} 没有日期区间筛选`);
    assert.doesNotMatch(src, /pagination=\{\{\s*pageSize:/, `${f} 还留着前端分页`);
  }
});

// ── ⑦ 偿付能力核对不生效要有信号 ────────────────────────────────────────────
test('一个国库地址都没有时,对账页把「核对不生效」说出来', () => {
  // 判定层返回 skipped(不报警)是对的 —— 一行永远黄着的提醒会让整页没人看。
  // 但代价是平台最重要的那道资金核对整条不生效,而此前只体现为某一格里的两个字。
  //
  // ⚠️ 2026-09-27(T29「资金监控页」,战役「对账优化」):原来「核对不生效」与「signer 未配置」
  // 同挤在租户对账页一个「需要关注」块里(同一档:配置缺失导致某项能力不存在)。T29 把实时监控
  // 域(含 signer 未配置)整体搬到新页 `/admin/reconciliation/monitor`,偿付/账本域(含这条)
  // 留在原页 —— 两块此后分属两页各自的「需要关注」提醒,不再同框,这是刻意的拆分(两个提醒块
  // 内容不重叠,不是同一件事两套实现;旧页只剩偿付/账本条件,新页只剩实时监控条件)。
  // ⚠️ 2026-09-29(T28「资金安全页」):偿付/账本域(含这条)从旧页整块搬到 `/admin/reconciliation/safety`,
  // 「需要关注」块跟着搬到 `SafetyClient.tsx` 的 `Attention`(提醒条目先收进 items、再放进同一个 Alert)。
  const src = strip(read('src/app/admin/reconciliation/safety/SafetyClient.tsx'));
  // 2026-09-28(D-570):原 `skipped` 并进「核不了 · 没有已知地址」(`unverifiedReason === 'no_known_addresses'`),
  // 这条守的「核对不生效要进需要关注」不变,只是认新的表达。
  const alert = regionFrom(src, 'function Attention(', 'message="需要关注"', '需要关注守卫');
  assert.match(alert, /s\?\.unverifiedReason === 'no_known_addresses'\) items\.push\(<li key="nokey">偿付能力核对当前<b>不生效<\/b>/,
    '「核对不生效」没有进「需要关注」');
  // 反向:signer 已经不该出现在偿付/账本这一侧了(它答的是「现在有没有钱卡住」,
  // 已搬到监控页;搬回来就是两处各判一次)。
  assert.doesNotMatch(src, /signerConfigured/, 'signer 配置状态不该出现在资金安全页 —— 判定在资金监控页');
  // T18:同一路径现在是对账总览 —— 总览只汇总不判定,signer / 偿付同样不许在这里判。
  const old = strip(read('src/app/admin/reconciliation/ReconciliationClient.tsx'));
  assert.doesNotMatch(old, /signerConfigured|unverifiedReason/, '对账总览页又判起了 signer / 偿付 —— 两块都已搬走');

  // 新页承接「signer 未配置」这半:同一个「需要关注」提醒块里要能看到它。
  // ⚠️ 这个 <Alert> 是自闭合标签(没有 `</Alert>`),用 `</ul>} />` 才切得到终点。
  const newSrc = strip(read('src/app/admin/reconciliation/monitor/MonitorClient.tsx'));
  const newAlert = regionFrom(newSrc, 'message="需要关注"', '</ul>} />', '资金监控页需要关注块');
  assert.match(newAlert, /!h\.signerConfigured/, '资金监控页「需要关注」没有覆盖「signer 未配置」');
});

test('托管页不许再承诺一个不会来的提示', () => {
  // 原文写「不登记的话核对会一直提示资产偏低」,而在**一个地址都没有**那一档,
  // 判定是 skipped、什么提示都不会有 —— 那句话对当时的状态是假的。
  const src = read('src/app/admin/config/CustodyForm.tsx');
  assert.match(src, /一个地址都没有时[^。]*不生效/, '没说清"零地址时核对整条不生效"');
});

// ── 扫描面前置断言 ──────────────────────────────────────────────────────────
test('本批的新文件都在扫描面里(防「我扫了 200 个文件」却没扫到要守的那个)', () => {
  const files = repoFiles(/^src\/.*\.tsx?$/);
  assert.ok(files.length > 200, `扫描面塌了(${files.length} 个),前置断言在空转`);
  for (const f of ['src/lib/fundsListSpec.ts', 'src/lib/manualCredit.ts', 'src/components/admin/serverPage.tsx']) {
    assert.ok(files.includes(f), `${f} 不在扫描面里 —— 未跟踪的新文件不会被任何全仓守卫看到`);
  }
});

// ── 出款代币钉在单据上(2026-09-02 第二轮盘点 #1)──────────────────────────────
//
// 判据一句话:**一张单据从创建到终结要经过几个消费方?它们读的值在这段时间里会不会被人改?**
// 会改的,就必须在建单那一刻快照到单据上。
//
// 这条之所以存在:出款代币原本是代码常量(改它要发版),2026-09-02 变成了平台后台
// 一个单选按钮 —— 而派单 / 链上确认 / 防重复支付探测 / 中心侧核对四处都在"用到的那一刻"
// 重新去问它。最重的一档是**双付**:防重复探测拿新币去找旧币那笔转账,找不到就再发一次。
test('建单必须带上出款代币,不许缺了还建出来', () => {
  const wd = strip(read('src/lib/withdrawals.ts'));
  assert.match(wd, /if \(args\.network && \(!args\.payoutTokenContract \|\| args\.payoutTokenDecimals == null\)\)/,
    '建单入口没有拦「链上出款却没带币」—— 缺了会建出一张永远派不出去的单');
  const create = regionFrom(wd, 'return tx.transaction.create', '});', '建单');
  assert.match(create, /payoutTokenContract: args\.payoutTokenContract/, '建单时没把合约写进单据');
  assert.match(create, /payoutTokenDecimals: args\.payoutTokenDecimals/, '建单时没把小数位写进单据');
});

test('出款四处一律读单据上钉住的币,不读当前配置', () => {
  // 反面钉法「`cfg.payoutToken` 的 contract / decimals 只允许出现在建单那一处」已并进
  // test/singleSiteRegistry.test.ts G2-08(2026-09-11 T09,精确模式;T08 的两个已知实例一并搬过去)。
  // 那一处是全仓唯一允许决定「是哪个币」的地方 —— 决定完当场钉进单据。

  // 正面:四个消费方各自读的是单据字段
  for (const [f, needle] of [
    ['src/lib/withdrawals.ts', /payoutBaseUnits\(netCents, c\.payoutTokenDecimals\)/],
    ['src/lib/withdrawals.ts', /payoutBaseUnits\(netCents, pre\.payoutTokenDecimals\)/],
    ['src/integrations/payoutWatcher.ts', /payoutBaseUnits\(netCents, pinnedDecimals\)/],
    ['src/lib/payoutProbe.ts', /address: args\.tokenContract/],
    ['src/lib/centralRecon.ts', /tokenContract: w\.payoutTokenContract/],
  ] as const) {
    assert.match(strip(read(f)), needle, `${f} 没有改读单据上钉住的出款代币`);
  }
});

test('钉不到币的历史单不派单、不确认,而且留痕', () => {
  // 回落到当前配置看起来更"稳",实际是把「配置中途被改」那个洞原样留着。
  // 而静默跳过又会让单子停在「排队中」,和"签名器没起来"长得一模一样 —— 所以要留痕。
  const wd = strip(read('src/lib/withdrawals.ts'));
  assert.match(wd, /if \(!c\.payoutTokenContract \|\| c\.payoutTokenDecimals == null\) \{\s*await noteMissingPinnedToken/,
    '派单没有拦住"单据上没钉币"的历史行');
  assert.match(wd, /data: \{ payoutError: '单据上没有出款代币/, '拦住了但没留痕 —— 运营看到的还是「排队中」');
  const pw = strip(read('src/integrations/payoutWatcher.ts'));
  assert.match(pw, /errors\.push\(`\$\{r\.id\}: 单据上没有出款代币/, '链上确认侧没有把"钉不到币"报出来');
});

test('每条链至多一个出款代币 —— 由部分唯一索引保证,不是应用层校验', () => {
  // Prisma 的 @@unique 表达不了带条件的唯一索引,所以它是一条裸 SQL。
  // 守卫钉的是**它被写进了交接步骤**:没执行的后果是两个超管同时切出款币时
  // 留下两行 isPayout=true,生效值变成表里的偶然顺序。
  const schema = read('prisma/schema.prisma');
  assert.match(schema, /CREATE UNIQUE INDEX IF NOT EXISTS "ChainToken_one_payout_per_network"/,
    'schema 里没有写明这条索引 —— db push 不会替你建它');
  // 「交接文档里有这条索引的执行步骤」已并进 test/handover.test.ts G1-26(2026-09-11 T09)。
  // 写入侧仍要包在事务里:撞索引时不能留下"全清了但没设新的"的中间态
  const api = strip(read('src/app/api/platform/tokens/route.ts'));
  assert.match(api, /prisma\.\$transaction\(async \(tx\) => \{[\s\S]*?updateMany[\s\S]*?upsert/,
    '换出款代币的清旧+设新没有包在一个事务里');
});
