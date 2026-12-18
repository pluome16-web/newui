# T4 · 差错台页面:对不上的那几笔,谁在管、管完没有,一页看清

> 战役「对账优化」一期。派单模式:自动(协议 §8)。执行模型 Sonnet 5(D-430)。
> 依据:PRD `docs/prd/2026-09-22-reconciliation-system.md` §5.1 T5 行(差错台)· §5.4(共用展示原语)· §4.2–§4.6;T3(`18d2395a`)与 T30(`b1055c62`)已合;D-444(全后台横滚守卫);D-448(不追回金额只取单上差额)。
> 流程档 **C**(接口 + 页面 + 菜单 + 服务读侧,跨 ≥3 层)· 验证档预判 **T3**(一批新接口读写租户数据 = 租户隔离面;审批驳回规则)。执行者在回报第一句声明,可推翻。

## 1. 背景

T3 建好了差错单,T30 装好了复核闸,但运营**没有任何页面**能看到、认领、关掉一张差错单(T30 只留了一个关单接口)。本单做出差错台:
- **视图**:我的 · 待认领 · 待复核 · 超期 · 不明来款 · 全部;
- **筛选**:维度 · 细类 · 严重度 · 状态 · 来源 · 账龄档 · 认领人;
- **批量**:认领 / 转派 / 关闭(限同维度同细类);
- **详情抽屉**:两边证据并排 · 差额 · 时间线 · 评论与附件 · 处置按钮;
- 租户菜单新开分组「对账」,放在「资金管理」之后。

现在还没有任何对账任务会建单(建单方从 T5 起陆续接入),**上线后页面是空的是正常的** —— 空态要说清这一点。

## 2. 范围 + 明确不做

### 做
1. **菜单**(`src/lib/permissions.ts` · `src/app/admin/AdminShell.tsx`):`MENU_GROUPS` 在 `txn`(资金管理)之后加 `{ key: 'recon', label: '对账' }`;把 `/admin/reconciliation`(对账管理)挪进这一组,新增 `/admin/reconciliation/exceptions`(差错台,`perm: 'recon.manage'`)。**只挪位,不加权限键**;`/admin/sweep`(资金归集)按 PRD §5.1 **原地不动**。分组图标在 `AdminShell.tsx:139` 那张表里补一个。
2. **读侧服务** `src/lib/reconExceptionList.ts`(新,文件名落在 T3 禁 import 守卫的 `reconException*` 范围内,**不许**引审批内核与执行层):列表(视图 × 筛选 × 分页,每条查询带 `tenantId`)· 详情(单 + 时间线 + 评论)· 各视图计数(页签角标)。账龄档与超期判定**只调** `reconExceptionSpec.ts` 里已有的函数,不另写。
3. **写侧补一个动作**:评论(`ReconExceptionNote`,`kind` 为评论,只追加;照 T3 同一套写法与审计同事务,审计动作名登记进 `auditActionLabels.ts`)。其余动作全部调已有函数:认领 / 放弃认领 / 转派 / 重开 → `reconExceptions.ts`;关单 → T30 的 `closeWithReview`(`src/lib/reconCloseReview.ts`);**不许**在接口或页面里另写一遍判定。
4. **接口**(`src/app/api/admin/reconciliation/exceptions/` 下;T30 已有 `[id]/close/route.ts`,沿用):列表 · 详情 · 认领 · 放弃认领(原因必填)· 转派 · 重开(原因必填)· 评论 · 附件上传 · 批量。全部 `adminScope('recon.manage', { tenantOnly: true })`,租户**只取会话**,不信传参。
   - **批量**:只许同维度同细类(不满足整批拒绝并说明);逐张调单张函数,**逐张返回结果**(成功 / 失败原因 / 进了待复核),部分成功要如实说出来,不许「全成功」或「全失败」一句带过。批量关单逐张走 `closeWithReview`,需要复核的逐张进待复核。
