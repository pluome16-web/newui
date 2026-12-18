# T3 · 差错台底座(后端):对不上的每一笔都变成一张有人管、有时限、关不掉假的单子

> 战役「对账优化」一期第四张。派单模式:自动(协议 §8)。执行模型 Sonnet 5(D-430)。
> 依据:PRD `docs/prd/2026-09-22-reconciliation-system.md` 第四部分 §4.1–§4.4 · §4.6 · §4.7 · §4.13(PO 已审,D-415 / D-417);台账第二′节 T3 行;D-417 ⑥(复核门槛另设 —— **归 T30,本单不做**)。
> 流程档 **C**(新增 schema 模型)· 验证档预判 **T3**(新表 + 新状态机 + 审计同事务 + 并发闸;不碰钱、不写分录)。执行者在回报第一句声明,可推翻。
> **本单分两段交付(指挥官定,理由见第 2 节末)**:第 ① 段只交表结构,回报后停下;指挥官合并、生成客户端、两库落表后,再通知你做第 ② 段。

## 1. 背景

对账现在只有「发现不一致」,没有「谁来处理、处理到哪了、凭什么关掉」。所有维度的问题(结算导入挂账、SGPay 金额不符、归集对不上、以后的链上与通道比对)都要有一个统一的出口:**一张差错单**。它要满足:
- 同一件事只开一张(按事实去重),再次发现只加计数;**差额变了要跟着变**,已关闭的会被重新打开;
- 有状态、有人认领、有处理时限,超时自动升级提醒;
- **关单要有凭据**:「已补入账」「已冲正」这类要系统当场核实证据才许关;「确认不追回」这类判断型的要双人复核(复核闸在 T30,本单先把它挡住);
- 对账体系**任何时候都不写分录**(PO 2026-09-22 定,§4.7)—— 差额只记在单子上,不动账本。

本单只建后端底座。页面是 T4,复核闸是 T30,结算导入与存量建单是 T5 —— 它们都长在本单上。

## 2. 范围 + 明确不做

### 第 ① 段:表结构(只改 schema + 登记 + 守卫,**不 push、不 generate**)

1. `prisma/schema.prisma` 新增三张表(字段口径照 PRD §4.1,下列是**指挥官已定**的落法):
   - **`ReconException`**:`tenantId`(建索引)· `source` / `status` / `severity` 三个枚举(`SYSTEM SUPPORT MANUAL` —— PRD 的 `player_claim` 来源**不建**,玩家申诉入口已撤、改客服代建(D-420)· `OPEN CLAIMED PENDING_REVIEW CLOSED AUTO_CLEARED` · `CRITICAL NORMAL`)· `dimension`(字符串,`D01` 这类)· `kind` 与 `closeReason`(**字符串 + 纯层登记表**,照 `RiskFlag.type` 先例 `schema.prisma:1307-1320`:写入口把类型收窄,没登记的编译不过 —— 这样后面各维度加细类不用改 schema)· `dedupeKey` + `@@unique([tenantId, dedupeKey])` · 关联列(订单 · 提现 · 归集 · 流水行 · 凭证 · 账户 · 链上引用 · 窗口日 · 玩家)**一律可空字符串、不建外键**(差错单是证据,不许随业务行级联删除)· `oursSnapshot` / `theirsSnapshot`(Json)· `diffMinor` / `diffUsdCents`(`BigInt?`)+ `diffUnit` · `firstSeenAt` / `lastSeenAt` / `seenCount` · `dueAt` · `escalationLevel`(Int,默认 0)· `version`(Int,默认 0)· `assigneeId` / `claimedAt` · `closeReason` / `closeNote` / `closedBy` / `closedAt` · `reviewApprovalId?` · `unrecoveredMinor?` / `unrecoveredUsdCents?`(`BigInt`;正 = 平台多出,负 = 平台损失)· `carriedFrom?` · `parkedSince?` · `notifiedAt?`(告警发送水位,见第 ② 段第 3 条)。索引按第 ② 段的查询自己定,写理由。
   - **`ReconExceptionNote`**(时间线 + 评论):`tenantId` · `exceptionId`(外键,**不级联删除**)· `authorId?`(空 = 系统)· `kind`(评论 / 系统事件)· `body` · `attachments`(Json,默认 `[]`;上传是 T4 的事)· `createdAt`。只追加。
   - **`ReconMatch`**(配对关系):`tenantId` · `dimension` · `externalRefs` / `oursRefs`(Json 数组)· `shape`(1:1 / 1:N / N:1)· `by`(系统 / 人工)· `operatorId?` · `approvalId?` · `exceptionId?` · 两边金额(`BigInt`)+ 单位 · `createdAt`。**写入口归 T5**,本单只建表、第 ② 段只读它做关闭凭据。
