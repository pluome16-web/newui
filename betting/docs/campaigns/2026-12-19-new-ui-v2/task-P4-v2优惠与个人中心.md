# P4 · /v2 优惠与个人中心(C 档 · T2)

> 战役「新玩家前端 /v2 接入」页面批第 4 张,**等 P1 合入后再派**(两张都动 `src/lib/v2/` 公共件,D-660)。派单模式:自动(协议 §8)。plan:`docs/campaigns/2026-12-19-new-ui-v2/plan.md`(D-661 · D-670 · D-673 · D-674)。PRD:`docs/prd/2026-12-19-new-ui-v2-integration.md`(PO 已批)。上游:T02 / T02b / P1 已合。

## 1. 背景

/v2 底栏的「优惠」「我的」今天都是 404。本单做设计稿的优惠列表(只读,申请 / 报名跳旧优惠页)和个人中心(PO 验收清单 A6:点个人中心未登录先去登录)。

PO 2026-12-19 的答复里落在本单的(D-673):③「收回额度」**弹「暂未开放」**;⑤ 货币 **$(美元)** · 活动倒计时**按新加坡时区,「结束」指停止报名** · 「加入第 N 天」**按商户(租户)自己的时区** · 「我的」统计**照设计稿**;⑦ 差异完整记录、收口时一次性拍板。指挥官据此的实现层裁定(D-673 a):「照设计稿」的数如果平台**没有现成口径**,停下报,不自造口径。

## 2. 范围 + 明确不做

做:
1. **`/v2/offers`**:照 `templates/view-offers.html`。服务端调旧活动页同一个函数 `listPlayerPromotions(tenant.id, user?.id ?? null)`(D-661,写法示意见 `v2-page-pattern.md` §3);标题 / 说明 / 状态用 `PlayerPromotion` 现有字段,状态词沿用旧活动页的中文(不自造)。
   - **卡片图**:用设计稿的通用底图 + 活动标题文字(D-670 ③ M8),不加字段。
   - **分类筛选**:按 `categoryKeys` 分组(空 = 综合);筛选项名称与平台分类名的对应写进回报与 `closing-diff-P4.md`。
   - **倒计时(D-673 ⑤)**:「结束」= **停止报名**的时刻。先核 `src/lib/promoOptIn*.ts` / `promoPlayer.ts`:报名是不是一直开到活动窗口结束(`PlayerPromotion.endsAt`,即 `spec.window.endsAt`)。**是** → 倒计时数到 `endsAt`;**另有报名截止字段** → 数到那个字段;**两者都不是、或要新加字段才能表达** → **停下回报**。显示结束时刻一律按**新加坡时区(UTC+8)**格式化(服务端算好整句传下去,同 `enrolledNote` 写法 —— 客户端自己格式化会按浏览器时区);剩余时间在 `useEffect` 里走秒(首渲染给服务端算好的确定值)。活动没有结束时刻 → 不显示倒计时,写进 `closing-diff-P4.md`。
   - **申请 / 报名 / 详情**:跳旧优惠页 `/promotions`(PRD §3.1,首批只读)。
