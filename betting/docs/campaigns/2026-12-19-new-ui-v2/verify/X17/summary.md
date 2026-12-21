# X17 · 申请制活动过期仍可申请发钱 —— 复现、入口清单、口径证据(第一段)

> 档位 **C(资金规则)· 本段 T2**。基点 `4deb8ae`,分支 `cmdr/X17`。**本段一行产品代码没改**(`git diff 4deb8ae..HEAD -- src prisma` 为空)。
> 原始日志在本目录 `*.log`(不入库);一次性库 `betting_test_x17`,跑完已删(`db-create.log` / `db-drop.log`)。
> 复现脚本在工作区 `.tmp-X17/`(不入库),本文贴的是脚本输出原文摘录。修复方案见 `docs/prd/2026-12-21-promo-application-window.md`。

## 1. 复现结论:成立,而且钱真的进了玩家余额

夹具(`repro-before.log`,修前代码 = 基点):一个租户、一名玩家、两名操作员(提交人 `marketing.manage` · 批准人 `approvals.review`)。
三条**申请制**活动(DAILY 净亏返现 10%,要报名 `optIn`,`review.selfApply`),状态都是 ACTIVE,玩家 60 天前报的名;
玩家「昨天」(租户时区 +08,周期 `D:2026-12-21` = `2026-12-20T16:00Z`–`2026-12-21T16:00Z`)净亏 100000 分。三条活动唯一的差别是 `window.endsAt`:

| 活动 | endsAt | 此刻已过截止 | 被申请这一期整期在截止后 | 周期终点 > 截止 |
|---|---|---|---|---|
| A 整期在截止后 | `2026-12-18T16:00Z` | 是 | 是 | 是 |
| B 对照(期内) | 30 天后 | 否 | 否 | 否 |
| C 截止在被申请那天最后一毫秒(积木台存法) | `2026-12-21T15:59:59.999Z` | 是 | 否 | 是(晚 1ms)|

逐步结果(日志原文):

| 步骤 | A(已过期) | B(对照) | C |
|---|---|---|---|
| ① 报价 `selfApplyQuote` | `{"amountCents":"10000","blockReason":null}` **放行** | 同左 | 同左 |
| ② 玩家申请 `applySelf` | `{"ok":true,"created":true,"amountCents":"10000"}` **放行** | 同左 | 同左 |
| ③ 运营提交审批 `submitApplicationApproval` | `{"ok":true,"requiredCount":1,"appStatus":"SUBMITTED"}` **放行** | 同左 | 同左 |
| ④ 另一人批准 → 审批执行 `executeApprovedApplication` | `{"status":"APPROVED","approvals":1,"required":1}` **放行** | 同左 | 同左 |
| ⑤ 入账 | `RewardGrant` 10000 · 分录 `ADJUSTMENT` `EXTERNAL -10000 / USER +10000`,合计 0 | 同左 | 同左 |

`⑥ 玩家账户余额 = [{"type":"USER","balance":"30000"}]` —— 三笔各 10000 全部进了可提现余额。**A 是本单要修的那一笔**:活动 3 天前就结束了,
仍然报价、申请、提交、批准、入账一路放行。末行 `EXIT=0`(`repro-before.log`)。

### 1.1 对照:定时周期结算那条路对过期活动怎么做(同一日志 ⑦)

另起一个只有两条过期规则(endsAt 同 A)的租户,一条要审核、一条**不审核直发**,跑 `runSweepExecutorForTenant`:
`{"rules":2,"candidates":2,"granted":0,...,"heldForReview":0,...}`,申请单 0、发放 0。
→ 定时路径按时间窗整条跳过(`src/lib/promoSweepExecutor.ts:116-119`),**没有发现「过期后无需审批就自动发钱」的路径**(卡上「遇到即停」那一条未触发)。
附带观察:这次跳过**没有计数**(汇总里 `candidates:2` 而所有分档都是 0),运营看不出「因活动已结束跳过」—— 不在本单范围,写进 PRD §10。

### 1.2 补充实测:定时结算对「最后一期」的判法(`repro3-sweep-last-period.log`)

