import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import { EXCLUDE, KEEP_UNREFERENCED, KNOWN_DUPLICATES, V2_SRC_ROOTS, isReferenced, referencedNames, stripComments } from '../scripts/v2-assets.mjs';

// /v2 素材目录守卫(战役「新玩家前端 /v2 接入」T01b)。素材由 `scripts/v2-assets.mjs` 从设计稿拆出来。
//   ① 无内容重复(sha256)—— 设计稿里本来就有 5 对同内容不同名(模板与演示脚本各按一个名字引用),
//      登记在脚本的 KNOWN_DUPLICATES;**表外**的重复必红,表里的每一对必须仍是重复(自清洁)。
//   ② 单文件不超过阈值 300 KiB —— 落地时最大的是 hero.webp 250.8 KiB(256,868 B);
//      阈值留约 20% 余量。超过它的多半是没压缩的位图或塞进来的字体,应该先压再落地。
//   ③ 产物 CSS 里没有 `data:` / base64 串;`url()` 只许指向本目录里真实存在的文件。
//   ④ 排除表(牌照 / 合作方标志 / 演示二维码,待 PO 定)里的文件确实不在目录里。
//   ⑤ SVG 里没有脚本 / 事件属性 / 外链(它们以本站同源身份被打开)。
//   ⑥ 每个素材都有人用(X20,验收后续 N3):要么在 /v2 扫描面(V2_SRC_ROOTS)里被引用 —— 完整文件名或不带扩展名的
//      字符串字面量两种写法,注释里提到的不算 —— 要么登记在 KEEP_UNREFERENCED 并写明为什么留;反方向:源码里写明的
//      素材名必须在目录里。落地时 228 个里有 132 个没人用(3.8 MB),就是因为当时没有这一条。

const DIR = 'public/v2/assets';
const MAX_BYTES = 300 * 1024;

interface Entry { name: string; bytes: Buffer }

function readDir(dir: string): Entry[] {
  return readdirSync(dir).filter((n) => statSync(join(dir, n)).isFile()).map((name) => ({ name, bytes: readFileSync(join(dir, name)) }));
}