2. **`/v2/me`**(需登录):服务端判会话 —— **用 P1 已合入的 `src/app/v2/(auth)/signedIn.ts` 的 `signedInHere`**(会话租户 = 本域名租户,与外壳同一口径,不许再写第三份),未登录 `redirect(v2LoginHref('/v2/me'))`。照 `templates/view-me.html`:
   - 头像 / 用户名:`getCurrentUser()`(`displayName || username`,旧「我的」同一取法)。
   - **「加入第 N 天」(D-673 ⑤)**:按**租户时区**(`tenantTzOffsetMin(tenant)`)算 `User.createdAt` 到今天是第几天,服务端算好整句;口径「注册当天算第 1 天」(与设计稿句式一致,写进回报)。设计稿句子里的站名「W国际」换成租户自己的站名(取法照旧站,先查,写明来源)。
   - VIP 等级 / 升级进度:沿用旧「我的」与 VIP 中心现有口径(data-map §2.6),不另算。
   - 钱包余额 + 眼睛 + 刷新(`refresh` / `balance` 动作):余额走 `money.ts`、前缀 `$`;刷新走现有 `v2Wallet`。
   - **数据概览(D-673 ⑤「照设计稿」)**:设计稿是 今日 / 近3天 / 近7天 × 实际盈亏 / 返水返佣 / 彩金优惠。**动手前先逐项找现有口径**:每一个(周期 × 指标)组合,在 `src/lib/` 里找旧站已有的、按用户取这个数的函数(旧「我的」统计、资金明细、返水 / 返佣 / 活动奖金的玩家侧汇总),**按租户时区切「今日」**;九格逐格列「用哪个函数 · 文件:行号 · 口径一句话」。**任何一格找不到现成口径 → 停下回报**(D-673 a:不自造口径、不新增接口);找全了才写。
   - 「收回额度」`recover`(D-673 ③,破例划给本单):在 `src/lib/v2/comingSoon.ts` 的映射表里加一项,点击弹「暂未开放」(标题「收回额度」)。`v2-page-pattern.md` §2 里「`recover` 谁都不接」那一行由指挥官合入后改,本单不碰该文件。
   - **分享好友** `share`:复制当前站点地址(`location.origin + '/v2'`,点击时取,不在首渲染取),成功 / 失败各一条中文提示(`notice`)。
   - **退出登录** `logout`:先弹确认(`openPanel`,按钮照设计稿类名),确认后 `v2Logout` + `router.refresh()` + 回 `/v2`。
   - 其余入口(提款 / 转账 / 资金明细 / 投注记录 / 盈亏报表 / 钱包管理 / TG小程序 / 安全中心 / 新手教程 / APP下载 / VIP特权)按模板 `info/*` 原样保留;「充值」走外壳(P1 已改成未登录提示先登录)。
3. **宽屏(≥1024px)**:设计稿 PC 版由演示脚本 `pcOffers()` / `pcProfile()` 拼出 —— 读 `design-source/pc-h5.html` 里这两个函数,照它们写进 `<V2Wide>`。
4. **埋点登记**:新页 `/v2/offers`、`/v2/me` 必须登记进 `src/lib/trackPaths.ts` 的 `NOT_TRACKED`(不登记 `test/trackPaths.test.ts` 即红),理由句照 `/v2/login` 那两行的口径(写面扩这两行,D-668 ① 先例)。
5. 写 `docs/campaigns/2026-12-19-new-ui-v2/closing-diff-P4.md`。

明确不做:活动申请 / 报名本身(跳旧页)· 新增任何字段、接口、统计口径 · 充值 / 提款等资金页面 · 页脚(收口拍板)· 其余公共件(`V2Surfaces.tsx` / `Dock.tsx` / `PcFrame.tsx` / `shell.css` / `actions.ts` / `api.ts` / `nextPath.ts`)—— 要动就**停下回报**;`comingSoon.ts` 只许加 `recover` 一项 · 旧站任何文件 · `.claude/` 规则。要用 `.pc-empty` / `.pc-footer` 这类与旧站撞名的类名 → **停下回报**。

## 3. 交付物

- 新:`src/app/v2/offers/page.tsx` · `src/app/v2/me/page.tsx` · `src/components/v2/pages/offers/*` · `src/components/v2/pages/me/*` · `test/v2Offers*.test.ts` · `test/v2Me*.test.ts` · `docs/campaigns/2026-12-19-new-ui-v2/closing-diff-P4.md`
- 改(D-673 ③ 破例):`src/lib/v2/comingSoon.ts`(只加 `recover` 一项)· 钉 `comingSoon` 表的那条既有测试(只改条数 / 加这一项)· `src/lib/trackPaths.ts`(只加两行登记)

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新增 / 改玩家页 → 实机验收 | ✅ | 见第 4 节,与设计稿原件并排 |
| 动了活动展示口径 → 打开 `/promotions` 看一眼 | ✅ | 不改口径,但新增一处活动展示面:实机时同一夹具活动在旧 `/promotions` 与 `/v2/offers` 各看一眼,状态与结束时刻一致 |
| 玩家可见口径 → `knowledge-base-player.md` | ❌ | 不改玩家侧规则;倒计时与统计沿用现有口径 |
| 新增模块 / 新文件落点 → `docs/modules.md` | ❌ | 不新增 lib |
| `docs/CHANGELOG.md` | ❌ | 战役收口单写 |

