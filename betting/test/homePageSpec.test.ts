import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildHomeFloors, guestHeadline, categoryCards, hallsSummary, balanceCells, coverOf, GUEST_PLAIN,
  HOME_FEATURED_CAP, HOME_GAME_CAP, HOME_HOT_CAP, HOME_HOT_MIN, HOME_RECENT_CAP,
  type FloorGame, type HomePromoInput,
} from '../src/lib/homePageSpec';
import { applyCategoryOverrides, type CategoryRow } from '../src/lib/categoryOverrides';
import { mergeVendorDefs, type VendorOverride } from '../src/app/games/providers';

// 亚洲版首页的判定层(PRD docs/prd/2026-09-20-asia-home.md §8「纯层单测」)。
// 这些判定改坏了都不报错:楼层少一个厅、未登录首屏写了没人发的金额、租户关了签到还留一格 ——
// 全在这里用真实数据形状跑一遍。

type G = FloorGame & { name: string };
let n = 0;
const game = (over: Partial<G> & { categoryId: string }): G => ({
  code: `g${++n}`, name: `游戏${n}`, kind: 'provider', provider: 'JILI',
  categoryLabel: over.categoryId, categorySort: 0, ...over,
});
const cat = (id: string, sort: number, label = id) => ({ categoryId: id, categoryLabel: label, categorySort: sort });
const noOv: VendorOverride[] = [];

// ── ① 楼层 ─────────────────────────────────────────────────────────────────

test('一个游戏都没有 → 空态标记 no-games(整块换成说明,不留空白)', () => {
  assert.deepEqual(buildHomeFloors({ games: [], homeHiddenIds: new Set(), vendorOverrides: noOv, tenantImages: {} }),
    { floors: [], empty: 'no-games' });
});

test('每个厅都被运营从首页拿掉 → all-hidden(与「没上架」是两种说明)', () => {
  const games = [game({ ...cat('a', 1) }), game({ ...cat('b', 2) })];
  const r = buildHomeFloors({ games, homeHiddenIds: new Set(['a', 'b']), vendorOverrides: noOv, tenantImages: {} });
  assert.equal(r.empty, 'all-hidden');
  assert.deepEqual(r.floors, []);
});

test('楼层顺序 = 分类排序(不按款数 / 热度),隐藏只拿掉被点名的那一个厅', () => {
  const games = [
    game({ ...cat('slots', 20) }), game({ ...cat('slots', 20) }), game({ ...cat('slots', 20) }),
    game({ ...cat('live', 10) }),
    game({ ...cat('fish', 30) }),
  ];
  const all = buildHomeFloors({ games, homeHiddenIds: new Set(), vendorOverrides: noOv, tenantImages: {} });
  assert.deepEqual(all.floors.map((f) => f.id), ['live', 'slots', 'fish'], '顺序要跟分类排序走,slots 款数最多也不能排第一');
  const hid = buildHomeFloors({ games, homeHiddenIds: new Set(['slots']), vendorOverrides: noOv, tenantImages: {} });
  assert.deepEqual(hid.floors.map((f) => f.id), ['live', 'fish']);
  assert.equal(hid.empty, null);
});

test('展示单位由数据推出来:有厂商 → 厂商卡;自研厅 / 已提升为一级的 cryptogame 没有厂商可列 → 游戏卡', () => {
  const games = [
    game({ ...cat('egame', 1), provider: 'JILI' }),
    game({ ...cat('lottery', 2), kind: 'inhouse', provider: 'inhouse' }),
    game({ ...cat('crypto', 3), provider: 'cryptogame' }),
  ];
  const f = buildHomeFloors({ games, homeHiddenIds: new Set(), vendorOverrides: noOv, tenantImages: {} }).floors;
  assert.equal(f.find((x) => x.id === 'egame')!.unit, 'vendor');
  assert.equal(f.find((x) => x.id === 'lottery')!.unit, 'game');
  assert.equal(f.find((x) => x.id === 'crypto')!.unit, 'game', 'cryptogame 是一级分类,厂商维度要把它摘掉(PROMOTED_VENDORS)');
  assert.deepEqual(f.find((x) => x.id === 'lottery')!.vendors, []);
});

