# T17 收口单 · 核实与实机记录(摘要)

> 执行位置:worktree `claude/adoring-jones-be37c9`,起点 master `37933c2f`。原始输出存在执行会话 scratchpad 的 `.log` / `.json`,只提交本摘要与两份物证脚本(`scripts/`)。
> 数据库只连 `betting_test`(脚本里有 `assertTestDb`,runner 替换库名后再断言一次);`betting` 全程未连。

## 基线(改动前)

| 项 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `npx tsc --noEmit > f 2>&1; echo EXIT=$?` | `EXIT=0`,零输出 |
| 全量单测 | `npm test` | `# tests 5505 / pass 5505 / fail 0`,`EXIT=0` |
| schema 与测试库差异 | `prisma migrate diff --from-url <betting_test> --to-schema-datamodel prisma/schema.prisma --script` | `-- This is an empty migration.`(sha256 `e69c9f21…4341`) |

## §2 遗留项逐条核实

| # | 出处原文(一句) | 现状核实(命令 → 输出) | 去向 |
|---|---|---|---|
| ① #11 | 盘点 §2:「后台查不到某一个玩家的六合彩注单」 | `grep -nE 'placeholder' src/app/admin/lottery-bets/LotteryBetsClient.tsx` → 只有「注单号」「期号」「玩法」「状态」四个筛选;`api/admin/lottery/bets/route.ts` 里 `userId` 只出现在取用户名的反查(:46–48),不收玩家条件;`Profile360Drawer.tsx:126`「自研游戏与六合彩不进这张表」 | 仍成立 → roadmap |
| ① #13 | 盘点 §2:「『特码色波』页一次点『立即投注』会拆成两单」 | `LotteryPlay.tsx:70` 仍是 `plays: ['sebo', 'banbo']` 合并在一个 tab;`:250` 注释「可能同时下注」 | 仍成立 → roadmap |
| ② #12②③ | 盘点 §2:「② 敞口看板每次打开把整期注单全拉进内存 … ③ 报表按天数全量拉注单」 | `grep -nE 'findMany' src/lib/lotteryReports.ts` → `drawExposure` :44 按期全量 `findMany`;`playBreakdown` :161 / `playerRanking` :206 / `numberPreference` :185 / `bettingTempo` :251 按天数全量 `findMany` | 仍成立 → roadmap(规模项,先量再定) |
| ③ | D-160:「T01 修完后它仍成立(配了才生效,不配仍不设防),收口时核一次 roadmap 那行措辞」 | 第 1 条:`lotteryConfig.ts:136` 默认 `maxOptionCents: 0`;`lottery.ts:424` 只有 `> 0n` 才判;配置页列名「单选项接单上限($,0=不限)」;`grep maxOptionCents` 在建期 / 开盘 / 动作表 / 降级文案零提示。第 2 条:`grep -rnE "from '\.\./src/lib/lottery'" test` 只有 `cronDegradedShape.test.ts:23` 一处 `import type`;原句「27 条单测」已不准(纯层测试已按主题拆成多份) | 两行改措辞(不新增) |
| ④ | L-99:「全后台同类归 roadmap 审计 backlog 第 5 条『权限键正确性专项』,收口时把本条作为那一项的已知实例补进去」 | roadmap 审计 backlog 第 5 条原文无 L-99;`test/lotteryAdminSplit.test.ts:78/:82` 只钉开奖管理与期次管理两页 | 补进第 5 条 |
| ⑤ | D-180:「『单权限运营被弹回首页后首页报错』按 A 进 roadmap … 两种修法:给首页放宽 / 改弹回落点」 | `adminSession.ts:151` 没权限 → `redirect(homePathOf(mine))`;`adminSides.ts:102` 租户侧首页 = `/admin`;`app/admin/page.tsx:19` `adminScope('dashboard.view')` → `adminScope.ts:37` 无权限 `throw new Error('FORBIDDEN')`。实机复现见 §4「只有录号权」一行 | 仍成立 → roadmap |
| ⑥ | D-186:「`message` 静态方法的 antd 告警(全后台 51 个文件同形)→ 交 T17 写进 roadmap」 | 见下方「⑥ 数法」 | 仍成立 → roadmap(不写死数) |
| ⑦ | D-194:「`betting_test` 里 81 期别的 E2E 夹具留下的 `staleClosed` 常年亮着」 | 见下方「⑦ 数法」 | 仍在且涨了 → roadmap |
| ⑧ | D-219:「T11 只报不修的三处(首页今日活跃笔数 · 平台首页局数 · 对冲检测)进 T17 收口写 roadmap」 | `tenantDashboard.ts:132` 当日 `lotteryBet.groupBy` 无状态条件;`app/admin/page.tsx:32` 与 `app/platform/page.tsx:22` `lotteryBet.count({ where: tenantFilter })` 无状态条件;`risk.ts:825` `evaluateLotteryHedge` 的 `findMany` 无状态条件。T11 分诊原文:`verify/t11/README.md:55–57` | 仍成立 → roadmap |
| ⑨ | D-221:「风控告警页整页把详情原样显示成英文字段名与『分』(既有问题)由 T17 收口写进 roadmap」 | `src/app/admin/risk/RiskClient.tsx:77` `renderDetail` 直接拼 `${k}: ${val}`,不翻译键、不走金额外壳 | 仍成立 → roadmap |
| ⑩ | D-231:「T09 的 2px 行高差接受 … 进 T17 收口清单」 | `verify/t09/README.md:124`「行高仍有 49 / 51 两档」;§4 本轮实测见下 | PO 已接受 → roadmap(低优先) |
| ⑪ | D-201:「补全这张表 11 列的档位宽度另记一条,归 T17 收口时提 PO 进 roadmap」 | `LotteryDrawsClient.tsx:132–136`:`DRAW_COL` 11 个键全部取自档位常量(`COL.tag` / `COL.datetime` / `COL_NAME` / `COL.num` / `COL.money` / `COL.ops(4)`),`DRAW_SCROLL_X = Object.values(DRAW_COL).reduce(...)`,`:252` `scroll={{ x: DRAW_SCROLL_X }}`;§4 实测列宽与 `scroll.x` 见下 | **已由 T09 完成,不进 roadmap** |

