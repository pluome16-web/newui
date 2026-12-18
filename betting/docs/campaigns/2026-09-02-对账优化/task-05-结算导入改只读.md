# T5 · 结算导入改只读核对:上传流水只标记、不入账,对不上的进差错台

> 战役「对账优化」一期。派单模式:自动(协议 §8)。执行模型 Sonnet 5(D-430)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md`:§3.8(D08 流水文件核对)· §3.0 匹配形态表(第 410–416 行)· §-1a 存量 · 第 347 行「我方全部法币订单」· 第 568 行(`SettlementLine` 加 `outcome`、`SettlementBatch` 加 `operatorId`)· 附 A 第 7、8 条;
> - 台账 D-414 ④(PO 定结算导入只读、不入账)· **D-459**(本卡怎么切、指挥官代定的口径)。
>
> 前置:T3 / T4 / T30 / T33 已合本地 master。
>
> **拆分(D-459)**:原 T5 行拆成两张。
> - **本卡**:导入改只读核对。
> - **T34**:人工配对 + 候选确认 · 历史存量建单 · 归集验真处置改走差错服务 · 归集那份旧 PRD 的指针。
>
> 流程档 **C**(schema + 服务 + 接口 + 页面 + 规矩文本,碰资金入口)· 验证档 **T3**(移除一条入账路径 + 新的租户数据写入)。执行者在回报第一句声明,可推翻。

## 1. 背景

「结算导入」现在是这样:
- 运营粘贴流水行,系统按单号或付款参考找法币订单,**经人工入账入口直接给订单入账**(`manualDepositRun.ts:352-472`)。
- 它按 `method: 'FIAT'` 查单,会碰 SGPay 单。
- 不支持多行对一单。
- 找不到订单的行不留任何痕迹。

PO 定了(D-414 ④):流水只做**只读核对**,逐行标结果,对不上的进差错台,**一分不入账**。要入账的,运营自己去「确认到账」,走那条路的闸。

## 2. 范围 + 明确不做

### 分两段(同 T3 / T33 的做法)

#### 第 ① 段:表结构(**不 push、不 generate**)

1. `SettlementLine` 加 `outcome String?`,取值:`MATCHED` · `AMOUNT_MISMATCH` · `AWAITING_CREDIT` · `SUSPENSE` · `DOUBLE_CLAIM`。空 = 导入即入账时期的历史行。
2. `SettlementBatch` 加 `operatorId String?`。
3. 两处注释写明取值与「空 = 历史批次」。
4. `docs/data-model.md` 同步。AUTO 块不手写。
5. **本单不新增模型**:只给两张已有表各加一列,`src/lib/reporting.ts` 的上报登记不用动(两张表原本就在登记表里,新列随行上报)。
6. 回报后停下。

#### 第 ② 段:只读核对 + 摘掉入账支(开工前 `git merge master`)

1. **纯层** `src/lib/reconStatementSpec.ts`(新):逐行判定。只接收「已解析的行 + 查到的订单 + 已被别的批次认领的订单集合」,不查库。
   - **键**:行里的单号或付款参考 ↔ 本租户**全部法币订单**(`method: 'FIAT'`,**含 SGPay 单**,PRD 第 347 行)的 `id` 或 `payerRef`。
   - **多对一**:同一批次里指向同一订单的多行**合计**后再比金额(PRD §3.8)。
   - **订单状态 → 结果**(指挥官代定,D-459):
     - `CREDITED` → 比金额,相等 `MATCHED`,不等 `AMOUNT_MISMATCH`;
     - `CREATED` / `CONFIRMING` / `EXPIRED` → `AWAITING_CREDIT`(待到账,**不入账**,提示去确认到账);
     - `FAILED` / `REVERSED` → `SUSPENSE`(挂账),快照里记订单状态,交运营判断;
     - 找不到订单 → `SUSPENSE`;
     - 该订单已被**更早批次**里 `MATCHED` / `AMOUNT_MISMATCH` 的行认领 → `DOUBLE_CLAIM`。同一批次内的多行是多对一,不算重复认领。
   - **比哪个金额**:订单的「应核金额」必须复用 SGPay 判金额不符时用的那一份取值(`deposits.ts:928` 附近的 `sgpayMismatch` 判定所读的字段 / 函数)。**不许另写一套**;找不到可复用的,停下报告。币种不同一律 `AMOUNT_MISMATCH`。金额一律 `BigInt` 最小单位,换算用 `money.ts`。
   - **挂账的候选建议**:按「金额相等 + 行时间 ±30 分钟 + 同通道」找候选订单,只写进差错单快照(例如 `theirsSnapshot._candidates`),**不自动认定**。唯一候选时标 `unique: true`。「确认候选 / 人工配对」是 T34 的事。流水行如果没有时间,就不找候选,快照里写明原因。
2. **服务** `src/lib/reconStatementImport.ts`(新):
   - 解析(复用现有结算导入的行格式与解析函数,不另写一套)→ 查单 → 调纯层 → 落库。
   - **批次、行(带 `outcome` / `matched` / `matchedOrderId`)与 `ReconMatch`(`by: SYSTEM`,一对一或多对一)写在一个事务里**(PRD §3.8「整批结果一个事务写」)。
   - 对不上的行开差错单(维度 `D08`),挂 `settlementLineId`:
     - `AMOUNT_MISMATCH` → `amount_diff`(带差额);
     - `AWAITING_CREDIT` → `awaiting_credit`;
     - `SUSPENSE` → `suspense`;
     - `DOUBLE_CLAIM` → `double_claim`。
   - **`openOrRecur` 现在自己开事务**(`reconExceptions.ts:143`)。给它加一个可选 `tx` 参数:传了就用传进来的,不传行为一字不变(照 `writeAudit(…, tx)` 的先例)。建单与批次写入同生同死;不许「批次落了、差错单没建」。
   - **幂等键**(`dedupeKey`):
     - 订单类用 `D08:<细类>:<订单 id>`;
     - 挂账用 `D08:suspense:<通道>:<参考或 none>:<币种>:<金额>`。
     - 同一份流水重复上传 → 复现计数 +1,不开新单。
   - **不写 `DepositOrder` 的任何列**:对账不改业务单(PRD §4.7);`DepositOrder.settlementLineId` 保持历史写入,不再写。
   - 写一条审计 `settlement.statement.imported`,元数据是五种结果各多少行。**不调任何入账函数**。
3. **接口** `src/app/api/admin/settlements/route.ts`:
   - `POST` 改调新服务,返回逐行结果。去掉审批闸与原因必填,只读不需要。仍是 `recon.manage` + `tenantOnly`。
   - `GET` 带出五种结果的计数。历史批次(`outcome` 全空)标「导入即入账时期」。
4. **摘掉入账支**:
   - `manualDeposit.ts` 的 `kind: 'settlement'`、`manualDepositRun.ts` 的 `runSettlementImport` 与分派分支、`manualDepositSpec.ts` 的 `settlement_import` 来源,全部移除。
   - **在途审批单**:payload `source === 'settlement_import'` 的 `deposit.manualCredit` 单子执行时,一律抛业务拒绝(`DepositError` 一族),文案「结算导入已改为只读核对,本审批不再入账」。写 `<动作>.rejected` 审计,**不入账**。要有测试钉住。
   - `riskDetailSpec.ts` / `auditDetailSpec.ts` 里的 `settlement_import` 中文标签**保留**,历史记录还要显示。
5. **页面** `src/app/admin/reconciliation/ReconciliationClient.tsx` 上传区(约 382–464 行):
   - 结果改成五种中文结果(用 T31 统一词表,没有就在词表里登记)。
   - 去掉「已入账 / 走审批」的措辞与分支,原因输入框去掉。
   - 历史批次标「导入即入账时期的批次」。
   - 每行有差错单的,给一个去差错台的链接(`/admin/reconciliation/exceptions`,能带单号定位最好;不能就只跳列表,回报写明)。
6. **守卫**:
   - `test/reconExceptionImportGuard.test.ts` 的扫描入口**加上** `src/lib/reconStatement*.ts` 与 `src/app/api/admin/settlements/route.ts`。它们的传递 import 同样不许到达 `ledger` / `deposits` / `manualDeposit*` / `withdrawals` / `payout*`(只许加严)。
   - `test/fundsEntrances.ts` 里把「结算导入」从资金入口登记表移除或改类别,按那张表的规矩来,回报写明依据。
   - `test/manualDepositEntry.test.ts`、`test/auditSameTx.test.ts`、`test/manualDepositSpec.test.ts` 里锚在结算导入上的断言**随改动同步**,不许放宽其余断言(L-172)。
7. **E2E**:
   - `scripts/e2e-manual-deposit-http.ts` 与 `scripts/e2e-audit-same-tx*.ts` 里结算导入那几段删掉。
   - 新写 `scripts/e2e-recon-statement.ts`(服务层,`betting_test`,自建夹具租户、`trackTenant`、跑完回查为 0,登记 `dbScriptScopes.ts` 与 `test-rewards.mjs`)。必须覆盖第 4 节行为 1–7。
8. **规矩文本**(`.claude/rules/money-and-ledger.md`):**照第 2′ 节原文替换,一字不改**。要改措辞就停下报告,由指挥官转 PO。
9. **PRD 指针**:
   - `docs/prd/2026-09-18-funds-entry-and-internal-control.md` 元信息加一行指针:§3.1 表「结算导入」一行被推翻,指向本 PRD §3.8 与本卡。
   - 本 PRD 附 A 第 8 条后加勘误:「第 4 条(D-414 a 放宽)已于 v2.1 撤回,无需补裁决」。
   - 本 PRD 元信息「推翻」第 2 条(归集)的指针归 T34,本卡不动。
10. **文档**:
    - `flows.md`:人工入账节删结算导入一支;对账节加「流水文件核对」一段;
    - `product-architecture.md`;
    - `modules.md`(仅 `docs:sync`);
    - `CHANGELOG`;
    - `docs/knowledge-base-player.md`:玩家不可见,**不改**。

### 2′. 规矩原文(`.claude/rules/money-and-ledger.md`,**PO 过目后定稿**;没收到 PO 同意,指挥官不合入)

**改动一**:节标题「人工入账(确认到账 · 结算导入 · 手工补记 · SGPay 反查)」→「人工入账(确认到账 · 手工补记 · SGPay 反查)」;正文「**五种来源各自的闸**」→「**四种来源各自的闸**」;表格删掉「结算导入」一行;表格下方加一条:

> - **结算导入不再是入账来源**(2026-09-25,战役「对账优化」T5,PRD `docs/prd/2026-09-22-reconciliation-system.md` §3.8):上传的流水只做只读核对,逐行标「已匹配 / 金额不符 / 待到账 / 挂账 / 重复认领」,对不上的进差错台,**一分不入账**;「待到账」提示运营去上面的确认到账入口,走那一行的闸。`source: 'settlement_import'` 的在途审批单执行时一律拒绝并写明原因,不入账。

同节「`manual_credit` 风控标记」一条里「四种人工来源」→「三种人工来源」。

**改动二**:在「人工入账」节之后新增一节:

> ## 对账体系不写分录(2026-09-25,战役「对账优化」)
>
> 对账(差错台、流水文件核对、各维度勾对)只登记「哪里对不上」,**从不调 `postJournal`、不改任何余额、不改业务单**;差额记在差错单的 `diffMinor` / `unrecoveredMinor` 上。要给玩家入账 → 跳到上面的人工入账入口,走它的闸。机器判据:`test/reconExceptionImportGuard.test.ts`(差错台与流水文件核对的文件,传递 import 不许到达记账执行层)。

### 明确不做

- 人工配对、确认候选、历史存量建单、归集处置(都在 T34);
- 待到账的自动自愈(订单后来入账了,差错单自动关):T34 或后续评估;
- 新页面 / 新菜单(「流水文件核对」页签归 T11,本卡只改旧页上传区的措辞与结果);
- 双向账单导入(PRD §6.3 留位);
- 改人工入账其余四条来源的任何闸。

## 3. 交付物与取证

- 两段各至少一个提交,不 amend。
- 留档:`docs/campaigns/2026-09-02-对账优化/verify/t5/`。

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema → data-model | ✅ | 两列 |
| flows | ✅ | 人工入账节 + 对账节 |
| modules | ✅ | 仅 `docs:sync` |
| product-architecture | ✅ | 结算导入状态 |
| `src/lib` 资金逻辑 → rules | ✅ | 第 2′ 节原文 |
| change-map | ❌ | 不改约定 |
| handover-deployment | ❌ | 无新环境变量、无新常驻进程。**在途审批单的上线动作写进 CHANGELOG 与回报**,由指挥官转发布说明 |
| knowledge-base-player | ❌ | 玩家不可见 |
| 后台页面 → 实机 | ✅ | 见第 4 节 |
| CHANGELOG | ✅ | 一条 |

### 取证(本地 master `b5a9229d`,2026-09-25,指挥官与探查子代理核过)

```
src/app/api/admin/settlements/route.ts:56-59   POST → submitManualDeposit(kind:'settlement')
src/lib/manualDepositRun.ts:352-472            runSettlementImport(逐行 creditFiatDeposit)
src/lib/manualDepositRun.ts:379-382            只按 method:'FIAT' 查单 → 会碰 SGPay 单
src/lib/manualDepositRun.ts:404-406            未匹配行 continue,零留痕
prisma/schema.prisma:2222-2250                 SettlementBatch / SettlementLine;matched、matchedOrderId 从未被写
src/lib/reconExceptionSpec.ts                  amount_diff(ANY)· suspense / awaiting_credit / double_claim(D08)已登记、零调用方
src/lib/reconExceptions.ts:138-143             openOrRecur 自开事务,无 tx 参数
prisma/schema.prisma ReconMatch                全仓零写入;recon_match_equal 关单凭据在读它
本机 betting:source=settlement_import 的审批单 0 条 · SettlementLine 0 行
```

## 4. 完成判据

**档位 T3**。基线 = 本地 master `b5a9229d` 的全量:**8418 / pass 8403 / todo 15 / fail 0**。15 条 todo 按 ADR-54「照跑照报、不判红」,不许改。收尾写「基线 + 新增 − 删除 = 终数」,并逐条解释删掉的测试(只许是结算导入入账支的断言)。

### 先证明测量工具是对的

纯层逐格断言,不合成「至少一项」:
- 五种结果各一格;
- 多对一两格(两行合计 = 订单 → `MATCHED`;合计 ≠ → `AMOUNT_MISMATCH`);
- 跨批次重复认领一格;同批多行不算重复认领一格;
- `FAILED` / `REVERSED` → 挂账各一格;
- 币种不同一格;
- 挂账候选:唯一候选、多个候选、零候选、行无时间,各一格。

### 行为

1. 上传一批 → 逐行出五种结果。**账本分录数、所有玩家余额、所有订单的状态与 `creditedUsdCents` 前后完全不变**(E2E 前后各快照一次,逐字段比)。
2. 对不上的行各开一张 D08 差错单,挂 `settlementLineId`,细类照第 2 节;同一份流水再传一次 → 各单复现计数 +1,**不开新单**。
3. `MATCHED` 的行写 `ReconMatch(by: SYSTEM)`,多对一时 shape 为多对一,金额两边相等。
4. 建单失败(构造 `openOrRecur` 抛错)→ 整批回滚:批次、行、配对、差错单都不落库。
5. SGPay 单参与匹配,但仍然只读(它的 `reconStatus` 不被改写)。
6. 在途审批单(payload `source: 'settlement_import'`)执行 → 业务拒绝、写 `.rejected` 审计、不入账。
7. **隔离**:A 租户的流水行不会匹配到 B 租户的订单;A 租户操作员看不到 B 租户的批次。
8. 守卫:扫描面包含新文件与 settlements 路由;构造片段让新服务 import `./ledger` → 必红并点名。

### 实机(对账页上传区 1440 一份;自己的实例、`betting_test`、自己的夹具租户)

- 粘贴五行,分别造出五种结果 → 页面结果显示五个中文结果词,没有「已入账」字样;有差错单的行能跳到差错台。
- 历史批次标签显示。
- 控制台零报错。
- 列宽 / 横滚 / 行高:上传结果如是表格,照 `test/adminTableScrollX.test.ts` 的写法;是列表就写「不适用」。
- 读者:租户财务 / 运营。中心托管与自托管各写一句。
- 用完删夹具并回查为 0。

### 证伪(4 份,**日志最后一行必须是 `EXIT=1`**,报错点名被拆项)

1. 纯层把多对一的合计改成只取第一行 → 多对一那格红;
2. 服务里去掉建单与批次同事务(`openOrRecur` 不传 `tx`)→ 行为 4 红;
3. 查单去掉 `tenantId` → 隔离那格红;
4. 在途审批单的拒绝分支改回调旧入账 → 行为 6 红。

恢复只用改前 `cp` 的字节级备份,命令里不许出现 `git`。日志末行用 `; echo EXIT=$? >> 日志` 追加(T33 的四份证伪日志漏了这一行,L-182)。

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(在提交之后的 worktree 上跑)。
- **L-181**:`grep` 出 `submitManualDeposit` / `runManualDeposit` / `settlements` 路由在 `scripts/` `test/` 的全部调用方,凡是 E2E 全部实跑贴末行;另外 `test-rewards.mjs` 里名字带「人工入账」「差错」「审计同事务」的 E2E 全部实跑。

## 5. 文件触碰面

**写**:
- `prisma/schema.prisma`(仅第 ① 段)
- `src/lib/reconStatementSpec.ts`(新)· `src/lib/reconStatementImport.ts`(新)
- `src/lib/reconExceptions.ts`(只加 `openOrRecur` 的可选 `tx`)
- `src/lib/manualDeposit.ts` · `src/lib/manualDepositRun.ts` · `src/lib/manualDepositSpec.ts`(只摘结算导入)
- `src/lib/` 状态词表(如需登记五个结果词)
- `src/app/api/admin/settlements/route.ts`
- `src/app/admin/reconciliation/ReconciliationClient.tsx`(只动上传区)
- `test/`(同步,不许放宽)
- `scripts/e2e-recon-statement.ts`(新)· `scripts/e2e-manual-deposit-http.ts` · `scripts/e2e-audit-same-tx*.ts` · `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs`
- `.claude/rules/money-and-ledger.md`(照第 2′ 节原文)
- `docs/prd/2026-09-18-funds-entry-and-internal-control.md`(只加指针)· `docs/prd/2026-09-22-reconciliation-system.md`(只加附 A 第 8 条勘误)
- `docs/data-model.md` · `docs/flows.md` · `docs/product-architecture.md` · `docs/modules.md`(仅 `docs:sync`)· `docs/CHANGELOG.md` · `docs/changelog/`
- `docs/campaigns/2026-09-02-对账优化/verify/t5/`

**不碰**:
- `src/lib/ledger.ts` · `src/lib/deposits.ts`(只读,取证可以,不改)· `src/lib/withdrawals.ts` · `src/lib/payout*.ts` · `src/lib/approvals.ts`
- 归集相关(`sweepVerify*` · `sweep-ack` 路由 · `SweepClient.tsx`,归 T34)
- `docs/inventory/`(全景页限流计数如因路由数变化,只在你自己的 worktree 改那一个数字,主树由指挥官按 D-449 合)
- 本战役 `plan.md`

## 6. 规矩摘要

- **第一步:祖先校验**(L-179):`git merge-base --is-ancestor <派单提交> HEAD`;不通过且工作区干净 → `git switch -C "$(git branch --show-current)" <派单提交>` 再校验;还不通过就停下报告。
- **并行会话四条**:
  - 只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`;
  - 不认识的路径不碰;
  - 验证与证伪在自己的 worktree 做;
  - 别人在途的文件一个都不许动(含 `git stash`)。
