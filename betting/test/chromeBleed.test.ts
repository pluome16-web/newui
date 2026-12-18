import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MOODS, DEFAULT_MOOD } from '../src/lib/skinSpec';

// 顶栏与底部 Tab 的「通栏矩形 / 浮起胶囊」两种形态(PO 2026-09-20 定)。
//
// 需求一句话:**玻璃档维持原样;简约 / 柔和 / 硬朗三档,顶栏通栏贴顶、底部 Tab 通栏贴底,都变矩形。**
//
// 这份守卫守的全是「错了不报错、只有打开浏览器才看得见」的事:
//   ① 三档**逐档**都要通栏 —— CSS 里它们合并在一条 `:is()` 里,漏掉一档照样是合法 CSS;
//   ② 玻璃档零变化靠结构(缺省值不动),不靠肉眼;
//   ③ 顶栏搬出限宽内容列之后,「栏里的内容与正文左右对齐」靠两边读**同一组**变量 ——
//      各写一份 1400 / 20 的话,大屏上会差几像素而两边代码单看都对;
//   ④ 顶栏高度是三个**兄弟**在用的数(正文列最小高度、游戏厅左竖条、优惠中心左竖栏),
//      写死在各自那里的话,切一次气质它们就各自错位 14px。
//
// 实机证据(2026-09-20,无头 Chrome + CDP 量的盒模型,不是肉眼):
//   · 玻璃档 16 组对拍(4 页 × 明暗 × 桌面手机)逐像素零差异,只有游戏厅桌面两组有 ≤1/255 的
//     栅格化噪声 —— 把 DOM 结构还原成改动前,同一组比对归零,证明样式无误;
//   · 通栏档 `.au-head` = (0,0,1440,52)、栏内 `.au-head-in` = (20,0,1400,52)、
//     `.au-topbar` = (40,0,1360,52),与正文 `main` 的 (40,·,1360,·) 逐值相同。

const read = (p: string) => readFileSync(p, 'utf8');
const CSS = read('src/app/globals.css').replace(/\/\*[\s\S]*?\*\//g, '');
const LAYOUT = read('src/app/layout.tsx');
const CHROME = read('src/components/aurora/StickyChrome.tsx');
const TABBAR = read('src/components/aurora/MobileTabBarClient.tsx');
const PROMONAV = read('src/components/aurora/PromoNav.tsx');

interface Rule { sel: string; body: string; media: string }
/** 保留 `@media` 上下文的解析(globals.css 里 `:root` 不止一条,剥掉外壳会把它们混成一堆)。 */
function parse(css: string, media = ''): Rule[] {
  const out: Rule[] = [];
  let i = 0;
  while (i < css.length) {
    const brace = css.indexOf('{', i);
    if (brace < 0) break;
    const sel = css.slice(i, brace).trim().replace(/\s+/g, ' ');
    let depth = 1; let j = brace + 1;
    while (j < css.length && depth > 0) {
      if (css[j] === '{') depth++;
      else if (css[j] === '}') depth--;
      j++;
    }
    const body = css.slice(brace + 1, j - 1);
    if (sel.startsWith('@')) out.push(...parse(body, sel.startsWith('@media') ? sel : media));
    else out.push({ sel, body, media });
    i = j;
  }
  return out;
}
const RULES = parse(CSS);
function decls(body: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const d of body.split(';')) {
    const i = d.indexOf(':');
    if (i < 0) continue;
    const k = d.slice(0, i).trim();
    if (/[{}]/.test(k)) continue;
    out.set(k, d.slice(i + 1).trim().replace(/\s+/g, ' '));
  }
  return out;
}
/** 某个自定义属性在「无媒体查询的 :root」上的缺省值。 */
function rootDefault(name: string): string | undefined {
  const hits = RULES.filter((r) => r.sel === ':root' && !r.media)
    .map((r) => decls(r.body).get(name)).filter((v): v is string => v !== undefined);
  assert.ok(hits.length <= 1, `${name} 在 :root 上定义了 ${hits.length} 次,取值会互相覆盖`);
  return hits[0];
}
/** 通栏那几条规则:选择器里带 data-mood 且动了外壳几何变量的。 */
const BLEED = RULES.filter((r) => /data-mood/.test(r.sel)
  && [...decls(r.body).keys()].some((k) => k.startsWith('--au-head') || k.startsWith('--au-tabbar')));
