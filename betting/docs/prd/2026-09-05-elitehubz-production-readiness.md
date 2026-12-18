# PRD · EliteHubz 生产就绪:资金闭环 + 对账 + 上线材料(战役块 A / B / C)

> **状态:PO 已批(2026-09-06)。定稿冻结。** Q1–Q10 的答案见战役 plan §0「对齐结果」。 定稿即冻结,交付状态只看 `product-architecture.md` / `CHANGELOG.md`。PO 推翻指挥官推荐的一处是 **Q2(阈值平台默认 + 租户可覆盖)**;§9 末尾四个小项由指挥官定,理由在正文。
> 战役:`docs/campaigns/2026-09-05-游戏接入生产就绪/plan.md`。块 D(尾巴)不在本 PRD 里,已单独派单。
> 已拍板决定 P-1…P-12 照单全收(plan §0),本文不重新讨论。

## 元信息
- 编号/日期:2026-09-05 · elitehubz-production-readiness
- 提出人 / 负责人:PO / 指挥官会话(拆单),执行会话逐单实现
- 定稿日期:2026-09-05
- 关联模块:三方游戏(`src/integrations/elitehubz/*`)· 账本 · 提现 · 风控 · 游戏方结算 · 平台后台供应商接入面
- 对方文档:EliteHubz Merchant Integration Document **v1.19.4**(本机 `~/Documents/project/baowang/游戏对接/`,**不入库**);本文引用的章节号都是它的

## 0. 关联与复用(防「另起一套」)

| 已有模块 / 规则 | 关系 | 说明 |
|---|---|---|
| `src/lib/roundReversal.ts` `reverseRoundEffects`(2026-09-04 起**唯一冲正入口**:打码 / VIP 经验 / 返佣 / 返水四样逐样表态) | **复用** | 退款族每一条都经它;不许再写三行直调。`cryptogame/wallet.ts:455` 是样板 |
| `cryptogame/wallet.ts` `cgRollback`(锁原 BET 行 → Σ 已退 → 上限 = 未退回部分 → `postJournal` ADJUSTMENT → `providerTransaction` REFUND 行) | **复用形态** | EH 的 Cancel round txn / Unsettle 照这个骨架;`(provider, txRef)` 撞号先查归属(`walletConflict.findOwnTx`) |
| `ledger.ts` `postJournal` 的 `allowNegative` | **复用** | 只在 P-6 那四条路径显式传;其余路径保持防穿透 |
| `providerUnsupportedSpec.ts` `UNSUPPORTED_SINKS.elitehubz` + `recordUnsupported` | **收窄** | 实现一个动词就从 `REJECTED_ACTIONS` 摘一个;Release reserve / 批量 / Reserve 类**仍进 906 + 计数** |
| `risk.ts`(`RiskFlag` 表、`markWithdrawalForReview`、`evaluateDepositRisk`) | **扩展** | 新增两种 `RiskFlag.type`:`unanchored_credit`(无锚入账超阈)· `negative_balance`(负余额超阈);处置走既有风控告警页 |
| `opsAlert.ts` `reportCondition` | **复用** | 时钟偏差 / 出站 IP 变更 / 无锚超阈的运维告警 |
| `providerIntegrationSpec.ts` `PROVIDER_FIELDS.elitehubz` + `providerIntegration.ts` 唯一写入口 | **扩展** | 阈值的**平台默认值**作为 EH 卡上的字段;读方 `providerConfigValue`(Q2=C) |
| `Tenant.config.gameLimits` + 租户后台「限额」页(`src/app/admin/limits/LimitsForm.tsx`)+ `src/app/api/admin/tenant/route.ts` PUT 的 zod | **扩展** | 租户**覆盖值** `providerLimits.elitehubz.{unanchoredMaxPerTxCents,unanchoredMaxPerDayCents,negativeBalanceThresholdCents}` 放同一页、同一 PUT;**Config 类型里每个键都必须进 zod**(`test/loginAlert.test.ts` 钉着 —— 2026-08-06 提现三键被 `z.object()` 静默剥掉的教训);`updateTenantConfig` 唯一写入口 |
| `withdrawals.ts` `requestWithdrawal` | **扩展** | 申请入口加一道「资金保护态」判定(Q9=A);拒绝抛 `WithdrawalError`(DomainError 子类,原因透出) |
| `deposits.ts` `confirmCryptoDeposit` / `creditCryptoTransfer` / `creditFiatDeposit` | **扩展** | 入账后调一次「抵平即解除」;账本天然把入账加到负余额上,**不需要**额外「抵扣」分录 |
| `ProviderBetOrder` / `ProviderDailyStatement` / `ProviderSettlement`(都有 `provider` 列) | **复用** | EH 的注单归档、日对账结果、月单都落这三张表,`provider='elitehubz'` |
| `cryptogameSettlement.ts`(27 个导出,1379 行,全部硬绑 cryptogame) | **抽通用层** | 深度 Q5=A:只抽日汇总 + 日级勾对 |
| `cryptogameOrders.ts`(`ingestYesterday` / `pruneOrders` / `ordersForUser`) | **复用形态** | EH 的拉取 + 保留期照它的形状;`crossTenantSweeps.ts` 登记表加条目 |
| `scheduler.ts` + `cronDegraded.ts` `DEGRADED_OF` | **扩展** | 新任务 `elitehubz-betdata-pull`(日)+ 降级判据(「拉到 0 条且我方当日有流水」= 黄) |
| `gameLimits.maxBetCents`(`Tenant.config`,后台可配) | **口径参照** | 「未配 = 平台默认、0 = 不限」的三态口径,阈值字段照抄 |
| `e2e-elitehubz.ts`(8 场景)· `e2e-cryptogame-settlement.ts`(自建 mock 对方 HTTP 服务) | **扩展** | 块 A 每单加场景;块 B 照 cg 结算 E2E 的 mock 形状造一个 EH Bet Data mock |
| `providerCapabilities.ts`(`eh` 前缀、整局重查、复合局号键) | **复用** | 冲正与勾对的局锚一律经它算,不许手拼 |

