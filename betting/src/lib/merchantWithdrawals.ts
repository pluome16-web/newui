import 'server-only';
import type { MerchantWithdrawalRegistration, Prisma, PrismaClient } from '@prisma/client';
import { prisma } from './prisma';
import { writeAudit } from './audit';
import { DomainError } from './domainError';
import { staleVerdict } from './approvalSpec';
import { fiatAdapterOf } from './fiatChannelAdapter';
import { fiatBalanceReconReady } from './reconChannelCapability';
import {
  reregisterDecision, displayStatusOf, sumConfirmedInWindow, LIST_PAGE_SIZE_MAX,
  type RegistrationValue, type RegistrationDisplayStatus,
} from './merchantWithdrawalSpec';

/**
 * **商户出金登记 · 服务层**(T10e 第②段,战役「对账优化」)。`server-only`;每个函数显式收 `tenantId`,
 * 每条查询都带租户作用域(调用方只从会话取)。判定口径全部来自 `merchantWithdrawalSpec.ts`。
 *
 * ── 边界 ─────────────────────────────────────────────────────────────────────
 * · **不写分录、不动余额**:登记只影响对账判定。本文件在 `test/reconExceptionImportGuard.test.ts` 的扫描面里,
 *   import 闭包不许到达记账执行层;
 * · **不 import 审批内核**(`approvals.ts` / `approvalActions.ts`):D06 IO 层(`fiatBalanceRecon.ts`)与差错台
 *   (`reconExceptions.ts`)都要读本文件的窗口合计,而审批内核的闭包会连到提现 / 人工入账执行层。
 *   审批单只按表**直接读**(`approvalRequest` 行),惰性过期口径取纯层 `approvalSpec.staleVerdict`
 *   (与审批内核同一个函数)。提交审批的那一步在桥接文件 `merchantWithdrawalRegister.ts`。
 */

export class MerchantWithdrawalError extends DomainError {}
/** 同单号已在途 / 已生效,或并发抢先改了这一行(409)。 */
export class MerchantWithdrawalConflictError extends DomainError {
  constructor(message: string) { super(message, 409); }
}

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * 该通道余额的币种:最近一张余额快照的币种;还没有快照时取通道适配器声明的币种(快照写入时已校验二者相等)。
 * 通道没接入余额粗核 → 拒绝(登记了也没有地方扣)。
 */
export async function expectedCurrencyFor(tenantId: string, channel: string): Promise<string> {
  const adapter = fiatAdapterOf(channel);
  if (!adapter || !fiatBalanceReconReady(channel)) throw new MerchantWithdrawalError(`通道「${channel}」没有接入余额粗核,不能登记出金`);
  const snap = await prisma.channelBalanceSnapshot.findFirst({
    where: { tenantId, channel }, orderBy: { takenAt: 'desc' }, select: { currency: true },
  });
  return snap?.currency ?? adapter.currency;
}

/** 审批单状态按审批内核的惰性过期口径归一(待批超 7 天 = 已过期、执行中超时 = 执行失败)。 */
function normalizedApprovalStatus(a: { status: string; createdAt: Date; executingAt: Date | null } | null, now: Date): string | null {
  if (!a) return null;
  return staleVerdict(a, now)?.status ?? a.status;
}

export interface InsertRegistrationInput extends RegistrationValue {
  tenantId: string;
  channel: string;
  operatorId: string;
  operatorLabel: string;
  now?: Date;
}

/**
 * 插一行待批登记(还没挂审批单)。同 (租户, 通道, 单号) 已有一行占着占位列 → 按
 * `reregisterDecision` 判:让位的旧行在**同一事务**里翻 `VOID`、清占位,再插新行;否则 409。
 * 同一单号并发登记由事务级 advisory lock 串行化;锁之外的兜底是唯一约束
 * `@@unique([tenantId, channel, activeExternalRef])`(撞了 → 409)。
 */
