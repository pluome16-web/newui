import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { getOperator, hasPermission } from '@/lib/adminSession';
import { writeAudit } from '@/lib/audit';
import { sendToTenantOperators, sendToTenantUsers, sendToSegment, listSegmentBatches, listForOperator, countUnreadForOperator, batchMetrics } from '@/lib/notifications';
import { batchStatus, ratio, NOT_CAUSAL_NOTE, READER_BIAS_NOTE } from '@/lib/broadcastAttribution';
import { SegmentSchema, describeSegment, segmentJson } from '@/lib/segmentSpec';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { normalizeUsername } from '@/lib/identitySpec';

// GET: the operator's inbox(「我的通知」页 + 外壳未读角标读它). Tenant operators receive platform notifications;
// platform operators have no inbox (they only send).
export async function GET(req: Request) {
  try {
    const op = await getOperator();
    if (!op) return jsonError('未登录', 401);
    if (op.tenantId === null) return jsonOk({ unread: 0, items: [] });
    // ?countOnly=1:只回未读条数(外壳顶栏 / 头像角标每 60 秒问一次,不取行)。
    // 口径与「我的通知」页里的 `unread` 是同一个函数(`countUnreadForOperator`),不另写查询。
    if (new URL(req.url).searchParams.get('countOnly')) {
      return jsonOk({ unread: await countUnreadForOperator(op.tenantId, op.id) });
    }
    // ?batches=1:群发批次历史 + 效果归因(2026-08-02)。
    // **金额是 BigInt(USD 分)** —— 必须经 `jsonOk` 的安全序列化出去;
    // 直接 JSON.stringify 含 BigInt 的对象会**整个接口 500**,而不是少一个字段。
    if (new URL(req.url).searchParams.get('batches')) {
      const batches = await listSegmentBatches(op.tenantId);
      // **一次算完当页这些批次**,不是每批一次查询(PRD 口径⑤′)。
      const metrics = await batchMetrics(op.tenantId, batches.map((b) => b.id));
      return jsonOk({
        batches: batches.map((b) => {
          const m = metrics.get(b.id);
          const st = batchStatus(b.createdAt);
          return {
            ...b,
            phase: st.phase,
            daysLeft: st.daysLeft,
            readUsers: m?.readUsers ?? 0,
            // 分母是 `matchedCount` **快照**:即使将来有人删了私信行,历史已读率也不会诡异地上升
            readRate: ratio(m?.readUsers ?? 0, b.matchedCount),
            recipientDepositUsers: m?.recipientDepositUsers ?? 0,
            recipientDepositCents: m?.recipientDepositCents ?? 0n,
            readerDepositUsers: m?.readerDepositUsers ?? 0,
            readerDepositCents: m?.readerDepositCents ?? 0n,
          };
        }),
        notes: { notCausal: NOT_CAUSAL_NOTE, readerBias: READER_BIAS_NOTE },
      });
    }
    const { items, unread } = await listForOperator(op.tenantId, op.id);
    return jsonOk({ unread, items });
  } catch (e) {
    return handleError(e);
  }
}

const platformSchema = z.object({
  scope: z.enum(['tenant', 'all']),
  tenantId: z.string().optional(),
  title: z.string().min(1).max(120),
  body: z.string().min(1).max(2000),
});
const tenantSchema = z.object({
  target: z.enum(['all', 'user', 'segment']),
  username: z.string().optional(),
  title: z.string().min(1).max(120),
  body: z.string().min(1).max(2000),
  // 按玩家维度圈人(target='segment'):维内 OR、维间 AND、留空=不限;全空=全体 ACTIVE(仍剔高风险)。
  // **维度清单由 `segmentSpec` 生成**,与营销活动的玩家条件字段同一份 —— 这里不许再写第二份枚举。
  segment: SegmentSchema.optional(),
  opRef: z.string().min(8).max(64).optional(), // 提交幂等锚(segment 必带,前端弹窗打开时生成一次)
});

// POST: send a 站内信. Platform operator -> tenant operators; tenant operator -> users.
export async function POST(req: Request) {
  try {
    const op = await getOperator();
    if (!op) return jsonError('未登录', 401);
    const raw = await req.json().catch(() => ({}));

    // Platform -> tenant(s) operators
    if (op.tenantId === null) {
      if (!hasPermission(op, 'tenants.manage')) return jsonError('无权限', 403);
      const parsed = platformSchema.safeParse(raw);
      if (!parsed.success) return jsonError('参数错误');
      const { scope, tenantId, title, body } = parsed.data;

      let tenantIds: string[];
      if (scope === 'all') {
        const ts = await prisma.tenant.findMany({ where: { status: 'ACTIVE' }, select: { id: true } });
        tenantIds = ts.map((t) => t.id);
      } else {
        if (!tenantId) return jsonError('请选择租户');
        const t = await prisma.tenant.findUnique({ where: { id: tenantId } });
        if (!t) return jsonError('租户不存在', 404);
        tenantIds = [tenantId];
      }
      for (const tid of tenantIds) {
        await sendToTenantOperators({ tenantId: tid, senderLabel: '平台', title, body });
      }
      await writeAudit({ tenantId: null, actorLabel: op.email, action: 'notification.send', targetType: 'notification', metadata: { scope, count: tenantIds.length } });
      return jsonOk({ sent: tenantIds.length });
    }

    // Tenant -> its users
    if (!hasPermission(op, 'notifications.manage')) return jsonError('无权限', 403);
    const parsed = tenantSchema.safeParse(raw);
    if (!parsed.success) return jsonError('参数错误');
    const { target, username, title, body } = parsed.data;

    if (target === 'segment') {
      if (!parsed.data.opRef) return jsonError('缺少提交幂等标识,请刷新后重试');
      const r = await sendToSegment({
        tenantId: op.tenantId, operatorId: op.id, senderLabel: op.email, title, body,
        opRef: parsed.data.opRef,
        segment: parsed.data.segment ?? {},
      });
      if (r.duplicated) return jsonOk({ duplicated: true, sent: 0 });
      await writeAudit({
        tenantId: op.tenantId, actorLabel: op.email, action: 'notification.segmentSend', targetType: 'notification',
        // 审计里存**人话条件**,不是原始 JSON —— 事后追责的人要一眼看懂发给了谁。
        metadata: {
          segment: segmentJson(parsed.data.segment ?? {}), conditions: describeSegment(parsed.data.segment ?? {}),
          matched: r.matched, opRef: parsed.data.opRef,
        },
      });
      return jsonOk({ sent: r.matched });
    }

    let targetUserId: string | undefined;
    if (target === 'user') {
      if (!username) return jsonError('请填写用户名');
      // 登录键小写(2026-08-29):运营在这里输的是玩家告诉他的写法(可能带大写),
      // 不规范化的话「查无此人」,而运营会以为自己抄错了账号。
      const u = await prisma.user.findUnique({ where: { tenantId_username: { tenantId: op.tenantId, username: normalizeUsername(username) } } });
      if (!u) return jsonError('用户不存在', 404);
      targetUserId = u.id;
    }
    await sendToTenantUsers({ tenantId: op.tenantId, senderLabel: op.email, title, body, targetUserId });
    await writeAudit({ tenantId: op.tenantId, actorLabel: op.email, action: 'notification.send', targetType: 'notification', metadata: { target, username: username ?? null } });
    return jsonOk({ sent: 1 });
  } catch (e) {
    return handleError(e);
  }
}
