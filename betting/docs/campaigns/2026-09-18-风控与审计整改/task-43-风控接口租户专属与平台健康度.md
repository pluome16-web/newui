# T43(含 T51b)· 风控接口收成租户专属 · 平台「服务状况」页加各租户风控健康度 · 拆单测试补一条真实拒绝断言

> 战役「风控与审计整改」批 4 的 B 级任务(D-358 收窄;D-372 验证分档 **T2 档**:B 档、不动钱、不动认证的单层功能;**隔离那一半是必做**)。派单模式:自动(D-373)。模型 Sonnet 5。**T43 与 T51b 合成一张单**(都碰风控;T51b 只改一个测试脚本里的一条断言)。受战役附加约束 3 管。
> 来源:计划表 T43(决定 8:**平台看不看租户风控 → 只看健康度;风控接口收成租户专属**);T51b = D-369 记的待补测试。**PRD 免**(B 档)。依赖:批 2(风险案件模型)已合。

## 1. 背景(业务语言)

- **隔离**:风控告警是租户自己的运营数据(谁被判高风险、谁被冻结),平台超管不该能跨租户翻它。现在 `src/app/api/admin/risk/**` 的接口用 `adminScope('risk.view')`,平台账号会拿到「全租户」视图(`tenantFilter` 对平台放开)—— 决定 8 要求收成**租户专属**(平台调用被拒)。这是隔离面,先读 `.claude/rules/multi-tenant-isolation.md`。
- **平台只看健康度**:平台侧现有「服务状况」页(`src/app/platform/services/page.tsx`)是平台运维看各类进程 / 定时任务是否正常的地方。在里面**加一块**「风控健康度」:各租户未结高危案件数、超时数,以及「风控巡检」定时任务在不在跑 —— 让平台知道「某租户的风控没人处理 / 巡检停了」而不看具体案件。**不新增页面**(D-358)。

## 2. 范围

### T43 · 隔离(必做)
1. 盘点 `src/app/api/admin/risk/**/route.ts` 下**每一个**导出的 handler(GET / POST / PATCH …,含子路由如 `open-count`、`scan`):**全部**改成租户专属 —— 用仓库里已有的写法 `adminScope('risk.view', { tenantOnly: true })`(先看 `src/lib/adminScope.ts` 里 `tenantOnly` 的语义与先例,如 `src/app/api/admin/rounds/export/route.ts`):平台账号调用得到明确的拒绝(人话,不 500),租户账号行为不变(仍只看 / 处理本租户的)。PATCH 里原有的 `isPlatform` 跨租户放行分支随之去掉(**先读清楚它在保护什么再动**,回报里写「原来平台能做什么、现在不能」)。
2. **守卫**(每个 handler 各钉一条,纪律 ②⁷:合并成「至少一处」的话删掉一个照样绿):`api/admin/risk/**` 下每个导出的 HTTP 方法都必须走 `tenantOnly`;写法照 `test/tenantScopeGuard.test.ts` / 既有 `route` 扫描守卫的先例,用 `regionFrom` 切函数体,**锚点丢了要炸**(纪律 ②ᵃ),并断言扫到的 handler 个数下限(防扫描面塌了空转);**两个方向都要断**:拿掉一个 `tenantOnly` 必红 · 正常样例必绿。
3. 顶栏「风控待处理 N」读的 `open-count`(批 0 T04 建的)是**租户侧**的数,平台侧顶栏若也读它,要核对收成租户专属后平台顶栏不会因此报错 / 显示异常(平台账号应显示为没有该待办项或不显示;先看 `AdminShell` / 待办条 `TODOS` 里这一项的权限与作用域写法,**平台侧没有风控待办就该不出现**,不是显示 0)。

