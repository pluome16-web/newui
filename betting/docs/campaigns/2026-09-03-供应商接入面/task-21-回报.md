# task-21 · 回报:提交前置守卫 —— 暂存文件的 import 必须能在索引里解析(L-16)

> 执行会话回报,2026-09-05。任务单:`task-21-提交前置守卫-暂存文件的import必须能在索引里解析.md`。
> **交付提交:`7161164c8ceb9d96d2949c341b0b5a56f6994a10`**(本地 master,**未推**)。本回报是紧随其后的第二个提交
> (只含本文件;哈希只能写在它之后的提交里,所以分成两个)。

## 0. 结果一句话

漏 `git add` 新文件的提交(`3082b59` 的形态)现在在 `git commit` 时就被拒,并直接给出要 add 的路径;
L-04 与 L-16 两道检查现在**一条安装命令装全**。顺带查出并修掉一个已存在的缺陷:
**按交接文档原来那条命令装上的 L-04 钩子,一次检查都不会做**(见 §3)。

## 1. 交付物(全部在 `7161164`,`git show --stat` = 7 个文件,新增 3 个)

| 文件 | 状态 | 内容 |
|---|---|---|
| `scripts/staged-imports-resolve.mjs` | 新增 | 纯函数 `extractSpecifiers` / `resolveCandidates` / `missingTargets` + `indexFileList` / `indexContents`(`git cat-file --batch` 一次取回)+ `check()` + `main()`;头部写明「为什么 commit-msg」「不是完整 module resolution、会漏什么」 |
| `scripts/commit-msg-checks.mjs` | 新增 | 统一入口:依次跑 L-04 与 L-16,**两道都跑完再判**,任一非 0 即拒 |
| `test/stagedImportsResolve.test.ts` | 新增 | 14 条(任务单第 2 节第 4 条全部覆盖 + 全仓索引零误拒 + 两个脚本的主模块判定 + 统一入口/文档/npm 入口接线) |
| `scripts/changelog-completeness.mjs` | 修改 | 主模块判定 `argv[1].endsWith(...)` → realpath 比对(§3 的缺陷) |
| `package.json` | 修改 | `check:imports` |
| `docs/handover-deployment.md` | 修改 | §3 安装命令改装统一入口 + 勘误 + 「第二道拦什么」;§4 表加 `check:imports` |
| `docs/CHANGELOG.md` | 修改 | 一条,引用路径写全 |

## 2. 完成判据(第 4 节)逐条证据

证据文件都在 `/private/tmp/claude-501/-Users-luckin-Documents-AI-betting-saas/4f77fecf-5bbc-4cd8-8c24-a34a20bd4099/scratchpad/task-21/`
(会话级目录,可能随会话消失,所以**关键输出行原样抄在下面**)。所有命令都是 `cmd > 文件 2>&1; echo EXIT=$?`。

### 判据 1 · 重放 `3082b59` 的形态必须红 ✅

worktree `git worktree add --detach wt-replay 3082b59^`(HEAD=45b0e65,软链 node_modules),
拷入 `46ca3ec` 版 `clientIp.ts` 与 `clientIpSpec.ts`,只 `git add src/lib/clientIp.ts`。

`criterion1a-unstaged.txt`:
```
✗ 暂存文件 import 可解析检查未通过 —— 提交交的是索引,而下面这些 import 在索引里找不到目标:
  【新增文件没 `git add`】文件在工作树里、不在索引里 —— 本地全绿、干净 checkout 必红(L-16 的形态):
    src/lib/clientIp.ts  →  './clientIpSpec'  (在工作树里找到 src/lib/clientIpSpec.ts,但它没被暂存)
  处理:
    git add src/lib/clientIpSpec.ts
EXIT=1
```
再 `git add src/lib/clientIpSpec.ts` → `criterion1b-staged.txt`:
```
暂存文件 import 可解析检查:通过(2 个暂存代码文件的本地 import 都能在索引里找到)
EXIT=0
```

### 判据 2 · 正常提交不误拒 ✅(三个重放提交:`5bcee75` · `7e08f73` · `18c196d`)

每个都在独立临时 worktree 里 `checkout <c>^` → `checkout <c> -- .` → `git add -A`(临时树里允许)→ 跑脚本:

| 提交 | 暂存的代码文件数 | 结果(`criterion2-<c>.txt`) |
|---|---|---|
| `5bcee75` task-20 供应商卡片「立即同步」+ 周期可配 | 20 | 通过,EXIT=0 |
| `7e08f73` 游戏厅内可以搜游戏了 | 5 | 通过,EXIT=0 |
| `18c196d` T14 客服能答月俸禄 | 8 | 通过,EXIT=0 |

**比三个重放更强的证据**:对 HEAD 索引里**全部** 1147 个被扫文件(3760 个本地 specifier)跑一遍判据,**零误拒**
(`scan-all2.txt`;这一条进了单测 ⑨,以后新写法进来会在那里红)。

### 判据 3 · 主树 typecheck / test / docs:check 绿 ✅

