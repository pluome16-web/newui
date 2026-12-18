import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildRebateCategories, venueRateRow, countRebateRows, PLAYER_RULE_TEXT, type PlayerVenueInput, type CategoryMetaInput, type LiveTurnover } from '../src/lib/rebatePlayerView';
import { RULE_TEXT } from '../src/lib/venueOverviewSpec';
import { VENUE_RULES } from '../src/lib/venueSpec';
import { stripComments } from './providerLandings';
import type { RebateBlock } from '../src/lib/rebateVenueSpec';

// 玩家返水比例表(三层)的行为断言。PRD `2026-09-07-rebate-venue-split` §3.6;战役 T07。
//
// **喂真实数据形状真跑** —— 这一整块此前的守卫是 grep 源码(`gameVendorLevel` ⑩),
// 而 grep 证明不了「此刻列出来的到底是哪几行」(纪律 ②ˣ)。

const CATS: CategoryMetaInput[] = [
  { key: 'live', label: '♠ 真人', sortOrder: 0 },
  { key: 'egame', label: '🎰 电子', sortOrder: 10 },
  { key: 'lottery', label: '🎯 彩票', sortOrder: 50 },
];

const V = (over: Partial<PlayerVenueInput> & { key: string }): PlayerVenueInput => ({
  name: over.key, categoryKey: 'egame', rule: 'vendor', enabled: true, ...over,
});

// 返水第二期起比例表要说清次日场馆「今日已打」从哪来;这组用例不关心它,给「算了、今天都是 0」。
// 阶梯那几条把今日已打经实时汇总那一路喂进去(阶梯场馆一律次日结算)。
const LIVE0: LiveTurnover = { status: 'ok', byVenue: new Map() };

const MATRIX: RebateBlock = {
  mode: 'matrix',
  matrix: { pp_egame: { '0': 30, '1': 55 }, ag_live: { '0': 10, '1': 20 } },
};

// ── ① 行的来源:后台场馆表,一行不多一行不少 ────────────────────────────────
// PRD §3.6「列出来的行 = 后台场馆表里 `enabled` 且带该一级的行,不另算一套」。
// 这是盘点 #3 那个缺陷类在新模型下的样子:运营配了、计提照用,而玩家表里没有这一行。

test('① 启用的行**逐一**出现在玩家比例表里(多一行少一行都要能看出来)', () => {
  const venues = [
    V({ key: 'pp_egame', name: 'PP · 电子', categoryKey: 'egame' }),
    V({ key: 'ag_live', name: 'AG · 真人', categoryKey: 'live' }),
    V({ key: 'sub_hot', name: '热门精选', categoryKey: 'egame', rule: 'subcat' }),
  ];
  const cats = buildRebateCategories(venues, CATS, MATRIX, 0, new Map(), LIVE0);
  const keys = cats.flatMap((c) => c.venues.map((v) => v.venueKey)).sort();
  assert.deepEqual(keys, ['ag_live', 'pp_egame', 'sub_hot'],
    '玩家比例表的行与后台场馆表对不上 —— 运营配了费率、计提照用,而玩家看不到这一行');
  assert.equal(countRebateRows(cats), 3);
});

test('① 禁用的行不出现 —— 它已经不收新游戏了,列出来等于承诺一个不会发的比例', () => {
  const venues = [V({ key: 'a' }), V({ key: 'b', enabled: false })];
  const cats = buildRebateCategories(venues, CATS, MATRIX, 0, new Map(), LIVE0);
  assert.deepEqual(cats.flatMap((c) => c.venues.map((v) => v.venueKey)), ['a']);
});

