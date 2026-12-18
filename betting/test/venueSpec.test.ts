import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  VENUE_RULES, VENUE_RULE_PRIORITY, INHOUSE_VENDOR, isVenueRule,
  venueGameKey, vendorKeyOf, venueOf, venueOverlap, gamesRowCategories,
  type VenueRow, type GameVenueFacts,
} from '../src/lib/venueSpec';

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');

// 场馆归属纯层的行为断言(战役「返水按场馆定价」T01,PRD §4)。
//
// 为什么是**行为**断言而不是 grep 源码:归属判定错了的形态是「玩家看到的行」与
// 「计提真正落的桶」对不上 —— 符号还在,指的东西变了,grep 永远证明不了
// (纪律 ②ˣ,同一条判定当年连错两次而守卫两次都是绿的)。

const row = (o: Partial<VenueRow> & Pick<VenueRow, 'key' | 'rule' | 'categoryKey'>): VenueRow =>
  ({ enabled: true, ...o });

/** 一份四行的场馆表:同一款游戏 pp:gates 同时命中 games / subcat / vendor 三种规则。 */
const ROWS: VenueRow[] = [
  row({ key: 'v-games', rule: 'games', categoryKey: 'egame', gameCodes: ['pp:gates'] }),
  row({ key: 'v-subcat', rule: 'subcat', categoryKey: 'egame', subCategoryId: 'sub1' }),
  row({ key: 'v-vendor', rule: 'vendor', categoryKey: 'egame', vendorKey: 'pp' }),
  row({ key: 'v-live', rule: 'vendor', categoryKey: 'live', vendorKey: 'pp' }),
];

/** 单游戏自动行(2026-09-08 新增的那一档)。**不放进 `ROWS`** —— 既有用例靠 ROWS 断言
 *  「三档回落」,把它混进去会让那些用例的含义悄悄改掉;要用的地方显式带上它。 */
const GAME_ROW = { key: 'v-game', categoryKey: 'egame', rule: 'game' as const, gameCode: 'pp:gates', enabled: true };

const GATES: GameVenueFacts = {
  gameCode: 'pp:gates', categoryKey: 'egame', vendorKey: 'pp',
  subCategoryId: 'sub1', subCategoryParentKey: 'egame',
};

// ── PRD §4「分桶唯一」:四种组合 ───────────────────────────────────────────

test('venueOf:只命中 vendor 行', () => {
  const rows = ROWS.filter((r) => r.rule === 'vendor');
  const hit = venueOf(rows, { gameCode: 'pp:other', categoryKey: 'egame', vendorKey: 'pp' });
  assert.equal(hit?.key, 'v-vendor');
});

test('venueOf:只命中 subcat 行', () => {
  const rows = ROWS.filter((r) => r.rule === 'subcat');
  const hit = venueOf(rows, GATES);
  assert.equal(hit?.key, 'v-subcat');
});

test('venueOf:只命中 games 行', () => {
  const rows = ROWS.filter((r) => r.rule === 'games');
  const hit = venueOf(rows, { gameCode: 'pp:gates', categoryKey: 'egame' });
  assert.equal(hit?.key, 'v-games');
});

test('venueOf:一个都不命中 → 零行(未归属,不是某个默认行)', () => {
  const hit = venueOf(ROWS, { gameCode: 'eh:x', categoryKey: 'fishing', vendorKey: 'eh' });
  assert.equal(hit, null);
});

// ── PRD §4「优先级」 ───────────────────────────────────────────────────────

test('优先级:三种规则同时命中 → 取 games', () => {
  assert.equal(venueOf(ROWS, GATES)?.key, 'v-games');
});

test('优先级:去掉 games 行 → 取 subcat', () => {
  const rows = ROWS.filter((r) => r.key !== 'v-games');
  assert.equal(venueOf(rows, GATES)?.key, 'v-subcat');
});

test('优先级:再去掉 subcat 行 → 取单游戏行(2026-09-08 新插的一档)', () => {
  const rows = [...ROWS.filter((r) => r.key !== 'v-games' && r.key !== 'v-subcat'), GAME_ROW];
  assert.equal(venueOf(rows, GATES)?.key, 'v-game');
});

