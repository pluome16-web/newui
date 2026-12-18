import 'server-only';
import type { ReconException, Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { writeAudit } from './audit';
import { DomainError } from './domainError';
import { manualCreditMaxCentsFromConfig, reconReviewThresholdCentsFromConfig } from './fundsGateValues';
import { listPermissionHolders } from './permissionHolders';
import { sendToOperator } from './notifications';
import {
  type ReconExceptionKind, type ReconExceptionStatusCode, type ReconCloseReasonCode,
  type EvidenceCheckKind, type ReconCloseInput,
  closeReasonEntryOf, isValidTransition, severityOfKind, kindSelfHealable,
  kindAppliesToDimension, dueAtFrom, evidenceChanged, validateCloseInput, needsReview,
  manualMatchEvidenceOk, parkRefusal,
} from './reconExceptionSpec';
import { validateReconAttachments, type ReconAttachmentRawInput } from './reconExceptionAttachments';
import { confirmedWithdrawalsInWindow } from './merchantWithdrawals';

/**
 * 对账差错台 · 服务层(T3 第②段,战役「对账优化」)。**`server-only`**;每个函数显式收
 * `tenantId`,每条查询都带租户作用域。判定口径全部来自 `reconExceptionSpec.ts`,本文件
 * 只把结论变成异常 / 落库 / 留痕 —— 与 `ledger.ts` 之于 `ledgerSpec.ts` 同一分层方式。
 *
 * **对账体系任何时候都不写分录**(PO 2026-09-22 定,§4.7)—— 本文件与它在 `src/lib/` 内的
 * 传递 import,不许到达 `ledger.ts` / `deposits.ts` / `manualDeposit.ts` / `manualDepositRun.ts` /
 * `withdrawals.ts` / `payout*.ts`(`test/reconExceptionImportGuard.test.ts` 钉着,含间接 import)。
 * 凭据核对要读订单 / 提现状态,一律直接用 `prisma` 读,不借那几个文件。
 *
 * **并发**:每次迁移按「id + 租户 + 当前状态 + 版本号」条件 `updateMany`,命中 0 行 →
 * `ReconExceptionConflictError`(两个人同时处理同一张单,只有一个成功)。
 * **审计同事务**:行更新、时间线记录、`writeAudit(…, tx)` 在同一个 `prisma.$transaction`
 * 里;审计写不进去,整个迁移回滚(`AuditInjectedFailure` 由 `audit.ts` 的测试注入点触发)。
 */

export class ReconExceptionError extends DomainError {}
export class ReconExceptionNotFoundError extends ReconExceptionError {}
/** 乐观锁冲突:两个人同时处理同一张单,只有一个成功。 */
export class ReconExceptionConflictError extends ReconExceptionError {}
/** 判断型关闭:`needsReview` 判定要第二个人批,请改走 `reconCloseReview.closeWithReview`。 */
export class ReconExceptionReviewRequiredError extends ReconExceptionError {}
/** 证据型关闭但凭据不满足,或这个原因暂时没有凭据来源。 */
export class ReconExceptionEvidenceError extends ReconExceptionError {}

const CONFLICT_MESSAGE = '这张差错单已被别人处理,请刷新后重试';

// ── 「证据变了」用的 evidenceKey 存取(不新增字段;埋进 `oursSnapshot` 的保留键)────
//
// schema 已经合并落库,不为一个可选信号再开一轮迁移。`oursSnapshot` 本来就是"发现时我方
// 原样证据"的容器,调用方若传了 `evidenceKey`,连同证据一起存进保留键 `_evidenceKey`;
// 下次复现时从既有行的 `oursSnapshot._evidenceKey` 读回来比较。**不影响**「不许拿整份快照
// 比较」那条红线——参与判定的仍然只是这一个具体字段,不是整份快照(整份快照里有时间戳)。

function withEvidenceKey(snapshot: unknown, key: string | null | undefined): Prisma.InputJsonValue {
  const base = (snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot))
    ? { ...(snapshot as Record<string, unknown>) } : {};
  if (key !== undefined) base._evidenceKey = key;
  return base as Prisma.InputJsonValue;
}

function readEvidenceKey(snapshot: unknown): string | null {
  if (snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)) {
    const v = (snapshot as Record<string, unknown>)._evidenceKey;
    return typeof v === 'string' ? v : null;
  }
  return null;
}

function absOf(v: bigint | null | undefined): bigint {
  if (v === null || v === undefined) return 0n;
  return v < 0n ? -v : v;
}

function fmtDiff(d: { diffMinor: bigint | null; diffUnit: string | null }): string {
  if (d.diffMinor === null) return '(无差额)';
  return `${d.diffMinor.toString()} ${d.diffUnit ?? ''}`.trim();
}

/**
 * `unidentified_inflow` 升严重的门槛:读既有**人工入账单笔上限**同一份取值(任务卡明文
 * 「不另建配置」)。**故意不 import `manualCredit.ts`**——那个文件为了拿 `ManualCreditError`
 * 继承 `DepositError`,把 `deposits.ts` 一并带了进来,而对账差错台的 import 闭包不许到达
 * 记账执行层(`test/reconExceptionImportGuard.test.ts` 钉着,含间接 import)。真正的取值
 * 逻辑在纯层 `fundsGateValues.ts`(`manualCreditLimits` 就是薄薄包了一层这个函数),这里
 * 直接读同一个纯函数,口径与 `manualCredit.ts` 逐字节一致。
 * `0` = 该配置本身表示「不限」—— 沿用同一口径,视为「这个信号关闭,不按金额升级」,
 * 而不是「阈值为 0、所有金额都升严重」(两者字面都说得通,选择接近原配置语义的一种;
 * 这是一次产品判断,需要指挥官确认)。
 */
async function unidentifiedInflowThresholdCents(tx: Prisma.TransactionClient, tenantId: string): Promise<bigint> {
  const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { config: true } });
  const max = manualCreditMaxCentsFromConfig(tenant?.config);
  return max > 0n ? max : (1n << 62n); // 视为「不限」:任何差额都不会 >= 这个门槛
}

/** 差错复核门槛(T30),取值只有 `fundsGateValues.reconReviewThresholdCentsFromConfig` 一份。 */
async function reconReviewThresholdCentsForTenant(tx: Prisma.TransactionClient, tenantId: string): Promise<bigint> {
  const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { config: true } });
  return reconReviewThresholdCentsFromConfig(tenant?.config);
}

// ── 建单 / 复现(§4.2 第一行 + 其下三条)──────────────────────────────────────

export interface OpenOrRecurInput {
  tenantId: string;
  source: 'SYSTEM' | 'SUPPORT' | 'MANUAL';
  dimension: string;
  kind: ReconExceptionKind;
  dedupeKey: string;
  oursSnapshot: unknown;
  theirsSnapshot: unknown;
  /** 差额正负约定(T30/D-448,与 `unrecoveredMinor`/`unrecoveredUsdCents` 同一套):
   *  **正 = 平台多出**(我方账上比对方多,不是钱意义上的"好事",只是差额方向);
   *  **负 = 平台损失**(我方账上比对方少)。「确认不追回」关单时,服务端直接把这两个字段
   *  的值原样写进 `ReconException.unrecoveredMinor`/`unrecoveredUsdCents`(不再收调用方传入,
   *  见 `reconExceptionSpec.ts` 关闭原因登记表 `CONFIRMED_UNRECOVERABLE` 条目处的说明)。 */
  diffMinor?: bigint | null;
  diffUsdCents?: bigint | null;
  diffUnit?: string | null;
  /** 参与「证据变了」判据的可选指纹,见文件头注释。不传 = 只看差额三字段。 */
  evidenceKey?: string | null;
  orderId?: string | null;
  withdrawalId?: string | null;
  sweepId?: string | null;
  settlementLineId?: string | null;
  journalEntryId?: string | null;
  accountId?: string | null;
  chainRef?: string | null;
  windowDay?: string | null;
  playerId?: string | null;
  /** 操作员 id;系统触发为空(不是 `undefined` —— 留痕的 `authorId` 需要显式 null)。 */
  actor: string | null;
  actorLabel: string;
  /**
   * **可选,外部事务**(T5 第②段):传了就用传进来的这个 `tx`,不再自己开事务 —— 调用方(如结算导入)
   * 要把批次 / 行 / `ReconMatch` / 差错单写在同一个事务里(PRD §3.8「整批结果一个事务写」)。
   * 不传 = 行为一字不变,自己开 `prisma.$transaction`(照 `writeAudit(…, tx)` 的先例)。
   */
  tx?: Prisma.TransactionClient;
}

