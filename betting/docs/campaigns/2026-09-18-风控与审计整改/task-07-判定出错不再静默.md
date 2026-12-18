# T07 · 风控判定出错不再静默:服务状况页看得见「风控某一环坏了」

> 战役「风控与审计整改」批 0。派单模式:自动。档位 **B**(跨服务、请求路径接线、服务状况读侧;不碰资金判定本身)。
> 依据:盘点 `docs/inventory/audit-2026-09-18-风控与审计.md` #15;做法见 `docs/campaigns/2026-09-18-风控与审计整改/plan.md` §2 T07 行(指挥官定稿);T06 已把提现那一段的「写入失败条数」交出来(`c71ce151`,`route.ts:246` 的 `writeFailureCount`)。

## 1. 背景

风控判定在请求路径上几乎全是「出错就吞」:自研下注、六合彩下注、两家三方钱包的下注与派彩、充值入账、退单,约十几个调用点外面都包着空的 `catch`,不打日志、不告警。风控巡检那条定时任务的摘要发送失败也仍计为「已发」。结果是风控某一环坏掉时,服务状况页照样是绿的 —— 「零告警」与「没有可疑行为」长得一模一样。本单是止血版:让这些失败**被数到、被看见**;批 2 的「未判信号」(T25)再把它做成结构化记录。

## 2. 范围 + 明确不做

