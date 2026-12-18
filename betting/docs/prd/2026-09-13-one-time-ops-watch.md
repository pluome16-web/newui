# PRD · 一次性运维动作漏跑要有信号

> 定稿即冻结;交付状态看 `docs/product-architecture.md` / `docs/CHANGELOG.md`,不回改本文。

## 元信息
- 编号/日期:2026-09-13-one-time-ops-watch
- 提出人 / 负责人:PO(2026-09-13 拍板另开单)/ 本执行会话
- 定稿日期:2026-09-14(PO 批)
- **推翻**:
  ① 发布说明模板 §3 的回填栏「上表逐条已执行(或已确认本实例不需要)」(T18 引入,`scripts/release-notes.mjs:245`)不再承担「做没做」的答案 —— 改成指向服务状况页的一句话,**等在途卡片(分支 `claude/elated-meitner-3166f6`,`86680378`)合入后**再改,见 §5 第二批;
  ② `docs/handover-deployment.md` §5「还没有的运维基建」加一行(本能力),同批改;
  ③ 守卫 `test/deployPipeline.test.ts:511`(合入 `86680378` 后是 `:546`)断言发布步骤里必须有「发布后回填」,钉的正是被推翻的那句判断 —— 第二批同批改,守卫注释写明原判定为什么被推翻(纪律 ②ᵈ)。
  两份都是活文档,不是冻结件,所以直接改正文,不加指针行。
- 关联模块:`src/lib/serviceHealth.ts`(服务状况)· `src/lib/opsAlert.ts`(告警出口)· `src/lib/scheduler.ts` / `cronDegraded.ts` / `jobAreas.ts`(定时任务)· `scripts/dbScriptScopes.ts`(连库脚本登记)· `scripts/release-notes-ops.mjs`(发布说明第五栏)· `docs/handover-deployment.md` §3

## -1. 开工前六问

| # | 问什么 | PO 的答复 |
|---|---|---|
| 1 | **范围** | **§3 同类全登记**(2026-09-13):交接文档 §3 里凡是「库里的状态查得出来」的一次性动作全部登记,不只本次四条;库外动作(钩子、白名单、换钥、运营核敞口)不登记并写明原因。另:`materialize-venues.ts` 按库名判生产的写入闸一并修(数同类结果:全仓仅此一处,见 §3.9)|
| 2 | **归属** | **服务状况页提醒栏 + 运维告警通道**(2026-09-13)。不加顶栏待办、不装发布门禁 |
| 3 | **口径** | 本会话定(有先例):「没做完」= **此刻**库里还剩的待处理行数 > 0,不按时间窗、不看执行记录;查不了 =「判不了」,**不许当成 0**(先例:发布说明第五栏的 `section-missing` 档)|
| 4 | **与既有冲突** | **判定方式:查现状,不记执行**(2026-09-13)。**回填栏:改成指针,晚一步**(2026-09-13)—— 等在途卡片合入,不碰它正在改的判定逻辑 |
| 5 | **真金** | 本单不改任何发钱 / 扣钱 / 风控默认值。探针只读。唯一动到「写入闸」的是 §3.9,方向是**更严**(线上库上 `--apply` 必须显式确认)|
| 6 | **存量** | 不写任何业务行、不加表加列。远端那四条已由盘点单(`docs/inventory/audit-2026-09-13-远端分类与一次性脚本.md`)执行完毕,本单上线后探针应当全 0 —— 这正是第一条验收 |

## 0. 关联与复用