> 判据:**退款 / 冲正 / 风控标记 / 告警 / 日对账 五件事,本文都没有造第二套** —— 每一件都指向上表里现成的入口。

## 1. 背景与问题

EliteHubz 以「演示批」范围上线(PRD 2026-08-17):五个动词、无退款、无对账、MYR 按 1:1。它已经在 test1 租户对真玩家上架 222 款,
而**任何一条会动钱的退款 / 无锚入账回调都会被 906 拒掉** —— 对方取消一局,玩家被扣的钱永远回不去;对方发一笔奖金,我方拒收并且不知道拒了多少。
没有第二份账:对方多扣一笔、漏派一笔,我方账面全平、零信号。上线前的合规与商务材料在仓库里没有落点。

## 2. 目标与非目标

**目标(= 战役达成判据,收口验收考纲)**
1. `refund` / `wallet` / `promowin` / `reopenround` / `refreshtoken` 全部有实现或有**明写的拒绝理由**;`e2e-elitehubz` 覆盖退款正反两向与负余额路径;
2. 「无前置下注的入账」超阈值 → 入账 + 冻结提现 + 告警 + 人工放行,阈值后台可配;
3. 负余额 ≤ 阈值 → 自动限玩,充值到账先抵扣、抵平自动解除,阈值后台可配;
4. 悬单报表:下注后 N 小时既无派彩也无退款的注单可见、可人工作废;
5. EH 有每日注单拉取与冻结归档,「游戏方结算」页能看到 EH 的日汇总,与我方账本逐笔勾对;
6. 上架只放币种含本站币种的厂牌;生产开通前有一次最小注对照记录;
7. (块 D,不在本文)
8. 合规与商务材料在 `docs/` 有落点,缺的明写缺。

**非目标(明确不做)**
- 预留额度族(Reserve / ReserveBet / Release reserve —— Release reserve 收到仍 906 + 计数)· 批量回调五接口 · 体育 Type 3 · Freespin API(第 3 章)· 转账钱包(第 4 章)
- 租户级供应商开关 / 供应商级费率界面 · 三方逐注事件 · 第二家聚合商 · 超时**自动**作废悬单(P-4)· 视觉回归设施
- 月度结算 / 争议 / 分租户分摊那一套的 EH 版(Q5=A:EH 月度只出「日汇总累加」只读视图)

## 3. 功能与规则

### 3.1 退款族(`/refund` 五子类型 + Win Type 3)—— 块 A1

对方 §2.7:`Type` 4 Cancel round · 9 Cancel round transaction · 17 Unsettle · 8 Adjust · 11 Release reserve;§2.6 Win `Type` 3 = Resettle(`RefundPreviousWin`)。

