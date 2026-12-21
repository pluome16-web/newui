# 流程分册 · 对账体系(差错单生命周期 · 存量自动补建 · 账本自洽核对 · 流水文件核对 · 数据接入层 · 链上独立取数 · 充值勾对与批量熔断 · 不明来款处置 · 加密复核与重组 · 历史回补 · 地址余额筛查与冻结检查 · 法币逐笔复核 · 法币余额粗核 · 法币费率核对 · 法币渠道对账页三个只读页签 · 法币日汇总页签 · 加密渠道对账页四个页签 · 自托管中心对账 · 卡单计时锚 · 资金监控页 · 偿付新口径 · 资金安全页 · 对账总览)

> 本文是 `docs/flows.md` 的分册,原在其中「差错单生命周期」一节起至文末共 8 节(战役「对账优化」T3/T4/T5/T6ab/T7a/T14/T16/T27/T30/T34/T36 等,2026-09-24 至 2026-09-27),2026-09-27 因文档体积守卫(`test/docsEvidenceSize.test.ts`,单文件不超过 300 KiB)拆出。以下自第一个二级标题起是那 8 节的原文,逐字搬出、内容未改;唯「对账页「卡单」三线计时口径」一节按 D-496 之前的完整版本恢复了此前(第②段收尾时)为躲避体积上限而压缩掉的细节,并补了 D-496 之后的准确描述,见该节文末说明。

## 差错单生命周期(2026-09-24,战役「对账优化」T3 + T4 + T30 + T34,PRD `docs/prd/2026-09-22-reconciliation-system.md` §4.1–§4.4 · §4.6 · §4.7)

对账发现的每一处「对不上」,统一落成一张 `ReconException`(差错单)——同一件事只开一张(按 `dedupeKey` 去重),有状态、有处理时限、超时自动升级提醒,关单要有凭据。**运营入口是「差错台」页面**(`/admin/reconciliation/exceptions`,T4,2026-09-24 上线):读侧服务 `reconExceptionList.ts`(6 个视图 × 筛选 × 分页,与本文件同一套查询/状态口径,不另算)、列表/详情/批量操作/评论,写侧仍全部调用本节下方的既有单张函数(批量只是逐张循环调用,不重新实现判定);「差错关单」审批驳回改为必填原因(`src/app/api/admin/approvals/route.ts`,只影响这一类动作)。**转派(`reassignException`)校验目标**(D-453,2026-09-25 T4 返修):必须是本租户、在职、持有「对账管理」权限的操作员,判据复用 `permissionHolders.listPermissionHolders`(与「转派」下拉候选人名单同源),单张 `[id]/reassign` 与批量 `bulk` 的 reassign 动作走同一函数,不另判一遍。**评论附件(T33,战役「对账优化」,2026-09-25 上线,PRD `docs/prd/2026-09-25-recon-private-attachments.md`)**:早先的留位(复用不鉴权、不分租户、公共长期缓存的 `GameImage`)已撤,改成独立私有表 `ReconAttachment`(挂在评论 `ReconExceptionNote` 上,真外键 `onDelete: Restrict`)。上传与评论**同一请求、同一事务**:`[id]/note` 收 multipart(正文 + 最多 5 个 `file`,不带文件时行为与之前一致),校验在开事务前跑完(`reconExceptionAttachments.ts` 纯函数:按文件头判真实类型只认 PNG/JPEG/WebP/PDF、与声报类型比对、单个 ≤5MB、每条评论 ≤5 个、文件名清洗),任一文件不过整条评论都不写;事务内写完笔记 + 附件行,再写一条 `recon.attachment.uploaded` 审计(同事务,失败即回滚)。读取走新接口 `GET [id]/attachments/[attId]`(`recon.manage`,租户 + 单号 + 附件号三者都要对上,任一不符统一 404「附件不存在」),响应头 `Cache-Control: private, no-store` / `X-Content-Type-Options: nosniff` / 严格 CSP / 图片 `inline`·PDF `attachment`,成功读取尽力而为写 `recon.attachment.viewed` 审计。与 `GameImage` 刻意不共用存储或读口。

**⚠️ 对账体系任何时候都不写分录、不改账户余额**(PO 2026-09-22 定,§4.7)。差额只记在单子的 `diffMinor` / `diffUsdCents` 上,`postJournal` 一次都不调 —— 已经装了机器判据:`src/lib/reconException*.ts` 与它在 `src/lib/` 内的传递 import(哪怕经一层中间文件),不许到达 `ledger.ts` / `deposits.ts` / `manualDeposit.ts` / `manualDepositRun.ts` / `withdrawals.ts` / `payout*.ts`(`test/reconExceptionImportGuard.test.ts`)。凭据核对(如「订单已入账」「提现已存疑」)一律直接读 `prisma`(经事务 `tx`),不借那几个文件的函数。

1. **建单 / 复现**(`src/lib/reconExceptions.ts#openOrRecur`):按 `dedupeKey` 查是否已有单——没有就新建(严重度由细类 × 差额现算,`unidentified_inflow` 按金额与「人工入账单笔上限」比较升严重);有就只按「差额三字段 + 调用方可选传入的 `evidenceKey`」判「证据变了没有」(**不拿整份快照比较**,快照里有时间戳会让单子永远在重开)——没变只加 `seenCount`;变了就更新差额、时间线记一条「差额 X → Y」、按新差额重新定级;**已关闭 / 已自愈的单如果证据又变了,自动重开**(状态回 `OPEN`,写 `recon.exception.reopened` 审计)。
2. **认领 · 放弃认领(原因必填)· 转派**:`claimException` / `releaseException` / `reassignException`,状态机见下。
3. **关闭**(`closeException`):
   - **证据型原因**(已补入账 / 已冲正 / 已转存疑出款处理 / 已人工配对)→ 关闭那一刻当场核凭据,过了才关(核订单是不是 `CREDITED` / `REVERSED`、提现是不是 `DISPUTED`/已结单、`ReconMatch` 两边金额是不是相等);**其余证据型原因(已原路退回 / 登记为内部划转 / 已向通道反查一致)本单暂时没有凭据来源,一律拒绝关闭并说明原因**。
   - **判断型原因**(确认不追回 / 确认无需处理 / 登记为商户出金 / 已转技术处理)→ 按 `reconExceptionSpec.needsReview`(T30,D-447)判要不要第二个人批:**不需要**(下面「差错复核门槛」)→ 一人即可,走与证据型同一段「校验 + 写差额 + 关单」内部机制;**需要** → `closeException` 抛 `ReconExceptionReviewRequiredError`,**本文件到此为止,不提交审批**(它不许 import `approvals.ts`,见文件头铁律)——调用方改走 `reconCloseReview.closeWithReview`。
4. **复核(T30)**:`needsReview` 为是的判断型关闭,由 `reconCloseReview.closeWithReview`(不属于差错体系自身、专门桥接审批内核的编排文件)接手 —— 提交审批动作 `recon.exceptionClose`(`alwaysOn: true`,不读租户审批总开关:**登记为商户出金 / 不明来款退回一律要复核,不能因租户没开总开关就一个人关掉**)→ 成功后 `markPendingReview` 把单子迁进「待复核」并记下这张审批单的 id;**若 `markPendingReview` 失败(被别人抢先改了状态/版本)→ 立刻撤销刚提交的审批单,不留孤儿**。另一人经审批待办页批准 → 执行器 `recon.exceptionClose.execute` 只调 `applyReviewedClose` 真正关闭(带差额 / 时间线 / 审计);**复核期间差额变了** → 审批内核在执行前比对差额指纹(`reconExceptionDiffFingerprint`,提交时存一份、批准时现算一份),不等就直接把审批判 `FAILED`、单子留在「待复核」不关。**驳回**(2026-09-30 T41 起)→ **驳回当场**退回「处理中」:审批内核 `approvals.rejectRequest` 落库后调该动作的 `onRejected` 回调(动作注册表 `approvalActions.ts` 的可选字段,今天只有 `recon.exceptionClose` 挂了),回调调单张同步 `reconExceptions.syncReviewOutcome(tenantId, exceptionId)` → `returnFromReview` 退回「处理中」、时间线记「复核未通过,退回处理中:<驳回原因>」、站内信通知提交人;回调失败只记日志、不向驳回人报错(驳回本身已生效),由升级任务兜底。**撤销 / 过期 / 执行失败**(与驳回统称「终态但未通过」)仍只靠升级任务(见下一条)每轮顺带扫「待复核」的单、调**同一个** `syncReviewOutcome` 退回,最长约一轮(10 分钟)。只退回一次:`returnFromReview` 是条件更新(状态仍为待复核 **且**版本号未变),驳回回调与升级任务并发时只有一路落库,时间线与站内信各一条(`scripts/e2e-recon-exceptions.ts` ⑧p 造并发)。〔勘误 2026-09-30 T41:原写「单张同步给 T4 详情页打开时调用」,全仓从来没有这处调用,驳回后要等升级任务才退回;单张同步函数已从 `reconExceptionEscalate.ts` 搬到 `reconExceptions.ts`(审批动作文件的 import 守卫只许引用差错服务层),升级任务改为从那里 import。〕**差错复核门槛**(`tenant.config.recon.reviewThresholdUsd`,USD 美元,`fundsGateValues.reconReviewThresholdCentsFromConfig`):未配 / 非数字 / ≤0 一律回落 **$100**,**故意没有「0 = 不限」这一档**(与人工入账单笔上限刻意不同)——放宽只能靠调高,调高本身按 `configAudit.ts` 的 `GATES`(`dir:'up'`)自动走既有「放松管控」审批;后台「资金管理 → 资金限额」页可改。
5. **系统自愈**(T37,2026-09-25 接线,`autoClearException` 判据长期零调用方,本单接进升级任务;同日返修一轮修了取单会「饿死」新单子的缺陷 + 收敛了与 T34 重复的换算逻辑):巡检**只取有真实判据的细类**(`SELF_HEAL_RESOLVER_KINDS`,目前只有 `awaiting_credit`)——`selfHealable: true` 但还没建判据的其余细类(`ours_missing` / `theirs_missing` / `status_diff` / `recon_unbalanced` / `player_claim_unverified`)根本不查库,不占取单名额。**本批只实现 `awaiting_credit`(待到账)一个判据**(纯层 `src/lib/reconExceptionSelfHealSpec.ts#selfHealVerdict`,无 IO):订单仍未入账(`CREATED`/`CONFIRMING`)→ 暂不处理;订单已入账(`CREDITED`)且我方 `creditedUsdCents` = 外部项(流水行,`theirsSnapshot.lines`)合计经共用函数 `reconExceptionLineUsd.lineIdsToUsdCents`(内部调 `manualDepositSpec.fiatCreditUsd`,与 T5 判定、T34 人工配对同一份判据——T34/T37 此前各写一份逐字相同的内联实现,返修一轮收敛成这一个文件)换算的美元分 → 自愈关单;金额不等、订单查不到 / 不属于本租户、流水行缺失、币种不同、换算失败 → 受阻,写一条系统时间线笔记「自愈受阻:<原因>」(原因不变不重复写);订单是其他终态(过期 / 失败 / 已冲正)→ 同样受阻并写明状态。其余可自愈细类目前没有建单方,判据表对它们一律返回「无判据」,什么都不做——**宁可不愈,不许错愈**。**接线在升级任务(见下条)最前面加一步「0′」**,已自愈的单不会在同一轮又被后面几步发升级通知;单独导出 `reconExceptionEscalate.selfHealOpenExceptions({ now, tenantId?, pageSize? })` 给 E2E 按自己的夹具租户调用(不传 tenantId = 全库)。**取单按 `id` 升序、`id: { gt: 上次页尾 }` 纯值过滤分页,翻到读空为止**(默认每页 500 张,`pageSize` 可注入);之所以不用「按 `firstSeenAt` 升序取前 N 张」是因为受阻/未到账的单子永远关不掉、会一直占住队首,旧单攒够一页后新单子永远排不到(2026-09-25 指挥官返修指出);也不用 Prisma 的 `cursor`/`skip` API,因为分页锚点行可能就是本轮刚被自愈掉的那一行(`status` 已经不在 where 范围内),Prisma 的游标定位依赖锚点行仍满足 where,会导致后续页整页查空——纯值比较不受这个影响。单轮翻页撞到硬上限(`MAX_PAGES=20` 页)时停止,`SelfHealSummary.truncated` / `ReconEscalationSummary.selfHealTruncated` 置真并 `console.warn` 带数字,不是静默截断。单张出错(查询抛错等)记下来跳过,不拖垮整轮;撞乐观锁冲突(运营恰好同时处理了)同样跳过。**严重的 `unregistered_outflow` / `balance_up` / `token_frozen` / `reorg` 不许自愈**(登记表本身就没标 `selfHealable`),拒绝并原样保留状态。
6. **人工重开**(`reopenException`,原因必填):只能从「已关闭 / 已自愈」重开回「待处理」。
7. **并发与审计**:每次迁移按「id + 租户 + 当前状态 + 版本号」条件 `updateMany`,命中 0 行 → 抛冲突错误提示「请刷新后重试」(两人同时处理同一张单,只有一个成功)。行更新、时间线记录、`writeAudit(…, tx)` 在**同一个事务**里——审计写不进去,整个迁移回滚,状态 / 版本号 / 时间线都不变。
8. **升级与告警**(`src/lib/reconExceptionEscalate.ts`,调度器 `recon-exception-escalate` 任务,每 10 分钟一轮,登记在 `src/lib/jobAreas.ts` 的「账本与对账」域):挂账满 90 天(`parkedSince`)→ 升为严重并进升级通道;新严重单按「租户 × 维度」合并成一条站内信发给该租户持 `recon.manage` 的操作员;一般单每日汇总一条;超时到 `dueAt` → 升级 1(严重发全体 `recon.manage` + 租户超管,一般发认领人 + 租户超管);再超 2 倍时限 → 升级 2(中心托管只置位,自托管额外提醒租户超管);**待复核单的审批结局同步**(T30,见上条)。**幂等靠「先条件更新水位字段(带版本号)→ 更新成功才发通知」**(claim-before-send),水位记在单子自己的 `notifiedAt` / `escalationLevel` 上,不写任何无 `tenantId` 的全局单例行(L-170);这条任务是**刻意跨租户的扫描**,登记在 `src/lib/crossTenantSweeps.ts`。
9. **人工配对**(T34,2026-09-25 上线,`src/lib/reconExceptionMatch.ts#createManualMatch`,接口 `POST [id]/match`,权限 `recon.manage`):把一张挂账(`suspense`)差错单配上一张**已入账**(`CREDITED`)的法币订单——只认 T5 落的 `theirsSnapshot.lines` 格式,一对一 / 多对一(D-464:一对多留位不做)。**金额口径与 T5 完全一致**:我方 = 订单 `creditedUsdCents`,对方 = 外部项(流水行)金额合计,复用 `manualDepositSpec.fiatCreditUsd`(不另写);币种不同一律拒绝;一张订单只能被配一次。**并发下的这条检查有两层**(2026-09-25 返修①:事务外单查一次曾能被两个并发请求同时绕过,两张不同挂账单把同一张订单各配一次,平台亏的那一笔被悄悄盖住)——事务外 `ReconMatch.oursRefs` 存在性查询只当快速失败;**真正拦住并发的是事务内**:按 `订单` 维度 `pg_advisory_xact_lock`(写法同 `lotteryHistory.ts#lockTenantHistory`)串行化后,在同一事务里用 `tx` 重新查一遍,查到就走现有拒绝路径(拒绝审计仍用全局 `prisma` 写在事务回滚之外,不受影响)。跨租户 / 订单未入账 / 差错单细类不适用「已人工配对」/ 单子已关一律拒绝并写 `.rejected` 审计。**只登记、不动钱**:写 `ReconMatch`(`by: MANUAL`)与时间线笔记,从不调 `postJournal`;两边金额不等时,**同时**走 `openOrRecur` 另开/复现一张 `amount_diff` 差错单(快照 `_matchId`/`_fromExceptionId` 回指这条配对),原单仍可用「已人工配对」关闭。**关闭凭据从「逐条配对金额相等」改成「合计相等,或每条不等的配对都挂着对应的差额单」**(`reconExceptionSpec.manualMatchEvidenceOk`,`checkEvidence` 的 `recon_match_equal` 分支)。**累计配对金额 ≥ 差错复核门槛**(`recon.reviewThresholdUsd`,同上条门槛;取「本单配对合计」与「配对涉及的外部项在别的单上累计合计」两者较大值)→ `closeException` 同样抛 `ReconExceptionReviewRequiredError`,走既有 `closeWithReview`/审批闸,不另开新的审批动作类型;**`applyReviewedClose` 在真正执行关闭前重新核一遍凭据**(复核期间配对可能被撤销 / 新增,凭据可能已不成立)。**页面**:差错单详情抽屉「人工配对」按钮(细类适用「已人工配对」且 `theirsSnapshot` 能解出外部项才显示)→ 候选订单下拉(`_candidates` 唯一时标「系统建议」)+ 手填订单号 → 提交后按「两边相等 / 部分匹配」toast 一句,直接把「关闭差错单」弹窗的原因预填成「已人工配对」并打开,复用既有关单弹窗全部逻辑(含复核提示)。⚠️ **候选下拉在今天的生产环境恒为空**:T5 的候选匹配(见下节「流水文件核对」)依赖流水行带时间戳,而当前上传接口的 zod 校验根本没有时间字段(`src/app/api/admin/settlements/route.ts` 的 `currency`/`amount`/`reference` 三项),所以 `_candidates.orderIds` 永远是空数组——UI 按「候选为空」正确退化成纯手填(已实机验证,不是缺陷,是 T5 遗留的已知限制,见上节「流水文件核对」第 1 条同一句注)。

**状态机**(§4.2,10 行迁移表,`src/lib/reconExceptionSpec.ts` 的 `TRANSITIONS` 是唯一事实源):`— → 待处理`(建单)→ `待处理 ⇄ 处理中`(认领 / 放弃认领 / 转派)→ `{待处理,处理中} → 已关闭`(证据型直接关,或判断型 `needsReview` 为否)/ `→ 待复核`(判断型 `needsReview` 为是,T30 已实现)`→ 已关闭`(复核批准)或 `→ 处理中`(驳回 / 撤销 / 过期 / 执行失败)/ `→ 已自愈`(系统)→ `{已关闭,已自愈} → 待处理`(重开)。表外的迁移一律拒绝(如「已关闭 → 处理中」「待复核 → 待处理」)。

**处理时限**(§4.4):严重 24 小时 · 一般 3 天 · 来源为客服代建(`SUPPORT`)一律 12 小时(不看严重度,PRD 原写「玩家申诉 12 小时」,申诉入口已撤、客服代建单同样是玩家在等)。「待复核」期间照常计时、照常升级。

**细类与关闭原因登记表**(§4.3 · §4.6,`src/lib/reconExceptionSpec.ts` 的 `KIND_REGISTRY` / `CLOSE_REASON_REGISTRY`,各恰好 23 / 12 条,与 PRD 表行数逐条对齐,像 `RiskFlag.type` 一样是字符串列 + 纯层登记表,不建 Prisma 枚举——以后各维度加细类不用改 schema)。`src/lib/permissionHolders.ts` 新增 `listPermissionHolders(tenantId, key)` / `listTenantSupers(tenantId)`(按权限 / 按租户超管列名单,升级告警用来找"发给谁")。

**明确不做**(留给后续任务;T4 已把「接口与页面」「驳回原因必填」补上,T34 已把「人工配对写入口」补上,以下仍未做):`ReconMatch` 的**一对多**配对(D-464,一对一 / 多对一已支持,一对多留位不做)· 存量建单 / 归集处置改走差错服务(T34 遗留)· 客服代建单与点查(T19)· 不明来款的退回**动作本身**(`needsReview` 已经给了「一律要复核」的判定,退款怎么做还没写;挂账与认领给玩家已由 T12a 补上,见下文「不明来款」节)。

## 三类存量差错自动补建(2026-09-26,战役「对账优化」T36,台账 D-481)

三类存量事实此前不在差错台上:历史结算行(`SettlementLine.outcome IS NULL AND matched=false`,「导入即入账」时期遗留)、SGPay 单(`DepositOrder.reconStatus='MISMATCH'`,入账路径本来就不建单,且上线后还会持续新增 —— **T10b 起入账当场建单,SGPay 这一类降为兜底**,见下一节)、归集验真失败(`SweepRecord.status='MISMATCH' AND acknowledgedAt IS NULL`,T35 之前的存量行)。**D-481(指挥官代定):不写一次性脚本,挂在现有「差错台升级与告警」巡检(每 10 分钟,`reconExceptionEscalate.ts`)里自动补建**(`src/lib/reconStockBackfill.ts#backfillStockExceptions`,排在该巡检最前面「0)」,早于系统自愈与「新严重单通知」——同一轮里新补出的严重单要走这一轮的即时通知,不等下一轮)——SGPay 那一类在 T10(把 SGPay 逐笔核对收归差错台)落地前会持续新增,一次性脚本跑完第二天就又不全;巡检自动补建没有「人必须记得去跑一次」的步骤,不存在漏跑静默失效的形态。

**已有单(任何状态,含已关闭 / 已自愈)就跳过,不调 `openOrRecur`**:按 `(tenantId, dedupeKey)` 复合唯一键单行查,找到就跳过——不跳过的话,巡检每 10 分钟都会给同一张单 `seenCount +1`,或把运营刚关掉的单重新打开。三个 dedupeKey 前缀写死为导出常量,供 T10(SGPay 逐笔核对收归差错台)沿用:`D08:suspense:line:<结算行id>`、`D05:amount_diff:order:<订单id>`、`D05:ours_missing:order:<订单id>`。归集(D03)那一类直接复用 T35 现成的 `findOrBuildSweepException`,不再自己判一遍。

**SGPay 单按到账证据判出 0–2 张**(纯层 `reconStockBackfillSpec.ts#sgpayBackfillPlan`):实付 ≠ 下单金额 → `amount_diff`(一般);出现过「二次到账」记录 → `ours_missing`(**严重**,PO 对「二次到账」严重度的最终确认仍待批,本批先按任务卡默认处理,判定集中在这一处,后续改一个词就够);两者都有 → 各建一张;都没有到账证据 → 仍建 1 张 `amount_diff`,差额留空、快照写明「判不了」;实付=下单且无二次到账(防御格,理论不该被标 MISMATCH)→ 0 张。差额换算复用既有 `manualDepositSpec.fiatCreditUsd`(与 T5/T34/T37 同一份口径),不新写汇率逻辑。

**分页,游标只活在一次调用里(与 T37 同一形状)**(⚠️ 勘误 2026-09-26 第二轮,指挥官台账 D-482:本节原写「跨轮持久化游标才对」并把游标存进 `SystemState`,**已被指挥官退回并删除** —— `DepositOrder`/`SweepRecord` 的 `id` 在建单那一刻就定了,而"是不是 MISMATCH"是**后来**才变的,按 id 单调推进的持久游标会把"id 更小但更晚才变 MISMATCH 的单子"永久跳过,SGPay 从建单到到账隔几分钟是常态,不是罕见边界)。现在三条候选查询都是 raw SQL,直接在 `WHERE` 里用 `NOT EXISTS` 排掉"已经有对应差错单"的行(D08 排 `dedupeKey`、D03 排 `sweepId+dimension`),**候选集合本身随补建推进自然缩小**,不靠游标记住扫到哪——与 T37 `selfHealOpenExceptions` 同一形状。SGPay 那一类的判断在 SQL 层只能做粗筛(精确的"该建 0/1/2 张"仍在纯层 `sgpayBackfillPlan` 判):缺 `amount_diff` 单,或者(有二次到账痕迹 且 缺 `ours_missing` 单)。这道粗筛会让"实付=下单但留了二次到账记录"这种边界情形(纯层判 0 张)每一轮都被重新选中、判完仍是 0 张——单独计数为 `phantomRescans`,不算失败也不算跳过,预期量很小(需要同时满足"金额对上"与"留了二次到账记录"两个条件)。**建单失败的那一行,下一轮候选查询会自然把它选回来**(它的差错单从没建出来,`NOT EXISTS` 永远为真)——不需要任何"冻结游标"之类的特殊处理;失败行不会挡住它后面的行(同一轮内,游标已经跳过失败行去处理后面的候选;跨轮,后面的行只要建成功就会被 `NOT EXISTS` 排掉,不会被反复处理)。单行/单单失败只记失败数与日志,不中断其余行。

不传 `tenantId` = 全库(巡检调用,跨租户任务,登记见 `crossTenantSweeps.ts`);传了 = 只处理该租户(E2E 专用,避开共享测试库上其它会话的夹具数据)。**红线不变**:补建只写 `ReconException`,绝不 `postJournal`(`test/reconExceptionImportGuard.test.ts` 扫描面已把 `reconStockBackfill*.ts` 显式加入)。

## 法币「金额不符」单一出口:入账当场建单,巡检降为兜底(2026-09-28,战役「对账优化」T10b,台账 D-540,PRD `docs/prd/2026-09-22-reconciliation-system.md` §3.7)

改前给 SGPay 单打「金额不符」(`DepositOrder.reconStatus = MISMATCH`)的地方有两处、各做一半:入账实付≠下单额(`creditFiatDeposit` 资金事务内,**只打标**)· 同一张单二次到账(`fiatAlerts.noteDuplicateSgpayArrival`,打标 + 审计 + 站内信,**打标那次写被吞错**);建差错单只在上一节的 10 分钟巡检补建里 —— 金额不符最快 10 分钟后才进差错台。现在打标 · 审计 · 建单只经 `src/lib/fiatMismatch.ts`:

1. **事务内那一半** `mismatchColumns()`:纯函数,只返回要写的列。入账事务里用它写列 —— **资金事务里只写列,不建单、不发信**(差错单写失败会让入账回滚,`withTxRetry` 还会重试整笔)。它是全仓唯一产生 `reconStatus: 'MISMATCH'` 写入值的地方(守卫 `test/fiatMismatchSingleExit.test.ts`)。
2. **事务外那一半** `raiseFiatMismatch({ tenantId, orderId, reason })`:订单按 `(id, tenantId)` 读(查不到就不建,别的租户的身份碰不到这张单)→ `reason='duplicate'` 时把二次到账痕迹与打标**同一次锁内写**(分两次写会出现「痕迹有了、标记没打」,而巡检只认已打标的单)→ 审计(金额不符 `sgpay.credit.amountMismatch`,带来源与实付 / 下单额;二次到账沿用 `sgpay.callback.duplicateArrival`)→ 调建单内核。**绝不抛**:打标失败 / 建单失败都写一条审计 `sgpay.mismatch.raiseFailed`(写明停在哪一步、哪个细类、错误原文最后一行)+ 服务端日志一行。**不发站内信**(D-540 第 6 条:接收面本卡不改,二次到账那条站内信仍只在 `fiatAlerts` 发;差错台自己的推送照旧)。
3. **建单内核** `openFiatMismatchExceptions(order, actorLabel)`:按上一节的纯层 `sgpayBackfillPlan` 建 0–2 张 —— **当场建单与巡检补建调同一个函数**,键(`D05:amount_diff:order:<id>` / `D05:ours_missing:order:<id>`)、维度(仍记 D05,不改 D07:`ours_missing` 只适用 D01/D05、自愈判据没有 D07 分支、换前缀会让存量单重复建一遍)、细类、差额、快照只有一份;补建的候选 SQL 也改用 spec 导出的前缀常量。已有单(任何状态)跳过,并发里撞唯一键按「别人先建了」算跳过。建单人标签区分来源:当场 `系统 · 入账当场建单`,巡检 `系统 · 存量补建`。
4. **调用时机**:入账点在资金事务**提交之后**、且只在「本次调用确实完成了入账 + 金额不符」时调(已入账的重投 / 并发落败那一次在前面两个出口就返回了)—— 入账函数的五个调用方(SGPay 回调 / 兜底轮询 / 向 SGPay 反查 / 运营确认到账 / 模拟法币回调)都经这一处;模拟法币单不是 SGPay 单、不会被标金额不符,行为不变。二次到账由 `noteDuplicateSgpayArrival` 委托。
5. **巡检保留作兜底**:当场建单失败、进程在入账提交后崩了、T10b 之前的存量单,都由 10 分钟巡检的补建补上(建失败的那张键不存在,天然还在候选里)。
6. **严重度不变**:金额不符一般(进每日汇总)· 二次到账严重(即时推送)。**D07 日汇总不在本节**(移入 T11,和它唯一的消费页面一起做)。

已知口径缺口(本节未改,记在这里免得被当成新缺陷):运营「确认到账」路径不写 `sgpayCredit`(没有实付金额的结构化证据),所以它建出的 `amount_diff` 走纯层「判不了」那一格 —— 差额留空、快照写明判不了;回调 / 轮询 / 反查三条路径有实付证据,差额照常算。

## 账本自洽核对四类严重项进差错台(2026-09-25,战役「对账优化」T14)

`.claude/rules/money-and-ledger.md`「账本自洽核对查什么」五条里,前四条(缓存余额漂移 · 借贷不相抵 · 凭证跨租户 · 重复系统账户组)理论恒为 0,只有绕过 `postJournal`/`getOrCreateAccount` 才造得出来——此前 `runLedgerAudit()`(`src/lib/ledgerAudit.ts`,`scheduler.ts` 的 `ledger-audit` 任务每轮调用)只把**计数**写进 `SystemState` 告警,没有逐条明细,运营知道"有问题"但不知道是哪个账户 / 哪条凭证。本单把这四类接进差错台(维度 `D15`),复用差错台整套认领 / 处理时限 / 升级通知机制,**不新增自愈判据**(四类在 `KIND_REGISTRY` 里都标 `selfHealable: false`——都需要人核实底层数据,不许系统自己"猜"一个了结)。

1. **明细查询**(新文件 `src/lib/ledgerAuditDetails.ts`,只读):漂移复用既有 `driftedAccountDetails`(后台资金页也在用,没有重复实现);新增 `unbalancedEntryDetailsForTenant` / `crossTenantEntryFacts` / `duplicateSystemAccountGroupDetailsForTenant` 三个,**每一条的 WHERE 条件都与 `ledgerAudit.ts` 对应的计数查询逐字对齐**(计数数的是哪些行,明细就返回哪些行——否则会出现「计数说有 3 条,差错台只看到 2 张单」这种自相矛盾)。
2. **建单编排**(新文件 `src/lib/ledgerAuditExceptions.ts#openLedgerAuditExceptions`,接在 `runLedgerAudit()` 之后调用,不重新跑一遍全表扫描):漂移 / 不相抵 / 重复账户组三类复用同一轮算出来的 `perTenant` 计数,只对计数 > 0 的租户才拉明细;跨租户凭证没有这个捷径(受害租户不在 `perTenant` 里),单独跑一遍全局扫描。`dedupeKey` 按细类分别是 `D15:ledger_drifted_account:<账户id>` / `D15:ledger_unbalanced_entry:<凭证id>` / `D15:ledger_cross_tenant_entry:<凭证id>` / `D15:ledger_duplicate_system_account:<租户>:<类型>:<币种>`;`diffUsdCents` 只在币种恰为 USD 时等于 `diffMinor`,其余情况一律 `null`(不猜汇率,ADR-29)。**跨租户凭证两侧独立建单、快照互相隔离**——凭证归属方(entry owner)的快照只有「牵连了几个外部租户」的计数,看不到对方账户明细;外部账户所属方(foreign owner)只看得到「自己这个账户被哪条凭证牵连了」,看不到对方租户身份。**每类每租户每轮建单数有上限**(默认 500),撞了在编排结果的 `truncated` 里点名「租户 + 细类 + 候选数 + 实建数」,`scheduler.ts` 打 `console.warn`,不静默漏建。**每个(租户,细类)各自用 `try/catch` 隔离**(`isolate` 包裹整段「明细查询 + 建单」):一个租户的明细查询抛错(如数据本身异常到查询都失败),只把这个租户记进 `failedTenants`,别的租户照常建单——不拖垮整轮。
3. **只读账本,不写分录**:与差错台其余部分同一条红线,`ledgerAuditDetails.ts` / `ledgerAuditExceptions.ts` 全程只 `SELECT`,从不调 `postJournal`;两份新文件不在 `test/reconExceptionImportGuard.test.ts` 的扫描面内(该守卫只扫 `reconException*.ts`/`reconStatement*.ts`),因为这两份文件属于"账本核对"而不是"差错台自身",职责边界见文件头注释。
4. **通知复用既有升级任务**:新建的 D15 严重单与其它维度的严重单走同一条「新严重单按租户 × 维度合并一条站内信」通道(见上节「差错单生命周期」第 8 条),本单未新写任何通知代码。
5. **登记表守卫**(`test/ledgerAuditD15Registry.test.ts`):`KIND_REGISTRY` 里 `dimensions` 含 `D15` 的细类,必须都在 `ledgerAuditExceptions.ts` 的 `D15_HANDLED_KINDS` 里有对应的建单分支——少一个,守卫红且点名缺的是哪个细类。

