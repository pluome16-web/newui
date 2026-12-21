# X17b · 申请制活动按活动时间窗拒绝 —— 第二段实现(C 档 · T2)

> 档位 **C(资金规则:改了发放前置判定)· T2**。基点 `04ae917`,分支 `cmdr/X17b`。规格:`docs/prd/2026-12-21-promo-application-window.md`(已批,PO D-724,未改)。
> 原始日志在本目录 `*.log`(不入库);临时脚本(补种 / 实机 CDP / 证伪备份)在工作区 `.tmp-X17b/`(不入库,提交前已删)。

## 0. 结论

申请制活动(周期结算 + 玩家申请 + 运营审批)过了结束时间、状态仍是「生效中」时,四个入口现在都按**被申请的那一期**判活动时间窗,
与定时结算是同一对函数、同一个时刻(那一期终点):

| 入口 | 窗口外 / 开始前 | 窗口内 |
|---|---|---|
| 报价 `selfApplyQuote` | 金额 0 + 玩家文案(算钱之前判) | 照常 |
| 玩家申请 `applySelf` | 接口 400「活动已结束,不能再申请」/「活动尚未开始,不能申请」,不落单 | 照常,金额逐分不变 |
| 运营提交审批 `submitApplicationApproval` | 报错给运营(运营文案),单子仍「待处理」,不建审批单 | 照常 |
| 审批执行 `executeApprovedApplication` | 执行失败:申请单「批了但没发出」+ 审批单「执行失败」,原因 = 运营文案,零发放零分录 | 照常发放 |
| 定时结算 `promoSweepExecutor` | 整条跳过(行为不变,改调同一对函数) | 照常 |

## 1. 这次验证把什么维度恒定住了(change-discipline 第二节逐条判)

| 被恒定的量 | 本单怎么判 |
|---|---|
| **时钟 = 此刻**(重点) | **装约束**。判定不读「此刻」,读「那一期终点」—— 这是 PO 选的口径(Q3a = B),也正是让结论不随运行时刻漂的做法。夹具日期全部从**同一个周期对象**派生(截止 = 那一期终点 ± 1ms),月末 / 周末 / 跨年不会让约束失效;单测 ⑥ 显式喂 `now`(报价),⑦⑧ 用 10 天前那一期的键(执行与「此刻」无关)。反解往返单测跑 DAILY / WEEKLY / MONTHLY × 四种偏移(+480 / 0 / −300 / +330)× 跨月跨年锚点;对拍 ⑨ 跑三种时区 × 三种周期 × 一串截止 / 起点。**接受的一条**:E2E ⑦ 与实机用真实「此刻」取「昨天」那一期,租户时区零点附近跑时「昨天」会换一天 —— 两边的夹具都从同一个 `previousPeriodTz(now)` 派生,换一天约束仍成立。 |
| 并发 = 1 | **接受**。本单只加拒绝、不加写入;执行失败写回走既有 `failApplication`(`status='SUBMITTED'` 条件更新,`promoApplicationExec.ts:132-136`)与审批闸既有的 `FOR UPDATE` 认领(`approvals.ts:433-438`)。E2E 连跑两遍(`e2e-sweep-run1.log` / `run2.log`)。 |
| 历史 = 空 | **接受,PO 已定**(Q6):已发的不追回、在途单不做一次性处理。存量在途单的去向 E2E ⑦-c 与实机都按「修复前已建 / 已提交」造了一遍:提交被拒、执行失败写回原因。 |
| 路径 = 单条 | **装约束**:申请这条路与定时结算对同一条活动的结论逐期一致 —— 单测 ⑨ 纯函数对拍 + E2E ⑦-d 真库同租户四条规则跑一次定时结算对拍 + 源码守卫 ⑪ 钉两边都调同一对函数。 |
| 准入闸 = 只有活代码在过它 | 改了发放前置判定 → 收尾跑了 `npm run test:rewards`(见 §6)。 |
| 渲染 = 不看也知道 | 实机看了玩家页两档宽度与后台两页(§5)。 |
| 配置 = 手写正确 | 不适用:无新配置 / 开关(PO Q5「不设开关」)。 |
| 可观测 = 不需要 | 四处拒绝都对人可见;定时结算因时间窗跳过仍不计数 —— PRD §10 已接受,随 Q3b 那张单处理。 |

