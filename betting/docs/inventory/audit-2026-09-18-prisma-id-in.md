# 盘点 · 租户作用域守卫的「一组 id 算按行收敛」口径(D-263)· 2026-09-18

> 只读盘点,不改 `src/` 与 `test/`。定稿即冻结(守卫豁免 `audit-` 前缀)。
> 缘起:裸 SQL 扫描器已把「一组值」移出按行收敛(`eac3923e`,战役「六合彩结算吞吐」D-290 ③);
> Prisma 那条路的守卫 `test/tenantScopeGuard.test.ts` 仍按 D-263(战役「三方游戏修复」)把 `键: { in: [...] }` 当成按行收敛放行。
> PO 2026-09-18 定:先盘点,拿到分档数字再决定收不收窄 —— 收窄与 D-263 冲突,由 PO 裁。

## 0. 取证边界

| 项 | 值 |
|---|---|
| 源码 | worktree `claude/youthful-shirley-0b1da2` @ `e292d573`(工作树干净),行号均按此提交 |
| 扫描面 | `test/scanFiles.ts` 的 `repoFiles(/^src\/.*\.tsx?$/)` = 已跟踪 ∪ 未跟踪未忽略,**992 个文件** |
| 判定函数 | **从守卫原文机械切出**(见 §1),不是照着重写 |
| 守卫基线 | 同一提交上 `tenantScopeGuard.test.ts` 3/3 绿,退出码 0 |
| 未做 | 没有起实例、没有连库;「可达性」全部靠读代码与调用链取证 |

## 1. 结论

**会被 D-263 这条口径放行的查询一共 19 处,逐条查过,今天没有一处能跨租户。** 其中 10 处的那组 id 来自同一函数里一条已按本租户圈定的查询;3 处是登记在册的全平台清理任务,删的是自己刚读出来的行;另外 6 处的 id 来自别的函数或外部数据,逐个调用点核过,来源都在本租户或平台侧,不可达。

「约 70 处」这个粗数与 19 差得很远,原因是它**只数了文本**:70 处里有 43 处本来就带租户条件,5 处打在没有租户列的表上,3 处根本不是被守卫扫的查询(见 §2.3)。

所以**真实风险是「以后」,不是「现在」**:这条口径今天没放过一个漏洞,但它对下一处「拿调用方给的一组 id 去查、忘了带租户」是瞎的 —— 那正是 D-290 ③ 在裸 SQL 那条路上证伪出来的形态。

## 2. 数法与工具自检

### 2.1 怎么数的

1. `test/tenantScopeGuard.test.ts` 从第 1 行切到 `test('隔离红线` 之前,只做 5 处机械替换(两条 import 改成绝对路径、`ROOT` 改成绝对路径、删掉 `node:test` / `assert` 两条 import),再追加一行 `export`。**函数体一个字节没改**,替换锚点任一对不上就中止。
2. 用守卫自己的调用点正则、`argsAt` / `stripComments` / `valueOf` / `allValuesOf` / `isScoped` / `isRowScoped` 把 `src/` 下每处集合查询(`findMany` / `findFirst` / `count` / `aggregate` / `groupBy` / `updateMany` / `deleteMany`)走一遍。与守卫只有一处不同:**模型集合放开到全部模型**,因为 A 档要数没有租户列的表。
3. 全集 = where 里有任一放行键(`id` / `userId` / `journalEntryId` / `notificationId` / `readerId` / `operatorId` / `referredById` / `roleId`)的值以 `{ in:` 开头的查询。
4. 「守卫**只因** `in` 放行」= 带租户列的模型 · `isScoped` 为假 · `isRowScoped` 为真 · 把 `in` 那一支去掉之后 `isRowScoped` 为假(也就是没有另一个等值放行键兜着)。

### 2.2 自检(四条,全过)

| # | 自检 | 结果 |
|---|---|---|
| ① | 抽出来的 `scan()` 与守卫结论一致:未登记违规 = 0、登记表里没有死条目(守卫此刻是绿的,两者必须同时成立) | files 992 · models 75 · 调用点 818 · 违规 81 · **未登记 0 · 死登记 0** |
| ② | 我的循环在租户模型上数到的调用点 = 守卫的 `calls` | 818 = 818 |
| ③ | **证伪**:把守卫第 148 行(`{ in: … }` 那一支)删掉重跑,新增的违规必须**恰好**等于下面那 19 处 | 新增 19 条,与 19 处逐条相同 |
| ④ | 前置断言:全集或「只因 in 放行」任一为 0 就抛错 | 没抛(96 / 19) |

