# T15 · 六合彩「封盘后作废」并入通用审批引擎:固定开启 · 批准权限 `lottery.review` · 复检与业务审计同事务 · 不再写 `voidRequested*` 三列

> 战役「风控与审计整改」批 1 第九张(T17 · T18 · T11 · T12 · T13a/b/c · T19 · T14 已合)。派单模式:自动。档位 **C**(资金:整期退款 · 审批层 · 六合彩两个后台页)。受战役附加约束 3 管 —— 指挥官在提交上跑 typecheck,逐条复核证伪留档。
> **规格 = 已批 PRD**:`docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.5(PO 2026-09-19 批;开工前问题 D-326 Q5 已答)+ §4「六合彩」两条 + §5 相关改动点。**本单不重新设计;PRD 与本单冲突时以 PRD 为准,冲突本身停下来报。** 任务单里写了「发现 X 就停下来报」的地方,就停下来报,不要自己做一个大的替代方案。
> **依赖已就绪**:T14 已合(`f034ac7c`):审批动作有 `approvePermission` 列;`approversFor` / `approvableActionKeys` / `countApproversByAction` 按动作算;`recheckActors`(执行前重核投票人与提交人)、`finalizeStale`(过期 / 中断留痕 + 通知提交人);提交点返回「等谁批」(`approverHint`)。T17 已合:审计可与业务同事务(`writeAudit({…, tx})`)。**本单在这些之上做,不许另起一套。**

## 1. 背景

封盘后 / 已录号的期次要作废(整期退回本金),今天走六合彩自己写的一套「两步」:发起人 `requestVoid`(`lottery.manage`)→ 另一人 `confirmVoid`(`lottery.review`,不能是发起人)。它**没走通用审批引擎**,于是:

- **不受审批总开关管**,也没有 7 天过期、没有「我提交的」列表、没有过期 / 中断留痕与通知;
- 申请状态存在 `LotteryDraw` 的三列(`voidRequestedBy` / `voidRequestedAt` / `voidReason`),确认后那三列**故意留着**;
- 作废退款的审计在路由里写(`lottery.void`),**在退款事务之外**:写不进去退款已经发生、这一笔没有痕迹(T12 登记表里的一条 `gap`,标注「随 T15」);
- 引擎里没有「按动作指定批准权限」—— T14 已加,本单用它:六合彩复核员只有 `lottery.review`、没有 `approvals.review`,进不了「审批待办」页。

PRD 定的修法:把「封盘后作废」变成引擎里的一个新动作,**固定开启**(不读租户审批总开关,至少 1 人批,租户可调高、不能调成 0),发起权限 `lottery.manage`,批准权限 `lottery.review`,复检与业务审计放进执行器;开奖管理页的「确认作废 / 驳回作废」按钮保留,改为调引擎。

## 2. 范围 + 明确不做

### 做(逐条对应 PRD §3.5,细节以 PRD 为准)

1. **新审批动作**(`src/lib/approvalSpec.ts` 注册表):key `lottery.void`,label「六合彩封盘后作废」,`submitPermission: 'lottery.manage'`,`approvePermission: 'lottery.review'`,`targetType: 'LotteryDraw'`,`targetId` = 期次 id(同一期同一时刻只能有一张在途单 —— 引擎去重键已按目标 id 走)。payload:期次 id · 期号 · 作废原因(提交时固化;原因的规范化与长度上限沿用 `normalizeVoidReason` / `VOID_REASON_MAX`,**服务端校验非空**)。
2. **「固定开启」(引擎新概念,本单加)**:注册表加一个字段(如 `alwaysOn: true`,名字你定,回报写明),语义 = **不读租户审批总开关**:
   - `requiredFor(cfg, key)`:固定开启的动作返回 `max(1, cfg.required[key] ?? 1)`,`cfg.enabled === false` 时也一样;`needsApproval` 随之。**`grep -rn "requiredFor(\|needsApproval(" src` 逐个调用点过一遍**(提交点 · 配置页 · 放松判定 `controlRelaxSpec` · 防锁死门槛),判「该不该受固定开启影响」并在回报 ② 列出结论 —— 漏一个 = 那条路径闸关着时仍被绕过 / 被误锁。
   - **保存审批人数时**(`PUT /api/admin/approvals/config`):固定开启的动作**不许调成 0**(服务端拒,说明「这一类固定开启,至少 1 人」);可以调高(仍受 T14 的可行性校验:不许超过「批得了这一类的在职操作员 − 1」)。审批设置页(`/admin/approvals` 的配置区)对这一类**不给「关」的选项**(输入框下限 1,并写明固定开启),配置区显示这一类的可批人数(与 T14 的展示同源)。
   - **防锁死**:`canReduceApprovers`(停用操作员 / 改角色 / 删操作员)对固定开启的动作**即使总开关关着也要判**(否则停用唯一另一位 `lottery.review` 持有人后,封盘后作废从此谁也批不了 —— 而它不在总开关里,没有任何页面会提示);`canEnableApprovals`(开总开关要求 ≥ 2 名 `approvals.review`)**不变**,固定开启的动作不参与它。
   - 放松管控(T13b/c)对「审批人数调低」的判定:这一类调低 = 放松,但**不能调到 0**;一个租户总开关关着时,它调不到 0 就没有「放松」可言 —— 先读 `controlRelaxSpec` 里审批配置那几条路径怎么判,只改到「固定开启的动作在总开关关着时也不许 0」,别重构放松判定;有分歧停下来报。
3. **发起 / 撤回 / 驳回 / 批准 四步接到引擎**(`src/lib/lottery.ts` 的 `requestVoid` / `withdrawVoidRequest` / `rejectVoidRequest` / `confirmVoid` 与 `src/app/api/admin/lottery/draws/[id]/route.ts` 里四个 action):
   - **发起**:走 `requireApproval`(固定开启,所以一定转审批单,不会直接执行),先做原有的状态闸(仅 `CLOSED` / `ENTERED`,`explainDrawAction` 的判定口径不变)。响应带「等谁批」(T14 的 `approverHint`)。
   - **撤回** = 引擎的 `cancelRequest`(只有提交人本人);**驳回** = 引擎的 `rejectRequest`(批准权限持有人,**不含提交人自己** —— 发起人不能再「驳回」自己的申请,改用「撤回」,这是 PRD 已知的差异,PO 按 Q5 定);**批准** = 引擎的 `approveRequest`,达标后由执行器执行。**引擎的批准 / 驳回 / 撤回各只有一份实现,六合彩这边不许再抄一份判定**(接线守卫钉,见 8)。
   - **开奖管理页的按钮保留**(`src/app/admin/lottery/LotteryClient.tsx` 的审核页签):「确认作废 / 驳回作废」照旧在那里,改为调上面这条路(六合彩路由内部调引擎,身份取当前会话,**批准权限按动作判 `lottery.review`**)。**只有 `lottery.review`、没有 `approvals.review` 的复核员必须在这一页能批**(PRD 验收);审批待办页(`/admin/approvals`)也列出作废单,有 `lottery.review` 且能进这一页的人在那里同样能批 —— 后者是 T14 的「按动作过滤」自然结果,你只验证、不另做。
4. **执行器**(`src/lib/approvalActions.ts`):`lottery.void` 的 execute = 原 `confirmVoid` 里「批准后」的那一段 —— **期次状态复检(`FOR UPDATE`,仍是 `CLOSED` / `ENTERED`)照旧在执行器里做**,复检不过 → 失败并写明原因(引擎 `fail()` 路径,T14 的通知会告诉提交人);通过 → 调 `voidDraw(afterClose: true)`(退款 · 置「已作废」· 通知玩家,一字不改)。
   - **业务审计 `lottery.void` 与退款同一个事务**(T17 的 `writeAudit({…, tx})`):现在它在路由里、事务之外(T12 登记表 `voidDraw` 的「审计同事务」`gap`)。搬进 `voidDraw` 的退款事务里,**写不进审计则退款回滚**;同名同形(metadata 键集合与今天路由里那条一致 —— 先读今天路由里写的形状,`afterClose` 标记沿用),这样「按动作查作废」不因走没走审批而漏。**单人作废(`afterClose:false`,草稿 / 待开售 / 在售)也走同一个 `voidDraw`,它的审计同样进事务**;`voidDraw` 是两档的共用实现,别把审计只写在一档上。
   - 「不许自批」是引擎闸 ①(`approverId === requestedBy` 拒),不用另写。
5. **「挂着作废申请时禁止审核通过」照旧**(`lottery.ts` 里 `review` 那段读 `voidRequestedBy` 的地方):改为读「这一期有没有未结的 `lottery.void` 审批单」。`explainDrawAction` 的 `voidPending` 上下文由这个新来源供给;开奖管理页与期次管理页(`LotteryDrawsClient.tsx`)里「作废待确认」标签 / 提示的**发起人、时间、原因**改从审批单读(读侧在 `src/app/api/admin/lottery/route.ts` 的期次列表里:一次批量查该页所有期次的在途作废单,**不许逐行查一次**)。「作废申请」那一格**恒定渲染一个元素**(没申请是「—」),沿用今天的形态。
6. **`LotteryDraw.voidRequestedBy` / `voidRequestedAt` / `voidReason` 三列停止读写**:全部读点、写点改走审批单,`CLEAR_VOID_REQUEST` 与那三个「过渡断言」helper(`readDrawVoidCols` 等,注释写着「落库并 generate 之后整体删掉」,现在早已落库)一并删掉。**列本身不删**(删列进 roadmap,§2 明确不做):`prisma/schema.prisma` **一个字都不动**(含注释;三列的注释保持,只在 `docs/data-model.md` 写明「已停止读写,留待后续 schema 批删列」)。`test/lotteryVoidRequest.test.ts` ⑩「helper 在 = 三列必须在 schema 里」随 helper 一起退休(退休条款 ①:它断的东西已不存在;守卫注释写明原因),其余断言**改锚不删**。
7. **roadmap 一行**(`docs/roadmap.md` 任务池):「删除 `LotteryDraw.voidRequestedBy / voidRequestedAt / voidReason` 三列(T15 起已停止读写)」—— 写一行 + 来源(PRD·批1 §3.5)。只加这一行。
8. **守卫与测试**(每项各一条,不合并;纯函数按真实数据形状喂,纪律 ②ˣ;接线钉调用点,纪律 ②⁗):
   - **固定开启**的纯函数各种形状:总开关关 / 开、人数配 0 / 缺字段 / 3、`requiredFor` 与 `needsApproval`;保存不许 0;`canReduceApprovers` 在总开关关着时对它判;
   - **批准权限是 `lottery.review`**(注册表映射)+ 「六合彩路由里没有第二份批准 / 驳回 / 撤回判定」的接线守卫(钉调用点:六合彩四个 action 都经引擎函数);
   - 发起人不能批自己 · 发起人不能驳回自己(只能撤回)· 撤回只有本人 · 7 天过期 · 复检不过 → 失败并写明原因 · 挂着申请时审核通过被拒;
   - **审计同事务**:`lottery.void` 与退款同一事务(两档各一条;`afterClose` 标记只在封盘后那档);
   - **退休 / 改锚**(逐条写在回报 ②,「红了三不许一必须」纪律 ②ᵈ):`test/approvalWiring.test.ts` 里「`lottery.ts` 里不许出现 `requireApproval(`」那一条**只退这一条**(退休处写明「由 PRD `2026-09-18-funds-entry-and-internal-control` §3.5 推翻」),同文件里钉**开奖审核**的那几条不退;`test/approvalSpec.test.ts` 里「没有 `lottery.` 开头的 key」改为「只有 `lottery.void` 这一个 `lottery.` key」;`approvalSpec.ts` 文件头注释里「作废」那半句改写;`test/lotteryVoidRequest.test.ts` 随新形状改锚,**不许删断言**,新增「固定开启不读总开关」「批准权限是 `lottery.review`」「发起人不能批」三条;T12 登记表 `test/fundsEntrances.ts` 里 `voidDraw` 那一项:**审批闸**由 `confirmVoid` 改指执行器,**审计同事务**由 `gap` 改为已修(`GAP_COUNT` 相应减 1,守卫钉着数,改的时候连同注释里的数);T12 的「审批接线行为用例」覆盖清单要求新动作的三态用例:**总开关关着仍转审批 · 批准后执行 · 总开关开着同样**(固定开启没有「闸关直接执行」那一态,所以是两态 + 总开关无关性,在 `scripts/e2e-approval-wiring-http.ts` 与覆盖清单里如实登记 —— 先读覆盖清单守卫怎么要求「三态」,固定开启的动作怎么登记,拿不准停下来报)。
9. **文案 / 摘要**:审批待办页对 `lottery.void` 的摘要渲染读得懂(「作废六合彩第 <期号> 期 · 原因:…· 将全额退回本期全部注单的本金并通知玩家」);`test/noMarkdownLiterals.test.ts` 不许红。开奖管理页确认作废的二次确认文案沿用(已写明全额退回 + 通知),提交后的提示带「等谁批」。

### 明确不做(**含一项待 PO 定,已在派单前提给 PO**)

- **在途申请迁移脚本不做**(PRD §3.5 写了「上线时把 `voidRequestedBy` 非空的期次逐期迁成审批单」)。**待 PO 定**:按 PO 2026-09-19 的原则 1(开发阶段存量不非留不可就不建新机制),指挥官建议**不做迁移**、上线时若有在途申请让运营重新发起(本机开发库 `betting` 里当前有 1 条在途申请,是开发数据;`betting_test` 为 0;线上 Fly 库不得而知)。**本单按「不做迁移」开工;PO 若定要做,指挥官另派一张小单(T15b),不影响本单合并。** 你不用为迁移预留代码,但 `docs/flows.md` / 回报里要写明「上线前有在途作废申请的话:上线后它们不会出现在审批单里,期次会重新变成可发起状态,需要运营重新发起」这一句事实。
- **不做**删列(进 roadmap)、单人作废(草稿 / 待开售 / 在售,`afterClose:false`)的任何流程变化(审计进事务是**唯一**改动)、录号 / 审核通过 / 结算 / 整期冲正(冲正的审批闸与审计是 T12 登记的另两条 `gap`,进后续批,**本单不碰 `reverseSettledDraw`**)、六合彩派彩报大额中奖(另一条 `gap`)。
- **不改**审批引擎的投票 / 过期 / 执行超时语义;不改 T13b/c 的放松判定(见 2 里最后一条);不新增权限 key(`lottery.manage` / `lottery.review` 已有);不动 schema(**含 `prisma/schema.prisma` 的注释**);不动玩家侧。

## 3. 交付物与取证

- `src/lib/approvalSpec.ts`(新动作 · 固定开启字段 · `requiredFor` / `needsApproval` · `canReduceApprovers`)· `src/lib/approvals.ts`(仅当固定开启需要 · 批准 / 驳回 / 撤回对六合彩暴露的入口)· `src/lib/approvalActions.ts`(`lottery.void` 执行器与摘要)· `src/lib/lottery.ts`(四个函数改接引擎;`voidDraw` 审计进事务;三列读写与过渡 helper 删除)· `src/lib/lotteryDrawActions.ts`(`voidPending` 来源)· `src/app/api/admin/lottery/draws/[id]/route.ts` · `src/app/api/admin/lottery/route.ts`(读侧)· `src/app/api/admin/approvals/config/route.ts`(固定开启不许 0)· `src/app/admin/lottery/LotteryClient.tsx` · `src/app/admin/lottery/LotteryShared.tsx` · `src/app/admin/lottery-draws/LotteryDrawsClient.tsx` · 审批设置页(固定开启的展示,`src/app/admin/approvals/` 下对应组件)· 守卫 / 单测 / E2E · 文档 · 证伪留档 `docs/campaigns/2026-09-18-风控与审计整改/verify/t15/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema → `docs/data-model.md` | ✅(仅三列一句) | 「已停止读写,留待后续 schema 批删列」;schema 文件本身不动 |
| 业务流程 → `docs/flows.md` | ✅ | 六合彩作废一节改写(走审批引擎 · 固定开启 · 批准权限 · 审计同事务 · 上线前在途申请的事实)+ 审批一节补「固定开启」 |
| 新模块 → `docs/modules.md` | ❌(若新增文件则 ✅) | 有新文件跑 `npm run docs:sync`;**冲突时只取生成块,手写行别整份取一侧**(L-151) |
| 功能状态 → `docs/product-architecture.md` | ✅ | 统一审批闸那一行的动作与语义按现状写(**别手写动作数**);六合彩作废那一行 |
| 功能清单 → `docs/features.gen.py` `ROWS` + `npm run features` + xlsx | ✅ | 改 / 加一行「六合彩封盘后作废(审批引擎 · 固定开启)」,**xlsx 一起提交** |
| `.claude/rules/*` | ❌ | 本单不改规则文本 |
| 后台页面 → `docs/operations.md`「后台页面的实机验收」 | ✅ 照做 | 见第 4 节 |
| `docs/roadmap.md` | ✅ | 只加做 7 那一行 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(master `以你开工时的提交为准`,指挥官核过;行号以函数名为准)

```
$ grep -n "requestVoid\|withdrawVoidRequest\|rejectVoidRequest\|confirmVoid\|voidDraw" src/lib/lottery.ts        ← 四步 + voidDraw(两档共用)
$ sed -n 200,240p "src/app/api/admin/lottery/draws/[id]/route.ts"                                                ← 路由里四个 action;lottery.void 审计在路由里(事务外)
$ grep -rn "voidRequestedBy\|voidRequestedAt\|voidReason" src scripts test --include='*.ts' --include='*.tsx' -l ← 三列的全部读写点
$ grep -n "lottery" test/fundsEntrances.ts                                                                       ← T12 登记表:voidDraw 的审批闸 / 审计同事务
$ sed -n 40,80p src/lib/approvalSpec.ts  与  sed -n 195,205p src/lib/approvalSpec.ts                              ← 注册表形状;requiredFor / needsApproval(读 cfg.enabled)
$ grep -n "export async function \(cancelRequest\|rejectRequest\|approveRequest\)" src/lib/approvals.ts          ← 撤回 / 驳回 / 批准
$ grep -rn "requiredFor(\|needsApproval(" src --include='*.ts'                                                   ← 固定开启要过一遍的调用点
```

## 4. 完成判据(= PRD §4「六合彩」两条 + 验收里 T15 相关条)

### 先证明测量工具是对的
- 新守卫与新断言**两个方向都要断**:拿掉修复必红 · 构造的正常样例必绿;fixture 用构造的数据。
- **开工先实测基线 `# tests`**(提交前干净状态跑一次 `npm test`,记下数),回报给出新旧总数并解释差值。
- 行为用例**走真实路由**(HTTP,`betting_test` 自建租户 / 多名操作员会话 / 角色 / 期次,用完删净;先例 `scripts/e2e-approval-semantics-http.ts` · `scripts/e2e-approval-wiring-http.ts` · `scripts/e2e-lottery.ts`)。

### 行为
1. **固定开启**:租户审批总开关**关着**,封盘后 / 已录号的期次发起作废 → 仍转审批单(不直接执行);批准前期次状态与注单不变;批准后整期退款、期次「已作废」、玩家收到通知。
2. **批准权限**:一名**只有 `lottery.review`、没有 `approvals.review`** 的复核员,在**开奖管理页**能批准 / 驳回(走真实路由的 E2E 用这样一名操作员会话);没有 `lottery.review` 的人批准 / 驳回被拒(403 或引擎拒绝,文案说清缺什么权限);持 `approvals.review` 但没有 `lottery.review` 的人**批不了**这一类。
3. **发起人不能批自己;发起人不能驳回自己(只能撤回,且只有本人能撤回)**;7 天过期(构造时钟:把单子创建时间拨到 7 天前再触发惰性判定)→ 期次回到可发起状态,提交人收到「已过期」通知(T14 的通道,你验证不重做)。
4. **复检不过 → 失败并写明原因**:批准前把期次弄成不能作废的状态(如已被结算 / 已作废),批准后执行器复检拒绝,单子 `FAILED`,原因文案说清期次当前状态,业务效果未发生;提交人收到通知。
5. **挂着作废申请时审核通过被拒**(原有行为):在途作废单存在的那一期,`review` 动作被拒并说明;单子结束(批准 / 驳回 / 撤回 / 过期)后恢复。
6. **审计同事务**:`lottery.void` 与退款同一事务 —— 让审计写入抛错(注入),整期退款回滚、期次状态不变、注单不动(两档:封盘后一档、单人作废一档各一条);审计形状与今天路由里那条一致(键集合相等)。
7. **防锁死**:总开关关着时,停用 / 降权后会让 `lottery.void` 凑不齐(批得了这一类的在职操作员 − 1 < 要求人数,含默认 1 人)→ 被拒并点名这一类;`canEnableApprovals` 行为不变。**保存不许把这一类调成 0**;可调高;超过可行上限被拒(T14 口径)。
8. **三列不再读写**:全仓 `voidRequestedBy` / `voidRequestedAt` / `voidReason` 在 `src/` 里除 `prisma/schema.prisma` 与生成物外零引用(守卫钉);单人作废与封盘后作废的现有页面提示、期次列表「作废待确认」标签仍正确(发起人 / 时间 / 原因来自审批单)。
9. **既有守卫 / E2E**:`approvalWiring` · `approvalSpec` · `lotteryVoidRequest` · `fundsEntrances`(登记表与覆盖清单)· `e2e-lottery` · `e2e-approvals` · `e2e-approval-wiring-http` 等,改锚只随形状改、意图不变,回报 ② 逐条列出改了什么、为什么;隔离守卫(`test/tenantScopeGuard.test.ts` · `test/rawSqlTenantGuard.test.ts`)绿(新增的在途作废单批量查询带租户条件);不动记账形状、不动 schema。

### 实机(后台页:开奖管理 `/admin/lottery`、期次管理 `/admin/lottery-draws`、审批待办 `/admin/approvals`;在你自己的实例上用 `betting_test` 数据)
- **开奖管理**:审核页签里「作废申请」一格、待确认时的「确认作废 / 驳回作废」按钮、发起人本人看到的置灰说明(「不能确认自己发起的作废申请」);用一名**只有 `lottery.review`** 的操作员会话实机点一次批准。**期次管理**:「作废待确认」标签与悬停(发起人 / 原因来自审批单)。**审批待办**:`lottery.void` 单的摘要读得懂;审批设置区这一类「固定开启」的展示。
- **1350 与 1920 两种宽度**各记一份:相关表格各列实测宽度、`scroll.x` 数值、行高是否逐行一致(admin-design 判据数字;不改既有列定义,只记数字);控制台零报错(属性类水合告警只有 `next dev` 才打印,在 `next dev` 上看,见 `docs/operations.md`「后台页面的实机验收」末尾勘误表)。截图或 DOM 证据路径写进回报 ②。**读 DOM 时选择器要选对**;通知 / 文案要读**真实路径产生**的,不手写正文(T14 教训)。

### 证伪(≥ 14 份,各一份留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`,纪律 ②⁵;**证伪一律顺序跑**)
- F1 固定开启拿掉(总开关关时直接执行)· F2 `requiredFor` 固定开启只在总开关开时生效 · F3 保存允许把这一类调成 0 · F4 `canReduceApprovers` 对固定开启动作在总开关关着时不判 · F5 批准权限改回 `approvals.review`(复核员批不了)· F6 批准接口不按动作取权限(持 `approvals.review` 无 `lottery.review` 的人批得动)· F7 发起人可以驳回自己 · F8 撤回不限本人 · F9 执行器不复检期次状态 · F10 `lottery.void` 审计移出退款事务(两档各一份:F10a 封盘后 · F10b 单人作废)· F11 审计形状缺 `afterClose` 标记或键集合变了 · F12 挂着申请时审核通过不再被拒 · F13 六合彩路由里出现第二份批准判定(接线守卫)· F14 期次列表逐行查审批单(批量查改回逐行)· F15 三列被重新读或写 · F16 T12 登记表 `voidDraw` 审计仍标 `gap` / `GAP_COUNT` 没跟着改 → 红。
- 每份核错误文案点名了被拆的那一项(纪律 ②ᵉ);「没走到那一行」不算证伪(纪律 ②‴ · ②⁶):尤其 F9 / F12,更早的判据可能先挡住,必要时给 E2E 加开关蒙住更早的判据再证;初始状态要能显出差异。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;新 / 改动的 E2E 与 `e2e-lottery` · `e2e-approvals` · `e2e-approval-wiring-http` · `e2e-approval-semantics-http` · `e2e-control-relax-http` · `e2e-control-weakening-http` · `e2e-lottery-custody-relax-http` 在 `betting_test` 上跑一遍末行 `EXIT=0`(起 `next dev` 用自己的端口,用完杀掉并删自己的 `.next`)。

## 5. 文件触碰面

- 写:见第 3 节交付物 · `test/` 下新守卫与因形状改锚的既有守卫 · `scripts/e2e-approval-wiring-http.ts` · 新 E2E 脚本 + 聚合器 / 库址档位 / 清理登记(`scripts/test-rewards.mjs` · `scripts/dbScriptScopes.ts`)· `test/fundsEntrances.ts`(`voidDraw` 一项 + `GAP_COUNT`)· `docs/flows.md` · `docs/product-architecture.md`(仅审批闸与六合彩作废那两处)· `docs/data-model.md`(仅三列一句)· `docs/features.gen.py` + `docs/features.xlsx` · `docs/modules.md`(仅 `docs:sync`)· `docs/roadmap.md`(仅一行)· `docs/campaigns/2026-09-18-风控与审计整改/verify/t15/`
- **不碰**:`prisma/`(含注释)· `src/lib/emailVerify.ts` · `src/app/api/admin/users/route.ts`(T16 并行)· `src/lib/risk*.ts` · `src/app/admin/risk/` · `src/lib/lottery.ts` 里 `reverseSettledDraw` / `settleDraw` / `placeBets` / 录号 / 审核通过的实现(只改本任务列的四步、`voidDraw` 的审计、三列读写)· `docs/CHANGELOG.md` · `.claude/rules/` · `.env.example` · `fly.toml`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- 敏感目录 `src/lib/`(资金 / 权限 / 六合彩):先读 `src/lib/CLAUDE.md` 与 `.claude/rules/multi-tenant-isolation.md`、`.claude/rules/money-and-ledger.md`(**整期退款是资金动作**:幂等锚、行锁复检、账本形状一字不改);`.claude/rules/change-discipline.md` 里「守卫与被验对象同源 / 至少一处不等于每一处 / 走到那一行 / 搬运 = 未审视」几条。
- 业务拒绝用 `DomainError` 子类(`ApprovalError` / `LotteryError` 已是),不抛裸 `Error`;运营可见文案 / 审计文案 / 通知正文不写 markdown(`test/noMarkdownLiterals.test.ts`)。
- **后台页动手前读 `.claude/rules/admin-design.md`**:一格里元素数量恒定(没有值占位「—」)、点不动的按钮说得出为什么、成功 toast 讲结果失败透出原因;既有审批待办表 `scroll.x` 是 `max-content`(T42 列宽批),本单**不改列定义**,实机记数字即可。
- **共享库**:`betting_test` 是共用的,造的租户 / 操作员 / 角色 / 期次 / 注单 / 审批单用完删掉,清理挂在「跑完」上;不许清空任何全局表(`test/e2eSharedDbScope.test.ts`);起实例用自己的端口(**3150–3159**),`PLATFORM_ADMIN_HOST=` 置空。
- 临时文件与证伪备份**不要放进 worktree 的扫描面**(不要建 `.tmp` 之类目录留在仓库里被「未跟踪未忽略」面扫到);要放就放 `.log`(已忽略)或收尾前删干净并回报确认。证据留档用 `.md` / `.txt`。
- 文档里**不要手写计数**(`docFacts` 会红)。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止;`grep --include=*.ts` 要加引号。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。**worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
- 回报第 ③ 段有**范围 / 口径 / 与既有冲突 / 真金**类问题:选择题 + 你的推荐,不自己猜。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 7 条要开奖管理页 / 期次管理页 / 审批页实机证据,第 8 条逐条对本单第 4 节;附加约束 3:指挥官在合并提交上独立复跑 typecheck 与新 E2E(含固定开启 · 批准权限 · 复检 · 审计同事务),逐份 `tail` 证伪留档核点名。
- 批 1 关卡验收(G1)会把本单纳入回看范围。
