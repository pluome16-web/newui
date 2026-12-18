# T02 · 第 0 期:六合彩结算的本机结构测量(修前基线)

> 战役「六合彩结算吞吐与可续跑」第 2 单(**B 档**:只加一个压测脚本 + 一份测量报告,不改产品代码)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-17-六合彩结算吞吐/plan.md`;PRD `docs/prd/2026-09-17-lottery-settle-throughput.md` **§3.0**(开工先读 §1、§2、§3.0、§4 第一条)。落实的裁决:**D-283**(每注投递行数的现状是 2,不是 PRD 写的 3)。
> **从 master 起分支**(`3bef6fac` 或更新),在自己的 worktree 里干活。与 T03(逐注事件减负)同时在跑,两单不碰同一个文件。

## 1. 背景

六合彩一期开奖后由定时任务按每批 300 注结算。PRD 要把结算做到「单期 5 万注能结完」,并逐步减少每注的数据库往返与投递行数。改之前必须先量出**修前基线**,后面每一期改完都拿同一个脚本复测,报「同一台机器上的前后对比」。

本机与线上的绝对耗时**没有可比性**(PO 定「测量 = A」):本机没有网络延迟、会偏乐观;本机连线上库又会偏悲观。所以本单**只记录结构性事实**:能不能结完、金额对不对、查询次数怎么随注数增长、每注写几行投递。

## 2. 范围 + 明确不做

### 做
- 新脚本 `scripts/bench-lottery-settle.ts`,形状照 `scripts/bench-lottery-exposure.ts`(同样模块顶层 `assertTestDb()`、同样 `runE2E` + `trackTenant` 收尾)。
- **三档 × 两种分布** = 6 组:
  - 档位:1 千 / 1 万 / 5 万注(命令行参数可改,默认这三档);
  - 分布 ①「均匀」:注单分到很多玩家(照先例 500 名);分布 ②「单人超一批」:至少一个玩家的注单 **> 300 注且跨批都有中奖**(这正是 T01 修过的跨批形态)。
- 每组跑三条路径并各自计数:**结算**(`settleDraw` 跑到完)、**作废**(另建一期同形,`voidDraw`)、**整期冲正**(对已结算那一期跑 `reverseSettledDraw`)。
- 每组记录(**只记结构,不下时间结论**):
  1. 能否结完:期次最终状态、`PENDING` 注单是否为 0;
  2. **金额逐分正确**:派彩分录合计 = 逐注派彩之和;全体余额 = 分录求和;凭证借贷相抵;
  3. **查询次数**:整条路径的总查询数、**结算批内每注 / 每批**的查询数;
  4. **增长形状**:1 千 → 1 万 → 5 万,三条路径的查询次数是翻倍涨还是近似常数(报比值);
  5. **每注写入的投递行数**:该期彩票逐注事件(`bet.settled` 且载荷 `result.drawId` 存在)对应的 `EventDispatch` 行数 ÷ 注单数,**按订阅者分列**。
- 产出报告 `docs/inventory/bench-2026-09-18-lottery-settle.md`(日期取你实际跑的那天):一张表 6 组 × 上述五项 + 一段「怎么读」,**后续每期复测往这份报告追加一列**(写明列的约定)。
- 在 `scripts/dbScriptScopes.ts` 登记新脚本的档位(照 `bench-lottery-exposure.ts` 那一行)。

### 明确不做
- **不改任何 `src/` 文件**。计数工具不够用时(见 §3 取证 ②)在脚本里自己包一层,不许去改 `src/lib/prisma.ts` / `src/lib/dbLoadStats.ts`;真包不出来就停下来报。
- 不记录、不引用绝对耗时的结论。报告里若出现秒数,只能用来算同一台机器上的比值,并写明「不可外推到线上」。
- 不新建 E2E 脚本、不改 `scripts/test-rewards.mjs`(压测脚本不进回归聚合器,先例 `bench-*` 都不在里面)。
- 不写 `docs/CHANGELOG.md`(指挥官写)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `scripts/bench-lottery-settle.ts` |
| 2 | `scripts/dbScriptScopes.ts` 一行登记 |
| 3 | `docs/inventory/bench-2026-09-18-lottery-settle.md`(进 git) |
| 4 | 原始输出留档 `docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t02/*.log`(不 `git add -f`;每份末行 `EXIT=`)|
| 5 | 「先证明测量工具是对的」的留档 `verify/t02/工具自检.md`(进 git,见 §4) |

本单**不新增模型、不改 schema、不碰 `src/`**,所以没有文档回写表以外的连带。

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 不改 |
| 业务流程 / 账本副作用 | ❌ | 只读取数 |
| 新增模块 / 新文件落点 | ❌ | 新文件在 `scripts/`,不进 modules 清单 |
| 新增功能 / 阶段推进 | ❌ | 开发过程工具 |
| 已实现功能 → 功能清单 | ❌ | 同上 |
| 新 npm 脚本 / 运维动作 / env | ❌ | 不加 npm 脚本(用 `npx tsx` 跑,照先例)|
| CHANGELOG | ❌(不归你)| 指挥官写 |
| 盘点 / 测量产出落文件 | ✅ | `docs/inventory/bench-*.md` |

### 取证(master `3bef6fac`,2026-09-18,指挥官逐条核过)

```
① 先例脚本的骨架
$ sed -n 1,25p scripts/bench-lottery-exposure.ts
(文件头:只报结构性结论;import { runE2E, trackTenant } from './e2eCleanup';
 import { assertTestDb } from './assertTestDb'; 模块顶层 assertTestDb();
 prisma.user.createMany 建 500 名玩家、prisma.lotteryBet.createMany 批量造注)

② 查询计数器 —— 只有进程级总数,没有按调用区间的计数
$ grep -n "export" src/lib/dbLoadStats.ts
15:export function noteDbQuery(): void {
19:export interface DbLoadSnapshot {
26:export function dbLoadSnapshot(): DbLoadSnapshot {
$ grep -n "noteDbQuery" -A3 src/lib/prisma.ts
59:  prisma.$use(async (params, next) => {
60:    noteDbQuery();
(计数挂在 Prisma 中间件 $use 上。$use 是否覆盖交互式事务里的查询、`$queryRaw` / `$executeRaw`,
 **没有人验证过** —— 这正是 §4 要你先证明的事)

③ 要调用的四个函数(src/lib/lottery.ts)
$ grep -n "export async function settleDraw\|export async function voidDraw\|export async function reverseSettledDraw\|export function _setSettleBatchForTest\|const SETTLE_BATCH" src/lib/lottery.ts
51:const SETTLE_BATCH = 300;
63:export function _setSettleBatchForTest(n: number | null): void {
650:export async function settleDraw(
1030:export async function voidDraw(
1124:export async function reverseSettledDraw(tenantId: string, drawId: string): Promise<{

④ 投递表与彩票逐注事件
$ grep -n "^model EventDispatch" -A 12 prisma/schema.prisma
(eventId / subscriber / status;@@unique([eventId, subscriber]))
$ sed -n 727,733p src/lib/lottery.ts
(AnalyticsEvents.betSettled(tx, { … kind: 'inhouse', result: betResult, roundId: b.id }) —— betResult 里带 drawId)

⑤ 现状每注投递行数应为 2(D-283)
$ grep -n "name: '\|events: \[" src/lib/promoSubscribers.ts
(订阅 bet.settled 的只有 promo-executor 与 rebate-accrual)

⑥ 脚本档位登记表逐个列名
$ grep -n "bench-" scripts/dbScriptScopes.ts
44:  'bench-concurrency.ts',
45:  'bench-play.ts',
46:  'bench-lottery-exposure.ts',
```

## 4. 完成判据

### 先证明测量工具是对的(量测类任务必含;没有这一步,后面的数一个都不许写进报告)
- [ ] **查询计数器自检**:在同一个脚本里造一段**已知查询数**的调用 —— 普通查询 N 次、交互式事务里 M 次、`$queryRaw` 与 `$executeRaw` 各 K 次 —— 断言计数器读数的差恰好等于 N / M / K 各自之和。任何一类数不到就**停**:要么在脚本里换一种计数方式(如 `$on('query')` 日志事件,或给 `PrismaClient` 另起一个带计数扩展的实例)并对同一组已知调用重新自检通过,要么停下来报,**不许带着一个数不全的计数器往下量**。
- [ ] **行数工具自检**:报「每注 2 行」之前,先解释这个数与 D-283 的现状(2)有没有**数字差**;量出 3 或 1 = 工具或夹具有问题,先查清再往下。
- [ ] 自检的输入、期望、实际三列写进 `verify/t02/工具自检.md`。

### 结构事实
- [ ] 6 组全部跑完,每组「能否结完 · 金额逐分 · 借贷相抵」三项都有判定;**有任何一组结不完或金额不对,这是缺陷,原样报,不许调参让它过**。
- [ ] 查询次数:三条路径 × 三档的表 + 增长比值(1 万 / 1 千、5 万 / 1 万);结算那条另报「批内每注」与「每批」。
- [ ] 每注投递行数按订阅者分列。
- [ ] 报告写明:测的是哪个提交、哪台机器、批大小、玩家数、玩法比例;绝对耗时不下结论。
- [ ] **收尾挂在「建出来」那一刻**:成功与异常两条出口都清掉自建租户及其注单、期次、账户、分录、事件、投递行。证法:故意在第二组中途抛一次异常,跑完后按租户前缀查,残留为 0(输出留档)。`betting_test` 是多个会话共用的,残留会让别人的用例红。

### 收尾(判绿只认退出码;**在提交之后的 worktree 上跑**)
- [ ] `npm run typecheck` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减(先记开工基线;本单大概率不增)。

## 5. 文件触碰面

- 写:`scripts/bench-lottery-settle.ts`(新)· `scripts/dbScriptScopes.ts`(一行)· `docs/inventory/bench-2026-09-18-lottery-settle.md`(新)· `docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t02/`
- **不碰** `src/`、`prisma/`、`test/`、`scripts/test-rewards.mjs`、其余 `docs/`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;`git add` + 校验 + `git commit` 写在同一条命令里(纪律 ②ᶠ)。
- 金额一律 BigInt 最小单位;脚本里断言金额也用 BigInt,不许 `Number()` 相加。
- 只连 `betting_test`(`assertTestDb()` 放模块顶层);**绝不**连 `betting`。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验(本单第 4 节逐条对);报告的数字抽两组在指挥官自己的 worktree 复跑核对量级。
- 关卡验收(收口时一次,D-282 ④)把本报告当「修前基线」输入。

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