export interface OpenOrRecurResult {
  exception: ReconException;
  created: boolean;
  reopened: boolean;
}

export async function openOrRecur(input: OpenOrRecurInput): Promise<OpenOrRecurResult> {
  if (!kindAppliesToDimension(input.kind, input.dimension)) {
    throw new ReconExceptionError(`细类「${input.kind}」不适用于维度 ${input.dimension}`);
  }
  const now = new Date();
  const run = async (tx: Prisma.TransactionClient): Promise<OpenOrRecurResult> => {
    const threshold = await unidentifiedInflowThresholdCents(tx, input.tenantId);
    const nextDiff = {
      diffMinor: input.diffMinor ?? null, diffUsdCents: input.diffUsdCents ?? null, diffUnit: input.diffUnit ?? null,
    };
    const severity = severityOfKind(input.kind, {
      diffUsdCentsAbs: absOf(nextDiff.diffUsdCents), unidentifiedInflowThresholdCents: threshold,
    });

    const existing = await tx.reconException.findUnique({
      where: { tenantId_dedupeKey: { tenantId: input.tenantId, dedupeKey: input.dedupeKey } },
    });

    if (!existing) {
      const dueAt = dueAtFrom(now, { severity, source: input.source });
      const created = await tx.reconException.create({
        data: {
          tenantId: input.tenantId, source: input.source, status: 'OPEN', severity,
          dimension: input.dimension, kind: input.kind, dedupeKey: input.dedupeKey,
          orderId: input.orderId ?? null, withdrawalId: input.withdrawalId ?? null, sweepId: input.sweepId ?? null,
          settlementLineId: input.settlementLineId ?? null, journalEntryId: input.journalEntryId ?? null,
          accountId: input.accountId ?? null, chainRef: input.chainRef ?? null, windowDay: input.windowDay ?? null,
          playerId: input.playerId ?? null,
          oursSnapshot: withEvidenceKey(input.oursSnapshot, input.evidenceKey),
          theirsSnapshot: (input.theirsSnapshot ?? {}) as Prisma.InputJsonValue,
          diffMinor: nextDiff.diffMinor, diffUsdCents: nextDiff.diffUsdCents, diffUnit: nextDiff.diffUnit,
          firstSeenAt: now, lastSeenAt: now, seenCount: 1, dueAt, escalationLevel: 0, version: 0,
        },
      });
      await tx.reconExceptionNote.create({
        data: { tenantId: input.tenantId, exceptionId: created.id, authorId: input.actor, kind: 'system_event', body: '建单' },
      });
      await writeAudit({
        tenantId: input.tenantId, actorLabel: input.actorLabel, action: 'recon.exception.opened',
        targetType: 'ReconException', targetId: created.id,
        metadata: { dimension: input.dimension, kind: input.kind, dedupeKey: input.dedupeKey, severity }, tx,
      });
      return { exception: created, created: true, reopened: false };
    }

    const prevDiff = { diffMinor: existing.diffMinor, diffUsdCents: existing.diffUsdCents, diffUnit: existing.diffUnit };
    const prevKey = readEvidenceKey(existing.oursSnapshot);
    const changed = evidenceChanged(prevDiff, nextDiff, input.evidenceKey !== undefined
      ? { prevEvidenceKey: prevKey, nextEvidenceKey: input.evidenceKey } : undefined);

    if (!changed) {
      const upd = await tx.reconException.updateMany({
        where: { id: existing.id, tenantId: input.tenantId, status: existing.status, version: existing.version },
        data: { seenCount: { increment: 1 }, lastSeenAt: now, version: { increment: 1 } },
      });
      if (upd.count === 0) throw new ReconExceptionConflictError(CONFLICT_MESSAGE);
      const refreshed = await tx.reconException.findFirst({ where: { id: existing.id } });
      return { exception: refreshed!, created: false, reopened: false };
    }

    const isClosed = existing.status === 'CLOSED' || existing.status === 'AUTO_CLEARED';
    const data: Prisma.ReconExceptionUpdateManyMutationInput = {
      seenCount: { increment: 1 }, lastSeenAt: now, version: { increment: 1 },
      diffMinor: nextDiff.diffMinor, diffUsdCents: nextDiff.diffUsdCents, diffUnit: nextDiff.diffUnit,
      severity,
      oursSnapshot: withEvidenceKey(input.oursSnapshot, input.evidenceKey),
      theirsSnapshot: (input.theirsSnapshot ?? {}) as Prisma.InputJsonValue,
    };
    if (isClosed) data.status = 'OPEN';
    const upd = await tx.reconException.updateMany({
      where: { id: existing.id, tenantId: input.tenantId, status: existing.status, version: existing.version },
      data,
    });
    if (upd.count === 0) throw new ReconExceptionConflictError(CONFLICT_MESSAGE);
    const noteBody = `差额 ${fmtDiff(prevDiff)} → ${fmtDiff(nextDiff)}${isClosed ? '(证据变了,自动重开)' : ''}`;
    await tx.reconExceptionNote.create({
      data: { tenantId: input.tenantId, exceptionId: existing.id, authorId: null, kind: 'system_event', body: noteBody },
    });
    if (isClosed) {
      await writeAudit({
        tenantId: input.tenantId, actorLabel: '系统', action: 'recon.exception.reopened',
        targetType: 'ReconException', targetId: existing.id, metadata: { reason: '证据变了' }, tx,
      });
    }
    const updated = await tx.reconException.findFirst({ where: { id: existing.id } });
    return { exception: updated!, created: false, reopened: isClosed };
  };
  return input.tx ? run(input.tx) : prisma.$transaction(run);
}

// ── 认领 · 放弃认领 · 转派 ───────────────────────────────────────────────────

async function loadForTransition(tx: Prisma.TransactionClient, tenantId: string, exceptionId: string): Promise<ReconException> {
  const row = await tx.reconException.findFirst({ where: { id: exceptionId, tenantId } });
  if (!row) throw new ReconExceptionNotFoundError('查无此单');
  return row;
}

export async function claimException(p: {
  tenantId: string; exceptionId: string; actor: string; actorLabel: string;
}): Promise<ReconException> {
  return prisma.$transaction(async (tx) => {
    const row = await loadForTransition(tx, p.tenantId, p.exceptionId);
    if (!isValidTransition(row.status as ReconExceptionStatusCode, 'CLAIMED', 'claimed')) {
      throw new ReconExceptionError(`这张单当前状态(${row.status})不能认领`);
    }
    const upd = await tx.reconException.updateMany({
      where: { id: row.id, tenantId: p.tenantId, status: row.status, version: row.version },
      data: { status: 'CLAIMED', assigneeId: p.actor, claimedAt: new Date(), version: { increment: 1 } },
    });
    if (upd.count === 0) throw new ReconExceptionConflictError(CONFLICT_MESSAGE);
    await tx.reconExceptionNote.create({
      data: { tenantId: p.tenantId, exceptionId: row.id, authorId: p.actor, kind: 'system_event', body: '认领' },
    });
    await writeAudit({
      tenantId: p.tenantId, actorLabel: p.actorLabel, action: 'recon.exception.claimed',
      targetType: 'ReconException', targetId: row.id, metadata: {}, tx,
    });
    return (await tx.reconException.findFirst({ where: { id: row.id } }))!;
  });
}

