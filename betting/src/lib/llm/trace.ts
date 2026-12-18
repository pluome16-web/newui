import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from '../prisma';
import type { LlmFeature } from './usage';

// AI 调用留痕(2026-08-02,画像摘要批)。
//
// ── 为什么它必须与第一个 AI 功能同批,而不是等以后 ────────────────────────
// AI 说错了话,得能查出**当时喂了什么、它答了什么**。等到第三个 AI 功能才补,
// 前两个功能的历史已经丢了 —— 而**恰恰是早期的错例最值得复盘**:
// 那时候提示词还没打磨过,出的问题最有信息量。
//
// ── 与用量流水的分工 ────────────────────────────────────────────────────
// `LlmUsage` 回答「花了多少」(要按月聚合、保留 90 天);
// `LlmTrace` 回答「它当时说了什么」(存全文、体积大、保留 30 天、聚合了就没意义)。
// 两件事保留期与形态都不同,所以是两张表而不是一张。

export const TRACE_RETENTION_DAYS = 30;
const CHUNK = 2_000;

export function traceRetentionDays(): number {
  const v = Number(process.env.LLM_TRACE_RETENTION_DAYS);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : TRACE_RETENTION_DAYS;
}

/**
 * 写一条留痕。**失败的调用也写** —— 失败那次往往才是要查的那次。
 *
 * 与用量流水同一原则:写留痕失败不该把业务调用带崩,但**也不静默吞**。
 */
export async function recordTrace(args: {
  tenantId: string;
  feature: LlmFeature;
  promptVersion: number;
  /** 已脱敏的上下文(白名单构建器的产出)。**绝不传原始行** */
  input: unknown;
  output?: string | null;
  provider: string;
  model: string;
  ms: number;
  ok: boolean;
  error?: string | null;
}): Promise<void> {
  try {
    await prisma.llmTrace.create({
      data: {
        tenantId: args.tenantId, feature: args.feature, promptVersion: args.promptVersion,
        input: (args.input ?? {}) as Prisma.InputJsonValue,
        // 输出截断:模型偶尔会吐超长内容,留痕是给人看的,几千字之后没有阅读价值
        output: args.output ? args.output.slice(0, 4_000) : null,
        provider: args.provider, model: args.model, ms: args.ms, ok: args.ok,
        error: args.error ? args.error.slice(0, 500) : null,
      },
    });
  } catch (e) {
    console.error('[llm] 留痕写入失败(调用本身不受影响):', (e as Error).message);
  }
}

export interface TraceArchiveSummary { deleted: number; batches: number }

/**
 * 清理超期留痕。**直接删,不聚合** —— 留痕的价值全在原文里,
 * 聚合成计数之后它就变成了用量表的劣质副本,而用量表已经有了。
 */
export async function archiveLlmTraces(now = new Date(), maxBatches = 20): Promise<TraceArchiveSummary> {
  const cutoff = new Date(now.getTime() - traceRetentionDays() * 86_400_000);
  const sum: TraceArchiveSummary = { deleted: 0, batches: 0 };
  for (let b = 0; b < maxBatches; b++) {
    const rows = await prisma.llmTrace.findMany({
      where: { createdAt: { lt: cutoff } }, take: CHUNK, select: { id: true },
    });
    if (rows.length === 0) break;
    sum.batches++;
    // 按 id 删(与用量归档同一理由:按窗口条件删会连本轮没取到的行一起删)
    const del = await prisma.llmTrace.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
    sum.deleted += del.count;
    if (rows.length < CHUNK) break;
  }
  return sum;
}

/**
 * 读留痕列表。**必须带租户作用域** —— 这是租户自己花钱产生的内容,
 * 平台超管没有读它的业务理由(与密钥同口径)。
 */
export async function listTraces(tenantId: string, limit = 50) {
  return prisma.llmTrace.findMany({
    where: { tenantId },
    orderBy: { createdAt: 'desc' },
    take: Math.min(Math.max(1, limit), 200),
  });
}