test('① 没定过价的行**照样列出来**,但标成「不计提」而不是 0%', () => {
  // 「还没进价目表」与「比例是 0」在计提侧结果不同(前者一行都不建、连今日已打都不记),
  // 所以玩家侧也必须分得开。合并成 0% 的形态是玩家以为自己打的流水在算,只是比例低。
  const cats = buildRebateCategories([V({ key: 'nopricing' })], CATS, MATRIX, 0, new Map(), LIVE0);
  const row = cats[0].venues[0];
  assert.equal(row.priced, false, '没定价的行被当成定过价了');
  assert.equal(row.myRateBps, 0);
  const priced = buildRebateCategories([V({ key: 'pp_egame' })], CATS, MATRIX, 0, new Map(), LIVE0)[0].venues[0];
  assert.equal(priced.priced, true);
  assert.notEqual(priced.myRateBps, row.myRateBps, '定价与未定价两行的费率一样 —— 这组对照没有区分度');
});

// ── ② 零行的一级整个不显示(PO 2026-09-07 定的 Q6 子题)──────────────────────

test('② 一级下没有任何启用行时,那个一级**整个不出现**(不是显示「暂无返水」)', () => {
  const venues = [V({ key: 'pp_egame', categoryKey: 'egame' }), V({ key: 'x_live', categoryKey: 'live', enabled: false })];
  const cats = buildRebateCategories(venues, CATS, MATRIX, 0, new Map(), LIVE0);
  assert.deepEqual(cats.map((c) => c.categoryKey), ['egame'],
    '一级下一行都没有却还列了这个一级 —— 玩家会以为这个厅本该有返水而今天没有');
  // 一行都没有 → 一个一级都没有(而不是列出三个空组)。
  assert.deepEqual(buildRebateCategories([], CATS, MATRIX, 0, new Map(), LIVE0), []);
});

// ── ③ 排序与取名 ───────────────────────────────────────────────────────────

test('③ 一级按分类自己的 sortOrder 排(与玩家顶栏品类条同一个序)', () => {
  const venues = [V({ key: 'l', categoryKey: 'lottery' }), V({ key: 'e', categoryKey: 'egame' }), V({ key: 'v', categoryKey: 'live' })];
  const cats = buildRebateCategories(venues, CATS, MATRIX, 0, new Map(), LIVE0);
  assert.deepEqual(cats.map((c) => c.categoryKey), ['live', 'egame', 'lottery']);
  assert.deepEqual(cats.map((c) => c.categoryLabel), ['♠ 真人', '🎰 电子', '🎯 彩票']);
});

test('③ 认不出的一级 key 用 key 兜底并排在最后 —— 不许让那一组空着名字', () => {
  const cats = buildRebateCategories(
    [V({ key: 'a', categoryKey: 'egame' }), V({ key: 'b', categoryKey: 't_zzz' })], CATS, MATRIX, 0, new Map(), LIVE0,
  );
  assert.deepEqual(cats.map((c) => c.categoryKey), ['egame', 't_zzz']);
  assert.equal(cats[1].categoryLabel, 't_zzz');
});

test('③ 一级内部保持入参顺序 —— 与后台返水规则页的行序一致,两张表要并排看', () => {
  const venues = [V({ key: 'z' }), V({ key: 'a' }), V({ key: 'm' })];
  const cats = buildRebateCategories(venues, CATS, MATRIX, 0, new Map(), LIVE0);
  assert.deepEqual(cats[0].venues.map((v) => v.venueKey), ['z', 'a', 'm'],
    '在这里又排了一次序 —— 玩家页的行序会与后台那张表错开');
});

test('③ 成员规则的词按 PRD §3.6 给玩家(「厂商 / 自建分类 / 指定游戏」)', () => {
  const cats = buildRebateCategories(
    [V({ key: 'a', rule: 'vendor' }), V({ key: 'b', rule: 'subcat' }), V({ key: 'c', rule: 'games' })],
    CATS, MATRIX, 0, new Map(), LIVE0,
  );
  assert.deepEqual(cats[0].venues.map((v) => v.ruleLabel), ['厂商', '自建分类', '指定游戏']);
  // 每一种成员规则都要有词 —— 少一种的形态是那一行的标记是 `undefined`,页面上一片空白。
  for (const r of VENUE_RULES) assert.ok(PLAYER_RULE_TEXT[r], `成员规则「${r}」在玩家侧没有词`);
  // **与后台那份只允许差 `vendor` 一格**,而且那一格的理由写在 `PLAYER_RULE_TEXT` 上面。
  // 不钉这条的话,下次有人「顺手统一」会把两边合并,而合并的方向多半是把后台那句
  // 「类别 × 厂商」搬到玩家页上 —— 玩家不需要知道一行的唯一性口径。
  const differ = VENUE_RULES.filter((r) => PLAYER_RULE_TEXT[r] !== RULE_TEXT[r]);
  assert.deepEqual(differ, ['vendor'], '玩家侧与后台的成员规则用词差得比预期多/少 —— 差异要各自写明理由');
});

