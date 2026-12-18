# T36 · 三类存量差错进差错台：历史未匹配流水行、SGPay 金额不符 / 二次到账、未处置的归集验真失败，由 10 分钟巡检自动补建

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Sonnet 5(D-430)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md` §-1a「存量怎么办」(第 88–100 行):未匹配结算行 → 挂账;`SweepRecord` MISMATCH 且未处置 → 建单、已处置的不建;SGPay `MISMATCH` 单 → 建单;
> - 台账 D-462(拆分与「存量用不可自愈细类」)· D-473 ②(归集分级)· **D-481**(本卡指挥官代定的口径，见第 1 节末)。
>
> 前置:T5 / T34 / T35 / T37 / T6ab 已合本地 master。
>
> 流程档 **C**(差错服务 + 跨租户巡检 + 新的严重单来源)· 验证档 **T2**(判定只是「有没有单 + 归哪一类」,建单复用现成的 `openOrRecur` / `findOrBuildSweepException`)。**本卡不改表结构**,一段做完。执行者在回报第一句声明档位，可推翻。

## 1. 背景

差错台是对账的唯一处置面。T5 / T35 上线后，**新产生**的流水挂账、归集验真失败都在同一事务里建单。但有三类事实不在差错台上:

| 来源 | 现在在哪 | 为什么没有单 |
|---|---|---|
| 历史结算行:`SettlementLine.outcome IS NULL` 且 `matched = false` | 「导入即入账」时期的批次 | 那时还没有差错台;T5 只给新导入的行建单 |
| SGPay 单:`DepositOrder.reconStatus = 'MISMATCH'` | 入账时标记(`deposits.ts:928-930`),资金告警能看到(`fiatAlerts.ts:92`) | **到今天为止每一张都没有单，而且上线后还会继续新增** —— 入账路径不建单,D05 逐笔复核要到 T10 才做 |
| 归集:`SweepRecord.status = 'MISMATCH'` 且 `acknowledgedAt IS NULL`,且没有 D03 单 | T35 之前验真出来的行 | T35 只在验真当下建单;存量行要等运营点按钮才「找到或建出」 |

**D-481 代定(PO 可推翻)**:
1. **不做一次性脚本，改为挂在现有「对账差错台升级与告警」巡检(每 10 分钟,`scheduler.ts` 的 `recon-exception-escalate`)里自动补建。** 理由:SGPay 那一类在 T10 之前会持续新增，一次性脚本跑完第二天就又不全;而巡检自动补建，没有「人必须记得去跑一次」的步骤，也就没有漏跑静默失效的形态(交接文档、一次性动作登记表都不需要加)。三类用同一个入口，逻辑一份。
2. **SGPay 一张单可能两种原因同时成立**(实付 ≠ 下单额;同一张单又到账了一次，后台已并列显示 `duplicateArrival`,`adminDepositList.ts:176-190`),两种分开建单:
   - 金额不符 → D05 `amount_diff`(一般);
   - 二次到账 → D05 `ours_missing`(严重:对方多了一笔到账，我方没有入账，钱在平台手里、要退或补)。**这一条的严重度已问 PO**,答案回来前按严重做，改只改映射一行;
   - 标了 MISMATCH 但既没有到账证据(`sgpaySpec.ts` `recordedArrival` 返回 null)也没有二次到账痕迹 → 仍建 `amount_diff`,差额留空，写明「判不了」。**不许因为判不了就不建。**
3. **收敛条件(两套并存的面，合入清单第 6 条)**:T10 做 D05 逐笔复核时接管 SGPay 这一类，本卡的 SGPay 补建分支随 T10 删除;dedupeKey 格式由本卡定死(见第 2 节),T10 必须沿用，否则同一事实会出现两张单。

## 2. 范围 + 明确不做

### 做

1. **新文件 `src/lib/reconStockBackfill.ts`**(`server-only`)+ 纯层 `src/lib/reconStockBackfillSpec.ts`:
   - 入口 `backfillStockExceptions({ now, tenantId?, pageSize? })`,返回按来源 × 细类的计数、跳过数、失败数、`truncated`。
   - **三类的候选条件**(全部按租户查;巡检不传 `tenantId` 时跨租户，按 `crossTenantSweeps.ts` 登记):
     - 流水行:`outcome IS NULL AND matched = false`,并且**没有** `DepositOrder.settlementLineId = 该行 id`(D-462 反查，防旧机制漏写 `matched`)。
     - SGPay:`method = 'FIAT' AND channel = 'sgpay' AND reconStatus = 'MISMATCH'`(以现有代码判定 SGPay 单的写法为准，不另造条件)。
     - 归集:`status = 'MISMATCH' AND acknowledgedAt IS NULL`,且没有 `dimension = 'D03'` 且 `sweepId = 该行 id` 的差错单。
   - **dedupeKey(写死,T10 沿用)**:
     - 流水行:`D08:suspense:line:<SettlementLine.id>`,`settlementLineId` 填该行、`orderId` 空;
     - SGPay 金额不符:`D05:amount_diff:order:<DepositOrder.id>`;
     - SGPay 二次到账:`D05:ours_missing:order:<DepositOrder.id>`;
     - 归集：直接调 `sweepVerify.ts` 的 `findOrBuildSweepException`(T35 已有，原因码从 `verifyNote` 反推，不另写一份)。
   - **已有单就跳过，不调 `openOrRecur`**:先按 dedupeKey 查，**任何状态的单(含已关闭、已自愈)都算有**。原因：`openOrRecur` 对已有单会加复现次数、对已关单可能重开 —— 巡检每 10 分钟跑一次，不跳过就是每 10 分钟给同一张单 +1、或把运营关掉的单重新打开。
   - **差额**:
     - SGPay 金额不符:`diffMinor = 实付 − 下单`(CNY 分,`BigInt`,正数 = 玩家多付),`diffUnit = 'CNY'`;`diffUsdCents` 用仓库已有的按锁定牌价换算函数，没有现成的就留空并在回报里写明，不许新写一份换算;
     - 二次到账：取 `sgpayDuplicates` 最近一条的 `diff`(若有)按同一口径，否则留空;
     - 流水行：不算差额(挂账单本来就没有「我方」那一边),留空;
     - 实付金额只从 `recordedArrival` 取(它已经处理了新旧两种落库位置)。
   - 快照:`oursSnapshot` / `theirsSnapshot` 写足运营排查要的字段(订单号、下单额、实付、牌价、SGPay 单号 / 流水行的批次、参考号、金额、币种),`actorLabel` 写「系统 · 存量补建」。
   - **分页与上限**:照 T37 `selfHealOpenExceptions` 的做法，按 `id > cursor` 值游标分页，每类设单轮上限，撞上限置 `truncated`,下一轮接着补。
   - **建单失败**:单行失败只记失败数与日志，不中断其余行;失败数进巡检结果(巡检结果本来就进服务状况页，失败要看得见)。
2. **接进巡检**:`reconExceptionEscalate.ts` 的 `runReconExceptionEscalationSweep` 最前面(在 T37 自愈之前)调一次，结果并进 `summary`。放最前面的理由：新补出来的严重单要在**同一轮**里走「新严重单通知」。
3. **纯层**(`reconStockBackfillSpec.ts`):SGPay 一张单 → 该建哪几类单(0 / 1 / 2 张)、各自差额;流水行 / 归集行是否算候选。只吃数据、不碰库。
4. **守卫**:
   - 本卡三个 dedupeKey 前缀写成导出常量，纯层测试逐字断言(T10 改前缀会红，红了才会去读第 1 节的收敛条件);
   - 新增的跨租户查询在 `crossTenantSweeps.ts` 登记(现有守卫会逼)。
5. **文档**:`docs/flows.md`(差错台一节加「存量补建」一小段:三类来源、写死的 dedupeKey、已有单跳过、随 T10 收敛)· `docs/product-architecture.md` 一句 · `docs/modules.md`(`docs:sync`)· CHANGELOG 一条。

### 明确不做

- 不改入账路径(`deposits.ts`)、不改 `fiatAlerts.ts`、不改 SGPay 的 `reconStatus` 写法。
- 不写一次性脚本、不登记 `oneTimeOpsSpec.ts`、不改 `handover-deployment.md`(理由见第 1 节 D-481 ①;若你认为仍有人必须手动做的一步，停下报告)。
- 不改 `openOrRecur` / `findOrBuildSweepException` / `KIND_REGISTRY` 的判定与严重度。
- 不给已处置(`acknowledgedAt` 非空)的归集行建单;不给 `outcome` 非空的流水行建单(T5 已处理)。
- 不做 D05 逐笔复核(T10)。
- 不写分录(对账体系不写分录,ADR-20)。

## 3. 交付物与取证

- 至少一个提交，不 amend。
- 留档 `docs/campaigns/2026-09-02-对账优化/verify/t36/`:
  - 所有原始日志存 `.log`(被 gitignore,留在工作区磁盘上供核验,L-187);
  - 另写入库的 `证伪摘要.md` 与 `live-verify.md`。

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema | ❌ | 不改表 |
| flows | ✅ | 差错台一节加「存量补建」 |
| modules | ✅ | 仅 `docs:sync` |
| product-architecture | ✅ | 一句 |
| rules | ❌ | 不改资金规则 |
| handover / knowledge-base-player | ❌ | 没有人工步骤(D-481 ①);玩家不可见 |
| 后台页面 → 实机 | ✅ | 差错台，见第 4 节 |
| CHANGELOG | ✅ | 一条 |
| reporting.ts | ❌ | 不改 schema |

### 取证(本地 master `17e67c23`,2026-09-26,指挥官核过)

```
prisma/schema.prisma:2236-2259            SettlementLine:outcome 可空(null = 导入即入账时期)· matched · matchedOrderId
prisma/schema.prisma:1711-1716 / :1793    DepositReconStatus(MISMATCH)· DepositOrder.reconStatus
prisma/schema.prisma:1822                 DepositOrder.settlementLineId(旧机制的反查)
src/lib/deposits.ts:928-930               SGPay 入账：实付 ≠ 下单 → MISMATCH;入账路径不建差错单
src/lib/fiatAlerts.ts:85-92               二次到账写 metadata.sgpayDuplicates(含 diff);MISMATCH 进资金告警
src/lib/sgpaySpec.ts:378-392              recordedArrival:实付从 sgpayCredit.receivedAmount,旧单回落 snapshot.actual_amount;null = 判不了
src/lib/adminDepositList.ts:176-190       后台把「金额不符」与「二次到账」并列显示
src/lib/sweepVerify.ts:347-370            findOrBuildSweepException(T35,存量行按 verifyNote 反推原因码)
src/lib/reconStatementImport.ts:173-175   T5 新导入的 dedupeKey 格式(存量刻意不用它，按行建)
src/lib/reconExceptionSpec.ts:33-37       ours_missing / amount_diff 的维度、严重度
src/lib/reconExceptionEscalate.ts:305-315 巡检入口;T37 自愈在第 0′ 步
src/lib/scheduler.ts:876-884              recon-exception-escalate,每 10 分钟
本机存量(D-462 只读):betting 三类都是 0;betting_test 有 3 张 SGPay MISMATCH、结算行 0
```

## 4. 完成判据

**档位 T2**。基线由指挥官在派单消息里给出;15 条 todo 按 ADR-54 照跑照报，不许改。收尾写「基线 + 新增 − 删除 = 终数」;新 E2E 会让 `test/e2eCleanupGuard.test.ts` 自动多出 ④ / ⑪ 两条，照实写进算式。

### 先证明测量工具是对的

纯层逐格断言:
- SGPay:只有金额不符 → 1 张 `amount_diff`;只有二次到账 → 1 张 `ours_missing`;两者都有 → 2 张;都判不了 → 1 张 `amount_diff`、差额空;实付 = 下单且无二次到账 → 0 张(不该被标 MISMATCH 的防御格);
- 差额正负各一格(`"720.00"` vs `"700"`,`"680"` vs `"700"`);
- 三个 dedupeKey 前缀逐字。

### 行为(服务层 E2E,新脚本 `scripts/e2e-recon-stock-backfill.ts`)

1. 夹具租户里造:2 条历史流水行(`outcome` 空、`matched = false`)、1 条被旧机制反查到的流水行(`matched = false` 但有订单 `settlementLineId` 指向它)、1 条 T5 时期的行(`outcome` 非空)、SGPay 四种形态各一张、归集 MISMATCH 未处置 1 行 + 已处置 1 行 + 已有 D03 单 1 行。
2. 跑一次补建 → 恰好建出：流水 2 张 `suspense` · SGPay 按纯层表(含 1 张严重)· 归集 1 张;另外几条都不建。细类、严重度、差额、`settlementLineId` / `orderId` / `sweepId` 逐张断言。
3. **再跑一次 → 一张不增，已有单的复现次数不变、`updatedAt` 不变。**
4. 运营把其中一张关掉 → 再跑 → 仍是关闭，不被重开。
5. **巡检接线不在 E2E 里跑全库入口**(共享库 `betting_test` 里有别的租户的 SGPay MISMATCH 单，跑全库会给别人的数据补建单)。改为单测钉住:`runReconExceptionEscalationSweep` 第一步调用补建、且排在「新严重单通知」那一步之前，补建结果并进 `summary`。
6. 构造一行建单失败 → 其余行照建，失败数 = 1、在返回结果里。
7. 分页：把单轮上限调小(参数注入)→ 第一轮 `truncated = true`,第二轮补齐，总数不重不漏。
8. **隔离**:另一个夹具租户 B 的存量只建在 B 名下;带 `tenantId = A` 调用时不碰 B。
9. **不动钱**:全程分录数、余额不变。

### 实机(1440;自己的实例、`betting_test`、自己的夹具租户)

- 差错台：三类补建单都在列表里，筛得出(D08 挂账 / D05 金额不符 / D05 对方有我方无 / D03);抽屉里快照字段可读、差额显示对(CNY 与美元)。
- 控制台零报错。列宽 / 横滚 / 行高：未改，量一次确认。
- 读者：租户财务 / 运营。中心托管与自托管各写一句。
- 用完删夹具并回查为 0。**不借用现成租户**。

### 证伪(3 份，日志最后一行必须是 `EXIT=1`,用 `; echo EXIT=$? >> 日志` 追加，报错点名被拆项)

1. 去掉「已有单就跳过」直接调 `openOrRecur` → 行为 3 或 4 红;
2. 去掉流水行的 `settlementLineId` 反查条件 → 行为 2 红(多建一张);
3. 查询去掉 `tenantId` 条件(带 `tenantId` 调用时)→ 行为 8 红。

恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`。

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(在提交之后的 worktree 上跑)。
- L-181:`runReconExceptionEscalationSweep` / `findOrBuildSweepException` / `openOrRecur` 的全部调用方逐个核;`test-rewards.mjs` 里名字带「差错」「归集」「流水」「SGPay」「升级」的 E2E 全部实跑，原始日志存 `verify/t36/`。
- 已知旧红:`scripts/e2e-approval-semantics-http.ts` 第 ⑦ 段(别的会话在修,**不许在本卡改**);跑到时如果还红，写明「已知旧红，非本卡引入」。

