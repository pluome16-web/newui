# T7c · 链上独立取数「超预算时怎么选地址」—— 地址少时照旧全扫;地址多到一轮扫不完时，优先扫金库和当天有动账的地址，其余轮转，窗口不再整片「核不了」

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Opus 5.5(D-526)。
>
> 依据：台账 **D-539**(PO 选覆盖方案 A)· **D-555**(本卡口径，含对 D-539 描述的勘误)。
>
> 前置:T8e 已合入(同碰取数层)。
>
> 流程档 **C**(资金对账取数口径 + 两条链)· 验证档 **T3**。不改表结构，一段做完。执行者在回报第一句声明档位，可推翻。

## 1. 背景与口径

只读探查(master `8347b585`)结论:

- **现在是「入过账的地址天天全扫」**:TRON `chainEvidence.ts:206-226`、EVM `chainEvidenceEvm.ts:201-218` 同一算法 —— `toScan = 金库 ∪ creditedDepositAddresses(历史上所有入过账的地址，只增不减,chainEvidenceShared.ts:38-45)∪ 从没入过账的地址按 derivationIndex%7 轮到今天的那一组(splitDailyAndRotation,chainEvidenceSpec.ts:137-152)`;**同源与第三方共用这一个集合**;每轮预算 400 次请求(TRON `chainEvidence.ts:69 / :148`,EVM `chainEvidenceEvm.ts:46 / :53`)。
- **规模上去后的后果**:入过账的地址一多，一轮 400 次扫不完 → 覆盖率 < 100% → 窗口判「核不了」→ D01 / D02 / D03 **整轮继承「核不了」、不做勾对**(`cryptoRecon.ts:403-406 / :628-631 / :758-762`)。不是「查得慢」,是「整片停摆」。
- **勘误 D-539**:D-539 写「其余地址 7 天轮一遍」,但取数窗口只有一天 —— 轮到某地址那天只看它**当天**的转账，另外 6 天打进它的钱第三方 / 同源都看不到。本卡按「只看当天」做;是否要「轮到那天回看 7 天」交 PO 定(D-555),不在本卡。

**D-555 口径(指挥官代定，PO 可推翻)**:

1. **两种模式，按地址数自动切换**:
   - **装得下(全集 ≤ 一轮容量)**:行为**与现在逐字相同**(金库 ∪ 入过账的 ∪ 从没入过账的轮到今天那组)。现有 E2E(第三方 ④b、TRON 同源 ⑫ 等)不许改断言。
   - **装不下**:`计划 = 金库 ∪ 当天有动账的地址 ∪ 入过账但当天没动账的地址按 derivationIndex%7 轮到今天那组 ∪ 从没入过账的轮到今天那组`。计划仍超容量时按优先级截断：金库 > 当天有动账 > 入过账的轮转 > 从没入过账的轮转;被截掉的计入「应扫未扫」,覆盖率如实 < 100%。
   - 「一轮容量」由预算推出(TRON 按每地址每代币至少 1 次请求、EVM 按每地址收付 2 次),换算只写一处。
2. **应扫数 = 计划集合的大小**(不是全集)—— 否则装不下模式下每个窗口都判「核不了」,改了等于没改。覆盖率、`windowVerdict`(`chainEvidenceSpec.ts:79`)口径不动。`ReconRun` 结论里写明本轮模式(全扫 / 选址)与计划规模，运营看得到「今天只扫了哪一部分」。
3. **同源和第三方用同一个计划**(同源同样线性增长、同样卡在 400)。回落逻辑不动(第三方真失败 → 整窗口回落同源、按同一计划重扫)。
4. **「当天有动账」**:该窗口内**创建**的充值单地址(任意状态，有地址即算;时间窗 = `[窗口起, 窗口止 + D01 候选缓冲)`,照 `cryptoRecon.ts:771-773`)∪ 该窗口内的归集记录源地址 `SweepRecord.fromAddress`(同样带缓冲)。出款不另取(付款方就是金库，已在计划里)。地址归一用现成的分链写法(`addrKey(network, …)`),TRON 不转小写。
5. **可复现**:计划只由「窗口日期 + 截至窗口止(含缓冲)的库内事实」决定 ——「入过账的地址」取**首次入账早于窗口止**的地址，不取「此刻」的全集。T+1 / T+7 复核重新取数时必须得到同一个计划(`cryptoRecon.ts:985-987` 只认本轮取到的事实)。
6. **「有余额」用「入过账」代替**:拿不到逐地址余额(D04 只在不符时落观测;偿付只留每链前 50 个;且对账取数层不许引用 `solvency` / `sweepByChain`,`reconExceptionImportGuard.test.ts:52 / :175`)。
7. **预算常量不改**(400),`docs/integrations.md` 补一段用量估算：每链每天第三方调用 ≈ (金库 + 当天动账 + 入过账数 / 7 + 从没入过账数 / 7) × 每地址请求数 × 3(定时轮 + T+1 + T+7),对照 Etherscan 免费档约 10 万次 / 天、TronScan 进程级 1.2 秒闸约 7.2 万次 / 天。

