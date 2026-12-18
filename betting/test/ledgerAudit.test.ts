import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { auditVerdict, totalLiability, SLOW_MS, SNAPSHOT_STALE_MS, type LedgerAuditFacts } from '../src/lib/ledgerAuditSpec';
import { DEGRADED_OF } from '../src/lib/cronDegraded';
import { regionFrom } from './sliceAt';

// 账本自洽核对(2026-08-24 第二批)的判据守卫。
//
// 这条检查存在的理由本身就是一条教训:钱**怎么动**一直有硬约束(写入时借贷必须相抵、
// 余额只能经 postJournal 改),而**动完之后账目还对不对**在此之前没有任何东西算过 ——
// 于是「零系统性资损」这条验收标准无法证明,只能祈祷。

const OK: LedgerAuditFacts = {
  accountsChecked: 120,
  driftedAccounts: 0,
  driftAbsMinor: 0n,
  unbalancedEntries: 0,
  crossTenantEntries: 0,
  duplicateSystemAccountGroups: 0,
  negativeUserAccounts: 0,
  durationMs: 40,
  systemSnapshotAgeMs: 3 * 60_000, // 三分钟前刚刷过 —— 新鲜
};

test('判据:全都对时不报警(正常的不许黄 —— 一页里有一行永远亮的,整页就没人看了)', () => {
  const v = auditVerdict(OK);
  assert.equal(v.level, 'ok');
  // 批三 v2 起文案带"玩家"二字 —— 口径收窄为只查玩家账户,说清楚免得被读成"全部账户都核过"
  assert.match(v.detail, /120 个玩家侧账户/, '正常时也该说清核对了多少、核对的是哪一类');
});

test('判据:缓存余额与分录对不上 = 严重,且说明里要有差额', () => {
  const v = auditVerdict({ ...OK, driftedAccounts: 3, driftAbsMinor: 616100n });
  assert.equal(v.level, 'critical');
  assert.match(v.detail, /3 个账户/);
  // T17:差额从"最小单位"换成美元(`formatUsdCents` 喂分)—— 616100 分 = $6,161.00,
  // 运营读不出「616100 最小单位」是多是少。
  assert.match(v.detail, /\$6,161\.00/, '不报差额的话,看到的人无法判断这是四舍五入还是一笔大钱');
  assert.equal(/最小单位/.test(v.detail), false, '差额不该再写"最小单位"这个内部说法');
});

test('判据:借贷不相抵 = 严重(账本的根本不变量破了)', () => {
  const v = auditVerdict({ ...OK, unbalancedEntries: 1 });
  assert.equal(v.level, 'critical');
  assert.match(v.detail, /借贷不相抵/);
});

test('判据:两种问题同时出现要都说出来,不能只报第一条', () => {
  const v = auditVerdict({ ...OK, unbalancedEntries: 2, driftedAccounts: 5, driftAbsMinor: 100n });
  assert.match(v.detail, /借贷不相抵/);
  assert.match(v.detail, /5 个账户/, '只报了一种问题 —— 修完第一种才发现还有第二种,白跑一轮');
});

test('判据:玩家账户负余额**不报警** —— 冲正欠款是设计允许的', () => {
  // 按它报警会让某些租户永远挂着一条。这是「正常的不许黄」在本模块的落点。
  const v = auditVerdict({ ...OK, negativeUserAccounts: 7 });
  assert.equal(v.level, 'ok', '把冲正欠款当成异常了 —— 那一行会永远亮着,真信号被埋在里面');
});

test('判据:扫得太慢报注意 —— 这是「该改成增量了」的提前量,不是错', () => {
  const v = auditVerdict({ ...OK, durationMs: SLOW_MS + 1 });
  assert.equal(v.level, 'warn');
  assert.match(v.detail, /增量/, '光说慢没用,要说清下一步该怎么做');
});

test('判据:有漂移时,慢不慢不重要 —— 严重压过注意', () => {
  const v = auditVerdict({ ...OK, driftedAccounts: 1, driftAbsMinor: 5n, durationMs: SLOW_MS + 1 });
  assert.equal(v.level, 'critical', '被降级成 warn 了 —— 账对不上会被当成性能提示');
});

test('负债合计:BigInt 相加,不许经过浮点', () => {
  const rows = [
    { tenantId: 'a', slug: 'a', playerLiabilityMinor: 9007199254740993n, playerAccounts: 1 },
    { tenantId: 'b', slug: 'b', playerLiabilityMinor: 2n, playerAccounts: 1 },
  ];
  // 这个数超过 2^53:用 number 相加会**悄悄**算错,而金额算错正是这条检查要发现的事。
  assert.equal(totalLiability(rows), 9007199254740995n);
});

// ── 接线 ────────────────────────────────────────────────────────────────────

// ── 批三 v2:系统账户快照新鲜度 ────────────────────────────────────────────

