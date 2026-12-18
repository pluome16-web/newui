// /v2 作用域样式:把设计稿的三块 <style> 转成「每条选择器都在根类 `.w2` 之下」的一份样式表。
//
// 用法:`npm run v2:styles [-- --src <设计稿原件目录>] [-- --out <输出文件>]`
//   --src  默认 `docs/campaigns/2026-12-19-new-ui-v2/design-source/`(读其中 pc-h5.html,以它为主;
//          App 版的两块样式与它前两块逐字节相同,design-diff.md §1.3)。
//   --out  默认 `src/components/v2/w2.css`。
//
// ── 只在设计稿更新时由开发重跑,运维无需执行 ───────────────────────────────
// 产物入库,**不许手改**(改了下次重跑就冲掉)。要调样式:改设计稿再跑,或者在 `shell/shell.css`
// 这类手写文件里覆盖(手写文件同样受 `test/v2Styles.test.ts` 管:每条选择器以 `.w2` 开头)。
//
// ── 为什么要作用域 ────────────────────────────────────────────────────────
// 设计稿的样式写的是 `:root` / `html` / `body` / `#app` / `*` 这类**全局**选择器。原样引进来,
// 旧站每一页都会被它改掉(`body{display:grid;overflow:hidden}` 一条就能让旧站不能滚动)。
// 先例:营销小游戏的 `.lw-root` / `.ch-root`(ADR-53)。
//
// ── 选择器映射表(第一个复合选择器决定怎么改)──────────────────────────────
//   :root / html / body   → `.w2`(根类本身;`body.x` → `.w2.x`)
//   #app                  → `.w2 #app`(**不是** `.w2` 本身:设计稿里 body 把 #app 居中成一个手机框,
//                           二者是嵌套的两个盒子、属性互相冲突;且宽屏态的 `.pc-app` 类挂在 #app 上,
//                           `.pc-app #panel` 这类规则要求 #app 是 .w2 的后代。外壳组件因此是 `.w2 > main#app`)
//   *(单独一个复合,如 `*` `*:before`)→ `.w2`同后缀 + `.w2 *`同后缀(设计稿里 body 自己也吃 `*` 的重置)
//   其它                  → 前面加 `.w2 `
//   `html` / `body` / `:root` / `#app` 出现在**非首位**的复合里 → 报错停下(没有可靠映射,先人看)。
//   `@media` / `@supports` / `@container` / `@layer` 内部同样处理;`@keyframes` 的名字加 `w2-` 前缀
//   (关键帧是全局的,撞名静默覆盖 —— 与 ADR-53 同一条),`animation` / `animation-name` 里的引用同步改。
//   `@font-face`(内嵌字体 DOUYUFont)本轮**排除**:字体授权待 PO 定(HS2 ③);`font-family` 里的
//   `DOUYUFont` 去掉,落回同一行后面的系统字体栈。
//
// ── 产出里不许出现的东西(design-diff.md §3 F1–F14 中能落进样式的那些)──────────
// 内联 base64 / `data:` · 外链 · CSP · 演示账号与文案。脚本生成后自查一遍,命中就报错、不写文件。
// 选择器里写死的动作名 `[data-action="info/公告"]` **原样保留** —— T02 改动作命名时要同步改设计稿或这里。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';
import { DEFAULT_SRC, excludedBy } from './v2-assets.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_OUT = join(ROOT, 'src/components/v2/w2.css');
export const ROOT_CLASS = '.w2';
export const KEYFRAME_PREFIX = 'w2-';
export const EXCLUDED_FONTS = ['DOUYUFont'];

/** 三块样式的说明(顺序 = 设计稿里的顺序 = 层叠顺序)。 */
const BLOCK_NAMES = ['第 1 块 · 设计稿样式(Figma 导出类名)', '第 2 块 · 全局样式(变量 / 重置 / 手机框)', '第 3 块 · PC 宽屏样式'];

/** 产出自查:命中任一条就不写文件。 */
export const FORBIDDEN = [
  { re: /base64,/i, why: '内联 base64' },
  { re: /\bdata:/i, why: 'data: URI' },
  { re: /https?:|\/\/[a-z0-9-]+\./i, why: '外链' },
  { re: /chatgpt\.site/i, why: 'F8 外链域名' },
  { re: /connect-src|Content-Security-Policy/i, why: 'F9 CSP' },
  { re: /demo_player|Demo026|oi213o4po214|DEMOUq|w-demo-member|W国际用户001|2,132,124|12314124124214/, why: 'F2–F6 · F11–F13 演示数据' },
  { re: /演示|示例/, why: 'F14 演示文字' },
  { re: /DOUYUFont|@font-face/i, why: '排除的内嵌字体' },
];

/** 读设计稿单文件里的全部 <style> 块(按字节切,不执行任何东西)。 */
export function readStyleBlocks(file) {
  const s = readFileSync(file, 'utf8');
  const out = [];
  const re = /<style>([\s\S]*?)<\/style>/g;
  for (let m; (m = re.exec(s));) out.push(m[1]);
  return out;
}

