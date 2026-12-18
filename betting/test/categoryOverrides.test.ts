import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyCategoryOverrides, type CategoryRow, type CategoryOverrideRow } from '../src/lib/categoryOverrides';
import { repoFiles } from './scanFiles';
import { regionFrom } from './sliceAt';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
// 守卫分不出「主张」和「对主张的引用」——本文件与被扫文件的注释里都会写着被禁的那个名字,
// 不滤掉注释的话断言恒真/恒红(纪律 ②ʸ:2026-08-03 一天栽了六次,形态完全一致)。
const codeOnly = (src: string) => src
  .split('\n')
  .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
  .join('\n');

// 租户对**平台分类**的本站覆盖(2026-08-16):显示名 / 排序 / 隐藏。
//
// 口径抽进无 IO 的纯模块,是因为 `gameCategories.ts` 顶部有 `server-only` ——
// 在 tsx --test 下 import 它会让整个测试文件中止(本项目曾有 14 个文件因此零覆盖,
// 而汇总只报 fail 数、看不出来)。决定「玩家看到什么名字/哪些厅还在」的判定必须能真跑到。

const at = (n: number) => new Date(2026, 0, 1 + n);
const cat = (id: string, label: string, sortOrder: number, tenantId: string | null = null, key: string | null = null): CategoryRow =>
  ({ id, tenantId, key, label, sortOrder, createdAt: at(0) });
const ov = (categoryId: string, o: Partial<CategoryOverrideRow> = {}): CategoryOverrideRow =>
  ({ categoryId, label: null, sortOrder: null, hidden: false, ...o });

const PLATFORM: CategoryRow[] = [
  cat('c-inhouse', '⚡ 原创', 0, null, 'inhouse'),
  cat('c-slots', '🎰 老虎机', 10, null, 'slots'),
  cat('c-live', '♠ 真人', 20, null, 'live'),
];

test('无覆盖 = 完全跟随平台(名字、顺序、无隐藏)', () => {
  const r = applyCategoryOverrides(PLATFORM, []);
  assert.deepEqual(r.categories.map((c) => c.label), ['⚡ 原创', '🎰 老虎机', '♠ 真人']);
  assert.equal(r.hiddenIds.size, 0);
});

test('覆盖显示名:只改被覆盖的那个,其余不动', () => {
  const r = applyCategoryOverrides(PLATFORM, [ov('c-slots', { label: '电子游艺' })]);
  assert.deepEqual(r.categories.map((c) => c.label), ['⚡ 原创', '电子游艺', '♠ 真人']);
});

test('覆盖排序:清单必须**重排**,不能只改数字不改顺序', () => {
  // 只覆盖 sortOrder,不覆盖名字 —— 真人被提到最前
  const r = applyCategoryOverrides(PLATFORM, [ov('c-live', { sortOrder: -5 })]);
  assert.deepEqual(r.categories.map((c) => c.id), ['c-live', 'c-inhouse', 'c-slots']);
  // 名字没被动
  assert.equal(r.categories[0].label, '♠ 真人');
});

test('隐藏:进 hiddenIds,且**仍留在 categories 里**(调用方各自决定怎么用)', () => {
  const r = applyCategoryOverrides(PLATFORM, [ov('c-slots', { hidden: true })]);
  assert.ok(r.hiddenIds.has('c-slots'));
  assert.equal(r.hiddenIds.size, 1);
  // 后台要能把「已隐藏」这一项画出来(带删除线),所以不能在这里就删掉
  assert.ok(r.categories.some((c) => c.id === 'c-slots'));
});

test('空白名按「不覆盖」处理 —— 运营手滑清空不会得到一个没有名字的厅', () => {
  for (const bad of ['', '   ']) {
    const r = applyCategoryOverrides(PLATFORM, [ov('c-slots', { label: bad })]);
    assert.equal(r.categories.find((c) => c.id === 'c-slots')!.label, '🎰 老虎机', `label=${JSON.stringify(bad)}`);
  }
});

