# T30 · 差错复核闸:认下损失的关单要第二个人批,门槛运营自己能改

> 战役「对账优化」一期。派单模式:自动(协议 §8)。执行模型 Sonnet 5(D-430)。
> 依据:PRD `docs/prd/2026-09-22-reconciliation-system.md` §4.2(状态机与双人规则)· §4.6 · §4.7;**D-417 ⑥**(PO 当面推翻「复用人工入账上限」:另设独立的「差错复核门槛」,未配默认 **$100 = 10000 分**,放租户后台**限额页**、与人工入账上限同页,按现有设置权限改);T3 已合(`18d2395a`,D-445)。
> 流程档 **C**(审批执行器 + 服务 + 配置接口 + 限额页,跨 ≥3 层;新风控闸)· 验证档预判 **T3**(谁批、批几人、门槛默认值)。执行者在回报第一句声明,可推翻。

## 1. 背景

T3 建好了差错单,但「确认不追回」这类要人判断的关单现在**一律拒绝**(复核闸没上)。本单把它打开,同时把双人规则装上:
- **一般单、差额小于门槛**:一个人就能关(PRD §4.7「其余一般单一人即可」);
- **严重单,或差额 ≥ 差错复核门槛**:提交后进「待复核」,**另一个人**批准才关,提交人不能批;
- **登记为商户出金、不明来款退回**:不看金额,一律双人;
- 以上双人规则**不看审批闸总开关**(PRD §4.2:这两件是「认下损失」或「把钱转出去」)。
- 门槛默认 $100,运营在限额页能改;改高 = 放松管控,照既有「放松管控要审批」那套走。

## 2. 范围 + 明确不做

### 做
1. **门槛取值(唯一一份)**:`src/lib/fundsGateValues.ts` 加 `reconReviewThresholdCentsFromConfig(config)` 与 `DEFAULT_RECON_REVIEW_THRESHOLD_CENTS = 10_000n`,配置键 `recon.reviewThresholdUsd`(USD 元,与同页其他格同单位)。**口径(指挥官定,D-447)**:没配 / 非数字 / ≤ 0 → 一律回落 **$100**;**不设「填 0 = 不限」**(与人工入账上限的 0 = 不限刻意不同:这是复核闸,放开只能靠把门槛调高、并且调高本身要走放松管控审批)。
2. **判定纯层**(`src/lib/reconExceptionSpec.ts`):`needsReview(...)` 一个函数回答「这次关单要不要第二个人」:判断型原因(确认不追回 · 确认无需处理 · 转技术)且(严重单 **或** |差额 USD 分| ≥ 门槛)→ 要;登记为商户出金 → 一律要;不明来款退回 → 一律要(退回动作本身是 T12,本单只把规则放进判定);人工配对按「同一外部项 / 同一差错单**累计**配对金额 ≥ 门槛」→ 要(配对写入口是 T5,本单只给判定函数);其余 → 一人即可。另加 `dayCloseRequiresSecondPerson(approvalConfig)`:审批闸总开关开着 → 要双人,关着 → 允许单人(PRD §4.2 末条;二期 T22 调用,本单只建并测)。
3. **审批动作**:`src/lib/approvalSpec.ts` 注册 `recon.exceptionClose`(`submitPermission: 'recon.manage'` · `approvePermission: 'approvals.review'` · `targetType: 'ReconException'` · **`alwaysOn: true`**,不读总开关)· `src/lib/approvalLabels.ts` 加中文名 · `src/lib/approvalActions.ts` 加动作定义:payload 定格关单原因、说明、差额与「不追回」金额快照;`currentFingerprint` = 该单的差额指纹(复核期间差额变了 → 审批作废,照 `promo.activate` 的先例);`summary` 给审批人看:哪张单、什么细类、差额多少、选的什么原因、说明;`execute` **只调** T3 已有的 `applyReviewedClose`,不重写任何判定(文件顶部铁律)。
4. **差错服务**(`src/lib/reconExceptions.ts`):
   - 判断型关单:`needsReview` 为否 → 走 T3 已写好的「校验 + 写差额 + 关单」内部函数直接关;为是 → 本文件**不提交审批**(见第 5 条),抛一个专门的错误类型,让调用方改走复核入口。
   - 新增两个迁移(照 T3 同一套:id + 租户 + 状态 + 版本号条件更新,时间线 + `writeAudit(…, tx)` 同事务):`markPendingReview`(待处理 / 处理中 → 待复核,写 `reviewApprovalId`,审计 `recon.exception.review_requested`)· `returnFromReview`(待复核 → 处理中,原因写进时间线,审计 `recon.exception.review_rejected`)。
   - `applyReviewedClose` 补一条核对:单上的 `reviewApprovalId` 必须等于正在执行的那张审批单(执行上下文拿不到审批单 id 的话,把 id 放进 payload 之外的可靠来源 —— 你查 `approvals.ts` 执行链路后定,写理由;查不到就按「单子处于待复核 + 差额指纹一致」两条核,并在回报里说明)。
