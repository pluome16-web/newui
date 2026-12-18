import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  catalogAuditFindings, catalogAuditLevel, catalogAuditDetail,
  CATALOG_AUDIT_SLOW_MS, type CatalogAuditFacts,
} from '../src/lib/catalogAuditSpec';
import { DEGRADED_OF } from '../src/lib/cronDegraded';
import { MARKDOWN, sourceFragments } from './degradedCorpus';
import { regionFrom } from './sliceAt';

// 游戏目录核对的结论文字不许带 markdown(T27,2026-09-13)。
//
// 这些句子由 `catalogAuditSpec` 产出,经调度器放进摘要的 `detail`,再被降级登记表
// 原样透传到服务状况页与告警 —— 两处都不解析 markdown,星号就是星号。
// `cronDegradedOwner.test` 扫的是它自己造的摘要,看不到这里的真文字,所以单独钉:
//   ① 每一类结论**喂事实真跑**,逐句扫(纪律 ②ˣ:源码行干净证明不了产出干净);
//   ② 经降级判据拼出来的最终说明同样干净,且真的含那句结论(接线,纪律 ②⁗);
//   ③ 用源码字面量核一遍「上面的输入走遍了每个分支」—— 与 ① 不同源。

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const SPEC_SRC = read('src/lib/catalogAuditSpec.ts');

/** 一份「全部正常」的事实。每一类只改自己那一项。 */
const OK: CatalogAuditFacts = {
  subMembersChecked: 5, subMembersOrphaned: 0, subMembersSideMismatch: 0,
  providerGamesChecked: 2361, missingAnchorMissing: 0, disabledWithoutReason: 0,
  enabledWithDisableTrace: 0, delistedWithoutActor: 0,
  categoryAssignsChecked: 16, categoryAssignsCrossTenant: 0,
  durationMs: 120,
};

/** 每一类结论:触发它的事实 + 它必须照常说出的那半句(防「删光文字也算干净」)。 */
const CASES: ReadonlyArray<{ key: string; facts: Partial<CatalogAuditFacts>; must: RegExp }> = [
  { key: 'catalog-audit-idle', facts: { providerGamesChecked: 0 }, must: /此刻在空转/ },
  { key: 'subcat-orphan', facts: { subMembersOrphaned: 2 }, must: /返水也会按那个二级的档结算/ },
  { key: 'subcat-side-mismatch', facts: { subMembersSideMismatch: 2 }, must: /费率解析会取到两个里的随机一个/ },
  { key: 'category-cross-tenant', facts: { categoryAssignsCrossTenant: 2 }, must: /租户隔离被穿了/ },
  { key: 'state-anchor-missing', facts: { missingAnchorMissing: 2 }, must: /升级不到「疑似退市」/ },
  { key: 'disabled-no-reason', facts: { disabledWithoutReason: 2 }, must: /停用是必填原因的/ },
  { key: 'enabled-stale-trace', facts: { enabledWithDisableTrace: 2 }, must: /还留着停用痕迹/ },
  { key: 'delist-no-actor', facts: { delistedWithoutActor: 2 }, must: /没记是谁按的/ },
  { key: 'catalog-audit-slow', facts: { durationMs: CATALOG_AUDIT_SLOW_MS + 1_000 }, must: /退化成了全表扫/ },
];

const factsOf = (c: { facts: Partial<CatalogAuditFacts> }): CatalogAuditFacts => ({ ...OK, ...c.facts });

/** 与调度器 `catalog-audit` 任务的返回值同形(形状由 ② 里的源码断言钉着)。 */
function summaryOf(f: CatalogAuditFacts) {
  const findings = catalogAuditFindings(f);
  const level = catalogAuditLevel(findings);
  const detail = catalogAuditDetail(f, findings);
  return { ...f, level, detail, findings: findings.map((x) => x.key) };
}

// ── 前置:输入覆盖了判据层的每一类结论 ────────────────────────────────────────

test('前置:判据层源码里的每个结论 key 都有一条输入(新加一类却没补输入 = 那一类的星号被放过)', () => {
  const inSource = [...SPEC_SRC.matchAll(/^\s+key: '([a-z-]+)',$/gm)].map((m) => m[1]).sort();
  assert.ok(inSource.length >= 9, `只从 catalogAuditSpec 解析出 ${inSource.length} 个结论 key —— 解析口径塌了,下面的逐类断言在空转`);
  assert.deepEqual(CASES.map((c) => c.key).sort(), inSource, 'CASES 与 catalogAuditSpec 的结论 key 对不上 —— 给新的那一类补一条输入');
});

// ── ① 判据层的真实产出,逐类逐句 ─────────────────────────────────────────────

