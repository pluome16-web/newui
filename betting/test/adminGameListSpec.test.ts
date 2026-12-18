import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ADMIN_PAGE_SIZE, ADMIN_MAX_PAGE_SIZE, matchesAdminQuery, adminGamePage, categoryReach,
  providerCounts, subCounts, sourceCounts, vendorAxisOptions, vendorAxisValue, vendorAxisApply,
} from '../src/lib/adminGameListSpec';

// 后台游戏列表 2026-08-14 改服务端分页 + 服务端搜索(千款时原来 1025 行一次全渲染)。
// 这里钉的是筛选与切页口径。

type R = { code: string; name: string; categoryId?: string; published?: boolean; allowed?: boolean };
const g = (code: string, name: string, cat: string, published: boolean, allowed = true): R =>
  ({ code, name, categoryId: cat, published, allowed });

const ROWS: R[] = [
  g('dice', '骰子', 'originals', true),
  g('gates', 'Gates of Olympus', 'slots', true),
  g('sweet', 'Sweet Bonanza', 'slots', false),
  g('bacc', 'Baccarat Live', 'live', false, false), // 平台未授权
];

test('**关键字与玩家端同一个判定**,不许后台搜得到前台搜不到', () => {
  assert.equal(matchesAdminQuery(ROWS[1], { q: 'olympus' }), true);
  assert.equal(matchesAdminQuery(ROWS[1], { q: 'GATES' }), true, '代码也要能搜(且不分大小写)');
  assert.equal(matchesAdminQuery(ROWS[1], { q: 'bonanza' }), false);
});

test('**搜索与分类是「且」**,运营的预期是逐条收窄', () => {
  assert.equal(matchesAdminQuery(ROWS[1], { q: 'olympus', category: 'slots' }), true);
  assert.equal(matchesAdminQuery(ROWS[1], { q: 'olympus', category: 'live' }), false,
    '两个条件写成「或」的话,选了分类还会冒出别的分类的游戏');
});

test('**「未上架」不含「未授权」** —— 混在一起运营会反复去点那个点不动的开关', () => {
  const un = ROWS.filter((r) => matchesAdminQuery(r, { status: 'unpublished' })).map((r) => r.code);
  assert.deepEqual(un, ['sweet'], '未授权的 bacc 不该出现在「未上架」里');
  const blocked = ROWS.filter((r) => matchesAdminQuery(r, { status: 'blocked' })).map((r) => r.code);
  assert.deepEqual(blocked, ['bacc'], '「未授权」要能单独筛出来 —— 运营最常问的就是它');
  const pub = ROWS.filter((r) => matchesAdminQuery(r, { status: 'published' })).map((r) => r.code);
  assert.deepEqual(pub, ['dice', 'gates']);
  assert.equal(ROWS.filter((r) => matchesAdminQuery(r, { status: 'all' })).length, 4);
});

test('**total 是命中总数,不是本页行数**(分页器靠它算总页数)', () => {
  const many: R[] = Array.from({ length: 137 }, (_, i) => g(`s${i}`, `Slot ${i}`, 'slots', true));
  const p1 = adminGamePage(many, { page: 1, pageSize: 20 });
  assert.equal(p1.items.length, 20);
  assert.equal(p1.total, 137, 'total 写成本页行数的话,分页器永远只显示一页');
});

test('**页码从 1 开始,与 antd 同口径**(差一页是这类改动最常见的错)', () => {
  const many: R[] = Array.from({ length: 50 }, (_, i) => g(`s${i}`, `Slot ${i}`, 'slots', true));
  assert.equal(adminGamePage(many, { page: 1, pageSize: 20 }).items[0].code, 's0');
  assert.equal(adminGamePage(many, { page: 2, pageSize: 20 }).items[0].code, 's20');
  assert.equal(adminGamePage(many, { page: 3, pageSize: 20 }).items.length, 10);
});

test('**逐页翻完正好覆盖全集,不重不漏**', () => {
  const many: R[] = Array.from({ length: 1025 }, (_, i) => g(`s${i}`, `游戏 ${i}`, 'slots', i % 2 === 0));
  const seen: string[] = [];
  const pageSize = 20;
  const pages = Math.ceil(adminGamePage(many, { pageSize }).total / pageSize);
  for (let p = 1; p <= pages; p++) seen.push(...adminGamePage(many, { page: p, pageSize }).items.map((r) => r.code));
  assert.equal(seen.length, 1025, '翻完对不上 = 有游戏运营永远找不到,或者看到两次');
  assert.equal(new Set(seen).size, 1025, '出现重复 = 某一页的起点算错了');
});