### T43 · 平台健康度
4. **数据(纯层 + 一次分组查询,不逐租户循环)**:新增纯层函数(如 `src/lib/riskHealthSpec.ts`,无 IO,有单测)+ 读侧(如 `src/lib/riskHealth.ts`):**一次** `groupBy` / 聚合按租户取:未结(`status = 'OPEN'`)且严重度 HIGH 的案件数;**超时数** = 未结案件里等待时间超过阈值的条数。**口径(我选的,PO 可改;写成纯层里一个具名常量,不做成配置项)**:等待时间 = `now − createdAt`,与 T24 告警页「待处理按等待最久在前」同口径;阈值 **24 小时**(`RISK_TIMEOUT_HOURS = 24`);不区分严重度。决定 7 明确「先不催,只进顶栏待办」——所以超时**只在平台健康度里显示计数,不催办、不通知、不改租户侧任何行为**。
   - **只读案件计数,不读案件内容**(平台只看健康度:不出玩家名 / 类型 / 详情);作用域:这是**平台侧**读侧,显式按 `isPlatform` 才可调,租户侧页面不渲染它。这条查询是跨租户全局聚合,**要登记进 `src/lib/crossTenantSweeps.ts`**(先读它的登记规则:带 `anchor`、写清理由,否则 `tenantScopeGuard` 会红;**别用注释豁免**)。
   - 只列「有未结案件」的租户(其余不占行),按「未结高危数降序、超时数降序」;附一行合计。租户很多时也不会拖慢页面(一次聚合)。
5. **展示**:在 `src/app/platform/services/page.tsx`(先读现状:它怎么渲染各块、怎么读定时任务状态)加一块「风控健康度」:一张小表(租户名 · 未结高危 · 超时)+ 一行「风控巡检」的运行状态。**「风控巡检」的状态复用该页已有的定时任务状态**(`src/lib/scheduler.ts` 里有名为「风控巡检」的任务,服务状况页的定时任务清单里已经会显示它 —— 不另写一套判定;这里只是把它在这一块里再点名一次或链到同页那一行,以你读到的现状为准,回报里写「我怎么接的、为什么」)。空态(没有任何租户有未结案件)要有一句人话(「没有租户有未结风控案件」),不写裸「暂无数据」。表格照后台规范(每列 `width` 取档位、`scroll.x` = 列宽之和、行高一致、金额 / 时间走共享外壳)。
6. **降级判据**:服务状况页有「该黄的黄 · 正常的不许黄」的口径(`test/cronDegraded.test.ts` 与 `cronDegraded.ts`)。**本单不新增黄灯判据**(超时数只显示、不触发降级),避免「一页里永远黄着一行」把真信号埋掉(admin-design / change-discipline 的判据);在回报里写明这一选择。

### T51b · 拆单测试补一条真实拒绝断言
7. `scripts/e2e-split-withdrawal.ts`:T52 只用「单笔上限拒绝」构造了「被拒的尝试不留提现单、不计入拆单笔数」的同形断言。现在冷静期(T53)与黑名单(T51)都已合入:补**两条**用真实闸构造的断言 —— ① 玩家向一个**未过冷静期的新地址**提现被拒(冷静期)后,再成功 4 笔(到已认可地址)**仍不命中拆单**(第 5 笔才命中);② 同样用**黑名单地址**被拒的尝试不计入。期望值写成字面(第 4 笔不命中 / 第 5 笔命中),不 import 产品判定函数算期望。**只改这一个脚本**;先读 T53 / T51 的 E2E(`scripts/e2e-withdrawal-address-cooldown.ts`、`scripts/e2e-withdrawal-address-block.ts`)里怎么构造冷静期 / 黑名单拒绝,照抄手法;夹具租户显式配置要与 T52 现有夹具兼容(该脚本目前为让提现不被冷静期先拒,显式写了 `addressCooldownHours: 0` —— 补这两条时需要**让冷静期在那两条用例里生效**:用另一个租户 / 另一个夹具组,别改坏原有用例)。

### 明确不做
- 不催办 / 不通知 / 不改租户侧风控行为 · 不新增页面 · 不新增黄灯降级判据 · 不改 `risk.ts` 判定 · 不改 schema / 权限 · 不搬租户侧告警页 · 「风控策略」总览页(T41)不在本单。

