import 'server-only';
import { prisma } from '../prisma';
import { tenantTzOffsetMin } from '../tenant';
import { usageMonthKey } from './period';

// 大模型用量流水的归档(2026-08-02,PRD §3.8)。
//
// ── 为什么保留期与表同批交付 ──────────────────────────────────────────────
// `LlmUsage` 是**逐次调用一行、只增不删**的表。上一批(行为埋点)刚立过规矩:
// 只增不删的表,保留策略必须与表同批交付 —— 漏了的形态是表无限涨,
// 而且**没有任何信号**,直到某天磁盘满或者查询开始超时。
// 写 PRD 时我又漏了一次,第二轮自审才补上;这里是那条的兑现。
//
// ── 范式复用,不另写一套 ──────────────────────────────────────────────────
// 与 `analyticsArchive` 同一形态:分块加载 → 聚合 → **按 id 删**(不是按窗口条件删)。
// 按窗口条件删会把"本轮还没聚合到的行"一起删掉 —— 那是分块归档的经典陷阱。

export const USAGE_RETENTION_DAYS = 90;
const CHUNK = 5_000;

export interface LlmArchiveSummary {
  scanned: number;
  archivedRows: number;   // 写进/合并进月表的行数
  deleted: number;
  batches: number;
}

export function usageRetentionDays(): number {
  const v = Number(process.env.LLM_USAGE_RETENTION_DAYS);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : USAGE_RETENTION_DAYS;
}

/**
 * 把超过保留期的明细聚合进 `LlmUsageMonth` 并删掉明细。
 *
 * 聚合键 = (租户, 自然月, 供应商, 模型, feature) —— 与 PRD §3.8 一致。
 * 月份用**租户自己的时区**算(与上限口径同一个函数),否则归档后的月度数字
 * 会和租户在配置页上看到的那个月对不上。
 */
export async function archiveLlmUsage(now = new Date(), maxBatches = 20): Promise<LlmArchiveSummary> {
  const cutoff = new Date(now.getTime() - usageRetentionDays() * 86_400_000);
  const sum: LlmArchiveSummary = { scanned: 0, archivedRows: 0, deleted: 0, batches: 0 };

  // 租户时区表:一次查完,别在循环里逐行查租户
  const tenants = await prisma.tenant.findMany();
  const tzBy = new Map(tenants.map((t) => [t.id, tenantTzOffsetMin(t)]));

  for (let b = 0; b < maxBatches; b++) {
    const rows = await prisma.llmUsage.findMany({
      where: { createdAt: { lt: cutoff } },
      orderBy: { createdAt: 'asc' },
      take: CHUNK,
      select: {
        id: true, tenantId: true, provider: true, model: true, feature: true,
        inputTokens: true, outputTokens: true, ok: true, createdAt: true,
      },
    });
    if (rows.length === 0) break;
    sum.batches++;
    sum.scanned += rows.length;

    type Agg = { calls: number; failures: number; input: bigint; output: bigint };
    const buckets = new Map<string, Agg & { tenantId: string; monthKey: string; provider: string; model: string; feature: string }>();
    for (const r of rows) {
      const tz = tzBy.get(r.tenantId) ?? 480;
      const monthKey = usageMonthKey(r.createdAt, tz);
      // 分隔符用**转义写法**:第一版写成了裸 NUL 字节,`test/capture.test.ts` 当场抓住 ——
      // 裸 NUL 会让 grep / file 把整个源文件当成二进制,这个文件就在所有源码扫描里
      // 变成盲区(项目为此栽过一次,#195)。
      const k = [r.tenantId, monthKey, r.provider, r.model, r.feature].join('\u0001');
      const cur = buckets.get(k) ?? {
        tenantId: r.tenantId, monthKey, provider: r.provider, model: r.model, feature: r.feature,
        calls: 0, failures: 0, input: 0n, output: 0n,
      };
      cur.calls += 1;
      if (!r.ok) cur.failures += 1;
      cur.input += BigInt(r.inputTokens);
      cur.output += BigInt(r.outputTokens);
      buckets.set(k, cur);
    }

    // 聚合与删除同一个事务:中途崩了要么都在要么都不在,
    // **绝不能出现"删了明细但没聚合"** —— 那是数据凭空消失。
    await prisma.$transaction(async (tx) => {
      for (const v of buckets.values()) {
        await tx.llmUsageMonth.upsert({
          where: {
            tenantId_monthKey_provider_model_feature: {
              tenantId: v.tenantId, monthKey: v.monthKey, provider: v.provider, model: v.model, feature: v.feature,
            },
          },
          create: {
            tenantId: v.tenantId, monthKey: v.monthKey, provider: v.provider, model: v.model, feature: v.feature,
            calls: v.calls, failures: v.failures, inputTokens: v.input, outputTokens: v.output,
          },
          update: {
            calls: { increment: v.calls }, failures: { increment: v.failures },
            inputTokens: { increment: v.input }, outputTokens: { increment: v.output },
          },
        });
      }
      // **按 id 删**,不是按 createdAt < cutoff 删 —— 后者会连本轮没取到的行一起删掉
      const del = await tx.llmUsage.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
      sum.deleted += del.count;
    });
    sum.archivedRows += buckets.size;
    if (rows.length < CHUNK) break;
  }
  return sum;
}
