// /v2 素材落地:把设计稿单文件里内嵌的素材拆成独立文件,写进 `public/v2/assets/`。
//
// 用法:`npm run v2:assets [-- --src <设计稿原件目录>] [-- --out <输出目录>]`
//   --src  默认 `docs/campaigns/2026-12-19-new-ui-v2/design-source/`(要求其中有 pc-h5.html 与 app.html)。
//          原件若被移出工作树,先 `git show 7e8edf1:<路径> > <被忽略的本地目录>/…` 取出来再传这个参数。
//   --out  默认 `public/v2/assets/`。
//
// ── 只在设计稿更新时由开发重跑,运维无需执行 ───────────────────────────────
// 产物(素材文件)入库;脚本**幂等**:内容没变的文件不重写,目录里多出来的旧素材会被删掉,
// 所以「排除表改了 → 重跑」就是全部动作。
//
// ── 设计稿是外来文件 ──────────────────────────────────────────────────────
// 这里只把它当**数据**读:按字节找 `window.__offlineAssets=` 那段 JSON 解析,不执行其中任何脚本。
// 文件名来自外来数据,写盘前必须过白名单(只许 `[A-Za-z0-9._-]` + svg/webp 后缀),
// 否则 `../../x` 这类名字能写到仓库任意位置。SVG 里出现脚本 / 事件属性 / 外链也直接报错 ——
// 它们会以本站同源身份被浏览器打开。
//
// ── 两版合并的口径(取证:`design-diff.md` §1.5)────────────────────────────
// PC/H5 版(pc-h5.html)241 个 + App 版(app.html)150 个,共有 143 个(内容全同)
// → 并集 248 个;同名不同内容 = 报错停下(当前 0 次)。
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_SRC = join(ROOT, 'docs/campaigns/2026-12-19-new-ui-v2/design-source');
export const DEFAULT_OUT = join(ROOT, 'public/v2/assets');
export const SOURCES = ['pc-h5.html', 'app.html'];

/**
 * **排除表**:这些素材本轮不落地。改了之后重跑脚本即可(目录里已有的会被删)。
 * 键 = 匹配文件名的正则;`why` 写清挂在哪条决定上。
 */
export const EXCLUDE = [
  { re: /^license\.svg$/, why: '页脚博彩牌照图标:对外展示的合规内容,放不放由 PO 在 HS2 ③ 定(plan.md §7;design-diff.md D3)' },
  { re: /^partner\d+\.(svg|webp)$/, why: '页脚合作方标志 partner0–12:商务内容,放不放、放哪几个由 PO 在 HS2 ③ 定(plan.md §7;design-diff.md D3)' },
  { re: /^demoqr\d+\.svg$/, why: '演示二维码 demoqr0–5:design-diff.md §3 F7「不许进产出」靶子,不能当真二维码用' },
];
// 另:内嵌字体 DOUYUFont 不是 __offlineAssets 里的素材,它在样式第 1 块的 @font-face 里,
// 由 scripts/v2-styles.mjs 的同名排除处理(字体授权待 PO 定,HS2 ③)。

/**
 * **设计稿里内容相同、名字不同的素材**(sha256 相同)。设计稿模板与演示脚本**各按不同的名字引用**它们
 * (如电子卡片 `45b05.webp` 在模板里、`6404b.webp` 在脚本的 slotCatalog 里),
 * 只留一份会让按另一个名字引用的地方裂图,所以两份都落地、在这里登记。
 * 守卫 `test/v2Assets.test.ts`:目录里**不在这张表里**的内容重复必红;表里的每一对必须仍是重复(自清洁)。
 */
export const KNOWN_DUPLICATES = [
  ['23f1b.svg', '7482f.svg'],
  ['3972d.webp', 'f3c92.webp'],
  ['45b05.webp', '6404b.webp'],
  ['65e1f.webp', '682b3.webp'],
  ['9c6b6.webp', 'a6e1f.webp'],
];

