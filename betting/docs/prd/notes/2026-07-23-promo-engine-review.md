# 营销体系重构 · 对抗性审查报告(2026-07-23)

> **本报告结论已闭环(2026-07-24)**:5 条 P0 全部修复、切换已完成、双轨已退役。开篇「切换开关今天不能翻」是当时结论,现为历史快照。

对 `2026-07-19-promo-engine.md`(阶段 0/1/2a/2b/2c)交付物的一次**对抗性审查**。方法:6 条并行审查线(资损 / 并发幂等 / 发放旁路与事件面 / 计数器漂移 / 联动改造 / 流程与守卫可信度),默认作者自证不可信,每条结论先找反驳、找不到才留;能构造反例的一律在 `betting_test` 上真跑。

**一句话结论:切换开关今天不能翻。** 现存 5 条 P0(其中 3 条已在 `betting_test` 上确定性复现),集中在「切换那一刻」和「切换之后」。生产当前**三个开关全关、零 PromoRule、零 RewardBudget**,所以这些缺陷**今天一条都没造成损失** —— 但它们会在第一个租户切换的同一天全部同时生效。

---

## 0. 生产现状(所有严重度判断的地基)

| 事实 | 值 | 来源 |
|---|---|---|
| 租户数 | 4 | `betting` 只读查询 |
| `rewardsV2` / `dispatchV2` / `promoRulesV2` | **全部未设置**(4/4 租户) | 同上 |
| `PromoRule` / `PromoShadowHit` / `RewardBudget` / `RewardGrant` | **均 0 行** | 同上 |
| ACTIVE 活动 | test1 租户 4 条(DEPOSIT/CASHBACK/MANUAL) | 同上 |
| 双库 schema 漂移 | 无(`migrate diff` 为空) | `prisma migrate diff` |
| 预算计数器漂移 | 无(Q3 四条活动 delta 全 0) | 对账 SQL 实跑 |

**推论一**:整条 L1/L2/L3 在生产上零启用。发放全部走 legacy 直调分支。
**推论二**:此前报告里「影子从今天起自然累积 7 天」的说法**是错的** —— `dispatchV2` 没开,`promo-shadow` 订阅者根本不跑;PromoRule 也是 0 行。不做「开 dispatchV2 → 跑迁移建规则 → 推 SHADOW」这三步,diff streak 永远停在 0。
**推论三**:所有 `mech:*` 预算(签到/返佣/VIP/里程碑)所依赖的 `rewardsV2` 分支同样未启用,**后台预算配置页当前是装饰性的**。

---

## 1. P0 — 切换前必须修

### P0-1 · 执行器把「锚生效」误判为「发不出来」,换一条规则再发一次 ✅已复现

`promoExecutor.ts:153` 的裸 `catch` 不区分错误种类。`BonusGrant @@unique(campaignId, sourceRef)` 抛出的 P2002 —— 也就是**锚正在起作用**的信号 —— 被当成「这条发不出来」,于是 fall-through 到 `sourceCampaignId` 不同的下一条规则再发一笔。

**实测**(`betting_test`,确定性、无需并发):切换前旧路径为 `ord-X` 发 C1 10000 分;翻开关后同一 orderId 重投 → 撞 C1 锚 → catch → 落到 C2 → 再发 4000 分。**同一笔 20000 充值累计发出 14000**,而账本 postings 和 = 0、两个预算各自计数、幂等表全部自洽 —— **没有任何自动信号会报警**。

第二条可达路径:规则 A 事务已提交但响应丢失 → continue 到 B → 两个幂等键、两把锚都拦不住。第三条:并发投递 × 预算边界(交错 A,亦已复现)。

