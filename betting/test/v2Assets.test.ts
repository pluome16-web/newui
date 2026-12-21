import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import { EXCLUDE, KNOWN_DUPLICATES } from '../scripts/v2-assets.mjs';

// /v2 素材目录守卫(战役「新玩家前端 /v2 接入」T01b)。素材由 `scripts/v2-assets.mjs` 从设计稿拆出来。
//   ① 无内容重复(sha256)—— 设计稿里本来就有 5 对同内容不同名(模板与演示脚本各按一个名字引用),
//      登记在脚本的 KNOWN_DUPLICATES;**表外**的重复必红,表里的每一对必须仍是重复(自清洁)。
//   ② 单文件不超过阈值 300 KiB —— 落地时最大的是 hero.webp 250.8 KiB(256,868 B);
//      阈值留约 20% 余量。超过它的多半是没压缩的位图或塞进来的字体,应该先压再落地。
//   ③ 产物 CSS 里没有 `data:` / base64 串;`url()` 只许指向本目录里真实存在的文件。
//   ④ 排除表(牌照 / 合作方标志 / 演示二维码,待 PO 定)里的文件确实不在目录里。
//   ⑤ SVG 里没有脚本 / 事件属性 / 外链(它们以本站同源身份被打开)。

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
  for (const n of ['hero.webp', 'promo0.webp', '26995.webp', 'mypartner.svg']) assert.ok(!hit(n), n);
});

test('判定层:SVG 不安全内容认得出来', () => {
  assert.ok(SVG_UNSAFE.test('<svg><script>alert(1)</script></svg>'));
  assert.ok(SVG_UNSAFE.test('<svg onload="x()"></svg>'));
  assert.ok(SVG_UNSAFE.test('<svg><a href="https://x.y">'));
  assert.ok(!SVG_UNSAFE.test('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="#a"/></svg>'));
});

// ── 真实产物 ────────────────────────────────────────────────────────────────

const entries = readDir(DIR);

test('扫描面:public/v2/assets 不是空的,且含代表性素材', () => {
  assert.ok(entries.length >= 200, `只扫到 ${entries.length} 个素材(落地时 228 个)—— 目录塌了或脚本没跑`);
  for (const n of ['hero.webp', 'logo.webp', 'games.svg', 'f89d8.svg']) assert.ok(entries.some((e) => e.name === n), `${n} 不在目录里`);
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
