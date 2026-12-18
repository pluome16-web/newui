import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { listRiskFlags } from '@/lib/adminRiskList';
import { hasPermission } from '@/lib/adminSession';
import { sendToTenantUsers } from '@/lib/notifications';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { DomainError } from '@/lib/domainError';

/**
 * 「这条告警已经被处理过了」(2026-09-18 T05,盘点 #17)。
 * 原来处理那一步是无条件 `update`:已处理的告警还能再处理一次、把上一位的结论整段覆盖掉,
 * 两个人同时点也两个都「成功」(后写的赢)。现在改成**只对「待处理」生效的条件更新**,
 * 改到 0 行就是别人先处理了 —— 用 409(与本仓库「已存在 / 已被占用」一类冲突同一个码)。
 * 继承 `DomainError`:裸 `Error` 会被当成 500 + 一句与事实无关的「服务器错误」。
 */
class RiskFlagAlreadyResolvedError extends DomainError {
  constructor() {
    super('该告警已被处理 —— 可能是别人刚处理过,刷新列表可看到处置结论', 409);
  }
}

export async function GET(req: Request) {
  try {
    // 风控告警是租户自己的运营数据(谁被判高风险、谁被冻结),平台账号调用被拒(T43,决定 8:租户专属)。
    const { tenantFilter } = await adminScope('risk.view', { tenantOnly: true });
    // 读侧实现在 `@/lib/adminRiskList`(2026-08-27 搬出去)—— 两侧页面要服务端直出首屏,
    // 而服务端组件不能 HTTP 调自己的接口。这里只剩「解析参数」。
    // 分页参数原样透传给读侧(2026-09-18 T03),解析口径只在读侧那一处。
    const sp = new URL(req.url).searchParams;
    const data = await listRiskFlags({ tenantFilter, status: sp.get('status'), page: sp.get('page'), pageSize: sp.get('pageSize') });
    return jsonOk(data);
  } catch (e) {
    return handleError(e);
  }
}

const schema = z.object({
  id: z.string(),
  action: z.enum(['resolve', 'ban', 'unban', 'notify']).default('resolve'),
  // **处置结论必填**(2026-08-12 盘点查出:此前 optional,连填都不要求)。
  // 与「驳回提现原因必填」「调整余额原因必填」「冲正原因必填」同一条判据 ——
  // 一条告警被标成「已处理」而没人说清处理了什么,等于把线索抹掉。
  resolution: z.string().max(500).optional(),
  message: z.string().min(1).max(500).optional(),
});

// In-place disposition of a risk flag + its user. Each action re-checks its own
// permission so an operator only sees/does what they're allowed. Tenant-only (T43).
export async function POST(req: Request) {
  try {
    const { operator: admin } = await adminScope('risk.view', { tenantOnly: true });
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const { id, action, resolution, message } = parsed.data;

    const flag = await prisma.riskFlag.findUnique({ where: { id } });
    if (!flag) return jsonError('风控标记不存在', 404);
    // 租户操作员只能处理本租户的标记。原来这里还有一条「平台操作员可处理任意租户的标记」的放行,
    // 随租户专属一并去掉(T43,决定 8):平台账号在 `adminScope` 那一步就已被拒,走不到这里。
    if (flag.tenantId !== admin.tenantId) return jsonError('无权操作', 403);

    if (action === 'resolve') {
      if (!hasPermission(admin, 'risk.resolve')) return jsonError('无权限', 403);
      if (!(resolution ?? '').trim()) return jsonError('请填写处置结论 —— 标记「已处理」而不说明处理了什么,等于把线索抹掉', 400);
      // **条件更新,状态必须还是「待处理」**:已处理的不许再处理(否则上一位的结论被覆盖),
      // 两个人同时点也只有一个改得到那一行。先读的那次 `flag.status` 只是快照,判定以这一句为准。
      const claimed = await prisma.riskFlag.updateMany({
        where: { id: flag.id, tenantId: flag.tenantId, status: 'OPEN' },
        data: { status: 'RESOLVED', resolvedById: admin.id, resolvedAt: new Date(), resolution: resolution ?? null },
      });
      if (claimed.count === 0) throw new RiskFlagAlreadyResolvedError();
      await writeAudit({ tenantId: flag.tenantId, actorLabel: admin.email, action: 'risk.resolve', targetType: 'riskFlag', targetId: flag.id, metadata: { resolution: resolution ?? '' } });
      return jsonOk({ status: 'RESOLVED' });
    }

    if (action === 'ban' || action === 'unban') {
      if (!hasPermission(admin, 'users.manage')) return jsonError('无权限', 403);
      const status = action === 'ban' ? 'SUSPENDED' : 'ACTIVE';
      const res = await prisma.user.updateMany({ where: { id: flag.userId, tenantId: flag.tenantId }, data: { status } });
      if (res.count === 0) return jsonError('用户不存在', 404);
      await writeAudit({ tenantId: flag.tenantId, actorLabel: admin.email, action: `user.${action}`, targetType: 'user', targetId: flag.userId, metadata: { via: 'risk', flagId: flag.id } });
      return jsonOk({ userStatus: status });
    }

    if (action === 'notify') {
      if (!hasPermission(admin, 'notifications.manage')) return jsonError('无权限', 403);
      if (!message) return jsonError('请填写提醒内容');
      await sendToTenantUsers({ tenantId: flag.tenantId, senderLabel: '风控', title: '风控提醒', body: message, targetUserId: flag.userId });
      await writeAudit({ tenantId: flag.tenantId, actorLabel: admin.email, action: 'risk.notify', targetType: 'user', targetId: flag.userId, metadata: { flagId: flag.id } });
      return jsonOk({ sent: true });
    }

    return jsonError('未知操作');
  } catch (e) {
    return handleError(e);
  }
}
