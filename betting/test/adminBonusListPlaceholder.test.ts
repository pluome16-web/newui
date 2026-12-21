// X4 · 后台奖金逐笔记录(下钻抽屉 + 独立「奖金发放记录」页)不再列出周期结算现金的占位行。
// 任务卡 `docs/campaigns/2026-12-19-new-ui-v2/task-X4-后台奖金逐笔记录排除现金返现占位行.md`(PO D-693 Q5 A · D-696 Q8 A)。
//
// 行为由真库 HTTP E2E `scripts/e2e-admin-bonus-list-placeholder.ts` 钉(含两种写法的真值表);
// 这里钉**落点**:片段定义在共享文件里且三支都在 · 路由真的并上了它 · 列表与总数共用一个 where · E2E 接进了聚合器。
// 逐条各钉各的(纪律 ②⁷),拆哪一处只红哪一条。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const SQL = 'src/lib/promoGrantSql.ts';
const ROUTE = 'src/app/api/admin/bonus-grants/route.ts';

function whereFragment(): string {
  const m = /export const LOCKED_GRANT_WHERE = \{([\s\S]*?)\} satisfies Prisma\.BonusGrantWhereInput;/.exec(read(SQL));
  assert.ok(m, 'promoGrantSql.ts 没有导出 LOCKED_GRANT_WHERE —— 列表要么自己再写一份判别,要么根本没排除');
  return m[1];
}

test('LOCKED_GRANT_WHERE 紧挨 LOCKED_GRANT_ROWS 定义,注释写明是同一条判别的两种写法', () => {
  const src = read(SQL);
  const rows = src.indexOf('export const LOCKED_GRANT_ROWS');
  const where = src.indexOf('export const LOCKED_GRANT_WHERE');
  assert.ok(rows > 0 && where > rows, 'LOCKED_GRANT_WHERE 不在 LOCKED_GRANT_ROWS 之后');
  const between = src.slice(rows, where);
  assert.match(between, /同一条判别的第二种写法/, '注释没写明两者是同一条判别');
  assert.match(between, /口径源是上面的 `LOCKED_GRANT_ROWS`/, '注释没写明哪一份是口径源(合入清单第 6 条)');
  assert.match(between, /e2e-admin-bonus-list-placeholder\.ts/, '注释没指向钉住两者一致的真值表');
});

test('LOCKED_GRANT_WHERE · 「sourceType 为空」一支在(少了它,sourceType 为空的真锁定奖金被排掉)', () => {
  assert.match(whereFragment(), /\{ sourceType: null \}/);
});

test('LOCKED_GRANT_WHERE · 「sourceType 不是 cashback」一支在', () => {
  assert.match(whereFragment(), /\{ sourceType: \{ not: 'cashback' \} \}/);
});

test('LOCKED_GRANT_WHERE · 「ruleId 为空」一支在(少了它,旧 Campaign 时代的 cashback 行被排掉 —— 不补存量)', () => {
  assert.match(whereFragment(), /\{ ruleId: null \}/);
});

test('LOCKED_GRANT_WHERE 三支是 OR(写成 AND 等于只留 sourceType 为空又不是 cashback 的空集)', () => {
  assert.match(whereFragment(), /^\s*OR: \[/);
});

test('逐笔列表接口从共享文件引用判别,不自己再写一份', () => {
  const src = read(ROUTE);
  assert.match(src, /^import \{ LOCKED_GRANT_WHERE \} from '@\/lib\/promoGrantSql';$/m, '路由没从 promoGrantSql 引用 LOCKED_GRANT_WHERE');
  const code = src.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(code, /'cashback'/, '路由代码里出现了字面量 cashback —— 判别又写了第二份');
});

test('逐笔列表的 where 并上了判别(用 AND,不和搜索的 OR 撞键)', () => {
  assert.match(read(ROUTE), /const where = \{[^\n]*\.\.\.qWhere, AND: \[LOCKED_GRANT_WHERE\] \};/,
    'where 没并上 LOCKED_GRANT_WHERE,或者搜索条件没进同一个 where');
});

test('列表与总数共用同一个 where(页脚条数与列表一致)', () => {
  const src = read(ROUTE);
  assert.match(src, /prisma\.bonusGrant\.findMany\(\{ where, /, '列表没用共享 where');
  assert.match(src, /prisma\.bonusGrant\.count\(\{ where \}\)/, '总数没用共享 where');
  assert.equal((src.match(/const where = /g) ?? []).length, 1, 'where 被写了不止一份');
});

test('真库 E2E 接进了回归聚合器的 HTTP 段', () => {
  assert.match(read('scripts/test-rewards.mjs'), /'scripts\/e2e-admin-bonus-list-placeholder\.ts'\]/, 'E2E 没接进 test-rewards.mjs');
});
