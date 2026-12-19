# P4b · 「我的 · 数据概览」两列口径摸底:让玩家现金钱包增加的入账路径

> 战役「新玩家前端 /v2 接入」· 任务卡 `task-P4b-我的数据两列口径摸底.md` · 背景 D-680 / D-683(PO 定方向 A:按「这段时间**实际入账到玩家钱包**的」算,按入账时间、租户时区切日,窗口同「实际盈亏」的 `v2MePeriodWindow`,`src/components/v2/pages/me/meView.ts:85`)。
> 本单**只读**:没改代码、没起服务、没连库。下文所有结论来自读代码与 `prisma/schema.prisma`,行号以派单提交 `371e453` 为准。
> 「现金钱包」= 玩家的 `USER` 账户(可用余额);`BONUS` 是锁定奖金,`REFERRAL` 是推广佣金待领,`RAKEBACK` 枚举还在但今天**没有任何写入方**(`schema.prisma:1455`,全仓 `type: 'RAKEBACK'` 零命中)。

## 0. 先给产品负责人的一句话

平台里让玩家可用余额增加、又不是充值 / 游戏派彩 / 提现退回的入账,今天在写的一共 **12 种**(下表 R1–R12;R13 是已停写的存量 reason,只为口径不漏),另有 6 种是「钱先进锁定 / 待领账户,之后才进余额」的前一步(R14–R19,不算入账,写出来是为了说明不会数两次)。
其中 **7 条需要 PO 定归哪一列**(签到、VIP 礼金、推广里程碑、亏损返现、锁定奖金转可用、人工调额、三方促销派奖),原文集中在 §2;其余有明显答案。

## 1. 路径总表

表头按任务卡固定。「入账发生在哪」先写记账那一行,再写是谁调到它。「痕迹」里 ✅租户 ✅时间 表示这张表 / 这条分录自己带租户和入账时间列。

