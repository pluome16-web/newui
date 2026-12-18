import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import { repoFiles } from './scanFiles';
import { RISK_TYPE_LABELS } from '../src/lib/riskTypeLabels';
import { CROSS_TENANT_SWEEPS } from '../src/lib/crossTenantSweeps';
import { APPROVAL_ACTIONS } from '../src/lib/approvalSpec';

// ════════════════════════════════════════════════════════════════════════════
// 人工入账统一入口的**接线守卫**(战役「风控与审计整改」T11,PRD `2026-09-18-funds-entry-and-internal-control` §3.1)
//
// 判定口径本身(法币换算 / 状态闸 / 上限默认 / 哈希规整 / payload)由 `manualDepositSpec.test.ts` 喂真实数据形状跑;
// 这里钉**接在了该接的地方**(纪律 ②⁗:函数写对、接错地方,故障形态一模一样),并且**逐落点各一条**(纪律 ②⁷:
// 「至少有一处」不等于「每一处都有」)。行为层由 `scripts/e2e-manual-deposit-http.ts` 走真实路由证明。
// ════════════════════════════════════════════════════════════════════════════

const read = (p: string) => readFileSync(p, 'utf8');
/** 剥注释(块注释 + 整行 / 行尾 `//`):负向断言若命中注释就是永远为真的空转。 */
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');
const code = (p: string) => strip(read(p));

const RUN = 'src/lib/manualDepositRun.ts';
const ENTRY = 'src/lib/manualDeposit.ts';
const CREDIT_FNS = ['creditFiatDeposit', 'confirmCryptoDeposit', 'creditCryptoTransfer'] as const;

// ── ① 路由只许调入口:src/app/api/admin/** 直调三个入账函数即红并点名 ──────────────────────
/** 扫描器本体(可用构造的样例自检 —— 两个方向都要能红能绿)。 */
function findDirectCreditCalls(files: { path: string; text: string }[]): string[] {
  const out: string[] = [];
  for (const f of files) {
    for (const fn of CREDIT_FNS) {
      if (new RegExp(`\\b${fn}\\s*\\(`).test(strip(f.text))) out.push(`${f.path}:${fn}(`);
    }
  }
  return out;
}

test('路由直调守卫自检:直调入账函数的路由会被点名;只调入口的路由是干净的', () => {
  const bad = findDirectCreditCalls([
    { path: 'src/app/api/admin/x/route.ts', text: "import { creditFiatDeposit } from '@/lib/deposits';\nawait creditFiatDeposit({ orderId });" },
    { path: 'src/app/api/admin/y/route.ts', text: 'const r = await confirmCryptoDeposit({ orderId, txHash });' },
    { path: 'src/app/api/admin/z/route.ts', text: 'await creditCryptoTransfer({ network });' },
  ]);
  assert.deepEqual(bad, [
    'src/app/api/admin/x/route.ts:creditFiatDeposit(',
    'src/app/api/admin/y/route.ts:confirmCryptoDeposit(',
    'src/app/api/admin/z/route.ts:creditCryptoTransfer(',
  ], '扫描器没点出直调入账函数的路由');
  assert.deepEqual(findDirectCreditCalls([
    { path: 'src/app/api/admin/ok/route.ts', text: "import { submitManualDeposit } from '@/lib/manualDeposit';\n// 以前这里直调 creditFiatDeposit(…)\nawait submitManualDeposit(actor, req);" },
  ]), [], '注释里提到旧写法被当成了直调 —— 红在正确的代码上');
});

test('路由只许调入口:src/app/api/admin/** 里没有任何一处直调 creditFiatDeposit / confirmCryptoDeposit / creditCryptoTransfer', () => {
  const paths = repoFiles(/^src\/app\/api\/admin\/.*\.tsx?$/);
  assert.ok(paths.length >= 40, `只扫到 ${paths.length} 个 admin 接口文件 —— 扫描面塌了,守卫在空转`);
  for (const must of ['src/app/api/admin/deposits/[id]/route.ts', 'src/app/api/admin/deposits/manual-credit/route.ts', 'src/app/api/admin/settlements/route.ts']) {
    assert.ok(paths.includes(must), `${must} 不在扫描集合里 —— 本批要守的那个文件没被扫到`);
  }
  const bad = findDirectCreditCalls(paths.map((path) => ({ path, text: read(path) })));
  assert.deepEqual(bad, [],
    `这些 admin 路由直调了入账函数,绕过了人工入账入口的上限 / 原因 / 哈希 / 状态 / 审批闸:\n${bad.join('\n')}\n改法:调 \`@/lib/manualDeposit\` 的 submitManualDeposit / requerySgpayDeposit。`);
});