test('**页码越界返回空页,不报错**', () => {
  // 运营停在第 5 页时改了搜索词、命中变少 —— 报错会变成界面上一条没头没尾的红字。
  const r = adminGamePage(ROWS, { page: 99 });
  assert.deepEqual(r.items, []);
  assert.equal(r.total, 4, '越界不影响总数,分页器还得能跳回去');
});

test('**脏参数不许把接口打崩**(页码/每页都来自查询串)', () => {
  assert.equal(adminGamePage(ROWS, { page: 0 }).page, 1, '页码 0 当第 1 页');
  assert.equal(adminGamePage(ROWS, { page: -3 }).items.length, 4, '负页码不能切出空页导致翻页原地打转');
  assert.equal(adminGamePage(ROWS, { pageSize: 0 }).pageSize, 1);
  assert.equal(adminGamePage(ROWS, { pageSize: 99999 }).pageSize, ADMIN_MAX_PAGE_SIZE,
    '单页上限没夹住的话,运营改个地址栏就能把整份目录一次拉走 —— 这次改动就白做了');
});

test('**默认每页 20 行,与后台列表页规范一致**', () => {
  assert.equal(ADMIN_PAGE_SIZE, 20);
  const many: R[] = Array.from({ length: 100 }, (_, i) => g(`s${i}`, `Slot ${i}`, 'slots', true));
  assert.equal(adminGamePage(many, {}).items.length, 20, '不传 pageSize 时必须真的分页');
});

// ── 分类管理卡「玩家看不看得到」标签(2026-08-16)────────────────────────────
// 起因:用户新建了一个游戏分类,它没有出现在玩家端顶栏。
// 顶栏品类条是**由租户实际上架的游戏解析出来**的 —— 一个分类下没有玩家能看到的游戏,
// 它就不在导航里。这是设计如此,但后台原来完全没有这个信号,运营看着卡片以为做完了。

test('**0 款的分类必须明说「玩家看不到」,并指出是哪一步没做**', () => {
  // 三种 0 款的成因不同,给的下一步动作也必须不同 —— 说错了运营会去翻错的开关。
  const noGames = categoryReach({ isPlatform: false, hidden: false, total: 0, visible: 0 });
  assert.match(noGames.text, /玩家看不到/);
  assert.match(noGames.text, /指派/, '一款游戏都没归到它 → 该去改游戏的分类');
  assert.equal(noGames.color, 'red');

  const notPublished = categoryReach({ isPlatform: false, hidden: false, total: 3, visible: 0 });
  assert.match(notPublished.text, /玩家看不到/);
  assert.match(notPublished.text, /没上架/, '有游戏但没上架 → 该去开上架开关,不是去指派');
  assert.match(notPublished.text, /3/, '有几款要说出来,否则运营不知道去哪找');

  const hidden = categoryReach({ isPlatform: false, hidden: true, total: 3, visible: 0 });
  assert.match(hidden.text, /隐藏/, '被本站隐藏 → 说成「没上架」是错的,游戏其实都上着架');
});

test('**隐藏要排在有没有游戏之前判**(否则会把隐藏说成「都没上架」)', () => {
  // 被隐藏的分类下面完全可以有一堆已上架的游戏(隐藏是叠加的显示过滤,不改上架状态)。
  const r = categoryReach({ isPlatform: false, hidden: true, total: 10, visible: 0 });
  assert.doesNotMatch(r.text, /没上架/);
  assert.doesNotMatch(r.text, /指派/);
});

test('**有玩家可见的游戏时,报的是「可见数」而不是目录数**', () => {
  // 这是本次改动的要害:目录里 10 款、上架 2 款,标签必须写 2 ——
  // 写 10 就是在告诉运营「做完了」,而顶栏那一栏只按 2 决定出不出现。
  const r = categoryReach({ isPlatform: false, hidden: false, total: 10, visible: 2 });
  assert.match(r.text, /2/);
  assert.doesNotMatch(r.text, /10/, '报目录数 = 后台显示正常而玩家端什么都没有');
  assert.equal(r.color, 'green');
});