| 子类型 | 对方语义(原文) | 我方处置 | 金额来源 | 负余额 |
|---|---|---|---|---|
| **4 Cancel round** | 取消整局,全额退;`Amount=0`,**由我方算** | 退还该局**全部 BET**,**收回该局全部 WIN/Resettle 已派额**(§2.12 示例 `(+10−50)`);走 `reverseRoundEffects` 整局冲 | 我方库内该局 BET/WIN 行求和 | **允许** |
| **9 Cancel round txn** | 取消指定交易(`OriginalTransactionId`),该笔全退;`Amount=0` | 原交易是 BET → 退本金;是 WIN → 收回派彩;锁原行 + Σ 已退 + 上限 = 未退回部分(照 `cgRollback`) | 原交易行金额 | **允许**(收回 WIN 时) |
| **17 Unsettle** | 收回指定 Win/Resettle;`Amount` **恒负**,必须遵循 | 按 `Amount` 收回,原交易必须是 WIN/Resettle 且 `\|Amount\|` ≤ 该笔未收回部分 | 回调 `Amount` | **允许** |
| **8 Adjust** | 任意正负调整,必须遵循 | 正 → 走 3.2 的无锚入账闸(它没有前置下注);负 → 扣款,允许负 | 回调 `Amount` | **允许** |
| **11 Release reserve** | 只用于 Reserve 流 | **906 + 计数**(非目标,理由:我方不做 Reserve) | — | — |
| **Win Type 3 Resettle** | `RefundPreviousWin=true` 先收回上一笔 win 再派新 win(§2.7 Explainer) | 同一事务内:收回该局上一笔 WIN(允许负)→ 派新 WIN;`false` 时只派新 WIN | 回调 `Amount` | 收回那一半允许 |
| **`/reopenround`(Type 18)** | 重开已退款的局;`RestorePrevWin` 决定是否连派彩一起恢复(§2.12) | 重新扣该局 BET(允许负);`RestorePrevWin=true` 时重新派该局 WIN;必须先有「已取消」的锚,否则拒 | 我方库内该局原行 | **允许** |

共同规则:
- 幂等锚 `ProviderTransaction.txRef = {厂商码}:{GameRoundId}:{TransactionId}:{Type}`(演示批口径,不可逆);撞号先查归属;
- **多笔退款合计不超该注未退回部分**:锁原行(`FOR UPDATE`)后 Σ 同 `referenceTxRef` 的 REFUND 行再判;
- 四样副作用(打码 / VIP 经验 / 返佣 / 返水)**只经 `reverseRoundEffects`**,比例传「累计已退 / 原注」(与 cg 同口径,幂等);
- 账本形状:`ADJUSTMENT`,`HOUSE ↔ USER` 两腿;收回派彩时 `USER −`,**显式 `allowNegative: true`**;
- **回调 `Amount` 与我方算出的不符**(Cancel round 时对方 `Amount≠0`、Unsettle 为正)→ 拒 `BAD_PARAMETER` + 计入异常计数,**不按对方数发**;
- 归日 / 返佣锚 / 事件:冲正后该局 `round.settled` 不重发;返佣走整局冲(`providerRoundAnchor`);
- 负余额期间:玩家一切 **deduct 一律拒 301**(P-6;账本防穿透天然保证,另加 3.3 的显式判定给信号)。

### 3.2 无锚入账通道(`/wallet` Credit · `/promowin` 正数 · Adjust 正数)—— 块 A2

对方 §2.10 / §2.11:PromoWin 金额可正可负;`/wallet` Type 15 Debit / 16 Credit,`Amount` 恒正、`Reason` 必填、错误码表有 301。

- **闸只管入账侧**(Credit / PromoWin 正 / Adjust 正)。Debit / PromoWin 负走普通扣款,防穿透,余额不足回 301(对方码表给了它)。
- 阈值(P-2,可配;**Q2=C 平台默认 + 租户覆盖**,取值 = 租户覆盖 ?? 平台默认,见 3.9):`unanchoredCredit.maxPerTxCents`(默认 50000)· `unanchoredCredit.maxPerDayCents`(默认 200000,按玩家、按对方 `TransactionDate` 的 GMT+0 日,P-11);三态口径同 `gameLimits`(未配 = 默认、0 = 不限)。
- 超阈处置(P-2):**照常入账**(拒收等于把对方已发的钱变没)→ 玩家进「资金保护态」(3.3,原因 `unanchored_credit`)→ `RiskFlag(type=unanchored_credit, severity=HIGH)` → `reportCondition` 告警 → **人工放行** = 后台用户详情「解除资金保护」(权限 `users.manage`)或风控告警页处置该 flag(两处调同一个函数)。
- 未超阈:入账 + `RiskFlag(severity=LOW)` 只留痕不告警(指挥官定:**留**,便于事后按 `Reason` 汇总;留痕**不进**未处置清单,免得自相矛盾)。
- `Reason` / `PromotionEventType/RefNo/Name` **原样存** `ProviderTransaction.metadata`(执行时取证该列是否存在;没有则存 `journal.metadata`)。
- 账本:`ADJUSTMENT`,`HOUSE − / USER +`;类型标 `PROMO`(执行时看 `ProviderTransaction.type` 的字面集合,现在是 `BET|WIN|REFUND`,**加一个 `CREDIT`** 并数同类:报表 / 返佣 / 打码的 `type` 过滤器要逐个问「新类型算不算营业额」——**不算**,它不是下注)。