| 已有模块 / 规则 | 关系 | 说明 |
|---|---|---|
| `serviceHealth.runtimeNoticesAll`(运行期提醒唯一产出口) | **复用** | 新增一类提醒源。它已经是「平台视图 + 自托管租户视图共用、中心托管的租户看不到」这个受众口径(`serviceHealth.ts:417-421`),正好是本单要的:谁跑这套、谁看 |
| `opsAlert.reportCondition` | **复用** | 有问题报、恢复报恢复,自带节流 |
| 定时任务 `JOBS` + `jobAreas` + `cronDegraded.DEGRADED_OF` | **扩展** | 新增一条巡检任务,照 `backup-watchdog` 的形状(`scheduler.ts:534`)。降级**只认「判不了」**,见 §3.5 |
| `scripts/release-notes-ops.mjs` 第五栏(新增 ∧ §3 点名 ∧ 登记为生产脚本) | **不动**(PO 定)| 它回答「**这次发布**新增了哪些该做的」,本单回答「**这个库**还欠哪些」—— 两个问题。收敛条件见 §3.11 |
| `scripts/dbScriptScopes.ts` `PROD_OK_DB_SCRIPTS` | **复用为守卫输入** | 登记表守卫拿它当「设计上连生产库的脚本」全集,见 §3.8 |
| `docs/handover-deployment.md` §3 | **复用为「怎么做」的唯一事实源** | 登记项只存 §3 小节标题原文,不抄命令(抄一份必漂;这类脚本分 dry-run / `--apply` 两档,抄错一档就是直接写生产库)|
| `.gitea/workflows/backfill-*.yml`(CI 手动回填入口) | **复用** | 「谁在什么时候跑的」已在 Actions 日志留痕;本单不另造执行记录 |
| `test/tenantScopeGuard` + `crossTenantSweeps.ts` | **登记** | 探针是跨租户计数,按函数登记并写清理由 |
| `pp-retire-cleanup.ts` / `merge-legacy-categories-2026-09-13.ts` 的写入闸 | **数同类的样板** | 「非 `betting_test` 库 + `--apply` 必须显式确认」—— `materialize-venues.ts` 照它改判据 |
| 部署指南页的首次部署判据(归属地数据集没导入 / 超 45 天 `geoip.ts:42,62-75`;开放提现网络 `deployment-guide/route.ts:51`)| **不重复登记** | 那一页回答「首次部署清单做齐没有」,本单回答「这个库此刻还欠什么」。归属地已经在那一页有信号,再登记一次就是同一件事两套判定 —— 列进 `NOT_PROBEABLE` 并写明「已有信号在部署指南页」|
| `secretNotices`(密文解不开)· `clockNotices`(库 / 进程时区)| **不重复登记** | 换钥重加密、时区钉 UTC 已有提醒,同上 |

> 合入清单第 6 条(两套并存):发布说明第五栏与本登记表都在列「一次性动作」。
> **共用的口径**:「怎么做」只有交接文档 §3 一份,两边都只指向它。
> **刻意不同**:第五栏按 git 差异算「本次新增」,登记表按库的现状算「还欠」;一个给发布那一刻,一个给之后每一刻。
> **收敛条件**:见 §3.11。

## 1. 背景与问题

「一次性运维动作」= 某个库上必须有人跑一次的回填 / 迁移 / 物化 / 清理 / 手工建索引。**漏跑时零信号**:页面正常、不报错,只是能力静默消失。

2026-09-13 远端(Fly `wcc` / Neon `neondb`)连续查出四条漏跑,全靠 PO 截图偶然发现:

| 漏跑的 | 玩家 / 运营看到的后果 | 持续多久 |
|---|---|---|
| 8-28 分类迁移 | 分类管理页新旧两套并存、删不掉;test1 电子类实时返水 8-30 之后静默断掉 | ~16 天 |
| PP 退役清理 | demo 上架着一款打不开的游戏 | ~9 天 |
| 场馆物化 | test1 从 09-04 起返水**零计提** | ~9 天 |
| 出款代币回填 | 4 笔历史提现在派单 / 确认 / 防重复支付 / 中心核对四处被跳过 | ~11 天 |

现有两道机制为什么没接住:发布说明 §3 有回填栏,**没人填、也没有东西读它**;交接文档 §3 是给人读的清单,**没人会在每次发布后回去读一遍**。两者都靠人记得。

这是 8-28 迁移之后**同一形态的第二次**,按本仓库「第二次出现就升级成机器判据」的规矩,该装机器信号了。

## 2. 目标与非目标

**目标(可衡量)**
- 线上与每个自托管实例上,任何登记过的一次性动作**没做完**时,服务状况页出现一条提醒,写明**还剩多少、先做哪条、照交接文档哪一节做**;同时经告警通道推送一次。
- 做完之后,**下一次打开页面**提醒即消失(页面现算,不等巡检周期);告警在下一轮巡检发恢复。
- 新装的库上**只黄真的欠着的**(当前只有 `idx-chaintoken-payout` 一条,理由见 §3.10),其余为 0;**正常运营中的库不许出现常亮黄灯**。
- 以后新增一次性动作,不登记就有守卫红。

**非目标(明确不做)**
- 不建执行记录表 / 不往 SystemState 写「跑过」标记(PO 定查现状)。
- 不装发布门禁(PO 定)。
- 不改发布说明第五栏的判定逻辑(PO 定,避开在途卡片)。
- 不自动执行任何脚本 —— 信号只负责「让人知道」,执行仍然是人。
- 库外动作不登记:提交钩子安装、pm2 改名、EliteHubz 白名单 / 换签名密钥 / 开通日最小注核对、供应商凭据、后台域名分离、时钟钉 UTC、运营核六合彩敞口。它们在库里没有可查的痕迹。
- 不修远端数据(已由盘点单做完)。

