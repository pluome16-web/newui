# 战役 · 新玩家前端 /v2 接入(首批:不动钱的页面)

> 指挥官会话产出(2026-12-18 开,云端)。**这是活文档,也是唯一状态** —— 会话断了,新开一个指挥官从这里接着读。
> 战役令:`campaign-order.md`(本目录;原 `docs/campaigns/draft-2026-12-19-new-ui-v2.md`,`ad579ea` 吸收,不留两份)。
> PRD:`docs/prd/2026-12-19-new-ui-v2-integration.md`。设计稿原件:`design-source/`(`7e8edf1` 入库,只读)。
> 派单模式:**自动**(协议 §8),云端执行。

**下一步:走查 33 条已筛(D-693,`verify/T09/walkthrough.md`):13 条缺陷 → T09a 品牌外泄 ‖ T09d 后台开关已派;T09b(外壳与页面细节十条,原 T09c 并入,D-695)卡已写,T09a 合入后派;其余 20 条进收口前 PO 实机清单(§8.6 硬停点,修单全合入后一次给)。战役外 X3 画像指标 ‖ X5 11 条既有红分诊已派(D-694);X4 后台逐笔记录已派(Q8 A,D-696);T08a 已合 `471dee6`;两列按 D-684 收口再定(材料 `rewards-credit-map-P4b.md` §2 七问);亏损返现:**X1b 已合 `d421b7a`(D-689)**;**X2 报表重复计已合 `cddeb90`(D-690)**;存量量级要在生产只读跑 PRD §6.2 ①(需有生产权限的人);§7 Q1 终答 C:收口再定(D-684)。** 已合:T00′ T00 T01b T01a T00c T02 T00d T02b P2 P1 P3 P4 T02c P4b;设计稿原件已移出工作树;已知红 17 条(规则 `paths:` 2 条,PO 定收口处理 + 15 TODO)。

## 0. 战役令摘要(全文见 `campaign-order.md`,已拍板项照单全收)

- **目标**:租户开关打开后,`/v2` 能用真实账号登录 / 注册,看到真实游戏分类、优惠与个人信息,视觉交互与设计稿一致(手机 / 电脑一套代码);旧玩家端零变化;开关关时 `/v2/*` 全部 404。
- **边界**:不做充值 / 钱包充值 / 提现 / 转账;不改后台 antd 页面(除一个开关);不引入新框架 / 状态库 / 组件库;不自建游戏容器;不替换旧玩家端。
- **PO 已拍板**:战役令「聊天中已拍板的决定」#1–#6 + PRD §11 A–F,不重问。开工对齐新增的 4 项见 §5 裁决台账 D-659 ~ D-662。

## 1. 开工时核实过的事实(2026-12-18,只读取证)

| # | 事实 | 取证(命令 → 输出) | 影响 |
|---|---|---|---|
| F1 | 战役文件只在 `feature/new-ui` 上;会话分支原停在 `main`(`05a4be3`),已快进到 `71fa3e8` | `git branch -a --contains 71fa3e8` → `remotes/origin/feature/new-ui`;`git merge --ff-only origin/feature/new-ui` → `05a4be3..71fa3e8 Fast-forward` | 集成分支见 D-662 |
| F2 | **HS0 ① 已满足**:Prisma 引擎下载域名可达 | `curl …binaries.prisma.sh/all_commits/4c784e32…/debian-openssl-3.0.x/libquery_engine.so.node.gz.sha256` → `200` | T00 不再被 HS0 卡住;T00 仍要实跑 `prisma generate` 复核 |
| F3 | **HS0 ② 已满足**:设计稿已入库 `design-source/`(pc-h5.html 8202770 B · app.html 4768181 B) | `ls -la design-source/`;`git log --oneline` → `7e8edf1 设计稿原件入库` | T00′ 第一步「提交设计稿」已不需要,直接拆解 |
| F4 | 仓库形状与协议假设不同:git 根是 `/home/user/newui`,项目在子目录 `betting/`;默认分支叫 `main`,**没有 `master`** | `git -C .. rev-parse --show-toplevel` → `/home/user/newui`;`git branch -a` → 无 master | 协议里所有 `master` 换成集成分支(§4);见 L-213 |
| F5 | 取号工具 `scan-campaign-ledger.mjs --next D` 在本仓库**拒绝出号**;换 ref 调用则**静默读到 0 份**(路径少了 `betting/` 前缀) | `--next D` → `fatal: Not a valid object name master`;`collectLedgerSources(…,{ref:'HEAD'})` → `sources= 0 … exists, but not 'docs/campaigns/…'` | 本战役取号临时用工具自带的工作树扫描(工作树干净 = HEAD、只有一棵 worktree):`scanCampaignLedgers(scopeFiles())` → `nextD D-659 nextL L-213`;修工具搭车 T00(L-213) |
| F6 | **优惠列表、首页横幅没有玩家侧读取接口**;旧页面在服务端直接调 lib | `ls src/app/api/promotions` → 只有 `apply` `enroll`;`(promo)/promotions/page.tsx:4` `import { listPlayerPromotions }`;`src/app/page.tsx:52` `<BannerCarousel slides={data.banners} />` | D-661:v2 用服务端组件调同一份 lib |
| F7 | 有现成只读接口:`/api/games/browse`(参数 `hall` `q` `sub`)、`/api/account/profile`(含 `username`)、`/api/account/stats`、`/api/wallet`(`balance`)、`/api/notifications`、`/api/announcements`、`/api/feed` | `grep -rn "export async function GET" src/app/api/{games/browse,account/profile,account/stats,notifications,announcements,feed,wallet}` → 各 1 行;`browse/route.ts:37-39` | T02 的「页面 ↔ 接口对照表」以此为起点 |
| F8 | `isBare` 在 `src/app/layout.tsx:80`,现为 `isAdminSurface(pathname) \|\| pathname.startsWith('/play')` | `sed -n 70,90p src/app/layout.tsx` | T01a 改这一行 |
| F9 | 机器 4 核 / 15 GB(草稿写 2 核 / 7 GB);Node 22.23.5;`node_modules` 未装;Postgres 客户端与服务端程序在 | `nproc` → 4;`free -g` → 15;`node -v`;`ls node_modules \| wc -l` → 0;`which psql`;`ls /usr/lib/postgresql/*/bin` | T00 要 `npm ci`、起库;验证仍过重活闸串行 |

## 2. PO 验收清单(≤10 条,业务语言;批 plan 时一并批 —— D-659)

| # | 条目 | 覆盖任务 | 须开浏览器 |
|---|---|---|---|
| A1 | 运营在后台「租户设置」打开「启用新版玩家前端(/v2)」后,玩家访问 `/v2` 看到新首页;关掉后 `/v2` 下任何地址都是「页面不存在」,旧站一切照旧。只有有租户设置权限的后台账号能改这个开关 | T01a · T01b | ✔ |
| A2 | 从没配过这个开关的租户,`/v2` 打不开(默认关) | T01a · T01b | ✔ |
| A3 | 玩家在 `/v2` 用真实账号登录、注册新账号都成功;登录后首页显示自己的昵称和余额 | P1 · P2 | ✔ |
| A4 | 输错密码、账号被锁、需要两步验证三种情况,各看到接口给出的提示;需两步验证的能输码完成登录 | P1 | ✔ |
| A5 | 手机宽度是手机版布局,电脑宽度(≥1024px)是电脑版布局;拉宽拉窄不会掉登录 | T02 · P1–P4 · T08 | ✔ |
| A6 | 访客能看首页、6 个游戏大厅、优惠列表;点个人中心或进游戏会先去登录,登录后回到刚才要去的地方 | T02 · P1 · P3 · P4 | ✔ |
| A7 | 游戏大厅里是本租户真实上架的游戏;点游戏进入现有游戏页,能正常开玩 | P3 | ✔ |
| A8 | 页面上 28 个尚未接入的入口(提款、转账、客服等)点了都弹「暂未开放」,不跳走、不报错 | T02 | ✔ |
| A9 | 租户 A 开了 `/v2`、租户 B 没开:B 的域名下 `/v2` 打不开;A 的 `/v2` 里游戏、优惠、账号都是 A 的 | T01a · T01b · T08 | ✔ |
| A10 | 外观与交互与设计稿一致;设计稿里的演示账号、外链不出现在页面上;旧玩家端除了「`/v2` 不套旧顶栏」之外一字未变 | T00′ · T01b · T08 · 审计 | ✔ |

## 3. 任务拆解(按协议 §3.1 聚类;档位 = 流程 A/B/C · 验证 T0–T3)

