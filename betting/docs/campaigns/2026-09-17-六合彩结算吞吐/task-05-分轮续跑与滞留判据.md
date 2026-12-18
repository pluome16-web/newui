# T05 · 分轮续跑:每轮结算有时间上限、多期按批轮流推进;滞留判据改成「10 分钟没进展」并分「卡住 / 积压」

> 战役「六合彩结算吞吐与可续跑」第 5 单(**C 档**:改结算的唯一入口 `lottery-tick` 的调度方式与服务状况页的判据,资金路径的调度层)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-17-六合彩结算吞吐/plan.md`;PRD `docs/prd/2026-09-17-lottery-settle-throughput.md` **§3.4 · §3.0b**(开工先读 §1、§2 的 G3、§3.0b、§3.4 全文、§4 里 G3 / 多期并发 / 收尾优先 / 不饿死 / 滞留判据五条、§10 第四行、元信息「推翻」一段)。
> 落实的裁决:**D-290 ②**(压测脚本一条判定并进本单)。已合入的前序:T01 幂等键、T03 扇出、T04 批量写入(`c9640aa6`)。
> **从 master 起分支**(`8e182731` 或更新),在自己的 worktree 里干活。本批只有这一单在跑。

## 1. 背景

六合彩审核通过后,期次进入「结算中」,由每分钟一次的定时任务 `lottery-tick` 续跑结算,这是结算的**唯一入口**。现在它每轮把捡到的「结算中」期次(最多 20 期)**一期一期跑到结完**,没有时间上限。所有定时任务在同一个 worker 里排队串行,一期 5 万注会把返水日结、对账等别的任务整段堵住。

本单要做到:
1. **每轮结算有时间上限**(预算初值 30 秒,从结算阶段开始计时),用完就不再开新批,剩下的下一轮接着结;
2. **多期按批轮流推进**:每期每次只给一批,一圈给完再从头给;排序按「最近一次进展时刻」升序,保证谁都不会被饿死;
3. **只差收尾的期次先收尾**(待结注单已为 0 但还没标「已开奖」),不占批、不参与轮询;
4. **滞留判据改成「结算中且 10 分钟没有进展」**,并按「本轮预算是否用尽」分两种说法 —— 「卡住」(有能力却没推进 = 出错)与「积压」(排队的期次太多、轮不到)。原判据是「结算中超过 10 分钟」,在分轮续跑之下大期次会被误报(PRD 元信息「推翻」一段,推翻的是 D-189)。

## 2. 范围 + 明确不做

### A · `settleDraw` 增加「最多结几批」参数(`src/lib/lottery.ts`)
- 可选参数,不传 = 跑到完(脚本与 E2E 的既有调用行为不变)。返回值增加本次结了几批(以及你需要的事实字段)。
- **截止判断不放在 `settleDraw` 里**,放在 `runLotteryTick` 的分配循环里(PRD §3.4 第一条)。
- 已结完的期次仍由 `finalizeDraw` 收尾(原子抢占 + 同事务发 `lottery.settled`),**一个字不动**;收尾之后的 `accruePostSettlement` 与对冲刷佣检测**位置不动**(前者是 T06 的事,后者等 PO 定)。
- 每批注单的 `settledAt` 仍取**那一次调用开始的时刻**(T04 已核过与期次逐毫秒相等的口径,别改)。

### B · 本轮固定开销提到 `runLotteryTick` 作用域,**按租户分开存**
- 今天 `settleDraw` 每次调用都读租户、解析打码配置、建场馆归属缓存(键只有游戏码,因为一次调用只有一个租户)。轮询下它会按批重复,所以提到本轮作用域传进去:**租户与打码配置存「租户 → 值」,场馆缓存的键改为 `(tenantId, 游戏码)`** —— 照搬「键只有游戏码」会在一轮多租户时串租户。
- 仍在所有事务之外解析(不违反「整轮解析一次」的既有约束,见 `settleDraw` 开头那段注释)。
- 计数口径随之变化:场馆查库失败会被缓存一整轮,`venueTally` 对同一 (租户, 游戏码) 每轮只记一次 —— 在 `src/lib/venueResolveTally.ts` 注释里写明。

### C · `runLotteryTick` 结算阶段
- **预算常量**:初值 30 秒,常量注释写明「初值依据:tick 周期 60 秒的一半;**调整前必须在注释里写明依据的观测(日期 + 期号 + 注单数 + 耗时)**」(PRD §3.0b,PO 定「测量 = A」)。测试用的注入口照 `_setSettleBatchForTest` 先例,守卫钉住只许 `scripts/e2e-*` 调。
- **预算从结算阶段开始时计时**,不含前面的封盘与开盘。
- **收尾优先**:「待结注单为 0、还没标已开奖」的期次,本轮在分配批之前先全部收尾;收尾耗时计入本轮结算耗时,**不算批、不占保底、不参与轮询**。
- **按批轮询**:其余「结算中」期次按「最近一次进展时刻」升序排好,每期每次只给一批,一圈给完再从头给第二批,直到预算用完或全部结完。**每给一批之前检查预算**。
- **本轮第一个被分到的期次无条件至少结一批**,不看预算 —— 否则注入 1 毫秒预算时一批都不结、期次永远卡在结算中。
- **最近进展时刻**:纯函数,`max(该期注单 settledAt 的最大值, 期次 updatedAt)`(期次刚进结算中、一注还没结时由 `updatedAt` 兜底)。**排序与滞留判据共用这一个函数**,不许各写一遍。不能按 `updatedAt` 排:结算过程一行都不写 `LotteryDraw`(守卫 ⑤),大期次的 `updatedAt` 永远最老,会永远排第一。
- **捡期次那句 `take: 20`**(`lottery.ts:1481`):规模守卫 `test/scaleGuard.test.ts:115` 把它登记为「每轮兜底重结算最多 20 期卡住的开奖:调度每轮跑,会继续排空」—— 而这句查询**没有排序**,不能保证每轮捡的不是同一批。改法你定,但两条要满足:① 排序必须让「本轮没分到的期次」下一轮排到前面(与上面的进展时刻排序一致);② 上限若保留,**被上限挡在外面的期次必须计入「积压」**,不能在预算没用尽时被报成「卡住」;上限写成大写常量、同批更新 `scaleGuard` 那条登记的 `why`(`scan-scale.mjs` 只认 `take: 大写常量`)。
- 排序、收尾判定与滞留判据都要**按期聚合 `LotteryBet`**(`settledAt` 最大值、待结注单数),是跨租户查询 → 在 `src/lib/crossTenantSweeps.ts` 登记并写理由(理由不许写「同上」,守卫会拒);若写成裸 SQL,按 `.claude/rules/multi-tenant-isolation.md` 自检 7 走 `scripts/rawSqlTenantScopes.mjs`。**聚合必须一次查完本轮全部期次**,不许逐期查。
- **summary 增加事实字段**(只报事实、不下结论,`LotteryTickSummary` 文件头的约定):本轮结算的批数、注单数、结完的期数、留待下轮的期数、**本轮预算是否用尽**。

### D · 滞留判据(`src/lib/lottery.ts` 的 `STALE_SETTLING_MS` 处 + `src/lib/cronDegraded.ts` 的 `'lottery-tick'`)
- `staleSettling` = 处于「结算中」且「最近进展时刻」早于 10 分钟前的期数(同一个纯函数)。
- 文案按 summary 的「本轮预算是否用尽」分两种(照 PRD §3.4 原句,可以润色,但必须说得出是哪一种、以及玩家奖金的状态):
  - 预算没用尽 → 「卡住:N 期结算中超过 10 分钟没有进展 —— 玩家奖金还没派出去」;
  - 预算用尽 → 「积压:N 期结算中超过 10 分钟没有进展,本轮结算能力已用满 —— 玩家奖金还在排队」。
  - 两种都亮黄。**文案不写 markdown**(`**` 与反引号,`test/noMarkdownLiterals.test.ts` 扫着)。
- **推翻指针**:`STALE_SETTLING_MS` 那段注释(现写「10 分钟」的理由与「时间锚是 updatedAt」)改写为新判据,并加一句「推翻 D-189,见 PRD 2026-09-17-lottery-settle-throughput §3.4」;`cronDegraded.ts` 的 `lottery-tick` 判据注释同样加指针。`test/lotterySettleDeferred.test.ts` ⑥(两处「10 分钟」对得上)改完仍须钉住;⑤(`settleDraw` 全程不写 `LotteryDraw`)仍须成立 —— **只许改锚点,不许删守卫**。

### E · 压测脚本一条判定(D-290 ②)
- `scripts/bench-lottery-settle.ts` 里「投递:每个订阅者恰好每注一行」仍要求 `rebate-accrual` 有一行,T03 之后必然不过。改成**只数声明收彩票逐注事件的订阅者**,口径取 `src/lib/dispatchFanOutSpec.ts`,不另写一份。改完跑一次第 1、2 组确认 21/21。

### F · 文档
- `docs/flows.md` 六合彩「续跑(lottery-tick, 每分钟)」那一段(现写「捞全部 SETTLING 期次(每轮最多 20 期)逐期 settleDraw」「滞留计数的时间锚是 `LotteryDraw.updatedAt`」)按新写法重写。
- `docs/product-architecture.md:314` 附近「结算中滞留超 10 分钟服务状况页亮黄灯」改成新判据(「10 分钟没进展」,分卡住 / 积压)。
- 指挥官已核:`docs/campaigns/2026-09-11-六合彩修复/plan.md` D-189 行与 `task-03-审核后置结算.md` §2.3 的推翻指针**已加**(`ad54c328`),本单不必再改那两份。

### 明确不做
- 不改 `finalizeDraw`、不删 `accruePostSettlement`、不碰结算后效果与 `prisma/schema.prisma`(T06)。**本单不新增模型、不加列**。
- 不改对冲刷佣检测(`evaluateLotteryHedge`,位置与查询都不动,等 PO 定)。
- 不改批大小(仍 300)、不做后台配置、不做多批并行 / 拆进程 / 调度器并行(PO Q4=A)。
- 不改整期冲正与作废的调度。
- 不写 `docs/CHANGELOG.md`(指挥官写)、`docs/features.gen.py`。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `src/lib/lottery.ts`:`settleDraw` 最多结几批 · 本轮固定开销按租户传入 · `runLotteryTick` 预算 + 收尾优先 + 轮询 + 保底 · summary 字段 · 滞留判据 · 注释推翻指针 |
| 2 | 新纯模块(建议 `src/lib/lotteryTickSpec.ts`):进展时刻 · 排序 · 轮询分配 · 滞留分类 —— 单测直接喂 |
| 3 | `src/lib/cronDegraded.ts`:卡住 / 积压两种文案 + 注释指针 |
| 4 | `src/lib/crossTenantSweeps.ts` 登记 · `test/scaleGuard.test.ts` 那条登记的 `why`(若上限保留)· `src/lib/venueResolveTally.ts` 注释 |
| 5 | E2E 用例加进 `scripts/e2e-lottery.ts`:G3 · 多期并发 · 收尾优先 · 不饿死 · 滞留两方向 |
| 6 | 守卫:`test/lotterySettleDeferred.test.ts` ⑤⑥ 跟改 · `test/cronDegraded.test.ts` 两个方向 · 注入口只许 E2E 调 |
| 7 | `scripts/bench-lottery-settle.ts` 那条判定(E) |
| 8 | `docs/flows.md` · `docs/product-architecture.md` |
| 9 | 服务状况页实机证据 `docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t05/实机记录.md` |
| 10 | 证伪留档 `verify/t05/*.log`(不 `git add -f`)+ `证伪摘要.md`(进 git) |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 不改 schema、不新增模型 |
| 新增 / 改业务流程或账本副作用 | ✅ | `docs/flows.md` 六合彩续跑段 |
| 新增模块 / 新文件落点 | ✅ | 新纯模块 → `npm run docs:sync` 重生成 `docs/modules.md` 的 AUTO 块 |
| 新增功能 / 阶段推进 | ✅ | `docs/product-architecture.md` 六合彩管理那一行的滞留说法 |
| 已实现功能 → 功能清单 | ❌ | 不是新功能 |
| 充值 / 提现 / 账本 / 隔离逻辑(`src/lib/*`) | ✅(条件)| 跨租户聚合登记 `crossTenantSweeps.ts`;裸 SQL 登记(若有);`.claude/rules/*` 不改 |
| 新 npm 脚本 / 运维动作 / env | ❌ | 预算是代码常量,不加 env;`docs/handover-deployment.md` 不改 |
| 玩家侧规则 → 知识库 | ❌ | 玩家可见口径不变(到账时间承诺不变) |
| 后台 / 平台页面实机 | ✅ | 服务状况页只改文案来源,不改页面文件;实机证据见 §4 |
| CHANGELOG | ❌(不归你)| 指挥官写 |

### 取证(master `8e182731`,2026-09-18,指挥官逐条核过)

```
① 结算入口与滞留判据(src/lib/lottery.ts)
$ grep -n "export async function settleDraw\|async function finalizeDraw\|async function accruePostSettlement\|const STALE_SETTLING_MS\|export async function runLotteryTick\|take: 20" src/lib/lottery.ts
674:export async function settleDraw(
848:async function finalizeDraw(tenantId: string, drawId: string, now: Date): Promise<boolean> {
876:async function accruePostSettlement(tenantId: string, drawId: string) {
1423:const STALE_SETTLING_MS = 10 * 60_000;
1456:export async function runLotteryTick(now: Date): Promise<LotteryTickSummary> {
1481:  const stuck = await prisma.lotteryDraw.findMany({ where: { status: 'SETTLING' }, select: { id: true, tenantId: true }, take: 20 });
(1481 之后:venueTally 整轮一份 → for (const d of stuck) try settleDraw(...) catch settleErrors++;
 滞留:prisma.lotteryDraw.count({ where: { status: 'SETTLING', updatedAt: { lte: now - STALE_SETTLING_MS } } }))
$ grep -n "export interface LotteryTickSummary" -A 3 src/lib/lottery.ts
(文件头约定:summary 只报事实,不下「几条算故障」的结论 —— 结论在 cronDegraded)

② 降级判据(src/lib/cronDegraded.ts)
$ grep -n "'lottery-tick'" src/lib/cronDegraded.ts
550:  'lottery-tick': (s) => {
(staleSettling 那句文案现为「N 期审核通过后卡在「结算中」超过 10 分钟 —— 中奖玩家的奖金还没派出去…」)

③ 跨租户登记与规模登记
$ grep -n "runLotteryTick" src/lib/crossTenantSweeps.ts
129:    file: 'src/lib/lottery.ts', symbol: 'runLotteryTick', model: 'lotteryDraw',
(理由:「到点封盘:开奖时间是全平台统一的,一次把所有到点的期封掉」—— 只登记了 lotteryDraw,按期聚合 LotteryBet 是新增)
$ sed -n 115,116p test/scaleGuard.test.ts
  { file: 'src/lib/lottery.ts', match: /lotteryDraw\.findMany[\s\S]*take: 20\b/, value: 20, kind: 'intentional',
    why: '每轮兜底重结算最多 20 期卡住的开奖:调度每轮跑,会继续排空' },
$ node scripts/scan-scale.mjs | grep "lottery.ts:1481"
src/lib/lottery.ts:1481:A1/20:const stuck = await prisma.lotteryDraw.findMany({ … take: 20 });

④ 守卫
$ grep -n "^test('⑤\|^test('⑥" test/lotterySettleDeferred.test.ts
129:test('⑤ settleDraw 整个过程一行都不写 LotteryDraw —— 否则滞留计数永远是 0', () => {
146:test('⑥ 阈值 10 分钟在代码与文案里对得上 —— 两处各写一份,改一处会静默漂', () => {
154:test('⑥ᵃ 结算中滞留要黄 —— 玩家奖金还没派出去,而后台看不出异常', () => {
(⑤ 的切片终点锚是 '\nasync function accruePostSettlement' —— 本单不删那个函数,T06 删时再改锚)
$ grep -c "lottery-tick" test/cronDegraded.test.ts
8

⑤ 服务状况页(平台侧,文案来自 cronDegraded)
$ grep -rl "服务状况" src/app/platform
src/app/platform/services/page.tsx

⑥ 压测脚本那条判定(D-290 ②)
verify/t04/bench-改前-1000.log:「投递:每个订阅者恰好每注一行」ok:false,detail {"promo-executor":1000}(注册表仍列 rebate-accrual)
```

## 4. 完成判据

### 先证明测量工具是对的
- [ ] E 改完后先跑压测第 1、2 组:21/21 通过,且「每注投递行」= 1、按订阅者只有 `promo-executor`;数出别的数先解释**数字差**再往下。

### 行为(PRD §4 本单那几条)
- [ ] **G3**:注入 1 毫秒预算,每轮**至多结一批**(第一个被分到的期次的保底那一批;收尾不算批),且**每轮都有进展**(结了一批,或完成了一次收尾);期次在结完前保持结算中、下一轮接着结;最终金额逐分正确;summary 的批数 / 注单数 / 留待下轮期数 / 预算是否用尽与实际一致。
- [ ] **多期并发**:注入「一轮只够 K 批」的预算,放 K+2 期同时进结算中:每轮被分到批的期次按排序轮换,**连续两轮内每一期都至少被分到一次**;超过 10 分钟没被分到的期次(用 `runLotteryTick(now)` 传入的时钟造)→ 文案为「积压」;预算没用尽时无进展的期次 → 文案为「卡住」。
- [ ] **收尾优先**:一期最后一批恰好用完上一轮预算(待结为 0、未标已开奖)+ 另有大期次在结算中 → 下一轮先把它收尾(标成已开奖并发出 `lottery.settled`),**大期次当轮仍拿到保底那一批**。
- [ ] **不饿死**:注入小预算,先放一期大期次进结算中、再放一期小期次;第二轮起小期次被捡到并推进,两期轮流推进直到都结完(断言的是**顺序**,不是秒数)。
- [ ] **滞留两方向**:大期次分轮中、每轮有进展 → 不黄;10 分钟一注未结 → 黄,文案点名「玩家奖金还没派出去」。
- [ ] 超过捡期次上限的期次(若保留上限):预算没用尽时不被报成「卡住」。
- [ ] **隔离**:两个租户各有期次在结算中,一轮里交替推进,打码配置与场馆归属按各自租户取(构造两租户场馆配置不同,核打码 / 经验落对);不串。
- [ ] 既有 `e2e-lottery` 全部用例仍绿(T01 跨批 · T03 G4 · T04 Ⓐ–Ⓓ)。

### 守卫与证伪(**两个方向都要断**,每份报错点名被拆的那一项,≥ 8 份)
- [ ] 去掉「第一个期次保底一批」→ G3 那条红(1 毫秒预算下一批都不结)。
- [ ] 排序改回按 `updatedAt` → 不饿死 / 多期并发那条红。
- [ ] 轮询改成「一期结完再下一期」→ 多期并发那条红。
- [ ] 收尾改成占一批 / 放到轮询里 → 收尾优先那条红。
- [ ] 预算计时起点挪到 tick 开头(含封盘开盘)→ 守卫或用例红(你设计一条能区分的)。
- [ ] 滞留判据改回「结算中超过 10 分钟」(看 `updatedAt`)→ 「每轮有进展不黄」那条红。
- [ ] 卡住 / 积压两种文案对调或合成一种 → `test/cronDegraded.test.ts` 那条红(两个方向各一条)。
- [ ] 场馆缓存键去掉 `tenantId` → 隔离那条红。
- [ ] 注入口在非 E2E 文件里被调用 → 守卫红。
- [ ] 证伪在自己的 worktree 做,每次各自 `cp` 新备份,恢复命令里不许出现 `git`,恢复后 `cmp`;核对每份报错文案点名了被拆的那一项(纪律 ②ᵉ)。

### 服务状况页实机证据(D-282 ③ 收口前 PO 要看这一页)
- [ ] 起一个连 `betting_test` 的实例(`next dev`,做法见 `docs/operations.md`「后台页面的实机验收」;平台超管走 `admin.localhost:<端口>`),造两种状态各一次:「卡住」(一期结算中、进展时刻 11 分钟前、预算没用尽)与「积压」(预算用尽且有期次 11 分钟没进展)。在平台「服务状况」页找到六合彩那一行,**1350 与 1920 两种宽度各截一次**(或给 DOM 证据):文案完整、没有字面 `**` / 反引号、那一行的行高与相邻行一致、页面没有横滚条。记录写进 `verify/t05/实机记录.md`,并列出**给 PO 的实机步骤**(地址 · 怎么造出这两种状态 · 看哪几处 · 预期文字),指挥官收口前直接转给 PO。造的数据用完删掉。

### 收尾(判绿只认退出码;**在提交之后的 worktree 上跑**)
- [ ] `npm run typecheck` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减(先记开工基线);`npm run docs:check` → `EXIT=0`。
- [ ] `scripts/e2e-lottery.ts` 单独跑一次 `EXIT=0`(留档)。
- [ ] 改前、改后各跑一次 `node scripts/scan-rawsql-tenant.mjs` 与 `node scripts/scan-scale.mjs`(留档),说明差异。

## 5. 文件触碰面

- 写:`src/lib/lottery.ts`(`settleDraw` 参数 · `runLotteryTick` · 滞留判据 · 注入口)· `src/lib/` 下新纯模块 · `src/lib/cronDegraded.ts` · `src/lib/crossTenantSweeps.ts` · `src/lib/venueResolveTally.ts` · `test/lotterySettleDeferred.test.ts` · `test/cronDegraded.test.ts` · `test/scaleGuard.test.ts`(仅那一条登记)· `test/lotterySettleBatchInjection.test.ts`(注入口守卫,若同文件)· `test/` 下新测试文件 · `scripts/e2e-lottery.ts` · `scripts/bench-lottery-settle.ts`(仅 E 那一条判定)· `scripts/rawSqlTenantScopes.mjs`(条件)· `docs/flows.md` · `docs/product-architecture.md` · `docs/modules.md`(只经 `docs:sync`)· `docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t05/`
- **不碰** `finalizeDraw` 与 `accruePostSettlement` 的函数体、`src/lib/risk.ts`、`src/lib/dispatchFanOutSpec.ts`、`src/lib/analyticsEvents.ts`、`prisma/`、`src/app/`(服务状况页不改,只看)、`scripts/dbScriptScopes.ts`、`scripts/test-rewards.mjs`、`docs/CHANGELOG.md`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;`git add` + 校验 + `git commit` 写在同一条命令里(纪律 ②ᶠ)。
- **资金**:先读 `src/lib/CLAUDE.md` 与 `.claude/rules/money-and-ledger.md`。本单不改任何金额与幂等锚,只改「什么时候结哪一批」;结算的抢占语义(期次 advisory 锁 · 只改仍待结算的行 · `finalizeDraw` 原子抢占)逐字保留。
- C 档:动手前过一遍 `.claude/rules/change-discipline.md`,在回报第 ① 段列「这次验证把什么恒定住了」(至少:时钟 · 并发 = 1 · 共享库上别人的 `lottery-tick` · 期次数)。**改了写入点,先列消费方**:summary 新字段 → `cronDegraded`、服务状况页、`cronDegradedOwner`、`jobAreas` 相关守卫;`staleSettling` 的新口径 → 谁读它。
- 隔离:`.claude/rules/multi-tenant-isolation.md`。跨租户聚合进 `crossTenantSweeps.ts` 登记,**作用域写在查询点上**。
- 后台文案:`.claude/rules/admin-design.md`「告警、服务状况页……的文案不写 markdown」。
- **共享库**:`betting_test` 是多个会话共用的;别的会话的 `lottery-tick` 会捡走测试库里处在「结算中」的期次(`verify/t02/试跑-别的进程并发结算被判定抓到.log`)—— 本单的 E2E 恰好要让期次停在结算中跨多轮,**必须把这个干扰圈住**(例如用例里调 `runLotteryTick` 之外,断言前核「本期的推进只来自本进程」,被别人捡走时点名原因红,不许静默误判)。**不许清空任何全局表**(教训 L-141)。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 8 条逐条对本单第 4 节;指挥官在合并提交上独立复跑 `e2e-lottery`。
- 服务状况页:收口前 PO 实机一次(D-282 ③),步骤取自 `verify/t05/实机记录.md`。
- 关卡验收(收口时一次,D-282 ④)复验 PO 验收清单第 4、7 条。

# 【自动派单模式 · 指挥官追加,子代理必读】
- 你是指挥官 spawn 的执行子代理,在独立 worktree 里干活;主工作树与别人的分支一个字节都不碰。
- 遇到 CLAUDE.md 第 0 步「必须问」的五类(范围 / 归属 / 口径 / 与既有冲突 / 真金)—— **停下来**,
  把问题(选择题 + 你的推荐)和已完成的部分一起写进回报,**不许猜一个默认值往下做**。
  能从文档或先例推断的照旧自己定,回报里写「我选了 X,因为 Y」。
- 交付物在本 worktree 里**提交到当前分支**(只 add 自己动过的路径,禁 -A);**不合并、不推、不动 master**。
- **worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
  `node_modules` 是从主树软链过来的**共享**目录,`generate` 会把共享 Prisma 客户端改成你这个分支的形状;
  `db push` 会把你分支的 schema 推进**两个共享数据库**,别的子代理的 schema 当场作废。
  改了 `prisma/schema.prisma` 的任务:只改文件 + 写守卫,**不 push、不 generate**,在回报第 ① 段
  写明「schema 有改动,等指挥官合并后统一 push」。单测里需要新字段的类型时用 `as` 断言过渡并注明。
- **验证用 `npm run typecheck` / `npm test`,各占一次命令调用,不直接调 tsc / tsx**:两者过本机重活闸
  (同一时刻只跑一件,别的会话在跑就排队)。**退出码 75 = 排队超时、命令没有运行**,稍后重跑,不是红。
- 回报固定五段,少一段按未完成处理:
  ① 做了什么(文件级)· ② 物证(判据输出末行 EXIT= · 证伪留档路径,每份末行 EXIT=1)·
  ③ 停下来的问题(没有就明写「无」)· ④ 未做的与原因 · ⑤ 自曝(没有就明写「这轮没有」)。
  指挥官只核物证,不信自述。