**明确不做**(留给后续任务):核对频率改"按自然日边界"(T22)· `negativeUserAccounts`(玩家负余额,规则里不告警)接入差错单 · 资金安全页的明细展示改造 · 这四类的系统自愈。

## 流水文件核对(结算导入改只读核对,2026-09-25,战役「对账优化」T5,PRD `docs/prd/2026-09-22-reconciliation-system.md` §3.8)

**入口(2026-09-28 T11a 起)**:「法币渠道对账」页 `/admin/reconciliation/fiat` 的「流水文件核对」页签(`fiat/StatementFileTab.tsx`;导入卡片 / 本次结果 / 批次表从旧 `/admin/reconciliation` 页**原样搬来**,旧页只留一行跳转,接口仍是 `/api/admin/settlements` 不挪)。运营粘贴一批流水行(单号 / 付款参考,金额,币种)——**只做只读核对,一分不入账**(D-414 ④,PO 2026-09-21 拍板)。此前(T11 起至本单前)这条路径经人工入账统一入口 `manualDeposit.ts`(`kind: 'settlement'`)**直接给订单入账**;本单把那条入账支摘掉,换成下面这条只读链路。

1. **匹配**(纯层 `src/lib/reconStatementSpec.ts`,无 IO):键 = 行里的单号 / 付款参考 ↔ 本租户**全部法币订单**(`method: 'FIAT'`,**含 SGPay 单**);同一批次里指向同一订单的多行先**合计**再比金额。金额比较复用 `manualDepositSpec.fiatCreditUsd`(与 SGPay 判金额不符同一份口径,不另写一套)。订单状态 → 结果:`CREDITED` 比金额(相等 `MATCHED`、不等 `AMOUNT_MISMATCH`)· `CREATED`/`CONFIRMING`/`EXPIRED` → `AWAITING_CREDIT`(提示去「确认到账」入口)· `FAILED`/`REVERSED` → `SUSPENSE` · 找不到订单 → `SUSPENSE` · 已被更早批次 `MATCHED`/`AMOUNT_MISMATCH` 认领 → `DOUBLE_CLAIM`(同批次内的多行是多对一,不算重复认领)。币种不同一律 `AMOUNT_MISMATCH`。挂账另按「金额相等 + 行时间 ±30 分钟 + 同通道」找候选订单,只写进差错单快照供运营参考,**不自动认定**(当前解析格式不带时间戳,这条候选逻辑纯层已实现、服务层暂时打不到)。
2. **落库**(服务层 `src/lib/reconStatementImport.ts`,`server-only`):批次、行(带 `outcome`/`matchedOrderId`)、`ReconMatch`(仅 `MATCHED` 的行,`by: SYSTEM`,一对一或多对一)、差错单(其余四种结果,维度 `D08`)**写在同一个事务里**——批次落了、差错单一定也落了,反之亦然。差错单走 `openOrRecur`(新增可选 `tx` 参数,传了就用传进来的事务,不传行为不变);幂等键订单类 `D08:<细类>:<订单id>`、挂账类 `D08:suspense:<通道>:<参考>:<币种>:<金额>`,同一份流水重复上传 → 各单复现计数 +1,不开新单。**不写 `DepositOrder` 的任何列**,从不调 `postJournal`/`creditFiatDeposit`(机器判据 `test/reconExceptionImportGuard.test.ts`,扫描面含 `reconStatement*.ts` 与 `settlements` 路由)。写审计 `settlement.statement.imported`(五种结果各多少行)。
3. **在途审批单兼容**:改造前提交、还没批准执行的 `deposit.manualCredit`(payload `source: 'settlement_import'`)单子,执行时一律拒绝并写 `.rejected` 审计,不入账;历史审计记录里的 `settlement_import` 来源中文标签、`settlement.credit` 结果字段仍能正常展示(标签保留,渲染器随功能一并退役、回落通用展示)。
4. **页面**:五种结果按 T31 统一词表(`statementOutcomeKey`,`STATUS_TAGS` 新增 `STMT_*` 五项)显示;没有「已入账 / 走审批」措辞,没有原因输入框;历史批次(`outcome` 全空,改造前落库的)标「导入即入账时期的批次」;差错行给一个去差错台的链接(`/admin/reconciliation/exceptions`,当前是列表链接,未做单号深链)。
5. **历史批次逐行复查(T11a)**:批次表每行「查看明细」→ 抽屉列出该批逐行结果(单号 · 金额 · 币种 · 结果 · 关联订单 · 关联差错单),读 `GET /api/admin/settlements/[id]/lines`(`recon.manage`,批次按 `(id, tenantId)` 取,别的租户的批次 id 与不存在的 id 一律 404;不截断,一批 = 一份文件)。此前逐行结果只在导入那一次的响应里出现。**关联差错单按事实键反查**(`reconStatementSpec.statementExceptionDedupeKey`,导入建单与明细反查共用这一个函数)—— 不读 `ReconException.settlementLineId`,那一列只记开单时的第一行,后来批次复现同一件事时找不到;所以同一件事的后来批次那一行,指向的是同一张差错单。**只读,零写入**。


## 对账数据接入层:存证 / 结论 / 健康判据(2026-09-25 至 2026-09-26,战役「对账优化」T6ab,PRD `docs/prd/2026-09-22-reconciliation-system.md` §2.0.4 · §3.0.1)

六张表(第①段建的 schema)+ 读写层 + 判定纯层(第②段)。**这一层本身不建差错单、不入账、不碰账本**——它是给"从哪来的数据、数据源健不健康、每次核对跑得怎么样"这三件事一个统一的落地和读法,消费方是既有的差错台建单方与以后的健康页(T6c)。

1. **存证只追加**(`ReconObservation`,`recordObservation`):每次从外部数据源(链上/通道/供应商)拉到一条事实就记一条,`(tenantId, dimension, factKey, contentHash)` 唯一——`contentHash` 是内容的 `stableHash`(与既有 `stableJson.ts` 同一份哈希,不新写一套),**同一条事实重复记录是幂等的**(同内容不产生新行),**内容变了才产生新行**(留痕,不覆盖旧观测——审计要看得到"这个事实的说法变过")。用原子 `upsert`(不是"先查后建",避免 Postgres 对已中止事务里再查询会连读也失败的坑)。
2. **结论取最新**(`ReconRun`/`recordRun`/`latestRun`):每次跑一轮核对(不管自动定时还是运营手动点)记一条运行结论(维度、触发方式、时间窗、匹配数/差异数等),`latestRun` 取**按 `runAt` 最新的一条**,不是插入顺序最后一条——历史全部保留(`runHistory`),健康页/仪表盘只需要"现在是什么状态"时读 `latestRun`。
3. **健康判据**(纯层 `reconEvidenceSpec.ts#sourceHealthVerdict`,`ReconSourceHealth` + `ReconSourceDaily` 落地):三档——**未启用**(这个数据源从没被尝试过)· **健康**(近期有成功、且近 7 日成功率不低于 90%)· **降级**(尝试过但从没成功过 / 最近一次成功已超 24 小时 / 近 7 日成功率低于 90%,三条命中任一就降级,不要求全中)。配额字段(`quotaUsed`/`quotaLimit`)只展示,**不参与判定**——不是每个数据源都有配额概念,留空不该被判成降级。`ReconSourceDaily.day` 按租户时区折算(复用 `tenantWallTime.instantToWall`/`reportTz.ts`,不另写"取当天"逻辑)。
4. **并发写同一数据源的安全性**(T6ab 第②段明确要求过一遍):`recordSourceAttempt` 同一事务里先后碰两张表——
   - `ReconSourceHealth`(每数据源一行,记"最近一次尝试/成功")用 `upsert`,并发下是**最后写入者赢**:两次几乎同时的调用,库里落地的是后提交的那次的时间戳/结果,这个"赢家是谁"不重要,因为这一行只回答"最近一次是什么样",不参与任何计数或金额判定,展示层加一秒还是减一秒没有业务后果。
   - `ReconSourceDaily`(每数据源每天一行,记当天尝试数/成功数)用数据库原子自增(`{ increment: 1 }`,编译成 `SET col = col + 1`,由 Postgres 在语句级别原子执行,不是应用层"读出来 +1 再写回"),**并发下不丢更新**——这条必须是原子的,因为它是计数,"读出来再写回"在真并发下会丢:两个事务都读到旧值 5,都算出 6,后提交的把先提交的那次 +1 覆盖掉,20 次并发落地成 1~2 次而不是 20。已用隔离探针验证(见下方证伪③):直接绕开 `ReconSourceHealth` 那把行锁、20 次并发对同一天同一数据源分别跑"原子自增"与"读出来再写回"两种写法,前者精确落地 20,后者只落地 2——证明这个写法本身确实会丢更新,不是理论风险。
5. **D08 候选时间窗改读规则登记表**(`reconRuleRegistry.ts`):原来 `reconStatementSpec.ts`/`reconStatementImport.ts` 两处各写死一份「±30 分钟」,现在两处都改成 `candidateWindowMs('D08')`,登记表是单一事实源;T5 原有行为逐字不变(E2E 回归全绿为证,见下方验证记录)。登记表同时登记 D08 的匹配键优先级/比较字段/容差/允许的匹配形态/可自愈细类(细类引用 `KIND_REGISTRY` 而不是复制,守卫钉住两边不许对不上)。

**尚无消费页面**(健康页留给 T6c),本段交付的是地基与第一个真实读者(D08 候选窗)。


## 链上独立取数:通道能力声明 + TRON 同源 + EVM 同源(2026-09-26/27,战役「对账优化」T7a + T7e,PRD `docs/prd/2026-09-22-reconciliation-system.md` §2.0.1 · §2.0.4 · §2.2.1 · §2.2.2 · §2.2.4 · §2.2.5)

新增定时任务 `chain-evidence-tron` / `chain-evidence-evm`(合并在同一个每小时一轮的调度器 `runChainEvidenceSweep` 里,按网络家族分派),给对账层单独枚举链上转账、落成存证——**它不写分录、不改余额、不建差错单**,只是把「链上到底发生了什么」独立记一份账,供以后 T8 的勾对拿来跟系统记录比对。之所以要"独立":如果对账用的数据来自扫链本身(`chainWatcher.ts`)的游标与进度,扫链本身的 bug 就会在"自证清白"——两边用同一份错的数据,永远核不出差异。

1. **通道能力声明**(`src/lib/reconChannelCapability.ts`,纯数据):给每个链(TRON/NILE/ETHEREUM/ARBITRUM/ARBITRUM_SEPOLIA)登记它支不支持逐笔查询/明细枚举/余额查询/推送回调/退款通知,以及"本期取数有没有实现"。**T7a 实现 TRON 家族(主网 TRON + 测试网 NILE),T7e 实现 EVM 家族(ETHEREUM / ARBITRUM / ARBITRUM_SEPOLIA)**——五条网络现在全部标 `SAME_SOURCE`。`Record<DepositNetwork, …>` 类型本身就是守卫:新增链种枚举而漏填声明会直接编译不过。
2. **判定纯层**(`src/lib/chainEvidenceSpec.ts`,无 IO):
   - 租户日窗 `[日界, 下一日界)` 按租户时区(复用 `tenantWallTime.wallToInstant`,不重写取整逻辑)。
   - 「取全了」还是「核不了」四条原因按优先级判:**地址集不完整**(结构性)→**节点未追上**(数据源自报的链头时间没到"窗口终点 + 1 小时缓冲")→**某地址翻页未完**(HTTP 失败/撞分页上限)→**覆盖 N%**(前三条都过,但因请求预算没扫到 100% 的地址)。
   - 地址集完整性:按(租户,链族)核 `DepositAddress.derivationIndex` 的去重集合是否从 0 连续,不连续 = 「地址集不完整」,新租户零地址视为连续(不误判)。
   - 每日必扫集 + 7 天轮转集:出款/国库地址与"有过 `CREDITED` 充值订单的地址"天天扫;其余地址按 `derivationIndex % 7` 分 7 组轮转,一天轮到一组,7 天内每个地址至少被排到一次。**这是「装得下」时的做法**;地址多到一轮扫不完时切到「选址」,见下文「超预算时的选址」(T7c)。
3. **TRON 同源取数**(`src/lib/chainEvidence.ts`,`server-only`,IO 层):按地址 × 代币,用 TronGrid `/v1/accounts/{addr}/transactions/trc20`(`only_confirmed=true`,**不带 `only_to`**——转入转出两个方向都要,漏了转出方向会把"我们自己付出去的钱"当成从没发生过)翻页到底,链头时间读 `/wallet/getnowblock`。每条转账落一行 `ReconObservation`(`factKey` 优先取 `事务号:事件序号`,TronGrid 没给事件序号的行退化为 `事务号:代币:from:to:金额` 拼接)。**幂等按(租户,维度,窗口)已有 `ReconRun` 就不重跑**,不使用游标——一轮没扫完就整轮判「核不了」,留给 T8 的回补机制重跑同一窗口,不像扫链那样跨轮累计进度。
   **「已扫」口径与来源健康(勘误 2026-09-28,T8e 修,D-546 (b))**:只有每个代币都翻到底的地址才计入「已扫」;请求预算在某个地址**翻页翻到一半**用尽时,那个地址不计已扫、本轮就此停下(后面的地址也没有预算了),窗口如实判「核不了(覆盖 N%)」。修之前只要对这个地址发过一次请求就算已扫 —— 若它恰好是最后一个地址,已扫 = 应扫,本该核不了的窗口被误判「取全」。同源来源健康(`<网络>:SAME_SOURCE`)**一轮只记一个结论**(循环结束后记一次):有地址真失败 → 部分,点名第一个失败的地址;否则预算用尽 → 部分「预算用尽」;否则正常。修之前逐地址覆盖写,最后一个地址的正常会盖掉前面地址的失败,当天尝试数也按地址数重复累加。与下文 TRON 第三方一支(T8c 已修)同一写法。EVM 同源(`chainEvidenceEvm.ts`)查过不同形:它按地址分组整组收付两向都取完才计已扫、预算用尽即停,来源健康本来就是循环结束后只记一次,未改。
4. **与扫链的独立性边界**(PRD §2.2.1,机器判据 `test/reconExceptionImportGuard.test.ts`):`chainEvidence.ts` 与 `reconChannelCapability.ts` **禁止 import** `src/integrations/chainWatcher.ts`,也不读扫链的游标(`ChainCursor`)、分趟进度(`SystemState` 的 `tron-sweep:*`)、热地址筛选字段(`DepositAddress.watchUntil`)——只 import `custody.ts`/`networks.ts` 这类读配置的函数(节点地址、key、国库地址)。
5. **必扫集与 D-486 代定口径的一处偏离(热地址,D-489 指挥官核实后维持)**:代定口径的「当前热地址」原意是 `watchUntil > now`,与上一条的独立性红线字面冲突(§2.2.1 明文禁止读 `watchUntil`)——**PRD 第 106 行(独立性红线)与第 295 行(D-486④ 代定口径)本身互相矛盾**,按第 106 行执行,把「当前热地址」从必扫集里拿掉,PRD 勘误由指挥官后续统一补。
6. **「入过账的地址」直接读 `DepositOrder`(D-489,替换掉合入时的一版自观测循环实现)**:第 106 行禁止的只有 `chainWatcher.ts` / `ChainCursor` / `tron-sweep:*` 进度 / `watchUntil` 四样,**没有禁止读 `DepositOrder`**。此前把这一档改成"取数层自己过去 7 天观测到的地址"是循环论证——取数层只观测它自己扫过的地址,一个刚入过账、还没被 7 天轮转排到的地址永远进不了必扫集。现在改成直接查该租户、**本链族**(同一 derivation 下的全部网络,如 TRON 主网与 NILE 测试网共用一份地址)状态为 `CREDITED` 的 `DepositOrder`,按 `address` 去重(只用 prisma 直接查表本身,**不 import** `deposits.ts` 的任何业务逻辑函数)。**这一项只增加必扫范围,不减少覆盖**——轮转集照旧覆盖其余全部地址。
7. **定时任务幂等与失败留痕**:每小时一轮,内部按各租户时区判断「昨天的窗口是否已过日界 + 1 小时」(照 `rebate-daily` 的既有做法),已有 `ReconRun` 的(租户,维度,窗口)跳过。**异常**(数据库挂了/节点整体连不上,`tenantErrors`/`itemErrors`)与**「核不了」**(数据源没追上、翻页失败,写一行 `ReconRun` 就结束)是两件事——前者下个小时自然重试,后者交给 T8 回补,不混进失败计数(避免任务状态长期显示"异常")。

### 超预算时的选址(2026-09-28,T7c,D-539 · D-555)

原先「入过账的地址天天全扫」:入过账的地址只增不减,规模一上去,一轮预算(同源 / 第三方各 400 次)扫不完 → 覆盖 < 100% → 窗口判「核不了」→ D01 / D02 / D03 **整轮继承「核不了」、不做勾对** —— 不是查得慢,是整片停摆。现在按地址数自动切两种模式(纯层 `chainEvidenceSpec.evidenceScanPlan`,TRON 与 EVM、同源与第三方**共用同一个计划**;第三方真失败回落同源时按同一计划重扫):

1. **一轮容量**由预算推出,换算只写一处(`evidenceScanCapacity`):TRON 按「每地址每代币至少 1 次请求」、EVM 按「每地址收付 2 次」;取同源与第三方两份预算里小的那个。**预算本身 T7c 不改**(默认仍 400;T7d 起可用 env 调、填错回落默认,见下一小节);测试里调小某一轮的 `requestBudget` 不改变容量(否则所有「预算用尽 → 覆盖 N%」的场景都会被切成选址而测不出来)。
2. **装得下**(现行全集 = 金库 ∪ 入过账的 ∪ 从没入过账里今天轮到那组 ≤ 容量):与改前**逐字相同**,同一段算法、同一个「此刻入过账」集合。
3. **装不下 → 选址**:计划 = **金库 > 当天有动账 > 入过账但当天没动账、按 `derivationIndex % 7` 今天轮到那组 > 从没入过账、今天轮到那组**,仍超容量按这个优先级从尾部截断。**应扫数 = 计划大小**(截断前,不是全集)—— 否则选址模式每个窗口都会被判「核不了」,等于没改;被截掉的计「应扫未扫」,覆盖率如实 < 100%。覆盖率与「取全了」判据(`windowVerdict`)的口径不动。
4. **「当天有动账」**:该窗口内**创建**的充值单地址(任意状态,有地址即算)∪ 该窗口内归集记录的源地址(`SweepRecord.fromAddress`);时间窗 = `[窗口起, 窗口止 + D01 候选缓冲)`,与 D01 取候选订单同一个窗口。都按租户作用域查、限本链族网络;**只认本族已建档的充值地址**(别的族、别的租户、不认识的地址不进计划)。出款不另取(付款方就是金库,已在计划里;收款方是外部地址)。
5. **地址归一**:去重用 `payoutChainCheck.addrKey`(EVM 转小写、TRON 解码成 hex20),**计划里写回的永远是原样字符串** —— TRON 的 base58 不会被转小写;EVM 充值单小写、归集记录校验和大小写,归一后只算一个。
6. **可复现**:选址只看「截点」= 窗口止 + D01 候选缓冲之前的库内事实 —— 入过账池按**首次入账时刻**(`creditedAt`,老行缺它退回 `createdAt`)早于截点取,充值地址按**建档时刻**早于截点取。同一窗口 T+1 / T+7 复核重新取数时得到同一个计划(复核轮只认本轮取到的事实)。**接受的缺口**:定时轮在窗口止 + 1 小时就跑,而截点是窗口止 + 2 小时 —— 这 1 小时里新建的充值单 / 归集记录,定时轮看不到、复核轮看得到,两轮计划可能差这几个地址(D01 取候选订单本来就是同一个时间差)。全扫模式不承诺可复现(它与改前逐字相同,改前本来就按「此刻」取)。
7. **「有余额」用「入过账」代替**:拿不到逐地址余额(D04 只在不符时落观测;偿付只留每链前 50 个;取数层不许引用偿付 / 按链归集模块)。
8. **只看当天**(D-555 勘误 D-539):轮到某地址那天只取它**当天**的转账,另外 6 天打进它的钱同源 / 第三方都看不到 —— 由 D04(余额筛查)与 D01 的我方订单一侧兜。是否要「轮到那天回看 7 天」待 PO 定,不在 T7c。
9. **运营看得到今天只扫了哪一部分**:选址模式的「核不了」原因后面带「(选址:计划 N 个 / 全集 M 个,截掉 K 个)」,D01 / D02 / D03 继承时一并带出;每轮结果(`ChainEvidenceRunResult.scanPlan`,调度快照 `entries[].scanPlan`)写明模式、计划、全集、截掉数与各档个数。**T9b 起同一份摘要(加本轮容量)落进 `CHAIN:<网络>` 那一行 `ReconRun.scanPlan`**,取全了的轮次也留得住,加密渠道对账页显示「取数范围」—— 见下文「加密渠道对账页」的「取数范围与地址明细」。

### 预算与第三方请求间隔的来源(2026-09-28,T7d,D-557)

「每轮最多约 200 个 EVM 地址」不是第三方接口的上限,是**每轮请求预算 400 ÷ 每地址 2 次**换算出来的;升级第三方付费套餐后要扫得更多、更快,改的是下面六个平台级 env(换算方法见 `docs/integrations.md`「链上独立取数」)。

1. **唯一读取点** `src/lib/chainEvidenceRateConfig.ts`(纯层,每次调用现读 env,不在模块加载时读成常量):四个每轮请求预算 `CHAIN_EVIDENCE_REQUEST_BUDGET` / `CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET`(TRON 同源 / TronScan)· `EVM_CHAIN_EVIDENCE_REQUEST_BUDGET` / `EVM_CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET`(EVM 同源 / Etherscan),默认各 400;两个第三方请求间隔 `ETHERSCAN_MIN_GAP_MS`(**每个 key** 两次请求的最小间隔,默认 400ms)· `TRONSCAN_MIN_GAP_MS`(**全进程**,默认 1200ms)。**不配 = 改前写死的值**,行为逐字不变。
2. **校验**:只收十进制正整数;预算 1–100000,间隔 50–60000ms(上下限只写在那一个文件里)。**填错(非数字 / 0 / 负数 / 小数 / 越界)一律回落默认值**,不再带着 `NaN` 跑(改前 `Number('abc')` = `NaN`,`remaining <= 0` 对 `NaN` 恒为假,预算闸形同虚设)。
3. **填错的信号**:每小时的取数 sweep(`runChainEvidenceSweep`)在租户循环之前读一遍,有不收的项就经 `opsAlert.reportCondition` 发一条平台告警(key `chain-evidence-rate-config-invalid`,`warn`,明细逐项写变量名、原因、按默认几运行,**不回显原值**);改好重启后同一条 key 发恢复通知。T+1 / T+7 复核与熔断重跑等其他取数入口同样回落默认,但不重复告警(配置是进程级的,一处喊就够)。
4. **容量跟着预算走**:一轮容量仍是 `evidenceScanCapacity(min(同源预算, 第三方预算))`(见上一小节第 1 条),所以要让选址变回全扫,**同源与第三方两份预算都要调大**;只调一份不生效。
5. **不在此列**:同源 TronGrid 的间隔 `TRON_MIN_GAP_MS`(`tronRate.ts`)与**充值入账扫链共用**,改它会碰资金链路,不动 —— TRON 同源容量因此受 TronGrid 节奏限制,要抬高需另行评估。租户在资金托管页自带 key 时**仍用同一组平台级预算与间隔**,按 key 分档未做。

### TRON 第三方独立取数(TronScan)(2026-09-27,T7b 第①段,D-523,PRD §2.2.1)

在 T7a 的「同源」(TronGrid,与扫链同一个数据供应商,只是查询路径独立)之外,给 TRON/NILE 接一条
**真正独立的第三方数据源**(TronScan)——同源与扫链共用同一个上游,上游本身出错时两边会一起错;
第三方是完全不同的供应商,才真正具备"互相印证"的能力。

1. **key 配置**(`src/lib/custody.ts`):优先级**本租户 > 平台 env(`TRONSCAN_API_KEY`)> 不启用第三方
   (退回同源)**——与 `TronGrid` 的 key 解析同一套优先级写法,新增 `resolveThirdPartyKey` 抽出公共逻辑,
   `tenantEtherscanApiKey`(T7b 第②段用)同一个函数生成。资金托管页(`/admin/custody`)新增
   TronScan/Etherscan 两个 key 的写入框(write-only,不回显原文)+ 每条已实现链两行事实:
   "第三方 key:共用平台 / 本租户 / 未配置"、"最近一轮实际数据来源:SAME_SOURCE / THIRD_PARTY / 还没跑过"
   (`GET /api/admin/custody` 的 `catalog[].thirdPartyLastRun`,查的是该网络最近一次 `ReconRun`,
   不额外起表)。
2. **选源与回落**(`chainEvidence.ts#runChainEvidenceForTenantNetwork`):能解析出第三方 key 且这条链
   第三方已实现(`reconChannelCapability.ts` 的 `thirdPartyImpl`;TRON/NILE 第①段起、EVM 三条第②段起
   `IMPLEMENTED`,EVM 那一半见下一节)→ 先试第三方,给它一份**独立预算**
   (`CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET`,默认 400,不与同源的请求预算共用——两个数据源的
   "够不够扫完"必须各自成立,合用一份预算会让"两边互相印证"这件事本身失去意义)。
   - **只有真失败才回落同源**(HTTP 错 / 限频 / 翻页未完,任一地址的 `incompleteAddress` 非空)——
     这一轮 `sourceKind` 如实改记 `SAME_SOURCE`,同源重新起一份**全新预算**的扫描(不是接着第三方扫
     到一半的进度续)。
   - **取全了、或纯粹第三方预算用尽**(没有任何地址真失败,只是没扫完全部地址)**都不回落**——
     结论仍是 `THIRD_PARTY`,覆盖不到 100% 时判"核不了(覆盖 N%)",与同源用尽预算的处置对称。
     **不续扫**:取数不跨轮累计进度,该窗口下一次取数是 T+1 / T+7 复核(从头重取,见下文「加密勾对的
     T+1 / T+7 复核」),再之后只能等手动回补(T9)。
     **勘误(2026-09-28,T8c 修,D-535 b)**:本段第①段上线时有两处缺陷 —— ① 预算在某个地址**中途**用尽时
     那个地址仍被计为「已扫」,若它恰好是最后一个地址,本轮会被**误判取全**;② 第三方来源健康按地址逐个
     覆盖写,最后一个地址的「正常」会盖掉前面地址的失败。现与 EVM 侧同一口径:只有翻到底的地址才算已扫,
     来源健康一轮只记一个结论(有失败记失败、否则预算用尽记部分、否则正常)。
   - 已经写下的第三方观测(哪怕后来判定回落同源)**不撤销**——append-only 的真实证据,只是这一轮
     的"结论"改记同源。
3. **两源写出的观测必须"字节相同"**(`src/lib/chainEvidenceTronScan.ts`):`ReconObservation` 按
   `(租户, 维度, factKey, contentHash)` 去重,`contentHash = stableHash(raw)` 对字段的有无和类型
   敏感——第三方的映射输出必须与同源逐字段一致(`transaction_id`/`token_info.{symbol,address,
   decimals,name}`/`block_timestamp`/`from`/`to`/`type`/`value`),才能保证"同一笔转账,两个数据源
   各写一次,观测表里仍然只有一行"。字段映射不是凭文档转述,是**实测**两边真实 API 响应逐字段对照过
   (`docs/campaigns/2026-09-02-对账优化/verify/t7b/字段对照表.md`),又在真实主网数据上跑过一遍
   (`verify/t7b/主网实测.md`,458 笔真实转账、两源 raw 逐字节 100% 相同)。
4. **清单外代币检测(D-494⑦,同源结构性做不到的一件事)**:同源按**配置的代币逐个**查(TronGrid 单次
   请求只认一个 `contract_address`),天生看不见清单外代币的转账;第三方**不传 `trc20Id`**,一次拉
   一个地址收发的**全部** TRC20 转账,本地按配置的代币列表分类——在清单里的按上一条形状原样写观测;
   不在清单里的额外带一个 `outsideTokenList: true`(不影响清单内代币那条"两源字节相同"的断言,清单
   外代币本来就没有同源那一份可比对)。**这条能力目前只有取数层落地,消费方(T8 的勾对/差错分类)
   还没有专门处理这个标记**——现状是这类观测会正常写进 `ReconObservation`,但 D01 勾对逻辑按
   `factKey`/配置代币口径判定,不会特别针对 `outsideTokenList: true` 的行给出不同结论,留给后续任务
   决定这类"错币转账"该建哪一类差错单。〔2026-09-29 T8g,PO D-616 定**不做错币识别**:D01 已在对单前按合约剔除
   清单外代币,不建单,见下文 D01 节「清单外代币」;取数层本身不变,照旧写观测 + 标记。〕
5. **~~一个已知缺口~~ 已修(2026-09-28,T8c,D-523 补充)**:D01 / D02 / D03 写 `ReconRun` 时 `sourceKind`
   现在**透传取数层该窗口最新那一轮的实际来源**(取数层还没有结论时记空)。以下是修之前的原文,留作出处:
   `cryptoRecon.ts`(D01,T8a/T8b)目前判"链上取数结论"
   时,`ReconRun.sourceKind` 这个字段在 D01 自己写的那些行里**仍然硬编码 `SAME_SOURCE`**——本卡改的是
   `chainEvidence.ts`(T7a/T7b 的取数层)会如实写 `THIRD_PARTY`,但 D01 是另一个独立读写 `ReconRun`
   的模块,没有跟着改(T8b 正在别处并行开发,本卡按指挥官指示不碰 `src/lib/cryptoRecon*.ts`)。
   现状影响:取数层自己的 `ReconRun`(`dimension = CHAIN:<network>`)如实反映用了哪个数据源;D01
   自己另写的 `ReconRun`(`dimension = D01:<network>`)那一份 `sourceKind` 字段不代表这一轮勾对
   实际读的取数结论来自同源还是第三方——两个维度不是同一行,读代码/读库时不要搞混。
6. **一个真 bug,主网实测跑出来的**:`chainEvidenceTronScan.ts` 原打算给 TronScan 请求带
   `&confirm=true`(以为与同源 `only_confirmed=true` 同一口径),真实 key 下实测发现 TronScan 把这个
   参数理解成"只要它自己 `confirmed` 字段字面为 true"——而刚上链、真实成功的转账在 TronScan 自己的
   入库延迟里长期是 `confirmed:false`,带这个参数会把几乎所有新转账过滤掉。已去掉这个参数,详见
   `verify/t7b/主网实测.md`。
7. **执行结果过滤(2026-09-27 第二轮补)**:同源 TronGrid 走事件接口,失败/回滚的交易结构性不会出现;
   TronScan 这个端点走交易列表接口,不受这条保证约束,`fetchTronScanTransfersForAddress` 因此按
   `contractRet` 字段过滤——不等于 `SUCCESS` 的行跳过(不写观测),这个字段缺失则整个地址判「翻页
   未完」(不默认当成功,与「④清单外代币」一节里"缺 `tokenInfo` 子字段不顶替"同一条纪律)。
   "刚上链尚未固化"不需要另开一道缓冲——`chainEvidenceSpec.ts` 的 `FULLY_SYNCED_BUFFER_MS`(1 小时)
   经共享的 `headAt` 已经同时管着同源与第三方两条判定分支。实测依据与字段取值见
   `verify/t7b/字段对照表.md` §5。
8. **限频未经对方文档验证的假设**:`src/lib/tronScanRate.ts` 的节流间隔默认值(env `TRONSCAN_MIN_GAP_MS`,不配 = 1200ms,T7d 起可配)
   照抄同源 TronGrid 的值,不是从 TronScan 官方文档来的(`docs.tronscan.org` 当时对本仓库的抓取工具
   返回 403,拿不到);理由与风险边界见 `verify/t7b/字段对照表.md` §3。

### EVM 第三方独立取数(Etherscan V2)(2026-09-27,T7b 第②段,D-523)

Ethereum / Arbitrum One / Arbitrum Sepolia 三条链共用**一把** Etherscan V2 多链 key(`chainid` 区分链:
1 / 42161 / 421614,`chainEvidenceEtherscanSpec.ts#ETHERSCAN_CHAIN_IDS`)。规则与上一节 TRON 相同的部分不再重复
(key 优先级、只有真失败才回落、预算独立、已写观测不撤销),只写 EVM 不同的地方:

1. **key**:资金托管页「Etherscan API Key」→ `custody.etherscanApiKey`(`secretBox` 加密、只写不读、审计只记
   `{ set }`);平台兜底 env `ETHERSCAN_API_KEY`;解析仍是 `custody.ts#tenantEtherscanApiKey` 这一份。