- 凡本单要写的 `docs/*.md` 与 `.claude/rules/*.md`,开工前逐份 `git status` 查,在途的不碰、退回指挥官。
- `git commit` 之前先 `git diff --cached --stat`;add + 校验 + commit 写在同一条命令里;不 amend;单个 `-m`。
- worktree 里绝不跑 `prisma db push` · `prisma generate` · `npm run build`。没有 `node_modules` 软链先补(L-163)。
- **C 档**:
  - 动手前 Read `.claude/rules/change-discipline.md`,回报列「这次验证把什么维度恒定住了」。
  - 动 `src/lib/` 前读 `src/lib/CLAUDE.md` · `.claude/rules/money-and-ledger.md` · `.claude/rules/multi-tenant-isolation.md`;后台页读 `.claude/rules/admin-design.md`。
  - 金额一律 `BigInt` 最小单位;业务拒绝抛 `DomainError` 子类。
- **资金红线**:本卡是**移除**一条入账路径。任何让结算导入仍能改变余额、订单状态或写分录的残留,都是本卡要消灭的形态;拿不准就停下问。
- **共享库**:`betting_test` 造的数据只在自己的夹具租户里、用完删掉;不许写任何无 `tenantId` 的全局单例表(L-170)。实机用自己的端口(不要 3000),先探端口。
- 原始日志存 `.log`;判绿只认 `; echo EXIT=$?`;本机 shell 是 zsh(变量后紧跟冒号要写 `${B}`)。

## 7. 验收方式

- **第 ① 段回来**:指挥官核两列 → 合入本地 master → `prisma generate` → 两库落库(PO 已授权本机库落库自动执行,D-457)→ 全量重跑 → 通知第 ② 段。
- **第 ② 段回来**:
  - 按协议 §8.3 八条核验(T3:全量重跑 + 复证 1–2 份;第 8 条逐条对本节第 4 节);
  - 指挥官亲跑 `test-rewards.mjs` 里人工入账 / 差错 / 审计同事务族的全部 E2E;
  - **规矩文本**:核对与第 2′ 节逐字一致;PO 未同意前不合入。
- **上线动作**(写进发布说明):线上库发布前只读查一次 `deposit.manualCredit` 且 `source = settlement_import` 的在途审批单数量;非 0 要告诉 PO,那些单子上线后会被拒绝、不入账。
