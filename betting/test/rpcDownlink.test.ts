import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';

// RPC 下发打通的守卫(2026-09-02 用户拍板「下发打通」)。
//
// 缘起:用户在租户后台「资金托管」配了以太坊 RPC,本地测打款时签名器仍报
// 「ETHEREUM 无 RPC,释放」—— 因为签名器只读它自己机器上的 RPC_URL_*,
// 后台那份只有平台侧扫链在用。两处配置长得一模一样、互不相通。
// 修法:平台把「租户后台配的 RPC → 平台 env 兜底」随待打款单/归集清单下发,
// 签名器**本机 env 优先、下发值兜底**。
//
// 四个落点各钉各的(纪律 ②⁷:合并成「至少有一处」的话,删掉其中一处照样绿)。
// 这些守卫是 grep 形态 —— 它们钉的是「接线还在」,不是「口径对不对」(纪律 ②ˣ);
// 口径(本机优先)由断言的表达式顺序钉住:`RPC[...] || p.rpcUrl`,反过来就是下发优先。

const withdrawals = readFileSync('src/lib/withdrawals.ts', 'utf8');
const sweepRoute = readFileSync('src/app/api/internal/sweep/route.ts', 'utf8');
const payoutSigner = readFileSync('scripts/payout-signer.mjs', 'utf8');
const sweepSigner = readFileSync('scripts/sweep-signer.mjs', 'utf8');

test('打款下发:claimQueuedPayouts 的返回体里有 rpcUrl,来源是租户后台配的 RPC', () => {
  const push = regionFrom(withdrawals, 'won.push({', '});', 'rpcDownlink:claimQueuedPayouts 的 won.push');
  assert.match(push, /rpcUrl:/, '待打款单不再携带 rpcUrl —— 签名器只剩本机 env 一条路,后台配的 RPC 对打款失效');
  assert.match(push, /tenantRpcUrl\(/, 'rpcUrl 没有读租户后台配置(tenantRpcUrl)—— 下发的只是平台兜底,租户自带 RPC 又对打款失效了');
});

test('归集下发:sweep 接口的 targets 里有 rpcUrl,来源是租户后台配的 RPC', () => {
  const push = regionFrom(sweepRoute, 'targets.push({', '});', 'rpcDownlink:sweep route 的 targets.push');
  assert.match(push, /rpcUrl:/, '归集清单不再携带 rpcUrl');
  assert.match(push, /tenantRpcUrl\(tenant/, '归集清单的 rpcUrl 没有读租户后台配置');
});

test('打款签名器:本机 RPC_URL_* 优先,下发值兜底,并真的喂给了 provider', () => {
  // 口径钉在表达式顺序上:本机在 || 左边。写反(p.rpcUrl || RPC[...])= 下发覆盖本机,违背拍板。
  assert.match(payoutSigner, /RPC\[p\.network\] \|\| p\.rpcUrl/, '签名器 EVM 路径没有「本机优先、下发兜底」的合成');
  const broadcast = regionFrom(payoutSigner, 'const wallet = new ethers.Wallet(PK,', ');', 'rpcDownlink:payout-signer 的广播 provider');
  assert.match(broadcast, /evmRpc/, '合成出的 evmRpc 没有喂给 JsonRpcProvider —— 判定用了合成值、广播还在用旧的本机值');
  // Tron 同口径:env 优先 → 下发 → 公共默认。
  assert.match(payoutSigner, /TRON_ENV\[p\.network\] \|\| p\.rpcUrl \|\| TRON_DEFAULT\[p\.network\]/, 'Tron base 的三级回落顺序变了');
});

test('归集签名器:本机 RPC_URL_* 优先,下发值兜底,判定与 provider 用同一口径', () => {
  assert.match(sweepSigner, /RPC\[t\.network\] \|\| t\.rpcUrl/, '归集签名器没有「本机优先、下发兜底」的合成');
  const provider = regionFrom(sweepSigner, 'async function sweepEvm(t) {', 'const wallet', 'rpcDownlink:sweep-signer 的 provider');
  assert.match(provider, /RPC\[t\.network\] \|\| t\.rpcUrl/, 'sweepEvm 的 provider 没用下发兜底 —— 「无 RPC 跳过」的判定放行了,广播却拿 undefined 建 provider');
});

test('后台 RPC 字段的说明必须提到签名器会用它(文案漂回去 = 双配置困惑重现)', () => {
  const form = readFileSync('src/app/admin/config/CustodyForm.tsx', 'utf8');
  const hint = regionFrom(form, 'RPC 节点(每租户自带,可选)', '</Paragraph>', 'rpcDownlink:CustodyForm 的 RPC 说明');
  assert.match(hint, /签名器/, '字段说明没提签名器 —— 运营会以为这里只管充值扫链(2026-09-02 用户实撞的困惑)');
  assert.match(hint, /优先/, '字段说明没写清本机配置优先 —— 签名器机器上配了别的 RPC 时,运营会以为后台这份在生效');
});