### 做
1. **一个记录函数**(名字你定,如 `noteRiskEvalFailure(stage, tenantId, err)`):全部调用点的出错分支都只调它,**绝不把异常抛回调用方**(下注、派彩、入账照常)。**复用中性出口** `src/lib/providerSignal.ts` 的 `recordProviderSignal`(读 → 加一 → 写 `SystemState` → 节流告警,D-258 ⑥ 三类共用);键按**租户 × 环节**(环节至少:下注 · 大额中奖 · 充值 · 退单 · 提现写入失败),计数口径与 `providerInboundReject` 一致。复用不了(比如它的键名写死了供应商)就停下来报,不许另造一套出口。
2. **全部调用点接上**(取证清单见第 3 节;T02 新加的三处 EliteHubz 派彩在内):空 `catch` 改成调记录函数。提现接口把 `writeFailureCount > 0` 也记一次(环节「提现写入失败」)。
3. **服务状况页加一行「风控判定」**:照 `providerInboundRejectService`(`src/lib/serviceHealth.ts:262`)的形状 —— 判定在纯层(无 IO)、这里只取数;**租户视图读本租户的计数**(默认视角是自托管,租户必须看得到),平台视图读全部。近 24 小时有失败 → 黄,并说出哪个环节、几次;零 → 绿。「正常的不许黄」与「该黄的要黄」两个方向都钉。
4. **风控巡检**:`sendRiskDigest` 发送失败不再计为「已发」(`src/lib/risk.ts:1043` 的 `.catch(() => {})` 与 `:1058` 的 `digests++`);失败计入 `runRiskSweeps` 返回的失败数,`src/lib/cronDegraded.ts:537` 的判据相应认得它(逐租户错误原来恒为 0,见盘点 #15)。
5. **守卫**:一张「判定调用点」登记表(文件 + 函数),断言每个调用点的出错分支都调了记录函数、没有空 `catch`;新增一个 `evaluate*Risk` / `evaluateBigWin` 调用点而没登记即红(判据:全仓 grep 出来的调用点集合 = 登记表)。

### 明确不做
- 判定逻辑本身、去重窗、案件模型(批 2)· 「未判信号」落库(T25)· 提现那一段的合成结果(T06 已做,不改)。
- 不改数据库(`SystemState` 是现成的键值表)。
- 服务状况页的页面组件原则上不改(新行走既有的 `Service` 渲染);若非改不可,按后台页处理并实机。

## 3. 交付物与取证

- 记录函数(新文件或放进既有 `providerSignal` 相邻的中性模块)+ 纯层判定 + 单测 · 全部调用点 · `src/lib/serviceHealth.ts`(新一行,两个视图)· `src/lib/risk.ts`(巡检摘要)· `src/lib/cronDegraded.ts`(巡检判据)· `test/` 守卫 · 实机与证伪留档 `docs/campaigns/2026-09-18-风控与审计整改/verify/t07/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema | ❌ | 本单不新增模型,不加字段(用现成 `SystemState`) |
| 业务流程 → `docs/flows.md` | ✅ | 风控判定段补一句「出错计入风控判定信号,服务状况页可见」(只改这一句) |
| 新模块 → `docs/modules.md` | ✅ | 新文件跑 `npm run docs:sync` |
| 功能状态 → `docs/product-architecture.md` | ✅ | 「巡检类任务的失败不再静默」那一行(`:527` 附近)补风控判定信号 |
| **`docs/incident-runbook.md`**(按告警标题分诊) | ✅ | 新告警标题 / 服务状况新行要有一条分诊说明(先读那份的写法) |
| `docs/handover-deployment.md` | 视情况 | 若新增 env 或运维动作才改;预期不新增 |
| features / knowledge-base / CHANGELOG | ❌ | 无新功能条目;玩家不可见;CHANGELOG 指挥官写 |

### 取证(master `f3012066`,2026-09-18,指挥官核过)

```
$ grep -rn "evaluateBetRisk(\|evaluateBigWin(\|evaluateDepositRisk(\|evaluateChargebackRisk(" src | grep -v "export async function\|^src/lib/risk.ts"
src/app/api/games/[game]/play/route.ts:58 (下注) · :63 (大额中奖)            ← 外面 try { … } catch { /* ignore */ }
src/app/api/lottery/bet/route.ts:84 (下注)
src/integrations/elitehubz/wallet.ts:461 · :659 (下注) · :661 · :815 · :952 · :1081 · :1135 (大额中奖;后三处是 T02 新加)
src/integrations/cryptogame/wallet.ts:335 (下注) · :448 (大额中奖)
src/lib/deposits.ts:553 · :741 · :920 (充值) · :1026 (退单,.catch(() => {}))
$ sed -n 1025,1062p src/lib/risk.ts   ← sendRiskDigest 的 sendToTenantOperators(...).catch(() => {}) 后 return true;runRiskSweeps 里 digests++
$ sed -n 537,543p src/lib/cronDegraded.ts   ← 'risk-sweep' 只按 tenantErrors 判黄
$ sed -n 262,272p src/lib/serviceHealth.ts   ← providerInboundRejectService:纯层 verdict + 只取数,先例
$ grep -n "export async function recordProviderSignal" src/lib/providerSignal.ts   ← :22,中性出口
$ grep -n "writeFailureCount" src/app/api/wallet/withdraw/route.ts   ← :246
```
注意:`deposits.ts` 那几处 `evaluateDepositRisk` 当前是直接 `await`,吞错发生在更外层的调用方 —— 先逐处追到真正的 `catch` 再接,别在内层加一层新的吞错。

## 4. 完成判据

### 先证明测量工具是对的
- 登记表守卫两个方向都要断:删掉任一调用点的记录函数调用 → 红并点名该文件:行;新加一个未登记的调用点(构造的 fixture)→ 红。扫描面下限:调用点 ≥ 16(写下限不写等号),扫到 0 要红。
- 服务状况纯层判定两个方向:零失败 → 绿;有失败 → 黄且说出环节与次数。
- 回报给出新旧 `# tests` 总数并解释差值。

### 行为
1. 注入某一环节的判定出错(至少下注、大额中奖、充值三种,各一条):业务照常成功;计数加一;租户视图服务状况「风控判定」变黄并点名环节;另一个租户的视图不受影响(隔离)。
2. 巡检摘要发送失败:本轮不计为已发,失败数进返回值,服务状况那一行任务按判据变黄。
3. 提现写入失败(T06 的 `writeFailureCount > 0`)计入「提现写入失败」环节。

### 实机
- 服务状况页新行:租户视图与平台视图各看一次(自己的实例、`betting_test`),绿 / 黄两态各截一次;若页面组件未改,表格列宽 / `scroll.x` / 行高写「不适用 · 页面组件未改」并说明量了什么代替;若改了组件,按后台页 1350 / 1920 各记列宽、`scroll.x`、行高。控制台零报错(在 `next dev` 上看)。

### 证伪(≥ 3 份,末行 `EXIT=1`,报错点名被拆项)
- 恢复任一调用点的空 `catch` · 巡检摘要失败仍计为已发 · 服务状况判定恒绿。恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`。

### 收尾
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;改动的 E2E 在 `betting_test` 上末行 `EXIT=0`(在提交之后的 worktree 上跑)。

## 5. 文件触碰面

- 写:记录函数(新)与纯层判定(新)· `src/app/api/games/[game]/play/route.ts` · `src/app/api/lottery/bet/route.ts` · `src/integrations/elitehubz/wallet.ts` · `src/integrations/cryptogame/wallet.ts` · `src/lib/deposits.ts`(及其吞错的上层调用方,视取证)· `src/app/api/wallet/withdraw/route.ts`(只加记录那一句)· `src/lib/risk.ts`(仅巡检摘要)· `src/lib/cronDegraded.ts` · `src/lib/serviceHealth.ts` · `test/` · `scripts/` 下既有 E2E(注入用例)· `docs/flows.md` · `docs/product-architecture.md` · `docs/incident-runbook.md` · `docs/modules.md`(仅 `docs:sync`)· `docs/campaigns/2026-09-18-风控与审计整改/verify/t07/`
- **不碰** `src/app/admin/AdminShell.tsx` 与 `src/app/api/admin/risk/`(T04 / T05)· `src/app/admin/risk/` · `src/app/admin/withdrawals/` · `src/lib/adminWithdrawalList.ts`(T05)· `src/lib/withdrawalRiskVerdict.ts`(只读)· `prisma/` · `docs/CHANGELOG.md`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;`git add` + 校验 + `git commit` 写在同一条命令里(纪律 ②ᶠ;隔离环境拒绝长命令时可改用 `git commit --only <路径>`,提交后 `git show --stat` 核数)。
- 后台页动手前读 `.claude/rules/admin-design.md`(列表页标准形态 · 每列写 width、`scroll.x` = 列宽之和 · 状态用 `StatusTag` · 点不动的按钮要说出为什么 · 顶栏待办「加一项 = 三处同批」)。
- 告警与提示文案不写 markdown(`test/noMarkdownLiterals.test.ts`);业务拒绝抛 `DomainError` 子类。
- **共享库**:`betting_test` 是共用的,造的数据用完删掉,清理挂在「跑完」上;不许清空任何全局表。实机起实例用自己的端口(不要 3000,那是 PO 的实例),先探端口。
- 原始日志一律存成 `.log`(已被忽略),`docs/` 里只放摘要。跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 8 条逐条对本单第 4 节;指挥官在合并提交上复跑改动的 E2E。