> **对既有登记的更正**:`change-discipline.md` 里「fall-through 仅并发可达、不可确定性构造 → 接受风险」这条**本身是错的**,必须删除。交错 B 完全确定性。
>
> **对代码注释的更正**:`promoExecutor.ts` 自称「与旧路径 continue 的控制流一致」也是错的。`campaigns.ts:271-275` 是 `if P2002 return; throw e;` —— 旧路径失败即响、进 dispatch 重试、5 次后 `failed` 可见;L3 是失败即静默改发别的。

**修法**:`catch` 收窄到 `RewardBudgetError`;fall-through 前对 `(tenantId, userId, orderId)` 复检「是否已有任何 promo 发放」。根因是幂等粒度错配 —— 「一笔充值一个活动」这条不变量在新路径上**没有承载物**,应把键提到 `(exclusivityGroup, orderId)`。

### P0-2 · `triggerKind` 列与 spec 可漂移 → 每笔充值直发无打码现金 ✅已复现

`savePromoRuleSpec`(`promoRuleAdmin.ts:85-93`)写 spec 时**从不更新 `triggerKind` 列**;而 `activeRulesFor`(`promoRuleCache.ts:68`)按**列**筛选,zod 的「creditCash 禁绑事件触发」(`promoRules.ts:148-153`)只在 **spec 内容**为 event 时才触发。把一条 `triggerKind='EVENT'` 规则的 spec 改成 `trigger:{kind:'sweep'}` + `creditCash`,zod 放行、列不变 → 规则挂在充值事件上直发现金。

**实测**:20000 分充值 → `USER 账户余额 = 10000`,`BonusGrant 笔数 = 0`。**可直接提现的真金,零打码,`percentOf` 的 cap 只挡单笔不挡频次** —— 正是那段注释自己写明「特别要紧」的事。全程走合法服务层,四眼审批人看到 `trigger: sweep` 只会以为它周期跑批。

**修法**:`savePromoRuleSpec` 派生回写 `triggerKind`;`selectPromoRules` 入口断言 `spec.trigger.kind === 'event' && spec.trigger.event === ev.type`。两处都装,做成纵深。

### P0-3 · 切换后返现与手动发放彻底停发(五方独立确认)

`cashback.ts:193` 在 `promoRulesV2` 为真时 `return []` 让位给 L3;但 L3 **没有 sweep/invocation 执行体**:
- `promoRuleCache.ts:68` 硬过滤 `triggerKind:'EVENT'`
- `promoSweep.ts:37` 只扫 `status:'SHADOW'`,且有源码级断言禁其 import 任何发放原语
- `promoSubscribers` 只订 `deposit.credited`

更糟:`cutoverReadiness`(`promoCutover.ts:88`)**要求所有带 `sourceCampaignId` 的规则(含 CASHBACK/MANUAL 派生)进入 ACTIVE** 才放行 —— 切换的准入条件本身把这些规则推进「既不影子也不执行」的死区。

**后果**:切换当天起返现一分不发;`cashback-settle` job 的 summary 显示 `paid: 0`,与「本期无人亏损」无法区分;玩家 `/promotions` 仍渲染「预计返现 $X」 → **页面承诺、系统不发**。

**修法**:①给 `promo-sweep` 加 ACTIVE 分支 + 发放原语(同锚 `{periodKey}:{userId}`);或 ②`cutoverReadiness` 加第四道 gate:存在非 ENDED 的 SWEEP/INVOCATION 规则即拒绝切换。

> **退役判据必须按触发类型拆开**。充值送的「7 天零 diff」有传递性证明力(影子与执行器共用 `selectPromoRules`);返现没有 —— 那条链末端根本没有执行器,而且 sweep 影子与 `settleCashback` 之间有三处必然产生 diff 的口径分叉(预算 `break` vs `continue`、停用用户过滤、`riskBand` 硬闸)。返现今天要么永远红,要么靠零流量的空洞真理绿。

### P0-4 · 回退无幂等闸,重跑会抹掉两次回退之间旧路径发的钱

