import 'server-only';
import type { Tenant } from '@prisma/client';
import { invalidateGameLimits } from './gameLimits';
import { invalidateAdjustLimits } from './adjustLimits';
import { refreshRiskBands } from './riskProfile';
import { cancelScopedRequests } from './approvals';
import { cancelScopeOnConfigChange, parseApprovalConfig } from './approvalSpec';
import { diffTenantConfig } from './configAudit';

// 租户配置**落库之后**要做的那几件事(战役「风控与审计整改」T13b)。
//
// ── 为什么是一个函数,而不是两处各写一遍 ──────────────────────────────────────
// 配置现在有**两条**落库路径:运营直接保存(`PUT /api/admin/tenant` / `PUT /api/admin/approvals/config`),
// 和「放松管控」审批单被批准后由执行器写(`approvalActions.ts`)。
// 两边各抄一份副作用的形态是 **「走审批的那些放松,缓存没失效、风控档没重算」** ——
// 而闸恰恰是给最该被复核的那批改动开的,漏的正好是它们。零报错、后台看着一切正常。
//
// ── 判据按「哪几条路径真的变了」走,不按「请求里带了哪个字段」 ──────────────────
// 执行器手里没有请求体,只有改前 / 改后两份配置。所以这个函数自己 diff —— 两条路径传进来的东西
// 形状完全一样(改前、改后、租户行、操作人),漏传参数的空间为零。
// 附带好处:带了字段但值没变时不再白失效一次缓存。
//
// ⚠️ `bumpTenantCache()` **不在这里** —— 它长在 `updateTenantConfig` 里面(那个函数提交事务后自己 bump),
// 两条路径都经过它。在这里再 bump 一次是重复,不是保险。

export interface TenantConfigEffectsInput {
  /** 落库之后的租户行(`updateTenantConfig` 的返回值)。`refreshRiskBands` 要它。 */
  tenant: Tenant;
  /** 改前的完整配置(锁内读出的那一份)。 */
  before: Record<string, unknown>;
  /** 改后的完整配置(真正写进库的那一份,**不是请求想写的那一份**)。 */
  after: Record<string, unknown>;
  /** 审计里的操作人标签(撤销在途申请那条审计要记)。 */
  actorLabel: string;
}

export interface TenantConfigEffectsResult {
  /** 实际变化的叶子路径(调用方拿去写审计 / 响应)。 */
  changedPaths: string[];
  /** 因为「这类动作从要审变成不要审」而被撤销的在途申请条数。 */
  cancelledApprovals: number;
}

/** 这批变化里有没有以某个前缀开头的路径。 */
function touched(paths: readonly string[], prefix: string): boolean {
  return paths.some((p) => p === prefix || p.startsWith(`${prefix}.`));
}

/**
 * 跑一遍配置落库后的副作用。**两条路径(直接保存 / 审批执行)各调一次,不许另抄一份。**
 *
 * 顺序有意:先失效缓存(下一注就读到新值,不等 TTL),再撤销在途申请(关闸是解锁手段,
 * 不撤的话那几笔停在待审而业务列表里是禁用的),最后重算风控档(维护动作,不阻塞调用方)。
 */
export async function applyTenantConfigEffects(
  input: TenantConfigEffectsInput,
): Promise<TenantConfigEffectsResult> {
  const { tenant, before, after, actorLabel } = input;
  // 只要路径清单,不要展示串 —— 所以不传放松项,也不受这里 40 条截断的影响:
  // 截断优先丢的是无关改动,而下面三道判据看的都是资金闸与审批配置(排在最前)。
  const changedPaths = diffTenantConfig(before, after).map((c) => c.path);

  // 敞口护栏与调额上限在投注 / 调额热路径上有短 TTL 缓存 —— 后台一改立即失效。
  if (touched(changedPaths, 'gameLimits')) invalidateGameLimits(tenant.id);
  if (touched(changedPaths, 'adjustLimits')) invalidateAdjustLimits(tenant.id);

  // 审批配置变了 → 「从要审变成不要审」的那几类,在途申请一并撤销(反向死锁,见 `cancelScopeOnConfigChange`)。
  let cancelledApprovals = 0;
  if (touched(changedPaths, 'approvals')) {
    const scope = cancelScopeOnConfigChange(parseApprovalConfig(before.approvals), parseApprovalConfig(after.approvals));
    cancelledApprovals = await cancelScopedRequests(tenant.id, scope, actorLabel);
  }

  // 改了风控评分阈值 → 全租户的物化风控档立刻过期(#156 / 2b B0)。不重算的话,营销硬闸会拿旧阈值
  // 算出的档一直用到下一个 6 小时刷新周期 —— 运营刚把阈值调严,高风险玩家却照发奖金。
  // **不阻塞调用方**:重算是维护动作,失败由周期 job 兜底。
  if (changedPaths.includes('risk.scoring.highThreshold')) {
    void refreshRiskBands(tenant).catch(() => {});
  }

  return { changedPaths, cancelledApprovals };
}