/** 内容相同的文件分组(每组 ≥2 个名字,组内按名字排序,组间按首名排序)。 */
export function duplicateGroups(entries: Entry[]): string[][] {
  const by = new Map<string, string[]>();
  for (const e of entries) {
    const h = createHash('sha256').update(e.bytes).digest('hex');
    by.set(h, [...(by.get(h) ?? []), e.name]);
  }
  return [...by.values()].filter((g) => g.length > 1).map((g) => g.sort()).sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

/** 不在登记表里的重复组(登记表按「整组相等」比,组里多一个名字也算表外)。 */
export function unexpectedDuplicates(groups: string[][], known: string[][]): string[][] {
  const keys = new Set(known.map((g) => [...g].sort().join('|')));
  return groups.filter((g) => !keys.has(g.join('|')));
}

const SVG_UNSAFE = /<script|<foreignObject|\son[a-z]+\s*=|href\s*=\s*["']\s*(?:https?:|javascript:|\/\/)/i;

// ── 判定层:构造的 fixture ───────────────────────────────────────────────────

test('判定层:两份同内容不同名的文件必红(真文件,走同一个读目录的函数)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'v2assets-'));
  try {
    writeFileSync(join(tmp, 'a1.svg'), '<svg xmlns="x"><path d="M0 0"/></svg>');
    writeFileSync(join(tmp, 'b2.svg'), '<svg xmlns="x"><path d="M0 0"/></svg>');
    writeFileSync(join(tmp, 'c3.svg'), '<svg xmlns="x"><path d="M1 1"/></svg>');
    const groups = duplicateGroups(readDir(tmp));
    assert.deepEqual(groups, [['a1.svg', 'b2.svg']]);
    assert.deepEqual(unexpectedDuplicates(groups, []), [['a1.svg', 'b2.svg']]);
    assert.deepEqual(unexpectedDuplicates(groups, [['b2.svg', 'a1.svg']]), [], '登记过的那一对放行');
    assert.deepEqual(unexpectedDuplicates([['a1.svg', 'b2.svg', 'z.svg']], [['a1.svg', 'b2.svg']]), [['a1.svg', 'b2.svg', 'z.svg']], '组里多一个名字算表外');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('判定层:排除表认得出牌照 / 合作方标志 / 演示二维码,不误伤普通素材', () => {
  const hit = (n: string) => EXCLUDE.some((e) => e.re.test(n));
  for (const n of ['license.svg', 'partner0.webp', 'partner12.webp', 'partner10.svg', 'demoqr5.svg']) assert.ok(hit(n), n);
  for (const n of ['hero.webp', '27a43.svg', 'mypartner.svg']) assert.ok(!hit(n), n);
  // X20 加的演示图一条:按编号的演示图要排掉,同前缀的在用素材(slots.svg 分类图标 · slots.webp 首页宫格 · slotbanner.webp 大厅轮播)不许误伤
  for (const n of ['promo0.webp', 'slot8.webp', 'slot39.webp', 'vfishdb0.webp', 'vsports1.webp', 'logo.webp', 'f89d8.svg']) assert.ok(hit(n), n);
  for (const n of ['slots.svg', 'slots.webp', 'slotbanner.webp', 'livebanner.webp', 'lottery.webp']) assert.ok(!hit(n), n);
});

test('判定层:SVG 不安全内容认得出来', () => {
  assert.ok(SVG_UNSAFE.test('<svg><script>alert(1)</script></svg>'));
  assert.ok(SVG_UNSAFE.test('<svg onload="x()"></svg>'));
  assert.ok(SVG_UNSAFE.test('<svg><a href="https://x.y">'));
  assert.ok(!SVG_UNSAFE.test('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="#a"/></svg>'));
});

// ── 真实产物 ────────────────────────────────────────────────────────────────

const entries = readDir(DIR);

// 阈值改判(X20,②ᵈ):原为「不少于 200 个」(落地时 228 个)。X20 按引用扫描删掉 121 个无引用素材,删后 107 个,
// 原阈值会恒红,而它要防的只是「目录塌了 / 脚本没跑」—— 新阈值 100 仍能抓住这两种(塌了是 0 个,没跑是空目录)。
// 代表性素材原为 hero / logo / games / f89d8:logo.webp(设计稿那家的 logo)与 f89d8.svg(App 版底栏图标)都没人用、已删,
// 换成两个在用的:75878.webp(玩家头像,完整文件名引用)· 7da09.svg(「提款」图标,MePage 按不带扩展名的写法引用)。
test('扫描面:public/v2/assets 不是空的,且含代表性素材', () => {
  assert.ok(entries.length >= 100, `只扫到 ${entries.length} 个素材(X20 删后 107 个)—— 目录塌了或脚本没跑`);
  for (const n of ['hero.webp', '75878.webp', 'games.svg', '7da09.svg']) assert.ok(entries.some((e) => e.name === n), `${n} 不在目录里`);
});

test('public/v2/assets:无表外的内容重复;登记的每一对仍是重复(自清洁)', () => {
  const groups = duplicateGroups(entries);
  assert.deepEqual(unexpectedDuplicates(groups, KNOWN_DUPLICATES), [], '这些文件内容相同、名字不同,且不在 scripts/v2-assets.mjs 的 KNOWN_DUPLICATES 里');
  const actual = new Set(groups.map((g) => g.join('|')));
  const stale = KNOWN_DUPLICATES.map((g) => [...g].sort().join('|')).filter((k) => !actual.has(k));
  assert.deepEqual(stale, [], 'KNOWN_DUPLICATES 里这几对已经不是重复了,把登记删掉');
});

test(`public/v2/assets:单文件不超过 ${MAX_BYTES} B`, () => {
  const big = entries.filter((e) => e.bytes.length > MAX_BYTES).map((e) => `${e.name} ${e.bytes.length} B`);
  assert.deepEqual(big, []);
});

test('public/v2/assets:排除表里的文件确实不在目录里', () => {
  assert.ok(EXCLUDE.length >= 3, '排除表塌了');
  const leaked = entries.filter((e) => EXCLUDE.some((x) => x.re.test(e.name))).map((e) => e.name);
  assert.deepEqual(leaked, []);
});

test('public/v2/assets:SVG 里没有脚本 / 事件属性 / 外链', () => {
  const svgs = entries.filter((e) => e.name.endsWith('.svg'));
  assert.ok(svgs.length >= 50, `只扫到 ${svgs.length} 个 SVG`);
  const bad = svgs.filter((e) => SVG_UNSAFE.test(e.bytes.toString('utf8'))).map((e) => e.name);
  assert.deepEqual(bad, []);
});

const cssFiles = repoFiles(/^src\/components\/v2\/.*\.css$/);

test('src/components/v2/**/*.css:没有 data: / base64 串;url() 只指向 /v2/assets/ 里真实存在的文件', () => {
  assert.ok(cssFiles.includes('src/components/v2/w2.css'), 'w2.css 不在扫描面里');
  const names = new Set(entries.map((e) => e.name));
  const bad: string[] = [];
  for (const f of cssFiles) {
    const css = readFileSync(f, 'utf8');
    for (const m of css.matchAll(/data:[^)'"\s]{0,30}|base64,/gi)) bad.push(`${f}: ${m[0]}`);
    for (const m of css.matchAll(/url\(\s*['"]?([^'")]*)['"]?\s*\)/g)) {
      const u = m[1];
      const ok = u.startsWith('/v2/assets/') && names.has(u.slice('/v2/assets/'.length));
      if (!ok) bad.push(`${f}: url(${u.slice(0, 60)})`);
    }
  }
  assert.deepEqual(bad, []);
});

// ── ⑥ 每个素材都有人用(X20)─────────────────────────────────────────────────

test('判定层:引用认得出完整文件名与不带扩展名两种写法;注释里提到的、名字只是前后缀的都不算', () => {
  const t = (src: string) => [stripComments(src)];
  assert.ok(isReferenced('27a43.svg', t('<Img src="27a43.svg" />')), '完整文件名');
  assert.ok(isReferenced('7da09.svg', t("const icons = [['提款', '7da09']]; <Img src={`${icon}.svg`} />")), '不带扩展名的字面量(按 ${icon}.svg 拼名)');
  assert.ok(isReferenced('slots.svg', t("url('/v2/assets/slots.svg')")), 'CSS url()');
  assert.ok(!isReferenced('b3f65.webp', t('/** 设计稿那张(`b3f65.webp`)不再用 */ const a = 1;')), '块注释里的不算');
  assert.ok(!isReferenced('b3f65.webp', t('const a = 1; // 原来是 b3f65.webp')), '行注释里的不算');
  assert.ok(!isReferenced('7da09.svg', t('<Img src="x7da09.svg" /> <Img src="7da09.svg.bak" />')), '只是前后缀的不算');
  assert.ok(!isReferenced('7da09.svg', t("const k = '7da09x';")), '字面量不是整个名字的不算');
  assert.ok(isReferenced('a.svg', t("const u = 'https://x.y/a.svg';")), '`https://` 不被当成行注释');
  assert.deepEqual(referencedNames(t("<Img src=\"27a43.svg\" /> ['x', '7da09'] /* 'b3f65' c.webp */")), { full: ['27a43.svg'], bare: ['7da09'] });
});

const surfaceFiles = repoFiles(/^src\/(?:components\/v2|app\/v2|lib\/v2)\/.*\.(?:ts|tsx|css)$/);
const surfaceTexts = surfaceFiles.map((f) => stripComments(readFileSync(f, 'utf8')));

test('引用扫描面:V2_SRC_ROOTS 三个目录都扫到了;扫描面外的 src 文件不许引用 /v2/assets', () => {
  assert.deepEqual(V2_SRC_ROOTS, ['src/components/v2', 'src/app/v2', 'src/lib/v2'], '扫描面改了:同步上面 surfaceFiles 的正则');
  for (const r of V2_SRC_ROOTS) assert.ok(surfaceFiles.some((f) => f.startsWith(`${r}/`)), `${r} 一个文件都没扫到`);
  assert.ok(surfaceFiles.includes('src/components/v2/pages/me/MePage.tsx') && surfaceFiles.includes('src/components/v2/w2.css'), '扫描面塌了');
  const outside = repoFiles(/^src\/.*\.(?:ts|tsx|css|js|jsx|mjs)$/).filter((f) => !V2_SRC_ROOTS.some((r) => f.startsWith(`${r}/`)) && readFileSync(f, 'utf8').includes('v2/assets'));
  assert.deepEqual(outside, [], '这些文件在扫描面外引用了 /v2/assets —— 把它们的目录加进 scripts/v2-assets.mjs 的 V2_SRC_ROOTS');
});

test('public/v2/assets:每个素材都在 /v2 源码里被引用,或登记在 KEEP_UNREFERENCED 并写明原因', () => {
  const kept = new Set(KEEP_UNREFERENCED.map((k) => k.name));
  const orphan = entries.map((e) => e.name).filter((n) => !kept.has(n) && !isReferenced(n, surfaceTexts));
  assert.deepEqual(orphan, [], '这些素材在 src 的 /v2 扫描面里没有引用(完整文件名、不带扩展名两种写法都查过):没人用就加进 scripts/v2-assets.mjs 的 EXCLUDE 并重跑 npm run v2:assets;要留就登记进 KEEP_UNREFERENCED 写明原因');
});

test('KEEP_UNREFERENCED 自清洁:登记的都还在目录里、确实没人引用、写了原因、没被排除表排掉', () => {
  const names = new Set(entries.map((e) => e.name));
  for (const k of KEEP_UNREFERENCED) {
    assert.ok(names.has(k.name), `${k.name} 登记了「留着」但目录里没有 —— 把登记删掉`);
    assert.ok(!isReferenced(k.name, surfaceTexts), `${k.name} 已经有人引用了 —— 把 KEEP_UNREFERENCED 里这一条删掉`);
    assert.ok(k.why.length >= 10, `${k.name} 没写为什么留`);
    assert.ok(!EXCLUDE.some((x) => x.re.test(k.name)), `${k.name} 既登记「留着」又在排除表里`);
  }
  assert.equal(new Set(KEEP_UNREFERENCED.map((k) => k.name)).size, KEEP_UNREFERENCED.length, 'KEEP_UNREFERENCED 有重名');
});

test('反方向:/v2 源码里写明的素材名都在 public/v2/assets 里(删错一个在用的会红)', () => {
  const names = new Set(entries.map((e) => e.name));
  const { full, bare } = referencedNames(surfaceTexts);
  assert.ok(full.length >= 50 && bare.length >= 5, `只认出 ${full.length} 个完整文件名、${bare.length} 个不带扩展名的 —— 认法塌了`);
  const missingFull = full.filter((n) => !names.has(n));
  const missingBare = bare.filter((b) => !names.has(`${b}.svg`) && !names.has(`${b}.webp`));
  assert.deepEqual(missingFull, [], '/v2 源码引用了这些文件,但 public/v2/assets 里没有(会裂图)');
  assert.deepEqual(missingBare, [], '/v2 源码里这些五位十六进制字面量像素材名(按 ${x}.svg / ${x}.webp 拼),但目录里既没有 .svg 也没有 .webp');
});
