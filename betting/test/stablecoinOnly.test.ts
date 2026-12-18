import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEPOSIT_CURRENCIES, CURRENCIES } from '../src/lib/money';
import { usdRate, toUsdCents } from '../src/lib/rates';

// 前期只做稳定币充提(2026-07-28 用户拍板,ADR-29)。这三条守卫钉住的是**资金正确性**,
// 不是产品偏好:平台以 USDT 为记账本位,稳定币 1:1 是事实;而波动币在没接价格源时
// 只能按写死的数字换算 —— 那是一种不报错、账目自洽、每笔按过期价成交的静默资损。

const strip = (raw: string) =>
  raw.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

const VOLATILE = ['BTC', 'ETH'];

test('玩家可选的加密充提币种只有稳定币', () => {
  // 反向前置:清单不能是空的,否则下面的「不含波动币」恒真(空数组永远满足)。
  assert.ok(DEPOSIT_CURRENCIES.length >= 2, '清单为空 → 下面的断言会空转');
  assert.ok(DEPOSIT_CURRENCIES.includes('USDT'), '主力通道 USDT 必须在');
  for (const c of VOLATILE) {
    assert.ok(!DEPOSIT_CURRENCIES.includes(c),
      `${c} 混进了可提现币种 —— 它的金额换算走静态汇率,等于按过期价卖币给玩家`);
  }
});

test('未接价格源的波动币不参与换算(fail-closed,不给静态兜底)', () => {
  for (const c of VOLATILE) {
    delete process.env[`RATE_${c}`]; // 排除 shell/.env 残留把守卫变成空转
    assert.throws(() => usdRate(c), /No USD rate/,
      `${c} 又有默认汇率了 —— 写死的价格比没有价格更危险(不报错、每笔按旧价成交)`);
  }
  // 稳定币仍必须 1:1,否则本决策的前提(稳定币本位天然正确)就不成立
  assert.equal(usdRate('USDT'), 1);
  assert.equal(usdRate('USDC'), 1);
  assert.equal(toUsdCents('12.34', 'USDT'), 1234n, '稳定币入账应逐分等值');
});

// 2026-08-10 勘误:这条守卫原来钉的是提现路由里的
// `if (!DEPOSIT_CURRENCIES.includes(payoutCurrency)) return jsonError(...)`。
// 那一句所在的分支(玩家自己传到账币种、不填地址)当天整条删除了 —— 它永远走不到头,
// 玩家提交后钱被冻在一张批不了的单子上。删掉之后守卫的目标就不存在了,断言当场变红。
//
// 换的不是一条更弱的断言,是**更强的不变量**:出款币种现在由**链**决定
// (`networkConfig(net).tokenSymbol`),玩家根本传不进币种。所以 ADR-29 的红线
// 落到了两处,两处都要钉(②⁷:一条断言盖不住两个落点):
//   ① 路由不许再从请求里取币种;
//   ② 链登记表里每条链的代币都必须是稳定币 —— 否则加一条 BTC 链就绕过去了。
// 纪律 ②″:删冗余路径之前先问「剩下那条有测试吗」;这里是删完之后**把守卫搬到剩下那条上**。

test('提现的到账币种由链决定,玩家传不进来', () => {
  const src = strip(readFileSync('src/app/api/wallet/withdraw/route.ts', 'utf8'));
  // 2026-09-01 多代币之后,出款币种仍然**由链决定**,只是从「这条链唯一的代币」
  // 变成「这条链的**出款代币**」(`payoutToken` = tokens[0])。判据一个字没变:
  // **不许从请求里取**。
  // 2026-09-02 第二轮 #1:这里仍然是**唯一**决定「是哪个币」的地方,
  // 只是决定完当场把合约与小数位钉进提现单(下游一律读单据,不再读当前配置)。
  assert.match(src, /const payoutToken = networkConfig\(net\)\.payoutToken;/,
    '出款币种不再由链决定了 —— 一旦回到「读请求里的币种」,白名单那道就得重新装');
  assert.match(src, /payoutTokenContract: payoutToken\.contract/, '决定了却没钉进单据');
  assert.doesNotMatch(src, /payoutCurrency = (body|req|args)\./, '出款币种改成从请求里取了');
  assert.doesNotMatch(src, /parsed\.data\.payoutCurrency/,
    '路由又开始读请求里的到账币种 —— 那是已删的无地址提现路径');
});

test('每条可出款的链,代币都必须是稳定币(否则加条链就绕过了白名单)', async () => {
  const { ALL_NETWORKS, networkConfig } = await import('../src/lib/networks');
  assert.ok(ALL_NETWORKS.length >= 3, '链登记表为空 → 下面的断言会空转');
  for (const n of ALL_NETWORKS) {
    // 2026-09-01 起一条链可以收多个币 —— **每一个**都要过白名单,
    // 不是只查第一个。查一个的话,新加的那个波动币会从后面溜进来。
    for (const t of networkConfig(n).tokens) {
      // ⚠️ 2026-09-02 起白名单**从这张登记表派生**,所以「在不在白名单里」已经恒真了。
      // 真正还会错的是**另外两张清单跟没跟上**:展示元信息(手写)和汇率(派生但可能写错)。
      // 断言换成这两条 —— 恒真的断言不是守卫,是装饰。
      assert.ok(CURRENCIES[t.symbol],
        `${n} 上的 ${t.symbol} 没有展示元信息:currencyMeta('${t.symbol}') 会抛错`);
      assert.equal(usdRate(t.symbol), 1,
        `${n} 上的 ${t.symbol} 取不到 1:1 汇率 —— 它的换算会按别的价成交`);
    }
  }
});