## 3. 交付物与取证

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 隔离 / 风控逻辑 → `docs/flows.md`(风控一节)· `docs/product-architecture.md` | ✅ 各补一两句(风控接口租户专属 · 平台只看健康度);**`flows.md` 现在 283 KiB,只加一两句,别写长**(超 300 KiB 守卫红) | |
| 新增模块 → `docs/modules.md` | ✅ 由 `npm run docs:sync` 重生成 AUTO 块 + 若有手写模块行则补 | 别手写计数 |
| 已实现功能 → `docs/features.gen.py` 的 `ROWS` | ✅ **只改 `features.gen.py`,不要跑 `npm run features`、不要提交 `features.xlsx`**(指挥官合并后统一重生成) | |
| 新增 / 改后台页面 → 后台实机验收 | ✅ 见第 4 节 | |
| 隔离规则 `.claude/rules/multi-tenant-isolation.md` | ❌ | 规则文本不动(要动要 PO 过目);若新登记 `crossTenantSweeps` 需要说明,写在登记的理由里 |
| schema / 玩家侧口径 / 部署 | ❌ | 无 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(以你开工时的 master 为准)

```
$ ls -R src/app/api/admin/risk                                            ← 所有风控接口
$ grep -rn "adminScope('risk" src --include='*.ts' --include='*.tsx'       ← 风控相关的 scope 写法
$ sed -n 1,80p src/lib/adminScope.ts                                       ← tenantOnly 的语义
$ sed -n 1,60p src/lib/crossTenantSweeps.ts                                ← 跨租户聚合的登记规则
$ sed -n 1,80p src/app/platform/services/page.tsx                          ← 服务状况页现状
$ grep -n "风控巡检" -B3 -A12 src/lib/scheduler.ts | head -40
```

## 4. 完成判据(T2 档)

### 先证明测量工具是对的
- 开工先跑基线 `npm test`,记 `# tests` / `# fail`(应 0 红);回报给新旧总数并解释差值(新增测试条数逐个列出)。
- 健康度纯层用例**必须能显出差异**(纪律 ②⁶):未结 vs 已处理、HIGH vs 中低、等待 23 小时 59 分 vs 24 小时 1 分(阈值边界),各一组喂真实数据形状;「每个风控 handler 都走 tenantOnly」守卫**两个方向都要断**。

### 行为
1. `api/admin/risk/**` 每个 handler:平台账号 → 拒绝(不 500);租户账号 → 行为不变;用**真实路由调用**验证(用例:自建平台操作员与租户操作员各调一次,不只 grep 源码)。
2. 平台顶栏在收成租户专属后不因风控待办报错 / 显示异常(实机看一眼平台后台顶栏)。
3. 「风控健康度」块:纯层单测 + 一次聚合查询(没有 N+1,回报里贴查询次数依据);`crossTenantSweeps` 已登记且 `tenantScopeGuard` 绿;平台账号能看、租户账号不渲染该块。
4. T51b:两条新断言在你的提交上 `EXIT=0`;**证伪**:把 T53 冷静期闸临时拿掉 → 断言 ① 必须红(否则说明它没走到冷静期拒绝,纪律 ②⁶);把黑名单闸临时拿掉 → 断言 ② 必须红;恢复按备份。
5. **后台页实机(本档唯一要看浏览器的一处)**:平台「服务状况」页 1350 与 1920 各量一份 —— 新块的列宽 · `scroll.x` · 行高 · 空态与有数据两种态(在 `betting_test` 自建两个租户造未结案件,跑完删净)· 控制台零报错(`next dev` 上看,端口 **3110–3119**);造后台操作员夹具时**记得设 `twoFactorEnabled`**,否则被 T36 的超管强制两步验证拦成红屏。
6. 既有守卫全绿(尤其批 2 的风险案件守卫、`test/cronDegraded.test.ts`、`test/adminDesign.test.ts`、`tenantScopeGuard`),改锚只随形状改、意图不变。

