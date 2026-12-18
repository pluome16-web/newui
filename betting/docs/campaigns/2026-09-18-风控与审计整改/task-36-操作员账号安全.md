# T36 · 操作员账号安全四件:锁号审计与通知 · 陌生设备登录提醒 · 超管强制两步验证 · 替人重置两步验证

> 战役「风控与审计整改」批 3(PO 2026-09-20 批 PRD,台账 D-364;执行模型 Sonnet 5,D-366)。派单模式:自动。档位 **C**(跨层:服务 / 接口 / 页面 / 认证)。受战役附加约束 3 管。
> 规格(**定稿冻结,只读,以它为准**):`docs/prd/2026-09-20-operator-account-security.md` —— 全文。**新表 `OperatorLoginEvent` 已由 TS1 落库并已 generate**(schema 与上报登记 EXCLUDED 已在 master;你**不要动 `prisma/schema.prisma` 与 `reporting.ts`**)。

## 1. 背景(业务语言)

后台操作员账号是这个平台最值钱的门:一个被撞库的超管账号能改所有配置、批所有审批。现状:连错密码锁 15 分钟,但**锁了没人知道**(审计和通知都没有);换个陌生设备登录**没有任何提醒**(玩家侧有,操作员侧没有);超管可以**不开两步验证**,也可以自己把它关掉;没有「替另一位管理员重置两步验证」的出口。本单补这四件。

## 2. 范围(以 PRD §3.1–§3.4 为准;下面是落点提示与你容易踩的地方)

### ① 锁号写审计并通知(PRD §3.1)
- `src/lib/auth.ts` 的 `recordOperatorFailure` 返回 `lock`,**三个调用点都把它丢了**(`admin/auth/login/route.ts` 两处、`admin/auth/change-password/route.ts` 一处 —— 行号自己 grep)。抽成**一个函数**(如 `onOperatorLocked`),三处只调它;**`lock` 为真的那一次、且仅那一次**做:审计 `admin.login_locked`(字段见 PRD §3.1)+ 通知(租户侧:本人 + 同租户持 `operators.manage` 的其余在职操作员,逐人 `sendToOperator`;平台操作员只审计不通知)。
- 「同租户持某权限的在职操作员」没有现成函数:在 `approvals.ts` 已有的 `holds` 写法基础上新增**一个只解析不发送**的收件人解析函数(供 ①②④ 共用,**口径只有一份**)。必须带 `tenantId` 条件,排除自己重复、排除停用者。
- **写审计 / 发通知失败不阻塞登录失败响应**,但服务端日志留一行(与既有 best-effort 一致)。文案不写 markdown 记号。

### ② 陌生设备登录提醒(PRD §3.2)
- 新服务 `src/lib/operatorLoginAlert.ts`:`recordOperatorLogin`,在 `admin/auth/login/route.ts` **建会话之后**调一次。**判定必须走共享的 `loginDeviceSpec`**(`deviceIdentity` / `loginVerdict` / `alertQuotaVerdict` / `loginAlertConfig` **逐字不改**,不许在操作员侧另写一份判定);先读玩家侧 `src/lib/loginAlert.ts` 的调用顺序与注释,**语义逐字对齐**:总开关关着 → **照判、照落 `OperatorLoginEvent` 行、只是不通知**;冷启动(无基线)不提醒并用当前有效会话当种子;每日条数上限沿用租户 `loginAlert.maxPerDay`;国家解析失败 fail-open(地理维度整个不参与)。
- **平台操作员(`tenantId === null`)直接返回**:不落行、不通知。
- 通知收件人 = 本人 + 同租户持 `operators.manage` 的其余在职操作员(同 ① 的解析函数);正文写设备摘要、国家、时间、脱敏 IP,并提示「不是你本人的话请立即改密码并联系管理员」(不写方位词)。
- **保留期清理**:沿用玩家侧同一个清理任务,**扩一张表**(`loginAlert.ts#cleanupLoginEvents` 所在处),**不新增定时任务**;清理按租户 + 时间删,带租户条件。
- **不存原始 IP、不存 UA 原文**(只存 `deviceHash` / `deviceLabel` / 脱敏 IP)。

