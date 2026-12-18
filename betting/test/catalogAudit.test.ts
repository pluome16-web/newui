import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import {
  catalogAuditFindings, catalogAuditLevel, catalogAuditDetail,
  CATALOG_AUDIT_SLOW_MS, type CatalogAuditFacts,
} from '../src/lib/catalogAuditSpec';

// ── 游戏目录的跨模块一致性核对(2026-08-29)───────────────────────────────────
//
// 缘起:两级分类 + 游戏状态那轮盘点前后撞出四个缺陷,**每一个都不是「某段代码写错了」**,
// 而是两段各自都对、合起来漂了。静态审查看不见这一类(读代码时两边都合理),
// 守卫只挡得住「代码写法变了」、挡不住「数据漂了」——这一层就是为后者写的。
//
// 判据层是纯函数,所以这里能**喂真实数据形状进去跑**,而不是 grep 源码(纪律 ②ˣ)。

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

/** 一份「全部正常」的事实。每条用例只改自己要验的那一项。 */
const OK: CatalogAuditFacts = {
  subMembersChecked: 5, subMembersOrphaned: 0, subMembersSideMismatch: 0,
  providerGamesChecked: 2361, missingAnchorMissing: 0, disabledWithoutReason: 0,
  enabledWithDisableTrace: 0, delistedWithoutActor: 0,
  categoryAssignsChecked: 16, categoryAssignsCrossTenant: 0,
  durationMs: 120,
};
const keys = (f: Partial<CatalogAuditFacts>) =>
  catalogAuditFindings({ ...OK, ...f }).map((x) => x.key).sort();

test('① 正常的不许报 —— 一页里只要有一行永远亮的,整页就没人看了', () => {
  assert.deepEqual(keys({}), []);
  assert.equal(catalogAuditLevel(catalogAuditFindings(OK)), 'ok');
  // 无发现时也要说清「查了什么」,不是空字符串 —— 空的那一格读不出是「没问题」还是「没跑」。
  const d = catalogAuditDetail(OK, []);
  assert.match(d, /2361 款/);
  assert.match(d, /5 条二级归属/);
  assert.match(d, /16 条分类指派/);
});

test('② 扫到 0 行必须报「空转」,而不是「全都对」', () => {
  // **这是本模块最要紧的一条**:一个查错了范围、扫到 0 行的核对会永远绿,
  // 而绿得比真的没问题还理直气壮。目录恒有 2000+ 行,扫到 0 只可能是查询写错了。
  const idle = { ...OK, providerGamesChecked: 0 };
  assert.deepEqual(keys(idle), ['catalog-audit-idle']);
  assert.equal(catalogAuditLevel(catalogAuditFindings(idle)), 'critical');
  // 空转时**不再往下报**:那些 0 全无意义,一起报出来会让人去查一堆假问题。
  assert.deepEqual(keys({ providerGamesChecked: 0, subMembersOrphaned: 3, missingAnchorMissing: 9 }),
    ['catalog-audit-idle']);
});

test('③ 会错算钱或穿隔离的报 critical,状态机/留痕坏了的报 warn', () => {
  // 分级不是排版:critical 走告警通道(半夜叫人),warn 只进服务状况页。
  // 按 warn 报警会让某一行长期亮着 —— 而它们要人处理、但不该叫醒人。
  for (const f of [
    { subMembersOrphaned: 1 },        // 返水按错档结算
    { subMembersSideMismatch: 1 },    // 「一款游戏只属于一个二级」失效,费率取到随机一个
    { categoryAssignsCrossTenant: 1 },// 租户隔离被穿
  ]) {
    assert.equal(catalogAuditLevel(catalogAuditFindings({ ...OK, ...f })), 'critical',
      `${Object.keys(f)[0]} 应当是 critical —— 它已经在错算钱或穿隔离`);
  }
  for (const f of [
    { missingAnchorMissing: 1 }, { disabledWithoutReason: 1 },
    { enabledWithDisableTrace: 1 }, { delistedWithoutActor: 1 },
  ]) {
    assert.equal(catalogAuditLevel(catalogAuditFindings({ ...OK, ...f })), 'warn',
      `${Object.keys(f)[0]} 应当是 warn —— 它要人处理,但不该半夜叫人`);
  }
});

test('④ 七类不一致各自能被单独报出来 —— 合并成一条的话,漏一类照样绿', () => {
  // 纪律 ②⁷:一条断言盖多个落点时,少一个照样绿。所以逐类各钉一条。
  const cases: Array<[keyof CatalogAuditFacts, string]> = [
    ['subMembersOrphaned', 'subcat-orphan'],
    ['subMembersSideMismatch', 'subcat-side-mismatch'],
    ['categoryAssignsCrossTenant', 'category-cross-tenant'],
    ['missingAnchorMissing', 'state-anchor-missing'],
    ['disabledWithoutReason', 'disabled-no-reason'],
    ['enabledWithDisableTrace', 'enabled-stale-trace'],
    ['delistedWithoutActor', 'delist-no-actor'],
  ];
  for (const [field, key] of cases) {
    assert.deepEqual(keys({ [field]: 3 } as Partial<CatalogAuditFacts>), [key],
      `${field} 非 0 时应当且只应当报 ${key}`);
  }
  // 多类同时出现时全都要报 —— 只报第一条的话,修完一条才知道还有下一条。
  assert.equal(keys({ subMembersOrphaned: 1, missingAnchorMissing: 2, delistedWithoutActor: 3 }).length, 3);
});

