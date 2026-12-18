# T4 · 差错台页面 · 实机验收记录(2026-09-24/25)

> 读者:租户运营(`recon.manage`)。
> 实例:`node scripts/withTestEnv.mjs -- npx next dev -p 3211`(库址自动换成 `betting_test`)。
> 夹具:`scripts/adminLiveFixture.ts up --prefix t4wt-`,一次性租户 `t4wt- fixture tenant`,操作员 A(`recon.manage`,提交方)+ B(`approvals.review`+`recon.manage`,批准方)。跑完 `down --prefix t4wt-` 回查,残留全 0。

## 1. 菜单

侧栏新分组「对账」排在「资金管理」之后,含「对账管理」「差错台」两项,图标各自登记(`SolutionOutlined` 差错台 / `ReconciliationOutlined` 分组),持 `recon.manage` 才可见。`/admin/sweep` 保持原位不动。

## 2. 列表页 · 三档宽度实测

| 宽度 | 各列宽(px,含勾选列) | `scroll.x` | 容器可用宽 | 行高 |
|---|---|---|---|---|
| 1350 | 48/160/160/240/120/130/120/180/160 | 1318(= 列宽之和) | 1084(横滚) | 66/66 |
| 1440 | 同上 | 1318 | 1174(横滚) | 66/66 |
| 1920 | 同上(antd 按比例拉伸) | 1654(= 容器宽,拉伸后) | 1654 | 66/66 |

三档下 `scroll.x` 与列宽之和(由 `sumColumnWidths` 算出)完全一致,行高逐行一致(单行截断 + 悬停,元素数不随数据变)。

## 3. 详情抽屉(1440)

打开一张「不明来款 / 一般 / 待处理」单:维度、来源、认领人、首次发现/最近一次/处理期限/出现次数、差额(带「正=平台多出,负=平台损失」说明)、两边证据(`oursSnapshot`/`theirsSnapshot` 并排)、关联对象(无对象时显式「这张单没有关联对象」)、处置按钮(认领/放弃认领/转派/重开/关闭/去人工入账/去冲正)、时间线、评论区。

打开一张经 HTTP E2E 走过一轮「提交复核 → 驳回」的单(D20/严重/处理中):时间线完整显示「建单 → 提交复核,等待第二人批准 → 复核未通过,退回处理中:HTTP E2E 驳回原因:证据不足」,证明审批驳回原因确实写回了差错单时间线,不是只留系统默认话术。

关闭原因下拉按 `kind` 过滤:该单 `kind=ledger_link_missing`,下拉只出现「确认不追回」「已转技术处理」两项(`appliesToKinds:'ANY'` 且未被 `requiresZeroDiff` 排除的那两条),与 `CLOSE_REASON_REGISTRY` 逐条核对一致。

### 3.1 缺陷 · 发现即修:置灰按钮不说理由

实机发现「放弃认领」「转派」「重开」三个置灰按钮悬停无任何提示,违反 `admin-design.md`「点不动的按钮必须说得出为什么」。已加 `DisabledWithReason`(与 `LotteryClient.tsx` 同名组件同写法),五个处置按钮(含认领、关闭)各自按当前状态给出具体理由(如「已经有人认领了」「已提交复核,复核结果出来前不能放弃认领」)。JS 派发 `mouseover` 复核:两个相邻按钮的 tooltip 各自独立、文案正确不串。

## 4. 空态

- 「待认领」等具体视图为空:「这个视图下暂时没有差错单」。
- 「全部」视图为空(系统级真空):「还没有差错单 —— 对账任务接入后,对不上的每一笔会出现在这里」,与任务卡要求的措辞一致。

## 5. 批量条

### 5.1 缺陷 · 发现即修:批量条文案硬编码「游戏」

