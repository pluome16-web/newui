import 'server-only';
import { prisma } from './prisma';
import { runInflowClaimCredit, type InflowClaimResult, type ManualRunCtx } from './manualDepositRun';
import { attachClaimOrderAndClose, claimException, noteInflowClaimEvent } from './reconExceptions';
import type { InflowClaimPayload } from './manualDepositSpec';

/**
 * **不明来款认领的执行编排**(T12a,战役「对账优化」,PRD §4.6.1 · D-586):入账 → 写回订单号 → 以「已补入账」关单。
 *
 * ── 为什么单独一个文件 ──────────────────────────────────────────────────────
 * 差错体系文件(`src/lib/reconException*.ts`)不许(哪怕间接)import 记账执行层(`test/reconExceptionImportGuard.test.ts`),
 * 入账那一步只能放在差错体系之外 —— 与 `reconCloseReview.ts` 同一种桥接:对入账层只调 `runInflowClaimCredit`,
 * 对差错体系只调它的服务函数(写回订单并关单 / 时间线留痕),自己不写一条分录、不改一行余额。
 * 提交侧(审批闸)在 `inflowClaim.ts`;审批通过后审批执行器(`approvalActions.ts` 的 `recon.inflowClaim`)只调本文件
 * —— 不经过提交侧,避免 approvals ↔ approvalActions 循环引用(与 `manualDeposit.ts` / `manualDepositRun.ts` 同一分法)。
 *
 * ── 失败要有信号(任务卡第 4 节)────────────────────────────────────────────────
 * 入账成功而写回 / 关单失败:**钱已经到了玩家账上,单子还开着** —— 这时单子留在处理中(待处理的顺手认领给操作人),
 * 时间线写明「已入账(订单号)、关单失败(原因)」并留审计;对同一位玩家重试认领只会补关单,不会再入一次
 * (`runInflowClaimCredit` 先查「这张单上次认领已入账的订单」)。
 */

export interface InflowClaimExecCtx extends ManualRunCtx {
  /** 操作员 id(时间线作者 / 关单失败时把单认领给谁)。走审批时是**提交人**。 */
  actorId: string | null;
}

export interface InflowClaimOutcome extends InflowClaimResult {
  /** 差错单是否已以「已补入账」关闭。 */
  closed: boolean;
  /** 关单失败的原因(钱已入账)。 */
  closeError?: string;
  /** 差错单此刻的状态。 */
  exceptionStatus: string;
}

export async function executeInflowClaim(
  ctx: InflowClaimExecCtx, p: InflowClaimPayload, opts: { approved: boolean },
): Promise<InflowClaimOutcome> {
  const r = await runInflowClaimCredit(ctx, p, opts);
  const note = `认领给玩家入账(订单 ${r.orderId})${r.recovered ? ',上次已入账,本次补关单' : ''}:${(p.reason ?? '').trim()}`;
  try {
    const row = await attachClaimOrderAndClose({
      tenantId: ctx.tenantId, exceptionId: p.exceptionId, orderId: r.orderId, note, actor: ctx.actorId, actorLabel: ctx.actorLabel,
    });
    return { ...r, closed: true, exceptionStatus: row.status };
  } catch (e) {
    const closeError = e instanceof Error ? e.message : '关单失败';
    let exceptionStatus = 'UNKNOWN';
    try {
      const cur = await prisma.reconException.findFirst({ where: { id: p.exceptionId, tenantId: ctx.tenantId }, select: { status: true } });
      // 「留在处理中」:还没人认领的,顺手认领给操作人 —— 否则它会以「待处理」躺在列表里,没人知道钱已经入了。
      if (cur?.status === 'OPEN' && ctx.actorId) {
        await claimException({ tenantId: ctx.tenantId, exceptionId: p.exceptionId, actor: ctx.actorId, actorLabel: ctx.actorLabel }).catch(() => {});
      }
      await noteInflowClaimEvent({
        tenantId: ctx.tenantId, exceptionId: p.exceptionId, actor: ctx.actorId, actorLabel: ctx.actorLabel,
        event: 'close_failed',
        body: `已入账给玩家(订单 ${r.orderId}),但关单失败:${closeError}。钱已经到了玩家账上,请刷新后对同一位玩家重试认领(不会重复入账,只补关单)`,
        metadata: { orderId: r.orderId, userId: r.userId, error: closeError },
      });
      exceptionStatus = (await prisma.reconException.findFirst({ where: { id: p.exceptionId, tenantId: ctx.tenantId }, select: { status: true } }))?.status ?? 'UNKNOWN';
    } catch (e2) {
      // 连留痕都写不进去:至少在服务端日志留一行(静默是最坏形态),返回值里照样带着 closeError。
      console.error('[inflow-claim] 已入账但关单失败,且时间线留痕也失败', { tenantId: ctx.tenantId, exceptionId: p.exceptionId, orderId: r.orderId, closeError, error: e2 });
    }
    return { ...r, closed: false, closeError, exceptionStatus };
  }
}