5. **复核入口(差错体系之外的编排文件)**:`src/lib/reconCloseReview.ts`(新)。**为什么单独一个文件**:审批内核 `approvals.ts` 引入动作注册表 `approvalActions.ts`,后者引入提现、人工入账等执行层 —— 差错体系文件只要 import 它,T3 的「禁 import 记账与入账执行层」守卫就红(那条守卫查传递依赖,是对的)。所以:
   - 它对外只有一个函数 `closeWithReview(...)`:算 `needsReview` → 不需要就调差错服务直接关;需要就 `requireApproval(...)` 提交审批 → 成功后 `markPendingReview`;**`markPendingReview` 失败(被别人抢先改了)→ 立刻 `cancelRequest` 撤掉刚提交的审批单**,再把错误抛给调用方 —— 不许留下没有差错单对应的审批单。
   - **给它单独装一条守卫**:它的直接 import 只许在一张白名单内(`approvals` · `reconExceptions` · `reconExceptionSpec` · `fundsGateValues` · `prisma` · `domainError` 等,以实际需要为准,写成表),**不许**出现 `postJournal` / `ledger` / `deposits` / `withdrawals` / `manualDeposit*` / `payout*` 的直接 import;同时断言 `approvalActions.ts` 里 `recon.exceptionClose` 的 `execute` 只调 `reconExceptions` 的函数。
6. **驳回 / 过期 / 撤销 / 执行失败后退回「处理中」**:审批内核没有「被驳回」回调(活动申领也没有,先例查过),**不改审批内核**。改为:T3 的升级任务(`src/lib/reconExceptionEscalate.ts`,每 10 分钟)每轮顺带扫「待复核」的单,直接用 `prisma` 读关联审批单状态(**不 import `approvals.ts`**),是 REJECTED / EXPIRED / CANCELLED / FAILED → `returnFromReview`,把审批单的 `failReason` 写进时间线并站内信通知提交人;另导出一个同样逻辑的单张同步函数,T4 打开详情时调。**驳回原因必填**:审批内核的驳回原因是选填(不填写「审批被驳回」);本单不改内核,时间线里照写内核给的原因 —— 回报里写明这一处与 PRD「原因必填」的差距(是否在 T4 的驳回按钮上强制填写,归 T4)。
7. **限额页一行 + 配置接口**(配置入口与读者同批):`src/app/admin/limits/LimitsForm.tsx` 在「人工入账单笔上限」旁加「差错复核门槛($)」,说明写清:差额达到它的「确认不追回」等判断型关单要第二个人批;严重单不论金额都要;留空 = 默认 $100;调高算放松管控。`src/app/api/admin/tenant/route.ts` 加 `reconReviewThresholdUsd` 的校验与写入(照 `depositManualCreditMaxUsd` 同一写法,但 **`> 0`**)。`src/lib/configAudit.ts` 登记该路径(`dir: 'up'`,照 `deposit.manualCreditMaxUsd` 那一行)—— 调高门槛即「放松」,走既有放松管控审批。`src/lib/riskPolicySpec.ts` 的路由表加一行指回限额页(分组你按页面归属定)。
8. **PRD 勘误**(原文不删,就地加「〔勘误 2026-09-24 D-417:……〕」):凡写「≥ 人工入账单笔上限」**作复核门槛**的地方,改指「差错复核门槛(独立配置,默认 $100,限额页)」—— 当前行号 49 · 414 · 591 · 600 · 652 · 653(若有)· 659 · 676 · 937 · 1110 ①;第 980 行「不建的 · 门槛配置项(写死在纯层)」补一句「差错复核门槛例外,D-417 改为可配」。**第 613 行不改**(那是「不明来款多少钱算严重」,仍按人工入账上限,与复核无关);第 481 行降级门槛不改。

