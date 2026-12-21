# T01b · /v2 素材落地 + 作用域样式管线 + 外壳组件(C 档 · T2)

> 战役「新玩家前端 /v2 接入」第二批,与 T01a 并行(D-660;路由守卫挪到 T01a,D-664)。派单模式:自动(协议 §8)。PRD:`docs/prd/2026-12-19-new-ui-v2-integration.md`(PO 已批)。plan:`docs/campaigns/2026-12-19-new-ui-v2/plan.md`。**主要输入**:`docs/campaigns/2026-12-19-new-ui-v2/design-diff.md`(T00′ 的拆解清单,已合 `c1853f0`)。

## 1. 背景

新玩家前端按 PO 定的方式接:**照搬设计稿的模板与样式**,但样式全部收在一个根类 `.w2` 之下,不污染旧站(PRD §0「手写 CSS 例外」,先例是营销小游戏 ADR-53)。设计稿是单文件演示:素材以 base64 塞在 `window.__offlineAssets` 里(PC/H5 版 241 个、解码后约 5.9 MB),样式三大块写的是 `:root` / `body` / `#app` 这类**全局**选择器。本单把这两样变成仓库里可维护的东西:素材拆成独立文件、样式转成 `.w2` 作用域,并且**两者都由脚本从设计稿原件生成**(设计侧再给一版时可重跑),外加两道守卫保证以后没人把样式漏到 `.w2` 外面、没人在 `/v2` 里引 antd。外壳组件(`#app` 骨架那一层)也在本单,但**不接路由**:接进 `/v2` 布局是 T02 的事,`/v2` 路由守卫在 T01a。

## 2. 范围 + 明确不做

做(取证均来自 `design-diff.md`,行号为该文件行号):
1. **素材脚本 `scripts/v2-assets.mjs`**:读设计稿原件(**原件目录用参数传入**,默认 `docs/campaigns/2026-12-19-new-ui-v2/design-source/`;PO 可能决定把原件移出工作树、只留在提交 `7e8edf1` 里,届时用 `git show 7e8edf1:<路径>` 取到被忽略的本地目录再喂给脚本 —— 脚本不许写死路径)的 `pc-h5.html` 与 `app.html` 的 `window.__offlineAssets`(格式 `{"文件名":["mime","base64"]}`,`design-diff.md` §1.4),解码写入 `public/v2/assets/`。两版并集去重:共有 143 个**内容全同**(§1.5「共有素材中内容不同的 0」),PC 独有 98、App 独有 7 → 落地 248 个文件(以脚本实测为准,对不上先解释差)。文件名沿用原名;同名不同内容 → 脚本报错停下(当前预期 0 次)。脚本可重跑、幂等。
2. **以下素材本单不落地**(它们挂在待 PO 的 HS2 ③ 上,`plan.md` §7):页脚牌照 `license.svg`、合作方标志 `partner0–12`、内嵌字体 `DOUYUFont`(§1.3 第 1 块 `@font-face`,woff2 11,912 B)。脚本里用一张**排除表**写明这几项与理由;样式里字体回退到系统字体栈。PO 定了之后只改排除表重跑。
3. **样式脚本 `scripts/v2-styles.mjs`**:把三块样式(§1.3:设计稿样式 56,356 B · 全局 19,186 B · PC 宽屏 34,761 B)转成 `src/components/v2/w2.css`(或拆成几份,文件名你定、写进回报):
   - 每条规则的选择器前缀 `.w2`;`:root` / `html` / `body` / `#app` 映射到 `.w2` 本身(写明映射表);`@media` / `@keyframes` / `@supports` 内部同样处理;`@font-face` 按第 2 条排除。
   - 素材引用(`url(...)`、内联 base64)改为 `/v2/assets/<文件名>`,**产物里不许有 base64 大块**。
   - 选择器里写死的动作名 `[data-action="info/公告"]`(§1.3 末段)原样保留,并在回报里点名它(T02 改动作命名时要同步)。
   - 设计稿里的 CSP meta(`connect-src 'none'`)、写死账号、`demo_player`、外链等**不许进产出**(靶子清单在 `design-diff.md` §3 F1–F14)。
