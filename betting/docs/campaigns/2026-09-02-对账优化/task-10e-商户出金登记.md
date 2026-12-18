# T10e · 商户出金登记 —— 运营登记一笔从通道商户余额提走的钱，第二个人批准后，余额粗核自动把它从差额里扣掉，不再开「余额少了」的单

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Opus 5.5(D-526)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md` 维度表第 195 行 D06「商户出金先登记」· T4;
> - 台账 D-518(当时改走差错台关单，偏离 PRD,已自曝)· D-556(PO 定 A:做出金登记)· **D-560**(只读探查结论)· **D-562**(PO 定登记金额口径;本卡)。
>
> 流程档 **C**(新增 schema 模型 + 资金对账判定 + 统一审批闸新动作)· 验证档 **T3**。**PO 已过目并批准派第①段**(D-563)。
>
> **本卡分两段，每段一个提交，段间停下回报指挥官**:
> - **第①段 · 表结构**:只加登记表，不写业务代码。**落库由指挥官做**(betting 与 betting_test 两库，D-457 授权),你不许跑 `db push` / `generate`。
> - **第②段 · 登记、审批、粗核扣除、页面**:其余全部。等指挥官回「继续」、先 `git merge master`(指挥官会给提交号)再做。
>
> 执行者在每段回报第一句声明档位，可推翻。

## 1. 背景与口径

**现状**:运营从 SGPay 商户账户提钱后，余额粗核(D06)看到「余额比我方应得少」→ 开 `balance_down` 严重差错单;差错台的关单原因「登记为商户出金」只落一段文字，没有金额 / 时间 / 出金单号,D06 读不回，于是每次提现都要人工关一张单(且一律复核)。

**口径**:

1. **登记金额 = 商户余额实际少掉的数**(PO D-562 原话:「SGPay 进商户余额就已经扣除通道手续费了，出金应该填余额实际少掉的数」)。入金进余额时已是净额(D06 我方应得 = Σ(实付 − 手续费)),出金同理只填一个数 —— 通道若另收出金手续费，也含在这个数里。**只有一个金额字段，不设手续费字段**。币种必须等于该通道余额快照的币种，不等 → 拒绝(400,写原因)。
2. **新表 `MerchantWithdrawalRegistration`**(名字执行者可按仓库惯例微调，第①段回报写明):
   - `id` · `tenantId`(裸列，照同族对账表，不接 `Tenant` 关系 —— D-505 先例)· `channel`(通道 code)· `amountMinor BigInt`(> 0)· `currency` · `withdrawnAt`(出金时刻，运营填)· `externalRef`(通道侧出金单号，必填)· `note?` · `registeredBy` / `registeredByLabel`(后台操作员)· `approvalRequestId?` · `status` · `confirmedAt?` · `createdAt`;
   - `status` 三值:`PENDING`(已提交、审批未通过)· `CONFIRMED`(审批通过，唯一写入口是审批 execute)· `VOID`(作废：审批被驳回 / 过期 / 撤回后，同单号重新登记时把旧行翻成这个);**「已驳回 / 已过期」不单独落状态**,页面从审批单状态推导显示;
   - **同单号防重**:照 `ApprovalRequest.activeDedupeKey` 的占位列做法 —— `activeExternalRef String?`,`PENDING` / `CONFIRMED` 时 = `externalRef`,`VOID` 时 = `null`;`@@unique([tenantId, channel, activeExternalRef])`。重新登记时，服务层在同一事务里：查到旧行 → 其审批单已是驳回 / 过期 / 撤回 / 执行失败 → 旧行翻 `VOID`、占位清空 → 插新行;旧行仍待批或已生效 → 409;
   - 索引 `@@index([tenantId, channel, status, withdrawnAt])`(D06 按窗口取数用);
   - 金额一律 BigInt 最小单位;**只追加 + 状态单向**(PENDING → CONFIRMED | VOID),不许改金额 / 时间 / 单号 —— 登记错了走「驳回后重登」。
3. **四眼**:统一审批闸新增动作 `recon.merchantWithdrawalRegister`,`alwaysOn`(不读租户审批总开关，下限 1,照 `recon.exceptionClose`),提交权限 `recon.manage`、批准权限 `approvals.review`,提交人不能批自己的(审批内核已有)。登记在 `approvalSpec.ts` APPROVAL_ACTIONS · `approvalLabels.ts` · `approvalActions.ts` REGISTRY 三处;提交走一个桥接文件(照 `reconCloseReview.ts`)。**execute 只做一件事**:行 `PENDING` → `CONFIRMED` + `confirmedAt`(CAS,只翻 `PENDING` 的;翻不到 → 抛业务错，审批单落 FAILED)。过期沿用审批内核现有时限(7 天)。
4. **D06 扣除**(纯层):`WindowOurs` 加一项「窗口内已生效出金合计」(字段名**不许带通道专有字样**,`test/fiatReconSpecChannelNeutral.test.ts` 在扫),`addOurs` 一并累加(边界合并重判自动带上),`judgeBalanceWindow` 的差额改为 `(我方净入 − 已生效出金) − 对方变化量`;`WindowFigures` 带出这一项(页面要显示)。**容差不因出金变化**(仍按入账笔数)。
   - **IO**:`fiatBalanceRecon.ts` 在取窗口我方数据处(`windowOurs`,第 126 / 195 行附近)按 (租户, 通道, `status = CONFIRMED`, `withdrawnAt ∈ (前快照.takenAt, 后快照.takenAt]`) 直接用 prisma 读登记表求和;**不许 import 审批内核**(`test/reconExceptionImportGuard.test.ts` 的闭包守卫);
   - 「已生效」以判定那一刻为准:判定时还没批的，不算。
5. **来得及 / 来不及**:窗口终局结论在后一张快照之后(约出金后第二个通道日切 + 30 分钟,见 D06 边界合并);在此之前**批准**的登记自动被扣掉、不建单。晚于建单的 → 见第 6 条。页面在登记表单旁写明这句时限。
6. **晚登记(建单之后才批准)** —— **PO 定 A**(D-563):
   - **A(PO 已选)**:`balance_down` 差错单用「登记为商户出金」关单时，若该窗口(单上的 `creditedFrom` / `creditedTo`)内已生效登记合计与单上差额之差 ≤ 该窗口容差 → **一人即可关**(`needsReview` 对这一情形返回 false,由调用方把「已核合计」作为入参传进纯函数，纯函数不碰库);否则照旧一律复核。关单备注自动附上命中的登记单号。**不回头重判已终局窗口**(D06 `balance_down` 不可自愈，保持)。
7. **页面**(第②段):法币渠道对账页「余额粗核」页签(T11b 已上线)——
   - 页签顶部「登记出金」按钮(`recon.manage` 可见)→ 弹窗：金额(展示单位输入，经 `money.ts` 转最小单位)· 出金时刻 · 出金单号 · 备注;提交后提示「已提交审批」;
   - 登记列表(本租户、本通道，按出金时刻倒序、分页):金额 · 出金时刻 · 单号 · 登记人 · 状态(待批 / 已生效 / 已驳回 / 已过期 / 已作废,状态词登记进 `STATUS_TAGS`)· 审批单链接;
   - 每个窗口行多一列「已登记出金」;T11b 顶部那句「商户出金请到差错台『登记为商户出金』关单」改为指向本页登记入口(A 选项下保留差错台关单作为晚登记的出路)。
   - 审批在现有审批中心里出现、可批 / 可驳回(不另做审批页)。

## 2. 范围 + 明确不做

### 第①段 · 做(只加表)

- `prisma/schema.prisma` 加第 1 节第 2 条的模型 + 状态枚举(两段都用到的注释写清占位列语义与「只追加、状态单向」)。
- `src/lib/reporting.ts` 表态(捕获 / 排除 + 理由,`test/capture.test.ts` 要求);清库面 / 租户作用域 / `scripts/dbScriptScopes.ts` 等按守卫要求登记(`npm test` 红在哪补在哪，回报列出);
- **顺手改一处过时注释**(台账遗留):`SweepRecord.tokenContract`「落库前转小写」对 TRON 已过时;
- `docs/data-model.md`:`npm run docs:sync` 重生成 AUTO 块 + 手写一段说明;`prisma/CLAUDE.md` 若有表清单一并补。

### 第①段 · 明确不做

- 不写业务代码;不跑 `prisma db push` / `prisma generate` / `npm run build`(L-185)。

### 第②段 · 做

1. 第 1 节 3–7。
2. 接口:`POST /api/admin/reconciliation/fiat/merchant-withdrawals`(提交登记，`adminScope('recon.manage', { tenantOnly: true })`,zod 校验)· `GET` 同路径(列表，分页，本租户);租户只信会话。
3. 单测：纯层扣除(有出金 → 一致;漏登 → `balance_down` 差额 = 出金额)· 边界合并带上出金 · 已生效才算 · 晚登记一人可关的判定(A 选项)· 字段名通道中立。
4. **E2E(HTTP)** `scripts/e2e-fiat-merchant-withdrawal.ts`(betting_test、夹具租户、SGPay 桩按商户号返回余额，起 dev 服务，`BASE_URL`):
   - ① **测量工具**:两张快照之间经真实入账路径造 2 笔入账 + 桩余额按「入账净额 − 出金 500.00」变化 → **不登记**跑 D06 → 恰好 1 张 `balance_down`、差额 = 500.00(先证明测量工具看得见出金);另一窗口同样造数 + 登记 500.00 + **另一个操作员**批准 → 跑 D06 → 一致、零建单，页面接口该窗口「已登记出金」= 500.00;
   - ② 只提交不批 / 被驳回 → 跑 D06 → 照样建 `balance_down`;
   - ③ 同单号：待批时再登 → 409;驳回后再登 → 成功，旧行 `VOID`;已生效后再登 → 409;
   - ④ 权限：未登录 401 · 无 `recon.manage` 提交 403 · 提交人批自己的 → 拒 · 租户 B 看不到、批不了 A 的登记 · 租户 B 的出金不影响 A 的 D06;
   - ⑤ 校验：金额 ≤ 0 / 币种与快照不一致 / 缺单号 → 400 且原因可读;
   - ⑥ 晚登记(PO 定 A):已有 `balance_down` 单 → 登记并批准 → 该单「登记为商户出金」一人关成功;合计不等时仍要复核;
   - ⑦ 不动钱：全程分录与余额前后不变(登记只影响对账判定)。
   - 并发：同一登记两个批准人同时批 → 只翻一次 `CONFIRMED`(断言行状态与审批单状态)。

### 第②段 · 明确不做

- 不做撤回登记、不做修改登记(错了走驳回重登)· 不回头重判已终局窗口 · 不改入账 / 冲正 / 金额不符 · 不接真实 SGPay 出金 API(登记是人工录入)· 不做日汇总(T11c)· 不做导出。

## 3. 交付物与取证

- 两段各一个提交，不 amend。`docs/campaigns/2026-09-02-对账优化/verify/t10e/`:原始日志 `.log`(gitignore,**绝不 `git add -f`**,每份末行 `EXIT=<n>`)· 入库 `证伪摘要.md`(第②段)· `live-verify.md`(第②段)。

### 文档回写(对照 CLAUDE.md Doc Maintenance 表逐行)

| 表里那一行 | 本卡 | 说明 |
|---|---|---|
| `prisma/schema.prisma` | ✅ ①段 | `data-model.md`(docs:sync + 手写)· `architecture.md` 若列表清单则补 · `prisma/CLAUDE.md` 必要时 |
| 业务流程 → flows | ✅ ②段 | `docs/flows-recon.md`:D06 扣除已生效出金 · 登记→审批→生效链路 · 来得及 / 来不及 · 晚登记出路 |
| 新文件落点 → `modules.md` | ✅ | `docs:sync` |
| 功能状态 → `product-architecture.md` | ✅ ②段 | 余额粗核支持商户出金登记 |
| `docs/integrations.md` | ❌ | 不接新外部接口 |
| `change-map.md` | ❌ | |
| `src/lib/*` 资金 → flows + rules | ✅ ②段 | flows 同上;`.claude/rules/` 不改(改规矩要 PO 过目)—— 如认为需要改，回报里提，不动手 |
| `handover-deployment.md` | ❌ | 无新运维动作、无新 env |
| 后台页 → 实机 | ✅ ②段 | 见第 4 节 |
| 玩家可见口径 → 知识库 | ❌ | |
| CHANGELOG | ✅ 每段一条 | 合入后指挥官跑切片 |

### 取证(本地 master,T10e 只读探查 D-560 + 指挥官核)

```
src/lib/fiatBalanceSpec.ts:108-119 / :136-142 / :168-178   WindowOurs · addOurs · judgeBalanceWindow(diff = 我方净入 − 对方变化)
src/lib/fiatBalanceRecon.ts:126 / :195 / :239               windowOurs 取数 · 按窗口取我方 · balance_down 提示语
src/lib/approvalSpec.ts:109-121                              recon.exceptionClose(alwaysOn 先例)
src/lib/approvalActions.ts:471-510                           reconExceptionClose 动作定义(execute 只调一个函数的先例)
src/lib/reconCloseReview.ts                                  提交审批的桥接文件先例
src/lib/reconExceptionSpec.ts:204 / :379-392                 REGISTERED_MERCHANT_WITHDRAWAL · needsReview 一律要
prisma/schema.prisma:4005-4050                               ApprovalRequest.activeDedupeKey 占位列先例
test/reconExceptionImportGuard.test.ts · test/fiatReconSpecChannelNeutral.test.ts   两条会拦你的守卫
```

## 4. 完成判据

**档位 T3**。基线由指挥官在派单消息里给出;15 条 todo 照跑照报;数字差先比对用例名再解释，比对结果落日志。

### 先证明测量工具是对的

- E2E ①:先「不登记」证明 D06 看得见这笔出金(建单、差额 = 出金额),再「登记 + 批准」证明被扣掉。入账走真实路径，快照走 D06 真实取数 + 桩余额，不许直接插 `ChannelBalanceSnapshot` / `ReconRun`。

### 行为

- 第 2 节 E2E ①–⑦ + 并发全绿;`e2e-fiat-recon-d06.ts` · `e2e-fiat-recon-tabs.ts` · `e2e-recon-exceptions-http.ts` · 审批相关现有 E2E(执行者找出并列名)改前 / 改后各跑一次，全绿。

### 证伪(第②段至少 5 份，末行 `EXIT=1`,恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`)

- 差额不扣出金 → ① 红;
- 取登记不看状态(待批也算)→ ② 红;
- 重登时不清旧行占位 → ③「驳回后再登」红;
- execute 不做 CAS(不看 PENDING 直接翻)→ 并发那条红;
- 登记查询去掉租户条件 → ④「B 的出金不影响 A」红(先查共享库，有别的租户数据就用一次性库 `betting_test_<n>` 并删库回查,L-189)。

### 实机(第②段，后台页)

- `PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p <端口>` 起服务(起前、关后都 `rm -rf .next`),夹具租户，两个操作员(提交 / 批准),访问域名用自己的 `*.localhost`;
- 1350 / 1440 / 1920 px:登记弹窗 · 提交后列表出现「待批」· 审批中心批准 → 列表「已生效」· 窗口行「已登记出金」列 · 零控制台报错;
- 表格：各列实测列宽 · `scroll.x` 与 `scrollWidth` / `clientWidth` · 行高(JS 量测，附数字);antd 表格要有列声明 `ellipsis` 才走固定布局(T11b 踩过);
- 写进 `live-verify.md`;夹具删净并回查为 0。

### 收尾

- 每段:`npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;不借用现成租户。

## 5. 文件触碰面

- **①**:`prisma/schema.prisma` · `src/lib/reporting.ts` · 守卫要求的登记处(`scripts/dbScriptScopes.ts` 等，回报列出)· `docs/data-model.md` · `prisma/CLAUDE.md`(必要时)· `docs/CHANGELOG.md` · `docs/changelog/`
- **②**:`src/lib/fiatBalanceSpec.ts` · `src/lib/fiatBalanceRecon.ts` · `src/lib/approvalSpec.ts` · `src/lib/approvalLabels.ts` · `src/lib/approvalActions.ts` · `src/lib/reconExceptionSpec.ts`(A 选项 `needsReview` 入参)· `src/lib/reconExceptions.ts`(A 选项调用方传入已核合计，只动这一处)· 新桥接 / 服务文件 · `src/app/api/admin/reconciliation/fiat/merchant-withdrawals/`(新)· `src/app/admin/reconciliation/fiat/BalanceCoarseTab.tsx` 及新组件 · `src/components/admin/index.tsx`(`STATUS_TAGS` 登记)· 新增单测 · `test/fiatReconSpecChannelNeutral.test.ts`(扫描面)· `scripts/e2e-fiat-merchant-withdrawal.ts`(新)· `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs` · `docs/flows-recon.md` · `docs/modules.md` · `docs/product-architecture.md` · `docs/CHANGELOG.md` · `docs/changelog/` · `docs/campaigns/2026-09-02-对账优化/verify/t10e/`

**不碰**:审批内核(`approvals.ts` 等，只登记动作、不改内核)· `src/lib/fiatRecon.ts` / `fiatMismatch.ts` / `deposits.ts` · `src/lib/fiatAdapters/`(只调用)· `src/lib/scheduler.ts` · `.claude/rules/` · `docs/prd/` · 本战役 `plan.md`

## 6. 规矩摘要

- **工作区由指挥官预建**(协议 §8.2):已在派单提交上，**不许切换 / 移动 / 重置任何分支**;第一步 `git merge-base --is-ancestor <派单提交> HEAD; echo EXIT=$?` 为 0 才开工，不为 0 停下报告。第②段开工前的 `git merge master` 由指挥官在「继续」消息里给出提交号，被拦即停手报告。
- **只在自己的工作区目录内读写**;临时文件放自己工作区里的 `.tmp-t10e/`(不 add、不入库)。
- **取测试库地址 / 读 `.env` 一律用 `scripts/withTestEnv.mjs`,不许另写读 `.env` 的代码**(L-202);**被权限拦下即停手，在回报里写明被拦的命令与理由，不换写法再试**。
- **并行会话四条**:只 `git add` 自己动过的路径(禁 `-A` / `.`)· 不认识的路径不碰 · 验证与证伪在自己的工作区做 · 别人在途的文件一个都不许动(含 `git stash`)。
- `git commit` 前 `git diff --cached --stat`;不 amend;git 命令不接管道，看 `; echo EXIT=$?`(L-191)。
- **绝不跑 `prisma db push` · `prisma generate` · `npm run build`**(L-185);typecheck / 单测一律走 `npm run`(L-200)。
- **共享库**:夹具只在自己的租户里;全局单例表(`SystemState` 等无 `tenantId` 的表)不许写;不调真实 SGPay;不打印任何密钥 / 会话 cookie。
- 桩按真实入参返回，喂错承重入参(商户号)必须查不到 —— **本卡要有一条直接断言**(T11b 自曝缺这一条)。
- 金额一律 BigInt 最小单位，展示走 `money.ts`;授权后查询一律带租户作用域，租户只信会话。
- 动了共用函数 → 回报列出全部调用方与各自行为是否变化，行为变了的在回报第 ① 段点名(`judgeBalanceWindow` / `needsReview` 必然在列)。
- 卡上做法照字面做不通或照做等于没改 → 停下说明，或回报里写明「偏离卡第 X 条 + 理由」。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T3:合并树全量重跑 + E2E + 复证 1–2 份)+ §8.3 第 4′ 条自查核验;第①段合入后由指挥官落库两库(`migrate diff` 挑本批语句，事务执行，回查零差异)。第一步先 `ls verify/t10e/`,没有原始日志直接退回(L-187)。

## 8. 交付前自查(按协议 §8.2)

**写回报前先重读本节**:`sed -n '/^## 8\./,$p' <本卡路径>`。
第 ② 段按 ①–⑦ 题号原样作答，每条三行:**跑了什么**(命令原文)· **输出**(原样贴，可截断，不许改写)· **结论**。
只有结论、没有命令和输出的一条按「没做」算;「不适用」要写理由(第①段只加表，①–③ 可写「不适用：本段无业务代码」)。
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