### 明确不做
- 差错台页面、驳回按钮强制原因(T4)· 人工配对写入口(T5)· 不明来款退回动作(T12)· 日终 / 月结本身(T22)。
- 改审批内核(`src/lib/approvals.ts`)的流程与字段;改审批总开关语义。
- 本单不新增模型、不改 schema(门槛存在租户配置 JSON 里)。

## 3. 交付物与取证

- `src/lib/fundsGateValues.ts` · `src/lib/reconExceptionSpec.ts` · `src/lib/reconExceptions.ts` · `src/lib/reconExceptionEscalate.ts` · `src/lib/reconCloseReview.ts`(新)· `src/lib/approvalSpec.ts` · `src/lib/approvalLabels.ts` · `src/lib/approvalActions.ts` · `src/lib/configAudit.ts` · `src/lib/riskPolicySpec.ts` · `src/app/admin/limits/LimitsForm.tsx` · `src/app/api/admin/tenant/route.ts` · `test/` · `scripts/e2e-recon-exceptions.ts`(扩)· `docs/prd/2026-09-22-reconciliation-system.md`(勘误)· 留档 `verify/t30/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema → data-model | ❌ | 不改 schema;门槛是租户配置 JSON |
| 流程 / 账本副作用 → flows | ✅ | T3 写的「差错单生命周期」段补:判断型关单一人 / 双人的判定、进待复核、批准关单、驳回 / 过期退回;仍写明**不写分录** |
| 新文件 → `docs/modules.md` | ✅ | `npm run docs:sync` |
| 功能状态 → `docs/product-architecture.md` | ✅ | 一句:差错复核闸已上,页面(T4)未上 |
| 充提 / 账本规则 → `.claude/rules/` | ❌ | 不改入账规则;审批动作登记不属规则文本 |
| handover-deployment | ❌ | 新配置项有默认值、不配也生效,不加人要记得做的步骤 |
| knowledge-base-player | ❌ | 玩家不可见 |
| 后台页面 → 实机 | ✅ | 限额页,见第 4 节 |
| `docs/CHANGELOG.md` | ✅ | 一条,跑 `node scripts/changelog-slice.mjs` |

### 取证(master `7085fc26`,2026-09-24,指挥官核过)

```
$ grep -n "^import" src/lib/approvals.ts | sed -n 6p
6: import { getAction, tryGetAction, type ApprovalExecuteContext } from './approvalActions';
$ grep -n "^import" src/lib/approvalActions.ts | sed -n 5,7p
5: import { approveWithdrawal } from './withdrawals'   6: … adminAdjust   7: import { runManualDeposit, … } from './manualDepositRun'
  ↑ 所以差错体系文件不能 import approvals.ts(T3 的禁 import 守卫查传递依赖)→ 复核入口单独成文件
