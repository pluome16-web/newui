#!/usr/bin/env node
// CHANGELOG 按体积滚动切片(战役「开发速度优化」T05 · 裁决 D-152)。
//
// 为什么切:`docs/CHANGELOG.md` 每次迭代追加一条,2026-09-13 已长到 2,096,072 字节,
// 离「被跟踪文件不许超 2MB」只差约 1KB;`docs/` 单文件又有 300 KiB 棘轮(`test/docsEvidenceSize.test.ts`)。
// 按月拆每片都超 300 KiB,所以按体积切:**从最底下(最早)往上顺序装,一片装到约 250 KiB 就开新片**。
//
// 产出的形状:
//   docs/CHANGELOG.md          —— 分片索引 + 「新条目」收件区(跑完之后收件区是空的)
//   docs/changelog/<起>--<止>.md —— 分片,片内条目顺序与原文件一致(倒序,最新在上)
//
// 为什么新条目仍写在 `docs/CHANGELOG.md`(而不是直接写进最新那一片):
//   ① `CLAUDE.md` 与各处规矩写的都是「每次迭代往 `docs/CHANGELOG.md` 追加一条」,本脚本不改那条约定;
//   ② 分片文件名带日期,直接往片里写会逼着文件改名,并行分支一改名就互相冲突;
//   ③ 合并时 master 上的 CHANGELOG 往往又被追加过,收件区让「在最新 master 上重跑」只有一条路径。
//
// 三条口径(改之前先读):
//   ① **只按位置切,不按日期重排**。原文件里有 58 处日期倒挂、还有写在模板下面的条目 ——
//      那是记录本身的样子,脚本不替人改顺序;分片文件名取片内**最早 / 最晚**日期,如实反映。
//   ② **结果只由内容决定**:同样的条目序列,跑多少次都切出逐字节相同的文件(不读时间、不读环境)。
//      从底往上装,所以往顶上加新条目只影响最新那一片,更早的分片不动。
//   ③ **搬运无损是写之前断言的**:所有输出分片去掉片头后首尾相接,必须逐字节等于输入的条目序列,
//      不等就不写任何文件。
//
// 用法:
//   node scripts/changelog-slice.mjs                  # 收件区里的新条目收进分片、重排索引
//   node scripts/changelog-slice.mjs --check          # 只检查:需要改动则退出 1,不写文件
//   node scripts/changelog-slice.mjs --from-monolith  # docs/CHANGELOG.md 是整份旧格式时重建
//                                                     # (会丢弃 docs/changelog/ 下已有分片 —— 旧格式已含全部条目)

import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync, unlinkSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CHANGELOG = 'docs/CHANGELOG.md';
export const SLICE_DIR = 'docs/changelog';
/** 一片的条目正文到这个字节数就开新片(250 KiB)。 */
export const TARGET_BYTES = 250 * 1024;
/** 收件区超过它,结构守卫就红着让人跑本脚本 —— 赶在 300 KiB 的体积棘轮之前。 */
export const INBOX_LIMIT_BYTES = 250 * 1024;

export const TITLE = '# CHANGELOG · 迭代历史(倒序)';
export const INDEX_BEGIN = '<!-- AUTO:changelog-index 由 scripts/changelog-slice.mjs 生成,勿手改 -->';
export const INDEX_END = '<!-- /AUTO:changelog-index -->';
export const INBOX_MARK = '<!-- 新条目插在这一行下面(最新在上);scripts/changelog-slice.mjs 以这一行为界 -->';

const bytes = (s) => Buffer.byteLength(s, 'utf8');
const isFence = (line) => /^\s*```/.test(line);

/**
 * 把一段 markdown 按 `## ` 标题切成条目。围栏(```)里的 `## ` 不算(模板条目里就有一行)。
 * 返回 { head: 第一个条目之前的全部文本, entries: 每条从 `## ` 行起到下一条之前(含尾随空行) }。
 * head + entries.join('') === text,逐字节。
 */