### ③ 超管强制两步验证(PRD §3.3)
- 「超管」= `Operator.isSuper === true`(**只认这一列**,不认角色名;`isTenantSuper()` 那套读法不用)。
- 在 `AdminRootLayout.tsx` 里 `mustChangePassword` 强制跳转的**同一处**加第二个条件(两侧共用的唯一一处,`test/tenantLaunch.test.ts` 钉着不许两侧各写一份;先读它):超管已登录但 `twoFactorEnabled` 为假 → 除账号安全页(平台 `/platform/security`、租户 `/admin/security`)与退出登录外一律重定向到账号安全页,页头醒目写「超级管理员必须先绑定两步验证才能使用后台」。**顺序:先强制改密、后强制绑 2FA。** 接口层**不拦**(PRD 已接受的取舍)。
- **无宽限期、无租户级开关、不进放松管控登记表**。
- `admin/2fa/disable`:对 `isSuper` 直接拒绝(抛 `DomainError` 子类,说明「超级管理员的两步验证只能由另一位管理员替你重置」);非超管行为不变。
- 读「操作员是否有 2FA」的地方有六处(PRD §5 列了:登录闸 · 三个 2fa 接口 · 列表 · 页面),**逐个过一遍**,回报 ② 写结论。

### ④ 替人重置两步验证(PRD §3.4)
- 新接口 `POST /api/admin/operators/[id]/reset-2fa`,权限 `operators.manage`;**闸与 `operators/[id]` PATCH 完全一致**(同组织:平台只管平台账号、租户只管本租户 · 非超管不能动超管 · **不能重置自己**);原因必填(服务端校验,纯空白也拒);对**未开 2FA** 的目标返回明确提示、**不写审计**。
- 一个事务内:清空 `twoFactorEnabled` / `twoFactorSecret` / `lastTotpStep`;**删除该操作员全部会话**;写审计 `operator.2fa_reset`(`metadata`:`reason`、被重置者邮箱、`wasSuper`)。事务外:通知被重置的本人(租户侧;平台操作员只审计)。**不进审批闸。**
- UI:操作员管理页(`OperatorsClient.tsx`,平台与租户两侧共用同一组件)每行操作里新增「重置两步验证」:仅当该操作员已开 2FA 才可点,**点不动时置灰并说明原因**(`Tooltip` 要包在外层可交互容器上,先例 `DisabledWithReason`,见 `admin-design.md`);弹窗原因必填。

### 数同类 / 连带
- 审计动作名 `admin.login_locked` · `operator.2fa_reset` 先用英文键(T31 之后统一登记中文名,不阻塞);若仓库有「审计动作必须登记」的守卫,按它办。
- 强制闸只一处:`test/tenantLaunch.test.ts` 不许红。
- 文档回写见第 3 节。

### 明确不做
- 不做:登录失败逐次审计 · 解锁按钮 · 操作员恢复码 · 平台超管通知 / 收件箱 · 登录历史页(PRD §2 非目标)。
- **不改** `prisma/schema.prisma` · `src/lib/reporting.ts`(TS1 已做)· 玩家侧 `LoginEvent` 相关代码与 `loginDeviceSpec.ts` 的判定函数(只许**调用**)· `.claude/rules/` · PRD · CHANGELOG(指挥官写)。
- 不新增权限、不新增定时任务、不新增配置项。

## 3. 交付物与取证

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 认证 / 登录 / 锁号 / 强制 2FA / 重置流程 → `docs/flows.md` | ✅ | |
| 新增 / 改流程 · 状态 → `docs/product-architecture.md` · `docs/change-map.md`(如涉及) | ✅ | |
| 新增模块 → `docs/modules.md` | ✅ 由 `npm run docs:sync` 重生成 AUTO 块,别手写计数 | |
| 已实现功能 → `docs/features.gen.py` 的 `ROWS` | ✅ **只改 `features.gen.py`,不要跑 `npm run features`、不要提交 `features.xlsx`**(同批有别的单也改它,xlsx 是二进制会冲突;指挥官合并后统一重生成) | |
| 新增 / 改后台页面 → 后台实机验收 | ✅ 见第 4 节 | |
| 新增运维一次性动作 → `docs/handover-deployment.md` | ✅ **新增交接动作**:平台至少保留两名超管;超管全被锁只能改库;强制 2FA 上线当天存量超管会被要求绑定 | |
| schema / `docs/data-model.md` | ❌ | TS1 已做 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(以你开工时的 master 为准)