### 3.3 负余额与「资金保护态」—— 块 A3(Q9=A / Q10=A)

今天没有玩家级冻结机制(plan §1 取证)。新造一个最小的:

- `User.fundsHoldReason String?`(`negative_balance` / `unanchored_credit`)· `fundsHoldAt DateTime?` · `fundsHoldBy String?`(系统或操作员)。**一个字段组,不是新表** —— 它是玩家的一个状态,不是历史。
- **读方(必须同批)**:① `requestWithdrawal` 开头判 → 拒「账户处于资金保护中,请联系在线客服」(不指方位,FP-04);② 三家钱包 deduct 在幂等短路之后、扣款之前判 → 拒 301 并落 T02 的低余额信号;③ 玩家端账户页显示一行状态(用 `--au-*`,不写方位);④ 后台用户列表 `StatusTag` 一档 + 详情抽屉「解除」按钮。(勘误 2026-10-04:列表那一列已收进用户详情「概览」的「资金保护」一格,见 `docs/prd/2026-10-04-user-list-funds.md` §3.3)
- **负余额规则(Q10=A)**:余额 < 0 本身 = 拒下注(P-6)+ 充值天然抵扣;余额 **≤ 阈值**(P-3 默认 −10000 分,即 −100 USD;取值 = 租户覆盖 ?? 平台默认,Q2=C)时进保护态(原因 `negative_balance`)+ `RiskFlag(negative_balance)` + 告警;**抵平自动解除**:任何入账路径(充值 / 派彩 / 退款)落账后若余额 ≥ 0 且原因是 `negative_balance` → 清空三列(同事务)。`unanchored_credit` 原因**不自动解除**,只人工。
- 判定抽纯层 `fundsHoldSpec.ts`:输入(余额、阈值、当前原因、事件类型)→ 输出(进 / 出 / 不变),单测覆盖四条路径 × 两种原因。
- **失败有信号**:进保护态与解除都写审计(`writeAudit`),告警标题用玩家 `playerNo` 不用邮箱。

### 3.4 悬单报表 + 人工作废 —— 块 A4

- 口径:`ProviderTransaction` 中 `type=BET`、`createdAt` 早于 `now − pendingRoundHours`(Q3=A:默认 24,可配;**平台级、不给租户覆盖** —— 报表本身是平台侧的)、同局无 WIN / REFUND / 完结锚(`complete` 落的行)的 BET,按局聚合;三家通用(`provider` 维度),不只 EH。
- 页面:`/platform/provider-settlement` 加「悬单」页签(平台侧;租户侧不给 —— 作废是平台↔对方的商务动作);列:供应商 · 租户 · 玩家 · 游戏 · 局号 · 下注额 · 下注时刻 · 悬了多久;每列写 `width`,`scroll.x` = 列宽和(admin-design)。
- 动作:「作废退回」= 二次确认弹窗(回显金额 + 原因必填)→ 走 3.1 的 Cancel round 路径(锚 `txRef = manual:{局锚}:VOID`,`allowNegative` 不开 —— 退本金不会负)→ 审计;权限新键 `providers.void`(指挥官定:新键 —— 「能配接入」≠「能退钱」,与「能封号 ≠ 能发钱」同一条先例)。
- 对方那一侧若后来又发 win/refund:局已由我方作废 → 按 3.1 的锚判「已取消」,派彩拒 + 异常计数(**不静默吃掉**)。

### 3.5 会话 / 刷新令牌 / 时钟 / 双密钥 —— 块 A5

