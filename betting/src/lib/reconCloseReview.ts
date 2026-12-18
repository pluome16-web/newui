import 'server-only';
import type { ReconException } from '@prisma/client';
import { prisma } from './prisma';
import { DomainError } from './domainError';
import { requireApproval, cancelRequest } from './approvals';
import { reconDiffDecimalsOf, reconExceptionDiffFingerprint } from './reconExceptionSpec';
import {
  closeException, markPendingReview, ReconExceptionReviewRequiredError, ReconExceptionNotFoundError,
  type CloseExceptionInput,
} from './reconExceptions';

/**
 * 差错单关闭的**复核入口**(T30,战役「对账优化」,差错体系之外的编排文件)。
 *
 * ── 为什么单独一个文件 ──────────────────────────────────────────────────────
 * 审批内核 `approvals.ts` import 动作注册表 `approvalActions.ts`,后者 import 提现 / 人工入账
 * 等执行层(`withdrawals.ts` / `manualDepositRun.ts` / …)。差错体系文件(`src/lib/reconException*.ts`)
 * 不许(哪怕间接)import 这条链——`test/reconExceptionImportGuard.test.ts` 按传递依赖钉着。
 * 所以「提交审批」这一步不能写进 `reconExceptions.ts`,只能另起一个文件桥接两边:
 * 对差错体系只读它的服务函数(`closeException` / `markPendingReview`),对审批内核只调
 * `requireApproval` / `cancelRequest` 这两个提交侧入口,自己不碰任何记账函数。
 *
 * ── 白名单(`test/reconCloseReviewImportGuard.test.ts` 钉着)────────────────────
 * 本文件的**直接** import 只许出现在白名单内(`./approvals` · `./reconExceptions` ·
 * `./reconExceptionSpec` · `./prisma` · `./domainError` · `@prisma/client` 类型),
 * 不许直接 import `postJournal` / `ledger` / `deposits` / `withdrawals` / `manualDeposit*` /
 * `payout*` 所在的文件——本文件自己一分钱都不碰,动钱的事一律经 `requireApproval` 提交
 * 给审批内核,由内核在批准后调 `recon.exceptionClose` 的执行器(`approvalActions.ts`)。
 */

export class ReconCloseReviewError extends DomainError {}

export interface CloseWithReviewResult {
  exception: ReconException;
  /** true = 这一步已经直接关闭(`needsReview` 为否,一人即可);false = 已提交复核,
   *  单子进入「待复核」,要等另一个人批准才会真正关闭。 */
  closedDirectly: boolean;
}

/**
 * 对外只有这一个函数。算 `needsReview`(经 `closeException` 的判断型分支,判定口径不重抄一遍)
 * → 不需要复核就已经关了,直接把结果原样透出;需要复核 → `requireApproval(...)` 提交审批
 * → 成功后 `markPendingReview` 把单子迁进「待复核」并记下这张审批单的 id。
 *
 * **`markPendingReview` 失败(被别人抢先改了状态/版本)→ 立刻 `cancelRequest` 撤掉刚提交的
 * 审批单,再把错误抛给调用方**——不许留下没有差错单对应的审批单(任务卡第②段第5条)。
 */
export async function closeWithReview(input: CloseExceptionInput): Promise<CloseWithReviewResult> {
  try {
    const exception = await closeException(input);
    return { exception, closedDirectly: true };
  } catch (e) {
    if (!(e instanceof ReconExceptionReviewRequiredError)) throw e;
  }

  // `closeException` 判定为「需要复核」时那次事务没有写任何东西就回滚了(只做了判断就抛错)——
  // 这里重新读一次单子,拿它此刻的差额去拼审批 payload 与指纹。
  const row = await prisma.reconException.findFirst({ where: { id: input.exceptionId, tenantId: input.tenantId } });
  if (!row) throw new ReconExceptionNotFoundError('查无此单');

  const submitted = await requireApproval({
    tenantId: input.tenantId,
    actionKey: 'recon.exceptionClose',
    targetId: row.id,
    // 与 `approvalActions.ts` 的 `recon.exceptionClose.currentFingerprint` 用同一个纯函数——
    // 判定口径只有一份,复核期间差额变了会在批准时被这道指纹检查挡住(不在这里重复判断)。
    targetFingerprint: reconExceptionDiffFingerprint({ diffMinor: row.diffMinor, diffUsdCents: row.diffUsdCents, diffUnit: row.diffUnit }),
    // D-448:不追回金额不进 payload——审批批准执行时(`applyReviewedClose`)直接取执行那一刻
    // 单上的差额写,不是这里提交时的快照;`diffMinor`/`diffUsdCents` 仍要传,给 `summary` 显示用。
    payload: {
      exceptionId: row.id, reason: input.reason, note: input.note,
      dimension: row.dimension, kind: row.kind,
      diffMinor: row.diffMinor?.toString() ?? null, diffUsdCents: row.diffUsdCents?.toString() ?? null, diffUnit: row.diffUnit,
      // T41:原币种小数位(代币是链上小数位,只在单上快照里)—— 摘要按它换算,不再把最小单位整数原样拼上单位。
      diffDecimals: reconDiffDecimalsOf({ diffUnit: row.diffUnit, theirsSnapshot: row.theirsSnapshot }),
    },
    operatorId: input.actor,
    operatorLabel: input.actorLabel,
  });
  if (!submitted) {
    // `recon.exceptionClose` 注册为 `alwaysOn: true`(不读总开关),结构上不会走到这里;
    // 留一条防呆——真出现的话说明注册表被改错了,不能假装"不需要复核"就地关掉。
    throw new ReconCloseReviewError('复核动作未能提交审批(alwaysOn 配置异常),请联系技术核实');
  }

  try {
    const marked = await markPendingReview({
      tenantId: input.tenantId, exceptionId: row.id, reviewApprovalId: submitted.id,
      actor: input.actor, actorLabel: input.actorLabel,
    });
    return { exception: marked, closedDirectly: false };
  } catch (e) {
    await cancelRequest({
      tenantId: input.tenantId, requestId: submitted.id, operatorId: input.actor, operatorLabel: input.actorLabel,
    });
    throw e;
  }
}
