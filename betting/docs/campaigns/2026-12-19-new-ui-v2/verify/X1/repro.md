# X1 复现留档 · 亏损返现「同一笔奖金扣两次」

> 任务卡 `task-X1-亏损返现重复扣减复现与修复方案.md` 第一段的物证。基于 `c6f1ecd`,零产品代码改动。
> 原始输出在同目录 `*.log`(被 `.gitignore` 忽略、不入库);复现脚本在工作区 `.tmp-X1/repro.ts`(不入库)。
> 库:一次性私有库 `betting_test_x1`(建、`db push --skip-generate`、跑完已删,命令见回报第 ② 段)。

## 结论(一句话)

**复现成立。** 周期结算类活动用「现金」发出的一笔钱,在下一期的净亏里被扣了**两次**(活动现金那一项扣一次、活动锁定奖金那一项又扣一次);
同一租户、同一玩家用「锁定奖金」发的对照组只扣**一次**。下一期按净亏算的返现因此**少发**,少发额 = 返现比例 × 上期发的现金额(本例 7% × 3500 = 245 分),零报错。

## 1. 怎么复现的

- 入口:真实发放入口 `runSweepExecutorForTenant`(`src/lib/promoSweepExecutor.ts:87`,定时任务 `promo-sweep-settle` 与它同一个函数),不手造发放行。
- 夹具:自建租户 + 一个玩家;上一期(P1)净亏 50000 分,本期(P2)毛净亏 100000 分。规则全是**原生**规则(`sourceCampaignId = null`,退役后的常态)、`budgetRef` 规则档且配了无限额预算。
- 顺序:**对照组**(锁定奖金档 10%)发一期 → 量一次 → 把对照规则暂停 → **实验组**(现金档 7%)发一期 → 再量一次 → 同一期再跑一次执行器(重试)→ 再量一次。
  两组金额不同(5000 / 3500),所以「被扣几倍」能直接读出来,不会混。
- 量法:**扣减金额只从 `netLossByUser` 的真实返回值反推**(毛额 − 返回值)。毛额与 ②a / ②b 分项用**直接 SQL**(与 `cashback.ts` 不同写法,脚本 `measure()`)另查,只作辅助。
- 第三遍(`repro-run3-nextperiod.log`)多一步:把执行器的「此刻」拨到下周,让它真的结算 P2,看实发金额。

## 2. 关键行原文(`repro-run1.log`,第二遍 `repro-run2.log` 数字逐项相同)

```
P1=W:2026-12-07~2026-12-13 [2026-12-06T16:00:00.000Z, 2026-12-13T16:00:00.000Z)  P2=W:2026-12-14~2026-12-20 [2026-12-13T16:00:00.000Z, 2026-12-20T16:00:00.000Z)  now=2026-12-19T15:28:53.018Z
[基线(未发放)] 毛净亏(SQL)=100000 · netLossByUser 返回=100000 · 反推扣减=0 · 辅助SQL ②a=0 ②b=0
[对照] executor summary granted=1 deduped=0 failed=0 firstError=-
[对照] RewardGrant id=cmxuko6r primitive=grantLockedBonus ruleId非空=true sourceType=promo amountCents=5000 createdAt=2026-12-19T15:28:53.321Z
[对照] BonusGrant  id=cmxuko6s status=ACTIVE ruleId非空=true sourceType=promo amountCents=5000 createdAt=2026-12-19T15:28:53.321Z
[对照后] 毛净亏(SQL)=100000 · netLossByUser 返回=95000 · 反推扣减=5000 · 辅助SQL ②a=0 ②b=5000
[实验] executor summary granted=1 deduped=0 failed=0 firstError=-
[实验] RewardGrant id=cmxuko6t primitive=creditCash.grant ruleId非空=true sourceType=promo amountCents=3500 createdAt=2026-12-19T15:28:53.387Z
[实验] BonusGrant  id=cmxuko6u status=COMPLETED ruleId非空=true sourceType=cashback amountCents=3500 createdAt=2026-12-19T15:28:53.387Z
[实验后] 毛净亏(SQL)=100000 · netLossByUser 返回=88000 · 反推扣减=12000 · 辅助SQL ②a=3500 ②b=8500
[重跑后] 毛净亏(SQL)=100000 · netLossByUser 返回=88000 · 反推扣减=12000 · 辅助SQL ②a=3500 ②b=8500
[重跑] granted=0 deduped=1 扣减变化=0
对照组:发放 5000,下一期净亏被扣 5000(= 1 倍) · ②a 增 0 · ②b 增 5000
实验组:发放 3500,下一期净亏被扣 7000(= 2 倍) · ②a 增 3500 · ②b 增 3500
结论:复现成立(对照扣一次、实验扣两次)
EXIT=0
```

