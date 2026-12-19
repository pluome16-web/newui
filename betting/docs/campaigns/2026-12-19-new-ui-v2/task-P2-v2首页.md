# P2 · /v2 首页(B 档 · T2)

> 战役「新玩家前端 /v2 接入」页面批第 2 张,与 P1 ‖ P3 并行(D-660,PO 已明示)。派单模式:自动(协议 §8)。plan:`docs/campaigns/2026-12-19-new-ui-v2/plan.md`(D-661 · D-670 · D-673 · D-674)。PRD:`docs/prd/2026-12-19-new-ui-v2-integration.md`(PO 已批)。上游:T02 / T02b 已合(`63b6e34` / `16ab7ac`)。

## 1. 背景

开关开的租户打开 `/v2`,今天看到的是一张占位页(手机宽度下字只有 8px)。本单把它换成设计稿的首页:**访客看到 guest 版、已登录看到 home 版**,横幅轮播、六个分类入口、近期获奖、消息未读角标都接真数据(PO 验收清单 A1「看到新首页」、A3「登录后首页显示自己的昵称和余额」)。

PO 2026-12-19 的答复里落在本单的(D-673 ⑤):货币一律 **$(美元)**;「近期获奖」**新设计稿里有就放**;租户没有的分类**照设计稿照样显示**;原则上一切以新设计稿的功能安排为准,差异完整记录、收口时一次性拍板(⑦)。

## 2. 范围 + 明确不做

做:
1. **替换 `src/app/v2/page.tsx`**(第一句 `await requirePlayerUiV2()` 保留):服务端取会话与租户,未登录渲染 `templates/view-guest.html`,已登录渲染 `templates/view-home.html`。页面组件放 `src/components/v2/pages/home/`。
2. **横幅轮播**:服务端调旧首页同一取法(`getEnabledBanners` → `bannerSlides`,见 data-map §2.1),**整图、不叠字**(D-670 ③ M1);点击去处用横幅自己的 `href`,站外地址照旧首页的处理方式;轮播交互用外壳公共件 `useV2Carousel`(不许自己再写一份)。租户一张横幅都没有 → 照旧首页的兜底做法(先读旧首页确认,写进回报)。
3. **六个分类入口**:固定六项、顺序照设计稿,点击走外壳 `games/<类>`;**租户没有某类游戏也照样显示**(D-673 ⑤ / b:进大厅后看到设计稿自己的空状态,那是 P3 的事)。
4. **近期获奖**(设计稿有 → 放,D-673 ⑤):数据走**现有接口** `GET /api/feed?big=1`(`src/app/api/feed/route.ts`,租户作用域、玩家名已打码成「前两字 + ***」、按租户配置的大奖倍数过滤),在客户端 `useEffect` 里取(首渲染给确定的空态,不许首渲染取浏览器值)。显示设计稿要的游戏名 / 金额 / 倍数;**金额走 `money.ts`,前缀 `$`**。
   - 接口给不出的设计稿字段(先逐项对照模板列出来):**停下回报**,不自造口径、不新增接口(D-673 a · D-661)。
   - 接口返回空列表 → 保留这一块,显示一句中文空态(用设计稿同块文字的类名),写进 `closing-diff-P2.md` 待收口拍板。
   - 该接口只覆盖自研游戏的对局(`GameRound`),三方游戏的大奖不在里面 —— 写进 `closing-diff-P2.md`,不扩接口。
5. **已登录信息**:用户名、余额(外壳布局已取,经 `useV2Surfaces().member` 拿;或服务端同口径再取一次,二选一,写明理由)、眼睛遮挡余额(纯前端切换,初值确定);消息未读角标走现有 `v2Notifications`(入口本身仍是外壳的「暂未开放」)。
6. **宽屏(≥1024px)**:设计稿 PC 首页由演示脚本 `pcHome()` 拼出,没有模板 —— 读 `design-source/pc-h5.html` 里的 `pcHome()`,照它的结构写进 `<V2Wide>`(侧栏 / 顶栏是外壳的,页面不画)。
7. 设计稿里的公告条、APP 下载卡、各 `info/*` 入口:按模板 `data-action` 原样保留,外壳弹「暂未开放」。演示文字(写死的用户名 / 余额 / VIP / 获奖记录 / 二维码)一律不搬。
8. **页脚(牌照 / 合作方标志 / 版权年份 / DOUYUFont)不做**:PO 定收口一次性拍板(D-673 ⑦,D-674)。设计稿首页若含页脚,原样留空位不画,写进 `closing-diff-P2.md`。若确需用 `.pc-footer` / `.pc-empty` 这类与旧站撞名的类名 → **停下回报**(护栏要改 `shell.css`,本单不碰)。
9. 写 `docs/campaigns/2026-12-19-new-ui-v2/closing-diff-P2.md`。