### ⑥ 数法(2026-09-14 当场重数)

antd 这条告警只由「从 `antd` 静态 import `message`」触发;从 `App.useApp()` 取的不打。import 常跨行,所以用 perl 整文件匹配:

```bash
perl -0777 -ne 'print "$ARGV\n" if /import\s*\{[^}]*\bmessage\b[^}]*\}\s*from\s*["\x27]antd["\x27]/s' $(git ls-files 'src/*.tsx' 'src/*.ts')
```

输出 **7 个文件**:`admin/approvals/ApprovalsClient.tsx` · `admin/config/MailForm.tsx` · `admin/llm/LlmClient.tsx` · `admin/lottery-bets/LotteryBetsClient.tsx` · `admin/lottery-config/LotteryConfigTabs.tsx` · `admin/support/SupportForm.tsx` · `admin/users/AgentResetModal.tsx`。
对照口径:`grep -rl "message\." src/app/admin | wc -l` → 54;调 `message.xxx(` 的 `.tsx`(admin + platform + components/admin)67 个,其中 60 个是从 `App.useApp()` 取的。D-186 的「51」是前一种「用到 `message.`」口径,不是「会打告警」的口径。
六合彩的两个都是**存量**:`LotteryBetsClient.tsx` 建文件时(`c9850dad`,07-28)就是静态 import;`LotteryConfigTabs.tsx` 是 T14 从 `lottery/LotteryClient.tsx` 原样搬来的(`git show 93417a90^:src/app/admin/lottery/LotteryClient.tsx` 同样是静态 import)。

### ⑦ 数法(2026-09-14 当场重数,只读查询 `betting_test`)

| 查询 | 结果 |
|---|---|
| `LotteryDraw` 总数 / 其中租户行已不存在的 | **132 / 132**(96 个租户 id,全部已删) |
| `LotteryBet` 总数 / 其中租户行已不存在的 | 310 / **307** |
| 状态分布 | `CLOSED` 89 · `SETTLED` 18 · `VOIDED` 15 · `REVERSED` 10 |
| 按期号形态 | 13 位时间戳 `CLOSED` 89(08-12 → 09-13)· 时间戳 + `-void` / `-rev` 18(09-13)· `T-001` / `T-002` / `T-003` / `T-F1` 24(07-24、07-29)· `RV-001` 1(09-12) |

