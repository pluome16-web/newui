import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import {
  addedLines, netAddedLines, isChangelogFile, citedPaths, missingFromCommit, CODE_PREFIXES, SKIP_ENV, SKIP_MARK, CHANGELOG,
} from '../scripts/changelog-completeness.mjs';
import { changelogEntries } from '../scripts/changelog-slice.mjs';

const ROOT = new URL('..', import.meta.url).pathname;

// 共享文档提交完整性检查(教训 L-04)的守卫。
//
// 判定口径抽在无 IO 的纯函数里,这里**喂真实形状**跑一遍(纪律 ②ˣ:grep 源码永远证明不了
// 那个符号此刻指的是什么)。「真实形状」不是我编的:下面直接拿仓库里 `docs/CHANGELOG.md`
// 的真文本当输入 —— 它就是这道检查每天要面对的东西。

const HOOK = 'scripts/changelog-completeness.mjs';

test('① 反引号里的代码路径认得出来,散文与通配符认不出来', () => {
  const cited = citedPaths([
    '证据:守卫 `test/providerOnboarding.test.ts`;登记表 `test/providerLandings.ts`。',
    '口径见 `docs/flows.md`(横向引用,不该算)。',
    '`scripts/e2e-*.ts` 是一族文件,不是某个具体文件。',
    '`src/lib/` 是目录。',
    '没有反引号的 src/lib/games.ts 不算。',
  ].join('\n'));
  assert.deepEqual(cited, ['test/providerLandings.ts', 'test/providerOnboarding.test.ts']);
});

test('② 只认代码前缀 —— docs/ 被**有意**排除,理由要写在脚本里', () => {
  // 排除 docs/ 是个取舍,不是漏了:CHANGELOG 条目经常引用一份没跟着这次改的文档,
  // 把它算成违规就是稳定误报,而稳定误报的检查等于没有检查(本仓库为此栽过一次:
  // 部署说明让运维去日志里找一个根本不会出现的 CREATE TABLE)。
  assert.ok(!CODE_PREFIXES.includes('docs/'), 'docs/ 不该进代码前缀表');
  assert.deepEqual(CODE_PREFIXES, ['src/', 'test/', 'scripts/', 'prisma/']);
  const src = readFileSync(HOOK, 'utf8');
  assert.match(src, /故意不含 `docs\/`/, '排除 docs/ 的理由不见了 —— 下一个人会以为是漏了并"补上"');
});

test('③ 判据本身:提到了、存在、却不在本次提交 = 拒;三者缺一 = 过', () => {
  const cited = ['src/lib/a.ts', 'src/lib/gone.ts', 'test/b.test.ts'];
  const exists = (p: string) => p !== 'src/lib/gone.ts'; // gone.ts 已被删/从没有过
  // 只暂存了 a.ts:b.test.ts 存在却没跟上 → 拒;gone.ts 不存在 → 按口径②不算
  assert.deepEqual(missingFromCommit(cited, ['src/lib/a.ts', CHANGELOG], exists), ['test/b.test.ts']);
  // 都暂存了 → 过
  assert.deepEqual(missingFromCommit(cited, ['src/lib/a.ts', 'test/b.test.ts', CHANGELOG], exists), []);
});