2. `src/lib/reporting.ts` 给三张新表登记上报归属(`test/capture.test.ts` 查;选哪个集合写一句理由,照文件里既有注释的写法)。
3. `docs/data-model.md`(`npm run docs:sync` 生成清单块 + 手写一段说明三表关系与「不建外键」的理由)· `docs/architecture.md`(如有模型总览段,补一句)。
4. 回报第 ① 段写明「schema 有改动,等指挥官合并后统一 push」,**然后停下等通知**。

### 第 ② 段:差错服务(等指挥官通知后开始;先 `git merge master` 把落库后的 master 合进你的分支)

1. **判定纯层** `src/lib/reconExceptionSpec.ts`(无 IO、不 `server-only`):
   - 细类登记表(§4.3 全表:细类 → 适用维度 · 严重度 · 可不可自愈)与关闭原因登记表(§4.6 全表:原因 → 适用细类 · 证据型 / 判断型 · 动不动钱)。**唯一一份**,服务层与以后的页面都读它。
   - 状态机迁移表(§4.2 全表)与「这一步合不合法」的判定函数。
   - 严重度:维度 × 细类查表;`unidentified_inflow` 按金额升严重,门槛**作参数传入**(取值见第 ② 段第 2 条)。
   - 处理时限(§4.4 固定值):严重 24 小时 · 一般 3 天 · **来源为客服代建(`SUPPORT`)的 12 小时**(PRD 原写「玩家申诉 12 小时,玩家在等」;申诉入口撤销后,客服代玩家建的单同样是玩家在等,指挥官定按此口径,D-440);**升级 1 = 到 `dueAt`;升级 2 = `dueAt` 之后再过 2 倍时限**(PRD「再超 2 倍时限」按此口径实现,写进注释);「待复核」照常计时。账龄分档(1 天内 / 1–3 天 / 3–7 天 / 7 天以上)。
   - 「证据变了」判据:**只看差额三字段 + 调用方可选传入的 `evidenceKey`**;**不许**拿整份快照比较(快照里有时间戳,会每轮都判成变了,单子永远在重开)。
   - 关闭输入校验:说明必填 · 「确认无需处理」只限差额为 0(有差额必须走「确认不追回」,否则差额从报表上消失)· 「确认不追回」写 `unrecoveredMinor` / `unrecoveredUsdCents`,正负口径同上。
2. **服务层** `src/lib/reconExceptions.ts`(`server-only`;每个函数显式收 `tenantId`,每条查询带租户作用域):
   - **建单 / 复现**(§4.2 第一行 + 其下三条):按 `dedupeKey` 去重;已存在只 `seenCount+1`、更新 `lastSeenAt`;差额变了 → 更新差额、时间线记「差额 X → Y」、按新差额重新定级;已关闭 / 已自愈且证据变了 → 自动重开;证据没变 → 只加计数。
   - **认领 · 放弃认领(原因必填)· 转派 · 关闭 · 系统自愈 · 重开(原因必填)**。
   - **关闭**:证据型原因 → 当场按登记的凭据核一遍,过了才关(本单能核的:「已补入账」看订单已入账 · 「已冲正」看订单已冲正 · 「已转存疑出款处理」看提现已存疑或已结单 · 「已人工配对」看 `ReconMatch` 存在且两边金额相等;**其余证据型原因暂时没有凭据来源,一律拒绝关闭并说明原因** —— 挡住,不放行)。**判断型原因**(确认不追回 · 确认无需处理 · 登记为商户出金 · 转技术)→ **本单一律拒绝**,提示「判断型关闭需要复核,复核闸上线前不开放」;把「校验 + 写差额 + 关单」的那段写成一个内部函数,T30 的复核通过路径直接调它,并用测试覆盖它。
   - **系统自愈**:只许登记表里「可自愈」的细类;严重的 `unregistered_outflow` / `balance_up` / `token_frozen` / `reorg` 不许自愈。
   - **并发**:每次迁移按「id + 租户 + 当前状态 + 版本号」条件更新,版本号 +1;更新行数为 0 → 抛 `DomainError` 子类,提示「单子已被别人处理,请刷新」。两个人同时关同一张单,只有一个成功。
   - **审计同事务**:每次迁移的行更新、时间线记录、`writeAudit(…, tx)`(`src/lib/audit.ts:30`)在同一个事务里;审计写不进去,迁移整个回滚。动作名 `recon.exception.opened / claimed / released / reassigned / closed / review_requested / review_rejected / autocleared / reopened`(照 §4.2 表;`review_*` 两个本单只登记、T30 才用)。
   - `unidentified_inflow` 的升严重门槛读既有**人工入账单笔上限**(`src/lib/manualCredit.ts:35` 那条读法,**不另建配置**;复核门槛是另一回事,归 T30)。
   - **权限不在服务层判**:本单不建接口;`recon.manage` / `approvals.review` 由 T4 / T30 的接口层用 `adminScope` 校验。服务层只收 `actor`(操作员 id,系统为空)写进留痕。
