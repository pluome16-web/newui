import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  REQUIRED_WITHDRAWAL_CHECKS, composeWithdrawalVerdict, hitsOutcome, multiAccountOutcome, highRiskOutcome,
  errorOutcome, needsFallbackMark, fallbackMarkDetail, type WithdrawalCheckOutcome, type WithdrawalCheck,
} from '../src/lib/withdrawalRiskVerdict';
import { regionFrom } from './sliceAt';
import { repoFiles } from './scanFiles';

// 提现凭「本笔判定结果」自动放行(PRD `docs/prd/2026-09-18-withdrawal-risk-verdict.md`,
// 战役「风控与审计整改」T06)。三件事分开钉:
// ① 合成行为(纯函数,PRD §4 第 5 条七种情形各一条);
// ② 接线:四道判定在提现接口那一段**逐道**报到、出错转人工(纪律 ②⁷,合成「至少一道」的话删掉其中一道照样绿);
//    先判后写;自动放行必收判定结果;
// ③ 测试注入点只许 E2E 调。行为端到端(走真实提现入口 + 注入写失败)在 `scripts/e2e-risk-detection.ts` ⑬。

const ALL_PASS: WithdrawalCheckOutcome[] = [
  hitsOutcome('withdrawal_rules', []),
  hitsOutcome('promo_review', []),
  highRiskOutcome({ enforced: true, band: 'low' }),
  multiAccountOutcome(false),
];
const without = (check: WithdrawalCheck) => ALL_PASS.filter((o) => o.check !== check);

// ── ① 合成行为 ────────────────────────────────────────────────────────────

test('合成 · 四道全通过 → 通过', () => {
  assert.deepEqual(composeWithdrawalVerdict(ALL_PASS), { pass: true });
});

for (const check of REQUIRED_WITHDRAWAL_CHECKS) {
  test(`合成 · 缺「${check}」这一道 → 转人工,并点名缺的是它`, () => {
    const v = composeWithdrawalVerdict(without(check));
    assert.equal(v.pass, false, `缺了 ${check} 仍判通过 —— 以后删掉这道判定的调用会悄悄放行`);
    if (!v.pass) assert.deepEqual(v.missing, [check]);
  });
}

test('合成 · 任一道出错 → 转人工(出错那道进 errored)', () => {
  const v = composeWithdrawalVerdict([...without('withdrawal_rules'), errorOutcome('withdrawal_rules', new Error('退款回查失败'))]);
  assert.equal(v.pass, false, '判定出错仍判通过 —— fail-closed 退回了 fail-open');
  if (!v.pass) assert.deepEqual([v.errored, v.missing, v.review], [['withdrawal_rules'], [], []]);
});

test('合成 · 任一道转人工 → 转人工', () => {
  const v = composeWithdrawalVerdict([...without('promo_review'), hitsOutcome('promo_review', ['rule-1'])]);
  assert.equal(v.pass, false);
  if (!v.pass) assert.deepEqual(v.review, ['promo_review']);
});

test('合成 · 多账号检测命中 → 仍算通过(命中只落标记)', () => {
  assert.deepEqual(composeWithdrawalVerdict([...without('multi_account'), multiAccountOutcome(true)]), { pass: true });
});

test('合成 · 多账号检测出错 → 转人工', () => {
  const v = composeWithdrawalVerdict([...without('multi_account'), errorOutcome('multi_account', new Error('boom'))]);
  assert.equal(v.pass, false, '多账号检测出错被放行 —— 今天的 fail-closed 退回了');
  if (!v.pass) assert.deepEqual(v.errored, ['multi_account']);
});

test('合成 · 规则被租户关掉的那一道报到并报通过 → 不影响放行(关着 ≠ 缺席)', () => {
  const off = highRiskOutcome({ enforced: false, band: 'high' });
  assert.deepEqual(off, { check: 'high_risk_band', result: 'pass' }, '租户关掉强制人工时这一道没有报通过');
  assert.deepEqual(composeWithdrawalVerdict([...without('high_risk_band'), off]), { pass: true });
  // 对照:开着且高风险 → 转人工
  const on = composeWithdrawalVerdict([...without('high_risk_band'), highRiskOutcome({ enforced: true, band: 'high' })]);
  assert.equal(on.pass, false);
});

test('合成 · 同一道既报通过又报转人工 → 转人工(不许被通过盖掉)', () => {
  const v = composeWithdrawalVerdict([...ALL_PASS, hitsOutcome('withdrawal_rules', ['large_withdrawal'])]);
  assert.equal(v.pass, false);
});

