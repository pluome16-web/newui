import 'server-only';
import type { MerchantWithdrawalRegistration } from '@prisma/client';
import { DomainError } from './domainError';
import { requireApproval, cancelRequest, type SubmitInput, type SubmitResult } from './approvals';
import { reportTzOf } from './reportTz';
import { tzOptionOf, tzPreviewAt } from './tenantTimezone';
import { insertRegistration, attachApproval, voidOrphan, type InsertRegistrationInput } from './merchantWithdrawals';

/**
 * 商户出金登记的**提交审批入口**(T10e 第②段,战役「对账优化」;照 `reconCloseReview.ts` 的桥接做法)。
 *
 * ── 为什么单独一个文件 ──────────────────────────────────────────────────────
 * 审批内核 `approvals.ts` → 动作注册表 `approvalActions.ts` → 提现 / 人工入账等执行层。登记服务
 * `merchantWithdrawals.ts` 要被 D06 IO 层与差错台 import,它们的 import 闭包不许连到记账执行层
 * (`test/reconExceptionImportGuard.test.ts`)—— 所以「提交审批」只能放在这里。本文件自己一分钱都不碰。
 *
 * ── 插行与提交审批不在同一事务(指挥官 2026-09-28 补充,选第二种做法)──────────────
 * 审批内核的 `submitApproval` 用全局 prisma 自开写入,不收外部事务;不改审批内核就做不到同一事务。
 * 所以:① 提交审批失败 → 当场把刚插的孤行作废(`voidOrphan`,条件更新,尽力而为);② 就算这一步也没跑成
 * (进程崩溃),重登时「没挂审批单的待批行」过了宽限期视同可作废(`merchantWithdrawalSpec.reregisterDecision`)
 * —— 两道任一生效,孤行都不会永远占着单号。挂审批单失败(这一行已被同单号重登作废)→ 撤回刚提交的审批单再抛,
 * 不留没有登记对应的审批单。
 */

export class MerchantWithdrawalRegisterError extends DomainError {}

export type RegisterInput = Omit<InsertRegistrationInput, 'now'>;

export interface RegisterResult {
  registration: MerchantWithdrawalRegistration;
  approval: SubmitResult;
}

/** `submit` 只为 E2E 注入「提交审批中途失败」;生产一律用 `requireApproval`。 */
export async function registerMerchantWithdrawal(
  input: RegisterInput,
  deps: { submit: (s: SubmitInput) => Promise<SubmitResult | null> } = { submit: requireApproval },
): Promise<RegisterResult> {
  const row = await insertRegistration(input);
  const tz = await reportTzOf(input.tenantId);
  const tzLabel = tzOptionOf(tz)?.label ?? `UTC${tz >= 0 ? '+' : '-'}${Math.abs(tz) / 60}`;

  let submitted: SubmitResult | null;
  try {
    submitted = await deps.submit({
      tenantId: input.tenantId,
      actionKey: 'recon.merchantWithdrawalRegister',
      targetId: row.id,
      payload: {
        registrationId: row.id, channel: row.channel, amountMinor: row.amountMinor.toString(), currency: row.currency,
        withdrawnAt: row.withdrawnAt.toISOString(), externalRef: row.externalRef, note: row.note,
        withdrawnAtLabel: `${tzPreviewAt(row.withdrawnAt, tz)}(${tzLabel})`,
      },
      operatorId: input.operatorId,
      operatorLabel: input.operatorLabel,
    });
  } catch (e) {
    await voidOrphanQuietly(input, row.id, '提交审批失败');
    throw e;
  }
  if (!submitted) {
    // `recon.merchantWithdrawalRegister` 注册为 `alwaysOn`(不读总开关),结构上不会走到这里;
    // 真出现说明注册表被改错了 —— 不能把「不需要审批」当成已生效。
    await voidOrphanQuietly(input, row.id, '审批动作未能提交(alwaysOn 配置异常)');
    throw new MerchantWithdrawalRegisterError('登记未能提交审批(审批动作配置异常),请联系技术核实');
  }

  try {
    await attachApproval({ tenantId: input.tenantId, registrationId: row.id, approvalRequestId: submitted.id });
  } catch (e) {
    await cancelRequest({ tenantId: input.tenantId, requestId: submitted.id, operatorId: input.operatorId, operatorLabel: input.operatorLabel });
    throw e;
  }
  return { registration: { ...row, approvalRequestId: submitted.id }, approval: submitted };
}

async function voidOrphanQuietly(input: RegisterInput, registrationId: string, reason: string): Promise<void> {
  try {
    await voidOrphan({ tenantId: input.tenantId, registrationId, operatorLabel: input.operatorLabel, reason });
  } catch (e) {
    // 兜底在重登判定那边(见文件头);这里只留一行服务端日志,不盖掉原始错误。
    console.error('[merchant-withdrawal] 提交审批失败后作废孤行也失败', { tenantId: input.tenantId, registrationId, error: e instanceof Error ? e.message : e });
  }
}
