# X2 · 数同类:`src/` 里读 `BonusGrant` 的每一处

> 任务卡 `task-X2-活动报表现金返现重复计.md` 第 2 节第 1 项(先于改代码)。基于派单提交 `d7bda13`,行号是**修前**(`d7bda13`)的;本单改过的四处另给修后行号。
> 判据:占位行 = 周期结算现金档在 `src/lib/promoGrantCore.ts:170-180` 写的那条(`sourceType='cashback'`、`status='COMPLETED'`、`ruleId` 非空、`amountCents = convertedCents = 发放额`、`wageringRequiredCents = 0`),同一笔钱另有一条 `RewardGrant`(`creditCash.grant`,`ruleId` 非空)。
> 取法:`grep -rn 'LOCKED_GRANT_AGG\|"BonusGrant"\|bonusGrant\.' src` + `grep -rn 'bonusGrants\b\|JOIN "BonusGrant"' src`,逐个打开看 where。只提到表名的注释 / 归档表清单(`analyticsArchive.ts:59`、`reporting.ts:253`、`scheduler.ts:926`、`crossTenantSweeps.ts:359`)不读行,不列。

## 一、金额 / 计数聚合(本项要数的)

| # | 文件:行号(修前) | 读者是谁 | 读什么 | 占位行会不会被算进去 | 会的话:重复计 / 只计一次 | 本单 |
|---|---|---|---|---|---|---|
| 1 | `src/lib/promoRuleStats.ts:214-218`(`LOCKED_GRANT_AGG` 唯一使用者) | 后台报表 · 活动数据下钻 · 锁定侧总览 | 按 ruleId 求笔数 / 人数 / 名义 / 已转 / 没收 | **会**(ruleId = 本规则,无 sourceType 条件) | **重复计**:同一笔又在现金侧(`:219-224`,`RewardGrant`)出现;X1 复现 3500 → 锁定 3500 + 现金 3500 | **修**(修后 `:220`) |
| 2 | `src/lib/promoRuleStats.ts:228-234` | 后台报表 · 活动数据下钻 · 近 30 天锁定趋势线 | 按日求和 `amountCents` | **会** | **重复计**:现金趋势线(`:235-241`)上也有同一笔 | **修**(修后 `:236`) |
| 3 | `src/lib/tenantReports.ts:287-303`(`campaignRoi` 规则行;**它没用 `LOCKED_GRANT_AGG`**,是同形的内联一份) | 后台报表 · 活动 ROI 明细行 → 概览合计(`:398-410`)、按触发汇总(`:415-425`)、排序(`:385`) | 按 (ruleId, campaignId) 分组求名义 / 已转 / 没收 / 打码 / 笔数 | **会** | **重复计**:同一规则行的 `cashCents`(`:324-330`,`RewardGrant`)又记一次;排序与「实际成本」都按 已转 + 现金,花费显示成 2 倍 | **修**(修后 `:308`);概览与按触发汇总由明细行派生,跟着对 |
| 4 | `src/lib/tenantReports.ts:428-432` | 后台报表 · 活动 ROI「每日奖金发放(名义投放节奏)」 | 按日求和 `amountCents` | **会** | **重复计**(相对页面):现金已在概览「现金发放」格记一次,这里又以名义发放画进趋势;且修了第 3 项后趋势合计会与概览「名义发放」对不上 | **修**(修后 `:441`) |
| 5 | `src/lib/tenantReports.ts:393-395` | 后台报表 · 活动 ROI 概览「覆盖玩家」 | `COUNT(DISTINCT userId)` | 会 | **只计一次**(数的是人,不是钱;同一人去重) | **不改**:带上排除反而把「只领过周期结算现金」的玩家从覆盖玩家里漏掉。修后 `:398` 注释写明 |
| 6 | `src/lib/cashback.ts:97-104` | **发钱判定** · 净亏扣减 ②b(返现 / 救援金基数,玩家申请报价,试算,玩家页预估,租户概览输赢榜) | 按人求和 `amountCents` | 不会(X1b 已修:`OR: [{sourceType: null}, {sourceType: {not: 'cashback'}}]`) | — | 不算(卡:X1b 已修) |
| 7 | `src/lib/promoPriorGrants.ts:117-125` | **发钱判定** · 迁移规则(`sourceCampaignId` 非空)的「每人限 N 次」事务外计数 | `groupBy campaignId _count` | 只有当周期结算规则本身是迁移规则、且数的正是它自己的 campaignId 时才会 | **只计一次**,且就是**设计意图**:迁移规则这一支只数 `BonusGrant`、不数 `RewardGrant`,占位行就是那一笔现金在这里的计数锚(#231)。另:周期结算不许配 `limits.perUser`(`e2e-promo-sweep-executor.ts` 说明),实际不会走到 | 不改 |
| 8 | `src/lib/promoExecutor.ts:505-507` | **发钱判定** · 充值触发规则 perUser 锁内复检(迁移规则支) | `count` by campaignId | 同第 7 项:只数同一 campaignId;充值触发规则的 campaign 与周期结算的不是同一个 | 只计一次(同上,锚的本意) | 不改 |
| 9 | `src/lib/profileMetrics.ts:116-123` | 后台展示(默认配置下)· 画像「奖金健康」轴的**奖金完成率**(`profileConfig.ts:170`,画像 360 抽屉 / AI 画像摘要) | 按人 `COUNT(*)` / `FILTER status='COMPLETED'` | **会**(无 sourceType 条件;占位行 = 一笔「终态、已完成」) | **只计一次,但记错了种类**:一笔现金返现被当成「打完码转真金的锁定奖金」,抬高完成率、并让终态笔数更快越过「≥3 笔才出分」门槛 | **不改 —— 见回报第 ③ 段**(租户可把该指标配进「价值」轴 → 价值档 → 活动圈人条件 `player.valueBand`,那时就是发钱判定) |
| 10 | `src/lib/profileMetrics.ts:124-133` | 同上 · 「拿奖后复充」 | 按人数奖金笔数、其后 14 天内有无充值 | **会** | 只计一次(把现金返现也当成「一笔奖金」算复充率;口径上与指标说明「收到奖金后」不矛盾) | 不改,随第 9 项一起问 |
| 11 | `src/lib/memberBadges.ts:58-61` | 玩家可见 · 角标「锁定奖金」 | `_sum amountCents` where `status='ACTIVE'` | 不会(占位行 COMPLETED) | — | 不改 |
| 12 | `src/lib/bonus.ts:478-499` `getBonusSummary` 的 `lockedCents` | 玩家可见 · 奖金中心锁定余额 | ACTIVE 求和 | 不会 | — | 不改 |
| 13 | `src/lib/promoPlayerContext.ts:207-210` | 发钱判定 · 圈人条件「有进行中的打码」 | ACTIVE distinct userId | 不会 | — | 不改 |
| 14 | `src/lib/promoPlayerContext.ts:152` | 发钱判定 · 同上(单人) | ACTIVE findFirst | 不会 | — | 不改 |
| 15 | `src/lib/bonus.ts:171-181`、`:298`、`:317`、`:375-381`、`:424`、`:439`、`:452` | 发钱 / 扣钱 · 打码推进、冲正作废、撤销、过期没收 | 都是 `status='ACTIVE'` 或 `sourceType IN ('promo','deposit')` 的锁行 / 按 id | 不会 | — | 不改 |
| 16 | `src/lib/promoGrantCore.ts:110-113` | 发钱判定 · 跨路径幂等锚(pre-grant) | `findFirst(campaignId, sourceRef)` | 会 —— **它就是占位行存在的理由** | 只计一次(查到即「本期已发」) | 不改(卡:不改写入侧 / 幂等锚) |
| 17 | `src/lib/promoExecutor.ts:456-459` | 发钱判定 · 充值触发「本单已发过」 | `findMany(sourceRef = 订单号)` | 不会(占位行 `sourceRef` 是周期键 `periodKey:userId`,不是订单号) | — | 不改 |

## 二、逐行列表(不是聚合,只记)

| 文件:行号 | 读者 | 占位行出现吗 | 备注 |
|---|---|---|---|
| `src/app/api/admin/bonus-grants/route.ts:98-99` | 后台 · 发放记录页与**下钻抽屉里的「锁定奖金逐笔记录」**(`RuleStatsDrawer.tsx` → `BonusGrants ruleId`) | **出现**:现金活动的抽屉里锁定侧总览修后是 0 笔,下面的逐笔记录仍列出 1 条「已转入 $35」;抽屉脚注又写着「现金发放不产生奖金行」。见回报第 ③ / ④ 段 | 本单不碰 `src/app/`(卡第 5 节) |
| `src/lib/bonus.ts:479-499` `getBonusSummary().history` → `/api/account/bonus` | **玩家可见** · 奖金中心「历史」 | **出现**:玩家的奖金历史里多一条「已完成」的奖金,金额 = 那笔现金返现 | 列表、不聚合;见回报第 ③ 段 |
| `src/lib/supportDataApi.ts:682-695` | **玩家可见**(经 AI 客服)· 奖金查询 | **出现**,同上 | 同上 |
| `src/lib/vipRewardHistory.ts:49-53` | 玩家可见 · VIP 礼金记录 | 不会(按 VipReward.grantId 取) | — |

## 三、结论

- 第 1–4 项是本单要修的「后台报表」类重复计,四处都接上共享行判定 `LOCKED_GRANT_ROWS`(`src/lib/promoGrantSql.ts`,修后 `:64`),排除写法对空值安全,且只对 `ruleId` 非空的行判别(与净亏 ②b 同一范围;旧 Campaign 时代 `ruleId` 为空的 `sourceType='cashback'` 存量行原样计入 —— 不补存量)。
- **`LOCKED_GRANT_AGG` 本身没改**(它是「怎么算」,行判定是「选哪些行」;它只有第 1 项一个使用者,ROI 用的是同形的内联一份 —— 文件头「两个消费方共用」那句对锁定聚合并不成立,本单没动它,只在回报里记)。
- 「发钱判定」类读者里**没有把占位行重复计**的(第 6 项 X1b 已修;第 7、8、16 项是锚的本意,只计一次)。
- 有一处把占位行**按错误种类**算进去、且可经租户配置流到圈人条件的:第 9–10 项(画像奖金完成率 / 复充率)。玩家可见的列表(奖金中心历史、AI 客服)把占位行当一条已完成奖金列出。按卡第 2 节「遇到即停」,这两件**没改**,作为问题写在回报第 ③ 段。
