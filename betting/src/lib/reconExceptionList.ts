import 'server-only';
import type { Prisma, ReconException, ReconExceptionNote } from '@prisma/client';
import { prisma } from './prisma';
import { DomainError } from './domainError';
import { hasPermission } from './adminSession';
import { ageBracket, type ReconAgeBracket, DAY_MS, UNCLOSED_RECON_EXCEPTION_STATUSES } from './reconExceptionSpec';

/**
 * 对账差错台 · 读侧服务(T4,战役「对账优化」)。**`server-only`**;每个函数显式收 `tenantId`,
 * 每条查询都带租户作用域。禁止 import 审批内核(`approvals.ts`)与执行层
 * (`ledger.ts`/`deposits.ts`/`withdrawals.ts`/`manualDeposit*.ts`/`payout*.ts`)——
 * 与 `reconExceptions.ts` 同一条铁律,`test/reconExceptionImportGuard.test.ts` 一并钉着本文件。
 * 账龄档与超期判定只调 `reconExceptionSpec.ts` 里已有的函数,不另写。
 */

export class ReconExceptionListError extends DomainError {}

export type ReconExceptionView = 'mine' | 'unclaimed' | 'pendingReview' | 'overdue' | 'unidentifiedInflow' | 'all';

export const RECON_EXCEPTION_VIEWS: readonly ReconExceptionView[] = [
  'mine', 'unclaimed', 'pendingReview', 'overdue', 'unidentifiedInflow', 'all',
];

export interface ReconExceptionFilters {
  dimension?: string;
  kind?: string;
  severity?: 'CRITICAL' | 'NORMAL';
  status?: string;
  source?: 'SYSTEM' | 'SUPPORT' | 'MANUAL';
  ageBracket?: ReconAgeBracket;
  assigneeId?: string;
  /** 窗口日 `YYYY-MM-DD`(T11b:法币渠道对账页「去差错台」按窗口深链)。 */
  windowDay?: string;
  /** 差错单 id(T15 第③段:余额调节页逐张链到差错台 `?id=`,只筛这一张)。仍与租户条件 AND,别的租户的 id 查出来是空。 */
  id?: string;
}

export interface ReconExceptionListParams extends ReconExceptionFilters {
  view: ReconExceptionView;
  page: number;
  pageSize: number;
}

/** 视图的固定约束(§4.2/任务卡 §1)。「我的」= 我当前认领着的(含待复核那些)。 */
function viewWhere(view: ReconExceptionView, now: Date, actorId: string): Prisma.ReconExceptionWhereInput {
  switch (view) {
    case 'mine':
      return { assigneeId: actorId, status: { in: ['CLAIMED', 'PENDING_REVIEW'] } };
    case 'unclaimed':
      return { status: 'OPEN' };
    case 'pendingReview':
      return { status: 'PENDING_REVIEW' };
    case 'overdue':
      return { status: { in: [...UNCLOSED_RECON_EXCEPTION_STATUSES] }, dueAt: { lt: now } };
    case 'unidentifiedInflow':
      return { kind: 'unidentified_inflow', status: { in: [...UNCLOSED_RECON_EXCEPTION_STATUSES] } };
    case 'all':
      return {};
  }
}

/** 账龄档 → firstSeenAt 的日期区间(与 `reconExceptionSpec.ageBracket` 同一份边界:1 / 3 / 7 天)。 */
function ageBracketWhere(bracket: ReconAgeBracket, now: Date): Prisma.ReconExceptionWhereInput {
  const t = now.getTime();
  switch (bracket) {
    case 'WITHIN_1D': return { firstSeenAt: { gt: new Date(t - DAY_MS) } };
    case 'D1_3': return { firstSeenAt: { lte: new Date(t - DAY_MS), gt: new Date(t - 3 * DAY_MS) } };
    case 'D3_7': return { firstSeenAt: { lte: new Date(t - 3 * DAY_MS), gt: new Date(t - 7 * DAY_MS) } };
    case 'OVER_7D': return { firstSeenAt: { lte: new Date(t - 7 * DAY_MS) } };
  }
}

function filtersWhere(f: ReconExceptionFilters, now: Date): Prisma.ReconExceptionWhereInput[] {
  const clauses: Prisma.ReconExceptionWhereInput[] = [];
  if (f.dimension) clauses.push({ dimension: f.dimension });
  if (f.kind) clauses.push({ kind: f.kind });
  if (f.severity) clauses.push({ severity: f.severity });
  if (f.status) clauses.push({ status: f.status as Prisma.EnumReconExceptionStatusFilter['equals'] });
  if (f.source) clauses.push({ source: f.source });
  if (f.assigneeId) clauses.push({ assigneeId: f.assigneeId });
  if (f.windowDay) clauses.push({ windowDay: f.windowDay });
  if (f.id) clauses.push({ id: f.id });
  if (f.ageBracket) clauses.push(ageBracketWhere(f.ageBracket, now));
  return clauses;
}

