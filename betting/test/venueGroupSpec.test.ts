import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildVenueTree, groupVenuesByCategory, venueGroupRowKey, UNKNOWN_CATEGORY_ORDER,
} from '../src/lib/venueGroupSpec';

// 场馆页的树形分组(2026-09-08 用户拍板:一级类别一行,展开看这个厅下的场馆)。
//
// 这个文件承重的只有一条:**进去几行,出来几行**。分组最贵的失败不是排序难看,
// 是某一行落进缝里从树上消失 —— 页面看起来完全正常,运营只会以为那一行还没建。

const v = (key: string, categoryKey: string, sortOrder = 0, enabled = true) =>
  ({ key, categoryKey, sortOrder, enabled });

const ORDER = new Map([['egame', 10], ['live', 20], ['lottery', 30]]);

test('① 一行都不许丢 —— 认不出来的一级也要成组,不许被吃掉', () => {
  const rows = [
    v('a', 'egame'), v('b', 'live'), v('c', 'egame'),
    v('d', 't_unknown_cat'),   // 类别表里没有它(自建一级)
    v('e', ''),                // 空串:数据修坏时的形态
  ];
  const groups = groupVenuesByCategory(rows, ORDER);
  const out = groups.flatMap((g) => g.rows.map((r) => r.key));
  assert.equal(out.length, rows.length, `进去 ${rows.length} 行,出来 ${out.length} 行 —— 有行从树上消失了`);
  assert.deepEqual([...out].sort(), ['a', 'b', 'c', 'd', 'e'], '出来的不是同一批行');
});

test('② 组间按一级类别的 sortOrder,类别表里没有的排最后', () => {
  const groups = groupVenuesByCategory(
    [v('x', 'lottery'), v('y', 't_unknown'), v('z', 'egame'), v('w', 'live')],
    ORDER,
  );
  assert.deepEqual(groups.map((g) => g.categoryKey), ['egame', 'live', 'lottery', 't_unknown']);
  assert.equal(groups.at(-1)!.order, UNKNOWN_CATEGORY_ORDER);
});

test('③ 组内按运营排的 sortOrder,同序按 key 兜底(同一份数据每次同一个顺序)', () => {
  const groups = groupVenuesByCategory(
    [v('b2', 'egame', 20), v('a1', 'egame', 10), v('a2', 'egame', 10)],
    ORDER,
  );
  assert.deepEqual(groups[0].rows.map((r) => r.key), ['a1', 'a2', 'b2']);
});

test('④ 空组不产生 —— 不把整张类别表铺开', () => {
  // 铺开的话运营会看到一堆点开是空的厅,而那不是待办。
  const groups = groupVenuesByCategory([v('a', 'egame')], ORDER);
  assert.deepEqual(groups.map((g) => g.categoryKey), ['egame'], '列出了没有场馆行的一级类别');
});

test('⑤ 父行上的启用/禁用统计要对得上组内的行', () => {
  const groups = groupVenuesByCategory(
    [v('a', 'egame', 0, true), v('b', 'egame', 1, false), v('c', 'egame', 2, false)],
    ORDER,
  );
  assert.equal(groups[0].enabledCount, 1);
  assert.equal(groups[0].disabledCount, 2);
  assert.equal(groups[0].enabledCount + groups[0].disabledCount, groups[0].rows.length,
    '统计与组内行数对不上 —— 父行会写出一个和展开后数不一样的数');
});

test('⑥ 不改入参数组(页面把同一份 rows 也喂给别处)', () => {
  const rows = [v('b', 'egame', 20), v('a', 'egame', 10)];
  const before = rows.map((r) => r.key).join(',');
  groupVenuesByCategory(rows, ORDER);
  assert.equal(rows.map((r) => r.key).join(','), before, '就地排序了入参 —— 别处拿到的顺序会被悄悄改掉');
});

test('⑦ 父行的行键不可能与场馆 key 撞车', () => {
  // 撞了的后果是 antd 拿同一个 key 认两行,展开/选中串到另一行上。
  const parent = venueGroupRowKey('egame');
  assert.equal(parent, 'cat:egame');
  // 自动行以 `v:` 开头;手工行的 zod 不放行冒号 —— 两种都不可能等于 `cat:…`。
  const MANUAL = /^[a-z0-9][a-z0-9_-]{1,39}$/;
  assert.ok(!MANUAL.test(parent), '父行键竟然是一个合法的手工场馆 key');
  assert.ok(!parent.startsWith('v:'), '父行键撞上了自动行的 key 形态');
});

// ── 树的**装配**(T09,2026-09-09)──────────────────────────────────────────
// 装配此前在三个页面里各写了一遍(场馆页内联 · 打码贡献页内联 · 返水页的
// `rebateVenueTree`),T07 与 T08 各自独立报:「改树的形态要改三遍,漏改一处不会红」。
// 收成 `buildVenueTree` 之后,**承重的那条断言跟着搬到这里**:进去几行,出来几行。

const CATS = [
  { key: 'egame', label: '电子', sortOrder: 10 },
  { key: 'live', label: '真人', sortOrder: 20 },
  { key: 'lottery', label: '彩票', sortOrder: 30 },
];

