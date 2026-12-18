import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  EMPTY_AGG, addAgg, aggOut, aggOfRow, unresolvedOf, trendOf, handlingOf, durationText, autoMatchRateOf, AUTO_MATCH_DIMENSIONS,
} from '../src/lib/reconOverviewMetricsSpec';
import { fromMinorUnits, ACCOUNT_CURRENCY } from '../src/lib/money';

// 对账总览 · 金额指标纯层(T18 第②段)。HTTP 那一端(读库核对 / 租户时区分日 / 隔离)在 `scripts/e2e-recon-overview.ts` ⑧–⑩;
// 这里钉纯函数的每个分支,外加两条源码守卫(金额聚合只有一份 SQL 片段 · 边界带时区)。

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');
const usd = (c: bigint) => fromMinorUnits(c, ACCOUNT_CURRENCY);

test('未核平金额:两档严重度恒定都出;合计 = 绝对值之和(不相抵);金额未知单列、不当 0', () => {
  const u = unresolvedOf([
    { severity: 'CRITICAL', agg: { count: 3, absUsdCents: 800n, unknownCount: 1 } },
  ]);
  assert.deepEqual(u.bySeverity.map((x) => x.severity), ['CRITICAL', 'NORMAL']);
  assert.deepEqual(u.bySeverity[0].agg, { count: 3, absUsd: usd(800n), unknownCount: 1 });
  assert.deepEqual(u.bySeverity[1].agg, { count: 0, absUsd: usd(0n), unknownCount: 0 }, '没有单的那一档是 0 张,不是缺一格');
  const both = unresolvedOf([
    { severity: 'NORMAL', agg: { count: 1, absUsdCents: 100n, unknownCount: 0 } },
    { severity: 'CRITICAL', agg: { count: 3, absUsdCents: 800n, unknownCount: 1 } },
  ]);
  assert.deepEqual(both.total, { count: 4, absUsd: usd(900n), unknownCount: 1 });
});

test('聚合:addAgg 逐项相加;aggOfRow 吃驱动给的 string / bigint,空行 = 0', () => {
  assert.deepEqual(addAgg({ count: 1, absUsdCents: 5n, unknownCount: 2 }, { count: 2, absUsdCents: 7n, unknownCount: 0 }), { count: 3, absUsdCents: 12n, unknownCount: 2 });
  assert.deepEqual(aggOfRow({ n: 2, absCents: '1234', unknown: 1 }), { count: 2, absUsdCents: 1234n, unknownCount: 1 });
  assert.deepEqual(aggOfRow({ n: 2n, absCents: 99n, unknown: 0n }), { count: 2, absUsdCents: 99n, unknownCount: 0 });
  assert.deepEqual(aggOfRow({ n: 0, absCents: null, unknown: 0 }), EMPTY_AGG);
  assert.deepEqual(aggOfRow(undefined), EMPTY_AGG);
  assert.deepEqual(aggOut({ count: 1, absUsdCents: 150n, unknownCount: 0 }), { count: 1, absUsd: usd(150n), unknownCount: 0 });
});

test('趋势:与日历区间逐日对齐(升序),没有单的日子补 0 张', () => {
  const days = ['2031-05-01', '2031-05-02', '2031-05-03'];
  const t = trendOf(days, new Map([['2031-05-02', { count: 2, absUsdCents: 300n, unknownCount: 1 }]]), new Map([['2031-05-03', { count: 1, absUsdCents: 0n, unknownCount: 1 }]]));
  assert.deepEqual(t.map((x) => x.day), days);
  assert.deepEqual(t[0].opened, { count: 0, absUsd: usd(0n), unknownCount: 0 });
  assert.deepEqual(t[1].opened, { count: 2, absUsd: usd(300n), unknownCount: 1 });
  assert.deepEqual(t[2].closed, { count: 1, absUsd: usd(0n), unknownCount: 1 }, '全部金额未知的一天:金额 0、未知 1 —— 两个数都给,不合成一个');
});