出处:时间戳期号 = `scripts/e2e-support-filters.ts:83` `const T = Date.now()`,`:154/:164/:165` 建 `${T}` / `${T}-void` / `${T}-rev`;收尾 `:575–584` 删了 `RoundNo` / `ProviderTransaction` / `ProviderBetOrder` / 租户,**没删 `LotteryDraw` / `LotteryBet`**(schema 里这两张表不建外键,不随租户级联)。`T-*` = `scripts/e2e-lottery.ts` 7 月版本(`:338` `openDraw('T-F1', …)`;现在已由 `trackTenant` + `runE2E` 清理)。`RV-001`:`git log --all -S"RV-001"` 零命中,已提交的脚本里找不到出处。
后果:`lottery.ts:1395` 数「封盘超时没录号」(`staleClosed`)不带租户条件,孤儿 `CLOSED` 全被数进去。

## §3 两句注释 · 零结构差异

| 项 | 结果 |
|---|---|
| `git diff -U0 -- prisma/schema.prisma` | 只动 `LotteryBet` 的 `@@index([tenantId, userId, createdAt])` 行尾注释:「风控行为口径(按 createdAt 全量)」→「风控下注频次规则(按 createdAt 全量,含撤单 / 作废);提现风控穿透检查按有效注,见 lotteryValidBet.ts」。依据 `risk.ts:474`(频次规则,无状态条件)与 `:583`(穿透检查,`...validLotteryBetWhere()`) |
| `prisma migrate diff`(betting_test → schema)改后 | stdout 与改前**逐字节相同**(`cmp` 通过,sha256 同为 `e69c9f21…4341`,内容 `-- This is an empty migration.`)。第一次改后运行多出的是 Prisma 打在 stderr 的「Update available」横幅,分离 stderr 重跑后一致。**未跑 `db push` / `generate`** |
| `git diff -U0 -- src/lib/lotteryValidBet.ts` | 只动头注释两行:去掉「四个接线点」,改成「每个接线点各自一条守卫,清单以 `test/lotteryValidBet.test.ts` 为准(这里不写数目)」。当场数过:谓词在 `src/` 有 8 个调用点、分布在 7 个文件(不写进注释) |
| `docs/flows.md:314` | 「文件:」清单补 `src/app/admin/lottery-draws/*` · `lottery-config/*` · `lottery-bets/*`(开工时核过未被别的单补) |

## §4 实机:`next dev` 控制台走查(2026-09-14)

**环境**:本 worktree 起 `next dev -p 3127`(Next 14.2.35;`lsof` 核过端口进程 cwd = 本 worktree),`DATABASE_URL` → `betting_test`,`PLATFORM_ADMIN_HOST` 置空,`DEFAULT_TENANT_SLUG` = 夹具租户。
**夹具**:`scripts/fixture.ts build`(T09 那份 132 期夹具 + 玩法规则一篇 + 历史开奖 3 行 + 一个只有 `lottery.enter` 的账号 + 玩家会话),会话程序化签发。
**取证**:本机 Chrome 153 headless + CDP(`scripts/cdp-walk.mjs`),收 `Runtime.consoleAPICalled`(error / warning)· `Runtime.exceptionThrown` · `Log.entryAdded`(error / warning);DOM 实测 `getBoundingClientRect` / `scrollWidth`。通道是通的:「只有录号权」那一步的异常被收到了。
**只看不点**:没有点任何会发请求的动作按钮 —— 所以「调用时才打」的告警(如 ⑥ 的静态 `message`)本轮没有触发条件,那一条按代码数,不按控制台数。

### 后台四页(每页 1350 / 1920 两档)