③ 是这份清单能信的依据:它证明「19」不是我的解析数出来的,而是**删掉 D-263 这一支守卫就会多红的那 19 条**。

### 2.3 70 与 19 的差从哪来

粗数 `grep -rnE "id: \{ in:" src --include='*.ts' --include='*.tsx' | wc -l` = 70,逐行落点:

| 落点 | 条数 | 说明 |
|---|---|---|
| 带租户列的表 · where 已带租户条件(B) | 43 | 守卫在判 `in` 之前就放行了,与 D-263 无关 |
| 带租户列的表 · 只因 `in` 放行(本单对象) | 19 | |
| 没有租户列的表(A) | 5 | 全是 `tenant.findMany({ where: { id: { in } } })` |
| 不在守卫扫的任何查询里 | 3 | ① `src/lib/promoDryRun.ts:173`:客户端叫 `simulationPrisma`,守卫的调用点正则只认 `prisma`/`tx`/`db`/`base`(该处带着 `tenantId`,安全)· ② `src/lib/supportDataApi.ts:561`:where 拼在变量里 · ③ `src/lib/tenantReports.ts:181`:注释 |

反过来,grep 漏掉的:它只认 `id`,而放行键有 8 个 —— 按守卫口径数,全集是 **96 处查询 / 105 个 `键: { in:` 出现点**(`id` 70 · `userId` 31 · `referredById` 2 · `notificationId` 1 · `journalEntryId` 1;`risk.ts:773` 一处查询里有两个)。多出来的 26 处查询全是 `userId` 这类键,**全部落在 B 或 A**,没有一处进「只因 in 放行」。

**where 写在变量里的查询不会因为 `in` 被放行**:`isRowScoped` 只看 where 的字面文本,不追变量定义,所以那类查询要么被 `isScoped` 追到租户条件,要么成为违规、必须登记。守卫此刻是绿的,所以这一类不在 19 之内。

## 3. 五档计数

| 档 | 含义 | 条数 |
|---|---|---|
| **A** | 模型没有 `tenantId` 列(不在守卫范围) | 6 |
| **B** | where 已另带租户条件(`isScoped` 判真) | 71 |
| **C** | 没带租户条件,那组 id 来自**同一函数里**一条已按本租户圈定的查询 | 10 |
| **C-g** | 同上,但同一函数里那条上游是**登记在册的全平台任务**(删的是自己刚读出来的行) | 3 |
| **D** | 没带租户条件,那组 id 来自别的函数 / 外部数据 / 上一轮留下的状态 | 6 |
| **E** | 判不了 | 0 |
| (另) | 另有一个等值放行键兜着,放行与 `in` 无关 | 0 |
| (另) | 带 `in` 但守卫没放行(违规或已登记) | 0 |

合计 96。**C + C-g + D = 19 = D-263 实际放行的全部**。C-g 是我单开的一档:按任务单的字面定义,它既不是「按本租户圈定」(上游本就跨租户),也不是「跨函数传入」,硬塞哪一档都不对。

## 4. 逐条清单

### 4.1 C 档 · 同函数上游已按本租户圈定(10)

