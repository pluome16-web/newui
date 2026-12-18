# T18 · 对账总览 —— 旧「对账管理」路径改放总览：待办 · 维度卡片 · 对账日历 · 金额指标 · 数据源，一页看今天对账的全局

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Opus 5.5(D-526)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md` §5.1 T1 页(约 777 行:待办 · 金额指标 · 日历 · 维度卡片 · 数据源块，权限 `recon.manage`)· §5.3 拆迁表(约 810 行：原路径改放 T1)· 数据源块字段(约 266 行)· 维度卡片非「一致」不许绿(约 483 行)· 没有能力声明显示「未接入对账」(约 396 行)· 漏跑的一天格子留空(约 929 行)· 当前结论取最新一行(约 927 行,D-473)· 指标一律带金额(约 823 行);
> - 台账 D-610(旧页「充提按状态」三栏由本卡接走)· **D-613**(摸底结论、拆段、代定项、待 PO 两题)。
>
> 前置:T28 合入本地 master(`f4a85cfd`,旧页只剩「充提按状态」三栏 + 三条跳转提示)。
>
> 流程档 **C**(新读层 + 接口 + 页面 + 旧接口删除 + 多处链接改指，跨 ≥3 层)· 验证档 **T2**(只读、不动钱，读授权后租户数据 → 隔离断言必做;同 T9 / T11 先例)。**本卡由 PO 过目后才派**(PO 2026-09-29 答「A A A」:未核平金额 A · 自动匹配率 A · 卡照准,D-614)。**本单不新增模型、不加列、不加索引**(`ReconRun @@index([tenantId, dimension, windowDate, finishedAt])` 够用:每租户每月约 4000 行)。**两段**,第①段不依赖待 PO 的两题。

## 1. 背景与口径

旧「对账管理」页 `/admin/reconciliation` 的内容已被资金监控(T29)、法币渠道对账(T11a)、资金安全(T28)全部接走，只剩「充提按状态」三栏(PO 定由本卡接走,D-610)。PRD 要把这个路径改成对账总览：运营一进「对账」先看到今天要做什么、哪些维度不对、哪天漏跑、钱差多少、数据源健不健康，再点进各页处理。**总览只汇总、不判定、不处置**:每个数字都来自已有的判定与读层，并链到它的出处页。

**口径(PO 定的标「PO 定」,待 PO 的标「待 PO」,其余指挥官代定、PO 可推翻)**:

1. **路径 / 菜单 / 权限**:路径不变 `/admin/reconciliation`;菜单名「对账管理」→「对账总览」,图标不变;权限 `recon.manage`(PRD 735 行),不新增键。**只改菜单显示名，不改权限键 `recon.manage` 的显示名**(它也叫「对账管理」,是另一回事)。
2. **只放真做了的**(同 T11a 先例):PRD 里属于二期 T22 的东西 —— 待日终确认、日历上的「已确认 / 确认后有变化」标记、超 2 天未确认标黄、单人确认可见 —— **本卡不做、也不占位**(`ReconDayClose` 表不存在,D-580)。
3. **不开第二套**(合入清单第 6 条):
   - 待办计数一律取差错台现成的 `reconExceptionList.viewCounts`(我的 / 待认领 / 待复核 / 超期);「待复核」与审批待办数的是同一批单，只取这一份。
   - 卡单(资金监控)只给链接，不在总览另算。
   - 偿付与账本结论调资金安全页的 `loadSafetyPage`,D22 / D23 调余额调节页的 `loadClosePage` / `reconBalanceSheetRead`,不另算。
   - 日历三态复用 `reconRunState`(熔断 / 不一致 / 核不了 / 待判 / 一致)与 `openCircuitKeys`。
4. **维度卡片**:按维度登记表 `reconRuleRegistry.ts` 列(D01–D06 · D08 · D21–D23 等);每张卡 = 当前结论(取最新一行,D-473)+ 最近一轮时刻(`SnapshotAt`)+ 链到出处页。**非「一致」不许绿**;没有能力声明的对象显示「未接入对账」。PRD 的降级判定(核不了占比 > 20% 或连续 2 轮核不了 → 黄)目前没实现 → 在展示纯层实现为**卡片的显示状态**(只影响颜色与提示，不写库、不建单、不改判定)。
5. **对账日历**(D-613 代定：按维度汇总、可展开到链 / 通道):纵轴一行一个维度，格子取该维度当天各链 / 通道里**最差**的状态(熔断 > 不一致 > 核不了 > 待判 > 一致),点开展开到逐链 / 逐通道;横轴默认最近 30 天。**当前结论取每格最新一行**(含 T9c 回补的 `BACKFILL` 行，与其它轮次一样按最新取);**没跑的日子格子留空**(不许画成一致)。D22 / D23 从调节表取;D07 复用法币日汇总(T11c)现成读法，不另写。新写一个「按窗口跨轮次取每格最新一行」的读层函数(现有 `latestRun` 一次只取一格);**读层按租户参数设计**,将来平台对账总览(T23)要复用。
6. **接走旧页三栏**:「充提按状态」三栏(充值按状态 · 提现单据态 · 提现出款态)原样搬进总览页底部，口径不变(`funds/route.ts:20-33` 三个 groupBy);数据改由总览接口下发，**旧 `funds` 接口删除**;旧页三条跳转提示删掉(菜单已覆盖)。
7. **仍指向旧路径的链接改指**:
   - `approvalActions.ts:570`(差错单关单复核)→ `/admin/reconciliation/exceptions?id=<exceptionId>`;
   - `manualDepositSpec.ts:203`(结算导入,T11a 起已过时)→ `/admin/reconciliation/fiat?tab=statement`(单测 `manualDepositSpec.test.ts:149` 跟改);
   - `DepositsClient.tsx:340` 文案「(对账管理)」→「法币渠道对账」;
   - 文档：`integrations.md:15` · `tenant-crypto-deployment-guide.md:207` · `flows-recon.md` · `modules.md` · `compliance.md:117`(以 grep 为准)。
8. **金额指标(第②段)**:
   - **未核平金额**(**PO 定 A**,D-614):按严重度分组，对未关闭差错单的差额取**绝对值合计**,另列「N 张金额未知」(同 T11c「未知不当 0」先例);不按带符号净额(正负会互相抵消)。背景：`diffUsdCents` 可空、正负号各维度不统一。
   - **自动匹配率**(**PO 定 A**,D-614):按笔数算，页面标明「按笔数」(系统自动匹配不记金额,`ReconMatch` 只记人工配对与导入;PRD「指标一律带金额」在这一项上接受例外，不补写入点)。
   - 今日新增 / 今日关闭 · 平均处理时长(已关闭单 `closedAt − createdAt`,按严重度)· 30 日趋势(每日新增 / 关闭张数与金额):新写差错统计读层，按租户时区分日(`reportTzOf`)。
   - 确认不追回累计：`confirmedUnrecoverableTotal`(`reconBalanceSheet.ts:317`)只按通道 × 代币单位算 → 总览按通道列，不自造美元合计;要美元合计另议。
9. **数据源块(第②段)**:逐数据源一行：最近成功时刻 · 7 日成功率 · 额度用量(`ReconRun.scanPlan`,只在 CHAIN 行)· key 状态(`custodyView` 的 `*KeySet` + `tenantTronScanApiKey` 来源)· 失败原因;成功率 < 90% 或 24 小时无成功 → 黄。判定复用 `currentSourceHealthVerdict`(`reconEvidence.ts:279`,已写好、没有页面读);新写「列出本租户全部数据源」读层;托管接口里的私有函数 `thirdPartyLastRunLine`(`custody/route.ts`)抽成共用导出，托管页行为不变要有断言。**key 原文绝不下发**,只下发「已配置 / 未配置 / 来源」。
10. **顺带修一条旧红**:`scripts/e2e-recon-monitor.ts` ③ 两条(配置了签名器 → 接口返回 `unconfigured`)在 T28 之前就稳定红 —— 摸底查实：脚本 :208 写入签名器密钥后立刻请求，服务端租户缓存 2 秒版本号未过期(`versionedCache.ts:28`)。按 `e2e-demo-mode.ts:35` 先例在 :208 之后等 2500 毫秒。只改测试脚本，不改缓存。

## 2. 范围 + 明确不做

### 做

- **第①段 · 骨架**(不依赖待 PO 两题):
  1. 读层:日历「按窗口跨轮次取每格最新一行」(租户参数)· 维度卡片取数 · 充提三栏 · 待办(调 `viewCounts`);全部租户作用域;页面与接口共用一份。
  2. 展示纯层：三态取最差 · 维度卡片显示状态(含降级黄)·「未接入对账」· 漏跑留空。
  3. 接口 `GET /api/admin/reconciliation/overview`(路径执行者可按现有约定微调，回报写明),权限 `recon.manage`。
  4. 页面：旧路径改放总览(待办 · 维度卡片 · 日历 · 充提三栏;金额指标与数据源两块第②段补);菜单改名;按 `.claude/rules/admin-design.md`(`AdminPageHeader` · `SnapshotAt` · `AuditTag` / `auditTriState` · 列宽档位 `COL` · `scroll.x = sumColumnWidths` · `AdminEmpty` · 拆页纪律「能力不许消失」)。`reconciliationPeriods.ts` 补对账任务周期常量(快照读数要用)。
  5. 删旧 `funds` 接口与旧页跳转提示;第 1 节第 7 条各处链接改指;第 10 条旧红修复。
  6. 相关断言与 E2E 跟改(摸底列出:`adminMenu.test.ts:86` · `adminReconciliationErrorBoundary` · `fundsHardening:583` · `chainVisibility:82` · `adminUsdFieldFormat:96` · `adminDesign:158` · `e2e-recon-safety-page` ⑥ · `e2e-recon-monitor` ⑤ · `e2e-stuck-anchor-proof`,以 grep 为准)。
- **第②段 · 金额与数据源**(PO 两题已答,D-614):第 1 节第 8、9 条。

### 明确不做

- T22 的日终确认 / 确认标记 / 单人确认(第 1 节第 2 条)· 任何判定 / 阈值 / 写入点改动(降级黄只是显示状态)· 补自动匹配金额记录 · 平台对账总览(T23)· 导出 · schema / 索引。

## 3. 交付物与取证

### 文档回写(对照 CLAUDE.md Doc Maintenance 表逐行)

| 表里那一行 | 本卡 | 说明 |
|---|---|---|
| `prisma/schema.prisma` | ❌ | 不改 |
| 业务流程 → flows | ✅ | `docs/flows-recon.md`:总览各块的数据来源 · 日历取最新 / 留空 / 最差态 · 旧 funds 接口删除 |
| 新文件落点 → `modules.md` | ✅ | `docs:sync` |
| 功能状态 → `product-architecture.md` | ✅ | 对账总览上线;旧「对账管理」页结束 |
| `docs/integrations.md` | ✅ | 第 15 行旧路径改指 |
| `change-map.md` | ❌ | |
| `src/lib/*` 资金 → flows + rules | ✅ | flows 同上;`.claude/rules/` 不动 |
| `handover-deployment.md` | ❌ | 不加定时任务 / env / 运维动作 |
| 后台页 → 实机 | ✅ | 总览页 |
| 玩家可见口径 → 知识库 | ❌ | 玩家看不到 |
| CHANGELOG | ✅ 每段一条 | |

### 取证

- 执行者在 `docs/campaigns/2026-09-02-对账优化/verify/t18/` 留原始日志(末行 `EXIT=<n>`,不入库;第②段文件名加 `-s2`)与 `证伪摘要.md` / `live-verify.md`(入库)。
- E2E 新写 `scripts/e2e-recon-overview.ts`(真发 HTTP):
  - ① 日历：同一格有多轮(含 `BACKFILL`)取最新一行;没跑的日子留空(不是一致);一个维度两条链一红一绿 → 汇总格是红、展开后逐链正确。
  - ② 维度卡片：非一致不绿;核不了连续 2 轮 → 黄;没有能力声明 →「未接入对账」;D22 / D23 结论与余额调节页读到的同一天一致。
  - ③ 待办计数 = 差错台 `viewCounts` 同租户同时刻的返回(直接断言相等)。
  - ④ 充提三栏与旧 `funds` 接口改前返回的口径一致(同一批夹具，改前改后对照);旧 `funds` 接口 404。
  - ⑤ 链接改指：审批复核链接落差错台 `?id=`;结算导入链接落法币页流水页签。
  - ⑥ 隔离与权限：未登录 401;无 `recon.manage` 403;别的租户的日历 / 卡片 / 计数一个都读不到。
  - ⑦ 全程只读：分录数、余额、`ReconRun` 行数前后不变。
  - 第②段追加:⑧ 未核平金额 = 绝对值合计、金额未知单独计数不当 0(正负各一张单时不相抵，直接断言)· ⑨ 自动匹配率按笔数、返回体带口径标记 · ⑩ 趋势 / 处理时长按租户时区分日 · ⑪ 数据源：成功率 < 90% 或 24 小时无成功 → 黄;key 只下发「已配置 / 未配置 / 来源」、返回体里不含 key 原文(直接断言)· ⑫ 托管页「最近一轮数据源」行为不变。

## 4. 完成判据

### 先证明测量工具是对的

- E2E 断言读库核对计数来源;造数只在自建租户;喂别的租户的 id 必须读不到 —— 要有一条直接断言。

### 行为

- 第 3 节 E2E 全绿;现有相关 E2E 改后各跑一次全绿(至少 `e2e-recon-safety-page` · `e2e-recon-monitor`(③ 旧红修好后应全绿)· `e2e-recon-close-page` · 差错台列表 · 审批相关,执行者列名)。

### 证伪(每段至少 3 份，末行 `EXIT=1`,用 `scripts/falsify.mjs`)

- 第①段:日历取最早一行而非最新 → ① 红 · 漏跑的日子画成一致 → ① 红 · 读层某一查询去掉租户条件 → ⑥ 红(先查共享库能否撞，不能就在 E2E 里造;需要一次性库按 L-189)· (建议)待办计数另写一份 → ③ 红。
- 第②段：金额未知当 0 → ⑧ 红 · 数据源黄灯阈值去掉 → ⑪ 红 · 返回体带出 key 原文 → ⑪ 红。

### 实机(后台页)

- 起 dev 前把平台链上节点与第三方 key 相关的环境变量**指向本机死端口或置空**(TRON 节点变量置空会回退到公开地址，要指向死端口;变量名列进回报、值不打印;L-212)。`PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p <端口>` 起服务(起前、关后都 `rm -rf .next`);总览各块有数据、日历展开可用、漏跑格留空、卡片链接落地;1350 / 1440 / 1920 px 下日历与各表的列宽 · 横滚(`scroll.x`)· 行高 JS 量测;零控制台报错;写进 `live-verify.md`;夹具删净并回查为 0。

### 收尾

- 每段:`npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(全量只在收尾跑一次,D-591);不借用现成租户。**接口 / 路由计数以你的派单提交为准;合入时若与别的线撞计数，由指挥官修，不用你追**。

## 5. 文件触碰面

**写**:新增总览读层 / 展示纯层文件 · `src/app/api/admin/reconciliation/overview/` · `src/app/admin/reconciliation/`(页面改为总览)· 删 `src/app/api/admin/reconciliation/funds/` · `src/lib/permissions.ts`(菜单名)· `src/lib/reconciliationPeriods.ts` · `src/lib/approvalActions.ts`(只改那一条链接)· `src/lib/manualDepositSpec.ts`(只改那一条链接)· `DepositsClient.tsx`(一处文案)· 第②段:`src/app/api/admin/custody/route.ts`(只把 `thirdPartyLastRunLine` 抽成共用导出) · `docs/handover/smoke-acceptance.md`(C6 / C8 仍写旧页「资金对账面板 / 卡单」,改成对账总览的叫法;D-619 记下、第②段并入)· 单测与守卫(按红补 / 跟改)· E2E(新写 + 第 2 节列的跟改 + `e2e-recon-monitor` ③ 等待)· `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs` · `docs/flows-recon.md` · `docs/modules.md` · `docs/product-architecture.md` · `docs/integrations.md` · `docs/tenant-crypto-deployment-guide.md` · `docs/compliance.md` · `docs/CHANGELOG.md` · `docs/campaigns/2026-09-02-对账优化/verify/t18/`

**不碰**:各维度判定与写入点 · `reconExceptionList.viewCounts` / `loadSafetyPage` / `loadClosePage` 的行为 · `versionedCache.ts` · 权限键 `recon.manage` 的显示名 · `prisma/schema.prisma` · `.claude/rules/` · `docs/prd/` · 本战役 `plan.md`

## 6. 规矩摘要

- **工作区由指挥官预建**(协议 §8.2):已在派单提交上，**不许切换 / 移动 / 重置任何分支**;第一步 `git merge-base --is-ancestor <派单提交> HEAD; echo EXIT=$?` 为 0 才开工，不为 0 停下报告。要做改前对照就用 `git archive <派单提交>` 导出，别另建工作树。
- **只在自己的工作区目录内读写**;临时文件放自己工作区里的 `.tmp-t18/`(不 add、不入库)。
- **取测试库地址 / 读 `.env` 一律用 `scripts/withTestEnv.mjs`**(L-202);`prisma validate` / `format` 也别用;连 `ls .env` 也别跑。**被权限拦下即停手，在回报里写明被拦的命令与理由，不换写法再试**。
- **单个测试文件也走本机重活闸**:`node scripts/heavy-gate.mjs 单测 -- npx tsx --test <文件>`(L-206);**typecheck 只走 `npm run typecheck`,不许直接 `npx tsc`**(L-200);开发中与证伪只跑受影响的单测文件或单条 E2E,全量只在收尾跑一次(D-591);证伪用 `scripts/falsify.mjs`、E2E 改前改后用 `scripts/e2eRun.mjs`(D-593)。
- **等进程结束 / 数进程不许用 `pgrep -f <自己命令行里也有的字样>`**(L-205);交付前确认自己起的后台进程全部已退出。
- **并行会话四条**:只 `git add` 自己动过的路径(禁 `-A` / `.`)· 不认识的路径不碰 · 验证与证伪在自己的工作区做 · 别人在途的文件一个都不许动(含 `git stash`)。
- `git commit` 前 `git diff --cached --stat`;不 amend;git 命令不接管道，看 `; echo EXIT=$?`(L-191)。
- **绝不跑 `prisma db push` · `prisma generate` · `npm run build`**(L-185)。
- **共享库**:夹具只在自己的租户里;不调真实链上 / 通道接口;实机 dev 进程的外网变量见第 4 节「实机」;实机 / E2E 进程里**先 import 再删平台第三方 key,并装非本地请求拦截、断言非本地请求 0 次**(L-209);不打印任何密钥 / 会话 cookie / 会话 token(L-208)。
- 授权后查询一律带租户作用域;金额一律 BigInt 最小单位，展示走 `money.ts`。
- 动了共用函数 → 回报列出全部调用方与各自行为是否变化(`thirdPartyLastRunLine` 抽出、`funds` 接口删除必然在列),行为变了的在回报第 ① 段点名。
- 卡上做法照字面做不通或照做等于没改 → 停下说明，或回报里写明「偏离卡第 X 条 + 理由」。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(合并树全量重跑 + E2E + 复证 1–2 份)+ §8.3 第 4′ 条自查核验 + 遗留后台进程检查(L-205);第一步先 `ls verify/t18/`,没有原始日志直接退回(L-187)。

## 8. 交付前自查(按协议 §8.2)

**写回报前先重读本节**:`sed -n '/^## 8\./,$p' <本卡路径>`。
第 ② 段按 ①–⑦ 题号原样作答，每条三行:**跑了什么**(命令原文)· **输出**(原样贴，可截断，不许改写)· **结论**。
只有结论、没有命令和输出的一条按「没做」算;「不适用」要写理由。
**回报里任何一个数字(条数 / EXIT / 证伪红几条)后面括号写它来自哪份日志**;找不到文件的数字不许写。

① 并发与重试：把本单的并发 / 重试场景**连跑两遍**,贴两次末行;写出保证「只生效一次」的那一行代码(文件:行号)。
② 取数与轮转：贴 `git diff <派单提交>..HEAD -U0 -- src | grep -niE 'take:|limit|cursor|budget|orderBy'`(不分大小写),
   逐条写：没轮到的行下一轮从哪接上;有没有一条测试让预算不够、并断言下一轮取到了不同的行(贴测试名)。
③ 测试是不是真测：列出本单测试里的**每个桩**:它读哪几个入参 · 承重的是哪个 · 喂**错误的承重入参**必须查不到的那条断言(贴测试名)。
   测试有没有替被测代码做它该做的事(改库、撤销、手工重放步骤)—— 有就列出并给理由。
④ 谁看得到：未登录 / 无权限 / 别的租户三种请求各一条断言(贴测试名)。
   涉及密钥的单:key 原文不许出现在提交、日志、留档、回报，**以及你自己调试时打印出来的任何输出**;要标识只用哈希前 8 位。
⑤ 一份口径：同一个数 / 判定有没有两处各算一次;有，写哪一份是唯一来源(文件:行号)。
⑥ 调用方全过：贴 `git diff <派单提交>..HEAD -U0 -- src | grep -E '^[-+].*export'`;对每个被改的导出函数贴 `grep -rn "<函数名>(" src scripts`,
   填表：调用方 · **行为变没变**(变了一句话说怎么变)· 跑了哪个测试 / E2E · 日志文件名。**行为变了的调用方在回报第 ① 段点名。**
⑦ 物证齐、只有该入库的入库：原样贴三条命令的输出 ——
   ls -1 <verify 目录>
   for f in <verify 目录>/*.log; do echo "$(tail -1 "$f")  $f"; done
   git diff --name-only <派单提交>..HEAD | grep -cE '\.log$'
   第二条每行开头都得是 `EXIT=`;第三条必须是 `0`(日志不入库，不许 `git add -f`);回报里提到的每份日志都要在第一条里找得到。
