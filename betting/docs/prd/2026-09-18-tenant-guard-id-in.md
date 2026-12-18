# PRD · 租户作用域守卫:「一组 id」不再算按行收敛 + 登记表钉到具体那一句

## 元信息
- 编号/日期:2026-09-18
- 提出人 / 负责人:PO(2026-09-18 在盘点报告的三选一里选「甲」)/ 执行会话 `claude/youthful-shirley-0b1da2`
- 定稿日期:2026-09-18(PO 当日批,登记粒度选 A:一句查询一条登记)
- **推翻**:战役「三方游戏修复」裁决 **D-263** 里「`id: { in: [...] }` 算按行收敛」那半句(`docs/campaigns/2026-09-15-三方游戏修复/plan.md` 第 118 行)。D-263 的另一半「范围 / 否定操作符不算」保持。**实现批同批在 D-263 那一行尾加指针指回本文件。**
- 依据:`docs/inventory/audit-2026-09-18-prisma-id-in.md`(以下简称「盘点」,已冻结)
- 关联模块:`test/tenantScopeGuard.test.ts` · `src/lib/crossTenantSweeps.ts` · 盘点列出的 12 个业务文件(§5)

**档位:C**。理由:跨三层(守卫 / 登记表 / 业务查询),其中三处在资金路径上,并且要改规则原文。

## -1. 开工前六问

| # | 问什么 | 答复 |
|---|---|---|
| 1 | **范围** | PO 定:① 收窄口径并处理盘点里会红的 18 条 + 被登记盖住的 1 条;② **顺带修**登记表挂在局部变量名上的问题(存量 63 条里有 10 条;修法比提问时多两样,见表下两段);③ **顺带放宽**守卫认数据库连接变量名的正则(`simulationPrisma`);④ **删掉**零调用方的 `listProviderRounds` |
| 2 | **归属** | 不适用:没有菜单、页面或配置项 |
| 3 | **口径** | 执行会话定:8 个放行键一视同仁,只认**单个值的等值条件**。与裸 SQL 扫描器(`eac3923e`)同一口径 |
| 4 | **与既有冲突** | 推翻 D-263 的一半,PO 已选。收窄之后两条路(Prisma / 裸 SQL)口径一致,不再「一条严一条松」 |
| 5 | **真金** | 执行会话定:资金路径上的 3 处只在查询条件里加一个租户键。它们的 id 都来自同一函数里已按同一租户筛过的查询,所以行为不变;不新增开关,不改任何拦截 |
| 6 | **存量** | 不碰任何数据行 |

⚠️ **第 1 问第 ② 项的修法比提问时说的多两样,请过目**:提问时我说的是「守卫改成取所在函数名、10 条存量登记同步改名」。写 PRD 时核实发现,**只改成函数名修不掉盘点里那个被盖住的案例**:`cryptogameRecon.ts` 的重试查询(第 338 行)和那条登记原本针对的查询(第 346 行)**在同一个函数 `sweepOrphanBets` 里、查的是同一张表**,按函数名匹配照样一条登记盖两句。真正的修法是**每条登记钉到具体那一句查询**(§3.2)。函数名仍然改,但降为给人看的定位信息,不再参与匹配。

第二样是审核时查出来的:**存量里已经有 12 条登记各自盖着 2~4 句查询,一共多出 18 句**(守卫此刻报 81 句违规,只挂在 63 条登记上;例:`chainWatcher.ts` 第 406–409 行 4 句共用一条,`lottery.ts` 第 1563/1580/1604/1609 行 4 句共用一条)。钉到具体那一句之后,这 18 句要各自拆出一条登记,登记表从 63 条变成 **87 条**(63 + 拆出 18 + 新增 6)。同一函数里的兄弟查询理由相同时可以共用一个理由常量(`ONE_TIME_OPS_REASON` 是先例),不必逐条抄。

## 0. 关联与复用

| 已有模块 / 规则 | 关系 | 说明 |
|---|---|---|
| `test/tenantScopeGuard.test.ts` 的 `isRowScoped` | 修改 | 删掉 `{ in: … }` 那一支;`RANGE_OR_NEGATE` 随之无人用,一起删 |
| 同一文件的调用点正则 `(?:prisma|tx|db|base)` | 修改 | 加 `Prisma`,让 `simulationPrisma` 进扫描面 |
| 同一文件的「符号」推导(往上最近一行 `function X` / `const X = … =>`) | 修改 | 改成**包住这句查询的最内层具名函数**(按花括号配对),只做定位用 |
| `src/lib/crossTenantSweeps.ts` 登记表 | 扩展 | 每条加必填字段 `anchor`;匹配改为「文件 + 模型 + 这句查询的原文里含 `anchor`」 |
| 裸 SQL 登记表 `scripts/rawSqlTenantScopes.mjs` | 复用口径 | 那边的登记已经要写「闸的原文片段」、按语句正文定位。本单让 Prisma 这边也按原文钉,**不合并两张表**(`crossTenantSweeps.ts` 头注释写过为什么不并) |
| 盘点里的 12 处业务查询 | 修改 | 只加租户条件,见 §5 |
| `.claude/rules/multi-tenant-isolation.md`「三条接受的口子 ②」 | 修改原文 | 原文见 §5.4,**要 PO 过目** |

