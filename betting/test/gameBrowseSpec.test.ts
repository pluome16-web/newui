import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_HALL, BROWSE_PAGE_SIZE, SEARCH_MIN_LEN,
  matchesQuery, inHall, browseSlice,
} from '../src/lib/gameBrowseSpec';

// 千款目录下玩家端不再把整份目录塞进页面,搜索与翻页改由服务端切片(2026-08-14)。
// 这里钉的是**切片口径**:左树的计数、右网格的当前页、浏览接口三处共用它,
// 各写一遍的形态是「左树说 128 款,翻到底只有 126 款」。

type G = { code: string; name: string; categoryId?: string; kind: 'inhouse' | 'provider'; provider: string };

const g = (code: string, name: string, cat: string, kind: 'inhouse' | 'provider' = 'provider', provider = 'pp'): G =>
  ({ code, name, categoryId: cat, kind, provider });

const CATALOG: G[] = [
  g('dice', '骰子', 'originals', 'inhouse', 'inhouse'),
  g('limbo', 'Limbo', 'originals', 'inhouse', 'inhouse'),
  g('gates', 'Gates of Olympus', 'slots'),
  g('sweet', 'Sweet Bonanza', 'slots'),
  g('bacc', 'Baccarat Live', 'live', 'provider', 'evo'),
];

test('**厅的归属只有一份判定**:全部 / 分类厅 / 厂商厅', () => {
  assert.equal(inHall(CATALOG[0], ALL_HALL), true, '「全部」收所有游戏');
  assert.equal(inHall(CATALOG[2], 'slots'), true);
  assert.equal(inHall(CATALOG[2], 'live'), false);
  assert.equal(inHall(CATALOG[2], 'prov:pp'), true, '三方游戏进它自己的厂商厅');
  assert.equal(inHall(CATALOG[4], 'prov:pp'), false, '别家的游戏不进 pp 的厅');
  // 这条单独钉:自研游戏没有厂商维度,漏掉 kind 判断的话它会在**每个**厂商厅里各出现一次。
  assert.equal(inHall(CATALOG[0], 'prov:inhouse'), false, '自研游戏不许出现在任何厂商厅');
});

test('**关键字匹配名称与代码两样**,大小写不敏感', () => {
  assert.equal(matchesQuery(CATALOG[2], 'olympus'), true, '名称片段要命中(且不分大小写)');
  assert.equal(matchesQuery(CATALOG[2], 'GATES'), true, '代码片段要命中');
  assert.equal(matchesQuery(CATALOG[2], 'bonanza'), false);
  assert.equal(matchesQuery(CATALOG[2], '   '), false, '纯空白不算关键字,否则整份目录都会命中');
});

test('**搜索是全站搜,不受当前所在厅限制**(2026-08-14 用户拍板)', () => {
  // 玩家在「老虎机」厅里搜一个真人游戏也要搜得到 —— 搜不到的话他会以为平台没有这款。
  const r = browseSlice(CATALOG, { hall: 'slots', q: 'baccarat' });
  assert.deepEqual(r.items.map((x) => x.code), ['bacc']);
  assert.equal(r.total, 1);
});

test('**关键字太短时退回按厅浏览,不是清空**', () => {
  // 玩家打下第一个字母的那一瞬间,整页闪成「没有匹配的游戏」是最糟的表现。
  assert.ok(SEARCH_MIN_LEN >= 2, '门槛低于 2 个字符时,千款目录下几乎等于全量搜索');
  const short = browseSlice(CATALOG, { hall: 'slots', q: 'b' });
  assert.deepEqual(short.items.map((x) => x.code), ['gates', 'sweet'], '仍按当前厅出结果');
  const empty = browseSlice(CATALOG, { hall: 'slots', q: '' });
  assert.equal(empty.total, 2);
});

test('**total 是命中总数,不是本页条数**(界面「共 N 款」靠它)', () => {
  const many: G[] = Array.from({ length: 130 }, (_, i) => g(`s${i}`, `Slot ${i}`, 'slots'));
  const page1 = browseSlice(many, { hall: 'slots', limit: 60 });
  assert.equal(page1.items.length, 60);
  assert.equal(page1.total, 130, '分页之后 total 必须仍是全部命中数,否则玩家看到「共 60 款」');
  assert.equal(page1.nextOffset, 60);
});

test('**翻到底 nextOffset 归 null**(界面据此收起「加载更多」)', () => {
  const many: G[] = Array.from({ length: 130 }, (_, i) => g(`s${i}`, `Slot ${i}`, 'slots'));
  const last = browseSlice(many, { hall: 'slots', offset: 120, limit: 60 });
  assert.equal(last.items.length, 10);
  assert.equal(last.nextOffset, null, '还给出下一页的话,「加载更多」会永远点得动且永远没结果');
});

test('**逐页翻完正好覆盖全集,不重不漏**', () => {
  const many: G[] = Array.from({ length: 137 }, (_, i) => g(`s${i}`, `Slot ${i}`, 'slots'));
  const seen: string[] = [];
  let offset: number | null = 0;
  let guard = 0;
  while (offset !== null) {
    const r: ReturnType<typeof browseSlice<G>> = browseSlice(many, { hall: 'slots', offset, limit: 60 });
    seen.push(...r.items.map((x) => x.code));
    offset = r.nextOffset;
    if (++guard > 10) break;
  }
  assert.equal(seen.length, 137, '翻完页数对不上 = 有游戏玩家永远看不到,或者看到两次');
  assert.equal(new Set(seen).size, 137, '出现重复 = 某一页的起点算错了');
});

test('**offset 越界返回空页,不报错**', () => {
  // 玩家连点两次「加载更多」时第二次可能已经越界;报错会变成界面上一条没头没尾的提示。
  const r = browseSlice(CATALOG, { hall: ALL_HALL, offset: 9999 });
  assert.deepEqual(r.items, []);
  assert.equal(r.nextOffset, null);
  assert.equal(r.total, CATALOG.length, '越界不影响总数');
});

test('**负 offset / 零 limit 这类脏参数不许把接口打崩**', () => {
  // 这两个值直接来自查询串,玩家改地址栏就能传。
  const neg = browseSlice(CATALOG, { offset: -5 });
  assert.equal(neg.items.length, CATALOG.length, '负 offset 当 0 处理');
  const zero = browseSlice(CATALOG, { limit: 0 });
  assert.equal(zero.items.length, 1, 'limit 至少取 1,不能切出空页导致翻页原地打转');
});

test('**默认每页大小是一个真值,不是 0 或全量**', () => {
  assert.ok(BROWSE_PAGE_SIZE >= 20 && BROWSE_PAGE_SIZE <= 120,
    `每页 ${BROWSE_PAGE_SIZE} 款不合理 —— 太小玩家一直在点,太大就退回本次要修的那个问题`);
  const many: G[] = Array.from({ length: 500 }, (_, i) => g(`s${i}`, `Slot ${i}`, 'slots'));
  assert.equal(browseSlice(many, {}).items.length, BROWSE_PAGE_SIZE, '不传 limit 时必须真的分页');
});
