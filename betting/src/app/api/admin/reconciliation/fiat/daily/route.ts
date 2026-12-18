import { adminScope } from '@/lib/adminScope';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { fiatAdapterOf } from '@/lib/fiatChannelAdapter';
import { fiatWindowOf } from '@/lib/fiatReconSpec';
import { resolveFiatDailyRange } from '@/lib/fiatDailySummarySpec';
import { fiatDailySummaryView } from '@/lib/fiatDailySummary';

/**
 * 「法币渠道对账」页 ·「日汇总」页签的读接口(T11c,战役「对账优化」,台账 D-560)。**只读**,读时聚合。
 *
 * `GET ?channel=<通道>&from=<通道日>&to=<通道日>`
 * - 通道只收已接入对账的法币通道(否则 400);
 * - 起止都不给 = 最近 14 个通道日(按通道日切算「今天」);只给一头 / 跨度超过 31 天 = 400;
 * - 租户只取会话(`tenantOnly: true`),不信传参;口径见 `fiatDailySummarySpec.ts`,取数见 `fiatDailySummary.ts`。
 */
export async function GET(req: Request) {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const sp = new URL(req.url).searchParams;
    const channel = sp.get('channel') ?? '';
    const adapter = fiatAdapterOf(channel);
    if (!adapter) return jsonError(`法币通道「${channel}」没有接入对账`);
    const range = resolveFiatDailyRange({ from: sp.get('from'), to: sp.get('to') }, fiatWindowOf(new Date(), adapter.dayCutOffsetMin));
    if (!range.ok) return jsonError(range.error);
    return jsonOk(await fiatDailySummaryView(operator.tenantId!, { adapter, from: range.from, to: range.to }));
  } catch (e) {
    return handleError(e);
  }
}
