import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { auditVerdict, type LedgerAuditFacts, type TenantLiability } from './ledgerAuditSpec';

/**
 * 账本自洽核对的**取数层**(判据在 `ledgerAuditSpec.ts`,那一层无 IO、可测)。
 *
 * 三条查询,各回答一个问题:
 *  ① 每个账户的缓存余额,等不等于它全部分录之和?(`Account.balance` 是累加出来的缓存列)
 *  ② 每张凭证的分录,求和是不是 0?(写入时拦过一次,这里是事后复核)
 *  ③ 每个租户欠玩家多少钱?(偿付能力的负债那一半)
 *
 * ── 为什么用原生 SQL 而不是 Prisma 的聚合 ────────────────────────────────
 * 金额是 BigInt,而这里要做的是**跨表比较**(账户 vs 分录求和)。用 Prisma
 * 分两次取回内存里比,等于把全部账户和全部分录拉进进程 —— 数据量大起来直接爆内存。
 * 交给数据库比,进程里只留下"有几个不一致"这个数。
 *
 * ── 精度 ────────────────────────────────────────────────────────────────
 * 金额列是 int8。求和用 `::numeric` 再回读成字符串,**绝不让 JS number 碰它** ——
 * 超过 2^53 的分录合计会被浮点悄悄改掉,而这正是这条检查要发现的那类问题。
 */

export interface LedgerAuditResult extends LedgerAuditFacts {
  level: 'ok' | 'warn' | 'critical';
  detail: string;
  liabilities: TenantLiability[];
  totalLiabilityMinor: bigint;
  /** **逐租户**的核对结论(2026-08-31 盘点 #9,口径说明见 `tenantAudits`)。 */
  perTenant: TenantLedgerAudit[];
}

/**
 * 单个租户的账本核对结论。
 *
 * ── 为什么必须有这一层(盘点 #9)──────────────────────────────────────────
 * 本函数是**跨租户**跑一遍的,而它的结论此前只写进一个全局 key `cron:ledger-audit`,
 * 租户对账页直接读那一条 —— 于是**租户 A 的页面上显示着租户 B 造成的
 * 「对不上 · 差额 $X」**,A 无从查证也无从处理;反过来 A 自己的漂移也显示在所有人页上。
 * 跨租户的数字出现在租户页面上,既是隔离面的问题,也是「给了一个无法行动的数字」。
 *
 * 照 `solvency` 的先例:平台侧留全局汇总(给服务状况页与告警),
 * **每个租户另写一行**,租户页只读自己那行。
 *
 * ⚠️ 逐租户的判定**刻意不带** `systemSnapshotAgeMs` 与 `durationMs` ——
 * 那两个是平台级运维事实(汇总任务停没停、全表扫慢不慢),不是"这个租户的账对不对"。
 * 塞给租户会让他看到一条自己既看不懂、也动不了的告警。
 */
export interface TenantLedgerAudit {
  tenantId: string;
  slug: string;
  accountsChecked: number;
  driftedAccounts: number;
  driftAbsMinor: bigint;
  unbalancedEntries: number;
  /**
   * 重复系统账户组数(T14,战役「对账优化」)。`tenantAudits()` 内部一直在算这个值
   * (`dupByTenant.get(tenantId)`,随 `LedgerAuditFacts` 一起 `...f` 展开进返回对象),
   * 只是此前这个接口没声明它——调用方拿不到类型,等于这个字段不存在。补上后
   * `ledgerAuditExceptions.ts` 才能按「这个租户有没有重复系统账户组」决定要不要拉明细。
   */
  duplicateSystemAccountGroups: number;
  negativeUserAccounts: number;
  level: 'ok' | 'warn' | 'critical';
  detail: string;
}