test('优先级:再去掉单游戏行 → 才落到 vendor', () => {
  const rows = ROWS.filter((r) => r.key !== 'v-games' && r.key !== 'v-subcat');
  assert.equal(venueOf(rows, GATES)?.key, 'v-vendor');
});

test('优先级:单游戏行**盖不过**运营手工建的行(PRD 3b —— 这是 D-2 的整个理由)', () => {
  // 把单游戏行加进全量清单:运营手工的 games 行仍然赢。
  // 少了这条,「自动行占最高档」这种写法照样能让上面那两条全绿。
  assert.equal(venueOf([...ROWS, GAME_ROW], GATES)?.key, 'v-games');
  // 去掉 games 只剩 subcat 与单游戏行:subcat 仍然赢。
  assert.equal(venueOf([...ROWS.filter((r) => r.key !== 'v-games'), GAME_ROW], GATES)?.key, 'v-subcat');
});

test('优先级表就是 games > subcat > game > vendor(改了这个顺序,上面几条会一起红)', () => {
  assert.deepEqual([...VENUE_RULE_PRIORITY], ['games', 'subcat', 'game', 'vendor']);
});

test('单游戏行:六合彩各玩法归并到同一行(`hk6:tema` 与 `hk6:zhengma` 都落 `g:hk6`)', () => {
  const hk6 = { key: 'g:hk6', categoryKey: 'lottery', rule: 'game' as const, gameCode: 'hk6', enabled: true };
  for (const code of ['hk6', 'hk6:tema', 'hk6:zhengma']) {
    assert.equal(venueOf([hk6], { gameCode: code, categoryKey: 'lottery' })?.key, 'g:hk6', code);
  }
  // 反向:别的彩种码不许落进来(证明它比的是归并后的彩种,不是"以 hk6 开头")。
  assert.equal(venueOf([hk6], { gameCode: 'hk68', categoryKey: 'lottery' }), null);
});

test('单游戏行:**行上**万一存了玩法码,也要归并后再比', () => {
  // ⚠️ 这条是证伪时补的。上面那条走不到 `venueGameKey(row.gameCode)` ——
  // `venueOf` 在**事实那一侧**已经归并过了(`hk6:tema` → `hk6`),而正常建行存的就是
  // 归并后的 `hk6`,两边直接比也相等。把行那一侧的归并整个拆掉,上面那条照样全绿。
  //
  // 行上出现玩法码不是正常路径(建行只存彩种码),但修数据脚本 / 夹具 / 裸 SQL 会 ——
  // 那时少了这一层,`hk6:tema` 这一行会**一注都收不到**,而后台看起来它好好地建着。
  const rowWithPlay = { key: 'g:hk6', categoryKey: 'lottery', rule: 'game' as const, gameCode: 'hk6:tema', enabled: true };
  assert.equal(venueOf([rowWithPlay], { gameCode: 'hk6:zhengma', categoryKey: 'lottery' })?.key, 'g:hk6');
  assert.equal(venueOf([rowWithPlay], { gameCode: 'hk6', categoryKey: 'lottery' })?.key, 'g:hk6');
});

test('单游戏行:一级类别对不上照样不命中(一行只属于一个一级,这条对新规则同样成立)', () => {
  const row = { key: 'g:dice', categoryKey: 'egame', rule: 'game' as const, gameCode: 'dice', enabled: true };
  assert.equal(venueOf([row], { gameCode: 'dice', categoryKey: 'inhouse' }), null);
  assert.equal(venueOf([row], { gameCode: 'dice', categoryKey: 'egame' })?.key, 'g:dice');
});

// ── 「二级只在它挂着的那个一级下才生效」(2026-08-29 那条判据,不许在新模型里丢) ──

