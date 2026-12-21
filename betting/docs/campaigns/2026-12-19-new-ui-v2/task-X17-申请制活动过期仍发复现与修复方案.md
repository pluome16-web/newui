# X17 · 申请制活动过期仍可申请发钱:复现 + 修复方案 PRD 草稿(战役外 · §7 Q13 = A · 第一段只读产品代码 · T2)

> PO 2026-12-21 答 §7 Q13 选 A(经卡片 Allow 转来):「另开单,报价 / 申请 / 审批执行三处都按活动时间窗判,过期就拒」(D-716)。改的是**发放前置闸**,按 CLAUDE.md 分档属 **C 档(资金规则)**:PRD 由 PO 批了才许动产品代码。本单是**第一段**,先例 X1(D-686「先复现再修」):**只读产品代码**,产出复现证据 + 修复方案 PRD 草稿 + 生产只读核查查询。派单模式:自动(协议 §8)。

## 1. 背景

- X14(D-714)修「过期后还能报名」时查出:申请制活动(周期结算 + 玩家申请、运营审批)的报价 `selfApplyQuote`(`src/lib/promoApplications.ts:163`)、申请 `applySelf`(`:211`,只判 `status !== 'ACTIVE'` 于 `:219`)、审批执行 `promoApplicationExec.ts:56`(只判状态)**都不看活动结束时间**;系统里没有任何进程到点把活动改成已结束(X14 `verify/X14/summary.md` §1)。
- 后果:截止前报过名的玩家,截止后仍能申请截止**之后**那些周期的钱,运营批准就发。X14 在一次性库实测:报价 `amountCents=10000 blockReason=null`(`verify/X14/repro-apply-before.log` 在 X14 的工作区,已删;摘录见 `verify/X14/evidence-excerpts.txt`)。
- 定时周期结算那条路已经按时间窗跳过整条活动 —— PO 选 A 就是要申请这条路与它同一口径。

## 2. 范围 + 明确不做

**做(只读产品代码,可写测试 / 脚本 / 文档):**
1. **复现**:在一次性库 `betting_test_x17` 里造一条申请制活动(要求报名)、玩家截止前报名、活动 `endsAt` 已过但仍 ACTIVE,分别调报价 → 申请 → 审批执行,记录每一步是否放行、最终是否入账(真记账走 `postJournal` 的话看分录)。
2. **逐个列入口**:申请制这条路上**所有**能产生「待审批申请」或「据申请发钱」的入口 —— 不止卡上点名的三处:`ensureApplication`(`:95`,系统代建?)、`sweepStaleApplications`、后台批量审批、`rejectApplication` 以外的状态迁移等,逐个判它要不要加时间窗判定。
3. **定口径细节(PRD 里写成给 PO 的选择题,不许自己选定)**:
   - 「过期」以什么为准:申请**此刻**已过 `endsAt` 就拒,还是看**被申请的那个周期**是否在窗口内(例:活动 12/31 结束,最后一个完整周期 12/25–12/31,玩家 1/2 才来申请这一期 —— 拒还是给?)。与定时结算那条路现在的判法对齐的是哪一种,写出代码证据。
   - 已提交、尚未审批的申请,截止后运营再批:拒还是放?
   - 拒绝时玩家与运营各看到什么文案。
4. **修复方案 PRD 草稿**:照 `docs/prd/_template.md`(含 §-1 开工六问,PO 已答的标 D-716),写清改哪几处、判定只许一份(优先复用 `promoRules.windowEnded` 或定时结算那条路的现成判定,写出处)、测试与证伪计划、存量(已建未批的申请怎么办)、回滚。草稿落 `docs/prd/2026-12-21-promo-application-window.md`(由你写,指挥官审)。
5. **生产只读核查查询**:写一条**只读** SQL(`SELECT` only),查生产上「活动已过 `endsAt`、却有周期起点在 `endsAt` 之后的申请被批准 / 已发放」的记录数与金额合计(按租户)。**你不连生产**;在 `betting_test_x17` 上用复现数据跑通它、证明能查出复现的那一笔,把 SQL 与样例输出写进 PRD 附录。
6. **守卫草稿**:把「过期后三处都拒」写成测试文件,但**在当前代码上它应是红的**(证明复现);第二段(PRD 批后)再让它变绿。