`rollbackPromoRulesV2`(`promoCutover.ts:204-207`)的 `data: { grantedCents: row.grantedCents }` 是 SET。切换侧有 `frozenAt` 行锁内幂等(`:134`),**回退侧一个判据都没有**:不判 `frozenAt`、不判开关、不判是否搬过。而 `operations.md:195` 主动鼓励「任何异常先回退再排查」——重跑是被鼓励的动作。

时序:cutover → L3 发 3000 → rollback#1(正确)→ 旧路径恢复发 4000 → rollback#2 → `Campaign.grantedCents` 被拍回 15000,**4000 静默蒸发**,硬顶凭空多出等额敞口。

现有 `e2e-promo-cutover.ts` ⑥ 只跑了**一次**回退,且用手工 update 伪造 L3 花费,这条路径完全没覆盖。

### P0-5 · legacy 返现的预算在单次结算内完全不生效

`settleCashback` 在循环外一次性 `findMany` 出活动行,循环里用 `c.grantedCents` 判预算,而 `payCashbackInTx` 只在**数据库**里 increment,**从不刷新内存里的 `c`**。于是 `:209` 的 `break` 对整轮循环里每个用户都读同一个陈旧快照。

场景:「周返现 10%,上限 $1,000」,某周 500 人各应返 $50 → 每人都读到 `grantedCents=0` 判「还有额度」→ **实发 $25,000,超预算 24 倍**。`payoutMode='CASH'` 是默认值,这笔钱直进可提现余额、无打码。

> 这是 **legacy 路径的既有缺陷,不是重构引入的**,且当前生产的那条 CASHBACK 活动 `budgetCents` 为 NULL(没设上限),所以**今天没有实际敞口**。但它会在运营第一次设预算的那天生效。
>
> 附带观察:生产那条 CASHBACK 活动是 `cashbackPercent=100`、无 `maxBonusCents`、无 `budgetCents` —— 配置本身值得复核。

---

## 2. P1 — 切换第一天就会撞上

