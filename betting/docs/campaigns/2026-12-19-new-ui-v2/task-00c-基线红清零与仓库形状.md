# T00c · 基线环境红清零 + 「git 根 = 项目根」同类全扫(B 档 · T2)

> 战役「新玩家前端 /v2 接入」插单,串行(在 T02 之前)。派单模式:自动(协议 §8)。plan:`docs/campaigns/2026-12-19-new-ui-v2/plan.md`(D-666 · L-213 · L-215 · L-216)。基线取证:`env-baseline.md` §3。

## 1. 背景

这个仓库是从原开发机**导入**的:项目在子目录 `betting/`,git 根在上一层;原机上被强制跟踪的采证 `.log` 没带过来。于是全量测试有 5 条红**跟本战役的代码无关**,每张单都得逐条对一遍「已知红清单」,而清单越长,一条真的新红越容易混进去。同一个病(把 git 根当项目根)本战役已经撞了 3 次:取号脚本(L-213,T00 已修)、`stagedImportsResolve` 三条守卫(L-215)、`scripts/withTestEnv.mjs` 找不到 `.env`(L-216,T01a 子代理靠显式传参绕过)。按「同一形态第三次」的规矩,本单不再逐个修,而是**数同类全修**,并装一条会红的东西。

## 2. 范围 + 明确不做

做:
1. **`stagedImportsResolve` 三条红**(`test/stagedImportsResolve.test.ts` ① ⑨ ⑩ + 被测 `scripts/staged-imports-resolve.mjs`):`git show HEAD:<路径>` / 索引读取里的路径按 `git rev-parse --show-prefix` 补前缀(或等价办法),让它在「项目在子目录」与「项目在 git 根」两种形状下都对。先判**是守卫写死了路径,还是被测脚本本身在子目录仓库里就会误拒** —— 后者是真缺陷(提交检查在这个仓库里会放过或误拒真提交),修被测脚本;前者修守卫。回报写清是哪一种、证据是什么。
2. **`scripts/withTestEnv.mjs`**(L-216):主树 `.env` 的定位在子目录仓库里也要对(主工作树根 + 本 worktree 相对 git 根的前缀),**不读、不打印 `.env` 的任何值**。保留 `--env-path` 显式参数。
3. **数同类**:`grep -rnE "show-toplevel|git-common-dir|git show HEAD:|ls-files|rev-parse" scripts/ test/ src/ --include=*.ts --include=*.mjs --include=*.js`,逐处判「取到的路径是相对 git 根还是项目根、在本仓库形状下对不对」,填表放进回报(文件:行号 · 判定 · 改没改)。已知还有 `scripts/adminLiveFixture.ts:68`。凡判定为错的一律改;**判不了的停下报,不猜**。
4. **一条会红的东西**:抽一个共用的「项目根 / 前缀」取法(位置你定,`scripts/` 下,无 IO 部分做成纯函数),上面各处改用它;单测用**两种仓库形状的临时 git 仓库夹具**(项目在根 · 项目在子目录)各断一遍。
5. **采证 `.log` 两条红**(`docsEvidenceSize`「自清洁」· `retiredMechanisms`「物证豁免不许变宽」):
   - 「自清洁」:在册那份 `.log` 在本仓库不存在,守卫自己的报错就是「否则删掉它」—— **只删那一条登记**,别的登记一个字不动。
   - 「物证豁免不许变宽」:它的前置断言要求被跟踪的 `.log` ≥ 50 个,而本仓库一个都没有(`*.log` 被 `.gitignore` 忽略,原机上是强制跟踪的)。**它要守的那句话(被放过的 `.log` 必须都在 `docs/campaigns/` 下)不许变弱**:改成不依赖仓库里有没有 `.log` 也能红的形状(例如对判定函数喂构造的路径两个方向断:`docs/campaigns/…/x.log` 放过、`src/x.log` / `docs/x.log` 不放过),仓库里实际存在的 `.log` 那条扫描可以保留为附加断言。改完在守卫注释里写明**原判定为什么在这个仓库里是错的**(纪律 ②ᵈ「一必须」)。

明确不做:设计稿原件两条体积红(`docsEvidenceSize` 主判据 · `preLaunchFixes2` 构建产物)—— 等 PO(HS3-1),**不许加白名单、不许挪文件**;规则文件 `paths:` 两条红 —— 等 PO(HS3-2),不碰 `.claude/`;`# TODO PO 2026-09-24` 那 15 条;任何产品代码(`src/app/` `src/components/` `src/lib/` 里与仓库形状无关的一律不碰)。

## 3. 交付物