| 页面 | 控制台 error / warning | 各列宽度(px) | `scroll.x` / 横滚 | 行高 | 判 |
|---|---|---|---|---|---|
| 期次管理 `/admin/lottery-draws` | 0 / 0 · 0 / 0 | 期号 120 · 状态 120 · 开盘时间 170 · 开奖日期 120 · 截止时间 170 · 开奖 180 · 注数 90 · 投注额 130 · 派彩 130 · 盈亏 130 · 操作 300(两档一样) | 1660(= 11 列档位之和);1350 容器 1037 横滚 · 1920 容器 1607 横滚 | **51 / 49 两档**(⑩) | ⑪ 核实:T09 已补齐 |
| 开奖管理 · 开奖录入 / 审核 `/admin/lottery` | 0 / 0 · 0 / 0 | colgroup 120 · 120 · 180 · 90 · 120 · 300;1350 按比例拉伸为 134 · 134 · 201 · 100 · 134 · 335,1920 为 207 · 207 · 311 · 156 · 207 · 518 | 930;两档都拉满容器、无横滚 | **49 / 51 两档**(结算中那一行操作格只有「—」,与 ⑩ 同形) | — |
| 开奖管理 · 历史开奖 | 0 / 0 · 0 / 0 | 期号 120 · 开奖日期 120 · 开奖号码 190 · 生肖年 90 · 玩家端 170 · 最后修改人 180 · 修改时间 170 · 操作 160(1920 拉伸) | 1200;1350 横滚 · 1920 拉满 | 51 一致 | — |
| 注单 `/admin/lottery-bets` | 0 / 0 · 0 / 0 | 注单号 160 · 期号 120 · 用户 180 · 投注 240 · 注额 130 · 派彩 130 · 状态 190(1920 拉伸) | 1150;1350 横滚 · 1920 拉满 | 49 一致 | — |
| 注单 · 盘中敞口看板(折叠面板,展开) | 0 / 0 · 0 / 0 | **只有「玩法」写了 110**,其余四列自适应:1350 为 154 · 211 · 276 · 268,1920 为 251 · 343 · 449 · 437 | **未设**(`table-layout: auto`);两档无横滚 | 37 一致(小尺寸表) | 列宽不合规,**存量**(`c9850dad`,07-28);见回报 ③ |
| 六合彩配置 · 彩种与限额 `/admin/lottery-config` | 0 / 0 · 0 / 0 | **五列都没写宽度**:1350 为 140 · 91 · 218 · 275 · 355,1920 为 214 · 138 · 333 · 421 · 543 | **未设**;无横滚 | 49 一致 | 列宽不合规,**存量**(07-28) |
| 六合彩配置 · 默认赔率模板 | 0 / 0 · 0 / 0 | 选项弹性(1350 764 / 1920 1334)· 赔率 120 · 赔率毫值 180 | 表体固定高度滚动;无横滚 | 49 一致 | 存量(07-28) |
| 六合彩配置 · 玩法规则 | 0 / 0 · 0 / 0 | 本页签没有 antd 表格(预览里 1 张 markdown 表) | 页面无横向溢出 | — | — |

四页两档 `document` 均无横向溢出。

**只有录号权的账号手输期次管理地址**(roadmap「首页报错」那条,1350):导航序列 `/admin/lottery-draws` → `/admin`;页面主体「Something went wrong. FORBIDDEN」;控制台 4 条 `Error: FORBIDDEN`(`adminScope` ← `TenantDashboardPage`)+ 1 条 `The above error occurred in the <RedirectErrorBoundary> component`;侧栏只剩「六合彩」一组。判:**存量**(拆页前就有,D-180)。
⚠️ 走查主脚本把这 5 条记在了下一步「玩家·六合彩页@375-夜」名下(异常晚于 15 秒等待才到、步骤标签已切换);单独重跑这一步、等 60 秒确证归属(`forbidden-probe`,异常在导航后 +2s 到达)。玩家页本身 0 条。

### 玩家六合彩页 `/lottery/hk6`

| 档 | `<html data-mode>` | h1 | 页面横向溢出 | 「玩法规则」弹层 | 「历史开奖」弹窗 | 控制台 |
|---|---|---|---|---|---|---|
| 375 · 夜 | 不设 | 香港六合彩 | 无(scrollWidth 375) | 打开;内含 1 张表,宽 333;底部抽屉贴底 | 移动端右箭头打开;列出 L-0001 / L-0131 …(带生肖) | 0 |
| 375 · 昼 | `light` | 同 | 无 | 同 | 同 | 0 |
| 1440 · 夜 | 不设 | 同 | 无(1425 = 视口减滚动条) | 打开;表宽 630 | 「查看更多」打开;同上 | 0 |
| 1440 · 昼 | `light` | 同 | 无 | 同 | 同 | 0 |

### 收尾

| 动作 | 结果 |
|---|---|
| 夹具清理(`fixture.ts purge`) | 租户 / 操作员 / 角色 / 玩家 / 期次 / 注单 / 历史开奖 / 玩法规则 / 彩种配置 / 账户 / 两类会话 **12 项全为 0** |
| 实例与浏览器 | :3127 已停、Chrome 已停;主树 :3000 仍在 LISTEN,未触碰 |
| `betting` 库 | 全程未连接 |