test('三项可各自独立覆盖:只改名不影响序、只改序不影响名', () => {
  const onlyLabel = applyCategoryOverrides(PLATFORM, [ov('c-slots', { label: '电子' })]);
  assert.deepEqual(onlyLabel.categories.map((c) => c.id), ['c-inhouse', 'c-slots', 'c-live']);
  const onlySort = applyCategoryOverrides(PLATFORM, [ov('c-slots', { sortOrder: -1 })]);
  assert.equal(onlySort.categories.find((c) => c.id === 'c-slots')!.label, '🎰 老虎机');
});

test('**覆盖只对平台分类生效**:租户自己的私有分类不被覆盖表影响', () => {
  // 私有分类直接改本体,不走覆盖表 —— 同一个名字两个写入点必然漂
  const withPrivate = [...PLATFORM, cat('c-mine', '我的厅', 5, 'tenant-a')];
  const r = applyCategoryOverrides(withPrivate, [ov('c-mine', { label: '被改了', hidden: true })]);
  assert.equal(r.categories.find((c) => c.id === 'c-mine')!.label, '我的厅');
  assert.equal(r.hiddenIds.size, 0);
});

test('跨租户:同一份平台分类配不同覆盖,互不影响(各自算各自的)', () => {
  const a = applyCategoryOverrides(PLATFORM, [ov('c-slots', { label: 'A 站叫法' })]);
  const b = applyCategoryOverrides(PLATFORM, [ov('c-slots', { hidden: true })]);
  assert.equal(a.categories.find((c) => c.id === 'c-slots')!.label, 'A 站叫法');
  assert.equal(a.hiddenIds.size, 0, 'A 站没隐藏');
  assert.equal(b.categories.find((c) => c.id === 'c-slots')!.label, '🎰 老虎机', 'B 站没改名');
  assert.ok(b.hiddenIds.has('c-slots'), 'B 站隐藏了');
});

test('平台改原名后:已覆盖的不跟着变,未覆盖的跟随新原名', () => {
  const renamed = PLATFORM.map((c) => (c.id === 'c-slots' ? { ...c, label: '平台新名' } : c));
  const overrides = [ov('c-slots', { label: '本站叫法' })];
  assert.equal(
    applyCategoryOverrides(renamed, overrides).categories.find((c) => c.id === 'c-slots')!.label,
    '本站叫法', '已覆盖 → 不跟着变',
  );
  assert.equal(
    applyCategoryOverrides(renamed, []).categories.find((c) => c.id === 'c-slots')!.label,
    '平台新名', '未覆盖 → 跟随新原名',
  );
});

test('同序时按建行时间稳定排(与 DB 的 orderBy 一致)', () => {
  const same = [
    { ...cat('b', 'B', 10), createdAt: at(2) },
    { ...cat('a', 'A', 10), createdAt: at(1) },
  ];
  assert.deepEqual(applyCategoryOverrides(same, []).categories.map((c) => c.id), ['a', 'b']);
});

// ── 接线守卫:纯函数写对了,接错地方故障形态一模一样 ────────────────────────

test('守卫:覆盖只在 loadCategoryMaps 一处合并,别的地方不许自己读覆盖表', () => {
  const allowed = new Set(['src/lib/gameCategories.ts', 'src/lib/categoryOverrides.ts']);
  const scanned = repoFiles(/^src\/.*\.tsx?$/);
  // 前置断言(T08 · S-07):下面是「零命中」断言,扫描面塌成 0 时它恒绿;文件后面那条兄弟测试的
  // 下界守的是它自己那一次遍历。两个已知实例各占 `.ts` / `.tsx` 一侧。
  assert.ok(scanned.length > 200, `前置断言:扫描面为空或塌了,只扫到 ${scanned.length} 个 src 文件`);
  for (const known of ['src/lib/gameCategories.ts', 'src/app/admin/game-categories/page.tsx']) {
    assert.ok(scanned.includes(known), `前置断言:扫描面里没有 ${known} —— 扫描面塌了一侧`);
  }
  const offenders = scanned
    .filter((f) => !allowed.has(f))
    // 后台那两条路由本来就是覆盖表的写入面/读出面,豁免
    .filter((f) => !f.startsWith('src/app/api/admin/game-categories/'))
    .filter((f) => /prisma\.tenantCategoryOverride/.test(codeOnly(read(f))));
  assert.deepEqual(offenders, [], `这些文件绕过了唯一合并点:${offenders.join(', ')}`);
});

