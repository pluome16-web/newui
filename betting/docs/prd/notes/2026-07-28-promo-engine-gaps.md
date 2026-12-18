# PRD · 营销引擎两处能力补齐(打码基准三档 + 按日/按周限领)

> 状态见 `product-architecture.md` / `CHANGELOG.md`,本文档定稿即冻结,不当状态追踪器。

## 元信息
- 编号/日期:2026-07-28-promo-engine-gaps
- 提出人 / 负责人:产品负责人 / 待指派
- 状态:已交付(A 打码基准三档 + B 按日/周限领,2026-07-28 过 E2E;定稿即冻结)
- 关联模块:`promoRules`(DSL)、`promoTemplates`(向导)、`promoFormulas`(打码公式)、`promoPriorGrants`(限领计数)、`promoRuleEval` / `promoExecutor` / `promoInvocationExecutor`(三执行器)

---

## 1. 背景与问题

L3 营销引擎是全平台唯一的发放路径,底层能力比运营配置面暴露的要多。有两处「引擎有、配置面没有」的缺口,都卡着真实运营需求:

- **A · 打码基准只能选「奖金 ×N」一档。** 引擎、执行器、DSL schema 都支持三种基准(BONUS / DEPOSIT / DEPOSIT_PLUS_BONUS),但充值奖励向导把它写死成 BONUS(`promoTemplates.ts` 的 `bonusParams`)。后果:运营想配「按充值额 ×N 打码」——即业内最常见的「充 100 送 50,按充值额 1 倍打码 = 打满 100」——**配不出来**,只能配「按 50 的奖金打码」,打码门槛少一半,等于变相放水。
- **B · 每人限领只能按「终身累计」限。** `limits.perUser.max` 现在数的是这条活动**有史以来**给这个人发过几笔(`promoPriorGrants.ts` 的 where 里没有任何时间条件)。运营想配「每周首充礼金每人每周限领 1 次」——**配不出来**:要么终身只发一次(太紧),要么不限(太松),没有「按周期重置」这一档。这一档曾在 2026-07-25 作为「假配置面」被整体删除(配了不生效、静默不发钱),当时产品确认暂不做;现在有明确运营需求,需要重新做**对**。

两处都改的是发钱的算法口径(打码要求、限领防薅),所以走 PRD。

## 2. 目标与非目标

**目标**
- A:充值奖励向导可选打码基准三档,选哪档执行器就按哪档算打码要求;迁移存量一律落 BONUS(不改任何现有活动的行为)。
- B:`limits.perUser` 可选限领周期(终身 / 按自然日 / 按自然周);计数按租户时区的**日历边界**重置,不是「此刻往回 N 天」;三个执行器口径一致,并发下不超发。

**非目标(明确不做)**
- 不做「按月 / 按活动生命周期」限领 —— 只上「日 / 周」两档 + 保留「终身」。按月要另立日历锚,按活动周期语义与「终身」重叠,都不在本轮。
- 打码基准三档**不开放给手动发放(invocation)** —— 手动发放没有充值上下文,DEPOSIT / DEPOSIT_PLUS_BONUS 基准会把打码要求算成 0(= 无打码现金),这道闸(`promoRules.ts` invocation 校验)保持锁死 BONUS,本轮不碰。
- 不重建任何双轨 / 影子 / 迁移设施(研发阶段策略)。B 的 schema 变更是 JSON DSL 的 zod 扩字段,不涉及 db 迁移。

---

## 0. 关联与复用(防"另起一套")