test('**平台侧不套用「上架」口径**(全平台目录没有上架这回事)', () => {
  const has = categoryReach({ isPlatform: true, hidden: false, total: 7, visible: 0 });
  assert.match(has.text, /7/);
  assert.notEqual(has.color, 'red', 'visible=0 在平台侧不是问题,那一栏本来就不适用');
  const empty = categoryReach({ isPlatform: true, hidden: false, total: 0, visible: 0 });
  assert.equal(empty.color, 'red');
  assert.match(empty.text, /无游戏/);
});

test('**标签恒定有文案**,不许出现「没有值就不渲染」的写法', () => {
  // 后台规范:一格里元素的数量不许随数据变 —— 变了整块卡片的行高会逐行跳。
  for (const isPlatform of [true, false]) {
    for (const hidden of [true, false]) {
      for (const [total, visible] of [[0, 0], [3, 0], [3, 3]]) {
        const r = categoryReach({ isPlatform, hidden, total, visible });
        assert.ok(r.text.length > 0, `空文案:${isPlatform}/${hidden}/${total}/${visible}`);
        assert.ok(r.tip.length > 0, '每一档都要有一句「怎么办」,只报状态等于没说');
      }
    }
  }
});

// ── 平台「游戏库」的分级筛选(2026-08-28 用户要求,与渠道详情的「游戏授权」Tab 对齐)──
//
// 改之前那一页**一个筛选框都没有**:2366 款、119 页,找一款只能一页一页点。
// 失败形态全是静默的 —— 下拉在、点得动、结果不对/或整块干脆没渲染出来,页面照常 200。

const readSrc = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('目录接口必须收下一级/二级条件,并回两轴聚合', () => {
  const s = readSrc('src/app/api/admin/games/catalog/route.ts');
  assert.match(s, /source: sp\.get\('source'\)/, '接口不收一级(来源)—— 前端选了也没人筛');
  assert.match(s, /provider: sp\.get\('provider'\)/, '接口不收二级(厂商)');
  // 聚合是下拉选项计数与概况条的唯一数据源:不回的话两处都空,而页面不报错。
  assert.match(s, /sourceCounts: sourceCounts\(games, filter, subOf\)/, '没回一级聚合(或没把二级归属透下去 —— 那样选了二级之后一级的数不跟着收窄)');
  assert.match(s, /providerCounts: providerCounts\(games, filter, subOf\)/, '没回二级聚合(或没把二级归属透下去)');
});