export async function releaseException(p: {
  tenantId: string; exceptionId: string; actor: string; actorLabel: string; reason: string;
}): Promise<ReconException> {
  const reason = p.reason?.trim();
  if (!reason) throw new ReconExceptionError('请填写放弃认领原因');
  return prisma.$transaction(async (tx) => {
    const row = await loadForTransition(tx, p.tenantId, p.exceptionId);
    if (!isValidTransition(row.status as ReconExceptionStatusCode, 'OPEN', 'released')) {
      throw new ReconExceptionError(`这张单当前状态(${row.status})不能放弃认领`);
    }
    const upd = await tx.reconException.updateMany({
      where: { id: row.id, tenantId: p.tenantId, status: row.status, version: row.version },
      data: { status: 'OPEN', assigneeId: null, claimedAt: null, version: { increment: 1 } },
    });
    if (upd.count === 0) throw new ReconExceptionConflictError(CONFLICT_MESSAGE);
    await tx.reconExceptionNote.create({
      data: { tenantId: p.tenantId, exceptionId: row.id, authorId: p.actor, kind: 'comment', body: `放弃认领:${reason}` },
    });
    await writeAudit({
      tenantId: p.tenantId, actorLabel: p.actorLabel, action: 'recon.exception.released',
      targetType: 'ReconException', targetId: row.id, metadata: { reason }, tx,
    });
    return (await tx.reconException.findFirst({ where: { id: row.id } }))!;
  });
}

export async function reassignException(p: {
  tenantId: string; exceptionId: string; actor: string; actorLabel: string; newAssigneeId: string;
}): Promise<ReconException> {
  return prisma.$transaction(async (tx) => {
    const row = await loadForTransition(tx, p.tenantId, p.exceptionId);
    if (!isValidTransition(row.status as ReconExceptionStatusCode, 'CLAIMED', 'reassigned')) {
      throw new ReconExceptionError(`这张单当前状态(${row.status})不能转派`);
    }
    // 转派目标必须是本租户、在职、持有「对账管理」权限的操作员(D-453,指挥官 2026-09-25 定,
    // T4 返修)——不校验的话能转给别的租户操作员、不存在的 id、或没有权限的人,单子从此没人管
    // 却不报错。判据**复用 `listPermissionHolders` 同源判据**(与页面「转派」下拉的候选人名单
    // 同一份 `hasPermission` 过滤),不另写一份权限判断。
    const holders = await listPermissionHolders(p.tenantId, 'recon.manage');
    if (!holders.some((h) => h.id === p.newAssigneeId)) {
      throw new ReconExceptionError('转派对象必须是本租户在职、且持有「对账管理」权限的操作员');
    }
    const upd = await tx.reconException.updateMany({
      where: { id: row.id, tenantId: p.tenantId, status: row.status, version: row.version },
      data: { assigneeId: p.newAssigneeId, claimedAt: new Date(), version: { increment: 1 } },
    });
    if (upd.count === 0) throw new ReconExceptionConflictError(CONFLICT_MESSAGE);
    await tx.reconExceptionNote.create({
      data: { tenantId: p.tenantId, exceptionId: row.id, authorId: p.actor, kind: 'system_event', body: `转派给 ${p.newAssigneeId}` },
    });
    await writeAudit({
      tenantId: p.tenantId, actorLabel: p.actorLabel, action: 'recon.exception.reassigned',
      targetType: 'ReconException', targetId: row.id, metadata: { newAssigneeId: p.newAssigneeId }, tx,
    });
    return (await tx.reconException.findFirst({ where: { id: row.id } }))!;
  });
}

// ── 关闭:证据型当场核、判断型一律拒绝(复核闸未上)──────────────────────────

/** 凭据核对 —— 直接读 `prisma`(经 `tx`),不借 `deposits.ts` / `withdrawals.ts`(§4.7 禁 import 守卫)。 */
async function checkEvidence(
  tx: Prisma.TransactionClient, checkKind: EvidenceCheckKind, tenantId: string, row: ReconException,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  switch (checkKind) {
    case 'order_credited': {
      if (!row.orderId) return { ok: false, reason: '这张单没有关联订单,无法核实是否已入账' };
      const order = await tx.depositOrder.findFirst({ where: { id: row.orderId, tenantId } });
      if (!order) return { ok: false, reason: '关联订单不存在或不属于本租户' };
      if (order.status !== 'CREDITED') return { ok: false, reason: `关联订单当前状态是「${order.status}」,还没有入账` };
      return { ok: true };
    }
    case 'order_reversed': {
      if (!row.orderId) return { ok: false, reason: '这张单没有关联订单,无法核实是否已冲正' };
      const order = await tx.depositOrder.findFirst({ where: { id: row.orderId, tenantId } });
      if (!order) return { ok: false, reason: '关联订单不存在或不属于本租户' };
      if (order.status !== 'REVERSED') return { ok: false, reason: `关联订单当前状态是「${order.status}」,还没有冲正` };
      return { ok: true };
    }
    case 'withdrawal_disputed_or_settled': {
      if (!row.withdrawalId) return { ok: false, reason: '这张单没有关联提现,无法核实存疑/结单状态' };
      const w = await tx.transaction.findFirst({ where: { id: row.withdrawalId, tenantId, type: 'WITHDRAWAL' } });
      if (!w) return { ok: false, reason: '关联提现不存在或不属于本租户' };
      if (w.payoutStatus === 'DISPUTED' || w.status === 'COMPLETED') return { ok: true };
      return { ok: false, reason: `关联提现当前不是存疑或已结单状态(status=${w.status}, payoutStatus=${w.payoutStatus})` };
    }
    case 'recon_match_equal': {
      // T34:合计我方 = 合计对方 → 过;合计不等时,每一条不等的配对都要有一张挂着它的
      // `amount_diff` 单(快照 `_matchId` 指向该配对)才过。判定口径在纯层 `manualMatchEvidenceOk`。
      const matches = await tx.reconMatch.findMany({ where: { tenantId, exceptionId: row.id } });
      const unequalIds = matches.filter((m) => m.oursAmountMinor !== m.theirsAmountMinor).map((m) => m.id);
      const linkedIds = unequalIds.length === 0 ? new Set<string>() : await linkedDiffMatchIds(tx, tenantId, unequalIds);
      return manualMatchEvidenceOk(matches.map((m) => ({
        oursAmountMinor: m.oursAmountMinor, theirsAmountMinor: m.theirsAmountMinor,
        hasLinkedDiffException: linkedIds.has(m.id),
      })));
    }
  }
}

/** 这些配对 id 里,哪些已经有一张 `amount_diff` 差错单挂着它(快照 `_matchId` 指向该配对)。 */
async function linkedDiffMatchIds(tx: Prisma.TransactionClient, tenantId: string, matchIds: string[]): Promise<Set<string>> {
  const diffExceptions = await tx.reconException.findMany({
    where: { tenantId, kind: 'amount_diff', OR: matchIds.map((id) => ({ oursSnapshot: { path: ['_matchId'], equals: id } })) },
    select: { oursSnapshot: true },
  });
  const out = new Set<string>();
  for (const d of diffExceptions) {
    const mid = (d.oursSnapshot as Record<string, unknown> | null)?.['_matchId'];
    if (typeof mid === 'string') out.add(mid);
  }
  return out;
}

