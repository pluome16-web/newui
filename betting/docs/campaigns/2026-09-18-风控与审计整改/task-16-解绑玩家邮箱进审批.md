# T16 · 解绑玩家邮箱与协助重置密码同闸:新审批动作 `user.emailUnbind` · 执行前复检 · 走审批的留痕与通知

> 战役「风控与审计整改」批 1 第十张(T17 · T18 · T11 · T12 · T13a/b/c · T19 · T14 已合)。派单模式:自动。档位 **C**(账号安全:拿走玩家找回通道 · 审批层 · 后台用户 360 抽屉)。受战役附加约束 3 管 —— 指挥官在提交上跑 typecheck,逐条复核证伪留档。
> **规格 = 已批 PRD**:`docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.6(PO 2026-09-19 批)+ §4「解绑邮箱」两条 + §5 相关改动点。**本单不重新设计;PRD 与本单冲突时以 PRD 为准,冲突本身停下来报。** 任务单里写了「发现 X 就停下来报」的地方,就停下来报,不要自己做一个大的替代方案。
> **依赖已就绪**:T14 已合(`f034ac7c`):审批动作有 `approvePermission`;提交点返回「等谁批」(`approverHint`);`recheckActors` 执行前重核投票人与提交人;过期 / 中断 / 失败留痕并通知提交人。T17 已合:**`unbindEmailByAgent` 的审计已与解绑同事务且不吞失败**(PRD §3.6 第二句已由 T17 做完,本单只做回归验证,不重做)。**本单在这些之上做,不许另起一套。**

## 1. 背景

客服解绑玩家邮箱(`POST /api/admin/users` 的 `action: 'unbindEmail'`,权限 `users.resetPassword`)是「拿掉玩家一条找回通道」的动作。它与「协助重置密码」(`user.passwordReset`,已进审批闸)同为**帮玩家恢复账号访问、靠人工核身**的动作,而后者一个人点不了(闸开时要另一人批),前者却**一个人点一下就生效** —— 绕过办法就是:不走重置密码,改走解绑邮箱。

PRD 定的修法:给它一个新审批动作,提交权限沿用 `users.resetPassword`,批准权限默认 `approvals.review`,**默认人数与协助重置相同**;**闸关着时行为不变**(直接解绑)。

## 2. 范围 + 明确不做

### 做(逐条对应 PRD §3.6,细节以 PRD 为准)

1. **新审批动作**(`src/lib/approvalSpec.ts` 注册表,放在 `user.passwordReset` 那一项**之后**、`control.relax` 之前):key `user.emailUnbind`,label「解绑玩家邮箱」,`submitPermission: 'users.resetPassword'`,`approvePermission: 'approvals.review'`,`targetType: 'User'`,`targetId` = 玩家 id(同一玩家同一时刻只能有一张在途单)。payload:玩家 id · 用户名 · 核身说明(提交时固化,服务端校验非空,沿用路由现有 `note` 校验)· 提交时的邮箱**脱敏值**(供摘要与执行前复检,**不存明文邮箱**)。
2. **「默认人数与协助重置相同」**:租户已保存的审批配置里没有这个新 key 时,它的「需要几人批」**回落为 `user.passwordReset` 那一类当前的值**,而不是全局默认 1。做法你定(如注册表加一个 `defaultRequiredLike: 'user.passwordReset'` 字段,由 `parseApprovalConfig` 读),**只在存量配置缺这个 key 时生效**;租户在审批设置页显式保存过之后,值就是它自己存的(保存会写出所有 key)。`test/approvalSpec.test.ts` 里 `parseApprovalConfig` 的既有用例不许删,新增「缺 key 回落到协助重置的值」「显式配了就用自己的」「协助重置也缺 → 默认 1」三条。**`requiredFor` / `needsApproval` 的其余语义不变**(T15 并行在加「固定开启」,与你的改动都会碰 `approvalSpec.ts`:**你只动 `parseApprovalConfig` 那一小段与注册表你自己那一项,别重排文件其余部分**;合并冲突由指挥官处理)。
3. **路由改接闸**(`src/app/api/admin/users/route.ts` 的 `unbindEmail` 分支):
   - **顺序不变**:先权限判定(`users.resetPassword`,无权 → 403 + `auditUserRejected`)→ 再「玩家没绑邮箱 → 400」→ **然后**问审批闸:闸关着(`requireApproval` 返回 null)照旧直接 `unbindEmailByAgent`(行为与今天一字不差,含返回体);闸开着 → 提交审批单,响应形状照 `adjust` 分支已有的「已提交审批」写法(`pending: true`、`approvalId`、`requiredCount`、`approverHint` —— **先读那一段照着做,别自创字段名**)。
   - 转审批留痕:`writePendingApprovalAudit`(与 `adjust` 同一 helper),动作名 `user.email_unbind`、带核身说明与脱敏邮箱;**提交被拒**(如「该操作已在审批中」)同样 `auditUserRejected` 留痕后原样再抛(照 `adjust` 分支)。`REJECT_AUDITED` / `rejectedBase` 里 `unbindEmail` 已登记,核对而不是重复加。
   - 租户作用域:`target` 的取法保持(带租户条件),`requireApproval` 的 `tenantId` 取 `target.tenantId`。
4. **执行器**(`src/lib/approvalActions.ts`,`user.emailUnbind`):只调 `unbindEmailByAgent`(核身说明作为 `note` 传入,**审计与解绑同事务由它保证,一行不抄**)。**执行前复检**(挂起期间可能变了):
   - 玩家仍存在且属于本租户;
   - **玩家当前仍绑着邮箱**(挂起期间玩家自己已换绑 / 别人已解绑 → 失败并写明「该玩家已没有绑定邮箱 / 邮箱已变化」,**不解绑、不写审计、不给玩家发安全通知**)。判断放在 `unbindEmailByAgent` 的事务内(它本来就在事务里读改前值):**事务内读到 `email` 为空时抛业务错误**(`DomainError` 子类),而不是像今天那样照样清空并写一条 `before: null` 的审计。这条对**直接路径**同样生效(闸关着时路由已先拦「没绑邮箱」,所以行为不变;它只是把复检下沉到唯一实现里)。提交时脱敏值与执行时不一致(玩家换了邮箱)→ 同样失败并说明,不要静默解绑一个提交人没看过的新邮箱。
   - 执行成功后玩家侧的安全通知(`email_unbound_by_agent`)照旧由 `unbindEmailByAgent` 发,**发在执行时,不是提交时**。
5. **摘要与前端**:
   - 审批待办页对该动作的摘要读得懂:「协助解绑 <用户名> 的邮箱(<脱敏邮箱>)· 核身说明:…」(核身说明是审批人真正要看的东西,照 `user.passwordReset` 的摘要写法,截前 80 字);`href` 指向该玩家。
   - 用户 360 抽屉(`src/app/admin/users/Profile360Drawer.tsx` 的 `unbindEmail`):响应是 `pending: true` 时 toast 讲结果并点名「等谁批」(用 T14 的 `approverHint`,页面不自拼);被拒时透出原因;成功直接解绑时行为不变。**不新增按钮 / 页面 / 权限 key**。
6. **T12 覆盖清单**:新动作的三态行为用例(闸开 → 转审批且邮箱不动 · 批准后邮箱被解绑 · 闸关 → 直接解绑)加进 `scripts/e2e-approval-wiring-http.ts` 与覆盖清单(T12 的清单守卫会因新动作没补用例而红,那正是它的用处;先读它怎么要求「三态」)。
7. **守卫与测试**(每项各一条,不合并;纯函数按真实数据形状喂,纪律 ②ˣ;接线钉调用点,纪律 ②⁗):注册表映射(提交权限 `users.resetPassword`、批准权限 `approvals.review`)· 默认人数回落的三条(见 2)· 路由接闸的接线(`unbindEmail` 分支里 `requireApproval` 在权限判定与「没绑邮箱」判定**之后**、`unbindEmailByAgent` 直调**之前**,直调只出现在「闸关」那一支)· 执行器只调 `unbindEmailByAgent`(不抄判定)· **复检**(事务内读到无邮箱 → 拒绝且无审计无通知;提交时脱敏值与执行时不一致 → 拒绝)· 提交被拒与转审批的留痕· 摘要文案。**既有守卫随形状改锚、意图不变,回报 ② 逐条列出**:`test/identitySpec.test.ts`(解绑守卫 `regionFrom(... 'export async function unbindEmailByAgent' ...)` 那几条;`:273-288` 一带的「解绑权限写法」)· `test/auditSameTx.test.ts`(解绑那两条,钉着路由把 `note` 交给解绑函数)· `test/approvalWiring.test.ts`(提交点清单)· `test/approvalSpec.test.ts`。

### 明确不做

- **不重做**解绑审计同事务(T17 已做,只回归)、不改核身说明的校验规则(非空 · 最长 200)、不改 `users.resetPassword` 权限的授予方式。
- **不做**「解绑邮箱」的别的入口(客服只有这一个入口,数同类:`grep -rn "unbindEmailByAgent\|email_unbind" src scripts` 确认只有 `users/route.ts` 一处调用,若发现第二个入口 → 停下来报)。
- **不改**协助重置密码(`user.passwordReset`)本身、审批引擎语义(T14 已定)、玩家侧任何页面与文案(玩家感知的只有「客服解绑要等另一人批」这一步延迟,不动知识库源文 —— 具体审批流程不是玩家规则)。
- 不动 schema(含 `prisma/schema.prisma` 的注释);不新增权限 key;不新增页面。

## 3. 交付物与取证

- `src/lib/approvalSpec.ts`(新动作 · 默认人数回落)· `src/lib/approvalActions.ts`(执行器与摘要)· `src/lib/emailVerify.ts`(仅 `unbindEmailByAgent`:事务内无邮箱则拒绝)· `src/app/api/admin/users/route.ts`(`unbindEmail` 分支)· `src/app/admin/users/Profile360Drawer.tsx`(`unbindEmail` 对 `pending` 的处理)· 守卫 / 单测 / E2E · 文档 · 证伪留档 `docs/campaigns/2026-09-18-风控与审计整改/verify/t16/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema | ❌ | 不动 |
| 业务流程 → `docs/flows.md` | ✅ | 审批一节补「解绑玩家邮箱」;账号安全 / 客服解绑那一段补「闸开时转审批、执行前复检」 |
| 新模块 → `docs/modules.md` | ❌(若新增文件则 ✅) | 有新文件跑 `npm run docs:sync`;**冲突时只取生成块,手写行别整份取一侧**(L-151) |
| 功能状态 → `docs/product-architecture.md` | ✅ | 统一审批闸那一行动作与语义按现状写(**别手写动作数**);客服解绑邮箱那一行 |
| 功能清单 → `docs/features.gen.py` `ROWS` + `npm run features` + xlsx | ✅ | 改 / 加一行「客服解绑邮箱进审批」,**xlsx 一起提交** |
| `.claude/rules/*` | ❌ | 不改规则文本 |
| 后台页面 → `docs/operations.md`「后台页面的实机验收」 | ✅ 照做 | 见第 4 节 |
| 玩家侧规则 → `docs/knowledge-base-player.md` | ❌ | 见「明确不做」 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(master `以你开工时的提交为准`,指挥官核过;行号以函数名为准)