## 3. 功能与规则

### 3.1 形状:登记表(纯层)+ 探针(IO 层)+ 两个出口

```
src/lib/oneTimeOpsSpec.ts   纯层,无 IO、无 server-only
  ONE_TIME_OPS: 登记表(key · 人话标题 · §3 小节标题原文 · 时机 · 前置 · 单位)
  NOT_PROBEABLE: 是一次性动作、但库里查不出状态(或已有别处信号)的 + 理由
  NOT_ONE_TIME:  设计上连生产库、但不是一次性动作的脚本(联调探针 / 对账 CLI / 导出 / 手动探针)+ 理由
  oneTimeOpsNotices(results) → RuntimeNotice[]     判定 + 文案
  oneTimeOpsVerdict(results) → { pending[], unknown[] }   给巡检任务
src/lib/oneTimeOps.ts       server-only
  probeOneTimeOps() → Array<{ key, pending: number | null, error?: string }>
      逐条 try:一条抛错只让那一条变「判不了」,不中止整轮
      ↓                              ↓
serviceHealth.runtimeNoticesAll    scheduler JOBS 'one-time-ops-watch'(每小时)
(页面现算)                         → reportCondition + summary → DEGRADED_OF
```

纯层与 IO 层分开,理由与 `cronDegraded.ts` 文件头一致:判定口径要能喂数据真跑,而 `server-only` 链上的函数测试文件引不动(纪律 ②ˣ)。

### 3.2 判定口径

| 探针返回 | 页面 | 巡检任务 | 告警 |
|---|---|---|---|
| `pending = 0` | 无 | 正常 | 恢复(若之前报过)|
| `pending > 0` | 一条 `warn` 提醒 | **正常**(不降级)| 汇总报一条 |
| `pending = null`(探针抛错)| 一条 `warn` 提醒「判不了」+ 首例错误 | **降级(黄)** | 汇总报一条 |

「判不了」不许当 0:当 0 等于把「探针坏了」显示成「做完了」,正是本单要消灭的形态。

### 3.3 顺序依赖

登记项带 `after: key[]`。前置仍待做时,后项提醒照常显示(**不隐藏** —— 隐藏会让人以为只欠一条),文案加「先做:<前置标题>」。
本次实测的承重顺序:备份 → PP 退役清理 → 分类合并 → 场馆物化;出款代币回填与它们无关。

### 3.4 时机

登记项带 `when`:`before-deploy`(必须排在新代码上线之前,如场馆物化)· `after-deploy`(必须在某版代码上线之后,如补注单号)· `anytime`。
提醒只能在事后出现,所以 `before-deploy` 的文案写「**这一步本该在部署前做;现在补做,并核对这段时间的影响**」—— 不假装还来得及。

### 3.5 巡检任务为什么只在「判不了」时变黄

同一件事不在一屏出现两次:待做项已经逐条出现在提醒栏,任务行再黄一次就是同一个信号两处。任务行只回答它自己的问题:**这一轮查成了没有**。
但**告警两种都报**:没配告警通道的实例上页面是唯一信号,配了的实例上告警是唯一会主动找人的信号 —— 与 `backup-watchdog` 同一判据。

### 3.6 受众

完全沿用 `runtimeNoticesAll` 的口径:**平台后台看得到;自托管租户后台看得到;中心托管下的租户后台看不到**(实例是平台跑的,租户动不了)。
按租户的项(如某租户没物化)在文案里点名租户 slug —— 只有平台侧看得见,不串租户。

### 3.7 提醒文案

- 标题:`一次性动作没做完:<人话标题>` / `一次性动作判不了:<人话标题>`
- 说明:`还剩 N <单位>(<租户 slug 列表,最多 5 个>)· 照交接文档 §3「<小节标题原文>」做 · 先做:<前置> · <时机提示>`
- 不写命令、不写 SQL。

### 3.8 守卫(新增 `test/oneTimeOps.test.ts`)

逐条各钉,不合并成「至少有一条」(纪律 ②⁷):
1. **登记完整**:`PROD_OK_DB_SCRIPTS` 里的**每一个**脚本,必须恰好出现在 `ONE_TIME_OPS` / `NOT_PROBEABLE` / `NOT_ONE_TIME` 三者之一(后两者带理由);反方向,三张表里的每个脚本名都必须在 `PROD_OK_DB_SCRIPTS` 里。
   **为什么不按「§3 点了名」取扫描面**(第一稿是那样写的):§3 点不点名靠人记得,而 `PROD_OK_DB_SCRIPTS` 是**被机器逼着维护的** —— `test/testDbGate.test.ts` 从 import 闭包算出谁连库,新脚本不登记就红。这次漏跑的物化 / PP 清理 / 分类合并三个脚本,名字都不匹配 `test/handover.test.ts:289` 那条「像回填 / 导入」的命名判据,按 §3 点名取面的话,下一个同形脚本照样漏。
   **分类表住在 `oneTimeOpsSpec.ts`,不改 `scripts/dbScriptScopes.ts`**:那份文件有别的会话在途未提交的改动;按文件名对照即可,不需要在它上面加字段。