## 5. 文件触碰面

**写**:
- `src/lib/reconStockBackfill.ts`(新)· `src/lib/reconStockBackfillSpec.ts`(新)
- `src/lib/reconExceptionEscalate.ts`(只在入口最前面加一步、并进 summary)
- `src/lib/crossTenantSweeps.ts`(登记)
- `test/`(新纯层测试;同步现有测试，不许放宽)
- `scripts/e2e-recon-stock-backfill.ts`(新，登记 `dbScriptScopes.ts` 与 `test-rewards.mjs`)
- `docs/flows.md`(或分册)· `docs/product-architecture.md` · `docs/modules.md`(仅 `docs:sync`)· `docs/CHANGELOG.md` · `docs/changelog/`
- `docs/campaigns/2026-09-02-对账优化/verify/t36/`

**不碰**:
- `prisma/` · `src/lib/deposits.ts` · `src/lib/fiatAlerts.ts` · `src/lib/sgpaySpec.ts`(只 import)· `src/lib/sweepVerify.ts`(只 import)· `src/lib/reconExceptions.ts`(只 import)· `src/lib/reconExceptionSpec.ts` · `src/lib/oneTimeOpsSpec.ts` · `src/lib/scheduler.ts` · 记账执行层
- `docs/handover-deployment.md` · `.claude/rules/` · `docs/prd/` · 本战役 `plan.md` · `docs/inventory/overview-2026-09-10.html`