```
$ sed -n 214,236p src/app/api/admin/users/route.ts            ← unbindEmail 分支:权限 → 没绑邮箱 → 直接 unbindEmailByAgent(不问闸)
$ sed -n 248,262p src/app/api/admin/users/route.ts            ← adjust 分支的 requireApproval / 转审批留痕写法(照抄形状)
$ sed -n 245,290p src/lib/emailVerify.ts                      ← unbindEmailByAgent:事务内读改前值、清空、审计同事务;不判「已无邮箱」
$ grep -n "user.passwordReset" src/lib/approvalActions.ts src/lib/approvalSpec.ts   ← 协助重置的注册表项 / 执行器 / 摘要(照它写)
$ sed -n 740,760p src/app/admin/users/Profile360Drawer.tsx    ← 前端 unbindEmail:发请求、成功 toast
$ grep -rn "unbindEmailByAgent\|email_unbind" src scripts --include='*.ts' --include='*.tsx'   ← 入口只应有 users/route.ts 一处
```

## 4. 完成判据(= PRD §4「解绑邮箱」两条 + 验收里 T16 相关条)

### 先证明测量工具是对的
- 新守卫与新断言**两个方向都要断**:拿掉修复必红 · 构造的正常样例必绿;fixture 用构造的数据。
- **开工先实测基线 `# tests`**(提交前干净状态跑一次 `npm test`,记下数),回报给出新旧总数并解释差值。
- 行为用例**走真实路由**(HTTP,`betting_test` 自建租户 / 多名操作员会话 / 玩家,用完删净;先例 `scripts/e2e-approval-wiring-http.ts` · `scripts/e2e-approval-semantics-http.ts` · `scripts/e2e-audit-same-tx-http.ts`)。