## 1. 背景与问题

守卫把 `id: { in: [...] }` 这类「一组 id」当成「只查特定几行」放行。一组 id 可能是调用方传进来的,完全可能跨租户;而裸 SQL 那条路刚因为同一形态被证伪(六合彩结算 D-290 ③)而收窄。盘点确认存量 19 处**今天都安全**,但以后新写的「拿一组外来 id 去查、忘了带租户」守卫不会报。

盘点顺带查出登记表的一个缺陷:登记按「文件 + 符号 + 模型」匹配,而符号有时是局部变量名,于是一条登记会**静默盖住**同段里另一句查询。

## 2. 目标与非目标

**目标**
1. 带租户列的表上,where 里「一组 id」不再能让查询免于租户检查。
2. 每条跨租户登记只豁免它写明的那一句查询;那句查询改了或删了,登记会红。
3. 盘点里的 19 处全部处理完:12 处补租户条件,6 处登记,1 处删除;存量里一条盖多句的 18 句各自拆出登记。
4. 守卫的扫描面把 `simulationPrisma` 也算进去。

**非目标(明确不做)**
- 不管按单个 id 取别人数据那一类风险(IDOR):等值 `id: x` 仍然放行,那一类由「先查归属再决定」的写法管。
- 不扩扫描面到 `scripts/`。
- 不改裸 SQL 扫描器,不合并两张登记表。
- 不追 where 写在变量里的查询。那一类今天已经不会被「一组 id」放行,盘点 §2.3 核过。
- 不改任何业务行为、数据或配置。

## 3. 功能与规则

### 3.1 按行收敛的新口径

放行键(`id` / `userId` / `journalEntryId` / `notificationId` / `readerId` / `operatorId` / `referredById` / `roleId`)的某一次出现,**只有值不以 `{` 开头**(字面量、标识符、成员表达式、函数调用、简写属性)才算按行收敛。`{ in: … }`、`{ equals: … }` 以及一切对象形态都不算。

`{ equals: x }` 语义上也是等值,但全仓零使用;为它加一支等于为不存在的写法开口子,所以不认。

### 3.2 登记表钉到具体那一句

- `CrossTenantSweep` 加必填字段 `anchor: string`:**这句查询原文里的一段**。取原文时剥掉注释,并把连续空白压成一个空格(与守卫解析 where 用同一套 `stripComments`)。原文范围从 `prisma.<model>.<op>(` 到配对的右括号。
- 匹配:文件相同 · 模型相同 · 查询原文包含 `anchor`。`symbol` **不再参与匹配**。
- 三条自检,每条都各自会红:
  1. 每条登记的 `anchor` 在该文件、该模型的违规查询里**恰好命中一处**。0 处是死登记;≥2 处说明一条登记同时豁免了多句,要把 anchor 写得更具体。反方向同样要求:每句违规查询**恰好被一条登记命中**,也就是登记与违规查询一一对应、条数相等。
  2. 每条登记的 `symbol` 必须是真实存在的函数或方法定义。局部变量名不再能通过。
  3. 保留原有的「理由 ≥ 12 字」「文件存在」两条。
- 现有 63 条登记全部补上 `anchor`;一条盖多句的拆开(多出 18 条);再加 §5.3 的 6 条,合计 87 条。
- `symbol` 按 §3.3 重算。至少 12 条会变:10 条挂在局部变量名上,另有 2 条(`has`、`note`)名字是真函数,但查询并不在它里面,重算后分别是 `GET` / `runLotteryTick`。**以实现时算出来的为准**,回报里列出全部变动。

### 3.3 符号(定位用)的新推导

符号取**包住这句查询的最内层具名函数**:函数声明、`const X = (async) (…) =>`、`const X = (async) function`、对象或类的方法 `(async) X(…) {`、属性箭头 `X: (async) (…) =>`。按花括号配对判定范围,不再用「往上最近一行」。

符号只出现在违规报错和登记的 `symbol` 字段里,用来让人找到这句查询。像调度器里 `async run(now) {` 这种会得到 `run`,重名无妨,因为匹配靠 `anchor`。

### 3.4 必填四格

