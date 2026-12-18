# 技术方案 · 营销体系重构(PRD `2026-07-19-promo-engine.md`)

> **交付状态**:本技术方案对应的营销引擎已于 2026-07-24 全量交付并单轨化收官;本文定稿冻结,状态见 `product-architecture.md` / `CHANGELOG.md`。

> 三份文档分工:**PRD = 做什么**(冻结)· **plan = 何时做** · **本方案 = 怎么写代码**。
> **v2(经实现层对抗审查重写)**:修 7 条 P0 —— ①P2002 不可作控制流 ②单事务多笔连坐 ③CAPTURE_REDACT 按列名剥离(嵌套路径是空操作)④seq 游标不成立 ⑤共享计数器多规则互吃 ⑥默认 exclusive 退化为 no-op ⑦4 个模型未定义。行号已重核。

## 0. 三条不可违反的实现铁律(本仓库已付过代价)

1. **禁止把 P2002 当控制流**。`ledger.ts:29-31` 注释:事务内唯一冲突会被 Postgres ABORT,"poisoning the whole enclosing business tx";`vipRewards.ts:36-40` 为此在事务外预查。而 L2 是至少一次投递,**重复插入是常态路径**。→ 幂等闸一律用 `createMany({skipDuplicates:true})` 判 `count===0` 或 `INSERT … ON CONFLICT DO NOTHING` 判 rowcount,**不得 `create()`+catch**。
2. **禁止单标量游标做投递水位线**。`reporting.ts:209` 注释:"seq has HOLES (rollbacks burn ids)";其消费端 `reporting.ts:220` 用 `WHERE status='pending' ORDER BY seq ASC LIMIT` —— **status 是水位线,seq 只用于排序**。自增值在 INSERT 时取号、COMMIT 时可见,并发提交乱序会让小 seq 永久跳过。
3. **所有新表带 `id` + `tenantId`**(§3.9-1 捕获约束 + 隔离铁律)。

## 1. 文件组织

```
src/lib/
  promoFormulas.ts   ✅ 已交付 — 纯函数金额公式(L1/L3 共用等价基线)
  rewards.ts         L1 5 原语 + 幂等键生成器(唯一来源)   ← 阶段 0
  rewardBudget.ts    L1 预算双后端                          ← 阶段 0
  promoBus.ts        L2 emit / dispatch / SUBSCRIBERS 静态表 ← 阶段 1
  promoRules.ts      L3 评估器 · promoDsl.ts DSL zod · promoCounter.ts 计数器 ← 2a/2b
```
既有文件只改调用,领域逻辑不迁移:`bonus.ts`(打码/转真金/没收)、`cashback.ts`(三源聚合→population provider)、`rebateClaim.ts`(scan+lock+回写)、`referrals.ts`(链遍历/币种循环/门槛)。

## 2. 数据模型(全部带 id + tenantId)

