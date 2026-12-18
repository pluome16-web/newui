import 'server-only';
import { prisma } from './prisma';
import { fromMinorUnits, ACCOUNT_CURRENCY } from './money';
import { driftedAccountDetails } from './ledgerAudit';
import {
  unbalancedEntryDetailsForTenant, crossTenantEntryFacts, duplicateSystemAccountGroupDetailsForTenant,
} from './ledgerAuditDetails';
import { readChainSnapshot } from './sweepByChain';
import { snapshotTotalCents } from './sweepByChainSpec';
import { UNCLOSED_RECON_EXCEPTION_STATUSES, reconExceptionKind } from './reconExceptionSpec';
import { loadClosePage } from './reconBalanceSheetPage';
import { outcomeCounts } from './reconBalanceSheetViewSpec';
import {
  solvencySnapshotView, ledgerAuditView, crossTenantRowsForTenant, ledgerKindLabel, ledgerKindDeepLink,
  assetMatchView, D20_DEEP_LINK, LEDGER_SAFETY_KINDS, SAFETY_DETAIL_LIMIT,
  type LedgerCategoryView, type LedgerRowsByKind, type LedgerSafetyKind, type SafetyPageData,
} from './reconSafetyViewSpec';

/**
 * **资金安全页 · 取数**(T28,战役「对账优化」,PRD §5.1 T6 页)。`server-only`,**只读**:
 * 不写分录、不改余额、不改任何快照与差错单。页面首屏(`safety/page.tsx`)与接口(`api/.../safety/route.ts`)
 * 都调这一个函数、过同一个序列化器 —— 一份取数。每条查询都带 `tenantId`,租户只由调用方从会话传进来。
 *
 * 四块数据从哪来:
 * ① 偿付 —— **负债与资产一律读 `solvency:<租户>` 快照**(与平台偿付页同一条、同一时刻;旧对账接口那种
 *    「负债实时算、资产读快照」两个时刻拼在一起的读法不沿用),待归集读 `sweep-bychain:<租户>` 快照。
 * ② 账本四类 —— 标题计数 = 本租户**未关闭**的 D15 差错单按细类的张数(T14 每一条严重项建一张);
 *    明细 = T14 的明细函数按本租户收窄、实时查。明细是全表聚合查询,**只在那一类计数 > 0 时才查**
 *    (健康的租户零额外开销,与旧对账页「只在真的对不上时才查」同一取舍)。`ledger-audit:<租户>` 快照
 *    只给整体标签与核对时刻 —— 它缺两类计数,**不补快照字段**(任务卡第 1 节第 3 条)。
 * ③ D20 单据↔凭证闭合 —— 本租户未关闭的 `ledger_link_missing` 张数(加密 / 法币对账建的单)。
 * ④ D22 资产端账实相符 —— 本租户最近一张调节表那一天,调 `loadClosePage`(余额调节页自己的读函数)
 *    取那一天各通道的当前结论再 `outcomeCounts` —— 与余额调节页同一个读法、同一个计数函数,不另写判定。
 */
export async function loadSafetyPage(tenantId: string, granted: ReadonlySet<string>): Promise<SafetyPageData> {
  const unclosed = { in: [...UNCLOSED_RECON_EXCEPTION_STATUSES] };
  const [solvencyRow, auditRow, sweepSnap, d15Groups, d20Open, latestSheet] = await Promise.all([
    prisma.systemState.findUnique({ where: { key: `solvency:${tenantId}` } }),
    prisma.systemState.findUnique({ where: { key: `ledger-audit:${tenantId}` } }),
    readChainSnapshot(tenantId),
    prisma.reconException.groupBy({
      by: ['kind'],
      where: { tenantId, dimension: 'D15', kind: { in: [...LEDGER_SAFETY_KINDS] }, status: unclosed },
      _count: { _all: true },
    }),
    prisma.reconException.count({
      where: { tenantId, dimension: 'D20', kind: reconExceptionKind('ledger_link_missing'), status: unclosed },
    }),
    prisma.reconBalanceSheet.aggregate({ where: { tenantId }, _max: { windowDate: true } }),
  ]);

  const countOf = (k: LedgerSafetyKind) => d15Groups.find((g) => g.kind === k)?._count._all ?? 0;
  const usd = (s: string) => fromMinorUnits(BigInt(s), ACCOUNT_CURRENCY);

  const rows: LedgerRowsByKind = {
    ledger_drifted_account: countOf('ledger_drifted_account') > 0
      ? (await driftedAccountDetails(SAFETY_DETAIL_LIMIT, tenantId)).map((r) => ({
        accountId: r.id, type: r.type, currency: r.currency, userId: r.userId,
        balanceUsd: usd(r.balance), postingsSumUsd: usd(r.postings_sum), diffUsd: usd(r.diff),
      }))
      : [],
    ledger_unbalanced_entry: countOf('ledger_unbalanced_entry') > 0
      ? (await unbalancedEntryDetailsForTenant(tenantId, SAFETY_DETAIL_LIMIT)).map((r) => ({ entryId: r.entryId, sumMinor: r.sumMinor.toString() }))
      : [],
    // 跨租户:明细函数按「凭证属于本租户,或本租户的账户被牵连」收窄;两侧投影在纯层,别的租户的信息不出纯层。
    // 一条凭证可能有多条腿,抓取面放宽到上限的 4 倍再按凭证合并、截到上限(与 T14 建单「给足冗余」同一取舍)。
    ledger_cross_tenant_entry: countOf('ledger_cross_tenant_entry') > 0
      ? crossTenantRowsForTenant(await crossTenantEntryFacts(SAFETY_DETAIL_LIMIT * 4, tenantId), tenantId).slice(0, SAFETY_DETAIL_LIMIT)
      : [],
    ledger_duplicate_system_account: countOf('ledger_duplicate_system_account') > 0
      ? (await duplicateSystemAccountGroupDetailsForTenant(tenantId, SAFETY_DETAIL_LIMIT)).map((r) => ({ type: r.type, currency: r.currency, accountIds: r.accountIds }))
      : [],
  };
  const categories: LedgerCategoryView[] = LEDGER_SAFETY_KINDS.map((kind) => ({
    kind, label: ledgerKindLabel(kind), count: countOf(kind), rows: rows[kind], deepLink: ledgerKindDeepLink(kind),
  }) as LedgerCategoryView);

  const latestDay = latestSheet._max.windowDate ?? null;
  const dayViews = latestDay
    ? (await loadClosePage(tenantId, { from: latestDay, to: latestDay, channelKey: null, outcome: null }, granted)).rows
    : [];

  return {
    solvency: solvencySnapshotView(solvencyRow?.value, sweepSnap ? snapshotTotalCents(sweepSnap) : null),
    ledger: { audit: ledgerAuditView(auditRow?.value), categories },
    linkClosure: { openCount: d20Open, deepLink: D20_DEEP_LINK },
    assetMatch: assetMatchView(latestDay, outcomeCounts(dayViews)),
  };
}
