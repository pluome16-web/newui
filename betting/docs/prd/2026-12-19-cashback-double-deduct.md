# PRD · 亏损返现「同一笔奖金扣两次」修复

> **状态:PO 2026-12-19 已批(修法 A;台账 D-688)。** 原状态行:待 PO 审。 本份是 X1 第一段的产出(复现 + 方案),**一行产品代码都还没改**;PO 批准后由指挥官另派第二段实现。
> 交付状态以后只看 `docs/product-architecture.md` / `docs/CHANGELOG.md`,本 PRD 定稿即冻结。

**玩家少拿了什么**:上一期从任何一条「周期结算类」活动领到**现金**的玩家(亏损返现、救援金、累计存款阶梯的现金档都算),
这笔现金在**下一期**算净亏时被扣了两次,于是下一期按净亏算的返现 / 救援金**少发**:少发额 ≈ 该活动的返现比例 × 上期领到的现金额;
多扣的那一份若把净亏压到 0 或门槛以下,玩家这一期**整笔拿不到**。系统不报错,账本也是平的。
**什么时候开始**:2026-09-18 净亏口径加入「扣掉同期已发活动奖金」那天起(`docs/changelog/2026-09-14--09-21.md:885`)。
**大概多少**:本份不连生产、不编数;算法是「把每一笔周期结算现金按它所在的那一期汇总」,只读 SQL 见 §6.2,要不要补、从哪天起补是 PO 的选择题(§-1 第 6 问)。

## 元信息
- 编号/日期:X1 · 2026-12-19(台账 D-686)
- 提出人 / 负责人:P4b 摸底读出(`docs/campaigns/2026-12-19-new-ui-v2/rewards-credit-map-P4b.md` §6 第 3 条)· PO 2026-12-19 定「先复现再修」/ 实现待第二段派单
- 定稿日期:2026-12-19(PO 在指挥官会话选择题里批准,D-688)
- **推翻**:无旧 PRD 结论被推翻。`2026-09-18-promo-p0-coverage` §3.4 的本意「同期已发且未作废的活动奖金扣**一次**」不变,本份修的是实现偏离了它。
  但有两处**文字断言是错的**,第二段同批改:`docs/flows.md:779-780`「现金与锁定分两条查、互不重叠」· `test/netLossDeduction.test.ts:60-64` ④′ 的同一句注释。
  不需要在 `2026-09-18-promo-p0-coverage.md` 加指针(它没写「互不重叠」);第二段在 flows.md 那句旁边指回本份。
- 关联模块:营销引擎周期结算(`promoGrantCore` / `promoSweepExecutor`)· 净亏聚合(`cashback.netLossByUser`)· 发放原语(`rewards.ts`)

## -1. 开工前六问(第二段开工前要 PO 答)

本份的复现、根因、修法比较都不依赖这些答案,已先做完。