/**
 * 「已人工配对」的累计配对金额(T34,PRD §3.0.2「按同一外部项 / 同一差错单累计」两者取大):
 * · 本差错单名下**全部**人工配对的对方金额绝对值之和;
 * · 与本差错单名下任一配对引用的外部项(`externalRefs` 里的 lineId)相同的**全部**人工配对
 *   (可能挂在别的差错单下)的对方金额绝对值之和,取这些 lineId 里的最大值。
 * 两者取大。查询按 `exceptionId` / `externalRefs` 的 Json `array_contains`,不猜字段名。
 */
async function matchedCumulativeUsdCentsAbs(tx: Prisma.TransactionClient, tenantId: string, exceptionId: string): Promise<bigint> {
  const matches = await tx.reconMatch.findMany({ where: { tenantId, exceptionId } });
  const exceptionSum = matches.reduce((s, m) => s + absOf(m.theirsAmountMinor), 0n);
  const lineIds = new Set<string>();
  for (const m of matches) {
    const refs = Array.isArray(m.externalRefs) ? (m.externalRefs as unknown[]) : [];
    for (const r of refs) if (typeof r === 'string') lineIds.add(r);
  }
  let maxLineSum = 0n;
  for (const lineId of lineIds) {
    const related = await tx.reconMatch.findMany({ where: { tenantId, externalRefs: { array_contains: [lineId] } } });
    const sum = related.reduce((s, m) => s + absOf(m.theirsAmountMinor), 0n);
    if (sum > maxLineSum) maxLineSum = sum;
  }
  return exceptionSum > maxLineSum ? exceptionSum : maxLineSum;
}

interface ApplyCloseParams {
  reason: ReconCloseReasonCode; note: string; closedBy: string; actor: string | null; actorLabel: string;
  unrecoveredMinor: bigint | null; unrecoveredUsdCents: bigint | null; reviewApprovalId?: string | null;
}

/** 「校验+写差额+关单」的共用机制。要求调用方已经确认迁移合法、且校验已通过。 */
async function applyClose(tx: Prisma.TransactionClient, row: ReconException, params: ApplyCloseParams): Promise<ReconException> {
  const now = new Date();
  const upd = await tx.reconException.updateMany({
    where: { id: row.id, tenantId: row.tenantId, status: row.status, version: row.version },
    data: {
      status: 'CLOSED', version: { increment: 1 },
      closeReason: params.reason, closeNote: params.note, closedBy: params.closedBy, closedAt: now,
      unrecoveredMinor: params.unrecoveredMinor, unrecoveredUsdCents: params.unrecoveredUsdCents,
      reviewApprovalId: params.reviewApprovalId ?? row.reviewApprovalId,
      // T12a(D-586「按简化」):挂着账的单可以直接处置(认领 / 确认不追回……),处置成功就在**同一事务**清掉挂账标记,
      // 不要求先取消挂账。直接关单与复核批准后执行两条路都经过这里,所以挂在这里而不是各写一遍。
      ...(row.parkedSince ? { parkedSince: null } : {}),
    },
  });
  if (upd.count === 0) throw new ReconExceptionConflictError(CONFLICT_MESSAGE);
  if (row.parkedSince) {
    await tx.reconExceptionNote.create({
      data: {
        tenantId: row.tenantId, exceptionId: row.id, authorId: params.actor, kind: 'system_event',
        body: `已处置(${closeReasonEntryOf(params.reason).label}),挂账标记随之清除(挂账始于 ${row.parkedSince.toISOString()})`,
      },
    });
  }
  // T35:D03(归集验真 MISMATCH)关单 ↔ `SweepRecord.acknowledgedAt` 同事务 —— 直接关单
  // (`closeException`)与复核批准后执行(`applyReviewedClose`)两条路都经过这个函数,所以
  // 挂在这里而不是两处各写一遍。条件限本租户 · 还是 MISMATCH · 还没被标过,幂等且不误伤
  // 已经从归集页处置过的行(那条路走的是 `sweep-ack`,直接写这一列,不经差错台)。
  if (row.dimension === 'D03' && row.sweepId) {
    await tx.sweepRecord.updateMany({
      where: { id: row.sweepId, tenantId: row.tenantId, status: 'MISMATCH', acknowledgedAt: null },
      data: { acknowledgedAt: now },
    });
  }
  await tx.reconExceptionNote.create({
    data: {
      tenantId: row.tenantId, exceptionId: row.id, authorId: params.actor, kind: 'comment',
      body: `关闭:${closeReasonEntryOf(params.reason).label} — ${params.note}`,
    },
  });
  await writeAudit({
    tenantId: row.tenantId, actorLabel: params.actorLabel, action: 'recon.exception.closed',
    targetType: 'ReconException', targetId: row.id,
    metadata: {
      reason: params.reason, note: params.note,
      unrecoveredMinor: params.unrecoveredMinor?.toString() ?? null,
      unrecoveredUsdCents: params.unrecoveredUsdCents?.toString() ?? null,
      ...(row.parkedSince ? { parkedClearedFrom: row.parkedSince.toISOString() } : {}),
    },
    tx,
  });
  return (await tx.reconException.findFirst({ where: { id: row.id } }))!;
}

export interface CloseExceptionInput {
  tenantId: string; exceptionId: string; reason: string; note: string;
  actor: string; actorLabel: string;
  /** **T30/D-448 勘误**:不追回金额不再由调用方传入——`unrecoveredMinor`/`unrecoveredUsdCents`
   *  已从入参删除。单人路径(`needsReview` 为否)由 `closeException` 在关单那一刻直接取
   *  `row.diffMinor`/`row.diffUsdCents` 写入;要走复核的由 `applyReviewedClose` 在批准执行
   *  那一刻取执行时的 `row.diffMinor`/`row.diffUsdCents` 写入(不是提交时的快照)。 */
}

/**
 * 证据型原因 → 当场核凭据,过了才关;没有凭据来源的证据型原因 → 拒绝。
 * 判断型原因(确认不追回 · 确认无需处理 · 登记为商户出金 · 转技术)→ 按 `needsReview`
 * (T30,`reconExceptionSpec.ts`)判:不需要复核 → 直接走「校验+写差额+关单」关掉(一人即可);
 * 需要复核 → 抛 `ReconExceptionReviewRequiredError`,**本文件不提交审批**(它不许 import
 * `approvals.ts`,见文件头铁律)—— 调用方改走 `reconCloseReview.closeWithReview`。
 */