2. **指针可达**:每条登记的小节标题原文,必须能在 §3 里原样搜到(改了标题就红,不会指到一个不存在的地方)。
3. **判定口径**:喂数据跑 `oneTimeOpsNotices` —— 0 不出提醒 · >0 出 · null 出「判不了」且**不是** 0 的形状 · 前置未完成时带「先做」。
4. **接线**:`runtimeNoticesAll` 与巡检任务都调同一个 `probeOneTimeOps`(纯函数全绿而没接上,故障形态一模一样 —— 纪律 ②⁗)。
5. 巡检任务进 `JOBS` / `JOB_AREA`(`upkeep`)/ `DEGRADED_OF` / `cronDegradedShape` 两张表。

### 3.9 数同类:`materialize-venues.ts` 的写入闸

现状(`scripts/materialize-venues.ts:760`):`if (APPLY && db === 'betting')` 才要求 `--yes-production`。线上库名 `neondb`,闸拦不住,加 `--apply` 直接写。
改为:**库名不含 `betting_test` 且带 `--apply` → 必须 `--yes-production`**(与 `pp-retire-cleanup.ts:159` 同一方向)。**旗标名不改**,交接文档里已写的命令照旧可用。
数同类结果:全仓(`scripts/` + `src/`)按库名判「是不是生产」的写入闸**只有这一处**;另外两个是按 `betting_test` 放行的正确方向。

### 3.10 逐条登记表

判据**优先照抄脚本自己筛「待处理」的条件**,不另设计;照抄的两边一致由 E2E「跑脚本之后探针归零」逐条钉住(§8)。

**登记(14 条)**