下一期真发(`repro-run3-nextperiod.log`):

```
[下一期真发] granted=1 结算 W:2026-12-14~2026-12-20 实发=6160 · 按 netLossByUser 返回值 88000×7% · 若只扣一次应为 6405
```

读法:

| | 发了多少 | 下一期净亏被扣多少(返回值反推) | ②a(SQL) | ②b(SQL) |
|---|---|---|---|---|
| 对照组 · 锁定奖金 10% | 5000 | **5000(1 倍)** | +0 | +5000 |
| 实验组 · 现金 7% | 3500 | **7000(2 倍)** | +3500 | +3500 |

- 同一笔 3500 在库里是**两行**:`RewardGrant`(`creditCash.grant`,`ruleId` 非空)+ 占位 `BonusGrant`(`COMPLETED`,`ruleId` 非空,`sourceType=cashback`),两行 `createdAt` 相同、同一事务。
- 重试不改变结论:同期重跑执行器 `deduped=1`、零新增,扣减不变 —— 重复扣减来自**一次发放写了两行**,不是重复发放。
- 少发额实测:下一期实发 6160,只扣一次时应发 6405,差 245 = 7% × 3500。

## 3. 数同类:谁同时写了「会被 ②a 扣」与「会被 ②b 扣」的两行

判据:②a = `RewardGrant` 且 `primitive='creditCash.grant'`、`ruleId` 非空(`src/lib/cashback.ts:82`);
②b = `BonusGrant` 且 `ruleId` 非空、`status ∈ {ACTIVE, COMPLETED}`(`src/lib/cashback.ts:89`)。
全仓 `BonusGrant` 的写入点只有两处(`grep -rn "bonusGrant\.create" src` → `src/lib/rewards.ts:263`、`src/lib/promoGrantCore.ts:170`;无原生 SQL 插入)。

| 写入点(文件:行号) | 写的 RewardGrant | 写的 BonusGrant | ruleId | 是否重叠 |
|---|---|---|---|---|
| `src/lib/promoGrantCore.ts:150` + `:170` · 周期结算类**现金档**(定时结算与审批通过后两个调用点共用,`promoSweepExecutor.ts:206` / `promoApplicationExec.ts:73`) | `creditCash.grant`(`rewards.ts:192` 落 `ruleId`) | 占位行 `COMPLETED`、`sourceType=cashback`,`ruleId` 手写(`:175`) | 两行都非空 | **重叠 ← 本缺陷**。覆盖所有周期结算类现金奖励:亏损返现、救援金、累计存款阶梯(人群不同,写法同一段) |
| `src/lib/promoGrantCore.ts:130` · 周期结算类**锁定奖金档** → `rewards.ts:263` | `grantLockedBonus` | `ACTIVE`、`sourceType=promo` | 非空(`rewards.ts:273`) | 不重叠(对照组,实测扣一次) |
| `src/lib/promoExecutor.ts:566`、`:951` · 充值 / 投注触发现金档 | `creditCash.grant` | 不写 | 非空(`:357`、`:915` 传 `ruleRef`) | 不重叠(只进 ②a) |
| `src/lib/promoExecutor.ts:546`、`:942` · 充值 / 投注触发锁定档 | `grantLockedBonus` | `rewards.ts:263` | 非空 | 不重叠(只进 ②b) |
| `src/lib/promoInvocationExecutor.ts:208` · 手动发放现金档 | `creditCash.grant` | 不写 | 非空(`:163`) | 不重叠 |
| `src/lib/promoInvocationExecutor.ts:198` · 手动发放锁定档 | `grantLockedBonus` | `rewards.ts:263` | 非空 | 不重叠 |
| `src/lib/vipRewards.ts:86` / `:99`、`src/lib/checkin.ts:165`、`src/lib/referrals.ts:358` / `:371`、`src/lib/adminAdjust.ts:109` | 现金或锁定 | 锁定档才写 | **为空**(不传 `ruleRef`) | 两项都不进 |
| 旧路径 `cashback.ts` 的 CASH 分支(`settleCashback`) | — | — | — | **已删**(`src/lib/cashback.ts:124-126` 注释;`scheduler.ts:276` `cashback-settle` 已删)。它当年写的历史占位行来自 Campaign 时代,`ruleId` 是否回填**未核**(不连生产);`scripts/rewards-backfill.ts:90-94` 回填的 `RewardGrant` 不带 `ruleId`,不进 ②a |

