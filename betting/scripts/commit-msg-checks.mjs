#!/usr/bin/env node
// commit-msg 钩子的**统一入口**:一次安装,装上全部提交前置检查(2026-09-05,task-21)。
//
// 为什么要有这一层:第一道检查(L-04,`changelog-completeness.mjs`)装的时候是直接
// `ln -sf` 到 `.git/hooks/commit-msg`。第二道(L-16,`staged-imports-resolve.mjs`)来了之后,
// 要么再教人「记得再装一个」—— 而 git 一个钩子名只认一个文件,根本装不下第二个;
// 要么就在这里排队。**装钩子本来就是每个 clone 手动一次的动作**(交接文档 §3),
// 这一层保证「装一次」永远等于「装全部」,以后加第三道只改这个文件,安装命令一个字不变。
//
// 两道检查各自仍可单独 `node scripts/<名字>.mjs` 跑(`npm run check:changelog` / `npm run check:imports`),
// 逃生口也各自独立(`SKIP_CHANGELOG_CHECK=1` / `SKIP_IMPORT_CHECK=1`),留痕各写各的。
//
// **两道都跑完再判**,不在第一道红时就停:一次提交同时踩两个坑时,人应当一次看到全部原因,
// 而不是修一个、再提交、再红一个。任一非 0 即拒。
//
// 安装(仓库根目录,每台机器、每个 clone 各一次):
//   ln -sf ../../scripts/commit-msg-checks.mjs .git/hooks/commit-msg
//   chmod +x scripts/commit-msg-checks.mjs
// 经软链调起时 argv[1] 是软链名,所以这里**不做** `argv[1].endsWith(...)` 的主模块判定 —— 本文件不被任何人 import,直接跑。

import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const CHECKS = ['changelog-completeness.mjs', 'staged-imports-resolve.mjs'];

const here = path.dirname(realpathSync(fileURLToPath(import.meta.url)));
const msgFile = process.argv[2];
let failed = 0;
for (const name of CHECKS) {
  const args = [path.join(here, name)];
  if (msgFile) args.push(msgFile);
  const r = spawnSync(process.execPath, args, { stdio: 'inherit', env: process.env });
  if (r.status !== 0) failed += 1;
}
if (failed > 0) {
  console.error(`✗ 提交前置检查:${failed}/${CHECKS.length} 道未通过,提交被拒(原因见上)`);
  process.exit(1);
}
