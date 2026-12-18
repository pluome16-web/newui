# T04 · 批内批量写入:结算与作废每批只用一条语句改注单状态,逐注事件一次批量写

> 战役「六合彩结算吞吐与可续跑」第 4 单(**C 档**:改六合彩结算派彩与作废退款的写法,资金路径)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-17-六合彩结算吞吐/plan.md`;PRD `docs/prd/2026-09-17-lottery-settle-throughput.md` **§3.3**(开工先读 §1、§2 的 G1 / G6、§3.3、§4 里「入账锚」「G6」「隔离」三条、§7 风险第一条)。
> 修前基线:`docs/inventory/bench-2026-09-18-lottery-settle.md`(T02 产出,**先读第一、四节**)。落实的裁决:D-283(投递现状每注 2 行 → T03 之后已是 1 行)· D-287 / D-288(T02、T03 已合入)。
> **从 master 起分支**(`2571ed52` 或更新),在自己的 worktree 里干活。本批只有这一单在跑,但 `betting_test` 仍是多个会话共用的(见 §6)。

## 1. 背景

六合彩一期开奖后由定时任务按每批 300 注结算。修前基线实测:**每批里每张注单固定 3 次数据库往返** —— 逐注改状态(`updateMany` + 判断改到没有)、逐注写事件、逐注写投递行。一批 300 注就是 900 次,5 万注一期 15 万次,随注数线性涨。

本单把这 3 次压成每批常数次:改状态一条语句(数组参数展开「注单 id → 结果 / 派彩」,只改仍是待结算的行,取回实际改到的 id);逐注事件与投递行各一次批量插入。**资金语义逐字不变**:只有真正被本次改到的注单才进派彩汇总、打码与事件;入账幂等键仍是四段式,第四段仍是「本批里该玩家最早一注」。

作废退款 `voidDraw` 的逐注改状态同样改成一条语句。

## 2. 范围 + 明确不做

### A · `settleDraw` 批内(`src/lib/lottery.ts`)
- 逐注跑 `judgeBet`(纯计算,**不变**),在内存里算好每注的结果与派彩。
- **改状态**:一条 SQL 用数组参数展开「id → 状态 / 派彩」,`WHERE` 带 `tenantId`、`drawId`、`status = 'PENDING'`,`settledAt` 仍取本次调用开始时刻 `now`,`RETURNING id`。后续派彩汇总、打码、事件**只对返回的 id 做** —— 等价于现在逐行 `updateMany` + `count === 0 continue`。
- **入账锚**:四段式键第四段 = 「本批实际改到的注单里、该玩家 id 最小的那张」,**在内存里对返回的 id 排序求得,不许依赖 `RETURNING` 的返回顺序**(SQL 不保证顺序;依赖它的话同一批重试可能算出另一个锚 → 重复入账)。这与现在「按 id 升序遍历、首次遇到即为锚」取到的值相同 —— 回报里写明你怎么证明两者相同。
- **金额**:派彩、本金一律 BigInt 进 SQL(以文本或 `bigint[]` 传,在数据库侧转型),**绝不经 `Number`**。
- **记事件**:`src/lib/analyticsEvents.ts` 新增批量出口 —— 逐条过注册表 schema 校验(与单条 `insert` 同一个校验,不许另写一份)→ 一次批量插入事件并取回 id(Prisma 5.18 的 `createManyAndReturn`)→ 用 T03 的 `dispatchFanOutSpec.fanOutTargets` 逐条判定订阅者 → 一次 `eventDispatch.createMany`。**扇出判定不许另写一份**。
- **不改**:逐人入账(`postJournal`)、逐(人 × 玩法)打码与 VIP 经验、场馆归属缓存、`finalizeDraw` 与其后的一切(收尾是 T05 / T06 的事)、取批那句 `take: SETTLE_BATCH` + `batch.splice(settleBatch)`(**不许改成变量**,规模守卫只认大写常量,`test/lotterySettleBatchInjection.test.ts` ② 钉着)。

### B · `voidDraw` 批内
- 逐注 `updateMany`(`status: 'VOIDED'`)改成一条 SQL + `RETURNING id`,退款汇总只对返回的 id 做;锚同 A 的求法。其余不变(发信、审计、`afterClose` 标记)。

### C · 测试注入口(若需要)
- PRD §4「入账锚」要「同一批注入失败回滚后重跑两次,四段式键两次相同、分录只有一条」。要在事务中途注入失败,照 `_setSettleBatchForTest` 的先例加一个**仅测试用**的注入口,并在 `test/lotterySettleBatchInjection.test.ts` 同形钉住「只许 `scripts/e2e-*` 调」。你若能不加注入口就构造出这一条,更好,回报里说明。

### D · 复测与文档
- 用 `scripts/bench-lottery-settle.ts` 复测,在基线报告第七节那张表**追加一列**(照第七节写的约定),报 G6:批内逐注固定三类从每注 3.00 降到多少、满批每批总数、6 组能否结完与金额逐分。**只报结构与同机比值**。
- `docs/flows.md` 六合彩「结算」段(`→ judgeBet 判中/输/和 → 注单状态抢占` 那几行)与「作废」段写明新写法与锚的求法。
- `docs/product-architecture.md` 若有写结算写法的句子顺手改(指挥官开工时 `grep -n "逐注抢占\|注单状态抢占" docs/product-architecture.md` 为空,你再宽一点核一遍)。

### 明确不做
- 不改 `runLotteryTick` / 分轮续跑 / 滞留判据(T05)、不删 `accruePostSettlement`、不碰结算后效果与 `prisma/schema.prisma`(T06)。**本单不新增模型、不加列**。
- 不改逐人入账与打码的写法(PRD §3.3「不改」)。基线显示那部分每批约 700 次、玩家分散时近乎每注一次 —— **这件事已交 PO 定,不在本单**。
- 不改对冲刷佣检测(`evaluateLotteryHedge`,已交 PO 定)。
- 不改 `src/lib/dispatchFanOutSpec.ts` 的判定(只调用);真要改先停下来报。
- 不写 `docs/CHANGELOG.md`(指挥官写)、`docs/features.gen.py`。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `src/lib/lottery.ts`:`settleDraw` / `voidDraw` 批内改写 |
| 2 | `src/lib/analyticsEvents.ts`:批量出口(复用校验与扇出判定) |
| 3 | E2E 用例加进 `scripts/e2e-lottery.ts`:入账锚重跑 · 双租户同时结算互不串 · 既有跨批用例仍绿 |
| 4 | 守卫(新测试文件或扩既有):批量出口复用单条校验与扇出判定 · 锚不依赖返回顺序 · 注入口只许 E2E 调(若加) |
| 5 | 基线报告追加一列(`docs/inventory/bench-2026-09-18-lottery-settle.md`) |
| 6 | `docs/flows.md`(+ 条件 `docs/product-architecture.md`) |
| 7 | 证伪留档 `docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t04/*.log`(不 `git add -f`)+ `证伪摘要.md`(进 git) |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 不改 schema、不新增模型 |
| 新增 / 改业务流程或账本副作用 | ✅ | `docs/flows.md` 六合彩结算 / 作废段(账本副作用本身不变,写法变了) |
| 新增模块 / 新文件落点 | ❌(大概率)| 不新建 `src/lib` 文件;若新建,跑 `npm run docs:sync` |
| 新增功能 / 阶段推进 | ✅(条件)| `docs/product-architecture.md` 有相关句子才改 |
| 已实现功能 → 功能清单 | ❌ | 不是新功能 |
| 充值 / 提现 / 账本 / 隔离逻辑(`src/lib/*`) | ❌ | 账本规则与隔离口径不变;`.claude/rules/*` 不改 |
| 新 npm 脚本 / 运维动作 / env | ❌ | 没有 |
| 玩家侧规则 → 知识库 | ❌ | 玩家可见口径不变 |
| 测量产出落文件 | ✅ | 基线报告追加一列 |
| CHANGELOG | ❌(不归你)| 指挥官写 |

### 取证(master `2571ed52`,2026-09-18,指挥官逐条核过)

```
① settleDraw 批内逐注三次往返(src/lib/lottery.ts)
$ grep -n "export async function settleDraw\|const upd = await tx.lotteryBet.updateMany\|if (upd.count === 0) continue\|await AnalyticsEvents.betSettled(tx" src/lib/lottery.ts
650:export async function settleDraw(
700:        const upd = await tx.lotteryBet.updateMany({
704:        if (upd.count === 0) continue; // 已被处理
728:        await AnalyticsEvents.betSettled(tx, {
(锚:winByUser / drawByUser 里 `?? { amt: 0n, anchorBetId: b.id }`,batch 按 id asc 遍历,首次遇到即为锚)
$ sed -n 676,679p src/lib/lottery.ts
(取批:take: SETTLE_BATCH, orderBy: { id: 'asc' } + batch.splice(settleBatch))

② voidDraw 批内逐注改状态
$ grep -n "export async function voidDraw\|status: 'VOIDED', settledAt: now" src/lib/lottery.ts
1030:export async function voidDraw(
1054:    data: { status: 'VOIDED', settledAt: now },            ← 期次行的原子抢占,不是本单要改的
1078:        const upd = await tx.lotteryBet.updateMany({ where: { id: b.id, status: 'PENDING' }, data: { status: 'VOIDED', settledAt: now } });   ← 本单改这一处
1212:    …(整期冲正把已结注单改作废,不是本单要改的)

③ 事件单条出口与 T03 的扇出判定(src/lib/analyticsEvents.ts)
$ grep -n "^async function insert\|fanOutTargets\|betSettled(" src/lib/analyticsEvents.ts
41:async function insert(
57:  const subs = fanOutTargets(type, payload, listSubscribers());
81:  const subs = fanOutTargets(p.type, p.payload, listSubscribers());   ← emitForBackfill
95:  betSettled(

④ Prisma 版本(createManyAndReturn 需 5.14+)
$ grep -n '"@prisma/client"' package.json
53:    "@prisma/client": "5.18.0",

⑤ 修前基线(docs/inventory/bench-2026-09-18-lottery-settle.md 第四节 4.3)
满批每批中位 1 649(均匀)/ 1 381(单人超一批);其中逐注固定三类每注 3.00;每批其余中位 749 / 481

⑥ 批大小注入口守卫(test/lotterySettleBatchInjection.test.ts)
① 注入口只许 scripts/e2e-* 调 · ② 两处分批都是 take: SETTLE_BATCH + 紧跟 batch.splice(settleBatch)
```

## 4. 完成判据

### 先证明测量工具是对的
- [ ] 复测前先在**改之前的代码**上用同一脚本复现基线第 1 组的查询数(允许与报告差 ≤ 4 次,报告自己写了两轮差 4);对不上先解释**数字差**,解释不了不许往下报 G6。

### 行为(资金)
- [ ] 既有 `e2e-lottery` 全部用例仍绿,**含 T01 的跨批用例**(批大小 3、单人 7 注跨三批中奖 / 作废)与 T03 的 G4 / G4′ / 投注活动照旧触发。
- [ ] **入账锚**:同一批「注入失败回滚后重跑」两次,四段式键两次相同、该批派彩分录只有一条,余额逐分正确。
- [ ] **重跑不双付**:一期结完后再跑一次 `settleDraw`,分录条数与余额不变;已被别的调用改掉的注单(构造:先手工把其中几注改成终态)不进派彩汇总、不发事件。
- [ ] **隔离**:两个租户各一期同时结算(并发两个 `settleDraw`),互不串 —— 派彩分录、事件、投递行、注单状态逐租户核对;批量 SQL 的 `WHERE` 带 `tenantId`。
- [ ] 作废同形:改写后作废退款合计 = 本金合计,重跑不重复退。
- [ ] 全体余额 = 分录求和、每条凭证借贷相抵(用例末尾核一次)。

### G6
- [ ] 复测 6 组全部结得完、金额逐分;报告追加一列:批内逐注固定三类每注从 3.00 降到多少、满批每批总数。**只报同机结构与比值**,不下时间结论。

### 守卫与证伪(**两个方向都要断**,每份报错点名被拆的那一项,≥ 6 份)
- [ ] 去掉批量 SQL 里的 `status = 'PENDING'` 条件 → 「重跑不双付」或「别人改掉的注单」那条红。
- [ ] 锚改成「`RETURNING` 返回的第一条」→ 守卫红(构造一个返回顺序与 id 顺序不同的输入喂锚的求法;锚的求法最好抽成纯函数,单测直接喂)。
- [ ] 后续汇总改成对「整批」而不是「返回的 id」做 → 「别人改掉的注单」那条红。
- [ ] 批量出口不走注册表校验(或另写一份扇出)→ 守卫红。
- [ ] 去掉批量 SQL 的 `tenantId` 条件 → 隔离用例红或 `scan-rawsql-tenant` 落到未登记档。
- [ ] `take: SETTLE_BATCH` 改成变量 → `test/lotterySettleBatchInjection.test.ts` ② 红(既有守卫,证一次它还在管)。
- [ ] 证伪在自己的 worktree 做,每次各自 `cp` 新备份,恢复命令里不许出现 `git`,恢复后 `cmp`;核对每份报错文案点名了被拆的那一项(纪律 ②ᵉ)。

### 隔离与裸 SQL
- [ ] 改前、改后各跑一次 `node scripts/scan-rawsql-tenant.mjs`(留档):新增的两条批量 SQL 落在「带租户条件」档。若落到需登记档,按 `.claude/rules/multi-tenant-isolation.md` 自检 7 在 `scripts/rawSqlTenantScopes.mjs` 登记并写出闸的原文片段。

### 收尾(判绿只认退出码;**在提交之后的 worktree 上跑**)
- [ ] `npm run typecheck` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减(先记开工基线);`npm run docs:check` → `EXIT=0`。
- [ ] `scripts/e2e-lottery.ts` 单独跑一次 `EXIT=0`(留档);`scripts/e2e-roundno-player.ts` 跑一次 `EXIT=0`(它断言六合彩派彩在钱包里显示期号,依赖四段式键)。

## 5. 文件触碰面

- 写:`src/lib/lottery.ts`(`settleDraw` / `voidDraw` 批内,及若需要的测试注入口)· `src/lib/analyticsEvents.ts` · `src/lib/` 下新纯模块(若把锚的求法抽出来)· `test/` 下新测试文件与 `test/lotterySettleBatchInjection.test.ts` · `scripts/e2e-lottery.ts` · `docs/inventory/bench-2026-09-18-lottery-settle.md`(追加一列)· `docs/flows.md` · `docs/product-architecture.md`(条件)· `scripts/rawSqlTenantScopes.mjs`(条件)· `docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t04/`
- **不碰** `runLotteryTick` 及其以下、`finalizeDraw` 以后的收尾、`src/lib/dispatchFanOutSpec.ts`、`src/lib/risk.ts`、`prisma/`、`scripts/bench-lottery-settle.ts`(只运行)、`scripts/dbScriptScopes.ts`、`scripts/test-rewards.mjs`、`docs/CHANGELOG.md`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;`git add` + 校验 + `git commit` 写在同一条命令里(纪律 ②ᶠ)。
- **资金**:先读 `src/lib/CLAUDE.md` 与 `.claude/rules/money-and-ledger.md`。金额只用 BigInt 最小单位;余额变动只经 `postJournal`(本单不改它);幂等锚语义逐字保留(PRD §4.5 不变量)。
- C 档:动手前过一遍 `.claude/rules/change-discipline.md`,在回报第 ① 段列「这次验证把什么恒定住了」(至少:并发 = 1 · 返回顺序 · 共享库上别人的 `lottery-tick`)。**改了写入点,先列消费方**:注单状态、`payoutCents`、`settledAt`、事件行、投递行各有谁读(期次报表、钱包流水、返水、营销活动、冲正),逐个确认不受影响。
- 隔离:`.claude/rules/multi-tenant-isolation.md` 自检 7(裸 SQL)。
- **共享库**:`betting_test` 是多个会话共用的;T02 实测过别的会话的 `lottery-tick` 会捡走测试库里处在「结算中」的期次(`verify/t02/试跑-别的进程并发结算被判定抓到.log`)。用例里期次进「结算中」后要么立刻自己结完,要么断言时容忍并说明;**不许清空任何全局表**(教训 L-141)。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 8 条逐条对本单第 4 节;指挥官在合并提交上独立复跑 `e2e-lottery`。
- 关卡验收(收口时一次,D-282 ④)复验 PO 验收清单第 1 条与 PRD §4「入账锚」「隔离」「G6」。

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