```prisma
model RewardGrant {                    // 单一幂等出口
  id String @id @default(cuid())
  tenantId String
  userId String
  idempotencyKey String
  primitive String
  amountCents BigInt
  currency String @default("USD")      // 返佣是真·多币种(referrals.ts:18-25 按 currency 建账户)
  sourceType String
  ruleId String?                       // L3:limits.perUser 计数与「按 ruleId 列出全部 grant」需可索引
  ruleVersion Int?
  budgetKind String?                   // campaign | scope | none —— 「未配置=无限额+审计标注」的落点
  budgetKey String?
  riskBandSnapshot String?             // 顶层列!CAPTURE_REDACT 只能按列名剥离,嵌套路径无效
  sourceMeta Json?                     // 条件快照(不含 riskBand)
  createdAt DateTime @default(now())
  @@unique([tenantId, idempotencyKey])
  @@index([tenantId, ruleId, userId, createdAt])
  @@index([tenantId, userId, createdAt])
}
model RewardBudget { id String @id @default(cuid()) tenantId String scopeKey String
  currency String @default("USD")      // 否则多币种 cents 相加 = 金额红线
  budgetCents BigInt? grantedCents BigInt @default(0)
  @@unique([tenantId, scopeKey, currency]) }
model CheckinClaim { id String @id @default(cuid()) tenantId String userId String
  dateKey String grantId String? createdAt DateTime @default(now())
  @@unique([tenantId, userId, dateKey]) }          // dateKey 沿用 checkin.ts:35 服务器 tz(行为等价)

model EventDispatch { id String @id @default(cuid()) tenantId String
  eventId String subscriber String status String   // pending|done|failed|dead
  attempts Int @default(0) nextAttemptAt DateTime @default(now()) lastError String?
  @@unique([eventId, subscriber])
  @@index([subscriber, status, nextAttemptAt]) }   // 按订阅者取待办,不扫别人的行

model PromoRule { id String @id @default(cuid()) tenantId String
  spec Json version Int @default(1) contentHash String source String status String
  priority Int exclusivityGroup String? mode String minEventVersion Int @default(1)
  submittedBy String? approvedBy String[] approversRequired Int @default(1)
  displayName String? description String? bannerKey String? visible Boolean @default(false)
  @@index([tenantId, status]) }
model PromoCounter { id String @id @default(cuid()) tenantId String userId String
  counterKey String                                 // 语义键(weeklyBetCents),全租户共享、非 per-rule
  windowKey String                                  // 用 tenantTzOffsetMin(tenant.ts:41) 派生,与 rebate/VIP 日界一致
  value BigInt @default(0) updatedAt DateTime @updatedAt
  @@unique([tenantId, userId, counterKey, windowKey]) }
model PromoCounterApply { id String @id @default(cuid()) tenantId String
  counterId String eventId String @@unique([counterId, eventId]) }
model PromoShadowHit { id String @id @default(cuid()) tenantId String ruleId String version Int
  userId String amountCents BigInt occurredAt DateTime }
// User 增:tags String[] @default([]) · riskBand String @default("low") · riskBandAt DateTime?
```
**捕获连带**:`CAPTURE_EXCLUDED_TABLES` 加 `PromoCounter`/`PromoCounterApply`/`PromoShadowHit`(高频写,可由事件流重建);`CAPTURE_REDACT` 加 `RewardGrant: ['riskBandSnapshot']`(**顶层列才有效**)。
> ⚠️ **AnalyticsEvent 加 seq 不是附加式**:实测 `prisma migrate diff` 生成 `ADD COLUMN "seq" BIGSERIAL NOT NULL` = 全表重写 + ACCESS EXCLUSIVE 锁,而它是写入量最高的表。**本方案不加 seq**(投递水位线用 EventDispatch.status,见 §6),若将来需要按 occurredAt 排序另加可空列 + 分批回填。
> ⚠️ **新表不会自动被捕获**:`installCaptureTriggers` 由 `report/route.ts:20-31` 的进程内 memo 守护,一个进程只跑一次。**self-host 实例 `db push` 后必须重启**才会给新表装 `zz_outbox` 触发器,否则静默不上报。写入发版清单。

## 3. L1 原语(阶段 0)