// 三个路由**各钉一条**:合并成「至少一个路由调了入口」的话,删掉其中一个照样绿。
test('确认到账 / 反查路由:走入口(submitManualDeposit + requerySgpayDeposit),金额与哈希由请求带给入口', () => {
  const src = code('src/app/api/admin/deposits/[id]/route.ts');
  assert.match(src, /from '@\/lib\/manualDeposit'/, '确认到账路由没引入口');
  assert.match(src, /submitManualDeposit\(actor, \{\s*kind: 'confirm'/, '确认到账没走入口');
  assert.match(src, /requerySgpayDeposit\(actor,/, 'SGPay 反查没走入口');
  assert.match(src, /receivedAmount:\s*parsed\.data\.receivedAmount/, '法币实到金额没传给入口 —— 又按下单金额入账了');
  assert.match(src, /txHash:\s*parsed\.data\.txHash/, '加密单的链上哈希没传给入口 —— 只能落回 manual_<id> 占位');
  assert.doesNotMatch(src, /manual_\$\{/, '又出现了 manual_<id> 占位哈希');
});

test('手工补记路由:走入口', () => {
  const src = code('src/app/api/admin/deposits/manual-credit/route.ts');
  assert.match(src, /submitManualDeposit\(\s*\{[^}]*\},\s*\{\s*kind: 'manual'/, '手工补记没走入口');
  assert.match(src, /if \(out\.pending\) return jsonOk\(\{ pending: true/, '补记转审批的响应没告诉运营已提交审批');
});

// 2026-09-25 T5 第②段:结算导入改只读核对(D-414 ④)——路由不再走人工入账入口
// (没有原因、没有审批闸,读它的意义变成了「核对」不是「入账」),改调只读服务层。
test('结算导入路由:走只读服务层(不经人工入账入口),不要求原因,响应带逐行结果', () => {
  const src = code('src/app/api/admin/settlements/route.ts');
  assert.match(src, /from '@\/lib\/reconStatementImport'/, '结算导入路由没引只读核对服务层');
  assert.match(src, /importSettlementStatement\(/, '结算导入没调 importSettlementStatement');
  assert.doesNotMatch(src, /submitManualDeposit\(/, '结算导入路由又走了人工入账入口 —— 会重新变成入账支');
  assert.doesNotMatch(src, /reason/, '结算导入的 zod / 调用里又出现了 reason —— 只读核对不该要求原因');
  assert.doesNotMatch(src, /creditFiatDeposit\(|confirmCryptoDeposit\(|creditCryptoTransfer\(/, '结算导入路由直调了入账函数 —— 只读核对不许碰记账执行层');
});

// ── ② 审批执行器只调入口的执行层,一行判定都不抄 ─────────────────────────────────────────
test('审批执行器:deposit.manualCredit 只调 runManualDeposit,不直调入账函数、不自己判上限', () => {
  const src = code('src/lib/approvalActions.ts');
  const exec = regionFrom(src, "const depositManualCredit: ApprovalActionDef", 'const promoPayload = z.object(', '人工入账执行器');
  assert.match(exec, /runManualDeposit\(\{ tenantId: ctx\.tenantId, actorLabel: ctx\.actorLabel \}, p\)/, '执行器没调 runManualDeposit,或调用身份不是「提交人」');
  for (const bad of [...CREDIT_FNS, 'manualCreditDeposit', 'manualCreditLimits', 'overManualCreditLimit', 'findTxHashUse', 'statusRefusal']) {
    assert.doesNotMatch(exec, new RegExp(`\\b${bad}\\b`), `执行器里出现了 ${bad} —— 判定被抄了一份,走审批和不走审批会漂移`);
  }
  assert.match(exec, /manualDepositPayloadSchema/, '执行器的 payload 不是共用的那一份 schema');
  assert.match(src, /'deposit\.manualCredit': depositManualCredit as AnyApprovalActionDef/, '动作没进注册表');
});

test('审批动作:key 不改名(在途单子可执行),标签改「人工入账」', () => {
  const a = APPROVAL_ACTIONS.find((x) => x.key === 'deposit.manualCredit');
  assert.ok(a, 'deposit.manualCredit 从注册表里消失了 —— 在途审批单会变成「未知动作」');
  assert.equal(a.label, '人工入账');
  assert.equal(a.submitPermission, 'deposits.review', '权限不许变(确认到账 deposits.review)');
});

// ── ③ 自动路径不传 guard(行为一字不变)──────────────────────────────────────────────────
// T8i(2026-09-29):TRON 扫链 / 重扫的入账调用搬进了两者共用的 `tronDepositIntake.ts`(跟着真实改动加一行,不是为了变绿)。
const AUTO_CALLERS = [
  'src/integrations/chainWatcher.ts', 'src/lib/depositRescan.ts', 'src/lib/tronDepositIntake.ts', 'src/app/api/integrations/payments/[channel]/route.ts',
  'src/lib/sgpayCallback.ts', 'src/lib/sgpayPoll.ts',
];
for (const file of AUTO_CALLERS) {
  test(`自动路径 ${file}:入账调用不传 guard(扫链 / 回调 / 轮询的行为一字不变)`, () => {
    const src = code(file);
    assert.ok(CREDIT_FNS.some((fn) => src.includes(`${fn}(`)), `${file} 里找不到入账调用 —— 守卫已失去目标`);
    assert.doesNotMatch(src, /\bguard\s*:/, `${file} 给入账函数传了 guard —— 自动路径会开始按人工入账的规矩判`);
  });
}

// ── ④ 入账函数:guard 在锁内、先于「已入账」的幂等短路 ───────────────────────────────────
test('入账函数的 guard:可选;确认类在订单行锁之后、幂等短路之前执行;补记在事务最前面', () => {
  const src = code('src/lib/deposits.ts');
  for (const [name, next] of [['confirmCryptoDeposit', 'export interface CreditCryptoResult'], ['creditFiatDeposit', 'export async function reverseDeposit'], ['creditCryptoTransfer', 'async function noteIfDuplicateArrival']] as const) {
    const body = regionFrom(src, `export async function ${name}(`, next, `${name} 函数体`);
    assert.match(body, /guard\?: DepositCreditGuard/, `${name} 没有可选的 guard 参数`);
    const at = body.indexOf('if (args.guard) await args.guard(tx)');
    assert.ok(at > body.indexOf('$transaction('), `${name} 的 guard 不在入账事务里`);
    if (name !== 'creditCryptoTransfer') {
      assert.ok(body.lastIndexOf('FOR UPDATE', at) > body.indexOf('$transaction('), `${name} 的 guard 在订单行锁之前 —— 读到的状态不算数`);
      assert.ok(at < body.indexOf("if (fresh?.status === 'CREDITED')"), `${name} 的 guard 排在「已入账」幂等短路之后 —— 已入账的单子会被当成成功静默返回`);
      assert.match(body, /if \(order\.status === 'CREDITED' && !args\.guard\)/, `${name} 事务外的早退没让位给 guard`);
    } else {
      assert.ok(at < body.indexOf('let existing = await tx.depositOrder.findUnique'), 'creditCryptoTransfer 的 guard 不在事务最前面');
    }
  }
});

test('法币「本笔入账美元分」只有一份口径:creditFiatDeposit 与入口的上限判定都调 fiatCreditUsd,谁也不自己换算', () => {
  const dep = code('src/lib/deposits.ts');
  const fiat = regionFrom(dep, 'export async function creditFiatDeposit(', 'export async function reverseDeposit', 'creditFiatDeposit 函数体');
  assert.match(fiat, /fiatCreditUsd\(order, \{ amount: args\.receivedAmount, currency: args\.receivedCurrency \}\)/, '入账没调共用的 fiatCreditUsd');
  assert.doesNotMatch(fiat, /\btoUsdCents\(|\bfiatCentsToUsdCents\(|\bcnyToCents\(/, '入账里又自己换算了一遍 —— 上限按 A 口径判、入账按 B 口径入');
  const crypto = regionFrom(dep, 'export async function confirmCryptoDeposit(', 'export interface CreditCryptoResult', 'confirmCryptoDeposit 函数体');
  assert.match(crypto, /cryptoOrderUsd\(order, args\.amount\)/, '加密确认没调共用的 cryptoOrderUsd');
  assert.doesNotMatch(crypto, /\btoUsdCents\(/, '加密确认里又自己换算了一遍');
  const run = code(RUN);
  const plan = regionFrom(run, 'async function planConfirm(', 'async function creditConfirm(', '确认到账预检');
  assert.match(plan, /fiatCreditUsd\(order, \{ amount: receivedAmount \}\)/, '入口的法币上限判定没调共用的 fiatCreditUsd');
  assert.match(plan, /cryptoOrderUsd\(order\)/, '入口的加密上限判定没调共用的 cryptoOrderUsd');
  assert.doesNotMatch(run, /\btoUsdCents\(/, '入口执行层里出现了自己的 toUsdCents 换算');
  // 2026-09-25 T5 第②段:结算导入改只读核对后,金额比较搬进纯层 `reconStatementSpec.ts`
  // (`manualDepositRun.ts` 不再有它的代码)—— 同一条「不许另写一套换算」的口径,换到新文件断言。
  const spec = code('src/lib/reconStatementSpec.ts');
  assert.match(spec, /fiatCreditUsd\(/, '结算导入的金额比较没调共用的 fiatCreditUsd');
  assert.doesNotMatch(spec, /\btoUsdCents\(|\bfiatCentsToUsdCents\(|\bcnyToCents\(/, '结算导入里又自己换算了一遍 —— 与 SGPay 判金额不符各算一遍');
});

// ── ⑤ 执行层:逐来源各钉一条 ────────────────────────────────────────────────────────────
const LIMIT_THROW = /if \(overManualCreditLimit\(calc\.usdCents, cap\)\) throw new ManualDepositError\(overLimitMessage\(calc\.usdCents, cap\)\)/;

test('上限在执行那一刻读(走审批的也是):limitCents 现读租户配置;四种来源的预检都调它', () => {
  const run = code(RUN);
  assert.match(regionFrom(run, 'async function limitCents(', 'export async function findTxHashUse(', '读上限'), /manualCreditLimits\(await tenantById\(tenantId\)\)\.maxPerTxCents/, '上限不是现读租户配置');
  assert.match(regionFrom(run, 'async function planConfirm(', 'async function creditConfirm(', '确认到账预检'), /const cap = await limitCents\(ctx\.tenantId\)/, '确认到账预检没读上限');
  assert.match(regionFrom(run, 'async function planManual(', 'async function creditManual(', '补记预检'), /const cap = await limitCents\(ctx\.tenantId\)/, '补记预检没读上限');
  // 2026-09-25 T5 第②段:结算导入改只读核对后不再入账,也就不再有「单笔上限」这道闸 ——
  // 原第四种来源(结算导入)的读上限断言随 `runSettlementImport` 一起删除,不是漏加。
});

test('法币确认到账:状态闸 · 原因必填 · 上限 · 入账时状态复检(锁内)· 落 manual_credit 标记', () => {
  const run = code(RUN);
  const plan = regionFrom(run, 'async function planConfirm(', 'async function creditConfirm(', '确认到账预检');
  const fiat = regionFrom(plan, "if (p.source === 'fiat_confirm') {", "if (order.method !== 'CRYPTO')", '法币分支');
  assert.match(plan, /statusRefusal\(order\.status, MANUAL_CONFIRM_STATUSES\)/, '确认到账没过状态闸');
  assert.match(plan, /need\(p\.reason, '请填写确认到账的原因/, '确认到账没要求原因');
  assert.match(fiat, LIMIT_THROW, '法币确认到账没判上限,或超限了没抛');
  const cred = regionFrom(run, 'async function creditConfirm(', 'type ManualPayload =', '确认到账执行');
  const fiatCall = regionFrom(cred, 'creditFiatDeposit({', 'confirmCryptoDeposit({', '法币入账调用');
  assert.match(fiatCall, /receivedAmount: plan\.receivedAmount/, '法币入账没带实到金额');
  assert.match(fiatCall, /guard: orderStatusGuard\(order\.id, MANUAL_CONFIRM_STATUSES\)/, '法币入账没挂锁内的状态复检');
  assert.match(cred, /raiseManualCreditFlag\(\{[\s\S]*?source: p\.source/, '确认到账没落 manual_credit 标记');
});

test('加密确认到账:必带链上哈希 · 全平台判重(提交时 + 入账事务锁内再查)· 上限 · 状态闸 · 标记', () => {
  const run = code(RUN);
  const plan = regionFrom(run, 'async function planConfirm(', 'async function creditConfirm(', '确认到账预检');
  const crypto = regionFrom(plan, "if (order.method !== 'CRYPTO')", null, '加密分支');
  assert.match(crypto, /txHash\.length < MIN_TX_HASH_LEN\) \{\s*throw new ManualDepositError\('加密订单确认到账必须填写链上交易哈希/, '加密确认到账没要求哈希 —— 又能用占位了');
  assert.match(crypto, LIMIT_THROW, '加密确认到账没判上限,或超限了没抛');
  assert.match(crypto, /const used = await findTxHashUse\(prisma, txHash\);\s*if \(used\) throw new ManualDepositError\(txHashUsedMessage\(used, ctx\.tenantId\)\)/, '加密确认到账提交时没查全平台哈希');
  const cred = regionFrom(run, 'async function creditConfirm(', 'type ManualPayload =', '确认到账执行');
  const cryptoCall = regionFrom(cred, 'confirmCryptoDeposit({', 'await raiseManualCreditFlag', '加密入账调用');
  assert.match(cryptoCall, /guard: allGuards\(orderStatusGuard\(order\.id, MANUAL_CONFIRM_STATUSES\), txHashGuard\(ctx\.tenantId, plan\.txHash!\)\)/, '加密入账没挂「状态复检 + 哈希锁内再查」');
  assert.match(cryptoCall, /txHash: plan\.txHash!/, '入账用的不是运营填的哈希');
});

test('手工补记:原因必填 · 必带哈希 · 上限 · 全平台判重(提交时 + 事务锁内)· 只在入账成功时落标记', () => {
  const run = code(RUN);
  const plan = regionFrom(run, 'async function planManual(', 'async function creditManual(', '补记预检');
  assert.match(plan, /need\(p\.reason, '请填写补记原因'\)/, '补记没要求原因');
  assert.match(plan, /txHash\.length < MIN_TX_HASH_LEN\) throw new ManualCreditError\('请填写链上交易哈希'\)/, '补记没要求哈希');
  assert.match(plan, /if \(overManualCreditLimit\(usdCents, cap\)\) throw new ManualCreditError\(overLimitMessage\(usdCents, cap\)\)/, '补记没判上限,或超限了没抛');
  assert.match(plan, /const used = await findTxHashUse\(prisma, txHash\);\s*if \(used\) throw new ManualCreditError\(txHashUsedMessage\(used, ctx\.tenantId\)\)/, '补记提交时没查全平台哈希(只查本租户的老形态?)');
  assert.doesNotMatch(plan, /externalId:\s*\{\s*startsWith/, '补记又按本租户的 externalId 判重了 —— 跨租户同一哈希能各入一次');
  const cred = regionFrom(run, 'async function creditManual(', 'export async function checkManualDeposit(', '补记执行');
  assert.match(cred, /guard: txHashGuard\(ctx\.tenantId, plan\.txHash\)/, '补记入账没挂锁内的哈希再查');
  assert.match(cred, /if \(result\.status === 'credited'\) \{\s*await raiseManualCreditFlag\(/, '标记不是只在入账成功时落');
});

test('哈希闸:先取 64 位 advisory 锁再查全平台(锁与查询都在入账事务里);查询刻意不带租户条件、REVERSED 也算入过账', () => {
  const run = code(RUN);
  const g = regionFrom(run, 'export function txHashGuard(', 'export function orderStatusGuard(', '哈希闸');
  const lock = g.indexOf('pg_advisory_xact_lock(hashtextextended(');
  assert.ok(lock >= 0, '哈希闸没取 advisory 锁(或用了 32 位 hashtext)—— 并发的两笔同哈希会各入一次');
  assert.ok(lock < g.indexOf('findTxHashUse(tx, hash)'), '哈希闸先查后锁 —— 锁不住');
  assert.doesNotMatch(g, /hashtext\(/, '用了 32 位 hashtext(money-and-ledger「加锁纪律」)');
  const find = regionFrom(run, 'export async function findTxHashUse(', 'export function txHashGuard(', '哈希判重查询');
  assert.match(find, /txHash: \{ in: txHashVariants\(hash\) \}, status: \{ in: \['CREDITED', 'REVERSED'\] \}/, '判重查询的形状变了(登记表的 anchor 要一起改)');
  assert.doesNotMatch(regionFrom(find, 'where: {', 'select:', '判重查询的 where'), /tenantId/, '哈希判重又带了租户条件 —— 换个租户同一个哈希又能入一次');
  assert.doesNotMatch(strip(read('src/lib/manualDepositSpec.ts')), /tenantId: (used|other)\.tenantId|租户 ?id/, '拒绝文案的模板里出现了租户信息');
});

test('哈希跨租户查询登记在 crossTenantSweeps(带 anchor),tenantScopeGuard 的放行键没动', () => {
  const s = CROSS_TENANT_SWEEPS.find((x) => x.file === RUN && x.symbol === 'findTxHashUse');
  assert.ok(s, '哈希跨租户查询没在 crossTenantSweeps 登记 —— tenantScopeGuard 会红,或有人改了守卫放行键去过');
  assert.equal(s.model, 'depositOrder');
  assert.match(s.anchor, /txHash: \{ in: txHashVariants\(hash\) \}/, '登记的 anchor 没钉到那一句查询');
  assert.match(s.reason, /只用于拒绝判定|不给任何租户展示/, '登记理由没写「结果不给任何租户看」(判据 ②)');
  const guardSrc = strip(read('test/tenantScopeGuard.test.ts'));
  assert.doesNotMatch(guardSrc, /manualDepositRun|findTxHashUse/, 'tenantScopeGuard 里出现了本批的名字 —— 是不是改了放行键?');
});

// 2026-09-25 T5 第②段:结算导入改只读核对 —— `runSettlementImport`(整批原因 / 逐行上限 / 逐行
// 入账 / 状态复检)整个函数已删除,上面那条测的判据**代码本身不在了**。新形状(只读核对、五种结果、
// 整批一个事务)由纯层 `reconStatementSpec.ts` 与服务层 `reconStatementImport.ts` 承担,
// 逐格判定断言见 `test/reconStatementSpec.test.ts`(纯层,无 IO);事务原子性 / 差错单 / 审计等
// 需要真实数据库的行为断言,按本仓库既有分工(DB 行为走 E2E 脚本,`test/` 只放纯层与静态断言),
// 见 `scripts/e2e-recon-statement.ts`。

// ── ⑥ 入口:预检 → 审批闸 → 执行;闸开时一分不入 ───────────────────────────────────────────
test('入口 submitManualDeposit:先预检、再过审批闸、闸开就返回(不执行)、闸关才执行', () => {
  const src = code(ENTRY);
  const fn = regionFrom(src, 'export async function submitManualDeposit(', 'export async function requerySgpayDeposit(', '提交入口');
  const iCheck = fn.indexOf('await checkManualDeposit(ctx, payload)');
  const iGate = fn.indexOf('requireApproval({');
  const iPending = fn.indexOf('if (pending) {');
  const iRun = fn.indexOf('runManualDeposit(ctx, payload)');
  assert.ok(iCheck >= 0 && iGate > iCheck && iPending > iGate && iRun > iPending, '入口的顺序不是 预检 → 审批闸 → 转审批返回 → 执行');
  // 闸必须对四种来源**无条件**过一遍:套一个 `if (来源 !== …)` 就是某一种来源永远绕过闸(结算导入「批准前就入账」的形态)。
  assert.doesNotMatch(regionFrom(fn, 'let pending', 'requireApproval({', '审批闸之前'), /\bif\b|\?|&&|\|\|/, '审批闸被套了条件 —— 某些来源会绕过闸');
  const pendingBlock = regionFrom(fn, 'if (pending) {', 'return { pending: false', '转审批分支');
  // 锚随形状改(T14 给响应加了 `approverHint`「等谁批」)——**意图不变**:转审批分支返回的是
  // 「已提交审批 + 这张单的 id + 要几人批」,而不是去执行入账。
  assert.match(pendingBlock, /return \{ pending: true, approvalId: pending\.id, requiredCount: pending\.requiredCount\b/, '转审批分支没有返回「已提交审批」');
  assert.match(pendingBlock, /approverHint: pending\.approverHint/, '转审批时没告诉运营等谁批');
  assert.doesNotMatch(pendingBlock, /runManualDeposit\(/, '转审批分支里执行了入账 —— 批准前就入了账');
  assert.match(fn, /actionKey: 'deposit\.manualCredit'/, '入口没挂审批闸');
  assert.match(fn, /e instanceof ApprovalError\) await auditManualDepositRefusal\(/, '提交审批被拒没有留痕');
  assert.match(src, /operatorId: actor\.operatorId,/, '审批单的提交人不是操作员本人');
});

test('入口:审批单的去重对象 —— 确认到账按订单、补记按链上哈希(同地址不同转账互不挡)、结算导入按内容指纹', () => {
  const src = code(ENTRY);
  const t = regionFrom(src, 'function targetIdOf(', 'function pendingAuditOf(', '去重对象');
  assert.match(t, /return \(p as Extract<ManualDepositPayload, \{ orderId: string \}>\)\.orderId/, '确认到账的去重对象不是订单');
  assert.match(t, /normalizeTxHash\(\(p as Extract<ManualDepositPayload, \{ network: string \}>\)\.txHash\)/, '补记的去重对象不是哈希(现状按收款地址 = 误挡同地址的合法多笔补记)');
  assert.doesNotMatch(t, /toAddress/, '补记的去重对象又是收款地址了');
  assert.match(t, /return undefined;\s*\}\s*$/, '结算导入应无去重对象(按 payloadHash)');
});

test('SGPay 反查:走状态闸(含已过期)+ 锁内复检 + 必须留痕;不受上限、不进审批闸、不落 manual_credit 标记、不要求原因', () => {
  const src = code(ENTRY);
  const rq = regionFrom(src, 'export async function requerySgpayDeposit(', null, 'SGPay 反查函数');
  assert.match(rq, /statusRefusal\(order\.status, SGPAY_REQUERY_STATUSES\)/, '反查没过状态闸');
  assert.match(rq, /guard: orderStatusGuard\(order\.id, SGPAY_REQUERY_STATUSES\)/, '反查没挂锁内的状态复检 —— 已入账的单子又会被当成幂等成功静默返回');
  assert.match(rq, /action: 'deposit\.sgpayRequery'/, '反查的成功审计动作名变了');
  assert.match(rq, /via: 'requery'/, '反查的来源标记变了');
  for (const bad of ['overManualCreditLimit', 'manualCreditLimits', 'requireApproval', 'manual_credit', 'raiseManualCreditFlag', 'need\\(']) {
    assert.doesNotMatch(rq, new RegExp(bad), `反查里出现了 ${bad.replace('\\\\', '')} —— 反查不受上限 / 不进闸 / 不落标记 / 不要求原因(PRD §3.1 表)`);
  }
  assert.doesNotMatch(src, /manual_credit|raiseManualCreditFlag/, '入口文件里出现了 manual_credit 标记 —— 反查那一支会被带上');
});

// ── ⑦ manual_credit 标记:三种人工来源各一处,标记名单源 ────────────────────────────────
// 2026-09-25 T5 第②段:结算导入改只读核对后不再入账,也就不再落 manual_credit 标记(它复核的是
// 「人入的账」,只读核对没有任何一笔账)——四种来源收窄成三种,调用点数随之从 3 改 2。
test('manual_credit 标记:执行层人工来源各写一处(确认到账 · 补记 · 不明来款认领),写库一律经 riskFlagType', () => {
  const run = code(RUN);
  assert.equal((run.match(/riskFlag\.create\(/g) ?? []).length, 1, '写标记只许有一处(raiseManualCreditFlag),别各写一份');
  assert.match(regionFrom(run, 'async function raiseManualCreditFlag(', 'interface Snap', '标记写入'), /type: riskFlagType\('manual_credit'\)[\s\S]*?\.catch\(\(\) => \{\}\)/, '标记不是经 riskFlagType 写、或没吞异常(标记写不进去不该回滚已入账的钱)');
  const calls = run.match(/await raiseManualCreditFlag\(/g) ?? [];
  // 2026-09-28 T12a:不明来款认领给玩家(`runInflowClaimCredit`)入账成功也落一条 —— 运营凭人工判断选了「给谁」,
  // 与确认到账 / 补记同一档复核口径;调用点数随之从 2 改 3。
  assert.equal(calls.length, 3, `raiseManualCreditFlag 调用点应为 3(确认到账 / 补记 / 不明来款认领),实得 ${calls.length}`);
  assert.match(regionFrom(run, 'export async function runInflowClaimCredit(', 'export function executedMetaOf(', '认领执行'), /await raiseManualCreditFlag\(\{[\s\S]*?source: 'unidentified_claim'/, '不明来款认领入账成功没落 manual_credit 标记(或来源没写成 unidentified_claim)');
  assert.equal(RISK_TYPE_LABELS.manual_credit, '人工入账(待复核)', '中文名不是 PO 批的「人工入账(待复核)」');
  for (const f of ['src/app/api/admin/deposits/[id]/route.ts', 'src/app/api/admin/deposits/manual-credit/route.ts', 'src/app/api/admin/settlements/route.ts']) {
    assert.doesNotMatch(code(f), /riskFlag\.create|manual_credit/, `${f} 里又写了标记 —— 走审批的那些笔会没有`);
  }
});

test('旧名「手工补记充值(待复核)」不许再作为风控类型名出现在代码里', () => {
  for (const f of repoFiles(/^src\/.*\.tsx?$/)) {
    const lines = read(f).split('\n').filter((l) => l.includes('手工补记充值') && !l.includes('勘误'));
    // 允许:审批 / 补记沿革注释里叙述「手工补记充值」这件事本身;不许:把它当类型中文名。
    for (const l of lines) assert.doesNotMatch(l, /manual_credit|待复核/, `${f} 还在把 manual_credit 叫「手工补记充值(待复核)」:${l.trim()}`);
  }
});

// ── ⑧ 人工调额报错指路 + 限额页标签 ───────────────────────────────────────────────────────
test('人工调额的三处指路都指向「资金限额」页(不再指向早已搬走的「系统配置→基础设置」)', () => {
  for (const f of ['src/lib/adminAdjust.ts', 'src/app/admin/users/UsersManager.tsx', 'src/lib/rewardScopes.ts']) {
    const s = code(f);
    assert.doesNotMatch(s, /系统配置\s*→\s*基础设置/, `${f} 还在指向「系统配置→基础设置」(调额上限早已搬到资金限额页)`);
    assert.match(s, /资金限额/, `${f} 没有指向「资金限额」页`);
  }
  // 「基础设置」Tab 里确实存在的 ×50 倍数(tenant.ts)不是调额上限,**不在这批范围** —— 别顺手改。
  assert.match(read('src/lib/tenant.ts'), /系统配置→基础设置/, 'tenant.ts 的 ×50 倍数说明被误改了(它指的那个 Tab 确实存在)');
});

test('限额页那一格改名「人工入账单笔上限($)」并说清默认与范围;配置审计的可读名同步', () => {
  const form = read('src/app/admin/limits/LimitsForm.tsx');
  assert.match(form, /label="人工入账单笔上限\(\$\)"/, '资金限额页的标签没改名');
  assert.doesNotMatch(strip(form), /单笔最高手工补记/, '资金限额页还有旧标签');
  assert.match(form, /留空 = 默认 \$1,000;填 0 = 不限;填正数 = 该值/, '说明没写清「留空 = $1,000 / 0 = 不限」');
  assert.match(form, /向 SGPay 反查的金额来自通道,不受它管/, '说明没写反查不受上限管');
  assert.match(strip(read('src/lib/configAudit.ts')), /'deposit\.manualCreditMaxUsd': \{ label: '人工入账单笔上限', fmt: 'usd'/, '配置审计的可读名没同步');
  // 声明 2026-09-30(T39)搬进纯模块 `tenantLimitsZod`(带中文原因),路由按键引用。
  assert.match(strip(read('src/lib/tenantLimitsZod.ts')), /depositManualCreditMaxUsd:\s*z\s*\.number\([^)]*\)\s*\.min\(0,/, '配置键的 zod 声明没了(改上限会被静默剥掉)');
  assert.match(strip(read('src/app/api/admin/tenant/route.ts')), /depositManualCreditMaxUsd:\s*tenantLimitsZod\.depositManualCreditMaxUsd,/, '路由没引用这一键的声明(改上限会被静默剥掉)');
});

// ── ⑨ 后台三个页面:运营填得到 + 真的传出去(服务端要原因 / 哈希,界面就必须有地方填)─────
test('确认到账弹窗:原因必填 · 法币实到金额(留空 = 下单金额)· 加密链上哈希必填 · 缺项说出来 · 转审批说清余额不变', () => {
  const src = strip(read('src/app/admin/deposits/DepositsClient.tsx'));
  assert.match(src, /onClick=\{\(\) => openConfirm\(r\)\}>确认到账</, '确认到账按钮没有打开弹窗');
  assert.doesNotMatch(src, /Popconfirm title="确认已收到款项并入账\?"/, '确认到账又退回 Popconfirm —— 那里塞不下必填原因 / 哈希 / 实到金额');
  assert.match(src, /placeholder="例:银行流水已核对到账/, '弹窗没有原因输入框');
  assert.match(src, /留空 = 按下单金额 \$\{confirmOf\.requestedAmount\} 入账/, '实到金额那格没回显下单金额、没说留空的含义');
  assert.match(src, /链上交易哈希\(必填\)/, '加密单没有哈希输入框');
  assert.match(src, /disabled=\{confirmMissing\.length > 0\}/, '缺项时确认键还能点');
  assert.match(src, /还需填写:\$\{confirmMissing\.join\('、'\)\}/, '确认键点不动却没说缺什么(后台规范:点不动的按钮必须说得出为什么)');
  assert.match(src, /receivedAmount: confirmAmount\.trim\(\)/, '实到金额没传给接口');
  assert.match(src, /txHash: confirmHash\.trim\(\)/, '链上哈希没传给接口');
  assert.match(src, /json\.data\?\.pending\) message\.info\(/, '转审批被报成「操作成功」—— 运营以为钱已经到了');
  // 反查按钮的状态集合与服务端状态闸同一份:不含已失败。
  assert.match(src, /r\.sgpay && \(r\.status === 'EXPIRED' \|\| r\.status === 'CREATED' \|\| r\.status === 'CONFIRMING'\)/, '反查按钮的状态集合与服务端不一致');
});

test('手工补记弹窗:转审批时说清「已提交审批、余额不变」,不落进「未入账」分支被读成失败', () => {
  const src = strip(read('src/app/admin/deposits/ManualCreditModal.tsx'));
  assert.match(src, /if \(json\.data\?\.pending\) \{\s*message\.info\(/, '补记弹窗没处理转审批的响应');
  assert.match(src, /全平台只能入账一次/, '弹窗警示没写哈希全平台只能入账一次');
  assert.match(src, /没配 = \$1,000/, '弹窗警示没写上限默认值');
});

// 2026-09-25 T5 第②段:结算导入改只读核对(D-414 ④)—— 没有整批原因、没有审批闸,
// 也就没有「已入账 / 已拒绝」这两档;换成五种只读核对结果,断言随界面形状一起改,
// 判据不变:**填得到 · 点得动 · 结果看得见 · 没有「已入账」这类误导字样**。
test('结算导入:不要求原因(只读核对)· 五种结果面板 · 差错行能去差错台 · 没有「已入账」这类字样', () => {
  // T11a:导入卡片 / 本次结果 / 批次表原样搬到「法币渠道对账」页的「流水文件核对」页签,断言跟着文件走,判据不变。
  const src = strip(read('src/app/admin/reconciliation/fiat/StatementFileTab.tsx'));
  assert.doesNotMatch(src, /导入原因/, '结算导入的界面上又出现了原因输入框 —— 只读核对不该要求原因');
  assert.doesNotMatch(src, /已入账|走审批|转审批/, '只读核对的界面上出现了「已入账 / 走审批」这类字样 —— 会让运营以为钱已经进了账');
  assert.match(src, /一分不入账/, '界面上没有说清「一分不入账」');
  assert.match(src, /本次核对结果/, '没有逐行结果面板');
  for (const k of ['已匹配', '金额不符', '待到账', '挂账', '重复认领']) {
    assert.ok(src.includes(k), `逐行结果缺「${k}」这一档`);
  }
  assert.match(src, /title: '原因', dataIndex: 'reason'/, '逐行结果没有「原因」列');
  assert.match(src, /去差错台/, '差错行没有指向差错台的操作(哪怕只是列表链接,不是深链)');
  assert.match(src, /href="\/admin\/reconciliation\/exceptions"/, '差错台链接没有指向 /admin/reconciliation/exceptions');
});