export async function runLedgerAudit(): Promise<LedgerAuditResult> {
  const t0 = Date.now();

  // ① 缓存余额 vs 分录求和,**只查有主账户**(USER/REFERRAL/RAKEBACK/BONUS ——
  //    它们仍是逐笔实时增量,仍可能漂移)。无主账户(批三 v2)是定时快照,
  //    落后于分录是常态,查它会恒报 critical —— 口径说明见 spec 头注释。判据与
  //    ledger.ts 同源:「有没有主人」,不是「类型是不是 USER」。
  //    LEFT JOIN:一条分录都没有的账户,余额必须是 0。
  const drift = await prisma.$queryRaw<Array<{ checked: bigint; drifted: bigint; drift_abs: string }>>`
    SELECT count(*)::bigint                                                     AS checked,
           count(*) FILTER (WHERE a.balance <> COALESCE(s.sum_amt, 0))::bigint  AS drifted,
           COALESCE(SUM(ABS(a.balance - COALESCE(s.sum_amt, 0))), 0)::numeric::text AS drift_abs
    FROM "Account" a
    LEFT JOIN (
      SELECT "accountId", SUM(amount) AS sum_amt FROM "Posting" GROUP BY "accountId"
    ) s ON s."accountId" = a.id
    WHERE a."userId" IS NOT NULL
  `;

  // ①ʹ 系统账户快照的新鲜度(汇总任务静默停摆的兜底信号)。
  const snapshot = await prisma.$queryRaw<Array<{ age_ms: string | null }>>`
    SELECT (EXTRACT(EPOCH FROM (now() - MIN("updatedAt"))) * 1000)::bigint::text AS age_ms
    FROM "Account" WHERE "userId" IS NULL
  `;

  // ② 借贷不相抵的凭证。理论恒为 0 —— 非 0 说明有绕过 postJournal 的写入。
  const unbalanced = await prisma.$queryRaw<Array<{ n: bigint }>>`
    SELECT count(*)::bigint AS n FROM (
      SELECT "journalEntryId" FROM "Posting" GROUP BY "journalEntryId" HAVING SUM(amount) <> 0
    ) x
  `;

  // ②ʹ **跨租户的凭证**(2026-09-01 盘点)。理论恒为 0 —— `postJournal` 现在收账户对象
  //     并当场比对租户,写入时就拦得住。这条守的是绕过它的入口(数据修复脚本、迁移、裸 SQL)。
  const crossTenant = await prisma.$queryRaw<Array<{ n: bigint }>>`
    SELECT count(DISTINCT p."journalEntryId")::bigint AS n
    FROM "Posting" p
    JOIN "JournalEntry" j ON j.id = p."journalEntryId"
    JOIN "Account" a      ON a.id = p."accountId"
    WHERE a."tenantId" <> j."tenantId"
  `;

  // ②ʺ **重复的系统账户**(2026-09-01 盘点,L4 第三步)。
  //     判据**不是**余额漂移 —— 劈成两行之后两行各自都自洽,那条查不到。
  //     数的是「无主账户按 (租户, 类型, 币种) 分组有没有多于一行」。
  const dupSystem = await prisma.$queryRaw<Array<{ n: bigint }>>`
    SELECT count(*)::bigint AS n FROM (
      SELECT "tenantId", type, currency
      FROM "Account" WHERE "userId" IS NULL
      GROUP BY "tenantId", type, currency HAVING count(*) > 1
    ) x
  `;

  // ③ 玩家账户负余额。**不是异常**(冲正欠款),只是要可见 —— 见 spec 里的说明。
  const negative = await prisma.$queryRaw<Array<{ n: bigint }>>`
    SELECT count(*)::bigint AS n FROM "Account" WHERE type = 'USER' AND balance < 0
  `;

  // ④ 每个租户欠玩家多少(偿付能力的负债那一半)。
  const liab = await prisma.$queryRaw<Array<{ tenantId: string; slug: string; total: string; accounts: bigint }>>`
    SELECT t.id AS "tenantId", t.slug,
           COALESCE(SUM(a.balance), 0)::numeric::text AS total,
           count(a.id)::bigint                        AS accounts
    FROM "Tenant" t
    LEFT JOIN "Account" a ON a."tenantId" = t.id AND a.type = 'USER'
    GROUP BY t.id, t.slug
    ORDER BY t.slug
  `;

  const facts: LedgerAuditFacts = {
    accountsChecked: Number(drift[0]?.checked ?? 0n),
    driftedAccounts: Number(drift[0]?.drifted ?? 0n),
    driftAbsMinor: BigInt(drift[0]?.drift_abs ?? '0'),
    unbalancedEntries: Number(unbalanced[0]?.n ?? 0n),
    crossTenantEntries: Number(crossTenant[0]?.n ?? 0n),
    duplicateSystemAccountGroups: Number(dupSystem[0]?.n ?? 0n),
    negativeUserAccounts: Number(negative[0]?.n ?? 0n),
    durationMs: Date.now() - t0,
    systemSnapshotAgeMs: snapshot[0]?.age_ms == null ? null : Number(snapshot[0].age_ms),
  };
  const verdict = auditVerdict(facts);
  const perTenant = await tenantAudits();
  const liabilities: TenantLiability[] = liab.map((r) => ({
    tenantId: r.tenantId,
    slug: r.slug,
    playerLiabilityMinor: BigInt(r.total),
    playerAccounts: Number(r.accounts),
  }));

  return {
    ...facts,
    level: verdict.level,
    detail: verdict.detail,
    liabilities,
    totalLiabilityMinor: liabilities.reduce((s, r) => s + r.playerLiabilityMinor, 0n),
    perTenant,
  };
}

