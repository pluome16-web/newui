import 'server-only';
import type { ReconMatchShape } from '@prisma/client';
import { prisma } from './prisma';
import { writeAudit, writeRejectionAudit } from './audit';
import { DomainError } from './domainError';
import { ACCOUNT_CURRENCY, fromMinorUnits } from './money';
import { lineIdsToUsdCents } from './reconExceptionLineUsd';
import { openOrRecur, ReconExceptionConflictError } from './reconExceptions';
import { closeReasonAppliesToKind } from './reconExceptionSpec';

/**
 * 「人工配对」建配对(T34,战役「对账优化」)。挂账 / 候选匹配 / 多对一(§3.0.2)的差错单,
 * 运营把外部一项或多项(T5 产出的 `theirsSnapshot.lines`)配上我方一张**已入账**订单。
 *
 * **本卡只支持「我方一张订单 ↔ 外部一项或多项」**(一对一 / 多对一,D-464)——一对多留位不做。
 *
 * **配对只登记、不动钱**:不写分录、不改余额、不改订单。金额口径与 T5 完全一致 ——
 * 我方 = 订单 `creditedUsdCents`;对方 = 外部项(流水行)金额合计,经共用函数
 * `reconExceptionLineUsd.lineIdsToUsdCents` 换算(内部调 `manualDepositSpec.fiatCreditUsd`,
 * 与 T5 判定、T37 系统自愈同一个函数;该共用函数由 T34/T37 两处各自内联一份收敛而来,不许另写)。
 *
 * 与差错台其余文件一样,**只读 `prisma` 查订单/流水行,不 import 记账执行层**
 * (`test/reconExceptionImportGuard.test.ts` 按传递 import 钉着;本文件名带 `reconException`
 * 前缀,自动进它的扫描面)。
 */

export class ReconMatchError extends DomainError {}

export interface CreateManualMatchInput {
  tenantId: string;
  exceptionId: string;
  orderId: string;
  actor: string;
  actorLabel: string;
}

export interface CreateManualMatchResult {
  matchId: string;
  equal: boolean;
  oursAmountMinor: bigint;
  theirsAmountMinor: bigint;
  /** 不等时另开的差额单 id;相等时为 null。 */
  diffExceptionId: string | null;
}

interface TheirsLine { reference: string; lineId: string }

/** 差错单 `theirsSnapshot`(T5 的挂账格式)里取 `lines`,取不到返回 null。不认别的维度的形状。 */
function parseTheirsLines(snapshot: unknown): TheirsLine[] | null {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
  const lines = (snapshot as Record<string, unknown>).lines;
  if (!Array.isArray(lines) || lines.length === 0) return null;
  const out: TheirsLine[] = [];
  for (const l of lines) {
    if (!l || typeof l !== 'object') return null;
    const reference = (l as Record<string, unknown>).reference;
    const lineId = (l as Record<string, unknown>).lineId;
    if (typeof lineId !== 'string' || !lineId) return null;
    out.push({ reference: typeof reference === 'string' ? reference : '', lineId });
  }
  return out;
}

async function reject(p: {
  tenantId: string; exceptionId: string; orderId: string | null; actorLabel: string; reason: string;
}): Promise<never> {
  await writeRejectionAudit({
    tenantId: p.tenantId, actorLabel: p.actorLabel, action: 'recon.exception.match',
    targetType: 'ReconException', targetId: p.exceptionId,
    metadata: { orderId: p.orderId }, reason: p.reason,
  });
  throw new ReconMatchError(p.reason);
}

