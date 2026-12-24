import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { repoFiles } from './scanFiles';

// /v2 不许出现设计稿那家的品牌(战役「新玩家前端 /v2 接入」T09a,走查第 10 条)。
//
// 白标平台:每个租户打开 /v2 都该看到**自己的**品牌。设计稿是另一家站点画的,搬过来时 logo 写死了它的
// 素材(`logo.webp` / `910b0.webp`,「W.CC 小梦想 大乐透 2U博千万」)、`alt="W国际"`,首页公告条写死
// 「欢迎光临W国际……」—— 所有租户的玩家看到的都是那一家。logo 与公告改读本租户之后,本守卫钉住不许回来。
//
// 判什么:`src/components/v2/**` 与 `src/app/v2/**` 的 TS/TSX **字符串字面量、模板串字面段、JSX 文本**
// (用 TypeScript 自己的语法树取,注释天然不在里面 —— 注释里说明「原来写的是 W国际」是豁免的);
// 同目录 CSS 去掉注释后的正文同样判(`content:"…"` 之类)。
// 不判:`public/v2/assets/` 里的图片本身(大厅轮播图印着 w.cc 标是 PO 已定的素材,走查第 14 条),
// 以及注释。轮播素材的文件名不在下表里 —— 下表的两个文件名是**设计稿那家的 logo 本体**,组件不许再引用。

/** 他牌字样。大小写不敏感;`2U` 太短,只在整段字面量就是它时算(设计稿把「2U」「博千万」拆成两段 JSX 文本)。 */
const FOREIGN: ReadonlyArray<[string, RegExp]> = [
  ['W国际', /W国际/i],
  ['w.cc / w.co', /\bw\.c[co]\b/i],
  ['小梦想', /小梦想/],
  ['博千万', /博千万/],
  ['2U博千万', /2U\s*博千万/i],
  ['2U(整段)', /^\s*2U\s*$/i],
  ['logo.webp(设计稿那家的宽 logo)', /\blogo\.webp\b/i],
  ['910b0.webp(设计稿那家的手机 logo)', /\b910b0\.webp\b/i],
];