5. **附件**:只收截图类图片(png / jpg / webp),大小上限照既有图片上传先例;**复用**后台已有的图片存储(先例:`src/app/api/admin/tenant/logo/route.ts` · `src/app/api/admin/game-vendors/image/route.ts` · `src/app/api/admin/banners/route.ts`,你查它们共用的存储函数)。附件引用写进评论的 `attachments`。**若没有可复用的存储函数、要新表或改 schema 才能存 → 停下报告**,附件改为留位,不许自己加表。
6. **页面** `src/app/admin/reconciliation/exceptions/`:列表页标准形态(`.claude/rules/admin-design.md`);状态用 `StatusTag`(在 `src/components/admin/index.tsx` 登记差错单五态 + 「挂账」叠加标记 + 严重度两档,中文词照 PRD §5.4:待处理 / 处理中 / 待复核 / 已关闭 / 已自愈);金额走 `money.ts` 与 T17 的共用原语;账龄徽标四档、超期红。**每张新表按全后台横滚守卫写法**:每列写宽、`scroll={{ x: sumColumnWidths(columns) }}`(有复选框列时第二个参数加 `COL.select`),不许 `max-content`(`test/adminTableScrollX.test.ts` 会查)。
   - **详情抽屉**:两边证据(`oursSnapshot` / `theirsSnapshot`)并排、差额(带正负约定的说明:正 = 平台多出,负 = 平台损失)、关联对象(订单 / 提现 / 归集等,能跳就给链接)、时间线、评论与附件、处置按钮。
   - **处置按钮**只放本期真能用的:认领 / 放弃 / 转派 / 重开 / 关单(下拉只列该细类适用的关闭原因,原因表从 `reconExceptionSpec.ts` 读;证据型原因提示「系统会核实 X」;「确认不追回」显示「将按单上差额 X 记为不追回,不能改」)· 「去人工入账」「去冲正」给跳转链接。**人工配对(T5)、不明来款退回(T12)、登记内部划转等尚未实现的动作不放按钮**;若要占位,按 admin-design「点不动的按钮要说出为什么」写明原因。
   - **空态**:「还没有差错单 —— 对账任务接入后,对不上的每一笔会出现在这里」之类,不许空白。
7. **审批待办页:驳回「差错关单」必须写原因**(PRD §4.2「驳回,原因必填」;T30 留下的差距):`src/app/admin/approvals/ApprovalsClient.tsx` 对 `recon.exceptionClose` 这一类,驳回时弹出必填原因;审批接口(`src/app/api/admin/approvals/route.ts`)对这一动作缺原因返回 400 并说明。**只改这一类动作**,其他审批类型的驳回行为不变(要不要全局必填是另一件产品事,不在本单)。**不改审批内核 `src/lib/approvals.ts`**。

### 明确不做
- 对账总览(T1 页)、资金监控、渠道对账页、资金安全页 —— 各有自己的卡。
- 人工配对、不明来款四条出路、登记内部划转 / 商户出金的写入口(T5 / T12 / 以后)。
- 顶栏待办条加差错计数(B8 呈现批再定)。
- 平台侧差错台(T23 平台总览只读)。
- 本单不新增模型、不改 schema。

## 3. 交付物与取证

