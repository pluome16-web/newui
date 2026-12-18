# T19 · 补齐三处「原因必填」与四处「审计同事务」,清掉两个无人引用的死函数:把 T12 登记出的可补缺口关上

> 战役「风控与审计整改」批 1 追加单(PO 2026-09-19 答 Q9 = A,台账 D-338)。派单模式:自动。档位 **C**(资金:六合彩整期冲正 · 出款标记失败退款 · 撤销奖金 · 活动手动发放 · 三方挂起局作废 —— 都是动钱的人工动作)。受战役附加约束 3 管 —— 指挥官在提交上跑 typecheck,逐条复核证伪留档。
> **规格**:PO 批的 Q9 = A(`plan.md` §1b Q9)+ T12 登记表 `test/fundsEntrances.ts` 里对应的 `gap` 说明(那几行的原文就是缺口定义)。**这是 T17(`bc351a53`)同一类的机械延伸**:T17 已给 `writeAudit` 加了事务客户端参数、给入账函数加了 `audit` 参数、抽了 `writeRejectionAudit` / `writePendingApprovalAudit`;**本单在这些之上做,不许另起一套**。

## 1. 背景

T12 对着代码把 43 个记账入口逐个登记,发现有 13 处「按理该有某道闸而今天没有」,PO 判:本单补其中 7 处(3 处原因必填 · 4 处审计同事务),另两处接受、四处进 roadmap 或随 T15:

| # | 入口 | 缺什么 | 本单 |
|---|---|---|---|
| 1 | 六合彩整期冲正 `reverseSettledDraw`(`src/lib/lottery.ts`;路由 `src/app/api/admin/lottery/draws/[id]/route.ts` 的 `reverse`)| **原因必填**:函数只收 `(tenantId, drawId)`,路由也不要原因;这是回收整期派彩的动作 | ✅ 补 |
| 2 | 同上 | **审计同事务**:`lottery.reverse` 审计在路由里、冲正事务之外写 | ✅ 补 |
| 3 | 出款「标记打款失败」`failPayout`(`src/lib/withdrawals.ts`;路由 `src/app/api/admin/withdrawals/route.ts` 末尾 `payout-fail` 分支)| **原因必填**:路由 `reason ?? '运营标记打款失败'` 给了默认原因,空着照样退款(出款监听自动路径本来就有固定原因,只有人工那条口子空)| ✅ 补 |
| 4 | 撤销奖金 `cancelGrant`(`src/lib/bonus.ts`;路由 `src/app/api/admin/bonus-grants/[id]/route.ts`)| **原因必填**:`cancelGrant(tenantId, grantId)` 不收原因 | ✅ 补 |
| 5 | 同上 | **审计同事务**:`bonus.cancel` 审计在路由里、没收事务之外写 | ✅ 补 |
| 6 | 活动手动发放(路由 `src/app/api/admin/promo-rules/[id]/grant/route.ts`,服务 `grantByRuleInvocation`)| **审计同事务**:`promo_rule.invoke_grant` 审计在路由里、发放事务之外写 | ✅ 补 |
| 7 | 三方挂起局作废 `voidPendingRound`(`src/lib/pendingRounds.ts`;路由 `src/app/api/admin/provider-settlement/pending/route.ts`)| **审计同事务**:`provider.pending.void`(`tenantId=null`,平台域)审计在路由里、退款事务之外写 | ✅ 补 |
| — | 六合彩 `voidDraw`(封盘后作废)审计在事务外 | | ❌ **不做**,随 T15(作废并入审批引擎,执行器写业务审计)|
| — | 充值冲正 `reverseDeposit` 无单笔上限 | 金额固定等于原入账额,不会「多打一个 0」| **接受**(PO)→ 登记表改 `none` |
| — | 平台侧挂起局作废无第二人闸 | 08-02 PO 定「平台不代批」| **接受**(PO)→ 登记表改 `none` |
| — | 六合彩派彩不报「大额中奖」· 整期冲正与充值冲正进审批闸 | | ❌ **不做**,进 roadmap(本单加两行)|