/** 一段 TS/TSX 源码里的字符串字面量 / 模板字面段 / JSX 文本(带行号)。注释不在语法树的这些节点里。 */
export function literalTexts(file: string, src: string): Array<{ line: number; text: string }> {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: Array<{ line: number; text: string }> = [];
  const visit = (n: ts.Node) => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n) || ts.isJsxText(n)) {
      out.push({ line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, text: n.text });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** 命中的他牌字样,形如 `文件:行 「字样」 …原文…`。CSS 去掉注释后整段当一个字面量判。 */
export function foreignBrandHits(file: string, src: string): string[] {
  const pieces = file.endsWith('.css')
    ? [{ line: 0, text: src.replace(/\/\*[\s\S]*?\*\//g, '') }]
    : literalTexts(file, src);
  const hits: string[] = [];
  for (const p of pieces) {
    for (const [name, re] of FOREIGN) {
      if (re.test(p.text)) hits.push(`${file}:${p.line} 「${name}」 ${p.text.trim().slice(0, 40)}`);
    }
  }
  return hits;
}

// ── 判定层:构造的 fixture,两个方向都断 ─────────────────────────────────────

test('判定层:属性值 / JSX 文本 / 模板串 / 普通字符串里的他牌字样都红并点名行号', () => {
  const src = [
    "const a = <img src={asset('logo.webp')} alt=\"W国际\" />;", // 1:两处
    'const b = <p>欢迎光临W国际，集团经营，信誉品牌！</p>;', // 2
    'const c = `${x}/910b0.webp`;', // 3
    "const d = 'W.CC';", // 4
    'const e = <div><p>小梦想 大乐透</p><p>2U</p><p>博千万</p></div>;', // 5:三处
  ].join('\n');
  const hits = foreignBrandHits('f.tsx', src);
  assert.deepEqual(hits.map((h) => h.split(' ')[0] + ' ' + h.split(' ')[1]), [
    'f.tsx:1 「logo.webp(设计稿那家的宽',
    'f.tsx:1 「W国际」',
    'f.tsx:2 「W国际」',
    'f.tsx:3 「910b0.webp(设计稿那家的手机',
    'f.tsx:4 「w.cc',
    'f.tsx:5 「小梦想」',
    'f.tsx:5 「2U(整段)」',
    'f.tsx:5 「博千万」',
  ]);
});

test('判定层:注释里的、相似但不是的不误伤', () => {
  const src = [
    '// 设计稿原来写死 logo.webp + alt="W国际"',
    '/* 「欢迎光临W国际」那句改读本租户公告 */',
    'const a = <img src={brand.wide} alt={brand.name} />; {/* JSX 注释里提 小梦想 */}',
    "import '../w2.css';",
    "const b = 'www.company.com 2U2 32U';",
    "const c = 'hero.webp';",
  ].join('\n');
  assert.deepEqual(foreignBrandHits('f.tsx', src), []);
  assert.deepEqual(foreignBrandHits('f.css', '/* 口号「小梦想 大乐透」 */\n.w2 .x{color:var(--ink)}'), []);
  assert.equal(foreignBrandHits('f.css', '.w2 .x::after{content:"W国际"}').length, 1, 'CSS 正文里的字样要红');
});

// ── 真实源码 ────────────────────────────────────────────────────────────────

const files = repoFiles(/^src\/(?:components\/v2|app\/v2)\/.*\.(?:tsx?|css)$/);

test('扫描面:/v2 源码与样式 ≥ 40 个文件,且含本单改过的那几个', () => {
  assert.ok(files.length >= 40, `只扫到 ${files.length} 个文件(T09a 时 45 个)—— 扫描面塌了`);
  for (const f of [
    'src/components/v2/shell/PcFrame.tsx',
    'src/components/v2/shell/V2Shell.tsx',
    'src/components/v2/pages/auth/AuthPc.tsx',
    'src/components/v2/pages/auth/AuthMobile.tsx',
    'src/components/v2/pages/home/HomeMobile.tsx',
    'src/components/v2/pages/home/home.css',
    'src/app/v2/layout.tsx',
    'src/app/v2/page.tsx',
  ]) assert.ok(files.includes(f), `${f} 不在扫描面里`);
});

test('/v2 源码与样式里没有设计稿那家的品牌字样 / logo 素材(注释豁免)', () => {
  const hits = files.flatMap((f) => foreignBrandHits(f, readFileSync(f, 'utf8')));
  assert.deepEqual(hits, [], `/v2 里出现了别家的品牌(白标外泄):\n${hits.join('\n')}`);
});

// ── 换成了什么:本租户 logo / 品牌名(一份画法 `V2Logo`)──────────────────────────

const render = async (brand: { name: string; wide: string | null; mark: string | null } | null, className?: string) => {
  const React = await import('react');
  (globalThis as { React?: unknown }).React = React;
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { V2BrandProvider, V2Logo } = await import('../src/components/v2/common/V2Brand');
  const logo = React.createElement(V2Logo, { className });
  return renderToStaticMarkup(brand ? React.createElement(V2BrandProvider, { brand, children: logo }) : logo);
};

test('V2Logo:配了宽版 → 宽版图,alt 是品牌名;只配方版 → 方版 + 品牌名;都没配 → 只有品牌名文字', async () => {
  assert.equal(await render({ name: '甲站', wide: '/api/games/image/w1', mark: '/api/games/image/m1' }),
    '<span class="w2-brand" data-brand="wide"><img draggable="false" class="w2-brand-img" src="/api/games/image/w1" alt="甲站"/></span>');
  assert.equal(await render({ name: '甲站', wide: null, mark: '/api/games/image/m1' }, 'f10'),
    '<span class="f10 w2-brand" data-brand="mark"><img draggable="false" class="w2-brand-mark" src="/api/games/image/m1" alt=""/><span class="w2-brand-name">甲站</span></span>');
  assert.equal(await render({ name: '乙站', wide: null, mark: null }),
    '<span class="w2-brand" data-brand="text"><span class="w2-brand-name">乙站</span></span>');
  assert.equal(await render(null), '', '外壳之外不该画一个兜底品牌');
});

test('接线:四处 logo 位都用 V2Logo;品牌由布局按 Host 取(tenantBrandName / tenantLogoUrls),外壳往下传', () => {
  const code = (f: string) => readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.match(code('src/components/v2/shell/PcFrame.tsx'), /<button type="button" data-action="home" className="pc-logo">\s*\{[^}]*\}\s*<V2Logo \/>\s*<\/button>/);
  assert.match(code('src/components/v2/pages/auth/AuthPc.tsx'), /<div className="pc-dialog-head">\s*<V2Logo \/>/);
  assert.match(code('src/components/v2/pages/auth/AuthMobile.tsx'), /<div className="f166 auth-heading">\s*\{[^}]*\}\s*<V2Logo className="f10" \/>/);
  assert.match(code('src/components/v2/pages/home/HomeMobile.tsx'), /<div className="f9">\s*\{[^}]*\}\s*<V2Logo className="f10" \/>/);
  const layout = code('src/app/v2/layout.tsx');
  assert.match(layout, /const tenant = await resolveTenant\(\);\s+const \{ wide, mark \} = tenantLogoUrls\(tenant\);\s+return \{ name: tenantBrandName\(tenant\), wide, mark \};/, '品牌不是按 Host 租户取');
  // 勘误(T01 · D-765):V2Shell 多了停用横幅的 `suspended`,外面多包一层 SiteTimeProvider;品牌照旧由布局传,只放宽后面的写法。
  assert.match(layout, /<V2Shell member=\{member\} brand=\{brand\}[^>]*>\{children\}<\/V2Shell>/);
  const shell = code('src/components/v2/shell/V2Shell.tsx');
  assert.match(shell, /aria-label=\{brand\.name\}/, '#app 的无障碍名称不是本租户品牌名');
  assert.match(shell, /<V2BrandProvider brand=\{brand\}>\s*<V2SurfacesProvider/, '外壳没挂品牌 Provider');
});
