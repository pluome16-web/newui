# T14 · 审批语义:人数与现实对齐 · 执行前重核 · 每种结局留痕与通知 · 执行路径写业务审计 · 公告修改进审批

> 战役「风控与审计整改」批 1 第八张(T17 · T18 · T11 · T12 · T13a/b/c · T19 已合)。派单模式:自动。档位 **C**(审批层 · 权限 · 通知通道 · 后台页)。受战役附加约束 3 管 —— 指挥官在提交上跑 typecheck,逐条复核证伪留档。
> **规格 = 已批 PRD**:`docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.4「审批语义」六条 + §5 相关改动点 + 台账 D-341(Q8 边角改按 B)+ T11 / T13b / T13c 三份遗留(见第 2 节 9–11)(PO 2026-09-19 批)。**本单不重新设计;PRD 与本单冲突时以 PRD 为准,冲突本身停下来报。** 任务单里写了「发现 X 就停下来报」的地方,就停下来报,不要自己做一个大的替代方案。
> **T15 / T16 依赖本单**:T15(六合彩封盘后作废并入)要用本单的「按动作的批准权限」;T16(解绑邮箱)要用本单的审批语义与通知通道。

## 1. 背景

审批引擎(`src/lib/approvals.ts` · `approvalSpec.ts` · `approvalActions.ts`)已有六个动作 + T13b 加的「放松管控」,批的是内容、行锁内计票、7 天过期。但盘点(#18)与 PRD 指出四个缝:

1. **人数与现实不对齐**:每类「要几人批」可设 0–10,不与实际审批人数比较,设高了永远凑不齐、7 天后静默过期;停用 / 降权审批人时,今天的门槛只要求总审批人 ≥ 2,**不看每一类要几人**。
2. **已投的票不随投票人被停用 / 降权而失效**;`submitPermission` 除测试外没人读。
3. **过期与执行中断不写审计,执行失败只有审计、没有通知**:运营以为在等人批,其实单子已经没了。
4. **走审批执行时,公告 / 群发 / 活动启用的业务审计缺失**(只有 `approval.*`);**批过的公告可被一个人整段改正文**。

另有三条前序遗留:T13b 的 Q8 边角(D-341 PO 选 B)· T11 的「提交后要点名等谁批」· T13c 留下的 `submitPermissionOfRelax`。

## 2. 范围 + 明确不做

### 做(逐条对应 PRD §3.4 与前序遗留)

1. **按动作的批准权限**(T15 的地基):`APPROVAL_ACTIONS` 每个动作加 `approvePermission`(**默认 `approvals.review`**,本单所有既有动作都用默认;T15 会给六合彩作废设 `lottery.review`)。审批列表与批准接口(`src/app/api/admin/approvals/route.ts` 现在两处写死 `approvals.review`)改为**按动作判批准权限**:列表只列出「我有权批准」的动作(+「我提交的」不受限),批准 / 驳回接口按该动作的权限判;租户超管照旧自动拥有(`countApprovers` 的既有口径:`isSuper` 或角色含该权限)。**`countApprovers(tenantId)` 升级成按动作数**(如 `countApproversFor(tenantId, actionKey)`),旧签名的调用点逐个判该改还是保留(`grep -rn "countApprovers(" src`)。
2. **人数与现实对齐**(PRD §3.4 第 1 条):
   - 写一个**纯函数**(放 `approvalSpec.ts`,无 IO;T13b 已写过 `maxFeasibleRequired` / `isRequirementUnreachable` / `soloRelaxExit`,**复用与整理它们,别另起一套**):「这一类最多能要求几人批 = 该动作在职且有批准权限的人数 − 1」(提交人不能批自己)。
   - **保存审批人数时**(`PUT /api/admin/approvals/config` 与 T13b 的放松审批路径):任一类 `required` 超过它的上限 → **拒绝并说出当前可审批人数与是哪一类**。**调低 / 调成 0 不受此限**(那是放松,走 T13b 的放松审批或锁死出口)。
   - **减审批人的门槛改用同一个纯函数**(`canReduceApprovers`,现在只要求闸开时总审批人 ≥ 2,`approvalSpec.ts`):停用操作员 / 改操作员角色 / 改角色权限,做完之后**任一类 `required > 0` 的动作凑不齐(该动作批准人数 − 1 < required)→ 拒绝并说出是哪一类、还剩几人**。`approverCountAfter`(`approvals.ts`)相应按动作算。**四个入口共用这一个判定**(今天散在 `src/app/api/admin/operators/[id]/route.ts` 与 `roles/[id]/route.ts` 里,`test/approvalWiring.test.ts` 有「四个减审批人的入口都挂了门槛校验」的守卫 —— 先读清是哪四个,别漏)。`test/approvalSpec.test.ts` 里 `canReduceApprovers` 的四条既有用例**随新判定改、不许删**(意图:闸关时随便减 · 闸开时不许减到凑不齐)。`canEnableApprovals`(开闸至少 2 名审批人)保持。
3. **Q8 边角改按 B(D-341,PO 拍板)**:T13b 的锁死单人出口里,「总开关」的单人放行条件由字面「所有类都凑不齐」改为「**『放松管控』这一类本身凑不齐**(所需人数 > 在职审批人 − 1)时,允许单人关总开关」。改 `approvalSpec.soloRelaxExit` 的那一个分支 + 单测(补 PRD 里的极端组合:没有审批人 + 某类配成 0 → 单人可关总开关;放松管控这一类凑得齐时,关总开关仍要审批)。
4. **执行前重核**(PRD §3.4 第 2 条,`approvals.ts#executeClaimed`,在 `action.execute` 之前):逐个核**每个已投票的人**仍是在职操作员、仍有该动作的批准权限;核**提交人**仍在职、仍有该动作的**提交权限**(`submitPermission` 从此有了消费方;`control.relax` 的提交权限用 T13c 的 `submitPermissionOfRelax(payload)`)。任一不过 → 落 `FAILED` 并写明**谁、为什么**(如「投票人 xx@…已被停用,其批准作废」),走既有 `fail()` 路径(留 `approval.failed` 审计 + 下面第 5 条的通知)。租户作用域、租户超管口径同 `countApprovers`。
5. **每种结局留痕与通知**(PRD §3.4 第 3 条):
   - **审计**:过期、执行中断今天只把行落成终态、不写审计(`approvals.ts` 三处:批准前的惰性判定、`sweepStale`、`releaseStaleHolder`)—— 补 `approval.expired` / `approval.interrupted`(带动作、提交人、目标);**只在行状态真的被这次更新改变时才写**(`updateMany` 命中行数 > 0,三处可能重复处理同一行,别写两条);执行失败已有 `approval.failed`。
   - **通知提交人本人**:执行失败、过期、执行中断各发一条后台站内信(标题 / 正文说清是哪个动作、什么结局、原因、下一步)。**仓库里没有「发给某一个操作员」的通道**(`sendToTenantOperators` 发给整个租户的运营,`listForOperator` 按租户整体读):本单补这条通道 —— 发送侧新函数(如 `sendToOperator({ tenantId, operatorId, senderLabel, title, body })`,`audience: 'OPERATOR'`,把操作员 id 放进 `targetUserId`(该列是无外键的纯字符串;**不改 schema、不动 `prisma/schema.prisma` 文件,含注释**))、读取侧 `listForOperator` 改为读 `OPERATORS`(全租户)∪(`OPERATOR` 且 `targetUserId = 本人 id`)。**隔离必须两个方向都钉**:别的操作员看不到发给我的;**玩家侧**(`listForUser` 只读 `USERS` 与 `USER`+本人)看不到任何 `OPERATOR` 行;已读回执沿用 `NotificationRead`。`docs/data-model.md` 里 `Notification` 的受众值同步(`OPERATORS | OPERATOR | USERS | USER`);schema 文件里那行注释的滞后留给后续 schema 批,**回报 ④ 写明**。通知发送失败不许打断审批终态落库(与既有 best-effort 取舍一致),但要在服务端日志留一行。
   - **驳回 / 撤回**不在 PRD 要求内,不加通知。
