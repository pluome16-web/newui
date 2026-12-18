import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { repoFiles } from './scanFiles';

// 营销小游戏的**前端例外**守卫(ADR-53,`.claude/rules/frontend-aurora.md`「营销小游戏」节)。
// 例外放行了手写 CSS、写死颜色、framer-motion、three.js,但范围写死在两个目录里。
// 这份守卫钉的是「例外不许漏出去」:
//   · 手写 CSS 的每条选择器都在根类之下 —— 否则一条 `.btn{}` 就改了全站的按钮;
//   · 关键帧名带前缀 —— 关键帧是全局的,撞名静默覆盖别人的动画;
//   · 字号 ≥ 12px —— 例外放行的是设计,不是字号下限;
//   · 两个新依赖只在例外目录 import;zustand / lucide-react 哪里都不许有。

const DIRS: Array<{ dir: string; root: string; prefix: string }> = [
  { dir: 'src/components/minigames/luckywheel/', root: '.lw-root', prefix: 'lw-' },
  { dir: 'src/components/minigames/chohan/', root: '.ch-root', prefix: 'ch-' },
];
const EXCEPTION_DIRS = ['src/components/minigames/', 'src/app/minigames/[code]/'];

function read(p: string): string {
  return readFileSync(p, 'utf8');
}

interface CssFacts { selectors: string[]; keyframes: string[]; fontSizesPx: number[] }

/** 极简 CSS 结构扫描:认规则块、@media/@supports/@container 嵌套、@keyframes;不求完备,只求这份守卫要的三样。 */
export function cssFacts(src: string): CssFacts {
  const css = src.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: CssFacts = { selectors: [], keyframes: [], fontSizesPx: [] };
  for (const m of css.matchAll(/font(?:-size)?\s*:[^;{}]*?(\d+(?:\.\d+)?)px/g)) out.fontSizesPx.push(Number(m[1]));
  const walk = (s: string) => {
    let i = 0;
    while (i < s.length) {
      const open = s.indexOf('{', i);
      if (open < 0) return;
      const prelude = s.slice(i, open).trim();
      let depth = 1;
      let j = open + 1;
      for (; j < s.length && depth > 0; j++) {
        if (s[j] === '{') depth++;
        else if (s[j] === '}') depth--;
      }
      const body = s.slice(open + 1, j - 1);
      if (/^@(media|supports|container|layer)\b/.test(prelude)) walk(body);
      else if (/^@(-webkit-)?keyframes\b/.test(prelude)) out.keyframes.push(prelude.replace(/^@(-webkit-)?keyframes\s+/, '').trim());
      else if (prelude.startsWith('@')) { /* @font-face 等:不是选择器 */ }
      else out.selectors.push(...prelude.split(',').map((x) => x.trim()).filter(Boolean));
      i = j;
    }
  };
  walk(css);
  return out;
}

test('判定层:cssFacts 认得出越界选择器、没前缀的关键帧、小字号(防空转)', () => {
  const f = cssFacts('.lw-root .a{font-size:11px} @media (max-width:400px){ .b{color:red} } @keyframes spin{from{}to{}} /* .c{} */');
  assert.deepEqual(f.selectors, ['.lw-root .a', '.b']);
  assert.deepEqual(f.keyframes, ['spin']);
  assert.deepEqual(f.fontSizesPx, [11]);
});

