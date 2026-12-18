# T41 · 「风控策略」只读总览页:按流程列出每道关卡、开 / 关状态(关着的标红)、跳到现有配置页

> 战役「风控与审计整改」批 4 的 B 级任务(D-358 收窄;D-372 验证分档 **T2 档**:B 档、不动钱、不动认证的单层功能——本页**只读**)。派单模式:自动(D-373)。模型 Sonnet 5。受战役附加约束 3 管。
> 来源:计划表 T41。**PRD 免**(B 档)。依赖:T13a(放松判定与方向登记表)已合。
> **边界(D-358 原文,别越)**:**只读总览**;**不搬编辑入口、不留旧页跳转、不挪配置**;菜单图标与菜单守卫同批。

## 1. 背景(业务语言)

风控、限额、审批这些「关卡」散在后台十几个页面里:运营想回答「我们现在到底设了哪些闸、哪些是关着的」,得一页一页翻。本单加一个**只读总览页**「风控策略」:按业务流程(充值 / 提现 / 调额与人工入账 / 风控规则 / 审批 / 营销与返佣……以登记表的分组为准)列出每道关卡的**当前状态**(开着 / 关着 / 数值),**关着的标红**,每行一个「去配置」链接跳到现有配置页。它**不能改任何东西**——改仍在原来的页面。

## 2. 范围

1. **数据来源只有一份:T13a 的登记表**(先读 `src/lib/configAudit.ts` 的 `GATES` / `GateSpec`、风控规则叶子 `RISK_LEAVES`、三方资金闸 `TENANT_OVERRIDE_KEYS`,以及 `src/lib/controlWeakening.ts` 与 `src/lib/approvalSpec.ts` 的审批配置口径;PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.3 是它们的来龙去脉)。总览的**条目清单由登记表推出来**,不手抄一份名单——手抄的名单必然漂(新增一道闸忘了加进总览,运营就看不到)。
2. **纯层**(无 IO、有单测,如 `src/lib/riskPolicySpec.ts`):输入当前租户 `config`(经各自已有的取值层拿**有效值**:`fundsGateValues` / `withdrawalConfigSpec` / `riskRulesSpec` / `referralConfig` / `checkinConfig` / `providerLimitsSpec` / 审批配置 —— **不另抄默认值**),输出**分组后的条目列表**:`{ 流程分组, 关卡名(登记表里的中文 label), 当前值展示(与审计 / 放松判定里同一个 `fmtValue` 格式), 状态, 配置页路径 }`。
   - **状态判据由方向登记表推导,不另立标准**:「关着」= 有效值已经处在**放松方向的极端**(方向 `off` → 开关为假;`on` → 为真;`up` → 不限(`Infinity`,即配置里的 0);`down` → 0 / 关闭);其余为「开着」。**不确定归类的项(方向 `any` 等)只显示当前值、状态记「参考」,不判红**(宁可少标红,也不能把没关的标成关着——一页里凡是红的都必须是真关着,红多了运营就不看了)。
   - 每一项要说得清「为什么这样判」(一个 `why` 字段,给单测与悬停用)。
3. **页面**(租户后台,**只读**):`src/app/admin/risk-policy/page.tsx`(服务端直出,进页即有数据)+ 展示组件。路径 / 菜单:菜单树在 `src/lib/permissions.ts`(`group: 'risk'` 那一组,`风控告警` `风控规则` `资金限额` 都在那里,先读,**顺序是「看 → 报警 → 拒绝」,新页放在合理位置并写理由**),权限沿用 `settings.manage`(与「风控规则」页同一把:能看配置的人才看得到配置总览;**不新增权限**);**仅租户侧**(平台侧没有这个页,`adminSides` 的两侧地址前缀规则先读,别写出平台也进得去的路径)。
   - 表格照后台规范(`admin-design.md`):每列 `width` 取档位常量、`scroll.x` = 列宽之和、行高一致(一格一个元素,没有值时占位「—」)、分组用分组标题行或 `Card` 分块而不是一格塞多样;状态用共享 `StatusTag`(注册表 `STATUS_TAGS`,先看有没有现成的「开 / 关」状态;没有再补一个**通用**状态项并写明,**不在页面里自配色**);**关着的标红**用 `StatusTag` 的危险色语义。每行末尾一个「去配置」链接(`Link` 到现有配置页,路径取自登记表 / 已有页面常量;**目标页当前操作员没有权限进入时,链接置灰并说明原因**,不隐藏,先例 `DisabledWithReason`,见 `admin-design.md`)。
   - 页头一句人话说明(`AdminPageHeader`):「这里只看各道风控关卡现在开没开;要改,点右侧『去配置』到对应页面。」;页面顶部一行汇总(「共 N 道关卡,M 道关着」),M > 0 时用警示色。
   - 空态 / 全开的态要有一句人话,不写裸「暂无数据」。
