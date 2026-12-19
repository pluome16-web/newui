# P3 · /v2 游戏大厅(B 档 · T2)

> 战役「新玩家前端 /v2 接入」页面批第 3 张,与 P1 ‖ P2 并行(D-660,PO 已明示)。派单模式:自动(协议 §8)。plan:`docs/campaigns/2026-12-19-new-ui-v2/plan.md`(D-661 · D-670 · D-673 · D-674)。PRD:`docs/prd/2026-12-19-new-ui-v2-integration.md`(PO 已批)。上游:T02 / T02b 已合(`63b6e34` / `16ab7ac`)。

## 1. 背景

/v2 的底栏「游戏」、首页六个分类入口、宽屏侧栏的分类,今天点进去都是 404。本单做设计稿的游戏大厅:电子(slots)/ 视讯(live)/ 捕鱼(fish、fish-db 两个厅)/ 彩票(lottery)/ 体育(sports)/ 链游(chain),**列表是本租户真实上架的游戏,点游戏进现有游戏页能正常开玩,没登录先去登录、登录后回到刚才要玩的那款**(PO 验收清单 A6 / A7)。

PO 2026-12-19 的答复里落在本单的(D-673 ⑤ / b):**租户没有的分类照设计稿照样显示**,进去看到设计稿自己的空状态,不隐藏、不报错;原则上一切以新设计稿的功能安排为准,差异完整记录、收口时一次性拍板(⑦)。

## 2. 范围 + 明确不做

做:
1. **`/v2/games/[cat]`**(`cat` 只认 `V2_GAME_CATEGORIES` 里那七个,其余 `notFound()`);`/v2/games` 本身重定向到第一个分类(顺序照设计稿,写明选了哪个)。照 `templates/view-slots.html` / `view-live.html` / `view-fish.html` / `view-fish-db.html` / `view-lottery.html` / `view-sports.html`;链游照设计稿本身的空态。
2. **设计稿分类 ↔ 平台厅的对应表**(data-map §3 M5,实现层,本单定):读 `src/lib/gameBrowse.ts` 的厅定义与 `src/lib/gameCategories.ts`,把七个设计稿分类各对到一个平台厅 key(fish-db 是捕鱼的第二个厅,对法照设计稿厂商条:捕鱼 BG / DB);对不上的分类 = 空厅。对应表写成纯函数放在 `src/components/v2/pages/games/` 里(不进 `src/lib/v2/`),单测钉住七项逐项。对应表全文写进回报与 `closing-diff-P3.md`。
3. **首屏**:服务端调旧大厅同一个函数 `hallPage(tenant.id, hall)`(D-661);**翻页 / 搜索**走现有接口 `GET /api/games/browse`(结果约定照 `src/lib/v2/api.ts` 的 `V2Result`,封装写在本页组件里,不改 `api.ts`)。
4. **厂商条**:用 `hallPage` 给的厂商胶囊做筛选(`vendor/*` 动作由页面 `useV2Action('vendor/', …)` 注册);标志图用平台已有的厂商图,没有就用文字胶囊(D-670 ③ M7),**不新增素材**。
5. **搜索**:页面注册 `search` 动作,按设计稿的搜索框交互走 `/api/games/browse?q=`。
6. **点游戏**:
   - 已登录 → 跳服务端给的 `href`(现有游戏页 / 启动地址,PRD §11 B),**只用服务端目录里这一款的 `href`,不许从地址栏或客户端拼任意地址**。
   - 未登录 → `v2LoginHref('/v2/games/<cat>?play=<code>')`(D-670 ①)。回到大厅带着 `?play=<code>` 时,**服务端**在本租户目录里查这个 code:查到且已登录 → 重定向到它的 `href`;查不到 / 未登录 → 忽略参数照常显示大厅(不报错、不跳站外)。