2. **选源与回落**(`chainEvidenceEvm.ts#runEvmChainEvidenceForTenantNetwork`):窗口换算出的块闭区间、链头、
   确认数**先由同源节点算一次、两源共用**(两源必须扫逐块相同的区间,边界块才不会一边有一边没有);然后
   有 key 且已实现 → 逐地址打 Etherscan(独立预算 `EVM_CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET`,默认 400;
   每个 key 一个进程内间隔闸,env `ETHERSCAN_MIN_GAP_MS`,不配 = 400ms,文档 Free 档 3 次/秒;T7d 起可配)。**真失败**(HTTP 错 / 限频 / 对方返回了与查询
   无关的行 = 过滤没生效 / 单块仍撞条数上限)→ 本轮落到原同源代码(一字未改)重取,`sourceKind` 写同源;
   预算用尽、确认数不足都**不**回落(结论仍是第三方的「核不了」)。第三方来源健康(`<网络>:THIRD_PARTY`)
   **一轮只记一次**(与第①段逐地址记不同:逐个记时后一个地址的成功会把前一个的失败覆盖掉,页面就看不到
   "第三方失败、回落了同源")。
3. **用 `logs/getLogs`,不用 `account/tokentx`**:后者不返回 `logIndex`,拼不出同源的 `factKey`、也给不出同样的
   `raw`。`getLogs` 按 topic 过滤、不带合约地址,收付两向各一次,一次拿到这个地址全部代币的 Transfer 日志;
   逐字段映射成同源 `{ transactionHash, logIndex, from, to, value, blockNumber, token }`(`token` 取本地代币配置
   的符号,与同源同一来源)。怪癖:Etherscan 把 `logIndex = 0` 编成 `"0x"`,按 0 解析。
4. **撞条数上限按块对半切**:每次 `page=1&offset=1000`,返回满 1000 行或对方报查询超时 → 块闭区间 `[a,b]` 切成
   `[a,m]`+`[m+1,b]`(实测两端都闭,不漏不重);切到单块仍满 → 这个地址核不了(按真失败回落同源)。不翻页:
   翻页依赖对方排序稳定。
5. **执行结果**:不需要过滤字段——失败交易的日志随状态回滚,任何日志查询都拿不到(同源 `eth_getLogs` 同一条
   结构性保证;实测 4 笔 `isError=1` 的转账在 `getLogs` 里 0 行)。
6. **清单外代币**:清单外合约的 ERC-20 转账写观测,`token` = 合约地址(checksum)+ `outsideTokenList: true`;
   清单外合约的 ERC-721 Transfer(4 个 topic)不是一笔金额,不收。**谁来读**:同第①段——取数层只写,判定与
   建单归后续卡;D01 勾对今天按配置代币口径读观测,不区分这个标记。〔2026-09-29 T8g:D01 已按合约剔除清单外代币,见 D01 节。〕
7. **key 在查询参数里**:任何要落库 / 打印的文本先经 `chainEvidenceEtherscanSpec.ts#redactEtherscanSecret`
   (去 `apikey=` 值 + 整段替换 key 原文),**先脱敏后截断**(反过来 key 被切开时前半截会漏);请求 URL 从不进
   任何返回值。
8. **主网实测**(只读):Ethereum 国库地址 2 笔、Arbitrum One 充值地址 1 笔,两源 factKey 集合相同、raw 逐字节
   一致;补充两个公开高频地址各一天——Ethereum 16,490 笔、Arbitrum One 43,132 笔,同样零差异(后者全靠对半切
   取全)。详见 `verify/t7b/主网实测.md` 第②段。
9. ~~**已知口子不变**:D01(`cryptoRecon.ts`)自己那行 `ReconRun.sourceKind` 仍写死同源,T8c 修(同上一节第 5 条)。~~ 已由 T8c 修(2026-09-28)。
10. **测试辅助导出 `_resetEtherscanThrottleForTest` 已删**(T8c,D-535 c):全仓没有调用方。

### EVM 同源取数(2026-09-27,T7e,D-494)

EVM(Ethereum / Arbitrum One / Arbitrum Sepolia)没有「按地址查转账」的接口,取法与 TRON 完全不同,单独一份 IO 层 `src/lib/chainEvidenceEvm.ts` + 中立文件 `src/lib/evmBlockTime.ts`;必扫集/轮转/地址集连续性/「取全了」的判定纯层(`chainEvidenceSpec.ts`)与 TRON **共用同一套**,EVM 三条链共用同一份地址表(`DepositAddress.family = 'EVM'`,与 TRON/NILE 共用一份地址表同一个道理)。

1. **日窗 → 区块区间**:按区块时间戳二分找块,算法在 `src/lib/evmBlockTime.ts`(`firstBlockAtOrAfter`)——这段逻辑原来长在出款探针 `payoutProbe.ts` 里,现在抽到这个不带 `server-only`、不 import 任何 `payout*.ts`/扫链文件的中立文件,`payoutProbe.ts` 改为从这里 import,**算法与调用方式逐字不变**(`test/evmBlockTime.test.ts` 纯层单测覆盖:目标时间正好落在某块 / 落在两块之间 / 早于回看窗口 / 晚于链头四格,以及"取不到时间戳"两格 fail-closed)。取数层不许 import `payoutProbe.ts`(独立性边界的一部分,`test/reconExceptionImportGuard.test.ts` 钉着),所以只能靠这个中立文件复用,不许复制一份。
2. **`eth_getLogs` 按区块区间查 Transfer 事件**:地址放进 topic 过滤——收(地址在 `to`,topic2)、付(地址在 `from`,topic1)**两向都要查**(与 TRON 的"不带 `only_to`"同一条纪律:漏了付方向会把"我们自己付出去的钱"当成从没发生过)。每组最多 200 个地址(`chainEvidenceSpec.groupEvmAddresses`,与扫链 `chainWatcher.ts` 的 `TOPIC_CHUNK` 同一个数,各自独立登记不建耦合)。`factKey = 交易哈希:logIndex`——EVM 日志天然带 `logIndex`,不像 TRON 那样需要退化拼接键。
3. **区块区间切片(`chainEvidenceSpec.nextEvmSliceStep`)**:默认 `DEFAULT_EVM_SLICE_BLOCKS = 2000` 块一段;节点报错(区间过大/结果过多)就对半重试**同一段起点**(不推进游标);切到 1 块仍报错 → 这个窗口「核不了」并写明具体区间(`区块区间 X-Y 核不了(…)`)。一段成功后段大小恢复默认,不许一次报错传染成后面所有段都用小段。
4. **确认数(D-494③,「取全了」在 T7a 四条判据之外新加的一条)**:窗口终点对应的块,链头此刻有没有给它攒够所需确认数(`networkSpec.ts` 登记:Ethereum 12、Arbitrum 20、Arbitrum Sepolia 3)。不够 → 「核不了(节点未追上(确认数不足))」,即便地址都翻完了也不算「取全了」——块可能还会被重组。判定纯层 `chainEvidenceSpec.windowVerdictEvm`(在 `windowVerdict` 的四条之外先判这一条)。
5. **Arbitrum 两种切法(D-494⑤,两种都实现、都保留,可切换)**:
   - **① 地址 topic 过滤(段自适应)**——上面 2、3 两点描述的做法,调用次数随地址分组数与方向数线性增长。
   - **② 按合约全量拉取 + 本地按地址过滤**——`topics` 只给事件签名(不限 `from`/`to`),一次调用拉回整段区块内该合约的**全部** Transfer,本地按 `toScan` 地址集过滤两向。调用次数与地址数无关,但单次返回的数据量与该代币在链上的整体活跃度成正比。
   - **实测结论**(`docs/campaigns/2026-09-02-对账优化/verify/t07e/实测记录.md`):对 Arbitrum One 主网同一个 2,000 块窗口,②在 USDC 合约上一次调用即拉回 4,552 条日志(约 2.8MB,约 2 秒);①对同一窗口、几个地址的 topic 过滤查询在 1 秒内返回、响应体只有几十字节。**默认选①(地址 topic 过滤)**——多数租户的充值地址规模远小于让②在调用次数上占优的量级,而②在热门代币上的数据量对任何规模都不友好。②保留为可选策略(`ARBITRUM_SLICE_STRATEGY=FULL_CONTRACT_SCAN` 切换),不删——两种切法在同一份数据上产出等价的存证集合(`scripts/e2e-chain-evidence-evm.ts` 行为⑬ 锁住)。Ethereum 块密度低(一天约 7,200 块),没有这个矛盾,固定用①。
6. **请求预算(D-494⑥,接受的风险)**:EVM 同源没有现成的节流闸(扫链也没有)。独立预算 `EVM_CHAIN_EVIDENCE_REQUEST_BUDGET`(默认 400,不与 TRON 的 `CHAIN_EVIDENCE_REQUEST_BUDGET` 共享;读取与校验见「预算与第三方请求间隔的来源」)给取数层设每轮请求预算,用完即停,没扫到的地址计入覆盖率缺口(「核不了(覆盖 N%)」),不新建节流闸。
7. **代币清单只从 `networkSpec.ts` 读**:Ethereum 三个(USDT/USDC/DAI)、Arbitrum 一个(USDC)。清单外代币(错币检测)归 T7b 的第三方模式,不在本卡范围。
8. **与扫链的独立性边界**(同 T7a):`chainEvidenceEvm.ts` 同样禁止 import `chainWatcher.ts`,只 import 读配置的函数;禁止 import `payoutProbe.ts`(靠 `evmBlockTime.ts` 复用二分找块逻辑,不复制一份)。

**明确不做**(留给后续任务):以太坊/Arbitrum 的三方数据源取数(Etherscan 多线,T7b);实际的勾对/差错比较逻辑(T8);按余额不符结果动态扩大必扫集(D04,需要 T8 先产出信号);冻结/黑名单地址检查;健康展示页面;新建 EVM 专属节流闸。


## 加密充值链上勾对(D01)与三方闭合(D20)· 批量熔断(2026-09-27,战役「对账优化」T8a 第②段,PRD `docs/prd/2026-09-22-reconciliation-system.md` §3.9)

在 T7a/T7e 落的"链上独立取数"存证之上,第一次把它拿来跟我方 `DepositOrder`/`JournalEntry` 真的比对,判出"对不上"就建差错单——**这一层同样不写分录、不改余额**,只判定 + 建单,红线与守卫与差错台其余部分完全一样(`test/reconExceptionImportGuard.test.ts` 扫描面已把 `cryptoReconSpec.ts`/`cryptoRecon.ts` 加进去)。判定纯层 `src/lib/cryptoReconSpec.ts`(无 IO)+ IO 层 `src/lib/cryptoRecon.ts`(`server-only`),新增定时任务 `crypto-recon-d01`(每小时一轮,登记在 `jobAreas.ts` 的「账本与对账」域)。

1. **维度拼法两套,别混**:`ReconRun.dimension`/`ReconCircuitBreak.dimension` 用 `D01:<network>`(与取数层 `CHAIN:<network>` 同一惯例,网络各自独立核、独立熔断);`ReconException.dimension` 建单时按细类分别写死 `'D01'`(链上勾对各细类)或 `'D20'`(账本闭合缺失)——`KIND_REGISTRY` 按**精确字符串**匹配维度列表,`ledger_link_missing` 只登记给 `'D20'`,建单时按细类分派维度不能整批写一个值(合入前撞过一次:`ReconExceptionError: 细类「ledger_link_missing」不适用于维度 D01`)。网络区分靠 `chainRef`(txHash)与 `dedupeKey` 里的网络段,不靠 `ReconException.dimension`。
2. **判定顺序**(`runD01ForTenantNetwork`,一次跑一个"租户 × 网络 × 窗口"):
   - **前置闸**:取数层这个窗口没结论、或结论本身"核不了"(`unresolvableCount>0`)→ 本轮直接判"核不了",不往下判(判定不能比它依赖的取数结论更"确定")。
   - **灰尘**:折合不足 1 美分的转账(`isDustUsdCentsAbs`)——忽略,不建单、不计入任何一个计数桶,只计"已忽略灰尘"。
   - **`to` 地址分类**(`classifyTransfer`):`DEPOSIT_ADDRESS`(本租户充值地址,`@@unique([family, address])` 全局唯一)→ 走下面订单勾对;`TREASURY_INFLOW`(租户配置的国库地址)→ 查有没有对应 `SweepRecord`(归集记录,按 租户 · 网络 · 哈希 · 代币合约 查;**合约用 `sweepVerifySpec.anchorTokenContract` 归一 —— EVM 小写、TRON 原样**,与 D03 反向段、归集记录的两条生产写入路径同一份函数。勘误 2026-09-28,T8e 修,D-546 (a):原写一律转小写,TRON base58 大小写敏感,永远查不到,每一笔正常 TRON 归集都会被判不明来款),对不上建 `unidentified_inflow`;两者都不是 → `OTHER`,本卡不管(转出与"不明来源转出"留 T8b/D02·D03)。
   - **清单外代币一律忽略**(2026-09-29,T8g,PO D-616「用户转错了就转错了,系统不用管」):分类为充值地址 / 国库的观测,**在对单之前**按**合约地址**比对这条链的登记代币清单(判据 `cryptoReconSpec.tokenListingOf`,**与客服代建单共用这一份**;合约归一用 `payoutChainCheck.addrKey`,不按符号 —— 同名假 USDT 也是清单外)。清单外的:不对单、不计应核 / 核不了、不建任何差错单、不进熔断候选,零值的同样跳过;只计一个「本轮忽略的清单外转账笔数」进 run 摘要(`CryptoReconD01RunResult.outsideTokenIgnored` · 定时任务摘要 D01 条目上的同名字段 + 顶层合计(排在 `entries` 之前,落 `SystemState` 截到 2000 字时留得住)· 日志行「已忽略清单外代币 N 笔」),不上页面、不告警。合约从哪来:TRON 取 `token_info.address`;EVM 清单内的行取数层只写符号 → 按符号回查登记表拿回合约,清单外的行取数层把合约地址写在 `token` 里;两样都拿不到 → 判「不知道」,**不当清单外跳过**,仍按原路记核不了。修的是三处误判:TRON 充值地址收到清单外代币被判 `ours_missing` 严重并按 1 币 = 1 美元折算 · EVM 精度取不到整轮核不了 · 国库收到被判 `unidentified_inflow`。同时**国库收到零值转账**(投毒转账常见形态)不再建不明来款,计「已忽略灰尘」。同源模式与主网币本来就看不见清单外代币,不受影响;`wrong_token` 细类登记保留、不再有建单方。
   - **充值地址匹配**(`matchObservationAgainstOrders`):观测**带**事件序号(EVM)时优先按 `txHash:logIndex` 精确匹配,没有才退化成 `txHash:address:receivedBaseUnits`(只比我方序号为空的人工入账单,三者都一样才算命中,命中 >1 条判 `field_diff`)。〔勘误 2026-09-29,T8h-1,D-621 / D-623:原写「TronGrid 没给事件序号的退化成 `txHash:address:receivedBaseUnits`」—— 那条退化键只接**我方单序号也为空**的单,而真实 TronGrid / TronScan 响应**根本没有事件序号**(观测 `logIndex` 恒为空)、我方入账写入点把缺失序号记成 0(`event_index ?? 0`)、出款序号取日志下标 —— 结果**每一笔 TRON 已入账充值都被判 `ours_missing`(严重)、每一笔已确认 TRON 出款都被判 `unregistered_outflow`(严重),自愈也按「序号为空」找订单、永远关不掉**;测试桩都自带了 `event_index`,把它掩盖了。〕现在观测**没有**事件序号时按「**交易号 + 收款地址 + 代币合约**」唯一匹配(`cryptoReconSpec.matchByTxAddressContract`,不再要求我方单序号为空;合约两边都过 `addrKey`,任一侧取不到合约就不算命中、不猜),配上之后照常比金额(不符 → `amount_diff`,不再落「我方漏单」),命中 >1 张我方单 → 「退化键多命中」。**一张我方单只配一次**:同一交易、同一收款地址、同一合约有多笔转账而我方只有一张单时(TRON 入账幂等键是「交易号:0」,同一交易的第二笔会被入账层吞掉 —— T8i 摸底),单只配给**金额相等**的那笔(都不等按事实键字典序),其余判 `ours_missing` —— 那正是被吞的钱,对账是目前唯一能暴露它的地方;选 `ours_missing` 而不是「退化键多命中」,是因为后者是一般单、而这里是真有一笔链上转入没有入账。**D01 对单 · D02 出款配对 · 自愈回查三处共用这一份匹配函数**;观测带序号时三处行为不变。不做:逐笔反查事件序号(耗预算、改事实键)· 把我方单序号改成空(破坏入账幂等)。存量:已入账且账本闭合的 TRON「我方漏单」误报单由自愈关掉(见 D01 自愈);D02 的 TRON 误报单与转出侧清单外误报单**不自动关**(D-621 ③)。命中后按 `belowMinPlaceholder`(below_min 占位单直接判一致)→ 状态 `CONFIRMING`(待判,不判"对不上")→ 地址不符 / 金额不符 三档细判;没命中 → `ours_missing`(链上有、我方订单没有)。
   - **我方有单、这一轮窗口链上没看到**(`verdictForUnmatchedOrder`):订单在 `CONFIRMING` → 直接判"待判",不点查、不建单;`CREATED`/`CREDITED` 且带 `txHash` → 点查(见下条)三态判;没有 `txHash`(理论不该出现,防御格)→ "核不了"。
   - **点查兜底**(`pointQuery`,可注入,默认 TRON 打 `gettransactioninfobyid`/EVM 打 `eth_getTransactionReceipt`):**查不了 ≠ 没找到**(与出款存疑探针同一条纪律)——查到且金额相等 → 一致;查到但不等/没查到 → `theirs_missing`;查询本身失败(节点不可达等)→ "核不了",绝不误判成一致或建单。
   - **D20 账本闭合**(单独一段,扫全部 `CREDITED` 单,不管这一轮观测到没有):加密充值有**两条入账路**,幂等键格式各不同 —— `confirmCryptoDeposit`(人工确认 / 支付回调)→ `deposit:credit:<orderId>`;`creditCryptoTransfer`(扫链自动入账 / 充值重扫 / 人工补记链上转账)→ `deposit:chain:<channel>:<txHash>:<logIndex>`。D20 按 `idempotencyKey in [两个键]` 精确查(不按金额+时间模糊找):0 条 / 恰好 1 条但金额不等 / >1 条(两条入账路都留了痕,双重入账风险)都判 `ledger_link_missing`(维度 `D20`),三种成因写进 `theirsSnapshot.reason`(`no_journal`/`amount_mismatch`/`multiple_matches`)供运营看,严重度都是 CRITICAL 不降级(D-510:此前只查第一种键格式,凡是走 `confirmCryptoDeposit` 入账的单子会被整批误报)。
3. **批量熔断**(PRD §3.9,`circuitBreakerVerdict`):一轮里**新建**(不含复现)候选 **> 100** 张 → 整轮熔断——本轮建单 **0** 张,`ReconRun` 结论覆盖成"核不了(疑似批量异常)",落一行 `ReconCircuitBreak`(`OPEN`),严重告警两条各触发一次:T14 站内信(发本租户持 `recon.manage` 的操作员)+ ops webhook(`opsAlertFn`,可注入,默认 `fireAlert`)。**只在新触发那一刻告警**——同一个熔断窗口(`tenantId,dimension,windowDate` 已有 `OPEN` 记录)再跑,仍判"核不了"但不重复落行、不重复告警。阈值两侧都不对称:恰好 100 张**不**熔断(全部正常建单),101 张才熔断——判定常量 `CIRCUIT_BREAKER_THRESHOLD=100`,`>` 不是 `>=`。熔断记录目前只写不读(处置入口留给第③段的差错台横幅)。
4. **幂等与隔离**:建单一律走既有 `openOrRecur`(按 `dedupeKey` 去重,复现只加 `seenCount`),本卡不新增建单机制;`ReconRun` 本身**不做幂等短路**——每次调用都追加一行(与 `chainEvidence.ts` 单窗口函数同一形状),幂等短路只在 `runCryptoReconSweep`(调度器批量入口)按"这个窗口已有 D01 结论"跳过。`runCryptoReconSweep` 接受 `onlyTenantIds`(L-189,给 E2E/回补脚本用,避开共享测试库其它租户)。
5. **不确定假设,标出来让人核实**:TronGrid TRC20 转账接口的响应里代币信息字段(`token_info.{symbol,address,decimals}`)是否总是存在,本卡按"存在"实现、缺失时防御性判"核不了"(不崩、不误判),**没有拿真实 TronGrid 响应验证过**——上线前建议拿一条真实响应核对一遍。

**明确不做**(留给第③段/后续任务):运营侧入口(差错台熔断横幅、手动重跑某窗口)、自愈规则(本卡新增的细类都不标 `selfHealable`)、转出与"不明来源转出"(D02/D03,留 T8b)、锚定重组场景(`reorg`,取数层与本卡都未处理这一档)。

文件:`src/lib/cryptoReconSpec.ts`(判定纯层)、`src/lib/cryptoRecon.ts`(IO 层)、`src/lib/reconRuleRegistry.ts`(新增 `D01` 登记)、`src/lib/scheduler.ts`/`jobAreas.ts`/`cronDegraded.ts`/`cronDegradedOwner.ts`(新任务 `crypto-recon-d01` 四处协同登记)。E2E `scripts/e2e-crypto-recon-d01.ts`,验证记录 `docs/campaigns/2026-09-02-对账优化/verify/t8a/`。

## 不明来款:补金额 · 堵「一人确认无需处理」· 挂账 · 认领给玩家(2026-09-28,战役「对账优化」T12a,台账 D-583 / D-586 / D-587 / D-588,PRD `docs/prd/2026-09-22-reconciliation-system.md` §4.6.1)

国库 / 出款地址收到、配不上归集记录的外部转入(D01 `TREASURY_INFLOW` 那一支)建 `unidentified_inflow` 单。T12a 之前这类单**不写金额**,差额为空被当成 0,一个人就能「确认无需处理」把一笔真实到账的钱从报表上关掉(D-583)。本节是这一类单从建单到处置的全链路;**差错体系仍不动钱** —— 认领入账走人工入账入口,编排放在差错体系之外。

1. **补金额(建单)**:`cryptoRecon.ts` 不明来款那一支按链上事实写 `diffMinor`(代币最小单位)· `diffUnit`(代币符号)· `diffUsdCents`(`cryptoReconSpec.unidentifiedInflowDiff`,精度取不到时美元分留空并在 `oursSnapshot.usdUnavailable` 写原因);`theirsSnapshot` 多带 `network`(旧单从事实键回推)。严重度按美元分对门槛升级:**门槛 = 人工入账单笔上限**(`deposit.manualCreditMaxUsd`,配 0 = 不按金额升级),≥ 门槛 → 严重。**存量已关闭、当初没金额的单不因补金额重开**(`keepClosedStockInflowClosed`:已关闭 / 已自愈且差额为空 → 这一轮跳过)。
2. **堵漏(关单)**:关闭原因登记表加 `notForKinds`,「确认无需处理」与「不明来款 · 已原路退回」(一期不做退回,见本节末)对 `unidentified_inflow` / `wrong_token` **按细类禁用**(不看差额 —— 存量没金额的单同样堵住),页面下拉不列、服务端 `validateCloseInput` 拒绝并说明「这是一笔真实到账的钱……认领给玩家 / 先挂账 / 确认不追回」。「确认不追回」照旧可选、按 T30 复核门槛进复核;没金额的老单选它会被拒,提示改走认领 / 挂账(不再指去已禁用的「确认无需处理」)。
3. **挂账**(`reconExceptions.setExceptionParked`,接口 `POST …/exceptions/[id]/park`,权限 `recon.manage`):只打 `parkedSince` 标记,**不改状态、账龄照算**;只许不明来款、只许待处理 / 处理中、原因必填;条件更新(状态 + 版本 + 挂账标记)防并发,同事务写时间线 + 审计 `recon.exception.parked` / `unparked`。判定纯函数 `reconExceptionSpec.parkRefusal`。
4. **满 90 天**(`reconExceptionEscalate.promoteStaleParkedExceptions`,跑在既有升级巡检里,不新增定时任务):挂账满 `PARKED_ESCALATE_DAYS = 90` 天的普通单升严重,同事务补写时间线 + 审计 `recon.exception.park_escalated`(条件更新命中才写,重跑不重复);之后进「新严重单」通知通道。**升严重之后照常认领 / 确认不追回,规则与 90 天前完全一样**(D-586)。
5. **挂着账也能直接处置**:认领成功或「确认不追回」关单时,`applyClose` 在**同一事务**清掉 `parkedSince`,时间线写「已处置……挂账标记随之清除」,关单审计带 `parkedClearedFrom`(D-588)。
6. **认领给玩家**(接口 `GET|POST …/exceptions/[id]/claim-inflow`,权限 `recon.manage`):
   - **运营只选「给谁」和「为什么」**;链、哈希、日志位、代币、金额一律取自差错单链上快照(`reconExceptionInflowSpec.inflowClaimFactsOf`,缺日志位 / 代币 / 精度 / 金额 / 收款地址任一项 → 拒绝并说明)。请求里夹带的金额 / 哈希不解析。
   - **按快照里的代币入账**(不是这条链的出款币):代币按符号查登记表,精度与合约都要和快照一致,否则拒绝。
   - **选玩家只搜本租户**(`reconExceptionInflow.searchClaimablePlayers`):完整 10 位编号精确查,否则按用户名 / 昵称 / Telegram 模糊查,最多列 20 个。**玩家表没有手机号列**,联系方式用 Telegram 代替。执行时再按本租户查一次玩家。
   - **闸**(D-586):美元金额 ≤ 人工入账单笔上限(执行那一刻读)→ 跟租户审批总开关走(关 = 提交即入账);**> 上限 → 不拒绝、一律强制审批**(审批内核 `requireApproval` 的 `force` 标志,不读总开关,人数下限 1),提交人不能自批;上限配 0 = 不限、一律跟总开关。审批动作 `recon.inflowClaim`(批准权限 `approvals.review`,人数默认跟 `deposit.manualCredit`),同一哈希同时只能有一张在途申请(去重对象 = 交易哈希)。**批的是内容**:执行时把提交那一刻的金额 / 代币 / 哈希与单上快照再比一次,变了 → 作废。
   - **入账**(`manualDepositRun.runInflowClaimCredit`,人工入账第三种来源 `unidentified_claim`):在「按哈希」的锁下建一张待付款的加密订单(`metadata.source = unidentified_claim`、`claimExceptionId`;全平台入过这个哈希 → 拒;本租户 10 分钟内有一张在途认领单 → 拒,过期的落 FAILED 再接手)→ 走 `confirmCryptoDeposit`(分录幂等键 `deposit:credit:<订单号>`,D20 已登记格式;入账事务内再按订单状态 + 哈希锁复核一次)→ 挂 `manual_credit` 风控标记(来源「不明来款认领」)。入账失败的那张待付款单落 FAILED 并写原因。**这笔对玩家就是一笔普通加密充值**(会触发首充等 `deposit.credited` 事件;玩家充值记录里不出现「不明来款」字样,地址显示的是平台收款地址)。
   - **关单**(`reconExceptions.attachClaimOrderAndClose`,编排在 `inflowClaimRun.executeInflowClaim`):同一事务写回订单号、核对「已补入账」凭据(订单已入账、哈希与单上链上引用一致)后以「已补入账」关闭。**关单失败不吞**:钱已入账而关单失败时,单子转「处理中」(由提交人认领)、时间线与审计 `recon.exception.inflow_claim_close_failed` 各一条,接口返回 `closed=false` 与原因;对同一位玩家重试只补关单、不入第二次(按 `claimExceptionId` 找到已入账订单即走恢复路径);换一位玩家重试被拒。
7. **给 T15 的只读汇总**:`reconExceptionInflow.unidentifiedInflowSummary(tenantIds)` —— 未关闭的加密不明来款单按「租户 × 网络 × 代币」合计张数 / 最小单位 / 美元分,挂账单单列,没金额的存量单单独计数(不当 0)。口径只在纯层 `summarizeUnidentifiedInflows` 一份。

**已知遗留**:认领入账后,下一轮 D01 仍会把这笔国库转入记为「不一致」计数(对应的差错单已关闭,只 `seenCount + 1`、不重开);认领订单本身在 D01 / D20 里判一致。要让这笔转入在 D01 也算一致,得改国库转入那一支的判定(本卡只改建单那一处,未做)。

**明确不做**:原路退回(不放按钮、不写退回接缝,D-588)。关闭原因里 T3 登记的「不明来款 · 已原路退回」是**证据型、且没有凭据来源**,原先选了一律被拒、是个走不通的选项;T12a 起它对不明来款 / 错币**按细类禁用**(`notForKindsBecause: 'phase1_no_refund'`):下拉不列,服务端拒绝并提示「一期不做原路退回,请认领给玩家 / 挂账 / 确认不追回」;登记项本身保留给二期· 法币不明来款的认领(法币无主行走 `suspense`)。

文件:`src/lib/reconExceptionInflowSpec.ts`(纯层)· `src/lib/reconExceptionInflow.ts`(只读查询)· `src/lib/inflowClaim.ts`(提交 + 闸)· `src/lib/inflowClaimRun.ts`(入账 + 关单编排)· `src/lib/manualDepositRun.ts`(执行层)· `src/lib/reconExceptions.ts`(挂账 / 关单)· `src/lib/reconExceptionEscalate.ts`(90 天)· 页面 `src/app/admin/reconciliation/exceptions/InflowDisposal.tsx`。E2E `scripts/e2e-recon-unidentified-inflow.ts`,验证记录 `docs/campaigns/2026-09-02-对账优化/verify/t12a/`。

## 熔断记录的运营入口:横幅放行/重跑 · D01 自愈判据(2026-09-27,战役「对账优化」T8a 第③段,PRD `docs/prd/2026-09-22-reconciliation-system.md` §3.9)

上一节的批量熔断此前"只写不读"——记录落库后运营无处处理。本段补上处理入口,并把 D01 的系统自愈判据(此前只有登记表、没有判据)真正接上。

1. **横幅**(`CircuitBreakBanner.tsx`,差错台列表页顶部):有 `OPEN` 熔断记录就显示,一条记录一行,不占位置(无记录时不渲染);展示文案与按钮取自 `CIRCUIT_BREAK_DIMENSION_LABELS`(`reconCircuitBreakSpec.ts`,当前登记 `D01→充值勾对`/`D02→出款核对`/`D03→归集核对`),**不写死 D01**——将来 T8b 接入 D02/D03 时横幅不用改代码。「放行」「重跑」各带二次确认弹窗(候选数 / 门槛数回显,危险色确认按钮)。
2. **接口**(`api/admin/reconciliation/circuit-breaks/route.ts`,`adminScope('recon.manage', { tenantOnly: true })` 同时挡 GET/POST):GET 按当前租户列 `OPEN` 记录(与横幅同一份查询条件,不另算一遍);POST 收 `{id, action}`,`action='release'` 立即逐笔建单(不再看门槛),`action='rerun'` 先让取数层重新跑一遍这个窗口再重新判定。
3. **维度前缀 → 判定函数登记表**(`reconCircuitBreakActions.ts` 的 `RELEASE_FNS`/`RERUN_FNS`,T8b 前向兼容设计):按 `dimension` 的前缀(`D01`/`D02:TRON` 这类都归到 `D02`)查表分派,**本段只登记 D01**;未登记的维度(如 D02/D03)点按钮会拿到接口的明确拒绝文案("这个维度还没有接入放行/重跑"),**记录状态不变、不假装成功**——E2E 已加一条 `D02:TRON` 的 OPEN 记录验证这条拒绝路径(GET 能列出、POST 明确拒绝)。
4. **原子占用**:`decideCircuitBreak` 用 `updateMany({ where: { id, tenantId, status: 'OPEN' }, data: {...} })`,`claimed.count === 0` 即抛 `ReconCircuitBreakConflictError`("这条熔断记录已被处理过(放行或重跑),不能重复操作")——两次并发点击(或重试)只有一次能真的建单,第二次拿到的是"已处理过"而不是静默重复建单。证伪:临时去掉这行判断,复现"双击 = 建两遍单"的红,证据见 `verify/t8a/falsify-f1-double-click.log`。
5. **D01 自愈判据**(`reconExceptionSelfHealSpec.ts` 的 `NEVER_SELF_HEAL_DIMENSIONS` 黑名单 + `reconExceptionEscalate.ts` 的服务层路由,两道闸独立、互不替代):

   | 细类 | D01 | 其余维度(D02/D03/D05...) |
   |---|---|---|
   | `ours_missing`(链上有、我方没订单——按 txHash 反查订单 + D20 闭合;快照没有事件序号(TRON)时按「交易号 + 收款地址 + 代币合约」反查,与 D01 对单同一份 `matchByTxAddressContract`,同交易别的无序号观测作竞争者、一张单只配一次 —— `cryptoRecon.orderIdForNoIndexSnapshot`,T8h-1;此前按「序号为空」找订单,TRON 误报单永远关不掉) | 可自愈:点查链上事实,金额相等 → 愈;查不到/不等 → 受阻 | 不许自愈(D05 黑名单;T10a 起复核建的 `D05:recheck:` 单例外,见「法币逐笔复核」一节) |
   | `theirs_missing`(我方有订单、链上这一轮没看到——点查) | 可自愈:同上,`pointQuery` 可注入(镜像 `runD01ForTenantNetwork` 的 `opts.pointQuery`) | **不许自愈**(D02/D03/D05 黑名单,D03 是本次证伪的靶子——归集这一类"我方有记录、链上核不到"的差异,系统不许自己猜一个了结) |

   `theirs_missing` 自愈路径新增可注入的 `pointQuery` 参数(`selfHealOpenExceptions({..., pointQuery?})` → `processOneSelfHeal` → `computeSelfHealVerdict` → `gatherTheirsMissingFacts`,不传时默认走真实链上查询),使其可在 E2E 里不依赖真实节点验证。证伪:临时把 D03 从黑名单里摘掉,新增单测直接给"本该愈"的事实(与 D01 会愈的那条用完全相同的 fact,唯一变量是 dimension),摘掉黑名单后这条测试会从 `no_resolver` 错判成 `heal`——证据见 `verify/t8a/falsify-f2-d03-exclusion.log`。