test('厂商卡的计数是「这家在这个厅里的款数」,total 是整厅款数', () => {
  const games = [
    game({ ...cat('egame', 1), provider: 'JILI' }), game({ ...cat('egame', 1), provider: 'JILI' }),
    game({ ...cat('egame', 1), provider: 'REDT' }),
    game({ ...cat('fish', 2), provider: 'JILI' }), // 别的厅里的 JILI 不能算进电子厅
  ];
  const egame = buildHomeFloors({ games, homeHiddenIds: new Set(), vendorOverrides: noOv, tenantImages: {} })
    .floors.find((f) => f.id === 'egame')!;
  assert.equal(egame.total, 3);
  assert.deepEqual(Object.fromEntries(egame.vendors.map((v) => [v.id, v.count])), { JILI: 2, REDT: 1 });
});

test('厂商显示名 / 排序 / 平台隐藏与厅内胶囊同一份合并;隐藏的厂商不出卡,全被隐藏则退成游戏卡', () => {
  const games = [game({ ...cat('egame', 1), provider: 'JILI' }), game({ ...cat('egame', 1), provider: 'REDT' })];
  const ov: VendorOverride[] = [
    { vendorKey: 'JILI', label: '大 JILI', sortOrder: 1, hidden: false },
    { vendorKey: 'REDT', label: null, sortOrder: null, hidden: true },
  ];
  const f = buildHomeFloors({ games, homeHiddenIds: new Set(), vendorOverrides: ov, tenantImages: {} }).floors[0];
  assert.deepEqual(f.vendors.map((v) => [v.id, v.label]), [['JILI', '大 JILI']]);
  // 与 mergeVendorDefs 直接算的一致(同一份合并,不是各算一遍)
  assert.deepEqual(mergeVendorDefs(['JILI', 'REDT'], ov).map((d) => d.id), ['JILI']);

  const ovAll = ov.map((o) => ({ ...o, hidden: true }));
  const g2 = buildHomeFloors({ games, homeHiddenIds: new Set(), vendorOverrides: ovAll, tenantImages: {} }).floors[0];
  assert.equal(g2.unit, 'game', '厂商全被平台隐藏 → 没有厂商可列,退成游戏卡而不是空一排');
  assert.equal(g2.games.length, 2);
});

test('厂商图只有租户自传一档且**按分类各传各的**:同一家厂商在两个分类里互不相干;没传 null(内置封面);两个租户互不串', () => {
  // JILI 同时出现在电子(egame)和捕鱼(fish)两个分类里
  const games = [
    game({ ...cat('egame', 1), provider: 'JILI' }), game({ ...cat('egame', 1), provider: 'REDT' }),
    game({ ...cat('fish', 2), provider: 'JILI' }),
  ];
  const imgs = (tenantImages: Record<string, Record<string, string>>) => Object.fromEntries(
    buildHomeFloors({ games, homeHiddenIds: new Set(), vendorOverrides: noOv, tenantImages }).floors
      .map((f) => [f.id, Object.fromEntries(f.vendors.map((v) => [v.id, v.heroImageId]))]));

  // 只在电子分类下给 JILI 传了图:捕鱼分类下的 JILI 不受影响(这就是 PO 要的「每个分类下单独上传」)
  assert.deepEqual(imgs({ egame: { JILI: 'egame-jili' } }), { egame: { JILI: 'egame-jili', REDT: null }, fish: { JILI: null } });
  // 两个分类各传各的,互不覆盖
  assert.deepEqual(imgs({ egame: { JILI: 'a' }, fish: { JILI: 'b' } }), { egame: { JILI: 'a', REDT: null }, fish: { JILI: 'b' } });
  // 另一个租户一张没传:全是 null
  assert.deepEqual(imgs({}), { egame: { JILI: null, REDT: null }, fish: { JILI: null } });
  // 没传图的厂商都带内置封面(渐变 + 图案),首页不会开洞
  const f = buildHomeFloors({ games, homeHiddenIds: new Set(), vendorOverrides: noOv, tenantImages: {} }).floors[0];
  assert.ok(f.vendors.every((v) => v.art.from && v.art.to && v.art.glyph));
});

