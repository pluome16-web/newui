import { adminScope } from '@/lib/adminScope';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { reportTzOf } from '@/lib/reportTz';
import { tenantDayStr } from '@/lib/reconEvidenceSpec';
import { resolveRunsRange } from '@/lib/reconRunsViewSpec';
import { isCryptoRunDimension, isCryptoRunNetwork, CRYPTO_RUN_DIMENSIONS } from '@/lib/cryptoReconRunsViewSpec';
import { cryptoReconRunsView } from '@/lib/cryptoReconRunsView';

/**
 * 「加密渠道对账」页 · 充值 / 提现 / 归集 / 地址余额与冻结四个页签共用的读接口(T9a,战役「对账优化」,台账 D-569 第 6 条)。**只读**。
 *
 * `GET ?dimension=D01|D02|D03|D04&network=<链>&from=<窗口日>&to=<窗口日>`
 * - 维度只收这四个前缀、网络只收链注册表里的(白名单之外 400,不拿任意串去库里查);
 * - 起止都不给 = 最近 30 个窗口日(按**租户日界**算「今天」—— 加密判定的窗口就是按租户时区切的);只给一头 / 跨度超过 62 天 = 400;
 * - 租户只取会话(`tenantOnly: true`),不信传参;数据只读现成表,判定不在这里重做(见 `cryptoReconRunsView.ts`)。
 */
export async function GET(req: Request) {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const tenantId = operator.tenantId!;
    const sp = new URL(req.url).searchParams;
    const dimension = sp.get('dimension');
    if (!isCryptoRunDimension(dimension)) return jsonError(`维度只能是 ${CRYPTO_RUN_DIMENSIONS.join(' / ')}`);
    const network = sp.get('network') ?? '';
    if (!isCryptoRunNetwork(network)) return jsonError(`没有「${network}」这条链`);
    const tzOffsetMin = await reportTzOf(tenantId);
    const range = resolveRunsRange({ from: sp.get('from'), to: sp.get('to') }, tenantDayStr(new Date(), tzOffsetMin));
    if (!range.ok) return jsonError(range.error);
    return jsonOk(await cryptoReconRunsView(tenantId, { dimension, network, from: range.from, to: range.to, tzOffsetMin }));
  } catch (e) {
    return handleError(e);
  }
}