| key | 人话标题 | 探针:还剩多少(判据出处)| 新库 | 开销 | 时机 · 前置 |
|---|---|---|---|---|---|
| `multi-action-rules` | 有活动因配了多个奖励动作已停发 | `PromoRule.spec.actions` 长度 > 1 **且 `status IN (ACTIVE, PAUSED)`**(`check-multi-action-rules.ts:23-31` 原判据不看状态;改用 SQL `jsonb_array_length`)。**只数这两档**:已结束的规则不可再修改(`promoRuleAdmin.ts:101`),数进去就是一条运营永远消不掉的提醒;草稿不发钱,激活时另有闸。**跑脚本不会归零**,要运营逐条改活动 | 0(写入口已拒收,`promoRules.ts:458`)| 小表 | anytime |
| `lottery-drawdate` | 六合彩期次缺开奖日期 | `LotteryDraw.drawDate IS NULL`(`lottery-drawdate-backfill.ts:28`)| 0 | 小表 | after-deploy(那一列由发布流水线加、加完紧接着发代码,没有人工窗口;交接文档原话「同一批里做」`handover-deployment.md:343`)|
| `lottery-yearboundary` | 六合彩年界不是香港零点 | 读全部 `LotteryConfig`,调脚本用的同一对函数 `normalizeYearMappings` + `yearBoundaryStartAt` 逐条比(`lottery-yearboundary-migrate.ts:30-47`)| 0 | 极小表 | before-deploy |
| `idx-rebatevenue-gamecode` | 场馆表缺游戏唯一约束 | `RebateVenue` 表存在且 `pg_indexes` 里没有 `RebateVenue_tenantId_gameCode_key`(交接 §3 `:396-406`)| 0(`db push` 按默认名建出)| 极小 | anytime |
| `idx-user-playerno` | 玩家编号缺唯一约束 | `pg_indexes` 里没有 `User_playerNo_key`(`:480`)| 0 | 极小 | anytime |
| `playerno-backfill` | 老玩家没有玩家编号 | `User.playerNo IS NULL`(`playerno-backfill.ts:25-28`)| 0(seed 与注册都发号)| 走唯一索引 | after-deploy · 前置 `idx-user-playerno` |
| `idx-chaintoken-payout` | 每条链「只能有一个出款代币」的约束没建 | `pg_indexes` 里没有 `ChainToken_one_payout_per_network`(`:513-514`)| **非 0** —— 部分索引 Prisma 建不出(`schema.prisma:1853`),**每个新库都真的欠这一步**,黄是对的 | 极小 | anytime |
| `payout-token-backfill` | 在途提现单缺出款代币 | `Transaction` 提现、`network` 非空、`payoutTokenContract IS NULL`、**`payoutStatus IN (QUEUED, SENT)`**(`payout-token-backfill.ts:29,65-67`)。只数在途:已结单缺字段不会卡住任何东西,而且登记表下架的币脚本会跳过、永不归零 | 0 | 无租户条件的扫描,实现时量 | after-deploy |
| `idx-account-ownerkey` | 账户归属键约束没建 | `pg_indexes` 里没有 `Account_tenantId_type_currency_ownerKey_key`,或 `Account.ownerKey IS NULL` 计数 > 0(`:738-759`)| 0 | 小 | anytime |
| `roundno-backfill` | 老注单没有注单号 | **只探自研线**:`GameRound` 反连 `RoundNo(tenantId, source, anchorKey=GameRound.id)` 不存在(`roundno-backfill.ts:163,257-265`)。三方线与六合彩线的锚要在 SQL 里复刻拼法,会漂,不探(§10)| 0(下注即发号)| **重**:扫 `GameRound`,实现时量;慢则改成「存在即可」(见 §7)| after-deploy |
| `sweep-token-contract` | Tron 归集记录的代币合约被转成了小写 | SQL 先取 `network IN (TRON, NILE)` 的行,再用脚本同一份链登记表判「登记表里有这个币且合约写法不同」(`sweep-token-contract-backfill.ts:36-55`)。登记表里已下架的币不算(脚本本来就不修)| 0 | 只读 Tron 行 | anytime |
| `pp-retire-cleanup` | 已退役的 PP 直连游戏还留在库里 | 五个计数之和:`ProviderGame` / `TenantGame` / `ProviderGameToken` / `ProviderIntegration` 按 `pragmatic`,`SystemState` 精确键 `ppDemo.adminOn`(`pp-retire-cleanup.ts:84-98`)。**不数 `ProviderTransaction`**(刻意保留的资金事实)| 0 | 小 | anytime |
| `merge-legacy-categories` | 旧一级分类(老虎机 / 桌游 / 快开)还在 | `GameCategory` 平台级 key ∈ {slots, table, crash} + `ProviderGame.category` ∈ 同上 + `RebateVenue.categoryKey` ∈ 同上(`merge-legacy-categories-2026-09-13.ts:220-224`)。替代 8-28 那份迁移,它不另登记 | 0 | 小 | anytime · 前置 `pp-retire-cleanup` |
| `materialize-venues` | 租户的返水价目还在旧结构里,新读侧读不到 | **只判返水那一半**:`config->'rebate' IS NULL AND config->'gamePlane' @? '$.** ? (exists(@.rebate))'`。从没配过返水的租户(demo)天然不命中。脚本自己的「有改动」判据(`materialize-venues.ts:423-425`)不能用:它对**任何**没有 `rebate` 块的租户都判有改动 | 0 | `Tenant` 行少,jsonb 在 SQL 里判 | **before-deploy** · 前置 `merge-legacy-categories` |

**分类覆盖**:`PROD_OK_DB_SCRIPTS` 当前 37 个脚本 = 登记探针 10 个(上表里有脚本的那 10 条;另 4 条是手工建索引)+ `NOT_PROBEABLE` 中的 11 个脚本 + `NOT_ONE_TIME` 16 个。实现时守卫 §3.8-1 按真实清单复核这个数,不以本行为准。

**是一次性动作、但不登记(`NOT_PROBEABLE`,每条带理由)**

| 动作 | 理由 |
|---|---|
| `geoip:import` | 已有信号:部署指南页(没导入 / 超 45 天)。再登记一次就是两套判定 |
| `seed` · `instance:setup` | 没做的话后台进不去,页面上的提醒没人看得到 |
| `profile-backfill.ts` | 没有判据(全量重算才知道写了几行);周期任务 `profile-refresh` 首轮跑完就覆盖它,那条任务停跑已有「超时」判据 |
| `paypwd:require-backfill` | **运营关掉「提现必须支付密码」是合法选择**,探针分不出「没回填」还是「故意关」—— 登记就是常亮黄灯 |
| `ProviderTransaction_tenantId_userId_createdAt_idx` | 不是静默失效(交接 §3 `:453`,只影响慢不慢);`db push` 也建得出同名索引,探针分不出 |
| `migrate-categories-2026-08-28.ts` | 被 `merge-legacy-categories` 那条覆盖 |
| `reencrypt-secrets.ts` | 已有信号:`secretNotices`(密文解不开) |
| `category-key-backfill.ts` · `geo-backfill.ts` · `rewards-backfill.ts` · `migrate-limits-narrow.ts` · `migrate-wagering-scope.ts` | **范围外**:不在交接文档 §3 里(PO 2026-09-13 定的范围是「§3 同类」),都是 7–9 月的存量迁移 / 回填。**PO 2026-09-14 定不补** |
| 物化的**打码**那一半 | 两种正常库会常亮:只有「逐游戏非 0 覆盖」的租户(脚本只报告不写)· 非满额挂在已失效分组上的租户。见 §10 |