test('主推:排在厂商前(vendor 单位放 games 里)、按序号升序、没序号的排后、封顶', () => {
  const list = [
    game({ ...cat('egame', 1), provider: 'JILI', homeFeatured: true, homeFeaturedSort: 5, name: 'E' }),
    game({ ...cat('egame', 1), provider: 'JILI', homeFeatured: true, homeFeaturedSort: 1, name: 'B' }),
    game({ ...cat('egame', 1), provider: 'JILI', homeFeatured: true, homeFeaturedSort: null, name: 'A' }),
    game({ ...cat('egame', 1), provider: 'JILI', homeFeatured: true, homeFeaturedSort: 3, name: 'C' }),
    game({ ...cat('egame', 1), provider: 'JILI', homeFeatured: true, homeFeaturedSort: 2, name: 'D' }),
    game({ ...cat('egame', 1), provider: 'JILI', name: '没勾' }),
  ];
  const f = buildHomeFloors({ games: list, homeHiddenIds: new Set(), vendorOverrides: noOv, tenantImages: {} }).floors[0];
  assert.equal(f.unit, 'vendor');
  assert.deepEqual(f.games.map((g) => g.name), ['B', 'D', 'C', 'E'], '序号 1,2,3,5;没序号的 A 排在后面被封顶挤掉');
  assert.equal(f.games.length, HOME_FEATURED_CAP);
  assert.ok(f.games.every((g) => g.name !== '没勾'), '没勾主推的游戏不进 vendor 单位的推荐位(不做自动兜底)');
});

test('游戏卡单位:主推在前、其余按目录序补齐、橱窗封顶', () => {
  const list = [
    ...Array.from({ length: 15 }, (_, i) => game({ ...cat('lottery', 1), kind: 'inhouse', provider: 'inhouse', name: `普${i}` })),
    game({ ...cat('lottery', 1), kind: 'inhouse', provider: 'inhouse', name: '主推', homeFeatured: true, homeFeaturedSort: 0 }),
  ];
  const f = buildHomeFloors({ games: list, homeHiddenIds: new Set(), vendorOverrides: noOv, tenantImages: {} }).floors[0];
  assert.equal(f.unit, 'game');
  assert.equal(f.games[0].name, '主推');
  assert.equal(f.games.length, HOME_GAME_CAP);
  assert.equal(f.total, 16, 'total 是整厅款数(「全部 N 款」),不是橱窗里那几款');
});

test('homeHidden 与整站隐藏是两件事:自建分类也认 homeHidden,且它不进 hiddenIds', () => {
  const now = new Date(0);
  const rows: CategoryRow[] = [
    { id: 'plat', tenantId: null, key: 'egame', label: '电子', sortOrder: 1, createdAt: now },
    { id: 'own', tenantId: 't1', key: 'x', label: '自建', sortOrder: 2, createdAt: now },
  ];
  const r = applyCategoryOverrides(rows, [
    { categoryId: 'plat', label: null, sortOrder: null, hidden: false, homeHidden: true },
    { categoryId: 'own', label: '偷偷改名', sortOrder: 99, hidden: true, homeHidden: true },
    { categoryId: 'ghost', label: null, sortOrder: null, hidden: false, homeHidden: true },
  ]);
  assert.deepEqual([...r.homeHiddenIds].sort(), ['own', 'plat'], '平台分类与自建分类都认;指向不存在分类的行不产生效果');
  assert.deepEqual([...r.hiddenIds], [], '首页隐藏绝不能变成整站隐藏');
  // 自建分类的名字 / 排序 / 整站隐藏仍然不吃覆盖(口径①没被顺手放宽)
  assert.equal(r.categories.find((c) => c.id === 'own')!.label, '自建');
  assert.equal(r.categories.find((c) => c.id === 'own')!.sortOrder, 2);
});

