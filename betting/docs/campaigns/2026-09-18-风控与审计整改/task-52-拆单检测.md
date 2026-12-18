# T52 · 拆单检测:第四条提现风控规则(转人工,不是硬挡)

> 战役「风控与审计整改」批 5 第三张(PO 2026-09-20 批 PRD,台账 D-364;执行模型 Sonnet 5,D-366)。派单模式:自动。档位 **C**(风控判定 + 配置 + 后台页,含类型登记表五处联动)。受战役附加约束 3 管。
> 规格(**定稿冻结,只读**):`docs/prd/2026-09-20-withdrawal-address-controls.md` —— **本单只做 §3.3「拆单检测(T52)」及其对应的 §4 / §5 / §8 条目**;冷静期(§3.1,T53)与黑名单(§3.2,T51)**不做**,别的单在做。
> **本单不含新表**,但要改 `prisma/schema.prisma` 里 `model RiskFlag` 的 **`type` 行内注释**(T21 装的守卫要求注释里出现 `RISK_TYPE_LABELS` 的每一个键,新类型 `split_withdrawal` 不写进去守卫会红)—— **只改这一行注释,不改任何字段**;改完在回报第 ① 段写「schema 文件有注释改动,无 DDL」,不跑 `generate` / `db push`。

## 1. 背景(业务语言)

租户已经有「大额提现」「频繁提现」「过账套现」三条提现风控规则(命中转人工)。缺一条:**把一大笔拆成很多小额分批提,专门绕过单笔 / 每日额度**。本单加第四条:同一玩家在窗口内(默认 24 小时)**未失败 / 未取消 / 未驳回**的提现笔数(含本笔)达到阈值(默认 5 笔)→ **转人工**(提现进「审核中」,不拒绝玩家),落一个行为型风控案件 `split_withdrawal`(批 2 的案件累加,重复命中不刷屏),通知运营。阈值放在现有「风控规则」页,默认开。

## 2. 范围(以 PRD §3.3 为准)

1. **规则组** `splitWithdrawal { enabled: true, minCount: 5, windowHours: 24 }`,放进 `RiskRules`(`src/lib/riskRulesSpec.ts`):`resolveRiskRules` 夹值(笔数下限 2、窗口 1–168 小时;**具体上下限对着 `passThrough` 的夹值写法定**)。
2. **判定**:`src/lib/risk.ts` 的 `evaluateWithdrawalRisk` 里加第四条规则,与 `rapid_withdrawal` / `pass_through` **同形「先判后写」**:玩家在 `[now − windowHours, now)` 内、状态未失败 / 未取消 / 未驳回(集合以代码为准:`TransactionStatus` 里的 PENDING / PROCESSING / COMPLETED,只读 `Transaction`,**带 `tenantId` + `userId`**)的提现笔数(**含本笔**:`evaluateWithdrawalRisk` 在订单创建之后跑,本笔已建单)`≥ minCount` → 命中:**转人工**(进「本笔判定结果」,**不硬挡**),严重度 **MEDIUM**,落 `split_withdrawal` 案件(行为型 → 走批 2 的 `raiseBehaviorCase`,先读 `docs/prd/2026-09-18-risk-case-model.md` 与 `src/lib/risk.ts` 里现有三条规则的写法),通知运营,`detail`:`count` · `minCount` · `windowHours`。
   - **判定口径抽进无 IO 的纯模块并写单测**(喂真实数据形状):窗口边界(第 4 笔不命中 · 第 5 笔命中 · 窗口外不计 · 失败 / 取消 / 驳回不计 · `enabled` 关 → 不判)。
   - **转人工的判定只在提现接口那一段收集**(`.claude/rules/money-and-ledger.md` 末段):新增一道转人工判定,要**同时**核 `withdrawalRiskVerdict.ts` 的合成清单 —— 本单是 `withdrawal_rules` 检查的又一条命中项(**不新增必须到场项**,`test/withdrawalRiskVerdict.test.ts` 的接线表不改);**规则被租户关掉时照样「报到、报通过」**。`withdrawalRiskVerdict.ts` 里 `withdrawal_rules` 的中文标签(现写「提现风控(大额 / 无充值即提现 / 过账套现)」,运营在提现审核页看到的转人工原因)**加上「拆单」**。
