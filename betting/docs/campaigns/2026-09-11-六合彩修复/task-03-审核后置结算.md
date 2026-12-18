# T03 · 审核通过那一下只置「结算中」,结算交后台任务续跑

> 战役「六合彩修复」第 3 单(**C 档** · 跨服务层 / 接口 / 后台页 / 定时任务判据,且动结算路径)。**本单自包含**,新会话零上下文可直接开工。
> 依据 **PRD `docs/prd/2026-09-11-lottery-fixes.md` §3.5(A5)**(已批、定稿冻结 · D-173),计划 `docs/campaigns/2026-09-11-六合彩修复/plan.md`(裁决 D-189)。
> **从 master `83c783df` 起分支**(含 T02 的双人作废与状态动作表),在自己的 worktree 里干活。

## 1. 背景

今天最后一名审核人点「审核通过」时,**整期结算在同一个 HTTP 请求里跑完**:

```
src/lib/lottery.ts:484    if (outcome.settled) await settleDraw(tenantId, drawId);
```

`settleDraw` 要分批事务逐(用户 × 玩法)派彩、回写汇总、发中奖信。期次大的时候这条请求会挂很久;运营看到的是转圈或超时,**而期次其实已经是「结算中」并被后台任务接着跑完了** —— 「点了报错但其实办成了」是最容易让运营重复操作的形态。

而**续跑这条路今天就在**,只是当成崩溃恢复用的:

```
src/lib/lottery.ts:1219   const stuck = await prisma.lotteryDraw.findMany({ where: { status: 'SETTLING' }, … take: 20 });
src/lib/lottery.ts:1221     try { await settleDraw(d.tenantId, d.id); } catch (e) { settleErrors++; note(e); }
src/lib/scheduler.ts:465  key: 'lottery-tick'  /  :467  intervalMs: 60_000
```

PRD §3.5 的决定:**让它成为唯一的结算入口**。延迟口径(PO 定 Q-A3 = A):**通常一分钟内,最慢约两分钟**,且**不新增任何并发路径**。

## 2. 范围 + 明确不做

### 2.1 服务层(`src/lib/lottery.ts`)

- `reviewDraw` 在最后一名审核人通过时**只把期次置为 `SETTLING` 并返回**,不再调 `settleDraw`。事务内的判定(`FOR UPDATE` 复检、挂起期间禁审核、录入人不能审核、不重复计)一个字不动。
- **返回值的语义必须同批处理** —— 这是本单最容易只改一半的地方。现在返回的是:

```
src/lib/lottery.ts:462    ): Promise<{ approvals: number; required: number; settled: boolean }>
src/app/api/admin/lottery/draws/[id]/route.ts:81-84   action === 'review' → jsonOk(r)
src/app/admin/lottery/LotteryClient.tsx:79   message.success(action === 'review' ? (j.data.settled ? '审核通过,已结算' : `已审核(${j.data.approvals}/${j.data.required})…`) : …)
```

  照原样改服务层的话,`settled` 永远是 `false`,于是**审核通过了却提示「已审核(2/2)」** —— 运营会以为没生效。返回值怎么表达由你定(改字段名 / 加字段 / 换成状态枚举都行),**但服务层、接口、页面文案三处要在同一个提交里对齐**,不许留一个语义已经变了的旧字段给别人踩(纪律 ③:改了写入点先列消费方)。页面提示按 PRD:**「审核通过,结算中」**。

### 2.2 后台开奖管理页(`src/app/admin/lottery/`)

- 列表那一行显示**「结算中」**(状态词与颜色已有:`src/lib/lotteryDrawActions.ts:151` `SETTLING: '结算中'`、`src/app/admin/lottery/LotteryShared.tsx:35` `SETTLING: 'purple'`)。
- **结算完自动变「已开奖」**:刷新后正确,还是页面自己轮询,**由你定**(PRD 原文「页面刷新或轮询,执行会话定」)。选了哪种、为什么,写进实机记录 —— 判据是**运营不会对着「结算中」以为卡住了**。若选轮询:只在页面上真有 `SETTLING` 行时轮,拿到结果即停,别常驻打接口。
- 「结算中」那一行**不给任何人工动作**(动作表已经是这样:`lotteryDrawActions.ts:114-117` 返回空,守卫 `test/lotteryVoidRequest.test.ts` ① 钉着)。**不许**为了「手动重试结算」加按钮 —— 抢过来就是双付。

### 2.3 追加护栏:结算中滞留要亮黄灯(**指挥官追加,PRD §3.5 未写,裁决 D-189**)