### 行为
1. **闸开 → 转审批**:审批总开关开着,持 `users.resetPassword` 的客服点解绑 → 响应 `pending: true` 并点名「等谁批」;玩家邮箱**保持不变**;留一条转审批审计(带核身说明与脱敏邮箱)。批准后(另一名持 `approvals.review` 的人)邮箱被解绑、玩家收到安全通知、`user.email_unbind` 与 `.note` 两条审计与解绑同事务。
2. **闸关 → 行为与今天一字不差**:直接解绑,返回体不变。
3. **不许自批 · 权限**:提交人不能批自己;没有 `users.resetPassword` 的人提交被拒(403,`auditUserRejected` 留痕);没有 `approvals.review` 的人批不了。
4. **默认人数与协助重置相同**:存量租户配置里没有这个 key,协助重置配 2 → 解绑邮箱要 2 人批;租户显式保存后用自己的值。
5. **执行前复检**:挂起期间玩家自己换了邮箱 / 已被别人解绑 → 批准后执行失败并写明原因,**邮箱不动、无 `user.email_unbind` 审计、玩家不收安全通知**;提交人收到失败通知(T14 通道,你验证不重做)。
6. **T17 回归**:审计写入抛错(注入)→ 解绑回滚(邮箱还在、验证码行未被作废);两档路径(闸关直接解绑、走审批执行)各一条。
7. **同一玩家已有在途解绑单再提交**被告知「已在审批中」并留痕;提交被拒留痕。
8. **T12 覆盖清单**:新动作三态在 `e2e-approval-wiring-http` 里各有断言,覆盖清单单测绿;既有守卫(`approvalSpec` · `approvalWiring` · `identitySpec` · `auditSameTx`)全绿,改锚只随形状改、意图不变。
9. **隔离与资金**:`test/tenantScopeGuard.test.ts` · `test/rawSqlTenantGuard.test.ts` 绿;不动记账、不动 schema。

