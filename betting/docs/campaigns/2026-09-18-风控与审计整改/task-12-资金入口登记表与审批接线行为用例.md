# T12 · 资金入口登记表 + 审批接线行为用例:新加一个记账入口没登记就红,审批闸接没接上要真跑过才算

> 战役「风控与审计整改」批 1(资金入口与内控)第四张(T17 · T18 · T11 已合)。派单模式:自动。档位 **C**(守的是资金入口与审批闸;**本单只写测试 / 登记表 / 文档,不改 `src/` 产品代码**)。受战役附加约束 3 管 —— 指挥官在提交上跑 typecheck,逐条复核证伪留档。
> **规格 = 已批 PRD**:`docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.2(PO 2026-09-19 批)。**本单不重新设计;PRD 与本单冲突时以 PRD 为准,冲突本身停下来报。** 盘点出处:`docs/inventory/audit-2026-09-18-风控与审计.md` #11 #18。

## 1. 背景

平台里「钱怎么进出账户」的入口很多(下注派彩、充值、提现、人工调额、活动发放、三方钱包……),而每个入口该过哪几道闸(风控 / 上限 / 原因 / 审批 / 审计)**只活在各自的代码里、没有一张总表**。后果是新加一个入口时没人能一眼看出它该过哪些闸,漏一道也不会有任何信号 —— 三方钱包那一块已经有先例登记表(`test/providerLandings.ts` · `test/providerCreditSteps.ts`),其余入口没有。

同时,审批闸的「接线守卫」现在是**读源码文本**(`test/approvalWiring.test.ts` 第一条:扫路由文件里有没有 `requireApproval(` 与每个动作 key)—— 证明「那一行字在」,不证明「闸开着时钱真的没动、批准后才动」。T11 已把人工入账的提交点从路由搬进服务层入口,这条文本守卫已经靠「登记入口文件」勉强跟上;换成行为用例才是根治(纪律 ②ˣ ②⁗:grep 证明不了接线)。

PRD §3.2 定的修法:**登记表 + 双向守卫**(每个记账函数登记它必须过的闸;反向:凡直接记账的函数没登记就红),**审批接线改为走真实路由的行为用例**(每个审批动作各一条,闸开 / 关两态)。

## 2. 范围 + 明确不做

### 做(逐条对应 PRD §3.2)

1. **资金入口登记表** `test/fundsEntrances.ts`(纯数据,与 `providerLandings.ts` 同一理由放 `test/`,产品代码不读):
   - **粒度(写死)**:一行 = `src/` 里**直接调用 `postJournal(` 的一个导出函数**(`grep -rn "postJournal(" src` 今天 12 个文件 + `ledger.ts` 自身,共 37 处调用;`ledger.ts` 里的定义不算入口)。用 TypeScript 语法树(仓库已有先例:`test/tenantScopeGuard.test.ts` 用 AST 算「包住这一句的函数」)取「直接包住 `postJournal(` 调用的导出函数」,不要按行号 / 正则切。**注意非导出的内部函数**:调 `postJournal(` 的若是不导出的辅助函数,登记到**调用它的导出函数**那一行下面并写明(判据你定,写进登记表头部注释);不许因为它不导出就漏掉。
   - 每行写:**方向**(入 / 出 / 内部划转)· **金额从哪来**(人 / 链 / 通道 / 游戏结果 / 规则计算)· **每道闸各自表态**:闸的固定词表 = 下注风控 · 大额中奖 · 充值风控 · 提现风控 · 单笔上限 · 原因必填 · 审批闸 · 审计同事务。每道闸三选一:`{ needs: <层> }`(必须过,**写明闸长在哪一层**:`'self'` = 本函数内 · `{ caller: '<文件>#<函数>' }` = 某个调用方路由 / 服务)· `{ none: '<一句理由>' }`(这条入口不需要它,理由不许写「同上」「无」「不适用」这类空话,守卫会拒)· **`{ gap: '<缺口说明>' }`**(应该有而今天没有 —— 见下)。
   - **业务入口挂在它们最终调用的那个记账函数那一行下面**(链上扫描 · SGPay 验签回调 · 模拟回调 · 人工入账五种来源 · 人工调额 · 活动手动发放 · 提现争议退回 · 三方挂起局作废 · 自研 / 六合彩下注派彩 · 提现),在「闸长在哪一层」里写明是哪个路由 / 服务。**三方钱包那几个函数引用 `test/providerLandings.ts` / `test/providerCreditSteps.ts`,不重抄**(那两份已经按资金方向逐项登记)。
   - **`gap` 的规矩(这张表存在的意义就是把缺口摆出来)**:登记时如果发现某个入口「按理该过某道闸而今天代码里没有」,**不要修、不要假装有** —— 标 `gap` 写清缺什么,并在回报第 ③ / ④ 段**逐条列出**,由指挥官判「进 roadmap / 开新单 / 接受」。守卫对 `gap` 项不查函数体(没有可查的),但要求 `gap` 说明非空且回报里出现;`gap` 的条数写进登记表头部注释,方便下次核对。**你逐条对着代码核,不许凭印象填「必须过 X」** —— 表里写的每个 `needs` 都要被守卫 ① 真的查到。
2. **闸标记登记**(同一个文件里):每道闸对应一组**代码标记**(如「单笔上限」= `overAdjustLimit(` / `overManualCreditLimit(` / `overBetLimit(` 等;「审批闸」= `requireApproval(` / `submitManualDeposit(` 等;「审计同事务」= 带 `tx` 的 `writeAudit(` 或入账函数的 `audit` 参数……)。标记要**取自真实代码**,不是猜的;新闸要登记新标记。
3. **守卫**(新文件,如 `test/fundsEntrances.test.ts`),**两个方向**:
   - ① 正向:每个 `{ needs }` 表态,指定那一层(本函数体 / 调用方函数体)**剥注释后**真含该闸的标记;按**函数体切片**(用 AST 取函数范围,不用「文件里出现过」—— 纪律 ②ˣ / ②ᵃ:取不到片段要炸,不许返回空串继续跑);**每个 (入口, 闸) 一条断言**,不合并成「至少一处」(纪律 ②⁷)。
   - ② **反向**:`src/` 里直接调 `postJournal(` 的导出函数集合 **等于** 登记表的函数集合 —— 新加一个记账函数没登记即红并点名,判据与登记表无关;**扫描面下限 ≥ 30 处调用**(写下限不写等号);扫描面要含**未跟踪但未被忽略**的新文件(`test/scanFiles.ts`,纪律 ②ᶻ″)。
   - ③ 表本身的合法性:每个 `none` / `gap` 理由非空且不是空话词表里的词;每个 `caller` 指向的文件与函数真实存在(改名后豁免会静默扩大);每个闸词表内的闸都被每行表态(不许漏填)。
4. **审批接线改为行为用例**(新 E2E 脚本,如 `scripts/e2e-approval-wiring-http.ts`,先例 `scripts/e2e-audit-same-tx-http.ts` · `scripts/e2e-manual-deposit-http.ts`(T11)· `scripts/e2e-approvals.ts`):在 `betting_test` 上**走真实路由**(真发 HTTP,程序化签发操作员会话,自建租户 / 玩家 / 数据,用完删净),**审批注册表里每个动作各一组**(动作清单以 `src/lib/approvalSpec.ts` 的 `APPROVAL_ACTION_KEYS` 为准,当前六个:`withdrawal.approve` · `user.adjust` · `deposit.manualCredit` · `promo.activate` · `notification.broadcast` · `user.passwordReset`):
   - **闸开着**:提交后**业务效果没发生**(余额不动 / 提现状态不变 / 活动未启用 / 没有群发 / 密码未重置)且**审批单存在**、状态待批;
   - **批准**:走真实审批接口由另一名操作员批准 → 业务效果**按预期发生**(余额变化 / 提现放行 / 活动启用 / 群发出去 / 重置成功);
   - **闸关着**:同一提交点**直接生效**。
   - 每个动作三态都要有断言,**不许合成「至少一个动作过了」**(纪律 ②⁷);断言里要能点名是哪个动作哪一态。
   - `deposit.manualCredit` 与 `withdrawal.approve` 在 T11 / 既有 E2E 里已有部分覆盖:**可以复用夹具,但本脚本里仍要各自有完整三态**(别指望别的脚本替它证明)。
5. **覆盖清单守卫**(单测,进 `npm test`):新 E2E 脚本里声明「本脚本覆盖了哪些审批动作 key」(一个常量数组);单测断言它与 `APPROVAL_ACTION_KEYS` **集合相等** —— 将来 T13 / T14 / T15 / T16 新增审批动作没补行为用例,单测当场红(E2E 不进 `npm test`,所以要这条单测兜住「有没有人补」);并断言该脚本已登记进聚合器 `scripts/test-rewards.mjs`。
6. **`test/approvalWiring.test.ts` 改造**:PRD 写明「替掉第一条拼接文本 grep」—— 把 `注册表里每个动作都有提交点在调 requireApproval` 那一条**换成**第 5 条的覆盖清单守卫(并在注释里指向行为 E2E);**保留**「反向:每个 `requireApproval` 用的 key 都在注册表里」与文件里其余各条。`SUBMIT_SITES_IN_LIB`(T11 为入口文件加的显式登记)若因此不再需要,按「守卫退休条款」判 —— **判据 ①/② 之外不许删**,拿不准就留着并在回报里问。**不碰**钉六合彩作废的 `:181` 那条(T15 的事)。
7. **文档**:`docs/change-map.md` 加一行「新增记账入口 → 登记 `test/fundsEntrances.ts`(每道闸表态)」(Doc Maintenance 表:改了「加功能要动哪几层」的约定 → change-map);`docs/flows.md` 不动。

### 明确不做

- **不改 `src/` 任何产品代码**、不改 schema、不新增权限 / 配置项。登记时发现的缺口只登记 + 上报,**不许顺手补闸**(补闸是产品决定,可能进 T13 / roadmap)。
- 不做放松管控(T13)、审批语义(T14:按动作的批准权限、执行前重核、终态留痕)、六合彩作废并入(T15)、解绑邮箱(T16)。审批接线行为用例只验「闸开 / 批准 / 闸关」三态,**不验** T14 才加的新语义。
- 不重写 `providerLandings.ts` / `providerCreditSteps.ts`(只引用)。
- 不新增页面、不动 `fly.toml`、不动 `.claude/rules/`(规则文本本单不改)。

## 3. 交付物与取证

- `test/fundsEntrances.ts` · `test/fundsEntrances.test.ts` · 新 E2E `scripts/e2e-approval-wiring-http.ts`(名字你定)+ 聚合器 / 库址档位 / 清理登记(`scripts/test-rewards.mjs` · `scripts/dbScriptScopes.ts`)· 覆盖清单守卫(可放在 `fundsEntrances.test.ts` 或 `approvalWiring.test.ts`)· `test/approvalWiring.test.ts`(第一条换掉)· `docs/change-map.md` · 证伪留档 `docs/campaigns/2026-09-18-风控与审计整改/verify/t12/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema / 业务流程 / 功能状态 / 功能清单 / handover | ❌ | 只加测试与登记表,无产品行为变化 |
| 新模块 → `docs/modules.md` | ❌ | 只在 `test/` 与 `scripts/` 下新增,不进 modules 清单(跑一次 `npm run docs:check` 确认) |
| 「加功能要动哪几层」约定 → `docs/change-map.md` | ✅ | 见做 7 |
| `.claude/rules/*` | ❌ | 不改规则文本 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(master `ffda2467`,2026-09-19,指挥官核过;行号以函数名为准)

```
$ grep -rn "postJournal(" src --include='*.ts' | cut -d: -f1 | sort | uniq -c   ← src/games/engine.ts 2 · integrations/cryptogame/wallet.ts 3 · integrations/elitehubz/wallet.ts 7 · lib: adminAdjust 1 · bonus 4 · cryptogameRecon 1 · deposits 4 · lottery 6 · pendingRounds 1 · referrals 1 · rewards 2 · withdrawals 4(+ ledger.ts 自身定义)= 37 处(不含 ledger.ts)
$ grep -n "APPROVAL_ACTION_KEYS\|key: '" src/lib/approvalSpec.ts | head -12        ← 六个动作 key
$ sed -n 30,60p test/approvalWiring.test.ts                                         ← 第一条(注册表 → 提交点文本 grep)与 T11 加的 SUBMIT_SITES_IN_LIB
$ sed -n 1,60p test/providerLandings.ts                                             ← 登记表写法与「none 必须一句话理由」先例
$ grep -n "^export\|^  {" test/providerCreditSteps.ts | head -20                    ← 三方钱包按资金方向逐项登记的先例
$ grep -rn "scanFiles\|listSourceFiles" test/*.ts | head -3                        ← 扫描面含未跟踪文件的共用取数
$ ls scripts/e2e-audit-same-tx-http.ts scripts/e2e-manual-deposit-http.ts           ← 真实路由 E2E 的夹具先例(程序化会话、自建租户、runE2E 清理)
```

## 4. 完成判据(= PRD §4「资金入口登记表 · 审批接线行为用例」两条 + §3.2)

### 先证明测量工具是对的
- 新守卫与新断言**两个方向都要断**:拿掉修复必红 · 构造的正常样例必绿;fixture 用构造的数据(登记表合法性、AST 取入口、闸标记匹配各用一份构造的源码文本单测,不依赖仓库现状)。
- 回报给出新旧 `# tests` 总数(基线 6658)并解释差值。
- 行为用例**走真实路由**(HTTP),不是纯函数替身、不是 grep 源码。

### 行为
1. 登记表覆盖**今天所有**直接调 `postJournal(` 的导出函数(反向守卫集合相等、下限 ≥ 30 处调用);三方钱包行引用两份先例表不重抄;每一行每道闸都有表态。
2. 正向守卫:每个 `needs` 表态都被真的查到(按函数体切片、剥注释);每个 (入口, 闸) 独立一条断言。
3. 发现的 `gap` 全部列进回报(没有就明写「无」);表头注释写明 `gap` 条数。
4. 审批行为用例:六个动作 × 三态(闸开:效果未发生 + 审批单在 · 批准:效果发生 · 闸关:直接生效)共 18 组以上断言,标签点名动作与态。
5. 覆盖清单单测:E2E 声明的动作集合 = `APPROVAL_ACTION_KEYS`;新脚本已登记聚合器;`approvalWiring.test.ts` 第一条已换、其余各条原样在(改锚的逐条列在回报 ②)。
6. `test/tenantScopeGuard.test.ts` · `test/rawSqlTenantGuard.test.ts` · `test/e2eSharedDbScope.test.ts` · `test/regressionCoverage.test.ts` 绿(新 E2E 要登记进库址档位表与清理登记表、并被聚合器引用);不改 `src/`,记账形状不变。

### 证伪(≥ 12 份,各一份留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`,纪律 ②⁵;**证伪一律顺序跑**)
- **登记表守卫**:F1 删掉某个登记入口应过的闸调用(如调额里的上限判定)→ 正向红并点名入口与闸 · F2 新增一个未登记的、直接调 `postJournal(` 的导出函数 → 反向红并点名 · F3 从登记表删掉一行 → 反向红 · F4 把某 `none` 理由改成「同上」→ 合法性红 · F5 把某个 `caller` 指到不存在的函数 → 合法性红 · F6 让某行漏填一道闸的表态 → 合法性红。
- **审批行为用例(每个动作拆它提交点的 `requireApproval` / 入口调用,E2E 红)**:F7 `user.adjust` · F8 `deposit.manualCredit` · F9 `withdrawal.approve` · F10 `promo.activate` · F11 `notification.broadcast` · F12 `user.passwordReset`,各一份(共 6 份),**核错误文案点名了动作与「闸开时效果已发生」**。
- **覆盖清单守卫**:F13 从 E2E 声明数组里删一个动作 → 单测红并点名。
- 每份核错误文案点名了被拆的那一项(纪律 ②ᵉ);「没走到那一行」不算证伪(纪律 ②‴),不红时先问用例走到了吗、初始状态下走到与不走到结果一样吗。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;新 E2E 在 `betting_test` 上跑一遍末行 `EXIT=0`(起 `next dev` 用自己的端口,用完杀掉并删自己的 `.next`)。

## 5. 文件触碰面

- 写:`test/fundsEntrances.ts`(新)· `test/fundsEntrances.test.ts`(新)· `test/approvalWiring.test.ts`(仅第一条与由它派生的登记)· `scripts/e2e-approval-wiring-http.ts`(新)· `scripts/test-rewards.mjs` · `scripts/dbScriptScopes.ts` · `docs/change-map.md`(仅一行)· `docs/campaigns/2026-09-18-风控与审计整改/verify/t12/`
- **不碰**:`src/` 下任何文件 · `prisma/` · `.claude/rules/` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `docs/flows.md` · `test/providerLandings.ts` / `test/providerCreditSteps.ts`(只读引用)· 六合彩作废那条 `:181` 守卫。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- 敏感目录先读:`src/lib/CLAUDE.md`(资金)与 `.claude/rules/money-and-ledger.md`(含新加的「人工入账」一节)· `.claude/rules/change-discipline.md` 二、三节里关于守卫的几条(②ˣ 纯函数喂真数据 · ②ᵃ 切片取不到要炸 · ②⁷ 每处一条 · ②‴ 走到那一行 · ②ᶻ″ 扫描面含未跟踪文件)。
- 业务拒绝用 `DomainError` 子类(本单不改产品代码,但测试夹具里抛错也别用裸 `Error` 进被扫的 `src/`)。
- **共享库**:`betting_test` 是共用的,造的租户 / 玩家 / 提现 / 审批单 / 活动用完删掉,清理挂在「跑完」上(不是「跑绿」上);不许清空任何全局表(`test/e2eSharedDbScope.test.ts`);起实例用自己的端口,别用 3000;`PLATFORM_ADMIN_HOST=` 置空。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止。
- **守卫红了三不许一必须**(纪律 ②ᵈ):不许改判定 / 加豁免 / 改被扫内容措辞让它绿。**本单会让既有守卫红**(`approvalWiring` 第一条被换)—— 只许按 PRD 写明的方式换,回报 ② 逐条列出。
- 回报第 ③ 段有**范围 / 口径 / 与既有冲突 / 真金**类问题:选择题 + 你的推荐,不自己猜。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 8 条逐条对本单第 4 节;附加约束 3:指挥官在合并提交上独立复跑 typecheck 与新 E2E,逐份 `tail` 证伪留档核点名;**`gap` 清单由指挥官逐条判并报 PO**。
- 批 1 关卡验收(G1)会把本单纳入资金类回看范围。
