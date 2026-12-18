import test from 'node:test';
import assert from 'node:assert/strict';
import { formatUsd, formatUsdCents } from '../src/lib/money';

// 玩家端美元展示口径(2026-08-30 用户拍板「都带 $ 和千分位」)。
//
// 这是**行为断言**,不是源码扫描 —— 口径类的东西 grep 只能证明某个符号出现过,
// 永远证明不了它此刻算出来的是什么(纪律 ②ˣ)。

test('formatUsd:小数串 → $ + 千分位 + 两位小数', () => {
  assert.equal(formatUsd('8205.30'), '$8,205.30');
  assert.equal(formatUsd('0.00'), '$0.00');
  assert.equal(formatUsd('20'), '$20.00', '整数要补两位小数');
  assert.equal(formatUsd('1234.5'), '$1,234.50', '一位小数要补齐');
  assert.equal(formatUsd('999.99'), '$999.99', '不到四位不该有逗号');
  assert.equal(formatUsd('1000'), '$1,000.00');
  assert.equal(formatUsd('1234567.89'), '$1,234,567.89', '多组千分位');
  assert.equal(formatUsd(20), '$20.00', 'number 也收');
});

test('formatUsd:负数的符号在 $ 外面', () => {
  // `$-12.00` 是错的写法,会被读成两个符号。
  assert.equal(formatUsd('-1234.5'), '-$1,234.50');
});

test('formatUsd:空值给 $0.00,认不出形状的原样退回', () => {
  assert.equal(formatUsd(null), '$0.00');
  assert.equal(formatUsd(undefined), '$0.00');
  assert.equal(formatUsd(''), '$0.00');
  // 占位符不许被套上 $ —— 调用方该在外面分支,而不是让这里替它决定。
  assert.equal(formatUsd('—'), '—');
  assert.equal(formatUsd('…'), '…');
});

test('formatUsd 不走浮点:大额与经典二进制误差都要精确', () => {
  // toLocaleString 要先转 number,而 number 在 2^53 之上就开始丢位。
  assert.equal(formatUsd('9007199254740993.01'), '$9,007,199,254,740,993.01');
  // 0.1 + 0.2 那一类:这里是纯字符串搬运,不可能出现 .30000000000000004
  assert.equal(formatUsd('0.30'), '$0.30');
});

test('formatUsdCents:输入是分', () => {
  assert.equal(formatUsdCents(820530n), '$8,205.30');
  assert.equal(formatUsdCents('820530'), '$8,205.30');
  assert.equal(formatUsdCents(0n), '$0.00');
  assert.equal(formatUsdCents(null), '$0.00');
  assert.equal(formatUsdCents(-500n), '-$5.00');
});

test('两个入口喂反的后果 —— 正是它们必须分开的理由', () => {
  // 把分喂进 formatUsd,金额会多两个零。它不报错、不抛异常,只是**静默多一百倍**,
  // 所以这两个函数不能合并成一个「自动猜」的。
  assert.equal(formatUsd('820530'), '$820,530.00');
  assert.equal(formatUsdCents(820530n), '$8,205.30');
});