| 路径(玩家看到的叫法) | 入账发生在哪(文件:行号) | 进的是哪个账户 | 落了哪些可查询的痕迹(表 / 字段 / 分录 metadata,带租户与入账时间吗) | 建议归哪列 | 建议理由 | 需要 PO 定吗 |
|---|---|---|---|---|---|---|
| **R1 返水领取**(余额记录:「返水领取」) | 记账 `src/lib/rewards.ts:208`(`move`)← `postClaimPayout` `src/lib/rewards.ts:370` ← `claimRebate` `src/lib/rebateClaim.ts:95` | 现金(`EXTERNAL → USER`) | 分录 `JournalEntry.type=ADJUSTMENT`,`metadata.reason='rebate_claim'`,`metadata.claimAnchor/amount/rows`;`Posting`(玩家 USER 账户,正数)。✅租户(`JournalEntry.tenantId`)✅时间(`JournalEntry.createdAt` / `Posting.createdAt`)。`RebateSettlement.claimedCents` 被回写,但**没有领取时间**(`updatedAt` 计提也会动) | 返水返佣 | PO 定义原文「已领取入账的返水」 | 否 |
| **R2 推广佣金领取**(余额记录:「推广佣金到账」) | 记账 `src/lib/rewards.ts:338`(`claimClaimable`)← `claimReferral` `src/lib/referrals.ts:204` | 现金(`REFERRAL → USER`) | 分录 `ADJUSTMENT`,`metadata.reason='referral_claim'`(只有这一个字段,无 reference);`Posting` 玩家 USER 账户正数。✅租户 ✅时间。不落 `RewardGrant` | 返水返佣 | PO 定义原文「已入账的推广返佣」;领取那一刻才进余额 | 否 |
| **R3 活动现金奖励 · 事件触发**(充值 / 投注 / 注册登录等事件,余额记录:「活动现金奖励」) | 记账 `src/lib/rewards.ts:208` ← `creditCash.grant` `src/lib/rewards.ts:228` ← `runExecutorForEvent` `src/lib/promoExecutor.ts:566` | 现金(`EXTERNAL → USER`) | 分录 `metadata.reason='promo_cash'`、`metadata.promoRule`;`RewardGrant`(`primitive='creditCash.grant'`,`sourceType='promo'`,`ruleId` 非空,`amountCents`)。✅租户 ✅时间(两处都有) | 彩金优惠 | PO 定义原文「已入账的活动奖励」 | 否 |
| **R4 活动现金奖励 · 进度 / 挑战达标** | 记账同上 ← `src/lib/promoExecutor.ts:951`(`advanceMatched` 里的发放回调) | 现金 | 同 R3(`reason='promo_cash'`,`RewardGrant.sourceType='promo'`) | 彩金优惠 | 同 R3 | 否 |
| **R5 活动奖金 · 运营手动发放(现金档)**(余额记录:「活动奖金」) | 记账同上 ← `grantByRuleInvocation` `src/lib/promoInvocationExecutor.ts:208` | 现金 | 分录 `metadata.reason='bonus_grant'`(⚠️ 同一个 reason 也用于锁定奖金发放,那条落在 BONUS 账户,见 R14 —— **按账户类型区分**);`RewardGrant`(`creditCash.grant`,`sourceType='promo'`,`ruleId` 非空)。✅租户 ✅时间 | 彩金优惠 | 是活动规则发出的钱,只是由运营点「发放」 | 否 |
| **R6 每日签到**(余额记录:「签到奖励」) | 记账同上 ← `claimCheckin` `src/lib/checkin.ts:165` | 现金 | 分录 `metadata.reason='checkin'`;`RewardGrant`(`creditCash.grant`,`sourceType='checkin'`,`ruleId` 空);`CheckinClaim(tenantId,userId,dateKey,grantId,createdAt)`。✅租户 ✅时间 | 彩金优惠(推荐) | 平台送的、与输赢和推广无关的钱,性质最接近「优惠」;玩家手册把签到放在「优惠 → 签到」(`docs/knowledge-base-player.md:1186`) | **是**:签到奖励算 A 彩金优惠 / B 返水返佣 / C 两列都不算?推荐 A |
| **R7 VIP 礼金 · 免打码**(升级 / 周 / 月 / 生日礼金,余额记录:「VIP 礼金」) | 记账同上 ← `grantVipReward` `src/lib/vipRewards.ts:86` | 现金 | 分录 `metadata.reason='vip_reward'`、`rewardType/periodKey/tierLevel`;`RewardGrant`(`creditCash.grant`,`sourceType='vip_levelUp'/'vip_weekly'/'vip_monthly'/'vip_birthday'`);`VipReward(tenantId,userId,type,periodKey,amountCents,journalId,createdAt)`。✅租户 ✅时间 | 彩金优惠(推荐) | PO 给「返水返佣」的定义只有返水 + 推广返佣,礼金不在其中;它是平台按等级送的钱 | **是**:VIP 礼金算 A 彩金优惠 / B 返水返佣 / C 都不算?推荐 A(注意:余额记录的分组今天把礼金和返水放在同一个「VIP·返水」筛选里,`src/lib/ledgerCategorySpec.ts:20`) |
| **R8 推广里程碑奖励 · 现金档**(邀请满 N 人,余额记录:「推广里程碑奖励」) | 记账同上 ← `awardMilestonesFor` `src/lib/referrals.ts:371` | 现金 | 分录 `metadata.reason='referral_milestone'`、`metadata.threshold`;`RewardGrant`(`creditCash.grant`,`sourceType='referral_milestone'`);`ReferralMilestoneAward(tenantId,userId,threshold,amountCents,createdAt)`。✅租户 ✅时间 | 返水返佣(推荐) | 玩家在推广页上看到它,和佣金是同一个推广计划;租户报表「忠诚度成本」也把里程碑和返佣并排(`src/lib/tenantReports.ts:545`) | **是**:推广里程碑奖励算 A 返水返佣 / B 彩金优惠 / C 都不算?推荐 A |
| **R9 亏损返现(救援金)/ 周期结算类活动现金**(余额记录:「亏损返现」) | 记账同上 ← `grantSweepAward` `src/lib/promoGrantCore.ts:150`(定时结算 `promoSweepExecutor.ts:206`、申请审批后 `promoApplicationExec.ts:73` 两个调用方) | 现金 | 分录 `metadata.reason='cashback'`;`RewardGrant`(`creditCash.grant`,`sourceType='promo'`,`ruleId` 非空);**另写一条占位 `BonusGrant`**(`status='COMPLETED'`,`sourceType='cashback'`,`convertedCents=amountCents`,`ruleId` 非空,`src/lib/promoGrantCore.ts:170`)。✅租户 ✅时间。⚠️ 周期活动的人群除「净亏」外还有「净充值」(`src/lib/cashback.ts:253-255`),两者发现金都写 `reason='cashback'` | 彩金优惠(推荐) | 它由活动规则发出、在优惠页报名 / 展示;「返水」在本平台专指按有效投注计提的那一种(R1) | **是**:亏损返现(含按净充值结算的周期活动现金)算 A 彩金优惠 / B 返水返佣?推荐 A |
| **R10 锁定奖金打码完成转可用**(余额记录:「奖金到账」) | 记账 `src/lib/bonus.ts:65`(`resolveCompletedInTx`)← 下注记打码 `recordWagering` `src/lib/bonus.ts:195` 与 `src/lib/bonus.ts:228` | 现金(`BONUS → USER`,超过 `maxConvert` 的部分 `BONUS → EXTERNAL` 没收) | 分录 `metadata.reason='bonus_convert'`、`metadata.grantId`,幂等键 `bonus:convert:{grantId}`;`BonusGrant.status='COMPLETED'`、`convertedCents`(实际进余额的数)、`completedAt`、`resolveJournalId`、`sourceType`(promo / vip_* / referral_milestone …)、`ruleId`。✅租户 ✅时间 | 彩金优惠(推荐,按转可用时算、按 `convertedCents`) | PO 方向是「实际入账到钱包」—— 锁定奖金发放时并没进钱包(R14–R16),转可用这一刻才进;来源可以是活动 / VIP / 里程碑,玩家统一叫它「彩金」(`docs/knowledge-base-player.md:1326`) | **是**:锁定奖金 A 打码完成转可用时算、一律归彩金优惠 / B 转可用时算、按来源归列(VIP / 里程碑随 R7 / R8)/ C 发放时就算?推荐 A |
| **R11 管理员调整(加钱)**(余额记录:「管理员调整」) | 记账同上 ← `adjustUserBalance` `src/lib/adminAdjust.ts:109`(直接调与审批后执行两个入口) | 现金 | 分录 `metadata.reason='admin_adjust'`、`by/opReason/opRef`;`RewardGrant`(`creditCash.grant`,`sourceType='admin_adjust'`);审计 `user.adjust`。✅租户 ✅时间 | 都不算(推荐) | 人工调额是补偿 / 纠错,不是返水也不是优惠;算进去会让一次纠错在玩家面前显示成「优惠」 | **是**:管理员加钱 A 两列都不算 / B 算彩金优惠?推荐 A |
| **R12 三方游戏商促销派奖 / 直接加钱**(EliteHubz `/promowin` 正数、`/wallet` Credit;余额记录:「调整」) | 记账 `src/integrations/elitehubz/wallet.ts:1807`(`ehUnanchoredCall`)← `ehPromoWin` `:1760` / `ehWallet` `:1745` | 现金(`HOUSE → USER`) | 分录 `ADJUSTMENT`,`metadata.provider/direction='credit'/startBalance/endBalance` + 对方原文;`ProviderTransaction(type='CREDIT', tenantId, userId, amount, createdAt)`。✅租户 ✅时间。**它已经算在「实际盈亏」里**:`CREDIT` 进派彩桶(`src/lib/providerTxnNet.ts:83`),`memberMoneyTotals` 用它(`src/lib/memberMoneyTotals.ts:53`) | 都不算(推荐) | 再算进彩金优惠就和实际盈亏数了两次;要挪就得改实际盈亏的口径(P4 已合) | **是**:三方游戏商发的促销奖金 A 留在「实际盈亏」、两列都不算 / B 挪进彩金优惠(同时从实际盈亏剔除)?推荐 A |
| **R13 存量返水 / 每日奖励**(余额记录:「VIP 返水」「返水到账」「每日奖励」) | **今天没有写入方**:`reason='rebate'`(领取制前逐笔入账,2026-07-13 停写)、`'rakeback'` / `'rakeback_claim'`(旧返水体系,07-12 退役)、`'daily_bonus'`;只剩标签 `src/lib/ledger.ts:253`、`:272-275` 与口径表 `src/lib/ledgerCategorySpec.ts:46` | 现金 | 分录 `metadata.reason` 上述值。✅租户 ✅时间 | rebate 家族 → 返水返佣;`daily_bonus` → 随 R6 | 与后台资金汇总的「返水已到账」同一口径(`REBATE_CREDIT_REASONS`)。停写已逾 5 个月,近 7 天窗口里不会出现;写进口径只为不漏 | 否 |