// ── ② 未登录首屏 ──────────────────────────────────────────────────────────

type PromoOver = Omit<Partial<HomePromoInput>, 'terms'> & { terms?: Partial<HomePromoInput['terms']> };
const promo = (over: PromoOver): HomePromoInput => ({
  id: `p${++n}`, kind: 'deposit', name: '首存加赠', description: null, state: 'available',
  ...over,
  terms: { percent: null, maxBonusCents: null, wageringMultiplier: null, tiers: null, ladderPercents: null, boostBps: null, ...over.terms },
});

test('未登录首屏:一条活动都没配 → 不许诺金额的话(整句里没有数字也没有 $)', () => {
  const h = guestHeadline([]);
  assert.equal(h, GUEST_PLAIN);
  assert.equal(h.kind, 'plain');
  assert.doesNotMatch(`${h.title}${h.sub}`, /[$\d%]/, '兜底话术里出现了数字 / 金额 / 百分比 —— 那是许诺');
});

test('未登录首屏:有真活动就把真数抬上来,副行只拼这条活动真有的字段', () => {
  const h = guestHeadline([promo({ terms: { percent: 100, maxBonusCents: '50000', wageringMultiplier: 1 } })]);
  assert.deepEqual(h, { kind: 'promo', title: '首存加赠', big: '100%', sub: '最高 $500.00 · 1 倍打码' });
  const bare = guestHeadline([promo({ terms: { percent: 20 } })]);
  assert.deepEqual(bare, { kind: 'promo', title: '首存加赠', big: '20%', sub: null }, '缺上限 / 打码就少那一段,绝不补默认值');
  const fixed = guestHeadline([promo({ terms: { maxBonusCents: '1000' } })]);
  assert.equal(fixed.kind === 'promo' && fixed.big, '$10.00');
});

test('未登录首屏:只认充值类、玩家真能参与的;阶梯 / 第 N 次 说不清一个数,不抬数字', () => {
  assert.equal(guestHeadline([promo({ kind: 'bet', terms: { percent: 5 } })]), GUEST_PLAIN, '投注送不是「注册 / 首存」话术');
  assert.equal(guestHeadline([promo({ state: 'ended', terms: { percent: 100 } })]), GUEST_PLAIN, '已结束的活动不许抬');
  assert.equal(guestHeadline([promo({ terms: { percent: 100, tiers: [{}] } })]), GUEST_PLAIN);
  assert.equal(guestHeadline([promo({ terms: { ladderPercents: [100, 50] } })]), GUEST_PLAIN);
  // 前面那条说不清的不能挡住后面那条能说清的
  const h = guestHeadline([promo({ terms: { tiers: [{}] } }), promo({ name: '第二条', terms: { percent: 30 } })]);
  assert.equal(h.kind === 'promo' && h.title, '第二条');
});

// ── PO 2026-09-20 追加:热门 / 最近玩过 两个虚拟楼层 ─────────────────────────

const noCat = { homeHiddenIds: new Set<string>(), vendorOverrides: noOv, tenantImages: {} };
const named = (name: string, over: Partial<G> & { categoryId: string }) => game({ ...over, name, code: `c-${name}` });

test('热门:没传热度榜 = 不出这一层;传了空榜 + 没有主推 = 也不出(不造一块空标题)', () => {
  const plain = [named('a', cat('egame', 1)), named('b', cat('egame', 1))];
  assert.deepEqual(buildHomeFloors({ games: plain, ...noCat, hotCodes: [] }).floors.map((f) => f.kind), ['category'], '空榜且没有主推可补 → 整层不渲染');
  // 有主推可补的目录:没传榜 = 调用方没去取热度榜,不出;传了空榜 = 榜上没人,由主推补位才出
  const withFeatured = [named('a', { ...cat('egame', 1), homeFeatured: true }), named('b', cat('egame', 1))];
  assert.deepEqual(buildHomeFloors({ games: withFeatured, ...noCat }).floors.map((f) => f.kind), ['category'], '没去取榜单就不出热门(哪怕有主推)');
  assert.deepEqual(buildHomeFloors({ games: withFeatured, ...noCat, hotCodes: [] }).floors.map((f) => f.kind), ['hot', 'category'], '空榜 + 有主推 → 主推补位出热门');
});

