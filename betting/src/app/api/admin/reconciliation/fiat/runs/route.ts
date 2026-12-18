import { adminScope } from '@/lib/adminScope';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { fiatAdapterOf } from '@/lib/fiatChannelAdapter';
import { tenantDayStr } from '@/lib/reconEvidenceSpec';
import { isFiatRunDimension, resolveFiatRunsRange, FIAT_RUN_DIMENSIONS } from '@/lib/fiatReconRunsViewSpec';
import { fiatReconRunsView } from '@/lib/fiatReconRunsView';

/**
 * 「法币渠道对账」页 · 逐笔复核 / 余额粗核 / 费率核对三个页签共用的读接口(T11b,战役「对账优化」,台账 D-550 第 1 条)。**只读**。
 *
 * `GET ?dimension=D05|D06|D21&channel=<通道>&from=<窗口日>&to=<窗口日>`
 * - 维度只收这三个前缀(白名单之外 400,不拿任意维度串去库里查);通道只收已接入对账的法币通道(否则 400);
 * - 起止都不给 = 最近 30 个窗口日(按通道日切算「今天」);只给一头 / 跨度超过 62 天 = 400;
 * - 租户只取会话(`tenantOnly: true`),不信传参;数据只读现成表,判定不在这里重做(见 `fiatReconRunsView.ts`)。
 */
export async function GET(req: Request) {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const sp = new URL(req.url).searchParams;
    const dimension = sp.get('dimension');
    if (!isFiatRunDimension(dimension)) return jsonError(`维度只能是 ${FIAT_RUN_DIMENSIONS.join(' / ')}`);
    const channel = sp.get('channel') ?? '';
    const adapter = fiatAdapterOf(channel);
    if (!adapter) return jsonError(`法币通道「${channel}」没有接入对账`);
    const range = resolveFiatRunsRange({ from: sp.get('from'), to: sp.get('to') }, tenantDayStr(new Date(), adapter.dayCutOffsetMin));
    if (!range.ok) return jsonError(range.error);
    return jsonOk(await fiatReconRunsView(operator.tenantId!, { dimension, adapter, from: range.from, to: range.to }));
  } catch (e) {
    return handleError(e);
  }
}