**明确不做**(留给 T8b/后续任务):D02(出款核对)/D03(归集核对)的判定函数与自愈判据本身(本段只做前向兼容的登记表与拒绝路径);`ours_missing`/`theirs_missing` 在 D01 之外的自愈实现。

文件:`src/app/admin/reconciliation/exceptions/CircuitBreakBanner.tsx`、`src/app/api/admin/reconciliation/circuit-breaks/route.ts`、`src/lib/reconCircuitBreakActions.ts`(IO 层)、`src/lib/reconCircuitBreakSpec.ts`(判定纯层)、`src/lib/reconExceptionSelfHealSpec.ts`(黑名单)、`src/lib/reconExceptionEscalate.ts`(自愈巡检接线)。E2E `scripts/e2e-crypto-recon-circuit.ts`(接口六项)、`scripts/e2e-recon-selfheal.ts`(自愈行为),实机验收记录 `docs/campaigns/2026-09-02-对账优化/verify/t8a/live-verify.md`。

## 加密出款正反向核对(D02)· 归集反向核对(D03)· 出款三方闭合(D20)(2026-09-27,战役「对账优化」T8b,PRD `docs/prd/2026-09-22-reconciliation-system.md` §3.2 · §3.3 · §3.0.3)

上一节(T8a)只判了「转进来的钱」。这一段判**从国库/出款钱包、从充值地址转出去的钱**——PRD 口径:出款/国库地址的每笔代币转出必须对上一张提现,或一条已登记地址之间的内部划转;**对不上 = 严重**(重复出款/私钥泄露/未登记的手工转账)。挂在 T8a 的同一个定时任务里,D01 判完接着判 D02、D03,不新开任务。**同一网络内 D01 / D02 / D03 各自独立短路**:某个维度这个窗口已有定时轮结论、或取数层还没有结论,只跳过这个维度自己,不连带跳过另外两个(勘误 2026-09-28,T8e 修,D-546 (c):D01 那一段原用 `continue`,D01 已有结论时同窗口的 D02 / D03 根本不执行 —— D02 / D03 某一轮出错或还没轮到、而 D01 已写了结论,之后每小时都被跳过,出款与归集的反向核对静默永久缺失)。

1. **地址归一化刻意换了一套**:D01 的 `classifyTransfer`/自带的 `normalizeAddress`(EVM 小写、TRON 原样 base58)只在 D01 内部用;D02/D03 的地址比较**一律走 `payoutChainCheck.addrKey`**(TRON 转 hex20、EVM 40 位十六进制不带 0x),与 `withdrawals.ts`/`payoutWatcher.ts` 判断「是不是本租户金库地址」同一套口径。两套归一化各自的消费方不交叉,不合并。
2. **D02 正反向共用一份匹配函数**(`cryptoReconSpec.pairOutflowFactsWithWithdrawals`,不写第二份):一次把「国库转出」观测集合与我方 `SENT`/`CONFIRMED` 提现集合配对——观测带事件序号(EVM)时:有 `payoutLogRef`(已 `confirmPayout`)的按 `(txHash, logIndex)` 精确配;仍 `SENT` 的按 `(txHash, 收款地址)` 退化配,唯一命中才算。观测**没有**事件序号(TRON 真实响应,T8h-1)时不管提现有没有 `payoutLogRef`,一律按「交易号 + 收款地址 + 代币合约」唯一匹配(与 D01 / 自愈回查同一份 `matchByTxAddressContract`,一张提现只配一条观测),此前每一笔已确认 TRON 出款都会被判 `unregistered_outflow`(见 D01 节勘误)。
   - **转出侧清单外代币与零值转出一律忽略**(2026-09-29,T8h-1,**PO 定 A**,D-623):国库转出分拣之后、配对之前,按合约剔除清单外代币(判据与 D01 同一份 `tokenListingOf`,合约取 `observedContractOf` —— **不许用** `tokenContractKey`,EVM 清单外那一行它是空的),零值转出(真 USDT 的零值 `transferFrom` = 地址投毒)一并跳过;不配对、不计应核、不建单、不进熔断候选,分别计入 run 摘要的「已忽略清单外代币」/「已忽略灰尘」(`CryptoReconD02RunResult.outsideTokenIgnored` / `dustIgnored` · 定时任务摘要条目与顶层合计 · 日志)。此前任何人部署一个假合约发一条「从我方国库转出」的事件、或对真 USDT 发一笔零值转账,都会建一张 `unregistered_outflow` 严重单。清单内非零转出照旧判(伪造不了,要有余额或授权),配不上仍建单。D03 同一份判据(`outflowIgnoreReason`)。
   - **配对成功**:比收款地址 · 代币合约 · 净额原始单位(`fundsMath.payoutBaseUnits(netCents, decimals)`,`netCents` 取 `metadata.netCents` 优先、没有则 `amount`——与 `withdrawals.ts:806-807` 同一口径),容差 0,对不上按字段建 `amount_diff`/`field_diff`。
   - **我方有、本窗口观测没有**(仍是 `SENT`/`CONFIRMED`):按哈希点查(与 D01 共用 `defaultPointQuery`)。**⚠️ 勘误(D-521 第一轮退回修复,2026-09-27)**:原本想过给 EVM 分支的 `logIndex === null`(D02 的 `SENT` 提现常态就是还不知道 `logIndex`)加一条"在全部日志里找一条金额对得上的即可"的宽松匹配,**已废弃改回与 TRON 一致**——那条宽松匹配只比对金额、不比对收款地址/合约,同一笔交易里若恰好还有一条金额相同但收款人不同的转账(批量出款、找零不算罕见),会被误判成"找到了、金额相等",让一笔本该转人工的提现被错误自愈关单(错愈的风险比"恒判没找到"更糟)。现在 `logIndex === null` 时 TRON/EVM 都统一直接判「核不了」,不做任何值匹配猜测;`logIndex` 非空的既有分支一字不改。查到且相等 → 一致;没找到 → `theirs_missing`;查不了 → 核不了。`DISPUTED` 单不参与这一段(直接计入「核不了,走专门流程」,不比)。
   - **观测有、配不上任何提现**(D02 反向):收款方也是本租户另一个国库地址 → 一致(内部划转);「已审批的不明来款退回」(T12 的活)留一个明确判定分支、现在恒不命中;都不是 → `unregistered_outflow`(严重)。
3. **D20(出款三方闭合)**:与 D01 共用同一份判定纯函数 `verdictForLedgerLink`,IO 层新增提现侧的 `ledgerLinkCheckForWithdrawal`——提现只有一条入账路(`requestWithdrawal` 里 `postJournal`,幂等键 `withdraw:request:<id>`,申请那一刻就写了,不管后面走哪条路径到 `SENT`/`CONFIRMED` 都不会再产生第二条),不像充值侧有两条不同幂等键格式的入账路。只查 `CONFIRMED` 提现,0 条/多条/金额不等 → `ledger_link_missing`(维度 `D20`)。
4. **D03 反向**(充值地址转出):收款方是本租户国库地址 → 查 `SweepRecord`——**这里有一个动手前发现的口径坑,记进来免得下一个人踩**:`SweepRecord.tokenContract` 的真实存储格式**不是** `addrKey`,而是两条生产写入路径(`api/internal/sweep/route.ts` 签名器自报、`sweepVerify.ts` 链上补录)共用的 `sweepVerifySpec.anchorTokenContract`——EVM 小写**带** `0x`、TRON **原样不转小写**(TRON base58 大小写敏感)。D02/D03 地址比较一律走 `addrKey` 这条口径管的是地址(`from`/`to`),不管 `SweepRecord` 表本身已有的合约存储格式;查询这张表时必须用 `anchorTokenContract`,用 `addrKey` 会让这条查询在两条链族上都永远查不到真实归集记录,把"已归集、只是查询格式不对"误判成"未归集"。有记录 → 一致;没记录 → **待判,不建单**(补录是 `sweepVerify.ts` 的职责,本段不写第二份补录);收款方不是本租户已登记地址 → `unregistered_outflow`。D03 正向验真本身仍是 `sweepVerify.ts` 的职责,本段不碰。**转出侧清单外代币与零值转出一律忽略**(T8h-1,PO 定 A,D-623):分拣出「充值地址转出」之后、计应核之前,与 D02 同一份判据(`outflowIgnoreReason`)剔除清单外代币与零值转出,计入 run 摘要(`outsideTokenIgnored` / `dustIgnored`),不建单;清单内非零转出照旧判。
   **D03 两半怎么分工**(合入清单第 6 条,两套并存必须写清楚):正向验真 + 补录在 `sweepVerify.ts`(挂每日偿付轮);反向去向在本段 `cryptoRecon.ts`(挂每小时加密对账定时任务)。**共用的口径**只有一条——「本租户已登记地址 = `payoutChainCheck.treasuryKeys`」,不许各写一份。**刻意不同**的是触发频率(每日 vs 每小时)。**收敛条件**:反向判"待补录、不建单"的单子如果拖过 T+1 仍没等到 `sweepVerify.ts` 补录,由 T8c(T+1/T+7 复核)决定要不要转成建单,本段不预先处理。
5. **熔断/放行/重跑**:与 D01 共用同一套纯层判据(`circuitBreakerVerdict`/`CIRCUIT_BREAKER_THRESHOLD=100`),IO 层各自独立查表建记录;`reconCircuitBreakActions.ts` 的 `RELEASE_FNS`/`RERUN_FNS` 登记表里加了 `D02`/`D03` 两条键,不改 T8a 第③段的横幅/接口/其余逻辑一个字。
6. **自愈**:`NEVER_SELF_HEAL_DIMENSIONS` 黑名单**只把 D02 的 `theirs_missing` 摘掉**,D03/D05 原样留在黑名单里(D03 的 `theirs_missing` —— 归集验真 MISMATCH —— 那类差异系统不许自己猜一个了结,继续排除)。D02 的回查判据是新写的一份(`reconExceptionSelfHealSpec.ts` 的 `payoutTheirsMissingVerdict`,`reconExceptionEscalate.ts` 的 `gatherD02TheirsMissingFacts`),**不塞进 D01 的回查函数**——两边事实形状不同(充值订单 vs 提现单+出款哈希点查)。**⚠️ 勘误(D-521 第一轮退回修复,2026-09-27)**:原判据对 `CONFIRMED` 是无条件 `heal`,理由是"三方都对上了才会到这个状态"——这个假设不成立,`markDisputedPaid` 的 offchain 路径(人工核实已付)能让提现从 `DISPUTED` 直接跳到 `CONFIRMED`、完全不经链上验证(`txHash` 可能是 `null`),这条路径恰好是本判据最该抓的那一类。现在判据是:`CONFIRMED`/`SENT` 没有 `txHash` → 受阻(`提现单没有链上哈希,需要人工核对`);有 `txHash` → 与 `SENT` 同一套按点查(`CONFIRMED` 的 `logIndex` 从 `payoutLogRef` 解析,不再传 `null`),找到且相等才愈,其余(含其余终态)受阻。`unregistered_outflow` 不可自愈(`KIND_REGISTRY` 已如此)。

**明确不做**(留给后续任务):D04 余额与冻结(T8d,已做,见下文「加密地址余额筛查(D04)」节)、T+1/T+7 复核与重组(T8c,已做,见下一节)、不明来款退回(T12)、D03 正向验真与补录(已由 `sweepVerify.ts` 负责)、出款执行层(`withdrawals.ts`/`payout*.ts`/签名器)与取数层的任何行为改动。

文件:`src/lib/cryptoReconSpec.ts`(判定纯层,D02/D03 段落)、`src/lib/cryptoRecon.ts`(IO 层,`runD02ForTenantNetwork`/`runD03ReverseForTenantNetwork`)、`src/lib/reconRuleRegistry.ts`(新增 `D02`/`D03` 登记)、`src/lib/reconCircuitBreakActions.ts`(登记表加两条键)、`src/lib/reconExceptionSelfHealSpec.ts`/`reconExceptionEscalate.ts`(D02 自愈)。E2E `scripts/e2e-crypto-recon-d02-d03.ts`(EVM+TRON 两条链族全套判定/熔断/自愈/隔离场景),验证记录 `docs/campaigns/2026-09-02-对账优化/verify/t8b/`。

## 加密勾对的 T+1 / T+7 复核 · 链重组撤销 · 「核不了」窗口自动重拉(2026-09-28,战役「对账优化」T8c,D-514,PRD `docs/prd/2026-09-22-reconciliation-system.md` §2.0.3 · §2.0.4 · §3.1)

T8a / T8b 每个窗口只在「过日界 + 1 小时」核一次。两类问题当天核不出来:**迟到索引**(节点当时没追上、翻页没翻完 → 当天「核不了」,之后没人再拉)与**链重组**(当天链上有、判一致、钱也入了账,几天后那笔从链上消失或回执变失败 —— 钱记给了玩家,链上却没有这笔钱)。本段在同一个定时任务(`crypto-recon-d01`)里补上两次复核。

1. **时点与补扫**:窗口 D 在「D 的日界终点 + 1 天 + 1 小时」做 T+1 复核、「+ 7 天 + 1 小时」做 T+7 复核(按租户时区,1 小时 = 取数层「取全了」的同一条缓冲)。每小时一轮扫**回看 8 天内已到期、还缺对应轮次结论的全部窗口**(`cryptoReconSpec.dueCryptoRecheckWindows`)—— 不是只看「前 1 天 / 前 7 天」,定时任务停几天,恢复后都会补上;到期超过 8 天的不补。
   ⚠️ 一个副作用:新租户、新启用的链、以及本功能上线后的第一个小时,会把回看范围内的窗口(每条链最多约 16 个)各复核一次 —— 每个都是完整的一轮取数,TRON 同源受 1.2 秒节流约束,第一轮会明显比平时慢;之后每天每条链只新增两轮。
2. **幂等键 = (租户, 维度, 窗口, trigger)**:定时轮 `SCHEDULED`、复核轮 `RECHECK_T1` / `RECHECK_T7` 各跑一次、互不挡(定时轮的短路也从「这个窗口有任何结论」改成「这个窗口有定时轮结论」)。「当前结论 = 该窗口最新一行 `ReconRun`」不变,后一次复核自然覆盖前一次。
3. **复核必须重新取数,且只认本次取到的事实**:复核轮 = 取数层按 trigger 重新取一遍该窗口 → D01 → D02 → D03(`cryptoRecon.runCryptoRecheckRound`)。取数层的单窗口函数现在返回 `seenFactKeys`(本轮实际取到的事实键,同源与第三方两路都算),勾对层**只用这个集合里的观测**判定 —— 观测表「内容不变不写新行」,一笔从链上消失的交易旧观测仍在库里,照旧读全部观测的话重组永远抓不到。**接受的代价**:「T+7 那次到底看到了哪些」不单独落表,只体现在该轮 `ReconRun` 的计数与新建差错单的快照里;集合只在内存,所以取数与勾对必须在同一次调用里 —— 某个维度勾对抛异常,下一轮连取数一起重来。同一事实内容变过(同一 `factKey` 两行观测)时两行都会参与判定,与定时轮同口径,未收窄。
4. **重组撤销(`reorg`,严重,不可自愈)只在 T+7 判**:已 `CREDITED` 的充值单 / 已 `CONFIRMED` 的提现,其链上事实不在本次集合里 → 按哈希点查(复用 T8a 的 `defaultPointQuery`):交易不存在(回执失败的交易没有日志,点查同样落到「不存在」)→ `reorg`(D01 / D02);点查到且相等 → 一致(可能只是翻页窗口边界);点查失败 → 核不了;点查到但金额不等 → 仍按 `theirs_missing`。T+1 遇到同样情形仍按 T8a / T8b 原判 `theirs_missing`(T+1 还不足以断定重组)。
5. **「复核发现」**:复核轮**新建**的差错单在 `theirsSnapshot` 里写 `detectedBy`(`RECHECK_T1` / `RECHECK_T7`)与 `detectedByLabel`(「T+1 复核发现」/「T+7 复核发现」,给差错台抽屉快照区直接显示的人话),建单审计的操作人写「系统(T+1 复核发现)」/「系统(T+7 复核发现)」。**不加列**。复核轮里复现的旧单只 `seenCount` 递增,不打这个标。
6. **核不了的窗口自动重拉**:由第 1 条自然覆盖 —— 当天「核不了」的窗口在 T+1、T+7 各重新取数一次;取数层这一轮仍核不了,各维度照 T8a 纪律继承「核不了」、零建单。T+7 仍核不了 → 该窗口最终结论就是「核不了」,不再自动重拉,要再拉只能等 T9 的手动回补入口(PO D-504)。
7. **D03「等归集补录」到 T+7 仍无 `SweepRecord`** → `field_diff`(D03,一般),快照写「归集记录缺失,补录未捕回」;T+1 仍按待判。
8. **熔断按轮次分组**:复核轮套同一套熔断(维度同 `D01:<网络>` 等,`ReconCircuitBreak.trigger` 记 `RECHECK_T1` / `RECHECK_T7`);判定时复核轮只看同一轮次的熔断记录,定时轮与人工重跑(`MANUAL`)共用一组(与 T8a 原行为一致)。放行 / 重跑复核轮的熔断时,登记表按那条记录自己的 trigger 重跑**复核轮**(先按原轮次重新取数、再只判熔断的那个维度),不许重跑成定时轮;定时轮熔断的放行 / 重跑一字未改(仍是 `MANUAL`)。
9. **来源透传(D-523 补充)**:D01 / D02 / D03 的 `ReconRun.sourceKind` 透传取数层该窗口最新一轮的实际来源(第三方或同源),不再写死同源。
10. **不做**:历史回补执行器与手动入口(随 T9,本段不读不写 `ReconBackfillJob`)· 月末复核(D05 的事)· 改表 · 改页面(「复核发现」靠已有快照区展示)。

与 D05 的关系(两套并存,按合入清单第 6 条写明):「回看 8 天、停几天恢复后补扫」是**同一口径**;刻意不同的是时点登记位置与日切 —— D05 登记在 `reconRuleRegistry.ts` 的 `recheck` 字段、按通道适配器日切,加密这边按租户时区、到期缓冲取取数层的 1 小时,常量在 `cryptoReconSpec.ts`。再出现第三个多次复核的维度时,把「到期窗口枚举」抽成一个带参数的纯函数两边共用。

文件:`src/lib/cryptoReconSpec.ts`(T8c 段:到期窗口、只认本轮事实、按轮次判重组 / 等补录、复核发现标记、熔断分组)· `src/lib/cryptoRecon.ts`(`runCryptoRecheckRound`、调度本体第二段、三个维度函数的 `seenFactKeys` 与来源透传)· `src/lib/chainEvidence.ts` / `chainEvidenceEvm.ts` / `chainEvidenceShared.ts`(返回值加 `seenFactKeys`;TRON 第三方两处缺陷)· `src/lib/reconCircuitBreakActions.ts`(放行 / 重跑透传 trigger)。E2E `scripts/e2e-crypto-recon-recheck.ts`,单测 `test/cryptoReconRecheckSpec.test.ts`,验证记录 `docs/campaigns/2026-09-02-对账优化/verify/t8c/`。

## 历史回补(2026-09-28 起,战役「对账优化」T9c,台账 D-580 · D-581,PRD `docs/prd/2026-09-22-reconciliation-system.md` §2.0.2)

运营选一段日期,让加密勾对(D01–D03,连同取数)与法币逐笔复核(D05,D21 随它)按那几天重新取数、重新判一遍 —— 用来补「通道事后改单 / 链上节点当时没取全 / 熔断放行过」的窗口。D04 地址余额 · D06 法币余额粗核 · D16 偿付读的是**当下**余额,补不出过去的日子,不给回补;D07 日汇总 / D08 流水上传不需要回补。**本卡分三段**:第①段判定层(下面「回补轮的判法」)· 第②段执行器 · 调度登记 · 接口(下面「任务 · 执行器 · 接口」)· 第③段页面与失败信号(下面「页面与失败信号」)。

### 回补轮的判法(第①段 · 判定层)

1. **轮次 = `BACKFILL`,走复核轮同一条路**:加密那边一个窗口日的回补 = `cryptoRecon.runCryptoRecheckRound(…, 'BACKFILL')` —— 取数层按 `BACKFILL` 重新取一遍该窗口(直调单窗口函数,绕过定时任务「已有结论就跳过」),再 D01 → D02 → D03 **只用本轮取到的事实键**(`seenFactKeys`)判定。**不许读全窗口旧观测冒充本轮**:观测表「内容不变不写新行」,一笔早已从链上消失的交易旧观测仍在库里,读全部等于没补。机器约束:维度函数收到 `BACKFILL` 却没带本轮事实键 → 当场抛错、不落结论行(`cryptoReconSpec.roundRequiresSeenFactKeys`;复核轮历来由同一函数传集合,本卡不收紧它们)。法币那边一个窗口日 = `fiatRecon.runD05ForTenantChannel(…, 'BACKFILL')`,D21 同轮跑。
2. **老窗口按 T+7 判**(`cryptoReconSpec.judgeTriggerOf`,唯一来源):此刻已到该窗口**自动 T+7 复核的到期时刻**(窗口日界终点 + 7 天 + 1 小时,按租户时区;与自动复核的到期枚举 `dueCryptoRecheckWindows` 共用同一个 `recheckDueAt` 与同一条缓冲 `CRYPTO_RECHECK_BUFFER_MS` = 取数层「取全了」的 1 小时)→ 按 T+7 的判法:已入账充值 / 已确认提现在链上不见了、按哈希点查也不存在 → **重组**(D01 / D02,严重);充值地址转进国库仍没有归集记录 → **字段不符**(D03,一般,「归集记录缺失,补录未捕回」)。还没到那一刻 → 按定时轮判(同样情形 → 「对方没有」/ 待判)。所以回补不会比自动 T+7 早一步下「重组 / 字段不符」的结论。映射只喂给按轮次分派的三个判定函数;结论行、熔断记录、差错单标记仍写真实轮次 `BACKFILL`。**定时轮与复核轮的判法原样**,与窗口多老无关(T+1 复核回看 10 天前的窗口仍判「对方没有」,不判重组)。重组单快照写「历史回补(已过 T+7 复核时点):链上已查不到……」,与 T+7 复核的「T+7 复核:……」区分。
3. **「历史回补发现」**:回补轮**新建**的加密差错单,`theirsSnapshot` 写 `detectedBy = BACKFILL`、`detectedByLabel =「历史回补发现」`,建单审计的操作人写「系统(历史回补发现)」;复现的旧单只 `seenCount` 递增、不打标(与复核发现同一规则)。法币 D05 的同一标记早已按轮次中文拼(「历史回补」/「系统(D05 法币逐笔复核 · 历史回补发现)」)。两边的轮次中文都读 `reconRunsViewSpec.RUN_TRIGGER_LABEL`,只此一份。
4. **熔断自成一组**:加密回补轮判定时只看 `trigger = BACKFILL` 的熔断记录(`cryptoReconSpec.circuitBreakTriggersFor`)—— 定时轮那条 OPEN / 已放行的记录不吞掉回补、回补的 OPEN 记录也不卡定时轮;同窗口再推进一次不重复开记录、不重复告警。法币 D05 / D21 的熔断记录本来就按 trigger 分。运营在差错台横幅点「放行 / 重跑」时,按那条记录**原轮次**重判:加密回补轮熔断 → 先按 `BACKFILL` 重新取数、再只判熔断的那个维度(与复核轮熔断同一条路,`reconCircuitBreakActions.ts` 的分派判据与熔断分组同一个 `isCryptoReconRoundTrigger`);法币回补轮熔断 → 按 `BACKFILL` 重跑 D05 这一轮。定时轮 / 人工重跑那条熔断与 D04 的放行 / 重跑一字未改。
5. **法币回补一律重新查单**(`fiatReconSpec.fiatForceRequery`):不复用上次回补存下的查单结果(回补就是为了看通道事后有没有改单),放行回补轮熔断时也一样;查单预算与间隔闸照旧(同一个通道 key 的额度只有一份,不另开回补预算)。复核轮不显式要求时照旧复用本轮次存证。
6. **不做(第①段)**:回补任务表的读写 · 执行器 · 接口 · 「与上一轮结论不同的格数」(已随第②段补上,见下一小节)· 页面按钮与任务抽屉(第③段)· 熔断「重跑」定时轮时没带本轮事实键的既有问题(另记)。

文件:`src/lib/cryptoReconSpec.ts`(T9c 段:`judgeTriggerOf` / `recheckDueAt` / `CRYPTO_RECHECK_BUFFER_MS` / `roundRequiresSeenFactKeys` / `isCryptoReconRoundTrigger` / `reorgDetailLead`,以及改过的 `recheckDiscoveryMark` / `circuitBreakTriggersFor`)· `src/lib/cryptoRecon.ts`(三个维度函数接判定轮次与本轮事实键约束;`runCryptoRecheckRound` 接纳 `BACKFILL`)· `src/lib/fiatReconSpec.ts` / `fiatRecon.ts`(`FiatReconRoundTrigger` · `fiatForceRequery`)· `src/lib/reconCircuitBreakActions.ts`(按原轮次重判认得回补)。E2E `scripts/e2e-recon-backfill.ts`,单测 `test/reconBackfillJudgeSpec.test.ts`,验证记录 `docs/campaigns/2026-09-02-对账优化/verify/t9c/`。

### 任务 · 执行器 · 接口(第②段)

1. **一个任务 = 一个租户 × 一条链(或一个法币通道)× 一段日期**,`ReconBackfillJob.dimension` 写 `CRYPTO:<网络>` / `FIAT:<通道>`(`reconBackfillSpec.parseBackfillDimension`,别的形状一律认不出)。进度单位 = 窗口日:`progressTotal` = 日数,**下一天 = 起始日 + `progressDone`**;失败时进度不前进,所以失败那天也是这个式子(不另存一列)。
2. **发起校验**(`reconBackfillSpec.validateBackfillStart`,只此一份;先后):维度认不认得 → 链 / 通道开没开通 → 日期格式 → 先后 → **不含今天与未来** → **≤31 天** → 本租户**没有未结束(排队中 / 进行中)的任务**。「今天」按那条链 / 通道自己的日界:加密 = 租户时区(与取数层窗口同一时区),法币 = 通道日切(与法币对账页、法币结论行同一把尺子)。「开通」与各自定时任务同一判据、同一个函数:加密 = `cryptoRecon.cryptoRecheckNetworkOpen`(TRON / EVM 族 · 取数层已接入 · 本环境允许 · 租户启用,与到期复核共用),法币 = `fiatRecon.fiatReconChannelInUse`(已接入适配器 · 逐笔复核已实现 · 租户用过这个通道,与法币到期复核共用)。
3. **一租户一任务**:表上没有唯一约束。发起在一个事务里先拿**按租户的事务级咨询锁**,再查未结束任务、再建(`reconBackfill.startBackfill`)—— 同一租户的两次发起被串行,并发点两次只成一个;同事务写审计 `recon.backfill.start`。**不审批**(回补不动钱,与熔断重跑同例)。
4. **执行器**(定时任务 `recon-backfill`,**每小时一次**,与其余对账任务同级):每次只推进**全平台创建最早那个未结束任务的一个窗口日**。先条件写认领(状态仍未结束、进度仍是读到的数 —— 这一步就是「推进前先看是否已取消」,取消了就认领不到),再跑那一天:加密 = `runCryptoRecheckRound(…, 'BACKFILL')`(取数与 D01–D03 同一次调用),法币 = `runD05ForTenantChannel(…, 'BACKFILL')`(D21 随它);再条件写推进进度,最后一天置「已完成」。跑的途中被取消:那天的结论已写下,进度照记,状态保持「已取消」。每小时一次的理由:取数预算按轮给(每调一次单窗口函数花一轮的量),与定时轮 / 复核轮共用同一个第三方 key 的额度,跑得更勤就是在同一份额度上叠加;代价是 31 天约 31 小时,任务列表显示「已完成 X / 共 Y 天」。
5. **失败与取消**:某天抛错(取数抛错,或某个维度判定抛错)→ 任务「失败」,`error` 写业务语言(哪天 · 哪一步 · 之前跑完的日子结论保留 · 可对剩下的日期重新发起)+ 原文前 200 字,已完成的天保留;定时任务这一轮**不抛错**,失败计数进本轮 summary、服务状况页标黄(第③段改,D-592;第②段原为抛错记红 + 严重告警,见下「页面与失败信号」第 5 条)。「核不了」是结论不是失败。租户停用 / 链或通道已关闭 / 维度认不出 → 同样标失败并写明原因。取消只对排队中 / 进行中有效(已结束的 409),写审计 `recon.backfill.cancel`。失败 / 取消的任务不挡新任务。
6. **与该格上一轮结论不同的格数**(`reconBackfillSpec.backfillCellDiff`,卡第 1 节第 11 条,接缝留给 T22):格 = (结论维度, 已跑完的窗口日);结论维度加密 = D01 / D02 / D03(取数行是证据不算),法币 = D05 + 费率核对已实现时 D21。本任务那一轮 = 该格在任务「开始 → 结束」时间段里完成的**第一行** `BACKFILL` 结论(熔断放行按原轮次重判也会写 `BACKFILL` 行,不算);上一轮 = 同格里排在它前面的最近一行(任何轮次);两边都用对账页同一份标签 `reconRunState` 比。给出「变了几格 · 可比几格 · 首轮几格」与前 50 条变化明细。读时现算,不落库。
7. **接口** `/api/admin/reconciliation/backfill`(`recon.manage`,租户只信会话):`GET` 本租户最近 20 个任务(状态 · 进度 · 失败那天与原因 · 发起人 · 格差)+ 能发起回补的链 / 通道 + 不给回补的三项与原因(D04 / D06 / D16,`BACKFILL_UNSUPPORTED`)+ 单次上限;`POST { action: 'start', dimension, fromDate, toDate }` 发起(校验不过 400 带原因);`POST { action: 'cancel', id }` 取消(别的租户的任务 id 与不存在同一个 404)。一个 POST 两个动作的形态与差错台熔断接口同一惯例。
8. **不做(第②段)**:页面按钮 · 弹窗 · 任务抽屉(第③段)· 回补专用预算 · 改取数 / 选址算法 · 改表(只改了 `ReconBackfillJob` 的注释)。

文件:`src/lib/reconBackfillSpec.ts`(纯层)· `src/lib/reconBackfill.ts`(发起 / 取消 / 列表 / 执行器)· `src/app/api/admin/reconciliation/backfill/route.ts` · `src/lib/scheduler.ts`(`recon-backfill`)。单测 `test/reconBackfillSpec.test.ts`;E2E 同一个 `scripts/e2e-recon-backfill.ts`(没给 `BASE_URL` 跑判定层与执行器,给了只跑接口段)。

### 页面与失败信号(第③段)