**不是一次性动作(`NOT_ONE_TIME`,16 个)**:库里没有「欠着」这种状态,按需手动跑

| 脚本 | 理由 |
|---|---|
| `tz-migration-parity.ts` · `tz-report-diff.ts` · `tz-report-smoke.ts` | 只读对拍 / 冒烟,迁机器或改报表口径时跑 |
| `ai-quality-probe.ts` · `ai-redline-probe.ts` | 换模型 / 改提示词之后跑的探针 |
| `cryptogame-recon.ts` · `features-export.ts` | 对账 CLI / 训练集导出 |
| `cryptogame-contract-probe.ts` · `cg-daily-scan.ts` · `cg-inbound-probe.ts` · `cg-launch-probe.ts` · `cg-mint-tokens.ts` · `cg-raw-probe.ts` · `cg-repush-probe.ts` · `cg-security-probe.ts` · `cg-verify-rounds.ts` | 与游戏方联调的探针 |

### 3.11 与发布说明第五栏的收敛条件

两边不合并的理由是时机不同。**收敛条件**:当第五栏的判据第二次出现误报或漏报,或 §3 小节数翻倍时,把第五栏改成「本次差异里新增的登记项」—— 直接读 `ONE_TIME_OPS`,不再按 §3 点名匹配。在此之前两边各自维护,守卫 §3.8-1 保证登记表不漏。

### 3.12 登记项什么时候删

只认守卫退休条款 ①:**探针读的那样东西已经不存在了**(对应的列 / 表 / 配置键已从 schema 或代码删除,或脚本本身已删)。那时连同登记项与 E2E 用例一起删。
**「所有已知实例都早就是 0 了」不是删除理由** —— 新拉起的自托管实例、从旧备份恢复出来的库,正是它要接住的对象。
jsonb 类探针在键被删之后不会抛错、只会恒为 0,不会自己喊;所以删配置键的那一批,要同批 grep 本登记表。

### 四格

- **幂等**:探针只读,重复跑是**合法**的;没有稳定键问题。告警重复由 `opsAlert` 既有节流吸收。
- **运营入口**:平台后台「服务状况」;自托管租户后台「服务状况」。不新增按钮 —— 执行动作仍在交接文档 §3 与 CI 手动工作流里,页面只指路。
- **失败信号**:① 探针自己抛错 →「判不了」提醒 + 任务黄灯 + 告警;② 巡检任务停跑 → 既有「定时任务超时」判据;③ 告警通道没配 → 既有「通道没配」提醒;④ 登记漏了 → 守卫 §3.8-1 红。**残留的静默路径**:探针判据本身写错(永远 0),见 §10。
- **消费方**:登记表的唯一消费方是 `probeOneTimeOps`,它的两个消费方是 `runtimeNoticesAll` 与 `one-time-ops-watch`。本单**无新配置项、无开关**。

## 4. 验收标准

- [ ] **远端首跑全 0**:上线后打开平台服务状况页,本次四条都不出提醒(它们已跑完);若出现别的条目,逐条核实是真漏跑还是误报,误报算本单缺陷。
- [ ] **没做 → 出现**:`betting_test` 上为每条登记项造「没做」形态,页面出提醒,文案里的数字、租户 slug、小节标题都对。
- [ ] **做完 → 消失**:每条有脚本的登记项,在 `betting_test` 上跑对应脚本的写入档后刷新页面,提醒消失;三条建索引的,照交接文档那段 SQL 建完后消失;`multi-action-rules` 把那条活动改成单个奖励后消失。
- [ ] **新库只黄该黄的**:全新 `db push` + `seed` 的库上,**只出现** `idx-chaintoken-payout` 一条(部分索引 Prisma 建不出,新库真的欠这一步),其余 13 条为 0。
- [ ] **判不了**:把一条探针改成必抛错,页面出「判不了」、巡检任务变黄、其余条目照常判。
- [ ] **顺序**:物化未做 + 分类合并未做时,物化提醒带「先做:分类合并」。
- [ ] **受众**:中心托管下租户后台服务状况页看不到任何一次性动作提醒;`DEPLOYMENT_MODE=instance` 下看得到。
- [ ] **告警**:配了告警通道时,有待做项 → 推一条;全部做完 → 下一轮推恢复。
- [ ] **写入闸**:`materialize-venues.ts --apply` 连一个名为 `neondb` 的库(测试环境造一个同名库,或把判据抽成纯函数喂库名)且不带 `--yes-production` → 拒绝,退出码 1。
- [ ] **隔离**:探针跨租户查询已登记 `crossTenantSweeps.ts`;提醒只出现在 §3.6 规定的视图。
- [ ] 三绿 + 服务状况页实机看一眼(平台侧、自托管租户侧各一次)。

