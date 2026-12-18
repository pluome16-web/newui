import { z } from 'zod';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { getCurrentUser } from '@/lib/auth';
import { enrollSelf } from '@/lib/promoOptIn';

// 玩家点「参与活动」(2026-09-13,PRD `2026-09-13-promo-opt-in.md`)。
//
// **租户与玩家都取自会话,请求体里只有 `ruleId`** —— 隔离铁律:`tenantId` 的合法来源
// 只有认证会话与 `resolveTenant()`,绝不从 body/query 取。跨租户的拒绝在
// `enrollSelf` 里,那条查询本身就带 `tenantId`(不是查到之后再比)。
//
// **重复点是幂等的,不是错误**:第二次点返回 200 与**第一次**那个报名时刻
// (`created: false`)。返回「这一次的时刻」会让先充值后报名的玩家每点一次按钮
// 就把自己的起算点往后推一次。
//
// 这条路径**不发钱、不进账本、不占预算**,所以没有 L1 原语、没有幂等键 ——
// 幂等锚是表上的 `@@unique(tenantId, ruleId, userId)`。

export const dynamic = 'force-dynamic';

const schema = z.object({ ruleId: z.string().min(1) });

export async function POST(req: Request) {
  try {
    const user = await getCurrentUser().catch(() => null);
    // 未登录**明确拒绝并说人话**,不静默失败 —— 玩家点了没反应时唯一能做的就是反复点。
    // 页面侧对未登录根本不会走到这里(按钮是个去登录的链接),这道闸管的是直接打接口。
    if (!user) return jsonError('请先登录后再参与活动', 401);

    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return jsonError('参数错误');

    const res = await enrollSelf({
      tenantId: user.tenantId,
      userId: user.id,
      ruleId: parsed.data.ruleId,
    });
    return jsonOk({ enrolledAt: res.enrolledAt.toISOString(), created: res.created });
  } catch (e) {
    return handleError(e);
  }
}
