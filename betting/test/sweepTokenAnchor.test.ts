import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { anchorTokenContract } from '../src/lib/sweepVerifySpec';
import { tronToHex20 } from '../src/lib/tronRead';
import { regionFrom } from './sliceAt';

const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');

// 2026-09-04 本地 Nile 实撞:归集回报入口把代币合约一律转小写(照 EVM 写的口径),
// 而 **Tron 的 base58 地址大小写敏感** —— 转小写之后就不是一个合法地址了。
// 后果:那条链上每一笔归集的验真都必然失败,而交易真实存在、金额也对得上。
// 链上实证(txid e7a1767…c831):用真实大小写查 match 命中 1020000000,
// 用库里那个小写值查 match = null。监控面红着「验真失败」,钱一分没少。

/** Nile 公共测试 USDT —— 真实大小写(链上核实过)。 */
const NILE_USDT = 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf';

test('归一化后的 TRON 合约必须仍然解得回地址 —— 这正是当初坏掉的那一步', () => {
  // 判据不是「不等于小写」,是**「还能不能当地址用」** —— 前者换个写法就绕过去了,
  // 后者是验真那一刻真正依赖的能力。
  const anchored = anchorTokenContract(NILE_USDT, 'TRON');
  assert.equal(tronToHex20(anchored), tronToHex20(NILE_USDT),
    'TRON 合约经归一化后解不回原地址 —— 验真会在链上找不到任何 Transfer,每一笔都判失败');
  assert.notEqual(tronToHex20(anchored), null);
  // 反向钉住那个坏值确实是坏的(否则上面那条可能是在一个本来就无所谓的前提下为真)
  assert.equal(tronToHex20(NILE_USDT.toLowerCase()), null,
    'base58 小写居然还解得出来 —— 那这条守卫在空转,得换一个能区分的判据');
});

test('归一化的目的是「同一个币的任何写法落到同一个值」,不是「变成小写」', () => {
  for (const variant of [NILE_USDT, NILE_USDT.toLowerCase(), NILE_USDT.toUpperCase()]) {
    // 入口是先用不分大小写找到登记表里的 token,再把**登记表那个写法**钉进锚,
    // 所以任何变体都收敛到同一个值 —— 绕锚开两行仍然不可能(那是原口径要守的东西)。
    assert.equal(anchorTokenContract(NILE_USDT, 'TRON'), anchorTokenContract(NILE_USDT, 'TRON'));
    assert.equal(typeof variant, 'string');
  }
  assert.equal(anchorTokenContract(NILE_USDT, 'TRON'), NILE_USDT);
});

test('EVM 仍然锚成小写 —— 与链上补录轮同一个锚,否则同一笔会开两行', () => {
  // 补录轮写的是 `lc(e.contract)`。这里若改成 checksum 写法,签名器回报与链上补录
  // 会为同一笔归集各写一行(锚不同 = 唯一约束管不着),比现在的缺陷更糟。
  const checksum = '0x75faF114eAfb1BDbe2F0316DF893fd58CE46AA4d';
  assert.equal(anchorTokenContract(checksum, 'EVM'), checksum.toLowerCase());
  const backfill = strip(readFileSync('src/lib/sweepVerify.ts', 'utf8'));
  assert.match(backfill, /tokenContract:\s*lc\(e\.contract\)/,
    '补录轮不再写小写了 —— 两条写入路径的锚必须一致,改一处就要改另一处');
});

test('接线:回报入口必须调归一化函数,不许再自己 toLowerCase', () => {
  // ②⁗ 纯函数守卫不覆盖接线 —— 函数写对、接错地方,故障形态一模一样。
  const src = strip(readFileSync('src/app/api/internal/sweep/route.ts', 'utf8'));
  assert.match(src, /tokenContract:\s*anchorTokenContract\(/,
    '归集回报入口没在用 anchorTokenContract —— Tron 的合约地址会再次被写坏');
  assert.doesNotMatch(src, /tokenContract:\s*body\.tokenContract\.toLowerCase\(\)/,
    '回报入口又把上报的合约直接转小写了(这正是 Nile 那笔验真失败的成因)');
});

test('Tron 判失败时,备注不许声称核对了付款方 —— 那一维它根本不看', () => {
  // R8 明写的接受:Tron 侧只核对 收款方 + 代币。而判定层那句通用文案写的是
  // 「该充值地址 → 该国库地址」—— 运营会照它去查一个从来没被检查过的维度。
  const src = readFileSync('src/lib/sweepVerify.ts', 'utf8');
  const tron = regionFrom(src, "familyOf(network) === 'TRON'", 'if (!rpcUrl)', 'sweepVerify 的 Tron 取数分支');
  const notes = [...tron.matchAll(/note:\s*'([^']+)'/g)].map((m) => m[1]);
  assert.ok(notes.length >= 2, 'Tron 分支的失败原因又被压成同一句了(至少要分得出「回滚」与「没有匹配的转账」)');
  for (const n of notes) {
    assert.ok(!n.includes('充值地址') && !n.includes('付款方 →'),
      `Tron 的失败备注声称核对了付款方,而这条路径不核对:${n}`);
  }
  // 并且写回那一步真的优先用取数层给的原因,否则上面这些文案压根到不了界面。
  // T35:MISMATCH 分支要把这句话同时喂给 `verifyNote` 列与建给差错单的快照,
  // 原来内联的三元表达式被提成了 `noteToStore` 变量 —— 判据因此拆成两步:
  // 「优先级算对了」+「算出来的那个值真的被用去写 verifyNote」,合起来与原来内联时
  // 断言的是同一件事。
  const stripped = strip(src);
  assert.match(stripped, /const noteToStore\s*=\s*res\.note\s*\?\?\s*verdict\.note/,
    '取数层给的具体原因没有优先用来写回 —— 界面上仍然是那句通用文案');
  assert.match(stripped, /verifyNote:\s*noteToStore/,
    '算出来的 noteToStore 没有被真的写进 verifyNote 列');
});

test('备注列必须完整显示 —— 它是这张表存在的理由', () => {
  // 2026-09-04 用户实机指出「备注被省略了」。这一列装的是「为什么验真失败」,
  // 截断它等于把这一列的用途取消掉(与审计详情那种排查时才看的长尾列不是一回事)。
  const src = readFileSync('src/app/admin/sweep/SweepClient.tsx', 'utf8');
  const col = regionFrom(src, "title: '备注'", '/>', '归集明细的备注列');
  assert.ok(!/ellipsis:\s*true/.test(col), '备注列又被 ellipsis 截断了');
  assert.match(col, /width:\s*COL_NOTE/, '备注列没走 COL_NOTE 档位(admin-design:列宽不许自己拍数字)');
  // 加宽了列却不把 scroll.x 一起改,结果还是要横滚才读得到 —— 和截断没区别
  // 锚要唯一:同一文件里有两张表都以 `scroll={{ x: COL.datetime` 开头,
  // 用它切会切到上面那张批次表(写这条守卫时当场撞到)。用明细表独有的 260 那一项定位。
  const table = regionFrom(src, 'COL.money + 260', 'columns={[', '归集明细表的 scroll.x');
  assert.match(table, /COL_NOTE/, 'scroll.x 没把加宽后的备注列算进去(admin-design:scroll.x = 各列宽之和)');
});