3. **升级与告警**(§4.4 · §4.13 前三类):在 `src/lib/scheduler.ts` 的 `JOBS`(`:106`)加一条每 10 分钟的任务(key 你定,建议 `recon-exception-escalate`):
   - 新严重单:按「租户 × 维度」合并成一条站内信,发给该租户**持 `recon.manage` 的操作员 + 租户超管**(用 `sendToOperator`,`src/lib/notifications.ts:52`;「持某权限的操作员」目前只有计数函数 `src/lib/permissionHolders.ts:14`,在它旁边补一个列名单的函数)。PRD 写「即时 · 10 分钟合并」,本单按「≤10 分钟一轮、一轮一条」实现。
   - 一般单:每日汇总一条。
   - 超时升级:到升级 1 发给(严重:全部持 `recon.manage` 的人 + 租户超管;一般:认领人 + 租户超管);升级 2 在中心托管下只把 `escalationLevel` 置 2(平台对账总览的「超期严重」计数在 T23 的页面,本单留一个按租户计数的读函数),自托管下再提醒租户超管。部署形态怎么判你 grep 现有函数,不另写。
   - 挂账满 90 天(`parkedSince`)→ 升为严重并进升级通道(打挂账标记的入口是 T12,本单只处理已有标记的)。
   - **幂等**:重跑、并发两轮都不许重发;发送水位记在单子的 `notifiedAt` / `escalationLevel` 上(条件更新),**不许写无 `tenantId` 的全局单例行**(L-170)。
   - 新任务加进 `JOBS` 后会有一批登记类守卫红(业务域、降级判据形状等),**逐个按要求登记,不许放宽守卫让它绿**。
4. **守卫「差错体系禁 import 记账与入账执行层」**(§4.7 末行,PO 定现在装):差错体系文件(本单为 `src/lib/reconException*.ts`,登记成一张表,以后 T5 / T12 新增的差错文件往里加)**连同它们在 `src/lib/` 内的传递 import**,不许到达 `src/lib/ledger.ts` · `src/lib/deposits.ts` · `src/lib/manualDeposit.ts` · `src/lib/manualDepositRun.ts` · `src/lib/withdrawals.ts` · `src/lib/payout*.ts`。凭据核对要读订单 / 提现状态,直接用 `prisma` 读,不借这些文件。
5. **服务层 E2E** `scripts/e2e-recon-exceptions.ts`,登记进 `scripts/test-rewards.mjs` 的步骤表:在**自己的夹具租户**里跑去重 · 复现差额变了 · 关闭后复现重开 · 证据型关闭过 / 不过 · 判断型关闭被挡 · 自愈闸 · 两个并发关闭只成一个 · 审计注入失败时迁移回滚 · 租户 B 动不了租户 A 的单 · 升级任务跑两遍只发一次。跑完删自己的数据并回查为 0。