test('二级被挪到别的一级 → 不再命中该 subcat 行(回落到 vendor)', () => {
  const rows = ROWS.filter((r) => r.key !== 'v-games');
  // 骰子从「电子 · 快开厅」被挪到别处:成员行还在,但二级此刻的父一级变了。
  const moved: GameVenueFacts = { ...GATES, subCategoryParentKey: 'live' };
  const hit = venueOf(rows, moved);
  assert.equal(hit?.key, 'v-vendor', '父一级对不上时 subcat 行不许命中');
});

test('二级的父一级查不到(undefined)也不许命中 —— 不能靠 undefined === undefined 蒙混', () => {
  const rows = [ROWS[1]];
  const hit = venueOf(rows, { gameCode: 'x', categoryKey: 'egame', subCategoryId: 'sub1' });
  assert.equal(hit, null);
});

// ── 一行只属于一个一级 ─────────────────────────────────────────────────────

test('一级对不上的行不命中:同厂商但挂在 live 的那一行不会收走 egame 的游戏', () => {
  const rows = [ROWS[3]]; // v-live: vendor=pp, categoryKey=live
  assert.equal(venueOf(rows, { gameCode: 'pp:gates', categoryKey: 'egame', vendorKey: 'pp' }), null);
});

test('游戏解析不出一级(租户私有分类无 key)→ 零行', () => {
  assert.equal(venueOf(ROWS, { gameCode: 'pp:gates', vendorKey: 'pp', categoryKey: undefined }), null);
});

// ── 禁用 ──────────────────────────────────────────────────────────────────

test('禁用的行按未归属处理,且不会让位给低优先级的行', () => {
  const rows = ROWS.map((r) => (r.key === 'v-games' ? { ...r, enabled: false } : r));
  // games 行被禁 → 回落到 subcat(禁用 = 那一行不收游戏,不是整款游戏消失)
  assert.equal(venueOf(rows, GATES)?.key, 'v-subcat');
  // 三行全禁 → 零行
  const allOff = ROWS.map((r) => ({ ...r, enabled: false }));
  assert.equal(venueOf(allOff, GATES), null);
});

// ── PRD §4「六合彩归并」(审查 #9) ────────────────────────────────────────

test('六合彩:hk6:tema 与 hk6:zhengma 落同一行', () => {
  const rows = [row({ key: 'v-hk6', rule: 'games', categoryKey: 'lottery', gameCodes: ['hk6'] })];
  const base = { categoryKey: 'lottery', vendorKey: INHOUSE_VENDOR } as const;
  const a = venueOf(rows, { gameCode: 'hk6:tema', ...base });
  const b = venueOf(rows, { gameCode: 'hk6:zhengma', ...base });
  assert.equal(a?.key, 'v-hk6');
  assert.equal(b?.key, 'v-hk6');
  assert.equal(a, b, '两个玩法必须落同一行对象');
});

test('六合彩:成员表里存的是玩法码时也归并(两侧都归一,存哪种都对)', () => {
  const rows = [row({ key: 'v-hk6', rule: 'games', categoryKey: 'lottery', gameCodes: ['hk6:tema'] })];
  assert.equal(venueOf(rows, { gameCode: 'hk6:zhengma', categoryKey: 'lottery' })?.key, 'v-hk6');
});

test('venueGameKey:只归并彩票码,普通带冒号的三方码不许被切', () => {
  assert.equal(venueGameKey('hk6:tema'), 'hk6');
  assert.equal(venueGameKey('hk6'), 'hk6');
  assert.equal(venueGameKey('pp:vs20olympgate'), 'pp:vs20olympgate');
  assert.equal(venueGameKey('plinko'), 'plinko');
});

// ── 伪厂商 inhouse ────────────────────────────────────────────────────────

test('vendorKeyOf:自研/六合彩 = inhouse;三方取对方厂牌;对方缺厂牌 = undefined', () => {
  assert.equal(vendorKeyOf('inhouse'), INHOUSE_VENDOR);
  assert.equal(vendorKeyOf('provider', 'pgsoft'), 'pgsoft');
  assert.equal(vendorKeyOf('provider', null), undefined);
});