test('平均处理时长:两档恒定都出;没有关闭的单 = null(显示「—」,不是 0 分钟)', () => {
  const h = handlingOf([{ severity: 'CRITICAL', n: 2, avgSec: '7200.4' }]);
  assert.deepEqual(h, [
    { severity: 'CRITICAL', closedCount: 2, avgSeconds: 7200 },
    { severity: 'NORMAL', closedCount: 0, avgSeconds: null },
  ]);
  assert.equal(durationText(null), '—');
  assert.equal(durationText(59), '1 分钟');
  assert.equal(durationText(1800), '30 分钟');
  assert.equal(durationText(7200), '2.0 小时');
  assert.equal(durationText(86400 * 3), '3.0 天');
});

test('自动匹配率:按笔数,只算逐笔勾对维度,取日历格子的四个数;没核过 = null;带口径标记', () => {
  const cell = (consistent: number, mismatch = 0, unresolvable = 0, pending = 0) => ({ counts: { consistent, mismatch, unresolvable, pending } });
  const dims = [
    { dimension: 'D01', objects: [{ cells: [cell(4), null, cell(2, 1)] }] },
    { dimension: 'D02', objects: [{ cells: [cell(9, 0, 1)] }] },
    { dimension: 'D04', objects: [{ cells: [cell(0, 50)] }] }, // 余额类,不进
    { dimension: 'D21', objects: [{ cells: [cell(0, 30)] }] }, // 与 D05 同一批单,不进
    { dimension: 'D22', objects: [{ cells: [{ counts: null }] }] },
  ];
  const r = autoMatchRateOf(dims);
  assert.equal(r.basis, 'count');
  assert.equal(r.matched, 15);
  assert.equal(r.total, 17);
  assert.equal(r.ratePct, 88.2, '15/17 = 88.235…% → 向下取一位 88.2');
  assert.deepEqual([...r.dimensions], ['D01', 'D02', 'D03', 'D05']);
  assert.equal(autoMatchRateOf([]).ratePct, null);
  assert.ok(!AUTO_MATCH_DIMENSIONS.includes('D04') && !AUTO_MATCH_DIMENSIONS.includes('D06') && !AUTO_MATCH_DIMENSIONS.includes('D21'));
});

test('守卫:金额聚合只有一份 SQL 片段,「未知单列、绝对值」都在里面;五处金额查询都用它', () => {
  const src = read('src/lib/reconOverviewMetrics.ts');
  const m = /const AMOUNT_AGG = Prisma\.sql`([\s\S]*?)`;/.exec(src);
  assert.ok(m, '金额聚合片段 AMOUNT_AGG 不见了');
  assert.match(m![1], /SUM\(ABS\(e\."diffUsdCents"\)\)/, '合计不是绝对值 —— 正负会相抵(PO 定 A,D-614)');
  assert.match(m![1], /FILTER \(WHERE e\."diffUsdCents" IS NULL\)/, '金额未知没有单列 —— 会被当成 0');
  assert.equal((src.match(/\$\{AMOUNT_AGG\}/g) ?? []).length, 5, '未核平 / 今日新增 / 今日关闭 / 趋势新增 / 趋势关闭 五处都该用同一个片段');
  assert.doesNotMatch(src.replace(m![0], ''), /diffUsdCents/, '片段之外又自己写了一遍金额口径');
});

test('守卫:差错统计的时间边界一律带 `::timestamptz AT TIME ZONE \'UTC\'`,归日用租户时区平移', () => {
  const src = read('src/lib/reconOverviewMetrics.ts');
  const bounds = src.match(/"(?:createdAt|closedAt)"\s*(?:>=|<)\s*\$\{[^}]+\}(::timestamptz AT TIME ZONE 'UTC')?/g) ?? [];
  assert.ok(bounds.length >= 10, `边界只找到 ${bounds.length} 处 —— 扫描面塌了`);
  for (const b of bounds) assert.match(b, /AT TIME ZONE 'UTC'$/, `边界没带时区:${b}`);
  assert.equal((src.match(/make_interval\(mins => \$\{shift\}::int\)/g) ?? []).length, 2, '趋势两处归日都要平移到租户时区');
  assert.match(src, /e\."tenantId" = \$\{tenantId\}/);
  assert.equal((src.match(/FROM "ReconException" e\s+WHERE e\."tenantId" = \$\{tenantId\}/g) ?? []).length, 6, '六条差错统计查询都要以租户条件开头');
});
