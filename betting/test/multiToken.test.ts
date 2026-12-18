import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ALL_NETWORK_SPECS } from '../src/lib/networkSpec';
import { ALL_NETWORKS, networkConfig } from '../src/lib/networks';
import { CURRENCIES } from '../src/lib/money';
import { usdRate } from '../src/lib/rates';

// 一链多币的守卫(2026-09-01 资金板块盘点 F7,批 D)。
//
// 改之前每条链只登记**一个**代币:以太坊只认 USDT —— 玩家把 USDC 转到以太坊的
// 充值地址(地址对、链对、只有币不同),扫链**连日志都不会去拉**,钱在我方可控
// 地址上永远不入账、零记录、零告警(盘点 F1 那个静默形态)。

const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

test('每条链至少登记一个代币,且第一个是出款代币', () => {
  for (const s of ALL_NETWORK_SPECS) {
    assert.ok(s.tokens.length >= 1, `${s.network} 一个代币都没登记`);
    // 顺序是承重的:`payoutToken = tokens[0]`,调换会改变出款用哪个合约。
    assert.ok(s.tokens[0].symbol, `${s.network} 的第一个代币没有 symbol`);
  }
});

test('出款代币 = 第一个已配代币;一个都没配时为 null', () => {
  for (const n of ALL_NETWORKS) {
    const c = networkConfig(n);
    if (c.tokens.length === 0) {
      assert.equal(c.payoutToken, null, `${n} 没有可用代币,payoutToken 却不是 null`);
    } else {
      assert.equal(c.payoutToken, c.tokens[0], `${n} 的 payoutToken 不是第一个代币`);
    }
  }
});

test('合约为空的代币被剔除 —— 留着等于让扫链去查一个不存在的合约', () => {
  for (const n of ALL_NETWORKS) {
    for (const t of networkConfig(n).tokens) {
      assert.ok(t.contract.length > 0, `${n} 上的 ${t.symbol} 合约是空的,却留在了列表里`);
    }
  }
});

test('链登记表里不许有空合约 —— 合约地址只有一个来源:代码', () => {
  // 2026-09-03 用户拍板。上一条守的是**运行时**(空的被剔除,扫链不会去查不存在的合约);
  // 这一条守的是**登记时** —— 出厂默认留空 = 把合约地址推给 `TOKEN_CONTRACT_<链>` 这个环境变量,
  // 而那与 2026-09-02 定的「合约地址只有一个来源:代码里的链登记表」抵触。
  //
  // 留空的代价不是报错,是**这条链在别的机器上静默锁着**:值不在仓库里,clone 下来
  // 空合约被剔除、生效列表为空,而「这条链一个币都没配」和「这条链没开」长得一模一样。
  // Nile 这么活了两个月(2026-07-11 → 09-03),没有任何东西喊过一声。
  for (const s of ALL_NETWORK_SPECS) {
    for (const t of s.tokens) {
      assert.ok(t.defaultContract.length > 0,
        `${s.network} 上的 ${t.symbol} 出厂合约是空的 —— 地址写进 networkSpec.ts,别推给 env`);
    }
  }
});

test('每个代币都在稳定币白名单里,且小数位登记正确', () => {
  // 波动币混进来的后果见 ADR-29:按写死的价折算 = 每笔按过期价卖币。
  for (const n of ALL_NETWORKS) {
    for (const t of networkConfig(n).tokens) {
      // 白名单已从这张表派生(2026-09-02),「在不在白名单里」恒真 —— 改查真会错的那两张:
      assert.ok(CURRENCIES[t.symbol], `${n} 上的 ${t.symbol} 没有展示元信息`);
      assert.equal(usdRate(t.symbol), 1, `${n} 上的 ${t.symbol} 取不到 1:1 汇率`);
      // **这一位错了金额差一万亿倍。** 表故意手写:加币种时必须有人把这个数字写出来,
      // 而写它的那一刻就得去链上确认。写成「不在表里就跳过」等于加币自动豁免。
      const EXPECTED_DECIMALS: Record<string, number> = { USDT: 6, USDC: 6, DAI: 18, USDD: 18 };
      const want = EXPECTED_DECIMALS[t.symbol];
      assert.ok(want !== undefined,
        `${t.symbol} 没登记预期小数位 —— 加币种时必须在这张表里写出来(并去链上核过)`);
      assert.equal(t.decimals, want,
        `${n} 上的 ${t.symbol} 小数位是 ${t.decimals},预期 ${want} —— 取错的后果是金额差好几个数量级`);
    }
  }
});

