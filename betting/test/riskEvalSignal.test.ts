import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { repoFiles } from './scanFiles';
import { regionFrom } from './sliceAt';
import { RISK_EVAL_SITES, scanRiskEvalSites, checkRiskEvalSites, blankComments } from './riskEvalSites';
import { applySignalCount } from '../src/lib/providerSignalSpec';
import {
  RISK_EVAL_STAGE_LABEL, RISK_EVAL_ROW_LABEL, RISK_EVAL_WINDOW_MS, RISK_EVAL_SERVICE_KEY,
  riskEvalStateKey, riskEvalVerdict, riskEvalAlertKey, riskEvalAlertTitle, riskEvalAlertDetail, riskEvalErrorSummary,
  type RiskEvalStage,
} from '../src/lib/riskEvalSignalSpec';

// 风控判定出错不再静默(2026-09-18,战役「风控与审计整改」T07 · 盘点 #15)。
//
// 判定全部喂数据跑(纪律 ②ˣ);源码只用来钉「接没接线」(②⁗),而接线由扫描器按括号配对判位置,
// **逐个调用点**出结论,不用 `some`(②⁷)—— 合成「文件里出现过一次记录函数」的话,
// 删掉其中一处的记录照样绿,而那正是盘点 #15 的原始形态。

const read = (rel: string) => readFileSync(rel, 'utf8');
const NOW = Date.UTC(2026, 8, 18, 12, 0, 0);
const HOUR = 3_600_000;
const stateWith = (stages: RiskEvalStage[], at: number) =>
  stages.reduce((s, k) => applySignalCount(s, k, new Date(at)), null as ReturnType<typeof applySignalCount> | null);

// ── 模块形态 ──────────────────────────────────────────────────────────────────

test('纯模块:无 server-only、只引纯层(否则本文件 import 即中止 → 覆盖为零而汇总只报 fail 数)', () => {
  const src = blankComments(read('src/lib/riskEvalSignalSpec.ts'));
  assert.doesNotMatch(src, /server-only/);
  const imports = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
  assert.ok(imports.length >= 1, '一个 import 都没扫到 —— 守卫在空转');
  for (const i of imports) assert.match(i, /^\.\/(cronSpec|providerSignalSpec|riskTypeLabels)$/, `引了 ${i} —— 只许引纯层`);
});