test('④ 喂真实的 CHANGELOG 文本:能从中取出真实存在的代码路径(前置断言防空转)', () => {
  // 前置断言:取不到路径时必须红,而不是"零违规"式通过 —— 守卫空转是本项目的老陷阱。
  //
  // ⚠️ 失败信息只许陈述测到了什么,不许推断原因(2026-09-09,L-64)。这条红过一次,当时的报错写着
  // 「提取口径多半失效了」—— 而提取口径好好的:真实原因是最上面新加了一条 67 行的条目,
  // 把原本在窗口里的 4 个路径挤了出去(26 → 9)。照那句报错去查 `citedPaths`,查的是一个不存在的故障。
  // 与 L-39(前置断言写成等号、主守卫红时它跟着红)同一形态:**前置断言的失败信息把人引去查错地方**。
  // 阈值(10)与窗口(400 行)是不是合理是另一个问题,归 PO;这里只管报错说的是不是实话。
  // 2026-09-13 起 CHANGELOG 按体积切片:最新的条目在收件区(`docs/CHANGELOG.md` 文末)或最新那一片的顶上,
  // 读 `docs/CHANGELOG.md` 的前 400 行只会读到索引。经切片脚本的读侧按「最新在上」取。
  const entries = changelogEntries(ROOT);
  assert.ok(entries.length >= 700,
    `CHANGELOG 只读到 ${entries.length} 条条目(门槛 700)—— 读侧没拿到全部分片,下面的窗口取的就不是最新条目`);
  const real = entries.join('').split('\n').slice(0, 400).join('\n');
  const cited = citedPaths(real);
  assert.ok(cited.length >= 10,
    `CHANGELOG 前 400 行里只有 ${cited.length} 个反引号代码路径(门槛 10)。` +
    `这条是前置断言,防的是提取口径空转 —— 它红不代表提取口径坏了。` +
    `常见真实原因:最近几条条目写得长、或只写业务叙事没写落点,把路径挤出了窗口。` +
    `先看最上面几条条目引了几个路径,再怀疑 citedPaths。` +
    (cited.length === 0 ? `(这次是一个都没取到 —— 这种情况下提取口径本身也在嫌疑之列,看 ① 还红不红。)` : ''));
  const alive = cited.filter((p) => existsSync(p));
  assert.ok(alive.length >= 5,
    `取到的 ${cited.length} 个路径里只有 ${alive.length} 个此刻真实存在(门槛 5)。` +
    `这条是前置断言,它红不代表提取口径坏了 —— CHANGELOG 是历史,引的文件后来被删/改名是常态;` +
    `先看取到的是哪些路径、它们去了哪,再怀疑 citedPaths。`);
});

test('⑤ 新增行只取 `+`,不把 diff 的文件头当内容', () => {
  const diff = ['+++ b/docs/CHANGELOG.md', '@@ -1 +1,2 @@', '+改了 `src/lib/x.ts`', '-删掉的行 `src/lib/y.ts`', ' 上下文 `src/lib/z.ts`'].join('\n');
  assert.deepEqual(citedPaths(addedLines(diff).join('\n')), ['src/lib/x.ts']);
});

test('⑥ 逃生口:要显式写,且留痕是脚本自己加的(不靠人记得)', () => {
  const src = readFileSync(HOOK, 'utf8');
  assert.equal(SKIP_ENV, 'SKIP_CHANGELOG_CHECK');
  assert.equal(SKIP_MARK, '[skip-changelog-check]');
  // 钉「真的会写进提交说明」,不是「文件里出现过这个字符串」——
  // 后者在删掉 appendFileSync 那一行之后照样绿(声明常量处还留着同名字符串)。
  assert.match(src, /appendFileSync\(msgFile,[^)]*SKIP_MARK/,
    '逃生口不再往提交说明里写留痕 —— 那就退回到"靠人记得在说明里写一句"');
});

test('⑧ 切片之后:分片也算 CHANGELOG;搬运的行相抵,真正新写的段落抵不掉', () => {
  assert.ok(isChangelogFile(CHANGELOG));
  assert.ok(isChangelogFile('docs/changelog/2026-09-12--09-13.md'), '分片没被当成 CHANGELOG —— 写进分片的段落会整段逃过检查');
  assert.ok(!isChangelogFile('docs/changelog-notes.md'));
  assert.ok(!isChangelogFile('docs/flows.md'));

  // 一次「收件 + 顺手写了一条新条目」的提交:历史条目从 CHANGELOG.md 搬进分片(两边各一次),
  // 另有一行新写的。只有新写的那一行该被取出来。
  const diff = [
    '+++ b/docs/changelog/2026-09-12--09-13.md',
    '+## 2026-09-12 · 旧条目',
    '+改了 `src/lib/old.ts`',
    '+++ b/docs/CHANGELOG.md',
    '-## 2026-09-12 · 旧条目',
    '-改了 `src/lib/old.ts`',
    '+新写的 `src/lib/new.ts`',
  ].join('\n');
  assert.deepEqual(citedPaths(netAddedLines(diff).join('\n')), ['src/lib/new.ts']);
  // 对照:不抵的话,搬运的历史路径会被当成本次新写的 —— 那正是重排提交必然被拒的形态。
  assert.deepEqual(citedPaths(addedLines(diff).join('\n')), ['src/lib/new.ts', 'src/lib/old.ts']);
});

// ⑦「怎么装写进了交接文档」已并进 test/handover.test.ts G1-02 / G1-03(2026-09-11 T09)。
