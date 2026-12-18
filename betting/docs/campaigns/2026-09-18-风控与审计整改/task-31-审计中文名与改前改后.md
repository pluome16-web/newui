# T31(含 T32′)· 审计页可读:动作中文名登记表 · 详情按动作渲染 · 展示来源 IP · 平台改租户基础配置补改前改后

> 战役「风控与审计整改」批 3 的 B 级任务(D-358 收窄;D-372 验证分档 **T2 档**:B 档、不动钱、不动认证的单层功能)。派单模式:自动(D-373)。模型 Sonnet 5。**T31 与 T32′ 合成一张单**(都碰审计写入与展示;合成能省一次派单 + 核验 + 合并的固定开销)。受战役附加约束 3 管。
> 来源:`docs/inventory/audit-2026-09-18-风控与审计.md` 的 #20(审计页动作显示英文码 · 详情多是 JSON 原文 · 来源 IP 不展示)与 #9②③(改赔率只记「改了」不记改前改后 —— 六合彩那半 T13c 已做完;**只剩「平台改租户基础配置不记内容」**)。**PRD 免**(B 档);做法沿用批 2 T24 的「登记表 + 纯层渲染」(先读 `src/lib/riskTypeLabels.ts` 与 `src/lib/riskDetailSpec.ts` 的写法与守卫)。

## 1. 背景(业务语言)

审计页是运营回答「三个月前谁把单笔调额上限改成了多少」的地方,但现在:操作列显示 `user.adjust` 这样的英文码,详情是 `{"amount":"5000"}` 这样的原文(单位是「分」,运营看成 5000 元);不显示这一步是从哪个 IP 发起的;平台改了租户的基础配置只记「改了」、不记改了什么。本单让审计页**读得懂、查得到来源、平台改配置有内容**。

## 2. 范围

### T31 · 审计页可读
1. **动作中文名登记表**(纯层,无 IO,如 `src/lib/auditActionLabels.ts`):把仓库里所有写审计的动作键(`grep -rhoE "action: '[a-zA-Z0-9_.]+'" src` 大约两百多个,以你扫出来的为准)登记中文名。**`.rejected` / `.pending_approval` 两个后缀**由表统一推导(「XXX(被拒)」「XXX(待审批)」),不逐个登记。
   - **必须有一条守卫**(纯扫描守卫,写法参照 `test/riskTypeLabels.test.ts` 与 `test/scanFiles.ts` 的扫描面;扫描面要包含未跟踪但未忽略的新文件):**每个写审计的动作键都必须在登记表里**(漏一个红并点名);**登记表里每个键都必须真有写入方**(死键红,防表烂掉)。**两个方向都要断**,并断言扫描面下限(防扫描面塌了空转)。
   - 中文名要写成运营看得懂的话(「人工调整余额」不是「user.adjust」的直译),同一类动作用词一致;不写 markdown 记号。**新近加的英文键(先用英文名等 T31 统一登记的)一并登记**:`admin.login_locked` · `operator.2fa_reset` · `withdrawal.address_block.add|remove|rejected` 等。
2. **详情按动作渲染**(纯层,如 `src/lib/auditDetailSpec.ts`):审计行 `metadata` 目前多数以 JSON 原文展示。改成:**有专用渲染器的动作**按字段给人话(金额分 → 美元用 `money.ts` 的 `formatUsdCents`/共享外壳,**不自己拼 `$`、不用 number 算金额**;时间走共享外壳);**没有专用渲染器的动作**回落成「键: 值」的紧凑列表(不再是 JSON 花括号原文;嵌套对象压成一行 `a.b: x`),原文仍可展开查看。专用渲染器**只做金额与风控最常被问的十个左右**(调整余额 · 人工入账 · 提现审核 / 打款 · 审批通过 / 拒绝 · 放松管控保存 · 冲正 · 封号 / 解封 · 操作员重置两步验证 · 收款地址黑名单增删),别贪多;其余靠回落。渲染口径只有一份(纯层),页面不另算。
3. **展示来源 IP**:`AuditLog.ip` 早已落库(`writeAudit` 自动取请求 IP,看 `src/lib/audit.ts` 的 `currentRequestIp`),读侧与页面都没展示。在审计页 **加一列「来源 IP」**(列宽取自档位常量 `src/lib/adminColumnWidths.ts`,先看有没有 IP 类档位,没有再加**一个**常量并写明量出来的理由;每列都写 `width`、`scroll.x` = 列宽之和);读侧 `src/lib/adminAuditList.ts` 把 `ip` 放进返回;**为空(系统任务 / 无请求上下文写的审计)显示占位「—」,不整格消失**(admin-design:一格的元素数量不许随数据变)。**IP 只展示给本组织**(读侧作用域 `accountScope` 不变,别改成 `tenantFilter`)。
4. 审计页两侧(`src/app/admin/audit/AuditTable.tsx` 与 `src/app/platform/audit/page.tsx`)**共用**同一个渲染(先读现状,别各写一份);「动作」下拉的选项也显示中文名(值仍是英文键);操作列显示中文名、悬停或次行显示原始英文键(运营反查代码要用)。