test('记录函数复用中性出口 recordProviderSignal,不另造一套读 → 加一 → 写 → 告警', () => {
  const src = blankComments(read('src/lib/riskEvalSignal.ts'));
  const body = regionFrom(src, 'export async function noteRiskEvalFailure', 'export async function readRiskEvalStates', 'noteRiskEvalFailure 函数体');
  assert.match(body, /await recordProviderSignal\(\{/, '没走中性出口 —— 又写了一套自己的计数');
  assert.match(body, /stateKey: riskEvalStateKey\(tenantId\)/, '存储键不是按租户取的');
  assert.match(body, /countKey: stage/, '计数键不是环节');
  assert.doesNotMatch(body, /systemState\.|fireAlert\(/, '函数体里直接碰了 SystemState / 告警 —— 绕过了中性出口');
});

// ── 纯层判定:两个方向都钉 ─────────────────────────────────────────────────────

test('零失败 → 绿,说明列以「判定正常」开头', () => {
  const v = riskEvalVerdict({ byTenant: { 本站: null }, now: NOW });
  assert.equal(v.status, 'up');
  assert.equal(v.label, RISK_EVAL_ROW_LABEL.none);
  assert.ok(v.detail.startsWith(`${RISK_EVAL_ROW_LABEL.none}:`), v.detail);
  assert.doesNotMatch(v.detail, /下注 ×/, '没出过错却点了环节');
});

test('近 24h 出过错 → 黄,点名环节与次数、以「判定出错」开头', () => {
  const s = stateWith(['bet', 'bet', 'big_win', 'deposit'], NOW - HOUR);
  const v = riskEvalVerdict({ byTenant: { 本站: s }, now: NOW });
  assert.equal(v.status, 'warn');
  assert.equal(v.label, RISK_EVAL_ROW_LABEL.hit);
  assert.ok(v.detail.startsWith(`${RISK_EVAL_ROW_LABEL.hit}:`), v.detail);
  assert.match(v.detail, /下注 ×2/, `没说出下注 2 次:${v.detail}`);
  assert.match(v.detail, /大额中奖 ×1/, v.detail);
  assert.match(v.detail, /充值 ×1/, v.detail);
});

test('出错已超过 24h → 回到绿(不许常亮),说明列说得出「上一次」', () => {
  const s = stateWith(['chargeback'], NOW - RISK_EVAL_WINDOW_MS - HOUR);
  const v = riskEvalVerdict({ byTenant: { 本站: s }, now: NOW });
  assert.equal(v.status, 'up');
  assert.match(v.detail, /上一次/, v.detail);
});

test('平台视图:只点名出了错的租户,没出错的租户不出现在说明里', () => {
  const v = riskEvalVerdict({ byTenant: { tenant_a: stateWith(['bet'], NOW - HOUR), tenant_b: null }, now: NOW });
  assert.equal(v.status, 'warn');
  assert.match(v.detail, /tenant_a:下注 ×1/, v.detail);
  assert.doesNotMatch(v.detail, /tenant_b/, '没出错的租户被点名 —— 运营会去查错租户');
});

test('五个环节都有人话,且都不写 markdown', () => {
  const stages: RiskEvalStage[] = ['bet', 'big_win', 'deposit', 'chargeback', 'withdrawal_write'];
  for (const k of stages) {
    assert.ok(RISK_EVAL_STAGE_LABEL[k], `${k} 没有人话`);
    const d = riskEvalAlertDetail('t1', k, stateWith([k], NOW)!, new Error('boom'));
    assert.doesNotMatch(riskEvalAlertTitle(k) + d, /\*\*|`/, `${k} 的告警写了 markdown`);
    assert.match(d, /boom/, `${k} 的告警正文没带错误摘要`);
  }
});

test('告警节流锚 = 租户 + 环节;错误摘要只取首行、截断', () => {
  assert.notEqual(riskEvalAlertKey('t1', 'bet'), riskEvalAlertKey('t2', 'bet'), '两个租户共用一个节流锚 —— 一个租户的告警会吃掉另一个的');
  assert.notEqual(riskEvalAlertKey('t1', 'bet'), riskEvalAlertKey('t1', 'deposit'), '两个环节共用一个节流锚');
  assert.equal(riskEvalErrorSummary(new Error('line1\n    at stack')), 'line1');
  assert.ok(riskEvalErrorSummary('x'.repeat(500)).length <= 201);
  assert.equal(riskEvalStateKey('abc'), 'risk-eval-failure:abc');
});

// ── 调用点登记表:扫描器先证明自己会红 ──────────────────────────────────────────

const SRC_FILES = Object.fromEntries(repoFiles(/^src\/.*\.tsx?$/).map((f) => [f, read(f)]));

test('真仓库:每个判定调用点都登记了、出错分支都调了登记的处理(扫描面下限 ≥ 16)', () => {
  const found = scanRiskEvalSites(SRC_FILES);
  assert.ok(found.length >= 16, `只扫到 ${found.length} 个调用点 —— 扫描面塌了(原有 17 处)`);
  assert.ok(RISK_EVAL_SITES.length >= 16, '登记表被删空了');
  assert.deepEqual(checkRiskEvalSites(found), []);
});

test('扫到 0 个调用点必须红(防空转)', () => {
  const problems = checkRiskEvalSites(scanRiskEvalSites({}));
  assert.ok(problems.length >= 16, `空扫描面只报了 ${problems.length} 条 —— 登记项的次数核对没起作用`);
});

test('fixture:真实文件里删掉一处记录调用(恢复空 catch)→ 红并点名文件:行', () => {
  const f = 'src/app/api/games/[game]/play/route.ts';
  const cut = SRC_FILES[f].replace("await noteRiskEvalFailure('big_win', tenant.id, e);", '/* ignore */');
  assert.notEqual(cut, SRC_FILES[f], 'fixture 没切到 —— 原文改了,本条要跟着改锚');
  const problems = checkRiskEvalSites(scanRiskEvalSites({ ...SRC_FILES, [f]: cut }));
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], /play\/route\.ts:\d+ POST 的 evaluateBigWin 出错分支没调 noteRiskEvalFailure\('big_win'\)/, problems[0]);
});

test('fixture:.catch 形态改回 `.catch(() => {})` → 红并点名', () => {
  const f = 'src/lib/deposits.ts';
  const cut = SRC_FILES[f].replace(".catch((e) => noteRiskEvalFailure('chargeback', order.tenantId, e))", '.catch(() => {})');
  assert.notEqual(cut, SRC_FILES[f], 'fixture 没切到');
  const problems = checkRiskEvalSites(scanRiskEvalSites({ ...SRC_FILES, [f]: cut }));
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], /deposits\.ts:\d+ reverseDeposit 的 evaluateChargebackRisk/, problems[0]);
});

test('fixture:记录调用写错环节 → 红(环节是计数键,写错 = 页面点错环节)', () => {
  const f = 'src/integrations/cryptogame/wallet.ts';
  const cut = SRC_FILES[f].replace("await noteRiskEvalFailure('big_win', user.tenantId, e);", "await noteRiskEvalFailure('bet', user.tenantId, e);");
  assert.notEqual(cut, SRC_FILES[f], 'fixture 没切到');
  const problems = checkRiskEvalSites(scanRiskEvalSites({ ...SRC_FILES, [f]: cut }));
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], /cgWin 的 evaluateBigWin/, problems[0]);
});

test('fixture:新加一个没登记的调用点 → 红并点名', () => {
  const extra = `export async function newPayout() {\n  try { await evaluateBigWin({ payoutAmount: 1n }); } catch (e) { await noteRiskEvalFailure('big_win', 't', e); }\n}\n`;
  const problems = checkRiskEvalSites(scanRiskEvalSites({ ...SRC_FILES, 'src/lib/newPayout.ts': extra }));
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], /src\/lib\/newPayout\.ts:2 newPayout 里新调了 evaluateBigWin,没在 .* 登记/, problems[0]);
});

test('fixture:把调用挪到 try 外面(记录那一句原文还在)→ 按位置判为裸调用', () => {
  const src = `export async function f() {\n  await evaluateBetRisk({});\n  try { } catch (e) { await noteRiskEvalFailure('bet', 't', e); }\n}\n`;
  const reg = [{ file: 'x.ts', fn: 'f', callee: 'evaluateBetRisk', count: 1, handler: { kind: 'note' as const, stage: 'bet' as const } }];
  const problems = checkRiskEvalSites(scanRiskEvalSites({ 'x.ts': src }), reg);
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], /x\.ts:2 f 的 evaluateBetRisk 没有被 try\/catch 或 \.catch 包住/, problems[0]);
});

// ── 其余接线 ──────────────────────────────────────────────────────────────────

test('提现接口:写入失败条数 > 0 时记「提现写入失败」,且在 writeFailureCount 算出之后', () => {
  const src = blankComments(read('src/app/api/wallet/withdraw/route.ts'));
  const seg = regionFrom(src, 'const writeFailureCount = writeFailures.length;', 'needsFallbackMark(', '提现写入失败那一段');
  assert.match(seg, /if \(writeFailureCount > 0\) \{\s*await noteRiskEvalFailure\('withdrawal_write', tenant\.id,/, '提现写入失败没计入风控判定信号');
});

test('服务状况:租户视图读本租户、平台视图读全部租户,两个都把这一行放进返回值', () => {
  const src = blankComments(read('src/lib/serviceHealth.ts'));
  const tenantFn = regionFrom(src, 'export async function tenantServiceHealth', 'async function tenantCronRows', 'tenantServiceHealth');
  assert.match(tenantFn, /services\.push\(await riskEvalService\(\{ scope: 'tenant', tenantId: tenant\.id \}\)\)/, '租户视图没有「风控判定」行,或没按会话租户取');
  const platformFn = regionFrom(src, 'export async function platformServiceHealth', 'async function runtimeNoticesAll', 'platformServiceHealth');
  assert.match(platformFn, /const riskEvalRow = await riskEvalService\(\{ scope: 'platform', tenants \}\)/, '平台视图没取「风控判定」行');
  assert.match(regionFrom(platformFn, 'platform: [APP,', '], tenants:', '平台服务数组'), /\briskEvalRow\b/, '取了但没放进平台服务数组(能力消失)');
  const svc = regionFrom(src, 'export async function riskEvalService', '\n}\n', 'riskEvalService');
  assert.match(svc, /riskEvalVerdict\(/, '判定没走纯层');
  assert.match(svc, /key: RISK_EVAL_SERVICE_KEY/);
  assert.equal(RISK_EVAL_SERVICE_KEY, 'riskEvalFailure');
});

test('风控巡检:摘要发送不再 .catch(() => {}) 吞掉,失败记逐项、不计入已发', () => {
  const src = blankComments(read('src/lib/risk.ts'));
  const digest = regionFrom(src, 'async function sendRiskDigest', 'export async function runRiskSweeps', 'sendRiskDigest');
  assert.doesNotMatch(digest, /\.catch\(\(\) => \{\}\)/, '摘要发送失败又被吞掉了 —— 发不出去也计为已发');
  const sweep = regionFrom(src, 'export async function runRiskSweeps', '\n}\n', 'runRiskSweeps');
  assert.match(sweep, /try \{\s*if \(await sendRiskDigest\(t\)\) digests\+\+;\s*\} catch \(e\) \{ fail\.noteItem\(e\); \}/, '摘要失败没记逐项失败');
});