test('热门:按榜单顺序、前三名挂 TOP 角标、封顶;目录里没有的 code 跳过', () => {
  const games = Array.from({ length: 12 }, (_, i) => named(`g${i}`, cat('egame', 1)));
  const codes = ['c-ghost', ...games.map((g) => g.code)]; // 榜单里混进一个已下架的
  const hot = buildHomeFloors({ games, ...noCat, hotCodes: codes }).floors[0];
  assert.equal(hot.kind, 'hot');
  assert.equal(hot.id, 'hot');
  assert.equal(hot.iconKey, 'hot');
  assert.equal(hot.games.length, HOME_HOT_CAP);
  assert.deepEqual(hot.games.slice(0, 3).map((g) => g.name), ['g0', 'g1', 'g2'], '榜单第一名是 g0(ghost 不在目录里,不占名次)');
  assert.deepEqual(hot.badges, { 'c-g0': 'TOP1', 'c-g1': 'TOP2', 'c-g2': 'TOP3' });
  assert.equal(hot.href, '/games');
  assert.equal(hot.total, 12, '「全部 N 款」是整个目录的款数');
});

test('热门:遮罩(维护中)的游戏不上榜;被运营从首页拿掉的厅里的游戏也不上榜', () => {
  const games = [
    named('ok', cat('egame', 1)),
    named('维护', { ...cat('egame', 1), maskLabel: '维护中' }),
    named('隐厅', cat('hidden', 2)),
  ];
  const hot = buildHomeFloors({
    games, ...noCat, homeHiddenIds: new Set(['hidden']), hotCodes: ['c-维护', 'c-隐厅', 'c-ok'],
  }).floors.find((f) => f.kind === 'hot')!;
  assert.deepEqual(hot.games.map((g) => g.name), ['ok']);
});

test('热门:榜上不足 HOME_HOT_MIN 款时用主推补位 —— 补位卡写「主推」、不挂 TOP,榜上的排前面', () => {
  const games = [
    named('热1', cat('egame', 1)), named('热2', cat('egame', 1)),
    ...Array.from({ length: 6 }, (_, i) => named(`推${i}`, { ...cat('egame', 1), homeFeatured: true, homeFeaturedSort: i })),
  ];
  const hot = buildHomeFloors({ games, ...noCat, hotCodes: ['c-热1', 'c-热2'] }).floors[0];
  assert.equal(hot.games.length, HOME_HOT_MIN, '补到最低款数为止,不多补');
  assert.deepEqual(hot.games.slice(0, 2).map((g) => g.name), ['热1', '热2'], '有真热度的排前面');
  assert.deepEqual(Object.keys(hot.badges).sort(), ['c-热1', 'c-热2'], 'TOP 角标只给真上榜的,补位的不冒充热度');
  assert.deepEqual(hot.games.slice(2).map((g) => g.name), ['推0', '推1', '推2', '推3'], '补位按主推序号排在真热度后面');
  // 勘误(2026-09-20 晚 PO 定):卡片上的「主推」小字已删除(`notes` 随之不存在),补位卡靠「没有 TOP 角标」与真热度区分
  assert.ok(!('notes' in hot), '楼层上又出现了 notes(游戏卡名字下面的小字已按 PO 要求删除)');
  // 榜单本身够多就不补位
  const many = Array.from({ length: HOME_HOT_MIN }, (_, i) => named(`满${i}`, cat('egame', 1)));
  const full = buildHomeFloors({ games: [...many, ...games], ...noCat, hotCodes: many.map((g) => g.code) }).floors[0];
  assert.deepEqual(full.games.map((g) => g.name), many.map((g) => g.name), '榜单够了就不掺主推');
});

