import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { adminScope } from '@/lib/adminScope';
import { hasPermission, type OperatorWithRole } from '@/lib/adminSession';
import { writeAudit, writePendingApprovalAudit } from '@/lib/audit';
import {
  enterDraw, reviewDraw, rejectDraw, voidDraw, previewSettlement, closeDrawNow, publishDraw, rescheduleDraw,
} from '@/lib/lottery';
// 封盘后作废的四步接通用审批引擎(T15)。**这一层不再有任何「谁能点」的判定** ——
// 撤回只有本人、驳回不含提交人、不许自批 / 过期 / 执行前重核,全在引擎里。
import { requestDrawVoid, withdrawDrawVoid, rejectDrawVoid, approveDrawVoid } from '@/lib/lotteryVoidApproval';
import { setDrawPlaysLocked } from '@/lib/lotteryConfigStore';
import { gateLotteryPlaysRelax, relaxGateOpen, type PlaysRelaxSave } from '@/lib/relaxGate';
import { diffLotteryPlays, type LotteryRelaxScope } from '@/lib/lotteryRelaxSpec';
import { relaxSummaryText } from '@/lib/controlRelaxSpec';
import { summarizeChanges } from '@/lib/configAudit';
import { tenantById } from '@/lib/tenant';
import { VOID_REASON_MAX } from '@/lib/lotteryDrawActions';
import { playsSchema, isDrawDate, type PlayConfig, type PlaysInput } from '@/lib/lotteryConfig';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 单期动作:GET 结算预览(审核人可看);POST action 见下面的枚举。
// 分权:enter=lottery.enter,review/reject/voidReject/voidConfirm=lottery.review,其余=lottery.manage。
//
// 封盘后作废是**审批引擎里的一个动作**(T15,PRD 2026-09-18-funds-entry-and-internal-control §3.5;
// 勘误:原写「两步,历史全在审计里,不另建申请表」—— 申请现在就是一张 `lottery.void` 审批单):
// `voidRequest`(manage 发起,写原因,固定开启所以一定转审批)→ `voidConfirm`(**另一名** review 批准并执行);
// 中途可 `voidWithdraw`(提交人本人撤回)或 `voidReject`(review 驳回,**不含提交人自己**)。
// 发起 / 撤回 / 驳回三步各写一条六合彩侧审计(「谁发起的、被谁驳回过」按期次查得到);
// **作废本身那条 `lottery.void` 业务审计由服务层在退款抢占事务里写**(T15),路由不许再写一条 ——
// 事务外写的那条在「退款已提交、审计没落下」的窗口里会丢。
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('lottery.review', { tenantOnly: true });
    const preview = await previewSettlement(operator.tenantId!, params.id);
    return jsonOk(preview);
  } catch (e) {
    return handleError(e);
  }
}

const schema = z.object({
  action: z.enum([
    'enter', 'review', 'reject', 'void', 'setOdds', 'close', 'publish', 'reschedule',
    'voidRequest', 'voidWithdraw', 'voidReject', 'voidConfirm',
  ]),
  // 作废原因:**所有档位的作废都要填**(D-171),原样发给本期所有下过注的玩家。
  reason: z.string().max(VOID_REASON_MAX).optional(),
  normals: z.array(z.number().int().min(1).max(49)).optional(),
  special: z.number().int().min(1).max(49).optional(),
  // 本期赔率:引用唯一那份玩法配置校验,不在这里手写(手写那份漏过 maxOptionCents,盘点 #1)。
  plays: playsSchema.optional(),
  // 修改期次(PRD 2026-09-24):字段不带 = 不改;`openAt: null` = 清空开盘时间。
  // 时刻是 UTC ISO 串(后台 `TenantDateTimePicker` 已按租户时区换好),开奖日期是香港日历日字符串。
  // 哪个状态能改哪几项由服务层按纯层表判,这里只管格式。
  issue: z.string().max(200).optional(),
  drawDate: z.string().refine(isDrawDate, '开奖日期应为 YYYY-MM-DD').optional(),
  closeAt: z.string().datetime({ offset: true }).optional(),
  openAt: z.string().datetime({ offset: true }).nullable().optional(),
});

interface DrawPlaysSaveResult {
  applied: string[];
  pendingApproval: { id: string; requiredCount: number; approverHint: string; items: { path: string; label: string; from: string; to: string }[] } | null;
  /** 改前改后 + `weakened` 一族。`deferAudit` 时由调用方并进它自己那条审计(见 publish 分支)。 */
  auditMeta: Record<string, unknown>;
}

/**
 * 保存本期赔率,带「放松管控」闸(T13c)。`setOdds` 与 `publish` 两条路径共用 ——
 * 各写一遍的形态是「改赔率要审批、而『确认赔率并开盘』那一下不用」,而后者才是赔率真正生效的时刻。
 *
 * 全部在**期次行的锁内**:读本期快照 → 判放松 → 把放松项还原成改前值 → 锁内建单 → 写。
 * 审计带改前改后(原来 `lottery.setDrawOdds` 连 metadata 都没有)。
 */