明确不做:任何接口改动或新接口 · 横幅叠字(要加字段)· 宽屏 VIP 角标(D-670 ③ M3,要做走补丁单)· 公告 / 消息 / APP 下载的真实页面 · 页脚 · 外壳与公共件(`src/components/v2/common/` · `src/components/v2/shell/` · `src/lib/v2/`)—— 要动就**停下回报** · 旧首页与旧站任何文件 · `.claude/` 规则。

## 3. 交付物

- 改:`src/app/v2/page.tsx`
- 新:`src/components/v2/pages/home/*` · `test/v2Home*.test.ts` · `docs/campaigns/2026-12-19-new-ui-v2/closing-diff-P2.md`

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新增 / 改玩家页 → 实机验收 | ✅ | 见第 4 节,与设计稿原件并排 |
| 新增模块 / 新文件落点 → `docs/modules.md` | ❌ | 不新增 lib |
| 玩家端设计 token / 组件原语 → `frontend-aurora.md` + `design-system.md` | ❌ | `.w2` 是例外区,例外句由 T10 写 |
| 动了活动展示口径 → 打开 `/promotions` 看一眼 | ❌ | 不碰活动 |
| `docs/CHANGELOG.md` | ❌ | 战役收口单写 |

## 4. 完成判据

**档位 B · T2**(理由:一个玩家页 + 页面组件,只调现有 lib 与现有接口,不碰资金、认证与隔离逻辑;是玩家第一眼看到的页面,要实机与证伪)。
**基线 `# tests` = 9557**(指挥官在 `68c60a8` 主树全量实测)。**已知红(17 条)**:15 条 `# TODO PO 2026-09-24` +「反方向:src/components 下每个文件都被 frontend-aurora 或 admin-design 覆盖」·「反方向:玩家端文件都被 frontend-aurora 覆盖(新建目录忘了登记会静默丢规则)」(两条都是规则 `paths:` 两行,PO 定到 T10 收口再改,D-673 ②,**本单不许碰 `.claude/`**)。收尾 `not ok` 清单(去编号)逐条贴,须与这 17 条相同;`test/falsifyScript.test.ts`「跑到一半被 SIGINT…」若偶发红(L-218),单独重跑该文件三次贴结果,不改它。

- **实机(玩家页 · 手机 375 与桌面 1440)**,一律**与设计稿原件同尺寸并排**(L-220):设计稿按第 6 节取回到 `.tmp-P2/design-source/`,`file://` 打开对应画面(手机 `app.html` / 桌面 `pc-h5.html`),/v2 用自建租户 + 程序化玩家会话(做法照 `scripts/e2e-v2-switch.ts`),两边同视口截图拼成一张,逐项量几何(主要块的 x / y / 宽 / 高)与计算样式,差异逐条判「设计稿演示数据 / 有意偏离(说理由)/ 缺陷(当场修)」。只凭单边截图判「看起来对」不算实机。
- 渲染最小字号 ≥ 12px(按 `currentCSSZoom` 乘出来量,贴最小的三个元素及其渲染值)· 输入框渲染 16px · 中文文字的实际字体落在中文字体上(`document.fonts` 或计算样式贴一条)· 水合报错 0(在 `next dev` 上看,属性类水合错误生产构建不报)· 拉宽拉窄(375 → 1440 → 375)不掉登录 · 开关关的租户本页 404。

先证明测量工具是对的:
- 并排量几何 / 计算样式的脚本对**设计稿与 /v2 用同一个函数**取值;正式量之前,先拿一个已知必然不同的东西跑一次(例如在 `.tmp-P2/` 的设计稿副本里把某个块的宽度改掉),确认脚本报得出这条差异,再去量真的。量字号的脚本同理:先喂一个已知 < 12px 的元素,确认它会被报出来。

证伪(T2 上限 2 份,字节级备份 → 拆 → 跑 → 恢复 → `cmp` 回读,报错点名被拆项;备份文件名以 `.log` 结尾):
- **F1** 让首页不论登录与否都渲染 guest 版 → 本单新测试红,并点名「已登录显示 home 版」那一条。
- **F2** 把近期获奖的金额改成直接拼字符串(绕过 `money.ts`)→ 新测试红并点名金额格式那一条(先确认测试喂的金额有小数分位,拼字符串与 `money.ts` 的结果真的不同)。