### 实机(后台页:用户管理的 360 抽屉「解绑邮箱」;在你自己的实例上用 `betting_test` 数据)
- 闸开时点「解绑邮箱」填核身说明提交:toast 的文案读得懂并点名等谁批;抽屉里玩家邮箱仍显示已绑;审批待办页里该单的摘要读得懂。闸关时直接解绑的提示不变。**读通知 / 文案要读真实路径产生的,不手写正文**(T14 教训)。
- 控制台零报错(属性类水合告警只有 `next dev` 才打印,在 `next dev` 上看,见 `docs/operations.md`「后台页面的实机验收」末尾勘误表);抽屉本身的布局不改,不要求 1350 / 1920 列宽数字(没有列定义改动);审批待办页的表格只看摘要格,不改列定义。截图或 DOM 证据路径写进回报 ②;**读 DOM 时选择器要选对**。

### 证伪(≥ 10 份,各一份留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`,纪律 ②⁵;**证伪一律顺序跑**)
- F1 路由不问审批闸(直接解绑)· F2 `requireApproval` 放到权限判定之前 · F3 闸关那一支也提交审批 · F4 默认人数不回落(缺 key 用全局 1)· F5 回落读错 key(读了别的动作)· F6 执行器不复检「已无邮箱」(仍清空并写 `before: null` 审计)· F7 不复检提交时脱敏值与执行时是否一致 · F8 执行器抄了一份判定而不调 `unbindEmailByAgent` · F9 转审批不留痕 · F10 提交被拒不留痕 · F11 前端对 `pending` 当成功直接说「已解绑」(接线 / 文案守卫)· F12 `user.emailUnbind` 从 T12 覆盖清单删掉 → 红 · F13 T17 回归:把解绑审计移出事务 → 红。
- 每份核错误文案点名了被拆的那一项(纪律 ②ᵉ);「没走到那一行」不算证伪(纪律 ②‴ · ②⁶):尤其 F6 / F7,更早的判据(路由里的「没绑邮箱」)可能先挡住,必要时构造「路由通过、执行时才变化」的时序再证;初始状态要能显出差异。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;新 / 改动的 E2E 与既有 `e2e-approvals` · `e2e-approval-wiring-http` · `e2e-approval-semantics-http` · `e2e-audit-same-tx-http` · `e2e-account-security` 在 `betting_test` 上跑一遍末行 `EXIT=0`(起 `next dev` 用自己的端口,用完杀掉并删自己的 `.next`)。

