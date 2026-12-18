import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { exceptionsDeepLinkHref, exceptionsDeepLinkFilters, EXCEPTIONS_PAGE_PATH } from '../src/lib/reconExceptionDeepLinkSpec';

// 差错台深链 `?dimension=&kind=&window=`(T11b,战役「对账优化」,D-550 第 5 条)。
// 拼的一半(法币渠道对账页「去差错台」)与读的一半(差错台 page.tsx)同一份;HTTP 那一端(页面把初始筛选交给差错台、
// 按它取列表条数 = 读库)在 `scripts/e2e-fiat-recon-tabs.ts` ⑤。

const parse = (href: string) => exceptionsDeepLinkFilters(Object.fromEntries(new URL(href, 'http://x').searchParams));

test('拼出来的地址按读的一半读回原样(三格 / 两格 / 一格)', () => {
  assert.deepEqual(parse(exceptionsDeepLinkHref({ dimension: 'D05', kind: 'amount_diff', window: '2026-08-01' })), { dimension: 'D05', kind: 'amount_diff', windowDay: '2026-08-01' });
  assert.deepEqual(parse(exceptionsDeepLinkHref({ dimension: 'D06', kind: 'balance_down' })), { dimension: 'D06', kind: 'balance_down' });
  assert.deepEqual(parse(exceptionsDeepLinkHref({ window: '2026-08-01' })), { windowDay: '2026-08-01' });
});

test('什么都不带 = 差错台原地址,读回 null(按原来的默认视图打开)', () => {
  assert.equal(exceptionsDeepLinkHref({}), EXCEPTIONS_PAGE_PATH);
  assert.equal(exceptionsDeepLinkFilters({}), null);
});

test('认不出的逐个丢掉,不报错、不猜:维度只收 D+两位数字,细类只收登记表里有的,窗口只收 YYYY-MM-DD', () => {
  assert.equal(exceptionsDeepLinkFilters({ dimension: 'D05:sgpay', kind: 'no_such_kind', window: '2026-8-1' }), null);
  assert.deepEqual(exceptionsDeepLinkFilters({ dimension: 'D05', kind: 'no_such_kind' }), { dimension: 'D05' });
  assert.deepEqual(exceptionsDeepLinkFilters({ kind: 'fee_diff', window: 'yesterday' }), { kind: 'fee_diff' });
  assert.deepEqual(exceptionsDeepLinkFilters({ kind: 'constructor' }), null, '原型链上的键不算登记过的细类');
});

test('同名参数给了多个时取第一个', () => {
  assert.deepEqual(exceptionsDeepLinkFilters({ dimension: ['D21', 'D05'] }), { dimension: 'D21' });
});

test('差错台接线:page.tsx 用这份解析函数算初始筛选交给客户端;客户端带了就开「全部」视图、三格进表单初始值', () => {
  const page = readFileSync('src/app/admin/reconciliation/exceptions/page.tsx', 'utf8');
  assert.match(page, /const initialFilters = exceptionsDeepLinkFilters\(searchParams\);/);
  assert.match(page, /initialFilters=\{initialFilters\}/);
  const client = readFileSync('src/app/admin/reconciliation/exceptions/ExceptionsClient.tsx', 'utf8');
  assert.match(client, /useState<View>\(initialFilters \? 'all' : 'unclaimed'\)/);
  assert.match(client, /useState<Filters>\(initialFilters \?\? \{\}\)/);
  for (const [name, key] of [['dimension', 'dimension'], ['kind', 'kind'], ['windowDay', 'windowDay']]) {
    assert.match(client, new RegExp(`<Form\\.Item name="${name}"[^>]*initialValue=\\{initialFilters\\?\\.${key}\\}`), `表单项 ${name} 没带初始值`);
  }
  assert.match(client, /windowDay: queryPick\(values\.windowDay\)/, '改筛选后「窗口日」那一格要能被重新读到');
});

test('列表接口收 windowDay 并按它筛(读侧一行 where)', () => {
  assert.match(readFileSync('src/app/api/admin/reconciliation/exceptions/route.ts', 'utf8'), /windowDay: z\.string\(\)\.regex\(/);
  assert.match(readFileSync('src/lib/reconExceptionList.ts', 'utf8'), /if \(f\.windowDay\) clauses\.push\(\{ windowDay: f\.windowDay \}\);/);
});

// ── `?id=` 直达单张(T15 第③段:余额调节页逐张链到这里)────────────────────────────

test('?id= 拼出来按读的一半读回原样;与其它三格可并存', () => {
  assert.deepEqual(parse(exceptionsDeepLinkHref({ id: 'cmabc123def456ghi789' })), { id: 'cmabc123def456ghi789' });
  assert.deepEqual(parse(exceptionsDeepLinkHref({ dimension: 'D22', id: 'cmabc123def456ghi789' })), { dimension: 'D22', id: 'cmabc123def456ghi789' });
});

test('?id= 只收字母数字 8–64 位,认不出丢掉(不报错)', () => {
  assert.equal(exceptionsDeepLinkFilters({ id: "x' OR 1=1" }), null);
  assert.equal(exceptionsDeepLinkFilters({ id: 'short' }), null);
  assert.equal(exceptionsDeepLinkFilters({ id: 'a'.repeat(65) }), null);
  assert.deepEqual(exceptionsDeepLinkFilters({ id: ['cmabc123def456ghi789', 'zzz'] }), { id: 'cmabc123def456ghi789' });
});

test('?id= 接线:页面按它服务端直出首屏(同一个 listExceptions,视图「全部」)、抽屉按那一张打开;列表接口与读侧收 id', () => {
  const page = readFileSync('src/app/admin/reconciliation/exceptions/page.tsx', 'utf8');
  assert.match(page, /if \(initialFilters\?\.id\) \{\s*const r = await listExceptions\(operator\.tenantId!, operator\.id, \{ view: 'all', \.\.\.initialFilters/);
  assert.match(page, /initialList=\{initialList\}/);
  const client = readFileSync('src/app/admin/reconciliation/exceptions/ExceptionsClient.tsx', 'utf8');
  assert.match(client, /useState<ReconExceptionRow\[\]>\(initialList\?\.rows \?\? \[\]\)/);
  assert.match(client, /initialFilters\?\.id && initialList\?\.rows\.some\(\(r\) => r\.id === initialFilters\.id\) \? initialFilters\.id : null/);
  assert.match(readFileSync('src/app/api/admin/reconciliation/exceptions/route.ts', 'utf8'), /id: z\.string\(\)\.regex\(EXCEPTION_ID_RE/);
  assert.match(readFileSync('src/lib/reconExceptionList.ts', 'utf8'), /if \(f\.id\) clauses\.push\(\{ id: f\.id \}\);/);
});