1. **入口**(卡第 1 节第 2 条,PO 定 A):加密渠道对账页、法币渠道对账页页头右侧各两个按钮 ——「回补任务」(带未结束任务数角标)与「历史回补」;不新增菜单。两页共用同一个组件(`src/app/admin/reconciliation/BackfillEntry.tsx`),加密页只列链、法币页只列通道。
2. **发起弹窗**:选回补对象(链 / 通道,选项 = 接口给的「能发起回补的对象」,判据与发起校验同一份)+ 日期段(窗口日,含首尾;今天及以后不可选);写明这一类回补重做哪几项(`BACKFILL_SCOPE_TEXT`)、要多久(`BACKFILL_PACE_NOTE`:每小时推进一天,31 天约 31 小时,与日常对账共用取数额度)、选好后的预计时长;**不能回补的三项**(D04 · D06 · D16)照接口 `unsupported` 逐项写原因,**不给按钮**。发起按钮不置灰:没选全或接口拒绝(超 31 天 · 含今天 · 已有未结束任务 · 链 / 通道没开通)时,原因**原样**显示在弹窗里(接口 400 的原文,校验只此一份在 `validateBackfillStart`)。发起成功 → 弹窗关、抽屉开。
3. **回补任务抽屉**:本租户最近 20 个任务(加密与法币都列 —— 同一租户同时只能有一个未结束任务,法币页的运营要看得见挡住他的是哪个加密任务)。列:回补对象 · 日期段 · 状态(登记表 `RECON_BACKFILL_*` 五档,文案与纯层 `BACKFILL_STATUS_LABEL` 逐字一致)· 进度「已完成 X / 共 Y 天」· 结论变了(格数,悬停看可比 / 首轮)· 说明(`backfillJobNote`:失败 = 失败那天与原因原文;取消 / 进行中 / 排队 / 完成各一句)· 发起时刻 · 取消(只对排队中 / 进行中可点,已结束的置灰并悬停说明原因;二次确认写明已跑完几天、结论保留)。行展开:失败那天与原因全文(不截断)· 发起人 · 与上一轮结论不同的格数与逐格明细(窗口日 · 维度 · 前 → 后,结论词与结论表同一组)。进度靠执行器推进,抽屉右上角刷新看最新。
4. **结论表「轮次」列**:两页结论表读 `reconRunsViewSpec.RUN_TRIGGER_LABEL`,回补轮显示「历史回补」(实机核过加密 D01 页签与法币逐笔复核页签)。
5. **失败信号改黄灯**(D-592,指挥官定):执行器某天失败时入口 `runReconBackfillJob` **不再抛错**,本轮 summary 带 `failedJobs`(一轮只推进一个任务,所以 0 / 1)与 `firstError`(哪个任务 · 哪天 · 原因);`cronDegraded.ts` 登记 `recon-backfill`:`failedJobs > 0` → 服务状况页「跑完了但没干成」黄灯 + 告警通道 warn,文案指向对账页「回补任务」看原因、对剩下的日期重新发起;处置方登记为平台(混合:原因多在取数 / 查单那一侧,重新发起要转租户)。理由:执行器本身没坏,是运营发起的某个任务停在某天 —— 原来抛错会把它记成红灯「执行失败」、每小时一条严重告警,下一轮推进别的任务又发「已恢复」把事抹掉;任务本身一直留在抽屉里(状态「失败」),不靠这盏灯记着。真的意外(取任务 / 认领时库挂了)照样抛、照样红。
6. **不做(第③段)**:改执行器推进 / 校验逻辑 · 回补专用预算 · 改表 · 「确认后变化」(T22)。

文件:`src/app/admin/reconciliation/BackfillEntry.tsx`(按钮 · 弹窗 · 抽屉)· `src/app/admin/reconciliation/backfillCells.tsx`(说明格 · 格差格 · 行展开;只依赖 antd 与纯层,单测直接渲染)· `src/lib/reconBackfillSpec.ts`(页面口径 `BACKFILL_PACE_NOTE` / `BACKFILL_SCOPE_TEXT` / `backfillEstimateText` / `backfillJobNote`,视图类型 `BackfillJobView` / `BackfillTargetOption` 从服务层搬来)· `src/components/admin/index.tsx`(`RECON_BACKFILL_*` 标签)· `src/lib/cronDegraded.ts` / `cronDegradedOwner.ts`(`recon-backfill`)。单测 `test/reconBackfillPage.test.ts` · `test/cronDegraded.test.ts`(回补两条)· `test/cronDegradedShape.test.ts`(形状登记);E2E `scripts/e2e-recon-backfill.ts` ⑥′(经调度器真实入口:失败那一轮不记失败 · 失败计数 = 1 · 黄灯 · warn);实机 `docs/campaigns/2026-09-02-对账优化/verify/t9c/live-verify.md`。

## 加密地址余额筛查(D04)与代币冻结检查(2026-09-28,战役「对账优化」T8d,D-517,PRD `docs/prd/2026-09-22-reconciliation-system.md` §2.2.6 · §3.4)

D01–D03 核的是**逐笔流水**;D04 从另一头兜底:每天把地址的**实际余额**读一遍,和「按我方记录这个地址应该剩多少」比。不等说明逐笔那一层漏了东西(漏记的转入 / 转出、取数层没翻全)。另一件只有读余额才能发现的事:**代币发行方冻结**(USDT / USDC 发行方可以把地址拉黑,币就再也转不出去 —— 账面上还是资产,实际已经动不了)。

1. **筛哪些地址**:「真收到过钱的充值地址」(`fundedAddresses.fundedDepositTargets`,归集与偿付共用的唯一取数点)∪ 本租户国库地址(`treasuryAddressSet`)。**从没入过账的充值地址不读** —— 它们由取数层的 7 天轮转覆盖(T7a D-486),全量读余额在 10 万日活规模下调用量不可接受。国库地址**只查冻结、不算应有余额**(出入太多种,由 D02 逐笔核)。网络 = 租户启用的链 ∪ 曾经收过钱的链(关链 = 暂停收钱,不是弃管存量,与偿付同一口径)。
2. **应有余额**(每地址 × 每代币,原始单位)= Σ 已入账转入(`CREDITED` 的 `receivedBaseUnits`)+ Σ 低于最小额留痕单(`FAILED` 且 `metadata.skipped = 'below_min'`)− Σ 从该地址归集出去的 `SweepRecord.baseUnits`(`MISMATCH` 的不扣 —— 验真没过的回报可能根本没发生)。缺代币合约的存量行:一链一币时归给那个币,多币时这个地址本轮「核不了」。
3. **自己读余额,不借偿付那一轮的结果**:偿付存的是折成美分的汇总、读的是最新块,精度与时点都不够。复用同一个取余额函数(`solvency.BalanceFetcher` / `defaultBalanceFetcher`,本卡加了**可选块号**,不传 = 行为逐字不变,偿付与出款资金预警都不传)。EVM 用 **Multicall3 `aggregate3`** 按块聚合(一次 300 读;主网实测 JSON-RPC 批量在免费节点上被拒「超过 3 个不许批」,Multicall3 照常成功,且天然保证同一块),整块失败才逐个退回 `defaultBalanceFetcher({ blockTag })`;TRON 逐个读、过进程内共享的 1.2 秒节流闸。
4. **时点对齐与 10 分钟缓冲**:EVM 先定块(最新块 − 确认数),按该块读,应有余额只算 `createdAt ≤ 块时间 − 10 分钟` 的单据;TRON 不能指定块,每个地址读之前记下读取时刻,只算 `createdAt ≤ 读取时刻 − 10 分钟` 的单据。缓冲从规则登记表 `candidateWindowMs('D04')` 读。**缓冲内落地的转账会造成一次假的「覆盖存疑」,不建单,下一轮自然消失。**
5. **判定与出口**:实读 = 应有 → 一致;实读 ≠ 应有 → **「覆盖存疑」计数 +1,不建单**,写一条观测(`ReconObservation`,维度 `D04:<网络>`,`factKey = <地址>:<代币合约>`,`raw` 含实读、应有、差额、块号 / 读取时刻、截止时刻)。地址本来就在取数层每日必扫集里(入过账 = 必扫),由逐笔层 D01(多了)/ D03(少了)去追,不另送。取余额失败 → 该项「核不了」,**不当 0**、不写观测。
6. **四数怎么记**(`ReconRun` 维度 `D04:<网络>`,来源 `SAME_SOURCE`):一个检查项 = 一次余额比对或一次冻结查询。一致 = 余额一致 + 冻结查询「未冻结」;不一致 = 冻结(进差错台的只有这一类);**待处理 = 覆盖存疑**(`mismatchCount` 的语义是「已进差错台」,覆盖存疑不建单,所以记在待处理);核不了 = 读失败 / 预算没轮到 / 应有算不了。覆盖率 = 实做 / 应做;有核不了时原因写「核不了(覆盖 N%):…」。冻结检查「不适用」(没有冻结接口的币)不计入四数,只在结果里报。
7. **冻结检查**:对「实读余额 > 0 的充值地址 × 代币」与全部国库地址 × 代币,调发行方黑名单只读接口。函数名**按币登记**在纯层能力表 `TOKEN_FREEZE_CAPABILITIES`(与 `networkSpec.ts` 代币清单一一对应,单测钉着):USDT(以太坊 / 波场 / Nile)`isBlackListed(address)`,USDC(以太坊 / Arbitrum / Arbitrum Sepolia)`isBlacklisted(address)`,DAI 与 USDD「不适用」。每个都在主网上用只读调用实测过(另一种写法一律 revert,两种写法不能互相兜底),见 `verify/t8d/冻结接口实测.md`。返回值只认 32 字节的 0 / 1,revert、空结果(TRON 调不存在的函数会返回「成功 + 空结果」)一律「核不了」,**不当未冻结**;合约不在能力表里(多半是 env 覆盖了合约)同样「核不了」,不当「不适用」。
8. **被冻结 → `token_frozen`**(维度 D04,严重,不可自愈),dedupeKey `D04:token_frozen:<网络>:<地址>:<合约>`,次日仍冻结 = 复现(`seenCount` 累加),不重复建。快照 `theirsSnapshot` 写地址、代币、查询函数、冻结时余额(`frozenBalanceBaseUnits` 原始单位与 `frozenBalanceUsdCents` 美分;国库地址补读一次余额,读失败写 null 不写 0)、块号 / 读取时刻;差额 `diffMinor` / `diffUsdCents` = −余额(负 = 平台损失),余额变了按「证据变了」刷新快照。
9. **与 T13 的交接**:冻结资产在偿付里单列(从「可用资产」移到「冻结资产」)归 **T13**。本卡**不改** `solvency.ts` 的判定与展示(只给取余额函数加了可选块号)。⚠️ **2026-09-28 T13a 落地时口径改了(D-570 ③)**:偿付只用**未关闭**的 `token_frozen` 单确定「哪个(链, 地址, 代币)被冻结」,**金额取偿付当轮链上实读值**,不读单上快照的 `frozenBalance*` 旧数,见本册末节「偿付新口径」。
10. **预算与轮转**:每轮(租户 × 网络)最多做多少次逻辑读是独立常量 `D04_READ_BUDGET`(EVM 20000 · TRON 1500;一次余额读或一次冻结查询算 1 次,与传输方式无关)。先按最坏成本预留(EVM 取块号 1 次 + 国库 × 有冻结接口的币 × 2),再按「每地址最坏成本 = 币数 + 有冻结接口的币数」算本轮能读几个充值地址 B。地址按归一后排好,N ≤ B 全读;否则第 d 天从 `(d × B) mod N` 开始读 B 个 —— **下一天正好接在今天的末尾**,N 不变时 ⌈N/B⌉ 天读完一遍,不会有地址永远轮不到。没轮到的记「核不了」。
11. **调度**:独立定时任务 `crypto-recon-d04`(每小时一轮,每天每 (租户, 网络) 只真跑一次):按租户时区,日界 + 1 小时之后跑前一天的窗口;幂等键 (租户, `D04:<网络>`, 窗口, trigger)。与 `crypto-recon-d01` 分开 —— 读余额的节奏与失败面和逐笔勾对不同。没有 T+1 / T+7 复核轮。
12. **熔断**:`token_frozen` 一轮新增超过 100 张按维度熔断(复用 T8a 的判法与 `ReconCircuitBreak`,维度 `D04:<网络>`),登记在 `reconCircuitBreakActions.ts`:放行 = 立即按 `MANUAL` 重判(不看门槛逐张建单),重跑 = 重新读一遍余额与冻结状态再判。D04 自己读链,没有「先刷取数层」这一步。
13. **不做**:不改偿付的判定与展示(T13)· 不改 `networkSpec.ts` · 不读从没入过账的充值地址 · 不算国库地址的应有余额 · 不做页面(地址余额页签归 T9)· **不自动把冻结地址从归集 / 出款里剔除**(那是动钱的行为,要另立卡、要 PO 定)。
14. **接受的风险**:① 灰尘转账(折不到 1 分,入账路径既不入账也不留痕)会让该地址的余额长期「覆盖存疑」—— 不建单,只是计数与观测;若公链骚扰转账让覆盖存疑长期偏高,再议是否给 D04 加灰尘容差。② TRON 一轮最多约 30 分钟(1500 次 × 1.2 秒),与同进程的扫链 / 取数共用节流闸,期间它们会变慢。③ 被冻结的国库地址如果签名器还在往外转,本卡不拦(第 13 条)。

与偿付(`solvency.ts`)的关系(两套并存,按合入清单第 6 条写明):**共用的口径**只有「读哪些地址」(`fundedDepositTargets` ∪ `treasuryAddressSet`,同一个取数点)与「怎么读一个余额」(`BalanceFetcher`);**刻意不同**的是精度与时点 —— 偿付要的是「现在总共有多少美元」(最新块、折美分汇总),D04 要的是「这个地址这个币在某一刻有多少原始单位」(按块、原始单位、逐项)。每天两边各读一遍,调用量约翻倍,换来的是两边互不拖累。**收敛条件**:偿付改成读 D04 那一轮落下的逐项余额(T13 做冻结单列时评估)。**T13a 评估结论(2026-09-28)**:暂不收敛 —— 偿付只从 D04 借「哪些(链, 地址, 代币)被冻结」这一个事实(未关的 `token_frozen` 单),金额仍是自己那一轮的实读值(D-570 ③);两边读余额的精度与时点差异照旧。

文件:`src/lib/cryptoBalanceScreenSpec.ts`(纯层:能力表、应有余额、判定、预算与轮转、四数)· `src/lib/cryptoBalanceScreen.ts`(IO:读取面 `D04ChainReader` 与默认实现、单窗口 `runD04ForTenantNetwork`、调度本体 `runCryptoBalanceScreenSweep`)· `src/lib/solvency.ts`(`BalanceFetcher.blockTag`)· `src/lib/reconRuleRegistry.ts`(D04)· `src/lib/reconCircuitBreakActions.ts` / `reconCircuitBreakSpec.ts`(D04 放行 / 重跑与横幅中文名)。E2E `scripts/e2e-crypto-recon-d04.ts`,单测 `test/cryptoBalanceScreenSpec.test.ts`,验证记录 `docs/campaigns/2026-09-02-对账优化/verify/t8d/`。

## 法币逐笔复核(D05,T+1 / T+7 / 月末)与法币三方闭合(D20)(2026-09-27,战役「对账优化」T10a,PRD `docs/prd/2026-09-22-reconciliation-system.md` §2.7 · §3.1 · §3.0.3)

SGPay 不提供按日的明细下载,只能逐笔查单(每个商户号每 2 秒最多一次)。所以法币对账是「按窗口把我方终态单一张张拿去问通道」:我方已入账 / 已过期 / 已失败的单子,按 UTC+8 日切归窗,在日界后 1 小时(T+1)与 7 天后(T+7)各查一次;次月 1 日起再对上月最后 7 天里**还没有完整 T+7 结论**的窗口补一次(月末,不是整月重查)。挂在新定时任务 `fiat-recon-d05`(每小时),与加密的 `crypto-recon-d01` 分开跑。**不动钱**:只登记差错单,不 `postJournal`、不改订单。

1. **两层分开,判定层不认识任何通道**:
   - **通道适配器**(`fiatChannelAdapter.ts` 定义形状 + 登记表;`fiatAdapters/sgpay.ts` 纯翻译;`fiatAdapters/sgpayQuery.ts` 发请求):把我方订单与通道查单返回各翻成同一种通用事实 `{渠道, 通道单号, 状态 succeeded/failed/pending/not_found, 实付, 手续费, 币种, 日切时区}`。SGPay 的状态逐个映射,**认不出的状态判「核不了」并把原文记下**,不猜成功或失败;返回的 `order_no` 与我们问的不是同一张 → 核不了;`10117` = 查无此单。
   - **判定纯层**(`fiatReconSpec.ts`):只比通用事实,里面不许出现任何通道名或通道专有字段(守卫 `test/fiatReconSpecChannelNeutral.test.ts`,扫文本、带正控)。第二个法币通道接进来 = 加一个适配器 + 一行能力声明(`reconChannelCapability.ts` 的 `FIAT_CHANNEL_CAPABILITIES`,守卫钉着两张表键集合一致),判定层不改。
2. **判定矩阵**(容差 0,`diffMinor` = 我方 − 对方):

   | 我方 | 通道 | 结果 |
   |---|---|---|
   | 已入账 | 成功,实付 / 手续费 / 单号 / 币种都一致 | 一致 |
   | 已入账 | 查无此单 | `theirs_missing`(严重) |
   | 已入账 | 成功但实付或手续费差 | `amount_diff`(快照 `field` 指明是实付还是手续费) |
   | 已入账 | 失败 / 处理中 | `status_diff` |
   | 已过期 / 已失败 | 成功 | `ours_missing`(严重,玩家付了钱我们没入账) |
   | 已过期 / 已失败 | 处理中 | `status_diff` |
   | 已过期 / 已失败 | 失败 / 查无此单 | 一致 |
   | 任意 | 查询失败 / 被拒 / 状态认不出 | 核不了(不建单) |

   手续费**只在两边都有值时比**:后台「确认到账」这条入账路径不记通道手续费(见 `verify/t10a/路径表.md`),实付回落到那次入账凭证记的 `sourceAmount`。同一个通道单号被本租户两张单占用 → `field_diff`(单号冲突)。
3. **查单存证与预算**:每次查单的原始返回(去掉签名)写进 `ReconObservation`(维度 `FIAT:<通道>`,事实键 `order:<订单id>:<trigger>`);**同一 trigger 下已有存证的单不再查**。查询失败 / 被拒不存证,下一轮重试。每轮全平台 600 次查单预算、同一通道连续失败 5 次停查、单轮 40 分钟截止(**只按这一轮的真实耗时算**,从这一轮真正开跑的那一刻起;与调用方传入的业务时刻无关 —— 业务时刻只决定查哪些窗口、轮转起点从哪张单开始。2026-12-21 X7 起;此前截止按传入时刻起算,传入过去时刻的一轮会一张单都不查,见 `CHANGELOG`);预算不够时按小时轮转起点(排在前面的单一直查不通也不会饿死后面的单),`ReconRun.unresolvableReason` 写明覆盖率。
4. **限频闸在请求层,轮询与复核共用**(`sgpay.ts`):按商户号、进程内、相邻两次查单 ≥ 2 秒;轮询 / 后台反查是高优先级,复核是低优先级(排队时高优先级插到前面)。轮询的批量、退避、判定一字未改,只是每次查单多等闸——每轮 200 单约 6.7 分钟(原注释本就按 ≥ 2 秒限频设计)。
5. **幂等**:结论行 `ReconRun` 的维度写 `D05:<通道>`、`trigger` 写本轮时点;某窗口算「做完」= 有这个 trigger 的结论行,且窗口里每张单都有本 trigger 的存证。调度入口 `runFiatReconSweep` 按这个判据跳过,月末先查「T+7 已做完」再跳过(`skipped_t7_done`);接受 `onlyTenantIds`(E2E / 回补用)。差错单去重键 `D05:recheck:<细类>:order:<订单id>`,复现只加 `seenCount`;两轮并发时撞上乐观锁冲突的那一方跳过(对方已经记上)。
6. **D20 法币三方闭合**:复用加密那一份 `cryptoRecon.ledgerLinkCheckForOrder` + `verdictForLedgerLink`,不另写。法币全部入账路径(回调 / 轮询 / 反查 / 确认到账)只有一种凭证键 `deposit:credit:<订单id>`,核对前已逐条列全(`verify/t10a/路径表.md`)。只查已入账单,0 条 / 多条 / 金额不等 → `ledger_link_missing`(维度 `D20`,严重)。
7. **熔断 / 放行 / 重跑**:沿用 `cryptoReconSpec` 的阈值 100,按 trigger 分别记熔断;`reconCircuitBreakActions.ts` 登记 `D05`,放行 / 重跑按熔断记录上的 trigger 重判(重跑强制重新查单)。横幅标签 `D05 → 法币逐笔复核`。
8. **自愈只放行复核建的单**:`NEVER_SELF_HEAL_DIMENSIONS` 里 D05 的三个细类(含新加的 `status_diff`)仍在黑名单上,新增**前缀放行表**只放 `D05:recheck:` 开头的去重键。T36 存量补建用的 `D05:<细类>:order:<id>` 形状相同、含义不同——它的 `ours_missing` 是「已入账单的二次到账」,订单本身已入账且账本闭合,用复核判据判会当场错愈,所以继续不自愈。复核单自愈**不发查单**,用最近一次存证重判:`ours_missing` 在我方补入账且账本闭合后愈;`theirs_missing` / `status_diff` 在最新存证判为一致(已入账的还要账本闭合)后愈;`amount_diff` / 单号冲突不自愈(金额差要人看)。

**明确不做**:SGPay 手续费单位未实测(适配器注释写明;若对方返回的是分而不是元,`amount_diff` 会在第一次真实复核时整批出现,那是信号不是噪音);其他法币通道的适配器;复核结果的后台展示页(差错台已能看到这些单)。

文件:`src/lib/fiatChannelAdapter.ts` · `src/lib/fiatAdapters/{sgpay,sgpayQuery}.ts` · `src/lib/fiatReconSpec.ts`(判定纯层)· `src/lib/fiatRecon.ts`(IO 层与调度入口)· `src/lib/sgpay.ts`(限频闸)· `src/lib/reconRuleRegistry.ts`(D05 登记,含复核时点)· `src/lib/reconChannelCapability.ts`(法币能力声明)· `src/lib/reconExceptionSelfHealSpec.ts` / `reconExceptionEscalate.ts`(前缀放行 + D05 判据)· `src/lib/reconCircuitBreakActions.ts` / `reconCircuitBreakSpec.ts` · 定时任务四处协同登记(`scheduler.ts` / `jobAreas.ts` / `cronDegraded.ts` / `cronDegradedOwner.ts`)。E2E `scripts/e2e-fiat-recon-d05.ts`,验证记录 `docs/campaigns/2026-09-02-对账优化/verify/t10a/`。

## 法币商户余额日快照 + 粗核(D06)(2026-09-27,战役「对账优化」T10c,PRD `docs/prd/2026-09-22-reconciliation-system.md` §1.4 · §3.6 · §3.0.4,台账 D-532)

逐笔复核(D05)只能核「我们知道的单」;通道那边的商户余额每天应当正好涨「这段时间我们入账的钱(实付 − 手续费)」。SGPay 不做代付(产品拍板),所以余额少了只可能是商户出金、盗用或通道扣款;多了而我方没有对应入账,可能是漏入账或别人的钱打错进来 —— **两个方向都严重**。挂在新定时任务 `fiat-recon-d06`(每小时)。**不动钱**:只写快照、结论行、来源健康表与差错单,不 `postJournal`、不改订单。

1. **快照**:每个 (租户, 通道) 在**通道日界**(适配器给出,SGPay UTC+8,不按租户时区)**后 30 分钟**起,今天还没有快照就查一次余额(适配器 `balanceOf` 读 `balance` 总余额,不读 `available_balance`)、写一张 `ChannelBalanceSnapshot`(`snapshotDate` = 通道日,`takenAt` = 余额取到的那一刻)。查失败 → 不写快照、来源健康表 `<通道>:balance` 记失败(带原因),下一小时再试,试到当天结束为止;**过了当天就是「这天缺快照」,补不回来**(余额接口只给此刻)。等待时间从规则登记表 D06 的 `candidateWindowMs` 读。
2. **幂等**:快照表没有唯一约束(只追加),应用层「这个 (租户, 通道, snapshotDate) 已有就不再查」;同任务并发靠调度租约,租约之外的并发(手动触发撞上定时任务)在写入那一步用按 (租户, 通道, 日) 的事务级 advisory lock 再复核一次 —— **同一天只落一张**,后到一方查到的余额丢弃(健康表记 ok 并写明)。窗口已有终局结论行就不再重判;差错单 (租户, dedupeKey) 唯一 —— 两轮同时**首次**建同一张单时后提交的一方撞唯一约束,先按 (租户, 去重键) 查到那一张再跳过(查不到才抛),两轮都不报错;租约之外的并发下同一窗口可能多追加一行内容相同的结论行(结论行只追加、读侧取最新,无害)。
3. **窗口 = 相邻两天的两张快照之间**(不按日界切,§1.4 截止时刻口径):对方变化量 = 后一张余额 − 前一张;我方变化量 = `creditedAt ∈ (前一张 takenAt, 后一张 takenAt]` 的本通道法币单 Σ(实付 − 手续费)。**含事后被冲正的单**(钱在付款那一刻进了通道余额;冲正若让通道余额减少,会在那天的窗口里表现为余额下降)。实付 / 手续费由适配器翻译(与 D05 同一份 `ourFact`,实付缺时回落到入账凭证的来源金额,也是 D05 那一个函数)。
4. **容差 = 窗口内笔数 × 1 分**(手续费逐笔取整误差上界;登记表 D06 `toleranceMinor: 1n` + `toleranceScale: 'per_item'`)。差额 = 我方 − 对方(与 D05 同一符号口径):负 = 对方多出来 → `balance_up`;正 = 对方少了 → `balance_down`。
5. **边界漂移推迟一天**:快照前几分钟付的单,我方可能算进了窗口 N、通道余额却到 N+1 才体现 —— N 少、N+1 多同样的数。所以 N 超容差先记「待下一窗口」(结论行 `pendingCount = 1`,只记一次),等 N+1 的快照出来把两段合并重判:合并后在容差内 → 两个窗口都判「边界合并一致」(结论行 `unresolvableReason` 写明,这是结论行上唯一的文字列);合并后仍超 → 为 N 建单(差额取 N 自己的,快照里写明合并后的差额),N+1 按自己的数继续走同一规则;N+1 缺快照或核不了 → N 按自己的数建单(不无限等)。代价:余额问题最晚晚一天报出来。
6. **核不了**:任一端缺快照 → 涉及它的窗口都「核不了(缺 X 的余额快照)」,**不跨缺口合并计算**;窗口里有实付或手续费未知的入账单(运营「确认到账」路径不带通道手续费)→「核不了(N 笔入账单手续费未知)」,不猜(T10d 接入合同费率后可改用合同价)。早于这个 (租户, 通道) 第一张快照的窗口不算缺(粗核还没开始),不写结论行。
7. **建单**:维度 `D06`,细类 `balance_up` / `balance_down`(严重、**不自愈**:`KIND_REGISTRY` 两者 `selfHealable: false`,系统自愈巡检根本不取这两类);去重键 `D06:<细类>:<通道>:<窗口前一张快照的 snapshotDate>`,每个窗口最多一张。快照写两张快照的日期 / 时刻 / 余额、我方实付 / 手续费 / 净额合计与笔数(单号最多 200 个)、容差、是否经过边界合并、判定那一刻已扣掉的商户出金合计与单号(T10e);`balance_down` 附提示:先到余额粗核页签登记出金并经第二人批准,已建的单再到差错台以「登记为商户出金」关闭。
8. **不接熔断**(登记表 D06 `circuitBreaker: false`,`reconCircuitBreakActions.ts` 不登记 D06):一个 (租户, 通道) 一天最多一张单,批量熔断防的「一轮几百张」在这里不存在;熔断反而会把唯一的一张严重单挡在横幅后面。
9. ~~商户出金不在取数里扣~~ **勘误(T10e,2026-09-28,D-556 / D-562 / D-563)**:我方变化量 = 入账净额 − 窗口内**已生效**的商户出金登记合计(见下一小节);判定那一刻还没批的不算,**容差不因出金变化**。晚于建单才批准的登记,走差错台「登记为商户出金」关单 —— 登记合计与差额在容差内时一人即可关(PO 定 A),否则照旧复核(D-447)。窗口两两不相交(左开右闭),一笔登记只落进一个窗口,不会重复扣。
10. **限频**:查余额与查单共用 `sgpay.ts` 请求层按商户号的 2 秒间隔闸(PRD 把 ≥ 2 秒写在余额那一行,文档没说是否共用额度,按共用处理),余额粗核低优先级,到账兜底轮询与后台反查先走;后台「测试连接」默认高优先级,只是可能多等一个间隔。
11. **能力声明**:`reconChannelCapability.ts` 法币能力表加 `balanceReconImpl`(`SNAPSHOT_COARSE` / `NOT_IMPLEMENTED`),定时任务只跑「余额查询 ✅ 且已实现」的通道(`fiatBalanceReconReady`),守卫钉着「声明已实现 ⇒ 适配器有 `balanceOf`」。

**已知风险(未实测)**:`balance` 单位按「元」解析;`balance` 是付款即入还是结算才入,文档没说 —— 本实现按付款即入,若实际结算才入,每个窗口都会差约一整天的入账、每天报严重单,首次真实运行先核这一条(见 `docs/integrations.md` 支付渠道一行)。**明确不做**:快照展示页(归资金监控页或 T11)、合同费率(T10d)、`MISMATCH` 单一出口与日汇总(T10b)。

文件:`src/lib/fiatBalanceSpec.ts`(判定纯层,守卫 `test/fiatReconSpecChannelNeutral.test.ts` 扫描面含它)· `src/lib/fiatBalanceRecon.ts`(IO 层与调度入口)· `src/lib/fiatChannelAdapter.ts`(`balanceOf` / `queryBalance` 两个可选方法位)· `src/lib/fiatAdapters/{sgpay,sgpayQuery}.ts` · `src/lib/sgpay.ts`(余额接进间隔闸)· `src/lib/reconEvidence.ts`(快照写入可带 `takenAt`、按日期读快照)· `src/lib/reconRuleRegistry.ts`(D06 登记)· `src/lib/reconChannelCapability.ts` · 定时任务四处协同登记。E2E `scripts/e2e-fiat-recon-d06.ts`,验证记录 `docs/campaigns/2026-09-02-对账优化/verify/t10c/`。

### 商户出金登记:登记 → 第二人批准 → 余额粗核从差额里扣掉(2026-09-28,战役「对账优化」T10e,台账 D-556 / D-560 / D-562 / D-563)

运营从通道商户余额提钱,余额粗核看到「余额比我方应得少」。改前每次提现都开一张 `balance_down` 严重单、要人工关(一律复核);现在先登记、批准后判定时自动扣掉。

1. **登记**(`POST /api/admin/reconciliation/fiat/merchant-withdrawals`,`recon.manage`,租户只信会话):金额(展示单位,服务端经 `money.ts` 换最小单位)**= 商户余额实际少掉的数**(进余额时已扣通道手续费,出金同理只填一个数,**不设手续费字段**,D-562)· 币种须等于该通道余额快照的币种(还没有快照时取适配器声明的币种)· 出金时刻(不能晚于现在)· 通道侧出金单号(必填)· 备注。校验口径在纯层 `merchantWithdrawalSpec.validateRegistration`,拒绝一律 400 + 可读原因。
2. **提交审批**(桥接 `merchantWithdrawalRegister.registerMerchantWithdrawal`,照 `reconCloseReview.ts`):先插一行 `PENDING` 登记,再提交统一审批闸动作 `recon.merchantWithdrawalRegister`(**固定开启**、下限 1,提交 `recon.manage`、批准 `approvals.review`,提交人不能批自己的),回写审批单 id。**插行与提交审批不在同一事务**(审批内核自开写入,不改内核做不到):提交失败 → 当场把孤行作废;连这一步也没跑成(进程崩溃)→ 重登时「没挂审批单、插入已超过 1 分钟」的待批行视同可作废(1 分钟内 = 可能还在提交途中,回 409「正在提交」)。挂审批单失败(这一行已被同单号重登作废)→ 撤回刚提交的审批单,不留孤单。
3. **生效**:另一人在审批中心批准 → `recon.merchantWithdrawalRegister.execute` 只调 `merchantWithdrawals.confirmRegistration`:条件更新**只翻「待批且挂着审批单」的行** → `CONFIRMED` + `confirmedAt`;翻不到(已作废让位 / 已生效)→ 抛业务错,审批单落 FAILED 并通知提交人。审批内核的行锁让两人同时批只有一人认领执行,这里的条件更新是第二道。
4. **同单号防重**:占位列 `activeExternalRef`(照 `ApprovalRequest.activeDedupeKey`)+ `@@unique([tenantId, channel, activeExternalRef])`,同单号并发登记另有事务级 advisory lock。旧行已生效 / 审批还活着 → 409;旧行审批已驳回 / 过期 / 撤回 / 执行失败 → 同一事务里旧行翻 `VOID`、清占位、插新行。**只追加 + 状态单向**,金额 / 时间 / 单号不改,登记错了走「驳回后重登」。「已驳回 / 已过期 / 已撤回 / 执行失败」不落库,列表按审批单状态推导(`displayStatusOf`)。
5. **D06 扣除**:`fiatBalanceRecon.windowOurs` 按 (租户, 通道, 币种, `status = CONFIRMED`, `withdrawnAt ∈ (前快照.takenAt, 后快照.takenAt]`) 直接读登记表求和(`merchantWithdrawals.confirmedWithdrawalsInWindow`,**不 import 审批内核**),填进纯层 `WindowOurs.merchantWithdrawnMinor`;`judgeBalanceWindow` 差额 = (入账净额 − 已生效出金) − 对方变化量;边界合并时两段出金一并累加(`addOurs`)。一致且扣过出金的窗口,结论行写明扣了多少。页面「已登记出金」列与判定同一个 `windowOurs`(读的是此刻已生效的合计,判定之后才批准的会显示、但不改已下的结论)。
6. **来得及 / 来不及**:窗口终局结论在后一张快照之后(约出金后第二个通道日切 + 30 分钟,见上文第 5 条边界合并);在此之前**批准**的登记自动扣掉、不建单。晚于建单才批准的 → 第 7 条。登记弹窗里写明这句时限。**不回头重判已终局窗口**(`balance_down` 不可自愈,保持)。
7. **晚登记(PO 定 A)**:`balance_down` 单用「登记为商户出金」关单时,`reconExceptions.closeException` 按单上快照的窗口(`creditedFrom` / `creditedTo`)、通道与容差读该窗口已生效登记合计,交给 `needsReview`(新入参 `merchantWithdrawal`,纯函数不碰库,判据 `merchantWithdrawalSpec.withdrawalExplainsDiff`):|合计 − 单上差额| ≤ 容差且合计 > 0 → 一人即可关,关单备注自动附上命中的登记单号;否则照旧一律复核。取不到窗口(老单 / 非 D06 单)→ 照旧复核。
8. **不动钱**:登记、审批、扣除、关单都不写分录、不改余额与订单;`merchantWithdrawals.ts` / `merchantWithdrawalSpec.ts` 在 `test/reconExceptionImportGuard.test.ts` 的扫描面里。

