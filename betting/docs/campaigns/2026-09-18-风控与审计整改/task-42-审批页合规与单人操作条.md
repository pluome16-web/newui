# T42(含 T44)· 审批页:补齐列宽 / 横滚 / 行高不合规 · 常驻「当前单人操作」条 · 审计页审批事项中文名补全

> 战役「风控与审计整改」批 4 的 B 级任务(D-358 收窄;D-372 验证分档 **T2 档**:B 档、不动钱、不动认证的单层功能)。派单模式:自动(D-373)。模型 Sonnet 5。**T42、T44 与「审批事项中文名补全」合成一张单**(都碰审批页 / 审批标签;合成能省一次派单 + 核验 + 合并的固定开销)。受战役附加约束 3 管。
> 来源:计划表 T42 / T44(决定 9);关卡验收 G1 报告 P8(`docs/reviews/REVIEW-风控与审计整改批1-2026-09-20.md`,冻结只读)—— 审批待办表 `scroll={{ x: 'max-content' }}` 不符 admin-design;T03 实机量出的「内容」列无 `width`、「我提交的 / 历史」行高 86 与 90 混排;台账 D-376 记的待办(审计页里 `approval.submit` 的事项键只有 4 个能显示中文)。**PRD 免**(B 档)。

## 1. 背景(业务语言)

审批页(`src/app/admin/approvals/`)是「等我处理的事」的落点,但:① 表格不合后台规范(有一列没写宽度、横滚宽度写成 `max-content` 而不是列宽之和、我提交的 / 历史里同一页行高忽高忽低);② 审批闸总开关默认关着(决定 9:维持默认关),关着时很多动作**一个人点了就直接执行**,而页面上完全没说这件事,运营以为有第二个人在把关;③ 审计页里「提交审批」那一行的事项只有 4 个显示中文,其余显示英文键。

## 2. 范围

### T42 · 审批页不合规修补(只修既有不合规,**不建「待办中心」页**:D-358)
1. **每一列都写 `width`,取自档位常量** `src/lib/adminColumnWidths.ts`(先读 `admin-design.md`「列宽」一节与现有档位;「内容」列是长尾文本,按**中位数**给、配 `ellipsis` + 悬停看全,**别按最长给**);`scroll.x` 写**列宽之和**(数字),**不许 `'max-content'`**;三个页签(待我处理 / 我提交的 / 历史)各自的表都按此办(先数一遍页面上有几张表)。
2. **行高不许因数据不同而参差**(admin-design:「一格里元素的数量不许随数据变」):「我提交的 / 历史」里同一页行高 86 与 90 混排,找出成因(多半是某一格按数据有无渲染第二个元素,或长文本折行数不同),**没有值时占位「—」不整个消失,长文本单行截断 + 悬停看全**;修完同一张表里所有行高必须一致(实机逐行量)。
3. 不动审批业务逻辑、不动接口、不动权限。

### T44 · 常驻「当前单人操作」条(决定 9)
4. 在审批页**页头下方常驻**一条说明条,回答运营最该知道的一件事:**现在哪些动作是一个人点了就直接执行的**。内容由**现有的判定函数**算出来(先读 `src/lib/approvalSpec.ts` / `approvals.ts` / `approvalActions.ts`:`APPROVAL_ACTIONS`、`requiredFor` / `needsApproval`、固定开启类 `alwaysOn` 与总开关的关系),**不新增配置项、不另写一份判定**:
   - 遍历 `APPROVAL_ACTIONS`,按**当前租户配置**算每类动作现在需要几人确认(总开关关着时非固定开启类 = 不需要审批 = 单人直接执行;固定开启类不受总开关管);
   - 有任何一类是「单人直接执行」→ 条显示**警示态**:「当前有 N 类操作由一人直接执行,没有第二人确认:XX、XX、XX(点开看全部)」,并给指向「审批规则」配置处的链接(那一页现在放在哪先 `grep`,链接到现有页,**不搬配置**);
   - 全部都需要 ≥ 2 人 → 显示**平静态**:「当前所有受控操作都需要多人确认」;
   - 判定口径抽成**纯层函数**(无 IO、有单测,喂真实配置形状):输入租户审批配置,输出每类动作的当前所需人数与分组;页面只渲染它的结果。