### 前一步(不进现金,写出来是为了证明不会数两次)

| 路径(玩家看到的叫法) | 入账发生在哪(文件:行号) | 进的是哪个账户 | 落了哪些可查询的痕迹 | 建议归哪列 | 建议理由 | 需要 PO 定吗 |
|---|---|---|---|---|---|---|
| **R14 活动锁定奖金发放**(「我的奖金」里出现一笔待打码) | 记账 `src/lib/rewards.ts:208` ← `grantLockedBonus` `src/lib/rewards.ts:239` ← `src/lib/promoExecutor.ts:546` · `:942` · `src/lib/promoInvocationExecutor.ts:198` · `src/lib/promoGrantCore.ts:130` | BONUS 锁定 | 分录 `reason='bonus_grant'`(落 BONUS 账户);`RewardGrant(primitive='grantLockedBonus', sourceType='promo')`;`BonusGrant(status='ACTIVE', createdAt)` | 都不算(这一步) | 没进钱包;进钱包在 R10 | 随 R10 那题 |
| **R15 VIP 礼金 · 需打码** | 同上 ← `src/lib/vipRewards.ts:99` | BONUS 锁定 | 同 R14,`sourceType='vip_<kind>'`;`VipReward.grantId` | 都不算(这一步) | 同 R14 | 随 R10 那题 |
| **R16 推广里程碑 · 锁定档** | 同上 ← `src/lib/referrals.ts:358` | BONUS 锁定 | 同 R14,`sourceType='referral_milestone'` | 都不算(这一步) | 同 R14 | 随 R10 那题 |
| **R17 推广佣金计提**(推广页「待领取」涨了) | 记账 `src/lib/rewards.ts:208` ← `accrueClaimable` `src/lib/rewards.ts:320` ← `src/lib/referralDaily.ts:206` | REFERRAL 待领 | 分录 `reason='referral_commission'`、`reference='referral-day:{dateKey}'`;`RewardGrant(primitive='accrueClaimable', sourceType='referral')`;`ReferralDailyEarning`(按 `dateKey`) | 都不算(这一步) | 没进钱包;进钱包在 R2 | 否 |
| **R18 返水计提**(返水页「可领取」涨了) | **不记账**:只累加 `RebateSettlement.rebateCents`(`src/lib/rebateAccrual.ts:51` 注释) | 账本外计数器 | `RebateSettlement(tenantId,userId,dateKey,rebateCents,claimedCents)` | 都不算(这一步) | 没进钱包;进钱包在 R1 | 否 |
| **R19 费率加成额度**(活动送「返水 / 返佣加成」) | 不记账:`grantRateBoost` `src/lib/rewards.ts:312`(记账回调返回空) | 无 | `RewardGrant(primitive='grantRateBoost')` + `PromoRateBoost` | 都不算 | 它是承诺,不是钱;多出来的部分在 R17 / R18 计提时并入,最终经 R1 / R2 入账 | 否 |