> ⚠️ **推翻指针(2026-09-17)**:本节「进入结算中超过 10 分钟就亮黄灯」的判据,已被 PRD `docs/prd/2026-09-17-lottery-settle-throughput.md` §3.4 改为「**10 分钟无进展**」(按批轮询分轮续跑之后,大期次合法地跨越多个 10 分钟;文案分「卡住 / 积压」)。本单为历史记录,以该 PRD 为准。

改成后置之后,**后台任务停了 = 所有审核过的期次卡在「结算中」,玩家奖金一分不到、而页面上一切正常**。这正是本战役要消灭的四类问题之一(「冻住退不出的钱」),而 T03 会亲手造出一个新的入口,所以同批要有信号:

- `runLotteryTick` 的 summary 加一项:**处于 `SETTLING` 且滞留超过 10 分钟的期数**(与现有 `staleClosed` 同形 —— `lottery.ts:1226-1228` 数的是「封盘超 2 小时还没录号」)。
- `src/lib/cronDegraded.ts` 的 `'lottery-tick'` 判据(`:444-458`)加一条:该数 > 0 → **黄灯**,文案要说得出**玩家奖金还没派出去**、以及这是机器该干没干成(不是等人干活)。既有三条(`settleErrors` / `laneErrors` / `staleClosed`)不动。
- **阈值 10 分钟的理由**(写进代码注释):tick 每 60 秒一轮、每轮最多 20 期,正常一两分钟就结完;10 分钟给足重试与积压余量,又远小于 `staleClosed` 的 2 小时(那一档是「该有人来干活而没人干」,这一档是「机器该干没干成」)。
- ⚠️ **时间锚要你自己核准**:`LotteryDraw` 有 `updatedAt @updatedAt`,但**如果 `settleDraw` 在结算过程中写过这一行,它就会被不断刷新、这个数永远是 0**(守卫全绿而护栏形同虚设 —— 纪律 ②⁶「走到那一行」还不够,初始状态要能显出差异)。你要么证明 `SETTLING` 期间没有别的写入,要么换一个不会被刷新的锚。**证伪必须两个方向**:造一期滞留超阈值 → 数出来 > 0 且卡片真的黄;造一期刚进 `SETTLING` → 必须是 0 且**不许黄**(常年黄着的行等于把整页关掉,`cronDegraded` 的两个方向本来就是这么钉的)。

### 2.4 端到端(`scripts/e2e-lottery.ts`)

- 既有用例里「审核通过 → 断言派彩到账」的那几处会断:审核完钱还没派。**必须显式跑一次 `runLotteryTick`** 让它结算完,再断言到账与中奖信 —— 这条路本身就是本单要验的东西。
- **不许**在用例里直调 `settleDraw` 来「让测试过去」:那把要验的维度整条恒定住了(纪律 ②‴ —— 上层路径掩盖下层守卫的缺失)。既有那两处直调是**另外两件事**,保留:`:265`(无 PENDING 的 no-op)、`:299`(对已 `SETTLED` 期次重跑,模拟竞态落败方)。
- 补一条:**审核通过后立刻**查期次 = `SETTLING`、玩家余额**未变**;跑 tick 之后 = `SETTLED`、余额到账、中奖信恰好一条。

### 2.5 守卫(`test/`)

至少四条,**逐条各自成立、不合并**(纪律 ②⁷),负向断言一律用 `test/sliceAt.ts` 的 `regionFrom` 取段(锚点丢了要炸,不许切出空串恒真 —— 纪律 ②ᵃ):

1. `reviewDraw` 函数体内**不许出现 `settleDraw` 调用**(也不许 `void settleDraw(...)` / `.then(` / `setTimeout` 这类 fire-and-forget 的写法);
2. `runLotteryTick` 里那条「续跑 `SETTLING`」**仍然在**(它现在是唯一入口,删了就是全体不结算);
3. 页面提示与服务层返回值**接线**:页面读的那个字段名 = 服务层返回的那个(纯函数守卫不覆盖接线,纪律 ②⁗);
4. 新降级判据两个方向(该黄的黄 · 正常的不许黄),按 `test/cronDegraded.test.ts` 既有形状加。

### 明确不做

