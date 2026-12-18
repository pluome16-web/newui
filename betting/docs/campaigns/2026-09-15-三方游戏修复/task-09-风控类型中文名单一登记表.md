# T09 · 风控告警类型中文名:收成一张登记表,写入与显示都从它取

> 战役「三方游戏修复」第 9 单(**B 档**:判定层纯模块 + 后台两页的显示,跨 2 层,不碰资金、不碰隔离、不改 schema)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-15-三方游戏修复/plan.md`。落实的裁决:**D-298**(PO 2026-09-18 选 A′:本战役派单、按风控盘点 #12 的修法一次做全、不挡收口)。
> 来源:PO 实机走查第 ⑤ 步截图(风控告警页 4 行里 3 行类型显示成英文代码);另一会话的模块盘点 `docs/inventory/audit-2026-09-18-风控与审计.md` #12 独立查到同一件事(那份文件在主树**未提交**,你的 worktree 里没有,下面已把它的要点抄全)。
> **从 master 起分支**(`01e9b93c` 或更新),在自己的 worktree 里干活。

## 1. 背景

风控标记(`RiskFlag.type`)的「英文代码 → 中文名」现在有**三份表**:
- 服务端 `src/lib/risk.ts` 的 `TYPE_LABEL`(供首页待办、站内信、每日摘要);
- 风控告警页 `src/app/admin/risk/RiskClient.tsx` 的客户端副本(因为 `risk.ts` 带 `server-only`,客户端组件引不动);
- 提现审核页 `src/app/admin/withdrawals/WithdrawalsManager.tsx` 的 `RISK_TYPE_LABEL`(提现审核原因用)。

每加一种告警,只改了其中一份,另外两份就漂。现状(指挥官 2026-09-18 逐个核过):

| 类型 | 服务端表 | 风控页表 | 实际在写吗 |
|---|---|---|---|
| `unanchored_credit`(无前置下注的入账) | 有 | **无** | 是(`unanchoredCredit.ts:132`) |
| `voided_round_credit`(作废后对方仍来派彩) | 有(常量键) | **无** | 是(`risk.ts:266`) |
| `negative_balance`(玩家欠款) | 有(常量键) | **无** | 是(`risk.ts:311` 直接写库) |
| `risk_eval_error`(风控判定失败,已转人工) | 有 | **无** | 是 |
| `manual_credit`(人工补记) | **无** | **无** | 是(`manualCredit.ts:134`) |
| `payout_transfer_contested`(出款争议) | **无** | **无** | 是(`withdrawals.ts:1005`) |

表现:风控告警页「类型」列、以及首页 / 站内信 / 摘要里,这几种显示成英文代码,运营看不出是什么告警(PO 实机截图:`unanchored_credit` / `voided_round_credit` / `negative_balance` 三行)。
本来有守卫 `test/riskTypeLabels.test.ts` 专门防这种漂移,但它**瞎了两处**:① 只认 `raiseFlag({ type: '字面值' })` 这一种写法,常量传入的认不出;② 只扫 `raiseFlag`,另外三个文件直接 `prisma.riskFlag.create` 写库,它看不见。第二条「两份表不许说不同的话」也只解析字面值键,`[NEGATIVE_BALANCE_FLAG]` 这种常量键解析不出来。

## 2. 范围 + 明确不做

### 做
- **一张登记表**:所有风控标记类型(以及提现审核原因里出现的类型,如 `high_risk_user`、`risk_eval_error`)的中文名,集中在**一个无 IO、无 `server-only` 的纯模块**里(客户端能直接引)。名字由你定;中文名以现在 `risk.ts` 那份为准,缺的两种(`manual_credit` / `payout_transfer_contested`)你起名,写进回报 ① 让 PO 看。
- **写入与显示都从它取**:
  - 写:所有写 `RiskFlag.type` 的入口(下面取证列出的 4 个文件)用登记表导出的键,**类型层面**做到「写一个没登记的类型编译不过」(例如 `raiseFlag` 与直接写库处的 `type` 参数收窄成登记表的键类型)。现有的 `VOIDED_ROUND_CREDIT_FLAG` / `NEGATIVE_BALANCE_FLAG` / `UNANCHORED_CREDIT_FLAG` 三个常量怎么收(挪进登记表再从原处转导出,或别的方式)由你定,**不许留两份定义**。
  - 显示:风控页、提现审核页、`risk.ts` 里三处读中文名的地方都改成读登记表;**删掉两份客户端副本**。
- **库里已有、登记表里没有的类型**(历史脏数据 / 已退役的类型)显示时不许回落成裸代码:给一个人话兜底(例如「未登记的类型(xxx)」),具体文案你定。
- **守卫**:`test/riskTypeLabels.test.ts` 的判据换成「按写入口取类型」而不是「按 `raiseFlag` 字面值」—— 若类型层面已经保证「写没登记的类型编译不过」,那一条就是更上游的机器判据,旧的正则取数可按 CLAUDE.md「守卫退休条款」② 退休,**在守卫注释里写明为什么退**;仍需一条行为断言:登记表每个键都有非空中文名、没有两个键同名。
- 提现审核页那一列 `RISK_TYPE_LABEL` 的消费方(`riskReasonText`、详情抽屉)一并改读登记表。

### 明确不做
- 不改风控告警页「详情」列的字段渲染(`cents: 5000` 这种原始字段;roadmap 已登记 🟢,盘点 #12 也注明不重复计);
- 不做盘点 #20(审计页动作名 / JSON 详情)、#17(提现原因队列与抽屉口径)、#13 及其余盘点项;
- 不改任何风控判定、阈值、严重度、去重窗口;不改 schema、不新增模型(登记表是代码里的一张表,不是数据库表);
- 不改玩家端。

## 3. 交付物与取证

交付物:登记表纯模块(新文件,`src/lib/` 下)· 四个写入口与三处读侧改动 · 两份客户端副本删除 · 守卫 · 证伪留档 `docs/campaigns/2026-09-15-三方游戏修复/verify/t09/` · 实机记录 `verify/t09/实机记录.md`。

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 不改 schema、不新增模型 |
| 新增 / 改业务流程或账本副作用 | ❌ | 只改显示与类型登记 |
| 新增模块 / 新文件落点 | ✅ | 新 lib 文件 → `npm run docs:sync`;`docs/modules.md` 风控那节提一句登记表 |
| 新增功能 / 阶段推进 | ❌ | 显示返修 |
| 已实现功能 → 功能清单 | ❌ | 同上 |
| 「加功能要动哪几层」 | ✅ | `docs/change-map.md` 加一句:加一种风控告警 = 只在登记表加一行(写入口类型收窄会逼你加) |
| 充值/提现/账本/隔离逻辑 → rule | ❌ | 不碰 |
| 新增 / 改后台页面 | ✅ | 风控告警页、提现审核页按 `docs/operations.md`「后台页面的实机验收」实机 |
| 玩家侧口径 → 知识库 | ❌ | 玩家无感 |
| 新 npm 脚本 / 运维动作 / env | ❌ | 没有 |
| CHANGELOG | ❌(不归你)| 指挥官写 |

### 取证(master `01e9b93c`,2026-09-18,指挥官逐条核过)

```
$ grep -rn "riskFlag\.create\|raiseFlag({" src --include='*.ts' | grep -v "async function raiseFlag" | awk -F: '{print $1}' | sort | uniq -c
   1 src/lib/manualCredit.ts
  18 src/lib/risk.ts
   1 src/lib/unanchoredCredit.ts
   1 src/lib/withdrawals.ts

