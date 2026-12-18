import { adminScope } from '@/lib/adminScope';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { parseD04ItemsQuery } from '@/lib/cryptoReconRunsViewSpec';
import { cryptoD04DoubtItems, cryptoD04FrozenItems } from '@/lib/cryptoReconRunsView';

/**
 * 「加密渠道对账」页 · 地址余额与冻结页签的**展开明细**(T9b,战役「对账优化」,台账 D-572 第 4 条)。**只读**。
 *
 * `GET ?network=<链>&windowDate=<窗口日>&section=doubt|frozen&page=<n>&pageSize=<≤100>`
 * - `doubt`:该 (网络, 窗口日) 的覆盖存疑地址 × 代币(读 D04 观测,同一地址 × 代币只留最新一条);
 * - `frozen`:本链此刻未关闭的 `token_frozen` 差错单(不按窗口日筛,冻结是「此刻」的状态);
 * - 分页、不截断(总数照实给);网络白名单 · 窗口日格式 · 分区 · 每页上限之外 400;
 * - 租户只取会话(`tenantOnly: true`),不信传参;权限与结论表同一把(`recon.manage`)。
 */
export async function GET(req: Request) {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const tenantId = operator.tenantId!;
    const sp = new URL(req.url).searchParams;
    const q = parseD04ItemsQuery({
      network: sp.get('network'), windowDate: sp.get('windowDate'), section: sp.get('section'), page: sp.get('page'), pageSize: sp.get('pageSize'),
    });
    if (!q.ok) return jsonError(q.error);
    const args = { network: q.network, windowDate: q.windowDate, page: q.page, pageSize: q.pageSize };
    return jsonOk(q.section === 'doubt' ? await cryptoD04DoubtItems(tenantId, args) : await cryptoD04FrozenItems(tenantId, args));
  } catch (e) {
    return handleError(e);
  }
}
