# T00d · 发布说明生成器与「更新日志引用完整」检查:仓库形状余下两处(B 档 · T2)

> 战役「新玩家前端 /v2 接入」插单,串行(T02 之后)。派单模式:自动(协议 §8)。plan:`docs/campaigns/2026-12-19-new-ui-v2/plan.md`(D-669 · L-213 · L-217)。上游:T00c 已合(`ed47e8f`),共用取法在 `scripts/repo-shape.mjs`。

## 1. 背景

本仓库项目在子目录 `betting/`、git 根在上一层。T00c 把「git 根 = 项目根」这个病修了一类,并留下一份共用取法 `scripts/repo-shape.mjs`;它的子代理在数同类时又查出两处同病、按卡停下来报(T00c 回报第 ③ 段):

- **`scripts/changelog-completeness.mjs`**(提交检查,与 import 检查同一个入口调起):`check()` 里 `git diff --cached --name-only` 取到的是 `betting/docs/CHANGELOG.md` 这种相对 git 根的路径,`isChangelogFile` 永远判不中 → **本仓库里每次提交都「跳过」并放过**(与 L-217 同形:跳过与通过退出码相同)。同函数里 `existsSync(p)` 按 cwd 解析,也有同样问题。
- **`scripts/release-notes.mjs`**(推远端前生成给运维照着发布的说明,CLAUDE.md Doc Maintenance「每次推远端」那一行):`diff --name-only`(约 `:55-56`)输出相对 git 根 → 「动数据库」那一栏永远认不出 schema 改动;`git show <rev>:package.json`(约 `:83`)、`:.env.example`(约 `:106`)、`:<路径>`(约 `:161`)全都取不到 → 「装依赖」一栏永远显示变了,新增环境变量全部当新增。**运维照它发布,漏掉数据库那一步就是静默事故**,所以这张单要在本分支任何一次发布之前合入。

## 2. 范围 + 明确不做

做:
1. `scripts/changelog-completeness.mjs` 改用 `scripts/repo-shape.mjs`(暂存路径去前缀、文件存在性按项目目录解析、git 命令在项目目录跑),项目在 git 根时行为一字不变。
2. `scripts/release-notes.mjs` 同样改:`--name-only` 结果去前缀,`<rev>:<路径>` 补前缀;`ddlLikely`、依赖比对、环境变量比对三处在两种仓库形状下结论一致。
3. `scripts/scan-campaign-ledger.mjs:446` 自己的 `--show-prefix` 取法收敛到 `repo-shape.mjs`(T00c 回报第 ⑤ 段点名的第二处口径),行为不变,`test/campaignLedger.test.ts` 照绿。
4. 每个被改脚本各配**两种仓库形状**(项目在根 · 项目在子目录)的端到端用例,沿用 T00c `test/repoShape.test.ts` 的临时仓库夹具做法(可抽共用,放 `test/` 下)。
5. **先证明改前是错的**:在子目录形状的临时仓库里,改前版本对「提交里引用了一个没提交的文件的 CHANGELOG 改动」放过(`EXIT=0`)、对「改了 `prisma/schema.prisma` 的区间」不出数据库那一栏 —— 两条改前物证各存一份 `.log`。

明确不做:改 `release-notes.mjs` 生成的文书措辞与栏目(`test/deployPipeline.test.ts` 有文本守卫钉着,措辞一个字不动;若取路径的改动必须碰到守卫读的源码文本,停下报);`scripts/adminLiveFixture.ts:68`(T00c 判为对);任何 `src/` · `docs/`(本单不写文档)· `.claude/` · `package.json`。

## 3. 交付物

- 改:`scripts/changelog-completeness.mjs` · `scripts/release-notes.mjs` · `scripts/scan-campaign-ledger.mjs`(仅取前缀那几行)· 必要时 `scripts/repo-shape.mjs`(只加,不改既有导出的行为)
- 新 / 改测试:`test/changelogCompleteness.test.ts`(加形状用例)· release-notes 的形状用例(放 `test/` 下新文件,名字写进回报)

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 命令、dev/prod 流程、部署 → `docs/operations.md` | ❌ | 命令用法不变 |
| 新增 npm 脚本 / env 配置项 → `docs/handover-deployment.md` | ❌ | 不加脚本不加配置 |
| 每次推远端 → release notes | ❌ | 本单修的是生成器本身,不推远端 |
| `docs/CHANGELOG.md` | ❌ | 战役收口单写 |