export async function insertRegistration(input: InsertRegistrationInput): Promise<MerchantWithdrawalRegistration> {
  const now = input.now ?? new Date();
  const lockKey = `merchant-withdrawal:${input.tenantId}:${input.channel}:${input.externalRef}`;
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
      const holder = await tx.merchantWithdrawalRegistration.findFirst({
        where: { tenantId: input.tenantId, channel: input.channel, activeExternalRef: input.externalRef },
      });
      if (holder) {
        const approval = holder.approvalRequestId
          ? await tx.approvalRequest.findFirst({
            where: { id: holder.approvalRequestId, tenantId: input.tenantId },
            select: { status: true, createdAt: true, executingAt: true },
          })
          : null;
        const status = normalizedApprovalStatus(approval, now);
        const decision = reregisterDecision({
          status: holder.status, approvalRequestId: holder.approvalRequestId, approval: status === null ? null : { status },
          createdAt: holder.createdAt, now,
        });
        if (decision.action === 'conflict') throw new MerchantWithdrawalConflictError(decision.error);
        // 占位列与状态**同一个 update** 翻(照 `ApprovalRequest.activeDedupeKey`);条件带旧状态,并发改过 → 0 行 → 409。
        const voided = await tx.merchantWithdrawalRegistration.updateMany({
          where: { id: holder.id, tenantId: input.tenantId, status: holder.status, activeExternalRef: input.externalRef },
          data: { status: 'VOID', activeExternalRef: null },
        });
        if (voided.count === 0) throw new MerchantWithdrawalConflictError('这个出金单号的旧登记刚被别人改过,请刷新后重试');
        await writeAudit({
          tenantId: input.tenantId, actorLabel: input.operatorLabel, action: 'recon.merchantWithdrawal.voided',
          targetType: 'MerchantWithdrawalRegistration', targetId: holder.id,
          metadata: { externalRef: input.externalRef, why: decision.why, approvalRequestId: holder.approvalRequestId },
          tx,
        });
      }
      const row = await tx.merchantWithdrawalRegistration.create({
        data: {
          tenantId: input.tenantId, channel: input.channel, amountMinor: input.amountMinor, currency: input.currency,
          withdrawnAt: input.withdrawnAt, externalRef: input.externalRef, activeExternalRef: input.externalRef,
          note: input.note, registeredBy: input.operatorId, registeredByLabel: input.operatorLabel,
        },
      });
      await writeAudit({
        tenantId: input.tenantId, actorLabel: input.operatorLabel, action: 'recon.merchantWithdrawal.registered',
        targetType: 'MerchantWithdrawalRegistration', targetId: row.id,
        metadata: {
          channel: input.channel, amountMinor: input.amountMinor.toString(), currency: input.currency,
          withdrawnAt: input.withdrawnAt.toISOString(), externalRef: input.externalRef,
        },
        tx,
      });
      return row;
    });
  } catch (e) {
    if (typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002') {
      throw new MerchantWithdrawalConflictError('这个出金单号已有一笔在途或已生效的登记');
    }
    throw e;
  }
}

/** 给待批行挂上审批单(只写一次:条件带「还没挂」)。0 行 = 这一行已被作废让位 → 409,调用方要撤掉刚提交的审批单。 */
export async function attachApproval(p: { tenantId: string; registrationId: string; approvalRequestId: string }): Promise<void> {
  const n = await prisma.merchantWithdrawalRegistration.updateMany({
    where: { id: p.registrationId, tenantId: p.tenantId, status: 'PENDING', approvalRequestId: null },
    data: { approvalRequestId: p.approvalRequestId },
  });
  if (n.count === 0) throw new MerchantWithdrawalConflictError('这笔登记在提交审批期间已被作废(同单号被重新登记),本次提交已撤回');
}

/**
 * 提交审批失败时把刚插的孤行作废(只作废「待批且没挂审批单」的,条件更新)。**尽力而为**:
 * 这一步失败也不要紧 —— 重登时 `reregisterDecision` 把没挂审批单的待批行视同可作废(兜底在那边)。
 */
export async function voidOrphan(p: { tenantId: string; registrationId: string; operatorLabel: string; reason: string }): Promise<boolean> {
  const n = await prisma.merchantWithdrawalRegistration.updateMany({
    where: { id: p.registrationId, tenantId: p.tenantId, status: 'PENDING', approvalRequestId: null },
    data: { status: 'VOID', activeExternalRef: null },
  });
  if (n.count > 0) {
    await writeAudit({
      tenantId: p.tenantId, actorLabel: p.operatorLabel, action: 'recon.merchantWithdrawal.voided',
      targetType: 'MerchantWithdrawalRegistration', targetId: p.registrationId, metadata: { why: p.reason },
    });
  }
  return n.count > 0;
}

/**
 * **审批通过后的唯一写入口**(`approvalActions.ts` 的 `recon.merchantWithdrawalRegister.execute` 只调它)。
 * CAS:只翻「待批且挂着审批单」的行;翻不到(已作废让位 / 已生效)→ 抛业务错,审批单落 FAILED 并通知提交人。
 * 两个批准人同时批:审批内核行锁只让一个认领执行,这里的条件更新是第二道 —— 只会翻一次。
 */