test('平台游戏库那张表必须挂着筛选行 —— 它原来一个筛选框都没有', () => {
  const s = readSrc('src/app/admin/games/GamesClient.tsx');
  // 平台段与租户段各调用一次。少了任何一处都是「2366 款只能一页页翻」。
  //
  // ⚠️ **必须是 `{Filters({...})}` 函数调用,不许是 `<Filters />`**(2026-08-29 修):
  // Filters 定义在组件体内,写成 JSX 每次父渲染都是新组件类型,React 整块卸载重挂 ——
  // 勾选任何一行都触发父渲染,搜索框里打了一半的字就被清掉了。
  // **剥注释再扫**:Filters 头上的说明注释里写着「必须 {Filters({...})}、不许 <Filters />」——
  // 连注释一起扫的话,代码改回 JSX 后注释那份照样让计数凑够(本仓第五次同类)。
  const code = s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');
  assert.equal((code.match(/\{Filters\(\{/g) ?? []).length, 2,
    'Filters 的函数调用不再是两处 —— 平台游戏库或租户上架页丢了筛选行');
  assert.ok(!/<Filters[\s/]/.test(code),
    'Filters 又被写成了 JSX 组件 —— 组件体内定义的组件每次父渲染都会整块重挂,输入中途丢字');
  // 租户侧的状态筛选与「游戏状态」列同源(2026-08-29 修死列时一并补上)。
  assert.match(code, /\{Filters\(\{ withStatus: true, withState: true \}\)\}/,
    '租户侧丢了状态筛选 —— 「游戏状态」列有值却筛不出来');
  // ── 一级(来源):**平台侧有、租户侧没有**(2026-09-07 PO 定)────────────────
  // 两个方向各钉一条(纪律 ②⁷):合成「至少还有一处」的话,删掉平台那处照样绿。
  assert.match(s, /view\.source} onChange={view\.setSource}/, '平台游戏库的一级(来源)下拉没了');
  assert.match(s, /\{isPlatform && srcItems\.length > 1 && \(/,
    '来源下拉的渲染条件里没有 isPlatform —— 租户「游戏上架」页会把它显示回来(PO 2026-09-07 要求不展示)');
  // 只有一处渲染,否则「租户侧不展示」可能被另一处绕过去。
  assert.equal((s.match(/onChange=\{view\.setSource\}/g) ?? []).length, 1,
    '来源下拉出现了第二处渲染点 —— 租户侧很可能又冒出来一个');
  // 2026-09-07 起厂商与二级是**同一个下拉**(方案 C),所以钉的是合并轴那一个。
  assert.match(s, /value={view\.vendorAxis} onChange={view\.setVendorAxis}/,
    '游戏库 / 游戏上架页的「厂商 / 二级」下拉没了 —— 3352 款只剩品类和来源两维可筛');
});

test('换一级必须清掉**整根**合并轴 —— 否则命中恒为 0 而下拉看着合理', () => {
  // 合并轴之后要清的是两维(厂商 + 自建二级):自建二级挂在一级分类下,
  // 换了来源同样可能一款都命不中,而控件上只显示一个值,运营看不出是谁把它筛没的。
  const s = readSrc('src/app/admin/games/GamesClient.tsx');
  assert.match(s, /setSource: \(v: string\) => \{ setSource\(v\); setProvider\('all'\); setSub\('all'\); setPage\(1\); \}/,
    '游戏库:setSource 没有把厂商与自建二级两维一起清掉');
  const panel = readSrc('src/app/platform/tenants/TenantGamesPanel.tsx');
  assert.match(panel, /setSource\(v\); setProvider\('all'\); setSub\('all'\); setPage\(1\);/,
    '游戏授权页:setSource 没有把厂商与自建二级两维一起清掉');
});

test('「全部 X」的计数取本轴之和,不取整份目录的量', () => {
  // 实机撞到:筛了来源之后出现「老虎机(1820)… 全部分类(2366)」——
  // 每一项都收窄了、唯独总数没有,读起来像少了 546 款没归类。
  const s = readSrc('src/app/admin/games/GamesClient.tsx');
  assert.doesNotMatch(s.replace(/\/\/.*$/gm, ''), /label: `全部来源\(\$\{view\.catalogTotal\}\)`/,
    '「全部来源」又用回了 catalogTotal');
  // 游戏授权页(租户详情)与游戏库是同一维度的两个面,口径必须一致(2026-08-29 对齐):
  // 筛了品类之后各项都收窄、唯独总数不动,读起来像少了几百款没归来源。
  const panel = readSrc('src/app/platform/tenants/TenantGamesPanel.tsx').replace(/\/\/[^\n]*/g, '');
  assert.doesNotMatch(panel, /label: `全部来源\(\$\{catalogTotal\}\)`/, '游戏授权页「全部来源」又用回了 catalogTotal');
  assert.match(panel, /label: `全部来源\(\$\{srcItems\.reduce\(\(a, \[, c\]\) => a \+ c\.total, 0\)\}\)`/,
    '游戏授权页「全部来源」不再取本轴之和');
  assert.match(s, /const sum = list\.reduce\(\(a, o\) => a \+ o\.count, 0\);[\s\S]{0,120}label: '全部分类', count: sum/,
    '「全部分类」的计数不是本轴之和');
});

test('筛完要看得出筛的是什么 —— 平台游戏库有「来源 / 厂商」列', () => {
  const s = readSrc('src/app/admin/games/GamesClient.tsx');
  assert.match(s, /title: '来源 \/ 厂商'/, '加了分级筛选却没有对应的列,筛完无从核对');
  assert.match(s, /r\.source !== r\.provider &&/,
    '二级与一级同名时(直连/自研)重复渲染了 —— 读起来像两个不同的东西');
});

test('两张表都有「代码」列 —— 平台一条、租户一条,各钉各的', () => {
  // 租户侧 2026-09-08 由 PO 加上:名字会重(同一款游戏在几家聚合商下都叫同一个名),
  // 与供应商对单、在搜索框里精确定位一款游戏时,说得清的只有代码。
  // **两张表各钉一条**(纪律 ②⁷):合成「文件里出现过 title: '代码'」的话,
  // 删掉其中一张的那一列照样绿 —— 而两张表是两拨人各自在看。
  const s = readSrc('src/app/admin/games/GamesClient.tsx');
  const region = (start: string, end: string, label: string) => {
    const i = s.indexOf(start), j = s.indexOf(end, i + 1);
    assert.ok(i >= 0 && j > i, `${label}:锚点找不到了(${i}/${j})—— 守卫失去目标,不是通过`);
    return s.slice(i, j);
  };
  const platform = region('const columns: ColumnsType<CatalogGame> = [', '\n    ];', '平台游戏库列定义');
  const tenant = region('const columns: ColumnsType<TenantGame> = [', '\n  ];', '租户游戏上架列定义');
  for (const [name, cols] of [['平台游戏库', platform], ['租户游戏上架', tenant]] as [string, string][]) {
    assert.match(cols, /title: '代码', dataIndex: 'code'/, `${name}:「代码」列没了`);
    assert.match(cols, /title: '代码'[^\n]*<Text code>/, `${name}:代码不再是等宽 code 样式 —— 两张表要长得一样`);
  }
});

test('分类表那一列的名字两侧不同 —— 它们回答的不是同一个问题', () => {
  // 平台够不到玩家:平台侧问的是「这个分类下有没有游戏可供各租户上架」(租户可见),
  // 租户侧问的才是「我的玩家此刻在顶栏能不能看到它」(玩家可见)。
  const s = readSrc('src/app/admin/games/GamesClient.tsx');
  assert.match(s, /title: isPlatform \? '租户可见' : '玩家可见'/,
    '列名又写死成一侧的说法了');
});

// ── 合并轴:「厂商 / 二级」一个下拉(2026-09-07 用户拍板方案 C)──────────────────
//
// 改之前两个下拉高度重复:三方游戏没被手工指派二级时二级就等于厂商,两个框结果一模一样。
// 合并之后**两组选项各承担一件事** —— 厂商组圈全一家(含自研/加密指数),自建二级组圈手工分组。
// 失败形态全是静默的:下拉在、点得动,只是少一组、或计数被另一组收窄。

/** 带厂商维度的行:自研没有 provider 二级,cryptogame 已提升为一级(两者都不进二级)。 */
type VR = { code: string; name: string; categoryId?: string; kind?: 'inhouse' | 'provider'; provider?: string; source?: string };
// **`source` 必须给全**:来源那条断言数的是「聚合出几项」,行里没有 source 的话
// 三行全落进同一个空 key,收窄与不收窄都是 1 项 —— 断言恒真(纪律 ②⁶:初始状态要显得出差异)。
const VROWS: VR[] = [
  { code: 'dice', name: '骰子', categoryId: 'originals', kind: 'inhouse', provider: 'inhouse', source: 'inhouse' },
  { code: 'limbo', name: 'Limbo', categoryId: 'originals', kind: 'inhouse', provider: 'inhouse', source: 'inhouse' },
  { code: 'cg1', name: 'BTC 指数', categoryId: 'cryptoindex', kind: 'provider', provider: 'cryptogame', source: 'cryptogame' },
  { code: 'rt1', name: 'Red Tiger 1', categoryId: 'slots', kind: 'provider', provider: 'REDT', source: 'elitehubz' },
  { code: 'rt2', name: 'Red Tiger 2', categoryId: 'slots', kind: 'provider', provider: 'REDT', source: 'elitehubz' },
  { code: 'ji1', name: 'JILI 1', categoryId: 'slots', kind: 'provider', provider: 'JILI', source: 'elitehubz' },
];
/** rt2 被运营手工指派进自建二级「推荐位」—— 它的二级不再回落成厂商。 */
const SUB_OF = { rt2: 'sub_hot' };
const SUB_CATS = [{ id: 'sub_hot', label: '推荐位' }];

test('厂商那一组覆盖**全部**款数,二级那一组天然少了没有二级的那些', () => {
  // 这正是实机看到的 3352 / 3335:差的 17 款是自研 5 + 加密指数 12。
  const ax = vendorAxisOptions(providerCounts(VROWS, {}, SUB_OF), subCounts(VROWS, {}, SUB_OF), SUB_CATS);
  assert.equal(ax.total, VROWS.length, '厂商组之和不等于目录全量 —— 有游戏一个选项都选不中');
  const subTotal = ax.subs.reduce((a, o) => a + o.count, 0);
  assert.equal(subTotal, 1, '自建二级那一组应只有被手工指派的那款');
  // **total 取厂商组之和,不是两组相加** —— 相加会把 rt2 数两遍,
  // 写出「全部(7)」而目录只有 6 款,读起来像凭空多出一款。
  assert.notEqual(ax.total, ax.vendors.reduce((a, o) => a + o.count, 0) + subTotal);
});

test('厂商组含自研与加密指数 —— 它们没有二级,只有这一组够得到', () => {
  const ax = vendorAxisOptions(providerCounts(VROWS, {}, SUB_OF), subCounts(VROWS, {}, SUB_OF), SUB_CATS);
  const vals = ax.vendors.map((o) => o.value);
  assert.ok(vals.includes('p:inhouse'), '自研从下拉里消失了 —— 5 款自研游戏没有任何一维筛得到');
  assert.ok(vals.includes('p:cryptogame'), '加密指数从下拉里消失了(它已提升为一级,不进二级组)');
});

test('厂商派生的二级不许再进下拉 —— 那与厂商组是同一件事,列两遍就是重复入口', () => {
  const ax = vendorAxisOptions(providerCounts(VROWS, {}, SUB_OF), subCounts(VROWS, {}, SUB_OF), SUB_CATS);
  assert.deepEqual(ax.subs.map((o) => o.value), ['sub_hot'], '自建二级组里混进了 `v:` 厂商派生项');
  assert.equal(ax.subs[0].label, '推荐位', '自建二级显示成了裸 cuid —— 运营既不知道是什么也不敢点');
});

test('两组选中之后,**另一组的数不许被收窄** —— 它们是同一根轴', () => {
  // 合并前 providerCounts 保留 sub、subCounts 保留 provider,那时它们是两维,没问题。
  // 合并成一个单选控件之后,「不含自己那一维」= 两组一起不含;
  // 少改一边的形态是「选了『推荐位』之后 JILI 从 276 变成 0」,而运营正靠这些数比较着换。
  const withSub = vendorAxisOptions(
    providerCounts(VROWS, { sub: 'sub_hot' }, SUB_OF), subCounts(VROWS, { sub: 'sub_hot' }, SUB_OF), SUB_CATS,
  );
  assert.equal(withSub.total, VROWS.length, '选了自建二级之后,厂商组的数被它收窄了');
  const withProv = vendorAxisOptions(
    providerCounts(VROWS, { provider: 'JILI' }, SUB_OF), subCounts(VROWS, { provider: 'JILI' }, SUB_OF), SUB_CATS,
  );
  assert.equal(withProv.subs.reduce((a, o) => a + o.count, 0), 1, '选了厂商之后,自建二级那一组的数被它收窄了');
});

test('一级(来源/分类)仍然收窄两组 —— 它是父维度,不是并列的另一维', () => {
  const ax = vendorAxisOptions(
    providerCounts(VROWS, { category: 'slots' }, SUB_OF), subCounts(VROWS, { category: 'slots' }, SUB_OF), SUB_CATS,
  );
  assert.equal(ax.total, 3, '筛了品类之后厂商组没跟着收窄 —— 会列出选了必空的项');
  assert.ok(!ax.vendors.some((o) => o.value === 'p:inhouse'), '「原创」下的自研不该出现在「电子」的厂商组里');
});

test('合并轴的值往返:选了什么就筛什么,另一维必须显式回到 all', () => {
  assert.deepEqual(vendorAxisApply('p:REDT'), { provider: 'REDT', sub: 'all' });
  assert.deepEqual(vendorAxisApply('sub_hot'), { provider: 'all', sub: 'sub_hot' });
  assert.deepEqual(vendorAxisApply('all'), { provider: 'all', sub: 'all' });
  // 回显:控件的值由两个后端条件反推,反推错的形态是「筛着 JILI 而框里显示『全部』」。
  assert.equal(vendorAxisValue({ provider: 'REDT', sub: 'all' }), 'p:REDT');
  assert.equal(vendorAxisValue({ provider: 'all', sub: 'sub_hot' }), 'sub_hot');
  assert.equal(vendorAxisValue({}), 'all');
  // 往返一圈必须回到原值(三个落点都靠这对函数接线)。
  for (const v of ['p:REDT', 'p:inhouse', 'sub_hot', 'all']) {
    assert.equal(vendorAxisValue(vendorAxisApply(v)), v, `往返丢了值:${v}`);
  }
});

test('厂商值带前缀 —— 不许靠「像不像 cuid」去猜自建二级', () => {
  // 猜的话,某天有个厂商 key 撞上 cuid 形状就会静默筛错(而两处代码单看都对)。
  const ax = vendorAxisOptions({ REDT: { total: 2 } }, {}, []);
  assert.equal(ax.vendors[0].value, 'p:REDT');
  assert.equal(vendorAxisApply('p:REDT').provider, 'REDT');
});

test('合并轴在**三个落点**各接了一次 —— 合成一条的话删掉其中一处照样绿', () => {
  // ②⁷:一条断言盖多个同类落点 = 守的从「每一处」悄悄变成「还剩至少一处」。
  // 落点三处:平台游戏库 · 租户游戏上架(同一个 Filters,上面那条已钉它被调用两次)· 租户详情游戏授权。
  const lib = readSrc('src/app/admin/games/GamesClient.tsx');
  const panel = readSrc('src/app/platform/tenants/TenantGamesPanel.tsx');
  // ① 两个文件各自都用了单源的选项函数(自己拼一份的话三页会列得不一样)。
  assert.match(lib, /vendorAxisOptions\(view\.provCounts, view\.subCnts, subCats\)/,
    '游戏库没用单源的合并轴选项 —— 自己拼一份必漂');
  assert.match(panel, /vendorAxisOptions\(provCounts, subCnts, subCats\)/,
    '游戏授权页没用单源的合并轴选项');
  // ② 接线:onChange 必须**同时**设两维(纯函数写对、接错地方,故障形态一模一样)。
  assert.match(lib, /const a = vendorAxisApply\(v\);[\s\S]{0,200}setProvider\(a\.provider\); setSub\(a\.sub\);/,
    '游戏库的合并轴只设了一维 —— 上一次的选择会残留着筛,命中恒为 0');
  assert.match(panel, /const a = vendorAxisApply\(v\);[\s\S]{0,200}setProvider\(a\.provider\); setSub\(a\.sub\);/,
    '游戏授权页的合并轴只设了一维');
  // ③ 两组的组名都要在,且两页都有 —— 少了组名运营分不出「Red Tiger」是供应商还是自建分组。
  for (const [name, src] of [['游戏库', lib], ['游戏授权页', panel]] as const) {
    assert.match(src, /label: '厂商', options:/, `${name}缺「厂商」分组`);
    assert.match(src, /label: '自建二级', options:/, `${name}缺「自建二级」分组`);
  }
});

test('旧的两个并排下拉不许回来 —— 那是同一根轴的两个入口', () => {
  // 判据钉**旧标签的完整形态**(`全部厂商(${…})`),不是「出现过『全部厂商』四个字」——
  // 新标签是「全部厂商 / 二级(N)」,含前者做前缀,用 includes 判会恒红。
  for (const f of ['src/app/admin/games/GamesClient.tsx', 'src/app/platform/tenants/TenantGamesPanel.tsx']) {
    const src = readSrc(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');
    assert.doesNotMatch(src, /label: `全部厂商\(\$\{/, `${f}:旧的厂商下拉回来了`);
    assert.doesNotMatch(src, /label: `全部二级\(\$\{/, `${f}:旧的二级下拉回来了`);
    assert.match(src, /label: `全部厂商 \/ 二级\(\$\{/, `${f}:合并轴的「全部」项没了`);
  }
});

test('选中合并轴之后,**来源那一维不许消失** —— 它是父维度,不跟着子维度收窄', () => {
  // 2026-09-07 实机撞到:来源下拉的渲染条件是「选项 ≥ 2 项」,而一个自建二级里的游戏
  // 往往同属一家聚合商 —— 选中它之后来源只剩 1 项,那一格**整个消失**,
  // 运营要先取消二级才能把这一维找回来。HTTP 层看 providerCounts/subCounts 一个都不会红。
  const bySub = sourceCounts(VROWS, { sub: 'sub_hot' }, SUB_OF);
  assert.equal(Object.keys(bySub).length, Object.keys(sourceCounts(VROWS, {}, SUB_OF)).length,
    '选了自建二级之后来源的项数变了 —— 少于 2 项时那个下拉会整个消失');
  const byProv = sourceCounts(VROWS, { provider: 'REDT' }, SUB_OF);
  assert.equal(Object.keys(byProv).length, Object.keys(sourceCounts(VROWS, {}, SUB_OF)).length,
    '选了厂商之后来源的项数变了(这一半 2026-08-29 就该是对的)');
});
