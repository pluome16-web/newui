import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { V2_GAME_CATEGORIES, v2DockActive } from '../src/lib/v2/actions';
import { safeV2Next } from '../src/lib/v2/nextPath';
import {
  V2_HALL_MAP, V2_LOBBY_TABS, v2CardShape, v2GamesIndexHref, v2HallKey, v2LobbyTab, v2PageWindow,
  v2PlayHref, v2PlayLoginHref,
} from '../src/components/v2/pages/games/hallMap';
import { v2Browse } from '../src/components/v2/pages/games/browse';
import { sideState } from '../src/components/v2/shell/PcFrame';
import { v2NavActive } from '../src/components/v2/pages/auth/homeBehind';
import { V2_NETWORK_ERROR, v2BrowseUrl } from '../src/lib/v2/api';
import { regionFrom } from './sliceAt';
import { v2NoCoverBackground, v2NoCoverGrad } from '../src/components/v2/pages/games/noCover';
import { gameGrad } from '../src/components/lobby/GameTile';

// /v2 游戏大厅(战役「新玩家前端 /v2 接入」P3):设计稿分类 ↔ 平台厅对应表 · `?play=` 回跳只在本租户目录里查 ·
// 浏览接口包装 · 页面接线 · 宽屏侧栏「首页 / 游戏」判定与底栏同一份(D-670 ④)。
// 纯函数两个方向断;接线单独成条(函数写对、接错地方,故障形态一样)。

