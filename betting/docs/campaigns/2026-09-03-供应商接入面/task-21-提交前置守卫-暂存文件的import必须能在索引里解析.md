# task-21 · 提交前置守卫:暂存文件的 import 必须能在索引里解析(教训 L-16)

> **单任务**(PO 2026-09-05 定「开 L-16 守卫的小单」)。战役已收口,本单是派生的独立执行单。
> 不依赖任何在途单;触碰面与当前所有在途文件不相交(见第 5 节)。

## 1. 背景

2026-09-05 提交 `3082b59`(回调 IP 取值修复)**漏了两个新增文件**:`src/lib/clientIpSpec.ts`
(判定口径本体)与 `test/clientIpSpec.test.ts`。而同一提交里的 `src/lib/clientIp.ts` 已经
`import … from './clientIpSpec'`。结果:**本地工作树四项全绿(文件就在树里),干净 checkout 上
typecheck 必红**,master 坏了两个半小时(18:03–20:36),由另一会话 `46ca3ec` 补上。

```
$ git ls-tree -r --name-only 3082b59 | grep -c 'src/lib/clientIpSpec.ts'
0
$ git show 3082b59:src/lib/clientIp.ts | grep -n "clientIpSpec"
26:} from './clientIpSpec';
28:export { normalizeIp } from './clientIpSpec';
```

形态与 L-04(CHANGELOG 卷进别人的段落)是同一族:**`git commit` 交的是索引,而人核的是工作树。**
L-04 已有守卫 `scripts/changelog-completeness.mjs`(commit-msg 钩子);本单给 L-16 装同一位置的
另一道:**暂存的代码文件里,相对路径 / `@/` 别名 import 指向的模块,必须能在索引里找到;找不到就拒绝提交。**

一条不该被误解的事实:**这台开发机上 L-04 那个钩子根本没装**(`ls .git/hooks/commit-msg` →
No such file)。装钩子是每个 clone 一次的手动动作(交接文档 §3 写着),本单不改这个机制,
但**要让「装一次」同时装上两道**,别再加一条「记得再装一个」。

## 2. 范围 + 明确不做

**范围**

1. **新脚本 `scripts/staged-imports-resolve.mjs`**(名字可换,下同),形状照抄 L-04 那个:
   判定口径是**无 IO 的导出纯函数**(单测喂真实形状),`check()` 做 git 取数,`main()` 做钩子/CLI。
   - 扫描面:`git diff --cached --name-only --diff-filter=AM` 里、位于 `src/` `test/` `scripts/` 下、
     后缀 `.ts .tsx .mjs .js` 的文件;**读暂存内容**(`git show :<path>`),不读工作树。
   - 取哪些 specifier(全仓实测形态计数,取证命令见下):
     静态 `import … from './x'` / `export … from './x'`(**多行 import 的 `from` 在末行,按 `from '…'` 匹配即可**)、
     副作用 `import './x'`、动态 `import('./x')`;只认 **`./` `../` 与 `@/`**(`@/*` → `./src/*`,
     `tsconfig.json:25-28`)。裸包名(`react` `zod` `server-only` `node:fs`)一律不管。
     ```
     相对 import/export-from: 1956 · @/ 别名: 1833 · 副作用 import 相对: 2 · 动态 import: 51 · require(相对): 0
     带扩展名的相对 import 只有 3 处,全是 .mjs(test→scripts 两处、scripts 内一处)
     ```
   - 解析:候选 = 原样 · `+.ts` `+.tsx` `+.js` `+.mjs` `+.d.ts` · `/index.ts` `/index.tsx`;
     specifier 以 `.js` 结尾时另试换成 `.ts`(TS 惯例,当前 0 处但便宜)。
   - **「能找到」的集合 = `git ls-files` 的输出**。实测(临时仓):它**包含刚 `git add` 的新文件、
     不包含未 add 的文件、不包含已暂存删除的文件** —— 正好就是「提交后会存在的文件集」,一条命令。
     ```
     ls-files 列出 new.ts: 1 · ls-files 列出未 add 的 untracked.ts: 0 · 暂存删除后 a.ts 还在 ls-files: 0
     ```
   - 拒绝时**分两种话说**:目标在工作树里存在但不在索引 →「新增文件没 `git add`」(L-16 的形态,
     给出 `git add <那个文件>`);哪儿都没有 →「import 指向不存在的文件」。
   - 逃生口 `SKIP_IMPORT_CHECK=1`,**留痕由脚本写进提交说明**(照 L-04 的 `SKIP_MARK` 形状),所以同样装成 **commit-msg**。
2. **一次安装装两道**:交接文档 §3 现在那条 `ln -sf ../../scripts/changelog-completeness.mjs .git/hooks/commit-msg`
   (`docs/handover-deployment.md:543`)要改成装一个**统一入口**(建议 `scripts/commit-msg-checks.mjs`,
   依次跑两道,任一非 0 即拒),两个脚本各自仍可单独 `node` 跑。
   ⚠️ `test/changelogCompleteness.test.ts:75` 钉着交接文档里必须出现 `commit-msg` —— 改文案时别把这个词改没。
3. **npm 入口 `check:imports`**(照 `check:changelog`),并在 `docs/handover-deployment.md` §4 表里分类
   (`test/handover.test.ts:16` 钉住「每个 npm 脚本都必须被分类」;参照 `:741` 那行 `check:changelog` 的写法)。
4. **单测 `test/stagedImportsResolve.test.ts`**:喂真实形状 —— 至少一条直接拿 `git show HEAD:src/lib/clientIp.ts`
   的原文进提取函数,断言取出 `./clientIpSpec`;一条多行 import;一条动态 import;一条 `@/` 别名;
   一条裸包名不被认;一条 `.mjs` 带后缀;判定函数两个方向(缺 → 拒 · 齐 → 过)。