6. **审批执行路径也写业务审计**(PRD §3.4 第 4 条):逐个动作对比「直接路径写的业务审计」与「走审批时执行器写的审计」(`approvalActions.ts` 各 `execute` vs 对应路由):**公告 / 群发**(`notification.broadcast`)、**启用活动**(`promo.activate`)今天只有 `approval.*`,业务审计缺失 → 执行器同时写与直接路径**同名同形**的业务审计;其余动作若对比出同类缺口(如密码重置、调额),**只登记不扩范围**:能一行补上且形状与直接路径一致的就补,否则回报 ④ 列出。审计动作名 / metadata 形状与直接路径保持一致(按动作筛「谁发过群发」时不能因为走没走审批而漏)。
7. **公告修改进审批**(PRD §3.4 第 5 条 · D-326 Q6):审批闸开着时,**改公告正文 / 标题、或把草稿改成已发布**转成一张「公告修改」审批单(新动作 `announcement.edit`,`submitPermission` 与 `PATCH /api/admin/announcements/[id]` 现有权限 `notifications.manage` 一致,`targetType: 'Announcement'`,`targetId` = 公告 id);payload = 提交时的那一份内容(标题 / 正文 / 是否发布);**批的是内容**:用 `currentFingerprint` 记下**提交时那条公告的内容指纹**,批准执行前比对,期间被别人改过 → 整单作废(与营销活动的指纹同一原则,复用 `approvals.ts` 的机制)。**撤下(已发布 → 未发布)、删除、置顶切换属于收紧或无关,直接生效**。混合 PATCH(既含被闸的字段又含直接生效的字段)按 T13b「收紧立即生效、被闸的转审批」的口径拆开,并在响应里说清哪些已生效、哪些在等批。**数同类**:先读 `announcements/route.ts`(POST 建公告)—— 若能直接建出「已发布」的公告,同样属于「发布」,一并进闸(并写明);闸关着时全部照旧直接生效。新动作的行为用例加进 T12 的 `scripts/e2e-approval-wiring-http.ts` 与覆盖清单(闸开 / 批准 / 闸关三态),否则 T12 的覆盖清单守卫会红(那正是它的用处)。
8. **文案残留清理**(PRD §3.4 第 6 条):`src/lib/deploymentConfig.ts` 里审批闸那几条的「四类」/ 列出的动作名(`:323` 附近)、`approvals.ts` 注释「四个提交点」,按实际改 —— **别手写数字**(`docFacts` 钉着计数事实;能不写数就不写,要写就取自 `APPROVAL_ACTIONS.length`);`approvals.ts#approvalStatusFor`(零调用方,先 `grep -rn "approvalStatusFor" src scripts test docs` 确认)**删除**。审批页页头 / 说明里若列了动作类数,同样改成不写死。
9. **「等谁批」点名**(T11 遗留):`submitApproval` / `requireApproval` 的返回值加「可批准的人」(该动作的批准人里去掉提交人;给显示名 / 邮箱,租户作用域),各提交点在告诉运营「已提交审批、需 N 人批准」时**同时点名**(人数多时前 3 个 + 「等 N 人」)。**先 `grep -rn "pending: true\|需要.*人批准\|已提交审批" src` 列出所有提交点的提示**(人工入账 · 放松管控 · 调额 · 群发 · 活动启用 · 密码重置 · 提现放行 · 公告修改……),逐个改;没有可批准的人时(不该发生,门槛应已拦住)如实说「当前没有可批准的人」。
10. **T13c 遗留(不强制重构)**:托管四动作走 `relaxGate.saveTenantConfigWithRelaxGate`,而 `PUT /api/admin/tenant` 与 `PUT /api/admin/approvals/config` 仍是内联编排 —— 共用的那一半(拆分 · 查在途建单 · 落库副作用)已只有一份。**本单不为收敛而重构**;只有当你**因第 2 条改 `approvals/config` 路由的人数校验**而需要碰它时,顺手让它调用共用函数(若不碰则保持现状),并在回报 ④ 写明选了哪边。
11. **守卫与测试**(每项各一条,不合并;纯函数按真实数据形状喂,纪律 ②ˣ):可批人数 / 上限 / 减审批人门槛 / Q8 B 的纯函数各种形状;**执行前重核**(投票人被停用 / 被降权 · 提交人失去提交权限 · 正常放行,各走 `executeClaimed`);**留痕**(过期 · 中断 · 失败各一条审计,不重复写;三处入口都覆盖);**通知隔离两个方向**;三个动作的业务审计与直接路径同形(同一组输入两条路径出的 metadata 键集合一致);公告三态与指纹作废;`approvePermission` 映射与「路由必须按动作判权限」的接线守卫(钉调用点,纪律 ②⁗;守卫钉着 `approvals/route.ts` 里不再出现写死的 `'approvals.review'` 判定,而是按动作取);「等谁批」文案在所有提交点出现。