test('三方游戏解析不出厂商时,vendor 行不许命中(不能拿 undefined 去等 null)', () => {
  const rows = [row({ key: 'v-x', rule: 'vendor', categoryKey: 'egame', vendorKey: null })];
  assert.equal(venueOf(rows, { gameCode: 'eh:x', categoryKey: 'egame', vendorKey: undefined }), null);
});

// ── PRD §4「重叠拒绝」三条 ────────────────────────────────────────────────

test('重叠①:同一厂商 + 同一一级只能一行', () => {
  const c = venueOverlap(ROWS, { key: 'new', rule: 'vendor', categoryKey: 'egame', vendorKey: 'pp' });
  assert.equal(c?.reason, 'vendor_taken');
  assert.equal(c?.conflictKey, 'v-vendor', '拒绝要说得出被谁占了');
});

test('重叠①:换个一级就不算重叠(类别 × 厂商才是那个位子)', () => {
  assert.equal(venueOverlap(ROWS, { key: 'new', rule: 'vendor', categoryKey: 'fishing', vendorKey: 'pp' }), null);
});

test('重叠②:同一个自建二级只能一行', () => {
  const c = venueOverlap(ROWS, { key: 'new', rule: 'subcat', categoryKey: 'egame', subCategoryId: 'sub1' });
  assert.equal(c?.reason, 'subcat_taken');
  assert.equal(c?.conflictKey, 'v-subcat');
});

test('重叠③:同一游戏码只能进一个 games 行(六合彩按归并后的码判)', () => {
  const c = venueOverlap(ROWS, { key: 'new', rule: 'games', categoryKey: 'egame', gameCodes: ['pp:gates'] });
  assert.equal(c?.reason, 'game_taken');
  assert.equal(c?.gameCode, 'pp:gates');

  const rows = [row({ key: 'v-hk6', rule: 'games', categoryKey: 'lottery', gameCodes: ['hk6:tema'] })];
  const c2 = venueOverlap(rows, { key: 'new', rule: 'games', categoryKey: 'lottery', gameCodes: ['hk6:zhengma'] });
  assert.equal(c2?.reason, 'game_taken', '不同玩法码归并后是同一款,必须算重叠');
});

test('重叠:改自己那一行不算与自己重叠', () => {
  assert.equal(
    venueOverlap(ROWS, { key: 'v-vendor', rule: 'vendor', categoryKey: 'egame', vendorKey: 'pp' }, 'v-vendor'),
    null,
  );
});

test('重叠:key 撞了也要说人话,不能留给唯一约束炸成 500', () => {
  const c = venueOverlap(ROWS, { key: 'v-vendor', rule: 'games', categoryKey: 'egame', gameCodes: [] });
  assert.equal(c?.reason, 'key_taken');
});

test('重叠:禁用的行照样占位', () => {
  const rows = ROWS.map((r) => ({ ...r, enabled: false }));
  assert.equal(venueOverlap(rows, { key: 'new', rule: 'subcat', categoryKey: 'egame', subCategoryId: 'sub1' })?.reason,
    'subcat_taken');
});

// ── PRD §4「一行一个一级」:games 行跨一级拒绝 ─────────────────────────────

test('games 行跨一级 → 报出跨了哪几个一级(> 1 即拒绝)', () => {
  assert.deepEqual(gamesRowCategories(['egame', 'egame']), ['egame']);
  assert.deepEqual(gamesRowCategories(['egame', 'live']), ['egame', 'live']);
});

test('games 行收了一款解析不出一级的游戏,也算跨一级', () => {
  assert.equal(gamesRowCategories(['egame', undefined]).length, 2);
  assert.equal(gamesRowCategories([undefined]).length, 1, '全都解析不出时只有一项,拒绝理由归调用方(不能当合法一级用)');
});

// ── 「没有兜底」:两个方向都钉(纪律 ②′ / ②⁷) ──────────────────────────

test('没有兜底①:venueOf 返回的必须是入参里的那个对象(伪造的默认行过不了)', () => {
  const hit = venueOf(ROWS, GATES);
  assert.ok(hit && ROWS.includes(hit), 'venueOf 不许返回一个不在 rows 里的行');
});

