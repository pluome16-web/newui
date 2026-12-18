import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { reconDiffView, reconDiffDecimalsOf } from '../src/lib/reconExceptionSpec';
import { isBelowMinPlaceholder } from '../src/lib/cryptoReconSpec';
import { humanSnapshotEntries, snapshotValueView, snapshotFieldLabel, snapshotBaseUnitsText, isBaseUnitsKey } from '../src/lib/reconSnapshotDisplay';
import { getAction } from '../src/lib/approvalActions';
import { gateOffNote } from '../src/app/admin/approvals/approvalsShared';

// 战役「对账优化」T41 · 走查前修复(D-651 十条里的纯层部分)。服务层与页面:
// 驳回当场退回 → `scripts/e2e-recon-exceptions.ts` ⑧l / ⑧p 与 `e2e-recon-exceptions-http.ts` ③;
// 低于最低额代建 → `scripts/e2e-recon-support-claim.ts`「T41」段;其余各页 → verify/t41/live-verify.md。

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const RAW_MINOR = /-?\d{4,} (USD|USDT|USDC|CNY)\b/; // 裸的最小单位整数 + 单位(走查原文「-12600 USD」的形状)

// ── 第 2 条:差额的人看写法 ─────────────────────────────────────────────────────
test('第 2 条:美元口径 -12600 分 → -$126.00(不是 -12600 USD)', () => {
  const v = reconDiffView({ diffMinor: '-12600', diffUsdCents: '-12600', diffUnit: 'USD', decimals: reconDiffDecimalsOf({ diffUnit: 'USD' }) });
  assert.equal(v.text, '-$126.00');
  assert.equal(v.usd, '-$126.00');
  assert.equal(v.original, null, '原币种就是结算币时不重复写一遍');
  assert.doesNotMatch(v.text, RAW_MINOR);
});

test('第 2 条:法币原币种按该币种小数位换算(CNY 两位)', () => {
  const v = reconDiffView({ diffMinor: -90000n, diffUsdCents: -12600n, diffUnit: 'CNY', decimals: reconDiffDecimalsOf({ diffUnit: 'CNY' }) });
  assert.equal(v.text, '-$126.00(原币种 -¥900.00)');
});

test('第 2 条:代币按单上快照的链上小数位换算(USDT 6 位,不是 money.ts 的记账刻度 8 位)', () => {
  const decimals = reconDiffDecimalsOf({ diffUnit: 'USDT', theirsSnapshot: { tokenSymbol: 'USDT', decimals: 6 } });
  assert.equal(decimals, 6);
  const v = reconDiffView({ diffMinor: '-1500000', diffUsdCents: null, diffUnit: 'USDT', decimals });
  assert.equal(v.text, '-1.5 USDT');
  const withUsd = reconDiffView({ diffMinor: 25_000_000n, diffUsdCents: 2500n, diffUnit: 'USDT', decimals });
  assert.equal(withUsd.text, '$25.00(原币种 25 USDT)');
});

test('第 2 条:代币小数位取不到 → 不猜、不出现裸整数(USDT 在 money.ts 登记的是 8 位记账刻度,不许拿来用)', () => {
  assert.equal(reconDiffDecimalsOf({ diffUnit: 'USDT', theirsSnapshot: {} }), null);
  assert.equal(reconDiffDecimalsOf({ diffUnit: 'USDT' }), null);
  assert.equal(reconDiffDecimalsOf({ diffUnit: 'USDT', theirsSnapshot: { decimals: '6' } }), null, '字符串不认');
  const noUsd = reconDiffView({ diffMinor: '-1500000', diffUsdCents: null, diffUnit: 'USDT', decimals: null });
  assert.doesNotMatch(noUsd.text, /1500000/);
  assert.match(noUsd.text, /换算不了/);
  const withUsd = reconDiffView({ diffMinor: '-1500000', diffUsdCents: '-150', diffUnit: 'USDT', decimals: null });
  assert.equal(withUsd.text, '-$1.50', '有美元就只写美元,原币种一格不显示');
});

test('第 2 条:两边都空 → (无差额)', () => {
  assert.equal(reconDiffView({ diffMinor: null, diffUsdCents: null, diffUnit: null, decimals: null }).text, '(无差额)');
});