## 5. 文件触碰面

- 写:见第 3 节交付物 · `test/` 下新守卫与因形状改锚的既有守卫 · `scripts/e2e-approval-wiring-http.ts` · 新 E2E 脚本 + 聚合器 / 库址档位 / 清理登记(`scripts/test-rewards.mjs` · `scripts/dbScriptScopes.ts`)· `docs/flows.md` · `docs/product-architecture.md`(仅审批闸与客服解绑那两处)· `docs/features.gen.py` + `docs/features.xlsx` · `docs/modules.md`(仅 `docs:sync`)· `docs/campaigns/2026-09-18-风控与审计整改/verify/t16/`
- **不碰**:`prisma/`(含注释)· `src/lib/lottery*.ts` · `src/app/api/admin/lottery/` · `src/app/admin/lottery*/`(T15 并行)· `src/lib/risk*.ts` · `src/app/admin/risk/` · `src/lib/approvals.ts` 引擎主体(T14 已定语义;确需改动 → 停下来报)· `docs/CHANGELOG.md` · `docs/roadmap.md` · `docs/knowledge-base-player.md` · `.claude/rules/` · `.env.example` · `fly.toml`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- 敏感目录 `src/lib/`(账号安全 / 权限):先读 `src/lib/CLAUDE.md` 与 `.claude/rules/multi-tenant-isolation.md`;`.claude/rules/change-discipline.md` 里「守卫与被验对象同源 / 至少一处不等于每一处 / 走到那一行 / 搬运 = 未审视」几条。
- 业务拒绝用 `DomainError` 子类(`ApprovalError` 已是),不抛裸 `Error`(有基线棘轮锁);运营可见文案 / 审计文案 / 通知正文不写 markdown(`test/noMarkdownLiterals.test.ts`)。
- **共享库**:`betting_test` 是共用的,造的租户 / 操作员 / 玩家 / 审批单用完删掉,清理挂在「跑完」上;不许清空任何全局表(`test/e2eSharedDbScope.test.ts`);起实例用自己的端口(**3160–3169**),`PLATFORM_ADMIN_HOST=` 置空。
- 临时文件与证伪备份**不要放进 worktree 的扫描面**(不要建 `.tmp` 之类目录留在仓库里被「未跟踪未忽略」面扫到);要放就放 `.log`(已忽略)或收尾前删干净并回报确认。证据留档用 `.md` / `.txt`。
- 文档里**不要手写计数**(`docFacts` 会红)。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止;`grep --include=*.ts` 要加引号。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。**worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
- 回报第 ③ 段有**范围 / 口径 / 与既有冲突 / 真金**类问题:选择题 + 你的推荐,不自己猜。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 7 条要用户 360 抽屉与审批待办页实机证据,第 8 条逐条对本单第 4 节;附加约束 3:指挥官在合并提交上独立复跑 typecheck 与新 E2E(含转审批 · 批准后解绑 · 复检 · T17 回归),逐份 `tail` 证伪留档核点名。
- 批 1 关卡验收(G1)会把本单纳入回看范围。
