# 设计文档 · AI 与数据地基(配套 2026-08-01-ai-data-foundation.md)

> **范围声明**:只覆盖有真实设计自由度的三块——批 1 事件输入映射、批 2 结果字段字典、
> 批 4 快照序列化与 asOf 口径。**批 3 / 批 5 刻意没有设计文档**:机制全是既有范式
> (订阅者/job/预演)的扩展,PRD 改动点已到文件行号,再写散文描述就是漂移源。
> 本文写的是「无法落到 zod/守卫里的取舍」;能落的,以代码里的 schema 为唯一事实源。

## 一、批 1:bet 事件输入映射(promoRuleEval/promoExecutor)

现状 deposit 的 eventInput(promoExecutor.ts:174):
`{ usdCents, depositIndex, eventId, occurredAt }`

新增 bet 的 eventInput(**按事件型分派的映射函数,不复用 deposit 形状**):

| 字段 | 来源 | 说明 |
|---|---|---|
| `betUsdCents` | `toUsdCents(payload.currency, payload.betCents)` | 求值时折算;**不叫 usdCents**——那是充值语义,复用同名会让旧规则语义漂移 |
| `payoutUsdCents` | 同上折算 payoutCents | 备将来条件用,本批只入 sourceMeta |
| `win` | `payload.win` | boolean |
| `game` | `payload.game` | 字符串,与向导选择器同值域 |
| `multiplier` | `payload.multiplier` | number |
| `eventId` / `occurredAt` | 事件行 | 幂等锚 + asOf 求值(与 deposit 同口径) |

条件字段 → 取值:`event.game`→game(eq/in)、`event.win`→win(eq,boolean)、
`event.betUsdCents`→betUsdCents(gte/lte)、`event.multiplier`→multiplier(gte/lte)。
公式 `percentOf.of='event.betUsdCents'` 读同一映射。**整个 eventInput 原样入 sourceMeta**(#191:输入不留痕,重算就是唯一手段)。

## 二、批 2:每游戏 result 字段字典

**关键结构发现(设计文档存在的理由)**:`engine.ts:136` 落库时 merge
`{ ...outcome.result, win, multiplier }`,`:163` 的 bet.settled payload 又取
`round.result`(已 merge 的形状)。所以有**两个形状**:

- `resultSchema`(def 导出):游戏自己产出的字段——engine 在 **merge 前**校验它;
- `storedResultSchema`(registry 派生):`resultSchema.extend({ win: z.boolean(), multiplier: z.number() }).strict()`——落库与事件消费方看到的形状。
消费方(将来的 `event.result.*` 条件、AI 特征)一律对 stored 形状编程。

字段表(源自真实 def 代码,枚举值集实现时从 def 常量钉死,不手抄):

| 游戏 | resultSchema 字段 |
|---|---|
| dice | `roll:number, target:number, direction:enum, winChance:number, payoutMultiplier:number`(defs/dice.ts:26) |
| coinflip | `landed:enum, side:enum, payoutMultiplier:number`(defs/coinflip.ts:24) |
| limbo | `crash:number, target:number`(defs/limbo.ts:32) |
| plinko | `rows:int, risk:enum, bucket:int, path:array, multiplier:number`(defs/plinko.ts:38) |
| 六合彩逐注 | `drawId:string, issue, play, option, outcome:enum`(lottery.ts:493 实际 emit 形状——四审勘误:初稿手抄猜了 `oddsMilli`,它不在 result 里,在 multiplier) |

校验失败 = throw(研发期 fail-loud;每游戏样例过 schema 的守卫让生产触发趋近不可能)。
三方:result=null 契约不动(#164)。

## 三、批 4:快照序列化与 asOf 口径

### metrics Json 序列化(ProfileSnapshot.metrics)

按 `valueKind` 定死,**noData 一律显式 null,绝不写 0**:

| valueKind | JSON 表示 | 例 |
|---|---|---|
| cents | 字符串(BigInt 安全) | `"1250000"` |
| count / days / bps | number | `17` |
| category | string | `"T1"` |
| noData | `null` | `null` |

键 = `metricValueKey(metric, window)`(既有函数,不新造键格式)。同行存
`axes`(五轴归一分,noData 轴为 null)与 `metricsVersion`。

### asOf 逐指标口径

总原则:**无法按 asOf 忠实重建的指标,在 asOf < now 模式下返回 noData**——
诚实缺失优于错误数值(noData 语义引擎已支持,不入归一化)。唯一例外 geoTier
用现值近似(PRD 已拍板,标注)。

| 指标 | asOf 上界写法 | recomputable |
|---|---|---|
| netDeposit / ggr / bonusDependency / withdrawIntensity | 聚合查询加 `createdAt <= asOf` | ✅ |
| turnover / activeDays / withdrawCount / depositCount | 窗口改为 `[asOf−N天, asOf]` | ✅ |
| recencyDays / tenureDays | 以 asOf 为「今天」计算 | ✅ |
| balanceRatio | 余额 = Posting 求和至 asOf(不读 Account.balance) | ✅(慢,可接受) |
| bonusRedeposit | createdAt 基(发放时刻 + 充值时刻均 ≤ asOf 可界定;「不满 14 天不计分母」以 asOf 为今天) | ✅(四审已核) |
| bonusCompletion | **已核:BonusGrant 无终态时间戳列(只有 expiresAt——那是期限不是事件时刻)** → asOf < now 一律返回 noData,**不许用当前 status 近似**(状态列可变,拿今天的终态算上月完成率就是数据泄漏) | ❌ → noData |
| geoTier | 现值近似 + 标注 | 例外 |

等价守卫(PRD §4):asOf=now 与现行路径逐字段相等。

## 定稿前自查
- [x] 两个形状(resultSchema/storedResultSchema)的分界对着 engine.ts:136/:163 核过
- [x] eventInput 不复用 usdCents 命名,防旧规则语义漂移
- [x] asOf 的「不可重建 → noData」原则堵住「用可变状态列近似历史」这条泄漏路径
- [x] 未覆盖批次(3/5)已声明理由,不留「以为有设计但没写」的空洞