## 2. 范围 + 明确不做

### 做

1. 纯层：计划函数(例如 `evidenceScanPlan`,放 `chainEvidenceSpec.ts`)—— 输入：金库、当天动账、入过账池(带首次入账时间)、从没入过账池(带 derivationIndex)、天序号、容量;输出：计划集合、模式、各类计数、被截掉的数。单测覆盖两种模式、优先级截断、可复现(同输入同输出)、TRON 大小写不归一。
2. 取数：`chainEvidenceShared.ts` 加「当天动账地址」查询(充值 + 归集，带租户作用域);TRON / EVM 两处调用点换成计划函数。
3. 结论与文档：`ReconRun` 记模式与计划规模(用现有字段 / 快照，不改表);`docs/flows-recon.md` · `docs/integrations.md`(用量估算)· `docs/product-architecture.md`。
4. **新 E2E** `scripts/e2e-chain-evidence-scan-plan.ts`(betting_test、夹具租户、链上桩按真实入参返回):
   - ① **测量工具**:把容量压到 3(测试注入),造 金库 1 · 当天有充值 1 · 入过账但当天没动账 6(derivationIndex 0–5)· 从没入过账 2 → 计划 = 金库 + 当天那个 + 入过账里轮到今天那组;读桩收到的地址清单，与计划逐一相等;窗口「应扫」= 计划大小、覆盖 100% 时判取全;
   - ② 同样的数据、容量放大到装得下 → 计划 = 现在的全集(与改前逐字相同);
   - ③ 优先级截断：容量压到 1 → 只扫金库，其余计「应扫未扫」,覆盖率如实;
   - ④ 可复现：同一窗口跑定时轮后，窗口止之后再新增入过账地址 → T+1 复核计划不变;
   - ⑤ 当天归集源地址算动账;当天出款不额外加地址;
   - ⑥ TRON 大小写：base58 地址原样进计划、不被转小写;EVM 大小写混写归一后去重;
   - ⑦ 跨租户：租户 B 的充值 / 归集地址不进 A 的计划;
   - ⑧ 不动钱。

### 明确不做

- 不做「轮到那天回看 7 天」(待 PO 定)· 不改预算常量 · 不改回落逻辑与 `windowVerdict` · 不引用 `solvency` / `sweepByChain` · 不改 D01–D04 判定 · 本单不新增模型、不改表结构(`src/lib/reporting.ts` 不用动)· 不打真实主网 / 测试网。

## 3. 交付物与取证

- 一个提交，不 amend。`docs/campaigns/2026-09-02-对账优化/verify/t7c/`:原始日志 `.log`(gitignore,**绝不 `git add -f`**,每份末行 `EXIT=<n>`)· 入库 `证伪摘要.md`。

### 文档回写(对照 CLAUDE.md Doc Maintenance 表逐行)

| 表里那一行 | 本卡 | 说明 |
|---|---|---|
| `prisma/schema.prisma` | ❌ | 不改表 |
| 业务流程 → flows | ✅ | `docs/flows-recon.md`:两种模式、应扫口径、可复现规则、「只看当天」的盲区写明 |
| 新文件落点 → `modules.md` | ❌ / 视情况 | 只改现有文件则不动 |
| 功能状态 → `product-architecture.md` | ✅ | 加密对账取数条目补一句 |
| `docs/integrations.md` | ✅ | 第三方用量估算 |
| `change-map.md` | ❌ | |
| `src/lib/*` 资金 → flows + rules | ✅ | flows 同上;rules 不改 |
| `handover-deployment.md` | ❌ | 无新运维动作 |
| 后台页 → 实机 | ❌ | 不碰页面(理由：只改取数层选址) |
| 玩家可见口径 → 知识库 | ❌ | |
| CHANGELOG | ✅ 一条 | |