```ts
type Tx = Prisma.TransactionClient;                 // 与 bonus.ts:14 一致
type BudgetRef = { kind:'campaign'; campaignId:string; strict?:boolean }
              | { kind:'scope'; scopeKey:string; strict?:boolean }
              | { kind:'none'; reason:string };     // 显式 none:编译器逼调用方表态,兼作审计标注

export const creditCash = {
  grant(tx: Tx, a: { tenantId; userId; amountCents: bigint; currency?: string; reason: string;
                     idempotencyKey: string; budgetRef: BudgetRef; ruleRef?: {ruleId;version};
                     riskBand?: string; sourceMeta?: Prisma.InputJsonValue }): Promise<GrantResult>,
};
export function grantLockedBonus(tx, a: { …同上, wageringRequiredCents; expiryDays; maxConvertCents?; wageringGameScope? });
export function accrueClaimable(tx, a: { …同上, account:'REFERRAL', currency: string });  // 单笔
export function claimClaimable(tx, a: { tenantId; userId; account:'REFERRAL'; currency: string });  // lock 幂等,不落 key
// 无 key 变体独立命名 —— 不放进 creditCash,避免与 .grant 一字之差却绕过幂等出口
export function postClaimPayout(tx, a: { tenantId; userId; amountCents; currency; reason; claimAnchor: string });
export function sendMessage(tx, a: { tenantId; userId; template; params? });

// 幂等键唯一来源(旧路径双轨写影子行时也必须调它,否则两边键不一致 = 切换后重复发放)
export const keys = {
  deposit: (campaignId, orderId) => `deposit:${campaignId}:${orderId}`,
  cashback: (campaignId, userId, periodKey) => `cashback:${campaignId}:${userId}:${periodKey}`,
  checkin: (userId, dateKey) => `checkin:${userId}:${dateKey}`,
  referral: (roundId, level) => `ref:${roundId}:${level}`,   // roundId 缺省 → 见下注
  milestone: (userId, threshold) => `milestone:${userId}:${threshold}`,
  vip: (userId, type, periodKey) => `vip:${userId}:${type}:${periodKey}`,
  promo: (ruleId, suffix) => `promo:${ruleId}:${suffix}`,     // 后缀由 limits.dedupeBy 决定,见 §7
};
```
> **键里不含 `version`**:否则规则改版后重放同一 eventId 会命中新键 → 二次发钱。version 写 `ruleVersion` 列供审计。
> **返佣 roundId 缺省**:现有代码在无 roundId 时**根本不加锁**(`referrals.ts:57`),不存在"退化 lock"。方案口径:无 roundId → 不落 key、不保证幂等,`flows.md` 标注可能重复(PRD 已认可)。

**发放类执行序**(顺序不可换):
```
1 幂等闸  createMany([RewardGrant], skipDuplicates) → count===0 即已发过,return(不抛错、不毒化事务)
2 预算    checkAndReserve(budgetRef, amount)   // strict: FOR UPDATE;none: 记 budgetKind='none'
3 记账    postJournal(...)
4 域表行  BonusGrant / VipReward / ReferralEarning / CheckinClaim(生命周期锚点仍写)
5 emit    与发放同事务,payload 走 serializePayload(bigint→string)
```
**一个事务允许几笔发放**:**多笔**(返佣链 `referrals.ts:50→69-101` 在单事务内循环 level)。因第 1 步已改为不抛错短路,「level1 已存在、level2/3 未写」的部分重放可正常续发,不会连坐回滚。

## 4. 预算(`rewardBudget.ts`)

- `campaign` 后端沿用 `bonus.ts:52-56` 的 `FOR UPDATE` 形态,**不迁**(2c 切换时才原值搬运)。
- **软/strict 的真实差异只是「检查时点」,不是「有无锁」**:第 5 步的 `increment` 本身就取排他行锁并持到提交。软模式超发上界 = (并发数−1)×单笔;`mech:*` 全租户一行会成为全局串行点 → scope 预算按 `promo:{ruleId}:{shard}` 分片(PRD 已预留)。
- **预算 = 累计毛发放额**(只增不减,没收/过期/撤销不回冲,与现行 `Campaign.grantedCents` 一致)—— 写进后台文案,免得运营按净敞口理解。

> ⚠️ `campaigns.ts:212/237` 与 `cashback.ts:63` 都调 `grantBonusInTx`,且 `cashback.ts:87/111` 也读写同一 `Campaign.grantedCents` → **campaigns 与 cashback 必须同批切换**。

## 5. 双轨开关

`tenant.config.rewardsV2: string[]`,粒度 = 整子系统 × 整租户。三条硬约束:
1. **旧路径写影子行必须调 `keys.*` 同一生成器**(旧键形态与新规范完全不同:签到旧路径根本没有键、只有 `lastCheckinAt`;返现旧 `sourceRef` 是 `期:用户`)。`dayStr()`(`checkin.ts:35`,现为 private + 0 基月 + 服务器 tz)需导出复用,并记技术债。
2. 影子写一律 `skipDuplicates`,包在不可抛形态里(否则双轨上线这一步就能打挂生产)。
3. **切换前置校验脚本**:比对最近 N 天的旧锚(`BonusGrant.sourceRef`/`VipReward` 唯一键/`lastCheckinAt`)与 RewardGrant 键,零差异才允许翻开关。
4. `rewardsV2` 写入走 zod 枚举校验 + 后台勾选框(禁自由文本);`useV2` 遇未知名称计指标告警(防"以为切了其实没切")。调用点缺 `Tenant` 的三处(`campaigns.ts:167`、`cashback.ts:95`、`checkin.ts:86`)需改签名。