test('最近玩过:按传入顺序(已是最近在前)、已下架的跳过、同一款只出一次、封顶(「多久前」小字已按 PO 2026-09-20 晚要求删除)', () => {
  const games = Array.from({ length: 12 }, (_, i) => named(`g${i}`, cat('egame', 1)));
  // 重复项必须排在**封顶之前**(封顶 8 个):排在后面的话循环在到达它之前就结束了,去重那一行根本没被走到(证伪时抓到过)
  const recent = [{ code: 'c-gone' }, { code: games[0].code }, ...games.map((g) => ({ code: g.code }))];
  const f = buildHomeFloors({ games, ...noCat, recent }).floors[0];
  assert.equal(f.kind, 'recent');
  assert.equal(f.iconKey, 'recent');
  assert.equal(f.href, null, '最近玩过没有「全部」页');
  assert.equal(f.games.length, HOME_RECENT_CAP);
  assert.deepEqual(f.games.slice(0, 2).map((g) => g.name), ['g0', 'g1']);
  assert.equal(new Set(f.games.map((g) => g.code)).size, f.games.length, '同一款游戏在「最近玩过」里出现了两次');
  assert.deepEqual(buildHomeFloors({ games, ...noCat, recent: [] }).floors.map((f) => f.kind), ['category'], '没有记录 = 整层不渲染');
});

test('楼层顺序:最近玩过 → 热门 → 各分类;虚拟楼层出得来时,即便所有分类都被首页拿掉也不算空', () => {
  const games = [named('a', cat('egame', 1)), named('b', cat('live', 2))];
  const r = buildHomeFloors({ games, ...noCat, hotCodes: ['c-a'], recent: [{ code: 'c-b' }] });
  assert.deepEqual(r.floors.map((f) => f.kind), ['recent', 'hot', 'category', 'category']);
  const hid = buildHomeFloors({ games, ...noCat, homeHiddenIds: new Set(['egame', 'live']), hotCodes: [], recent: [{ code: 'c-b' }] });
  assert.deepEqual(hid.floors.map((f) => f.kind), ['recent']);
  assert.equal(hid.empty, null);
  const none = buildHomeFloors({ games, ...noCat, homeHiddenIds: new Set(['egame', 'live']), hotCodes: [] });
  assert.equal(none.empty, 'all-hidden');
});

test('分类楼层带图标键(内置分类的稳定 key;自建分类没有 key → null),厂商卡带内置封面', () => {
  const games = [named('a', { ...cat('c1', 1), provider: 'JILI' }), named('b', { ...cat('c2', 2), provider: 'ZZZ' })];
  const r = buildHomeFloors({ games, ...noCat, categoryKeys: { c1: 'egame' } });
  assert.deepEqual(r.floors.map((f) => f.iconKey), ['egame', null]);
  for (const f of r.floors) for (const v of f.vendors) {
    assert.ok(v.art.from && v.art.to && v.art.glyph, `${v.id} 没有内置封面 —— 没传图的厂商会在首页开一个洞`);
  }
  // 没登记的厂商也有封面(按 key 散列兜底),且同一个 key 永远是同一套
  const again = buildHomeFloors({ games, ...noCat }).floors[1].vendors[0].art;
  assert.deepEqual(again, r.floors[1].vendors[0].art);
});

// ── 手机首页(2026-09-20 晚,照设计稿):游戏一级分类卡片 + 四个按钮 ──────────────────────────────────────

