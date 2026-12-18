# T34 · 人工配对:挂账的流水能由运营配上订单,大额配对要第二人复核

> 战役「对账优化」一期。派单模式:自动(协议 §8)。执行模型 Sonnet 5(D-430)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md`:§3.0 匹配形态表第 414–415 行(候选匹配 / 人工配对)· §4.6 关闭原因「已人工配对」第 653 行 · §4.2 复核门槛第 592 行;
> - 台账 D-462(拆分依据与现状缺口)· **D-464**(本卡指挥官代定的口径)。
>
> 前置:T5 已合本地 master(`83760214`)。挂账差错单与候选建议由它产生。
>
> 流程档 **C**(服务 + 接口 + 差错台页面,改关单判定,接复核闸)· 验证档 **T3**(新的租户数据写入 + 复核闸接线)。**本卡不改表结构**,一段做完。执行者在回报第一句声明档位,可推翻。

## 1. 背景

T5 上线后,流水里找不到订单的行会变成「挂账」差错单,快照里带候选订单建议(`theirsSnapshot._candidates`,`reconStatementImport.ts:207`)。但现在运营没法把它配上订单关掉,原因有三:

1. 「已人工配对」这个关闭原因的适用细类不含 `suspense`(`reconExceptionSpec.ts:173-177`)。
2. 全仓没有任何地方写人工配对记录(`ReconMatch` 的 `by: MANUAL`)。关闭时的凭据核对读不到记录,永远不过。
3. 凭据核对是「逐条相等」(`reconExceptions.ts:345-350`),PRD 要的是「合计相等,不等只能部分匹配,差额另开单」。复核门槛里「累计配对金额」那条判定(`reconExceptionSpec.ts:383-384`)没人调用:`closeException` 只对判断型原因调 `needsReview`(`:427`)。所以即使配上了,多大金额都是一个人就能关。

## 2. 范围 + 明确不做

### 做

1. **配对的形状**(指挥官代定,D-464):
   - 本卡只支持「**我方一张订单 ↔ 外部一项或多项**」,也就是一对一、多对一。
   - 外部一项配多张订单(一对多)**留位不做**。不同订单的锁定牌价不同,合计口径要另议;回报里写一句留位。
2. **金额口径与 T5 完全一致**:
   - 单位用美元分。
   - 我方 = 订单 `creditedUsdCents`。**订单必须已入账(`CREDITED`)**,未入账的拒绝,提示先去「确认到账」。
   - 对方 = 外部项(流水行)金额合计,用 `manualDepositSpec.fiatCreditUsd(订单, 合计)` 换算。这个函数和 T5 判定、入账用的是同一个,不许另写换算。
   - 币种不同一律拒绝。
3. **配对服务** `src/lib/reconExceptionMatch.ts`(新;名字带 `reconException` 前缀,自动进禁 import 守卫):
   - `createManualMatch({ tenantId, exceptionId, orderId, actor, actorLabel })`:
     - 外部项取自差错单 `theirsSnapshot.lines`(T5 的格式:`reference` + `lineId`),按 `lineId` 回查 `SettlementLine` 取金额与币种(带 `tenantId`);
     - 在一个事务里写 `ReconMatch(by: MANUAL, dimension: 差错单的维度, exceptionId, operatorId, oursRefs: [orderId], externalRefs: [lineId...], oursAmountMinor, theirsAmountMinor, amountUnit: ACCOUNT_CURRENCY, shape)`;
     - 同一事务写一条时间线笔记和审计 `recon.exception.matched`(带双方金额与引用),并给差错单 `version` +1(乐观锁,照 `reconExceptions.ts` 现有条件更新的写法)。
   - **两边相等**:只写配对。运营随后用「已人工配对」关单。
   - **两边不等(部分匹配)**:照写配对,并在同一事务里用 `openOrRecur({ ..., tx })` 为差额开一张 `amount_diff`:
     - 维度与原单相同;`dedupeKey` 用 `<维度>:amount_diff:match:<配对 id>`;
     - 差额 = 我方 − 对方,方向照项目约定;
     - 快照里写 `_matchId`、`_fromExceptionId`。
     - 原单之后仍可用「已人工配对」关,差额由新单跟。
   - **拒绝**(一律抛 `ReconExceptionError` 子类,原因可读、写 `.rejected` 审计):
     - 差错单不属于本租户;
     - 差错单状态不是待处理 / 处理中;
     - 细类不适用「已人工配对」;
     - 订单不属于本租户、不是法币、未入账;
     - 该订单已出现在任何一条 `ReconMatch` 的 `oursRefs` 里(一张订单只能被配一次,防重复配对导致累计金额被算两遍);
     - 外部项在差错单快照里取不到。
4. **关单判定改造**(`src/lib/reconExceptions.ts`,`closeException`):
   - **凭据核对**(`checkEvidence` 的 `recon_match_equal` 分支)改为:本差错单名下的配对**合计**我方 = **合计**对方;或者不等的每一条配对,都有一张快照 `_matchId` 指向它的 `amount_diff` 单已开出。都不满足 → 拒,原因可读。
   - **复核**:「已人工配对」凭据核对通过后,再按 `needsReview` 判一次。
     - `matchedCumulativeUsdCentsAbs` = max(本差错单名下全部人工配对的对方金额绝对值之和, 与本次任一外部项 `lineId` 相同的全部人工配对的对方金额绝对值之和)。PRD「按同一外部项 / 同一差错单累计」,两者取大。
     - 门槛用现有的 `reconReviewThresholdCentsForTenant`。
     - 需要复核 → 抛 `ReconExceptionReviewRequiredError`,关单路由已经走 `closeWithReview`(`close/route.ts:24`),自然进待复核,**不新增提交审批的路径**。
     - 累计值在服务端现算,不收调用方传入。
   - **复核批准执行时重核凭据**:确认 `applyReviewedClose` 在「已人工配对」执行前重跑一次凭据核对(审批期间配对被改动的话不能照旧关)。现在不重核的话就补上,并加测试。
5. **登记表**(`src/lib/reconExceptionSpec.ts`):「已人工配对」的 `appliesToKinds` 加 `suspense`(PRD 第 653 行「挂账 · 候选匹配 · 多对一」)。其余细类不动。
6. **接口** `POST /api/admin/reconciliation/exceptions/[id]/match`(新):
   - `adminScope('recon.manage', { tenantOnly: true })`;
   - 收 `{ orderId }`(zod);
   - 返回配对结果(相等 / 部分匹配 + 差额单 id);
   - 限流按 T4 同一做法登记。
7. **差错台抽屉**(`ExceptionDetailDrawer.tsx`):
   - 对适用「已人工配对」的单子显示「人工配对」按钮。弹窗列出外部项(金额、币种、参考);如有 `_candidates`,候选订单列成可点选项,唯一候选预选并标「系统建议」;也可手填订单号。
   - 提交 → 调配对接口 → 显示「两边相等」或「部分匹配,差额已另开差错单 #…」。
   - 两边相等时,弹窗给一个「以『已人工配对』关单」按钮,调**现有关单路由**。需要复核时照 T30 现有提示显示「已提交复核」。
   - 时间线显示配对笔记。
   - 按 `admin-design.md`;新表格照 `test/adminTableScrollX.test.ts` 的写法。
8. **审计标签** `auditActionLabels.ts`:`recon.exception.matched` · `recon.exception.match.rejected`(按现有 `.rejected` 命名惯例,名字以现有惯例为准)。
9. **文档**:
   - `flows.md` 差错单生命周期节加「人工配对」一段(形状、口径、部分匹配、复核);
   - `product-architecture.md` 一句;
   - `modules.md`(仅 `docs:sync`);
   - `CHANGELOG`。

### 明确不做

- 一对多配对(留位,D-464);
- 系统自动认定候选(PRD:唯一候选也只建议);
- 撤销 / 解除配对(配对只追加,与时间线同一原则;配错了走「重开」+ 再配,如现有状态机不允许,回报写明,不自己加解除口);
- 链上类差错单(D01 / D02)的配对入口:本卡的外部项只认 T5 的 `theirsSnapshot.lines` 格式。别的维度的单子不显示按钮,等对应维度的采集卡再接;
- 历史存量建单(T36)、归集(T35)、自愈(T37)。

## 3. 交付物与取证

- 至少一个提交,不 amend。
- 留档 `docs/campaigns/2026-09-02-对账优化/verify/t34/`。**每个 E2E 的原始日志都存进这里**(L-183),口头「全绿」不算。

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema | ❌ | 不改表 |
| flows | ✅ | 人工配对一段 |
| modules | ✅ | 仅 `docs:sync` |
| product-architecture | ✅ | 一句 |
| rules | ❌ | 不改资金规则(对账不写分录的规则已在 T5 落地) |
| handover / knowledge-base-player | ❌ | 无运维动作;玩家不可见 |
| 后台页面 → 实机 | ✅ | 见第 4 节 |
| CHANGELOG | ✅ | 一条 |

### 取证(本地 master `78594470`,2026-09-25,指挥官与探查子代理核过)

```
src/lib/reconExceptionSpec.ts:173-177   MANUALLY_MATCHED appliesToKinds 不含 suspense
src/lib/reconExceptionSpec.ts:383-384   needsReview 的 MANUALLY_MATCHED 累计分支,零调用方传 matchedCumulativeUsdCentsAbs
src/lib/reconExceptions.ts:345-350      recon_match_equal 逐条相等
src/lib/reconExceptions.ts:427          closeException 只对 judgment 调 needsReview
src/lib/reconStatementImport.ts:196-212 挂账单 theirsSnapshot = { batchId, channel, source, lines:[{reference,lineId}], _candidates? }
src/lib/reconStatementSpec.ts:61-64     StatementCandidates { orderIds, unique, reason? }
src/app/api/admin/reconciliation/exceptions/[id]/close/route.ts:24   关单路由已走 closeWithReview
test/reconExceptionImportGuard.test.ts:58-62   禁 import 的是 ledger / deposits / manualDeposit / manualDepositRun 四个执行文件,manualDepositSpec 可用
```

## 4. 完成判据

**档位 T3**。基线 = 本地 master `83760214` 全量:**8432 / pass 8417 / todo 15 / fail 0**。15 条 todo 按 ADR-54 照跑照报,不许改。收尾写「基线 + 新增 − 删除 = 终数」;有动态生成的用例变化,也逐条说明(L-183 的 T5 教训:手数会漏动态用例)。

### 先证明测量工具是对的

纯层逐格断言,不合成「至少一项」:
- 合计相等 / 合计不等但有差额单 / 合计不等且无差额单,各一格;
- 累计取值:同单两次配对累加、跨单同一外部项累加、两者取大,各一格;
- 门槛边界:等于门槛要复核一格、低一分不要一格。

### 行为

1. 挂账单 → 配上一张已入账订单、金额相等 → 写一条人工配对,单子仍是待处理 / 处理中 → 用「已人工配对」关单成功(金额低于门槛时一人即可)。
2. 金额不等 → 写配对 + 另开一张 `amount_diff`(快照 `_matchId` 指向配对)→ 原单可用「已人工配对」关;差额单独立存在。
3. 累计配对金额 ≥ 差错复核门槛 → 关单进待复核(生成审批单);另一人批准后关单;审批期间若凭据被破坏(构造),执行时重核失败、不关单。
4. 拒绝:订单未入账 · 订单属于别的租户 · 订单已被配过 · 差错单细类不适用 · 差错单已关。每种原因可读、写 `.rejected` 审计,**不写配对、不开差额单**。
5. 同一张单连点两次配对同一订单 → 第二次被拒(订单已被配过),累计金额不重复计算。
6. **不动钱**:配对与关单前后,分录数、玩家余额、订单状态与 `creditedUsdCents` 完全不变(E2E 前后快照逐字段比)。
7. **隔离**:A 租户的差错单配不到 B 租户的订单;A 租户操作员调 B 租户差错单的配对接口 → 404(或现有拒绝码)。
8. 守卫:新文件在禁 import 扫描面内(贴证据)。

### 实机(差错台抽屉 1440 一份;自己的实例、`betting_test`、自己的夹具租户)

- 用 T5 的上传区造一行挂账(带时间,让它产生唯一候选)。
- 在差错台打开它 → 「人工配对」→ 候选预选并标「系统建议」→ 提交 → 显示两边相等 → 一键关单成功。
- 再造一行金额不等的 → 显示部分匹配和差额单号,差额单在列表里可见。
- 控制台零报错。弹窗里的表格实测列宽 / 横滚(`scroll.x`)/ 行高,附数字;不是表格就写「不适用」。
- 读者:租户财务 / 运营。中心托管与自托管各写一句。
- 用完删夹具并回查为 0。**不借用现成租户**(T5 实机借了 `test1`,本卡不许)。

### 证伪(4 份,**日志最后一行必须是 `EXIT=1`**,用 `; echo EXIT=$? >> 日志` 追加,报错点名被拆项)

1. 凭据核对改回逐条相等且不认差额单 → 行为 2 红;
2. 关单时不调 `needsReview`(或累计值写死 0)→ 行为 3 红;
3. 配对服务查订单去掉 `tenantId` → 行为 7 红;
4. 去掉「订单已被配过」的判断 → 行为 5 红。

恢复只用改前 `cp` 的字节级备份,命令里不许出现 `git`。

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(在提交之后的 worktree 上跑)。
- L-181:`grep` 出 `closeException` / `checkEvidence` / `applyReviewedClose` / `closeWithReview` 在 `scripts/` `test/` 的全部调用方;`test-rewards.mjs` 里名字带「差错」「流水」「审批」的 E2E 全部实跑,**原始日志存 `verify/t34/`**。
- 已知旧红:`scripts/e2e-audit-same-tx-http.ts` 第 ② 段「解绑邮箱」在 T5 之前就红(功能已下线,另有会话在修)。**不许在本卡里改它**;跑到它时写明「已知旧红,非本卡引入」即可。

## 5. 文件触碰面

**写**:
- `src/lib/reconExceptionMatch.ts`(新)
- `src/lib/reconExceptions.ts`(`checkEvidence` · `closeException` · 必要时 `applyReviewedClose`)
- `src/lib/reconExceptionSpec.ts`(只加 `suspense` 适用;纯层累计 / 合计判定可放这里)
- `src/lib/auditActionLabels.ts`
- `src/app/api/admin/reconciliation/exceptions/[id]/match/route.ts`(新)
- `src/app/admin/reconciliation/exceptions/`(抽屉与类型)
- 限流登记处(照 T4)
- `test/`(同步,不许放宽)
- `scripts/e2e-recon-match.ts`(新,服务层,登记 `dbScriptScopes.ts` 与 `test-rewards.mjs`)
- `docs/flows.md` · `docs/product-architecture.md` · `docs/modules.md`(仅 `docs:sync`)· `docs/CHANGELOG.md` · `docs/changelog/`
- `docs/campaigns/2026-09-02-对账优化/verify/t34/`
- 全景页「限流 N/M」那一个数字(只在你自己的 worktree 改,主树由指挥官按 D-449 合)

**不碰**:
- `prisma/` · `src/lib/ledger.ts` · `src/lib/deposits.ts` · `src/lib/manualDeposit.ts` · `src/lib/manualDepositRun.ts` · `src/lib/approvals.ts` · `src/lib/reconStatement*.ts`(T5 的,只读)
- 归集相关 · `scripts/e2e-audit-same-tx-http.ts`
- `.claude/rules/` · 两份 PRD · 本战役 `plan.md`

## 6. 规矩摘要

- **第一步:祖先校验**(L-179):`git merge-base --is-ancestor <派单提交> HEAD`;不通过且工作区干净 → `git switch -C "$(git branch --show-current)" <派单提交>` 再校验;还不通过就停下报告。
- **并行会话四条**:
  - 只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`;
  - 不认识的路径不碰;
  - 验证与证伪在自己的 worktree 做;
  - 别人在途的文件一个都不许动(含 `git stash`)。