| 任务 | 面 | 档位 | 交付物 | 文件触碰面 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| **T00 云端环境就绪 + 取号工具修正** | 环境 / 脚本 | B · T1 | 起本地 PG、`npm ci`、`prisma generate`、建 `betting` / `betting_test`、`db push`、seed;记基线(`# tests` · typecheck);`env-baseline.md`;**搭车(L-213)**:`scan-campaign-ledger.mjs` 认得出子目录与非 master 分支,读不到即拒绝(不许静默 0 份),带守卫 | `scripts/scan-campaign-ledger.mjs` · `test/campaignLedger.test.ts` · 本战役目录 `env-baseline.md`;不碰 `src/` | plan 批准 | **已合 `2f719e6`**(子代理末提交 `52d1d3d`;3 个文件均在触碰面;基点含派单提交;合并后 `campaignLedger` 33/33、`--next D` 出 `D-665`;证伪「读到 0 份就拒绝」指挥官复现红并点名;`.env` 4 个密钥类值在提交差异与日志中命中 0;两库在;树恒等,T1 不重跑全量)。注:派出时台账未标「已派」,替换串没对上,本轮补正 |
| **T00′ App 版差异清单 + 设计稿拆解** | 文档 | A · T1 | 从 `design-source/` 重做拆解(模板 / 素材 / 样式 / 脚本清单);逐页对比 App 与 PC/H5 手机视图,出《差异清单》(PO 在 HS2 确认) | 只读 `design-source/`;只写本战役目录 `design-diff.md` 与 `extract/`(拆解产物清单,不入大文件) | plan 批准 | **已合 `c1853f0`**(子代理末提交 `61cdf7e`;交付 `design-diff.md`;核验:基点含派单提交 · 只 1 个文件 · 日志 5 份末行均 `EXIT=` · `info/*` 计数指挥官复算 27/18(全文 38/19 多出的是脚本里的 `info/${name}`)· 合并后 `docs:check` EXIT=0;树恒等,T1 不重跑全量)|
| **T00c 基线红清零(仓库形状)** | 测试 / 脚本 | B · **T2**(改守卫判定形状要证伪,升一档;L-216 并入后范围扩为数同类)| `stagedImportsResolve` 三条按仓库前缀取路径(L-215,L-213 同形第 2 次 → 升级判据);`docsEvidenceSize` 自清洁与「物证豁免不许变宽」两条按守卫自己的规矩删掉本仓库里不存在的在册项;**不碰**设计稿体积那两条(等 PO,HS3-1) | `test/stagedImportsResolve.test.ts` 及其取数处 · `test/docsEvidenceSize.test.ts` 的登记表 · 「物证豁免」登记表(派单时取证文件名)| T00;排在 T01 批之后串行 | **已合 `ed47e8f`**(D-669)|
| **T00d 仓库形状余下两处** | 脚本 / 测试 | B · T2 | `scripts/changelog-completeness.mjs`(提交检查,本仓库恒跳过)与 `scripts/release-notes.mjs`(发布说明:schema / 依赖 / 环境变量三栏在本仓库恒误判)改用 `scripts/repo-shape.mjs`,各配两种仓库形状的测试;`scan-campaign-ledger.mjs:446` 收敛到同一取法 | 上述三文件 · `test/` 对应测试 · `test/deployPipeline.test.ts`(仅当其文本守卫要跟着改)| T00c;排在 T02 之后串行(D-669)| **已合 `79f2095`**(D-671)|
| **T01a 开关与配置面** | lib · 接口 · 后台 · 布局 | C · **T3**(开关默认值、权限键) | `src/lib/playerUiV2Config.ts` + 单测;`/api/admin/tenant` zod 加键;后台租户设置加开关(含手抄 `interface`);`layout.tsx` `isBare` 一行;`trackPaths` 豁免登记;旧文件改动清单逐行对 | `src/app/v2/layout.tsx` · `src/app/v2/page.tsx`(占位)· `src/lib/playerUiV2Config.ts` · `src/app/api/admin/tenant/route.ts` · `src/app/admin/settings/SettingsForm.tsx` · `src/app/layout.tsx` · `src/lib/trackPaths.ts` · `test/` 对应文件(D-664)| T00 | **已合 `b33265f`**(D-668)|
| **T01b `/v2` 外壳 + 素材 / 样式管线** | 玩家 UI 地基 | C · T2 | `src/app/v2/layout.tsx`(读开关、`notFound()`);素材拆成文件进 `public/v2/assets/`(去重、不内联);设计稿样式 → `.w2` 作用域的转换脚本 + 产物;守卫(`.w2` 之外无选择器 · `/v2` 不 import antd) | `src/components/v2/` · `public/v2/` · `scripts/v2-*` · `package.json`(两行)· `test/v2{Styles,Imports,Assets}.test.ts` · `docs/handover-deployment.md`(一句)(D-664:不写 `src/app/`)| T00 · T00′ | **已合 `a98b66e`**(子代理末提交 `47b7315`;238 个路径全在触碰面,其中素材 228;指挥官独立复查:禁带串 0 · 排除的 20 个素材 0 个落地 · SVG 无脚本 / 事件 / 外链 · 同内容哈希 5 对 = 登记的 `KNOWN_DUPLICATES`;合并后新守卫 20/20;复证 F1(`w2.css` 尾加 `body{margin:0}` → `v2Styles` 红并点名 `w2.css:1278 body`),恢复 `cmp` 一致;树恒等不重跑全量。偏离 4 处均接受:`#app` 映射成 `.w2 #app`、演示二维码 `demoqr0–5` 入排除表、5 对同内容异名素材两份都留、关键帧加 `w2-` 前缀)|
| **T02 交互引擎(公共件独占)** | 玩家 UI 公共件 | C · T2 | 视图路由、弹层 / 提示 / 登录层、轮播、「暂未开放」映射表(28 项)、接口客户端 `src/lib/v2/`;**页面 ↔ 数据对照表**(按 D-661:首屏数据走服务端 lib,交互走现有接口;列「缺字段」) | 以卡第 5 节为准:`src/app/v2/layout.tsx` · `src/components/v2/` · `src/lib/v2/` · `test/v2*.test.ts` · 本目录 `data-map.md` `v2-page-pattern.md` `templates/` | T01a + T01b | **已合 `63b6e34`**(D-670)|
| **T02b 外壳基础样式** | 玩家 UI 公共件 | B · T2 | 旧站 html/body/img 基础样式漏进 `.w2`(`line-height` 24/21px vs 设计稿 `normal`;`img` `max-width:100%` / `vertical-align:middle`;`tab-size` / `appearance` / 点按高亮):在 `shell.css` 里按 T02 撞名护栏同法拨回,375 与 1440 各与设计稿并排对一次 | `src/components/v2/shell/shell.css` · `test/v2Engine.test.ts` · `verify/T02b/`(给 PO 的并排截图)| T02;排在 T00d 后、P 批前(D-670 ⑤)| **已合 `16ab7ac`**(D-672)|
| **T02c 外壳收尾补丁** | 玩家 UI 公共件 | B · T2 | `.pc-empty` 护栏 + 大厅宽屏空态切过去 · 宽屏登录 / 注册背后挂首页 · feed / 推广码预填 / 大厅翻页三处接口包装收进 `api.ts` · `bannerSlides` 导出、首页只调它(D-675 ④ · D-677 ③ · D-678 ⑥) | 见卡第 5 节(`shell.css` · `api.ts` · `homePage.ts` 仅 export · 首页 / 认证 / 大厅页面目录与测试)| P4 之后串行 | **已合 `ebc26ad`**(D-685)|
| **P4b 「我的」两列口径摸底** | 调研 | A · T0 | 列出每条让玩家现金钱包增加的入账路径,建议归「返水返佣 / 彩金优惠 / 都不算」,标出要 PO 定的细项(D-683)| 只写 `rewards-credit-map-P4b.md` | P4 已合 | **已合**(D-685)|
| **X1 亏损返现重复扣减(战役外 · 真金)** | 营销 / 资金 | C · T2 | 第一段:私有库复现(对照组 + 实验组)+ 数同类 + 消费方影响 + PRD;第二段(PO 批 PRD 后)改代码 + E2E + `flows.md`(D-686)| 第一段只写 PRD 与 `verify/X1/repro.md` | 无(与 T08 并行,写面不相交)| 第一段已合(D-687);**X1b 已合 `d421b7a`**(D-689)|
| **X2 活动 ROI 报表现金返现重复计(战役外)** | 报表 | B · T1 | 同一组占位行让 ROI / 下钻把周期结算现金算成双倍花费(PO 定另开,D-688)| 卡已写(`task-X2-活动报表现金返现重复计.md`)| X1b 合入 | **已合 `cddeb90`**(D-690)|
| **P1 认证页** | 玩家页 · 认证 | C · T2 | 登录(空 / 已填 / 出错三态,含两步验证 428、锁定提示)、注册、回跳;只调 `/api/auth/*`;底栏「充值」未登录提示先登录;输入框渲染 16px | `src/app/v2/(auth)/` · `src/components/v2/pages/auth/` · 破例 `src/lib/v2/actions.ts`(充值一行)· `shell.css`(追加一条)· `test/v2Engine.test.ts`(D-673 c · D-674)| T02 | **已合 `d8aff68`**(D-678)|
| **P2 首页** | 玩家页 | B · T2 | 访客 / 已登录首页、横幅(整图)、未读角标、近期获奖(现有 `/api/feed?big=1`)、分类照显 | `src/app/v2/page.tsx` · `src/components/v2/pages/home/` | T02 | **已合 `a3b9267`**(D-675 · D-676)|
| **P3 游戏大厅 ×6** | 玩家页 | B · T2 | 电子 / 视讯 / 捕鱼 ×2 / 彩票 / 体育 / 链游;点游戏跳现有游戏页(未登录先登录,`?play=` 服务端查目录);侧栏首页 / 游戏判定调 `v2DockActive` | `src/app/v2/games/` · `src/components/v2/pages/games/` · 破例 `PcFrame.tsx`(`sideState`)(D-670 ④)| T02 | **已合 `0590b97`**(D-677 · D-679)|
| **P4 优惠 + 个人中心** | 玩家页 | **C** · T2 | 优惠列表(只读,申请 / 报名跳旧页;倒计时新加坡时区、数到停止报名)、个人中心(加入第 N 天按租户时区;统计九格逐格找现有口径,缺即停)、「收回额度」暂未开放 | `src/app/v2/offers/` · `src/app/v2/me/` · `src/components/v2/pages/{offers,me}/` · 破例 `src/lib/v2/comingSoon.ts`(加 `recover`)| T02 · **P1 合入** | **已合 `de5a57c`**(D-681;数据概览两列待 §7 Q1)|
| **T08 集成回归** | 全局 | C · T2 | 关卡前全量回归(协议 §8.5,一次性私有库)· 手机 / PC 两宽度实机 · 旧站零变化核对 | 只读;红项另派修单 | P1–P4 | **已合 `d978f4d`**(D-690:A1–A9 过,A10 两红 → T08a + §7 Q6)|
| **T08a 手机首页「近期获奖」空态竖排** | 首页 | A · T1 | T08 查出:375 无获奖数据时空态 8px 一字一行(选择器 `.f46>.f48` 命中不了实际结构)| 卡 `task-08a-首页近期获奖空态竖排修复.md` | T08 | **已合 `471dee6`**(D-691)|
| **T09a /v2 品牌外泄** | 外壳 / 首页 / 登录 | B · T1 | 走查 #10:logo 与公告条写死设计稿那家「W国际 / W.CC」→ 换成本租户 logo(没配显示品牌名)与本租户公告(同旧站来源与可见范围) | 卡 `task-09a-v2品牌外泄修复.md` | T09 | **已派**(基线 9717,D-693)|
| **T09b /v2 外壳与页面细节十条** | 外壳 / 首页 / 大厅 / 我的 / 优惠 | B · T1 | 走查 #6 #8 #9 #13 #15 #17 #19 #21 #25 #30(含原 T09c,D-695)| 卡 `task-09b-v2外壳与页面细节十条.md` | T09a(同文件 PcFrame / HomeMobile)| 卡已写,T09a 合入后派(端口 3670–3679)|
| ~~T09c /v2 页面细节~~ | — | — | 并进 T09b(D-695:两张要改同一批文件,并行必撞)| — | — | 不单开 |
| **T09d 后台开关冲掉未保存修改** | 后台 | A · T1 | 走查 #2 | 卡 `task-09d-后台新版开关冲掉未保存修改.md` | T09 | **已派**(基线 9717,D-693)|
| **X3 画像奖金指标排除现金返现占位行(战役外)** | 画像 | B · T1 | Q4 A:`profileMetrics.ts:116-133` 用同一条判别排除 | 卡 `task-X3-画像奖金指标排除现金返现占位行.md` | — | **已派**(基线 9717,D-694)|
| **X4 后台锁定奖金逐笔记录排除占位行(战役外)** | 后台 | A/B · T1 | Q5 A:`api/admin/bonus-grants/route.ts:98-99`;玩家奖金中心与 AI 客服不动 | 卡 `task-X4-后台奖金逐笔记录排除现金返现占位行.md`(Q8 A:抽屉与独立页一起)| — | **已派**(基线 9717,端口 3710–3719,D-696)|
| **X5 11 条既有回归红分诊(战役外)** | 多域 | 分诊 · 只读 | Q7 A:逐条判根因(夹具 / 环境 / 真缺陷),出分诊件与修单建议 | 卡 `task-X5-既有回归红分诊.md` | — | **已派**(D-694)|
| **T09 走查 → 验收 ‖ 审计** | 只读 | — | 走查清单 → `docs/reviews/REVIEW-*.md` ‖ 审计报告(战役令 §4 八条) | 只读 | T08 | **走查已派**(D-691);验收 ‖ 审计在走查筛完之后 |
| **T10 收口** | 文档 / 规则 | B · T1 | `product-architecture` · `modules`(`docs:sync`)· `data-model#租户配置` · `CHANGELOG` · `frontend-aurora.md` 与 `CLAUDE.md` 样式例外句(**原文 PO 过目**,HS2 一并给)· 开 PR 到 main(不合) | `docs/` · `.claude/rules/frontend-aurora.md` · `CLAUDE.md` | T09 通过 | 待批 |

**阶段与并行(D-660)**:`T00 ‖ T00′` → `T01a ‖ T01b`(T01b 接开关那一步等 T01a 合入)→ `T02`(独占)→ `P1 ‖ P2 ‖ P3`,P4 在任一路让出后补上(≤3 路)→ `T08` → 走查 → `验收 ‖ 审计` → `T10`。
并行两两触碰面按第 5 节路径机械求交为空才同批派;**公共件只在 T02**,P 单要动公共件 → 停下回报,指挥官派补丁单串行做(D-660)。
**拿不准的划分我自己定了**:T01b 的 `src/app/v2/layout.tsx` 归 T01b 而非 T01a,因为 T01a 只交开关读取函数、T01b 调它 —— 这样 T01a 不碰 `src/app/v2/`,两张卡触碰面不相交。

## 4. 本环境对协议的适配(实现层,指挥官定;依据见 §1)

1. **「master」一律读作集成分支 `claude/intelligent-archimedes-a8jbbx`**(D-662)。合并验证:`git worktree add --detach <目录> <集成分支>`,在 `<目录>/betting` 里跑 `npm run typecheck` / `npm test`;快进后**推集成分支**(不碰 main)。
2. **子代理工作区一律由指挥官预建**:`isolation: "worktree"` 的起点是远端默认分支(`main`,不含本战役文件),所以按尾注 D-548 / D-551 预建 `git worktree add -b <分支> <目录> <派单提交>` + 软链 `node_modules` / `.env`,子代理只在该目录读写。
3. **取号**:T00 修好工具之前,用 §1 F5 的工作树扫描,前提是取号那一刻 `git status --short docs/campaigns` 为空且 `git worktree list` 只有主树;不满足就不取号、先提交。
4. 推送只推集成分支;**合并到 main 永远是 PO 的**(HS5)。

## 5. 裁决台账