### 证伪(2 份 + T51b 的 2 份,各留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`;顺序跑,证伪期间不起构建)
- **F1** 把某一个风控 handler 的 `tenantOnly: true` 拿掉 → 守卫红并点名该 handler(文件 + 方法)。
- **F2** 健康度纯层把「未结」条件去掉(把已处理的也数进去)或把阈值判定 `>` 写成 `>=` → 单测红并点名。
- **F3 / F4**(T51b 见上第 4 条)冷静期闸 / 黑名单闸拿掉各一份。
- 每份核错误文案点名的正是你拆的那一项(纪律 ②ᵉ)。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(各占一次命令调用,不直接调 tsc / tsx;**提交前**先跑一次全量,并自查 `tenantScopeGuard` / `docFacts` / `clientBundleSafety` / `scaleGuard` 会不会被你的改动碰到)。T51b 的 E2E 是进程内直调、库址显式喂环境变量(`tsx` 不读 `.env`)。实机自起 `PLATFORM_ADMIN_HOST= npx next dev -p <端口>`,**收尾只杀你自己起的进程**(记 PID 或按自己端口 `lsof -ti tcp:<端口>`),**禁止 `pkill -f next-server` / `pkill node`**;夹具用完清掉并回查残留。
- `npm run typecheck` 若红,先核是不是主树 Prisma 客户端过期(台账 L-156)—— 用「退回基线复跑、错误清单 diff」证明既有。

## 5. 文件触碰面

- 写:`src/app/api/admin/risk/**/route.ts`(仅 scope 写法)· 风控健康度纯层与读侧(新,`src/lib/riskHealthSpec.ts` · `src/lib/riskHealth.ts`)· `src/lib/crossTenantSweeps.ts`(仅新增一条带 anchor 的登记)· `src/app/platform/services/page.tsx`(与它渲染的新块组件,新)· 顶栏待办条里风控项的作用域写法(仅在需要时,先读)· `scripts/e2e-split-withdrawal.ts`(仅 T51b 两条断言与其夹具组)· 相关测试 · 第 3 节文档 · `docs/campaigns/2026-09-18-风控与审计整改/verify/t43/`
- **不碰**:`prisma/` · `src/lib/risk.ts` 判定 · 租户侧告警页 · 提现 / 审批 / 审计业务文件 · `.claude/rules/` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `docs/prd/`。
- **敏感目录**:`src/lib/` 有本地 `CLAUDE.md`,先读。**凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并写明。

## 6. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `.`;不认识的路径不碰;别人在途的文件一个都不许动(含 `git stash`)。
- 读 `.claude/rules/multi-tenant-isolation.md`(这张单的核心)· `change-discipline.md`(守卫恒真 / 至少一处 ≠ 每一处 / 走到那一行 / 证伪红了也要看为什么 / 降级判据「正常的不许黄」)· `admin-design.md`。
- 后台文案不写 markdown 记号、不指方位词;业务拒绝抛 `DomainError` 子类;不引入浮点;跨租户聚合只能经登记(`crossTenantSweeps`),**别用注释豁免**。
- 临时文件与证伪备份**不要放进 worktree 的扫描面**;文档里不要手写计数(`docFacts` 会红);判绿只认 `; echo EXIT=$?`,不加 `head`。zsh:多路径别塞进一个变量;`echo ======` 会中止整条命令;通配符没匹配会中止整行,先 `ls`。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。**worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
- 回报第 ③ 段有范围 / 口径 / 与既有冲突 / 真金类问题(尤其「超时」阈值与「巡检在不在跑」怎么接):选择题 + 你的推荐,不自己猜(我在第 2 节第 4 条给的 24 小时是默认,你觉得不对就在回报里说)。这是 B 档小任务,按上面要求做完即可,不要扩大范围。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T2 档):合并验证目录三件套 + 复证 1 份证伪(F1)+ 自己确认平台账号调风控接口被拒。合并后 `docs:sync` + 重生成功能清单 xlsx(**快进到最终提交**)。