const BLEED_VARS = RULES.filter((r) => BLEED.includes(r) && r.sel.startsWith(':root'));

test('前置断言:解析器真的解析到了东西(否则下面全是空转)', () => {
  assert.ok(RULES.length > 200, `只解析出 ${RULES.length} 条规则,globals.css 多半没读到`);
  assert.ok(RULES.some((r) => r.sel === '.au-head'), '找不到 .au-head 基元');
  assert.ok(RULES.some((r) => r.sel === '.au-head-in'), '找不到 .au-head-in 基元');
  assert.ok(RULES.some((r) => r.sel === '.au-tabbar'), '找不到 .au-tabbar 基元');
  assert.ok(BLEED.length > 0, '一条通栏规则都没解析到');
});

// ── ① 三档逐档 ───────────────────────────────────────────────────────────────
// CSS 里三档合并在一条 `:is(...)` 中。合并本身是对的(行为完全相同),但守卫**不能**跟着合并:
// 从 `:is()` 里删掉一档,剩下的仍是合法 CSS、仍然全绿,而那一档的顶栏当场退回胶囊(纪律 ②⁷)。

for (const m of MOODS.filter((x) => x.id !== DEFAULT_MOOD)) {
  test(`① 气质「${m.label}」(${m.id}):顶栏贴顶通栏 + 底部 Tab 贴底通栏`, () => {
    const hit = BLEED_VARS.filter((r) => r.sel.includes(`[data-mood="${m.id}"]`) && !r.media);
    assert.equal(hit.length, 1, `${m.id} 档应恰好被一条通栏规则覆盖,实际 ${hit.length} 条`);
    const d = decls(hit[0].body);
    assert.equal(d.get('--au-head-pt'), '0px', `${m.id} 档顶栏没有贴到浏览器顶部`);
    assert.equal(d.get('--au-tabbar-x'), '0px', `${m.id} 档底部 Tab 左右没有铺满(PO 2026-09-20 定「左右也满宽」)`);
    assert.equal(d.get('--au-tabbar-b'), '0px', `${m.id} 档底部 Tab 没有贴到浏览器底部`);
    assert.equal(d.get('--au-tabbar-r'), '0px', `${m.id} 档底部 Tab 还是圆角,没变成矩形`);
    assert.ok(/env\(safe-area-inset-bottom\)/.test(d.get('--au-tabbar-pb') ?? ''),
      `${m.id} 档底部 Tab 贴底了却没留安全区 —— iPhone 的 home 横条会压住最后一排图标(NFGG 规范 §H5)`);
    assert.ok((d.get('--au-head-bg') ?? '').includes('var(--au-'),
      `${m.id} 档通栏底色没读令牌 —— 它得跟着明暗与配色走`);
  });
}