```
$ grep -rn "recordOperatorFailure\|isLocked" src --include='*.ts' --include='*.tsx' | head
$ grep -n "mustChangePassword" -r src --include='*.tsx' --include='*.ts' | head
$ grep -rn "twoFactorEnabled" src --include='*.ts' --include='*.tsx' | head -30    ← 读 2FA 的六处
$ sed -n 1,80p src/lib/loginAlert.ts                                              ← 玩家侧先例(顺序与注释)
$ grep -n "model OperatorLoginEvent" -A45 prisma/schema.prisma                    ← TS1 落的表
```

## 4. 完成判据

### 先证明测量工具是对的
- 开工先跑基线 `npm test`,记 `# tests` / `# fail`;回报给新旧总数并解释差值(新增测试条数逐个列出)。
- 国家维在测试库里的地理数据只有极少几行(fail-open):E2E 里**先断言夹具能产出两个不同国家**,再跑主断言(change-discipline「前置断言 = 夹具足够」)。

### 行为(对应 PRD §4,逐条都要有物证)
1. ①:同一操作员连错 5 次 → **恰好一条** `admin.login_locked` 审计;租户侧本人与同租户持 `operators.manage` 者各一条站内信(别的租户的人 / 无权限者收不到);平台操作员只有审计;第 6 次起(锁定期内)不再产生通知;**三个调用点(登录密码错 · 登录动态码错 · 改密码旧密码错)各有一条用例**。
2. ②:换设备 / 换国家 → 本人与同租户管理员收到提醒;同设备同国家不提醒;首次登录(无基线)不提醒;超每日上限不再提醒;租户关着「登录提醒」→ 照落行不通知;平台操作员 → 不落行不通知。
3. ③:超管未开 2FA → 除账号安全页与退出外全部重定向;绑定后放行;非超管不受影响;超管对 `disable` 被拒;强制改密与强制 2FA 同时成立时顺序正确。
4. ④:有权限者替同组织操作员重置 → 2FA 清空、会话全删、审计带原因、目标(租户侧)收到通知;非超管不能重置超管;不能重置自己;跨组织被拒;原因为空被拒;对未开 2FA 的目标提示且不写审计;被重置的超管下次登录被强制重新绑定。
5. 隔离:所有新查询带租户条件(`tenantScopeGuard` · `rawSqlTenantGuard` 绿);收件人解析只在本租户内。
6. **判定只有一份**:接线守卫钉「`recordOperatorLogin` 调用 `loginDeviceSpec` 的判定函数、操作员侧没有另写判定」(读源码守卫必须用 `regionFrom` 切段,锚点丢了要炸,纪律 ②ᵃ)。
7. 后台页实机(`next dev` 上看,端口 **3170–3179**):操作员管理页(新操作项与置灰说明 · 弹窗)· 账号安全页强制态 · 站内信收件箱三类通知;1350 / 1920 各量一份(列宽、`scroll.x`、行高、**控制台零报错** —— 属性类水合与库告警只有 `next dev` 才打印)。
8. E2E(`betting_test`,自建租户与操作员,跑完删净、清理挂在「跑完」上;**新 HTTP E2E 要登记进聚合器 `scripts/test-rewards.mjs`**,`test/regressionCoverage.test.ts` 会查):锁号一条龙 · 陌生设备一条龙 · 强制 2FA · 重置一条龙(含被重置超管重新被强制)。⚠️ **自建租户绑域名后,服务端租户缓存最多 2 秒才看见新绑定(台账 L-155)**:用该租户**独有的 `*.localhost` 域名**(此前没人请求过)并从 `http://<该域名>:<端口>` 直连(Node `fetch` 丢 Host 头),或在改绑后等 ≥ 2.5 秒再发第一个请求;**不要复用 `localhost` 去改绑**。
9. 既有守卫与 E2E 全绿,改锚只随形状改、意图不变。