const NAME_OK = /^[A-Za-z0-9._-]+\.(svg|webp)$/;
const MIME = { svg: 'image/svg+xml', webp: 'image/webp' };
const SVG_UNSAFE = /<script|<foreignObject|\son[a-z]+\s*=|(?:xlink:)?href\s*=\s*["']\s*(?:https?:|javascript:|\/\/)/i;

export function excludedBy(name) {
  return EXCLUDE.find((e) => e.re.test(name)) ?? null;
}

/** 从设计稿单文件里取出 `window.__offlineAssets` 那段 JSON:{ 文件名: [mime, base64] }。 */
export function readOfflineAssets(file) {
  const buf = readFileSync(file);
  const key = Buffer.from('window.__offlineAssets=');
  const i = buf.indexOf(key);
  if (i < 0) throw new Error(`${file}:找不到 window.__offlineAssets=`);
  if (buf.indexOf(key, i + 1) >= 0) throw new Error(`${file}:window.__offlineAssets= 出现了不止一次,拆不准`);
  const j = buf.indexOf(Buffer.from('</script>'), i);
  if (j < 0) throw new Error(`${file}:window.__offlineAssets 之后没有 </script>`);
  const text = buf.subarray(i + key.length, j).toString('utf8').trim().replace(/;$/, '');
  const obj = JSON.parse(text);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error(`${file}:__offlineAssets 不是对象`);
  return obj;
}

function decodeOne(file, name, rec) {
  if (!NAME_OK.test(name)) throw new Error(`${file}:素材名不合规(只许 [A-Za-z0-9._-] + .svg/.webp):${JSON.stringify(name)}`);
  if (!Array.isArray(rec) || rec.length !== 2) throw new Error(`${file}:${name} 的记录不是 [mime, base64]`);
  const [mime, b64] = rec;
  const ext = name.split('.').pop();
  if (MIME[ext] !== mime) throw new Error(`${file}:${name} 后缀与 mime 不符(${mime})`);
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) throw new Error(`${file}:${name} 不是合法 base64`);
  const bytes = Buffer.from(b64, 'base64');
  if (!bytes.length) throw new Error(`${file}:${name} 解码后为空`);
  if (ext === 'svg' && SVG_UNSAFE.test(bytes.toString('utf8'))) throw new Error(`${file}:${name} 含脚本 / 事件属性 / 外链,拒绝落地`);
  return bytes;
}

const sha = (b) => createHash('sha256').update(b).digest('hex');

/** 两版合并。返回 { files: Map<名, bytes>, stats }。同名不同内容直接抛错。 */
export function collect(srcDir) {
  const per = {};
  for (const f of SOURCES) {
    const p = join(srcDir, f);
    if (!existsSync(p)) throw new Error(`原件目录里没有 ${f}:${p}`);
    const raw = readOfflineAssets(p);
    per[f] = new Map(Object.entries(raw).map(([n, r]) => [n, decodeOne(f, n, r)]));
  }
  const [a, b] = SOURCES.map((f) => per[f]);
  const files = new Map();
  let common = 0;
  for (const [n, bytes] of a) files.set(n, bytes);
  for (const [n, bytes] of b) {
    if (a.has(n)) {
      common++;
      if (!a.get(n).equals(bytes)) throw new Error(`同名不同内容:${n}(${SOURCES[0]} ${sha(a.get(n)).slice(0, 8)} ≠ ${SOURCES[1]} ${sha(bytes).slice(0, 8)}),先问设计侧以哪版为准`);
    } else files.set(n, bytes);
  }
  const stats = {
    [SOURCES[0]]: a.size, [SOURCES[1]]: b.size, common,
    [`${SOURCES[0]} 独有`]: a.size - common, [`${SOURCES[1]} 独有`]: b.size - common, union: files.size,
  };
  return { files, stats };
}

export function run({ src = DEFAULT_SRC, out = DEFAULT_OUT, log = console.log } = {}) {
  const { files, stats } = collect(src);
  const keep = new Map();
  const excluded = [];
  for (const [n, bytes] of [...files].sort(([x], [y]) => (x < y ? -1 : 1))) {
    const ex = excludedBy(n);
    if (ex) excluded.push(n); else keep.set(n, bytes);
  }
  mkdirSync(out, { recursive: true });
  let written = 0;
  let removed = 0;
  let bytesTotal = 0;
  for (const [n, bytes] of keep) {
    bytesTotal += bytes.length;
    const p = join(out, n);
    if (existsSync(p) && readFileSync(p).equals(bytes)) continue;
    writeFileSync(p, bytes);
    written++;
  }
  for (const n of readdirSync(out)) {
    if (keep.has(n)) continue;
    if (!NAME_OK.test(n)) throw new Error(`输出目录里有不认识的文件,不敢删:${join(out, n)}`);
    unlinkSync(join(out, n));
    removed++;
  }
  log(`v2:assets  ${Object.entries(stats).map(([k, v]) => `${k}=${v}`).join(' · ')}`);
  log(`v2:assets  排除 ${excluded.length}:${excluded.join(' ')}`);
  log(`v2:assets  落地 ${keep.size} 个(${bytesTotal} B)→ ${out};本次写 ${written} · 删 ${removed}`);
  return { stats, kept: [...keep.keys()], excluded, written, removed, bytesTotal };
}

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? resolve(process.argv[i + 1]) : fallback;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    run({ src: arg('src', DEFAULT_SRC), out: arg('out', DEFAULT_OUT) });
  } catch (e) {
    console.error(`v2:assets 失败:${e instanceof Error ? e.message : e}`);
    process.exit(1);
  }
}