## 2. PRD §4 验收逐条

- [x] **窗口外**:报价 `amountCents = 0` 且给玩家文案(单测 ① ⑥;E2E ⑦-b 经申请);申请被拒且不落申请单(单测 ②;E2E ⑦-b「零申请单」;实机接口 400);提交审批被拒且申请单仍 PENDING(单测 ③ ⑦;E2E ⑦-c;实机「待处理」列表里那张仍在);审批执行被拒、零 `RewardGrant`、零分录、申请单 FAILED、审批单 FAILED、原因为运营文案(单测 ④ ⑦;E2E ⑦-c;实机 `live-ledger.log`:RewardGrant 0 · JournalEntry 0 · 审批单 FAILED + 运营文案)。
- [x] **窗口内**:四处照常放行(单测 ①′–④′ 改前改后都绿 —— `guard-before-red.log` 第 5–8 条 ok · `guard-after.log`);金额与改前逐分相同(E2E ⑦-a:净亏 50000 × 10% = 5000,与改前同一公式;实机接口对进行中那条返回 `amountCents 5000`)。
- [x] **截止那一毫秒**(`endsAt == T`)算期内、过一毫秒算期外:单测 ⑥(报价)⑦(执行 / 提交)⑧(起点一侧 `startsAt == T` 期内、`+1ms` 期外);E2E ⑦-a 的 EDGE 规则(截止 = 那一期终点、此刻已过截止)真发 5000。
- [x] **Q3a = B 对拍**:单测 ⑨ —— 三种时区 × DAILY / WEEKLY / MONTHLY × 三个锚点 × 五种截止偏移 × 三种起点偏移,申请这条路(周期键反解)与定时结算(那一期终点)逐期结论一致,期内 / 期外两种结论都出现过(区分度前置断言);E2E ⑦-d 真库对拍。
- [x] **隔离**:判定只用已按 `tenantId` 取出的活动与申请单,不新增查询;反解用的时区取本租户行(`reportTzOf(tenantId)` / `tenantById(tenantId)`)。单测 ⑤ 替身自证:别的租户查不到活动 / 申请单。
- [x] **资金**:修后复跑 —— E2E ⑦ 窗口外 / 开始前两条规则零 `RewardGrant`,窗口内 + EDGE 各 5000,整租户分录和为 0,p1 余额 10000、p2 余额 0(PRD 原夹具是 A/B 两条各 10000;本单 E2E 用同形夹具,金额 5000)。
- [x] **附录 A SQL** 在修后库上跑(`prod-check-live.log`,`betting_test`,实机夹具在场时):已批准 / 已发放段 **0 行**(全库);在途段只有夹具那张待审单(`x17bfx-probe | PENDING | 5000`)—— 上线后它会被拒,正是 §3.2 写的去向。SQL 文件未改。

## 3. 测量工具先证明是对的(两个方向)

- **改前**(新基线 `04ae917`,只删 `PENDING_STAGE2`):`guard-before-red.log` —— ①②③④ 四条 `not ok`,各点名一处:
  `selfApplyQuote 越过时间窗走到了算钱那一步` · `applySelf 没有按时间窗拒绝` · `submitApplicationApproval 没有按时间窗拒绝(…approvalRequest.create)` · `executeApprovedApplication 没有按时间窗拒绝,会走到发钱(…user.findMany)`;反方向 ①′–④′ 与 ⑤ 照绿。
- **改后**:`guard-after.log` —— 15 条全 ok。

## 4. 证伪(字节级备份 → 拆 → 跑 → 恢复 → cmp)

每次各自 `cp -p` 一份新鲜备份到 `.tmp-X17b/F*-*.bak.log`(与注入写在同一条命令里),恢复只用 `cp -p` 回写,恢复命令里没有 `git`,恢复后 `cmp` 一致并回读关键行。

