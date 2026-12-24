import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { V2_ENTRIES, V2_SUPPORT_ACTION } from '../src/lib/v2/entries';
import { COMING_SOON_NAMES, COMING_SOON_TEXT, comingSoonFor } from '../src/lib/v2/comingSoon';
import { safeV2Next, v2LoginHref, V2_HOME } from '../src/lib/v2/nextPath';
import { v2ActionTarget, v2DockActive } from '../src/lib/v2/actions';
import { isV2Wide, v2ScaleVars, V2_WIDE_QUERY } from '../src/lib/v2/wide';
import { carouselStep } from '../src/lib/v2/carousel';
import { v2Login, v2Register, v2Logout, v2Wallet, v2BigWinsFeed, v2ReferralPrefill, v2GamesBrowse, V2_NETWORK_ERROR } from '../src/lib/v2/api';
import { regionFrom } from './sliceAt';
import { repoFiles } from './scanFiles';

// /v2 交互地基(战役「新玩家前端 /v2 接入」T02):「暂未开放」映射表 · 登录回跳 · 公共动作分派 ·
// 宽屏判定 · 轮播换页 · 接口客户端 · 外壳接线 · 参考模板。
// 纯函数一律两个方向断(该命中的每一个各一条、不该命中的各一条,纪律 ②⁷);
// 接线单独成条(纪律 ②⁗:函数写对、接错地方,故障形态一样)。

