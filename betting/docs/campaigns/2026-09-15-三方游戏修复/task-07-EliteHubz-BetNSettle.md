# T07 · EliteHubz BetNSettle(Type 19:一次回调完成下注 + 派彩)

> 战役「三方游戏修复」第 7 单(**C 档**:新资金入口 · 钱包 + 回调路由 + 勾对口径 + 守卫,跨 ≥3 层,对外对接)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-15-三方游戏修复/plan.md`。落实的裁决:**D-260**(PO 明确追加本单)· **D-265**(本单不另写 PRD;超单笔上限暂回 302、进去函)· D-258 / D-264(T01 已合入的作废 / 对方取消共用判定、契约偏离计数、原交易精确匹配)。
> 证据原件:`docs/inventory/audit-2026-09-15-EliteHubz契约对照.md` §2 的 **K-02** 与 §5 PO 拍板;对方文档不入库:`/Users/luckin/Documents/project/baowang/游戏对接/EliteHubz - Merchant Integration Document v1.20.2.docx.md` **§2.18(2546–2651 行)**,开工先读全节。
> **从 master 起分支**(含 T01 合并 `e0b310b0`、T04 派单提交 `f649bd07` 或更新),在自己的 worktree 里干活。

## 1. 背景

EliteHubz 对接文档 1.20.1(2026-09-08)新增 `/betnsettle`:对方把一注的**下注和派彩合成一次回调**发过来(`BetAmount` + `WinAmount`,`CreditToWallet` 与 `CompleteRound` 恒为 true),我方按净额(派彩 − 下注)动玩家余额。今天我方回调路由里**没有这个动词**,对方发来会落到兜底分支回 906 —— 用了这种发法的厂牌,玩家点开游戏第一注就失败。

它是一个**新的资金入口**:本仓库的资金规则要求「敞口护栏覆盖每一条下注路径」「无缝钱包撞唯一约束先查归属」「三方钱包的检查排在幂等短路之后」,新入口一条都不能少;同时它又是一次派彩,T01 刚装好的「作废 / 对方取消过的局不许再入账」也要挂上。

## 2. 范围 + 明确不做

### A · 路由与动词
- 单段回调路由加 `betnsettle` 分支,调新导出函数 `ehBetNSettle(body)`;请求 `Type` 必须是 19,其它值回 905(参数错)。
- 批量两段地址不加 BetNSettle(文档没有批量版)。

### B · 检查顺序(照 `ehDeduct` 的形状,不另写一套)
1. 参数:`GameRoundId` / `TransactionId` 缺席 → 905;`BetAmount` / `WinAmount` 解析(`ehToCents`,非法 → 905);`BetAmount` ≤ 0 → 905(`WinAmount` 可以为 0);
2. 身份解析(不判状态)→ 计算交易锚 → **防重复短路**(自己的重复 → 回放首次结果);
3. **防重复之后**:币种 · 游戏可开 / 已上架 · **单笔上限按 `BetAmount` 判** · 租户停用 · 资金保护态 · 玩家冻结(与 `ehDeduct` 同码:202 / 302);
4. **作废 / 对方已取消的局**:调 T01 的共用判定 `refuseIfRoundVoided`(`src/lib/providerRoundVoid.ts`),命中回 **403** 并落风控标记;
5. **余额不足按 `BetAmount` 判**(文档注释原文「If the BetAmount is greater than the player's balance, the system should return 301」),**不是按净额判**:余额 $5、下注 $10、派彩 $20 → 回 301,一分不动;回 301 时照 `ehDeduct` 落「余额不足」信号(游戏页据此弹充值)。

### C · 记账与落行(同一事务)
- **两行**:一行 `BET`(金额 = `BetAmount`)、一行 `WIN`(金额 = `WinAmount`;`WinAmount` = 0 时照 `ehWin` 的 0 元派彩口径处理,不许为它单独发明规则)。两行共用同一个对方交易号,**交易锚必须能区分两行**(今天的锚 `{厂商}:{局号}:{交易号}:{Type}` 两行同为 19 会撞 `@@unique([provider, txRef])`)。锚后缀怎么定由你定并写理由,硬约束三条:① 两行不撞;② 防重复短路查的那一行在重投时一定命中;③ 下面 D 节的勾对能从对方注单推算回来。
- 账本:下注与派彩各一条凭证(与 `ehDeduct` / `ehWin` 同形,`BET` / `WIN` 类型、`USER` ↔ `HOUSE`,幂等键带各自锚),或一条净额凭证 —— **二选一由你定并写理由**,判据:玩家流水里要能看出「押了多少、派了多少」,打码 / VIP 经验 / 返水按 `BetAmount` 计(与 `ehDeduct` 同),返佣与每局活动经整局结算事件按净输赢计(与 `ehWin` 同)。
- 副作用照抄两个入口,**一样不许漏**:注单号(`ensureProviderRoundNoForBet`)· 下注事件(`AnalyticsEvents.betPlaced`)· 打码(`recordWagering`)· VIP 经验 · 局内明细 `roundInfo` · 启动 IP / 设备 · **整局结算事件**(`CompleteRound` 恒 true → 调 `emitRoundSettled`)· 下注风控 `evaluateBetRisk` 与大额中奖风控(派彩侧同 `ehWin`)· VIP 等级物化。
- 撞唯一约束(P2002)先查归属:自己的重复 → 回放首次;他人交易号 → 905 `txRef_conflict`,**绝不装成功**。

### D · 勾对分桶与锚后缀(契约对照 K-02「对账分桶与锚后缀一起改」)
- `src/lib/elitehubzReconcileSpec.ts` 的 `ehExpectedBetTxRef` 今天写死下注 Type = 1,BetNSettle 的下注行按今天的推法**连不上**。
- **先取证**:对方注单查询(Bet Data,文档 §Bet Data)里 BetNSettle 的局长什么样 —— 交易记录的 `Type` 是 19 还是拆成 1 + 2、`Bet` / `Win` 怎么填。取证结论写进回报 ①;**文档给不出确定答案就停下来问**(联调前没有真实回调样本)。
- 按取证结论改推算口径,使 BetNSettle 的局在逐笔勾对里与我方两行对得上;原有 Type 1 下注的推算一个字节不变(单测钉住)。

### E · 登记表与守卫(新入口不许漏进任何一张「每条下注路径」的表)
- `test/providerLandings.ts`:EliteHubz 的下注入口今天只登记 `betFn: 'ehDeduct'` 一个。**把 `ehBetNSettle` 也登记为下注入口**(改成数组或加第二个字段,由你定,守卫侧同步),使 `test/betLimits.test.ts` 的「每一家的下注路径都挂可玩性闸、单笔上限、防重复之前只许白名单」**逐入口**检查到它 —— 不许只登记一个而另一个靠人记得。
- `test/providerCreditSteps.ts`(入账步骤登记表):加 `ehBetNSettle`,方向 = 局内派彩,**作废检查必须挂**、无锚阈值检查不挂(有原注,理由写一句)。
- 资金保护态 / 租户停用守卫(T01 已改为按落点表循环)同样要覆盖新入口。
- 上面这些守卫若按落点表循环,确认 `test/providerOnboarding.test.ts` 的接入清单无需新增条目(不新增就不改;需要新增先停下问 —— 那份清单与 `docs/integrations.md` 表格逐字同步)。

### 明确不做
- 不改 `ehDeduct` / `ehWin` 既有行为(只抽共用件时允许原样搬运,行为逐字不变,既有 E2E 必须原样通过);不碰 T04 在改的注单页 / 导出 / 悬单文件。
- 不做批量 BetNSettle;不改 `/refund` 族对 BetNSettle 局的处理规则 —— 但 `/refund` Type 9 / 17 引用 BetNSettle 交易号时要能按 T01 的「原交易按子类型精确匹配」找到对的那一行,**用 E2E 钉住,不改判定**;若按今天的匹配找不到,停下来报。
- 不改 schema(**本单不新增模型、不加列**)。
- 不写 `docs/CHANGELOG.md`(指挥官写)、`docs/product-architecture.md` / `docs/integrations.md` / `docs/features.gen.py`(T05 统一回写,要点写回报 ④)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `ehBetNSettle` 导出函数 + 路由分支 |
| 2 | 交易锚后缀方案(两行不撞 · 重投命中 · 勾对可推)+ 纯层单测 |
| 3 | 记账与全部副作用 |
| 4 | 勾对推算口径扩到 BetNSettle(Type 1 推算不变)+ 单测 |
| 5 | 落点表登记第二个下注入口 + 入账步骤登记表 + 守卫逐入口覆盖 |
| 6 | 新 E2E `scripts/e2e-eh-betnsettle.ts`(直接调钱包导出函数与路由处理函数,不需要 build;只连 `betting_test`,自建夹具租户、跑完删),登记进 `scripts/test-rewards.mjs`(**紧跟在 `['EliteHubz 钱包资金检查 E2E' …]` 或 T01 那一行 `e2e-wallet-fund-gates` 之后**)与 `scripts/dbScriptScopes.ts` |
| 7 | 证伪留档 `docs/campaigns/2026-09-15-三方游戏修复/verify/t07/*.log`(`.log` 被 gitignore,不 `git add -f`)+ `证伪摘要.md`(进 git)|
| 8 | 恒定量清单 `verify/t07/恒定量.md`(C 档)|

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 不改 schema、不新增模型 |
| 新增 / 改业务流程或账本副作用 | ✅ | `docs/flows.md` 三方钱包那节加 BetNSettle(一次回调两行、检查顺序、301 按下注额判)|
| 新增模块 / 新文件落点 | ✅(条件)| 有新 lib 就 `npm run docs:sync`;新路由分支不增加路由文件数则接口总数不变(`docs:check` 会告诉你)|
| 新增功能 / 阶段推进 | ❌(不归你)| `product-architecture.md` / `integrations.md` 由 T05 回写,要点写回报 ④ |
| 已实现功能 → 功能清单 | ❌(不归你)| T05 |
| 「加功能要动哪几层」 | ✅(条件)| 若「下注入口可以不止一个」成了接新供应商必须知道的一条,`docs/change-map.md` 加一句;否则不动,回报写明查过 |
| 充值/提现/账本/隔离逻辑 → rule | ✅(条件)| `.claude/rules/money-and-ledger.md`「敞口护栏必须覆盖每一条下注路径」若要补「落点表按入口逐个登记」,**原文写进回报 ④ 交 PO 过目,不直接改** |
| 新增 / 改后台页面 | ❌ | 不改页面(注单页如何显示 BetNSettle 局沿用既有折叠,E2E 断言其状态即可)|
| 玩家侧口径 → 知识库 | ❌ | 玩家无感 |
| 新 npm 脚本 / 运维动作 / env | ❌ | 没有 |
| CHANGELOG | ❌(不归你)| 指挥官写 |

### 取证(master `f649bd07`,2026-09-15,指挥官逐条核过)

```
① 对方文档 §2.18(v1.20.2)
$ sed -n 2546,2560p "<对方文档>"
## 2.18 BetNSettle {#2.18-betnsettle}
Provider will callback to Site Operator to process both the Bet and the Win in a single combined transaction. The system calculates the net amount (Win - Bet) …
Note:
If the BetAmount is greater than the player's balance, the system should return 301 Insufficient Funds.
| URL | POST {Site Operator Callback API URL}/betnsettle |
(请求字段:PlayerCode · ProviderCode · GameRoundId · TransactionId · TransactionDate · Currency · BetAmount · WinAmount · GameCode · GameType · GameCategory · CreditToWallet「Always is true」· CompleteRound「Always is true」· Type「19:BetNSettle」· PromotionEvent* · GameRoundInfo)
(错误码表:-1 · 0 · 907 Invalid Sign · 201 · 202 · 203 · 403 Game Round Refunded · 301 Insufficient Fund · 502 Duplicated —— 没有 302)

② 我方路由没有这个动词
$ grep -nE "case '[a-z/]+'" "src/app/api/integrations/elitehubz/wallet/[action]/route.ts"
172: auth · 173: balance · 174: deduct · 175: win · 176: complete · 177: refund · 178: reopenround · 181: wallet · 182: promowin · 186: refreshtoken

③ 交易锚与码表
$ grep -n "function ehTxRef" -A 3 src/integrations/elitehubz/wallet.ts
138:function ehTxRef(gameCode: string, roundId: string, txId: string, type: number): string {
139-  const vendor = ehVendorOf(gameCode) ?? 'EH';
140-  return `${vendor}:${roundId}:${txId}:${type}`;
$ grep -n "INSUFFICIENT = \|STAKE_OUT_OF_RANGE = \|ROUND_REFUNDED = \|BAD_PARAMETER = \|UNSUPPORTED = " src/integrations/elitehubz/wallet.ts
64:  INSUFFICIENT = 301,
65:  STAKE_OUT_OF_RANGE = 302,
69:  ROUND_REFUNDED = 403,
73:  BAD_PARAMETER = 905,
74:  UNSUPPORTED = 906,

④ 下注入口的检查顺序(照抄的样板)
$ awk '/^export async function ehDeduct/,/^export async function ehWin/' src/integrations/elitehubz/wallet.ts | grep -nE "resolvePlayer|ehTxRef\(|findOwnTx\(|assertCurrency|assertGameOpen|isGameAvailable|overBetLimit|tenantSuspendedFresh|fundsHoldOf|InsufficientFundsError|recordLowBalance|P2002"
(依次:resolvePlayer(…requireActive:false) → ehTxRef → findOwnTx(防重复)→ assertCurrency → assertGameOpen / isGameAvailable → loadGameLimits / overBetLimit → tenantSuspendedFresh → fundsHoldOf;事务内 postJournal BET + providerTransaction.create BET + ensureProviderRoundNoForBet + betPlaced + recordWagering + addVipXpInTx;catch:InsufficientFundsError → recordLowBalance + 301 · P2002 → txRefConflictVerdict)

⑤ 勾对推算写死下注 Type 1
$ grep -n "export const EH_BET_TYPE\|return \`\${ehVendorSegment(gameCode) ?? 'EH'}:\${orderId}:\${betTxnId}:\${EH_BET_TYPE}\`" src/lib/elitehubzReconcileSpec.ts
20:export const EH_BET_TYPE = 1;
50:  return `${ehVendorSegment(gameCode) ?? 'EH'}:${orderId}:${betTxnId}:${EH_BET_TYPE}`;

⑥ 落点表只登记一个下注入口;入账步骤登记表无 BetNSettle
$ grep -n "betFn" test/providerLandings.ts
50:  betFn: Landed;
82:    betFn: 'cgBet',
97:    betFn: 'ehDeduct',
$ grep -n "fn: 'eh" test/providerCreditSteps.ts
77: ehWin · 82: ehComplete · 87: ehResettle · 98: ehWallet · 103: ehPromoWin · 108: ehRefund · 117: ehReopenRound
```

## 4. 完成判据

### 行为(新 E2E 逐条一个编号,只连 `betting_test`)
- [ ] 正常:余额 $100,下注 $10、派彩 $25 → 回 0;余额 $115;两行(BET $10 / WIN $25)、注单号一个、下注事件一条、整局结算事件一条(净额口径)、打码 +$10(按下注额)。
- [ ] 输:下注 $10、派彩 0 → 余额 −$10,仍发整局结算事件(这一局是明确结算,F 单补计不许再碰它)。
- [ ] 301 按下注额:余额 $5、下注 $10、派彩 $20 → 回 301、`Value` 只带 `CurrentBalance`、余额不变、零行、落余额不足信号。
- [ ] 重投:同一请求再发一次 → 回放首次结果,余额不再变、不多一行、计数不重复;他人交易号撞锚 → 905,一分不动。
- [ ] 防重复之后的检查:玩家冻结 → 新注 202,**但首笔已受理的同一请求重投仍回放首次**;资金保护态 / 租户停用 → 202;游戏未上架 → 905;`BetAmount` 超单笔上限 → 302。
- [ ] 作废 / 对方取消:局被人工作废后来 BetNSettle → 403 + 风控标记、一分不动;局内下注被 Type 4 取消后同局再来 BetNSettle → 403。
- [ ] 参数:`Type` ≠ 19 → 905;金额串非法 → 905;`BetAmount` = 0 → 905。
- [ ] 勾对:按取证到的对方注单形状造 BetNSettle 局 → 逐笔勾对判「一致」;原有 Type 1 下注局的推算不变。
- [ ] `/refund` Type 9 / 17 引用 BetNSettle 交易号 → 找到对的那一行(按 T01 精确匹配规则),金额正确。
- [ ] 隔离:夹具两个租户,各自玩家各自的局,余额与计数互不串。

### 守卫与证伪(**两个方向都要断**,报错点名被拆项,≥ 10 份)
- [ ] 落点表只登记 `ehDeduct`(删掉 BetNSettle 登记)→ 单笔上限 / 白名单 / 可玩性闸守卫对 BetNSettle 红;在 `ehBetNSettle` 里把单笔上限挪到防重复之前 → 白名单守卫红。
- [ ] 入账步骤登记表删掉 `ehBetNSettle` → 红;`ehBetNSettle` 拿掉 `refuseIfRoundVoided` → 红。
- [ ] 余额不足改按净额判 → 301 用例红;两行共用同一个锚 → 唯一约束 / 重投用例红。
- [ ] 去掉 `emitRoundSettled` / `recordWagering` / 注单号任一副作用 → 对应用例各自红(逐样一条,不许合成「至少一样」)。
- [ ] 勾对推算不认 BetNSettle → 勾对用例红;把 Type 1 推算改动 → 既有推算单测红。
- [ ] 扫描类守卫(落点表逐入口枚举)**前置断言写下限不写等号**:核到的下注入口数 < 3(cryptogame 1 + EliteHubz 2)→ 红;**先证明测量工具是对的**:构造一家只登记一个下注入口的假供应商 fixture 必红。
- [ ] 证伪在独立 worktree 做,每次各自 `cp` 新备份,恢复命令里不许出现 `git`,恢复后 `cmp`;核对每份报错文案点名了被拆的那一项(纪律 ②ᵉ);**退出码 127 / 75 的那一份不算数**(教训 L-132)。

### C 档
- [ ] 动手前按 `.claude/rules/change-discipline.md` 列恒定量(至少:并发 = 1〔同一请求并发两次〕· 故障 = 无〔事务中途失败的回放〕· 行为 = 良性〔下注额为 0 / 派彩为负 / 超大金额〕· 路径 = 单条〔BetNSettle 与 deduct + win 同一局混用〕),逐条判,落 `verify/t07/恒定量.md`。
- [ ] 合入清单六条逐条过,结论写进回报 ①;第 6 条「两套并存」必须写:BetNSettle 与 deduct + win 两条入账路径**共用**哪些件(检查、记账、副作用)、**刻意不同**的是什么、何时收敛。

### 收尾(判绿只认退出码;**在提交之后的 worktree 上跑**)
- [ ] `npm run typecheck` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减(先记开工基线);`npm run docs:check` → `EXIT=0`;新 E2E 单跑 → `EXIT=0`;**既有 `scripts/e2e-wallet-fund-gates.ts` 单跑 → `EXIT=0`**(证明没碰坏 T01)。

## 5. 文件触碰面

```
src/integrations/elitehubz/wallet.ts
src/app/api/integrations/elitehubz/wallet/[action]/route.ts
src/lib/elitehubzReconcileSpec.ts · src/lib/elitehubzReconcile.ts(如取数侧要跟)
src/lib/(如需抽共用件的新纯层文件)
test/providerLandings.ts · test/providerCreditSteps.ts · test/betLimits.test.ts · test/walletFundGates.test.ts · test/fundsHold.test.ts(仅为覆盖新入口)· test/(新守卫文件)
scripts/e2e-eh-betnsettle.ts(新)· scripts/test-rewards.mjs(只加一行)· scripts/dbScriptScopes.ts(只加登记)
docs/flows.md · docs/modules.md(条件)· docs/change-map.md(条件)
docs/campaigns/2026-09-15-三方游戏修复/verify/t07/
```
**只读参照**:`src/lib/providerRoundVoid.ts`(调用,不改判定)、`src/lib/providerCapabilities.ts`。**不碰** T04 的文件:`src/app/api/admin/rounds/` · `src/lib/adminRoundList.ts` · `src/lib/adminRoundExport.ts` · `src/lib/adminRoundSpec.ts` · `src/lib/roundInfoSpec.ts` · `src/lib/providerRoundsSql.ts` · `src/lib/pendingRoundsSpec.ts` · `src/lib/pendingRounds.ts` · `src/app/admin/rounds/` · `src/app/platform/provider-settlement/` · `src/app/api/admin/provider-settlement/` · `scripts/e2e-rounds-fold.ts`;也不碰 `prisma/` · `docs/CHANGELOG.md` · `docs/product-architecture.md` · `docs/integrations.md` · `docs/features.gen.py` · `test/providerOnboarding.test.ts`(需要改先停下问)。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- <§5 每个路径>`,主树有人在途就在回报里写明(隔离机制拒绝时改用逐文件 `cmp` 比对主树与 master,并注明是代理判断)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查,在途的一份都不碰**,把要写的内容写进回报第 ④ 段。
- **只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;**`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径 —— 暂存区校验与提交写在同一条命令里(隔离机制拒绝时分开跑并在回报自曝)。
- **与 T04 并行**:T04 在另一个 worktree 改注单页 / 导出 / 悬单,§5「不碰」已列全;新 E2E 在 `scripts/test-rewards.mjs` 的登记位置与 T04 不同(T04 只改既有的 `e2e-rounds-fold`)。
- **资金**:读 `.claude/rules/money-and-ledger.md`(「无缝钱包撞唯一约束:先查归属」「敞口护栏必须覆盖每一条下注路径」「三方钱包的上限校验必须在幂等短路之后」)与 `src/lib/CLAUDE.md`;余额变动只经 `postJournal`,凭证借贷相抵,幂等键带用途;拒收路径一分不动;业务拒绝不抛裸 `Error`。
- **隔离**:读 `.claude/rules/multi-tenant-isolation.md`;provider token / 玩家解析断言租户一致;新查询带 `tenantId`。
- **C 档**:动手前过一遍 `.claude/rules/change-discipline.md`;**改了写入点,先列消费方**(新增的 BET / WIN 行会被返水、打码、VIP、返佣、对账、注单页、AI 客服一起读)。
- **worktree 环境**:没有 `.env` —— 用 runner 把主树 `.env` 读进进程环境再跑 E2E(库名换 `betting_test`,不落盘不打印);`node_modules/.bin` 不在 worktree 里,**测试一律经 `npm run` / `npm test`,裸调 `tsx` 退出码 127 = 没运行,不是红**(教训 L-132);串联命令里每个检查后面跟 `|| exit 1`(教训 L-133)。
- 造数据只连 `betting_test`;本机 `betting` 只许读。
- 守卫红了三不许(纪律 ②ᵈ):不许改判定 / 加豁免 / 改被扫内容的措辞让它绿。
- 不合并、不推、不动 master;不跑 `prisma generate` / `db push` / `npm run build`。

### 提交
```
T07 EliteHubz BetNSettle:一次回调下注 + 派彩两行 · 检查全部排在防重复之后 · 301 按下注额判 · 作废与对方取消 403 · 勾对推算与落点表逐入口覆盖(契约对照 K-02)
```

## 7. 验收方式

- **指挥官按协议 §8.3 八条核**:合并验证目录里对合并提交跑 typecheck / 单测 / docs:check;证伪逐份 `EXIT=1` 且点名;`git show --stat` 不出 §5;第 4 节逐条对到实现上。本单不改页面,§8.3 第 7 条实机证据不适用(回报写明「不改页面」)。
- 本单动钱,合入后**并入收口关卡**(plan §5),考纲加盘点 / 契约对照 K-02;若 PO 要求单独关卡,另起。
- **回报固定五段、中文**:① 做了什么(文件级;锚后缀方案与理由;记账一条还是两条凭证及理由;对方注单里 BetNSettle 的形状取证结论;合入清单六条)② 物证(`EXIT=` · `# tests` · 证伪摘要 · 恒定量)③ 停下来的问题(没有写「无」)④ 未做的与原因(含给 T05 的回写要点、给 PO 过目的规则原文、进去函的问题)⑤ 自曝(没有写「这轮没有」)。回报第一句声明档位(C)与理由。
