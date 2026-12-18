import 'server-only';
import { prisma } from './prisma';
import { LotteryError } from './lottery';
import { explainDrawAction, normalizeVoidReason, VOID_REASON_MAX, type DrawStatus } from './lotteryDrawActions';
import { pendingVoidRequest } from './lotteryVoidRequests';
import { approveRequest, cancelRequest, rejectRequest, requireApproval, type DecideResult, type SubmitResult } from './approvals';

/**
 * 六合彩「封盘后作废」的四步:发起 · 撤回 · 驳回 · 批准 —— **全部接通用审批引擎**
 * (2026-09-20,T15,PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.5)。
 *
 * ── 这一层只做两件事 ────────────────────────────────────────────────────────
 * ① **期次侧的前置判断**(状态是不是已封盘 / 已录号、有没有已经挂着一张)—— 走 `explainDrawAction` 那张表,
 *    与页面按钮同源;
 * ② **把「哪一期」翻译成「哪一张审批单」** —— 开奖管理页上那组按钮只知道期次 id。
 *
 * **判定一行都不抄**:能不能撤回(只有本人)· 能不能驳回(不含提交人)· 能不能批准(不许自批 / 不许重复投票 /
 * 过期 / 执行前重核)全在引擎里(`approvals.ts`)。抄一份的形态是「页面上那条路与审批待办页那条路判得不一样」,
 * 而两边代码单看都对。守卫 `test/lotteryVoidApproval.test.ts` 钉着这个文件里不许出现第二份判定。
 *
 * ── 与并入之前的差异(PO 2026-09-19 按 D-326 Q5 定,PRD §3.5 已写明)────────────
 * · 发起人**不能再「驳回」自己的申请**,改用「撤回」(引擎的驳回排除提交人);
 * · 申请 **7 天过期**(引擎的惰性判定),过期后期次回到可发起状态,提交人收到站内信;
 * · 这一类**固定开启**:租户审批总开关关着时照样要另一个人批。
 *
 * ── 为什么单独一个文件 ────────────────────────────────────────────────────────
 * `approvals.ts` → `approvalActions.ts` → `lottery.ts`(执行器调 `voidDraw`)。四步若写在 `lottery.ts` 里
 * 就是一个 import 环。与 `manualDeposit.ts`(提交)/ `manualDepositRun.ts`(执行)拆两半是同一个理由。
 */

interface Actor {
  /** 当前操作员 id(引擎按它判「不能批自己的」「只有本人能撤回」)。 */
  id: string;
  /** 显示名 / 邮箱。提交时固化在审批单上,事后改名 / 删号也说得出是谁。 */
  label: string;
}

/** 本期此刻的状态 + 有没有在途申请(四步的前置判断共用这一次取数)。 */
async function drawContext(tenantId: string, drawId: string) {
  const draw = await prisma.lotteryDraw.findFirst({
    where: { id: drawId, tenantId }, select: { id: true, issue: true, status: true },
  });
  if (!draw) throw new LotteryError('期次不存在');
  const pending = await pendingVoidRequest(tenantId, drawId);
  return { draw, pending };
}

/** 四步里「要有一张在途申请」的那三步共用:取到就返回,取不到就抛那张表给的人话。 */
async function needPending(tenantId: string, drawId: string, action: 'voidWithdraw' | 'voidReject' | 'voidConfirm') {
  const { draw, pending } = await drawContext(tenantId, drawId);
  const gate = explainDrawAction(draw.status as DrawStatus, action, { voidPending: !!pending });
  if (gate) throw new LotteryError(gate);
  if (!pending) throw new LotteryError('本期没有待确认的作废申请');
  return { draw, pending };
}

/**
 * 发起(`lottery.manage`)。固定开启,所以**一定**转成审批单,不会直接执行。
 *
 * 一期同一时刻只有一张在途单:引擎的去重键按目标 id 走(`id:<drawId>`),
 * 两个人同时发起时第二个会被引擎拒(「该操作已在审批中」)。
 */
export async function requestDrawVoid(args: {
  tenantId: string; operator: Actor; drawId: string; reason: string;
}): Promise<{ issue: string; reason: string; approval: SubmitResult }> {
  const reason = normalizeVoidReason(args.reason);
  if (!reason) throw new LotteryError(`请填写作废原因(不超过 ${VOID_REASON_MAX} 字)—— 这段话会原样发给本期所有下过注的玩家`);
  const { draw, pending } = await drawContext(args.tenantId, args.drawId);
  const gate = explainDrawAction(draw.status as DrawStatus, 'voidRequest', { voidPending: !!pending });
  if (gate) throw new LotteryError(gate);

  const approval = await requireApproval({
    tenantId: args.tenantId,
    actionKey: 'lottery.void',
    payload: { drawId: draw.id, issue: draw.issue, reason },
    targetId: draw.id,
    operatorId: args.operator.id,
    operatorLabel: args.operator.label,
  });
  // 固定开启 = `needsApproval` 恒真,所以这里永远拿得到一张单。拿不到说明「固定开启」那一条被拆了 ——
  // 与其静默直接作废(那正是本单要消灭的形态),不如当场拒绝并说清楚。
  if (!approval) throw new LotteryError('封盘后作废必须经另一名审核人批准,但本次没有建出审批单 —— 请联系管理员检查审批设置');
  return { issue: draw.issue, reason, approval };
}

/** 撤回(**只有提交人本人**,判定在引擎的 `cancelRequest` 里)。 */
export async function withdrawDrawVoid(args: {
  tenantId: string; operator: Actor; drawId: string;
}): Promise<{ issue: string }> {
  const { draw, pending } = await needPending(args.tenantId, args.drawId, 'voidWithdraw');
  await cancelRequest({
    tenantId: args.tenantId, requestId: pending.approvalId,
    operatorId: args.operator.id, operatorLabel: args.operator.label,
  });
  return { issue: draw.issue };
}

/** 驳回(`lottery.review`,**不含提交人自己** —— 发起人要收回申请请用「撤回」;判定在引擎的 `rejectRequest` 里)。 */
export async function rejectDrawVoid(args: {
  tenantId: string; operator: Actor; drawId: string; reason?: string;
}): Promise<{ issue: string; requestedBy: string }> {
  const { draw, pending } = await needPending(args.tenantId, args.drawId, 'voidReject');
  await rejectRequest({
    tenantId: args.tenantId, requestId: pending.approvalId,
    operatorId: args.operator.id, operatorLabel: args.operator.label,
    reason: args.reason,
  });
  return { issue: draw.issue, requestedBy: pending.requestedByLabel };
}

/**
 * 批准并执行(`lottery.review`,**不许自批**)。达标之后由引擎调执行器,执行器再调 `executeApprovedVoid`。
 *
 * 返回引擎的结果:人数不够时是 `PENDING`(告诉运营还差几个人),达标执行成功是 `APPROVED`,
 * 复检不过是 `FAILED` + 原因。**三态都要原样告诉运营** —— 只说「已提交」的话,他不知道钱退没退。
 */
export async function approveDrawVoid(args: {
  tenantId: string; operator: Actor; drawId: string;
}): Promise<DecideResult & { issue: string }> {
  const { draw, pending } = await needPending(args.tenantId, args.drawId, 'voidConfirm');
  const r = await approveRequest({
    tenantId: args.tenantId, requestId: pending.approvalId,
    operatorId: args.operator.id, operatorLabel: args.operator.label,
  });
  return { ...r, issue: draw.issue };
}