export async function closeException(input: CloseExceptionInput): Promise<ReconException> {
  return prisma.$transaction(async (tx) => {
    const row = await loadForTransition(tx, input.tenantId, input.exceptionId);
    if (!['OPEN', 'CLAIMED'].includes(row.status) || !isValidTransition(row.status as ReconExceptionStatusCode, 'CLOSED', 'closed')) {
      throw new ReconExceptionError(`这张单当前状态(${row.status})不能直接关闭`);
    }
    const closeInput: ReconCloseInput = {
      reason: input.reason, note: input.note, diffMinor: row.diffMinor,
    };
    const validation = validateCloseInput(row.kind, closeInput);
    if (!validation.ok) throw new ReconExceptionError(validation.error);
    const reg = closeReasonEntryOf(validation.reason);
    if (reg.evidenceType === 'judgment') {
      const thresholdCents = await reconReviewThresholdCentsForTenant(tx, input.tenantId);
      // T10e 晚登记(PO 定 A,D-563):「登记为商户出金」关 D06 单时,读这张单窗口内已生效的登记合计交给纯层判定;
      // 合计与差额在容差内 → 一人即可,关单备注自动附上命中的登记单号。取不到窗口 → 不传,照旧复核。
      const withdrawal = validation.reason === 'REGISTERED_MERCHANT_WITHDRAWAL'
        ? await merchantWithdrawalsForException(tx, row) : null;
      const needs = needsReview({
        reason: validation.reason, severity: row.severity as 'CRITICAL' | 'NORMAL',
        diffUsdCentsAbs: absOf(row.diffUsdCents), thresholdCents,
        ...(withdrawal ? { merchantWithdrawal: withdrawal.check } : {}),
      });
      if (needs) {
        throw new ReconExceptionReviewRequiredError('这张单需要第二个人批准才能关闭,请通过复核入口提交(reconCloseReview.closeWithReview)');
      }
      if (withdrawal) {
        return applyClose(tx, row, {
          reason: validation.reason, note: `${input.note}(已核对已生效的商户出金登记:${withdrawal.refs.join('、')})`,
          closedBy: input.actorLabel, actor: input.actor, actorLabel: input.actorLabel,
          unrecoveredMinor: null, unrecoveredUsdCents: null,
        });
      }
      // D-448:不追回金额 = 关单那一刻单上的差额,服务端直接取,不收调用方传入;
      // 只有「确认不追回」(writesUnrecovered)才写,同为判断型的其余原因(登记为商户出金 /
      // 转技术)不写这个字段,写 null。
      return applyClose(tx, row, {
        reason: validation.reason, note: input.note, closedBy: input.actorLabel, actor: input.actor,
        actorLabel: input.actorLabel,
        unrecoveredMinor: reg.writesUnrecovered ? row.diffMinor : null,
        unrecoveredUsdCents: reg.writesUnrecovered ? row.diffUsdCents : null,
      });
    }
    if (!reg.evidenceCheckKind) {
      throw new ReconExceptionEvidenceError(`「${reg.label}」暂时没有凭据来源,不能自动关闭`);
    }
    const evidence = await checkEvidence(tx, reg.evidenceCheckKind, input.tenantId, row);
    if (!evidence.ok) throw new ReconExceptionEvidenceError(`不满足关闭凭据:${evidence.reason}`);
    // T34:「已人工配对」凭据核对通过后,再按累计配对金额判一次要不要复核(其余证据型原因
    // 没有复核分支,`needsReview` 对它们恒返回 false,见 reconExceptionSpec.ts)。
    if (validation.reason === 'MANUALLY_MATCHED') {
      const thresholdCents = await reconReviewThresholdCentsForTenant(tx, input.tenantId);
      const cumulative = await matchedCumulativeUsdCentsAbs(tx, input.tenantId, row.id);
      const needs = needsReview({
        reason: validation.reason, severity: row.severity as 'CRITICAL' | 'NORMAL',
        diffUsdCentsAbs: absOf(row.diffUsdCents), thresholdCents, matchedCumulativeUsdCentsAbs: cumulative,
      });
      if (needs) {
        throw new ReconExceptionReviewRequiredError('这张单需要第二个人批准才能关闭,请通过复核入口提交(reconCloseReview.closeWithReview)');
      }
    }
    return applyClose(tx, row, {
      reason: validation.reason, note: input.note, closedBy: input.actorLabel, actor: input.actor,
      actorLabel: input.actorLabel, unrecoveredMinor: null, unrecoveredUsdCents: null,
    });
  });
}

/**
 * D06 余额粗核单(`balance_down`)窗口内已生效的商户出金登记(T10e 晚登记,PO 定 A)。窗口 / 通道 / 容差取建单时
 * 写进快照的那几项(`fiatBalanceRecon.judgeBalanceWindowsFor`:`oursSnapshot.creditedFrom/To`、
 * `theirsSnapshot.channel/toleranceMinor`),币种取单上 `diffUnit`;任一项缺(非 D06 单、老快照)→ `null`(照旧复核)。
 */
async function merchantWithdrawalsForException(
  tx: Prisma.TransactionClient,
  row: ReconException,
): Promise<{ check: { confirmedSumMinor: bigint; diffMinor: bigint | null; toleranceMinor: bigint | null }; refs: string[] } | null> {
  if (row.dimension !== 'D06' || row.kind !== 'balance_down' || !row.diffUnit) return null;
  const ours = (row.oursSnapshot ?? {}) as Record<string, unknown>;
  const theirs = (row.theirsSnapshot ?? {}) as Record<string, unknown>;
  const from = typeof ours.creditedFrom === 'string' ? new Date(ours.creditedFrom) : null;
  const to = typeof ours.creditedTo === 'string' ? new Date(ours.creditedTo) : null;
  const channel = typeof theirs.channel === 'string' ? theirs.channel : null;
  const tol = typeof theirs.toleranceMinor === 'string' && /^\d+$/.test(theirs.toleranceMinor) ? BigInt(theirs.toleranceMinor) : null;
  if (!from || !to || Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || !channel || tol === null) return null;
  const w = await confirmedWithdrawalsInWindow(tx, { tenantId: row.tenantId, channel, currency: row.diffUnit, from, to });
  return { check: { confirmedSumMinor: w.sumMinor, diffMinor: row.diffMinor, toleranceMinor: tol }, refs: w.refs };
}

/**
 * **T30 专用**:复核批准后执行真正的关闭(§4.2「待复核 → 已关闭」那一行)。调用方是
 * `approvalActions.ts` 的 `recon.exceptionClose.execute`,只在审批通过那一刻才调它。
 *
 * ⚠️ **`reviewApprovalId` 核对说明**(任务卡第②段第4条,写理由留档,指挥官核过):
 * 审批执行上下文 `ApprovalExecuteContext`(`approvalActions.ts`)**不带正在执行的那张
 * 审批单自己的 id**——payload 是提交那一刻定格的,而提交时这张审批单自己的 id 还不存在
 * (先提交才拿得到 id),所以没有任何一处能在 payload 里塞入"我自己的 id"。查过
 * `approvals.ts` 的 `executeClaimed`:它只把 `tenantId / actorLabel / requestedBy /
 * requestedAt` 递给 `execute`,requestId 留在内核里不下发。
 * 因此改按**两条结构性保证**核实(任务卡允许的退路):
 *  ① `row.status === 'PENDING_REVIEW'`(下方判断)—— 状态机只有 `markPendingReview` 的
 *     条件更新能把单子迁进这个状态,且同一时刻只有一张审批单能"赢得"这次迁移
 *     (`markPendingReview` 按 id+租户+状态+版本号条件更新,并发提交只有一个成功);
 *  ② `row.reviewApprovalId` 非空(下方判断)—— 佐证这张单确实是经复核入口进来的,
 *     不是数据异常(如迁移脚本手改 status 却忘了写这一列);
 *  ③ **差额指纹在此之前已经核过**:`approvals.ts` 的 `executeClaimed` 在调 `execute`
 *     **之前**就已经拿 `currentFingerprint(tenantId, exceptionId)` 与提交时存的
 *     `targetFingerprint` 比对,不等就直接 FAILED、根本不会走到这里(`recon.exceptionClose`
 *     的 `currentFingerprint` 与 `reconCloseReview.ts` 提交时用的是同一个
 *     `reconExceptionSpec.reconExceptionDiffFingerprint`,判定口径只有一份)——
 *     这正是任务卡第 4 节行为 4「复核期间差额变了 → 审批作废」的落地点。
 * 三条合起来:能走到这里的,一定是「当前这张待复核单唯一挂着的那张审批单,且差额没变」,
 * 与真去比对 `params.reviewApprovalId === row.reviewApprovalId` 效果等价(后者本身也只能
 * 拿"当下从 exceptionId 反查出来的行"去比,不会比出第二个来源)。`reviewApprovalId` 参数
 * 因此改为**可选**:传了就多做一次显式相等断言(未来若某个调用方能拿到 id,直接受益);
 * 不传时只跑上面三条结构性核对。
 */
