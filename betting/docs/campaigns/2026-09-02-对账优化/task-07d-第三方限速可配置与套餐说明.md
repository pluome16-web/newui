# T7d · 第三方请求间隔可配置 + 「升级套餐后改哪几个变量」说明 —— 升级 Etherscan / TronScan 付费档后，改环境变量就能让对账扫得更多、更快

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Opus 5.5(D-526)。
>
> 依据：台账 D-539 / D-555(覆盖方案 A 与选址)· **D-557**(PO 问「为什么限制 200 个，升级第三方的付费套餐可以提升额度」;本卡口径)。
>
> 前置:T7c 已合入。
>
> 流程档 **B**(取数层两个常量改为可配 + 文档;不碰资金判定)· 验证档 **T3**(新增 env 配置项、改默认值读取路径)。不改表结构，一段做完。执行者在回报第一句声明档位，可推翻。

## 1. 背景与口径

- 「每轮最多约 200 个地址」**不是第三方接口的上限**,是每轮请求预算 400(EVM 每地址收付各 1 次)换算出来的;预算**已经**能用环境变量改:`CHAIN_EVIDENCE_REQUEST_BUDGET` / `CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET`(TRON,`chainEvidence.ts:72 / :151`)· `EVM_CHAIN_EVIDENCE_REQUEST_BUDGET` / `EVM_CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET`(EVM,`chainEvidenceEvm.ts:46 / :53`);一轮容量取同源与第三方两份预算的较小者(`chainEvidence.ts:237`、`chainEvidenceEvm.ts:221`)。
- **写死的是请求间隔**,按免费档速度定:Etherscan 每个 key 400ms(`chainEvidenceEtherscanSpec.ts:34` `ETHERSCAN_MIN_GAP_MS`,注释「Free 档 3 次/秒」)· TronScan 全进程 1200ms(`tronScanRate.ts:14` `TRONSCAN_MIN_GAP_MS`)。只调大预算不调间隔 → 一轮跑很久(例:1 万个 EVM 地址 = 2 万次请求 × 0.4 秒 ≈ 2.2 小时)。
- 另两处现状:预算用 `Number(process.env.X || 400)` 读,**填错(非数字)会得到 NaN**,`budget.remaining <= 0` 对 NaN 恒为假 —— 行为不可预期;TRON 同源走 TronGrid,间隔 `TRON_MIN_GAP_MS`(`tronRate.ts`)与**充值扫链共用**,本卡不碰(见第 5 条)。

**D-557 口径(指挥官代定，PO 可推翻)**:

1. **两个间隔改成环境变量**:`ETHERSCAN_MIN_GAP_MS`(每个 key 的最小间隔)· `TRONSCAN_MIN_GAP_MS`(全进程最小间隔)。**不配 = 现在的值**(400 / 1200),行为逐字不变。
2. **四个预算 + 两个间隔统一校验**:读取集中到一处(一个小的配置读取函数，纯层可测);必须是正整数且在合理范围内(间隔下限 50ms、上限 60000ms;预算下限 1、上限 100000 —— 数值写在一处，执行者可按先例调整并写理由);**填错一律回落默认值，并发一条平台告警**(照仓库现有「配置无效」告警先例，执行者先 grep 再选),不许静默用 NaN。
3. **配置入口**:平台级环境变量(第三方套餐是平台买的，租户自己的 key 另说 —— 见第 4 条)。按仓库守卫把新变量登记进部署配置清单(源 `docs/deployment-config.gen.ts`,生成物 `docs/deployment-config.md`)。
4. **租户自带 key 不分档**:租户在资金托管页填了自己的 key 时，本卡**仍用同一组平台级预算与间隔**;按 key 分档另行评估，本卡不做,`docs/integrations.md` 写明。
5. **TronGrid 间隔不动**:它与充值入账扫链共用，改它会碰资金链路;`docs/integrations.md` 写明「TRON 同源容量受 TronGrid 节奏限制，要抬高需另行评估」。
6. **写一份套餐换算说明**(`docs/integrations.md` 链上独立取数一节 + `docs/handover-deployment.md` 运维动作):
   - 升级套餐后改哪几个变量、改成多少的算法:每轮预算 ≈ 套餐每小时可用次数(对账每小时一轮);间隔 ≈ 1000 ÷ 套餐每秒次数(留余量);
   - 每天大约要多少额度:全扫模式 ≈ 地址数 × 每地址请求数 × 3(定时轮 + T+1 + T+7 复核);选址模式按 T7c 的计划规模算;
   - 不写任何具体套餐的价格与额度数字(以服务商官网为准,**不许编造**)。

## 2. 范围 + 明确不做

### 做

1. 第 1 节 1–6。
2. 单测：配置读取函数 —— 不配取默认 · 合法值生效 · 非数字 / 0 / 负数 / 超上限回落默认并返回告警标记 · 上下限边界。
3. **E2E** `scripts/e2e-chain-evidence-rate-config.ts`(betting_test、夹具租户、链上桩):
   - ① **测量工具**:把 `ETHERSCAN_MIN_GAP_MS` 设为 50,桩记录每次请求的到达时间 → 相邻两次间隔 ≥ 50ms 且明显小于 400ms(断言中位数 < 300ms);不设时中位数 ≥ 400ms。TronScan 同理(设 100 vs 默认 1200,只跑少量请求控制时长);
   - ② 预算填 `abc` → 回落 400、告警恰好 1 条(读库或告警收集器);
   - ③ 预算调大到装得下 → T7c 的计划从「选址」变回「全扫」(证明容量确实跟着预算走);
   - ④ 不动钱、不建差错单。