文件:`src/lib/merchantWithdrawalSpec.ts`(口径纯层,通道中立守卫扫描面含它)· `src/lib/merchantWithdrawals.ts`(服务层)· `src/lib/merchantWithdrawalRegister.ts`(提交审批的桥接)· `src/lib/approval{Spec,Labels,Actions,OutcomeText}.ts`(动作登记)· `src/app/api/admin/reconciliation/fiat/merchant-withdrawals/route.ts` · `src/app/admin/reconciliation/fiat/{MerchantWithdrawalPanel,BalanceCoarseTab}.tsx`;测试 `test/merchantWithdrawalSpec.test.ts`;E2E `scripts/e2e-fiat-merchant-withdrawal.ts`,验证记录 `docs/campaigns/2026-09-02-对账优化/verify/t10e/`。

## 法币通道费率核对(D21):合同价快照 × 逐笔核实扣手续费(2026-09-28,战役「对账优化」T10d,PRD `docs/prd/2026-09-22-reconciliation-system.md` §3.0.4 · 第 349 行,台账 D-538)

D05 比的是「通道说扣了多少手续费」和「我方入账时记下的手续费」是否一致,两边抄同一份回执,**通道多扣了也照样一致**。D21 回答的是另一个问题:**通道实扣的手续费,是不是按我们签的合同价扣的**。

1. **合同价在哪配**:后台「资金托管 → 法币支付」的通道表多了两列「费率 %」「每笔固定费(元)」,按子通道编码存进 `tenant.config.fiatPay.sgpay.contractFees = { <编码>: { rateBps, fixedMinor } }`。
   - 费率换算成万分点,1.85% 存为 185;固定费存为分的字符串。
   - 两格都空 = 这个子通道不配;只填一格,另一格按 0;同一编码两行不同价会报错。
   - 换算只有一处:`sgpaySpec.parseContractFees`。
2. **改合同价走放松管控审批**:登记在资金闸 `GATES` 的 `fiatPay.sgpay.contractFees`,方向 any,新设、改价、删除都算。
   - 整次保存经 `saveTenantConfigWithRelaxGate`:闸开着时**只有合同费率这一格转审批**,域名、限额、通道开关照旧立即生效。已有一张在等批时再改,整次拒绝(409)。
   - 审计按编码记改前 / 这次要的费率(`contractFees.before/after/pendingApproval`)。刻意不写整份 changes:sgpay 子树里有签名密钥的密文。
   - `fiatPay.ts` 不 import 那道闸(对账复核的 import 闭包不许到达记账执行层),只出一个「保存计划」(`planSgpaySave`),由后台保存接口交给闸执行。放行开关 `allowContractFeeChange` 只在那一个调用点传,守卫见 `test/fiatFeeSpec.test.ts`。
   - 不经闸的直写路径(`saveSgpayConfig`,只剩 E2E 夹具在用)遇到合同费率变化一律拒绝。
3. **下单时拍快照**:`createSgpayOrder` 把**下单那一刻**该子通道的合同价写进订单 `metadata.contractFee`,和锁牌价同一个道理。之后改合同价不影响已下的单,复核只读快照,不读当前配置。
   - 没配合同价的子通道、合同费率上线前的老单,都没有快照 → D21 判「核不了」,原因写明,不拿当前配置顶替。
4. **判定**(纯层 `fiatFeeSpec.ts`,不认识任何通道名;子通道编码由适配器翻成通用字段 `subChannel`,快照翻成 `contractFee`):
   - **合同费** = 实付 × `rateBps` ÷ 10000,**四舍五入**到分,再加每笔固定费。全程 BigInt;取整方式与容差都从规则登记表 D21 读。
   - **实扣手续费**优先取本轮 D05 的对方查单(本轮查到的,或此前已存证的);对方没有就用我方入账时记下的;两边都没有 → 核不了。
   - **实付与实扣取同一方**:通道是按它收到的实付扣费的。
   - |实扣 − 合同价| ≤ 1 分算一致;超过 → `fee_diff`(一般、**不自愈**)。差额 = 实扣 − 合同价,正 = 多扣,负 = 少扣。
   - 只核已入账的单。
5. **挂在 D05 同一轮,不另查单**:`runD05ForTenantChannel` 判完 D05 后,对声明了 `feeReconImpl: 'PER_TX_CONTRACT_FEE'` 的通道(`reconChannelCapability.fiatFeeReconReady`)再跑一段 D21,直接用 D05 这一轮已经拿到的事实。
   - 同一张单 D05 已判「手续费不符」(回执两边都对不上)→ D21 跳过,不计入应核数,先处理 D05 那张。
   - D05 判的是实付不符 → D21 照判。
6. **结论与去重**:D21 单独落一行结论 `ReconRun`,维度 `D21:<通道>`,trigger 与 D05 同轮。差错单去重键 `D21:fee_diff:order:<订单id>`,复现只加 `seenCount`;两轮并发撞唯一约束时,先查到那一张再跳过(与 D06 同写法)。
7. **熔断**:门槛与 D01 / D05 同为 100(配错合同价会整批不符),熔断记录与 D05 各自独立。`reconCircuitBreakActions.ts` 登记 D21,放行 / 重跑都按熔断记录上的 trigger 重跑 D05 这一轮(重跑强制重新查单),取结果里的 D21 段。横幅标签 `D21 → 法币费率核对`。
   - 已知口径:熔断那一轮的结论行把全部候选计为「核不了」,沿用 `roundTallyUnderBreaker`。

**明确不做**:SGPay 手续费单位仍未实测(同 D05);按日汇总的费率报表(T11);其他法币通道的适配器。

文件:`src/lib/fiatFeeSpec.ts`(判定纯层,守卫 `test/fiatReconSpecChannelNeutral.test.ts` 扫描面含它)· `src/lib/fiatRecon.ts`(`runD21Segment`)· `src/lib/sgpaySpec.ts`(合同费率换算 / 读侧 / 展示)· `src/lib/fiatPay.ts`(`planSgpaySave` · 快照字段)· `src/lib/deposits.ts`(下单写快照)· `src/lib/fiatAdapters/sgpay.ts`(翻 `subChannel` / `contractFee`)· `src/lib/configAudit.ts`(GATES 登记)· `src/lib/reconRuleRegistry.ts`(D21 登记)· `src/lib/reconChannelCapability.ts`(`feeReconImpl`)· `src/lib/reconCircuitBreakActions.ts` / `reconCircuitBreakSpec.ts` · `src/app/api/admin/fiatpay/route.ts` · `src/app/admin/config/SgpayConfigTab.tsx`。E2E `scripts/e2e-fiat-recon-d21.ts`,验证记录在 `docs/campaigns/2026-09-02-对账优化/verify/t10d/`。

## 法币渠道对账页:逐笔复核 / 余额粗核 / 费率核对三个只读页签(2026-09-28,战役「对账优化」T11b,台账 D-550)

**看哪里**:`/admin/reconciliation/fiat`,页签顺序 逐笔复核(默认)· 余额粗核 · 费率核对 · 流水文件核对 · 通道能力与盲区;`?tab=recheck|balance|fee|statement|capability` 直达,认不出回落「逐笔复核」。通道清单来自能力声明(`reconChannelCapability`)里接入了对应核对的通道。**全部只读,零写入,不重判**——页面上的每个结论都是 D05 / D06 / D21 那一轮落进 `ReconRun` 的那一行。

**读接口**:`GET /api/admin/reconciliation/fiat/runs?dimension=D05|D06|D21&channel=<通道>&from=YYYY-MM-DD&to=YYYY-MM-DD`,权限 `adminScope('recon.manage', { tenantOnly: true })`,每条查询带会话租户。维度只收三个前缀(`D01:TRON`、`D05:sgpay` 之类一律 400);通道必须是接入了法币对账的;起止要么都给、要么都不给(默认以通道日切的「今天」为终点最近 30 天),跨度 ≤ 62 天,超了 400。口径在 `src/lib/fiatReconRunsViewSpec.ts`(纯层;**T9a 起与通道无关的一半 —— 取最新一行 · 标签态 · 覆盖率 · 起止校验 · 日期加减 · 轮次中文 · 熔断判法 —— 抽到通用层 `src/lib/reconRunsViewSpec.ts`,法币层原名重新导出,行为不变;加密渠道对账页读同一份**,见下文「加密渠道对账页」)与 `src/lib/fiatReconRunsView.ts`:
- **一个(窗口日, 轮次)只给最新一行**:同一格跑过多次(T+1 重跑、熔断后重跑、D06 先「待下一窗口」后「超容差」)按 `finishedAt` 取最晚、同刻比 id(与 `reconEvidence.latestRun` 同一排序),另给「跑过几轮」。排序:窗口日降序,同一天 T+1 → T+7 → 月末。
- 每行:一致 / 不一致 / 核不了 / 待判四个数 · 覆盖率(应核 / 实核任一取不到或应核为 0 → 「—」,不写 100%)· 数据源 · 核不了原因 / 整轮错误 · 是否熔断中(同格最新一条 `ReconCircuitBreak` 为 OPEN)· 未关闭差错单数(按细类分项)。
- **标签态只读四个数**:熔断中 → 整轮异常 → 有不一致 → 有核不了 → 有待判 → 一致;「一致」只在其余三格全 0 时出现,应核为 0 的由三态原语 `AuditTag` 改写成「无对象」(非一致不许绿)。
- **「未关闭」= OPEN / CLAIMED / PENDING_REVIEW**,与差错台两个视图读同一份常量 `reconExceptionSpec.UNCLOSED_RECON_EXCEPTION_STATUSES`。D05 页签数 D05 + D20(三方闭合同窗口),按 `orderId` 回查本通道 FIAT 单归属;D21 只数 D21;D06 按 `d06DedupeKey` 对上窗口。
- **D06 另给两端快照**:起点 / 终点 `ChannelBalanceSnapshot`(余额 + 拍照时刻,缺一端 = 「缺快照」)· 期间我方应得 Σ(实付 − 手续费)· 对方余额变化 · 差额 · 容差 —— 调 D06 判定用的同一份函数(`fiatBalanceRecon.windowOurs` · `judgeBalanceWindow`),不在页面另写口径。
- **D21 另给「在用但没配合同价」的子通道**(通道登记表 `CONTRACT_FEE_GAPS`,SGPay = 玩家可选子通道减去已配合同价的),费率页签顶部提醒并链到资金托管页「法币支付」页签去配。

**余额粗核的「商户出金」**:有 `balance_down` 未关闭单的窗口,页签顶部列出并提示先到本页「登记出金」登记并经另一人批准、已建的单再到差错台「登记为商户出金」关单。~~出金登记本单不做~~ **勘误(T10e,2026-09-28)**:登记入口已在本页签顶部,窗口行多一列「已登记出金」,见上文「商户出金登记」小节。

**差错台深链**:`/admin/reconciliation/exceptions?dimension=<Dxx>&kind=<细类>&window=<YYYY-MM-DD>`,拼与读同一份 `src/lib/reconExceptionDeepLinkSpec.ts`。差错台 `page.tsx` 解析后作为初始筛选交给客户端:带了任一格就开「全部」视图(已关闭的也看得到)、三格进表单初始值;认不出的格逐个丢掉,全丢 = 原默认视图。列表接口 `GET /api/admin/reconciliation/exceptions` 新增 `windowDay` 筛选(按 `ReconException.windowDay` 精确匹配,格式不对 400),差错台表单同步新增「窗口日」一格。三个页签每行「N 张 · 去差错台」按该行的维度 / 细类(唯一时)/ 窗口日拼深链;熔断中的行在说明列链到差错台顶部熔断横幅。

**列宽**:三张表每列写档位宽度,`scroll.x = sumColumnWidths(columns)`;「说明」列三张表都写 `COL_TEXT` 宽度 + 同一份截断设置 `REASON_ELLIPSIS`—— antd 只有在有列声明 `ellipsis` 时才用 `table-layout: fixed`,否则长原因会把「说明」撑开、其余列被压窄(实机量到过)。

**明确不做**:~~商户出金登记~~(T10e 已做,见上文「商户出金登记」一节;合入时改)· 日汇总(T11c 已做,见下一节)· 按日汇总的费率报表 · 其他法币通道的适配器。

文件:`src/lib/fiatReconRunsViewSpec.ts` · `src/lib/fiatReconRunsView.ts` · `src/lib/reconExceptionDeepLinkSpec.ts` · `src/app/api/admin/reconciliation/fiat/runs/route.ts` · `src/app/admin/reconciliation/fiat/{PerTxRecheckTab,BalanceCoarseTab,FeeReconTab,fiatRunsShared}.tsx` · `fiatReconTabs.ts`;测试 `test/fiatReconRunsViewSpec.test.ts` · `test/reconExceptionDeepLinkSpec.test.ts` · E2E `scripts/e2e-fiat-recon-tabs.ts`。

## 法币渠道对账页:日汇总页签(2026-09-28,战役「对账优化」T11c,台账 D-560;PRD §3.7 D07「每日」那一半)

**看哪里**:`/admin/reconciliation/fiat?tab=daily`,排在「余额粗核」之后。通道清单 = 能力声明里的全部法币通道(有适配器就能汇总,不看核对能力)。**只读,读时聚合**:每次打开现算,**不挂定时任务、不写 `ReconRun`**(D07 是展示与信号、不下一致 / 不符的结论,没有结论可记;修订 D-540 里「`ReconRun` 维度 `D07:<通道>` 只记跑过」的设想 —— 指挥官代定,PO 可推翻。对账日历需要时自己读这张表的取数函数)。D07 的「实时」那一半(入账当场标金额不符并建差错单)在 `fiatMismatch.ts`,见「法币「金额不符」单一出口」一节。

**读接口**:`GET /api/admin/reconciliation/fiat/daily?channel=<通道>&from=YYYY-MM-DD&to=YYYY-MM-DD`,权限 `adminScope('recon.manage', { tenantOnly: true })`,每条查询带会话租户。通道必须接入了法币对账(否则 400);起止要么都给、要么都不给(默认以通道日切的「今天」为终点最近 14 天),跨度 ≤ 31 天,超了 400。起止校验与三个结论页签是**同一个函数**(`fiatReconRunsViewSpec.resolveFiatRunsRange`,本单给它加了可选的跨度 / 默认天数参数,不传 = 原来的 62 / 30)。

**口径**(纯层 `src/lib/fiatDailySummarySpec.ts`,在 `test/fiatReconSpecChannelNeutral.test.ts` 扫描面里,不许出现具体通道字样):
- **一行 = 通道 × 通道日**,区间内每一天都有一行(没入账 = 全 0),降序。一张单归哪天看 `creditedAt` 落在哪个通道日(`fiatWindowBounds`,适配器给日切,SGPay UTC+8;**不按租户时区**)。
- 对象 = 本租户本通道 `CREDITED` + `REVERSED` 的法币单。**冲正单按入账日算进当天,另列「其中已冲正」**(PO 定 A,D-557;与 D06 余额粗核同一口径:钱在付款那一刻进了通道)——所以笔数 / 实付合计 / 入账美元**含**事后被冲正的单,「其中已冲正」是它们里面的一部分。
- 实付 / 手续费一律经适配器 `ourFact()` 取,状态**按「已入账」翻**(照 D06 `fiatBalanceRecon.windowOurs` 的做法;按当前状态翻的话冲正单的实付 / 手续费会是 `null`,当天实付就少了这笔)。通道侧没留实付记录的单(运营「确认到账」)实付回落到入账凭证的来源金额(`fiatRecon.journalSourceAmounts`,D05 / D06 同一函数);手续费没有来源 → 未知。
- **实付未知 / 手续费未知单列计数,不当 0**:合计只加已知的;实付合计与手续费合计**各自**按「自己那一项已知」计入(一张单实付已知、手续费未知 → 实付进、手续费不进)。逐单求和只有 `fiatBalanceSpec.sumOurs` 一份:本单给它加了 `paidKnownMinor` / `feeKnownMinor` 两格(返回类型 `OursTotals`,跨批相加 `addOursTotals`),D06 读的净额 / 实付 / 手续费三格(只算两项都已知的单)不变。
- 入账美元 = Σ`creditedUsdCents`(冲正不清零这一列)。金额不符 = `reconStatus = MISMATCH` 的笔数(唯一写入口 `fiatMismatch.mismatchColumns`)。
- 每行带回金额不符 / 已冲正两格的单号(各封顶 50 张,超了标「只列前 N 张」)。

**取数**(`src/lib/fiatDailySummary.ts`):逐天查 `creditedAt ∈ [日界, 次日日界)`,天内按 `id` 游标每批 500 张翻到尽头(登记在 `test/scaleGuard.test.ts` 的游标分批表),每批只留累计值;不一次拉全区间订单。

**可点项**:「金额不符」点开是这一天的单号 + 「去差错台(D05 · 金额不符)」—— 深链用 T11b 的 `reconExceptionDeepLinkSpec`,**不带窗口日**:入账当场建的金额不符单(`fiatMismatch.openFiatMismatchExceptions`)不记 `windowDay`,带上就筛成空表,所以差错台里是全部金额不符单、不限这一天,按单号找。「其中已冲正」点开只给单号(冲正不是差错,没有差错单可跳;充值订单列表不收地址参数筛选、且它的日期筛选按建单时间与租户时区,落不到「这个通道日」),到「充值订单」按单号搜索看冲正原因。

**列宽**:每列写档位宽度,`scroll.x = sumColumnWidths(columns)`,表格声明 `tableLayout="fixed"`(这张表没有长文本列,不借 `ellipsis` 触发固定布局)。

**明确不做**:定时任务 / `ReconRun` · 改入账 / 冲正 / 金额不符判定 · 商户出金登记(T10e)· 导出 · 新增模型。

文件:`src/lib/fiatDailySummarySpec.ts` · `src/lib/fiatDailySummary.ts` · `src/lib/fiatBalanceSpec.ts`(`OursTotals` / `addOursTotals`)· `src/lib/fiatReconRunsViewSpec.ts`(起止校验加可选参数)· `src/app/api/admin/reconciliation/fiat/daily/route.ts` · `src/app/admin/reconciliation/fiat/DailySummaryTab.tsx`(`fiatRunsShared.RangeBar` 加上限参数);测试 `test/fiatDailySummarySpec.test.ts` · E2E `scripts/e2e-fiat-recon-daily.ts`,验证记录在 `docs/campaigns/2026-09-02-对账优化/verify/t11c/`。

## 加密渠道对账页:充值 / 提现 / 归集 / 地址余额与冻结四个页签(2026-09-28,战役「对账优化」T9a,台账 D-569)

**看哪里**:`/admin/reconciliation/crypto`(菜单「对账」组,差错台之后、法币渠道对账之前,权限 `recon.manage`),页签 充值(D01)· 提现(D02)· 归集(D03)· 地址余额与冻结(D04);`?tab=deposit|withdrawal|sweep|balance` 直达,认不出回落「充值」。每个页签里一个链选择:本租户启用的链(`custody.liveNetworks`,与定时核对扫哪几条链同一个函数),再补上**库里有加密结论、此刻没启用**的链(标「已停用 · 历史结论」,停用前的结论不因停用而看不到)。**全部只读,零写入,不重判** —— 每个结论都是 D01–D04 那一轮落进 `ReconRun` 的那一行。

**读接口**:`GET /api/admin/reconciliation/crypto/runs?dimension=D01|D02|D03|D04&network=<链>&from=&to=`,`adminScope('recon.manage', { tenantOnly: true })`,每条查询带会话租户。维度只收四个前缀(`D05` / `D20` / `CHAIN` / `D01:TRON` 一律 400);网络只收链注册表 `networkSpec.NETWORK_SPECS` 里的(不手写一份);起止同法币页签(默认 30 天、≤ 62 天),**「今天」按租户日界**(`reportTzOf`,加密判定的窗口就是按租户时区切的;法币按通道日切),接口回 `tzOffsetMin`,区间条上写「窗口日按租户日界(UTC+8)」。口径:纯层 `src/lib/cryptoReconRunsViewSpec.ts`(白名单 · 维度拼法 · 差错单归链 · D04 列头)+ 通用层 `reconRunsViewSpec.ts`(与法币页签同一份)+ IO 层 `src/lib/cryptoReconRunsView.ts`。
- **一个(窗口日, 轮次)只给最新一行**(同法币);数据源只会是「第三方 / 同源」(与资金托管页同一组词)。
- **D04 四个数含义不同**(`cryptoBalanceScreenSpec.screenTally`):一致 = 余额核对一致的项 + 冻结查询未拉黑的项 · 不一致 = 被发行方冻结 · 待判 = 余额对不上、归为覆盖存疑 · 核不了 = 读取失败或预算没轮到。页签列头写「无异常 / 被冻结 / 核不了 / 覆盖存疑」(悬停说明每格数的是什么),结论标签写「有冻结 / 覆盖存疑」;接口回 `countLabels`(D04 那一组;D01–D03 为 `null` = 沿用通用四词)。
- **未关闭差错单只数本链的**:差错单的维度是纯前缀(`D01`),链只在去重键里 —— 按去重键归链(`exceptionChainRef`:链上事实类键直接带网络;`…:order:<id>` 按订单回查网络;`…:withdrawal:<id>` 按提现回查网络;认不出的不计入任何一条链)。D01 页签另数 D20 订单账本闭合的单、D02 页签另数 D20 提现冻结凭证的单(同一轮建的)。
- **熔断中**:同格最新一条 `ReconCircuitBreak` 为 OPEN(判法在通用层 `openCircuitKeys`,法币页签同一个函数);说明列给「已熔断 · 去差错台处理熔断 →」,横幅在差错台顶部(`reconCircuitBreakSpec` 已登记 D01–D04)。

**「去差错台」**:深链带维度 + 细类(唯一时)+ 窗口日,拼法与法币页同一份 `reconExceptionDeepLinkSpec.openExceptionsDeepLink`。**差错台不能按链筛**(不给它加链筛选),页面在链接悬停、列头悬停与表格下方写明「差错台不区分链,会看到这一天所有链的该类单子」—— 所以页面上的张数(本链)可能少于落地后看到的条数(所有链)。

### 取数范围与地址明细(2026-09-28,T9b,台账 D-570 / D-572 / D-573)

**取数范围落库**(`ReconRun.scanPlan Json?`):链上取数每轮收尾(`chainEvidence.ts` / `chainEvidenceEvm.ts` 的 `finish()`,两条链族同一处)把本轮计划摘要写进 `CHAIN:<网络>` 那一行 —— 形状 `chainEvidenceSpec.EvidenceScanPlanRecord`:`version` · 模式(全扫 / 选址)· 计划数 · 全集数 · 截掉数 · 各档个数(金库 / 当天有动账 / 入过账轮转 / 没入过账轮转;全扫为空)· **本轮容量及其来源数值**(容量、每地址请求数、同源 / 第三方预算、第三方请求间隔、是否测试注入)。
- **只写在 `CHAIN:<网络>` 行**,D01–D04 行恒空;**全扫也写**(截掉 0),否则「没截断」与「没记录」分不清;早退轮次(没节点 / 地址集不完整,还没算出计划)留空。**只存数值,不含任何 key、key 哈希或 key 来源,不含地址清单**。结果对象里的 `scanPlan` 与库里存的是同一个对象。核不了原因里的「(选址:计划 N 个 / 全集 M 个,截掉 K 个)」后缀照旧保留。
- **读侧关联**:结论表每行取**同 (网络, 窗口日, 轮次) 最新一行** `CHAIN` 的 `scanPlan`(`cryptoReconRunsViewSpec.latestChainRunByCell`,排序同结论行),不复制到 D 行。四态:有记录 → 照数显示 · 取数行 `scanPlan` 为空 → **「未记录」**(本功能上线前的轮次或早退轮次,**不许当成 0 或全扫**)· 形状认不出 → 「无法解读」· 同格没有取数行 → 「—」(不借别的轮次的计划)。
- **页面**:四个页签都加「取数范围」列:`全扫 120 个` / `选址 200 / 计划 1,340(截掉 1,140)`(选址的第一个数是本轮真排的 = 计划 − 截掉),悬停给模式 · 全集 / 计划 / 实排 / 截掉 · 各档 · 容量公式 · 第三方间隔。**没有一档是绿色**:截掉 > 0 用警示色,记录了没截掉用普通字,其余灰字。文案与色调只在纯层 `cryptoReconRunsViewSpec`(`scanRangeText` / `scanRangeTone` / `scanRangeHint`),页面只调用。**地址余额与冻结页签**列头悬停写明:余额筛查不按这份计划读(它读「真收到过钱的地址 + 国库」),这一列只作同一天链上取数范围的对照。

**地址余额与冻结页签的展开明细**:行首「+」展开,两个分区各自分页、不截断(总数照实给),读 `GET /api/admin/reconciliation/crypto/d04-items?network=&windowDate=&section=doubt|frozen&page=&pageSize=≤100`(`recon.manage`,只信会话租户;网络白名单 · 窗口日格式 · 分区 · 每页上限之外 400):
- **覆盖存疑**:读 `ReconObservation`(维度 `D04:<网络>`、本窗口日;D04 只对余额对不上的项写观测),同一地址 × 代币只留最新一条,按事实键排序;列 地址(缩写 + 复制)· 代币 · 实读 / 应有 / 差额(按代币精度换算,换算只用 `fundsMath.formatBaseUnits`,悬停给最小单位)· 读取时刻。**接受的缺口**:观测按内容去重、不带「这一轮有没有再看到它」,同一窗口后一轮若已对上,旧的存疑观测仍在列(观测只追加);页面写明「同一项多次读取只列最新一次」。
- **被冻结**:读本租户该链**未关闭**(OPEN / CLAIMED / PENDING_REVIEW)的 `token_frozen` 单(去重键前缀 `D04:token_frozen:<网络>:`),**不按窗口日筛** —— 冻结是「此刻」的状态,次日仍冻结只累加复现、不另建单,按窗口日筛会让第二天起的行看不到它;每行 地址 · 代币 · 地址类型 · 冻结金额 · 折合美元 · 差错单状态 · 「去差错台」(维度 D04 + 细类 token_frozen + 该单窗口日)。单子关掉即不再列出。

**「无对象」只改写「一致」(D-573,法币 / 加密两页同一份)**:结论列交给三态原语 `AuditTag` 的对象数统一走 `reconRunsViewSpec.runTagCheckedCount` —— 只有「一致」传应核数(应核 0 → 灰色「无对象」),其余状态传空、照原状态显示。修的是法币页此前「应核 0 · 核不了 1」被藏成「无对象」的缺陷(加密页 T9a 已按同一规则写,现在收成一份)。`auditTriStateSpec` 本身不改,所以资金安全页「账本自洽」(T28 前在对账管理页)与平台偿付页两处直接调原语的地方行为不变。

**明确不做**(T9c 与后续):逐笔三方明细 · key 来源(租户 / 平台)按轮落库 · 历史回补执行器与入口 · 差错台按链筛选 · 另做按日笔数金额聚合(「日汇总」= 这张按日一行的表本身)· 新判定 / 新定时任务 · 把计划复制到 D01–D04 行 · 改选址算法或预算默认值。

文件:`src/lib/{reconRunsViewSpec,cryptoReconRunsViewSpec,cryptoReconRunsView}.ts` · `src/app/api/admin/reconciliation/crypto/{runs,d04-items}/route.ts` · `src/app/admin/reconciliation/crypto/{page.tsx,CryptoReconClient.tsx,CryptoRunsTab.tsx,D04ItemsPanel.tsx,cryptoReconTabs.ts}`(列与单元格复用 `fiat/fiatRunsShared.tsx`,`RangeBar` 的日界说明改由页面传入);取数范围写入 `src/lib/{chainEvidence,chainEvidenceEvm,chainEvidenceShared,chainEvidenceSpec,reconEvidence}.ts`;测试 `test/reconRunsViewSpec.test.ts` · `test/cryptoReconRunsViewSpec.test.ts` · `test/cryptoReconScanRange.test.ts` · E2E `scripts/e2e-crypto-recon-tabs.ts` · `scripts/e2e-crypto-recon-scanplan.ts`。

## 自托管中心链上对账:轮转 + 三态计数(2026-09-25,战役「对账优化」T16,台账 D-470)

`src/lib/centralRecon.ts`(定时任务 `central-recon`,每个自托管 `CentralInstance` 各跑一遍)——把实例上报的充值 / 出款记录与链上事实核对,原实现有两个问题:①候选行用 `NOT EXISTS` 挑「还没核过的」,同一批行会被反复挑中,排在后面的行永远轮不到(饿死);②遇到不支持的链 / 缺 `logIndex` 直接 `continue` 跳过,不留任何结论,下一轮还会再挑到同一批、还是跳过,永远产生不了「核过」的痕迹。

1. **轮转规则改成数据库排序,不在内存里排**:候选查询从 `NOT EXISTS` 改成 `LEFT JOIN "CentralRecon"`,仍然排除已经有 `ok`/`mismatch` 结论的行(这类行永久跳过,不重复核);未核过的(`checkedAt IS NULL`)排最前,其次按 `checkedAt` 从旧到新(`ORDER BY ... ASC NULLS FIRST`),`LIMIT` 不变(默认 20)。这样"没人管过的行"和"很久没被翻到的行"始终排在队首,不会被同一批新行反复插队饿死。
2. **核不了的行也要落一条结论**:原来 `continue` 跳过的两种情况(实例所在链本检查不支持、缺 `logIndex`)改成落库 `verdict: 'unverified'` + 一句能看懂的原因,并刷新 `checkedAt`——这样它们也会参与上面的轮转排序,不会因为"永远没结论"而被反复重新选中同一批。
3. **三态计数改成全量,不是本轮**:新增纯层 `src/lib/centralReconSpec.ts`(无 IO),`runRecon` 返回值与调度器汇总新增五个字段:`consistent`(核对一致)· `mismatched`(不一致)· `unresolvable`(核不了,即上面新落的 `unverified`)· `pending`(该核但还没轮到)· `objects`(总对象数)——这五个数是**该实例当前的全量存量**,不是"这一轮核了几条"(`checked`/`mismatches` 两个旧字段保留原语义不变,`cronDegraded.ts` 仍只读这两个判降级)。调度器把各实例的五个数相加汇总进 `SystemState['cron:central-recon']`。
4. **状态词**:纯函数 `centralReconState(summary)` 给「后台定时任务 → 服务状况」页面这一行的说明列生成一句话:`instances=0` → **无实例**;`objects=0` → **无对象**;否则给四个数的句子,例如「一致 10 · 不一致 1 · 核不了 3 · 待判 2」。无实例 / 无对象两档在状态列**不显示绿色「正常」**,按「未启用」同档处理(`src/lib/serviceHealth.ts` 的 `centralReconRowOverride`,复用 `cronSpec.ts` 里六合彩那一行已经在用的 `statusLabel` 覆盖机制)。**「核不了」只出现在说明句子里,不单独把状态染黄**——降级(橙色「没干成」)判据仍然只看 `mismatches > 0`,与本单之前一致(D-470 ②)。

**明确不做**(留给后续任务):核不了的行没有人工处理入口;`verifyDeposit`/`verifyPayout` 本身的核验逻辑不改;不接入平台账本差错台;已删除的中心页(平台侧central汇总页)不恢复。
## 对账页「卡单」三线计时口径(2026-09-26 至 2026-09-27,战役「对账优化」T27 第①段实证 + 第②段修复,D-487/D-488/D-496)