test('⑤ 告警文案要给出路,不能只报数字', () => {
  // 状态只报结论不给出路,运营下一步还是要来问人(与 gameStateSpec 的 tip 同一条)。
  const byKey = (k: string, f: Partial<CatalogAuditFacts>) =>
    catalogAuditFindings({ ...OK, ...f }).find((x) => x.key === k)!.text;
  // 跨父孤儿:必须说清它**同时**在错算钱 —— 只说「显示不对」会被当成排版问题往后放。
  assert.match(byKey('subcat-orphan', { subMembersOrphaned: 2 }), /返水|计费|结算/);
  // 状态机卡住:要说清后果是「永远不会有人去确认退市」,否则读者不知道为什么要管它。
  assert.match(byKey('state-anchor-missing', { missingAnchorMissing: 2 }), /疑似退市/);
  assert.match(byKey('disabled-no-reason', { disabledWithoutReason: 1 }), /必填/);
});

test('⑥ 扫太慢也要报 —— 数据量长上来之前就给信号', () => {
  assert.deepEqual(keys({ durationMs: CATALOG_AUDIT_SLOW_MS + 1 }), ['catalog-audit-slow']);
  assert.deepEqual(keys({ durationMs: CATALOG_AUDIT_SLOW_MS }), [], '恰好等于阈值不该报');
});

test('⑦ 接线:取数层按侧解析、复用目录读侧,且挂进了调度器与降级表', () => {
  // 纯函数守卫不覆盖接线(纪律 ②⁗)—— 判据写对、接错地方,故障形态一模一样。
  const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');
  const audit = strip(read('src/lib/catalogAudit.ts'));

  // **按侧分别解析**:混用一套的话,租户用 TenantGame.categoryId 改过一级的游戏
  // 会被误判成孤儿(而它对平台侧并不是)—— 那会让这个核对自己变成误报源。
  assert.match(audit, /const sides = \[\.\.\.new Set\(members\.map\(\(m\) => m\.tenantId\)\)\]/,
    '取数层没有按侧分别解析 —— 租户改过一级的游戏会被误判成孤儿');
  // **复用目录读侧**,不自己写一遍「游戏的一级是什么」——
  // 各写一遍的话,这个核对本身就会成为第五个「两段各自都对」的例子。
  assert.match(audit, /catalogMeta\(side \?\? undefined, \{ includeHidden: true \}\)/,
    '取数层没复用目录读侧 —— 它自己就会漂');
  // 每一类都要有分母:0 不该被当成「全都对」。
  for (const f of ['subMembersChecked', 'providerGamesChecked', 'categoryAssignsChecked']) {
    assert.ok(audit.includes(f), `取数层没回 ${f} —— 没有分母就分不出「没问题」和「没查」`);
  }

  // 挂进调度器,且**只有 critical 才进告警通道**。
  //
  // ⚠️ **必须切到这条任务自己那一段再断言**(纪律 ②⁷):`level === 'critical'` 在
  // scheduler 里出现 2 次(账本核对也有一条)、`str(s, 'detail')` 在降级表里出现 3 次
  // —— 扫全文件的话,把这条任务的分流改坏了会被别人那一份顺手匹配掉(证伪当场抓到)。
  const sch = strip(read('src/lib/scheduler.ts'));
  assert.match(sch, /key: 'catalog-audit',/, '核对没挂进调度器 —— 写了不跑等于没写');
  const job = regionFrom(sch, "key: 'catalog-audit',", "key: 'system-balance-rollup',", '目录核对任务');
  assert.match(job, /level === 'critical',/, '告警没按级别分流 —— warn 会半夜叫人,那一行随后就没人看了');
  assert.match(job, /runCatalogAudit\(\)/, '任务没真的调核对');

  // 降级表把结论**原文**接出来,不在那一层重算(重算正是这个核对要防的形状)。
  const cd = strip(read('src/lib/cronDegraded.ts'));
  assert.match(cd, /'catalog-audit': \(s\) => \{/, '降级表没登记这条任务 —— 服务状况页看不到');
  const pred = regionFrom(cd, "'catalog-audit': (s) => {", "'cryptogame-order-pull'", '目录核对的降级判据');
  assert.match(pred, /str\(s, 'detail'\)/, '降级表没读结论原文 —— 只说「有 N 条问题」要人再去别处查');
  assert.match(pred, /level === 'ok'/, '降级判据没读级别 —— 正常时也会标黄');
});
