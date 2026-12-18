# PRD · 营销体系重构:统一发放执行器 + 事件总线 + 通用活动规则引擎

> ↪ **2026-09-30 被取代**:PO 定旧营销引擎整体换成「营销新引擎」、不并行运行,见 `docs/prd/2026-09-30-promo-engine-batch1.md`;本文描述的旧引擎能力随该批删除或被新引擎取代。

> 状态见 `product-architecture.md` / `CHANGELOG.md`,本 PRD 定稿即冻结,不当状态追踪器。
> 一句话:**不为统一而统一**——用一层薄的共享基建(发放执行器 L1 + 事件总线 L2)统一"一致性",让上层各营销能力按自己的语义各归其位(促销→规则引擎 L3,长期机制→独立领域),既整改旧问题(护栏/幂等/口径三大不一致),又为促销/长期机制/AI 三方向留足互不耦合的扩展空间。

## 元信息
- 编号/日期:2026-07-19-promo-engine
- 提出人 / 负责人:产品 / 待定
- 状态:**已全量交付并单轨化收官(2026-07-24)**——L1/L2/L3 为唯一营销路径,双轨/影子/审批设施已整批退役。评审史存档(经**六轮**对抗评审:轮1 内部设计 P0×2+P1×5+P2×3;轮2 幂等/预算后端矩阵 P0+P1×3+P2×4(新增 §3.2a);轮3 跨模块交互(新增 §3.9);**轮4 L3 专项 P0×5+P1×12+P2×3 —— §3.4 扩为 a–e 五节规格**。**轮5 可执行性/完整性 P0×6+P1×12+P2×5 —— 由 §3 单向回写重建 §4–§8、阶段 2 拆 2a/2b/2c**。**轮6 L2 专项 P0×4(dispatch 宿主未定 / 返水裸 increment 零幂等 / backfill 谓词错位 / PP 两段协议)+ 一致性复审 P0×1+P1×11 —— 新增 §3.3b 投递契约、修阶段依赖倒置**。**阶段 0 可 kickoff;阶段 1 待前置落地 —— 完整前置清单以 §5「阶段 1 — L2」的 5 条为准(PP 补 emit / per-type 版本表 / 返水幂等锚 / 事件类型注册表 / emit 挪事务),此处早期只点名了其中三项;阶段 2 待 2a–2c 评审**)
- 关联模块:`campaigns` `bonus` `checkin` `cashback` `referrals` `referralConfig` `rebateAccrual` `rebateClaim` `vipRewards` `vipPeriods` `scheduler` `analyticsEvents` `ledger`

## 勘误(2026-07-22 · 阶段 0/1 交付 + 逐阶段开工前审计后)

> 正文冻结不改;**以下各条按原文实现会产生缺陷或与已确认决定矛盾,以指向的文档为准**。其余审计发现(扩展性,A3–A7)见计划文档 §9。

### A. 阶段 1 开工前审计(1–4)

