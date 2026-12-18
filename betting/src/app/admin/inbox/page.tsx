import { pageGuard } from '@/lib/adminSession';
import { listForOperator } from '@/lib/notifications';
import { OperatorInbox } from './OperatorInbox';

// 「我的通知」:发给当前操作员自己的通知(账号安全提醒 · 审批结果 · 风控与通道提醒 · 平台通知)。
// **只属于租户后台**(平台操作员没有收件箱),**不挂任何权限键** —— 每个能登进租户后台的人都有自己的收件箱。
// ⚠️ 别顺手给它加 `notifications.manage`:那是「发站内信 / 公告」的权限,收件人不一定有 ——
// 锁号提醒发给被锁本人与有 `operators.manage` 的管理员,后者常常没有发信权限,
// 一挂上就是「有提醒、有红点、点进去被弹回」(TW3 走查 #13;`test/adminInboxAdmission.test.ts` 行为钉着)。
//
// 首屏直出:与接口 `GET /api/admin/notifications` 同一个读侧函数 `listForOperator`(未读数也是同一个口径),
// 客户端用它播种、挂载时不再拉一次(`test/adminFirstPaint.test.ts` 钉着新加的后台页要直出)。
export default async function TenantInboxPage() {
  const op = await pageGuard(undefined, { side: 'tenant' });
  // `side: 'tenant'` 已保证不是平台操作员;这里的空分支只是让类型收窄(平台操作员没有收件箱)。
  const first = op.tenantId ? await listForOperator(op.tenantId, op.id) : { items: [], unread: 0 };
  return (
    <OperatorInbox
      initial={{
        // 与接口响应同形(JSON 里的 Date 就是 ISO 字符串);只传展示用得到的字段。
        items: first.items.map((n) => ({
          id: n.id, title: n.title, body: n.body, senderType: n.senderType, senderLabel: n.senderLabel,
          createdAt: n.createdAt.toISOString(), read: n.read,
        })),
        unread: first.unread,
      }}
    />
  );
}
