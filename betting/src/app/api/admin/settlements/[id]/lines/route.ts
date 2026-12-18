import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { statementExceptionDedupeKey, type StatementOutcome } from '@/lib/reconStatementSpec';

const NON_MATCHED = new Set<string>(['AMOUNT_MISMATCH', 'AWAITING_CREDIT', 'SUSPENSE', 'DOUBLE_CLAIM']);

/**
 * 一个历史对账批次的逐行结果(T11a,战役「对账优化」「法币渠道对账」页 · 流水文件核对页签)。**只读**。
 *
 * 此前逐行结果只在导入那一次的响应里出现,之后再也看不到;行本身一直在库里(`SettlementLine.outcome` /
 * `matchedOrderId`),这里只是把它读出来。
 *
 * - **租户作用域**:批次按 `(id, tenantId)` 取,租户只信会话;别的租户的批次 id 与不存在的 id 一律 404
 *   (不区分,免得拿 id 探测别家有没有这个批次)。
 * - **关联差错单**:按导入落库时同一个事实键函数(`statementExceptionDedupeKey`)反查。不读
 *   `ReconException.settlementLineId` —— 那一列只记开单那一行,后来批次复现同一件事时找不到。
 * - **不截断**:一个批次 = 一份流水文件,运营要看全;不加 `take`(批次行数由导入那一次决定)。
 */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const tenantId = operator.tenantId!;
    const batch = await prisma.settlementBatch.findFirst({
      where: { id: params.id, tenantId },
      select: { id: true, channel: true, source: true, status: true, createdAt: true },
    });
    if (!batch) return jsonError('对账批次不存在', 404);

    const lines = await prisma.settlementLine.findMany({
      where: { batchId: batch.id, tenantId },
      // 同一批的行在一个 create 里建出,createdAt 常常相同 —— 再按 id 定序(cuid 按生成先后递增,与导入顺序一致)。
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, reference: true, amount: true, currency: true, outcome: true, matchedOrderId: true },
    });

    const keyOf = new Map<string, string>();
    for (const l of lines) {
      if (!l.outcome || !NON_MATCHED.has(l.outcome)) continue;
      keyOf.set(l.id, statementExceptionDedupeKey({
        outcome: l.outcome as Exclude<StatementOutcome, 'MATCHED'>, matchedOrderId: l.matchedOrderId,
        channel: batch.channel, reference: l.reference ?? '', currency: l.currency, amount: l.amount,
      }));
    }
    const keys = [...new Set(keyOf.values())];
    const exceptions = keys.length === 0 ? [] : await prisma.reconException.findMany({
      where: { tenantId, dedupeKey: { in: keys } },
      select: { id: true, dedupeKey: true },
    });
    const exByKey = new Map(exceptions.map((e) => [e.dedupeKey, e.id]));

    return jsonOk({
      batch,
      lines: lines.map((l) => {
        const key = keyOf.get(l.id);
        return {
          id: l.id, reference: l.reference, amount: l.amount, currency: l.currency,
          outcome: l.outcome, matchedOrderId: l.matchedOrderId,
          exceptionId: key ? exByKey.get(key) ?? null : null,
        };
      }),
    });
  } catch (e) {
    return handleError(e);
  }
}