3. **类型登记(五处联动,漏一处红,PRD §4 逐处有守卫)**:`RISK_TYPE_LABELS` · `RISK_CASE_KIND`(行为型)· `riskDetailSpec`(`split_withdrawal` 的详情展示 —— 照批 2 其它行为型的写法,详情列要读得懂:「N 笔 / M 小时」)· `RiskRules` 类型 · `RISK_LEAVES`(`configAudit.ts`,**放松方向登记**:`enabled` 关 = 放松;`minCount` 调大 = 放松;`windowHours` 调小 = 放松;**漏登记编译不过**)· 服务端 zod(`api/admin/tenant/route.ts` 里 `risk.splitWithdrawal` **整组**声明,不声明会被静默剥掉 —— 现有守卫「Config 类型里每个键都必须在 PUT 的 zod 里出现」)· `RiskRulesForm.tsx` 的**本地 `interface Rules` 手抄件**同步(不同步不报错、只是不显示)。
4. **后台「风控规则」页**(`RiskRulesForm.tsx`)新增一组表单「拆单」(与「过账套现」同形;开关 + 笔数 + 窗口小时;说明文字写人话:「同一玩家在窗口内提现笔数达到阈值时转人工审核」);**保存 / 刷新回读一致**(zod 不吞字段)。
5. **`prisma/schema.prisma`**:`model RiskFlag` 的 `type` 行内注释加上 `split_withdrawal`(只改注释;`test/riskFlagSchemaComment.test.ts` 要绿)。
6. **拒绝话术不涉及**(转人工不拒绝玩家)。冷静期 / 黑名单拒绝的尝试**不留提现单**,所以**不计入**拆单笔数(既有形态,不改;用例里要有一条断言这点,构造:先被拒的尝试不产生提现单 → 计数不变)。
7. **数同类**:凡是枚举了风控类型 / 规则叶子的地方,逐处核新类型 / 新叶子是否要同处出现:`grep -rn "rapid_withdrawal" src scripts test docs --include='*'` 取清单逐处判(取数命令 + 结论写回报 ②);`docs/data-model.md` 里 `RiskFlag.type` 的说明是否要同步;告警页筛选 / 风险类型中文名 / 详情展开的登记表;知识库 / 后台文案里列风控规则的地方。

### 明确不做
- 不做冷静期、黑名单;不加新表 / 新权限 / 新定时任务;不改 `assertWithdrawalLimits`;不动 `.claude/rules/`、PRD、CHANGELOG(指挥官写)。
- 不改 `prisma/schema.prisma` 除 `RiskFlag.type` 那一行注释外的任何东西。

## 3. 交付物与取证

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 充值 / 提现 / 账本 / 风控逻辑 → `docs/flows.md`(提现风控那段加第四条规则) | ✅ | |
| 新增 / 改流程 · 状态 → `docs/product-architecture.md` · `docs/change-map.md`(风控相关几处,如涉及) | ✅ | |
| 已实现功能 → `docs/features.gen.py` 的 `ROWS` | ✅ **只改 `features.gen.py`,不要跑 `npm run features`、不要提交 `features.xlsx`**(同批别的单也改它,xlsx 是二进制会冲突;指挥官合并后统一重生成) | |
| schema 注释 → `docs/data-model.md`(`RiskFlag.type` 那一行) | ✅ | |
| 新增 / 改后台页面 → 后台实机验收 | ✅ 见第 4 节 | |
| 玩家侧规则口径 → `docs/knowledge-base-player.md` | ❌ | 玩家看不到拆单规则(话术不涉及);若知识库里列了提现转人工的原因,核一下是否需要,写明结论 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(以你开工时的 master 为准)

```
$ grep -n "rapid_withdrawal\|pass_through" -r src --include='*.ts' --include='*.tsx' | head -30
$ sed -n 1,60p src/lib/riskRulesSpec.ts
$ grep -n "evaluateWithdrawalRisk" -r src test --include='*.ts' | head
$ grep -n "RISK_LEAVES" -r src test --include='*.ts' | head
$ grep -n "model RiskFlag" -A30 prisma/schema.prisma            ← type 行内注释
```

## 4. 完成判据

### 先证明测量工具是对的
- 开工先跑基线 `npm test`,记 `# tests` / `# fail`;回报给新旧总数并解释差值(新增测试条数逐个列出)。
- 拆单用例**必须能显出差异**(纪律 ②⁶):第 4 笔不命中、第 5 笔命中;窗口内 vs 窗口外各一组。

### 行为(对应 PRD §4 拆单 / 类型 / 判定位置 / 后台页)
1. 24 小时内第 5 笔(含本笔)起转人工,前 4 笔不受影响;失败 / 取消 / 驳回的提现不计;`enabled` 关 → 不判(但规则被关时照样「报到、报通过」);阈值 / 窗口可调且生效;命中落 `split_withdrawal` 案件,**重复命中案件累加不刷屏**(只有一个未结案件);冷静期 / 黑名单拒绝的尝试不计入。
2. 判定位置:拆单只出现在 `evaluateWithdrawalRisk`(守卫钉;**不进 `assertWithdrawalLimits`**,提现不被拒绝)。
3. 类型 / 配置连带:五处登记 + zod + `RiskRulesForm` 本地接口 —— **逐处各一条守卫**(漏一处红;不要合并成「至少一处」);放松方向表单元测覆盖新三个叶子(两个方向:放松判 weakened、收紧不判)。
4. 隔离:新查询带租户条件(`tenantScopeGuard` 绿)。
5. 后台页实机(`next dev` 上看,端口 **3160–3169**):「风控规则」页新增「拆单」一组;告警页里 `split_withdrawal` 案件的类型中文名与详情展开可读;1350 / 1920 各量一份(列宽、`scroll.x`、行高、**控制台零报错**);保存 / 刷新回读一致。
6. E2E(`betting_test`,**走真实路由**,自建租户、跑完删净;新 HTTP E2E 要登记进聚合器 `scripts/test-rewards.mjs`):连续提现到第 5 笔转人工 · 案件只有一个 · 提现审核页的转人工原因含「拆单」。⚠️ 自建租户绑域名后服务端租户缓存最多 2 秒才看见(台账 L-155):用该租户**独有的 `*.localhost` 域名**并从 `http://<该域名>:<端口>` 直连,或改绑后等 ≥ 2.5 秒;**不要复用 `localhost` 去改绑**。
7. 既有守卫与 E2E 全绿,改锚只随形状改、意图不变。