### 明确不做

- **不做**六合彩封盘后作废并入(T15)、解绑邮箱同闸(T16)、开通向导明问 / 审批页常驻「当前单人操作」(批 4 T44)、待办中心(T42)。
- **不改**审批的投票 / 过期 7 天 / 执行超时 10 分钟等既有语义;不改 T13b/c 的放松判定与拆分;不动 schema(**含 `prisma/schema.prisma` 的注释**);不新增权限 key(`approvals.review` 等已有);不新增页面。
- **不做**「审批人休假」(判人在不在要值班概念,PRD §10 已接受);不做撤回 / 驳回通知。
- 不改玩家侧任何页面与通知读取(只加隔离守卫)。

## 3. 交付物与取证

- `src/lib/approvalSpec.ts`(`approvePermission` 列 · 纯函数整理 · `canReduceApprovers` · `soloRelaxExit` B · 新动作 `announcement.edit`)· `src/lib/approvals.ts`(按动作计数 · 执行前重核 · 过期 / 中断审计 · 通知 · 可批准人名单 · 删 `approvalStatusFor`)· `src/lib/approvalActions.ts`(新动作定义 · 各执行器补业务审计)· `src/lib/notifications.ts`(`sendToOperator` + `listForOperator`)· `src/app/api/admin/approvals/route.ts` · `src/app/api/admin/approvals/config/route.ts` · `src/app/api/admin/operators/[id]/route.ts` · `src/app/api/admin/roles/[id]/route.ts`(及减审批人的其余入口)· `src/app/api/admin/announcements/route.ts` 与 `[id]/route.ts` · 各提交点的提示文案 · 审批页(`src/app/admin/approvals/ApprovalsClient.tsx`,仅当动作类数 / 列表权限需要)· `src/lib/deploymentConfig.ts`(文案)· 守卫 / 单测 / E2E · 文档 · 证伪留档 `docs/campaigns/2026-09-18-风控与审计整改/verify/t14/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema → `docs/data-model.md` | ✅(仅 `Notification` 受众值一处) | schema 文件本身不动 |
| 业务流程 → `docs/flows.md` | ✅ | 审批一节:按动作批准权限 · 人数校验 · 执行前重核 · 过期 / 中断留痕与通知 · 公告修改 |
| 新模块 → `docs/modules.md` | ❌(若新增文件则 ✅) | 有新文件跑 `npm run docs:sync` |
| 功能状态 → `docs/product-architecture.md` | ✅ | 统一审批闸那一行(`:469` 附近):动作与语义按现状写(别手写动作数) |
| 功能清单 → `docs/features.gen.py` `ROWS` + `npm run features` + xlsx | ✅ | 加 / 改一行「公告修改审批 · 审批执行前重核」,xlsx 一起提交 |
| 部署清单 → `docs/deployment-config.md`(生成物)| ✅ | `deploymentConfig.ts` 文案改后按生成器再生,别手改生成物 |
| `.claude/rules/*` | ❌ | 规则文本本单不改(批 1 收口时由指挥官统一提给 PO) |
| 后台页面 → `docs/operations.md`「后台页面的实机验收」 | ✅ 照做 | 见第 4 节 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(master `a98d4b5c`(T21 合入后),2026-09-19,指挥官核过;行号以函数名为准)

```
$ sed -n 186,290p src/lib/approvals.ts                  ← approveRequest(行锁计票 · 惰性过期不写审计)/ executeClaimed(fail 只写 approval.failed,无通知;执行前无重核)
$ sed -n 469,483p src/lib/approvals.ts                  ← sweepStale:落终态、不写审计
$ sed -n 30,70p src/lib/approvals.ts                    ← countApprovers(全租户口径,不看动作)/ approverCountAfter
$ sed -n 200,262p src/lib/approvalSpec.ts               ← canEnableApprovals(≥2)/ canReduceApprovers(只要求总数 ≥ 2)
$ grep -rn "approverCountAfter\|canReduceApprovers" src --include='*.ts'   ← operators/[id]/route.ts:21-22 · roles/[id]/route.ts:64-67
$ sed -n 20,30p src/app/api/admin/approvals/route.ts ; sed -n 55,62p src/app/api/admin/approvals/route.ts   ← 两处写死 hasPermission(operator, 'approvals.review')
$ sed -n 27,52p src/lib/notifications.ts ; sed -n 254,266p src/lib/notifications.ts   ← sendToTenantOperators(audience OPERATORS)/ listForOperator(只读 OPERATORS,按租户整体)
$ sed -n 2076,2092p prisma/schema.prisma                ← Notification:audience 字符串 · targetUserId 无外键的纯字符串
$ sed -n 14,50p "src/app/api/admin/announcements/[id]/route.ts"   ← PATCH:title / body / published 直接 update,不进闸
$ grep -rn "approvalStatusFor" src scripts test docs    ← 零调用方
$ sed -n 262,305p src/lib/approvalSpec.ts               ← T13b 的锁死出口三个纯函数(soloRelaxExit 待改 B)
```

## 4. 完成判据(= PRD §4 相关条目 + D-341)

### 先证明测量工具是对的
- 新守卫与新断言**两个方向都要断**:拿掉修复必红 · 构造的正常样例必绿;fixture 用构造的数据。
- 回报给出新旧 `# tests` 总数(基线以你开工时实测为准)并解释差值。
- 行为用例**走真实路由**(HTTP,`betting_test` 自建租户 / 多名操作员会话 / 角色,用完删净;先例 `scripts/e2e-approval-wiring-http.ts` · `scripts/e2e-control-relax-http.ts` · `scripts/e2e-approvals.ts`)。

### 行为
1. **人数校验**:设成超过「该动作可批人数 − 1」→ 保存被拒并说出是哪一类、当前可批人数;调低 / 调 0 不被本条拦。
2. **减审批人**:停用一个审批人会让某一类凑不齐 → 拒绝并说出是哪一类、还剩几人(四个入口各一条);不影响凑得齐的停用;闸关着随便减。
3. **Q8 B**:没有审批人 + 某类配 0 → 单人可关总开关;放松管控这一类凑得齐时关总开关仍要审批。
4. **执行前重核**:投票人被停用 / 降权后再触发执行 → FAILED 并写明谁、为什么;提交人失去提交权限 → FAILED;都不执行业务动作(业务效果未发生);正常路径不受影响。
5. **留痕与通知**:过期 · 执行中断 · 执行失败各写审计(**不重复**)并通知提交人本人(站内信);**别的操作员看不到、玩家看不到**;`listForOperator` 仍能读到原来的全租户运营通知。
6. **业务审计**:走审批的群发 / 公告 · 启用活动,审计里有与直接路径**同名同形**的业务审计。
7. **公告修改**:闸开时改正文 / 标题 / 发布 → 转审批、批准前旧内容仍在、批准后生效;期间别人改过 → 作废并写明;撤下 / 删除 / 置顶直接生效;闸关时照旧。
8. **按动作批准权限**:`APPROVAL_ACTIONS` 每项有 `approvePermission`;列表 / 批准 / 驳回接口按动作判(接线守卫钉调用点);既有动作行为不变(默认仍 `approvals.review`)。
9. **「等谁批」**:所有提交点的「已提交审批」提示都带点名;没有可批准的人时如实说。
10. **文案与死代码**:`approvalStatusFor` 已删(零引用);「四类 / 四个提交点」类残留清掉且不写死数字。
11. **T12 覆盖清单**:`announcement.edit` 三态在 `e2e-approval-wiring-http` 里各有断言,覆盖清单单测绿;既有守卫(`approvalSpec` · `approvalWiring` · `controlRelax` 等,改锚只随形状改、意图不变,回报 ② 逐条列出)全绿。
12. **隔离与资金**:`test/tenantScopeGuard.test.ts` · `test/rawSqlTenantGuard.test.ts` 绿(新增的计数 / 名单 / 通知查询带租户条件);不动记账、不动 schema。

### 实机(后台页:审批页;若审批页无改动则写明并只做接口层验证;在你自己的实例上用 `betting_test` 数据)
- **审批页**(`/admin/approvals`):列表按「我有权批准的动作」过滤后的形态、新动作「公告修改」的摘要渲染、过期 / 失败单的原因文案;**1350 与 1920 两种宽度**各记一份:各列实测宽度、`scroll.x` 数值、行高是否逐行一致(admin-design 判据数字);控制台零报错(属性类水合告警只有 `next dev` 才打印,在 `next dev` 上看,见 `docs/operations.md`「后台页面的实机验收」末尾勘误表)。运营收件箱(`/admin/notifications`)里提交人收到「执行失败 / 过期」站内信的实机截图或 DOM 证据。**读 DOM 时选择器要选对**(T13b 教训)。截图或 DOM 证据路径写进回报 ②。

### 证伪(≥ 14 份,各一份留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`,纪律 ②⁵;**证伪一律顺序跑**)
- F1 保存人数校验拿掉 · F2 减审批人门槛某个入口改回「总数 ≥ 2」(四个入口逐个,至少拆两个)· F3 门槛不按动作算 · F4 Q8 B 改回字面「所有类都凑不齐」· F5 执行前重核只查提交人不查投票人(或反之)· F6 重核拿掉 · F7 过期不写审计 · F8 中断不写审计 · F9 同一行被两处清扫写两条审计 · F10 失败 / 过期不通知提交人 · F11 通知发给了全租户运营 / 玩家可见(隔离两方向各一份)· F12 群发 / 活动启用执行器不写业务审计 · F13 公告修改不进闸 · F14 指纹比对拿掉 · F15 路由恢复写死 `'approvals.review'` · F16 某个提交点提示不点名 · F17 `announcement.edit` 从 T12 覆盖清单删掉 → 单测红。
- 每份核错误文案点名了被拆的那一项(纪律 ②ᵉ);「没走到那一行」不算证伪(纪律 ②‴ · ②⁶):尤其 F5 / F6,执行前更早的判据可能先挡住,必要时像 T11 的 F6 那样给 E2E 加开关蒙住更早的判据再证。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;新 / 改动的 E2E 与既有 `e2e-approvals` · `e2e-approval-wiring-http` · `e2e-control-relax-http` · `e2e-control-weakening-http` · `e2e-lottery-custody-relax-http` 在 `betting_test` 上跑一遍末行 `EXIT=0`(起 `next dev` 用自己的端口,用完杀掉并删自己的 `.next`)。

## 5. 文件触碰面

- 写:见第 3 节交付物 · `test/` 下新守卫与因形状改锚的既有守卫 · `scripts/e2e-approval-wiring-http.ts` · 新 E2E 脚本 + 聚合器 / 库址档位 / 清理登记(`scripts/test-rewards.mjs` · `scripts/dbScriptScopes.ts`)· `docs/flows.md` · `docs/product-architecture.md`(仅统一审批闸那一处)· `docs/data-model.md`(仅 `Notification` 受众值)· `docs/features.gen.py` + `docs/features.xlsx` · `docs/deployment-config.md`(生成物)· `docs/modules.md`(仅 `docs:sync`)· `docs/campaigns/2026-09-18-风控与审计整改/verify/t14/`
- **不碰**:`prisma/`(含注释)· `src/lib/lottery*.ts` · `src/app/api/admin/lottery/` · `src/lib/emailVerify.ts` · `src/app/api/admin/users/route.ts`(T16)· `src/lib/risk*.ts`(批 2 T22 并行改)· `src/lib/riskProfile.ts` · `src/app/admin/risk/` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `.claude/rules/` · `.env.example` · `fly.toml`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- 敏感目录 `src/lib/`(资金 / 权限 / 通知):先读 `src/lib/CLAUDE.md` 与 `.claude/rules/multi-tenant-isolation.md`(第 6 条:授予权限时授予者给得出吗 —— 减审批人的四个入口都过 `excessPermissions` / `roleEditableBy`,别绕)· `.claude/rules/change-discipline.md` 里「守卫与被验对象同源 / 至少一处不等于每一处 / 走到那一行 / 搬运 = 未审视」几条。
- 业务拒绝用 `DomainError` 子类(`ApprovalError` 已是),不抛裸 `Error`(有基线棘轮锁);运营可见文案 / 审计文案 / 通知正文不写 markdown(`test/noMarkdownLiterals.test.ts`)。
- **后台页动手前读 `.claude/rules/admin-design.md`**(审批页):每列 `width` 走档位常量、`scroll.x` = 列宽之和(既有审批待办表 `scroll.x` 是 `max-content`,属 T42 列宽批处理,本单**不改列定义**,实机记数字即可)、成功 toast 讲结果失败透出原因。
- **共享库**:`betting_test` 是共用的,造的租户 / 操作员 / 角色 / 审批单 / 公告 / 通知用完删掉,清理挂在「跑完」上;不许清空任何全局表(`test/e2eSharedDbScope.test.ts`);起实例用自己的端口(本战役已用过 3102–3109、3213–3218,建议 3110 起),`PLATFORM_ADMIN_HOST=` 置空。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止;`grep --include=*.ts` 要加引号。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。**worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
- 回报第 ③ 段有**范围 / 口径 / 与既有冲突 / 真金**类问题:选择题 + 你的推荐,不自己猜。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 7 条要审批页 / 收件箱实机证据(或写明无页面改动),第 8 条逐条对本单第 4 节;附加约束 3:指挥官在合并提交上独立复跑 typecheck 与新 E2E(含重核 · 留痕 · 通知隔离 · 公告指纹),逐份 `tail` 证伪留档核点名。
- 批 1 关卡验收(G1)会把本单纳入回看范围。
