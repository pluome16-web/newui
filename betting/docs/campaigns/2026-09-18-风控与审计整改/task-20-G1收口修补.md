# T20 · G1 收口修补:测试载体被引擎改动撞坏(N-1)+ 总开关关着时固定开启类人数调低不判放松(N-2)

> 战役「风控与审计整改」批 1 收口修补(关卡验收 G1 的新发现,PO 2026-09-20 批「批 T20」,台账 D-357)。派单模式:自动。档位 **B**(一处纯函数判定 + 一个测试夹具,不跨层、不碰资金记账形状)。受战役附加约束 3 管 —— 指挥官在提交上跑 typecheck,逐条复核证伪留档。
> **规格来源**:关卡验收报告 `docs/reviews/REVIEW-风控与审计整改批1-2026-09-20.md` §7 的 **N-1**、**N-2**(报告定稿即冻结,**只读,不许改**);PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §4 第 10 条「闸关时直接生效且审计标放松」。指挥官已独立核实两处代码事实。**本单不重新设计;两处都是「把已有的东西改对」。**

## 1. 背景

G1 验收会话在批 1 终点上发现两处问题,都不是资损缺陷:

- **N-1**:`scripts/e2e-manual-deposit-http.ts` 在终点上是**红的**。它 ⑥ 段(审批闸开)用一个**库里不存在的合成 `operatorId`**(`e2e-approver-${stamp}`,第 415 行)去调 `approveRequest`;T14 加的「执行前重核」(`recheckActors`)正确地判「投票人账号已被删除」→ 单子落 FAILED,断言在 ⑥ 中途抛出,**⑥ 段剩下的和整个 ⑦ 段一直没执行**。于是这些在终点上**没有通过的证据**:结算导入闸开时整批一张审批单 / 批准前零入账 / 执行时状态已变的行跳过并列出;**SGPay 反查(已过期单可反查入账、有审计;已入账单拒绝)**;批准时读那一刻的上限;等批期间哈希被别的租户用掉 → 批准执行被拒;只剩锁内那一道;旧 payload(无 `source`)仍按手工补记执行。没被接住,是因为 `npm test` 不跑 E2E,而唯一会发现它的 `npm run test:rewards` 没有人在最后一次合并之后跑过(教训 L-153)。
- **N-2**:审批总开关**关着**时,把「六合彩封盘后作废」人数从 2 调到 1,**不被判为放松**。`src/lib/approvalSpec.ts` 的 `approvalWeakenings` 里 `if (next.enabled) { for (key of APPROVAL_ACTION_KEYS) … }` 把逐类人数的放松判定整段包在总开关里;对普通动作这么写是对的(总开关关着时各类有效人数都是 0),而**固定开启的那一类不读总开关**(`requiredFor` 对它下限 1),有效人数真的从 2 掉到 1。验收会话用真实路由实测:`PUT /api/admin/approvals/config {enabled:false, required:{'lottery.void':1}}` → HTTP 200、落库生效、审计 `approval.config` 的 `weakened:false`、`weakenedPaths:[]`、审批页那条「近 7 天放松」告警条看不到。**不是审批绕过**(总开关关着时 `control.relax` 本来就是关的,任何放松都直接生效),也**不会退回一人作废**(下限 1 由 `requiredFor` 的 `Math.max(1, …)` 与 `alwaysOnFloorOk` 两道钉着);丢的是 PRD §4 明写的「闸关时直接生效且**审计标放松**」那一半 —— 于是「某人把六合彩作废从两人确认改成一人确认」在审计里和一次普通配置保存长得一样。

## 2. 范围 + 明确不做

### 做

1. **N-1 修夹具**(`scripts/e2e-manual-deposit-http.ts`):⑥ 段的批准人改成**真建一个 ACTIVE 的、持批准 `deposit.manualCredit` 所需权限(`approvals.review`)的操作员**再用他的 id。先读同文件里已有的造操作员 / 会话写法与同目录先例(`scripts/e2e-approval-wiring-http.ts:101` 附近 `prisma.operator.create`、`scripts/e2eFixture.ts`),**照先例写,清理挂在「跑完」上**(纪律:共享库夹具的清理写在结束时,`runE2E` 的 cleanup 登记)。**数同类**:`grep -rn "approveRequest(" scripts --include='*.ts'`,确认只此一处用合成 id(G1 已核过,你再核一遍并把结果写进回报)。
   - ⚠️ **修完之后 ⑥⑦ 段第一次真的跑到了**。它们此前**从未在终点上执行过**,里面可能藏着真问题:**任何一条断言红了,先判是夹具问题还是产品问题** —— 夹具问题(如同样是没考虑重核)就地修;**产品问题(T11 的入口 / SGPay 反查 / 结算导入的真实行为与 PRD 不符)一律停下来报**,不许改断言让它绿,也不许自己改产品代码(那是「必须问」的与既有冲突 / 真金类)。
