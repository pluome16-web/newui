import 'server-only';
import { driftedAccountDetails, type TenantLedgerAudit } from './ledgerAudit';
import {
  unbalancedEntryDetailsForTenant, crossTenantEntryFacts, duplicateSystemAccountGroupDetailsForTenant,
} from './ledgerAuditDetails';
import { openOrRecur, ReconExceptionConflictError } from './reconExceptions';
import { reconExceptionKind, type ReconExceptionKind } from './reconExceptionSpec';
import { ACCOUNT_CURRENCY } from './money';

/**
 * 本文件覆盖的 D15 细类清单 —— `test/ledgerAuditD15Registry.test.ts` 拿它跟
 * `KIND_REGISTRY` 里维度含 D15 的细类比对,少一个就点名(任务卡第 2 节「登记表守卫」)。
 * 新增一个 D15 细类时,**这里与下面对应的 `open*` 分支要同批加**,否则计数会数出来
 * 而差错台永远建不出那一类单子。
 */
export const D15_HANDLED_KINDS: readonly ReconExceptionKind[] = [
  reconExceptionKind('ledger_drifted_account'),
  reconExceptionKind('ledger_unbalanced_entry'),
  reconExceptionKind('ledger_cross_tenant_entry'),
  reconExceptionKind('ledger_duplicate_system_account'),
];

/**
 * D15「账本自洽核对」四类严重项 → 差错台逐条建单(T14,战役「对账优化」)。
 *
 * `ledgerAudit.ts` 的 `runLedgerAudit()` 只写一个**计数**进 `SystemState`,没有逐条明细、
 * 没有人认领、不会通知租户。这里把计数背后的每一行,逐租户按 `openOrRecur` 建成
 * D15 维度的差错单(维度/细类登记已在 `reconExceptionSpec.ts` 的 `KIND_REGISTRY` 里)。
 *
 * **只读账本、不写分录**(`.claude/rules/money-and-ledger.md`「对账体系不写分录」)——
 * 本文件只调 `driftedAccountDetails` / `ledgerAuditDetails.ts` 的三个明细查询(纯读)
 * 与 `openOrRecur`(差错台自己的写,不碰 `ledger.ts`)。
 *
 * ── dedupeKey(任务卡第 2 节做法 2)──────────────────────────────────────────
 * `D15:<细类>:<实体键>`,实体键:
 * · 漂移账户 → 账户 id
 * · 借贷不相抵 / 跨租户凭证 → 凭证 id(两类共用「凭证 id」这一种实体键形态,
 *   互不冲突——它们是两个不同的 `kind`,dedupeKey 的租户 + kind + 实体键三者一起才唯一)
 * · 重复系统账户组 → `<类型>:<币种>`
 *
 * ── 跨租户凭证的两侧建单(任务卡第 2 节做法 1)────────────────────────────────
 * 一条跨租户凭证牵连两个租户:凭证自己声明的租户(entry owner)与被牵连账户所属的租户
 * (foreign owner)。**两边各建一张单**,且**各自只看得到自己那一侧的事实**——entry owner
 * 的快照不写对方账户的明细,foreign owner 的快照不写 entry owner 那一侧别的账户信息,
 * 只留一个 `entryId` 作对照(不是「账户明细」,不违反隔离)。
 *
 * ── 金额换算(任务卡第 2 节做法 2)───────────────────────────────────────────
 * `diffUsdCents` 只在币种是 `ACCOUNT_CURRENCY`(USD,账本记账本位币)时**等值**写入
 * (USD 最小单位就是分,不需要汇率);其余币种留空——`rates.ts` 的静态表是给充提场景用的,
 * 这里不引入汇率换算(ADR-29:波动币没有默认汇率,强行换算等于编造数字)。
 * 借贷不相抵 / 跨租户 / 重复系统账户组三类没有单一币种的「差额」概念,`diffMinor` 留空。
 */

const DEFAULT_PER_TENANT_LIMIT = 500;

export interface LedgerAuditExceptionOutcome {
  /** 本轮(某个租户、某个细类)建单/复现成功的条数。 */
  processed: number;
  /** `<tenantId>:<kind>` → 候选条数撞上了每轮上限,还有没扫到的行。 */
  truncated: string[];
  /** 建单失败的租户(不拖垮别的租户,见任务卡第 2 节做法 2「建单失败不许拖垮核对本身」)。 */
  failedTenants: string[];
}

