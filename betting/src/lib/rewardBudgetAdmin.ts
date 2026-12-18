import 'server-only';
import { DomainError } from './domainError';
import { prisma } from './prisma';
import { REWARD_SCOPES, type RewardScopeKey } from './rewardScopes';
import { ruleBudgetScopeKey } from './rewardBudget';
import { parseRuleSpec } from './promoRules';
import type { EventType } from './eventTypes';
import { ACCOUNT_CURRENCY } from './money';

// 机制预算的后台读写(T5)。护栏在 T3 就建好了,但没有配置面之前它是**死代码** ——
// 没人能设额度,checkBudget 永远走「无行 = 无限额」那条分支。

const CUR = ACCOUNT_CURRENCY;

export interface BudgetRow {
  scopeKey: string;
  label: string;
  hint: string;
  mode: string;
  /** null = 未配置 = 无限额 */
  budgetCents: bigint | null;
  /** 累计毛发放额,只增不减 */
  grantedCents: bigint;
  /** null = 无限额 */
  remainingCents: bigint | null;
  exhausted: boolean;
  /** 最近一次因该预算被拦下的发放(可观测性:护栏正在生效还是在误伤)*/
  blocked24h: number;
  lastBlockedAt: Date | null;
}

/**
 * 列出该租户的全部机制预算。**以 REWARD_SCOPES 为准做左连接** —— 没有对应 RewardBudget
 * 行的机制也要出现(显示"未配置 = 无限额"),否则运营会以为这个机制不存在。
 */
export async function listRewardBudgets(tenantId: string): Promise<BudgetRow[]> {
  const since = new Date(Date.now() - 86_400_000);
  const [rows, blocks] = await Promise.all([
    prisma.rewardBudget.findMany({ where: { tenantId, currency: CUR } }),
    prisma.analyticsEvent.findMany({
      where: { tenantId, type: 'reward.budget.blocked' satisfies EventType, occurredAt: { gte: since } },
      select: { payload: true, occurredAt: true },
      orderBy: { occurredAt: 'desc' },
    }),
  ]);
  const byKey = new Map(rows.map((r) => [r.scopeKey, r]));
  const blockByKey = new Map<string, { n: number; last: Date }>();
  for (const b of blocks) {
    const k = (b.payload as Record<string, unknown>)?.budgetKey;
    if (typeof k !== 'string') continue;
    const cur = blockByKey.get(k);
    blockByKey.set(k, { n: (cur?.n ?? 0) + 1, last: cur?.last ?? b.occurredAt });
  }

  return REWARD_SCOPES.map((s) => {
    const row = byKey.get(s.key);
    const budgetCents = row?.budgetCents ?? null;
    const grantedCents = row?.grantedCents ?? 0n;
    const blk = blockByKey.get(s.key);
    return {
      scopeKey: s.key, label: s.label, hint: s.hint, mode: s.mode,
      budgetCents, grantedCents,
      remainingCents: budgetCents === null ? null : budgetCents - grantedCents,
      exhausted: budgetCents !== null && grantedCents >= budgetCents,
      blocked24h: blk?.n ?? 0,
      lastBlockedAt: blk?.last ?? null,
    };
  });
}

export class RewardBudgetAdminError extends DomainError {}

/**
 * 设置某机制的额度上限。`budgetCents = null` → 取消上限(无限额)。
 *
 * **绝不动 grantedCents**:它是累计毛发放额的权威计数点,由发放路径累加。
 * 改额度时顺手清零会让"已花"归零重算 → 单机制敞口翻倍且完全静默(PRD §3.6 同款陷阱)。
 * 想重新起算只能新开 scopeKey,不能抹计数。
 */
export async function setRewardBudget(
  tenantId: string, scopeKey: string, budgetCents: bigint | null,
): Promise<BudgetRow> {
  const scope = REWARD_SCOPES.find((s) => s.key === scopeKey);
  // scopeKey 由代码定义,运营不能自创 —— 自由文本会写出一条永远不被任何发放路径命中的
  // "幽灵预算",后台看着配了,实际毫无作用。
  if (!scope) throw new RewardBudgetAdminError('未知的机制标识');
  if (budgetCents !== null && budgetCents < 0n) throw new RewardBudgetAdminError('额度不能为负');

  await prisma.rewardBudget.upsert({
    where: { tenantId_scopeKey_currency: { tenantId, scopeKey, currency: CUR } },
    create: { tenantId, scopeKey, currency: CUR, budgetCents, grantedCents: 0n },
    update: { budgetCents },
  });
  const all = await listRewardBudgets(tenantId);
  return all.find((r) => r.scopeKey === scopeKey)!;
}

/** 供 zod 层校验用的合法机制标识。 */
export const REWARD_SCOPE_KEYS = REWARD_SCOPES.map((s) => s.key) as unknown as [RewardScopeKey, ...RewardScopeKey[]];

// ── 规则预算(2c C1):单列分组,不进 REWARD_SCOPES ──────────────────────────
// REWARD_SCOPES 是静态机制的类型面(const 表 + 联合类型),动态 ruleId 塞不进去也不该塞
// (plan §12 P0-2 定死)。规则预算按 PromoRule.displayName 渲染,数据源是
// 「spec 声明了 kind:'rule' 的规则」左连接 RewardBudget 行 —— 没配行的也要出现,
// 且**必须**显示为「未配置 = 停发」(rule 档 fail-closed,与 scope 的「未配置=无限额」相反;
// 文案写反了运营就会以为不配没事,而实际是规则一到 ACTIVE 就全部被拦)。