## 6. 规矩摘要

- **第一步：祖先校验**(L-179):`git merge-base --is-ancestor <派单提交> HEAD`;不通过且工作区干净 → `git switch -C "$(git branch --show-current)" <派单提交>` 再校验;还不通过就停下报告。
- **并行会话四条**:
  - 只 `git add` 自己动过的路径，禁 `git add -A` / `git add .`;
  - 不认识的路径不碰;
  - 验证与证伪在自己的 worktree 做;
  - 别人在途的文件一个都不许动(含 `git stash`)。
- 凡本单要写的 `docs/*.md`,开工前 `git status` 查，在途的不碰、退回指挥官。
- `git commit` 前 `git diff --cached --stat`;add + 校验 + commit 写在同一条命令里;不 amend;单个 `-m`。
- **worktree 里绝不跑 `prisma db push` · `prisma generate` · `npm run build`**。
  - 后果(L-185):build 会在 `.next/standalone/` 留下指向全机共享 `node_modules` 的软链，下一次 `next dev` 清理 `.next` 时会把它整个删空，本机所有会话一起停摆。
  - 起服务一律用 `PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p <端口>`(不用 npx),起之前和关掉之后都 `rm -rf .next`,关掉用 `pkill -f "next dev -p <端口>"`。
- `node_modules` 没软链先补;E2E 需要 `.env` 就软链主树的 `.env`,**绝不提交它**。
- **C 档**:
  - 动手前 Read `.claude/rules/change-discipline.md`,回报列「这次验证把什么维度恒定住了」。
  - 动 `src/lib/` 前读 `src/lib/CLAUDE.md` · `.claude/rules/money-and-ledger.md`(含「对账体系不写分录」)· `.claude/rules/multi-tenant-isolation.md`。
  - 金额一律 `BigInt` 最小单位;业务拒绝抛 `DomainError` 子类。
- **资金红线**:补建只写差错单，绝不 `postJournal`(ADR-20)。
- **共享库**:`betting_test` 的夹具只在自己的租户里;不借用现成租户;不许写任何无 `tenantId` 的全局单例表(L-170)。**巡检入口是跨租户的**:E2E 一律带自己夹具租户的 `tenantId` 调 `backfillStockExceptions`,**不许调全库入口**(会给共享库里别人的数据补建单);收尾删掉自己租户名下的全部差错单。实机用自己的端口(不要 3000),先探端口。
- 原始日志存 `.log`;判绿只认 `; echo EXIT=$?`;本机 shell 是 zsh(变量后紧跟冒号写 `${B}`)。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验(T2:读 diff + 树恒等 + 复证 1 份;第 8 条逐条对本卡第 4 节)。
- 第一步先 `ls verify/t36/`,没有原始日志直接退回(L-187)。
- 一期关卡 G1 与 PO 走查带上：一张 SGPay 二次到账单从补建到双人关单走完。
