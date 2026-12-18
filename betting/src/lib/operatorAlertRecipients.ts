import 'server-only';
import { prisma } from './prisma';
import { sendToOperator } from './notifications';
import { OPERATOR_ALERT_PERMISSION, alertRecipientIds, pickHolders } from './operatorSecuritySpec';

/**
 * 操作员账号安全通知的**收件人解析**(只解析、不发送)。锁号(①)与陌生设备提醒(②)共用,
 * 口径只有这一份:**本人 + 同租户持「管理操作员」权限的其余在职操作员**,去重。
 *
 * ── 三条不能丢的性质 ───────────────────────────────────────────────────────
 * · **必须带 `tenantId`**:换个租户的管理员不该收到别家的账号被锁 —— 这条查询是隔离面,
 *   `tenantScopeGuard` 也扫它;租户来源是**被通知的那个操作员自己的租户**(调用方传进来),
 *   不是请求参数。
 * · **只取在职**:停用的账号不该再收消息(它登不进来,消息只会攒在收件箱里)。
 * · **本人不要求持权限、不要求在职**:被锁的号本人必须知道(与「持权限者」是两个来源,
 *   在 `alertRecipientIds` 里合并去重)。
 *
 * 「谁持有权限」的判定在纯层 `pickHolders`(与 `approvals.holds` 同一句:超管列 || 角色含该键),
 * 这里只负责把「本租户、在职」两道闸落在查询上。
 */
export async function operatorAlertRecipients(args: { tenantId: string; selfId: string }): Promise<string[]> {
  const ops = await prisma.operator.findMany({
    where: { tenantId: args.tenantId, status: 'ACTIVE' },
    select: { id: true, isSuper: true, role: { select: { permissions: true } } },
  });
  const holders = pickHolders(
    ops.map((o) => ({ id: o.id, isSuper: o.isSuper, perms: o.role?.permissions ?? [] })),
    OPERATOR_ALERT_PERMISSION,
  );
  return alertRecipientIds(args.selfId, holders);
}

/**
 * 逐人发站内信(`sendToOperator`,只有收件人自己的收件箱看得到)。**返回实际送达几人。**
 * 逐人 try/catch:一个人发不出去不许连累其余的人,也不许让登录 / 重置的响应失败 ——
 * 但失败要在服务端日志留一行(静默失败是最坏形态)。
 */
export async function sendOperatorNotice(args: {
  tenantId: string; recipientIds: string[]; senderLabel: string; title: string; body: string; what: string;
}): Promise<number> {
  let delivered = 0;
  for (const operatorId of args.recipientIds) {
    try {
      await sendToOperator({
        tenantId: args.tenantId, operatorId, senderLabel: args.senderLabel, title: args.title, body: args.body,
      });
      delivered += 1;
    } catch (e) {
      console.error(`[operatorSecurity] 通知发送失败(${args.what})`, { tenantId: args.tenantId, operatorId, error: e });
    }
  }
  return delivered;
}