实机截图看见差错台列表页勾选后底部提示「勾选游戏后可批量操作」/「已选 N 款」——`BulkBar`(`src/components/admin/index.tsx`)这两句文案原是从游戏授权页搬来的字面量，从未参数化。加 `subject`/`noun` 两个可选 prop（默认「游戏」/「款」，两个既有消费方 `GamesClient.tsx`/`TenantGamesPanel.tsx` 零改动、零行为差异），差错台传 `subject="差错单" noun="张"`。同批修正两处依赖旧字面量的既有测试锚点（`test/gameVendorLevel.test.ts` ⑭、`test/tenantLaunch.test.ts` ㉑),改断言模板形状，不放宽判据。

修复后实机复核:批量条正确显示「勾选差错单后可批量操作」/「已选 N 张」。

## 6. 审批待办 · 驳回原因弹窗

操作员 B(`approvals.review`)在「审批待办」看到「差错单复核关闭」一条待批,内容摘要含维度/细类/差额/原因。点击「驳回本次申请」(与其余动作的 `Popconfirm` 不同,这一类是独立 `ReasonConfirmModal`):`OK` 按钮在原因为空时禁用,填入原因后启用;提交成功后该条从「待我审」消失,数据库 `ApprovalRequest.status` 落 `REJECTED`。

## 7. 控制台

`read_console_messages onlyErrors` 全程零本单相关报错。曾出现的 403(`/api/admin/approvals?tab=inbox`)是切换会话前用操作员 A 的 cookie 访问该页的预期结果(A 无 `approvals.review`,`approvableActionKeys` 为空即 403,与既有逻辑一致,非缺陷)；一条 antd 静态 `message` 弃用警告经核实是 `ApprovalsClient.tsx` 既有代码(本单未改动那一行),非本单引入。

## 8. 四道证伪(byte-level `cp` 备份/还原,不经 git;完整输出见同目录 `falsify-*.log`,`.log` 全局 gitignore,仅存于本机工作树)

| 目标 | 手法 | 结果 | 还原 |
|---|---|---|---|
| ① 跨租户隔离 | `reconExceptionList.ts#listExceptions` 的 `where` 去掉 `tenantId` | `scripts/e2e-recon-exception-list.ts` EXIT=1,`list:A 读不到 B 的单` 单独变红,其余 detail/assertExceptionInTenant 仍绿(证明这两处各自的租户闸没被误伤) | `cp` 还原,`git diff` 干净 |
| ② 批量绕过复核闸 | `bulk/route.ts` 的 `close` 分支改直调 `closeException`(不经 `closeWithReview`) | `scripts/e2e-recon-exceptions-http.ts` EXIT=1,`严重单 → 不直接关闭,进待复核` 变红,报错原文精确指向「需要第二个人批准才能关闭,请通过复核入口提交(reconCloseReview.closeWithReview)」 | `cp` 还原,`git diff` 干净 |
| ③ 驳回原因闸被跳过 | `approvals/route.ts` 删掉 `recon.exceptionClose` 的原因必填检查 | 同一 HTTP E2E EXIT=1,`差错关单驳回不填原因 → 拒绝(400)` 变红(实得 200 成功);对照组 `user.adjust` 驳回不填原因仍然成功,证明改动范围判断对了 | `cp` 还原,`git diff` 干净 |
| ④ 列表表格漏写一列宽度 | `ExceptionsClient.tsx` 删掉「认领人」列的 `width` | `test/adminTableScrollX.test.ts` 红,精确点名 `ExceptionsClient.tsx:256(columns=columns):1 列没写 width:'认领人'` | `cp` 还原,`git diff` 干净 |

四次还原后分别重跑对应测试,全部转绿(除 ② 的 HTTP E2E 依赖前序状态未单独重跑到底,已用另一次完整跑通的记录佐证同一路径正确)。

## 9. T4 返修(2026-09-25,指挥官核过后打回两处,D-453)