**人工入账**(运营「确认到账」「手工补记」「SGPay 反查」):全部经 `deposits.ts` 的三条充值入账(`src/lib/manualDepositRun.ts:256` · `:262` · `:315` · `:556`,`src/lib/manualDeposit.ts:189`),分录 `type=DEPOSIT` —— **是充值**,已在 `memberMoneyTotals.depositCents`,两列都不算,不需 PO 定。

## 2. 需要 PO 定的 7 条(原文)

1. **R6 签到**:签到奖励算 A 彩金优惠 / B 返水返佣 / C 两列都不算?推荐 A。
2. **R7 VIP 礼金(免打码)**:VIP 礼金算 A 彩金优惠 / B 返水返佣 / C 都不算?推荐 A。
3. **R8 推广里程碑(现金档)**:推广里程碑奖励算 A 返水返佣 / B 彩金优惠 / C 都不算?推荐 A。
4. **R9 亏损返现**:亏损返现(含按净充值结算的周期活动现金)算 A 彩金优惠 / B 返水返佣?推荐 A。
5. **R10 锁定奖金**:A 打码完成转可用时算、一律归彩金优惠 / B 转可用时算、按来源归列 / C 发放时就算?推荐 A。
6. **R11 管理员加钱**:A 两列都不算 / B 算彩金优惠?推荐 A。
7. **R12 三方游戏商促销奖金**:A 留在「实际盈亏」、两列都不算 / B 挪进彩金优惠(同时从实际盈亏剔除)?推荐 A。

全按推荐时,两列的成分是:
- **返水返佣** = R1 返水领取 + R2 推广佣金领取 + R8 里程碑现金 + R13 存量返水(rebate 家族)
- **彩金优惠** = R3 + R4 + R5 活动现金 + R6 签到 + R7 VIP 礼金 + R9 亏损返现 + R10 锁定奖金转可用(`convertedCents`)
- 两列都不算:R11 管理员调整、R12 三方促销(已在实际盈亏)、R14–R19 前一步、充值 / 人工入账、游戏派彩与退款、提现退回

## 3. 同一笔钱会不会被数两次

