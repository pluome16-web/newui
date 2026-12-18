import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { writeAudit } from './audit';
import { ACCOUNT_CURRENCY } from './money';
import { openOrRecur } from './reconExceptions';
import { reconExceptionKind } from './reconExceptionSpec';
import {
  matchStatementLines, statementExceptionKindOf, statementExceptionDedupeKey,
  type StatementLineInput, type StatementOrderInput, type StatementLineResult, type StatementOutcome,
} from './reconStatementSpec';
import { candidateWindowMs } from './reconRuleRegistry';

/**
 * 结算导入(流水文件核对)· 服务层(T5 第②段,战役「对账优化」)。**`server-only`**。
 *
 * PO 定了(D-414 ④):流水只做只读核对,逐行标结果,对不上的进差错台,**一分不入账** ——
 * 这条路径**从不调 `postJournal`/`creditFiatDeposit`,不改 `DepositOrder` 的任何列**
 * (`test/reconExceptionImportGuard.test.ts` 钉着传递 import 到不了记账执行层)。
 *
 * 判定口径全部来自纯层 `reconStatementSpec.ts`;本文件只负责查数据、把结论落库、留痕 ——
 * 与 `reconExceptions.ts` 之于 `reconExceptionSpec.ts` 同一分层方式。
 *
 * **整批一个事务**(PRD §3.8):批次、行、`ReconMatch`(MATCHED)、差错单(其余四种结果)同生同死。
 */

export interface StatementImportCtx {
  tenantId: string;
  /** 上传这批流水的运营(`Operator.id`);历史批次 / 脚本调用可以为空。 */
  operatorId: string | null;
  actorLabel: string;
  ip?: string;
}

export interface StatementImportLine {
  reference: string;
  amount: string;
  currency: string;
}

export interface StatementImportInput {
  channel: string;
  fileSource: string;
  lines: StatementImportLine[];
}

export interface StatementImportLineOut {
  reference: string; amount: string; currency: string;
  outcome: StatementOutcome; matchedOrderId: string | null; reason: string | null;
}

export interface StatementImportOutcome {
  batchId: string;
  total: number;
  counts: Record<StatementOutcome, number>;
  lines: StatementImportLineOut[];
}

const ORDER_SELECT = {
  id: true, payerRef: true, status: true, requestedAmount: true, requestedCurrency: true,
  metadata: true, channel: true, createdAt: true, creditedUsdCents: true,
} as const;

type OrderRow = Prisma.DepositOrderGetPayload<{ select: typeof ORDER_SELECT }>;

function toOrderInput(o: OrderRow): StatementOrderInput {
  return {
    id: o.id, payerRef: o.payerRef, status: o.status, requestedAmount: o.requestedAmount,
    requestedCurrency: o.requestedCurrency, metadata: o.metadata, channel: o.channel,
    createdAt: o.createdAt, creditedUsdCents: o.creditedUsdCents,
  };
}

/** 内部分组:一条待建的差错单(多行归并到同一 dedupeKey 时只建/复现一次)。 */
interface ExceptionGroup {
  kind: 'amount_diff' | 'awaiting_credit' | 'suspense' | 'double_claim';
  dedupeKey: string;
  orderId: string | null;
  lineDbIds: string[];
  refs: string[];
  sample: StatementLineResult;
}

const EMPTY_COUNTS = (): Record<StatementOutcome, number> => ({
  MATCHED: 0, AMOUNT_MISMATCH: 0, AWAITING_CREDIT: 0, SUSPENSE: 0, DOUBLE_CLAIM: 0,
});