// ── ④ 矩阵:玩家自己等级那一格 ──────────────────────────────────────────────

test('④ 矩阵取**这个玩家等级**那一格,不是区间也不是第一格', () => {
  const at = (level: number) => buildRebateCategories([V({ key: 'pp_egame' })], CATS, MATRIX, level, new Map(), LIVE0)[0].venues[0].myRateBps;
  assert.equal(at(0), 30);
  assert.equal(at(1), 55);
  // 等级超出矩阵配的格数 → 0(与计提侧 `rebateRateBps` 同一个函数,这里只确认没有第二套兜底)。
  assert.equal(at(9), 0);
});

test('④ VIP 未开启的租户按 VIP0 取值(PRD §3.3 审查 #12)—— 调用方传 0,这里不许另判', () => {
  // 「VIP 关着按 0」是调用方(`vipView.rebateView`)的事;纯层只认传进来的 level。
  // 各判一遍的形态是两处对「VIP 关着算几级」有两种意见,而两处代码单看都对。
  assert.equal(buildRebateCategories([V({ key: 'pp_egame' })], CATS, MATRIX, 0, new Map(), LIVE0)[0].venues[0].myRateBps, 30);
});

// ── ⑤ 阶梯:按**当日该场馆**的有效投注定档 + 冲档进度 ────────────────────────

const TIERED: RebateBlock = {
  mode: 'tiered',
  tiers: {
    ag_live: [{ minCents: 100_000, bps: 10 }, { minCents: 1_000_000, bps: 20 }, { minCents: 10_000_000, bps: 30 }],
    ag_board: [{ minCents: 200_000, bps: 15 }],
  },
};

test('⑤ 当前档按今日在**这个场馆**已打定,不同场馆各落各档(PRD D-2)', () => {
  const venues = [V({ key: 'ag_live', categoryKey: 'live' }), V({ key: 'ag_board', categoryKey: 'live' })];
  const turnover = new Map([['ag_live', 1_500_000n], ['ag_board', 100_000n]]);
  const rows = buildRebateCategories(venues, CATS, TIERED, 0, new Map(), { status: 'ok', byVenue: turnover })[0].venues;
  assert.equal(rows[0].myRateBps, 20, 'AG 真人打到 $15,000 应落第二档');
  assert.equal(rows[1].myRateBps, 0, 'AG 棋牌只打到 $1,000,没够 $2,000 那一档 —— 两个场馆各算各的');
  assert.equal(rows[0].todayTurnoverCents, 1_500_000n);
});

test('⑤ 「再打多少到下一档」:门槛与差额都算得出,已在最高档时两个都是 null', () => {
  const one = (t: bigint) => buildRebateCategories([V({ key: 'ag_live', categoryKey: 'live' })], CATS, TIERED, 0, new Map(), { status: 'ok', byVenue: new Map([['ag_live', t]]) })[0].venues[0];
  const none = one(0n);
  assert.equal(none.nextTierMinCents, 100_000);
  assert.equal(none.toNextTierCents, 100_000n);
  const mid = one(1_500_000n);
  assert.equal(mid.nextTierMinCents, 10_000_000);
  assert.equal(mid.toNextTierCents, 8_500_000n, '差额算错了 —— 玩家会照着一个错的数去追打');
  const top = one(20_000_000n);
  assert.equal(top.nextTierMinCents, null);
  assert.equal(top.toNextTierCents, null, '已在最高档还说「再打 $0 到下一档」—— 那是一句废话');
  // 恰好踩在门槛上算**已达**(与 `rebateRateBps` 的 `>=` 同边界),下一档要往后指一格。
  const exact = one(1_000_000n);
  assert.equal(exact.myRateBps, 20);
  assert.equal(exact.nextTierMinCents, 10_000_000);
});