export function splitEntries(text) {
  const lines = text.split(/(?<=\n)/);
  let inFence = false;
  let head = '';
  const entries = [];
  for (const line of lines) {
    const starts = !inFence && line.startsWith('## ');
    if (isFence(line)) inFence = !inFence;
    if (starts) entries.push(line);
    else if (entries.length) entries[entries.length - 1] += line;
    else head += line;
  }
  return { head, entries };
}

/** 条目标题里的日期(`2026-09-13` / `2026-07` / `~2026-06`);没有返回 null。 */
export function entryDate(entry) {
  const m = /^##\s+~?(\d{4}-\d{2}(?:-\d{2})?)/.exec(entry);
  return m ? m[1] : null;
}

/**
 * 从底往上装:entries 是文件顺序(最新在上),返回分片数组,**最新那片在前**,片内仍是文件顺序。
 * 一片非空且再装一条会超过 target 时关片;单条就超过 target 的条目独占一片(不拆条目)。
 */
export function sliceEntries(entries, target = TARGET_BYTES) {
  const slices = [];
  let cur = [];
  let size = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    const b = bytes(entries[i]);
    if (cur.length && size + b > target) {
      slices.push(cur);
      cur = [];
      size = 0;
    }
    cur.unshift(entries[i]);
    size += b;
  }
  if (cur.length) slices.push(cur);
  return slices.reverse();
}

/** 分片名:片内最早日期 -- 最晚日期(同年时止日期省掉年份)。没有任何日期的片叫 undated。 */
export function rangeName(entries) {
  const dates = entries.map(entryDate).filter(Boolean).sort();
  if (!dates.length) return 'undated';
  const lo = dates[0];
  const hi = dates[dates.length - 1];
  const hiShort = hi.slice(0, 4) === lo.slice(0, 4) ? hi.slice(5) : hi;
  return `${lo}--${hiShort}`;
}

/** 给分片起名:从最早那片开始占名字,重名的后来者加 -2、-3(更早的分片名字不因新片而变)。 */
export function nameSlices(slices) {
  const names = new Array(slices.length);
  const taken = new Set();
  for (let i = slices.length - 1; i >= 0; i--) {
    const base = rangeName(slices[i]);
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
    taken.add(name);
    names[i] = name;
  }
  return names;
}

export function sliceHead(name) {
  return `# CHANGELOG 分片 · ${name}\n\n` +
    '> 由 scripts/changelog-slice.mjs 按体积切出(约 250 KiB 一片),条目顺序与原文件一致、最新在上。\n' +
    '> **新条目不要写在这里**,写进 docs/CHANGELOG.md 的收件区。\n\n';
}

const kib = (n) => (n / 1024).toFixed(1);

export function renderIndex(names, slices) {
  const total = slices.reduce((n, s) => n + s.length, 0);
  const rows = names.map((name, i) =>
    `| [${name}](changelog/${name}.md) | ${slices[i].length} | ${kib(bytes(slices[i].join('')))} |`);
  return [
    TITLE,
    '',
    '> **写新条目**:照旧写在本文件 —— 插在文末那一行 HTML 注释的**正下方**,最新在上。',
    '> **历史条目**在 `docs/changelog/`,按体积切片(约 250 KiB 一片),文件名是片内条目的最早 / 最晚日期;',
    '> 条目顺序与原来那份整文件一致,所以同一片的日期范围可能交叠(原文件里就有倒挂与写在模板下方的条目)。',
    '> **收进分片**:跑 `node scripts/changelog-slice.mjs` —— 把收件区的条目收进分片、重排索引;',
    '> 结果只由内容决定,可以反复跑。收件区超过 250 KiB 时 `test/changelogSlices.test.ts` 会红着提醒。',
    '',
    INDEX_BEGIN,
    `共 ${slices.length} 片 · ${total} 条(最新在上)`,
    '',
    '| 分片 | 条目数 | 体积(KiB) |',
    '|---|---|---|',
    ...rows,
    INDEX_END,
    '',
    INBOX_MARK,
    '',
  ].join('\n');
}

