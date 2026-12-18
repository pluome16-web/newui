import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { houseRows, houseAsOf, type HouseAccountLike } from '../src/lib/dashboardHouse';

/**
 * 概览页「平台盈亏」表的取数口径(T99-1,2026-09-09)。
 *
 * 缺陷原形态:平台身份的 `tenantFilter` 是 `{}` → 每个租户各一行 HOUSE 账户,
 * 而表按 `rowKey="currency"` 渲染 → 三个租户三行全写着「USD」,运营分不出哪家,
 * React 还警告「行可能被重复或漏渲染」。PO 拍板按币种合计。
 */

const ROOT = new URL('..', import.meta.url).pathname;
const acc = (currency: string, balance: bigint, updatedAt = new Date('2026-09-09T10:00:00Z')): HouseAccountLike =>
  ({ currency, balance, updatedAt });

test('① 同币种多租户合并成一行 —— 这就是 T99-1 的现场', () => {
  // betting_test 当时的真实三行:e2e-fixture 54700 · e2e-pr-other 0 · test1 -5000
  const rows = houseRows([acc('USD', 54_700n), acc('USD', 0n), acc('USD', -5_000n)]);
  assert.equal(rows.length, 1, '三个租户的 HOUSE/USD 必须合成一行,否则 rowKey="currency" 会撞键');
  assert.equal(rows[0].currency, 'USD');
  assert.equal(rows[0].balance, '497.00', '54700 + 0 + (-5000) = 49700 分 = $497.00');
  assert.equal(rows[0].positive, true);
});

test('② 合计在 BigInt 上做 —— 大额不掉精度', () => {
  // 两笔都超出 Number.MAX_SAFE_INTEGER 的一半,先转 number 再加必然错。
  const half = 9_007_199_254_740_991n; // Number.MAX_SAFE_INTEGER
  const rows = houseRows([acc('USD', half), acc('USD', 1n)]);
  const expected = `${(half + 1n) / 100n}.${String((half + 1n) % 100n).padStart(2, '0')}`;
  assert.equal(rows[0].balance.replace(/,/g, ''), expected,
    '合计必须是 BigInt 加法;先转字符串/number 再加会在这里掉精度');
});

test('③ 不同币种绝不相加', () => {
  const rows = houseRows([acc('USD', 100n), acc('USDT', 200n), acc('USD', 50n)]);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.currency), ['USD', 'USDT'], '按币种名排序,行序不随数据库返回顺序漂');
  assert.equal(rows.find((r) => r.currency === 'USD')!.balance, '1.50');
});

test('④ 合计为负时 positive=false(要染红)', () => {
  const rows = houseRows([acc('USD', 1_000n), acc('USD', -3_000n)]);
  assert.equal(rows[0].positive, false);
  assert.equal(rows.length, 1);
});

test('⑤ 没有账户时是空表,不是一行 0', () => {
  assert.deepEqual(houseRows([]), []);
  assert.equal(houseAsOf([]), null);
});

test('⑥ 「截至」取最旧的一行,不是最新的', () => {
  const old = new Date('2026-09-09T10:00:00Z');
  const fresh = new Date('2026-09-09T10:09:00Z');
  assert.equal(houseAsOf([acc('USD', 1n, fresh), acc('USD', 2n, old)]), old.toISOString(),
    '合计只和它最不新鲜的那个加数一样新 —— 取最新会把「其中一家 9 分钟没刷」说成「1 分钟前的数」');
  // 顺序无关(reduce 的初值别写成 accounts[0] 就完事)
  assert.equal(houseAsOf([acc('USD', 2n, old), acc('USD', 1n, fresh)]), old.toISOString());
});

/**
 * ⑦ **接线**:纯函数写对、页面没接上,故障形态一模一样(纪律 ②⁗)。
 * 两个页面都必须用这一份,且**不许再自己 map 一遍**。
 */
test('⑦ 两个概览页都接了这一份,且没有各自再 map 一遍', () => {
  for (const f of ['src/app/platform/page.tsx', 'src/app/admin/page.tsx']) {
    const src = readFileSync(join(ROOT, f), 'utf8');
    assert.match(src, /houseRows\(houseAccounts\)/, `${f} 必须调 houseRows,不许自己拼行`);
    assert.match(src, /houseAsOf\(houseAccounts\)/, `${f} 必须调 houseAsOf`);
    assert.doesNotMatch(src, /balance:\s*fromMinorUnits/,
      `${f} 又自己 map 了一遍 —— 两处各写一遍必然漂,T99-1 就是这么来的`);
  }
});

/**
 * ⑧ 纯层不许被 `server-only` 污染(纪律 ②ᶜ:那等于零单测且不报错)。
 *
 * ⚠️ **只看代码行**:这个文件的注释里就写着「无 `server-only`」这句话,
 * 整文件扫的话断言恒红(纪律 ②ʸ:扫描器分不出「主张」和「对主张的引用」——
 * 本条第一版就是这么红的)。
 */
test('⑧ dashboardHouse 是纯层,不引 server-only / prisma', () => {
  const code = readFileSync(join(ROOT, 'src/lib/dashboardHouse.ts'), 'utf8')
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
  assert.ok(code.length > 10, '前置断言:代码行没被过滤空,否则下面那条恒真');
  for (const l of code) {
    assert.doesNotMatch(l, /^\s*import .*(server-only|\.\/prisma)/,
      `一引 server-only,本文件的所有断言在 tsx --test 下会整个不执行,而汇总里看不出来:${l}`);
  }
});