### 明确不做
- 任何接口与页面(T4)· 复核闸、差错复核门槛、审批动作接线(T30)· `ReconMatch` 的写入口、结算导入改只读、存量建单、归集处置改走差错服务(T5)· 客服代建单与点查(T19)· 不明来款的挂账 / 退回入口(T12)· 数据接入层三表(T6)· PRD 勘误(复核门槛那 6 处归 T30)。
- 写分录、改余额、调 `postJournal` —— 对账体系任何时候都不写。
- **为什么分两段**:worktree 里不许 `generate`(`node_modules` 是共享的,协议 §8.2 尾注),没有生成好的类型就写不了一整套服务(`as` 过渡只适合一两个字段)。先交表结构,指挥官按 §8.4 落库、生成客户端后再写服务,类型是真的。

## 3. 交付物与取证

- 第 ① 段:`prisma/schema.prisma` · `src/lib/reporting.ts` · `docs/data-model.md` · `docs/architecture.md`(如需)· 相关守卫的登记
- 第 ② 段:`src/lib/reconExceptionSpec.ts`(新)· `src/lib/reconExceptions.ts`(新)· `src/lib/permissionHolders.ts`(加一个函数)· `src/lib/scheduler.ts`(一条任务)+ 新任务要求的登记处 · `test/` 守卫与单测 · `scripts/e2e-recon-exceptions.ts`(新)+ `scripts/test-rewards.mjs`(一行)· 留档 `docs/campaigns/2026-09-02-对账优化/verify/t3/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema → data-model / architecture / prisma/CLAUDE.md | ✅ | 第 ① 段;`prisma/CLAUDE.md` 只在新表带来新约定时补 |
| 流程 / 账本副作用 → flows | ✅ | 新增「差错单生命周期」一段:建单去重 → 认领 → 证据型 / 判断型关闭 → 自愈 → 重开;写明**不写分录** |
| 新文件 → `docs/modules.md` | ✅ | `npm run docs:sync`,以 `docs:check` 为准 |
| 功能状态 → `docs/product-architecture.md` | ✅ | 一句:差错台后端底座已建,页面(T4)与复核闸(T30)未上 |
| change-map | ❌ | 不改「加功能要动哪几层」的约定 |
| handover-deployment | ❌/✅ | 新定时任务跑在既有调度进程里,不加人要记得做的步骤;**先 `grep -n "ledger-audit" docs/handover-deployment.md` 看它是否逐条列任务**,列了就补一行 |
| knowledge-base-player | ❌ | 玩家不可见 |
| 后台页面 → 实机 | ❌ | 本单无页面;行为实测见第 4 节 |
| `docs/CHANGELOG.md` | ✅ | 一条(第 ② 段收尾写),跑 `node scripts/changelog-slice.mjs` |

### 取证(master `b2a68191`,2026-09-24,指挥官核过;行号以此提交为准)

```
$ grep -n "'recon.manage'\|'approvals.review'" src/lib/permissions.ts
33: { key: 'recon.manage', label: '对账管理', group: '充值' }      66: { key: 'approvals.review', … }
$ grep -n "^model Recon" prisma/schema.prisma                      → 无(三张表都是新建)
$ sed -n 1307,1320p prisma/schema.prisma                           → RiskFlag.type:字符串列 + src/lib/riskTypeLabels.ts 唯一登记表、写入口类型收窄
$ grep -n "export async function writeAudit\|function failIfInjected" src/lib/audit.ts
30: writeAudit(args & { tx? })        91: failIfInjected(action)   ← 测试可注入审计失败
$ grep -n "export async function send" src/lib/notifications.ts
35: sendToTenantOperators(全租户运营)   52: sendToOperator(单个操作员,targetUserId)
$ grep -n "^export" src/lib/permissionHolders.ts
14: countPermissionHolders(tenantId, key)    ← 只有计数,没有名单
$ sed -n 24,35p src/lib/manualCredit.ts                            → 人工入账单笔上限:manualCreditMaxCentsFromConfig(tenant.config)
$ grep -n "^export const JOBS" src/lib/scheduler.ts                → 106;当前 54 条
$ ls src/lib | grep -E "^(ledger|deposits|withdrawals|manualDeposit|payout)"
deposits.ts ledger.ts ledgerAudit.ts ledgerAuditSpec.ts ledgerSpec.ts manualDeposit.ts manualDepositRun.ts manualDepositSpec.ts
payoutChainCheck.ts payoutDisputeSpec.ts payoutProbe.ts payoutRetrySpec.ts payoutStuck.ts withdrawals.ts withdrawalsConfigShim.ts
  ↑ 禁 import 名单只取执行层:ledger.ts · deposits.ts · manualDeposit.ts · manualDepositRun.ts · withdrawals.ts · payout*.ts(*Spec 纯层与 ledgerAudit 只读核对不在名单内;名单若要增减,回报里说理由)
