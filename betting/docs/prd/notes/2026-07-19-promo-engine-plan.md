# 开发计划 · 营销体系重构(PRD `2026-07-19-promo-engine.md`)

> **本计划已执行完毕(2026-07-24 退役批次5收官)**,存档不再更新;交付状态见 `product-architecture.md` / `CHANGELOG.md`。

> 计划 = 怎么做;PRD = 做什么。PRD 定稿冻结,本计划随执行更新。状态见 `product-architecture.md` / `CHANGELOG.md`。
> 估算假设:**1 名熟悉本代码库的工程师**;单位人天(d),含自验(typecheck/test/docs:check),不含评审等待。
> **v2(经对抗审查修订)**:修 6 条 P0 —— ①`grantBonusInTx` 双调用方(原计划事实错误)②asOf 无任务 ③per-type 版本表无任务 ④riskBand 不可实现 ⑤自托管两条定论无落点 ⑥阶段0/1 并行判断不成立。估算由 54d 修正为 **~87d**。

## 0. 全景

| 阶段 | 内容 | 出口(可发布/可回滚切点) | 估算 |
|---|---|---|---|
| **0** | L1 统一发放执行器 | 全部发钱经 5 原语;护栏真生效;行为等价 | ~22d |
| **1** | L2 事件总线 | 投递语义有保证;重复投递不多发 | ~17d |
| **2a** | L3 引擎骨架 + DEPOSIT 迁移 | DEPOSIT 纯函数级 + 顺序级等价 | ~18.5d |
| **2b** | sweep/invocation 能力 + 性能 | 三模板可表达;P99 达标(**不做不可逆切换**) | ~11.5d |
| **2c** | 影子/审批/切换/玩家侧 | 影子 7 天零 diff → Campaign 转只读 | ~18d |
| | | **合计 ~87d 工程日 + 关键路径额外 7 自然日**(影子观察) | |

## 1. 依赖图(修正版)

```
T1 基线 ✅ ─→ T2 表 ─→ T3 原语 ─→ T4 逐子系统 ─→ T8 验收+文档
                 ├→ T5 配置面 ─────────────↗
                 ├→ T6 迁移+双轨 ──────────↗
                 └→ T7 测试载体 ───────────↗──────┐
                                                    │(阶段1 出口 gate 依赖 T7)
P0-spike ─→ P1 返水幂等锚 ┐                        │
            P2a 类型注册表 ┼→ P3 emit挪事务 → P4 dispatch → P5 backfill×2 → P6a PP/lottery事件契约 → P6b 接线 → P7 asOf → 阶段1 gate ←┘
            P2b per-type版本+payload扩字段 ┘                                                                    │
                                    └──────────────────────────────────────────────────────────────→ A3(跨阶段边)
R0 riskBand 物化 ──────────────────────────────────→ A4
阶段0 ∥ 阶段1(仅 T2–T6 ∥ P0–P3;T7 与 P2 有交付物耦合)
2a ─→ 2b ─→ 2c:C1 diff报表 ─→ 【+7 自然日影子观察】─→ C6 切换
```

**强顺序(违反即返工)**
- T1 → 一切(基线先于任何重构)· T2 → T3(RewardGrant 是所有 key 幂等的闸)
- **T4 内部:`grantLockedBonus` 原语 → `campaigns.ts` + `cashback.ts` 同批切 → 其余** ⚠️ 见 §2 注
- P1 → P4(返水无幂等锚不得接入至少一次投递)· **P2b → A3**(depositScope 映射依赖 payload 补字段)
- **R0 → A4**(riskBand 硬闸依赖物化)· 2b 能力 → 2c 切换(不可逆动作必在影子验证之后)

## 2. 阶段 0(L1)· ~22d · T1 已完成

| # | 任务 | 依赖 | 估算 |
|---|---|---|---|
| T1 | ✅ 纯函数基线固化(`promoFormulas.ts` + 12 用例/32 断言,全仓 74 测试绿) | — | 1d |
| T2 | 三表 + 双库 push(全带 `id` 代理键)+ **`CAPTURE_EXCLUDED_TABLES` 加 PromoCounter/PromoShadowHit** + **`CAPTURE_REDACT` 加 `RewardGrant:['riskBandSnapshot']`(顶层列,嵌套路径是空操作)** + **发版清单补实例库 schema 同步**(`operations.md`/`deployment-modes.md`) | T1 | 2d |
| T3 | `rewards.ts` 5 原语 + 分档护栏(预算双后端 Campaign/RewardBudget、禁双写、RewardGrant 先插后写域表) | T2 | 4.5d |
| T4 | 逐子系统改调 + **bonus.ts 生命周期三处 emit**(转真金/没收/过期) | T3 | 6.5d |
| T5 | RewardBudget 配置面(API + 多个机制配置页) | T2 | 2d |
| T6 | 迁移脚本(签到回填/预算 seed)+ 双轨开关 + **签到首周期双判据并存** | T2 | 1.5d |
| T7 | 测试载体(`e2e-rewards.ts` + `e2e-rewards-concurrency.ts`) | T2 | 3d |
| T8 | 验收 + 文档回写(含 `features.gen.py` ROWS、CHANGELOG、`roadmap.md`)+ 重建 | T4–T7 | 2d |

> ⚠️ **T4 切换单元(v2 修正,原计划事实错误)**:`grantBonusInTx` 有 **3 个调用点、2 个文件** —— `campaigns.ts:212`(deposit)、`campaigns.ts:237`(manual)、**`cashback.ts:63`**(cashback-BONUS)。且 `cashback.ts:87` 也 increment、`:111` 也读 `Campaign.grantedCents` → **campaigns 与 cashback 共用同一预算计数点,必须作为同一切换单元同批切**,否则 `rewardsV2:['campaigns']` 单开会让同一 Campaign 行出现新旧两套累加语义(违反 §3.2a「预算单一权威计数点」)。§7 回滚粒度同此。

**出口 gate**:PRD §4 阶段0 全勾 —— 行为等价两层(对 T1 基线 + 并发不变量)、双轨切换与回滚各一次无重复发放、预算护栏真生效(运营可配)。

## 3. 阶段 1(L2)· ~17d

