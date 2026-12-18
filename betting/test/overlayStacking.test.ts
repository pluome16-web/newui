import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

// 浮层层级的守卫(2026-07-26 用户实拍:头像下拉被顶栏自己的第二、三行盖住)。
//
// ## 为什么这类缺陷特别容易复发
//
// **毛玻璃(`backdrop-filter`)会让元素自成层叠上下文。** 顶栏各行都是毛玻璃,
// 于是每一行都是一个独立的"小世界":挂在行一内部的下拉,它那个 `z-50` 只在行一内部有效;
// 对外,整个行一只是吸顶容器里的一个块。各行原本都没写 z-index,同层里 DOM 靠后的赢,
// 所以后面的行稳稳压在下拉上面。(2026-08-16 品类条并进行一后,吸顶容器里只剩顶栏 +
// 跑马灯两行;2026-09-13 跑马灯按 PO 要求删除,吸顶容器里只剩顶栏一行。`z-40` 眼下没有兄弟要压,
// 仍然钉着 —— 吸顶容器再加回任何一行,不写它就原样复发。)
//
// 原来还有一条「跑马灯那一行不许写层级」,随 `WinsTicker.tsx` 删除按守卫退休条款 ① 一并删掉
// (它断言的那个文件已不存在)。
//
// **判据:浮层能不能盖住别人,看的是它祖先里最近那个层叠上下文的层级,不是它自己的 z。**
//
// 行一的 `z-40` 因此是**承重的**,但它长得像随手加的装饰,极易被后人"清理"掉 ——
// 删掉之后页面不报错、单测不红,只有人打开菜单才看得见。所以钉在这里。

function codeOf(path: string): string {
  return readFileSync(path, 'utf8')
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
}

const TOPBAR = 'src/components/aurora/TopBar.tsx';
const CATBAR = 'src/components/aurora/CategoryBarClient.tsx';
const MENU = 'src/components/aurora/UserMenu.tsx';

test('顶栏行一必须有显式层级 —— 它内部挂着头像下拉', () => {
  const header = codeOf(TOPBAR).match(/<header className="([^"]+)"/);
  assert.ok(header, '找不到顶栏行一的 header —— 正则没匹配上,守卫会空转');
  assert.match(header[1], /\bz-\d+\b/,
    '顶栏行一没有显式 z-index:吸顶容器里一旦有后面的行,头像下拉就会被盖住(毛玻璃各自成层叠上下文)');

  const z = Number(header[1].match(/\bz-(\d+)\b/)![1]);
  assert.ok(z >= 40, `顶栏行一 z-${z} 太低,至少要高过同容器的其他行`);
});

test('吸顶容器里不许再渲染跑马灯(2026-09-13 PO 定删除)', () => {
  // 钉落点不钉文件名:删的是「顶栏下面那一行」,换个组件名加回来同样违背这次决定。
  assert.ok(!existsSync('src/components/aurora/WinsTicker.tsx'), 'WinsTicker.tsx 又回来了');
  const layout = codeOf('src/app/layout.tsx');
  const chrome = layout.match(/<StickyChrome>([\s\S]*?)<\/StickyChrome>/);
  assert.ok(chrome, '找不到 layout 里的 <StickyChrome> —— 正则没匹配上,守卫会空转');
  const rows = [...chrome[1].matchAll(/<([A-Z]\w*)/g)].map((m) => m[1]);
  assert.deepEqual(rows, ['TopBar'], `吸顶容器里除了顶栏还渲染了:${rows.join(' · ')}`);
});

test('品类段不许写层级 —— 它现在和头像下拉是同一行的兄弟', () => {
  // 2026-08-16 品类条并进顶栏那一行之后,这条守的东西**换了个理由,没换结论**:
  // 以前它是行一之后的**兄弟行**,写了 z 会整行盖住下拉;
  // 现在它和 `UserMenu` 一样长在行一里面,下拉靠自己的 `z-50` 在行内排到最上,
  // 品类段一旦写层级,就有机会把已经展开的下拉压回去。两种形态下都不该写。
  //
  // 判据落在**整个文件的 className**上,不切根元素:并进来之后这个组件返回的是
  // 两个平级元素(可滚的 `<nav>` + 钉住的「优惠」),按「根元素」切只会守住其中一个
  // —— 那正是「一条断言盖多个落点」的形态(纪律 ②⁷)。
  const cls = [...codeOf(CATBAR).matchAll(/className="([^"]*)"/g)].map((m) => m[1]);
  assert.ok(cls.length >= 3, `只解析出 ${cls.length} 个 className —— 正则没匹配上,守卫会空转`);
  const withZ = cls.filter((c) => /\bz-\d+\b/.test(c));
  assert.deepEqual(withZ, [],
    `品类段写了 z-index(${withZ.join(' · ')}):它与头像下拉同在顶栏那一行,有层级就可能压住下拉`);
});