const close = getAction('recon.exceptionClose');
const payload = (over: Record<string, unknown> = {}) => ({
  exceptionId: 'ex1', reason: 'CONFIRMED_UNRECOVERABLE', note: '走查', dimension: 'D08', kind: 'amount_diff',
  diffMinor: '-12600', diffUsdCents: '-12600', diffUnit: 'USD', ...over,
});

test('第 2、7 条:复核审批摘要 —— 差额 -$126.00、不追回金额同一个数、细类写中文名(同一句也用在驳回弹窗)', () => {
  const t = close.summary(payload()).text;
  assert.match(t, /差额 -\$126\.00/);
  assert.match(t, /不追回金额 = 单上差额 -\$126\.00/);
  assert.match(t, /细类 金额不符/);
  assert.doesNotMatch(t, RAW_MINOR, `摘要里出现了裸的最小单位整数:${t}`);
  assert.doesNotMatch(t, /amount_diff/);
});

test('第 2 条:代币差额单的摘要按 payload 带的小数位换算;旧 payload(没有小数位)只写美元', () => {
  const token = close.summary(payload({ reason: 'ESCALATED_TO_TECH', dimension: 'D01', diffMinor: '-1500000', diffUsdCents: '-150', diffUnit: 'USDT', diffDecimals: 6 })).text;
  assert.match(token, /差额 -\$1\.50\(原币种 -1\.5 USDT\)/);
  const old = close.summary(payload({ reason: 'ESCALATED_TO_TECH', dimension: 'D01', diffMinor: '-1500000', diffUsdCents: '-150', diffUnit: 'USDT' })).text;
  assert.match(old, /差额 -\$1\.50 ·/);
  assert.doesNotMatch(old, /1500000/);
  assert.ok(close.payloadSchema.safeParse(payload({ diffDecimals: 6 })).success);
  assert.ok(close.payloadSchema.safeParse(payload()).success, '旧 payload 没有 diffDecimals 仍然解析得了(在途审批单)');
});