| # | 任务 | 依赖 | 估算 |
|---|---|---|---|
| **P0** | **spike:dispatch 宿主与游标方案**(`AnalyticsEvent` 无单调游标 —— 对照 `OutboxEvent.seq autoincrement + @@index([status,seq])`;验证加 `seq` 附加式改动)+ **实测下注 P99 基线写入 `operations.md`** | — | 1d |
| P1 | 返水幂等锚(`RebateAccrualLog(tenantId,roundId) @@unique`)—— 现为裸 increment 零幂等 | P0 | 1.5d |
| P2a | 事件类型注册表(`EventTypes` const 联合 + payload zod);处置零实现的 `login.daily`/`lottery.settled` | — | 1d |
| P2b | **per-type 版本表**(`ANALYTICS_EVENT_VERSION` 单常量 → `EVENT_VERSIONS`)+ **`deposit.credited` payload 补 `depositIndex`/`orderId`** | P2a | 1d |
| P3 | 触发源 emit 挪进事务;ADR-18 标"承重必达" | P2a | 1.5d |
| P4 | 双模式 dispatch + 订阅注册表(无锚不许注册)+ 投递状态外置(`EventDispatch`)+ **dispatch 全局开关(默认关,落地后系统等价改造前)** | P0,P1,P3 | 4d |
| P5 | backfill 拆两个(`emit-backfill` / `dispatch-backfill`,谓词不同) | P4 | 1d |
| P6a | **PP/lottery 事件契约**(PP 发 `bet.placed`/`round.settled` 两类;lottery 在 `accruePostSettlement` 发 round 级,逐注降级为纯埋点) | P4 | 1.5d |
| P6b | 9 处接线切 dispatch(`recordWagering` 保持事务内不接总线) | P6a | 1.5d |
| **P7** | **asOf 全链路改造**(订阅者签名 + `dateKey`/`windowKey`/`lockKey` 三者同源;`rebateAccrual.ts:44` 的 dateKey 同时是幂等锚+锁键+聚合基准,改口径=改幂等域) | P6b | 1.5d |
| P8 | 事件流运维(保留期、2N 放大量级评估、删除权脱敏口径)+ 文档回写 | P7 | 1.5d |

**出口 gate**(依赖 **T7** 的 `e2e-rewards` 载体):重复投递同一事件四订阅者全不重复发放;emit/dispatch 两类失败各自可被对应 backfill 补齐;三源改造后返佣/返水**逐笔一致**;**全链路 p99 增量 ≤ 5ms**(基线:全链路 41.2ms / post-commit 段 23.4ms,营销全开实测,见 `operations.md`)。

## 4. 阶段 2a(引擎骨架 + DEPOSIT)· ~18.5d

| # | 任务 | 依赖 | 估算 |
|---|---|---|---|
| **R0** | **riskBand 物化**(`User.riskBand` + `riskScoreAt` 列或 `RiskProfileCache` 表 + scheduler 刷新 job + 失效策略)—— 现 `riskBand` **不是列**,`riskBandOf` = 1 次 User 查询 + 4 个 groupBy,与"单次 User 快照 + dispatch ≤50ms + P99 不劣化"冲突;**回写 PRD §3.4b 注明读物化值(允许延迟)** | — | 1.5d |
| A1 | 数据模型:`PromoRule`(含 `spec Json` 主体)+ `PromoCounter` + `PromoCounterApply` + `PromoShadowHit` + `User.tags` | — | 2d |
| A2 | `promoRules.ts`:event 触发器 + DSL zod + 四种金额公式(含 `ladder(byIndex)`)+ 动作参数白名单 | A1 | 5d |
| A3 | 冲突/限次:`priority`/`exclusivityGroup`/`mode`/`limits`;`depositScope` 四枚举映射 | A1,**P2b** | 2d |
| A4 | 经济不变量 zod(①②③)+ ④租户总预算余量 + ⑥riskBand 硬闸 | A1,**R0** | 2.5d |
| A5 | 迁移脚本:Campaign→PromoRule 模板化 + `priority` 按 `createdAt desc` 回填 | A3 | 1d |
| A6 | admin API(1d)+ 后台三段式规则编辑器(2.5d)—— 对照现有 `MarketingClient.tsx` 612 行 | A2 | 3.5d |
| A7 | 文档回写 + features ROWS + docs:check | A6 | 1d |

**出口 gate**:DEPOSIT 对 T1 基线 **纯函数级等价** + **顺序级等价**;**编辑器在 2a 只开放 `trigger=event`、`status∈{DRAFT,ACTIVE,PAUSED}`**(其余选项按阶段解锁,避免暴露半成品)。

## 5. 阶段 2b(sweep/invocation + 性能)· ~11.5d

B1 sweep 触发器 + 域内 population provider 注册(`cashback.ts` 注册 `netLoss`,**不重造三源聚合**)2.5d · B2 invocation 触发器 1d · B3 `promo-sweep` job 0.5d · B4 §3.4c 全部并发/性能契约(counter advisory lock + `PromoCounterApply` 增量幂等 + 软/strict 预算 + 50ms/≤20/内存缓存 + `promoRulesVersion` 失效)3d · B5 CASHBACK/MANUAL 表达为规则(不切换)2d · **B6 规则级单日发放熔断** 0.5d · B7 文档回写 1d · **B8 sweep exclusivity per-user 与跨批次去重验证** 1d

**出口 gate**:三模板纯函数+顺序层等价;并发不变量(counter 不双发、strict 预算不超发);**P99 增量 ≤ 阶段1 基线阈值**;PAUSE ≤10s 全实例生效。

## 6. 阶段 2c(影子/审批/切换/玩家侧)· ~18d

C1 SHADOW + `PromoShadowHit` + 逐日 diff 报表 2.5d · C2 六态 + 版本化(快照即判据,重放不重求值)2d · C3a 四眼审批 + contentHash + **`promo.activate` 权限**(含 `DEFAULT_ROLE_TEMPLATES` 与 `TENANT_SCOPE_PERMISSIONS` 处置 —— 否则租户超管自动获得该权限,四眼审批失效)2d · **C3b 静态 EV 估算 + 平台审批分支** 1d · C4 玩家侧(`/promotions` 现为 33 行占位页,需从零做 + 玩家端四态/昼夜双模式硬标准 + counter 进度 API;按既定「逐页出稿→确认→实现」流程)4d · C5 风控接入 1d · **C6 切换:预算原值搬运 + Campaign 转只读(同事务)+ 回退路径** 2d · C7 文档回写 + `compliance.md` §4/§8 登记 1.5d

