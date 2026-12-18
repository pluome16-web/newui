import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { regionFrom } from './sliceAt';
import {
  ehSortedQuery, ehSign, ehTsWithinWindow, EH_TS_WINDOW_MS,
  EH_TYPE_CATEGORY, EH_TYPE_SUBCATEGORY, EH_GAME_CATEGORY, EH_TYPE_SKIP, ehCategoryOf, ehVendorOf,
  ehToCents, ehFromCents, ehLangOf, ehPlatformOf, ehDuplicateStat,
} from '../src/integrations/elitehubz/spec';

// ── 签名:对方文档的完整样例(输入 → 排序串 → 密钥 → 期望输出)固化为回归 ──────
// 这组向量 2026-08-17 曾独立复算一次命中,并用真密钥在 staging 实调 200。
// 它同时钉住:序数排序 · %5b 小写 · false/0 参与 · 空值剔除 · 数组摊平。

const VEC_BODY = {
  ProviderCode: 'string', PlayerCode: 'string', GameRoundId: 'string',
  TransactionId: 'string', TransactionDate: 'string', Currency: 'string',
  Amount: '99.9999', GameCode: 'string', Type: 1,
  ReserveBetRoundingTolerance: 'string', IsTest: false,
  PromotionEvent: [
    { Type: 0, RefNo: 'string', Name: 'string', Metadata: 'string' },
    { Type: 0, RefNo: 'string', Name: 'string', Metadata: 'string' },
  ],
};
const VEC_QS =
  'Amount=99.9999&Currency=string&GameCode=string&GameRoundId=string&IsTest=false' +
  '&PlayerCode=string' +
  '&PromotionEvent%5b0%5d.Metadata=string&PromotionEvent%5b0%5d.Name=string' +
  '&PromotionEvent%5b0%5d.RefNo=string&PromotionEvent%5b0%5d.Type=0' +
  '&PromotionEvent%5b1%5d.Metadata=string&PromotionEvent%5b1%5d.Name=string' +
  '&PromotionEvent%5b1%5d.RefNo=string&PromotionEvent%5b1%5d.Type=0' +
  '&ProviderCode=string&ReserveBetRoundingTolerance=string' +
  '&TransactionDate=string&TransactionId=string&Type=1';

test('elitehubz 签名:摊平排序串与文档样例逐字节一致', () => {
  assert.equal(ehSortedQuery(VEC_BODY), VEC_QS);
});

test('elitehubz 签名:HMAC 输出与文档样例一致', () => {
  assert.equal(
    ehSign(VEC_QS, '1753842603174', 'ojbefkajslndalsjkdas'),
    'EZIQz1iMwCd9zG3twNdKFqqxe/VQt+D1D0jg0mnXm7k=',
  );
});

test('elitehubz 签名:空值剔除只针对空串/null,false 与 0 参与', () => {
  assert.equal(ehSortedQuery({ A: '', B: null, C: [], D: {}, E: false, F: 0 }), 'E=false&F=0');
});

// ── 时间戳窗口(staging 实测 ±120s)──────────────────────────────────────────

test('elitehubz 时间戳:±120s 内收、外拒', () => {
  const now = 1_753_842_603_174;
  assert.equal(ehTsWithinWindow(now - EH_TS_WINDOW_MS, now), true);
  assert.equal(ehTsWithinWindow(now + EH_TS_WINDOW_MS, now), true);
  assert.equal(ehTsWithinWindow(now - EH_TS_WINDOW_MS - 1, now), false);
  assert.equal(ehTsWithinWindow(now + EH_TS_WINDOW_MS + 1, now), false);
  assert.equal(ehTsWithinWindow(NaN, now), false);
});

// ── 分类映射:对方附录 11 个值逐个断言(PRD §8:不抽查,漏档就是错分类)────────

