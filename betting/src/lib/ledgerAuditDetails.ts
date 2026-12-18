import 'server-only';
import { prisma } from './prisma';

/**
 * 账本自洽核对(D15)四类严重项的**明细取数层**(T14,战役「对账优化」)。
 *
 * `ledgerAudit.ts` 只数「有几个」,这里回答「是哪几条」—— 给
 * `ledgerAuditExceptions.ts` 逐条建差错单用。**口径必须与计数查询同源**:
 * · 漂移账户直接复用 `ledgerAudit.ts` 已导出的 `driftedAccountDetails`
 *   (计数查询①与它同一个 `WHERE a."userId" IS NOT NULL` 收窄,不在这里另写一份);
 * · 下面三个新查询的收窄条件逐条对齐 `ledgerAudit.ts` 里对应的计数查询
 *   (② 借贷不相抵、②ʹ 跨租户、②ʺ 重复系统账户)——每个函数头部注上对应哪一条。
 *
 * 全部按租户收窄(`tenantId` 等值条件,单值等值不进裸 SQL 租户守卫的判据面);
 * 唯一的例外是 `crossTenantEntryFacts`——跨租户核对天生要看两个租户,
 * 不传 `tenantId` 时是全平台扫(与 `ledgerAudit.ts` 现有的跨租户计数查询同源,
 * 那条查询同样不按租户收窄),传了就把「entry 属于它,或它的账户被牵连」两种都圈进来。
 */

// ── ① 借贷不相抵的凭证明细(对齐 ledgerAudit.ts 的 ②「HAVING SUM(amount) <> 0」)────

export interface UnbalancedEntryDetail {
  entryId: string;
  tenantId: string;
  /** 该凭证全部 postings 之和(理论恒为 0,非 0 才会出现在这里)。 */
  sumMinor: bigint;
}

export async function unbalancedEntryDetailsForTenant(tenantId: string, limit: number): Promise<UnbalancedEntryDetail[]> {
  const rows = await prisma.$queryRaw<Array<{ entryId: string; tenantId: string; sum_amt: string }>>`
    SELECT j.id AS "entryId", j."tenantId", x.sum_amt::numeric::text AS sum_amt
    FROM "JournalEntry" j
    JOIN (
      SELECT "journalEntryId", SUM(amount) AS sum_amt FROM "Posting" GROUP BY "journalEntryId" HAVING SUM(amount) <> 0
    ) x ON x."journalEntryId" = j.id
    WHERE j."tenantId" = ${tenantId}
    ORDER BY ABS(x.sum_amt) DESC
    LIMIT ${limit}
  `;
  return rows.map((r) => ({ entryId: r.entryId, tenantId: r.tenantId, sumMinor: BigInt(r.sum_amt) }));
}

// ── ② 跨租户凭证明细(对齐 ledgerAudit.ts 的 ②ʹ「a."tenantId" <> j."tenantId"」)────

export interface CrossTenantEntryFact {
  entryId: string;
  /** 这张凭证自己声明的租户(`JournalEntry.tenantId`)。 */
  entryTenantId: string;
  /** 被牵连进来的**另一个**租户(这条腿的账户所属租户)。 */
  foreignTenantId: string;
  foreignAccountId: string;
  foreignAccountType: string;
  foreignAccountCurrency: string;
  amountMinor: bigint;
}

/**
 * 跨租户凭证的逐条事实(每条腿一行)。**不按单个租户收窄取「全部」**——
 * 建单要给「涉及的每个租户」各开一张单(任务卡第 2 节做法 1),缺了任一侧就会漏建。
 * 传 `tenantId` 时收窄成「entry 属于它,或它的某条腿属于它」(E2E 用,避免共享库噪音)。
 */
export async function crossTenantEntryFacts(limit: number, tenantId?: string): Promise<CrossTenantEntryFact[]> {
  const rows = tenantId
    ? await prisma.$queryRaw<Array<{
      entryId: string; entryTenantId: string; foreignTenantId: string;
      foreignAccountId: string; foreignAccountType: string; foreignAccountCurrency: string; amount: string;
    }>>`
      SELECT p."journalEntryId" AS "entryId", j."tenantId" AS "entryTenantId",
             a."tenantId" AS "foreignTenantId", a.id AS "foreignAccountId",
             a.type::text AS "foreignAccountType", a.currency AS "foreignAccountCurrency",
             p.amount::text AS amount
      FROM "Posting" p
      JOIN "JournalEntry" j ON j.id = p."journalEntryId"
      JOIN "Account" a      ON a.id = p."accountId"
      WHERE a."tenantId" <> j."tenantId" AND (j."tenantId" = ${tenantId} OR a."tenantId" = ${tenantId})
      ORDER BY p."journalEntryId"
      LIMIT ${limit}
    `
    : await prisma.$queryRaw<Array<{
      entryId: string; entryTenantId: string; foreignTenantId: string;
      foreignAccountId: string; foreignAccountType: string; foreignAccountCurrency: string; amount: string;
    }>>`
      SELECT p."journalEntryId" AS "entryId", j."tenantId" AS "entryTenantId",
             a."tenantId" AS "foreignTenantId", a.id AS "foreignAccountId",
             a.type::text AS "foreignAccountType", a.currency AS "foreignAccountCurrency",
             p.amount::text AS amount
      FROM "Posting" p
      JOIN "JournalEntry" j ON j.id = p."journalEntryId"
      JOIN "Account" a      ON a.id = p."accountId"
      WHERE a."tenantId" <> j."tenantId"
      ORDER BY p."journalEntryId"
      LIMIT ${limit}
    `;
  return rows.map((r) => ({
    entryId: r.entryId, entryTenantId: r.entryTenantId, foreignTenantId: r.foreignTenantId,
    foreignAccountId: r.foreignAccountId, foreignAccountType: r.foreignAccountType,
    foreignAccountCurrency: r.foreignAccountCurrency, amountMinor: BigInt(r.amount),
  }));
}

// ── ③ 重复系统账户组明细(对齐 ledgerAudit.ts 的 ②ʺ「userId IS NULL … HAVING count(*) > 1」)────

export interface DuplicateSystemAccountGroupDetail {
  tenantId: string;
  type: string;
  currency: string;
  accountIds: string[];
}

export async function duplicateSystemAccountGroupDetailsForTenant(
  tenantId: string, limit: number,
): Promise<DuplicateSystemAccountGroupDetail[]> {
  const rows = await prisma.$queryRaw<Array<{ tenantId: string; type: string; currency: string; ids: string[] }>>`
    SELECT "tenantId", type::text AS type, currency, array_agg(id ORDER BY id) AS ids
    FROM "Account"
    WHERE "userId" IS NULL AND "tenantId" = ${tenantId}
    GROUP BY "tenantId", type, currency
    HAVING count(*) > 1
    LIMIT ${limit}
  `;
  return rows.map((r) => ({ tenantId: r.tenantId, type: r.type, currency: r.currency, accountIds: r.ids }));
}