export async function applyReviewedClose(params: {
  tenantId: string; exceptionId: string; reason: string; note: string;
  closedBy: string; actor: string | null; actorLabel: string;
  reviewApprovalId?: string;
}): Promise<ReconException> {
  return prisma.$transaction(async (tx) => {
    const row = await loadForTransition(tx, params.tenantId, params.exceptionId);
    if (row.status !== 'PENDING_REVIEW') {
      throw new ReconExceptionError(`这张单当前状态(${row.status})不是待复核,不能走复核通过路径`);
    }
    if (!row.reviewApprovalId) {
      throw new ReconExceptionError('这张单处于待复核但没有关联的审批单,数据异常,不能走复核通过路径');
    }
    if (params.reviewApprovalId !== undefined && params.reviewApprovalId !== row.reviewApprovalId) {
      throw new ReconExceptionError('这张单关联的审批单与正在执行的不一致,已拒绝执行');
    }
    const validation = validateCloseInput(row.kind, {
      reason: params.reason, note: params.note, diffMinor: row.diffMinor,
    });
    if (!validation.ok) throw new ReconExceptionError(validation.error);
    const reg = closeReasonEntryOf(validation.reason);
    // T34:证据型原因(目前只有「已人工配对」会走到复核)在批准执行这一刻**重核一次凭据**——
    // 审批期间配对可能被改动(理论上;配对本身只追加不撤销,但保险起见与判断型同待遇),
    // 不能只信提交时的判断。任务卡第②段第4条。
    if (reg.evidenceType === 'evidence') {
      if (!reg.evidenceCheckKind) throw new ReconExceptionEvidenceError(`「${reg.label}」暂时没有凭据来源,不能自动关闭`);
      const evidence = await checkEvidence(tx, reg.evidenceCheckKind, params.tenantId, row);
      if (!evidence.ok) throw new ReconExceptionEvidenceError(`不满足关闭凭据:${evidence.reason}`);
    }
    // D-448:不追回金额按**执行这一刻**单上的差额写(不是提交审批时的快照)——审批内核已在
    // 调 execute 之前用差额指纹核过「提交时 = 现在」,这里再取一次现值只是把它落到列上。
    return applyClose(tx, row, {
      reason: validation.reason, note: params.note, closedBy: params.closedBy, actor: params.actor,
      actorLabel: params.actorLabel,
      unrecoveredMinor: reg.writesUnrecovered ? row.diffMinor : null,
      unrecoveredUsdCents: reg.writesUnrecovered ? row.diffUsdCents : null,
      reviewApprovalId: row.reviewApprovalId,
    });
  });
}

// ── 不明来款:挂账 / 取消挂账 · 认领后写回订单并关单(T12a,§4.6.1,D-586)──────────────

/**
 * 挂账 / 取消挂账。**不改状态**(仍是待处理 / 处理中),账龄照算;只许不明来款、只许 `OPEN` / `CLAIMED`、
 * 原因必填、按「id + 租户 + 状态 + 版本号 + 挂账标记」条件更新(两个人同时点只成一次);时间线 + 审计同事务。
 * 判据在纯层 `reconExceptionSpec.parkRefusal`。
 */
export async function setExceptionParked(p: {
  tenantId: string; exceptionId: string; actor: string; actorLabel: string; reason: string; action: 'park' | 'unpark';
  /** 调用方看到的版本号(页面上那一份);传了就按它判并发,不传按事务内读到的。 */
  expectedVersion?: number;
}): Promise<ReconException> {
  const reason = p.reason?.trim();
  if (!reason) throw new ReconExceptionError(p.action === 'park' ? '请填写挂账原因' : '请填写取消挂账的原因');
  return prisma.$transaction(async (tx) => {
    const row = await loadForTransition(tx, p.tenantId, p.exceptionId);
    const refusal = parkRefusal(row, p.action);
    if (refusal) throw new ReconExceptionError(refusal);
    if (p.expectedVersion !== undefined && p.expectedVersion !== row.version) throw new ReconExceptionConflictError(CONFLICT_MESSAGE);
    const now = new Date();
    const upd = await tx.reconException.updateMany({
      where: {
        id: row.id, tenantId: p.tenantId, status: row.status, version: row.version,
        parkedSince: p.action === 'park' ? null : { not: null },
      },
      data: { parkedSince: p.action === 'park' ? now : null, version: { increment: 1 } },
    });
    if (upd.count === 0) throw new ReconExceptionConflictError(CONFLICT_MESSAGE);
    await tx.reconExceptionNote.create({
      data: {
        tenantId: p.tenantId, exceptionId: row.id, authorId: p.actor, kind: 'comment',
        body: p.action === 'park' ? `挂账等待:${reason}` : `取消挂账:${reason}`,
      },
    });
    await writeAudit({
      tenantId: p.tenantId, actorLabel: p.actorLabel,
      action: p.action === 'park' ? 'recon.exception.parked' : 'recon.exception.unparked',
      targetType: 'ReconException', targetId: row.id,
      metadata: { reason, ...(p.action === 'unpark' && row.parkedSince ? { parkedSince: row.parkedSince.toISOString() } : {}) },
      tx,
    });
    return (await tx.reconException.findFirst({ where: { id: row.id } }))!;
  });
}

/**
 * 不明来款认领**入账成功之后**:把新订单号写回差错单,并以「已补入账」关单(凭据核对照常 —— 订单必须已入账)。
 * 调用方是认领编排 `inflowClaimRun.ts`(差错体系之外的文件;本文件不许 import 入账执行层,见文件头)。
 *
 * 额外核一条:订单的链上哈希必须就是这张单的那笔转账 —— 不许拿一张无关的已入账订单来关不明来款单。
 * 写回与关单在同一个事务里,任一步失败整体回滚(单子保持原状,由调用方在时间线写明「已入账、关单失败」)。
 */
export async function attachClaimOrderAndClose(p: {
  tenantId: string; exceptionId: string; orderId: string; note: string; actor: string | null; actorLabel: string;
}): Promise<ReconException> {
  return prisma.$transaction(async (tx) => {
    const row = await loadForTransition(tx, p.tenantId, p.exceptionId);
    if (row.kind !== 'unidentified_inflow') throw new ReconExceptionError('只有「不明来款」单能按认领结果关单');
    if (!['OPEN', 'CLAIMED'].includes(row.status) || !isValidTransition(row.status as ReconExceptionStatusCode, 'CLOSED', 'closed')) {
      throw new ReconExceptionError(`这张单当前状态(${row.status})不能关闭`);
    }
    const order = await tx.depositOrder.findFirst({ where: { id: p.orderId, tenantId: p.tenantId }, select: { txHash: true } });
    if (!order) throw new ReconExceptionEvidenceError('认领订单不存在或不属于本租户');
    if (!row.chainRef || (order.txHash ?? '').toLowerCase() !== row.chainRef.toLowerCase()) {
      throw new ReconExceptionEvidenceError('认领订单的链上哈希与这张单的转账不一致,不能用它关单');
    }
    const upd = await tx.reconException.updateMany({
      where: { id: row.id, tenantId: p.tenantId, status: row.status, version: row.version },
      data: { orderId: p.orderId, version: { increment: 1 } },
    });
    if (upd.count === 0) throw new ReconExceptionConflictError(CONFLICT_MESSAGE);
    const linked = (await tx.reconException.findFirst({ where: { id: row.id, tenantId: p.tenantId } }))!;
    const validation = validateCloseInput(linked.kind, { reason: 'ALREADY_CREDITED', note: p.note, diffMinor: linked.diffMinor });
    if (!validation.ok) throw new ReconExceptionError(validation.error);
    const reg = closeReasonEntryOf(validation.reason);
    const evidence = await checkEvidence(tx, reg.evidenceCheckKind!, p.tenantId, linked);
    if (!evidence.ok) throw new ReconExceptionEvidenceError(`不满足关闭凭据:${evidence.reason}`);
    return applyClose(tx, linked, {
      reason: validation.reason, note: p.note, closedBy: p.actorLabel, actor: p.actor,
      actorLabel: p.actorLabel, unrecoveredMinor: null, unrecoveredUsdCents: null,
    });
  });
}

