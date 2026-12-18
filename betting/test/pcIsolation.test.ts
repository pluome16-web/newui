import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

/**
 * 电脑端样式隔离(PRD docs/prd/2026-09-23-pc-nfgg-desktop.md;PO 2026-09-23:电脑端改动一律不许影响手机)。
 * `src/styles/pc/*.css` 每一份的**全部规则**都必须在 `@media (min-width: 1024px)` 里 —— 手机永远读不到。
 * 判据:去掉注释后,顶层只许出现 `@property`(CSS 规定只能在顶层,且不产生样式)与 min-width:1024px 的 @media 块。
 */
const DIR = 'src/styles/pc';
const files = readdirSync(DIR).filter((f) => f.endsWith('.css'));

test('前置:电脑端样式文件都在,且都被根布局引入', () => {
  assert.ok(files.length >= 9, `只找到 ${files.length} 份`);
  const layout = readFileSync('src/app/layout.tsx', 'utf8');
  for (const f of files) assert.match(layout, new RegExp(`import '@/styles/pc/${f.replace('.', '\\.')}';`), `${f} 没被根布局引入 —— 写了等于没写`);
});

/** 顶层语句(按括号深度切):返回每个顶层块的「头」。 */
function topLevelHeads(css: string): string[] {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const heads: string[] = [];
  let depth = 0; let buf = '';
  for (const ch of src) {
    if (depth === 0 && ch !== '{' && ch !== '}') buf += ch;
    if (ch === '{') { if (depth === 0) { heads.push(buf.trim()); buf = ''; } depth++; }
    else if (ch === '}') depth--;
    else if (ch === ';' && depth === 0) { if (buf.trim() && buf.trim() !== ';') heads.push(buf.trim()); buf = ''; }
  }
  assert.equal(depth, 0, '括号不配对');
  if (buf.trim()) heads.push(buf.trim());
  return heads;
}

for (const f of files) {
  test(`${f}:全部规则都在 @media (min-width: 1024px) 里(手机读不到)`, () => {
    const heads = topLevelHeads(readFileSync(`${DIR}/${f}`, 'utf8'));
    const bad = heads.filter((h) => !/^@media \(min-width: 1024px\)$/.test(h) && !/^@property /.test(h));
    assert.deepEqual(bad, [], `${f} 有写在手机也会生效的顶层规则:${bad.join(' | ')}`);
  });
}

/**
 * 电脑端各份样式之间的**类名撞车**(2026-09-23 合并七路时实撞):六合彩的注单栏叫 `.pc-dock`,与外壳右侧控制台同名,
 * 而两边都是**不带页面根的裸类选择器** —— 结果六合彩那条 `position: sticky` 盖掉了控制台的 `fixed`,控制台掉到了每一页的最底下。
 * 判据:一个类如果在某份文件里被当作**选择器的第一段**(裸用,哪里出现这个类哪里就吃这条规则)定义,
 * 那它就不许再出现在另一份文件的任何选择器里 —— 撞名的一边必须改名或挂到自己页面的根下面。`base.css` 的公共基元除外。
 */
test('电脑端各份样式之间没有「裸类」撞名(一边裸用、另一边也在用同名类)', () => {
  const uses = new Map<string, Set<string>>();   // 类名 → 在哪些文件的选择器里出现
  const bare = new Map<string, Set<string>>();   // 类名 → 在哪些文件里被当作选择器第一段(裸用)
  for (const f of files) {
    const src = readFileSync(`${DIR}/${f}`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of src.matchAll(/([^{}]+)\{/g)) {
      const sel = m[1].trim();
      if (!sel || sel.startsWith('@')) continue;
      for (const part of sel.split(',')) {
        const p = part.trim();
        const first = (p.match(/^[^\s>+~]+/) ?? [''])[0];
        for (const c of p.matchAll(/\.(pc-[\w-]+)/g)) {
          (uses.get(c[1]) ?? uses.set(c[1], new Set()).get(c[1])!).add(f);
          if (first.includes(`.${c[1]}`) && !first.startsWith(':root')) (bare.get(c[1]) ?? bare.set(c[1], new Set()).get(c[1])!).add(f);
        }
      }
    }
  }
  const clashes: string[] = [];
  for (const [c, bareIn] of bare) {
    if (bareIn.has('base.css')) continue;
    const others = [...(uses.get(c) ?? [])].filter((f) => !bareIn.has(f));
    if (bareIn.size > 1 || others.length > 0) clashes.push(`.${c}:裸用于 ${[...bareIn].join('/')}${others.length ? `,又出现在 ${others.join('/')}` : ''}`);
  }
  assert.deepEqual(clashes, [], `电脑端样式撞名,会互相盖掉:\n${clashes.join('\n')}`);
});