test('快照判据:汇总任务停摆(快照太旧)报注意,并说清是哪条任务', () => {
  const v = auditVerdict({ ...OK, systemSnapshotAgeMs: SNAPSHOT_STALE_MS + 60_000 });
  assert.equal(v.level, 'warn');
  assert.match(v.detail, /system-balance-rollup/, '不点名任务的话,看到的人不知道去查什么');
});

test('快照判据:阈值内不报 —— 5 分钟一刷是常态,不许常亮', () => {
  assert.equal(auditVerdict({ ...OK, systemSnapshotAgeMs: 10 * 60_000 }).level, 'ok');
});

test('快照判据:库里还没有系统账户(全新部署)不报', () => {
  assert.equal(auditVerdict({ ...OK, systemSnapshotAgeMs: null }).level, 'ok');
});

test('快照判据:玩家账户漂移(critical)压过快照陈旧(warn)—— 账不对比任务停了急', () => {
  const v = auditVerdict({ ...OK, driftedAccounts: 1, driftAbsMinor: 5n, systemSnapshotAgeMs: SNAPSHOT_STALE_MS * 2 });
  assert.equal(v.level, 'critical');
});

test('快照判据:陈旧与扫描慢同时发生要都说出来', () => {
  const v = auditVerdict({ ...OK, systemSnapshotAgeMs: SNAPSHOT_STALE_MS + 1, durationMs: SLOW_MS + 1 });
  assert.equal(v.level, 'warn');
  assert.match(v.detail, /没刷新/);
  assert.match(v.detail, /增量核对/);
});

test('接线:漂移检查已收窄为只查玩家账户(两条查询同源收窄)', () => {
  // 系统账户自批三起是定时快照,落后于分录是常态 —— 不收窄的话核对上线当天恒报 critical。
  // 汇总查询与明细查询**各钉一条**:漏改明细那半的形态是"总数说没漂移,点开明细却列出一堆系统账户"。
  const src = readFileSync('src/lib/ledgerAudit.ts', 'utf8');
  const driftRegion = regionFrom(src, '① 缓存余额 vs 分录求和', '①ʹ 系统账户快照', 'drift 汇总查询');
  assert.match(driftRegion, /WHERE a\."userId" IS NOT NULL/, '汇总查询没有限定有主账户');
  const detailRegion = regionFrom(src, 'export async function driftedAccountDetails', 'LIMIT', '漂移明细查询');
  assert.match(detailRegion, /AND a\."userId" IS NOT NULL/, '明细查询没有限定有主账户 —— 与汇总口径漂移');
});

test('接线:降级判据认 level,不认负余额个数', () => {
  const pred = DEGRADED_OF['ledger-audit'];
  assert.ok(pred, '账本核对没登记降级判据 —— 告警通道没配的实例上,页面是唯一的信号');
  assert.equal(pred({ level: 'ok', detail: 'x', negativeUserAccounts: 9 }), null,
    '按负余额标黄了 —— 冲正欠款会让这一行永远黄着');
  assert.match(String(pred({ level: 'critical', detail: '3 个账户对不上' })), /3 个账户/);
  assert.match(String(pred({ level: 'warn', detail: '跑了 90 秒' })), /90 秒/);
});

test('接线:核对任务登记进了调度器,并接到了告警通道', () => {
  // scheduler.ts 引用链上有 server-only,测试文件 import 它会整个中止 → 只能扫源码。
  // 行为判据在上面的纯函数用例里,这条只钉「登记与接线存在」。
  const src = readFileSync('src/lib/scheduler.ts', 'utf8');
  assert.match(src, /key: 'ledger-audit'/, '核对没进 JOBS —— 判据写了没人跑');
  assert.match(src, /runLedgerAudit\(\)/, '任务没有真的调用核对函数');
  assert.match(src, /key: 'ledger-drift'/, '核对结果没接到告警通道 —— 对不上也没人会被通知');
});

test('接线:取数层不许把金额经过 JS number(那正是它要发现的那类错)', () => {
  const src = readFileSync('src/lib/ledgerAudit.ts', 'utf8');
  // 金额一律 ::numeric::text 回读后转 BigInt。出现 Number( 包着金额列就是漏了。
  assert.doesNotMatch(src, /Number\((?:drift|liab|r)\[0\]\?\.\w*(?:abs|total|amt)/i,
    '金额被 Number() 转过 —— 超过 2^53 的合计会被浮点悄悄改掉');
  assert.match(src, /BigInt\(drift\[0\]\?\.drift_abs/, '差额合计没有走 BigInt');
  assert.match(src, /BigInt\(r\.total\)/, '租户负债没有走 BigInt');
});

test('接线:明细查询必须带上限 —— 「全都对不上」时不许把整张账户表拉进内存', () => {
  const src = readFileSync('src/lib/ledgerAudit.ts', 'utf8');
  assert.match(src, /LIMIT \$\{limit\}/, '明细查询没有上限');
});