$ grep -n "export async function requireApproval\|export async function cancelRequest\|export async function rejectRequest" src/lib/approvals.ts
818 requireApproval(返回 null = 不需要审批)· 582 cancelRequest · 565 rejectRequest(reason 选填,缺省「审批被驳回」)
$ sed -n 63,76p src/lib/approvalActions.ts      → ApprovalActionDef:只有 execute,没有驳回 / 过期回调;currentFingerprint 可选
$ grep -n "alwaysOn: true" src/lib/approvalSpec.ts   → lottery.void · promo.applicationApprove(不读总开关的先例)
$ sed -n 66-74p src/lib/fundsGateValues.ts         → manualCreditMaxCentsFromConfig:显式 0 = 不限,未配 = $1,000
$ grep -n "'deposit.manualCreditMaxUsd'" src/lib/configAudit.ts   → 226:dir 'up'(调高 = 放松)
$ grep -n "depositManualCreditMaxUsd" src/app/api/admin/tenant/route.ts   → 84 zod · 429-431 写入
$ grep -n "applyReviewedClose\|export async function closeException" src/lib/reconExceptions.ts   → 381 closeException(判断型一律拒绝)· 412 applyReviewedClose(只认待复核)
$ grep -n "人工入账单笔上限" docs/prd/2026-09-22-reconciliation-system.md   → 49 · 414 · 591 · 600 · 613(不改)· 652 · 659 · 676 · 937 · 1110;另 980 行「门槛配置项写死在纯层」
```

## 4. 完成判据

**档位 T3**(谁批、批几人、门槛默认值)。基线 `# tests` = **8350**(pass 8335 · **todo 15** · fail 0;T3 合并后指挥官全量重跑,T32 未加测试);15 条 todo 是 PO 定「照跑照报、不判红」的远端遗留(ADR-54),**与本单无关,不许去改它们**。收尾写「基线 + 新增 = 终数」并解释差值。

### 先证明测量工具是对的
- `needsReview` 用真实配置形状跑:一般单差额 $99.99 / $100 / $100.01 三点(门槛 = $100 时等号算「要」)· 严重单差额 $0 · 登记为商户出金差额 $1 · 门槛未配 / 配 0 / 配负数都回落 $100 · 配 $500 时 $300 一人即可。每一格单独断言,不合成「至少一项」。
- 复核入口守卫两个方向:构造片段直接 import `./ledger` 必红并点名;白名单内的正常形状绿。

### 行为
1. 审批闸总开关**关着**的租户:严重单「确认不追回」→ 进待复核并生成审批单(不看总开关);一般单差额 < 门槛 → 一人直接关,`unrecoveredMinor` 写入。
2. 提交人批自己的单 → 拒绝;另一名持 `approvals.review` 的人批准 → 单子关闭,差额写入,时间线与审计齐。
3. 驳回 / 撤销 / 过期 / 执行失败 → 升级任务一轮后单子回到「处理中」,时间线写原因,提交人收到站内信;同步函数单张调用效果相同、重复调用不重复写。
4. 复核期间差额变了(T3 的复现路径)→ 审批作废,单子不会被按旧金额关掉。
5. 提交审批成功但标记待复核失败(构造并发抢改)→ 刚提交的审批单被撤销,不留孤儿。
6. 限额页改门槛:存得上、读得出、判定立刻按新值;调高在审批闸开着时进「放松管控」审批,调低立即生效;填 0 或负数被拒。
7. `dayCloseRequiresSecondPerson`:总开关开 → 真;关 → 假。
8. 差错体系文件仍然不 import 审批内核与执行层(T3 守卫照旧绿);复核入口只 import 白名单。

### 实机(限额页 1440 一份;自己的实例、`betting_test`、自己的夹具租户)
- 新一行显示、说明文字、留空显示默认 $100、保存成功后刷新仍在、填 0 报错说出原因;控制台零报错(`next dev`)。限额页是表单不是表格:写「列宽 / 横滚 / 行高:不适用 · 本页无表格」,量表单这一行与相邻行对齐。
- 行为 1–6 用扩写的 `scripts/e2e-recon-exceptions.ts` 在**自己的夹具租户**里跑(总开关关 / 开各一遍),跑完删数据并回查为 0。**不许写任何无 `tenantId` 的全局单例表**(L-170)。
- 读者:租户运营(限额页、待复核)· 审批人(审批待办页里出现「差错关单」这一类,摘要看得懂)。中心托管与自托管同一份代码,各写一句。