### 取证(master `8347b585`,只读探查)

```
src/lib/chainEvidence.ts:69 / :148 / :206-226 / :257 / :308 / :330-365     预算 · 选址 · 同源 / 第三方共用集合 · 回落
src/lib/chainEvidenceEvm.ts:46 / :53 / :201-218 / :262-307                  同上(EVM)
src/lib/chainEvidenceShared.ts:38-45                                        creditedDepositAddresses:历史全集、只增不减
src/lib/chainEvidenceSpec.ts:79 / :92-95 / :137-152                         windowVerdict · 覆盖率 · splitDailyAndRotation
src/lib/cryptoRecon.ts:403-406 / :628-631 / :758-762 / :771-773 / :985-987  整轮继承核不了 · D01 候选时间窗 · 复核重取
prisma/schema.prisma:1786 / :1839 · :2073-2112 / :2109                      DepositOrder · SweepRecord 与索引
test/reconExceptionImportGuard.test.ts:52 / :175                            取数层禁引 solvency / sweepByChain
scripts/e2e-chain-evidence-thirdparty.ts:332-381 · e2e-chain-evidence-tron.ts:334-356   ④a ④b · ⑫(装得下模式下不许变)
```

## 4. 完成判据

**档位 T3**。基线由指挥官在派单消息里给出;15 条 todo 照跑照报;数字差先比对用例名再解释，比对结果落日志。

### 先证明测量工具是对的

- E2E ①:桩收到的地址清单与计划逐一比对(读桩的真实入参，不许写死);**在改前代码上先跑一次 ①**,必须红(改前会扫全部 6 个入过账地址、且应扫 = 全集)—— 日志 `before-fix-e2e.log`。

### 行为

- 第 2 节 E2E ①–⑧ 全绿;`e2e-chain-evidence-tron.ts` · `e2e-chain-evidence-evm.ts` · `e2e-chain-evidence-thirdparty.ts` · `e2e-chain-evidence-thirdparty-evm.ts` · `e2e-crypto-recon-d01.ts` · `e2e-crypto-recon-d02-d03.ts` · `e2e-crypto-recon-recheck.ts` · `e2e-crypto-recon-t8e-fixes.ts` · `e2e-crypto-recon-d04.ts` 改前 / 改后各跑一次，全绿且断言数不变。

### 证伪(至少 4 份，末行 `EXIT=1`,恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`)

- 应扫数仍用全集 → ① 覆盖率那条红;
- 优先级截断顺序打乱(先截金库)→ ③ 红;
- 「入过账池」取此刻全集、不按首次入账时间截 → ④ 红;
- 当天动账查询去掉租户条件 → ⑦ 红(先查共享库，有别的租户数据就用一次性库 `betting_test_<n>` 并删库回查,L-189)。

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;不借用现成租户;夹具删净并回查为 0(回查落日志)。

## 5. 文件触碰面

**写**:`src/lib/chainEvidenceSpec.ts` · `src/lib/chainEvidenceShared.ts` · `src/lib/chainEvidence.ts` · `src/lib/chainEvidenceEvm.ts`(只改选址调用点与结论记录)· 新增 / 改动的 `test/*.test.ts` · `scripts/e2e-chain-evidence-scan-plan.ts`(新)· `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs` · `docs/flows-recon.md` · `docs/integrations.md` · `docs/product-architecture.md` · `docs/CHANGELOG.md` · `docs/changelog/` · `docs/campaigns/2026-09-02-对账优化/verify/t7c/`

**不碰**:`src/lib/cryptoRecon*.ts`(只读核对)· `src/lib/chainEvidenceTronscan*.ts` / `chainEvidenceEtherscan*.ts`(第三方请求层)· `src/lib/tronScanRate.ts` · `src/lib/solvency*.ts` / `sweepByChain*.ts` · `src/lib/cryptoBalanceScreen*.ts` · `src/lib/reconExceptions*.ts` · `src/lib/fiat*.ts` · `prisma/` · `src/app/` · `.claude/rules/` · `docs/prd/` · 本战役 `plan.md`

## 6. 规矩摘要