资金监控页(当时在 `/admin/reconciliation` 顶部「异常」区,2026-09-27 T29 起是独立页 `/admin/reconciliation/monitor`)三条卡单报警都按「距今多久没变」判定,**判定用什么时刻当"起算点"(计时锚),必须与写入侧"什么时候真的算变了"对齐**——第①段实证出两条对不上:

| 线 | 判定 | 计时锚 | 写入侧配合 |
|---|---|---|---|
| 充值长时间确认中 | `depositStuck.longConfirmingWhere`(阈值 `LONG_CONFIRMING_MIN=30`,`route.ts`) | `DepositOrder.updatedAt` | `deposits.ts#creditCryptoTransfer` 的 CONFIRMING 分支:**已在 CONFIRMING 且确认数没变就不写库**(状态从 CREATED→CONFIRMING、或确认数推进,才照写)。改之前扫链每轮无条件 `update`,哪怕值完全没变也会刷新 `updatedAt`,这条线在充值真卡住时反而**永远算不出来**(对账页恒显示"没有卡单") |
| 卡在待打款 | `payoutStuck.stuckQueuedWhere`(阈值 `STUCK_QUEUED_MIN=15`) | 有 `payoutFirstClaimedAt`(首次被签名器领取的时刻,领取后永不再变)就按它算;从没被领过的单退回 `updatedAt` | `withdrawals.ts#claimQueuedPayouts` 的原子领取(D-488,PO 选 A):TTL 到期后的重新认领只写 `payoutClaimedAt`(续租),不改 `payoutFirstClaimedAt`。改之前统一按 `updatedAt` 算,签名器领了单迟迟不回报、TTL 到期被反复重新认领时会反复刷新 `updatedAt`,这条报警在单子真正卡住时也**归零**——这条线对应的是**已经从玩家余额扣掉、还没打到链上的钱** |
| 已广播未确认(对照组,09-11 已修) | `payoutStuck.stuckSentWhere`(阈值 `STUCK_SENT_MIN=30`) | `Transaction.updatedAt` | `payoutWatcher.ts#noteCheckIssue`:诊断话内容没变就不写库(`payoutCheckNote` 相同则 `return`)。本单未改,列在这里只为三线对照 |

**页面显示的"卡了多久"与判定用同一个时刻**(T27b 第 4 条):资金监控接口下发 `anchorSource`(`firstClaimed` / `updatedAt`),`minutes` 按 `payoutFirstClaimedAt ?? updatedAt` 算;页面在待打款异常行显示「(自首次领取)」或「(自最后变化)」,不让判定与显示对不上。

**列表排序**:`payoutStuck.findStuckQueued` 因为 Prisma 排不出跨列的 `COALESCE(firstClaimed, updatedAt)` 升序,拆成「已领取」「从没被领过」两路各取最早的 `STUCK_LIST_TAKE` 条,再在内存里按统一锚合并——每一路自己的字段序恰好就是它那个子集在统一锚下的顺序,所以两路各自最早的 N 条,合并起来就是全体最早的 N 条(证明见 `src/lib/payoutStuck.ts` 文件内注释)。**两路查询的判定条件必须派生自同一份 `stuckQueuedWhere`**(D-496,2026-09-27 指挥官退回重做):第②段初版里两路各自手写了一份等价条件,与 `countStuckQueued` 共用的 `stuckQueuedWhere` 是两份不同代码,只是当时恰好算出同一个结果——下一个人改 `stuckQueuedWhere` 的时长判定时列表不会跟着变,会出现"页面说 N 笔、列表按另一套条件取"(合入清单第 6 条「两套并存」)。改法:两路各自的 `where` 都是 `{ AND: [stuckQueuedWhere(tenantFilter, olderThan, now), 路由条件] }`,时长判定只在 `stuckQueuedWhere` 里出现一次,路由条件只负责"分到已领取还是从没被领过哪一组",不重复判断"多久算卡住"。新增行为断言(同一组夹具下):列表条数必须等于 `countStuckQueued`,列表 id 集合必须等于按 `stuckQueuedWhere` 直接 `findMany` 出来的集合;证伪(双向)在改前的手写两路版本上让这两条断言变红,在改后的派生版本上验证它们保持绿。

**消费方核查结论(L-181,T27b 第 6 条)**:grep 全仓读 `DepositOrder.updatedAt`(`status=CONFIRMING`)与 `Transaction.updatedAt`(`payoutStatus in QUEUED/STALLED`)的地方,只有对账页这两条线自己在用;`reconExceptionEscalate.ts#gatherAwaitingCreditFacts`、`adminDepositList.ts`、`memberBadges.ts`、玩家钱包页等其余读 CONFIRMING/QUEUED 状态的消费方,只判 `status`/`payoutStatus` 本身,**没有任何代码把"又被扫链/领单写了一次"当成"这笔还活着"的心跳**——写入侧改成"内容没变就不写库"不影响它们。

文件:`src/lib/depositStuck.ts`(新,与 `payoutStuck.ts` 对称)、`src/lib/payoutStuck.ts`、`src/lib/deposits.ts`(仅 CONFIRMING 分支)、`src/app/api/admin/reconciliation/monitor/route.ts`(⚠️ 原在 `funds/route.ts`,T29 已搬家,见下一节)、`src/app/admin/reconciliation/monitor/MonitorClient.tsx`(⚠️ 原在 `ReconciliationClient.tsx`)。第①段实证 E2E `scripts/e2e-stuck-anchor-proof.ts` 第②段翻转成断言修复后的行为(不是只记结论),D-496 新增列表与真计数一致性断言;新增计时锚交叉核验格在 `scripts/e2e-payout-probe.ts` ⑤′;`test/scaleGuard.test.ts` 的截断登记随两路查询的变量改名同步。详情见 `docs/CHANGELOG.md` 2026-09-26 与 2026-09-27 两条同日条目、`docs/campaigns/2026-09-02-对账优化/verify/t27b/`。

## 资金追踪:按哈希 / 订单号 / 玩家 / 地址把一笔钱串成时间线(2026-09-29,战役「对账优化」T19a,台账 D-597 / D-598 / D-599,PRD `docs/prd/2026-09-22-reconciliation-system.md` §5.1 T9 · §4.5)

**只读、不动钱**。页面 `/admin/reconciliation/trace`(「对账」组),接口 `GET /api/admin/reconciliation/trace?type=hash|order|player|address&q=`,权限 `deposits.view`(PO 定,D-598 —— 给客服查「钱到哪一步了」;预置「客服」模板已带这个键,已有租户的客服角色要运营手动勾,见 `handover-deployment.md`)。租户只取会话。纯层 `src/lib/fundsTraceSpec.ts`,读层 `src/lib/fundsTrace.ts`。地址栏 `?type=&q=` 直达:参数合法就在服务端查好首屏,不合法照常空搜索框(D-599,调节表逐项链到这里;拼与读同一对函数 `traceHref` / `traceDeepLinkQuery`)。

- **怎么找种子**:哈希 → 本租户 `txHash` 命中的充值单 / 提现单 / 归集记录(归一走 `manualDepositSpec.txHashVariants`,与人工入账判重同一份:去首尾空白、原样 + 小写);订单号 → 我方充值单号 · SGPay 单号(`payerRef`)· 通道外部单号 · 提现单号(完整单号);玩家 → 完整用户名(不分大小写)或玩家 id;地址 → 充值地址 / 提现收款地址 / 归集转出地址(`0x` 开头不分大小写,TRON 原样),地址没有单据时也带出它属于哪个玩家。**不用** `findTxHashUse`(跨租户),**不复用**玩家端自助回扫(它会入账)。
- **节点来源**:充值单 · 链上观测(`ReconObservation`,维度 `CHAIN:<网络>`、事实键 `<哈希>:<序号>` 前缀匹配)· 凭证(订单的入账 / 结算 / 冲正凭证、提现的扣款凭证,金额 = 正分录之和)· 归集 · 提现申请 + 出款回执(已广播才有;单据上没有单独的出款时刻列,时刻取单据最后更新,节点上写明)· 差错单(按哈希 `chainRef` / 订单 / 提现 / 归集,按玩家查时加 `playerId`)· 审计摘要(按关联单据 id,在「最早节点前 1 小时 ~ 最晚节点后 30 天」窗内取,走 `[tenantId, createdAt]`,**不加 `AuditLog` 索引**)。按时刻升序,同一时刻按环节先后;同一行被两条路径找到只出现一次。
- **归集是推断的**:`SweepRecord` 没有订单外键 → 取「同一条链 · 同一充值地址 · 入账之后最近的那一次归集」,节点「依据」列标「推断」、说明写明依据。按哈希直接查到的那笔归集不算推断;按地址查到的归集只有被推为某张充值单的去向时才标推断。
- **没有链上观测不留空白**:加密单有哈希却没有观测时,按订单时刻所在的租户窗口日取那条链当天最新一轮取数:没取过 →「还没有链上取数记录」;取过 →「这个地址当天不在取数范围内,没有链上观测」并带当天选址 / 全扫规模(冷地址按轮转隔几天才扫)。
- **客服看得到什么**:与充值订单页同范围(玩家名 / 地址 / 哈希 / 金额)。每类节点的「明细」只从白名单列取(`TRACE_VISIBLE_FIELDS`)—— 审计的操作员邮箱与 IP、各单据 `metadata`(人工确认原因、审批确认内容、风控复核痕迹)、差错单快照 / 关闭说明 / 评论与附件一律不出读层;风控标记与审批单不读。
- **链接只给打得开的人**:每个节点链到它原本所在的页面(充值订单 / 交易记录 / 提现审核 `?id=` / 差错台维度·细类·窗口日深链 / 资金归集 / 加密渠道对账 / 审计日志),查看者没有目标页权限时不给链接、写明缺哪个权限。充值订单 / 交易记录 / 资金归集三页不读地址栏参数,落地后按提示里的单号搜;提现页 `?id=` 只预填单号、状态仍默认「待审核」,非待审核的单要切「全部」(提示里写明,改提现页进路线图)。
- **取数上限**:每类来源行各有上限(`TRACE_LIMITS`,充值单 / 提现单各 20 笔,取最近的),取满就在页头写明「只列了最近 N 条」—— 这是一次查询,不存在「下一轮接着取」,没列出的部分换按哈希 / 单号查或去列表页翻。
- **充值订单页的搜索不改**(子串、区分大小写,E2E ⑦ 钉着改前口径)。两套并存:追踪页按哈希是「完整哈希 · 大小写归一 · 精确匹配」,充值订单页是「子串包含」;共用的口径只有一份归一函数 `txHashVariants`(追踪页与人工入账判重共用);收敛条件:PO 决定充值订单页也要大小写归一时,直接改它的 `q` 条件去调同一个函数。

证据:单测 `test/fundsTraceSpec.test.ts`;E2E `scripts/e2e-recon-trace.ts`(链上全用桩);实机 `docs/campaigns/2026-09-02-对账优化/verify/t19a/live-verify.md`。

### 代玩家建单:客服当场点查一次,按结论建单或并进已有的单(2026-09-29,战役「对账优化」T19b,台账 D-597 / D-606,PRD §4.5 客服侧)

**只建单,不入账、不改订单状态**。资金追踪页「代玩家建单」按钮 + 弹窗(`ReportMissingModal.tsx`),接口 `POST /api/admin/reconciliation/trace/report`,权限 **`deposits.reportMissing`**(PO 定 B,D-606:专用键,弹窗在资金追踪页上,所以实际还要 `deposits.view` 才进得了页;预置「客服」模板两个都带,已有租户要手勾,见 `handover-deployment.md`)。租户只取会话。纯层 `src/lib/reconExceptionSupportClaimSpec.ts`(结论表唯一一份 · 判定 · 同形态单入参 · 重试步),服务 `src/lib/reconExceptionSupportClaim.ts`。

- **编排**(返修 r1 起**点查一律在事务外、锁外**,事务只做「加锁 → 复查 → 写」):解析玩家(用户名不分大小写或 id)与目标 → **限频**(每名操作员每小时 30 张,`persistentRateLimit` 键 `recon-support-claim:<租户>:<操作员>`,超了 429 并写明原因;不走审批)→ ⓪ **加密先查库:该玩家这笔哈希已有入账单 → 直接按 ⓪ 返回,不并进任何单、不点查**(2026-09-29 T8h-2,从点查那一步挪到并入判断之前 —— 否则 T8h-1 之前留下的 TRON「我方漏单」误报单会把早已到账的钱说成「正在处理」)→ ① 先无锁查**本租户未关闭(待处理 / 已认领 / 待复核)的单**挂着同一哈希(`chainRef` 按大小写两种写法)/ 同一订单,有就开短事务:**按租户 + 归一哈希(法币按订单)加 advisory 锁**、复查仍在 → 那张单加一条「客服代玩家反馈:<操作员> <时刻>」笔记、记审计「并进已有差错单」,**不点查**。**加密并进前先判单上快照记着的合约**(2026-09-29 T8h-2,**PO 定 A**,D-623;纯层 `decideExistingForClaim`,合约取法与判据只用 T8h-1 / T8g 那一份 `observedContractOf` + `tokenListingOf`,不点查、守 D-597):按建单先后并进第一张「不是清单外」的单(清单内、或取不到合约的 —— 如本卡的申诉单 —— 照旧并);挂着的**全是**清单外误报单(T8g 之前系统建的「我方漏单」)→ **不并入、不关那张旧单、不加笔记、不记审计**,返回 `not_accepted` + 「不收」话术,弹窗结论「同一笔已有未关闭的差错单,单上记着的币种本平台不收(没有点查,不建单)」;别的租户的单不算(查询带租户)→ ② 没有才在事务外点查一次(最长 8 秒)→ ③ 短事务:加锁 → 复查已有(点查期间别人建了**可并的**单就并进、丢弃本次点查结果;冒出来的只是清单外误报单则不拦,按点查结果建)→ 复查这笔是不是刚入账(是就按 ⓪ 返回)→ 按结论建单 → 笔记 + 审计「建单」。事务用全局默认选项(maxWait 5 秒 / timeout 15 秒)。并发两人可能各点查一次(只读、无害),单只有一张。已关闭的同键单按 `openOrRecur` 现行「复现」口径。
- **判定顺序**(纯层 `judge`,T41 起):点查到的转账先剔除「我方已入账」的 → 全部已入账判 ⓪;再剔除挂着低于最低额留痕单的(按日志序号配对,取数只在本租户 · 加密 · 这笔哈希 · 未入账的单里找,`take` 50 为防御上限)→ 剩下的为空判「低于最低充值额」;否则照旧判 ① / 还没确认。已入账优先于留痕;同一笔交易里一笔留痕、另一笔真没入账 → 照旧 ①(留痕只遮住它自己那一笔)。
- **点查**:加密复用 `payoutChainCheck.readPayoutTx`(只有它返回转账明细:收款地址 · 合约 · 金额 · 日志序号)。点查到的哪几笔「我方已入账」(本租户任何玩家的已入账单)由纯层 `creditedTransfersOf` 判:EVM 按日志序号比(行为不变);**TRON 不按序号比**(我方单记的是入账写入点的 `event_index ?? 0`,点查给的是回执日志下标,两者不是同一个数)—— 改调 T8h-1 那一份 `matchByTxAddressContract`(交易号 + 收款地址 + 合约,我方单一侧用同一份 `ourOrderMatchKey`,同交易同地址同合约的其余转账作竞争者,唯一命中才算;2026-09-29 T8h-2)。此前同一笔交易打给两名玩家、只有另一名玩家那笔入了账(序号 0)时,本玩家这笔若恰在回执第 1 条,会被说成「已入账」;法币只认 SGPay,`sgpayQueryDeposit` 当场 `high`、后台重试 `low`,经适配器 `queryKey` / `theirFact` 翻译。**一律包 8 秒超时**,超时 / 报错 / 限频 = 「点查失败」。给客服看的「核不了」说明是人话(「链上节点 / 支付通道没有响应或返回了错误,已记为核不了,系统会自动重查」),节点 / 通道原始报错(截到 200 字)只写进差错单系统笔记给运营看。不用 `findTxHashUse`,不复用玩家端自助回扫(它会入账)。
- **结论 → 建什么单 → 对玩家说什么**(`SUPPORT_CLAIM_CONCLUSIONS`,页面原样给客服):
  | 结论 | 建什么单 | 对玩家说 |
  |---|---|---|
  | ⓪ 我方已入账 | 不建单 | 「这笔已入账」+ 入账时刻 |
  | ① 确认成功、收款方是该玩家、我方未入账 | **与系统同形态的严重单**:加密 D01 `ours_missing`(去重键调 `d01DedupeKeyForChainFact`;**TRON 用取数层同一把无序号复合事实键** `chainEvidence.tronFactKey`「交易号:币:付:收:额」、快照 `logIndex: null` —— 与 D01 对真实 TronGrid 观测建的单逐字同键,同一笔转账只一张,自愈回查走 T8h-1 的无序号匹配;此前拿回执日志下标拼键,与 D01 对不上,同一笔两张单,2026-09-29 T8h-2)、法币 D05 `ours_missing`(去重键调 `d05RecheckDedupeKey` → `D05:recheck:ours_missing:order:<id>`),来源 `SUPPORT`;系统已建过 → 并进 | 「已确认收到,正在为您处理」 |
  | ② 地址不是该玩家的 / 金额与所说不符 / 还没确认(法币:单不是该玩家的 / 金额不符 / 通道处理中) | `player_claim_unverified`(一般),单上写明是哪一种 | 每种一句 |
  | 币种不是本平台在这条链上收的(加密;打到了玩家地址、但全都不是我方登记的合约)〔2026-09-29 T8g,PO D-616:原为 ② 建 `player_claim_unverified`,改为不建单;判据按合约,与 D01 共用 `tokenListingOf`〕 | **不建单**(接口 `outcome: 'not_accepted'`,弹窗「差错单:不建单」) | 「这笔转的币本平台不收,无法入账,也无法找回」(与充值页「转错币无法找回」同义) |
  | 低于最低充值额(加密;点查到的这笔在我方有「低于最低额留痕单」,即 `FAILED` 且 `metadata.skipped = 'below_min'`)〔2026-09-30 T41:原先只拿已入账单比对,看不到留痕单 → 判 ①、开严重单、对玩家说「已确认收到,正在为您处理」;而 D01 对同一笔判一致、不建单。判据改用 D01 那一份 `cryptoReconSpec.isBelowMinPlaceholder`,不另写〕 | **不建单**(`outcome: 'not_accepted'`,弹窗「低于最低充值额,按规则不入账,没有建单」);说明里写这笔金额(折美元)与留痕单上记的当时最低额,没记最低额时如实写「留痕单上没记当时的数」 | 「查到这笔转账,但金额低于最低充值额,按规则不入账」(不承诺退回或补入) |
  | ③ 查不到 | `player_claim_unverified`,标「查不到」 | 「未查到该笔交易,请核对哈希 / 订单号」 |
  | ④ 点查失败 | `player_claim_unverified`,标「核不了(点查失败)」,进重试 | 「已收到您的反馈,正在核实」(与 ③ 不同句) |
  `player_claim_unverified` 单的去重键带本卡前缀 `SUPPORT:claim:`(`crypto:<网络>:<哈希>` / `fiat:order:<id>` / `fiat:ref:<单号>`),快照 `oursSnapshot.supportClaim` 记结论、次数、最近点查时刻;维度 D01 / D05。
- **重试与自愈**(挂在现有系统自愈扫描 `selfHealOpenExceptions` 里,不加定时任务):`player_claim_unverified` 在黑名单里整格挡住 D01 / D05,**只按前缀 `SUPPORT:claim:` 放行**(与 D05 复核单同一做法,闸只有一份 `selfHealGateOpen`;没有前缀的一律 `no_resolver`、不点查)。放行的单:我方后来入账了 → 自愈关;标「核不了」「还没确认」的 → 距上次点查满 30 分钟才重查(`low`,每轮最多 50 张,按最近点查时刻轮转;点查在事务外,写回前在锁内复查这张单仍待处理 / 处理中、且最近点查时刻没被别的轮次改过,否则本次结果作废)→ 变成 ① 就按 ① 建(或并进)系统同形态单、本单自愈关并写「已转为 <单号>」;变成「不建单」一类(今天只有「币种不收」)→ 本单写一条系统笔记「后台重新点查:结论「核不了」→「币种不收」……这一类结论不建单,本单随之自愈关闭」、带回 `notAccepted`,自愈判定据此走现有 `autoClearException` 关单(状态「已自愈」+ 审计 `recon.exception.autocleared`;**不走审批、不通知**,先例是转成系统单 / 后来入账后原单自愈关;不改快照,关单撞冲突下一轮还会再查,2026-09-29 T8h-2 —— 此前只改快照上的结论、之后不再重查,这张单永远挂着);变成别的只改写单上结论、不关;「查不到」「地址不对」「金额不符」不重试、不自动关,留给运营人工关;建单满 **72 小时**写一条「自动重试已停止,请人工核」、不再点查。① 转过去的系统单沿用 D01 / D05 复核现成判据,本卡不改。
- **不通知玩家**;告警走 `openOrRecur` 现成的新单告警。差错单表没有「建单人」列,操作员记在审计(`recon.exception.support_reported` / `support_merged`)与单上第一条系统笔记。时限按 `dueAtFrom` 现行口径。

证据:单测 `test/reconExceptionSupportClaimSpec.test.ts` · `test/reconExceptionSelfHealSpec.test.ts`;E2E `scripts/e2e-recon-support-claim.ts`(链上与 SGPay 全用本地桩);证伪与实机 `docs/campaigns/2026-09-02-对账优化/verify/t19b/`。T8h-2 的三处修复:E2E 同一脚本 T①–T⑥(TRON 用 TronGrid 钱包接口本地桩,回执不带 `event_index`);证伪与实机 `docs/campaigns/2026-09-02-对账优化/verify/t08h2/`。

## 资金监控页:只读引用既有判定,不重写(2026-09-27,战役「对账优化」T29,PRD `docs/prd/2026-09-22-reconciliation-system.md` §5.1)

租户对账页原来是「偿付/账本」与「现在有没有钱卡住」两块业务混在一页。T29 把后者拆成独立的实时页 `/admin/reconciliation/monitor`(接口 `src/app/api/admin/reconciliation/monitor/route.ts` + 页面 `MonitorClient.tsx`),旧页 `/admin/reconciliation`(`funds/route.ts` + `ReconciliationClient.tsx`)只保留偿付/账本域 + 结算导入(⚠️ 2026-09-29 T28 起偿付/账本域也搬去「资金安全」页;同日 T18 起 `/admin/reconciliation` 改为「对账总览」、`funds/route.ts` 已删,见本册末节),不再计算或渲染任何"卡单/扫链/签名器/燃料"相关字段——两个接口分别有反向断言钉着"对方不许再算一遍"(`test/chainVisibility.test.ts`、`test/payoutDispute.test.ts`、`test/withdrawEntry.test.ts`)。

新页读的三类既有判定,**全部是 import,新接口里零重写**:

- **卡单三线**:`payoutStuck.ts`(`stuckQueuedWhere`/`findStuckQueued`/`countStuckQueued`/`stuckSentWhere`/`findStuckSent`/`countStuckSent`)+ `depositStuck.ts`(`longConfirmingWhere`)——与上一节 T27 的计时锚口径完全同一份,新页只是换了个文件名接着读。
- **各链扫描状态**:`custody.ts#liveNetworks` 骨架 + `chainCursor`/`chainScanStatus` 两张表 + `chainLagSpec.ts#chainLagSeconds`/`classifyLag`——与服务状况页的落后判定同一份纯函数,只是渲染在不同页面。
- **签名器心跳**:**不是**`custody.ts` 的 `observedAt`(核实过,那个字段只在国库地址变化时才写,不是每次领单都刷新,不能当心跳,也没有为此新增写入点)。真正的心跳源是 `api/internal/payouts/route.ts` 的 `GET` 里每次签名器轮询都无条件 `systemState.upsert({ key: 'signer:<tenantId>' })`——这个 key 此前只喂给服务状况页的 `serviceHealth.ts#heartbeat`,资金监控页复用同一个 key,三态(未启用 / 正常 / 停了)按轮询间隔 × 3 判定。

新增的**唯一**新判定是燃料水位(红/黄/绿/核不了四态):`src/lib/fuelMonitor.ts`(IO 编排层,注入取余额函数,便于 E2E 直调桩测)+ `payoutRetrySpec.ts#fuelLevel`(纯判定,扩展既有 `payoutFundsShortfall` 所在的文件,不是另起一份燃料换算)。公式(D-516 PO 定「方案 A」,以此为准):需求 = 未来 24 小时预计出款 + 归集笔数(近 7 日该链日均)× `PAYOUT_FEE_CAP`(按链族的单笔燃料保守上限);余额 < 当前排队所需 → 红,< 未来 24 小时预计需求 → 黄,否则绿;**余额取不到时返回 `unknown`,绝不当 0**(纯函数层单测 `test/payoutRetry.test.ts` 钉死这条边界,E2E `scripts/e2e-recon-monitor.ts` ②在真实运行时再桩测一遍红/黄/绿/核不了四态)。取余额复用 `solvency.ts` 的可注入 `NativeBalanceFetcher`/`defaultNativeBalanceFetcher`(只 import,未改动该文件)。

刷新模型:**手动刷新 + 进页取一次,不做自动轮询**(旧页原有的 30 秒轮询保持不变、不受影响)。

「需要关注」提醒被拆成两个不重叠的块(合入清单第 6 条「两套并存」的一个例子):旧页只剩 `solvency`/`audit`/账本相关三个条件;新页覆盖 `watcherStale`/卡单三线/`sweep.mismatchCount`/`signerConfigured`/燃料红黄——共用口径是"字段来自同一份判定函数",刻意不同的是"归到哪一页",收敛条件是 T28「资金安全」页上线后把旧页剩下的偿付提醒也一并吸收 —— **2026-09-29 T28 已吸收**:偿付 / 账本三个条件随两块卡片一起搬到资金安全页的「需要关注」,旧页不再有这块提醒。

## 偿付新口径:负债四块 · 冻结资产单列 · 「核不了」带原因(2026-09-28,战役「对账优化」T13a,PRD `docs/prd/2026-09-22-reconciliation-system.md` §3.15 + 台账 D-570)

每日偿付核对(`solvency-check`,`runSolvencyCheck`)回答「玩家来提钱时链上真的有那么多钱吗」。本节是它的**当前口径**(判据纯层 `solvencySpec.ts`,取数 `solvency.ts`)。

1. **负债(计入判定)= 玩家可用余额 + 未决提现 + 待领返佣 + 待领返水**(`totalLiabilityCents`,唯一取数点 `tenantLiabilityParts`,对账页「欠玩家」统计卡同源):
   - 待领返佣 = 各推广人 `REFERRAL` 账户**只取正数**余额之和(个人负值 = 撤单冲回了已领走的佣金、欠平台,不抵别人);
   - 待领返水 = `RebateSettlement` **先按玩家合计(计提 − 已领)、再夹到 0** 之和(一条 SQL 出一个数,不逐人拉回);
   - **门槛以下的也全算**(门槛只推迟领取);全部按租户聚合、不截断;单位均为 USD 分(返佣 / 奖金按结算币过滤)。
2. **或有负债(单列,不参与判定)**:锁定奖金 = `BONUS` 账户余额合计。未结算注单的潜在派彩不计。
3. **资产**:国库地址 ∪ 真入过账的充值地址上的稳定币,**国库与充值地址都逐币读**;命中本租户**未关闭** `token_frozen` 差错单的(链, 地址, 代币)那一格,本轮读到多少就挪进「冻结资产」、不进可用资产。多张单指同一(地址, 代币)只扣一次(每个读数只判一次);地址 / 合约比对不分大小写。「待归集」(`unsweptCents`)仍含充值地址上被冻结的币(它确实还在那里)。
4. **结论三级 + 原因**:`ok`(可用资产 ≥ 负债;有链没查到但下界已覆盖也算)· `insolvent`(可用资产 < 负债,且**从未有过法币入账**)· `unverified` + `unverifiedReason`:`partial_chains`(有链没查到且下界不够)· `fiat_deposits`(资产不足但**历史上有过任一笔法币入账**,含后来被冲正的 —— 法币的钱在通道商户余额里、链上看不到)· `no_known_addresses`(一个已知地址都没有,原 `skipped`)。两种原因同时成立时报 `partial_chains`(要修的故障优先)。
5. **法币累计净入金(参考数,不参与判定)**= `method=FIAT` 且 `status ∈ {CREDITED, REVERSED}` 的 `creditedUsdCents` 合计 − 其中 `REVERSED` 合计;不扣商户出金登记(人民币换美元属 D24,未做)。
6. **快照**(`SystemState solvency:<租户>` 的 JSON):`level` · `unverifiedReason` · `detail`(金额一律经 `money.formatUsdCents` 按美元两位写)· `assetsCents`(**可用资产**,已扣冻结)· `liabilitiesCents` · `playerBalanceCents` · `pendingWithdrawalCents` · `pendingReferralCents` · `pendingRebateCents` · `lockedBonusCents` · `frozenCents` + `frozenLines`(逐地址逐币)· `fiatNetDepositCents` · `hasFiatDeposits` · 原有 `unsweptCents` / `addressesChecked` / `failedNetworks`。
7. **读侧兼容(唯一一份)**:`readSolvencySnapshotLevel` —— 旧快照 `skipped` 读成「核不了 · 没有已知地址」,不带原因的 `unverified` 读成「部分链没查到」,认不出的级别当「还没核对过」;平台偿付页接口与租户资金安全页(T28;此前是旧对账页接口)都走它。标签词 `solvencyLevelLabel`;平台页「核不了」一律不绿(部分链橙 · 有法币入账蓝 · 没有已知地址灰)。
8. **平台信号**:`insolvent` → `reportCondition` critical(照旧);`cronDegraded` 的 `solvency-check` 只在「资不抵债」或「核不了 · 部分链没查到」时变黄,「有法币入账」「没有已知地址」不黄。summary 分开计数:`ok` · `insolvent` · `unverifiedPartialChains` · `unverifiedFiatDeposits` · `unverifiedNoKnownAddresses`(改前的 `unverified` / `skipped` 两个键不再写;上线后第一轮之前,服务状况页读到的是旧 summary,最长一天看不到旧的「部分链」黄 —— 接受)。给租户发站内信见第 10 条(T13b);webhook 规则 T13b 未改。
9. **不动钱**:不写分录、不拦提现、不改返佣 / 返水 / 奖金的发放逻辑,只读差错单。
10. **结论变化 → 给租户对账运营发站内信**(2026-09-28 T13b,台账 D-577,PO 过目照准 D-579;PRD §3.15 追补 ④ · §4.13):
    - **什么时候发**:每一轮逐租户比「上一轮快照的结论(级别 + 核不了原因)」与本轮结论(判定纯函数 `solvencySpec.solvencyNoticeDecision`)—— 变成**资不抵债**或**任一种核不了** → 发「偿付结论变为 X」;从非覆盖**恢复为覆盖** → 发「偿付已恢复」;核不了**原因之间互换**(如 部分链没查到 → 有法币入账)算变化;**结论不变不发**;**没有上一轮快照**且本轮不是覆盖 → 发一条,是覆盖 → 不发。**同一结论下缺口扩大不另发**(只比结论,不比金额)。上一轮快照一律经 `readSolvencySnapshotLevel` 读成新口径再比(旧 `skipped` = 核不了 · 没有已知地址,读不出来的当「没有上一轮」),不另写兼容。
    - **顺序**:先写本轮快照、**同一事务里**取回写之前的旧值(`solvency.swapSolvencySnapshot`:占位 `ON CONFLICT DO NOTHING` → `SELECT … FOR UPDATE` → 覆盖),再比较、再发信。两轮并发时后到的那一轮等前一轮提交、读到的旧值就是前一轮的新值 → 结论相同不发(**只发一次的保证是这把行锁**;平时还有调度器的运行中租约)。快照写失败则这一租户本轮不发信(下一轮会拿同一个旧值比,那时再发)。
    - **发给谁**:本租户持 `recon.manage` 的在职运营(`listPermissionHolders`,租户超管也算),逐人 `sendToOperator`(只有收件人自己的「我的通知」看得到,玩家看不到),发件人「偿付核对」。
    - **写什么**(`solvencyNoticeMessage`,纯层):结论(带上一轮结论)· 缺口或覆盖余量(有链没查到时写成下界并点名链)· 负债四项 · 可用资产(已扣冻结)· 冻结资产 · 法币累计净入金(仅有法币入账时,仅供参考)· 「先做什么」一句(与判定文案里的建议是同一句,单测逐条钉「是判定文案的子串」)· 去哪看(后台「资金安全」页 `/admin/reconciliation/safety`,T28 起;此前是「对账管理」页。收件箱是纯文本,地址写成文字路径、不可点;地址常量 `SOLVENCY_NOTICE_PAGE` 与菜单 / 页面路径由单测钉成同一个)。金额一律美元。
    - **失败信号**:单个运营发信失败不打断其余人与下一个租户;失败条数计入 summary `noticesFailed`(首例 `noticeFirstError`),`cronDegraded` 的 `solvency-check` 在 `noticesFailed > 0` 时变黄「偿付结论变了,但有 N 条站内信没发出去」。另计 `noticesSent` 与 `noticeTenantsNoRecipient`(结论变了但这个租户一个持权人都没有;只计数、不黄)。
    - **已知取舍:发信失败不重发**(D-579)。下一轮结论不变就不会再发,那一位运营这次变化就收不到 —— 靠黄灯让平台看见、转告;不建重发机制。
    - 平台 webhook 不变:仍只在「资不抵债」时 critical。