test('elitehubz 分类:(Type, Category) 两级逐值 + 逐款例外(2026-08-28 重排八个分类)', () => {
  // 每个 Type 的默认档
  assert.equal(ehCategoryOf(1), 'egame');    // SLOT
  assert.equal(ehCategoryOf(2), 'live');     // LIVE CASINO
  assert.equal(ehCategoryOf(4), 'egame');    // INSTANT WIN —— 刮刮乐/即时类归电子(用户拍板)
  assert.equal(ehCategoryOf(5), 'lottery');  // KENO 默认归彩票
  assert.equal(ehCategoryOf(6), 'fishing');  // FISHING(单独成档)
  for (const t of [3, 7, 8, 9, 10, 99]) {    // SPORTSBOOK/斗鸡/弹珠/虚拟/彩票/其他
    assert.equal(ehCategoryOf(t), null, `Type ${t} 应跳过`);
    assert.ok(EH_TYPE_SKIP.has(t), `Type ${t} 应在已知跳过清单`);
  }

  // Type=1 SLOT 的细分(实测构成:未命名码13 1820 / VideoTable 97 / Arcade 24 / Lottery 3)
  assert.equal(ehCategoryOf(1, 13), 'egame');      // 对方没给名字的那个大桶
  assert.equal(ehCategoryOf(1, 4), 'boardcard');   // Video Table Games —— 棋牌的主要来源
  assert.equal(ehCategoryOf(1, 5), 'boardcard');   // Black Jack
  assert.equal(ehCategoryOf(1, 17), 'boardcard');  // Baccarat
  assert.equal(ehCategoryOf(1, 6), 'egame');       // Arcade
  assert.equal(ehCategoryOf(1, 12), 'egame');      // Scratch Card —— 刮刮乐归电子
  assert.equal(ehCategoryOf(1, 9), 'lottery');     // 对方塞在 SLOT 下的彩票类
  assert.equal(ehCategoryOf(1, 3), 'lottery');     // Keno
  assert.equal(ehCategoryOf(1, 8), 'fishing');     // Fishing

  // **同一个 Category 码在不同 Type 下语义不同** —— 这是两级表存在的全部理由:
  // Category=4 在 SLOT 下是视频桌游(棋牌),在 LIVE 下是真人荷官桌游(真人)。
  assert.equal(ehCategoryOf(1, 4), 'boardcard');
  assert.equal(ehCategoryOf(2, 4), 'live');
  // Type=5 KENO 下被对方标成 Scratch Card 的 7 款仍归电子(刮刮乐口径一致)
  assert.equal(ehCategoryOf(5, 12), 'egame');
  assert.equal(ehCategoryOf(5, 3), 'lottery');

  // 未知 Category 回落 Type 档(细分错一档是体验问题,拒收是缺货)
  assert.equal(ehCategoryOf(1, 77), 'egame');
  assert.equal(ehCategoryOf(4, 99), 'egame');

  // 逐款例外:唯一一款虚拟体育。**「体育」这一档目前就靠它** ——
  // 它被对方标成 Type=4/Category=99(「其他」桶),把 99 整个映到体育会误伤将来的杂项游戏。
  assert.equal(ehCategoryOf(4, 99, 'SBOBET_101'), 'sports');
  assert.equal(ehCategoryOf(1, 13, 'PRGM_vswayspowzeus'), 'egame', '普通游戏不该被例外表命中');

  // 未知 Type:null 且不在已知清单 —— 同步器单独计数、服务状况页标黄
  assert.equal(ehCategoryOf(42), null);
  assert.ok(!EH_TYPE_SKIP.has(42));
  for (const k of Object.keys(EH_TYPE_CATEGORY)) assert.ok(!EH_TYPE_SKIP.has(Number(k)));
});

