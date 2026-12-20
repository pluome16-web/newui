import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// 活动数据下钻 / 活动 ROI 报表「周期结算现金只计一次」的**接线守卫**(X2,2026-12-20)。
//
// 周期结算类活动的现金档在同一事务里写 `RewardGrant`(现金侧)+ 一条占位 `BonusGrant`
// (sourceType='cashback',#231 的幂等锚)。报表把占位行当成锁定奖金又算一次 → 花费显示成 2 倍。
// 修法:锁定侧的每一条查询带共享行判定 `LOCKED_GRANT_ROWS`(`src/lib/promoGrantSql.ts`)。
// 行为由真库 E2E `scripts/e2e-promo-report-single-count.ts` 验;这里只钉「每一处都接上了」——
// **改了的每一处各一条断言**(纪律 ②⁷):合成一条正则的话,少接一处照样绿。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** 一段 `$queryRaw` 模板:从锚点到下一个反引号(这几段 SQL 里都没有反引号,见 tenantReports 的那条注释)。 */
function sqlAfter(src: string, anchor: RegExp, label: string): string {
  const m = anchor.exec(src);
  assert.ok(m, `前置断言:找不到「${label}」那段查询(锚点失效了,不是缺陷本身)`);
  const from = m.index + m[0].length;
  const end = src.indexOf('`', from);
  assert.ok(end > from, `前置断言:「${label}」那段查询没有结尾反引号`);
  return src.slice(m.index, end);
}

// ── 行判定本身:三个分支各有理由,逐个钉 ─────────────────────────────────────
test('LOCKED_GRANT_ROWS 定义在共享 SQL 文件里,且三个分支都在', () => {
  const sql = read('src/lib/promoGrantSql.ts');
  const m = /export const LOCKED_GRANT_ROWS = Prisma\.sql`([^`]*)`/.exec(sql);
  assert.ok(m, 'promoGrantSql.ts 没有导出 LOCKED_GRANT_ROWS —— 两个报表各写一份就会对不上');
  const body = m[1];
  assert.match(body, /g\."sourceType" <> 'cashback'/, '没有排除占位行(sourceType=cashback)—— 现金返现会在锁定侧再算一次');
  assert.match(body, /g\."sourceType" IS NULL OR/,
    '缺了 sourceType 为空的分支 —— 单写 `<> \'cashback\'` 会把 sourceType 为空的真锁定奖金一起排掉');
  assert.match(body, /OR g\."ruleId" IS NULL/,
    '缺了 ruleId 为空的分支 —— 旧 Campaign 时代 sourceType=cashback 的存量行会从报表整笔消失(本单不补存量)');
});

// ── 活动数据下钻(promoRuleStats):锁定聚合 + 锁定趋势,各一条 ───────────────
test('下钻·锁定聚合带 LOCKED_GRANT_ROWS', () => {
  const src = read('src/lib/promoRuleStats.ts');
  assert.match(src, /LOCKED_GRANT_ROWS, type CashAggRow, type LockedAggRow,\n\} from '\.\/promoGrantSql';/, '下钻没从共享文件引用行判定');
  const q = sqlAfter(src, /SELECT \$\{LOCKED_GRANT_AGG\}/, '下钻锁定聚合');
  assert.match(q, /FROM "BonusGrant" g[\s\S]*AND \$\{LOCKED_GRANT_ROWS\}/, '下钻的锁定聚合没带行判定 —— 现金返现在锁定侧又算一次');
});

test('下钻·锁定趋势带 LOCKED_GRANT_ROWS', () => {
  const src = read('src/lib/promoRuleStats.ts');
  const q = sqlAfter(src, /SELECT to_char\(g\."createdAt"/, '下钻锁定趋势');
  assert.match(q, /FROM "BonusGrant" g/, '前置断言:锚到的不是锁定趋势那段');
  assert.match(q, /AND \$\{LOCKED_GRANT_ROWS\}/, '下钻的锁定趋势没带行判定 —— 现金返现同时画在锁定线和现金线上');
});

// ── 活动 ROI(tenantReports.campaignRoi):规则行 + 发放趋势,各一条 ──────────
test('ROI·规则行带 LOCKED_GRANT_ROWS', () => {
  const src = read('src/lib/tenantReports.ts');
  assert.match(src, /^import \{ LOCKED_GRANT_ROWS \} from '\.\/promoGrantSql';$/m, '报表没从共享文件引用行判定');
  const q = sqlAfter(src, /SELECT g\."campaignId" AS cid, g\."ruleId" AS rid,/, 'ROI 规则行');
  assert.match(q, /WHERE g\."tenantId" = \$\{tenantId\}[^\n]*\n(?:\s*--[^\n]*\n)*\s*AND \$\{LOCKED_GRANT_ROWS\}/,
    'ROI 规则行的 WHERE 没带行判定 —— 一笔现金返现在名义发放 / 实际成本与现金列各出现一次');
});

test('ROI·发放趋势带 LOCKED_GRANT_ROWS(趋势合计要等于概览的名义发放)', () => {
  const src = read('src/lib/tenantReports.ts');
  const q = sqlAfter(src, /const daily = await prisma\.\$queryRaw<Array<\{ day: string; granted: bigint \}>>`/, 'ROI 发放趋势');
  assert.match(q, /FROM "BonusGrant" g/, 'ROI 发放趋势没给 BonusGrant 起别名 g —— 行判定按 g 写,接不上');
  assert.match(q, /AND \$\{LOCKED_GRANT_ROWS\}/, 'ROI 发放趋势没带行判定 —— 现金返现以名义发放的身份画在趋势上');
});
