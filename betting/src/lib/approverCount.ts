import 'server-only';
import { prisma } from './prisma';

/**
 * **审批人数的唯一算法**(2026-09-18 批 3 从 `approvals.ts` 原样搬来,`approvals` 仍原名再导出)。
 *
 * 搬出来的**唯一理由是打断一条 import 环**:营销活动保存时要校验「本租户配得成要审核吗」
 * (防锁死,PRD §3.3C),而 `promoRuleAdmin` → `approvals` → `approvalActions` → `promoRuleAdmin`
 * 是一个环 —— ESM 能加载,但环上某个模块会在初始化时拿到 undefined,而**表现是运行时才炸**。
 *
 * 这个文件只依赖 prisma,谁都引得动。**算法仍然只有这一份**(下面那段注释原文保留)。
 */

/** 本租户持 `approvals.review` 的**在职**操作员数。防锁死门槛判定的输入。 */
export async function countApprovers(tenantId: string): Promise<number> {
  const ops = await prisma.operator.findMany({
    where: { tenantId, status: 'ACTIVE' },
    select: { isSuper: true, role: { select: { permissions: true } } },
  });
  // 租户超管自动拥有全部租户域权限(见 permissions.ts TENANT_SCOPE_PERMISSIONS),
  // 所以不看它的角色 —— 只要在职就算一个审批人。
  return ops.filter((o) => o.isSuper || (o.role?.permissions ?? []).includes('approvals.review')).length;
}

// 注:批 3 曾把 `approverCountAfter` / `roleGrantsApproval` 一并搬来;合并时它们已被 T14 的 `approvals.approverCountsAfter`
// (按动作分、四个入口共用)取代,合并后没有任何消费方,随之删除 —— 「算法只有一份」以 `approvals` 里那份为准。