## 6. L2(阶段 1)

```ts
export const SUBSCRIBERS: Subscriber[] = [ … ];   // 静态数组(抄 scheduler.ts:28 JOBS),非命令式 register()
assertAnchors(SUBSCRIBERS);                        // 模块顶层执行 + 一条 npm test 用例;无幂等锚即失败
interface Subscriber { name; event: EventType; anchor:'key'|'lock'|'domain-unique';
  timeoutMs; replayable: boolean; run(ctx:{tenantId;userId?;payload;asOf:Date}): Promise<void> }
```
- **emit**:事务内追加 AnalyticsEvent,**复用 `analyticsEvents.ts` 的 `insert()` 与 payload 契约**(它已逐字段 `bigint→string`,`analyticsEvents.ts:27`);payload 类型 `Prisma.InputJsonValue`。emit 不得引入任何可能抛错的计算 —— 它在资金事务内,一个 BigInt 就能回滚一笔真钱发放。
- **EventDispatch 行由 emit 按 `SUBSCRIBERS` 预建 pending**(与业务同事务);新增订阅者用一次性 backfill 脚本补历史行。
- **dispatchBatch**:`WHERE subscriber=? AND status='pending' AND nextAttemptAt<=now() ORDER BY id LIMIT n`(**工作队列,不是游标**);失败 → `attempts++` + 指数退避 `nextAttemptAt`,超上限置 `dead` 并告警。
- **订阅者隔离**:各自 try/catch + 独立超时;**超时 = 不等待,不是取消**(被放弃的 `$transaction` 仍会提交)→ 可超时订阅者必须自带幂等锚。
- **dispatch 预算 5ms**(非 50ms —— 实测现有整条 post-commit 链 p99 净开销仅 2.3ms,见 `operations.md` 性能基线;50ms 会让下注 p99 劣化 2.7× 却仍算达标)。
- **全局开关** `SystemState['promo:dispatch']`(默认关):每批读一次 + 10s 缓存 → **一键旁路最坏生效时延 = 10s + tick 间隔(~15s)**。批 dispatch 最坏延迟 ≥15s(外部 `watch-chain.mjs` 驱动),`limit` 按峰值下注速率 × 订阅者数取值。
- **事件承重等级表**(ADR-18 要求"加消费方前先分清"):被 L3 消费的 type 必须标 **承重必达** → emit 搬进业务事务(像 `rebate.settled`)+ 从 `GameRound`/`DepositOrder` 的补漏 job + 差异告警。现状 `play/route.ts:88-95` 是 `catch {}` 可丢,**这次是语义升格,须同步更新 ADR-18**。

## 7. L3(阶段 2a/2b)

