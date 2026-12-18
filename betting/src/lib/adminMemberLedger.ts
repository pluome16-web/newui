import 'server-only';
import { prisma } from './prisma';
import { getUserLedgerHistory, ledgerKindLabel, type LedgerHistoryItem } from './ledger';
import { resolveWalletRefs } from './walletRoundNo';
import { ledgerCategoryFilter } from './ledgerCategorySpec';
import { ledgerNoteOf } from './ledgerNoteSpec';
import { parseFundsPage, dateRangeToUtc } from './fundsListSpec';
import { ACCOUNT_CURRENCY } from './money';
import { DomainError } from './domainError';
import { MEMBER_LEDGER_EXPORT_MAX } from './memberLedgerSpec';
import { looksLikePlayerNo } from './playerNoSpec';

// 后台「会员账变」读侧(PRD 2026-10-03-member-funds-and-ledger §3.2)。只读。
//
// 账变就是玩家端「交易记录」那一份(`getUserLedgerHistory`),**不另写查询**:
// 余额按整个账户累加,筛类型 / 时间之后「变动后余额」照样是真实余额;类型分组、类型名、编号、备注
// 全部取共用口径(`ledgerCategorySpec` / `ledgerKindLabel` / `resolveWalletRefs` / `ledgerNoteOf`)。


export class MemberNotFoundError extends DomainError {
  constructor() { super('没有这个会员(或不属于本站)', 404); }
}

export class MemberLedgerExportTooLargeError extends DomainError {
  constructor(total: number) {
    super(`当前筛选下有 ${total.toLocaleString('en-US')} 条,超过导出上限 ${MEMBER_LEDGER_EXPORT_MAX.toLocaleString('en-US')} 条,请缩小时间范围`, 400);
  }
}

export interface MemberLedgerArgs {
  tenantId: string;
  tzOffsetMin: number;
  userId: string;
  category?: string | null;
  /** `YYYY-MM-DD`,按站点时区解释(含当天) */
  from?: string | null;
  to?: string | null;
}

export interface MemberLedgerRow {
  id: string;
  createdAt: Date;
  kind: string;
  amountCents: bigint;
  balanceBeforeCents: bigint;
  balanceAfterCents: bigint;
  refKind: string;
  refValue: string | null;
  /** 提现那几行是提现单状态,其余恒「已完成」 */
  status: string;
  note: string | null;
}

/**
 * 账变页的选人框(只按用户名模糊 / 完整玩家编号精确,最多 10 个)。
 * 权限是「查看交易」而不是「查看用户」——「财务」角色只有前者,借用户列表的接口他会被拒。
 * **不按邮箱搜**:没有「查看用户」的人能拿邮箱试出「这个邮箱是不是本站会员」。
 */
export async function searchMembers(tenantId: string, q: string) {
  const term = q.trim();
  if (!term) return [];
  return prisma.user.findMany({
    where: {
      tenantId,
      ...(looksLikePlayerNo(term) ? { playerNo: term } : { username: { contains: term, mode: 'insensitive' as const } }),
    },
    orderBy: { createdAt: 'desc' },
    take: 10,
    select: { id: true, username: true, playerNo: true },
  });
}

/** 先确认会员属于本租户 —— 来源只信会话里的租户,不信传参(隔离 rule)。 */
export async function memberOfTenant(tenantId: string, userId: string) {
  if (!userId) return null;
  return prisma.user.findFirst({
    where: { id: userId, tenantId },
    select: { id: true, username: true, playerNo: true },
  });
}

async function toRows(tenantId: string, userId: string, items: readonly LedgerHistoryItem[]): Promise<MemberLedgerRow[]> {
  const refs = await resolveWalletRefs(prisma, { tenantId, userId }, items);
  return items.map((it) => {
    const ref = refs.get(it.id) ?? { kind: 'other' as const, value: null };
    return {
      id: it.id,
      createdAt: it.createdAt,
      kind: ledgerKindLabel(it.type, it.metadata),
      amountCents: it.amount,
      balanceBeforeCents: it.balanceAfter - it.amount,
      balanceAfterCents: it.balanceAfter,
      refKind: ref.kind,
      refValue: ref.value,
      status: it.withdrawalStatus ?? 'COMPLETED',
      note: ledgerNoteOf(it.metadata),
    };
  });
}

function filterOf(args: MemberLedgerArgs) {
  const range = dateRangeToUtc(args.from, args.to, args.tzOffsetMin);
  return { ...ledgerCategoryFilter(args.category), from: range.gte, to: range.lt };
}

export async function listMemberLedger(args: MemberLedgerArgs & { page?: string | null; pageSize?: string | null }) {
  const member = await memberOfTenant(args.tenantId, args.userId);
  if (!member) throw new MemberNotFoundError();
  const { skip, take, page, pageSize } = parseFundsPage(args.page, args.pageSize);
  const { items, total } = await getUserLedgerHistory(member.id, args.tenantId, ACCOUNT_CURRENCY, {
    limit: take, offset: skip, ...filterOf(args),
  });
  return { member, rows: await toRows(args.tenantId, member.id, items), total, page, pageSize };
}

/** 导出用:当前筛选下的全部行。超过上限抛 `MemberLedgerExportTooLargeError`(先数再取,不截断)。 */
export async function exportMemberLedger(args: MemberLedgerArgs) {
  const member = await memberOfTenant(args.tenantId, args.userId);
  if (!member) throw new MemberNotFoundError();
  const filter = filterOf(args);
  const probe = await getUserLedgerHistory(member.id, args.tenantId, ACCOUNT_CURRENCY, { limit: 1, ...filter });
  if (probe.total > MEMBER_LEDGER_EXPORT_MAX) throw new MemberLedgerExportTooLargeError(probe.total);
  const { items, total } = await getUserLedgerHistory(member.id, args.tenantId, ACCOUNT_CURRENCY, {
    limit: Math.max(probe.total, 1), maxLimit: MEMBER_LEDGER_EXPORT_MAX, ...filter,
  });
  return { member, rows: await toRows(args.tenantId, member.id, items), total };
}