| # | 位置 | 模型.操作 | 这组 id 从哪来 | 资金路径 |
|---|---|---|---|---|
| C1 | `src/app/api/admin/bonus-grants/route.ts:107`(`GET`) | `user.findMany` | `grants` ← 第 98 行 `bonusGrant.findMany({ where })`,第 96 行 `where = { ...tenantFilter, … }`;第 33 行 `adminScope('marketing.manage', { tenantOnly: true })`,所以 `tenantFilter` 恒带 `tenantId` | 否(查用户名) |
| C2 | `src/lib/acquisition.ts:94`(`capVisitorTouches`) | `acquisitionTouch.deleteMany` | `overflow` ← 第 87 行 `findMany({ where: { tenantId, visitorId } })` | 否 |
| C3 | `src/lib/agentReset.ts:276`(`pendingAgentCodes`) | `user.findMany` | `rows` ← 第 267 行 `passwordResetToken.findMany({ where: { tenantId, via: 'agent', issuedByOperatorId, … } })` | 否 |
| C4 | `src/lib/analyticsQuery.ts:361`(`listEvents`) | `user.findMany` | `rows` ← 第 351 行 `analyticsEvent.findMany({ where })`,`where` 第 338 行起首项 `tenantId: args.tenantId` | 否 |
| C5 | `src/lib/bonus.ts:285`(`recordWagering`) | `bonusGrant.findMany` | `locked` ← 第 279 行裸 SQL `SELECT id FROM "BonusGrant" WHERE "tenantId" = … AND "userId" = … FOR UPDATE` | **是**(打码推进、奖金转真金) |
| C6 | `src/lib/bonus.ts:480`(`voidGrantsForReversedDeposit`) | `bonusGrant.findMany` | `locked` ← 第 474 行裸 SQL,`tenantId` + `userId` + `sourceRef = orderId`,`FOR UPDATE` | **是**(充值冲正时作废奖金) |
| C7 | `src/lib/bonus.ts:562`(`getBonusSummary`) | `campaign.findMany` | `grants` ← 第 555 行 `bonusGrant.findMany({ where: { tenantId, userId } })` | 否(查活动名) |
| C8 | `src/lib/gameVendors.ts:169`(`dropOrphanSubCatMembers`) | `gameSubCategoryMember.deleteMany` | `rows` ← 第 163 行 `findMany({ where: { tenantId, gameCode: { in: codes } } })`(`tenantId` 可为 null = 平台侧,精确匹配) | 否 |
| C9 | `src/lib/tenantDashboard.ts:331`(`buildTop`) | `user.findMany` | `ids` ← 第 322 行 `netLossByUser(tenantId, …)` 的结果(同函数内按本租户调用;同一个 `Promise.all` 里另外三条查询都带 `tenantId`) | 否 |
| C10 | `src/lib/unanchoredCredit.ts:75`(`unanchoredDayTotalCents`) | `journalEntry.findMany` | `rows` ← 第 65 行 `tx.providerTransaction.findMany({ where: { provider, tenantId, userId, type, createdAt } })` | **是**(无锚入账日累计阈值闸) |

守卫在报错信息里给的「符号」有 5 处不是函数名(`ruleIds` / `ids` / `grants` / `campIds` / `orphans`):它取的是往上最近一行 `const X = … =>`,会落在局部变量名上。上表写的是真实函数名。

### 4.2 C-g 档 · 同函数上游是登记在册的全平台任务(3)

| # | 位置 | 模型.操作 | 这组 id 从哪来 |
|---|---|---|---|
| G1 | `src/lib/analyticsArchive.ts:202`(`archiveAnalytics`) | `analyticsEvent.deleteMany` | `rows` ← 第 144 行 `analyticsEvent.findMany({ where: { type, occurredAt } })`,登记为 `archiveAnalytics / analyticsEvent`。删的是本批读出、已聚合的行 |
| G2 | `src/lib/llm/archive.ts:103`(`archiveLlmUsage`) | `llmUsage.deleteMany` | `rows` ← 第 49 行 `llmUsage.findMany({ where: { createdAt: { lt: cutoff } } })`,登记为 `tzBy / llmUsage`(符号落在局部变量上,见 §6 ①) |
| G3 | `src/lib/llm/trace.ts:76`(`archiveLlmTraces`) | `llmTrace.deleteMany` | `rows` ← 第 70 行 `llmTrace.findMany({ where: { createdAt: { lt: cutoff } } })`,登记为 `archiveLlmTraces / llmTrace` |

三处都是「先读一批超期行 → 按 id 删这一批」,注释写明了为什么按 id 删而不按窗口条件删(免得删掉本轮没读到的行)。它们本来就跨租户,补租户条件无从谈起,只能登记。

### 4.3 D 档 · id 来自别的函数、外部数据或上一轮的状态(6)