export async function importSettlementStatement(ctx: StatementImportCtx, input: StatementImportInput): Promise<StatementImportOutcome> {
  const { tenantId } = ctx;
  const lineInputs: StatementLineInput[] = input.lines.map((l, i) => ({
    id: `L${i}`, reference: l.reference, amount: l.amount, currency: l.currency, occurredAt: null,
  }));

  // 主匹配:按引用(订单 id 或 payerRef)查本租户全部法币订单(含 SGPay,method: 'FIAT' 本就含它)。
  const refs = [...new Set(lineInputs.map((l) => l.reference).filter(Boolean))];
  const refOrders = refs.length === 0 ? [] : await prisma.depositOrder.findMany({
    where: { tenantId, method: 'FIAT', OR: [{ id: { in: refs } }, { payerRef: { in: refs } }] },
    select: ORDER_SELECT,
  });

  // 挂账候选池:只在有行带时间戳时才查(当前解析格式不带时间,这段今天恒为空查询 —— 为将来带
  // 时间戳的格式预留,见 reconStatementSpec.ts 文件头说明)。
  let candidatePool: OrderRow[] = [];
  const withTime = lineInputs.filter((l) => l.occurredAt);
  if (withTime.length > 0) {
    // 与 reconStatementSpec.ts 的纯层判定读同一份登记表(D08),两处口径必须是同一个数字。
    const windowMs = candidateWindowMs('D08');
    const times = withTime.map((l) => l.occurredAt!.getTime());
    const from = new Date(Math.min(...times) - windowMs);
    const to = new Date(Math.max(...times) + windowMs);
    candidatePool = await prisma.depositOrder.findMany({
      where: { tenantId, method: 'FIAT', channel: input.channel, createdAt: { gte: from, lte: to } },
      select: ORDER_SELECT,
    });
  }

  const orderMap = new Map<string, StatementOrderInput>();
  for (const o of [...refOrders, ...candidatePool]) orderMap.set(o.id, toOrderInput(o));

  // 已被更早批次(此刻已落库的历史行)MATCHED / AMOUNT_MISMATCH 认领的订单。
  const claimedRows = await prisma.settlementLine.findMany({
    where: { tenantId, outcome: { in: ['MATCHED', 'AMOUNT_MISMATCH'] }, matchedOrderId: { not: null } },
    select: { matchedOrderId: true },
  });
  const claimedOrderIds = new Set(claimedRows.map((r) => r.matchedOrderId!));

  const results = matchStatementLines({
    lines: lineInputs, channel: input.channel, orders: [...orderMap.values()], claimedOrderIds,
  });
  const byLineId = new Map(results.map((r) => [r.lineId, r]));

  return prisma.$transaction(async (tx) => {
    const batch = await tx.settlementBatch.create({
      data: {
        tenantId, channel: input.channel, source: input.fileSource, operatorId: ctx.operatorId,
        lines: {
          create: lineInputs.map((l) => {
            const r = byLineId.get(l.id)!;
            return {
              tenantId, currency: l.currency, amount: l.amount, reference: l.reference,
              matched: r.outcome === 'MATCHED', matchedOrderId: r.matchedOrderId, outcome: r.outcome,
            };
          }),
        },
      },
      include: { lines: true },
    });
    // Prisma 按输入顺序建行,`batch.lines[i]` 对应 `lineInputs[i]`(与 `create` 数组顺序一致)。
    const dbLineIds = batch.lines.map((l) => l.id);

    const counts = EMPTY_COUNTS();
    const outLines: StatementImportLineOut[] = [];
    const exGroups = new Map<string, ExceptionGroup>();
    const matchedByOrder = new Map<string, { lineDbIds: string[]; refs: string[] }>();

    for (let i = 0; i < lineInputs.length; i++) {
      const l = lineInputs[i];
      const r = byLineId.get(l.id)!;
      counts[r.outcome]++;
      outLines.push({ reference: l.reference, amount: l.amount, currency: l.currency, outcome: r.outcome, matchedOrderId: r.matchedOrderId, reason: r.reason });

      if (r.outcome === 'MATCHED') {
        if (r.matchedOrderId) {
          const g = matchedByOrder.get(r.matchedOrderId) ?? { lineDbIds: [], refs: [] };
          g.lineDbIds.push(dbLineIds[i]);
          g.refs.push(l.reference);
          matchedByOrder.set(r.matchedOrderId, g);
        }
        continue;
      }

      const kind = statementExceptionKindOf(r.outcome);
      // 事实键只在纯层拼一次(T11a:历史批次明细按同一个函数反查关联差错单)。
      const dedupeKey = statementExceptionDedupeKey({
        outcome: r.outcome, matchedOrderId: r.matchedOrderId,
        channel: input.channel, reference: l.reference, currency: l.currency, amount: l.amount,
      });
      const existing = exGroups.get(dedupeKey);
      if (existing) {
        existing.lineDbIds.push(dbLineIds[i]);
        existing.refs.push(l.reference);
      } else {
        exGroups.set(dedupeKey, { kind, dedupeKey, orderId: r.matchedOrderId, lineDbIds: [dbLineIds[i]], refs: [l.reference], sample: r });
      }
    }

    // MATCHED → ReconMatch(by: SYSTEM);多对一时 shape = MANY_TO_ONE,金额两边相等(§4「MATCHED 的行写 ReconMatch」)。
    for (const [orderId, g] of matchedByOrder) {
      const order = orderMap.get(orderId)!;
      await tx.reconMatch.create({
        data: {
          tenantId, dimension: 'D08',
          externalRefs: g.refs, oursRefs: [orderId],
          shape: g.lineDbIds.length > 1 ? 'MANY_TO_ONE' : 'ONE_TO_ONE', by: 'SYSTEM',
          operatorId: ctx.operatorId,
          oursAmountMinor: order.creditedUsdCents, theirsAmountMinor: order.creditedUsdCents, amountUnit: ACCOUNT_CURRENCY,
        },
      });
    }

    // 其余四种结果 → 差错台(D08),同一事务、按 tx 传入,不许「批次落了、差错单没建」。
    for (const g of exGroups.values()) {
      const order = g.orderId ? orderMap.get(g.orderId) ?? null : null;
      await openOrRecur({
        tenantId, source: 'SYSTEM', dimension: 'D08', kind: reconExceptionKind(g.kind), dedupeKey: g.dedupeKey,
        oursSnapshot: order
          ? { orderId: order.id, status: order.status, requestedAmount: order.requestedAmount, requestedCurrency: order.requestedCurrency, creditedUsdCents: order.creditedUsdCents.toString() }
          : null,
        theirsSnapshot: {
          batchId: batch.id, channel: input.channel, source: input.fileSource,
          lines: g.refs.map((ref, idx) => ({ reference: ref, lineId: g.lineDbIds[idx] })),
          ...(g.sample.candidates ? { _candidates: g.sample.candidates } : {}),
        },
        diffMinor: g.kind === 'amount_diff' ? g.sample.diffUsdCents : null,
        diffUsdCents: g.kind === 'amount_diff' ? g.sample.diffUsdCents : null,
        diffUnit: g.kind === 'amount_diff' ? ACCOUNT_CURRENCY : null,
        orderId: g.orderId, settlementLineId: g.lineDbIds[0],
        actor: null, actorLabel: '系统',
        tx,
      });
    }

    // 全批没有任何一行需要人跟进 → 批次标「已对平」;否则保持 OPEN(读它决定要不要点进差错台)。
    // 这是本单的判断:历史「RECONCILED = 整批已入账」的含义在只读核对下不再适用,改为「整批全部匹配」。
    if (lineInputs.length > 0 && counts.AMOUNT_MISMATCH + counts.AWAITING_CREDIT + counts.SUSPENSE + counts.DOUBLE_CLAIM === 0) {
      await tx.settlementBatch.update({ where: { id: batch.id }, data: { status: 'RECONCILED' } });
    }

    await writeAudit({
      tenantId, actorLabel: ctx.actorLabel, action: 'settlement.statement.imported',
      targetType: 'settlement', targetId: batch.id,
      metadata: { channel: input.channel, source: input.fileSource, total: lineInputs.length, ...counts },
      ...(ctx.ip ? { ip: ctx.ip } : {}),
      tx,
    });

    return { batchId: batch.id, total: lineInputs.length, counts, lines: outLines };
  });
}