- 凡本单要写的 `docs/*.md`,开工前 `git status` 查,在途的不碰、退回指挥官。
- `git commit` 前 `git diff --cached --stat`;add + 校验 + commit 写在同一条命令里;不 amend;单个 `-m`。
- worktree 里绝不跑 `prisma db push` · `prisma generate` · `npm run build`。`node_modules` 没软链先补;E2E 需要 `.env` 就软链主树的 `.env`,**绝不提交它**。
- **C 档**:
  - 动手前 Read `.claude/rules/change-discipline.md`,回报列「这次验证把什么维度恒定住了」。
  - 动 `src/lib/` 前读 `src/lib/CLAUDE.md` · `.claude/rules/money-and-ledger.md`(含「对账体系不写分录」)· `.claude/rules/multi-tenant-isolation.md`;后台页读 `.claude/rules/admin-design.md`。
  - 金额一律 `BigInt` 最小单位;业务拒绝抛 `DomainError` 子类。
- **资金红线**:配对只登记、不动钱。任何让配对改变余额、订单或写分录的代码,都是本卡要消灭的形态。
- **共享库**:`betting_test` 造的数据只在自己的夹具租户里、用完删掉;不借用现成租户;不许写任何无 `tenantId` 的全局单例表(L-170)。实机用自己的端口(不要 3000),先探端口。
- 原始日志存 `.log`;判绿只认 `; echo EXIT=$?`;本机 shell 是 zsh(变量后紧跟冒号写 `${B}`)。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验(T3:全量重跑 + 复证 1–2 份;第 8 条逐条对本卡第 4 节)。
- 指挥官亲跑 `test-rewards.mjs` 里差错 / 流水 / 审批族 E2E。
- 一期关卡 G1 与 PO 走查带上:一张挂账单从上传到人工配对到关单走完。