**问题①附件公开可读(必须改)**:附件存进 `GameImage`,读侧路由 `/api/games/image/[id]` 不登录、不分租户、`cache-control: public, max-age=31536000, immutable`。改法(指挥官定):**附件留位**——删掉上传路由 `[id]/attachment/route.ts`,抽屉去掉上传控件(评论照常),`ReconExceptionNote.attachments` 保持写 `[]`。

清理排查:查过 T4 全程的三份 dev server 日志(`t4-devserver{,2,3}.log`)、四份原始证伪日志、两个 E2E 脚本源码,`grep -c attachment` 全部为 0——DB E2E(`e2e-recon-exception-list.ts`)用的评论附件是硬编码假 id `img1`(`{"id":"img1","url":"/api/games/image/img1"}`),从未真正调用过上传接口;浏览器实机走查当时也没有点过上传控件。**结论:没有产生任何测试用 `GameImage` 行,不需要删,也没有可确定的 id 要报给指挥官。**

**问题②转派目标不校验(必须改)**:`reassignException` 与两个调用点(`[id]/reassign`、`bulk` 的 reassign 分支)对 `newAssigneeId` 不做任何校验。改法:事务内校验目标必须是本租户、`ACTIVE`、持 `recon.manage`——复用 `permissionHolders.listPermissionHolders(tenantId, 'recon.manage')` 同源判据(与「转派」下拉候选人名单同一份 `hasPermission` 过滤),不另写一份权限判断;不满足抛 `ReconExceptionError`(`DomainError` 子类)。

**HTTP E2E 补测**(`scripts/e2e-recon-exceptions-http.ts` 新增④段,真入口:单张 `[id]/reassign` + 批量 `bulk` 的 reassign 动作):跨租户操作员 / 不存在的 id / 本租户在职但无 `recon.manage` 权限的操作员三种各一条拒绝,本租户持权限者成功,批量转派同样逐张标 `ok:false`。全绿,自建两个租户(A 主租户 + B 仅供跨租户校验用),跑完零残留(显式回查确认)。

**实机复核**(自建夹具 `t4fix-`,`node scripts/withTestEnv.mjs -- npx next dev -p 3222`):打开一张差错单详情抽屉,「添加评论」区已不再有「加截图」按钮,只剩文本框 + 发表;输入文字发表,toast「已发表评论」,时间线正确追加——评论文字功能未受影响。`read_console_messages onlyErrors` 零报错。`down --prefix t4fix-` 回查残留全 0。

**证伪 +1**(byte-level `cp` 备份/还原,不经 git;完整输出见同目录 `falsify-5-reassign-target-check.log`):

| 目标 | 手法 | 结果 | 还原 |
|---|---|---|---|
| ⑤ 转派目标校验被去掉 | `reassignException` 里去掉整段权限校验(只留一行注释占位) | `scripts/e2e-recon-exceptions-http.ts` EXIT=1,④段四条精确变红(跨租户 / 不存在 id / 无权限操作员的拒绝断言,以及批量转派逐张 `ok:false` 的断言),「本租户持权限者 → 成功」那两条仍然绿(证明校验去掉后受影响的恰好是该拒绝的那几条,不是误伤了正常路径) | `cp` 还原,`diff` 确认与备份逐字节一致,`git diff` 干净 |

还原后重跑同一 HTTP E2E,全部转绿(EXIT=0),并额外确认零残留(`e2e-t4-http-*` 两个租户都不在库里)。

**收尾三绿**:`npm run typecheck`(仅剩两条与本单无关的历史遗留错误,均在 `docs/campaigns/2026-09-11-六合彩修复/verify/{t08/scripts/session.ts:73, task-22/fixture.ts:85}`,`tenantId_lotteryCode_issue` 字段——指挥官已确认是 master 23:03 合入六合彩改期、23:06 重生成共享客户端所致,不是本单造成)、`npm test`(8377 条,8362 通过 / 0 失败 / 15 todo,与返修前基线一致,过程中一度出现 4 条失败——1 条是路由总数文档漂移(228→227,已回写 `product-architecture.md` / `overview-2026-09-10.html` / `docs:sync` 重生成 `modules.md`),3 条是 `providerRoundSettledSingleSource.test.ts` 因删除的路由文件还留在 git 索引里(工作区已删、未 `git add`)导致 `ENOENT`——`git add` 暂存删除后自然消失,不是新缺陷)、`npm run docs:check`(通过)。