async function saveDrawPlaysGated(
  tid: string,
  operator: OperatorWithRole,
  drawId: string,
  plays: PlaysInput,
  auditAction: string,
  /**
   * `true` = **不自己写成功审计**,把改前改后交给调用方。
   *
   * `publish` 带赔率时走这一档:开盘本来就要写一条 `lottery.publish`,这里再写一条同名的
   * 会让「三次开盘 = 三条审计」变成六条(既有 E2E 当场抓到过)。改赔率与开盘是**同一次请求里的两件事**,
   * 合成一条审计说得清:动作名是 `lottery.publish`,metadata 里带着这次一并落库的赔率差异。
   */
  deferAudit = false,
): Promise<DrawPlaysSaveResult> {
  const gateOpen = relaxGateOpen((await tenantById(tid))?.config);
  let gated: PlaysRelaxSave | null = null;
  let scope: LotteryRelaxScope = { kind: 'draw', drawId, issue: drawId };
  let before: Record<string, PlayConfig> = {};
  let after: Record<string, PlayConfig> = {};
  await setDrawPlaysLocked(tid, drawId, plays, async (ctx) => {
    scope = { kind: 'draw', drawId, issue: ctx.issue };
    before = ctx.before;
    gated = await gateLotteryPlaysRelax({
      tenantId: tid, operator, before, next: ctx.next as unknown as Record<string, PlayConfig>, scope, gateOpen,
    });
    after = gated.plays;
    return gated.plays as unknown as PlaysInput;
  });
  const g = gated as PlaysRelaxSave | null;
  const weakened = g?.weakenedApplied ?? [];
  const changes = diffLotteryPlays(before, after, scope, weakened);
  const auditMeta: Record<string, unknown> = {
    issue: scope.kind === 'draw' ? scope.issue : null,
    summary: summarizeChanges(changes),
    changes,
    ...(weakened.length > 0
      ? { weakened: true, weakenedPaths: weakened.map((w) => w.path), weakenedLabels: weakened.map((w) => w.label) }
      : {}),
  };
  if (!deferAudit) {
    await writeAudit({ tenantId: tid, actorLabel: operator.email, action: auditAction, targetId: drawId, metadata: auditMeta as Prisma.InputJsonObject });
  }
  if (g?.submitted) {
    await writePendingApprovalAudit({
      tenantId: tid, actorLabel: operator.email, action: auditAction,
      targetType: 'lotteryDraw', targetId: drawId,
      approvalId: g.submitted.id, requiredCount: g.submitted.requiredCount,
      metadata: { weakened: true, weakenedPaths: g.pending.map((i) => i.path), summary: relaxSummaryText(g.pending) },
    });
  }
  return {
    applied: changes.map((c) => c.path),
    pendingApproval: g?.submitted
      ? {
          id: g.submitted.id,
          requiredCount: g.submitted.requiredCount,
          approverHint: g.submitted.approverHint,
          items: g.pending.map((i) => ({ path: i.path, label: i.label, from: i.from, to: i.to })),
        }
      : null,
    auditMeta,
  };
}