行为(各贴关键行原文):
1. 访客打开 `/v2` 看到 guest 版、已登录看到 home 版(用户名与余额是夹具账号的,`$` 前缀);占位页的 8px 字不再出现。
2. 横幅:夹具租户建两张启用横幅 → 轮播两张、点击去处正确;停用后不再出现;另一租户的横幅不出现(**隔离:两个租户各建一张,互相看不到**,贴两边的横幅数)。
3. 六个分类入口都在,点击进 `/v2/games/<类>`(P3 未合入前是 404,看到地址对即可)。
4. 近期获奖:夹具造一条超过大奖倍数的自研游戏对局 → 出现在列表里,玩家名打码;造一条低于倍数的 → 不出现;另一租户的不出现。
5. 消息未读角标:夹具给玩家发一条未读站内信 → 角标出现。

收尾三绿:`npm run typecheck` · `npm test` · `npm run docs:check` 各一次,末行 `EXIT=`;写「基线 + 新增 = 终数」。

## 5. 文件触碰面

- 写:`src/app/v2/page.tsx` · `src/components/v2/pages/home/` · `test/v2Home*.test.ts` · `docs/campaigns/2026-12-19-new-ui-v2/closing-diff-P2.md`
- 只读:`docs/campaigns/2026-12-19-new-ui-v2/templates/` · `data-map.md` · `v2-page-pattern.md` · `src/lib/homePage.ts` · `src/lib/banners.ts` · `src/app/api/feed/route.ts` · `src/app/api/notifications/route.ts` · `src/lib/v2/` · `src/components/v2/common/` · `scripts/e2e-v2-switch.ts`
- **不碰** 旧站任何文件 · `src/app/api/` · `src/lib/`(含 `src/lib/v2/`)· `src/app/v2/` 下除 `page.tsx` 外的文件(`(auth)/` 是 P1、`games/` 是 P3)· `src/components/v2/common/` · `src/components/v2/shell/` · `public/v2/` · `.claude/` · `prisma/`
- **敏感目录**:无
- 端口:**3560–3569**。

## 6. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`;别人在途的文件一个都不许动(含 `git stash`)。**本批 P1 ‖ P2 ‖ P3 并行**(D-660,PO 已明示),第 5 节写面互不相交 —— 碰到别人的写面就停下报。
- **`git commit` 之前先 `git diff --cached --stat`**;add + 校验 + commit 写在同一条命令里(纪律 ②ᶠ)。临时目录 `.tmp-P2/` 不入库(它不被忽略,别 add);证伪备份文件名以 `.log` 结尾。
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
- 设计稿原件已移出工作树(D-673 ①):要并排对照时按 `docs/campaigns/2026-12-19-new-ui-v2/design-source/README.txt` 的命令 `git show 7e8edf1:…` 取到 `.tmp-P2/design-source/`,用 Playwright 以 `file://` 打开、所有 http/https 请求 abort。
- **差异留档(D-673 ⑦)**:凡实现时与设计稿不一样的地方(取了 PRD / 接口口径而没照设计稿的、设计稿没有而接口必需补的),逐条写进本单自己的 `docs/campaigns/2026-12-19-new-ui-v2/closing-diff-P2.md`(表格:视图 · 设计稿怎样 · 实现怎样 · 为什么 · 需不需要 PO 收口拍板),T10 汇总给 PO。不许写进 `design-diff.md`(三张单并行会撞)。
- 守卫红了三不许一必须(②ᵈ);证伪恢复只用字节级备份,恢复命令里不许出现 `git`(②⁵);判绿只认退出码(①″);证伪红了核报错文案点名被拆项(②ᵉ)。
- 端口只用本卡给的那一段;判端口读 `/proc/net/tcp`;起站 `node scripts/withTestEnv.mjs -- npx next dev -p <端口>`,只杀自己的 PID,收尾确认端口空。**5432 不通就停下报,不许启动或停止任何 Postgres 簇**(L-219)。只连 `betting_test`;夹具自建租户 + 独有域名(照 `scripts/e2e-v2-switch.ts`),跑完清并回查为 0。
- 回报里把实机关键行、并排截图路径、证伪关键行原文贴进来 —— 工作区合入后会删(L-221)。

## 7. 验收方式

指挥官按协议 §8.3 核验(T2:读 diff + 逐条对第 4 节 + 复证 1 份证伪 + 合并树全量重跑),并亲自看并排截图(L-220)。
