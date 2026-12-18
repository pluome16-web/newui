import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { tenantById } from '@/lib/tenant';
import { ALL_NETWORKS } from '@/lib/networks';
import { rescanState, markRescanTriggered, rescanChain } from '@/lib/sweepByChain';
import { defaultBalanceFetcher } from '@/lib/solvency';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import type { DepositNetwork } from '@prisma/client';

/**
 * 「重查这条链」(PRD sweep-ops-page S2):**按链 + 异步**。
 * 按 10 万日活口径,全租户重查一次是几万次 RPC,同步 HTTP 必超时 —— 这里只登记触发,
 * 扫描 fire-and-forget(本项目是长驻 node,不是 serverless),页面轮询快照该链的 `at`。
 * 节流每链 10 分钟(先登记后执行 —— 反过来执行慢时按钮可被连点;先读后写的并发窗口
 * 意味着两运营同点最多多扫一轮,PRD 明写接受)。
 */
export async function POST(req: Request) {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const tid = operator.tenantId ?? '';
    const parsed = z.object({ network: z.string() }).safeParse(await req.json());
    if (!parsed.success || !ALL_NETWORKS.includes(parsed.data.network as DepositNetwork)) {
      return jsonError('未知网络');
    }
    const network = parsed.data.network as DepositNetwork;

    const rs = await rescanState(tid, network);
    if (!rs.allowed) return jsonError(`刚查过这条链,${rs.remainSec} 秒后可再查`, 429);

    const tenant = await tenantById(tid);
    if (!tenant) return jsonError('租户不存在', 404);

    await markRescanTriggered(tid, network);
    await writeAudit({
      tenantId: tid, actorLabel: operator.email, action: 'recon.sweepRescan',
      targetType: 'tenant', targetId: tid, metadata: { network },
    });
    // fire-and-forget:失败会写进快照的 failReason(旧数保留照显),不在这里等它。
    void rescanChain(tenant, network, defaultBalanceFetcher).catch(() => {});
    return jsonOk({ triggered: true });
  } catch (e) {
    if (e instanceof Error && e.message === 'FORBIDDEN') return jsonError('无权限', 403);
    return handleError(e);
  }
}
