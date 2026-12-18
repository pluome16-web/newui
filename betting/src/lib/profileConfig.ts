import { z } from 'zod';
import type { Tenant } from '@prisma/client';
import { METRIC_META, METRIC_KEYS, type MetricKey, type MetricWindow } from './profileMetricDefs';
import { duplicateCountries } from './geoTiers';

// 用户画像 · 配置(契约一,docs/prd/notes/2026-07-29-user-profile-dimensions-design.md)。
// 纯层:zod + 默认值 + 从 Tenant.config.profile 读取(riskRules 同模式)。
//
// 存取语义:保存 = 表单完整状态**整体覆盖**(不深合并,杜绝"半份配置"歧义);
// config.profile 缺失 = 全用代码默认(新租户零配置继承)。
// 读侧防御:safeParse 失败回退默认 + 返回 invalid 标记 —— 绝不让一份坏配置停掉打分,
// 也绝不静默(调用方把 invalid 计入服务状况)。

/** 分数轴维度 key。安全轴无配置(风险分展示换算),不在此。 */
export const DIMENSION_KEYS = ['value', 'activity', 'bonusHealth', 'stickiness'] as const;
export type DimensionKey = (typeof DIMENSION_KEYS)[number];

const centsStr = z.string().regex(/^\d+$/, '金额必须是最小单位整数字符串');

// ── 曲线三种(白名单;配齐 PRD 全部默认因子,别的形状=先扩这里) ────────────────
// linearCap  越大越好:达成率 = min(值/满分线, 1)。金额指标 cap 用字符串 cents,其余用整数。
// linearDown 越小越好:≤full 满分,≥zero 零分,之间线性递减(奖金依赖度/提现强度/提现笔数)。
// buckets    阶梯(倒序量,如近期性):命中第一个 ≤lte 的档取其 pct;未命中 = 0。
const CurveSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('linearCap'), cap: z.union([centsStr, z.number().int().positive()]) }).strict(),
  z.object({ kind: z.literal('linearDown'), full: z.number().int().nonnegative(), zero: z.number().int().positive() }).strict(),
  z.object({
    kind: z.literal('buckets'),
    buckets: z.array(z.object({ lte: z.number().int().nonnegative(), pct: z.number().int().min(0).max(100) }).strict()).min(1),
  }).strict(),
  // categories 分组表(唯一的**类别型**曲线,给 valueKind='category' 的指标用,如市场分层):
  // 命中所在分组取其 pct;没被任何分组列出的取 defaultPct。
  z.object({
    kind: z.literal('categories'),
    groups: z.array(z.object({
      countries: z.array(z.string().regex(/^[A-Za-z]{2}$/, '须为两位国家码')).min(1),
      pct: z.number().int().min(0).max(100),
    }).strict()).min(1),
    defaultPct: z.number().int().min(0).max(100),
  }).strict(),
]);
export type Curve = z.infer<typeof CurveSchema>;

const FactorSchema = z.object({
  metric: z.enum(METRIC_KEYS),
  window: z.enum(['lifetime', 'd30', 'd90'] as const satisfies readonly MetricWindow[]),
  weight: z.number().int().positive(),
  curve: CurveSchema,
  /** 冷启动折算(引擎层):linearCap 生效上限 = min(满分线, 注册天数)。只对 count/days 类有意义。 */
  tenureAdjusted: z.boolean().optional(),
}).strict();
export type FactorConfig = z.infer<typeof FactorSchema>;

const DimensionSchema = z.object({
  enabled: z.boolean(),
  factors: z.array(FactorSchema).min(1),
}).strict();

/** **价值维度不可停用**(2026-07-29 审查 P1)。
 *
 *  停用它不是"少画一根雷达轴"——价值档是列表筛选、营销圈人、按档群发、报表分层的**主口径**,
 *  而停用会让指标不再加载 → 全体用户被算成「无数据」→ 档位统统落到「—」,而「—」刻意不在
 *  圈人值集里。表现出来就是:**按价值定向的活动与群发一夜之间圈不到任何人,零报错**。
 *  另外三个维度停用只是抽屉里少一张卡,无此后果 —— 同一个开关在四处语义不一致,其中一处
 *  是破坏性的,所以这里让它**表达不出来**:`z.literal(true)` 使停用的配置根本 parse 不过
 *  (读侧回退平台默认 + invalid 标记,档位不会被抹)。UI 侧同步不给这个开关。 */