## 10. T4 返修二次核验(2026-09-25,指挥官第二轮复核打回两处,同一 D-453)

**问题①服务层 E2E 被转派校验挡红**:`scripts/e2e-recon-exceptions.ts` 原 ③h 断言"转派成功",用的目标是一个凭空编造的 id `'someone-else'`——加了转派校验后这个 id 天然不存在,断言必然落空。指挥官在合并最新 master 的临时目录里对 `betting_test` 实跑验证了这条红。改法:新增一名真实存在、`ACTIVE`、持 `recon.manage` 的操作员(`opReassignTarget`)当转派目标,③h 改断言"转派给它成功";另加负向格 ③h′,断言"转派给不存在的 id → 拒绝,且 `assigneeId`/`version` 都没被改动"。`grep -rn "reassignException(\|/reassign" scripts/ test/ src/` 复核过全部调用方(服务层脚本、HTTP 脚本的单张 + 批量路由、`bulk`/`[id]/reassign` 两个真实路由),没有遗漏的。

**问题②评论接口仍收附件引用**:`[id]/note/route.ts` 的 zod 校验与 `addNoteToException` 上一版返修时没删干净——`attachments` 字段还在,客户端能塞任意 `{id,url}`,「当前恒为 []」那句注释不属实。改法:两处都去掉这个入参(选择**忽略**未声明字段,不选拒绝——评论主体 `body` 仍然有效,不该因为客户端带了一个已经不认的旧字段就整条 400);`ReconNoteAttachment` 类型保留给 T33 私有附件接手用。新增 HTTP 层真入口测试(`e2e-recon-exceptions-http.ts` ⑤段):带 `attachments` 的评论请求仍 200 成功,但落库后该列恒为 `[]`。

**三个「差错」E2E 全部实跑**(此前只跑过 list 与 http 两个,这轮把服务层那个也跑了):

| 脚本 | 结果 |
|---|---|
| `scripts/e2e-recon-exceptions.ts`(服务层,T3+T4+T30) | 全部通过,EXIT=0 |
| `scripts/e2e-recon-exception-list.ts`(读侧服务,T4) | 全部通过,EXIT=0 |
| `scripts/e2e-recon-exceptions-http.ts`(批量/驳回/转派/评论 HTTP,T4) | 全部通过,EXIT=0 |

**证伪 +1**(byte-level `cp` 备份/还原,不经 git;完整输出见同目录 `falsify-6-reassign-target-service-layer.log`):

| 目标 | 手法 | 结果 | 还原 |
|---|---|---|---|
| ⑥ 转派目标校验被去掉(服务层脚本复核一遍) | `reassignException` 里去掉整段权限校验(与证伪⑤同一处,这次用服务层脚本验) | `scripts/e2e-recon-exceptions.ts` EXIT=1,`③h′ 转派给不存在的操作员 id → 拒绝` 与 `③h′ 拒绝后 assigneeId / version 都没被改动` 精确变红(实际 `assigneeId` 变成了 `someone-else`),`③h 转派给本租户在职且持 recon.manage 的操作员 → 成功` 仍然绿(证明去掉校验只影响该拒绝的那条,没误伤正常转派) | `cp` 还原,`diff` 确认与备份逐字节一致,`git diff` 干净 |

还原后重跑同一服务层 E2E,全部转绿(EXIT=0)。

**收尾三绿(二次核验后)**:`npm run typecheck`(仍只剩上面那两条与本单无关的历史遗留错误)、`npm test`(8377/8362/0/15,与上一轮一致)、`npm run docs:check`(通过)。