| 场景 | 记录了几次 | 按哪一步算才只算一次 |
|---|---|---|
| 推广佣金:先计提(R17,`EXTERNAL → REFERRAL`),后领取(R2,`REFERRAL → USER`) | 2 条分录 + `ReferralDailyEarning` + `RewardGrant` | **只算 R2 落在 USER 账户上的那条正数 posting**。计提行(`ReferralDailyEarning` / `RewardGrant.accrueClaimable` / `referral_commission` 分录)一律不读 |
| 返水:先计提(R18,只动 `RebateSettlement`),后领取(R1) | 1 条分录 + 计数器 | **只算 R1 的 `rebate_claim` posting**。不能用 `RebateSettlement.claimedCents`:它按归属日 `dateKey` 存、没有领取时间,与「按入账时间」不是一个口径 |
| 返水领取抵欠款 | R1 一条分录,金额已是净额(欠款行贡献负数,`src/lib/rebateClaim.ts:86-88` 一段) | 直接取 posting 金额,不再另减 |
| 锁定奖金:先发放(R14–R16,`EXTERNAL → BONUS`),后转可用(R10,`BONUS → USER`)或过期 / 撤销(`BONUS → EXTERNAL`,`src/lib/bonus.ts:91`) | 发放 1 条 + 结局 1 条分录,`RewardGrant` + `BonusGrant` 各一行 | 推荐(R10 选 A / B)**只算 USER 账户上的 `bonus_convert` posting**(= `convertedCents`,没收部分不算,过期 / 撤销自然是 0)。若 PO 选 C(发放时算),则改读 `BonusGrant.amountCents`(按 `createdAt`,只取 `ACTIVE/COMPLETED`),且**必须排除 `bonus_convert`**,否则同一笔先算发放再算转可用 |
| `reason='bonus_grant'` 两用:R5 手动发放现金落 USER,R14–R16 锁定发放落 BONUS | 同一个 reason,两种账户 | **按 posting 所在账户类型筛**(只要 `Account.type='USER'`),不能只按 reason |
| 周期返现现金(R9)写了**真分录**又写了**占位 `BonusGrant`**(`COMPLETED`,`convertedCents=amountCents`) | 分录 1 + `RewardGrant` 1 + `BonusGrant` 1 | 若实现从 `BonusGrant.convertedCents` 取「转可用」金额,会把 R9 再数一遍。**走账本(只认 `bonus_convert` 分录)就天然避开**:占位行没有 `bonus_convert` 分录(它的 `resolveJournalId` 指向那条 `cashback` 现金分录)。若必须从 `BonusGrant` 取,要加 `sourceType <> 'cashback'` |
| 现金发放同时落 `RewardGrant` 与分录(R3–R9、R11) | 2 处 | 两个来源**二选一**。若读 `RewardGrant`,必须 `primitive='creditCash.grant'`:这张表还混着 `grantLockedBonus` / `accrueClaimable` / `grantRateBoost`(不动钱)/ `adminAdjust.debit`(**金额为负**,`src/lib/adminAdjust.ts:120-126`) |
| VIP 礼金同时落 `VipReward` / `RewardGrant` / 分录 | 3 处 | 同上二选一。⚠️ 后台资金汇总的 `vipRewardCents`(`src/lib/adminMemberFunds.ts:60`)按 `VipReward.createdAt` 取,**含需打码那部分**(发放即算)—— 与本口径(R7 现金 + R10 转可用)不是一回事,不能直接借用 |
| 三方促销派奖(R12)已在「实际盈亏」 | 1 条分录 + `ProviderTransaction(CREDIT)` | 推荐 R12 选 A:只留在实际盈亏 |

## 4. 现有可复用的读函数

**没有一个函数正好是「单个玩家 × 任意时间窗 × 按入账到钱包、分两列」**。最接近的几个:

| 函数 | 位置 | 它算什么 | 租户作用域怎么带 | 能否直接用 |
|---|---|---|---|---|
| `rebateCreditedCents`(**不导出**) | `src/lib/adminMemberFunds.ts:31` | 一批会员在时间窗里 USER 账户上 `REBATE_CREDIT_REASONS` 分录的合计(= R1 + R13 的返水部分) | `account.findMany({ tenantId, userId in, type:'USER' })` + `posting.groupBy` 里 `journalEntry: { tenantId }` | 形状正对(按 posting、按 USER 账户、按 reason、按窗口);实现单可把它推广成「按 reason 集合分两列」并导出,让后台资金汇总与 /v2 共用一份 |
| `vipRewardCents`(不导出) | `src/lib/adminMemberFunds.ts:60` | `VipReward.amountCents` 按 `createdAt` | `where: { tenantId, userId in }` | 不能:含需打码礼金(发放即算),见 §3 |
| `loyaltyCost` 里的「已到手」那条 SQL | `src/lib/tenantReports.ts:490-496` | 全租户在窗口内 USER 账户正数 posting 按 reason 分组(`rebate_claim/referral_claim/referral_milestone/vip_reward/checkin/cashback/promo_cash`) | `j."tenantId" = ${tenantId}` | 不能直接用(全租户、不分玩家,且漏 R5 的 `bonus_grant` 现金与 R10 `bonus_convert`),但它的 SQL 形状与 reason 集合可借鉴 |
| `netLossByUser` 的两项扣减 | `src/lib/cashback.ts:80-91` | 活动现金(`RewardGrant creditCash.grant` + `ruleId` 非空)与活动锁定奖金(`BonusGrant ACTIVE/COMPLETED`)按 `createdAt` | `where: { tenantId, userId? }` | 不能:锁定奖金按发放算;且见 §6 第 4 条的重复扣减疑点 |
| `getUserLedgerHistory(..., { reasons, from, to })` | `src/lib/ledger.ts:284` | 玩家 USER 账户分页流水,可按 reason 与时间窗筛 | 先 `account.findFirst({ tenantId, userId, type:'USER' })` | 只给列表、不给合计,不适合 |
| `rebateYesterdayCents` / `rebateOverview` | `src/lib/rebateClaim.ts:31` / `:47` | 返水**计提**(按 `dateKey`)/ 累计 | `where: { tenantId, userId }` | 不能:计提口径,不是入账 |
| 推广页按日佣金 | `src/lib/referralPlayerLists.ts:41-109` | `ReferralDailyEarning` 按 `dateKey` | `where` 带 `tenantId` | 不能:计提口径 |

## 5. 查询代价(单个玩家 + 7 天窗口)

**推荐的取法是一条账本查询**:玩家 USER 账户(`Account @@unique([tenantId, type, currency, ownerKey])` 一次定位)在窗口内的正数 posting,join `JournalEntry` 按 `metadata->>'reason'` 分两列(R10 若选 B 还要按 `metadata->>'grantId'` join `BonusGrant.sourceType`)。三个周期可在同一次扫描里用 `FILTER (WHERE p."createdAt" >= …)` 一次取齐。⚠️ 裸 SQL 的时间边界要带 `::timestamptz AT TIME ZONE 'UTC'`(`Posting.createdAt` 是无时区列,`docs/change-map.md:63` ④ 已记的坑)。

各类走哪张表、索引原文:

| 类别 | 走哪张表 | `schema.prisma` 里的 `@@index` 原文 | 有没有「租户 + 玩家 + 时间」索引 |
|---|---|---|---|
| 账本(全部 R1–R13 都能从这里取) | `Posting` → `JournalEntry` → `Account` | `Posting`:`@@index([accountId])`(1504)· `@@index([journalEntryId])`(1505);`JournalEntry`:`@@unique([tenantId, idempotencyKey])`(1480)· `@@index([tenantId, type])`(1481)· `@@index([reference])`(1482);`Account`:`@@unique([tenantId, type, currency, ownerKey])`(1444)· `@@index([userId])`(1445) | **没有**。`Posting` 只有 `accountId` 单列索引 —— 会扫这个玩家 USER 账户**终身全部 posting**(每一注下注、每一次派彩都是一条)再按时间与 reason 过滤。重度玩家的终身 posting 数决定代价。实现单若要稳,可加 `@@index([accountId, createdAt])`(改 schema → C 档,且是大表迁移,属实现层 / 指挥官决定,不是 PO 题) |
| 现金发放(R3–R9、R11) | `RewardGrant` | `@@unique([tenantId, idempotencyKey])`(4173)· `@@index([tenantId, ruleId, userId, createdAt])`(4174)· `@@index([tenantId, userId, createdAt])`(4175) | **有**:`[tenantId, userId, createdAt]` 正好 |
| 锁定奖金转可用(R10) | `BonusGrant`(按 `completedAt`) | `@@unique([campaignId, sourceRef])`(3300)· `@@index([tenantId, status])`(3301)· `@@index([userId, status])`(3302)· `@@index([campaignId])`(3303)· `@@index([tenantId, ruleId, createdAt])`(3305)· `@@index([status, expiresAt])`(3311) | 没有 `completedAt` 索引;`[userId, status]` 可把范围缩到该玩家的 `COMPLETED` 行(行数通常很少) |
| 返水领取(R1) | 只能走账本 | `RebateSettlement`:`@@unique([tenantId, userId, dateKey, groupKey])`(3520)· `@@index([tenantId, userId])`(3521)· `@@index([tenantId, dateKey])`(3522) | 计数器表**没有领取时间**,只能走账本 |
| 推广佣金领取(R2) | 只能走账本 | `ReferralDailyEarning` 是计提表(`@@index([tenantId, referrerId, dateKey])`,446),不记领取 | 只能走账本 |
| 三方促销(R12,若选 B) | `ProviderTransaction` | `@@index([tenantId, userId, createdAt])`(1214)· `@@index([tenantId, createdAt])`(1229) | 有 |
| 签到 / VIP / 里程碑域表(备选) | `CheckinClaim` / `VipReward` / `ReferralMilestoneAward` | `CheckinClaim`:`@@unique([tenantId, userId, dateKey])`(4262);`VipReward`:`@@unique([tenantId, userId, type, periodKey])`(3497)· `@@index([tenantId, userId])`(3498);`ReferralMilestoneAward`:`@@unique([tenantId, userId, threshold])`(460)· `@@index([tenantId, userId])`(461) | 前缀有 `[tenantId, userId]`,无时间列;单玩家行数少,可接受,但不推荐 —— 账本或 `RewardGrant` 已覆盖 |