另:全仓无人引用、却直接写账本的两个死函数 `src/lib/bonus.ts` 的 `grantBonusInTx` / `grantLockedBonusInTx`(T12 登记为 `unreachable`)—— PO 同意删。

## 2. 范围 + 明确不做

### 做

1. **三处「原因必填」**(服务端校验非空,含纯空白 —— 与调额同一条:只在前端拦等于没拦,事后追责唯一能问的就是它):
   - `reverseSettledDraw` 收 `reason` 参数;空 → 抛 `DomainError` 子类;原因进审计 metadata(**不改账本分录形状与幂等锚**)。路由 `reverse` 分支要求 `reason`(zod `.trim().min(1)`,先例 `voidRequest` 分支同一路由里已有 `reason`),缺则返回 400 并说出「整期冲正必须填原因」。
   - `failPayout` 的**人工入口**:路由 `payout-fail` 分支去掉 `?? '运营标记打款失败'` 默认,原因缺失 / 空白 → 400 并说明;**出款监听自动路径**(`src/integrations/payoutWatcher.ts`)传自己的固定原因,**不改**。
   - `cancelGrant(tenantId, grantId, …)` 收 `reason`(与 `actorLabel`);空 → 拒绝。顺带把该函数里两处**裸 `throw new Error('未找到奖金记录' / '该奖金已结算,无法取消')`** 改成 `DomainError` 子类(裸 `Error` 会被接口层当成 500,这两句是运营该看到的业务拒绝;先例 `src/lib/domainError.ts`)。数同类:`grep -n "cancelGrant(" -r src scripts test` 每个调用点逐个判(定时任务 / 其它服务的调用不是人工动作的,别误伤)。
2. **前端三处入口**(服务端要原因,界面就必须有地方填 —— `test/inventoryFixes.test.ts` 那类守卫的判据):
   - 六合彩开奖管理页整期冲正:`src/app/admin/lottery-draws/LotteryDrawsClient.tsx`(`can('reverse')` 那一段,现在是 `Popconfirm`)→ 改成 **Modal 二次确认 + 关键数字回显 + 原因必填**(后台规范:动钱 / 不可逆用 Modal,`.claude/rules/admin-design.md`「弹层选型决策表」;调整余额弹窗是正面样板)。回显至少包括期号与「将回收派彩、退回本金」这类后果的一句话;原因为空时确认键置灰且**悬停说明为什么**(`DisabledWithReason` 先例 `LotteryClient.tsx`)。
   - 提现审核页「标记打款失败」:`src/app/admin/withdrawals/WithdrawalsManager.tsx:554` 附近(`Popconfirm`)→ 同样 Modal + 原因必填;注意该页同一处还有「退回余额」的另一个 `Popconfirm`(`:571`,存疑单出口),**先读清两者区别,只改「标记打款失败」这一个**(存疑退回本来就有 `reason`,不在本单)。
   - 奖金记录页撤销奖金:`src/app/admin/promo-rules/BonusGrants.tsx` → 同样 Modal + 原因必填。
   - 弹窗内表单回填走 `useIsomorphicLayoutEffect`(`test/adminFormRefill.test.ts`);每个新输入框有 placeholder 与必填提示;成功 toast 讲结果,失败透出后端原因。