| # | 问什么 | 选项 · **推荐** | PO 的答复 |
|---|---|---|---|
| 1 | **范围**:同一组重叠行还让「活动数据下钻 / 活动 ROI 报表」把同一笔现金返现在锁定侧和现金侧各算一次(实测:发 3500,报表花费显示 7000,`verify/X1/repro.md` §5)。同批修吗? | A 同批修 · **B(推荐)本单只修净亏(真金),报表另开一张 B 档单** —— 报表不动钱,混进来会把一张真金单的验收面扩到两个报表页 · C 不修 || **B:另开 B 档单**(PO 2026-12-19) |
| 2 | **归属** | 不适用:不新增页面、配置项、菜单 | — |
| 3 | **口径**:修完后「同一笔活动现金在下一期净亏里扣几次」 | **扣一次**(推荐;这是 09-18 §3.4 已定口径的本意,本份不改口径) || **扣一次**(随修法 A 批准) |
| 4 | **与既有冲突**:占位 `BonusGrant` 当初是为「新旧两条结算路径互相挡重发」写的(#231)。修法会不会削弱它? | **推荐修法 A 不动写入侧,锚照旧** —— 见 §3.2;修法 D(停写占位行)才会碰它 || **修法 A,写入侧不动**(PO 2026-12-19 批修法 A) |
| 5 | **真金**:修好后,正在跑的返现下一期金额会**变大**(回到应得的数) | A **上线即生效,不设开关**(推荐;与 09-18 口径上线同一做法,少发是缺陷不是口径)· B 加开关灰度 || **A:上线即生效,不设开关**(PO 2026-12-19) |
| 6 | **存量**:已经少发的钱补不补、从哪天算起 | 见 §6.3 的两道选择题 || **先在生产只读跑 §6.2 ① 看量级再定补不补;起算 2026-09-18**(PO 2026-12-19,§6.3 两道均选推荐) |

## 0. 关联与复用

| 已有模块 / 规则 | 关系 | 说明 |
|---|---|---|
| `cashback.netLossByUser`(`src/lib/cashback.ts:59`)| 改(推荐修法)| 净亏唯一实现;只改 ②b 那条查询的 where,**不新建第二个净亏函数** |
| `netLossSpec.netLossAfterDeductions`(`src/lib/netLossSpec.ts:50`)| 复用,不动 | 纯减法;问题不在这里 |
| `promoGrantCore.grantSweepAward` 现金档占位行(`src/lib/promoGrantCore.ts:170-180`)| 不动(推荐修法)| 它仍承担组级幂等预检(`:110`)与活动按规则归属 |
| `test/netLossDeduction.test.ts` · `scripts/e2e-promo-basis-scope.ts` ⑤ | 扩展 | 源码守卫改一条、真库 E2E 加一组「经真实发放入口」的行 |
| `docs/flows.md` §净亏的扣减项 | 改一句 | 见 §5 |

## 1. 背景与问题

**问题与复现证据**(全文 `docs/campaigns/2026-12-19-new-ui-v2/verify/X1/repro.md`):一次性私有库上,同一租户同一玩家,经真实发放入口 `runSweepExecutorForTenant` 各发一期:

| | 发了多少 | 下一期净亏被扣多少(`netLossByUser` 返回值反推) | 活动现金项(SQL) | 活动锁定项(SQL) |
|---|---|---|---|---|
| 对照组 · 锁定奖金 10% | 5000 | **5000(1 倍)** | +0 | +5000 |
| 实验组 · 现金 7% | 3500 | **7000(2 倍)** | +3500 | +3500 |

两遍结果逐项相同;同期重跑执行器零新增、扣减不变。把执行器拨到下一期真结算:实发 6160,只扣一次时应发 6405,**少 245 = 7% × 3500**。

**根因**:周期结算类活动的现金档在同一事务里写了两行 ——
`RewardGrant`(`creditCash.grant`,`ruleId` 非空;`src/lib/promoGrantCore.ts:150`)和占位 `BonusGrant`(`COMPLETED`,`ruleId` 非空,`sourceType='cashback'`;`:170-180`)。
净亏的两项扣减 ②a(`src/lib/cashback.ts:79-84`,取 `creditCash.grant`)与 ②b(`:85-91`,取 `ruleId` 非空且 `ACTIVE/COMPLETED` 的 `BonusGrant`)**各命中一行**。
`docs/flows.md:779-780` 的「互不重叠」只推理了锁定档(它的 `RewardGrant` 是 `grantLockedBonus`,不进 ②a),没覆盖现金档的占位行。

**为什么三层守卫都没抓到**:源码守卫 ④′(`test/netLossDeduction.test.ts:60-64`)只断言 ②a 取 `creditCash`;真库 E2E ⑤(`scripts/e2e-promo-basis-scope.ts:115-118`)的奖金行是手造的 `sourceType:'promo'`,**没有一行来自真实发放入口**,所以占位行从未进过夹具;
占位行是 2026-07-23(#231)加的,扣减是 2026-09-18 加的,两次改动各自单看都对。

**数同类**(全表见 repro.md §3):全仓 `BonusGrant` 写入点只有 `rewards.ts:263`(锁定原语)与 `promoGrantCore.ts:170`(占位行);**重叠的只有后者一处**,但它覆盖所有周期结算类现金奖励(亏损返现、救援金、累计存款阶梯)。充值 / 投注 / 手动发放三条路的现金档不写 `BonusGrant`,不重叠。

## 2. 目标与非目标
- 目标(可衡量):经真实发放入口发出的一笔周期结算现金,在下一期 `netLossByUser` 里**只被扣一次**;锁定奖金档仍扣一次;人工调额 / 作废奖金仍不扣。
- **非目标**:不改净亏口径本身(扣什么、按哪个窗口);不改占位行的写入(推荐修法下);不修活动 ROI 报表的重复计(§-1 第 1 问,推荐另开);不在本单补发存量(§6.3 由 PO 定,补发若做是另一张运营单)。

## 3. 功能与规则

### 3.1 修法候选

| | 改哪 | 好处 | 坏处 | 改了之后哪些既有守卫 / E2E 会变 |
|---|---|---|---|---|
| **A(推荐)② b 排除占位行** | `cashback.ts:89` 的 where 加「`sourceType` 为空**或**不等于 `'cashback'`」 | 一处改动;**对已经写进库的占位行同样生效**,修好当天所有尚未结算的周期立即正确;写入侧与 #231 的锚一行不动;五个消费方吃同一个函数,同时修好 | 用 `sourceType='cashback'` 当标记:以后若有人用这个 `sourceType` 发**真的**锁定奖金,会被漏扣(玩家多拿)。靠一条源码守卫钉住(§4) | `test/netLossDeduction.test.ts` ④ 的区段正则仍通过;④′ 注释与断言要改写(加「排除占位行且对空值安全」);`scripts/e2e-promo-basis-scope.ts` ⑤ 手算值不变(它的行是 `sourceType:'promo'`)、要**新增**一组经真实入口的行 |
| B ②a 与 ②b 按发放键去重 | ②b 排除「存在 `idempotencyKey = 'promo:'‖ruleId‖':'‖sourceRef` 的 `creditCash.grant` 行」的 `BonusGrant` | 不依赖字符串标记,语义最准 | Prisma `groupBy` 做不了这个关联,要改原生 SQL(过 `rawSqlTenantGuard`)或两步查询;玩家活动页每开一次多一次关联;`netLossDeduction` 一组按 `prisma.bonusGrant.groupBy(` 切区段的源码守卫整组要重写 | ③④④′⑤ 区段正则全部要改;E2E ⑤ 同 A |
| C 占位行改用不被 ②b 命中的状态 | 新增 `BonusGrantStatus` 枚举值(如 `ANCHOR`)或把占位行 `ruleId` 置空 | 读侧不用认标记 | **新增枚举 = 改 schema**(双库 push、`data-model.md`);所有按 `status` 统计 `BonusGrant` 的地方(`promoGrantSql.ts` `LOCKED_GRANT_AGG`、`profileMetrics.ts:116-121`、玩家奖金钱包)都要逐个判;**存量占位行要回刷**,否则修好前写的行继续多扣;`ruleId` 置空则活动 ROI 归不到规则(`promoGrantCore.ts:172-175` 注释) | `e2e-promo-siblings.ts:199` 锚形态断言、`e2e-promo-sweep-executor` ③;再加 schema 相关守卫 |
| D 停写占位行 | 删 `promoGrantCore.ts:170-180` | 旧结算路径已删(`scheduler.ts:276`),锚的「挡旧路径重发」那一半已无对象;顺带消掉 ROI 重复计 | **不修存量**(已写的行在其所在周期照旧多扣,仍需 A);改的是发钱路径的幂等面,要重证「同一期不重发」只靠 `RewardGrant` 唯一键;`e2e-promo-siblings.ts:186-199` 明确钉着「锚必须在写」 | `e2e-promo-siblings` ⑤ 要改断言方向;`promoSweepExecutor.ts:28-38` 文件头叙述要改 |

### 3.2 推荐:A

理由:真金单先求「改一处、当天全对、不碰发钱路径」。A 只动读侧一个 where,修好当天所有未结算周期立刻正确(B 同样,但代价是原生 SQL + 整组守卫重写);C、D 都动写入侧,且都**不能单独**修好已经写进库的行。
D 是否值得做(顺带修 ROI)与第 1 问一起留给 PO,不进本单。

**写法上的一个坑**(第二段照写):`BonusGrant.sourceType` 可为空,Prisma 的 `{ not: 'cashback' }` 生成 `<> 'cashback'`,**会把 `sourceType` 为空的行也排除**(那些是真奖金,该扣)。
必须写成 `OR: [{ sourceType: null }, { sourceType: { not: 'cashback' } }]`(或等价写法),守卫要断言这一点。

### 3.3 四格

- **幂等**:不适用 —— 改的是只读聚合,不写任何行;发放路径的两层幂等(`promoGrantCore.ts:110` 组级预检 + `RewardGrant` 唯一键)不动。
- **运营入口**:不适用 —— 不新增能力或配置。
- **失败信号**:修之前这是「看起来正常但少发钱」的路径(零报错、账本平);修之后用 §4 的真库 E2E 钉住。运营侧没有新信号要加:少发不会再发生,而存量用 §6.2 的 SQL 一次性看。
- **消费方**:不新增配置项。被改函数的 5 个消费方见 §5「行为变化」。

## 4. 验收标准

- [ ] 正常路径:经 `runSweepExecutorForTenant` 发一期现金(实验组),下一期 `netLossByUser` 反推扣减 **= 发放额(1 倍)**;同租户同玩家锁定奖金档(对照组)仍 = 1 倍
- [ ] 边界:`sourceType` 为空、`ruleId` 非空、`ACTIVE` 的锁定奖金**仍被扣**(防 §3.2 那个坑)
- [ ] 边界:人工调额(`ruleId` 为空)、已作废(`EXPIRED/CANCELLED`)仍不扣(既有 ⑤ 不退化)
- [ ] 下一期真结算:实验组下一期实发 = 「只扣一次」算出的金额
- [ ] 隔离:不适用新增面 —— 改动在既有 where 内,租户作用域条件不动(既有 `tenantScopeGuard` 照扫)
- [ ] 资金:不写账本;既有 E2E 的「账本和 = 0」不退化
- [ ] 权限:不适用(不新增入口)

## 4.5 新增机制清单

无。推荐修法只改一条既有查询的条件;不加开关、表、状态。

## 5. 影响模块 / 改动点

- [ ] 数据模型:不改(推荐修法)
- [ ] 服务 `src/lib/cashback.ts:85-91`:②b where 加空值安全的「排除 `sourceType='cashback'`」;上方注释写明为什么、以及它与 `promoGrantCore.ts:170` 是一对(改一侧要看另一侧)
- [ ] `src/lib/promoGrantCore.ts:159-168` 注释补一句「这一行被净亏 ②b 排除,见 cashback.ts」(只改注释)
- [ ] 接口 / 后台 UI / 玩家 UI / 权限 / 导航:不改
- [ ] 守卫 `test/netLossDeduction.test.ts` ④′:改写注释;断言 ②b 区段含对 `cashback` 的排除且含 `sourceType: null` 分支;**新增**一条:全仓 `grantLockedBonus(` 调用点不得传 `sourceType: 'cashback'`(钉住 A 的标记前提)
- [ ] E2E:`scripts/e2e-promo-basis-scope.ts` ⑤ 后加一组(或新文件 `scripts/e2e-cashback-single-deduct.ts`,登记 `scripts/dbScriptScopes.ts`),做法照 X1 复现脚本:对照 + 实验 + 下一期真结算
- [ ] 文档:`docs/flows.md:779-780` 改为「现金与锁定分两条查。锁定档的 `RewardGrant` 是 `grantLockedBonus`,不进现金那条;周期结算现金档另写的占位 `BonusGrant`(`sourceType='cashback'`)在锁定那条里被排除 —— 否则同一笔现金扣两次(X1,本 PRD)」;`docs/flows.md:785` 的消费方清单按 repro.md §4 校正(补「玩家申请制报价」,人群门槛与救援金是同一执行器);`docs/CHANGELOG.md` 一条(写明「下一期返现会变大,回到应得」)
- [ ] 玩家可见口径:`docs/knowledge-base-player.md` **不用改**(规则本来就是扣一次);`/promotions` 预估数会变大,第二段实机看一眼

**行为变化(五个消费方)**:修好后,上一期领过周期结算现金的玩家 ——
周期结算真发(亏损返现 / 救援金)金额变大或重新够格(**真金**)· 申请制报价变大(**真金**)· 后台试算、玩家活动页预估变大(展示)· 今日输赢榜上他的「净赢」变小(展示)。

## 6. 数据 / 存量

### 6.1 合规与隐私
不涉及新的敏感数据;SQL 只读,输出按租户 / 期次汇总,不列玩家明细(§6.2 第二条用于逐人重算,只在运营补发单里用)。

### 6.2 存量只读 SQL 草稿(**未在生产执行**;已在 X1 私有库上跑通语法并命中复现行)

① 被多扣的金额,按租户 + 被扣的那一期(租户本地自然周):

```sql
WITH dup AS (
  SELECT g."tenantId", g."userId", g."amountCents",
         g."createdAt" + (COALESCE(NULLIF(t.config->>'timezone', '')::int, 480) * INTERVAL '1 minute') AS local_at
  FROM "BonusGrant" g
  JOIN "Tenant" t ON t.id = g."tenantId"
  JOIN "RewardGrant" r
    ON r."tenantId" = g."tenantId" AND r."userId" = g."userId" AND r."ruleId" = g."ruleId"
   AND r.primitive = 'creditCash.grant' AND r.currency = g.currency
   AND r."idempotencyKey" = 'promo:' || g."ruleId" || ':' || g."sourceRef"
  WHERE g."sourceType" = 'cashback' AND g.status = 'COMPLETED'
    AND g."ruleId" IS NOT NULL AND g.currency = 'USD'
    AND g."createdAt" >= TIMESTAMP '2026-09-18 00:00:00'   -- 起算点,按 §6.3 第 2 问的答案改(UTC)
)
SELECT "tenantId",
       to_char(date_trunc('week', local_at), 'YYYY-MM-DD') AS deducted_week_monday_local,
       COUNT(*)::int AS rows, COUNT(DISTINCT "userId")::int AS players,
       SUM("amountCents")::bigint AS double_deducted_cents
FROM dup GROUP BY 1, 2 ORDER BY 1, 2;
```

这是「**净亏被多扣**了多少」,不是「**少发**了多少」:少发额还取决于那一期有哪些按净亏圈人的活动、各自的比例 / 封顶 / 门槛。
② 逐人对出那一期按净亏结算的实发记录(周活动示例;日 / 月活动换 `date_trunc` 粒度与期次键格式):

```sql
WITH dup AS ( /* 同 ① 的 dup,另取 date_trunc('week', local_at) AS wk_local */ ),
loss_rules AS (
  SELECT id, "tenantId", spec->'trigger'->>'period' AS period,
         spec->'actions'->0->'amount' AS amount_spec, spec->'trigger'->>'minBasisCents' AS min_basis
  FROM "PromoRule" WHERE "triggerKind" = 'SWEEP' AND spec->'trigger'->>'population' = 'netLoss'
)
SELECT d."tenantId", d."userId", to_char(d.wk_local, 'YYYY-MM-DD') AS wk, d."amountCents" AS dup_cents,
       lr.id AS loss_rule, lr.amount_spec, lr.min_basis,
       nx."amountCents" AS paid_cents, nx."sourceMeta"->'eventInput'->>'basisCents' AS paid_basis
FROM dup d
JOIN loss_rules lr ON lr."tenantId" = d."tenantId" AND lr.period = 'WEEKLY'
LEFT JOIN "RewardGrant" nx
  ON nx."tenantId" = d."tenantId" AND nx."userId" = d."userId" AND nx."ruleId" = lr.id
 AND nx."sourceMeta"->>'periodKey' = 'W:' || to_char(d.wk_local, 'YYYY-MM-DD') || '~' || to_char(d.wk_local + INTERVAL '6 day', 'YYYY-MM-DD')
ORDER BY 1, 2, 3;
```

逐人少发额 = 用 `paid_basis + dup_cents` 按 `amount_spec`(比例、封顶)重算 − `paid_cents`;`paid_cents` 为空而 `paid_basis + dup_cents` 够门槛的,是**整笔漏发**。
已知粗糙处:同一期若有多笔占位行或多条净亏活动,要按人 + 期次先求和再重算;正在等人工审核的申请单不在 `RewardGrant` 里。

### 6.3 要 PO 定的两道选择题

**第 1 道 · 已少发的存量补不补**
- A 补:按 §6.2 ② 逐人重算差额,运营用「人工调额」补发(它不带 `ruleId`,不会再被下一期净亏扣)
- B 不补:只修未来
- **C(推荐)先在生产只读跑 §6.2 ①,看总量与涉及人数再在 A / B 之间选** —— 现在没有任何量级数据,任何一边都是猜
- 不定的后果:第二段照样能修未来;只是已少发的那部分一直挂着

**第 2 道 · 从哪天算起**
- **A(推荐)2026-09-18**:净亏扣减口径的 CHANGELOG 日期(`docs/changelog/2026-09-14--09-21.md:885`),缺陷从这天才可能发生;生产实际发布日若晚于它,SQL 自然查不到更早的行,不会多算
- B 生产实际发布那一刻(要运维给时间)
- C 只补最近 N 期

## 7. 风险与回滚
- 风险:修好当天正在跑的返现金额**变大**(回到应得)—— 预算吃紧的活动可能更早撞到预算闸(fail-closed,有计数 `rejected`)。CHANGELOG 要写明。
- 风险:A 的标记前提(§3.1)由新守卫钉住。
- 回滚:一行 where,还原即回滚;无 schema、无数据迁移。

## 8. 测试要点(回归计划)

- **钉住「同一笔只扣一次」的那条**:真库 E2E(§5),经 `runSweepExecutorForTenant` 发放,对照组锁定 10% / 实验组现金 7%,断言实验组扣减 = 发放额、对照组扣减 = 发放额、下一期真结算实发 = 只扣一次的金额。扣减从 `netLossByUser` 返回值反推,不在测试里自己算 ②a / ②b。
- **证伪设计**(第二段逐条做,每条都要红且错误文案点名):
  1. 还原 `cashback.ts` 的修复 → E2E 红在「实验组被扣 2 倍」;
  2. 修复写成 `{ not: 'cashback' }`(漏空值分支)→ 边界用例「`sourceType` 为空的锁定奖金仍被扣」红;
  3. 修复写成排除所有 `COMPLETED` → 对照组之外再加一笔已打完码的锁定奖金用例红(那笔应扣);
  4. 在某个 `grantLockedBonus(` 调用点改传 `sourceType: 'cashback'` → 新源码守卫红。
- 单测:`test/netLossDeduction.test.ts` ④′ 改写 + 新增一条(§5)。三绿照常。

## 9. 定稿前自查
- [x] **正确性/资损**:修法只读;失败 / 重试路径不变;实测重试不改变扣减(repro.md §2)。
- [x] **与既有模块重叠/冲突**:不造第二个净亏函数;不动发放锚(#231)。
- [x] **改动点连带完整**:§5 每层已对着 `c6f1ecd` 的代码核过行号。
- [x] **边界/失败/权限/隔离**:空值坑写进 §3.2 与证伪 2;不新增入口。

## 10. 接受的风险

| 提出的问题 | 为什么不解决 | 什么条件下回来处理 |
|---|---|---|
| 活动 ROI 报表 / 下钻对周期结算现金重复计 | 不动钱;范围题已给 PO(§-1 第 1 问,推荐另开) | PO 选 A 则并入本单第二段 |
| 修法 A 依赖 `sourceType='cashback'` 标记 | 新守卫钉住唯一会破坏它的写法 | 若以后真有活动要用 `cashback` 发锁定奖金,改走修法 B |
| 旧结算路径当年写的历史占位行是否带 `ruleId` | 不连生产,无法核;它们只影响 2026-09-18 之前的周期,当时还不扣 | §6.2 ① 在生产跑时顺带看 `createdAt` 最早的那批 |

## 附:`/prd-review` 自审结论(第一轮,13 条)

> 本会话没有可派子代理的工具,按 SKILL.md「同一会话里判是安全的」在本会话内逐条判。

| # | 判定 | 理由 / 证据 |
|---|---|---|
| 1 范围 | 通过 | 已写成选择题(§-1 第 1 问),附实测证据 |
| 2 归属 | 不适用 | 不新增页面 / 配置项 / 菜单 |
| 3 口径 | 通过 | 「扣一次」= 09-18 §3.4 已定口径,§-1 第 3 问写明不改口径 |
| 4 与既有冲突 | 通过 | #231 的锚:推荐修法不动写入侧(§3.2),冲突仅在 C / D 写明 |
| 5 真金 | 通过 | 上线即生效、无开关,作为选择题列出(§-1 第 5 问) |
| 6 存量 | 通过 | 两道选择题 + 只读 SQL(§6.2–6.3),未替 PO 定 |
| 7 幂等 | 不适用 | 只读聚合,不写行(§3.3) |
| 8 运营入口 | 不适用 | 无新能力 |
| 9 失败信号 | 通过 | §3.3 写明修前是「看起来正常但少发」、修后由 E2E 钉 |
| 10 消费方 | 不适用 | 无新配置项;被改函数的 5 个消费方在 §5 |
| 11 内部自洽 | 通过 | 推荐项在 §3.1 / §3.2 / §5 / §8 / §10 均为 A;「五个消费方」在 §3.3 / §5 与 repro.md §4 同一份;起算日 §开头 / §6.2 / §6.3 同为 2026-09-18 |
| 12 外部留痕 | 通过 | 元信息「推翻」写明无旧 PRD 被推翻、两处错误文字断言由第二段同批改,flows.md 指回本份 |
| 13 必要性 | 通过 | §4.5 无新增机制;§5 改动点亦无新增机制 |

可开工