test('分类卡片:只取分类楼层(没有「最近玩过 / 热门」),顺序 = 楼层顺序;≥3 个厅时 大 → 横 → 横 → 小…', () => {
  const games = ['a', 'b', 'c', 'd', 'e'].map((id, i) => named(id, { ...cat(id, i + 1) }));
  const floors = buildHomeFloors({
    games, ...noCat, hotCodes: [games[0].code], recent: [{ code: games[1].code }],
    categoryKeys: { a: 'live', b: 'lottery' },
  }).floors;
  assert.deepEqual(floors.map((f) => f.kind).slice(0, 2), ['recent', 'hot'], '前置:楼层里确有两个虚拟楼层,否则下面的过滤断言是空转');
  const cards = categoryCards(floors);
  assert.deepEqual(cards.map((c) => c.id), ['a', 'b', 'c', 'd', 'e'], '虚拟楼层混进了分类卡片,或顺序不是楼层顺序');
  assert.deepEqual(cards.map((c) => c.size), ['big', 'wide', 'wide', 'small', 'small']);
  assert.deepEqual(cards.map((c) => c.iconKey), ['live', 'lottery', null, null, null], '插画键要原样搬楼层的稳定 key(自建分类为 null)');
  assert.ok(cards.every((c) => c.href === `/games/category/${c.id}` && c.total >= 1), '落点必须是分类页、款数是该厅全量');
});

test('分类卡片:被运营从首页拿掉的厅没有卡(与楼层同一个开关);不足 3 个厅时全是横卡', () => {
  const games = ['a', 'b', 'c'].map((id, i) => named(id, { ...cat(id, i + 1) }));
  const all = categoryCards(buildHomeFloors({ games, ...noCat }).floors);
  assert.deepEqual(all.map((c) => c.size), ['big', 'wide', 'wide']);
  const hiddenB = categoryCards(buildHomeFloors({ games, ...noCat, homeHiddenIds: new Set(['b']) }).floors);
  assert.deepEqual(hiddenB.map((c) => c.id), ['a', 'c'], '被首页隐藏的厅还在分类卡片里');
  // 版面不留天窗的两个特例(2026-09-21 NFGG):
  //  · 2 个厅 → 两张都是横卡。给「大卡 + 横卡」的话大卡跨两行、右下角空一格,那正是天窗;
  //  · 1 个厅 → 那一张仍是 `big`,组件按 `data-n="1"` 把它铺满整行(设计稿 `.cats[data-n="1"]`)。
  assert.deepEqual(hiddenB.map((c) => c.size), ['wide', 'wide'], '只剩 2 个厅时不该有「大卡」(右下角会空一格)');
  assert.deepEqual(categoryCards(buildHomeFloors({ games: [games[0]], ...noCat }).floors).map((c) => c.size), ['big'], '只剩 1 个厅时应是大卡铺满整行');
  assert.deepEqual(categoryCards([]), []);
});

test('分类瓷砖底图:只有三张大块吃 coverUrl,84px 小块恒为 null(图缩到 84px 只剩一团色块)', () => {
  const games = Array.from({ length: 5 }, (_, i) => named(`c${i}`, { ...cat(`c${i}`, i + 1), imageUrl: `/img/${i}` }));
  const cards = categoryCards(buildHomeFloors({ games, ...noCat }).floors);
  assert.deepEqual(cards.map((c) => c.size), ['big', 'wide', 'wide', 'small', 'small']);
  assert.deepEqual(cards.map((c) => c.coverUrl !== null), [true, true, true, false, false], '小块又吃底图了,或者大块没有底图');
});

test('封面按热度挑:榜上有这个厅的游戏就用最热那款的封面;榜上没有回落到本厅第一款有图的;遮罩中的不当门面', () => {
  const g = (code: string, imageUrl: string | null, maskLabel?: string) => ({ code, imageUrl, maskLabel: maskLabel ?? null } as FloorGame);
  const rank = new Map([['hot1', 0], ['hot2', 1]]);
  assert.equal(coverOf([g('a', '/a'), g('hot2', '/h2'), g('hot1', '/h1')], rank), '/h1', '没有按热度名次挑');
  assert.equal(coverOf([g('a', '/a'), g('b', '/b')], rank), '/a', '榜上没有时没有回落到本厅第一款有图的');
  assert.equal(coverOf([g('hot1', '/h1', '维护中'), g('b', '/b')], rank), '/b', '遮罩中的游戏被当成了门面');
  assert.equal(coverOf([g('a', null), g('b', null)], rank), null, '一款有封面的都没有时应该给 null(组件用渐变兜底)');
  // 同名次(都不在榜上)时按 code 兜底 —— 不稳定的话同一份数据两次渲染可能给出不同的图
  assert.equal(coverOf([g('z', '/z'), g('a', '/a')], new Map()), '/a', '同名次时排序不稳定');
});

