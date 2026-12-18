import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';

// 守卫:公共扫描面必须看得见**非 ASCII 路径**的文件。
//
// 背景(2026-09-07):`git ls-files` 默认把非 ASCII 路径转义成
//     "docs/campaigns/2026-09-07-\346\214\211\345\275\242\346\200\201.../plan.md"
// 带引号、八进制。这种字符串过不了调用方的 pattern,也过不了 `existsSync`,
// 于是被**静静滤掉** —— 守卫不红,只是少扫。实测当时挖空了 336 个文件
// (docs 331 · design-system 5),而两处全仓守卫(`retiredMechanisms` / `docFacts`)
// 要守的战役文档、盘点文档、`docs/法币充值/` 恰好全是中文名。
//
// 修法是 `scanFiles.ts` 里两条 `git ls-files` 都带 `-z`。这个文件钉住它别被改回去。
//
// **两条调用各钉一条,不合并**(纪律 ②⁷):合成一条「至少有一个非 ASCII 路径」的话,
// 只把 untracked 那条的 `-z` 去掉照样绿 —— 而那正是「新加的中文名文件看不见」的形态。

const ROOT = join(__dirname, '..');

test('扫描面:前置断言 —— 集合没有塌', () => {
  const all = repoFiles(/./);
  // 防空转:扫描面塌了(git 不可用 / 切分写错)时,下面两条会因为「什么都没有」而恒真
  assert.ok(all.length > 1000, `扫描面只有 ${all.length} 个文件,疑似塌了`);
});

test('扫描面 ①:已跟踪的非 ASCII 路径必须可见(去掉 tracked 那条的 -z 会红)', () => {
  const all = repoFiles(/./);
  const nonAscii = all.filter((f) => /[^\x00-\x7F]/.test(f));
  assert.ok(
    nonAscii.length >= 50,
    `扫描面里只有 ${nonAscii.length} 个非 ASCII 路径 —— ` +
      '`git ls-files` 的 `-z` 大概被去掉了,中文名文件正在被静静滤掉',
  );
  // 转义形态的直接特征:整条路径被引号包起来
  const quoted = all.filter((f) => f.startsWith('"'));
  assert.equal(quoted.length, 0, `扫描面里有 ${quoted.length} 条引号开头的转义路径:${quoted.slice(0, 3).join(' , ')}`);
  // 返回的必须是磁盘上真存在的路径(转义串会在这里失败)
  for (const f of nonAscii.slice(0, 3)) {
    assert.ok(existsSync(join(ROOT, f)), `扫描面返回了一条磁盘上不存在的路径:${f}`);
  }
});

test('扫描面 ②:未跟踪的非 ASCII 路径必须可见(去掉 untracked 那条的 -z 会红)', () => {
  // 不依赖「此刻仓库里恰好有未跟踪的中文名文件」—— 那是会变的环境状态。
  // 自己造一个探针,用完即删。
  const probe = '.tmp-扫描面探针-scanFiles.test.md';
  const abs = join(ROOT, probe);
  assert.ok(!existsSync(abs), `探针文件已存在,可能是上一轮没清理干净:${probe}`);
  writeFileSync(abs, '扫描面守卫的临时探针,正常情况下不会留在仓库里。\n');
  try {
    const all = repoFiles(/./);
    assert.ok(
      all.includes(probe),
      `未跟踪的中文名文件没进扫描面:${probe} —— ` +
        '`ls-files --others` 那条的 `-z` 大概被去掉了,新加的中文名文件将不会被任何全仓守卫扫到',
    );
  } finally {
    rmSync(abs, { force: true });
  }
});