test('没有兜底②:任何一行都对不上时必须是 null —— 逐种"差一点"的形态各试一遍', () => {
  const near: GameVenueFacts[] = [
    { gameCode: 'pp:gates', categoryKey: 'boardcard', vendorKey: 'pp' },          // 一级不同
    { gameCode: 'zz:gates', categoryKey: 'egame', vendorKey: 'zz' },              // 厂商不同
    { gameCode: 'zz:x', categoryKey: 'egame', subCategoryId: 'sub9', subCategoryParentKey: 'egame' }, // 二级不同
    { gameCode: 'zz:x', categoryKey: 'egame' },                                   // 什么都没有
  ];
  for (const f of near) assert.equal(venueOf(ROWS, f), null, `不该命中:${JSON.stringify(f)}`);
});

test('没有兜底③:空场馆表下任何游戏都是零行', () => {
  assert.equal(venueOf([], GATES), null);
});

// ── 取值集合与 schema 对齐(用**另一个原理**算的事实,纪律「守卫与被验对象同源」) ──

test('rule 的取值集合:schema 的注释与纯层是同一份,且 isVenueRule 认得全', () => {
  for (const r of VENUE_RULES) assert.ok(isVenueRule(r));
  assert.equal(isVenueRule('default'), false, '不许有 default 这一档');
  assert.equal(isVenueRule(''), false);
  // schema 里那一列是 String,值集归纯层 —— 所以 schema 必须写明指向这里,
  // 否则下一个人会以为可以随便写值(这条与上面的行为断言是两个原理)。
  const schema = read('prisma/schema.prisma');
  const model = schema.slice(schema.indexOf('model RebateVenue {'));
  assert.match(model.slice(0, model.indexOf('\n}')), /venueSpec\.ts.*VENUE_RULES/s,
    'RebateVenue.rule 的注释必须指到 venueSpec 的 VENUE_RULES');
});

test('schema:三条唯一约束都在(应用层拒绝之外的那一道)', () => {
  const schema = read('prisma/schema.prisma');
  const venue = schema.slice(schema.indexOf('model RebateVenue {'));
  const venueBody = venue.slice(0, venue.indexOf('\n}'));
  assert.match(venueBody, /@@unique\(\[tenantId, vendorKey, categoryKey\]\)/);
  assert.match(venueBody, /@@unique\(\[tenantId, subCategoryId\]\)/);
  const mem = schema.slice(schema.indexOf('model RebateVenueGame {'));
  assert.match(mem.slice(0, mem.indexOf('\n}')), /@@unique\(\[tenantId, gameCode\]\)/,
    '「一码只进一行」由数据库保证(PRD §4 审查 #4)');
});

// ── 纯层真的能跑:引用闭包里不许有 server-only(否则整个文件零断言) ────────

// 纯层保持纯:引用闭包里不许出现带 `server-only` 标记的模块 —— 那个标记在本仓库
// 就是「这个文件走 IO / 只能在服务端跑」的标签,拉进来纯层的断言就要连着数据库跑。
// ⚠️ **它守的不是「测试会中止」**:真的 `server-only` 包 import 即抛,但本仓库把它
// vendor 成了空实现(`file:vendor/server-only`,已跟踪),所以今天 import 不会中止 ——
// 这条守卫防的是纯层悄悄长出 IO 依赖,以及万一哪天换回真包时那个中止面复活。
test('venueSpec 的引用闭包里没有带 server-only 标记的模块(纯层不许长出 IO 依赖)', () => {
  const seen = new Set<string>();
  const walk = (rel: string) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    const src = read(rel);
    assert.doesNotMatch(src, /^import 'server-only'/m, `${rel} 带 server-only 标记(= 走 IO),纯层不许引`);
    for (const m of src.matchAll(/from '(\.[^']+)'/g)) {
      const dep = `src/lib/${m[1].replace(/^\.\//, '')}.ts`;
      walk(dep);
    }
  };
  walk('src/lib/venueSpec.ts');
  assert.ok(seen.size >= 2, `扫描面塌了(只扫到 ${seen.size} 个文件)`);
});