export interface ReconExceptionListResult {
  rows: ReconException[];
  total: number;
}

/** 列表:视图 × 筛选 × 分页,每条查询都带 `tenantId`。 */
export async function listExceptions(tenantId: string, actorId: string, params: ReconExceptionListParams): Promise<ReconExceptionListResult> {
  const now = new Date();
  const page = Math.max(1, Math.floor(params.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Math.floor(params.pageSize) || 20));
  const where: Prisma.ReconExceptionWhereInput = {
    tenantId,
    AND: [viewWhere(params.view, now, actorId), ...filtersWhere(params, now)],
  };
  const [rows, total] = await Promise.all([
    prisma.reconException.findMany({
      where, orderBy: [{ dueAt: 'asc' }, { firstSeenAt: 'asc' }],
      skip: (page - 1) * pageSize, take: pageSize,
    }),
    prisma.reconException.count({ where }),
  ]);
  return { rows, total };
}

/** 各视图角标计数(页签角标)—— 只按视图自身的固定约束算全集,不叠加当前筛选(admin-design「计数按全集算」)。 */
export async function viewCounts(tenantId: string, actorId: string): Promise<Record<ReconExceptionView, number>> {
  const now = new Date();
  const entries = await Promise.all(RECON_EXCEPTION_VIEWS.map(async (view) => {
    const count = await prisma.reconException.count({ where: { tenantId, ...viewWhere(view, now, actorId) } });
    return [view, count] as const;
  }));
  return Object.fromEntries(entries) as Record<ReconExceptionView, number>;
}

/** 附件元信息(不带内容,PRD §5「详情接口:每条评论带附件元信息…不带内容」)。 */
export interface ReconAttachmentMeta { id: string; fileName: string; mimeType: string; sizeBytes: number }

export interface ReconExceptionDetail {
  exception: ReconException;
  notes: (ReconExceptionNote & { attachments: ReconAttachmentMeta[] })[];
}

export async function getExceptionDetail(tenantId: string, exceptionId: string): Promise<ReconExceptionDetail> {
  const exception = await prisma.reconException.findFirst({ where: { id: exceptionId, tenantId } });
  if (!exception) throw new ReconExceptionListError('查无此单');
  const notes = await prisma.reconExceptionNote.findMany({
    where: { tenantId, exceptionId }, orderBy: { createdAt: 'asc' },
  });
  // 附件表按 (tenantId, exceptionId) 直接过滤,不必先收集 noteId 再 in 查——见 T33 PRD §5。
  const attachmentRows = await prisma.reconAttachment.findMany({
    where: { tenantId, exceptionId },
    select: { id: true, noteId: true, fileName: true, mimeType: true, sizeBytes: true },
    orderBy: { createdAt: 'asc' },
  });
  const byNote = new Map<string, ReconAttachmentMeta[]>();
  for (const a of attachmentRows) {
    const arr = byNote.get(a.noteId) ?? [];
    arr.push({ id: a.id, fileName: a.fileName, mimeType: a.mimeType, sizeBytes: a.sizeBytes });
    byNote.set(a.noteId, arr);
  }
  return { exception, notes: notes.map((n) => ({ ...n, attachments: byNote.get(n.id) ?? [] })) };
}

/** 附件上传前的归属校验(T4):这张单确实属于本租户,不是随便一个 id 就能挂附件。 */
export async function assertExceptionInTenant(tenantId: string, exceptionId: string): Promise<void> {
  const row = await prisma.reconException.findFirst({ where: { id: exceptionId, tenantId }, select: { id: true } });
  if (!row) throw new ReconExceptionListError('查无此单');
}

export interface ReconOperatorOption { id: string; label: string }

/** 转派候选人:本租户持有 `recon.manage`(含租户超管)的在职操作员,不含当前操作员自己。 */
export async function listReconAssignees(tenantId: string, excludeOperatorId: string): Promise<ReconOperatorOption[]> {
  const ops = await prisma.operator.findMany({
    where: { tenantId, status: 'ACTIVE' }, include: { role: true }, orderBy: { createdAt: 'asc' },
  });
  return ops
    .filter((o) => o.id !== excludeOperatorId && hasPermission(o, 'recon.manage'))
    .map((o) => ({ id: o.id, label: o.name ? `${o.name}(${o.email})` : o.email }));
}
