import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { persistentRateLimit } from '@/lib/rateLimit';
import { normalizeTrackPath } from '@/lib/trackPaths';
import { HEARTBEAT_MINUTES } from '@/lib/analyticsArchive';
import { AnalyticsEvents } from '@/lib/analyticsEvents';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { currentVisitId } from '@/lib/visit';

// 玩家端行为 beacon 的**唯一**写入口(地基批 3)。
//
// ── 这个接口的四条硬约束,每条都对应一种真实的坏结局 ────────────────────────
// ① **仅登录玩家**。匿名不埋 —— 一来没有身份锚,埋了也进不了任何画像;
//    二来那等于对外开一个无鉴权的写库面,谁都能往事件表里灌行。
// ② **tenantId 只来自会话**,body 里就算带了也不看(多租户铁律)。
// ③ **type 白名单只收两型**。别的 type 一律拒 —— 否则前端可以伪造
//    `bonus.granted` 之类的事件行,把假事实混进事件流。
// ④ **path 先归一化再白名单**(`trackPaths.ts`),query 一律砍掉:
//    事件表只追加不删,PII 一旦写进去就收不回来了。
//
// 限流按**用户**而不是按 IP:同 IP 的多个玩家(网吧/NAT)不该互相挤掉配额,
// 而单个玩家刷接口正是要拦的那件事。

const schema = z.object({
  // 只收两型 —— 与 eventTypes 注册表里那五型的**前两型**对应(后三型是服务端埋的)
  type: z.enum(['page.viewed', 'session.heartbeat']),
  path: z.string().max(512).optional(),
}).strict();

export async function POST(req: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) return jsonError('未登录', 401);

    // 页面浏览 + 5 分钟心跳,正常玩家一分钟内不会超过 30 次
    const rl = await persistentRateLimit(`track:${user.id}`, 30, 60 * 1000);
    if (!rl.ok) return jsonError('上报过于频繁', 429);

    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');

    if (parsed.data.type === 'session.heartbeat') {
      // **心跳必须有时间闸**(2026-08-02 批 3 自审查):在线时长 = 心跳数 × 间隔,
      // 而心跳是玩家自己发的 —— 没有闸的话连发 12 次就是「在线 60 分钟」,实际 2 秒。
      // 这个数字将来要进画像、进分层、进活动圈人,**能被本人随手放大 30 倍的特征
      // 比没有这个特征更糟**:它看起来是事实,没人会怀疑。
      // 闸按**固定时间窗**去重(每个玩家每个心跳窗最多记一次),于是「心跳数 × 间隔」
      // 天然被真实时间钉住,再怎么刷也超不过实际经过的时间。
      // 正常客户端偶尔会有两跳落进同一窗口而被丢掉一跳 —— 宁可少算,与 beacon 的口径一致。
      const beat = await persistentRateLimit(`track:hb:${user.id}`, 1, HEARTBEAT_MINUTES * 60_000);
      if (!beat.ok) return jsonOk({ ok: false, reason: 'heartbeat-throttled' });
      await AnalyticsEvents.sessionHeartbeat(prisma, { tenantId: user.tenantId, userId: user.id, visitId: currentVisitId() });
      return jsonOk({ ok: true });
    }

    const path = normalizeTrackPath(parsed.data.path);
    // 白名单外**直接丢**且回 200:对玩家来说这不是错误,没必要在控制台里报红;
    // 但也**不降级成 `/other`** —— 那会把「新页面没登记」和真实行为混成一个桶。
    if (!path) return jsonOk({ ok: false, reason: 'path-not-tracked' });

    await AnalyticsEvents.pageViewed(prisma, { tenantId: user.tenantId, userId: user.id, path, visitId: currentVisitId() });
    return jsonOk({ ok: true });
  } catch (e) {
    return handleError(e);
  }
}