## 5. 影响模块 / 改动点

**第一批(本单)**
- [ ] 数据模型:**无**。
- [ ] 服务:新增 `src/lib/oneTimeOpsSpec.ts`、`src/lib/oneTimeOps.ts`;`serviceHealth.ts` 的 `runtimeNoticesAll` 加一项(照 `secretNotices` 的包法:查库失败不让整页塌)。
- [ ] 定时任务:`scheduler.ts` `JOBS` 加 `one-time-ops-watch`(每小时);`jobAreas.ts` 登记 `upkeep`;`cronDegraded.ts` `DEGRADED_OF` 加谓词;`test/cronDegradedShape.test.ts` 两张表各加一行。
- [ ] 隔离:`crossTenantSweeps.ts` 按函数登记探针里的跨租户查询;若用裸 SQL(如查索引)且碰业务表,登记 `scripts/rawSqlTenantScopes.mjs`。
- [ ] 接口 / 后台 UI / 玩家 UI / 权限 / 导航:**无**(`ServicesClient` 已渲染提醒)。
- [ ] 脚本:`scripts/materialize-venues.ts:760` 写入闸判据。
- [ ] 测试:新增 `test/oneTimeOps.test.ts`;新增 `scripts/e2e-one-time-ops.ts`(自建一次性库,见 §8;进回归聚合器 + `dbScriptScopes` 测试库档 + 收尾档 —— 这一处要改 `dbScriptScopes.ts`,**提交前先确认那份文件别人的在途改动已落地**,否则只 add 自己那两行会做不到,要等)。
- [ ] 文档:`docs/handover-deployment.md` §3 开头加一段「做没做看服务状况页」+ §3 第 4 步那句「闸拦不住」改掉 + §5 加一行;`docs/modules.md`(新文件);`docs/product-architecture.md`(运维能力状态);`docs/CHANGELOG.md`;`.claude/rules/change-discipline.md` 不改。

**第二批(在途卡片 `86680378` 合入后)**
- [ ] `scripts/release-notes.mjs:245` 回填栏改为「做没做看服务状况页;页面上没有这条 = 本库已做完或不需要」。
- [ ] 同批改 `test/deployPipeline.test.ts:511`(合入后 `:546`)那条「发布后回填」断言:改钉新文案里指向服务状况页的那句,注释写明原判定为什么被推翻。

**第一批文档连带(补)**
- [ ] `docs/handover-deployment.md:337` 小节标题「上代码之前要跑两个脚本」与同节 `:343`「同一批里做」自相矛盾:标题改成与 `lottery-drawdate` 的 after-deploy 一致(年界那条仍可提前)。

## 6. 数据 / 隐私 / 合规

探针只数行数与租户 slug,不读、不回显玩家明细与密钥。不涉及 KYC / 地理。

## 7. 风险与回滚

- **页面变慢**:服务状况页每次打开现跑 14 条探针。多数是小表或 `pg_indexes`;§3.10 标了两条要扫大表(`roundno-backfill` 扫 `GameRound`、`payout-token-backfill` 无租户条件扫提现)。**实现时先在本机量**:单条超过 200ms 的,改成「存在即可」的 `LIMIT 1` 查询(提醒里数字写「至少 1」)。**页面一律现算,不读巡检任务的上一轮结果** —— 读上一轮的话「做完刷新即消失」与「两个出口调同一个探针」两条都不成立。
- **误报**:某条探针在正常库上 >0 → 常亮黄灯 → 整栏没人看。验收「新库不黄」+「远端首跑全 0」两条专门挡它。
- **回滚**:删掉 `runtimeNoticesAll` 那一项与 `JOBS` 那一条即可,不涉及数据。
- **规模**:约 2 个工作日。大头不在机制(纯层 + IO 层 + 接线约半天),在 E2E:14 条各要造一份「没做」的旧形态夹具(旧分类行、旧 `gamePlane` 返水结构、缺字段的提现单、被删的索引……),再各跑一次对应脚本看它归零。