1. **§3.3b② 返水幂等锚**:原文 `(tenantId, roundId) @@unique` **不要实现** —— PP 幂等在 txRef 级、同一 roundRef 合法多笔,按 roundId 会把同局第二笔合法下注误判重复 → 静默少发返水。**已实现(#160)为 `RebateAccrualLog(tenantId, anchor)`,锚 = 业务事实键**(`round:{roundId}` / `pp:{txRef}` / `lottery:{drawId}:{userId}:{play}`),实现时进一步弃用了审计初稿的 eventId 方案 —— 事实键在直调与 dispatch 两路可推导同值,额外挡住过渡期双触发与 backfill 重发(plan §9 A2 修订注)。
2. **§3.3b① 投递状态**:「或 SystemState 游标」选项**不成立**(AnalyticsEvent 无 seq、禁 update;游标有"提交乱序→永久跳过",ADR-21 约束 2 自证)。以 **plan §9 A1 的 emit 同事务 fan-out `EventDispatch(pending)`** 为准(任务 #157)。
3. **§4 阶段 0「存量按 `lastCheckinAt` 回填领取行」**:未执行,**有意偏离** —— 历史逐日无记录、金额只能反推且无法辨错、lastCheckinAt 锚不会被裁剪。见 **ADR-22**;切换当天由双判据兜住。
4. **§3.2/§4/§5/§7「双轨期旧路径也补写 RewardGrant(仅写不判)」**(四处同一条):未实现且不再实现。替代方案 = **翻开关前对该租户重跑 `rewards-backfill --apply`**(`operations.md` 切换 runbook);域内锚点保证双轨期不双花,回填补齐第二锚点。

### B. 阶段 2a 开工前审计(5–9,2026-07-22)

5. **R0 `riskBand` 物化(#156)不是 2a 前置,改挂 2b。** #156 的论证前提是「硬闸要在**含 `bet.settled` 高频路径**的每次 dispatch 上生效」;但 2a 范围只有 DEPOSIT 迁移,触发面只有 `deposit.credited`(低频,现有 `applyDepositBonus` 本就跑 User + DepositOrder.count + Campaign `FOR UPDATE`)。§3.4b 的约束原文是**禁止 per-rule 查询**,不是禁止 per-event —— dispatch 层调一次 `riskBandOf` 把 band 放进 player 快照供全部规则共享,约束成立。**配套硬约束(必须实现,否则本条失效)**:2a 的 `trigger.event` zod 枚举**只允许 `deposit.credited`**,高频事件准入随 2b 的 §3.4c 性能契约一起开 —— 让"2a 不碰高频"由 schema 拒绝保证,而不是靠约定。
6. **`immediate` 投递模式从未接线,是 2a 的 A0(硬前置)。** `dispatchImmediate` 全仓库只有 `scripts/e2e-dispatch.ts` 调用;`deposit-bonus` 订阅者声明 `mode:'immediate'` 但生产无调用点,实际由 `promo-dispatch`(15s)兜底。今天只影响已切 `dispatchV2` 的租户(可翻开关回退直调);**2a 把 DEPOSIT 迁进 L3 后直调路径消失,15s 就是全部租户的充值奖金到账延迟**。须先在 `deposits.ts:236/372/456` 三处接线 immediate 再开 2a 本体。
7. **§3.4c 引用的性能数字已被推翻。** 原文「现有 6 个 post-commit hook p99 净开销仅 2.3ms,原定 50ms 是其 20 倍」—— `operations.md` §性能基线载明 **2.3ms 是错误基线**(空 config 租户下 VIP/返水/返佣三个 hook 第一行即 return,零 DB 往返,偏低 10 倍),真值 **p99 23.4ms**。**5ms 的 gate 结论仍成立**(按 23.4ms 的 +21% 定的),但 PRD 写的**理由**是错的 —— 照原文复算会得出「50ms 也不过 20 倍,再放宽无妨」。以 `operations.md` 为准。
8. **`minEventVersion` 缺语义定义,直接影响 ACCOUNT_FIRST 等价性。** §3.4a 把 ACCOUNT_FIRST 映射为条件 `event.depositIndex==1`,但 `depositIndex` 随 2a 以 v2 补入,**存量 v1 事件永远没有该字段**,求值得 `undefined==1` → 静默不发。定死:①DEPOSIT 模板的 `minEventVersion` **强制 ≥2**;②低于 `minEventVersion` 的事件**跳过而非求值**;③跳过必须留痕(计数进 job summary),**不得静默**。
9. **2a 产出的规则必须物理无法进入 ACTIVE。** §5 已定「2b 不做不可逆切换、2c 才切换」,但 2a 就要建 `api/admin/promo-rules/*` 与后台编辑器,而 `promo.activate` 权限归 2c(`permissions.ts` 现仅有 `marketing.manage`)—— 交叉处 = 2a 期间「编辑规则的人自己点激活」且无审批,半成品引擎可发真钱。定死:2a 的状态机**只允许 `DRAFT→SHADOW`**,`→ACTIVE` 的转移在 2a 不实现(SHADOW 的执行体归 2c,故 2a 阶段是安全死路)。
   - 连带:**新建 `PromoCounter` / `PromoCounterApply` / `PromoShadowHit` 时必须同批加入 `CAPTURE_EXCLUDED_TABLES`**(`reporting.ts:20`)。捕获是数据库触发器按「未排除即捕获」工作,漏登记 = 自托管写放大翻倍,**且没有任何测试会红**。2a 须补一条「新表必须显式登记捕获归属」的断言。

### C. 阶段 2b 开工前审计(10–11,2026-07-22)

10. **影子执行器由 2c 前移到 2b;§4 的 2b 性能/并发/PAUSE 验收改在影子路径上验。** §4 的 2b 验收有 5 条隐含「规则可 ACTIVE、执行器已接线」,与勘误 B.9(2a/2b 期间 ACTIVE 不可达)和 A4 的接线决定冲突 —— 照字面做要么撕安全边界、要么全部走测试后门。影子执行 = 只算不发、写 `PromoShadowHit`、零 Posting,本身无资损面;前移后 2b 的契约在真实路径上量,且 2c 开工时「影子 7 天零 diff」的数据已在攒。`PromoShadowHit` 建表随之前移(§5 原归 2c 的「影子层」拆成:执行体+表=2b,diff 报表+切换=2c)。**ACTIVE 不可达不变。**
11. **`PromoCounter` / `PromoCounterApply` 与 §4「counter 阈值并发」验收顺延出 2b。** DSL 条件面无 `counter.*`、CASHBACK 走 population、MANUAL 走 invocation —— counter 机制在 2b 没有任何消费方,建表即死表(与 plan §10 P2-9 同判)。顺延到首个引用 counter 的规则能力(任务/成就)落地时;§3.4c 定死的原子性方案(阈值判定同事务同锁 + `PromoCounterApply` inbox 幂等)不变,只是晚建。

### D. 阶段 2c 开工前审计(12–14,2026-07-22)

12. **「Campaign 转只读」走**第三个租户开关** `promoRulesV2`,不是改 Campaign 数据。** §3.6 只说了「搬运与置只读同一事务」,没说只读怎么表达 —— 而 `Campaign` 上没有任何只读载体。把 status 置非 ACTIVE 会**破坏历史语义**(报表按 status 分组,一改全部历史活动看起来都结束了)。定死:判定权在开关(与 `rewardsV2`/`dispatchV2` 同形,可按租户灰度、回退只需翻开关);`Campaign.frozenAt` 同批加但**只作审计留痕**。
13. **审批对象是 `contentHash`,故 `approvedBy` 必须与通过审批时的 hash 绑定。** §3.4e 要求「规则 JSON 改一字审批失效」,而现有 `approvedBy String[]` 只存 admin id —— 改一字后旧签名仍在,四眼形同虚设。定死:加 `approvedHash`,`savePromoRuleSpec` 里 hash 变化即清空 `approvedBy`;`submittedBy` 在 DRAFT→SHADOW 时落值(四眼的前提是"提交人"存在)。
14. **双轨退役顺序定死**:先全量切 `promoRulesV2` → 观察 → 再退役 `campaigns+cashback` 的 v1 直调 → 最后删旧分支。反序会出现「L3 已发、L1 旧路径也发」的窗口 —— 锚能兜住,但没必要把 P0-2 的锚设计推到极限。

### E. 阶段 2c 施工中发现(15–16,2026-07-22)

15. **⚠️ 推翻「幂等键含 version」:发放幂等键**不得**含 `ruleVersion`。** §3.4e 与施工顺序都写了「幂等键含 version」,但 `rewards.ts` 的 `keys` 注释(阶段 0 就写下的)是相反口径,而**那一条才是对的**:规则 v1 已为事件 E 发过 → 键 `promo:{ruleId}:{orderId}`;规则改版到 v2;E 被重投(至少一次投递是常态)→ 键里若含版本,新键查不到旧行 → **二次发钱**。含版本**没有任何上游收益**:新事件本来就按当前 spec 求值,不需要键来区分。版本要留痕就落**数据**(`RewardGrant.ruleVersion`,对账用),不落键。
    - 证据在 `e2e-promo-executor.ts` ④b:该组刻意用**无 `sourceCampaignId` 的纯新建规则**,把 `BonusGrant @@unique(campaignId, sourceRef)` 这层兜底撤掉(campaignId=null ⇒ Postgres 视 NULL 互不相同,约束不生效),让**只剩幂等键**把守;把版本塞进键后该组立刻红。
    - ⚠️ 第一版测试(④)**没能证伪**——它被唯一约束兜住了。约束在两种真实情形下失效:纯新建规则、以及 `creditCash`(压根不写 BonusGrant)。所以那两种情形下,幂等键是**唯一**防线。
16. **CANARY 一档在 C5 仍不放开。** §3.4e 的六态里 CANARY 需按 `User.tags` 只对少数真人真发,而 C5 的执行器只认 ACTIVE。放开一个**没有执行体**的状态,会造出"看起来在灰度、实际一分钱不发"的静默失效 —— 与本 PRD 一路在防的形态相同。开这一档的前提是先实现 tags 命中的执行分支。

## 0. 关联与复用(防"另起一套")

| 已有模块 / 规则 | 关系 | 说明(怎么接、动了什么) |
|---|---|---|
| `bonus.ts`(锁定奖金/打码/转真金/退款) | **复用+提升** | `grantBonusInTx`/`grantLockedBonusInTx`/`recordWagering`/`resolveCompleted` 是已收敛的"锁定打码"逻辑,提升为 L1 原语 `grantLockedBonus`,不重造 |
| `ledger.ts` `postJournal` | **复用** | 所有 L1 原语的唯一记账出口;不新开发钱通道 |
| `campaigns.ts`(Campaign 表 + DEPOSIT/MANUAL/CASHBACK) | **迁移** | 三类促销用规则模板等价表达后迁入 `PromoRule`;Campaign 表进入只读(见 §3.6) |
| `checkin.ts` / `cashback.ts` / `referrals.ts`(里程碑现金)/ `vipRewards.ts`(免打码) | **收编** | 内联现金直发 `EXTERNAL→USER` 收敛为 `creditCash.grant`,统一护栏 |
| `referrals.ts`(claim)/ `rebateClaim.ts`(claim) | **部分收编** | **轮2 修正**:referral claim 是 `REFERRAL→USER` 归 `claimClaimable`;rebate claim 的 scan/lock/`claimedCents` 回写**域内保留**,仅 posting 调 `creditCash.credit`(§3.2) |
| `analyticsEvents.ts`(`AnalyticsEvent` 事件流) | **提升为触发源** | 现仅作埋点;L2 让它成为发放的**触发源**(emit→dispatch),并在 L1 强制"发钱必 emit" |
| `scheduler.ts`(JOBS registry) | **复用** | 定时触发类规则(返现/关窗/周期)复用现有 job 机制,不新建调度器 |
| `riskProfile.ts`(0-100 画像) | **复用(远期)** | AI ⑤ 画像特征来源,本 PRD 不动 |
| VIP 体系(`vipXp`/`vipConfig`/`vipPeriods`/`vipRewards`)、多级返佣(`referrals`) | **保持独立领域** | **非目标**:不塞进规则引擎(见 §2);仅改为"发钱走 L1、触发走 L2" |

> 判据:凡"发钱"的路径,最终都必须经 L1 的 **5 个原语**(§3.2)——这是本 PRD 唯一强制统一点。**例外须显式登记**(admin_adjust 双向调账、返水计数器计提、各 claim 的域内 scan/回写,见 §3.2/§3.3a)。

## 1. 背景与问题

产品初期陆续做了 11 个营销子系统,各自接线、各自(不)设护栏,暴露一个根因(**无中心化"营销发放"抽象**)与七个症状:

1. 🔴 **触发碎片化**:同一"下注结算"被 3 投注入口 × 3 hook = 9 处手工接线(`play/route.ts` / `pp/wallet.ts` / `lottery.ts` 各调 `recordWagering`+`accrueReferralCommission`+`accrueRealtimeRebate`);"充值到账"被 `deposits.ts` 3 处各自调 `applyDepositBonus`+`applyReferralMilestones`。漏接即静默丢发放,无编译期保护。
2. 🔴 **预算护栏不均**:仅 Campaign 表三类促销有租户级预算硬顶(`campaigns.ts` `campaignGrantable` + `bonus.ts` `budgetCents FOR UPDATE`);签到 / 返佣 / 返水 / VIP 礼金 / 里程碑**全裸发**,仅个体/周期封顶,无"本活动最多发 X"。同一平台两套资金管控标准。
3. 🔴 **幂等三档并存**:强(DB 唯一约束:`BonusGrant`/`ReferralMilestoneAward`/`VipReward`/`RebateSettlement`)/ 行锁+advisory(rebate/referral-claim)/ **弱(`checkin.ts` 仅事务内读 `lastCheckinAt` 判同日,无 `FOR UPDATE` 无唯一行 → 并发双领;`ReferralEarning` 无唯一约束,`roundId` 缺省时完全无去重)**。
4. 🟡 **发钱分录内联复制 6+ 处**(轮2 修正分类):**现金直发** `EXTERNAL→USER` 于 `checkin.ts:102`/`cashback.ts:70`/`referrals.ts:214`(里程碑现金)/`vipRewards.ts:57`;**领取(方向不同,非现金直发)** `referrals.ts:137`(`REFERRAL→USER`)/`rebateClaim.ts:57`(`EXTERNAL→USER`+计数器回写)。均无公共原语;`cashback.ts` 甚至手搓 `status=COMPLETED` 的 `BonusGrant` 伪装发放记录。
5. 🟡 **埋点看代码路径而非"是否发钱"**:BONUS 路径 emit `bonusGranted`,CASH 路径不 emit;签到/返佣全程无事件 → 报表/风控/LTV 归因黑洞。
6. 🟡 **配置存储分裂**:Campaign 表(结构化,有生命周期)vs `tenant.config` JSON(弱类型,运行时手写校验:checkin/referral/rebate/vip)vs User 行状态(streak)。同类"营销活动"一半有治理一半没有。
7. 🟢 **语义映射**:3 类可直接映射"事件→条件→奖励",6 类需引擎补窗口聚合/累计计数/周期触发/两段领取原语。

## 2. 目标与非目标

**目标(可衡量)**
- L1:所有发钱路径(含 VIP/返佣/签到)收敛为 **5 个原语**,护栏**按动作类别分档**(发放/计提=key 幂等+预算;领取=lock 幂等+只 emit,见 §3.2a 矩阵)——症状 2/3/4/5 一次抹平。
- L2:9+3 处手工接线收敛为"emit(event) → dispatch → 订阅者",新增投注品类只 emit 一次——症状 1。
- L3:可配置促销(充值奖励/手动/返现/未来任务成就)迁入 `PromoRule`(事件+条件+奖励),新玩法零代码——症状 6。
- AI ④:NL → PromoRule JSON,仅作用于 L3 那一类,人工审批 + 预算硬顶。

**非目标(明确不做,防范围蔓延)**
- ❌ **不把 VIP 体系、多级返佣、签到状态机塞进规则引擎**——它们是有内聚领域模型的长期机制/玩家进度,强行通用化得不偿失。它们只在"发钱(走 L1)、触发(订阅 L2)"两点共享地基。
- ❌ 不改账本 `ledger.ts` 语义、不改现有资金正确性(阶段 0 为行为等价重构 + 加护栏)。
- ❌ 不做转盘/宝箱的随机引擎、锦标赛排名结算(独立领域,后续单独 PRD)。
- ❌ 本 PRD 不实现 AI 的**生成侧**(NL→JSON);但**接收侧是本 PRD 交付物**——`PromoRule.source` 字段、§3.4d 经济不变量 zod 校验、§3.4e 四眼审批与 `promo.activate` 权限,否则 AI 层落地时无兜底。

## 3. 功能与规则

### 3.1 目标架构(四层)
```
L3 规则引擎(促销容器) │ 独立领域(VIP/返佣/签到/转盘…)   ← 上层按语义各归其位
        └──────────────┬──────────────┘
                        ▼ 都经下面两层
L2 事件总线  emit(event) → dispatch → 订阅规则/订阅领域
L1 发放执行器 creditCash(.grant/.credit) / grantLockedBonus / accrueClaimable
              / claimClaimable / sendMessage   + 分档护栏
L0 双分录账本 postJournal(不动)
```

### 3.2 L1 发放执行器(新 `src/lib/rewards.ts`)—— 5 原语
> **对抗评审修订(P0-2)**:原 4 原语把「计提(accrue)/领取(claim)/现金直发(credit)」三种动作混为两类,`creditCash`(EXTERNAL→USER)覆盖不了 referral claim(**REFERRAL→USER**,账本方向不同)。补第 5 原语 `claimClaimable`。**返水维持计数器模型**(见下),不套进 accrueClaimable(否则违反行为等价)。

所有原语签名统一 `(tx, args)`,**在调用方的事务内**同步执行。**但不能对所有原语强制同一套护栏**——第二轮复审(P0)证明:「领取(claim)」类靠 `FOR UPDATE`/lock 幂等、同一用户可**合法重复领取**,强给 key 落唯一约束会导致「第二次领取被拒」资金/功能故障。故护栏按**动作类别**分档(见 §3.2a 矩阵)。

| 原语 | 动作类别 | 账本动作 | 收编谁(核实后) |
|---|---|---|---|
| `creditCash.grant(tx, {…,reason,idempotencyKey,budgetRef?})` | **发放**(key 幂等) | `EXTERNAL→USER` | checkin `checkin.ts:102` / cashback-CASH `cashback.ts:70` / 里程碑现金分支 `referrals.ts:214` / VIP 免打码 `vipRewards.ts:57` |
| `creditCash.credit(tx, {…,reason})`(**无 key 变体**) | **调账贷记**(靠上游锁,无 key) | `EXTERNAL→USER` | rebate 领取的 posting 那步 `rebateClaim.ts:56-60`(**域内保留 advisory lock + 多行扫描 + `claimedCents` 回写**,仅把 posting 换成本变体) |
| `grantLockedBonus(tx, {…,wageringRequiredCents,expiryDays,budgetRef,idempotencyKey})` | **发放**(key 幂等) | `EXTERNAL→BONUS` + `BonusGrant` | 充值奖励 / 手动 / 返现-BONUS / VIP 礼金-打码 / 里程碑打码分支。合并现 `grantBonusInTx`/`grantLockedBonusInTx`:campaign 语义(`grantedCents` 累加、`campaignId` emit)**由 `budgetRef` 后端 + `sourceMeta` 承载,不在原语内 `if(campaign)`** |
| `accrueClaimable(tx, {account:'REFERRAL',…,idempotencyKey})` | **计提**(key 幂等) | `EXTERNAL→REFERRAL` | **仅返佣单级计提** `referrals.ts:84-91`;多笔由领域侧链遍历循环驱动,原语单笔 |
| `claimClaimable(tx, {account:'REFERRAL',…})` | **领取**(lock 幂等,**不落 key、只 emit**) | `REFERRAL→USER`(锁行复检) | referral 领取 `referrals.ts:136-142`。**单币单账户**;币种循环 + `minClaim` 门槛留 referrals 领域(对称于 accrue 的「多笔留领域」) |
| `sendMessage(tx, {…,template,params})` | 通知 | 无资金 | 通知类奖励 |

**返水领取(rebate claim)与返水计提对称——不"归 creditCash 收编",而是域内保留**:`rebateClaim.ts:41-61` = advisory lock + 多行 `FOR UPDATE` 扫描未领满行 + 差额聚合 + posting + `UPDATE claimedCents=rebateCents` 回写。这套 scan/lock/聚合/回写是不可约的返水领域逻辑,**仅第 4 步 posting 调 `creditCash.credit`(无 key 变体)**,其余留 `rebateClaim.ts`。
**返水计提(第 6 类「计数器计提」)不入上表**:`accrueRealtimeRebate`/`settleDailyRebate` 只 upsert `RebateSettlement.rebateCents`(**不触账本**)+ 日封顶跨组累计,保持独立;`RAKEBACK` 账户为死枚举(全项目零引用),不启用。
**里程碑运行时二分**:`applyReferralMilestones` 内按 `wageringMult>0?` 调 `grantLockedBonus` 或 `creditCash.grant`,config 分支留 referrals 领域(§4 阶段0 的 grep 判据按分支实测,不重复计入)。

### 3.2a 幂等/预算 backend 矩阵(第二轮复审 P0/P1 核心——kickoff 前必须定死)
> 修订用「新建统一表 + 旧的不作主判据」消解不一致时,漏了「三类动作 × 幂等机制 × 预算后端 × 旧域表是否仍写」的并存规则。此表定死,避免照字面开发撞墙。

| 子系统/动作 | 类别 | 幂等机制 | 预算后端 | 旧域表是否仍写 |
|---|---|---|---|---|
| 充值奖励/手动/返现-BONUS/里程碑-打码 | 发放 | **key→RewardGrant** | campaign→`Campaign.grantedCents` FOR UPDATE(**阶段 0–2b 不迁;2c 迁移时按 §3.6 原值搬运至 `RewardBudget`**);机制级→`RewardBudget.scopeKey` | 仍写 `BonusGrant`(生命周期锚点,`recordWagering` FOR UPDATE 依赖它) |
| 签到 | 发放 | key `checkin:{uid}:{date}`→RewardGrant | 机制级 `RewardBudget` | **新增每日领取行**(现无) |
| 返佣计提 | 计提 | key `ref:{roundId}:{level}`→RewardGrant;**roundId 缺省→退化为 lock 尽力去重(见 §4)** | 机制级 `RewardBudget` | 仍写 `ReferralEarning` |
| VIP 礼金/里程碑现金 | 发放 | key→RewardGrant | 机制级 `RewardBudget` | 仍写 `VipReward`/`ReferralMilestoneAward`(`grantId` 回写等锚点) |
| referral 领取 | 领取 | **lock(REFERRAL 余额 FOR UPDATE),不落 key、只 emit** | 无 | — |
| 返水领取 | 领取 | **lock(advisory + RebateSettlement FOR UPDATE),不落 key、只 emit** | 无 | 回写 `RebateSettlement.claimedCents` |
| **返现-CASH**(第五轮补:唯一「现金直发却挂 campaign 预算」组合) | 发放 | key `cashback:{campaignId}:{uid}:{periodKey}`→RewardGrant | campaign→`Campaign.grantedCents` FOR UPDATE(**阶段 0–2b 不迁;2c 按 §3.6 搬运**,`cashback.ts:88` 同样 increment) | **仍写假 BonusGrant(COMPLETED)作发放记录**(现幂等锚 `@@unique([campaignId,sourceRef])`),迁移期读时以 RewardGrant 为准;清理另记技术债 |
| sendMessage | 通知 | 无幂等键 | 无预算 | — |
| **L3 规则-事件触发**(第四轮补) | 发放 | key `promo:{ruleId}:{version}:{eventId}`→RewardGrant(`AnalyticsEvent.id` 是 cuid,可作幂等锚) | `RewardBudget.scopeKey='promo:{ruleId}'`(软/strict 见 §3.4c) | 不写域表(BonusGrant 由 grantLockedBonus 承载) |
| **L3 规则-计数器阈值**(第四轮补) | 发放 | key `promo:{ruleId}:{version}:{uid}:{windowKey}`→RewardGrant | 同上 | — |

**双轨切换开关(第六轮回填 §3)**:载体 `tenant.config.rewardsV2: string[]`(已切换的子系统名,零新基建);**粒度 = 整子系统 × 整租户**(禁按用户百分比,否则同租户两套幂等域);双轨期**旧路径也补写 RewardGrant(仅写不判)**消除切换瞬间幂等真空;回滚 = 翻开关,已写行保留不删。
**双行写入顺序(P1)**:同 tx 内**先插 RewardGrant(idempotencyKey unique 做闸)→ 再写域表行**;RewardGrant 冲突即整 tx 回滚(域表行不孤悬)。迁移期**读时以 RewardGrant 为准**。
**预算单一权威计数点(P1)**:`budgetRef` 抽象须能指向两种后端(Campaign 行 / RewardBudget.scopeKey),原语内**只累加一处**,禁双写;campaign 路径不迁、继续用 `Campaign.grantedCents`。
**留痕**:原语内 emit 与发放同事务;奖金后续状态迁移见 §3.3a。

### 3.3 L2 事件总线(**复用 `AnalyticsEvent` 作事件行存储,不另起 promoBus**)
> **第三轮跨模块修订**:`AnalyticsEvent` 不在 `reporting.ts` 的 `CAPTURE_EXCLUDED_TABLES` → 已被全表捕获 + 可重放。故 L2 **事件行复用 `AnalyticsEvent`**(已埋点、已被 instance 上报),`dispatch` 只是"读已提交 AnalyticsEvent → fan-out 订阅者"的一层;**不新建 promoBus 事件表**(否则两套事件系统,且若新表不被捕获则 instance 丢触发历史)。订阅注册表的宿主与投递保证见 **§3.3b 投递契约**(内存态注册仅在「即时 dispatch」模式成立)。
> **对抗评审修订(P0-1,资损级):必须区分「事务内同步副作用」与「post-commit 旁路发放」,严禁把打码推进挪进 post-commit 总线。** `recordWagering`(打码推进,`bonus.ts:195`)是**事务内**调用(`engine.ts:140` / `pp/wallet.ts:175` / `lottery.ts:521`),含 `SELECT FOR UPDATE` 并触发 `resolveCompletedInTx` 把 BONUS→USER 转真金;其锁正是防 `$100→$100×N` 并发资损的地基。若改成事件订阅 post-commit dispatch,原子性失效、复活资损,或 best-effort 丢事件致打码永不推进。

**术语分离(定死两义)**:
- **`emit`** = 在**发放/下注事务内**追加一条事件行(与副作用原子,用于留痕/回填)。作为「触发源」的 `bet.settled`/`deposit.credited` 的**事件行**在事务内 emit。
- **`dispatch`** = **post-commit** 读已提交事件,fan-out 到**只允许 post-commit 的订阅者**;失败 best-effort 不回滚真钱。

**两类下游,泾渭分明**:
| 下游 | 时序 | 例 |
|---|---|---|
| **事务内同步副作用**(不进 dispatch,保留 in-tx 直调) | 与下注/发放同事务 | 打码推进 `recordWagering`、转真金 `resolveCompletedInTx` |
| **post-commit 旁路发放**(走 dispatch 订阅) | commit 后 best-effort | 返佣 `accrueReferralCommission`、返水 `accrueRealtimeRebate`、里程碑、L3 促销规则 |

- 触发源事件(`deposit.credited`/`bet.settled`/`login.daily`/`vip.levelup`/`lottery.settled`)+ 现有 6 类埋点保留。
- 迁移(阶段 1):只把**本就 post-commit** 的手工接线(`deposits.ts` applyDepositBonus/applyReferralMilestones、`accrueReferralCommission`、`accrueRealtimeRebate`)换成 dispatch 订阅;**`recordWagering`(pp/wallet.ts:175、lottery.ts:521、engine.ts:140)保持事务内直调,不接入总线**。

### 3.3b L2 投递契约(**第六轮 L2 专项:4 个 P0 —— 与 §3.2a 同级,kickoff 前必须定死**)
> 根因:PRD 从头到尾**没有定义「投递保证」**。§3.2a 为 L1 定了「动作×幂等×预算」矩阵,L2 需要一张对等的「事件×投递语义×订阅者幂等锚×时间口径」矩阵。

**① dispatch 宿主与恰好一次(P0)**:PRD 原文同时写「订阅注册表是内存态」(暗示进程内直调)与「多进程缓存失效」(暗示每进程都跑 dispatch),二者不能同时成立。且 `ecosystem.config.js:18-21` 的单实例不变量只点名 bs-signer/bs-report/bs-watch —— **bs-app 不在其中,是文档上唯一「可以扩」的进程**,扩容即 N 倍发放。**定死双模式**:
- **即时 dispatch**(`deposit.credited`/`vip.levelup` 等低频):请求进程内 post-commit 直调,延迟 SLA <1s
- **批 dispatch**(`bet.settled` 等高频):`scheduler.ts` JOBS 新增 `promo-dispatch`,天然吃 `claim()` 单赢家语义;延迟 SLA = tick(~15s)+ interval
- **投递状态外置**:ADR-18 定 AnalyticsEvent「只追加绝不 update」,故**不得在事件行上标记已投递** → 用 `EventDispatch(eventId, subscriber, status) @@unique([eventId,subscriber])` 或 SystemState 游标
- 并在 `ecosystem.config.js` 不变量注释显式加入 bs-app,或 dispatch 全程走 claim/advisory 保护(二选一)

**② 投递语义 = 至少一次 → 每个订阅者必须自带幂等锚(P0)**:
| 订阅者 | 现有幂等锚 | 状态 |
|---|---|---|
| `applyDepositBonus` | `BonusGrant @@unique([campaignId,sourceRef])` | ✅ 安全 |
| `applyReferralMilestones` | `ReferralMilestoneAward @@unique` | ✅ 安全 |
| `accrueReferralCommission` | advisory lock + roundId 复检 | ✅ 安全 |
| **`accrueRealtimeRebate`** | **无** —— `rebateAccrual.ts:62-68` 裸 `increment`,`lottery.ts:534` 注释自陈「裸 increment,无按期幂等」 | 🔴 **重复投递=直接多发返水** |

→ **阶段 1 硬前置**:给 `RebateSettlement` 加 roundId 维度或新增 `RebateAccrualLog(tenantId,roundId) @@unique`,使其达到与 referral 同级的幂等。**未补齐前不得把返水接入 dispatch。**

**③ 事件粒度契约:埋点事件 ≠ 触发事件(P0)**:PRD 假设「一注=一事件=一次 fan-out」,但现实三源三形态 —— inhouse 逐注对齐;**PP 是 bet/win 两回调**(`wallet.ts:193` rebate 挂 bet 侧、`:273` referral 挂 win 侧且吃整局汇总,注释记录了 REF-L1 超额计提的旧坑);**lottery 逐注 emit 但聚合计提**(`lottery.ts:490` vs `:584/:590`,且聚合侧受 `finalizeDraw` 抢占保护)。单个 `bet.settled` 无论 emit 在哪一端都破坏 §4「逐笔一致」。**定死**:PP 发 `bet.placed` / `round.settled` 两类事件;lottery 在 `accruePostSettlement` 处发 round 级事件,逐注 `bet.settled` **仅作埋点不作触发**。每个 trigger event 须声明:emit 点、一个业务 round 产生几条、订阅者按事件还是按 round 消费。

**④ 订阅者注册契约(P1)**:每个订阅者声明 `{事件类型, 幂等锚点, 超时, 是否可重放}`;**无幂等锚点者不许注册**;订阅者间独立 try/catch 独立超时,失败不传染(复现现状 `play/route.ts:56-95` 五个独立 try/catch 的隔离契约);**「超时」= 不等待其结果,不是取消** —— 被放弃的 `$transaction` 仍会在后台提交,故可超时的订阅者必须自带幂等锚(否则既发钱又被回填再发)。

**⑤ 时间与版本求值语义(P1)**:**`asOf = event.occurredAt` 是一切窗口/资格判定的权威时间** —— 现有订阅者用 `new Date()`(`rebateAccrual.ts:53`),回填一条昨天的事件会记进今天并吃今天的日封顶;订阅者签名统一加 `asOf`。**缺失字段语义定死**:条件求值遇未定义字段一律「规则不命中 + 计 `rule.skipped.missing_field` 指标」,禁止当 null 参与比较;规则声明 `minEventVersion`,低于该版本的事件直接跳过。

**⑥ 事件类型注册表(P1)**:`type` 现为裸字符串(`schema.prisma:1287` 仅注释约束),拼错即零订阅者匹配、静默丢发放 —— 与要消灭的症状 1 同构。落 `EventTypes` const 联合 + payload zod 注册表,emit 与订阅同源(拼错即编译失败)。**`login.daily`/`lottery.settled` 现零实现**(`checkin.ts` 无 emit),须排进阶段 1 或从 §3.3 触发源清单删除。

**⑦ 事件流运维(P1)**:AnalyticsEvent 变触发源后写入量与查询模式都变(PP 频次最高,自托管下每条再带一条 OutboxEvent);现**无留存/归档策略**(对照 `OutboxEvent` 有 `purgeSentOutbox`),且它是**玩家热路径读**(`api/vip/rewards/route.ts:17`)。补:轮询所需索引(`(type, occurredAt)`)、保留期、自托管 2N 放大量级评估、**玩家删除权与 ADR-18「只追加」的冲突处置**(§6)。

### 3.3a L1 边界:发放入口 vs 奖金生命周期后半段(评审 P2)
**5 原语**是「**发放入口**」。奖金后续状态迁移——转真金 `resolveCompletedInTx`(BONUS→USER)、过期没收 `forfeitGrantInTx`/`expireDueBonuses`(BONUS→EXTERNAL)、退款联动——**仍属 `bonus.ts` 领域**,不强塞原语;但**也须经统一 emit**(转真金/没收各发一条事件),消灭 §1 症状 5 的归因黑洞。
- **BON-M1 遗留显式登记(不由本重构解决)**:`walletRefund` 只退本金、不反向扣减该注推进的打码进度,已转真金则无法回退 → 可套利(`roadmap.md` 记,用户 2026-07-08 暂缓)。L1 重构**不修复**它;`grantLockedBonus` 若要为其铺路需记录「每注贡献打码额」,超出本 PRD 范围,保持暂缓。读者勿误以为统一后自动修复。
- **原语外合法例外登记(第二轮复审 P2)**:运营手动调账 `admin_adjust`(`app/api/admin/users/route.ts:112-121`,EXTERNAL→USER,**可正可负双向扣款**)不是 reward 发放、creditCash 只贷记承载不了负向,**不收编**;登记为「原语外合法内联 posting」。§4 的收编完整性 grep 判据据此排除它。

### 3.4 L3 规则引擎(新 `PromoRule` + `src/lib/promoRules.ts`)
> **第四轮专项审核修订**:原 4 条 bullet 是照最简场景写的,未对着 `campaigns.ts`/`cashback.ts` 真实字段核过 —— 5 个 P0。以下 a–e 是 kickoff 前必须定死的规格。**设计顺序铁律:先能等价表达存量,再谈新玩法。**

- **规则 = WHEN 触发 + IF 条件(白名单 DSL)+ THEN 动作(调 L1 原语)**,`PromoRule` + `PromoCounter` 两表。

#### 3.4a 冲突 / 优先级 / 限次(**P0 · 唯一资损级空白**)
现有三模板是**三套不同的冲突语义**,引擎的自然默认「全发」会同时违背其中两条,并使单笔敞口按在线规则数倍增:

| 模板 | 既有语义 | 证据 |
|---|---|---|
| DEPOSIT | **互斥**:一笔充值只发一个活动,隐式优先级 = `createdAt desc` | `campaigns.ts:197,204-207,250 return; // one deposit -> one campaign`;**已是成文产品承诺** `docs/marketing.md:26`「最新创建优先」、`flows.md:198-204` |
| CASHBACK | **叠加**:外层遍历所有 ACTIVE 活动不 break,同一用户同周期被 N 个活动各发一次 | `cashback.ts:99`(`break` 仅本活动预算耗尽) |
| MANUAL | **显式指定**:运营选活动 + 选人,不参与匹配 | `campaigns.ts:255` |

**定死**:①`PromoRule.priority Int`(显式;迁移按 `createdAt desc` 的 rank 回填,保证等价)②`exclusivityGroup String?` + `mode: 'exclusive'|'stackable'` —— 同 group 内按 priority 命中第一条即停(等价于现 `return`),跨 group 可叠加 ③冲突模式是**规则的一等字段而非引擎全局常量**;迁移映射:DEPOSIT→exclusive(group='deposit-bonus')、CASHBACK→stackable、MANUAL→invocation 不参与匹配 ④新事件默认 exclusive(安全侧默认);**exclusivity 判定粒度一律 per-user**(对每个候选人独立按 priority 取同 group 第一条),sweep 与 event 同语义,跨 sweep 批次去重靠 `limits.dedupeBy:'user+window'` 而非 exclusivity⑤**锁定奖金类动作默认 exclusive**——否则一次充值产生 3–5 笔 grant,每注 `recordWagering` 要 FOR UPDATE 锁全部 ACTIVE grant(`bonus.ts:207-213`)、玩家侧显示「排队中 ×5」且末笔可能过期没收(观感=送的拿不到)。

**限次原语**(`counter.*` 是累加值,**承载不了去重/限次**):`limits: { perUser: {max, window: 'lifetime'|'day'|'week'|'campaign'}, dedupeBy: 'event.id'|'event.orderId'|'user+window' }`,并**与幂等键生成绑定**(dedupeBy 决定 idempotencyKey 后缀)。迁移映射既有 `depositScope` 四枚举:ACCOUNT_FIRST→`perUser{max:1,window:'lifetime'}`+条件 `event.depositIndex==1`;CAMPAIGN_FIRST→`perUser{max:1,window:'campaign'}`;EVERY→`dedupeBy:'event.orderId'`;FIRST_N→`perUser{max:ladder.length}`+ladder 公式。

#### 3.4b DSL 规格(**P0 · 触发模型 + 输入面 + 动作参数**)
**触发器三分类**(原「WHEN 事件」表达不了 3 模板中的 2 个):
- `event` —— per-player 事件(充值奖励、任务)
- `invocation` —— 运营/API 显式调用(**承载 MANUAL**;规则退化为"带预算和护栏的发放模板",不进 dispatch 匹配)
- `sweep` —— 定时 + **域内 population provider** 产出候选人群(**承载 CASHBACK**)。`cashback.ts:36-56 netLossByUser` 三源聚合(GameRound/ProviderTransaction/LotteryBet)**保留在域内注册为 provider**,DSL 只声明 `population:'netLoss', period:WEEKLY` —— **绝不在 DSL 里重造三源聚合**(重造必然破坏等价)。

**条件输入面**(现有事件 payload 缺字段,必须先补契约):
- 事件契约:`deposit.credited` 需补 `depositIndex`/`orderId`(现 payload 仅 `{usdCents,method,network}`)、`bet.settled` 补 `roundId`;**AnalyticsEvent 是只追加不可变流,加字段须 bump version**;**payload 一旦被规则引用即成兼容契约,不得删字段**。
- `player.*` = **dispatch 时一次性加载的玩家快照**(单次 User 查询,所有规则共享,**禁止 per-rule 查询**),白名单 `{vipLevel, country, status, daysSinceRegister, checkinStreak, riskBand, tags}`。`riskBand` 复用 `riskProfile.ts:162`,**`riskBand='high'` 是引擎级硬编码排除条件,不可由规则/模板/AI 覆盖**(第六轮修正:原写「模板默认条件」与 §6 标 🔴 的责任博彩红线冲突 —— 按 §3 实现就会做成可关闭的默认值)。见 §3.4d 第 6 条。`tags` 需新增 `User.tags String[]`(同时解决 §3.4e 灰度基质,一改两得)。

**金额公式**(现有 3 种算法,原 DSL 缺 2 种):`{fixed, percentOf+cap, tiered(byAmount), ladder(byIndex)}` —— `ladder` 承载 FIRST_N 的**按笔序索引**(`campaigns.ts:16-32`)。打码基数 `DEPOSIT_PLUS_BONUS` 会**引用金额公式的输出**(`campaigns.ts:35-42`),**保守做法:把 `wageringBasis` 三枚举原样搬成动作参数**(更好证等价),不引入表达式求值。

**动作参数白名单**(原文零参数,但这些字段直接影响资金):`grantLockedBonus` 至少需 `maxConvertCents`(缺失=没收上限失效、放大出款,`bonus.ts:145-153`)、`expiryDays`(缺省会用 `bonus.ts:110` 的 30 天而非 Campaign 的 7 天 `schema:1134` → **迁移即不等价**)、`wageringGameScope`(缺失=可被低波动游戏刷穿打码)、`wageringBasis`。逐参数标注类型/必填/默认/zod 约束/AI 是否允许留空。

#### 3.4c 并发与性能契约(**P1 · 多处会拖垮下注**)
- **PromoCounter 阈值判定必须原子**:纯累加走 `upsert+increment`;**阈值判定与增量须同事务 + per-(user,windowKey) advisory lock**(直接抄 `rebateAccrual.ts:51-73` 的 lockKey 形态)。否则两笔并发下注同时把计数器推过阈值→双发,这是 L3 版的 `$100×N`。再叠 `promo:{ruleId}:{uid}:{windowKey}` 幂等键兜底。**⚠️ 第六轮:幂等键只保证「本窗口只发一次」,保证不了「这笔投注只被累加一次」** —— 至少一次投递会让计数器虚高(玩家提前跨阈值),`counterOnResume:'continue'` 还使误差永久累积。故 **increment 本身也要幂等**:新增 `PromoCounterApply(counterId, eventId) @@unique`,increment 前先插(冲突即跳过),与阈值判定同事务同锁。
- **计数器按语义共享而非 per-rule**:`weeklyBetCents` 全租户一份、多规则读同一 key —— 使写入量与规则数解耦。**自托管下写放大是 2N**(每次 PromoCounter 写在同事务再插一条 OutboxEvent,`reporting.ts:54,68`);**定论:PromoCounter 与 PromoShadowHit 加入 `CAPTURE_EXCLUDED_TABLES`** —— 均可由 RewardGrant/事件流重建,且是高频写入表,纳入捕获会使自托管写放大翻倍(与 §3.9-2 对影子计数器的表态一致)。
- **预算锁粒度**:`bonus.ts:52-56` 的 FOR UPDATE 在低频充值路径安全,搬到**每注**触发的规则上=同租户所有下注在这一行排队。定档:默认**软预算**(读快照判 + 事后累加,与 §3.9-3「软管控:告警不拦截」一致),仅显式 `budgetStrict:true` 才 FOR UPDATE;**高频事件类规则禁止 strict 预算**,改「每用户/每窗口封顶 + 定时对账告警」;scopeKey 预留分片 `promo:{ruleId}:{shard}`。
- **dispatch 不得拖响应**:现有 post-commit 副作用**全在请求线程串行 await**(`play/route.ts:56-95` 连续 5 个、`pp/wallet.ts:187-196,265-278` 是**三方 provider 回调有 SLA**)。定死:①单次 dispatch 总预算 **5ms**(2026-07-19 实测修正:现有 6 个 post-commit hook p99 净开销仅 2.3ms,原定 50ms 是其 20 倍;见 `operations.md` 性能基线)+ 单规则超时,超时放弃该规则(事件已留痕可回填)②ACTIVE 规则数上限 **每事件 ≤20**(SHADOW 规则**计入**该上限)+ **规则表内存缓存 + 版本号失效**(不是每注查库);**多进程失效通道**:缓存 TTL ≤10s 或用 `SystemState` 存单调 `promoRulesVersion`,dispatch 前读它决定是否重载 —— 保证 PAUSE 生效上界可量化③高频事件(bet.settled)的 dispatch **从请求线程解耦**(fire-and-forget 或 scheduler 批处理)。

#### 3.4d 经济不变量(**P1 · AI ④ 前置,白名单挡不住"语法合法但经济荒谬"**)
威胁模型不是注入,是经济学。一条完全合法的规则 `WHEN bet.settled IF always THEN creditCash percentOf(betCents,100%)` = 无限套利闭环。既有创建期已有两条铁律,DSL 一条都没继承 —— **做成 zod 层硬校验,不是审批人肉眼**:
①`percentOf` **必须带 cap**(继承 `campaigns.ts:144-146` PERCENT 强制 maxBonus)②`creditCash`(无打码现金)**禁绑 `bet.settled` 等高频事件**,或强制 `limits.perUser`+窗口封顶 ③**任何规则必须有 budgetRef**(继承 `campaigns.ts:156-162` MANUAL 铁律「否则=内控作案面」,推广到全部 `source='ai'`)④新增**租户级营销总预算**(防 N 条各自合规的规则加总失控)⑤激活前跑**静态 EV 估算**(最坏情况单用户日发放上限),超阈值**走平台级审批分支**(非拒绝,归 2c 与四眼审批同批)。⑥**`riskBand='high'` 引擎级硬闸**(合规红线,不可关闭,见 §6)。⑦**单日发放熔断**(规则级日累计超阈值自动 PAUSE,§7 回滚手段的落点)。
> 注:①②③ 是单规则 zod 可拒;**④租户级总预算是跨规则聚合**(需 `RewardBudget(scopeKey='tenant:marketing-total')` 承载,激活时校验余量);⑤是审批升级。三者机制不同,§4 验收须分开写。

#### 3.4e 生命周期 / 版本化 / 审批 / 灰度
- **六态**:`DRAFT → SHADOW → CANARY → ACTIVE → PAUSED → ENDED`。**SHADOW(影子)= 全量真实流量只算不发**,产出「命中人数/预计发放总额/单人最大」报表 —— 这是 AI 规则审批的**必需材料**,也是 §3.6 等价验证的手段;CANARY = 对 `User.tags` 命中的少数真人真发。(原文只有"DRAFT 灰度",既无实现基质——User 表无 isTest/tags——也混淆了"灰度"与"影子"。)
- **SHADOW/CANARY 参数(第六轮回填 §3)**:SHADOW 结果落 `PromoShadowHit(id, tenantId, ruleId, version, userId, amountCents, occurredAt)`(带 id 代理键;可由事件流重建,评估进 `CAPTURE_EXCLUDED_TABLES`);**SHADOW ≥7 天**;**CANARY 人数上限**可配;SHADOW 规则计入每事件 ≤20 上限。
- **版本化**:`version Int`(影响金额/条件/动作的编辑才 bump,status 变更不 bump);发放侧把 `ruleId+version+命中条件快照` 写进 `RewardGrant.sourceMeta`;**幂等键含 version**(改规则后重放同一事件不被旧键误判已发)。否则客诉/审计无从复算(现 `BonusGrant` provenance 只有 `campaignId/sourceType/sourceRef`,无 ruleId)。
- **审批流**(原文只有结论无机制):直接抄 `lottery.ts:411-424` 的成熟四眼先例 —— **提交人 ≠ 审批人**(`enteredBy===adminId` 即拒)、可配 N-of-M、审批对象是**规则 JSON 内容哈希**(改一字即失效需重批);**ACTIVE 不可编辑,只能"新版本+切换"**;回滚 = PAUSE **≤10s 内全实例生效**、已发 grant 不自动追回,但必须能一键列出「某规则某版本发过的全部 grant」。
- **权限**:新增 `promo.activate`(激活/审批)**独立于** `marketing.manage`(编辑)—— 否则"生成的人自己点激活"等于没有审批,§6「AI 永不直接发钱」失去兜底。(**已定死**:§3.9-4 仅作「建议」,以本条为准;§4/§5 已按本条落地。)
- **ENDED 后存量**:PromoRule **只能 ENDED 不能物理删除**(保证 grant 可回溯名称);已发 grant 生命周期不变(仍由 `bonus.ts` 过期/转真金管);PromoCounter 不清零(按语义 key 共享),重新 ACTIVE 时 `counterOnResume:'continue'|'reset'` 可配。

### 3.5 归属分类(哪些进 L3,哪些独立领域)
| 能力 | 归属 | 触发器(§3.4b) | **域内保留部分** |
|---|---|---|---|
| 充值奖励 / 未来任务·成就·节日 | **L3 规则引擎** | event | — |
| 手动发放 | **L3 规则引擎** | invocation | — |
| 亏损返现 | **L3(触发/金额/预算/限次)+ 域内(人群聚合)** | sweep | **`netLossByUser` 三源聚合留 `cashback.ts`** 作 population provider —— 绝不在 DSL 重造 |
| VIP 体系(XP+四件套+返水)/ 多级返佣 / 签到 / 转盘 / 锦标赛 | **独立领域**(仅发钱走 L1、触发订阅 L2) | — | 全部领域逻辑 |
| 签到 streak / VIP 水位 / 返水计提 | **独立存储**(玩家进度,非配置) | — | — |

### 3.6 旧 Campaign 迁移
M1 共存;M2 用 3 条"经典模板"把 DEPOSIT/MANUAL/CASHBACK 表达为 `PromoRule`(触发器分别为 event/invocation/sweep,见 §3.4b),等价验证后 Campaign 表停止新建、转只读展示,历史 `BonusGrant` 不动。

**预算搬运(P0 · 修 §3.2a 与本节的交叉矛盾)**:§3.2a 说 campaign 预算「不迁、继续用 `Campaign.grantedCents`」,本节说 Campaign 转只读 —— 交叉处会让**已花额度归零重算**(预算 $10,000 已发 $9,500 的活动迁成规则后可再发 $10,000,**单活动敞口翻倍且静默**)。定死:①迁移脚本把 `Campaign.budgetCents/grantedCents` **原值搬运**到 `RewardBudget(scopeKey='promo:{ruleId}')`;②搬运与「Campaign 置只读」**同一事务**;③回退路径同样把新计数搬回去。验收补:**迁移前后剩余额度 `(budgetCents - grantedCents)` 一致**。

**等价验证方法(P1 · 原文只有"同输入同发放"一句,不可操作)**——三层:
1. **纯函数层**:把 `campaigns.ts:16-32 depositBonusCents` 与 `:35-42 wageringRequiredCents` 抽为纯函数,用 fixture 矩阵(rewardMode × depositScope × tiers/ladder × min/max × basis)同时喂旧函数与 DSL 求值器断言相等(进 `npm test`,与 money/odds 同 harness)。
2. **顺序层**:多活动 fixture 断言**只发 priority 最高一条**,且与旧 `createdAt desc` 顺序一致。
3. **影子层**:M1 共存期旧路径保持权威、规则跑 **SHADOW**(§3.4e),逐日 diff「实发 vs 预计发」,**连续 N 天零 diff 才切换**。
> **窗口口径分裂另记技术债**:`cashback.ts:16-19` 用 `setHours(0,0,0,0)`(**服务器本地时区**),而 `rebateAccrual.ts:44`/`vipRewards.ts:127,179` 用 `tenantTzOffsetMin`(`tenant.ts:41`)。PromoCounter 的 windowKey 无论选哪套都会与 CASHBACK 现有窗口错位数小时 → 等价验证必失败,且原因是**口径分裂非实现 bug**。故 CASHBACK 窗口与三源聚合**不重实现**(用域内 population provider),口径统一单开技术债,不塞进本次迁移。

### 3.7 角色视角
- 玩家:阶段 0 无感(发放金额/时机不变)。**L3 阶段必须一并做玩家侧(第四轮 P1)**——否则"新玩法零代码"只覆盖后端发放,运营配了推不动,业务价值砍半:①奖金来源名称改查 `PromoRule.name`(现 `api/account/bonus/route.ts:10-15 SOURCE_LABEL` 是硬编码字典、`bonus.ts:310-312` 无 campaignId 必落兜底串「活动奖金」);②`PromoRule` 加玩家可见字段 `{displayName, description, bannerKey, visible}`,**`/promotions` 现仍是占位页**("活动即将上线")需渲染 ACTIVE+visible 规则;③counter 类规则须暴露进度(「已累计投注 $X / $Y」),否则任务型玩法不成立。若确定不做,须在 §2 非目标显式写明,不留模糊表述。
- 租户运营:后台"营销活动"页新增"规则(高级)"入口——三段式编辑器(选事件→加条件行→加动作行)+ 实时 JSON 预览 + DRAFT 编辑 + **SHADOW 影子试跑**;VIP/返佣/签到配置页**不变**。
- 平台:审计可见每条规则触发与发放;AI 规则强制审批。

### 3.8 交互要点
后台规则编辑器遵从 antd(后台);玩家端无新页面。字段/金额展示遵 `money.ts`。

### 3.9 跨模块交互与连带(第三轮"综合所有模块"审核补——前几轮盲区)
1. **分布式自托管(P1,项目核心差异化,不可破坏 P1–P3.x)**:`reporting.ts` 全表捕获 trigger 挂到所有业务表(排除 `CAPTURE_EXCLUDED_TABLES`),故 RewardGrant/PromoRule 等**自动被 instance 上报,零维护**。**硬约束**:新表**必须都带 `id` 代理键**(cuid),复合唯一性用 `@@unique` —— 否则 `PromoCounter(tenantId,userId,key,windowKey)`/`RewardBudget(tenantId,scopeKey)` 复合主键无 id 会命中"composite-PK without id"被迫排除上报(instance **可重建缺口**)或捕获取不到 pk。`CAPTURE_REDACT` 无需改(新表无密钥列;`idempotencyKey` 含 userId 非机密,userId 本在事件里)。**instance provisioning(第五轮修正事实错误)**:`scripts/instance-setup.mjs` **只做租户+操作员 seed,不做 schema 初始化,无需改**;实例是独立库,新表须在实例库执行 `prisma db push`/`migrate deploy` 后才存在(`deployment-modes.md:159`)—— **发版清单为实例升级补一步 schema 同步**,漏则实例库缺 RewardGrant,L1 在 instance 模式直接崩。
2. **链上对账口径(P2,软管控)**:reward 发放走 `postJournal`(`Posting` 表已被捕获 + central 链上核 Posting)。但 `RewardBudget.grantedCents`/`PromoCounter` 是**影子计数器不上链**,central 无法链上验证 —— 软管控下可接受;PRD 声明:预算/计数器**靠 RewardGrant 事件流可重建**,不作链上对账项。
3. **风控接入(P1,当前缺失面)**:营销发放现**零接风控**(`risk.ts` 零命中营销)。L3 规则/AI 触发的**大额或异常频次发放**应接 `risk.ts` 告警(**软管控:告警不拦截**,与现有敞口护栏一致);与预算硬顶互补(硬顶是配置上限,风控是异常检测)。列为 L3 阶段连带,不进阶段 0。
4. **权限**:**已定死** —— 编辑用 `marketing.manage`,**激活/审批新增 `promo.activate`**(见 §3.4e);`source='ai'` 审批权限单列。平台跨租户走 `tenants.manage`,租户走 `marketing.manage`。
5. **隔离(P1 铁律)**:新表全 `tenantId` 作用域;`dispatch` 按 `event.tenantId` **只匹配同租户规则/订阅者**,严禁一事件触发他租户规则。
6. **调度器**:定时/关窗类规则往 `scheduler.ts` `JOBS` 加一条(复用,不新建调度器);触发时发 AnalyticsEvent 走同一 dispatch。
7. **审计(第四轮修正载体)**:规则 CRUD / 激活 / 审批 / 暂停 → `writeAudit`(**有 actor**);**自动发放 → 只走 AnalyticsEvent + RewardGrant(无 actor),不写 AuditLog** —— 每注触发的规则若写 AuditLog 会把它打成第二个事件流(自托管下还各带一条 OutboxEvent),且稀释 AuditLog 作为"谁做了什么"的查证价值。审计页按 ruleId 联查事件流。

## 4. 验收标准(分阶段,可勾选)
> **第五轮修订**:四轮产出全沉在 §3,§4–§7 停在第一轮 —— 已按"由 §3 单向回写"补齐。验收是"做完没做完"的唯一判据。

**阶段 0(L1)**
- [ ] **基线先建**(动手前):`campaigns.ts:16-42` 抽为纯函数并用 fixture 矩阵固化现有行为快照 —— 重构后无基线可比
- [ ] 全部发放/计提/领取路径改经 5 原语;`grep` 确认**除已登记例外(admin_adjust 双向调账、`bonus.ts` 生命周期 posting、各 claim 域内 scan/回写)外**无内联 postJournal
- [ ] **发放**类幂等:签到并发双击 → 仅一次入账;返佣 `roundId` **存在**时 key 幂等
- [ ] **领取**类幂等:referral/rebate 领取靠 lock,**同一用户可合法重复领取不被误拒**(不落 key)
- [ ] 返佣 `roundId` **缺省**:退化为 lock 尽力去重(文档标注可能重复,不写不可证承诺)
- [ ] **预算护栏真的生效(非死代码)**:运营可在后台为签到/返佣/VIP/里程碑分别设预算,超额被拒且审计留痕;未配置=无限额+审计标注
- [ ] **签到 dateKey 沿用现服务器 tz 口径**(`checkin.ts:35` `dayStr()`)—— 阶段 0 是行为等价重构,**不在此改时区**(tz 统一并入 §3.6 的口径分裂技术债);存量按 `lastCheckinAt` 回填领取行;首周期双判据并存(旧 `isSameDay` 与新 key 任一命中即拒)
- [ ] **双轨切换与回滚各做一次,断言无重复发放**(双轨期旧路径也补写 RewardGrant 仅写不判)
- [ ] **返现-CASH 三重特例**(§3.2a):幂等键生效 + 假 `BonusGrant(COMPLETED)` 仍写 + 预算仍计入 `Campaign.grantedCents`(**不双写** RewardBudget)
- [ ] **双行写入顺序**:注入 RewardGrant 冲突 → 整 tx 回滚,域表行不孤悬
- [ ] **预算单一权威计数点**:并发用例断言只累加一处
- [ ] **跨租户同 key 不互相拒绝**(`@@unique([tenantId, …])` 复合键生效)
- [ ] 每次发钱都产生 AnalyticsEvent;隔离全 `tenantId`;postings 和为 0、BigInt
- [ ] **行为等价两层**:①确定性层——单笔金额 = 旧公式(纯函数 fixture)②并发不变量层——无双发/幂等唯一/无 `$100×N`

**阶段 1(L2)**
- [ ] **先补 PP 的 `bet.settled` emit**(现零覆盖),再改接线;三方下注同样触发返佣/返水,金额与改造前逐笔一致
- [ ] `ANALYTICS_EVENT_VERSION` 改造为 per-type 版本表后,才给 `deposit.credited` 补 `depositIndex/orderId`
- [ ] 手工接线换 dispatch;新增一个模拟投注源只 emit 一次即触发全部订阅者
- [ ] **失败面不放大(拆两条)**:①人为使 **emit 失败** → `emit-backfill` 后补齐且不重复;②人为使 **dispatch 失败** → `dispatch-backfill` 后补齐且不重复
- [ ] **投递语义**:至少一次;重复投递同一事件,四个订阅者**全部**不重复发放(尤其返水,需前置幂等锚)
- [ ] **事件粒度**:PP 发 `bet.placed`/`round.settled` 两类(非硬塞单个 `bet.settled`);lottery 逐注 `bet.settled` 仅埋点、round 级事件才触发;三源改造后返佣/返水金额与改造前**逐笔一致**
- [ ] **时间口径**:订阅者一律用 `asOf = event.occurredAt`(非 `new Date()`),回填昨天的事件记进昨天的窗口
- [ ] `recordWagering` 仍在事务内(grep 确认未被改成订阅)

**阶段 2a(引擎骨架 + DEPOSIT 迁移)**
- [ ] 同 `exclusivityGroup` 内**只发 priority 最高一条**;priority 按 `createdAt desc` 回填后,重放历史充值命中**同一活动**
- [ ] `depositScope` 四枚举 → `limits` 映射各一条等价用例(ACCOUNT_FIRST/CAMPAIGN_FIRST/EVERY/FIRST_N)
- [ ] 四种金额公式(含 **ladder(byIndex)**)与旧 `depositBonusCents` 逐 fixture 相等
- [ ] 动作参数:`maxConvertCents` 缺失被 zod 拒;`expiryDays` 未显式给时**不落 30 天默认**(须等于 Campaign 的 7 天)
- [ ] §3.4d ①②③ **由 zod 拒绝**(percentOf 无 cap / creditCash 绑高频事件 / 无 budgetRef)
- [ ] §3.4d ④ **激活时校验租户总预算余量**(`RewardBudget(scopeKey='tenant:marketing-total')`,跨规则聚合非 zod)
- [ ] §3.4d ⑥ **`riskBand='high'` 硬闸不可被规则/模板/AI 覆盖**(合规红线,引擎级)
- [ ] **幂等键含 version**(自 2a 事件触发起即生效)
- [ ] DSL 非法输入被 zod 拒;租户隔离(dispatch 只匹配同租户规则)

**阶段 2b(sweep/invocation + CASHBACK/MANUAL 迁移 + 预算搬运)**
- [ ] CASHBACK 走**域内 population provider**,未重造 `cashback.ts:36-65` 三源聚合
- [ ] 三模板等价:**纯函数层 + 顺序层**(影子层归 2c —— 影子态与 diff 报表是 2c 交付物,**不可逆的 Campaign 转只读也随之移到 2c**,第六轮修正阶段依赖倒置)
- [ ] **sweep exclusivity per-user**:同批次内每个候选人独立取同 group 最高 priority
- [ ] **跨批次不重发**:同周期重复跑 sweep(重放)靠 `limits.dedupeBy:'user+window'` 不重复发放
- [ ] **invocation 不被事件匹配**:MANUAL 类规则不被任何 dispatch 事件命中,只能显式调用
- [ ] 定时触发:到点自动跑 `promo-sweep`
- [ ] 并发不变量:counter 阈值并发不双发(**含 increment 本身幂等**,`PromoCounterApply`)、strict 预算并发不超发、dispatch 超时被放弃
- [ ] PAUSE 在 **≤10s 内全实例生效**
- [ ] 性能:dispatch 单次 ≤5ms 预算、每事件 ACTIVE 规则 ≤20、bet.settled 已脱离请求线程;**下注 P99 不劣化**

**阶段 2c(影子/审批/**切换**/玩家侧/风控)**
- [ ] **影子层连续 7 天零 diff 后方可切换**;**迁移前后剩余额度 `(budgetCents - grantedCents)` 一致**;预算搬运与 Campaign 置只读**同事务**;回退路径亦搬回
- [ ] EV 超阈值 → 走平台级审批分支(非拒绝)
- [ ] **DRAFT/SHADOW 均不产生任何 Posting 与 RewardGrant**,但产出「命中人数/预计发放总额/单人最大」报表;CANARY 仅对 `User.tags` 命中用户真发
- [ ] 版本化:`sourceMeta` 可反查 ruleId+version+条件快照(**快照即判据,重放不得重新求值**);幂等键含 version 已在 2a 验)
- [ ] 四眼审批:提交人=审批人被拒;规则 JSON 改一字审批失效;ACTIVE 不可编辑(只能新版本+切换)
- [ ] **权限:编辑 `marketing.manage` / 激活与审批 `promo.activate`;仅有 marketing.manage 的操作员点激活被拒**
- [ ] ENDED 不可物理删除;`counterOnResume` 生效
- [ ] 玩家侧:奖金来源显示 `PromoRule.name`(非兜底"活动奖金");`/promotions` 渲染 ACTIVE+visible 规则;counter 类规则显示进度
- [ ] 风控:大额/异常发放触发 risk 告警(软管控);**`riskBand='high'` 不发是引擎级硬规则,运营与 AI 均不可关闭**

## 5. 影响模块 / 改动点(逐阶段;动手前 grep 核实)

**阶段 0 — L1**(数据模型改动是**必做**;**实施顺序是强顺序,非任意**)
> **顺序**:①纯函数基线固化 → ②三张表 → ③`rewards.ts` 5 原语 → ④逐子系统改调(**`grantLockedBonus` 必须先于 `campaigns.ts` 改调**,后者是 `grantBonusInTx` 唯一调用方)。按 checkbox 平铺顺序做会多次返工。
- [ ] **基线**:`campaigns.ts:16-42` `depositBonusCents`/`wageringRequiredCents` 抽纯函数 + fixture 矩阵快照(**必须在任何重构之前**)
- [ ] 数据模型 → generate + **双库 db push**;**instance 部署须在实例库单独 `prisma db push`/`migrate deploy`**(`instance-setup.mjs` 不做 schema,见 §3.9-1),发版清单补此步。**所有新表带 `id` 代理键**(§3.9-1):
  - `RewardGrant(id, tenantId, idempotencyKey, primitiveType, amountCents, sourceMeta, …)` **`@@unique([tenantId, idempotencyKey])`**(复合;key 本身不含 tenantId,单列唯一会让 A 租户占用后 B 租户建不出) —— 单一幂等出口
  - `RewardBudget(id, tenantId, scopeKey, budgetCents, grantedCents)` **`@@unique([tenantId, scopeKey])`**;scopeKey:`mech:*` / `promo:{ruleId}` / **`tenant:marketing-total`**(租户级营销总预算,§3.4d④) —— 机制级预算(scopeKey:`mech:checkin`/`mech:referral`/`mech:vip`/`mech:milestone`)
  - **签到每日领取行**(新表或 RewardGrant 承载 `checkin:{uid}:{date}`,**dateKey 沿用 `checkin.ts:35` 服务器 tz** 以保证行为等价)
- [ ] **配置面(否则护栏是死代码)**:`api/admin/reward-budgets/*` CRUD(`marketing.manage`)+ 各机制配置页加"本机制发放预算"输入
- [ ] **迁移脚本**:按 `lastCheckinAt` 回填签到领取行;存量租户 seed `budgetCents=null` 行
- [ ] 服务:新 `src/lib/rewards.ts`(5 原语 + 分档护栏);`bonus.ts` grant 提升为 `grantLockedBonus` 入口;`checkin.ts:102`/`cashback.ts:70`/`referrals.ts:214,137`/`rebateClaim.ts:57`/`vipRewards.ts:57` 改调对应原语
- [ ] **双轨开关**:`tenant.config.rewardsV2: string[]`(已切换的子系统名,零新基建);**双轨切换粒度 = 整子系统 × 整租户**(禁按用户百分比,否则同租户两套幂等域);双轨期旧路径**也补写 RewardGrant(仅写不判)**
- [ ] 连带:里程碑 config 分支留 referrals;返水维持计数器模型;`campaigns.ts` 三类改调原语;转真金/过期加独立 emit
- [ ] 文档:`product-architecture.md`、`flows.md`、`data-model.md`、`CHANGELOG.md`、**`roadmap.md:62`(4→5 原语)**

**阶段 1 — L2**(只迁 post-commit 接线,**打码推进保持事务内**)
- [ ] **前置**:`pp/wallet.ts` 结算处补 emit `bet.settled`(provider 版 payload:`kind:'provider'`、无 `result`、roundId 用 `pp:${roundRef}` 与 referrals 对齐)—— **现零覆盖,不补则改接线即静默停发三方返佣/返水**
- [ ] **前置**:`analyticsEvents.ts` 的 `ANALYTICS_EVENT_VERSION` 单常量 → per-type 版本表
- [ ] **前置(第六轮 P0):补 `accrueRealtimeRebate` 幂等锚**(`RebateSettlement` 加 roundId 维度或新 `RebateAccrualLog(tenantId,roundId) @@unique`)—— 现为裸 increment 零幂等,**未补齐不得接入 dispatch**
- [ ] **前置:事件类型注册表**(`EventTypes` const 联合 + payload zod,emit/订阅同源);处置零实现的 `login.daily`(`checkin.ts` 无 emit)与 `lottery.settled`
- [ ] **前置:触发源 emit 挪进事务**(现 `play/route.ts:88`、`deposits.ts:232/361/440` 传 `prisma` 且排在副作用**之后**、`.catch` 吞掉;不挪则「emit 失败=静默停发」原地复活);ADR-18 追一条标这两个 type 为「承重必达」
- [ ] 服务:`emit` + **双模式 dispatch**(即时=请求进程内 post-commit;批=`scheduler.ts` JOBS 新增 `promo-dispatch` 吃 `claim()` 单赢家)+ 订阅注册表(声明幂等锚/超时/可重放,**无锚不许注册**;订阅者间独立 try/catch 独立超时不传染)+ **投递状态外置**(`EventDispatch` 表或游标 —— ADR-18 禁止 update 事件行)
- [ ] **backfill 拆两个**(谓词不同):`emit-backfill`(源表→缺事件行)/ `dispatch-backfill`(事件行→缺投递记录)—— 原单一 job 补不了 dispatch 丢失,反会重触已成功的旧内联副作用
- [ ] 接线改 dispatch:`deposits.ts:229-230,358-359,437-438`、`play/route.ts:67,82`、`pp/wallet.ts:193,273`、`lottery.ts:584,590`
- [ ] **保持事务内直调**:`recordWagering`(`engine.ts:140`/`pp/wallet.ts:175`/`lottery.ts:521`)

**阶段 2 — L3(拆三子阶段,各自可验收可回滚)**
- **2a 引擎骨架 + DEPOSIT 迁移** — **迁移脚本:Campaign → PromoRule 模板化 + `priority` 按 `createdAt desc` rank 回填**(保证等价);数据模型 `PromoRule(id, tenantId, **spec Json**(规则主体:`trigger/when` · `conditions` · `actions` · `limits` · `budgetRef` · `population`(sweep) · `counterOnResume`,zod schema 见 §3.4a/b), version, contentHash, source, status(六态), priority, exclusivityGroup, mode, minEventVersion, submittedBy, approvedBy[], approversRequired, displayName/description/bannerKey/visible)` + `PromoCounter` + `PromoShadowHit` + **`User.tags String[]`**;`promoRules.ts`(event 触发器 + DSL zod + 四公式 + 动作参数白名单 + 经济不变量);`api/admin/promo-rules/*`;后台编辑器
- **2b sweep/invocation + CASHBACK/MANUAL 能力(不做不可逆切换)** — population provider 注册机制(`cashback.ts` 注册 `netLoss`);invocation 触发;`scheduler.ts` JOBS 新增 **`promo-sweep`**(按 period 扫 ACTIVE sweep 规则 → emit → dispatch);§3.4c 全部并发/性能契约(含 **PAUSE ≤10s 全实例生效**的 `promoRulesVersion` 通道)
- **2c 影子/审批/切换/玩家侧/风控** — SHADOW 态 + `PromoShadowHit` + 逐日 diff 报表;**Campaign 预算原值搬运 + 转只读(同事务)+ 回退路径**(影子连续 7 天零 diff 后才切,§3.6);EV 超阈值→平台审批分支;四眼审批 + contentHash;**权限新增 `promo.activate`**(`permissions.ts` PERMISSIONS 加项,group='营销';编辑仍 `marketing.manage`);§3.7 玩家侧三项;§3.9-3 风控接入

## 6. 数据 / 隐私 / 合规(第五轮重写)
- **确有新增敏感数据面**(原文"无新增"是事实错误):`User.tags`、`RewardGrant.sourceMeta` 的**命中条件快照**(含 vipLevel/country/**riskBand**)。新表默认被全表捕获上报中心(§3.9-1)。**结论**:新表无密钥列不需整表 REDACT,但 **`RewardGrant.sourceMeta` 中的 `riskBand` 须进 `CAPTURE_REDACT`**(或只存 band 哈希)—— 它是 KYC/风控派生的敏感画像;`AnalyticsEvent` 与 RewardGrant 保留期对齐 `OutboxEvent` 的 `REPORT_RETENTION_DAYS` 模式并写入运维清单。
- **🔴 责任博彩红线**:按 `riskBand` 定向发营销在多数辖区是高压线(向问题赌徒定向促销)。故 **`riskBand='high' 不发` 升格为引擎级硬规则,运营与 AI 均不可关闭**(不是可改的模板默认值);在 `docs/compliance.md` §4 登记一行,与责任博彩重建绑定。
- `User.tags` 语义边界:**禁止写入 PII、禁止写入 KYC 派生标签**。
- AI 生成规则的 prompt/输出与审批记录**保留 2 年**(审计追溯);**玩家删除权 × ADR-18「事件只追加」的冲突**:删除请求走「用户维度脱敏」而非删行(删行=改发放历史),在 `compliance.md` §8 登记。
- 规则 DSL 白名单(防注入);但**威胁模型主要是经济学而非注入**(见 §3.4d)。
- **审计口径与 §3.9-7 一致**:规则 CRUD/激活/审批 → `writeAudit`;**自动发放 → 只走 AnalyticsEvent + RewardGrant,不写 AuditLog**。

## 7. 风险与回滚(第五轮补齐五类)
- **🔴 P0-1 事务边界(资损级)**:严禁把 `recordWagering` 挪进 post-commit 总线,否则复活 `$100→$100×N` 或丢打码。缓解:§3.3 二分表 + §5 阶段1 显式排除;并发不变量断言无多转。
- **🔴 双轨切换期重复发放**:旧路径不写 RewardGrant → 切换/回滚瞬间幂等真空。缓解:双轨期旧路径也补写 RewardGrant(仅写不判);切换粒度=整子系统×整租户;回滚 = 翻开关,**已写 RewardGrant 行保留不删**(再次切换仍是有效闸)。
- **🔴 L3 冲突语义(§3.4a)**:priority/exclusivityGroup 映射错 = 一笔充值发多个活动。缓解:§3.6 顺序层 fixture 断言等价。回滚:按 `ruleId+version` 一键列出发过的全部 grant 并人工核销(需实现该查询)。
- **🔴 预算搬运(§3.6)**:已花额度归零 = 单活动敞口翻倍且静默。缓解:搬运与置只读同事务、失败整体回滚;验收断言剩余额度一致。
- **🔴 AI 经济风险(§3.4d)**:一条语法合法的规则即无限套利闭环;PAUSE 只能停未来、已发不追回。缓解:强制 SHADOW ≥7 天 + CANARY 人数上限 + **单日发放熔断** + 静态 EV 超阈值平台审批。
- **🟡 dispatch 拖垮下注/三方回调**(修正原"性能"条的错误安全感):**post-commit ≠ 不阻塞响应** —— 现有副作用全在请求线程串行 await(`play/route.ts:56-95`),`pp/wallet.ts` 还有 provider SLA,超时会被判失败并重试。缓解:§3.4c 三条硬限。回滚:规则数超限自动降级只跑 exclusive 组、dispatch 可一键旁路。
- **🟡 影子期自身开销**:SHADOW 全量真实流量只算不发,仍读 counter/查快照 = 生产热路径上跑零收益计算。缓解:影子规则数上限、与真实 dispatch 共享同一超时预算、可一键全停。
- **阶段 0 重构改错发放** → 纯函数基线 + 并发不变量验收;逐子系统切,不一次性全切。
- **BON-M1 退款回滚打码**:本重构**不解决**,保持暂缓。
- **迁移可逆**:Campaign 保留只读可回退;新增表为增量不改历史。

## 8. 测试要点(四档 + 载体;现有 `npm test` 是纯逻辑单测,`scripts/e2e-lottery.ts` 是手写串行脚本,**无并发载体**)
- **①`npm test`(纯函数,与 money/odds 同 harness)**:DSL 求值器;**金额公式 fixture 矩阵 = §3.6 第 1 层等价验证**(rewardMode × depositScope × tiers/ladder × min/max × basis,同喂旧函数与 DSL);windowKey/幂等键生成;`limits`→`depositScope` 映射;**多活动 fixture 断言只发 priority 最高一条 = §3.6 第 2 层**
- **②新 `scripts/e2e-rewards.ts`**(仿 `e2e-lottery.ts`,`betting_test`):逐子系统发放等价、预算拒发、领取可合法重复、双轨切换/回滚无重复发放
- **③新 `scripts/e2e-rewards-concurrency.ts`**(**并发写法定死**):`await Promise.all(Array.from({length:8}, () => claimCheckin(...)))` 断言恰好一次入账且 postings sum=0;同 roundId `accrueReferralCommission` ×8 断言**每 level 恰好 1 条、总数=链长**(非「1 条」——多级链遍历每级各一条,§3.2/§3.2a);counter 阈值并发 ×8 断言 1 次发放;strict 预算热行 ×8 断言不超发
- **④L2 投递**(`e2e-rewards`扩展):emit 失败→`emit-backfill` 补齐不重复;dispatch 失败→`dispatch-backfill` 补齐不重复;同事件重复投递四订阅者均不重复发放
- **⑤§3.6 第 3 层(影子 diff)**:需 `PromoShadowHit` 表 + 逐日 diff 报表(阶段 2c),连续 7 天零 diff 才切换

## 9. 定稿前自查(4 面)
- [ ] **正确性/资损**:阶段 0 每子系统发放行为等价已 E2E 对比;并发双领/重投/超时路径走通;原语幂等 + 预算 FOR UPDATE 复检。
- [ ] **与既有模块重叠/冲突**:§0 表每个"复用/收编"确认无第二套发放逻辑;VIP/返佣明确保持独立(非目标)。
- [ ] **改动点连带完整**:§5 引用的文件行已 grep 核实;**§3 的每条规格都已回写 §4 验收 / §5 改动点 / §7 风险**(第五轮发现的「§3 修订层 vs §4–§7 未同步层」是本 PRD 最易复发的债 —— 每次改 §3 后必须重跑这一遍单向扫描)。
- [ ] **可执行性**:实施顺序、双轨开关载体、回滚粒度、三个迁移脚本(签到领取行回填 / priority 回填 / 预算搬运)、测试载体(两个新 E2E 脚本 + 纯函数基线)均已列入 §5/§8。
- [ ] **边界/失败/权限/隔离**:超预算/非法 DSL/跨租户拒;AI 规则强制审批;金额 BigInt、postings 和 0。
