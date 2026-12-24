import test from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import { repoFiles } from './scanFiles';

// 游戏厅(2026-07-26 阶段 4)的守卫。
//
// 这一阶段解决的是「同一件事有四种界面」:`/games` 与 `/games/category/[cat]` 各有
// 桌面/移动两套形态。收敛成一个 `HallBrowser` 之后,承重承诺有四条,
// 每条坏掉都不会报错、只会悄悄退回旧毛病:
//  ① 两个地址必须共用同一个组件(各写一份 → 迟早各维护一半);
//  ② 换厅必须是真实路由跳转(做成前端 state → 首页「全部 N 款 ›」、顶栏品类条、
//     租户配的 Banner ctaHref 全都落不到正确的厅上);
//  ③ 厅内不许裁切(改版前那行是 overflow:hidden,超出屏幕的游戏看不到也滑不到);
//  ④ 厅由租户上架数据生成,组件里不出现分类名。

function sh(cmd: string): string {
  return execSync(cmd, { encoding: 'utf8', shell: '/bin/bash' }).trim();
}

/**
 * 去注释,避免「注释里提了一嘴」被当成真实现。
 *
 * ⚠️ **2026-08-14 修了一个会让守卫静默空转的缺陷。** 原来第一步先扫 JSX 注释
 * `{ /* … *\/ }`,而那个正则的开头 `\{\s*\/\*` 会命中**任何**「`{` 换行后紧跟一段
 * JSDoc」的写法 —— 比如 `interface Props {` 下面第一行就是 `/** … *\/`。
 * 非贪婪匹配随后一路吞到文件里下一个 `*\/}`,**整个组件被当成注释删掉**。
 * 表现是 `codeOf(x).includes('grid-cols-2')` 为 false,而文件里明明写着 ——
 * 正向断言会红(有人来看),但**负向断言会静默变绿**,那才是最贵的一半
 * (与纪律 ②ᵃ「按锚点切一段」同一族)。
 *
 * 改法:块注释只扫一遍(非贪婪的 `/* … *\/` 本来就同时覆盖 JSDoc 与 JSX 注释体),
 * 剩下的空 `{}` 无害。并加一条**前置断言**:剥完不许只剩零头。
 */
/**
 * ⚠️ **2026-09-03 又修了一次,同一族的第二个缺陷:先剥块注释会被行注释里的 `/*` 骗到。**
 *
 * `HallBrowser` 有一行**行注释**写着路径 `` `/games/provider/*` `` —— 那个 `/*` 被上面这条
 * 块注释正则当成注释开头,一路吃到十行之后的 `*\/}`,**中间十几行真代码整段消失**。
 * 这次是被一条正向断言(「搜索行必须渲染两次」实际只数到一次)撞出来的;
 * 若撞上的是负向断言,它会**静默变绿** —— 与本函数上一段说的完全同源。
 *
 * 改法:**先按行剥掉 `//` 注释,再剥块注释**。行注释里的 `/*` 随整行一起消失,骗不到人。
 * 反过来不成立(块注释体里以 `//` 开头的行几乎没有,而它本来就要被删掉)。
 */
function codeOf(path: string): string {
  const raw = readFileSync(path, 'utf8');
  const out = raw
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(out.length > raw.length * 0.25,
    `${path} 去注释后只剩 ${out.length}/${raw.length} 字符 —— 多半是正则吃掉了真实现,`
    + '此时所有负向断言都会静默变绿');
  return out;
}

const INDEX = 'src/app/games/page.tsx';
const HALL = 'src/app/games/category/[cat]/page.tsx';
const PROV_HALL = 'src/app/games/provider/[provider]/page.tsx';
const BROWSER = 'src/components/games/HallBrowser.tsx';
const PROVIDERS = 'src/app/games/providers.ts';
const HOME = 'src/app/page.tsx';
// 首页整条链(2026-09-20):页面骨架 + 聚合读侧 + 判定纯层 + 全部首页组件。守卫按「链」扫,不只扫 page.tsx ——
// 首页现在的逻辑几乎都不在 page.tsx 里,只扫它 = 扫了一个空壳(纪律:「我扫了 200 个文件」不等于「我扫了要守的那个文件」)。
const HOME_SPEC = 'src/lib/homePageSpec.ts';
const HOME_SURFACE = [
  HOME, 'src/lib/homePage.ts', HOME_SPEC,
  ...readdirSync('src/components/home').filter((f) => f.endsWith('.tsx')).map((f) => `src/components/home/${f}`),
];
// 2026-08-14 千款目录改造:网格与分页从 HallBrowser 搬到了 PagedGameGrid(首页搜索与
// 游戏厅共用它),厅清单与计数搬到服务端 `gameBrowse.hallsOf`。守卫**跟着换落点**,
// 意图一个字没变 —— 钉的是「玩家到得了全部 / 厅由数据生成 / 角标走注册表」。
const GRID = 'src/components/games/PagedGameGrid.tsx';
const BROWSE_SPEC = 'src/lib/gameBrowseSpec.ts';
const BROWSE_SRV = 'src/lib/gameBrowse.ts';

test('全部游戏与厅内页共用同一个组件,不许各写一份', () => {
  for (const p of [INDEX, HALL]) {
    assert.ok(codeOf(p).includes('HallBrowser'),
      `${p} 没有用 HallBrowser —— 两个地址又各写了一套界面`);
  }
  // 旧的索引页专用客户端组件必须已删干净(它是「四种形态」里的两种)。
  // 排除本文件:守卫的断言文本里就写着这个名字,不排会永远扫到自己(自我命中)。
  const left = sh(`grep -rl "GamesIndexClient" src/ test/ scripts/ 2>/dev/null | grep -v "test/gameHall.test.ts" || true`);
  assert.equal(left, '', `GamesIndexClient 残留:${left}`);
});

test('换厅必须是真实路由跳转,不能做成前端状态', () => {
  const src = codeOf(BROWSER);
  // 【落点已搬家,不是退役】2026-08-16 左树删除后,换厅入口只剩**顶栏品类段**。
  // 这条守的东西没变(换厅必须是路由跳转,因为厅地址是对外资产:Banner ctaHref、
  // 首页「全部 N 款 ›」都指向 /games/category/…),变的只是它长在哪个文件里。
  const nav = codeOf('src/components/aurora/CategoryBarClient.tsx');
  // `<Link` 与 `href=` 之间会有换行与其它 props(多行 JSX),所以中间放宽 —— 但**限长**,
  // 不许跨到下一个元素去凑(那样任意两处巧合都能让它绿)。
  assert.match(nav, /<Link[\s\S]{0,120}href=\{`\/games\/category\/\$\{c\.id\}`\}/,
    '顶栏品类段的厅不是 <Link> 跳转 —— 换厅成了前端切换,Banner 与楼层的链接会落不到厅');

  // 当前选中项必须来自 props(由路由决定),不许在组件内部用 state 记。
  // 2026-08-17 勘误:原正则钉死了「active 是解构里最后一个 prop」的巧合 ——
  // 加 chips prop(厂商×分类交叉)后在正确的代码上误报。改为顺序无关:
  // 解构里有 active、类型里有 active: string,两者各自成立即可。
  assert.match(src, /\{[^}]{0,160}\bactive\b[^}]{0,160}\}\s*:\s*\{[\s\S]{0,300}active:\s*string/,
    '选中的厅不是从 props 来的 —— 它应该由路由决定');
  assert.ok(!/setActive/.test(src),
    '组件内部用 state 记选中的厅:URL 不再代表当前厅,分享/回退/Banner 跳转都会落错');
});

test('厅内不许裁切 —— 玩家最终到得了这个厅的全部游戏', () => {
  const src = codeOf(GRID);
  // 改版前用 `grid-flow-col grid-rows-1 + overflow-hidden` 结构性地只留一行,其余直接裁掉
  for (const bad of ['grid-flow-col', 'overflow-hidden']) {
    assert.ok(!src.includes(bad),
      `厅内网格出现了 ${bad} —— 超出屏幕的游戏会被裁掉且滑不到,厅里就没有地方能看全`);
  }
  // 手机三列(NFGG 2026-09-21 设计稿「游戏厅」;原来是两列),≥sm 起与改版前相同。
  assert.match(src, /grid-cols-3[\s\S]{0,140}grid-cols-\d/, '厅内网格不是多列自适应网格');

  // 2026-08-14 起「全量铺」变成「分页铺」(千款目录一次性下发 1.41MB)。
  // 判据仍是**玩家到得了全部**,所以这里钉两件事:
  // ① 翻得动 —— 有下一页的信号;② **有一个可点的按钮**,不是只有自动加载。
  assert.match(src, /nextOffset/, '没有「还有没有下一页」的信号 —— 玩家翻不到第二页');
  assert.match(src, /<button[\s\S]{0,200}加载更多/,
    '「加载更多」不是一个真按钮 —— IntersectionObserver 在某些环境里一次都不回调,'
    + '只做自动加载的话那些环境下列表永远停在第一页且零提示(玩家只会以为就这么多)');
  assert.match(src, /IntersectionObserver/, '连自动加载都没有,每屏都要玩家自己点');
});