/** 按顶层逗号切选择器列表(跳过括号、方括号、字符串里的逗号)。 */
export function splitTopLevel(sel) {
  const parts = [];
  let depth = 0;
  let quote = '';
  let cur = '';
  for (let i = 0; i < sel.length; i++) {
    const c = sel[i];
    if (quote) { cur += c; if (c === '\\') { cur += sel[++i] ?? ''; } else if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; cur += c; continue; }
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    if (c === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

/** 第一个复合选择器的长度(到顶层的空白或组合符为止)。 */
function firstCompoundEnd(sel) {
  let depth = 0;
  let quote = '';
  for (let i = 0; i < sel.length; i++) {
    const c = sel[i];
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (depth === 0 && /[\s>+~]/.test(c)) return i;
  }
  return sel.length;
}

const ROOT_TYPE = /^(?::root|html|body)(?![\w-])/;
const APP_ID = /^#app(?![\w-])/;
const ROOTISH_LATER = /(?:^|[\s>+~(,])(?:html|body)(?![\w-])|:root(?![\w-])|#app(?![\w-])/;

/** 去掉字符串与属性选择器的内容,只留结构(给「非首位出现根选择器」的检查用)。 */
function structural(sel) {
  return sel.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""').replace(/\[[^\]]*\]/g, '[]');
}

/** 单条复杂选择器 → 一条或两条带 `.w2` 的选择器(映射表见文件头)。 */
export function scopeOne(sel) {
  const s = sel.trim();
  const end = firstCompoundEnd(s);
  const first = s.slice(0, end);
  const rest = s.slice(end);
  if (ROOTISH_LATER.test(structural(rest))) throw new Error(`根选择器出现在非首位,没有可靠映射:${s}`);
  const m = ROOT_TYPE.exec(first);
  if (m) {
    const tail = first.slice(m[0].length);
    if (ROOTISH_LATER.test(structural(tail))) throw new Error(`一个复合里有两个根选择器:${s}`);
    return [`${ROOT_CLASS}${tail}${rest}`];
  }
  if (APP_ID.test(first)) return [`${ROOT_CLASS} ${s}`];
  if (first.startsWith('*') && !rest.trim()) return [`${ROOT_CLASS}${first.slice(1)}`, `${ROOT_CLASS} ${s}`];
  return [`${ROOT_CLASS} ${s}`];
}

export function scopeSelector(selector) {
  const out = [];
  for (const part of splitTopLevel(selector)) for (const x of scopeOne(part)) if (!out.includes(x)) out.push(x);
  return out.join(',');
}

const SCOPED_AT = new Set(['media', 'supports', 'container', 'layer']);
const isKeyframes = (name) => /^(-[a-z]+-)?keyframes$/i.test(name);

function stripFonts(value) {
  let v = value;
  for (const f of EXCLUDED_FONTS) {
    v = v.replace(new RegExp(`(^|,)\\s*["']?${f}["']?\\s*(,|$)`, 'g'), (_, a, b) => (a && b ? ',' : ''));
  }
  if (!v.trim()) throw new Error(`font-family 去掉排除字体后空了(原值:${value}),需要一个系统字体栈兜底`);
  return v;
}

function rewriteUrls(value, where) {
  return value.replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/g, (all, q, u) => {
    if (/^assets\/[A-Za-z0-9._-]+$/.test(u)) {
      const name = u.slice('assets/'.length);
      if (excludedBy(name)) throw new Error(`${where} 引用了排除表里的素材 ${name}`);
      return `url(/v2/assets/${name})`;
    }
    throw new Error(`${where} 有无法改写的 url(${u.slice(0, 40)}…):只认 assets/<文件名>`);
  });
}

function renameAnimations(value, names) {
  return value.replace(/[A-Za-z_][\w-]*/g, (tok, off, str) => (names.has(tok) && str[off - 1] !== '-' ? KEYFRAME_PREFIX + tok : tok));
}

/** 转一块样式:返回 postcss Root(已作用域化),同时把关键帧名收进 names。 */
function transformBlock(css, idx, keyframeNames, stats) {
  const root = postcss.parse(css);
  root.walkComments((c) => { c.remove(); });
  root.walkAtRules((at) => {
    const name = at.name.toLowerCase();
    if (name === 'font-face') { stats.fontFaceDropped++; at.remove(); return; }
    if (isKeyframes(name)) {
      if (at.params.startsWith(KEYFRAME_PREFIX)) throw new Error(`关键帧名已经带 ${KEYFRAME_PREFIX}:${at.params}`);
      at.params = KEYFRAME_PREFIX + at.params.trim();
      stats.keyframes++;
      return;
    }
    if (!SCOPED_AT.has(name)) throw new Error(`第 ${idx + 1} 块有不认识的 @${at.name},先人看:@${at.name} ${at.params}`);
    if (!at.nodes) throw new Error(`第 ${idx + 1} 块 @${at.name} 没有块体`);
  });
  root.walkRules((rule) => {
    if (rule.parent?.type === 'atrule' && isKeyframes(rule.parent.name)) return;
    if (rule.nodes.some((n) => n.type === 'rule' || n.type === 'atrule')) throw new Error(`嵌套规则不支持:${rule.selector}`);
    const before = rule.selector;
    rule.selector = scopeSelector(before);
    stats.rules++;
    if (/(^|,)\s*(?::root|html|body)\b|(^|,)\s*#app\b/.test(before)) stats.rootMapped.push(`${before.replace(/\s+/g, ' ')} → ${rule.selector}`);
    if (rule.parent?.type === 'atrule') stats.inAtRule++;
  });
  root.walkDecls((d) => {
    const where = `第 ${idx + 1} 块 ${d.parent?.selector ?? '@' + d.parent?.name}{${d.prop}}`;
    if (/url\(/i.test(d.value)) d.value = rewriteUrls(d.value, where);
    if (/^font-family$/i.test(d.prop) && EXCLUDED_FONTS.some((f) => d.value.includes(f))) { d.value = stripFonts(d.value); stats.fontFamilyStripped++; }
    if (/^font$/i.test(d.prop) && EXCLUDED_FONTS.some((f) => d.value.includes(f))) throw new Error(`${where} 的 font 简写里用了排除字体,需人看`);
  });
  root.walkAtRules((at) => { if (isKeyframes(at.name)) keyframeNames.add(at.params.slice(KEYFRAME_PREFIX.length)); });
  return root;
}

function serialize(nodes, indent = '') {
  let out = '';
  for (const n of nodes) {
    if (n.type === 'rule') {
      out += `${indent}${n.selector}{${n.nodes.filter((d) => d.type === 'decl').map((d) => `${d.prop}:${d.value}${d.important ? '!important' : ''}`).join(';')}}\n`;
    } else if (n.type === 'atrule') {
      out += `${indent}@${n.name}${n.params ? ' ' + n.params.trim() : ''}{\n${serialize(n.nodes ?? [], indent + '  ')}${indent}}\n`;
    }
  }
  return out;
}

export function build({ src = DEFAULT_SRC } = {}) {
  const file = join(src, 'pc-h5.html');
  if (!existsSync(file)) throw new Error(`原件目录里没有 pc-h5.html:${file}`);
  const blocks = readStyleBlocks(file);
  if (blocks.length !== 3) throw new Error(`pc-h5.html 应有 3 块 <style>,实际 ${blocks.length} 块(design-diff.md §1.3)`);
  const keyframeNames = new Set();
  const stats = { rules: 0, inAtRule: 0, keyframes: 0, fontFaceDropped: 0, fontFamilyStripped: 0, animationRefs: 0, rootMapped: [] };
  const roots = blocks.map((css, i) => transformBlock(css, i, keyframeNames, stats));
  for (const root of roots) {
    root.walkDecls((d) => {
      if (/^(-webkit-)?animation(-name)?$/i.test(d.prop)) {
        const v = renameAnimations(d.value, keyframeNames);
        if (v !== d.value) { stats.animationRefs++; d.value = v; }
      }
    });
  }
  const rel = relative(ROOT, file) || file;
  let css = '/* 生成物,勿手改。来源:设计稿 pc-h5.html 的三块 <style>;生成器 scripts/v2-styles.mjs(npm run v2:styles)。\n'
    + '   每条选择器都在根类 .w2 之下;映射表、排除项与关键帧改名见生成器文件头。 */\n';
  roots.forEach((r, i) => { css += `\n/* ── ${BLOCK_NAMES[i]} ── */\n${serialize(r.nodes)}`; });
  for (const f of FORBIDDEN) {
    const m = f.re.exec(css);
    if (m) throw new Error(`产出里有不许出现的内容(${f.why}):…${css.slice(Math.max(0, m.index - 40), m.index + 40)}…`);
  }
  return { css, stats: { ...stats, keyframeNames: [...keyframeNames], source: rel } };
}

export function run({ src = DEFAULT_SRC, out = DEFAULT_OUT, log = console.log } = {}) {
  const { css, stats } = build({ src });
  mkdirSync(dirname(out), { recursive: true });
  const same = existsSync(out) && readFileSync(out, 'utf8') === css;
  if (!same) writeFileSync(out, css);
  log(`v2:styles  规则 ${stats.rules}(其中在 @media 等内部 ${stats.inAtRule})· 关键帧 ${stats.keyframes}(改名 ${KEYFRAME_PREFIX}*,引用改 ${stats.animationRefs} 处)· @font-face 排除 ${stats.fontFaceDropped} · font-family 去 DOUYUFont ${stats.fontFamilyStripped} 处`);
  log(`v2:styles  根映射 ${stats.rootMapped.length} 条:\n  ${stats.rootMapped.join('\n  ')}`);
  log(`v2:styles  ${Buffer.byteLength(css)} B → ${out}${same ? '(内容未变,未重写)' : ''}`);
  return { css, stats, written: !same };
}

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? resolve(process.argv[i + 1]) : fallback;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    run({ src: arg('src', DEFAULT_SRC), out: arg('out', DEFAULT_OUT) });
  } catch (e) {
    console.error(`v2:styles 失败:${e instanceof Error ? e.message : e}`);
    process.exit(1);
  }
}
