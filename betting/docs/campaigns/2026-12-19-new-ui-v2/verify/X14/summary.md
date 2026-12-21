# X14 · 活动报名接口截止校验 —— 复现、消费方追踪、修法

> 档位 B · T2。基点 `1f44993`。原始日志在本目录 `*.log`(不入库)。一次性库 `betting_test_x14`,跑完已删。

## 1. 复现结论:成立

### 1.1 「过期但仍 ACTIVE」的窗口真实存在,而且**没有上限**

- `PromoRule.status` 的写入点只有 `src/lib/promoRuleAdmin.ts:390-392`(`transitionPromoRule`,基点行号),调用方只有
  运营点按钮的 `src/app/api/admin/promo-rules/[id]/route.ts:166` 与审批生效 `src/lib/approvalActions.ts:210`(只会改成 ACTIVE)。
  `promoRuleAdmin.ts:115`、`:214` 两处 `update` 不写 `status`。调度器里没有任何改活动状态的任务。
- 基点 `src/lib/promoPlayer.ts:237-249` `windowEnded` 的注释原话(本单原样搬到 `promoRules.ts`):「没有任何进程会把过期的规则自动改成 ENDED,所以时间到了之后它的 `status` 往往还是 ACTIVE」。
- 结论:`endsAt` 过了之后,活动会一直是 ACTIVE,直到运营手动点「结束」。窗口时长 = 运营多久想起来点,可以是永远。

### 1.2 实测(一次性库,修前代码)

`repro-before.log`:要求报名的充值活动,`endsAt` = 一小时前,`status = ACTIVE`。

| 观察 | 结果 |
|---|---|
| 玩家页 `listPlayerPromotions` 列出这条活动? | `false`(已下线) |
| `enrollSelf` | **成功**,`created: true`,报名表落 1 行 |
| 报名后此刻来一笔充值 → `RewardGrant` | 0 条(事件路径有时间窗闸,见 §2) |

修后同一脚本(`repro-after.log`):`enrollSelf` 拒绝「活动已结束,不能再参与」,报名表 0 行。

## 2. 报名表的消费方:过期报名会不会让它多发

`grep -rn "promoEnrollment\|enrollmentsOf\|enrollmentsForRule\|enrollmentCount" src`,逐个判。
记号:`E` = 报名时刻,`end` = `spec.window.endsAt`;过期报名即 `E > end`。

| 消费方 | 读法 | 过期报名会不会让它多发 | 依据 |
|---|---|---|---|
| 事件路径 `promoExecutor.ts:250` → `promoRuleEval.ts:281` | 事件时刻 ≥ E 才算 | **不会**。能算的事件 `occurredAt ≥ E > end`,而规则求值 `endsAt < asOf(=occurredAt)` 已跳过 | 实测 `repro-before.log` 末行 0 条 |
| 进度路径 `promoExecutor.ts:841`(游戏挑战) | 同上,推进进度时判 | **不会**。同一事件先过 `promoExecutor.ts:856` `endsAt < ev.occurredAt → continue` | 代码 |
| 定时周期结算 `promoSweepExecutor.ts:134` | E ≤ 本期起点才算 | **不会**。要算的那期起点 ≥ E > end,而 `asOf = batch.end` > 起点 > end,`:119` 整条规则跳过 | 代码 |
| **申请制报价 `promoApplications.ts:191`**(周期结算 + `review.selfApply`) | 同周期判据 `sweepCandidateVerdict` | **会算出钱**。`selfApplyQuote` / `applySelf` / 审批执行 `promoApplicationExec.ts:56` 都只看 `status`,**不看时间窗** | 修前实测 `repro-apply-before.log`:过期后报名成功,两天后申请上一期报价 `amountCents=10000 blockReason=null`;修后 `repro-apply-after.log` 报名被拒,报价 0 |
| 玩家页 `promoPlayer.ts:613`(基点行号;改后 603) | 卡片「你已于…参与」 | 不发钱(过期活动卡片已下线) | — |
| 后台列表 `api/admin/promo-rules/route.ts:53`、活动数据 `promoRuleStats.ts:146-159` | 报名人数 / 报了名没拿到钱 / 最近名单 | 不发钱;过期报名会**虚增**这几个数 | — |
| `reporting.ts:274` | 表名登记 | 不发钱 | — |

**申请制那一行要上报,不在本单修**:
- 过期报名这个入口,本单在 `enrollSelf` 关掉了,不动发放代码。
- 但申请制路径**本身**不判时间窗:截止**前**报过名的玩家,截止后仍能对截止之后的周期申请,运营批了就发。
  这与报名无关,是发放 / 审批路径的事(真金),按卡片「修法要动发放代码 → 停」,只报不改。
- **是否已经多发过**:本单只连一次性库,没有查生产库,不知道。条件是:有「周期结算 + 申请制」的活动、结束后仍 ACTIVE、并且运营批过结束之后周期的申请。