| # | 位置 | 模型.操作 | 这组 id 从哪来 | 今天能跨租户吗 | 资金路径 |
|---|---|---|---|---|---|
| D1 | `src/lib/cryptogameOrders.ts:301`(`ingestOrders`) | `user.findMany` | `playerIds` ← 第 288 行 `pullTheirOrders()`,是**游戏方返回的注单**;唯一调用方是本文件第 401 行的定时拉取 | **不能,而且本来就要跨**:这一查是拿我方玩家行**反查每笔注单属于哪个租户**(`select` 里取的就是 `tenantId`),不信对方传的租户。查出来的只是 id → tenantId 映射,不外泄 | 否(注单落库) |
| D2 | `src/lib/elitehubzOrders.ts:260`(`ingestEhOrders`) | `user.findMany` | `playerCodes` ← 第 244 行 `ehFetchBetData()`,EliteHubz 返回的注单;调用方第 388 行 | 同 D1(注释原文写明「租户从玩家行反查」) | 否 |
| D3 | `src/lib/cryptogameRecon.ts:338`(`sweepOrphanBets`) | `providerTransaction.findMany` | `retryIds` ← 第 334 行 `readOrphanProgress()`,是**这个定时任务上一轮自己写下**的重试名单(第 563 行 `writeOrphanProgress`),另加 `provider` + `type: 'BET'` 条件 | **不能**:名单只有本任务自己写;后续退款全部用查出来那一行自己的 `tenantId` / `userId`(第 444、473–486 行) | **是**(孤儿扣款自动退款) |
| D4 | `src/lib/pendingRounds.ts:213`(`labelsFor`,私有) | `user.findMany` | 唯一调用点第 164 行 `pendingRoundsView`,`userIds` 取自第 148 行 `txnsOf(tenantId, from)`(第 118 行 `where: { tenantId, … }`);接口 `src/app/api/admin/provider-settlement/pending/route.ts` 只放平台(`isPlatform`),租户清单从会话推 | **不能**:平台本就看全部租户,只取用户名做标签 | 否(标签) |
| D5 | `src/lib/risk.ts:784`(`usernamesOf`,私有) | `user.findMany` | 三个调用点:第 799 行(`linkedAccounts(tenant.id, …)`,其内每条查询带 `tenantId` 或 `user: { tenantId }`)· 第 847 行(对冲候选对,取自 `lotteryBet.findMany({ where: { tenantId, … } })`)· 第 908 行(`session.findMany({ where: { user: { tenantId: tenant.id } } })`) | **不能**:三处的 id 都出自本租户;查出的用户名写进本租户的风控告警 | 否(风控告警文案) |
| D6 | `src/lib/providerGames.ts:219`(`listProviderRounds`) | `journalEntry.findMany` | `journalIds` ← 第 205 行 `providerTransaction.findMany({ where })`,`where` 是**函数参数**(注释说由调用方传 `tenantFilter`) | **不能,因为没有调用方**:`src/` 里零调用,只有 `test/providerRounds.test.ts` 读它的源码文本。若将来有人调用,租户作用域完全取决于调用方 | 否 |

**D 档没有一处是今天就能跨租户的,所以这一单没有需要单独上报的漏洞。**

### 4.4 A 档 · 模型没有租户列(6)

| 位置 | 模型.操作 |
|---|---|
| `src/integrations/chainWatcher.ts:351` | `tenant.findMany`(`id: { in: ids }`) |
| `src/lib/analyticsArchive.ts:153` | `tenant.findMany` |
| `src/lib/notifications.ts:236` | `notificationRead.findMany`(`readerId` 等值 + `notificationId: { in }`) |
| `src/lib/oneTimeOps.ts:253` | `tenant.findMany` |
| `src/lib/pendingRounds.ts:212` | `tenant.findMany` |
| `src/lib/providerSettlementCore.ts:83` | `tenant.findMany` |

### 4.5 B 档(71)

清单太长不逐行抄,复现方法见 §7。抽查两处形态特殊的:
- `src/lib/rebateLabels.ts:34`:`{ id: { in }, OR: [{ tenantId: null }, { tenantId }] }` —— `OR` 与 `id` 是并列的 AND 关系,只放出「平台共享 + 本租户」两类,正确;
- `src/lib/vipRewardHistory.ts:49`:`{ ...scope, id: { in } }`,`scope` 的类型就是 `{ tenantId; userId }`,正确。

另有若干处用的是 `...tenantFilter`,平台操作员看到的 `tenantFilter` 是 `{}`,跨租户可见 —— 这是平台监管视图的设计,不是漏洞。

## 5. 收窄守卫会怎样(模拟,未改守卫)

在抽出来的副本里删掉 `{ in: … }` 那一支重跑:

- **会红 18 条**:C 档 10 + C-g 3 + D 档里除 D3 外的 5;
- **1 条被已有登记静默盖住**:D3 `cryptogameRecon.ts:338`。登记表里有一条 `retryIds / providerTransaction`,理由写的是「`freshBets` 查询」(第 346 行);而登记按「文件 + 符号 + 模型」匹配、符号又落在局部变量 `retryIds` 上,于是第 338 行这条也被它盖住了 —— **收窄之后它不会红,也就不会有人来看它**。

逐条的处理成本(估):

| 档 | 条数 | 收窄后怎么处理 |
|---|---|---|
| C | 10 | 每条补一个手边现成的租户条件(`tenantId` / `args.tenantId` / `ctx.tenantId`,C1 补 `...tenantFilter`)。三条在资金路径上(C5 C6 C10),改动都是 where 里加一个键 |
| C-g | 3 | 进 `crossTenantSweeps.ts` 登记(G2 已有 `tzBy` 那条是按局部变量名挂的,要重写成真实函数名,见 §6 ①) |
| D1 D2 | 2 | 登记(本来就要跨租户反查) |
| D3 | 1 | 已被盖住;建议把那条登记的理由改成同时写明 `retryBets`,或拆成两条 |
| D4 D5 | 2 | 补 `tenantId: { in: tenantIds }` / 给 `usernamesOf` 加一个 `tenantId` 参数(三个调用点手上都有) |
| D6 | 1 | 删掉零调用方的 `listProviderRounds`,或在第 219 行也铺上调用方的 `where` |