## 4. 完成判据

**档位 B · T2**(理由:只动开发 / 发布工具与其测试,不碰产品行为;但发布说明错了会让运维漏做数据库那一步,且改的是判定形状,要证伪)。**基线 `# tests` = 9533**(指挥官在 `63b6e34` 合并树上全量实测)。

**已知红(19 条)**:15 条 `# TODO PO 2026-09-24` +「主判据:docs/ 下不许出现白名单以外、超过 300 KiB 的文件」·「版本库里没有构建产物(被跟踪 = .gitignore 救不了)」·「反方向:src/components 下每个文件都被 frontend-aurora 或 admin-design 覆盖」·「反方向:玩家端文件都被 frontend-aurora 覆盖(新建目录忘了登记会静默丢规则)」。收尾 `npm test` 的 `not ok` 清单(去编号)逐条贴出,须与这 19 条逐条相同。另:`test/falsifyScript.test.ts`「跑到一半被 SIGINT…」在全量负载下偶发红过一次(L-218)—— 若撞上,单独重跑该文件三次贴结果,不改它。

先证明测量工具是对的:
- 两种形状 × 每个脚本,各断「改前在子目录形状下错」(物证 `.log`)与「改后两种形状结论相同」,断言粒度到每个脚本每种形状(不合并成一条)。
- release-notes:在两种形状的临时仓库里各造一个改了 `prisma/schema.prisma` + `package.json` 依赖 + `.env.example` 新增一个键的区间,生成的说明里「动数据库」「装依赖」「改环境变量」三栏结论两种形状一致,且与改了什么对得上;再造一个三者都没动的区间,三栏都不报。

证伪(T2 上限 2 份,字节级备份 → 拆 → 跑 → 恢复 → `cmp` 回读,报错文案点名被拆项):
- **F1** `changelog-completeness.mjs` 去前缀那一步删掉 → 子目录形状那条用例红,点名「引用了没提交的文件却放过」。
- **F2** `release-notes.mjs` 的 `<rev>:<路径>` 不补前缀 → 子目录形状「装依赖」或「改环境变量」那条红。

行为:
1. 在本 worktree(真实的子目录形状)跑一次 `npm run release:notes -- --from <派单提交的父提交>`,输出写到 `.tmp-T00d/`(**不许写进 `docs/releases/`**),贴「动数据库 / 装依赖 / 改环境变量」三栏原文,说明为什么对。
2. 收尾三绿:`npm run typecheck` · `npm test` · `npm run docs:check` 各一次,末行 `EXIT=`;写「基线 + 新增 = 终数」。

## 5. 文件触碰面

- 写:`scripts/changelog-completeness.mjs` · `scripts/release-notes.mjs` · `scripts/scan-campaign-ledger.mjs` · `scripts/repo-shape.mjs`(只加)· `test/changelogCompleteness.test.ts` · `test/` 下新的形状用例文件
- 只读:`test/deployPipeline.test.ts`(读它钉了 `release-notes.mjs` 的哪些文本,避开)
- **不碰** `src/` · `docs/` · `.claude/` · `CLAUDE.md` · `prisma/` · `package.json` · `scripts/release-notes-env.mjs` 与 `scripts/release-notes-rollback.mjs`(纯函数,无形状问题;若判定有,停下报)
- **敏感目录**:无

## 6. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`;别人在途的文件一个都不许动(含 `git stash`)。本单串行。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;add + 校验 + commit 写在同一条命令里(纪律 ②ᶠ)。临时目录 `.tmp-T00d/` 不入库(它不被忽略,别 add);**证伪备份文件名以 `.log` 结尾**,否则会落进扫描面引出无关红(T00c 自曝)。
- 临时 git 仓库夹具建在 `.tmp-T00d/` 或系统临时目录的子目录里,跑完删;不许在本 worktree 里 `git init`。
- 守卫红了三不许一必须(②ᵈ);证伪恢复只用字节级备份,恢复命令里不许出现 `git`(②⁵);判绿只认退出码(①″);证伪红了核报错文案点名被拆项(②ᵉ)。
- 不起站点,不连数据库。

## 7. 验收方式

指挥官按协议 §8.3 核验(T2:读 diff + 逐条对第 4 节 + 复证 1 份 —— 在子目录形状下暂存一个引用了未提交文件的 CHANGELOG 改动,改前放过、改后拦下)。PO 不用实机。