/**
 * 逐租户的漂移 / 不相抵 / 负余额,并复用同一个判定函数得出结论。
 *
 * **判定复用 `auditVerdict`,不另写一套** —— 各写一遍的形态是平台页说「对不上」
 * 而租户页说「自洽」,两边都不知道对方在说什么。这里只是把喂进去的事实收窄到一个租户。
 */
async function tenantAudits(): Promise<TenantLedgerAudit[]> {
  // 漂移与负余额:按租户分组。判据与上面那条全局查询同源(有主账户 / LEFT JOIN 求和)。
  const rows = await prisma.$queryRaw<Array<{
    tenantId: string; slug: string; checked: bigint; drifted: bigint; drift_abs: string; negative: bigint;
  }>>`
    SELECT t.id AS "tenantId", t.slug,
           count(a.id) FILTER (WHERE a."userId" IS NOT NULL)::bigint                                       AS checked,
           count(a.id) FILTER (WHERE a."userId" IS NOT NULL
                                 AND a.balance <> COALESCE(s.sum_amt, 0))::bigint                          AS drifted,
           COALESCE(SUM(ABS(a.balance - COALESCE(s.sum_amt, 0)))
                    FILTER (WHERE a."userId" IS NOT NULL), 0)::numeric::text                               AS drift_abs,
           count(a.id) FILTER (WHERE a.type = 'USER' AND a.balance < 0)::bigint                            AS negative
    FROM "Tenant" t
    LEFT JOIN "Account" a ON a."tenantId" = t.id
    LEFT JOIN (
      SELECT "accountId", SUM(amount) AS sum_amt FROM "Posting" GROUP BY "accountId"
    ) s ON s."accountId" = a.id
    GROUP BY t.id, t.slug
    ORDER BY t.slug
  `;
  // 借贷不相抵的凭证,按租户。理论恒为 0 —— 非 0 说明有绕过 postJournal 的写入。
  const unbal = await prisma.$queryRaw<Array<{ tenantId: string; n: bigint }>>`
    SELECT j."tenantId", count(*)::bigint AS n FROM (
      SELECT "journalEntryId" FROM "Posting" GROUP BY "journalEntryId" HAVING SUM(amount) <> 0
    ) x JOIN "JournalEntry" j ON j.id = x."journalEntryId"
    GROUP BY j."tenantId"
  `;
  const unbalByTenant = new Map(unbal.map((r) => [r.tenantId, Number(r.n)]));

  // 跨租户凭证,按**凭证所属**租户归口(2026-09-01)。归在凭证这边而不是账户那边:
  // 出问题的是「谁写了这笔账」,而不是「谁的账户被借用了」——后者是受害方。
  const cross = await prisma.$queryRaw<Array<{ tenantId: string; n: bigint }>>`
    SELECT j."tenantId", count(DISTINCT p."journalEntryId")::bigint AS n
    FROM "Posting" p
    JOIN "JournalEntry" j ON j.id = p."journalEntryId"
    JOIN "Account" a      ON a.id = p."accountId"
    WHERE a."tenantId" <> j."tenantId"
    GROUP BY j."tenantId"
  `;
  const crossByTenant = new Map(cross.map((r) => [r.tenantId, Number(r.n)]));

  // 重复的系统账户组,按租户。判据是分组计数,**不是**余额漂移(两行各自都自洽)。
  const dup = await prisma.$queryRaw<Array<{ tenantId: string; n: bigint }>>`
    SELECT "tenantId", count(*)::bigint AS n FROM (
      SELECT "tenantId", type, currency FROM "Account" WHERE "userId" IS NULL
      GROUP BY "tenantId", type, currency HAVING count(*) > 1
    ) x GROUP BY "tenantId"
  `;
  const dupByTenant = new Map(dup.map((r) => [r.tenantId, Number(r.n)]));

  return rows.map((r) => {
    const f: LedgerAuditFacts = {
      accountsChecked: Number(r.checked),
      driftedAccounts: Number(r.drifted),
      driftAbsMinor: BigInt(r.drift_abs),
      unbalancedEntries: unbalByTenant.get(r.tenantId) ?? 0,
      crossTenantEntries: crossByTenant.get(r.tenantId) ?? 0,
      duplicateSystemAccountGroups: dupByTenant.get(r.tenantId) ?? 0,
      negativeUserAccounts: Number(r.negative),
      // 见 TenantLedgerAudit 的注释:这两个是平台级事实,不进租户判定。
      durationMs: 0,
      systemSnapshotAgeMs: null,
    };
    const v = auditVerdict(f);
    // 一个玩家账户都没有的租户(刚开通 / 还没人注册)——**不能说「全部自洽」**。
    // 核对 0 个对象却报"都对",与 `depositScanHealth` 当年那个假红灯是同一类错误的反面:
    // 那边把"无事可扫"说成"停了",这边把"无事可核"说成"核过了都对"。
    // 两者都会让人对这一行的含义失去信任。
    //
    // 判据留在这一层而不是塞进 `auditVerdict`:**平台全局**核对到 0 个账户是
    // 查询坏了(该报警),而**单租户** 0 个账户是常态 —— 同一个数字在两个尺度上
    // 含义相反,合进共享判定会逼其中一边说错话。
    const detail = f.accountsChecked === 0
      ? '这个租户还没有玩家账户,本轮无需核对'
      : v.detail;
    return { tenantId: r.tenantId, slug: r.slug, ...f, level: v.level, detail } as TenantLedgerAudit;
  });
}