5. 条本身要合规:文案不写 markdown 记号 / 不指方位词(不写「右上角」「下方」);警示态用后台既有的告警色语义(`Alert` warning),平静态用 info / success;**移动端不涉及**(后台页)。**「开通租户向导明问一次」推迟(D-358),不做。**

### 审批事项中文名补全(D-376 待办)
6. 审计页里 `approval.submit` 等审批相关审计行的**事项**(`metadata` 里的审批动作键)现在只有 4 个恰好也是审计动作键的能显示中文,其余显示英文键。原因(T31 子代理实机踩到过):`approvalSpec.actionLabel` 所在文件带 `node:crypto`,客户端组件引它会让 `next build` 失败(红屏)。做法:**把审批动作的中文标签抽成一个不带 `node:crypto` 的小叶子文件**(如 `src/lib/approvalLabels.ts`),`approvalSpec.ts` 改为从它取(**口径只有一份**),T31 的 `auditDetailSpec.ts` / 审计页也从它取,使 `APPROVAL_ACTIONS` 里**每一类**事项在审计页都显示中文名。守卫:**每个审批动作键都必须有中文标签**(漏一个红并点名);`test/clientBundleSafety.test.ts` 必须仍绿(证明叶子干净)。**不改任何审批行为、不改动作键。**

### 明确不做
- 不建待办中心页 · 不搬审批规则配置 · 不改审批 / 放松管控业务逻辑 · 不做开通向导 · 不新增权限 / 配置项 / schema。

## 3. 交付物与取证

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 改流程 / 状态 → `docs/flows.md`(审批一节)· `docs/product-architecture.md` | ✅ 各补一两句(单人操作条 · 审批标签叶子);**`flows.md` 现在 282 KiB,只加一两句,别写长**(超 300 KiB 守卫红) | |
| 新增模块 → `docs/modules.md` | ✅ 由 `npm run docs:sync` 重生成 AUTO 块 + 若有手写模块行则补 | 别手写计数 |
| 已实现功能 → `docs/features.gen.py` 的 `ROWS` | ✅ **只改 `features.gen.py`,不要跑 `npm run features`、不要提交 `features.xlsx`**(指挥官合并后统一重生成) | |
| 新增 / 改后台页面 → 后台实机验收 | ✅ 见第 4 节 | |
| schema / 玩家侧口径 / 部署 | ❌ | 无 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(以你开工时的 master 为准)

```
$ sed -n 280,340p src/app/admin/approvals/ApprovalsClient.tsx     ← 表格定义(scroll.x 在 313 行附近)
$ grep -n "APPROVAL_ACTIONS\|requiredFor\|needsApproval\|alwaysOn" src/lib/approvalSpec.ts | head -30
$ grep -rn "actionLabel" src --include='*.ts' --include='*.tsx' | head
$ sed -n 1,60p src/lib/adminColumnWidths.ts
```

## 4. 完成判据(T2 档)

### 先证明测量工具是对的
- 开工先跑基线 `npm test`,记 `# tests` / `# fail`(应 0 红);回报给新旧总数并解释差值(新增测试条数逐个列出)。
- 「单人操作条」的纯层判定**必须能显出差异**(纪律 ②⁶):总开关关 vs 开、固定开启类不受总开关管、某类被单独调到 ≥ 2 人,各一组用例;守卫**两个方向都要断**:把判定改成恒「单人」/ 恒「多人」必红 · 正常样例必绿。

