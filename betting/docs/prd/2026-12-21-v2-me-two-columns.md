# PRD · /v2「我的 · 数据概览」:「返水返佣」「彩金优惠」两列接真实数字 + 三列箭头跳旧页

> 指针(2026-12-24):§3.4「实际盈亏 → `/account`」将由 `2026-12-24-v2-features.md` 改去 `/v2/report`;另两列不变。

> **已批定稿(PO 2026-12-21「按推荐批准」,战役台账 D-715;定稿即冻结,状态见 product-architecture / CHANGELOG)**。原为草稿(指挥官会话 PRD 起草助手,2026-12-21,只读仓库产出,未改任何仓库文件)。
> 依据:PO 第 4 题答「全部按推荐」并确认(`docs/campaigns/2026-12-19-new-ui-v2/closing-decisions.md` §4;战役台账 `plan.md` **D-712**)。
> 口径材料:`docs/campaigns/2026-12-19-new-ui-v2/rewards-credit-map-P4b.md`(下称 **P4b**,行号以其派单提交 `371e453` 为准;本稿另在 `1f44993` 上抽查回读)。
> 档位:**C**(资金口径、玩家可见,跨 lib / 玩家 UI / 测试三层)。

## 先给产品负责人的三句话

1. **玩家会看到什么变了**:新版「我的」页数据概览那 6 个一直显示「—」的格子,会按「今日 / 近 3 天 / 近 7 天」显示真实金额 ——「返水返佣」= 这段时间**真的领到钱包里**的返水、推广佣金和推广里程碑现金;「彩金优惠」= 这段时间**真的进了钱包**的活动现金、签到、VIP 礼金、亏损返现和打码完成转出的奖金。三列标题旁的箭头点了会跳到旧站对应页。
2. **不碰钱**:这是只读展示,不发钱、不改账本、不改「实际盈亏」的算法;口径错了的后果是玩家看到错的数,所以本稿把「同一笔钱不被数两次」「只看本租户」「按租户时区切日」逐条写成可勾的验收。
3. **还要你(PO)和指挥官定的**:见文末「待 PO」三题(批 PRD 时一并回)与「指挥官已定」清单 —— 最要紧的是「彩金优惠」箭头跳哪一页(旧站的「领取记录」页是演示假数据,不能跳)。

## 元信息
- 编号/日期:2026-12-21 · `docs/prd/2026-12-21-v2-me-two-columns.md`
- 提出人 / 负责人:PO(D-712)/ 指挥官会话(战役「新玩家前端 /v2 接入」)
- 定稿日期:2026-12-21(PO「按推荐批准」= 批,待 PO 三题 1A 2A 3A:旧站 / 后台不加列 · 接受 VIP 礼金两边口径不同 · 「彩金优惠」箭头跳 `/bonus`;战役台账 D-715)
- **推翻**:
  - **决策 D-684**(「两列先空着,收尾再定」)—— 已由 D-712 取代。`plan.md` D-684 行已补「已由 D-712 取代」指针。
  - **P4 交付时的代码注释与守卫**:`src/app/v2/me/page.tsx:58`「六格没有现成口径,等 PO 定,页面上保持「—」」、`src/components/v2/pages/me/MePage.tsx:26`、`test/v2Me.test.ts:126-135`(钉「六格仍是占位」)—— 实现单按新决定改期望并写「勘误」注释(规则 ②ʸ:勘误与状态标记分行)。
  - 旧 PRD:无(`docs/prd/2026-12-19-new-ui-v2-integration.md` 未对这两列下过口径,`grep 数据概览|返水返佣|彩金` 零命中)。
- 关联模块:`src/lib/ledger.ts`(账本读侧)· `src/lib/ledgerCategorySpec.ts`(`REBATE_CREDIT_REASONS`)· `src/lib/reportWindow.ts` · `src/components/v2/pages/me/` · `src/app/v2/me/`

## -1. 开工前六问

| # | 问什么 | PO 的答复 |
|---|---|---|
| 1 | 范围 | **已答(D-712 第 4 题)**:只做 /v2「我的」数据概览的两列六格 + 三列箭头(⑧A)+ 实际盈亏负数颜色(⑨A 维持正负同色)。**待 PO**:旧站「我的数据」(`/account` 的 `StatsCard`)和后台资金汇总要不要同步加这两列 —— 推荐**不加**(PO 只问了新版页面;旧站周期是「近 7 天 / 近 30 天 / 累计」,与新版不同,硬加会造出第三套周期) |
| 2 | 归属 | **已定(D-673 ⑤「我的」统计照设计稿)**:格子位置由设计稿定;本需求**无新配置项**,无菜单归属问题 |
| 3 | 口径 | **已答(D-712 主选项 A + 七小项全按推荐;方向源自 D-683)**:按「这段时间实际进到玩家钱包(可用余额)的钱」,按入账时间、租户时区切日,与「实际盈亏」同一时间窗(今日 / 近 3 天 / 近 7 天,左界 = 租户时区含今天往回 N 天的 0 点,右界 = 此刻;`meView.ts` `v2MePeriodWindow`)。周期**锚在日历边界**(租户时区 0 点),不锚「此刻往回 24×N 小时」 |
| 4 | 与既有冲突 | **已答(D-712 ⑦)**:三方游戏商促销奖金留在「实际盈亏」,两列不算 —— 不改已上线的实际盈亏口径。**待 PO 知情**:后台用户详情「资金汇总」里的「VIP 礼金」按**发放**算(含仍需打码那部分,`src/lib/adminMemberFunds.ts:59-67`),而玩家这边按**进钱包**算(免打码礼金当时算、需打码礼金打满转出时才算)—— 同一个玩家,运营看到的礼金数可能大于玩家看到的。推荐接受(两边口径各自有理由,见 §0) |
| 5 | 真金 | **不适用**:只读展示,不发钱、不扣钱、不碰风控闸;没有开关默认值要定 |
| 6 | 存量 | **已答(D-712 合计里的「+ 已停写的旧返水记录」)**:读存量账本分录,不改任何行。停写的旧返水 reason(`rebate` / `rakeback` / `rakeback_claim`)计入返水返佣。**待指挥官**:若采纳 §5 的可选索引,是给账本最大的表 `Posting` 加索引(结构变更,见 §7) |