反方向对照:锁定档的 `RewardGrant` 是 `grantLockedBonus`,②a 只取 `creditCash.grant`,所以锁定档只进 ②b —— 这就是 `docs/flows.md:779-780`「互不重叠」那句话**唯一覆盖到**的情形;它没覆盖现金档的占位行。

**为什么既有守卫没抓到**:`test/netLossDeduction.test.ts:60-64`(④′)只断言 ②a 取 `creditCash`,注释推理只考虑了 `grantLockedBonus`;
`scripts/e2e-promo-basis-scope.ts:111-118`(⑤,奖金行在 `:115-118`)的奖金行是**手造的**(`sourceType: 'promo'`),没有一行来自真实发放入口,所以占位行从来没进过它的夹具。

## 4. 影响面:`netLossByUser` 的消费方

grep(`grep -rn "netLossByUser\|POPULATION_REGISTRY" src`)直接调用点 4 处 + 经注册表 2 处,共 5 个最终消费方。
`docs/flows.md:785` 的「五个」与它不是同一份清单:flows 把「人群门槛」与「救援金发放」分开数(它们是同一个执行器),却没列「玩家申请制报价」。

| 消费方(文件:行号) | 吃到重复扣减后怎么变 | 真金? |
|---|---|---|
| 周期结算真发 `promoSweepExecutor.ts:108-111` ← `netLossPopulation`(`cashback.ts:160`)· 亏损返现 / 救援金 | 基数偏小 → **发的钱少了**(百分比档按比例少,实测 −245);基数被扣到 ≤ 0 → 掉出人群(`cashback.ts:162` `> 0n`)**整笔不发**;低于 `minBasisCents` → 门槛判错整笔不发(`applyMinBasis`) | **是** |
| 玩家申请制报价 `promoApplications.ts:182`(`selfApplyQuote` → `applySelf` → 审批后 `grantSweepAward` 按快照金额发) | 玩家能申请的金额少了、或被判「这一期还没有可申请的金额」 | **是** |
| 后台试算 `promoDryRun.ts:418`(同一个 provider) | 运营看到的试算人数 / 金额偏小(预算估少) | 否(展示) |
| 玩家活动页预估 `promoPlayer.ts:680` | 「预计可得」偏小 | 否(展示) |
| 租户概览今日输赢榜 `tenantDashboard.ts:322` | 当天领过现金返现的玩家,净亏被多扣 → 榜上「净赢」偏大、排位可能前移 | 否(展示) |

**受影响的人**:上一期从任一条周期结算类活动领过**现金**(不止亏损返现本身,救援金、累计存款阶梯的现金档也写同一种占位行)、且这一期在任一条**按净亏圈人**的活动里的玩家。
开始时间:净亏扣减口径上线(`docs/changelog/2026-09-14--09-21.md:885`,2026-09-18 批 2)。占位行早在 2026-07-23(#231,`docs/changelog/2026-07-18--07-25.md:774`)就开始写,但那时净亏还不扣活动奖金,所以不构成少发。

## 5. 同一组重叠行的其它读者(本单范围外,只记;要不要同批修是 PO 的范围题,见 PRD §-1 第 1 问)

`roi-sidecheck.log`(同一私有库、只读):

```
[下钻] 规则 cmxuko6t 现金侧 amountCents=3500 grants=1 · 锁定侧 grantedCents=3500 convertedCents=3500
[ROI] 该规则行 grantedCents=3500 convertedCents=3500 cashCents=3500 · 概览 grantedCents=8500 convertedCents=3500 cashCents=3500
```

同一笔 3500 的现金返现,在活动数据下钻(`promoRuleStats.ts:214-223`)与活动 ROI 报表(`tenantReports.ts:300`)里**锁定侧与现金侧各出现一次**;
ROI 按「已转真金 + 现金」排序(`tenantReports.ts:386`、`:425`),这条活动的实际花费在报表上显示成 7000。不动钱,但运营据此判断哪条活动贵。

## 6. 存量估计(只给 SQL,未在生产执行)

SQL 草稿写在 PRD §6;在私有库上跑过一次确认语法与连接条件能命中本次复现的行(命中 3 组,金额与上面一致),**没有连生产或 `betting` 库**。
