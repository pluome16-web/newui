import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import { writeAudit, writeAuditBestEffort, writeRejectionAudit, writePendingApprovalAudit, _setAuditFailureForTest } from '../src/lib/audit';

// ════════════════════════════════════════════════════════════════════════════
// 资金类审计与业务同一事务 + 被拒 / 转审批也记(战役「风控与审计整改」批 1 · T17,
// PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.7)
//
// 为什么要守:业务先提交、审计后写的窗口里,进程死一次就留下一笔没有痕迹的钱;解绑邮箱那处
// 审计还挂着 `.catch(() => {})`,写失败被直接吞掉。改法是把审计挪进业务事务,写不进去 → 业务回滚。
// 这类缺陷「账目全对、只是日志少一条」—— 事后没有任何信号,所以必须装约束。
//
// 两层:
//  · 行为层(下面第一组):注入点让审计写入抛错,证明 helper 的「吞 / 不吞」口径 —— 不需要数据库;
//    「业务真的回滚」由 `scripts/e2e-audit-same-tx.ts` 在 betting_test 上证明。
//  · 接线层(其余):按**落点**逐条钉,不合并成「至少一处」(纪律 ②⁷);片段一律 `regionFrom`,
//    锚点丢了就炸(纪律 ②ᵃ)。
// ════════════════════════════════════════════════════════════════════════════

const read = (p: string) => readFileSync(p, 'utf8');
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');
const code = (p: string) => strip(read(p));

/**
 * 从 `idx`(落在某次调用的参数里)向左找到最近的 `callName(`,再括号配平取出**整个调用文本**。
 * 字符串 / 模板字面量里的括号不算。
 */