**DSL**:`trigger` 三类(event/invocation/sweep)· `condition`(`event.*`/`player.*`/`counter.*` 白名单)· `amount`(fixed/percentOf+**必填 cap**/tiered/**ladder(byIndex)**)· `action`(含 **必填 expiryDays**,否则落 `bonus.ts:110` 的 30 天默认 ≠ Campaign 的 7 天)· `limits{perUser,dedupeBy}`。
**幂等键后缀由 `dedupeBy` 决定**(与 §3 `keys.promo` 统一):`event.id`→`{eventId}` · `event.orderId`→`{orderId}` · `user+window`→`{userId}:{windowKey}`。
**`limits.perUser` 计数源 = RewardGrant**(用 `@@index([tenantId, ruleId, userId, createdAt])`),不用 PromoCounter —— 二者会给出不同答案,此处定死用前者。

**评估器**
```
onEvent(e):
  if (rule.minEventVersion > e.version) continue      // 单条件!原写法混淆规则版本与事件版本,且恒 false
  snapshot = loadPlayerSnapshot(userId)                // 单次 User 查询;riskBand 读物化列
  if (snapshot.riskBand === 'high') return             // 引擎级硬闸(合规红线,不可被规则/AI 覆盖)
  // 相 1:每事件一次,在 per-rule 循环之外 —— 否则共享计数器会被第一条规则「吃掉」
  for counterId of countersTouchedBy(e):
    advisoryLock(`promo:${tenantId}:${userId}:${counterKey}:${windowKey}`)
    if (insertApply(counterId, e.id).count > 0) increment(counterId)   // 增量幂等
  // 相 2:每规则读同事务内最新值判阈值
  for group of groupBy(rules, r => r.exclusivityGroup ?? `auto:${r.trigger.type}`):   // 无 group 的同类事件规则共处一组
    for r of group.sort(byPriority):
      if (!evalConditions(r, e, snapshot, asOf)) continue   // 缺字段 → 不命中 + 计 skip 指标
      if (!withinLimits(r, userId, asOf)) continue
      execute(r); if (r.mode === 'exclusive') break         // 等价于 campaigns.ts:219 的 return
```
> **默认组键必须收敛**:`?? r.id` 会让每条规则各自成组 → `break` 只跳出自己 → 每条都执行,「新事件默认 exclusive」变成 no-op(3 条未填 group 的充值规则 = 一笔充值发 3 份)。改为 `auto:${trigger.type}`,或 DSL 层强制 exclusive 规则必填 `exclusivityGroup`。跨组是否按 priority 全序须在实现时明确。
> **advisory lock 形态**:`pg_advisory_xact_lock(hashtextextended(${key}, 0))`(抄 `rebateAccrual.ts:55`),全仓统一用 hashtextextended。

## 8. 锁纪律与事务

- **固定获取顺序**(防死锁):counter advisory → budget 行 → 账户 advisory(`ledger.ts:34`)→ 账户行。
- 所有发放事务显式 `{ timeout: 15_000 }`(Prisma 默认 5s,strict 预算下热门活动易撞 P2028,表现为随机失败而非"预算不足")。
- strict 模式下 `FOR UPDATE` 锁从第 2 步持到提交,是显式设计声明;软模式把取锁压缩到第 5 步。

## 9. 集成点(改调用清单)

| 文件:行 | 改为 |
|---|---|
| `campaigns.ts:212,237` + `cashback.ts:63` | `grantLockedBonus`(**同批切**) |
| `cashback.ts:70,87-88` | `creditCash.grant`;假 `BonusGrant(COMPLETED)` 仍写(现幂等锚),预算仍计 `Campaign.grantedCents` |
| `checkin.ts:102` | `creditCash.grant` + `CheckinClaim`;首周期与旧 `isSameDay` 双判据并存 |
| `referrals.ts:214` / `:137` / `:84-91` | `creditCash.grant` / `claimClaimable` / `accrueClaimable`(链遍历、币种循环、`minClaim` 留域内) |
| `rebateClaim.ts:56-60` | 仅 posting 换 `postClaimPayout`;scan+lock+`claimedCents` 回写留域内 |
| `vipRewards.ts:56` | `creditCash.grant` |
| `bonus.ts:140/168/272` | 转真金/没收/过期各补一条 emit |
| `app/api/admin/users/route.ts:112` | **不收编**(原语外合法例外,已登记) |

**收尾(项目硬要求)**:`npx prisma generate` + **betting 与 betting_test 两库 db push** → `npm run docs:sync` → 回写 `data-model.md`/`modules.md`/`flows.md`/`decisions.md`(ADR-18 语义升格)/`features.gen.py` ROWS → `npm run typecheck && npm test && npm run docs:check` 全绿。
**可观测性**:本仓库无 metrics 基建,现状是 `SystemState.value` 存 JSON 摘要(`scheduler.ts:139`)—— 方案中的 `rule.skipped.*`、dispatch 失败计数一律走该形态。