export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    // 先按最弱权限拿到 operator,再按 action 校验具体权限。
    const { operator } = await adminScope(undefined, { tenantOnly: true });
    const tid = operator.tenantId!;
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const { action, normals, special, plays, reason } = parsed.data;
    const need = action === 'enter' ? 'lottery.enter'
      : action === 'review' || action === 'reject' || action === 'voidReject' || action === 'voidConfirm' ? 'lottery.review'
        : 'lottery.manage';
    if (!hasPermission(operator, need)) return jsonError('无权限', 403);

    if (action === 'close') {
      await closeDrawNow(tid, params.id);
      await writeAudit({ tenantId: tid, actorLabel: operator.email, action: 'lottery.close', targetId: params.id });
      return jsonOk({ ok: true });
    }
    // 修改期次:官方延期 / 排错。已封盘期带截止时间 = 重开投注(PO 定 C2)。审计由服务层在同一事务里写。
    if (action === 'reschedule') {
      const d = parsed.data;
      const r = await rescheduleDraw(tid, params.id, {
        issue: d.issue,
        drawDate: d.drawDate,
        closeAt: d.closeAt ? new Date(d.closeAt) : undefined,
        openAt: d.openAt === undefined ? undefined : d.openAt === null ? null : new Date(d.openAt),
      }, operator.email);
      return jsonOk(r);
    }
    if (action === 'setOdds') {
      if (!plays) return jsonError('缺少赔率');
      const g = await saveDrawPlaysGated(tid, operator, params.id, plays, 'lottery.setDrawOdds');
      return jsonOk({ ok: true, applied: g.applied, pendingApproval: g.pendingApproval });
    }
    // 确认赔率并开盘:可同时提交本期赔率(运营在编辑器里改完直接开盘)。
    //
    // **同时带「发布」与「调高赔率」时:发布立即生效(按原赔率开售),调高的赔率进审批**(PRD §3.3 原文)。
    // 顺序因此是「先落赔率(放松项已被还原成原值)→ 再开盘」;押走发布的形态会让一期该开的盘开不了,
    // 而放行赔率的形态会让敞口在没人批准的情况下放大 —— 两边都不对,所以这两步刻意分开。
    if (action === 'publish') {
      const g = plays ? await saveDrawPlaysGated(tid, operator, params.id, plays, 'lottery.publish', true) : null;
      const r = await publishDraw(tid, params.id, operator.id);
      // **一次开盘只留一条 `lottery.publish`**:带赔率时把这次一并落库的改前改后并进同一条
      //(各写一条同名审计的话,「三次开盘 = 三条审计」会变成六条 —— 既有 E2E 当场抓到过)。
      await writeAudit({
        tenantId: tid, actorLabel: operator.email, action: 'lottery.publish', targetId: params.id,
        metadata: { status: r.status, ...(g?.auditMeta ?? {}) } as Prisma.InputJsonObject,
      });
      return jsonOk({ ...r, applied: g?.applied ?? [], pendingApproval: g?.pendingApproval ?? null });
    }

    if (action === 'enter') {
      if (!normals || special == null) return jsonError('请录入 6 正码 + 特码');
      await enterDraw(tid, operator.id, params.id, { normals, special });
      await writeAudit({ tenantId: tid, actorLabel: operator.email, action: 'lottery.enter', targetId: params.id, metadata: { normals, special } });
      return jsonOk({ ok: true });
    }
    // 审核通过**不在这条请求里结算**(T03,PRD §3.5 A5):达标只把期次置「结算中」,
    // 派彩由 `lottery-tick` 续跑(通常一分钟内)。所以审计留痕记的是 `settling`,
    // 不是 `settled` —— 字段一起改名,免得事后翻审计的人把「结算中」读成「已结算」。
    if (action === 'review') {
      const r = await reviewDraw(tid, operator.id, params.id);
      await writeAudit({ tenantId: tid, actorLabel: operator.email, action: 'lottery.review', targetId: params.id, metadata: { approvals: r.approvals, settling: r.settling } });
      return jsonOk(r);
    }
    if (action === 'reject') {
      await rejectDraw(tid, operator.id, params.id);
      await writeAudit({ tenantId: tid, actorLabel: operator.email, action: 'lottery.reject', targetId: params.id });
      return jsonOk({ ok: true });
    }
    // ── 封盘后作废:发起 / 撤回 / 驳回 / 批准(T15 起全部经通用审批引擎)────────
    const actor = { id: operator.id, label: operator.email };
    if (action === 'voidRequest') {
      const r = await requestDrawVoid({ tenantId: tid, operator: actor, drawId: params.id, reason: reason ?? '' });
      await writeAudit({
        tenantId: tid, actorLabel: operator.email, action: 'lottery.void.request', targetId: params.id,
        metadata: { issue: r.issue, reason: r.reason, requestedBy: operator.id, approvalId: r.approval.id, requiredCount: r.approval.requiredCount },
      });
      // 「等谁批」原样带回给运营(T14 的 `approverHint`)—— 只说「已提交」的话,
      // 他下一步只能挨个问同事谁有审核权,而那正是他在等的那件事。
      return jsonOk({ ok: true, pending: true, approvalId: r.approval.id, requiredCount: r.approval.requiredCount, approverHint: r.approval.approverHint });
    }
    if (action === 'voidWithdraw') {
      const r = await withdrawDrawVoid({ tenantId: tid, operator: actor, drawId: params.id });
      await writeAudit({ tenantId: tid, actorLabel: operator.email, action: 'lottery.void.withdraw', targetId: params.id, metadata: { issue: r.issue } });
      return jsonOk({ ok: true });
    }
    if (action === 'voidReject') {
      const r = await rejectDrawVoid({ tenantId: tid, operator: actor, drawId: params.id, reason });
      await writeAudit({
        tenantId: tid, actorLabel: operator.email, action: 'lottery.void.reject', targetId: params.id,
        metadata: { issue: r.issue, requestedBy: r.requestedBy, rejectedBy: operator.id },
      });
      return jsonOk({ ok: true });
    }
    if (action === 'voidConfirm') {
      // 批准走引擎:达标才执行。**人数配得比 1 高时这一下可能只是记一票**,
      // 所以把引擎的三态(还差几人 / 已执行 / 执行失败)原样带回页面 —— 只说「已作废」是说假话。
      // 「如果照常结算,庄家本期盈亏」与退款人数由服务层写进 `lottery.void` 审计(在退款抢占事务里)。
      const r = await approveDrawVoid({ tenantId: tid, operator: actor, drawId: params.id });
      return jsonOk(r);
    }
    // void:草稿 / 待开盘 / 投注中的单人作废(原因同样必填,D-171)。
    // 审计由 `voidDraw` 在退款抢占事务里写 —— 两档共用那一条,路由不再自己写。
    const r = await voidDraw(tid, params.id, { reason: reason ?? '', actorLabel: operator.email });
    return jsonOk(r);
  } catch (e) {
    return handleError(e);
  }
}
