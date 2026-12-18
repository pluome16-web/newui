import { z } from 'zod';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { getCurrentUser } from '@/lib/auth';
import { applySelf, cancelSelf } from '@/lib/promoApplications';

// 玩家点「申请领取」/「撤回申请」(批 3,PRD `2026-09-18-promo-p0-coverage.md` §3.3C)。
//
// **租户与玩家都取自会话,请求体里只有 id** —— 隔离铁律:`tenantId` 的合法来源只有
// 认证会话与 `resolveTenant()`,绝不从 body/query 取。跨租户的拒绝在服务层那两条
// 自带 `tenantId` 的查询里(不是查到之后再比)。
//
// **这条路径不发钱**:它只落一张待审的申请单。钱在运营点「批准发放」、审批闸另一个人
// 批准之后才由 `promoApplicationExec` 发出,走的是与定时结算同一个发放函数与同一个幂等锚。
//
// 幂等:同一活动同一周期只能有一张在途单,锚是 `PromoApplication @@unique(tenantId, ruleId, activeKey)`。
// 重复点第二次会拿到「你这一期的申请正在审核中」—— **说人话,不静默成功**,
// 否则玩家会以为自己交了两张。

export const dynamic = 'force-dynamic';

const applySchema = z.object({ ruleId: z.string().min(1) });
const cancelSchema = z.object({ applicationId: z.string().min(1) });

export async function POST(req: Request) {
  try {
    const user = await getCurrentUser().catch(() => null);
    // 未登录**明确拒绝并说人话**,不静默失败 —— 页面侧未登录时按钮是个去登录的链接,
    // 这道闸管的是直接打接口。
    if (!user) return jsonError('请先登录后再申请', 401);
    const parsed = applySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return jsonError('参数错误');
    const res = await applySelf({ tenantId: user.tenantId, userId: user.id, ruleId: parsed.data.ruleId });
    return jsonOk({
      applicationId: res.applicationId,
      amountCents: res.amountCents.toString(),
      created: res.created,
    });
  } catch (e) {
    return handleError(e);
  }
}

export async function DELETE(req: Request) {
  try {
    const user = await getCurrentUser().catch(() => null);
    if (!user) return jsonError('请先登录', 401);
    const parsed = cancelSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return jsonError('参数错误');
    await cancelSelf({ tenantId: user.tenantId, userId: user.id, applicationId: parsed.data.applicationId });
    return jsonOk({ cancelled: true });
  } catch (e) {
    return handleError(e);
  }
}