## 3. 修法

- `src/lib/promoOptIn.ts`:核对抽成纯函数 `enrollSelfRefusal(rule, now)`(原三道核对逐字搬进去),加第④道
  `if (windowEnded(parsed.spec, now)) return '活动已结束,不能再参与';`。`enrollSelf` 取一次 `now`,核对与落库用同一个时刻。
- `windowEnded`:原是 `src/lib/promoPlayer.ts` 的私有函数,**原样搬到 `src/lib/promoRules.ts` 导出**(函数体与原注释一字未改,
  只在注释末尾补了搬家原因);`promoPlayer.ts` 删本地定义、改从 `promoRules` 引。判定只有这一份。
  - **偏离卡片**:卡片写「只许导出、不改行为」。第一版照做(`promoPlayer.ts` 加 `export`,`promoOptIn` 从 `promoPlayer` 引),
    全量测试 4 个文件整文件加载失败(`fundsGateValues` / `fundsHardening` / `manualDepositSpec` / `mockFiatGate`,
    `ReferenceError: Cannot access 'DepositError' before initialization`;那一轮的全量日志在重跑前被我删了,没有留档)—— 因为 `promoPlayer` 本来就引 `promoOptIn`,
    反过来再引就成环,打乱了充值一族模块的初始化顺序。搬到两边都已经在引的 `promoRules.ts` 不新增任何引用边。
    行为不变的证据:函数体逐字相同(`git diff` 可见),玩家页 E2E ①–⑩ 照旧全绿。

**我选了什么、为什么**

1. **边界:截止那一毫秒仍能报,过一毫秒起不能报**(卡片 §2.5② 原文是「截止那一刻起不能报」)。
   理由:卡片同时要求「复用玩家页那一份、只许导出、不改行为」,而那一份是 `endsAt < now`;发放侧也是
   `endsAt < occurredAt` 才跳过 —— 截止那一毫秒的充值是算数的,那一毫秒报名也该算。改成「那一刻起不能报」
   就得改共用函数的行为(玩家页跟着变)或另写一份(违反一份判定)。积木台把结束日存成当天 `23:59:59.999`,实际差别只有这一毫秒。
2. **截止后已报过名的人再点:拒绝,不走幂等返回第一次时刻**。理由:幂等那段注释的意图是「活动开着时重复点不报错、
   不把起算点往后推」;运营点「结束」(status=ENDED)后已报名的人再点本来就被第②道拒绝,时间窗到期是「已结束」的第二个来源,
   按同一先例处理。拒绝不删不改已有报名行(E2E ⑪ 断言了这一点)。
3. 与活动开始前能不能报名无关,没动(卡片明确不做)。

## 4. 测试与证伪

| 项 | 结果 | 日志 |
|---|---|---|
| 新测试修前(终版代码去掉第④道与其 import,其余同终版;行为与基点一致) | ①②③ 红,点名「过期活动还能报名」「截止后一毫秒还能报名」「报名接口没有从 promoRules 引 windowEnded」;④ 绿(④ 钉的是顺序,抽函数时已成立) | `prefix-run.log` |
| 修后 新测试 + 原 `promoOptIn.test.ts` | 42 / 42 绿 | `fixed-run.log` |
| E2E `e2e-promo-opt-in.ts`(加第 ⑪ 组)× 2 | 11 组全绿 × 2 | `e2e-opt-in-1.log` · `e2e-opt-in-2.log` |
| F1 删第④道 | 单测 ①②③ 红(① 点名「过期活动还能报名」,③ 点名「报名核对里没有调 windowEnded」);E2E ⑪ 红「过期活动还能报名」 | `F1-unit.log` · `F1-e2e.log` |
| F2 `promoRules.windowEnded` 改 `<=` | 只 ② 红「截止那一毫秒被拒了:比较方向偏了一刻」 | `F2-unit.log` |
| F3 接口另写一份比较(不经 `windowEnded`) | 只 ③ 红「报名接口没有从 promoRules 引 windowEnded」 | `F3-unit.log` |

证伪恢复一律 `cp -p <备份>.log <原文件>` + `cmp`,三次均一致。

## 5. 三绿(终版代码)

| 命令 | 结果 | 日志 |
|---|---|---|
| `npm run typecheck` | `EXIT=0` | `typecheck.log` |
| `npm test` | `# tests 9808`(基线 9804 + 新增 4 = 9808),`not ok` 17 条 = 已知 17 条(15 条 `# TODO PO 2026-09-24` + 规则 `paths:` 两条「反方向」),`EXIT=1` 只来自这 17 条 | `test.log` |
| `npm run docs:check` | `EXIT=0` | `docs-check.log` |

一次性库:建 `CREATE DATABASE betting_test_x14 OWNER betting`,结构 `pg_dump --schema-only betting_test` 灌入;
跑完 `DROP DATABASE betting_test_x14`,删后回查见回报。