/**
 * 对不上的账户明细(给运营/排查用,不给定时任务用)。
 *
 * 定时任务只需要"有几个",**不该把明细拉进内存** —— 极端情况下"全都对不上"
 * 会一次拉走整张账户表。这里给上限,并按差额从大到小排:先看最贵的那几笔。
 */
export async function driftedAccountDetails(limit = 50, tenantId?: string) {
  // `tenantId` 收窄给**租户对账页**用(2026-08-31 盘点):平台侧不传 = 全量。
  // 不收窄就把别的租户的账户明细端给了当前租户 —— 与 #9 同一条隔离面。
  const scope = tenantId ? Prisma.sql`AND a."tenantId" = ${tenantId}` : Prisma.empty;
  return prisma.$queryRaw<Array<{
    id: string; tenantId: string; slug: string; type: string; currency: string;
    userId: string | null; balance: string; postings_sum: string; diff: string;
  }>>`
    SELECT a.id, a."tenantId", t.slug, a.type::text AS type, a.currency, a."userId",
           a.balance::text                                    AS balance,
           COALESCE(s.sum_amt, 0)::numeric::text              AS postings_sum,
           (a.balance - COALESCE(s.sum_amt, 0))::numeric::text AS diff
    FROM "Account" a
    JOIN "Tenant" t ON t.id = a."tenantId"
    LEFT JOIN (
      SELECT "accountId", SUM(amount) AS sum_amt FROM "Posting" GROUP BY "accountId"
    ) s ON s."accountId" = a.id
    WHERE a.balance <> COALESCE(s.sum_amt, 0) AND a."userId" IS NOT NULL ${scope}
    ORDER BY ABS(a.balance - COALESCE(s.sum_amt, 0)) DESC
    LIMIT ${limit}
  `;
}