/**
 * 读新格式的 `docs/CHANGELOG.md`:返回索引里的分片名(按索引顺序,最新在前)与收件区条目。
 * 条目写在收件标记上方、或收件区里夹着不是条目的文字 → 抛错,不猜。
 */
export function parseIndexFile(text) {
  const at = text.indexOf(INBOX_MARK);
  const b = text.indexOf(INDEX_BEGIN);
  const e = text.indexOf(INDEX_END);
  if (at < 0 || b < 0 || e < b) throw new Error(`${CHANGELOG} 缺少索引块或收件标记 —— 不是本脚本生成的格式`);
  const above = text.slice(0, at);
  const stray = splitEntries(above).entries;
  if (stray.length) {
    throw new Error(`${CHANGELOG} 收件标记上方有 ${stray.length} 条条目(第一条:${stray[0].split('\n')[0].slice(0, 60)})` +
      ' —— 把它们挪到文末那行 HTML 注释的正下方再跑');
  }
  const names = [...text.slice(b, e).matchAll(/^\| \[([^\]]+)\]\(changelog\/\1\.md\) \|/gm)].map((m) => m[1]);
  const inbox = splitEntries(text.slice(at + INBOX_MARK.length));
  if (inbox.head.trim()) {
    throw new Error(`${CHANGELOG} 收件区里有不属于任何条目的文字:「${inbox.head.trim().slice(0, 60)}」—— 条目要以「## 」开头`);
  }
  return { names, inbox: inbox.entries };
}

/** 收件区条目收进分片前补齐分隔:每条以空行结尾,免得和下一条粘在一起。 */
function normalizeInbox(entries) {
  return entries.map((x) => x.replace(/\s*$/, '\n\n'));
}

/**
 * 纯函数:给定 CHANGELOG 原文与现有分片(名 → 原文),算出应有的全部文件。
 * 返回 { changelog, slices: [{ name, text }](最新在前), entries }。
 */
export function plan(changelogText, sliceTexts, { fromMonolith = false, target = TARGET_BYTES } = {}) {
  const indexed = changelogText.includes(INDEX_BEGIN);
  let entries;
  if (!indexed) {
    if (Object.keys(sliceTexts).length && !fromMonolith) {
      throw new Error(`${CHANGELOG} 是整份旧格式,而 ${SLICE_DIR}/ 下已有分片 —— 直接跑会重复收录。` +
        '旧格式已含全部条目时加 --from-monolith(丢弃已有分片后重建)');
    }
    const { head, entries: all } = splitEntries(changelogText);
    if (head.trim() !== TITLE) throw new Error(`${CHANGELOG} 第一条条目之前不是标题行,认不出格式:「${head.trim().slice(0, 60)}」`);
    entries = all;
  } else {
    if (fromMonolith) throw new Error(`${CHANGELOG} 已是索引格式,不能 --from-monolith`);
    const { names, inbox } = parseIndexFile(changelogText);
    const onDisk = Object.keys(sliceTexts).sort();
    const listed = [...names].sort();
    if (JSON.stringify(onDisk) !== JSON.stringify(listed)) {
      throw new Error(`索引里的分片与 ${SLICE_DIR}/ 下的文件对不上 —— 索引:${listed.join(', ')};磁盘:${onDisk.join(', ')}`);
    }
    entries = [...normalizeInbox(inbox)];
    for (const name of names) {
      const { head, entries: es } = splitEntries(sliceTexts[name]);
      if (!head.startsWith('# CHANGELOG 分片')) throw new Error(`${SLICE_DIR}/${name}.md 片头认不出来`);
      if (!es.length) throw new Error(`${SLICE_DIR}/${name}.md 里一条条目都没有`);
      entries.push(...es);
    }
  }

  const slices = sliceEntries(entries, target);
  const names = nameSlices(slices);
  // 口径 ③:搬运无损,写之前断言。
  const joined = slices.map((s) => s.join('')).join('');
  if (joined !== entries.join('')) throw new Error('切片后首尾相接与输入条目序列不一致 —— 不写任何文件');
  if (!indexed && TITLE + '\n\n' + joined !== changelogText) {
    throw new Error('旧格式:标题 + 分片正文 与原文件不逐字节相等 —— 不写任何文件');
  }
  return {
    changelog: renderIndex(names, slices),
    slices: slices.map((s, i) => ({ name: names[i], text: sliceHead(names[i]) + s.join('') })),
    entries,
  };
}