| # | 拆什么 | 红了哪些(文案点名被拆项) | 日志 |
|---|---|---|---|
| F1 | 删 `executeApprovedApplication` 里那两行时间窗判定 | ④ `过期后审批执行仍放行:executeApprovedApplication 没有按时间窗拒绝`;连带 ⑦ ⑧ ⑩(都经执行那一处)与 ⑪ `executeApprovedApplication 没有调 applicationWindowRefusal`;①②③ 与 ①′–④′ 照绿 | `F1-exec-gate-removed.log` |
| F2 | 报价改成按「此刻」判(`windowEnded(a.spec, a.now)`) | ⑥ `此刻已过截止、但那一期在窗口内 —— 报价被拦了(口径成了「按此刻」…)`;⑪ `selfApplyQuote 没有按那一期终点调 windowEnded(a.spec, end)`;①–④ 照绿(那些夹具两种口径都该拒) | `F2-quote-by-now.log` |
| F3 | `periodBoundsOfKey` 的 WEEKLY 起点偏一天 | 反解往返 WEEKLY `WEEKLY 反解不是逆(2027-01-05T10:00:00Z · 480 · W:2026-12-28~2027-01-03)`;不同源固定值那条也红;DAILY / MONTHLY 照绿 | `F3-weekly-off-by-one.log` |
| F4 | 定时结算改回 `startsAt > asOf \|\| endsAt < asOf` 字面比较 | 只有 ⑪ 红:`promoSweepExecutor 里出现了 endsAt / startsAt 的字面比较` | `F4-sweep-literal.log` |

## 5. 实机(`next dev -p 3860` · betting_test · 夹具 `x17bfx-` · 域名 `x17b.localhost`)

夹具:`adminLiveFixture up`(两名租户超管 a / b,`fixture-up.log`)+ 补种(`.tmp-X17b/seed.ts`,`seed-up.log`):两名玩家「昨天」各净亏 50000;两条申请制活动 —— 「已截止」(截止 3 天前,状态仍 ACTIVE)与「进行中」;已截止那条上两张**修复前已建**的存量单:p2 待审、p1 已提交(a 提交的审批单)。

| 面 | 看到的 | 证据 |
|---|---|---|
| 玩家 `/promotions` 375 | 已截止那张卡不显示,进行中那张在;`pageerror` 0 | `375-promotions.png` · `live.log` |
| 玩家 `/promotions` 1440 | 同上;控制台 0 条 | `1440-promotions.png` |
| 玩家直接打申请接口 | 已截止那条 → `400 {"error":"活动已结束,不能再申请"}`;进行中那条 → `200 amountCents 5000`(反方向) | `live.log` |
| 后台「活动审核」· 运营 a 点「批准发放」(p2 那张) | 红色提示「活动已于 2026-12-19 结束,这一期(2026-12-21)不在活动时间内,不发放」;刷新后那张仍「待处理」 | `admin-promo-applications-submit-refused.png` · `live.log` 第 3–5 轮 |
| 后台「审批待办」· 运营 b 批准 a 提交的那条 | 执行失败;「历史」页签「结果说明」列红字为运营文案(单行截断、悬停看全,`OneLine` tooltip) | `admin-approvals-history.png` |
| 后台「活动审核」· 全部 | p1 那张状态「批了但没发出」,「说明」列为运营文案(单行截断,`title` 为全文) | `admin-promo-applications-all-reason.png` |
| 库 | 夹具租户 RewardGrant 0 · JournalEntry 0 · 申请单 FAILED 1 / PENDING 2 · 审批单 FAILED 1(原因 = 运营文案) | `live-ledger.log` |

admin-design 三项(`live.log` 第 1 轮的量值):
- **列宽**:两页原因列都是 240px(「审批待办」结果说明 · 「活动审核」说明,都取自档位常量),长原因单行截断 + 悬停看全 —— 规范 §「长尾文本列按中位数给 … 截断是设计内的」;
- **scroll.x 生效**:两页表格 `scrollWidth` 1600 / 1590 > 容器 1132,`overflow-x: auto`,横滚条出现,没有竖排;
- **行高**:「审批待办」历史那一行 68px;「活动审核」三行都是 49px —— 长原因没有撑高行。
- 页面报错:`pageerror`(未捕获异常)各页 0。网络层 error 两类:`/favicon.ico` 404(dev 实例常驻,与本单无关)· `POST /api/admin/promo-applications` 400(就是这次拒绝本身,按设计返回 400 + 原因)。

第 1 轮里「批准发放」那一步取到 `no-row`、「审批待办」提示取到空串:那是 dev 实例首次编译页面 / 接口比脚本等的久;审批确已执行(历史页签与库都有),「批准发放」在第 3–5 轮补做并取到提示原文(`live.log` 原样保留五轮)。

