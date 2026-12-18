import { METRIC_META, hasMetricData, metricValueKey, type MetricKey, type MetricValue, type MetricWindow } from './profileMetricDefs';
import { categoriesCurveValue, countryName } from './geoTiers';
import type { Curve, DimensionKey, FactorConfig, ProfileConfig } from './profileConfig';

// 用户画像 · 求值引擎(契约三)。**纯层:无 IO、无 Prisma** —— 单测直接喂值。
// 输入:配置 + 指标值查询函数 + 用户上下文;输出:AxisResult(雷达/抽屉明细/配置预演/刷新 job 四方共用)。
// 金额一律 bigint、比率一律 bps 整数,全程无浮点参与金额运算(达成率转 Number 只发生在
// bps 整数上,精度 1/10000,非金额)。

export type ValueBand = 'S' | 'A' | 'B' | 'C' | 'none';
export const LIFECYCLE_KEYS = ['new', 'inactive', 'churned', 'declining', 'mature', 'growing'] as const;
export type LifecycleKey = (typeof LIFECYCLE_KEYS)[number];

/** 求值用户上下文:由 profileMetrics.loadProfileContext 批量产出(引擎不查库)。 */
export interface UserCtx {
  tenureDays: number;      // 注册天数(整数,UTC)
  everDeposited: boolean;
  everBet: boolean;
  daysSinceLastBet: number | null; // null = 从未下注
  activeDaysRecent: number; // 近 declineWindow 天活跃天数(生命周期用)
  activeDaysPrev: number;   // 再前一个 declineWindow 窗口
  activeDays30: number;     // 近 30 天活跃天数(成熟判定)
}

export interface AxisFactorDetail {
  metric: MetricKey;
  label: string;
  /** 展示用原始值,按 valueKind 格式化(cents→"$12.34"、bps→"12.3%"、天数/笔数→数字)。 */
  raw: string;
  achievedBps: number; // 0-10000;noData 因子为 null 时不出现在明细里的 points 归一
  weight: number;
  points: number;      // 该因子对 0-100 分的贡献(按启用且有数据的权重归一)
  noData: boolean;
}

export interface AxisResult {
  dimension: DimensionKey | 'safety';
  score: number | null;    // 0-100;null 见 state
  band?: ValueBand;        // 仅 value 维度
  state: 'ok' | 'noData' | 'insufficient';
  factors: AxisFactorDetail[];
}

export type MetricLookup = (metric: MetricKey, window: MetricWindow) => MetricValue | undefined;

// ── 曲线求值:返回达成率 bps(0-10000) ────────────────────────────────────────
export function evalCurve(curve: Curve, value: bigint | number, opts?: { tenureAdjusted?: boolean; tenureDays?: number }): number {
  switch (curve.kind) {
    case 'linearCap': {
      if (typeof curve.cap === 'string') {
        // 金额:bigint 通道,向下取整。
        const v = typeof value === 'bigint' ? value : BigInt(Math.trunc(value));
        const cap = BigInt(curve.cap);
        if (cap <= 0n || v <= 0n) return 0;
        return v >= cap ? 10000 : Number((v * 10000n) / cap);
      }
      // 天数/计数/bps:整数通道。冷启动折算:生效上限 = min(满分线, 注册天数)。
      let cap = curve.cap;
      if (opts?.tenureAdjusted && opts.tenureDays != null) cap = Math.max(1, Math.min(cap, opts.tenureDays));
      const v = typeof value === 'bigint' ? Number(value) : value;
      if (v <= 0) return 0;
      return v >= cap ? 10000 : Math.floor((v * 10000) / cap);
    }
    case 'linearDown': {
      const v = typeof value === 'bigint' ? Number(value) : value;
      if (v <= curve.full) return 10000;
      if (v >= curve.zero) return 0;
      return Math.floor(((curve.zero - v) * 10000) / (curve.zero - curve.full));
    }
    case 'buckets': {
      const v = typeof value === 'bigint' ? Number(value) : value;
      for (const b of curve.buckets) if (v <= b.lte) return b.pct * 100;
      return 0;
    }
    case 'categories':
      // 类别型曲线不吃数值,由 scoreDimension 单独派发到 categoriesCurveValue。
      // 走到这里 = 数值指标配了分组表,而 zod 已经拦死这种搭配(且解析失败会回退平台默认)。
      // **故意 throw 而不是返回 0** —— 静默的 0 会把所有人的分往下拉且毫无痕迹。
      throw new Error('evalCurve 收到 categories 曲线:数值指标不能配分组表(zod 应已拦下)');
  }
}