2. **N-2 修判定**(`src/lib/approvalSpec.ts#approvalWeakenings`):固定开启的动作**不受总开关包裹**。做法:逐类判定放在循环里,`if (!next.enabled && !isAlwaysOnAction(key)) continue;`(与同文件 `canReduceApprovers` 里 `!cfg.enabled && !alwaysOn` 的写法对齐),去掉整段外层 `if (next.enabled)`。**不要**因此让普通动作在「总开关被关掉」时多报一串逐类调低(那已经由 `approvals.enabled` 那一项表达,且外层 `if` 正是为了防这个重复)—— 单测要钉住这一点。
   - **数同类**:`grep -rn "\.enabled" src --include='*.ts'` 里所有「按审批总开关短路」的判定(`relaxGate.ts` · `controlRelaxSpec.ts` · `controlWeakening.ts` · `approvals/config/route.ts` 的 `raising` · `approvalSpec.ts` 里 `soloRelaxExit` / `canEnableApprovals` / `requirementsFeasible` / `alwaysOnFloorOk`),逐个判「对固定开启的动作,这里读总开关是不是对的」,**结论写进回报 ②**(哪几处对、为什么;有第二处同类就一并修并写明)。G1 报告称本处是全文件唯一一处,你独立核。
3. **测试**(每项各一条,不合并;纯函数按真实数据形状喂,纪律 ②ˣ;接线钉调用点,纪律 ②⁗):
   - `approvalWeakenings` 纯函数:总开关关着 + `lottery.void` 2→1 → 恰好一项(路径 `approvals.required.lottery.void`,方向 down);总开关关着 + `lottery.void` 3→2 同;总开关关着 + `lottery.void` 不变 → 空;**总开关关着 + 普通动作(如 `user.adjust`)2→1 → 空**(普通动作不误报);**总开关由开变关**(其余不变)→ 恰好一项 `approvals.enabled`(不因此多出逐类调低)· 总开关由开变关且 `lottery.void` 同时 2→1 → 两项(`approvals.enabled` + `lottery.void`);总开关开着 + 各类调低 → 与改前一致(回归)。
   - **真实路由行为用例**(HTTP,`betting_test` 自建租户 / 操作员,用完删净;加进 `scripts/e2e-approval-semantics-http.ts` 或 `scripts/e2e-lottery-void-approval-http.ts` 现有的同类夹具里,你选更贴的那个并写明理由):总开关关着,`PUT /api/admin/approvals/config` 把 `lottery.void` 从 2 调到 1 → HTTP 200 且生效 · 审计 `approval.config` 的 `weakened:true` 且 `weakenedPaths` 含 `approvals.required.lottery.void` · **审批页读侧的「近 7 天放松」告警条读得到这一项**(读的是哪个接口 / 函数,先读 `src/lib/controlWeakening.ts` 与审批页读侧,照着读同一处,不另写一份)· 调到 0 仍被 400 拒(`alwaysOnFloorOk` 回归)· 总开关关着调普通动作人数 → `weakened:false`(不误报)。
   - **回归**:既有 `controlWeakening` / `approvalSpec` / `controlRelax` 相关守卫与 E2E 全绿,改锚只随形状改、意图不变,回报 ② 逐条列出。

### 明确不做

- **不改** `alwaysOnFloorOk` / `requiredFor` / `canReduceApprovers` 的既有语义;不改放松管控(T13a/b/c)的登记表与方向;不改 PRD、不改验收报告。
- **不做** G1 报告 O-1(资金入口登记表保护边界)与 P5 的缺口(客户评级权重不在放松登记表)—— 都已登记为后续批的已知边界。
- 不动 schema;不新增权限 / 配置项 / 页面;不动记账;不改 `docs/CHANGELOG.md`(指挥官写)。

## 3. 交付物与取证

- `scripts/e2e-manual-deposit-http.ts`(夹具)· `src/lib/approvalSpec.ts`(一处判定)· `test/` 下新单测与因形状改锚的既有守卫 · `scripts/e2e-approval-semantics-http.ts` 或 `scripts/e2e-lottery-void-approval-http.ts`(新用例)· `docs/flows.md`(审批配置放松判定那一段补一句:固定开启的动作在总开关关着时同样判放松)· 证伪留档 `docs/campaigns/2026-09-18-风控与审计整改/verify/t20/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 业务流程 → `docs/flows.md` | ✅ | 审批配置的放松判定一句 |
| schema / 新模块 / 功能清单 / 状态 | ❌ | 无新文件则不动 `modules.md`;有则 `npm run docs:sync`,**冲突时只取生成块**(L-151) |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(master 以你开工时的提交为准,指挥官核过;行号以函数名为准)

```
$ sed -n 405,420p scripts/e2e-manual-deposit-http.ts            ← ⑥ 段 approve() 用合成 operatorId(第 415 行)
$ sed -n 523,545p src/lib/approvalSpec.ts                        ← approvalWeakenings:if (next.enabled) 包住逐类判定
$ grep -n "alwaysOn" src/lib/approvalSpec.ts                     ← requiredFor 对固定开启下限 1、canReduceApprovers 的对齐写法
$ grep -n "approvalWeakenings" src/lib/controlWeakening.ts       ← 审计 weakened / weakenedPaths 与告警条的来源
$ grep -rn "approveRequest(" scripts --include='*.ts'            ← 数同类
```

## 4. 完成判据

### 先证明测量工具是对的
- 新守卫与新断言**两个方向都要断**:拿掉修复必红 · 构造的正常样例必绿;fixture 用构造的数据。
- **开工先实测基线 `# tests`**(提交前干净状态跑一次 `npm test`,记下数),回报给出新旧总数并解释差值。
- 行为用例**走真实路由**(HTTP,`betting_test` 自建租户 / 操作员,用完删净)。