$ grep -n "'DepositOrder', 'DepositAddress', 'SettlementBatch', 'SettlementLine'" src/lib/reporting.ts   → 185(上报集合的登记处)
$ grep -n "\['SGPay 法币充值 E2E'" scripts/test-rewards.mjs         → 105(E2E 步骤表)
$ git diff HEAD --stat -- prisma/schema.prisma                     → 空(无别人在途的 schema 改动)
```

## 4. 完成判据

**档位 T3**(新表 + 新状态机 + 审计同事务 + 并发闸)。基线 `# tests` = **8298**(pass 8283 · **todo 15** · fail 0;T31 子代理全量结果,合并树只多平台偿付页两行横滚、不含测试;15 条 todo 是 PO 2026-09-24 定「照跑照报、不判红」的远端遗留,ADR-54,**与本单无关,不许去改它们**);每段收尾写「基线 + 新增 = 终数」并解释差值。

### 先证明测量工具是对的
- 禁 import 守卫:构造的差错文件片段直接 import `./ledger` 必红并点名;**经一层中间文件间接 import** 也必红并点名路径链;干净片段绿。扫到的差错文件数写下限断言(塌成 0 要红)。
- 登记表完整性:§4.3 细类、§4.6 关闭原因逐条在表里(断言条目数与 PRD 表行数**相等**,不是「至少」),每条的严重度 / 可自愈 / 证据型标记与 PRD 逐条对上。
- 状态机:§4.2 表里每一行迁移都有一条测试;表外的迁移(如「已关闭 → 处理中」「待处理 → 待复核」经普通关闭入口)一律被拒。

### 行为
1. 同一 `dedupeKey` 建两次 → 一张单、计数 2;差额变了 → 单上差额更新、时间线有「差额 X → Y」、严重度按新差额重算;已关闭的单差额变了 → 自动重开;差额没变 → 仍关着、只加计数。
2. 证据型关闭:凭据不满足 → 拒绝且原因说出缺什么;满足 → 关闭。没有凭据来源的证据型原因 → 拒绝。判断型原因 → 一律拒绝(复核闸未上)。
3. 严重的不可自愈细类不能被系统自愈;可自愈细类可以。
4. 两个并发关闭同一张单 → 恰好一个成功,另一个拿到「请刷新」。
5. 注入审计失败 → 这次迁移没有落库(状态、版本号、时间线都没变)。
6. 租户 B 用租户 A 的单号做任何迁移 → 查无此单,A 的单不变。
7. 升级任务:到时限的单升级并发站内信给对的人;任务连跑两遍、或两轮并发,每条只发一次;新严重单同租户同维度合并成一条。
8. 差错体系代码里没有任何写分录 / 改余额的调用(守卫 + 读 diff)。

### 实机(本单无页面 → 按 T3「敏感面行为实测」)
- 第 ② 段:`scripts/e2e-recon-exceptions.ts` 在 `betting_test`、**自己的夹具租户**里跑通第 4 节行为 1–7,原始输出存 `.log`,摘要写 `verify/t3/live-verify.md`;跑完删数据并回查为 0。**不许写任何无 `tenantId` 的全局表**(L-170)。
- 读者:中心托管与自托管同一份服务代码;升级 2 的去向两种形态不同,E2E 两种各跑一次(形态怎么切你照现有 E2E 先例)。