export async function confirmRegistration(p: { tenantId: string; registrationId: string; actorLabel: string; now?: Date }): Promise<MerchantWithdrawalRegistration> {
  const now = p.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    const n = await tx.merchantWithdrawalRegistration.updateMany({
      where: { id: p.registrationId, tenantId: p.tenantId, status: 'PENDING', approvalRequestId: { not: null } },
      data: { status: 'CONFIRMED', confirmedAt: now },
    });
    if (n.count === 0) throw new MerchantWithdrawalError('这笔登记已不是待批状态(已作废让位或已生效),本次批准不生效');
    const row = await tx.merchantWithdrawalRegistration.findFirstOrThrow({ where: { id: p.registrationId, tenantId: p.tenantId } });
    await writeAudit({
      tenantId: p.tenantId, actorLabel: p.actorLabel, action: 'recon.merchantWithdrawal.confirmed',
      targetType: 'MerchantWithdrawalRegistration', targetId: row.id,
      metadata: { externalRef: row.externalRef, amountMinor: row.amountMinor.toString(), currency: row.currency, approvalRequestId: row.approvalRequestId },
      tx,
    });
    return row;
  });
}

/**
 * 窗口 (from, to] 内**已生效**登记的合计与单号 —— D06 判定(`fiatBalanceRecon.windowOurs`)、页面「已登记出金」
 * (同一个 `windowOurs`)、晚登记一人关单(`reconExceptions.closeException`)三处共用这一个函数。
 * 库条件只负责缩小取数范围;求和口径过纯层 `sumConfirmedInWindow`(状态 / 币种 / 左开右闭区间,单测钉边界)。
 */
export async function confirmedWithdrawalsInWindow(
  db: Db, q: { tenantId: string; channel: string; currency: string; from: Date; to: Date },
): Promise<{ sumMinor: bigint; refs: string[] }> {
  const rows = await db.merchantWithdrawalRegistration.findMany({
    where: {
      tenantId: q.tenantId, channel: q.channel, currency: q.currency, status: 'CONFIRMED',
      withdrawnAt: { gt: q.from, lte: q.to },
    },
    orderBy: [{ withdrawnAt: 'asc' }, { id: 'asc' }],
    select: { status: true, currency: true, withdrawnAt: true, amountMinor: true, externalRef: true },
  });
  return { sumMinor: sumConfirmedInWindow(rows, q), refs: rows.map((r) => r.externalRef) };
}

export interface RegistrationListRow {
  id: string;
  channel: string;
  amountMinor: bigint;
  currency: string;
  withdrawnAt: Date;
  externalRef: string;
  note: string | null;
  registeredByLabel: string;
  status: RegistrationDisplayStatus;
  approvalRequestId: string | null;
  createdAt: Date;
  confirmedAt: Date | null;
}

/** 列表:本租户、本通道,按出金时刻倒序,分页。展示状态由行状态 + 审批单状态推导(纯层 `displayStatusOf`)。 */
export async function listRegistrations(q: {
  tenantId: string; channel: string; page: number; pageSize: number; now?: Date;
}): Promise<{ rows: RegistrationListRow[]; total: number; page: number; pageSize: number }> {
  const pageSize = Math.min(Math.max(1, Math.trunc(q.pageSize) || 20), LIST_PAGE_SIZE_MAX);
  const page = Math.max(1, Math.trunc(q.page) || 1);
  const where = { tenantId: q.tenantId, channel: q.channel };
  const [total, rows] = await Promise.all([
    prisma.merchantWithdrawalRegistration.count({ where }),
    prisma.merchantWithdrawalRegistration.findMany({
      where, orderBy: [{ withdrawnAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * pageSize, take: pageSize,
    }),
  ]);
  const ids = rows.map((r) => r.approvalRequestId).filter((x): x is string => !!x);
  const approvals = ids.length === 0 ? [] : await prisma.approvalRequest.findMany({
    where: { tenantId: q.tenantId, id: { in: ids } }, select: { id: true, status: true, createdAt: true, executingAt: true },
  });
  const now = q.now ?? new Date();
  const statusOf = new Map(approvals.map((a) => [a.id, normalizedApprovalStatus(a, now)]));
  return {
    total, page, pageSize,
    rows: rows.map((r) => ({
      id: r.id, channel: r.channel, amountMinor: r.amountMinor, currency: r.currency, withdrawnAt: r.withdrawnAt,
      externalRef: r.externalRef, note: r.note, registeredByLabel: r.registeredByLabel,
      status: displayStatusOf(r.status, r.approvalRequestId ? statusOf.get(r.approvalRequestId) ?? null : null),
      approvalRequestId: r.approvalRequestId, createdAt: r.createdAt, confirmedAt: r.confirmedAt,
    })),
  };
}
