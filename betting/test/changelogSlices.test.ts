import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  plan, readInputs, parseIndexFile, splitEntries, sliceEntries, nameSlices, rangeName, changelogEntries,
  CHANGELOG, SLICE_DIR, TITLE, INBOX_MARK, INBOX_LIMIT_BYTES, TARGET_BYTES,
} from '../scripts/changelog-slice.mjs';

// CHANGELOG 按体积切片(2026-09-13,战役「开发速度优化」T05 · D-152)的守卫。
//
// 这里守三件事:① 索引与磁盘上的分片对得上(两个方向);② 收件区在撞上 300 KiB 体积棘轮之前先红,
// 而且报错说得出该跑哪条命令;③ 切片口径本身 —— 搬运无损、结果只由内容决定、跑第二遍不再变。
// ③ 喂的是仓库里真实的条目(纪律 ②ˣ),不是编的小样本。

const ROOT = new URL('..', import.meta.url).pathname;
const bytes = (s: string) => Buffer.byteLength(s, 'utf8');

test('① 索引列的分片与 docs/changelog/ 下的文件一一对应,收件标记上方没有条目', () => {
  const { changelogText } = readInputs(ROOT);
  const { names } = parseIndexFile(changelogText); // 条目写在标记上方时这里就抛错,错误里说挪到哪
  assert.ok(names.length >= 2, `索引里只认出 ${names.length} 个分片 —— 索引表的格式变了,下面的对照会空转`);
  const onDisk = readdirSync(join(ROOT, SLICE_DIR)).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3));
  const notOnDisk = names.filter((n) => !onDisk.includes(n));
  const notListed = onDisk.filter((n) => !names.includes(n));
  assert.deepEqual(notOnDisk, [], `索引里列了、磁盘上没有的分片:${notOnDisk.join(', ')}`);
  assert.deepEqual(notListed, [], `磁盘上有、索引里没列的分片(读 CHANGELOG 的守卫会漏扫它):${notListed.join(', ')}`);
});

test('② 收件区超过 250 KiB 就红,并说出该跑的命令(赶在 300 KiB 棘轮之前)', () => {
  const { changelogText } = readInputs(ROOT);
  const { inbox } = parseIndexFile(changelogText);
  const size = bytes(inbox.join(''));
  assert.ok(size <= INBOX_LIMIT_BYTES,
    `${CHANGELOG} 收件区已有 ${inbox.length} 条、${Math.round(size / 1024)} KiB —— ` +
    '跑 `node scripts/changelog-slice.mjs` 把它们收进分片(结果只由内容决定,可以反复跑)');
});

test('③ 真实条目:搬运无损 · 两次结果逐字节相同 · 对产出再跑一遍不再变', () => {
  const { changelogText, sliceTexts } = readInputs(ROOT);
  const a = plan(changelogText, sliceTexts);
  assert.ok(a.entries.length >= 700, `只读到 ${a.entries.length} 条条目 —— 读侧没拿到全部分片,下面的断言会空转`);
  assert.equal(a.slices.map((s) => splitEntries(s.text).entries.join('')).join(''), a.entries.join(''), '分片首尾相接不等于输入条目');
  assert.equal(changelogEntries(ROOT).length, a.entries.length, '守卫用的读侧与切片脚本认出的条目数不一致');

  const b = plan(changelogText, sliceTexts);
  assert.deepEqual(b, a, '同样的输入跑两次结果不同 —— 切片不再只由内容决定');

  const again = plan(a.changelog, Object.fromEntries(a.slices.map((s) => [s.name, s.text])));
  assert.equal(again.changelog, a.changelog, '对产出再跑一遍,索引变了');
  assert.deepEqual(again.slices, a.slices, '对产出再跑一遍,分片变了');

  for (const s of a.slices) {
    const body = bytes(splitEntries(s.text).entries.join(''));
    const single = splitEntries(s.text).entries.length === 1;
    assert.ok(body <= TARGET_BYTES || single, `分片 ${s.name} 正文 ${Math.round(body / 1024)} KiB,超过 250 KiB 却不是单条独占`);
  }
});

test('④ 围栏里的「## 」不算条目;月级日期与无日期条目能起名;重名加序号', () => {
  const text = `${TITLE}\n\n## 2026-09-02 · 新\n正文\n\n## 模板\n\`\`\`\n## YYYY-MM-DD · <标题>\n\`\`\`\n\n## ~2026-06 · 旧\n`;
  const { head, entries } = splitEntries(text);
  assert.equal(head, `${TITLE}\n\n`);
  assert.equal(entries.length, 3, '围栏里的 ## 被当成了条目');
  assert.equal(head + entries.join(''), text, 'splitEntries 不是逐字节可逆的');
  assert.equal(rangeName(entries), '2026-06--09-02');
  assert.equal(rangeName(['## 基线\n']), 'undated');
  assert.deepEqual(nameSlices([['## 2026-09-01 · b\n'], ['## 2026-09-01 · a\n']]), ['2026-09-01--09-01-2', '2026-09-01--09-01']);
});

test('⑤ 从底往上装:往顶上加条目只动最新那一片,单条超标独占一片', () => {
  const e = (d: string, n: number) => `## ${d} · x\n${'字'.repeat(n)}\n\n`;
  const old = ['2026-09-07', '2026-09-06', '2026-09-05', '2026-09-04', '2026-09-03', '2026-09-02'].map((d) => e(d, 30));
  const target = bytes(e('2026-09-01', 30)) * 2;
  const before = sliceEntries(old, target);
  const after = sliceEntries([e('2026-09-08', 30), ...old], target);
  assert.ok(before.length >= 3, '夹具切不出三片,下面的对照太弱');
  assert.deepEqual(after.slice(after.length - (before.length - 1)), before.slice(1), '顶上加了一条,更早的分片变了');
  assert.deepEqual(sliceEntries([e('2026-09-02', 10), e('2026-09-01', 999)], target).map((s) => s.length), [1, 1]);
});

test('⑥ 格式不对就抛错,不猜:标记上方写了条目 · 旧格式遇上已有分片 · 收件区夹了散文', () => {
  const a = plan(`${TITLE}\n\n## 2026-09-02 · 新\n正文\n\n## 2026-09-01 · 旧\n正文\n`, {});
  const slices = Object.fromEntries(a.slices.map((s) => [s.name, s.text]));
  assert.throws(() => plan(a.changelog.replace(INBOX_MARK, `## 2026-09-03 · 写错位置\n\n${INBOX_MARK}`), slices), /标记上方/);
  assert.throws(() => plan(`${TITLE}\n\n## 2026-09-02 · 新\n`, slices), /--from-monolith/);
  assert.throws(() => plan(`${a.changelog}随手写的一句\n`, slices), /不属于任何条目/);
  // 收件区的新条目被收进最新那一片,收完收件区是空的
  const b = plan(`${a.changelog}\n## 2026-09-03 · 收件\n正文`, slices);
  assert.equal(parseIndexFile(b.changelog).inbox.length, 0);
  assert.match(b.slices[0].text, /## 2026-09-03 · 收件\n正文\n\n## 2026-09-02 · 新/);
});

test('⑦ 前置:整份旧 CHANGELOG 不再存在,扫描面在分片目录里', () => {
  assert.ok(existsSync(join(ROOT, SLICE_DIR)), `${SLICE_DIR}/ 不存在`);
  const { changelogText } = readInputs(ROOT);
  assert.ok(bytes(changelogText) < 300 * 1024, `${CHANGELOG} 又长到 ${Math.round(bytes(changelogText) / 1024)} KiB`);
});