function formatRaw(metric: MetricKey, value: MetricValue): string {
  if ('noData' in value) return '—';
  if ('insufficient' in value) return '样本不足';
  if ('cat' in value) return countryName(value.cat); // 类别型:直接展示可读名(国家码 → 中文名)
  const kind = METRIC_META[metric].valueKind;
  const v = value.v;
  if (kind === 'cents') {
    const cents = typeof v === 'bigint' ? v : BigInt(Math.trunc(v));
    const sign = cents < 0n ? '-' : '';
    const abs = cents < 0n ? -cents : cents;
    return `${sign}$${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
  }
  if (kind === 'bps') {
    const bps = typeof v === 'bigint' ? Number(v) : v;
    return `${(bps / 100).toFixed(1)}%`;
  }
  const n = typeof v === 'bigint' ? Number(v) : v;
  return kind === 'days' ? `${n} 天` : `${n}`;
}

// ── 单维度打分 ────────────────────────────────────────────────────────────────
// 状态规则(PRD §3.2 无数据态):
//   所有因子 noData → 轴 noData(灰显,不画 0);任一因子 insufficient → 轴 insufficient;
//   部分 noData → 该因子不参与归一(分数按其余因子权重归一),明细里仍列出并标 noData。
export function scoreDimension(
  dimension: DimensionKey, config: ProfileConfig, lookup: MetricLookup, ctx: UserCtx,
): AxisResult {
  const dim = config.dimensions[dimension];
  const factors = dim.factors;
  const details: AxisFactorDetail[] = [];
  let weightSum = 0;
  let weightedBps = 0;
  let anyInsufficient = false;
  let dataCount = 0;

  for (const f of factors) {
    const value = lookup(f.metric, f.window) ?? { noData: true as const };
    if ('insufficient' in value) anyInsufficient = true;
    // **判据只有一处**(hasMetricData),别退回成 `'v' in value` —— 那样类别型的值会被
    // 静默当成「无数据」,因子看着在、实际一分不贡献(2026-08-01 PRD 审查查出的隐患)。
    let achievedBps = 0;
    let usable = hasMetricData(value);
    if ('v' in value) {
      achievedBps = evalCurve(f.curve, value.v, { tenureAdjusted: f.tenureAdjusted, tenureDays: ctx.tenureDays });
    } else if ('cat' in value) {
      // 曲线类型与指标类型对不上 = 配置非法(zod 已拦)。真走到这里就当无数据,
      // **绝不悄悄记 0 分** —— 记 0 会让一个配错的因子把所有人的分往下拉且毫无痕迹。
      if (f.curve.kind === 'categories') achievedBps = categoriesCurveValue(f.curve, value.cat);
      else usable = false;
    }
    const noData = !usable;
    if (usable) {
      weightSum += f.weight;
      weightedBps += achievedBps * f.weight;
      dataCount += 1;
    }
    details.push({
      metric: f.metric, label: METRIC_META[f.metric].label, raw: formatRaw(f.metric, value),
      achievedBps, weight: f.weight, points: 0, noData,
    });
  }

  if (anyInsufficient) return { dimension, score: null, state: 'insufficient', factors: details };
  if (dataCount === 0) return { dimension, score: null, state: 'noData', factors: details };

  // 归一:分数 = 加权达成率(bps)/100;因子贡献 points 同口径回填。
  const score = Math.round(weightedBps / weightSum / 100);
  for (const d of details) {
    if (!d.noData) d.points = Math.round((d.achievedBps * d.weight) / weightSum / 100);
  }
  return { dimension, score: Math.max(0, Math.min(100, score)), state: 'ok', factors: details };
}

// ── 价值档 ────────────────────────────────────────────────────────────────────
export function valueBandOf(score: number | null, bands: ProfileConfig['valueBands']): ValueBand {
  if (score == null) return 'none';
  if (score >= bands.S) return 'S';
  if (score >= bands.A) return 'A';
  if (score >= bands.B) return 'B';
  return 'C';
}

/** 价值轴整体求值(含「—」规则:从未充值且从未下注 = noData → band none)。 */
export function scoreValueAxis(config: ProfileConfig, lookup: MetricLookup, ctx: UserCtx): AxisResult {
  if (!ctx.everDeposited && !ctx.everBet) {
    return { dimension: 'value', score: null, band: 'none', state: 'noData', factors: [] };
  }
  const r = scoreDimension('value', config, lookup, ctx);
  return { ...r, band: valueBandOf(r.score, config.valueBands) };
}

/** 安全轴:100 − 风险分,纯展示换算(雷达语法"面积大=好");明细入口跳既有风险画像。 */
export function safetyAxisOf(riskScore: number): AxisResult {
  const score = Math.max(0, Math.min(100, 100 - riskScore));
  return { dimension: 'safety', score, state: 'ok', factors: [] };
}

// ── 生命周期状态机(顺序判定命中即止,顺序即优先级;阈值全部来自配置) ─────────────
export function lifecycleOf(cfg: ProfileConfig['lifecycle'], ctx: UserCtx): LifecycleKey {
  if (ctx.tenureDays <= cfg.newDays) return 'new';
  if (!ctx.everBet || ctx.daysSinceLastBet == null) return 'inactive';
  if (ctx.daysSinceLastBet > cfg.churnDays) return 'churned';
  // 衰退:近窗活跃 < 前窗 × 比例(整数比较,无浮点);前窗为 0 时不构成"腰斩"。
  if (ctx.activeDaysPrev > 0 && ctx.activeDaysRecent * 100 < ctx.activeDaysPrev * cfg.declineRatioPct) return 'declining';
  if (ctx.tenureDays > cfg.matureMinDays && ctx.activeDays30 >= cfg.matureActiveDays) return 'mature';
  return 'growing';
}

// ── 维度字典(运营可读性的单一事实源:雷达 ⓘ、抽屉卡、配置页口径说明全部由此渲染) ──
export interface DimensionDictEntry {
  key: DimensionKey | 'safety';
  label: string;
  question: string;     // 这根轴回答什么问题(人话)
  scoreMeaning: string; // 分数怎么读
}

export const DIMENSION_DICT: Record<DimensionKey | 'safety', DimensionDictEntry> = {
  value: { key: 'value', label: '价值', question: '他值多少钱 —— 综合净存款、盈利贡献与活跃度的商业价值', scoreMeaning: '0-100,按档位线映射为 S/A/B/C;从未充值且从未下注显示「—」' },
  activity: { key: 'activity', label: '活跃', question: '他现在热不热 —— 近 30 天的下注频次与新鲜度', scoreMeaning: '0-100,越高越活跃;从未下注显示无数据' },
  safety: { key: 'safety', label: '安全', question: '和他做生意稳不稳 —— 由风险分反转而来(分低 = 风险高)', scoreMeaning: '100 − 风险分;点开可看风险因子明细。其余场合仍叫风险档、原方向' },
  bonusHealth: { key: 'bonusHealth', label: '奖金健康', question: '营销钱花在他身上回不回本 —— 拿奖后的真实行为', scoreMeaning: '0-100,越高说明奖励有效;从未拿奖显示无数据,终态奖金不足 3 笔显示数据不足' },
  stickiness: { key: 'stickiness', label: '资金黏性', question: '钱在平台留不留得住 —— 提现节奏与在库余额', scoreMeaning: '0-100,越高越黏。仅供运营参考,不是提现审核依据' },
};

export const LIFECYCLE_DICT: Record<LifecycleKey, { label: string; desc: string }> = {
  new: { label: '新手', desc: '注册未满新手期' },
  inactive: { label: '未激活', desc: '注册已过新手期但从未下注' },
  churned: { label: '流失', desc: '超过流失窗未下注' },
  declining: { label: '衰退', desc: '下注频次较前一窗口明显下滑' },
  mature: { label: '成熟', desc: '注册较久且保持稳定活跃' },
  growing: { label: '成长', desc: '有活跃,处于爬坡阶段' },
};

export const VALUE_BAND_DICT: Record<ValueBand, { label: string; desc: string }> = {
  S: { label: 'S', desc: '核心高价值,优先维护' },
  A: { label: 'A', desc: '高价值' },
  B: { label: 'B', desc: '中坚' },
  C: { label: 'C', desc: '低贡献(有过充值或下注)' },
  none: { label: '—', desc: '空号:从未充值且从未下注,不参与圈人' },
};

export { metricValueKey };