- `src/lib/permissions.ts` · `src/app/admin/AdminShell.tsx` · `src/lib/reconExceptionList.ts`(新)· `src/lib/reconExceptions.ts`(评论动作)· `src/lib/auditActionLabels.ts` · `src/components/admin/index.tsx`(状态登记)· `src/app/api/admin/reconciliation/exceptions/**` · `src/app/admin/reconciliation/exceptions/**` · `src/app/admin/approvals/ApprovalsClient.tsx` · `src/app/api/admin/approvals/route.ts` · `test/` · `scripts/`(E2E / 实机夹具,如需)· 留档 `verify/t4/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema → data-model | ❌ | 不改 schema |
| 流程 / 账本副作用 → flows | ✅(一句)| 「差错单生命周期」段补:运营在差错台操作、批量逐张执行、驳回原因必填;仍写明不写分录 |
| 新文件 → `docs/modules.md` | ✅ | `npm run docs:sync`(新路由与 lib 计数会变,以 `docs:check` 为准)|
| 功能状态 → `docs/product-architecture.md` | ✅ | 差错台页面已上;建单方未接入(T5 起)|
| 后台页面 → 实机 | ✅ | 见第 4 节 |
| 玩家可见 / knowledge-base | ❌ | 后台页面,玩家不可见 |
| handover-deployment | ❌ | 无运维动作 |
| `docs/CHANGELOG.md` | ✅ | 一条,跑 `node scripts/changelog-slice.mjs` |

**计数类共享文档预告(L-175)**:新增接口会让接口路由总数变化,`docFacts` 会要求改 `docs/inventory/overview-2026-09-10.html` 里的「限流 32/N」。**这份文件主树有他人在途改动**:你照改那一处数字即可(PO 已给指挥官常设授权处理合并,D-449),**只改那一处数字**,其他内容一字不动,回报里写明。别的计数文档若也要改,先停下报告。

### 取证(master `066955f8`,2026-09-24,指挥官核过)

```
$ grep -n "MENU_GROUPS = \[\|{ key: 'txn'" src/lib/permissions.ts        → 98 · 107(资金管理,key 仍是 txn)
$ grep -n "'/admin/reconciliation'\|'/admin/sweep'" src/lib/permissions.ts → 271 对账管理(txn)· 274 资金归集(txn)
$ sed -n 139p src/app/admin/AdminShell.tsx                                → 二级分组图标表(按 MENU_GROUPS 的 key)
$ ls src/app/api/admin/reconciliation/exceptions/\[id\]/close/route.ts    → T30 已有关单接口(closeWithReview)
$ grep -n "export async function" src/lib/reconExceptions.ts | head       → openOrRecur · claim · release · reassign · closeException · applyReviewedClose · autoClear · reopen …
$ grep -rln "formData()" src/app/api/admin                               → tenant/logo · game-vendors/image · banners(图片上传先例)
$ sed -n 317,321p src/app/admin/approvals/ApprovalsClient.tsx            → 驳回是 Popconfirm,没有原因输入
$ grep -n "reason" src/lib/approvals.ts | sed -n 1,3p                     → rejectRequest 的 reason 选填,缺省「审批被驳回」
$ ls test/adminTableScrollX.test.ts                                      → 全后台横滚守卫已在 master(050ef105)
```

## 4. 完成判据

**档位 T3**(新接口读写租户数据 + 审批驳回规则)。基线 `# tests` = **8369**(pass 8354 · **todo 15** · fail 0;T30 合并树指挥官全量结果);15 条 todo 是 PO 定「照跑照报、不判红」的远端遗留(ADR-54),**不许去改**。收尾写「基线 + 新增 = 终数」并解释差值。

### 先证明测量工具是对的
- 页面状态词:五态 + 挂账 + 严重度逐个断言走 `StatusTag` 注册表,中文与 PRD §5.4 **相等**。
- 读侧服务:视图 × 筛选用构造数据逐格断言(我的 / 待认领 / 待复核 / 超期 / 不明来款 / 全部各有命中与不命中),账龄档边界(1 天 / 3 天 / 7 天)各一格。
- **测试不许替被测代码执行它该做的动作**(L-178):批量、驳回、跨租户都调真入口。

### 行为
1. 租户 A 的操作员在列表 / 详情 / 任何动作接口里用租户 B 的单号 → 查无此单,B 的单不变;列表永远只出本租户。
2. 批量:同维度同细类 3 张中 1 张已被别人认领 → 结果逐张说明(2 成 1 败 + 原因);跨细类的批量整批拒绝。批量关单里需要复核的那几张进待复核,其余直接关。
3. 关单下拉只列该细类适用的原因;「确认不追回」显示的金额 = 单上差额,提交后写入的也是它。
4. 评论只追加;附件只收图片,超限 / 非图片被拒并说原因。
5. 审批待办页驳回「差错关单」不填原因 → 前端拦、接口 400;填了 → 单子在升级任务一轮后回「处理中」,时间线写的是这个原因。其他审批类型驳回照旧不要求原因。
6. 菜单:「对账」分组在「资金管理」之后,含「对账管理」「差错台」;「资金归集」仍在资金管理;没有 `recon.manage` 的操作员看不到这一组。

### 实机(后台页 · 自己的实例、`betting_test`、自己的夹具租户)
- 在自己的夹具租户里用 `openOrRecur` 造一批单(覆盖五态、严重 / 一般、挂账、超期、不同维度细类),看完删掉并回查为 0。**不许写任何无 `tenantId` 的全局单例表**(L-170)。
- 差错台列表:**1350 / 1440 / 1920 三档**各一份,给各列实测宽度、`scroll.x` 是否等于列宽之和、行高是否一致;详情抽屉 1440 一份;空态一份;菜单一份;审批待办页驳回弹窗一份。控制台零报错(`next dev`)。截图前等加载态结束(L-169)。
- 读者:租户运营(中心托管与自托管同一份页面,各写一句);审批人(审批待办页)。