收尾:实例按进程组停掉,3860 回查空闲;`tsconfig.json` 用 `.tmp-X17b/tsconfig.json.log` 恢复后 `cmp` 一致;`.next-x17b` 已删;补种 `down`(`seed-down.log`:玩家会话 1 · 域名 1)→ 夹具 `down`(`fixture-down.log`)→ 按租户 id `check` 残留全 0(`fixture-check.log`)。

## 6. E2E 与三绿

- `scripts/e2e-promo-sweep-executor.ts` 扩 ⑦(四组断言,真库,走真实 `applySelf → submitApplicationApproval → approveRequest`):窗口内 / 截止恰为那一期终点 / 窗口外 / 开始前 · 存量在途 · 与定时结算对拍;原 ①–⑥ 定时结算断言全绿(**行为不变**)。连跑两遍:`e2e-sweep-run1.log` · `e2e-sweep-run2.log`,⑦ 夹具租户整删回查「残留表 0 张 · 租户行 0」。
- `npm run typecheck`:**EXIT=0**(`typecheck.log`)。
- `npm test`:`# tests 9869` · `# pass 9850` · `# fail 2` · `# todo 15` · `# skipped 2`,末行 `EXIT=1`(`test.log`)。基线 9861(`04ae917`)+ 新增 8 = 9869:`promoApplicationWindow.test.ts` 12 → 15(+3:原三条 `test.todo` 改真测试 + 对拍 ⑨ / fail-closed ⑩ / 源码守卫 ⑪,原 `PENDING_STAGE2` 四条在基线里已按 todo 计数;改前 12 条见 `guard-before-red.log`、改后 15 条见 `guard-after.log`)· `cashbackPeriods.test.ts` +5(反解往返)。`not ok` 共 17 条(`fail 2` + `todo 15`),去编号后与基点名单(`.tmp-X17b/notok-pre.txt`,基点 `04ae917` 全量输出里取的;随临时目录在提交前删除,内容与下列逐字相同)排序后 `diff` 为空 —— 即已知红 17 条:15 条 `# TODO PO 2026-09-24` + 规则 `paths:` 两条「反方向」,本单零新增红。
  收尾 `not ok`(去编号,原样):
  - **尺寸字面量只许出现在 bannerSpec.ts**(src + prisma + scripts + 活文档 反查) # TODO PO 2026-09-24 定先不拦:远端同事电脑端样式改动所致,照跑照报、不判红(ADR-54)
  - 反方向:玩家端文件都被 frontend-aurora 覆盖(新建目录忘了登记会静默丢规则)
  - 反方向:src/components 下每个文件都被 frontend-aurora 或 admin-design 覆盖
  - 厂商清单由上架数据生成,组件与页面里不出现厂商名 # TODO PO 2026-09-24 定先不拦:远端同事电脑端样式改动所致,照跑照报、不判红(ADR-54)
  - 厂商厅:每种屏宽各有且只有一个门 —— 电脑走首页厂商卡,手机走游戏厅里的厂商下钻 # TODO PO 2026-09-24 定先不拦:远端同事电脑端样式改动所致,照跑照报、不判红(ADR-54)
  - ⑬′ 未登录且未遮罩:不渲染会整页跳转的 Link,必须走 openAuth 弹登录框 # TODO PO 2026-09-24 定先不拦:远端同事 6c2fc856 改动所致,照跑照报、不判红(ADR-54)
  - ⑩ 玩家端:自建二级与厂商同处一行胶囊,且带前缀防撞 # TODO PO 2026-09-24 定先不拦:远端同事 6c2fc856 改动所致,照跑照报、不判红(ADR-54)
  - A③ 游戏厅网格:手机那份 `lg:hidden`、电脑那份用 PcGameCard 且透传 loggedIn # TODO PO 2026-09-24 定先不拦:远端同事电脑端样式改动所致,照跑照报、不判红(ADR-54)
  - B② 卡片:维护遮罩复用同一份文案,原型的 HOT / NEW / 热度字没有数据就不画 # TODO PO 2026-09-24 定先不拦:远端同事 6c2fc856 改动所致,照跑照报、不判红(ADR-54)
  - B③ 电脑端游戏卡优先官方封面，缺图回退上传图和渐变；手机继续读原图 # TODO PO 2026-09-24 定先不拦:远端同事 6c2fc856 改动所致,照跑照报、不判红(ADR-54)
  - ③ 占位版块不写数字:统计卡 / APP 下载 / 游客与未开放的六合彩 # TODO PO 2026-09-24 定先不拦:线上是演示环境,首页演示数字有意为之(ADR-54)
  - 动效在「减少动效」时关掉:倾斜 / 磁吸 / 视差走同一个判定,进场不先藏 # TODO PO 2026-09-24 定先不拦:远端同事电脑端样式改动所致,照跑照报、不判红(ADR-54)
  - 标签全开:恰好七项,顺序为 活动 · 签到 · 返水 · VIP · 奖金 · 幸运转盘 · 猜单双(D-8;两款小游戏 2026-09-19 加) # TODO PO 2026-09-24 定先不拦:远端同事 18c6449f 加「福利刮刮乐」演示入口所致(演示页、租户关不掉),照跑照报、不判红(ADR-54)
  - 两款小游戏的标签各跟各的开关(逐款各钉一条) # TODO PO 2026-09-24 定先不拦:远端同事 18c6449f 加「福利刮刮乐」演示入口所致(演示页、租户关不掉),照跑照报、不判红(ADR-54)
  - 租户关签到:「签到」整项消失,其余顺序不变 # TODO PO 2026-09-24 定先不拦:远端同事 18c6449f 加「福利刮刮乐」演示入口所致(演示页、租户关不掉),照跑照报、不判红(ADR-54)
  - 租户关 VIP:「VIP」整项消失,「返水」仍在(返水开关与 VIP 已解耦) # TODO PO 2026-09-24 定先不拦:远端同事 18c6449f 加「福利刮刮乐」演示入口所致(演示页、租户关不掉),照跑照报、不判红(ADR-54)
  - 两个都关:只剩活动 · 返水 · 奖金 # TODO PO 2026-09-24 定先不拦:远端同事 18c6449f 加「福利刮刮乐」演示入口所致(演示页、租户关不掉),照跑照报、不判红(ADR-54)