- **不改 `finalizeDraw` 的 `SETTLING → SETTLED` 原子抢占,也不改定时任务租约** —— 「同一期只结算一次、中奖信只发一次」靠的就是它们(`lottery.ts:600-633`;`scheduler.ts` 的 `value='running'` 租约),PRD §3.5 与审核件 R-9 都已核过成立;
- **不改 `settleDraw` 内部**(分批、打码、场馆归属、返水那些一个字不动);
- **不新增并发路径**:不起新常驻进程、不在接口里 `setTimeout` / `queueMicrotask` / 不 await 地调结算、不加新队列表;
- 不碰期次管理页的作废流与 `lotteryDrawActions.ts` 的动作集合(T02 已合);不碰玩家侧注单状态文案(T10 的事);不碰历史开奖导入与玩法规则(T15 / T16);不碰敞口看板(T19 已合)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `src/lib/lottery.ts`(`reviewDraw` 后置 + tick summary 加滞留项) |
| 2 | `src/lib/cronDegraded.ts`(新判据 + 阈值理由注释) |
| 3 | `src/app/api/admin/lottery/draws/[id]/route.ts` · `src/app/admin/lottery/LotteryClient.tsx`(返回值语义与提示、「结算中」呈现) |
| 4 | 守卫(≥4 条,见 §2.5)+ 逐条证伪摘要 |
| 5 | `scripts/e2e-lottery.ts`(经 tick 完成结算的用例) |
| 6 | 文档回写(见下表)+ 实机记录 `docs/campaigns/2026-09-11-六合彩修复/verify/task-03/实机记录.md` |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过一遍,回报里逐行说命中没命中)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| `prisma/schema.prisma` | ❌ | 本单不动 schema、**不许** `db push` / `prisma generate` |
| 新增 / 改业务流程或账本副作用 | ✅ | `docs/flows.md` 六合彩结算那一段:审核 → 结算中 → 后台任务续跑(账本效果不变) |
| 新增模块 / 新文件落点 | ❌(条件) | 只加测试文件的话 AUTO 块不含 `test/`,不用动 |
| 新增功能 / 阶段推进 | ✅(一句) | `docs/product-architecture.md` 六合彩那节若写了「审核即结算」要改 |
| 已实现功能 → `features.gen.py` | ❌ | 不是新增功能(同一件事换了执行时机) |
| **玩家侧规则 / 状态词 / 口径** | ✅ **要核** | `docs/knowledge-base-player.md` —— 中奖到账从「审核那一刻」变成「开奖后很短一会儿」。**先读它顶部的写法约定**(不写具体数值),再定措辞;里面若已有「多久到账」的说法,改它;没有就按约定补一句。AI 客服拿旧说法回答玩家,页面上看不出来 |
| 新增 npm 脚本 / 常驻进程 / 运维动作 / env | ❌(自己判) | 没有新的常驻进程;`worker` 本来就要常驻、已在交接文档里。若你认为新增了「人必须记得做的一步」,就写进 `docs/handover-deployment.md` 并说明 |
| 新增 / 改后台页面 | ✅ | 实机(§4) |
| CHANGELOG | ❌ | **别写** —— C 档这一条由指挥官在合入时写 |

## 4. 完成判据

- [ ] 审核通过的请求**立刻返回**、提示「审核通过,结算中」;期次进 `SETTLING`;续跑完成后赢家到账、中奖信恰好一条;同一期不会被结算两次(PRD 验收 A5)。
- [ ] 返回值语义在服务层 / 接口 / 页面三处对齐,没有残留一个含义已变的旧字段。
- [ ] 「结算中」那一行不给任何人工动作;页面在结算完成后变「已开奖」(刷新或轮询,记录里写明选了哪种)。
- [ ] 滞留护栏两个方向都证伪过:滞留超 10 分钟 → 数 > 0 且服务状况页那张卡变黄、文案说得出「奖金还没派出去」;刚进 `SETTLING` → 数 = 0 且**不黄**。时间锚不会被结算过程刷新(给出你的证据)。
- [ ] 守卫 ≥4 条,**每条各自证伪一次**,且每次的**报错文案点名被拆掉的那一项**(纪律 ②ᵉ:点不到名的红不算数)。
- [ ] 全量验证:`npx tsc --noEmit` → `EXIT=0`;`npm test` → `EXIT=0`(`# tests` 只增不减,基线 **4716**);`npm run docs:check` → `EXIT=0`;`npx tsx scripts/e2e-lottery.ts` → `EXIT=0`。**判绿只认退出码**,采证一律 `cmd > f 2>&1; echo "EXIT=$?"`,不用 `head` 判成败(纪律 ①″)。
- [ ] **实机**(C 档不许免):在 `betting_test` 起你自己分支的实例(`next dev`,设 `NEXT_DIST_DIR`,别碰共享 `.next`),自造租户 + 一期:
  - 建期 → 开盘 → 两个玩家各下一注(一注会中、一注不中)→ 封盘 → 录号 → 两名审核人通过;
  - 计时:点「审核通过」到请求返回的耗时;返回后期次显示「结算中」、玩家余额**还没**变;
  - 等后台任务跑完(≤2 分钟):期次变「已开奖」、中奖玩家余额到账、站内信一条、金额与账本一致;
  - 服务状况页看「六合彩封盘与开奖」这张卡:正常情况下**是绿的**;再造一期滞留态看它变黄;
  - **表格没被撞坏**(协议 §8.3 第 7 条,这一页多了「结算中」这一档呈现):量开奖管理页那张表在 **1350 / 1920** 两档的**各列宽度**、**`scroll.x` 与各列宽之和是否相等**(不等会让右侧固定列盖住左邻列、或挂无谓**横滚**条)、以及**行高**,与 T14 的基线逐格比对(`docs/campaigns/2026-09-11-六合彩修复/verify/task-14/实机记录.md`:开奖管理 1350 → 1079、1920 → 1649、行高 44.6);对不上要先解释差在哪,再说是否可接受;
  - 控制台零报错;记实例端口、`NEXT_DIST_DIR`、起实例时的提交哈希(纪律 ①′:端口上有人应答 ≠ 应答的是你);
  - 夹具跑完删掉并回查残留为 0。**本机 `betting` 库 `test1` 的 2026-090 期一个字节都不许碰。**