test('兜底原因:判不了(出错 / 缺席)或有写入失败才补写;单纯命中转人工不补写', () => {
  assert.equal(needsFallbackMark({ pass: true }, 0), false);
  assert.equal(needsFallbackMark({ pass: true }, 1), true, '有写入失败却不补写 risk_eval_error');
  assert.equal(needsFallbackMark({ pass: false, missing: [], errored: [], review: ['withdrawal_rules'] }, 0), false);
  assert.equal(needsFallbackMark({ pass: false, missing: ['multi_account'], errored: [], review: [] }, 0), true);
  assert.equal(needsFallbackMark({ pass: false, missing: [], errored: ['promo_review'], review: [] }, 0), true);
  assert.deepEqual(fallbackMarkDetail({ pass: false, missing: ['multi_account'], errored: ['promo_review'], review: [] }, 2),
    { missing: 'multi_account', errored: 'promo_review', writeFailures: '2' });
});

// ── ② 接线 ────────────────────────────────────────────────────────────────

/** 去掉注释行,守卫不认注释里提到的名字。 */
const codeOf = (path: string) => readFileSync(path, 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
const ROUTE = codeOf('src/app/api/wallet/withdraw/route.ts');
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 每道判定:在哪个调用里判、判完报到的那句是什么。 */
const WIRING: Record<WithdrawalCheck, { call: string; report: string }> = {
  withdrawal_rules: { call: 'evaluateWithdrawalRisk(', report: "outcomes.push(hitsOutcome('withdrawal_rules'" },
  multi_account: { call: 'evaluateMultiAccount(', report: 'outcomes.push(multiAccountOutcome(' },
  promo_review: { call: 'evaluateHolds(', report: "outcomes.push(hitsOutcome('promo_review'" },
  high_risk_band: { call: 'riskBandOf(', report: 'outcomes.push(highRiskOutcome(' },
};
const NOT_CATCH = '(?:(?!\\} catch)[\\s\\S])*?';

for (const check of REQUIRED_WITHDRAWAL_CHECKS) {
  const { call, report } = WIRING[check];
  test(`**接线** · 「${check}」在提现接口那一段报到,判定抛错 → 报「出错」(转人工)`, () => {
    const re = new RegExp(`try \\{${NOT_CATCH}${esc(call)}${NOT_CATCH}${esc(report)}${NOT_CATCH}\\} catch \\(e\\) \\{\\s*outcomes\\.push\\(errorOutcome\\('${check}', e\\)\\);\\s*\\}`);
    assert.match(ROUTE, re, `提现接口:「${check}」这一道没有在 try 里判完报到、或出错时没有报 errorOutcome('${check}') —— `
      + '这一道会缺席(合成判转人工但原因丢了)或出错被放行');
  });
}

test('**接线** · 多账号那一段出错转人工(单独钉:它命中算通过,最容易被顺手改成「出错也算通过」)', () => {
  const seg = regionFrom(ROUTE, 'const r = await evaluateMultiAccount(', "outcomes.push(errorOutcome('multi_account', e));", '多账号那一段');
  assert.match(seg, /outcomes\.push\(multiAccountOutcome\(r\.hit\)\);\s*\} catch \(e\) \{\s*$/, '多账号那一段的 catch 不再直接报出错');
});

test('**接线** · 合成在自动放行之前,自动放行收的是合成出来的判定结果', () => {
  const compose = ROUTE.indexOf('const verdict = composeWithdrawalVerdict(outcomes);');
  const auto = ROUTE.search(/maybeAutoApproveWithdrawal\(\{ tenant, transactionId: txRow\.id, verdict \}\)/);
  assert.ok(compose >= 0, '提现接口:找不到合成本笔判定结果那一句');
  assert.ok(auto >= 0, '提现接口:自动放行没有收合成出来的 verdict');
  assert.ok(compose < auto, '提现接口:合成落在自动放行之后');
  for (const check of REQUIRED_WITHDRAWAL_CHECKS) {
    const at = ROUTE.indexOf(`'${check}'`);
    assert.ok(at >= 0 && at < compose, `提现接口:「${check}」的报到不在合成之前`);
  }
});

test('**接线** · 写入失败汇总:两个判定函数返回的 + 高风险档那一处,都进同一份清单', () => {
  assert.match(ROUTE, /const r = await evaluateWithdrawalRisk\([^)]*\);\s*outcomes\.push\([^;]*\);\s*writeFailures\.push\(\.\.\.r\.writeFailures\);/, '提现风控的写入失败没进清单');
  assert.match(ROUTE, /const r = await markPromoReview\(\{[\s\S]*?\}\);\s*writeFailures\.push\(\.\.\.r\.writeFailures\);/, '活动稽核的写入失败没进清单');
  assert.match(ROUTE, /const f = await collectReviewWrite\('high_risk_user', markWithdrawalForReview\(txRow\.id, tenant\.id, 'high_risk_user', 'HIGH'\)\);\s*if \(f\) writeFailures\.push\(f\);/, '高风险档标记的写入失败没进清单');
  assert.match(ROUTE, /if \(needsFallbackMark\(verdict, writeFailureCount\)\) \{\s*await markWithdrawalForReview\(txRow\.id, tenant\.id, 'risk_eval_error'/, '判不了 / 写失败时没有补写 risk_eval_error');
});

test('**自动放行**:第一句就看本笔判定结果,不是通过直接留在待审核', () => {
  const w = codeOf('src/lib/withdrawals.ts');
  assert.match(w, /export async function maybeAutoApproveWithdrawal\(args: \{[^)]*verdict: WithdrawalRiskVerdict \}\)[^{]*\{\s*if \(!args\.verdict\.pass\) return 'PENDING';/,
    'maybeAutoApproveWithdrawal 不再把「本笔判定结果不是通过」放在第一道 —— 库里那格标记又成了唯一依据');
});

test('**先判后写** · 提现风控各条规则全部判完之后才开始写标记 / 告警', () => {
  const fn = regionFrom(codeOf('src/lib/risk.ts'), 'export async function evaluateWithdrawalRisk(', 'export interface PassThroughDeductions', 'evaluateWithdrawalRisk');
  // 锚点随「最后一条规则」走:批 5 T52 在过账套现之后加了拆单,最后一句判定改成拆单命中那一句
  // (意图一字没变:写标记 / 告警必须排在**最后一条**规则判完之后)。
  const lastJudge = fn.indexOf('if (v.hit) {');
  assert.ok(lastJudge >= 0, '找不到最后一条规则(拆单)的命中判定句 —— 形状变了,回来重读这条守卫');
  assert.ok(lastJudge > fn.indexOf('if (wageredCents < needCents)'), '拆单不在过账套现之后 —— 最后一条规则的锚点要跟着挪');
  for (const write of ['collectReviewWrite(', 'markWithdrawalForReview(', 'raiseFlag(', 'notifyOperators(']) {
    const first = fn.indexOf(write);
    assert.ok(first < 0 || first > lastJudge, `evaluateWithdrawalRisk:${write} 出现在最后一条规则判完之前 —— 又变回「判一条写一条」,第一处写失败会连带后面几条判都不判`);
  }
  assert.match(fn, /for \(const h of hits\) \{/, '写入段不再逐条遍历命中清单');
});

test('**不许吞**:risk.ts 里写待审标记不再挂 .catch(写失败由收集逻辑接住)', () => {
  const risk = codeOf('src/lib/risk.ts');
  assert.doesNotMatch(risk, /markWithdrawalForReview\([^;]*\)\.catch\(/, 'risk.ts 里又有写待审标记的 .catch —— 写失败会被吞成「没命中」');
});

// ── ③ 测试注入点 ──────────────────────────────────────────────────────────

test('`_setReviewMarkFaultForTest` 只许在 E2E 脚本里调用,且注入用例真的在用它', () => {
  const lines = (f: string) => readFileSync(f, 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
  const files = repoFiles(/^(src|scripts)\/.*\.tsx?$/);
  assert.ok(files.length > 200, `前置:扫描面塌了,只扫到 ${files.length} 个文件`);
  const callers = files.filter((f) => lines(f).some((l) => /_setReviewMarkFaultForTest\(/.test(l) && !/export function _setReviewMarkFaultForTest/.test(l)));
  assert.ok(callers.includes('scripts/e2e-risk-detection.ts'), '前置:注入用例(scripts/e2e-risk-detection.ts ⑬)没有调注入口 —— 用例被删了?');
  const outside = callers.filter((f) => !/^scripts\/e2e-[^/]+\.ts$/.test(f));
  assert.deepEqual(outside, [], `这些非 E2E 文件调了待审标记的故障注入口:${outside.join(', ')}`);
});