### 证伪(4 份,末行 `EXIT=1`,报错点名被拆项)
- ① 去掉迁移条件里的版本号 → 并发测试红;② 把审计挪到事务外 → 审计注入失败的测试红;③ 在差错服务里经一层中间文件 import `postJournal` → 禁 import 守卫红并点名路径链;④ 去掉某个迁移查询里的 `tenantId` 条件 → 跨租户测试红。
- 恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`。**日志放在你自己的 worktree 里**(`verify/t3/` 下,`.log` 已被忽略)。

### 收尾
- 每段都:`npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(在提交之后的 worktree 上跑)。第 ② 段另跑 `npm run test:rewards` 里你新增的那一步(单独跑该脚本即可,原始输出存 `.log`)。

## 5. 文件触碰面

- 写(第 ① 段):`prisma/schema.prisma` · `src/lib/reporting.ts` · `docs/data-model.md` · `docs/architecture.md` · `prisma/CLAUDE.md`(如需)· `test/`(登记类守卫)
- 写(第 ② 段):`src/lib/reconExceptionSpec.ts` · `src/lib/reconExceptions.ts` · `src/lib/permissionHolders.ts` · `src/lib/scheduler.ts` · 新任务要求登记的文件(`src/lib/jobAreas.ts` · `src/lib/cronDegraded.ts` 等,以红了的守卫为准,回报逐个列出)· `test/`(**被改源文件的配套既有测试只许加严或随改动同步,不许放宽**,L-172)· `scripts/e2e-recon-exceptions.ts` · `scripts/test-rewards.mjs` · `docs/flows.md` · `docs/product-architecture.md`(一句)· `docs/handover-deployment.md`(如需,一行)· `docs/modules.md`(仅 `docs:sync`)· `docs/CHANGELOG.md` · `docs/changelog/` · `docs/campaigns/2026-09-02-对账优化/verify/t3/`
- **不碰** `src/lib/ledger.ts` · `src/lib/deposits.ts` · `src/lib/manualDeposit*.ts` · `src/lib/withdrawals.ts` · `src/lib/payout*.ts` · `src/app/`(无接口无页面)· `src/lib/approval*`(T30)· 本战役 `plan.md`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`(`data-model.md` · `architecture.md` · `flows.md` · `product-architecture.md` · `handover-deployment.md` · `CHANGELOG.md` · `modules.md`),开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;`git add` + 校验 + `git commit` 写在同一条命令里。挪 / 删文件先暂存再跑全量(L-167)。
- **worktree 里绝不跑** `prisma db push` · `prisma generate` · `npm run build`(协议 §8.2 尾注)。第 ② 段开工前 `git merge master` 拿到落库后的 schema;共享 Prisma 客户端届时已由指挥官生成好。
- worktree 没有 `node_modules` 软链就先补:`ln -s <主树>/node_modules node_modules`(L-163)。
- **C 档**:动手前 Read `.claude/rules/change-discipline.md`,在回报里列「这次验证把什么维度恒定住了」,逐条判「接受风险 / 装约束」。敏感目录:动 `prisma/` 前读 `prisma/CLAUDE.md`,动 `src/lib/` 前读 `src/lib/CLAUDE.md` 与 `.claude/rules/money-and-ledger.md` · `.claude/rules/multi-tenant-isolation.md`。金额一律 `BigInt` 最小单位;业务拒绝抛 `DomainError` 子类;提示文案不写 markdown(`test/noMarkdownLiterals.test.ts`)。
- **共享库**:`betting_test` 是共用的,造的数据只在自己的夹具租户里、用完删掉;**不许写任何无 `tenantId` 的全局单例表**(`SystemState` 等,L-170);不许清空任何全局表。需要动平台级数据就自建一次性库 `betting_test_t3`(`pg_dump --schema-only betting_test` 复制结构),跑完必删并回查。
- 原始日志一律存成 `.log`(已被忽略),`docs/` 里只放摘要。判绿只认 `; echo EXIT=$?`。本机 shell 是 zsh。

## 7. 验收方式

- 第 ① 段回来:指挥官核表结构对照第 2 节 → 合并进本地 master → `npx prisma generate` → `betting` 与 `betting_test` 两库 `db push`(不带 `--accept-data-loss`)→ 合并验证目录全量重跑 → 通知你做第 ② 段。
- 第 ② 段回来:指挥官按协议 §8.3 八条核验(T3 档:全量重跑 + 复证 1–2 份;第 8 条逐条对本单第 4 节)。
- 一期关卡 G1 带上本单的并发、审计同事务、禁 import 三项。