## 5. 文件触碰面

```
src/lib/lottery.ts            (reviewDraw · runLotteryTick 的 summary)
src/lib/cronDegraded.ts       (lottery-tick 判据 + 阈值注释)
src/app/api/admin/lottery/draws/[id]/route.ts
src/app/admin/lottery/LotteryClient.tsx  (+ 同目录共享件,若返回值类型在那里)
test/                         (新守卫;cronDegraded 既有测试加两条)
scripts/e2e-lottery.ts
docs/flows.md · docs/product-architecture.md · docs/knowledge-base-player.md(按 §3 回写表)
docs/campaigns/2026-09-11-六合彩修复/verify/task-03/  (新)
```
**不碰**:`prisma/schema.prisma`、`src/lib/lotteryDrawActions.ts` 的动作集合、`src/app/admin/lottery-draws/`(期次管理页,T04 / T08 要用)、`src/lib/lotteryConfig.ts`(T04)、`src/lib/platformReports.ts`(T20)、`src/app/admin/lottery/LotteryReports.tsx`、`docs/CHANGELOG.md`、`docs/roadmap.md`、`plan.md`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- src/lib/ src/app/admin/lottery/ src/app/api/admin/lottery/ test/ scripts/` —— 有在途改动就停下来回报,别在别人的在途文件上开工。
- **只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;**暂存区校验与 `git commit` 写在同一条命令里**(共享工作树,索引是别人也会动的可变状态,纪律 ②ᶠ):
  `git add <你的路径…> && test "$(git diff --cached --name-only | wc -l)" -eq <N> && git commit -m '…' || { echo '暂存区里有别人的文件,未提交'; exit 1; }`
- 不合并、不推远端、不动 master;不在共享 `.next` 上 `build`;**不跑 `prisma generate` / `db push`**(本单不动 schema);实机只连 `betting_test`。
- **守卫红了三不许一必须**(纪律 ②ᵈ):不许改判定、不许加豁免、不许改被扫内容的措辞让它绿;先判红得对不对,红对了就修真问题或**原样上报**(修不了也留着红)。
- 证伪:每次各自 `cp` 一份**新**备份,恢复那条命令里**不许出现 `git`**(纪律 ②⁵);证伪期间不起构建(纪律 ②⁵′)。
- 资金路径动手前读 `.claude/rules/money-and-ledger.md`;后台页读 `.claude/rules/admin-design.md`。

### 提交
```
T03 六合彩审核通过后结算后置:审核只置「结算中」,由后台任务续跑;结算中滞留超 10 分钟亮黄灯
```

## 7. 验收方式

- 指挥官在独立 worktree 检出你的提交跑四项(typecheck / 全量 / docs:check / 六合彩 E2E),读守卫与证伪摘要、读实机记录。
- **回报固定五段**:① 做了什么 ② 物证(逐条 `EXIT=`;守卫逐条证伪的报错文案;实机记录路径与关键计时)③ 停下来的问题(🟡 / 🔴 都上报,不要自己改 PRD 口径)④ 未做的与原因 ⑤ 自曝。**回报第一句声明档位(C)与理由。**
- 出界改动(派单 §5 没点名的文件)一律**先上报再动**;确实是必然连带的,在回报里单列一节说清为什么。