test('厅由租户上架数据生成,组件里不出现分类名', () => {
  // 厅清单 + 计数 2026-08-14 搬到服务端(客户端不再收整份目录),落点是 `hallsOf`。
  assert.ok(codeOf(BROWSE_SRV).includes('buildCategoryList'),
    '厅清单没有走 buildCategoryList —— 与顶栏品类条、首页楼层不同源');
  for (const p of [INDEX, HALL]) {
    assert.ok(codeOf(p).includes('hallPage'),
      `${p} 没有走 hallPage —— 厅清单/计数/首屏又各取各的了`);
  }
  // 计数与网格必须用同一条判定,否则左树说 128 款、翻到底只有 126 款。
  assert.match(codeOf(BROWSE_SRV), /inHall\(/, '计数没有复用 inHall —— 与网格各筛各的');
  for (const p of [BROWSER, GRID]) {
    const src = codeOf(p);
    for (const name of ['老虎机', '真人', '彩票', '原创']) {
      assert.ok(!src.includes(name), `${p} 里出现了「${name}」—— 有哪些厅必须由数据决定`);
    }
  }
});

// ── 搜索(2026-09-03 加回来;入口只在游戏厅页内,用户当日拍板)───────────────────
//
// 2026-08-16 删的是顶栏那个按钮,底层(取数、判定、结果渲染)是用户拍板留下的。
// 所以这次只补了一个输入框 —— 而**输入框到取数之间有三段接线,断哪一段都不报错**:
// 断第一段打字没反应、断第二段永远搜不出东西、断第三段搜索态铺的是整个大厅。
// 逐段各钉一条(纪律 ②⁷:一条断言盖多个落点,少一段照样绿)。

test('搜索:输入框 → 防抖 → 取数,三段接线各钉一条', () => {
  const src = codeOf(BROWSER);

  assert.match(src, /<input[\s\S]{0,600}?setTyped\(e\.target\.value\)/,
    '游戏厅里没有把输入框接到 `typed` 上 —— 玩家打字没有任何反应');

  assert.match(src, /setTimeout\(\(\) => setQ\(typed\), SEARCH_DEBOUNCE_MS\)/,
    '`typed` 没有进 `q` —— 输入框里有字,而取数层永远收不到关键字(搜不出任何东西)');

  assert.match(src, /<PagedGameGrid q=\{query\}/,
    '搜索态没有把关键字喂给网格 —— 标题写着「搜索"xxx"」而底下铺的是整个大厅');
});

// 搜索框有**两个位置槽**(2026-09-03:桌面并进二级胶囊那一行右侧,移动端单独占一行),
// 每个槽都要在**搜索态与浏览态**各出现一次。
// **按屏宽形态拆开钉,不合并成「至少有一处」** —— 合并的话删掉桌面那半照样绿,
// 而后果是桌面玩家永久失去搜索框、移动端完全正常(本项目为这条判据栽过)。
test('搜索:移动端那个槽在搜索态与浏览态都要渲染', () => {
  const src = codeOf(BROWSER);
  const uses = src.match(/\{searchTop\}/g) ?? [];
  assert.equal(uses.length, 2,
    `移动端搜索框只在 ${uses.length} 个分支里渲染 —— 搜索态与浏览态必须各有一处`
    + '(只在浏览态渲染的话,玩家一搜输入框就消失,改不了关键字也退不出来)');
});

test('搜索:桌面那个槽在搜索态与浏览态都要渲染', () => {
  const src = codeOf(BROWSER);
  const uses = src.match(/\{searchInline\}/g) ?? [];
  assert.equal(uses.length, 2,
    `桌面搜索框只在 ${uses.length} 个分支里渲染 —— 搜索态与浏览态必须各有一处`);
});

test('搜索:桌面的搜索框不许跟着胶囊行一起消失', () => {
  // 二级胶囊只有 ≥2 个选项才渲染(单选项是纯噪声),而**搜索框每个厅都要有**。
  // 把整行的渲染条件照抄成 `chips.length >= 2` 的话,「测试分类」「原创」这类
  // 一个二级都没有的厅在桌面就没有搜索框,而别的厅正常 —— 入口按状态归零。
  const src = codeOf(BROWSER);
  // 勘误(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop §3.2 第 2 条):电脑端的搜索框从这一行搬进了 `PcHallTop` 的工具行
  // (原型 `.tool-r`),原来那条「胶囊行给桌面留 `hidden lg:flex` 分支」随之作废 —— 这一行现在只服务手机。
  // 判据换落点、不换意图:**电脑端搜索框不许看胶囊数**。于是钉两件事:
  //  ① `PcHallTop` 里渲染 `searchBox` 的那段不在任何 `chips.length` 条件之下;
  //  ② 手机胶囊行仍是「有胶囊才渲染」,且电脑端一律让位(`lg:hidden`)。
  const top = regionFrom(src, 'function PcHallTop(', 'function vendorMark(', 'PcHallTop 工具行');
  const tool = regionFrom(top, '<div className="pc-tool-r">', '</div>', 'PcHallTop 工具行右半');
  assert.match(tool, /\{searchBox\}/, '电脑端工具行里没有搜索框了');
  // 胶囊那段条件渲染(`chips.length >= 2 && (<>…</>)`)必须在工具行右半**之前**就收口,且里面没有搜索框
  const cond = regionFrom(top, 'chips.length >= 2 && (', '</>', 'PcHallTop 胶囊条件段');
  assert.doesNotMatch(cond, /searchBox/, '电脑端搜索框被包进了「有胶囊才渲染」的条件里 —— 没有二级的厅在电脑端会没有搜索框');
  const condAt = top.indexOf('chips.length >= 2 && (');
  assert.ok(top.indexOf('</>', condAt) < top.indexOf('<div className="pc-tool-r">'),
    '胶囊条件段没在工具行右半之前收口 —— 搜索框会跟着胶囊一起消失');
  assert.match(src, /chips\.length >= 2 \? 'flex lg:hidden' : 'hidden'/,
    '手机胶囊行的渲染条件变了(应是「有胶囊才渲染、电脑端让位」)');
});

test('搜索:最短字数取自 SEARCH_MIN_LEN,组件里不许自己写一个数', () => {
  // 两处各写一个数的形态:玩家打第一个字时界面进搜索态,而 `browseSlice` 按
  // 「关键字太短」退回按厅浏览 —— 标题写着「搜索"百"」、底下铺的是整个大厅,且零报错。
  const src = codeOf(BROWSER);
  assert.match(src, /const searching = query\.length >= SEARCH_MIN_LEN/,
    '进搜索态的阈值没有取自 `SEARCH_MIN_LEN` —— 它与取数层的口径会漂');
  assert.match(src, /typedLen < SEARCH_MIN_LEN/,
    '「还差几个字」的提示没有取自 `SEARCH_MIN_LEN` —— 提示与真实阈值会各说各的');
});

test('搜索:清空关键字后回到厅内,不许把整厅那一页当成二级筛选的结果', () => {
  // `PagedGameGrid` 对**首次挂载**的 `initial` 是直接采信、不再请求的。搜索完清空关键字
  // 会让厅内那个分支重新挂载 —— 此时若仍带着二级筛选(胶囊亮着某个厂商)却把
  // 服务端直出的**整厅**那一页塞进去,列表与胶囊就对不上,而且零报错。
  const src = codeOf(BROWSER);
  assert.match(src, /<PagedGameGrid hall=\{active\} sub=\{sub\} initial=\{sub \? null : first\}/,
    '厅内网格仍无条件采用服务端首屏 —— 带二级筛选时会显示整厅的数据');
});

test('页内不许再有与顶栏品类条重复的分类入口', () => {
  const src = codeOf(BROWSER);
  // 改版前桌面在标题下放了一排 `.au-seg` 分类**锚点链接**,与正上方的品类条逐项重复。
  // 2026-08-17 判据升级(厂商×分类交叉上线):厅内允许 `.au-seg` 胶囊,但它只能是
  // **厅内二级筛选按钮**(setSub 状态),不许是导航 —— 重复的定义是「两处都在换厅」,
  // 分类厅里的胶囊切的是厂商,与顶栏品类不是同一件事。
  assert.ok(!/<Link[\s\S]{0,200}au-seg/.test(src) && !/au-seg[^>]{0,200}href=/.test(src),
    '厅内胶囊成了导航链接 —— 与顶栏品类条重复,且绕过了「换厅必须真实路由」');
  assert.match(src, /au-seg[\s\S]{0,200}setSub/,
    '厅内胶囊没接 setSub —— 它唯一的合法身份是二级筛选,不是摆设');
  assert.ok(!/href={`#cat-/.test(src), '又用回了页内锚点跳转,而不是真实的厅地址');
});

test('厅内页必须保留移动端底部 Tab 栏 —— 它是浏览页,不是下注页', () => {
  // 隐藏 Tab 栏是给**下注页**的(沉浸下注,底部让给投注面板)。
  // 原判据 `startsWith('/games/')` 把厅内页一起误伤了:手机玩家进厅后
  // 大厅/钱包/活动/我的全部消失,只能靠浏览器返回 —— 而阶段 4 恰恰是把厅内页
  // 提成了主要浏览界面,这个误伤从「小毛病」变成了「主路径断掉」。
  // 2026-07-30 判定收进 `gameRoutes.isBettingPath` 单源后,本守卫从钉「组件里那句手写判断」
  // 改成钉**行为**(钉实现字符串的守卫在正确重构时误报 —— 本轮第二次踩同一类)。
  const src = codeOf('src/components/aurora/MobileTabBarClient.tsx');
  assert.match(src, /isBettingPath\(pathname\)/, 'Tab 栏没走单源判定');
  // ⚠️ 勘误(2026-09-23 NFGG 六合彩):这里原来断言 `startsWith('/lottery/')` **必须在**,
  // 也就是「六合彩投注页要隐藏 Tab 栏」。设计稿把它改了 —— 那一页画着底部导航,
  // 注单坞让到它上面。**所以现在钉的是反过来的事实**,并且把「让位」那一条连带钉住:
  // 只放开 Tab 栏而坞不让位的话,两条固定栏会叠在一起,而两处代码单看都对。
  assert.doesNotMatch(src, /pathname\.startsWith\('\/lottery\/'\)/,
    '六合彩投注页又被排除在底部 Tab 之外了 —— 设计稿那一页是有底部导航的');
  const css = readFileSync('src/app/globals.css', 'utf8');
  // 勘误(2026-09-23):手机六合彩注单坞照 NFGG H5 设计稿浮在底部导航上方 10px,公式多了 `+ 10px`;仍读底栏几何的单源。
  assert.match(css, /\.nfgg-lottery-dock\{bottom:calc\(var\(--au-tabbar-b\) \+ var\(--au-tabbar-h\) \+ 10px\)/,
    '六合彩的注单坞没有让开底部导航 —— 两条固定栏会叠在一起');
  assert.match(codeOf('src/app/lottery/[code]/LotteryPlay.tsx'), /nfgg-lottery-dock/,
    '注单坞没有挂让位的类名 —— 那条 CSS 就成了死样式');
});

test('沉浸判定的行为面:浏览页假、下注页真(供 Tab 栏与顶栏共用)', async () => {
  const { isBettingPath } = await import('../src/components/aurora/gameRoutes');
  assert.equal(isBettingPath('/games/category/slots'), false,
    '厅内页被当成下注页 —— 手机玩家进厅后失去全站导航(2026-07-26 的原始事故)');
  assert.equal(isBettingPath('/games/provider/cryptogame'), false, '分厅页同理');
  assert.equal(isBettingPath('/games/dice'), true, '游戏详情页必须仍是下注页(别把闸整个拆了)');
});

test('厅条:移动端有、桌面没有 —— 两边都不许悄悄反过来', () => {
  // ── ⚠️ 这条守卫当天改过两次,不是反复无常,是用户分两步拍的板 ──────────────
  // ① 2026-08-16 先删两端(「删除 web 端游戏频道的左边的分类区域」);
  // ② 同日用户看了实机后要求把**移动端那半恢复**:
  //    「移动端的游戏页面,还是要保留左边的游戏类别,方便用户快速切换选择游戏」。
  // 所以现在的正确状态是**一边有一边没有**,这正是最容易悄悄写反的形态 ——
  // 两个方向各钉一条(纪律 ②⁷:合成一条「反正有左树」的话,写反了照样绿)。
  const css = readFileSync('src/app/globals.css', 'utf8');
  const src = codeOf(BROWSER);
  // 注释里会写到这些类名与结论,先剥注释再判(纪律 ②ʸ)。
  const cssCode = css.replace(/\/\*[\s\S]*?\*\//g, '');

  // ① 移动端**必须有**:基元在、组件渲染它。
  // ⚠️ 不能只断言「存在 `.au-halls {`」—— 桌面那条 `display:none` 也长这样,
  //    把移动端的基元整块删掉照样绿(第一版就这么栽的)。要钉**移动端那条实质规则**:
  //    66px 的图标条宽度是它的身份证。
  // ⚠️ 不能只断言「存在 `.au-halls {`」—— 桌面那条 `display:none` 也长这样,
  //    把移动端的基元整块删掉照样绿。要钉**移动端那条实质规则**。
  //    勘误(2026-09-21 NFGG):形态从「66px 竖条」改成「整行横滑胶囊条」,身份证也跟着换成
  //    `overflow-x: auto` + 负外边距撑满内容列 —— 竖条时代那条 `w-[66px]` 已不存在(守卫退休条款 ①)。
  const hallsRule = /\.au-halls\s*\{[^}]*\}/.exec(cssCode)?.[0] ?? '';
  assert.match(hallsRule, /overflow-x-auto/, '手机厅条不再是横滑的 —— 厅多了就有几个厅点不到');
  assert.match(hallsRule, /margin-inline:\s*calc\(-1 \* var\(--au-col-pad\)\)/,
    '手机厅条没有撑出内容列的左右留白 —— 胶囊会缩在中间一段里,滑到头还有一截空白');
  assert.ok(/au-halls/.test(src) && /HallLink/.test(src),
    'HallBrowser 没有渲染厅条 —— 手机玩家在游戏频道内又没有换厅入口了(用户明确要求保留)');
  assert.ok(/hallHref/.test(src), '缺 hallHref —— 厅条每一项就不是真实路由跳转了(见文件头约定①)');

  // ③ 左树里**只有玩法分类,没有厂商**(2026-08-17 用户:「移动端不展示游戏厂商的分类」)。
  //    判据钉在 `<nav>` 这一段里面,不是整个文件 —— `provHalls` 这个词在文件别处仍然要出现
  //    (`current` 靠它认出玩家正站在哪个厂商厅),按整文件扫会红在一个正确的用法上。
  const nav = /<nav[\s\S]*?<\/nav>/.exec(src)?.[0] ?? '';
  assert.match(nav, /categoryHalls\.map\(/, '扫不到厅条在铺分类 —— 下面那条反向断言会在空串上空转');
  assert.doesNotMatch(nav, /provHalls\.map\(/,
    '厂商又回到移动端厅条里了 —— 用户 2026-08-17 明确要求移动端不展示厂商分类');
  // ④ 左树里**没有「全部游戏」、每项上图标下分类名、不带游戏数**(2026-09-20 PO 定,与首页楼层竖条一样;
  //    勘误:2026-09-14 曾定「无图标、带游戏数」,已推翻 —— 款数写在右侧标题旁)。
  //    「全部」那一档仍由底部 Tab「游戏」→ `/games` 承担(playerNav 钉着那个落点)。
  //    钉的是过滤本身,不是变量名 —— 把过滤删掉、只留变量名的话照样要红。
  assert.match(src, /const categoryHalls = halls\.filter\(\(h\) => h\.id !== ALL_HALL\)/,
    '手机厅条又把「全部游戏」列进来了 —— PO 2026-09-14 定只列分类(设计稿那一版列的是全量,别照抄)');
  const hallLink = regionFrom(src, 'function HallLink', '\n}', 'HallLink');
  const ic = hallLink.indexOf('au-hall-ic');
  const tx = hallLink.indexOf('au-hall-tx');
  assert.ok(ic >= 0, '手机厅条的胶囊没有图标了 —— PO 2026-09-20 定图标 + 分类名');
  assert.ok(tx > ic, '手机厅条的胶囊必须先图标(au-hall-ic)后分类名(au-hall-tx)');
  assert.match(hallLink, /<FloorIcon iconKey=\{hall\.iconKey\}/, '厅条图标没有按分类的 iconKey 取(与首页分类瓷砖共用 FloorIcon)');
  assert.doesNotMatch(hallLink, /au-hall-n/, '手机厅条的胶囊又带上游戏数了 —— PO 2026-09-20 定去掉(款数写在标题旁)');
  // 竖条时代留下的 `w-full`:横滑之后它会把每颗胶囊撑成整个屏宽(实机 390 上 366px,一屏只看得见一个厅)。
  // 单看那一行代码完全正常,只有打开浏览器才知道 —— 所以钉住它不许回来。
  assert.doesNotMatch(hallLink, /className="au-hall[^"]*\bw-full\b/, '厅条胶囊又挂上 `w-full` 了 —— 每颗会撑满屏宽');
  // 图标键从服务端一路送到竖条:hallsOf 按分类的稳定 key 填,hallPage 真的去取分类映射(不是只在签名里留个参数)
  const browse = readFileSync('src/lib/gameBrowse.ts', 'utf8');
  assert.match(browse, /iconKey: categoryKeys\[c\.id\] \?\? null/, 'hallsOf 没有把分类的稳定 key 填进 HallDef.iconKey');
  assert.match(browse, /hallsOf\(games, categoryKeysById\(maps\)\)/, 'hallPage 没有把分类 key 交给 hallsOf —— 游戏厅竖条会全是通用图标');
  assert.match(browse, /loadCategoryMaps\(tenantId\)/, 'hallPage 没有取分类映射');

  // ② 桌面**必须没有**:靠基元自己的媒体查询藏,不是靠页面挂工具类。
  //    这里钉的是「1024 以上把 .au-halls 关掉」这条规则真的存在 ——
  //    少了它桌面会同时出现左树和顶栏品类段,同一入口一屏两处。
  const desktopOff = /@media\s*\(min-width:\s*1024px\)\s*\{[^@]*?\.au-halls\s*\{[^}]*display:\s*none/.test(cssCode);
  assert.ok(desktopOff,
    '桌面没有把 .au-halls 关掉 —— 桌面会厅条 + 顶栏品类段并存(同一入口一屏两处)');
  assert.ok(!/lg:hidden/.test(/<nav[\s\S]{0,200}?au-halls[\s\S]{0,80}/.exec(src)?.[0] ?? ''),
    '厅条用 `lg:hidden` 这种工具类去藏 —— 组件类能不能生成变体取决于构建配置,失败是静默的,'
    + '桌面会悄悄退回成移动端形态。响应式差异必须写进基元的媒体查询。');

  // 正向前置:右网格还在(否则上面几条是拿一个空文件在比)。
  assert.ok(src.includes('PagedGameGrid'), 'HallBrowser 连右网格都没了 —— 这条守卫在一个空概念上空转');
});

// ── 按游戏方分厅(2026-07-28)──────────────────────────────────────────────
// 厂商是**第二把尺子**:玩法分类决定资金口径(返水/打码/VIP 分组),厂商只决定怎么逛。
// 这一批守卫钉四条,每条坏掉都不报错、只会悄悄退化:
//  ⑤ 厂商清单必须由上架数据生成(硬编码 → 新签的游戏方永远上不了墙);
//  ⑥ 厂商厅必须是真实路由(做成前端筛选 → 首页楼层与 Banner 链接落不到厅);
//  ⑦ 游戏卡角标必须走注册表(**曾写死 'PP'**:第二家接入后它的游戏全被标成别家的名字);
//  ⑧ 分厅不许碰资金口径(返水分组一旦跟着厂商走,费率立刻全错)。

test('厂商清单由上架数据生成,组件与页面里不出现厂商名', { todo: 'PO 2026-09-24 定先不拦:远端同事电脑端样式改动所致,照跑照报、不判红(ADR-54)' }, () => {
  // 反向前置:注册表本身还在,且真的登记着东西 —— 否则下面是拿空概念在比。
  const reg = readFileSync(PROVIDERS, 'utf8');
  assert.match(reg, /PROVIDER_LABELS/, '厂商显示名注册表不见了,厂商厅无从命名');
  const keys = [...reg.matchAll(/^\s{2}([a-z][a-z0-9]*):\s*\{\s*label:/gm)].map((m) => m[1]);
  assert.ok(keys.length >= 2, `注册表里只有 ${keys.length} 家,守卫等于空转`);

  // 厂商 key 与显示名只允许出现在注册表里。扫描面 = 厅组件 + 三个厅页 + **首页整条链**
  // (2026-09-20 首页接回真实数据:页面骨架 + 聚合读侧 + 判定纯层 + `components/home/*`;
  //  此前首页是静态稿、这条只能扫一个只剩壳的 page.tsx)。
  //
  // ⚠️ **注册表里有两条不是厂商**(`elitehubz` = 聚合商、`inhouse` = 自研,见注册表里「一级(来源)的显示名」那段):
  // 它们只在**后台的来源下拉**出现,玩家端的厂商厅永远取不到这两个 key。把它们的显示名(`平台` / `EliteHubz(聚合)`)
  // 也算进「不许写死的厂商名」是**过宽**的 —— 「平台」是句子里最普通的一个词(`该平台暂未上架游戏`),会红在完全正确的文案上。
  // 这条守卫在静态稿时期整段被 `HOME_IS_REPLICA` 跳过,所以这个误报一直没露出来;2026-09-20 首页接回数据、守卫复活时才撞到。
  // 判定收窄成「真厂商」:来源级的两条不进禁用名单,其余(含 cryptogame / PRGM / JILI …)一个字不放松。
  const SOURCE_LEVEL = new Set(['elitehubz', 'inhouse']);
  const vendorEntries = [...reg.matchAll(/^\s{2}([A-Za-z][A-Za-z0-9]*):\s*\{\s*label:\s*'([^']+)'/gm)]
    .filter((m) => !SOURCE_LEVEL.has(m[1]));
  assert.ok(vendorEntries.length >= 10, `真厂商只解析出 ${vendorEntries.length} 家,守卫等于空转`);
  const labels = vendorEntries.map((m) => m[2]);
  // key 的禁用范围与原判定一致:只禁小写开头的(大写 2~4 字母的厂商码 PT / DG / JDB 会撞普通词的子串);
  // 厂商的**显示名**则全部禁用(含大写码同名的那些,如 JILI / JDB)。
  const banned = [...vendorEntries.map((m) => m[1]).filter((k) => /^[a-z]/.test(k)), ...labels];
  for (const p of [BROWSER, GRID, BROWSE_SPEC, BROWSE_SRV, INDEX, HALL, PROV_HALL, ...HOME_SURFACE]) {
    const src = codeOf(p);
    const found = banned.filter((b) => src.includes(b));
    assert.deepEqual(found, [],
      `${p} 里出现了写死的厂商标识:${found.join('、')} —— 有哪些厂商必须由上架数据决定`);
  }

  // 厂商清单要真的走 buildProviderList(与厅内厂商胶囊、游戏厅左树同源)。
  // 2026-08-14:三个厅页的落点从页面自己算,改成服务端 `gameBrowse.hallsOf` 统一算;
  // 2026-09-20:首页楼层的厂商清单落在纯层 `homePageSpec.buildHomeFloors`(再经 `mergeVendorDefs` 合并覆盖与图)。
  for (const p of [BROWSE_SRV, HOME_SPEC]) {
    assert.ok(codeOf(p).includes('buildProviderList'),
      `${p} 没有走 buildProviderList —— 厂商清单与别处不同源`);
  }
  assert.ok(codeOf(HOME_SPEC).includes('mergeVendorDefs'),
    `${HOME_SPEC} 没有走 mergeVendorDefs —— 首页的厂商显示名 / 排序 / 隐藏 / 图会与厅内胶囊各算一遍`);
});

test('厂商厅:每种屏宽各有且只有一个门 —— 电脑走首页厂商卡,手机走游戏厅里的厂商下钻', { todo: 'PO 2026-09-24 定先不拦:远端同事电脑端样式改动所致,照跑照报、不判红(ADR-54)' }, () => {
  // 厂商厅(PP 电子 / 加密指数)的入口在 2026-08-16~17 三天里变了三次,都是用户拍的板,最后停在「全站零入口」。
  // **2026-09-20 亚洲版首页 PRD 推翻了这一条**(PO 拍板「楼层改成主推游戏 + 厂商」):首页楼层的厂商卡点进去就是
  // `/games/provider/<厂商>`,厂商厅从此重新有入口 —— 但**只有这一处**。
  //
  // 这条守卫钉的是「入口在哪、只在哪」,而不是「厂商厅没坏」:
  //   · 首页那一处是有意的(下面断言它就是 `HomeVendorCard`);
  //   · 游戏厅左树 / 顶栏品类段 / 底部 Tab **仍然没有**入口 —— 那些地方要加,得先回答会不会与首页列得不一样
  //     (一屏两处 + 列得不一样是本仓库点过名的最糟形态),并同步本守卫与 design-system。
  //
  // ⚠️ 历史教训留痕:更早一版这条按 `href…games/provider/` 逐行 grep,而拼地址那行是
  // `return \`/games/provider/${…}\`;` —— 整行没有 `href` 两个字,于是入口都回来了它还报「0 处」。
  // **按「长得像什么」grep,匹配的是写法不是事实**(纪律 ②ˣ)。现在扫的是「哪些文件的
  // **代码行**里出现了这个地址」,不看它长什么样。
  assert.ok(readFileSync(PROV_HALL, 'utf8').includes('HallBrowser'),
    '厂商厅页没有复用 HallBrowser —— 又多了一套要各自维护的界面');

  // ⚠️ 必须**按行剥注释再判**:`HallBrowser` / `MobileTabBarClient` 的注释里写着 `/games/provider/`(解释它为什么没入口)。
  // 裸 grep 会把这些说明当成实现,守卫红在自己的留痕上 —— 本项目栽过的同一形态(纪律 ②ʸ)。
  //
  // 这里**不能用本文件的 `codeOf`**:它带一条「去注释后剩余比例过低就报错」的自检,
  // 而 `gameRoutes.ts` 本来就是注释占八成的判定文件,会红在一个无关的原因上。
  const codeLines = (f: string) => readFileSync(f, 'utf8').split('\n')
    .filter((l) => { const t = l.trim(); return t && !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*'); });
  // 前置:扫描面得真的扫得到东西,否则下面的 deepEqual 是拿空集合在比(纪律:负向守卫要先证明扫到目标)。
  const scanned = (sh(`grep -rl "games/provider/" src/components/ 2>/dev/null || true`) || '')
    .split('\n').filter(Boolean);
  assert.ok(scanned.length > 0,
    '扫描面塌了:src/components 下连注释里都不再提这个地址 —— 这条守卫已经在空转');

  const linkers = scanned.filter((f) => codeLines(f).some((l) => /games\/provider\//.test(l)));
  // **每种屏宽各有且只有一个门**(2026-09-21 NFGG 之后的状态):
  //   · 电脑 → 首页楼层的厂商卡(`HomeVendorCard`);
  //   · 手机 → 游戏厅里选中某个厂商二级之后那条「查看 X 的全部游戏」下钻(`HallBrowser`,`lg:hidden`)。
  // 合成「至少有一处」的话,删掉其中一端照样绿,而那一端的玩家就再也进不去厂商厅了(纪律 ②⁷)。
  // 勘误(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop §3.2-1):电脑端首页整页换成 NFGG PC 原型,
  // **电脑那个门搬到了 `PcHome` 的「合作厂商」横滑卡**(原型 `#hot`)。原来的首页楼层(`HomeFloors` 里的 `HomeVendorCard`)
  // 整块包进了 `lg:hidden`,电脑上看不见了;手机楼层本来就不渲染厂商卡。所以 `HomeVendorCard` 仍是一个「有地址的文件」,
  // 但**实际可达的门仍是每种屏宽一个**:电脑 = `PcHome`,手机 = `HallBrowser`。下面另钉「楼层在电脑端隐藏 / PcHome 被渲染」。
  assert.deepEqual(linkers.sort(), ['src/components/games/HallBrowser.tsx', 'src/components/home/HomeVendorCard.tsx', 'src/components/home/PcHome.tsx'],
    `厂商厅的站内入口应当**恰好两处**(电脑首页厂商卡 + 手机游戏厅的厂商下钻),实际:${linkers.join(' · ') || '(一处都没有)'}。`
    + '多出来的要先回答它与既有那两处会不会列得不一样;少了任一处 = 那种屏宽的玩家进不去厂商厅(能力凭空消失)');

  // 首页那一处必须真的被渲染:文件在但没人 import,是「能力消失而测试全绿」的形态(拆页纪律 5)。
  // **手机与电脑刻意不同,两个方向各钉一条**(纪律 ②⁷ + 「一边有一边没有是最容易写反的形态」):
  //
  // ⚠️ **勘误(2026-09-21,NFGG 手机端整体替换)**:上一版这里两端都要求**首页**渲染厂商卡。
  // NFGG 设计稿的手机首页**没有厂商卡** —— 分类厅由瓷砖承担入口,下面只有「热门 / 最近玩过」两行横滑。
  // 手机那个门**没有消失,是搬家了**:搬到游戏厅里,选中某个厂商二级之后出现的那条下钻
  // (`nfgg-hall-provider-link`,`lg:hidden`)。与 PO 2026-08-17「移动端不展示游戏厂商的**分类**」不冲突 ——
  // 那条说的是不要在换厅入口里列厂商,这条是在厅内选了厂商之后才出现的下钻。
  const floorsSrc = codeOf('src/components/home/HomeFloors.tsx');
  const mobile = regionFrom(floorsSrc, 'function MobileShelf', 'function DesktopFloor', '首页楼层 · 手机');
  const desktop = regionFrom(floorsSrc, '<FloorShelf', '</FloorShelf>', '首页楼层 · 电脑');
  assert.doesNotMatch(mobile, /<HomeVendorCard\b/, '首页手机楼层又渲染了厂商卡 —— 手机换厅走分类瓷砖,厂商卡是第二排对不上的分类');
  // 勘误(2026-09-23):原断言「电脑楼层渲染 HomeVendorCard」—— 那一层现在在电脑端整块隐藏,电脑的门换成了 PcHome 的厂商卡。
  // 改钉三件事(逐条,纪律 ②⁷):楼层在电脑端被隐藏 · 首页渲染了 PcHome · PcHome 的厂商卡真的指向厂商厅。
  const home = codeOf(HOME);
  assert.match(home, /<div className="order-5 lg:hidden"><HomeFloors /, '首页楼层在电脑端没有隐藏 —— 电脑首页会出现两排厂商入口(旧楼层 + PcHome)');
  assert.match(home, /<PcHome\b/, '首页没有渲染 PcHome —— 电脑上厂商厅零入口');
  assert.match(codeOf('src/components/home/PcHome.tsx'), /href=\{`\/games\/provider\/\$\{encodeURIComponent\(v\.id\)\}`\}/, 'PcHome 的厂商卡没有指向厂商厅');

  // 手机横滑架上的卡 = 游戏厅那一档(`variant="hall"`:名字与厂牌排在封面**外面**),电脑楼层仍是默认档(名字压在图上)。
  // **两个方向各钉一条** —— 这正是「一边有一边没有」的形态:2026-09-22 实机比对时,手机这一处漏传 variant,
  // 卡片把游戏名盖在封面上,与设计稿 `shelfHtml`(`.gname` / `.gnote` 是 `.gcover` 的兄弟节点)对不上,
  // 而 typecheck 与当时全部守卫都绿(`variant` 是可选参数,漏传只是退回默认档)。
  assert.match(mobile, /<GameTile[^/]*variant="hall"/, '首页手机横滑架的游戏卡没传 variant="hall" —— 名字又被压回封面上了');
  assert.doesNotMatch(desktop, /variant="hall"/, '首页电脑楼层也用上了游戏厅档的卡 —— 电脑楼层保持原样(PO 只换手机)');

  // 该租户没上架这家 → 404,与分类厅同口径(空厅不该有页面)。
  // 有了入口之后这条更要留着:玩家点进一家刚下架的厂商,必须是 404 而不是一个空厂商厅。
  assert.match(codeOf(PROV_HALL), /notFound\(\)/,
    '厂商厅缺 404 兜底:玩家能打开一个空厂商厅');
});

test('游戏卡没有厂商角标,也不许写死某一家(勘误 2026-09-20 晚:PO 定删除左上角的厂商标识,原「角标走厂商注册表」随之退休)', () => {
  // 这条原来是真实缺陷的反证:改版前 `kind === 'provider' ? 'PP' : undefined` 出现在三处,接了第二家之后它的游戏全被标成 PP。
  // 现在厂商角标整个删除(`providerBadge` 函数也不存在了),所以判据换成:① 卡片链上不许再出现厂商角标的来源;② 仍不许写死某一家。
  const scan = [GRID, 'src/components/lobby/LobbySections.tsx', 'src/components/lobby/GameTile.tsx'];
  for (const p of scan) {
    const src = codeOf(p);
    assert.ok(!/'PP'|"PP"/.test(src), `${p} 里又出现了写死的 'PP' 角标 —— 别家游戏会被标成 PP`);
    assert.ok(!src.includes('providerBadge'), `${p} 又用回了 providerBadge —— 游戏卡左上角的厂商标识已按 PO 要求删除`);
  }
  assert.ok(!/export function providerBadge/.test(codeOf('src/app/games/providers.ts')), 'providers.ts 里又导出了 providerBadge(它已没有消费方)');
  // 逐个调用点各钉一条:分页网格铺的卡不传厂商角标(传了就会在左上角画出厂商名)
  assert.match(codeOf(GRID), /<GameTile key=\{g\.code\} g=\{g\} loggedIn=\{loggedIn\} variant=\{tileVariant\} \/>/, '分页网格给游戏卡传了 badge —— 左上角又有厂商标识了');
  // 首页整条链上仍不许写死 'PP'
  for (const p of HOME_SURFACE) {
    assert.ok(!/'PP'|"PP"/.test(codeOf(p)), `${p} 里出现了写死的 'PP' —— 首页不许另造一套厂商角标`);
  }
});

test('分厅是展示维度;资金口径可以按厂商分层,但只许锚厂商码、不许读显示名', () => {
  // ── 2026-08-28 这条规则改过一次,原话已经不成立,别按原话读 ──────────────────
  // 原文是「厂商模块一旦被资金侧引用,费率分组就会跟着厂商走」——把厂商定为纯展示维度。
  // 用户 2026-08-28 拍板**二级(厂商)也能配费率**:`gamePlane` 现在是四层
  // game → vendor → group → default,一级仍在、仍是兜底。所以「费率跟着厂商走」
  // 从缺陷变成了需求,原规则失效。
  //
  // **但它保护的那件事还在,而且更要紧**:定价必须锚在**厂商码**上,
  // 绝不能读厂商的显示名或隐藏状态 —— 运营把「Red Tiger」改成「红虎」、或在二级里
  // 把它藏起来,已发生流水的费率一分都不该变。所以规则收窄成:
  //   · 定价解析那两个模块(gamePlane / gameCategories)**完全不许**引用厂商展示模块;
  //   · 展示层可以引用,但要逐个豁免并正向断言它只取显示名。
  const PRICING = ['src/lib/gamePlane.ts', 'src/lib/gameCategories.ts'];
  for (const f of PRICING) {
    const src = readFileSync(f, 'utf8');
    // **只扫 import,不扫全文** —— 这两个文件的注释里就写着那个模块的路径
    //(说明「原来的红线在哪、为什么改」),全文扫会把注释当成引用而红。
    assert.ok(!/^\s*import[^;]*from '[^']*games\/providers'/m.test(src),
      `${f} 引用了厂商展示模块 —— 定价必须锚厂商码,不许经过显示名注册表`);
  }
  // **厂商注册表本身必须是叶子**:它不许引用任何资金模块。
  // 这一条比「谁不许引用它」更根本 —— 它自己不碰钱,别人从它那里就只可能拿到展示物。
  const REG = readFileSync('src/app/games/providers.ts', 'utf8');
  for (const money of ['ledger', 'postJournal', 'rebate', 'vip', 'bonus', 'gamePlane', 'prisma']) {
    assert.ok(!new RegExp(`^\\s*import[^;]*from '[^']*${money}`, 'im').test(REG),
      `厂商注册表引用了 ${money} —— 它必须是纯展示的叶子模块,否则「引用它 = 只拿到展示物」这个前提不成立`);
  }

  // 其余引用它的 `src/lib/` 文件必须**逐个登记并写明理由**。登记本身就是价值:
  // 下一个人加引用时会被这条守卫拦一次,而不是悄悄加进去。
  const DISPLAY_ONLY: Record<string, string> = {
    // 2026-09-05 从 `vipView.ts` **迁到这里**:返水的取名收成一处之后,比例表与明细
    // 共用同一本「名册」,而装配名册的是这个文件,vipView 自己不再碰厂商模块。
    // 它取的是 `knownProviderLabel`(认不出返 null),仍然只是显示名。
    'src/lib/rebateLabels.ts': '返水名册要给「厂商那一行」一个名字(knownProviderLabel);比例表与明细共用',
    'src/lib/gameVendors.ts': '二级分类的聚合与显示名合并层 —— 它就是厂商展示维度的服务端读侧',
    // 2026-08-29 加「按二级筛选」时登记:它只取 `PROMOTED_VENDORS`(哪些供应商已被
    // 提升为一级),用来让筛选判定与「二级分类」列的显示**完全对齐** ——
    // 那一列对 cryptogame 显示「—」,所以它也不该能被二级筛选命中。
    // 这是**展示维度的判定**,不碰钱:这条守卫真正守的是 gamePlane / gameCategories
    // 那两个定价模块(上面 PRICING 那一轮),它们仍然一个字都不许引。
    'src/lib/adminGameListSpec.ts': '后台列表的二级筛选要与「二级分类」列同判定(只取 PROMOTED_VENDORS)',
    // 2026-09-20 亚洲版首页:楼层的厂商卡清单与图的解析链。取的是 `buildProviderList` / `mergeVendorDefs`
    // ——与厅内厂商胶囊**同一份合并**(显示名 / 排序 / 平台隐藏 / 租户图),不碰账本 / 发放 / 返水 / VIP。
    // 首页只读、不写任何业务数据(PRD §3.6 幂等格),所以它满足「只管怎么逛」;下面 HOME_LAYER 再单独断言它不碰资金模块。
    'src/lib/homePageSpec.ts': '首页楼层判定:厂商清单与图的解析链(buildProviderList / mergeVendorDefs),纯展示',
    // 2026-12-24 玩家投注记录(T02):每一注下面写一个玩家看得懂的厂商名。金额 / 派彩 / 状态来自
    // `betRecords.ts`(它不引厂商模块);下面单独断言这里只取 knownProviderLabel、且不碰资金模块。
    'src/lib/playerBets.ts': '玩家投注记录要给三方注一个厂商显示名(只取 knownProviderLabel)',
  };
  for (const f of Object.keys(DISPLAY_ONLY)) {
    assert.ok(/^\s*import[^;]*from '[^']*games\/providers'/m.test(readFileSync(f, 'utf8')),
      `${f} 登记了豁免却没有引用厂商模块 —— 名单过期了,删掉这一行`);
  }

  // 两个豁免的**理由不同,断言也不同**,别合成一份名单:
  //  · BROWSE_LAYER 的理由是「只管怎么逛」→ 断言它不碰资金模块;
  //  · DISPLAY_ONLY 的理由是「只取显示名」→ 断言它从厂商模块只取 providerLabel(上面已断言)。
  //    vipView 当然要读返水,拿 BROWSE_LAYER 那条断言去套它必然误报(第一版就是这么红的)。
  const BROWSE_LAYER = ['src/lib/gameBrowse.ts', 'src/lib/gameBrowseSpec.ts'];
  // 同样**只算真的 import**:`grep -rl "games/providers"` 会把注释里提到那个路径的文件
  // 也算进来(gamePlane 的注释正写着「原来的红线在哪」),而注释不是引用。
  const users = sh(`grep -rlE "^\\s*import[^;]*from '[^']*games/providers'" src/lib/ 2>/dev/null || true`)
    .split('\n').filter((f) => f && !BROWSE_LAYER.includes(f) && !(f in DISPLAY_ONLY));
  assert.deepEqual(users, [],
    `资金/服务层引用了厂商展示模块:${users.join('、')} —— 分厅只许影响怎么逛,不许影响怎么算钱`);

  // 豁免的那两个必须是纯展示:碰不得账本 / 发放 / 返水 / VIP。
  // 首页判定层(DISPLAY_ONLY 里的 homePageSpec)的理由同样是「只管怎么逛」,断言与 BROWSE_LAYER 同一条 ——
  // 各自写在名单里、断言却只套在 BROWSE_LAYER 上的话,这一个新豁免就是**没有下限的豁免**(纪律 ②⁷)。
  const HOME_LAYER = ['src/lib/homePageSpec.ts'];
  for (const f of [...BROWSE_LAYER, ...HOME_LAYER]) {
    const src = readFileSync(f, 'utf8');
    for (const money of ['ledger', 'postJournal', 'rewards', 'rakeback', 'rebate', 'vip']) {
      assert.ok(!new RegExp(`from '[^']*${money}`, 'i').test(src),
        `${f} 引用了资金模块(${money})—— 它被豁免的前提是「只管怎么逛」,现在这个前提不成立了`);
    }
  }

  // 投注记录的豁免理由是「只取显示名」:引进来的只许是 knownProviderLabel,也不许碰账本 / 发放 / 返水 / VIP。
  const bets = readFileSync('src/lib/playerBets.ts', 'utf8');
  assert.deepEqual([...bets.matchAll(/^\s*import\s*\{([^}]*)\}\s*from '[^']*games\/providers'/gm)].map((m) => m[1].trim()), ['knownProviderLabel'],
    'playerBets 从厂商模块取了显示名以外的东西');
  for (const money of ['ledger', 'postJournal', 'rewards', 'rakeback', 'rebate', 'vip']) {
    assert.ok(!new RegExp(`from '[^']*${money}`, 'i').test(bets), `playerBets 引用了资金模块(${money})—— 它只读、只做展示`);
  }

  // 反向前置:资金侧的分组函数确实还在(否则上面这条是拿空概念在比)
  assert.ok(readFileSync('src/lib/gameCategories.ts', 'utf8').includes('resolveCategory'),
    '玩法分类解析不见了 —— 资金分组的来源没了');
});

// ── 下注沉浸页的"沉浸"必须四处齐全(2026-08-17)──────────────────────────────
//
// 顶栏、底部 Tab 早就在下注页隐藏了,而**页脚与给底部 Tab 让路的那 96px 内边距一直还在** ——
// 底下白白占着近一屏的十分之一,把游戏画面往上挤,且没有任何东西会报错。
// 判据必须是同一个 `isBettingPath` 单源:各判一次的形态是「新增一个下注子路径,
// 顶栏藏了、页脚还在」。**四个落点各钉一条** —— 合并成「至少有一处用了单源」的话,
// 漏掉其中一个照样绿,那正是这次要修的形态。
test('下注沉浸页:顶栏 / 底部 Tab / 页脚 / main 内边距 四处共用同一个判据', () => {
  const strip = (f: string) => readFileSync(f, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

  for (const [f, why] of [
    ['src/components/aurora/StickyChrome.tsx', '顶栏'],
    ['src/components/aurora/MobileTabBarClient.tsx', '底部 Tab'],
    ['src/components/aurora/AppFooter.tsx', '页脚'],
    ['src/components/aurora/PlayerMain.tsx', 'main 的底部内边距'],
  ] as const) {
    assert.match(strip(f), /isBettingPath\(/, `${why}(${f})没走 isBettingPath 单源`);
  }

  // main 的普通页面底部留白在下注页必须归零；不把普通页的具体间距写死在这条守卫里。
  const main = strip('src/components/aurora/PlayerMain.tsx');
  assert.match(main, /isBettingPath\([^)]*\)\s*\?\s*''\s*:\s*'pb-[^']+'/,
    'PlayerMain 里下注页那一档不是"无内边距" —— 底下会多出无用留白');
  assert.match(readFileSync('src/app/layout.tsx', 'utf8'), /<PlayerMain>/,
    'layout 没有渲染 PlayerMain —— 判据写了没人用,内边距照样在');
  assert.doesNotMatch(readFileSync('src/app/layout.tsx', 'utf8'), /<main[^>]*pb-24/,
    'layout 里又写回了一个带 pb-24 的裸 main —— 两处各写一份,改一处不生效');
});

test('三方游戏画面:通栏走基元、高度不许再用手写的经验值', () => {
  const src = readFileSync('src/app/games/launch/[code]/page.tsx', 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

  // 通栏只许用基元:自己写 100vw 会把滚动条宽度算进去,文档被撑宽、页面能左右拖,
  // 而这只有在真机上左右拖一下才看得见(rules/frontend-aurora.md 的通栏那条)。
  assert.match(code, /au-bleed/, '游戏画面没有通栏 —— 宽屏上两侧白白空着');
  assert.doesNotMatch(code, /100vw/, '页面里自己写了 100vw —— 必须用 .au-bleed 基元');

  // 高度用 flex 吃满,不许再出现「减掉一个拍脑袋的总数」那种写法:
  // 那个数会在游戏头高度一变时悄悄不准,而不会有任何报错。
  assert.doesNotMatch(code, /100dvh\s*-\s*1\d\dpx/,
    '又出现了「100dvh 减去一个三位数」的经验值 —— 游戏头高度一改它就不准,且不报错');
  assert.match(code, /flex-1/, '画面没有用 flex 吃满剩余高度');
  assert.match(code, /min-h-0/, '缺 min-h-0 —— flex 子项默认最小高度是内容高度,收不下去');
});

test('遮罩卡上「维护中」那几个字是 14px(旧玩家端),且每套玩家前端各只有一处画它', () => {
  // 用户 2026-08-28 指定的字号。它是**玩家唯一能看到的"这游戏为什么点不动"的说明**,
  // 小一档就退回成一个看不清的角标,而这件事只有肉眼看得见 —— 单测不渲染、E2E 断的是发没发钱。
  const read = (f: string) => readFileSync(f, 'utf8');
  const tile = read('src/components/lobby/GameTile.tsx');
  const label = regionFrom(tile, 'masked ? (', '{g.maskLabel}', '遮罩字号守卫(样式段)');
  // 2026-09-18 起玩家端组件不写任意值字号(`test/playerFontScale.test.ts`),14px 的写法是 `text-sm`
  // (tailwind.config 没改预设,text-sm 就是 14px)。原判定钉的是写法 `text-[14px]` 而不是字号本身 ——
  // 换成同值档位它会红,而玩家看到的一个像素都没变。
  assert.match(label, /(?<![\w:-])text-sm(?![\w-])/, '遮罩文字不是 14px(text-sm)了');
  // 「只有一处」是这条守卫成立的前提:多一处画法,改字号时必然只改到其中一处
  //(全站 5 处画头像圆、只有 2 处读 avatarUrl 就是这么来的)。
  const files = repoFiles(/^src\/.*\.tsx$/).filter((f) => !f.includes('/admin/'));
  // 前置断言(T08):塌成 0 时下面的 deepEqual 也会红,但报的是「出现了第 0 处画法」,
  // 把人引去查画法而不是扫描器(纪律 ②ᵉ)。钉在排除后台之后的这一份上。
  assert.ok(files.length > 50, `前置断言:扫描面为空或塌了,只扫到 ${files.length} 个玩家端 .tsx`);
  assert.ok(files.includes('src/components/lobby/GameTile.tsx'), '前置断言:扫描面里没有 GameTile.tsx —— 扫描面塌了');
  // 「只有一处」原先按全站算;2026-12-19 起改成**每套前端各一处**(D-677)。原判定为什么要改:
  // /v2 是独立样式面(`.w2` 设计稿样式),不能复用 Aurora 的 GameTile,它必须有自己的一处画法;
  // 放宽的只是「全站一处」→「每套前端一处」,不是加豁免 —— 两套各自仍钉死恰好一个文件,任一套多出第二处照样红。
  // 14px 那条(上面的 text-sm)只对旧 GameTile 成立,不扩到 /v2(设计稿没有遮罩样式)。
  const isV2 = (f: string) => f.startsWith('src/components/v2/') || f.startsWith('src/app/v2/');
  const V2_MASK = 'src/components/v2/pages/games/maskText.tsx';
  assert.ok(files.includes(V2_MASK), `前置断言:扫描面里没有 ${V2_MASK} —— 扫描面塌了或 /v2 的画法挪了地方`);
  const renderers = files.filter((f) => /\{\s*g?\.?maskLabel\s*\}/.test(read(f)));
  const legacy = renderers.filter((f) => !isV2(f));
  const v2 = renderers.filter(isV2);
  assert.deepEqual(legacy, ['src/components/lobby/GameTile.tsx'],
    `旧玩家端的遮罩文字出现了第 ${legacy.length} 处画法 —— 收进 GameTile,否则改字号只会改到其中一处:\n  ${legacy.join('\n  ')}`);
  assert.deepEqual(v2, [V2_MASK],
    `/v2 的遮罩文字出现了第 ${v2.length} 处画法 —— 收进 maskText.tsx,否则改文案只会改到其中一处:\n  ${v2.join('\n  ')}`);
});

// ── 游戏卡名字条(2026-09-20 晚 PO 定,手机与电脑同一张卡):白底、贴卡片底边、左右也贴边(无间隙),只有游戏名一行 ──────────

test('游戏卡:默认档仍是 3:3.6 + 压图名字条;游戏厅档(两端)是近正方形封面 + 名字在图外', () => {
  const css = readFileSync('src/app/globals.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  // ⚠️ 锚点必须**按行首**取:本文件里还有 `.au-tile-hall .au-tlab { display:none }`(手机游戏厅那一档),
  //    裸 `.au-tlab\s*\{` 会先抓到它,于是下面整串断言都在比一条只有一行 display 的规则(本轮实撞)。
  const rule = css.match(/^\s*\.au-tlab\s*\{[^}]*\}/m)?.[0];
  assert.ok(rule, '样式里找不到 .au-tlab 的规则(守卫锚点丢了)');
  assert.match(rule, /\babsolute\b/, '名字条不再叠在卡面上了(PO 要的是叠在图底部的名字条)');
  assert.match(rule, /\binset-x-0\b/, '名字条左右没有贴边(inset-x-0)—— 卡片两侧会留缝');
  assert.match(rule, /\bbottom-0\b/, '名字条没有贴卡片底边(bottom-0)—— 底部会留缝');
  assert.doesNotMatch(rule, /inset-x-\[|bottom-\[/, '名字条又写了内缩间隙(inset-x-[Npx] / bottom-[Npx])');
  const alpha = Number(rule.match(/background:\s*rgba\(255,\s*255,\s*255,\s*(\.\d+|0?\.\d+|1)\)/)?.[1]);
  assert.ok(Number.isFinite(alpha), '名字条不是 rgba(255,255,255,α) 的白底');
  assert.ok(alpha >= 0.6 && alpha < 1, `名字条透明度 α=${alpha} 不在「有点透明」的范围(0.6~1 之间,不含 1):全不透明 = 又变回实白,太透明 = 深色字在图上看不清`);
  assert.doesNotMatch(rule, /backdrop-filter/, '名字条又用了 backdrop-filter —— 压在自家封面上的东西不做玻璃(每块一次独立背景快照)');
  assert.doesNotMatch(rule, /border\s*:|rounded-/, '名字条又带描边 / 自己的圆角了(圆角应由卡片 overflow:hidden 裁出)');
  const tileSrc = codeOf('src/components/lobby/GameTile.tsx');
  // 卡片比例与图片裁法:恢复最开始的样子,不许再「优化」
  // **`default` 档**(首页楼层 / 搜索)仍然是 3:3.6 + 名字条压在图上 —— 这一半一个字没改。
  assert.match(tileSrc, /variant === 'hall' \? ' au-tile-hall' : ' aspect-\[3\/3\.6\]'/, '默认档的游戏卡比例不是 3:3.6 了');
  // 勘误(2026-09-22 PO 定):`hall` 档(游戏厅)**两端都用** NFGG 那版(封面近正方形 + 名字在图外)。
  // 它一度被锁在 `<1024px`(因为 2026-09-20 晚 PO 否过「名字挪到图下面」),PO 当面推翻那条旧决定,
  // 所以「桌面必须补回 3/3.6」与「手机样式必须锁在媒体查询里」两条随之退休(守卫退休条款 ①)。
  // **反向钉住**:`hall` 档不许再被断点切开 —— 切开就会出现「手机一种卡、桌面另一种卡」,
  // 而那正是 PO 这次明确不要的形态。
  assert.doesNotMatch(css, /@media[^{]*\{[^@]*?\.au-tile-hall\b/, '`hall` 档又被断点切开了 —— PO 2026-09-22 定两端同一套卡');
  assert.match(css, /\.au-tile-hall > \.au-tile-cover\s*\{[^}]*aspect-ratio:\s*1\s*\/\s*1\.05/, '游戏厅卡的封面不是设计稿的近正方形(1/1.05)');
  assert.match(tileSrc, /className="absolute inset-0 h-full w-full object-cover /, '封面图不是 object-cover 铺满 —— 卡片的图片裁法被改了');
  assert.doesNotMatch(tileSrc, /object-contain|aspect-square|aspect-\[9\/8\]/, '游戏卡又出现了方卡 / 9:8 图区 / object-contain —— 这些试过、PO 判「更乱」');
  // 封面盒在 `default` 档不许生成盒子(`display:contents`)—— 它一旦变成真盒子,
  // 卡面上那些 `absolute`(角标 / 遮罩 / 播放三角)的包含块就换人了,桌面卡会当场错位。
  assert.match(css, /\.au-tile-cover\s*\{[^}]*display:\s*contents/, '封面盒在默认档不是 display:contents —— 会改变桌面卡的定位基准');
  const bar = regionFrom(tileSrc, '<span className="au-tlab">', '</span>', '游戏卡名字条');
  assert.doesNotMatch(bar, /text-white/, '白底上又写了白字 —— 游戏名会看不见');
  assert.match(bar, /\{g\.name\}/, '名字条里没有游戏名');
  assert.ok(!/g\.(description|vendorName|provider)\b/.test(bar), '名字条里又塞了游戏名以外的东西');
});

test('游戏名与厅条分类名不许太粗太黑(PO 2026-09-20 晚):字重 ≤600,不用近黑色', () => {
  const css = readFileSync('src/app/globals.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const hallTx = css.match(/\.au-hall-tx\s*\{[^}]*\}/)?.[0];
  assert.ok(hallTx, '样式里找不到 .au-hall-tx 的规则(守卫锚点丢了)');
  assert.doesNotMatch(hallTx, /font-(bold|extrabold|black)/, '分类名字重又回到了 700 以上 —— 太粗(PO 2026-09-20 晚定 600)');
  assert.match(hallTx, /font-semibold/, '分类名不是 font-semibold');
  // 勘误(2026-09-21 NFGG):竖条时代这里自己混一个 70/30 的字色;改成横滑胶囊之后,
  // 字色由胶囊本身给(未选中 `--au-sub`、选中 `--au-onacc`),`.au-hall-tx` 跟 `currentColor` 就够。
  // 判据不变 —— **必须显式定一个字色,不许继承近黑的正文墨色**,只是允许的写法多了一种。
  assert.match(hallTx, /color:\s*(color-mix\(|currentColor)/, '分类名没有单独定字色(会继承近黑的正文墨色)');
  assert.doesNotMatch(hallTx, /color:\s*var\(--au-ink\)/, '分类名直接用了正文墨色 —— PO 2026-09-20 晚定「太黑」');
  const lab = css.match(/^\s*\.au-tlab\s*\{[^}]*\}/m)?.[0] ?? '';
  assert.doesNotMatch(lab, /color:\s*#(0|1)[0-9a-f]{5}\b/i, '游戏名字色又是近黑色(#0x… / #1x…)—— 太黑(PO 2026-09-20 晚)');
  const tile = codeOf('src/components/lobby/GameTile.tsx');
  const bar = regionFrom(tile, '<span className="au-tlab">', '</span>', '游戏卡名字条');
  assert.doesNotMatch(bar, /font-(bold|extrabold|black)/, '游戏名字重又回到了 700 以上 —— 太粗(PO 2026-09-20 晚定 600)');
  assert.match(bar, /font-semibold/, '游戏名不是 font-semibold');
});