- `npm run docs:check`:`docs:check 通过 — 清单与代码一致(124 模型 / 253 路由 / 632 lib)`,**EXIT=0**(`docs-check.log`)。
- `npm run test:rewards`(change-discipline「准入闸」那一行):原样跑一次停在「单测」一步(`test-rewards.log`,`EXIT=1`)—— 聚合器的单测步就是 `npm test`,基点上那 17 条已知红让它在这一步退出,后面的 E2E 一条没跑。于是用一份**只删掉「单测」那一行**的聚合器副本(与 `scripts/test-rewards.mjs` 的差异只有这一行 + 两条相对 import 路径,放在 `.tmp-X17b/`、不入库)补跑 E2E,单测已由上面 `test.log` 单独覆盖:`SKIP_HTTP=1` 下 143 步全 ✓(含 typecheck 与本单扩的「SWEEP 真发执行器 E2E」),末行 `✅ 全量回归通过(1212s)` · **EXIT=0**(`test-rewards-e2e-only.log`)。第一轮补跑红在「补漏 ×2 E2E」(`e2e-backfill.ts:82` `5 !== 1`:补漏按设计扫全库时间窗,共享 `betting_test` 上同时段别的写入被计进来),该脚本单独重跑绿、第二轮整轮绿;本单未碰补漏代码。HTTP 层跳过:它要求 `.next` 构建比源码新,而 worktree 里禁跑 `npm run build`;本单不改任何路由 / 页面代码,HTTP 层的鉴权 / zod / 审计三层不在改动面上(两条后台入口的拒绝由 §5 实机经真 HTTP 打过)。

## 7. 文档回写

| Doc Maintenance 那一行 | 本单 |
|---|---|
| 业务流程 → `docs/flows.md` | ✅ 周期结算图加时间窗一行;新增「申请制(玩家申请 + 运营审批)的时间窗闸」一节 |
| 玩家可见口径 → `docs/knowledge-base-player.md` | ✅ §10.2.1 加「活动结束后就不能再申请了」(不写数值) |
| 发放规则展示口径 → `/promotions` 看一眼 | ✅ §5 |
| `docs/CHANGELOG.md` | ✅ 一条(含合入清单六条) |
| 其余各行 | 不适用(无 schema / 新文件落点 / 部署 / 新页面) |