4. **菜单与守卫同批**(admin-design「新增后台页面:图标与菜单同批交付」):`src/app/admin/AdminShell.tsx` 的 `ICONS` 里为新页登记图标(键是**去掉侧前缀的页名**,如 `/risk-policy`;**注意 `/risk` 是 `/risk-policy` 与 `/risk-rules` 的前缀,菜单高亮用精确匹配 / 最长前缀的既有写法,别让「风控告警」被连带点亮**,先读 `AdminShell.tsx` 384 行附近的注释),`test/adminMenu.test.ts`(每个菜单项都有图标 · 图标表里不许留死键)必须绿;若有菜单落点守卫(拆页纪律第 5 条「守卫钉组件被渲染」),新页也要有。
5. **覆盖守卫**(纯层 + 登记表):「总览覆盖登记表里的**每一项**」——用真实登记表喂纯层,断言输出条目集合 ⊇ 登记表全部路径(漏一个红并点名);并断言登记表条目数下限(防扫描面塌了空转)。**两个方向都要断**:拿掉总览里一项必红 · 正常必绿。
6. **不做**:编辑 / 开关 / 保存(只读);搬配置到本页;旧页加跳转;新增权限 / 配置项 / schema;统计图表;平台侧总览;把「关着」变成告警 / 通知 / 降级判据(只标红显示)。

## 3. 交付物与取证

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新增 / 改后台页面 → 后台实机验收 | ✅ 见第 4 节 | |
| 新增模块 → `docs/modules.md` | ✅ 由 `npm run docs:sync` 重生成 AUTO 块 + 若有手写模块行则补 | 别手写计数 |
| 改流程 / 状态 → `docs/product-architecture.md`(状态唯一来源)· `docs/flows.md`(风控一节,**只加一两句**;现在 284 KiB,别写长,超 300 KiB 守卫红) | ✅ | |
| 已实现功能 → `docs/features.gen.py` 的 `ROWS` | ✅ **只改 `features.gen.py`,不要跑 `npm run features`、不要提交 `features.xlsx`**(指挥官合并后统一重生成) | |
| 菜单 / 路由变化 → `docs/change-map.md`(如涉及) | ✅ 「新增一道闸要同步总览」的连带写一句 | |
| schema / 玩家侧口径 / 部署 | ❌ | 无 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(以你开工时的 master 为准)

```
$ sed -n 60,140p src/lib/configAudit.ts                                  ← GateSpec 与 GATES
$ grep -n "RISK_LEAVES\|TENANT_OVERRIDE_KEYS\|MONEY_GATE_PATHS" src/lib/configAudit.ts | head
$ sed -n 295,325p src/lib/permissions.ts                                 ← 风控组菜单
$ sed -n 375,400p src/app/admin/AdminShell.tsx                           ← 菜单高亮前缀规则
$ grep -rn "去配置\|risk-rules\|/admin/limits" src/app/admin --include='*.tsx' -l | head
```

## 4. 完成判据(T2 档)

### 先证明测量工具是对的
- 开工先跑基线 `npm test`,记 `# tests` / `# fail`(应 0 红);回报给新旧总数并解释差值(新增测试条数逐个列出)。
- 状态判据用例**必须能显出差异**(纪律 ②⁶):每个方向(`off` / `on` / `up` / `down`)各一组「极端放松态 → 关着」与「非极端 → 开着」;「未设 → 平台默认同值」(有效值没变)不能被判成关着;`any` 方向不判红。

### 行为
1. 总览页的条目集合 = 登记表全部条目(覆盖守卫成立,登记表条目数下限有断言)。
2. 状态口径:红的都是真关着(用真实配置形状喂纯层的单测);数值项显示与审计 / 放松判定里同一个 `fmtValue` 格式。
3. 页面只读:页面与其接口里**没有任何写操作**(不新增 POST / PUT / PATCH;守卫钉:新页目录下不出现 `fetch(... method: 'POST'|'PUT'|'PATCH'|'DELETE')`,判据用真实文本形状 + 扫描面下限)。
4. 权限 / 隔离:无 `settings.manage` 的租户操作员进不去(重定向 / 无权限提示同既有页);平台侧访问该路径被拒(不渲染);别的租户的配置读不到(页面只读会话所属租户的 config)。
5. 菜单:新页出现在「风控」组,图标已登记,`test/adminMenu.test.ts` 绿,「风控告警」不被连带点亮。
6. **后台页实机(本档唯一要看浏览器的一处)**:`betting_test` 自建租户,**造出「有关着的」和「全开」两种配置**各看一次;1350 与 1920 各量一份 —— 各列实测宽度 · `scroll.x` · 逐行行高 · 关着的红色标签 · 控制台零报错(`next dev` 上看,端口 **3100–3109**);无权限操作员看一次「去配置」置灰说明;夹具用完清掉并回查残留(造后台操作员夹具时**记得设 `twoFactorEnabled`**,否则被 T36 的超管强制两步验证拦成红屏)。
7. 既有守卫全绿(尤其 `test/adminMenu.test.ts`、`test/adminDesign.test.ts`、放松管控相关守卫、`test/adminSides.test.ts`),改锚只随形状改、意图不变。