function emptyOutcome(): LedgerAuditExceptionOutcome {
  return { processed: 0, truncated: [], failedTenants: [] };
}

/** `diffMinor` 已知、币种是账本本位币时给等值 `diffUsdCents`;否则留空,不猜。 */
function usdCentsIfAccountCurrency(diffMinor: bigint, currency: string): bigint | null {
  return currency === ACCOUNT_CURRENCY ? diffMinor : null;
}

async function open(input: Parameters<typeof openOrRecur>[0], outcome: LedgerAuditExceptionOutcome, tenantId: string): Promise<void> {
  try {
    await openOrRecur(input);
    outcome.processed++;
  } catch (err) {
    // 单个租户/单条建单失败不许拖垮整轮(任务卡明文);乐观锁冲突(别人同时在处理这张单的
    // 复现)本身不是失败,静默跳过即可,不计入 failedTenants。
    if (err instanceof ReconExceptionConflictError) return;
    recordFailure(outcome, tenantId, err);
  }
}

function recordFailure(outcome: LedgerAuditExceptionOutcome, tenantId: string, err: unknown): void {
  if (!outcome.failedTenants.includes(tenantId)) outcome.failedTenants.push(tenantId);
  console.error(`[ledger-audit-exceptions] 建单失败,跳过:tenantId=${tenantId}`, err);
}

/**
 * **每个(租户 × 细类)一个隔离单元**:连明细查询本身失败也不许拖垮别的租户/别的细类
 * (任务卡「建单失败不许拖垮核对本身,也不许让别的租户少建」——这句话不能只保护
 * `openOrRecur` 那一步,明细查询同样可能失败,例如查询参数本身有问题)。
 */
async function isolate(tenantId: string, outcome: LedgerAuditExceptionOutcome, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (err) {
    if (err instanceof ReconExceptionConflictError) return;
    recordFailure(outcome, tenantId, err);
  }
}

async function openDriftedAccounts(tenantId: string, limit: number, outcome: LedgerAuditExceptionOutcome): Promise<void> {
  const rows = await driftedAccountDetails(limit + 1, tenantId);
  const truncated = rows.length > limit;
  const page = truncated ? rows.slice(0, limit) : rows;
  if (truncated) outcome.truncated.push(`${tenantId}:ledger_drifted_account(候选 ≥ ${rows.length},本轮只建前 ${limit} 条)`);
  for (const r of page) {
    const diffMinor = BigInt(r.diff);
    await open({
      tenantId, source: 'SYSTEM', dimension: 'D15', kind: reconExceptionKind('ledger_drifted_account'),
      dedupeKey: `D15:ledger_drifted_account:${r.id}`,
      oursSnapshot: {
        accountId: r.id, type: r.type, currency: r.currency,
        balanceMinor: r.balance, postingsSumMinor: r.postings_sum,
      },
      theirsSnapshot: {},
      diffMinor, diffUsdCents: usdCentsIfAccountCurrency(diffMinor, r.currency), diffUnit: r.currency,
      accountId: r.id, actor: null, actorLabel: '系统 · 账本自洽核对',
    }, outcome, tenantId);
  }
}

async function openUnbalancedEntries(tenantId: string, limit: number, outcome: LedgerAuditExceptionOutcome): Promise<void> {
  const rows = await unbalancedEntryDetailsForTenant(tenantId, limit + 1);
  const truncated = rows.length > limit;
  const page = truncated ? rows.slice(0, limit) : rows;
  if (truncated) outcome.truncated.push(`${tenantId}:ledger_unbalanced_entry(候选 ≥ ${rows.length},本轮只建前 ${limit} 条)`);
  for (const r of page) {
    await open({
      tenantId, source: 'SYSTEM', dimension: 'D15', kind: reconExceptionKind('ledger_unbalanced_entry'),
      dedupeKey: `D15:ledger_unbalanced_entry:${r.entryId}`,
      oursSnapshot: { entryId: r.entryId, sumMinor: r.sumMinor.toString() },
      theirsSnapshot: {},
      // 一条凭证的多条腿可能跨账户/理论上跨币种(这正是这条检查要防的形态之一),
      // 没有单一币种可言——只留原始最小单位合计,不猜单位、不换算美元。
      diffMinor: r.sumMinor, diffUsdCents: null, diffUnit: null,
      journalEntryId: r.entryId, actor: null, actorLabel: '系统 · 账本自洽核对',
    }, outcome, tenantId);
  }
}