| # | 缺陷 | 位置 | 后果 |
|---|---|---|---|
| P1-1 | **四眼审批死锁**:`approversRequired` 默认 2 且全仓无写入路径,加上审批人≠提交人 → 激活需 **3 个不同操作员**;平台侧被 `tenantOnly` 排除,C3b 平台审批分支顺延未做。生产 4 租户中 **3 个只有 1 个活跃操作员** | `promoApproval.ts:110-135`、`schema.prisma:1298` | 这些租户**永久无法激活任何规则**,报错只说「审批人数不足(0/2)」,不引导 |
| P1-2 | **规则无法激活/暂停**:后台 `ACTIONS` 表停在 2a(只有 DRAFT/SHADOW),后端已放行五条转移 | `PromoRulesClient.tsx:35-38` | 切换在产品面不可达;且 PAUSE(设计里的「≤10s 止血落点」)没有 UI 入口 |
| P1-3 | **旧营销页零感知**:`grep frozenAt src/app` 零结果;新建/上线/编辑/手动发放按钮全部无条件渲染 | `MarketingClient.tsx`、`api/admin/campaigns/*` | 切换后运营新建活动、点上线、改比例全部提示成功,**一分钱不发**;旁边还有个同叫「营销」的菜单,无任何文案区分 |
| P1-4 | **`grantManualBonus` 缺开关闸**(三条旧发放路径里唯一漏的);而 e2e 的源码守卫是**文件级**正则,一个函数有闸整个文件就算过 | `campaigns.ts:282-318`、`e2e-promo-cutover.ts:217-222` | 切换后手动发放仍走旧路径,同一额度记两处账本 → 单活动敞口翻倍;回退的 SET 写回还会把这笔抹掉 |
| P1-5 | **`perUser` 限领对无 `sourceCampaignId` 的规则完全失效**:`priorGrantCount` 硬编码为 0(schema 里 `RewardGrant @@index([tenantId,ruleId,userId,createdAt])` 的注释明写「L3:limits.perUser 计数」—— 索引建了,查询从来没写) | `promoExecutor.ts:99`、`promoShadow.ts:91` | ✅已复现:声明「每人终身 1 笔」的规则,3 笔充值发 3 次。**两侧共用同一段错误代码 → diff 报表永远零差异,影子 gate 天然发现不了** |
| P1-6 | **PAUSE 的失效通道一次性、事务外、不可重发**:`bumpPromoRulesVersion` 与状态写非同事务;规则快照**无绝对 TTL**;再点一次暂停被状态机拒(`PAUSED→PAUSED` 非法) | `promoRuleAdmin.ts:111-117`、`promoRuleCache.ts:62-78` | ✅已复现:bump 丢失 → 缓存永不过期 → 已暂停的规则继续发钱,且运营**没法再踩一脚刹车** |
| P1-7 | **切换与在途发放锁在不同层** → 脏搬运 | `promoCutover.ts:119-169` vs `campaigns.ts:185-189` | ✅已复现(调真实 cutover):切换瞬间在途的 10000 分记进 Campaign 但不记进 RewardBudget,L3 看不见的已花额度 = 在途总额 |
| P1-8 | **切换会覆盖运营预配的规则额度**:`upsert` 的 update 同时写 `budgetCents` | `promoCutover.ts:148` | runbook 第 5 步要求切换前配好 rule 档预算(fail-closed 不配就全停),切换却把它覆盖成活动的值 —— 生产活动 `budgetCents` 全是 NULL → 覆盖后变「显式无限额」,硬顶消失且无信号 |
| P1-9 | **执行器吞掉一切异常 → 投递行标 done**:DB 抖动与「预算不足」同等对待;`summary` 是 handler 里的局部对象,**用完即弃** | `promoExecutor.ts:153`、`promoSubscribers.ts:166-167` | 该发不发、零重试、零信号;`budgetUnconfigured`/`rejected`/`deduped` 全部落在被丢弃的对象上(对比 sweep 和 dispatch 的 summary 都进 job summary) |
| P1-10 | **backfill 会把切换前所有已付充值重新喂给执行器**:runbook 的标准步骤是 register → `backfillSubscriberFrom` → 停旧直调 | `promoBackfill.ts:215-231` | 每条历史 `deposit.credited` 都精确落进 P0-1 的路径 → **确定性批量双发**(不是竞态) |
| P1-11 | **切换/回退无操作入口、零审计**:两个函数在 `src/` 零调用方,函数体内无 `writeAudit` | `promoCutover.ts` 全文 | 运营看到「切换条件已满足」却找不到按钮;止血要开发登生产机跑 node;冻结活动+搬预算+翻开关三件资金操作零留痕,事后无法证明也无法修正漂移 |
| P1-12 | **DSL `condition.value` 缺 `.int()`** → 非整数抛 `RangeError`,抛出点在 try 之外 | `promoRules.ts:70`、`promoRuleEval.ts:104` | ✅已复现:`value:10.5` 通过 zod、通过四眼 → 该租户**每条充值事件都在遍历前抛错** → 所有规则一起停发 |
| P1-13 | **六条 legacy 分支零预算 + `rewardsV2` 无任何生产写入路径** | `checkin.ts:132`、`vipRewards.ts:81/109`、`referrals.ts:116/274/289` | 后台「发放预算」页可以给 `mech:*` 设额度,但那些分支一行预算代码都没有,页面也不提示开关未启用 → 运营以为设了上限,实际零上限。生产已有 12 笔 `vip_levelUp`(27800 分)不受任何预算约束 |
| P1-14 | **dispatch 无行认领**:`deliverRow` 不锁行、标 done 无 CAS、`dispatchImmediate` 不受 `scheduler.claim()` 保护 | `promoDispatch.ts:87-121` | 同一 `(eventId, subscriber)` 可被并发消费 —— 这是 P0-1 交错 A 的生产触发器,且 `checkBudget` 的行锁会让「预算快用完」与「handler 变慢」两个条件同源同时到达 |