## 8. 测试要点

- 单测:§3.8 五条;判定口径喂真实形状跑,不 grep 源码。
- E2E(`betting_test`,自建租户、跑完删):每条登记项「造没做 → >0」「新租户 → 0」「跑脚本(或建索引 / 改活动)→ 0」。**第三步是探针与脚本口径一致的唯一机器保证** —— 探针照抄脚本条件,抄漂了就在这一步红。另加一条「探针抛错 → 判不了、其余照常」。
  - ⚠️ **整套 E2E 在它自己建的一次性库上跑**(库名形如 `betting_test_oneops_<时间戳>`,含 `betting_test` 故测试库闸放行;开头 `db push`,成功与异常两条出口都 `DROP DATABASE`)。理由两条:三条建索引的探针要删 / 建真索引;`pp-retire-cleanup.ts` 与 `merge-legacy-categories-2026-09-13.ts` **按全库生效、没有租户参数**,在共享 `betting_test` 上跑会删掉别的会话的夹具。先例:盘点单验合并脚本用的 `betting_test_catmerge`。
- 证伪:逐条拆探针 / 拆登记 / 拆接线,确认红且错误文案点名被拆项(纪律 ②ᵉ),在独立 worktree 做。

## 9. 定稿前自查

- [ ] 正确性 / 资损:本单不动钱;写入闸只收紧。
- [ ] 与既有重叠:提醒走唯一产出口、告警走唯一出口、「怎么做」只指 §3,未造第二套。
- [ ] 改动点连带:§5 已对真实文件核过(`serviceHealth.ts:417-421/559` · `scheduler.ts:534` · `cronDegraded.ts:546` · `jobAreas.ts:107` · `materialize-venues.ts:760`)。
- [ ] 边界 / 失败 / 权限 / 隔离:判不了 ≠ 0;受众沿用既有口径;跨租户查询已列登记。

## 10. 接受的风险

| 提出的问题 | 为什么不解决 | 什么条件下回来处理 |
|---|---|---|
| 「部署前必须做」的动作只能在部署后才被发现(物化那类,最坏会有一个巡检周期到下次打开页面之间的零计提)| PO 定不装发布门禁;门禁只覆盖 Fly 一条路径,自托管实例不走它 | 同一形态(部署前该做的漏做)再出现一次 |
| 探针判据本身写错、永远返回 0 | E2E 为每条造「没做」形态已覆盖写入时的正确性;之后库结构变了探针没跟着改,只能靠守卫 §3.8-2 与盘点 | 出现一次「探针说做完了、实际没做」 |
| 库外动作仍然零信号 | 库里没有可查的痕迹;硬造一个「已完成」标记就是 PO 否掉的执行记录 | 某条库外动作漏做造成事故 |
| 合法挂着的待做项(等运营逐条改的停发活动、新实例还没建的出款代币约束)每 6 小时推一次告警,一天 4 次 | 沿用告警出口全站统一的 warn 档重发间隔(`opsAlertSpec.ts:56-59`);单为这一条改节流就是第二套口径。重发本身也是压力 —— 这些项确实该做 | 有人因为它把告警群静音 |
| 手工建索引类的新动作没有守卫逼着登记 | 它们不是脚本,`PROD_OK_DB_SCRIPTS` 覆盖不到;靠交接文档写法与盘点 | 漏建一次 |
| 回填栏在第二批之前仍在(两处都像在问「做没做」)| 避开在途卡片,PO 定晚一步 | 在途卡片合入 |
| 物化只判返水那一半,打码没搬(老配置里非满额的档全跳回 100%)不出信号 | 打码那一半在两种正常库上会常亮(见 §3.10 不登记表),常亮等于整栏没人看。代价:只配了打码没配返水的租户漏物化时零信号 | 打码有了不误报的判据,或实撞一次 |
| 补注单号只探自研线,三方与六合彩线漏补不出信号 | 那两条线的锚要在 SQL 里复刻拼法,复刻就会漂;脚本三条线一次跑完,自研线补齐基本等于跑过 | 脚本中途失败在三方线上的情况出现一次 |
| 出款代币回填只数在途单,已结单缺字段不出信号 | 已结单缺字段不卡任何流程;全数的话登记表下架的币会让它永远 > 0 | 中心侧核对因此报错一次 |
| 「提现必须支付密码」回填不登记 | 运营关掉是合法选择,探针分不出 | 出现「运营以为开着其实没回填」的实例 |
| 中心托管下租户看不到「自己租户没物化」 | 执行动作在平台手里,租户看了也做不了;沿用运行期提醒的受众口径 | 租户侧有了自助执行入口 |