## 4. 完成判据

**档位 C · T2**(理由:两个玩家页 + 公共件一处 + 读资金相关统计口径(只读,不改);统计九格要逐格找现有口径,猜错就是给玩家看错的钱数)。
**基线 `# tests` = <派单时填>**(指挥官在派单提交的主树全量实测)。**已知红(17 条)**:15 条 `# TODO PO 2026-09-24` +「反方向:src/components 下每个文件都被 frontend-aurora 或 admin-design 覆盖」·「反方向:玩家端文件都被 frontend-aurora 覆盖(新建目录忘了登记会静默丢规则)」(两条都是规则 `paths:` 两行,PO 定到 T10 收口再改,D-673 ②,**本单不许碰 `.claude/`**)。收尾 `not ok` 清单(去编号)逐条贴,须与这 17 条相同;`test/falsifyScript.test.ts`「跑到一半被 SIGINT…」若偶发红(L-218),单独重跑该文件三次贴结果,不改它。

- **实机(玩家页 · 手机 375 与桌面 1440)**,一律**与设计稿原件同尺寸并排**(L-220):设计稿按第 6 节取回到 `.tmp-P4/design-source/`,`file://` 打开对应画面(手机 `app.html` / 桌面 `pc-h5.html`),/v2 用自建租户 + 程序化玩家会话(做法照 `scripts/e2e-v2-switch.ts`),两边同视口截图拼成一张,逐项量几何(主要块的 x / y / 宽 / 高)与计算样式,差异逐条判「设计稿演示数据 / 有意偏离(说理由)/ 缺陷(当场修)」。只凭单边截图判「看起来对」不算实机。
- 渲染最小字号 ≥ 12px(按 `currentCSSZoom` 乘出来量,贴最小的三个元素及其渲染值)· 输入框渲染 16px · 中文文字的实际字体落在中文字体上(`document.fonts` 或计算样式贴一条)· 水合报错 0(在 `next dev` 上看,属性类水合错误生产构建不报)· 拉宽拉窄(375 → 1440 → 375)不掉登录 · 开关关的租户本页 404。

先证明测量工具是对的:
- 并排量几何 / 计算样式的脚本对**设计稿与 /v2 用同一个函数**取值;正式量之前,先拿一个已知必然不同的东西跑一次(例如在 `.tmp-P4/` 的设计稿副本里把某个块的宽度改掉),确认脚本报得出这条差异,再去量真的。量字号的脚本同理:先喂一个已知 < 12px 的元素,确认它会被报出来。

证伪(T2 上限 2 份,字节级备份 → 拆 → 跑 → 恢复 → `cmp` 回读,报错点名被拆项;备份文件名以 `.log` 结尾):
- **F1** 把「加入第 N 天」改成按 UTC 切日 → 本单新测试红,并点名时区那一条(先确认测试的夹具时刻落在「租户时区已过零点、UTC 还没过」的窗口里,两种算法结果真的不同)。
- **F2** 把倒计时结束时刻的格式化改成不带时区(按运行环境)→ 新测试红并点名新加坡时区那一条(同理先确认夹具时刻在两种时区下日期不同)。

行为(各贴关键行原文):
1. `/v2/offers`:夹具租户建一条要报名、带结束时刻的活动 + 一条不要报名的 → 两条都显示,状态与旧 `/promotions` 一致,结束时刻按新加坡时区显示、倒计时走秒;另一租户的活动不出现。
2. 未登录点「我的」→ `/v2/login?next=%2Fv2%2Fme` → 登录后回到 `/v2/me`。
3. `/v2/me`:用户名、加入天数(夹具账号的注册时刻贴出来,与显示的 N 对得上)、余额(`$`)、数据概览三个周期各切一次,九格各与对应现有函数直调的结果一致(贴对照表)。
4. 「收回额度」弹「暂未开放」;分享好友复制到的是本站地址;退出登录先确认、确认后回到 `/v2` 访客版。

