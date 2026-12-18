# 技术设计 · 用户画像多维度评估(一页契约备忘)

> 附属于 `2026-07-29-user-profile-dimensions.md`(决策全在 PRD,本页只钉**三个新契约 + 实现顺序**,
> 照既有模式的部分(物化刷新=refreshRiskBands 型、配置存取=riskRules 型)不重复设计。

## 契约一:配置数据形状(`Tenant.config.profile`)

```ts
// zod: ProfileConfigSchema(全 .strict(),未知键拒绝)
{
  version: 1,                          // 形状版本;将来结构变更的迁移判定锚
  dimensions: {                        // key ∈ 代码白名单:value | activity | bonusHealth | stickiness
    value: {
      enabled: true,
      factors: [                       // 权重=相对值,求值按启用项之和归一到 100
        { metric: 'netDeposit', window: 'lifetime', weight: 30,
          curve: { kind: 'linearCap', cap: '200000' } },        // 金额=字符串最小单位(继承 promoRules cents 约定)
        { metric: 'recencyDays', window: 'd30', weight: 10,
          curve: { kind: 'buckets',                              // 倒序量;未命中任何档=0
                   buckets: [{ lte: 3, pct: 100 }, { lte: 7, pct: 60 }, { lte: 14, pct: 30 }] } },
        // 反向线性(奖金依赖度/提现强度/提现笔数):值 ≤ full 满分,≥ zero 零分,之间线性递减
        // { metric: 'withdrawIntensity', window: 'lifetime', weight: 50,
        //   curve: { kind: 'linearDown', full: 2000, zero: 9000 } },   // bps
      ],
    },
    // activity / bonusHealth / stickiness 同形状;安全轴无配置(展示换算),不在此
  },
  valueBands: { S: 70, A: 45, B: 20 },  // C=其余;zod 校验严格递减。「—」不在此配:引擎规则 state=noData → band='none'
  lifecycle: { newDays: 7, churnDays: 30, declineWindow: 14, declineRatioPct: 50, matureMinDays: 30, matureActiveDays: 8 },
}
```

**曲线三种**(白名单,配齐 PRD 全部默认因子):`linearCap`(越大越好,封顶)· `linearDown`(越小越好,
full/zero 两线线性递减)· `buckets`(阶梯,倒序量)。

**冷启动折算在引擎层,不在指标层**(修订 PRD §3.3 的"指标层"表述):指标返回**原始标量**
(活跃天数=天数);引擎为生命周期本就持有注册天数,对配置标了 `tenureAdjusted: true` 的因子,
`linearCap` 生效上限 = min(满分线, 注册天数)。这样"满分线 20 天"保持人话可调,折算自动成立——
指标层折算会逼满分线变成 bps 黑话,且老用户永远到不了满分(分母恒为窗口长)。

- **存取语义**:保存=表单完整状态**整体覆盖**(不做深合并,杜绝"半份配置"歧义);
  `config.profile` 缺失 = 全用代码默认(新租户零配置继承,与 riskRules 同模式)。
- **读侧防御**:`safeParse` 失败 → 回退代码默认 + 计入服务状况(非静默;绝不让一份坏配置停掉打分)。
- 校验细则(PRD §3.2):档位线严格递减 / 权重正整数 / 每轴 ≥1 启用因子 / 分段阈值严格递增 / 生命周期阈值合法。

## 契约二:指标目录接口(`profileMetrics.ts`)

```ts
type MetricKey = 'netDeposit' | 'ggr' | 'turnover' | 'activeDays' | 'recencyDays'
               | 'bonusCompletion' | 'bonusRedeposit' | 'bonusDependency'
               | 'withdrawIntensity' | 'withdrawCount' | 'balanceRatio'
               | 'depositCount' | 'tenureDays';   // 末两个=备选指标:注册进目录、默认无因子引用
                                                  // (兑现因子库 B 方案"其余躺在库里可一键启用")

interface MetricDef {
  key: MetricKey;
  valueKind: 'cents' | 'days' | 'bps' | 'count';   // 决定曲线参数解释与展示格式;比率一律 bps 整数
  windows: readonly ('lifetime' | 'd30' | 'd90')[]; // 该指标支持的窗口,配置引用越界=zod 拒绝
  batch(tenantId: string, userIds: string[], now: Date): Promise<Map<string, MetricValue>>;
}
type MetricValue = { v: bigint | number } | { noData: true } | { insufficient: true };
```

- **只有批量签名**——单人接口在类型上不存在,"禁逐人查询"由结构保证(单人场景传 `[userId]`)。
- 金额 `bigint`;比率用 **bps 整数**(冷启动折算在 `activeDaysRatio` 指标内完成,达成率即 bps)——
  金额与比率运算全程无浮点;`number` 仅限天数/笔数等非金额量。
- 目录 = `const METRICS: Record<MetricKey, MetricDef>`;窗口回溯以 `now`、UTC 归日(PRD 时钟口径)。

## 契约三:求值输出形状(`profileEngine.ts`)

```ts
interface AxisResult {
  dimension: string;                       // 维度 key(维度字典由此取名称/含义/分数解释)
  score: number | null;                    // 0-100;null 见 state
  band?: 'S' | 'A' | 'B' | 'C' | 'none';   // 仅 value 维度产出
  state: 'ok' | 'noData' | 'insufficient'; // 无数据(灰显)vs 数据不足(奖金<3笔)
  factors: Array<{ metric: MetricKey; label: string; raw: string;   // raw=展示用原始值(已按 valueKind 格式化)
                   achievedBps: number; weight: number; points: number }>;
}
```

- **四个消费方共用此形状**:抽屉雷达、因子明细、配置预演(改参数重算同结构对比)、刷新 job(取 value 的 score/band);
  安全轴由风险分换算成同形状(factors 留空,明细入口跳既有风险画像)。
- 生命周期独立输出:`{ state: LifecycleKey, since?: Date }`(状态机不走 AxisResult)。

## 实现批次(每批做完即验收,不攒)

| 批 | 内容 | 验收方式 |
|---|---|---|
| S1 | schema(User 五列 + NotificationBatch)双库 push · 指标目录 · 引擎 · 生命周期状态机 | `npm test` 纯逻辑单测全绿 |
| S2 | `profile-refresh` job + 物化 + **上线回填** · 用户列表档位/生命周期列与筛选 | 实机:列表可筛、存量用户档位正确 |
| S3 | 配置页(因子 CRUD / 档位线 / 预演 / 立即重算 / 分布 / 口径说明) | 实机:调参→预演→重算→列表变化闭环 |
| S4 | 画像抽屉用户 360(SVG 雷达 + 状态卡 + 标签卡 + 因子明细) | 实机:含无数据/数据不足灰显 |
| S5 | B2:白名单 + 快照 + 向导人群区 → 打标签(抽屉+批量)→ 群发(fan-out + 批次 + 剔除 + opRef) | 实机 + betting_test E2E |
| S6 | 报表收编(FinanceReports)+ 提现列 + 平台「大户依赖」文案 · 文档回写 + CHANGELOG | `docs:check` 绿 + 实机 |

每批收尾过合入清单五条;守卫写完当场证伪(PRD §8 清单)。