export async function createManualMatch(input: CreateManualMatchInput): Promise<CreateManualMatchResult> {
  const { tenantId, exceptionId, orderId, actor, actorLabel } = input;

  const row = await prisma.reconException.findFirst({ where: { id: exceptionId, tenantId } });
  if (!row) return reject({ tenantId, exceptionId, orderId, actorLabel, reason: '差错单不存在或不属于本租户' });
  if (row.status !== 'OPEN' && row.status !== 'CLAIMED') {
    return reject({ tenantId, exceptionId, orderId, actorLabel, reason: `这张单当前状态(${row.status})不是待处理/处理中,不能配对` });
  }
  if (!closeReasonAppliesToKind('MANUALLY_MATCHED', row.kind)) {
    return reject({ tenantId, exceptionId, orderId, actorLabel, reason: `细类「${row.kind}」不适用「已人工配对」` });
  }
  const lines = parseTheirsLines(row.theirsSnapshot);
  if (!lines) {
    return reject({ tenantId, exceptionId, orderId, actorLabel, reason: '差错单快照里取不到外部项(theirsSnapshot.lines)' });
  }

  const order = await prisma.depositOrder.findFirst({
    where: { id: orderId, tenantId },
    select: { id: true, tenantId: true, status: true, method: true, channel: true, requestedAmount: true, requestedCurrency: true, metadata: true, creditedUsdCents: true },
  });
  if (!order) return reject({ tenantId, exceptionId, orderId, actorLabel, reason: '订单不存在或不属于本租户' });
  if (order.method !== 'FIAT') return reject({ tenantId, exceptionId, orderId, actorLabel, reason: '只支持法币订单的人工配对' });
  if (order.status !== 'CREDITED') {
    return reject({ tenantId, exceptionId, orderId, actorLabel, reason: `订单还没有入账(当前状态「${order.status}」),请先去「确认到账」入口处理` });
  }

  const alreadyMatched = await prisma.reconMatch.findFirst({ where: { tenantId, oursRefs: { array_contains: [orderId] } } });
  if (alreadyMatched) return reject({ tenantId, exceptionId, orderId, actorLabel, reason: '该订单已经被配对过,一张订单只能被配一次' });

  // 外部项合计(同币种,否则拒绝)+ 换算成美元分:共用函数 `lineIdsToUsdCents`(T34/T37 收敛,
  // 不许另写第二份)。
  const lineIds = lines.map((l) => l.lineId);
  const lineUsd = await lineIdsToUsdCents(tenantId, {
    channel: order.channel, requestedAmount: order.requestedAmount, requestedCurrency: order.requestedCurrency, metadata: order.metadata,
  }, lineIds);
  if (!lineUsd.ok) return reject({ tenantId, exceptionId, orderId, actorLabel, reason: lineUsd.reason });

  const oursAmountMinor = order.creditedUsdCents;
  const theirsAmountMinor = lineUsd.usdCents;
  const equal = oursAmountMinor === theirsAmountMinor;
  const shape: ReconMatchShape = lineIds.length > 1 ? 'MANY_TO_ONE' : 'ONE_TO_ONE';

  return prisma.$transaction(async (tx) => {
    // 并发下单同一订单会被配两次(返修①):事务外那次 `alreadyMatched` 查询只是快速失败,
    // 管不住「两张不同的挂账单同时配同一张订单」——两个请求都能在查询窗口里读到「还没配过」,
    // 各写一条配对,一张已入账订单同时抵掉两笔外部到账。按 `订单` 维度加 advisory 锁串行化
    // (写法照 `lotteryHistory.ts#lockTenantHistory` 的先例),拿到锁后在事务内用 `tx` 重新查一遍。
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`recon-match-order:${tenantId}:${orderId}`}, 0))`;
    const alreadyMatchedTx = await tx.reconMatch.findFirst({ where: { tenantId, oursRefs: { array_contains: [orderId] } } });
    if (alreadyMatchedTx) {
      // 拒绝审计写在事务回滚之外(复用顶层 `reject()`,它一直就是用全局 `prisma` 而不是 `tx` 写的)——
      // 这里在事务体内调用它,写入先于本次事务的 ROLLBACK 提交,不会跟着回滚掉。
      return reject({ tenantId, exceptionId, orderId, actorLabel, reason: '该订单已经被配对过,一张订单只能被配一次' });
    }

    // 乐观锁:配对期间单子被别人改动(状态/版本)就拒绝,不许在过期的状态上追加配对。
    const locked = await tx.reconException.updateMany({
      where: { id: row.id, tenantId, status: row.status, version: row.version },
      data: { version: { increment: 1 } },
    });
    if (locked.count === 0) throw new ReconExceptionConflictError('这张差错单已被别人处理,请刷新后重试');

    const match = await tx.reconMatch.create({
      data: {
        tenantId, dimension: row.dimension, exceptionId: row.id,
        externalRefs: lineIds, oursRefs: [orderId], shape, by: 'MANUAL', operatorId: actor,
        oursAmountMinor, theirsAmountMinor, amountUnit: ACCOUNT_CURRENCY,
      },
    });

    await tx.reconExceptionNote.create({
      data: {
        tenantId, exceptionId: row.id, authorId: actor, kind: 'system_event',
        body: `人工配对订单 ${orderId}:我方 ${fromMinorUnits(oursAmountMinor, ACCOUNT_CURRENCY)} USD / 对方 ${fromMinorUnits(theirsAmountMinor, ACCOUNT_CURRENCY)} USD`
          + (equal ? '(两边相等)' : '(两边不等,已另开差额单)'),
      },
    });
    await writeAudit({
      tenantId, actorLabel, action: 'recon.exception.matched',
      targetType: 'ReconException', targetId: row.id,
      metadata: {
        matchId: match.id, orderId, oursAmountMinor: oursAmountMinor.toString(), theirsAmountMinor: theirsAmountMinor.toString(), equal,
      },
      tx,
    });

    let diffExceptionId: string | null = null;
    if (!equal) {
      const diff = oursAmountMinor - theirsAmountMinor; // 正 = 平台多出,负 = 平台损失(同 openOrRecur 约定)
      const diffResult = await openOrRecur({
        tenantId, source: 'MANUAL', dimension: row.dimension, kind: 'amount_diff',
        dedupeKey: `${row.dimension}:amount_diff:match:${match.id}`,
        oursSnapshot: { orderId, oursAmountMinor: oursAmountMinor.toString(), _matchId: match.id, _fromExceptionId: row.id },
        theirsSnapshot: { externalRefs: lineIds, theirsAmountMinor: theirsAmountMinor.toString(), _matchId: match.id, _fromExceptionId: row.id },
        diffMinor: diff, diffUsdCents: diff, diffUnit: ACCOUNT_CURRENCY,
        orderId, settlementLineId: lineIds[0], actor, actorLabel, tx,
      });
      diffExceptionId = diffResult.exception.id;
    }

    return { matchId: match.id, equal, oursAmountMinor, theirsAmountMinor, diffExceptionId };
  });
}