---

## 3. P2 — 中期债(择要)

- **`exclusivityGroup` / `mode` 是死列**:迁移写入、后台展示齐全,引擎零读取;`selectPromoRules` 的入参类型里根本没有这两个字段,信息在进选择器之前就丢了。今天迁移产物同组所以恰好等价,一旦出现应叠加的两组规则就是静默少发。
- **`limits.dedupeBy` 零消费方**:zod 有、迁移在用(`user+window`)、executor 硬编码 `orderId`。作者以为「每人每周期一次」,实际「每单一次」;与 P1-5 叠加则完全没有频次约束。
- **`rejectApproval` 可清空 ACTIVE 规则的四眼留痕,而发放路径从不复检审批**:`promoApproval.ts` 文件头声称的「纵深那道闸」只装在状态转移上,不在发放路径上 —— 它起不到自己声明的作用。✅已复现:清空后仍发出 1 笔。
- **重投 × 改版**:幂等键不含 version 正确防住了「发过→改版→重投」,但对**从未发过**的旧事件无能为力 —— 深回填会让它按**当前**版本的 spec 发钱,窗口判定却用当时的 asOf。
- **`campaignRoi` 的分桶没有生效**(自查发现):`GROUP BY g."campaignId", c.name, c.trigger, c.status` 在 campaignId 为 NULL 时四列全 NULL → 所有无活动发放**塌成一行**,`BOOL_OR` 只是给这一行贴个标签。C6 的注释声称「按 sourceType 分开两个桶」,**SQL 并没有做这件事**。修法:`GROUP BY` 加 `(g."sourceType" = 'promo')`。
- **玩家侧参与计数口径与执行器不一致**:玩家页数 `RewardGrant.ruleId`,执行器数 `BonusGrant.campaignId` → 半年前领过首充礼的老玩家看到「可参与」,充值后一分钱没有。**引诱充值后落空**,比不显示更糟。
- **后台「发放记录」仍回落「里程碑奖励」**:C6 只修了玩家侧的同一处取名,后台侧没修。
- **`journalMeta.promoRule` 写了但零读点**:玩家账变明细永远不带规则名,多规则并行时玩家与客服都无法分辨来源。
- **scope 档删行 = 计数归零 + 硬顶消失**(与 rule 档 fail-closed 语义相反):upsert 会静默重建一行 `{budgetCents:null, grantedCents:本笔}`。
- **`rewards-backfill.ts` 不写 `budgetKind/budgetKey`** → 回填行进不了对账的事实侧,后来人写第二版对账必踩。
- **`ledger.ts:recordDeposit` 是零调用点的死函数**:会入账但不建 `DepositOrder`、不发事件 → 未来任何复用都会得到一条奖励静默不发、补漏也补不回的路径。
- **PP 退款 / 彩票撤单冲正不回冲已计提返水**(新旧路径对称,非回归,但事件面无表达能力)。

---

## 4. P3 — 文档与呈现