- **工作区由指挥官预建**(D-551):已在派单提交上，**不许切换 / 移动 / 重置任何分支**;第一步 `git merge-base --is-ancestor <派单提交> HEAD; echo EXIT=$?` 为 0 才开工，不为 0 停下报告。
- **只在自己的工作区目录内读写**;临时文件放派单消息指定的子目录。
- **取测试库地址 / 读 `.env` 一律用 `scripts/withTestEnv.mjs`,不许另写读 `.env` 的代码**(L-202);**被权限拦下即停手，在回报里写明被拦的命令与理由，不换写法再试**。
- **并行会话四条**:只 `git add` 自己动过的路径(禁 `-A` / `.`)· 不认识的路径不碰 · 验证与证伪在自己的工作区做 · 别人在途的文件一个都不许动(含 `git stash`)。
- `git commit` 前 `git diff --cached --stat`;不 amend;git 命令不接管道，看 `; echo EXIT=$?`(L-191)。
- **绝不跑 `prisma db push` · `prisma generate` · `npm run build`**(L-185);typecheck / 单测一律走 `npm run`(L-200)。
- **共享库**:调 sweep 必须传 `onlyTenantIds`(L-189);夹具只在自己的租户里;链上调用走桩;第三方 key 原文不许出现在任何输出里。
- 桩按真实入参返回，喂错承重入参必须查不到;判定结论读库。
- 动了共用函数 → 回报列出全部调用方与各自行为是否变化，行为变了的在回报第 ① 段点名。
- 卡上做法照字面做不通或照做等于没改 → 停下说明，或回报里写明「偏离卡第 X 条 + 理由」。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T3:合并树全量重跑 + E2E + 复证 1–2 份)+ 自查 v2 核验 4′;第一步先 `ls verify/t7c/`,没有原始日志直接退回(L-187)。

## 8. 交付前自查(试行 v2,D-534)

**写回报前先重读本节**:`sed -n '/^## 8\./,$p' <本卡路径>` —— 上下文压缩会把它冲掉，试行第一轮 5 张里 2 张因此答成了别的清单。
第 ② 段按 ①–⑦ 题号原样作答，每条三行:**跑了什么**(命令原文)· **输出**(原样贴，可截断，不许改写)· **结论**。
只有结论、没有命令和输出的一条按「没做」算;「不适用」要写理由。
**回报里任何一个数字(条数 / EXIT / 证伪红几条)后面括号写它来自哪份日志**;找不到文件的数字不许写。

① 并发与重试：把本单的并发 / 重试场景**连跑两遍**,贴两次末行;写出保证「只生效一次」的那一行代码(文件:行号)。
② 取数与轮转：贴 `git diff <派单提交>..HEAD -U0 -- src | grep -nE 'take:|limit|cursor|budget|orderBy'`,
   逐条写：没轮到的行下一轮从哪接上;有没有一条测试让预算不够、并断言下一轮取到了不同的行(贴测试名)。
③ 测试是不是真测：列出本单测试里的**每个桩**:它读哪几个入参 · 承重的是哪个 · 喂**错误的承重入参**必须查不到的那条断言(贴测试名)。
   测试有没有替被测代码做它该做的事(改库、撤销、手工重放步骤)—— 有就列出并给理由。
④ 谁看得到：未登录 / 无权限 / 别的租户三种请求各一条断言(贴测试名)。
   涉及密钥的单:key 原文不许出现在提交、日志、留档、回报，**以及你自己调试时打印出来的任何输出**;要标识只用哈希前 8 位。
⑤ 一份口径：同一个数 / 判定有没有两处各算一次;有，写哪一份是唯一来源(文件:行号)。
⑥ 调用方全过：贴 `git diff <派单提交>..HEAD -U0 -- src | grep -E '^[-+].*export'`;对每个被改的导出函数贴 `grep -rn "<函数名>(" src scripts`,
   填表：调用方 · **行为变没变**(变了一句话说怎么变)· 跑了哪个测试 / E2E · 日志文件名。**行为变了的调用方在回报第 ① 段点名。**
⑦ 物证齐、只有该入库的入库：原样贴三条命令的输出 ——
   ls -1 <verify 目录>
   for f in <verify 目录>/*.log; do echo "$(tail -1 "$f")  $f"; done
   git diff --name-only <派单提交>..HEAD | grep -cE '\.log$'
   第二条每行开头都得是 `EXIT=`;第三条必须是 `0`(日志不入库，不许 `git add -f`);回报里提到的每份日志都要在第一条里找得到。
