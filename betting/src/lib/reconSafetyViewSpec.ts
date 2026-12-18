import type { DepositNetwork } from '@prisma/client';
import { fromMinorUnits, ACCOUNT_CURRENCY } from './money';
import { NETWORK_SPECS } from './networkSpec';
import { readSolvencySnapshotLevel, type SolvencyLevel, type SolvencyUnverifiedReason } from './solvencySpec';
import { exceptionsDeepLinkHref } from './reconExceptionDeepLinkSpec';
import { KIND_REGISTRY, type ReconExceptionKind } from './reconExceptionSpec';
import { closeHref, type SheetOutcomeCode } from './reconBalanceSheetViewSpec';
import type { AuditTagStyle } from './auditTriStateSpec';

/**
 * **资金安全页 · 展示纯层**(T28,战役「对账优化」,PRD §5.1 T6 页)。无 IO、不带 `server-only`:
 * 页面、接口、单测、E2E 都直接 import。取数在 `reconSafetyPage.ts`(`server-only`)。
 *
 * 这一页只**呈现**,不判定:偿付结论来自 T13 的快照、账本四类来自 T14 的明细与差错单、
 * D20 来自加密 / 法币对账建的差错单、D22 来自 T15 的调节表。本文件里没有一条资金判据。
 *
 * ── 两套并存登记(合入清单第 6 条)────────────────────────────────────────────
 * **平台偿付页(`api/platform/solvency/route.ts`)vs 本页的偿付块**:
 * · 共用口径:都读同一条 `solvency:<租户>` 快照 + `sweep-bychain:<租户>` 快照,级别走同一个
 *   `readSolvencySnapshotLevel`,金额走同一个 `fromMinorUnits`(PRD §4.12「判定口径与金额格式同一份」)。
 * · 刻意不同:平台那边的「快照 → 字段」映射目前写在路由文件里(T13b 落地时的形态),本卡不碰平台页
 *   (任务卡第 5 节「不碰」),所以这里的 `solvencySnapshotView` 是**逐字段照抄**的一份,
 *   字段名与取值完全一致;E2E `e2e-recon-safety-page.ts` ① 对同一租户把两个接口的偿付块**逐字段断言相等**。
 * · 收敛条件:下次有卡动平台偿付接口时,路由改调本文件的 `solvencySnapshotView`,删掉内联那份。
 * 级别颜色(`solvencyLevelTagColor`)同理:平台页客户端里有一份同值的 `solvencyTagColor`,同一收敛条件。
 */

export const SAFETY_PAGE_PATH = '/admin/reconciliation/safety';
export const SAFETY_API_PATH = '/api/admin/reconciliation/safety';
/** 账本四类每类明细最多列几行(标题的计数不受它限制)。 */
export const SAFETY_DETAIL_LIMIT = 50;

// ── ① 偿付块:快照 → 字段(与平台偿付接口逐字段同形)──────────────────────────

export interface FrozenLineView { network: string; networkLabel: string; addressShort: string; symbol: string; usd: string | null }

export interface SolvencySnapshotView {
  level: SolvencyLevel;
  unverifiedReason: SolvencyUnverifiedReason | null;
  detail: string;
  at: string | null;
  /** 可用链上资产(已扣冻结,2026-09-28 起)。 */
  assetsUsd: string | null;
  liabilitiesUsd: string | null;
  /** 待归集(读 `sweep-bychain` 快照,全站唯一展示源);没有快照 = null。 */
  unsweptUsd: string | null;
  /** 本轮没查到的链;非空 = 可用资产是下界。 */
  failedNetworks: string[];
  playerBalanceUsd: string | null;
  pendingWithdrawalUsd: string | null;
  pendingReferralUsd: string | null;
  pendingRebateUsd: string | null;
  /** 或有负债(锁定奖金),不参与判定。 */
  lockedBonusUsd: string | null;
  /** 冻结资产(被发行方冻结、不计入可用)。 */
  frozenUsd: string | null;
  frozenLines: FrozenLineView[];
  hasFiatDeposits: boolean | null;
  fiatNetDepositUsd: string | null;
}

function usdOf(c: unknown): string | null {
  if (typeof c !== 'string') return null;
  try { return fromMinorUnits(BigInt(c), ACCOUNT_CURRENCY); } catch { return null; }
}

