# T02c · /v2 外壳与公共件收尾补丁(B 档 · T2)

> 战役「新玩家前端 /v2 接入」补丁单,串行(P4 合入之后、T08 之前)。派单模式:自动(协议 §8)。plan:`docs/campaigns/2026-12-19-new-ui-v2/plan.md`(D-675 ④ · D-677 ③ · D-678 ⑥)。上游:P1 / P2 / P3 / P4 已合。

## 1. 背景

三张页面单并行时,公共件(`src/components/v2/shell/` · `src/lib/v2/`)归各自破例的那一单或不许碰,于是留下四件「页面单里先顶着、等公共件补」的事(都已在台账登记):

- **宽屏登录 / 注册弹窗背后是空的**:设计稿 PC 版是首页上盖一层登录弹窗;P1 合入时首页(P2)还没合,背后只能留空(`closing-diff-P1.md` #14)。
- **大厅宽屏空态用错了类**:设计稿用 `.pc-empty`,它与旧站全局样式撞名、`shell.css` 还没护栏,P3 先用 `.catalog-empty` 顶着,实测与设计稿差很多(宽 1120→694、字号 15→27;`closing-diff-P3.md` #15)。
- **接口包装散在页面目录**:近期获奖(`/api/feed?big=1`,P2 `pages/home/awards.ts`)、推广码预填(`/api/auth/referral-code/prefill`,P1 `V2AuthView.tsx` 里一段 `fetch`)、大厅翻页搜索(`/api/games/browse`,P3 `pages/games/browse.ts`)。约定是 `/v2` 的接口客户端只有 `src/lib/v2/api.ts` 一处。
- **首页横幅多跑了一整份首页查询**:`bannerSlides` 没导出,P2 只好调整份 `loadHomePage` 取横幅(D-675 ④)。
- **P4 实机抓到第三个撞名 `.pc-wallet`**(旧 `src/styles/pc/shell.css:109` 裸选择器,把宽屏钱包卡从 241px 压成 40px),护栏暂写在 `me.css`;撞名扫描之所以没拦住,是它只扫 `w2.css` 声明过的类,而设计稿没给 `.pc-wallet` 写规则。另有宽屏账户页少一层外壳的 `pc-profile-frame`(整体上移 7px)、`src/lib/v2/actions.ts:8` 注释还写着 `recover` 落在 page(P4 已改成弹「暂未开放」)(D-680 ②③)。

## 2. 范围 + 明确不做

做:
1. **`.pc-empty` 护栏**:照 T02 撞名护栏同法,在 `shell.css` 用 `.w2 .pc-empty{…}` 把旧站漏进来的属性拨回设计稿计算值(先量:设计稿原件与 /v2 同视口取计算样式,列出全部差异再改);`test/v2Engine.test.ts` 把 `pc-empty` 从 `OLD_CSS_PENDING` 挪到 `OLD_CSS_GUARDED` 并补对应声明断言。然后把 P3 大厅宽屏空态(`src/components/v2/pages/games/GamesLobby.tsx` 的空态 / 错误态)切到设计稿的 `.pc-empty` 结构,手机空态不动。`.pc-footer` 不动(页脚收口拍板,D-674 ②)。
2. **宽屏登录背后挂首页**:宽屏(外壳给的 `wide`)打开 `/v2/login`、`/v2/register` 时,`.pc-body` 里渲染首页宽屏视图(复用 P2 的 `HomeWide` 及其服务端取数,不另写一份),登录弹窗盖在上面,与设计稿 `pcAuth()` 一致。手机端维持 P1 现状(`#stage` 里的登录卡,D-678 ① 待 PO 收口),不改。
3. **接口包装收进 `api.ts`**:把上面三处 `fetch` 搬进 `src/lib/v2/api.ts`(同一套 `V2Result` 约定、同一句网络错误),页面改成从 `api.ts` 引;搬完页面目录里不许再出现这三个接口地址(加一条守卫)。行为不变 —— 各页现有单测原样跑绿。
4. **`bannerSlides` 导出**:`src/lib/homePage.ts` 只加 `export`(函数体一个字不改);`src/app/v2/page.tsx` 改成 `getEnabledBanners` → `bannerSlides`,不再调 `loadHomePage`。旧首页行为不变(它本来就调这个函数)。
5. **撞名扫描补盲区 + `.pc-wallet` 护栏归位**:`test/v2Engine.test.ts` 的撞名清单改成扫「`w2.css` 声明过的类 ∪ `src/components/v2/**` 与 `src/app/v2/**` 的 TSX 里实际写到 `className` 的类」,与旧站裸选择器求交;装完先看它报出 `pc-wallet`(证明补上了),再把 `me.css` 里的 `.pc-wallet` 护栏挪进 `shell.css` 的护栏节、登记进 `OLD_CSS_GUARDED`,`me.css` 删掉那段。若扫出别的新撞名,逐个量设计稿计算值补护栏,写进回报。
6. **宽屏账户页 `pc-profile-frame`**:照设计稿 `pcProfile()` 补上外壳那层框,7px 归零(只改外壳 / `me` 页包裹这一处,不动 P4 的内容)。
7. **`actions.ts:8` 注释**改成与现状一致(`recover` 在 `comingSoon.ts` 的 `COMING_SOON_ACTIONS`,弹「暂未开放」)。

明确不做:`.pc-footer` 与页脚 · 手机登录卡的位置(PO 收口)· 任何新接口或接口改动 · `src/lib/homePage.ts` 除 `export` 外的任何改动 · 优惠 / 个人中心页(P4 已合)· 旧站任何文件 · `.claude/` 规则。

## 3. 交付物

- 改:`src/components/v2/shell/shell.css` · `test/v2Engine.test.ts` · `src/lib/v2/api.ts` · `src/lib/homePage.ts`(只加 `export`)· `src/app/v2/page.tsx` · `src/app/v2/(auth)/` · `src/components/v2/pages/{home,auth,games}/` · `test/v2Home.test.ts` · `test/v2Auth.test.ts` · `test/v2Games.test.ts`
- 新:`docs/campaigns/2026-12-19-new-ui-v2/closing-diff-T02c.md`(只在有新的设计稿差异时写)

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新增 / 改玩家页 → 实机验收 | ✅ | 宽屏登录 / 注册、大厅空态,见第 4 节 |
| 新增模块 / 新文件落点 → `docs/modules.md` | ❌ | 不新增 lib 文件(`api.ts` 已有) |
| 玩家端设计 token / 组件原语 → `frontend-aurora.md` + `design-system.md` | ❌ | `.w2` 是例外区,例外句由 T10 写 |
| `docs/CHANGELOG.md` | ❌ | 战役收口单写 |

## 4. 完成判据

**档位 B · T2**(理由:外壳样式 + 公共接口客户端 + 三个页面的接线,跨 ≤2 层,不碰资金与隔离;改的是全 `/v2` 共享的件,要实机与证伪)。
**基线 `# tests` = 9692**(指挥官在 P4 合入树 `de5a57c` 全量实测,派单提交只加文档)。**已知红(17 条)**:15 条 `# TODO PO 2026-09-24` +「反方向:src/components 下每个文件都被 frontend-aurora 或 admin-design 覆盖」·「反方向:玩家端文件都被 frontend-aurora 覆盖(新建目录忘了登记会静默丢规则)」(两条都是规则 `paths:` 两行,PO 定到 T10 收口再改,D-673 ②,**本单不许碰 `.claude/`**)。收尾 `not ok` 清单(去编号)逐条贴,须与这 17 条相同;`test/falsifyScript.test.ts`「跑到一半被 SIGINT…」若偶发红(L-218),单独重跑该文件三次贴结果,不改它。

- **实机(玩家页 · 手机 375 与桌面 1440)**,一律**与设计稿原件同尺寸并排**(L-220):设计稿按第 6 节取回到 `.tmp-T02c/design-source/`,`file://` 打开对应画面(手机 `app.html` / 桌面 `pc-h5.html`),/v2 用自建租户 + 程序化玩家会话(做法照 `scripts/e2e-v2-switch.ts`),两边同视口截图拼成一张,逐项量几何(主要块的 x / y / 宽 / 高)与计算样式,差异逐条判「设计稿演示数据 / 有意偏离(说理由)/ 缺陷(当场修)」。只凭单边截图判「看起来对」不算实机。
- 渲染最小字号 ≥ 12px(按 `currentCSSZoom` 乘出来量,贴最小的三个元素及其渲染值)· 输入框渲染 16px · 中文文字的实际字体落在中文字体上(`document.fonts` 或计算样式贴一条)· 水合报错 0(在 `next dev` 上看,属性类水合错误生产构建不报)· 拉宽拉窄(375 → 1440 → 375)不掉登录 · 开关关的租户本页 404。

先证明测量工具是对的:
- 并排量几何 / 计算样式的脚本对**设计稿与 /v2 用同一个函数**取值;正式量之前,先拿一个已知必然不同的东西跑一次(例如在 `.tmp-T02c/` 的设计稿副本里把某个块的宽度改掉),确认脚本报得出这条差异,再去量真的。量字号的脚本同理:先喂一个已知 < 12px 的元素,确认它会被报出来。

证伪(T2 上限 2 份,字节级备份 → 拆 → 跑 → 恢复 → `cmp` 回读,报错点名被拆项;备份文件名以 `.log` 结尾):
- **F1** 删掉 `.w2 .pc-empty` 护栏里一条关键声明 → `v2Engine` 守卫红并点名 `pc-empty` 与那条声明。
- **F2** 在 `src/components/v2/pages/home/` 下临时加回一行 `fetch('/api/feed?big=1'` → 新守卫红并点名该文件。

行为(各贴关键行原文):
1. 宽屏 1440 打开 `/v2/login` 与 `/v2/register`:背后是首页宽屏视图、弹窗位置与设计稿 `pcAuth()` 并排一致;关闭弹窗(设计稿的关闭按钮)回到首页;登录成功照旧回 `next`。手机 375 登录页与改前逐块一致(P1 的并排图对照)。
2. 大厅宽屏空分类(如链游)与设计稿 `.pc-empty` 并排:宽、字号、位置一致(贴改前 / 改后量值)。
3. 首页横幅、近期获奖、注册页推广码预填、大厅翻页搜索各走一遍,结果与改前一致(页面行为不变)。

收尾三绿:`npm run typecheck` · `npm test` · `npm run docs:check` 各一次,末行 `EXIT=`;写「基线 + 新增 = 终数」。

## 5. 文件触碰面

- 写:`src/components/v2/shell/shell.css` · `test/v2Engine.test.ts` · `src/lib/v2/api.ts` · `src/lib/homePage.ts`(仅 `export`)· `src/app/v2/page.tsx` · `src/app/v2/(auth)/` · `src/components/v2/pages/home/` · `src/components/v2/pages/auth/` · `src/components/v2/pages/games/` · `src/components/v2/pages/me/me.css` · `src/components/v2/pages/me/MePage.tsx`(仅外框)· `src/lib/v2/actions.ts`(仅注释)· `test/v2Me.test.ts` · `test/v2Home.test.ts` · `test/v2Auth.test.ts` · `test/v2Games.test.ts` · `docs/campaigns/2026-12-19-new-ui-v2/closing-diff-T02c.md`
- 只读:`docs/campaigns/2026-12-19-new-ui-v2/` 其余文件 · `src/styles/` · `src/app/globals.css` · `src/lib/banners.ts` · `scripts/e2e-v2-switch.ts`
- **不碰** 旧站任何文件 · `src/app/api/` · `src/lib/` 下除 `src/lib/v2/api.ts` 与 `src/lib/homePage.ts`(仅 `export`)外的文件 · `src/app/v2/offers/` · `src/components/v2/pages/offers/` · `src/components/v2/pages/me/` 下除 `me.css`(删 `.pc-wallet` 护栏)与 `MePage.tsx`(仅补 `pc-profile-frame` 包裹)外的文件 · `src/components/v2/common/` · `public/v2/` · `.claude/` · `prisma/`
- **敏感目录**:`src/lib/`(`homePage.ts` 只加 `export`;读一遍 `src/lib/CLAUDE.md`)
- 端口:**3590–3599**。

## 6. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`;别人在途的文件一个都不许动(含 `git stash`)。本单串行;碰到第 5 节以外的写面就停下报。
- **`git commit` 之前先 `git diff --cached --stat`**;add + 校验 + commit 写在同一条命令里(纪律 ②ᶠ)。临时目录 `.tmp-T02c/` 不入库(它不被忽略,别 add);证伪备份文件名以 `.log` 结尾。
- **`src/app/v2/**` 下每个 `layout.tsx` / `page.tsx` 的第一句必须是 `await requirePlayerUiV2()`**(D-668;`test/playerUiV2Config.test.ts` 钉着)。
- 照 `docs/campaigns/2026-12-19-new-ui-v2/v2-page-pattern.md` 写页面:类名原样保留、`data-action` 接公共件、素材 `/v2/assets/…`、演示文字与演示账号一律不搬、**设计稿模板末尾的 `.bottom-nav` 删掉不搬**、公共件(第 5 节那张表)不许自己写。参考模板在 `docs/campaigns/2026-12-19-new-ui-v2/templates/view-<名>.html`。
- **旧站撞名**:`.pc-empty` 护栏就是本单第 2 节第 1 项;`.pc-footer` 不动。做法见 `v2-page-pattern.md` §1 第 8 条。
- **中文显示规范(PO 2026-12-19 明示)**:一切按中文显示标准做,手机端尤其注意 ——
  - 字体栈照设计稿(`PingFang SC, Microsoft YaHei, Noto Sans CJK SC` 等中文字体在前);中文文字不许落到只有拉丁字形的字体上;
  - **渲染字号 ≥ 12px**(设计稿按 750 宽画、手机整页缩放 0.5,源码 24px 才渲染 12px;用 `currentCSSZoom` 乘出来量,别只看声明值);
  - **输入框渲染 16px**(D-673 ⑨,PO 选 B);
  - 界面上不许出现英文占位文案、英文报错或未翻译的接口字段名;金额、日期按中文习惯显示(金额 `$` 前缀走 `money.ts`)。
- 金额只用 BigInt 最小单位,展示走 `src/lib/money.ts`,不许 `number` / `parseFloat` 参与。
- 读 `.claude/rules/frontend-aurora.md`(首渲染不取浏览器值、弹窗 `createPortal`、文案不指方位)与 `.claude/rules/multi-tenant-isolation.md`(取数只信会话或 Host 的租户)。
- 设计稿原件已移出工作树(D-673 ①):要并排对照时按 `docs/campaigns/2026-12-19-new-ui-v2/design-source/README.txt` 的命令 `git show 7e8edf1:…` 取到 `.tmp-T02c/design-source/`,用 Playwright 以 `file://` 打开、所有 http/https 请求 abort。
- **差异留档(D-673 ⑦)**:凡实现时与设计稿不一样的地方(取了 PRD / 接口口径而没照设计稿的、设计稿没有而接口必需补的),逐条写进本单自己的 `docs/campaigns/2026-12-19-new-ui-v2/closing-diff-T02c.md`(表格:视图 · 设计稿怎样 · 实现怎样 · 为什么 · 需不需要 PO 收口拍板),T10 汇总给 PO。不许写进 `design-diff.md`(三张单并行会撞)。
- 守卫红了三不许一必须(②ᵈ);证伪恢复只用字节级备份,恢复命令里不许出现 `git`(②⁵);判绿只认退出码(①″);证伪红了核报错文案点名被拆项(②ᵉ)。
- 端口只用本卡给的那一段;判端口读 `/proc/net/tcp`;起站 `node scripts/withTestEnv.mjs -- npx next dev -p <端口>`,只杀自己的 PID,收尾确认端口空。**5432 不通就停下报,不许启动或停止任何 Postgres 簇**(L-219)。只连 `betting_test`;夹具自建租户 + 独有域名(照 `scripts/e2e-v2-switch.ts`),跑完清并回查为 0。
- 回报里把实机关键行、并排截图路径、证伪关键行原文贴进来 —— 工作区合入后会删(L-221)。

## 7. 验收方式

指挥官按协议 §8.3 核验(T2:读 diff + 逐条对第 4 节 + 复证 1 份证伪 + 合并树全量重跑),并亲自看并排截图(L-220)。