async function openDuplicateSystemAccountGroups(tenantId: string, limit: number, outcome: LedgerAuditExceptionOutcome): Promise<void> {
  const rows = await duplicateSystemAccountGroupDetailsForTenant(tenantId, limit + 1);
  const truncated = rows.length > limit;
  const page = truncated ? rows.slice(0, limit) : rows;
  if (truncated) outcome.truncated.push(`${tenantId}:ledger_duplicate_system_account(候选 ≥ ${rows.length},本轮只建前 ${limit} 条)`);
  for (const r of page) {
    await open({
      tenantId, source: 'SYSTEM', dimension: 'D15', kind: reconExceptionKind('ledger_duplicate_system_account'),
      dedupeKey: `D15:ledger_duplicate_system_account:${r.type}:${r.currency}`,
      oursSnapshot: { type: r.type, currency: r.currency, accountIds: r.accountIds },
      theirsSnapshot: {},
      diffMinor: null, diffUsdCents: null, diffUnit: null,
      actor: null, actorLabel: '系统 · 账本自洽核对',
    }, outcome, tenantId);
  }
}

/**
 * 跨租户凭证:先取全部候选腿(可选按 `tenantId` 收窄,E2E 用),按凭证分组,
 * 再按「entry owner 侧」与「foreign owner 侧」分别在**各自租户**名下建单,
 * 各侧独立套用每租户每轮上限。
 */
async function openCrossTenantEntries(
  outcome: LedgerAuditExceptionOutcome, limit: number, tenantId?: string,
): Promise<void> {
  // 拉宽一点候选面(两侧各裁剪到 limit,单次抓取要覆盖两侧各自的上限,给足冗余)。
  const facts = await crossTenantEntryFacts(Math.max(limit * 4, 2000), tenantId);
  const byEntry = new Map<string, { entryTenantId: string; foreignLegs: typeof facts }>();
  for (const f of facts) {
    const g = byEntry.get(f.entryId);
    if (g) g.foreignLegs.push(f); else byEntry.set(f.entryId, { entryTenantId: f.entryTenantId, foreignLegs: [f] });
  }

  // entry-owner 侧:每个 entryTenantId 名下,按 entryId 去重后逐条建单。
  const entriesByOwner = new Map<string, string[]>();
  for (const [entryId, g] of byEntry) {
    const list = entriesByOwner.get(g.entryTenantId) ?? [];
    list.push(entryId);
    entriesByOwner.set(g.entryTenantId, list);
  }
  for (const [ownerTenantId, entryIds] of entriesByOwner) {
    const truncated = entryIds.length > limit;
    const page = truncated ? entryIds.slice(0, limit) : entryIds;
    if (truncated) outcome.truncated.push(`${ownerTenantId}:ledger_cross_tenant_entry(候选 ≥ ${entryIds.length},本轮只建前 ${limit} 条)`);
    for (const entryId of page) {
      const g = byEntry.get(entryId)!;
      const foreignTenantIds = Array.from(new Set(g.foreignLegs.map((l) => l.foreignTenantId)));
      await open({
        tenantId: ownerTenantId, source: 'SYSTEM', dimension: 'D15', kind: reconExceptionKind('ledger_cross_tenant_entry'),
        dedupeKey: `D15:ledger_cross_tenant_entry:${entryId}`,
        // entry owner 只看得到「自己这张凭证牵连了几个外部租户」,不把对方账户明细写进本租户快照。
        oursSnapshot: { entryId, foreignTenantCount: foreignTenantIds.length },
        theirsSnapshot: {},
        diffMinor: null, diffUsdCents: null, diffUnit: null,
        journalEntryId: entryId, actor: null, actorLabel: '系统 · 账本自洽核对',
      }, outcome, ownerTenantId);
    }
  }

  // foreign-owner 侧(受害方):每个 foreignTenantId 名下,按「被哪条凭证牵连」逐条建单。
  const legsByForeign = new Map<string, typeof facts>();
  for (const f of facts) {
    const list = legsByForeign.get(f.foreignTenantId) ?? [];
    list.push(f);
    legsByForeign.set(f.foreignTenantId, list);
  }
  for (const [foreignTenantId, legs] of legsByForeign) {
    const truncated = legs.length > limit;
    const page = truncated ? legs.slice(0, limit) : legs;
    if (truncated) outcome.truncated.push(`${foreignTenantId}:ledger_cross_tenant_entry(候选 ≥ ${legs.length},本轮只建前 ${limit} 条)`);
    for (const leg of page) {
      await open({
        tenantId: foreignTenantId, source: 'SYSTEM', dimension: 'D15', kind: reconExceptionKind('ledger_cross_tenant_entry'),
        dedupeKey: `D15:ledger_cross_tenant_entry:${leg.entryId}`,
        // foreign owner 只看得到「自己名下这个账户被一张不属于自己的凭证牵连了」——
        // 自己的账户明细可以写(那是自己的数据),不写对方(entry owner)租户的任何账户信息。
        oursSnapshot: {
          entryId: leg.entryId, accountId: leg.foreignAccountId,
          accountType: leg.foreignAccountType, accountCurrency: leg.foreignAccountCurrency,
          amountMinor: leg.amountMinor.toString(),
        },
        theirsSnapshot: {},
        diffMinor: null, diffUsdCents: null, diffUnit: null,
        journalEntryId: leg.entryId, accountId: leg.foreignAccountId,
        actor: null, actorLabel: '系统 · 账本自洽核对',
      }, outcome, foreignTenantId);
    }
  }
}