11. **呈现**(T13b):平台偿付页 `/platform/solvency` 每个租户一行 —— 结论 · 负债合计(悬停看四项)· 或有负债(锁定奖金)· 可用资产 · 冻结资产 · 法币累计净入金(参考,仅有法币入账时)· 待归集 · 账本自洽 · 最后核对(快照时刻原语 `SnapshotAt`:完整日期 + 多久前,超过 2 个周期 = 48 小时标「已过期」);行可展开看判定说明全文、冻结明细(链 / 地址缩写 / 代币 / 金额 —— 平台只给地址缩写)与没查到的链。旧快照没有分项时各格显示「—」。租户旧对账页只做最小修正:「链上可见资产」改名「可用链上资产(已扣冻结)」、旁边多一格「冻结资产」、「待归集」加悬停说明它含被冻结、仍在充值地址上的币,可能大于可用资产(分项的完整展示归 T28)。⚠️ **2026-09-29 T28 起这块整体搬到「资金安全」页**(见本册末节),旧页不再显示偿付。

文件:`src/lib/solvencySpec.ts`(判据、负债算术、法币事实、冻结目标、读侧兼容、标签、汇总;T13b 起还有发信判定 `solvencyNoticeDecision` 与正文 `solvencyNoticeMessage`)· `src/lib/solvency.ts`(`tenantLiabilityParts` / `tenantFiatDepositFacts` / `tenantFrozenTargets` / `checkTenantSolvency` / `runSolvencyCheck`,后者新增只给 E2E 用的 `opts.onlyTenantIds` / `opts.reportConditionFn` / `opts.sendNoticeFn`;T13b 的 `swapSolvencySnapshot` / `notifySolvencyChange`)· `src/lib/cronDegraded.ts`(`solvency-check`)· 读侧 `src/app/api/platform/solvency/route.ts` · `src/app/platform/solvency/SolvencyOverviewClient.tsx` · 租户侧(T28 起)`src/lib/reconSafetyPage.ts` · `src/lib/reconSafetyViewSpec.ts` · `src/app/admin/reconciliation/safety/SafetyClient.tsx`(T28 前是 `funds/route.ts` + `ReconciliationClient.tsx`)。E2E `scripts/e2e-solvency.ts` · `scripts/e2e-solvency-notify.ts`(T13b:发信条数与收件人读库、法币租户、旧快照、隔离、发信失败、并发、平台接口 HTTP),单测 `test/solvency.test.ts`,验证记录 `docs/campaigns/2026-09-02-对账优化/verify/t13a/` · `verify/t13b/`。

## 余额调节表(准版 · D22 加密 / D23 法币)· `recon_unbalanced`(2026-09-29,战役「对账优化」T15 第②段,台账 D-599 / D-600,PRD `docs/prd/2026-09-22-reconciliation-system.md` §4.8)

逐笔核对(D01–D06)各看一类单据;调节表从最外面兜一次底:**每个通道每天,我方账上应该有多少 ⇔ 对方(链上国库 / 通道商户余额)实际有多少**,中间的差逐项解释;解释不完就建一张严重单。第②段「算与判」,第③段调节页(第 13 条)。

1. **式子**(调节项统一记在我方一侧):**我方应有 + Σ(方向 × 调节项)[+ 期初] = 调节后我方 ⇔ 对方**。容差读规则登记表 `reconRuleOf('D22' | 'D23').toleranceMinor`(现为 0)。结论三态:平 · 不平 · **核不了**(我方 / 对方取不到,或任一入式调节项有金额取不到 —— **不当 0**)。
2. **我方应有余额 —— 唯一来源** `reconBalanceSheet.channelExpectedBalance(租户, 通道键, 截止时刻)`(调节表「我方余额」、D22「应有余额」、T21 期初分录将来都调它;调节表内部走同一个聚合函数,E2E ⑥ 直接断言同一个值):
   - **加密**(通道 = 链 × 代币)= Σ 计入的入账(已入账 + 低于最小额留痕,判据与 D04 共用 `cryptoBalanceScreenSpec.countedDepositWhere` / `isCountedDeposit`)− Σ 已扣款出款净额(净额与 D02 共用 `cryptoReconSpec.withdrawalNetBaseUnits`;已扣款 = `QUEUED / SENT / CONFIRMED / STALLED / DISPUTED`)。归集是通道内部搬运,不计。只算 `createdAt ≤ 截止时刻` 的单据;出款按 id 游标逐页取到尽头。出款缺代币精度 / 多币链上缺合约 → 取不到(核不了),不猜。
   - **法币**(链式)= 截止时刻所在通道日的**前一天**那张余额快照 + (前一张快照, 截止时刻] 的入账净额 − 其间已生效商户出金(复用 D06 的 `fiatBalanceRecon.windowOurs`,T10e 出金登记已在里面)。缺前一天快照 → 取不到。
3. **对方余额**:
   - **加密「准」版**(D-599 Q2)= **国库地址实读** + **充值地址段**。国库:EVM 钉「最新块 − 确认数」那一块(与 D04 同一个钉块,截止时刻 = 块时间);TRON 不能指定块,截止 = 读余额那一刻。**TRON 不加 D04 的 10 分钟缓冲**(偏离卡上「缓冲 10 分钟」:在途交易改为逐笔按哈希判是否已上链,见第 4 条,缓冲会把截止前刚到的钱错算成在途)。国库实读逐币落一张 `ChannelBalanceSnapshot`(`channel` = 通道键,`snapshotDate` = 窗口日,`raw` 带块号与逐地址余额)。充值地址段取 D04 的应有额(同一对判据按通道聚合:非国库地址上的计入入账 − 非 `MISMATCH` 归集),`coverageJson` 附当期 D04 覆盖率与覆盖存疑数。
   - **法币** = 当天那张 `ChannelBalanceSnapshot`(D06 拍的,本表不另拍);缺 → 核不了。
   - 由此加密式子化简为「对方 − 我方 = 国库 − Σ归集 + Σ已扣款出款 − Σ国库地址直接入账」:**充值地址一侧的差错两边一起抵掉**,所以 D01 / D03 的充值地址类差错只作附注(入式反而造出假的不平;正式版改读充值地址实际余额后再入式)。
4. **调节项与方向 —— 唯一一份方向表** `reconBalanceSheetSpec.DIRECTION_TABLE`(每项带「为什么是这个方向」):
   - 在途入 · 已确认待入账(已到国库)**+**;在途入 · 不明来款(未挂账 / 挂账中分两项)**+**(金额与张数只取 T12a 的 `unidentifiedInflowSummary`,不明来款差错单本身不再重复计);
   - 在途出 · 已扣款未上链 **+**(偏离 PRD 字面「对方一侧 −」:移到我方一侧写成 +,数学等价);EVM 按哈希查确认数 ≥ 本链确认数才算已在钉的那一块里,TRON 进块即算;`QUEUED / STALLED / DISPUTED` 视为未上链;查不了 → 金额未知 → 整表核不了;
   - 归集已记未上链 **−**(`PENDING` 归集按哈希判);
   - 已确认不追回(累计)按原单细类方向折成带符号的数(`confirmedUnrecoverableTotal`,逐项可点开);
   - 法币出金 · 待生效登记 **−**;
   - 差错单按 `exc:<维度>:<细类>` 登记:D02 出款「我方有对方无 / 重组撤销」+(金额取我方快照净额)、「金额不符」+、「国库去向不明的转出」−(金额取对方快照);D05 / D06 / D08 −(D08 正数 = 平台亏,D-599 ③;单位与通道币种不同 → 金额未知);D04 `token_frozen`、D21 费率不符、字段 / 状态不符、玩家申诉待核只附注;**表里没有的细类 → 整表核不了**(fail-closed,不猜正负)。已计入在途出的那笔提现,其出款差错单只作附注(不算两次)。
   - 法币链式只看**本窗口(前一天那个通道日)**的差错单与待生效出金登记 —— 更早的差异已经含在前一张快照里。
5. **差错单归通道**(`attributeException`):按细类解析去重键 / 快照,提现 / 订单类联查单据的网络与代币合约;账本类维度(D15–D19 · D22–D25)不进任何一张表;**解析不出 → 每张表附注一项「未知通道差错」**(单列,不入式,不加列)。
6. **期初口径 C**(D-600):某通道第一次**算得出**的那张表成为起算日,「对方 − 调节后我方」写进 `openingMinor` 并作常驻项「期初未解释差额」;之后每张表读回同一个值进式、不再报警。起算日锁在 (租户, 通道) 的事务级 advisory lock 里 —— 两天并发也只有一个起算日。法币一律链式,没有期初项。
7. **落库**:`ReconBalanceSheet` 只追加,同一 (租户, 通道, 日) 可有多行,**当前结论 = `createdAt` 最新一行**(`reconBalanceSheetRead.latestSheet`);`itemsJson` 金额十进制字符串、每项最多 200 条引用(差错单 / 提现 / 订单 / 归集 / 出金登记 id),不含地址与 key。**不写分录、不动余额 / 订单 / 提现 / 归集**。核不了 → 数据源健康 `sheet:<通道键>` 记 `unresolvable` + 原因;算得出 → 记 ok。
8. **不平 → 建单**:同一事务里 `openOrRecur` 一张 **`recon_unbalanced`**(维度 D22 / D23,严重),去重键 `<维度>:recon_unbalanced:<通道键>:<日>` —— 每通道每日至多一张,再不平 = 复现(`seenCount` 累加)。差额按差错单约定写「调节后我方 − 对方」(加密另折美分)。
9. **重算与自愈**(D-503):本租户有未关的 `recon_unbalanced`,且差错单 / 出金登记在那张表之后有变动(有人处置过)→ 定时轮对那一天重算一行(`mode: 'recompute'`,新的截止时刻);**当前结论为平 → 自愈巡检关单**(`reconExceptionSelfHealSpec` 只认 D22 / D23,事实由 `gatherReconUnbalancedFacts` 取);不平 / 核不了 → 不动;键认不出或那一天没有表 → 受阻。
10. **调度** `recon-balance-sheet`(每小时一轮,排在 `fiat-recon-d06` 之后):① 加密窗口日 = 租户日(此刻 − 25 小时,与 D04 同一个窗口),当天 D04 结论出了才算,最多等到窗口日结束后 12 小时,等不到就照算(覆盖说明附最近一次 D04);**定时轮每 (租户, 通道, 日) 只落一行**(锁内再查一次,已有就放弃本次结果);② 法币通道日「昨天 / 今天」,当天快照在了就算,到当天结束都没拍成 → 照算(核不了);③ 差错处置后重算(第 9 条)。**核不了进调度降级黄灯**(`cronDegraded` 的 `recon-balance-sheet`,带首例「通道 · 日期 · 原因」);不平不黄(已建严重单,走差错台升级)。`onlyTenantIds` 只给 E2E。
11. **接受的风险 / 近似**:① 法币按 `windowDay`(通道日)筛差错单,而链式窗口是「前一张快照 → 当天快照」(快照在日界后约 30 分钟拍),日界到拍快照这半小时里的单可能归到相邻窗口;② D05「对方有我方无」只按实付计、不含手续费;③ 准版对方余额里充值地址段是推出来的,那一侧的真实丢币本表看不见(D04 覆盖存疑兜着)。
12. **两套并存**(合入清单第 6 条):应有余额与 D04 **共用的口径**是「哪些入账计入 / 哪些归集不扣」(`countedDepositWhere` / `countedSweepWhere`,D04 的内存判据 `isCountedDeposit` / `isCountedSweep` 与之逐项一致,单测钉着);**刻意不同**的是粒度(D04 地址 × 代币、按预算轮转;调节表通道级、全量)。出款净额与 D02 共用 `withdrawalNetBaseUnits`。**收敛条件**:正式版改读充值地址实际余额时,充值地址段改取 D04 当轮逐项实读。

13. **调节页**(第③段)`/admin/reconciliation/close`(菜单「对账 → 余额调节」,`recon.manage`,只读):页面与接口 `GET /api/admin/reconciliation/close?from=&to=&channel=&outcome=` 读同一个 `reconBalanceSheetPage.loadClosePage` —— **只读落好的表,不现算**;每格(通道 × 日)取 `createdAt` 最新那一行(与第 7 条同口径,并显示本日算了几次);结论只取落库 `outcome`,「调节后我方 / 差额」只是把落库调节项按落库方向加总给人看。默认范围 = 本租户最新一张表往前 7 天,最多 31 天。**核不了**:我方 / 对方写「取不到」、结论格写 `unresolvedReason`(落库没写也要说出来),不显示成 0;**不平**:直达那一天的 `recon_unbalanced` 差错单;**期初**项标「起算日 X」—— 起算日与算表读期初走同一个 `reconBalanceSheetRead.findAnchorSheet`。逐张链接(`reconBalanceSheetViewSpec.sheetRefLink`):差错单 → 差错台 `?id=` · 提现 → 提现页 `?id=`(提现页状态筛选仍默认「待审核」,提示里写明切「全部」)· 充值单 / 归集 → 资金追踪 `?type=order|hash`(归集按库里哈希,查不到退回资金归集页)· 法币出金登记 → 法币渠道对账「余额粗核」页签;没有提现 / 充值查看权限的不给链接并写明缺哪个权限。**差错台 `?id=`**(`reconExceptionDeepLinkSpec` 拼与读同一份):列表只筛那一张(仍与租户条件 AND,别的租户的 id 查出来是空)、首屏服务端直出、详情抽屉自动打开。

文件:`src/lib/reconBalanceSheetSpec.ts`(纯层:通道键、方向表、归属、金额、在途判定、判定与期初)· `src/lib/reconBalanceSheet.ts`(执行层:`channelExpectedBalance` · `confirmedUnrecoverableTotal` · `runCryptoSheetsForNetwork` · `runFiatSheet` · `runReconBalanceSheetSweep`)· `src/lib/reconBalanceSheetRead.ts`(只读:当前结论 · 自愈事实 · 起算日)· `src/lib/reconBalanceSheetPage.ts` / `reconBalanceSheetViewSpec.ts`(调节页取数与展示)· 页面 `src/app/admin/reconciliation/close/`· `src/lib/reconExceptionSelfHealSpec.ts` / `reconExceptionEscalate.ts`(`recon_unbalanced` 自愈)· `src/lib/reconRuleRegistry.ts`(D22 / D23)· `src/lib/scheduler.ts` / `cronDegraded.ts`。E2E `scripts/e2e-recon-balance-sheet.ts`(算与判)· `scripts/e2e-recon-close-page.ts`(调节页 HTTP),单测 `test/reconBalanceSheetSpec.test.ts` · `test/reconBalanceSheetViewSpec.test.ts`,验证记录 `docs/campaigns/2026-09-02-对账优化/verify/t15/`。

## 资金安全页:偿付 · 账本自洽 · 单据↔凭证 · 资产端账实,只读汇总(2026-09-29,战役「对账优化」T28,PRD `docs/prd/2026-09-22-reconciliation-system.md` §4.12 / §5.1)

回答「付不付得出钱 · 账本自洽吗 · 账实相符吗」。页面 `/admin/reconciliation/safety`(菜单「对账 → 资金安全」,排在法币渠道对账之后、资金追踪之前;权限 `recon.manage`,只给租户自己看,平台身份 403),接口 `GET /api/admin/reconciliation/safety`。页面首屏(服务端直出)与接口调**同一个**读函数 `reconSafetyPage.loadSafetyPage(租户, 可见深链权限)`、过同一个序列化器;租户只取会话。**只读**:不写分录、不改余额、不改任何快照与差错单(E2E ⑨ 读前读后逐项比指纹)。

1. **偿付块 —— 与平台偿付页同一份快照**:负债与资产**一律读 `solvency:<租户>` 快照**(`solvencySnapshotView`,逐字段照抄平台偿付接口的映射,E2E ① 逐字段断言两边相等);旧对账接口那种「负债实时算(`tenantLiabilityParts`)、资产读快照」两个时刻拼在一起的读法**不沿用**。快照缺失 → 整块写「还没核对过」,**不显示 0**。冻结资产单列、不计入可用资产(快照里 `assetsCents` 本就已扣冻结,页面不再加回)。待归集读 `sweep-bychain:<租户>` 快照,链到归集页。
2. **账本自洽四类**(缓存余额与分录求和不符 · 凭证借贷不相抵 · 凭证跨了租户 · 系统账户重复行 —— 四个 D15 细类,清单与差错单登记表逐项一致,单测钉着):
   - **标题计数 = 本租户未关闭的 D15 差错单按细类的张数**(T14 每一条严重项建一张);**不读 `ledger-audit` 快照计数** —— 快照缺两类计数,本卡不补快照字段。快照只给整体标签(`AuditTag`)与核对时刻。
   - **明细**:T14 的明细函数按本租户收窄、打开页面时实时查,**只在那一类计数 > 0 时才查**(健康租户零额外开销),每类最多 50 条(`SAFETY_DETAIL_LIMIT`)。实时明细可能与每天一轮的计数差一轮(已修复的会少、新发生的还没建单),页面写明「完整清单以差错台为准」。
   - **跨租户一类两侧隔离**:凭证属于本租户 → 只写「牵连了 N 个外部租户」,不给对方账户;本租户的账户被别的租户凭证牵连 → 只列本租户自己那几条腿。投影在纯层 `crossTenantRowsForTenant`,别的租户的 id 不出纯层(E2E ③ / ⑧ 查两边响应体都不含对方 id)。
   - 每类一条深链到差错台(维度 D15 + 细类)。
3. **单据↔凭证闭合(D20)**:只给本租户未关闭的 `ledger_link_missing` 张数 + 深链到差错台 D20(加密 / 法币对账建的单)。本页不再列明细。
4. **资产端账实相符(D22)**:取本租户**最近一张**余额调节表那一天,调余额调节页自己的读函数 `loadClosePage` 取那一天各通道的当前结论,再用同一个 `outcomeCounts` 数平 / 不平 / 核不了 —— 与余额调节页同一个读法,不另写判定。深链到余额调节页那一天(不平一格带 `outcome=UNBALANCED`)。没有调节表 → 空态说明。
5. **需要关注**(页头):偿付资不抵债 · 核不了(部分链没查到 / 有法币入账,写原因)· **偿付能力核对当前不生效**(没有已知地址,判定层刻意不报警,所以要在这里说)· 账本核对严重 · 账本四类有未关单 · D20 有断链 · D22 最近一天有不平 —— 各列一条,能链的链过去。旧对账页的偿付 / 账本三个提醒条件已随之吸收(见上文「资金监控页」节末)。
6. **旧页拆迁**:旧「对账管理」页(`/admin/reconciliation`)删掉偿付 / 账本卡,换一条跳转提示;旧接口 `funds/route.ts` 只剩「充提按状态」三组数据(`deposits` / `withdrawalsByStatus` / `withdrawalsByPayout`,PO 2026-09-29 定 C:原样留着,由对账总览 T18 接走 —— ⚠️ T18 已接走并删除 `funds/route.ts`,见下一节),偿付 / 账本 / 待归集字段一律不再下发(E2E ⑥ 与单测反向断言)。偿付站内信「去哪看」(`SOLVENCY_NOTICE_PAGE`)与资金托管配置页的链接改指新页。
7. **两套并存**(合入清单第 6 条):偿付快照 → 展示字段的映射,平台偿付接口(`api/platform/solvency/route.ts`,内联)与本页(`reconSafetyViewSpec.solvencySnapshotView`)各一份。**共用的口径**:读的是同一条快照、同一个读侧兼容函数 `readSolvencySnapshotLevel`、同一个金额换算;**刻意不同**:平台要跨租户逐行、本页只一行且多一块待归集(本卡不许动平台接口);**收敛条件**:下次动平台偿付接口时改调 `solvencySnapshotView`,E2E ① 的逐字段相等断言在那之前钉住两份不漂。

文件:`src/lib/reconSafetyViewSpec.ts`(纯层:偿付 / 账本视图、四类清单与标签、跨租户投影、深链)· `src/lib/reconSafetyPage.ts`(读层,server-only)· `src/app/api/admin/reconciliation/safety/route.ts` · `src/app/admin/reconciliation/safety/`(`page.tsx` + `SafetyClient.tsx`)。单测 `test/reconSafetyViewSpec.test.ts`;E2E `scripts/e2e-recon-safety-page.ts`(①–⑥、⑧、⑨;⑦ 站内信地址在 `scripts/e2e-solvency-notify.ts`);验证记录 `docs/campaigns/2026-09-02-对账优化/verify/t28/`。

## 对账总览:只汇总各维度已落好的结论,不判定、不处置(2026-09-29,战役「对账优化」T18 第①② 段,PRD `docs/prd/2026-09-22-reconciliation-system.md` §5.1 T1 页)

回答「今天要处理什么 · 未核平的钱有多少 · 各维度现在是什么结论 · 最近 30 天哪天哪个维度没核平或没跑 · 数据源健不健康」。页面 `/admin/reconciliation`(菜单「对账 → 对账总览」,原「对账管理」页改造;权限键仍是 `recon.manage`,权限表里的显示名「对账管理」不动),接口 `GET /api/admin/reconciliation/overview?from&to`(`adminScope('recon.manage', { tenantOnly: true })`,平台身份 403;区间默认最近 30 天、最多 31 天,超了 400 且原因可读;按租户报表时区 `reportTzOf` 定「今天」)。**全程只读**:不写结论、不建单、不改熔断(E2E ⑦ 前后比对分录 / 余额 / 结论 / 熔断 / 调节表 / 差错单 / 订单 / 交易行数)。

1. **待办**:我的差错 · 待认领 · 待复核 · 超期 —— **直接调差错台的 `reconExceptionList.viewCounts`**,不另数(E2E ③ 同租户同时刻两边逐项相等)。卡在半路的钱只给「资金监控」的链接,不在总览另算卡单。
2. **维度清单**:按对账规则登记表 `reconRuleRegistry.ts` 列(守卫钉:登记表每个维度在总览各一次),另加 D07。结论来源四种:`ReconRun`(D01–D06、D21)· 余额调节表(D22 / D23,调余额调节页自己的 `loadClosePage` 同一次读)· 法币日汇总(D07,逐个有适配器的通道调 `fiatDailySummaryView`,读时聚合,**只是信号不是结论**:有金额不符 = 红,没有 = 灰「无金额不符」,不说「一致」)· 流水上传批次(D08,按批次核对,**不进日历**、卡片只写「按批次核对」与最近一批)。
3. **日历一格取哪一行**:读层 `reconOverview.latestRunsByWindow(租户, 维度前缀, from, to)` 一次取区间内本租户的全部 `ReconRun`,纯层 `latestRunPerCell` 按 (维度串, 窗口日) **跨轮次**取最新一行 —— 「哪一行更新」与各维度页共用 `reconRunsViewSpec.isNewerRun`(`finishedAt` 降序、并列比 `id`,D-473);T9c 回补的 `BACKFILL` 行与别的轮次一样按最新取。四个数 → 格子状态用既有 `reconRunState`,不另判。
4. **熔断格**:这一天该对象**任一轮次**有一条开着的熔断(`openCircuitKeys` 判「最新一条还开着」)就画熔断 —— 比「只看最新那一轮」更严:T+1 熔断没放行、T+7 跑出一致时总览仍是熔断,那张熔断还等着运营处理。
5. **汇总格取最差 · 没跑留空**:一个维度一行汇总当天各链 / 各通道,取最差(熔断 > 不一致 > 核不了 > 待判 > 无金额不符 > 一致);**没跑的日子留空,不画成一致**;接入了的对象里有的跑了有的没跑 → 「部分没跑」;**没有能力声明的对象不算「没跑」**(显示「未接入对账」,整行留空)。能力声明复用 `evidenceReady` / `fiatRecheckReady` / `fiatBalanceReconReady` / `fiatFeeReconReady` / `fiatAdapterOf`。行首展开看逐链 / 逐通道。
6. **维度卡片**:取每个对象**最近一个窗口日**的结论;**只有「一致」是绿**,其余(不一致 / 熔断 / 核不了 / 待判 / 降级 / 区间内没跑过 / 未接入对账 / 按批次核对 / 无对象)一律不绿。**降级黄只在展示层判**(核不了占比 > 20%,或连续 2 轮核不了):只影响颜色与提示,不写库、不建单、不改判定。「最近一轮」时刻按对账任务的窗口周期 `RECON_WINDOW_PERIOD_MS`(一天,`reconciliationPeriods.ts`,守卫钉六个对账任务键的唤醒间隔能整除它)判新鲜度。D07 卡片日期写**最近一个有金额不符的那天**(写区间末日会被读成那天有金额不符)。
7. **充提按状态**(页面底部三栏:充值按状态 · 提现单据态 · 提现出款态):原旧 `funds/route.ts:20-33` 的三个 `groupBy` **原样**搬进 `reconOverview.depositWithdrawalByStatus`,由总览接口下发;E2E ④ 用同一批夹具在改前(旧 `funds`)与改后(总览)各打一行 `④NORM` 逐字相同。**旧接口 `src/app/api/admin/reconciliation/funds/route.ts` 已删**(E2E ④ 断言 404),旧页三条跳转提示删掉(菜单已覆盖)。
8. **只手动刷新**:页头「刷新」按钮;不再像旧页那样 30 秒自动轮询(总览是按日结论,不是实时页;实时的是资金监控)。日期区间目前只能靠 URL `?from&to` 调,没有日期选择器。
9. **两套并存**(合入清单第 6 条):各维度页按 (窗口, 轮次) 逐轮一行,总览按 (维度, 窗口) 一格只取最新。**共用的口径**:`reconRunState` · `openCircuitKeys` · `isNewerRun` · `loadClosePage` · `fiatDailySummaryView` · `viewCounts` 各只有一份;**刻意不同**:总览回答「这一天这个维度现在是什么结论」,不回答「每一轮是什么结论」,熔断按任一轮次算;**收敛条件**:无 —— 两种粒度各有读者,总览不许另算四个数 / 另判平不平。
10. **旧链接改指**:差错关单审批摘要(`approvalActions.ts` recon.exceptionClose)→ 差错台 `?id=<单号>`(`exceptionsDeepLinkHref`);人工补单来源「结算导入」(`manualDepositSpec.ts`)→ `/admin/reconciliation/fiat?tab=statement`。

11. **金额指标**(第②段,口径 PO 定 D-614;纯层 `reconOverviewMetricsSpec.ts`,读层 `reconOverviewMetrics.ts`,与日历**同一个接口**下发 `metrics`):
    - **未核平金额**:未关闭差错单(`UNCLOSED_RECON_EXCEPTION_STATUSES`)按严重度分组,`diffUsdCents` 取**绝对值合计**(一张 +$5 与一张 −$3 合计 $8,不是净额 $2 —— 正负号各维度不统一,净额会互相抵掉);差额为空的单**单列「N 张金额未知」、不当 0**。张数 · 绝对值合计 · 金额未知张数这一个聚合在读层只有一份 SQL 片段(`AMOUNT_AGG`),今日新增 / 今日关闭 / 趋势都用它(守卫钉「五处都用它、片段外不许再写金额口径」)。
    - **自动匹配率**:**按笔数**(系统自动匹配不记金额,`ReconMatch` 只记人工配对与导入;PRD「指标一律带金额」在这一项接受例外)。= 区间内 D01 · D02 · D03 · D05 每格最新一行的「一致」÷ 四个数之和,**直接用日历那份格子算**(`autoMatchRateOf`),不另查 `ReconRun`;返回体带 `basis: 'count'`,页面标「按笔数」。D04 / D06(余额类,数的是地址 / 快照)与 D21(与 D05 同一批单)不进。区间内一笔没核过 = 空,不是 0%。
    - **今日新增 / 今日关闭**:按租户时区(`reportTzOf`)的今天;「关闭」= 离开未关闭集合(人工关闭 `CLOSED` + 自愈 `AUTO_CLEARED`)。**平均处理时长**:区间内人工关闭的单 `closedAt − createdAt` 按严重度取平均,自愈不算处理、不进平均。**趋势**:与日历同一个区间,每日新增 / 关闭张数与金额(同一个聚合),按租户时区分日(边界 `dayWindowBounds` + `::timestamptz AT TIME ZONE 'UTC'`,归组把时刻平移 `make_interval(mins => 时区)` 再截日期);没有单的日子是真的 0 张(与日历「没跑留空」不同)。
    - **确认不追回累计**:按本租户调节表出过的 (通道键, 单位) 逐个调 `reconBalanceSheet.confirmedUnrecoverableTotal`(调节表页同一个累计函数),按**通道 × 代币单位**列带符号合计(正 = 平台多出、负 = 平台损失)、计入张数、折不进张数;**不自造美元合计**。没出过调节表的通道没有单位,不列(接受的口子)。
12. **数据源块**(第②段;纯层 `reconSourceListSpec.ts`,读层 `reconSourceList.ts`,接口下发 `sources`):
    - **列哪些**:本租户来源健康表(`ReconSourceHealth`)记过的每个数据源 ∪ 本站**已开启的链**上应有的数据源(有同源取数能力的一行 `<网络>:SAME_SOURCE`、实现了第三方的一行 `<网络>:THIRD_PARTY`)—— 应有却从没尝试过的显示「未启用」,不是不出现。
    - **健不健康只有一个判据**:逐行调 `reconEvidence.currentSourceHealthVerdict`(纯层 `sourceHealthVerdict`:近 7 日成功率 < 90% 或 24 小时没成功过 → 降级黄;从没尝试过 → 未启用灰,不给绿)。它 T18 起多返回一个 `recent`(判定用的同一批日计数的合计),页面上的「7 日成功率」与黄灯读同一批行。没失败却黄 / 灰时,「原因」列写判据给的原因。
    - **额度用量只在链上行**:取最近一轮 `CHAIN:<网络>` 的 `ReconRun.scanPlan`(扫了几个 / 计划几个 / 容量 / 截掉几个 · 同源行给同源每轮请求预算、第三方行给第三方预算)。
    - **key 只有「已配置 / 未配置 / 来源」**:只从 `custodyView` 挑 `tronApiKeySet` · `tronScanApiKeyOrigin` · `etherscanApiKeyOrigin` 三样(来源 = `custody.tenantTronScanApiKey` / `tenantEtherscanApiKey` 这一刻解析出的本站 / 平台默认);读层不碰任何解出原文的函数(守卫钉),**key 原文与密文都不下发**(E2E ⑪ 直接断言返回体不含二者)。TRON 族同源节点的 TronGrid key 标「可选」;EVM 同源、法币余额查询、调节表「不适用」。
    - **「最近一轮实际数据源」**:原是资金托管接口里的私有函数 `thirdPartyLastRunLine`,T18 第②段**原样**抽到 `reconSourceList.ts` 导出,托管页与总览第三方行读同一个函数(E2E ⑫:四种分支 = 读库推出的期望;`--phase=before-p12` 在改前 / 改后实例各跑一次,`⑫NORM` 逐字相同 = 托管页行为不变)。
13. **两套并存(第②段)**:金额聚合只有 `AMOUNT_AGG` 一份;自动匹配率读日历格子,不另取;健康判据只有 `sourceHealthVerdict` 一份;「最近一轮实际数据源」托管页与总览共用一个导出。刻意不同:无。

文件:`src/lib/reconOverviewSpec.ts`(纯层:维度清单、区间、跨轮次取最新、最差态、降级、卡片显示态、标签映射)· `src/lib/reconOverview.ts`(读层,server-only)· `src/lib/reconOverviewMetricsSpec.ts` / `reconOverviewMetrics.ts`(金额指标)· `src/lib/reconSourceListSpec.ts` / `reconSourceList.ts`(数据源块 + `thirdPartyLastRunLine`)· `src/app/api/admin/reconciliation/overview/route.ts` · `src/app/admin/reconciliation/`(`page.tsx` + `ReconciliationClient.tsx`)。单测 `test/reconOverviewSpec.test.ts` · `test/reconOverviewMetricsSpec.test.ts` · `test/reconSourceListSpec.test.ts`;E2E `scripts/e2e-recon-overview.ts`(①–⑫;`--phase=before` 只跑 ④、`--phase=before-p12` 只跑 ⑫,各打印改前口径)。