7. **宽屏侧栏「当前在哪页」收敛(D-670 ④,破例划给本单)**:`src/components/v2/shell/PcFrame.tsx` 的 `sideState` 里「首页 / 游戏」那一级的判定改成调底栏那份 `v2DockActive`(`src/lib/v2/actions.ts`),分类那一级继续由侧栏自己细分;**只改这一处**,本单自己的 `test/v2Games*.test.ts` 里补一条钉住「侧栏首页 / 游戏判定调用 `v2DockActive`」(**不改 `test/v2Engine.test.ts`**:本批 P1 在改它)。
8. **宽屏(≥1024px)**:设计稿 PC 大厅由演示脚本 `pcLobby()` 拼出,没有模板 —— 读 `design-source/pc-h5.html` 里的 `pcLobby()`,照它写进 `<V2Wide>`。
9. 写 `docs/campaigns/2026-12-19-new-ui-v2/closing-diff-P3.md`。

明确不做:游戏页本身与启动流程(沿用现有)· 任何接口改动或新接口 · 新增厂商标志素材 · 收藏 / 最近玩过等设计稿上可能有而平台没有的块(遇到就**停下回报**,不自造)· `src/lib/v2/` 与其余公共件(`V2Surfaces.tsx` / `Dock.tsx` / `shell.css` / `api.ts` / `actions.ts`)—— 要动就**停下回报**;`PcFrame.tsx` 只许改第 7 项那一处 · 旧大厅与旧站任何文件 · `.claude/` 规则。若要用 `.pc-empty` / `.pc-footer` 这类与旧站撞名的类名(宽屏空态很可能用到 `.pc-empty`)→ **停下回报**(护栏在 `shell.css`,本批由 P1 在改它,同批并行不许两张单写同一文件)。

## 3. 交付物

- 新:`src/app/v2/games/**` · `src/components/v2/pages/games/*` · `test/v2Games*.test.ts` · `docs/campaigns/2026-12-19-new-ui-v2/closing-diff-P3.md`
- 改(D-670 ④ 破例):`src/components/v2/shell/PcFrame.tsx`(只改 `sideState` 首页 / 游戏判定)

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新增 / 改玩家页 → 实机验收 | ✅ | 见第 4 节,与设计稿原件并排 |
| 新增模块 / 新文件落点 → `docs/modules.md` | ❌ | 不新增 lib(对应表放在页面组件目录) |
| 玩家端设计 token / 组件原语 → `frontend-aurora.md` + `design-system.md` | ❌ | `.w2` 是例外区,例外句由 T10 写 |
| `docs/CHANGELOG.md` | ❌ | 战役收口单写 |

## 4. 完成判据

**档位 B · T2**(理由:玩家页 + 页面组件 + 外壳一处判定,只调现有 lib 与现有接口,不碰资金;「回跳到游戏」涉及跳转地址,要证伪)。
**基线 `# tests` = 9557**(指挥官在 `68c60a8` 主树全量实测)。**已知红(17 条)**:15 条 `# TODO PO 2026-09-24` +「反方向:src/components 下每个文件都被 frontend-aurora 或 admin-design 覆盖」·「反方向:玩家端文件都被 frontend-aurora 覆盖(新建目录忘了登记会静默丢规则)」(两条都是规则 `paths:` 两行,PO 定到 T10 收口再改,D-673 ②,**本单不许碰 `.claude/`**)。收尾 `not ok` 清单(去编号)逐条贴,须与这 17 条相同;`test/falsifyScript.test.ts`「跑到一半被 SIGINT…」若偶发红(L-218),单独重跑该文件三次贴结果,不改它。

- **实机(玩家页 · 手机 375 与桌面 1440)**,一律**与设计稿原件同尺寸并排**(L-220):设计稿按第 6 节取回到 `.tmp-P3/design-source/`,`file://` 打开对应画面(手机 `app.html` / 桌面 `pc-h5.html`),/v2 用自建租户 + 程序化玩家会话(做法照 `scripts/e2e-v2-switch.ts`),两边同视口截图拼成一张,逐项量几何(主要块的 x / y / 宽 / 高)与计算样式,差异逐条判「设计稿演示数据 / 有意偏离(说理由)/ 缺陷(当场修)」。只凭单边截图判「看起来对」不算实机。
- 渲染最小字号 ≥ 12px(按 `currentCSSZoom` 乘出来量,贴最小的三个元素及其渲染值)· 输入框渲染 16px · 中文文字的实际字体落在中文字体上(`document.fonts` 或计算样式贴一条)· 水合报错 0(在 `next dev` 上看,属性类水合错误生产构建不报)· 拉宽拉窄(375 → 1440 → 375)不掉登录 · 开关关的租户本页 404。