test('同一条链上不许有两个同名代币,也不许两个同合约', () => {
  for (const n of ALL_NETWORKS) {
    const ts = networkConfig(n).tokens;
    assert.equal(new Set(ts.map((t) => t.symbol)).size, ts.length, `${n} 上有重名代币`);
    assert.equal(new Set(ts.map((t) => t.contract.toLowerCase())).size, ts.length, `${n} 上有重复合约`);
  }
});

// ── 扫链:一次覆盖全部代币,且按日志自己的合约取小数位 ──────────────────────
test('扫链按「这条链的全部代币」查,不是按一个', () => {
  const w = strip(readFileSync('src/integrations/chainWatcher.ts', 'utf8'));
  assert.match(w, /address: cfg\.tokens\.map\(\(t\) => t\.contract\)/,
    'EVM 扫链退回单一合约 —— 转了别的币就又静默消失了');
  assert.match(w, /contract_address=\$\{token\.contract\}/, 'TRON 扫链没有逐代币查');
  assert.match(w, /for \(const token of cfg\.tokens\)/, 'TRON 少了逐代币的循环');
});

test('入账按**这笔转账自己的代币**取小数位,不按链取', () => {
  // DAI 18 位、USDT 6 位。按链取的话一笔 DAI 会被当成 6 位算 —— 金额放大一万亿倍。
  const d = strip(readFileSync('src/lib/deposits.ts', 'utf8'));
  assert.match(d, /usdCentsFromBaseUnits\(args\.baseUnits, args\.token\.decimals\)/,
    '入账又按「这条链的」小数位算了');
  const w = strip(readFileSync('src/integrations/chainWatcher.ts', 'utf8'));
  assert.match(w, /cfg\.tokens\.find\(\(t\) => t\.contract\.toLowerCase\(\) === log\.address\.toLowerCase\(\)\)/,
    '扫链没有按日志自己的合约反查代币');
});

// ── 出款:只走一个币,不许遍历 ──────────────────────────────────────────────
test('出款只认一个币,不许遍历全部代币', () => {
  // 用户 2026-09-01 的口径:**充值多币种,提现只一个币**。
  // 遍历的后果是「玩家提 USDT」被系统用别的币的合约发出去。
  //
  // 2026-09-02 第二轮 #1:**「哪个币」的来源从「当前配置」改成「单据上钉住的」** ——
  // 所以这几个文件里已经不再出现 `payoutToken` 这个词了(那正是要消灭的读法)。
  // 判据没变:**只用一个币,而且不遍历**。
  for (const p of ['src/lib/withdrawals.ts', 'src/integrations/payoutWatcher.ts', 'src/lib/payoutProbe.ts']) {
    const code = strip(readFileSync(p, 'utf8'));
    assert.match(code, /payoutTokenContract|tokenContract/, `${p} 出款路径上没有"用哪个币"这件事`);
    assert.ok(!/for \(const \w+ of cfg\.tokens\)/.test(code), `${p} 在出款路径上遍历了全部代币`);
    // 反面:不许再退回去读当前配置(那是 #1 的病根)
    assert.ok(!/cfg\.payoutToken/.test(code), `${p} 又回去读当前配置的出款代币了 —— 在途单会被改配置波及`);
  }
});

test('归集按 (地址 × 代币) 展开 —— 只归一个币会把另一个永远留在地址上', () => {
  const s = strip(readFileSync('src/app/api/internal/sweep/route.ts', 'utf8'));
  assert.match(s, /for \(const tk of cfg\.tokens\)/, '归集清单没有按代币展开');
  assert.match(s, /tokenSymbol: tk\.symbol/, '归集清单没告诉签名器归的是哪个币');
});