test('下拉底料必须不透明 —— 浮层盖住的是正文', () => {
  // 面板浮在极光背景上,透一点是质感;浮层压着正文,透一点就是「底下的字和按钮
  // 从菜单里透出来」,跟菜单自己的字打架(2026-07-26 用户反馈;93%/95% 实测仍能看见底图文字)。
  const css = readFileSync('src/app/globals.css', 'utf8');
  const pop = css.match(/\.glass-pop\s*\{[^}]*\}/);
  assert.ok(pop, '.glass-pop 基元不见了');
  assert.match(pop[0], /background:\s*var\(--au-glass-pop\)/, '.glass-pop 没有用弹出层底色令牌');

  // 令牌本身必须是实色(十六进制),不是带 alpha 的 rgba/hsla
  const tokens = [...css.matchAll(/--au-glass-pop\s*:\s*([^;]+);/g)].map((m) => m[1].trim());
  assert.ok(tokens.length >= 2, `--au-glass-pop 只定义了 ${tokens.length} 处,昼夜应各一份`);
  for (const v of tokens) {
    assert.match(v, /^#[0-9a-fA-F]{3,8}$/, `弹出层底色 ${v} 带了透明度 —— 底下的正文会透上来`);
  }

  // 实色之后 backdrop-filter 什么也模糊不到,留着只是白烧一块背景快照(见设计系统 §4.4)
  assert.ok(!/backdrop-filter/.test(pop[0]),
    '.glass-pop 是实色底,再加 backdrop-filter 模糊不到任何东西,只是多一块背景快照');

  // 下拉必须用这个基元,别退回 `.glass`
  assert.match(codeOf(MENU), /className="glass-pop\b/, '头像下拉没用 .glass-pop —— 会退回半透明');
});

test('头像下拉的项与顺序是产品拍板的,不许按功能重排', () => {
  // 2026-07-26 用户逐条给的顺序。它**横跨了原来的「优惠 / 账户」两个分组**
  // (交易记录排第二、安全与消息压最后),所以分组标题也一并去掉了 ——
  // 后来的人很容易觉得"这清单没归类、我整理一下",那就把产品决策改掉了。
  const menu = codeOf(MENU);
  // 2026-09-11 PO 批准的优惠中心 PRD(§3.4)删掉了其中三项 —— VIP 俱乐部 / 返水中心 / 奖金中心
  // 搬进了优惠中心,而顶栏「优惠」就在这个下拉旁边,再列一遍是同一入口一屏两处。
  // 原清单是 2026-07-26 的产品决定,这次是新的产品决定覆盖它;**剩下五项的顺序一个没动**。
  // 2026-10-05 PO 指着下拉截图要求「修改密码放在这里点进去」(客户问会员在哪改密码):
  // 加一项紧跟「安全中心」,落点带 ?open=password 直接弹出修改登录密码。其余五项顺序不动。
  const EXPECTED = [
    ['/account', '账户总览'],
    ['/wallet', '交易记录'],
    ['/referral', '推广返佣'],
    ['/account/security', '安全中心'],
    ['/account/security?open=password', '修改密码'],
    ['/notifications', '站内消息'],
  ];
  const actual = [...menu.matchAll(/\{\s*href:\s*'([^']+)',\s*label:\s*'([^']+)'/g)]
    .map((m) => [m[1], m[2]]);
  assert.ok(actual.length >= 6, `只解析出 ${actual.length} 项,正则多半没匹配上 —— 守卫会空转`);
  assert.deepEqual(actual, EXPECTED, '头像下拉的项或顺序被改了(2026-07-26 用户拍板的清单)');

  // 分组标题不许回来 —— 新顺序跨组,加回标题就得重排
  assert.ok(!/au-menu-label/.test(menu), '下拉又分组了:新顺序横跨原来的两组,分组标题会把它切碎');
});

test('下拉自身仍要有高层级(在行一内部排到最上)', () => {
  const menu = codeOf(MENU);
  assert.match(menu, /absolute[^"]*\bz-\d{2}\b/,
    '头像下拉丢了自身层级 —— 它要盖过行一里的搜索框等同级元素');
});