4. **外壳组件 `src/components/v2/shell/`**:把设计稿 `#app` 内的骨架(`#scroller>#stage` · `#dock` · `#auth-layer` · `#panel` · `#toast`,§1.1 末行)写成 React 组件,根元素带 `className="w2"`;只有结构与样式,**不含交互逻辑、不取数、不挂路由**(交互是 T02)。手机 / 宽屏两种骨架的切换判据先只做 CSS 层(`≥1024px` 切 PC,PRD §2 目标②);JS 层的宽屏判定留给 T02。
5. **守卫**(新测试文件):
   - `test/v2Styles.test.ts`:扫 `src/components/v2/**/*.css`,**每一条**选择器都以 `.w2` 开头(`@keyframes` 名与 `@font-face` 除外,写明);扫描面下限断言(扫到 0 个文件或 0 条规则要红)。
   - `test/v2Imports.test.ts`:`src/app/v2/**` 与 `src/components/v2/**` 不许 import `antd`(以及 `@ant-design/*`);扫描面用仓库已有的 `test/scanFiles.ts`(含未跟踪文件,纪律 ②ᶻ″),并断言本单代表性新文件在集合里。
   - `test/v2Assets.test.ts`:`public/v2/assets/` 无内容重复(sha256 去重)、无超过阈值的单文件(阈值你按实测定并写理由)、产物 CSS 里无 `data:` base64 串、排除表里的文件确实不在目录里。
6. 两个脚本加进 `package.json` 的 `scripts`(如 `v2:assets` / `v2:styles`)。**这会触发 CLAUDE.md Doc Maintenance「新增 npm 脚本」那一行**,见第 3 节回写表。

明确不做:不写 `src/app/v2/**`(T01a 写路由守卫与占位页,T02 接外壳);不写交互脚本、视图路由、接口客户端(T02);不写任何页面内容(P1–P4);不改设计稿原件任何字节;不落地第 2 条排除表里的素材;不改 `.claude/rules/*` 与 `CLAUDE.md`(样式例外句由收口单 T10 写、PO 过目);不引入任何新依赖(CSS 解析用 Node 自带能力或仓库已有依赖;要新依赖就停下报)。

## 3. 交付物

- `scripts/v2-assets.mjs` · `scripts/v2-styles.mjs`(新)+ `package.json` 两行 scripts
- `public/v2/assets/*`(生成物,入库;数量与总体积写进回报)
- `src/components/v2/w2.css`(或若干份,生成物,入库)· `src/components/v2/shell/*`(新)
- `test/v2Styles.test.ts` · `test/v2Imports.test.ts` · `test/v2Assets.test.ts`(新)
- `docs/handover-deployment.md` 一处(见下表)

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新增 npm 脚本 → `docs/handover-deployment.md` | ✅ | 两个脚本是**开发期**生成工具,不是运维动作:在该文件里找对应位置写一句「仅设计稿更新时由开发重跑,运维无需执行」;`test/handover.test.ts` 若有要求照做 |
| 玩家端设计 token / 组件原语 → `frontend-aurora.md` + `design-system.md` | ❌ | `.w2` 是**例外区**,不是 Aurora 的 token;例外句由 T10 写、PO 过目 |
| 新增模块 / 新文件落点 → `docs/modules.md` | ❌ | 本单不新增 `src/lib/` 文件;组件目录由 T10 收口时统一登记(若 `docs:check` 因此红,当场 `docs:sync` 并提交它改出的部分,改回 ✅) |
| 新增功能 → `product-architecture.md` / `CHANGELOG.md` | ❌ | 收口单写 |
| schema / 流程 / 部署 / env | ❌ | 无 |

## 4. 完成判据

**档位 T2**(理由:新增生成管线与守卫,产出是静态素材与作用域样式,不碰开关默认值、权限、资金、租户隔离;外壳组件无运行时逻辑)。**基线 `# tests` = `9402`**(T00 合并 `2f719e6` 后)。

**已知基线红(T00 量出,`env-baseline.md` §3;你只需证明没有新增红)**:基线 `# tests 9402`(T00 量出 9399 + T00 新增 3),其中非 TODO 红 7 条 —— `docsEvidenceSize` 两条(「docs/ 下不许出现白名单以外、超过 300 KiB 的文件」「自清洁:在册的每一条都必须仍然超标」)· `preLaunchFixes2`「版本库里没有构建产物」· 「物证豁免不许变宽」· `stagedImportsResolve` 三条(①⑨⑩)。另有 15 条带 `# TODO PO 2026-09-24` 的既有 TODO 红。收尾 `npm test` 的 `not ok` 清单(去掉编号)必须与这 22 条逐条相同,多一条即你引入的;**不许为让它们变绿而改守卫或加豁免**(②ᵈ)。