export interface RuleBudgetRow {
  ruleId: string;
  displayName: string;
  /** 规则状态(DRAFT/SHADOW/…):运营要能看出"这条还在影子里"。 */
  ruleStatus: string;
  mode: string;
  /** false = 无 RewardBudget 行 = **停发**(不是无限额)。 */
  configured: boolean;
  /** 行存在但 budgetCents=null = 显式无限额(留痕的决定)。 */
  budgetCents: bigint | null;
  grantedCents: bigint;
  remainingCents: bigint | null;
  exhausted: boolean;
  blocked24h: number;
  lastBlockedAt: Date | null;
}

/** 列出该租户所有**声明了自有预算**的规则(spec.budgetRef.kind='rule')及其配置状态。 */
export async function listPromoRuleBudgets(tenantId: string): Promise<RuleBudgetRow[]> {
  const rules = await prisma.promoRule.findMany({
    where: { tenantId }, orderBy: { createdAt: 'desc' },
    select: { id: true, displayName: true, status: true, spec: true },
  });
  const declared = rules.flatMap((r) => {
    const p = parseRuleSpec(r.spec);
    return p.ok && p.spec.budgetRef.kind === 'rule' ? [{ rule: r, mode: p.spec.budgetRef.mode }] : [];
  });
  if (declared.length === 0) return [];

  const keys = declared.map((d) => ruleBudgetScopeKey(d.rule.id));
  const since = new Date(Date.now() - 86_400_000);
  const [rows, blocks] = await Promise.all([
    prisma.rewardBudget.findMany({ where: { tenantId, scopeKey: { in: keys }, currency: CUR } }),
    prisma.analyticsEvent.findMany({
      where: { tenantId, type: 'reward.budget.blocked' satisfies EventType, occurredAt: { gte: since } },
      select: { payload: true, occurredAt: true },
      orderBy: { occurredAt: 'desc' },
    }),
  ]);
  const byKey = new Map(rows.map((r) => [r.scopeKey, r]));
  const blockByKey = new Map<string, { n: number; last: Date }>();
  for (const b of blocks) {
    const k = (b.payload as Record<string, unknown>)?.budgetKey;
    if (typeof k !== 'string') continue;
    const cur = blockByKey.get(k);
    blockByKey.set(k, { n: (cur?.n ?? 0) + 1, last: cur?.last ?? b.occurredAt });
  }

  return declared.map(({ rule, mode }) => {
    const key = ruleBudgetScopeKey(rule.id);
    const row = byKey.get(key);
    const budgetCents = row?.budgetCents ?? null;
    const grantedCents = row?.grantedCents ?? 0n;
    const blk = blockByKey.get(key);
    return {
      ruleId: rule.id, displayName: rule.displayName, ruleStatus: rule.status, mode,
      configured: row != null,
      budgetCents, grantedCents,
      remainingCents: row == null || budgetCents === null ? null : budgetCents - grantedCents,
      exhausted: row != null && budgetCents !== null && grantedCents >= budgetCents,
      blocked24h: blk?.n ?? 0,
      lastBlockedAt: blk?.last ?? null,
    };
  });
}

/**
 * 设置某规则的预算额度。`budgetCents = null` → **显式**无限额(建行留痕,区别于未配置)。
 *
 * 与 setRewardBudget 同两条铁律:
 * ① **绝不动 grantedCents**(改额度顺手清零 = 已花归零重算 → 敞口翻倍且静默);
 * ② 目标必须真的会被发放路径读到 —— 这里校验规则存在、属本租户、**且 spec 声明了
 *    kind:'rule'**。给 campaign 档的规则建行就是一条永远不被命中的幽灵预算
 *    (后台看着配了,实际发放走 Campaign.grantedCents,毫无作用)。
 */
export async function setPromoRuleBudget(
  tenantId: string, ruleId: string, budgetCents: bigint | null,
): Promise<RuleBudgetRow> {
  const rule = await prisma.promoRule.findFirst({ where: { id: ruleId, tenantId }, select: { id: true, spec: true } });
  if (!rule) throw new RewardBudgetAdminError('规则不存在或不属于本租户');
  const p = parseRuleSpec(rule.spec);
  if (!p.ok) throw new RewardBudgetAdminError('规则 spec 无法解析,请先修复规则再配预算');
  if (p.spec.budgetRef.kind !== 'rule') {
    throw new RewardBudgetAdminError('该规则未声明自有预算(budgetRef 不是 rule 档);它的预算在来源活动上,这里配了不会生效');
  }
  if (budgetCents !== null && budgetCents < 0n) throw new RewardBudgetAdminError('额度不能为负');

  await prisma.rewardBudget.upsert({
    where: { tenantId_scopeKey_currency: { tenantId, scopeKey: ruleBudgetScopeKey(ruleId), currency: CUR } },
    create: { tenantId, scopeKey: ruleBudgetScopeKey(ruleId), currency: CUR, budgetCents, grantedCents: 0n },
    update: { budgetCents },
  });
  const all = await listPromoRuleBudgets(tenantId);
  return all.find((r) => r.ruleId === ruleId)!;
}