/**
 * 不明来款认领过程中的**时间线 + 审计**(同事务):提交了认领审批 / 已入账但关单失败。
 * 后者是「静默失败」的唯一出口 —— 钱已经给了玩家,单子还开着,时间线必须写明订单号与失败原因。
 */
export async function noteInflowClaimEvent(p: {
  tenantId: string; exceptionId: string; actor: string | null; actorLabel: string;
  body: string; event: 'submitted' | 'close_failed';
  metadata: Record<string, unknown>;
}): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const row = await loadForTransition(tx, p.tenantId, p.exceptionId);
    await tx.reconExceptionNote.create({
      data: { tenantId: p.tenantId, exceptionId: row.id, authorId: p.actor, kind: 'system_event', body: p.body },
    });
    await writeAudit({
      tenantId: p.tenantId, actorLabel: p.actorLabel,
      action: p.event === 'submitted' ? 'recon.exception.inflow_claim_submitted' : 'recon.exception.inflow_claim_close_failed',
      targetType: 'ReconException', targetId: row.id, metadata: p.metadata as Prisma.InputJsonValue, tx,
    });
  });
}

// ── 复核状态迁移(T30):待复核 ↔ 处理中 ────────────────────────────────────────

/**
 * 待处理 / 处理中 → 待复核(§4.2「…review_requested」那一行)。**只由 `reconCloseReview.ts`
 * 在提交审批成功后调用**——它不做任何"要不要复核"的判定,判定已经在 `closeException` 里跑过
 * (它抛 `ReconExceptionReviewRequiredError` 才轮到调这个函数)。条件更新失败(被别人抢先改了)
 * 抛冲突错误,调用方要立刻撤掉刚提交的那张审批单,不留孤儿(任务卡第②段第5条)。
 */
export async function markPendingReview(p: {
  tenantId: string; exceptionId: string; reviewApprovalId: string; actor: string; actorLabel: string;
}): Promise<ReconException> {
  return prisma.$transaction(async (tx) => {
    const row = await loadForTransition(tx, p.tenantId, p.exceptionId);
    if (!isValidTransition(row.status as ReconExceptionStatusCode, 'PENDING_REVIEW', 'review_requested')) {
      throw new ReconExceptionError(`这张单当前状态(${row.status})不能提交复核`);
    }
    const upd = await tx.reconException.updateMany({
      where: { id: row.id, tenantId: p.tenantId, status: row.status, version: row.version },
      data: { status: 'PENDING_REVIEW', reviewApprovalId: p.reviewApprovalId, version: { increment: 1 } },
    });
    if (upd.count === 0) throw new ReconExceptionConflictError(CONFLICT_MESSAGE);
    await tx.reconExceptionNote.create({
      data: { tenantId: p.tenantId, exceptionId: row.id, authorId: p.actor, kind: 'system_event', body: '提交复核,等待第二人批准' },
    });
    await writeAudit({
      tenantId: p.tenantId, actorLabel: p.actorLabel, action: 'recon.exception.review_requested',
      targetType: 'ReconException', targetId: row.id, metadata: { reviewApprovalId: p.reviewApprovalId }, tx,
    });
    return (await tx.reconException.findFirst({ where: { id: row.id } }))!;
  });
}

/**
 * 待复核 → 处理中(§4.2「…review_rejected」那一行)。审批被驳回 / 过期 / 撤销 / 执行失败后,
 * 由下方 {@link syncReviewOutcome} 调用(驳回当场 + 升级任务每 10 分钟一轮兜底,见那里)。
 *
 * **幂等**:调用方传的 `reviewApprovalId` 必须等于单上正记着的那张(不等 = 已经被更新一轮
 * 的审批单同步过,这次传的是旧信息)——两种情况都**返回 `null`,不是抛错**:重复调用 /
 * 竞态都不重复写,调用方据此判断"这次要不要发通知"。
 */
export async function returnFromReview(p: {
  tenantId: string; exceptionId: string; reviewApprovalId: string; failReason: string;
  /** 单子如果此前是「待处理」(没人认领过)就提交了复核,退回时把它指派给这个人
   *  (通常是提交人),不然会变成"处理中却没有认领人"。已有认领人时不覆盖。 */
  fallbackAssignee?: { id: string } | null;
}): Promise<ReconException | null> {
  return prisma.$transaction(async (tx) => {
    const row = await tx.reconException.findFirst({ where: { id: p.exceptionId, tenantId: p.tenantId } });
    if (!row) return null;
    if (row.status !== 'PENDING_REVIEW' || row.reviewApprovalId !== p.reviewApprovalId) return null;
    const upd = await tx.reconException.updateMany({
      where: { id: row.id, tenantId: p.tenantId, status: 'PENDING_REVIEW', version: row.version },
      data: {
        status: 'CLAIMED', version: { increment: 1 },
        assigneeId: row.assigneeId ?? p.fallbackAssignee?.id ?? null,
        claimedAt: row.claimedAt ?? new Date(),
      },
    });
    if (upd.count === 0) return null;
    await tx.reconExceptionNote.create({
      data: { tenantId: p.tenantId, exceptionId: row.id, authorId: null, kind: 'system_event', body: `复核未通过,退回处理中:${p.failReason}` },
    });
    await writeAudit({
      tenantId: p.tenantId, actorLabel: '系统', action: 'recon.exception.review_rejected',
      targetType: 'ReconException', targetId: row.id, metadata: { reason: p.failReason, reviewApprovalId: p.reviewApprovalId }, tx,
    });
    return (await tx.reconException.findFirst({ where: { id: row.id } }))!;
  });
}

/** 终态但没有批准的审批结局 —— 命中即代表这张审批单不会再执行,该退回处理中了。 */
const TERMINAL_NOT_APPROVED = new Set(['REJECTED', 'EXPIRED', 'CANCELLED', 'FAILED']);

/**
 * 单张同步(T30 建,T41 从 `reconExceptionEscalate.ts` 搬来这里):驳回 / 过期 / 撤销 / 执行失败后把「待复核」的单
 * 退回「处理中」,时间线写「复核未通过,退回处理中:<原因>」,站内信通知提交人。
 * 主动 `prisma` 读关联审批单状态(**不 import `approvals.ts`**,差错体系的 import 闸,见文件头)。
 *
 * **两处调用,同一个函数**:
 *  · **驳回当场**(T41,走查前修复第 3 条):审批内核 `approvals.rejectRequest` 驳回落库后调动作注册表里
 *    `recon.exceptionClose.onRejected` → 本函数。此前只有下面那一处,驳回后最长要等约 10 分钟单子才退回。
 *  · **兜底**:升级任务(`reconExceptionEscalate.ts` 第 5 步,每 10 分钟一轮)—— 撤回 / 过期 / 执行失败没有当场回调,
 *    驳回那一下没赶上的(进程崩溃等)也由它补上。
 *
 * **只退回一次**(两处并发时):`returnFromReview` 的条件更新带「状态仍是 PENDING_REVIEW + 版本号」,
 * 同一张单只有一次能命中;没命中的一方返回 `null`,这里据此返回 `false`、**不发通知、不写时间线**。
 */