function frozenLinesOf(v: unknown): FrozenLineView[] {
  return (Array.isArray(v) ? v : []).flatMap((x) => {
    if (!x || typeof x !== 'object') return [];
    const l = x as Record<string, unknown>;
    if (typeof l.network !== 'string' || typeof l.address !== 'string') return [];
    const a = l.address;
    return [{
      network: l.network,
      networkLabel: NETWORK_SPECS[l.network as DepositNetwork]?.label ?? l.network,
      addressShort: a.length > 16 ? `${a.slice(0, 8)}…${a.slice(-6)}` : a,
      symbol: typeof l.symbol === 'string' ? l.symbol : '',
      usd: usdOf(l.cents),
    }];
  });
}

/**
 * `solvency:<租户>` 快照原文 → 偿付块。快照没有 / 解析不了 / 级别认不出 → `null`(页面写「还没核对过」,**不显示 0**)。
 * 旧快照(T13a 之前)没有分项字段 → 对应字段 `null`,页面写「—」,不编 0。
 * `unsweptCents`:`sweep-bychain` 快照的合计;没有那条快照传 `null`。
 */
export function solvencySnapshotView(raw: string | null | undefined, unsweptCents: bigint | null): SolvencySnapshotView | null {
  let s: Record<string, unknown> | null = null;
  try { s = raw ? JSON.parse(raw) as Record<string, unknown> : null; } catch { s = null; }
  const lv = readSolvencySnapshotLevel(s);
  if (!s || !lv) return null;
  return {
    level: lv.level, unverifiedReason: lv.unverifiedReason,
    detail: String(s.detail ?? ''), at: (s.at as string) ?? null,
    assetsUsd: usdOf(s.assetsCents), liabilitiesUsd: usdOf(s.liabilitiesCents),
    unsweptUsd: unsweptCents === null ? null : fromMinorUnits(unsweptCents, ACCOUNT_CURRENCY),
    failedNetworks: Array.isArray(s.failedNetworks) ? (s.failedNetworks as string[]) : [],
    playerBalanceUsd: usdOf(s.playerBalanceCents),
    pendingWithdrawalUsd: usdOf(s.pendingWithdrawalCents),
    pendingReferralUsd: usdOf(s.pendingReferralCents),
    pendingRebateUsd: usdOf(s.pendingRebateCents),
    lockedBonusUsd: usdOf(s.lockedBonusCents),
    frozenUsd: usdOf(s.frozenCents),
    frozenLines: frozenLinesOf(s.frozenLines),
    hasFiatDeposits: typeof s.hasFiatDeposits === 'boolean' ? s.hasFiatDeposits : null,
    fiatNetDepositUsd: usdOf(s.fiatNetDepositCents),
  };
}

/** 级别 → 标签颜色。**「核不了」一律不许绿**(与平台偿付页同值,见文件头「两套并存」)。 */
export function solvencyLevelTagColor(level: SolvencyLevel, reason: SolvencyUnverifiedReason | null): string {
  if (level === 'ok') return 'green';
  if (level === 'insolvent') return 'red';
  if (reason === 'fiat_deposits') return 'blue';
  if (reason === 'no_known_addresses') return 'default';
  return 'orange';
}

/**
 * 资产口径说明(页面上跟在偿付块下面)。**这句是资产口径的当前事实,改口径必须连它一起改**。
 * 2026-09-29(T28,台账 D-589):按 T13a 口径改写 —— 冻结的那部分按当轮链上实读值扣掉、同一地址同一代币只扣一次;
 * 删掉旧句「待归集是其中」(待归集含被冻结、仍在充值地址上的币,可能大于可用资产,D-576)。
 */
export const SOLVENCY_ASSET_NOTE =
  '资产口径 = 国库地址(签名器自报 + 后台登记)+ 真收到过钱的充值地址,两类地址的链上稳定币余额都算;'
  + '其中被发行方冻结的币(以本租户未关闭的「代币被冻结」差错单确定是哪个地址的哪种币)按当轮链上实读值扣掉,'
  + '同一地址同一代币只扣一次,扣掉的部分单列为「冻结资产」、不计入可用资产。'
  + '冷钱包请在「资金托管」登记,否则不在可见资产内。';

// ── ② 账本自洽:整体标签(`ledger-audit:<租户>` 快照)───────────────────────────