两条不审核的 DAILY 返现,只差 endsAt:E1 = 被结算那一期终点前 1ms(积木台 `PromoBuilder.tsx:934` `endOf('day')` 的存法)· E2 = 恰好等于那一期终点。

```
E1-终点前1ms 定时结算汇总 = {"rules":1,"candidates":1,"granted":0}
E2-恰为终点 定时结算汇总 = {"rules":1,"candidates":1,"granted":1}
```

→ 定时结算判的是「**被结算那一期的终点**是否晚于截止」(`endsAt < asOf`,`asOf = batch.end`)。
用积木台选「结束日」配出来的活动,**最后一天 / 最后一周的那一期定时结算不发**。这是现状,不是本单造成的;它直接决定 PRD §-1 第 3a 问的选项含义,已写进 PRD(第 3b 问另列)。

## 2. 入口清单(申请制这条路上能产生「待审批申请」或「据申请发钱」的全部入口)

取法:`grep -rnE 'promoApplication\.(create|createMany|update|updateMany|upsert|delete|deleteMany)' src scripts prisma`(写入点)+
`grep -rnE '\b(applySelf|selfApplyQuote|submitApplicationApproval|executeApprovedApplication|ensureApplication|rejectApplication|failApplication|cancelSelf|sweepStaleApplications|applicationsOf|applicationRuleFingerprint)\(' src`(调用方)+
`grep -rn 'grantSweepAward(' src`(发钱原语调用方)+ 审批闸 `approveRequest(` 调用方。行号为基点 `4deb8ae`。