| 编号 | 裁定 | 理由 / 取证 | 落地位置 | 谁执行 |
|---|---|---|---|---|
| D-659 | PO 验收清单 = PRD §4 八条改写成业务语言 + 补两条(访客范围与 28 个未开放入口 · 进游戏与登录回跳),共 10 条,见 §2 | PO 2026-12-18 选推荐项(战役令 §8-1) | 本 plan §2;关卡验收输入包 | 指挥官 |
| D-660 | `src/components/v2/` 公共件与 `src/lib/v2/` 归 T02 独占;P 单只写 `src/app/v2/<页>/` 与 `src/components/v2/pages/<页>/`,要动公共件就停下回报、由补丁单串行做;**T01a ‖ T01b、P1 ‖ P2 ‖ P3(P4 补位)按草稿并行,视为 PO 对这两批的并行明示**(`verification-tiers.md` §7「按次批」) | PO 2026-12-18 选推荐项(战役令 §8-2) | 本 plan §3;各 task 第 5 节 | 指挥官 |
| D-661 | v2 首屏数据(优惠列表、横幅等)由服务端组件调旧页面用的**同一个 lib 函数**取,不新增玩家接口;交互与写操作走现有接口。缺的纯只读字段指挥官裁,碰口径 / 资金转 PO(HS3) | PO 2026-12-18 选推荐项(战役令 §8-3);取证见 §1 F6 F7 | T02 对照表;P2 P4 派单 | 指挥官 · T02 |
| D-696 | **PO 答 Q8 选 A;派 X4;四个子代理撞用量上限后续上。** ① PO 2026-12-21 10:31Z 在指挥官会话里回「A」= 后台下钻抽屉与独立「奖金发放记录」页一起不再列现金返现占位行。X4 卡:Prisma 查询要一份与 `LOCKED_GRANT_ROWS` 等价的写法,放在它旁边并用真值表测试钉成同一个(合入清单第 6 条);按 id 取单 / 作废不改,只登记(作废占位锚属真金题)。② T09a / T09d / X3 / X5 四个子代理昨日中途撞用量上限停下,改动在;容器重启致 5432 不通,指挥官按 §4 命令重启 Postgres 后原样续上。续上时给了两条附注:T09d 的 `tsconfig.json` 被 `next dev` 自动加了一行 `.next-T09d` 类型路径(在触碰面外,须字节级恢复、不入库);X5 工作树根出现一个 336K 的 `newui/betting/node_modules/…` 游离目录(查来源、删、自曝)| PO 原话「A」;卡检 verdict / live 皆空 | §3 X4;§7 Q8 关闭 | 指挥官 · X4 · T09a · T09d · X3 · X5 |
| D-695 | **T09c 并进 T09b,一张卡十条。** 写卡时逐条找代码落点:原 T09b 的 #8(首页手机版下载钮)· #19(优惠页返回)· #21(分享,要与「我的」页共用一份)与原 T09c 的 #9(首页 / 我的头像)· #17(优惠卡片)· #25(我的周期)落在同一批文件(`HomeMobile.tsx` · `OffersPage.tsx` · `MePage.tsx`),两张并行必撞 → 合成一张 B 档卡,T09a 合入后在其提交上派。#15 宽屏搜索的修法卡里给了默认(不在大厅时进大厅并自动打开搜索面板,因为面板要厅列表、也与手机底栏「再点一次游戏 = 搜索」一致),设计稿另有画法以设计稿为准。卡检初次指出缺「桌面实机证据」条款,已补 | 卡 `task-09b-v2外壳与页面细节十条.md`(卡检 verdict / live 皆空)| §3 T09b / T09c | 指挥官 · T09b |
| D-694 | **D-693 提交补上;T09a ‖ T09d 改在 `f61884d` 重派;写 X3、X5 卡并派;X4 停在 §7 Q8。** ① D-693 那条合并命令没产出提交(原因没查实:当时 `-q` 吞了输出,重跑时同一套暂存区校验通过、提交成功),但后面的分号命令照跑:走查 worktree 已删,T09a / T09d 分支建在了**不含任务卡**的 `54a520f` 上 —— 子代理尚未派出,无写入;已删两分支,在 `f61884d` 重建并派出(提示里整段粘贴尾注,不靠占位符)。② X3(B · T1,端口 3700–3709):画像完成率 / 复充两条查询复用 `LOCKED_GRANT_ROWS`,营销依赖度不动;卡检通过。③ X5(只读分诊 · T1,端口 3720–3729,一次性库 `betting_test_x5`):11 条逐条判根因 + 引入提交 + 建议单,不修;卡检初次指出缺「先证明测量工具是对的」,补了对照组(先跑两条已知会过的步骤)。④ X4 写卡时核到同一接口也喂独立的「奖金发放记录」页,Q5 选项没覆盖这一页 → §7 Q8,不替 PO 选 | 物证:`git log` `f61884d`;两张卡;`plan.md` §3 / §7 | §3 X3 / X4 / X5;§7 Q8 | 指挥官 · T09a · T09d · X3 · X5 · PO(Q8)|
| D-693 | **PO 答 Q4–Q7(全选推荐);走查 33 条筛完;派 T09a ‖ T09d。** ① PO 2026-12-20 在指挥官会话选择题里原样答:Q4「Separate small fix」· Q5「Admin list only」· Q6「Not a defect for now」· Q7「Accept and triage apart」→ 开 X3 / X4 / X5 三张战役外单(待写卡);Google 字体请求进收口待拍板;**验收判据补一句:全量回归与战役起点 `aac049f` 同一组 11 条失败、零新增即算过**。② 走查(§8.5′)33 条,按 PRD / `closing-diff-P1..P4` / `design-diff.md` 已定口径逐条筛:13 条缺陷(#10 白标品牌外泄 —— logo 与公告条写死设计稿那家;#6 宽屏横幅压扁;#8 手机下载钮压在底栏下;#9 两处头像不一;#13 大厅残留假状态栏;#15 宽屏搜索只在大厅有效;#17 手机优惠卡点了没反应;#19 直开优惠页「‹」离站;#21 宽屏分享好友无反应;#25 手机周期默认无选中;#30 宽屏弹窗有拖拽条;#2 后台开关冲掉同页未保存修改)→ 四张修单 T09a–d;其余 20 条(已定但要 PO 亲眼确认的 + 拿不准的)进收口前 PO 实机清单,**重点:#14 大厅轮播是设计稿素材、图里印着 w.cc 标**。③ T09a(B,端口 3660–3669)与 T09d(A,3690–3699)先派;T09b / T09c 与 T09a 同文件,等它合入。④ 走查子代理自曝 6 条原文照抄进 `verify/T09/walkthrough.md` | PO 原话即上述四个按钮;物证 `verify/T09/walkthrough.md` + 13 张截图 | §3 T09a–d / X3–X5;§7 Q4–Q7 关闭 | 指挥官 · T09a · T09d · PO |
| D-692 | **全量回归聚合完成:本战役新增失败 0。** r6(终点 `d978f4d`,继续跑模式,只在一次性 worktree 打补丁)189 步 ✓178 ❌11;r7 同补丁在战役起点 `aac049f` 186 步 ✓175 ❌11;两边失败步骤 diff 为空。11 条 = 前 4 条(兄弟路径守卫 · 返水明细按场馆 · D05 写死日期 · 原因必填文案)+ 7 条 HTTP 类(人工入账 · 审批闸接线 · 六合彩导入 / 期次 · 不明来款 · 客服代建单 · 对账回补),都在战役触碰面之外。两轮一次性库都已删(回查只剩 `betting_test`)。§7 Q4–Q7 一次问 PO | 物证:`verify/regression-b1/summary.md` · `r6-vs-r7.md` | §7 Q7 | 指挥官 · PO |
| D-691 | **T08a 合入;派 T09 走查。** ① T08a(T1)核验:合并树 9717(9716+1)只有已知红 17;指挥官另做证伪(结构不动、只把空态字号改回 16 设计像素)→ 新守卫红「空态字号不是 28 设计像素」;修前修后并排图看过(375 访客 / 已登录都从竖排 8px 变单行居中 14px,有数据与 1440 不变)。子代理把这一形态登记进 `v2-page-pattern.md` §1 第 9 条。② 本战役任务全部合入 → 按协议 §8.5′ 派**走查子代理**(只读,一次性 worktree,端口 3650–3659,只连 `betting_test`,夹具跑完清):以玩家 / 运营身份把 /v2 每条流程从头走到尾,只记停顿、不判对错。筛完后:能修的派修单,拿不准的进收口前 PO 实机清单 | 物证:`verify/T08a/commander-merge-check.txt` | §3 T08a / T09 | 指挥官 · 走查子代理 |
| D-690 | **X2 与 T08 合入;派 T08a;回归 r5 第 4 条既有红;r6 改继续跑。** ① X2(T1)核验:合并树 9716(9709+7)只有已知红 17;新 E2E 合并树全绿;指挥官只拆「下钻锁定趋势」一处 → 只红那一条;ROI 修前修后图看过(实验活动名义 / 实际成本 $35→$0,现金 $35 不变)。偏离卡的「`OR ruleId IS NULL`」一支指挥官接受:保留旧 Campaign 时代无规则号的历史发放,不是新口径。子代理按「遇到即停」报了两题(画像完成率 · 逐笔记录与玩家奖金中心)→ §7 Q4、Q5。② T08 只读报告合入:A1–A9 过;跨租户、关开关 404、旧站零变化、三处口径都过;A10 两红:375 首页「近期获奖」空态竖排(指挥官看图并核源码确认)→ 派 **T08a**(A · T1,基线 9716,端口 3640–3649);/v2 继承根布局 Google 字体请求 → §7 Q6(PO 题,涉及旧站面)。子代理自曝一次夹具会话 token 进了它的日志与工具输出,已抹、已删会话、夹具已删,未入库。③ 回归 r5(终点 `d7bda13`)144 步过后停在「原因必填 HTTP E2E」:期待文案在 `aac049f` 与终点源码里都不存在、脚本与路由自 `aac049f` 未改 → 第 4 条战役前既有红(静态证据,未在旧代码上起实例重跑)。④ r6 起改「继续跑」模式(只在一次性 worktree 打补丁,不入库),一次列全失败步骤,免得一轮撞一条 | 物证:`verify/X2/commander-merge-check.txt` · `verify/T08/commander-merge-check.txt` · `verify/regression-b1/summary.md` | §3 X2 / T08 / T08a;§7 Q4–Q7 | 指挥官 · T08a · PO(Q4–Q7) |
| D-689 | **X1b 合入 `d421b7a`;派 X2;回归聚合 r1–r4 结论。** ① X1b 核验(T2):src 非注释改动只有净亏 ②b 一条 where;合并树 typecheck / docs:check EXIT=0,`npm test` 9709(9706+3)只有已知红 17;新 E2E 合并树全绿、残留 0;指挥官另做一份证伪(排除标记拼错 `cashbak`)→ 实验组「被扣 2 倍」红,字节级恢复 cmp 通过;实机 `/promotions` 修后 $965/$67.55、还原修复 $930/$65.10。子代理没跑 `e2e-promo-dry-run`(连生产只读库),指挥官同意。② X2 派单(B · T1,基线 9709,端口 3630–3639)。③ 回归聚合遇红即停,分四轮跑到「D05法币逐笔复核」,**三条红在派单前代码 `aac049f` 上报错逐字相同 = 战役前就有**:兄弟路径守卫对 elitehubz vipXp 疑似误报 · 返水明细按场馆筛选合计含别的场馆(可能真缺陷)· D05 写死 9 月日期疑似随日历漂移;都不在本战役触碰面,**收口验收前要 PO 判**(另开单 / 记为例外)。r5 从 D05 之后接着跑 | 物证:`verify/X1b/commander-merge-check.txt` · `verify/regression-b1/summary.md`(base / head 同文对照)| X1b 卡;X2 卡;§7 | 指挥官 · X2 · PO(收口前) |
| D-688 | **PO 2026-12-19 在指挥官会话选择题里批亏损返现修复 PRD 并答四问(均选推荐)**:① 批修法 A(净亏 ②b 排除 `sourceType='cashback'` 占位行,对空值安全;写入侧不动);② ROI 报表重复计**另开 B 档单**(X2,X1b 合入后派,写面避开同一批文件);③ 已少发的**先在生产只读跑 PRD §6.2 ① 看量级,再定补不补;起算 2026-09-18**;④ **上线即生效,不设开关**。落地:PRD 状态改「已批」、§-1 答复列填实;派 **X1b**(C · T2:`cashback.ts` 一处 where + 注释 · 新真库 E2E 接聚合器 · ④′ 守卫改写 + 新守卫 · `flows.md` 一句与消费方清单 · CHANGELOG;四条证伪照 PRD §8);存量那一步**指挥官与子代理都没有生产只读权限**,合入后作为「需要你操作」交给 PO | PO 拍板。取证:AskUserQuestion 四问的原样答复(Approve fix A · Separate task · Measure first · On at once)| PRD;X1b 卡;X2(待写);§7 Q3(关闭)| 指挥官 · X1b · X2 · PO |
| D-687 | **X1 第一段合入:亏损返现「同一笔现金扣两次」复现成立**。私有库 `betting_test_x1`(已删,回查不在)走真实入口 `runSweepExecutorForTenant`:对照组(锁定奖金档)发 5000 → 下一期净亏被扣 5000(1 倍);实验组(现金档)发 3500 → 被扣 7000(2 倍,②a +3500、②b +3500);再拨到下一期真结算:实发 6160,只扣一次应为 6405(差 245 = 7% × 3500)。数同类:重叠只来自 `promoGrantCore.ts:150`(`creditCash.grant`)+ `:170` 占位 `BonusGrant` 这一处,但覆盖全部周期结算现金档(亏损返现 · 救援金 · 累计存款阶梯);消费方 5 个,真金 2 个(周期结算真发 · 玩家申请制报价);起点 2026-09-18(净亏开始扣活动奖金);旁证:活动 ROI 报表把同一笔算成双倍花费。PRD 推荐修法 A(净亏 ②b 排除 `sourceType='cashback'` 占位行,写法须对 NULL 安全;不动写入侧、幂等锚照旧),另列 B–D 与回归 / 证伪计划;`/prd-review` 由子代理在同会话自审(SKILL 原文允许),结论「可开工」—— **自审不等于 PO 批**。转 PO(§7 Q3,HS):批不批 PRD 与修法 A · ROI 报表同批还是另开 · 存量补不补与从哪天起 · 上线即生效还是加开关 | 实现层(合入、复现判定)/ 转 PO(PRD 与四问,真金)。取证:`verify/X1/repro-run3-nextperiod.log` 原文「对照组:发放 5000,下一期净亏被扣 5000(= 1 倍)」「实验组:发放 3500,下一期净亏被扣 7000(= 2 倍)」「实发=6160 … 若只扣一次应为 6405」(该 .log 不入库,原文抄在 `verify/X1/repro.md`);指挥官回读 `promoGrantCore.ts:150` / `:170` 与 `cashback.ts:82` / `:89` 四行属实 | `docs/prd/2026-12-19-cashback-double-deduct.md`;`verify/X1/repro.md`;§7 Q3;X1 第二段 | 指挥官 · X1 · PO |
| D-686 | **PO 2026-12-19 答 §7 Q2 选 A:「1 先复现再修」**(另一会话 15:21:52Z 写下、经该会话转来,回答的正是指挥官转去的这道选择题)。落地:开战役外真金单 **X1**,分两段 —— 第一段只读产品代码:一次性私有库 `betting_test_x1` 上复现(锁定奖金档作对照组,扣一次;现金档作实验组,疑似扣两次;两组结果不分开即停下报)· 数同类(还有谁同时写 `creditCash.grant` 与 `ruleId` 非空的 COMPLETED `BonusGrant`)· `netLossByUser` 各消费方受影响面 · 存量少发的只读 SQL 草稿(不执行)· PRD(修法 ≥ 2 个 + 推荐;「存量补不补、从哪天起」写成选择题给 PO)+ `/prd-review` 自审;第二段待 PO 批 PRD 后另派(CLAUDE.md:C 档 PRD 审完才许动手)。卡放在本战役目录是因为指挥官写面只有 `docs/campaigns/` 与 `docs/prd/`,与 /v2 无依赖,与 T08 并行 | PO 拍板(开单)/ 实现层(两段拆法、私有库、对照组设计)。取证:D-685 所列代码位置;`docs/flows.md` 「现金与锁定分两条查、互不重叠」一句的前提只覆盖 `grantLockedBonus`,没有覆盖现金档的占位 `BonusGrant` | X1 卡;§7 Q2(关闭);T10(战役外单不进收口)| 指挥官 · X1 · PO |
| D-685 | **T02c 外壳收尾补丁合入(`ebc26ad`,含返修 `210aa27`)· P4b 口径摸底合入**。T02c 返修落地:宽屏 `/v2/login` `/v2/register` 侧栏「首页」选中(`PcFrame.sideState` 的 `WIDE_HOME_BEHIND` 两条,刻意不同与收敛条件写在注释;手机底栏不变,实测 375 底栏不选中)· 优惠页与个人中心共用 `useV2ProfileFrame`(实测优惠 `.pc-head` 下边距 20px、标题 y=101,与设计稿同;离开后类摘掉)。返修中途 5432 因容器重启断开,子代理按规矩停下,指挥官恢复 `/home/user/pgdata` 簇后续跑。P4b:平台现金入账路径 12 条 + 存量 1 条 + 「前一步」6 条,`postJournal` 35 个调用点归类等式闭合;7 条归属题按 D-684 **不现在问**,原样进 T10「收口待拍板」(材料 `rewards-credit-map-P4b.md` §2);§5 提的 `Posting @@index([accountId, createdAt])` 属实现单的事,收口定口径后再议。**P4b 顺带读出一处疑似真金缺陷(本战役范围外)**:周期返现发现金时同时写 `RewardGrant`(`creditCash.grant`,`ruleId` 非空,`promoGrantCore.ts:150`)与占位 `BonusGrant`(COMPLETED,`ruleId` 非空,`:170-180`),而亏损返现净亏的两项扣减(`cashback.ts` 扣减②a `rewardGrant` 与 ②b `bonusGrant`,`:79-91`)都会算到这一笔 → 返现现金在下一期净亏里被扣两次、返现少发;`docs/flows.md:779-780` 称两条查询「互不重叠」与代码不符。指挥官已读代码确认两处写入与两项扣减都在,**未实测**;是否开单、优先级属 PO(真金)→ §7 Q2 | 实现层(T02c / P4b 合入)/ 转 PO(返现疑似缺陷;七问进收口)。取证:T02c 合并树(`8d6d51a` + `cmdr/v2-T02c`)typecheck / docs:check `EXIT=0`,`npm test` `# tests 9706` = 9704 + 2,非 TODO 红 2 条 = 已知;**指挥官复证两次**:首轮删 `.w2 .pc-wallet` 护栏 → `not ok 71` / `not ok 124` 点名 `display:block`;返修后把优惠页 `useV2ProfileFrame` 换成普通 `useRef` → `not ok 15 …优惠页宽屏正文没挂外框` `EXIT=1`,两次 `cmp` 恢复;**亲看并排图**:1440 优惠页标题位置与设计稿同、1440 登录背后首页 + 侧栏首页选中、链游空态一致;P4b 只一个文件、抽查 3 处「文件:行号」回读属实 | `verify/T02c/`;`rewards-credit-map-P4b.md`;§7 Q2;T08 卡(待写);T10 | 指挥官 · T08 · T10 · PO |
| D-684 | **§7 Q1 终答 C:「返水返佣」「彩金优惠」两列先空着(显示「—」),收口时再定口径**,推翻 D-683 的执行安排。时间线:PO 在另一会话 12:34Z 答 C;本会话 15:06:11 点按钮 A;另一会话把「两次答复不一致」的说明给 PO 后,PO **15:06:38Z 再次写下「先空着,收尾再定」**,并经该会话转来、写明「这是最终答复」—— 以最后一次、亲手写的、专门回答这个分歧的答复为准。落地:两列维持「—」;进 T10「收口待拍板」清单;已派的只读摸底 P4b 照常完成,产出 `rewards-credit-map-P4b.md` 作为收口时拍板的材料(不写代码,不另开实现单);若 PO 其实要 A,一句话即可改回 | PO 拍板。取证:跨会话消息原文(user 引文 at 2026-12-19T15:06:38Z「先空着,收尾再定」)| §7 Q1;P4b;T10 卡 | 指挥官 · T10 · PO |
| D-683 | **PO 2026-12-19 15:06 UTC 在本会话确认 §7 Q1 选 A**(此前另一会话转来「先空着,收尾再定」= C,12:34Z;PO 随后在本会话两次点 A,第二次是指挥官专门请其确认后的答复,以此为准):「返水返佣」= 已领取入账的返水 + 已入账的推广返佣;「彩金优惠」= 已入账的活动奖励 / 彩金;按入账时间、租户时区切日(同「实际盈亏」窗口)。指挥官落地:先派只读摸底单 **P4b**,把所有让玩家现金钱包增加的路径列全并标出归属不明的细项(亏损返现 · 锁定彩金按发放还是转可用 · 人工调额 · 签到 / VIP 礼金 / 里程碑等)—— 这些归属是口径,属 PO;摸底回来一次问完,再开实现单(C 档:新读函数在 `src/lib/`)。两列在此之前仍显示「—」 | PO 拍板(口径方向)/ 实现层(拆成摸底 + 实现两步)。取证:`prisma/schema.prisma` `model RewardGrant` 的 `sourceType` 注释列了 8 种来源(deposit|manual|cashback|checkin|milestone|vip|referral|promo)、`primitive` 三种(其中 `accrueClaimable` 只进待领账户、不是入账到钱包)—— 归属并非一望而知 | P4b 卡;§7 Q1;实现单(待写);T10 | 指挥官 · P4b · PO |
| D-682 | T02c 首次回报(`76733fa`)裁定:① Q1 宽屏登录 / 注册背后已挂首页,而侧栏「首页」不选中(设计稿选中)→ **指挥官裁 A**:只改 `PcFrame.tsx` 的 `sideState`,宽屏下 `/v2/login` `/v2/register` 算首页;手机底栏判定 `v2DockActive` 不动(手机登录卡背后是空白,D-678 ①,底栏不选中与画面一致)。这是 D-670 ④「侧栏首页 / 游戏判定调底栏那份」的**刻意不同**,理由与收敛条件写进 `sideState` 注释(收敛 = 手机登录也改成浮层挂首页时);② Q2 优惠页同样少 `pc-profile-frame`(`.pc-head` 下边距 13 vs 20、标题 y 94 vs 101)→ **指挥官裁 A**:同法在 `OffersPage.tsx` 补,两页共用一个挂类的小函数,不各写一份;写面扩 `src/components/v2/shell/PcFrame.tsx`(仅 `sideState` 与注释)· `src/components/v2/pages/offers/OffersPage.tsx`(仅外框)· `test/v2Offers.test.ts`;均属「照设计稿」的实现层(D-673 ⑦);③ 其余接受:`.pc-empty` 护栏按计算样式全属性比对差 0 项 · 三个接口包装进 `api.ts` 并带形状闸 · 横幅取数一份 `homeBanners.ts` 三页共用 · 撞名扫描补「/v2 TSX 写到的类」后只多出 `pc-wallet` · `v2Games` 两条旧断言钉的是 P3 当时写面、与本卡正面冲突,改写并保留行为断言(②ᵈ 红错了修守卫,理由写在测试注释);④ 个人中心钱包卡比设计稿低 27px 源自 VIP 卡高 133 vs 160 → 记 `closing-diff-T02c.md`,收口定 | 实现层。取证:分支基点含 `e77e0bc` · 23 个文件全在触碰面 · 入库 `.log` 0;**合并树**(`e77e0bc` + `76733fa`)typecheck / docs:check `EXIT=0`,`npm test` `# tests 9704` = 9692 + 12,非 TODO 红 2 条 = 已知;**指挥官复证**(删 `shell.css` 的 `.w2 .pc-wallet{…}` 护栏)→ `not ok 71 …护栏缺「display:block」` 与 `not ok 124 …shell.css 的 .pc-wallet 护栏少了 display:block` `EXIT=1`,`cmp` 恢复;**亲看并排图**:1440 登录背后首页与设计稿同形、侧栏「首页」未选中(即 ①);1440 链游空态与设计稿一致 | T02c 返修;`closing-diff-T02c.md`;T10 | 指挥官 · T02c |
| D-681 | **P4 优惠与个人中心合入(`de5a57c`,含返修 `d9dd8d3`)并派 T02c**。返修落地:「实际盈亏」三格接 `memberMoneyTotals(…).netCents`,窗口左界复用 `reportWindow.tzWindowStartUtc`(按租户时区切日)、右界此刻,服务端三次调用、无新接口,取数失败该格「—」并记服务端日志;「刷新」加 `router.refresh()`;「返水返佣」「彩金优惠」六格仍「—」等 §7 Q1。新增收口待 PO:负号用 ASCII `-`(旧 `StatsCard` 用 U+2212)· 负数与正数同色(设计稿未给负数色)→ `closing-diff-P4.md` #15b #15c。子代理提交说明里的「选 B」指 D-680 ① 指挥官裁的 B(接实际盈亏),**不是 PO 对 §7 Q1 的答复**。T02c 基线填 9692,即派 | 实现层。取证:分支基点含 `6c3b76b` · 15 个文件全在触碰面 · 入库 `.log` 0;**合并树**(`ef6368a` + `cmdr/v2-P4`)typecheck / docs:check `EXIT=0`,`npm test` `# tests 9692` = 9660 + 32,非 TODO 红 2 条 = 已知;**指挥官复证**(窗口天数写死 1,近 3 / 7 天退化成今日)→ `not ok 11 - 数据概览窗口:近 3 天 / 近 7 天…` `EXIT=1`,`cmp` 恢复;子代理实机两局夹具(租户今日赢 +2500 分落在 UTC 前一日、5 天前输 −5000 分)三周期与直调逐一一致,夹具残留 0;**亲看并排图**:me 375 / 1440 与设计稿同形,今日 `+$25.00`、另两格「—」;offers 375 白卡 + 标题(D-680 已记)。物证 `verify/P4/` | `verify/P4/`;`closing-diff-P4.md`;T02c 卡;§7 Q1;T10 | 指挥官 · T02c · T10 · PO |
| D-680 | P4 首次回报(`a92527a`)裁定:① 「我的 · 数据概览」九格:「实际盈亏」三格有现成且已在玩家端用的唯一口径 `memberMoneyTotals(…).netCents`(派彩 − 投注,玩家视角)→ **指挥官裁 B,返修接上**(窗口按租户时区切日);「返水返佣」「彩金优惠」六格平台没有按今日 / 近 3 天 / 近 7 天给玩家看的现成口径(返佣只有终身与按月 / 昨日;返水三种口径各异;彩金只有扣减用合计与最近 50 笔)→ **HS3 转 PO**(§7 Q1),定之前显示「—」;② 偏离接受:`.pc-wallet` 撞名(旧 `src/styles/pc/shell.css:109` 裸选择器把宽屏钱包卡压成 40px)护栏先写在 `me.css` → **T02c 挪进 `shell.css`,并补撞名扫描只看 `w2.css` 的盲区**(扫 /v2 TSX 实际用到的类)· 两页各补底栏高度(`.pc-footer` 待收口)· VIP 卡三处字号抬到 12px · 退出 / 刷新连点闸(实测加闸前 2 次 POST、2 条 `user.logout`)· 背景复用 P3 `LOBBY_SURFACE`;③ 宽屏账户页少 `pc-profile-frame`(整体上移 7px)与 `actions.ts:8` 过期注释 → 并入 T02c;④ 旧 `/promotions` 结束日按 UTC 显示、报名接口不校验 `endsAt` → 记 `closing-diff-P4.md`,收口 PO 定 | 实现层(①前半 ②③)/ 转 PO(①后半 ④)。取证:分支基点含 `6c3b76b` · 15 个文件全在触碰面 · 入库 `.log` 0;**指挥官试合并树**(`330a00c` + `a92527a`)typecheck / docs:check `EXIT=0`,`npm test` `# tests 9689` = 9660 + 29、非 TODO 红 2 条 = 已知;**指挥官复证 F1**(`dayKey` 偏移 ×0)→ `not ok 1 - 加入天数:按租户时区切日…` `EXIT=1`,`cmp` 恢复;**亲看并排图**:me 1440 几何与设计稿一致、九格「—」;offers 375 卡片无图(设计稿是各活动专属图,M8 通用底图设计稿里没有 → 白卡 + 标题,记 closing-diff)| P4 返修;T02c 卡;§7 Q1;T10 | 指挥官 · P4 · T02c · PO |
| D-679 | **P3 游戏大厅合入(`0590b97`,含返修 `d87830f`)**。返修落地:`/v2/games` `/v2/games/:x` 进 `NOT_TRACKED`(与 P1 的两行相邻,指挥官合并时两边都留)· 遮罩守卫改为每套前端各恰一处(F3 证伪点名第二处)· 顺手收掉宽屏卡 `title={g.maskLabel ?? …}` 这处守卫漏网的第二画法 · 封面:夹具里自研游戏本就无图(`imageUrl=null`),旧大厅有渐变 + emoji 兜底而 /v2 只铺纯色 → 照抄旧 `gameGrad` 色表(不 import:旧文件经图标库传递引入 antd,/v2 禁),单测逐 code 对拍 309 个钉回唯一口径 | 实现层。取证:合并树(主树 `4be3d4d` + `cmdr/v2-P3`,`trackPaths.ts` 相邻插入冲突机械合并)typecheck / docs:check `EXIT=0`,`npm test` `# tests 9660` = 9627 + 33,非 TODO 红 2 条 = 已知;**指挥官复证**(`v2PlayHref` 目录查不到的 code 改成直接拼 `/games/<code>`)→ `not ok 15 - 回跳:目录里查不到的 code 不许跳…` `EXIT=1`,`cmp` 恢复;**指挥官亲看并排图**:375 / 1440 外壳、分类栏、厂商条、卡片网格位置与设计稿一致,封面兜底与旧大厅同色。物证 `verify/P3/` | `verify/P3/`;`closing-diff-P3.md`;T02c(`.pc-empty`);T10 | 指挥官 · T02c · T10 |
| D-678 | **P1 登录与注册页合入(`d8aff68`)**。裁定:① Q1 手机登录卡放 `#stage`(卡的写法)而非设计稿的 `#auth-layer` 浮层 —— **接受(a)**,理由:服务端直出首帧就有表单;代价(背后是空白遮罩而非上一页、底栏可点、整体高 62px)记 `closing-diff-P1.md` #9,收口 PO 定;② 偏离接受:登录成功「先跳再 refresh」(按卡的顺序实机红,有红日志)· `trackPaths.ts` 登记 `/v2/login` `/v2/register` 两行(不登记即红,同 D-668 ①;P3 也在改同处,合并时机械合)· 输入框规则带 5 个 `:not()` 才压得过旧站 + 宽屏一条媒体查询 · 手机 5 处行内样式摆位置 · 页面私有动作 `captcha-refresh` · 推广码预填接口包装暂放页面目录 · `verify/P1/` 并排图由子代理入库(卡第 5 节未列,物证性质,每张 ≤67KB,接受);③ 邮箱框不放(两份原件 `grep -c 邮箱` / `email` 均 0);④ 收口待 PO:邀请码可编辑(#5)· 注册须勾条款(#6,旧站无)· 「记住密码」只记账号名(#8);⑤ 跨租户会话打开登录页只有静态守卫 → T08 实机补;⑥ 开补丁单 **T02c**(外壳公共件,串行):宽屏 / 手机登录背后挂首页(P2 已合)· `.pc-empty` 护栏 + P3 宽屏空态切过去(D-677 ③)· `api.ts` 收编 feed 与推广码预填两个包装 · 导出 `bannerSlides` 让首页只调它(D-675 ④) | 实现层(①②③⑤⑥)/ 收口转 PO(①④)。取证:合并树(主树 `16e40f5` + `cmdr/v2-P1`)typecheck / docs:check `EXIT=0`,`npm test` `# tests 9627` = 9577 + 50,非 TODO 红 2 条 = 已知;**指挥官复证 F2**(删 `shell.css` 手机输入框 `32px!important`)→ `not ok 68 - 输入框字号…` `EXIT=1`,`cmp` 恢复;**指挥官亲看并排图**(L-220):375 登录卡与设计稿同形、背后空白(即 ①),1440 注册弹窗与设计稿一致、多一行验证码 | `verify/P1/`;`closing-diff-P1.md`;T02c 卡;T08 卡;T10 | 指挥官 · T02c · T08 · T10 · PO(收口)|
| D-677 | P3 首次回报(`5a143e9`)裁定:① `/v2/games` 与 `/v2/games/:x` 不在埋点白名单(新红)→ 进 `NOT_TRACKED`,理由同 `'/v2'`,写面扩 `src/lib/trackPaths.ts` 两行给 P3(D-668 ① 先例);② 「维护中」遮罩守卫(`gameHall.test.ts`)要求全站一处画法,/v2 是第二处(新红)→ 守卫改成**每套前端各恰一处**(旧端 `GameTile.tsx` · /v2 `maskText.tsx`),注释写明原判定为何要改,P3 做并证伪 —— 属 ②ᵈ「红错了修守卫」,放宽的是范围定义不是加豁免;③ 宽屏空态要用撞名类 `.pc-empty` → 本单先用 `.catalog-empty`(实测与设计稿差:宽 1120→694、字号 15→27),**P1 合入后开补丁单 T02c** 给 `.pc-empty` 补护栏并切过去;④ 棋牌 / 原创 / 加密指数三厅在 /v2 无入口、搜索为全站搜索、大厅横幅用设计稿静态图 → 记 `closing-diff-P3.md`,收口 PO 定(D-673 ⑦);⑤ 指挥官看 `pair-*-slots.png` 发现游戏封面是纯色块 → 要 P3 核夹具图字段与旧大厅同款显示,旧站有图而 /v2 无图即当场修 | 实现层(①②③⑤)/ 收口转 PO(④)。取证:分支基点含 `9ca341c` · 11 个文件全在触碰面(`PcFrame.tsx` 仅 `sideState`)· 入库 `.log` 0 · 子代理 `npm test` `# tests 9587` = 9557 + 30,非 TODO 红 4 条 = 已知 2 + 上述 ①② · 指挥官亲看 375 / 1440 并排图:外壳与分类栏、厂商条位置一致 | P3 返修;T02c 卡(待写);`closing-diff-P3.md`;T10 | 指挥官 · P3 · PO(收口)|
| D-676 | **P2 首页合入(`a3b9267`,含返修 `85405b6`)**。返修两处已落:获奖卡缩略图位放游戏名(14px,长名一行截断不撑高)· `e2e-v2-switch.ts` 的首页标志改成 `data-screen="guest"` 并实跑 6 组通过、残留 0。`closing-diff-P2.md` 18 条差异,10 条收口待 PO | 实现层。取证:合并树(主树 `ca6cacf` + `cmdr/v2-P2`)typecheck / docs:check `EXIT=0`,`npm test` `# tests 9577` = 9557 + 20,非 TODO 红 2 条 = 已知;**指挥官复证 F2**(`awards.ts` 金额改成直接拼 `$`)→ `not ok 9 … 近期获奖金额格式走 money.ts` + `not ok 19 … 首页文件不自己拼 $` `EXIT=1`,`cmp` 恢复;**指挥官亲看并排图**(L-220):375 / 1440 几何与设计稿一致,返修后获奖卡不再空白。物证:`verify/P2/`(两张压缩并排图 + 量测 / 行为 / E2E / 合并核验摘录)| `verify/P2/`;`closing-diff-P2.md`;T10 | 指挥官 · T10 |
| D-675 | P2 首次回报(`baed896`)裁定:① Q1 获奖卡缩略图(接口不给图)取 **C**:缩略图位置放游戏名文字,收口时 PO 定是否扩接口给图 —— 指挥官看 `pair-375-home.png` 那块是整片空白,不能这样合,**返修**;② Q5 `scripts/e2e-v2-switch.ts` 断言占位页文字「新版玩家前端」,首页替换后必红 → 写面扩这一处给 P2,判据改成首页稳定标志并实跑该 E2E;③ Q2 宽屏「盈亏」格不放(金额口径,收口 PO 定)· Q3 近期获奖只含自研游戏,接受并记 closing-diff · Q4 首页不加「眼睛」(设计稿首页无此控件,卡写错);④ 偏离接受:登录态读外壳 `member`(口径只留一份)· 横幅调整份 `loadHomePage`(`bannerSlides` 未导出,收敛 = 补丁单导出后只调它)· 页面级 `home.css` 抬三处 <12px 字号(行内样式被 `playerFontScale` 守卫拦)· feed 取数暂放页面目录,`api.ts` 收编留补丁单 | 实现层(①②④)/ 收口转 PO(①③ 记 `closing-diff-P2.md`)。取证:分支基点含 `9ca341c` · 10 个文件全在触碰面 · 入库 `.log` 0 · 子代理日志 `npm test` `# tests 9577` = 9557 + 20、非 TODO 红 2 条 = 已知 · 指挥官亲看 `pair-375-home.png` / `pair-1440-home.png`:几何与设计稿一致,375 获奖卡空白 | P2 返修;`closing-diff-P2.md`;T10 | 指挥官 · P2 · PO(收口)|
| D-674 | P 批四张卡定稿与派单(实现层,依 D-673):① D-673 d 改为**每张 P 卡各写自己的 `closing-diff-P<n>.md`**(三张并行写同一份 `design-diff.md` 必撞),T10 汇总成「收口待拍板」给 PO;② **页脚(牌照 / 合作方标志 / 版权年份 / DOUYUFont)首批不做**,按 D-673 ⑦ 记录、收口一次性拍板(T01b 已把 `license.svg` / `partner*` / `demoqr` 排除出素材);③ 档位:P1 升 **C**(碰认证入口 + 两处公共件破例)、P4 升 **C**(统计九格读资金口径,猜错就是给玩家看错的钱数),P2 / P3 维持 B;④ 公共件破例逐张钉死只许动哪一行:P1 `actions.ts` 充值一行(未登录 = 「请先登录」,已登录仍「暂未开放」,沿用现有弹层类型)+ `shell.css` 输入框 16px 一条 + `test/v2Engine.test.ts`;P3 `PcFrame.tsx` 的 `sideState`(断言写进自己的测试,不碰 `v2Engine.test.ts`,避开 P1);P4 `comingSoon.ts` 加 `recover`;同批并行的三张写面两两不相交;⑤ 撞名类 `.pc-empty` / `.pc-footer` 要用时 P 单停下报(护栏在 `shell.css`,本批由 P1 独占);⑥ 「近期获奖」走现有 `/api/feed?big=1`(租户作用域、名字打码、按租户大奖倍数过滤;只覆盖自研游戏,三方大奖缺口记 `closing-diff-P2.md`);⑦ P4 倒计时先核「停止报名」是否就是 `PlayerPromotion.endsAt`(data-map M9 写「缺」已过期:该字段在 `promoPlayer.ts:154` / `:500`),不是且要加字段才能表达 → 停下报;⑧ 端口 P1 3550–59 · P2 3560–69 · P3 3570–79 · P4 3580–89 | 实现层。取证:四张卡守卫一行判定均 `verdict:null · live:null · docTable:true · touch:true`;派单提交见本行所在提交 | P1–P4 卡;T10 卡(汇总 `closing-diff-P*.md`)| 指挥官 · P1–P4 · T10 |
| D-673 | **PO 2026-12-19 答 HS2 / HS3 九问**(经 PO 另一会话转来、PO 点了「允许」;原文要点逐条):① 设计稿原件 **A**:移出工作树,只留提交 `7e8edf1` —— 指挥官已执行(`git rm` 两份 + `design-source/README.txt` 写明取回命令,脚本用 `--src`),两条体积红转绿;② 规则 `paths:` 两行 **B**:留到收口(T10)再改,先记录 —— 两条已知红保持到 T10;③「收回额度」**A**:弹「暂未开放」;④ 打开 /v2 **A**:只记审计,不进放松管控审批;⑤ 展示口径:货币 **$(美元)** · 「近期获奖」**新设计稿里有就放** · 租户没有的分类 **照设计稿照样显示** · 注册选填邮箱 **按设计稿,有就放、没有就不放** · 活动倒计时 **按新加坡时区,「结束」指停止报名** · 「加入第 N 天」**按商户(租户)自己的时区** · 「我的」统计 **照设计稿**;⑥ 底栏「充值」:**未登录点击提示先登录**;充值页本身与它的跳转链接**留到最后一次性做**(新前端有登录后,已登录点仍弹「暂未开放」,直到那一单);⑦ D1–D7 与页脚(牌照 · 合作方标志 · 版权年份 · DOUYUFont):**全部差异完整记录,收口时一次性拍板;原则上一切以新设计稿的功能安排为准**,以后围绕新设计稿的功能加任务、调整开发结构;⑧ 已知悉(12px 兜底);⑨ 手机输入框字号 **B:渲染 16px**;另:**一切按中文显示的标准,手机端尤其注意字体与字号规范** | PO 拍板(范围 / 口径 / 真金边界均为 PO 的)。指挥官据此的实现层裁定:a.「照设计稿」类(近期获奖 · 分类照显 · 统计)遇到平台**没有现成口径**的数(如设计稿「实际盈亏」「彩金优惠」的算法),P 单停下报,不自造口径(D-661 不新增接口仍有效,服务端调现有 lib);b. 分类照显而租户没有该类游戏 → 进大厅显示设计稿自己的空状态,不隐藏、不报错;c. ⑥ 的「未登录提示先登录」改的是 T02 公共件 `src/lib/v2/actions.ts` 里「充值」那一项,**破例划给 P1**(P1 做登录,同一单交付登录与它的入口;P2 / P3 不碰该文件,D-660 的独占仍对其余公共件有效);d. ⑦ 由 P 单各自把实现时取的设计稿做法逐条记入 `design-diff.md` 新增的「收口待拍板」节,T10 汇总给 PO;e. 中文排版规范写进每张 P 卡第 6 节(中文字体栈、12px 下限、输入框 16px、不出现英文占位文案)。取证:原件移出后主树 `npm test` `# tests 9557` · 非 TODO 红 2 条(仅 `paths:` 两条) | 本 plan §3 §7;`design-source/README.txt`;P1–P4 卡;T10 卡 | 指挥官 · P1–P4 · T10 |
| D-672 | T02b 合入(`16ab7ac`)。① 偏离接受:量具多一层「把 /v2 实际加载的两份样式表注进设计稿原件、14 画面 × 375/1440 逐元素比」,据此多拨回 4 条同源泄漏(svg 对齐 · input 内边距 · 搜索框 appearance / outline-offset)—— 与卡的目的一致;`.pc-side` 的 `transition` 改成设计稿计算值;元素级拨回用 `.w2 img` 这类(0,1,1)而非两个类,**理由成立**:要高于旧站元素选择器、又低于设计稿自己的 `.w2 .x` 类规则,有测试钉;② 子代理停下的 Q1「手机端输入框字号:旧站 `globals.css` 防 iPhone 聚焦放大的 `font-size:16px !important` 把设计稿 26px 压成 16px,缩放 0.5 后渲染约 8px,低于 12px 下限」= 与既有决定冲突,**转 PO(HS2-⑨,推荐 B:渲染 16px,守下限也不放大)**,挡 P1;③ `.pc-footer` 撞名留给首个用它的页面单补护栏(T02 已登记 `OLD_CSS_PENDING`);④ 本单唯一一条新红是**指挥官的卡**缺「桌面」二字(活战役卡守卫 `taskSpecCriteria`),已改卡(`8257633`),合并树无新红 | 实现层(①③)/ 转 PO(②)。取证:合并树 typecheck / docs:check `EXIT=0`,`npm test` `# tests 9557` = 9544 + 13,非 TODO 红 4 条 = 已知;**指挥官复证**:删 `.w2 img` 的 `max-width:none` → `not ok 71 … 「.w2 img」拨回 max-width` `EXIT=1`,`cmp` 恢复;**指挥官亲看并排图**(L-220):`verify/T02b/pair-1440.png` 外壳侧栏 / 顶栏 / 标志与设计稿一致,`pair-375.png` 底栏一致,内容区空白 = P 批未做 | §7 HS2-⑨;P1 卡;首个用 `.pc-footer` 的 P 卡 | 指挥官 · P1 · PO |
| D-671 | T00d 合入(`79f2095`)。① 偏离接受:行为 1 在 `git clone --shared` 的临时克隆里跑(生成器输出目录写死 `docs/releases/`,卡不许写)· `--name-only` 加 `-c core.quotepath=false`(中文名路径被引号包住、去前缀时丢掉,实跑撞出)· `repoShape` 加可选 `env`(只加);② 子代理停下的范围问题「worktree 里经 commit-msg 钩子调起时 `GIT_DIR` 为绝对路径 → 前缀求成空 → 两道提交检查又恒放过」选 **C + 收口候选**:本仓库 `.git/hooks` 只有 sample、未设 `core.hooksPath`,钩子目前根本没装,此病今天不发作;写进 T10 交接「提交检查钩子未装 + 装上后 worktree 内会失效」,修法(剥 `GIT_DIR`/`GIT_WORK_TREE`、留 `GIT_INDEX_FILE` + 真 `git commit` 端到端)列收口候选单,交 PO 排 | 实现层(①)/ 指挥官裁(②:不在 /v2 范围、当前不生效,排期交 PO)。取证:合并树 typecheck / docs:check `EXIT=0`,`npm test` `# tests 9544` = 9533 + 11,非 TODO 红 4 条 = 已知;**指挥官复证**:`changelog-completeness.mjs:144` 前缀改成 `''` → `not ok 10 / 11`,报错「引用了没提交的文件却放过(退出码 0)」`EXIT=1`,`cmp` 恢复;物证摘录按 L-221 存 `verify/T00d/*.txt`(改前放过 · 改后拦下 · F1 · F2 · 真实仓库发布说明三栏) | T10 卡(交接一行 + 候选单);§7 | 指挥官 · T10 · PO |
| D-670 | T02 合入(`63b6e34`,含返修 `cbd9765`)。① 子代理 ③-2(进游戏的回跳地址)选 A:`next=/v2/games/<类>?play=<code>`,白名单不放宽 —— 满足 PRD「登录后回到该游戏」且不开开放跳转口子,属实现层;② ③-3 底栏「充值」暂按 PRD §11 A 弹「暂未开放」,转 PO 知悉(HS2-⑥);③ data-map §3 的「指挥官可裁」四项:M1 横幅首批用整图不叠字 · M3 宽屏 VIP 角标不做(要做走补丁单)· M7 厂商标志用平台已有图 · M8 活动卡片用设计稿通用底图 + 标题 —— 都不加字段;「转 PO」七项入 HS2-⑤;④ 「当前在哪页」两处计算(底栏 `actions.ts:48` · 宽屏侧栏 `PcFrame.tsx:31`)**接受并写明**:共用口径 = 页面路径,刻意不同 = 侧栏要细到分类,收敛 = P3 接分类高亮时让侧栏的首页 / 游戏判定调底栏那份(写进 P3 卡);⑤ 旧站基础样式漏进 `.w2` 开 T02b(不并进 P 单:外壳是 T02 独占面,D-660);⑥ `.pc-promo span` 12px 兜底偏离设计稿(<1520px 宽时 11.37→12px)= 守字号下限,转 PO 知悉;⑦ `docs/modules.md` 看不到 `src/lib/v2/` 子目录(`docs-check.mjs:32` 只列 lib 顶层)→ T10 收口处理 | 实现层(①③④⑤⑦)/ 转 PO(②⑥ 与 ③ 中七项)。取证:合并树 typecheck / docs:check `EXIT=0`,`npm test` `# tests 9533` = 9449 + 84,非 TODO 红 4 条 = 已知(第一遍另有 1 条 `falsifyScript` 计时红,见 L-218,重跑消失);**指挥官复证**:删掉 `.w2 .pc-side` 护栏的 `background:none` → `not ok 66 … 护栏缺「background:none」` `EXIT=1`,`cmp` 恢复;**指挥官并排对设计稿**(1440,`file://` 渲染原件)发现侧栏涂黑撑宽 → 退回返修,返修后并排图 `sbs-1440-pair.png` 外壳几何与设计稿一致(侧栏 20→272 · 标志 x=296 · 底色透明)| T02b 卡;P1–P4 卡第 2 / 4 / 6 节;§7 HS2 | 指挥官 · T02b · P1–P4 · T10 · PO |
| D-669 | T00c 合入(`ed47e8f`)。① 删 4 条体积在册项而非卡写的 1 条:**接受** —— 是守卫「自清洁」自己的指令,4 份在本仓库均不存在(指挥官逐份 `test -e` 核),判据未动;② `scripts/scan-guards.mjs:842` 同病一并修:在卡第 5 节「数同类判定为错的 scripts/ 文件」内;③ 子代理停下的范围问题(`changelog-completeness.mjs` · `release-notes.mjs` 同病)选 A:另开 T00d,**排在 T02 之后串行**(并行需 PO 按次批,不值得为它占一次停点);④ 已知红 = 20 条(设计稿体积 2 · 规则 `paths:` 2 · 孤儿组件 1 + 15 TODO) | 实现层(指挥官裁):工具缺陷,不涉产品 / 真金 / 范围。取证:合并树 typecheck / docs:check `EXIT=0`,`npm test` `# tests 9449` = 9437 + 12,`# fail 5` 即上列 5 条;**指挥官复证真缺陷**:暂存一个 import 不存在文件的 `src/lib/` 文件,`c378285` 上的检查输出「本次提交没有暂存 … 代码文件,跳过」`EXIT=0`,合并后 `EXIT=1` 并点名该文件,探针已撤 | 本 plan §3 T00d;T02 卡 §4 | 指挥官 · T00d |
| D-668 | T01a 合入(`b33265f`)。① 卡第 5 节外的 3 个文件(`src/lib/configAudit.ts` 一行中文名 · `test/configAuditLabels.test.ts` 一行 · `scripts/dbScriptScopes.ts` 两行登记)**接受**:都是既有守卫要求的登记,不登记即红,内容只是名字与清理说明;② 路由守卫抽成 `src/app/v2/gate.ts`,**`src/app/v2/**` 下每个 layout / page 第一句必须 `await requirePlayerUiV2()`**,写进 T02 与 P1–P4 每张卡第 2 / 6 节;③ 新红「反方向:玩家端文件都被 frontend-aurora 覆盖」与 D-667 ② 同一修法(规则 `paths:` 两行),并入 HS3-2;已知红 = 25 条;④「开关不登记为放松管控的审批闸」属管控判断,转 PO(HS2-⑤);⑤ 404 响应体不带页面内容只在 dev 实例实测,生产构建复验挂 T08 | 实现层(①②③⑤)/ 转 PO(④)。取证:合并树 `npm test` `# tests 9437` = 9402 + 20 + 15,`not ok` 非 TODO 10 条 = 已知 9 条 + ③;typecheck / docs:check `EXIT=0`;指挥官复证 F3(`startsWith(PLAYER_UI_V2_PREFIX)`)→ `not ok 7 … /v2x 被误判成 /v2(前缀撞名)` `EXIT=1`,`cmp` 恢复 | T02 卡 §2-1 §4 §5;P 卡模板;§7 HS3-2 / HS2;T08 卡 | 指挥官 · T02 · P1–P4 · T08 · PO |
| D-667 | T01b 带 2 条新红合入:①「玩家端没有没人引用的孤儿组件」(`V2Shell` 尚无引用)= **过渡已知红**,T02 把外壳接进 `/v2` 布局后必须变绿,写进 T02 完成判据;②「`src/components` 下每个文件都被 frontend-aurora 或 admin-design 覆盖」= 要改规则文件 `paths:`,**规则文本须 PO 过目**,转 PO(HS3-2),批前按已知红计。自此已知红清单 = 基线 22 条 + 这 2 条 = 24 条 | 实现层(①)/ 转 PO(②)。取证:`grep -E '^not ok' .tmp-T01b/npm-test.log` 非 TODO 9 条 = 基线 7 条同名 + 上述 2 条;`sed -n 1,12p .claude/rules/frontend-aurora.md` 的 `paths:` 无 `v2` | 后续派单第 4 节「已知红」;T02 完成判据;§7 HS3-2 | 指挥官 · T02 · PO |
| D-666 | 基线有 7 条非 TODO 红(+15 条既有 TODO 红),处理:① 设计稿原件超体积 2 条(`docsEvidenceSize` 主判据 · `preLaunchFixes2` 构建产物)**转 PO**(HS3-1,原件入库是 PO 拍板的,守卫写明「不许加进白名单」)② 其余 5 条派 T00c 清零 ③ 清零前每张单的 `npm test` 判据改为「`not ok` 清单与这 22 条逐条相同」,写进派单第 4 节 | `env-baseline.md` §3;指挥官比对 `baseline-test.log` 与 `final-test.log` 的 `not ok` 行:22 条同名、编号整体后移 3 | `task-01a*.md` `task-01b*.md` 第 4 节;本 plan §3 T00c;§7 | 指挥官 · T00c |
| D-665 | 主树重跑一次 `npx prisma generate`,让共享客户端自己读 `.env`(T00 第 ③ 段第 1 问,选 A) | 实现层,指挥官判:T00 用 `--skip-generate` 后脚本要显式传库址;当时无子代理在跑(`git worktree list` 只有主树)。复核:`env -u DATABASE_URL node -e '…tenant.count()'` → `tenants 1` | 主树 `node_modules/.prisma/client` | 指挥官(已做) |
| D-664 | `/v2` 路由守卫(`src/app/v2/layout.tsx` 读开关 → `notFound()`)与占位页从 T01b 挪到 T01a;T01b 只做素材 / 样式管线、守卫与外壳组件,不写 `src/app/` | 实现层(指挥官裁):守卫要 import T01a 新建的 `playerUiV2Enabled`,留在 T01b 则两张并行单互相依赖、T01b 在自己的基点上 typecheck 不过;挪过去后两卡第 5 节路径求交为空,且「配置入口与读它的代码」同在一张单(CLAUDE.md 改动策略)。取证:`grep -n "src/app/v2" task-01a*.md` 有、`task-01b*.md` 第 5 节「不碰 `src/app/`」 | `task-01a-v2开关与配置面.md` §1 §2(7–9)§5;`task-01b-v2素材与样式管线.md` §1 §5;本 plan §3 | 指挥官 |
| D-663 | **PO 批准 PRD 与本 plan**(HS1 关闭)。任务按 §3 开派,第一批 T00 ‖ T00′ | PO 2026-12-18 原话「批 PRD 和 plan」 | 本 plan 顶部「下一步」;§7 移除 HS1 | 指挥官 |
| D-662 | 集成分支 = `claude/intelligent-archimedes-a8jbbx`(已含 `feature/new-ui` 全部提交);每张单核验合入后推它;收口开 PR 到 main,由 PO 合 | PO 2026-12-18 选推荐项(云端容器会回收,未推的合入会丢);取证见 §1 F1 | 本 plan §4;T10 | 指挥官 |

## 6. 教训台账

| 编号 | 问题 | 形状 | 归宿 |
|---|---|---|---|
| L-222 | 指挥官派单前跑卡守卫判词,用 `grep verdict` 取输出,而输出是多行对象 —— 只看到第一行 `verdict: null`,第二行 `live: '…缺实机证据条款:玩家页·桌面'` 被截掉;T02b 子代理收尾才撞出这条红 | 属 change-discipline ①″「截断输出 = 把红的看成绿的」,本战役第 1 次(指挥官自己) | ② 指挥官流程:判词脚本改为单行 JSON 输出(`CARDCHECK {…}`),派单前整行比对四个字段 |
| L-221(T00d 起执行:`verify/T00d/`)| 指挥官核验合入后 `git worktree remove --force` 删掉子代理工作区,**未入库的物证(`.tmp-<任务>/` 下的日志与截图)一起没了**;台账 D-668 / D-669 / D-670 引的日志名与 `sbs-1440-pair.png` 已无处可查 | 属 LESSONS.md「物证」一类:引用了却留不住 = 指着不存在文件的「已验」 | ② 指挥官流程:删工作区前把台账引用到的物证 `cp` 到 `docs/campaigns/<战役>/verify/<任务>/`(只摘要与截图,≤300 KiB/份,`.log` 仍不入库则改存 `.txt` 摘录)并提交;已删的三单在台账里注明「物证随工作区删除,结论以合并树指挥官复跑为准」 |
| L-220 | T02 子代理的实机全绿(状态码 / 点击 / 字号 / 水合),而 1440 外壳**侧栏被旧站同名类 `.pc-side` 涂黑撑宽**,子代理看到了还判成「可能是设计稿本来的样子」;指挥官把设计稿原件按同尺寸渲染并排才认出 | 属 LESSONS.md「渲染 = 不看也知道」那一维的新形态:**有参照物的还原单,「看一眼」不对照参照物就等于凭印象**;根因是旧站全局 CSS 用裸类名、与设计稿撞名 | ① 守卫:T02 撞名清单测试(旧样式里只由设计稿类名构成的选择器必须恰为已护栏 + 禁用两组)已装且证伪过;② 动作:P1–P4 与 T02b 卡第 4 节「实机」一律要求**与设计稿原件同尺寸并排截图**并逐项量几何,不许只凭单边截图判 |
| L-219 | 容器重启后 Postgres 停了,T02 子代理 `pg_ctlcluster 16 main start` 起了**空的 Debian 默认簇**(`env-baseline.md` §1 原文写着「不要启动它」),结论变成「库没了」、实机停摆一轮;数据其实一直在 `/home/user/pgdata` | 属 LESSONS.md「环境 = 我这台机器」;警告写在文件里但不在派单的环境说明里 —— 「知识写在文档里等于没写」的又一次 | ② 指挥官流程:此后每张派单环境说明写明「5432 不通就停下报,不许自己起任何 Postgres 簇」(T02 返修那条消息已这么写);收口时提议 `env-baseline.md` §4 的起库命令进交接文档 |
| L-218 | 全量 `npm test` 第一遍红「跑到一半被 SIGINT:文件逐字节恢复,测试进程组一并停掉」(`test/falsifyScript.test.ts:156`,10 s 后进程仍活),单跑 3/3 绿、全量重跑绿,文件自导入未改 | 计时型测试在 4 核容器 `--test-concurrency=6` 下偶发,本战役第 1 次 | 只登记,不改守卫(②ᵈ);**再出现一次**即开单查(是测试的等待时限还是被测脚本的进程组回收) |
| L-217 | 提交前的「import 可解析」检查自仓库导入起**对每一次提交都放过**:它把相对 git 根的暂存路径当成相对项目根,判成「没有暂存代码文件,跳过」并 `EXIT=0`;`changelog-completeness` 同形 | 属 LESSONS.md「验证自身失效」:**「跳过」与「通过」退出码相同**,一个检查静默整体失效没有任何信号;L-213 同形第 4 处 | ① 守卫:T00c `test/repoShape.test.ts` 端到端两种形状 × 两种 cwd 已钉 import 检查;T00d 对 changelog 检查同样钉;② 收口时提议协议:检查脚本「跳过」时打印跳过原因并在可疑形状(暂存非空却判空)下非 0 —— 交 PO |
| L-216 | `scripts/withTestEnv.mjs` 按 git 根找 `.env`,本仓库形状下找不到(T01a 子代理显式传 `--env-path` 绕过) | L-213 同一形状**第 3 次**(取号脚本 · `stagedImportsResolve` · `withTestEnv`)→ 数同类:不再逐个修 | ① T00c 范围扩大:`grep -rn "rev-parse --show-toplevel\|show-prefix\|git ls-files" scripts/ test/` 全量过一遍,凡把 git 根当项目根的一律改,并加一条「子目录仓库形状」共用 fixture |
| L-215 | `stagedImportsResolve` 三条守卫同样写死「项目根 = git 根」(`git show HEAD:src/…` → `exists, but not 'src/…'`),本仓库形状下恒红 | 属 L-213 同一形状,**第 2 次** → 按 §6 第 ③ 档升级成判据 | ① T00c:这三条按 `git rev-parse --show-prefix` 取路径,加「子目录仓库」fixture 两方向断 |
| L-214 | 派单把 `lsof -ti tcp:<端口>` 当「端口空闲」判据,而云端容器里 `lsof` 看不到任何套接字(站点在听也输出空),判据恒真 | 属 LESSONS.md「验证自身失效」(判据空转),本战役第 1 次 | ② 指挥官流程:后续派单改用 `/proc/net/tcp` 查 LISTEN(`env-baseline.md` §4);收口时提议协议 §8.5 那行补环境说明 |
| L-213 | 协议工具链默认「仓库根 = 项目根、主分支叫 master」;本仓库项目在子目录 `betting/`、主分支叫 `main`,取号脚本拒绝出号,换 ref 调用又**静默读到 0 份**、会出 `D-01`(§1 F4 F5) | 属 LESSONS.md「验证自身失效」(扫描面塌成 0),本战役第 1 次;该类已多次出现 → 按第 ③ 档升级 | ① 守卫:搭车 T00 —— 脚本自动识别子目录前缀与默认分支,来源读不到或读到 0 份一律拒绝出号,两方向各一条用例(T00 完成判据) |

## 7. 待 PO 队列

**Q8 已答(D-696:A,两处一起去掉)。** ~~Q8(范围,2026-12-20,D-694)后台「锁定奖金逐笔记录」去掉现金返现占位行,独立的「奖金发放记录」页要不要一起去掉?** Q5 选了 A「只改后台下钻抽屉」;写 X4 卡时核到:抽屉与营销管理下独立菜单「奖金发放记录」(`/admin/bonus-grants`)**是同一个接口、同一个组件**(`BonusGrants.tsx` 调 `api/admin/bonus-grants`,抽屉只是多带一个 `?ruleId=`)。Q5 的选项里没提这一页,是指挥官出题时漏了。A(推荐)两处一起去掉 —— 同一口径(占位行不是锁定奖金,D-688),而且只改一处接口,不出现两页对同一笔说法不同;代价:运营在这页看不到按规则发的亏损返现那几行,要去交易记录看(按旧活动时代、无规则号的历史发放仍保留)· B 只改抽屉(接口按 `ruleId` 参数分支),独立页照旧列出,页上加一句说明 —— 两页口径不同,要在合入清单第 6 条写明收敛条件 · C X4 暂不做,收口时一起定。~~

**2026-12-19 HS2 / HS3 九问已答(D-673)。**

**Q1(HS3,2026-12-19 推送,D-680)「我的 · 数据概览」里「返水返佣」「彩金优惠」两列六格按什么算?** 平台没有按今日 / 近 3 天 / 近 7 天给玩家看的现成口径。选项:**A(推荐)** 按「这段时间实际入账到玩家钱包的」算 —— 返水返佣 = 已领取入账的返水 + 已入账的推广返佣,彩金优惠 = 已入账的活动奖励 / 彩金(按入账时间、租户时区切日);**B** 去掉这两列,只留「实际盈亏」;**C** 先显示「—」,收口时连同其他差异一起定。不依赖这题、我接着做的:P4 接「实际盈亏」三格(返修中)、补丁单 T02c、集成回归 T08。

**Q1 现状(2026-12-19 15:05 UTC):两次答复不一致,待 PO 确认。** ① PO 在另一会话写「先空着,收尾再定」(12:34Z,经该会话转来)= C;② PO 在本会话点了按钮「A Credited to wallet」= A(时间晚于 ①)。**没有按任何一个开工**:两列现在显示「—」,这对 A、C 都是正确的过渡状态;确认是 A 再开单接六格,是 C 则记进收口待拍板清单。
收口(T10)时要 PO 一次性拍板的:规则 `paths:` 两行与 `frontend-aurora` 例外句(D-673 ②)· D1–D7 与页脚全部差异(`design-diff.md`「收口待拍板」节,D-673 ⑦)· 提交检查钩子未装 + worktree 内失效(D-671 ②)。

**Q2 已答(D-686:A,先复现再修)。** ~~Q2(真金,2026-12-19,D-685,本战役范围外)亏损返现疑似少发:要不要开一张单查实并修?** 读代码看到:免打码返现发现金时,同一笔钱在「活动现金」和「锁定奖金」两张记录里各写一次,而下一期算净亏时两张都扣 → 玩家下一期的返现可能少发(未实测)。选项:**A(推荐)** 开独立修复单(C 档,先在测试库复现再修,带回归);**B** 先只开只读核查单,复现了再决定;**C** 放进 roadmap 任务池以后再看。不依赖这题、我接着做的:写并派 T08 集成回归。~~

**Q3 已答(D-688:全选推荐)。** **Q3(真金 · HS,2026-12-19,D-687)批不批亏损返现修复 PRD(`docs/prd/2026-12-19-cashback-double-deduct.md`)?** 连同四问:① 修法 A(推荐)· ② ROI 报表重复计 B 另开 B 档单(推荐)/ A 同批 / C 不修 · ③ 已少发的:先在生产只读量级再定补不补(推荐)/ 补 / 不补;起算 2026-09-18(推荐)· ④ 上线即生效(推荐)/ 加开关灰度。不依赖这题、我接着做的:T08 集成回归、§8.5 聚合器第三轮。

**Q4–Q7 已答(D-693:全选推荐 —— Q4 A 另开小单 · Q5 A 只改后台逐笔记录 · Q6 B 不算缺陷、记进收口待拍板 · Q7 A 验收按「与起点同一组、零新增」判,11 条另开分诊单)。** ~~Q4–Q7(待问,2026-12-20,D-690)~~
- **Q4(范围 · 间接真金)** 玩家画像的「奖金完成率 / 拿奖后复充」把周期结算现金的占位行算成一笔「已完成锁定奖金」—— 抬高完成率。默认只进「奖金健康」轴(后台展示);但租户可以把它配进「价值」轴 → 价值档 → 活动圈人条件,间接影响发钱。A(推荐)另开 B 档小单,同一条判别排除 · B 不改,指标说明写明「含周期结算现金」· C 不改,但禁止配进价值轴。(X2 回报 ③ Q1;`profileMetrics.ts:116-133`)
- **Q5(范围 · 玩家可见)** 占位行还被当成一条「已完成奖金」逐行列出:(a) 后台下钻抽屉「锁定奖金逐笔记录」—— 上方总览已是 0 笔、下面仍列 1 条,与脚注「现金发放不产生奖金行」矛盾;(b) **玩家**奖金中心历史与 AI 客服奖金查询,都多出一条金额等于现金返现的「已完成奖金」。A(推荐)只改 (a) · B (a)(b) 一起改 · C 都不改,只把抽屉脚注改成如实描述。(X2 回报 ③ Q2)
- **Q6(与既有冲突)** /v2 每页都会请求 `fonts.googleapis.com`(根布局 `globals.css` 第 1 行的字体 `@import`,旧站本来就有,/v2 继承)。PRD §6 写「外部资源一律不引用」。A 算红,外壳单让 /v2 不加载它(要动根布局的全局样式加载,碰旧站面)· B(推荐)不算,PRD 那句针对设计稿原件,记进收口待拍板。(T08 报告 A10 第 ②)
- **Q7(收口验收前)** 全量回归 11 条失败,在战役起点 `aac049f` 上**逐条相同**(r6 / r7 对照,本战役新增失败 0)。A(推荐)验收按「与起点同一组失败、零新增」判,11 条另开一张战役外分诊单 · B 只记为例外,不开单 · C 验收前先修完。

## 8. 每轮完整性检查(战役令 §6.1-3)

**2026-12-18 第 0 轮(开工)**
① 任务状态 vs 提交:全部「待批」,无任务提交(`git log --oneline 71fa3e8..HEAD` 只有指挥官的文档提交)。
② PO 验收清单 A1–A10 均有覆盖任务(§2 第 3 列),无缺口。
③ 旧文件改动清单六处:均未开始;`git diff --stat origin/main...HEAD -- betting/src` 为空。
④ 不适用(首轮)。

**2026-12-18 第 1 轮(T00′ 合入)**
① 任务状态 vs 提交:T00′ = `c1853f0`(`git log --oneline -2` 核);T00 在跑(工作区 `/home/user/wt/T00`)。
② PO 验收清单:A10 的「演示账号与外链不进产出」靶子已由 `design-diff.md` §3 列出(F1–F14),供审计用;其余不变,无缺口。
③ 旧文件改动清单六处:均未开始。
④ 有状态变化,不适用。
**子代理自曝原文(T00′ 第 ⑤ 段,逐条照抄)**:
- 「提取脚本第一版把素材值当成了 data URL,实际格式是 `[mime, base64]`,第一次解出来全是 0 字节。发现后改了脚本重跑,最终解出 241 / 150 个,零字节的是 0 个。文档里的数都来自第二次。」
- 「文档初稿把 App 的二维码说成『宽屏下载卡也用』,复核时用 grep 查了:实际是两版 guest / home / deposit / wallet-deposit 模板共用的 `26995.webp`。提交前已改正。」
- 「文档里引用的 pc-h5 脚本行号…提交前都用 `sed -n` 逐行核过。」
**待 T00 基线核实(转述,未核)**:T00′ 在其工作区跑 `npm test` 得 `# tests 9399 · # fail 7`,自述 7 条红与本单无关(设计稿入库超体积闸 3 条 · 工作区无被忽略日志 1 条 · git 根在上一层致 `git show HEAD:src/…` 路径错 3 条)。由 T00 的基线逐条判。

**2026-12-18 第 2 轮(T00 合入,派 T01a ‖ T01b)**
① 任务状态 vs 提交:T00 = `2f719e6`、T00′ = `c1853f0`(`git log --oneline` 核);T01a / T01b 已派。
② PO 验收清单:无变化,无缺口。
③ 旧文件改动清单六处:均未开始(T01a 在做 1–4 项);`git diff --stat origin/main...HEAD -- betting/src` 为空。
④ 有状态变化,不适用。
**子代理自曝原文(T00 第 ⑤ 段,逐条照抄)**:
1. 「`db push` 加 `--skip-generate` 是我自己的判断,卡里写的是不带它跑。它让第一次 seed 失败了一次,我是看日志才发现 Prisma 客户端不读 `.env` 的。」
2. 「第一版前缀修复漏了『`ls-tree` 在子目录里只列当前目录、路径也相对当前目录』。实跑出『读到 0 份』后,我新加的 0 份拒绝当场拦下,改用 `--full-tree` 修好。」
3. 「`npm run build:verify` 的 standalone 追踪在 worktree 里多造出一个目录 `/home/user/wt/T00/newui/betting/node_modules`(34 个文件,时间戳都晚于我的基线日志,是我自己的构建产物)。收尾时 `git status` 才看到,已 `rm -rf` 删掉,之后 worktree 为空。没有碰主树的 node_modules。」
4. 「跑基线时把备份放在 `.tmp-T00/mine/*.ts`,随后发现 `.tmp-T00` 没被忽略,未跟踪的 `.ts` 可能被扫描类守卫扫到,就在跑基线之前改成了 `.bak.log` 后缀。没有造成影响。」
**T00 自定「可信」的一处(转述,部分核)**:基线 9399 比 plan 最近记录 8057 / changelog 8896 多 503,子代理判为导入历史压缩所致;指挥官只核了 todo 15 / skipped 2 与历次一致,未逐条归因。
**指挥官自曝**:T00 派出时 plan 里那一行没改成「已派」(替换串没对上,脚本未断言),本轮补正并给每处替换加了断言。

**2026-12-18 第 3 轮(T01b 合入)**
① 任务状态 vs 提交:T01b = `a98b66e`;T01a 仍在跑(`/home/user/wt/T01a`)。
② PO 验收清单:A10(外观与设计稿一致、演示数据不进产出)由 T01b 的禁带串守卫 + 实机并排截图部分覆盖;无缺口。
③ 旧文件改动清单六处:T01b 未碰旧玩家端文件(`git diff --name-only 2e21898 a98b66e -- betting/src` 只有 `src/components/v2/`)。
④ 有状态变化,不适用。
**子代理自曝原文(T01b 第 ⑤ 段,逐条照抄)**:
- 「`.tmp-T01b/` 没有被 `.gitignore` 忽略,所以它在 `scanFiles` 的扫描面里(里面的 `.log` 是忽略的,别的文件不是)。全量 `npm test` 时它在场,没有因此出现新红,但合并前不要 add 它。」
- 「预览渲染第一次试的是 `tsx` 加 Node 的 load 钩子,失败了,改用 `npx esbuild` 打包外壳组件,产物放在 `.tmp-T01b/render.cjs`。esbuild 是仓库已有工具,没有安装任何东西;失败那一版的两个临时文件已删除。」
- 「第一次幂等检查之前,我把产物 `git add` 进了暂存区,这样才能用 `git status` 判断有没有变化。之后的 commit 只含本单触碰面:提交前用 `git diff --cached --name-only` 过滤触碰面以外的路径,结果为空。」
**给 T02 的交接(T01b 回报原文要点,转述未核)**:`#stage` 有 `zoom:.5`,实际渲染字号是否守住 12px 未量 —— HS2 实机看;`shell.css` 里 ≥1024px 的 `#app` 声明是过渡,T02 接上 JS 宽屏判定后删;`[data-action="info/公告"]` 在 `w2.css:810`,改动作名要同步;示意二维码 `26995.webp` 要替换。

**2026-12-18 第 4 轮(T01a 合入)**
① 任务状态 vs 提交:T01a = `b33265f`(`git log --oneline -1`);T00′ T00 T01b T01a 全部已合,无在跑子代理。
② PO 验收清单:A1 A2 A9 的开关与 404 部分由 `e2e-v2-switch.ts`(4 租户、并发两轮)+ 实机覆盖;A1「看到新首页」待 P2。无缺口。
③ 旧文件改动清单六处:第 1–4 项(`layout.tsx` `isBare` · `trackPaths` · tenant zod · 后台表单)已做,`/`、`/promotions`、`/v2x` 实测仍套旧外壳。
④ 有状态变化,不适用。
**子代理自曝原文(T01a 第 ⑤ 段,逐条照抄)**:
- 「第一版接线断言用了 `code()` 去注释,它把根布局的判据行一起剥掉了:注释里的『`/play/*`』被当成块注释开头,导致误红。后来改为对原文按整行匹配。我当时还写了一条负向断言 `^[^/\n]*startsWith('/v2')`,它在同一行里含 `'/play'` 时会漏判;已改成『排除注释行』的写法。」
- 「`scripts/withTestEnv.mjs` 在这个仓库形状下找不到 `.env`…和 L-213 是同一个病,建议另开单修。」(→ L-216)
- 「实机第一轮用 `.au-topbar` 判断电脑端旧外壳,结果在 1440 下不可见,差点得出『旧页丢了外壳』的错误结论。查了截图才发现电脑端外壳是 `pc-nav` / `pc-footer`。」
**未做项去向**:F4 的「B 租户并发 404」未单独证伪点名 —— 接受(同一 `notFound()` 已由 E2E 首条与单测各红一次);生产构建下 404 响应体复验 → T08。
**指挥官自曝**:复证第一次直接调 `node scripts/heavy-gate.mjs … tsx` 得 `EXIT=127`(PATH 里没有 `node_modules/.bin`,不是红);补 PATH 重跑才拿到真红,并核对了报错文案点名「/v2x」。

**2026-12-18 第 5 轮(T00c 合入)**
① 任务状态 vs 提交:T00c = `ed47e8f`;无在跑子代理。
② PO 验收清单:无变化(T00c 不碰玩家 / 运营可见面)。
③ 旧文件改动清单六处:无变化。
④ 有状态变化,不适用。
**子代理自曝原文(T00c 第 ⑤ 段,逐条照抄)**:
- 「F2 第一次跑时,我把备份文件 `F2.retiredMechanisms.test.ts.bak` 放在 `.tmp-T00c/` 下。那个目录没被忽略,在扫描面里,于是多红了一条无关的 `not ok 1`(备份里有退役名字)。那份结果留存为 `F2a-…log`;用 `.bak.log` 命名重跑后结果干净,就是 `F2-…log`。」
- 「`06-scan-guards-addedAt.log` 是我手工汇总的:改前的数取自一份已删除的 json,末行 `EXIT=0` 是我 echo 进去的。」
- 「卡上写的『只删那一条登记』我没有照做,而是删了 4 条。」(→ D-669 ①)
**指挥官自曝**:写 T00c 卡时只点名了一条体积在册项,没去目录里数同批的另外 3 份 —— 正是本战役在查的「数同类」,卡本身漏了一次。

**2026-12-19 第 6 轮(T02 合入)**
① 任务状态 vs 提交:T02 = `63b6e34`(含 `306b055` + 返修 `cbd9765`);无在跑子代理。
② PO 验收清单:A1「看到新首页」的外壳部分已实机(1440 / 375,登录态跨宽度保持);A10 外观与设计稿一致 —— 外壳 1440 并排已对,375 并排与页面内容待 T02b / P 批。无缺口。
③ 旧文件改动清单六处:T02 未碰旧玩家端文件(`git diff --name-only 1bf9e3f 63b6e34 -- betting/src` 只有 `src/app/v2/` `src/components/v2/` `src/lib/v2/`)。
④ 有状态变化,不适用。
**子代理自曝原文(T02 第 ⑤ 段,逐条照抄)**:
- 「我启动了共享的 Postgres(`pg_ctlcluster 16 main start`),事先没问。它因为容器重启是 down 的,我只是启动,没建库也没写数据,但这确实动了共享环境。」(→ L-219;指挥官已停掉该簇、按 §4 起回 `/home/user/pgdata`)
- 「模板生成器的第一版把『示例』两个字写进了文件头的删除说明里,被我自己的禁词检查在入库前拦下,已改。」
- 「新测试第一版用锚点切 CSS 时,把 `@media` 那一行也切进去了,导致误红,已修。」
- 「轮播钩子放在 `.ts` 文件里,孤儿组件扫描只看 `.tsx`,所以它在 P2 用上之前『没人引用』这件事不会被守卫发现。」
- 「F2 证伪时孤儿守卫没有红…所以真正接住 F2 的只有本单新加的接线断言。」
- 返修轮:「这是缺陷,不是我上一轮说的设计稿本来的样式。」(→ L-220)
**指挥官自曝**:① 容器重启后第一次给子代理续跑时,我只查了工作区与端口,没查 5432 上跑的是哪个簇 —— 子代理随后起错簇;② 第一次合并核验时我也只看了子代理的单边截图就准备合入,是读到它「底色偏深」那句才去并排对的。

**2026-12-19 第 7 轮(T00d、T02b 合入)**
① 任务状态 vs 提交:T00d = `79f2095`、T02b = `16ab7ac`;无在跑子代理。HS2 / HS3 已于本日推送,PO 未回复(**超时不是同意**,不依赖答复的活已做完)。
② PO 验收清单:A10 外壳部分已有入库并排图(`verify/T02b/`);页面内容待 P 批。无缺口。
③ 旧文件改动清单六处:T00d / T02b 未碰旧玩家端文件。
④ 有状态变化,不适用。
**子代理自曝原文**:
- T00d:「第一版 ⑩ 断言的正则写成了 `/通过(CHANGELOG…/`,里面是没转义的 ASCII `(`,整个文件编译失败。」「第一次跑行为 1 时,我在 clone 里用旧生成器 `--force` 覆盖了同名输出,之后又去 grep 那份文件,一度把旧版的『分布:(无)』误当成新版结果。」「改前/改后 probe 的根形状日志里,两种 cwd 都标成了『git 根』。」
- T02b:「第一版注入量具把设计稿原生样式和 w2.css 同时挂上,量出 `div.f130 margin 0→28px` 等假差异…差点据此多加拨回。」「量具自证第一次用 `--drop '.w2 .pc-side'`,一并删掉了 w2.css 里设计稿自己的同名规则(2 条),不算干净的『只去护栏』。」「外壳最小字号的算法第一版只乘元素自身的 zoom,375 下误报 24px。」「第一版量具在 `page.evaluate` 里报 `__name is not defined`。」「shell.css 注释里 svg 出处起初写成『个人中心页』。」
**指挥官自曝**:L-222(卡守卫判词只看了第一行,T02b 卡带着一条必红派了出去)。