### 明确不做

- 不改 TronGrid 间隔(`tronRate.ts`)· 不做按 key 分档 · 不改选址算法(T7c)· 不做「回看 7 天」(PO 选 A:先入路线图)· 不写任何套餐价格 / 额度数字 · 本单不新增模型、不改表结构(`src/lib/reporting.ts` 不用动)· 不打真实第三方。

## 3. 交付物与取证

- 一个提交，不 amend。`docs/campaigns/2026-09-02-对账优化/verify/t7d/`:原始日志 `.log`(gitignore,**绝不 `git add -f`**,每份末行 `EXIT=<n>`)· 入库 `证伪摘要.md`。

### 文档回写(对照 CLAUDE.md Doc Maintenance 表逐行)

| 表里那一行 | 本卡 | 说明 |
|---|---|---|
| `prisma/schema.prisma` | ❌ | 不改表 |
| 业务流程 → flows | ✅ | `docs/flows-recon.md`:预算与间隔的来源、填错回落 + 告警 |
| 新文件落点 → `modules.md` | ✅ / 视情况 | 新增 lib 文件则 `docs:sync` |
| 功能状态 → `product-architecture.md` | ❌ | 无新功能 |
| `docs/integrations.md` | ✅ | 套餐换算说明、TronGrid 与按 key 分档的限制 |
| `change-map.md` | ❌ | |
| `src/lib/*` 资金 → flows + rules | ❌ | 不碰资金逻辑 |
| **新 env 配置项** → `handover-deployment.md` | ✅ | 新增两个变量;「升级第三方套餐后要改的变量」写成运维动作 |
| 部署配置清单 | ✅ | `docs/deployment-config.gen.ts` 登记 + 重新生成 `docs/deployment-config.md` |
| 后台页 → 实机 | ❌ | 不碰页面(理由：只改取数层配置读取) |
| 玩家可见口径 → 知识库 | ❌ | |
| CHANGELOG | ✅ 一条 | |

### 取证(master `bbda6bd3`,指挥官核过)

```
src/lib/chainEvidence.ts:72 / :151 / :237 · src/lib/chainEvidenceEvm.ts:46 / :53 / :221   四个预算 env · 容量取两者较小
src/lib/chainEvidenceEtherscanSpec.ts:33-34 · src/lib/chainEvidenceEtherscan.ts:64          Etherscan 每 key 400ms(写死)
src/lib/tronScanRate.ts:14 / :18-20                                                          TronScan 全进程 1200ms(写死)
docs/integrations.md:47                                                                       现有「封顶 400」说明
```

## 4. 完成判据

**档位 T3**。基线由指挥官在派单消息里给出;15 条 todo 照跑照报;数字差先比对用例名再解释，比对结果落日志。

### 先证明测量工具是对的

- E2E ①:间隔由桩记录的**真实到达时间**算，不许读配置值自证;不设变量时必须量出 ≥ 400ms(证明量得出差别)。

### 行为

- 第 2 节单测与 E2E ①–④ 全绿;`e2e-chain-evidence-thirdparty.ts` · `e2e-chain-evidence-thirdparty-evm.ts` · `e2e-chain-evidence-tron.ts` · `e2e-chain-evidence-evm.ts` · `e2e-chain-evidence-scan-plan.ts` 改前 / 改后各跑一次，全绿且断言数不变。

### 证伪(至少 3 份，末行 `EXIT=1`,恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`)

- Etherscan 间隔仍写死 400 → ① 中位数那条红;
- 非法值不回落(直接 `Number(...)`)→ ② 红;
- 容量不跟预算走(写死 200)→ ③ 红。

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;不借用现成租户;夹具删净并回查为 0(回查落日志)。

## 5. 文件触碰面

**写**:`src/lib/chainEvidenceEtherscanSpec.ts` · `src/lib/chainEvidenceEtherscan.ts`(只改间隔来源)· `src/lib/tronScanRate.ts` · `src/lib/chainEvidence.ts` / `src/lib/chainEvidenceEvm.ts`(只改预算读取)· 新增一个配置读取文件(名字执行者定)· 新增 / 改动的 `test/*.test.ts` · `scripts/e2e-chain-evidence-rate-config.ts`(新)· `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs` · `docs/deployment-config.gen.ts` · `docs/deployment-config.md`(生成物)· `docs/flows-recon.md` · `docs/integrations.md` · `docs/handover-deployment.md` · `docs/modules.md` · `docs/CHANGELOG.md` · `docs/changelog/` · `docs/campaigns/2026-09-02-对账优化/verify/t7d/`

**不碰**:`src/lib/tronRate.ts`(充值扫链共用)· `src/lib/chainEvidenceSpec.ts` 的选址算法(只调用容量函数)· `src/lib/cryptoRecon*.ts` · `src/lib/fiat*.ts` · `src/app/`(法币页 T11b 在途)· `prisma/` · `.claude/rules/` · `docs/prd/` · 本战役 `plan.md`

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

- 指挥官按协议 §8.3 核验(T3:合并树全量重跑 + E2E + 复证 1–2 份)+ 自查 v2 核验 4′;第一步先 `ls verify/t7d/`,没有原始日志直接退回(L-187)。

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