### 行为
1. **N-1**:`e2e-manual-deposit-http` 在你的提交上 `EXIT=0`,⑥⑦ 两段**全部跑到并全绿**(回报 ② 贴该脚本输出的末尾与断言总数;若有断言红且是产品问题 → 按第 2 节「停下来报」,**这一条就是判据的一部分**)。
2. **N-2**:总开关关着,把 `lottery.void` 人数调低 → 审计标放松、路径点名、审批页告警条读得到;调 0 被拒;普通动作不误报;总开关由开变关不多报逐类调低。
3. **数同类**结论写进回报 ②(夹具合成 id 只此一处;`.enabled` 短路判定逐个判)。
4. 既有守卫与 E2E 全绿,改锚只随形状改、意图不变。
5. 隔离与资金:`test/tenantScopeGuard.test.ts` · `test/rawSqlTenantGuard.test.ts` 绿;不动记账、不动 schema。

### 证伪(≥ 5 份,各一份留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`,纪律 ②⁵;**证伪一律顺序跑**)
- F1 把外层 `if (next.enabled)` 包回去(N-2 单测与 E2E 红)· F2 去掉 `isAlwaysOnAction` 例外只剩 `!next.enabled → continue`(同上,但要看红的是哪条)· F3 把例外写成对所有动作生效(普通动作总开关关着 2→1 误报,「不误报」单测红)· F4 总开关由开变关时逐类也报(重复报,「不多报」单测红)· F5 夹具的批准人改回合成 id(`e2e-manual-deposit-http` 红并点名「账号已被删除」—— 证明夹具修复真的是必要的)· F6 审批页告警条读侧不读该项(若读的是审计 `weakenedPaths`,拆读取那一处)。
- 每份核错误文案点名了被拆的那一项(纪律 ②ᵉ);「没走到那一行」不算证伪(纪律 ②‴ · ②⁶):初始状态要能显出差异(总开关关着、`lottery.void` 从 ≥2 起步)。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;`e2e-manual-deposit-http` · `e2e-approval-semantics-http` · `e2e-lottery-void-approval-http` · `e2e-approval-wiring-http` · `e2e-control-relax-http` · `e2e-control-weakening-http` 在 `betting_test` 上跑一遍末行 `EXIT=0`(起 `next dev` 用自己的端口,**收尾只杀你自己起的进程**(记 PID 或按你自己的端口 `lsof -ti tcp:<端口>`),**禁止 `pkill -f next-server` / `pkill node` 这类按名字的宽匹配**)。

## 5. 文件触碰面

- 写:见第 3 节交付物 · `docs/campaigns/2026-09-18-风控与审计整改/verify/t20/`
- **不碰**:`prisma/` · `src/lib/lottery*.ts` · `src/app/**`(页面与路由文件一个都不动;N-2 只改纯层判定)· `docs/CHANGELOG.md` · `docs/reviews/`(报告冻结)· `docs/prd/` · `.claude/rules/` · `docs/commander-protocol.md`(TP2 并行改它)· `.env.example` · `fly.toml`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- 敏感目录 `src/lib/`(权限 / 审批):先读 `src/lib/CLAUDE.md`;`.claude/rules/change-discipline.md` 里「守卫与被验对象同源 / 至少一处不等于每一处 / 走到那一行 / 搬运 = 未审视」几条。
- **共享库**:`betting_test` 是共用的,造的租户 / 操作员 / 审批单用完删掉,清理挂在「跑完」上;不许清空任何全局表(`test/e2eSharedDbScope.test.ts`);起实例用自己的端口(**3170–3179**),`PLATFORM_ADMIN_HOST=` 置空。
- 临时文件与证伪备份**不要放进 worktree 的扫描面**(不要建 `.tmp` 之类目录留在仓库里被「未跟踪未忽略」面扫到);要放就放 `.log`(已忽略)或收尾前删干净并回报确认。证据留档用 `.md` / `.txt`。
- 文档里**不要手写计数**(`docFacts` 会红)。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止;`grep --include=*.ts` 要加引号;`kill $PIDS` 之类变量里放多个 pid 不会拆词,逐个 kill。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。**worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
- 回报第 ③ 段有**范围 / 口径 / 与既有冲突 / 真金**类问题:选择题 + 你的推荐,不自己猜。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验;附加约束 3:指挥官在合并提交上独立复跑 typecheck 与 `e2e-manual-deposit-http`(**⑥⑦ 段全跑到**)和新增的放松用例,逐份 `tail` 证伪留档核点名。