结论:R1 / R2 必须走账本,而账本那条路今天只有 `accountId` 单列索引;若不想在 /v2 首屏引入「随玩家终身流水增长」的查询,可走混合:现金发放走 `RewardGrant [tenantId, userId, createdAt]`,R10 走 `BonusGrant [userId, status]`,只有 R1 / R2 / R13 走账本(这几类 reason 的 posting 本身很少,但扫描范围仍是该账户全部 posting)。选哪种是实现单的事。

## 6. 与现有文档的差(只记,不改)

1. `prisma/schema.prisma:4161` 注释说 `RewardGrant.primitive` 是 `creditCash.grant | grantLockedBonus | accrueClaimable` 三种;代码今天写 **5 种**:另有 `grantRateBoost`(`src/lib/rewards.ts:296`)与 `adminAdjust.debit`(`src/lib/adminAdjust.ts:123`,金额为负)。
2. `prisma/schema.prisma:4164` 注释列 `deposit|manual|cashback|checkin|milestone|vip|referral|promo`;代码今天写入的 `sourceType` 全集是 **9 个**:`admin_adjust` · `checkin` · `promo` · `referral` · `referral_milestone` · `vip_levelUp` · `vip_weekly` · `vip_monthly` · `vip_birthday`(`vip_${kind}`,`VipRewardKind` 见 `src/lib/vipConfig.ts:122`)。注释里的 `milestone` / `vip` 是旧写法,`admin_adjust` 缺,`deposit` / `manual` / `cashback` 今天无写入方(可能有存量行 —— 本单不连库,未核)。
3. `docs/flows.md:776` 与 `:779-780` 说活动现金与锁定「分两条查、互不重叠」;但周期返现现金(R9)同时写了 `RewardGrant(creditCash.grant, ruleId 非空)` **和** 占位 `BonusGrant(COMPLETED, ruleId 非空)`(`src/lib/promoGrantCore.ts:170-180`),而 `netLossByUser` 的锁定那条(`src/lib/cashback.ts:87-91`)没有排除 `sourceType='cashback'` —— **读代码看,上一期发的返现现金会在下一期的净亏里被扣两次**(返现少发)。本单不修、未实测,报指挥官定是否开单。
4. `test/fundsEntrances.ts:529` 把 `recordWagering` 登记为「内部划转」—— 对平台整体是对的(钱没出平台),但从玩家钱包看,它的 `resolveCompletedInTx` 是**现金增加**(R10)。不是错,是视角不同;实现单引用那张表时别据此把 R10 当成「不进钱包」。
5. `src/lib/rewards.ts:227` 注释「收编签到 / 返现-CASH / 里程碑现金 / VIP 免打码」少列了活动现金(R3–R5)与管理员加钱(R11)。

## 7. 数全的证据

命令与原始输出全量在本地 `.tmp-P4b/verify/count-paths.log`(不入库)。摘要如下。

**测量工具自证**

```
$ grep -rn "postJournal(" src/lib/deposits.ts
566:    const entry = await postJournal(tx, {
854:    const entry = await postJournal(tx, {
1018:    const entry = await postJournal(tx, {
1141:    const entry = await postJournal(tx, {
$ grep -rn "postJournalZZZnotexist(" src | wc -l
0
```