test('第 2 条:复核提交把小数位写进 payload(取自单上快照,换算函数只有 reconDiffView 一份)', () => {
  const src = read('src/lib/reconCloseReview.ts');
  assert.match(src, /diffDecimals: reconDiffDecimalsOf\(\{ diffUnit: row\.diffUnit, theirsSnapshot: row\.theirsSnapshot \}\)/);
  const drawer = read('src/app/admin/reconciliation/exceptions/ExceptionDetailDrawer.tsx');
  assert.match(drawer, /reconDiffView\(/, '详情抽屉的差额旁注要走同一个函数');
  assert.match(drawer, /const diffMainIsOriginal = diffView\.usd === null && diffView\.original !== null;/, '没有美元时原币种当主金额,不是「—」');
  assert.doesNotMatch(drawer, /\{e\.diffMinor \?\? '\(无差额\)'\} \{e\.diffUnit/, '旁注不许再把最小单位原样拼上单位');
});

// ── 第 3 条:驳回当场退回(内核回调接线;行为在 E2E)─────────────────────────────
test('第 3 条:差错关单动作挂了驳回回调,且回调调的是与升级任务同一个单张同步函数', () => {
  assert.equal(typeof close.onRejected, 'function');
  const actions = read('src/lib/approvalActions.ts');
  assert.match(actions, /onRejected: async \(ctx\) => \{ await syncReviewOutcome\(ctx\.tenantId, ctx\.targetId\); \}/);
  const escalate = read('src/lib/reconExceptionEscalate.ts');
  assert.match(escalate, /import \{ syncReviewOutcome,[^}]*\} from '\.\/reconExceptions'/, '升级任务兜底调的是同一个函数');
  assert.doesNotMatch(escalate, /export async function syncReviewOutcome/, '单张同步只许一份');
  const approvals = read('src/lib/approvals.ts');
  const reject = approvals.slice(approvals.indexOf('export async function rejectRequest('), approvals.indexOf('export async function cancelRequest('));
  assert.match(reject, /tryGetAction\(decided\.actionKey\)\?\.onRejected/, '驳回落库后要调动作的 onRejected');
});

// ── 第 5 条:低于最低额判据只有 D01 那一份 ────────────────────────────────────
test('第 5 条:低于最低额留痕判据(D01 与客服代建共用)', () => {
  assert.equal(isBelowMinPlaceholder({ skipped: 'below_min', minUsdCents: '1000' }), true);
  assert.equal(isBelowMinPlaceholder({ skipped: 'other' }), false);
  assert.equal(isBelowMinPlaceholder({}), false);
  assert.equal(isBelowMinPlaceholder(null), false);
  assert.equal(isBelowMinPlaceholder(['below_min']), false);
  const recon = read('src/lib/cryptoRecon.ts');
  assert.match(recon, /belowMinPlaceholder: isBelowMinPlaceholder\(o\.metadata\)/, 'D01 用这一份');
  const claim = read('src/lib/reconExceptionSupportClaim.ts');
  assert.match(claim, /\.filter\(\(r\) => isBelowMinPlaceholder\(r\.metadata\)\)/, '客服代建用同一份');
  assert.doesNotMatch(claim, /skipped === 'below_min'/, '不许另写一份判据');
});

// ── 第 6 条:审批待办空态 ────────────────────────────────────────────────────
test('第 6 条:总开关关着的空态把两件事分开说,不再写「操作都直接执行」一句带过', () => {
  const t = gateOffNote(['差错单复核关闭', '商户出金登记']);
  assert.match(t, /审批总开关现在是关闭的:跟着总开关走的操作都直接执行/);
  assert.match(t, /「差错单复核关闭」「商户出金登记」这 2 类不受总开关影响,照样要第二人批准/);
  assert.match(t, /差错单的判断型关单:严重单或差额达到差错复核门槛时进复核/);
  assert.equal(gateOffNote([]), '(审批总开关现在是关闭的:跟着总开关走的操作都直接执行。)');
  const page = read('src/app/admin/approvals/page.tsx');
  assert.match(page, /ALWAYS_ON_ACTION_KEYS/, '固定开启那几类从注册表取,不手写');
});

// ── 第 7 条:差错详情不露内部字段名 ────────────────────────────────────────────
test('第 7 条:D08 快照的键翻成中文;认不出的键不进正文', () => {
  const ours = { orderId: 'o1', status: 'CREDITED', requestedAmount: '100', requestedCurrency: 'CNY', creditedUsdCents: '1400', _evidenceKey: 'k' };
  const theirs = {
    batchId: 'b1', channel: 'mock-fiat-bank', source: 'bank_statement', lines: [{ reference: 'R1', lineId: 'sl1' }],
    _candidates: { orderIds: ['o1'], unique: true, reason: '流水行未带时间' }, someInternalField: 1,
  };
  const o = humanSnapshotEntries(ours);
  assert.deepEqual(o.entries.map((e) => e.label), ['订单号', '状态', '下单金额', '下单币种', '已入账金额(美元)']);
  assert.deepEqual(o.unlabeled, [], '_evidenceKey 是内部保留键,既不显示也不算「另有」');
  const t = humanSnapshotEntries(theirs);
  assert.deepEqual(t.entries.map((e) => e.label), ['流水批次', '通道', '流水来源', '流水行', '候选订单']);
  assert.deepEqual(t.unlabeled, ['someInternalField']);
  for (const e of [...o.entries, ...t.entries]) assert.doesNotMatch(e.label, /^[a-z_]/i, `正文标签露了字段名:${e.label}`);
  const opts = { labelOf: (k: string) => snapshotFieldLabel(k) ?? k, humanBool: true };
  assert.deepEqual(snapshotValueView(theirs.lines, opts), { kind: 'table', columns: ['流水单号', '流水行编号'], rows: [['R1', 'sl1']] });
  assert.deepEqual(snapshotValueView(theirs._candidates, opts), {
    kind: 'fields', entries: [['候选订单号', 'o1'], ['是否唯一候选', '是'], ['原因', '流水行未带时间']],
  });
  assert.deepEqual(snapshotValueView(true), { kind: 'text', text: 'true' }, '不传人话选项 = 原样(技术详情)');
});

test('第 2、7 条:证据块里的链上最小单位金额按单上代币小数位换算;取不到小数位原样 + (最小单位),不借记账刻度', () => {
  assert.equal(snapshotBaseUnitsText('5000000', 6, 'USDC'), '5 USDC');
  assert.equal(snapshotBaseUnitsText('3500000', 6, 'USDC'), '3.5 USDC');
  assert.equal(snapshotBaseUnitsText(-1500000, 6, null), '-1.5');
  assert.equal(snapshotBaseUnitsText('5000000', null, 'USDC'), '5000000(最小单位)', '小数位取不到:原样 + 注明,不带代币名(免得像是换算过的数)');
  assert.equal(snapshotBaseUnitsText('1.5', 6, 'USDC'), null, '不是整数 → 按普通值显示');
  assert.equal(snapshotBaseUnitsText(null, 6, 'USDC'), null);
  assert.ok(isBaseUnitsKey('valueBaseUnits') && isBaseUnitsKey('receivedBaseUnits') && isBaseUnitsKey('baseUnits') && isBaseUnitsKey('onChainBaseUnits'));
  assert.ok(!isBaseUnitsKey('creditedUsdCents') && !isBaseUnitsKey('amount') && !isBaseUnitsKey('fixedMinor'));
  assert.equal(snapshotFieldLabel('valueBaseUnits'), '链上金额');
  assert.equal(snapshotFieldLabel('receivedBaseUnits'), '我方记录到账');
  const drawer = read('src/app/admin/reconciliation/exceptions/ExceptionDetailDrawer.tsx');
  assert.match(drawer, /snapshotBaseUnitsText\(v, token\.decimals, token\.symbol\)/);
  assert.match(drawer, /decimals: reconDiffDecimalsOf\(\{ diffUnit: null, theirsSnapshot: e\.theirsSnapshot \}\)/, '证据块的小数位与差额原币种同一来源');
});

test('第 7、8 条:抽屉标题不露 oursSnapshot / theirsSnapshot,原始快照折叠在「技术详情(给技术排查用)」;进复核的提示说「已提交复核」', () => {
  const drawer = read('src/app/admin/reconciliation/exceptions/ExceptionDetailDrawer.tsx');
  assert.doesNotMatch(drawer, /我方\(oursSnapshot\)|对方\(theirsSnapshot\)/);
  assert.match(drawer, /技术详情\(给技术排查用\)/);
  assert.match(drawer, /pending \? '已提交复核,等待第二人批准' : '已关闭'/);
  assert.doesNotMatch(drawer, /'已提交关闭'/);
});

// ── 第 1、4、9、10① 条:文案与接线 ────────────────────────────────────────────
test('第 1 条:限额页人工入账上限说明不再列「导入结算文件」', () => {
  const src = read('src/app/admin/limits/LimitsForm.tsx');
  assert.doesNotMatch(src, /extra="[^"]*导入结算文件/);
  assert.match(src, /extra="管人工入账:确认到账\(法币 \/ 加密\)、手工补记;向 SGPay 反查的金额来自通道,不受它管。/);
});

test('第 4 条:对账总览「确认不追回累计」空态看真实张数,不看按通道那张表空不空', () => {
  const src = read('src/app/admin/reconciliation/ReconciliationClient.tsx');
  assert.match(src, /emptyText: <AdminEmpty text=\{unrecoverableEmptyText\(m\.unrecoverableTotal\)\} \/>/);
  assert.match(src, /if \(t\.count === 0\) return '还没有以「确认不追回」关闭的差错单';/);
  const route = read('src/app/api/admin/reconciliation/overview/route.ts');
  assert.match(route, /confirmedUnrecoverableTotalAll\(tenantId\)/);
});

test('第 9 条:法币对账页按租户接入情况给「本租户未接入」空态,判据与到期复核同一份', () => {
  const page = read('src/app/admin/reconciliation/fiat/page.tsx');
  assert.match(page, /fiatReconChannelInUse\(op\.tenantId!, c\.channel\)/);
  const client = read('src/app/admin/reconciliation/fiat/FiatReconClient.tsx');
  for (const tab of ['PerTxRecheckTab', 'BalanceCoarseTab', 'DailySummaryTab', 'FeeReconTab']) {
    assert.match(client, new RegExp(`connectedOnly\\([a-z]+, inUse, \\(ch\\) => <${tab} channels=\\{ch\\} />\\)`), `${tab} 没走未接入空态`);
  }
  assert.match(client, /本租户未接入 \$\{names\}/);
});

test('第 10 条①:审批待办页用 App.useApp() 的 message,不用 antd 静态方法', () => {
  const src = read('src/app/admin/approvals/ApprovalsClient.tsx');
  assert.match(src, /const \{ message \} = App\.useApp\(\);/);
  assert.doesNotMatch(src, /import \{[^}]*\bmessage\b[^}]*\} from 'antd'/);
});
