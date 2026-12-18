# TW7+8 · 后台五页读法(合并卡):风控告警 / 提现审核 / 风控策略 / 审计 / 操作员管理(T2 档 · 走查清单 #33 #34 #35 #38 #1 #15)

> 战役「风控与审计整改」G3 走查清单(D-387)分诊后的修补单。**本卡是 D-397 试行的「合并卡」(TW7 + TW8 两张 T2 合成一张)**,同时是 D-395 / D-397「验证深度分档」试行样本第 1 张;派单模式:自动(D-373);**与 TW9(玩家页)同批并行(D-397 的并行试验)**,两张用不同端口段与不同夹具前缀;模型 Sonnet 5。**PRD 免**(展示层,不新增机制)。

## 0. 合并依据(指挥官在合并前做的三件事,拟稿 §7.2 逐条核)

**① 两半触碰面路径求交**:TW7 半 = `src/app/admin/risk/RiskClient.tsx` · `src/app/admin/withdrawals/WithdrawalsManager.tsx` · `src/app/admin/risk-policy/RiskPolicyView.tsx` · `src/lib/riskPolicySpec.ts` · `src/lib/riskTypeLabels.ts` · `src/lib/riskDetailSpec.ts`;TW8 半 = `src/app/admin/audit/AuditTable.tsx` · `src/lib/adminAuditList.ts` · `src/lib/adminAuditExport.ts` · `src/lib/auditActionLabels.ts` · `src/app/api/admin/operators/route.ts` · `src/app/admin/operators/OperatorsClient.tsx`。**共用路径**(两半都可能动,同卡内自行协调):`src/lib/adminColumnWidths.ts`(各页列宽档位常量)。其余无重叠。
**② §7.2 五条**:(1) **同档**:两半都是 T2(改运行时展示逻辑与表格列布局,不碰准入 / 发钱 / 阈值 / 判定)✔;(2) **同一个面**:都是租户后台「列表 / 表格页」类,共用同一套实机夹具(租户 + 操作员 + 程序化会话)与同一套列宽档位 `adminColumnWidths.ts` ✔;(3) **触碰路径重叠必须同卡**:唯一重叠 `adminColumnWidths.ts` 已同卡 ✔;(4) **没有未裁项与先行依赖**:本卡不含任何 PO 待裁项(风控策略页「默认租户一打开 9 行红」的取舍 P4、锁定账号解锁按钮、拆单案件详情不更新 #36 都**不在本卡**)✔;(5) **最多一个新增面,改动文件预计 ≤ 约 20 个**:新增面 = 0(不新增页面 / 判定 / 表;新增一份「审计对象类型中文名」登记放进已有的 `auditActionLabels.ts`,不新增 `src/lib/` 文件),**预估改动文件约 18 个**(源 12 + 测试约 6,不含 `verify/`)✔ —— **超过约 20 个就停下按 TW7 / TW8 拆回两张并报指挥官**。
**③ 升档即拆**:做着做着任一半发现要改风控判定 / 状态口径 / 租户作用域(`accountScope`)/ 权限,**当场停下**,把那一半拆出去报指挥官,不继续。

## 1. 背景(业务语言)

| 走查条 | 页面 | 现状 | 应该 |
|---|---|---|---|
| **#34** | 风控告警页 | 「持续」列在 1440 / 1350 宽被固定在右侧的「操作」列压在下面,表头与内容都看不到,1920 才可见;操作列链接右对齐,「冻结 发提醒 处理」与「冻结 发提醒 去处理提现 处理」起点不同、不成列 | 1440 / 1350 下**不横向滚动就能看到「持续」**;操作列各行链接**起点对齐** |
| **#35** | 风控告警页 | 「持续」写「2 分钟前 → 2 分钟前」,首末相同没有信息量,表头也没有图例 | 首末相同只写一个时间;不同才写「首次 → 最近」;表头加图例(「首次出现 → 最近一次命中」) |
| **#33** | 提现审核 | 同一玩家连续 6 笔 $10 到同一地址,7 条待审全是同一个红色「需审核」,拆单只在悬停气泡里,列表一眼分不出哪几笔是拆单 | 「风控」列里**命中拆单的那几笔一眼可辨**(如标签文字随原因变成「拆单」,颜色与元素个数不变 —— admin-design「一格里元素数量不许随数据变」);读**全部原因列表**(该文件里取全部原因的那一段,原因中文名在 `riskTypeLabels.ts`)判是否含拆单,不另算 |
| **#38** | 风控策略 | 同样「当前值:关」,「提现自动放行」的状态是「开着」,「提现要求支付密码」是「关着」;「参考」行写「总开关关着,未生效」。「开 / 关」(配置值)与「开着 / 关着 / 已放行」(管控状态)方向不同,要靠悬停才懂 | 两列各用不会互相误读的名字:配置那列叫「配置值」,状态那列叫「管控状态」;表格上方加一句图例说清两者可以相反(例:「提现自动放行」配置为关 = 走人工审核 = 管控开着);「参考」行的「总开关关着,未生效」改成不含「关着」二字的说法(如「总开关未打开,本项暂不生效」)。**只改文案与列名,不改任何判定、状态口径与「共 N 道关卡其中 M 道关着或已放行」的算法** |
| **#1** | 审计(租户 + 平台) | 对象类型下拉里是 `blocked_withdrawal_address` / `tenant` / `user` 原文;同一个租户在下拉里出现 `tenant` 与 `Tenant` 两项(审批那几行是 `ApprovalRequest`);对象列写英文类型 + id | **对象类型一律显示中文名**(下拉与「对象」列同一份登记,登记放进 `auditActionLabels.ts`,与动作中文名同一个文件的同一种写法);**大小写不同的同一类型只出现一项**(`tenant` / `Tenant` 合并):下拉选项值取规范键,后端按类型筛选时**大小写不敏感**(改 `adminAuditList.ts` 里 `targetType` 那一处条件,`accountScope` 租户作用域一个字不动);登记里没有的类型回落显示原文(不许静默变空)。导出 CSV 的「对象类型」列跟页面同一份中文名(与「详情」列同一个同源原则),表头不变。**不做**「对象名称」(把 id 换成租户名 / 玩家名要逐行查库,是另一张卡的事,写进回报 ④) |
| **#15** | 操作员管理 | 被锁的账号「状态」仍是绿色「正常」,没有「已锁定至 xx:xx」,管理员看不出谁被锁 | 状态列对**当前仍锁着**的账号显示「已锁定至 HH:mm」(租户时区,与页面其它时刻同一格式化出口);未锁的不变;**不加解锁按钮**(已推迟,进路线图)。读侧 `src/app/api/admin/operators/route.ts` 多下发一个 `lockedUntil`(只读,准入 / 权限不改) |

**明确不在本卡**:风控判定 / 案件累加 · 提现放行拒绝 · 风控策略页默认租户 9 行红的取舍(P4)· 拆单案件详情数字第 6 笔后不更新(#36,行为问题)· 锁定账号解锁按钮 · 「对象名称」显示 · 审计「无实际改动」那行是否写。遇到只写进回报 ④。

## 2. 要做的事

1. **风控告警页** `src/app/admin/risk/RiskClient.tsx`:「持续」列在 1440 / 1350 下不横滚可见(如挪到「详情」之前 / 收窄别的列,**以你量到的为准,不许靠删列**);操作列链接起点对齐;「持续」文案由**一个纯函数**产出(首末相同 / 不同两种),放进已有的无 IO 纯层,组件只调它;表头图例。
2. **提现审核** `WithdrawalsManager.tsx`(+ `riskTypeLabels.ts` / `riskDetailSpec.ts` 若需要一个短标签):拆单一眼可辨;量宽度放得下,放不下就加宽这一列并同步 `scroll.x`。
3. **风控策略** `RiskPolicyView.tsx` / `riskPolicySpec.ts`(仅文案与列名):列名、图例、参考行措辞;若文案在纯层产出,改那里并同步单测锚。
4. **审计** `AuditTable.tsx` / `adminAuditList.ts` / `adminAuditExport.ts` / `auditActionLabels.ts`:对象类型中文名登记(**先 `grep -rhn "targetType: '" src` 数清写入过的类型清单(含大小写变体),全部登记,取数命令与清单写回报 ②**)+ 下拉去重 + 后端大小写不敏感筛选 + 对象列 / CSV 同一份;并加一条守卫:**每个被写入的 `targetType` 字面量都必须在登记里有中文名**(参照 `auditActionScan` 对动作键的做法,不新建扫描器基础设施就复用它)。
5. **操作员管理** `OperatorsClient.tsx` + `api/admin/operators/route.ts`:已锁定至 HH:mm(见上)。
6. **列宽**:凡动到的列 `width` 取自 `adminColumnWidths.ts` 档位,`scroll.x` 恒等于列宽之和(`test/adminDesign.test.ts` 有守卫);至多在该文件新增 / 调整常量。

## 3. 完成判据

**档位 T2**(理由:改运行时展示逻辑 —— 持续文本分支 · 拆单标识分支 · 对象类型规范化与大小写不敏感筛选 · 已锁定状态分支 —— 与表格列布局;不碰准入 / 发钱 / 阈值 / 判定 / 租户作用域;若你发现要改这些,当场升 T3 停下报,把那一半拆出去)。**基线 `# tests` = `7995`**(TF1 合并后的数;你不再跑基线,收尾写「`7995` + 新增 = 终数」;开发中验单个文件用 `PATH="$PWD/node_modules/.bin:$PATH" node scripts/heavy-gate.mjs 单测 -- tsx --test test/<文件>.test.ts`)。

先证明测量工具是对的(一条,不多写):「持续」文本函数、拆单标识、对象类型规范化(`tenant` / `Tenant` 合并;未登记回落原文)、已锁定状态的判定**都要两个方向断**(首末相同 / 不同;含拆单 / 不含;已登记 / 未登记;锁着 / 已过期);量宽度前先拿一个已知宽度的元素核对读数脚本,读数对不上先解释差。

行为:
1. 风控告警页:1440 / 1350 下「持续」表头与内容不横滚即可见;操作列各行起点对齐;首末相同只显示一个时间;表头有图例。
2. 提现审核:造同一玩家连续多笔到同一地址触发拆单,拆单那几笔一眼可辨,非拆单的仍是原样「需审核」;一格元素个数恒定。
3. 风控策略:两列列名与图例到位,方向相反的行读图例能读通;参考行措辞已改。
4. 审计:对象类型下拉全是中文且 `tenant` / `Tenant` 只一项;选它后两种写法的记录都筛得出来;对象列显示中文类型;CSV 对象类型列与页面同一份;平台侧与租户侧审计各看一遍。
5. 操作员管理:造一个被锁的操作员(连错密码或直接写 `lockedUntil`),状态列显示「已锁定至 HH:mm」,未锁的不变。
6. **实机(D-397:五页每页各量 1350 与 1920)**:风控告警 · 提现审核 · 风控策略 · 审计 · 操作员管理,**每页在 1350 与 1920 各量一次**,给各列实测宽度 · `scroll.x` · 行高是否一致(没动列的页写「列宽 / 横滚 / 行高:未改」并量一次确认);控制台零报错。夹具用 TF1 合入的 `scripts/adminLiveFixture.ts` + `scripts/withTestEnv.mjs`(用法见 `docs/operations.md`「后台页面的实机验收」,夹具前缀用 `tw78`,**只按自己的前缀 / 租户 id 清理,不清全表**;程序化会话,不走登录接口 —— 每 5 分钟限流 8 次);dev 服务端口 **3190–3199**(并行的 TW9 用 3210–3219);夹具账号设 `twoFactorEnabled`,邮箱小写。
7. 既有守卫全绿:`test/adminDesign.test.ts`(列宽档位 / `scroll.x`)· `test/auditActionLabels.test.ts` · `test/adminAuditExport.test.ts` · 审计与告警页相关守卫 · `test/riskPolicy*.test.ts` · `test/tenantScopeGuard.test.ts`(读侧改动不得触发);改锚只随形状改、意图不变,**红了不许改判定 / 加豁免 / 改措辞让它绿**(纪律 ②ᵈ)。

证伪(**2 份上限,只做这两处最易假绿的**;字节级备份 → 拆 → 跑 → 恢复 → 回读,报错文案必须点名被拆项):
- **F1** 把审计对象类型筛选改回大小写敏感(或让规范化不合并 `tenant` / `Tenant`)→ 「两种写法都筛得出」的断言红并点名(断言要走到真的筛选条件 / 真库或替身,不只 grep)。
- **F2** 把提现审核「风控」列的拆单判定改成恒为假(或不读全部原因)→ 拆单标识的断言红并点名。

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本卡 | 说明 |
|---|---|---|
| 新增 / 改后台页面 → 实机验收 | ✅ | 五页,见上 |
| 新增模块 / 新文件落点 → `docs/modules.md` | ❌ | 不新增 `src/` 文件(登记放进已有文件);**并行的 TW9 也不改它**,避免清单块冲突 |
| 改业务流程 / 账本副作用 → `docs/flows.md` | ❌ | 只改展示(若该文档里恰有「持续」列或审计对象列的旧写法,只改那一句;体积接近上限,禁止大段新增;**并行的 TW9 不改它**) |
| 功能清单 / `product-architecture.md` | ❌ | 无新功能 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |
| 其余(schema / 命令 / 部署 / 玩家侧口径) | ❌ | 无 |

收尾:`npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(各占一次命令调用,不直接调 tsc / tsx,不加 `head`);`typecheck` 若红先核是不是主树 Prisma 客户端过期(L-156)。实机只杀自己起的进程(按 PID 或自己端口),禁止 `pkill -f next-server` / `pkill node`;夹具用完清掉并回查残留。

## 4. 文件触碰面

- 写:`src/app/admin/risk/RiskClient.tsx` · `src/app/admin/withdrawals/WithdrawalsManager.tsx` · `src/app/admin/risk-policy/RiskPolicyView.tsx` · `src/lib/riskPolicySpec.ts` · `src/lib/riskTypeLabels.ts` · `src/lib/riskDetailSpec.ts` · `src/app/admin/audit/AuditTable.tsx` · `src/lib/adminAuditList.ts` · `src/lib/adminAuditExport.ts` · `src/lib/auditActionLabels.ts` · `src/app/api/admin/operators/route.ts` · `src/app/admin/operators/OperatorsClient.tsx` · `src/lib/adminColumnWidths.ts`(至多新增 / 调整常量)· 持续文本纯函数落点(优先已有纯层)· 相关测试 · `docs/campaigns/2026-09-18-风控与审计整改/verify/tw78/`
- **不碰**:`prisma/` · 风控判定 / 案件累加 · 提现放行拒绝与风控判定 · 风控策略页判定与「关着或已放行」计数算法 · 审计写入行为(`writeAudit` 的调用点与元数据)· `accountScope` / 租户作用域 / 权限判定 · 并行的 TW9 的写入路径(`src/components/wallet/**` · `src/lib/withdrawalCooldownSpec.ts` · `docs/knowledge-base-player.md`)· `docs/modules.md` · `docs/flows.md`(除非上表 ✅ 触发且先 `git status` 查)· `docs/operations.md` · `docs/handover-deployment.md` · `.claude/rules/` · `CLAUDE.md` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `docs/prd/`。
- **敏感目录**:`src/lib/` 有本地 `CLAUDE.md`,先读。

## 5. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `.`;别人在途的文件一个都不许动(含 `git stash`);**本卡与 TW9 并行,你只写第 4 节「写」列表里的路径**。
- 读 `.claude/rules/change-discipline.md`(守卫恒真 / 至少一处 ≠ 每一处 / 走到那一行 / 证伪红了也要看为什么)· `admin-design.md`(列宽档位、`scroll.x` 恒等于列宽之和、一格元素数量恒定、后台文案不写 markdown 记号、不指方位词)· `multi-tenant-isolation.md`(读侧改动作用域写在查询点上)。
- 临时文件与证伪备份不要放进 worktree 的扫描面;文档里不要手写计数(`docFacts` 会红);判绿只认 `; echo EXIT=$?`。zsh:多路径别塞进一个变量;`echo ======` 会中止整条命令;通配符没匹配会中止整行,先 `ls`。取证大文本别存成 `.txt` 放进 `docs/`(`docsEvidenceSize` 守卫),存被忽略的 `.log` 只提交摘要。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。**worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
- 测试库只连 `betting_test`(库址从主树 `.env` 里**逐个读取**,不要 `source .env`,不要把值写进报告);自起 `PLATFORM_ADMIN_HOST= npx next dev -p <端口>`。
- 回报固定五段(① 做了什么 · ② 物证 · ③ 停下来的问题 · ④ 未做的与原因 · ⑤ 自曝,已知留白一律写进 ⑤),**第一句声明档位并给理由,并写出实际改动文件数(与「约 18 个」预估对照)**;口径类问题给选择题 + 推荐,不自己猜;最后给出分支名与最终提交完整 40 位哈希,并写明「最终提交的树 = 三绿物证跑的树」。**回合结束前不要留下后台监视器 / 等待进程。**

## 6. 验收方式

- 指挥官按 D-395 / D-397 核验:读 diff、逐条对完成判据、对照原实现(承重,不省);T2 复证 1 份证伪;树恒等则不重跑全量、只跑本卡新增 / 变更的测试文件;**并行同批里后合并的那一张按「不恒等」全量重跑一次,计入并行试验墙钟**。**合并卡返工或周期达 88 分钟以上 → 拆回并给该类合并加上限(回退信号)。**