const ValueDimensionSchema = DimensionSchema.extend({ enabled: z.literal(true) });

export const ProfileConfigSchema = z.object({
  version: z.literal(1),
  dimensions: z.object({
    value: ValueDimensionSchema, activity: DimensionSchema,
    bonusHealth: DimensionSchema, stickiness: DimensionSchema,
  }).strict(),
  valueBands: z.object({ S: z.number().int().min(1).max(100), A: z.number().int().min(1).max(100), B: z.number().int().min(1).max(100) }).strict(),
  lifecycle: z.object({
    newDays: z.number().int().positive(),
    churnDays: z.number().int().positive(),
    declineWindow: z.number().int().positive(),
    declineRatioPct: z.number().int().min(1).max(99),
    matureMinDays: z.number().int().positive(),
    matureActiveDays: z.number().int().positive(),
  }).strict(),
}).strict().superRefine((cfg, ctx) => {
  // ── 校验细则(PRD §3.2,全部 fail-closed:非法配置拒绝保存,不留"存了但读不了"的中间态)──
  if (!(cfg.valueBands.S > cfg.valueBands.A && cfg.valueBands.A > cfg.valueBands.B)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['valueBands'], message: '档位线必须严格递减(S > A > B)' });
  }
  if (cfg.lifecycle.newDays >= cfg.lifecycle.churnDays) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lifecycle'], message: '新手天数必须小于流失天数窗' });
  }
  for (const key of DIMENSION_KEYS) {
    const dim = cfg.dimensions[key];
    if (dim.enabled && !dim.factors.some(() => true)) continue; // min(1) 已保证非空,此处为语义留位
    dim.factors.forEach((f, i) => {
      const meta = METRIC_META[f.metric];
      const path = ['dimensions', key, 'factors', i];
      if (!meta.windows.includes(f.window)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: `指标 ${meta.label} 不支持窗口 ${f.window}(可用:${meta.windows.join('/')})` });
      }
      if (f.curve.kind === 'linearCap') {
        // 金额指标的满分线必须是字符串 cents;非金额必须是整数 —— 参数类型跟着 valueKind 走,防"单位错位"静默失真。
        const isCents = meta.valueKind === 'cents';
        if (isCents !== (typeof f.curve.cap === 'string')) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: isCents ? `${meta.label} 是金额指标,满分线须为最小单位字符串` : `${meta.label} 非金额指标,满分线须为整数` });
        }
      }
      if (f.curve.kind === 'linearDown') {
        if (meta.valueKind === 'cents') {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: 'linearDown 暂不支持金额指标(v1 白名单外)' });
        } else if (!(f.curve.full < f.curve.zero)) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: 'linearDown 须满足 full < zero' });
        }
      }
      if (f.curve.kind === 'buckets') {
        const ltes = f.curve.buckets.map((b) => b.lte);
        if (ltes.some((v, j) => j > 0 && v <= ltes[j - 1])) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: '分段表阈值必须严格递增' });
        }
      }
      // **类别型与数值型曲线必须严格配对**:配错的后果不是报错,是引擎把该因子当无数据
      // (见 profileEngine 的 usable 判定)—— 一个"看着在、其实不生效"的因子。所以在这里拦死。
      if (meta.valueKind === 'category' && f.curve.kind !== 'categories') {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: `${meta.label} 是类别型指标,只能用分组表(categories)` });
      }
      if (meta.valueKind !== 'category' && f.curve.kind === 'categories') {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: `${meta.label} 不是类别型指标,不能用分组表` });
      }
      if (f.curve.kind === 'categories') {
        const dup = duplicateCountries(f.curve.groups);
        if (dup.length) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: `同一个国家不能出现在两个分组里:${dup.join('、')}` });
        }
      }
      if (f.tenureAdjusted && !(meta.valueKind === 'count' || meta.valueKind === 'days')) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: 'tenureAdjusted 只适用于天数/计数类指标' });
      }
    });
  }
});
export type ProfileConfig = z.infer<typeof ProfileConfigSchema>;

