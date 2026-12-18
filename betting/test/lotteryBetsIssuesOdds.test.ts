// 2026-09-17 PO 提的两处六合彩修复:
//   ① 玩家「我的投注」期数下拉 = 该玩家投过的**全部期数**,不从当前已加载的那一页派生;
//   ② 后台六合彩注单页展示「赔率」列(下单时的快照),与玩家端同一个格式化函数。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatOddsMilli } from '../src/lib/lotteryRules';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const code = (p: string) => read(p).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

test('赔率格式化:毫值 → 倍数,去掉末尾 0', () => {
  assert.equal(formatOddsMilli(1980), '1.98');
  assert.equal(formatOddsMilli(48000), '48');
  assert.equal(formatOddsMilli(2125), '2.125');
  assert.equal(formatOddsMilli(1900), '1.9');
});

test('① 期数选项接口:按玩家全部注单取期数,双作用域,不截断', () => {
  const route = code('src/app/api/lottery/bets/issues/route.ts');
  assert.match(route, /prisma\.lotteryBet\.groupBy\(\{[\s\S]*?where: \{ tenantId: user\.tenantId, userId: user\.id \}/,
    '期数选项没有按「这个玩家的全部注单」取');
  assert.match(route, /prisma\.lotteryDraw\.findMany\(\{\s*where: \{ tenantId: user\.tenantId,/, '期次查询没带租户作用域');
  assert.doesNotMatch(route, /\btake:/, '期数选项被截断了 —— 更早投过的期又选不到');
});

test('① 玩家「我的投注」期数下拉读接口,不从已加载的注单派生', () => {
  const comp = code('src/app/lottery/[code]/LotteryPlay.tsx');
  assert.match(comp, /fetch\('\/api\/lottery\/bets\/issues'/, '期数下拉没接「全部期数」接口');
  assert.doesNotMatch(comp, /st\.items\.map\(\(b\) => b\.issue\)/,
    '期数选项又从当前页派生了 —— 选中一期后其它期会从下拉里消失');
  assert.match(comp, /<option value="">全部期数<\/option>\s*\{issues\.map\(/, '下拉里「全部期数」或历史期数缺了一样');
  // 下注后要重取,否则新下注那一期选不到。
  assert.match(comp, /\/api\/lottery\/bets\/issues[\s\S]{0,400}\}, \[refreshKey\]\);/, '下注 / 撤单后没重取期数选项');
});

test('② 后台六合彩注单页有「赔率」列,接口给了赔率快照', () => {
  const client = code('src/app/admin/lottery-bets/LotteryBetsClient.tsx');
  assert.match(client, /\{ title: '赔率', dataIndex: 'oddsMilli', width: COL\.num,[^\n]*formatOddsMilli\(v\)/,
    '注单列表没有赔率列(或没走共用格式化)');
  const api = code('src/app/api/admin/lottery/bets/route.ts');
  assert.match(api, /oddsMilli: b\.oddsMilli/, '后台注单接口没返回赔率快照,列会是空的');
  const player = code('src/app/lottery/[code]/LotteryPlay.tsx');
  assert.match(player, /const oddsX = formatOddsMilli;/, '玩家端赔率格式又自己写了一份');
});
