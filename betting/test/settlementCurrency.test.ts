import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ACCOUNT_CURRENCY, ACCOUNT_MINOR_PER_UNIT, ACCOUNT_DISPLAY_DECIMALS, CURRENCIES, currencyMeta,
} from '../src/lib/money';
import { repoFiles } from './scanFiles';

// 结算币的**显式约束**(2026-09-02)。
//
// 目的**不是**让代码现在就支持多结算币 —— 那是一次 L 级改造。
// 目的是:**放开那天,编译器与守卫把每一处该改的点出来**,而不是靠人 grep `'USD'`。
//
// 改之前:`'USD'` 字面量散在 67 个文件、208 处,其中真正「指结算币」的有 150 处 ——
// 混在表单后缀文案(`suffix: 'USD'`)与 `CURRENCIES` 表里,grep 出来必须逐个判断,
// 而漏掉的表现是「某张报表悄悄按美元算」,不报错。

test('结算币的最小单位是**推导**出来的,不是手写的 100', () => {
  // ⚠️ 这条是「结算币是 USD」这个假设的绊线。
  // 日元 0 位小数 ⇒ 这个值变成 1n,所有「按分四舍五入 / 除以 100 显示」都要重审舍入方向。
  assert.equal(ACCOUNT_MINOR_PER_UNIT, 10n ** BigInt(currencyMeta(ACCOUNT_CURRENCY).decimals));
  assert.equal(ACCOUNT_DISPLAY_DECIMALS, CURRENCIES[ACCOUNT_CURRENCY].display);
  // 今天的事实:USD、2 位。写出来是为了改结算币时这条**当场红**,把人带到这个文件。
  assert.equal(ACCOUNT_CURRENCY, 'USD', '结算币变了 —— 先读 ADR-47 的「放开前必须先决定」清单');
  assert.equal(ACCOUNT_MINOR_PER_UNIT, 100n);
});

test('不许再写死 100n 当「一元多少分」', () => {
  const money = readFileSync('src/lib/rates.ts', 'utf8') + readFileSync('src/lib/fundsMath.ts', 'utf8');
  assert.ok(!/const USD_CENTS = 100n/.test(money), 'rates.ts 又把最小单位写死了');
  assert.match(money, /ACCOUNT_MINOR_PER_UNIT/, '金额换算没走推导值');
});

test('资金路径里不许再出现裸的 `\'USD\'` 字面量', () => {
  // 允许的三种:`CURRENCIES` 表与 `ACCOUNT_CURRENCY` 定义(money.ts)、
  // 表单后缀/标签文案、注释与界面正文。除此之外都该走 `ACCOUNT_CURRENCY`。
  const files = repoFiles(/^src\/.*\.(ts|tsx)$/).filter((f) => f !== 'src/lib/money.ts');
  assert.ok(files.length > 200, `前置断言:只扫到 ${files.length} 个文件,扫描面塌了`);

  const offenders: string[] = [];
  for (const f of files) {
    readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
      if (!line.includes("'USD'")) return;
      const t = line.trim();
      if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return;   // 注释
      if (/suffix: 'USD'|label[^\n]*'USD'|name: '美元'|'\$', 'USD'/.test(line)) return; // 文案
      // 同一行里已经出现 ACCOUNT_CURRENCY 的:那个 'USD' 是在**解释这个常量**
      //(界面正文写着「账本一律 \」),不是硬编码。
      if (line.includes('ACCOUNT_CURRENCY')) return;
      offenders.push(`${f}:${i + 1}  ${t.slice(0, 70)}`);
    });
  }
  assert.deepEqual(offenders, [],
    '这些地方还在写死 `\'USD\'` —— 指结算币的话应当用 `ACCOUNT_CURRENCY`,'
    + '否则放开结算币那天它们会被漏掉,而漏掉的表现是「悄悄按美元算」:\n' + offenders.join('\n'));
});