- **幂等**:不适用。改的是守卫与查询条件;其中两处是 `deleteMany`(`acquisition.ts:94`、`gameVendors.ts:169`),删的是同一函数刚圈定的那批 id,加一个租户键不改变「重跑一次删 0 行」。3 条资金路径只多一个查询条件,幂等锚不变。
- **运营入口**:不适用。无运营可见能力。
- **失败信号**:守卫的报错要说清是哪一种:「没有租户条件」「登记的 anchor 命中 0 处」「命中多处」「符号不是函数」。报错带文件、行号、所在函数、模型。
- **消费方**:新字段 `anchor` 的唯一读方是 `tenantScopeGuard.test.ts`(`isRegisteredSweep` 同步改签名)。另外三份测试(`providerReconcile` / `elitehubzBetdata` / `promoBoostWiring`)只读 `file` / `symbol` / `reason`,它们引用的都是真实函数名,不受影响。

## 4. 验收标准

**守卫口径(逐条证伪,每条都要看到报错点名被拆掉的那一项,只看退出码不算)**
- [ ] 证伪 ①:把盘点 C 档任一处新加的租户条件删掉 → 守卫红,点名该行
- [ ] 证伪 ②:在任一 lib 文件里新加一句 `prisma.user.findMany({ where: { id: { in: ids } } })` → 红
- [ ] 证伪 ③:在 `sweepOrphanBets` 里复制一句 `providerTransaction.findMany`(同函数、同模型)→ 红(复现盘点 D3 那种被盖住的形态)
- [ ] 证伪 ④:改掉某条登记对应查询里 anchor 那段原文 → 红,报「anchor 命中 0 处」
- [ ] 证伪 ⑤:把某条登记的 `symbol` 改成局部变量名 → 红
- [ ] 证伪 ⑥:删掉 `promoDryRun.ts` 那 3 处中任一处的 `tenantId` → 红
- [ ] 证伪 ⑦:把 `isRowScoped` 的 `in` 支加回去 → 守卫内置的口径断言红(守卫里加一段直接喂字符串的自测:`{ id: { in: ids } }` 必须判为「不按行收敛」,`{ id: x }` 必须判为「按行收敛」)
- [ ] 前置断言:文件数 / 模型数 / 调用点数下限照旧;另加「`promoDryRun.ts` 那 3 处在扫描面里」一条

**业务查询(只加条件,行为不变)**
- [ ] 12 处都补了租户条件,盘点 §5 清单逐条对上
- [ ] 资金路径 3 处(`recordWagering` · `voidGrantsForReversedDeposit` · `unanchoredDayTotalCents`)的 E2E 跑绿:`scripts/e2e-wager-venue.ts` · `scripts/e2e-refund-wagering.ts` · `scripts/e2e-elitehubz.ts` · `scripts/e2e-thirdparty-ops.ts`(实现批先 grep 确认每条确实走到了对应函数,走不到的在回报里写明,不硬凑)
- [ ] 隔离:以上 E2E 若有双租户夹具,核对不串

**收尾**
- [ ] 三绿:typecheck / 全量单测 / docs:check
- [ ] `listProviderRounds` 与 `ProviderRoundRow` 删掉后,`src/` 与 `test/` 零引用(已冻结的 `docs/` 历史文件不计;`groupProviderRounds` 还有 `supportDataShape.ts` 在用,**保留**)
- [ ] 无玩家或后台可见面,不需要实机(守卫与查询条件,没有渲染层)

## 4.5 新增机制清单

| 机制 | 服务产品还是开发过程 | 目标产品里谁用 | 不做会怎样 |
|---|---|---|---|
| 登记字段 `anchor`(登记表 63 → 87 条) | 开发过程(隔离守卫) | 写跨租户任务的开发者;事故时查「这句为什么能跨租户」的人 | 一条登记继续能静默豁免同段里的其它查询。盘点 D3 就是这样:一句孤儿退款查询被写给另一句的登记盖住,收窄守卫后它也不会红。存量里已有 18 句处于同一状态 |

## 5. 影响模块 / 改动点

### 5.1 守卫与登记表

| 文件 | 改动 |
|---|---|
| `test/tenantScopeGuard.test.ts` | `isRowScoped` 删 `in` 支,删 `RANGE_OR_NEGATE`;调用点正则加 `Prisma`;符号改成按花括号取最内层具名函数;匹配改用 `anchor`;加 §3.2 三条自检、§4 证伪 ⑦ 的口径自测、`promoDryRun` 前置断言;头注释「还接受了什么 ①」改写,D-263 那段注释带「勘误」字样改写(纪律 ②ʸ);第 174 行拿 `listProviderRounds` 举的例子换掉 |
| `src/lib/crossTenantSweeps.ts` | 接口加 `anchor`;63 条补 anchor;一条盖多句的拆出 18 条;symbol 按 §3.3 重算(至少 12 条变);新增 6 条(见 5.3),合计 87 条;`isRegisteredSweep` 改签名(收查询原文);头注释「按函数登记」那段改成「按原文片段钉到那一句」 |