5. `docs/CHANGELOG.md` 一条(**引用路径写全,别写裸文件名** —— L-04 守卫只认带前缀的路径)。

**明确不做**
- 不改钩子安装机制(仍是每 clone 手动一次;`core.hooksPath` 之类的改法是另一件事,要 PO 定)。
- 不扫 `docs/` `prisma/`;不做 `tsconfig` 的完整 module resolution(只做上面那几个候选,够用就停)。
- 不去处理「暂存内容与工作树内容不同」以外的任何 lint。
- 不装到 CI —— CI 干净 checkout 的 `npm run typecheck`(`.gitea/workflows/deploy.yml:115`)本来就会红,本单要的是**推之前**就拦。

## 3. 交付物

| 文件 | 内容 |
|---|---|
| `scripts/staged-imports-resolve.mjs` | 纯函数导出 `extractSpecifiers(text)` / `resolveCandidates(fromFile, spec)` / `missingTargets(...)` + `check()` + `main()` |
| `scripts/commit-msg-checks.mjs` | 统一入口:依次跑 changelog-completeness 与本脚本 |
| `test/stagedImportsResolve.test.ts` | 第 2 节第 4 条 |
| `package.json` | `check:imports` |
| `docs/handover-deployment.md` | §3 安装命令改统一入口 + 说明第二道拦什么;§4 表加 `check:imports` |
| `docs/CHANGELOG.md` | 一条 |

## 4. 完成判据(逐条可判定)

1. **重放 `3082b59` 的形态必须红**:在 `git worktree add --detach <tmp> 3082b59^`(软链 `node_modules`)里,
   把 `46ca3ec` 版的 `src/lib/clientIp.ts` 拷进去、`git add` 它,**不** add `clientIpSpec.ts`(文件放在工作树里)
   → `node scripts/staged-imports-resolve.mjs` 退出 1,输出里点名 `src/lib/clientIpSpec.ts` 并说「没 `git add`」。
   再 `git add src/lib/clientIpSpec.ts` → 退出 0。**两次输出各存一份文件附在回报里**(`cmd > f 2>&1; echo EXIT=$?`)。
2. **正常提交不误拒**:在同一 worktree 里对 HEAD 任选 3 个近期提交重放(`git checkout <c>^ && git checkout <c> -- . && git add -A`
   —— 在临时 worktree 里可以 `-A`,主树不行)→ 全部退出 0。写明选了哪三个。
3. 主树 `npm run typecheck` 与 `npm test` 绿(`# tests` 总数比开工前**只多不少**);`npm run docs:check` 绿。
4. `test/handover.test.ts` 与 `test/changelogCompleteness.test.ts` 绿(说明分类与 `commit-msg` 文案没被改坏)。
5. 证伪单测:把解析候选里的 `+.ts` 删掉 → 喂 `clientIp.ts` 那条必须红;恢复(`cp` 备份,恢复命令里不许出现 `git`)。
6. 逃生口:`SKIP_IMPORT_CHECK=1 node scripts/staged-imports-resolve.mjs <msgfile>` 退出 0 且 msgfile 里多了留痕标记。

## 5. 文件触碰面

`scripts/`(新增 2 个)· `test/`(新增 1 个)· `package.json`(一行)· `docs/handover-deployment.md` · `docs/CHANGELOG.md`。
开工时 `git status --short -- scripts test package.json docs/handover-deployment.md docs/CHANGELOG.md` 应为空(派单时实测为空);
**不为空的那一份不碰**,回报里写明。

## 6. 规矩摘要

**并行会话四条**:提交只 `git add` 自己动过的路径,**禁 `git add -A` / `git add .`**(临时 worktree 里例外);
不认识的路径不碰;报「推没推」前先 `git fetch`;**合 master / 推远端只等 PO 点头(PO 已说:先别推)**。
**凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回收口单并在回报里写明。
**`git commit` 之前先 `git diff --cached --stat`**,暂存区文件数必须等于本单打算提交的数,不等就中止 ——
这条正是本单要守的东西的邻居,自己先别栽。
**验证与证伪一律在独立 worktree 做**(`git worktree add --detach` + 软链 `node_modules` → 跑 → `remove --force` + `prune`),主树里别人的在途文件一个都不许动,含 `git stash`。

**必读 rule**:`.claude/rules/change-discipline.md` ——「环境 = 我这台机器」那一行(本单就是它的一个实例)、
②′(写完守卫当场证伪)、②ˣ(判定口径抽成能真跑的纯函数,别 grep 源码)、②ᶻ″(扫描面按索引取,别按名单)。
形状参照物:`scripts/changelog-completeness.mjs` 头部注释写清了「为什么 commit-msg 不是 pre-commit」「已知盲区为什么不补」,
本脚本也要有这两段 —— **尤其写明「解析只做几个候选,不是完整 module resolution」以及它会漏什么**。

**证伪纪律**:`cp` 备份、恢复命令里不许出现 `git`、每次各备一份新的、破坏之后先 `grep -c` 确认落地再跑测试、
改前缀不改后缀;验证命令一律 `cmd > 文件 2>&1; echo "EXIT=$?"`,不许 `| head`。

## 7. 验收方式

- **自验**:第 4 节逐条,1/2/5/6 四条要附输出文件。
- **谁验**:指挥官核实(**对着提交核**:临时 worktree 检出该提交跑 typecheck + `git show --stat` 数新增文件 —— 协议 §6 L-16,本单自己就是标本),再报 PO。
- 提交:代 PO 提交到本地 master(D-12),**不推**。