### T32′ · 平台改租户基础配置补改前改后
5. 找到**平台侧修改租户基础配置**的写入点(`grep -rn "writeAudit" src/app/api/admin/tenants src/app/api/admin/tenant` 等;`docs/inventory/audit-2026-09-18-风控与审计.md` #9③ 是原始发现),现状只记「改了」。改成 `metadata` 带 **`before` / `after`(只含本次真的变化的键)**,并复用仓库里已有的配置 diff 工具(先读 `src/lib/configAudit.ts`:租户侧配置保存的放松判定与 diff 已有,能复用就复用,**不另写第二份 diff**)。
   - ⚠️ **密钥类字段必须脱敏**:出款密钥 / xpub / 国库地址密文 / 任何 `secret` `key` `token` 类字段**不许原样进审计**,只记「已修改」(不记前后值);脱敏名单要有一份登记(纯层)并有守卫钉「登记的敏感键不会出现在 before/after 里」(构造一份含敏感键的配置喂进去断言被抹掉)。
6. **守卫**:「配置 / 赔率类审计必须带改前改后」—— 装一条守卫钉住:平台改租户基础配置的审计与六合彩赔率类审计(T13c 已做)的 `metadata` 都含 `before` 与 `after`(用真实形状喂纯层函数断言,不靠 grep 源码);**证伪:删掉 diff → 守卫红**。

### 明确不做
- 不做:审计导出 · 按对象筛(T33 的事)· 保存口径写明永久(T37)· 库层只追加 · 玩家 360 抽屉看审计(D-358 已砍)· License 签发入口(T35)。
- 不改 `writeAudit` 的写入语义(同事务 / 尽力而为的既有分工不动);不给全仓 198 处调用补新字段;不改 `prisma/schema.prisma`。
- 不重命名任何现有动作键(动作键是对外资产:审计页筛选、营销活动「操作日志」页签、历史数据都在用)。

## 3. 交付物与取证

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新增模块 → `docs/modules.md` | ✅ 只由 `npm run docs:sync` 重生成 AUTO 块 + 若有手写模块行则补一行 | 别手写计数 |
| 改流程 / 状态 → `docs/flows.md` · `docs/product-architecture.md` | ✅ 审计一节各补一两句(动作中文名登记表 + 纯层详情渲染 + 来源 IP + 平台改租户配置带改前改后);`flows.md` 现在 280 KiB,**别写长**(超 300 KiB 守卫红) | |
| 已实现功能 → `docs/features.gen.py` 的 `ROWS` | ✅ **只改 `features.gen.py`,不要跑 `npm run features`、不要提交 `features.xlsx`**(指挥官合并后统一重生成) | |
| 新增 / 改后台页面 → 后台实机验收 | ✅ 见第 4 节 | |
| schema / 玩家侧口径 / 部署 | ❌ | 无 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(以你开工时的 master 为准)

```
$ grep -rhoE "action: '[a-zA-Z0-9_.]+'" src --include='*.ts' --include='*.tsx' | sort -u | wc -l     ← 动作键个数(登记表覆盖它)
$ grep -rn "writeAudit\|writeRejectionAudit\|writePendingApprovalAudit" src --include='*.ts' -l | wc -l
$ sed -n 1,80p src/lib/riskTypeLabels.ts ; sed -n 1,60p test/riskTypeLabels.test.ts               ← 先例
$ sed -n 100,220p src/app/admin/audit/AuditTable.tsx                                              ← 现有列与详情渲染
```

## 4. 完成判据(T2 档)

### 先证明测量工具是对的
- 开工先跑基线 `npm test`,记 `# tests` / `# fail`(应 0 红);回报给新旧总数并解释差值(新增测试条数逐个列出)。
- 「动作键都已登记」守卫的扫描面**先断言下限**(扫到的动作键个数与你自己 `grep` 数出来的一致或差值有解释),防扫描面塌了空转;**两个方向都要断**:拿掉一个登记必红 · 正常样例必绿。

### 行为
1. 登记表覆盖全部动作键;`.rejected` / `.pending_approval` 后缀推导正确;动作键守卫(漏登记红 / 死键红)成立。
2. 详情渲染:专用渲染器 ≥ 8 个动作各有一条**喂真实数据形状**的单测(金额分 → 美元、缺字段不崩、未知字段忽略);未登记动作回落紧凑列表(不是 JSON 花括号原文)。
3. 来源 IP 出现在审计页两侧,空值显示「—」;读侧作用域未改。
4. 平台改租户基础配置的审计带 `before` / `after`(只含变化键),敏感键被抹掉;「配置类审计必须带改前改后」守卫成立。
5. **后台页实机(本档唯一要看浏览器的一处)**:审计页在 1350 与 1920 各量一份 —— 各列实测宽度 · `scroll.x` · 逐行行高(同页行高不许因数据不同而参差:详情格要有稳定的行数上限,长的截断 + 悬停看全)· 控制台报错(`next dev` 上看,端口 **3140–3149**);抽查三类行:有专用渲染器的金额动作、回落的普通动作、无 IP 的系统行。
6. 既有守卫全绿(尤其营销活动「操作日志」页签、审计读侧作用域、`test/adminDesign.test.ts` 列宽守卫),改锚只随形状改、意图不变。

### 证伪(2 份,各留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`;顺序跑,证伪期间不起构建)
- **F1** 删掉登记表里某个真实在用的动作键 → 「漏登记」守卫红并点名该键。
- **F2** 平台改租户基础配置时把 `before` / `after` 删掉(或让脱敏失效、敏感键原样进审计)→ 对应守卫红并点名。
- 每份核错误文案点名的正是你拆的那一项(纪律 ②ᵉ)。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(各占一次命令调用,不直接调 tsc / tsx)。本单没有新增 E2E,不需要起 HTTP 实例做端到端;实机那一步自起 `PLATFORM_ADMIN_HOST= npx next dev -p <端口>`,**收尾只杀你自己起的进程**(记 PID 或按自己端口 `lsof -ti tcp:<端口>`),**禁止 `pkill -f next-server` / `pkill node`**。
- `npm run typecheck` 若红,先核是不是主树 Prisma 客户端过期(台账 L-156)—— 用「退回基线复跑、错误清单 diff」证明既有。

## 5. 文件触碰面

- 写:`src/lib/auditActionLabels.ts`(新)· `src/lib/auditDetailSpec.ts`(新)· 敏感键登记 / 平台配置改前改后的纯层(新,可并入 `configAudit.ts` 旁)· `src/lib/adminAuditList.ts`(仅返回 `ip`)· `src/app/admin/audit/AuditTable.tsx` · `src/app/platform/audit/page.tsx`(仅在需要时)· 平台改租户基础配置的写入点(仅审计 `metadata`)· `src/lib/adminColumnWidths.ts`(至多新增一个常量)· 相关测试 · 第 3 节文档 · `docs/campaigns/2026-09-18-风控与审计整改/verify/t31/`
- **不碰**:`prisma/` · `src/lib/audit.ts` 的写入语义 · `.claude/rules/` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `docs/prd/` · 审批 / 提现 / 风控 / 操作员安全相关业务文件(只读引用它们的动作键)。
- **敏感目录**:`src/lib/` 有本地 `CLAUDE.md`,先读。**凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并写明。

## 6. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `.`;不认识的路径不碰;别人在途的文件一个都不许动(含 `git stash`)。
- 读 `.claude/rules/change-discipline.md`(守卫恒真 / 至少一处 ≠ 每一处 / 走到那一行 / 证伪红了也要看为什么)· `multi-tenant-isolation.md`(审计读侧作用域是隔离面)· `admin-design.md`(后台页:列宽档位、`scroll.x`、同格元素数量恒定、空态)。
- 金额只走 `money.ts` 的换算(BigInt / `formatUsdCents`),不引入浮点;后台文案不写 markdown 记号;业务拒绝抛 `DomainError` 子类。
- 临时文件与证伪备份**不要放进 worktree 的扫描面**;文档里不要手写计数(`docFacts` 会红);判绿只认 `; echo EXIT=$?`,不加 `head`。zsh:多路径别塞进一个变量;`echo ======` 会中止整条命令;通配符没匹配会中止整行,先 `ls`。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。**worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
- 回报第 ③ 段有范围 / 口径 / 与既有冲突 / 真金类问题(例如哪些动作值得写专用渲染器、敏感键名单是否漏):选择题 + 你的推荐,不自己猜。这是 B 档小任务,按上面要求做完即可,不要扩大范围。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T2 档):合并验证目录三件套 + 抽查一份证伪(F1)自己重做 + 打开审计页看一眼。合并后 `docs:sync` + 重生成功能清单 xlsx。