### 5.2 补租户条件(12 处,行号按 `e292d573`)

| # | 位置 | 加什么 | 资金路径 |
|---|---|---|---|
| 1 | `src/app/api/admin/bonus-grants/route.ts:107` | `...tenantFilter` | |
| 2 | `src/lib/acquisition.ts:94` | `tenantId` | |
| 3 | `src/lib/agentReset.ts:276` | `tenantId` | |
| 4 | `src/lib/analyticsQuery.ts:361` | `tenantId: args.tenantId` | |
| 5 | `src/lib/bonus.ts:285` | `tenantId: args.tenantId` | ✔ |
| 6 | `src/lib/bonus.ts:480` | `tenantId: args.tenantId` | ✔ |
| 7 | `src/lib/bonus.ts:562` | `tenantId` | |
| 8 | `src/lib/gameVendors.ts:169` | `tenantId`(可为 null,与上游同值) | |
| 9 | `src/lib/tenantDashboard.ts:331` | `tenantId` | |
| 10 | `src/lib/unanchoredCredit.ts:75` | `tenantId: ctx.tenantId` | ✔ |
| 11 | `src/lib/pendingRounds.ts:213`(`labelsFor`) | `tenantId: { in: tenantIds }` | |
| 12 | `src/lib/risk.ts:784`(`usernamesOf`) | 加参数 `tenantId`,三个调用点(第 799 / 847 / 908 行)各传手上的租户 id | |

### 5.3 登记(6 条)与删除(1 处)

| 位置 | 处理 | 理由要点 |
|---|---|---|
| `src/lib/analyticsArchive.ts:202` | 登记 | 全平台归档:删自己本批读出且已聚合的行 |
| `src/lib/llm/archive.ts:103` | 登记 | 同上(LLM 用量) |
| `src/lib/llm/trace.ts:76` | 登记 | 同上(LLM 留痕) |
| `src/lib/cryptogameOrders.ts:301` | 登记 | 拿我方玩家行反查注单属于哪个租户,不信对方传的租户 |
| `src/lib/elitehubzOrders.ts:260` | 登记 | 同上(`test/elitehubzBetdata.test.ts:168` 要求本文件每条理由 > 30 字) |
| `src/lib/cryptogameRecon.ts:338` | 登记(拆出来单列) | 孤儿扫描重试名单,只有本任务自己写;退款用行自己的租户 |
| `src/lib/providerGames.ts:200–` | **删除** `listProviderRounds` 与 `ProviderRoundRow`;删 `test/providerRounds.test.ts` 里钉它接线的 T04 ⑤ 那条;`src/lib/providerRoundsSpec.ts:4` 那句点名它的注释同步改 | 守卫退休条款 ①:它断的函数已不存在。自 `bb574701` 起零调用方 |

新登记的理由都要回答 `crossTenantSweeps.ts` 头注释的三问(是不是定时任务 · 结果会不会只给某个租户看 · 会不会出现在租户页面上)。

### 5.4 规则原文(要 PO 过目)

`.claude/rules/multi-tenant-isolation.md`「三条接受的口子」第 ② 条:

> **改前**:② 按行收敛的查询(where 里有 `id`/`userId`)不判 —— 那是另一类风险(IDOR),由「先查归属再决定」的写法管;
>
> **改后**:② 按行收敛的查询不判 —— **只认单个值的等值条件**(`id: x` / `userId: x` 这类);`{ in: [...] }` 一组值**不算**,因为那一组可能是调用方传进来的、跨租户的(2026-09-18 起,与裸 SQL 扫描同一口径,PRD `2026-09-18-tenant-guard-id-in`)。单个 id 的风险是另一类(IDOR),由「先查归属再决定」的写法管;

同文件「常驻守卫」那段关于 `crossTenantSweeps.ts` 的描述,追加一句:

> 每条登记用 `anchor`(查询原文里的一段)钉到**具体那一句**:同一函数里再加一句同表查询不会白捡豁免,那一句改了登记也会红。

### 5.5 文档回写

| 文件 | 回写 |
|---|---|
| `docs/campaigns/2026-09-15-三方游戏修复/plan.md` D-263 行 | 行尾加指针:「`in` 那半句已被 `docs/prd/2026-09-18-tenant-guard-id-in.md` 推翻」 |
| `docs/CHANGELOG.md` | 一条(收件区) |
| `docs/modules.md` | 不改:已 grep,没有提到 `listProviderRounds` |
| `docs/flows.md` | 不改:账本副作用无变化 |

### 5.6 change-map 连带

- 删函数:`docs:check` 的 lib 清单只数文件,`providerGames.ts` 还在,不受影响。
- `isRegisteredSweep` 改签名:唯一调用方在 `tenantScopeGuard.test.ts`,已 grep 过。
- 改规则原文:至少 B 档,原文见 §5.4,PO 过目。
