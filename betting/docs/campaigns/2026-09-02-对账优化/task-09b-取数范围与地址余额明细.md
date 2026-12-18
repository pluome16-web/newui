# T9b · 加密渠道对账页第二段 —— 每轮「扫了多少地址、截掉几个」落库并显示；地址余额页签能展开到「哪个地址哪个币」

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Opus 5.5(D-526)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md` §5.1 T3 页(第 774 行)· 取全了判据第 264 行 · 覆盖率第 297 行;
> - 台账 D-539 / D-555 / D-557(T7c 选址、T7d 限速;PO 问过「为什么只扫 200 个」)· D-569(T9 拆卡)· **D-570**(PO 定：选址 / 预算要显示，改表)· **D-572**(本卡)。
>
> 前置:**T9a 合入后派第②段**(本卡往 T9a 的页面与读接口上加东西)。
>
> 流程档 **C**(改表 + 服务 + 接口 + 页面)· 验证档 **T3**。**本卡由 PO 过目后才派**。
>
> **本卡分两段，每段一个提交，段间停下回报指挥官**:
> - **第①段 · 表结构**:`ReconRun` 加一个可空 JSON 列，不写业务代码。**落库由指挥官做**(两库,D-457 授权);`test/tenantPurgeScope.test.ts` ②③④ 在你工作区里如果因共享客户端与 schema 不一致而红，只许点名本段改动，由指挥官 generate 后在合并树复跑确认(L-203 / L-204)。
> - **第②段 · 写入、读取、页面**:等指挥官回「继续」并快进你的工作区后再做。

## 1. 背景与口径

T7c 起，链上第三方取数在地址多、本轮配额不够时按优先级选址(国库 > 当天有动账 > 入过账的轮转 > 没入过账的轮转),**但这份计划只在「核不了」时拼进原因后缀**(`chainEvidence.ts:200`,`chainEvidenceSpec.ts:295`);核得了的那一轮什么都不落，平台级的 `SystemState cron:chain-evidence-*` 又只留最后一轮、不分租户。运营和 PO 在页面上看不到「今天这条链扫了多少、漏了多少」。

地址余额(D04)那一侧：结论表只有四个数;「覆盖存疑」的地址 × 代币明细写在 `ReconObservation`(维度 `D04:<网络>`,`cryptoBalanceScreen.ts:433-440`),被冻结的是 `token_frozen` 差错单 —— 页面上没有入口看到是哪个地址哪个币。

**D-572 口径(指挥官代定，PO 可推翻)**:

1. **新列**:`ReconRun.scanPlan Json?`(名字执行者可按惯例微调)。**只在 `CHAIN:<网络>` 取数行上写**,D01–D04 行不写(它们的取数范围 = 同窗口同轮次那一行 `CHAIN` 的计划,读侧关联，不复制一份)。
2. **写什么**:本轮计划摘要 = 现有 `ChainEvidenceScanPlanSummary`(`chainEvidenceShared.ts:23-33`:模式 全扫 / 选址 · 计划数 · 全集数 · 截掉数 · 各档个数)**再加本轮容量**(`evidenceScanCapacity` 算出的数，以及它来自的请求预算与请求间隔 —— 只写数值，不写 key、不写 key 来源)。**全扫模式也写**(否则「没截断」和「没记录」分不清)。核不了原因后缀照旧保留(老读者不变)。
3. **存量**:旧行 `scanPlan` 为空 → 页面显示「未记录(本功能上线前的轮次)」,不许显示成 0 或「全扫」。
4. **读接口**:T9a 的 `GET /api/admin/reconciliation/crypto/runs` 每行多带「同 (网络, 窗口日, 轮次) 最新一行 `CHAIN` 的取数范围」;同时补一个地址明细接口(或同接口加参数，执行者定):`D04` 某 (网络, 窗口日) 的**覆盖存疑**地址 × 代币(读 `ReconObservation`)+ **被冻结**地址 × 代币(读本租户该链**未关闭**的 `token_frozen` 差错单),分页、不截断，租户只信会话。
5. **页面**(T9a 的四个页签):每行加一列「取数范围」:`全扫 120 个` / `选址 200 / 全集 1,340(截掉 1,140)`,悬停给各档个数与本轮容量;**截掉 > 0 的不许显示成绿色**(与「非一致不绿」同一精神)。「地址余额与冻结」页签的行可展开，列出覆盖存疑与被冻结的地址 × 代币(地址缩写 + 复制 · 代币 · 实读 / 应有 / 差额 或 冻结金额 · 冻结的给「去差错台」)。
6. **一份口径**:取数范围的文案与「截掉 > 0 不绿」的判定放在 T9a 抽出的通用读取纯层旁(或加密读取纯层),页面只调用。
7. **顺带修法币页一处显示缺陷**(T9a 执行者发现、指挥官核实,D-573):法币结论列经 `AuditTag`,`src/lib/auditTriStateSpec.ts:29` 在「应核 = 0」时**无条件**改写成灰色「无对象」,于是「应核 0 · 核不了 1」这类轮次把「核不了」藏掉了。改成与 T9a 加密页同一规则 ——**只有结论为「一致」时才改写为「无对象」**,其余照原状态显示;两页共用一份(放通用读取纯层或 `auditTriStateSpec`,执行者定,**别的页面调用 `AuditTag` 的行为是否变化要逐个列出**)。第②段做，补一条单测 + 一条证伪。

## 2. 范围 + 明确不做

### 第①段 · 做

- `prisma/schema.prisma`:`ReconRun` 加 `scanPlan Json?` + 注释(只写在 `CHAIN` 行、旧行为空的语义、不含 key)。
- `src/lib/reporting.ts`:`ReconRun` 已被捕获 —— 核对新列是否需要进剥除列表(不含敏感信息则不剥，写明理由);`docs/data-model.md`(`docs:sync` + 手写一句);CHANGELOG 一条。
- **不跑 `db push` / `generate` / `build`**。

### 第②段 · 做

1. 第 1 节 2–6。
2. 单测：计划摘要写入形状(全扫 / 选址各一)· 读侧关联取「同格最新 `CHAIN` 行」· 旧行为空 → 未记录 · 截掉 > 0 不绿 · 文案。
3. **E2E(HTTP)** 扩充 T9a 的 `scripts/e2e-crypto-recon-tabs.ts` 或另起 `scripts/e2e-crypto-recon-scanplan.ts`(betting_test、夹具租户，桩掉第三方与链上):
   - ① **测量工具**:夹具租户造 N 个入过账地址，把请求预算调到只够扫 K 个(K < N)→ 真实跑一轮取数 → `CHAIN` 行 `scanPlan` = 选址 · 计划 N' · 截掉 N'−K,与脚本自己按选址规则算出的数相等;接口该行「取数范围」同值;再把预算调够 → 全扫、截掉 0;
   - ② 旧行(`scanPlan` 为空)→ 接口返回「未记录」;
   - ③ D04 明细：一个覆盖存疑地址 + 一个冻结地址(未关 `token_frozen`)→ 明细接口两条都列出、字段与库一致;冻结单关掉后不再列;
   - ④ 权限：未登录 401 · 无 `recon.manage` 403 · 租户 B 读不到 A 的计划与明细;
   - ⑤ 不动钱：分录与余额前后不变。

### 明确不做

- 逐笔三方明细(PO D-570:一期不做)· 其他页面「无对象」口径的改动(第 1 节第 7 条之外)· key 来源(租户 / 平台)按轮落库 · 改选址算法或预算默认值 · 历史回补(T9c)· 差错台按链筛选 · 把计划复制到 D01–D04 行。

## 3. 交付物与取证

- 两段各一个提交，不 amend。`docs/campaigns/2026-09-02-对账优化/verify/t9b/`:原始日志 `.log`(gitignore,**绝不 `git add -f`**,每份末行 `EXIT=<n>`)· 入库 `证伪摘要.md`(第②段)· `live-verify.md`(第②段)。

### 文档回写(对照 CLAUDE.md Doc Maintenance 表逐行)

| 表里那一行 | 本卡 | 说明 |
|---|---|---|
| `prisma/schema.prisma` | ✅ ①段 | `data-model.md`(docs:sync + 手写)· `architecture.md` 若列字段则补 |
| 业务流程 → flows | ✅ ②段 | `docs/flows-recon.md`:取数计划落库口径(只写 CHAIN 行、全扫也写、旧行为空)· 页面「取数范围」· D04 明细来源 |
| 新文件落点 → `modules.md` | ✅ | `docs:sync` |
| 功能状态 → `product-architecture.md` | ✅ ②段 | 加密对账页显示取数范围与地址明细 |
| `docs/integrations.md` | ❌ | 不改第三方接入 |
| `change-map.md` | ❌ | |
| `src/lib/*` 资金 → flows + rules | ❌ | 只读 + 取数层多写一列 |
| `handover-deployment.md` | ❌ | 无新 env / 运维动作 |
| 后台页 → 实机 | ✅ ②段 | 见第 4 节 |
| 玩家可见口径 → 知识库 | ❌ | |
| CHANGELOG | ✅ 每段一条 | |

### 取证(本地 master,T9 只读探查 D-569 + 指挥官核)

```
prisma/schema.prisma:2551-2584                                  ReconRun 现有列
src/lib/chainEvidence.ts:190-215 / :241-248                     finish() 写 ReconRun · 计划只拼进原因后缀 · resolveEvidenceScanPlan
src/lib/chainEvidenceSpec.ts:285-297                            选址计划 · scanPlanReasonSuffix
src/lib/chainEvidenceShared.ts:23-33 / :129-131                 ChainEvidenceScanPlanSummary · scanPlanSummaryOf
src/lib/chainEvidenceRateConfig.ts                              请求预算 / 间隔(env,T7d)
src/lib/cryptoBalanceScreen.ts:272-280 / :425-440               token_frozen 单 · D04 覆盖存疑观测
```

## 4. 完成判据

**档位 T3**。基线由指挥官在派单 / 继续消息里给出;15 条 todo 照跑照报;数字差先比对用例名再解释。

### 先证明测量工具是对的

- E2E ①:期望的计划数 / 截掉数由脚本按选址规则自己算(不调被测函数);`CHAIN` 行由真实取数函数写出，不直接插。

### 行为

- 第 2 节 E2E ①–⑤ 全绿;`e2e-crypto-recon-tabs.ts`(T9a)· 现有链上取数 E2E(T7c / T7d 的，执行者列名)· `e2e-crypto-recon-*.ts` 改前 / 改后各跑一次，全绿。

### 证伪(第②段至少 4 份，末行 `EXIT=1`,恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`)

- 全扫模式不写 `scanPlan` → ①「预算够 → 全扫、截掉 0」红;
- 读侧取最早而不是最新的 `CHAIN` 行 → ① 或同格两轮的断言红;
- 旧行空值显示成 0 / 全扫 → ② 红;
- 明细接口去掉租户条件 → ④ 红(先查共享库，有别的租户数据就用一次性库 `betting_test_<n>` 并删库回查,L-189)。

### 实机(第②段，后台页)

- 1350 / 1440 / 1920 px:四页签「取数范围」列(全扫 / 选址 / 未记录三态)· 悬停明细 · 截掉 > 0 不绿 · D04 行展开明细 · 零控制台报错;列宽 / `scroll.x` / 行高 JS 量测;写进 `live-verify.md`;夹具删净并回查为 0。

### 收尾

- 每段:`npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(第①段 `tenantPurgeScope` 例外见段头)。

## 5. 文件触碰面

- **①**:`prisma/schema.prisma` · `src/lib/reporting.ts`(如需)· `docs/data-model.md` · `docs/architecture.md`(如需)· `docs/CHANGELOG.md`
- **②**:`src/lib/chainEvidence.ts`(**只在 `finish()` 写入处**多写一列)· `src/lib/chainEvidenceShared.ts`(摘要加容量)· T9a 的加密读取纯层 / IO / 路由 / 页面 · 新增明细接口 · 新增单测 · E2E · `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs` · `docs/flows-recon.md` · `docs/modules.md` · `docs/product-architecture.md` · `docs/inventory/overview-2026-09-10.html`(只改路由分母)· `docs/CHANGELOG.md` · `docs/campaigns/2026-09-02-对账优化/verify/t9b/`

**不碰**:选址算法(`chainEvidenceSpec.evidenceScanPlan`)与预算默认值 · `src/lib/cryptoRecon.ts` · `cryptoBalanceScreen*.ts`(只读)· 任何判定 / 入账 / 出款代码 · `src/lib/scheduler.ts` · `.claude/rules/` · `docs/prd/` · 本战役 `plan.md`

## 6. 规矩摘要

- **工作区由指挥官预建**(协议 §8.2):已在派单提交上，**不许切换 / 移动 / 重置任何分支**;第一步 `git merge-base --is-ancestor <派单提交> HEAD; echo EXIT=$?` 为 0 才开工，不为 0 停下报告。第②段开工前由指挥官快进你的工作区并给出新提交号，你不许自己 merge。
- **只在自己的工作区目录内读写**;临时文件放自己工作区里的 `.tmp-t9b/`(不 add、不入库)。
- **取测试库地址 / 读 `.env` 一律用 `scripts/withTestEnv.mjs`**(L-202);`prisma validate` / `format` 这类会自动加载 `.env` 的 CLI 也别用。**被权限拦下即停手，在回报里写明被拦的命令与理由，不换写法再试**。
- **单个测试文件也走本机重活闸**:`node scripts/heavy-gate.mjs 单测 -- npx tsx --test <文件>`(L-206)。
- **等进程结束不许用 `pgrep -f <自己命令行里也有的字样>`**(L-205);交付前确认自己起的后台进程全部已退出，回报里写一句。
- **并行会话四条**:只 `git add` 自己动过的路径(禁 `-A` / `.`)· 不认识的路径不碰 · 验证与证伪在自己的工作区做 · 别人在途的文件一个都不许动(含 `git stash`)。
- `git commit` 前 `git diff --cached --stat`;不 amend;git 命令不接管道，看 `; echo EXIT=$?`(L-191)。
- **绝不跑 `prisma db push` · `prisma generate` · `npm run build`**(L-185);typecheck / 单测一律走 `npm run`(L-200)。
- **共享库**:夹具只在自己的租户里;全局单例表不许写;不调真实第三方 / 链上接口;**`scanPlan` 与日志里不许出现任何 key**;不打印会话 cookie。
- 桩按真实入参返回，喂错承重入参(地址 / 合约)必须查不到 —— 要有一条直接断言。
- 动了共用函数 → 回报列出全部调用方与各自行为是否变化，行为变了的在回报第 ① 段点名(`chainEvidence` 的写入、T9a 读取层必然在列)。
- 卡上做法照字面做不通或照做等于没改 → 停下说明，或回报里写明「偏离卡第 X 条 + 理由」。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T3:合并树全量重跑 + E2E + 复证 1–2 份)+ §8.3 第 4′ 条自查核验 + 遗留后台进程检查(L-205);第①段合入后由指挥官两库落库并 generate。第一步先 `ls verify/t9b/`,没有原始日志直接退回(L-187)。

## 8. 交付前自查(按协议 §8.2)

**写回报前先重读本节**:`sed -n '/^## 8\./,$p' <本卡路径>`。
第 ② 段按 ①–⑦ 题号原样作答，每条三行:**跑了什么**(命令原文)· **输出**(原样贴，可截断，不许改写)· **结论**。
只有结论、没有命令和输出的一条按「没做」算;「不适用」要写理由(第①段只加列，①–③ 可写「不适用：本段无业务代码」)。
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