3. **四处「审计同事务」**(先读 T17 的做法:`writeAudit({ …, tx })` 与入账函数的 `audit` 参数;**审计写不进去 → 业务整体回滚**;幂等短路 / 没发生状态变化不写):
   - `reverseSettledDraw`:审计写在**标志「整期冲正已生效」的那个状态翻转所在的事务里**(先读函数结构:冲正若跨多个事务 —— 例如分批 —— 以状态翻转那一个为准,并在回报写明「审计跟着哪个事务、为什么」;**不许为此改冲正的事务切分**)。路由里那条 `lottery.reverse` 审计删掉(移进服务层,直接点与将来任何入口共用),动作名与 metadata 形状保持(`reversedBets` · `usersAffected` 等 + 新增 `reason`)。
   - `cancelGrant`:`bonus.cancel` 审计进 `forfeitGrantInTx` 所在事务(只给人工撤销用,过期没收 `expireUserBonuses` / `expireDueBonuses` 不写这条),路由里那条删掉。
   - 活动手动发放:`promo_rule.invoke_grant` 审计进发放事务(读 `grantByRuleInvocation` 的事务结构,用 T17 的 `audit` 参数思路;发放幂等短路不写)。
   - `voidPendingRound`:`provider.pending.void` 审计(`tenantId: null`,被作废租户写 metadata,现有口径不变)进退款事务。
   - **被拒也记**:这四处 + 三处原因必填的业务拒绝(原因为空 · 状态不对 · 找不到 …)写 `*.rejected` 留痕(`writeRejectionAudit`,事务外尽力而为、不改变拒绝本身),与 T17 同口径。
4. **删两个死函数**:`bonus.ts` 的 `grantBonusInTx` · `grantLockedBonusInTx`。先 `grep -rn "grantBonusInTx\|grantLockedBonusInTx" src scripts test docs` 再 `git log -S` 确认确无引用(T12 已核 `src/` 与 `scripts/`;`docs/flows.md`(`:635` `:737` `:760` 附近)、`src/lib/rewards.ts:232`、`vipRewards.ts:27`、`promoSweepExecutor.ts:37` 的注释里还在提这两个名字)—— **「删机制要 grep 它的名字」**:文档 / 注释里把它们当 chokepoint 写的地方按现状改写(现在的 chokepoint 是 `rewards.ts` 的 `runGrant`,先读清再写),别留悬空引用;`test/fundsEntrances.ts` 里它们的两行随之删除。
5. **T12 登记表对应改动**(`test/fundsEntrances.ts`):
   - 上面 7 处 `gap` → 改成 `needs`(写明闸长在哪一层),守卫正向断言要能查到;
   - 充值冲正无上限 · 平台挂起局作废无第二人闸 → 改成 `none`,理由一句话写明「PO 2026-09-19 接受(D-338):金额固定等于原入账额 / 08-02 PO 定平台不代批」;
   - `GAP_COUNT` 由 13 改为 **4**(剩:六合彩大额中奖 · 六合彩 `voidDraw` 审计事务外(T15)· 整期冲正无审批闸 · 充值冲正无审批闸),头部注释同步;这四条的 `gap` 说明文字保持准确(整期冲正那条不再提「无原因」)。
6. **`test/auditSameTx.test.ts` 与 `scripts/e2e-audit-same-tx*.ts`(T17 的守卫与 E2E)扩到本单的四个动作**:登记 `lottery.reverse` · `bonus.cancel` · `promo_rule.invoke_grant` · `provider.pending.void` 为「资金类审计动作」,断言写入点传 `tx`(或经 `audit` 参数进事务);注入用例证明「审计写失败 → 冲正 / 撤销 / 发放 / 作废整体回滚」(先例 `_setAuditFailureForTest`)。三处原因必填各一条行为用例(走真实路由:空原因 → 400 + 文案 + 业务没发生 + 有 `.rejected`;有原因 → 成功 + 审计含原因)。
7. **roadmap 两行**(`docs/roadmap.md` 任务池,各带来源 PO 2026-09-19 Q9 = A / D-338):① 「六合彩派彩不报『大额中奖』(口径待定:按单注还是整期;与六合彩线协调)」;② 「整期冲正与充值冲正进审批闸(会改审批语义,PRD 批 1 未收)」。只加这两行。

### 明确不做