### 行为
1. 审批页三个页签的每张表:每列都有 `width`(档位常量)、`scroll.x` = 列宽之和(数字)、同一张表里逐行行高一致(实机逐行量,贴数字)。
2. 单人操作条:警示态与平静态都实机各看一次(用 `betting_test` 上自建租户改总开关造出两种态,跑完删净);纯层单测覆盖上面几组。
3. `APPROVAL_ACTIONS` 里每一类事项在审计页显示中文名;审批标签只有一份(`approvalSpec` 与审计页同取);`clientBundleSafety` 仍绿。
4. **后台页实机(本档唯一要看浏览器的一处)**:审批页 1350 与 1920 各量一份 —— 各列实测宽度 · `scroll.x` · 逐行行高 · 控制台零报错(`next dev` 上看,端口 **3120–3129**);再打开审计页看一个审批相关行的中文名。
5. 既有守卫全绿(尤其审批相关守卫、`test/adminDesign.test.ts` 列宽守卫、T31 的三个审计守卫),改锚只随形状改、意图不变。

### 证伪(2 份,各留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`;顺序跑,证伪期间不起构建)
- **F1** 把单人操作条的纯判定改成恒「多人确认」(或不读总开关)→ 单测红并点名。
- **F2** 从审批标签叶子里删掉一个真实审批动作键的标签 → 「每个审批动作键都必须有中文标签」守卫红并点名该键。
- 每份核错误文案点名的正是你拆的那一项(纪律 ②ᵉ)。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(各占一次命令调用,不直接调 tsc / tsx;**边写边别每改一点就跑全量**,提交前跑一次全量 + 证伪各一次)。本单没有新增 E2E;实机自起 `PLATFORM_ADMIN_HOST= npx next dev -p <端口>`,**收尾只杀你自己起的进程**(记 PID 或按自己端口 `lsof -ti tcp:<端口>`),**禁止 `pkill -f next-server` / `pkill node`**;实机造的夹具用完清掉并回查残留(**造后台操作员夹具时记得设 `twoFactorEnabled`**,否则会被 T36 的超管强制两步验证拦成红屏)。
- `npm run typecheck` 若红,先核是不是主树 Prisma 客户端过期(台账 L-156)—— 用「退回基线复跑、错误清单 diff」证明既有。

## 5. 文件触碰面

- 写:`src/app/admin/approvals/ApprovalsClient.tsx` · `src/app/admin/approvals/page.tsx` · 单人操作判定纯层(新,如 `src/lib/approvalSingleOperator.ts`)· 审批标签叶子(新,`src/lib/approvalLabels.ts`)· `src/lib/approvalSpec.ts`(仅标签改从叶子取)· `src/lib/auditDetailSpec.ts` 与审计页里取审批事项名的那一处(仅改取值来源)· `src/lib/adminColumnWidths.ts`(至多新增一个常量)· 相关测试 · 第 3 节文档 · `docs/campaigns/2026-09-18-风控与审计整改/verify/t42/`
- **不碰**:`prisma/` · 审批 / 放松管控的业务逻辑与接口 · `.claude/rules/` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `docs/prd/` · 提现 / 风控 / 操作员安全相关业务文件。
- **敏感目录**:`src/lib/` 有本地 `CLAUDE.md`,先读。**凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并写明。

## 6. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `.`;不认识的路径不碰;别人在途的文件一个都不许动(含 `git stash`)。
- 读 `.claude/rules/change-discipline.md`(守卫恒真 / 至少一处 ≠ 每一处 / 走到那一行 / 证伪红了也要看为什么)· `admin-design.md`(后台页:列宽档位、`scroll.x`、一格元素数量恒定、告警条)· `multi-tenant-isolation.md`。
- 后台文案不写 markdown 记号、不指方位词;业务拒绝抛 `DomainError` 子类。
- 临时文件与证伪备份**不要放进 worktree 的扫描面**;文档里不要手写计数(`docFacts` 会红);判绿只认 `; echo EXIT=$?`,不加 `head`。zsh:多路径别塞进一个变量;`echo ======` 会中止整条命令;通配符没匹配会中止整行,先 `ls`。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。**worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
- 回报第 ③ 段有范围 / 口径 / 与既有冲突 / 真金类问题(尤其单人操作条的文案与分组口径):选择题 + 你的推荐,不自己猜。这是 B 档小任务,按上面要求做完即可,不要扩大范围。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T2 档):合并验证目录三件套 + 复证 1 份证伪(F1)。合并后 `docs:sync` + 重生成功能清单 xlsx(**快进到最终提交**)。