test('⑤ 档位按门槛升序给玩家,且**不许原地改配置里那个数组**', () => {
  const tiers = [{ minCents: 1_000_000, bps: 20 }, { minCents: 100_000, bps: 10 }];
  const block: RebateBlock = { mode: 'tiered', tiers: { v: tiers } };
  const row = venueRateRow(V({ key: 'v' }), block, 0, 0n);
  assert.deepEqual(row.tiers?.map((t) => t.minCents), [100_000, 1_000_000], '档位没有按门槛升序给出去');
  assert.deepEqual(tiers.map((t) => t.minCents), [1_000_000, 100_000],
    '原地 sort 了配置里那个数组 —— 那是缓存里的同一个对象,会被这次渲染改掉');
});

test('⑤ 阶梯模式下结算方式恒为日结(取值层那条口径,这里不许有第二套)', () => {
  const block: RebateBlock = { mode: 'tiered', settleMode: { v: 'realtime' }, tiers: { v: [{ minCents: 0, bps: 10 }] } };
  assert.equal(venueRateRow(V({ key: 'v' }), block, 0, 0n).mode, 'daily');
  // 未定价的行同样走取值层,不在这里另判一次 `block.mode`。
  const unpriced = venueRateRow(V({ key: 'other' }), block, 0, 0n);
  assert.equal(unpriced.pricing, 'tiered');
  assert.equal(unpriced.mode, 'daily');
});

// ── ⑥ 接线:玩家页与 360 抽屉念的是这一份,不是各算各的 ──────────────────────
// 纯层断言证明不了「显示出去的就是它的返回值」(纪律 ②⁗)。

const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('⑥ 比例表的行由 `listVenues` + `buildRebateCategories` 产出 —— 不再按层枚举', () => {
  const view = read('src/lib/vipView.ts');
  assert.match(view, /listVenues\(tenant\.id\)/, 'vipView 不再从场馆表取行 —— 行的来源又变成第二套了');
  // 2026-09-11 返水第二期:多了「今日已打」的两路来源(已结算的行 + 次日场馆的实时汇总)。
  // **按前缀匹配,不钉死整个参数表**(远端那条线的做法,理由照抄)—— 原来钉的是逐字相同的
  // 参数表,于是批 4b 往后面加一个「活动加成」入参时它就红了,而那是一次完全正确的改动。
  // 守卫红在正确的代码上比不扫更糟,它会被人关掉(纪律 ②ᵈ)。
  // ⚠️ 2026-09-12 汇流:前缀里的实参名按合并后的真实代码写(`figures.todayTurnover, live`)——
  // 两条线各改过这一条断言,一边只认 `todayTurnover`、一边钉死到 `live)` 收尾;
  // 承重的那半两边一致且没变:**行必须由场馆表喂进纯层装配**。
  assert.match(view, /buildRebateCategories\(venues, categories, block, level, figures\.todayTurnover, live[,)]/,
    'vipView 没有把场馆表喂进纯层装配 —— 那它显示的就不是这份被单测钉住的东西');
  // 批 4b:玩家页显示的比例必须**与计提读同一个加成** —— 各读各的形态正是 PRD §3.3
  // 点名的那一个:页面按原价显示、到账按加成算,玩家看到 0.5% 而收到 0.75%。
  // 同上:钉「取了加成」,不钉某个取数函数的名字(两个口走同一份合并规则)。
  assert.match(view, /activeBoost(Bps|Of)\(tenant\.id, user\.id, 'rebate'\)/,
    'vipView 没取活动加成 —— 加成期内玩家页显示的比例会比实际到账低');
  // 汇流后加成是装配的**第 7 个**入参(`live` 之后),所以锚从 `todayTurnover,` 换成 `live,`;
  // 钉的事情没变:取到的加成真的喂进了装配,而不是取了放着。
  assert.match(view, /live, boost\?\.boostBps \?\? 0\)/, '取了加成却没喂进装配');
  // 批 4b 第四段:玩家还要看得见「还剩多少额度」。**措辞由纯层给** ——
  // 页面自己拼一句的形态是同一笔加成在玩家页与后台说两套数。
  assert.match(view, /rebateBoostNote: boost \? boostPlayerLine\(boost, new Date\(\)\) : null/,
    '玩家返水页没有「加成中,还剩 $X」那一行 —— 他不知道还能多拿多少,某天悄悄没了会以为平台调低了比例');
  // 旧模型的五层枚举与默认层**不许回来**(它们正是本战役拆掉的东西)。
  // ⚠️ 负向断言先去注释:本文件的说明里就写着 `resolveRebate` 这个名字,
  //    不滤掉的话守卫会被自己的注释喂饱(纪律 ②ʸ)。
  const code = stripComments(view);
  assert.doesNotMatch(code, /rebateRowKeys|planeKeysOfRow|resolveRebate|gamesWithOwnRebate/,
    'vipView 又走回按层枚举 / 五层解析了 —— 玩家看到的行会与后台场馆表对不上');
  assert.doesNotMatch(code, /groupKey: 'default'|'其他'/,
    '默认层的兜底行回来了 —— 新模型没有默认行,归不到场馆就是不返水');
});