| # | 入口 | 位置 | 做什么 | 现在判时间窗吗 | 要不要加(推荐) | 理由 |
|---|---|---|---|---|---|---|
| 1 | 报价 `selfApplyQuote` | `promoApplications.ts:163` | 算「上一期」该拿多少 | **否** | **加**(D-716) | 申请金额的唯一来源;判在算钱之前 |
| 2 | 玩家申请 `applySelf` | `promoApplications.ts:211`(只判 `status` `:219`) | 落一张 PLAYER 申请单 | **否** | **加**(D-716) | 经报价的 `blockReason` 拒(`:227`),不另写一份 |
| 3 | 运营提交审批 `submitApplicationApproval` | `promoApplications.ts:417` | PENDING → SUBMITTED,建审批单 | **否**(连活动状态都不判) | **推荐加**(PRD §-1 第 1(a) 问,不在 D-716 原话三处里) | 不加的话运营点「批准发放」照样成功,要等第二个人批了、执行时才失败 —— 白占一次审批,审批人看到的是一条注定失败的单 |
| 4 | 审批执行 `executeApprovedApplication` | `promoApplicationExec.ts:40`(只判 `status` `:56`),由 `approvalActions.ts:463-476` 调 | 真发钱(`grantSweepAward`) | **否** | **加**(D-716) | 最后一道;拒绝会经 `failApplication` 写回申请单 + 审批单 FAILED |
| 5 | 系统代建 `promoSweepExecutor` → `ensureApplication` | `promoSweepExecutor.ts:191` | 要审核的周期结算活动落 SYSTEM 申请单 | **是**(`:119` 整条规则跳过) | 不动(PRD 推荐把 `:119` 换成调同一个判定函数,行为不变) | 实测 ⑦ 过期规则 0 申请单 |
| 6 | 落单原语 `ensureApplication` | `promoApplications.ts:95` | createMany 占位 | 否 | **不加** | 只有 #2、#5 两个调用方,都在之前判;在这里判要它自己取 spec 与周期 = 第二份判定 |
| 7 | 发钱原语 `grantSweepAward` | `promoGrantCore.ts:71`,调用方只有 `promoApplicationExec.ts:73` 与 `promoSweepExecutor.ts:206` | 记账 | 否 | **不加** | 两个调用方各自在前面判;原语不认识「申请」 |
| 8 | 审批闸通用批准 `approveRequest` → `executeClaimed` | `approvals.ts:420` / `:482`,路由 `api/admin/approvals/route.ts:86` | 达标后调动作的 `execute` | 否 | **不加** | 通用闸,不认识活动;判定放业务执行器(#4)。没有批量批准入口 |
| 9 | 惰性作废 `sweepStaleApplications` | `promoApplications.ts:47` | PENDING 超 7 天 → EXPIRED | 不适用 | 不加(PRD §-1 第 6② 问 B 选项才扩) | 只落终态,不发钱 |
| 10 | 拒绝 / 撤回 / 执行失败 | `rejectApplication :393` · `cancelSelf :256` · `failApplication`(`promoApplicationExec.ts:98`) | 落终态 | 不适用 | 不加 | 不发钱;截止后仍应允许拒绝 / 撤回 |
| 11 | 只读 | `applicationsOf :266` · `listApplications :302` · `applicationCounts :352` · `applicationStats :377` | 展示(顺带惰性作废) | 不适用 | 不加 | 不产生申请、不发钱 |
| 12 | 夹具 | `scripts/e2e-approval-wiring-http.ts:292` 直接 `promoApplication.create` | E2E 造单 | — | 不加 | 测试夹具,不是生产入口 |

玩家页本身已按时间窗下线卡片(`promoPlayer.ts:523` `!windowEnded(...)`),所以过期后**正常操作点不到**「申请领取」;缺陷要靠直接打 `POST /api/promotions/apply`、
截止前打开着的旧页面,或运营在「活动审核」页处理截止前 / 系统代建的单子触发。#3、#4 是运营侧日常就会走到的。

## 3. 口径细节的代码证据(PRD §-1 第 3a / 3b / 3c 问的依据)

- **定时结算判的是「被结算那一期」**:`promoSweepExecutor.ts:116-119` `const asOf = batch.end; … if ((startsAt && startsAt > asOf) || (endsAt && endsAt < asOf)) continue;`
  —— `asOf` 是周期**终点**(`cashbackPeriods.ts:67` `previousPeriodTz` 的排他上界),不是「此刻」。终点晚于截止(哪怕 1ms)整条跳过。
- 「此刻」口径的现成判定是 `promoRules.ts:906` `windowEnded(spec, now)`(`endsAt < now`),玩家页下线卡片(`promoPlayer.ts:523`)与报名接口(`promoOptIn.ts:159`,X14)用的就是它。
  **同一个函数喂周期终点就是定时结算那一句的结束半边**:`windowEnded(spec, periodEnd)` ≡ `endsAt < periodEnd`。
- 积木台存截止 = 所选日期 `endOf('day')`(`PromoBuilder.tsx:934`)→ 23:59:59.999(浏览器时区),于是最后一期的终点恒比截止晚 1ms(§1.2 实测)。
- 卡上的例子「活动 12/31 结束,最后一个完整周期 12/25–12/31,玩家 1/2 才来申请这一期」:
  按此刻 → 拒(1/2 已过截止);按被申请周期、与定时结算逐字同口径 → 积木台存法下也拒(那一期终点 1/1 00:00 晚于 12/31 23:59:59.999),
  只有「截止恰为 1/1 00:00」的活动才给;按「周期起点不晚于截止」→ 给。三种结论各不相同,所以写成 PRD 选择题,不在本段定。
- 现在的报价只算「上一个已结束的周期」(`promoApplications.ts:168`),玩家**不能**挑周期申请 —— 截止之后能申请的永远只有「此刻的上一期」。

## 4. 生产只读核查 SQL(两个方向都断过)

SQL:`prod-check.sql`(本目录,入库;整段 `BEGIN TRANSACTION READ ONLY … ROLLBACK`,正文只有 SELECT)。PRD 附录 A 引用的是同一份。

在一次性库上跑(`prod-check-run.log`,repro 之后):

```
 x17-1797881750221 | ① 整期在截止后 | 1 | 1 | 10000 | 10000 | 2026-12-18 16:00:00+00     | ...
 x17-1797881750221 | ② 跨截止       | 1 | 1 | 10000 | 10000 | 2026-12-21 15:59:59.999+00 | ...
```

- **正方向**:① 档 = 1 条 / 10000 分,就是复现日志里 A 那一笔(`repro-before.log` A 的 `RewardGrant amountCents 10000`),差 = 0。
- **反方向**:B「期内申请、期内批准」那一笔(同样发了 10000)**不在任何一档** —— 逐笔对账 `prod-check-ledger.log`:`X17 B-对照期内 | APPROVED | … | 10000 | 10000 | … | — 正常(不计)`。
- ② 档那一笔是 C(积木台存法,周期终点比截止晚 1ms):定时结算今天会跳过它,所以单列一档,不混进 ①。
- 补夹具后再跑(`repro2-fixtures.log` → `prod-check-run2.log`):D「截止恰为周期终点、截止后才批」落 ③ 档 1 条 / 10000;存量查询对「玩家 2 在 A、B 上各一张 PENDING」
  只把 A 那张算进 `period_end_after_ends_at = 1 / cents_at_risk = 5000`,B 那张不算。
- 已知局限:周期起止由 `periodKey` + 租户时区推出(与 `cashbackPeriods.previousPeriodTz` 同口径);认不出的键单列「ⓧ」档,不静默丢。

## 5. 守卫草稿 `test/promoApplicationWindow.test.ts`

不连库:把 `prisma` 的**每一个**模型委托换成陷阱,只放行取活动 / 申请单 / 租户行 / 玩家名的几样读;任何越过时间窗闸的库访问都抛 `PastGate` 并带上「走到了哪一步」。
窗口外(此刻已过截止**且**被申请那一期整期在截止后 —— 两种口径都该拒)四个入口各一条;窗口内(截止在 30 天后)四个入口各一条反方向;替身自证一条;待 PO 定口径的三种情形 `test.todo` 占位。

| 项 | 结果 | 日志 |
|---|---|---|
| 提交形态(窗口外四条 `{ todo }` 且不执行断言) | `# tests 12` `# pass 5` `# fail 0` `# todo 7`,全部 `ok` | `guard-todo.log` |
| 去掉 todo(`X17_WINDOW_GUARD=run`) | `# fail 4`,四处各红一条且点名:① `selfApplyQuote 越过时间窗走到了算钱那一步({"kind":"pastGate","where":"gameRound.groupBy"})` · ② `applySelf 没有按时间窗拒绝(… "gameRound.groupBy")` · ③ `submitApplicationApproval 没有按时间窗拒绝(… "approvalRequest.create")` · ④ `executeApprovedApplication 没有按时间窗拒绝,会走到发钱(… "user.findMany")`;窗口内四条与替身自证仍绿 | `guard-red.log` |
| F1 窗口内夹具状态改 ENDED(模拟「入口提前拒」) | ②′ 红「窗口内的申请被拦了:活动当前不可申请」· ④′ 红「窗口内的审批执行被拦了:活动当前不是生效中,已停止发放」;①′ ③′ 不红 —— 报价不读状态、**提交审批不判活动状态**(本身是个发现,见 §2 #3),改用 F1b 证 | `F1-ended-status.log` |
| F1b ①′ 喂非周期结算 spec · ③′ 喂已提交的单 | ①′ 红「窗口内的报价被拦了:这个活动不支持申请」· ③′ 红「窗口内的提交审批被拦了:这张申请已处理,请刷新后查看」 | `F1b-early-refusal.log` |
| F2 替身不认 `tenantId`(承重入参) | 只 ⑤ 红(`deepEqual` 失败:别的租户查到了) | `F2-stub-ignores-tenant.log` |

三次证伪均先 `cp -p` 新鲜备份到 `.tmp-X17/F*-backup.ts.bak`,恢复用 `cp -p` + `cmp`(命令里无 git),三次 `*_RESTORED_CMP_OK`。

第二段转绿:删掉 `PENDING_STAGE2` 那一行(或置 null)。⚠️ 第二段按 PO 选的口径改代码时,入口拒绝要发生在陷阱之前 —— 若选「按被申请周期」,
提交审批 / 审批执行要从 `periodKey` 推周期终点,这一步只读租户行(替身已放行),不会误撞陷阱。

## 6. PRD 自审(`/prd-review` 判定表,两轮封顶)

本会话没有派子代理的工具,判定在同一会话里做(skill 原文:各条判的是「文档里有没有这句话」「两处一不一致」,同一会话判是安全的)。

**第一轮(13 条全判)**

| # | 结论 | 理由 / 证据 |
|---|---|---|
| 1 范围 | 通过 | PRD §-1 第 1 问(三处 D-716 已答;提交审批 / 开始前一侧为推荐增项,待 PO) |
| 2 归属 | 不适用 | 不新增页面、菜单、配置项(PRD §-1 第 2 问写明) |
| 3 口径 | 通过 | 第 3a(此刻 vs 被申请周期,三选项带代码证据 `promoSweepExecutor.ts:119` 与实测 `repro3-sweep-last-period.log`)· 3b · 3c · 3d 文案 |
| 4 与既有冲突 | 通过 | 第 4 问:定时结算 / 玩家页 / 报名接口三处既有口径与「以 3a 为准」 |
| 5 真金 | 通过 | 第 5 问:fail-closed、不设开关 |
| 6 存量 | 通过 | 第 6 问 ①② + 附录 A 存量段 |
| 7 幂等 | 通过 | §3.4:只加拒绝、不新增写入、不碰发钱锚 |
| 8 运营入口 | 通过 | §3.4:无新能力;拒绝原因落在两个既有页面 |
| 9 失败信号 | 通过 | §3.2「拒绝去向」逐条;定时结算跳过不计数列入 §10 |
| 10 消费方 | 不适用 | 不新增配置项 / 开关 |
| 11 内部自洽 | **不通过** | §-1 第 4 问写「选 B 时定时结算同批改调同一函数」,§5 却把 `promoSweepExecutor.ts:116-119` 的改动写成无条件;且 §5 那句「改调同一判定函数」没说开始一侧(`startsAt > asOf`)怎么办 —— 照字面做会把开始一侧删掉,定时结算行为就变了 |
| 12 外部留痕 | 通过 | 元信息「推翻:无」;不改 `2026-09-18-promo-p0-coverage` §3.3C 的任何结论;第二段回写 `flows.md` 写在 §5 |
| 13 必要性 | 通过 | §4.5 两项(周期键反解,仅 3a = B / C;`windowNotStarted`,仅 1(b))都服务「判定只许一份」,说得出调用方;无开关 / 双轨 / 迁移设施 |

不通过 1 条(≤2)→ 按 skill「轮次」改完直接定稿,不跑第二轮。已改两处:第 4 问改成「定时结算同批改调同一函数(无论 3a 选哪项行为都不变)」;
§5 那一行写明「结束一侧改调 `windowEnded(spec, asOf)`;开始一侧 1(b) 选加时改调 `windowNotStarted`,不选则 `startsAt > asOf` 原样保留」。
连带检查:§0「定时结算时间窗」一行写的是「推荐同批改成调同一个函数(行为不变)」,与改后一致,未改。
最后一行:**可开工**(指 PRD 草稿可以送审;产品代码仍须 PO 批后第二段才动)。

## 7. 收尾三绿与一次性库

| 命令 | 结果 | 日志 |
|---|---|---|
| `npm run typecheck` | `EXIT=0` | `typecheck.log` |
| `npm test` | `# tests 9820`(基线 9808 + 本单新文件 12 条 = 9820;其中 `# todo` 7 条来自本文件:窗口外 4 条 + 待 PO 定口径 3 条),`# fail 2`,`not ok` 17 条 = 已知 17 条(15 条 `# TODO PO 2026-09-24` + 规则 `paths:` 两条「反方向」),`EXIT=1` 只来自这 17 条 | `test.log` |
| `npm run docs:check` | `EXIT=0` | `docs-check.log` |

一次性库:建 `CREATE DATABASE betting_test_x17 OWNER betting` + `pg_dump -p 5432 --schema-only --no-owner betting_test | psql … betting_test_x17`(124 张表,与 betting_test 相同,`db-create.log`);
删 `DROP DATABASE betting_test_x17`,删后 `select datname from pg_database` = `betting / betting_test / postgres / template0 / template1`(`db-drop.log`)。
