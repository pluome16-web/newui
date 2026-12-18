# T6ab · 数据接入层底座(上):六张表 + 证据读写层 + 规则登记表

> 战役「对账优化」一期(批次 B2 的前半)。派单模式：自动(协议 §8)。执行模型 Sonnet 5(D-430)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md`:§2.0.2 观测存证(第 247–250 行)· §2.0.4 数据源健康(第 262–266 行)· §3.0.1 规则登记表(第 403–405 行)· 数据模型(第 565 行「同 v1」,v1 原文在提交 `0793dc10` 第 440–444 行)· 幂等 ①(第 921 行，**2026-09-25 勘误：`ReconRun` 只追加**)· §6「证据不可变、本期不清理」(第 1004 行)· 批次 B2(第 835 行);
> - 台账 D-470(T6 探查结论)· **D-473**(PO:`ReconRun` 只追加)· **D-475**(本卡指挥官代定的表结构与拆法)。
>
> 前置:T3 已合本地 master。
>
> 流程档 **C**(新增 schema 模型)· 验证档 **T3**(新表)。**本卡含 schema,分两段**(D-440):
> - **第①段只改 schema**(加文档与 `reporting.ts` 表态),worktree 里**不 generate、不 push**;交回指挥官落库;
> - **第②段**写读写层与规则登记表。
>
> 执行者在回报第一句声明档位，可推翻。T6c(通道能力声明 · 多次复核调度 · 历史回补任务的执行)另开一张。

## 1. 背景

后面每个「和外部对账」的维度(链上 D01 / D02 / D03、SGPay D05 / D06、厂商、调节表)都要三样东西:
- 把对方那本账**落库存证**;
- 每轮核对落一行**结论**;
- 记**数据源健不健康**。

PRD 把它们放在同一批做，原因是避免每个维度各造一份(第 835 行)。目前这些表一张都没有(D-470 探查)。

PO 2026-09-25 定(D-473 ①):**结论只追加**。每次重核写新的一行，当前结论取最新一行，历史全部留着。PRD §6 还规定观测存证同样只追加、本期不清理。

## 2. 范围 + 明确不做

### 第①段 · 表结构(`prisma/schema.prisma`)

字段名以下面为准;类型与索引有更好的写法可以调，但回报里要写明改了什么、为什么。所有表都带 `tenantId`,并以它开头建索引。

1. **`ReconObservation`**(对方那本账的存证，只追加):
   - 字段:`id` · `tenantId` · `dimension` · `windowDate`(`String`,`YYYY-MM-DD`,按租户日界)· `sourceKind`(新枚举 `ReconSourceKind`:`THIRD_PARTY` / `SAME_SOURCE` / `CHANNEL_API` / `FILE`)· `factKey`(事实键，如 `txHash:logIndex`、SGPay 单号)· `contentHash`(原样数据的内容指纹)· `raw`(`Json`)· `observedAt`。
   - 唯一键 `(tenantId, dimension, factKey, contentHash)`:同一事实、内容不变，不重复写;内容变了就写新行，旧行不动(D-475 ①)。
   - 索引 `(tenantId, dimension, windowDate)`、`(tenantId, dimension, factKey, observedAt)`。
2. **`ReconRun`**(每维度每窗口一轮结论，只追加，**一轮结束时一次写入，写完不改**):
   - 字段:`id` · `tenantId` · `dimension` · `windowDate` · `trigger`(新枚举 `ReconRunTrigger`:`SCHEDULED` / `RECHECK_T1` / `RECHECK_T7` / `MONTH_END` / `BACKFILL` / `MANUAL` / `UPLOAD`)· `sourceKind?` · `consistentCount` · `mismatchCount` · `unresolvableCount` · `pendingCount` · `expectedCount?` · `scannedCount?`(覆盖率 = 实扫 / 应扫)· `unresolvableReason?` · `error?` · `startedAt` · `finishedAt`。
   - **无唯一键**。索引 `(tenantId, dimension, windowDate, finishedAt)`,用于取最新一行。
3. **`ChannelBalanceSnapshot`**(通道余额快照,D06,只追加):
   - 字段:`id` · `tenantId` · `channel` · `snapshotDate`(租户日)· `balanceMinor`(`BigInt`)· `currency` · `raw`(`Json`)· `takenAt`。
   - 索引 `(tenantId, channel, takenAt)`。
4. **`ReconSourceHealth`**(数据源最新状态，照 `ChainScanStatus` 同构，可改写):
   - 主键 `(tenantId, sourceKey)`;
   - `sourceKey` 形如 `TRON:THIRD_PARTY`、`sgpay:query`、`sgpay:balance`;
   - 其他字段:`lastAttemptAt` · `lastOkAt?` · `outcome` · `detail?`(截断 500 字)· `indexedUpTo?`(数据源自报的已索引进度)· `quotaUsed?` · `quotaLimit?`。
5. **`ReconSourceDaily`**(每日计数，算 7 日成功率):主键 `(tenantId, sourceKey, day)`;字段 `attempts` · `successes`。
6. **`ReconBackfillJob`**(运营发起的历史回补任务，要能看进度与失败原因):
   - 字段:`id` · `tenantId` · `dimension` · `fromDate` · `toDate` · `status`(新枚举 `ReconBackfillStatus`:`QUEUED` / `RUNNING` / `DONE` / `FAILED` / `CANCELLED`)· `requestedBy` · `progressDone` · `progressTotal` · `error?` · `createdAt` · `startedAt?` · `finishedAt?`。
   - 索引 `(tenantId, status)`。「同一租户同一时间只许一个进行中」由 T6c 在代码里保证。
7. **`src/lib/reporting.ts`**:六张表逐一表态被捕获还是排除，照文件头的判据写理由(与 `ReconException` 等差错表的先例对照)。拿不准的停下报告，不许猜。
8. **文档**:`docs/data-model.md`(新表、枚举、只追加语义、索引用途)· `docs/architecture.md`(如有数据模型清单)· `prisma/CLAUDE.md`(如需)。
9. 第①段**不写任何读写代码**。

### 第②段 · 读写层与规则登记表

1. **证据读写层**(新文件 `src/lib/reconEvidence.ts`,`server-only`,只读写上面六张表，不 import 记账执行层):
   - `recordObservation(...)`:算内容指纹，按唯一键「有则跳过、无则插入」,返回是否新写;
   - `recordRun(...)`:一轮结束时插入一行;`latestRun(tenantId, dimension, windowDate)` 取最新一行(按 `finishedAt`,相同再按 `id`);`runHistory(...)` 按时间列出;
   - `recordBalanceSnapshot(...)`;
   - `recordSourceAttempt(tenantId, sourceKey, outcome, facts)`:同一事务更新 `ReconSourceHealth` 并给 `ReconSourceDaily` 当天计数加一;
   - 纯层 `sourceHealthVerdict(...)`(新文件 `src/lib/reconEvidenceSpec.ts`):7 日成功率低于 90% 或 24 小时无成功 → 黄，并给一句可读原因;从没尝试过 → 「未启用」,不给绿;
   - 所有查询带 `tenantId`;没有「全库」读法，平台汇总另走 `adminScope` 的写法，本卡不做。
2. **规则登记表**(新文件 `src/lib/reconRuleRegistry.ts`,纯数据 + 类型,PRD §3.0.1):
   - 每个维度一条：匹配键优先级 · 比较字段 · 容差 · 允许的匹配形态 · 等待窗口 · 可自愈细类。
   - **本卡只登记 D08 一条，并让它有真实读者**:把流水核对里写死的「候选时间窗 ±30 分钟」(`reconStatementSpec.ts:98` 与 `reconStatementImport.ts:106-107` 两处)改成读登记表。T5 的行为逐字不变，现有 E2E 全绿为证。
   - 可自愈细类**不另写一份**:从 `KIND_REGISTRY` 派生，或只引用，不复制。
   - 守卫：登记表里每条规则的可自愈细类都必须在 `KIND_REGISTRY` 里 `selfHealable: true`;D08 那条的时间窗被流水核对读到(证伪能红)。
3. **文档**:
   - `flows.md` 数据接入层一小节(存证只追加、结论取最新、健康判据)。注意体积守卫，超了照分册先例拆;
   - `modules.md`(`docs:sync`);
   - `product-architecture.md` 一句;
   - `CHANGELOG`。

### 明确不做

- 通道能力声明、多次复核调度、历史回补的执行、健康信号的页面展示:T6c 与各页面卡做;
- 任何维度的取数适配器(T7 / T10)与勾对判定(T8 / T10);
- 数据清理策略(PRD 明文本期不清理);
- D08 以外的规则登记(各维度的卡做到时再登记)。

## 3. 交付物与取证

- 第①段一个提交(只含 schema、`reporting.ts`、文档);第②段至少一个提交。不 amend。
- 留档 `docs/campaigns/2026-09-02-对账优化/verify/t06ab/`:
  - 每个 E2E 的原始日志都存进这里(L-183);
  - 另写一份入库的 `证伪摘要.md`。

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema | ✅ | 第①段:六张表 + 三个枚举;`data-model.md` · `architecture.md`;`src/lib/reporting.ts` 逐表表态 |
| flows | ✅ | 第②段:数据接入层一小节 |
| modules | ✅ | 仅 `docs:sync` |
| product-architecture | ✅ | 一句 |
| rules | ❌ | 不改资金规则 |
| handover / knowledge-base-player | ❌ | 无运维动作;玩家不可见 |
| 后台页面 → 实机 | ❌ | 本单不碰页面 |
| CHANGELOG | ✅ | 每段一条 |

### 取证(本地 master `d2b7418d`,2026-09-25,指挥官核过)

```
git show 0793dc10:docs/prd/2026-09-22-reconciliation-system.md   第 440–444 行:三表 v1 字段(ReconRun 原为唯一键覆盖写)
docs/prd/2026-09-22-reconciliation-system.md:921   勘误 D-473:ReconRun 只追加
docs/prd/2026-09-22-reconciliation-system.md:1004  证据不可变、只追加、本期不清理
prisma/schema.prisma:2186-2202                     ChainScanStatus(健康表同构先例)
src/lib/reporting.ts:21 / :173                     CAPTURE_EXCLUDED_TABLES / CAPTURE_INCLUDED_TABLES;:281-291 差错表先例
src/lib/reconStatementSpec.ts:98 · reconStatementImport.ts:106-107   ±30 分钟候选窗两处写死
```

## 4. 完成判据

**档位 T3**。基线由派单消息给出;15 条 todo 按 ADR-54 照跑照报，不许改。收尾写「基线 + 新增 − 删除 = 终数」;有动态生成的用例变化，也逐条说明。

### 第①段

- `npx prisma validate` 通过(不 generate、不 push)。
- `reporting.ts` 六表齐全，相关守卫(`test/capture.test.ts` 等)在指挥官落库、generate 之后跑绿;第①段回报里列出你预期会受影响的守卫。
- `data-model.md` 写明「只追加」语义和「当前结论 = 最新一行」的读法。

### 第②段 · 先证明测量工具是对的

纯层逐格断言:
- `sourceHealthVerdict`:从没尝试一格;7 日成功率 90% 整一格(不黄);89.9% 一格(黄);24 小时无成功一格(黄);额度字段为空一格;
- 内容指纹：同内容不同键顺序 → 同指纹一格;内容改一字 → 不同指纹一格。

### 第②段 · 行为(服务层 E2E,新脚本 `scripts/e2e-recon-evidence.ts`,只用自建夹具租户)

1. 同一事实同内容写两次 → 1 行;内容变了再写 → 2 行，旧行一字不变。
2. 同一窗口写三轮结论 → 3 行;`latestRun` 返回最后一轮;`runHistory` 按时间给出三行。
3. `recordSourceAttempt`:成功、失败交替 → 最新状态与当天计数正确;事务中途失败(构造)→ 两表都不变。
4. 隔离：租户 A 的读法读不到 B 的任何一行(六张表各一格)。
5. 规则登记表:D08 时间窗改一个值(测试里注入或证伪时改)→ 流水核对的候选范围跟着变。原有 `e2e-recon-statement.ts`、`e2e-recon-match.ts` 全绿，行为一字不变。
6. 不动钱：全程分录数与余额不变。

### 证伪(第②段 4 份，日志最后一行必须是 `EXIT=1`,用 `; echo EXIT=$? >> 日志` 追加，报错点名被拆项)

1. `recordObservation` 去掉内容指纹，直接按事实键更新 → 行为 1「旧行一字不变」红;
2. `latestRun` 改成取最早一行 → 行为 2 红;
3. 读法去掉 `tenantId` → 行为 4 红;
4. 流水核对改回写死 30 分钟、不读登记表 → 行为 5 红。

恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`。

