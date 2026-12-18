import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';

/**
 * 「这一期有没有一张**未结**的封盘后作废审批单」—— 唯一读侧(2026-09-20,T15,
 * PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.5)。
 *
 * ── 为什么单独一个文件 ────────────────────────────────────────────────────────
 * 这件事有两个消费方,而它们**不能落在同一条 import 链上**:
 *   · `lottery.ts#reviewDraw`(挂着作废申请时禁止审核通过);
 *   · 期次列表 / 开奖管理页的读侧(「作废待确认」标签的发起人 · 时间 · 原因)。
 * 审批引擎 `approvals.ts` → `approvalActions.ts` → `lottery.ts`(执行器调 `voidDraw`),
 * 所以 `lottery.ts` 一旦反过来 import `approvals.ts` 就是一个循环。本文件只依赖 `prisma`,
 * 两边都引得动 —— 与 `manualDeposit.ts` / `manualDepositRun.ts` 拆两半是同一个理由。
 *
 * ── 口径 ────────────────────────────────────────────────────────────────────
 * 「未结」= `PENDING` 或 `EXECUTING`。**`EXECUTING` 也算**:那一刻退款正在跑,
 * 这一期更不该被审核通过;把它漏掉的形态是「批准的那几秒里,另一个人把这一期审核过了」。
 *
 * ⚠️ 惰性过期**不在这里做**:引擎的 `sweepStale` 在审批列表与角标那两个高频读入口做。
 * 这里多做一次会让一次期次列表读触发一轮全租户清扫(还带审计与通知),而这一页每 5 秒轮询一次。
 * 代价:一张已经超过 7 天、还没被任何人打开过审批页的单子,在期次列表上仍显示「作废待确认」 ——
 * 它确实还挂在那里(`PENDING`),只是**批准时会被引擎判过期拒掉**,不会执行。
 */

/** 一期的在途作废申请(页面要显示的那几样)。 */
export interface PendingVoidRequest {
  /** 审批单 id。驳回 / 撤回 / 批准都按它走引擎,不再按期次 id 猜。 */
  approvalId: string;
  drawId: string;
  /** 发起人的操作员 id。「不能撤回别人的」「不能批自己的」都由引擎按它判,这里只供展示。 */
  requestedBy: string;
  /** 发起人的显示名(提交时固化在审批单上,操作员改名 / 删号之后也说得出是谁)。 */
  requestedByLabel: string;
  requestedAt: Date;
  /** 发起时写的作废原因原文(会原样发给本期所有下过注的玩家)。 */
  reason: string;
}

const IN_FLIGHT = ['PENDING', 'EXECUTING'] as const;

const rowOf = (r: {
  id: string; targetId: string | null; requestedBy: string; requestedByLabel: string;
  createdAt: Date; payload: unknown;
}): PendingVoidRequest => ({
  approvalId: r.id,
  drawId: r.targetId ?? '',
  requestedBy: r.requestedBy,
  requestedByLabel: r.requestedByLabel,
  requestedAt: r.createdAt,
  reason: typeof (r.payload as { reason?: unknown } | null)?.reason === 'string'
    ? String((r.payload as { reason: string }).reason)
    : '',
});

/** 单期:有在途作废申请就返回它,否则 null。 */
export async function pendingVoidRequest(tenantId: string, drawId: string): Promise<PendingVoidRequest | null> {
  const r = await prisma.approvalRequest.findFirst({
    where: { tenantId, actionKey: 'lottery.void', targetId: drawId, status: { in: [...IN_FLIGHT] } },
    orderBy: { createdAt: 'desc' },
    select: { id: true, targetId: true, requestedBy: true, requestedByLabel: true, createdAt: true, payload: true },
  });
  return r ? rowOf(r) : null;
}

/**
 * 一页期次的在途作废申请:**一次批量查**,按期次 id 归位。
 *
 * 逐行查一次的形态是「期次管理页一页 100 行 = 100 次往返」,而这一页 5 秒轮询一次。
 */
export async function pendingVoidRequestsByDraw(
  tenantId: string, drawIds: readonly string[],
): Promise<Map<string, PendingVoidRequest>> {
  if (drawIds.length === 0) return new Map();
  const rows = await prisma.approvalRequest.findMany({
    where: { tenantId, actionKey: 'lottery.void', targetId: { in: [...drawIds] }, status: { in: [...IN_FLIGHT] } },
    orderBy: { createdAt: 'asc' },
    select: { id: true, targetId: true, requestedBy: true, requestedByLabel: true, createdAt: true, payload: true },
  });
  const out = new Map<string, PendingVoidRequest>();
  for (const r of rows) {
    if (!r.targetId) continue;
    out.set(r.targetId, rowOf(r));
  }
  return out;
}

/**
 * 「这一期此刻挂着作废申请吗」—— 服务层那道「挂起期间禁止审核通过」的闸只要这一个布尔。
 *
 * `db` 传事务句柄时在**同一个事务里**读(`reviewDraw` 锁着期次行时用它):
 * 不传的话读的是另一条连接上的快照,而那正是「锁行复检」要消灭的那条缝。
 */
export async function hasPendingVoidRequest(
  tenantId: string, drawId: string, db: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<boolean> {
  const n = await db.approvalRequest.count({
    where: { tenantId, actionKey: 'lottery.void', targetId: drawId, status: { in: [...IN_FLIGHT] } },
  });
  return n > 0;
}
