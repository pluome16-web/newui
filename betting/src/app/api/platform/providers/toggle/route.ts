import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { setProviderEnabled, providerConsoleCard } from '@/lib/providerConsole';
import { validateToggle, isProviderDisableReason } from '@/lib/providerIntegrationSpec';
import { providerLabel } from '@/app/games/providers';

// 开 / 关一家供应商的连接(task-06)。
// 关闭必填四档原因(`DISABLE_REASONS`,与单款停用同一套);关闭成功会发一条运维告警(PRD R9)——
// 这是会停掉一家收入的动作,审计是事后查,告警是当场知道。告警与审计都在 `providerConsole.setProviderEnabled` 里。

const schema = z.object({
  provider: z.string().min(1),
  enabled: z.boolean(),
  disabledReason: z.string().nullable().optional(),
});

export async function POST(req: Request) {
  try {
    const { operator, isPlatform, tenantFilter } = await adminScope('providers.manage');
    if (!isPlatform) return jsonError('仅平台侧可管理游戏供应商接入', 403);
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const d = parsed.data;
    // 先在这里用同一份口径拦一次,把人话直接回给界面(写入口里还会再判一次,那是兜底)。
    const err = validateToggle({ enabled: d.enabled, disabledReason: d.disabledReason ?? null });
    if (err) return jsonError(err);
    const reason = isProviderDisableReason(d.disabledReason) ? d.disabledReason : null;
    await setProviderEnabled(d.provider, d.enabled, reason, operator.email, providerLabel(d.provider));
    // 回**整张卡**(视图 + 计数):前端原地换卡,缺 stats 会白屏(2026-09-04 实机撞到)。
    const card = await providerConsoleCard(d.provider, tenantFilter);
    return jsonOk({ provider: { ...card, name: providerLabel(d.provider) } });
  } catch (e) { return handleError(e); }
}
