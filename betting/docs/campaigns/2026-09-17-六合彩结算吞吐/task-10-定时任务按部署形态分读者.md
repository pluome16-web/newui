# T10 · 定时任务状态按部署形态分给谁看:自托管实例的租户看全部,中心托管的租户看本租户六合彩那几档

> 战役「六合彩结算吞吐与可续跑」第 10 单(**C 档**:服务层 + 接口 / 后台 UI + 守卫,跨 ≥3 层,改了运营可见的告警落点)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-17-六合彩结算吞吐/plan.md`。落实的裁决:**D-307**(推翻 D-220 ①)、**D-308**(中心托管下租户期次几档平台不看)。
> **PRD(已批,定稿即冻结,照它做):`docs/prd/2026-09-18-cron-visibility-by-deploy-mode.md`**(`d37f1dcc`)。§11 是 PO 逐题确认的结果(⓪B ①A ②A ③A),**以 §11 为准**,正文里「若 ③ 选 A / 选 B」的条件句按 ③=A 读。
> **从 master 起分支**(`d37f1dcc` 或更新),在自己的 worktree 里干活。

## 1. 背景

本战役 T05 把六合彩结算滞留的黄灯改成了「卡住 / 积压」两种说法,而 PO 收口实机时指出:**整个产品默认是租户自己部署**,这盏灯却只长在平台后台 —— 自托管实例里没有平台管理员(`scripts/instance-setup.mjs:39-42` 只建租户超管),没人看得到;租户概览的「定时任务」那一格还把人引到一个不含定时任务的租户页(死胡同);中心托管下那一格读的是全局任务状态,别的租户的期次卡住,本租户也亮黄。详见 PRD §1。

## 2. 范围 + 明确不做

### 做(逐条对 PRD §5;行号是 `d37f1dcc` 上的,动手前自己 grep 再核一次)

1. **`src/lib/serviceHealth.ts`**:`tenantServiceHealth`(`:421`)返回里加 `cron` 与 `selfHosted`。
   - 实例(`SELF_HOSTED`,`:115`)→ `cron = await cronHealth()`(`:525`);
   - 中心托管 → 新函数 `tenantLotteryCronRow(tenant)`:按本租户实时查三类(`CLOSED` 封盘超 2 小时 · `ENTERED` 录号超 2 小时 · `SETTLING` 且 10 分钟没进展),再取全局 `cron:lottery-tick` 那一行的运行状态与上一轮结果里的 `settleBudgetExhausted`,交给纯层出一行。查询必须带 `tenantId`(`LotteryDraw` 有 `@@index([tenantId, status])`);查询抛错 → 那一行黄「状态暂时取不到」,**不许绿**。
2. **新纯模块 `src/lib/tenantCronSpec.ts`**(无 IO、无 `server-only`):输入「全局运行状态 + 本租户三类计数 + 结算能力是否用满」→ 租户那一行(状态、文案)。判据全调 `lotteryTickSpec`(`isStaleSettling` / `staleSettlingKind` / `settlingFactsOf` / `lastProgressAt`),文案照 PRD §3.2 那张表。行名用调度表里的「六合彩封盘与开奖」(`scheduler.ts:530`),不另起名。**不许带 `firstError`、别的租户数、场馆查询失败次数。**
3. **三个阈值常量**(`lottery.ts` 里未导出的 `STALE_CLOSED_MS` / `STALE_ENTERED_MS` / `STALE_SETTLING_MS`,约 `:1457/1467/1489`):挪进纯层或导出,**全仓只许一份数字**。
4. **`src/lib/cronDegraded.ts`**:
   - `'lottery-tick'` 判据(`:562-608`)在**中心托管**下不拼待录号 / 待审核 / 结算中积压 / 结算中卡住四档(D-308,PO 选 B);**实例形态下整段不变**。计数照旧留在任务结果里。
   - 标签(`:838` 拼 `ownerTag` 那里)按 `SELF_HOSTED` 选词:实例 → 平台处置的出【运维处理】、租户处置的出【后台处理:「X」】;中心托管 → 原样。
5. **`src/lib/cronDegradedOwner.ts`**:`ownerTag`(`:93`)按读者出词;第 7 行注释与 `:55` `'lottery-tick'` 登记理由改成 D-307 / D-308 口径(中心托管下这条剩下的几档全归平台;实例形态下仍是混合)。
6. **`src/lib/cronSpec.ts` `classifyCron`**(PRD §11 ③ = A):任务已停止(`age > dead` 返回 `status: 'down'`)时,标签与说明用同一个词 —— `down` 时不再透传 `degraded`,或让标签跟着说明走。你选一种,回报里写「我选了 X,因为 Y」。
7. **`src/lib/tenantDashboard.ts` `buildHealth`**(`:365-366`):改读 `tenantServiceHealth` 返回的 `cron`,不再单独调 `cronHealth()`。
8. **`src/app/admin/services/ServicesClient.tsx`**:定时任务卡(`:343`)改成「`d.cron` 有就渲染」;页头说明(`:266-268`)与卡标题按三种读者写(平台 · 实例租户 · 中心托管租户);中心托管租户那张卡标题「与本租户相关的定时任务」。实例里页头不再提「平台后台」。
9. **`src/app/api/admin/services/route.ts`**:租户分支整体展开返回值,预计不用改;核一次 `cron` / `selfHosted` 确实到了响应里。
10. **`src/app/admin/lottery/LotteryClient.tsx:201-206`**:「结算中」那格悬停提示按部署形态说对 —— 实例里不许出现「平台」;中心托管下删掉「平台侧会收到告警」,改为指向本租户服务状况页的六合彩那一行。`selfHosted` 怎么传到这个客户端组件,你按现有页面取数方式定。
11. **守卫前提重写**(按 D-307 / D-308 重写,**不是改措辞让它绿**,纪律 ②ᵈ):
    - `test/lotteryVoidRequest.test.ts:394-408` ⑧″(前提「那盏灯在平台侧,租户看不到」已不成立);
    - `test/cronDegradedOwner.test.ts:60-62`(测试名 / 消息写着 D-220);`:128-133` 标签断言按读者拆;
    - `test/tenantDashboard.test.ts:64` 要求 `cronHealth(` 出现在概览里 —— 它守的是「概览不许重算口径,要调所属功能的读侧」,这条原则不变,读侧换成了 `tenantServiceHealth` 的 `cron`。改成钉新读侧,并在注释里写明原判据为什么换(D-307)。
12. **文档**:`docs/product-architecture.md` 服务状况那一行 · `docs/deployment-modes.md` 实例形态里「租户看得到什么」· `docs/flows.md`(有定时任务可见性描述才改)· `docs/incident-runbook.md:113`(补【运维处理】/【后台处理:…】,删「租户侧看不到定时任务,所以转告是平台的事」)· `docs/roadmap.md:205` 那条回写「② 六合彩已由 D-307 / D-308 回答,其余 4 条仍待」· `docs/campaigns/2026-09-11-六合彩修复/plan.md` D-220 行末加一句「① 已被 D-307 推翻(见 `docs/prd/2026-09-18-cron-visibility-by-deploy-mode.md`)」。
13. **roadmap 任务池补两行**(本战役欠的):D-306 ② 风控告警页详情一格只露出 `why`,名字 / 两面 / 金额要悬停才看得见 · D-306 ③ e2e 里 `runLotteryTick` / `runDueJobs` 是全局调用(共享库上会顺带推进别人的期次)及 T08 余项。原文去 plan.md 的 D-306 行取。

### 明确不做
- 不改任何判据、阈值数值、结算逻辑;不碰资金。
- 平台后台只少六合彩那一行的四档,其余定时任务行逐字不变。
- 另外 4 条混合登记不给租户看(PRD §11 ① = A)。
- 不做「一条任务按档拆处置方」的通用机制。
- 不改 `prisma/`;不加环境变量、配置项、菜单、权限。
- 不写 `docs/CHANGELOG.md`(指挥官写)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | 上面「做」的 1–13 |
| 2 | 新测试文件(纯层单测 + 接线守卫),与 11 里重写的三份守卫 |
| 3 | 实机记录 `docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t10/实机记录.md` + 截图 / DOM;证伪留档 `verify/t10/*.log`(不 `git add -f`) |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 不改 |
| 新增 / 改业务流程 | 视情况 | `docs/flows.md` 有定时任务可见性描述才改 |
| 新增模块 / 新文件落点 | ✅ | `src/lib/tenantCronSpec.ts` → `npm run docs:sync` 后 `docs/modules.md` AUTO 块自动更新,**提交它** |
| 新增功能 / 阶段推进 | ✅ | `docs/product-architecture.md` |
| 新增 / 改后台页面 | ✅ | 实机(§4) |
| 新 npm 脚本 / 运维动作 / env | ❌ | `DEPLOYMENT_MODE` 已有,不新增 |
| CHANGELOG | ❌(不归你)| 指挥官写 |

### 取证(master `d37f1dcc`,指挥官逐条核过)

```
$ grep -n "SELF_HOSTED\|export async function tenantServiceHealth\|export async function cronHealth" src/lib/serviceHealth.ts
115:const SELF_HOSTED = process.env.DEPLOYMENT_MODE === 'instance';
421:export async function tenantServiceHealth(tenant: Tenant): ...
525:export async function cronHealth(): Promise<CronRow[]> {
$ grep -n "scope === 'platform'\|后台定时任务由平台" src/app/admin/services/ServicesClient.tsx
266/268: 页头;343: 定时任务卡只在平台侧渲染
$ grep -n "cronHealth" src/lib/tenantDashboard.ts   → 366: Promise.all([tenantServiceHealth(tenant), cronHealth()])
$ grep -n "JSON.stringify(outcome).slice(0, 2000)" src/lib/scheduler.ts   → 1054(所以按租户计数不能塞进任务结果,要实时查)
$ grep -n "degraded = DEGRADED_OF" src/lib/scheduler.ts   → 1038(降级文案与标签在任务跑完时拼好落库)
$ git status --short -- <上面「做」里全部路径>   → 空(无在途改动)
```

## 4. 完成判据

### 先证明测量工具是对的
- [ ] 隔离用例先跑一次「租户 B 查询去掉 `tenantId`」→ 必红(证伪留档),再恢复。

### 行为(对 PRD §4 逐条;**每种部署形态各验一遍,L-145**)
- [ ] 纯层单测 `tenantCronSpec`:三类各一条、两类同时、任务停了但本租户无滞留、本租户有滞留但任务跑晚、查询失败 → 黄不绿;积压 / 卡住两个方向都断。
- [ ] 单测 `DEGRADED_OF['lottery-tick']`:同一份结果在中心托管下不含四档、含续跑失败;实例下四档都在。
- [ ] 单测 `ownerTag`:实例出【运维处理】/【后台处理:…】;平台读者改前改后逐字相同。
- [ ] 单测 `classifyCron`:已停止且上一轮带降级时,标签与说明一致。
- [ ] 守卫:`tenantServiceHealth` 非实例分支不调 `cronHealth()`;`buildHealth` 不直接调 `cronHealth()`;租户那一行的对象里没有 `firstError`。用 `test/sliceAt.ts` 的 `regionFrom`,过滤注释行。
- [ ] 隔离用例:两租户夹具(可复用 `verify/t05/t05-live-fixture.ts` 的造数方式,各建各删),租户 A 造滞留,租户 B 的行全 0、响应里搜不到 A 的 id / 期次号。

### 实机(做法见 `docs/operations.md`「后台页面的实机验收」;自己的端口,别用 3000;连 `betting_test`)
- [ ] **实例形态**(`DEPLOYMENT_MODE=instance` 起):租户超管看服务状况页 —— 全部定时任务、页头不提平台、标签【运维处理】/【后台处理:…】;造「卡住」「积压」各一次,六合彩那一行分别说对;概览「定时任务」那一格条数与服务状况页一致,点进去看得到同一条;开奖管理页悬停「结算中」提示不出现「平台」。
- [ ] **中心托管形态**(不设 `DEPLOYMENT_MODE` 起):租户服务状况页只有「六合彩封盘与开奖」一行;造「卡住」「积压」「待录号」各一次,文案与 PRD §3.2 表一致;平台服务状况页六合彩那一行**不出现**这几档、造「续跑失败」时照旧出现,其余行与改前逐字相同;另一个租户全绿;开奖管理页提示不再说「平台侧会收到告警」。
- [ ] 1350 宽截图或 DOM 证据:定时任务卡各列实测列宽、`scroll.x` 与横滚、六合彩那一行与相邻行行高是否一致,附数字(协议 §8.3 第 7 条);零 console 报错(在 `next dev` 上验,属性类水合报错生产构建不打印);造的数据用完删掉,回查 0 残留。
- [ ] 平台超管登录需要 `admin.localhost:<端口>`、租户走 `localhost:<端口>`(域名隔离);程序化会话按 operations.md 铸,用完按前缀删。

### 证伪(每份报错点名被拆的那一项,≥ 6 份)
- [ ] 中心托管分支改调 `cronHealth()` → 守卫红。
- [ ] 租户查询去掉 `tenantId` → 隔离用例红。
- [ ] 标签选词反过来 → `ownerTag` 单测红。
- [ ] 中心托管判据把四档加回 → `DEGRADED_OF` 单测红。
- [ ] 开奖管理页提示在实例分支、中心托管分支各改回「平台侧会收到告警」→ 重写后的 ⑧″ 各红一次。
- [ ] `classifyCron` 改回透传 → 单测红。
- [ ] 证伪在自己的 worktree 做,每次各自 `cp` 新备份,恢复命令里不许出现 `git`,恢复后 `cmp`。

### 收尾(判绿只认退出码;**在提交之后的 worktree 上跑**)
- [ ] `npm run typecheck` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减(基线自己先跑一次记下);`npm run docs:check` → `EXIT=0`。
- [ ] 合入清单六条逐条写一句(第 6 条「两套并存」照 PRD §3.4 写)。

## 5. 文件触碰面

- 写:`src/lib/serviceHealth.ts` · `src/lib/tenantCronSpec.ts`(新)· `src/lib/lottery.ts`(只动三个阈值常量的导出 / 搬迁)· `src/lib/lotteryTickSpec.ts`(若常量搬来)· `src/lib/cronDegraded.ts` · `src/lib/cronDegradedOwner.ts` · `src/lib/cronSpec.ts` · `src/lib/tenantDashboard.ts` · `src/app/admin/services/ServicesClient.tsx` · `src/app/admin/lottery/LotteryClient.tsx`(及它的 page,仅为传 `selfHosted`)· `src/app/api/admin/services/route.ts`(若要改)· `test/` 下新文件与 §2-11 三份 · `docs/product-architecture.md` · `docs/deployment-modes.md` · `docs/flows.md`(视情况)· `docs/incident-runbook.md` · `docs/roadmap.md` · `docs/modules.md`(docs:sync 生成)· `docs/campaigns/2026-09-11-六合彩修复/plan.md`(只加 D-220 那一行末的指针)· `docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t10/`
- **不碰** `prisma/`、`src/lib/scheduler.ts`、`docs/CHANGELOG.md`、`docs/campaigns/2026-09-17-六合彩结算吞吐/plan.md`(指挥官的台账)。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- **`git add` + 校验暂存区 + `git commit` 写在同一条命令里**(纪律 ②ᶠ)。
- **守卫红了三不许一必须**(纪律 ②ᵈ):§2-11 那三份是**前提变了要重写**,不是「改措辞让它绿」;回报里逐份写「原判定为什么不再成立、新判定钉的是什么」。
- 告警、服务状况页、后台提示文案不写 markdown(`test/noMarkdownLiterals.test.ts`)。
- 隔离红线(`.claude/rules/multi-tenant-isolation.md`):新查询带 `tenantId`,会被 `tenantScopeGuard` 扫到。
- **共享库**:`betting_test` 是共用的,造的期次 / 租户 / 会话用完删掉;不许清空任何全局表(L-141)。需要独占时可建一次性库 `betting_test_t10`(`pg_dump --schema-only betting_test` 复制结构,跑完必删并回查)。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 会让整条命令中止。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 8 条逐条对本单第 4 节;合入后独立重跑三绿 + 两种形态各抽一眼实机。
- 收口前 PO 实机走查带上:实例形态租户服务状况页 · 中心托管租户那一行 · 平台页六合彩那一行少了四档。
