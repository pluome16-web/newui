# T17 · 资金类审计与业务同一事务、被拒与失败也记:审计写不进去,钱就不动

> 战役「风控与审计整改」批 1(资金入口与内控)**第一张**。派单模式:自动。档位 **C**(资金:改的是调额 / 人工入账 / 结算导入 / 解绑邮箱的落库与审计顺序)。受战役附加约束 3 管 —— 指挥官在提交上跑 typecheck,逐条复核证伪留档。
> **规格 = 已批 PRD**:`docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.7(PO 2026-09-19 批)。**本单不重新设计;PRD 与本单冲突时以 PRD 为准,冲突本身停下来报。** 盘点出处:`docs/inventory/audit-2026-09-18-风控与审计.md` #21。
> **排在批 1 最前**:后面 T11–T16 的新代码都要用本单交出的写入口。T18 与本单并行(触碰面见第 5 节,只在 `deposits.ts` 共享文件、不同函数)。

## 1. 背景

`writeAudit`(`src/lib/audit.ts:9-19`)固定用全局连接落库。资金类动作现在是「业务事务提交 → 之后再写审计」:业务成了、审计没落(写失败 / 进程死在两步之间)的窗口存在;更糟的是 `emailVerify.ts` 解绑邮箱那处审计还挂着 `.catch(() => {})`,写失败被直接吞掉。被拒与失败的尝试(超上限、状态不对、转审批)一律不留痕,事后只看得到成功的。

修法(PRD §3.7):`writeAudit` 收可选事务客户端;资金类动作一律在**业务同一事务内**写,审计写不进去 → 业务回滚;被拒与失败另写一条带原因的 `*.rejected` / `*.pending_approval`(事务外写,不影响拒绝本身)。

## 2. 范围 + 明确不做

### 做

1. **`writeAudit` 加可选事务客户端参数**(类型用 `Prisma.TransactionClient`)。不传 = 行为与今天完全一致(全仓现有 100 多处调用一处不改)。
2. **资金类动作改为事务内写**,逐处(改前先 `grep -n "writeAudit" <文件>` 核行号,以函数名定位):
   - **人工调额** `src/lib/adminAdjust.ts` 里 `writeAudit({ action: 'user.adjust' … })`(`:143` 附近):移进 `prisma.$transaction` 里,加钱 / 扣钱两条分支都在事务内、`!duplicated` 时写(幂等短路不写这条口径**不变**)。
   - **人工入账的四处出口**(`src/app/api/admin/deposits/[id]/route.ts`:`credit` · `reverse` · `sgpayRequery`;`src/lib/manualCredit.ts:115` 手工补记):入账 / 冲正函数(`src/lib/deposits.ts` 的 `creditFiatDeposit` · `confirmCryptoDeposit` · `creditCryptoTransfer` · `reverseDeposit`)各加**一个可选参数**(如 `audit?: AuditInput`,类型 = `writeAudit` 参数去掉 `tx`),由函数在**自己入账事务内、状态真的改变之后**写;自动路径(链上监听 / SGPay 回调 / SGPay 轮询 / mock 回调)不传,行为一字不变。幂等短路(`status === 'CREDITED'` 直接返回)不写。
   - **结算导入** `src/app/api/admin/settlements/route.ts`:**逐行**一条审计(建议动作名 `settlement.credit`,带批次 id · 行 id · reference · 金额币种 · 订单 id),写在该行入账事务内,不再只记批次。行循环的语义**本单不改**(一行抛错整个请求 500 的行为留给 T11 改);但循环中途抛错时,要在事务外补一条 `settlement.import.failed`(批次 id · 已入几行 · 出错的 reference · 原因),再照原样抛出 —— 今天中途抛错的话已入账的行没有任何批次审计。
   - **解绑邮箱** `src/lib/emailVerify.ts` 的 `unbindEmailByAgent`:审计移进它自己的 `$transaction`,**去掉 `.catch(() => {})`**(写失败 → 解绑回滚)。路由里那条 `user.email_unbind.note`(`src/app/api/admin/users/route.ts:188` 附近)一并收进同一事务(把核身说明作为参数传给 `unbindEmailByAgent`,两条审计行**动作名与 metadata 形状保持不变**,只是同事务)。`email.verified` / `email.changed`(玩家自助,`emailVerify.ts:234`)**不在本单**。
3. **被拒与失败也记**:上述几处动作被拒时(超单笔上限 · 原因为空 · 金额非法 / 为 0 · 预算不足 · 订单状态不对 · 哈希已补记 · 地址不属于本租户 · SGPay 侧状态不对 …)写一条 `<原动作>.rejected`,metadata 带**原因原文**与能定位动作的字段(用户 / 订单 / 金额);转审批时(`requireApproval` 返回 pending)写 `<原动作>.pending_approval`。**事务外写,写失败不许改变拒绝本身**(吞掉,与 `.catch(() => {})` 先例同形,回报里说明)。抽一个小 helper(如 `writeAuditBestEffort` / `writeRejectionAudit`)收口,别在每个调用点各写一遍 try/catch。
   - 「权限不足」这一种:`adminScope` 在拿到操作员身份**之前**就抛,若这一层拿不到操作员身份就**不硬造**;回报 ④ 写明「覆盖了哪几种拒绝、没覆盖哪几种、为什么」。
   - 先 `grep -n "approval\.\|audit" src/lib/approvals.ts` 看提交审批那一步是否已经写了审计;已经有且带得出「原动作 + 金额 + 原因」就在回报里写明、`*.pending_approval` 只补缺的那部分,不重复写两条。
4. **守卫**(新文件,如 `test/auditSameTx.test.ts`):登记「资金类审计动作」清单(至少含 `user.adjust` · `deposit.credit` · `deposit.reverse` · `deposit.sgpayRequery` · `deposit.manualCredit` · `settlement.credit` · `user.email_unbind` · `user.email_unbind.note`),断言每一处对应的 `writeAudit(` 调用**传了 `tx`**(或经入账函数的 `audit` 参数进事务),并断言被拒 / 转审批那几处**存在**。按「落点」逐条钉,不合并成「至少一处」(纪律 ②⁷);用 `regionFrom` 切片,锚点丢了要炸(纪律 ②ᵃ)。
5. **注入用例**:`audit.ts` 里加**仅测试用**的注入点(先例 `src/lib/lottery.ts:70` 的 `_setSettleBatchForTest`,名字带 `ForTest`),让指定动作的审计写入抛错;用例证明:**调额(加 / 扣各一)· 手工补记 · 法币确认到账 · 结算导入某行 · 解绑邮箱**在审计写失败时,业务整体回滚(余额不变 / 订单状态不变 / 邮箱仍在),并且抛出的是可读的错误而非静默。放进已有 E2E 脚本(二选一或分开:`scripts/e2e-deposit-credit.ts` 有补记 / 入账夹具;调额用 `scripts/e2e-admin-adjust*` 之类已有脚本,先 `ls scripts | grep -i "adjust\|audit"` 找)。

### 明确不做

- **不动记账形状**(`ADJUSTMENT` / 充值分录与今天一致)、不动幂等锚、不动上限判定、不新增权限 key、不动 schema(**不新增模型,不加字段**)。
- **不做**统一入口(T11)、哈希判重(T11)、实到金额(T11)、审批接线(T12–T14)。人工入账函数的**状态闸**与**行循环语义**本单不改。
- 提现放行 / 拒绝、资金保护、批量封禁今天已在事务内(`tx.auditLog.create`),**不改**。
- 不碰不在上面清单里的 100 多处 `writeAudit(` 调用(配置类、游戏类、租户类审计另有批次);不改 `writeAudit` 的返回值与 IP 自动取值逻辑(`currentRequestIp`,事务内同样要带上 IP)。
- 不建审计展示 / 中文名登记(批 3 T31)。

## 3. 交付物与取证

- `src/lib/audit.ts` · `src/lib/adminAdjust.ts` · `src/lib/manualCredit.ts` · `src/lib/deposits.ts`(**只动** `creditFiatDeposit` / `confirmCryptoDeposit` / `creditCryptoTransfer` / `reverseDeposit` 四个函数,不碰 `createDepositOrder` —— T18 在改它)· `src/lib/emailVerify.ts` · 三个路由(`deposits/[id]` · `settlements` · `users`)+ 手工补记路由 `deposits/manual-credit/route.ts` 与调额路由(`users/route.ts` 里 adjust 分支,若被拒 / 转审批在路由层)· 新守卫 · 注入用例(E2E)· `docs/flows.md`(充值人工入账 / 调额那几段各补一句「审计与业务同事务;被拒也记」)· 证伪留档 `docs/campaigns/2026-09-18-风控与审计整改/verify/t17/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema | ❌ | 不动 |
| 业务流程 → `docs/flows.md` | ✅ | 调额 / 人工入账 / 冲正 / 结算导入 / 解绑邮箱的审计顺序 |
| 新模块 → `docs/modules.md` | ✅(若新增文件) | 新增 `src/lib` 文件才需要;跑 `npm run docs:sync` |
| 功能状态 / 功能清单 / handover / 玩家口径 | ❌ | 无新功能、无运维动作、玩家不可见 |
| `.claude/rules/*` | ❌ | 规则文本由 T11 一并补(PO 过目) |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(master `1d06b0e6`,2026-09-19,指挥官核过;行号以函数名为准)

```
$ sed -n 9,30p src/lib/audit.ts                                   ← writeAudit 固定 prisma.auditLog.create,无 tx 参数
$ grep -n "writeAudit" src/lib/adminAdjust.ts src/lib/manualCredit.ts src/lib/emailVerify.ts "src/app/api/admin/deposits/[id]/route.ts" src/app/api/admin/settlements/route.ts src/app/api/admin/users/route.ts
   adminAdjust.ts:143(事务之后)· manualCredit.ts:115(creditCryptoTransfer 之后)· deposits/[id]/route.ts:65 / :86(入账 / 冲正之后)· settlements/route.ts:83(只记批次,循环之后)· emailVerify.ts:234(玩家自助,不在本单)/ :262(解绑,`.catch(() => {})`)· users/route.ts:188(解绑核身说明)
$ grep -n "\$transaction" src/lib/deposits.ts                     ← :512 confirmCryptoDeposit · :684 creditCryptoTransfer · :860 creditFiatDeposit · :976 reverseDeposit
$ grep -rn "creditFiatDeposit(\|confirmCryptoDeposit(\|creditCryptoTransfer(\|reverseDeposit(" src   ← 自动路径调用点:chainWatcher / depositRescan / sgpayCallback / sgpayPoll / payments 回调 —— 不传新参数
```

## 4. 完成判据

### 先证明测量工具是对的
- 新守卫与新断言**两个方向都要断**:拿掉修复必红 · 构造的正常样例必绿;fixture 用构造的数据。
- 回报给出新旧 `# tests` 总数并解释差值。

### 行为
1. 调额(加钱 / 扣钱各一条):注入「审计写失败」→ 余额不变、无 RewardGrant、无账本分录、错误可读;不注入 → 与今天一致(审计一条,`duplicated` 重放不写)。
2. 手工补记 · 法币「确认到账」· 冲正 · SGPay 反查:同上,审计写失败 → 订单状态与余额都不变。
3. 结算导入:每个入账行各一条 `settlement.credit`;某行审计写失败 → 该行回滚;循环中途抛错 → 事务外补一条 `settlement.import.failed`,已入账的行仍各有自己的审计。
4. 解绑邮箱:审计写失败 → 邮箱仍在、`emailVerifyToken` 未被作废;两条审计行(`user.email_unbind` · `.note`)动作名与 metadata 形状不变。
5. 被拒:调额超上限 / 原因为空 / 金额为 0、补记超上限 / 哈希已补记 / 原因为空、确认到账遇已入账 / 已冲正 / 已过期的单、SGPay 反查遇非 succeeded 或已入账 —— 各写一条 `*.rejected`,metadata 含原因原文;拒绝本身的返回(状态码与文案)与今天一致;被拒审计写失败不改变拒绝结果。
6. 转审批:审批闸开时调额 / 补记提交后有 `*.pending_approval`(或在回报里证明提交审批那一步已带同等信息)。
7. 自动路径一字不变:`scripts/e2e-deposit-credit.ts` · SGPay 相关 E2E · 既有 `test/adjustLimits.test.ts` · `test/fundsHardening.test.ts` 全绿(**不许删断言**,改锚只随形状改)。
8. 隔离守卫绿(`test/tenantScopeGuard.test.ts` · `test/rawSqlTenantGuard.test.ts`);记账形状不变(不产生新记账)。

### 证伪(≥ 6 份,各一份留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`,纪律 ②⁵)
- F1 调额审计改回「事务外」→ 守卫红 + 注入用例红
- F2 手工补记 / 入账函数去掉 `audit` 参数的落库 → 红
- F3 结算导入某行审计改回事务外(或改回只记批次)→ 红
- F4 解绑邮箱审计改回事务外 / 恢复 `.catch(() => {})` → 红
- F5 去掉调额超上限那一条 `*.rejected` → 红
- F6 把「被拒审计写失败要吞掉」改成会抛 → 红(证明拒绝本身没被改变)
- 每份核错误文案点名了被拆的那一项(纪律 ②ᵉ)。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;改动 / 新增的 E2E 在 `betting_test` 上跑一遍末行 `EXIT=0`。

## 5. 文件触碰面

- 写:`src/lib/audit.ts` · `src/lib/adminAdjust.ts` · `src/lib/manualCredit.ts` · `src/lib/deposits.ts`(四个入账 / 冲正函数)· `src/lib/emailVerify.ts` · `src/app/api/admin/deposits/[id]/route.ts` · `src/app/api/admin/deposits/manual-credit/route.ts` · `src/app/api/admin/settlements/route.ts` · `src/app/api/admin/users/route.ts` · `test/` 下新守卫与因形状变化而改锚的既有守卫 · 相关 E2E 脚本 · `docs/flows.md` · `docs/modules.md`(仅 `docs:sync`)· `docs/campaigns/2026-09-18-风控与审计整改/verify/t17/`
- **不碰**:`prisma/` · `src/lib/deposits.ts` 里 `createDepositOrder`(T18)· `src/app/api/wallet/deposit/route.ts` · `src/app/api/integrations/payments/`(T18)· `.env.example` · `docs/handover-deployment.md` · `.claude/rules/` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `docs/product-architecture.md` · `src/app/admin/` 下任何页面。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- 敏感目录 `src/lib/`(资金):先读 `src/lib/CLAUDE.md` 与 `.claude/rules/money-and-ledger.md`「人工调额」「账本自洽核对」两节。
- 业务拒绝用 `DomainError` 子类,不抛裸 `Error`;审计 / 告警文案不写 markdown(`test/noMarkdownLiterals.test.ts`)。
- **共享库**:`betting_test` 是共用的,造的租户 / 玩家 / 订单用完删掉,清理挂在「跑完」上;不许清空任何全局表(`test/e2eSharedDbScope.test.ts`)。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止。
- **守卫红了三不许一必须**(纪律 ②ᵈ):不许改判定 / 加豁免 / 改被扫内容措辞让它绿;先判红得对不对。
- **本单改的是既有守卫钉着的东西**(`test/fundsHardening.test.ts` · `test/adjustLimits.test.ts` · `test/accountSecurity.test.ts` 等若因审计位置变化而红):只许「随新形状改锚、断言意图不变」,并在回报 ② 逐条列出改了哪条、为什么红得对。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 8 条逐条对本单第 4 节(= PRD §4「审计同事务」「四种人工来源」两条的审计部分);附加约束 3:指挥官在合并提交上独立复跑 typecheck 与注入类 E2E,逐份 `tail` 证伪留档核点名。
- 批 1 关卡验收(G1)会把本单纳入资金类回看范围。