**不做 / 遇到即停:**
- **不改任何产品代码**(`src/**` 一行都不动)。
- 不连生产库;不改 schema。
- 发现某条路径**已经**会在过期后自动发钱(无需运营审批)→ 立刻停下报,这比本单假设的更严重。

## 3. 交付物

- `verify/X17/summary.md`(复现每一步的输入与结果 · 入口清单表 · 口径细节的代码证据)
- `docs/prd/2026-12-21-promo-application-window.md`(PRD 草稿,含附录生产核查 SQL)
- `test/promoApplicationWindow.test.ts`(当前代码上红,标注「第二段转绿」)—— **注意**:它会让 `npm test` 多出红,**本段提交时把这个文件标成 `test.todo` / `{ todo: '…第二段转绿' }` 形式**,不许让全量出现新的 `not ok`;在 summary 里贴「去掉 todo 后它确实红、红在哪」的日志。

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 业务流程 → `docs/flows.md` | ❌ | 第一段不改行为;第二段再回写 |
| `docs/CHANGELOG.md` | ❌ | 同上 |
| PRD | ✅ | 新草稿 |

## 4. 完成判据

**档位 C(资金规则)· 本段 T2**。**基线 `# tests` = 9808**(X14 合入后),已知红 17 条;收尾 `not ok` 须与这 17 条相同(新守卫以 todo 形式进,不计 `not ok`)。

- 复现:每一步一行结论 + 日志末行 `EXIT=`。
- 守卫证明会红:去掉 todo 标记跑一次,红在「过期后报价 / 申请 / 审批执行仍放行」并点名是哪一处(每处一条断言,②⁷)。
- 生产核查 SQL 在一次性库上查出复现的那一笔(金额对得上)。
- PRD 草稿过一遍 `.claude/skills/prd-review/` 判定表(两轮封顶),结论写进 summary。
- 收尾:`npm run typecheck` · `npm test` · `npm run docs:check` 各一次,末行 `EXIT=`;一次性库建库、删库两条命令 + 删后 `select datname from pg_database` 回查。

## 5. 文件触碰面

- 写:`test/promoApplicationWindow.test.ts`(新)· `docs/prd/2026-12-21-promo-application-window.md`(新)· `docs/campaigns/2026-12-19-new-ui-v2/verify/X17/`
- 只读:全仓(重点 `src/lib/promoApplications.ts` · `promoApplicationExec.ts` · `promoRules.ts` · 定时周期结算执行器 · `src/lib/CLAUDE.md` · `.claude/rules/money-and-ledger.md`)
- **不碰**:`src/**` · `prisma/` · `.claude/` · `CLAUDE.md` · `.env*`
- 端口:**3820–3829**(本单大概率不需要起实例)。

## 6. 规矩摘要

- 数据库:只用自建的一次性库 `betting_test_x17`,跑完必删;**5432 不通就停下报,不许启动或停止任何 Postgres 簇。** 连本机库用 `cd /tmp && runuser -u postgres -- psql -p 5432 …`,不用会等密码的 `psql -h 127.0.0.1`;不读 `.env` 的值、不打印连接串里的密码。
- 只 `git add` 第 5 节列的文件;add + 校验 + commit 写在同一条命令里。`.tmp-X17/` 不入库(建目录时先放一个只写 `*` 的 `.gitignore`)。
- 判绿只认退出码(①″);证伪恢复只用字节级备份(②⁵)。

## 7. 验收方式

指挥官核:复现日志 · 入口清单是否数全(指挥官独立 grep 一遍)· PRD 草稿 · 核查 SQL;通过后 PRD 送 PO 批,批了才派第二段(改代码)。
