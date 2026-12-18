import 'server-only';
import { prisma } from '../prisma';
import { tenantTzOffsetMin } from '../tenant';
import type { Tenant } from '@prisma/client';
import { usageMonthKey, monthWindow } from './period';

// 大模型用量流水与月度上限(2026-08-02,PRD §3.7 / §3.8)。
//
// ── 一个查询,两个消费方 ──────────────────────────────────────────────────
// 「本月已用」这个数有两个去处:① 超限判定 ② 后台配置页给租户看。
// **必须是同一个函数**(`monthUsage`)—— 两处各算一遍的话,租户看到的数字和
// 拦他的那个数字迟早对不上,而那种时候没人说得清哪个是对的。
//
// ── feature 为什么是常量表 ────────────────────────────────────────────────
// 与 `eventTypes` 同一范式:自由文本会漂(`campaign-ai` / `campaignAI` 各写各的),
// 月底想知道"哪个功能花了钱"就分不动了。拼错在这里是**编译期**错误。

/** 调用方标识。加新 AI 功能 = 在这里加一条。 */
export const LLM_FEATURES = {
  /** 后台配置页的「测试连接」—— 它同样花租户的钱,所以同样记流水 */
  test: '连接测试',
  /** 将来:大白话建活动 */
  campaignDraft: '活动草稿生成',
  /** 玩家画像摘要(2026-08-02 交付,第一个真正的 AI 功能) */
  profileSummary: '画像摘要',
} as const;
export type LlmFeature = keyof typeof LLM_FEATURES;

/** 平台默认上限(部署方可调)。**未配 ≠ 不限** —— 见下方 `capsFor` 的注释。 */
const DEFAULT_MONTHLY_CALLS = 2_000;
const DEFAULT_MONTHLY_TOKENS = 5_000_000;

export interface MonthUsage {
  monthKey: string;
  calls: number;
  failures: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface UsageCaps {
  maxCalls: number;   // 0 = 不限
  maxTokens: number;  // 0 = 不限
}

/**
 * 本月已用。**唯一口径** —— 超限判定与后台展示都调它。
 *
 * 归档会把 90 天前的明细聚合掉,所以这里要把明细与归档两段加起来;
 * 只数明细的话,月初跑完归档之后用量会突然"变少",上限凭空多出一截。
 * (当月的数据不可能被归档,但**跨月的归档边界**上这条仍然承重,而且
 * 将来若把保留期调短到 30 天以内,不加这段就是一个静默的上限失效。)
 */
export async function monthUsage(tenant: Tenant, now = new Date()): Promise<MonthUsage> {
  const tz = tenantTzOffsetMin(tenant);
  const monthKey = usageMonthKey(now, tz);
  const { start, end } = monthWindow(monthKey, tz);

  const [live, archived] = await Promise.all([
    prisma.llmUsage.aggregate({
      where: { tenantId: tenant.id, createdAt: { gte: start, lt: end } },
      _count: { _all: true },
      _sum: { inputTokens: true, outputTokens: true },
    }),
    prisma.llmUsageMonth.aggregate({
      where: { tenantId: tenant.id, monthKey },
      _sum: { calls: true, failures: true, inputTokens: true, outputTokens: true },
    }),
  ]);
  const liveFailures = await prisma.llmUsage.count({
    where: { tenantId: tenant.id, createdAt: { gte: start, lt: end }, ok: false },
  });

  const inputTokens = (live._sum.inputTokens ?? 0) + Number(archived._sum.inputTokens ?? 0n);
  const outputTokens = (live._sum.outputTokens ?? 0) + Number(archived._sum.outputTokens ?? 0n);
  return {
    monthKey,
    calls: live._count._all + (archived._sum.calls ?? 0),
    failures: liveFailures + (archived._sum.failures ?? 0),
    inputTokens, outputTokens, totalTokens: inputTokens + outputTokens,
  };
}

/**
 * 该租户的上限。
 *
 * **未配 = 平台默认,不是"不限"**(PRD §3.7③)。理由:这道闸防的是**我方代码
 * 失控循环调用**把租户账单刷爆 —— 租户没配不等于他愿意被我们的 bug 刷爆。
 * **显式填 0 = 不限**,这与人工调额上限(`adjustLimits`)同一口径,不发明第二种。
 */
export function capsFor(tenant: Tenant): UsageCaps {
  const cfg = (tenant.config as Record<string, unknown> | null)?.llm as Record<string, unknown> | undefined;
  const pick = (v: unknown, dflt: number): number => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return dflt; // 未配 / 非法 → 平台默认
    return Math.floor(v); // 0 原样保留 = 不限
  };
  return {
    maxCalls: pick(cfg?.maxCallsPerMonth, Number(process.env.LLM_DEFAULT_MONTHLY_CALLS) || DEFAULT_MONTHLY_CALLS),
    maxTokens: pick(cfg?.maxTokensPerMonth, Number(process.env.LLM_DEFAULT_MONTHLY_TOKENS) || DEFAULT_MONTHLY_TOKENS),
  };
}

export interface CapVerdict {
  ok: boolean;
  reason?: string;
  usage: MonthUsage;
  caps: UsageCaps;
}

/**
 * 上限检查。
 *
 * **并发下允许小幅超出**(PRD §3.7④,显式接受):判定读的是已落库的流水,
 * 两次并发调用可能都从闸下通过。这不是资金闸,超出一两次调用无资损;
 * 做成严格闸要对流水加锁,每次调用都付一次锁的代价,划不来。
 * 写在这里免得将来有人当缺陷修。
 */
export async function checkCaps(tenant: Tenant, now = new Date()): Promise<CapVerdict> {
  const usage = await monthUsage(tenant, now);
  const caps = capsFor(tenant);
  if (caps.maxCalls > 0 && usage.calls >= caps.maxCalls) {
    return { ok: false, usage, caps, reason: `本月调用次数已达上限(${usage.calls} / ${caps.maxCalls} 次)` };
  }
  if (caps.maxTokens > 0 && usage.totalTokens >= caps.maxTokens) {
    return { ok: false, usage, caps, reason: `本月 token 用量已达上限(${usage.totalTokens} / ${caps.maxTokens})` };
  }
  return { ok: true, usage, caps };
}

/**
 * 记一条流水。**失败的调用也记** —— 失败同样花钱,不记的话账是错的。
 *
 * 不抛错:记流水失败不该把业务调用也带崩(那是拿观测性去换可用性的反面)。
 * 但**也不静默吞** —— 打到控制台错误流,让它至少能被发现。
 */
export async function recordUsage(args: {
  tenantId: string; provider: string; model: string; feature: LlmFeature;
  inputTokens?: number; outputTokens?: number; ms: number; ok: boolean; error?: string;
}): Promise<void> {
  try {
    await prisma.llmUsage.create({
      data: {
        tenantId: args.tenantId, provider: args.provider, model: args.model, feature: args.feature,
        inputTokens: args.inputTokens ?? 0, outputTokens: args.outputTokens ?? 0,
        ms: args.ms, ok: args.ok,
        // 错误文本截断:供应商偶尔会把整个请求回显在错误里,那就等于把上下文
        // 又写进了我们自己的库(数据红线的后门)。截断 + 只留前半段。
        error: args.error ? args.error.slice(0, 500) : null,
      },
    });
  } catch (e) {
    console.error('[llm] 用量流水写入失败(调用本身不受影响):', (e as Error).message);
  }
}