const read = (p: string) => readFileSync(p, 'utf8');
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/[^\n'"`]*$/gm, '');

const PAGE = 'src/app/v2/games/[cat]/page.tsx';
const INDEX = 'src/app/v2/games/page.tsx';
const LOBBY = 'src/components/v2/pages/games/GamesLobby.tsx';
const SEARCH = 'src/components/v2/pages/games/SearchPanel.tsx';
const PCFRAME = 'src/components/v2/shell/PcFrame.tsx';

// ── 对应表(data-map §3 M5)──────────────────────────────────────────────

const EXPECTED: Record<string, string | null> = {
  lottery: 'lottery', slots: 'egame', live: 'live', sports: 'sports', fish: 'fishing', 'fish-db': null, chain: null,
};

test('对应表:七个设计稿分类正好七项,与 V2_GAME_CATEGORIES 一一对应', () => {
  assert.deepEqual(Object.keys(V2_HALL_MAP).sort(), [...V2_GAME_CATEGORIES].sort());
  assert.deepEqual({ ...V2_HALL_MAP }, EXPECTED);
});

for (const [cat, key] of Object.entries(EXPECTED)) {
  test(`对应表:${cat} → ${key ?? '空厅'}`, () => {
    assert.equal(v2HallKey(cat), key);
  });
}

test('对应表:对上的 key 都是平台内置分类的稳定 key(gameCategories.ts BUILTIN_CATEGORIES)', () => {
  const src = code(read('src/lib/gameCategories.ts'));
  const block = regionFrom(src, 'export const BUILTIN_CATEGORIES', '];', 'BUILTIN_CATEGORIES');
  const keys = [...block.matchAll(/key: '([a-z]+)'/g)].map((m) => m[1]);
  assert.ok(keys.length >= 6, `只读到 ${keys.length} 个内置 key —— 截取塌了`);
  for (const k of Object.values(EXPECTED)) if (k) assert.ok(keys.includes(k), `${k} 不是内置分类 key`);
});

test('对应表:不认识的分类、原型链上的名字都不对', () => {
  for (const bad of ['abc', '', 'egame', 'toString', '__proto__', 'constructor', 'Slots']) assert.equal(v2HallKey(bad), null, bad);
});

test('分类栏:六项按设计稿顺序;fish-db 点亮捕鱼;其余点亮自己', () => {
  assert.deepEqual([...V2_LOBBY_TABS], ['lottery', 'slots', 'live', 'sports', 'fish', 'chain']);
  assert.equal(v2LobbyTab('fish-db'), 'fish');
  for (const c of V2_LOBBY_TABS) assert.equal(v2LobbyTab(c), c);
});

test('卡片形态:电子 / 彩票三列方卡,其余横幅卡', () => {
  assert.equal(v2CardShape('slots'), 'tile');
  assert.equal(v2CardShape('lottery'), 'tile');
  for (const c of ['live', 'sports', 'fish', 'fish-db', 'chain']) assert.equal(v2CardShape(c), 'banner', c);
});

test('/v2/games 去设计稿顺序的第一个分类', () => {
  assert.equal(v2GamesIndexHref(), `/v2/games/${V2_GAME_CATEGORIES[0]}`);
  assert.equal(v2GamesIndexHref(), '/v2/games/lottery');
});

// ── `?play=`:只在本租户目录里查 ──────────────────────────────────────────

const TENANT_A = [
  { code: 'dice', href: '/games/dice', maskLabel: null },
  { code: 'PG_mahjong', href: '/games/launch/PG_mahjong', maskLabel: null },
  { code: 'old_slot', href: '/games/launch/old_slot', maskLabel: '维护中' },
];
/** 只有别的租户上架的那一款(本租户目录里没有)。 */
const ONLY_IN_B = 'crash';

test('回跳:目录里查得到 → 用目录给的 href', () => {
  assert.equal(v2PlayHref(TENANT_A, 'dice'), '/games/dice');
  assert.equal(v2PlayHref(TENANT_A, 'PG_mahjong'), '/games/launch/PG_mahjong');
});

test('回跳:目录里查不到的 code 不许跳(本租户没有的 / 别的租户才有的 / 拼出来的地址)', () => {
  assert.equal(v2PlayHref(TENANT_A, 'no-such-game'), null, '本租户没有的 code 跳了');
  assert.equal(v2PlayHref(TENANT_A, ONLY_IN_B), null, '别的租户才有的 code 跳了');
  assert.equal(v2PlayHref(TENANT_A, '//evil.example'), null);
  assert.equal(v2PlayHref(TENANT_A, 'https://evil.example/x'), null);
  assert.equal(v2PlayHref(TENANT_A, '../admin'), null);
  assert.equal(v2PlayHref(TENANT_A, 'DICE'), null, '大小写不同也算查到了');
  assert.equal(v2PlayHref([], 'dice'), null, '空目录也跳了');
});

test('回跳:维护中 / 落点不是站内路径 / 参数不是字符串 → 不跳', () => {
  assert.equal(v2PlayHref(TENANT_A, 'old_slot'), null);
  assert.equal(v2PlayHref([{ code: 'x', href: 'https://evil.example', maskLabel: null }], 'x'), null);
  assert.equal(v2PlayHref([{ code: 'x', href: '//evil.example', maskLabel: null }], 'x'), null);
  for (const bad of [undefined, null, 1, ['dice'], '', 'a'.repeat(201)]) assert.equal(v2PlayHref(TENANT_A, bad), null, String(bad));
});

test('回跳:未登录点游戏去 /v2/login,next 是带 play 的大厅地址且过得了 safeV2Next', () => {
  const href = v2PlayLoginHref('slots', 'PG_mahjong');
  assert.equal(href, '/v2/login?next=%2Fv2%2Fgames%2Fslots%3Fplay%3DPG_mahjong');
  const next = decodeURIComponent(href.slice('/v2/login?next='.length));
  assert.equal(safeV2Next(next), next, '回跳地址被 safeV2Next 打回 /v2 —— 登录后回不到大厅');
  const odd = v2PlayLoginHref('fish', 'a&b=c/d');
  assert.equal(decodeURIComponent(odd.slice('/v2/login?next='.length)), '/v2/games/fish?play=a%26b%3Dc%2Fd');
});

// ── 浏览接口与分页 ────────────────────────────────────────────────────────

test('浏览地址:参数原样交给 /api/games/browse,没有租户参数', () => {
  assert.equal(v2BrowseUrl({}), '/api/games/browse');
  assert.equal(v2BrowseUrl({ hall: 'h1', sub: 'prov:JILI', offset: 60, limit: 60 }), '/api/games/browse?hall=h1&sub=prov%3AJILI&offset=60&limit=60');
  assert.equal(v2BrowseUrl({ q: '麻将', limit: 120 }), `/api/games/browse?q=${encodeURIComponent('麻将')}&limit=120`);
  assert.ok(!/tenant/i.test(v2BrowseUrl({ hall: 'h', q: 'x', sub: 's', offset: 1, limit: 2 })));
});

test('分页条:页码窗口至多 9 个、含当前页、不越界', () => {
  assert.deepEqual(v2PageWindow(0, 1), [0]);
  assert.deepEqual(v2PageWindow(0, 3), [0, 1, 2]);
  assert.deepEqual(v2PageWindow(0, 70), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(v2PageWindow(69, 70), [61, 62, 63, 64, 65, 66, 67, 68, 69]);
  assert.deepEqual(v2PageWindow(30, 70), [26, 27, 28, 29, 30, 31, 32, 33, 34]);
  assert.deepEqual(v2PageWindow(0, 0), []);
});

function stubFetch(responses: Array<{ status: number; json: unknown } | 'network'>) {
  const calls: string[] = [];
  const original = globalThis.fetch;
  let i = 0;
  globalThis.fetch = (async (url: string | URL | Request) => {
    calls.push(String(url));
    const r = responses[Math.min(i++, responses.length - 1)];
    if (r === 'network') throw new TypeError('fetch failed');
    return new Response(JSON.stringify(r.json), { status: r.status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test('浏览接口:成功按 V2Result 给 items / total / nextOffset,只取大厅要的字段', async () => {
  const s = stubFetch([{ status: 200, json: { ok: true, data: { items: [{ code: 'c1', name: '一', href: '/games/c1', imageUrl: '/i.png', extra: 'x' }], total: 61, nextOffset: 60 } } }]);
  try {
    const r = await v2Browse({ hall: 'h1', offset: 0, limit: 60 });
    assert.deepEqual(r, { ok: true, data: { items: [{ code: 'c1', name: '一', href: '/games/c1', imageUrl: '/i.png', pcImageUrl: null, emoji: null, maskLabel: null, categoryId: null, categoryLabel: null }], total: 61, nextOffset: 60 } });
    assert.deepEqual(s.calls, ['/api/games/browse?hall=h1&limit=60']);
  } finally {
    s.restore();
  }
});

test('浏览接口:失败原样透出接口的话;网络断给统一话术;都只请求一次', async () => {
  let s = stubFetch([{ status: 500, json: { ok: false, error: '服务暂时不可用' } }, { status: 200, json: { ok: true, data: { items: [] } } }]);
  try {
    assert.deepEqual(await v2Browse({ q: 'ab' }), { ok: false, status: 500, message: '服务暂时不可用' });
    assert.equal(s.calls.length, 1, '失败后重试了');
  } finally {
    s.restore();
  }
  s = stubFetch(['network']);
  try {
    assert.deepEqual(await v2Browse({ q: 'ab' }), { ok: false, status: 0, message: V2_NETWORK_ERROR });
    assert.equal(s.calls.length, 1);
  } finally {
    s.restore();
  }
});

// ── 接线 ─────────────────────────────────────────────────────────────────

test('接线:大厅页只认七个分类,其余 notFound();开关闸在第一句', () => {
  const src = code(read(PAGE));
  const body = regionFrom(src, 'export default async function', null, '大厅页默认导出');
  assert.match(body, /^[\s\S]*?\)\s*\{\s*await requirePlayerUiV2\(\);/);
  assert.match(body, /if \(!V2_GAME_CATEGORIES\.includes\(cat\)\) notFound\(\);/);
});

test('接线:首屏走旧大厅同一个函数 hallPage(tenant.id, 厅 id),厅 id 按对应表的 key 查', () => {
  const src = code(read(PAGE));
  assert.match(src, /hallPage\(tenant\.id, hall\)/);
  assert.match(src, /maps\.byKey\.get\(key\)/);
  assert.match(src, /V2_HALL_MAP\[c\]/);
  assert.match(src, /hall = key \? hallIds\[cat\] : null/);
});

test('接线:?play= 只在已登录(会话租户 = 本域名租户)时、只用本租户目录查出来的 href 重定向', () => {
  const src = code(read(PAGE));
  assert.match(src, /const loggedIn = !!\(tenant && user && user\.tenantId === tenant\.id\);/);
  assert.match(src, /if \(loggedIn && tenant && typeof play === 'string' && play\)/);
  assert.match(src, /browseGames\(tenant\.id, \{ q: play/);
  assert.match(src, /href = v2PlayHref\(found\.items, play\);/);
  const redirects = [...src.matchAll(/redirect\(([^)]*)\)/g)].map((m) => m[1]);
  assert.deepEqual(redirects, ['href'], `大厅页的重定向不止目录查出来的那一个:${JSON.stringify(redirects)}`);
});

test('接线:/v2/games 第一句过开关闸,再去第一个分类', () => {
  const body = regionFrom(code(read(INDEX)), 'export default async function', null, '/v2/games 默认导出');
  assert.match(body, /^[\s\S]*?\)\s*\{\s*await requirePlayerUiV2\(\);\s*redirect\(v2GamesIndexHref\(\)\);/);
});

test('接线:点游戏只用已取回目录里这一款的 href,不拼地址;未登录去带 play 的登录地址', () => {
  const src = code(read(LOBBY));
  const handler = regionFrom(src, "useV2Action('game/'", '});', 'game/ 动作');
  assert.match(handler, /const g = known\.current\.get\(code\);/);
  assert.match(handler, /if \(member\) window\.location\.assign\(g\.href\);/);
  assert.match(handler, /else router\.push\(v2PlayLoginHref\(cat, g\.code\)\);/);
  assert.ok(!/`\/games\/\$\{|'\/games\/' \+|"\/games\/" \+/.test(src), '大厅组件里出现了拼游戏地址的写法');
  assert.ok(!/`\/games\/\$\{/.test(code(read(SEARCH))), '搜索面板里出现了拼游戏地址的写法');
});

// T02c 改写(原条「…(页面内包装),不改 api.ts」):请求收进 api.ts 是 T02c 卡第 2 节第 3 项的要求,
// 原断言「api.ts 里没有 games/browse」钉的是 P3 当时的写面,不是行为;行为(翻页 / 搜索 / 厂商都走 v2Browse)原样保留。
test('接线:翻页 / 搜索 / 厂商筛选都走 v2Browse,请求本身在 api.ts 的 v2GamesBrowse(T02c 收编)', () => {
  const lobby = code(read(LOBBY));
  assert.match(lobby, /useV2Action\('vendor\/'/);
  assert.match(lobby, /useV2Action\('search'/);
  assert.match(lobby, /useV2Action\('page\/'/);
  assert.ok((lobby.match(/v2Browse\(/g) ?? []).length >= 3);
  assert.match(code(read(SEARCH)), /v2Browse\(/);
  const browse = code(read('src/components/v2/pages/games/browse.ts'));
  assert.match(browse, /await v2GamesBrowse\(p\)/, 'browse.ts 没走 api.ts 的 v2GamesBrowse');
  assert.ok(!/fetch\(/.test(browse), 'browse.ts 里还有自己的 fetch');
  assert.match(code(read('src/lib/v2/api.ts')), /export function v2GamesBrowse\(p: V2BrowseQuery\) \{\n\s+return call<V2BrowseRaw>\('GET', v2BrowseUrl\(p\)/);
});

// T02c 改写(原条「大厅不用 pc-empty / pc-footer」):`.pc-empty` 已在 shell.css 加护栏(v2Engine「旧站撞名」钉着),
// 宽屏空态按设计稿换成它;`.pc-footer` 仍未护栏(D-674 ②),照旧不许用。
test('接线:大厅不用还没护栏的 pc-footer;宽屏空态用设计稿 .pc-empty,手机空态仍是 .catalog-empty', () => {
  for (const f of [LOBBY, SEARCH, PAGE]) assert.ok(!/["'\s]pc-footer["'\s]/.test(read(f)), f);
  const lobby = code(read(LOBBY));
  assert.match(lobby, /<div className="pc-empty">\s*\{text\}<button type="button" data-action=\{action\}>\{button\}<\/button>/, '宽屏空态不是设计稿 .pc-empty 结构(一句 + 一个按钮)');
  assert.match(lobby, /<div className="catalog-empty">\s*<strong>\{title\}<\/strong>\{text\}<br \/>/, '手机空态被改了');
  const wide = regionFrom(lobby, '<V2Wide>', '</V2Wide>', '宽屏段');
  assert.match(wide, /\{empty \? pcEmptyFor\(\) : \(/, '宽屏结果区空态没换成 .pc-empty');
  assert.ok(!/emptyFor\(\)/.test(wide.replace(/pcEmptyFor\(\)/g, '')), '宽屏段还在用手机空态');
  const mobile = regionFrom(lobby, '<div className="f222 board game-board"', '<V2Wide>', '手机段');
  assert.match(mobile, /\{emptyFor\(\)\}/, '手机空态没接');
  assert.ok(!/pcEmptyFor/.test(mobile), '手机段用了宽屏空态');
});

// ── 宽屏侧栏(D-670 ④)────────────────────────────────────────────────────

// 勘误(X12 · D-712):原断言「sideState 直接调 v2DockActive」——判定一份的要求不变,但登录 / 注册背后挂首页之后,
// 底栏与侧栏共用的那一份是 `pages/auth/homeBehind.ts` 的 v2NavActive(名单内 → 首页,其余取 v2DockActive);侧栏改调它。
test('侧栏:「首页 / 游戏」判定调用底栏那份 v2NavActive(其余取 v2DockActive),不自己比地址', () => {
  const src = code(read(PCFRAME));
  const body = regionFrom(src, 'function sideState', '\n}', 'PcFrame sideState');
  assert.match(body, /v2NavActive\(pathname\)/, '侧栏首页 / 游戏判定没调底栏那份 v2NavActive');
  assert.ok(!/pathname === ['"]\/v2/.test(body), '侧栏又自己比 /v2 地址判首页了');
  assert.match(src, /import \{ v2NavActive \} from '@\/components\/v2\/pages\/auth\/homeBehind';/);
  assert.match(code(read('src/components/v2/common/Dock.tsx')), /const active = v2NavActive\(usePathname\(\) \?\? ''\);/, '底栏没调同一份 v2NavActive');
});

// D-682(T02c 返修):宽屏登录 / 注册背后挂首页,侧栏选中「首页」。
// 勘误(X12 · D-712):原判定「底栏(手机登录卡背后是空白,D-678 ①)仍不选中」被 PO 推翻(§7 Q11 5①B:手机也盖在首页上),
// 现在底栏与侧栏同一份(v2NavActive)都选中「首页」;按地址认页面的 v2DockActive 本身不变(登录页不是首页地址)。
test('侧栏 / 底栏:/v2/login、/v2/register 都选中「首页」(背后挂首页,同设计稿);v2DockActive 本身不把它们认作首页', () => {
  for (const p of ['/v2/login', '/v2/register']) {
    assert.deepEqual(sideState(p), { primary: 'home', section: null }, `侧栏在 ${p} 没选中首页`);
    assert.equal(v2NavActive(p), 'home', `底栏在 ${p} 没选中首页`);
    assert.notEqual(v2DockActive(p), 'home', `v2DockActive 在 ${p} 被改成首页了(例外只该在 v2NavActive 的名单里)`);
  }
  // 例外只这两条,其余照旧取 v2DockActive
  assert.deepEqual(sideState('/v2/games/fish-db'), { primary: 'games', section: 'fish' });
  assert.deepEqual(sideState('/v2/offers'), { primary: null, section: null });
  assert.deepEqual(sideState('/v2/login/x'), { primary: null, section: null });
  assert.deepEqual(sideState('/v2'), { primary: 'home', section: null });
});

test('侧栏:v2DockActive 在大厅各分类判「游戏」、在 /v2 判「首页」(侧栏同口径的前提)', () => {
  for (const c of V2_GAME_CATEGORIES) assert.equal(v2DockActive(`/v2/games/${c}`), 'games', c);
  assert.equal(v2DockActive('/v2'), 'home');
  assert.equal(v2DockActive('/v2/offers'), 'offers');
});

// ── 没封面图的兜底(P3 返修,D-677):照旧大厅手机卡 —— 按 code 的渐变 + 目录给的 emoji ──────────

test('无封面兜底:渐变与旧大厅 gameGrad 逐 code 同值(色表是抄的,这条把口径钉回旧那一份)', () => {
  const codes = ['dice', 'coinflip', 'limbo', 'plinko', 'crash', 'mines', 'keno', 'hilo', ''];
  for (let i = 0; i < 300; i++) codes.push(`g${i}-${(i * 7919).toString(36)}`);
  const seen = new Set<string>();
  for (const c of codes) {
    assert.deepEqual([...v2NoCoverGrad(c)], [...gameGrad(c)], `code=${JSON.stringify(c)} 与旧大厅的渐变不一样`);
    seen.add(v2NoCoverGrad(c).join());
  }
  // 前置断言:样本要把十组颜色都走到,否则「同值」只证明了其中几组
  assert.equal(seen.size, 10, `样本只覆盖到 ${seen.size} 组渐变`);
  assert.equal(v2NoCoverBackground('dice'), `linear-gradient(160deg, ${gameGrad('dice')[0]}, ${gameGrad('dice')[1]})`);
});

test('无封面兜底:接口给的 emoji 收进大厅游戏字段;没给就是 null', async () => {
  const s = stubFetch([{ status: 200, json: { ok: true, data: { items: [{ code: 'dice', name: '骰子', href: '/games/dice', emoji: '🎲' }, { code: 'x', name: 'X', href: '/games/x' }], total: 2, nextOffset: null } } }]);
  try {
    const r = await v2Browse({ hall: 'h1' });
    assert.ok(r.ok);
    assert.deepEqual(r.data.items.map((g) => g.emoji), ['🎲', null]);
  } finally {
    s.restore();
  }
});

test('接线:手机卡 / 横幅卡 / 宽屏卡 / 搜索结果没封面时都用 noCover 的渐变 + emoji,不再铺设计稿主色', () => {
  const lobby = code(read('src/components/v2/pages/games/GamesLobby.tsx'));
  const search = code(read('src/components/v2/pages/games/SearchPanel.tsx'));
  assert.doesNotMatch(lobby, /var\(--teal\)/, '封面兜底又成了一块纯色');
  assert.equal((lobby.match(/style=\{src \? undefined : noCover\(g\)\}/g) ?? []).length, 2, '手机方卡 / 横幅卡没走 noCover');
  assert.equal((lobby.match(/<NoCoverGlyph g=\{g\}/g) ?? []).length, 3, '手机方卡 / 横幅卡 / 宽屏卡少画了 emoji');
  assert.match(lobby, /background: v2NoCoverBackground\(g\.code\)/);
  assert.match(search, /background: v2NoCoverBackground\(g\.code\)[^}]*\}\}>\{g\.emoji\}/, '搜索结果没封面时没走同一份兜底');
});
