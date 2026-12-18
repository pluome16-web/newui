import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';

// 内部充值地址闸(2026-09-03 审查 G3/G4)的接线守卫。行为断言在
// `e2e-sweep-verify.ts`(闸本体是 IO 查询);这里钉**三个入口都接了线**——
// 一条断言盖三处的话,删掉其中一处照样绿(纪律 ②⁷),所以逐处各钉。
// 它堵的资损环:提现→打回充值地址→扫链再入账→触发充值奖励,循环薅取。

const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

test('提现提交入口拦内部充值地址', () => {
  const route = strip(readFileSync('src/app/api/wallet/withdraw/route.ts', 'utf8'));
  assert.match(route, /internalDepositAddressReason\(tenant\.id, fam, toAddress\)/,
    '提现提交不再查内部地址 —— 资损环的主入口开了');
});

test('地址簿绑定入口拦内部充值地址', () => {
  const lib = strip(readFileSync('src/lib/withdrawalAddresses.ts', 'utf8'));
  const addFn = regionFrom(lib, 'export async function addAddress', 'export async function removeAddress', '内部地址闸·绑定入口');
  assert.match(addFn, /internalDepositAddressReason/,
    '绑定入口不拦了 —— 白名单模式下玩家会先绑成功、提交时才莫名被拒(或两道全漏)');
});

test('国库登记入口拦充值地址与 0 号派生地址(G4)', () => {
  const custody = strip(readFileSync('src/lib/custody.ts', 'utf8'));
  const fn = regionFrom(custody, 'export async function setTreasuryAddresses', 'export async function noteObservedTreasury', '内部地址闸·国库登记入口');
  assert.match(fn, /depositAddress\.findFirst/, '国库登记不查充值地址了 —— 归集会变成给玩家充值');
  assert.match(fn, /address0/, '国库登记不查 0 号派生地址了(它分配前不在充值地址表里)');
});
