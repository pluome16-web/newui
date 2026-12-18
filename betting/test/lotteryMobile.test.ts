import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * 六合彩投注页**手机形态**的守卫(2026-09-23,设计稿 `NFGG-H5-六合彩.html`)。
 *
 * 这一页原来就有手机形态,只是与设计稿是**两套**:玩法在左侧竖栏、路单/近期开奖/我的投注
 * 收在三个底部抽屉、底部导航整条隐藏。改成设计稿那一版之后,最容易在后续重构里悄悄退回去的
 * 就是这几件 —— 退回去之后页面**看起来仍然正常**,只是玩家少了一半内容或者被固定栏盖住。
 */

const read = (f: string) => readFileSync(f, 'utf8');
const stripComments = (s: string) => s
  .replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1')
  .replace(/\/\*[\s\S]*?\*\//g, '');

const PLAY = 'src/app/lottery/[code]/LotteryPlay.tsx';
const CSS = 'src/app/globals.css';

test('A① 玩法在手机上是**顶部横条**,左侧竖栏不许回来(两个方向各一条)', () => {
  const src = stripComments(read(PLAY));
  // 勘误(2026-09-23,手机六合彩照 NFGG H5 设计稿 `playsHtml` 改版):横条挪进投注卡、按三族用竖线隔开,
  // 类名从 `au-chiprow …` 换成设计稿那一套;「顶部横条、左竖栏不许回来」这条不变量不变。
  assert.match(src, /className="nfgg-lottery-plays nfgg-lo-plays" ref=\{playsRowRef\}/,
    '手机玩法横条没了 —— 玩家在手机上换不了玩法,或者又退回左侧竖栏');
  assert.match(read(CSS), /\.nfgg-lo-plays\{display:flex;gap:6px;overflow-x:auto;/, '手机玩法条不是单行横滑');
  // 反方向:那条 84px 的左竖栏不许回来 —— 它把号码盘压到只剩不到三分之二宽
  assert.doesNotMatch(src, /width: 84,\s*background: 'var\(--au-chip\)'/,
    '左侧 84px 玩法竖栏又回来了 —— 号码盘会被压窄,而它是这一页的主体');
  // 桌面那一排横 tabs 不许被顺手删掉(它和手机横条是两个落点)
  // 勘误(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop):电脑端整页换成 PC 原型版面,原来那排 `au-seg` 横 tabs
  // 随之退役,桌面的玩法胶囊现在在 `LotteryDesktop.tsx`(`.pc-plays`)。「两个落点都在」这条不变量不变,只换了钉的位置。
  assert.match(read('src/app/lottery/[code]/LotteryDesktop.tsx'), /<div className="pc-plays">/, '桌面的玩法胶囊被删了');
});

test('A② 选中的玩法要滚进视野,且用 scrollLeft 不用 scrollIntoView', () => {
  const src = stripComments(read(PLAY));
  assert.match(src, /row\.scrollLeft = Math\.max\(0, active\.offsetLeft - 14\)/,
    '选中玩法不会滚进视野 —— 十二个玩法一行放不下,靠右的几个默认在屏幕外,玩家以为没选中');
  const at = src.indexOf('playsRowRef.current');
  assert.ok(at > 0, '玩法横条的 ref 没了');
  assert.doesNotMatch(src.slice(at, at + 400), /scrollIntoView/,
    '玩法横条用了 scrollIntoView —— 它会把整页一起推走(设计稿脚本里同一条)');
});

test('B① 路单 / 近期开奖 / 我的投注在手机上**平铺**,抽屉不许回来', () => {
  const src = stripComments(read(PLAY));
  assert.match(src, /<div className="mt-4 flex flex-col gap-4 lg:hidden">/, '手机端的平铺区没了');
  assert.match(src, /id="my-bets-m"/, '手机端「我的投注」没有锚点 —— 两处「查看」按钮会跳不过去');
  // 抽屉那套状态整体退役:留着就是同一块内容两个入口
  assert.doesNotMatch(src, /setSheet\(/, '底部抽屉又回来了 —— 同一块内容会有两个入口');
  assert.doesNotMatch(src, /sheet === 'mybets'/, '「我的投注」抽屉又回来了');
});

test('B② 两端共用同一个组件,不许各写一份(各写一份 = 手机能撤单、桌面不能)', () => {
  const src = stripComments(read(PLAY));
  // `bare` 是抽屉/平铺那一档,完整版给桌面 —— 两处都必须是同一个组件
  assert.equal((src.match(/<MyBets\b/g) ?? []).length, 2, '「我的投注」不是恰好两个落点(手机平铺 + 桌面表格)');
  assert.equal((src.match(/<SideBoard\b/g) ?? []).length, 2, '走势不是恰好两个落点(手机平铺 + 桌面右栏)');
});

test('B③ 「我的投注」的三个筛选仍然在服务端做(设计稿只画了状态那一组,不许照着砍)', () => {
  // 服务端分页配前端筛选比不改更糟:它筛的是「当前这一页」,而页脚写着「共 N 注」。
  const src = stripComments(read(PLAY));
  const at = src.indexOf('&issue=');
  assert.ok(at > 0, '「我的投注」不再按期次筛 —— 设计稿只画了状态,但这三个都是既有能力');
  const q = src.slice(at - 120, at + 160);
  for (const [k, why] of [['issue', '期次'], ['play', '玩法'], ['status', '状态']] as const) {
    assert.ok(q.includes(`&${k}=`) || q.includes(`?${k}=`), `${why}筛选没进请求 —— 它会退化成只筛当前这一页`);
  }
});

test('C① 注单坞让开底部导航,并按**实测高度**给页面留净空', () => {
  const src = stripComments(read(PLAY));
  const css = read(CSS);
  assert.match(src, /nfgg-lottery-dock/, '坞没挂让位的类名');
  // 勘误(2026-09-23):设计稿的坞是浮在底部导航上方 10px 的玻璃面板,所以多了 `+ 10px`;仍读底栏几何的单源。
  assert.match(css, /\.nfgg-lottery-dock\{bottom:calc\(var\(--au-tabbar-b\) \+ var\(--au-tabbar-h\) \+ 10px\)/,
    '坞没读底栏几何的单源 —— 写经验值的话,换一档气质(底栏高度变了)就会叠在一起');
  // 净空必须是量出来的:坞有「面额面板展开 / 收起」两种高度,写死一个数必然有一种状态不对
  assert.match(src, /setDockH\(el\.offsetHeight\)/, '坞的净空不是量出来的');
  assert.match(src, /style=\{\{ height: dockH \}\}/, '页面底部没有按坞高度留净空 —— 最后一块内容会被坞压住');
});

test('C② 投注成功后滚到「我的投注」,不许按屏宽用 JS 分岔', () => {
  const src = stripComments(read(PLAY));
  assert.match(src, /getElementById\('my-bets-m'\)\?\.scrollIntoView/, '投注成功后不再把刚下的注滚进视野');
  // 挂载时量一次屏宽的判定会在窗口拉宽后静默失效(本仓库栽过);这里让 CSS 决定
  assert.doesNotMatch(src, /matchMedia\('\(max-width/, '又按屏宽用 JS 分岔了 —— 窗口拉宽后会静默失效');
  // 平滑滚动属于动效,要跟着 prefers-reduced-motion 关掉
  assert.match(src, /prefers-reduced-motion: reduce/, '平滑滚动没有跟着 reduced-motion 关掉');
});

// ── D · 号码盘按设计稿(2026-09-23 第二轮,PO 定「一切按照原型」)──────────────

test('D① 手机盘面用 NFGG 单元、桌面那张网格只在桌面(两个方向各一条)', () => {
  const src = stripComments(read(PLAY));
  // 三处盘面(主盘 / 连码 / 连肖连尾)各自都要「手机 NFGG + 桌面原样」两半。
  // 合成「至少有一处换了」的话,漏掉连码那一处照样绿,而那一页的玩家看到的是两代设计拼在一起。
  assert.equal((src.match(/className="nfgg-lo-grid lg:hidden"/g) ?? []).length, 3,
    'NFGG 手机盘面不是恰好三处(主盘 / 连码 / 连肖连尾)');
  // 勘误(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop):原来钉「桌面那三张 `hidden lg:grid` 网格」。电脑端改成 PC 原型后,
  // 桌面盘面整体搬进 `LotteryDesktop`(外面包一层 `hidden lg:block`),手机那棵树外层挂 `lg:hidden` ——
  // 「手机上不许同时出现两套盘面」这条不变量改由下面两条钉:手机树里不许再有任何桌面网格 · 桌面盘面只在 `hidden lg:block` 里。
  assert.doesNotMatch(src, /["\s]lo-grid(-fluid)?\b/, '手机那棵树里又出现了桌面网格 —— 手机上会同时出现两套盘面');
  assert.match(src, /<div className="hidden lg:block">\s*<LotteryDesktop\b/, '电脑端版面没有限定成「只在桌面」');
  assert.match(src, /return \(<>\s*<div className="w-full lg:hidden nfgg-lo-page">/, '手机那棵树没有限定成「只在手机」—— 桌面会同时出现两套版面');
});

test('D② 盘面原料来自同一份 tabSections,手机不许自己再生成一遍选项', () => {
  const src = stripComments(read(PLAY));
  // 各生成一份的形态是「手机上少一个玩法选项 / 赔率对不上」,而两处代码单看都对。
  assert.match(src, /function NfggCell\(\{ item, on, onToggle \}/, '手机盘面的单元组件没了');
  assert.match(src, /<NfggCell key=\{pk\(it\)\} item=\{it\}/, '手机盘面没有读 sections 里的 item');
  const at = src.indexOf('function NfggCell');
  const body = src.slice(at, src.indexOf('\n}', at));
  assert.doesNotMatch(body, /NUMBER_OPTIONS|ZODIAC_RING|cfg\.plays/,
    '手机盘面自己又生成了一遍选项 —— 原料必须只来自 tabSections');
});

test('D③ 每个玩法的列数照设计稿逐条钉(少一条就会有一页列数不对)', () => {
  const src = stripComments(read(PLAY));
  // 设计稿:号码类 6 · 两面 4 · 特肖 4 · 五行 5 · 头尾 5 · 色波 3 · 半波 4 · 连肖连尾 4
  for (const [anchor, cols, why] of [
    ["play: tab, key: k, label: <Ball", 6, '特码 / 正码'],
    ["play: 'liangmian'", 4, '两面'],
    ["play: 'texiao'", 4, '特肖'],
    ["play: 'wuxing'", 5, '五行'],
    ["play: 'zhengmate'", 6, '正码特'],
  ] as const) {
    const at = src.indexOf(anchor);
    assert.ok(at > 0, `找不到${why}那一档 —— 守卫失去目标`);
    const around = src.slice(Math.max(0, at - 260), at);
    assert.match(around, new RegExp(`cols: ${cols}\\b`), `${why}的手机列数不是 ${cols}(设计稿定的)`);
  }
});

test('D④ 生肖·五行取的是期次快照,页面不另算一份', () => {
  // 生肖 / 五行一律取期次快照(结算判定读的就是它)—— 玩家看到的号码必须与结算判定同一份。
  const src = stripComments(read(PLAY));
  assert.match(src, /Object\.entries\(cfg\.zodiacNumbers \?\? \{\}\)/, '生肖不是从期次快照反推的');
  assert.match(src, /Object\.entries\(cfg\.wuxing \?\? \{\}\)/, '五行不是从期次快照反推的');
  const at = src.indexOf('const hintOf');
  assert.ok(at > 0, '球下那行小字的取值没了');
  assert.doesNotMatch(src.slice(at, at + 200), /zodiacOfClient/,
    '球下那行小字改成按年份现算了 —— 跨年后旧期的生肖会整体错位,必须用快照');
});

test('D⑤ 选中态只在球 / 卡自己身上做文章,格子不加底色边框', () => {
  const css = read(CSS);
  const at = css.indexOf('.nfgg-lo-nball[data-on="true"]');
  assert.ok(at > 0, '球的选中态样式没了');
  // 设计稿原注:格子加底色 + 描边 + 球放大三层叠一起,49 个球会看上去没对齐
  assert.doesNotMatch(css.slice(at, at + 260), /transform:\s*scale\(1\.[1-9]/,
    '选中时把球放大了 —— 设计稿明确砍掉了这一层(球会顶出格子、整片看上去没对齐)');
  assert.match(css, /\.nfgg-lo-nball\[data-on="true"\]>\.bh>\.tick\{display:grid\}/, '选中时右上角那个勾不出现');
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{\.nfgg-lo-nball,\.nfgg-lo-bopt\{transition:none\}\}/,
    '按下去的那点缩放没有跟着 reduced-motion 关掉');
});

// ── 2026-09-23 手机六合彩照 NFGG H5 设计稿(`~/Downloads/归档(3)/NFGG-H5-六合彩.html`)改版 ──────────────
test('E① 客服钮与「演示」按钮跟着注单坞往上让(设计稿 `--dockh`),离开这一页要清掉', () => {
  const src = stripComments(read(PLAY));
  const css = read(CSS);
  // 两颗各钉一条(纪律 ②⁷)
  assert.match(css, /\.nfgg-supfab \{[\s\S]*?bottom: calc\(var\(--au-tabbar-b\) \+ var\(--au-tabbar-h, 64px\) \+ 10px \+ var\(--nfgg-dockh, 0px\)\);/, '客服钮没跟着坞让开 —— 会压住确认投注键');
  assert.match(css, /\.nfgg-demo-btn \{[\s\S]*?bottom: calc\(var\(--au-tabbar-b\) \+ var\(--au-tabbar-h, 64px\) \+ 10px \+ var\(--nfgg-dockh, 0px\)\);/, '「演示」按钮没跟着坞让开');
  assert.match(src, /root\.style\.setProperty\('--nfgg-dockh', `\$\{dockH \+ 10\}px`\)/, '坞的高度没写给那两颗');
  assert.match(src, /return \(\) => \{ root\.style\.removeProperty\('--nfgg-dockh'\); \};/, '离开六合彩页没清掉 —— 别的页上那两颗会悬在半空');
});

test('E② 号码球按波色上立体色,球色取固定号码集(不是装饰)', () => {
  const src = stripComments(read(PLAY));
  const css = read(CSS);
  assert.match(src, /<i className=\{`nfgg-lo-ball\$\{sm \? ' sm' : ''\}`\} data-c=\{colorOf\(n\)\}>/, '手机号码球没按波色取 data-c');
  for (const c of ['RED', 'BLUE', 'GREEN']) {
    assert.match(css, new RegExp(`\\.nfgg-lo-ball\\[data-c="${c}"\\]\\{background:linear-gradient`), `${c} 波的球没有上色`);
  }
  // 选中环挂在球本身上(不是格子)
  assert.match(css, /\.nfgg-lo-nball\[data-on="true"\]>\.bh>\.nfgg-lo-ball\{box-shadow:/, '选中环没挂在球上');
});

test('E③ 注单坞收起成药丸时,手上有注要把合计金额挂出来', () => {
  const src = stripComments(read(PLAY));
  assert.match(src, /className="dpill" onClick=\{\(\) => setDockFold\(false\)\}/, '收起态没有「投注」药丸');
  assert.match(src, /投注\{betUnits > 0 && totalCents > 0 && <span className="amtk">\{cents\(totalCents\)\}<\/span>\}/, '收起时把合计金额藏起来了');
});