const read = (p: string) => readFileSync(p, 'utf8');
/** 去注释:块注释与整行 / 行尾 `//` 注释。 */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/[^\n'"`]*$/gm, '');

// ── 「暂未开放」映射表 ────────────────────────────────────────────────────

/** design-diff.md §4.1 表里的名称(两版模板的 `info/*` 去重结果)。 */
function designDiffInfoNames(): string[] {
  const md = read('docs/campaigns/2026-12-19-new-ui-v2/design-diff.md');
  const table = regionFrom(md, '### 4.1', '### 4.2', 'design-diff §4.1 的 info 表');
  const names: string[] = [];
  for (const m of table.matchAll(/^\| (\d+) \| ([^|]+?) \| (\d+) \|/gm)) names.push(m[2].trim());
  return names;
}

// 勘误(战役 2026-12-24-v2-features T01):原判定「18 种全在『暂未开放』表里」随第二批逐个接真页面作废,
// 改成「18 种 = 仍弹的 + 已接入的(`src/lib/v2/entries.ts`)」,一个不多一个不少、同名不同时在两张表。
test('暂未开放:仍弹的 + 已接入的 = design-diff §4.1 的 18 种,一个不多一个不少', () => {
  const fromDoc = designDiffInfoNames();
  assert.equal(fromDoc.length, 18, `design-diff §4.1 表里解析出 ${fromDoc.length} 行 —— 表格式变了,对账会空转`);
  const wired = [...V2_ENTRIES.keys(), V2_SUPPORT_ACTION].filter((k) => k.startsWith('info/')).map((k) => k.slice('info/'.length));
  assert.deepEqual([...COMING_SOON_NAMES, ...wired].sort(), [...fromDoc].sort(), '仍弹的 + 已接入的 与 design-diff §4.1 不一致');
});

// 勘误(T03):「联系客服」「忘记密码」「公告」「消息」也已接入,各自的断言在 `test/v2Entries.test.ts` · `test/v2Support.test.ts`。
// 勘误(T01):「资金明细」「盈亏报表」已接真页面,从这份清单移走,各自的断言在 `test/v2Entries.test.ts`。
// 「投注记录」同上(T02)。「安全中心」同上(T04)。
// 「VIP特权」「代理」同上(T05)。「钱包管理」同上(T06)。
// 每个名称各一条(不合成 some):删掉表里任何一个,恰好那一条红、点名那个名称。
for (const name of [
  'APP下载', '提款', '转账',
  'TG小程序', '新手教程', '相关条款', '隐私政策',
]) {
  test(`暂未开放:info/${name} 命中,弹统一文案`, () => {
    assert.deepEqual(comingSoonFor(`info/${name}`), { title: name, text: COMING_SOON_TEXT }, `info/${name} 没有映射到「暂未开放」`);
  });
}

test('暂未开放:统一文案就是「暂未开放」', () => {
  assert.equal(COMING_SOON_TEXT, '暂未开放');
});

test('暂未开放:「收回额度」recover 弹「暂未开放」,标题「收回额度」(PO D-673 ③,P4 加)', () => {
  assert.deepEqual(comingSoonFor('recover'), { title: '收回额度', text: COMING_SOON_TEXT }, 'recover 没映射到「暂未开放」');
  assert.deepEqual(v2ActionTarget('recover', true), { kind: 'comingSoon', title: '收回额度', text: COMING_SOON_TEXT }, '公共分派没接 recover');
  assert.equal(comingSoonFor('info/收回额度'), null, '收回额度只认 recover 这个动作,不进 18 种 info 名称表');
  for (const bad of ['recover/', 'Recover', 'recoverx', 'toString', '__proto__']) assert.equal(comingSoonFor(bad), null, bad);
});

test('暂未开放:随手造的 info/不存在 与非 info 动作不命中', () => {
  assert.equal(comingSoonFor('info/不存在'), null);
  assert.equal(comingSoonFor('info/'), null);
  assert.equal(comingSoonFor('代理'), null, '没有 info/ 前缀不该命中');
  assert.equal(comingSoonFor('info/代理x'), null, '名称要整串相等');
  assert.equal(comingSoonFor('home'), null);
});

// ── 登录回跳 next ─────────────────────────────────────────────────────────

test('回跳:/v2 下的站内路径原样通过(含查询串与锚点)', () => {
  for (const ok of ['/v2', '/v2/games/slots', '/v2/me', '/v2/games/slots?play=abc', '/v2?x=1', '/v2#top', '/v2/']) {
    assert.equal(safeV2Next(ok), ok, `${ok} 应该通过`);
  }
});

for (const bad of [
  'https://evil.example',
  '//evil.example',
  '//evil.example/v2',
  '/promotions',
  '/v2x',
  '/v2025/games',
  'javascript:alert(1)',
  '/\\evil.example',
  '/v2/../promotions',
  '/v2/%2e%2e/promotions',
  '/v2/%2E%2E',
  'v2/games',
  ' /v2',
  '/v2\n',
  '',
]) {
  test(`回跳:${JSON.stringify(bad)} 一律回 /v2`, () => {
    assert.equal(safeV2Next(bad), V2_HOME, `${JSON.stringify(bad)} 没被拒 —— 开放跳转`);
  });
}

test('回跳:非字符串一律回 /v2', () => {
  for (const v of [undefined, null, 1, ['/v2/me'], {}]) assert.equal(safeV2Next(v), V2_HOME);
});

test('回跳:登录地址带的是判过的 next', () => {
  assert.equal(v2LoginHref('/v2/me'), '/v2/login?next=%2Fv2%2Fme');
  assert.equal(v2LoginHref('https://evil.example'), '/v2/login?next=%2Fv2');
});

// ── 公共动作分派 / 底栏 ────────────────────────────────────────────────────

test('分派:导航动作去 /v2 的对应地址', () => {
  assert.deepEqual(v2ActionTarget('home', false), { kind: 'href', href: '/v2' });
  assert.deepEqual(v2ActionTarget('offers', false), { kind: 'href', href: '/v2/offers' });
  assert.deepEqual(v2ActionTarget('login', false), { kind: 'href', href: '/v2/login' });
  assert.deepEqual(v2ActionTarget('register', false), { kind: 'href', href: '/v2/register' });
  for (const c of ['lottery', 'slots', 'live', 'sports', 'fish', 'fish-db', 'chain']) {
    assert.deepEqual(v2ActionTarget(`games/${c}`, false), { kind: 'href', href: `/v2/games/${c}` }, `games/${c}`);
  }
  assert.deepEqual(v2ActionTarget('games/../admin', false), { kind: 'page' }, '不认识的分类不许拼进地址');
});

test('分派:个人中心需登录 —— 已登录去 /v2/me,未登录去 /v2/login?next=/v2/me', () => {
  assert.deepEqual(v2ActionTarget('account', true), { kind: 'href', href: '/v2/me' });
  assert.deepEqual(v2ActionTarget('account', false), { kind: 'href', href: '/v2/login?next=%2Fv2%2Fme' });
});

test('分派:充值已登录弹「暂未开放」(第二批才做)', () => {
  for (const a of ['deposit', 'wallet-deposit']) {
    assert.deepEqual(v2ActionTarget(a, true), { kind: 'comingSoon', title: '充值', text: COMING_SOON_TEXT }, `${a} 已登录`);
  }
});

// 勘误(§7 Q11 二 2-1 · D-706 #20 · D-712):原判定「充值未登录弹『请先登录』(D-673 ⑥,同一种弹层,不跳页)」被 PO 在 D-706 #20 推翻 ——
// 访客点充值由外壳在公共分派之前直接带去登录(`common/shellActions.ts` 的 `v2GuestDepositHref`,`test/v2HandsOnX9.test.ts` #20 钉着),
// 公共分派里那一支从 X9 起走不到,X13 删掉。这里改钉:公共分派对访客、已登录给同一句「暂未开放」,不再有「请先登录」。
test('分派:充值未登录在公共分派里与已登录同一句「暂未开放」(访客去登录由外壳 v2GuestDepositHref 先接,D-706 #20)', () => {
  for (const a of ['deposit', 'wallet-deposit']) {
    assert.deepEqual(v2ActionTarget(a, false), { kind: 'comingSoon', title: '充值', text: COMING_SOON_TEXT }, `${a} 未登录`);
  }
});

test('分派:info/* 走映射表,页面私有动作交给页面', () => {
  assert.deepEqual(v2ActionTarget('info/新手教程', false), { kind: 'comingSoon', title: '新手教程', text: COMING_SOON_TEXT });
  for (const a of ['search', 'vendor/1', 'share', 'offer-detail/0', 'info/不存在']) {
    assert.deepEqual(v2ActionTarget(a, true), { kind: 'page' }, a);
  }
});

test('底栏:按地址高亮,大厅子路径算「游戏」,不认识的地址不高亮', () => {
  assert.equal(v2DockActive('/v2'), 'home');
  assert.equal(v2DockActive('/v2/games/slots'), 'games');
  assert.equal(v2DockActive('/v2/offers'), 'offers');
  assert.equal(v2DockActive('/v2/me'), 'account');
  assert.equal(v2DockActive('/v2/login'), null);
  assert.equal(v2DockActive('/v2/gamesx'), null);
  assert.equal(v2DockActive('/v2/mex'), null);
});

// ── 宽屏判定 / 轮播 ───────────────────────────────────────────────────────

test('宽屏:只按宽度,1024 起算宽屏,1023 不算', () => {
  assert.equal(isV2Wide(1023), false);
  assert.equal(isV2Wide(1024), true);
  assert.equal(isV2Wide(1440), true);
  assert.equal(isV2Wide(375), false);
  assert.equal(isV2Wide(Number.NaN), false);
  assert.equal(V2_WIDE_QUERY, '(min-width:1024px)');
});

test('宽屏:缩放变量 —— 手机按画布宽 / 750,宽屏固定按 375 / 750', () => {
  assert.deepEqual(v2ScaleVars(375, 812, false), { '--s': '0.5', '--design-height': '1624px', '--nav-h': '62px' });
  assert.deepEqual(v2ScaleVars(1440, 900, true), { '--s': '0.5', '--design-height': '1800px', '--nav-h': '62px' });
  assert.equal(v2ScaleVars(0, 0, false), null, '还没布局时不许写出 Infinity');
});

test('轮播:换页首尾相接,下标越界收回', () => {
  assert.equal(carouselStep(0, 4, 1), 1);
  assert.equal(carouselStep(3, 4, 1), 0);
  assert.equal(carouselStep(0, 4, -1), 3);
  assert.equal(carouselStep(5, 4, 0), 1);
  assert.equal(carouselStep(2, 0, 1), 0);
});

// ── 接口客户端:失败原样透出,不重试 ────────────────────────────────────────

type Call = { url: string; method: string; body: unknown };
function stubFetch(responses: Array<{ status: number; json: unknown } | 'network'>): { calls: Call[]; restore: () => void } {
  const calls: Call[] = [];
  const original = globalThis.fetch;
  let i = 0;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const r = responses[Math.min(i++, responses.length - 1)];
    if (r === 'network') throw new TypeError('fetch failed');
    return new Response(JSON.stringify(r.json), { status: r.status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

for (const [status, message] of [
  [401, '账号或密码错误'],
  [401, '动态码错误'],
  [403, '账户已被停用'],
  [428, '需要两步验证动态码'],
  [429, '尝试过于频繁,请稍后再试'],
] as const) {
  test(`接口:登录 ${status}「${message}」原样透出,只请求一次`, async () => {
    const s = stubFetch([{ status, json: { ok: false, error: message } }, { status: 200, json: { ok: true, data: {} } }]);
    try {
      const r = await v2Login({ username: 'u1', password: 'p1', token: '123456' });
      assert.deepEqual(r, { ok: false, status, message });
      assert.equal(s.calls.length, 1, '前端重试了提交 —— PRD §3.4 不许');
      assert.equal(s.calls[0].url, '/api/auth/login');
      assert.equal(s.calls[0].method, 'POST');
      assert.deepEqual(s.calls[0].body, { username: 'u1', password: 'p1', token: '123456' }, '请求体没按接口字段原样发');
    } finally {
      s.restore();
    }
  });
}

test('接口:恢复码走 recoveryCode 字段,不塞进 token', async () => {
  const s = stubFetch([{ status: 200, json: { ok: true, data: { id: 'x' } } }]);
  try {
    const r = await v2Login({ username: 'u', password: 'p', recoveryCode: 'abcde-12345' });
    assert.deepEqual(r, { ok: true, data: { id: 'x' } });
    assert.deepEqual(s.calls[0].body, { username: 'u', password: 'p', recoveryCode: 'abcde-12345' });
  } finally {
    s.restore();
  }
});

test('接口:注册打到 /api/auth/register,字段原样;失败 message 透出', async () => {
  const s = stubFetch([{ status: 400, json: { ok: false, error: '验证码错误' } }]);
  try {
    const input = { username: 'abc', password: 'password1', confirmPassword: 'password1', captcha: '1234', email: 'a@b.c' };
    const r = await v2Register(input);
    assert.deepEqual(r, { ok: false, status: 400, message: '验证码错误' });
    assert.equal(s.calls[0].url, '/api/auth/register');
    assert.deepEqual(s.calls[0].body, input);
    assert.equal(s.calls.length, 1);
  } finally {
    s.restore();
  }
});

test('接口:网络断 → status 0 + 统一话术,不重试', async () => {
  const s = stubFetch(['network', { status: 200, json: { ok: true, data: {} } }]);
  try {
    assert.deepEqual(await v2Logout(), { ok: false, status: 0, message: V2_NETWORK_ERROR });
    assert.equal(s.calls.length, 1);
    assert.equal(s.calls[0].url, '/api/auth/logout');
  } finally {
    s.restore();
  }
});

// ── T02c 收编的三个接口:同一个 call、同一套 V2Result、同一句网络错误,不重试 ─────────────

const T02C_APIS: Array<[name: string, run: () => Promise<unknown>, url: string, okData: unknown, badShape: unknown]> = [
  ['近期大奖', () => v2BigWinsFeed(), '/api/feed?big=1', { feed: [] }, { feed: 'x' }],
  ['推广码预填', () => v2ReferralPrefill(), '/api/auth/referral-code/prefill', { code: 'ABC123' }, undefined],
  ['大厅翻页', () => v2GamesBrowse({ hall: 'h1', offset: 60, limit: 60 }), '/api/games/browse?hall=h1&offset=60&limit=60', { items: [], total: 0, nextOffset: null }, 'x'],
];
for (const [name, run, url, okData, badShape] of T02C_APIS) {
  test(`接口(T02c 收编):${name} —— GET ${url},成功给 data;失败原样透出;网络断统一话术;都只请求一次`, async () => {
    let s = stubFetch([{ status: 200, json: { ok: true, data: okData } }]);
    try {
      assert.deepEqual(await run(), { ok: true, data: okData });
      assert.deepEqual(s.calls.map((c) => [c.method, c.url]), [['GET', url]]);
    } finally { s.restore(); }
    s = stubFetch([{ status: 429, json: { ok: false, error: '请求过于频繁' } }, { status: 200, json: { ok: true, data: okData } }]);
    try {
      assert.deepEqual(await run(), { ok: false, status: 429, message: '请求过于频繁' });
      assert.equal(s.calls.length, 1, '失败后重试了');
    } finally { s.restore(); }
    s = stubFetch(['network', { status: 200, json: { ok: true, data: okData } }]);
    try {
      assert.deepEqual(await run(), { ok: false, status: 0, message: V2_NETWORK_ERROR });
      assert.equal(s.calls.length, 1);
    } finally { s.restore(); }
    if (badShape !== undefined) {
      s = stubFetch([{ status: 200, json: { ok: true, data: badShape } }]);
      try {
        assert.deepEqual(await run(), { ok: false, status: 200, message: V2_NETWORK_ERROR }, '形状不对却给了 ok');
      } finally { s.restore(); }
    }
  });
}

/** T02c:这三个接口的地址只许出现在 api.ts。页面目录(`src/components/v2/pages/**`)里一个都不许有。 */
const T02C_API_PATHS = ['/api/feed', '/api/auth/referral-code/prefill', '/api/games/browse'];
test('接口客户端只有 api.ts 一处:页面目录里不再出现近期大奖 / 推广码预填 / 大厅翻页的接口地址', () => {
  const files = repoFiles(/^src\/components\/v2\/pages\/.*\.tsx?$/);
  assert.ok(files.includes('src/components/v2/pages/home/awards.ts') && files.includes('src/components/v2/pages/auth/V2AuthView.tsx')
    && files.includes('src/components/v2/pages/games/browse.ts'), '页面目录扫描面塌了');
  const hits: string[] = [];
  for (const f of files) {
    const src = read(f);
    for (const p of T02C_API_PATHS) if (src.includes(p)) hits.push(`${f} 出现 ${p}`);
  }
  assert.deepEqual(hits, [], '这些接口地址该只在 src/lib/v2/api.ts 里');
  const api = read('src/lib/v2/api.ts');
  for (const p of T02C_API_PATHS) assert.ok(api.includes(`'${p}`), `api.ts 里没有 ${p} —— 收编没做`);
});

test('接口:钱包余额原样是字符串(最小单位),客户端不换算', async () => {
  const s = stubFetch([{ status: 200, json: { ok: true, data: { currency: 'USD', balance: '12345678901234567890', display: '123456789012345678.90', pendingWithdrawal: '0.00' } } }]);
  try {
    const r = await v2Wallet();
    assert.ok(r.ok);
    if (r.ok) assert.equal(r.data.balance, '12345678901234567890', '余额被转成了数字 —— 大额会掉精度');
    assert.equal(s.calls[0].url, '/api/wallet');
    assert.equal(s.calls[0].method, 'GET');
  } finally {
    s.restore();
  }
});

test('接口客户端:不 parseFloat / Number 金额,不引服务端层', () => {
  const src = code(read('src/lib/v2/api.ts'));
  assert.doesNotMatch(src, /parseFloat|Number\(/, 'api.ts 里出现了浮点换算');
  assert.doesNotMatch(src, /from\s+['"]@\/lib\/(?!v2\/)/, 'api.ts 引了 src/lib 下的服务端层');
  assert.doesNotMatch(src, /\bretry\b|for\s*\(|while\s*\(/, 'api.ts 里出现了重试循环');
});

// ── 接线:外壳真的接进了 /v2 布局 ────────────────────────────────────────────

test('接线:/v2 布局先过开关闸,再用 V2Shell 包住 children', () => {
  const src = code(read('src/app/v2/layout.tsx'));
  assert.match(src, /import V2Shell from '@\/components\/v2\/shell\/V2Shell';/, '布局没引外壳 V2Shell');
  const body = regionFrom(src, 'export default async function', null, '/v2 布局的默认导出');
  assert.match(body, /^[\s\S]*?\)\s*\{\s*await requirePlayerUiV2\(\);/, '开关闸不在第一句');
  // 勘误(T01 · D-765):外壳外面多包了一层站点时区 `SiteTimeProvider`,原断言 `return <V2Shell …>` 改成包在它里面(时区那条在 `test/v2ShellExtras.test.ts`)。
  assert.match(body, /return\s*\(\s*<SiteTimeProvider\b[\s\S]*?<V2Shell\b[^>]*>\s*\{children\}\s*<\/V2Shell>\s*<\/SiteTimeProvider>/, '布局没有用 V2Shell 包住 children —— 外壳没接上');
});

test('接线:布局的会话只认本域名租户', () => {
  const body = regionFrom(code(read('src/app/v2/layout.tsx')), 'async function currentMember', 'export default', '布局取会话');
  assert.match(body, /user\.tenantId !== tenant\.id/, '没有比对会话租户与 Host 租户');
  assert.match(body, /getUserBalance\(user\.id, user\.tenantId,/, '余额没按会话租户取');
  assert.match(body, /formatUsdCents\(/, '余额展示没走 money.ts');
});

test('接线:外壳渲染公共件 —— 浮层 Provider、底栏、宽屏骨架,宽屏判定监听 change', () => {
  const src = code(read('src/components/v2/shell/V2Shell.tsx'));
  assert.match(src, /<V2SurfacesProvider member=\{member\} wide=\{wide\}>/, '外壳没挂浮层 Provider');
  assert.match(src, /<div id="dock">\s*<Dock \/>\s*<\/div>/, '底栏没放进 #dock');
  assert.match(src, /<div id="pc" hidden=\{wide === false\}>\s*<PcFrame \/>/, '宽屏骨架没放进 #pc');
  assert.match(src, /<div id="stage">\{children\}<\/div>/, '页面没放进 #stage');
  assert.match(src, /window\.matchMedia\(V2_WIDE_QUERY\)/, '宽屏判定没用统一断点');
  assert.match(src, /addEventListener\('change', sync\)/, '宽屏判定只在挂载时算一次 —— 窗口拉宽后会静默失效');
  assert.match(src, /className=\{wide \? 'pc-app' : undefined\}/, '#app 没挂设计稿的 .pc-app');
  assert.match(src, /useState<boolean \| null>\(null\)/, '首渲染取了浏览器值(水合不一致)');
});

test('接线:浮层 Provider 用统一分派表,弹层走 createPortal 进 #panel', () => {
  const src = code(read('src/components/v2/common/V2Surfaces.tsx'));
  assert.match(src, /v2ActionTarget\(action, member !== null\)/, 'Provider 没用 actions.ts 的统一分派');
  assert.match(src, /target\.kind === 'comingSoon'[\s\S]{0,200}openPanel\(/, '「暂未开放」没弹弹层');
  assert.match(src, /<section id="panel" ref=\{setPanelEl\}/, '#panel 不由 Provider 渲染');
  assert.match(src, /createPortal\(\s*<article className="sheet"/, '弹层没走 createPortal');
  assert.match(src, /<div id="toast" role="status" aria-live="polite">\{toast\}<\/div>/, '提示条没接');
  assert.match(src, /<div id="auth-layer" ref=\{setAuthEl\}/, '登录层挂载点不在');
  // 分派顺序:「暂未开放」排在页面私有动作之前,页面覆盖不了统一提示。
  const d = regionFrom(src, 'const dispatch = useCallback', '}, [member', 'Provider 分派');
  assert.ok(d.indexOf("'comingSoon'") >= 0 && d.indexOf("'comingSoon'") < d.indexOf('matchHandler('), '页面私有动作排到了「暂未开放」前面');
});

test('接线:底栏五个入口与设计稿一致', () => {
  const src = code(read('src/components/v2/common/Dock.tsx'));
  for (const [label, action] of [['首页', 'home'], ['游戏', 'games/slots'], ['充值', 'deposit'], ['优惠', 'offers'], ['我的', 'account']]) {
    assert.match(src, new RegExp(`label: '${label}', action: '${action.replace('/', '\\/')}'`), `底栏缺「${label}」(${action})`);
  }
  // 勘误(X12 · D-712):底栏改经 v2NavActive(登录 / 注册页背后挂首页),仍按地址算
  // 原断言 `v2DockActive(usePathname()`;v2NavActive 是名单内 → 首页、其余取 v2DockActive(`pages/auth/homeBehind.ts`)。
  assert.match(src, /v2NavActive\(usePathname\(\)/, '底栏选中态没按地址算');
});

test('宽屏兜底样式只在没有 JS 判定时生效(T01b 的无条件那段已删)', () => {
  const css = read('src/components/v2/shell/shell.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const wide = regionFrom(css, '@media (min-width:1024px){', '\n}', 'shell.css 宽屏段');
  const rules = wide.split('\n').map((l) => l.trim()).filter((l) => l.includes('{') && !l.startsWith('@media'));
  assert.ok(rules.length >= 2, `宽屏段只有 ${rules.length} 条规则 —— 锚点切错了`);
  for (const r of rules) assert.match(r, /^\.w2:not\(\[data-w2-wide\]\) /, `这条宽屏规则不带「没有 JS 判定」条件:${r}`);
});

// ── 旧站全局样式撞名 ──────────────────────────────────────────────────────
// 根布局无条件引入旧电脑端样式;旧样式里「只由设计稿类名组成、不带别的祖先」的选择器会直接落进 .w2。
// 2026-12-19 实机:旧游戏页的 `.pc-side`(300px 宽、深色底)把 /v2 宽屏侧栏撑宽、涂黑、压住 logo。
// 已撞且外壳在用的 → shell.css 必须有 `.w2 .x{…}` 护栏把旧属性拨回;已撞但 /v2 还没用的 → 记名,谁先用谁补护栏。

/** 已撞、/v2 在用、shell.css 已加护栏的类名(T02c 加 pc-empty · pc-wallet)。 */
const OLD_CSS_GUARDED = ['pc-empty', 'pc-logo', 'pc-side', 'pc-wallet'];
/** 已撞、/v2 代码还没用到的类名(用到时本测试会红,先在 shell.css 补护栏再移到上面)。 */
const OLD_CSS_PENDING = ['pc-footer'];

/**
 * /v2 的 TSX 里实际写到 `className` 的类名(T02c 补盲区,D-680 ②):`className="a b"`、`className={'a'}`、
 * `className={x ? 'a' : 'b'}`、模板串里的字面段都算(`${…}` 插值段不算)。设计稿没给某个类写规则时
 * (如 `.pc-wallet`),w2.css 里没有它,只扫 w2.css 就看不到它撞了旧站。
 */
function tsxClassNames(src: string): Set<string> {
  const out = new Set<string>();
  const add = (s: string) => { for (const t of s.split(/\s+/)) if (/^-?[a-zA-Z_][\w-]*$/.test(t)) out.add(t); };
  for (const m of src.matchAll(/className=(?:"([^"]*)"|'([^']*)'|\{)/g)) {
    if (m[1] !== undefined || m[2] !== undefined) { add(m[1] ?? m[2]); continue; }
    // `{…}` 表达式:按花括号配平取到结尾,再取其中的字符串 / 模板字面段
    let depth = 1;
    let i = (m.index ?? 0) + m[0].length;
    const start = i;
    for (; i < src.length && depth > 0; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') depth--;
    }
    const expr = src.slice(start, i - 1);
    for (const lit of expr.matchAll(/'([^']*)'|"([^"]*)"|`([^`]*)`/g)) add((lit[1] ?? lit[2] ?? lit[3] ?? '').replace(/\$\{[^}]*\}/g, ' '));
  }
  return out;
}

/** 撞名扫描的「/v2 这边」:w2.css 声明过的类 ∪ /v2 TSX 实际写到 className 的类。 */
function v2ClassUniverse(): Set<string> {
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');
  const w2Classes = new Set([...strip(read('src/components/v2/w2.css')).matchAll(/\.(-?[a-zA-Z_][\w-]*)/g)].map((m) => m[1]));
  const tsx = repoFiles(/^src\/(?:app\/v2|components\/v2)\/.*\.tsx$/);
  assert.ok(tsx.includes('src/components/v2/pages/me/MePage.tsx') && tsx.includes('src/components/v2/shell/PcFrame.tsx'), 'TSX 扫描面塌了');
  for (const f of tsx) for (const c of tsxClassNames(read(f))) w2Classes.add(c);
  w2Classes.delete('w2');
  return w2Classes;
}

function oldCssCollisions(): string[] {
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');
  const w2Classes = v2ClassUniverse();
  const files = repoFiles(/^src\/(?:app\/globals\.css|styles\/.*\.css)$/);
  assert.ok(files.includes('src/app/globals.css') && files.includes('src/styles/pc/game.css'), '旧样式扫描面塌了');
  const hit = new Set<string>();
  for (const f of files) {
    for (const m of strip(read(f)).matchAll(/([^{}]+)\{/g)) {
      if (m[1].trim().startsWith('@')) continue;
      for (const sel of m[1].split(',')) {
        if (/#|:root|\[data-mode/.test(sel)) continue;
        const classes = [...sel.matchAll(/\.(-?[a-zA-Z_][\w-]*)/g)].map((c) => c[1]);
        if (classes.length && classes.every((c) => w2Classes.has(c))) classes.forEach((c) => hit.add(c));
      }
    }
  }
  return [...hit].sort();
}

test('旧站撞名:旧全局样式里与设计稿同名的裸类名,清单一个不多一个不少', () => {
  assert.deepEqual(oldCssCollisions(), [...OLD_CSS_GUARDED, ...OLD_CSS_PENDING].sort());
});

test('旧站撞名:外壳在用的撞名类,shell.css 有 .w2 护栏把旧属性拨回', () => {
  const css = read('src/components/v2/shell/shell.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = (c: string) => new RegExp(`^\\.w2 \\.${c}\\{([^}]*)\\}`, 'm').exec(css)?.[1] ?? '';
  // .pc-side:旧规则的宽、底色、右 / 下偏移、层级都得拨回(设计稿 1440:20→272px、透明)
  for (const decl of ['width:auto', 'background:none', 'right:auto', 'bottom:auto', 'z-index:auto']) {
    assert.ok(rule('pc-side').split(';').includes(decl), `.w2 .pc-side 护栏缺「${decl}」`);
  }
  for (const decl of ['display:block', 'gap:normal', 'margin-right:0']) {
    assert.ok(rule('pc-logo').split(';').includes(decl), `.w2 .pc-logo 护栏缺「${decl}」`);
  }
  // .pc-empty(T02c):旧 hall.css 把大厅宽屏空态变成纵向 flex(实机全属性比对差 display / flex-direction / align-items 三项)
  for (const decl of ['display:block', 'flex-direction:row', 'align-items:normal', 'border:0 solid currentColor']) {
    assert.ok(rule('pc-empty').split(';').includes(decl), `.w2 .pc-empty 护栏缺「${decl}」`);
  }
  // .pc-wallet(T02c 从 me.css 挪来,D-680 ②):旧顶栏余额胶囊把宽屏「我的钱包」卡压成 40px 高一行
  for (const decl of ['display:block', 'height:auto', 'border:0', 'gap:normal', 'align-items:normal']) {
    assert.ok(rule('pc-wallet').split(';').includes(decl), `.w2 .pc-wallet 护栏缺「${decl}」`);
  }
  const walletB = /^\.w2 \.pc-wallet b\{([^}]*)\}/m.exec(css)?.[1] ?? '';
  for (const decl of ['font-size:inherit', 'font-variant-numeric:normal', 'letter-spacing:normal', 'color:inherit']) {
    assert.ok(walletB.split(';').includes(decl), `.w2 .pc-wallet b 护栏缺「${decl}」`);
  }
});

test('旧站撞名:护栏只有一处 —— 页面样式里不再各写一份(.pc-wallet 已从 me.css 挪进 shell.css)', () => {
  const pageCss = repoFiles(/^src\/components\/v2\/pages\/.*\.css$/);
  assert.ok(pageCss.includes('src/components/v2/pages/me/me.css'), '页面样式扫描面塌了');
  for (const f of pageCss) {
    const css = read(f).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const c of [...OLD_CSS_GUARDED, ...OLD_CSS_PENDING]) {
      assert.ok(!new RegExp(`\\.${c}(?![\\w-])`).test(css), `${f} 里还有 .${c} 的规则 —— 撞名护栏只放 shell.css 一处`);
    }
  }
});

test('撞名扫描面:/v2 TSX 的 className 类名取得到(字面串 / 条件表达式 / 模板串字面段)', () => {
  const got = tsxClassNames(`<a className="x1 x2" /><b className={on ? 'y1' : "y2"} /><c className={\`z1 \${k} z2\`} /><d className={cls} />`);
  assert.deepEqual([...got].sort(), ['x1', 'x2', 'y1', 'y2', 'z1', 'z2']);
  assert.ok(v2ClassUniverse().has('pc-wallet'), '扫描面里没有 pc-wallet —— 设计稿没写规则、只在 TSX 里出现的类没被收进来');
});

// 手机输入框渲染 16px(D-673 ⑨,PO 选 B):手机整页按 750 设计宽缩放(375 宽 zoom 0.5),所以写 32px;
// 要压过旧站 globals.css 手机段 `input:not(…)×5,select,textarea{font-size:16px !important}`(权重 0,5,1),
// 所以 input 选择器照抄那五个 :not() 再加 .w2(0,6,1)、同样 !important。宽屏不缩放,另一条写 16px。
const INPUT_16 = '.w2 input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]):not([type=file]),.w2 select,.w2 textarea';
test('输入框字号:shell.css 基础拨回节末尾让手机输入框渲染 16px(写 32px,!important)', () => {
  const css = read('src/components/v2/shell/shell.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const base = regionFrom(css, '.w2 input[type=search]{', '.w2 .pc-promo span{', 'shell.css 基础拨回节之后到字号下限节之前');
  assert.ok(base.includes(`\n${INPUT_16}{font-size:32px!important}\n`), 'shell.css 基础拨回节末尾缺「手机输入框 32px!important」那条(手机渲染会变回约 8px)');
});
test('输入框字号:宽屏(≥1024,不缩放)输入框同样渲染 16px', () => {
  const css = read('src/components/v2/shell/shell.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const base = regionFrom(css, '.w2 input[type=search]{', '.w2 .pc-promo span{', 'shell.css 基础拨回节之后到字号下限节之前');
  assert.ok(base.includes(`\n@media (min-width:1024px){${INPUT_16}{font-size:16px!important}}\n`), 'shell.css 缺「宽屏输入框 16px」那条(宽屏会渲染 32px)');
});

test('字号下限:外壳侧栏「优惠活动」副标题按 cqw 算,兜到 12px(设计稿 4.51cqw 在 1440 只有 11.37px)', () => {
  const css = read('src/components/v2/shell/shell.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /^\.w2 \.pc-promo span\{font-size:max\(12px,4\.51cqw\)\}$/m);
});

// ── 旧站全局基础样式(T02b)──────────────────────────────────────────────
// 与撞名不同:旧站 globals.css 的 `@tailwind base`(preflight)给 html / img / button / input 设的基础样式对整站生效,
// 继承属性经 body 流进 .w2、元素规则直接落到 .w2 里的元素。实机(设计稿原件 vs /v2 同视口逐属性比)量出的每一条,
// shell.css 都要有 `.w2 …` 声明拨回设计稿计算值。一条声明一条测试(不合并):删掉哪条,红的那条点名哪条。
const BASE_RESETS: [selector: string, decl: string][] = [
  ['.w2', 'line-height:normal'], // 旧 html{line-height:1.5} → 24px / 21px
  ['.w2', 'tab-size:8'], // 旧 html{tab-size:4}
  ['.w2', '-webkit-tap-highlight-color:rgba(0,0,0,.18)'], // 旧 html{…:transparent};设计稿是浏览器默认
  ['.w2 img', 'max-width:none'], // 旧 img,video{max-width:100%}
  ['.w2 img', 'vertical-align:baseline'], // 旧 img,svg,…{vertical-align:middle}
  ['.w2 svg', 'vertical-align:baseline'],
  ['.w2 button', 'appearance:auto'], // 旧 button,…{-webkit-appearance:button}
  ['.w2 button', '-webkit-appearance:auto'],
  ['.w2 input', 'padding:revert'], // 旧 button,input,…{padding:0};设计稿是浏览器默认 1px 2px
  ['.w2 input[type=search]', 'appearance:auto'], // 旧 [type=search]{appearance:textfield;outline-offset:-2px}
  ['.w2 input[type=search]', 'outline-offset:0'],
  ['.w2 .pc-side', 'transition:all 0s ease 0s'], // 旧 game.css .pc-side 的 width 过渡;设计稿是初始值
];

/** shell.css 里选择器**恰为** sel 的全部规则的声明(多条同选择器规则合并)。 */
function shellDecls(sel: string): string[] {
  const css = read('src/components/v2/shell/shell.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [...css.matchAll(new RegExp(`^${esc}\\{([^}]*)\\}`, 'gm'))].flatMap((m) => m[1].split(';').map((d) => d.trim()));
}

for (const [sel, decl] of BASE_RESETS) {
  const prop = decl.slice(0, decl.indexOf(':'));
  test(`旧站基础样式:shell.css「${sel}」拨回 ${prop}`, () => {
    assert.ok(shellDecls(sel).includes(decl), `shell.css 的「${sel}{…}」缺「${decl}」—— 旧站 ${prop} 会漏进 /v2`);
  });
}

test('旧站基础样式:元素级拨回只用 .w2 + 元素(0,1,1),不压过设计稿自己的类规则', () => {
  // 写成两个类(0,2,0 起)会与设计稿 `.w2 .x` 同权、按引入顺序反压设计稿逐类写的值(如 .title-ink 的 vertical-align:top)。
  for (const sel of new Set(BASE_RESETS.map(([s]) => s).filter((s) => s !== '.w2' && !s.startsWith('.w2 .')))) {
    assert.match(sel, /^\.w2 [a-z]+(?:\[type=[a-z]+\])?$/, `元素级拨回选择器带了类:${sel}`);
  }
});

test('旧站撞名:还没加护栏的撞名类,/v2 代码里没人用', () => {
  const files = repoFiles(/^src\/(?:app\/v2|components\/v2)\/.*\.tsx$/);
  assert.ok(files.includes('src/components/v2/shell/PcFrame.tsx'), '扫描面塌了');
  for (const c of OLD_CSS_PENDING) {
    const users = files.filter((f) => new RegExp(`["'\\s]${c}["'\\s]`).test(read(f)));
    assert.deepEqual(users, [], `${c} 撞旧站样式且没有护栏,却在 /v2 里用了`);
  }
});

// ── 演示残留 / 参考模板 ───────────────────────────────────────────────────

test('演示残留:/v2 代码里没有 sessionStorage / 演示会员键 / 演示账号', () => {
  const files = repoFiles(/^src\/(?:app\/v2|components\/v2|lib\/v2)\/.*\.(?:tsx?|css)$/);
  assert.ok(files.includes('src/lib/v2/api.ts') && files.includes('src/components/v2/common/V2Surfaces.tsx'), '扫描面塌了');
  const bad = files.filter((f) => /sessionStorage|w-demo-member|admin\/admin|demo_player/.test(read(f)));
  assert.deepEqual(bad, []);
});

const TEMPLATE_VIEWS = ['guest', 'home', 'login', 'filled', 'error', 'register', 'slots', 'live', 'fish', 'fish-db', 'lottery', 'sports', 'me', 'offers'];
const TEMPLATE_DIR = 'docs/campaigns/2026-12-19-new-ui-v2/templates';
const FORBIDDEN_IN_TEMPLATES = [
  'admin', 'Demo026', '12314124124214', 'demo_player', 'oi213o4po214', 'DEMOUqAsK', 'demoqr', 'chatgpt.site',
  'Content-Security-Policy', "connect-src 'none'", 'name="robots"', 'w-demo-member', 'W国际用户001', '2,132,124',
  '演示', '示例', '26995.webp',
];

test('参考模板:正好 14 份,与首批视图一一对应', () => {
  const files = readdirSync(TEMPLATE_DIR).sort();
  assert.deepEqual(files, TEMPLATE_VIEWS.map((v) => `view-${v}.html`).sort());
});

for (const v of TEMPLATE_VIEWS) {
  test(`参考模板 view-${v}:注明不上线、≤300 KiB、没有 F1–F14 演示项`, () => {
    const f = `${TEMPLATE_DIR}/view-${v}.html`;
    assert.ok(statSync(f).size <= 300 * 1024, `${f} 超过 300 KiB`);
    const s = read(f);
    assert.match(s.slice(0, 200), /参考,不上线/, `${f} 文件头没注明「参考,不上线」`);
    for (const p of FORBIDDEN_IN_TEMPLATES) assert.ok(!s.includes(p), `${f} 里还有演示项「${p}」`);
    assert.ok(!/["(]assets\//.test(s), `${f} 素材路径没改成 /v2/assets/`);
  });
}