多行兜底(perl 整文件读入,`\bpostJournal\s*(?:<[^>]*>)?\s*\(`,能跨换行、能吃泛型):对探针文件 `x = await postJournal<Foo>(\n tx)\ny= postJournal\n(tx` 输出 `probe=2`;对全 `src` 输出 `total=36`,与单行 grep 的 36 相等 —— 仓库里没有被单行 grep 漏掉的多行写法。

**总数与归类**

```
$ grep -rn "postJournal(" src/lib src/app | wc -l
22
$ grep -rn "postJournal(" src | wc -l
36
```

任务卡给的命令只扫 `src/lib src/app`,得 22(21 个调用 + `ledger.ts:104` 定义本身);但 `src/integrations/`(10 个)与 `src/games/`(4 个)也直接记账,所以按全 `src` 数:**36 = 1 个定义 + 35 个调用点**。

- **在表里的调用点(4 个)**:`rewards.ts:208`(`move`,承载 R1、R3–R9、R11 与 R14–R17)· `rewards.ts:338`(R2)· `bonus.ts:65`(R10)· `elitehubz/wallet.ts:1807`(R12)。
- **不算钱包增加 / 属于充值·派彩·提现(31 个)**:
  - 充值入账 3:`deposits.ts:566` · `:854` · `:1018`(人工入账也走这三处)
  - 从玩家扣钱 / 不碰玩家现金 8:`deposits.ts:1141`(充值冲正)· `withdrawals.ts:353`(提现冻结)· `withdrawals.ts:444`(手续费,`EXTERNAL → HOUSE`)· `adminAdjust.ts:132`(调额扣钱)· `bonus.ts:91`(奖金没收,`BONUS → EXTERNAL`)· `referrals.ts:87`(佣金冲回,`REFERRAL` 账户)· `lottery.ts:638`(六合彩下注)· `cryptogame/wallet.ts:302`(下注)
  - 提现退回 2:`withdrawals.ts:549`(拒绝退回)· `withdrawals.ts:693`(打款失败 / 争议退回,`postPayoutRefund`)
  - 游戏下注 / 派彩 / 退款 18:`games/engine.ts:161` · `:185` · `games/minigames/engine.ts:149` · `:160` · `lottery.ts:685` · `:932` · `:943` · `:1259` · `cryptogame/wallet.ts:400` · `:533` · `elitehubz/wallet.ts:422` · `:597` · `:628` · `:776` · `:905` · `:1394` · `pendingRounds.ts:348`(悬单作废退本金)· `cryptogameRecon.ts:475`(孤儿注退款)
- **等式**:4 + 3 + 8 + 2 + 18 = **35** 个调用点 = 36 − 1(定义)。

`move`(`rewards.ts:208`)是一个调用点、多条路径:它的调用者经四个原语展开 —— `creditCash.grant` 8 处 · `grantLockedBonus` 6 处 · `accrueClaimable` 1 处 · `postClaimPayout` 1 处(`grantRateBoost` 4 处不记账),全部在 §1 两张表里(见 log 的原语调用者清单)。

**`RewardGrant.sourceType` 全集**:写入方只有两处 —— `src/lib/rewards.ts:126`(`claimIdempotency`,取调用方传的 `sourceType`)与 `src/lib/adminAdjust.ts:120`。`grep -rnoE "sourceType: *(\`[^\`]*\`|'[^']*')" src/...` 命中 15 行,去掉读侧(`api/admin/bonus-grants/route.ts:85`、`promoPlayer.ts:726`)与只写 `BonusGrant` 的 `promoGrantCore.ts:177`(`'cashback'`),得 `admin_adjust · checkin · promo · referral · referral_milestone · vip_${kind}`,后者按 `VipRewardKind = 'levelUp' | 'weekly' | 'monthly' | 'birthday'` 展开 = 9 个值。

**与已有数字的差**:`docs/flows.md:1302` 与 `docs/modules.md:74` 写的「三条入账路径」指充值 —— 与上面充值入账 3 个调用点完全对上。`test/fundsEntrances.ts` 登记 41 行(按「导出的记账函数」一行,`入` 23 · `内部划转` 9 · `出` 5 · `出+入` 4),粒度与本文(按调用点 / 按玩家可见路径)不同,无法逐一相减:它把 `creditCash` 一行覆盖 R3–R9、R11 八条路径,又把六合彩撤单 / 派彩 / 作废、提现退回等也算「入」。与本文相关的差只有一处:它把 `recordWagering`(R10)记为「内部划转」,见 §6 第 4 条。