**出口 gate**:**C1 交付 → 影子连续 7 自然日零 diff → 才执行 C6**;迁移前后剩余额度一致;仅有 `marketing.manage` 者点激活被拒。

## 7. 风险节点与回滚点

| 风险 | 阶段 | 回滚粒度 |
|---|---|---|
| 改错发放逻辑 | T4 | 翻 `rewardsV2` 开关(**campaigns+cashback 是同一单元**);已写 RewardGrant 保留 |
| 双轨切换幂等真空 | T6 | 双轨期旧路径也补写 RewardGrant(仅写不判) |
| 返水重复计提 | P1/P4 | P1 未完成则不接 dispatch |
| dispatch 拖垮下注/PP SLA | P4/B4 | **dispatch 全局开关(P4 交付物)一键旁路**;规则数超限降级只跑 exclusive 组 |
| 冲突语义映射错 | 2a | 按 `ruleId+version` 列出全部 grant 人工核销 |
| 预算搬运致额度归零 | C6 | 搬运与置只读同事务,失败整体回滚 |

## 8. 不做(PRD 非目标)

VIP/多级返佣/签到不入引擎(仅走 L1/L2)· 转盘/宝箱/锦标赛独立 PRD · AI **生成侧**不做(接收侧 `source`/经济不变量/四眼审批是本次交付)· BON-M1 退款回滚打码保持暂缓 · 时区口径统一属独立技术债。

## 9. 阶段 1 开工前审计(2026-07-22,对照阶段 0 完成后的真实代码)

> §3.3b 的四条核心事实**逐条复核仍成立**(行号有漂移):返水有 advisory lock 但**无按局幂等**(锁只串行化不去重,rebateAccrual.ts upsert increment);PP 零 emit;`play/route.ts`/`deposits.ts` 三处 emit 传 `prisma`、排副作用之后、`.catch` 吞;`scheduler.claim()` 单赢家语义在。以下为**新发现**,编号 A1–A7:

**A1(P0)批 dispatch 的「待投递发现」没有可靠地基,PRD 两个候选之一自相矛盾。**
`AnalyticsEvent` **没有 seq 列**且 ADR-18 禁 update;`occurredAt`/cuid 游标都有「并发提交乱序 → 水位线越过 → 永久跳过」问题 —— 而这正是 **ADR-21 约束 2 自己论证过的**("自增值 INSERT 时取号、COMMIT 时可见"),§3.3b① 却仍把「SystemState 游标」列为选项。唯一与 OutboxEvent 同构的可靠方案:**emit 时在同一业务事务内 fan-out 写 `EventDispatch(eventId, subscriber, status='pending')`**(每个注册的触发订阅者一行),批 dispatch 退化为 `WHERE status='pending'`,零游标。代价:新增订阅者需 backfill 旧事件的 pending 行;订阅者集合须 emit 时可读(P2a 的静态注册表恰好提供)。→ 定死进 #157 spike 验收。

**A2(P0)返水幂等锚按 roundId 建是错的 —— §3.3b② 的具体方案对 PP 不成立。**
PP 幂等在 **txRef** 级(wallet.ts `findOwnTx` by txRef),`roundRef` 可选、**同一 roundRef 合法多笔**(referral 注释自证 win 侧;bet 侧协议同构)。锚若按 `(tenantId, roundId) @@unique`,同局第二笔合法下注被误判重复 → **静默少发返水**(与要防的"多发"同级,方向相反,更难发现)。正确形态:inbox 模式 **`RebateAccrualLog(tenantId, eventId) @@unique`**(eventId = AnalyticsEvent.id)—— 对"重放同一事件"去重,对"同局多笔不同事件"不误伤,且天然覆盖 inhouse/PP/lottery 三源。→ 已改写 #160。
**A2 修订注(2026-07-22 实现时)**:落地方案再精化 —— 锚改用**业务事实键**(`round:{roundId}` / `pp:{txRef}` / `lottery:{drawId}:{userId}:{play}`)而非 eventId。eventId 只能挡「同一事件行重投递」;事实键在直调路径(今天,无事件 id 可拿)与 dispatch 路径(阶段 1,从 payload 推导)都能算出**同一个值**,故额外挡住:①A5 过渡期直调+dispatch 双触发 ②emit-backfill 以新事件行重发同一业务事实。**连带约束 → #164:PP bet 侧事件 payload 必须带 `txRef`、lottery round 事件必须带可还原 `(userId, play)` 聚合的字段**,否则 dispatch 订阅者推导不出同一把锚。

**A3(P1)`EventDispatch` 必须进 `CAPTURE_EXCLUDED_TABLES`。**
它是实例运维态而非业务数据;不排除则自托管的每事件放大从 2N(AnalyticsEvent+OutboxEvent)升到 2N+订阅者数×N,且把无意义的投递状态复制上中心。先例:T2 计划里 PromoCounter/PromoShadowHit 就走排除。§3.3b⑦ 提了 2N 放大但没盖到这张新表。

**A4(P1)注册表要收编的面已比 PRD 写作时大,且需三档分级。**
现存 **9 种 type**(PRD 只列了 6 埋点+5 触发源的构想):阶段 0 新增 `reward.granted` / `bonus.resolved` / `vip.reward.granted` / `reward.budget.blocked`。最后一个经 base client fire-and-forget 写入(rewardBudget.ts,**绕过 AnalyticsEvents helper**,按设计可丢)。注册表须分三档:**埋点(可丢)/ 触发源(至少一次)/ 承重必达**,并显式规定 `reward.budget.blocked` 永不升为触发源。→ 已补进 #161。