- **不做**六合彩 `voidDraw`(T15)、大额中奖、冲正进审批闸(roadmap)、充值冲正上限、平台挂起局作废第二人闸。
- **不改**记账形状与幂等锚、不改冲正 / 撤销 / 发放 / 作废的业务判定与事务切分、不新增权限 key、不动 schema、不新增页面。
- **不改**出款监听(`payoutWatcher.ts`)与存疑单三个出口(`refundDisputedPayout` 等);不改 `expireUserBonuses` / `expireDueBonuses` 的行为。
- 不碰六合彩的结算 / 开奖 / 建期逻辑:**另有一位指挥官(「六合彩结算吞吐与可续跑」战役)在改 `src/lib/lottery.ts` 的结算函数**,你只改 `reverseSettledDraw` 与该路由的 `reverse` 分支;合并冲突由指挥官处理,你不要顺手整理 `lottery.ts` 里别的东西。
- 不改审批引擎 / 审批页(T13b、T14)。

## 3. 交付物与取证

- `src/lib/lottery.ts`(仅 `reverseSettledDraw`)· `src/app/api/admin/lottery/draws/[id]/route.ts`(仅 `reverse` 分支)· `src/lib/withdrawals.ts`(仅必要处,多数在路由)· `src/app/api/admin/withdrawals/route.ts`(仅 `payout-fail` 分支)· `src/lib/bonus.ts`(`cancelGrant` + 删两个死函数)· `src/app/api/admin/bonus-grants/[id]/route.ts` · `src/lib/promo*.ts` 里 `grantByRuleInvocation` 所在文件(仅审计进事务)· `src/app/api/admin/promo-rules/[id]/grant/route.ts` · `src/lib/pendingRounds.ts` · `src/app/api/admin/provider-settlement/pending/route.ts` · 三个后台页面文件 · `test/fundsEntrances.ts` · `test/auditSameTx.test.ts` · E2E · 文档 · 证伪留档 `docs/campaigns/2026-09-18-风控与审计整改/verify/t19/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema | ❌ | 不动 |
| 业务流程 → `docs/flows.md` | ✅ | 六合彩整期冲正 / 出款失败 / 奖金撤销 / 活动手动发放 / 挂起局作废各补一句「审计同事务、原因必填」;死函数的 chokepoint 文字按现状改写 |
| 新模块 → `docs/modules.md` | ❌ | 无新文件则不动(跑 `docs:check` 确认) |
| 功能状态 / 功能清单 / handover / 玩家口径 | ❌ | 无新功能、无运维动作、玩家不可见 |
| `docs/roadmap.md` | ✅ | 只加做 7 那两行 |
| `.claude/rules/*` | ❌ | 不改规则文本 |
| 后台页面 → `docs/operations.md`「后台页面的实机验收」 | ✅ 照做 | 三个弹窗页,见第 4 节 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(master `5253b739`,2026-09-19,指挥官核过;行号以函数名为准)

```
$ grep -n "gap(" test/fundsEntrances.ts | cut -c1-200            ← 13 条 gap 原文;本单认领 :281 :283(整期冲正)· :423(failPayout)· :478(活动发放)· :531 :533(cancelGrant)· :562(挂起局作废审计);:364 :561 改 none;:259 :272 :282 :366 留
$ sed -n 1216,1225p src/lib/lottery.ts                           ← reverseSettledDraw(tenantId, drawId):无原因参数
$ sed -n 94,99p "src/app/api/admin/lottery/draws/[id]/route.ts"  ← reverse 分支:调服务后在路由里写 lottery.reverse
$ sed -n 121,123p src/app/api/admin/withdrawals/route.ts         ← reason ?? '运营标记打款失败'
$ sed -n 503,510p src/lib/bonus.ts                               ← cancelGrant:裸 Error ×2;无原因参数
$ cat "src/app/api/admin/bonus-grants/[id]/route.ts"             ← 调 cancelGrant 后在路由写 bonus.cancel
$ sed -n 26,34p "src/app/api/admin/promo-rules/[id]/grant/route.ts"  ← 发放后在路由写 promo_rule.invoke_grant
$ sed -n 75,95p src/app/api/admin/provider-settlement/pending/route.ts   ← 作废后在路由写 provider.pending.void(tenantId null)
$ grep -rn "grantBonusInTx\|grantLockedBonusInTx" src scripts test docs | cut -c1-120  ← 定义 2 处 + 注释 / 文档若干 + fundsEntrances 两行
```

## 4. 完成判据

### 先证明测量工具是对的
- 新守卫与新断言**两个方向都要断**:拿掉修复必红 · 构造的正常样例必绿;fixture 用构造的数据。
- 回报给出新旧 `# tests` 总数(基线 6744)并解释差值。
- 行为用例**走真实路由**(HTTP,`betting_test` 自建租户 / 玩家 / 期次 / 提现 / 奖金,用完删净;先例 `scripts/e2e-audit-same-tx-http.ts` · `scripts/e2e-manual-deposit-http.ts`)。

### 行为
1. **原因必填 ×3**:整期冲正 / 标记打款失败 / 撤销奖金,空 / 纯空白原因 → 400 + 说得出「必须填原因」的文案 + 业务未发生(期次仍 SETTLED / 提现单未退款 / 奖金仍 ACTIVE)+ 一条 `*.rejected` 留痕;有原因 → 成功、审计 metadata 含原因原文。
2. **审计同事务 ×4**:注入审计写失败 → 整期冲正回滚(期次仍 SETTLED、玩家余额不动、无冲正分录)· 撤销奖金回滚(奖金仍 ACTIVE、锁定余额不动)· 活动手动发放回滚(无 `RewardGrant`、余额不动)· 挂起局作废回滚(局仍挂起、玩家余额不动);不注入时审计恰一条(幂等重放不多写)。
3. **出款监听自动路径不变**(`payoutWatcher` 传自己的固定原因;既有 E2E 全绿)。`expireUserBonuses` / `expireDueBonuses` 不写 `bonus.cancel`。
4. **裸 `Error` 清掉**:`cancelGrant` 两句现在是业务拒绝(400 而非 500,`test/` 里按 `DomainError` 断言)。
5. **死函数已删**:`grep` 两个名字在 `src/ scripts/ test/` 里零命中;`docs/` 与注释里没有悬空引用(有的按现状改写);`test/fundsEntrances.ts` 两行已删且反向守卫绿。
6. **登记表**:7 处 `gap` 已转 `needs` 且正向守卫查得到;两处转 `none` 带理由;`GAP_COUNT = 4`,头部注释同步;`test/fundsEntrances.test.ts` 全绿(**不许为让它绿改判定**,纪律 ②ᵈ)。
7. **自动路径与记账形状不变**:记账分录形状不变;`e2e-audit-same-tx` · `e2e-audit-same-tx-http` · `e2e-approval-wiring-http` · 六合彩冲正既有 E2E(`grep -ln "reverseSettledDraw" scripts`)· 提现出款既有 E2E 全绿;隔离守卫(`test/tenantScopeGuard.test.ts` · `test/rawSqlTenantGuard.test.ts`)绿。

### 实机(后台页,三处都要;在你自己的实例上用 `betting_test` 数据)
- **六合彩开奖管理页**(`/admin/lottery-draws`)整期冲正弹窗 · **提现审核页**(`/admin/withdrawals`)标记打款失败弹窗 · **奖金记录页**(`/admin/promo-rules` 里的奖金记录)撤销奖金弹窗:回显、原因为空时确认键置灰并悬停说明、提交后列表刷新与 toast。
- 每页 **1350 与 1920 两种宽度**各记一份:各列实测宽度、`scroll.x` 数值、行高是否逐行一致(admin-design 判据数字);弹窗在两种宽度下不溢出;控制台零报错(属性类水合告警只有 `next dev` 才打印,在 `next dev` 上看,见 `docs/operations.md`「后台页面的实机验收」末尾勘误表)。截图或 DOM 证据路径写进回报 ②。

### 证伪(≥ 12 份,各一份留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`,纪律 ②⁵;**证伪一律顺序跑**)
- F1 整期冲正原因校验拿掉 · F2 标记打款失败路由恢复默认原因 · F3 撤销奖金原因校验拿掉(三处原因必填各一份)
- F4 整期冲正审计改回路由里事务外 · F5 撤销奖金审计改回事务外 · F6 活动手动发放审计改回事务外 · F7 挂起局作废审计改回事务外(四处同事务各一份,E2E 注入用例与 `auditSameTx` 守卫都要红)
- F8 拿掉某处 `.rejected` 留痕 · F9 让被拒审计写失败改为会抛(拒绝本身被改变)· F10 `cancelGrant` 恢复裸 `Error` → 红
- F11 恢复一个死函数的引用 / 定义 → `fundsEntrances` 反向或 grep 守卫红 · F12 把一个 `needs` 表态对应的闸从函数里拿掉 → `fundsEntrances` 正向红并点名 · F13 `GAP_COUNT` 与实际条数不一致 → 红。
- 每份核错误文案点名了被拆的那一项(纪律 ②ᵉ);「没走到那一行」不算证伪(纪律 ②‴ · ②⁶),不红时先问用例走到了吗、初始状态下走到与不走到结果一样吗。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;新 / 改动的 E2E 在 `betting_test` 上跑一遍末行 `EXIT=0`(起 `next dev` 用自己的端口,用完杀掉并删自己的 `.next`)。

## 5. 文件触碰面

- 写:见第 3 节交付物 · `test/` 下新 / 改守卫与因形状改锚的既有守卫(`fundsHardening` / `inventoryFixes` 等若钉着旧形状,只改锚、意图不变,回报 ② 逐条列出)· E2E 脚本 + 聚合器 / 库址档位 / 清理登记(`scripts/test-rewards.mjs` · `scripts/dbScriptScopes.ts`)· `docs/flows.md` · `docs/roadmap.md`(仅两行)· `docs/modules.md`(仅 `docs:sync`,若有)· `docs/campaigns/2026-09-18-风控与审计整改/verify/t19/`
- **不碰**:`src/lib/approvals*.ts` · `src/lib/approvalSpec.ts` · `src/lib/configAudit.ts` · `src/app/admin/approvals/` · `src/lib/lottery.ts` 里 `reverseSettledDraw` 以外的任何函数 · `src/lib/custody.ts` · `src/integrations/payoutWatcher.ts` · `prisma/` · `.claude/rules/` · `docs/CHANGELOG.md` · `docs/product-architecture.md` · `.env.example` · `fly.toml`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- 敏感目录 `src/lib/`(资金):先读 `src/lib/CLAUDE.md` 与 `.claude/rules/money-and-ledger.md`(「人工调额」「人工入账」两节的护栏写法)。
- 业务拒绝用 `DomainError` 子类,不抛裸 `Error`(裸 `Error` 有基线棘轮锁);审计 / 告警 / 运营可见文案不写 markdown(`test/noMarkdownLiterals.test.ts`)。
- **后台页动手前读 `.claude/rules/admin-design.md`**:弹窗选型(动钱 = Modal 二次确认 + 关键数字回显 + 原因必填)、点不动的按钮悬停说明原因、弹窗表单回填走 `useIsomorphicLayoutEffect`、每列 `width` 走档位常量、`scroll.x` = 列宽之和、成功 toast 讲结果失败透出原因。
- **共享库**:`betting_test` 是共用的,造的租户 / 玩家 / 期次 / 提现 / 奖金用完删掉,清理挂在「跑完」上;不许清空任何全局表(`test/e2eSharedDbScope.test.ts`);起实例用自己的端口(本战役已用过 3102–3104、3213、3214,建议 3105 起),`PLATFORM_ADMIN_HOST=` 置空。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止;`grep --include=*.ts` 要加引号。
- **守卫红了三不许一必须**(纪律 ②ᵈ):不许改判定 / 加豁免 / 改被扫内容措辞让它绿;先判红得对不对。
- 回报第 ③ 段有**范围 / 口径 / 与既有冲突 / 真金**类问题:选择题 + 你的推荐,不自己猜。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 7 条要三处后台页实机证据,第 8 条逐条对本单第 4 节;附加约束 3:指挥官在合并提交上独立复跑 typecheck 与注入类 E2E,逐份 `tail` 证伪留档核点名。
- 批 1 关卡验收(G1)会把本单纳入资金类回看范围。