## 6. 顺带看见的(不在本单范围,只报不修)

1. **登记表的键会落在局部变量名上。** 守卫取「往上最近一行 `function X` 或 `const X = … =>`」当符号,于是登记里出现了 `retryIds`、`betTxnIds`、`tzBy` 这类局部变量名。后果有两个:一条写给某一句查询的登记,会盖住同一段里同一个模型的其它查询(§5 的 D3 就是这样被盖住的);局部变量改名时,登记可能静默失效,也可能挪去盖住别的查询。
2. **调用点正则只认 `prisma` / `tx` / `db` / `base`。** 扫全仓只找到一个漏网的客户端名:`simulationPrisma`(`src/lib/promoDryRun.ts` 第 152、159、172 行,3 处今天都带 `tenantId`)。
3. `src/lib/cryptogameOrders.ts` 在登记表里那条 `betTxnIds / providerTransaction`,理由原文写着「未逐条核实」。

## 7. 复现

本单的脚本放在会话临时目录,**没有进仓库**(守卫与 `test/` 本单不许动)。重做只需三步:

1. 把 `test/tenantScopeGuard.test.ts` 切到 `test('隔离红线` 之前,改掉两条 import 路径与 `ROOT`,删掉 `node:test` / `assert` 两条 import,末尾 `export { scan, isRowScoped, isScoped, valueOf, allValuesOf, argsAt, stripComments, tenantScopedModels, ROW_SCOPE_KEYS, RANGE_OR_NEGATE, OPS, read, isRegisteredSweep, CROSS_TENANT_SWEEPS }`;
2. 照 `scan()` 的循环走一遍,不过滤模型,对每条查询记下 `isScoped`、`isRowScoped`、去掉 `in` 支后的 `isRowScoped`,再按 §2.1 第 4 条分档;
3. 自检照 §2.2 做:先对齐守卫结论,再删第 148 行证伪。

## 8. 需要 PO 定

**这次改动要不要收窄 D-263 的「`键: { in }` 算按行收敛」?**(与 D-263 冲突,只能 PO 裁)

| 选项 | 做什么 | 代价 | 挡住什么 |
|---|---|---|---|
| **甲 · 收窄守卫 + 补齐 18 条(推荐)** | 守卫第 148 行删掉;C 档 10 条与 D4 D5 补租户条件,C-g 3 条与 D1 D2 登记,D3 那条登记改写,D6 删掉或铺上 `where` | 约 12 处 where 各加一个键,约 5 条登记,一处死代码;动到 3 条资金路径 + 守卫本身,按 **C 档**走(要 PRD 与三绿) | 以后任何「拿一组外来 id 去查、忘了带租户」都会红 —— 与裸 SQL 那条路(`eac3923e`)同一口径,不再一条路严、一条路松 |
| 乙 · 只补租户条件,守卫不动 | 同甲的补条件部分,不删第 148 行,不登记 | 约 12 处改动,B 档 | 今天这 18 条多一层防护;**以后新写的照样放过**,这类缺陷继续零信号 |
| 丙 · 维持现状 | 什么都不改,本文件留档 | 零 | 19 处今天都安全;下一个新写的照样放过 |

**推荐甲**,理由三条:
1. **今天 19 处全安全,正说明现在收最便宜**:没有一处需要先修漏洞再收,全是「补一个手边现成的键」或「登记」—— 与守卫头注释那句「装在今天是干净的这一刻最便宜」同一个道理;
2. **你已经在同一形态上拍过板**:`aae44db0`「返水领取置已领那条 UPDATE 补租户条件(PO 定)」就是 C 档的形状(id 出自上游已按租户圈定的查询),当时选的是补条件而不是靠上下文;
3. **两条路口径不一致本身就是一个面**:裸 SQL 那边刚收窄,这边不收,下一个人照着 Prisma 这边的放行口径写,就会在两条路上得出相反的结论。

乙的问题在于它只修存量,而这一单查下来存量根本没有漏洞 —— 真正的风险是增量。丙是一个明确可接受的选择,前提是接受「这一类以后没有信号」。

不定的话:守卫维持现状(等于丙),本文件与 D-290 ③ 并列留档。
