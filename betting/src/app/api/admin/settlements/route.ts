import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { importSettlementStatement } from '@/lib/reconStatementImport';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// List settlement batches (reconciliation history) — 带五种只读核对结果各多少行的计数。
// 历史批次(outcome 全空,改造前导入即入账时期落库的)在计数之外单独标出。
export async function GET() {
  try {
    const { tenantFilter } = await adminScope('recon.manage', { tenantOnly: true });
    const batches = await prisma.settlementBatch.findMany({
      where: { ...tenantFilter },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { lines: { select: { outcome: true } } },
    });
    return jsonOk({
      batches: batches.map((b) => {
        const legacy = b.lines.length > 0 && b.lines.every((l) => l.outcome === null);
        const counts = { MATCHED: 0, AMOUNT_MISMATCH: 0, AWAITING_CREDIT: 0, SUSPENSE: 0, DOUBLE_CLAIM: 0 };
        for (const l of b.lines) if (l.outcome && l.outcome in counts) counts[l.outcome as keyof typeof counts]++;
        return {
          id: b.id, channel: b.channel, source: b.source, status: b.status, createdAt: b.createdAt,
          total: b.lines.length, legacy, counts,
        };
      }),
    });
  } catch (e) {
    return handleError(e);
  }
}

const schema = z.object({
  channel: z.string().min(1),
  source: z.string().min(1),
  lines: z.array(z.object({
    currency: z.string(),
    amount: z.string(),
    reference: z.string().min(1), // order id or payer ref to match on
  })).min(1),
});

/**
 * 导入一份结算文件(银行 / 渠道流水)——**只读核对,一分不入账**(D-414 ④,PO 2026-09-22 定,§3.8)。
 * 逐行按订单 id / 付款参考匹配本租户全部法币订单(含 SGPay),标「已匹配 / 金额不符 / 待到账 / 挂账 / 重复认领」;
 * 对不上的进差错台。要给玩家入账,运营自己去「确认到账」入口,走那一行的闸(`.claude/rules/money-and-ledger.md`)。
 *
 * 判定 / 落库都在 `reconStatementImport.ts`(纯层判定见 `reconStatementSpec.ts`),路由只剩权限与解析。
 * 只读不需要审批闸、不需要原因(与改造前的入账支相比,少了这两样正是「只读」的体现)。
 */
export async function POST(req: Request) {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const tenantId = operator.tenantId!;
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');

    const out = await importSettlementStatement(
      { tenantId, operatorId: operator.id, actorLabel: operator.email },
      { channel: parsed.data.channel, fileSource: parsed.data.source, lines: parsed.data.lines },
    );
    return jsonOk(out);
  } catch (e) {
    return handleError(e);
  }
}