### 证伪(≥ 7 份,各一份留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`;**顺序跑,证伪期间不起构建**;日志文件名带轮次)
- F1 把阈值判定 `>=` 改成 `>` → 「第 5 笔命中」红并点名。
- F2 把「含本笔」改成「不含本笔」→ 边界用例红并点名。
- F3 失败 / 取消 / 驳回也计入 → 「不计」用例红并点名。
- F4 把 `split_withdrawal` 从 `RISK_CASE_KIND` 拿掉(变事件型)→ 「案件累加不刷屏」红并点名。
- F5 去掉 `RISK_LEAVES` 里 `windowHours` 一条 → 编译 / 守卫红并点名;把 `minCount` 的放松方向写反 → 放松方向单测红并点名。
- F6 去掉 zod 里 `risk.splitWithdrawal` 整组 → 「Config 键都在 zod 里」守卫红并点名。
- F7 把拆单挪进 `assertWithdrawalLimits`(硬挡)→ 「判定位置」守卫红并点名。
- F8(建议)`RiskRulesForm` 本地 `interface Rules` 不同步 → 对应守卫红。
- 每份核错误文案点名的正是你拆的那一项(纪律 ②ᵉ);走到那一行且初始状态能显出差异(纪律 ②⁶)。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;新增 / 改动的 E2E 在 `betting_test` 上 `EXIT=0`(自起 `PLATFORM_ADMIN_HOST= npx next dev -p <端口>`;收尾只杀自己起的进程,禁 `pkill -f next-server` / `pkill node`)。共享库偶发红先复跑并如实写进回报。
- `npm run typecheck` 若红,先核是不是主树 Prisma 客户端过期(台账 L-156;开工时客户端应已含 TS1 的两个新模型)—— 用「退回基线复跑、错误清单 diff」证明既有,别据此去动无关文件。

## 5. 文件触碰面

- 写:`src/lib/risk.ts` · 拆单纯判定新模块 · `src/lib/riskRulesSpec.ts` · `src/lib/riskTypeLabels.ts`(两张表)· `src/lib/riskDetailSpec.ts` · `src/lib/configAudit.ts`(`RISK_LEAVES`)· `src/lib/withdrawalRiskVerdict.ts`(仅标签)· `src/app/api/admin/tenant/route.ts`(zod)· `src/app/admin/risk/RiskRulesForm.tsx` · `prisma/schema.prisma`(**仅 `RiskFlag.type` 那一行注释**)· 相关测试与 E2E · 聚合器登记 · 第 3 节文档 · `docs/campaigns/2026-09-18-风控与审计整改/verify/t52/`
- **不碰**:`src/lib/withdrawals.ts` · `src/lib/withdrawalAddresses.ts` · 提现路由 / 地址簿相关 · `src/lib/auth.ts` · `.claude/rules/` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `docs/prd/`(别的单在做)。
- **敏感目录**:`src/lib/` 有本地 `CLAUDE.md`,`prisma/` 有本地 `CLAUDE.md`,先读。**凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并写明。

## 6. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `.`;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- 读 `.claude/rules/change-discipline.md`(守卫恒真 / 至少一处 ≠ 每一处 / 走到那一行 / 证伪红了也要看为什么)· `multi-tenant-isolation.md` · `admin-design.md`(后台页规范)· `money-and-ledger.md` 末段(转人工判定的收集口径)。
- 业务拒绝抛 `DomainError` 子类;后台文案不写 markdown 记号;金额一律 BigInt。
- **共享库**:`betting_test` 共用,造的租户 / 玩家 / 提现单用完删掉,清理挂在「跑完」上;不许清全局表(`test/e2eSharedDbScope.test.ts`)。
- 临时文件与证伪备份**不要放进 worktree 的扫描面**;文档里不要手写计数;判绿只认 `; echo EXIT=$?`,不加 `head`。zsh:多路径别塞进一个变量;`echo ======` 会中止整条命令;通配符没匹配会中止整行,先 `ls`。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。**worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
- 回报第 ③ 段有范围 / 口径 / 与既有冲突 / 真金类问题:选择题 + 你的推荐,不自己猜。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验;附加约束 3:指挥官在合并提交上复跑新 E2E,并逐份读 F1–F8 留档的末行与点名;C 档关键守卫(F4 案件累加、F7 判定位置)指挥官自己再复证一份。合并后 `docs:sync` + 重生成功能清单 xlsx。