test('① 玻璃档不许被卷进通栏规则(它是缺省,要维持原样)', () => {
  for (const r of BLEED) {
    assert.ok(!r.sel.includes(`[data-mood="${DEFAULT_MOOD}"]`),
      `通栏规则的选择器里出现了玻璃档:${r.sel}`);
  }
  // 反过来也钉:不许图省事写成 `:root[data-mood]`(玻璃档恰好「不写属性」,那样写今天等价,
  // 但将来加第五档气质会被**静默**卷进来 —— 而通栏与否是产品决定)。
  for (const r of BLEED) {
    assert.ok(/\[data-mood="/.test(r.sel),
      `通栏规则 ${r.sel} 拿「有没有 data-mood 属性」当判据了,请逐档列出`);
  }
});

// ── ② 玻璃档零变化(结构保证,不靠肉眼) ────────────────────────────────────────

test('② 缺省(玻璃档)的外壳几何仍是改动前的那几个数', () => {
  assert.equal(rootDefault('--au-head-pt'), '.75rem', '玻璃档顶栏离顶不再是 12px');
  assert.equal(rootDefault('--au-head-bg'), 'transparent', '玻璃档顶栏那一层不该有底色(它只是个吸顶壳)');
  assert.equal(rootDefault('--au-head-shadow'), 'none', '玻璃档顶栏那一层不该有分隔线');
  assert.equal(rootDefault('--au-head-pe'), 'none',
    '玻璃档顶栏上方那 12px 透明带会拦住鼠标 —— 页面顶部会有一条看不见却点不到的横条');
  assert.equal(rootDefault('--au-tabbar-x'), '.75rem', '玻璃档底部 Tab 离左右不再是 12px');
  assert.equal(rootDefault('--au-tabbar-b'), '.75rem', '玻璃档底部 Tab 离底不再是 12px');
  assert.equal(rootDefault('--au-tabbar-pb'), '.5rem', '玻璃档底部 Tab 的内边距被改了(会改变栏高)');
});

test('② 几何全部读令牌,基元里不许写死值', () => {
  const chrome = decls(RULES.find((r) => r.sel === '.au-head')!.body);
  assert.equal(chrome.get('padding-top'), 'var(--au-head-pt)', '.au-head 的上留白写死了');
  assert.equal(chrome.get('background'), 'var(--au-head-bg)', '.au-head 的底色写死了');
  assert.equal(chrome.get('pointer-events'), 'var(--au-head-pe)', '.au-head 的鼠标穿透写死了');
  assert.equal(chrome.get('position'), 'sticky', '.au-head 不再吸顶');
  assert.match(chrome.get('z-index') ?? '', /^\d+$/, '.au-head 没有层级 —— 正文会盖住顶栏(实测过)');
  const tab = decls(RULES.find((r) => r.sel === '.au-tabbar')!.body);
  assert.equal(tab.get('inset-inline'), 'var(--au-tabbar-x)', '底部 Tab 的左右位置写死了');
  assert.equal(tab.get('bottom'), 'var(--au-tabbar-b)', '底部 Tab 的底部位置写死了');
  assert.equal(tab.get('padding-bottom'), 'var(--au-tabbar-pb)', '底部 Tab 的底部内边距写死了(安全区就在这里加)');
});

test('② 组件里不许再写死这几处几何 —— 写死的那份会赢过令牌,气质切了也不动', () => {
  assert.match(CHROME, /className="au-head /, '吸顶容器没挂 .au-head 基元');
  assert.ok(!/\bsticky top-3\b/.test(CHROME), 'StickyChrome 里还留着写死的 `sticky top-3`');
  assert.match(TABBAR, /className="au-tabbar /, '底部 Tab 没挂 .au-tabbar 基元');
  for (const c of ['inset-x-3', 'bottom-3', 'rounded-\\[var\\(--au-r-bar\\)\\]', 'pb-2']) {
    assert.ok(!new RegExp(`\\b${c}`).test(TABBAR.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')),
      `底部 Tab 的 className 里还留着写死的 ${c.replace(/\\\\/g, '')}`);
  }
});

test('② 通栏不许靠 100vw 撑出去(那会把滚动条那 15px 算进宽度)', () => {
  for (const sel of ['.au-head', '.au-head-in']) {
    const body = RULES.find((r) => r.sel === sel)!.body;
    assert.ok(!/100vw/.test(body),
      `${sel} 用了 100vw —— 它含垂直滚动条宽度,栏里的内容会比正文右偏约 7.5px(frontend-aurora「通栏不要写 100vw」)`);
  }
});

// ── ③ 顶栏搬出内容列之后的两条单源 ───────────────────────────────────────────

test('③ 顶栏住在限宽内容列**外面**(否则通栏只能靠 100vw)', () => {
  const chromeAt = LAYOUT.indexOf('<StickyChrome>');
  const colAt = LAYOUT.indexOf('max-w-[var(--au-col-max)]');
  assert.ok(chromeAt > 0 && colAt > 0, '找不到吸顶顶栏或内容列 —— 守卫会空转');
  assert.ok(chromeAt < colAt, '顶栏又被放回限宽内容列里了 —— 它在里面撑不出通栏');
});

test('③ 内容列的宽度与左右内边距只有一份(栏里栏外读同一对变量)', () => {
  // 2026-09-20 PO 定页面主体内容宽度 1200(原 1400):写成「1200 + 两侧留白」,内容宽恒为 1200(列是 border-box,留白算在列宽里)
  assert.equal(rootDefault('--au-col-max'), 'calc(1200px + 2 * var(--au-col-pad))', '内容列宽度的单一来源不见了,或不再是「内容宽 1200 + 两侧留白」');
  assert.match(LAYOUT, /max-w-\[var\(--au-col-max\)\]/, '正文那一列没读内容列宽度令牌');
  assert.match(LAYOUT, /px-\[var\(--au-col-pad\)\]/, '正文那一列没读内容列内边距令牌');
  const inner = decls(RULES.find((r) => r.sel === '.au-head-in')!.body);
  assert.equal(inner.get('max-width'), 'var(--au-col-max)', '顶栏内层没读内容列宽度令牌 —— 大屏上会与正文错开');
  assert.equal(inner.get('padding-inline'), 'var(--au-col-pad)', '顶栏内层没读内容列内边距令牌 —— 品牌会与下方卡片错开');
  // 手抄一份数字是这类错位的唯一来源,所以数字本身只许出现一次
  const colDecls = CSS.match(/--au-col-max:[^;]+;/g) ?? [];
  assert.equal(colDecls.length, 1, `globals.css 里写了 ${colDecls.length} 处 --au-col-max 声明 —— 内容列宽度必须单源`);
  assert.ok(!/1400px/.test(CSS), 'globals.css 里又出现了 1400px —— 内容列宽度已改为 1200(PO 2026-09-20)');
});

test('③ 通栏档:顶栏自己交出底色与左右内边距,内容才会与正文对齐', () => {
  const r = RULES.filter((x) => /data-mood/.test(x.sel) && x.sel.includes('.au-topbar'));
  assert.equal(r.length, 1, `通栏档的顶栏样式应恰好一条,实际 ${r.length} 条`);
  const d = decls(r[0].body);
  assert.equal(d.get('border-radius'), '0', '通栏档顶栏还是圆角');
  assert.equal(d.get('border'), '0', '通栏档顶栏还留着四边描边(通栏与描边互斥)');
  assert.equal(d.get('background'), 'transparent', '通栏档顶栏还自带底色 —— 会比两侧深一号');
  assert.equal(d.get('padding-inline'), '0', '通栏档顶栏还留着左右内边距 —— 品牌会比正文往里缩一截');
  // 模糊不许一起去掉:它撑着层叠上下文(frontend-aurora「浮层层级」)
  assert.ok(!/backdrop-filter/.test(r[0].body),
    '通栏档顶栏动了 backdrop-filter —— 去掉它会改变浮层能不能盖住别人');
  for (const m of MOODS.filter((x) => x.id !== DEFAULT_MOOD)) {
    assert.ok(r[0].sel.includes(`[data-mood="${m.id}"]`), `通栏档顶栏样式漏了「${m.label}」档`);
  }
});

// ── ④ 顶栏高度:三个兄弟共用一个数 ───────────────────────────────────────────

test('④ 顶栏高度是实测值,且玻璃档比通栏档高 14px(12 上留白 + 两条描边)', () => {
  assert.equal(rootDefault('--au-head-h'), '66px', '玻璃档顶栏块高度被改了 —— 改之前请用浏览器重量一次');
  const bleed = BLEED_VARS.find((r) => !r.media)!;
  assert.equal(decls(bleed.body).get('--au-head-h'), '52px', '通栏档顶栏块高度被改了 —— 改之前请用浏览器重量一次');
});

test('④ 正文列的最小高度扣的是顶栏那一块(否则短页面凭空多出一段空白)', () => {
  assert.match(LAYOUT, /minHeight: 'calc\(100vh - var\(--au-head-h\)\)'/,
    '正文列的最小高度没扣顶栏 —— 顶栏搬出去之后,总高会变成「顶栏 + 一屏」');
});

test('④ 游戏厅厅条不再吸顶 —— 它现在是顶部横滑条,吸顶偏移那条随之退休', () => {
  // 勘误(2026-09-21 NFGG):`.au-halls` 从「左侧 66px 竖条 + sticky」改成「顶部横滑胶囊条」,
  // 跟着页面滚走,不再吸顶 —— 原来那条「吸顶偏移必须读 `--au-head-h`」断的东西已经不存在了(守卫退休条款 ①)。
  // **反向钉住**:它不许再变回 sticky 而把偏移写死一个数(那正是当初错位 14px 的形态)。
  const halls = RULES.find((r) => r.sel === '.au-halls');
  assert.ok(halls, '找不到 .au-halls');
  const d = decls(halls!.body);
  const pos = d.get('position') ?? '';
  if (pos.includes('sticky') || pos.includes('fixed')) {
    assert.match(d.get('top') ?? '', /var\(--au-head-h\)/, '厅条又吸顶了,而偏移写死了 —— 切到通栏气质会错位 14px');
  }
  // `--au-head-h` 仍然有真实消费方,这里**逐个各钉一条** —— 合成「至少有一处读它」的话,
  // 删掉其中一处照样绿,而那一处会在切气质(顶栏 66↔52)时错位,且只有实机看得见。
  assert.match(readFileSync('src/app/layout.tsx', 'utf8'), /calc\(100vh - var\(--au-head-h\)\)/,
    '正文列的最小高度不再扣顶栏高度 —— 短页面底下会多出一段可滚动的空白');
  assert.match(readFileSync('src/components/aurora/PromoNav.tsx', 'utf8'), /var\(--au-head-h\)/,
    '优惠中心左竖栏的吸顶偏移不再读 --au-head-h —— 切气质会错位');
});


test('④ 优惠中心左竖栏的吸顶偏移跟着顶栏走,不写死', () => {
  const m = /lg:top-\[([^\]]+)\]/.exec(PROMONAV);
  assert.ok(m, '找不到优惠中心左竖栏的吸顶偏移 —— 守卫会空转');
  assert.match(m![1], /var\(--au-head-h\)/, `优惠中心左竖栏的吸顶偏移写死了(${m![1]}) —— 切到通栏气质会错位 14px`);
});

// ── ⑤ 顶栏不占位的两种情形 ───────────────────────────────────────────────────
// 两条分开钉:合成一条的话,删掉其中一种照样绿,而那一种的页脚会凭空上移 66px。

test('⑤ 下注沉浸页:顶栏整个不渲染,高度要归零', () => {
  assert.match(CHROME, /isBettingPath\(pathname\)[\s\S]{0,120}au-head-off/,
    '下注页那个分支没挂 au-head-off 标记');
  const r = RULES.filter((x) => x.sel.includes(':has(> .au-head-off)'));
  assert.equal(r.length, 1, `「下注页顶栏高度归零」应恰好一条规则,实际 ${r.length} 条`);
  assert.equal(r[0].media, '', '这条不该被塞进媒体查询 —— 下注页在所有屏宽下都没有顶栏');
  assert.equal(decls(r[0].body).get('--au-head-h'), '0px', '下注页的顶栏高度没归零');
});

test('⑤ 手机端不再有「整页隐藏顶栏」那一档 —— 标记类、判定与归零规则都不许回来', () => {
  // 勘误(2026-09-21 NFGG,PO 2026-09-22 确认):个人中心 / 优惠中心 / 六合彩在手机上曾经整页不渲染顶栏,
  // 设计稿每一页都画着品牌顶栏,那一档整条退役(守卫退休条款 ①:它断的那个标记类已不存在)。
  // **反向钉住**:标记类与它那条归零规则都不许悄悄回来 —— 回来的表现是某几页手机上顶栏又没了,
  // 而那几页的守卫此刻正好都不看顶栏。
  assert.ok(!/au-head-mobile-off/.test(CHROME), 'StickyChrome 又挂上了「手机隐藏顶栏」的标记类');
  assert.ok(!/au-head-mobile-off/.test(readFileSync('src/app/globals.css', 'utf8')), '样式里又出现了 .au-head-mobile-off');
  assert.ok(!/isMemberPath|isPromoPath/.test(CHROME), '吸顶容器又按「是不是个人中心 / 优惠中心」分岔了 —— 那一档已退役');
  // 桌面那一档**还在**(下注沉浸页),别一起删:两条各钉一条。
  const r = RULES.filter((x) => x.sel.includes(':has(> .au-head-off)'));
  assert.equal(r.length, 1, `「顶栏不占位时高度归零」应恰好一条规则,实际 ${r.length} 条`);
  assert.equal(decls(r[0].body).get('--au-head-h'), '0px', '顶栏不占位时高度没归零');
});