export async function syncReviewOutcome(tenantId: string, exceptionId: string): Promise<boolean> {
  const row = await prisma.reconException.findFirst({
    where: { id: exceptionId, tenantId }, select: { status: true, reviewApprovalId: true },
  });
  if (!row || row.status !== 'PENDING_REVIEW' || !row.reviewApprovalId) return false;
  const approval = await prisma.approvalRequest.findFirst({
    where: { id: row.reviewApprovalId, tenantId },
    select: { status: true, failReason: true, requestedBy: true },
  });
  if (!approval || !TERMINAL_NOT_APPROVED.has(approval.status)) return false;
  const failReason = approval.failReason ?? '审批未通过';
  const updated = await returnFromReview({
    tenantId, exceptionId, reviewApprovalId: row.reviewApprovalId, failReason,
    fallbackAssignee: { id: approval.requestedBy },
  });
  if (!updated) return false;
  await sendToOperator({
    tenantId, operatorId: approval.requestedBy, senderLabel: '对账差错台',
    title: '差错单复核未通过', body: `你提交的差错单复核未通过(${failReason}),已退回处理中,请重新处理。`,
  });
  return true;
}

// ── 系统自愈 ─────────────────────────────────────────────────────────────────

export async function autoClearException(p: { tenantId: string; exceptionId: string }): Promise<ReconException> {
  return prisma.$transaction(async (tx) => {
    const row = await loadForTransition(tx, p.tenantId, p.exceptionId);
    if (!kindSelfHealable(row.kind)) throw new ReconExceptionError(`细类「${row.kind}」不允许系统自愈`);
    if (!isValidTransition(row.status as ReconExceptionStatusCode, 'AUTO_CLEARED', 'autocleared')) {
      throw new ReconExceptionError(`这张单当前状态(${row.status})不能被系统自愈`);
    }
    const now = new Date();
    const upd = await tx.reconException.updateMany({
      where: { id: row.id, tenantId: p.tenantId, status: row.status, version: row.version },
      data: { status: 'AUTO_CLEARED', closedAt: now, closedBy: '系统', version: { increment: 1 } },
    });
    if (upd.count === 0) throw new ReconExceptionConflictError(CONFLICT_MESSAGE);
    await tx.reconExceptionNote.create({
      data: { tenantId: p.tenantId, exceptionId: row.id, authorId: null, kind: 'system_event', body: '系统重核一致,自动自愈' },
    });
    await writeAudit({
      tenantId: p.tenantId, actorLabel: '系统', action: 'recon.exception.autocleared',
      targetType: 'ReconException', targetId: row.id, metadata: {}, tx,
    });
    return (await tx.reconException.findFirst({ where: { id: row.id } }))!;
  });
}

// ── 重开(人工,原因必填;系统触发的重开走 `openOrRecur` 内部)────────────────

export async function reopenException(p: {
  tenantId: string; exceptionId: string; actor: string; actorLabel: string; reason: string;
}): Promise<ReconException> {
  const reason = p.reason?.trim();
  if (!reason) throw new ReconExceptionError('请填写重开原因');
  return prisma.$transaction(async (tx) => {
    const row = await loadForTransition(tx, p.tenantId, p.exceptionId);
    if (!isValidTransition(row.status as ReconExceptionStatusCode, 'OPEN', 'reopened')) {
      throw new ReconExceptionError(`这张单当前状态(${row.status})不能重开(只有已关闭/已自愈才能重开)`);
    }
    const upd = await tx.reconException.updateMany({
      where: { id: row.id, tenantId: p.tenantId, status: row.status, version: row.version },
      data: { status: 'OPEN', version: { increment: 1 } },
    });
    if (upd.count === 0) throw new ReconExceptionConflictError(CONFLICT_MESSAGE);
    // T35:与 `applyClose` 对称 —— 重开 D03 单要把归集页那行的 `acknowledgedAt` 清空,
    // 否则归集页显示「已核实」而差错台显示重开,两处状态对不上(同一个事实,一处清就都清)。
    if (row.dimension === 'D03' && row.sweepId) {
      await tx.sweepRecord.updateMany({
        where: { id: row.sweepId, tenantId: p.tenantId },
        data: { acknowledgedAt: null },
      });
    }
    await tx.reconExceptionNote.create({
      data: { tenantId: p.tenantId, exceptionId: row.id, authorId: p.actor, kind: 'comment', body: `重开:${reason}` },
    });
    await writeAudit({
      tenantId: p.tenantId, actorLabel: p.actorLabel, action: 'recon.exception.reopened',
      targetType: 'ReconException', targetId: row.id, metadata: { reason }, tx,
    });
    return (await tx.reconException.findFirst({ where: { id: row.id } }))!;
  });
}

// ── 评论(T4,只追加,不改状态)──────────────────────────────────────────────

/**
 * 附件走的是私有表 `ReconAttachment`(T33,战役「对账优化」,PRD
 * `docs/prd/2026-09-25-recon-private-attachments.md`),不是从前留位用的
 * `ReconExceptionNote.attachments` Json 列(该列已在第①段删除)。**上传与评论同一请求、
 * 同一事务**:校验在开事务前就跑完(`validateReconAttachments`,纯函数、不查库),
 * 任何一个文件不过,连评论都不会写;事务内写完笔记 + 附件行后,再写一条
 * `recon.attachment.uploaded` 审计(同事务,失败即回滚,呼应 PRD §3.1「不会有孤儿文件」)。
 * 不新增第二个写评论的入口。
 */
export async function addNoteToException(p: {
  tenantId: string; exceptionId: string; actor: string; actorLabel: string; body: string;
  /** 与评论同一请求提交的附件原始输入(未校验)。省略或空数组 = 纯文字评论。 */
  attachments?: ReconAttachmentRawInput[];
}): Promise<ReconException> {
  const body = p.body?.trim();
  if (!body) throw new ReconExceptionError('请填写评论内容');
  const validated = p.attachments && p.attachments.length > 0 ? validateReconAttachments(p.attachments) : [];
  return prisma.$transaction(async (tx) => {
    const row = await loadForTransition(tx, p.tenantId, p.exceptionId);
    const note = await tx.reconExceptionNote.create({
      data: { tenantId: p.tenantId, exceptionId: row.id, authorId: p.actor, kind: 'comment', body },
    });
    if (validated.length > 0) {
      await tx.reconAttachment.createMany({
        data: validated.map((a) => ({
          tenantId: p.tenantId, exceptionId: row.id, noteId: note.id, uploadedBy: p.actor,
          fileName: a.fileName, mimeType: a.mimeType, sizeBytes: a.sizeBytes, sha256: a.sha256, data: a.data,
        })),
      });
    }
    await writeAudit({
      tenantId: p.tenantId, actorLabel: p.actorLabel, action: 'recon.exception.note',
      targetType: 'ReconException', targetId: row.id, metadata: {}, tx,
    });
    if (validated.length > 0) {
      await writeAudit({
        tenantId: p.tenantId, actorLabel: p.actorLabel, action: 'recon.attachment.uploaded',
        targetType: 'ReconException', targetId: row.id,
        metadata: {
          noteId: note.id,
          attachments: validated.map((a) => ({ fileName: a.fileName, sizeBytes: a.sizeBytes, sha256: a.sha256 })),
        },
        tx,
      });
    }
    return row;
  });
}

// ── 读:按租户计数超期严重(升级 2 在中心托管下的平台侧计数入口,页面归 T23)──────

export async function countOverdueCriticalEscalation2(tenantId: string): Promise<number> {
  return prisma.reconException.count({
    where: { tenantId, status: { in: ['OPEN', 'CLAIMED'] }, severity: 'CRITICAL', escalationLevel: { gte: 2 } },
  });
}