- `/refreshtoken`(§2.9):收 `PlayerCode + ProviderCode` → 签一枚新的 `ProviderGameToken`(有效期 = 玩家会话剩余有效期,读 `session.expiresAt`;玩家会话已失效 → 203)→ 返 `SessionToken + Balance`。
- 令牌有效期跟随玩家会话:`mintToken` 的 `expiresAt = min(现有值, 玩家会话到期)`(执行时取证 `mintToken` 在 `client.ts` 的实现)。
- 时钟偏差(P-7):出站每次取对方响应头 `Date` 与本机差,`|Δ| > 5s` → `reportCondition` 告警;写进 `SystemState[elitehubz:clockSkew]`,服务状况页 EH 卡显示。
- 双密钥:`PROVIDER_FIELDS.elitehubz` 加 `apiKeySecondary`(secret,可空);入站验签任一通过即可;出站只用主密钥。**换钥流程写进 `docs/handover-deployment.md`**(先填副 → 对方切 → 主副对调 → 清副)。

### 3.6 异常场景模拟器 —— 块 A6

扩进 `scripts/e2e-elitehubz.ts`(每条独立断言):超时重试(同报文两次,第二次 ≤ 200ms 返首次结果)· 部分退款两笔合计 = 原注、第三笔超额被拒 · 余额不足 301 · Unsettle → Resettle 全流程余额对得上 · Cancel round 后 Reopen(`RestorePrevWin` 两种)· 0 元 Win(指挥官定:**跳过、只发完结事件**,盘点 #10 三家三种写法收成一种,与退役前 PP 的写法一致)· `/complete` 双发(Win `CompleteRound=true` 之后再来 `/complete` 带 `TotalPayout`)→ 第二次**不再入账**、返佣不高估(盘点 #11)。

### 3.7 对账 —— 块 B

- ⚠️ **B1 的基地址我方没有(2026-09-06 派单取证时查出,本 PRD 起草时漏了)**:对方文档把 `/api/sm/services/*`(目录、启动)标为 **`{Provider API URL}`**,把 Bet Data 与 Freespin 标为 **`{Platform API URL}`** —— 是**两个基地址**;而开户材料的 Initialization 只给了 `ApiUrl`(Provider 的那个),我方 `PROVIDER_FIELDS.elitehubz` 也只有 `apiUrl`。两者**可能同主机也可能不是**,无从判断。处置:**加一个选填字段 `platformApiUrl`,留空 = 回落 `apiUrl`**,并在拉取失败时把「用的是哪个基地址」写进错误消息(否则表现是「拉不到,原因不明」);同时进对外追问清单。取证:`grep -n "Platform API URL\|Provider API URL" <对方文档>` → `/api/sm/services/*` 全是 Provider,`2423` 行的 betdata 是 Platform;`grep -rn "product-api" docs/` → 我方配的是 `product-api-staging.…`,即 Provider 那个。
- **B1 拉取**:对方 Bet Data `POST {Platform API URL}/api/rp/reports/{siteCode}/betdata`(`StartDate/EndDate` GMT+0 自然日,`PageSize` 5000 翻页,上限页数防打穿)→ 落 `ProviderBetOrder(provider='elitehubz')`:`orderId = GameRoundId`,`betTxnId` = 首笔 Bet 交易号,`betAmount/payout` = 局级 `Bet/Win+JackpotWin`(`Gift` 单列进 metadata),`settleDate` 按对方 `SettleDate`(P-11),`result` = `Status`。**拉到即冻结**:同 `orderId` 再拉到不同金额 → 不覆盖,`tamperCount+1` 进当日 `ProviderDailyStatement`。保留期与 cg 同一个配置(`orderRetentionDays`)。调度 `elitehubz-betdata-pull` 每日一次(拉前一日),两段各自 catch,失败进 `degraded`(照 cg 那条的教训,**不许恒绿**)。`crossTenantSweeps.ts` 登记。
- **B2 勾对**:通用 `providerReconcile.ts`:输入(我方当日 `ProviderTransaction` 按局聚合、对方当日 `ProviderBetOrder`)→ 输出三类:两边都有且金额相等 · **对方有我方没有**(孤儿:对方记了我方没记账 → 🔴)· **我方有对方没有**(对方漏记 → 🟡)· 金额不等(🔴)。结果写当日 `ProviderDailyStatement(provider='elitehubz')` 的 `diffFlag` + `raw`;红灯进服务状况页与结算页。**E2E 用自建 mock 对方 Bet Data**(照 `e2e-cryptogame-settlement.ts` 的 `http.createServer`)。
- **B3 日汇总通用层(Q5=A)**:从 `cryptogameSettlement.ts` 抽 `settleDateOf / bucketDayRows / aggregateDay / sweepDailyStatements` 的供应商无关部分进 `providerSettlementCore.ts`(参数化 `provider` 与归日时区);cg 改成薄壳、行为不变(**回归:`e2e-cryptogame-settlement` 必须原样绿**);EH 复用出日汇总;`/platform/provider-settlement` 加供应商切换,EH 页签只有日单与勾对,没有月单;分成率 `revShareBp` 作 EH 卡字段(问题 29 未答 → 默认空 = 不算应付,只显示 GGR)。

### 3.8 上线就绪 —— 块 C

- **C1 币种闸**:目录同步时多拉一次 `GET /api/sm/services/allproviders?SiteCode=`(§1.3),把 `SupportedCurrencies` 存进新表 `ProviderVendor(provider, vendorCode, vendorName, supportedCurrencies Json, seenAt)`(指挥官定:新表 —— 币种是厂牌属性,存到 2341 行游戏上是重复数据);上架接口与页面:厂牌币种**不含**本站 `currency` 的 → 拒上架 + 列表灰显并写「该厂牌不支持 USD」;**存量已上架但不支持的**(如 test1 的 PRGM 40 款)→ 列表标黄不自动下架(指挥官定:下架是产品动作,不由同步顺手做;test1 是本地测试租户,研发阶段不动 —— Q4)。最小注对照记录:`docs/prd/notes/2026-09-05-elitehubz-min-bet-check-template.md` 模板(时刻 · 游戏 · 我方分录 · 对方 Bet Data 行 · 差异),生产开通那天由 PO 填。
- **C2 白名单流程**:`docs/handover-deployment.md` §3 加「EliteHubz 上线」节(部署 → 看回调日志 `ip=` → 配 `ELITEHUBZ_ALLOWED_IPS` → 观察一轮 → 确认拦截);告警:入站 IP 与上次不同(`SystemState[elitehubz:lastCallbackIp]`)→ warn;出站 IP(Fly `FLY_PUBLIC_IP` 或 egress 分配值)变更 → warn,并提示「要报对方加白名单」。
- **C3 材料落点**:`docs/integrations.md` 加「EliteHubz」节:RNG/RTP 证书清单(按厂牌,**缺的明写缺**)· 地域限制(对方文档无 → 写「未提供,问题 X 追问」)· 分成率 / 结算周期 / 汇率口径(问题 29 未答 → 写「未答」)· 币种覆盖表(§1.2 实测)。顺手勘误 `product-architecture.md` §H 那句过期根因。
- **C4 QAT 清单**:`docs/prd/notes/2026-09-05-elitehubz-qat-checklist.md`,按对方 §2 逐动词列「我方期望值 / 实测值 / 差异」,先以 A6 的场景为准,对方给了清单再对齐。

### 3.9 配置面(Q2=C:平台默认长在 `/platform/providers` 的 EliteHubz 卡上;三个阈值租户可覆盖)

**平台默认**(`PROVIDER_FIELDS.elitehubz`,平台超管改):

| 字段(`PROVIDER_FIELDS.elitehubz`) | 默认 | 读方(必须同批) |
|---|---|---|
| `unanchoredMaxPerTx`(USD) | 500 | 3.2 判定 |
| `unanchoredMaxPerDay`(USD) | 2000 | 3.2 判定 |
| `negativeBalanceThreshold`(USD,负数) | −100 | 3.3 判定 |
| `pendingRoundHours` | 24 | 3.4 查询 |
| `apiKeySecondary`(secret) | 空 | 3.5 验签 |
| `revShareBp` | 空 | 3.7 B3 |

**租户覆盖**(`Tenant.config.providerLimits.elitehubz.*`,租户后台「限额」页,与 `gameLimits` 同一页同一 PUT):只有前三个阈值可覆盖(`unanchoredMaxPerTxCents` / `unanchoredMaxPerDayCents` / `negativeBalanceThresholdCents`);留空 = 用平台默认;填了就以租户为准(可松可紧,PO 选 C 的含义就是租户能定自己的数);租户级**不许填 0 = 不限**(要「不限」只能在平台级配)。`pendingRoundHours` / 密钥 / 分成率不给租户覆盖。取值只有一处:`effectiveProviderLimits(tenant, provider)` = 租户覆盖 ?? 平台默认,三个读方(3.2 / 3.3 / 提现入口)都调它,**不许各自拼一遍**。

**每个字段的读方在同一张单里交付,少一半不合入**(假配置面判据);`configAudit.ts` 的标签表同批加行,让改动进审计。

## 4. 验收标准(收口考纲;每条可判定,须开浏览器的标 🖥)

- [ ] A1:五子类型 + Resettle + Reopen 各有 E2E 正向一条;Cancel round 退本金收派彩后余额为负且 `allowNegative` 只在这些路径出现(`grep -n allowNegative src/integrations/elitehubz/wallet.ts` 的每一处都在退款族函数内);多笔退款第三笔超额被拒;退款后打码 / 经验 / 返佣 / 返水四样反转(`reverseRoundEffects` 的返回值断言,不许只断余额)
- [ ] A2:超阈单笔 / 超阈日累计 / 未超阈 三条各一;超阈后 `RiskFlag` 一行 + 玩家 `fundsHoldReason='unanchored_credit'` + 提现被拒并透出原因;🖥 后台用户详情「解除」后能提现
- [ ] A3:余额压到 ≤ 阈值 → 保护态 + 拒下注 301 + 落低余额信号;充值抵平 → 三列清空、能下注;🖥 玩家账户页看得见状态行(昼夜)
- [ ] A4:🖥 悬单页签列出 25 小时前的裸 BET;作废后账本 `ADJUSTMENT` 一条、局锚标已取消;对方随后派彩被拒并计数
- [ ] A5:`/refreshtoken` 返新令牌且旧令牌仍可用到过期;玩家会话失效后返 203;时钟偏差 6 秒 → 告警行;副密钥签的请求通过、两把都不对的拒
- [ ] A6:七个场景逐条独立断言
- [ ] B1:mock 对方 Bet Data 两页 → `ProviderBetOrder` 行数 = 局数;同局第二次不同金额 → 不覆盖 + `tamperCount=1`;对方接口挂 → 服务状况页该行黄
- [ ] B2:构造「对方多一局」「我方多一局」「金额不等」各一 → `diffFlag=DIFF` 且 `raw` 里能看到是哪一局;两边全等 → `CLEAN`
- [ ] B3:`e2e-cryptogame-settlement` 原样绿;🖥 结算页切到 EH 显示日单
- [ ] C1:mock `allproviders` 只给 JILI 含 USD → 上架 PRGM 被拒并透出原因;🖥 上架页灰显文案
- [ ] C2:交接文档那一节存在且 `test/handover.test.ts` 绿;入站 IP 变更 → 告警行
- [ ] C3/C4:两份文档存在;`docs:check` 绿;`product-architecture.md` §H 那句过期根因**已加同行勘误、旧说法保留在勘误句内**(**2026-09-06 勘误**:本条原写「§H **不再含**『未登记 Callback URL』」——那与勘误纪律 ②ʸ 打架,删干净会让下一个人不知道旧说法错在哪、为什么改,而守卫正是按行滤「勘误」的;裁决 D-29 判按派单,验收以 task-17 第 4 节为准)
- [ ] 隔离:每条新查询带 `tenantId`(`tenantScopeGuard` 绿);Bet Data 拉取是跨租户全局任务 → `crossTenantSweeps.ts` 登记并写理由
- [ ] 资金:每笔凭证借贷相抵;负余额只在 P-6 四条路径 + Resettle 收回那一半出现;`ledgerAudit` 五条不新增报警
- [ ] 权限:悬单作废只有 `providers.void`(或 PO 定的键)可点;租户超管点不到

## 5. 影响模块 / 改动点(对照 `change-map.md`「改下注结算」「新增三方游戏厂商」两行)

- [ ] 数据模型:`User` 三列(3.3)· `ProviderVendor` 新表(C1)· `RiskFlag.type` 两个新字面(注释)· `ProviderTransaction.type` 加 `CREDIT` 字面 → `generate` + **两库 `db push`** + `data-model.md`
- [ ] 服务:`src/lib/ehRefundSpec.ts` · `fundsHoldSpec.ts` / `fundsHold.ts` · `unanchoredCreditSpec.ts` · `pendingRounds.ts` · `providerReconcile.ts` · `providerSettlementCore.ts` · `elitehubzOrders.ts`;改 `withdrawals.ts` · `deposits.ts` · `risk.ts` · `cryptogameSettlement.ts`(薄壳)· `scheduler.ts` · `cronDegraded.ts` · `crossTenantSweeps.ts` · `providerIntegrationSpec.ts` · `configAudit.ts`
- [ ] 适配器:`src/integrations/elitehubz/{wallet,client,spec,catalog}.ts` + 新 `betdata.ts`;路由 `REJECTED_ACTIONS` 逐个摘
- [ ] 接口:`/api/admin/provider-settlement/**`(悬单 / EH 页签)· `/api/platform/providers/**`(新字段经既有写入口)· `/api/admin/users/**`(解除保护)· 上架接口(币种闸)· `/api/wallet`(T02 已加字段)
- [ ] 后台 UI:`/platform/providers`(卡上默认值)· 租户后台「限额」页(三个覆盖字段,Q2=C)· `/platform/provider-settlement`(供应商切换 + 悬单页签)· 用户详情抽屉(状态 + 解除)· 上架页(灰显)· 服务状况页(时钟偏差 / IP 变更 / Bet Data 行)
- [ ] 玩家 UI:账户页状态行;提现页拒绝文案
- [ ] 权限:`providers.void`(或复用)· `PLATFORM_MENUS` · 角色模板;`AdminShell` 图标不需新页
- [ ] 连带:`ProviderTransaction.type` 新值 → 报表 / 返佣 / 打码 / `adminRoundList` 的 type 过滤逐个数;`RiskFlag.type` 新值 → `riskTypeLabel` 标签表;事件:退款族不重发 `round.settled`;`retiredMechanisms` 无涉
- [ ] 文档:`product-architecture.md`(EH 状态 + §H 勘误)· `flows.md`(退款族 / 无锚入账 / 资金保护态三条链)· `integrations.md`(EH 节 + 「没有退款动词」那句改掉)· `handover-deployment.md`(白名单 / 换钥 / 新任务)· `knowledge-base-player.md`(资金保护态口径,不写数值)· `features.gen.py` · `CHANGELOG.md` · `.claude/rules/money-and-ledger.md`(资金保护态一节)

## 6. 数据 / 隐私 / 合规

- 对方 `Reason` / 促销名原样存,不含个人数据;副密钥走 `secretBox`,连超管不回显;Bet Data 里的 `PlayerCode` 是我方 userId,不是对方用户数据。
- 地理封锁不在本 PRD;KYC 永久不做(ADR-31)。

## 7. 风险与回滚

| 风险 | 处置 |
|---|---|
| 退款族算错方向(收回派彩写成退本金) | 纯层 `ehRefundSpec` 单测按对方 §2.7 / §2.12 的四个 Explainer 逐个复算余额;E2E 断余额而不只断「没抛」 |
| 无锚入账被当营业额算进返佣 / 返水 | 新 `type=CREDIT`,所有营业额聚合按 `BET` 过滤;数同类时把每个 `type IN` 列出来 |
| 资金保护态漏读(某条路径没判) | 三家 deduct + 提现各钉一条接线守卫;「至少有一处」不算 |
| B3 抽通用层把 cg 结算改坏 | `e2e-cryptogame-settlement` 原样绿是硬闸;抽取只搬不改行为 |
| schema 三处改动与别的会话撞 | T05 与 T15 串行;`db push` 前 `git diff HEAD -- prisma/schema.prisma` 为空 |
| 回滚 | 新列可空、新表独立、新字面向后兼容;适配器动词可逐个放回 `REJECTED_ACTIONS` |

## 8. 测试要点

- 纯层:`ehRefundSpec` · `fundsHoldSpec` · `unanchoredCreditSpec` · `providerReconcile`(勾对三类)· `providerSettlementCore`(与 cg 现有单测同输入同输出)
- E2E:`e2e-elitehubz.ts` ⑨–⑮(块 A)· 新 `e2e-elitehubz-reconcile.ts`(mock Bet Data,块 B)· `e2e-cryptogame-settlement` 回归
- 守卫:`allowNegative` 只在退款族函数内 · 阈值字段有读方 · `REJECTED_ACTIONS` 与 `UNSUPPORTED_SINKS.shape` 同步 · 接线守卫逐处

## 9. 定稿前自查 + 指挥官自定项

- [ ] 正确性/资损:退款族每个子类型有 E2E;并发两笔退款靠锁原行 + Σ 复检;无锚入账幂等靠 `txRef`
- [ ] 与既有模块:§0 表逐行核过,没有第二套冲正 / 风控 / 告警 / 日对账
- [ ] 改动点连带:§5 的 `type` 新值数同类由 T05 执行时 grep 列全
- [ ] 边界/失败/权限/隔离:见 §4 末四条

**指挥官自定的四个小项**(都有先例或不改玩家所见;PO 可在战役循环里推翻,推翻登记进裁决台账):
1. 3.2 未超阈的无锚入账**留** LOW 级风控留痕,不进未处置清单;
2. 3.4 作废用**新权限键** `providers.void`;
3. 3.6 0 元 Win **跳过**,只发完结事件;
4. C1 存量已上架但不支持本站币种的游戏**标黄不动**。