test('偿付能力把一个地址上的每个币都算进资产', () => {
  // 只查一个的话资产被低估,而低估的方向恰恰是「假的资不抵债」——
  // 那正是 F4 刚修掉的形态。
  const s = strip(readFileSync('src/lib/solvency.ts', 'utf8'));
  assert.match(s, /for \(const tk of cfg\.tokens\)/, '偿付能力只查了一个币');
  assert.match(s, /usdCentsFromBaseUnits\(base, tk\.decimals\)/, '没按各自的小数位换算');
});

// ── 中心侧的链上核对:出款和充值是两件事(2026-09-02 顺带发现,用户拍板修)──────
//
// 原来 `verifyDeposit` 拿 `payoutToken.contract`(**出款代币**)去核对**充值**,
// 而充值一条链上收好几个币(2026-09-01 F7 起)。于是任何非出款币的充值都被判
// 「代币合约不符」= mismatch —— 而 mismatch 在中心页的含义是「这个自托管实例上报的
// 数据与链上不符」,**等于凭空指控它造假**。
// 同一处还让那个专门用来抓「上报少了」的探针长期少算其余每一个币。
test('中心侧核对充值时,拿的是这笔充值自己记的合约,不是出款代币', () => {
  const src = strip(readFileSync('src/lib/centralRecon.ts', 'utf8'));
  // 反面:出款代币的合约不许再出现在这个文件里(整份都不许 —— 出款那一侧也改读单据了)
  assert.ok(!/payoutToken\?\.contract|payoutToken\.contract/.test(src),
    'centralRecon 又拿出款代币的合约去核对了 —— 出款和充值是两件事');
  // 正面:充值核对读上报里的 tokenContract,并且查询真的把它取出来了
  assert.match(src, /tokenContract: string \| null;/, 'verifyDeposit 没有接收这笔充值自己的合约');
  assert.match(src, /log\.address\.toLowerCase\(\) !== args\.tokenContract\.toLowerCase\(\)/,
    '没有拿上报的合约去对链上日志');
  assert.match(src, /payload->>'tokenContract' AS "tokenContract"/,
    '查询没把 tokenContract 取出来 —— 那样每一笔都会走"没有合约"那一支');
  assert.match(src, /tokenContract: d\.tokenContract/, '取出来了但没喂给核对');
});

test('上报里没有合约、或合约不在链登记表里 → 判 unverified,不判 mismatch', () => {
  // mismatch = 「这个实例在造假」。老实例没有这个字段、币被下架,都不是造假 ——
  // 拿它们当造假报出去,比不报更糟:诬告一次,之后真的报警也没人信。
  const src = strip(readFileSync('src/lib/centralRecon.ts', 'utf8'));
  assert.match(src, /if \(!args\.tokenContract\) \{\s*return \{ verdict: 'unverified'/,
    '上报里没有合约时不是判 unverified');
  assert.match(src, /if \(!known\) \{\s*return \{ verdict: 'unverified'/,
    '合约不在链登记表里时不是判 unverified —— 已下架的币会让历史充值被指控造假');
});

test('漏报探针:扫全部代币,而且按币分别比', () => {
  const src = strip(readFileSync('src/lib/centralRecon.ts', 'utf8'));
  assert.match(src, /address: cfg\.tokens\.map\(\(t\) => t\.contract\)/,
    '探针只扫一个合约 —— 它自己就漏掉了其余每一个币');
  // 不同币的最小单位不能相加:USDT 6 位、DAI 18 位,1 个 DAI 会盖过 100 万个 USDT
  assert.match(src, /GROUP BY 1/, '上报侧没有按合约分组 —— 那个合计混了不同小数位,是个无意义的数');
  assert.match(src, /gap: unattributedReported === 0 && chain > reported/,
    '按币比的对比没了,或没有在"有无法归属的上报"时收住结论');
  // 无法归属的上报金额存在时,不许下"疑漏报"的结论(误报一次 = 诬告一个实例)
  assert.match(src, /unattributedReported \+= 1/, '没有把"上报里没有合约"的行单独数出来');
});
