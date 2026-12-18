# T15 · 准调节表 —— 每天按链 × 币 / 法币通道算一张「账上应有 vs 实际有」的调节表，差额逐项列明原因，调不平就建严重单

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Opus 5.5(D-526)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md` §4.8 调节表(约 689–703 行)· D22 / D23(约 211–212 行)· 截止时刻(约 162 / 701 行)· 在途 / 未达项(约 168 行)· `recon_unbalanced`(约 622 / 700 行)· 容差(约 430 行)· 频率(约 529 行)· 调节页 T10(约 784 行)· 验收(约 952 / 956 行)· 存量段(约 97 行:T21 期初分录用同一聚合)· 已知代价(约 747 / 1047 行);
> - 台账 D-503(`recon_unbalanced` 建单与自愈判据随本卡)· D-583 ⑨ / T12a(在途不明来款汇总)· **D-599**(摸底结论、代定七题)· **D-600**(PO 答期初口径 C、照准派单)。
>
> 前置:T8 / T10 / T12a / T13a 已合入。
>
> 流程档 **C**(新表 + 资金核对规则 + 定时任务 + 页面，跨 ≥3 层)· 验证档 **T3**。**本卡由 PO 过目后才派**(PO 2026-09-29「C A」照准,D-600)。**新增模型 `ReconBalanceSheet`**(第①段单独只建表，协议 §8.4)。**不写分录、不碰 `EXTERNAL`、不改偿付口径**。

## 1. 背景与口径

对账现在能逐笔说「这一笔对不对」,但回答不了「这条链上这个币，账上应该有多少、链上实际有多少、差的钱是哪几笔」。PRD 的调节表就是干这个的：我方余额 + 在途入 − 在途出 ± 已知未结差错 ± 已确认不追回累计 = 调节后我方余额，再和对方余额(链上实读 / 商户余额)比，调不平就建严重单。

「准」版的含义(PRD 702 行):我方余额由订单与归集记录推出(不是清算科目);正式版等 T21 通道清算科目上线后改读科目 —— **两版必须用同一个聚合函数算期初**(PRD 97 行)。

**口径(PO 定的标「PO 定」,其余指挥官代定(D-599)、PO 可推翻)**:

1. **期初口径**(PO 定 C,D-600):**起算日锚定** —— 某通道第一次出调节表那天(起算日),实读与应有之差记为常驻项「期初未解释差额(起算日 X)」(写入 `openingMinor`),之后每天按绝对口径核，该项固定不变、不天天报警;法币一律链式(期初 = 上一张快照,D06 本来就是链式)。
2. **粒度**:加密每租户 × 链 × 代币一张、法币每租户 × 通道一张;**每日一张**,由定时任务在当日各维度跑完之后算好落表(PRD 529 行);页面只读结果，不现算。
3. **截止时刻**:算到对方余额取数那一刻(链上读余额用的区块 / SGPay 快照时刻),表头写明;不按日界切(PRD 162 / 701 行)。
4. **我方应有余额(唯一来源)**:新抽 `channelExpectedBalance(tenant, 通道键, cutoff)` —— 加密 = Σ 入账(CREDITED + 低于最小额留痕，按网络 × 合约)− Σ 已上链出款净额(与 `cryptoRecon.ts` D02 同口径);归集是通道内部搬运，不计。留痕判定、MISMATCH 归集排除与 D04 **共用同一判据函数**。法币复用 D06 的 `windowOurs`。T21 将来调同一个函数。
5. **实际余额**:加密 = 国库地址全读(EVM 钉块;TRON 按 D04 做法缓冲 10 分钟)+ 充值地址段取 D04 的应有额，并在表上附当期 D04 覆盖率与覆盖存疑数(「准」版本义;全地址实读在 10 万日活下不可行);链上实读逐币落 `ChannelBalanceSnapshot`(复用，定通道命名，不改表)。法币 = `ChannelBalanceSnapshot` 当日快照。
6. **调节项(按细类登记方向表，唯一一份)**:在途入(已确认待入账 · 挂账中的不明来款 —— 读 T12a 汇总)· 在途出(已扣款未上链:QUEUED / SENT 未上链 / STALLED / DISPUTED)· 已知未结差错(按差错单逐项，方向按细类登记:不明来款 +、`token_frozen` 只作附注列不入式、D08 正数 = 平台亏 …)· 已确认不追回累计(新写累计函数，逐项可点开)· 法币待生效出金(T10e PENDING 登记)。**金额取不到的项(如 D01 `ours_missing` 只在快照里)按快照解析;仍取不到 → 该表判「核不了」,不当 0**。
7. **差错单归哪个通道**:纯层按细类解析 `dedupeKey` / 快照(D02 提现类联查 `Transaction`);解析不出计入「未知通道」一项并单列，不加列。
8. **判定与建单**:调节后与对方余额差为 0(原始单位)→ 平;不为 0 → 建严重 `recon_unbalanced`(每通道每日一张，去重键带通道与日期);含金额未知项 → 核不了、不建单，但出信号(进调度降级黄灯与数据源健康，**不许静默**)。`recon_unbalanced` 自愈判据：当日差错处置后重算平了即自愈(D-503)。
9. **规则登记**:`reconRuleRegistry.ts` 补 D22 / D23 两项。
10. **页面**:新开 `/admin/reconciliation/close`(菜单「余额调节」,「对账」组,`recon.manage`),T22 以后往里加日终确认。按日期 × 通道列出调节表：表头(截止时刻 · 块号 · 我方 · 对方 · 结论)+ 调节项逐项(细类 · 方向 · 金额 · 张数 · 链接)。链接目标：差错台(补 `?id=` 直达单张)· 提现页 `?id=` · 资金追踪页 `?type=&q=`(T19a 已加)· 法币出金登记页签。

## 2. 范围 + 明确不做

**分段**(三段;②③ 同次推远端):
- **第①段 · 只建表**(协议 §8.4 新表卡独占):`prisma/schema.prisma` 新增模型 `ReconBalanceSheet`(只追加，照 `ReconRun`):`id · tenantId · channelKey`(如 `crypto:TRON:<合约>` / `fiat:sgpay`)`· windowDate · cutoffAt · blockNumber? · unit · decimals? · oursMinor? · theirsMinor? · openingMinor?`(期初口径选 C 时用)`· itemsJson`(每项：细类 · 方向 · 金额 · 张数 · 引用 · 金额未知数)`· outcome`(balanced / unbalanced / unresolvable)`· unresolvedReason? · coverageJson? · createdAt`;索引 `(tenantId, channelKey, windowDate, createdAt)`。`src/lib/reporting.ts` 登记新表归属(照 `ReconRun` / `ReconBackfillJob` 同段理由)· `docs/data-model.md` · `docs/architecture.md`(若列表)· 租户清理登记(按守卫红补)。落库由指挥官做(两个库)。
- **第②段 · 算与判**:`channelExpectedBalance` 唯一来源 · 国库实读与落快照 · 调节项汇总与方向表 · 已确认不追回累计函数 · 通道归属解析 · 判定与 `recon_unbalanced` 建单 / 自愈 · D22 / D23 规则登记 · 每日定时任务(登记调度 + 降级黄灯 + handover)。
- **第③段 · 调节页**:`/admin/reconciliation/close` 页面与接口 · 差错台 `?id=` 深链 · 菜单 · 实机。

### 明确不做

- 清算科目 · 分录 · `EXTERNAL` 改读(T21)· 日终确认 / 冻结 / 结转 / 跨期调整 / 月结(T22)· 资金安全页与偿付口径(T13 / T28)· 旧 `/admin/reconciliation`(T18)· 导出(B13)· 改 D04 预算与偿付全量读法 · 补写各细类建单时的金额(快照解析顶上，另开卡)· 在 `ReconException` 加通道列。

## 3. 交付物与取证

### 文档回写(对照 CLAUDE.md Doc Maintenance 表逐行)

| 表里那一行 | 本卡 | 说明 |
|---|---|---|
| `prisma/schema.prisma` | ✅ | 第①段新表;`data-model.md` / `architecture.md` 同步 |
| 业务流程 → flows | ✅ | `docs/flows-recon.md`「余额调节表」节:公式 · 唯一来源 · 调节项方向表 · 核不了 · 建单与自愈 |
| 新文件落点 → `modules.md` | ✅ | `docs:sync` |
| 功能状态 → `product-architecture.md` | ✅ | 准调节表上线 |
| `docs/integrations.md` | ❌ | |
| `change-map.md` | ❌ | |
| `src/lib/*` 资金 → flows + rules | ✅ | flows 同上;`.claude/rules/money-and-ledger.md`「对账体系不写分录」段若需补一句调节表只读，按规矩文本改动呈 PO 过目 |
| `handover-deployment.md` | ✅ | 新常驻定时任务 |
| 后台页 → 实机 | ✅ | 调节页 |
| 玩家可见口径 → 知识库 | ❌ | 玩家看不到 |
| CHANGELOG | ✅ 每段一条 | |

### 取证

- 执行者在 `docs/campaigns/2026-09-02-对账优化/verify/t15/` 留原始日志(末行 `EXIT=<n>`,不入库)与 `证伪摘要.md` / `live-verify.md`(入库)。
- E2E 新写 `scripts/e2e-recon-balance-sheet.ts`(链上与通道全用桩):
  - ① 平：造入账 + 出款 + 归集 → 应有 = 国库实读(桩)+ 充值地址段应有 → 判平，不建单。
  - ② 在途入调平：造一笔已确认待入账 → 实读多、应有少 → 在途入一项抵平(PRD 验收 956 行)。
  - ③ 不平：造一笔无主差额 → 判不平、建严重 `recon_unbalanced`,再跑一轮不重复建;处置后重算平 → 自愈。
  - ④ 金额未知：造一张只在快照里有金额的差错单能解析;再造一张解析不出的 → 判核不了、不建单、出降级信号。
  - ⑤ 方向:不明来款(+)、D08 挂账、`token_frozen`(只附注)各一项，调节式方向正确。
  - ⑥ 同一天同一通道:D22 应有余额 = 调节表我方余额(PRD 验收 952 行,直接断言同一函数同一值)。
  - ⑦ 法币链式：两天快照 + 出金登记 → 调平;缺快照 → 核不了。
  - ⑧ 期初口径(C):起算日差额成常驻项「期初未解释差额」、次日不再重复建单 / 报警;起算日之后新出现的差额照常判不平。
  - ⑨ 隔离与权限：别的租户的表读不到;无 `recon.manage` 403;未登录 401;调节全程不写分录、不动余额(直接断言分录与余额前后不变)。

## 4. 完成判据

### 先证明测量工具是对的

- E2E 一律读库核对(调节表行、差错单、快照),不信函数返回值;桩按真实入参(地址 · 合约 · 块号)返回，喂错地址必须查不到。

### 行为

- 第 3 节 E2E ①–⑨ 全绿;现有 D04 / D06 / 偿付 / 差错台相关 E2E(执行者列名)改前 / 改后各跑一次(用 `scripts/e2eRun.mjs`),全绿 —— 抽共用判据后 D04 行为不变要有断言。

### 证伪(每段至少 3 份，全卡至少 7 份，末行 `EXIT=1`,用 `scripts/falsify.mjs`)

- 应有余额把归集算进去 → ① 红;在途入不计 → ② 红;不平不建单 → ③ 红;金额未知当 0 → ④ 红;不明来款方向取反 → ⑤ 红;D22 与调节表各算一份(改其中一处)→ ⑥ 红;读层去掉租户条件 → ⑨ 红(需要一次性库按 L-189)。

### 实机(后台页)

- `PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p <端口>` 起服务(起前、关后都 `rm -rf .next`);调节页按日期 × 通道看表：平 / 不平 / 核不了各一张、调节项逐项链接可点(差错台单张直达 · 提现 · 资金追踪 · 出金登记);1350 / 1440 / 1920 px 下调节表与调节项表的列宽 · 横滚(`scroll.x`)· 行高 JS 量测;零控制台报错;写进 `live-verify.md`;夹具删净并回查为 0。

### 收尾

- 每段:`npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(全量只在收尾跑一次,D-591);不借用现成租户。

## 5. 文件触碰面

**写**:`prisma/schema.prisma`(第①段新表)· `src/lib/reporting.ts`(新表归属登记)· 新增调节纯层 / 执行层文件 · `src/lib/cryptoBalanceScreenSpec.ts`(只把留痕与 MISMATCH 归集判据抽成共用导出，行为不变)· `src/lib/fiatBalanceRecon.ts` / `fiatBalanceSpec.ts`(只复用 `windowOurs`)· `src/lib/reconRuleRegistry.ts`(补 D22 / D23)· `src/lib/reconExceptionSelfHealSpec.ts`(`recon_unbalanced` 自愈判据)· `src/lib/scheduler.ts` 与 `src/lib/cronDegraded.ts`(只加本卡定时任务一项)· `src/app/api/admin/reconciliation/close/` · `src/app/admin/reconciliation/close/` · 差错台 `?id=` 深链 · `src/lib/permissions.ts`(菜单)· 单测与守卫登记(按红补)· E2E · `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs` · `docs/flows-recon.md` · `docs/modules.md` · `docs/data-model.md` · `docs/architecture.md` · `docs/product-architecture.md` · `docs/handover-deployment.md` · `docs/CHANGELOG.md` · `docs/campaigns/2026-09-02-对账优化/verify/t15/`

**不碰**:账本 / 分录 / `EXTERNAL` · 偿付(`solvency*`)口径 · D04 读预算 · 各细类建单代码 · 旧 `/admin/reconciliation` · `docs/prd/` · 本战役 `plan.md`

## 6. 规矩摘要

- **工作区由指挥官预建**(协议 §8.2):已在派单提交上，**不许切换 / 移动 / 重置任何分支**;第一步 `git merge-base --is-ancestor <派单提交> HEAD; echo EXIT=$?` 为 0 才开工，不为 0 停下报告。
- **只在自己的工作区目录内读写**;临时文件放自己工作区里的 `.tmp-t15/`(不 add、不入库)。
- **取测试库地址 / 读 `.env` 一律用 `scripts/withTestEnv.mjs`**(L-202);`prisma validate` / `format` 也别用。**被权限拦下即停手，在回报里写明被拦的命令与理由，不换写法再试**。
- **单个测试文件也走本机重活闸**(L-206);开发中与证伪只跑受影响的单测文件或单条 E2E,全量只在收尾跑一次(D-591);证伪用 `scripts/falsify.mjs`、E2E 改前改后用 `scripts/e2eRun.mjs`(D-593)。
- **等进程结束 / 数进程不许用 `pgrep -f <自己命令行里也有的字样>`**(L-205);交付前确认自己起的后台进程全部已退出。
- **并行会话四条**:只 `git add` 自己动过的路径(禁 `-A` / `.`)· 不认识的路径不碰 · 验证与证伪在自己的工作区做 · 别人在途的文件一个都不许动(含 `git stash`)。
- `git commit` 前 `git diff --cached --stat`;不 amend;git 命令不接管道，看 `; echo EXIT=$?`(L-191)。
- **绝不跑 `prisma db push` · `prisma generate` · `npm run build`**(L-185);新表落库与 generate 由指挥官在第①段合入后做，第②段起基线已含新表。
- **共享库**:夹具只在自己的租户里;定时任务 / sweep 一律带 `onlyTenantIds`;不调真实链上 / 通道接口;实机 / E2E 进程里**先 import 再删平台第三方 key,并装非本地请求拦截、断言非本地请求 0 次**(L-209);不打印任何密钥 / 会话 cookie / 会话 token(L-208)。
- **金额一律 BigInt 最小单位**;对账体系不写分录;授权后查询一律带租户作用域;动资金前读 `src/lib/CLAUDE.md` 与 `.claude/rules/money-and-ledger.md`。
- 桩按真实入参返回，喂错承重入参必须查不到 —— 要有一条直接断言。
- 动了共用函数 → 回报列出全部调用方与各自行为是否变化(D04 判据若抽出必然在列),行为变了的在回报第 ① 段点名。
- 卡上做法照字面做不通或照做等于没改 → 停下说明，或回报里写明「偏离卡第 X 条 + 理由」。

## 7. 验收方式

- 每段由指挥官按协议 §8.3 核验(T3:合并树全量重跑 + E2E + 复证 1–2 份)+ §8.3 第 4′ 条自查核验 + 遗留后台进程检查(L-205);第①段合入后指挥官两库落表;第一步先 `ls verify/t15/`,没有原始日志直接退回(L-187)。
- 资金核对规则合入后，按 `docs/review-protocol.md` 是否触发关卡验收由 PO 定。

## 8. 交付前自查(按协议 §8.2)

**写回报前先重读本节**:`sed -n '/^## 8\./,$p' <本卡路径>`。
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