// ── 平台默认(PRD §3.2 默认参数表;租户可整体覆盖) ─────────────────────────────
const RECENCY_BUCKETS = { kind: 'buckets', buckets: [{ lte: 3, pct: 100 }, { lte: 7, pct: 60 }, { lte: 14, pct: 30 }] } as const;

export const DEFAULT_PROFILE_CONFIG: ProfileConfig = ProfileConfigSchema.parse({
  version: 1,
  dimensions: {
    value: {
      enabled: true,
      factors: [
        { metric: 'netDeposit', window: 'lifetime', weight: 30, curve: { kind: 'linearCap', cap: '200000' } },   // $2,000
        { metric: 'ggr', window: 'lifetime', weight: 25, curve: { kind: 'linearCap', cap: '50000' } },           // $500
        { metric: 'turnover', window: 'd30', weight: 20, curve: { kind: 'linearCap', cap: '500000' } },          // $5,000
        { metric: 'activeDays', window: 'd30', weight: 15, curve: { kind: 'linearCap', cap: 20 }, tenureAdjusted: true },
        { metric: 'recencyDays', window: 'lifetime', weight: 10, curve: RECENCY_BUCKETS },
      ],
    },
    activity: {
      enabled: true,
      factors: [
        { metric: 'activeDays', window: 'd30', weight: 40, curve: { kind: 'linearCap', cap: 20 }, tenureAdjusted: true },
        { metric: 'turnover', window: 'd30', weight: 30, curve: { kind: 'linearCap', cap: '500000' } },
        { metric: 'recencyDays', window: 'lifetime', weight: 30, curve: RECENCY_BUCKETS },
      ],
    },
    bonusHealth: {
      enabled: true,
      factors: [
        { metric: 'bonusCompletion', window: 'lifetime', weight: 40, curve: { kind: 'linearCap', cap: 10000 } }, // 比例即得分
        { metric: 'bonusRedeposit', window: 'lifetime', weight: 30, curve: { kind: 'linearCap', cap: 10000 } },
        { metric: 'bonusDependency', window: 'lifetime', weight: 30, curve: { kind: 'linearDown', full: 500, zero: 5000 } }, // ≤5% 满分,≥50% 零分
      ],
    },
    stickiness: {
      enabled: true,
      factors: [
        { metric: 'withdrawIntensity', window: 'lifetime', weight: 50, curve: { kind: 'linearDown', full: 2000, zero: 9000 } }, // ≤20% 满分,≥90% 零分
        { metric: 'withdrawCount', window: 'd90', weight: 25, curve: { kind: 'linearDown', full: 0, zero: 6 } },
        { metric: 'balanceRatio', window: 'lifetime', weight: 25, curve: { kind: 'linearCap', cap: 2000 } },     // ≥20% 满分
      ],
    },
  },
  valueBands: { S: 70, A: 45, B: 20 },
  lifecycle: { newDays: 7, churnDays: 30, declineWindow: 14, declineRatioPct: 50, matureMinDays: 30, matureActiveDays: 8 },
});

export interface ProfileConfigResult {
  config: ProfileConfig;
  /** true = 租户存的配置解析失败,已回退默认 —— 调用方必须计入服务状况,不许静默丢弃。 */
  invalid: boolean;
}

/** 读租户画像配置。缺失=默认(新租户零配置继承);坏配置=回退默认 + invalid 标记。 */
export function profileConfigOf(tenant: Pick<Tenant, 'config'> | null | undefined): ProfileConfigResult {
  const raw = (tenant?.config as Record<string, unknown> | null | undefined)?.profile;
  if (raw == null) return { config: DEFAULT_PROFILE_CONFIG, invalid: false };
  const parsed = ProfileConfigSchema.safeParse(raw);
  if (!parsed.success) return { config: DEFAULT_PROFILE_CONFIG, invalid: true };
  return { config: parsed.data, invalid: false };
}