### 证伪(2 份,各留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`;顺序跑,证伪期间不起构建)
- **F1** 从总览里去掉登记表中真实存在的一项(或让条目清单不再由登记表推出、改成手抄名单漏一项)→ 覆盖守卫红并点名该项。
- **F2** 把状态判据方向翻反(如 `up` 类把 0 判成开着 / 把非极端判成关着)→ 状态单测红并点名。
- 每份核错误文案点名的正是你拆的那一项(纪律 ②ᵉ)。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(各占一次命令调用,不直接调 tsc / tsx;**提交前**先跑一次全量,并自查 `adminMenu` / `adminSides` / `clientBundleSafety` / `docFacts` / `scaleGuard` 会不会被你的改动碰到——**新增页面会让路由总数 +1,`docFacts` 会要求你把手写的路由总数分母改对**,先例见 T33)。本单没有新增 E2E;实机自起 `PLATFORM_ADMIN_HOST= npx next dev -p <端口>`,**收尾只杀你自己起的进程**(记 PID 或按自己端口 `lsof -ti tcp:<端口>`),**禁止 `pkill -f next-server` / `pkill node`**。
- `npm run typecheck` 若红,先核是不是主树 Prisma 客户端过期(台账 L-156)—— 用「退回基线复跑、错误清单 diff」证明既有。

## 5. 文件触碰面

- 写:`src/lib/riskPolicySpec.ts`(新,纯层)· `src/app/admin/risk-policy/page.tsx` 与展示组件(新)· `src/lib/permissions.ts`(仅菜单树加一项)· `src/app/admin/AdminShell.tsx`(仅 `ICONS` 与高亮匹配,如需要)· `src/lib/adminColumnWidths.ts`(至多新增一个常量)· `STATUS_TAGS` 注册表(至多补一个通用状态项)· 相关测试 · 第 3 节文档(含 `docs/inventory/overview-2026-09-10.html` 与 `docs/product-architecture.md` 里 `docFacts` 强制的路由总数分母)· `docs/campaigns/2026-09-18-风控与审计整改/verify/t41/`
- **不碰**:`prisma/` · 各配置页本身(不搬编辑入口、不加旧页跳转)· `src/lib/configAudit.ts` 等登记表(只读;若发现登记表缺项,在回报第 ③ 段报,不自己补)· `.claude/rules/` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `docs/prd/` · 审批 / 提现 / 风控业务逻辑。
- **敏感目录**:`src/lib/` 有本地 `CLAUDE.md`,先读。**凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并写明。

## 6. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `.`;不认识的路径不碰;别人在途的文件一个都不许动(含 `git stash`)。
- 读 `.claude/rules/change-discipline.md`(守卫恒真 / 至少一处 ≠ 每一处 / 走到那一行 / 证伪红了也要看为什么)· `admin-design.md`(后台页:列宽档位、`scroll.x`、`StatusTag`、点不动的按钮说得出原因、新增页面图标与菜单同批)· `multi-tenant-isolation.md`。
- 后台文案不写 markdown 记号、不指方位词(空态不写「左上角」这类);业务拒绝抛 `DomainError` 子类;不引入浮点。
- 临时文件与证伪备份**不要放进 worktree 的扫描面**;文档里不要手写计数(`docFacts` 会红);判绿只认 `; echo EXIT=$?`,不加 `head`。zsh:多路径别塞进一个变量;`echo ======` 会中止整条命令;通配符没匹配会中止整行,先 `ls`。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。**worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
- 回报第 ③ 段有范围 / 口径 / 与既有冲突类问题(尤其「关着」的判据、分组名、菜单位置、登记表缺项):选择题 + 你的推荐,不自己猜。这是 B 档小任务,按上面要求做完即可,不要扩大范围;**你的回合结束前不要留下后台监视器 / 等待进程**。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T2 档):合并验证目录三件套 + 复证 1 份证伪(F1)+ 自己确认无写操作 / 无权限进不去。合并后 `docs:sync` + 重生成功能清单 xlsx(**快进到最终提交**)。
