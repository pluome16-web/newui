import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { sendOperatorNotice } from '@/lib/operatorAlertRecipients';
import { RESET_NOT_ENABLED, resetNotice, resetTwoFactorVerdict } from '@/lib/operatorSecuritySpec';

// **替人重置两步验证**(T36,PRD `2026-09-20-operator-account-security` §3.4)。
//
// 为什么要有它:操作员丢了验证器,此前没有任何人能替他重置 —— 操作员之间能替人改密码,
// 不能重置 2FA;`2fa/disable` 又要动态码(丢了验证器的人给不出)。而 ③ 上线后超管必须绑 2FA、
// 且不许自己关,「另一位管理员替他重置」就成了唯一的出口。
//
// **闸与 `operators/[id]` PATCH 是同一份**:同组织 · 非超管不能动超管 · 不能重置自己 ——
// 三道闸住在纯层 `operatorManageVerdict`,两条路由共用(各写一遍的形态是某条路由悄悄放宽)。
// 权限沿用替人改密码的那一把 `operators.manage`,不新增权限。
//
// **不进审批闸**(PO 选):替人改密码同样等于接管账号、今天同样不进闸,只给 2FA 加闸不自洽。
// **重置不是绕过强制的通道**:被重置的超管下次登录仍会被 `AdminRootLayout` 强制重新绑定。
//
// 事务内:清空三列 · 删除该操作员**全部**会话 · 写审计(与业务同生同死);
// 事务外:通知被重置的本人(租户侧;平台操作员只有审计 —— 通知表要求租户非空,PRD §10)。
export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('operators.manage');
    const target = await prisma.operator.findUnique({ where: { id: params.id } });
    if (!target) return jsonError('操作员不存在', 404);

    let body: unknown = null;
    try { body = await req.json(); } catch { /* 没带请求体 = 没填原因,交给判定去拒 */ }
    const reason = body && typeof body === 'object' ? (body as { reason?: unknown }).reason : undefined;

    const verdict = resetTwoFactorVerdict({ actor: operator, target, reason });
    // 「该账号没开 2FA」是提示,不是错误操作:明确告诉运营原因,**不写审计**(没有发生任何变化)。
    if (!verdict.ok) return jsonError(verdict.message, verdict.status);

    const reset = await prisma.$transaction(async (tx) => {
      // 条件更新兜住并发:两个人同时点重置,只有先到的那个把「开着」翻成「关着」,后到的 count 为 0。
      const r = await tx.operator.updateMany({
        where: { id: target.id, tenantId: target.tenantId, twoFactorEnabled: true },
        data: { twoFactorEnabled: false, twoFactorSecret: null, lastTotpStep: null },
      });
      if (r.count === 0) return false;
      // 与改密码、停用同处理:旧会话全部作废(拿着旧会话的人,正是要被挡在门外的那个)。
      await tx.operatorSession.deleteMany({ where: { operatorId: target.id } });
      await writeAudit({
        tx,
        tenantId: operator.tenantId,
        actorLabel: operator.email,
        action: 'operator.2fa_reset',
        targetType: 'operator',
        targetId: target.id,
        metadata: { reason: verdict.reason, email: target.email, wasSuper: target.isSuper },
      });
      return true;
    });
    if (!reset) return jsonError(RESET_NOT_ENABLED, 400);

    // 事务外、尽力而为:通知发不出去不撤销已经生效的重置,但要留一行日志。
    if (target.tenantId !== null) {
      await sendOperatorNotice({
        tenantId: target.tenantId,
        recipientIds: [target.id],
        senderLabel: '账号安全',
        what: '重置两步验证',
        ...resetNotice({ actorEmail: operator.email, reason: verdict.reason, wasSuper: target.isSuper }),
      });
    }
    return jsonOk({ reset: true });
  } catch (e) {
    return handleError(e);
  }
}
