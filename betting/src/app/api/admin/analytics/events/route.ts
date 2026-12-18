import { adminScope } from '@/lib/adminScope';
import { listEvents } from '@/lib/analyticsQuery';
import { checkWindow, DEFAULT_WINDOW_DAYS } from '@/lib/analyticsSpec';
import { EVENT_TYPES, type EventType } from '@/lib/eventTypes';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 事件明细流。
//
// ── 口径⑤:平台侧拿不到这个接口 ────────────────────────────────────────────
// 玩家逐条行为是租户的商业数据 + 玩家隐私,平台方没有读它的业务理由
// (与 LLM 密钥、调用留痕同一口径)。落地方式是 `adminScope(..., { tenantOnly: true })`
// —— 复用既有闸,不新造一套判断。平台操作员在这里直接 FORBIDDEN。

export async function GET(req: Request) {
  try {
    const { operator } = await adminScope('analytics.view', { tenantOnly: true });
    const params = new URL(req.url).searchParams;

    const w = checkWindow(Number(params.get('days') ?? DEFAULT_WINDOW_DAYS));
    if (!w.ok) return jsonError(w.reason);

    // 类型筛选:**只认注册表里的 type**。不认的直接丢掉而不是原样塞进 where ——
    // 后者等于让调用方决定查什么(虽然仍受租户作用域约束,但没必要开这个口)。
    const raw = params.getAll('type').filter((t) => t in EVENT_TYPES) as EventType[];

    const result = await listEvents({
      tenantId: operator.tenantId!,
      days: w.days,
      username: params.get('username') ?? undefined,
      types: raw.length > 0 ? raw : undefined,
      skip: Number(params.get('skip') ?? 0) || 0,
      take: Number(params.get('take') ?? 20) || 20,
    });
    return jsonOk({ days: w.days, ...result });
  } catch (e) {
    return handleError(e);
  }
}
