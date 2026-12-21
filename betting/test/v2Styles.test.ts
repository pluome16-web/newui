import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { repoFiles } from './scanFiles';

// /v2 作用域样式守卫(战役「新玩家前端 /v2 接入」T01b;PRD §0「手写 CSS 例外」,先例 ADR-53 营销小游戏)。
//
// 新玩家前端照搬设计稿的样式,而设计稿写的是 `:root` / `body` / `#app` / `*` 这类全局选择器。
// 例外放行的是「手写 CSS + 设计稿原样」,**不放行「漏到 `.w2` 外面」** —— 一条 `body{overflow:hidden}`
// 就能让旧站所有页面不能滚动。所以:`src/components/v2/**/*.css` 的**每一条**选择器都以 `.w2` 开头。
//
// 除外(不是选择器,写明):`@keyframes` 里的 `from` / `to` / `N%`;`@font-face` 块(没有选择器)。
// 关键帧**名字**另有一条:必须带 `w2-` 前缀(关键帧是全局的,撞名静默覆盖 —— ADR-53 同一条)。
//
// 粒度(纪律 ②⁷):逐条选择器判,`a, b` 里的 b 越界照样点名;`@media` / `@supports` / `@container`
// 里面的规则同样判(F2 证伪的就是这一层)。扫描面走 `scanFiles.ts`(含未跟踪文件,②ᶻ″)。

const ROOT_CLASS = '.w2';
const KEYFRAME_PREFIX = 'w2-';

interface CssScan {
  rules: number;
  inAtRule: number;
  violations: string[];
  keyframes: string[];
}

/** 选择器是否在 `.w2` 之下:根类本身,或根类紧跟修饰 / 后代 / 组合符。`.w2x` 不算。 */
export function underRoot(sel: string): boolean {
  if (!sel.startsWith(ROOT_CLASS)) return false;
  const next = sel.charAt(ROOT_CLASS.length);
  return next === '' || /[\s.#:[>+~,]/.test(next);
}

export function scanCss(file: string, text: string): CssScan {
  const root = postcss.parse(text, { from: file });
  const out: CssScan = { rules: 0, inAtRule: 0, violations: [], keyframes: [] };
  root.walkAtRules((at) => {
    if (/^(-[a-z]+-)?keyframes$/i.test(at.name)) out.keyframes.push(at.params.trim());
  });
  root.walkRules((rule) => {
    const parent = rule.parent;
    if (parent && parent.type === 'atrule' && /^(-[a-z]+-)?keyframes$/i.test((parent as postcss.AtRule).name)) return;
    out.rules++;
    const ctx = parent && parent.type === 'atrule' ? ` (在 @${(parent as postcss.AtRule).name} ${(parent as postcss.AtRule).params} 里)` : '';
    if (ctx) out.inAtRule++;
    for (const sel of rule.selectors) {
      if (!underRoot(sel.trim())) out.violations.push(`${file}:${rule.source?.start?.line ?? '?'} ${sel.trim()}${ctx}`);
    }
  });
  return out;
}

/** 扫描面下限:扫到 0 个文件或 0 条规则就是守卫在空转。 */
export function assertSurface(files: number, rules: number, minFiles = 1, minRules = 1): void {
  assert.ok(files >= minFiles, `只扫到 ${files} 个 .css(下限 ${minFiles})—— 扫描面塌了`);
  assert.ok(rules >= minRules, `只扫到 ${rules} 条规则(下限 ${minRules})—— 解析器没认出来`);
}

// ── 判定层:构造的 fixture,两个方向都要断 ──────────────────────────────────────

test('判定层:未加前缀的 body{} · #app .x{} · @media 里的 .y{} 各自红并点名', () => {
  const css = 'body{margin:0}\n#app .x{color:red}\n@media (min-width:600px){\n  .y{color:blue}\n}\n.w2 .ok{color:green}\n';
  const r = scanCss('fixture.css', css);
  assert.equal(r.rules, 4);
  assert.deepEqual(r.violations, [
    'fixture.css:1 body',
    'fixture.css:2 #app .x',
    'fixture.css:4 .y (在 @media (min-width:600px) 里)',
  ]);
});

test('判定层:加了前缀的同一份 fixture 全绿;根类修饰 / 组合符写法都认', () => {
  const css = '.w2{margin:0}\n.w2 #app .x{color:red}\n@media (min-width:600px){.w2 .y{color:blue}}\n'
    + '.w2.pc{a:b}.w2:before{a:b}.w2[data-x]{a:b}.w2>p{a:b}\n@keyframes w2-spin{from{a:b}to{a:b}}\n@font-face{font-family:X}\n';
  const r = scanCss('fixture.css', css);
  assert.deepEqual(r.violations, []);
  assert.equal(r.rules, 7);
  assert.deepEqual(r.keyframes, ['w2-spin']);
});

test('判定层:选择器列表逐条判 —— `.w2 .a, body .b` 里的第二条照样点名;`.w2x` 不算根类', () => {
  const r = scanCss('f.css', '.w2 .a, body .b{a:b}\n.w2x .c{a:b}\n');
  assert.deepEqual(r.violations, ['f.css:1 body .b', 'f.css:2 .w2x .c']);
});

test('判定层:扫描面塌成 0 要红(0 个文件 · 0 条规则各一条)', () => {
  assert.throws(() => assertSurface(0, 100), /扫描面塌了/);
  assert.throws(() => assertSurface(3, 0), /解析器没认出来/);
  assert.doesNotThrow(() => assertSurface(1, 1));
});

// ── 真实产物 ────────────────────────────────────────────────────────────────

const cssFiles = repoFiles(/^src\/components\/v2\/.*\.css$/);

test('扫描面:src/components/v2/**/*.css 含本单代表性文件(生成的 w2.css + 手写的 shell.css)', () => {
  for (const f of ['src/components/v2/w2.css', 'src/components/v2/shell/shell.css']) {
    assert.ok(cssFiles.includes(f), `${f} 不在扫描面里 —— 守卫没扫到要守的那个文件`);
  }
});

test('src/components/v2/**/*.css:每一条选择器都以 .w2 开头(@media 等内部同样)', () => {
  let rules = 0;
  let inAtRule = 0;
  const bad: string[] = [];
  for (const f of cssFiles) {
    const r = scanCss(f, readFileSync(f, 'utf8'));
    rules += r.rules;
    inAtRule += r.inAtRule;
    bad.push(...r.violations);
  }
  // 下限写不等式(w2.css 生成时实测 1209 条、@media 等内部 49 条;shell.css 另有 3 条)
  assertSurface(cssFiles.length, rules, 2, 1000);
  assert.ok(inAtRule >= 40, `@media 等内部只扫到 ${inAtRule} 条规则 —— 守卫没进到 at-rule 里`);
  assert.deepEqual(bad, [], `这些选择器跑出了 ${ROOT_CLASS} —— 会改到旧站页面:\n${bad.join('\n')}`);
});

test('src/components/v2/**/*.css:@keyframes 名都以 w2- 开头(关键帧全局,撞名静默覆盖)', () => {
  const all = cssFiles.flatMap((f) => scanCss(f, readFileSync(f, 'utf8')).keyframes.map((k) => ({ f, k })));
  assert.ok(all.length >= 5, `只扫到 ${all.length} 个关键帧 —— 生成的 w2.css 应有 8 个`);
  const bad = all.filter(({ k }) => !k.startsWith(KEYFRAME_PREFIX)).map(({ f, k }) => `${f}: ${k}`);
  assert.deepEqual(bad, []);
});