各直接写库处的 type:
src/lib/manualCredit.ts:134       → type: 'manual_credit'
src/lib/unanchoredCredit.ts:132   → type: UNANCHORED_CREDIT_FLAG
src/lib/withdrawals.ts:1005       → type: 'payout_transfer_contested'
src/lib/risk.ts:171(raiseFlag 本体)→ type: args.type
src/lib/risk.ts:311               → type: NEGATIVE_BALANCE_FLAG

$ grep -n "export const .*_FLAG = '" src/lib/*.ts
src/lib/negativeBalanceSpec.ts:14:export const NEGATIVE_BALANCE_FLAG = 'negative_balance';
src/lib/risk.ts:120:export const VOIDED_ROUND_CREDIT_FLAG = 'voided_round_credit';
src/lib/unanchoredCredit.ts:32:export const UNANCHORED_CREDIT_FLAG = 'unanchored_credit';

读中文名的地方:
src/lib/risk.ts:115-116     riskTypeLabel(type) → TYPE_LABEL[type] ?? type   (tenantDashboard.ts:230 首页待办在用)
src/lib/risk.ts:373         const label = TYPE_LABEL[type] ?? type            (站内信)
src/lib/risk.ts:975         `${TYPE_LABEL[r.type] ?? r.type} ${…}`            (摘要)
src/app/admin/risk/RiskClient.tsx:58-72   客户端副本 TYPE_LABEL;:196 类型列渲染
src/app/admin/withdrawals/WithdrawalsManager.tsx:68-72   RISK_TYPE_LABEL;:74-82 riskReasonText;:658 详情抽屉

守卫盲区:
test/riskTypeLabels.test.ts:38-45  raisedTypes() 只匹配 raiseFlag({ … type: '字面值' })
test/riskTypeLabels.test.ts:27-33  labelTable() 只解析 `^\s{2}([a-z_]+): '…'`,常量键 [X_FLAG] 解析不出
```

## 4. 完成判据

### 行为
- [ ] 登记表覆盖上面表格里全部 6 种 + 现有全部类型;每个键有非空中文名、没有两个键同名。
- [ ] 所有写 `RiskFlag.type` 的入口,写一个没登记的类型**编译不过**(在回报 ② 贴一次「故意写错 → `npm run typecheck` 红、点名那一行」的输出作证)。
- [ ] 风控告警页、提现审核页、首页待办、站内信、摘要五处都读登记表;两份客户端副本已删(`grep` 为空作证)。
- [ ] 库里有、表里没有的类型显示为人话兜底,不是裸代码。
- [ ] `test/clientBundleSafety.test.ts` 仍绿(登记表不许把服务端依赖带进浏览器包)。

### 守卫与证伪(**两个方向都要断**,报错点名被拆项,≥ 4 份)
- [ ] 登记表删掉一种正在被写的类型 → 编译不过或守卫红,点名那一种;
- [ ] 风控页或提现审核页改回自己抄一份表 → 红(钉「不许有第二份」);
- [ ] 登记表里加一个空中文名 / 两个键同名 → 红;
- [ ] **先证明测量工具是对的**:守卫若还扫源码,扫描面塌了(扫到 0 个写入口)要红,前置断言写下限不写等号;构造一个用常量传 type 的写入口 fixture 必须被认出来(这正是旧守卫瞎掉的形态)。
- [ ] 证伪在独立 worktree 做,每次各自 `cp` 新备份,恢复命令里不许出现 `git`,恢复后 `cmp`;核对每份报错文案点名了被拆的那一项(纪律 ②ᵉ);**退出码 127 / 75 的那一份不算数**(L-132)。

### 实机(后台两页)
- [ ] 另起 `betting_test` 实例(别的端口),自建租户造上面 6 种标记各一条 + 一条库里有表里没有的类型:风控告警页「类型」列全是中文、兜底那条是人话;提现审核页原因列与详情抽屉是中文。1350 与 1920 两档记各列实测列宽、`scroll.x` 与列宽之和、有无横滚、行高是否逐行一致(中文名比英文代码长,类型列可能放不下 —— 放不下就按 `.claude/rules/admin-design.md` 的档位调,不许截断成看不懂)。记进 `verify/t09/实机记录.md`。

### B 档
- [ ] 查过 `docs/change-map.md` 连带;合入清单六条逐条过,写进回报 ①;第 6 条「两套并存」写清:改完之后中文名只剩一份。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- [ ] `npm run typecheck` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减(先记开工基线;退休的旧用例要在回报里逐条说明);`npm run docs:check` → `EXIT=0`。

## 5. 文件触碰面

```
src/lib/(新登记表纯模块)· src/lib/risk.ts · src/lib/negativeBalanceSpec.ts · src/lib/unanchoredCredit.ts · src/lib/manualCredit.ts · src/lib/withdrawals.ts(只改 1005 附近那一处 type)· src/lib/tenantDashboard.ts(条件)
src/app/admin/risk/RiskClient.tsx · src/app/admin/withdrawals/WithdrawalsManager.tsx
test/riskTypeLabels.test.ts · test/(新守卫文件)· 与上述文件对应的既有单测(只为跟随改名)
docs/modules.md · docs/change-map.md
docs/campaigns/2026-09-15-三方游戏修复/verify/t09/
```
**只读参照**:`src/lib/riskEngine*.ts` 等风控判定代码、`.claude/rules/admin-design.md`。**不碰** `prisma/` · `docs/CHANGELOG.md` · `docs/product-architecture.md` · `docs/inventory/`(风控盘点文件属另一会话)· 玩家端 · 风控判定与阈值(需要改先停下问)。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- <§5 每个路径>`,主树有人在途就在回报里写明(隔离机制拒绝时改用逐文件 `cmp` 比对主树与 master,并注明是代理判断)。**另一会话正在盘点风控模块**,主树上 `src/lib/risk.ts` 等若出现在途改动,停下来写进回报,不要硬做。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查,在途的一份都不碰**,把要写的内容写进回报第 ④ 段。
- **只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;**`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径 —— 暂存区校验与提交写在同一条命令里。
- **后台**:读 `.claude/rules/admin-design.md`(列宽档位、`StatusTag` 与标签口径、一格元素数不随数据变);客户端组件不许引带 `server-only` 的模块。
- **隔离**:读 `.claude/rules/multi-tenant-isolation.md`;本单不加查询,若加,作用域写在查询点上。
- **worktree 环境**:没有 `.env` —— 用 runner 把主树 `.env` 读进进程环境再起实例(库名换 `betting_test`,不落盘不打印);测试一律经 `npm run` / `npm test`,裸调 `tsx` 退出码 127 = 没运行,不是红(L-132);串联命令每个检查后跟 `|| exit 1`(L-133)。
- **`betting_test` 的现场**:端口 **3201** 上是 PO 实机走查实例,租户 `po-walk` / `po-walk-bulk` 是 PO 走查的数据 —— 不许停那个实例、不许读写这两个租户、不许用 3201。另有别的会话在做六合彩压测。你的实机自建租户、跑完删;需要隔离时按 `CLAUDE.md` 安全红线,可以自建一次性库 `betting_test_t09`,跑完必删并回报删后回查。
- 守卫红了三不许(纪律 ②ᵈ):不许改判定 / 加豁免 / 改被扫内容的措辞让它绿。
- 不合并、不推、不动 master;不跑 `prisma generate` / `db push` / `npm run build`。

### 提交
```
T09 风控告警类型中文名收成一张登记表:写入口类型收窄、五处显示同源、删两份客户端副本、守卫改按写入口取数(风控盘点 #12)
```

## 7. 验收方式

- **指挥官按协议 §8.3 八条核**:合并验证目录里对合并提交跑 typecheck / 单测 / docs:check;证伪逐份 `EXIT=1` 且点名;`git show --stat` 不出 §5;实机记录有列宽 / 横滚 / 行高;第 4 节逐条对到实现上。
- 合入后指挥官把走查实例换成新代码,PO 在风控告警页复看那三行(D-298:不挡收口)。
- **回报固定五段、中文**:① 做了什么(文件级;登记表放哪、三个常量怎么收、两个新中文名、兜底文案、旧守卫退休理由;合入清单六条)② 物证(`EXIT=` · `# tests` 基线与终值 · 「写没登记的类型编译不过」的输出 · 证伪摘要 · 实机记录路径)③ 停下来的问题(没有写「无」)④ 未做的与原因 ⑤ 自曝(没有写「这轮没有」)。回报第一句声明档位(B)与理由。

# 【自动派单模式 · 指挥官追加,子代理必读】
- 你是指挥官 spawn 的执行子代理,在独立 worktree 里干活;主工作树与别人的分支一个字节都不碰。
- 遇到 CLAUDE.md 第 0 步「必须问」的五类(范围 / 归属 / 口径 / 与既有冲突 / 真金)—— **停下来**,
  把问题(选择题 + 你的推荐)和已完成的部分一起写进回报,**不许猜一个默认值往下做**。
  能从文档或先例推断的照旧自己定,回报里写「我选了 X,因为 Y」。
- 交付物在本 worktree 里**提交到当前分支**(只 add 自己动过的路径,禁 -A);**不合并、不推、不动 master**。
- **worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
  `node_modules` 是从主树软链过来的**共享**目录,`generate` 会把共享 Prisma 客户端改成你这个分支的形状;
  `db push` 会把你分支的 schema 推进**两个共享数据库**,别的子代理的 schema 当场作废。
  改了 `prisma/schema.prisma` 的任务:只改文件 + 写守卫,**不 push、不 generate**,在回报第 ① 段
  写明「schema 有改动,等指挥官合并后统一 push」。单测里需要新字段的类型时用 `as` 断言过渡并注明。
- **测试库**:E2E / 证伪只连 `betting_test`。要动平台级单例(供应商接入行、补计水位等),而共享库上有实机实例或别的会话在用时,可以自建一次性库 `betting_test_<任务号>`(`pg_dump --schema-only betting_test` 复制结构),**跑完必删**;回报第 ② 段写明建库、删库两条命令,以及删后 `select datname from pg_database` 的回查结果。
- **验证用 `npm run typecheck` / `npm test`,各占一次命令调用,不直接调 tsc / tsx**:两者过本机重活闸
  (同一时刻只跑一件,别的会话在跑就排队)。**退出码 75 = 排队超时、命令没有运行**,稍后重跑,不是红。
- 回报固定五段,少一段按未完成处理:
  ① 做了什么(文件级)· ② 物证(判据输出末行 EXIT= · 证伪留档路径,每份末行 EXIT=1)·
  ③ 停下来的问题(没有就明写「无」)· ④ 未做的与原因 · ⑤ 自曝(没有就明写「这轮没有」)。
  指挥官只核物证,不信自述。
