import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// 玩家画像「奖金完成率 / 拿奖后复充」不把周期结算现金的占位行当锁定奖金的**接线守卫**(X3,2026-12-20)。
//
// 周期结算类活动的现金档每发一笔现金,另写一行占位 `BonusGrant`(sourceType='cashback'、COMPLETED,
// #231 的幂等锚)。画像 `bonusMetrics` 原来把它算成「一笔打完码的锁定奖金」:完成率被抬高、
// 小样本玩家被推过「终态 ≥3 笔」门槛、复充分母多一笔。修法:两条查询带共享行判定
// `LOCKED_GRANT_ROWS`(`src/lib/promoGrantSql.ts`,与 X2 报表同一份)。
// 行为由真库 E2E `scripts/e2e-profile-cashback-placeholder.ts` 验;这里只钉「每一处都接上了、口径只有一份」——
// **改了的每一处各一条断言**(纪律 ②⁷)。

const ROOT = join(__dirname, '..');
const SRC = readFileSync(join(ROOT, 'src/lib/profileMetrics.ts'), 'utf8');

/** 一段 `$queryRaw` 模板:从锚点到下一个反引号(这几段 SQL 里都没有反引号)。 */
function sqlAfter(anchor: RegExp, label: string): string {
  const m = anchor.exec(SRC);
  assert.ok(m, `前置断言:找不到「${label}」那段查询(锚点失效了,不是缺陷本身)`);
  const from = m.index + m[0].length;
  const end = SRC.indexOf('`', from);
  assert.ok(end > from, `前置断言:「${label}」那段查询没有结尾反引号`);
  return SRC.slice(m.index, end);
}

test('画像从共享文件引用行判定 LOCKED_GRANT_ROWS(口径只许一份)', () => {
  assert.match(SRC, /^import \{ LOCKED_GRANT_ROWS \} from '\.\/promoGrantSql';$/m,
    'profileMetrics 没从 promoGrantSql 引用 LOCKED_GRANT_ROWS —— 画像与报表各写一份判别就会对不上');
  // 只扫代码行(去掉 // 注释行):注释里解释占位行是什么时会写到 sourceType='cashback'。
  const code = SRC.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(code, /"sourceType"/,
    'profileMetrics 里出现了自写的 cashback 判别 —— 占位行的判定只许用共享的 LOCKED_GRANT_ROWS');
});

test('完成率查询:BonusGrant 别名为 g 且带 LOCKED_GRANT_ROWS', () => {
  const q = sqlAfter(/terminal: number; completed: number \}>>`/, '完成率');
  assert.match(q, /FROM "BonusGrant" g WHERE g\."tenantId" = \$\{tenantId\}/,
    '完成率查询没给 BonusGrant 起别名 g / 没带租户条件 —— LOCKED_GRANT_ROWS 要求别名 g');
  assert.match(q, /AND \$\{LOCKED_GRANT_ROWS\}/,
    '完成率查询没带行判定 —— 占位行被算成锁定奖金:完成率被抬高、小样本玩家被推过门槛');
});

test('复充查询:带 LOCKED_GRANT_ROWS', () => {
  const q = sqlAfter(/denom: number; hit: number \}>>`/, '复充');
  assert.match(q, /FROM "BonusGrant" g\s+WHERE g\."tenantId" = \$\{tenantId\}/, '复充查询的 BonusGrant 别名 / 租户条件变了');
  assert.match(q, /AND \$\{LOCKED_GRANT_ROWS\}/,
    '复充查询没带行判定 —— 占位行被算成锁定奖金,进了复充分母');
});

test('营销依赖度不带 LOCKED_GRANT_ROWS(读账本到账,现金真到手,本单范围外)', () => {
  const q = sqlAfter(/uid: string; total: bigint \}>>`/, '营销依赖度');
  assert.doesNotMatch(q, /LOCKED_GRANT_ROWS/, '营销依赖度读的是账本到账,不该带锁定奖金的行判定');
  assert.match(q, /COST_REASONS/, '营销依赖度的口径应仍是 COST_REASONS');
});