export interface LedgerAuditView {
  level: string;
  detail: string;
  ranAt: string | null;
  /** 本轮核了几个对象(三态标签判「无对象」用)。 */
  accountsChecked: number | null;
  /** 漂移差额(美元小数串);差额为 0 或没有时 `null` —— 跨租户 / 重复系统账户也判严重,而它们的差额是 0。 */
  driftUsd: string | null;
}

/** `ledger-audit:<租户>` 快照原文 → 整体结论;没有 / 解析不了 → `null`(「还没核对过」)。 */
export function ledgerAuditView(raw: string | null | undefined): LedgerAuditView | null {
  try {
    const v = JSON.parse(raw ?? 'null') as
      { at?: string; level?: string; detail?: string; driftAbsMinor?: string; accountsChecked?: number } | null;
    if (!v?.level) return null;
    let drift: bigint | null = null;
    if (typeof v.driftAbsMinor === 'string') { try { drift = BigInt(v.driftAbsMinor); } catch { drift = null; } }
    return {
      level: v.level, detail: v.detail ?? '', ranAt: v.at ?? null,
      accountsChecked: typeof v.accountsChecked === 'number' ? v.accountsChecked : null,
      driftUsd: drift === null || drift === 0n ? null : fromMinorUnits(drift, ACCOUNT_CURRENCY),
    };
  } catch { return null; }
}

/**
 * 「账本自洽」整体标签的色板与文案(交给三态原语 `AuditTag`;核了 0 个对象时原语统一改「无对象」)。
 * 与平台偿付页的 `LEDGER_TAG` 同值(同一条 `ledger-audit:<租户>` 快照、同一个含义)。
 */
export const LEDGER_AUDIT_TAG: Readonly<Record<string, AuditTagStyle>> = {
  ok: { color: 'green', text: '自洽' },
  warn: { color: 'orange', text: '需注意' },
  critical: { color: 'red', text: '有异常' },
};

// ── ③ 账本四类:计数 = 本租户未关闭的 D15 差错单按细类的张数;明细 = T14 的明细函数 ─────────

/**
 * 四类的顺序与细类码。**与 `ledgerAuditExceptions.D15_HANDLED_KINDS` 同一集合**(那边是 `server-only`,
 * 纯层 import 不了;`test/reconSafetyViewSpec.test.ts` 拿它与 `KIND_REGISTRY` 里维度含 D15 的细类比对)。
 */
export const LEDGER_SAFETY_KINDS = [
  'ledger_drifted_account', 'ledger_unbalanced_entry', 'ledger_cross_tenant_entry', 'ledger_duplicate_system_account',
] as const satisfies readonly ReconExceptionKind[];
export type LedgerSafetyKind = (typeof LEDGER_SAFETY_KINDS)[number];

export interface DriftRow { accountId: string; type: string; currency: string; userId: string | null; balanceUsd: string; postingsSumUsd: string; diffUsd: string }
export interface UnbalancedRow { entryId: string; /** 该凭证全部腿之和(最小单位,不猜币种)。 */ sumMinor: string }
export interface CrossTenantLeg { accountId: string; accountType: string; accountCurrency: string; amountMinor: string }
export interface CrossTenantRow {
  entryId: string;
  /**
   * `own_entry` = 这张凭证是**本租户**的,它有腿落在别的租户账户上(只给「牵连了几个外部租户」,不给对方任何账户信息);
   * `own_account` = 凭证是别的租户的,**本租户**的账户被它牵连(给本租户自己被牵连的账户与金额,不给对方租户任何信息)。
   * 与 T14 建单时两侧快照的写法同一口径(`ledgerAuditExceptions.openCrossTenantEntries`)。
   */
  side: 'own_entry' | 'own_account';
  foreignTenantCount: number | null;
  legs: CrossTenantLeg[];
}
export interface DuplicateRow { type: string; currency: string; accountIds: string[] }

export interface LedgerRowsByKind {
  ledger_drifted_account: DriftRow[];
  ledger_unbalanced_entry: UnbalancedRow[];
  ledger_cross_tenant_entry: CrossTenantRow[];
  ledger_duplicate_system_account: DuplicateRow[];
}