## 0. 关联与复用

| 已有模块 / 规则 | 关系 | 说明 |
|---|---|---|
| 双分录账本 `Posting` → `JournalEntry` → `Account`(`src/lib/ledger.ts`) | **复用(唯一取数源)** | 两列全部从玩家 `USER` 账户(可用余额)上的分录取,按分录 `metadata.reason` 归列。不读 `RewardGrant` / `BonusGrant` / `VipReward` 等域表 —— 理由见 §3.2「不数两次」 |
| `REBATE_CREDIT_REASONS`(`src/lib/ledgerCategorySpec.ts:46`) | **复用** | 返水家族 reason 只此一份(后台资金汇总「返水到账」同用);新口径表 import 它,不手抄 |
| 后台资金汇总 `rebateCreditedCents`(`src/lib/adminMemberFunds.ts:31`,不导出) | **借形状,不合并** | 同为「USER 账户 × reason × 时间窗」的分录合计,但它按会员分、不按列分、不分三期。本单不改后台(范围外);**两套并存三件事**见 §3.5 |
| 「实际盈亏」`memberMoneyTotals(…).netCents`(`src/lib/memberMoneyTotals.ts`) | **不动** | 三方促销派奖(`ProviderTransaction CREDIT`)已在其派彩桶里(P4b R12;`providerTxnNet.ts`),D-712 ⑦ 定留在这里 |
| 时间窗 `v2MePeriodWindow`(`src/components/v2/pages/me/meView.ts`)← `reportWindow.tzWindowStartUtc` | **复用** | 两列与实际盈亏用**同一个**窗口函数,不另写切日 |
| 裸 SQL 时间边界 `::timestamptz AT TIME ZONE 'UTC'`(`reportWindow.ts` `tzShiftMinutes` 注释;`docs/change-map.md` 已记) | **复用规矩** | `Posting.createdAt` 是无时区列,若用裸 SQL 边界必须这样写,否则生产会话时区(UTC+8)下整整偏 8 小时且零报错 |
| 租户报表「忠诚度成本 · 已到手」(`src/lib/tenantReports.ts:490-496`) | **借形状** | 同一条「USER 账户正数分录按 reason 分组」SQL 形状;它全租户、不分玩家,且不含 `bonus_grant` 现金(R5)与 `bonus_convert`(R10),不能直接用 |
| /v2 取数方式 D-661(服务端组件直接调 lib,不新增玩家接口) | **复用** | 两列在 `src/app/v2/me/page.tsx` 服务端取,与实际盈亏三格同一处;**不新增接口** |
| /v2 跳旧页先例(优惠卡 → `/promotions`,`OffersPage.tsx:242-244` 整页跳转) | **复用** | 三列箭头同一做法:`window.location.assign`(软跳转不换根布局,旧页会丢旧站顶栏 / 底栏,T09b #17 实机截到过) |
| 「隐藏金额」眼睛(X9 #27:同屏所有金额一起藏,`v2MaskMoney`) | **复用** | 两列金额必须同样过 `v2MaskMoney` |

> 判据:本需求**没有**另造一套「进钱包」判定 —— 判定就是「USER 账户上这条分录的 reason 属于哪一组」,reason 归组表只有一份(§5 纯模块)。

## 1. 背景与问题

/v2「我的」页数据概览是 3 列 × 3 个周期的表。「实际盈亏」三格已接真实数(D-681);「返水返佣」「彩金优惠」六格自 P4 交付起一直是「—」,因为平台没有「按今日 / 近 3 天 / 近 7 天给玩家看」的现成口径(D-680)。摸底 P4b 已把所有让玩家可用余额增加的入账路径数全(12 种在写 + 1 种已停写 + 6 种「前一步」),PO 已逐项拍板归属(D-712)。另有实机清单 #26:三列箭头点了没反应。

## 2. 目标与非目标

- **目标(可衡量)**:
  - 两列六格显示真实金额,口径 = §3.1 归列表;同一笔入账只出现在一列、只算一次。
  - 三列箭头可点,整页跳旧站对应页(§3.4)。
  - 「实际盈亏」负数颜色维持现状(正负同色,⑨A)。
- **非目标(明确不做)**:
  - 不改「实际盈亏」口径(三方促销仍在其中,⑦A)。
  - 不改旧站「我的数据」、后台资金汇总、租户报表的任何数字(若 PO 要同步,另开单)。
  - 不发钱、不写账本、不改任何发放 / 领取路径。
  - 不新增玩家接口(D-661)。
  - 不为两列另造缓存 / 物化表 / 日汇总表。
  - 不修 P4b §6 列的文档差(第 3 条已由 X1 修掉,见 `docs/flows.md` 勘误 2026-12-19;其余属文档单)。

## 3. 功能与规则

### 3.1 归列表(PO 已定,D-712)

「进钱包」= 分录落在**该玩家本租户、币种 `USD`(`money.ts` `ACCOUNT_CURRENCY`)的 `USER` 账户**上;「入账时间」= 该分录的 `Posting.createdAt`。P4b 编号沿用。

| 编号 | 玩家看到的叫法 | 账本识别(USER 账户上的分录 `metadata.reason`) | 归哪列 | 依据 |
|---|---|---|---|---|
| R1 | 返水领取 | `rebate_claim` | **返水返佣** | D-683 定义原文 |
| R2 | 推广佣金到账 | `referral_claim` | **返水返佣** | D-683 定义原文 |
| R8 | 推广里程碑奖励(现金档) | `referral_milestone` | **返水返佣** | D-712 ③ |
| R13a | 旧返水(已停写) | `rebate` · `rakeback` · `rakeback_claim`(= `REBATE_CREDIT_REASONS` 去掉 `rebate_claim`) | **返水返佣** | D-712 合计「+ 已停写的旧返水记录」 |
| R3 R4 | 活动现金奖励(事件 / 进度达标) | `promo_cash` | **彩金优惠** | D-683 定义原文 |
| R5 | 活动奖金 · 运营手动发放现金档 | `bonus_grant`(**仅 USER 账户上的**;同 reason 的锁定发放落在 BONUS 账户,天然不在查询面) | **彩金优惠** | P4b R5;D-712 合计「活动现金」 |
| R6 | 签到奖励 | `checkin` | **彩金优惠** | D-712 ① |
| R7 | VIP 礼金(免打码) | `vip_reward` | **彩金优惠** | D-712 ② |
| R9 | 亏损返现 / 按净充值结算的周期活动现金 | `cashback` | **彩金优惠** | D-712 ④ |
| R10 | 锁定奖金打码完成转可用 | `bonus_convert`(USER 那条 posting = 实际转入额 `convertedCents`;超 `maxConvert` 被没收的部分落 EXTERNAL,不算) | **彩金优惠** | D-712 ⑤「转可用时算,一律归彩金优惠」 |
| R13b | 旧「每日奖励」(已停写) | `daily_bonus` | **彩金优惠**(指挥官已定,随签到;PO 的两列合计里都没点名它) | P4b R13 建议「随 R6」 |
| R11 | 管理员调整(加钱) | `admin_adjust` | **两列都不算** | D-712 ⑥ |
| R12 | 三方游戏商促销派奖 / 直接加钱 | (分录无 `reason`,带 `provider` / `direction='credit'`) | **两列都不算**(留在实际盈亏) | D-712 ⑦ |
| R14–R16 | 锁定奖金发放(活动 / VIP 需打码 / 里程碑锁定档) | 落 BONUS 账户 | **都不算**(进钱包在 R10) | P4b §1 前一步 |
| R17 | 推广佣金计提 | 落 REFERRAL 账户 | **都不算**(进钱包在 R2) | 同上 |
| R18 | 返水计提 | 不记账(只动 `RebateSettlement`) | **都不算**(进钱包在 R1) | 同上 |
| R19 | 返水 / 返佣加成额度 | 不记账 | **都不算** | 同上 |
| — | 充值(含人工确认到账 / 补记 / 反查)、游戏派彩与退款、提现退回 | `type=DEPOSIT` / `PAYOUT` / 提现退回等 | **都不算** | P4b §1 末段、§7 |

**合计**(与 D-712 原文对照):返水返佣 = R1 + R2 + R8 + R13a;彩金优惠 = R3 + R4 + R5 + R6 + R7 + R9 + R10(+ R13b 若指挥官确认)。

**取「带符号合计」还是「只取正数」**:取**带符号合计**(与后台 `rebateCreditedCents` 同一取法)。今天上面这些 reason 在 USER 账户上**没有任何负数写入方**(返水领取金额恒 > 0,`src/lib/rebateClaim.ts:87`「`amount <= 0n` 直接拒」;佣金冲回落 REFERRAL 账户;调额扣钱用 `admin_adjust`;奖金没收落 BONUS→EXTERNAL),两种取法今天结果相同;将来若有人给这些 reason 写冲正,带符号合计会把冲正抵掉,符合「实际进钱包」。

### 3.2 同一笔钱不被数两次(证据引 P4b §3)

| 风险场景 | 记了几处 | 本口径怎样只算一次 |
|---|---|---|
| 推广佣金先计提(REFERRAL)后领取(USER) | 2 条分录 + `ReferralDailyEarning` + `RewardGrant` | 只读 USER 账户,计提那条在 REFERRAL 账户,不在查询面 |
| 返水先计提(只动 `RebateSettlement`)后领取 | 1 条分录 + 计数器 | 只读 `rebate_claim` 分录;**不读** `RebateSettlement.claimedCents`(按归属日存、没有领取时间) |
| 锁定奖金先发放(BONUS)后转可用(BONUS→USER)或没收(BONUS→EXTERNAL) | 发放 1 + 结局 1 条分录 + `RewardGrant` + `BonusGrant` | 只读 USER 账户上的 `bonus_convert`(= 实际转入额);发放与没收都不碰 USER |
| `bonus_grant` 一个 reason 两种账户(R5 现金进 USER,R14–R16 锁定进 BONUS) | 同 reason | 查询面只有 USER 账户,按账户类型天然分开 |
| 周期返现现金(R9)另写了占位 `BonusGrant(COMPLETED, sourceType='cashback')` | 分录 1 + `RewardGrant` 1 + `BonusGrant` 1 | 走账本只认 `bonus_convert` 分录,占位行**没有** `bonus_convert` 分录(它的 `resolveJournalId` 指向那条 `cashback` 现金分录)→ 天然不重算。**禁止**改成从 `BonusGrant.convertedCents` 取 R10 |
| 现金发放同时落 `RewardGrant` 与分录(R3–R9、R11) | 2 处 | 只取分录;`RewardGrant` 一律不读(那张表还混着不动钱的 `grantRateBoost` 与金额为负的 `adminAdjust.debit`) |
| VIP 礼金同时落 `VipReward` / `RewardGrant` / 分录 | 3 处 | 只取分录;**不借**后台 `vipRewardCents`(按发放算、含需打码) |
| 三方促销已在「实际盈亏」 | 分录 + `ProviderTransaction(CREDIT)` | 分录无 reason,不在两列的 reason 集合里;实际盈亏不改 |
| 两列之间 | — | 两列 reason 集合**不相交**(§5 纯模块 + 单测钉住) |

### 3.3 租户作用域与时区

- **租户**:`tenantId` 只取会话(`signedInHere` 已保证会话租户 = 本域名租户,`page.tsx` 现有那道闸)。查询三处都带租户:`Account.tenantId`、`Account.userId`、`JournalEntry.tenantId`。⚠️ **`Posting` 表自己没有 `tenantId` 列**,`test/tenantScopeGuard.test.ts` 只扫带 `tenantId` 列的模型 —— 这条查询漏写租户时**常驻守卫不会响**,所以验收里单列一条跨租户 E2E。若用裸 SQL,另受 `test/rawSqlTenantGuard.test.ts` 扫描。
- **时区**:窗口 = `v2MePeriodWindow(period, now, tenantTzOffsetMin(tenant))`,与实际盈亏三格**同一次 `now`、同一个函数**。租户时区是固定分钟偏移(无夏令时)。裸 SQL 边界必须 `${d}::timestamptz AT TIME ZONE 'UTC'`;Prisma 类型化查询无此坑。

### 3.4 三列箭头跳旧页(⑧A)

整页跳转(`window.location.assign`,同 `OffersPage.tsx:244` 先例)。旧站与 /v2 同域同会话,跳过去仍是登录态。

| 列 | PO 原话 | 旧站路由核对结果 | 本稿推荐 |
|---|---|---|---|
| 实际盈亏 | 旧「我的数据」 | `/account`(账户总览;「我的数据」卡 `src/app/(member)/account/StatsCard.tsx:225`,手机与电脑都在这页) | **`/account`**(确定) |
| 返水返佣 | 旧返水页 | `/rebate`(返水中心:比例表 + 明细 + 规则,`src/app/(promo)/rebate/page.tsx`);另有子页 `/rebate/detail`(返水明细,含领取记录,`promoRoutes.ts` `PROMO_SUBPAGES`;地址只许经 `rebateDetailHref()` 拼) | **`/rebate`**(PO 原话「旧返水页」字面对应)。**待指挥官确认**:是否改跳 `/rebate/detail`(更贴近「领到了多少」)。注:推广佣金 / 里程碑的旧页是 `/referral`,一个箭头只能去一处 |
| 彩金优惠 | 旧奖金 / 记录页 | ① `/bonus` 奖金中心(真实数据,但只显示**锁定奖金**的打码进度与历史,`src/app/(promo)/bonus/page.tsx`)② `/records`「领取记录」——**演示页,写死的假数据**(`src/app/(promo)/records/page.tsx` → `PromoDemoPage demo="records"`;`promoRoutes.ts` 注释「只有演示数据,不代表真实账户」)③ `/wallet` 交易记录(真实流水,能看到每一笔签到 / 活动现金 / 礼金,但**不能用地址预选「奖励·其它」分组**:`WalletClient.tsx` 的筛选是组件内状态,不读 URL) | **待指挥官确认**,推荐 **`/bonus`**(PO 原话第一个词「奖金」;真实数据)。**`/records` 不许用**(把玩家从真实数字带到假数字)。备选 `/wallet` |

点击热区(我替实现定了,理由:与设计稿元素一一对应、不新增元素):手机端 = 每列「标题 + 箭头」那一行(`.f342`),宽屏 = 每列整个 `<button>`(现在就是按钮但没有动作)。动作名走外壳 `data-action` 机制(如 `legacy/profit` · `legacy/rebate` · `legacy/bonus`),目标地址集中写在一处常量表(同 `V2_OFFERS_LEGACY_HREF` 做法),不在 JSX 里散写。

### 3.5 两套并存(合入清单第 6 条)

本单让「返水到账」在**后台资金汇总**与**玩家 /v2** 各有一次取数:
- **共用的口径(只有一份)**:返水家族 reason = `REBATE_CREDIT_REASONS`;「进钱包」= USER 账户分录。新纯模块 import 前者,不抄。
- **刻意不同**:后台按会员 × (历史累计 / 今日)两列、只算返水、VIP 礼金按发放;玩家按两列 × 三期、礼金按进钱包。理由:后台看运营成本(发出去多少),玩家看自己拿到多少(D-712)。
- **收敛条件**:若 PO 将来要后台也按「进钱包」展示两列,把本单读函数改成收 `userIds[]` 的批量版供后台复用(形状同 `memberMoneyTotalsMany`),届时删 `rebateCreditedCents`。

### 3.6 显示

- 金额走 `money.ts` `formatUsdCents`(玩家端统一带 `$`,`usdDisplayGuard`);两列**不加正号**(设计稿演示值「0.00」不带号;它们正常情况下 ≥ 0,与「实际盈亏」的 `+$` 刻意不同 —— 实际盈亏有正负方向,这两列没有)。零显示「$0.00」(不是「—」:「—」只表示取数失败)。
- 必须经 `v2MaskMoney` 过「隐藏金额」(X9 #27 同屏一起藏)。
- 切周期只在浏览器换显示;「刷新」沿用 `router.refresh()`,服务端重取三列。
- 「实际盈亏」负数颜色不改(⑨A)。

**四格**:

- **幂等**:不适用 —— 只读查询,不写任何行;重复打开 / 刷新是合法的,结果随账本自然变化。
- **运营入口**:不适用 —— 无新配置项、无运营动作。运营要核对某玩家的数,用现有后台「会员账变」(`src/app/admin/member-ledger/`)按 reason 筛即可对上(验收 §4 有一条人工对账)。
- **失败信号**:沿用实际盈亏三格的做法(D-681):某一期取数抛错 → 该格显示「—」+ 服务端 `console.error`(带列名与周期),**不编数、不显示 0**。没有「看起来正常但数不对」的静默路径之外的新增路径;口径错误本身靠 §4 归列断言接住。
- **消费方**:无新增配置项 / 开关。新增的 reason 归组常量的消费方 = 本单读函数 + 其单测(`grep` 可见)。

## 4. 验收标准(可勾选)

**归列(每类一条,E2E 在 `betting_test` 自建夹具租户,经真实写入函数造数,断言落在哪一列、金额多少)**
- [ ] R1 返水领取 `claimRebate` 一笔 → 返水返佣 +该额,彩金优惠不变
- [ ] R1′ 返水领取抵欠款(有欠款行)→ 返水返佣只加净额
- [ ] R2 推广佣金领取 `claimReferral` → 返水返佣 +该额;**同期的计提(R17)不加**
- [ ] R8 推广里程碑现金档 → 返水返佣;里程碑**锁定档**发放时两列都不变
- [ ] R13a 存量 `rebate` / `rakeback` / `rakeback_claim` 分录(夹具直接 `postJournal` 造)→ 返水返佣
- [ ] R3 事件触发活动现金(`promo_cash`)→ 彩金优惠
- [ ] R4 进度 / 挑战达标现金 → 彩金优惠
- [ ] R5 运营手动发放活动**现金档**(`bonus_grant` 进 USER)→ 彩金优惠;同规则**锁定档**手动发放 → 两列都不变
- [ ] R6 签到 → 彩金优惠
- [ ] R7 VIP 免打码礼金 → 彩金优惠;VIP **需打码**礼金发放当时两列都不变
- [ ] R9 亏损返现现金(定时结算 / 申请审批后两个入口各一条)→ 彩金优惠,**只算一次**(占位 `BonusGrant` 不导致重算)
- [ ] R10 锁定奖金打满转可用 → 彩金优惠 +实际转入额;带 `maxConvert` 封顶的那笔只算封顶额;过期 / 撤销的锁定奖金 → 两列都不变
- [ ] R11 管理员加钱 → 两列都不变
- [ ] R12 三方促销派奖(`ProviderTransaction CREDIT`)→ 两列都不变,**实际盈亏照旧包含它**
- [ ] R13b `daily_bonus`(按指挥官确认结果断言)
- [ ] 充值(含人工确认到账)、游戏派彩、提现退回 → 两列都不变

**不数两次**
- [ ] 纯模块单测:两列 reason 集合不相交;集合等于 §3.1 表(逐个 reason 断言归属,`assert.deepEqual` 整表,不用「至少包含」)
- [ ] 纯模块单测:返水家族取自 `REBATE_CREDIT_REASONS`(改那份常量,本表跟着变 —— 证伪一次)
- [ ] E2E:同一玩家先计提佣金再领取 → 返水返佣只增加领取额一次
- [ ] E2E:锁定奖金「发放 → 打满转可用」全程 → 彩金优惠只在转可用那一刻增加一次

**跨租户隔离**
- [ ] E2E:两个夹具租户各造同形数据(含同用户名玩家)→ 各自只看到本租户的数;读函数入参的 tenant 换成另一家时,该玩家两列为 0
- [ ] 证伪:把查询里的租户条件拆掉,上一条必须红(因为 `Posting` 不在 `tenantScopeGuard` 扫描面内,这条是唯一会响的东西)

**时区日界**
- [ ] 纯函数 / E2E:租户偏移 +480,入账在租户本地 23:59:59 → 算「昨天」,不进「今日」、进「近 3 天」;本地 00:00:00 → 进「今日」
- [ ] 换一个偏移(如 0 或 −300)的夹具租户重跑上一条,日界跟着租户走
- [ ] 若读函数用裸 SQL:测试库会话时区为 **UTC 时这条抓不到 8 小时偏移的坑** —— 需用非 UTC 会话时区跑一次边界用例(机制见「待指挥官确认」第 5 条)
- [ ] 三列同一时刻取窗(实际盈亏与两列共用同一个 `now`)

**旧页跳转**
- [ ] 手机 / 宽屏各点三列,分别整页到达 §3.4 定稿的三个地址,旧站顶栏 / 底栏完整(不是软跳转)
- [ ] 跳转目标常量单测:不等于 `/records`(演示页)

**显示与失败**
- [ ] 零显示「$0.00」;取数失败显示「—」并有服务端日志(注入一次失败验证)
- [ ] 眼睛按下,两列与余额、实际盈亏一起变遮挡
- [ ] 「刷新」后两列拿到新数(造一笔签到后点刷新)
- [ ] 实际盈亏负数颜色与正数相同(⑨A,不回归)

**实机**
- [ ] 375 宽(手机)与 1440 宽(宽屏)各截一张:三期切换、数字不溢出、不换行挤压、箭头可点;与设计稿并排看一眼
- [ ] 人工对账一次:实机玩家某一期的两列数,与后台「会员账变」按 reason 手工加总一致

**查询代价**
- [ ] 用 `scripts/bench-concurrency.ts` 同类载体(或一次性脚本)造一个终身分录数较大的玩家(量级由指挥官定),量「我的」页服务端新增那条查询的耗时,结果写进回报;据此决定 §5 的可选索引做不做

## 4.5 新增机制清单

| 机制 | 服务产品还是开发过程 | 目标产品里谁用 | 不做会怎样 |
|---|---|---|---|
| reason → 列 的归组常量(纯模块) | 产品 | 玩家端「我的」两列(三端之「玩家端」) | 归属散在 SQL 字符串里,无法单测「不相交 / 不漏」 |
| 玩家两列三期读函数(`src/lib/` 新文件) | 产品 | 同上 | 两列继续「—」 |
| 三列箭头跳旧页的地址常量表 | 产品 | 同上(实机清单 #26) | 箭头点了没反应 |
| (可选)`Posting @@index([accountId, createdAt])` | 产品(性能) | 玩家「我的」页;顺带玩家交易记录 `getUserLedgerHistory` 按时间窗筛 | 见 §7:查询代价随玩家终身流水增长。**做不做按 §4 实测定,待指挥官** |

无开关、无迁移设施、无双轨。

## 5. 影响模块 / 改动点(对照 `docs/change-map.md` 标准配方逐层)

- [ ] **① 数据模型 `prisma/schema.prisma`**:默认**不动**。可选:`Posting` 加 `@@index([accountId, createdAt])`(**待指挥官**,见 §7);做的话连带 `generate` + 两库 `db push` + `data-model.md`,且大表建索引要按 `handover-deployment.md` 评估锁表。
- [ ] **② 迁移**:同上,默认无。
- [ ] **③ 服务 `src/lib/`**(核对过的真实落点):
  - 新纯模块(无 IO、无 `server-only`,建议 `src/lib/playerRewardColumnsSpec.ts`,名字实现定):导出两列各自的 reason 列表(返水列 = `REBATE_CREDIT_REASONS` ∪ `referral_claim` ∪ `referral_milestone`;彩金列 = `promo_cash` · `bonus_grant` · `checkin` · `vip_reward` · `cashback` · `bonus_convert`(± `daily_bonus`)),以及「把一组 (reason, 入账时间, 金额) 按三期 × 两列归桶」的纯函数(若读函数选逐行取)。
  - 新读函数(带 `server-only`,建议 `src/lib/playerRewardCredits.ts`):入参 `(tenant, userId, windows: Record<V2MePeriod, {gte, lt}>)`,先 `account.findFirst({ tenantId, userId, type:'USER', currency: ACCOUNT_CURRENCY })` 定位(用 `@@unique([tenantId,type,currency,ownerKey])`),没有账户 → 全 0;再**一条聚合查询**取最大窗口(近 7 天)内该账户、reason 属于两列集合的分录,按「列 × 期」出 6 个合计(裸 SQL 用 `SUM(...) FILTER (WHERE p."createdAt" >= …)`,先例 `tenantReports.loyaltyCost`;或 Prisma 类型化取行后交纯函数归桶 —— 实现二选一,**不许**按期各查一次、也不许把行无上限拉进内存)。租户条件三处都写(§3.3)。
  - **不改** `memberMoneyTotals.ts`(它刻意保持依赖轻,注释里写了不许往里搬东西)、**不改** `adminMemberFunds.ts`(范围外)。
  - 连带:新增 lib → `npm run docs:sync`(`modules.md` / `data-model.md` AUTO 块)。
- [ ] **④ 接口 `src/app/api/`**:**不新增**。理由:D-661 首屏走服务端组件调 lib;切周期在浏览器换显示,刷新走 `router.refresh()`,都不需要接口。
- [ ] **⑤ 后台 UI**:不动。
- [ ] **⑥ 玩家 UI**:
  - `src/app/v2/me/page.tsx`:在现有「实际盈亏」三期取数旁,调一次新读函数(三期一次取齐),`try/catch` 失败该列三格 `null` + `console.error`;把结果作为新 prop 传给 `MePage`。复用同一个 `now` 与 `tz`。
  - `src/components/v2/pages/me/meView.ts`:加两列的类型(同 `V2MeProfit` 形状)与显示函数(`formatUsdCents`,不带正号)。
  - `src/components/v2/pages/me/MePage.tsx`:手机两格、宽屏后两格从 `V2_ME_PENDING` 改接新 prop,过 `v2MaskMoney`;三列加 `data-action` 与 `useV2Action` 处理(`window.location.assign`),地址常量表放本目录。更新文件头注释(勘误)。
  - ⚠️ **与在途 X13 的文件冲突**:X13 触碰面含 `src/components/v2/pages/me/**` 与 `test/v2Me.test.ts`(`task-X13-v2收尾杂项.md` §5)→ 本单须等 X13 合入后从新基线开工(**待指挥官**排期)。
- [ ] **⑦ 权限 `permissions.ts`**:不涉及(玩家端,登录即可)。
- [ ] **⑧ 导航**:不涉及(不新增玩家页面;跳的都是已有旧页,`trackPaths` / 地址清单守卫无需改)。
- [ ] **连带项**:
  - `test/v2Me.test.ts:126-135` 现钉「六格仍是占位」→ 改为钉接线(服务端调新读函数一次、六格不再是 `V2_ME_PENDING`、过 `v2MaskMoney`),写「勘误」注释(②ʸ)。
  - 不新增记账入口 → `test/fundsEntrances.ts` 不用登记。
  - 不新增 reason → `ledger.ts#ledgerKindLabel` 不用改。
- [ ] **⑨ 文档**:`docs/flows.md`(在资金汇总 / 我的数据相关段加一句「/v2 两列口径 = 本 PRD §3.1」指针)· `docs/modules.md`(docs:sync)· `docs/product-architecture.md`(状态)· `docs/CHANGELOG.md` 一条 · `docs/knowledge-base-player.md`(玩家可见口径:若知识库已描述 /v2「我的」,补两列含义;`grep -n v2` 今天零命中 → 实现单核一遍再决定)· 战役 `closing-diff-P4.md` #15c 与 `verify/T09/walkthrough.md` #26 标结论 · `plan.md` D-684 加指向 D-712 的指针。
- [ ] **⑩ 验证**:三绿(typecheck / `npm test` / docs:check)+ §4 E2E + 实机 375 / 1440。

## 6. 数据 / 隐私 / 合规

- 只显示玩家本人的入账合计,不暴露他人数据;无新增敏感字段;无密钥。
- 跳转目标都是需要登录的旧页,未登录不可达(/v2 「我的」本身已要求登录)。
- 不涉及责任博彩功能(产品已定不做,`product-goals.md` §4);不按风险画像定向任何东西。

## 7. 风险与回滚

- **口径风险(最主要)**:归列错 → 玩家看到错的数,无报错。接法:§4 每类一条归列断言 + 纯模块整表断言 + 一次人工对账。
- **隔离风险**:`Posting` 无 `tenantId` 列,常驻守卫看不见 → §4 跨租户 E2E + 证伪。
- **时区风险**:裸 SQL 边界漏 `AT TIME ZONE 'UTC'` 偏 8 小时零报错 → §4 非 UTC 会话边界用例。
- **查询代价(引 P4b §5)**:`Posting` 只有 `@@index([accountId])` 与 `@@index([journalEntryId])`,**没有「账户 + 时间」索引** —— 这条查询会先取出该玩家 USER 账户**终身全部分录**(每一注下注、每一次派彩各一条)再按时间与 reason 过滤。代价随玩家终身流水线性增长,与窗口只有 7 天无关。
  - **10 万日活下的影响**:每次打开「我的」或点「刷新」多一条这样的查询;重度玩家(终身数十万条分录量级,假设值)单次会扫数十万索引项。现状对照:同一页「实际盈亏」三期已是 15 条 `groupBy`(都走带 `[tenantId, userId, createdAt]` 前缀的表索引,不随终身增长);后台资金汇总的 `rebateCreditedCents` 已在用同形状查询(只在运营打开用户详情时跑,频率低得多)。
  - **处置(指挥官已定 A,见文末)**:A先上线不加索引,按 §4「查询代价」实测一次,超出指挥官给的阈值再开单加 `Posting @@index([accountId, createdAt])`(该索引同时惠及玩家交易记录按时间窗筛);B 本单同批加索引(大表结构变更,C 档且要评估建索引锁表);C 混合取数(现金发放走 `RewardGrant [tenantId,userId,createdAt]`、R10 走 `BonusGrant`,只有 R1/R2/R13 走账本)—— **不推荐**:要额外排除 `admin_adjust` / `adminAdjust.debit` / 占位 `BonusGrant`,正是 §3.2 那些「数两次」的坑,且返水 / 佣金领取仍要扫账本,省不掉最贵那一段。
  - 依据规矩:`product-goals.md` §一「规模目标」「先量再定;新代码不许新增无分页全量加载」—— 本查询是聚合(不把行拉进内存),不撞后半句;前半句由 §4 实测兑现。
- **回滚**:纯读侧改动,回滚 = revert 提交,六格回到「—」、箭头回到无动作;无数据要恢复。若做了索引,索引可单独删除(不影响数据)。

## 8. 测试要点

- 单测(`npm test`):纯模块整表归属 / 不相交 / 返水家族来源;三期归桶纯函数(若有)的日界用例(+480、0、−300 三种偏移,23:59:59 / 00:00:00 两侧);显示函数(零 / 正 / 负 / 遮挡);跳转常量不含 `/records`;`test/v2Me.test.ts` 接线断言(断言粒度按「会各自出错的单位」—— 手机两格、宽屏两格、三个箭头各一条,②⁷)。
- E2E(`betting_test`,自建夹具租户、跑完删除,收尾挂在「跑完」上):§4 归列 16 条、不数两次 2 条、跨租户 1 条 + 证伪、时区边界。新脚本接进回归聚合器(`test/regressionCoverage.test.ts` 会查)。
- 证伪(各自字节级备份、恢复命令不含 `git`、报错文案要点名被拆项):① 拆租户条件 → 跨租户红;② 把 `bonus_convert` 换成读 `BonusGrant.convertedCents` → R9 只算一次那条红;③ 去掉 `AT TIME ZONE 'UTC'`(若裸 SQL)→ 非 UTC 会话边界用例红;④ 把 `referral_milestone` 挪到彩金列 → 整表断言红。

## 9. 定稿前自查(4 面)

- [x] **正确性/资损**:不写账、不发钱;失败路径显示「—」+ 日志;无并发写。
- [x] **与既有模块重叠/冲突**:§0 每个「复用」都落在真实文件;返水家族 reason 只一份;两套并存三件事写在 §3.5。
- [x] **改动点连带完整**:§5 逐层核过真实文件(`page.tsx` / `MePage.tsx` / `meView.ts` / `v2Me.test.ts` / `ledgerCategorySpec.ts` / `adminMemberFunds.ts`);X13 冲突已标出。
- [x] **边界/失败/权限/隔离**:零 / 失败 / 无 USER 账户 → 全 0;跨租户 E2E;登录闸沿用。

## 10. 接受的风险

| 提出的问题 | 为什么不解决 | 什么条件下回来处理 |
|---|---|---|
| 跳到旧页后看到的数与 /v2 不一一对应(旧「我的数据」周期是近 7 天 / 近 30 天 / 累计,也没有这两列;`/bonus` 只列锁定奖金) | PO ⑧A 选的就是「跳旧站对应页」,旧页不为此改 | PO 决定旧页同步加口径,或 /v2 自建明细页时 |
| 后台资金汇总「VIP 礼金」(按发放)与玩家「彩金优惠」里的礼金(按进钱包)数不同 | 两边看的问题不同(运营成本 vs 玩家到手),见 §3.5 | PO 要求后台改「进钱包」口径时按 §3.5 收敛 |
| 查询代价随玩家终身流水增长 | 研发期无真实负载,先量再定(§7 A) | §4 实测超阈值,或上线前性能基线批 |
| 「返水返佣」箭头只能去一处,推广佣金 / 里程碑的旧页(`/referral`)不在这条路上 | PO 原话「返水返佣 → 旧返水页」 | PO 要求分开入口时 |

---

## 待 PO(批这份 PRD 时一并回;每题一个字母)

1. **旧站「我的数据」与后台资金汇总要不要同步加这两列?** A(推荐)不加,只做 /v2 · B 旧站与后台也加(另开单)。理由:本单是新前端的展示,旧站与后台各自已有口径,同时动三处会把一张只读展示单变成跨端改口径(§-1 第 1 问)。
2. **知情确认:后台「VIP 礼金」按发放算(含仍需打码的部分),玩家这边按进钱包算,同一个玩家两边的数会不一样。** A(推荐)接受,收口文档写明 · B 让两边一致(另开单改后台口径)(§-1 第 4 问、§10)。
3. **「彩金优惠」箭头跳哪一页?** 你在收口第 4 题 ⑧ 选的是「旧奖金 / 记录页」,旧站对应的有三处,都不完美:A(推荐)`/bonus` 奖金中心(真实数据,但只列锁定奖金)· B `/wallet` 交易记录(签到、活动现金都在里面,但不能直接定位到「奖励」那一组)· (`/records`「领取记录」是写死假数据的演示页,排除)(§3.4)。

## 指挥官已定(依据已有决定或先例,只报备)

1. 「返水返佣」箭头跳 `/rebate`(你原话「旧返水页」字面,§3.4)。
2. 已停写的 `daily_bonus`(旧「每日奖励」)归「彩金优惠」—— 它是签到的前身,签到你定了归彩金优惠(§3.1 R13b)。
3. 查询代价按 A:本单**不**给账本表 `Posting` 加索引,先量再定 —— 依据 `product-goals.md`「先量再定」与本查询是聚合、不把行拉进内存;实现单在 `betting_test` 造一个 20 万条分录的重度玩家实测,单次查询超过 100 ms 就另开单加 `Posting @@index([accountId, createdAt])`(那是给账本最大的表改结构,届时单独送你)(§7)。
4. 时区边界:读函数优先用 Prisma 类型化查询;若必须裸 SQL,边界用例在非 UTC 会话时区下各跑 +480 / 0 / −300 三种租户偏移(§4)。
5. 排期:等 X13(也改「我的」页与 `test/v2Me.test.ts`)合入后开工;不挡 T10 收口与 PR(§5 ⑥)。
6. PRD 落 `docs/prd/2026-12-21-v2-me-two-columns.md`;战役台账 D-684 行已补「已由 D-712 取代」指针。
