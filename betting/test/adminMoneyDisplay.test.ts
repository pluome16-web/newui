import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { repoFiles } from './scanFiles';
import { groupAmount, formatUsd } from '../src/lib/money';

// 后台金额显示的守卫(2026-09-01 资金板块盘点批 B)。
//
// 用户实拍两处:对账页 `$1234.56`、用户列表 `USD 1008345.30` —— 都没有千分位,
// 而同一页别的数字有。普查查出**后台有 8 处私有的金额格式化函数**,
// 其中五处是 `Number(cents) / 100` —— **浮点参与金额换算**,
// 而资金规范第一条明令禁止;大额还会掉精度。
//
// 上一轮「统一美元金额写法」只做了玩家端(~23 个文件),后台整片没动。

test('不带符号的分组:给「币种代码已经在前面」的场合用', () => {
  assert.equal(groupAmount('1499.78'), '1,499.78');
  assert.equal(groupAmount('1008345.3'), '1,008,345.30');
  assert.equal(groupAmount('-12345.6'), '-12,345.60');
  assert.equal(groupAmount('0'), '0.00');
  assert.equal(groupAmount(''), '0.00');
  // 认不出形状返回 null —— **不编一个数字出来**,由调用方决定显示什么。
  assert.equal(groupAmount('—'), null);
  assert.equal(groupAmount('abc'), null);
});

test('带符号的那个:负号在 $ 外面', () => {
  // 重构成两层时这里写反过一次(`$-5.00`),被这条断言当场抓住。
  assert.equal(formatUsd('-5'), '-$5.00');
  assert.equal(formatUsd('1234.5'), '$1,234.50');
  assert.equal(formatUsd('—'), '—', '认不出形状要原样退回');
});

test('两者只差一个符号 —— 分组逻辑不许各写一份', () => {
  for (const v of ['0', '1', '999.99', '1000', '1234567.89', '-1000.5']) {
    const g = groupAmount(v)!;
    const f = formatUsd(v);
    assert.equal(f, g.startsWith('-') ? `-$${g.slice(1)}` : `$${g}`,
      `${v}:两个函数的分组结果对不上 —— 说明有人又抄了一份`);
  }
});

// ── 全仓扫描:后台不许再出现「浮点 + 手写 $」的金额显示 ────────────────────
test('后台显示金额不许用浮点除法拼字符串', () => {
  const files = repoFiles(/^src\/app\/(admin|platform)\/.*\.tsx$/);
  assert.ok(files.length > 30, `只扫到 ${files.length} 个文件 —— 扫描面塌了,先确认再说通过`);
  const bad: string[] = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const [i, line] of src.split('\n').entries()) {
      if (/^\s*(\/\/|\*)/.test(line)) continue;           // 注释里提到它是允许的(勘误/说明)
      // 形态:`$${(Number(x) / 100)...}` —— 手写美元符号 + 浮点换算
      if (/\$\$\{\(Number\(/.test(line)) bad.push(`${f}:${i + 1}`);
    }
  }
  assert.deepEqual(bad, [], '这些地方在用浮点除法拼金额字符串,改用 fmtUsd(收分)或 formatUsd(收小数串):\n' + bad.join('\n'));
});

test('后台不许把接口给的小数串直接当美元贴出去(会丢千分位)', () => {
  const files = repoFiles(/^src\/app\/(admin|platform)\/.*\.tsx$/);
  // 前置断言(T08 · S-03):下面是「零命中」断言,扫描面塌成 0 时它恒绿。上一条测试的前置断言
  // 守的是它自己那一次遍历,管不到这一行。两个已知实例各占正则的一侧(admin / platform)。
  assert.ok(files.length > 30, `前置断言:后台页面扫描面为空或塌了,只扫到 ${files.length} 个`);
  for (const known of ['src/app/admin/withdrawals/WithdrawalsManager.tsx', 'src/app/platform/tenants/TenantManager.tsx']) {
    assert.ok(files.includes(known), `前置断言:扫描面里没有 ${known} —— 扫描面塌了一侧`);
  }
  const bad: string[] = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const [i, line] of src.split('\n').entries()) {
      if (/^\s*(\/\/|\*)/.test(line)) continue;
      // 形态:JSX 里 `>${xxxUsd}` 或 `>${x.usd}` —— 美元符号是手写的,数字是裸的小数串
      if (/>\$\{[a-zA-Z_][\w.?[\]]*(?:[Uu]sd|usd)\}/.test(line)) bad.push(`${f}:${i + 1}`);
    }
  }
  assert.deepEqual(bad, [], '这些地方把小数串直接当美元贴出去,少了千分位:\n' + bad.join('\n'));
});
