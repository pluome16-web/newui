import 'server-only';
import { headers } from 'next/headers';
import { prisma } from './prisma';
import { clientIp as sharedClientIp } from './clientIp';
import { DomainError } from './domainError';
import type { Prisma } from '@prisma/client';

// Append-only audit trail. `actorLabel` is the operator/user email (or "系统"),
// stored as a plain string since actors span the Operator and User tables.
export interface AuditInput {
  tenantId: string | null; // null = platform-scope action
  actorLabel?: string | null;
  action: string;
  targetType?: string;
  targetId?: string;
  metadata?: Prisma.InputJsonValue;
  /** 显式指定来源 IP。**通常不用传** —— 不传时自己从当前请求头取(见下)。 */
  ip?: string;
}

/**
 * 写一条审计。
 *
 * **`tx`(2026-09-19,T17)**:资金类动作要和业务写在**同一个事务**里 —— 传业务事务的客户端进来,
 * 审计与业务同生同死:审计写不进去(约束 / 连接 / 磁盘),业务整体回滚,钱不动。
 * 不传 = 走全局连接,行为与改造前完全一致(全仓其余调用点一处不改)。
 * 之所以把「资金类」单拎出来:业务先提交、审计后写的窗口里,进程死一次就留下一笔没有痕迹的钱。
 * 来源 IP 事务内同样自己取(`currentRequestIp`),不因走事务而丢。
 */
export async function writeAudit(args: AuditInput & { tx?: Prisma.TransactionClient }) {
  failIfInjected(args.action);
  await (args.tx ?? prisma).auditLog.create({
    data: {
      tenantId: args.tenantId,
      actorLabel: args.actorLabel ?? null,
      action: args.action,
      targetType: args.targetType,
      targetId: args.targetId,
      metadata: args.metadata ?? {},
      ip: args.ip ?? currentRequestIp(),
    },
  });
}

/**
 * **事务外、尽力而为**地写一条审计:失败只落一行服务端日志,**绝不抛出**。
 *
 * 只给「被拒 / 转审批」这类**没有业务写入可回滚**的留痕用 —— 拒绝本身已经成立,
 * 审计写不进去不该把「超上限,已拒绝」变成 500,更不该让运营以为动作成功了。
 * (与 `.catch(() => {})` 先例同形,收口在这一个函数里:别在每个调用点各写一遍 try/catch。)
 * **资金类的成功留痕不许用它** —— 那条要走 `writeAudit(…, tx)`,写不进去业务就该回滚。
 */
export async function writeAuditBestEffort(args: AuditInput): Promise<void> {
  try {
    await writeAudit(args);
  } catch (e) {
    console.error(`[audit] 尽力而为的审计写入失败(${args.action}):`, e instanceof Error ? e.message : e);
  }
}

/** 被拒的尝试:动作名 = `<原动作>.rejected`,`rejectReason` 是给运营看的原因原文。尽力而为,不抛。 */
export async function writeRejectionAudit(
  args: Omit<AuditInput, 'metadata'> & { metadata?: Record<string, unknown>; reason: string },
): Promise<void> {
  const { reason, metadata, action, ...rest } = args;
  await writeAuditBestEffort({
    ...rest, action: `${action}.rejected`,
    metadata: { ...(metadata ?? {}), rejectReason: reason } as Prisma.InputJsonValue,
  });
}

/** 转审批:动作名 = `<原动作>.pending_approval`。审批提交那条只带 payloadHash,金额与原因要靠这条。尽力而为,不抛。 */
export async function writePendingApprovalAudit(
  args: Omit<AuditInput, 'metadata'> & { metadata?: Record<string, unknown>; approvalId: string; requiredCount: number },
): Promise<void> {
  const { approvalId, requiredCount, metadata, action, ...rest } = args;
  await writeAuditBestEffort({
    ...rest, action: `${action}.pending_approval`,
    metadata: { ...(metadata ?? {}), approvalId, requiredCount } as Prisma.InputJsonValue,
  });
}

// ── 仅测试用的注入点(先例:`lottery.ts` 的 `_setSettleBatchForTest`)───────────
// 让指定动作的审计写入抛错,用来证明「审计写不进去 → 业务回滚」。生产代码从不设置它。
let injectedFailure: ((action: string) => boolean) | null = null;
export function _setAuditFailureForTest(match: ((action: string) => boolean) | null): void {
  injectedFailure = match;
}
/** 注入的审计故障。继承 `DomainError`(裸 `Error` 有基线棘轮锁);只在测试里出现,生产代码从不设置注入点。 */
export class AuditInjectedFailure extends DomainError {}
function failIfInjected(action: string): void {
  if (injectedFailure?.(action)) throw new AuditInjectedFailure(`审计写入失败(测试注入):${action}`);
}

/**
 * 当前请求的来源 IP —— **由 helper 自己取,不靠调用方传**(2026-08-12 盘点查出)。
 *
 * `ip` 这个参数一直都在,而全仓 113 处 `writeAudit(` 调用**没有一处传它** ——
 * 于是审计表的「从哪台机器操作」几乎恒为 null。事后查「谁在哪儿动了这个租户」
 * 只剩一个邮箱,而邮箱不能区分「本人操作」和「凭据被盗用」。
 *
 * 判据推广:**一个字段如果要靠每个调用点记得传,那它迟早是空的。**
 * 能自己取到的东西就自己取 —— 与「时区兜底只许有一个值」是同一形状。
 *
 * `headers()` 在**非请求上下文**里会抛(定时任务、脚本、worker),那类动作本来就没有
 * 来源 IP,所以吞掉异常返回 undefined 是正确行为,不是掩盖错误。
 *
 * **导出的唯一用途**(2026-09-06):批量动作要一次写几百条审计,用 `createMany` 落 ——
 * 那条路径绕过 `writeAudit`,所以得自己把这个值取一次填进每一行。
 * 逐条调 `writeAudit` 的代价是几百次串行 insert,而且**与状态更新不在同一个事务里**
 * (改了状态、审计没落的窗口)。别把它当成"调用方可以自己传 IP"的口子:
 * 单条审计仍然只走 `writeAudit`,它自己会取。
 */
export function currentRequestIp(): string | undefined {
  try {
    // 动态 require:`next/headers` 在非请求上下文里 import 本身没问题,但调用会抛。
    return sharedClientIp(headers()) ?? undefined;
  } catch {
    return undefined;
  }
}