### 收尾

- 第②段:`npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(在提交之后的 worktree 上跑)。
- L-181:`reconStatementSpec` 里候选窗的全部调用方(含上传路由)逐个核;`test-rewards.mjs` 里名字带「流水」「差错」的 E2E 全部实跑，原始日志存 `verify/t06ab/`。
- 已知旧红：别的会话正在修，不许在本卡改;跑到时如果还红，写明「已知旧红，非本卡引入」:
  - `scripts/e2e-audit-same-tx-http.ts` 第 ② 段;
  - `scripts/e2e-approval-semantics-http.ts` 第 ⑦ 段。

## 5. 文件触碰面

**写**:
- 第①段:`prisma/schema.prisma` · `src/lib/reporting.ts` · `docs/data-model.md` · `docs/architecture.md` · `prisma/CLAUDE.md`(如需)· `docs/CHANGELOG.md` · `docs/changelog/`
- 第②段:
  - `src/lib/reconEvidence.ts`(新)· `src/lib/reconEvidenceSpec.ts`(新)· `src/lib/reconRuleRegistry.ts`(新);
  - `src/lib/reconStatementSpec.ts` · `src/lib/reconStatementImport.ts`(只改候选窗改读登记表);
  - `test/`(新测试;同步现有测试，不许放宽);
  - `scripts/e2e-recon-evidence.ts`(新，登记 `dbScriptScopes.ts` 与 `test-rewards.mjs`);
  - `docs/flows.md`(或分册)· `docs/product-architecture.md` · `docs/modules.md`(`docs:sync`)· `docs/CHANGELOG.md` · `docs/changelog/`;
  - `docs/campaigns/2026-09-02-对账优化/verify/t06ab/`。

**不碰**:
- 记账执行层 · `src/lib/reconExceptions.ts` · `src/lib/reconExceptionSpec.ts`(只读)· 任何页面与接口文件
- 两份已知旧红脚本 · `.claude/rules/` · 两份 PRD · 本战役 `plan.md` · `docs/inventory/overview-2026-09-10.html`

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
  - 第①段交回后由指挥官落两库并 generate;第②段开工前先确认本机 Prisma 客户端已含新表(`node_modules/.prisma/client` 里 grep 得到 `ReconObservation`)。
  - 后果(L-185):build 会在 `.next/standalone/` 留下指向全机共享 `node_modules` 的软链，下一次 `next dev` 清理时会把它整个删空。
- `node_modules` 没软链先补;E2E 需要 `.env` 就软链主树的 `.env`,**绝不提交它**。
- **C 档**:
  - 动手前 Read `.claude/rules/change-discipline.md`,回报列「这次验证把什么维度恒定住了」。
  - 动 `src/lib/` 前读 `src/lib/CLAUDE.md` · `prisma/CLAUDE.md` · `.claude/rules/money-and-ledger.md`(含「对账体系不写分录」)· `.claude/rules/multi-tenant-isolation.md`。
  - 金额一律 `BigInt` 最小单位。
- **资金红线**:存证与结论只写这六张表，绝不 `postJournal`。
- **共享库**:`betting_test` 的夹具只在自己的租户里，用完删掉;不借用现成租户;不许写任何无 `tenantId` 的全局单例表(L-170)。
- 原始日志存 `.log`;判绿只认 `; echo EXIT=$?`;本机 shell 是 zsh(变量后紧跟冒号写 `${B}`)。

## 7. 验收方式

- 第①段：指挥官核 schema → 临时目录合并 → 主树 `prisma generate` → 两库 `migrate diff` 取语句、事务内执行(betting 剔除 `heroImageId` 三条,D-443)→ 回查零差异 → 通知第②段开工。
- 第②段：指挥官按协议 §8.3 八条核验(T3:全量重跑 + 复证 1–2 份;第 8 条逐条对本卡第 4 节)。