### 证伪(4 份,末行 `EXIT=1`,报错点名被拆项)
- ① 列表读侧去掉 `tenantId` 条件 → 跨租户测试红;② 批量关单绕开 `closeWithReview` 直接关 → 「需要复核的进待复核」那条红;③ 审批接口对「差错关单」不查驳回原因 → 红;④ 新列表表格去掉一列的 `width` → `test/adminTableScrollX.test.ts` 红并点名这张表。
- 恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`。日志放你自己的 worktree `verify/t4/`。

### 收尾
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(在提交之后的 worktree 上跑);有 E2E 的单独跑一次(原始输出存 `.log`)。

## 5. 文件触碰面

- 写:`src/lib/permissions.ts`(菜单两行 + 分组一行)· `src/app/admin/AdminShell.tsx`(分组图标)· `src/lib/reconExceptionList.ts` · `src/lib/reconExceptions.ts`(评论)· `src/lib/auditActionLabels.ts` · `src/components/admin/index.tsx` · `src/app/api/admin/reconciliation/exceptions/` · `src/app/admin/reconciliation/exceptions/` · `src/app/admin/approvals/ApprovalsClient.tsx` · `src/app/api/admin/approvals/route.ts` · `src/lib/adminColumnWidths.ts`(如需新档)· `test/`(**被改源文件的配套既有测试只许加严或随改动同步,不许放宽**,L-172)· `scripts/`(E2E / 夹具)· `docs/flows.md`(一句)· `docs/product-architecture.md` · `docs/modules.md`(仅 `docs:sync`)· `docs/inventory/overview-2026-09-10.html`(**只改限流计数那一处数字**,见第 3 节)· `docs/CHANGELOG.md` · `docs/changelog/` · `docs/campaigns/2026-09-02-对账优化/verify/t4/`
- **不碰** `src/lib/approvals.ts`(审批内核)· `src/lib/approvalActions.ts` · `src/lib/reconCloseReview.ts`(只调用)· `src/lib/ledger.ts` · `src/lib/deposits.ts` · `src/lib/withdrawals.ts` · `src/lib/manualDeposit*.ts` · `src/lib/payout*.ts` · `src/app/admin/reconciliation/ReconciliationClient.tsx`(T11 / T18 的面)· `src/app/admin/sweep/` · `prisma/` · 本战役 `plan.md`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明(全景页是唯一例外,见第 3 节)。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;`git add` + 校验 + `git commit` 写在同一条命令里;**不 amend,补改追加新提交**;提交信息用单个 `-m`(L-176)。
- worktree 里绝不跑 `prisma db push` · `prisma generate` · `npm run build`。没有 `node_modules` 软链先补(L-163)。
- **C 档**:动手前 Read `.claude/rules/change-discipline.md`,回报里列「这次验证把什么维度恒定住了」逐条判定。后台页动手前读 `.claude/rules/admin-design.md`(列表页标准形态 · 每列写 width、`scroll.x` = 列宽之和 · 状态用 `StatusTag` · 快照读数用 `SnapshotAt`、三态用 `AuditTag` · 点不动的按钮要说出为什么)。动 `src/lib/` 前读 `src/lib/CLAUDE.md` 与 `.claude/rules/multi-tenant-isolation.md`。金额一律 `BigInt`;业务拒绝抛 `DomainError` 子类;提示文案不写 markdown。
- **测试不许替被测代码执行它该做的动作**;制造失败用既有注入开关(L-178)。
- **共享库**:只在自己的夹具租户里造数据,用完删掉并回查;**不许写任何无 `tenantId` 的全局单例表**(L-170)。实机起实例用自己的端口(不要 3000),先探端口;antd 下拉在内置浏览器点不动时用 JS 派发 `mousedown` 到 `.ant-select-selector`(L-171)。
- 原始日志一律存成 `.log`(已被忽略)。判绿只认 `; echo EXIT=$?`。本机 shell 是 zsh(变量含 `:` 修饰符时写 `${name}`)。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验(T3 档:全量重跑 + 复证 1–2 份;第 7 条实机证据,第 8 条逐条对本单第 4 节)。
- 这是运营第一次能看到差错台的一张:合并后 PO 收口走查带上(列表、详情、批量、驳回原因)。