export interface LedgerCategoryView<K extends LedgerSafetyKind = LedgerSafetyKind> {
  kind: K;
  label: string;
  /** 标题上的真计数:本租户未关闭的这一细类 D15 差错单张数(不受明细条数上限影响)。 */
  count: number;
  rows: LedgerRowsByKind[K];
  /** 差错台深链(维度 D15 + 这一细类)。 */
  deepLink: string;
}

/** 明细函数给的跨租户腿(`ledgerAuditDetails.CrossTenantEntryFact` 的形状)。 */
export interface CrossTenantFactLike {
  entryId: string; entryTenantId: string; foreignTenantId: string;
  foreignAccountId: string; foreignAccountType: string; foreignAccountCurrency: string; amountMinor: bigint;
}

/**
 * 跨租户腿 → 本租户能看的那一侧。**别的租户的 id、账户、金额一个都不出这个函数**:
 * 本租户是凭证方 → 只数牵连了几个外部租户;本租户是被牵连方 → 只列本租户自己的账户腿。
 * 两边都不是本租户的腿(明细查询按租户收窄后不该出现)一律丢掉。按凭证合成一行(与 D15 单一张凭证一张单同口径)。
 */
export function crossTenantRowsForTenant(facts: readonly CrossTenantFactLike[], tenantId: string): CrossTenantRow[] {
  const rows = new Map<string, CrossTenantRow & { foreign: Set<string> }>();
  for (const f of facts) {
    let side: CrossTenantRow['side'];
    if (f.entryTenantId === tenantId) side = 'own_entry';
    else if (f.foreignTenantId === tenantId) side = 'own_account';
    else continue;
    const r = rows.get(f.entryId) ?? { entryId: f.entryId, side, foreignTenantCount: null, legs: [], foreign: new Set<string>() };
    if (side === 'own_entry') {
      r.foreign.add(f.foreignTenantId);
    } else {
      r.legs.push({ accountId: f.foreignAccountId, accountType: f.foreignAccountType, accountCurrency: f.foreignAccountCurrency, amountMinor: f.amountMinor.toString() });
    }
    rows.set(f.entryId, r);
  }
  return [...rows.values()].map(({ foreign, ...r }) => ({ ...r, foreignTenantCount: r.side === 'own_entry' ? foreign.size : null }));
}

export function ledgerKindLabel(kind: LedgerSafetyKind): string {
  return KIND_REGISTRY[kind].label;
}

/** 某一类的差错台深链:维度 D15 + 细类。 */
export function ledgerKindDeepLink(kind: LedgerSafetyKind): string {
  return exceptionsDeepLinkHref({ dimension: 'D15', kind });
}

// ── ④ D20 单据↔凭证闭合 / D22 资产端账实相符:只给摘要 + 深链 ────────────────────────

/** D20 深链:差错台按维度 D20 + 细类「单据↔凭证断链」。 */
export const D20_DEEP_LINK = exceptionsDeepLinkHref({ dimension: 'D20', kind: 'ledger_link_missing' });

export interface LinkClosureView { openCount: number; deepLink: string }

export interface AssetMatchView {
  /** 本租户最近一张调节表的日期;一张都没有 = null(页面写「还没有调节表」)。 */
  latestDay: string | null;
  /** 那一天各通道当前结论的计数(与余额调节页同一个读函数、同一个 `outcomeCounts`)。 */
  counts: Record<SheetOutcomeCode, number>;
  /** 余额调节页深链(那一天)。 */
  deepLink: string;
  /** 每种结论单独的深链(那一天 + 结论筛选)。 */
  outcomeLinks: Record<SheetOutcomeCode, string>;
}

export function assetMatchView(latestDay: string | null, counts: Record<SheetOutcomeCode, number>): AssetMatchView {
  const day = latestDay ?? undefined;
  const link = (outcome?: SheetOutcomeCode) => closeHref({ from: day ?? null, to: day ?? null, outcome: outcome ?? null });
  return {
    latestDay, counts, deepLink: link(),
    outcomeLinks: { BALANCED: link('BALANCED'), UNBALANCED: link('UNBALANCED'), UNRESOLVABLE: link('UNRESOLVABLE') },
  };
}

// ── 整页 ───────────────────────────────────────────────────────────────────────

export interface SafetyPageData {
  solvency: SolvencySnapshotView | null;
  ledger: {
    audit: LedgerAuditView | null;
    categories: LedgerCategoryView[];
  };
  linkClosure: LinkClosureView;
  assetMatch: AssetMatchView;
}