先证明测量工具是对的:
- 素材数:脚本落地数与 `design-diff.md` §1.5 的 143 / 98 / 7 对账;**对不上先解释差**,说不清停下报。
- 三道守卫**两个方向都要断**:① `v2Styles` —— 构造一份含 `body{}`、`#app .x{}`、`@media(...){ .y{} }` 的 fixture,未加前缀的三处都必须各自红并点名;已加前缀的版本必须绿;扫描面塌成 0 要红(前置断言写下限不写等号)。② `v2Imports` —— 构造一个 `import { Button } from 'antd'` 的 fixture 必红。③ `v2Assets` —— 构造两份同内容不同名的文件必红。fixture 用构造的,不拿真实产物当唯一样本。

证伪(T2 上限 2 份,本单点名两处最易假绿的;字节级备份 → 拆 → 跑 → 恢复 → 回读,报错文案必须点名被拆项):
- **F1** 在产出 CSS 里手工加一条 `body{margin:0}` → `v2Styles` 红,点名这一条选择器与文件。
- **F2** 把 `@media` 内部的前缀处理拆掉(脚本里)并重跑生成 → `v2Styles` 红,点名 `@media` 内那条(证明守卫进得了 `@media`,不是只扫顶层)。

行为:
1. **实机(玩家页:375px 与桌面 1440 各一次)**:本单不挂路由,所以写一个**只放在 `.tmp-T01b/` 的**静态预览(或用 Playwright 直接注入外壳组件的 SSR 输出 + 产出 CSS),在 375 与 1440 各截一张与 `design-diff.md` §5 对应原稿截图并排对照;再在**同一页面里**放一个旧站常见元素(如 `<body>` 背景、一个 `h1`),证明 `.w2` 之外不受影响(贴计算样式)。截图路径写进回报。
2. 产物里 `grep -rn "chatgpt\.site\|demo_player\|connect-src\|base64," public/v2 src/components/v2` 为空(贴命令与输出)。
3. 重跑两个脚本两次,第二次 `git status --short public/v2 src/components/v2` 为空(幂等)。
4. 收尾三绿:`npm run typecheck` · `npm test` · `npm run docs:check` 各一次,末行 `EXIT=0`;写「基线 + 新增 = 终数」。**已知基线红**(若 T00 判定为环境 / 基线问题)由指挥官在派单时附上清单,你只证明没有新增红。

## 5. 文件触碰面

- 写:`scripts/v2-assets.mjs` · `scripts/v2-styles.mjs` · `package.json`(只加两行 scripts)· `public/v2/` · `src/components/v2/` · `test/v2Styles.test.ts` · `test/v2Imports.test.ts` · `test/v2Assets.test.ts` · `docs/handover-deployment.md`(一句)
- 只读:`docs/campaigns/2026-12-19-new-ui-v2/design-source/` · `docs/campaigns/2026-12-19-new-ui-v2/design-diff.md`
- **不碰** `src/app/`(含 `src/app/v2/`,T01a 的)· `src/lib/` · `prisma/` · `.claude/` · `CLAUDE.md` · `package-lock.json`

## 6. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`;别人在途的文件一个都不许动(含 `git stash`);**本单与 T01a 并行**,T01a 写 `src/app/v2/` · `src/lib/playerUiV2Config.ts` · `src/app/api/admin/tenant/route.ts` · `src/app/admin/settings/SettingsForm.tsx` · `src/app/layout.tsx` · `src/lib/trackPaths.ts` · `docs/modules.md`,你都不碰。
- 凡本单要写的 `docs/*.md`(此处是 `docs/handover-deployment.md`),**开工前逐份 `git status` 查**,在途的一份都不碰、退回并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;add + 校验 + commit 写在同一条命令里(纪律 ②ᶠ)。生成的素材文件多,`git add public/v2` 按目录加,不用 `-A`。
- 设计稿是外来文件:读它的脚本以路径参数读,不在设计稿目录里执行任何东西;设计稿的演示脚本不在 Node 里跑。
- 读 `.claude/rules/frontend-aurora.md`(玩家端规矩;`.w2` 是例外区,但字号不小于 12px 等可读性守卫照样适用,红了按 ②ᵈ 判,不许改判定)· `change-discipline.md`(本单 C 档:动手前列「验证恒定住了什么」;②ᵃ ②⁷ ②ᶻ″ 与本单的扫描类守卫直接相关)。
- 守卫红了三不许一必须(②ᵈ);证伪恢复只用字节级备份(②⁵);判绿只认退出码,不加 `head`(①″)。

## 7. 验收方式

指挥官按协议 §8.3 核验(T2:读 diff + 逐条对第 4 节 + 复证 1 份证伪;树恒等时只跑本单新增测试文件)。视觉还原由 PO 在 HS2 实机时一并看(首个可见页面合入后)。