| 已有模块 / 规则 | 关系 | 说明(怎么接、动了什么) |
|---|---|---|
| `promoRules.ts` DSL(`WageringBasis` 枚举 + `LimitsSchema`) | 扩展 | A:枚举三值已存在,零改动;B:`LimitsSchema.perUser` 加 **`period`** 字段(**不叫 `window`** —— DSL 顶层已有 `window`=活动起止时间窗,同 spec 两个 `window` 会混,且撞回被删旧机制旧名)。保 `.strict()`,漏改消费面会红 |
| `promoFormulas.ts` `switch(c.wageringBasis)` | **复用** | 三基准的打码公式已实现(basis × multiplier),A **不新增任何公式**,只是让向导能选到已有分支 |
| `promoPriorGrants.ts` `priorGrantCounts()` | 扩展 | B:唯一的限领计数实现(#235 抽出的单一源),按 period 分桶叠「本周期起点」时间条件;**不新造第二份 count** |
| `rebate.ts` `rebateDayWindowUtc(dateKey, offsetMin)` | **复用** | B 的「按日」窗口 —— 它是**按租户 tz** 的日窗口(返水日结在用),正合 §9 拍板的租户时区 |
| **新增** 纯函数「租户 tz 的 ISO 周起点」 | 新建 | B 的「按周」窗口 —— **全仓库没有**按租户 tz 的周函数(`cashbackPeriods.startOfLocalWeek` 是**服务器进程 tz**、不吃 offset,**不可复用**)。新写一个小纯函数 + 单测(周期口径是资金承重件) |
| `tenant.ts` `tenantTzOffsetMin()` | **复用** | B 的日界/周界都按它给的租户偏移,与返水 / VIP 同一个偏移源(注:返现 `cashbackPeriods` 用服务器 tz 属既有债,本次不误踩进去) |
| `promoRuleEval.ts`(EVENT 准入)/ `promoInvocationExecutor.ts`(手动)/ `promoExecutor.ts`(充值事件) | 扩展 | B:三个消费方都读 `perUser`,都要按周期计数;锁内复检也要带周期(见 §7) |
| `promoTemplates.ts` 向导字段表 + `PromoRulesClient.tsx` 表单 | 扩展 | A / B 的运营入口都长在这里;A 加打码基准 select(仅充值类),B 加限领周期 select |
| `.claude/rules/money-and-ledger.md` / `change-discipline.md`「时钟=此刻」行 | 复用(护栏) | B 直接命中 #219 教训:周期键必须锚日历边界,不能锚此刻;并发要锁内按周期复检 |

> 判据自检:A 全程不新增判定,只解除向导的硬编码;B 的限领判定只有 `priorGrantCounts` 一处,三执行器共用 —— 无第二套。

---

## 3. 功能与规则

### A · 打码基准三档

- **入口**:充值奖励向导「奖励方式」步骤,`bonusParams` 区新增一个 `select`「打码基准」:
  - `按奖金`(BONUS,默认)= 打码要求 = 奖金 × 倍数。**旧行为,迁移一律落这一档。**
  - `按充值额`(DEPOSIT)= 打码要求 = 本笔充值 × 倍数。
  - `按充值+奖金`(DEPOSIT_PLUS_BONUS)= 打码要求 =(充值 + 奖金)× 倍数。
- **适用范围**:仅充值触发(first / every)的锁定礼金动作。手动发放向导**不出现**此字段(锁死 BONUS,见 §2 非目标)。
- **不改公式**:三档的计算 `promoFormulas.ts` 已实现,本项只是把 `wageringBasis` 从 `'BONUS'` 常量改成读向导字段。
- **一句话业务口径**:运营配「充 100 送 50」时,选「按充值额 1 倍」= 要打满 100 才能提;选「按奖金 1 倍」= 打满 50。以前只能选后者。

### B · 按日 / 按周限领

- **入口**:向导「限领」区,`perUser.max` 旁新增 `select`「限领周期」:
  - `终身`(lifetime,默认)= 现行为,这条活动每人累计发满 max 笔即止。
  - `按自然日`(day)= 每个自然日(租户时区)重置,当日发满 max 笔即止,次日归零。
  - `按自然周`(week)= 每个 ISO 自然周 `[周一 00:00, 下周一 00:00)`(租户时区)重置。
- **计数口径**:
  - 「本周期起点」= 按租户时区偏移求当前时刻所在自然日 / 自然周的起点(日窗口复用 `rebate.rebateDayWindowUtc`,周窗口用新增的租户 tz 周函数;**不用 `cashbackPeriods`,它是服务器 tz**),`priorGrantCounts` 只数 `createdAt >= 周期起点` 的发放笔数。
  - **锚日历边界,不锚此刻**:同一份输入明天跑,「本周日的起点」不变(仍是本周一)——直接执行 #219 的判据,避免「每天往回 7 天」的窗口滚动重发。
  - `lifetime` 时 where 不加时间条件,完全等价现行为。
- **三视角一致**:EVENT(充值自动)、INVOCATION(手动发放)、SWEEP(扫描发放)都走同一个 `priorGrantCounts(…, period)`;手动发放也按周期计数(它本就已按终身计,加周期是收紧口径的自然延伸)。
- **角色**:仅租户运营在向导里配;玩家侧无感知(限领只影响能不能再领到)。

### 交互要点
- 两个 select 都跟随「奖励方式 / 限领」这两步已有的字段组,不新开步骤、不新开弹窗。
- 视觉遵从后台 antd(营销页是后台,不涉及 Aurora 玩家端)。
- 编辑既有活动时,旧 spec 无这两个字段 → 表单回显默认档(BONUS / lifetime),保存不改变行为。

---

## 4. 验收标准

- [ ] A 正常:向导选「按充值额 1 倍」,充 $100 → 生成 spec `wageringBasis:'DEPOSIT'`,执行器算出打码要求 = 10000 分(不是 5000)。
- [ ] A 边界:手动发放/返现向导**无**打码基准字段(恒 BONUS);手工构造 invocation + 非 BONUS spec,`promoRules.ts` 校验拒绝(既有闸,只挡 invocation)。sweep + DEPOSIT 合法(基数是真实净亏损,非击穿),测试正向断言它放行。
- [ ] A 迁移:所有存量充值活动 spec 仍为 BONUS,打码要求与改前逐笔一致(零行为漂移)。
- [ ] B 正常(按周):配「每周限领 1 次」,同一玩家本周领 1 笔后再触发 → skip 原因 `per-user-limit`;跨到下周一后再触发 → 正常发第 2 笔。
- [ ] B 边界(日界):领取时刻落在租户时区周日 23:59 与周一 00:01 两侧,分属不同周期(用 `tenantTzOffsetMin`,不是服务器 UTC)。
- [ ] B 并发:同一玩家在**同一周期内**两笔并发充值,只发 1 笔(锁内按周期复检,见 §7);跨周期的两笔各发各的。**证伪时拆的是 `promoExecutor` 锁内那处 count**(拆事务外快照不会红——锁内会兜住)。
- [ ] B 三执行器一致:EVENT / INVOCATION / SWEEP 对同一 `perUser.period` 计数口径相同(源码守卫钉「只有一个 count 实现」)。
- [ ] B 兼容:`period` 缺省(旧 spec)= lifetime,行为与改前逐笔一致。
- [ ] 隔离:限领计数 where 带 `tenantId` + `userId`(现有,不回退)。
- [ ] 资金:两项都不改账本形状,只改「发多少打码要求 / 发不发这一笔」;不涉及新分录。

---

## 5. 影响模块 / 改动点

- [ ] **数据模型**:无 schema 表变更。`PromoRule.spec` 是 `Json` 列,B 的 `perUser.period` 是 DSL zod 扩字段,**不需要 db push**(存量行 period 缺省即 lifetime)。**索引核对**:原生规则计数走 `RewardGrant(tenantId,ruleId,userId,createdAt)` 复合索引——完美覆盖 period 的 createdAt range;迁移产物走 `BonusGrant`,只有单列 `(campaignId)` 索引、无 createdAt,加 period 后是「campaignId 命中再回表过滤 createdAt」——数据量小可接受,若迁移活动多可后补 `(campaignId, createdAt)` 索引(记 §7)。
- [ ] **服务 `src/lib/promoRules.ts`**(两处):
  - B:`LimitsSchema.perUser` 从 `{ max }` 扩为 `{ max, period: z.enum(['lifetime','day','week']).default('lifetime') }`(**字段名 `period` 不用 `window`** —— 避开顶层活动时间窗 `spec.window` 撞名 + 被删旧机制旧名;保持 `.strict()`)。
  - **A · zod 闸维持 invocation-only,不扩面**(2026-07-28 实现期勘误):一度想把「限 BONUS」扩到「非 event」,**是错的**。invocation 击穿的根因是**金额定额 + 基数恒 0n**(真金 + 0 打码);sweep 的基数是人群真实净亏损(执行器传 `cand.basisCents`,非 0),且 `amount<=0 → continue`,DEPOSIT 基准算出的是「净亏损 × 倍数」的真实打码要求,不是击穿。二者结构不同,不可一概而论。`promoRules.ts` 这道 superRefine **保持原样只挡 invocation**,注释里写清「为什么不含 sweep」。
- [ ] **服务 `src/lib/promoPriorGrants.ts`**(B,改法比初版重):`priorGrantCounts` 一次收**候选集多条规则,每条 period 可能不同**——不能在 where 上加一个统一 `createdAt`。要:① 入参 rules 带上各自 `period`;② 函数内**按 period 分桶**,每桶用各自周期起点分别 `groupBy`(`lifetime` 桶不加时间条件);③ 周期起点算法:`day` 用 `rebate.rebateDayWindowUtc(rebateDateKey(now, off), off)` 取窗口下界,`week` 用**新增的租户 tz 周起点纯函数**——**都经 `tenantTzOffsetMin(tenant)`,不用 `cashbackPeriods`(服务器 tz)**。函数**需要拿到 tenant 对象**(现签名只有 tenantId → 由调用方传 tenant 进来,避免函数内多查一次)。
- [ ] **新增纯函数 + 单测**:`weekStartUtc(now, offsetMin)` = 租户 tz 的本周一 00:00 对应的 UTC 瞬时(与 `rebateDayWindowUtc` 同风格:先移 offset、取 ISO 周一、再移回 UTC)。放 `rebate.ts` 或新小模块,`test/` 里钉住「任一时刻只落一个周窗口」+「跨租户 offset 不同则边界不同」。**这是本轮唯一的时钟口径新代码,是 #219 高危区**。
- [ ] **服务 `src/lib/promoExecutor.ts`**(B,**自审补:头号漏点**)**两处计数都要改**:
  - 事务外快照 `priorGrantCounts(...)`(line 104)——随 promoPriorGrants 改造自动带 period。
  - **锁内复检(line 216-218)是另写的一份 `tx.bonusGrant.count` / `tx.rewardGrant.count`,不走 priorGrantCounts** —— 这处才是真正防并发超发的闸,必须同样加「本周期起点」的 `createdAt` 条件(用同一个周起点纯函数,别在这里重算)。**这两处 count 是「数同类」的两半,改一漏一 = 快照按周期、锁内仍按终身,并发下照样超发且零信号。**
- [ ] **服务 `src/lib/promoInvocationExecutor.ts`**(B):第 ⑥ 步 `priorGrantCounts([rule])`(line 97)随改造带 period。invocation 无 orderId 锁、仅此一处 count(现状),按周期后维持单处——其并发弱点是既有债、不在本轮扩大。
- [ ] **服务 `src/lib/promoRuleEval.ts`**(B):EVENT 侧准入用 `priorGrantCount` 快照判 skip(line 155),快照已按周期数好,**判定逻辑不改**;确认 `perUserMax` 沿用即可(锁内复检不在这里,在 promoExecutor)。
- [ ] **服务 `src/lib/promoFormulas.ts`**:无改动(三基准公式 `wageringRequiredCents` 已在),仅确认 A 走到已有分支。
- [ ] **服务 `src/lib/promoTemplates.ts`**(A + B,**含自审补:字段暴露边界 + 反解**):
  - `bonusParams`(line 91)被**充值/sweep/invocation 三种模板共用**。A 让它 `basis` **由调用方显式传**:充值模板传 `depositBasisOf(p)`(白名单三档),sweep/manual 模板不传 → 恒 BONUS。「谁能选非 BONUS」由**参数结构**兜底,不靠调用方自觉。基准 select 字段只挂在充值专用的 `DEPOSIT_WAGER_FIELDS`,返现/手动的 `LOCKED_WAGER_FIELDS` 不含它。这是 A 真正的运营护栏(向导层),invocation 另有既有 zod 闸兜底。
  - B 的 `limitsOf`(line 167-173):`every` 类按 `perUserMax` 加 `period`;**`first`(首充)现恒 `perUser:{max:1}` lifetime,首充=终身一次,不给 period**(§9 待定 4 已定)。
  - **`paramsOf` 反解(line 409+)**:现在不反解 `wageringBasis` / `perUser.period`(因恒默认)。A/B 后必须反解这两字段回向导参数,否则**编辑既有活动时基准/周期回显丢失,一保存就被打回默认档 = 打码口径 / 限领口径静默漂移**(资金口径无声改变,最坏形态)。
- [ ] **后台 UI `src/app/admin/promo-rules/PromoRulesClient.tsx`**:两个 select 接入向导 + 编辑回显;**活动详情(#269 四步结构化展示)要显示「打码基准:按充值额」「限领:每周 1 次」**——配了却不显示 = 运营无法核对。
- [ ] **后台 UI `src/app/admin/promo-rules/PromoRulesClient.tsx`**:两个 select 接入向导表单 + 编辑回显。
- [ ] **权限 / 导航**:无变更(仍在营销活动页内)。
- [ ] **连带项**:
  - B 命中 `change-discipline.md`「时钟=此刻」+「并发=1」两行 —— 收尾要回来重列那张表(周期键恒定性 + 锁内按周期复检)。
  - `.strict()` 扩字段后,任一消费面漏改会在测试红(这是要的信号)。
- [ ] **文档**:`product-architecture.md`(营销状态)、`marketing.md`(打码基准 / 限领口径)、`CHANGELOG.md`;`data-model.md` 无表变更但 DSL 字段说明要补。

---

## 6. 数据 / 隐私 / 合规
- 不新增敏感数据。限领计数只读本租户本用户的发放行,租户作用域不变。
- 无 KYC / 地理封锁牵动。

## 7. 风险与回滚

- **主风险(B)· 并发超发,且计数有两处**:`priorGrantCount` 是事务外快照(#223),真正防超发的是 `promoExecutor` 锁内那份独立 count。**必达约束:两处都要按同一周期数** —— 若只改快照、锁内仍数终身,并发下照样超发(账本/预算/幂等表全自洽,零信号)。危险窗口是「周期切换瞬间 + 两笔并发」。`e2e-rewards-concurrency` 加「同周期并发只发一笔」用例并证伪,且**证伪时要拆的是锁内那处**(拆快照不红,因为锁内兜底)。
- **击穿风险(A)· 仅 invocation + 非 BONUS = 0 打码**:invocation 金额定额、基数恒 0n → DEPOSIT 基准 = 0 打码 = 无打码现金。**只有 invocation 有这个洞**(既有 zod 闸挡住,本轮不动)。sweep 基数是真实净亏损、非击穿(2026-07-28 实现期勘误,原 PRD 误判 sweep 也击穿)。A 的运营护栏是「基准 select 只在充值模板出现」——返现/手动配不出非 BONUS。
- **次风险(B)· 时区口径踩错既有债**:项目里两套日界并存——返现 `cashbackPeriods` 按**服务器进程 tz**,返水 `rebate` 按**租户 tz**(`change-discipline` 时钟行已记为既有债)。限领是资金口径,§9 已定按**租户 tz**,所以**日窗口复用 `rebateDayWindowUtc`、周窗口新写租户 tz 纯函数,绝不能顺手复用 `cashbackPeriods`**(否则限领边界随部署机器时区漂移,又是一处 #219)。周起点纯函数是新代码,必须单测钉「任一时刻只落一个周窗口」。
- **性能(B)· BonusGrant 迁移产物按 createdAt 过滤无复合索引**:数据量小可接受;迁移活动量大时后补 `(campaignId, createdAt)` 索引。原生规则侧索引已完美。
- **A 风险低**:不新增判定、不改公式、迁移落默认档,行为零漂移。
- **回滚**:两项都是 DSL 扩字段 + 向导字段,无 db 迁移;回退 = 撤代码,存量 spec 仍合法(period 缺省 = lifetime,basis 缺省 = BONUS)。

## 8. 测试要点
- A:向导 → spec → 执行器打码要求三档各一条断言;手动发放无该字段 + 原 invocation 校验闸不破。
- B:新增周起点纯函数单测(任一时刻只落一个周窗口 + 跨 offset 边界不同);`priorGrantCounts` 按 day/week 计数单测(固定 `asOf` + 租户 tz);`e2e-rewards-concurrency` 加同周期并发不超发 + 跨周期各发(**证伪拆锁内 count**);源码守卫钉「限领 count 单一口径」+「锁内复检也带周期」。
- 兼容:旧 spec(无两字段)逐笔等价回归。

## 9. 定稿前自查 + 待用户拍板

### 4 面自查
- [x] **正确性/资损**:B 的并发跨周期超发已定位为唯一资损点,§7 写明锁内按周期复检的必达约束 + 证伪用例。
- [x] **与既有模块重叠/冲突**:计数复用 `priorGrantCounts` 单一实现、日窗口复用 `rebateDayWindowUtc`(租户 tz)、时区复用 `tenantTzOffsetMin` —— 无第二套;周窗口全仓库缺失,新增纯函数(**已排除误用服务器 tz 的 `cashbackPeriods`**)。A 不新增公式。
- [x] **改动点连带完整**:三执行器 + 向导 + schema 逐层对真实代码核过;`.strict()` 扩字段的漏改会红。
- [x] **边界/失败/权限/隔离**:日界两侧、并发、旧 spec 兼容、租户作用域均列入验收。

### 需要你定(开工前 3 项)

1. **B 是否确认重做?** 按日/按周限领在 2026-07-25 被作为「假配置面」删除、产品当时确认暂不做。本轮重做是**反转那次决定**——这次带真实计数改造和防薅并发用例,不是把老的假开关加回去。**推荐:做**(有明确运营需求且这次做对)。
2. **限领周期只上「日 / 周」两档,月 / 活动生命周期不做** —— 对齐你说的运营场景即可。若你要月档,请一并说,它要另立日历锚。**推荐:只上日 / 周**。
3. **打码基准三档只开给充值奖励向导,返现/手动发放向导恒 BONUS**(它们不是充值,不该按充值额算打码)。实现方式:基准 select 只挂充值模板,参数结构上返现/手动拿不到非 BONUS。invocation 另有既有 zod 闸(它是唯一的 0 打码击穿点);sweep 无此洞(基数是真实净亏损),不设额外闸。**已按此实现。**
4. **首充活动是否支持「按周期」限领?** 首充现恒「终身限领 1 次」(首充天然只有一次)。**推荐:首充保持终身一次、不给周期档**,周期档只对「每次充值」类开放。若你的场景是「每周首充送」这类活动,那本质是「每周期的首笔充值」,属另一种触发口径,不在本轮 —— 需要另说。

> 四项拍板后即可开工;A 是轻改(向导字段 + 结构性护栏),B 是重改(两处计数按周期 + 并发证伪),会分两个功能点做、各自做完实机验收再进下一个。