test('🔴 装配:**进去几行,出来几行** —— 丢一行在三页上都是静默的', () => {
  // 场馆页 = 那一行整个看不见,运营以为还没建;返水页 = 那一行的价目从此没人配得到,
  // 而计提侧照样当它没定价、一分不发;打码页 = 打码贡献没人配得到,却仍按 100% 推进度。
  // 三种后果都不报错、页面看起来完全正常 —— 所以判据必须是**喂数据跑一遍**。
  const rows = [
    v('v:egame:pp', 'egame'), v('v:live:ag', 'live'), v('v:egame:pg', 'egame'),
    v('v:lottery:hk6', 'lottery'),
    v('manual-row', 't_selfmade'),  // 类别表里没有这个一级(自建分类)
    v('broken', ''),                // 空串:归属解析失败的兜底形状
  ];
  const tree = buildVenueTree(rows, CATS);
  const out = tree.flatMap((g) => g.children.map((r) => r.key));
  assert.equal(out.length, rows.length,
    `进去 ${rows.length} 行,出来 ${out.length} 行 —— 有场馆行从树上消失了`);
  assert.deepEqual([...out].sort(), [...rows.map((r) => r.key)].sort(), '出来的不是同一批行');
  // 每一行都要真的挂在某个父行下面(组在、rows 空 = 点开是空的厅)。
  for (const r of rows) {
    assert.ok(tree.some((g) => g.children.some((c) => c.key === r.key)), `${r.key} 没挂在任何一个厅下面`);
  }
});

test('装配:父行的形状 —— `kind` 认得出、子行必须叫 `children`、**不带 `key` 字段**', () => {
  // `children` 是 antd 树形表格认子行的默认字段名:另起一个名字的话表格画不出子行,
  // 而父行照常显示、也不报错 —— 表现就是「点开是空的厅」。
  // 父行不带 `key`:三页的「场馆编码」列都是 `dataIndex: 'key'`,父行取到 undefined
  // 才显示「—」;塞一个 `cat:egame` 进去会画出一个根本不存在的编码。
  const [g] = buildVenueTree([v('a', 'egame')], CATS);
  assert.equal(g.kind, 'group');
  assert.deepEqual(g.children.map((r) => r.key), ['a']);
  assert.ok(!('key' in g), '父行带上了 `key` —— 「场馆编码」列会画出一个不存在的编码');
});

test('装配:父行名字取自类别表,认不出来**或名字是空的**都回退成 key(不许显示空白)', () => {
  const byKey = new Map(
    buildVenueTree(
      [v('a', 'egame'), v('b', 't_selfmade'), v('c', 'blankname')],
      [...CATS, { key: 'blankname', label: '', sortOrder: 40 }],
    ).map((g) => [g.categoryKey, g.name]),
  );
  assert.equal(byKey.get('egame'), '电子');
  assert.equal(byKey.get('t_selfmade'), 't_selfmade', '类别表里没有的一级画成了空白');
  assert.equal(byKey.get('blankname'), 'blankname', '类别名是空串时父行整行没有标题 —— 运营会以为这个厅坏了');
});

test('装配:厅的先后按类别自己的 sortOrder(与玩家端顶栏品类条同源)', () => {
  // 各排各的话,后台三张表的厅顺序会和玩家看到的对不上。
  const tree = buildVenueTree([v('c', 'lottery'), v('a', 'egame'), v('b', 'live')], CATS);
  assert.deepEqual(tree.map((g) => g.categoryKey), ['egame', 'live', 'lottery']);
});

test('装配:各页自己的统计走 `extra` 回调,不并进共用件', () => {
  // 三页父行上挂的东西各不相同(场馆页启用/禁用数、返水页「几行没定价」、打码页合计说明)。
  // 并成一个大对象的话,每页都得判「这几格在我这页是不是空的」。
  const tree = buildVenueTree(
    [v('a', 'egame', 0, true), v('b', 'egame', 1, false)],
    CATS,
    (g) => ({ enabledCount: g.enabledCount, disabledCount: g.disabledCount }),
  );
  assert.equal(tree[0].enabledCount, 1);
  assert.equal(tree[0].disabledCount, 1);
  assert.equal(tree[0].enabledCount + tree[0].disabledCount, tree[0].children.length,
    '统计与子行数对不上 —— 父行会写出一个和展开后数不一样的数');
  // 不给 `extra` 就只有共用的四格。
  assert.deepEqual(Object.keys(buildVenueTree([v('a', 'egame')], CATS)[0]).sort(),
    ['categoryKey', 'children', 'kind', 'name']);
});

// ── 零第二份:三页都必须调共用件,自己不再装配一遍 ──────────────────────────
// **逐页各一条**,不合并成「至少有一页调了」(纪律 ②⁷):合并的话删掉其中一页的
// 调用照样绿,而那一页会悄悄长回自己的第二份装配。
// 页面**喂给表格的确实是共用件的产物**这条接线,各页在自己的守卫文件里再钉一遍
// (venuePage / wagerVenueSpec / rebateVenueSpec),这里钉的是「没有第二份」。
const readSrc = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

for (const [label, file, call] of [
  ['场馆页', 'src/app/admin/venues/VenuesClient.tsx', 'buildVenueTree(rows, categories'],
  ['打码贡献页', 'src/app/admin/wager-rules/WagerRulesClient.tsx', 'buildVenueTree(venues, categories)'],
  ['返水规则页', 'src/app/admin/rebate-rules/RebateRulesClient.tsx', 'buildVenueTree(venues, categories)'],
] as const) {
  test(`装配只有一份:${label}调共用件,页面里没有第二段 \`.map\` 装配`, () => {
    const src = stripComments(readSrc(file));
    assert.ok(src.includes(call), `${label}没有调 \`${call}\` —— 它自己又装配了一遍`);
    assert.ok(!src.includes('groupVenuesByCategory('), 
      `${label}还在直接调分组、自己 \`.map\` 成父行 —— 那就是被 T09 收掉的第二份装配`);
    assert.ok(!src.includes("kind: 'group'"),
      `${label}里还在手写父行对象 —— 父行的形状只许由 \`buildVenueTree\` 产出`);
  });
}