### 证伪(4 份,末行 `EXIT=1`,报错点名被拆项)
- ① `needsReview` 去掉「严重单」条件 → 纯层测试红;② 去掉 `alwaysOn` → 总开关关着时严重单直接关掉,E2E 红;③ 门槛取值改成写死 $100、不读配置 → 配 $500 那格红;④ 复核入口 import 一个执行层文件 → 白名单守卫红并点名。
- 恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`。日志放你自己的 worktree `verify/t30/`。

### 收尾
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(在提交之后的 worktree 上跑),并单独跑一次扩写后的 E2E 脚本(原始输出存 `.log`)。

## 5. 文件触碰面

- 写:`src/lib/fundsGateValues.ts` · `src/lib/reconExceptionSpec.ts` · `src/lib/reconExceptions.ts` · `src/lib/reconExceptionEscalate.ts` · `src/lib/reconCloseReview.ts` · `src/lib/approvalSpec.ts` · `src/lib/approvalLabels.ts` · `src/lib/approvalActions.ts` · `src/lib/configAudit.ts` · `src/lib/riskPolicySpec.ts` · `src/lib/auditActionLabels.ts`(如需)· `src/app/admin/limits/LimitsForm.tsx` · `src/app/api/admin/tenant/route.ts` · `test/`(**被改源文件的配套既有测试只许加严或随改动同步,不许放宽**,L-172)· `scripts/e2e-recon-exceptions.ts` · `docs/prd/2026-09-22-reconciliation-system.md`(只加勘误)· `docs/flows.md` · `docs/product-architecture.md`(一句)· `docs/modules.md`(仅 `docs:sync`)· `docs/CHANGELOG.md` · `docs/changelog/` · `docs/campaigns/2026-09-02-对账优化/verify/t30/`
- **不碰** `src/lib/approvals.ts`(审批内核)· `src/lib/ledger.ts` · `src/lib/deposits.ts` · `src/lib/withdrawals.ts` · `src/lib/manualDeposit*.ts` · `src/lib/payout*.ts` · `prisma/` · `docs/inventory/`(主树有他人在途文件,L-175)· 本战役 `plan.md`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`(`flows.md` · `product-architecture.md` · `modules.md` · `CHANGELOG.md` · PRD),开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。若守卫逼着要改触碰面之外的共享文档(计数类),先停下报告,不要自己改(L-175)。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;`git add` + 校验 + `git commit` 写在同一条命令里;**不 amend,补改追加新提交**;提交信息用单个 `-m`(L-176)。
- worktree 里绝不跑 `prisma db push` · `prisma generate` · `npm run build`。没有 `node_modules` 软链先补(L-163)。
- **C 档**:动手前 Read `.claude/rules/change-discipline.md`,在回报里列「这次验证把什么维度恒定住了」,逐条判「接受风险 / 装约束」。动 `src/lib/` 前读 `src/lib/CLAUDE.md` · `.claude/rules/money-and-ledger.md` · `.claude/rules/multi-tenant-isolation.md`;后台页动手前读 `.claude/rules/admin-design.md`。金额一律 `BigInt` 最小单位;业务拒绝抛 `DomainError` 子类;提示文案不写 markdown。
- 审批动作定义照 `approvalActions.ts` 顶部两条铁律:执行器只调既有业务函数、不现场编造参数。
- **共享库**:`betting_test` 造的数据只在自己的夹具租户里、用完删掉;**不许写任何无 `tenantId` 的全局单例表**(L-170)。实机起实例用自己的端口(不要 3000),先探端口;截图前等加载态结束(L-169)。
- 原始日志一律存成 `.log`(已被忽略)。判绿只认 `; echo EXIT=$?`。本机 shell 是 zsh。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验(T3 档:全量重跑 + 复证 1–2 份;第 8 条逐条对本单第 4 节)。
- 一期关卡 G1 与 PO 走查带上:限额页新一行 · 一张严重单走完「提交 → 别人批 → 关单」。