- `product-architecture.md:19` 仍写 `/promotions`「内容为占位空态」,与 C6 直接冲突;§D 表 12 行玩法零行提及 L3 引擎与三个开关。按项目规定这是「功能状态唯一来源」,新人/新会话按序读会被误导。
- `PromoRulesClient.tsx:186-196` 的横幅还写着「这里的规则不会发出任何奖金」,而同一文件就渲染着审批按钮 —— 唯一在发钱的页面,顶部加粗告诉运营它不发钱。
- `/admin/promo-rules` 菜单缺图标(`AdminShell.tsx` 的 `ICONS` 无此键),侧栏收起时是个点不准的空位。
- **两个源文件含裸 NUL 字节**(`promoDiff.ts:121`、`vipView.ts`),`file(1)` 判为 data、grep 按二进制跳过 → `grep -rn "anchorKey" src/` 返回空而该符号在文件里被用 3 次。**所有基于 grep 的审计对这两个文件是空洞的**。改成 ` ` 转义即可,行为不变。
- **负向源码守卫缺「扫到目标」前置断言**:`e2e-promo-shadow.ts:291` 只 readdir 顶层 `src/lib/*.ts`,目录一重组就空洞通过(与 C2 修过的 `noEvidence` 同一缺陷类);`promoRule.delete` 守卫漏 raw SQL 形态。
- **`PromoShadowHit` 索引与 diff 查询谓词不匹配**:`@@index([tenantId, ruleId, occurredAt])` 中间夹 `ruleId`,而报表按 `(tenantId, occurredAt 窗口)` 取行 → 只能用 tenantId 前缀再过滤;而 runbook 又建议影子长期保留(无界增长表)。加 `@@index([tenantId, occurredAt])`,并就「容量要删 vs 对账要留」做一次显式留存决定。

---

## 5. 交付物:预算对账 SQL

`RewardBudget.grantedCents` / `Campaign.grantedCents` 是**增量计数器**,事实在 `RewardGrant`/`BonusGrant` 里。这是账本「postings 恒等 0」之外的**第二类不变量**,此前无任何巡检。对账 SQL 已产出(Q1 scope 档 / Q2 rule 档 / Q3 campaign 档 + Q4–Q8 结构性哨兵),在 `betting_test` 上用 4 组合成漂移夹具验证全部命中且 delta 精确,在 `betting` 上实跑**当前零漂移**。

已知口径边界:Q2 的基线依赖来源 Campaign 当前值,而回退会 SET 改写它 → **一旦回退过,基线永久不可重建**(这本身就是 P1-11 的一个后果)。装成定期 job 前应先补切换审计。

---

## 6. 修复顺序建议

1. **P0-1**(catch 收窄 + 组级幂等复检)—— 同时消掉 P0-1 两种交错与 P1-7 的二次伤害
2. **P0-2**(派生回写 `triggerKind` + selectPromoRules 入口断言,两处纵深)
3. **P0-3**(sweep/invocation 执行体,或 readiness 第四道 gate)
4. **P0-4 / P1-8**(回退加幂等闸;搬运不覆盖已配额度)
5. **P1-5 / P2-dedupeBy**(`priorGrantCount` 改从 `RewardGrant` 数,索引已在;消费 `dedupeBy`)
6. **P1-6**(bump 进同事务 + 快照绝对 TTL 兜底)
7. **P1-1 / P1-2 / P1-11**(四眼可配 + 激活/暂停按钮 + 切换入口与审计)—— 这三条不修,切换在产品面走不通
8. **P1-3 / P1-4**(旧营销页转只读 + `grantManualBonus` 补闸,守卫改函数级)
9. 其余按表推进

---

## 7. 方法论记录

- **两条 P0 都不是"想出来"的,是跑出来的**。P0-1 与 P0-2 各有一个确定性复现脚本;没有复现之前,两者读代码都像"理论上可能"。
- **共用代码的等价性是双刃的**:P1-5 的 `priorGrantCount` bug 同时存在于影子与执行器,于是 diff 报表永远零差异。「影子零 diff」这条判据**对两侧共用的错误天然免疫** —— 这个盲区应写进 runbook。
- **守卫自己会骗人**,本轮出现三次:e2e 的源码守卫是文件级正则(P1-4 因此没被抓到)、负向守卫可空洞通过、grep 因 NUL 字节静默跳过两个文件。
- **自我登记的"接受风险"要复核**:`change-discipline.md` 里那条「fall-through 不可确定性构造」是错的,它把一条 P0 挡在了视野之外。
- **注释断言与代码不符**出现两次,都在我自己写的代码里:`promoExecutor` 声称「与旧路径控制流一致」、`campaignRoi` 声称「按 sourceType 分两桶」。两处都是**注释描述了一个代码没有的性质**。
