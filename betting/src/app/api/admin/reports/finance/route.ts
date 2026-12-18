import { adminScope } from '@/lib/adminScope';
import {
  fundBridge, fundFlow, playerValue, retentionCohorts, campaignRoi, loyaltyCost, acquisitionChannels,
} from '@/lib/tenantReports';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 租户经营财务报表(只读,tenant 作用域)。view: bridge 资金毛利桥 · flow 资金流转化。
// 权限 reports.view + tenantOnly(平台操作员不经营单一租户财务,收敛到本租户)。
export async function GET(req: Request) {
  try {
    const { operator } = await adminScope('reports.view', { tenantOnly: true });
    const tid = operator.tenantId!;
    const { searchParams } = new URL(req.url);
    const view = searchParams.get('view') ?? 'bridge';
    // **服务端自己夹**(2026-08-03 渠道报表审查发现④):前端 Segmented 只给 7/30/90,
    // 但那挡不住手改地址栏。原来这里是裸 `Number(...)`,非法值会变成 NaN 一路往下传;
    // `sinceOf` 虽然也夹到 [1,365],但那是**另一个函数的实现细节** —— 依赖它等于
    // 把这道闸寄存在别人身上,那个函数改了这里就破了。**六个视图一起夹,数同类。**
    const days = Math.max(1, Math.min(90, Math.floor(Number(searchParams.get('range')) || 30)));

    switch (view) {
      case 'bridge': return jsonOk(await fundBridge(tid, days));
      case 'flow': return jsonOk(await fundFlow(tid, days));
      case 'players': return jsonOk(await playerValue(tid));
      case 'retention': return jsonOk(await retentionCohorts(tid, Math.ceil(days / 7)));
      case 'roi': return jsonOk(await campaignRoi(tid, days));
      case 'loyalty': return jsonOk(await loyaltyCost(tid, days));
      // 渠道效果:**口径与上面五个不同** —— 它按注册时间切、金额是这批人至今累计。
      // 这是有意的(见 PRD),界面上两处写明。
      case 'channels': return jsonOk(await acquisitionChannels(tid, days));
      default: return jsonError('未知报表视图');
    }
  } catch (e) {
    return handleError(e);
  }
}