| 项 | 开工前 | 交付后(最终代码) | 文件 |
|---|---|---|---|
| `npm run typecheck` | — | EXIT=0 | `main-typecheck-3.txt` |
| `npm test` | **# tests 3049** / pass 3049 / fail 0 | **# tests 3063** / pass 3063 / fail 0(+14,只多不少) | `baseline-test.txt` / `main-test-final.txt` |
| `npm run docs:check` | — | 通过(91 模型 / 181 路由 / 306 lib),EXIT=0 | `main-docs-check-final.txt` |

另:**对着提交核**(指挥官的方法,我先自己做了一遍)—— 临时 worktree 检出 `7161164`(`untracked=0`):
typecheck EXIT=0(`commit-check-typecheck.txt`),三份相关测试 27/27(`commit-check-focused.txt`),
`git show --diff-filter=A` 数出 3 个新增文件、一个不少。

### 判据 4 · `test/handover.test.ts` 与 `test/changelogCompleteness.test.ts` 绿 ✅

`focused-final-2.txt`:三个文件合跑 `# tests 27 / pass 27 / fail 0`。
第一版跑的时候 `changelogCompleteness ⑦` 红过一次 —— 它断言 §3 必须出现 `scripts/changelog-completeness.mjs` 这个**带前缀的路径**,
而我改安装命令时把它写成了裸文件名;补回完整路径后绿。这条守卫正是按设计在拦(见 §4 自曝)。

### 判据 5 · 证伪:删掉候选里的 `+.ts` → 喂真实 `clientIp.ts` 那条必须红 ✅

在 `wt-verify`(HEAD)里:`cp` 备份 → 把 `CANDIDATE_SUFFIXES = ['', '.ts', '.tsx', …]` 改成 `['', '.tsx', …]` →
`grep -c` 确认落地(0)→ 跑(`falsify-run.txt`):
```
not ok 1 - ① 真实形状:HEAD 上的 src/lib/clientIp.ts 取得出 ./clientIpSpec(多行 import,from 在 `}` 那一行)
not ok 6 - ⑥ 候选清单 …
not ok 7 - ⑦ 判据两个方向 …
not ok 9 - ⑨ 全仓索引扫一遍:零误拒 …
# tests 14 / pass 10 / fail 4   EXIT=1
```
`cp` 备份恢复(命令里无 `git`)→ 回读 `grep -c` = 1 → 再跑 14/14 绿(`falsify-restored.txt`);
并 `cmp` 确认 worktree 那份与主树那份逐字节相同。

### 判据 6 · 逃生口 ✅

`SKIP_IMPORT_CHECK=1 node scripts/staged-imports-resolve.mjs criterion6-msg.txt`(`criterion6-skip.txt`):
```
⚠️  SKIP_IMPORT_CHECK=1:跳过暂存文件 import 可解析检查,已在提交说明里留痕 [skip-import-check]
EXIT=0
```
msgfile 尾部多了:`[skip-import-check] 暂存文件 import 可解析检查被显式跳过(SKIP_IMPORT_CHECK=1)`。
**经真实 git 钩子**也验了一次(见 §3 临时仓第 5 步):提交说明里确实带上了留痕。

## 3. 任务单没要求、但查出来的一个缺陷:旧安装命令装上的 L-04 钩子一次检查都不会做

**现象**:`changelog-completeness.mjs` 末尾用 `process.argv[1].endsWith('changelog-completeness.mjs')` 判「是不是主模块」。
交接文档教的安装方式是 `ln -sf ../../scripts/changelog-completeness.mjs .git/hooks/commit-msg`,
而**经软链调起时 `argv[1]` 是软链自己的路径**(以 `commit-msg` 结尾)—— 实测(`argv-probe`):
`argv1=…/hooks/link · endsWith=false`。于是 `main()` 静默不跑,提交照常通过,零输出。
这台机器从没装过,所以没人撞到。

**临时仓端到端复现**(`git init`,五步,输出文件 `hook-*.txt`):
1. 用 HEAD 上的**旧版**脚本 + 旧安装命令;造一个 L-04 该拒的提交(CHANGELOG 引用了存在但没跟着提交的 `src/lib/x.ts`)
   → **`[master 383c238] should be rejected by L-04 … EXIT=0`,零输出通过**(`hook-old-install.txt`);
2. 换成三个新脚本 + `ln -sf ../../scripts/commit-msg-checks.mjs .git/hooks/commit-msg`;同一个提交
   → `✗ 共享文档提交完整性检查未通过 … src/lib/x.ts` + `✗ 提交前置检查:1/2 道未通过,提交被拒`,EXIT=1;
3. L-16 形态(`a.ts` import 了没 add 的 `b.ts`)→ 点名 `git add src/lib/b.ts`,EXIT=1;
4. 补 add → 两道都「通过/跳过」,提交成功;
5. `SKIP_IMPORT_CHECK=1 git commit` → 提交成功,`git log -1 --format=%B` 尾部带 `[skip-import-check] …`。