/** IO:读仓库里现有的 CHANGELOG 与分片。 */
export function readInputs(root) {
  const changelogText = readFileSync(join(root, CHANGELOG), 'utf8');
  const dir = join(root, SLICE_DIR);
  const sliceTexts = {};
  if (existsSync(dir)) {
    for (const f of readdirSync(dir).sort()) {
      if (!f.endsWith('.md')) throw new Error(`${SLICE_DIR}/ 下有非分片文件:${f}`);
      sliceTexts[f.slice(0, -3)] = readFileSync(join(dir, f), 'utf8');
    }
  }
  return { changelogText, sliceTexts };
}

/**
 * 给读 CHANGELOG 内容的守卫用:全部条目按文件顺序(收件区 → 各分片,最新在上)首尾相接。
 * 旧的整文件格式也认(合并窗口里 master 上可能还是旧格式)。
 */
export function changelogEntries(root) {
  const { changelogText, sliceTexts } = readInputs(root);
  if (!changelogText.includes(INDEX_BEGIN)) return splitEntries(changelogText).entries;
  const { names, inbox } = parseIndexFile(changelogText);
  const out = [...inbox];
  for (const name of names) {
    const t = sliceTexts[name];
    if (t === undefined) throw new Error(`索引里的分片 ${SLICE_DIR}/${name}.md 不存在`);
    out.push(...splitEntries(t).entries);
  }
  return out;
}

export const changelogText = (root) => changelogEntries(root).join('');

function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const args = new Set(process.argv.slice(2));
  const check = args.has('--check');
  const fromMonolith = args.has('--from-monolith');
  const { changelogText: cl, sliceTexts } = readInputs(root);
  const out = plan(cl, fromMonolith ? {} : sliceTexts, { fromMonolith });

  const want = new Map([[CHANGELOG, out.changelog], ...out.slices.map((s) => [`${SLICE_DIR}/${s.name}.md`, s.text])]);
  const have = new Map([[CHANGELOG, cl], ...Object.entries(sliceTexts).map(([n, t]) => [`${SLICE_DIR}/${n}.md`, t])]);
  const changed = [...want].filter(([p, t]) => have.get(p) !== t).map(([p]) => p);
  const removed = [...have.keys()].filter((p) => !want.has(p));

  const summary = `${out.slices.length} 片 · ${out.entries.length} 条 · 最大一片 ` +
    `${kib(Math.max(...out.slices.map((s) => bytes(s.text))))} KiB`;
  if (check) {
    if (!changed.length && !removed.length) { console.log(`CHANGELOG 分片已是最新:${summary}`); process.exit(0); }
    console.error(`CHANGELOG 分片需要重排(跑 node scripts/changelog-slice.mjs):改 ${changed.length} 个 · 删 ${removed.length} 个`);
    for (const p of [...changed, ...removed]) console.error(`    ${p}`);
    process.exit(1);
  }
  mkdirSync(join(root, SLICE_DIR), { recursive: true });
  for (const p of changed) writeFileSync(join(root, p), want.get(p));
  for (const p of removed) unlinkSync(join(root, p));
  console.log(`CHANGELOG 分片完成:${summary}(改写 ${changed.length} 个文件 · 删除 ${removed.length} 个)`);
}

function isMain() {
  try { return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; }
}
if (isMain()) main();