test('elitehubz 分类的落点必须都是**真实存在的内置分类键**', () => {
  // 映射表写一个拼错的键不会报错,只会让那批游戏解析不到分类、静默回落电子。
  // `gameCategories.ts` 带 `server-only`,测试里 import 不进来 —— 从源码解出键。
  // 解不出来时**必须炸**,否则这条守卫会在一个空集合上全绿(纪律②ᵃ)。
  const src = fs.readFileSync(path.join(process.cwd(), 'src/lib/gameCategories.ts'), 'utf8');
  const block = src.slice(src.indexOf('BUILTIN_CATEGORIES: BuiltinCategory[] = ['));
  const keys = new Set([...block.slice(0, block.indexOf('\n];')).matchAll(/\{ key: '(\w+)'/g)].map((m) => m[1]));
  assert.ok(keys.size >= 8, `只解出 ${keys.size} 个内置分类键 —— 守卫在空转`);
  for (const v of Object.values(EH_TYPE_CATEGORY)) assert.ok(keys.has(v), `Type 默认档「${v}」不是内置分类键`);
  for (const [k, v] of Object.entries(EH_TYPE_SUBCATEGORY)) assert.ok(keys.has(v), `细分 ${k} 的落点「${v}」不是内置分类键`);
  for (const [k, v] of Object.entries(EH_GAME_CATEGORY)) assert.ok(keys.has(v), `例外 ${k} 的落点「${v}」不是内置分类键`);
  // 「快开」已整类删除(2026-08-28):映射表里不许再出现它。
  assert.ok(!keys.has('crash'), '内置分类里又出现了 crash');
});

// ── 厂商码拆分(2349 款实测恒为 前缀_)───────────────────────────────────────

test('elitehubz 厂商码:前缀拆分与兜底', () => {
  assert.equal(ehVendorOf('PRGM_vswayspowzeus'), 'PRGM');
  assert.equal(ehVendorOf('JILI_1'), 'JILI');
  assert.equal(ehVendorOf('NOUNDERSCORE'), null); // 调用方回落 ProviderCode 字段
  assert.equal(ehVendorOf('_leading'), null);
  assert.equal(ehVendorOf('trailing_'), null);
});

// ── 金额:4 位小数 → 分,残差、拒绝、负数对称 ────────────────────────────────

test('elitehubz 金额:换算 + 残差 + 越界拒绝', () => {
  assert.deepEqual(ehToCents('10'), { cents: 1000n, residualTenThousandths: 0 });
  assert.deepEqual(ehToCents('99.9999'), { cents: 10000n, residualTenThousandths: -1 }); // 进位后残差 -1 万分位
  assert.deepEqual(ehToCents('1.2345'), { cents: 123n, residualTenThousandths: 45 });
  assert.deepEqual(ehToCents('1.005'), { cents: 101n, residualTenThousandths: -50 });    // 半分逢五进位
  assert.deepEqual(ehToCents('-1.005'), { cents: -101n, residualTenThousandths: 50 });   // 负数对称(远离零)
  assert.throws(() => ehToCents('1.23456')); // 第 5 位小数:拒绝而不是截断
  assert.throws(() => ehToCents('abc'));
  assert.throws(() => ehToCents(''));
  assert.equal(ehFromCents(1000n), '10.00');
  assert.equal(ehFromCents(-5n), '-0.05');
  assert.equal(ehFromCents(0n), '0.00');
});

// ── 启动参数映射 ─────────────────────────────────────────────────────────────

test('elitehubz 语言/端映射', () => {
  assert.equal(ehLangOf('zh'), 2);
  assert.equal(ehLangOf('zh-TW'), 3);   // 整串优先(取主语言会错落简中)
  assert.equal(ehLangOf('en-US'), 1);
  assert.equal(ehLangOf('fr'), 1);      // 认不出回落英文
  assert.equal(ehLangOf(undefined), 1);
  assert.equal(ehPlatformOf('mobile'), 2);
  assert.equal(ehPlatformOf('web'), 1);
  assert.equal(ehPlatformOf(undefined), 1);
});

// ── 结构守卫(源码接线 —— 纯函数守卫不覆盖接线,纪律 ②⁗)────────────────────

const ROOT = path.resolve(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('守卫:协议币种零硬编码(账本侧 USD 除外)', () => {
  const dir = path.join(ROOT, 'src/integrations/elitehubz');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ts'));
  assert.ok(files.length >= 4, `扫描面塌了:只有 ${files.length} 个文件`); // 防空转
  for (const f of files) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    // 'MYR' 任何文件都不许出现 —— staging 币种只能来自配置
    assert.ok(!/['"]MYR['"]/.test(src), `${f} 出现硬编码 MYR`);
    // 协议层(spec/client/catalog)连 'USD' 也不许;wallet.ts 例外 ——
    // 它的 'USD' 是**账本侧**口径(账本恒 USD 本位,MYR 按 1:1 记 USD 分,cg 同款),
    // 协议侧字段必须走 ehCurrency():下一条断言单独钉
    if (f !== 'wallet.ts') assert.ok(!/['"]USD['"]/.test(src), `${f} 出现硬编码 USD`);
  }
  // wallet.ts 的协议侧:回调币种比对与落库币种都必须来自配置
  const wallet = fs.readFileSync(path.join(dir, 'wallet.ts'), 'utf8');
  assert.match(wallet, /!== ehCurrency\(\)/, '回调币种比对必须用 ehCurrency()');
  assert.match(wallet, /currency: ehCurrency\(\)/, 'ProviderTransaction.currency 必须用 ehCurrency()');
});

// ── 对方给了重复游戏码(task-19,2026-09-05)──────────────────────────────────
//
// 实测:对方 3366 条原始记录里有 27 个游戏码出现了不止一次,其中 25 个两条的 Category 还不一样。
// 目录同步按码 upsert,**后写覆盖先写**,顺序由对方返回决定 —— 在此之前没有任何东西会报出这件事。
// 判定喂**含重复码的假响应**跑,不 grep 源码(纪律 ②ˣ)。

test('重复码:数的是**码的个数**不是条数;同一码来三次也只算一个', () => {
  const raw = [
    { Code: 'PG_1', Type: 1, Category: 13 },
    { Code: 'PG_1', Type: 1, Category: 13 },
    { Code: 'PG_1', Type: 1, Category: 13 },
    { Code: 'PG_2', Type: 1, Category: 13 },
  ];
  assert.strictEqual(ehDuplicateStat(raw).codes, 1);
  assert.strictEqual(ehDuplicateStat(raw).conflicts, 0, '三条算出同一个分类,谁覆盖谁都一样 —— 不该报冲突');
});

test('重复码:一条都不重复时两个数都是 0(**正常的不许黄**)', () => {
  const raw = [{ Code: 'PG_1', Type: 1, Category: 13 }, { Code: 'PG_2', Type: 2, Category: 1 }];
  assert.deepStrictEqual(ehDuplicateStat(raw), { codes: 0, conflicts: 0 });
});

test('**重复码:今天生产上那 25 个「数据不一致」的形态不算冲突**(1:13 与 1:99 都没登记细分,回落同一档)', () => {
  const raw = [
    { Code: 'JILI_1', Type: 1, Category: 13 },
    { Code: 'JILI_1', Type: 1, Category: 99 },
  ];
  assert.strictEqual(ehCategoryOf(1, 13, 'JILI_1'), ehCategoryOf(1, 99, 'JILI_1'), '前置断言:这两个 Category 今天算出的分类本就相同,否则下一条断言验的不是它想验的东西');
  assert.deepStrictEqual(ehDuplicateStat(raw), { codes: 1, conflicts: 0 },
    '按「Category 不同」判冲突的话,这一行从今天起就永远黄着 —— 而 27 个重复码是对方常态');
});

test('**重复码:算出来的分类真的不一样才叫冲突**(那一天同一款落哪个分类取决于对方返回顺序)', () => {
  // Type 1 = 电子、Type 2 = 真人(EH_TYPE_CATEGORY);同一个码给了两个 Type,分类当场分叉。
  const raw = [
    { Code: 'X_1', Type: 1, Category: 1 },
    { Code: 'X_1', Type: 2, Category: 1 },
    { Code: 'Y_1', Type: 1, Category: 1 },
    { Code: 'Y_1', Type: 1, Category: 1 },
  ];
  assert.notStrictEqual(ehCategoryOf(1, 1, 'X_1'), ehCategoryOf(2, 1, 'X_1'), '前置断言:这两条要真的算出不同分类');
  assert.deepStrictEqual(ehDuplicateStat(raw), { codes: 2, conflicts: 1 });
});

test('重复码:一条收一条不收也算冲突(收不收本身就是「谁覆盖谁不一样」)', () => {
  // Type 3 = 体育,我方不收(EH_TYPE_SKIP)→ ehCategoryOf 返回 null
  const raw = [{ Code: 'Z_1', Type: 1, Category: 1 }, { Code: 'Z_1', Type: 3, Category: 1 }];
  assert.strictEqual(ehCategoryOf(3, 1, 'Z_1'), null, '前置断言:Type 3 今天确实不收');
  assert.deepStrictEqual(ehDuplicateStat(raw), { codes: 1, conflicts: 1 });
});

test('**接线:目录同步真的把两个数摊进了同步结果**(②⁗:纯函数写对、没人调,故障形态一模一样)', () => {
  const src = read('src/integrations/elitehubz/catalog.ts');
  assert.match(src, /const dup = ehDuplicateStat\(raw\);/, '同步没调重复码统计');
  assert.match(src, /res\.duplicateCodes = dup\.codes;/, '重复码个数没进同步结果 —— 运营在服务状况页看不到');
  assert.match(src, /res\.duplicateConflicts = dup\.conflicts;/, '冲突数没进同步结果 —— 那盏黄灯永远不亮');
});

test('守卫:出站客户端带 User-Agent(Cloudflare 1010 教训)', () => {
  assert.match(read('src/integrations/elitehubz/client.ts'), /'User-Agent':\s*EH_UA/);
});

test('守卫:目录同步任务已挂进调度器且登记了降级判据', () => {
  assert.match(read('src/lib/scheduler.ts'), /key:\s*'elitehubz-catalog-sync'/);
  assert.match(read('src/lib/cronDegraded.ts'), /'elitehubz-catalog-sync':/);
});

test('守卫:能力表已登记 elitehubz(安全侧:重查整局 + 复合局号键)', () => {
  const src = read('src/lib/providerCapabilities.ts');
  // task-13(2026-09-04)起纯表的键是字面量(不再 import providerGames,避免 CJS 互引),所以钉 `elitehubz:`。
  assert.match(src, /^\s*elitehubz:\s*\{\s*codePrefix:\s*'eh',\s*multiWinPerRound:\s*true,\s*compositeRoundRef:\s*true\b/m);
});

test('守卫:大厅展示维度用真实厂商(vendorCode 回落 provider 的接线在 games.ts)', () => {
  assert.match(read('src/lib/games.ts'), /provider:\s*g\.vendorCode\s*\?\?\s*g\.provider/);
});

test('守卫:启动分发挂了 elitehubz 这一档', () => {
  // task-13(2026-09-04)起 launch.ts 不再有 switch,分发按 providerRegistry.ts 的登记表;这一档钉在表里。
  assert.match(read('src/integrations/providerRegistry.ts'), /\[ELITEHUBZ_PROVIDER\]:\s*\{\s*aggregator:\s*\(\)\s*=>\s*new EliteHubzAggregator\(\)/);
});

// ── 批量上架(EliteHubz 批二)────────────────────────────────────────────────

test('守卫:批量上架与列表页共用同一份筛选判定', () => {
  const src = read('src/app/api/admin/games/bulk/route.ts');
  // 口径一处:引 matchesAdminQuery 且真的在用 —— 各写一遍的形态是按钮说 N 款、实际动了 N-2 款
  assert.match(src, /import \{ matchesAdminQuery \} from '@\/lib\/adminGameListSpec'/);
  assert.match(src, /matchesAdminQuery\(g, \{[\s\S]{0,300}?\}, subOf\)/,
    '批量上架的筛选判定没把二级归属传进去 —— 二级这一维会静默失效');

  // ── **筛选框有几维,批量就要收几维**(2026-08-29 修的真缺陷)──────────────
  // 此前接口只收 q/category/status,而页面上还有来源、厂商、状态、二级 —— 于是
  // 「筛出 Red Tiger 那 399 款 → 点批量上架筛选结果」按钮上写着 399、**实际动了 2361 款**。
  // 少收一维不会报错,只会静默多动一批,而运营是照着按钮上的数字按的。
  // **加新筛选维度时必须回来加这两处**,这条守卫就是那个提醒。
  const DIMS = ['q', 'category', 'status', 'source', 'provider', 'state', 'sub'];
  const filterArm = src.slice(src.indexOf("scope: z.literal('filter')"), src.indexOf("scope: z.literal('selection')"));
  assert.ok(filterArm.length > 100 && filterArm.length < 1600, '切不出 filter 那一支 —— 守卫在空转');
  for (const d of DIMS) {
    assert.ok(new RegExp(`${d}: (z\\.|STATUS)`).test(filterArm),
      `批量上架的 filter 作用域少收了「${d}」维 —— 筛了它之后按钮上的数与实际动的那批对不上`);
  }
  const ui = read('src/app/admin/games/GamesClient.tsx');
  // 终点锚在**这一段自己最后一个维度**上,不锚在闭括号的排版上 ——
  // 排版一改(prettier、多一层缩进)切片就落空,而落空是「永远绿」的方向。
  const callFrom = ui.indexOf('execBulkPublish(publish, {');
  const LAST_DIM = "sub: view.sub === 'all' ? undefined : view.sub,";
  const callTo = ui.indexOf(LAST_DIM, callFrom) + LAST_DIM.length;
  assert.ok(callFrom > 0 && callTo > callFrom + LAST_DIM.length,
    '切不出「按筛选」的调用 —— 锚点没了,守卫在空转');
  const call = ui.slice(callFrom, callTo);
  assert.ok(call.length > 100 && call.length < 900, '切不出「按筛选」的调用 —— 守卫在空转');
  for (const d of DIMS) {
    assert.ok(call.includes(`${d}:`), `前端「按筛选」少传了「${d}」维 —— 确认框写的数与实际动的那批对不上`);
  }
  // **两条作用域从同一份 games 里取**:勾选模式再各查一次库的话,两次之间的目录变化
  // 会让回执里的数与列表对不上。
  // 钉**调用次数**,不是「叫 games 的变量有几个」:第一版锚在 `const games = await …`
  // 上,而再查一次只要换个变量名(`games2`)就绕过去了(证伪当场抓到)。
  assert.equal((src.match(/listTenantGames\(/g) ?? []).length, 1,
    '批量上架查了不止一次目录 —— 两次之间的变化会让回执里的数与列表对不上');
});

test('守卫:两种作用域必须显式互斥 —— 判别式,不许靠推断', () => {
  // 2026-08-29 加「上架勾选的」。本仓库为这件事栽过:平台侧 `category/bulk` 的注释
  // 原话是「收筛选条件会让『我勾了 20 款』和『筛出来 399 款』两种理解并存,
  // 而两种都会出事故」。所以这里必须是 discriminatedUnion,不能是
  // 「一个 z.object 里 gameCodes 与 q/category 都 optional、服务端猜用哪个」——
  // 前端「按筛选」那条路会传 status:'all',靠「有没有传 gameCodes」推断根本分不出来。
  const src = read('src/app/api/admin/games/bulk/route.ts');
  assert.match(src, /z\.discriminatedUnion\('scope', \[/,
    '两种作用域不再是判别式联合 —— 服务端开始「猜」运营想动哪一批');
  assert.match(src, /scope: z\.literal\('filter'\)/, 'filter 作用域没了');
  assert.match(src, /scope: z\.literal\('selection'\)/, 'selection 作用域没了');
  // 判别式的价值全在**字段不许串门**:filter 那支不能收 gameCodes,
  // selection 那支不能收筛选条件 —— 串了就等于回到「两种理解并存」。
  const filterArm = src.slice(src.indexOf("scope: z.literal('filter')"), src.indexOf("scope: z.literal('selection')"));
  assert.ok(!/gameCodes/.test(filterArm), 'filter 作用域收了 gameCodes —— 两种作用域又混在一起了');
  // ⚠️ 终点要**从起点之后**找:第一版写的是 `src.indexOf(']);')`,它从文件开头找,
  // 拿到的是 selection 之前的一个 `]);`(位置 1419 < 1838),于是 slice 出空串、
  // 断言恒过 —— 往 selection 里塞 status 也照样绿(证伪当场抓到)。
  const selAt = src.indexOf("scope: z.literal('selection')");
  const selEnd = src.indexOf(']);', selAt);
  assert.ok(selAt > 0 && selEnd > selAt, 'selection 那支切不出来 —— 守卫在空转');
  const selArm = src.slice(selAt, selEnd);
  for (const k of ['q:', 'category:', 'status:']) {
    assert.ok(!selArm.includes(k), `selection 作用域收了筛选条件 ${k} —— 两种作用域又混在一起了`);
  }
  // 作用域进审计:事后看「按筛选动了 300 款」和「有人勾了 300 款」是两件性质不同的事,
  // 只记数字的话分不出来。
  assert.match(src, /targetId: `scope=\$\{d\.scope\}/, '审计没留作用域 —— 事后分不出是筛的还是勾的');

  // 界面两个入口**并存**,且各自说清自己动的是哪一批 —— 只说「批量上架」的话,
  // 运营按下去之前无从判断动的是勾的 3 款还是筛出来的 2342 款。
  const ui = read('src/app/admin/games/GamesClient.tsx');
  assert.match(ui, /scope: 'filter'/, '「按筛选」那条路没带作用域');
  assert.match(ui, /scope: 'selection', gameCodes: codes/, '「按勾选」那条路没带作用域或没传游戏码');
  // 锚在**按钮本身**:第一版只扫「上架勾选的」四个字,而确认框标题里也有一份
  // (`上架勾选的 ${codes.length} 款`)—— 把按钮文案改掉照样绿(证伪当场抓到)。
  assert.match(ui, /onClick=\{\(\) => confirmPublishPicked\(true\)\}>上架勾选的<\/Button>/,
    '租户批量条里没有「上架勾选的」按钮,或它的文案不再点明作用域');
  assert.match(ui, /onClick=\{\(\) => confirmPublishPicked\(false\)\}>下架勾选的<\/Button>/,
    '租户批量条里没有「下架勾选的」按钮,或它的文案不再点明作用域');
  assert.match(ui, /含所有分页,不只是勾选的/, '「按筛选」的确认框没说清它不是勾选');
  assert.match(ui, /不是同一件事/, '「按勾选」的确认框没把自己与「按筛选」区分开');
  // 命令式 confirm 的老坑:onOk 闭包读 state 拿到的是弹出那一刻的值,
  // 游戏码必须在弹出时快照(本文件的 reason 已经为这件事栽过一次)。
  assert.match(ui, /const codes = \[\.\.\.picked\];/, '勾选的游戏码没在弹窗弹出时快照');
});

test('守卫:批量上架跳过未授权而不是整批失败,且 zod 声明齐全', () => {
  const src = read('src/app/api/admin/games/bulk/route.ts');
  assert.match(src, /g\.allowed && !g\.published/); // 上架只动「已授权且未上架」
  for (const key of ['action', 'q', 'category', 'status', 'gameCodes']) {
    assert.match(src, new RegExp(`${key}: [A-Z]|${key}: z\\.`), `zod 缺 ${key}(z.object 默认剥未声明键,漏一个 = 静默丢参)`);
  }
  // 分页参数必须**不在** schema 里:批量作用于命中全集,收分页参数会造成「只动当前页」的误解
  assert.ok(!/page:\s*z\./.test(src), 'bulk schema 不应收分页参数');
  // 勾选模式:游戏码要对着**本租户的目录**校验,且全不认识时明确报错而不是 changed=0 的「成功」。
  assert.match(src, /return jsonError\('这些游戏码都不在你的游戏目录里', 404\)/,
    '勾选模式下全部游戏码都不认识时返回了「成功」—— 运营会以为已经改完了');
});

// ── 封面自托管(2026-08-17 方案 A)───────────────────────────────────────────

test('守卫:目录同步接了封面镜像,且大面积失败有黄灯判据', () => {
  const src = read('src/integrations/elitehubz/catalog.ts');
  // 接线:必须走既有的 syncGameCover(SSRF 闸/手动图不覆盖/URL 短路都在那一层),不许自己另写拉图
  assert.match(src, /import \{ syncGameCover \} from '@\/lib\/upstreamCover'/);
  assert.match(src, /syncGameCover\(c\.code, c\.url\)/);
  // 信号:coversSkipped 计数存在,且 cronDegraded 有对应判据 —— 没信号的话 CDN 拦截 = 全部渐变兜底而零报错
  assert.match(src, /coversSkipped/);
  assert.match(read('src/lib/cronDegraded.ts'), /coversSkipped/);
  // 拉图 fetch 必带 UA(JDB 图片 CDN 无 UA 一律 403,123 张全跳过而零报错 —— 实测第二例)
  assert.match(read('src/lib/upstreamCover.ts'), /'User-Agent':/);
});

// ── 钱包回调(批二核心,资金路径)────────────────────────────────────────────

const WALLET = 'src/integrations/elitehubz/wallet.ts';
const ROUTE = 'src/app/api/integrations/elitehubz/wallet/[action]/route.ts';
/** 剥注释:全文 grep 的守卫必须先剥,否则「注释里解释了为什么这么做」会让断言恒真(纪律 ②′③)。 */
const code = (raw: string) =>
  raw.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

test('守卫:deduct 路径接了打码与事件(PRD 二审 P0-1:打码不是自动的)', () => {
  // **过滤注释行再匹配** —— 全文 grep 会把注释掉的调用也算命中,守卫恒真(纪律 ②′ 第 ③ 例,
  // 本文件 2026-08-17 证伪时实撞:注释掉 recordWagering 后守卫仍绿)
  const live = read(WALLET).split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.match(live, /await recordWagering\(tx, \{ tenantId: user\.tenantId/);
  assert.match(live, /await AnalyticsEvents\.betPlaced\(tx/);
  // 2026-09-15,T06:改调统一出口 `providerRoundSettled.emitProviderRoundSettled`
  // (`emitRoundSettled` 内部转调它,不再直接调 `AnalyticsEvents.roundSettled`)。
  assert.match(live, /await emitProviderRoundSettled\(tx, \{/); // 返佣/返水的口子
});

test('守卫:单笔上限在幂等短路之后,且命中后真的 throw(资金规则口径)', () => {
  const src = read(WALLET);
  const deduct = src.slice(src.indexOf('export async function ehDeduct'), src.indexOf('export async function ehWin'));
  assert.ok(deduct.length > 500, '锚点丢了:ehDeduct 段切不出来'); // 锚点自检(纪律 ②ᵃ)
  const idem = deduct.indexOf('findOwnTx');
  const limit = deduct.indexOf('overBetLimit');
  assert.ok(idem > 0 && limit > idem, '上限判定必须在幂等短路之后');
  assert.match(deduct, /if \(overBetLimit\(amount, maxBetCents\)\) \{\s*\n\s*throw/);
});

test('守卫:P2002 先查归属,绝不无条件当成功(每个动词各一处)', () => {
  const src = read(WALLET);
  const hits = src.match(/txRefConflictVerdict\(own\) === 'own'/g) ?? [];
  assert.ok(hits.length >= 3, `deduct/win/complete 各需一处归属判定,实际 ${hits.length}`);
  assert.ok(!/P2002'\)\s*\{\s*return/.test(src), '不许 P2002 直接 return 成功');
});

test('守卫:余额变动只经 postJournal,无裸 update 余额', () => {
  const src = read(WALLET);
  assert.match(src, /postJournal\(tx/);
  assert.ok(!/account\.update\([^)]*balance/.test(src), '发现绕过账本的余额直写');
});

// 2026-09-06(T10):`refreshtoken` 是名单里最后一个动词,摘掉之后 **`REJECTED_ACTIONS` 空了**。
//
// ⚠️ 这条守卫原来写的是「名单里必须逐个出现 refreshtoken / promowin / wallet」,判据是
// `src.includes("'refreshtoken'")` —— 而**摘掉之后那个字符串仍然在文件里**(注释里、
// switch 的 case 里都有)。也就是说:动词全部接完之后,这条守卫会**一声不吭地继续绿着**,
// 而它声称在守的那件事已经不存在了。正是纪律 ②ˣ 点名的形态(grep 能证明某个符号出现过,
// 永远证明不了它此刻指的是什么)。
//
// 改成钉**两件此刻真正承重的事**,各自独立:
//  ① 名单空了之后,`default` 分支仍然是可达的兜底(未知动词 → 906 + 计数);
//  ② 名单**不许**被塞回任何一个已实现的动词 —— 塞回去 = 那条真金路径整条被拒收。
test('守卫:拒收名单空了之后,未知动词仍走 default → 906 + 计数(这条分支没有变成死代码)', () => {
  const src = code(read(ROUTE));
  // `default` 的触发条件与 `REJECTED_ACTIONS` 无关 —— 它只看 action 在不在 switch 里。
  // 所以这条断言钉的是**分支本身还在、且还在做那两件事**。
  const tail = regionFrom(src, 'default: {', '} catch (e)', 'EliteHubz 路由 default 分支');
  // 2026-10-07:调用多了「是哪家游戏商」那两个参数(PO 定用预留金方式的游戏商先下架,得认得出是哪家)。
  // 这条守的是「default 仍然落计数」,不是参数写法 —— 所以只认调用本身;新参数的接线由
  // `test/providerUnsupported.test.ts`「两处记录点都把游戏商传进去」那条逐处钉。
  assert.match(tail, /await recordUnsupported\(ELITEHUBZ_PROVIDER, action[,)]/,
    'default 分支不再落计数 —— 对方打来我方没接的动词时零信号(盘点 #5 修过一次的形态)');
  assert.match(tail, /return envelope\(EhCode\.UNSUPPORTED,/,
    'default 分支不再回 906 —— 未知动词会被当成别的什么');
  // 名单本身留着(接下一家 / 对方放新动词时的登记位),但此刻可以是空的。
  assert.match(src, /const REJECTED_ACTIONS = new Set<string>\(\[\]\);/,
    'REJECTED_ACTIONS 被删掉或又填了东西 —— 两种都要人来看一眼:'
    + '删掉的话「明确不做」与「还没做」再也分不开,填了的话下面那条守卫会说是哪个动词');
});

test('守卫:已实现的五个动词一个都没被塞回拒收名单(逐个一条,不合并)', () => {
  const src = code(read(ROUTE));
  const m = /const REJECTED_ACTIONS = new Set<string>\(\[([^\]]*)\]\)/.exec(src);
  assert.ok(m, '找不到 REJECTED_ACTIONS 的声明 —— 守卫已失去目标');
  const verbs = [...m![1].matchAll(/'([a-z]+)'/g)].map((x) => x[1]);
  // 逐个一条,不合并成「都不在」—— 合并的话漏掉其中一个照样绿(纪律 ②⁷)。
  for (const done of ['refund', 'reopenround', 'wallet', 'promowin', 'refreshtoken']) {
    assert.ok(!verbs.includes(done), `\`${done}\` 又回到拒收名单 —— 那条路径会整条被拒收`);
  }
});

test('守卫:退款族两个动词真的接在路由上(名单摘掉了 ≠ 接上了)', () => {
  const src = read(ROUTE);
  // 逐个动词各一条,不合并 —— 合并成「至少有一个」的话,漏接其中一个照样绿,
  // 而漏接的表现是那个动词落进 default 分支回 906:玩家的钱退不回来,与改之前一模一样。
  assert.match(src, /case 'refund': \{ const r = await ehRefund\(body\);/,
    '/refund 从拒收名单摘掉了却没接上处理分支 —— 会落进 default 回 906');
  assert.match(src, /case 'reopenround': \{ const r = await ehReopenRound\(body\);/,
    '/reopenround 从拒收名单摘掉了却没接上处理分支');
});

test('守卫:路由验签在原文上、且不经 zod(IsTest 剥键教训)', () => {
  const src = read(ROUTE);
  assert.match(src, /await req\.text\(\)/);
  assert.ok(!src.includes('z.object'), '回调路由不许用 zod 预处理 —— 剥掉未声明键会让验签必败');
  const rawIdx = src.indexOf('req.text()');
  // 锚定**校验判断**那一行,不锚签名计算 —— envelope() 里也有同名调用,
  // 它在 req.text() 之前定义,indexOf 会先撞上它(锚点前缀课,这次差点栽在自己守卫里)。
  // 2026-09-06(T10):单把密钥的 `!== sign` 换成了双密钥的 `ehVerifySign(...)`,
  // 「没通过」那一行是 `if (keyHit === null)`。
  const verifyIdx = src.indexOf('if (keyHit === null)');
  assert.ok(rawIdx > 0 && verifyIdx > rawIdx, '验签判断必须在拿到原文之后、用原始 parse 结果');
  // 喂给验签的必须是**原始 parse 结果**(`body`),不是任何加工过的副本。
  assert.match(src, /ehVerifySign\(ehSortedQuery\(body\), ts, sign, \{/, '验签摊平的不是原始 parse 结果');
});

test('守卫:deduct 的预留/礼金类型被拒(演示批不做,静默收下=语义错进账本)', () => {
  const src = read(WALLET);
  assert.match(src, /if \(type !== 1\) throw new EhWalletError\(EhCode\.UNSUPPORTED/);
});

// ── 厅内二级筛选(2026-08-17 厂商×分类交叉)──────────────────────────────────

test('browseSlice:sub 与 hall 合取,词汇同源(prov:X / 分类 id)', async () => {
  const { browseSlice, subChipCounts, ALL_HALL } = await import('../src/lib/gameBrowseSpec');
  const G = (code: string, cat: string, vendor: string | null) => ({
    name: code, code, categoryId: cat,
    kind: (vendor ? 'provider' : 'inhouse') as 'provider' | 'inhouse',
    provider: vendor ?? 'inhouse',
  });
  const games = [
    G('a1', 'slots', 'PRGM'), G('a2', 'slots', 'PRGM'), G('a3', 'slots', 'REDT'),
    G('b1', 'crash', 'PRGM'), G('c1', 'crash', null), // 自研快开
  ];
  // 分类厅 + 厂商 sub:老虎机里只留 PRGM 的两款
  const r1 = browseSlice(games, { hall: 'slots', sub: 'prov:PRGM' });
  assert.deepEqual(r1.items.map((g) => g.code), ['a1', 'a2']);
  assert.equal(r1.total, 2);
  // 厂商厅 + 分类 sub:PRGM 里只留快开那一款
  const r2 = browseSlice(games, { hall: 'prov:PRGM', sub: 'crash' });
  assert.deepEqual(r2.items.map((g) => g.code), ['b1']);
  // sub 为空 = 不筛(与改造前完全一致)
  assert.equal(browseSlice(games, { hall: 'slots' }).total, 3);
  // 搜索时 hall 与 sub 都不参与(全站搜口径不被这次改动破坏)
  assert.equal(browseSlice(games, { hall: 'slots', sub: 'prov:PRGM', q: 'c1' }).total, 1);
  // 胶囊计数与网格同口径:分类厅里按厂商计数(自研不进胶囊)
  assert.deepEqual(subChipCounts(games, 'slots'), [
    { id: 'prov:PRGM', count: 2 }, { id: 'prov:REDT', count: 1 },
  ]);
  // 厂商厅里按分类计数
  assert.deepEqual(subChipCounts(games, 'prov:PRGM'), [
    { id: 'slots', count: 2 }, { id: 'crash', count: 1 },
  ]);
  // 「全部」厅也能按厂商切
  assert.equal(subChipCounts(games, ALL_HALL).length, 2);
});

test('守卫:sub 一路接通(接口透传 → 网格请求参数 → 重置 key)', () => {
  assert.match(read('src/app/api/games/browse/route.ts'), /sub: sp\.get\('sub'\)/);
  const grid = read('src/components/games/PagedGameGrid.tsx');
  assert.match(grid, /sub=\$\{encodeURIComponent\(sub\)\}/); // 请求真的带上了
  assert.match(grid, /JSON\.stringify\(\[hall, sub, q\]\)/);  // 换 sub = 换查询,整份重置
  // 胶囊由服务端算(hallPage → chipsOf → 纯层 subChipCounts),客户端不许自算计数
  assert.match(read('src/lib/gameBrowse.ts'), /subChipCounts\(games, hall\)/);
  // 换厅清空 sub —— 不清的话上一厅选的厂商会把新厅筛空
  assert.match(read('src/components/games/HallBrowser.tsx'), /setSub\(''\); \}, \[active\]\)/);
});

test('已提升为一级分类的供应商不再出现在厂商维度(单源 PROMOTED_VENDORS)', async () => {
  const { buildProviderList, PROMOTED_VENDORS } = await import('../src/app/games/providers');
  const { subChipCounts } = await import('../src/lib/gameBrowseSpec');
  assert.ok(PROMOTED_VENDORS.has('cryptogame'), 'cryptogame 已拍板提升(2026-08-17)');
  const games = [
    { name: 'a', code: 'a', categoryId: 'cryptoindex', kind: 'provider' as const, provider: 'cryptogame' },
    { name: 'b', code: 'b', categoryId: 'slots', kind: 'provider' as const, provider: 'PRGM' },
  ];
  // 厂商厅清单不含已提升者 —— 否则左树出现两个「加密指数」(同一入口一屏两处)
  assert.deepEqual(buildProviderList(games).map((p) => p.id), ['PRGM']);
  // 厅内厂商胶囊同样不含
  assert.deepEqual(subChipCounts(games, '__all__').map((c) => c.id), ['prov:PRGM']);
});

// ── 供应商提升为一级分类(2026-08-18,cryptogame → 加密指数)──────────────────

test('已提升供应商从厂商维度整体摘除(厅清单与胶囊,单源 PROMOTED_VENDORS)', async () => {
  const { buildProviderList, PROMOTED_VENDORS } = await import('../src/app/games/providers');
  const { subChipCounts } = await import('../src/lib/gameBrowseSpec');
  assert.ok(PROMOTED_VENDORS.has('cryptogame'), 'cryptogame 应在提升名单(用户 2026-08-17 拍板)');
  const games = [
    { name: 'a', code: 'cg:a', categoryId: 'cryptoindex', kind: 'provider' as const, provider: 'cryptogame' },
    { name: 'b', code: 'eh:PRGM_b', categoryId: 'slots', kind: 'provider' as const, provider: 'PRGM' },
  ];
  // 厂商厅清单:cryptogame 不出现(它已有自己的一级分类厅,再列 = 同一入口一屏两处)
  assert.deepEqual(buildProviderList(games).map((p) => p.id), ['PRGM']);
  // 厅内厂商胶囊:同样摘除
  assert.deepEqual(subChipCounts(games, '__all__').map((c) => c.id), ['prov:PRGM']);
});