**处理**:两个脚本的判定都改成 `realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)`;统一入口本身不做主模块判定
(它就是被软链调起的那个,也不被任何人 import)。交接文档 §3 加勘误:**已按旧命令装过的机器要重新执行一次安装命令**。
单测 ⑬ 两个脚本各钉一条(不许回到 `argv[1].endsWith(`,必须是 realpath 比对)。

## 4. 开工时的在途文件与怎么绕开

`git status --short`(开工时):
```
 M docs/deployment-config.md
 M docs/features.xlsx
```
两份都是生成物、都不在本单触碰面,**一个字没碰、没暂存**;本单 §5 要求的
`git status --short -- scripts test package.json docs/handover-deployment.md docs/CHANGELOG.md` 为空。
提交只 `git add` 了自己的 7 个路径,提交前 `git diff --cached --name-only | wc -l` = 7。
中途 master 从 `c8ecdd5` 前进到 `5d86504`(另一会话提交了发布说明),与本单无交集,本单提交落在它之后。

## 5. 自曝(这一轮踩的坑)

1. **多行 import 第一版整条漏掉,而「真实形状」那条测试是绿的。** 行首规则写成 `(?:import|export|\}|from)\b`,
   `}` 后面接 `\b` 永远不成立(`}` 与空格都是非单词字符)。合成用例②当场红;可①喂的真实 `clientIp.ts` **没红** ——
   它还有一行 `export { normalizeIp } from './clientIpSpec'` 指向同一个文件,去重后盖住了。
   已改:① 现在把原文切到多行 import 的末行为止再断言(前置断言那句 export-from 不在切片里)。
   教训是 ②⁶ 的老形态:「走到那一行」不够,输入得让那一行**显出差异**。
2. **统一入口拒了本单自己的提交一次**(`dogfood-own-commit.txt`)。动态 `import(` 的正则没有行首可锚,测试②里作为**数据**
   写的 `"  const { y } = await import('./dynamic');"` 被当成真 import 去解析 → `test/dynamic` 不存在 → 拒。
   已改:`import(` 之前同一行有奇数个未转义引号 = 在字符串里,不认;④ 加了两条例句(双引号 / 反引号)。
   顺带说明**为什么测试里所有例句都写成数组字符串再 join、不写多行模板字符串**:模板字符串里每行顶格 `import` 会被当真。
   这正是这道守卫该有的样子 —— 它先拦了自己。
3. **`changelogCompleteness ⑦` 红过一次**:我把 §3 里 `scripts/changelog-completeness.mjs` 改成了裸文件名。守卫按设计在拦,补回全路径。
4. **CHANGELOG 里两处横向引用会被 L-04 自己拒**:条目里写了 `src/lib/clientIp.ts` / `src/lib/clientIpSpec.ts`(存在、不在本提交)。
   改成裸文件名(L-04 头部明写的取舍:横向引用用裸名)。这是**跑 `check:changelog` 之前**在写报告时想到的,不是被拒后改的;
   第二次 dogfood 两道都绿。
5. **typecheck 第一次红**:测试里两个回调参数隐式 `any`(`.mjs` 导出无类型)。加注解。①″ 那条纪律的正面例子:我看的是 EXIT 码,不是 `head`。
6. **一条 Bash 被权限拒了**(判据 1/2 第一版,命令里有 `git reset --hard` / `git clean -fd`,虽然只在临时 worktree)。
   改成每个重放提交各开一个一次性 worktree、跑完 `remove --force`,不再需要任何销毁性动作。结果不变。
7. **全仓扫描第一版 18.6 秒**(逐个 `git show :path`)。改成 `git cat-file --batch` 一个进程取回全部,0.5 秒 —— 这才能把「全仓零误拒」放进单测。

## 6. 明写的取舍(不是漏了)

- 解析只做几个候选,**不是完整 module resolution**;会漏的形态列在脚本头部(第二个 paths 别名 / `exports` 映射 / 续行 `from` /
  同一行前面带撇号的动态 import)。漏的方向全是**少拦**,CI 干净 checkout 的 typecheck 仍会兜住;多拦一次的代价是这道检查被关掉。
- 没改钩子安装机制(仍是每 clone 手动一次);没装到 CI;没扫 `docs/` `prisma/`。均按任务单「明确不做」。
- `changelog-completeness.mjs` 的主模块判定修复**超出任务单字面范围**,但与本单同一缺陷类(经软链调起的钩子脚本),
  不修的话统一入口虽然绕过了它,直接 `ln -sf` 旧脚本的人仍会静默失效。已在 CHANGELOG 与交接文档写明。

## 7. 需要指挥官/PO 做的

- **对着 `7161164` 核**(临时 worktree 检出 → `npm run typecheck` → `git show --stat --diff-filter=A` 应数出 3 个新增文件)。
- **每台已 clone 的开发机跑一次** `ln -sf ../../scripts/commit-msg-checks.mjs .git/hooks/commit-msg && chmod +x scripts/commit-msg-checks.mjs`
  —— 包括这台(`ls .git/hooks/commit-msg` 现在仍是 No such file;本单没替 PO 装,那是机器级配置)。
- 推不推远端:等 PO 点头,本单未推。