先证明测量工具是对的:
- 并排量几何 / 计算样式的脚本对**设计稿与 /v2 用同一个函数**取值;正式量之前,先拿一个已知必然不同的东西跑一次(例如在 `.tmp-P3/` 的设计稿副本里把某个块的宽度改掉),确认脚本报得出这条差异,再去量真的。量字号的脚本同理:先喂一个已知 < 12px 的元素,确认它会被报出来。

证伪(T2 上限 2 份,字节级备份 → 拆 → 跑 → 恢复 → `cmp` 回读,报错点名被拆项;备份文件名以 `.log` 结尾):
- **F1** 把 `?play=` 的处理改成「不在目录里查,直接拿参数拼地址」→ 本单新测试红,并点名「目录里查不到的 code 不许跳」那一条(先确认测试喂了一个本租户没有的 code,以及一个别的租户才有的 code)。
- **F2** 把 `sideState` 改回自己判首页 / 游戏(不调 `v2DockActive`)→ 新断言红并点名它。

行为(各贴关键行原文):
1. 七个分类逐个打开:有游戏的厅显示本租户上架的游戏(贴每厅首屏数量与 `hallPage` 直接调用的数量一致);对不上平台厅的分类显示设计稿空态;`/v2/games/abc` 404。
2. 隔离:另建一个租户只上架一款不同的游戏 → 两个租户的同一分类互相看不到对方独有的那款。
3. 翻页、搜索、厂商筛选各操作一次,结果与 `/api/games/browse` 直调一致。
4. 已登录点一款自研游戏进入现有游戏页并能下一注(余额变化贴前后);未登录点同一款 → 登录页 → 登录后**直接进入那一款**;`?play=<不存在的 code>` 与 `?play=<另一租户的 code>` 都只显示大厅。
5. 宽屏侧栏:在 `/v2/games/slots` 时侧栏「游戏」与「电子」高亮,在 `/v2` 时「首页」高亮。

收尾三绿:`npm run typecheck` · `npm test` · `npm run docs:check` 各一次,末行 `EXIT=`;写「基线 + 新增 = 终数」。

## 5. 文件触碰面

- 写:`src/app/v2/games/` · `src/components/v2/pages/games/` · `test/v2Games*.test.ts` · `src/components/v2/shell/PcFrame.tsx`(仅 `sideState`)· `docs/campaigns/2026-12-19-new-ui-v2/closing-diff-P3.md`
- 只读:`docs/campaigns/2026-12-19-new-ui-v2/templates/` · `data-map.md` · `v2-page-pattern.md` · `src/lib/gameBrowse.ts` · `src/lib/gameCategories.ts` · `src/app/api/games/browse/route.ts` · 旧大厅 `src/app/games/` · `src/lib/v2/` · `src/components/v2/common/` · `scripts/e2e-v2-switch.ts`
- **不碰** 旧站任何文件 · `src/app/api/` · `src/lib/`(含 `src/lib/v2/`)· `src/app/v2/page.tsx`(P2)· `src/app/v2/(auth)/`(P1)· `src/components/v2/common/` · `src/components/v2/shell/` 下除 `PcFrame.tsx` 外的文件 · `test/v2Engine.test.ts`(P1 在改)· `public/v2/` · `.claude/` · `prisma/`
- **敏感目录**:无
- 端口:**3570–3579**。