test('⑥ 360 抽屉逐行照抄这份三层表,一个数都不自己算', () => {
  const lib = read('src/lib/adminPlayerRewards.ts');
  assert.match(lib, /vip\.rebateCategories\.flatMap/,
    '后台奖励分块不再念玩家那份三层表 —— 客服说的费率会与玩家页上的对不上');
  assert.match(lib, /accrualStopped: vip\.rebateAccrualStopped/,
    '「已停止计提」又自己判了一次 —— 它必须与玩家页读同一个字段(PRD D-1)');
});

test('⑥ 玩家页真的渲染了三层 + 未定价那一档', () => {
  const shared = read('src/app/(promo)/vip/shared.tsx');
  assert.match(shared, /view\.rebateCategories/, '比例表没有消费 rebateCategories');
  // 2026-09-11 返水页改版:比例表改成「选一个类别、铺它的场馆」,不再一次铺全部类别;
  // 原判定钉的是 `c.venues.map`(把每个类别都铺开),改成钉「当前类别的场馆行真的被铺出来」。
  // 2026-09-11 返水第二期:阶梯模式先按冲档远近排再筛(PRD §3.4,PO D-3 = A),两种模式铺的都还是
  // 「当前类别的场馆行」。判据不变,顺手把「阶梯要排序」一起钉上。
  assert.match(shared, /\(view\.rebatePricing === 'tiered' \? sortTieredVenues\(cur\.venues\) : cur\.venues\)\.filter\(\(v\) => v\.priced\)/,
    '比例表没有铺第二层(场馆行)—— 三层只做了两层(或阶梯模式没按冲档远近排)');
  assert.match(shared, /priced\.map\(\(v\) => <VenueRateCard/, '当前类别的场馆行没有被渲染成卡片');
  assert.match(shared, /暂无返水/, '未定价的行没有说法 —— 玩家看到一张空卡片,不知道是没配还是 0%');
  assert.match(shared, /再打 /, '「再打多少到下一档」没渲染 —— PRD §3.6 点名要的三样只做了两样');
  // 金额一律走共享格式化函数(玩家端规范:页面不许自己拼 `$`)。
  const noTemplates = shared.replace(/`[^`]*`/g, '');
  assert.doesNotMatch(noTemplates, /\$\{/, '比例表里自己拼了美元号 —— 金额只走 money.formatUsdCents');
});