/**
 * 主入口。`scheduler.ts` 的 `ledger-audit` 任务在算完 `runLedgerAudit()` 之后调用——
 * 不重新跑一遍全表扫描:漂移 / 不相抵 / 重复系统账户组三类**复用同一轮算出来的
 * `perTenant`**,只对计数 > 0 的租户才跑明细查询(计数是聚合查询,明细才是逐行拉取,
 * 没必要对零问题的租户也拉一次明细)。跨租户凭证没有这个捷径可走——`perTenant` 只按
 * entry-owner 侧归口,查不到「foreign 侧受害租户」,所以这一类始终单独跑一次全局扫描
 * (与 `ledgerAudit.ts` 里那条计数查询同源,同样不按租户收窄)。
 *
 * `tenantId` 传了 = 只处理这一个租户(E2E 用,不读 `perTenant`,直接对这一个租户跑全部
 * 四类明细查询——避免在共享 `betting_test` 上跑全平台扫描,也避免依赖调用方传一份
 * 只含这一个租户的 `perTenant`)。
 */
export async function openLedgerAuditExceptions(params: {
  perTenant?: readonly TenantLedgerAudit[];
  tenantId?: string;
  perTenantLimit?: number;
}): Promise<LedgerAuditExceptionOutcome> {
  const outcome = emptyOutcome();
  const limit = params.perTenantLimit ?? DEFAULT_PER_TENANT_LIMIT;

  if (params.tenantId) {
    const t = params.tenantId;
    await isolate(t, outcome, () => openDriftedAccounts(t, limit, outcome));
    await isolate(t, outcome, () => openUnbalancedEntries(t, limit, outcome));
    await isolate(t, outcome, () => openDuplicateSystemAccountGroups(t, limit, outcome));
  } else {
    for (const t of params.perTenant ?? []) {
      if (t.driftedAccounts > 0) await isolate(t.tenantId, outcome, () => openDriftedAccounts(t.tenantId, limit, outcome));
      if (t.unbalancedEntries > 0) await isolate(t.tenantId, outcome, () => openUnbalancedEntries(t.tenantId, limit, outcome));
      if (t.duplicateSystemAccountGroups > 0) {
        await isolate(t.tenantId, outcome, () => openDuplicateSystemAccountGroups(t.tenantId, limit, outcome));
      }
    }
  }
  await openCrossTenantEntries(outcome, limit, params.tenantId);

  return outcome;
}