test('守卫:浏览面的隐藏过滤真的接在 publishedGameMeta 上', () => {
  // §3.3 后 publishedGameMeta 是缓存包装,真身在 publishedGameMetaUncached ——
  // 过滤钉在真身上,另钉一条「包装真的委托真身」,两条缺一即漏(改名/断链都要红)。
  const body = regionFrom(
    read('src/lib/games.ts'),
    'async function publishedGameMetaUncached',
    '\n}',
    'publishedGameMetaUncached 的函数体',
  );
  assert.match(body, /hiddenIds\.has\(/, 'publishedGameMeta(真身)必须剔除隐藏分类下的游戏');
  const wrapper = regionFrom(
    read('src/lib/games.ts'),
    'export async function publishedGameMeta(',
    '\n}',
    'publishedGameMeta 包装体',
  );
  assert.match(wrapper, /publishedMetaCache\.get\(/, '对外的 publishedGameMeta 没有委托缓存面(等于绕开了真身)');
});

test('守卫:访问/下注面的隐藏闸真的接在 isGameAvailable 上', () => {
  const body = regionFrom(
    read('src/lib/games.ts'),
    'export async function isGameAvailable',
    '\n}',
    'isGameAvailable 的函数体',
  );
  assert.match(body, /inHiddenCategory\(/, 'isGameAvailable 必须过隐藏闸');
  assert.match(body, /return\s+!\(await inHiddenCategory\(/, '隐藏必须真的导致返回 false,不能只调用不用返回值');
});

// 「至少有一处会拒」不等于「每条路径都会拒」—— 6 个调用点各钉一条,
// 合并成一条断言的话,删掉其中任意一个照样绿,而那条路径上玩家就能继续下注。
for (const [file, what] of [
  ['src/app/games/[game]/page.tsx', '自研游戏详情页'],
  ['src/app/api/games/[game]/play/route.ts', '自研下注接口'],
  ['src/app/games/launch/[code]/page.tsx', '三方启动页'],
  ['src/integrations/cryptogame/wallet.ts', 'cryptogame 无缝钱包'],
] as const) {
  test(`守卫:${what} 仍然过 isGameAvailable(隐藏闸靠它生效)`, () => {
    assert.match(read(file), /isGameAvailable\(/, `${file} 不再调用 isGameAvailable,隐藏与下架都会在这条路径上失效`);
  });
}

test('守卫:资金口径(返水/VIP 分组)不许读 label,也不许读隐藏', () => {
  // 2026-08-28 改名 `gameGroupKey` → `gamePlaneKeys`(它现在同时返回一级分类与二级厂商)。
  const body = regionFrom(
    read('src/lib/gameCategories.ts'),
    'export async function gamePlaneKeys',
    '\n}',
    'gamePlaneKeys 的函数体',
  );
  assert.match(body, /\.key\s*\?\?/, '分组键必须来自稳定 key');
  assert.doesNotMatch(body, /\blabel\b/, '分组键不许跟着显示名走 —— 租户一改名整组返水就错位');
  assert.doesNotMatch(body, /hidden/, '隐藏是展示/可见性,不该影响已发生流水的返水分组');
  // 二级(厂商)同一条规则,而且更要紧:厂商的显示名与隐藏都可以在后台改,
  // 定价键**必须锚在厂商码上**。读了显示名的话,运营把「Red Tiger」改成「红虎」,
  // 那一层的费率当场失效并静默回落到一级分类档。
  assert.match(body, /vendorCode: true/, '没从目录取厂商码 —— 二级定价键无从谈起');
  assert.match(body, /vendor = row \? \(row\.vendorCode \?\? row\.provider\) : undefined/,
    '厂商键的取法变了 —— 它必须与展示维度同源(vendorCode ?? provider),否则两处会各算各的');
});

test('守卫:奖金页不直读内置种子表(2026-09-11 起奖金页不再显示分类名)', () => {
  // 原来这条还钉着「必须走 categoryLabel(与大厅同源)」—— 奖金页那排打码范围胶囊要显示分类名。
  // 2026-09-11 PO 定删掉那一块(PRD `venue-name-vendor-only` §3.4),奖金页不再显示任何分类名,
  // 正向那半条随之失去对象;反向这半条留着:将来谁在这里再显示分类名,也不许直读种子表。
  const src = codeOnly(read('src/app/api/account/bonus/route.ts'));
  assert.doesNotMatch(src, /BUILTIN_CATEGORIES/, '直读种子表 = 平台/租户改名后这一页仍显示旧名');
});

// ── 分类管理卡「玩家看不看得到」(2026-08-16)────────────────────────────────
// 起因:用户新建的分类没出现在玩家端顶栏。顶栏品类条由**租户实际上架的游戏**解析出来,
// 分类下没有玩家能看到的游戏它就不出现 —— 设计如此,但后台原来零信号。

test('守卫:后台那个「玩家可见几款」必须与顶栏同源,不许照谓词再写一遍', () => {
  const src = codeOnly(read('src/app/api/admin/games/route.ts'));
  // **只认「进了响应体」,不认「文件里出现过这个词」** —— 第一版就写成后者,
  // 把返回里那一行删掉后守卫照样绿:上面声明变量的地方还留着同一个名字(纪律 ②ˣ)。
  const payload = regionFrom(src, 'games: page.items', '});', '租户列表接口的响应体');
  assert.match(payload, /visibleCategoryCounts/, '接口没把这个数发出去,卡片就只能显示目录数(等于骗人)');
  assert.match(
    src,
    /publishedGameMeta\(/,
    '必须喂顶栏用的那个函数。各写一份的形态是后台写「上架 3 款」而顶栏空着,两边代码单看都对',
  );
  // 反向:不许在这条路由里自己拼「已授权且已上架」的 where —— 那正是第二份口径的长相。
  // 它还会漏掉彩种关闭与分类隐藏两道闸(顶栏那个函数里有,手写的不会有)。
  assert.doesNotMatch(
    src,
    /allowed:\s*true[\s\S]{0,80}published:\s*true/,
    '路由里出现了自拼的可见性谓词 —— 这是第二份口径,会与顶栏漂移',
  );
});

test('守卫:分类卡对每个分类都渲染这枚标签,且判定走纯层', () => {
  const src = codeOnly(read('src/app/admin/games/GamesClient.tsx'));
  assert.match(src, /categoryReach\(/, '判定必须走 adminGameListSpec 的纯函数(它有单测)');
  assert.match(src, /visibleCounts\[/, '没读可见数 = 又退回目录口径');
  // 「恒定渲染」:这枚标签不许挂在 `xxx && ...` 或三元上 ——
  // 条件渲染会让卡片里的元素数随数据变,整块的行高逐行跳(后台规范点名过的反模式)。
  // **只看它自己前面那一小截**:同一个卡片里「内置」「平台」「已隐藏」三枚标签本来就是
  // 条件渲染的,按区间扫会把它们一并算进来,守卫在干净状态下就红(第一版正是这样)。
  const MARK = '<Tooltip title={reach.tip}>';
  const at = src.indexOf(MARK);
  assert.notEqual(at, -1, '扫不到这枚标签的渲染点 —— 守卫已失效,不是代码没问题');
  const before = src.slice(Math.max(0, at - 60), at);
  assert.doesNotMatch(before, /(&&|\?)\s*$/, '这枚标签被写成了条件渲染');
});

test('前置断言:扫描面没塌(否则上面几条守卫会空转成绿)', () => {
  const files = repoFiles(/^src\/.*\.tsx?$/);
  assert.ok(files.length > 200, `扫描面异常小:${files.length}`);
  // 本批的代表性新文件必须在集合里 —— 只断言数量的话,新文件缺席会被存量掩盖
  assert.ok(files.includes('src/lib/categoryOverrides.ts'), '本批新增的纯模块不在扫描面里');
  assert.ok(
    files.includes('src/app/api/admin/game-categories/[id]/override/route.ts'),
    '本批新增的覆盖路由不在扫描面里',
  );
  // 「玩家看不看得到」那两条守卫扫的文件 —— 改名/搬家后守卫会静默空转
  assert.ok(files.includes('src/app/api/admin/games/route.ts'), '租户游戏接口不在扫描面里');
  assert.ok(files.includes('src/app/admin/games/GamesClient.tsx'), '游戏上架页不在扫描面里');
});