function callAround(src: string, idx: number, callName: string, label: string): string {
  const start = src.lastIndexOf(`${callName}(`, idx);
  assert.ok(start >= 0, `${label}:找不到包着这个位置的 ${callName}( 调用 —— 守卫已失去目标`);
  let depth = 0;
  let quote: string | null = null;
  for (let i = start + callName.length; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
    if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  assert.fail(`${label}:${callName}( 调用括号没配平 —— 守卫切错了范围`);
}

const idxOf = (src: string, needle: string, label: string): number => {
  const i = src.indexOf(needle);
  assert.ok(i >= 0, `${label}:找不到「${needle.slice(0, 70)}」—— 守卫已失去目标`);
  return i;
};

// ── ① 行为层:helper 的口径 ───────────────────────────────────────────────────
// 注入点在 `writeAudit` 一进来就抛,所以下面这组不碰数据库。

test('注入点让 writeAudit 抛可读错误 —— 业务事务里的审计写失败会向上冒泡(回滚靠它)', async () => {
  _setAuditFailureForTest((a) => a === 't17.unit');
  try {
    await assert.rejects(() => writeAudit({ tenantId: null, action: 't17.unit' }), /审计写入失败\(测试注入\):t17\.unit/);
  } finally { _setAuditFailureForTest(null); }
});

test('被拒 / 转审批留痕自己写失败时**吞掉、不抛** —— 拒绝本身不能因为审计故障而变样', async () => {
  const orig = console.error;
  console.error = () => {}; // 吞掉的那一行日志不该淹没测试输出
  _setAuditFailureForTest(() => true);
  try {
    // 任何一个抛出去,调用方的 `throw e`(拒绝原样上抛)就会被换成审计的错误。
    await writeAuditBestEffort({ tenantId: null, action: 't17.be' });
    await writeRejectionAudit({ tenantId: null, action: 't17.rej', reason: 'x' });
    await writePendingApprovalAudit({ tenantId: null, action: 't17.pend', approvalId: 'a', requiredCount: 1 });
  } finally { _setAuditFailureForTest(null); console.error = orig; }
});

// ── ② 接线层:成功那条审计与业务同一事务 ──────────────────────────────────────

test('调额:审计写在业务事务**里面**,且只有这一处、不在事务之后', () => {
  const src = code('src/lib/adminAdjust.ts');
  const tx = regionFrom(src, 'await prisma.$transaction(async (tx) => {', '} catch (e) {\n    if (e instanceof RewardBudgetError)', '调额事务');
  assert.match(tx, /writeAudit\(\{[\s\S]*?action: 'user\.adjust'[\s\S]*?\btx,?\s*\}\)/, '调额的审计不在事务里,或没有把 tx 传进去');
  assert.match(tx, /if \(!duplicated\) \{\s*await writeAudit\(/, '事务里的审计没有被幂等短路挡住 —— 重放会多记一条');
  const after = regionFrom(src, '} catch (e) {\n    if (e instanceof RewardBudgetError)', null, '调额事务之后');
  assert.doesNotMatch(after, /writeAudit\(/, '事务之后又出现了一次 writeAudit —— 业务先提交、审计后写的窗口回来了');
});

test('调额:加钱与扣钱两条分支共用事务里的这一句审计(不各写一份)', () => {
  const src = code('src/lib/adminAdjust.ts');
  assert.equal((src.match(/writeAudit\(\{/g) ?? []).length, 1, '调额里 writeAudit( 不止一处 —— 两条分支各写一份必漂');
  const tx = regionFrom(src, 'await prisma.$transaction(async (tx) => {', '} catch (e) {\n    if (e instanceof RewardBudgetError)', '调额事务');
  const debit = regionFrom(tx, "if (ins.count === 0) { duplicated = true; return; }", null, '扣钱分支');
  assert.match(debit, /writeAudit\(/, '扣钱分支走不到事务里的审计');
});

// 四个入账 / 冲正函数:逐个钉,各自「审计在事务里、状态改变之后、事务结束之前」(纪律 ②⁷)。
// 锚点只用**代码**(守卫读的是去掉注释之后的源码,写在注释里的锚点找不到)。
const DEPOSIT_FNS: { fn: string; next: string | null; stateMark: string; postTx: string }[] = [
  { fn: 'export async function confirmCryptoDeposit(', next: 'const DEPOSIT_MIN_USD_CENTS', stateMark: 'const updated = await tx.depositOrder.update', postTx: 'if (!credited) return loadOrder' },
  { fn: 'export async function creditCryptoTransfer(', next: 'async function noteIfDuplicateArrival(', stateMark: 'const orderRow = existing', postTx: '}).catch((e) => {' },
  { fn: 'export async function creditFiatDeposit(', next: 'export async function reverseDeposit(', stateMark: 'const updated = await tx.depositOrder.update', postTx: 'if (!credited) {' },
  { fn: 'export async function reverseDeposit(', next: null, stateMark: "data: { status: 'REVERSED', reversalJournalId: entry.id }", postTx: 'if (!reversed) return loadOrder' },
];
for (const { fn, next, stateMark, postTx } of DEPOSIT_FNS) {
  const name = fn.replace('export async function ', '').replace('(', '');
  test(`${name}:收 audit 参数,并在自己的入账事务内、状态改变之后写`, () => {
    const src = code('src/lib/deposits.ts');
    const body = regionFrom(src, fn, next, `${name} 函数体`);
    assert.match(body, /audit\?: AuditInput/, `${name} 没有可选的 audit 参数`);
    const w = idxOf(body, 'await writeAudit({ ...args.audit, tx })', `${name} 里的审计写入`);
    assert.ok(w > idxOf(body, '$transaction(', `${name} 的事务`), `${name} 的审计写在事务之外`);
    assert.ok(w < idxOf(body, postTx, `${name} 的事务出口`), `${name} 的审计写在事务结束之后 —— 业务已提交而审计可能落不下`);
    assert.match(body.slice(Math.max(0, w - 40), w), /if \(args\.audit\)\s*$/, `${name} 的审计没有挂在「传了 audit 才写」上 —— 自动路径会被误写`);
    assert.ok(w > idxOf(body, stateMark, `${name} 的状态落库`), `${name} 的审计写在订单状态落库之前 —— 幂等短路那一支也会写`);
  });
}

/** 从 `from` 起第一次出现的 `callName(` 的**整个调用文本**(括号配平)。 */
function callAfter(src: string, callName: string, from: number, label: string): string {
  const at = src.indexOf(`${callName}(`, from);
  assert.ok(at >= 0, `${label}:找不到 ${callName}( 调用 —— 守卫已失去目标`);
  return callAround(src, at + callName.length + 1, callName, label);
}

// 自动路径:五个调用点各钉一条(链上监听 · 重扫 · 支付回调 · SGPay 回调 · SGPay 轮询),
// 合并成「它们里没有 audit」的话,删掉其中一个文件照样绿(纪律 ②⁷)。
const AUTO_CALLERS: { file: string; fns: string[] }[] = [
  { file: 'src/integrations/chainWatcher.ts', fns: ['creditCryptoTransfer'] },
  { file: 'src/lib/depositRescan.ts', fns: ['creditCryptoTransfer'] },
  // T8i(2026-09-29):TRON 扫链 / 重扫共用的回执入账,入账调用搬到这里(跟着真实改动加一行)。
  { file: 'src/lib/tronDepositIntake.ts', fns: ['creditCryptoTransfer'] },
  { file: 'src/app/api/integrations/payments/[channel]/route.ts', fns: ['confirmCryptoDeposit', 'creditFiatDeposit'] },
  { file: 'src/lib/sgpayCallback.ts', fns: ['creditFiatDeposit'] },
  { file: 'src/lib/sgpayPoll.ts', fns: ['creditFiatDeposit'] },
];
for (const { file, fns } of AUTO_CALLERS) {
  test(`自动路径 ${file}:入账调用不传 audit(行为一字不变)`, () => {
    const src = code(file);
    for (const fn of fns) {
      let from = 0;
      let seen = 0;
      while (src.indexOf(`${fn}(`, from) >= 0) {
        const call = callAfter(src, fn, from, `${file} 的 ${fn}`);
        assert.doesNotMatch(call, /\baudit\b/, `${file} 给 ${fn} 传了 audit —— 自动路径会开始写人工入账的审计`);
        from = src.indexOf(`${fn}(`, from) + fn.length + 1;
        seen++;
      }
      assert.ok(seen >= 1, `${file} 里找不到 ${fn}( 调用 —— 守卫已失去目标(文件改名 / 函数搬走了?)`);
    }
  });
}

// 2026-09-19 T11:「手工补记 / 确认到账 / 结算导入 / SGPay 反查」并入人工入账统一入口 —— 服务层从 `manualCredit.ts` / 路由 /
// `settlementImport.ts` 搬到 `manualDepositRun.ts`(执行)与 `manualDeposit.ts`(提交 + 反查)。下面这几条的**锚点随形状改**,
// 断言意图一字未变:成功那条审计经入账函数的 audit 参数进事务、服务层 / 路由里没有事务之后的 writeAudit。
test('人工补记:审计经入账函数的 audit 参数进事务,服务层不再有事务之后的 writeAudit', () => {
  const src = code('src/lib/manualDepositRun.ts');
  const manual = regionFrom(src, 'async function creditManual(', 'export async function checkManualDeposit(', '补记执行');
  assert.doesNotMatch(manual, /\bwriteAudit\(/, '补记服务层又出现了裸 writeAudit( —— 事务之后写的老形态回来了');
  const call = callAfter(manual, 'creditCryptoTransfer', 0, '补记的成功审计');
  assert.match(call, /action: 'deposit\.manualCredit'/, '补记的成功审计动作名变了,或不在入账调用里');
  assert.match(call, /\baudit:\s*\{/, '补记的审计没有经 creditCryptoTransfer 的 audit 参数传进入账事务');
  assert.match(call, /result: 'credited'/, '补记审计的 metadata 形状变了(result 应恒为 credited)');
});

test('后台确认到账 / 冲正 / SGPay 反查:四处调用点各自传 audit(不再在事务之后写)', () => {
  const route = code('src/app/api/admin/deposits/[id]/route.ts');
  assert.doesNotMatch(route, /\bwriteAudit\(/, '路由里又出现了事务之后的 writeAudit(');
  const entry = code('src/lib/manualDeposit.ts');
  assert.doesNotMatch(entry, /\bwriteAudit\(/, '入口里又出现了事务之后的 writeAudit(');
  const run = code('src/lib/manualDepositRun.ts');
  const confirm = regionFrom(run, 'async function creditConfirm(', 'type ManualPayload =', '确认到账执行');
  const rq = regionFrom(entry, 'export async function requerySgpayDeposit(', null, 'SGPay 反查函数');
  const reverse = regionFrom(route, 'const result = await reverseDeposit(', 'return jsonOk({ id: result.id', '冲正分支');
  const calls: [string, string, string, number][] = [
    ['SGPay 反查', rq, 'creditFiatDeposit', 0],
    ['确认到账(法币)', confirm, 'creditFiatDeposit', 0],
    ['确认到账(加密)', confirm, 'confirmCryptoDeposit', 0],
    ['冲正', reverse, 'reverseDeposit', 0],
  ];
  for (const [label, seg, fnName, from] of calls) {
    const call = callAfter(seg, fnName, from, `${label}调用点`);
    assert.match(call, /\baudit\b/, `${label}没有把 audit 传给入账函数 —— 审计不在入账事务里`);
  }
  assert.match(rq, /action: 'deposit\.sgpayRequery'/, 'SGPay 反查的成功审计动作名变了');
  assert.match(confirm, /action: 'deposit\.credit'/, '确认到账的成功审计动作名变了');
});

// 2026-09-25 T5 第②段:结算导入改只读核对,`runSettlementImport`(逐行入账 + 事务外补
// settlement.import.failed)整个函数已删除 —— 上面两条断言它存在的测试随之删除,不是放宽断言
// (原判据「逐行入账写审计」「中途异常补失败审计」的**代码本身不在了**,断言无处可挂)。
// 新形状(只读核对、整批一个事务、零 DepositOrder 写)由 `reconStatementImport.ts` 承担,
// 事务原子性 / 审计 `settlement.statement.imported` 需要真实数据库,按本仓库既有分工
// (DB 行为走 E2E 脚本,`test/` 只放纯层与静态断言)见 `scripts/e2e-recon-statement.ts`。

// ── ③ 接线层:被拒 / 失败也记 ──────────────────────────────────────────────────

test('调额:服务层的业务拒绝写 user.adjust.rejected,并原样再抛(直接点与审批执行共用)', () => {
  const src = code('src/lib/adminAdjust.ts');
  const wrap = regionFrom(src, 'export async function adjustUserBalance(input: AdjustInput)', 'async function adjustUserBalanceCore', '调额外壳');
  assert.match(wrap, /e instanceof AdminAdjustError/, '外壳没认业务拒绝');
  assert.match(wrap, /INSUFFICIENT_FUNDS/, '外壳没认「扣到负数」这一种拒绝');
  assert.match(wrap, /writeRejectionAudit\(\{[\s\S]*?action: 'user\.adjust'/, '业务拒绝没有写 user.adjust.rejected');
  assert.match(wrap, /await writeRejectionAudit[\s\S]*?\}\s*throw e;/, '写完被拒审计之后没有原样再抛 —— 拒绝会被吞成成功');
});

test('users 路由:调额的路由层拒绝各写一条被拒(权限 · 参数 · 越租户 · 审批提交被拒)', () => {
  const src = code('src/app/api/admin/users/route.ts');
  const before = (msgLiteral: string, needle: string, label: string) => {
    const i = idxOf(src, msgLiteral, label);
    assert.ok(src.slice(Math.max(0, i - 200), i).includes(needle), `${label}:拒绝返回之前没有写被拒审计(${needle})`);
  };
  before("return jsonError('无权调整用户余额', 403)", "auditUserRejected(admin, 'adjust'", '调额·无权限');
  before("return jsonError('无权操作', 403)", 'auditUserRejected(', '越租户');
  const zod = regionFrom(src, 'if (!parsed.success) {', "return jsonError('参数错误');", '参数不合法分支');
  assert.match(zod, /auditUserRejected\(admin, act,/, '调额的参数不合法(如原因为空)没有写被拒审计');
  const appr = regionFrom(src, "actionKey: 'user.adjust',", 'if (pending) {', '调额提交审批');
  assert.match(appr, /catch \(e\) \{[\s\S]*?e instanceof ApprovalError[\s\S]*?auditUserRejected\(admin, 'adjust'/, '提交审批被拒(如已在审批中)没有写被拒审计');
});

test('调额转审批:提交后写 user.adjust.pending_approval(金额 · 原因 · 审批单 id)', () => {
  const src = code('src/app/api/admin/users/route.ts');
  const seg = regionFrom(src, 'if (pending) {', 'return jsonOk({ pending: true', '调额转审批');
  assert.match(seg, /writePendingApprovalAudit\(\{[\s\S]*?action: 'user\.adjust'/, '调额转审批没有留痕');
  for (const k of ['approvalId: pending.id', 'requiredCount', 'amountInput: body.amount', 'reason: body.reason']) {
    assert.ok(seg.includes(k), `调额转审批留痕缺 ${k}`);
  }
});

// 2026-09-19 T11:补记 / 确认到账 / 反查的**被拒留痕**搬进人工入账入口(直接点与审批执行共用),
// 路由里只剩「参数不合法(还没走到入口)」与冲正的那几条。锚点随形状改,断言意图不变:每一处拒绝返回 / 抛出之前都写被拒。
test('手工补记:执行层的拒绝与「没真的入账」各写 deposit.manualCredit.rejected', () => {
  const src = code('src/lib/manualDepositRun.ts');
  const manual = regionFrom(src, 'async function creditManual(', 'export async function checkManualDeposit(', '补记执行');
  assert.match(manual, /else \{[\s\S]*?auditManualDepositRefusal\(\s*ctx, p, `未入账\(/, '「没真的入账」(skipped / confirming)没有留痕');
  const run = regionFrom(src, 'export async function runManualDeposit(', 'export function executedMetaOf', '执行入口');
  assert.match(run, /catch \(e\) \{[\s\S]*?e instanceof DepositError[\s\S]*?auditManualDepositRefusal\([\s\S]*?throw e;/, '业务拒绝没有留痕,或没有原样再抛');
  const check = regionFrom(src, 'export async function checkManualDeposit(', 'export async function runManualDeposit(', '提交预检');
  assert.match(check, /catch \(e\) \{[\s\S]*?e instanceof DepositError[\s\S]*?auditManualDepositRefusal\([\s\S]*?throw e;/, '提交预检的业务拒绝没有留痕,或没有原样再抛');
  const helper = regionFrom(src, 'export async function auditManualDepositRefusal(', 'type ConfirmPayload =', '被拒 helper');
  assert.match(helper, /writeRejectionAudit\(\{[\s\S]*?action: 'deposit\.manualCredit'/, '补记被拒的动作名变了');
  assert.match(helper, /writeRejectionAudit\(\{[\s\S]*?action: 'deposit\.credit'/, '确认到账被拒的动作名变了');
  assert.match(helper, /writeRejectionAudit\(\{[\s\S]*?action: 'settlement\.import'/, '结算导入整批被拒的动作名变了');
});

test('补记路由:参数不合法写一条被拒;入口里的拒绝 · 提交审批被拒各写一条,转审批写 pending_approval', () => {
  const src = code('src/app/api/admin/deposits/manual-credit/route.ts');
  const parse = regionFrom(src, 'if (!parsed.success) {', 'const d = parsed.data;', '补记·参数不合法');
  assert.match(parse, /auditManualCreditRejected\(/, '补记参数不合法(如原因为空)没有留痕');
  assert.match(src, /submitManualDeposit\(/, '补记路由没有调人工入账入口');
  const entry = code('src/lib/manualDeposit.ts');
  const appr = regionFrom(entry, "actionKey: 'deposit.manualCredit',", 'if (pending) {', '入口·提交审批');
  assert.match(appr, /e instanceof ApprovalError[\s\S]*?auditManualDepositRefusal\(/, '提交审批被拒(如已在审批中)没有留痕');
  const seg = regionFrom(entry, 'if (pending) {', 'return { pending: true', '入口·转审批');
  assert.match(seg, /writePendingApprovalAudit\(\{[\s\S]*?approvalId: pending\.id/, '转审批没有留痕');
  const pend = regionFrom(entry, 'function pendingAuditOf(', 'async function buildPayload(', '转审批留痕的动作名');
  assert.match(pend, /action: 'deposit\.manualCredit'/, '补记转审批的动作名变了');
  assert.match(pend, /action: 'deposit\.credit'/, '确认到账转审批的动作名变了');
  assert.match(pend, /action: 'settlement\.import'/, '结算导入转审批的动作名变了');
  const run = code('src/lib/manualDepositRun.ts');
  assert.match(regionFrom(run, 'async function planManual(', 'async function creditManual(', '补记预检'), /不支持的网络/, '不支持的网络的拒绝不在入口里了');
});

test('确认到账 / 冲正 / 反查:每一处拒绝返回之前都写被拒(状态码与文案不变)', () => {
  const entry = code('src/lib/manualDeposit.ts');
  // 反查:每一处拒绝都走 refuse(先写被拒审计再抛)。
  const rq = regionFrom(entry, 'export async function requerySgpayDeposit(', null, 'SGPay 反查函数');
  for (const msg of ['只有 SGPay 订单支持反查', 'SGPay 未启用或配置异常', 'SGPay 侧无此单', 'SGPay 查询失败(', 'SGPay 侧状态为 ']) {
    const i = idxOf(rq, msg, `拒绝「${msg}」`);
    assert.ok(rq.slice(Math.max(0, i - 24), i).includes('refuse('), `拒绝「${msg}」没有走 refuse(它先写被拒审计再抛)`);
  }
  assert.match(regionFrom(rq, 'const refuse = async', "if (order.channel !== SGPAY_CHANNEL)", 'refuse 定义'),
    /writeRejectionAudit\([\s\S]*?action: 'deposit\.sgpayRequery'[\s\S]*?throw new ManualDepositError\(message\)/, 'refuse 不是「先写被拒审计、再抛」');
  assert.match(rq, /statusRefusal\(order\.status, SGPAY_REQUERY_STATUSES\)/, '反查没有过状态闸');
  // 确认到账:状态不对('订单已加值' 等)由状态闸给出,被拒留痕在执行层 catch 里。
  assert.match(code('src/lib/manualDepositSpec.ts'), /return '订单已加值'/, '「订单已加值」的文案变了 —— 后台与 E2E 都认这一句');
  // 路由:冲正与参数不合法的留痕仍在路由里。
  const src = code('src/app/api/admin/deposits/[id]/route.ts');
  const parse = regionFrom(src, 'if (!parsed.success) {', 'return jsonError(message);', '反查 / 冲正·参数不合法');
  assert.match(parse, /auditDepositRejected\(/, '冲正原因为空等参数不合法没有留痕');
  const dep = regionFrom(src, '} catch (e) {\n    if (e instanceof ApprovalError)', 'return handleError(e)', '冲正抛 DepositError');
  assert.match(dep, /e instanceof DepositError[\s\S]*?ctx\.action === 'reverse'[\s\S]*?auditDepositRejected\(/, '冲正抛的业务拒绝(状态不对等)没有留痕');
  assert.match(src, /action: z\.enum\(\['credit', 'reverse', 'sgpayRequery'\]\)/, '路由的动作集合变了 —— 被拒 / 成功审计的动作名要一起核');
  assert.match(src, /action: `deposit\.\$\{ctx\.action\}`/, '被拒审计的动作名不再由动作决定');
  assert.match(src, /action: 'deposit\.reverse'/, '冲正成功审计的动作名变了');
});

// ── ④ 「尽力而为」的口径钉在函数体上:会吞、不抛;成功那条绝不许用它 ─────────────────

test('writeAuditBestEffort 吞掉自己的失败;被拒 / 转审批 helper 走它,不走会抛的 writeAudit', () => {
  const src = code('src/lib/audit.ts');
  const be = regionFrom(src, 'export async function writeAuditBestEffort', 'export async function writeRejectionAudit', '尽力而为 helper');
  assert.match(be, /try \{[\s\S]*?await writeAudit\(args\);[\s\S]*?\} catch \(e\) \{/, 'writeAuditBestEffort 没有 try / catch');
  assert.doesNotMatch(be, /\bthrow\b/, 'writeAuditBestEffort 里出现了 throw —— 拒绝会因为审计故障而变样');
  const rej = regionFrom(src, 'export async function writeRejectionAudit', 'export async function writePendingApprovalAudit', '被拒 helper');
  assert.match(rej, /writeAuditBestEffort\(/, '被拒 helper 没走尽力而为');
  assert.doesNotMatch(rej, /\bwriteAudit\(/, '被拒 helper 直接调了会抛的 writeAudit');
  const pend = regionFrom(src, 'export async function writePendingApprovalAudit', 'let injectedFailure', '转审批 helper');
  assert.match(pend, /writeAuditBestEffort\(/, '转审批 helper 没走尽力而为');
  assert.doesNotMatch(pend, /\bwriteAudit\(/, '转审批 helper 直接调了会抛的 writeAudit');
});

test('成功那条资金类审计一律不用尽力而为版本(写不进去必须回滚业务)', () => {
  // 2026-09-19 T11:`manualCredit.ts` 只剩上限 / 换算小件,补记 / 确认到账 / 结算导入 / 反查的服务层在入口两个文件里。
  for (const f of ['src/lib/adminAdjust.ts', 'src/lib/manualCredit.ts', 'src/lib/manualDeposit.ts', 'src/lib/deposits.ts', 'src/lib/emailVerify.ts']) {
    assert.doesNotMatch(code(f), /writeAuditBestEffort\(/, `${f} 里出现了尽力而为的审计 —— 成功那条会被吞掉、业务不回滚`);
  }
  // 2026-09-25 T5 第②段:结算导入改只读核对后,`runSettlementImport`(唯一用到尽力而为审计的
  // 那处 settlement.import.failed)已整个删除 —— 执行层现在不该再出现任何尽力而为审计。
  const si = code('src/lib/manualDepositRun.ts');
  const hits = si.match(/writeAuditBestEffort\(\{[\s\S]*?action: '([^']+)'/g) ?? [];
  assert.equal(hits.length, 0, '人工入账执行层里又出现了尽力而为审计 —— 成功/失败那条会被吞掉');
});

// ══════════════════════════════════════════════════════════════════════════════
// T19(2026-09-19,PO 答 Q9 = A · 台账 D-338):把 T12 登记出来的可补缺口关上 ——
// **审计搬进业务事务**(撤销奖金 / 活动手动发放 / 三方挂起局作废)、
// **补原因必填**(标记打款失败 / 撤销奖金)。
// ⚠️ 原本这两组各自的第一条(六合彩「整期冲正」)已随该功能整体下线(2026-09-22)一并删除。
//
// 写法沿用 T17,不另起一套:成功那条走 `writeAudit({ …, tx })`,被拒走 `writeRejectionAudit`。
// **每个落点各钉一条**(纪律 ②⁷)——合并成「至少有一处带了 tx」的话,删掉其中一处照样绿,
// 而那一处的钱从此没有痕迹。
// ══════════════════════════════════════════════════════════════════════════════

/** 动作名里的点要转义成正则的字面点 —— `provider.pending.void` 有两个,单次 `replace` 只换第一个。 */
const esc = (a: string) => a.split('.').join('\\.');

/** 四个动作各自的落点:审计写在哪个文件的哪个函数里、动作名是什么、路由里不许再有成功审计。 */
const T19_ACTIONS: { label: string; file: string; fn: string; next: string | null; action: string; route: string }[] = [
  {
    label: '撤销奖金', file: 'src/lib/bonus.ts',
    fn: 'export async function cancelGrant(', next: 'export async function expireUserBonuses(',
    action: 'bonus.cancel', route: 'src/app/api/admin/bonus-grants/[id]/route.ts',
  },
  {
    label: '活动手动发放', file: 'src/lib/promoInvocationExecutor.ts',
    fn: 'export async function grantByRuleInvocation(', next: null,
    action: 'promo_rule.invoke_grant', route: 'src/app/api/admin/promo-rules/[id]/grant/route.ts',
  },
  {
    label: '三方挂起局作废', file: 'src/lib/pendingRounds.ts',
    fn: 'export async function voidPendingRound(', next: null,
    action: 'provider.pending.void', route: 'src/app/api/admin/provider-settlement/pending/route.ts',
  },
  {
    // T15:六合彩作废(两档共用同一个 `voidDraw`)。审计挂在**原子抢占**那一个事务上 ——
    // 退款是分批的,没有一个事务装得下全部退款;而抢不到就一分钱都不退,所以那一刻才是承重的一刻。
    label: '六合彩作废', file: 'src/lib/lottery.ts',
    fn: 'export async function voidDraw(', next: 'export async function runLotteryTick(',
    action: 'lottery.void', route: 'src/app/api/admin/lottery/draws/[id]/route.ts',
  },
];

for (const { label, file, fn, next, action, route } of T19_ACTIONS) {
  test(`T19 ${label}:成功审计带事务句柄,写在业务事务里`, () => {
    const body = regionFrom(code(file), fn, next, `${label} 函数体`);
    const a = idxOf(body, `action: '${action}'`, `${label} 的成功审计`);
    const call = callAround(body, a, 'writeAudit', `${label} 的成功审计`);
    assert.match(call, /\btx,?\s*\}\)/, `${label} 的成功审计没有带事务句柄 —— 业务与留痕又回到两个事务里了`);
    assert.ok(a > idxOf(body, '$transaction(', `${label} 的事务`), `${label} 的审计写在事务之外`);
  });

  test(`T19 ${label}:路由里不再写这条成功审计(事务之后写的老形态不许回来)`, () => {
    const src = code(route);
    // 逐个取出 `writeAudit(` 的**完整调用**再判 —— 用「400 字以内出现这个动作名」的松正则会从
    // 上一条 writeAudit 跨到下面那条**被拒**留痕的动作名上(六合彩路由上实测假红)。
    // `writeRejectionAudit(` 不含 `writeAudit(` 这个子串,所以被拒留痕天然不在检索面里。
    for (let i = src.indexOf('writeAudit('); i >= 0; i = src.indexOf('writeAudit(', i + 1)) {
      const call = callAround(src, i + 'writeAudit('.length, 'writeAudit', `${label} 路由里的审计`);
      assert.doesNotMatch(call, new RegExp(`action: '${esc(action)}'`),
        `${label}:路由里又出现了事务之外的 ${action} 成功审计 —— 业务已提交而审计可能落不下`);
    }
  });
}

test('T15 六合彩作废:审计写在抢占事务里,幂等短路(抢不到)走不到它,两档共用这一条', () => {
  const body = regionFrom(code('src/lib/lottery.ts'), 'export async function voidDraw(', 'export async function runLotteryTick(', '六合彩作废');
  const hits = body.match(/action: 'lottery\.void'/g) ?? [];
  assert.equal(hits.length, 1, '作废的成功审计不止一条(或没有)—— 两档共用同一个 voidDraw,只该有这一条');
  // 抢不到(已被审核通过 / 已结算 / 已作废)时 `seize.count === 0`,`return 0` 排在审计**之前**,
  // 所以重复点不会多记一条;这条钉住那个顺序别被调过来。
  assert.ok(body.indexOf('if (seize.count === 0) return 0;') < body.indexOf("action: 'lottery.void'"),
    '抢占的短路排到了审计后面 —— 抢不到的那次也会记一条作废审计,而那一次什么都没发生');
  assert.match(body, /refunded: willRefund/, '审计里要写这一次会退多少张注单(事务里数得出来的那个数)');
});

test('T15 六合彩作废:站内信人数走事务外的 lottery.void.note(资金那条不许改成尽力而为)', () => {
  const body = regionFrom(code('src/lib/lottery.ts'), 'export async function voidDraw(', 'export async function runLotteryTick(', '六合彩作废');
  const note = callAround(body, idxOf(body, "action: 'lottery.void.note'", '作废的站内信留痕'), 'writeAuditBestEffort', '作废的站内信留痕');
  for (const k of ['notified', 'notifyFailed']) assert.match(note, new RegExp(`\\b${k}\\b`), `站内信留痕缺 ${k}`);
  const paid = callAround(body, idxOf(body, "action: 'lottery.void'", '作废的资金审计'), 'writeAudit', '作废的资金审计');
  assert.doesNotMatch(paid, /BestEffort/, '资金那条审计改成了尽力而为 —— 写不进去业务就不回滚了');
});

test('T19 活动手动发放:幂等短路不写审计;不传 audit 的调用方(脚本 / 夹具)一条都不写', () => {
  const body = regionFrom(code('src/lib/promoInvocationExecutor.ts'), 'export async function grantByRuleInvocation(', null, '手动发放');
  assert.match(body, /if \(audit && granted\.granted\) \{\s*await writeAudit\(/,
    '手动发放的审计没有同时挂在「传了 audit」与「这次真发出去了」两个条件上 —— 重投会多记一条,脚本也会开始写审计');
});

test('T19 撤销奖金:过期没收那两条路径不写 bonus.cancel(它们没有操作员)', () => {
  const src = code('src/lib/bonus.ts');
  for (const fn of ['export async function expireUserBonuses(', 'export async function expireDueBonuses(']) {
    const body = regionFrom(src, fn, '\n}\n', `${fn} 函数体`);
    assert.doesNotMatch(body, /writeAudit\(/, `${fn}:系统按到期时间自动跑的路径写了运营审计 —— 审计流水里会混进没有人做过的「撤销」`);
  }
});

// ── 原因必填 ×3:服务层判(含纯空白)+ 路由先拦一道 + 被拒留痕 ─────────────────
interface ReasonGate {
  label: string; file: string; fn: string; next: string | null; msg: string;
  route: string; action: string;
  /** 路由里「原因为空」那一段:从哪切到哪(切得到就说明拒空这一步还在)。 */
  blankFrom: string; blankTo: string;
  /** 那一段里必须出现的**被拒留痕**写法(三个路由各自的形状,不强行统一)。 */
  blankMark: RegExp;
}

const T19_REASONS: ReasonGate[] = [
  {
    label: '标记打款失败', file: 'src/lib/withdrawals.ts',
    fn: 'export async function failPayout(', next: 'const PAYOUT_CLAIM_TTL_MS',
    msg: '请填写标记打款失败的原因', route: 'src/app/api/admin/withdrawals/route.ts', action: 'payout.fail',
    blankFrom: "const failReason = (reason ?? '').trim();", blankTo: 'const ok = await failPayout(',
    blankMark: /writeRejectionAudit\(\{[\s\S]{0,300}?action: 'payout\.fail'/,
  },
  {
    label: '撤销奖金', file: 'src/lib/bonus.ts',
    fn: 'export async function cancelGrant(', next: 'export async function expireUserBonuses(',
    msg: '请填写撤销奖金的原因', route: 'src/app/api/admin/bonus-grants/[id]/route.ts', action: 'bonus.cancel',
    blankFrom: 'if (!reason) {', blankTo: 'await cancelGrant(',
    // 这一处两次拒绝(原因为空 / 状态不对)共用一个本地 helper,helper 自己走 writeRejectionAudit。
    blankMark: /await rejected\('请填写撤销奖金的原因'\);/,
  },
];

for (const { label, file, fn, next, msg, route, action, blankFrom, blankTo, blankMark } of T19_REASONS) {
  test(`T19 ${label}:服务层判原因非空(含纯空白),抛的是 DomainError 子类`, () => {
    const body = regionFrom(code(file), fn, next, `${label} 函数体`);
    assert.match(body, /\.reason\.trim\(\)/, `${label} 的服务层没有 trim —— 一串空格就能当原因`);
    // 三处的条件写法不同(`!reason` / `!args.reason.trim()`)—— 判的是「拒空 + 抛业务错」这件事,
    // 不是某一种写法。裸 `Error` 会被接口层当成未预期异常 → 500 + 一句与事实无关的话。
    assert.match(body, new RegExp(`if \\(![\\s\\S]{0,40}?\\) throw new \\w+Error\\('${msg}'\\)`),
      `${label} 的服务层没有拒空,或抛的不是业务错(裸 Error 会变成 500 + 一句与事实无关的话)`);
  });

  test(`T19 ${label}:路由先拦一道,并写一条 ${action}.rejected`, () => {
    const src = code(route);
    assert.ok(src.includes(msg), `${label} 的路由没有拒空的文案 —— 前端那颗置灰按钮直接打接口就绕过去了`);
    const blank = regionFrom(src, blankFrom, blankTo, `${label} 路由的拒空分支`);
    assert.match(blank, blankMark, `${label}:路由拒空时没有写被拒留痕 —— 「谁在空着原因点了这个按钮」查不到`);
    assert.match(src, new RegExp(`action: '${esc(action)}'`), `${label} 被拒留痕的动作名不对`);
  });
}

test('T19 标记打款失败:路由不再给默认原因(那个默认值让「空着也照退」成了常态)', () => {
  const src = code('src/app/api/admin/withdrawals/route.ts');
  assert.doesNotMatch(src, /运营标记打款失败/, '路由里又出现了那个默认原因 —— 原因必填当场作废');
  assert.match(src, /reason: failReason/, '路由没有把 trim 之后的原因交给 failPayout');
  // 出款监听那条自动路径有自己的固定原因,不受影响 —— 少了它,链上 revert 的单子退不回来。
  assert.match(code('src/integrations/payoutWatcher.ts'), /reason: '链上执行失败\(reverted\)'/, '出款监听的固定原因没了');
});

test('T19 两处「原因必填」的后台入口都用共享弹窗,不各写一份', () => {
  // 服务端要原因,界面就必须有地方填。两个页面**各钉一条** —— 合并成「至少有一处用了」的话,
  // 删掉其中一个页面的弹窗照样绿,而那一页的运营从此点一次就是一次 400。
  // ⚠️ 原第三处(六合彩期次管理页 · 整期冲正)已随该功能下线(2026-09-22)删除。
  const pages: [string, string][] = [
    ['提现审核页(标记打款失败)', 'src/app/admin/withdrawals/WithdrawalsManager.tsx'],
    ['奖金记录页(撤销奖金)', 'src/app/admin/promo-rules/BonusGrants.tsx'],
  ];
  for (const [label, file] of pages) {
    assert.match(code(file), /<ReasonConfirmModal/, `${label}:没有用共享的「原因必填」二次确认弹窗`);
  }
  // 弹窗自己那三条口径(置灰要说得出为什么 · 清空走 layout effect · 服务端仍然自己判)。
  const modal = code('src/components/admin/ReasonConfirmModal.tsx');
  assert.match(modal, /pointerEvents: 'none'/, '置灰按钮少了 pointerEvents:none —— 悬停落在按钮上被吞掉,提示根本不弹');
  assert.match(modal, /<Tooltip[\s\S]{0,200}?请先填写/, '置灰了却不说为什么 —— 运营只会以为页面坏了');
  assert.match(modal, /useIsomorphicLayoutEffect\(/, '清空输入框没走 layout effect —— 会闪一帧脏值,或留一条 useForm 未连接的报错');
});

test('T19 提现审核页:两颗走 payout-fail 的按钮都接了那个弹窗(不是只改了其中一颗)', () => {
  const src = code('src/app/admin/withdrawals/WithdrawalsManager.tsx');
  // QUEUED 的「退回」与 STALLED 的「退回」是同一个接口的两个入口;只改一颗的话,
  // 另一颗会变成点下去必然 400 的按钮,而它是那一档退回玩家的唯一入口。
  for (const kind of ['queued', 'stalled']) {
    assert.match(src, new RegExp(`setFailRow\\(\\{ row: w, kind: '${kind}' \\}\\)`), `payout-fail 的 ${kind} 入口没有接原因必填弹窗`);
  }
  assert.doesNotMatch(src, /action: 'payout-fail', id: w\.id \}/, '还有一个不带原因就直接提交的 payout-fail 调用');
  assert.match(src, /action: 'payout-fail', id: failRow\.row\.id, reason \}/, '弹窗提交时没把原因带上');
});
