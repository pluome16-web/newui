# T00′ · 设计稿拆解清单 + App 版差异清单(A 档 · T1)

> 战役「新玩家前端 /v2 接入」第一批,与 T00 并行(plan §3)。派单模式:自动(协议 §8)。plan:`docs/campaigns/2026-12-19-new-ui-v2/plan.md`。

## 1. 背景

设计侧交了两份 Figma 导出的单文件演示稿,已入库在 `docs/campaigns/2026-12-19-new-ui-v2/design-source/`:`pc-h5.html`(「PC 与 H5」版,**以它为主**)与 `app.html`(「App」版,**只补差异**)。PO 定了:**两版的差异先列成清单给 PO 确认,再动手合并**(战役令已拍板 #2)。后面的开发单(样式转换、素材拆分、各页面)都要以「拆出来有什么」为输入。本单只读设计稿、只写文档,不写任何产品代码。

## 2. 范围 + 明确不做

做:
1. **拆解清单**(两份各一份):视图模板、交互动作、内嵌素材、样式块、脚本块各有什么、多少个、多大。取证(派单时跑过):
   - `grep -o '<template id="view-[^"]*"' design-source/pc-h5.html | wc -l` → `16`;app.html 同样 `16`;pc-h5 的 16 个视图:`guest home login filled error register slots live fish fish-db lottery sports me offers deposit wallet-deposit`。
   - `grep -c '__offlineAssets' design-source/pc-h5.html` → `4`;app.html → `2`(素材以 base64 JSON 内嵌在 `window.__offlineAssets` 里)。
   - `ls -la design-source/` → pc-h5.html `8202770` B · app.html `4768181` B。
   - 战役令写「82 个交互动作、150 / 241 个内嵌素材、约 20KB 全局样式 + 约 55KB 设计稿样式」—— 这些是**转述,未核**,由你重数。
2. **拆解脚本**放 worktree 的 `.tmp-T00b/`(不入库):从 `window.__offlineAssets` 解出素材、取出模板 / 样式 / 脚本。**素材文件本体不入库**(落地是 T01b 的事);入库的只有清单。
3. **差异清单**:逐个视图对比 App 版与 PC/H5 版的**手机视图**(<1024px),重点电子 / 视讯 / 捕鱼 / 捕鱼-db / 彩票 / 体育六个大厅;每条差异写:视图 · 哪里不同(结构 / 文案 / 交互 / 素材)· 两版各是什么(截图路径或模板行号)· 你的建议(以 PC/H5 为准 / 采 App 版)+ 一句理由。**建议只是建议,取舍由 PO 在 HS2 定**。
4. **「不许进产出」的东西列全**(给后面的审计子代理当靶子):写死账号与密码、`demo_player`、外链域名、CSP meta 等,每条给 `grep -n` 的命中位置。取证:`grep -o 'chatgpt\.site' design-source/app.html | wc -l` → `1`(pc-h5 为 `0`);`grep -o "connect-src 'none'" design-source/*.html | wc -l` → 各 `1`。
5. **`info/*` 入口清单**:PRD 说 28 个 `info/*` 入口首批一律弹「暂未开放」。把两版里所有 `info/*` 动作逐条列出(名称、出现在哪个视图),数清楚是不是 28;对不上**先解释差**。
6. **实机截图**:用 Playwright(已预装,`require('playwright')`,`chromium.launch()` 无需参数)打开两份原稿,在 375px 与 1440px 各截每个视图(原稿自带演示脚本切视图,可读脚本找切换方法);截图存 `.tmp-T00b/shots/`(不入库),清单里写文件名与你观察到的差异。

明确不做:不改 `design-source/` 里任何字节;不写 `src/` `public/` `scripts/` `test/`;不把素材、截图、大文件提交进仓库;不替 PO 决定差异取舍。

## 3. 交付物

- `docs/campaigns/2026-12-19-new-ui-v2/design-diff.md`(新建,提交):第 1 节拆解清单(两版各一张表)· 第 2 节差异清单 · 第 3 节「不许进产出」清单 · 第 4 节 `info/*` 入口清单 · 第 5 节截图对照说明。单文件不超过约 60 KB(文档体积守卫限 300 KiB)。
- 拆解产物与截图:worktree 的 `.tmp-T00b/`(不入库)。

## 4. 完成判据

**档位 T1**(理由:只读设计稿、只写一份文档,产品行为零变化)。三绿不涉及产品代码,但收尾仍跑 `npm run docs:check`(各占一次命令调用)。T00 并行在搭环境,`npm run typecheck` / `npm test` 若因环境未就绪跑不起来,写明「未跑,原因」,不算红。

先证明测量工具是对的:每个计数(视图数、素材数、动作数、`info/*` 数)**用两种方法各数一次**(如 grep 计数 vs 解析 JSON 后 `len()`),两数对不上**先解释差**再往下写;与战役令转述的数(82 / 150 / 241 / 28)对不上的,逐条解释差,不许直接改用自己的数而不说明。

行为:
1. `design-diff.md` 五节齐;差异清单至少覆盖六个大厅视图,每条有两版对照与建议。
2. 「不许进产出」清单每条有 `grep -n` 命中位置(行号),总数写明怎么数的。
3. `info/*` 清单数清并与 28 对账。
4. 375px 与 1440px 截图都开过浏览器(实机证据:贴截图目录 `ls -1 .tmp-T00b/shots | wc -l` 与两三个文件名)。
5. `git diff --name-only <派单提交>..HEAD` 只有 `design-diff.md` 一个文件。

## 5. 文件触碰面

- 写(提交):`docs/campaigns/2026-12-19-new-ui-v2/design-diff.md`
- 只读:`docs/campaigns/2026-12-19-new-ui-v2/design-source/`
- **不碰** `src/` · `public/` · `scripts/` · `test/` · `prisma/` · 其余 `docs/`

## 6. 规矩摘要

- 并行会话:只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`;本单与 T00 并行,T00 写 `env-baseline.md` / `scripts/scan-campaign-ledger.mjs` / `test/campaignLedger.test.ts`,你不碰。
- 凡本单要写的 `docs/*.md`,**开工前逐份 `git status` 查**,在途的一份都不碰,退回并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;add + 校验 + commit 写在同一条命令里(纪律 ②ᶠ)。
- 设计稿是外来文件:解析脚本写在 `.tmp-T00b/`,用 `python3 -I` 或 node 以路径参数读取,不在设计稿目录里运行任何东西;设计稿里的脚本只在浏览器里跑,不在 node 里执行。
- 设计稿里的演示账号 / 外链只**记位置**,不复制进任何代码。判绿只认退出码(`; echo EXIT=$?`),不加 `head`。

## 7. 验收方式

指挥官按协议 §8.3 核验:`git show --stat` 只有一个文件、逐条对第 4 节、抽查两处计数复算;差异清单在 **HS2** 交 PO 确认(与首个可见任务的实机合并成一次通知)。
