import 'server-only';
import { requireApproval, ApprovalError } from './approvals';
import { writePendingApprovalAudit, writeRejectionAudit } from './audit';
import { checkInflowClaim } from './manualDepositRun';
import { executeInflowClaim, type InflowClaimOutcome } from './inflowClaimRun';
import { noteInflowClaimEvent } from './reconExceptions';
import type { InflowClaimPayload } from './manualDepositSpec';

/**
 * **不明来款认领的提交入口**(T12a,战役「对账优化」,D-586)。路由只调本文件。
 *
 * 顺序:预检(与执行同一份计划:快照 · 代币 · 玩家 · 此刻上限 · 哈希入过没有;被拒写 `deposit.inflowClaim.rejected`)
 * → **闸(PO 定 C)**:单笔 ≤ 人工入账单笔上限 → 跟租户审批总开关走(关 = 一人当场入账);
 *   超过上限 → **不拒绝、一律强制审批**(`force`,不读总开关,提交人不能自批);上限配 0 = 不限 → 一律跟总开关。
 * → 转审批:建单、一分不入,写 `.pending_approval` 审计 + 差错单时间线「已提交认领审批」;
 * → 不转审批:直接执行(`inflowClaimRun.executeInflowClaim`,入账 → 写回订单号 → 关单)。
 * 上次认领已入账、只差关单的(关单失败后重试)直接补关单,不再进审批 —— 钱已经入过了,审批挡不住任何东西。
 */

export interface InflowClaimActor {
  tenantId: string;
  operatorId: string;
  actorLabel: string;
  ip?: string;
}

export type InflowClaimSubmitOutcome =
  | { pending: true; approvalId: string; requiredCount: number; approverHint: string; overLimit: boolean }
  | { pending: false; result: InflowClaimOutcome };

export async function submitInflowClaim(
  actor: InflowClaimActor, req: { exceptionId: string; userId: string; reason: string },
): Promise<InflowClaimSubmitOutcome> {
  const ctx = { tenantId: actor.tenantId, actorLabel: actor.actorLabel, ip: actor.ip };
  const execCtx = { ...ctx, actorId: actor.operatorId };
  const base: InflowClaimPayload = { exceptionId: req.exceptionId, userId: req.userId, reason: req.reason ?? '' };
  const { plan, recoverable } = await checkInflowClaim(ctx, base);
  if (recoverable) return { pending: false, result: await executeInflowClaim(execCtx, base, { approved: false }) };

  // payload **提交时固化**:审批人看到的链上金额 / 代币 / 哈希,执行时与单上快照再比一次(变了 → 作废)。
  const payload: InflowClaimPayload = {
    ...base, reason: plan.reason, username: plan.username, playerNo: plan.playerNo,
    network: plan.network, txHash: plan.facts.txHash, tokenSymbol: plan.token.symbol,
    baseUnits: plan.facts.valueBaseUnits.toString(), amount: plan.human, usdCents: plan.usdCents.toString(),
    overLimit: plan.overLimit,
  };
  let pending: Awaited<ReturnType<typeof requireApproval>>;
  try {
    pending = await requireApproval({
      tenantId: actor.tenantId, actionKey: 'recon.inflowClaim',
      // 去重对象 = 这笔链上转账:同一个哈希同时只能有一张在途认领(与手工补记同一口径)。
      targetId: plan.facts.txHash,
      operatorId: actor.operatorId, operatorLabel: actor.actorLabel, payload,
      // 超过人工入账单笔上限:不读总开关,强制审批(D-586)。
      force: plan.overLimit,
    });
  } catch (e) {
    if (e instanceof ApprovalError) {
      await writeRejectionAudit({
        tenantId: actor.tenantId, actorLabel: actor.actorLabel, action: 'deposit.inflowClaim', reason: e.message, ip: actor.ip,
        targetType: 'ReconException', targetId: req.exceptionId,
        metadata: { exceptionId: req.exceptionId, userId: req.userId, reason: plan.reason },
      });
    }
    throw e;
  }
  if (pending) {
    const meta = {
      exceptionId: req.exceptionId, userId: plan.userId, network: plan.network, txHash: plan.facts.txHash,
      token: plan.token.symbol, amount: plan.human, usdCents: plan.usdCents.toString(), reason: plan.reason, overLimit: plan.overLimit,
    };
    await writePendingApprovalAudit({
      tenantId: actor.tenantId, actorLabel: actor.actorLabel, action: 'deposit.inflowClaim',
      targetType: 'ReconException', targetId: req.exceptionId, ip: actor.ip,
      approvalId: pending.id, requiredCount: pending.requiredCount, metadata: meta,
    });
    await noteInflowClaimEvent({
      tenantId: actor.tenantId, exceptionId: req.exceptionId, actor: actor.operatorId, actorLabel: actor.actorLabel,
      event: 'submitted',
      body: `已提交认领审批:给玩家 ${plan.username} 入账 ${plan.human} ${plan.token.symbol}`
        + `${plan.overLimit ? '(超过人工入账单笔上限,强制审批)' : ''},等待另一个人批准 —— ${plan.reason}`,
      metadata: { ...meta, approvalId: pending.id },
    });
    return { pending: true, approvalId: pending.id, requiredCount: pending.requiredCount, approverHint: pending.approverHint, overLimit: plan.overLimit };
  }
  return { pending: false, result: await executeInflowClaim(execCtx, payload, { approved: false }) };
}