for (const c of CASES) {
  test(`无 markdown · catalogAuditSpec「${c.key}」:喂事实真跑出来的结论没有 ** 与反引号,且照常说出了那半句`, () => {
    const f = factsOf(c);
    const hit = catalogAuditFindings(f).find((x) => x.key === c.key);
    assert.ok(hit, `catalogAuditSpec 喂了 ${JSON.stringify(c.facts)} 却没报出「${c.key}」—— 输入没走到那个分支,下面的扫描在空转`);
    assert.match(hit.text, c.must, `catalogAuditSpec「${c.key}」的结论没说出该说的那半句(文字被删光也会显得「干净」):${hit.text}`);
    assert.doesNotMatch(hit.text, MARKDOWN,
      `catalogAuditSpec「${c.key}」的结论里有 markdown —— 服务状况页与告警不解析它,运营看到的是字面星号 / 反引号:${hit.text}`);
    const detail = catalogAuditDetail(f, catalogAuditFindings(f));
    assert.doesNotMatch(detail, MARKDOWN, `catalogAuditDetail 汇总「${c.key}」时带出了 markdown:${detail}`);
  });
}

test('无 markdown · catalogAuditSpec 全部正常时的汇总句,与多类同时出现时拼起来的汇总句', () => {
  const ok = catalogAuditDetail(OK, catalogAuditFindings(OK));
  assert.match(ok, /目录一致性正常/, `正常时的汇总句没产出:${ok}`);
  assert.doesNotMatch(ok, MARKDOWN, `catalogAuditDetail 正常时的汇总句里有 markdown:${ok}`);
  const all = CASES.filter((c) => c.key !== 'catalog-audit-idle').reduce<CatalogAuditFacts>((acc, c) => ({ ...acc, ...c.facts }), OK);
  const fs = catalogAuditFindings(all);
  assert.equal(fs.length, CASES.length - 1, '多类同时出现时没有全部报出');
  const detail = catalogAuditDetail(all, fs);
  assert.doesNotMatch(detail, MARKDOWN, `catalogAuditDetail 多类拼接的汇总句里有 markdown:${detail}`);
});

// ── ② 接线:经 `catalog-audit` 降级判据拼出来的最终说明 ───────────────────────

test('接线前置:调度器把 catalogAuditDetail 的结论原文放进了摘要的 detail 与 level', () => {
  const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');
  const job = regionFrom(strip(read('src/lib/scheduler.ts')), "key: 'catalog-audit',", "key: 'system-balance-rollup',", '目录核对任务');
  assert.match(job, /const detail = catalogAuditDetail\(facts, findings\);/, '调度器的目录核对任务不再用 catalogAuditDetail 生成说明 —— 下面按它拼的摘要与生产不同形');
  assert.match(job, /return \{ \.\.\.facts, level, detail,/, '调度器的目录核对任务不再把 level / detail 放进摘要 —— 降级判据读不到结论原文');
});

for (const c of CASES) {
  test(`接线 · catalog-audit 降级说明「${c.key}」:拼进了核对结论原文,且没有 ** 与反引号`, () => {
    const f = factsOf(c);
    const text = catalogAuditFindings(f).find((x) => x.key === c.key)?.text;
    assert.ok(text, `「${c.key}」没产出结论,接线无从验起`);
    const out = DEGRADED_OF['catalog-audit'](summaryOf(f));
    assert.ok(out !== null, `「${c.key}」这一轮有发现,catalog-audit 降级判据却没标黄`);
    assert.ok(out.includes(text), `catalog-audit 降级说明没拼进「${c.key}」的核对结论原文 —— 服务状况页只剩一句空话:${out}`);
    assert.doesNotMatch(out, MARKDOWN, `catalog-audit 降级说明(「${c.key}」)里有 markdown —— 页面原样显示:${out}`);
  });
}

// ── ③ 与 ① 不同源的对照:源码里每段中文字面量都出现在真跑产出里 ─────────────

test('判据层源码里每一段中文字面量都出现在真跑产出里(漏了 = 那个分支没被扫到)', () => {
  const frags = sourceFragments(SPEC_SRC);
  assert.ok(frags.length >= 15, `只从 catalogAuditSpec 切出 ${frags.length} 段中文字面量 —— 切分口径塌了,这条对照在空转`);
  const produced = [
    catalogAuditDetail(OK, catalogAuditFindings(OK)),
    ...CASES.flatMap((c) => catalogAuditFindings(factsOf(c)).map((x) => x.text)),
  ];
  const missing = frags.filter((s) => !produced.some((p) => p.includes(s)));
  assert.deepEqual(missing, [], `这些字面量在真跑产出里一次都没出现 —— 给 CASES 补一条能走到它的输入:${missing.join(' | ')}`);
});