### 证伪(≥ 8 份,各一份留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`;**顺序跑,证伪期间不起构建**;每次证伪日志文件名带轮次)
- F1 三个调用点里去掉其中一个对锁定后果函数的调用 → 对应那条调用点用例红并点名(**证「至少一处 ≠ 每一处」**:三个调用点各一份或一份里逐个)。
- F2 让 `lock` 每次都为真 / 锁定期内也通知 → 「第 6 次起不再通知」红并点名。
- F3 去掉 `recordOperatorLogin` 里 `tenantId === null` 直接返回 → 「平台操作员不落行」红。
- F4 总开关关着时不落行(玩家侧语义反过来)→ 「照判照落行」红并点名。
- F5 把陌生设备判定在操作员侧另写一份(或不调 `loginVerdict`)→ 接线守卫红并点名。
- F6 去掉 `AdminRootLayout` 的强制 2FA 条件 → 强制用例红;再把顺序调反(先 2FA 后改密)→ 顺序用例红。
- F7 去掉 `disable` 对超管的拒绝 → 红并点名。
- F8 重置接口去掉「非超管不能动超管」/「不能重置自己」/「同组织」三闸各一份 → 各自红并点名;去掉「删除全部会话」→ 红并点名;对未开 2FA 的目标仍写审计 → 红。
- 每份核错误文案点名的正是你拆的那一项(纪律 ②ᵉ);走到那一行且初始状态能显出差异(纪律 ②⁶)。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;新增 / 改动的 E2E 在 `betting_test` 上 `EXIT=0`(自起 `PLATFORM_ADMIN_HOST= npx next dev -p <端口>`;**收尾只杀你自己起的进程**(记 PID 或按自己端口 `lsof -ti tcp:<端口>`),**禁止 `pkill -f next-server` / `pkill node`**)。共享库上别的会话可能同时跑数据脚本,某条断言偶发红先复跑并如实写进回报。
- **`npm run typecheck` 若红,先核是不是主树 Prisma 客户端过期**(台账 L-156;本次开工时客户端已含 TS1 的两个新模型)—— 用「退回基线复跑、错误清单 diff」证明既有,别据此去动无关文件。

## 5. 文件触碰面

- 写:`src/lib/auth.ts` · 新 `src/lib/operatorLoginAlert.ts` · 收件人解析(`approvals.ts` 旁或 `notifications.ts`)· `src/lib/loginAlert.ts`(仅清理任务扩表)· `src/app/api/admin/auth/login/route.ts` · `.../change-password/route.ts` · `.../2fa/disable/route.ts` · 新 `src/app/api/admin/operators/[id]/reset-2fa/route.ts` · `src/app/admin/operators/OperatorsClient.tsx`(平台侧 `src/app/platform/operators/page.tsx` 共用它)· `src/components/admin/AdminRootLayout.tsx`(强制闸)· 账号安全页的强制态文案(`src/app/admin/security/` 与 `src/app/platform/security/page.tsx`) · 相关测试与 E2E · 聚合器登记(新 E2E)· 第 3 节文档 · `docs/campaigns/2026-09-18-风控与审计整改/verify/t36/`
- **不碰**:`prisma/` · `src/lib/reporting.ts` · `src/lib/loginDeviceSpec.ts` · `.claude/rules/` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `docs/prd/` · 提现 / 风控 / 冷静期 / 黑名单相关任何文件(别的单在做)。
- **敏感目录**:`src/lib/` 有本地 `CLAUDE.md`(资金 / 认证),先读。**凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并写明。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):只 `git add` 自己动过的路径,禁 `git add -A` / `.`;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- 读 `.claude/rules/multi-tenant-isolation.md` · `change-discipline.md`(守卫恒真 / 至少一处 ≠ 每一处 / 走到那一行 / 证伪红了也要看为什么 / 「搬运 = 未审视」)· `admin-design.md`(后台页:列宽档位、`scroll.x`、弹层、置灰说明、配置页回填时机)。
- 业务拒绝抛 `DomainError` 子类,不许裸 `Error`;后台提示 / 通知文案不写 markdown 记号(`test/noMarkdownLiterals.test.ts`)。
- **共享库**:`betting_test` 共用,造的租户 / 操作员 / 会话用完删掉,清理挂在「跑完」上;不许清全局表(`test/e2eSharedDbScope.test.ts`)。
- 临时文件与证伪备份**不要放进 worktree 的扫描面**;文档里不要手写计数;判绿只认 `; echo EXIT=$?`,不加 `head`。zsh:多路径别塞进一个变量;`echo ======` 会中止整条命令;通配符没匹配会中止整行,先 `ls`。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。**worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
- 回报第 ③ 段有范围 / 口径 / 与既有冲突 / 真金类问题:选择题 + 你的推荐,不自己猜。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验;附加约束 3:指挥官在合并提交上复跑新 E2E,并逐份读 F1–F8 留档的末行与点名;C 档任务的关键守卫(接线守卫 F5、强制闸 F6)指挥官自己再复证一份。合并后 `docs:sync` + 重生成功能清单 xlsx。