for (const { dir, root, prefix } of DIRS) {
  const cssFiles = repoFiles(/^src\/components\/minigames\/.*\.css$/).filter((f) => f.startsWith(dir));

  test(`${dir}:至少有一份样式(防扫描面塌了空转)`, () => {
    assert.ok(cssFiles.length >= 1, `${dir} 下没找到 .css —— 守卫在空转`);
  });

  test(`${dir}:每条选择器都在 ${root} 之下`, () => {
    const bad: string[] = [];
    for (const f of cssFiles) {
      const { selectors } = cssFacts(read(f));
      assert.ok(selectors.length >= 5, `${f} 只解析出 ${selectors.length} 条选择器 —— 扫描器没认出来`);
      for (const sel of selectors) {
        // 根类本身、根类挂修饰(.lw-root.is-x)、根类的后代
        if (sel === root || sel.startsWith(`${root} `) || sel.startsWith(`${root}.`) || sel.startsWith(`${root}:`) || sel.startsWith(`${root}[`) || sel.startsWith(`${root}>`)) continue;
        bad.push(`${f}: ${sel}`);
      }
    }
    assert.deepEqual(bad, [], `这些选择器跑出了 ${root} —— 会改到全站别的页面`);
  });

  test(`${dir}:@keyframes 名都以 ${prefix} 开头`, () => {
    const bad = cssFiles.flatMap((f) => cssFacts(read(f)).keyframes.filter((k) => !k.startsWith(prefix)).map((k) => `${f}: ${k}`));
    assert.deepEqual(bad, [], '关键帧是全局的,没前缀会与别处撞名、静默覆盖');
  });

  test(`${dir}:样式里没有小于 12px 的字号`, () => {
    const bad = cssFiles.flatMap((f) => cssFacts(read(f)).fontSizesPx.filter((n) => n < 12).map((n) => `${f}: ${n}px`));
    assert.deepEqual(bad, [], '玩家可见文字最小 12px(frontend-aurora 字号条),例外不豁免这一条');
  });

  test(`${dir}:组件里内联字号不小于 12px`, () => {
    const tsx = repoFiles(/^src\/components\/minigames\/.*\.tsx?$/).filter((f) => f.startsWith(dir));
    const bad: string[] = [];
    for (const f of tsx) {
      for (const m of read(f).matchAll(/fontSize:\s*['"]?(\d+(?:\.\d+)?)(?:px)?['"]?/g)) {
        if (Number(m[1]) < 12) bad.push(`${f}: fontSize ${m[1]}`);
      }
    }
    assert.deepEqual(bad, []);
  });
}

test('framer-motion / three 只许在营销小游戏目录 import;zustand / lucide-react 哪里都不许有', () => {
  const src = repoFiles(/^src\/.*\.(tsx?|jsx?)$/);
  assert.ok(src.length > 300, '扫描面塌了');
  const bad: string[] = [];
  for (const f of src) {
    const s = read(f);
    const inException = EXCEPTION_DIRS.some((d) => f.startsWith(d));
    if (/from ['"](framer-motion|three)(\/[^'"]*)?['"]/.test(s) && !inException) bad.push(`${f}: 例外目录外用了 framer-motion / three`);
    if (/from ['"](zustand|lucide-react)(\/[^'"]*)?['"]/.test(s)) bad.push(`${f}: 用了 zustand / lucide-react`);
  }
  assert.deepEqual(bad, []);
});

test('两款游戏只在浏览器渲染(next/dynamic + ssr:false),各钉一条', () => {
  const s = read('src/app/minigames/[code]/MinigameClient.tsx');
  assert.match(s, /import\('@\/components\/minigames\/luckywheel\/LuckyWheel'\), \{ ssr: false/);
  assert.match(s, /import\('@\/components\/minigames\/chohan\/ChoHan'\), \{ ssr: false/);
});

test('游戏页组件里不许出现 ¥,金额走 formatUsd(各游戏各钉一条)', () => {
  for (const { dir } of DIRS) {
    const tsx = repoFiles(/^src\/components\/minigames\/.*\.tsx?$/).filter((f) => f.startsWith(dir));
    assert.ok(tsx.length >= 1, `${dir} 没有组件`);
    for (const f of tsx) assert.doesNotMatch(read(f), /¥/, `${f} 还写着 ¥`);
    assert.ok(tsx.some((f) => /formatUsd\(/.test(read(f))), `${dir} 里没有任何一处用 formatUsd —— 金额在哪显示的?`);
  }
});

test('猜单双顶栏只许一行(余额一长就把右边那组按钮挤到第二行,PO 实机报过)', () => {
  const css = read('src/components/minigames/chohan/ChoHan.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const m = /\.ch-root \.ch-header \{([^}]*)\}/.exec(css);
  assert.ok(m, '找不到 .ch-header 的样式 —— 守卫失去目标');
  assert.match(m[1], /flex-wrap:\s*nowrap/, '顶栏被改回可换行了');
  // 余额一格要能收缩,否则 nowrap 之后是整行溢出而不是让位
  const w = /\.ch-root \.ch-wallet \{([^}]*)\}/.exec(css);
  assert.ok(w && /min-width:\s*0/.test(w[1]) && /flex:\s*0 1 auto/.test(w[1]), '余额一格不能收缩了');
});

test('游戏页外层的负边距与全站外框的留白是一对数(改一边另一边就露缝,PO 实机报过左右留空)', () => {
  const layout = read('src/app/layout.tsx');
  const page = read('src/app/minigames/[code]/page.tsx');
  // 全站外框:手机宽度下四周 12px(px-3 py-3)
  // 勘误(2026-09-20):原来钉的是 layout 里的字面 `max-w-[1400px] … px-3 py-3`。
  // 气质通栏那一单把内容列的宽度与左右留白收成了**一对令牌**(顶栏搬到限宽列外面之后,
  // 栏里栏外必须读同一份,手抄两份会在大屏上错开几像素),于是这里读不到那串字面值了。
  // 数值一个没变(--au-col-pad 缺省 .75rem = 12px),所以小游戏页的负边距仍然是对的;
  // 守卫改成钉那个**单一来源**,它才是「外框留白改了」这件事今天发生的地方。
  const css = read('src/app/globals.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /--au-col-pad:\s*\.75rem/, '全站外框的左右留白改了 —— 小游戏页的负边距要跟着改');
  assert.match(layout, /max-w-\[var\(--au-col-max\)\][^"]*\bpx-\[var\(--au-col-pad\)\] py-3\b/,
    '全站外框的留白不再读令牌(或上下留白改了)—— 小游戏页的负边距要跟着改');
  assert.match(page, /className="-mx-3 -my-3"/, '小游戏页外层没抵掉外框留白:手机上两侧会露底色、整页多出可滚');
  // 竖条与负边距分两层:写在同一层的话 mx-auto 会把负边距吃掉
  assert.match(page, /className="mx-auto w-full max-w-\[440px\]"/, '竖条那一层没了');
});