- 改:`test/stagedImportsResolve.test.ts` 和/或 `scripts/staged-imports-resolve.mjs` · `scripts/withTestEnv.mjs` · `scripts/adminLiveFixture.ts`(若判定为错)· `test/docsEvidenceSize.test.ts`(删一条登记)· `test/retiredMechanisms.test.ts`(那一条测试)· 第 2 节第 3 项数出来、判定为错的其它文件
- 新:共用取法模块 + `test/repoShape.test.ts`(名字你定,以 `test/` 下新文件为准,写进回报)

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新增模块 / 新文件落点 → `docs/modules.md` | ❌ | 只动 `scripts/` 与 `test/`,不在 lib 清单里;若 `npm run docs:check` 红了再按它说的同步 |
| 命令、dev/prod 流程 → `docs/operations.md` | ❌ | 命令用法不变 |
| 新增 npm 脚本 / env 配置项 → `docs/handover-deployment.md` | ❌ | 不加脚本不加配置 |
| `docs/CHANGELOG.md` | ❌ | 战役收口单写 |

## 4. 完成判据

**档位 B · T2**(理由:只动测试工具与守卫,守的是提交检查与文档卫生,不碰资金 / 隔离 / 产品行为;T2 因为改了守卫的判定形状,要证伪)。**基线 `# tests` = 9437**(指挥官在 `909dd3f` 树上实测)。

**已知红(25 条)**:`env-baseline.md` §3 的 7 条 + 15 条 `# TODO PO 2026-09-24` + D-667 两条(「玩家端没有没人引用的孤儿组件」·「反方向:src/components 下每个文件都被 frontend-aurora 或 admin-design 覆盖」)+ D-668 一条(「反方向:玩家端文件都被 frontend-aurora 覆盖(新建目录忘了登记会静默丢规则)」)。**收尾 `npm test` 的 `not ok` 清单(去编号)= 这 25 条减去本单清掉的 5 条 = 20 条,逐条贴出**;多一条即你引入的。

先证明测量工具是对的:
- 共用取法的单测在**两种形状**的临时仓库上各跑一遍,每种都断「项目根」与「前缀」两个值(四条断言,不合并成一条)。
- `withTestEnv`:在本 worktree 里跑 `node scripts/withTestEnv.mjs -- node -e "console.log(new URL(process.env.DATABASE_URL).pathname)"`,输出必须是 `/betting_test`(只打印库名,不打印连接串)。

证伪(T2 上限 2 份,字节级备份 → 拆 → 跑 → 恢复 → `cmp` 回读,报错文案必须点名被拆项):
- **F1** 共用取法里把前缀固定成空串(退回「git 根 = 项目根」)→ 子目录形状那条单测红,**且** `stagedImportsResolve` ① 重新红。
- **F2** 把「物证豁免」的判定函数放宽成 `endsWith('.log')`(不看 `docs/campaigns/` 前缀)→ 改造后的那条测试红,点名一个不在 `docs/campaigns/` 下的路径。

行为:
1. 数同类表(第 2 节第 3 项)完整贴进回报,每行带命令原文的命中行。
2. 收尾三绿:`npm run typecheck` · `npm test` · `npm run docs:check` 各一次,末行 `EXIT=`;写「基线 + 新增 = 终数」,`not ok` 清单逐条贴。

## 5. 文件触碰面

- 写:`scripts/staged-imports-resolve.mjs` · `scripts/withTestEnv.mjs` · `scripts/adminLiveFixture.ts` · 共用取法新文件(`scripts/` 下)· `test/stagedImportsResolve.test.ts` · `test/docsEvidenceSize.test.ts` · `test/retiredMechanisms.test.ts` · 新单测(`test/` 下)· 第 2 节第 3 项判定为错的 `scripts/` `test/` 文件(逐个写进回报)
- **不碰** `src/`(若数同类命中 `src/` 下的文件:**停下报**,不改)· `.claude/` · `CLAUDE.md` · `docs/`(本单不写文档)· `prisma/` · 设计稿原件 · `package.json`
- **敏感目录**:无

## 6. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`;别人在途的文件一个都不许动(含 `git stash`)。本单串行,无并行单。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;add + 校验 + commit 写在同一条命令里(纪律 ②ᶠ)。临时目录 `.tmp-T00c/` 不入库(它不被忽略,别 add)。
- 守卫红了三不许一必须(②ᵈ):不许改判定 / 加豁免 / 改措辞让它绿;本单改的每条守卫都要在注释里写清**原判定在什么仓库形状下错、为什么新判定不更弱**。
- 临时 git 仓库夹具建在 `.tmp-T00c/` 或系统临时目录的**子目录**里,跑完删;不许在本 worktree 里 `git init`。
- 证伪恢复只用字节级备份,恢复命令里不许出现 `git`(②⁵);判绿只认退出码(①″);证伪红了要核报错文案点名被拆项(②ᵉ)。
- 不起站点,不用端口;只连 `betting_test` 做第 4 节那条库名打印。

## 7. 验收方式

指挥官按协议 §8.3 核验(T2:读 diff + 逐条对第 4 节 + 复证 1 份证伪 + 合并树全量重跑,核 `not ok` 清单 = 20 条)。PO 不用实机(不改玩家 / 运营可见的任何东西)。
