import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  V2_HALL_MAP, v2HiddenHalls, v2OnlyShownHalls, v2SearchPanelItems, v2WideSearchPage,
} from '../src/components/v2/pages/games/hallMap';
import { playerUiV2Help } from '../src/app/admin/settings/SettingsForm';
import { regionFrom } from './sliceAt';

// X11(§7 Q10 = A · D-707):平台的「原创」「棋牌」「加密指数」三个厅在 /v2 看不到 —— 大厅本来就看不到(P3 #1),
// 本单让 /v2 搜索(手机弹层 + 宽屏搜索框)也搜不出,并在后台「启用新版玩家前端」开关下写明。
// 三组:① 行为(喂含三类厅游戏的数据,结果里没有)· ② 接线(大厅、搜索、后台说明只认 hallMap 的 `V2_HALL_MAP` 那一份)· ③ 后台说明文案。

const read = (p: string) => readFileSync(p, 'utf8');
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/[^\n'"`]*$/gm, '');

const HALLMAP = 'src/components/v2/pages/games/hallMap.ts';
const SEARCH = 'src/components/v2/pages/games/SearchPanel.tsx';
const LOBBY = 'src/components/v2/pages/games/GamesLobby.tsx';
const PAGE = 'src/app/v2/games/[cat]/page.tsx';
const SETTINGS = 'src/app/admin/settings/SettingsForm.tsx';
const CONFIG_CLIENT = 'src/app/admin/config/ConfigClient.tsx';
const CONFIG_PAGE = 'src/app/admin/config/page.tsx';

// 切出 hallMap 里一个同步导出函数:从签名到下一个 `export`;找不到 / 切得太短都当场失败(负向断言 + 空片段 = 恒真)。
function fnBody(src: string, name: string): string {
  const body = regionFrom(src, `export function ${name}`, '\nexport ', name);
  assert.ok(body.length > 60, `${name} 只切出 ${body.length} 字 —— 锚点变了`);
  return body;
}

// 内置分类表(server-only,import 不进来)按源码读 —— 同 v2Games.test.ts 的读法。
function builtins(): { key: string; label: string }[] {
  const block = regionFrom(code(read('src/lib/gameCategories.ts')), 'export const BUILTIN_CATEGORIES', '];', 'BUILTIN_CATEGORIES');
  const rows = [...block.matchAll(/key: '([a-z]+)', label: '([^']+)'/g)].map((m) => ({ key: m[1], label: m[2] }));
  assert.ok(rows.length >= 8, `只读到 ${rows.length} 个内置分类 —— 截取塌了`);
  return rows;
}

// ── 夹具:一个租户的厅 id(页面服务端按 V2_HALL_MAP 查出来的形状)+ 一份混着三类厅游戏的搜索结果 ──
const HALL_IDS: Record<string, string | null> = {
  lottery: 'h-lottery', slots: 'h-egame', live: 'h-live', sports: 'h-sports', fish: 'h-fishing', 'fish-db': null, chain: null,
};
const HIDDEN_HALL_NAME: Record<string, string> = { 'h-inhouse': '原创', 'h-boardcard': '棋牌', 'h-cryptoindex': '加密指数' };
type G = { code: string; categoryId: string | null };
const ITEMS: G[] = [
  { code: 'dice', categoryId: 'h-inhouse' },
  { code: 'pg-fortune', categoryId: 'h-egame' },
  { code: 'baccarat-video', categoryId: 'h-boardcard' },
  { code: 'live-bac', categoryId: 'h-live' },
  { code: 'btc-up', categoryId: 'h-cryptoindex' },
  { code: 'keno', categoryId: 'h-lottery' },
  { code: 'limbo', categoryId: 'h-inhouse' },
  { code: 'fish-king', categoryId: 'h-fishing' },
  { code: 'vsport', categoryId: 'h-sports' },
];
const VISIBLE = ['pg-fortune', 'live-bac', 'keno', 'fish-king', 'vsport'];

function assertNoHidden(got: readonly G[], where: string) {
  for (const g of got) {
    const hall = g.categoryId ? HIDDEN_HALL_NAME[g.categoryId] : undefined;
    assert.ok(!hall, `${where}:搜到了「${hall}」厅的游戏 ${g.code}(/v2 不显示这一类)`);
    assert.ok(g.categoryId !== null && Object.values(HALL_IDS).includes(g.categoryId), `${where}:搜到了不在 /v2 大厅里的游戏 ${g.code}`);
  }
}

// ── ① 行为 ──────────────────────────────────────────────────────────────

test('① 搜索弹层:全站搜「全部」分组 —— 三类厅的游戏不出现,其余照常', () => {
  const got = v2SearchPanelItems(ITEMS, { searching: true, grouped: false, groupHall: null, hallIds: HALL_IDS });
  assertNoHidden(got, '搜索弹层「全部」');
  assert.deepEqual(got.map((g) => g.code), VISIBLE, '能看到的厅的游戏被一起滤掉了');
});

test('① 搜索弹层:关键字不足 2 字按「全部」浏览 —— 同样不出现', () => {
  const got = v2SearchPanelItems(ITEMS, { searching: false, grouped: false, groupHall: null, hallIds: HALL_IDS });
  assertNoHidden(got, '搜索弹层浏览「全部」');
  assert.deepEqual(got.map((g) => g.code), VISIBLE);
});

test('① 搜索弹层:全站搜按分组胶囊筛 —— 只留该分组的厅,三类厅不出现', () => {
  const got = v2SearchPanelItems(ITEMS, { searching: true, grouped: true, groupHall: 'h-egame', hallIds: HALL_IDS });
  assertNoHidden(got, '搜索弹层「电子」');
  assert.deepEqual(got.map((g) => g.code), ['pg-fortune']);
});

test('① 宽屏搜索框:一次取回的结果里三类厅不出现;条数按滤后算、不再续取', () => {
  const got = v2WideSearchPage({ items: ITEMS, total: 400, nextOffset: 120 }, HALL_IDS);
  assertNoHidden(got.items, '宽屏搜索框');
  assert.deepEqual(got.items.map((g) => g.code), VISIBLE);
  assert.equal(got.total, VISIBLE.length, '总数还按接口的(含三类厅)算 —— 分页会多出空页');
  assert.equal(got.nextOffset, null, '还会按接口偏移续取 —— 续回来的那页没滤');
});

test('① 没有分类的游戏、tenant 自建分类的游戏同样不在 /v2 大厅 → 搜索也不出', () => {
  const got = v2OnlyShownHalls([{ code: 'a', categoryId: null }, { code: 'b', categoryId: 'h-tenant-own' }, { code: 'c', categoryId: 'h-live' }], HALL_IDS);
  assert.deepEqual(got.map((g) => g.code), ['c']);
});

test('① 不显示的厅 = 内置分类里不在 V2_HALL_MAP 的那几个:今天正是棋牌 / 加密指数 / 原创', () => {
  assert.deepEqual(v2HiddenHalls(builtins()).map((c) => c.label), ['棋牌', '加密指数', '原创']);
});

// ── ② 一份口径(接线)───────────────────────────────────────────────────

test('② 口径只在 V2_HALL_MAP:露出的厅从它推,不显示的厅 = 内置分类减去它', () => {
  const src = code(read(HALLMAP));
  assert.match(fnBody(src, 'v2ShownHallKeys'), /Object\.values\(V2_HALL_MAP\)/);
  assert.match(fnBody(src, 'v2HiddenHalls'), /const shown = v2ShownHallKeys\(\);/);
  // 改映射 → 不显示的那份跟着变(证明不是另一份名单)
  const shownKeys = new Set(Object.values(V2_HALL_MAP).filter(Boolean));
  for (const c of builtins()) {
    assert.equal(v2HiddenHalls([c]).length === 0, shownKeys.has(c.key), `${c.key} 的显示与否与 V2_HALL_MAP 对不上`);
  }
});

test('② 大厅与搜索同一份厅 id:页面服务端按 V2_HALL_MAP 查出 hallIds,搜索只认 hallIds 里的厅', () => {
  const page = code(read(PAGE));
  assert.match(page, /V2_HALL_MAP\[c\]/);
  assert.match(page, /hallIds=\{hallIds\}/);
  const src = code(read(HALLMAP));
  assert.match(fnBody(src, 'v2SearchPanelItems'), /v2OnlyShownHalls\(items, o\.hallIds\)/, '搜索弹层的结果没经过 v2OnlyShownHalls');
  assert.match(fnBody(src, 'v2WideSearchPage'), /v2OnlyShownHalls\(page\.items, hallIds\)/, '宽屏搜索的结果没经过 v2OnlyShownHalls');
});

test('② 搜索弹层:结果与记下的可点目录都走 v2SearchPanelItems(带大厅那份 hallIds)', () => {
  const src = code(read(SEARCH));
  assert.match(src, /const shown = v2SearchPanelItems\(r\.data\.items, \{ searching, grouped: !!groupCat, groupHall, hallIds \}\);/);
  assert.match(src, /remember\(shown\);/);
  assert.match(src, /setItems\(shown\);/);
  assert.ok(!/remember\(r\.data\.items\)|setItems\(r\.data\.items|items\.filter\(/.test(src), '搜索弹层里还有没经过 v2SearchPanelItems 的结果 / 自己的筛选');
});

test('② 宽屏搜索框:带关键字的那次取数按搜索上限取、经 v2WideSearchPage(hallIds) 再进列表', () => {
  const eff = regionFrom(read(LOBBY), '// 筛选变了', '// 宽屏搜索框:', '筛选 effect');
  assert.match(code(eff), /limit: filter\.q \? V2_SEARCH_LIMIT : V2_MOBILE_PAGE/);
  assert.match(code(eff), /const next = filter\.q \? v2WideSearchPage\(r\.data, hallIds\) : r\.data;\s*remember\(next\.items\);\s*setList\(next\);/);
});

test('② 后台说明:不显示的厅名由服务端按 V2_HALL_MAP 从内置分类表取,一路传到开关说明', () => {
  assert.match(code(read(CONFIG_PAGE)), /v2HiddenHalls\(BUILTIN_CATEGORIES\)\.map\(\(c\) => c\.label\)/);
  assert.match(code(read(CONFIG_CLIENT)), /<SettingsForm v2HiddenHalls=\{v2HiddenHalls\} \/>/);
  assert.match(code(read(SETTINGS)), /extra=\{playerUiV2Help\(v2HiddenHalls, origin\)\}/);
});

test('② 不另写名单:相关文件里没有三类厅的名字或 key', () => {
  for (const f of [HALLMAP, SEARCH, LOBBY, PAGE, SETTINGS, CONFIG_CLIENT, CONFIG_PAGE]) {
    const hit = code(read(f)).match(/原创|棋牌|加密指数|'inhouse'|'boardcard'|'cryptoindex'/);
    assert.ok(!hit, `${f} 里手写了「${hit?.[0]}」—— 「/v2 不显示哪些厅」只许从 V2_HALL_MAP 推`);
  }
});

// ── ③ 后台说明 ───────────────────────────────────────────────────────────

test('③ 开关说明:写明哪几类在新版不显示、去哪改分类、/v2 访问地址', () => {
  const t = playerUiV2Help(['棋牌', '加密指数', '原创'], null);
  for (const n of ['棋牌', '加密指数', '原创']) assert.ok(t.includes(`「${n}」`), `说明里没有「${n}」厅`);
  assert.match(t, /新版里不显示/, '说明里没说这几类在新版不显示');
  assert.match(t, /「游戏上架」/, '说明里没说去哪改分类');
  assert.match(t, /本站地址 \+ \/v2/, '说明里没有 /v2 访问地址');
  assert.match(t, /切换即时保存/);
});

test('③ 开关说明:拿得到本站地址就给真实的 /v2 地址;厅名只用传进来的那份', () => {
  const t = playerUiV2Help(['某厅'], 'https://brand-a.example.com');
  assert.ok(t.includes('https://brand-a.example.com/v2'), '拿到本站地址后没显示真实的 /v2 地址');
  assert.ok(t.includes('「某厅」') && !/原创|棋牌|加密指数/.test(t), '厅名不是从参数取的');
});