收尾三绿:`npm run typecheck` · `npm test` · `npm run docs:check` 各一次,末行 `EXIT=`;写「基线 + 新增 = 终数」(基线以派单提交上指挥官实测的数为准,派单时更新)。

## 5. 文件触碰面

- 写:`src/app/v2/offers/` · `src/app/v2/me/` · `src/components/v2/pages/offers/` · `src/components/v2/pages/me/` · `test/v2Offers*.test.ts` · `test/v2Me*.test.ts` · `src/lib/v2/comingSoon.ts`(仅加 `recover`)· `src/lib/trackPaths.ts`(仅 `NOT_TRACKED` 两行)· 钉 `comingSoon` 表的既有测试(仅对应断言)· `docs/campaigns/2026-12-19-new-ui-v2/closing-diff-P4.md`
- 只读:`docs/campaigns/2026-12-19-new-ui-v2/templates/` · `data-map.md` · `v2-page-pattern.md` · `src/lib/promoPlayer.ts` · `src/lib/promoOptIn*.ts` · `src/lib/tenant*` · `src/lib/vipView.ts` · 旧「我的」`src/app/(member)/account/` · 旧活动页 · `src/app/api/account/` · `src/lib/v2/` 其余文件 · `scripts/e2e-v2-switch.ts`
- **不碰** 旧站任何文件 · `src/app/api/` · `src/lib/` 下除 `src/lib/v2/comingSoon.ts` 与 `src/lib/trackPaths.ts` 外的文件 · `src/app/v2/` 下除 `offers/` `me/` 外的文件 · `src/components/v2/common/` · `src/components/v2/shell/` · `public/v2/` · `.claude/` · `prisma/`
- **敏感目录**:`src/lib/`(只读资金相关函数;读一遍 `src/lib/CLAUDE.md`,不改任何资金文件)
- 端口:**3580–3589**。

## 6. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`;别人在途的文件一个都不许动(含 `git stash`)。本单派出时可能仍有 P2 / P3 在途(D-660 并行,PO 已明示),第 5 节写面互不相交 —— 碰到别人的写面就停下报。
- **`git commit` 之前先 `git diff --cached --stat`**;add + 校验 + commit 写在同一条命令里(纪律 ②ᶠ)。临时目录 `.tmp-P4/` 不入库(它不被忽略,别 add);证伪备份文件名以 `.log` 结尾。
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
- 设计稿原件已移出工作树(D-673 ①):要并排对照时按 `docs/campaigns/2026-12-19-new-ui-v2/design-source/README.txt` 的命令 `git show 7e8edf1:…` 取到 `.tmp-P4/design-source/`,用 Playwright 以 `file://` 打开、所有 http/https 请求 abort。
- **差异留档(D-673 ⑦)**:凡实现时与设计稿不一样的地方(取了 PRD / 接口口径而没照设计稿的、设计稿没有而接口必需补的),逐条写进本单自己的 `docs/campaigns/2026-12-19-new-ui-v2/closing-diff-P4.md`(表格:视图 · 设计稿怎样 · 实现怎样 · 为什么 · 需不需要 PO 收口拍板),T10 汇总给 PO。不许写进 `design-diff.md`(三张单并行会撞)。
- 守卫红了三不许一必须(②ᵈ);证伪恢复只用字节级备份,恢复命令里不许出现 `git`(②⁵);判绿只认退出码(①″);证伪红了核报错文案点名被拆项(②ᵉ)。
- 端口只用本卡给的那一段;判端口读 `/proc/net/tcp`;起站 `node scripts/withTestEnv.mjs -- npx next dev -p <端口>`,只杀自己的 PID,收尾确认端口空。**5432 不通就停下报,不许启动或停止任何 Postgres 簇**(L-219)。只连 `betting_test`;夹具自建租户 + 独有域名(照 `scripts/e2e-v2-switch.ts`),跑完清并回查为 0。
- 回报里把实机关键行、并排截图路径、证伪关键行原文贴进来 —— 工作区合入后会删(L-221)。

## 7. 验收方式

指挥官按协议 §8.3 核验(T2:读 diff + 逐条对第 4 节 + 复证 1 份证伪 + 合并树全量重跑),并亲自看并排截图(L-220)。