**A5(P1)接线切换缺双轨规格。**
阶段 0 有 rewardsV2 双轨;§5 阶段 1 的「接线改 dispatch」是直接 flip(只列行号)。过渡期 direct call 与 dispatch 并存 = 订阅者**双触发**:depositBonus/milestone/referral 有幂等锚兜住,**rebate 在 P1 落地前不安全** —— P1→P4 硬顺序的又一论据。建议按订阅者加切换开关(类似 rewardsV2 粒度、整租户),接线任务须含此规格。

**A6(P2)`(type, occurredAt)` 索引议题随 A1 定案消解** —— fan-out 设计下批 dispatch 不扫 AnalyticsEvent;若不采纳 A1 则须补全局索引或逐租户循环,二择一记录进 #157。

**A7(P2)归档策略须带「玩家可见 type 的最短保留期」条款** —— `api/vip/rewards/route.ts:17` 玩家返水明细直接读 AnalyticsEvent,裁剪历史=玩家页面变短。

**结论**:5 项前置(#160–#164)+ #157 spike 全部就位后阶段 1 方可 kickoff;#160 与 #157 的方案已按 A1/A2 修正,**不要按 PRD §3.3b 原文的字面方案实现**。

## 10. 阶段 2a 专项评审(2026-07-22,对照阶段 0/1 完成后的真实代码)

> PRD 状态行要求「阶段 2 待 2a–2c 评审」。本节是 2a 的那一轮。方法同 §9:**不复述 PRD,只把 PRD 的字面方案摁在今天的代码上看它会不会碎**。
> 分级结论:**P0×3 · P1×4 · P2×3**。P0-3 是**现存生产缺陷**(不是 2a 引入的),2a 顺带修掉。
> 另有五条已直接回写 PRD 勘误 B.5–B.9(riskBand 降级 / immediate 接线 / 性能数字作废 / minEventVersion 语义 / 2a 禁 ACTIVE),不在此重复。

### P0-1 「命中即停」的等价前提是错的 —— 现实是「**发得出**才停」

§3.4a 定死「同 group 内按 priority 命中第一条即停(**等价于现 `return`**)」。对照 `campaigns.ts:200-240` 的实际控制流:

```
时间窗 / 最低额 / 首充 / 已发过 / 金额=0   → continue（换下一条活动）
预算不足                                  → continue（换下一条活动）  ← 关键
真正发放成功                              → return   （只有这里才停）
```

即 exclusivity 的真实语义是「**第一条真正发得出来的**」,不是「第一条匹配的」。若 L3 实现成「取 priority 最高的匹配规则 → 执行」,一条**预算耗尽**的高优先级规则会**吞掉**同组所有低优先级规则 —— 今天不会。

- **表现**:活动预算跑满的那天,玩家从「拿到次优活动的奖金」变成「什么都没有」。静默,且只在预算边界出现。
- **定死**:「选中」的判据必须是**通过全部 limits + 预算 + 金额>0**,任一不过则继续下一条;只有产生实际发放才终止本组。
- **§4 补一条验收**:同组两条规则,高优先级预算置 0 → 断言低优先级**照发**(这条断言在错误实现下必红)。

### P0-2 M1 共存期没有双发防线 —— 锚是 `campaignId`,而 `PromoRule` 没有 campaignId

`BonusGrant @@unique([campaignId, sourceRef])` 是充值奖励**唯一**的跨路径幂等锚(`schema.prisma:1191`)。L3 路径发的 grant 若 `campaignId = null`,**Postgres 把 NULL 视作互不相同 → 唯一约束整个失效** → 同一笔充值旧路径发一次、新路径再发一次。

§3.6 说「M1 共存」,§7 的双轨条目只覆盖 L1(旧路径不写 RewardGrant),**没有一条覆盖 Campaign ↔ PromoRule 这一层的共存**。

- **定死**:①`PromoRule` 增 **`sourceCampaignId String?`**(迁移产物指回来源 Campaign);②L3 调 `grantLockedBonus` 时 `campaignId = rule.sourceCampaignId ?? null`,让新旧两路**推导出同一把锚**;③纯新建规则无 sourceCampaignId,不存在旧路径,无冲突。
- **为什么必须在 2a 做**:这是 schema 字段。2c 切换时才发现 = 改表 + 回填历史 grant,而那时两条路径已经在共存了。

### P0-3 `isAccountFirst` / `depositIndex` 用的是「**现在**」的计数,asOf 没盖到 —— 现存缺陷

P7 给 `applyDepositBonus` 加了 `asOf` 管活动时间窗,但资格判定的另一半没跟上(`campaigns.ts:194-198`):

```ts
const creditedCount = await prisma.depositOrder.count({
  where: { tenantId, userId, status: 'CREDITED' },   // ← 无任何时间约束
});
const isAccountFirst = creditedCount <= 1;
```

补漏一条 3 天前的充值时,`creditedCount` 是**今天**的值 → 那时明明是首充,现在算出 `isAccountFirst=false` → **首充活动不发**。方向是少发,只有玩家投诉才会发现。`FIRST_N` 的 ladder 索引同理会取到错误档位。

- **触发面**:补漏路径(`promo-dispatch` ≤15s / backfill 5–10min / 深回填任意长)。正常路径 post-commit 立即跑,计数正确。
- **2a 的正面收益**:v2 payload 的 `depositIndex` 在**入账事务内**算,一次算定随事件走 —— 恰好修掉这个缺陷。**这不是巧合而是要写进 PRD 的收益**,否则实现者可能图省事在订阅者里重算,把缺陷原样带过去。
- **短期**:阶段 2a 之前先在 `applyDepositBonus` 接一个 `depositIndex?` 入参(dispatch 侧从 payload 取,缺失回退现算),别等 2a。

### P1-4 `version` 必须由 `contentHash` 驱动自动 bump,不能是手填字段

§3.4e 并列了三件事却没说谁驱动谁:`version`「影响金额/条件/动作的编辑才 bump」· 幂等键含 version · 审批对象是 contentHash。

若 version 手填:改规则忘了 bump → 幂等键不变 → 重放同一事件被**旧键**判「已发」→ **改规则后的第一批用户静默拿不到新奖金**。这正是「幂等键含 version」想防的事,被一个手填字段原样放了回来。

- **定死**:`version` 由 `contentHash`(spec 规范化 JSON 的哈希)变化**自动**递增;API 不接受手填 version。

### P1-5 `spec` 解析失败必须告警,不能静默跳过

`spec Json` + 运行时 zod parse。zod schema 演进后存量规则可能 parse 失败。若实现成 `try/catch` 跳过 → **规则静默失效**(活动停发且无人知晓)。

- **定死**:parse 失败 → 该规则不参与匹配 **且** 计数进 job summary → SystemState → 服务状况页,与 `emit-backfill` 的 `total > 0` 同一套可见性。

### P1-6 §4 的 2a 第一条验收会诱导实现者去做真发放

原文:「priority 按 `createdAt desc` 回填后,**重放历史充值命中同一活动**」。但按勘误 B.9,2a 的规则不得进入 ACTIVE、不能真发,影子层归 2c —— 这条只能在 §3.6 的**第 1 层(纯函数)+ 第 2 层(顺序)**验。

- **改写**:用历史充值 fixture 同时喂旧选择逻辑与 L3 规则选择器,断言**选中同一条 + 金额相等 + 零 Posting 零 BonusGrant**。

### P1-7 `wageringGameScope` 在迁移侧必须是「显式 null」,不能做成 zod 必填

**`Campaign` 表根本没有 `wageringGameScope` 列** —— `grantBonusInTx`(`bonus.ts:40-90`)从不设置它,故现存 DEPOSIT grant **一律 null(全游戏 100%)**。§3.4b 把它列进「动作参数白名单(至少需 …)」,若 zod 做成必填,迁移脚本就得**发明一个值** → 立刻不等价。

- **定死**:可选,迁移一律写 null。「缺失 = 可被低波动游戏刷穿打码」是**新建规则**的风险,由编辑器默认值 + EV 估算管,不由 zod 必填管。

### P2-8 `depositIndex` 挪进事务会改变并发下的取值 —— 是改善,但要显式声明

今天 `creditedCount` 是入账**提交后**的一次 `count()`;两笔并发充值可能都读到同一个数。事务内计算的 v2 `depositIndex` 取值会与旧路径**在并发下不同**。

- 等价 fixture 只在**串行**场景断言相等;并发差异记为**有意偏离**(新值更准)。不写清楚,将来会有人把一个更对的实现当回归修回去。

### P2-9 2a 不该建 `PromoCounter` / `PromoShadowHit`

§5 把两张表列在 2a,但写入路径(counter 并发契约)归 2b、影子态归 2c。**建表不实现 = 死表**,与 T5 的教训同形(RewardBudget 配置面不做则护栏是死代码);且两表必须**同批**登记 `CAPTURE_EXCLUDED_TABLES`,而 2a 没有任何测试会覆盖到它们的捕获归属。

- **建议**:随各自实现阶段建。若坚持 2a 建,2a 必须同时补「新表捕获归属」断言。

### P2-10 迁移后的读侧盘点缺两处

§5 的 2c 玩家侧只列了三项,实际还有:

| 位置 | 迁移后会怎样 |
|---|---|
| `src/app/page.tsx:70` `campaign.count({status:'ACTIVE'})` | 首页促销角标;Campaign 转只读后归零/失真 |
| `tenantReports.ts:234 campaignRoi` | `BonusGrant LEFT JOIN Campaign`;L3 发的 grant 若 campaignId=null 会掉进无名桶 |

第二条与 P0-2 同源 —— 按 P0-2 保留 `sourceCampaignId` 即自动解决;**纯新建规则仍需要按 ruleId 的分支**。

### 核实过、结论是「PRD 写对了」的部分

行号全漂(T1 已把公式抽进 `promoFormulas.ts`),但事实无一处错:

- `applyDepositBonus` 结尾 `return; // one deposit -> one campaign` → exclusive 语义确认(但见 P0-1 的前提修正)
- `orderBy: { createdAt: 'desc' }` → priority 回填口径确认
- `Campaign.expiryDays @default(7)`(`schema:1134`)vs `bonus.ts:115` 的 `?? 30` → **迁移不等价陷阱真实存在**
- `campaigns.ts:114-116` PERCENT 强制 maxBonus · `:128` MANUAL 强制预算 → 两条铁律都在
- `WageringBasis` 确为三枚举 → 「原样搬成动作参数」可行
- `lottery.ts:411-424` 四眼审批先例可抄(`enteredBy===adminId` 即拒 + N-of-M + FOR UPDATE 复检)

### 建议的 2a 施工顺序(强顺序)

1. **A1 等价基线**:把 `applyDepositBonus` 的**选择逻辑**抽成纯函数(`selectDepositCampaign`),沿用 `promoFormulas.ts` 的 fixture 手法 —— 没有它,P0-1/P1-6 无从断言
2. **A2 事件契约 v2**:`deposit.credited` 补 `depositIndex`(事务内算)+ `orderId` 转必填;`minEventVersion` 跳过语义 + 留痕(勘误 B.8);顺带修 P0-3
3. **A3 schema**:`PromoRule`(含 **`sourceCampaignId`** ← P0-2)+ `User.tags`;**不建** PromoCounter/PromoShadowHit(P2-9);状态机只实现 `DRAFT→SHADOW`(勘误 B.9)
4. **A4 `promoRules.ts`**:DSL zod(`trigger.event` 只许 `deposit.credited` ← 勘误 B.5)+ 四公式 + 动作参数白名单(`wageringGameScope` 可选 ← P1-7)+ 经济不变量①②③;`version` 由 contentHash 自动(P1-4);parse 失败告警(P1-5)
5. **A5 迁移脚本**:Campaign → PromoRule 模板化 + priority 回填 + `sourceCampaignId` 写入;产物一律 DRAFT
6. **A6 API + 后台编辑器**:`marketing.manage` 可编辑;**激活入口在 2a 不存在**
7. **A7 等价 E2E**:P0-1(预算耗尽不吞低优先级)· P1-6(选中同一条 + 零 Posting)· 四公式逐 fixture · 四 depositScope 各一例 · zod 拒绝面

## 11. 阶段 2b 专项评审(2026-07-22,对照阶段 2a 完成后的真实代码)

> 方法同 §9/§10。分级结论:**P0×3 · P1×3 · P2×2**。P0-1 是**阶段边界重划**,已回写 PRD 勘误 C。

### P0-1 §4 的 2b 验收清单有 5 条踩在「2a 安全决定」的对面 —— 定死:影子执行器前移到 2b

§4 的 2b 验收里,「定时触发:到点自动跑 promo-sweep(扫 **ACTIVE** sweep 规则)」「PAUSE ≤10s 全实例生效」「counter/预算并发不变量」「dispatch ≤5ms · 每事件 ≤20 条 ACTIVE」「下注 P99 不劣化」—— 全部隐含**存在 ACTIVE 规则、执行器已接线**。而这两者按 2a 的安全决定都在 2c:B.9 把 ACTIVE 锁成不可达,A4 把订阅者接线推迟到"控制面齐了才上"。照字面做 2b,要么提前放开 ACTIVE(撕掉安全边界),要么全部验收走测试后门(验的不是生产路径)。

**定死:把「影子执行器」从 2c 前移到 2b。** 理由三条:
1. 影子执行 = **只算不发,写 `PromoShadowHit`,零 Posting** —— 它本身没有资损面,锁在 2c 纯粹是当初按"影子报表是切换材料"归类的,不是安全论证;
2. 它恰好给 2b 的全部性能/并发/PAUSE 验收提供**真实载体**(执行器扫 SHADOW 规则,契约在真实路径上量);
3. 2c 的切换前提是「影子连续 7 天零 diff」—— 影子从 2b 就开始跑,**2c 开工时数据已经在攒**,不用干等 7 天。

连带:`PromoShadowHit` 建表随之前移到 2b(P2-9「随实现建表」,这次实现真的来了;建表同批过捕获登记册断言,归 EXCLUDED——高频写、可由事件流重建,§3.9-2 已表态)。**ACTIVE 仍不可达不动摇**;影子执行器只扫 SHADOW。

### P0-2 CASHBACK 的双发锚 —— 与 2a P0-2 同形状,但锚的构造更脆

旧路径锚 = `BonusGrant @@unique(campaignId, sourceRef)`,`sourceRef = "{periodKey}:{userId}"`(`cashback.ts:65`),periodKey 形如 `D:{ymd}` / `W:{ymd}~{ymd}`(`cashback.ts:30-33`)。L3 sweep 发放必须推导**同一把**:`campaignId = rule.sourceCampaignId` + sourceRef **逐字同构造**。

比 2a 更脆的点:periodKey 含**窗口边界的日期字符串**。若引擎自己重算窗口(哪怕差一秒跨天),sourceRef 就不同 = 锚失效 = 同周期双发。**定死:periodKey 由 population provider 产出并随候选人一起返回,引擎只透传、绝不重算。** 迁移 E2E 加断言:同一周期,L3 侧推导的 (campaignId, sourceRef) 与 `settleCashback` 写出的行逐字节相等。

### P0-3 CASH 返现需要 `creditCash` 动作 —— A4 的守卫这次真的会拦人

`payoutMode: CASH`(无打码现金,`cashback.ts:111-128`)在 DSL 动作面里表达不出来 —— 2a 只放行了 `grantLockedBonus`,且 A4 的守卫写明「扩动作枚举必须同时实现经济不变量②」。2b 扩 `creditCash` 时:
- ② 落成 **zod 交叉校验:`creditCash` ⇒ `trigger.kind ∈ {sweep, invocation}`** —— 比 PRD 原文「禁绑高频事件」更紧(连低频 `deposit.credited` 也不开)。理由:现阶段没有任何"事件触发发现金"的用例,准入面按窄默认;放开时再走一次显式决定。
- **CASH 三重特例原样保留**(§3.2a,代码里逐条在:假 `BonusGrant(COMPLETED)` 仍写(`:92-101`,它是奖金中心展示源 + 去重预检依据)· `keys.cashback` 幂等键生效 · 预算仍计 `Campaign.grantedCents`)。

### P1-4 counter 机制在 2b 没有消费方 —— 顺延

DSL 条件面无 `counter.*`、CASHBACK 走 population、MANUAL 走 invocation、DEPOSIT 无计数条件 —— `PromoCounter` / `PromoCounterApply` 在 2b 建表 = 又一张死表(与 P2-9 同形,这次轮到我自己别犯)。**定死:顺延到首个引用 counter 的规则能力落地时**(任务/成就,M4);§4 里「counter 阈值并发不双发(含 PromoCounterApply)」的验收随之顺延,§3.4c 的原子性方案(advisory lock + inbox 幂等)已定死不变,只是晚建。

### P1-5 `promo:{ruleId}` 预算装不进 scopeKey 白名单 —— 走独立 kind,不破坏白名单

`rewardScopes.ts` 的白名单是**防拼错静默建行**的类型面(const 表 + 联合类型),动态 `promo:{ruleId}` 塞不进去也不该塞。**定死:`rewards.ts` 的 `BudgetRef` 扩独立 kind `{ kind:'rule', ruleId, mode }`**,scopeKey=`promo:{ruleId}` 由 rewardBudget.ts 内**单一构造点**拼出(调用点永远拿不到裸字符串);配置面单列「规则预算」分组,按 PromoRule.displayName 渲染,不进 `REWARD_SCOPES`。影子执行器**只读评估**预算(报"会不会被拦"),绝不 commit。

### P1-6 #156 riskBand 物化的三个连带(不做全等于白做)

1. **`User.riskBand` 列必须同批进 `CAPTURE_REDACT.User`** —— 与 `RewardGrant.riskBandSnapshot` 同理由(风控画像不得明文上报中心)。⚠️ 捕获登记册断言只查**表级**归属,新增**列**不会自动红 —— 给 capture.test 加显式断言 `riskBand ∈ REDACT.User`,让漏剥会红。
2. **两个消费方、两种口径,定死并写成测试**:提现门槛(`withdraw` 路由)**保持实时** `riskBandOf`(低频、安全判定要新鲜);营销硬闸读**物化列**(高频、允许延迟)。防的是后人手痒"统一口径"——统一向实时 = 高频路径吃穿预算(#156 的原始论证),统一向物化 = 提现审核用过期风险档。
3. **失效策略**:scheduler 周期刷新 + 租户改 `scoring.highThreshold`(risk 配置 PUT)时对该租户触发重算;`riskBandAt` 落列,监控口径 = 最老 `riskBandAt` 的年龄。

### P2-7 高频事件放开时再加一条「扩张即红」

`TRIGGER_EVENTS` 扩入 `bet.settled` 那天,除已写明的 §3.4c + #156 外,还必须加 zod 交叉校验「高频事件 ⇒ `budgetRef.mode ≠ strict`」(§3.4c 预算锁粒度:strict 的 FOR UPDATE 在每注路径上 = 全租户下注在一行预算上排队)。把这句补进 A4 触发面守卫的失败信息,扩的人第一眼就看到全部前置。

### P2-8 sweep 的规模债是继承,不是新增

`netLossByUser` 是三源 groupBy 聚合 + `settleCashback` 逐用户串行事务 —— change-discipline「规模=极小」行已记为接受。L3 sweep 复用 provider,同一债务继承;sweep job 设计带 limit/分页**钩子**(不必实现),防"每周期候选人 × 规则数"的乘积在多规则时代失控。

### 核实过、PRD 写对了的

`cashback.ts:38` 三源聚合行号仍准 · CASH 三重特例逐条在码 · MANUAL 幂等键 `keys.manual(campaignId, userId, opRef)` 在 · 「invocation 不被事件匹配」已由 `triggerKind` 顶层列**结构性**保证(2a A3 提前埋好)· 「bet.settled 脱离请求线程」已由 ADR-23 batch dispatch 在 L2 交付 —— L3 沿用 batch 订阅者即结构性满足,真正要量的只剩:影子执行器批吞吐、以及 `deposit.credited` immediate 路径(#170 在请求线程)叠加规则匹配后的**净增量**对 5ms 预算。

### 建议的 2b 施工顺序(强顺序)

1. **B0 #156 riskBand 物化**(前置):列 + REDACT + 双口径测试 + 刷新 job + 失效
2. **B1 影子执行器**(前移):`PromoShadowHit` 建表(过登记册)+ `promo-rules` batch 订阅者(只扫 SHADOW,复用 `promoRuleEval.selectPromoRules`)+ 规则内存缓存 + `promoRulesVersion` 通道(A6 转移端点 bump SystemState)
3. **B2 DSL 扩面**:trigger `sweep`/`invocation` + `creditCash` 动作(不变量② zod 交叉校验)+ `population` 声明
4. **B3 provider 注册 + promo-sweep job**:cashback.ts 注册 `netLoss`(periodKey 由 provider 产出)+ job 只扫 SHADOW
5. **B4 迁移扩展**:CASHBACK/MANUAL 进 promo-migrate,锚逐字节对齐断言
6. **B5 性能实测**:影子执行净增量 vs 5ms/≤20 规则(operations.md 基线口径,吃过 2.3ms 假基线的亏,租户配置要全开)
7. **B6 §4 对账(按重划口径)+ PAUSE ≤10s 实测**

## 12. 阶段 2c 专项评审(2026-07-22,对照 2b 完成后的真实代码)

> 2c 是**唯一不可逆**的一段(预算搬运 + Campaign 转只读 + 真发)。方法同 §9/§10/§11。
> 分级:**P0×3 · P1×3 · P2×2**。P0-1 有时效性 —— 越晚修,越多影子数据作废。

### P0-1 ⏰ 影子命中**没有记锚**,diff 报表 join 不上 —— 而数据正在积累

`PromoShadowHit` 的字段是 `(tenantId, ruleId, ruleVersion, userId, amountCents, eventId, occurredAt)`。
2c 的切换前提是「影子连续 7 天零 diff」,diff = 影子命中 ↔ 真实发放逐笔对齐。而真实发放的身份是
`BonusGrant (campaignId, sourceRef)`:

- **event 触发**:`eventId` 是 `AnalyticsEvent.id`,**不含 orderId** —— 要 join 必须回查事件 payload。
  几万行影子 × 一次 jsonb 取值,且逻辑分散在报表侧。
- **sweep 触发**:合成 eventId 恰好是 `sweep:{ruleId}:{periodKey}:{userId}`,**含**锚片段。

两侧 join 方式不一致,而且 event 侧那半是"事后重建"—— 重建逻辑一旦与写入侧漂移,diff 会**假绿**
(join 不上 = 看起来没有差异)。这是 diff 报表最坏的失效模式:它不报错,它报"一切正常"。

**定死:`PromoShadowHit` 增 `anchorCampaignId String?` + `anchorRef String?`,写入时由引擎填**
—— 引擎在算的当下就知道锚(orderId 在 payload 里、periodKey 由 provider 给),事后重建纯属自找。

**⏰ 时效性**:把影子前移到 2b 的全部收益,就是「2c 开工时数据已在攒」。锚不补,攒的数据 join 不上,
收益归零。**这一条要在下一步就做,不能排到 2c 中段。**

### P0-2 `budgetRef: {kind:'rule'}` 在引擎侧**无人消费** —— 现在是静默无限额

DSL(B2)已放行 `{kind:'rule', mode}`,而:
- `rewards.ts` 的 `BudgetRef` 只有 `campaign | scope | none`,**没有 `rule`**;
- `promoShadow.ts` 压根不读 `spec.budgetRef`,预算一律取自 `sourceCampaignId` 对应的 Campaign;
- `promoSweep.ts` 只处理 `kind === 'campaign'`,其余落到 `budgetCents = null` = **无限额**。

即:一条声明了"用自己的预算"的规则,今天在影子里**永远不会被预算拦住**。2a/2b 不发钱所以无资损,
但**影子报表会高估**(预算从不生效),而 2c 一切换就是真钱无限额。

**定死**:①`rewards.ts` 的 `BudgetRef` 加 `{ kind:'rule'; ruleId; mode }`,`scopeKey = promo:{ruleId}`
由 `rewardBudget.ts` **单一构造点**拼出(调用点拿不到裸字符串,§11 P1-5 已定);②两个引擎统一走
`budgetRefFor(spec, rule)` 一个解析函数,不再各自拼;③补一条断言:**spec 声明的预算档必须真的被引擎读到**
(声明 rule 档却读了 campaign 的预算 = 静默错档)。

### P0-3 「Campaign 转只读」在代码里**没有载体**,而它与预算搬运必须同事务

§3.6 定死「搬运与置只读同一事务」。但 `Campaign` 上没有任何只读表达 —— 只有 `status`。
今天 `applyDepositBonus` 读的是 `status: 'ACTIVE'`,`settleCashback` 同理。可选载体三种,必须现在选定:

| 方案 | 问题 |
|---|---|
| 把 Campaign 置非 ACTIVE | **破坏历史语义**:报表/`campaignRoi` 按 status 分组,一改全部历史活动"看起来结束了" |
| 加 `Campaign.frozenAt` 列 | 干净,但要同步所有读点 |
| 第三个租户开关 `promoRulesV2` | **与 rewardsV2 / dispatchV2 同形**,可按租户灰度、可回滚,回退路径天然存在 |

**定死:走开关(方案三)**,与既有双轨模式一致;`Campaign.frozenAt` 作为**审计留痕**同批加(记录"何时被冻结"),
但**判定权在开关**。理由:开关是可回滚的,而列改是数据变更 —— §3.6 要求"回退路径同样把新计数搬回去",
用开关时回退只是翻开关 + 反向搬运,不必再改一次数据。

### P1-4 `promo.activate` 权限至今只存在于**一句注释**里

`permissions.ts` 里 `grep promo.activate` 唯一命中是 A6 留的注释。2c 必须:
①`PERMISSIONS` 加项(group='营销');②`/admin/promo-rules` 的**激活/审批**动作用它、编辑仍用 `marketing.manage`;
③补一条 HTTP 层断言:**只有 marketing.manage 的操作员点激活被拒**(§4 明列)。
注意别顺手把整页权限换成 `promo.activate` —— 那会让只负责编辑的运营进不来页面。

### P1-5 四眼审批的两条,现有先例可抄但**语义不同**

`lottery.ts:411-424` 的 `reviewDraw` 是成熟先例(`enteredBy===adminId` 即拒 + N-of-M + `FOR UPDATE` 复检),
但两处差异必须显式处理:
- 审批对象是 **`contentHash`** 而非行 id —— 「规则 JSON 改一字审批失效」。故 `approvedBy` 必须与
  **通过审批时的 contentHash** 绑定;现在 `approvedBy String[]` 只存 admin id,改一字后旧签名仍在。
  **定死:加 `approvedHash String?`,`savePromoRuleSpec` 里 hash 变化时清空 `approvedBy`。**
- `submittedBy` 现在没人写。四眼的前提是"提交人"存在 —— DRAFT→SHADOW 时落它。

### P1-6 双轨退役的**顺序**没定,而三个开关互相咬合

现有三个:`rewardsV2`(L1 原语)· `dispatchV2`(L2 订阅者)· 2c 新增的 `promoRulesV2`(L3 发放路径)。
一个租户可能处在任意组合。**定死退役顺序**:先全量切 `promoRulesV2` → 观察 → 再退役 `campaigns+cashback`
的 v1 直调(`rewardsV2` 该子系统常开)→ 最后删 `applyDepositBonus`/`settleCashback` 的旧分支。
反序会出现"L3 已发、L1 旧路径也发"的窗口 —— 锚能兜住,但会把 P0-2 的锚设计推到极限,没必要。

### P2-7 迁移读侧的两处仍未接(§10 P2-10 的遗留)

`src/app/page.tsx:70` 的 `campaign.count({status:'ACTIVE'})` 首页角标 · `tenantReports.campaignRoi` 的
`BonusGrant LEFT JOIN Campaign`。切换后前者失真、后者对纯新建规则(无 sourceCampaignId)掉进无名桶。
2c 玩家侧三项之外要补这两处。

### P2-8 `ENDED 不可物理删除` 目前是**结构性满足**(没有删除入口),但没有守卫

`grep promoRule.delete` 无命中 —— 今天安全。但 2c 要做规则列表的运营操作面,一个"删除"按钮就破了。
补一条断言:生产代码不得出现 `promoRule.delete(`(同 `recordWagering` 那条的手法)。

### 核实过、不必改的

`promoLifecycle` 的 2c 转移表已登记齐(`PROMO_TRANSITIONS_2C`),放开时把它并进 `ALLOWED` 即可,
单测会同步变红提醒 · `savePromoRuleSpec` 已挡住 ACTIVE/CANARY 编辑(2a 就装上的闸,到 2c 才生效)·
`User.tags` 已就位(CANARY 基质)· `PromoShadowHit` 已在 `CAPTURE_EXCLUDED_TABLES` · 影子/sweep 的
「不得 import 发放原语」源码级断言在 2c 要**改成只允许执行器 import**,而不是整个删掉。

### 建议的 2c 施工顺序(强顺序)

1. **C0 锚补齐**(⏰ P0-1):`PromoShadowHit` 加 `anchorCampaignId`/`anchorRef` + 两个引擎写入 + 双库 push
2. **C1 预算档统一**(P0-2):`BudgetRef` 加 `rule` 档 + 单一构造点 + `budgetRefFor()` + 声明↔读取一致性断言
3. **C2 diff 报表**:影子 ↔ 真实发放逐笔对齐 + 「连续 N 天零 diff」判据 + 后台视图
4. **C3 审批**(P1-4/P1-5):`promo.activate` 权限 + `approvedHash` + `submittedBy` + 四眼(抄 lottery 先例)
5. **C4 切换开关**(P0-3):`promoRulesV2` + `Campaign.frozenAt` 审计留痕 + 预算搬运(同事务)+ 回退路径
6. **C5 执行器**:放开 `PROMO_TRANSITIONS_2C` + 真发路径(复用 `promoRuleEval`)+ 幂等键含 version
7. **C6 玩家侧 + 读侧盘点**(P2-7):奖金来源显示规则名 · `/promotions` · counter 进度 · 首页角标 · campaignRoi
8. **C7 §4 对账 + 退役顺序**(P1-6)