## 6. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`;别人在途的文件一个都不许动(含 `git stash`)。**本批 P1 ‖ P2 ‖ P3 并行**(D-660,PO 已明示),第 5 节写面互不相交 —— 碰到别人的写面就停下报。
- **`git commit` 之前先 `git diff --cached --stat`**;add + 校验 + commit 写在同一条命令里(纪律 ②ᶠ)。临时目录 `.tmp-P3/` 不入库(它不被忽略,别 add);证伪备份文件名以 `.log` 结尾。
- **`src/app/v2/**` 下每个 `layout.tsx` / `page.tsx` 的第一句必须是 `await requirePlayerUiV2()`**(D-668;`test/playerUiV2Config.test.ts` 钉着)。
- 照 `docs/campaigns/2026-12-19-new-ui-v2/v2-page-pattern.md` 写页面:类名原样保留、`data-action` 接公共件、素材 `/v2/assets/…`、演示文字与演示账号一律不搬、**设计稿模板末尾的 `.bottom-nav` 删掉不搬**、公共件(第 5 节那张表)不许自己写。参考模板在 `docs/campaigns/2026-12-19-new-ui-v2/templates/view-<名>.html`。
- **旧站撞名**:页面里要用 `pc-empty` / `pc-footer` 之类在旧站全局样式里也有的类名前,先看 `v2-page-pattern.md` §1 第 8 条;`test/v2Engine.test.ts` 的撞名清单会拦。
- **中文显示规范(PO 2026-12-19 明示)**:一切按中文显示标准做,手机端尤其注意 ——
  - 字体栈照设计稿(`PingFang SC, Microsoft YaHei, Noto Sans CJK SC` 等中文字体在前);中文文字不许落到只有拉丁字形的字体上;
  - **渲染字号 ≥ 12px**(设计稿按 750 宽画、手机整页缩放 0.5,源码 24px 才渲染 12px;用 `currentCSSZoom` 乘出来量,别只看声明值);
  - **输入框渲染 16px**(D-673 ⑨,PO 选 B);
  - 界面上不许出现英文占位文案、英文报错或未翻译的接口字段名;金额、日期按中文习惯显示(金额 `$` 前缀走 `money.ts`)。
- 金额只用 BigInt 最小单位,展示走 `src/lib/money.ts`,不许 `number` / `parseFloat` 参与。
- 读 `.claude/rules/frontend-aurora.md`(首渲染不取浏览器值、弹窗 `createPortal`、文案不指方位)与 `.claude/rules/multi-tenant-isolation.md`(取数只信会话或 Host 的租户)。
- 设计稿原件已移出工作树(D-673 ①):要并排对照时按 `docs/campaigns/2026-12-19-new-ui-v2/design-source/README.txt` 的命令 `git show 7e8edf1:…` 取到 `.tmp-P3/design-source/`,用 Playwright 以 `file://` 打开、所有 http/https 请求 abort。
- **差异留档(D-673 ⑦)**:凡实现时与设计稿不一样的地方(取了 PRD / 接口口径而没照设计稿的、设计稿没有而接口必需补的),逐条写进本单自己的 `docs/campaigns/2026-12-19-new-ui-v2/closing-diff-P3.md`(表格:视图 · 设计稿怎样 · 实现怎样 · 为什么 · 需不需要 PO 收口拍板),T10 汇总给 PO。不许写进 `design-diff.md`(三张单并行会撞)。
- 守卫红了三不许一必须(②ᵈ);证伪恢复只用字节级备份,恢复命令里不许出现 `git`(②⁵);判绿只认退出码(①″);证伪红了核报错文案点名被拆项(②ᵉ)。
- 端口只用本卡给的那一段;判端口读 `/proc/net/tcp`;起站 `node scripts/withTestEnv.mjs -- npx next dev -p <端口>`,只杀自己的 PID,收尾确认端口空。**5432 不通就停下报,不许启动或停止任何 Postgres 簇**(L-219)。只连 `betting_test`;夹具自建租户 + 独有域名(照 `scripts/e2e-v2-switch.ts`),跑完清并回查为 0。
- 回报里把实机关键行、并排截图路径、证伪关键行原文贴进来 —— 工作区合入后会删(L-221)。

## 7. 验收方式

指挥官按协议 §8.3 核验(T2:读 diff + 逐条对第 4 节 + 复证 1 份证伪 + 合并树全量重跑),并亲自看并排截图(L-220)。