test('大厅那一行:厅数与「全部 N 款」都由分类卡片推出来,不另数一次', () => {
  const games = ['a', 'b', 'c'].flatMap((id, i) => Array.from({ length: i + 1 }, (_, k) => named(`${id}${k}`, { ...cat(id, i + 1) })));
  const cards = categoryCards(buildHomeFloors({ games, ...noCat }).floors);
  assert.deepEqual(hallsSummary(cards), { count: 3, total: 6 }, '厅数或款数合计不对');
  assert.deepEqual(hallsSummary([]), { count: 0, total: 0 });
});

test('分类卡片:恰好 7 个厅 = 1 大 + 2 横 + 4 小(照设计稿);更多的厅一律排在小卡里', () => {
  const games = Array.from({ length: 9 }, (_, i) => named(`c${i}`, { ...cat(`c${i}`, i + 1) }));
  const sizes = categoryCards(buildHomeFloors({ games, ...noCat }).floors).map((c) => c.size);
  assert.deepEqual(sizes, ['big', 'wide', 'wide', 'small', 'small', 'small', 'small', 'small', 'small']);
});

test('余额卡底部三格:顺序固定 签到 → 推广 → 客服;租户关哪项没哪项;客服没有站内落点;签到红点跟着「今天还能不能签」走', () => {
  // 勘误(2026-09-21 NFGG):原来这里钉的是首页那四个圆形按钮(`quickLinks`)。那一块整体退役 ——
  // 设计稿把「签到 / 推广 / 客服」并进了余额卡底部一行,VIP 与返水的门在底部 Tab「活动」与待领胶囊上。
  // 判定函数换成 `balanceCells`,**「租户关哪项就没哪项」这条口径一个字没改**。
  const ck = { enabled: true, canClaim: true };
  const on = { checkin: ck, referralEnabled: true, supportEnabled: true };
  assert.deepEqual(balanceCells(on).map((c) => c.id), ['checkin', 'referral', 'support']);
  assert.deepEqual(balanceCells(on).map((c) => c.href), ['/checkin', '/referral', null], '客服应走 openSupport(href 为 null),其余各有落点');
  // 逐项各钉一条(合并成「至少少一个」的话,漏掉其中一个开关照样绿)
  assert.deepEqual(balanceCells({ ...on, checkin: { enabled: false, canClaim: false } }).map((c) => c.id), ['referral', 'support'], '租户关了签到还留着那一格');
  assert.deepEqual(balanceCells({ ...on, checkin: null }).map((c) => c.id), ['referral', 'support'], '拿不到签到状态时还留着那一格');
  assert.deepEqual(balanceCells({ ...on, referralEnabled: false }).map((c) => c.id), ['checkin', 'support']);
  assert.deepEqual(balanceCells({ ...on, supportEnabled: false }).map((c) => c.id), ['checkin', 'referral'], '没接客服的租户还留着客服按钮 —— 点了没反应');
  assert.deepEqual(balanceCells({ checkin: null, referralEnabled: false, supportEnabled: false }), []);
  // 红点只跟「今天还能签」走:已签还亮着红点 = 每天都在骗玩家点进去
  assert.equal(balanceCells(on)[0].badge, '可签');
  assert.equal(balanceCells({ ...on, checkin: { enabled: true, canClaim: false } })[0].badge, null, '今天已签还亮着红点');
  assert.equal(balanceCells({ ...on, checkin: { enabled: true, canClaim: false } })[0].sub, '今天已签到');
});

